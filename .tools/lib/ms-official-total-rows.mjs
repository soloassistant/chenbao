#!/usr/bin/env node
/**
 * ms-official-total-rows.mjs —— **官方题级总分**（`[Total: N]`）对账（共享纯函数）。
 *
 * ## 为什么要有这个版式（2026-12-20 实测）
 *
 * 有一族 2015–2016 年的 CAIE ms（实测 9700/42、0610/62、0625/32 等）把
 * **每个大题的官方总分直接印成一行**：
 *
 *     1 (a) (i) light intensity ; [1]
 *     …
 *     [Total: 9]
 *     …
 *     [Total: 16]
 *
 * ⚠ 这类 ms 的**行内 `[N]` 是小问分值**，而 `[Total: N]` 是**大题级官方总分**；
 *   两者都被前面的解析器当成普通给分点累加 ⇒ Σ 翻倍 / 归属错
 *   （实测 0610/s15/ms23：行内 Σ=160 = 2×80；9700/s15/ms32：题级 Σ=40 ✔ 但小问归属全错）。
 *
 * ## 判据（与其它版式同一套：官方总分对账）
 *
 *   ① 抽取全部官方 `[Total: N]` 行（**题级总分**）；
 *   ② 若其中有一条 **== 封面官方总分** ⇒ 那是**卷级总分**（实测 0610/s15/ms23 末尾的 `[Total: 80]`），
 *      不是某一大题的分值 ⇒ 剔除；
 *   ③ 剩余条数 ≥ 2（至少两大题，否则凑不出可评分的单元集）；
 *   ④ **Σ(剩余题级总分) == 封面官方总分** ⇒ 才放行。
 *
 * ⚠ 官方只印到**题级总分**、没印逐点分值 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。
 * ⚠ 单元标签用**顺序号** `1`…`N`（`[Total: N]` 行本身不带题号；顺序即题面题序）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 官方题级总分：`[Total: 9]` / `[Total:9]` / `[ Total : 9 ]`。 */
export const TOTAL_ROW_RE = /\[\s*Total\s*[:：]?\s*(\d{1,3})\s*\]/gi;

/** 单题满分上限（与卷面总分同量级；用于排除明显不是分值的数字）。 */
const MAX_UNIT_MARK = 100;

/**
 * 抽取全部官方题级总分行（纯函数）。
 *
 * @param {Array<{text?:string}>} lines ms 的行序列
 * @returns {{rows:Array<{seq:number,totalMark:number,line:string}>, sum:number}}
 */
export function extractOfficialTotalRows(lines) {
  const rows = [];
  for (const l of Array.isArray(lines) ? lines : []) {
    const text = String((l && l.text) || '');
    if (!text) continue;
    TOTAL_ROW_RE.lastIndex = 0;
    let m;
    while ((m = TOTAL_ROW_RE.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0 && n <= MAX_UNIT_MARK) {
        rows.push({ seq: rows.length + 1, totalMark: n, line: text.trim().slice(0, 120) });
      }
    }
  }
  return { rows, sum: rows.reduce((a, r) => a + r.totalMark, 0) };
}

/**
 * 题级总分对账（纯函数；门禁与候选构造共用同一份实现）。
 *
 * @param {{rows:Array, sum:number}} extracted `extractOfficialTotalRows()` 的结果
 * @param {number|null} declaredTotal 封面声明的官方总分
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null,
 *            units:Array<{no:string,totalMark:number}>, droppedPaperTotals:number}}
 */
export function checkOfficialTotalRows(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const rows = (extracted && Array.isArray(extracted.rows)) ? extracted.rows : [];
  const problems = [];

  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
    return { ok: false, problems, sum: 0, declared: null, units: [], droppedPaperTotals: 0 };
  }

  /* ① 卷级总分（== 封面总分的那一条）不是某一大题的分值 ⇒ 剔除 */
  const kept = rows.filter((r) => r.totalMark !== declared);
  const droppedPaperTotals = rows.length - kept.length;

  /* ② 单元标签用顺序号（`[Total: N]` 行本身不带题号） */
  const units = kept.map((r, i) => ({ no: String(i + 1), totalMark: r.totalMark }));

  const sum = units.reduce((a, u) => a + u.totalMark, 0);

  if (!units.length) {
    problems.push('没读到任何官方题级总分（[Total: N]）');
  } else if (sum !== declared) {
    problems.push(`Σ(官方题级总分) ${sum} ≠ 封面总分 ${declared}`);
  }

  return {
    ok: problems.length === 0,
    problems,
    sum,
    declared,
    units,
    droppedPaperTotals
  };
}

export default { TOTAL_ROW_RE, extractOfficialTotalRows, checkOfficialTotalRows };
