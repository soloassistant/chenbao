/**
 * services/paperAnswer —— 整页手写卷面 →「题目作答 → 自评」的数据层。
 *
 * ## 这一层解决什么
 *
 * 整页卷面（`pages/paperWrite`）把 ink 按 **页** 存：`paperInk:<paperId>:<pageNo>`，
 * 一笔就是一整页的 `strokes[]`；题目只有锚点框 `{page,x,y,w,h}`。
 * 于是「第 1 题写了什么」在存储里**根本不是一个独立对象** —— 它只能从整页笔迹里按锚点筛出来。
 *
 * 这一层负责三件事，**都不碰页面、不碰存储**：
 *   ① 按 `paperId + qpHash` 维护每道题的作答状态（笔迹引用 / **文字作答** / 自评分 / 是否完成）；
 *   ② 把整页笔迹适配成「这道题的笔迹」—— 只按锚点筛选/裁剪，**不复制、不改写**原始笔迹；
 *   ③ 选择题：整卷收集 → 提交前不暴露对错 → 提交后统一给答案。
 *
 * 文字作答（2026-12-13 补）只存**转写后的字符串**：语音识别在页面 + `services/paperSpeech`，
 * 音频不经过本层（不抓流、不编码、不落盘）。文字与笔迹各占一个字段，写一个不会清掉另一个。
 *
 * ## 为什么是纯内存态 + 零 I/O
 *
 * 同仓库其它真题逻辑（`paperExam` / `paperSubjective`）：判定逻辑只写一份，门禁直接调用它打靶。
 * 这里如果自己写一个存储键，就得在 `verify:h5-coverage` 的 A3 组里登记并解释「用户数据为什么多一份」；
 * 答案状态的**持久化不属于本层**，交给上层用 `snapshot()` / `restoreAnswerBook()` 决定怎么落。
 * ⚠️ 因此本文件**没有** `setStorageSync` —— `ANSWER_BOOK_KEY_PREFIX` 是**身份键**（给状态分卷用），不是本地存储键。
 *
 * ## 复用点（不另造语义）
 *
 *  · 题目 / 作答 / 阶段：`services/paperExam` 的 `PaperQuestion`、`PaperResponses`、`PaperPhase`；
 *  · 给分点来源：**同一处** `getPaperMarkPoints(structure, no)`（= `markScheme` 里按题号对齐），
 *    与 PR #242 `services/paperSelfAssess` 的 `SelfAssessPoint {code, mark, text}` 结构**同形**；
 *  · 自评语义（对齐 PR #242 `planSelfAssess` / `buildSelfAssessItems` / `gradeSelfAssess`）：
 *      - 条目的键是 `p0`、`p1`…（给分点编号会重复，M1 可能出现两次，用编号当键第二项就点不动）；
 *      - 勾选求和 = 命中给分点分值之和；勾到对不上的键进 `unknown`，不加分也不静默丢弃；
 *      - **守卫**：给分点分值合计 ≠ 该题标称分值 ⇒ 不可自评（`reason: 'mark-mismatch'`），不给假分；
 *      - 无给分点 ⇒ `reason: 'no-scheme'`；手工给分必须是非负整数且 ≤ 该题分值。
 *    结果字段沿用 `awarded / max / hit / missed / unknown`，与 #242 一致 ⇒ 合并后可直接换成它的实现。
 *    ⚠️ 一处**刻意不同**：手工给分的 `reason` 用稳定 code（`out-of-range` / `not-integer` …），
 *    #242 返回的是中文句子 —— 因为本仓有「页面不许硬编码中文」的门禁（`verify:paper-exam` C3a），
 *    文案归 `t()`；两者语义等价，code 与中文句子的对应关系见 `SelfAssessManualOutcome.reason`。
 *  · 客观题判分：**直接调用** `gradePaperObjective` / `sumPaperObjective`，不复制一份判分。
 *
 * ## 本层刻意**不做**的事
 *
 *   · 不给主观题打分（手写内容是草稿与过程本身，判分链路不动）；
 *   · 不裁剪页面、不把锚点框当「题块」重新排版；
 *   · 不猜答案：没写的题返回空，没勾的给分点不当作「已评 0 分」。
 */

import {
  buildPaperQuestionViews,
  getPaperMarkPoints,
  gradePaperObjective,
  isObjectivePaperQuestion,
  sumPaperObjective,
  type PaperMarkPoint,
  type PaperObjectiveGrade,
  type PaperPhase,
  type PaperQuestion,
  type PaperQuestionKind,
  type PaperQuestionView,
  type PaperResponse,
  type PaperResponses,
  type PaperStructure
} from './paperExam';

/* ------------------------------------------------------------------ *
 * 卷面笔迹（结构兼容，不 import 页面文件）
 * ------------------------------------------------------------------ */

/**
 * 与 `pages/paperWrite/ink.ts` 的 `InkStroke` **结构兼容**的最小接口。
 *
 * 为什么不直接 import：① 那个目录属于另一条任务（本轮边界是不动它）；
 * ② 本层是服务层，页面实现换渲染方案时这里不应跟着变。
 * `InkStroke` 多出来的 `tool/color/a/tw` 在这里一律不读也不写。
 */
export interface PaperInkStroke {
  /** 笔宽，单位是页面像素（与底图同尺度） */
  width: number;
  /** 平铺坐标 [x, y, p, t, ...]：x/y ∈ [0, 10000]，p ∈ [0,255]，t = 毫秒 */
  points: number[];
}

/** 与 `PageDoc` 结构兼容：只要一页的笔迹数组。 */
export interface PaperInkPage {
  strokes: readonly PaperInkStroke[];
}

/** 底图尺寸（页面像素）。笔宽是像素单位 ⇒ 换算成归一化坐标要用它。 */
export interface PaperPageSize {
  w: number;
  h: number;
}

/** 题目锚点（不切页，只定位）。`qpHash` 缺省表示锚点表还没带版本。 */
export interface PaperAnchorBox {
  page: number;
  no: string;
  /** 归一化 0–10000 */
  x: number;
  y: number;
  w: number;
  h: number;
  qpHash?: string;
}

/** 与 `ink.ts` 的 `INK_UNIT` 同值；本层自带一份，避免依赖页面文件。 */
const INK_UNIT = 10000;
const EPS = 1e-6;

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function anchorBox(anchor: PaperAnchorBox | null | undefined): Box | null {
  if (!anchor || !isNum(anchor.x) || !isNum(anchor.y) || !isNum(anchor.w) || !isNum(anchor.h)) return null;
  if (!(anchor.w > 0) || !(anchor.h > 0)) return null;
  return { x0: anchor.x, y0: anchor.y, x1: anchor.x + anchor.w, y1: anchor.y + anchor.h };
}

/** 笔迹的外接矩形（归一化坐标）；没有任何有效点 ⇒ null。 */
function strokeBox(stroke: PaperInkStroke | null | undefined): Box | null {
  const pts = stroke?.points;
  if (!Array.isArray(pts) || pts.length < 2) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 4) {
    const x = pts[i];
    const y = pts[i + 1];
    if (!isNum(x) || !isNum(y)) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (!Number.isFinite(x0) || !Number.isFinite(y0)) return null;
  return { x0, y0, x1, y1 };
}

/** 笔宽的一半换算成归一化单位（x/y 各自按底图尺寸换算）。 */
function halfWidthNormalized(width: unknown, page: PaperPageSize | null | undefined): { x: number; y: number } {
  const w = isNum(width) && width > 0 ? width / 2 : 0;
  if (!isNum(page?.w) || !isNum(page?.h) || page.w <= 0 || page.h <= 0) return { x: 0, y: 0 };
  return { x: (w / page.w) * INK_UNIT, y: (w / page.h) * INK_UNIT };
}

/** 正面积重叠才算「碰到」：紧贴边界不算（相邻两题的锚点框常常是相接的）。 */
function overlaps(a: Box, b: Box): boolean {
  return Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > EPS && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > EPS;
}

/**
 * 与锚点框相交的笔迹下标。
 *
 * 判据是「笔迹外接矩形（按笔宽外扩）与锚点框正面积重叠」。外接矩形是粗判：
 * 一笔横跨两题时会同时命中两题 —— 这不是串题，是它**确实**穿过了两个框；
 * 需要精确到「这一段属于这题」时用 `clipStrokesToAnchor`（派生视图，不回写）。
 */
export function hitStrokeIndexes(
  doc: PaperInkPage | null | undefined,
  anchor: PaperAnchorBox | null | undefined,
  page: PaperPageSize | null | undefined
): number[] {
  const list = doc?.strokes;
  const box = anchorBox(anchor);
  if (!Array.isArray(list) || !box) return [];
  const out: number[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const bb = strokeBox(list[i]);
    if (!bb) continue;
    const half = halfWidthNormalized(list[i]?.width, page);
    const grown: Box = { x0: bb.x0 - half.x, y0: bb.y0 - half.y, x1: bb.x1 + half.x, y1: bb.y1 + half.y };
    if (overlaps(grown, box)) out.push(i);
  }
  return out;
}

/** 下标集合压成连续区间（落库/回看时更省，语义等价）。 */
export function toStrokeRanges(indexes: readonly number[] | null | undefined): { from: number; to: number }[] {
  const sorted = Array.from(new Set((Array.isArray(indexes) ? indexes : []).filter(isNum))).sort((a, b) => a - b);
  const out: { from: number; to: number }[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i === last.to + 1) last.to = i;
    else out.push({ from: i, to: i });
  }
  return out;
}

/** 一道题在某一页上的笔迹引用（**只有下标，没有笔迹坐标**）。 */
export interface PageInkRef {
  page: number;
  /** 页内笔迹下标（`ink.ts` 的 `InkStroke` 没有 id 字段，下标是唯一稳定引用） */
  strokeIndexes: number[];
  /** 上式的连续区间形式 */
  ranges: { from: number; to: number }[];
}

/**
 * 从整页笔迹里取出「这道题写了什么」。
 *
 * `strokes` 里是**原始笔迹对象本身**（同一引用，不是副本）；空页/没写到锚点里 ⇒
 * `touched: false` 且 `strokes: []` —— 不补一条空笔迹、不伪造「已作答」。
 */
export interface QuestionInk {
  page: number;
  anchorNo: string;
  qpHash: string;
  strokeIndexes: number[];
  ranges: { from: number; to: number }[];
  strokes: readonly PaperInkStroke[];
  /** 锚点框里到底有没有笔迹 */
  touched: boolean;
}

export function extractQuestionInk(
  doc: PaperInkPage | null | undefined,
  anchor: PaperAnchorBox | null | undefined,
  page: PaperPageSize | null | undefined
): QuestionInk {
  const base: QuestionInk = {
    page: isNum(anchor?.page) ? anchor.page : 0,
    anchorNo: String(anchor?.no ?? ''),
    qpHash: String(anchor?.qpHash ?? ''),
    strokeIndexes: [],
    ranges: [],
    strokes: [],
    touched: false
  };
  const list = doc?.strokes;
  if (!Array.isArray(list)) return base;
  const indexes = hitStrokeIndexes(doc, anchor, page);
  if (!indexes.length) return base;
  return {
    ...base,
    strokeIndexes: indexes,
    ranges: toStrokeRanges(indexes),
    strokes: indexes.map((i) => list[i]),
    touched: true
  };
}

/** 取引用：没笔迹 ⇒ null（空作答不产生假数据）。 */
export function toPageInkRef(ink: QuestionInk | null | undefined): PageInkRef | null {
  if (!ink || !ink.touched || !ink.strokeIndexes.length) return null;
  return { page: ink.page, strokeIndexes: ink.strokeIndexes.slice(), ranges: ink.ranges.map((r) => ({ ...r })) };
}

/**
 * 一道题的笔迹**裁剪视图**（派生，不回写）。
 *
 * 与 `extractQuestionInk` 的区别：这里把跨出锚点框的线段按框边界切断，
 * 所以返回的 `points` 是**新数组** —— 原始 `doc.strokes[i].points` 一个数都不会变。
 * 只在需要「只显示这题那一段」时用；回看/导出仍应走引用（下标），避免派生数据被当成原始数据。
 */
export interface ClippedStroke {
  strokeIndex: number;
  width: number;
  points: number[];
  /** 固定为 true：提醒调用方这是派生物，不要写回存储 */
  derived: true;
}

/** Liang–Barsky：线段裁剪到矩形，返回参数区间 [t0,t1]；完全在外 ⇒ null。 */
function clipParam(ax: number, ay: number, bx: number, by: number, box: Box): [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - box.x0, box.x1 - ax, ay - box.y0, box.y1 - ay];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i += 1) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
      continue;
    }
    const r = q[i] / p[i];
    if (p[i] < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [t0, t1];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function samePoint(ax: number, ay: number, bx: number, by: number): boolean {
  return Math.abs(ax - bx) <= EPS && Math.abs(ay - by) <= EPS;
}

export function clipStrokesToAnchor(
  doc: PaperInkPage | null | undefined,
  anchor: PaperAnchorBox | null | undefined,
  page: PaperPageSize | null | undefined
): ClippedStroke[] {
  const list = doc?.strokes;
  const box = anchorBox(anchor);
  if (!Array.isArray(list) || !box) return [];
  const out: ClippedStroke[] = [];
  for (const index of hitStrokeIndexes(doc, anchor, page)) {
    const stroke = list[index];
    const pts = stroke?.points;
    if (!Array.isArray(pts) || pts.length < 4) continue;
    const kept: number[] = [];
    const push = (x: number, y: number, pr: number, t: number) => {
      const n = kept.length;
      if (n >= 4 && samePoint(kept[n - 4], kept[n - 3], x, y)) {
        kept[n - 2] = pr;
        kept[n - 1] = t;
        return;
      }
      kept.push(x, y, pr, t);
    };
    for (let i = 0; i + 7 < pts.length; i += 4) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const apr = pts[i + 2];
      const at = pts[i + 3];
      const bx = pts[i + 4];
      const by = pts[i + 5];
      const bpr = pts[i + 6];
      const bt = pts[i + 7];
      if (![ax, ay, apr, at, bx, by, bpr, bt].every(isNum)) continue;
      const seg = clipParam(ax, ay, bx, by, box);
      if (!seg) continue;
      const [t0, t1] = seg;
      push(lerp(ax, bx, t0), lerp(ay, by, t0), lerp(apr, bpr, t0), lerp(at, bt, t0));
      push(lerp(ax, bx, t1), lerp(ay, by, t1), lerp(apr, bpr, t1), lerp(at, bt, t1));
    }
    if (kept.length < 4) continue;
    out.push({
      strokeIndex: index,
      width: isNum(stroke.width) ? stroke.width : 0,
      points: kept.map((v) => Math.round(v)),
      derived: true
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * 自评（语义对齐 PR #242 services/paperSelfAssess）
 * ------------------------------------------------------------------ */

/** 一个给分点的自评结果：勾到了几分、没勾到几分。 */
export interface SelfAssessPointScore {
  /** 条目键 `p0` / `p1`…（与 #242 `buildSelfAssessItems` 同一格式 ⇒ 勾选键可直接互认） */
  key: string;
  code: string;
  mark: number;
  text: string;
  hit: boolean;
  /** 命中即该点分值，未命中 0（「这道题一共得了几分」由 `awarded` 求和给出） */
  awarded: number;
}

/** 给分点模式（数学类）：勾给分点求和。 */
export interface SelfAssessPointsOutcome {
  mode: 'points';
  no: string;
  /** 给分点合计 = 该题标称分值时才能自评 */
  usable: boolean;
  /** '' | 'no-scheme' | 'mark-mismatch'（与 #242 `planSelfAssess` 同一组取值） */
  reason: string;
  points: SelfAssessPointScore[];
  ticked: string[];
  /** 没勾的给分点键 */
  missed: string[];
  /** 勾了但对不上任何给分点的键（脏数据要被看见） */
  unknown: string[];
  awarded: number;
  max: number;
  /** 用户是否真的评过（勾过至少一个点）。false ⇒ 不计入整卷自评合计 */
  evaluated: boolean;
}

/** 手工给分模式（英语类开放题）：直接给这道小题打分。 */
export interface SelfAssessManualOutcome {
  mode: 'manual';
  no: string;
  /** 给分是否合法（空 = 未作答，合法且 0 分） */
  ok: boolean;
  /** '' | 'no-mark' | 'not-a-number' | 'not-integer' | 'out-of-range' */
  reason: string;
  awarded: number;
  max: number;
  /** 用户是否真的填了分（空 ⇒ false，不计入合计） */
  evaluated: boolean;
}

export type SelfAssessOutcome = SelfAssessPointsOutcome | SelfAssessManualOutcome;

/** 给分点 → 可勾条目（键 `p0`/`p1`…，与 #242 一致）。 */
function buildPointItems(points: readonly PaperMarkPoint[] | null | undefined): SelfAssessPointScore[] {
  if (!Array.isArray(points)) return [];
  return points.map((p, i) => {
    const mark = isNum(p?.mark) && p.mark >= 0 ? p.mark : 0;
    return { key: `p${i}`, code: String(p?.code ?? ''), mark, text: String(p?.text ?? ''), hit: false, awarded: 0 };
  });
}

/** 手工给分守卫：空 = 未作答（合法，0 分）；否则必须非负整数且 ≤ 满分。 */
function scoreManualLocal(
  max: number,
  raw: unknown
): { ok: boolean; awarded: number; max: number; reason: string; entered: boolean } {
  if (!isNum(max) || max < 0) return { ok: false, awarded: 0, max: 0, reason: 'no-mark', entered: false };
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { ok: true, awarded: 0, max, reason: '', entered: false };
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, awarded: 0, max, reason: 'not-a-number', entered: true };
  if (!Number.isInteger(n)) return { ok: false, awarded: 0, max, reason: 'not-integer', entered: true };
  if (n < 0 || n > max) return { ok: false, awarded: 0, max, reason: 'out-of-range', entered: true };
  return { ok: true, awarded: n, max, reason: '', entered: true };
}

function questionMarkOf(q: PaperQuestion | null | undefined): number {
  const m = Number(q?.mark ?? 0);
  return isNum(m) && m >= 0 ? m : 0;
}

/**
 * 一道题的自评结果。
 *
 * 有官方给分点 ⇒ 勾分模式；没有 ⇒ 手工给分模式（英语开放题只有等级描述）。
 * 两种模式的「不可评」都**不给分**：宁可说「这题评不了」，也不给一个看起来很确定的假分数。
 */
export function evaluateSelfAssess(
  question: PaperQuestion | null | undefined,
  points: readonly PaperMarkPoint[] | null | undefined,
  ticked: readonly string[] | null | undefined,
  manual: unknown
): SelfAssessOutcome | null {
  if (!question || isObjectivePaperQuestion(question)) return null;
  const no = String(question.no ?? '');
  const items = buildPointItems(points);
  if (!items.length) {
    const res = scoreManualLocal(questionMarkOf(question), manual);
    return {
      mode: 'manual',
      no,
      ok: res.ok,
      reason: res.reason,
      awarded: res.awarded,
      max: res.max,
      evaluated: res.entered && res.ok
    };
  }
  const schemeMax = items.reduce((s, it) => s + it.mark, 0);
  const questionMark = questionMarkOf(question);
  const usable = schemeMax === questionMark;
  const reason = usable ? '' : 'mark-mismatch';
  const picked = Array.isArray(ticked) ? ticked.map(String) : [];
  const seen = new Set<string>();
  const unknown: string[] = [];
  for (const key of picked) {
    if (seen.has(key)) continue;
    seen.add(key);
    if (!items.some((it) => it.key === key)) unknown.push(key);
  }
  const scored = items.map((it) => {
    const hit = usable && seen.has(it.key);
    return { ...it, hit, awarded: hit ? it.mark : 0 };
  });
  return {
    mode: 'points',
    no,
    usable,
    reason,
    points: scored,
    ticked: picked,
    missed: usable ? items.filter((it) => !seen.has(it.key)).map((it) => it.key) : items.map((it) => it.key),
    unknown,
    awarded: scored.reduce((s, it) => s + it.awarded, 0),
    max: schemeMax,
    evaluated: usable && picked.length > 0
  };
}

/* ------------------------------------------------------------------ *
 * 作答状态（按 paperId + qpHash 分卷）
 * ------------------------------------------------------------------ */

/** 身份键前缀：给状态分卷用，**不是**本地存储键（本层零 I/O）。 */
export const ANSWER_BOOK_KEY_PREFIX = 'paperAnswer:';

/**
 * 单题文字作答上限（字符）。只存转写后的文字，**不存音频**。
 *
 * 为什么要上限：文字和自评共用一个本地键，一题塞进几万字会把整卷状态撑爆配额，
 * 那时连分数都写不进去。超长**截断**到上限（`normalizeAnswerText` 的返回值就是落盘值，
 * 调用方拿它回填输入框，界面上的字数与落盘的字数因此始终一致）。
 */
export const TEXT_MAX_CHARS = 2000;

/** 文字作答归一化：非字符串 ⇒ ''；统一换行、去首尾空白、折掉多余空行、截到上限。 */
export function normalizeAnswerText(raw: unknown): string {
  if (typeof raw !== 'string' && typeof raw !== 'number') return '';
  const text = String(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > TEXT_MAX_CHARS ? text.slice(0, TEXT_MAX_CHARS) : text;
}

/** 锚点表还没带 qpHash 时的占位（此时只能按 paperId 分卷）。 */
const NO_QP_HASH = '~';

/** 一份答卷（一个 paperId + 一个锚点版本）的身份键。 */
export function answerBookKey(paperId: string, qpHash?: string | null): string {
  const id = String(paperId ?? '').trim();
  if (!id) return '';
  const hash = String(qpHash ?? '').trim();
  return ANSWER_BOOK_KEY_PREFIX + id + ':' + (hash || NO_QP_HASH);
}

/** 选择题阶段：复用 `paperExam` 的 `'exam' | 'graded'`，不另造一套词。 */
export type ChoicePhase = PaperPhase;

/** 每道题的作答 + 自评状态（对外只读视图）。 */
export interface QuestionAnswerEntry {
  no: string;
  kind: PaperQuestionKind;
  mark: number;
  /** 这道题的笔迹引用（只在下标层面存在；null = 没笔迹） */
  ink: PageInkRef | null;
  /** 文字作答（语音转写 / 键盘输入；'' = 没写）。与笔迹**并存**，互不覆盖。 */
  text: string;
  /** 文字是否非空（`text !== ''` 的语义化版本，给 UI 用） */
  hasText: boolean;
  /** 自评勾选（null = 没动过自评） */
  ticks: string[] | null;
  /** 手工自评分原值（未校验；null = 没填） */
  manual: string | number | null;
  /** 是否完成（显式设置优先；没设置 ⇒ 按作答痕迹推导） */
  done: boolean;
  /** 有没有作答痕迹（笔迹 / 文字 / 勾分 / 手工分 / 选项） */
  answered: boolean;
  /** 选择题选中的项；非选择题为 null */
  choice: PaperResponse;
}

/** 序列化快照：**不含**官方答案与评分标准。上层据此决定存哪里。 */
export interface AnswerBookSnapshot {
  version: 1;
  key: string;
  paperId: string;
  qpHash: string;
  phase: ChoicePhase;
  submittedAt: number | null;
  entries: {
    no: string;
    ink: PageInkRef | null;
    /** 文字作答；null / 缺省 = 没写（清空后不写空串，省字节也不含糊） */
    text: string | null;
    ticks: string[] | null;
    manual: string | number | null;
    done: boolean | null;
    choice: PaperResponse;
  }[];
}

/** 提交后的选择题复盘（提交前拿不到这个对象）。 */
export interface ChoiceReview {
  phase: 'graded';
  submittedAt: number;
  /** 逐题判分（`paperExam.gradePaperObjective` 的原样输出） */
  graded: PaperObjectiveGrade[];
  total: { awarded: number; max: number };
  /** 题号 → 官方答案；**只有提交后**才提供 */
  key: Record<string, string[]>;
}

export interface AnswerBookRow {
  no: string;
  kind: PaperQuestionKind;
  mark: number;
  done: boolean;
  answered: boolean;
  /** 笔迹引用：页号 + 笔迹数（0 表示这题没写） */
  ink: { page: number; strokes: number } | null;
  /** 文字作答：字符数（0 = 没写；与笔迹各算各的，互不覆盖） */
  text: { chars: number; hasText: boolean };
  self: {
    mode: 'points' | 'manual';
    usable: boolean;
    evaluated: boolean;
    awarded: number;
    max: number;
    reason: string;
  } | null;
  /** 选择题行；提交前 `correct`/`awarded` 恒为 null（不知道 ≠ 错） */
  choice: { picked: boolean; graded: boolean; correct: boolean | null; awarded: number | null } | null;
}

export interface AnswerBookSummary {
  key: string;
  phase: ChoicePhase;
  rows: AnswerBookRow[];
  /** 主观题自评合计：只算「真的评过」且「可评」的题（未评不是 0 分） */
  selfAssess: { evaluated: number; awarded: number; max: number; pending: string[]; unusable: { no: string; reason: string }[] };
  /** 客观题：提交前 graded=false、awarded=0 且 max 只有印刷分值（不泄露对错） */
  objective: { picked: number; total: number; graded: boolean; awarded: number; max: number };
}

export interface AnswerBook {
  readonly key: string;
  readonly paperId: string;
  readonly qpHash: string;
  /** 'exam' = 还在作答（不给对错）；'graded' = 已交卷 */
  readonly phase: ChoicePhase;
  /** 题目视图（**不含**官方答案） */
  questions(): PaperQuestionView[];
  question(no: string): PaperQuestion | null;
  /** 记录某题在某一页的笔迹引用；null = 这题这页没写（清空） */
  setInk(no: string, ref: PageInkRef | null): boolean;
  /**
   * 写某题的文字作答（语音转写 / 键盘输入）。
   * `''` / `null` = 清空（不写空 key，也不留空字段）；与 `setInk` **互不影响**。
   * 返回值：题号不认识 ⇒ false。
   */
  setText(no: string, text: string | null): boolean;
  /** 这道题的文字作答（没写 ⇒ ''） */
  text(no: string): string;
  /** 勾/取消某个给分点；键是 `p0`/`p1`… */
  toggleSelfAssess(no: string, key: string): string[];
  setSelfAssessTicks(no: string, ticks: readonly string[] | null): boolean;
  setManualScore(no: string, raw: string | number | null): boolean;
  /** 是否完成：true/false 显式设置；null = 交回推导 */
  setDone(no: string, done: boolean | null): void;
  /** 选择题选项（单选/多选/数值都走这里；解答题拒绝） */
  pickChoice(no: string, value: PaperResponse): boolean;
  /** 整卷已选项（提交前也只给「选了什么」，不给对错） */
  choices(): PaperResponses;
  /** 交卷：此后才给答案与对错；重复调用幂等 */
  submitChoices(at?: number): { ok: boolean; phase: ChoicePhase; reason: string };
  /** 提交前恒为 null —— 这是「不泄露答案」的唯一出口 */
  reviewChoices(): ChoiceReview | null;
  entry(no: string): QuestionAnswerEntry | null;
  entries(): QuestionAnswerEntry[];
  selfAssess(no: string): SelfAssessOutcome | null;
  summary(): AnswerBookSummary;
  snapshot(): AnswerBookSnapshot;
}

export interface AnswerBookInit {
  paperId: string;
  /** 锚点表版本；缺省时退化为按 paperId 分卷 */
  qpHash?: string;
  structure: PaperStructure;
}

interface MutableEntry {
  ink: PageInkRef | null;
  text: string;
  ticks: string[] | null;
  manual: string | number | null;
  done: boolean | null;
  choice: PaperResponse;
}

function blankEntry(): MutableEntry {
  return { ink: null, text: '', ticks: null, manual: null, done: null, choice: null };
}

function cleanTicks(ticks: readonly string[] | null | undefined): string[] | null {
  if (!Array.isArray(ticks)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ticks) {
    const key = String(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function choiceFilled(value: PaperResponse): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some((v) => String(v).trim() !== '');
  return false;
}

function inkFilled(ref: PageInkRef | null): boolean {
  return !!ref && Array.isArray(ref.strokeIndexes) && ref.strokeIndexes.length > 0;
}

function manualFilled(raw: string | number | null): boolean {
  return raw !== null && raw !== undefined && String(raw).trim() !== '';
}

/**
 * 建一份答卷。
 *
 * `paperId` 必填：留空会把不同卷的作答混到同一个键上（这是「张冠李戴」那类数据事故），
 * 所以直接抛错而不是静默降级。`qpHash` 可缺省（锚点表还没带版本时按 paperId 分卷）。
 */
export function createAnswerBook(init: AnswerBookInit): AnswerBook {
  const paperId = String(init?.paperId ?? '').trim();
  if (!paperId) throw new Error('paperAnswer: paperId 不能为空');
  const qpHash = String(init?.qpHash ?? '').trim();
  const key = answerBookKey(paperId, qpHash);
  const structure: PaperStructure = init.structure;
  const byNo = new Map<string, PaperQuestion>();
  for (const q of structure?.questions || []) {
    if (q && typeof q.no === 'string') byNo.set(q.no, q);
  }
  const state = new Map<string, MutableEntry>();
  let phase: ChoicePhase = 'exam';
  let submittedAt: number | null = null;

  const peek = (no: string): MutableEntry | null => state.get(String(no ?? '')) || null;
  const ensure = (no: string): MutableEntry => {
    const k = String(no ?? '');
    let e = state.get(k);
    if (!e) {
      e = blankEntry();
      state.set(k, e);
    }
    return e;
  };

  const answered = (no: string): boolean => {
    const q = byNo.get(no);
    const e = peek(no);
    if (!q || !e) return false;
    if (isObjectivePaperQuestion(q)) return choiceFilled(e.choice);
    /* 文字与笔迹**任一**为非空即「有作答」：语音/键盘写下的答案也是答案。 */
    return inkFilled(e.ink) || e.text !== '' || (e.ticks?.length ?? 0) > 0 || manualFilled(e.manual);
  };

  const isDone = (no: string): boolean => {
    const q = byNo.get(no);
    if (!q) return false;
    const e = peek(no);
    if (e && e.done !== null) return e.done;
    return answered(no);
  };

  const selfAssess = (no: string): SelfAssessOutcome | null => {
    const q = byNo.get(String(no ?? ''));
    if (!q) return null;
    const e = peek(no);
    return evaluateSelfAssess(q, getPaperMarkPoints(structure, q.no), e?.ticks ?? null, e?.manual ?? null);
  };

  const entryView = (no: string): QuestionAnswerEntry | null => {
    const q = byNo.get(String(no ?? ''));
    if (!q) return null;
    const e = peek(no);
    return {
      no: q.no,
      kind: q.kind,
      mark: questionMarkOf(q),
      ink: e?.ink ? { ...e.ink, strokeIndexes: e.ink.strokeIndexes.slice(), ranges: e.ink.ranges.map((r) => ({ ...r })) } : null,
      text: e?.text ?? '',
      hasText: (e?.text ?? '') !== '',
      ticks: e?.ticks ? e.ticks.slice() : null,
      manual: e?.manual ?? null,
      done: isDone(no),
      answered: answered(no),
      choice: Array.isArray(e?.choice) ? e.choice.slice() : e?.choice ?? null
    };
  };

  const book: AnswerBook = {
    key,
    paperId,
    qpHash,
    get phase() {
      return phase;
    },
    questions() {
      return buildPaperQuestionViews(structure);
    },
    question(no) {
      return byNo.get(String(no ?? '')) || null;
    },
    setInk(no, ref) {
      if (!byNo.has(String(no ?? ''))) return false;
      const e = ensure(no);
      if (!ref || !Array.isArray(ref.strokeIndexes) || !ref.strokeIndexes.length) {
        e.ink = null;
        return true;
      }
      const strokeIndexes = Array.from(new Set(ref.strokeIndexes.filter(isNum))).sort((a, b) => a - b);
      e.ink = {
        page: isNum(ref.page) ? ref.page : 0,
        strokeIndexes,
        ranges: toStrokeRanges(strokeIndexes)
      };
      return true;
    },
    setText(no, text) {
      if (!byNo.has(String(no ?? ''))) return false;
      ensure(no).text = normalizeAnswerText(text);
      return true;
    },
    text(no) {
      return peek(no)?.text ?? '';
    },
    toggleSelfAssess(no, key2) {
      const e = ensure(no);
      const cur = e.ticks ? e.ticks.slice() : [];
      const k = String(key2);
      e.ticks = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
      return e.ticks.slice();
    },
    setSelfAssessTicks(no, ticks) {
      if (!byNo.has(String(no ?? ''))) return false;
      ensure(no).ticks = cleanTicks(ticks);
      return true;
    },
    setManualScore(no, raw) {
      if (!byNo.has(String(no ?? ''))) return false;
      ensure(no).manual = raw === null || raw === undefined ? null : typeof raw === 'number' ? raw : String(raw);
      return true;
    },
    setDone(no, done) {
      if (!byNo.has(String(no ?? ''))) return;
      ensure(no).done = done === null || done === undefined ? null : !!done;
    },
    pickChoice(no, value) {
      const q = byNo.get(String(no ?? ''));
      if (!q || !isObjectivePaperQuestion(q)) return false;
      const e = ensure(no);
      if (typeof value === 'string') {
        const text = value.trim();
        e.choice = text || null;
        return true;
      }
      if (Array.isArray(value)) {
        const list = value.map((v) => String(v).trim()).filter(Boolean);
        e.choice = list.length ? list : null;
        return true;
      }
      e.choice = null;
      return true;
    },
    choices() {
      const out: PaperResponses = {};
      for (const [no, e] of state) {
        const q = byNo.get(no);
        if (!q || !isObjectivePaperQuestion(q)) continue;
        if (!choiceFilled(e.choice)) continue;
        out[no] = Array.isArray(e.choice) ? e.choice.slice() : e.choice;
      }
      return out;
    },
    submitChoices(at) {
      if (phase === 'graded') return { ok: true, phase, reason: '' };
      if (!structure) return { ok: false, phase, reason: 'no-structure' };
      phase = 'graded';
      submittedAt = isNum(at) && at > 0 ? at : Date.now();
      return { ok: true, phase, reason: '' };
    },
    reviewChoices() {
      /* ★ 提交前唯一的「不给」出口：没交卷就没有对错，也没有答案。 */
      if (phase !== 'graded' || submittedAt === null) return null;
      const graded = gradePaperObjective(structure, book.choices());
      const answerKey: Record<string, string[]> = {};
      for (const q of structure?.questions || []) {
        if (!isObjectivePaperQuestion(q)) continue;
        answerKey[q.no] = Array.isArray(q.answer) ? q.answer.slice() : [];
      }
      return { phase: 'graded', submittedAt, graded, total: sumPaperObjective(graded), key: answerKey };
    },
    entry(no) {
      /* 没动过的题 ⇒ null：**不预先造一条空记录**（「没写过」和「写了又清空」由调用方按
         `summary().rows` 区分，行里逐题都在）。 */
      if (!peek(no)) return null;
      return entryView(no);
    },
    entries() {
      const out: QuestionAnswerEntry[] = [];
      for (const no of Array.from(state.keys())) {
        const v = entryView(no);
        if (v) out.push(v);
      }
      return out;
    },
    selfAssess(no) {
      return selfAssess(no);
    },
    summary() {
      const rows: AnswerBookRow[] = [];
      let selfEvaluated = 0;
      let selfAwarded = 0;
      let selfMax = 0;
      const pending: string[] = [];
      const unusable: { no: string; reason: string }[] = [];
      let pickedCount = 0;
      let objMax = 0;
      const review = phase === 'graded' ? book.reviewChoices() : null;
      for (const q of structure?.questions || []) {
        const e = peek(q.no);
        const text = e?.text ?? '';
        const row: AnswerBookRow = {
          no: q.no,
          kind: q.kind,
          mark: questionMarkOf(q),
          done: isDone(q.no),
          answered: answered(q.no),
          ink: inkFilled(e?.ink ?? null) && e?.ink ? { page: e.ink.page, strokes: e.ink.strokeIndexes.length } : null,
          text: { chars: text.length, hasText: text !== '' },
          self: null,
          choice: null
        };
        if (isObjectivePaperQuestion(q)) {
          const picked = choiceFilled(e?.choice ?? null);
          if (picked) pickedCount += 1;
          objMax += questionMarkOf(q);
          const g = review ? review.graded.find((x) => x.no === q.no) : null;
          row.choice = {
            picked,
            graded: !!g,
            correct: g ? g.correct : null,
            awarded: g ? g.awarded : null
          };
        } else {
          const res = selfAssess(q.no);
          if (res) {
            const usable = res.mode === 'points' ? res.usable : res.ok;
            row.self = {
              mode: res.mode,
              usable,
              evaluated: res.evaluated,
              awarded: res.mode === 'points' ? res.awarded : res.ok ? res.awarded : 0,
              max: res.max,
              reason: res.reason
            };
            if (!usable) unusable.push({ no: q.no, reason: res.reason });
            else if (res.evaluated) {
              selfEvaluated += 1;
              selfAwarded += res.awarded;
              selfMax += res.max;
            } else pending.push(q.no);
          }
        }
        rows.push(row);
      }
      return {
        key,
        phase,
        rows,
        selfAssess: { evaluated: selfEvaluated, awarded: selfAwarded, max: selfMax, pending, unusable },
        objective: {
          picked: pickedCount,
          total: objMax,
          graded: phase === 'graded',
          awarded: review && review.total ? review.total.awarded : 0,
          max: review && review.total ? review.total.max : objMax
        }
      };
    },
    snapshot() {
      const entries: AnswerBookSnapshot['entries'] = [];
      for (const [no, e] of state) {
        entries.push({
          no,
          ink: e.ink ? { page: e.ink.page, strokeIndexes: e.ink.strokeIndexes.slice(), ranges: e.ink.ranges.map((r) => ({ ...r })) } : null,
          /** 空文字存 null：清空后不写空串（快照里也不留空字段） */
          text: e.text === '' ? null : e.text,
          ticks: e.ticks ? e.ticks.slice() : null,
          manual: e.manual,
          done: e.done,
          choice: Array.isArray(e.choice) ? e.choice.slice() : e.choice
        });
      }
      return { version: 1, key, paperId, qpHash, phase, submittedAt, entries };
    }
  };
  return book;
}

/**
 * 从快照恢复（上层决定快照存哪、什么时候存）。
 *
 * 快照的 `key` 与本次 `init` 不一致 ⇒ **整份丢弃**（返回空卷）。
 * 理由：锚点表换版本后旧引用指向的是别的页，硬套上去就是「笔迹串题」。
 */
export function restoreAnswerBook(init: AnswerBookInit, snapshot: unknown): AnswerBook {
  const book = createAnswerBook(init);
  const snap = snapshot as AnswerBookSnapshot | null;
  if (!snap || typeof snap !== 'object' || snap.version !== 1) return book;
  if (String(snap.key ?? '') !== book.key) return book;
  if (!Array.isArray(snap.entries)) return book;
  for (const raw of snap.entries) {
    const no = String(raw?.no ?? '');
    if (!no || !book.question(no)) continue;
    if (raw.ink && Array.isArray(raw.ink.strokeIndexes)) book.setInk(no, raw.ink);
    /* 旧快照没有 text 字段 ⇒ 跳过（不把「没这个字段」读成「写了空」）。 */
    if (typeof raw.text === 'string' && raw.text !== '') book.setText(no, raw.text);
    if (Array.isArray(raw.ticks)) book.setSelfAssessTicks(no, raw.ticks);
    if (raw.manual !== null && raw.manual !== undefined) book.setManualScore(no, raw.manual);
    if (raw.done !== null && raw.done !== undefined) book.setDone(no, raw.done);
    if (raw.choice !== null && raw.choice !== undefined) book.pickChoice(no, raw.choice);
  }
  if (snap.phase === 'graded') book.submitChoices(isNum(snap.submittedAt) ? snap.submittedAt : undefined);
  return book;
}

export default {
  ANSWER_BOOK_KEY_PREFIX,
  TEXT_MAX_CHARS,
  answerBookKey,
  normalizeAnswerText,
  createAnswerBook,
  restoreAnswerBook,
  extractQuestionInk,
  hitStrokeIndexes,
  clipStrokesToAnchor,
  toStrokeRanges,
  toPageInkRef,
  evaluateSelfAssess
};
