#!/usr/bin/env node
/**
 * ms-bracket-inline.mjs —— **行内方括号分值**版式（2015 年前后的 CAIE 旧卷）的解析（纯函数）。
 *
 * ## 为什么要有这个版式（2026-12-18 实测）
 *
 * 现有版式都要求「分值在某一列」（给分码 / 裸数字 / 方括号列）：
 *   · `ms-mark-points.mjs`：Question｜Answer｜Marks｜Guidance（给分码）
 *   · `ms-answers.mjs` / `ms-mcq-key.mjs`：客观题答案表 / 答案键表
 *   · `ms-line-marks.mjs`：Marks 列是每行分值
 *   · `ms-old-style.mjs`：2015–2017 无列头/给分码/方括号列
 *
 * 但 2015 年前后的 IGCSE 卷（实测 0610_s15_ms_22、9702_s16_ms_22 等）是另一种形态：
 *   - 表头是 `Question Answers Marks Guidance for examiners`（3 列）或 `Question Mark Scheme Mark Total`；
 *   - **分值不在单独的列里，而是写在每行末尾的方括号里**（`… backbone ; [1]`、`max [2]`）；
 *   - 没有单独的「小问总分」列 ⇒ 该 part 的官方总分 = 本行（及其续行）的 `[N]` 之和；
 *   - 大题末尾有 `[Total: N]` 行（可交叉验证）；
 *   - 到处是**以数字开头的普通句子**（`1 mark if YES / NO column correct`、
 *     `2 41 24 8 3:1 ;`）⇒ 不能看到行首数字就当新小问。
 *
 * ## 判据（与其它版式同一套：官方总分对账）
 *
 *   Σ(每个小问的 `[N]` 之和) == 封面声明的总分（`Maximum Mark: N`），且**每个小问都读到了分值**。
 *
 * ## 小问号识别（不能裸认行首数字）
 *
 * 复用 `ms-old-style.mjs` 的 `splitPartTokens` / `mergePartTokens`（同一份切词），
 * 但额外加**顺序约束** `acceptPartChange()`：
 *   - 同题号：只有**带括号**的（子小问推进，如 `(ii)`、`(b)`）才算；
 *     裸数字（`2 A1` 之类的公式下标/计算行）不算新小问；
 *   - 新题号：必须正好是**上一题 + 1**；跳号/倒退一律当噪声。
 *   （实测：不加顺序约束只过 12 份；加了之后 61 份。）
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { splitPartTokens, mergePartTokens } from './ms-old-style.mjs';

/** 行内方括号分值：`[1]` / `[ 2 ]`。 */
const BRACKET_MARK = /\[\s*(\d{1,2})\s*\]/g;

/** 噪声行（页眉/页脚/版权/说明段落/表头重复）。 */
const NOISE = [
  /^©/,
  /^Page\s+\d+\s+Mark Scheme/i,
  /Mark Scheme Syllabus Paper/i,
  /^Cambridge (International|IGCSE)/i,
  /^Question\s+(?:\w+\s+)?(?:Answers?|Mark Scheme|Mark)\b/i,
  /^PUBLISHED$/i
];

/**
 * 一行里的方括号分值（`[1]` / `[ 2 ]`），按出现顺序返回数字（1–30）。
 *
 * 纯函数。`[Total: 4]` 这种带文字的方括号**不**匹配（它有冒号/字母）。
 *
 * @param {string} text
 * @returns {number[]}
 */
export function bracketMarksOf(text) {
  const out = [];
  const s = String(text || '');
  BRACKET_MARK.lastIndex = 0;
  let m;
  while ((m = BRACKET_MARK.exec(s)) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 30) out.push(n);
  }
  return out;
}

/** 小问号的顶号（`5(c)(ii)` → 5）。 */
export function topQuestionNo(no) {
  const m = /^(\d{1,2})/.exec(String(no || ''));
  return m ? Number(m[1]) : null;
}

/**
 * 「切换到这个小问号」算不算合法（顺序约束，纯函数）。
 *
 * ⚠ 为什么必须要有这条（2026-12-18 实测）：
 *   旧卷里到处是 `1 mark if YES / NO column correct`、`2 41 24 8 3:1 ;` 这种**以数字开头的普通行**
 *   ⇒ 行首切词会把它们当成新小问（`1` / `8`）⇒ `max [5]` 的分值被算进假小问里
 *   ⇒ 真小问没分值 / Σ 对不上。
 *
 * 规则：
 *   ① 同一个题号：必须是**带括号**的子小问（`(a)`/`(ii)`）才算；裸数字不算；
 *   ② 新题号：必须正好是上一题 +1（跳号、倒退一律当噪声）。
 *   （第 ①/② 条都不满足 ⇒ 认为是噪声行，保持当前小问不变。）
 *
 * @param {string|null} current 当前小问号
 * @param {string|null} merged  切词合并出来的小问号
 * @returns {boolean}
 */
export function acceptPartChange(current, merged) {
  if (!merged || merged === current) return false;
  if (current === null || current === undefined) return true;
  const a = topQuestionNo(merged);
  const b = topQuestionNo(current);
  if (a === null || b === null) return false;
  if (a === b) return /\(/.test(merged);
  return a === b + 1;
}

/**
 * 解析「行内方括号分值」版式（纯函数）。
 *
 * @param {Array} lines
 * @returns {{parts:Array, problems:string[], sum:number}}
 *   parts[i] = { no, totalMark:number|null, points:[{code:'',mark,answer}] }
 *   · 一个小问的 `totalMark` = 该小问所有行里的 `[N]` 之和（多数小问只有一个 `[N]`）；
 *   · `points` 的每项 = 一行里的一个 `[N]`（官方逐点分值：每行一个分值，只是没有给分点编号）。
 */
export function parseBracketInline(lines) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const parts = [];
  const byNo = new Map();
  const problems = [];
  let current = null;

  for (const l of all) {
    const text = String(l.text || '').trim();
    if (!text) continue;
    if (NOISE.some((re) => re.test(text))) continue;
    const ws = Array.isArray(l.words) && l.words.length ? l.words : [{ text }];
    const { tokens } = splitPartTokens(ws);
    if (tokens.length) {
      const merged = mergePartTokens(current, tokens);
      if (acceptPartChange(current, merged)) {
        current = merged;
        if (!byNo.has(current)) {
          const p = { no: current, totalMark: null, points: [] };
          byNo.set(current, p);
          parts.push(p);
        }
      }
    }
    if (!current) continue;
    const p = byNo.get(current);
    for (const n of bracketMarksOf(text)) {
      p.points.push({ code: '', mark: n, answer: text });
    }
  }

  let sum = 0;
  for (const p of parts) {
    if (p.points.length) {
      p.totalMark = p.points.reduce((a, x) => a + x.mark, 0);
      sum += p.totalMark;
    } else {
      p.totalMark = null;
      problems.push(`第 ${p.no} 小问：没读到 [N] 分值`);
    }
  }
  if (!parts.length) problems.push('没读到任何「行内方括号分值」的小问');
  return { parts, problems, sum };
}

export default { bracketMarksOf, topQuestionNo, acceptPartChange, parseBracketInline };
