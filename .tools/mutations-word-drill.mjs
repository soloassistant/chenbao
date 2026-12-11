// 变异用例：词汇闯关（harness: .tools/verify-word-drill.mjs）
//
// 运行方式：
//   node .tools/mutation-verify.mjs .tools/mutations-word-drill.mjs
//
// 为什么必须有这份文件（2026-12-10）：
//   verify-word-drill.mjs 是词闯分支新落地的 harness，而仓库规定「零变异又未登记的
//   verify 脚本会让 CI 红」（AGENTS §6.1），纯静态缺口只许减不许增。
//   本文件挑的是**界面照样跑、tsc 照样过**的四处口径错误 —— 它们只会让用户
//   在「背到第几天」和「选项里有没有正确答案」上被悄悄骗过去。
//
// ⚠️ 锚点不带换行（仓库 CRLF/LF 混存，带 \n 会命中 0 次被框架判 ERROR）。
export default [
  {
    // 守「第二次答对 = 6 天」：改成 1 天 ⇒ 同一个词天天回来，SRS 退化成死记
    label: 'SM-2 第二档间隔写回 1 天（6 天→1 天）',
    file: 'src/utils/sm2.ts',
    from: 'else if (reps === 2) intervalMin = SECOND_INTERVAL_MIN;',
    to: 'else if (reps === 2) intervalMin = FIRST_INTERVAL_MIN;',
    cmd: 'node .tools/verify-word-drill.mjs'
  },
  {
    // 守「忘了要在 10 分钟后重来」：改成 60 分钟后 ⇒ 当天等于没重来，错词被推到次日
    label: '答错间隔 10 分钟→60 分钟（当天不再重来）',
    file: 'src/utils/sm2.ts',
    from: 'intervalMin: RELEARN_INTERVAL_MIN,',
    to: 'intervalMin: 60,',
    cmd: 'node .tools/verify-word-drill.mjs'
  },
  {
    // 守「EF 下限 1.3」：夹到 1.0 ⇒ 连错的词间隔被压到比"刚背过"还短
    label: 'EF 下限 1.3→1.0（连错后间隔倒挂）',
    file: 'src/utils/sm2.ts',
    from: 'return Math.max(MIN_EF, Math.round(next * 1000) / 1000);',
    to: 'return Math.max(1.0, Math.round(next * 1000) / 1000);',
    cmd: 'node .tools/verify-word-drill.mjs'
  },
  {
    // 守「每题 4 个不重复选项」：干扰项只取 2 个 ⇒ 三选一，且 Q2 的 4 项断言必须变红
    label: '干扰项取 2 个（4 选 1 退化成 3 选 1）',
    file: 'src/utils/wordQuiz.ts',
    from: 'if (out.length >= 3) break;',
    to: 'if (out.length >= 2) break;',
    cmd: 'node .tools/verify-word-drill.mjs'
  }
];
