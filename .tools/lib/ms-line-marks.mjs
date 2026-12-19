#!/usr/bin/env node
/**
 * ms-line-marks.mjs —— 官方 ms 的**第三种版式**：「Marks 列里是每一行的分值」（纯函数）。
 *
 * ## 为什么要有第三个解析器（2026-12-16 实测）
 *
 * 已有的两个解析器覆盖的是：
 *   · `ms-mark-points.mjs`（给分码版式）：Marks 列里是 `M1` / `B2` / `*M1` / `B1FT` 这种**给分码**，
 *     每个小问的官方总分是**另外单独印**的一行（数学 9709 的版式）；
 *   · `ms-answers.mjs`（答案表版式）：三列 `题号 | 答案字母 | 分值`（客观题卷的版式）。
 *
 * 但**结构题卷**（实测 0610 物理、0620 化学的 Paper 3）是第三种：
 *
 *     Question | Answer | Marks | Guidance
 *     1(a)(i)  carbon dioxide ;   1
 *     1(a)(ii) respiration ;       1   A fermentation
 *     1(e)     any two from:       2
 *     cell wall ;
 *     ...
 *
 * ⇒ Marks 列里是**这一行答案值几分**（裸数字），**不是**给分码；
 *   而**每个小问的官方总分并没有单独印一行** ⇒ 小问总分只能由该小问各行的分值累加得到。
 *
 * ## 凭什么相信「累加出来的总分」是对的
 *
 * 因为**卷级总分**是官方自己印的（封面 `Maximum Mark: 80`），而本卷所有行的分值之和
 * **实测等于**它（实测 0610/0620 的 Paper 3 与 Paper 1/2 四份样本全部相等）。
 * ⇒ 判据是**卷级对账**：小问总分之和 == 封面声明的总分。
 *   对不上 ⇒ 这份卷**不进可答题集合**（口径：官方自己写的总分说了算，不许我们自己猜）。
 *
 * ## 与给分码版式的区分
 *
 * 同一份 ms 里两种版式可能并存（数学：Marks 列是给分码；物理：Marks 列是分值）。
 * ⇒ 本函数只在「Marks 列里出现裸数字、且该行**有答案文字**」时才把它当分值；
 *   「独占一行的裸数字」（没有答案文字）按**官方小问总分**处理（给分码版式的写法）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/* ⚠ 表头识别已抽到**共享纯函数** `ms-header.mjs`（2026-12-19）：
 *   列头别名（`Mark scheme` / `Part Marks` / `Notes`…）+ 「整行都是列标签」判据。
 *   取列边界一律走共享层，本文件不再自带列头正则。 */
import { detectHeaderRepeated, detectHeaderStrict } from './ms-header.mjs';

/**
 * 本解析器**当年的旧表头口径**（2026-12-19 之前，逐字还原）。
 *
 * ⚠ 当年：题号词 `question`、答案词 `answer`、Marks 词 `marks`（三个词全齐），
 *   **要 trim** 词文本，answerLeft = q.x1+4，marksRight = m.x1+12。
 *   ⇒ 这份 spec 必须原样保留，否则 legacy 路径会与历史抽取结果不一致 ⇒ 出现回归。
 */
export const LEGACY_HEADER_SPEC = {
  questionRe: /^question$/i,
  answerRe: /^answer$/i,
  marksRe: /^marks$/i,
  answerLeftOffset: 4,
  marksRightGap: 12,
  trim: true
};
/** 小问号：1 / 1(a) / 1(a)(i) / 2(ii) / 2(iii)（多字母与多段后缀都要认）。 */
const PART_NO = /^(\d{1,2})((?:\([a-z]+\))*)$/i;
/** Marks 列里的裸数字（分值或官方总分）。 */
const BARE_NUM = /^\d{1,2}$/;
/**
 * 给分码（`M1` / `A1` / `B1` …，含 `*M1` / `A1f` / `B1FT` 变体）。
 * ⚠ 0580 等现代卷的 Marks 列是**混用**的：有的行是裸数字，有的行是给分码
 *   （表头 `Question Answer Marks Partial Marks`）⇒ 只认裸数字会把给分码行全丢掉。
 */
const CODE_MARK = /^\*?\(?([A-Z]{1,2})(\d)(?:,\d+,\d+)?\)?([Ff](?:[Tt])?)?$/;

/**
 * 「Marks 列里的这个 token 是不是**档位分值**（而不是小问分值）」（共享纯函数，门禁直接调用）。
 *
 * ## 为什么需要（2026-12-19 实测）
 *   官方 ms 的**等级档表**（Level | Marks | Description）里的档位分值印在 Marks 列上，
 *   但写法是 **`5 marks` / `0 marks` / `17–20 marks`**
 *   —— **数字后面跟 `mark`/`marks`**，或者干脆是**区间**。
 *   而主表里的小问满分是**裸数字**（`10` / `15` / `25`）。
 *   ⇒ 判据：**Marks 列里的裸数字，后面紧跟 `mark`/`marks` ⇒ 是档位分值，不是小问分值**。
 *
 * ⚠ 只排除「紧跟 mark/marks」这一种；**区间**（`17–20`）本来就不是裸数字
 *   （裸数字正则不匹配），不需要额外处理 ⇒ 本函数对区间 token 返回 false。
 *
 * @param {Array<{text?:string}>} ws 一行的词（**整行**，含 Marks 列以外的词）
 * @param {number} index 该 token 在 `ws` 里的下标
 * @returns {boolean} true = 是档位分值（应当排除）
 */
export function isBandMarkToken(ws, index) {
  const list = Array.isArray(ws) ? ws : [];
  const cur = list[index];
  if (!cur) return false;
  if (!/^\d{1,3}$/.test(String(cur.text || '').trim())) return false;
  const next = list[index + 1];
  if (!next) return false;
  const t = String(next.text || '').trim().toLowerCase();
  return t === 'mark' || t === 'marks';
}

/**
 * `Total: N` 行 = **该大题的官方总分**（不是给分点）。
 *
 * 实测（9702/33 m17，2026-12-16）：卷里两道大题各自有一行 `Total: 20`，
 *   两行之和 40 **恰好等于**封面 `Maximum Mark: 40`；
 *   而把这两行当成给分点算进去 ⇒ 各小问之和变成 80（正好翻倍）⇒ 整卷被判不可答。
 * ⇒ 这一行要**单独记账**，且**不计入给分点**。
 *
 * ⚠ 官方把标签 `Total:` 印在**答案列**、数字印在 **Marks 列**
 *   （实测 `Total:`@690.3、`20`@764.7，同一行）⇒ 标签与数字要**分开取**。
 */
const QUESTION_TOTAL_LABEL = /^\s*total\s*:\s*(\d{1,3})\s*$/i;
const QUESTION_TOTAL_BARE = /^\s*total\s*:\s*$/i;
/** 小问号的大题号（`1(a)(iii)` → `1`）。 */
function majorOf(no) {
  const m = String(no || '').match(/^\d{1,2}/);
  return m ? m[0] : null;
}

/**
 * `Total:` 行的**粒度**（共享纯函数，门禁直接调用）。
 *
 * ⚠ 官方有两种写法（实测 2026-12-17），判错会**整族翻转**：
 *   · `part`（小问级，数学卷 9709/s17、9709/m17）：每个小问各一行 `Total: N`
 *     ⇒ 同一大题下出现**多个** `Total:`。
 *   · `question`（大题级，实操卷 9701/s17）：每道大题一行 `Total: N`
 *     ⇒ 每个大题只有**一个** `Total:`。
 *   ⇒ 判据：**任一大题出现多于一个 `Total:` ⇒ 整份按小问级**。
 *
 * @param {Array<{question:string|null,total:number,part?:string}>} questionTotals
 * @returns {'part'|'question'|'none'}
 */
export function totalGranularity(questionTotals) {
  const list = (questionTotals || []).filter((t) => t && t.total !== null && t.total !== undefined);
  if (!list.length) return 'none';
  const byQuestion = new Map();
  for (const t of list) {
    const q = String(t.question);
    byQuestion.set(q, (byQuestion.get(q) || 0) + 1);
  }
  for (const n of byQuestion.values()) {
    if (n > 1) return 'part';
  }
  return 'question';
}
/** 跑页眉 / 页脚 / 版权行。 */
const NOISE = [
  /^©/,
  /Cambridge University Press/,
  /PUBLISHED/i,
  /Page\s+\d+\s+of\s+\d+/i,
  /Maximum Mark/i,
  /^\s*This mark scheme/i,
  /^\s*$/
];

/**
 * 噪声规则的**精确化版本**（**新增候选变体**，默认关 ⇒ legacy 路径逐字不变）。
 *
 * ## 为什么需要（2026-12-19 实测）
 *   旧规则 `/PUBLISHED/i` 匹配的是「行里**含有** PUBLISHED」，
 *   于是**任何正文行只要提到 published 就被整行丢掉** ——
 *   实测 9093/12 的 `1(a)` 行是
 *   `1(a) Read the following text, which is an extract from an article about child prodigies,
 *    published in The Sydney Morning 10`
 *   ⇒ 该行被丢掉 ⇒ 小问 `1(a)`（满分 10）整题读不到 ⇒ Σ 少 10 分（55 ≠ 封面 50）。
 *
 *   ⇒ 精确化：**水印那一行**本身就是单独一行 `PUBLISHED` ⇒ 只匹配整行即可。
 *
 * @param {boolean} exact true = 用精确化版本
 * @returns {RegExp[]}
 */
export function noiseRules(exact) {
  if (!exact) return NOISE;
  return NOISE.map((re) => (re.source === 'PUBLISHED' ? /^PUBLISHED$/i : re));
}

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 抽「每行分值」版式的给分点。
 *
 * @param {Array<{text?:string,x0?:number,x1?:number,top?:number,bottom?:number,page?:number,words?:Array}>} lines
 * @param {{marksLeftGap?:number, excludeMarkWord?:boolean}} [opts]
 *   `marksLeftGap` = Marks 列**左缘**相对表头 `Marks` 词 x0 的**收缩量**（默认 6）。
 *   ⚠ **不能一刀切**：收紧到 6 能挡住「答案列里的数字被当成给分点」
 *     （实测 9701/22 m17：多算 7 分），但同一把尺子会让**分值词落在 6~12 之间**的卷
 *     一个分值都读不到（实测 9709_s17 族：22 个小问全空 ⇒ 整卷判负）。
 *   ⇒ 左右两个边界都**当候选**试，最终用**官方总分对账**挑对的那个。
 * @returns {{parts: Array<{no:string,totalMark:number|null,points:Array}>, problems: Array<string>}}
 */
export function extractLineMarkPoints(lines, opts = {}) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);

  /* ── ① 找表头行 ──
   * ⚠ **两种表头判据都试**（2026-12-19）：
   *   · `legacy`：旧判据（`Question + Answer + Marks` 三个词全齐）—— **首选**。
   *   · `shared`：共享层（`ms-header.mjs`，别名 + 「整行都是列标签」）—— 补充候选。
   *
   *   ⚠ 为什么不能直接换成共享层（实测）：换过去后有 **19 份原本可答题的卷变成不可答**
   *     （列边界不同 ⇒ 切出的列不一样 ⇒ Σ 对不上）。
   *   ⇒ 旧判据保留为首选，新判据作为**候选**提交，
   *     最终由**官方总分对账择优**（`ms-extract-select.mjs`）决定谁胜出。 */
  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';
  /* ⚠ Marks 列**左缘余量**：候选计划会把它当**两个候选**试（6 与 12）——
   *   收到 6 ⇒ 不会把答案列里的数字当给分点；放到 12 ⇒ 分值词落在 6~12 之间的卷也读得到。
   *   ⇒ 这个旋钮**必须真的按参数生效**（门禁 A78 钉住）。 */
  const legacyGap = Number(opts.marksLeftGap) || 6;
  const hdr =
    headerMode === 'shared'
      ? detectHeaderRepeated(all, {
          marksLeftGap: legacyGap,
          marksRightGap: 12
        })
      : detectHeaderStrict(all, {
          ...LEGACY_HEADER_SPEC,
          marksLeftGap: legacyGap
        });
  if (!hdr) {
    problems.push(
      headerMode === 'shared'
        ? 'ms 里找不到表头行（Question + Marks + 至少一个列标签）⇒ 无法切列'
        : 'ms 里找不到表头行（Question/Answer/Marks）⇒ 无法切列'
    );
    return { parts: [], problems };
  }
  const header = {
    questionRight: hdr.questionRight,
    answerLeft: hdr.answerLeft,
    /* ⚠ 余量必须足够：实测 9701 化学 ms 的 Marks 表头右缘 540，而分值词在 `541-547`
     * （超出 +6 的边界 1pt）⇒ 31 个小问的分值全部读不到。**右缘 +12** 覆盖这种右对齐差。
     *
     * ⚠ **左缘不能一刀切**：
     *   · 收到 6（实测 9701/22 m17）：左缘放宽到 −12 会把**答案列**里的数字
     *     也圈进 Marks 列 ⇒ 「any 2 from:」里的 2 被当成给分点 ⇒ 各小问之和多出 7 分
     *     ⇒ 67 ≠ 封面 60 ⇒ 整卷被误判不可答。
     *   · 收到 12：同一把尺子会让**分值词落在 6~12 之间**的卷一个分值都读不到
     *     （实测 9709_s17 族：22 个小问全空 ⇒ 整卷判负）。
     *   ⇒ 两个边界都试，最终用**官方总分对账**挑对的那个。 */
    marksLeft: hdr.marksLeft,
    marksRight: hdr.marksRight
  };
  header.guidanceLeft = header.marksRight + 2;
  const firstHeaderIndex = hdr.index;
  /* ⚠ `noisePublishedExact: true`（**新增候选变体**，默认关）——
   *   旧规则 `/PUBLISHED/i` 会把**正文里提到 published 的行**整行丢掉（见 `noiseRules()`）。 */
  const noise = noiseRules(opts.noisePublishedExact === true);

  /* ── ② 逐行扫描 ── */
  const parts = [];
  const byNo = new Map();
  /** `Total: N` 行 → 该大题（或该小问）的官方总分；**粒度**由 `totalGranularity()` 判定。 */
  const questionTotals = [];
  let current = null;

  for (let i = firstHeaderIndex + 1; i < all.length; i += 1) {
    const line = all[i];
    const ws = wordsOf(line);
    if (!ws.length) continue;
    const text = (line.text || ws.map((w) => w.text).join(' ')).trim();
    if (noise.some((re) => re.test(text))) continue;

    const qWords = ws.filter((w) => w.x1 <= header.questionRight);
    const aWords = ws.filter((w) => w.x0 >= header.answerLeft && w.x1 <= header.marksLeft);
    const mWordsAll = ws.filter((w) => w.x0 >= header.marksLeft && w.x1 <= header.marksRight);
    /* ⚠ `excludeMarkWord: true`（**新增候选变体**，默认关 ⇒ legacy 路径逐字不变）：
     *   Marks 列里写成 `5 marks` / `0 marks` 的 token **不是**小问分值，
     *   而是**等级档表**里的档位分值 ⇒ 必须排除，否则档表噪声被当成给分点。
     *   实测 9093/12（2026-12-19）：3 张档表共 21 个档位分值混进主表
     *   ⇒ Σ 55 ≠ 封面 50 ⇒ 整卷判负；排除档位分值后 Σ = 10+15+25 = 50 ✔ */
    const mWords = opts.excludeMarkWord
      ? mWordsAll.filter((w) => !isBandMarkToken(ws, ws.indexOf(w)))
      : mWordsAll;
    const gWords = ws.filter((w) => w.x0 >= header.guidanceLeft);

    /* 小问号：Question 列里的 1 / 1(a) / 1(a)(i) */
    const partWord = qWords.find((w) => PART_NO.test(w.text.trim()));
    if (partWord) {
      const no = partWord.text.trim();
      current = byNo.get(no);
      if (!current) {
        current = { no, totalMark: null, points: [] };
        byNo.set(no, current);
        parts.push(current);
      }
    }

    const bareNum = mWords.filter((w) => BARE_NUM.test(w.text.trim())).map((w) => Number(w.text.trim()));
    /* ⚠ `codesAsMarks: true` 是**候选变体**（默认关）：给分码的数字当分值。
     *   0580 现代卷（`Question Answer Marks Partial Marks`）的 Marks 列是裸数字 + 给分码混用。 */
    const codeNums = opts.codesAsMarks
      ? mWords
          .map((w) => CODE_MARK.exec(String(w.text || '').trim()))
          .filter(Boolean)
          .map((m) => Number(m[2]))
      : [];
    const bare = bareNum.concat(codeNums);
    if (!bare.length) continue;
    if (!current) {
      problems.push('有分值但找不到所属小问（版式切列可能失效）');
      continue;
    }

    /* `Total: N` 行 = 官方总分 ⇒ 单独记账；**粒度**（小问级 / 大题级）由
     *   `totalGranularity()` 判定后再决定它算不算给分点（见下方 ③ 之前的处理）。 */
    const answerText = aWords.map((w) => w.text).join(' ').trim();
    const totalWithNumber = QUESTION_TOTAL_LABEL.exec(answerText);
    const totalBare = totalWithNumber ? null : QUESTION_TOTAL_BARE.exec(answerText);
    if (totalWithNumber || totalBare) {
      const total = totalWithNumber
        ? Number(totalWithNumber[1])
        : bare.reduce((a, b) => a + b, 0);
      questionTotals.push({
        question: majorOf(current.no),
        total,
        part: current.no,
        page: line.page,
        top: line.top,
        bottom: line.bottom
      });
      continue;
    }

    /* ⚠ 曾经把「独占一行的裸数字（没有答案文字）」当成**官方小问总分**（给分码版式的写法）。
     *   实测 9701/9702 化学/物理（这一版式）里这种行很常见：
     *   `1(a)(i) 1` —— 分值 1 在这一行，而答案文字在**后续行**（「max」「O.N.」…）
     *   ⇒ 那一行是**给分点**，不是小问总分。当成总分 ⇒ 该小问 0 个给分点（空点）
     *   ⇒ 整卷对不上（实测 9701/9702 大面积失败）。
     *   ⇒ 本版式里裸数字**一律算给分点**（answer 可以为空）。
     */
    for (const v of bare) {
      current.points.push({
        mark: v,
        answer: aWords.map((w) => w.text).join(' ').trim(),
        guidance: gWords.map((w) => w.text).join(' ').trim(),
        page: line.page,
        top: line.top,
        bottom: line.bottom
      });
    }
  }

  /* ── ③ `Total:` 的**粒度**：小问级还是大题级？（可机器核对，不靠猜） ──
   * ⚠ 实测两种官方写法（2026-12-17）：
   *   · **小问级**（数学卷，如 9709/s17、9709/m17）：**每个小问各一行 `Total: N`**
   *     ⇒ 同一大题下出现**多个** `Total:`（实测 9709/12 s17：22 个小问 22 行；
   *        9709/17 m17：大题 1 有 1(i)=1 与 1(ii)=3 两行）
   *     ⇒ 这一族**没有更细的给分码** ⇒ `Total: N` 就是该小问的**唯一给分点**。
   *   · **大题级**（实操卷，如 9701/s17）：**每道大题一行 `Total: N`**
   *     ⇒ 实测 9701/17 m21：3 个 Total 分属大题 1 / 2 / 3
   *     ⇒ 若把它当给分点 ⇒ 各小问之和**正好翻倍**（实测 80 ≠ 40）⇒ 整族判不可答。
   *   ⇒ 判据：**任一大题出现多于一个 `Total:` ⇒ 整份按小问级**（官方两族不混用）。
   *   ⇒ 粒度判错的后果是**整族翻转**（数学卷丢分 / 实操卷翻倍）⇒ 必须单独钉住（见门禁 A48–A51）。 */
  const granularity = totalGranularity(questionTotals);
  if (granularity === 'part') {
    const byPart = new Map();
    for (const t of questionTotals) {
      if (!byPart.has(t.part)) byPart.set(t.part, []);
      byPart.get(t.part).push(t);
    }
    for (const [partNo, list] of byPart) {
      const p = byNo.get(partNo);
      if (!p) continue;
      const uniq = [...new Set(list.map((t) => t.total))];
      if (uniq.length > 1) {
        /* 同一小问出现**不同**的官方总分 ⇒ 官方口径冲突，如实登记（不许猜） */
        problems.push(`第 ${partNo} 小问：读到互相冲突的官方总分 ${uniq.join(' / ')}`);
        continue;
      }
      p.officialTotal = uniq[0];
      p.points.push({
        mark: uniq[0],
        answer: '',
        guidance: `Total: ${uniq[0]}（官方只给到小问总分）`,
        page: list[0].page,
        top: list[0].top,
        bottom: list[0].bottom
      });
    }
  }

  /* ── ④ 小问总分 = 该小问各行分值之和 ── */
  for (const p of parts) {
    p.totalMark = p.points.reduce((a, x) => a + x.mark, 0);
    if (!p.points.length) problems.push(`第 ${p.no} 小问：没读到分值`);
  }

  /* ── ⑤ 空壳小问（可选丢弃）────────────────────────────────────────
   * ⚠ **空壳小问** = 既没有给分点、也没有自己的官方总分（`Total:`）的小问。
   *   实测它来自**水印/版权行**（2026-12-17，9702/33 m26）：
   *   papacambridge 的水印层与正文层文字重叠 ⇒ 词层被拆成碎片，
   *   其中一个碎片恰好是 `2`（实测 @90）⇒ 被当成题号 ⇒ 切出一个**空壳小问**
   *   ⇒ 官方对账时「该小问没读到分值」⇒ 整卷判负（实测 9702_m26_ms_33
   *   基线可答题、新版判负）。
   *
   * ⚠ **不能一律丢弃**（否则切列真的失效时会被静默放过）：
   *   ⇒ 这里只提供**一个变体**，由调用方当**候选**提交，
   *     用**官方总分对账**择优：丢弃后仍对得上才采纳，对不上就照旧判负。 */
  const dropShellParts = !!opts.dropShellParts;
  let kept = parts;
  if (dropShellParts) {
    kept = parts.filter((p) => p.points.length > 0 || p.officialTotal !== null && p.officialTotal !== undefined);
    if (kept.length !== parts.length) {
      problems.push(
        `丢弃 ${parts.length - kept.length} 个空壳小问（既无给分点也无官方总分）：` +
          parts.filter((p) => !kept.includes(p)).map((p) => p.no).join('、')
      );
    }
  }

  return { parts: kept, problems, questionTotals, totalGranularity: granularity, droppedShellParts: parts.length - kept.length };
}

/**
 * 「实操卷」口径的卷级对账（共享纯函数，门禁直接调用）。
 *
 * 适用场景：ms 里**每个大题有一行 `Total: N`**（该大题的官方总分），
 *   而小问总分不是印出来的、只能由给分点累加得到（实测 9702/33 m17、9701/22 m17）。
 *
 * 判据两条都要成立：
 *   ① Σ(各大题官方总分) == 封面声明的总分
 *   ② 每个大题：该大题各小问给分点之和 == 该大题官方总分
 *
 * @param {Array<{no:string, points:Array<{mark:number}>}>} parts
 * @param {Array<{question:string|null, total:number}>} questionTotals
 * @param {number|null} declaredTotal
 */
export function checkQuestionTotals(parts, questionTotals, declaredTotal) {
  const declared = Number(declaredTotal);
  const problems = [];
  const totals = (questionTotals || []).filter((q) => q && Number.isFinite(Number(q.total)));

  /* ⚠ 粒度自适应（实测 2026-12-17）：
   *   · 小问级（数学卷 9709/s17）：每个小问一行 `Total: N` ⇒ 对账按**小问**做；
   *   · 大题级（实操卷 9701/s17）：每道大题一行 `Total: N` ⇒ 对账按**大题**做。
   *   判错的后果是**整族翻转**（数学卷丢分 / 实操卷翻倍）⇒ 两种分支都要钉住。 */
  const granularity = totalGranularity(totals);

  if (granularity === 'part') {
    /* 小问级：官方总分优先取该小问的 `Total:`；
     * ⚠ **同一卷里两种写法会混用**（实测 9709/21 m21：大题 4 的 4(i) 用 `Total: 3`，
     *   4(ii) 却用**裸数字**印 3 分 ⇒ 只累加 `Total` 会得 47 ≠ 封面 50）
     *   ⇒ 合计必须按**所有小问**的官方总分求和（有 `Total` 的用 `Total`，
     *     没有的用它自己的给分点合计）。 */
    const officialByPart = new Map();
    for (const t of totals) {
      const part = t.part || String(t.question);
      if (!officialByPart.has(part)) officialByPart.set(part, []);
      officialByPart.get(part).push(Number(t.total));
    }
    const official = new Map();
    for (const [part, vals] of officialByPart) {
      const uniq = [...new Set(vals)];
      if (uniq.length > 1) {
        problems.push(`第 ${part} 小问：官方总分互相冲突 ${uniq.join(' / ')}`);
        continue;
      }
      official.set(part, uniq[0]);
    }
    let sumTotals = 0;
    for (const p of parts || []) {
      const sum = (p.points || []).reduce((a, x) => a + (Number(x.mark) || 0), 0);
      sumTotals += sum;
      const off = official.get(p.no);
      if (off !== undefined && sum !== off) {
        problems.push(`第 ${p.no} 小问：给分点合计 ${sum} ≠ 官方总分 ${off}`);
      }
    }
    for (const [part] of official) {
      if (!(parts || []).some((p) => p.no === part)) {
        problems.push(`第 ${part} 小问：没读到给分点`);
      }
    }
    if (!Number.isFinite(declared) || declared <= 0) {
      problems.push(`封面总分读不到：${declaredTotal}`);
    } else if (sumTotals !== declared) {
      problems.push(`各小问官方总分之和 ${sumTotals} ≠ 封面总分 ${declared}`);
    }
    return { ok: problems.length === 0, problems, sum: sumTotals, sumTotals, declared, granularity, level: 'part' };
  }

  const sumTotals = totals.reduce((a, q) => a + Number(q.total), 0);
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else if (sumTotals !== declared) {
    problems.push(`各大题官方总分之和 ${sumTotals} ≠ 封面总分 ${declared}`);
  }
  /* 每个大题：该大题各小问给分点之和 == 官方总分 */
  const byQuestion = new Map();
  for (const p of parts || []) {
    const q = majorOf(p.no);
    const sum = (p.points || []).reduce((a, x) => a + (Number(x.mark) || 0), 0);
    byQuestion.set(q, (byQuestion.get(q) || 0) + sum);
  }
  for (const t of totals) {
    const got = byQuestion.get(t.question);
    if (got === undefined) {
      problems.push(`第 ${t.question} 大题：没读到给分点`);
      continue;
    }
    if (got !== Number(t.total)) {
      problems.push(`第 ${t.question} 大题：给分点合计 ${got} ≠ 官方总分 ${t.total}`);
    }
  }
  return { ok: problems.length === 0, problems, sum: sumTotals, sumTotals, declared, granularity };
}

/**
 * 卷级对账：**各小问官方总分之和**必须等于封面声明的总分。
 * （给分点分值合计 ≠ 官方总分 这件事由 `ms-mark-points.mjs` 的 `summarizeParts` 负责，
 *   这里对的是「小问总分之和」这一层。）
 *
 * @param {Array<{totalMark:number|null}>} parts
 * @param {number|null} declaredTotal 封面声明的总分（`Maximum Mark: N`）
 */
export function checkPaperTotal(parts, declaredTotal) {
  const sum = (parts || []).reduce((a, p) => a + (Number(p.totalMark) || 0), 0);
  const declared = Number(declaredTotal);
  const problems = [];
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else if (sum !== declared) {
    problems.push(`各小问总分之和 ${sum} ≠ 封面总分 ${declared}`);
  }
  return { ok: problems.length === 0, sum, declared, problems };
}

/**
 * 收集「三份登记里所有 ms 原件的 key」（纯函数）。
 *
 * 用途：抽取产物的**覆盖率**判据 —— 每份已登记的 ms 都必须有一条抽取记录，
 * 否则「可答题 N 份」这个数字会**静默地少算**（漏抽的卷没人知道）。
 *
 * @param {Array<{items?: Array<{key?:string, role?:string}>}>} registries
 * @returns {Set<string>}
 */
export function collectRegisteredMsKeys(registries) {
  const keys = new Set();
  for (const reg of Array.isArray(registries) ? registries : []) {
    for (const it of (reg && reg.items) || []) {
      if (it && it.role === 'ms' && it.key) keys.add(it.key);
    }
  }
  return keys;
}

export default {
  extractLineMarkPoints,
  checkPaperTotal,
  checkQuestionTotals,
  totalGranularity,
  summarizeExtraction,
  gapsMatchPapers,
  collectRegisteredMsKeys
};

/**
 * 抽取产物的**计数汇总**（纯函数：门禁与报告共用一份口径）。
 *
 * ⚠ 数字必须由明细派生 —— 产物文件里若手写了 counts，与明细就会分叉
 *   （实测过：「一页结论」与「逐条判定表」两套数）。
 *
 * @param {Array<{ok?:boolean, reason?:string}>} papers
 */
export function summarizeExtraction(papers) {
  const list = Array.isArray(papers) ? papers : [];
  const okOnes = list.filter((p) => p.ok);
  const badOnes = list.filter((p) => !p.ok);
  const byReason = badOnes.reduce((acc, p) => {
    const k = String(p.reason || 'unknown');
    acc[k] = (acc[k] || 0) + 1;
    return acc;
  }, {});
  return {
    total: list.length,
    answerable: okOnes.length,
    failed: badOnes.length,
    byReason
  };
}

/**
 * 缺口台账与失败明细是否**逐条对得上**（纯函数）。
 *
 * 判据：① 台账条数 == 失败份数；② 每一份失败都在台账里（不许静默丢弃）；
 *       ③ 台账里不许出现「其实可答题」的条目。
 *
 * @param {Array<{key:string, ok?:boolean}>} papers
 * @param {Array<{key:string}>} gaps
 */
export function gapsMatchPapers(papers, gaps) {
  const list = Array.isArray(papers) ? papers : [];
  const gapList = Array.isArray(gaps) ? gaps : [];
  const badOnes = list.filter((p) => !p.ok);
  const gapKeys = new Set(gapList.map((g) => g.key));
  const missing = badOnes.filter((p) => !gapKeys.has(p.key)).map((p) => p.key);
  const okKeys = new Set(list.filter((p) => p.ok).map((p) => p.key));
  const extra = gapList.filter((g) => okKeys.has(g.key)).map((g) => g.key);
  return {
    ok: gapList.length === badOnes.length && missing.length === 0 && extra.length === 0,
    missing,
    extra,
    gapCount: gapList.length,
    failedCount: badOnes.length
  };
}
