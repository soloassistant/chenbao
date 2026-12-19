/**
 * ms-extract-select.mjs —— **候选择优**（共享纯函数；抽取器与门禁共用同一份实现）。
 *
 * ⚠ 为什么要它（实测 2026-12-17）：
 *   一份 ms 可能同时**符合多种版式特征**，而每种版式都有「读得准」和「读不准」的样本：
 *     · `line-marks` 的 Marks 左缘收到 6 ⇒ 9701/22 m17 不会把答案里的数字当给分点，
 *       但 9709_s17 族**一个分值都读不到**（22 个小问全空 ⇒ 整卷判负）；
 *     · 左缘放到 12 ⇒ 反过来把 9709_s17 的两卷救回来。
 *     · `old-style`（2015–2017 版式）对**现代卷**会误接管（实测 0620/9700/9701/9702/
 *       9709 m20/w17 等 38 份），而它**失败即 return** ⇒ 本可由 line-marks 解出的卷被抢走。
 *
 *   ⇒ 一刀切的「命中第一个版式就 return」必然同时造成**假阴**（读不到）和**假阳**
 *     （抢占地毯）。正解不是再调参，而是**并列候选 + 官方总分对账择优**：
 *     所有候选都跑一遍，**取第一个通过对账的**；全不过 ⇒ 取**最接近**的并如实登记。
 *
 * ⚠ 对账判据本身**没有放松**：候选之间只差「怎么读」，判据（官方总分对账）始终是同一套。
 *
 * @typedef {Object} ExtractionCandidate
 * @property {string} mode      版式名（mark-points / answer-table / old-style / line-marks…）
 * @property {boolean} ok       是否通过对账
 * @property {number|null} sum  该版式读到的分值合计
 * @property {number|null} declared 封面声明的总分
 * @property {number} [parts]   读到的小问数
 * @property {number} [matchedParts] 对得上官方总分的小问数
 */

/**
 * 从候选里挑一份。
 *
 * 规则（顺序固定 ⇒ 同一输入永远同一输出）：
 *   ① **第一个 `ok` 的候选**胜出（候选数组的顺序即优先级）；
 *   ② 全都不 ok ⇒ 取**最接近**的：`|sum − declared|` 最小者优先；
 *      并列时**小问数多**者优先；再并列时**候选顺序靠前**者优先。
 *   ③ 空候选 ⇒ 返回 null。
 *
 * @param {ExtractionCandidate[]} candidates
 * @returns {ExtractionCandidate|null}
 */
export function selectExtraction(candidates) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((c) => c && typeof c === 'object');
  if (!list.length) return null;

  const okOne = list.find((c) => c.ok === true);
  if (okOne) return okOne;

  const gap = (c) => {
    /* ⚠ `Number(null)` 是 0（不是 NaN）⇒ 缺失的合计必须**先判空**，
     *   否则「读不到任何分值」会被当成「读到 0 分」⇒ 差值算成 |0 − 封面|，
     *   反而比真的读到的接近值更「近」⇒ 挑错候选。 */
    if (c.sum === null || c.sum === undefined || c.sum === '') return Number.POSITIVE_INFINITY;
    const sum = Number(c.sum);
    const declared = Number(c.declared);
    if (!Number.isFinite(sum) || !Number.isFinite(declared)) return Number.POSITIVE_INFINITY;
    return Math.abs(sum - declared);
  };
  let best = list[0];
  let bestGap = gap(best);
  for (let i = 1; i < list.length; i += 1) {
    const c = list[i];
    const g = gap(c);
    if (g < bestGap) {
      best = c;
      bestGap = g;
      continue;
    }
    if (g === bestGap) {
      /* 并列 ⇒ 小问数多者优先；再并列 ⇒ 保持先来者（顺序即优先级） */
      if (Number(c.parts || 0) > Number(best.parts || 0)) best = c;
    }
  }
  return best;
}

/**
 * 候选的「失败原因」归类（供台账如实写明）。
 * ⚠ 「读不到」与「对不上」必须分开（口径纪律：不存在 ≠ 没测出来）。
 *
 * @param {ExtractionCandidate} c
 * @returns {string}
 */
export function candidateReason(c) {
  if (!c) return 'no-candidate';
  if (c.ok === true) return '';
  if (c.reason) return c.reason;
  /* ⚠ `Number(null)` 是 0 ⇒ 缺失的合计要**先判空**（与 `gap()` 同一坑）。 */
  if (c.sum === null || c.sum === undefined || c.sum === '') return 'no-points-in-source';
  if (!Number.isFinite(Number(c.sum))) return 'no-points-in-source';
  return 'paper-total-mismatch';
}

export default { selectExtraction, candidateReason };
