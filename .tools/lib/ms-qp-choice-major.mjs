#!/usr/bin/env node
/**
 * ms-qp-choice-major.mjs —— **官方 qp 交叉核对（按大题号归并的选答组二选一）**（共享纯函数，判据 T）。
 *
 * ## 为什么要有它（2026-12-20 实测）
 *
 * 判据 U（`.tools/lib/ms-qp-choice.mjs`）解决的是 **9700/41–43 里印 `[Total: N]` 行**的那一族：
 *   题级总分行 ⇒ 单元顺序号 1…N ⇒ 选答组按**顺序号**匹配。
 *
 * ⚠ 但 9700/4x 还有**另一族版式**（实测 9700/m17–m21、s17–s21、w17–w21 共 31 份）：
 *   · ms 是**三列**（`Question | Answer | Marks`），**没有 `[Total: N]` 行**；
 *   · **Marks 列的裸数字 = 该小问的官方总分**（实测 `1(a)(i) … 1`、`1(b) … 6`、`2(a)(i) … 2`）；
 *   · ⇒ 判据 U 的 `extractOfficialTotalRows()` 读到 **0 行** ⇒ 判据 U 对这族**完全无效**。
 *
 * 这族的 Σ 恒为 **115**、封面 **100** ⇒ 差 **15** 分。根因（已实测 qp 原文）：
 *
 *     Section A
 *     Answer all questions.
 *     Section B
 *     Answer one question.
 *     9 (a) …
 *     10 (a) …
 *
 * ⇒ Section B 的 **9 与 10 两题是二选一**（各 15 分）⇒ 85 + 15 = 100 ✔。
 *
 * ## 与判据 U 的差别（一句话）
 *
 * |  | 判据 U | **判据 T（本文件）** |
 * |--|--------|-------------------|
 * | ms 的官方总分来源 | `[Total: N]` 行 | **Marks 列裸数字**（按小问） |
 * | 选答组匹配键 | 题级总分的**顺序号** 1…N | **大题号**（`9` / `10`） |
 *
 * ⚠ 两者**共用** `parseQpChoice()`（qp 侧完全一样）⇒ qp 只解析一次、两套判据各自用。
 *
 * ## 判据（与其它版式同一套：官方总分对账）
 *
 *   ① ms 的 Marks 列裸数字（按小问）**按大题号归并** ⇒ 每个大题一个官方总分；
 *   ② qp 里最后一条「Answer one question」之后的题号 = 选答组（≥ 2 个大题号）；
 *   ③ 选答组内**各题分值相等**（否则「二选一」的总分不唯一 ⇒ 判负）；
 *   ④ **组内大题号必须能在 ms 的大题号集合里找到**（不许越界）；
 *   ⑤ Σ(必答大题) + Σ(每个选答组只算**一个**) == 封面官方总分 ⇒ 才放行。
 *
 * ⚠ 自评单元的形态：必答题各自成单元；**一个选答组 = 一个单元**（`no` 用 `9/10`），
 *   这样单元分值之和才等于封面总分（站内「整卷 Σ == 封面」的门禁口径不变）。
 * ⚠ 官方只印到题级 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { parseQpChoice } from './ms-qp-choice.mjs';

/**
 * 小问号 ⇒ 大题号（`1(a)(i)` → `1`；`12` → `12`）。
 *
 * ⚠ 只认**开头**的数字（官方的小问号一定是 `数字` 开头）⇒
 *   `4(so)` 这类**官方笔误小问号**也归到 4（不新建大题）。
 *
 * @param {string|null} no
 * @returns {number|null}
 */
export function majorOfNo(no) {
  const m = String(no === null || no === undefined ? '' : no).match(/^\s*(\d{1,2})/);
  return m ? Number(m[1]) : null;
}

/**
 * 小问列表 ⇒ 大题级官方总分（纯函数；门禁直接调用）。
 *
 * @param {Array<{no?:string, totalMark?:number|null}>} parts
 * @returns {Map<number, number>} 大题号 → 该大题各小问分值之和
 */
export function groupTotalsByMajor(parts) {
  const map = new Map();
  for (const p of Array.isArray(parts) ? parts : []) {
    const q = majorOfNo(p && p.no);
    if (q === null) continue;
    const v = Number(p && p.totalMark);
    if (!Number.isFinite(v)) continue;
    map.set(q, (map.get(q) || 0) + v);
  }
  return map;
}

/**
 * 选答组对账（**按大题号**；共享纯函数；门禁与候选构造共用同一份实现）。
 *
 * @param {Map<number, number>|Array<[number,number]>} majorTotals 大题号 → 官方总分
 * @param {number|null} declaredTotal 封面声明的官方总分
 * @param {{groups?:number[][], problems?:string[]}} choice `parseQpChoice()` 的结果
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null,
 *            units:Array<{no:string,totalMark:number}>, choiceUnits:Array<{no:string,totalMark:number}>}}
 */
export function checkQpChoiceMajor(majorTotals, declaredTotal, choice) {
  const declared = Number(declaredTotal);
  const map =
    majorTotals instanceof Map
      ? majorTotals
      : new Map(Array.isArray(majorTotals) ? majorTotals : []);
  const problems = [];
  const choiceUnits = [];
  const units = [];
  const empty = { ok: false, problems, sum: 0, declared: null, units: [], choiceUnits };

  if (!map.size) {
    problems.push('没读到任何小问级官方总分（Marks 列裸数字）');
    return empty;
  }
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
    return empty;
  }
  const groups = choice && Array.isArray(choice.groups) ? choice.groups : [];
  if (!groups.length) {
    problems.push(
      `qp 没给出选答组${choice && Array.isArray(choice.problems) && choice.problems.length ? `：${choice.problems.join('；')}` : ''}`
    );
    return { ...empty, declared };
  }

  /* 选答组 → 每个成员记下「这一组只算一个」的分值 */
  const groupOfMajor = new Map();
  for (const g of groups) {
    const nums = (Array.isArray(g) ? g : []).filter((n) => Number.isInteger(n));
    if (nums.length < 2) {
      problems.push(`选答组不足 2 题：${nums.join(',') || '（空）'}`);
      continue;
    }
    const missing = nums.filter((n) => !map.has(n));
    if (missing.length) {
      problems.push(`选答题号越界（ms 只有大题 ${[...map.keys()].sort((a, b) => a - b).join(',')}）：${missing.join(',')}`);
      continue;
    }
    const marks = nums.map((n) => map.get(n));
    if (!marks.every((m) => Number.isFinite(m) && m === marks[0])) {
      problems.push(`选答组内分值不等（二选一的总分不唯一）：${nums.map((n, k) => `${n}=${marks[k]}`).join(' ')}`);
      continue;
    }
    for (const n of nums) groupOfMajor.set(n, { no: nums.join('/'), totalMark: marks[0] });
    choiceUnits.push({ no: nums.join('/'), totalMark: marks[0] });
  }
  if (problems.length) return { ...empty, declared, choiceUnits };

  /* 单元输出：必答大题各自成单元；选答组在**第一个成员的位置**合并成一个单元 */
  const majors = [...map.keys()].sort((a, b) => a - b);
  for (const q of majors) {
    const grp = groupOfMajor.get(q);
    if (!grp) {
      units.push({ no: String(q), totalMark: map.get(q) });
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

export default { majorOfNo, groupTotalsByMajor, checkQpChoiceMajor, parseQpChoice };
