/**
 * 多体系真题「评分标准（mark scheme）」的**格式分派 + 给分点结构** —— 纯函数，零 I/O。
 *
 * ## 为什么要有这个模块（2026-12-14 实测）
 *
 * 站内那 11 份 CAIE 卷的评分标准是**转写**进来的；本轮要把多体系原件
 * （Edexcel / AQA / AP 的官方 mark scheme PDF）**解析**进来，于是撞上三套
 * 格式完全不同的官方评分标准：
 *
 * | 体系 | 版式 | 给分点的形态 |
 * |---|---|---|
 * | Edexcel | 三列（Question Number / Scheme / Marks） | Marks 列里的给分点**代码**（M1 / A1 / A1ft…）；小问总分写在**括号**里；整题总分写成 `11 marks` |
 * | AQA | 四列（Q / Answer / Marks / Comments） | Marks 列里的代码（B1 / M1 / A1…），表格末行单独一个数字 = 该小问总分；**Comments 列是 Guidance，不计分** |
 * | AP | 左右两栏（Model Solution / Scoring） | `Point N (PN)` 形式的**给分点编号**，按编号分组 |
 *
 * ### ★ Edexcel「按列索引取值会错位」的根因（实测定位）
 *
 * 评分标准 PDF **没有表格线**（`lines=0`，边框全是 `rects`），pdfplumber 的
 * `extract_tables()` 靠**矩形边**拼表；一旦题面里嵌了**嵌套表**（Edexcel 数学卷
 * 第 2 题 (a) 的 5×5 答案网格），外层表就被内层的列边**切碎**：
 *
 *   1. 外层表头明明是 3 列，内层表却让某些行变成 **9 列**，中间 6 个是空洞（HOLE）
 *      ⇒ 按列索引取值，第 2 列拿到的是**答案网格**而不是分值；
 *   2. 跨行合并的单元格（Scheme 与 Notes 段合并、Scheme 与 Marks 列合并）让
 *      **同一列在不同页上 x 边界都不一样**（第 6 页 33-87 / 第 9 页 33-90）；
 *   3. ★ 最要命的一条：**题号单元格是「竖排居中」的** —— 小问 (c) 那一格高 276pt，
 *      标签 `(c)` 被排在**格子垂直中央**（top=377），而它那 4 个给分点代码
 *      （M1 / A1 / A1ft / A1）排在 top=260…356，**在标签之前**。
 *      ⇒ 「按出现顺序把代码归给标签」必然错位（实测 Q1(c) 的 4 个点被记到了 (b)）。
 *   4. 「Question Number」是**竖排两行**（`Question` 在表头、`Number` 压进下一行），
 *      按单元格取文本时会把表头词**漏进第一道题**（实测取到 `Number 1.(a)`）。
 *
 * ⇒ 所以本模块**不按单元格/列索引取值**，而是：
 *   ① 用**表头单元格的几何**（x 区间）定出列边界（每页自己找，找不到就沿用上一页）；
 *   ② 用**词级坐标**（x0/top）把词归到列、归到行；
 *   ③ 题号一律用**题号模式**识别（`3.` / `(a)` / `3.(a)` / `1(a)`）；
 *   ④ 给分点代码归属**最近的题号标签**（不是「上一个标签」），
 *      并用官方自己写的 `N marks` / `(N)` 做**交叉校验**。
 *
 * ## 三态（刻意区分「能分」与「分不出来」）
 *
 *   · `format` 判定失败 ⇒ **走显式降级路径**（`degraded = true`），产出空给分点
 *     + 明确诊断，**不许硬套另一种格式**；
 *   · 官方标注的分值与给分点代码数对不上 ⇒ 记 `diagnostics`，由调用方决定是否入库。
 *
 * 判定逻辑只写一份：生成器（`.tools/parse-paper-mark-schemes.mjs`）与门禁
 * （`.tools/verify-paper-mark-schemes.mjs`）都直接调用它 —— 避免「脚本认一套、
 * 门禁验另一套」这种假绿（AGENTS 硬约束 18）。
 */

/** 词的几何（来自 PDF 抽取层）。 */
export interface GeometryWord {
  t: string;
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

/** 表格里一个单元格的几何 + 文本。 */
export interface GeometryCell {
  x0: number;
  x1: number;
  top: number;
  bottom: number;
  text: string;
}

/** 一张表：外框 + 列边 + 首行单元格（首行用来认表头）。 */
export interface GeometryTable {
  bbox: number[];
  cols: number[];
  row0: (GeometryCell | null)[];
}

/** 一页的几何。 */
export interface GeometryPage {
  page: number;
  width: number;
  height: number;
  words: GeometryWord[];
  tables: GeometryTable[];
}

/** 一份文档的几何。 */
export interface GeometryDoc {
  pages: GeometryPage[];
}

/** 支持的评分标准格式。`unknown` = 判定失败 ⇒ 走降级路径。 */
export type MarkSchemeFormat = 'edexcel' | 'aqa' | 'ap' | 'unknown';

export const MARK_SCHEME_FORMATS: readonly MarkSchemeFormat[] = ['edexcel', 'aqa', 'ap', 'unknown'];

/** 缺口原因闭集（不许自由发挥 —— 门禁按闭集校验）。 */
export type GapReason =
  | 'kind-not-pdf-table'
  | 'no-points-in-source'
  | 'extraction-failed'
  | 'not-attempted-this-round'
  /** 抽出的给分点分值合计与**官方声明的整题总分**对不上（解析还不完整） */
  | 'points-mismatch-declared-total';

export const GAP_REASONS: readonly GapReason[] = [
  'kind-not-pdf-table',
  'no-points-in-source',
  'extraction-failed',
  'not-attempted-this-round',
  'points-mismatch-declared-total'
];

/** 一个给分点。 */
export interface MarkPoint {
  /** 官方给分点编号（M1 / A1 / A1ft / B1 / P1…） */
  code: string;
  /** 该点分值 */
  mark: number;
  /** 给分点说明原文 */
  text: string;
}

/** 一个**小问**（part）及其给分点 —— 三种格式的共同中间层。 */
export interface SchemeBlock {
  /** 题号（'1' / '3'…） */
  question: string;
  /** 小问号（'(a)' / 'B'…）；题级汇总时为空串 */
  part: string;
  /** 原始标签（'3.(a)' / '1(a)' / 'A'） */
  label: string;
  /** 官方在该小问上标注的总分；没有就 null */
  declaredTotal: number | null;
  /** 给分点 */
  points: MarkPoint[];
  /** 方案正文（给分点说明的来源） */
  text: string;
  /** AQA 的 Comments 列（= Guidance，**不计分**，只作说明保留） */
  guidance?: string;
  /** 该小问上的异常记录 */
  diagnostics: string[];
}

/** 一道题的汇总。 */
export interface MarkQuestion {
  no: string;
  totalMark: number;
  /** 官方标注的整题总分（Edexcel 的 `11 marks` / AQA 各小问之和 / AP 的 `N points`） */
  declaredTotal: number | null;
  points: MarkPoint[];
  diagnostics: string[];
}

/** 评分标准解析结果。 */
export interface MarkSchemeParse {
  format: MarkSchemeFormat;
  /** 是否走了**显式降级路径**（格式判定失败） */
  degraded: boolean;
  blocks: SchemeBlock[];
  questions: MarkQuestion[];
  pointCount: number;
  totalMark: number;
  diagnostics: string[];
}

/** 格式判定的证据。 */
export interface FormatDetection {
  format: MarkSchemeFormat;
  /** 各格式命中的证据条数 */
  evidence: Record<string, number>;
  /** 判定依据（人类可读） */
  reason: string;
}

/** 题面（question paper）里的一道题。 */
export interface PaperQuestion {
  no: string;
  mark: number;
  stem: string;
  parts: PaperPart[];
  /** 题面 PDF 的 0 基页号 */
  pageIndex: number;
  diagnostics: string[];
}

/** 题面里的小问。 */
export interface PaperPart {
  label: string;
  text: string;
  mark: number;
}

/** 题面解析结果。 */
export interface QuestionPaperParse {
  format: MarkSchemeFormat;
  questions: PaperQuestion[];
  totalMark: number;
  diagnostics: string[];
}

/** 一行文本。 */
export interface TextLine {
  top: number;
  bottom: number;
  text: string;
  words: GeometryWord[];
}

/** ── 基础工具 ──────────────────────────────────────────────────────────── */

function normNum(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** 归一化文本：只保留小写字母与数字（用于题面/小问文本比对）。 */
export function normalizeText(s: unknown): string {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

/**
 * 两段文本是否「讲的是同一件事」：归一化后**公共前缀**够长。
 *
 * 用于 AP 的「评分标准里的某小问」↔「题面里的某小问」对齐 ——
 * AP 两边印的是同一道题的原题文字，实测可逐字对上。
 */
export function matchText(a: unknown, b: unknown, minPrefix = 24): boolean {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return false;
  const n = Math.min(x.length, y.length);
  let common = 0;
  while (common < n && x.charAt(common) === y.charAt(common)) common += 1;
  const need = Math.min(minPrefix, Math.min(x.length, y.length));
  return common >= need;
}

/** 词 → 行（按垂直中心聚类）。 */
export function buildLines(
  words: readonly GeometryWord[] | null | undefined,
  tol = 3
): TextLine[] {
  const list = (Array.isArray(words) ? words : []).filter(
    (w) => w && String(w.t || '').trim()
  );
  const sorted = [...list].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const buckets: { top: number; bottom: number; mid: number; words: GeometryWord[] }[] = [];
  for (const w of sorted) {
    const mid = (w.top + w.bottom) / 2;
    let target: (typeof buckets)[number] | null = null;
    for (const b of buckets) {
      if (Math.abs(b.mid - mid) <= tol) {
        target = b;
        break;
      }
    }
    if (!target) {
      target = { top: w.top, bottom: w.bottom, mid, words: [] };
      buckets.push(target);
    }
    target.words.push(w);
    target.top = Math.min(target.top, w.top);
    target.bottom = Math.max(target.bottom, w.bottom);
    target.mid = (target.top + target.bottom) / 2;
  }
  buckets.sort((a, b) => a.top - b.top);
  return buckets.map((b) => {
    const ws = [...b.words].sort((x, y) => x.x0 - y.x0);
    return {
      top: b.top,
      bottom: b.bottom,
      words: ws,
      text: ws.map((w) => w.t).join(' ')
    };
  });
}

/** ── 格式判定 ──────────────────────────────────────────────────────────── */

/** Edexcel 表头词。 */
const EDEXCEL_HEADER = ['scheme', 'marks'];
/** AQA 表头词。 */
const AQA_HEADER = ['answer', 'marks', 'comments'];
/** AP 给分点编号。 */
const AP_POINT_RE = /point\s+\d+\s*\(\s*p\d+\s*\)/i;

/**
 * 判定一份评分标准是哪种格式。
 *
 * 依据**表头词**（Edexcel/AQA）与**给分点编号**（AP）各自命中的证据条数；
 * 证据为 0 ⇒ `unknown`（⇒ 调用方必须走降级路径）。
 */
export function detectMarkSchemeFormat(doc: GeometryDoc | null | undefined): FormatDetection {
  const evidence: Record<string, number> = { edexcel: 0, aqa: 0, ap: 0 };
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  for (const page of pages) {
    for (const line of buildLines(page?.words)) {
      const lower = line.text.toLowerCase();
      const hasEdexcel =
        EDEXCEL_HEADER.every((h) => lower.indexOf(h) >= 0) &&
        (lower.indexOf('question') >= 0 || lower.indexOf('number') >= 0);
      const hasAqa = AQA_HEADER.every((h) => lower.indexOf(h) >= 0);
      if (hasEdexcel) evidence.edexcel += 1;
      if (hasAqa) evidence.aqa += 1;
      if (AP_POINT_RE.test(line.text)) evidence.ap += 1;
    }
  }
  const ranked = (Object.keys(evidence) as MarkSchemeFormat[]).sort(
    (a, b) => evidence[b] - evidence[a]
  );
  const top = ranked[0];
  const second = ranked[1];
  if (!top || evidence[top] === 0) {
    return {
      format: 'unknown',
      evidence,
      reason: `没有任何格式的表头/给分点证据（${JSON.stringify(evidence)}）⇒ 判定失败，走降级路径`
    };
  }
  if (evidence[top] === evidence[second] && evidence[top] > 0) {
    return {
      format: 'unknown',
      evidence,
      reason: `两种格式证据一样多（${top}=${evidence[top]}）⇒ 无法判定，走降级路径`
    };
  }
  return {
    format: top,
    evidence,
    reason: `${top} 命中 ${evidence[top]} 条证据（${JSON.stringify(evidence)}）`
  };
}

/** ── 列边界 ────────────────────────────────────────────────────────────── */

interface ColumnBounds {
  /** 题号列右边界 */
  qEnd: number;
  /** 方案列左右边界 */
  schemeStart: number;
  schemeEnd: number;
  /** 分值列左边界 */
  markStart: number;
  /** Guidance 列左边界（没有就是 null） */
  guidanceStart: number | null;
  /** 命中的表头词 */
  header: string;
}

/**
 * 从**表头单元格的几何**定出列边界。
 *
 * 为什么不按列索引：嵌套表会把外层行切成 9 列并留空洞（见文件头根因说明），
 * 固定列索引取值必然张冠李戴。这里只用表头单元格的 x 区间 —— 表头是**横跨整页宽**
 * 的那一行，不受嵌套表影响。
 */
export function findColumnBounds(
  page: GeometryPage | null | undefined,
  headerWords: readonly string[],
  fallback: ColumnBounds | null
): ColumnBounds | null {
  const tables = Array.isArray(page?.tables) ? (page as GeometryPage).tables : [];
  for (const table of tables) {
    const row0 = Array.isArray(table?.row0) ? table.row0 : [];
    const cells = row0.filter((c): c is GeometryCell => !!c);
    if (!cells.length) continue;
    const wanted = headerWords.filter((h) => h);
    const hit = cells.filter((c) =>
      wanted.some((h) => normalizeText(c.text) === normalizeText(h))
    );
    if (!hit.length) continue;
    const qCell = cells.find((c) => /question|number|^q$/i.test(normalizeText(c.text)));
    const schemeCell = cells.find((c) =>
      /scheme|answer|model|scoring/i.test(normalizeText(c.text))
    );
    const markCell = cells.find((c) =>
      /^marks?$|^score$|^pointvalue$/i.test(normalizeText(c.text))
    );
    const guidanceCell = cells.find((c) => /comments|guidance|notes/i.test(normalizeText(c.text)));
    if (!schemeCell || !markCell) continue;
    const bounds: ColumnBounds = {
      qEnd: qCell ? qCell.x1 : Math.max(0, schemeCell.x0 - 40),
      schemeStart: schemeCell.x0,
      schemeEnd: schemeCell.x1,
      markStart: markCell.x0,
      guidanceStart: guidanceCell ? guidanceCell.x0 : null,
      header: hit.map((c) => c.text).join(' | ')
    };
    /* 边界必须自洽（题号列在方案列左边，分值列在方案列右边） */
    if (bounds.qEnd > bounds.schemeStart || bounds.markStart < bounds.schemeEnd) continue;
    return bounds;
  }
  return fallback;
}

/** ── 给分点代码 ────────────────────────────────────────────────────────── */

/** 纯数字（= 该小问的总分）。 */
const BARE_NUMBER_RE = /^\d{1,3}$/;
/**
 * Marks 列里的记号：**代码**、**括号里的总分**、**裸数字总分**。
 *
 * ⚠️ 必须**先分出括号**再认代码：`A1(3)` 是「代码 A1 + 总分 3」，
 * 直接去括号会变成 `A13` —— 一个**不存在的给分点代码**（实测踩过）。
 *
 * 代码允许**小写**：AQA 实测有 `m1`（page 8/9），Edexcel 实测有 `dB1`（page 14）。
 * 只认大写会漏抽这些点（实测 AQA 的 `m1` 全被漏掉 ⇒ 题级总分对不上）。
 */
const MARK_TOKEN_SOURCE =
  '\\(\\s*(\\d{1,3})\\s*\\)|([A-Za-z]{1,2}\\d{1,2}(?:ft)?)|(\\d{1,3})';

/** 切 Marks 列的选项。 */
export interface SplitMarkOptions {
  /**
   * 是否把**裸数字**当成总分。
   *
   * AQA 要（表格末行的裸数字就是该小问总分，实测 `1` / `4` / `9`）；
   * Edexcel **不要** —— 方案正文会串进分值列，实测 `H is not 105`
   * 会被读成「105 分」，把整题总分带偏。
   */
  allowBareNumber?: boolean;
}

/** 把一段 Marks 列文本切成「代码」与「总分」。 */
export function splitMarkColumn(
  text: string,
  opts?: SplitMarkOptions | null
): { codes: string[]; total: number | null } {
  const codes: string[] = [];
  let total: number | null = null;
  const raw = String(text || '').trim();
  if (!raw) return { codes, total };
  const allowBare = !opts || opts.allowBareNumber !== false;
  if (BARE_NUMBER_RE.test(raw)) {
    return allowBare ? { codes, total: Number(raw) } : { codes, total: null };
  }
  const re = new RegExp(MARK_TOKEN_SOURCE, 'g');
  let m = re.exec(raw);
  while (m) {
    if (m[2]) codes.push(m[2]);
    else if (m[1] != null) total = Number(m[1]);
    else if (m[3] != null && allowBare) total = Number(m[3]);
    m = re.exec(raw);
  }
  return { codes, total };
}

/* ── 左右栏切分（AP 用） ──────────────────────────────────────────────── */

/**
 * ⚠ **不要**按「左右两栏之间的横向间隙」分栏（实测踩过）：
 *
 * AP 同一行上两栏之间的间隙实测只有 **16pt**，而右栏**内部**两个词之间的
 * 间隙实测有 **36pt**（`Analysis for one` | `Point 4 (P4)`）⇒
 * 「取最大间隙」会把右栏从中间切开，**漏掉 `Point 5 (P5)` 抬头**。
 *
 * ⇒ 分栏只能按 **x 起点**（右栏起点从表头 `Scoring` 单元格取），
 * 不能按字高（左右两栏字高完全相同）、也不能按间隙。
 */

/**
 * 从 Marks 列文本里取**括号里的总分**（Edexcel 用来标该小问的总分）。
 *
 * `M1 A1 (2)` ⇒ 2；`M1 A1 A1(3)` ⇒ 3；没有括号就 null。
 */
export function extractParenTotal(text: string): number | null {
  const raw = String(text || '');
  const re = new RegExp(MARK_TOKEN_SOURCE, 'g');
  let last: number | null = null;
  let m = re.exec(raw);
  while (m) {
    if (m[1] != null) last = Number(m[1]);
    m = re.exec(raw);
  }
  return last;
}

/** 给分点分值合计。 */
export function sumPointMarks(points: readonly MarkPoint[] | null | undefined): number {
  if (!Array.isArray(points)) return 0;
  return points.reduce((s, p) => s + normNum(p?.mark), 0);
}

/** ── Edexcel ───────────────────────────────────────────────────────────── */

/** Edexcel 题号标签：`3.` / `3. (a)`。 */
const EDEXCEL_QNUM_RE = /^(\d{1,2})\s*\./;
/** Edexcel 小问标签：`(a)` / `(b) (i)`。 */
const EDEXCEL_PART_RE = /^\(([a-z]{1,2})\)/i;

/**
 * 解析 Edexcel 评分标准（**题级**汇总）。
 *
 * 关键处理（根因见文件头）：
 *   · 列边界来自**表头单元格**（每页自己找，找不到沿用上一页）；
 *   · 题号只认「带数字的标签」（`3.`），小问标签 `(a)` **不带题号**；
 *   · ★ **给分点按「组」归属**：Marks 列里一个**括号总分** `(N)` 收掉一组，
 *     组内代码数应当 **等于 N**（实测 page 6 的 Q1：(a) 2 个、(b) 3 个、
 *     (c) 4 个、(d) 2 个 = 11，与官方 `11 marks` 一致）。
 *     **不能**按「最近的题号标签」归属 —— 题号格是**竖排居中**的，
 *     实测 Q1(c) 的 4 个代码排在标签**之前**，按最近标签会全部错位到 (b)；
 *   · 官方整题总分写在 Marks 列的 `11 marks` ⇒ 与给分点代码数**交叉校验**；
 *   · `Notes for Question N` 段里的内容**不计分**；
 *   · Marks 列里的**裸数字不认**（方案正文会串进分值列，实测 `H is not 105`
 *     会被读成 105 分）。
 */
export function parseEdexcelMarkScheme(doc: GeometryDoc | null | undefined): MarkSchemeParse {
  const diagnostics: string[] = [];
  const questions = new Map<string, MarkQuestion>();
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let bounds: ColumnBounds | null = null;
  let currentNo = '';
  let notesMode = false;
  /** 每题最后看到的小问号（只作诊断用）。 */
  const partLabels = new Map<string, string>();
  /** 当前这一组还没被括号总分收掉的给分点代码。 */
  let groupCodes: { code: string; text: string }[] = [];
  /** 标签还没出现时的组（先攒着，标签一来就挂上去）。 */
  let orphanGroup: { code: string; text: string }[] = [];

  const ensure = (no: string): MarkQuestion => {
    let q = questions.get(no);
    if (!q) {
      q = { no, totalMark: 0, declaredTotal: null, points: [], diagnostics: [] };
      questions.set(no, q);
    }
    return q;
  };

  for (const page of pages) {
    /* 本页自己有没有表头？有 ⇒ 这是**新的一张表** ⇒ 上一题的 Notes 段结束。
     * ⚠ Notes 段会**跨页**延续（实测 Q3 的 Notes 在 page 9 开头、page 10 继续），
     * 而下一题的**第一个给分点代码**可能排在该题标签**之前**
     * （题号格竖排居中）⇒ 只靠「看到题号标签」来解 Notes 会漏掉那一个代码。 */
    const own = findColumnBounds(page, ['scheme', 'marks'], null);
    if (own) {
      bounds = own;
      notesMode = false;
    }
    if (!bounds) {
      diagnostics.push(`第 ${page?.page} 页：找不到表头（Scheme/Marks）⇒ 该页不解析`);
      continue;
    }
    const lines = buildLines(page?.words);
    /* 本页方案正文行（给代码配说明文字） */
    const schemeLines = lines
      .map((l) => ({
        top: l.top,
        bottom: l.bottom,
        text: l.words
          .filter((w) => w.x0 >= bounds!.schemeStart && w.x1 <= bounds!.schemeEnd)
          .map((w) => w.t)
          .join(' ')
          .trim()
      }))
      .filter((x) => !!x.text);

    for (const line of lines) {
      const qWords = line.words.filter((w) => w.x1 <= bounds!.qEnd);
      const schemeWords = line.words.filter(
        (w) => w.x0 >= bounds!.schemeStart && w.x1 <= bounds!.schemeEnd
      );
      const markWords = line.words.filter((w) => w.x0 >= bounds!.markStart);
      const qText = qWords.map((w) => w.t).join(' ').trim();
      const schemeText = schemeWords.map((w) => w.t).join(' ').trim();
      const markText = markWords.map((w) => w.t).join(' ').trim();

      /* 题号：只认带数字的标签（表头词 Question/Number 先剥掉） */
      const qClean = qText.replace(/^(question|number)\s+/i, '').trim();
      const qNumMatch = EDEXCEL_QNUM_RE.exec(qClean);
      if (qNumMatch) {
        currentNo = qNumMatch[1];
        notesMode = false;
        ensure(currentNo);
        /* 之前攒下、还没归属的组 ⇒ 挂到这道题上 */
        if (orphanGroup.length) {
          const q = ensure(currentNo);
          for (const g of orphanGroup) q.points.push({ code: g.code, mark: 1, text: g.text });
          orphanGroup = [];
        }
      } else {
        /* 小问标签 `(b)` / `(b) (i)`：不带题号 ⇒ 只记小问号，不改当前题 */
        const partMatch = EDEXCEL_PART_RE.exec(qClean);
        if (partMatch && currentNo) partLabels.set(currentNo, `(${partMatch[1].toLowerCase()})`);
      }

      /* Notes 段：不是给分点 */
      if (/notes\s+for\s+question/i.test(schemeText)) {
        notesMode = true;
        continue;
      }

      /* 官方整题总分：`11 marks` */
      const marksTotal = /^(\d{1,3})\s*marks?$/i.exec(markText);
      if (marksTotal) {
        if (currentNo) ensure(currentNo).declaredTotal = Number(marksTotal[1]);
        continue;
      }

      if (notesMode) continue;

      /* 给分点代码：裸数字**不认** */
      const { codes, total } = splitMarkColumn(markText, { allowBareNumber: false });
      if (!codes.length && total == null) continue;
      const text = nearestSchemeLine(schemeLines, line);
      for (const code of codes) groupCodes.push({ code, text });

      /* 一个括号总分 = 一组结束 */
      if (total != null) {
        const group = groupCodes;
        groupCodes = [];
        if (group.length !== total) {
          diagnostics.push(
            `第 ${page?.page} 页：给分点组代码数(${group.length}) ≠ 组总分(${total})`
          );
        }
        if (!currentNo) {
          orphanGroup = orphanGroup.concat(group);
        } else {
          const q = ensure(currentNo);
          for (const g of group) q.points.push({ code: g.code, mark: 1, text: g.text });
        }
      }
    }
  }

  /* 文档结束还没被组总分收掉的代码 ⇒ 挂到当前题，并记一条诊断 */
  if (groupCodes.length) {
    if (currentNo) {
      const q = ensure(currentNo);
      for (const g of groupCodes) q.points.push({ code: g.code, mark: 1, text: g.text });
    }
    diagnostics.push(`有 ${groupCodes.length} 个给分点代码没有组总分收尾`);
    groupCodes = [];
  }

  const list = [...questions.values()].sort((a, b) => Number(a.no) - Number(b.no));
  for (const q of list) {
    q.totalMark = sumPointMarks(q.points);
    if (q.declaredTotal != null && q.declaredTotal !== q.totalMark) {
      q.diagnostics.push(
        `官方整题总分(${q.declaredTotal}) ≠ 给分点代码数(${q.points.length})`
      );
    }
  }
  return assembleParse('edexcel', list, blocksOfEdexcel(list, partLabels), diagnostics);
}

/** 找出与某个代码**垂直最近**的方案正文行（代码与它说明的那一行通常齐平）。 */
function nearestSchemeLine(
  lines: readonly { top: number; bottom: number; text: string }[],
  codeLine: TextLine
): string {
  if (!lines.length) return '';
  const mid = (codeLine.top + codeLine.bottom) / 2;
  let best = '';
  let bestDist = Number.POSITIVE_INFINITY;
  for (const l of lines) {
    const lmid = (l.top + l.bottom) / 2;
    const dist = l.top <= mid && mid <= l.bottom ? 0 : Math.abs(lmid - mid);
    if (dist < bestDist) {
      bestDist = dist;
      best = l.text;
    }
  }
  return best;
}

/** Edexcel：题级 ⇒ SchemeBlock（一个题一个块）。 */
function blocksOfEdexcel(
  questions: readonly MarkQuestion[],
  partLabels: ReadonlyMap<string, string>
): SchemeBlock[] {
  return questions.map((q) => ({
    question: q.no,
    part: partLabels.get(q.no) || '',
    label: `${q.no} ${partLabels.get(q.no) || ''}`.trim(),
    declaredTotal: q.declaredTotal,
    points: q.points,
    text: '',
    diagnostics: q.diagnostics.slice()
  }));
}

/** ── AQA ───────────────────────────────────────────────────────────────── */

/** AQA 题号 + 小问：`1(a)` / `1(b)(i)`。 */
const AQA_Q_RE = /^(\d{1,2})\s*(\([a-z]{1,2}\)(?:\s*\([a-z]{1,2}\))?)?/i;

/** AQA 的一个小问（含它的给分点）。 */
export interface AqaPartRec {
  question: string;
  part: string;
  label: string;
  points: MarkPoint[];
  declaredTotal: number | null;
}

/**
 * AQA 小问去重裁决：**同一小问重复出现**（= 另一套解法）时留哪一份？
 *
 * 判据用**官方题级总分**（`Question N total` 行）裁决，而不是猜：
 *   · 「每个小问只留第一次」合计 == 官方总分 ⇒ 用它；
 *   · 「重复的也都留」合计 == 官方总分 ⇒ 用它；
 *   · 都不匹配 ⇒ 用「只留第一次」，并记一条差额诊断（**不猜**）。
 */
export function reconcileRepeatedParts(
  parts: readonly AqaPartRec[],
  declaredTotal: number | null
): {
  chosen: AqaPartRec[];
  variant: 'unique' | 'all' | 'unknown';
  diagnostics: string[];
} {
  const list = Array.isArray(parts) ? parts : [];
  const diagnostics: string[] = [];
  const seen = new Set<string>();
  const unique = list.filter((p) => {
    const key = `${p.question}|${p.part}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const sumOf = (arr: readonly AqaPartRec[]) =>
    arr.reduce((s, p) => s + sumPointMarks(p.points), 0);
  if (declaredTotal != null) {
    if (sumOf(unique) === declaredTotal) return { chosen: unique, variant: 'unique', diagnostics };
    if (sumOf(list) === declaredTotal) return { chosen: list, variant: 'all', diagnostics };
    diagnostics.push(
      `官方题总分(${declaredTotal}) 与两种去重口径(${sumOf(unique)} / ${sumOf(list)}) 都不匹配 ⇒ 保留首次出现并记差额`
    );
    return { chosen: unique, variant: 'unknown', diagnostics };
  }
  return { chosen: unique, variant: 'unique', diagnostics };
}

/**
 * 解析 AQA 评分标准（**题级**汇总）。
 *
 * 四列：Q / Answer / Marks / Comments。
 * **Comments 列 = Guidance，不计分** —— 它是「阅卷老师的话」，不是给分点；
 * 这里只作为 `guidance` 留档，绝不进入 `points`。
 *
 * ★ 实测口径（2026-12-14，`aqa_maths_M2_2601` 18 页）：
 *   · Marks 列里既有**代码**（`B1` / `M1` / `A1ft`，也有**小写** `m1`），
 *     也有**裸数字** —— 裸数字是**该小问的总分**（`1` / `4` / `9`…）；
 *   · **官方整题总分**在每页最后一张表的 `Question N total` 行里
 *     （Answer 列写着 `Question 1 total`，Marks 列写着 `9`）⇒ 那里才是题级总分；
 *     旧实现把「各小问总分累加」当题级总分 ⇒ 每一题都算错。
 *   · Q 列底部那个**孤零零的数字是页码**（实测 `4` / `8` / `10` / `12` / `14` /
 *     `16` / `18`）⇒ 不能当题号；
 *   · 同一个小问可能在**两页**重复出现（实测 `4(b)`：page 10 是主解法，
 *     page 11 是**另一套解法**）⇒ 重复的不能重复计分，
 *     用**官方题级总分**裁决留哪一份；
 *   · 小问的代码与标签**不一定同行**（Q 列标签竖排居中，实测 `9(b)` 的第一个
 *     代码 `M1` 排在标签之前）⇒ 代码先攒着，收尾时按**垂直范围**归到标签上。
 */
export function parseAqaMarkScheme(doc: GeometryDoc | null | undefined): MarkSchemeParse {
  const diagnostics: string[] = [];
  const guidance = new Map<string, string[]>();
  const parts: AqaPartRec[] = [];
  /** 官方题级总分（`Question N total` 行） */
  const declared = new Map<string, number>();
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let bounds: ColumnBounds | null = null;
  let current: AqaPartRec | null = null;
  /** 还没归到小问上的代码（等标签/小问总分来收） */
  let pending: { code: string; text: string; y: number }[] = [];
  let pendingText = '';

  const flushPending = (target: AqaPartRec | null) => {
    if (!target) {
      pending = [];
      return;
    }
    for (const p of pending) target.points.push({ code: p.code, mark: 1, text: p.text });
    pending = [];
  };

  for (const page of pages) {
    const found = findColumnBounds(page, ['answer', 'marks', 'comments'], bounds);
    if (found) bounds = found;
    if (!bounds) {
      diagnostics.push(`第 ${page?.page} 页：找不到表头（Answer/Marks/Comments）⇒ 该页不解析`);
      continue;
    }
    for (const line of buildLines(page?.words)) {
      const qWords = line.words.filter((w) => w.x1 <= bounds!.qEnd);
      const answerWords = line.words.filter(
        (w) => w.x0 >= bounds!.schemeStart && w.x1 <= bounds!.schemeEnd
      );
      const guidanceStart = bounds!.guidanceStart;
      const markWords = line.words.filter(
        (w) =>
          w.x0 >= bounds!.markStart &&
          (guidanceStart == null || w.x1 <= guidanceStart)
      );
      const guidanceWords =
        guidanceStart == null
          ? []
          : line.words.filter((w) => w.x0 >= guidanceStart);
      const qText = qWords.map((w) => w.t).join(' ').trim();
      const answerText = answerWords.map((w) => w.t).join(' ').trim();
      const markText = markWords.map((w) => w.t).join(' ').trim();
      const guidanceText = guidanceWords.map((w) => w.t).join(' ').trim();

      /* Guidance（Comments 列）：留档但**绝不计分** */
      if (guidanceText && current) {
        const list = guidance.get(current.question) || [];
        list.push(guidanceText);
        guidance.set(current.question, list);
      }

      /* 官方题级总分行：`Question 1 total` + Marks 列的裸数字 */
      const totalRow = /question\s+(\d{1,2})\s+total/i.exec(answerText);
      if (totalRow) {
        const no = totalRow[1];
        const { total } = splitMarkColumn(markText, { allowBareNumber: true });
        if (total != null) {
          const prev = declared.get(no);
          if (prev == null) declared.set(no, total);
          else if (prev !== total) {
            diagnostics.push(`题 ${no} 的官方总分出现两个值（${prev} / ${total}）`);
          }
        }
        continue;
      }

      /* 题号 + 小问标签：`1(a)` / `4(b)(ii)`。
       * ⚠ Q 列底部的**页码**是孤零零的数字 ⇒ 没有小问括号的一律不认。 */
      const qm = AQA_Q_RE.exec(qText);
      if (qm && qm[2]) {
        const no = qm[1];
        const part = String(qm[2]).replace(/\s+/g, '');
        /* 攒着的代码到底属于上一个标签还是这个标签？按**垂直范围**判：
         * 标签落在攒着的代码的上下 40pt 内 ⇒ 属于这个标签（竖排居中）。 */
        if (pending.length) {
          const minY = pending[0].y;
          const maxY = pending[pending.length - 1].y;
          const inRange = line.top >= minY - 40 && line.top <= maxY + 40;
          if (!inRange) flushPending(current);
        }
        current = { question: no, part, label: `${no}${part}`, points: [], declaredTotal: null };
        parts.push(current);
      }

      const { codes, total } = splitMarkColumn(markText, { allowBareNumber: true });
      if (codes.length) {
        /* 给分点的说明 = 与它同一行的 Answer 列正文 */
        const text = (pendingText + ' ' + answerText).trim();
        pendingText = '';
        for (const code of codes) pending.push({ code, text, y: line.top });
      } else if (answerText) {
        pendingText = `${pendingText} ${answerText}`.trim();
      }
      /* Marks 列里的裸数字 = 该小问的总分 ⇒ 收掉这组代码 */
      if (total != null && !codes.length) {
        flushPending(current);
        if (current) current.declaredTotal = total;
      }
    }
  }
  flushPending(current);

  /* 题级汇总 */
  const byQuestion = new Map<string, AqaPartRec[]>();
  for (const p of parts) {
    const list = byQuestion.get(p.question) || [];
    list.push(p);
    byQuestion.set(p.question, list);
  }
  const questions: MarkQuestion[] = [];
  for (const no of [...byQuestion.keys()].sort((a, b) => Number(a) - Number(b))) {
    const list = byQuestion.get(no) || [];
    const declaredTotal = declared.has(no) ? (declared.get(no) as number) : null;
    const { chosen, variant, diagnostics: ds } = reconcileRepeatedParts(list, declaredTotal);
    const points: MarkPoint[] = [];
    for (const p of chosen) points.push(...p.points);
    const q: MarkQuestion = {
      no,
      totalMark: sumPointMarks(points),
      declaredTotal,
      points,
      diagnostics: ds.slice()
    };
    for (const p of chosen) {
      if (p.declaredTotal != null && p.declaredTotal !== p.points.length) {
        q.diagnostics.push(
          `小问 ${p.label}：官方小问总分(${p.declaredTotal}) ≠ 给分点数(${p.points.length})`
        );
      }
    }
    if (declaredTotal != null && declaredTotal !== q.totalMark) {
      q.diagnostics.push(
        `官方题总分(${declaredTotal}) ≠ 给分点数(${q.totalMark})（去重口径 ${variant}）`
      );
    }
    questions.push(q);
  }

  const blocks: SchemeBlock[] = questions.map((q) => ({
    question: q.no,
    part: '',
    label: q.no,
    declaredTotal: q.declaredTotal,
    points: q.points,
    text: '',
    guidance: (guidance.get(q.no) || []).join('\n') || undefined,
    diagnostics: q.diagnostics.slice()
  }));
  return assembleParse('aqa', questions, blocks, diagnostics);
}

/** ── AP ────────────────────────────────────────────────────────────────── */

/**
 * AP 评分标准右栏（Scoring）的起点：表头 `Scoring` 单元格的 x0。
 *
 * 找不到就沿用上一页（实测：题号页有表头，其余页没有）。
 */
export function findScoringColumnStart(
  page: GeometryPage | null | undefined,
  carry: number | null
): number | null {
  const tables = Array.isArray(page?.tables) ? (page as GeometryPage).tables : [];
  let best: number | null = null;
  for (const table of tables) {
    const row0 = Array.isArray(table?.row0) ? table.row0 : [];
    for (const c of row0.filter(Boolean)) {
      if (/^scoring$/i.test(normalizeText(c?.text))) {
        const x = Number(c?.x0);
        if (Number.isFinite(x) && (best == null || x > best)) best = x;
      }
    }
  }
  return best != null ? best : carry;
}

/**
 * AP 一行里属于**右栏（Scoring）**的词：`x0 >= 右栏起点`。
 *
 * 为什么不能按「字高」分栏：实测左右两栏的**字高完全相同**（≈11.0）⇒
 * 字高没有判别力；只能按 x 分栏。
 */
export function apScoringWords(
  line: TextLine | null | undefined,
  columnStart: number
): GeometryWord[] {
  const ws = Array.isArray(line?.words) ? line.words : [];
  if (!ws.length) return [];
  return ws.filter((w) => w.x0 >= columnStart);
}

/**
 * AP 给分点抬头：右栏里的 `Point N (PN)`。
 *
 * 判据是**三个词相邻**（`Point` / 数字 / `(PN)`）且 `Point` 落在右栏 ——
 * 旧实现只找「单独一个 point 单词」，于是散文里的 point 也被当成抬头
 * （实测每题抽出 13 个点、合计 78 分，而官方是 9 分）。
 */
export function findApPointTag(
  words: readonly GeometryWord[] | null | undefined,
  columnStart: number | null = null
): { code: string; index: number } | null {
  const ws = Array.isArray(words) ? words : [];
  for (let i = 0; i + 2 < ws.length; i++) {
    if (!/^point$/i.test(String(ws[i]?.t || ''))) continue;
    if (columnStart != null && Number(ws[i]?.x0) < columnStart) continue;
    if (!/^\d{1,2}$/.test(String(ws[i + 1]?.t || ''))) continue;
    const pm = /^\(\s*(p\d{1,2})\s*\)$/i.exec(String(ws[i + 2]?.t || ''));
    if (!pm) continue;
    return { code: pm[1].toUpperCase(), index: i };
  }
  return null;
}

/**
 * 解析 AP 评分标准（Scoring Guidelines）。
 *
 * 版式：左栏 = Model Solution（题面 + 标准解），右栏 = Scoring（给分点）。
 * 给分点以 `Point N (PN)` 抬头；**Scoring Notes 段**（`• P1 is earned for …`）
 * 是给分说明，**不是**给分点 —— 只认 `Point N (PN)` 抬头。
 *
 * ★ 实测口径（2026-12-14，`ap_math-cs_AB_2505` 27 页）：
 *   · 题号抬头在**页首**：`Question N 9 points`（`Question`@63、`9 points`@505）；
 *   · 给分点抬头恒为 `Point N (PN)`（`Point`@496、`(PN)`@532），全篇 54 条
 *     = 6 题 × 9 点；
 *   · 右栏起点逐页不同（p2=387 / p7=400 / p11=392 / p16=387 / p20=387 / p24=382）
 *     ⇒ 从表头 `Scoring` 单元格取，取不到沿用上一页；
 *   · 给分点说明 = **右栏**文字（不能整页累积；也不能靠「左右栏之间的间隙」
 *     分栏 —— 实测同一行两栏之间的间隙只有 16pt，而右栏**内部**的间隙有 36pt，
 *     按间隙切会漏掉 `Point 5 (P5)`）；
 *   · `Scoring Notes` 的 bullet 说明按（题号, 给分点编号）补充，
 *     覆盖不全（实测 Q1 8/9、Q4 8/9、Q5 8/9）⇒ **只能作补充**。
 */
export function parseApMarkScheme(doc: GeometryDoc | null | undefined): MarkSchemeParse {
  const diagnostics: string[] = [];
  const blocks: SchemeBlock[] = [];
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let currentQuestion = '';
  const questionTotals = new Map<string, number>();
  let partLabel = '';
  let partText = '';
  let block: SchemeBlock | null = null;
  let pending: { code: string; text: string[] } | null = null;
  /** 评分说明（Scoring Notes 的 bullet）：题号 → 给分点编号 → 说明 */
  const notes = new Map<string, Map<string, string>>();
  /** 右栏（Scoring）起点；找不到就沿用上一页 */
  let columnStart: number | null = null;

  const flushPoint = () => {
    if (pending && block) {
      block.points.push({
        code: pending.code,
        mark: 1,
        text: pending.text.join(' ').trim()
      });
    }
    pending = null;
  };
  const flushBlock = () => {
    flushPoint();
    if (block) blocks.push(block);
    block = null;
  };
  const newBlock = (): SchemeBlock => {
    flushBlock();
    block = {
      question: currentQuestion,
      part: partLabel,
      label: partLabel || currentQuestion,
      declaredTotal: null,
      points: [],
      text: partText,
      diagnostics: []
    };
    return block;
  };

  for (const page of pages) {
    columnStart = findScoringColumnStart(page, columnStart);
    if (columnStart == null) {
      diagnostics.push(`第 ${page?.page} 页：找不到 Scoring 栏起点 ⇒ 该页不解析`);
      continue;
    }
    for (const line of buildLines(page?.words)) {
      /* 页脚版权行（`© 2025 College Board`）不是给分点说明 ⇒ 跳过 */
      if (/©/.test(line.text)) continue;

      /* 评分说明 bullet：`• P1 is earned for …`（题号由最近的题号抬头携带） */
      const bullet = line.words.find((w) => w.t === '•' || w.t === '·');
      if (bullet) {
        const txt = line.words
          .filter((w) => w.x0 > bullet.x0)
          .map((w) => w.t)
          .join(' ')
          .trim();
        const m = /\bP(\d{1,2})\b/i.exec(txt);
        if (m && currentQuestion) {
          const map = notes.get(currentQuestion) || new Map<string, string>();
          const code = `P${m[1]}`;
          if (!map.has(code)) map.set(code, txt);
          notes.set(currentQuestion, map);
        }
        continue;
      }

      /* 题号抬头：`Question 1`（同一行右侧还有 `9 points` = 该题总分） */
      const qHead = /^question\s+(\d{1,2})\b/i.exec(line.text.trim());
      if (qHead) {
        flushBlock();
        currentQuestion = qHead[1];
        const declared = /(\d{1,3})\s*points\b/i.exec(line.text);
        if (declared) questionTotals.set(currentQuestion, Number(declared[1]));
        partLabel = '';
        partText = '';
        continue;
      }

      const scoring = apScoringWords(line, columnStart);

      /* 给分点抬头：右栏里的 `Point N (PN)` */
      const tag = findApPointTag(scoring, columnStart);
      if (tag) {
        flushPoint();
        const target = block ?? newBlock();
        const desc = scoring
          .slice(0, tag.index)
          .map((w) => w.t)
          .join(' ')
          .trim();
        pending = { code: tag.code, text: desc ? [desc] : [] };
        continue;
      }

      /* 左栏小问标签：行首单个大写字母（在左边界） */
      const first = line.words[0];
      if (first && /^[A-Z]$/.test(String(first.t || '')) && first.x0 <= 70) {
        flushBlock();
        partLabel = String(first.t);
        partText = line.words
          .slice(1)
          .map((w) => w.t)
          .join(' ')
          .trim();
        newBlock();
        continue;
      }

      /* 续行：**整行都在右栏**才算给分点说明的续行
       * （左栏的题面文字会偶尔越过右栏起点，不能整行照抄）。 */
      if (pending && scoring.length && line.words[0] && line.words[0].x0 >= columnStart - 10) {
        pending.text.push(scoring.map((w) => w.t).join(' ').trim());
      }
    }
  }
  flushBlock();

  /* 题级汇总 */
  const byQuestion = new Map<string, MarkQuestion>();
  for (const b of blocks) {
    const q = byQuestion.get(b.question) || {
      no: b.question,
      totalMark: 0,
      declaredTotal: null,
      points: [],
      diagnostics: []
    };
    q.points = q.points.concat(b.points);
    q.totalMark += sumPointMarks(b.points);
    byQuestion.set(b.question, q);
  }
  const questions = [...byQuestion.values()].sort((a, b) => Number(a.no) - Number(b.no));
  for (const q of questions) {
    const declared = questionTotals.get(q.no);
    q.declaredTotal = declared == null ? null : declared;
    /* 评分说明回填（bullet 覆盖不全 ⇒ 有就用 bullet，没有才用右栏原说明） */
    const map = notes.get(q.no);
    if (map) {
      for (const p of q.points) {
        const note = map.get(p.code);
        if (note) p.text = note;
      }
    }
    if (declared != null && declared !== q.totalMark) {
      q.diagnostics.push(
        `官方题分(${declared}) ≠ 给分点数(${q.points.length})`
      );
    }
  }
  return assembleParse('ap', questions, blocks, diagnostics);
}

/** ── 汇总 ──────────────────────────────────────────────────────────────── */

function assembleParse(
  format: MarkSchemeFormat,
  questions: readonly MarkQuestion[],
  blocks: readonly SchemeBlock[],
  diagnostics: string[]
): MarkSchemeParse {
  const list = questions.map((q) => ({
    no: q.no,
    totalMark: q.totalMark,
    declaredTotal: q.declaredTotal,
    points: q.points,
    diagnostics: q.diagnostics.slice()
  }));
  const pointCount = list.reduce((s, q) => s + q.points.length, 0);
  const totalMark = list.reduce((s, q) => s + q.totalMark, 0);
  return {
    format,
    degraded: false,
    blocks: blocks.map((b) => ({ ...b })),
    questions: list,
    pointCount,
    totalMark,
    diagnostics
  };
}

/**
 * 分派入口：判定格式 → 走对应解析器；**判定失败走显式降级路径**
 * （空给分点 + 明确诊断），**不硬套另一种格式**。
 */
export function parseMarkScheme(
  doc: GeometryDoc | null | undefined,
  opts?: { format?: MarkSchemeFormat } | null
): MarkSchemeParse {
  const detection = detectMarkSchemeFormat(doc);
  const forced = opts?.format;
  const format: MarkSchemeFormat =
    forced && forced !== 'unknown' ? forced : detection.format;
  if (format === 'unknown') {
    return {
      format: 'unknown',
      degraded: true,
      blocks: [],
      questions: [],
      pointCount: 0,
      totalMark: 0,
      diagnostics: [
        `格式判定失败 ⇒ 走降级路径，不产出给分点：${detection.reason}`
      ]
    };
  }
  const parse =
    format === 'edexcel'
      ? parseEdexcelMarkScheme(doc)
      : format === 'aqa'
        ? parseAqaMarkScheme(doc)
        : parseApMarkScheme(doc);
  parse.diagnostics.unshift(`格式判定：${detection.reason}`);
  return parse;
}

/** ── 题面（question paper）解析 ───────────────────────────────────────── */

/** Edexcel 题面：`(Total for Question 3 is 9 marks)`。 */
const EDEXCEL_TOTAL_RE = /\(total\s+for\s+question\s+(\d{1,2})\s+is\s+(\d{1,3})\s+marks?\)/i;
/** AQA 题面：`[1 mark]`。 */
const AQA_MARK_RE = /^\[(\d{1,3})\s*marks?\]$/i;

/**
 * 解析 Edexcel 题面：题号（`3.` 独占一行）、小问（`(a)`…）、分值（`(3)`）、
 * 每题总分（`Total for Question N is M marks`）。
 */
export function parseEdexcelQuestionPaper(doc: GeometryDoc | null | undefined): QuestionPaperParse {
  const diagnostics: string[] = [];
  const questions: PaperQuestion[] = [];
  const totals = new Map<string, number>();
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];

  let draft: PaperQuestion | null = null;
  let currentPart: PaperPart | null = null;

  const closePart = () => {
    currentPart = null;
  };
  const closeQuestion = () => {
    closePart();
    if (draft) {
      draft.mark = totals.get(draft.no) ?? draft.parts.reduce((s, p) => s + p.mark, 0);
      questions.push(draft);
    }
    draft = null;
  };

  pages.forEach((page, pageIdx) => {
    for (const line of buildLines(page?.words)) {
      const text = line.text.trim();
      const totalMatch = EDEXCEL_TOTAL_RE.exec(text);
      if (totalMatch) {
        totals.set(totalMatch[1], Number(totalMatch[2]));
        continue;
      }
      if (/^\d{1,2}\.$/.test(text)) {
        closeQuestion();
        draft = {
          no: text.slice(0, -1),
          mark: 0,
          stem: '',
          parts: [],
          pageIndex: pageIdx,
          diagnostics: []
        };
        continue;
      }
      if (!draft) continue;
      const markOnly = /^\((\d{1,3})\)$/.exec(text);
      if (markOnly) {
        if (currentPart) currentPart.mark = Number(markOnly[1]);
        continue;
      }
      const partMatch = /^(\([a-z]{1,2}\)(?:\s*\([a-z]{1,2}\))?)/i.exec(text);
      if (partMatch) {
        closePart();
        currentPart = {
          label: partMatch[1],
          text: text.slice(partMatch[1].length).trim(),
          mark: 0
        };
        draft.parts.push(currentPart);
        continue;
      }
      if (currentPart) {
        currentPart.text = currentPart.text ? `${currentPart.text}\n${text}` : text;
      } else {
        draft.stem = draft.stem ? `${draft.stem}\n${text}` : text;
      }
    }
  });
  closeQuestion();

  const totalMark = questions.reduce((s, q) => s + q.mark, 0);
  return { format: 'edexcel', questions, totalMark, diagnostics };
}

/**
 * 解析 AQA 题面：题号 + 小问在同一行（`2 (a) Find …`），分值 `[1 mark]`。
 */
export function parseAqaQuestionPaper(doc: GeometryDoc | null | undefined): QuestionPaperParse {
  const diagnostics: string[] = [];
  const questions: PaperQuestion[] = [];
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let draft: PaperQuestion | null = null;
  let currentPart: PaperPart | null = null;

  const closeQuestion = () => {
    if (draft) {
      draft.mark = draft.parts.reduce((s, p) => s + p.mark, 0);
      questions.push(draft);
    }
    draft = null;
    currentPart = null;
  };

  pages.forEach((page, pageIdx) => {
    for (const line of buildLines(page?.words)) {
      const text = line.text.trim();
      const markMatch = AQA_MARK_RE.exec(text);
      if (markMatch) {
        if (currentPart) currentPart.mark = Number(markMatch[1]);
        continue;
      }
      const qm = /^(\d{1,2})\s*(\([a-z]{1,2}\)(?:\s*\([a-z]{1,2}\))?)?/i.exec(text);
      if (qm) {
        if (!draft || draft.no !== qm[1]) {
          closeQuestion();
          draft = {
            no: qm[1],
            mark: 0,
            stem: '',
            parts: [],
            pageIndex: pageIdx,
            diagnostics: []
          };
        }
        currentPart = {
          label: qm[2] || '',
          text: text.slice(qm[0].length).trim(),
          mark: 0
        };
        draft.parts.push(currentPart);
        continue;
      }
      if (currentPart) {
        currentPart.text = currentPart.text ? `${currentPart.text}\n${text}` : text;
      } else if (draft) {
        draft.stem = draft.stem ? `${draft.stem}\n${text}` : text;
      }
    }
  });
  closeQuestion();

  const totalMark = questions.reduce((s, q) => s + q.mark, 0);
  return { format: 'aqa', questions, totalMark, diagnostics };
}

/**
 * 解析 AP 题面：题号（`2. The shaded region …`）、小问（`A. Find …`）。
 * 分值不在题面里 ⇒ 由评分标准的给分点数决定。
 */
export function parseApQuestionPaper(doc: GeometryDoc | null | undefined): QuestionPaperParse {
  const diagnostics: string[] = [];
  const questions: PaperQuestion[] = [];
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let draft: PaperQuestion | null = null;
  let currentPart: PaperPart | null = null;

  const closeQuestion = () => {
    if (draft) questions.push(draft);
    draft = null;
    currentPart = null;
  };

  pages.forEach((page, pageIdx) => {
    for (const line of buildLines(page?.words)) {
      const text = line.text.trim();
      const qm = /^(\d{1,2})\.\s+(.*)$/.exec(text);
      if (qm && line.words.length && line.words[0].x0 < 80) {
        closeQuestion();
        draft = {
          no: qm[1],
          mark: 0,
          stem: qm[2],
          parts: [],
          pageIndex: pageIdx,
          diagnostics: []
        };
        continue;
      }
      const pm = /^([A-Z])\.\s+(.*)$/.exec(text);
      if (pm && draft) {
        currentPart = { label: pm[1], text: pm[2], mark: 0 };
        draft.parts.push(currentPart);
        continue;
      }
      if (currentPart) {
        currentPart.text = `${currentPart.text}\n${text}`.trim();
      } else if (draft) {
        draft.stem = `${draft.stem}\n${text}`.trim();
      }
    }
  });
  closeQuestion();

  const totalMark = questions.reduce((s, q) => s + q.mark, 0);
  return { format: 'ap', questions, totalMark, diagnostics };
}

/** 题面解析的分派入口。 */
export function parseQuestionPaper(
  doc: GeometryDoc | null | undefined,
  format: MarkSchemeFormat
): QuestionPaperParse {
  if (format === 'edexcel') return parseEdexcelQuestionPaper(doc);
  if (format === 'aqa') return parseAqaQuestionPaper(doc);
  if (format === 'ap') return parseApQuestionPaper(doc);
  return {
    format: 'unknown',
    questions: [],
    totalMark: 0,
    diagnostics: ['格式判定失败 ⇒ 题面不解析']
  };
}

/** ── 对齐（评分标准 ⇄ 题面）────────────────────────────────────────────── */

/** 对齐结果。 */
export interface AlignResult {
  /** 题号 → 给分点 */
  groups: { no: string; points: MarkPoint[]; totalMark: number }[];
  /** 对不上的小问 */
  unmapped: { label: string; reason: string }[];
  diagnostics: string[];
}

/**
 * 把评分标准的给分点**挂到题面的题号**上。
 *
 * · Edexcel / AQA：评分标准自带题号 ⇒ 直接挂；题面里没有这道题 ⇒ 记 unmapped。
 * · AP：评分标准按**小问**给点，没有题号 ⇒ 拿**小问正文**去题面里找同一道题
 *   （两边印的是同一份原题，实测可逐字对上）；对不上 ⇒ unmapped（**不猜**）。
 */
export function alignMarkSchemeToQuestions(
  parse: MarkSchemeParse,
  qp: QuestionPaperParse
): AlignResult {
  const groups = new Map<string, MarkPoint[]>();
  const unmapped: { label: string; reason: string }[] = [];
  const diagnostics: string[] = [];

  if (parse.format === 'ap') {
    for (const block of parse.blocks) {
      if (!block.points.length) continue;
      const hit = findApQuestion(block, qp);
      if (!hit) {
        unmapped.push({
          label: block.label,
          reason: `AP 小问正文在题面里找不到同题（${block.text.slice(0, 40)}）`
        });
        continue;
      }
      const list = groups.get(hit.no) || [];
      list.push(...block.points);
      groups.set(hit.no, list);
    }
  } else {
    for (const block of parse.blocks) {
      if (!block.points.length) continue;
      const known = qp.questions.some((q) => q.no === block.question);
      if (!known) {
        unmapped.push({
          label: block.label,
          reason: `题面里没有第 ${block.question} 题`
        });
        continue;
      }
      const list = groups.get(block.question) || [];
      list.push(...block.points);
      groups.set(block.question, list);
    }
  }

  const out = [...groups.entries()]
    .map(([no, points]) => ({
      no,
      points,
      totalMark: sumPointMarks(points)
    }))
    .sort((a, b) => Number(a.no) - Number(b.no));

  return { groups: out, unmapped, diagnostics };
}

/** 在题面里找与 AP 小问对应的那道题。 */
function findApQuestion(block: SchemeBlock, qp: QuestionPaperParse): PaperQuestion | null {
  const probe = block.text || '';
  if (!probe) return null;
  const candidates = qp.questions.filter(
    (q) => q.parts.some((p) => matchText(p.text, probe, 20)) || matchText(q.stem, probe, 20)
  );
  if (candidates.length !== 1) return null;
  return candidates[0];
}

/** ── 缺口原因 ──────────────────────────────────────────────────────────── */

/** 把任意字符串归一到缺口原因闭集；不认识就 null。 */
export function normalizeGapReason(reason: unknown): GapReason | null {
  const s = String(reason == null ? '' : reason).trim();
  return (GAP_REASONS as string[]).indexOf(s) >= 0 ? (s as GapReason) : null;
}
