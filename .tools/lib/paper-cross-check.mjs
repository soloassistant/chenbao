/**
 * 真题与试卷文本层的**逐题交叉校验**（merge 与门禁共用同一份实现）。
 *
 * ## 为什么单独一个文件
 *
 * 这段判定以前只写在 `.tools/paper-structure.mjs` 的 `cmdMerge` 里，
 * 而门禁 `.tools/verify-paper-structures.mjs` 只能**用正则去读它的源码**来确认
 * 「这段逻辑长这样」。那是本仓反复吃过的一类假绿：正则只证明「代码里有这几个字」，
 * 不证明「这几行真的会这么判」。
 *
 * ⇒ 抽成纯函数后：门禁**直接调用**它、用构造出来的输入断言它的行为；
 *   变异用例也能**打在这个函数上**（改坏它 ⇒ 门禁必须红）。
 *
 * ## 为什么有「基准不可用」这回事（2026-12-08 实测）
 *
 * CAIE 的卷面**不写** "Q1 (Total 6 marks)" 这类逐题分值标注
 * （总分写在 "total mark for this paper is 50."），文本层抽出来的
 * `hints.questions` 是**空的**。
 *
 * 原实现把「文本层里查不到这个题号」当成「这个题号不存在于试卷里」
 * ⇒ CAIE 的卷子**一道题都合不进去**（每题都报「题号 N 不在试卷里（已知题号：无）」）。
 *
 * ⇒ 正确语义：**没有基准时跳过**逐题比对（不是放过错，是没有可比的东西），
 *   并如实记一行；基准非空时行为不变（缺题号 / 分值对不上仍然判失败 —— 那才是真·对不上）。
 *
 * @typedef {{ no: string|number, mark: number }} HintQuestion
 * @typedef {{ totalMarks?: number, durationMin?: number, questions?: HintQuestion[] }} Hints
 */
export function crossCheckAgainstTextLayer(paper, hints, label) {
  const errors = [];
  const notes = [];

  const total = Number(paper.totalMarks);
  if (!Number.isFinite(total) || total <= 0) {
    errors.push(`${label}: totalMarks 缺失或非正数`);
  } else if (hints.totalMarks && hints.totalMarks !== total) {
    errors.push(`${label}: totalMarks(${total}) 与试卷文本层(${hints.totalMarks}) 不一致`);
  }
  if (hints.durationMin && paper.durationMin != null && Number(paper.durationMin) !== hints.durationMin) {
    errors.push(`${label}: durationMin(${paper.durationMin}) 与试卷文本层(${hints.durationMin}) 不一致`);
  }

  /* 基准 = 文本层给出的「题号 → 分值」表。空 ⇒ 没有逐题可比的东西。 */
  const hq = new Map((hints.questions || []).map((q) => [String(q.no), q.mark]));
  const crossCheckable = hq.size > 0;
  if (!crossCheckable) {
    notes.push(`${label}: 试卷文本层没有逐题分值标注 ⇒ 本卷不做逐题交叉校验（总分与时长仍会核对）`);
  }

  for (const q of paper.questions || []) {
    if (!crossCheckable) break;
    const no = String(q.no);
    if (!hq.has(no)) {
      errors.push(`${label}: 题号 ${no} 不在试卷里（已知题号：${[...hq.keys()].join(',') || '无'}）`);
      continue;
    }
    if (q.mark != null && Number(q.mark) !== hq.get(no)) {
      errors.push(`${label}: 题号 ${no} 分值(${q.mark}) 与试卷标注(${hq.get(no)}) 不一致`);
    }
  }
  for (const m of paper.markScheme || []) {
    if (!crossCheckable) break;
    const no = String(m.no);
    if (hq.has(no) && m.totalMark != null && Number(m.totalMark) !== hq.get(no)) {
      errors.push(`${label}: 题号 ${no} 给分点总分(${m.totalMark}) 与试卷标注(${hq.get(no)}) 不一致`);
    }
  }

  return { errors, notes, crossCheckable };
}
