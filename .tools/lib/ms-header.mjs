#!/usr/bin/env node
/**
 * ms-header.mjs —— **表头行识别 + 列边界**（共享纯函数；抽取器与门禁共用同一份实现）。
 *
 * ## 为什么要抽成一层（2026-12-19 实测）
 *
 * 三个解析器（`ms-mark-points` / `ms-line-marks` / `ms-old-style`）都要先找表头行，
 * 但**各自写了一套「必须同时出现 Question/Answer/Marks/Guidance」的判据** ⇒
 * CAIE 实际印的列头一变，解析器就**在第一步放弃**（实测 264 份缺口卷卡在这里）。
 *
 * CAIE 真实印过的列头（实测）：
 *
 *   | 列头组合                                                  | 谁读不了 |
 *   |----------------------------------------------------------|----------|
 *   | `Question | Answer | Marks | Guidance`                   | —        |
 *   | `Question | Answer | Marks | Part Marks`（0580）         | mark-points（要 Guidance）|
 *   | `Question | Answer | Marks | Notes`（0500）              | mark-points（要 Guidance）|
 *   | `Question | Mark scheme | Mark | Guidance`（0610）       | **两个解析器都放弃**（没有 Answer）|
 *   | `Question | Expected | Answers | Marks | Additional | Guidance`（0610 旧）| 两个都放弃 |
 *   | `Question | Answer | Marks`（0620 三列）                   | mark-points（要 Guidance）|
 *   | `Question | Answer | Mark | Comments`（0620）              | 两个都放弃 |
 *   | `Question | Answer | Marks | Guidance for Examiners`（0610）| — |
 *
 * ## 判据：整行**全部是列标签**（不是「含有这些词」）
 *
 * ⚠ **不能只看「行里有没有这些词」**（2026-12-19 实测）：
 *   ms 的说明段落里到处是「mark scheme」「question paper」「Marks should be awarded…」
 *   （实测某卷里 `mark|scheme` 这个词组出现 **64** 次），
 *   把说明段落当成表头 ⇒ 列边界全错 ⇒ 满盘错账。
 *
 * ⇒ 正解：**表头行 = 整行的每个词都是列标签**（散文行必然混有普通词）。
 *   例：`Question Mark scheme Mark Guidance` ✔；`This mark scheme is published…` ✘。
 *
 * ## 两条硬约束（实测踩过的坑）
 *
 * ① **`Mark scheme` 里的 `Mark` 不是 Marks 列**：
 *    0610 的表头是 `Question@46 | Mark@240 scheme@269 | Mark@465 | Guidance@634`
 *    —— `Mark` 出现**两次**，第一次属于「Mark scheme」（答案列），第二次才是 Marks 列。
 *    ⇒ 取 Marks 标签时**必须排除后面紧跟 `scheme` 的那个 `Mark`**。
 *
 * ② **不能拿列头标签当列边界**：
 *    `Question` 标签居中在自己列上方（标签右缘 ≠ 题号右缘）。
 *    ⇒ Question 列右缘 = `questionLabel.x1 + 2`；
 *       Marks 列 = `[marksLabel.x0 - 6, marksLabel.x1 + 12]`（右缘放宽吃右对齐差）；
 *       Guidance 列左缘 = Marks 列右缘 + 2。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 多词列标签（先于单词标签匹配）。 */
const MULTI_LABELS = [
  { text: 'mark scheme', re: /^mark\s+scheme$/i, role: 'answer' },
  { text: 'markscheme', re: /^markscheme$/i, role: 'answer' },
  { text: 'part marks', re: /^part\s+marks$/i, role: 'guidance' },
  { text: 'partial marks', re: /^partial\s+marks$/i, role: 'guidance' },
  { text: 'guidance for examiners', re: /^guidance\s+for\s+examiners$/i, role: 'guidance' }
];

/** 单词列标签。 */
const SINGLE_LABELS = [
  { text: 'question', re: /^questions?$/i, role: 'question' },
  { text: 'qu', re: /^qu$/i, role: 'question' },
  { text: 'q', re: /^q$/i, role: 'question' },
  { text: 'answer', re: /^answers?$/i, role: 'answer' },
  { text: 'ans', re: /^ans$/i, role: 'answer' },
  { text: 'expected', re: /^expected$/i, role: 'answer' },
  { text: 'scheme', re: /^scheme$/i, role: 'answer' },
  { text: 'mark', re: /^marks?$/i, role: 'marks' },
  { text: 'guidance', re: /^guidance$/i, role: 'guidance' },
  { text: 'comments', re: /^comments?$/i, role: 'guidance' },
  { text: 'notes', re: /^notes?$/i, role: 'guidance' },
  { text: 'additional', re: /^additional$/i, role: 'guidance' },
  { text: 'total', re: /^total$/i, role: 'guidance' }
];

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 把一行的词**全部**按列标签解析（纯函数）。
 *
 * @param {Array} ws 一行的词
 * @returns {{question:object|null, answer:object|null, marks:object|null, guidance:object|null,
 *            leftover:string[], allLabels:boolean}}
 *   `leftover` = 没能当列标签的词（**非空 ⇒ 这一行不是表头**）。
 */
export function headerWordsOf(ws) {
  const list = Array.isArray(ws) ? ws : [];
  const found = { question: null, answer: null, marks: null, guidance: null };
  const leftover = [];
  let i = 0;
  while (i < list.length) {
    const w = list[i];
    const t = String(w.text || '').trim();
    if (!t) { i += 1; continue; }

    /* 多词标签优先（`Mark scheme` / `Part Marks` / `Guidance for Examiners`） */
    let matched = null;
    for (const ml of MULTI_LABELS) {
      const span = ml.re.source.split('\\s+').length;
      const slice = list.slice(i, i + span).map((x) => String(x.text || '').trim()).join(' ');
      if (ml.re.test(slice)) {
        matched = { role: ml.role, text: ml.text, x0: w.x0, x1: list[i + span - 1].x1 ?? w.x1 };
        i += span - 1;
        break;
      }
    }
    if (!matched) {
      for (const sl of SINGLE_LABELS) {
        if (sl.re.test(t)) {
          matched = { role: sl.role, text: sl.text, x0: w.x0, x1: w.x1 };
          break;
        }
      }
    }
    if (matched) {
      /* ⚠ `Mark scheme` 的第一个词归**答案列**（不是 Marks 列）—— MULTI_LABELS 已整体处理，
       *   这里再挡一次单词 `mark` 紧跟 `scheme` 的情况（多词匹配失败时的兜底）。 */
      const next = list[i + 1] ? String(list[i + 1].text || '').trim() : '';
      if (matched.role === 'marks' && /^scheme$/i.test(next)) {
        matched = { role: 'answer', text: 'mark scheme', x0: w.x0, x1: list[i + 1].x1 ?? w.x1 };
        i += 1;
      }
      if (!found[matched.role]) found[matched.role] = matched;
      i += 1;
      continue;
    }
    leftover.push(t);
    i += 1;
  }
  return { ...found, leftover, allLabels: leftover.length === 0 };
}

/**
 * 这一行**是不是表头行**（纯函数）。
 *
 * 判据：① **整行都是列标签**（`leftover` 为空）；② 题号列 + Marks 列都有；
 *      ③ 至少还有一个列标签（答案列或指导列）。
 *
 * ⚠ 不用「Guidance 必须有」—— 0620 的三列版式就没有它。
 * ⚠ 不用「Answer 必须有」—— 0610 写的是 `Mark scheme`。
 *
 * @param {Array} ws
 * @returns {boolean}
 */
export function isHeaderRow(ws) {
  const f = headerWordsOf(ws);
  if (!f.allLabels) return false;
  if (!f.question || !f.marks) return false;
  return !!(f.answer || f.guidance);
}

/**
 * 表头行的**指纹**（纯函数）：列标签名 + 各自的 x 位置。
 *
 * ⚠ 用 x 参与指纹，是为了让「同一列但不同版式」的行不被算成同一组；
 *   重复次数用来在**多个候选表头**里择优（真表头每页重复一次 ⇒ 次数最多）。
 *
 * @param {Array} ws
 * @returns {string|null}
 */
export function headerFingerprint(ws) {
  const f = headerWordsOf(ws);
  if (!f.allLabels) return null;
  if (!f.question || !f.marks) return null;
  if (!f.answer && !f.guidance) return null;
  const q = Math.round(f.question.x0 / 5) * 5;
  const a = f.answer ? Math.round(f.answer.x0 / 5) * 5 : -1;
  const m = Math.round(f.marks.x0 / 5) * 5;
  const g = f.guidance ? Math.round(f.guidance.x0 / 5) * 5 : -1;
  return `${f.question.text}@${q}|${f.answer ? f.answer.text : '-'}@${a}|${f.marks.text}@${m}|${f.guidance ? f.guidance.text : '-'}@${g}`;
}

/**
 * 在行序列里找表头行并给出列边界（纯函数）。
 *
 * ⚠ **多个候选表头时取重复次数最多的**（真表头每页重复一次 ⇒ 次数最多）；
 *   并列时取**最靠前**的 ⇒ 输出稳定。
 *
 * @param {Array} lines
 * @param {{marksLeftGap?:number, marksRightGap?:number}} [opts]
 * @returns {{index:number, questionRight:number, answerLeft:number, marksLeft:number,
 *            marksRight:number, guidanceLeft:number, words:string[], repeat:number}|null}
 */
export function detectHeaderRepeated(lines, opts = {}) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const marksLeftGap = Number.isFinite(Number(opts.marksLeftGap)) ? Number(opts.marksLeftGap) : 6;
  const marksRightGap = Number.isFinite(Number(opts.marksRightGap)) ? Number(opts.marksRightGap) : 12;

  const byFp = new Map();
  for (let i = 0; i < all.length; i += 1) {
    const fp = headerFingerprint(wordsOf(all[i]));
    if (!fp) continue;
    if (!byFp.has(fp)) byFp.set(fp, []);
    byFp.get(fp).push(i);
  }
  if (!byFp.size) return null;

  let bestList = null;
  for (const [, list] of byFp) {
    if (!bestList || list.length > bestList.length) bestList = list;
  }
  if (!bestList) return null;

  const i = bestList[0];
  const f = headerWordsOf(wordsOf(all[i]));
  const questionRight = f.question.x1 + 2;
  const marksLeft = f.marks.x0 - marksLeftGap;
  const marksRight = f.marks.x1 + marksRightGap;
  return {
    index: i,
    questionRight,
    answerLeft: questionRight + 2,
    marksLeft,
    marksRight,
    guidanceLeft: marksRight + 2,
    words: [f.question.text, f.answer ? f.answer.text : null, f.marks.text, f.guidance ? f.guidance.text : null]
      .filter(Boolean)
      .join('|'),
    repeat: bestList.length
  };
}

/**
 * **旧（严格）表头判据** —— 保留为**首选候选**（纯函数）。
 *
 * ⚠ 为什么保留（2026-12-19 实测）：
 *   换成宽松的共享层后，实测有 **19 份原本可答题的卷变成不可答**
 *   （新判据给的列边界与旧的不同 ⇒ 切出的列不一样 ⇒ Σ 对不上）。
 *   ⇒ 新判据**不能替换**旧判据，只能作为**新增候选**，
 *     由「官方总分对账择优」决定谁胜出（`ms-extract-select.mjs`）。
 *
 * ⚠ **逐解析器参数化**：`spec` 把三个解析器当年的**各自口径**原样搬进来，
 *   保证「legacy 路径」与 2026-12-19 之前的抽取结果**逐字一致** ⇒ 零回归。
 *
 *   | 解析器          | 题号词 | 答案词 | Marks 词 | 另需 Guidance | answerLeft | 左/右余量 |
 *   |-----------------|--------|--------|----------|---------------|------------|-----------|
 *   | `mark-points`   | question| answer | marks    | **是**        | q.x1+4     | 6 / 6    |
 *   | `line-marks`    | question| answer | marks    | 否            | q.x1+4     | gap / 12 |
 *   | `old-style`     | question| answer | mark(s)  | 否            | q.x1+4     | 6 / 12   |
 *   |                 | / qu   |        |          |              |            |           |
 *
 *   ⚠ `trim` 也要还原当年的差异：`mark-points` 当年**不 trim**，
 *     `line-marks` / `old-style` **trim** ⇒ 用 `spec.trim` 区分。
 *
 * @param {Array} lines
 * @param {{questionRe?:RegExp, answerRe?:RegExp, marksRe?:RegExp, guidanceRe?:RegExp|null,
 *          answerLeftOffset?:number, marksLeftGap?:number, marksRightGap?:number, trim?:boolean}} [spec]
 * @returns {{index:number, questionRight:number, answerLeft:number, marksLeft:number,
 *            marksRight:number, guidanceLeft:number}|null}
 */
export function detectHeaderStrict(lines, spec = {}) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const qRe = spec.questionRe || /^question$/i;
  const aRe = spec.answerRe || /^answer$/i;
  const mRe = spec.marksRe || /^marks$/i;
  const gRe = spec.guidanceRe || null;
  const trim = spec.trim === true;
  const txt = (w) => (trim ? String(w.text || '').trim() : String(w.text || ''));
  const answerLeftOffset = Number.isFinite(Number(spec.answerLeftOffset)) ? Number(spec.answerLeftOffset) : 4;
  const marksLeftGap = Number.isFinite(Number(spec.marksLeftGap)) ? Number(spec.marksLeftGap) : 6;
  const marksRightGap = Number.isFinite(Number(spec.marksRightGap)) ? Number(spec.marksRightGap) : 12;
  for (let i = 0; i < all.length; i += 1) {
    const ws = wordsOf(all[i]);
    const q = ws.find((w) => qRe.test(txt(w)));
    const a = ws.find((w) => aRe.test(txt(w)));
    const m = ws.find((w) => mRe.test(txt(w)));
    if (!q || !a || !m) continue;
    /* ⚠ `guidanceRe` 非空 ⇒ 该行**必须**还有一个 Guidance 列标签（mark-points 当年的四词判据） */
    if (gRe && !ws.some((w) => gRe.test(txt(w)))) continue;
    const questionRight = q.x1 + 2;
    const marksLeft = m.x0 - marksLeftGap;
    const marksRight = m.x1 + marksRightGap;
    return {
      index: i,
      questionRight,
      answerLeft: q.x1 + answerLeftOffset,
      marksLeft,
      marksRight,
      guidanceLeft: marksRight + 2
    };
  }
  return null;
}

/**
 * **旧**表头判据的默认口径（= `line-marks` 当年的那一套）—— 保留为**首选候选**（纯函数）。
 *
 * @param {Array} lines
 * @param {{marksLeftGap?:number, marksRightGap?:number}} [opts]
 * @returns {{index:number, questionRight:number, answerLeft:number, marksLeft:number,
 *            marksRight:number, guidanceLeft:number}|null}
 */
export function detectHeaderLegacy(lines, opts = {}) {
  return detectHeaderStrict(lines, {
    trim: true,
    answerLeftOffset: 4,
    marksLeftGap: Number.isFinite(Number(opts.marksLeftGap)) ? Number(opts.marksLeftGap) : 6,
    marksRightGap: Number.isFinite(Number(opts.marksRightGap)) ? Number(opts.marksRightGap) : 12
  });
}

export default {
  headerWordsOf,
  isHeaderRow,
  headerFingerprint,
  detectHeaderRepeated,
  detectHeaderStrict,
  detectHeaderLegacy
};
