/**
 * 评分标准（mark scheme）的**结构判定** —— 纯函数，零 I/O。
 *
 * ## 它解决什么问题（实测，2026-12-08）
 *
 * 站内那份 Edexcel 卷（纯数 1 · 2019-06）的评分标准是**从 PDF 转写**来的，
 * 转写时把**替代解法**（Alternative / Alternative (squaring approach) …）
 * 也当成了给分点收进来了。后果是：
 *
 *   第 2 题：给分点 11 条 / 合计 11 分，但题面标称 5 分
 *   第 6 题：给分点 11 条 / 合计 11 分，但题面标称 7 分
 *   第 7 题：给分点 19 条 / 合计 19 分，但题面标称 10 分
 *   第 8 题：给分点 11 条 / 合计 11 分，但题面标称 9 分
 *   第 10 题：给分点 17 条 / 合计 17 分，但题面标称 10 分
 *
 * 而**主路线**（官方计分的那一条路线）的给分点分值合计**正好等于**题面标称分值。
 * 于是有一条**可机器判定**的结构规则：
 *
 *   给分点按顺序排好后，**第一个**分值前缀和等于题面标称分值的位置，
 *   就是主路线的终点；它后面的都是**替代解法**（同一条题目的另一条路线，
 *   不是额外的分）⇒ 必须与主路线分开，否则用户会看到「自评满分 11 分」而满分只有 5 分。
 *
 * ## 三态（刻意区分「能分」与「分不出来」）
 *
 *   · `consistent`      —— 合计就等于标称分值，原样可用；
 *   · `alternative-tail` —— 存在等于标称分值的前缀 ⇒ 主路线 = 该前缀，其余是替代解法；
 *   · `mismatch`        —— 既不等于、也找不到这样的前缀 ⇒ **未能核实**，不许猜。
 *     （实测：Edexcel 第 9 题合计 6 分 < 标称 7 分 —— 疑似有个 2 分点被记成了 1，
 *     但没有原始 PDF 可查 ⇒ 只能登记为「未能核实」，保持不自评。）
 *
 * ## 为什么是「纯函数 + 独立模块」
 *
 * 判定逻辑只写一份：修复脚本（`.tools/fix-mark-scheme-alternatives.mjs`）与
 * 门禁（`.tools/verify-paper-self-assess.mjs`）都直接调用它，
 * 避免「脚本修一套、门禁验另一套」这种假绿。
 */

/** 一个给分点（官方给分点编号 / 分值 / 说明原文）。 */
export interface MarkPoint {
  code: string;
  mark: number;
  text: string;
}

export type MarkSchemeSplitStatus = 'consistent' | 'alternative-tail' | 'mismatch';

export interface MarkSchemeSplit {
  status: MarkSchemeSplitStatus;
  /** 主路线的给分点（官方计分的那一条路线） */
  main: MarkPoint[];
  /** 替代解法的给分点（同一题的另一条路线；**不是额外的分**） */
  alternatives: MarkPoint[];
  /** 主路线分值合计 */
  mainMark: number;
  /** 全部给分点分值合计（剔除之前） */
  totalMark: number;
  /** 题面标称分值 */
  questionMark: number;
  /** 给用户/给评审看的结论（不能为空） */
  reason: string;
}

/** 分值归一：非数、负数都按 0 处理（分值不可能是负的，负数说明数据坏了）。 */
function normalizeMark(mark: unknown): number {
  const n = Number(mark);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

/** 给分点分值合计（负数/非数按 0 计）。 */
export function markPointSum(points: readonly MarkPoint[] | null | undefined): number {
  if (!Array.isArray(points)) return 0;
  return points.reduce((s, p) => s + normalizeMark(p?.mark), 0);
}

/**
 * 把给分点分成「主路线」与「替代解法」。
 *
 * @param points 给分点（按官方评分标准的先后顺序）
 * @param questionMark 题面标称分值
 */
export function splitMarkScheme(
  points: readonly MarkPoint[] | null | undefined,
  questionMark: number
): MarkSchemeSplit {
  const list = Array.isArray(points) ? points : [];
  const qm = normalizeMark(questionMark);
  const totalMark = markPointSum(list);
  if (!list.length) {
    return {
      status: 'mismatch',
      main: [],
      alternatives: [],
      mainMark: 0,
      totalMark: 0,
      questionMark: qm,
      reason: '没有给分点 ⇒ 无法自评'
    };
  }
  if (totalMark === qm) {
    return {
      status: 'consistent',
      main: [...list],
      alternatives: [],
      mainMark: totalMark,
      totalMark,
      questionMark: qm,
      reason: `给分点合计 ${totalMark} 分 == 题面标称 ${qm} 分`
    };
  }
  // 找**第一个**分值前缀和等于标称分值的位置（主路线的终点）
  let run = 0;
  for (let k = 1; k < list.length; k += 1) {
    run += normalizeMark(list[k - 1]?.mark);
    if (run === qm) {
      return {
        status: 'alternative-tail',
        main: list.slice(0, k),
        alternatives: list.slice(k),
        mainMark: run,
        totalMark,
        questionMark: qm,
        reason: `给分点共 ${list.length} 条 / 合计 ${totalMark} 分；前 ${k} 条合计 ${run} 分 == 题面标称 ${qm} 分 ⇒ 后 ${list.length - k} 条是替代解法的给分点（不是额外的分）`
      };
    }
  }
  return {
    status: 'mismatch',
    main: [...list],
    alternatives: [],
    mainMark: totalMark,
    totalMark,
    questionMark: qm,
    reason: `给分点合计 ${totalMark} 分 ≠ 题面标称 ${qm} 分，且找不到分值等于标称分值的前缀 ⇒ 未能核实，不自评`
  };
}
