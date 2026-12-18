/**
 * services/paperSubjective —— 「**看题 + 自评**」链路的数据读取与判定（纯函数，零 UI、零 I/O）。
 *
 * ## 这条链路是什么
 *
 * 客观题能自动判分；**开放题 / 过程分题**不能：
 * 官方给的是 **M1 / A1 / B2** 这类**给分点**（判「这一步写对了没有」），
 * 或者等级描述 / 分档标准 ⇒ 都不是唯一答案 ⇒ 让程序自动判过程分，
 * 写对了但步骤不同会被误判为错。
 *
 * 所以站内对这类卷只做两件事：
 *   ① **摊开官方评分标准**（官方给分点 + 官方给分说明 + 等级档位）；
 *   ② **用户自己评**，本地按**给分点求和**算出**自评得分**。
 *
 * ## 自评粒度：统一为「按给分点」（2026-12-13）
 *
 * 22 份卷全部收敛成同一套模型：
 *
 *   · `paper.groups[]`   —— **大题**（题面图挂在这里，只渲一次）
 *   · `paper.questions[]` —— **自评单元**（= 官方一个小问 / 一道小题），
 *     每个单元带 `points[]`（**官方给分点**）、`pointGroups[]`（官方分组）
 *     与 `cap`（封顶 = 官方分值）
 *
 * ⇒ **分数 = 勾中的给分点分值之和，按官方分组封顶**。
 *
 * ⚠️ **两种交互，按官方有没有逐点分值决定**（不是按卷决定）：
 *
 *   · 官方**给了**逐点分值（码型 / 内嵌码 / 括注 / 清单 / 要素）⇒
 *     **逐给分点勾选**，分数 = 勾中给分点之和。
 *   · 官方**没给**逐点分值（分档题 / 表格题 / 开放题）⇒ 官方根本没定义「几分一分」，
 *     拆点会给出**比官方更细的假分值** ⇒ 整题一个给分点（`pointKind: 'single'`），
 *     页面给**整题给分**输入框，并把「为什么没能逐点拆」写给用户看。
 *
 * ## 为什么判定逻辑是纯函数
 *
 * 同其它真题逻辑：判定逻辑只写一份，门禁（`.tools/verify-paper-subjective.mjs`）
 * **直接调用它**做行为级断言，避免「页面算一套、门禁验另一套」这种假绿。
 */

import rawPapers from '@/data/paperSubjectivePapers.json';
import {
  getMultiSelfAssessPaper,
  listMultiSelfAssessPapers,
  multiSelfAssessKeyFromSourceUrl
} from '@/services/paperMultiSelfAssess';
import {
  getBulkSelfAssessPaper,
  listBulkSelfAssessPapers
} from '@/services/paperBulkSelfAssess';
import {
  buildSelfAssessItems,
  gradeSelfAssess,
  planSelfAssess,
  type SelfAssessItem
} from '@/services/paperSelfAssess';

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/** 官方给分点。 */
export interface SubjectivePoint {
  /** 官方给分码（B1 / M1 / A1…）；官方没给码时为空 */
  code: string;
  /** 该点分值 */
  mark: number;
  /** 给分点正文（官方答案要点 / 官方指导语） */
  text: string;
  /** 所属分组（缺省 `g0`） */
  group?: string;
  /** 数学：官方说明这一分也可以用另一种等价方法取得 */
  starred?: boolean;
  /** 数学：follow through */
  ft?: boolean;
}

/** 给分点的**分组**（官方把要点分组时才有意义）。 */
export interface SubjectivePointGroup {
  id: string;
  /** 这一组最多能拿几分 */
  cap: number;
}

/** 官方评分标准的一张图（ms 区域图）。 */
export interface SubjectiveMsImage {
  page: number;
  image: string;
  bbox?: { x0: number; x1: number; top: number; bottom: number };
}

/** 等级档位（英语开放题）。 */
export interface SubjectiveBand {
  level: number;
  marks: string;
  text: string;
}

/** **大题**（题面图挂在这里）。 */
export interface SubjectiveGroup {
  no: string;
  /** 这一大题的总分 */
  mark: number;
  /** 题面图（大题区域图） */
  image?: string;
  page?: number | null;
  bbox?: { x0: number; x1: number; top: number; bottom: number } | null;
  msImages?: SubjectiveMsImage[];
}

/** **自评单元**（= 官方一个小问 / 一道小题）。 */
export interface SubjectiveUnit {
  /** 单元号（`1(a)(i)` / `1(a)` / `3`） */
  no: string;
  /** 所属大题号 */
  group?: string;
  /** 官方分值 */
  mark: number;
  /** 得分封顶（= 官方分值） */
  cap: number;
  /** 给分点来源：`code` / `inline` / `paren` / `list` / `strand` / `single` */
  pointKind: string;
  /** 官方没逐点给分时的原因（要能直接给用户看） */
  pointReason: string;
  /** 分组（每组各自封顶） */
  pointGroups: SubjectivePointGroup[];
  /** 官方给分点 */
  points: SubjectivePoint[];
  /** 题干（英语卷有文本题面） */
  text?: string;
  /** 官方给分说明（措辞 / 前提条件） */
  criteria?: string;
  /** 等级档位 */
  bands?: SubjectiveBand[];
  /** 阅读文本出处 */
  readingText?: string | null;
  page?: number | null;
}

/** 阅读文本（英语 insert）。 */
export interface SubjectiveReading {
  key: string;
  pages: { page: number; image: string }[];
  texts: { label: string; page: number }[];
}

export interface SubjectivePaper {
  key: string;
  /** 题面形态：`image`（大题区域图）/ `text`（文本题面） */
  layout: 'image' | 'text';
  title: string;
  subjectCode: string;
  subjectName: string;
  level: string;
  season: string;
  component: string;
  qpUrl: string;
  msUrl: string;
  maxMark: number;
  durationMin: number;
  source?: { qp?: { host?: string; url?: string; sha256?: string; path?: string }; ms?: { host?: string; url?: string; sha256?: string; path?: string } };
  reading?: SubjectiveReading | null;
  groups: SubjectiveGroup[];
  questions: SubjectiveUnit[];
}

interface SubjectiveStore {
  version: number;
  papers: SubjectivePaper[];
}

const STORE = rawPapers as unknown as SubjectiveStore;

/* ------------------------------------------------------------------ *
 * 读取
 * ------------------------------------------------------------------ */

/** 按 key 取一份卷（取不到 ⇒ null，页面据此如实说「这卷还没做自评链路」）。 */
export function getSubjectivePaper(key: string | null | undefined): SubjectivePaper | null {
  const k = String(key ?? '').trim();
  if (!k) return null;
  const list = Array.isArray(STORE.papers) ? STORE.papers : [];
  const hit = list.find((p) => p && p.key === k);
  if (hit) return hit;
  /* 多体系卷（AP / Edexcel / AQA…）：评分标准是**自动解析**出来的（见 paperMultiSelfAssess） */
  const multi = getMultiSelfAssessPaper(k);
  if (multi) return multi;
  /* 批量自托管的 CAIE 卷（2026-12-18 接线）：ms 给分点是**自动批量抽取**出来的
   * ⇒ 官方总分对账通过 + 站内有题面副本的卷都在链路里（见 paperBulkSelfAssess）。 */
  return getBulkSelfAssessPaper(k);
}

/**
 * 全部已做自评链路的卷（真题库入口用）。
 *
 * ⚠ 三路来源**按 key 去重**（同一卷可能既有人工转写、又有批量抽取的版本）：
 * 人工转写（`paperSubjectivePapers.json`）优先 ⇒ 多体系 ⇒ 批量抽取。
 */
export function listSubjectivePapers(): SubjectivePaper[] {
  const list = Array.isArray(STORE.papers) ? STORE.papers : [];
  const caie = list.filter((p) => p && typeof p.key === 'string');
  const seen = new Set<string>();
  const out: SubjectivePaper[] = [];
  for (const p of [...caie, ...listMultiSelfAssessPapers(), ...listBulkSelfAssessPapers()]) {
    const key = String(p?.key || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/** 某份卷是否在自评链路里（真题库入口据此显示按钮）。 */
export function hasSubjectivePaper(key: string | null | undefined): boolean {
  return getSubjectivePaper(key) !== null;
}

/**
 * 从真题库里的**直链**反推卷 key。
 *
 * 真题库（`src/data/papers.json`）里 CAIE 的直链形如
 * `https://pastpapers.papacambridge.com/.../9709_s24_qp_11.pdf`
 * ⇒ key = `9709_s24_qp_11`（与 `paperBuiltin.json` 的 key 同一套命名）。
 *
 * 多体系卷（AP / Edexcel / AQA…）的直链是**源站**地址（如
 * `https://aqamat.alevelclouds.com/26_01_QP_M2.pdf`）⇒ key 取站内副本的
 * 纸卷 key（`aqa_maths_M2_2601`）—— 两套命名空间不同，这里**各走各的**，
 * 不硬套 CAIE 的形态（那会造出假卷号）。
 */
export function subjectiveKeyFromUrl(url: string | null | undefined): string {
  const raw = String(url || '');
  const m = /(\d{4}_[smw]\d{2}_qp_\d{1,2})\.pdf/i.exec(raw);
  if (m) return m[1];
  return multiSelfAssessKeyFromSourceUrl(raw);
}

/** 这条直链对应的卷是否在自评链路里（真题库入口据此显示「看题 + 自评」按钮）。 */
export function hasSubjectivePaperUrl(url: string | null | undefined): boolean {
  const key = subjectiveKeyFromUrl(url);
  return key ? hasSubjectivePaper(key) : false;
}

/* ------------------------------------------------------------------ *
 * 自评：按给分点
 * ------------------------------------------------------------------ */

/** 一个自评单元的自评计划。 */
export interface SubjectivePlan {
  usable: boolean;
  /** 不能自评的原因（要能直接给用户看） */
  reason: string;
  /** 可勾的给分点 */
  items: SelfAssessItem[];
  /** 给分点分值合计 */
  schemeMax: number;
  /** 官方印刷总分 */
  questionMark: number;
}

/**
 * 出一个自评单元的自评计划。
 *
 * 守卫：给分点分值合计与官方分值对不上 ⇒ **不可自评**。
 * （不给一个「看起来很确定、其实并不确定」的分数。）
 */
export function planSubjectivePoints(unit: SubjectiveUnit | null | undefined): SubjectivePlan {
  const u = unit || null;
  const points = (u?.points || []).map((p) => ({
    code: p.code,
    mark: p.mark,
    text: p.text || '',
    group: p.group || 'g0'
  }));
  const questionMark = Number(u?.mark ?? 0);
  const plan = planSelfAssess(points, questionMark, {
    groups: u?.pointGroups || null,
    kind: u?.pointKind || ''
  });
  const items = plan.items.length ? plan.items : buildSelfAssessItems(points);
  return {
    usable: plan.usable,
    reason: plan.reason,
    items,
    schemeMax: plan.schemeMax,
    questionMark: plan.questionMark
  };
}

/** 勾选后算分（按给分点求和，按官方分组封顶）。 */
export function gradeSubjectivePoints(
  unit: SubjectiveUnit | null | undefined,
  ticked: readonly string[] | null | undefined
): { awarded: number; max: number } {
  const plan = planSubjectivePoints(unit);
  if (!plan.usable) return { awarded: 0, max: plan.schemeMax };
  const res = gradeSelfAssess(plan.items, ticked, unit?.pointGroups || null, unit?.cap ?? null);
  return { awarded: res.awarded, max: res.max };
}

/* ------------------------------------------------------------------ *
 * 自评：整题给分（官方没逐点分值的小问）
 * ------------------------------------------------------------------ */

export interface ManualScoreResult {
  /** 给分是否合法 */
  ok: boolean;
  /** 实际计入的分数 */
  awarded: number;
  /** 这一小问的满分 */
  max: number;
  /** 不合法的原因 */
  reason: string;
}

/**
 * 整题给分（官方**没有**逐点分值的小问：分档题 / 表格题 / 开放题）。
 *
 * 守卫：分数必须是**整数**且落在 **[0, 官方分值]** 内。
 * 空 = 未作答（0 分，不是「错」）。
 */
export function scoreManual(unit: SubjectiveUnit | null | undefined, raw: unknown): ManualScoreResult {
  const max = Number(unit?.mark ?? 0);
  if (!Number.isFinite(max) || max < 0) {
    return { ok: false, awarded: 0, max: 0, reason: '这道小题没有官方分值 ⇒ 不能自评' };
  }
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { ok: true, awarded: 0, max, reason: '' };
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, awarded: 0, max, reason: '自评分不是数字' };
  if (!Number.isInteger(n)) return { ok: false, awarded: 0, max, reason: '自评分必须是整数' };
  if (n < 0 || n > max) {
    return { ok: false, awarded: 0, max, reason: `自评分必须在 0 到 ${max} 分之间` };
  }
  return { ok: true, awarded: n, max, reason: '' };
}

/** 这个单元是「按给分点勾选」还是「整题给分」。 */
export function isPointUnit(unit: SubjectiveUnit | null | undefined): boolean {
  return String(unit?.pointKind || '') !== 'single';
}

/* ------------------------------------------------------------------ *
 * 整卷汇总
 * ------------------------------------------------------------------ */

export interface SubjectiveTotal {
  awarded: number;
  max: number;
  /** 逐题明细 */
  rows: { no: string; awarded: number; max: number; usable: boolean; reason: string }[];
}

/**
 * 整卷自评汇总。
 *
 * ⚠️ **不可自评的题不计入得分**（也不计入满分）—— 它不是 0 分，是「这一题没结论」。
 * 页面必须把「已评 / 未评」分开显示，不许把两者混成一个总分。
 */
export function sumSubjective(
  paper: SubjectivePaper | null | undefined,
  scores: Record<string, unknown> | null | undefined
): SubjectiveTotal {
  const rows: SubjectiveTotal['rows'] = [];
  let awarded = 0;
  let max = 0;
  const map = scores && typeof scores === 'object' ? (scores as Record<string, unknown>) : {};

  for (const q of paper?.questions || []) {
    /* 官方没逐点分值 ⇒ 整题给分 */
    if (!isPointUnit(q)) {
      const res = scoreManual(q, map[q.no]);
      if (!res.ok) {
        rows.push({ no: q.no, awarded: 0, max: 0, usable: false, reason: res.reason });
        continue;
      }
      awarded += res.awarded;
      max += res.max;
      rows.push({ no: q.no, awarded: res.awarded, max: res.max, usable: true, reason: '' });
      continue;
    }

    /* 按给分点勾选 */
    const plan = planSubjectivePoints(q);
    if (!plan.usable) {
      rows.push({ no: q.no, awarded: 0, max: 0, usable: false, reason: plan.reason });
      continue;
    }
    const ticked = Array.isArray(map[q.no]) ? (map[q.no] as string[]) : [];
    const g = gradeSubjectivePoints(q, ticked);
    awarded += g.awarded;
    max += g.max;
    rows.push({ no: q.no, awarded: g.awarded, max: g.max, usable: true, reason: '' });
  }
  return { awarded, max, rows };
}

export default {
  getSubjectivePaper,
  listSubjectivePapers,
  hasSubjectivePaper,
  subjectiveKeyFromUrl,
  hasSubjectivePaperUrl,
  planSubjectivePoints,
  gradeSubjectivePoints,
  scoreManual,
  isPointUnit,
  sumSubjective
};
