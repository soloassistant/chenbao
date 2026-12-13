/**
 * paper-text.mjs —— PDF 文本层的**清洗**（纯函数，不读文件、不联网）。
 *
 * ## ① `(cid:N)` 残码
 *
 * CAIE/UCLES 的 PDF 用自定义编码存引号，文本层里会漏成 `(cid:3)`。
 * 实测（0500/11 qp，2026-12-13）：**只出现 cid:3**，出现在 `‘Coco Taxi (cid:3) tourists.’`
 * ⇒ cid:3 = 右单引号 `’`。
 * 其它 cid 编号**未在本次语料里出现** ⇒ 不猜（未核实项不补全），原样留着并登记。
 *
 * ## ② 「评分标准」列里混着**题面复述**
 *
 * 英语 ms 的 `Question | Answer | Marks` 表里，`Answer` 列开头会把**题目重述一遍**
 * （实测 1(a)：`Give the three ways to travel … according to the text.`
 * 然后才是真正的给分说明 `Award 1 mark for any combination of three from: …`）。
 * ⇒ 站内已经把题面单独展示了 ⇒ 这里把**给分说明**切出来，重述部分丢掉。
 *
 * 切分锚点用**给分说明才有的关键词**（Award / You must / Accept / Mark with /
 * Indicative / Note / A1…）。找不到就**整段保留**（宁可多显示，也不丢内容）。
 */

/** 已在本次语料里核实过的 cid 映射（其余**不猜**）。 */
const CID_MAP = { 3: '’' };

/** 给分说明的锚点关键词。 */
const GUIDANCE_ANCHOR = /\b(Award|You must|Accept|Mark with|Indicative|Note|A[12])\b/;

/** 清掉 PDF 文本层里的残码与多余空白。 */
export function cleanPdfText(text) {
  return String(text ?? '')
    .replace(/\(cid:(\d+)\)/g, (whole, n) => {
      const ch = CID_MAP[Number(n)];
      return ch === undefined ? whole : ch;
    })
    /* 符号字体（Symbol/MT Extra）留下的私用区码位 ⇒ 还原成项目符号
       （实测英语 ms 的给分说明里是 `` ⇒ `•`）。 */
    .replace(/[\uE000-\uF8FF]/g, '• ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * 从 ms 的 `Answer` 列里切出**给分说明**（去掉开头的题面复述）。
 *
 * @returns {{ criteria: string, restated: string }} restated = 被切掉的题面复述（空串表示没切）
 */
export function splitCriteria(text) {
  const t = cleanPdfText(text);
  const m = GUIDANCE_ANCHOR.exec(t);
  if (!m || m.index <= 0) return { criteria: t, restated: '' };
  return { criteria: t.slice(m.index).trim(), restated: t.slice(0, m.index).trim() };
}

export default { cleanPdfText, splitCriteria };
