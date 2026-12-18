#!/usr/bin/env node
/**
 * ms-header-plan.mjs —— **抽取候选计划**（共享纯函数；抽取器与门禁共用同一份实现）。
 *
 * ## 为什么要有它（2026-12-19 实测）
 *
 * 共享表头层（`ms-header.mjs`）落地时**直接替换**了三个解析器的旧表头判据，
 * 全量重抽实测 **gained 50 / regressed 19** —— 那 19 份原本可答题的卷变成不可答
 * （新判据给的**列边界**与旧的不同 ⇒ 切出的列不一样 ⇒ Σ 对不上封面总分）。
 *
 * ⇒ **判据改动不得替换旧判据，只能作为新增候选**：
 *   · 阶段 1 = **legacy**（旧判据，顺序与 2026-12-19 之前**逐字一致**）⇒ 零回归；
 *   · 阶段 2 = **shared**（共享表头层）—— 只在阶段 1 全不过时才有机会。
 *   最终仍由**官方总分对账**择优（`ms-extract-select.mjs`）⇒ 判据本身没有放松。
 *
 * ⚠ 计划顺序 = **候选优先级**（`selectExtraction()` 取第一个 `ok` 的）。
 *   所以「legacy 全部排在 shared 之前」这条性质必须**可机器核对**（门禁 A75），
 *   否则有人把 shared 提到前面 ⇒ 又会引入 19 份回归而没人发现。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 表头口径：`legacy` = 旧判据（首选）；`shared` = 共享表头层（新增候选）。 */
export const HEADER_MODES = ['legacy', 'shared'];

/** Marks 列左缘的两个候选余量（实测：收到 6 与放到 12 各对一半的卷）。 */
export const MARKS_LEFT_GAPS = [6, 12];

/**
 * 候选计划（纯函数）：**顺序即优先级**。
 *
 * ⚠ 阶段 1 的条目与 2026-12-19 之前的抽取顺序**逐条一致**
 *   （mark-points → answer-table → mcq-key → old-style → bracket-inline
 *     → line-marks(gap×dropShell) → line-marks(codesAsMarks)）
 *   ⇒ 当时能答题的卷现在还能答题（零回归）。
 *
 * @returns {Array<{parser:string, headerMode:string|null, variant:string,
 *                  gap?:number, dropShell?:boolean, codesAsMarks?:boolean}>}
 */
export function candidatePlan() {
  const plan = [];

  /* ── 阶段 1：legacy（与历史抽取逐字一致） ── */
  plan.push({ parser: 'mark-points', headerMode: 'legacy', variant: '' });
  plan.push({ parser: 'answer-table', headerMode: null, variant: '' });
  plan.push({ parser: 'mcq-key', headerMode: null, variant: '' });
  plan.push({ parser: 'old-style', headerMode: 'legacy', variant: '' });
  plan.push({ parser: 'bracket-inline', headerMode: null, variant: '' });
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      plan.push({
        parser: 'line-marks',
        headerMode: 'legacy',
        variant: `marksLeftGap=${gap}${dropShell ? ',dropShell' : ''}`,
        gap,
        dropShell,
        codesAsMarks: false
      });
    }
  }
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      plan.push({
        parser: 'line-marks',
        headerMode: 'legacy',
        variant: `marksLeftGap=${gap},codesAsMarks${dropShell ? ',dropShell' : ''}`,
        gap,
        dropShell,
        codesAsMarks: true
      });
    }
  }

  /* ── 阶段 2：shared（**新增**候选，排在 legacy 之后 ⇒ legacy 优先 ⇒ 零回归） ── */
  plan.push({ parser: 'mark-points', headerMode: 'shared', variant: 'shared-header' });
  plan.push({ parser: 'old-style', headerMode: 'shared', variant: 'shared-header' });
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      plan.push({
        parser: 'line-marks',
        headerMode: 'shared',
        variant: `shared-header,marksLeftGap=${gap}${dropShell ? ',dropShell' : ''}`,
        gap,
        dropShell,
        codesAsMarks: false
      });
    }
  }
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      plan.push({
        parser: 'line-marks',
        headerMode: 'shared',
        variant: `shared-header,marksLeftGap=${gap},codesAsMarks${dropShell ? ',dropShell' : ''}`,
        gap,
        dropShell,
        codesAsMarks: true
      });
    }
  }

  /* ── 阶段 3：official-totals（**新增**候选，排在 legacy / shared 之后 ⇒ 零回归） ──
   * ⚠ 2026-12-19 新增：官方 ms 的**大题级总分**印在 `Total: N` 行里，
   *   旧解析器没读它 ⇒ `Total:` 的数字被当给分点重复累加（实测 0610/w16/s31：Σ=160=2×80）
   *   ⇒ 整族判负。本候选专治这一族，且**只排在最后** ⇒ 旧判据仍优先。
   *
   * ⚠ **小问总分的两个载体各做一个候选**（实测 9700/s15/ms21）：
   *   · `column` = Marks 列裸数字（0610 族）；
   *   · `bracket` = 行内方括号 `[5]` / `[max 2]`（9700/9709 族）。
   *   ⇒ 二者**不混用**，由官方总分对账择优。 */
  for (const source of ['column', 'bracket']) {
    for (const headerMode of ['legacy', 'shared']) {
      plan.push({
        parser: 'official-totals',
        headerMode,
        variant: `official-totals,${source}${headerMode === 'shared' ? ',shared-header' : ''}`,
        partMarkSource: source
      });
    }
  }

  return plan;
}

/**
 * 计划里某个解析器的第一个候选在哪个位置（纯函数）。
 *
 * @param {Array} plan
 * @param {string} parser
 * @param {string} headerMode
 * @returns {number} 下标；找不到 ⇒ -1
 */
export function firstIndexOf(plan, parser, headerMode) {
  const list = Array.isArray(plan) ? plan : [];
  for (let i = 0; i < list.length; i += 1) {
    const s = list[i];
    if (s && s.parser === parser && s.headerMode === headerMode) return i;
  }
  return -1;
}

export default { HEADER_MODES, MARKS_LEFT_GAPS, candidatePlan, firstIndexOf };
