#!/usr/bin/env node
/**
 * ms-qp-choice.mjs —— **官方 qp 交叉核对：选答组（二选一）**（共享纯函数，判据 U）。
 *
 * ## 为什么要有它（2026-12-20 实测）
 *
 * 有一族 CAIE 官方 ms（实测 9700/41–43 共 10 份）印的**官方题级总分**之和是 **115**，
 * 而封面声明的总分是 **100** ⇒ 前面的判据（含判据 W 的 `[Total: N]`）一律判负：
 *   `Σ(官方题级总分) 115 ≠ 封面总分 100`。
 *
 * ⚠ 这不是官方自相矛盾 —— **官方题面 qp** 明确写：
 *
 *     Section A
 *     Answer all questions.
 *     Section B
 *     Answer one question.
 *     9 (a) …
 *     10 (a) …
 *
 * ⇒ Section B 的两道题是**二选一**（`9` 或 `10`，实测两道都是 15 分）
 * ⇒ 封面总分 = Σ(必答题) + 选答题之一 = 85 + 15 = 100 ✔。
 *
 * ## 判据（与其它版式同一套：官方总分对账）
 *
 *   ① qp 里有「Answer one question」选答说明，且其后列出的题号构成**一个选答组**（≥ 2 题）；
 *   ② 选答组的题号都落在 ms 的题级总分行范围内（1…N）；
 *   ③ 选答组内各题分值**相等**（否则「二选一」的总分不唯一 ⇒ 判负）；
 *   ④ Σ(必答题) + Σ(每个选答组只算**一个**) == 封面官方总分 ⇒ 才放行。
 *
 * ⚠ 自评单元的形态：必答题各自成单元；**一个选答组 = 一个单元**（`no` 用 `9/10` 表示二选一），
 *   这样单元分值之和才等于封面总分（站内「整卷 Σ == 封面」的门禁口径不变）。
 * ⚠ 官方只印到题级总分 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 选答说明：官方原文 `Answer one question.` / `Answer any one question.`（大小写不敏感）。 */
export const ONE_QUESTION_RE = /^\s*Answer\s+(?:one|any\s+one)\b/i;

/** qp 里的一道题的开头行：`9 (a) …` / `10 (a) …` / `9  Explain …`（题号后跟 `(a)` 或大写起头）。 */
export const QP_QHEAD_RE = /^\s*(\d{1,2})\s*(?:\([a-z]\)|\s+[A-Z(])/;

/**
 * 解析 qp 里的**选答组**（纯函数）。
 *
 * ⚠ 只认**最后一个**「Answer one question」——封面页往往也印一遍同一句话，
 *   其后跟着各种数字（`1 hour`、`2 hours`…）⇒ 取第一个会被噪声淹没。
 *
 * @param {Array<{text?:string}>} qpLines qp 的行序列
 * @returns {{ok:boolean, groups:number[][], allQuestions:number[], instructionLine:string, problems:string[]}}
 */
export function parseQpChoice(qpLines) {
  const lines = Array.isArray(qpLines) ? qpLines : [];
  const problems = [];
  const instr = [];
  lines.forEach((l, i) => {
    const text = String((l && l.text) || '').trim();
    if (text && ONE_QUESTION_RE.test(text)) instr.push({ i, text });
  });
  if (!instr.length) {
    problems.push('qp 里没读到「Answer one question」选答说明');
    return { ok: false, groups: [], allQuestions: [], instructionLine: '', problems };
  }
  const last = instr[instr.length - 1];

  /* 选答组 = 最后一条选答说明之后出现的题号（去重、升序） */
  const nums = new Set();
  for (let i = last.i + 1; i < lines.length; i += 1) {
    const text = String((lines[i] && lines[i].text) || '').trim();
    if (!text) continue;
    const m = QP_QHEAD_RE.exec(text);
    if (m) nums.add(Number(m[1]));
  }
  const group = [...nums].sort((a, b) => a - b);

  /* 整份 qp 的题号（交叉核对用；去重、升序） */
  const all = new Set();
  for (const l of lines) {
    const text = String((l && l.text) || '').trim();
    if (!text) continue;
    const m = QP_QHEAD_RE.exec(text);
    if (m) all.add(Number(m[1]));
  }
  const allQuestions = [...all].sort((a, b) => a - b);

  if (group.length < 2) {
    problems.push(`选答说明之后的题号不足 2 个：${group.join(',') || '（空）'}`);
  }

  return {
    ok: problems.length === 0,
    groups: group.length >= 2 ? [group] : [],
    allQuestions,
    instructionLine: last.text.slice(0, 120),
    problems
  };
}

/**
 * 选答组对账（纯函数；门禁与候选构造共用同一份实现）。
 *
 * @param {Array<{no:string,totalMark:number}>} msUnits 题级总分行 → 单元（顺序号 1…N）
 * @param {number|null} declaredTotal 封面声明的官方总分
 * @param {{groups:number[][], problems?:string[]}} choice `parseQpChoice()` 的结果
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null,
 *            units:Array<{no:string,totalMark:number}>, choiceUnits:Array<{no:string,totalMark:number}>}}
 */
export function checkQpChoice(msUnits, declaredTotal, choice) {
  const declared = Number(declaredTotal);
  const list = (Array.isArray(msUnits) ? msUnits : []).map((u) => ({
    no: String(u && u.no !== undefined ? u.no : ''),
    totalMark: Number(u && u.totalMark)
  }));
  const problems = [];
  const choiceUnits = [];
  const empty = { ok: false, problems, sum: 0, declared: null, units: [], choiceUnits };

  if (!list.length) {
    problems.push('没读到任何官方题级总分（[Total: N]）');
    return empty;
  }
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
    return empty;
  }
  const groups = (choice && Array.isArray(choice.groups)) ? choice.groups : [];
  if (!groups.length) {
    problems.push(
      `qp 没给出选答组${choice && Array.isArray(choice.problems) && choice.problems.length ? `：${choice.problems.join('；')}` : ''}`
    );
    return { ...empty, declared };
  }

  /* 题号 → 单元下标（题级总分行用顺序号 1…N） */
  const byNo = new Map();
  list.forEach((u, i) => byNo.set(i + 1, u));

  /** 每个选答组：校验 + 记下「这一组只算一个」的分值 */
  const groupOfIndex = new Map();
  for (const g of groups) {
    const nums = (Array.isArray(g) ? g : []).filter((n) => Number.isInteger(n));
    if (nums.length < 2) {
      problems.push(`选答组不足 2 题：${nums.join(',') || '（空）'}`);
      continue;
    }
    const missing = nums.filter((n) => !byNo.has(n));
    if (missing.length) {
      problems.push(`选答题号越界（ms 只有 ${list.length} 道题）：${missing.join(',')}`);
      continue;
    }
    const marks = nums.map((n) => byNo.get(n).totalMark);
    if (!marks.every((m) => Number.isFinite(m) && m === marks[0])) {
      problems.push(`选答组内分值不等（二选一的总分不唯一）：${nums.map((n, k) => `${n}=${marks[k]}`).join(' ')}`);
      continue;
    }
    for (const n of nums) groupOfIndex.set(n, { no: nums.join('/'), totalMark: marks[0] });
    choiceUnits.push({ no: nums.join('/'), totalMark: marks[0] });
  }
  if (problems.length) return { ...empty, declared, choiceUnits };

  /* 单元输出：必答题各自成单元；选答组在**第一个成员的位置**合并成一个单元 */
  const units = [];
  for (let no = 1; no <= list.length; no += 1) {
    const grp = groupOfIndex.get(no);
    if (!grp) {
      units.push({ no: String(no), totalMark: list[no - 1].totalMark });
      continue;
    }
    if (units.some((u) => u.no === grp.no)) continue;
    units.push({ no: grp.no, totalMark: grp.totalMark });
  }

  const sum = units.reduce((a, u) => a + u.totalMark, 0);
  if (sum !== declared) {
    problems.push(`Σ(必答 + 选答组之一) ${sum} ≠ 封面总分 ${declared}`);
  }

  return {
    ok: problems.length === 0,
    problems,
    sum,
    declared,
    units,
    choiceUnits
  };
}

export default { ONE_QUESTION_RE, QP_QHEAD_RE, parseQpChoice, checkQpChoice };
