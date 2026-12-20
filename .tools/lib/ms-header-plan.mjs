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
 * **判据代际**（顺序即优先级；门禁按它核对「判据只能新增、不能替换」）。
 *
 * · `legacy`         —— 2026-12-19 之前的原判据（顺序与当时**逐字一致**）；
 * · `shared`         —— 共享表头层；
 * · `official-totals`—— 官方总分三层对账；
 * · `level-bands`    —— 判据 X（等级档形态 + 主表裸数字 + 噪声精确化）。
 *
 * ⚠ 每一代都必须**整体排在上一代之后** ⇒ 旧判据永远优先 ⇒ 结构上不可能回归。
 */
export const STAGES = ['legacy', 'shared', 'official-totals', 'level-bands', 'part-titles', 'band-per-question', 'official-total-rows', 'bracket-inline-v2', 'qp-choice', 'qp-choice-major', 'old-style-v2', 'old-style-v3', 'band-old', 'old-style-v4', 'bracket-inline-v3', 'old-style-v5'];

/**
 * 候选计划（纯函数）：**顺序即优先级**。
 *
 * ⚠ 阶段 1 的条目与 2026-12-19 之前的抽取顺序**逐条一致**
 *   （mark-points → answer-table → mcq-key → old-style → bracket-inline
 *     → line-marks(gap×dropShell) → line-marks(codesAsMarks)）
 *   ⇒ 当时能答题的卷现在还能答题（零回归）。
 *
 * @returns {Array<{parser:string, headerMode:string|null, variant:string, stage:string,
 *                  gap?:number, dropShell?:boolean, codesAsMarks?:boolean,
 *                  excludeMarkWord?:boolean, noisePublishedExact?:boolean}>}
 */
export function candidatePlan() {
  const plan = [];
  /** 当前代际（每换一代就把 `stage` 换掉）。 */
  let stage = STAGES[0];
  /** 压入一个候选（自动带上代际标记）。 */
  const push = (step) => { plan.push({ stage, ...step }); };

  /* ── 阶段 1：legacy（与历史抽取逐字一致） ── */
  push({ parser: 'mark-points', headerMode: 'legacy', variant: '' });
  push({ parser: 'answer-table', headerMode: null, variant: '' });
  push({ parser: 'mcq-key', headerMode: null, variant: '' });
  push({ parser: 'old-style', headerMode: 'legacy', variant: '' });
  push({ parser: 'bracket-inline', headerMode: null, variant: '' });
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      push({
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
      push({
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
  stage = STAGES[1];
  push({ parser: 'mark-points', headerMode: 'shared', variant: 'shared-header' });
  push({ parser: 'old-style', headerMode: 'shared', variant: 'shared-header' });
  for (const gap of MARKS_LEFT_GAPS) {
    for (const dropShell of [false, true]) {
      push({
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
      push({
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
  stage = STAGES[2];
  for (const source of ['column', 'bracket']) {
    for (const headerMode of ['legacy', 'shared']) {
      push({
        parser: 'official-totals',
        headerMode,
        variant: `official-totals,${source}${headerMode === 'shared' ? ',shared-header' : ''}`,
        partMarkSource: source
      });
    }
  }

  /* ── 阶段 4：判据 X（**新增**候选，排在 legacy / shared / official-totals 之后 ⇒ 零回归）──
   * ⚠ 2026-12-19 新增：**等级档形态**（官方 ms 对写作/阅读卷只印等级档，不印逐点分值）
   *   + **主表裸数字**（Marks 列里的档位分值写成 `5 marks` ⇒ 要排除掉）
   *   + **噪声精确化**（旧规则 `/PUBLISHED/i` 会把正文里提到 published 的行整行丢掉）。
   *
   * · `bare-marks` = `line-marks` 变体：Marks 列只认**裸整数**（后面紧跟 `mark`/`marks` 的一律排除
   *   —— 那是等级档表的档位分值）+ 噪声规则精确化。
   *   实测 9093/12：3 张档表共 21 个档位分值混进主表 ⇒ Σ 55 ≠ 封面 50；排除后 10+15+25 = 50 ✔
   * · `exact-noise` = 只做噪声精确化（不动 Marks 列读法）。
   * · `level-bands` = **等级档表**形态：每个 `Marking criteria for …` 块 = 一个自评单元，
   *   单元满分 = 块内各档表满分之和（档表满分 = 表内档位分值上界的最大值）。
   *   实测 0500/22：Writing 25 + Reading 15 + Content&structure 16 + Style&accuracy 24 = 80 ✔
   *
   * ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[3];
  for (const headerMode of ['legacy', 'shared']) {
    for (const gap of MARKS_LEFT_GAPS) {
      for (const dropShell of [false, true]) {
        push({
          parser: 'line-marks',
          headerMode,
          variant: `bare-marks,marksLeftGap=${gap}${dropShell ? ',dropShell' : ''}`,
          gap,
          dropShell,
          codesAsMarks: false,
          excludeMarkWord: true,
          noisePublishedExact: true
        });
        push({
          parser: 'line-marks',
          headerMode,
          variant: `exact-noise,marksLeftGap=${gap}${dropShell ? ',dropShell' : ''}`,
          gap,
          dropShell,
          codesAsMarks: false,
          excludeMarkWord: false,
          noisePublishedExact: true
        });
      }
    }
  }
  push({ parser: 'level-bands', headerMode: null, variant: 'level-bands' });

  /* ── 阶段 5：判据 Y（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-19 新增：**Part 明写满分**形态 ——
   *   官方 ms 把每个 Part 的满分直接印在标题里（`Part (a) – Commentary (maximum 15 marks)`），
   *   既没有 `Question/Answer/Marks` 表头，也没有逐点分值
   *   ⇒ 前面所有解析器都读不到任何分值 ⇒ 整族落在缺口里。
   *
   * · 判据：每题满分 P = Σ(各 Part 满分)；题数 N = ms 明写的题数
   *   （或由官方每题分值反推）；**对账** P × N == 封面官方总分。
   * · 实测 8693/11–13、9093/11–13 共 57 份可由此放行。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[4];
  push({ parser: 'part-titles', headerMode: null, variant: 'part-titles' });

  /* ── 阶段 6：判据 Z（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-19 新增：**Band 档表 + 官方每题满分明写** ——
   *   官方 ms 只有档位表（`Band 1 22–25` …）+ 一句 `Each piece of writing is marked out of 25 marks`
   *   （句子**跨行断开**），既没有 `Marking criteria for …` 块标题，也没有 Part 标题
   *   ⇒ 判据 X 与判据 Y 都不认。
   * · 判据：每题满分 P = 官方满分句；档表上界 == P；题数 = 明写或 封面 ÷ P；对账 P × N == 封面总分。
   * · 实测 8693/21–23、9093/22 共 61 份可由此放行。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[5];
  push({ parser: 'band-per-question', headerMode: null, variant: 'band-per-question' });

  /* ── 阶段 7：判据 W（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**官方题级总分**形态 ——
   *   官方 ms 把**每个大题的官方总分直接印成一行**（`[Total: 9]` / `[Total: 16]` …），
   *   行内的 `[N]` 是**小问分值** ⇒ 两者被前面的解析器当成同一种给分点累加
   *   ⇒ Σ 翻倍（实测 0610/s15/ms23：行内 Σ=160 = 2×80）或小问归属全错
   *   ⇒ 整族判负（实测 9700/42、0610/62、0625/32 等 42 份可由此放行）。
   * · 判据：剔除等于封面总分的那条（卷级总分）后，Σ(题级总分) == 封面官方总分，且至少两大题。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[6];
  push({ parser: 'official-total-rows', headerMode: null, variant: 'official-total-rows' });

  /* ── 阶段 8：判据 V（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**行内方括号分值（v2 修正版）** ——
   *   bracket-inline 族（2015–2016 旧卷）大量「小问没读到分值」，但**分值其实读到了**
   *   （卷级 Σ 已等于封面总分）⇒ 是**归属错**，三处根因：
   *     ① 字母段没有重置罗马段（`(b)` 跟在 `1(a)(iii)` 之后 ⇒ 被拼成 `1(b)(iii)`）；
   *     ② 多字母括号组（官方笔误 `(so)`）是噪声 ⇒ 造出假小问并吃掉分值；
   *     ③ 题头行自己不带分值 ⇒ 它是**分组标题**（容器），不是独立给分单元；
   *     ④ `[Total: N]` 是题级总分，不是小问分值 ⇒ 累加会让 Σ 翻倍。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[7];
  push({ parser: 'bracket-inline-v2', headerMode: null, variant: 'bracket-inline-v2' });

  /* ── 阶段 9：判据 U（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**官方 qp 交叉核对：选答组（二选一）** ——
   *   9700/41–43 有一族官方 ms 印的题级总分之和 = 115，封面 = 100 ⇒ 判据 W 判负；
   *   但官方 qp 写明「Answer all questions（Section A）」+「Answer one question（Section B）」
   *   ⇒ 最后两题**二选一**（各 15 分）⇒ 85 + 15 = 100 ✔。
   * · 判据：选答组 = qp 最后一条「Answer one question」之后的题号（≥ 2）；组内分值相等；
   *   Σ(必答) + Σ(每个选答组只算一个) == 封面官方总分。
   * · ⚠ 这一个候选**需要 qp 行序列**（`opts.qpLines`）⇒ 抽取器只在别的候选全不过时才读 qp。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[8];
  push({ parser: 'qp-choice', headerMode: null, variant: 'qp-choice' });

  /* ── 阶段 10：判据 T（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**官方 qp 交叉核对（按大题号归并的选答组二选一）** ——
   *   9700/4x 有一族官方 ms 是**三列**（`Question | Answer | Marks`）、
   *   **没有 `[Total: N]` 行** ⇒ 判据 U 读到 0 行 ⇒ 完全无效；
   *   这一族 Marks 列的**裸数字 = 各小问官方总分** ⇒ 按**大题号**归并即可得题级总分。
   * · 判据：Σ(必答大题) + Σ(每个选答组只算一个) == 封面官方总分；
   *   选答组来自 qp（与判据 U 共用 `parseQpChoice()`），但按**大题号**匹配。
   * · ⚠ 这一个候选**需要 qp 行序列**（`opts.qpLines`）⇒ 抽取器只在别的候选全不过时才读 qp。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[9];
  for (const headerMode of ['legacy', 'shared']) {
    push({
      parser: 'qp-choice-major',
      headerMode,
      variant: `qp-choice-major,${headerMode}`
    });
  }

  /* ── 阶段 11：判据 S（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**老版式 · 官方记法 v2** ——
   *   ① 题号片段必须落在**题号列** ⇒ 答案续行行首的裸数字（`90 − 40`、`32 / 2n = 1`、
   *      `1 / R = 1 / R`）不再被当成新题号（造出假小问）；
   *   ② **圆括号给分码**（`(C1)` / `(A1)` / `(B1)` / `(M1)`）是**备选解法**（`OR` / `Method 2`）
   *      的给分码 ⇒ 不单独累加（两套解法直加 ⇒ Σ 虚高：实测 9702_m24_ms_42 Σ=102 vs 封面 100）；
   *   ③ 对账口径不变：Σ == 封面总分 且 每个小问都读到给分点。
   * · 旧判据 `old-style` 的开关默认关 ⇒ 旧判据逐字不动；
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[10];
  for (const headerMode of ['legacy', 'shared']) {
    push({
      parser: 'old-style-v2',
      headerMode,
      variant: `old-style-v2,${headerMode}`
    });
  }

  /* ── 阶段 12：判据 R（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**老版式 · 官方记法 v3** —— 在判据 S 的 v2 之上再放宽三处：
   *   ① 题号列右缘**容差 +2**（`(i)`@106 vs 右缘 104.6）；
   *   ② 认 **`1FT` / `1F`** 型裸数字分值（follow through）；
   *   ③ **`(b` + `)` 拼回 `(b)`**（PDF 词切开的括号片段）。
   * · 旧判据 `old-style` / `old-style-v2` 的开关默认关 ⇒ 逐字不动；
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[11];
  for (const headerMode of ['legacy', 'shared']) {
    push({
      parser: 'old-style-v3',
      headerMode,
      variant: `old-style-v3,${headerMode}`
    });
  }

  /* ── 阶段 13：判据 Q（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**老写作卷的 Band 档表**（`Band N x–y`，没有 `Marking criteria for` 块标题）
   *   —— 判据 X（level-bands）只认 0500 那种带块标题的；9093 / 8693 的写作卷整族读不到（Δ+50 桶 24 份）。
   * · 判据：Band 行区间上界 → 按标题分块 → 块满分 = 块内上界最大值 → Σ(块满分) == 封面总分。
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[12];
  push({ parser: 'band-old', headerMode: null, variant: 'band-old' });

  /* ── 阶段 14：判据 P（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**老版式 · 官方记法 v4** —— 在判据 R 的 v3 之上再加一处：
   *   **Marks 列里的逗号分隔分值**。
   *   官方 ms 一行印多个给分点时写成 `1, 1, 1` ⇒ PDF 切词成 `1,` `1,` `1`
   *   ⇒ 旧的裸数字正则认不出 `1,` ⇒ 该行**每个逗号少记 1 分**
   *   ⇒ 与封面总分对不上 ⇒ 整卷判负（实测 0580 族 Δ−1 / Δ−3）。
   * · 旧判据 `old-style` / `old-style-v2` / `old-style-v3` 的开关默认关 ⇒ 逐字不动；
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[13];
  for (const headerMode of ['legacy', 'shared']) {
    push({
      parser: 'old-style-v4',
      headerMode,
      variant: `old-style-v4,${headerMode}`
    });
  }

  /* ── 阶段 15：判据 O（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**行内方括号分值（v3 归属修正）** ——
   *   bracket-inline 族（2015–2016 旧卷）里答案行常以**裸数字**开头
   *   （`2 correct (1)` / `3 correct (2)` / `1 or fewer correct (0)`），
   *   它们被当成**新题号**⇒ 抢走后面 `[N]` 的归属 ⇒ 真小问「没读到 [N] 分值」，
   *   而卷级 Σ 反而等于封面总分（实测 0620_m15_ms_52：1(e) 的 [5] 被挂到假小问 `2` 上）。
   * · 判据：**行首裸数字片段只有在下一个词以 `(` 开头时才算新小问**
   *   （真题头都是 `1 (d) …` 这种「数字 + 括号段」形态）。
   * · 旧判据 `bracket-inline` / `bracket-inline-v2` 的开关默认关 ⇒ 逐字不动；
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[14];
  push({ parser: 'bracket-inline-v3', headerMode: null, variant: 'bracket-inline-v3' });

  /* ── 阶段 16：判据 M（**新增**候选，排在所有旧代之后 ⇒ 零回归）──
   * ⚠ 2026-12-20 新增：**老版式 · 官方记法 v5（分层给分码）** —— 在判据 P 的 v4 之上再加一处：
   *   官方 ms 对一个**多分小问**写成「答案码 + 部分分备选」：
   *     `(b) 81 m  A3` / `½ × 20 × 15  C2` / `area under graph  C1`
   *   旧判据三行直加 ⇒ 3+2+1=6 分 ⇒ Σ 冲高（实测 0625_s23_ms_41 Σ=98 ≠ 80）。
   *   判据：小问里只要有一个 mark ≥ 2 的给分点 ⇒ 只留**非 C 码**（C 是部分分备选）；
   *   没有多分码的小问逐字不动。
   * · 开关 `tieredCodes` 默认关 ⇒ 旧判据（old-style … old-style-v4）逐字不动；
   * · ⚠ 排在**最后** ⇒ 旧判据仍优先 ⇒ 结构上不可能回归。 */
  stage = STAGES[15];
  for (const headerMode of ['legacy', 'shared']) {
    push({
      parser: 'old-style-v5',
      headerMode,
      variant: `old-style-v5,${headerMode}`
    });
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

/**
 * 计划里某一**代际**（stage）的下标区间（纯函数；门禁直接调用）。
 *
 * @param {Array} plan
 * @param {string} stage
 * @returns {{first:number, last:number, count:number}} 没有 ⇒ first=-1
 */
export function stageRange(plan, stage) {
  const list = Array.isArray(plan) ? plan : [];
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] && list[i].stage === stage) {
      if (first < 0) first = i;
      last = i;
      count += 1;
    }
  }
  return { first, last, count };
}

/**
 * 计划的**代际顺序**是不是严格递增（纯函数；门禁直接调用）。
 *
 * 判据：每一代的候选都**整体**排在上一代之后（中间不许夹别的代际）。
 * ⇒ 这就是「判据只能新增、不能替换」的**结构保证**：旧代永远优先 ⇒ 零回归。
 *
 * @param {Array} plan
 * @param {string[]} stages 代际顺序
 * @returns {{ok:boolean, order:number[], ranges:Array}}
 */
export function stageOrderOk(plan, stages = STAGES) {
  const list = Array.isArray(plan) ? plan : [];
  const order = list.map((s) => stages.indexOf(s && s.stage));
  const ranges = stages.map((st) => stageRange(list, st));
  let ok = true;
  let seen = -1;
  for (const o of order) {
    if (o < 0) { ok = false; break; }
    if (o < seen) { ok = false; break; }
    seen = o;
  }
  /* 每一代必须**连续**（不能被后面的代际插队） */
  for (let k = 0; k < stages.length; k += 1) {
    const r = ranges[k];
    if (r.count && r.last - r.first + 1 !== r.count) ok = false;
  }
  return { ok, order, ranges };
}

export default { HEADER_MODES, MARKS_LEFT_GAPS, STAGES, candidatePlan, firstIndexOf, stageRange, stageOrderOk };
