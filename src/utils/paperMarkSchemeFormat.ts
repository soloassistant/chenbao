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

/** Edexcel/AQA 的给分点代码（M1 / A1 / A1ft / B2…）。 */
const CODE_RE = /^([A-Z]{1,2}\d{1,2}(?:ft)?)$/;
/** 纯数字（= 该小问的总分）。 */
const BARE_NUMBER_RE = /^\d{1,3}$/;
/**
 * Marks 列里的记号：**代码**、**括号里的总分**、**裸数字总分**。
 *
 * ⚠️ 必须**先分出括号**再认代码：`A1(3)` 是「代码 A1 + 总分 3」，
 * 直接去括号会变成 `A13` —— 一个**不存在的给分点代码**（实测踩过）。
 */
const MARK_TOKEN_SOURCE = '\\(\\s*(\\d{1,3})\\s*\\)|([A-Z]{1,2}\\d{1,2}(?:ft)?)|(\\d{1,3})';

/** 把一段 Marks 列文本切成「代码」与「总分」。 */
export function splitMarkColumn(text: string): { codes: string[]; total: number | null } {
  const codes: string[] = [];
  let total: number | null = null;
  const raw = String(text || '').trim();
  if (!raw) return { codes, total };
  if (BARE_NUMBER_RE.test(raw)) return { codes, total: Number(raw) };
  const re = new RegExp(MARK_TOKEN_SOURCE, 'g');
  let m = re.exec(raw);
  while (m) {
    if (m[2]) codes.push(m[2]);
    else if (m[1] != null) total = Number(m[1]);
    else if (m[3] != null) total = Number(m[3]);
    m = re.exec(raw);
  }
  return { codes, total };
}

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
 *   · 题号只认「带数字的标签」（`3.`），小问标签 `(a)` **不带题号** ——
 *     这样「最近的带题号标签」就等于「当前题」，**不受竖排居中影响**；
 *   · 官方整题总分写在 Marks 列的 `11 marks` ⇒ 拿来与给分点代码数**交叉校验**；
 *   · `Notes for Question N` 段里的代码**不计入**给分点。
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
  /** 当前题的方案正文行（按垂直位置），用来给代码配说明文字。 */
  let schemeLines: { top: number; bottom: number; text: string }[] = [];

  const ensure = (no: string): MarkQuestion => {
    let q = questions.get(no);
    if (!q) {
      q = { no, totalMark: 0, declaredTotal: null, points: [], diagnostics: [] };
      questions.set(no, q);
    }
    return q;
  };

  for (const page of pages) {
    const found = findColumnBounds(page, ['scheme', 'marks'], bounds);
    if (found) bounds = found;
    if (!bounds) {
      diagnostics.push(`第 ${page?.page} 页：找不到表头（Scheme/Marks）⇒ 该页不解析`);
      continue;
    }
    const lines = buildLines(page?.words);

    /* 本页带题号的标签（题号 + 垂直位置）—— 代码按**最近的题号标签**归属 */
    const pageLabels: { no: string; y: number }[] = [];
    for (const line of lines) {
      const qText = line.words
        .filter((w) => w.x1 <= bounds!.qEnd)
        .map((w) => w.t)
        .join(' ')
        .trim()
        .replace(/^(question|number)\s+/i, '')
        .trim();
      const m = EDEXCEL_QNUM_RE.exec(qText);
      if (m) pageLabels.push({ no: m[1], y: (line.top + line.bottom) / 2 });
    }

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
      const marksTotal = /(\d{1,3})\s*marks?\b/i.exec(markText);
      if (marksTotal) {
        if (currentNo) ensure(currentNo).declaredTotal = Number(marksTotal[1]);
        continue;
      }

      /* 给分点代码：归属**最近的带题号标签**（题号格竖排居中 ⇒ 代码可能排在标签之前） */
      if (markText && !notesMode) {
        const { codes } = splitMarkColumn(markText);
        if (codes.length) {
          const mid = (line.top + line.bottom) / 2;
          let owner = '';
          let bestDist = Number.POSITIVE_INFINITY;
          for (const label of pageLabels) {
            const dist = Math.abs(label.y - mid);
            if (dist < bestDist) {
              bestDist = dist;
              owner = label.no;
            }
          }
          if (!owner) owner = currentNo;
          if (!owner) {
            diagnostics.push(`第 ${page?.page} 页：给分点代码 ${codes.join(',')} 找不到题号归属`);
          } else {
            const q = ensure(owner);
            const text = nearestSchemeLine(schemeLines, line);
            for (const code of codes) {
              q.points.push({ code, mark: 1, text });
            }
          }
        }
      }
      if (!currentNo) continue;

      /* 方案正文 */
      if (schemeText && !notesMode) {
        schemeLines.push({ top: line.top, bottom: line.bottom, text: schemeText });
      }
    }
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

/**
 * 解析 AQA 评分标准（**题级**汇总）。
 *
 * 四列：Q / Answer / Marks / Comments。
 * **Comments 列 = Guidance，不计分** —— 它是「阅卷老师的话」，不是给分点；
 * 这里只作为 `guidance` 留档，绝不进入 `points`。
 */
export function parseAqaMarkScheme(doc: GeometryDoc | null | undefined): MarkSchemeParse {
  const diagnostics: string[] = [];
  const questions = new Map<string, MarkQuestion>();
  const guidance = new Map<string, string[]>();
  const partTotals = new Map<string, number>();
  const pages = Array.isArray(doc?.pages) ? (doc as GeometryDoc).pages : [];
  let bounds: ColumnBounds | null = null;
  let currentNo = '';
  let pendingText = '';

  const ensure = (no: string): MarkQuestion => {
    let q = questions.get(no);
    if (!q) {
      q = { no, totalMark: 0, declaredTotal: null, points: [], diagnostics: [] };
      questions.set(no, q);
    }
    return q;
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

      /* Q 列：`1(a)` */
      const qm = AQA_Q_RE.exec(qText);
      if (qm) {
        currentNo = qm[1];
        ensure(currentNo);
      }
      if (!currentNo) continue;

      /* Guidance（Comments 列）：留档但**绝不计分** */
      if (guidanceText) {
        const list = guidance.get(currentNo) || [];
        list.push(guidanceText);
        guidance.set(currentNo, list);
      }

      const q = ensure(currentNo);
      if (markText) {
        const { codes, total } = splitMarkColumn(markText);
        if (codes.length) {
          /* 给分点的说明 = 与它同一行的 Answer 列正文 */
          const text = (pendingText + ' ' + answerText).trim();
          pendingText = '';
          for (const code of codes) {
            q.points.push({ code, mark: 1, text });
          }
        } else if (answerText) {
          pendingText = `${pendingText} ${answerText}`.trim();
        }
        if (total != null) {
          partTotals.set(currentNo, (partTotals.get(currentNo) || 0) + total);
        }
      } else if (answerText) {
        pendingText = `${pendingText} ${answerText}`.trim();
      }
    }
  }

  const list = [...questions.values()].sort((a, b) => Number(a.no) - Number(b.no));
  for (const q of list) {
    q.totalMark = sumPointMarks(q.points);
    const declared = partTotals.get(q.no);
    if (declared != null) {
      q.declaredTotal = declared;
      if (declared !== q.totalMark) {
        q.diagnostics.push(
          `官方各小问总分之和(${declared}) ≠ 给分点代码数(${q.points.length})`
        );
      }
    }
  }
  const blocks: SchemeBlock[] = list.map((q) => ({
    question: q.no,
    part: '',
    label: q.no,
    declaredTotal: q.declaredTotal,
    points: q.points,
    text: '',
    guidance: (guidance.get(q.no) || []).join('\n') || undefined,
    diagnostics: q.diagnostics.slice()
  }));
  return assembleParse('aqa', list, blocks, diagnostics);
}

/** ── AP ────────────────────────────────────────────────────────────────── */

/**
 * 解析 AP 评分标准（Scoring Guidelines）。
 *
 * 版式：左栏 = Model Solution（题面 + 标准解），右栏 = Scoring（给分点）。
 * 给分点以 `Point N (PN)` 抬头；**Scoring Notes 段**（`• P1 is earned for …`）
 * 是给分说明，**不是**给分点 —— 只认 `Point N (PN)` 抬头。
 *
 * 每个**小问**（A / B / C…）一个块：块里带该小问的给分点 + 小问正文，
 * 用来和题面里的同一道题对上（两边印的是同一份原题）。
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
    for (const line of buildLines(page?.words)) {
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

      /* 给分点抬头：`Point 1 (P1)` */
      const pointWord = line.words.find((w) => /^point$/i.test(w.t));
      if (pointWord) {
        flushPoint();
        const codeMatch = /\(\s*(p\d{1,2})\s*\)/i.exec(line.text);
        const target = block ?? newBlock();
        const code = codeMatch
          ? codeMatch[1].toUpperCase()
          : `P${target.points.length + 1}`;
        const desc = line.words
          .filter((w) => w.x1 <= pointWord.x0)
          .map((w) => w.t)
          .join(' ')
          .trim();
        pending = { code, text: desc ? [desc] : [] };
        continue;
      }

      /* 左栏小问标签：`A` / `B` / `C`（单个大写字母，且在左边界） */
      const partWord = line.words.find((w) => /^[A-Z]$/.test(w.t) && w.x0 < 90);
      if (partWord) {
        flushBlock();
        partLabel = partWord.t;
        partText = line.words
          .filter((w) => w.x1 > partWord.x1)
          .map((w) => w.t)
          .join(' ')
          .trim();
        newBlock();
        continue;
      }

      if (pending) {
        pending.text.push(line.text.trim());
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
