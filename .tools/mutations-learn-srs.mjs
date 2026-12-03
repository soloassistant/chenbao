/**
 * mutations-learn-srs.mjs —— 证明 M106（SRS 四档评分与间隔表）**有判别力**。
 *
 * 2026-11-27 新增：学习页重组为「语言学习 / 学科学习」后，词汇记忆从"翻两下卡片"
 * 变成 SRS 间隔重复 ⇒ 间隔表与四档语义一旦写错，用户会**背了忘、忘了不再见**，
 * 而页面看起来一切正常（没有任何报错）⇒ 只能靠行为级断言守。
 *
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 「忘了」必须回到阶段 0：否则"忘了"的词会被当成已掌握，越复习越忘
    label: '「忘了」不清零阶段（忘词被当已掌握）',
    file: 'src/utils/learnSrs.ts',
    from: "if (grade === 'forgot') {",
    to: "if (grade === 'forgot' && false) {",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 「记住了」必须推进阶段：否则所有词都停在 stage 1 ⇒ 永远 1 天后到期
    label: '「记住了」不推进阶段（间隔表失效）',
    file: 'src/utils/learnSrs.ts',
    from: '    const nextStage = stage + 1;',
    to: '    const nextStage = stage;',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 「太简单」要跳一档：否则它与「记住了」没区别
    label: '「太简单」不跳档（与「记住了」等价）',
    file: 'src/utils/learnSrs.ts',
    from: '  const nextStage = stage + 2;',
    to: '  const nextStage = stage + 1;',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 间隔表首档必须是 10 分钟：改成 0 等于"忘了的词当天再也不出现"
    label: '「忘了」的 10 分钟重看间隔被抹掉',
    file: 'src/utils/learnSrs.ts',
    from: 'export const SRS_INTERVALS: number[] = [10 * MINUTE,',
    to: 'export const SRS_INTERVALS: number[] = [0 * MINUTE,',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 到期判定必须看 dueAt：改成恒 false ⇒ 复习队列永远是空的
    label: '到期判定恒假（复习队列永远为空）',
    file: 'src/utils/learnSrs.ts',
    from: '  return (state.dueAt || 0) <= now;',
    to: '  return false;',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  }
];
