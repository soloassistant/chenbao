#!/usr/bin/env node
/**
 * ms-bracket-inline-v3.mjs —— **行内方括号分值**版式的归属修正版（共享纯函数，判据 O）。
 *
 * ## 要修什么（2026-12-20 实测 0620_m15_ms_52 等 83 份）
 *
 * 官方 ms（2015–2016 旧卷）的答案行**常以裸数字开头**：
 *
 *     (e) appropriate scale for y axis (1)
 *     all points correctly plotted (3),
 *     3 correct (2)          ← 这一行不是新题号，是「3 个答对给 2 分」的评分行
 *     2 correct (1)
 *     1 or fewer correct (0)
 *     smooth line graph (1) [5]   ← 这个 [5] 是 1(e) 的官方小问总分
 *
 * v1/v2 的小问号识别把行首裸数字当**新题号**（`acceptPartChangeV2` 只要求「新题号 = 上一题 + 1」，
 * 于是 `1(e)` → `2 correct (1)` 里的 `2` 恰好满足「+1」⇒ 被认成新小问 `2`）
 * ⇒ 后面那行 `[5]` 被挂到假小问 `2` 上 ⇒ 真小问 `1(e)`「没读到 [N] 分值」，
 * 而**卷级 Σ 反而等于封面总分**（分值读到了，只是归属错）。
 *
 * ## 判据（新增候选，排在计划最后 ⇒ 零回归）
 *
 *   **行首裸数字片段只有在下一个词以 `(` 开头时才算新小问。**
 *
 *   · 官方真题头都是「数字 + 括号段」形态（`1 (d) Table of results`、`3 (a) …`）⇒ 不受影响；
 *   · 评分行（`2 correct (1)`）的下一个词是普通单词 ⇒ 不再被当成新题号。
 *
 * ⚠ v1 / v2 的行为**一个字都没改**（开关默认关）⇒ 只能作**新增候选**排最后。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { parseBracketInlineV2, checkBracketInlineV2 } from './ms-bracket-inline-v2.mjs';

/**
 * 解析「行内方括号分值」版式（v3 口径 = v2 + 裸数字小问号必须跟括号）。
 *
 * @param {Array} lines
 * @returns {{parts:Array, containers:Array, problems:string[], sum:number}}
 */
export function parseBracketInlineV3(lines) {
  return parseBracketInlineV2(lines, { bareNumberNeedsParen: true });
}

/**
 * 卷级对账（纯函数；门禁与候选构造共用同一份实现）。
 *
 * @param {{parts:Array, sum:number}} extracted
 * @param {number|null} declaredTotal
 */
export function checkBracketInlineV3(extracted, declaredTotal) {
  return checkBracketInlineV2(extracted, declaredTotal);
}

export default { parseBracketInlineV3, checkBracketInlineV3 };
