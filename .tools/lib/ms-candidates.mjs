#!/usr/bin/env node
/**
 * ms-candidates.mjs —— **抽取候选构造**（共享纯函数；抽取器与门禁共用同一份实现）。
 *
 * ## 为什么抽出来（AGENTS.md 规则 18）
 *
 * 判定逻辑必须住在**共享纯函数**里，门禁才能**直接调用**它、用构造输入断言行为，
 * 变异也才能打在这个函数上（不许用「读源码正则」的方式守行为）。
 *
 * ⚠ 候选的**顺序**由 `ms-header-plan.mjs` 决定（legacy 旧判据在前、shared 共享表头层在后），
 *   这里只负责「按计划的一步造出一个候选」。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { extractMarkPoints, summarizeParts } from './ms-mark-points.mjs';
import { toPointsDetail } from './ms-points-detail.mjs';
import { parseMsAnswerTable } from './ms-answers.mjs';
import { extractLineMarkPoints, checkPaperTotal, checkQuestionTotals } from './ms-line-marks.mjs';
import { detectOldLayout, extractOldStyleMarkPoints, checkOldPaperTotal } from './ms-old-style.mjs';
import { detectMcqKeyLayout, extractMcqKeyAnswers, checkMcqKeyTotal } from './ms-mcq-key.mjs';
import { parseBracketInline } from './ms-bracket-inline.mjs';
import { extractOfficialTotals, checkOfficialTotals } from './ms-official-totals.mjs';
import { extractLevelBands, checkLevelBandTotals } from './ms-level-bands.mjs';
import { extractPartTitles, checkPartTitleTotals } from './ms-part-titles.mjs';
import { extractBandPerQuestion, checkBandPerQuestion } from './ms-band-per-question.mjs';
import { extractBandOld, checkBandOldTotal } from './ms-band-old.mjs';
import { extractOfficialTotalRows, checkOfficialTotalRows } from './ms-official-total-rows.mjs';
import { parseBracketInlineV2, checkBracketInlineV2 } from './ms-bracket-inline-v2.mjs';
import { parseBracketInlineV3, checkBracketInlineV3 } from './ms-bracket-inline-v3.mjs';
import { parseQpChoice, checkQpChoice } from './ms-qp-choice.mjs';
import { groupTotalsByMajor, checkQpChoiceMajor } from './ms-qp-choice-major.mjs';
import { candidatePlan } from './ms-header-plan.mjs';

/**
 * 判据 R（v3）的开关组；判据 P（v4）在它基础上再加**逗号分隔分值**。
 *
 * ⚠ 抽成常量是为了让 v4 **不重复同样的字面量** ——
 *   重复的同一行会让变异用例的锚点命中两次 ⇒ 变异器判 ERROR（判别力静默归零）。
 */
const OLD_STYLE_V3_OPTS = {
  questionInColumn: true,
  skipParenCodes: true,
  questionColumnSlack: 2,
  followThroughMarks: true,
  glueParenTokens: true
};

/**
 * 按计划里的一步造出一个候选（纯函数）。
 *
 * @param {{parser:string, headerMode:string|null, variant:string, gap?:number,
 *          dropShell?:boolean, codesAsMarks?:boolean}} step
 * @param {Array} lines ms 的行序列
 * @param {number|null} declared 封面声明的总分
 * @returns {{candidate:Object|null, problems:string[]}}
 */
export function buildCandidate(step, lines, declared, opts = {}) {
  /* ── 版式 A：Question | Answer | Marks | Guidance（给分码） ── */
  if (step.parser === 'mark-points') {
    const mp = extractMarkPoints(lines, { headerMode: step.headerMode });
    const problems = mp.problems.slice(0, 10);
    if (!mp.parts.length || !mp.parts.every((p) => p.totalMark !== null)) {
      return { candidate: null, problems };
    }
    const summary = summarizeParts(mp.parts);
    const withTotal = summary.filter((p) => p.totalMark !== null);
    /* 对得上 = 给分点合计 == 官方总分，**或** 多套可选解法每支各自等于官方总分
     * （EITHER / OR / OR1 / OR2 分支；直加会是官方分值的若干倍） */
    const matched = summary.filter((p) => p.match || p.alternatives).length;
    const alternatives = summary.filter((p) => p.alternatives).length;
    const sumTotals = withTotal.reduce((a, p) => a + Number(p.totalMark || 0), 0);
    const totalMatch = declared !== null && sumTotals === declared;
    const ok = totalMatch && matched === mp.parts.length;
    return {
      candidate: {
        mode: 'mark-points',
        ...(step.variant ? { variant: step.variant } : {}),
        ok,
        reason: ok ? '' : totalMatch ? 'part-total-mismatch' : 'paper-total-mismatch',
        detail: ok
          ? ''
          : `官方封面总分 ${declared ?? '未能核实'}；小问总分合计 ${sumTotals}；逐小问对得上 ${matched}/${mp.parts.length}`,
        declared,
        sum: sumTotals,
        parts: summary.length,
        matchedParts: matched,
        alternativeParts: alternatives,
        partTotals: summary.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.pointCount })),
        detailParts: toPointsDetail(mp.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 B：Question | Answer | Marks（客观题答案表） ── */
  if (step.parser === 'answer-table') {
    const at = parseMsAnswerTable(lines.map((l) => l.text || ''));
    if (!at.answers.length) return { candidate: null, problems: [] };
    const sumMarks = at.answers.reduce((a, x) => a + Number(x.marks || 0), 0);
    const totalMatch = declared !== null && sumMarks === declared;
    const ok = totalMatch;
    const problems = at.rejected
      .slice(0, 10)
      .map((r) => `${r.reason}：${String(r.line).slice(0, 60)}`);
    return {
      candidate: {
        mode: 'answer-table',
        ok,
        reason: ok ? '' : 'paper-total-mismatch',
        detail: ok ? '' : `官方封面总分 ${declared ?? '未能核实'}；答案表分值合计 ${sumMarks}`,
        declared,
        sum: sumMarks,
        parts: at.answers.length,
        matchedParts: ok ? at.answers.length : 0,
        answers: at.answers,
        problems
      },
      problems
    };
  }

  /* ── 版式 B2：客观题**答案键表**（`Question Number | Key`，每题 1 分） ──
   * ⚠ 2026-12-18 实测：0610/0620/0625/9700/9701/9702 的**客观题卷** ms 只有一张答案键表，
   *   **没有 Marks 列**（每题固定 1 分）⇒ 前三个版式都读不到任何给分点
   *   ⇒ 这族卷全部落在 `no-points-in-source`（实测 98 份已对账通过）。
   *   判据：题号连续覆盖 1..N 且 **N == 封面总分**（每题 1 分 ⇒ 官方对账）。
   *   判定走共享纯函数 `.tools/lib/ms-mcq-key.mjs`（AGENTS.md 规则 18）。 */
  if (step.parser === 'mcq-key') {
    const mcqLayout = detectMcqKeyLayout(lines);
    if (!mcqLayout) return { candidate: null, problems: [] };
    const mcqEx = extractMcqKeyAnswers(lines, mcqLayout);
    if (!mcqEx.parts.length) return { candidate: null, problems: [] };
    const mcqChk = checkMcqKeyTotal(mcqEx, declared);
    const mcqOk = mcqChk.ok;
    const problems = mcqChk.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'mcq-key',
        ok: mcqOk,
        reason: mcqOk ? '' : 'paper-total-mismatch',
        detail: mcqOk
          ? ''
          : `答案键表题数 ${mcqEx.count} ≠ 封面总分 ${declared ?? '未能核实'}（每题 1 分）`,
        declared,
        sum: mcqEx.count,
        parts: mcqEx.parts.length,
        matchedParts: mcqEx.parts.length,
        partTotals: mcqEx.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(mcqEx.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 D：老版式（2015–2017：可能**没有列头**、列头变体、方括号或给分码记法） ──
   * ⚠ 带 **Guidance** 列的一律不归它管（那是现代四列表，归 mark-points / line-marks）。
   * ⚠⚠ **失败不许独占**（实测 2026-12-17）：老版式判据对**现代卷**会误接管
   *   （实测 0620/9700/9701/9702/9709 m20/w17 等 38 份）⇒ 这里**只登记候选**，
   *   由 `selectExtraction()` 统一择优。 */
  if (step.parser === 'old-style') {
    const oldLayout = detectOldLayout(lines, { headerMode: step.headerMode });
    if (oldLayout.kind === 'unknown' || oldLayout.hasGuidance) return { candidate: null, problems: [] };
    const oldEx = extractOldStyleMarkPoints(lines, oldLayout);
    if (!oldEx.parts.length) return { candidate: null, problems: [] };
    const oldChk = checkOldPaperTotal(oldEx, declared);
    const oldNoPoints = oldEx.parts.filter((p) => !p.points.length).length;
    const oldOk = oldChk.ok && oldNoPoints === 0;
    const problems = oldEx.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'old-style',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: oldOk,
        reason: oldOk ? '' : oldChk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: oldOk
          ? ''
          : `${oldChk.problems.join('；')}${oldNoPoints ? `；${oldNoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: oldChk.sum,
        parts: oldEx.parts.length,
        matchedParts: oldEx.parts.length - oldNoPoints,
        notation: oldEx.notation,
        layoutKind: oldLayout.kind,
        partTotals: oldEx.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(oldEx.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 D2：**老版式 · 官方记法 v2**（判据 S，2026-12-20）──
   *   ① **题号列 x 约束**：小问号片段必须落在题号列（`w.x1 <= layout.questionRight`）
   *      ⇒ 答案续行行首的裸数字（`90 − 40`、`32 / 2n = 1`、`1 / R = 1 / R`）不再被当成新题号；
   *   ② **圆括号给分码不计分**：`(C1)` / `(A1)` / `(B1)` / `(M1)` 是**备选解法**（`OR` / `Method 2`）
   *      的给分码 ⇒ 不单独累加（两套解法直加 ⇒ Σ 虚高，实测 9702_m24_ms_42 8(b)(iv)：102 vs 100）；
   *   ③ 对账口径不变：Σ == 封面总分 **且** 每个小问都读到给分点 ⇒ 才放行。
   * ⚠ 旧判据（`old-style`）**一个字都没改**（开关默认关）⇒ 只能作**新增候选**排最后。 */
  if (step.parser === 'old-style-v2') {
    const v2Layout = detectOldLayout(lines, { headerMode: step.headerMode });
    if (v2Layout.kind === 'unknown' || v2Layout.hasGuidance) return { candidate: null, problems: [] };
    const v2Ex = extractOldStyleMarkPoints(lines, v2Layout, { questionInColumn: true, skipParenCodes: true });
    if (!v2Ex.parts.length) return { candidate: null, problems: [] };
    const v2Chk = checkOldPaperTotal(v2Ex, declared);
    const v2NoPoints = v2Ex.parts.filter((p) => !p.points.length).length;
    const v2Ok = v2Chk.ok && v2NoPoints === 0;
    const v2Problems = v2Ex.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'old-style-v2',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: v2Ok,
        reason: v2Ok ? '' : v2Chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: v2Ok
          ? ''
          : `${v2Chk.problems.join('；')}${v2NoPoints ? `；${v2NoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: v2Chk.sum,
        parts: v2Ex.parts.length,
        matchedParts: v2Ex.parts.length - v2NoPoints,
        notation: v2Ex.notation,
        layoutKind: v2Layout.kind,
        partTotals: v2Ex.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(v2Ex.parts),
        problems: v2Problems
      },
      problems: v2Problems
    };
  }

  /* ── 版式 D3：**老版式 · 官方记法 v3**（判据 R，2026-12-20）──
   *   在 v2（判据 S：题号列约束 + 圆括号给分码不计分）之上再做三处放宽（实测 0580 Δ+1 族 61 份）：
   *   ① **题号列右缘容差 +2**：`(i)`@x1=106 vs 列右缘 104.6 ⇒ `(b)(i)` 的 `(i)` 被丢掉、子问号并进上一个；
   *   ② **`1FT` / `1F` 型给分码**：follow-through 的裸数字分值 ⇒ 旧 `BARE` 认不出 ⇒ 少 1 分；
   *   ③ **`(b` + `)` 拼回 `(b)`**：PDF 词切开的括号片段 ⇒ 小问号丢掉、分值并进上一个小问。
   *   对账口径不变：Σ == 封面总分 **且** 每个小问都读到给分点。 */
  if (step.parser === 'old-style-v3') {
    const v3Layout = detectOldLayout(lines, { headerMode: step.headerMode });
    if (v3Layout.kind === 'unknown' || v3Layout.hasGuidance) return { candidate: null, problems: [] };
    const v3Ex = extractOldStyleMarkPoints(lines, v3Layout, OLD_STYLE_V3_OPTS);
    if (!v3Ex.parts.length) return { candidate: null, problems: [] };
    const v3Chk = checkOldPaperTotal(v3Ex, declared);
    const v3NoPoints = v3Ex.parts.filter((p) => !p.points.length).length;
    const v3Ok = v3Chk.ok && v3NoPoints === 0;
    const v3Problems = v3Ex.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'old-style-v3',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: v3Ok,
        reason: v3Ok ? '' : v3Chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: v3Ok
          ? ''
          : `${v3Chk.problems.join('；')}${v3NoPoints ? `；${v3NoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: v3Chk.sum,
        parts: v3Ex.parts.length,
        matchedParts: v3Ex.parts.length - v3NoPoints,
        notation: v3Ex.notation,
        layoutKind: v3Layout.kind,
        partTotals: v3Ex.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(v3Ex.parts),
        problems: v3Problems
      },
      problems: v3Problems
    };
  }

  /* ── 版式 E：**行内方括号分值**（2015 年前后的 CAIE 旧卷）──
   * 形态（实测 0610_s15_ms_22、9702_s16_ms_22）：
   *   表头 `Question Answers Marks Guidance for examiners`；分值不在单列里，而是写在行尾的 `[1]`；
   *   小问总分 = 该小问所有 `[N]` 之和；另有 `[Total: N]` 大题行。
   * ⚠ 旧卷到处是以数字开头的普通句（`1 mark if YES / NO column correct`）⇒
   *   小问号必须**顺序推进**才认（共享纯函数 `acceptPartChange`，见 ms-bracket-inline.mjs）。 */
  if (step.parser === 'bracket-inline') {
    const brEx = parseBracketInline(lines);
    if (!brEx.parts.length) return { candidate: null, problems: [] };
    const brNoPoints = brEx.parts.filter((p) => !p.points.length).length;
    const brSumOk = declared !== null && brEx.sum === declared;
    const brOk = brSumOk && brNoPoints === 0;
    const problems = brEx.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'bracket-inline',
        ok: brOk,
        reason: brOk ? '' : brSumOk ? 'part-without-marks' : 'paper-total-mismatch',
        detail: brOk
          ? ''
          : `${brSumOk ? '' : `官方封面总分 ${declared ?? '未能核实'}；方括号分值合计 ${brEx.sum}`}${
              brNoPoints ? `${brSumOk ? '' : '；'}${brNoPoints} 个小问没读到 [N] 分值` : ''
            }`,
        declared,
        sum: brEx.sum,
        parts: brEx.parts.length,
        matchedParts: brEx.parts.length - brNoPoints,
        partTotals: brEx.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(brEx.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 F：**官方总分三层对账**（2026-12-19 新增）──
   * ⚠ 这是**新增候选**，排在 legacy / shared 之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   · 官方 ms 的**大题级总分**印在 `Total: N` 行里，而现在三个解析器都**没读它**
   *     ⇒ `Total:` 标签与数字落在 Marks 列内时，被当成**普通给分点重复累加**
   *     （实测 0610/w16/s31：46 个小问全部读到分值，却因多算 80 分而判负）。
   *   · `Total:` 的数字也可能落在 Marks 列**右侧越界**（实测 9709/m17/s12：越界 2.3pt）
   *     ⇒ 判据只能依赖「`Total:` 标签后紧邻的数字」，不能依赖 x 坐标。
   *
   * ## 两种可答形态
   *   · `points`（逐点可答）：小问级分值齐全 ⇒ 每小问逐点给分；
   *   · `question`（整题可答）：只有大题级官方总分 ⇒ 整题给分
   *     （客户端 `pointKind: 'single'` 形态：官方没逐点给分就整题一个给分点）。
   */
  if (step.parser === 'official-totals') {
    const ot = extractOfficialTotals(lines, {
      headerMode: step.headerMode,
      partMarkSource: step.partMarkSource
    });
    if (!ot.parts.length) return { candidate: null, problems: [] };
    const chk = checkOfficialTotals(ot, declared);
    const problems = chk.problems.slice(0, 10);
    /* 形态 `points` ⇒ 每小问有给分点；形态 `question` ⇒ 以**大题**为自评单元 */
    const units =
      chk.level === 'points'
        ? ot.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points }))
        : [...ot.qTotalMap.entries()].map(([q, total]) => ({ no: q, totalMark: total, points: [] }));
    return {
      candidate: {
        mode: 'official-totals',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok
          ? ''
          : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: chk.level === 'points' ? units.length : 0,
        unitLevel: chk.level,
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        ...(chk.level === 'points' ? { detailParts: toPointsDetail(ot.parts) } : {}),
        problems
      },
      problems
    };
  }

  /* ── 版式 G：**等级档形态**（Level descriptors）（2026-12-19 新增）──
   * ⚠ 这是**新增候选**，排在 legacy / shared / official-totals 之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   官方 ms 对**写作 / 阅读 / 长篇分析**这类卷**不印逐点分值**，只印**等级档**：
   *     `Marking criteria for Section A Question 1(a)` + `Level | Marks | Description`
   *   ⇒ 前面所有解析器都读不到任何分值 ⇒ 这一族卷全部落在缺口里（实测 9093/22、0500/22 共 74 份）。
   *
   * ## 形态
   *   · **单元** = 一个 `Marking criteria for …` 块；单元满分 = 块内各档表满分之和；
   *   · **档表满分** = 表内所有档位行分值**上界**的最大值；
   *   · **对账** = Σ(各单元满分) == 封面声明的总分。
   *
   * ⚠ 官方只印到**档位**、没印逐点分值 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。 */
  if (step.parser === 'level-bands') {
    const lb = extractLevelBands(lines);
    if (!lb.blocks.length) return { candidate: null, problems: lb.problems.slice(0, 10) };
    const chk = checkLevelBandTotals(lb, declared);
    const problems = chk.problems.slice(0, 10);
    const units = lb.blocks.map((b, i) => ({
      no: b.label || `档${i + 1}`,
      totalMark: b.max,
      points: []
    }));
    return {
      candidate: {
        mode: 'level-bands',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 G2：**老写作卷的 Band 档表**（2026-12-20 新增，判据 Q）──
   *   `Band 1 9–10 …` 的档级形态，但**没有** `Marking criteria for` 块标题 / `Level | Marks` 表头
   *   ⇒ 判据 X 读不到（Δ+50 桶 24 份：9093 ×21、8693 ×3）。
   *   判据：① 行首 `Band` 行的区间上界（无区间 ⇒ 下一行行首区间行）；
   *         ② 块 = 标题之后、下一个标题之前的 Band 行；块满分 = 块内区间上界最大值；
   *         ③ Σ(各块满分) == 封面官方总分 且 每块都有标题、有 Band 行 ⇒ 才放行。
   *   自评单元 = 一个块（整块给分，`pointKind: 'single'`）；标签用标题（`1(a)` / `(b)` / `2` / `Section A`），重名加 `-2` 后缀。 */
  if (step.parser === 'band-old') {
    const bo = extractBandOld(lines);
    if (!bo.blocks.length) return { candidate: null, problems: bo.problems.slice(0, 10) };
    const chk = checkBandOldTotal(bo, declared);
    const problems = chk.problems.slice(0, 10);
    const units = bo.blocks.map((b, i) => ({
      no: b.label || `档${i + 1}`,
      totalMark: b.max,
      points: []
    }));
    return {
      candidate: {
        mode: 'band-old',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 H：**Part 明写满分**形态（2026-12-19 新增，判据 Y）──
   * ⚠ 这是**新增候选**，排在 legacy / shared / official-totals / level-bands 之后
   *   ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   官方 ms 既没有 `Question/Answer/Marks` 表头，也没有逐点分值，而是把
   *   **每个 Part 的满分直接印在标题里**：
   *     `Part (a) – Commentary (maximum 15 marks)` / `Part (b) – Directed Writing (maximum 10 marks)`
   *   ⇒ 前面所有解析器都读不到任何分值 ⇒ 整族落在缺口里（实测 8693/11–13、9093/11–13）。
   *
   * ## 判据（共享纯函数 `ms-part-titles.mjs`）
   *   · 每题满分 P = Σ(各 Part 满分)；
   *   · 题数 N = ms **明写**的题数，或由**官方每题分值**反推（`Each answer is marked out of a total of 25`）；
   *   · **对账**：P × N == 封面官方总分 ⇒ 才放行。
   *
   * ⚠ 这族 ms 里**没有任何题号** ⇒ 单元标签用**顺序号** `1`…`N`（顺序即对应题面题序）。
   * ⚠ 官方只印到 Part 级 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。 */
  if (step.parser === 'part-titles') {
    const pt = extractPartTitles(lines);
    if (!pt.parts.length) return { candidate: null, problems: pt.problems.slice(0, 10) };
    const chk = checkPartTitleTotals(pt, declared);
    const problems = chk.problems.slice(0, 10);
    const units = [];
    for (let i = 0; i < (chk.count || 0); i += 1) {
      units.push({ no: String(i + 1), totalMark: pt.perQuestion, points: [] });
    }
    return {
      candidate: {
        mode: 'part-titles',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 I：**Band 档表 + 官方每题满分明写**（2026-12-19 新增，判据 Z）──
   * ⚠ 这是**新增候选**，排在 legacy / shared / official-totals / level-bands / part-titles 之后
   *   ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   有一族写作卷的官方 ms **没有 Question/Answer/Marks 表头，也没有逐点分值**，
   *   只有**档位表**（`Band 1 22–25` …）与一句**官方满分句**：
   *     `Each piece of writing is marked out of 25 marks`（这句**会跨行断开**）
   *   ⇒ 判据 X（要 `Marking criteria for …` 块标题）与判据 Y（要 `Part (a) – … (maximum N marks)`）
   *     都不认 ⇒ 仍落在缺口里（实测 8693/21–23、9093/22 共 61 份）。
   *
   * ## 判据（共享纯函数 `ms-band-per-question.mjs`）
   *   · 每题满分 P = 官方句 `Each … is marked out of N marks` 的 N（跨行拼接后匹配）；
   *   · 档表上界必须 == P（官方自洽）；
   *   · 题数 N = ms 明写（`Candidates answer two questions`），或由 P 反推（封面 ÷ P）；
   *   · **对账**：P × N == 封面官方总分 ⇒ 才放行。
   *
   * ⚠ 单元标签用**顺序号** `1`…`N`（这族 ms 也没有题号）；
   *   官方只印到档位 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）。 */
  if (step.parser === 'band-per-question') {
    const bz = extractBandPerQuestion(lines);
    const chk = checkBandPerQuestion(bz, declared);
    const problems = chk.problems.slice(0, 10);
    if (!(chk.count > 0)) {
      return { candidate: null, problems };
    }
    const units = [];
    for (let i = 0; i < chk.count; i += 1) {
      units.push({ no: String(i + 1), totalMark: bz.perQuestion, points: [] });
    }
    return {
      candidate: {
        mode: 'band-per-question',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 J：**官方题级总分**（`[Total: N]`）（2026-12-20 新增，判据 W）──
   * ⚠ 这是**新增候选**，排在 legacy / shared / official-totals / level-bands /
   *   part-titles / band-per-question 之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   有一族 2015–2016 年的 CAIE ms 把**每个大题的官方总分直接印成一行**：
   *     `1 (a) (i) light intensity ; [1]` … `[Total: 9]` … `[Total: 16]`
   *   ⇒ 行内 `[N]` 是**小问分值**、`[Total: N]` 是**大题级官方总分**，两者被前面的解析器
   *     当成同一种给分点累加 ⇒ Σ 翻倍 / 归属错 ⇒ 整族判负
   *     （实测 0610/s15/ms23：行内 Σ=160 = 2×80；9700/s15/ms32：题级 Σ=40 ✔ 但小问归属全错）。
   *
   * ## 判据（共享纯函数 `ms-official-total-rows.mjs`）
   *   · 官方题级总分 = `[Total: N]` 行的 N；
   *   · 等于**封面总分**的那一条是**卷级总分** ⇒ 剔除；
   *   · 剩余条数 ≥ 2，且 **Σ(题级总分) == 封面官方总分** ⇒ 才放行。
   *
   * ⚠ 官方只印到题级 ⇒ 自评形态是**整题给分**（`pointKind: 'single'`）；
   * ⚠ 单元标签用**顺序号** `1`…`N`（`[Total: N]` 行本身不带题号）。 */
  if (step.parser === 'official-total-rows') {
    const tr = extractOfficialTotalRows(lines);
    if (!tr.rows.length) return { candidate: null, problems: [] };
    const chk = checkOfficialTotalRows(tr, declared);
    const problems = chk.problems.slice(0, 10);
    const units = chk.units.map((u) => ({ no: u.no, totalMark: u.totalMark, points: [] }));
    return {
      candidate: {
        mode: 'official-total-rows',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 K：**行内方括号分值（v2 修正版）**（2026-12-20 新增，判据 V）──
   * ⚠ 这是**新增候选**，排在所有旧代之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   bracket-inline 族（2015–2016 旧卷）大量「小问没读到分值」，但**分值其实读到了**
   *   （卷级 Σ 已等于封面总分）⇒ 是**归属错**。三处根因：
   *     ① **字母段没有重置罗马段** ⇒ `(b)` 跟在 `1(a)(iii)` 之后被拼成 `1(b)(iii)`；
   *     ② **多字母括号组是噪声**（官方笔误 `(so)`）⇒ 造出假小问并吃掉分值；
   *     ③ **题头行自己不带分值** ⇒ 它是**分组标题**（容器），不是独立给分单元；
   *     ④ **`[Total: N]` 是题级总分**，不是小问分值 ⇒ 累加会让 Σ 翻倍。
   *
   * ## 判据（共享纯函数 `ms-bracket-inline-v2.mjs`）
   *   · 小问号按 v2 规则合并（字母重置罗马段 / 多字母噪声忽略）；
   *   · 容器小问（自身无分值且是别的小问号的前缀）不算独立单元；
   *   · Σ(各小问分值) == 封面官方总分，且**每个小问都读到了分值**。
   *
   * ⚠ 官方只印到小问级分值、没有给分点编号 ⇒ 逐行一个分值（`code` 为空）。 */
  if (step.parser === 'bracket-inline-v2') {
    const bv = parseBracketInlineV2(lines);
    if (!bv.parts.length) return { candidate: null, problems: bv.problems.slice(0, 10) };
    const chk = checkBracketInlineV2(bv, declared);
    const problems = chk.problems.slice(0, 10);
    const units = bv.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points }));
    return {
      candidate: {
        mode: 'bracket-inline-v2',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: units.length,
        unitLevel: 'points',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(bv.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 L：**官方 qp 交叉核对：选答组（二选一）**（2026-12-20 新增，判据 U）──
   * ⚠ 这是**新增候选**，排在所有旧代之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测）
   *   9700/41–43 有一族官方 ms 印的**题级总分之和 = 115**，封面 = **100** ⇒ 判据 W 判负。
   *   但官方题面 qp 写明「Section A — Answer all questions」+「Section B — Answer one question」
   *   ⇒ 最后两题**二选一**（各 15 分）⇒ 85 + 15 = 100 ✔。
   *
   * ## 判据（共享纯函数 `ms-qp-choice.mjs`）
   *   · qp 里最后一条「Answer one question」之后的题号 = 选答组（≥ 2 题）；
   *   · 选答组题号都在 ms 的题级总分行范围内，且**组内分值相等**；
   *   · Σ(必答) + Σ(每个选答组只算一个) == 封面官方总分；
   *   · 自评单元：必答题各自成单元；**一个选答组 = 一个单元**（`no` 用 `9/10`）。
   *
   * ⚠ qp 行序列由调用方传入（`opts.qpLines`）；抽不到 ⇒ 本候选不产生（不猜）。
   * ⚠ 官方只印到题级 ⇒ 整题给分（`pointKind: 'single'`）。 */
  if (step.parser === 'qp-choice') {
    const qpLines = opts && Array.isArray(opts.qpLines) ? opts.qpLines : null;
    if (!qpLines || !qpLines.length) return { candidate: null, problems: ['qp 版式不可得'] };
    const tr = extractOfficialTotalRows(lines);
    if (!tr.rows.length) return { candidate: null, problems: [] };
    const base = checkOfficialTotalRows(tr, declared);
    const choice = parseQpChoice(qpLines);
    const chk = checkQpChoice(base.units, declared, choice);
    const problems = chk.problems.slice(0, 10);
    const qpUnits = chk.units.map((u) => ({ no: u.no, totalMark: u.totalMark, points: [] }));
    return {
      candidate: {
        mode: 'qp-choice',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: qpUnits.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: qpUnits.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: qpUnits.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 M：**官方 qp 交叉核对（按大题号归并的选答组二选一）**（2026-12-20 新增，判据 T）──
   * ⚠ 这是**新增候选**，排在所有旧代之后 ⇒ 旧判据仍优先 ⇒ 零回归。
   *
   * ## 它解决什么（实测 2026-12-20）
   *   9700/4x 有一族官方 ms 是**三列**（`Question | Answer | Marks`）、**没有 `[Total: N]` 行**，
   *   而 **Marks 列的裸数字 = 该小问的官方总分**（实测 `1(a)(i) … 1`、`1(b) … 6`）。
   *   ⇒ 判据 U（依赖 `[Total: N]` 行）读到 **0 行** ⇒ 对这族**完全无效**。
   *   这族 Σ 恒为 **115**、封面 **100** ⇒ 差 15 分；根因（实测 qp 原文）：
   *     `Section A — Answer all questions.` / `Section B — Answer one question.` / `9 (a) …` / `10 (a) …`
   *   ⇒ Section B 的 9 与 10 **二选一**（各 15 分）⇒ 85 + 15 = 100 ✔。
   *
   * ## 判据（共享纯函数 `ms-qp-choice-major.mjs`）
   *   · ms 侧：Marks 列裸数字 → 小问级官方总分 → **按大题号归并** ⇒ 大题级官方总分；
   *   · qp 侧：与判据 U **共用** `parseQpChoice()`（最后一条「Answer one question」之后的题号）；
   *   · 选答组按**大题号**匹配（判据 U 按题级总分的**顺序号**匹配）；
   *   · 组内各题分值相等；组内大题号必须在 ms 的大题号集合里；
   *   · Σ(必答大题) + Σ(每个选答组只算一个) == 封面官方总分。
   *   · 自评单元：必答题各自成单元；**一个选答组 = 一个单元**（`no` 用 `9/10`）。
   *
   * ⚠ qp 行序列由调用方传入（`opts.qpLines`）；抽不到 ⇒ 本候选不产生（不猜）。
   * ⚠ 官方只印到题级 ⇒ 整题给分（`pointKind: 'single'`）。 */
  if (step.parser === 'qp-choice-major') {
    const qpLines = opts && Array.isArray(opts.qpLines) ? opts.qpLines : null;
    if (!qpLines || !qpLines.length) return { candidate: null, problems: ['qp 版式不可得'] };
    const headerMode = step.headerMode === 'shared' ? 'shared' : 'legacy';
    const ot = extractOfficialTotals(lines, { headerMode, partMarkSource: 'column' });
    if (!ot.parts.length) return { candidate: null, problems: [] };
    const byMajor = groupTotalsByMajor(ot.parts);
    if (!byMajor.size) return { candidate: null, problems: [] };
    const choice = parseQpChoice(qpLines);
    const chk = checkQpChoiceMajor(byMajor, declared, choice);
    const problems = chk.problems.slice(0, 10);
    const majorUnits = chk.units.map((u) => ({ no: u.no, totalMark: u.totalMark, points: [] }));
    return {
      candidate: {
        mode: 'qp-choice-major',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: majorUnits.length,
        matchedParts: 0,
        unitLevel: 'question',
        partTotals: majorUnits.map((p) => ({ no: p.no, totalMark: p.totalMark, points: 0 })),
        detailParts: majorUnits.map((p) => ({ no: p.no, totalMark: p.totalMark, points: [] })),
        problems
      },
      problems
    };
  }

  /* ── 版式 N：**老版式 · 官方记法 v4**（2026-12-20 新增，判据 P）──
   *   在判据 R 的 v3 之上再加一处：**Marks 列里的逗号分隔分值**。
   *   官方 ms 一行印多个给分点时写成 `1, 1, 1` ⇒ PDF 切词成 `1,` `1,` `1`
   *   ⇒ 旧的裸数字正则认不出 `1,` ⇒ 该行**每个逗号少记 1 分**
   *   ⇒ 与封面总分对不上 ⇒ 整卷判负（实测 0580 族 Δ−1 / Δ−3）。
   * ⚠ 旧判据 `old-style` / `old-style-v2` / `old-style-v3` 的开关默认关 ⇒ 逐字不动；
   * ⚠ 本候选排在计划最后 ⇒ 旧判据仍优先 ⇒ 零回归。 */
  if (step.parser === 'old-style-v4') {
    const v4Layout = detectOldLayout(lines, { headerMode: step.headerMode });
    if (v4Layout.kind === 'unknown' || v4Layout.hasGuidance) return { candidate: null, problems: [] };
    const v4Ex = extractOldStyleMarkPoints(lines, v4Layout, {
      ...OLD_STYLE_V3_OPTS,
      splitCommaMarks: true // 判据 P：**逗号分隔分值**
    });
    if (!v4Ex.parts.length) return { candidate: null, problems: [] };
    const v4Chk = checkOldPaperTotal(v4Ex, declared);
    const v4NoPoints = v4Ex.parts.filter((p) => !p.points.length).length;
    const v4Ok = v4Chk.ok && v4NoPoints === 0;
    const v4Problems = v4Ex.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'old-style-v4',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: v4Ok,
        reason: v4Ok ? '' : v4Chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: v4Ok
          ? ''
          : `${v4Chk.problems.join('；')}${v4NoPoints ? `；${v4NoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: v4Chk.sum,
        parts: v4Ex.parts.length,
        matchedParts: v4Ex.parts.length - v4NoPoints,
        notation: v4Ex.notation,
        layoutKind: v4Layout.kind,
        partTotals: v4Ex.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(v4Ex.parts),
        problems: v4Problems
      },
      problems: v4Problems
    };
  }

  /* ── 版式 P2：**老版式 · 官方记法 v5（分层给分码）**（2026-12-20 新增，判据 M）──
   *   官方 ms 对一个**多分小问**写成「答案码 + 部分分备选」：
   *     `(b) 81 m  A3` / `½ × 20 × 15  C2` / `area under graph  C1`
   *   旧判据三行直加 ⇒ 3+2+1=6 分 ⇒ Σ 冲高（实测 0625_s23_ms_41 Σ=98 ≠ 80）。
   *   判据：小问里只要有一个 mark ≥ 2 的给分点 ⇒ 只留**非 C 码**（C 是部分分备选）；
   *   没有多分码的小问逐字不动；过滤后为空 ⇒ 保留原样（不猜）。
   * ⚠ 开关 `tieredCodes` 默认关 ⇒ 旧判据（old-style … old-style-v4）逐字不动；
   * ⚠ 本候选排在计划最后 ⇒ 旧判据仍优先 ⇒ 零回归。 */
  if (step.parser === 'old-style-v5') {
    const v5Layout = detectOldLayout(lines, { headerMode: step.headerMode });
    if (v5Layout.kind === 'unknown' || v5Layout.hasGuidance) return { candidate: null, problems: [] };
    const v5Ex = extractOldStyleMarkPoints(lines, v5Layout, {
      ...OLD_STYLE_V3_OPTS,
      splitCommaMarks: true,
      tieredCodes: true
    });
    if (!v5Ex.parts.length) return { candidate: null, problems: [] };
    const v5Chk = checkOldPaperTotal(v5Ex, declared);
    const v5NoPoints = v5Ex.parts.filter((p) => !p.points.length).length;
    const v5Ok = v5Chk.ok && v5NoPoints === 0;
    const v5Problems = v5Ex.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'old-style-v5',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: v5Ok,
        reason: v5Ok ? '' : v5Chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: v5Ok
          ? ''
          : `${v5Chk.problems.join('；')}${v5NoPoints ? `；${v5NoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: v5Chk.sum,
        parts: v5Ex.parts.length,
        matchedParts: v5Ex.parts.length - v5NoPoints,
        notation: v5Ex.notation,
        layoutKind: v5Layout.kind,
        partTotals: v5Ex.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(v5Ex.parts),
        problems: v5Problems
      },
      problems: v5Problems
    };
  }

  /* ── 版式 O：**行内方括号分值（v3 归属修正）**（2026-12-20 新增，判据 O）──
   *   官方答案行常以**裸数字**开头（`2 correct (1)` / `1 or fewer correct (0)`），
   *   被当成新题号 ⇒ 抢走后面 `[N]` 的归属 ⇒ 真小问「没读到 [N] 分值」，
   *   而卷级 Σ 反而等于封面总分（实测 0620_m15_ms_52：1(e) 的 [5] 被挂到假小问 `2` 上）。
   *   判据：**行首裸数字片段只有在下一个词以 `(` 开头时才算新小问**。
   * ⚠ v1 / v2 的行为一个字都没改（开关默认关）⇒ 本候选排在计划最后 ⇒ 零回归。 */
  if (step.parser === 'bracket-inline-v3') {
    const bo = parseBracketInlineV3(lines);
    if (!bo.parts.length) return { candidate: null, problems: bo.problems.slice(0, 10) };
    const chk = checkBracketInlineV3(bo, declared);
    const problems = chk.problems.slice(0, 10);
    const units = bo.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points }));
    return {
      candidate: {
        mode: 'bracket-inline-v3',
        ...(step.variant ? { variant: step.variant } : {}),
        ok: chk.ok,
        reason: chk.ok ? '' : 'paper-total-mismatch',
        detail: chk.ok ? '' : chk.problems.join('；'),
        declared,
        sum: chk.sum,
        parts: units.length,
        matchedParts: units.length,
        unitLevel: 'points',
        partTotals: units.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(bo.parts),
        problems
      },
      problems
    };
  }

  /* ── 版式 C：Marks 列是**每行分值**（结构题卷，如 0610/0620 Paper 3） ──
   * ⚠ Marks 左缘**两个边界都试**（实测 2026-12-17）：
   *   收到 6  ⇒ 9701/22 m17 不会把答案里的数字当给分点（否则多算 7 分）；
   *   放到 12 ⇒ 9709_s17 族的分值才读得到（收到 6 时 22 个小问全空 ⇒ 整卷判负）。
   *   一刀切必然一边翻车 ⇒ 两个候选都跑，靠**官方总分对账**挑对的那个。
   * ⚠ 另加**丢弃空壳小问**的变体（实测 9702/33 m26：水印行碎片被当成题号
   *   ⇒ 切出空壳小问 ⇒ 整卷判负）⇒ 也是候选，靠对账择优。
   * ⚠ 另加**给分码也当分值**变体（0580 现代卷 Marks 列混用裸数字 + 给分码）。 */
  if (step.parser === 'line-marks') {
    const lm = extractLineMarkPoints(lines, {
      marksLeftGap: step.gap,
      dropShellParts: step.dropShell,
      codesAsMarks: step.codesAsMarks,
      headerMode: step.headerMode,
      excludeMarkWord: step.excludeMarkWord,
      noisePublishedExact: step.noisePublishedExact
    });
    if (!lm.parts.length) return { candidate: null, problems: lm.problems.slice(0, 10) };
    /**
     * 实操卷（9701/9702 的 Paper 22/33 等）：ms 里**每个大题有一行 `Total: N`**
     * ⇒ 判据改成「大题级对账」（Σ各大题官方总分 == 封面总分，且每个大题给分点合计 == 官方总分）。
     * ⚠ 不做这一步 ⇒ `Total: N` 会被当成给分点 ⇒ 各小问之和**正好翻倍**（实测 80 ≠ 40）
     *   ⇒ 这一族卷全部被判不可答题。
     */
    const hasQuestionTotals = Array.isArray(lm.questionTotals) && lm.questionTotals.length > 0;
    const chk = hasQuestionTotals
      ? checkQuestionTotals(lm.parts, lm.questionTotals, declared)
      : checkPaperTotal(lm.parts, declared);
    const noPoints = lm.parts.filter((p) => !p.points.length).length;
    const ok = chk.ok && noPoints === 0;
    const problems = lm.problems.slice(0, 10);
    return {
      candidate: {
        mode: 'line-marks',
        variant: step.variant,
        ok,
        reason: ok ? '' : chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: ok
          ? ''
          : `${chk.problems.join('；')}${noPoints ? `；${noPoints} 个小问没读到分值` : ''}`,
        declared,
        sum: chk.sum,
        parts: lm.parts.length,
        matchedParts: lm.parts.length - noPoints,
        partTotals: lm.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(lm.parts),
        problems
      },
      problems
    };
  }

  return { candidate: null, problems: [] };
}

/**
 * 按计划逐个造候选，**第一个通过对账的**就停（纯函数）。
 *
 * ⚠ **短路**与历史行为一致：优先级更高的都已试过，剩下的只会更差。
 *
 * @param {Array} lines
 * @param {number|null} declared
 * @param {Array} [plan] 默认用 `candidatePlan()`
 * @returns {{candidates:Array, mpProblems:string[]}}
 */
export function collectCandidates(lines, declared, plan = candidatePlan(), opts = {}) {
  const candidates = [];
  let mpProblems = [];
  for (const step of plan || []) {
    const { candidate, problems } = buildCandidate(step, lines, declared, opts);
    if (step.parser === 'mark-points' && !mpProblems.length) mpProblems = problems;
    if (!candidate) continue;
    candidates.push(candidate);
    if (candidate.ok) break;
  }
  return { candidates, mpProblems };
}

export default { buildCandidate, collectCandidates };
