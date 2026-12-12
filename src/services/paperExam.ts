/**
 * 真题结构化数据（2026-12-01）—— 读取 / 查询 / 客观题本地判分 / 考试会话存取。
 *
 * ## 为什么有这一层
 *
 * `pages/mockExam` 的「真题模式」以前只能在 PDF 里作答：站内计时 + 两个外链按钮，
 * 没有任何作答区，也没有判分。原因是实测结论（写在 mockExam 页注释里）：
 * 数学解答题从 PDF 文本层抽出来是 `(cid:24)` 残缺，**残缺题比没有题更糟**。
 *
 * 于是数据改由**离线流水线**预先结构化好（PDF → 页图 → 视觉模型 → JSON），
 * 站内只负责「按结构化数据出题 + 判分」。
 *
 * ## 数据形状
 *
 * 站内契约（任务说明 §3）：
 *
 *   {
 *     "version": 1,
 *     "papers": {
 *       "<qpUrl 的完整字符串>": {
 *         "title": "Edexcel 数学 · 纯数 1 · 2019-06",
 *         "totalMarks": 30,
 *         "durationMin": 90,
 *         "questions": [
 *           { "no": "1", "mark": 2, "kind": "mc",
 *             "stem": "...", "options": ["x = 1", "x = 2"], "answer": ["x = 2"],
 *             "command": "", "pageIndex": 1 }
 *         ],
 *         "markScheme": [
 *           { "no": "1", "totalMark": 2, "points": [ { "code": "M1", "mark": 1, "text": "..." } ] }
 *         ]
 *       }
 *     }
 *   }
 *
 * ⚠️ **查表 key 就是 `qp` 原文**（`PaperLibrary` 传下来的 `row.qp`，未编码的完整 URL）。
 *    路由参数在 H5 上会被自动解码一次，小程序侧不一定解码 ⇒ 查表时**两个形态都试**
 *    （原串 + decodeURIComponent 后的串），避免「数据在、却查不到」。
 *
 * ⚠️ **容器形状容错**：离线流水线的共享校验器
 *    （`.tools/lib/paper-structure-schema.mjs`）把 `papers` 定为**数组**（每项带
 *    `qpUrl`），站内契约是**对象映射**。两种都认，按 `qpUrl` 建索引 ——
 *    谁先落地都能用，不把「数据形状」变成运行时故障。
 *
 * ## 判分口径（本地确定性，**不烧 AI**）
 *
 *   · mc      ：选中的选项文本与正确答案文本一致（归一化后比较）
 *   · multi   ：选中集合与正确答案集合完全一致（少选/多选都算错）
 *   · numeric ：数值容差比较（±0.5% 或绝对 0.01），可接受答案数组任一命中即对
 *   · written ：**不在这里判** —— 走 AI 按评分标准批改（`services/paperAiGrading.ts`）
 */

import rawStore from '@/data/paperStructures.json';
import type { QuestionBankStorage } from '@/data/questionBankRepo';
import { mergePaperImageQuestions, PAPER_IMAGE_INDEX, type PaperImagePaper } from '@/services/paperImageQuestions';

export type PaperQuestionKind = 'mc' | 'multi' | 'numeric' | 'written';

export interface PaperQuestion {
  /** 题号（字符串："1"、"2a"…） */
  no: string;
  /** 该题分值 */
  mark: number;
  kind: PaperQuestionKind;
  stem: string;
  /** 选项文本（mc/multi 至少 2 项） */
  options: string[];
  /**
   * 正确答案。
   *  · mc / multi：正确选项**文本**数组（与 options 里的文本一致）
   *  · numeric：可接受答案字符串数组（可能有多个写法）
   *  · written：恒为空数组（靠评分标准批改）
   */
  answer: string[];
  /** 作答要求（如 "You must show your working."），没有则空串 */
  command: string;
  /** qp PDF 的 0 基页号 */
  pageIndex: number;
  /**
   * 题面图（站内相对路径，`papers/<key>/img/q-<no>.png`）。
   * 有它 ⇒ 题面在**官方原件的图**上（文本层抽不出题面，见 paperImageQuestions）。
   */
  image?: string;
  /** 官方作废题（ms 写明 Discounted）⇒ 分值 0、不计分 */
  discounted?: boolean;
}

export interface PaperMarkPoint {
  /** 官方给分点编号（M1 / A1 / B2…） */
  code: string;
  /** 该点分值 */
  mark: number;
  /** 给分点说明 */
  text: string;
}

export interface PaperMarkSchemeItem {
  no: string;
  totalMark: number;
  points: PaperMarkPoint[];
}

export interface PaperStructure {
  title: string;
  totalMarks: number;
  durationMin: number;
  questions: PaperQuestion[];
  markScheme: PaperMarkSchemeItem[];
}

/** 用户作答：单选/数值/解答题=字符串，多选=字符串数组 */
export type PaperResponse = string | string[] | null;
/** 题号 → 作答 */
export type PaperResponses = Record<string, PaperResponse>;

export interface PaperObjectiveGrade {
  no: string;
  mark: number;
  awarded: number;
  correct: boolean;
}

const KINDS: PaperQuestionKind[] = ['mc', 'multi', 'numeric', 'written'];
/** 考试时长兜底（分钟）：结构化数据缺失时的默认值，与 PDF 首页「Time: 1 hour 30 minutes」一致 */
export const PAPER_DEFAULT_DURATION_MIN = 90;

/* ------------------------------------------------------------------ *
 * 归一化
 * ------------------------------------------------------------------ */

/** 文本归一化：NFKC（全角→半角）+ 折叠空白 + 小写。选项文本/答案文本比较前都要过它。 */
export function normalizePaperText(value: string): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** 数值归一化：去掉所有空白（含全角空格）后小写。 */
function normalizeNumericText(value: string): string {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** 纯十进制数（不含 '1/2'、'x=2' 这类）才走数值比较，否则走字符串比较。 */
const PLAIN_DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

function parsePlainDecimal(value: string): number | null {
  const s = normalizeNumericText(value);
  if (!PLAIN_DECIMAL.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * 数值比较：容差 = max(绝对 0.01, 相对 0.5%)。
 *
 * 依据：任务说明「允许数值容差 ±0.5% 或绝对 0.01」。
 * 两个条件是**或**的关系 ⇒ 取较大的那个作为允许误差
 * （否则 100 分值的 0.5% 会被 0.01 卡死，变成"必须精确到分"）。
 */
export function paperNumericEqual(a: string, b: string): boolean {
  const na = parsePlainDecimal(a);
  const nb = parsePlainDecimal(b);
  if (na === null || nb === null) {
    // 不是纯十进制（例如 "1/2"、"x = 2"）⇒ 退化为归一化字符串比较
    return normalizeNumericText(a) === normalizeNumericText(b);
  }
  const diff = Math.abs(na - nb);
  const tol = Math.max(0.01, Math.abs(nb) * 0.005);
  return diff <= tol + 1e-9;
}

/* ------------------------------------------------------------------ *
 * 解析（容错：数据坏掉只降级，不抛）
 * ------------------------------------------------------------------ */

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function asMark(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function parseQuestion(raw: unknown): PaperQuestion | null {
  if (!isRecord(raw)) return null;
  const no = asString(raw.no).trim();
  if (!no) return null;
  const kind = KINDS.includes(raw.kind as PaperQuestionKind) ? (raw.kind as PaperQuestionKind) : null;
  if (!kind) return null;
  const stem = asString(raw.stem);
  if (!stem.trim()) return null;
  return {
    no,
    mark: Math.max(0, asMark(raw.mark)),
    kind,
    stem,
    options: asStringArray(raw.options),
    answer: asStringArray(raw.answer),
    command: typeof raw.command === 'string' ? raw.command : '',
    pageIndex: typeof raw.pageIndex === 'number' && Number.isFinite(raw.pageIndex) ? raw.pageIndex : 0,
    ...(typeof raw.image === 'string' && raw.image ? { image: raw.image } : {}),
    ...(raw.discounted === true ? { discounted: true } : {})
  };
}

function parseMarkSchemeItem(raw: unknown): PaperMarkSchemeItem | null {
  if (!isRecord(raw)) return null;
  const no = asString(raw.no).trim();
  if (!no) return null;
  const points: PaperMarkPoint[] = [];
  if (Array.isArray(raw.points)) {
    for (const p of raw.points) {
      if (!isRecord(p)) continue;
      const code = asString(p.code).trim();
      if (!code) continue;
      points.push({ code, mark: Math.max(0, asMark(p.mark)), text: asString(p.text) });
    }
  }
  return { no, totalMark: Math.max(0, asMark(raw.totalMark)), points };
}

function parseStructure(raw: unknown): PaperStructure | null {
  if (!isRecord(raw)) return null;
  const questions: PaperQuestion[] = [];
  if (Array.isArray(raw.questions)) {
    for (const q of raw.questions) {
      const parsed = parseQuestion(q);
      if (parsed) questions.push(parsed);
    }
  }
  if (!questions.length) return null;
  const markScheme: PaperMarkSchemeItem[] = [];
  if (Array.isArray(raw.markScheme)) {
    for (const m of raw.markScheme) {
      const parsed = parseMarkSchemeItem(m);
      if (parsed) markScheme.push(parsed);
    }
  }
  const durationMin = asMark(raw.durationMin);
  const totalMarks = asMark(raw.totalMarks);
  return {
    title: asString(raw.title),
    totalMarks: totalMarks > 0 ? totalMarks : questions.reduce((s, q) => s + q.mark, 0),
    durationMin: durationMin > 0 ? durationMin : PAPER_DEFAULT_DURATION_MIN,
    questions,
    markScheme
  };
}

/**
 * 把 store 归一化成「qpUrl → 结构化卷面」。
 *
 * 两种容器都认：
 *  · `papers` 是对象映射（站内契约）：key 本身就是 qpUrl
 *  · `papers` 是数组（流水线共享校验器的形状）：用每项的 `qpUrl` 建索引
 *
 * 任何解析失败都只丢那一项，**不抛** —— 数据坏掉时页面必须能回落到外链模式。
 */
export function parsePaperStructures(raw: unknown): Record<string, PaperStructure> {
  const out: Record<string, PaperStructure> = {};
  if (!isRecord(raw)) return out;
  const papers = raw.papers;
  if (Array.isArray(papers)) {
    for (const item of papers) {
      if (!isRecord(item)) continue;
      const qpUrl = asString(item.qpUrl).trim();
      const parsed = parseStructure(item);
      if (!qpUrl || !parsed) continue;
      out[qpUrl] = parsed;
    }
    return out;
  }
  if (isRecord(papers)) {
    for (const key of Object.keys(papers)) {
      const inner = papers[key];
      const parsed = parseStructure(inner);
      if (!parsed) continue;
      const k = key.trim();
      if (!k) continue;
      out[k] = parsed;
      // 对象形态里也认 qpUrl 字段（万一流水线塞了数组形态进来）
      const qpUrl = isRecord(inner) ? asString(inner.qpUrl).trim() : '';
      if (qpUrl && !out[qpUrl]) out[qpUrl] = parsed;
    }
  }
  return out;
}

const STRUCTURE_INDEX_BASE: Record<string, PaperStructure> = parsePaperStructures(rawStore as unknown);

/**
 * 把「题面图」合并进卷面（2026-12-13）。
 *
 * ## 为什么是合并而不是「另开一套卷」
 *
 * 同一份卷子里，有的题能从文本层抽出题面（文字题），有的题只能看官方原件的图（图题）。
 * 分成两套卷 ⇒ 用户要点两次、成绩还要自己合 ⇒ 不做。
 * ⇒ 合并成**一份卷面**：图题按题号插进文字题之间，卷面顺序 = 原卷顺序。
 *
 * ## 合并后总分重算
 *
 * 官方声明 40 题、文本层只抽到 32 题 ⇒ 合并后才是 40 题 40 分。
 * 官方作废题（ms 写明 Discounted）分值记 0 ⇒ 不计入总分。
 */
function mergeImagePapers(index: Record<string, PaperStructure>): Record<string, PaperStructure> {
  const out: Record<string, PaperStructure> = {};
  for (const key of Object.keys(index)) {
    const structure = index[key];
    const imagePaper: PaperImagePaper | undefined = PAPER_IMAGE_INDEX[key];
    if (!structure || !imagePaper || !imagePaper.questions.length) {
      out[key] = structure;
      continue;
    }
    const questions = mergePaperImageQuestions(structure.questions, imagePaper);
    const marks = questions.reduce((s, q) => s + (Number.isFinite(q.mark) ? q.mark : 0), 0);
    out[key] = {
      ...structure,
      questions,
      totalMarks: marks > 0 ? marks : structure.totalMarks
    };
  }
  return out;
}

const STRUCTURE_INDEX: Record<string, PaperStructure> = mergeImagePapers(STRUCTURE_INDEX_BASE);

/** 查表用的候选 key：原串 + 解码后的串（路由参数在 H5/小程序上解码行为不一致）。 */
function lookupKeys(qp: string): string[] {
  const keys: string[] = [];
  const raw = String(qp ?? '').trim();
  if (!raw) return keys;
  keys.push(raw);
  try {
    const decoded = decodeURIComponent(raw).trim();
    if (decoded && decoded !== raw) keys.push(decoded);
  } catch {
    /* 畸形编码：原串已经试过了，忽略 */
  }
  return keys;
}

/**
 * 在给定索引里按 qp 查结构化卷面；查不到返回 null（调用方回落到外链模式）。
 */
export function findPaperStructure(
  index: Record<string, PaperStructure>,
  qp: string
): PaperStructure | null {
  for (const key of lookupKeys(qp)) {
    const hit = index ? index[key] : undefined;
    if (hit) return hit;
  }
  return null;
}

/** 按 qp 查结构化卷面（用内置索引）；查不到返回 null。 */
export function getPaperStructure(qp: string): PaperStructure | null {
  return findPaperStructure(STRUCTURE_INDEX, qp);
}

/** 全量索引（测试与门禁用：确认数据真的被读到了）。 */
export function listPaperStructures(): Record<string, PaperStructure> {
  return { ...STRUCTURE_INDEX };
}

/**
 * 这套卷**能不能站内作答**（有结构化题面 ⇒ 能；没有 ⇒ 只能开原卷 PDF）。
 *
 * 为什么列表页要问这个：真题索引里有几千套卷，但结构化数据只覆盖其中一部分。
 * 若列表页对所有卷显示同一个按钮，用户点进去才发现「这套卷还没有站内题目」——
 * 那是**点进去才知道**的坏体验。列表页据此区分「站内作答」与「开考（原卷 PDF）」。
 *
 * ⚠️ 判定口径与 `getPaperStructure` **完全一致**（同一个查表函数）⇒
 *    列表页说「能站内作答」时，作答页一定能查到卷面；两处不会分叉。
 */
export function hasPaperStructure(qp: string): boolean {
  return findPaperStructure(STRUCTURE_INDEX, qp) !== null;
}

/** 考试时长（分钟）：结构化数据优先，缺失兜底 90。 */
export function getPaperDurationMin(structure: PaperStructure | null): number {
  if (!structure) return PAPER_DEFAULT_DURATION_MIN;
  const d = structure.durationMin;
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : PAPER_DEFAULT_DURATION_MIN;
}

/* ------------------------------------------------------------------ *
 * 视图模型（纯函数，页面只负责渲染）
 * ------------------------------------------------------------------ */

/** 页面要渲染的输入控件类型。 */
export type PaperInputType = 'single' | 'multiple' | 'number' | 'text';

export interface PaperQuestionView {
  no: string;
  mark: number;
  kind: PaperQuestionKind;
  stem: string;
  /** 作答要求（空串表示没有） */
  command: string;
  /** 选项（mc/multi 有，numeric/written 为空数组） */
  options: string[];
  /** 该用什么控件作答 */
  inputType: PaperInputType;
  /** 官方给分点（written 才有） */
  points: PaperMarkPoint[];
  /** 题面图（站内相对路径）；题面在官方原件的图上时才有 */
  image: string;
  /** 官方作废题（不计分） */
  discounted: boolean;
}

/**
 * 把结构化卷面转成「页面怎么渲染」的纯视图模型。
 *
 * 为什么要单独一层：页面是 tsx（引 Taro ⇒ 离线打包跑不起来），把"哪题用什么控件、
 * 有哪些选项、哪些给分点、有没有题面图"放进纯函数，门禁就能**真的跑**它做行为级断言，
 * 而不是查源码里有没有某个符号。
 */
export function buildPaperQuestionViews(structure: PaperStructure | null): PaperQuestionView[] {
  if (!structure) return [];
  return structure.questions.map((q) => ({
    no: q.no,
    mark: q.mark,
    kind: q.kind,
    stem: q.stem,
    command: q.command || '',
    options: q.options.slice(),
    inputType:
      q.kind === 'mc'
        ? 'single'
        : q.kind === 'multi'
          ? 'multiple'
          : q.kind === 'numeric'
            ? 'number'
            : 'text',
    points: getPaperMarkPoints(structure, q.no),
    image: q.image || '',
    discounted: q.discounted === true
  }));
}

/* ------------------------------------------------------------------ *
 * 客观题本地判分
 * ------------------------------------------------------------------ */

/** 客观题（本地可判）vs 解答题（要 AI 按 ms 批改）。 */
export function isObjectivePaperQuestion(q: PaperQuestion): boolean {
  return q.kind === 'mc' || q.kind === 'multi' || q.kind === 'numeric';
}

/** 解答题。 */
export function isWrittenPaperQuestion(q: PaperQuestion): boolean {
  return q.kind === 'written';
}

/** 取出某题的给分点（ms 里按题号对齐）。 */
export function getPaperMarkPoints(structure: PaperStructure, no: string): PaperMarkPoint[] {
  const item = structure.markScheme.find((m) => m.no === no);
  return item ? item.points : [];
}

/**
 * 单题客观判分。返回 true = 得分（给满该题分值）。
 *
 *  · mc      ：选中项文本 ∈ 正确答案文本集合
 *  · multi   ：选中集合 == 正确答案集合（集合比较，顺序无关）
 *  · numeric ：与可接受答案数组中任一项在容差内相等
 *  · written ：不在这里判（返回 false —— 交给 AI）
 */
export function gradePaperObjectiveAnswer(q: PaperQuestion, response: PaperResponse): boolean {
  if (!q) return false;
  if (q.kind === 'written') return false;
  if (q.kind === 'mc') {
    if (typeof response !== 'string') return false;
    const picked = normalizePaperText(response);
    if (!picked) return false;
    return q.answer.some((a) => normalizePaperText(a) === picked);
  }
  if (q.kind === 'multi') {
    if (!Array.isArray(response)) return false;
    const picked = response.map((x) => normalizePaperText(x)).filter(Boolean);
    const expected = q.answer.map((x) => normalizePaperText(x)).filter(Boolean);
    if (!expected.length) return false;
    if (picked.length !== expected.length) return false;
    const sortedPicked = [...picked].sort();
    const sortedExpected = [...expected].sort();
    return sortedPicked.every((v, i) => v === sortedExpected[i]);
  }
  if (q.kind === 'numeric') {
    if (typeof response !== 'string') return false;
    if (!response.trim()) return false;
    return q.answer.some((a) => paperNumericEqual(a, response));
  }
  return false;
}

/**
 * 整卷客观题判分（按卷面顺序）。
 *
 * 未作答 = 0 分（不是「错」，但同样不得分）。解答题**不计入** ——
 * 它的分值由 AI 按评分标准给出，混进本地判分会算出假分。
 */
export function gradePaperObjective(
  structure: PaperStructure | null,
  responses: PaperResponses
): PaperObjectiveGrade[] {
  if (!structure) return [];
  const out: PaperObjectiveGrade[] = [];
  for (const q of structure.questions) {
    if (!isObjectivePaperQuestion(q)) continue;
    const response = responses ? responses[q.no] ?? null : null;
    const correct = gradePaperObjectiveAnswer(q, response);
    out.push({ no: q.no, mark: q.mark, awarded: correct ? q.mark : 0, correct });
  }
  return out;
}

/** 客观题小计。 */
export function sumPaperObjective(grades: PaperObjectiveGrade[]): { awarded: number; max: number } {
  return {
    awarded: grades.reduce((s, g) => s + g.awarded, 0),
    max: grades.reduce((s, g) => s + g.mark, 0)
  };
}

/* ------------------------------------------------------------------ *
 * 考试会话（离开页面后恢复作答）
 * ------------------------------------------------------------------ */

/** 会话存储 key 前缀（后面接 qp 的哈希 ⇒ 同一套卷各存各的）。 */
export const PAPER_SESSION_KEY_PREFIX = 'paper-exam-session:';

export interface PaperExamSession {
  /** 试卷 PDF 链接（= qp 原文），用于校验恢复的是不是同一套卷 */
  qp: string;
  /** 开考时刻（毫秒时间戳） */
  startedAt: number;
  /** 作答 */
  answers: PaperResponses;
  /** 交卷时刻（未交卷则没有） */
  finishedAt?: number;
}

/** 稳定短哈希（djb2）：同一 qp 永远得到同一个 key ⇒ 刷新/重进能续上。 */
function shortHash(value: string): string {
  let h = 5381;
  const s = String(value ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  }
  return h.toString(16);
}

/** 某套卷的会话存储 key（`paper-exam-session:` 前缀 + qp 的短哈希 ⇒ 各卷各存各的）。 */
export function paperSessionKey(qp: string): string {
  return PAPER_SESSION_KEY_PREFIX + shortHash(String(qp ?? ''));
}

/**
 * 保存考试会话；写失败**不抛**（页面层据此提示"进度没存上"）。
 *
 * ⚠️ 这里的 key 拼法与 `paperSessionKey` 刻意写成同一表达式（而不是调用它）：
 *    `verify-h5-coverage` 的 A3 组靠 `setStorageSync(<常量>)` 这个写法扫描本地键，
 *    换成函数调用就扫不到 ⇒ 新键会**逃过豁免登记**（"用户数据悄悄失忆"的那一类问题）。
 *    所以这里用常量前缀直拼，门禁扫得到、豁免表里也登记得到。
 */
export function savePaperExamSession(
  storage: QuestionBankStorage,
  session: PaperExamSession
): boolean {
  try {
    storage.setStorageSync(
      PAPER_SESSION_KEY_PREFIX + shortHash(String(session.qp ?? '')),
      session
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 读回考试会话。
 *
 * 返回 null 有两种含义，页面层要分开说：
 *  · 压根没有这一套卷的会话（正常）
 *  · 读到了但形状不对（数据坏了）
 * 页面层据此决定"从零开始"还是"提示存档损坏"。
 */
export function loadPaperExamSession(
  storage: QuestionBankStorage,
  qp: string
): { status: 'none' | 'ok' | 'corrupt'; session: PaperExamSession | null } {
  let raw: unknown;
  try {
    raw = storage.getStorageSync(paperSessionKey(qp));
  } catch {
    return { status: 'corrupt', session: null };
  }
  if (!raw || typeof raw !== 'object') return { status: 'none', session: null };
  const s = raw as Partial<PaperExamSession>;
  if (typeof s.qp !== 'string' || !s.qp) return { status: 'corrupt', session: null };
  if (typeof s.startedAt !== 'number' || !Number.isFinite(s.startedAt)) {
    return { status: 'corrupt', session: null };
  }
  const answers: PaperResponses =
    s.answers && typeof s.answers === 'object' ? (s.answers as PaperResponses) : {};
  return {
    status: 'ok',
    session: {
      qp: s.qp,
      startedAt: s.startedAt,
      answers,
      ...(typeof s.finishedAt === 'number' && Number.isFinite(s.finishedAt)
        ? { finishedAt: s.finishedAt }
        : {})
    }
  };
}

/** 真题作答阶段：exam=作答中，graded=已交卷（批改视图） */
export type PaperPhase = 'exam' | 'graded';

/** 一套卷在"本次进入"时的计时与阶段判定结果（纯数据，页面照单渲染） */
export interface PaperTiming {
  /** 剩余秒数；0 = 已到时或已交卷 */
  left: number;
  phase: PaperPhase;
  /** 是否恢复上次会话（false = 本次新开考） */
  resumed: boolean;
  /** 作答开始时刻（毫秒时间戳；新开考时为本次进入时刻） */
  startedAt: number;
}

/**
 * 真题模式本次进入的计时与阶段判定（纯函数，2026-12-01）。
 *
 * 为什么抽成服务层函数：页面绑着 Taro/React 渲染，离线门禁跑不了；
 * 而这套判定必须可测 —— "新会话不给倒计时赋初值"这个缺陷（left 保持
 * useState 初值 0 ⇒ 计时器首秒判定"到点"⇒ 自动交卷并把 finishedAt
 * 写盘 ⇒ 再进这卷永远只能看批改结果）正是在判定混在页面里时混进来的。
 *
 * 判定口径：
 *   · 无会话（新开考） ⇒ 剩余 = durationMin*60，phase=exam，startedAt=now
 *   · 有会话且已交卷   ⇒ 剩余 0，phase=graded（进页即批改视图，不重跑 AI 批改）
 *   · 有会话未交卷     ⇒ 剩余 = max(0, 时长 - 已耗时)，phase=exam
 */
export function resolvePaperTiming(input: {
  durationMin: number;
  session: PaperExamSession | null;
  now: number;
}): PaperTiming {
  const durationSec = Math.max(0, Math.floor(input.durationMin)) * 60;
  const s = input.session;
  if (!s) {
    return { left: durationSec, phase: 'exam', resumed: false, startedAt: input.now };
  }
  if (typeof s.finishedAt === 'number') {
    return { left: 0, phase: 'graded', resumed: true, startedAt: s.startedAt };
  }
  const elapsed = Math.max(0, Math.floor((input.now - s.startedAt) / 1000));
  return {
    left: Math.max(0, durationSec - elapsed),
    phase: 'exam',
    resumed: true,
    startedAt: s.startedAt
  };
}
