/**
 * 真题结构化数据的**共享校验器**（merge 与门禁用同一份规则）。
 *
 * 为什么单独一个文件：
 *   · `paper-structure.mjs merge` 必须在**写入前**挡住脏数据；
 *   · `verify-paper-structures.mjs` 必须在**事后**守住同一批不变量。
 *   两处各写一份规则 ⇒ 迟早分叉 ⇒ 「merge 说过了、门禁说没过」这种最难查的假绿/假红。
 *   所以规则只写在这里，两边都 import。
 *
 * 数据形状（`src/data/paperStructures.json`）：
 *   { "version": 1, "papers": [ Paper, ... ] }
 *
 * Paper（与 .tools/paper-structure.mjs 头注释里的「视觉输出 JSON」同形）：
 *   {
 *     "key": "<sha1(qpUrl)>",
 *     "qpUrl": "https://...",           // 必须能在 src/data/papers.json 里找到
 *     "msUrl": "https://...",           // 必须与 qpUrl 同属一场考试
 *     "title": "Edexcel 数学 · 纯数 1 · 2019-06",
 *     "totalMarks": 75,                 // == 各题 mark 之和 == 各 markScheme.totalMark 之和
 *     "durationMin": 90,
 *     "questions": [
 *       { "no": "1", "mark": 6, "kind": "written",
 *         "stem": "……", "options": [], "answer": [],
 *         "command": "……", "pageIndex": 1 }   // pageIndex = qp PDF 的 0 基页号
 *     ],
 *     "markScheme": [
 *       { "no": "1", "totalMark": 6,
 *         "points": [ { "code": "M1", "mark": 1, "text": "……" } ] }
 *     ]
 *   }
 *
 * kind ∈ mc | multi | numeric | written
 *   mc / multi : options ≥ 2 项，answer 非空且每项都必须在 options 里
 *   numeric    : answer 非空（可接受答案字符串数组）
 *   written    : answer 必须是空数组（按 ms 批改，不需要标准答案）
 *
 * 分值上限（结构化阶段就挡住，别等批改时才发现越界）：
 *   · point.mark ≤ 该题 totalMark
 *   · point.maxMark（可选，默认 = point.mark）：必须 ≥ point.mark 且 ≤ 该题 totalMark
 *   · point.awarded（可选，某份答卷实得分）：0 ≤ awarded ≤ maxMark，且同一题内 awarded 之和 ≤ totalMark
 */

/** 允许的题型 */
export const KINDS = ['mc', 'multi', 'numeric', 'written'];

/** store 文件版本 */
export const STORE_VERSION = 1;

function isInt(v) {
  return typeof v === 'number' && Number.isInteger(v);
}

function isNonEmptyStr(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function isStrArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/**
 * 校验一份 Paper。
 * @returns {string[]} 错误列表（空数组 = 合法）
 */
export function validatePaper(paper, ctx = {}) {
  const errors = [];
  const E = (m) => errors.push(m);
  const label = ctx.label ? `${ctx.label}: ` : '';

  if (!paper || typeof paper !== 'object' || Array.isArray(paper)) {
    E('paper 不是对象');
    return errors;
  }

  // ── 必填字段 ──────────────────────────────────────────────────────────────
  for (const f of ['key', 'qpUrl', 'msUrl', 'title']) {
    if (!isNonEmptyStr(paper[f])) E(`缺字段或为空：${f}`);
  }
  if (!isInt(paper.totalMarks) || paper.totalMarks <= 0) E('totalMarks 必须是正整数');
  if (!isInt(paper.durationMin) || paper.durationMin <= 0) E('durationMin 必须是正整数');

  const questions = paper.questions;
  const markScheme = paper.markScheme;
  if (!Array.isArray(questions) || questions.length === 0) E('questions 必须是非空数组');
  if (!Array.isArray(markScheme) || markScheme.length === 0) E('markScheme 必须是非空数组');
  if (!Array.isArray(questions) || !Array.isArray(markScheme)) return errors;

  // ── questions ─────────────────────────────────────────────────────────────
  const qNos = new Set();
  let sumMark = 0;
  for (const [i, q] of questions.entries()) {
    const at = `questions[${i}]`;
    if (!q || typeof q !== 'object') { E(`${at} 不是对象`); continue; }
    if (!isNonEmptyStr(q.no)) E(`${at}.no 必须是非空字符串`);
    else if (qNos.has(q.no)) E(`${at}.no 重复：${q.no}`);
    else qNos.add(q.no);
    if (!isInt(q.mark) || q.mark < 0) E(`${at}.mark 必须是非负整数`);
    else sumMark += q.mark;
    if (!KINDS.includes(q.kind)) E(`${at}.kind 必须是 ${KINDS.join('/')} 之一，实际 ${JSON.stringify(q.kind)}`);
    if (!isNonEmptyStr(q.stem)) E(`${at}.stem 必须是非空字符串`);
    if (!isStrArray(q.options)) E(`${at}.options 必须是字符串数组`);
    if (!isStrArray(q.answer)) E(`${at}.answer 必须是字符串数组`);
    if (typeof q.command !== 'string') E(`${at}.command 必须是字符串（无指令写空串）`);
    if (!isInt(q.pageIndex) || q.pageIndex < 0) E(`${at}.pageIndex 必须是非负整数（qp PDF 的 0 基页号）`);

    if (Array.isArray(q.options) && Array.isArray(q.answer)) {
      if (q.kind === 'mc' || q.kind === 'multi') {
        if (q.options.length < 2) E(`${at}.options 至少 2 项（mc/multi）`);
        if (q.answer.length === 0) E(`${at}.answer 不得为空（mc/multi）`);
        for (const a of q.answer) {
          if (!q.options.includes(a)) E(`${at}.answer 里的 ${JSON.stringify(a)} 不在 options 里`);
        }
      } else if (q.kind === 'numeric') {
        if (q.answer.length === 0) E(`${at}.answer 不得为空（numeric）`);
      } else if (q.kind === 'written') {
        if (q.answer.length !== 0) E(`${at}.answer 必须是空数组（written 靠 ms 批改）`);
      }
    }
  }

  // ── markScheme ───────────────────────────────────────────────────────────
  const mNos = new Set();
  let sumScheme = 0;
  for (const [i, m] of markScheme.entries()) {
    const at = `markScheme[${i}]`;
    if (!m || typeof m !== 'object') { E(`${at} 不是对象`); continue; }
    if (!isNonEmptyStr(m.no)) E(`${at}.no 必须是非空字符串`);
    else if (mNos.has(m.no)) E(`${at}.no 重复：${m.no}`);
    else mNos.add(m.no);
    if (!isInt(m.totalMark) || m.totalMark < 0) E(`${at}.totalMark 必须是非负整数`);
    else sumScheme += m.totalMark;
    if (!Array.isArray(m.points)) { E(`${at}.points 必须是数组`); continue; }
    let sumAwarded = 0;
    for (const [j, p] of m.points.entries()) {
      const pat = `${at}.points[${j}]`;
      if (!p || typeof p !== 'object') { E(`${pat} 不是对象`); continue; }
      if (!isNonEmptyStr(p.code)) E(`${pat}.code 必须是非空字符串`);
      if (!isNonEmptyStr(p.text)) E(`${pat}.text 必须是非空字符串`);
      if (!isInt(p.mark) || p.mark < 0) E(`${pat}.mark 必须是非负整数`);
      if (p.maxMark !== undefined) {
        if (!isInt(p.maxMark) || p.maxMark < 0) E(`${pat}.maxMark 必须是非负整数`);
        else if (isInt(p.mark) && p.maxMark < p.mark) E(`${pat}.maxMark 不得小于 mark`);
        else if (isInt(m.totalMark) && p.maxMark > m.totalMark) E(`${pat}.maxMark 越界（> 该题 totalMark）`);
      }
      if (p.awarded !== undefined) {
        if (!isInt(p.awarded) || p.awarded < 0) E(`${pat}.awarded 必须是非负整数`);
        else {
          const cap = isInt(p.maxMark) ? p.maxMark : (isInt(p.mark) ? p.mark : null);
          if (cap !== null && p.awarded > cap) E(`${pat}.awarded 越界（> ${cap}）`);
          sumAwarded += p.awarded;
        }
      }
    }
    if (sumAwarded > m.totalMark) E(`${at}.points.awarded 之和 ${sumAwarded} 越界（> totalMark ${m.totalMark}）`);
  }

  // ── 题号 ↔ 给分点 一一对应 ────────────────────────────────────────────────
  for (const no of qNos) {
    if (!mNos.has(no)) E(`题号 ${no} 有题目但没有给分点`);
  }
  for (const no of mNos) {
    if (!qNos.has(no)) E(`题号 ${no} 有给分点但没有题目`);
  }

  // ── 每道 written 题必须有 ≥1 个给分点（否则无法「按 ms 批改」）────────────
  const msByNo = new Map(markScheme.map((m) => [m.no, m]));
  for (const q of questions) {
    if (!q || typeof q !== 'object') continue;
    if (q.kind !== 'written') continue;
    const m = msByNo.get(q.no);
    if (!m) continue; // 上面已经报过「有题目但没有给分点」
    if (!Array.isArray(m.points) || m.points.length === 0) {
      E(`题号 ${q.no} 是 written 但没有任何给分点（无法按 ms 批改）`);
    }
  }

  // ── 分值总额三处相等 ──────────────────────────────────────────────────────
  if (isInt(paper.totalMarks)) {
    if (sumMark !== paper.totalMarks) E(`totalMarks(${paper.totalMarks}) ≠ 各题 mark 之和(${sumMark})`);
    if (sumScheme !== paper.totalMarks) E(`totalMarks(${paper.totalMarks}) ≠ 各 markScheme.totalMark 之和(${sumScheme})`);
  }
  // 每题 mark 必须等于同名给分点的 totalMark
  const qByNo = new Map(questions.filter((q) => q && typeof q === 'object').map((q) => [q.no, q]));
  for (const m of markScheme) {
    if (!m || typeof m !== 'object') continue;
    const q = qByNo.get(m.no);
    if (!q) continue;
    if (isInt(q.mark) && isInt(m.totalMark) && q.mark !== m.totalMark) {
      E(`题号 ${m.no}：question.mark(${q.mark}) ≠ markScheme.totalMark(${m.totalMark})`);
    }
  }

  return errors.map((m) => `${label}${m}`);
}

/**
 * 校验整份 store（`src/data/paperStructures.json`）。
 * @param {object} store
 * @param {(p:object)=>string[]} [crossCheck] 外部交叉校验（如 qpUrl 是否存在于 papers.json）
 */
export function validateStore(store, crossCheck) {
  const errors = [];
  const E = (m) => errors.push(m);
  if (!store || typeof store !== 'object' || Array.isArray(store)) {
    E('store 不是对象');
    return errors;
  }
  if (store.version !== STORE_VERSION) E(`version 必须是 ${STORE_VERSION}，实际 ${JSON.stringify(store.version)}`);
  if (!Array.isArray(store.papers)) { E('papers 必须是数组'); return errors; }
  const seen = new Set();
  for (const [i, p] of store.papers.entries()) {
    const errs = validatePaper(p, { label: `papers[${i}]` });
    for (const e of errs) E(e);
    if (p && typeof p === 'object' && isNonEmptyStr(p.qpUrl)) {
      if (seen.has(p.qpUrl)) E(`papers[${i}].qpUrl 重复：${p.qpUrl}`);
      seen.add(p.qpUrl);
    }
    if (crossCheck && p && typeof p === 'object') {
      for (const e of crossCheck(p)) E(`papers[${i}]：${e}`);
    }
  }
  return errors;
}
