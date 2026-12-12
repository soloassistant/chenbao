/**
 * ms-answers.mjs —— **官方评分标准（mark scheme）答案表**的解析纯函数。
 *
 * ## 为什么单独抽一个纯函数（而不是塞进抽取脚本里）
 *
 * 2026-12-13 实测发现：`paperStructures.json` 的 `markScheme` 只到 32 条，
 * 而官方 ms 的文本层里 **40 题的答案全在**（格式「题号 答案字母 分值」三列）。
 * 少的那 8 条不是「抽不到」，而是抽取时**按已入库题面对齐丢掉的** ⇒
 * 含图/选项在图上的题，其实**本来就有答案**，只是没被留下来。
 *
 * ⇒ 答案解析必须**与题面抽取解耦**：答案只依赖 ms 文本层，题面（含图）可以走图片。
 * 这条解析逻辑是「事实的判定」，所以抽成**纯函数**：
 *   · 抽取器调用它写数据；
 *   · 门禁调用它**用构造输入**断言行为（不依赖本机有没有语料）。
 *
 * ## 输入形态
 *
 * 传入「每页的行数组」（行 = 版式上的一行文本），例如：
 *   ["Cambridge International AS & A Level – Mark Scheme May/June 2026",
 *    "Question Answer Marks",
 *    "1 D 1", "2 B 1", ..., "40 D 1",
 *    "© Cambridge University Press & Assessment 2026 Page 3 of 3"]
 *
 * ## 输出
 *
 * { answers: [{ no, answer, marks }], rejected: [{ line, reason }] }
 *   · `no`     题号（数字）
 *   · `answer` 答案字母（大写 A–E）
 *   · `marks`  该题分值（默认 1）
 *   · `rejected` 被判为「不是答案行」的行 + 原因（**不静默丢弃**：便于审计）
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 一行能不能判成答案行：行首是题号，后面跟答案字母（可有可无分值列）。 */
const ANSWER_LINE = /^\s*(\d{1,3})\s+([A-Ea-e])(?:\s+(\d+(?:\.\d+)?))?\s*$/;
/**
 * 官方作废题：`<no> Question Discounted <marks>`（实测 0625/21 2024 第 14 题）。
 * 这类题**有官方记录但没有答案** ⇒ 覆盖检查里算「已覆盖」（不是缺题），
 * 但答案记为 `DISCOUNTED`，**不许**当成有答案去判分。
 */
const DISCOUNTED_LINE = /^\s*(\d{1,3})\s+(?:Question\s+)?Discounted(?:\s+(\d+(?:\.\d+)?))?\s*$/i;
/** 明确不是答案行的行（页眉/页脚/说明），用于分类，不算「可疑」。 */
const NOISE = [
  /^Question\s+Answer\s+Marks$/i,
  /^Marks?$/i,
  /^Answer$/i,
  /^Cambridge International/i,
  /^PUBLISHED$/i,
  /^MARK SCHEME$/i,
  /^©/,
  /\[Turn over\]/i,
  /^\s*$/,
  /^Maximum Mark:/i,
  /^This mark scheme/i,
  /^We cannot discuss/i,
  /^together with the question paper/i,
  /^This document consists of/i
];

/**
 * 解析 ms 文本行 ⇒ 完整答案表。
 *
 * @param {string[]} lines 每页的行（可多页，顺序拼接）
 * @returns {{answers: Array<{no:number,answer:string,marks:number}>, rejected: Array<{line:string,reason:string}>}}
 */
export function parseMsAnswerTable(lines) {
  const answers = [];
  const rejected = [];
  const seen = new Map();

  for (const raw of Array.isArray(lines) ? lines : []) {
    const line = String(raw).replace(/\s+/g, ' ').trim();
    if (NOISE.some((re) => re.test(line))) continue;

    const m = ANSWER_LINE.exec(line);
    const dm = DISCOUNTED_LINE.exec(line);
    if (!m && !dm) {
      /* 不是答案行：如果是「纯数字行」也算可疑（答案列缺失），其余归为噪声 */
      if (/^\s*\d{1,3}\s*$/.test(line)) rejected.push({ line, reason: '只有题号，没有答案列' });
      continue;
    }
    const no = Number((m || dm)[1]);
    const discounted = !m;
    const answer = discounted ? 'DISCOUNTED' : m[2].toUpperCase();
    const marksRaw = discounted ? dm[2] : m[3];
    const marks = marksRaw === undefined ? 1 : Number(marksRaw);
    if (!Number.isInteger(no) || no < 1) {
      rejected.push({ line, reason: '题号不合法' });
      continue;
    }
    if (seen.has(no)) {
      rejected.push({ line, reason: `题号 ${no} 重复（已收 ${seen.get(no).answer}）` });
      continue;
    }
    const rec = discounted ? { no, answer, marks, discounted: true } : { no, answer, marks };
    seen.set(no, rec);
    answers.push(rec);
  }

  answers.sort((a, b) => a.no - b.no);
  return { answers, rejected };
}

/**
 * 校验一份答案表是否**完整**覆盖声明题数。
 * 纯函数：门禁用构造输入断言它（缺题 / 多题 / 非法字母都要能判出来）。
 *
 * @param {Array<{no:number,answer:string}>} answers
 * @param {number} declaredTotal 官方卷声明的题数
 */
export function checkAnswerCoverage(answers, declaredTotal) {
  const problems = [];
  const total = Number(declaredTotal);
  if (!Number.isInteger(total) || total <= 0) {
    problems.push(`声明题数不合法：${declaredTotal}`);
    return { ok: false, missing: [], extra: [], problems };
  }
  const have = new Set(answers.map((a) => a.no));
  const missing = [];
  for (let i = 1; i <= total; i += 1) if (!have.has(i)) missing.push(i);
  const extra = answers.filter((a) => a.no > total).map((a) => a.no);
  if (missing.length) problems.push(`缺 ${missing.length} 题（${missing.slice(0, 12).join(',')}${missing.length > 12 ? '…' : ''}）`);
  if (extra.length) problems.push(`多 ${extra.length} 题（${extra.slice(0, 12).join(',')}）`);
  for (const a of answers) {
    if (a.discounted) continue; // 官方作废题：没有答案，也不该有
    if (!/^[A-E]$/.test(String(a.answer || '').toUpperCase())) {
      problems.push(`第 ${a.no} 题答案字母不合法：${JSON.stringify(a.answer)}`);
    }
  }
  return { ok: problems.length === 0, missing, extra, problems };
}

export default { parseMsAnswerTable, checkAnswerCoverage };
