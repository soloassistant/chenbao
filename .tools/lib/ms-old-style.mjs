#!/usr/bin/env node
/**
 * ms-old-style.mjs —— **老版式**官方 ms 的解析（2015–2017 的卷，纯函数）。
 *
 * ## 为什么要有第四个解析器（2026-12-17 实测）
 *
 * 已有的三个解析器都假设「表里有列头」：
 *   · `ms-mark-points.mjs`：四列表 `Question｜Answer｜Marks｜Guidance`，Marks 列是给分码；
 *   · `ms-answers.mjs`：客观题答案表；
 *   · `ms-line-marks.mjs`：Marks 列是每行分值（裸数字）。
 *
 * 但 2015–2017 的卷是**另一个世界**（实测 9702/22 m16、9709/12 m16、9701/22 m16）：
 *   ① **可能根本没有列头**（9702/22 m16：表里没有任何列头行，只有正文 + 右侧一列给分码）；
 *   ② 列头词也会**变体**：`Question｜Answer｜Mark｜Total`（第四列叫 Total 不是 Guidance）、
 *      `Qu｜Answer｜Mark`（Qu = Question 缩写、Mark 单数）；
 *   ③ Marks 列的记法有三种：**给分码**（`B1`/`A1`）、**裸数字**、**方括号**（`[1]`）；
 *   ④ **小问总分有时不印** ⇒ 只能做**卷级对账**（Σ 给分点 == 封面总分）。
 *
 * ## 本族的判据（实测口径）
 *
 *   · 封面总分有两种写法：`Maximum Mark: N` 与 `maximum raw mark N`（**无冒号**）；
 *   · 若 Marks 列右侧还有一列 `[N]` ⇒ 那是**小问官方总分**（可做小问级对账）；
 *   · 若没有 ⇒ 只能**卷级对账**：Σ(Marks 列各行分值) == 封面总分。
 *
 * ⚠ 对账不过 ⇒ 这份卷**不进可答题集合**（口径：官方自己写的总分说了算，不许我们自己猜）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/* ⚠ 表头识别已抽到**共享纯函数** `ms-header.mjs`（2026-12-19）：
 *   本文件里的 H_* 列头常量保留给内部老用途；取列边界一律走共享层
 *   （别名 + 跨页重复校验 ⇒ 说明段落里的同名词不会被误当成表头）。 */
import { detectHeaderRepeated, detectHeaderStrict } from './ms-header.mjs';

/**
 * 老版式**当年的旧表头口径**（2026-12-19 之前，逐字还原）。
 *
 * ⚠ 当年：题号词认 `question` / `qu`，Marks 词认 `mark` / `marks`（单数也算），
 *   答案词只认 `answer`，且**要 trim** 词文本。
 */
export const LEGACY_HEADER_SPEC = {
  questionRe: /^(question|qu)$/i,
  answerRe: /^answer$/i,
  marksRe: /^marks?$/i,
  answerLeftOffset: 4,
  marksLeftGap: 6,
  marksRightGap: 12,
  trim: true
};

/** 给分码：`B1` / `*M1` / `A1f` / `B1FT`。 */
const CODE = /^\*?\(?([A-Z]{1,2})(\d)(?:,\d+,\d+)?\)?([Ff](?:[Tt])?)?$/;
/** 方括号记法：`[1]`。 */
const BRACKET = /^\[(\d{1,2})\]$/;
/** 裸数字：`1`。 */
const BARE = /^\d{1,2}$/;
/** 列头词已抽到共享层 `ms-header.mjs`（2026-12-19）：别名 + 「整行都是列标签」判据。 */
/** 小问号片段：`1` / `(a)` / `(i)` / `(ii)`。 */
const PART_TOKEN = /^(?:\d{1,2}|\([a-z]{1,3}\))$/;
/**
 * 连写小问号：`1(a)` / `1(b)(ii)` —— 一整词就是「题号 + 字母段(+罗马段)」。
 *
 * ⚠ 2026-12-18 实测：9702/0625 等卷把小问号**与答案同行印成连写形态**
 *   （`1(a) scalars: kinetic energy, power, work A1`），
 *   而老版式的切词只认「独立成词的 `1` 或 `(a)`」⇒ 这些卷全部落进
 *   `有给分点但认不出所属小问`（实测 467 份同族）⇒ 整族被判不可答题。
 *   ⇒ 连写形态也要拆成「词片段」（`1(a)` ⇒ `1` + `(a)`）再走 mergePartTokens。
 */
const GLUED_PART = /^(\d{1,2})((?:\([a-z]{1,3}\)){1,2})$/i;

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 给分码的 x 众数（没有列头时用它反推 Marks 列）。
 *
 * @param {Array} lines
 * @returns {number|null} x（取整到 10）
 */
export function modalCodeX(lines) {
  const xs = new Map();
  for (const l of lines || []) {
    for (const w of wordsOf(l)) {
      if (!CODE.test(String(w.text || '').trim())) continue;
      const k = Math.round(w.x0 / 10) * 10;
      xs.set(k, (xs.get(k) || 0) + 1);
    }
  }
  let best = null;
  let bestN = 0;
  for (const [x, n] of xs) {
    if (n > bestN) { best = x; bestN = n; }
  }
  return best;
}

/**
 * 判定这一份 ms 属于**哪一档**老版式，并给出列边界（纯函数）。
 *
 * @param {Array} lines
 * @returns {{kind:string, marksLeft:number, marksRight:number, questionRight:number|null,
 *            answerLeft:number|null, hasHeader:boolean, headerWords:string[]}}
 *   kind：`header-code`（有列头、Marks 列是给分码）｜`header-bracket`（有列头、Marks 列是方括号）
 *         ｜`no-header`（没有列头，靠给分码 x 众数反推）
 */
export function detectOldLayout(lines, opts = {}) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  /* ── ① 有列头？ ──
   * ⚠ **两种口径都在**（2026-12-19）：
   *   · `legacy`（默认）：旧判据（`Question/Qu + Answer + Mark(s)`）—— **首选**。
   *   · `shared`：共享层（列头别名 + 「整行都是列标签」+ 跨页重复择优）—— **新增候选**。
   * ⚠ **不能只留 shared**（实测）：换过去后有 19 份原本可答题的卷变成不可答。 */
  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';
  const hdr =
    headerMode === 'shared'
      ? detectHeaderRepeated(all, { marksLeftGap: 6, marksRightGap: 12 })
      : detectHeaderStrict(all, LEGACY_HEADER_SPEC);
  if (hdr) {
    const i = hdr.index;
    const ws = wordsOf(all[i]);
    const m = { x0: hdr.marksLeft + 6, x1: hdr.marksRight - 12 };
    const headerWords = ws.map((w) => String(w.text || '').trim());
    /* ⚠ 有没有 **Guidance** 列？—— 有 ⇒ 这是**现代四列表**（Marks 列是给分码/裸数字），
     *   归 `ms-mark-points.mjs` / `ms-line-marks.mjs` 管，**不归老版式**管
     *   （实测 0610/0620 的 Paper 3：Question｜Answer｜Marks｜Guidance + 裸数字）。
     *   老卷的第四列叫 `Total` / `Part marks` / 干脆没有 ⇒ 才是老版式。 */
    const hasGuidance = ws.some((w) => /^guidance$/i.test(String(w.text || '').trim()));
    /* Marks 列的记法：先看有没有方括号、再看有没有给分码 */
    let bracket = false;
    let code = false;
    for (let k = i + 1; k < all.length; k += 1) {
      const kws = wordsOf(all[k]);
      const mw = kws.filter((w) => w.x0 >= hdr.marksLeft && w.x1 <= hdr.marksRight);
      for (const w of mw) {
        const t = String(w.text || '').trim();
        if (BRACKET.test(t)) bracket = true;
        else if (CODE.test(t)) code = true;
      }
      if (bracket || code) break;
    }
    return {
      kind: bracket ? 'header-bracket' : 'header-code',
      marksLeft: hdr.marksLeft,
      marksRight: hdr.marksRight,
      questionRight: hdr.questionRight,
      answerLeft: hdr.answerLeft,
      hasHeader: true,
      hasGuidance,
      headerIndex: i,
      headerWords
    };
  }

  /* ── ② 没有列头 ⇒ 用给分码的 x 众数反推 Marks 列 ── */
  const mx = modalCodeX(all);
  if (mx === null) {
    return {
      kind: 'unknown',
      marksLeft: 0,
      marksRight: 0,
      questionRight: null,
      answerLeft: null,
      hasHeader: false,
      headerWords: []
    };
  }
  return {
    kind: 'no-header',
    marksLeft: mx - 10,
    marksRight: mx + 34,
    questionRight: null,
    answerLeft: null,
    hasHeader: false,
    hasGuidance: false,
    headerWords: []
  };
}

/**
 * 小问号：由**行首**的片段拼出来（`1` + `(a)` + `(i)` ⇒ `1(a)(i)`）。
 *
 * ⚠ 不能用 x 边界切 Question 列：老卷的**答案文字会挤进列头右缘**
 *   （实测 9702/22 m16：`1`@49.6、`(a)`@70.9–97.1，而答案 `metre`@92.1 —— 两者 x 重叠）。
 * ⇒ 只能用「行首连续的小问号片段」。
 *
 * @param {Array<{text:string}>} ws 行的词
 * @returns {{no:string|null, rest:Array}} no = 拼出的小问号；rest = 剩下的词（答案文字）
 */
export function splitPartTokens(ws) {
  const list = Array.isArray(ws) ? ws : [];
  let i = 0;
  const tokens = [];
  while (i < list.length && PART_TOKEN.test(String(list[i].text || '').trim())) {
    tokens.push(String(list[i].text || '').trim());
    i += 1;
  }
  /* 连写小问号：行首整词 `1(a)` / `1(b)(ii)` ⇒ 拆成 `1` + `(a)`…（一个片段都没取到时才试） */
  if (i === 0 && list.length) {
    const m = GLUED_PART.exec(String(list[0].text || '').trim());
    if (m) {
      tokens.push(m[1]);
      for (const g of m[2].matchAll(/\(([a-z]{1,3})\)/gi)) tokens.push(`(${g[1].toLowerCase()})`);
      i = 1;
    }
  }
  return { tokens, rest: list.slice(i) };
}

/**
 * 判据 S（2026-12-20）：**圆括号给分码** = 备选解法（`OR` / `Method 2`）的给分码。
 *
 * 实测 9702_m24_ms_42 的 8(b)(iv)：主路线 `C1` + `either C1` + `A1`，
 * 备选路线 `or (C1)` + `… (A1)` ⇒ 两套**都累加** ⇒ Σ=102 ≠ 封面 100（Δ+2）。
 * ⇒ 带圆括号的给分码（`(C1)` / `(A1)` / `(B1)` / `(M1)`）**不单独累加**（它标的是备选路线）。
 */
export const PAREN_CODE = /^\(([A-Z]{1,2})(\d)\)$/;

/**
 * 判据 R（2026-12-20）：**带 `FT` / `F` 后缀的裸数字分值**（`1FT` / `1F`，follow through 1 分）。
 *
 * 实测 0580_m17_ms_12 的 `21(b)(ii)`：Marks 列写的是 `1FT` ⇒ 旧 `BARE=/^\d{1,2}$/` 认不出
 * ⇒ 这 1 分丢掉（Σ 少 1 → Δ+1 族 61 份的主要成因之一）。
 */
const FOLLOW_BARE = /^(\d{1,2})(?:FT|F)$/;

/**
 * 判据 P（2026-12-20）：Marks 列里的**逗号分隔分值**（纯函数；门禁直接调用）。
 *
 * ## 现象（2026-12-20 实测 0580 族）
 *   官方 ms 在一行上印**多个给分点**时写成 `1, 1, 1` ⇒ PDF 切词后变成
 *   `1,` @336-345、`1,` @347-356、`1` @358-364（三个词都在 Marks 列里）。
 *   旧的裸数字正则 `/^\d{1,2}$/` **认不出** `1,` ⇒ 那一行**每个逗号都少记 1 分**
 *   ⇒ Σ 少 1~3 分 ⇒ 与封面总分对不上 ⇒ 整卷判负（实测 0580 族 Δ−1 / Δ−3）。
 *
 * ## 口径
 *   按逗号切开，**每个纯数字片段各记 1 分**（`1,` ⇒ 1 分；`1,1` ⇒ 2 分）。
 *   非数字片段一律丢掉（不猜）。
 *
 * @param {string} token Marks 列里的一个词
 * @returns {string[]} 每个逗号分隔出来的裸数字片段
 */
export function commaBareMarks(token) {
  const t = String(token || '').trim();
  if (!t.includes(',')) return [];
  const out = [];
  for (const piece of t.split(',')) {
    const p = piece.trim();
    if (BARE.test(p)) out.push(p);
  }
  return out;
}

/**
 * 判据 M（2026-12-20）：**分层给分码**（一个码带多分：`A2` / `A3` / `B4`，下面跟 `C1`/`C2` 备选）。
 *
 * ## 现象（2026-12-20 实测 0625 2023+ 的 Paper 4/6）
 *   官方 ms 对一个**多分小问**写成「答案码 + 部分分备选」：
 *
 *     (b) (distance travelled =) 81 m                     A3     ← 答对拿 3 分
 *     (distance travelled =) ½ × 20 × 15                 C2     ← 方法对给 2 分（拿不到 A3 时的备选）
 *     (distance travelled =) area under graph OR ½ × b × h C1    ← 方法对给 1 分
 *
 *   旧判据把三行**直加**（3+2+1=6 分）⇒ 一个 3 分小问被记成 6 分
 *   ⇒ Σ 冲高（实测 0625_s23_ms_41：Σ=98 ≠ 封面 80）。
 *   实测 0625_s23_ms_41 全部 39 个小问的官方分值（以 qp 的 `[N]` 为准，qp Σ=80）：
 *   凡**带多分码**的小问，官方总分 = 该小问里**非 C 码之和**（`A2 C1 A2 C1` ⇒ 4、`A3 C1 C1` ⇒ 3、
 *   `M1 A2 C1` ⇒ 3、`A4 C1 C1 C1` ⇒ 4）；**只有 1 分码**的小问仍按直加（`B1 B1` ⇒ 2、`M1 A1` ⇒ 2）。
 *
 * ## 口径
 *   · 小问里**只要有一个 mark ≥ 2 的给分点** ⇒ 只留**非 C 码**（`C*` 是部分分备选，不累加）；
 *   · 过滤后一个都不剩（例如整个小问只有 C 码）⇒ **保留原样**（不猜，交给对账判负）；
 *   · 没有多分码的小问**逐字不动**。
 *
 * @param {Array<{code?:string, mark?:number}>} points
 * @returns {Array} 分层后的小问给分点（不改原数组）
 */
export function tieredPoints(points) {
  const list = Array.isArray(points) ? points : [];
  const hasMulti = list.some((x) => Number(x && x.mark) >= 2);
  if (!hasMulti) return list;
  const kept = list.filter((x) => !/^C/.test(String((x && x.code) || '')));
  return kept.length ? kept : list;
}

/**
 * 判据 R（2026-12-20）：**被 PDF 词切开的括号片段拼回**（`(b` + `)` ⇒ `(b)`）。
 *
 * 实测 0580_m17_ms_12 的 `(b ) 7 2`：词表是 `(b`@73-83 + `)`@83-86 ⇒ `PART_TOKEN` 认不出
 * ⇒ 该小问号丢掉、分值并进上一个小问（22(a) 变 3 分、22(b) 消失）。
 * 只把「`(x` 紧跟 `)`」的相邻词拼回，**不改任何其它词**。
 *
 * @param {Array<{text:string}>} ws 行的词
 * @returns {Array} 拼回后的词序列（新数组；不改原数组）
 */
export function glueParenWords(ws) {
  const list = Array.isArray(ws) ? ws : [];
  const out = [];
  for (let j = 0; j < list.length; j += 1) {
    const t = String((list[j] && list[j].text) || '').trim();
    const next = list[j + 1] ? String((list[j + 1] && list[j + 1].text) || '').trim() : '';
    if (/^\([a-z]{1,3}$/i.test(t) && next === ')') {
      out.push({ ...list[j], text: `${t})` });
      j += 1;
      continue;
    }
    out.push(list[j]);
  }
  return out;
}

/**
 * 小问号：行首**题号列内**的片段（判据 S；`splitPartTokens()` 的**列约束**版，不改旧判据）。
 *
 * ⚠ 旧口径刻意不用 x（答案解析会挤进列头右缘）⇒ 只能做**新增**候选：
 *   片段右缘 `w.x1 <= questionRight` 才认 ⇒ 答案续行行首的裸数字
 *   （实测 `90 − 40`、`32 / 2n = 1`、`1 / R = 1 / R`）不再被当成新题号。
 * ⚠ `questionRight` 为 null（无列头版式）⇒ 不做列约束（与旧口径一致）。
 *
 * @param {Array<{text:string,x1?:number}>} ws 行的词
 * @param {number|null|undefined} questionRight 题号列右缘
 * @returns {{tokens:string[], rest:Array}}
 */
export function splitPartTokensInColumn(ws, questionRight) {
  const list = Array.isArray(ws) ? ws : [];
  const limit = Number(questionRight);
  const hasColumn = questionRight !== null && questionRight !== undefined && Number.isFinite(limit);
  const inColumn = (w) => !hasColumn || Number(w && w.x1) <= limit;
  const tokens = [];
  let k = 0;
  while (k < list.length) {
    const t = String((list[k] && list[k].text) || '').trim();
    if (!PART_TOKEN.test(t) || !inColumn(list[k])) break;
    tokens.push(t);
    k += 1;
  }
  if (k === 0 && list.length && inColumn(list[0])) {
    const glued = GLUED_PART.exec(String((list[0] && list[0].text) || '').trim());
    if (glued) {
      tokens.push(glued[1]);
      for (const g of glued[2].matchAll(/\(([a-z]{1,3})\)/gi)) tokens.push(`(${g[1].toLowerCase()})`);
      k = 1;
    }
  }
  return { tokens, rest: list.slice(k) };
}

/**
 * 把小问号片段拼成完整小问号（跨行延续）。
 *
 * 结构是 **题号 + 字母段? + 罗马段?**（实测 9702/22 m16：`1 (a)` ⇒ `1(a)`；
 * 下一行 `(b) (i)` ⇒ `1(b)(i)` —— **`(b)` 是兄弟小问、`(i)` 才是它的子级**）。
 * ⇒ 三段各**替换**本段（不是追加）：`(a)` 后再来 `(b)` ⇒ `1(b)`；`(i)` 后再来 `(ii)` ⇒ `1(a)(ii)`。
 *
 * @param {string|null} current 当前小问号
 * @param {string[]} tokens 本行取到的片段
 * @returns {string|null} 新的当前小问号
 */
export function mergePartTokens(current, tokens) {
  let st = parsePartNo(current);
  for (const t of tokens || []) {
    if (/^\d{1,2}$/.test(t)) {
      st = { num: t, letter: null, roman: null };
      continue;
    }
    const m = /^\(([a-z]{1,3})\)$/i.exec(t);
    if (!m) {
      st = null;
      continue;
    }
    const seg = m[1].toLowerCase();
    if (ROMAN_SEG.test(seg)) {
      st = { num: st ? st.num : null, letter: st ? st.letter : null, roman: seg };
    } else {
      st = { num: st ? st.num : null, letter: seg, roman: st ? st.roman : null };
    }
  }
  return formatPartNo(st);
}

/** 罗马段：`i` / `ii` / `iii` / `iv` / `v` …（老卷里 `i` 留给子级，兄弟段用 a–h、j–z）。 */
const ROMAN_SEG = /^(?:i|ii|iii|iv|vi{0,3}|ix|x)$/;

/**
 * 小问号字符串 ⇒ 结构（题号 / 字母段 / 罗马段）。
 *
 * @param {string|null} no
 * @returns {{num:string|null, letter:string|null, roman:string|null}|null}
 */
export function parsePartNo(no) {
  if (!no) return null;
  const m = /^(\d{1,2})?(?:\(([a-z]{1,3})\))?(?:\(([a-z]{1,3})\))?$/i.exec(String(no));
  if (!m) return null;
  const letter = m[2] ? m[2].toLowerCase() : null;
  const roman = m[3] ? m[3].toLowerCase() : null;
  return { num: m[1] || null, letter, roman };
}

/**
 * 结构 ⇒ 小问号字符串。
 *
 * @param {{num:string|null, letter:string|null, roman:string|null}|null} st
 * @returns {string|null}
 */
export function formatPartNo(st) {
  if (!st || !st.num) return null;
  return `${st.num}${st.letter ? `(${st.letter})` : ''}${st.roman ? `(${st.roman})` : ''}`;
}

/**
 * 抽老版式的给分点（纯函数）。
 *
 * @param {Array} lines
 * @param {object} layout `detectOldLayout()` 的结果
 * @param {{questionInColumn?:boolean, skipParenCodes?:boolean, questionColumnSlack?:number,
 *          followThroughMarks?:boolean, glueParenTokens?:boolean, splitCommaMarks?:boolean,
 *          tieredCodes?:boolean}} [opts]
 *   `questionInColumn`（判据 S）：小问号片段必须落在题号列内（`splitPartTokensInColumn`）；
 *   `skipParenCodes`（判据 S）：圆括号给分码（备选解法）不单独累加；
 *   `questionColumnSlack`（判据 R）：题号列右缘容差（`+2`：实测 `(i)`@106 vs 列右缘 104.6）；
 *   `followThroughMarks`（判据 R）：认 `1FT` / `1F` 型裸数字分值；
 *   `glueParenTokens`（判据 R）：`(b` + `)` 拼回 `(b)`；
 *   `splitCommaMarks`（判据 P）：Marks 列里的**逗号分隔分值**（`1,` / `1,1`）；
 *   `tieredCodes`（判据 M）：**分层给分码**（小问含多分码 ⇒ 只算非 C 码）。
 *   **默认全关 ⇒ 旧判据逐字不动**。
 * @returns {{parts:Array, problems:Array, sum:number, notation:string}}
 *   parts[i] = { no, points:[{code,mark,answer}], totalMark:number|null }
 */
export function extractOldStyleMarkPoints(lines, layout, opts = {}) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const problems = [];
  const parts = [];
  const byNo = new Map();
  let current = null;
  let sum = 0;
  let notation = 'none';
  const start = layout && layout.hasHeader ? layout.headerIndex + 1 : 0;
  const questionInColumn = !!(opts && opts.questionInColumn);
  const skipParenCodes = !!(opts && opts.skipParenCodes);
  const columnSlack = Number(opts && opts.questionColumnSlack) || 0;
  const followThroughMarks = !!(opts && opts.followThroughMarks);
  const glueParenTokens = !!(opts && opts.glueParenTokens);
  const splitCommaMarks = !!(opts && opts.splitCommaMarks);
  const tieredCodes = !!(opts && opts.tieredCodes);

  for (let i = start; i < all.length; i += 1) {
    const l = all[i];
    const rawWs = wordsOf(l);
    if (!rawWs.length) continue;
    const ws = glueParenTokens ? glueParenWords(rawWs) : rawWs;
    const text = String(l.text || ws.map((w) => w.text).join(' ')).trim();
    if (!text) continue;
    if (/^©/.test(text) || /PUBLISHED/i.test(text)) continue;
    if (/Cambridge University Press/i.test(text)) continue;
    if (/Maximum\s+Mark|maximum\s+raw\s+mark/i.test(text)) continue;

    /* Marks 列里的记法 */
    const mw = ws.filter((w) => w.x0 >= layout.marksLeft && w.x1 <= layout.marksRight);
    const hits = [];
    for (const w of mw) {
      const t = String(w.text || '').trim();
      if (skipParenCodes && PAREN_CODE.test(t)) continue;
      if (CODE.test(t)) hits.push({ code: `${CODE.exec(t)[1]}${CODE.exec(t)[2]}`, mark: Number(CODE.exec(t)[2]), raw: t });
      else if (BRACKET.test(t)) hits.push({ code: t, mark: Number(BRACKET.exec(t)[1]), raw: t });
      else if (BARE.test(t)) hits.push({ code: t, mark: Number(t), raw: t });
      else if (followThroughMarks && FOLLOW_BARE.test(t)) hits.push({ code: t, mark: Number(FOLLOW_BARE.exec(t)[1]), raw: t });
      else if (splitCommaMarks) {
        for (const piece of commaBareMarks(t)) hits.push({ code: piece, mark: Number(piece), raw: piece });
      }
    }

    /* 小问号：行首片段（判据 S 起可选**题号列**约束；判据 R 起可加右缘容差） */
    const columnRight =
      layout.questionRight === null || layout.questionRight === undefined
        ? layout.questionRight
        : layout.questionRight + columnSlack;
    const { tokens, rest } = questionInColumn
      ? splitPartTokensInColumn(ws, columnRight)
      : splitPartTokens(ws);
    const merged = mergePartTokens(current, tokens);
    const answerText = (rest.length ? rest.map((w) => String(w.text || '')).join(' ') : text).trim();

    if (merged && merged !== current) {
      current = merged;
      if (!byNo.has(current)) {
        const p = { no: current, points: [], totalMark: null };
        byNo.set(current, p);
        parts.push(p);
      }
    }
    if (!hits.length) continue;
    if (!current) {
      problems.push('有给分点但认不出所属小问（版式切列可能失效）');
      continue;
    }
    const p = byNo.get(current);
    if (!p) continue;
    if (!notation || notation === 'none') {
      notation = hits[0].raw.startsWith('[') ? 'bracket' : (CODE.test(hits[0].raw) ? 'code' : 'bare');
    }
    for (const h of hits) {
      p.points.push({ code: h.code, mark: h.mark, answer: answerText });
      sum += h.mark;
    }
  }

  /* 判据 M（分层给分码，**开关默认关** ⇒ 旧判据逐字不动）：多分码小问只算非 C 码 */
  if (tieredCodes) {
    for (const p of parts) p.points = tieredPoints(p.points);
    sum = parts.reduce((a, p) => a + p.points.reduce((b, x) => b + Number(x.mark || 0), 0), 0);
  }

  for (const p of parts) {
    p.totalMark = p.points.reduce((a, x) => a + x.mark, 0);
    if (!p.points.length) problems.push(`第 ${p.no} 小问：没读到给分点`);
  }
  return { parts, problems, sum, notation };
}

/**
 * 卷级对账（共享纯函数）：Σ 给分点分值 == 封面声明的总分。
 *
 * @param {{parts:Array, sum:number}} extracted
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null}}
 */
export function checkOldPaperTotal(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const sum = Number((extracted && extracted.sum) || 0);
  const problems = [];
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else if (sum !== declared) {
    problems.push(`各给分点分值之和 ${sum} ≠ 封面总分 ${declared}`);
  }
  return { ok: problems.length === 0, problems, sum, declared };
}

/**
 * 封面总分（两种写法）：`Maximum Mark: N` / `maximum raw mark N`（**无冒号**）。
 *
 * @param {Array} lines
 * @returns {number|null}
 */
export function declaredTotalOf(lines) {
  for (const raw of lines || []) {
    const text = typeof raw === 'string' ? raw : String((raw && raw.text) || '');
    const m = /(?:Maximum\s+Mark|maximum\s+raw\s+mark)\s*[:：]?\s*(\d{1,3})/i.exec(text);
    if (m) return Number(m[1]);
  }
  return null;
}

export default {
  detectOldLayout,
  extractOldStyleMarkPoints,
  checkOldPaperTotal,
  declaredTotalOf,
  modalCodeX,
  splitPartTokens,
  splitPartTokensInColumn,
  glueParenWords,
  PAREN_CODE,
  commaBareMarks,
  tieredPoints,
  mergePartTokens
};
