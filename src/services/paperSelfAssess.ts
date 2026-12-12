/**
 * 主观题「参考答案 + 自评勾分」的判定逻辑 —— 纯函数，零 UI、零 I/O。
 *
 * ## 为什么不自动判
 *
 * 解答题是**过程分**：官方给分点（M1 / A1 / B2…）判的是「这一步写对了没有」，
 * 而不是「最终答案对不对」。让程序自动判过程分有两种失败方式：
 * 写对了但步骤不同 ⇒ 误判为错；写错了但蒙对答案 ⇒ 误判为对。
 * 两种误判都会让分数**看起来很确定**，而它其实不确定。
 *
 * 所以这里只做两件事，**不做第三件**：
 *   ① 把官方评分标准（= 参考答案的给分点）原样摊给用户；
 *   ② 用户自己勾「拿到了哪几点」，本地按给分点求和算出**自评得分**。
 * 自动判分不在本模块的能力范围里 —— 页面上的措辞也必须说清这是**自评**。
 *
 * 纯函数化的原因同其它真题逻辑：判定逻辑只写一份，
 * 门禁 `.tools/verify-paper-self-assess.mjs` 直接调用它打靶，
 * 避免「页面算一套、门禁验另一套」这种假绿。
 */

export interface SelfAssessPoint {
  /** 官方给分点编号（M1 / A1 / B2…） */
  code: string;
  /** 该点分值 */
  mark: number;
  /** 给分点说明（参考答案正文） */
  text: string;
}

export interface SelfAssessItem extends SelfAssessPoint {
  /** 内部唯一键：给分点编号可能重复（M1 出现两次），所以带上下标 */
  key: string;
}

export interface SelfAssessResult {
  /** 自评得分（用户勾到的给分点分值之和） */
  awarded: number;
  /** 可得满分（所有给分点分值之和） */
  max: number;
  /** 勾到的给分点 */
  hit: SelfAssessItem[];
  /** 没勾的给分点 */
  missed: SelfAssessItem[];
  /** 传进来但对不上任何给分点的键（脏数据，要能被看见而不是悄悄吞掉） */
  unknown: string[];
}

/** 分值归一：非数、负数都按 0 处理（分值不可能是负的，负数说明数据坏了）。 */
function normalizeMark(mark: unknown): number {
  const n = Number(mark);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

/**
 * 把官方给分点转成可勾选的条目。
 * 键用下标而不是给分点编号 —— 同一个编号可能出现多次（如两个 M1），
 * 用编号当键会让第二项永远点不动。
 */
export function buildSelfAssessItems(points: readonly SelfAssessPoint[] | null | undefined): SelfAssessItem[] {
  if (!Array.isArray(points)) return [];
  return points.map((p, i) => ({
    key: `p${i}`,
    code: String(p?.code ?? ''),
    mark: normalizeMark(p?.mark),
    text: String(p?.text ?? '')
  }));
}

/**
 * 按用户勾选的给分点求和。
 * 勾了不存在的键 ⇒ 进 `unknown`（不加分、不静默丢弃）。
 */
export function gradeSelfAssess(items: readonly SelfAssessItem[], ticked: readonly string[] | null | undefined): SelfAssessResult {
  const list = Array.isArray(items) ? items : [];
  const picked = Array.isArray(ticked) ? ticked : [];
  const byKey = new Map(list.map((it) => [it.key, it]));
  const hit: SelfAssessItem[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const raw of picked) {
    const key = String(raw);
    if (seen.has(key)) continue;
    seen.add(key);
    const item = byKey.get(key);
    if (item) hit.push(item);
    else unknown.push(key);
  }
  const awarded = hit.reduce((s, it) => s + normalizeMark(it.mark), 0);
  const max = list.reduce((s, it) => s + normalizeMark(it.mark), 0);
  const missed = list.filter((it) => !seen.has(it.key));
  return { awarded, max, hit, missed, unknown };
}

/** 勾选/取消勾选（纯函数：返回新数组，不改入参）。 */
export function toggleSelfAssessTick(ticked: readonly string[], key: string): string[] {
  const cur = Array.isArray(ticked) ? ticked.map(String) : [];
  const k = String(key);
  return cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
}

export interface SelfAssessPlan {
  /** 能不能自评：给分点分值合计必须等于该题标称分值，否则不允许自评 */
  usable: boolean;
  items: SelfAssessItem[];
  /** 给分点分值合计 */
  schemeMax: number;
  /** 该题标称分值 */
  questionMark: number;
  /** 不能自评时的原因（要能直接给用户看） */
  reason: string;
}

/**
 * 出一份「能不能自评」的结论。
 *
 * ## 为什么要有这个守卫
 *
 * 实测（2026-12-08）站内那份 Edexcel 卷的评分标准，**每个给分点的分值都被记成了 1**，
 * 而且条目数与题面分值对不上（第 2 题：给分点合计 11 ≠ 标称 5）。
 * 如果照单全收地让用户勾，用户会看到「自评满分 11 分」而这道题满分只有 5 分 ——
 * 这就是一个**看起来很确定、其实完全不确定**的分数。
 *
 * 所以：给分点合计与题面标称分值对不上时，**不自评**，并把原因说清楚。
 * 「不给一个假分数」优先于「给一个分数」。
 */
export function planSelfAssess(
  points: readonly SelfAssessPoint[] | null | undefined,
  questionMark: number
): SelfAssessPlan {
  const items = buildSelfAssessItems(points);
  const schemeMax = items.reduce((s, it) => s + normalizeMark(it.mark), 0);
  const qm = normalizeMark(questionMark);
  if (items.length === 0) {
    return { usable: false, items, schemeMax, questionMark: qm, reason: 'no-scheme' };
  }
  if (schemeMax !== qm) {
    return { usable: false, items, schemeMax, questionMark: qm, reason: 'mark-mismatch' };
  }
  return { usable: true, items, schemeMax, questionMark: qm, reason: '' };
}
