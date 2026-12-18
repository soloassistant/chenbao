/**
 * ms-mark-points.mjs —— 从**官方 ms（评分标准）**里抽出「给分点」（纯函数，不读文件、不联网）。
 *
 * ## 为什么需要
 *
 * 客观题能自动判分；解答题/过程分题**不能**（官方给的是 M1/A1/B2 这类**给分点**，
 * 而不是唯一答案）⇒ 站内只能「摊开官方给分点 + 用户自己勾」。
 *
 * ## 真实的版式（实测 9709/11 s24，2026-12-13）
 *
 * ms 的表格是 **Question | Answer | Marks | Guidance** 四列。
 * 两个坑：
 *
 * ① **表头标签是「居中」在各自列上方的**，不是列的左边界：
 *    `Question` 标签在 x=71.3–113.4（题号列实际 83–101），
 *    `Guidance` 标签在 x=622.5–667.7（**指导语正文实际从 x=515.9 开始**），
 *    `Answer` 标签在 x=274.2–310.2（答案正文实际从 x=127.6 开始）。
 *    ⇒ **不能拿表头标签当列边界**。实测踩过：用 Guidance 标签切列 ⇒
 *      所有指导语正文都被当成「Marks 列」，给分码一个都读不到。
 *    ⇒ 正解：**只信 `Marks` 标签**（它几乎等于 Marks 列本身：标签 470.8–501.9，
 *      而给分码右缘恒在 505.1），其余三列用「相对 Marks 列」的偏移切：
 *      Marks 列 = [marksLabel.x0-6, marksLabel.x1+6]
 *      Guidance 列 = x0 ≥ marksLabel.x1+6（实测指导语起点 515.9，无一例外）
 *      Question 列 = x1 ≤ questionLabel.x1+2（题号 83–101，标签右缘 113.4）
 *      Answer   列 = 其余落在 [questionRight, marksLeft) 的词
 *
 * ② **小问号与答案文字在同一行**（不是独占一行）：
 *    `1(a) 3( (−2)2 B1 B1` —— 一行里同时有小问号、答案、两个给分码。
 *    ⇒ 小问检测必须看「Question 列里有没有小问号」，而不是「整行是不是只有小问号」。
 *
 * ## 行（row）的切法
 *
 *   · 一行**带给分码** ⇒ **新开一行**（这些码属于它）；
 *   · 一行**不带给分码**但有答案/指导语 ⇒ **续上一行**（数学式的换行）。
 *
 * ## 「Alternative method」块
 *
 * ms 常给同一小问列**另一套解法**（Alternative method for Question 1(b)），
 * 它的给分码**不能**和小问的主解法相加（否则总分翻倍）
 * ⇒ 遇到 Alternative 标题后的行**只作参考、不计入给分点**。
 *
 * ## 输出
 *
 * { parts: [{ no, totalMark, points: [{code, mark, answer, guidance, page, top, bottom}], problems }], problems: [] }
 *   · `no`        小问号（'1' / '1(a)'）
 *   · `totalMark` 官方印刷的总分（**权威**，不是我们自己加出来的）
 *   · `points`    给分点：code（如 'M1'）、mark（该码分值）、answer（答案列原文）、
 *                 guidance（指导语原文，**可读**——数学的答案列是乱码，指导语才是人话）
 *
 * ⚠️ **不给分点求和**：官方一行里可能有多个码、也可能是「二选一」（B2,1,0 这类）。
 *   到底给几分由**官方印刷的总分**说了算 ⇒ 求和与总分对不上时，
 *   调用方（自评守卫）必须**拒绝给分**，而不是猜。
 */

/* ⚠ 表头识别已抽到**共享纯函数** `ms-header.mjs`（2026-12-19）：
 *   列头别名（`Mark scheme` / `Part Marks` / `Notes`…）+ 「整行都是列标签」判据。
 *   取列边界与判续表行一律走共享层，本文件不再自带列头正则。
 *   ⚠ **两种口径都在**（`headerMode`）：`legacy`（旧四词判据，**首选**）/ `shared`（新增候选）。 */
import { detectHeaderRepeated, detectHeaderStrict, isHeaderRow } from './ms-header.mjs';

/**
 * 本解析器**当年的旧表头口径**（2026-12-19 之前，逐字还原）。
 *
 * ⚠ 当年是「`Question + Answer + Marks + Guidance` **四个词全齐**」，
 *   且**不 trim** 词文本（`mark-points` 与 `line-marks` 当年 trim 与否都不同）。
 *   ⇒ 这份 spec 必须原样保留，否则 legacy 路径会与历史抽取结果不一致 ⇒ 出现回归。
 */
export const LEGACY_HEADER_SPEC = {
  questionRe: /^question$/i,
  answerRe: /^answer$/i,
  marksRe: /^marks$/i,
  guidanceRe: /^guidance$/i,
  answerLeftOffset: 4,
  marksLeftGap: 6,
  marksRightGap: 6,
  trim: false
};

/**
 * 给分码：B1 / M1 / A1 / E1 / (B2) / B2,1,0（graduated：2/1/0 递降）
 *
 * 实测还有两种**变体**（2026-12-13，9709/11）：
 *   · `*M1` —— 星号：同一分值可由**另一种等价方法**取得（实测 8(a)、10、11(b)）。
 *   · `B1FT` —— FT（follow through）：该分**依赖前面错了的中间结果**仍给（实测 11(a) 给 2 个 B1FT）。
 * ⇒ 少认这两种 ⇒ 8(a) 少 1 分、11(a) 少 2 分、11(b) 少 1 分。
 *
 * ⚠️ FT 后缀**官方有三种写法**（2026-12-16 实测 9709/72 m19 第 3 小问）：
 *   `A1FT` / `A1ft` / `A1f` —— 最后一个「单个小写 f」才是 Cambridge 的**主流写法**
 *   （follow through 的标准记号）。旧正则写成 `([Ff][Tt])?`（要求 f 后面还有 t）
 *   ⇒ `A1f` 整词匹配失败 ⇒ 该行 Marks 列被丢弃 ⇒ 整行并进上一条的答案文本
 *   ⇒ **每份卷恰好少 1 分** ⇒ part-total-mismatch 大头（实测 9709/72 m19 3 小问 5≠6）。
 * ⇒ 后缀改成 `([Ff](?:[Tt])?)?`：单 f / F / ft / fT / FT 全都认。
 *
 * ⚠️ 后缀必须是**唯一事实源**（`FT_SUFFIX`）：单码正则与连写原子正则**共用**它。
 *   原因（实测 2026-12-16）：两个正则各写一份时，
 *   单独改坏其中一个 ⇒ 另一个的回退路径照样认得出 `A1f` ⇒ **行为没坏**（变异打红不了）。
 *   共用一个常量后，「两个正则都不认单 f」才是一个**真的**缺陷、也才打得到。
 */
const FT_SUFFIX = '([Ff](?:[Tt])?)?';
const CODE_TOKEN = new RegExp(
  `^\\*?\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?${FT_SUFFIX}$`
);
/**
 * 连写给分码（实测 9709/12 m19：Marks 列里是 `M1A1`、`A1A1ft` 一个词、值 2 分）⇒ 拆成**多个码**。
 *
 * ⚠ 旧实现只认「单个码整词」⇒ `M1A1` 被整个丢掉 ⇒ 该小问少 2 分
 *   ⇒ 给分点合计 ≠ 官方总分 ⇒ 整卷被判不可答题（实测 part-total-mismatch 167 里的大头）。
 * ⚠ 连写里 `ft` 实测是**小写**（`A1A1ft`，9709/12 m19 7(a)）⇒ 必须大小写不敏感。
 * 判据：一个词**必须整词由给分码原子拼成**才拆 —— 不许从普通单词里随便抓字母（否则 `A1` 会满屏命中）。
 */
const CODE_ATOM = new RegExp(
  `\\*?\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?${FT_SUFFIX}`,
  'g'
);
function parseCodeTokens(raw) {
  const t = String(raw || '').trim();
  if (!t) return [];
  /* 快路径：单码（绝大多数） */
  const one = CODE_TOKEN.exec(t);
  if (one) {
    return [
      {
        code: `${one[1]}${one[2]}`,
        mark: Number(one[2]),
        raw: t,
        starred: t.startsWith('*'),
        ft: !!one[3]
      }
    ];
  }
  /* 连写：整词由给分码原子拼成 ⇒ 拆开 */
  const atoms = [];
  CODE_ATOM.lastIndex = 0;
  let m;
  let covered = 0;
  while ((m = CODE_ATOM.exec(t)) !== null) {
    if (m.index !== covered) return [];
    covered = m.index + m[0].length;
    atoms.push({
      code: `${m[1]}${m[2]}`,
      mark: Number(m[2]),
      raw: t,
      starred: t.startsWith('*'),
      ft: !!m[3]
    });
  }
  if (!atoms.length || covered !== t.length) return [];
  return atoms;
}

/**
 * 递降给分码（graduated）：`B2, 1, 0` —— 全对 2 分 / 部分对 1 分 / 错 0 分。
 *
 * ⚠ 官方在**文本层把它拆成三个词**（实测 9709/12 m20 第 1 题，2026-12-16）：
 *   `B2,`(x 433–449) `1,`(x 452–460) `0`(x 463–468) —— 三个词都在 Marks 列。
 *   单看每个词都**不是**合法码（`B2,` 带尾逗号、`1,` 不是码、`0` 是裸数字）
 *   ⇒ 整行被判成「这一行没有给分码」⇒ 该小问少 2 分 ⇒ part-total-mismatch
 *   （实测 9709/12 m20 第 1 小问：官方总分 3，只抽出 1 分）。
 *
 * 分值取**第一个数**（最高分）：对账口径是「给分点合计 == 官方印刷的小问总分」，
 * 而官方印刷的总分按最高分算。
 */
const GRADUATED = /^([A-Z]{1,2})(\d),\s*(\d+),\s*(\d+)$/;

/**
 * Marks 列一行的**词序列** ⇒ 给分码列表（共享纯函数，门禁直接调用）。
 *
 * 认三种形态：
 *   ① 单码：`B1` / `*M1` / `A1f` / `B1FT`
 *   ② 连写（一个词里塞了多个码）：`M1A1` / `A1A1ft` ⇒ 拆成多个码
 *   ③ 递降（官方把一个码拆成几个词）：`B2,` `1,` `0` ⇒ 拼回**一个**码
 *
 * @param {string[]} tokens Marks 列的词（按阅读顺序）
 * @returns {Array<{code:string, mark:number, raw:string, starred:boolean, ft:boolean}>}
 */
export function parseMarksColumn(tokens) {
  const words = (tokens || [])
    .map((t) => String(t === null || t === undefined ? '' : t).trim())
    .filter(Boolean);
  const codes = [];
  for (let i = 0; i < words.length; i += 1) {
    /* ③ 递降码：从以逗号结尾的词起，向后收最多 3 个词 */
    if (words[i].endsWith(',')) {
      const parts = [words[i]];
      let j = i + 1;
      while (j < words.length && parts.length < 3) {
        parts.push(words[j]);
        j += 1;
        if (!parts[parts.length - 1].endsWith(',')) break;
      }
      const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
      const m = GRADUATED.exec(joined);
      if (m) {
        codes.push({
          code: `${m[1]}${m[2]}`,
          mark: Number(m[2]),
          raw: joined,
          starred: false,
          ft: false,
          graduated: [Number(m[2]), Number(m[3]), Number(m[4])],
          /* 被这个递降码吃掉的词（调用方用它把 `0` 从「裸数字」里排除掉） */
          consumed: parts.slice()
        });
        i += parts.length - 1;
        continue;
      }
    }
    /* ① 单码 / ② 连写 */
    for (const c of parseCodeTokens(words[i])) codes.push(c);
  }
  return codes;
}
/**
 * 小问号：`1` / `1(a)` / `3(i)` / `3(ii)` / `1(a)(i)`。
 *
 * ⚠ 2018 年的数学卷（实测 9709/22 m18、9709/42/52/62 m18）用的是**罗马数字小问**：
 *   `3(i)`、`3(ii)`、`4(iii)` —— 而且 `(ii)` 有**两个字母**。
 *   原来的 `\([a-z]\)` 只认单个字母 ⇒ `3(ii)` 不被当成新小问
 *   ⇒ 它整段被并进 `3(i)`，它的总分裸数字变成「同一小问读到第二个总分」
 *   ⇒ 总分对不上 ⇒ 整卷被判不可答题（实测 240 份 mark-points 失败里 143 份是这个）。
 * ⇒ 允许**任意长度的字母段**且可多段（`1(a)(i)`）。
 */
const PART_NO = /^(\d{1,2})((?:\([a-z]+\))*)$/;
/**
 * 「Alternative … for question X」这类**分支标题**（共享纯函数，门禁直接调用）。
 *
 * ⚠ **官方有三种写法**（实测 2026-12-17）：
 *   ① `Alternative method for Question 1(a)`（9709/72 m19 2(a)）
 *   ② `Alternative scheme for question 7(a)`（9709/42 m22 7(a)）—— **没有 method**
 *   ③ `Alternative for question 4(b)`（9709/52 m20 4(b)）—— **连 scheme/method 都没有**
 *   ⇒ 旧正则 `/alternative\s+method/i` 只认第 ① 种 ⇒ ②③ 被当成普通行
 *     ⇒ **两套解法的给分码被直加** ⇒ 小问分正好翻倍（实测 9709/42 m22 7(a)：Σ=12 vs 官方 6；
 *       9709/52 m20 4(b)：Σ=8 vs 官方 4）⇒ 这两卷被判不可答题。
 *
 * ⚠ 判据必须**同时**满足三条，否则会误伤：
 *   ① Answer 列文字**以 `alternative` 开头**（标题独占一整行 ⇒ 从行首开始）；
 *   ② 标题里**指明是给哪道题的**（`for question X`）—— 否则像 Guidance 列的
 *      「Alternative method without calculus:」（**只是注释**，不是标题）会被误判；
 *   ③ **这一行自己没有给分码**（标题行不带码；带码的行是「主解法自己的码 + 注释」）。
 *
 * ⚠ 为什么必须看 **Answer 列**而不是 Guidance 列：
 *   实测 9709/12 m19 10(ii)：同一行 Guidance 列写着「Alternative method without calculus:」，
 *   而这一行**主解法自己的 A1 码**就在 Marks 列 ⇒ 按整行/整篇判会把这一行整行跳过、丢 1 分。
 *   ⇒ 标题只认 Answer 列（`extractMarkPoints` 里的 `answerText`），Guidance 列的同名注释不认。
 *
 * @param {string} answerText Answer 列的原文（可为空）
 * @param {boolean} rowHasCodes 这一行自己有没有给分码（Marks 列命中）
 * @returns {boolean}
 */
export function isAlternativeHeading(answerText, rowHasCodes) {
  const t = String(answerText || '').trim();
  if (!t) return false;
  if (rowHasCodes) return false;
  if (!/^alternative\b/i.test(t)) return false;
  return /\bfor\s+question\s*\d/i.test(t);
}

/**
 * 官方分支标题的三种写法（实测 2026-12-17）：
 *   ① `Alternative method for Question 1(a)`
 *   ② `Alternative scheme for question 7(a)`（**没有 method**）
 *   ③ `Alternative for question 4(b)`（**连 scheme/method 都没有**）
 * ⇒ 旧正则 `/alternative\s+method/i` 只认第 ① 种 ⇒ ②③ 的两套解法给分码被**直加**
 *   ⇒ 小问分正好翻倍（实测 9709/42 m22 7(a)：Σ=12 vs 官方 6；9709/52 m20 4(b)：Σ=8 vs 官方 4）
 *   ⇒ 这两卷被判不可答题。
 */
/** 跑页眉 / 页脚 / 版权行 / 说明段落（不属于表格体） */
const NOISE = [
  /^©/,
  /Cambridge University Press/,
  /PUBLISHED/i,
  /Page\s+\d+\s+of\s+\d+/i,
  /^\s*This mark scheme is published/i,
  /Maximum Mark/i
];

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

function isHeaderLine(ws, mode = 'legacy') {
  /* ⚠ 两种口径都在（2026-12-19）：
   *   · `legacy`：旧判据（`Question+Answer+Marks+Guidance` 四个词**全齐**）—— **首选**。
   *   · `shared`：共享层（`ms-header.mjs`，别名 + 「整行都是列标签」）—— 补充候选。
   *
   * ⚠ **为什么不能直接换成共享层**（实测）：换过去后有 **19 份原本可答题的卷变成不可答**
   *   （列边界不同 ⇒ 切出的列不一样 ⇒ Σ 对不上）。
   *   ⇒ 旧判据保留为首选，新判据作为**候选**提交，
   *     最终由**官方总分对账择优**（`ms-extract-select.mjs`）决定谁胜出。 */
  if (mode === 'shared') {
    /* 共享层：`isHeaderRow` 判据是「题号列 + Marks 列 + 至少一个其它列标签」。
     * ⚠ 只用于**跳过续表行**；取列边界用 `detectHeaderRepeated`（带跨页重复校验）。 */
    return isHeaderRow(ws);
  }
  /* ⚠ legacy：逐字还原 2026-12-19 之前的四词判据（当年**不 trim** 词文本）。 */
  return (
    ws.some((w) => LEGACY_HEADER_SPEC.questionRe.test(String(w.text || ''))) &&
    ws.some((w) => LEGACY_HEADER_SPEC.answerRe.test(String(w.text || ''))) &&
    ws.some((w) => LEGACY_HEADER_SPEC.marksRe.test(String(w.text || ''))) &&
    ws.some((w) => LEGACY_HEADER_SPEC.guidanceRe.test(String(w.text || '')))
  );
}

export function extractMarkPoints(lines, opts = {}) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  /* ⚠ **两种表头口径都在**（2026-12-19）：
   *   · `legacy`（默认）：旧判据（`Question+Answer+Marks+Guidance` 四词全齐）—— **首选**。
   *   · `shared`：共享层（列头别名 + 「整行都是列标签」+ 跨页重复择优）—— **新增候选**。
   *
   * ⚠ **不能只留 shared**（实测）：换过去后有 **19 份原本可答题的卷变成不可答**
   *   （列边界不同 ⇒ 切出的列不一样 ⇒ Σ 对不上）
   *   ⇒ legacy 必须保留为首选，shared 只能当**候选**（由官方总分对账择优）。 */
  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';

  /* ── ① 找表头行（第一个），推 Marks 列边界 ── */
  let header = null;
  let firstHeaderIndex = -1;
  {
    const hdr =
      headerMode === 'shared'
        ? detectHeaderRepeated(all, { marksLeftGap: 6, marksRightGap: 6 })
        : detectHeaderStrict(all, LEGACY_HEADER_SPEC);
    if (!hdr) {
      problems.push(
        headerMode === 'shared'
          ? 'ms 里找不到表头行（Question + Marks + 至少一个列标签）⇒ 无法切列'
          : 'ms 里找不到表头行（Question/Answer/Marks/Guidance）⇒ 无法切列'
      );
      return { parts: [], problems };
    }
    header = {
      questionRight: hdr.questionRight,
      marksLeft: hdr.marksLeft,
      marksRight: hdr.marksRight,
      answerLeft: hdr.answerLeft,
      guidanceLeft: hdr.guidanceLeft
    };
    firstHeaderIndex = hdr.index;
  }

  /* ── ② 逐行扫描（只扫第一个表头之后） ── */
  const parts = [];
  let current = null; // 当前小问
  let row = null; // 当前行
  let inAlternative = false;
  /* 「Method 2 / Method 3」写在**独立一行**（题号行上，如 `7(iii) Method 3`）时，
   * 那句话不是给分点文本 ⇒ 分支切分看不到它 ⇒ 下一个给分点要打「分支起点」标记。 */
  let pendingBranch = false;

  const flushRow = () => {
    if (!current || !row) return;
    if (!inAlternative && row.codes.length) {
      for (const code of row.codes) {
        current.points.push({
          code: code.code,
          mark: code.mark,
          raw: code.raw,
          starred: code.starred,
          ft: code.ft,
          branchStart: !!row.branchStart,
          answer: row.answer.trim(),
          guidance: row.guidance.trim(),
          page: row.page,
          top: row.top,
          bottom: row.bottom
        });
      }
    }
    row = null;
  };

  for (let i = firstHeaderIndex; i < all.length; i++) {
    const line = all[i];
    const ws = wordsOf(line);
    if (!ws.length) continue;
    if (isHeaderLine(ws, headerMode)) continue; // 表头重复出现（换表/续表）
    const text = (line.text || ws.map((w) => w.text).join(' ')).trim();

    /* 跑页眉/页脚/版权/说明段落 */
    if (NOISE.some((re) => re.test(text))) continue;
    if (/Mark Scheme/i.test(text) && /May\/June/i.test(text)) continue;

    /* 分列 */
    const qWords = ws.filter((w) => w.x1 <= header.questionRight);
    const aWords = ws.filter(
      (w) => w.x0 >= header.answerLeft && w.x1 <= header.marksLeft
    );
    const mWords = ws.filter((w) => w.x0 >= header.marksLeft && w.x1 <= header.marksRight);
    const gWords = ws.filter((w) => w.x0 >= header.guidanceLeft);

    const answerText = aWords.map((w) => w.text).join(' ');
    /* Marks 列里的给分码（含连写 `M1A1` 拆成两个码、递降码 `B2, 1, 0` 拼回一个码）
     * ⚠ 必须**先算码、再判分支标题**：判据之一是「标题行自己没有给分码」。 */
    const codes = parseMarksColumn(mWords.map((w) => w.text));

    /* 「Alternative … for question X」⇒ 之后的行只作参考。
     * ⚠️ 实测：这种标题行**自己也带题号**（如第 16 页 t=81.8：
     *   Question 列有「10」，Answer 列是「Alternative Method 1 for first 4 marks of Question 10」）
     *   ⇒ 必须**先判 Alternative、再判题号**，否则会把同一道题劈成两半，
     *      而且 Alternative 那一半的给分码会被算进总分（实测 10 题 8 分被算成 4+7）。
     * ⚠ 但标题必须出现在 **Answer 列**才算分支标题：
     *   实测 9709/12 m19 10(ii)：同一行 Guidance 列写着「Alternative method without calculus:」
     *   （是在说另有解法），而这一行**主解法自己的 A1 码**就在 Marks 列 ——
     *   按整行判断会把整行跳过 ⇒ 丢掉主解法的 1 分 ⇒ 小问总分对不上。
     * ⚠ 官方三种写法都要认（实测 2026-12-17）：`Alternative method for Question 1(a)` /
     *   `Alternative scheme for question 7(a)` / `Alternative for question 4(b)`。
     */
    if (isAlternativeHeading(answerText, codes.length > 0)) {
      flushRow();
      inAlternative = true;
      continue;
    }

    /* 小问号：Question 列里的小问号（题号与答案同行也算） */
    const partWord = qWords.find((w) => PART_NO.test(w.text.trim()));
    if (partWord) {
      flushRow();
      const no = partWord.text.trim();
      /* 同一个题号再次出现 = **同一道题跨页续表**（实测第 10 题跨第 15/16 页）
       * ⇒ 合并进已有小问，不新开一个（否则题被劈成两半、总分对不上）。 */
      const existing = parts.find((p) => p.no === no);
      current = existing || { no, totalMark: null, totalTop: null, totalBottom: null, totalPage: null, points: [] };
      if (!existing) parts.push(current);
      inAlternative = false;
      /* 独立一行的 `Method 2/3`（题号行上，实测 9709/62 m19 7(iii) 行 301）⇒ 下一个给分点开新支 */
      if (/\bMethod\s+[2-9]\b/i.test(text)) pendingBranch = true;
    }

    /* Marks 列里的裸数字 ⇒ 这一小问的官方总分（独占一行时）
     * ⚠ 递降码 `B2, 1, 0` 里的 `0` **不是**总分 ⇒ 要把它排除掉
     *   （否则误报「给分码与裸数字同行」，实测 9709/12 m20 第 1 题）。 */
    const graduatedWords = new Set(
      codes.filter((c) => Array.isArray(c.consumed)).flatMap((c) => c.consumed)
    );
    const bareNumbers = mWords.filter(
      (w) => !graduatedWords.has(String(w.text || '').trim()) && /^\d{1,2}$/.test(String(w.text || '').trim())
    );
    if (bareNumbers.length && !codes.length && !aWords.length && !qWords.length) {
      if (current) {
        if (current.totalMark === null) {
          current.totalMark = Number(bareNumbers[0].text.trim());
          /* 总分那一行的位置：用来裁「官方评分标准」的区域图。 */
          current.totalTop = line.top;
          current.totalBottom = line.bottom;
          current.totalPage = line.page;
        } else problems.push(`第 ${current.no} 小问：读到第二个总分（${bareNumbers[0].text}）`);
      }
      continue;
    }
    if (bareNumbers.length && codes.length) {
      problems.push(
        `第 ${current ? current.no : '?'} 小问：给分码与裸数字同行（${bareNumbers
          .map((w) => w.text)
          .join(',')}）⇒ 总分口径需人工确认`
      );
    }

    if (!current) continue;

    if (codes.length) {
      flushRow();
      row = {
        answer: aWords.map((w) => w.text).join(' '),
        guidance: gWords.map((w) => w.text).join(' '),
        codes,
        branchStart: pendingBranch,
        page: line.page,
        top: line.top,
        bottom: line.bottom
      };
      pendingBranch = false;
    } else if (row) {
      if (aWords.length) row.answer = `${row.answer} ${aWords.map((w) => w.text).join(' ')}`.trim();
      if (gWords.length)
        row.guidance = `${row.guidance} ${gWords.map((w) => w.text).join(' ')}`.trim();
      /* 续行也可能比上一行更靠下 ⇒ 行的下边界要跟着长（裁图区域要用） */
      if (Number.isFinite(line.top) && line.top < row.top) row.top = line.top;
      if (Number.isFinite(line.bottom) && line.bottom > row.bottom) row.bottom = line.bottom;
    }
  }
  flushRow();

  /* ── ③ 汇总与体检 ── */
  for (const p of parts) {
    if (p.totalMark === null) {
      problems.push(`第 ${p.no} 小问：没读到官方印刷的总分`);
      continue;
    }
    if (!p.points.length) problems.push(`第 ${p.no} 小问：没读到给分点`);
  }
  const withTotal = parts.filter((p) => p.totalMark !== null);
  if (!withTotal.length && parts.length) problems.push('所有小问都没读到总分 ⇒ 版式切列可能失效');

  return { parts, problems };
}

/**
 * 给分点的分值合计 vs 官方印刷总分：**对不上就说明「哪些码是二选一」没解析出来**。
 *
 * 这不是错误（官方一行里可能有多个码、也可能是二选一），
 * 而是**判据**：对不上时**不许**自动求和给分（自评守卫会拒绝），只能让用户自己对照 ms 勾。
 *
 * @returns {number}
 */
export function sumPointMarks(points) {
  let total = 0;
  for (const p of points || []) total += Number.isFinite(p.mark) ? p.mark : 0;
  return total;
}

/**
 * 每个小问：给分点分值合计 vs 官方印刷总分。
 *
 * @returns {{ no:string, totalMark:number|null, sum:number, match:boolean, pointCount:number }[]}
 */
/**
 * 「同一小问给了多套可选解法」的分支切分（实测 9709/42 m18 第 2 小问）：
 *
 *   EITHER: 2P sin θ = P sin 60   （M1, A1, M1, A1 = 4 分）
 *   OR1:    Lami's theorem …      （M1, A1, M1, A1 = 4 分）
 *   OR2:    sine / cosine rule …  （M1, A1, M1, A1 = 4 分）
 *
 * 官方小问总分只算**一套**（4 分），而直加会把三套相加 = 12 分 ⇒ 判「对不上」。
 * ⇒ 判据：按 `EITHER:` / `OR:` / `OR1:` / `OR2:` 起头的点切分支，
 *   如果**每一支各自合计都等于官方总分** ⇒ 这是可选解法（不是加错），该小问对得上。
 *
 * @param {Array<{answer?:string, mark?:number}>} points
 * @returns {Array<Array<object>>} 分支（每支 = 一段点）；识别不出 ⇒ 空数组
 */
export function splitAlternativeBranches(points) {
  const list = Array.isArray(points) ? points : [];
  if (!list.length) return [];
  const starts = new Set();
  for (let i = 0; i < list.length; i += 1) {
    /* ④ 解析阶段打在给分点上的「分支起点」标记（独立一行的 `Method 3` 等） */
    if (list[i].branchStart === true) {
      starts.add(i);
      continue;
    }
    const a = String(list[i].answer || '');
    /* ① 行首标记：`EITHER:` / `OR:` / `OR1:` */
    if (/^\s*(?:EITHER|OR\d*)\s*[:.]/i.test(a)) starts.add(i);
    /* ② 行尾标记：`… V = 7.21 m s–1 OR`（实测 9709/52 m19 3(ii)）⇒ 下一个点开新支 */
    else if (/\bOR\s*$/i.test(a) && i + 1 < list.length) starts.add(i + 1);
    /* ③ `Method 2` / `Method 3`（实测 9709/62 m19 1(ii)、4(ii)）⇒ 下一个点开新支 */
    else if (/\bMethod\s+[2-9]\b/i.test(a) && i + 1 < list.length) starts.add(i + 1);
  }
  if (!starts.size) return [];
  const sorted = [...starts].sort((x, y) => x - y);
  if (sorted[0] !== 0) sorted.unshift(0);
  const branches = [];
  for (let k = 0; k < sorted.length; k += 1) {
    const from = sorted[k];
    const to = k + 1 < sorted.length ? sorted[k + 1] : list.length;
    branches.push(list.slice(from, to));
  }
  return branches;
}

/**
 * 多分支可选解法是否每条分支都等于官方小问总分（纯函数）。
 * 分支不足 2 支 ⇒ false（不是「可选解法」，就是加错了）。
 */
export function alternativesMatchTotal(points, totalMark) {
  const total = Number(totalMark);
  if (!Number.isFinite(total) || total <= 0) return false;
  const branches = splitAlternativeBranches(points);
  if (branches.length < 2) return false;
  return branches.every(
    (b) => b.reduce((a, x) => a + Number(x.mark || 0), 0) === total
  );
}

export function summarizeParts(parts) {
  return (parts || []).map((p) => {
    const sum = sumPointMarks(p.points);
    const match = p.totalMark !== null && sum === p.totalMark;
    return {
      no: p.no,
      totalMark: p.totalMark,
      sum,
      pointCount: p.points.length,
      match,
      alternatives: !match && alternativesMatchTotal(p.points, p.totalMark)
    };
  });
}

export default {
  extractMarkPoints,
  sumPointMarks,
  summarizeParts,
  splitAlternativeBranches,
  alternativesMatchTotal,
  parseMarksColumn
};
