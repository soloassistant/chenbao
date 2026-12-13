/**
 * services/paperSubjective —— 「**看题 + 自评**」链路的数据读取与判定（纯函数，零 UI、零 I/O）。
 *
 * ## 这条链路是什么
 *
 * 客观题能自动判分；**开放题 / 过程分题**不能：
 *   · 数学 9709/11：官方给的是 **M1 / A1 / B2** 这类**给分点**（判「这一步写对了没有」），
 *     不是唯一答案 ⇒ 让程序自动判过程分，写对了但步骤不同会被误判为错。
 *   · 英语 0500/11：官方给的是**等级描述 + 给分说明** ⇒ 只能让用户对照官方标准自己评。
 *
 * 所以站内对这类卷只做两件事：
 *   ① **摊开官方评分标准**（数学：官方评分标准图 + 逐条给分点；英语：官方给分说明 + 分档）；
 *   ② **用户自己评**，本地按给分点求和 / 手工给分算出**自评得分**。
 *
 * ## 两种自评形态与各自的守卫
 *
 *   · `mode: 'points'`（数学）：勾选拿到的给分点 ⇒ 分数 = 勾到的分值之和。
 *     守卫：**给分点分值合计必须等于官方印刷总分**，否则**拒绝给分**
 *     （复用 `services/paperSelfAssess.ts` 的 `planSelfAssess`，判定逻辑只写一份）。
 *   · `mode: 'manual'`（英语）：直接给这道小题打几分 ⇒ 守卫：**自评分必须落在 [0, 官方分值]**。
 *
 * ⚠️ 页面上的措辞必须写清这是**自评**，不是「系统判分」。
 *
 * ## 为什么判定逻辑是纯函数
 *
 * 同其它真题逻辑：判定逻辑只写一份，门禁（`.tools/verify-paper-subjective.mjs`）
 * **直接调用它**做行为级断言，避免「页面算一套、门禁验另一套」这种假绿。
 */

import rawPapers from '@/data/paperSubjectivePapers.json';
import {
  buildSelfAssessItems,
  gradeSelfAssess,
  planSelfAssess,
  type SelfAssessItem
} from '@/services/paperSelfAssess';

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/** 官方给分点（数学）。 */
export interface SubjectivePoint {
  code: string;
  mark: number;
  starred?: boolean;
  ft?: boolean;
  guidance: string;
  answer: string;
}

/** 小问（数学）。 */
export interface SubjectivePart {
  no: string;
  totalMark: number;
  pointSum: number;
  points: SubjectivePoint[];
}

/** 官方评分标准的一张图（数学 ms 区域图）。 */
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

/** 一道题（数学=整题；英语=一道小题）。 */
export interface SubjectiveQuestion {
  no: string;
  mark: number;
  /* 数学 */
  pointSum?: number;
  image?: string;
  page?: number | null;
  bbox?: { x0: number; x1: number; top: number; bottom: number } | null;
  msImages?: SubjectiveMsImage[];
  parts?: SubjectivePart[];
  /* 英语 */
  question?: string;
  qpMark?: number | null;
  text?: string;
  criteria?: string;
  restated?: string;
  bands?: SubjectiveBand[];
  readingText?: string | null;
}

/** 阅读文本（英语 insert）。 */
export interface SubjectiveReading {
  key: string;
  pages: { page: number; image: string }[];
  texts: { label: string; page: number }[];
}

export interface SubjectivePaper {
  key: string;
  mode: 'points' | 'manual';
  /**
   * `manual` 的细分：`true` 表示自评单元是**小问**（结构题卷 —— 生物/化学/物理/数学）。
   * 题面按**大题**渲染一张区域图（小问级文本层抽不准），每个小问只带
   * 「题号 + 官方分值 + 官方答案」，自评就是「你这一步拿了几分」。
   */
  partLevel?: boolean;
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
  questions: SubjectiveQuestion[];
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
  return list.find((p) => p && p.key === k) || null;
}

/** 全部已做自评链路的卷（真题库入口用）。 */
export function listSubjectivePapers(): SubjectivePaper[] {
  const list = Array.isArray(STORE.papers) ? STORE.papers : [];
  return list.filter((p) => p && typeof p.key === 'string');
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
 */
export function subjectiveKeyFromUrl(url: string | null | undefined): string {
  const m = /(\d{4}_[smw]\d{2}_qp_\d{1,2})\.pdf/i.exec(String(url || ''));
  return m ? m[1] : '';
}

/** 这条直链对应的卷是否在自评链路里（真题库入口据此显示「看题 + 自评」按钮）。 */
export function hasSubjectivePaperUrl(url: string | null | undefined): boolean {
  const key = subjectiveKeyFromUrl(url);
  return key ? hasSubjectivePaper(key) : false;
}

/* ------------------------------------------------------------------ *
 * 自评：数学（勾给分点）
 * ------------------------------------------------------------------ */

/** 一道题的自评计划。 */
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
 * 出一道题（数学）的自评计划。
 *
 * 给分点分值合计 **不等于** 官方印刷总分 ⇒ **不可自评**。
 * （实测 9709/11 23/23 小问都相等；不等就说明「哪些码是二选一」没解析出来，
 *   这种情况下求和给分是不确定的 ⇒ 不给一个假分数。）
 */
export function planSubjectivePoints(question: SubjectiveQuestion | null | undefined): SubjectivePlan {
  const q = question || null;
  /* `paperSelfAssess` 的 `SelfAssessPoint` 用 `text` 字段 ⇒ 这里把
     **官方指导语**（可读文本）映射成它；数学 ms 的「答案列」是 PDF 残缺字符，不做展示。 */
  const points = (q?.parts || []).flatMap((p) =>
    (p.points || []).map((pt) => ({
      code: pt.code,
      mark: pt.mark,
      text: pt.guidance || ''
    }))
  );
  const questionMark = Number(q?.mark ?? 0);
  const plan = planSelfAssess(points, questionMark);
  const items = plan.items.length ? plan.items : buildSelfAssessItems(points);
  return {
    usable: plan.usable,
    reason: plan.reason,
    items,
    schemeMax: plan.schemeMax,
    questionMark: plan.questionMark
  };
}

/** 勾选后算分（数学）。 */
export function gradeSubjectivePoints(
  question: SubjectiveQuestion | null | undefined,
  ticked: readonly string[] | null | undefined
): { awarded: number; max: number } {
  const plan = planSubjectivePoints(question);
  if (!plan.usable) return { awarded: 0, max: plan.schemeMax };
  const res = gradeSelfAssess(plan.items, ticked);
  return { awarded: res.awarded, max: res.max };
}

/* ------------------------------------------------------------------ *
 * 自评：英语（手工给分）
 * ------------------------------------------------------------------ */

export interface ManualScoreResult {
  /** 给分是否合法 */
  ok: boolean;
  /** 实际计入的分数 */
  awarded: number;
  /** 这道小题的满分 */
  max: number;
  /** 不合法的原因 */
  reason: string;
}

/**
 * 手工给分（英语）。
 *
 * 守卫：分数必须是**整数**且落在 **[0, 官方分值]** 内。
 * 空 = 未作答（0 分，不是「错」）。
 */
export function scoreManual(question: SubjectiveQuestion | null | undefined, raw: unknown): ManualScoreResult {
  const max = Number(question?.mark ?? 0);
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
  scores: Record<string, string | number> | null | undefined
): SubjectiveTotal {
  const rows: SubjectiveTotal['rows'] = [];
  let awarded = 0;
  let max = 0;
  const map = scores && typeof scores === 'object' ? scores : {};
  for (const q of paper?.questions || []) {
    if (paper?.mode === 'points') {
      const plan = planSubjectivePoints(q);
      if (!plan.usable) {
        rows.push({ no: q.no, awarded: 0, max: 0, usable: false, reason: plan.reason });
        continue;
      }
      const ticked = Array.isArray(map[q.no]) ? (map[q.no] as unknown as string[]) : [];
      const g = gradeSubjectivePoints(q, ticked);
      awarded += g.awarded;
      max += g.max;
      rows.push({ no: q.no, awarded: g.awarded, max: g.max, usable: true, reason: '' });
      continue;
    }
    const res = scoreManual(q, map[q.no]);
    if (!res.ok) {
      rows.push({ no: q.no, awarded: 0, max: 0, usable: false, reason: res.reason });
      continue;
    }
    awarded += res.awarded;
    max += res.max;
    rows.push({ no: q.no, awarded: res.awarded, max: res.max, usable: true, reason: '' });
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
  sumSubjective
};
