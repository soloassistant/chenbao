/**
 * mutations-question-adaptive.mjs —— 证明自适应练习的断言有判别力。
 *
 * 每条都把「已修的正确写法」改回「静默失效的缺陷写法」，
 * 对应 .tools/verify-question-adaptive.mjs 必须由 PASS 变 FAIL。
 *
 * 覆盖三面：
 *   ① 出题顺序判据（错题优先 / 连对换型 / 升难度 / 答错补练）
 *   ② 诚实降级（换不了型、升不了难度必须登记 —— 改坏它＝开始假装做到了）
 *   ③ 接线（页面把「对错」如实交回规划器）
 *
 * ⚠️ 锚点必须**在目标文件里正好命中 1 次**（跑完若报 ERROR 就是锚点写歪了，
 *    不要猜，去文件里数一遍）。
 */
export default [
  {
    label: '① 错题判定失效：永远不欠账（错题不再优先）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '  if (!entry || entry.wrongCount <= 0) return false;',
    to: '  if (true) return false; // MUT: 永远不欠账',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '② 换型阈值被悄悄改大：连对 2 题不再换题型',
    file: 'src/utils/questionBankAdaptive.ts',
    from: 'export const ADAPTIVE_TYPE_SWITCH_STREAK = 2;',
    to: 'export const ADAPTIVE_TYPE_SWITCH_STREAK = 99; // MUT',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '③ 升难阈值被悄悄改大：连对 3 题不再升难度',
    file: 'src/utils/questionBankAdaptive.ts',
    from: 'export const ADAPTIVE_DIFFICULTY_UP_STREAK = 3;',
    to: 'export const ADAPTIVE_DIFFICULTY_UP_STREAK = 99; // MUT',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '④ 降级不登记：换不了题型却装作换成了（开始骗用户）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: "    downgrades.push('no-other-type');",
    to: '    // MUT: 不登记「换不了型」',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑤ 答错不清零连对：越错越"升级"',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '    streak: correct ? session.streak + 1 : 0,',
    to: '    streak: session.streak + 1, // MUT: 答错不清零',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑥ 已出过的题会被重复出（同一轮出现两道一样的题）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '  const pool = questions.filter((q) => !served.has(q.id));',
    to: '  const pool = questions.slice(); // MUT: 不排除已出过的题',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑦ 补练不再降难度（刚做错的题再来一题更难的）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '      const easier = related.filter((q) => q.difficulty <= last.difficulty);',
    to: '      const easier = related.slice(); // MUT: 不降难度',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑧ 答错后不走补练（直接跳到下一条规则）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '  if (session.lastCorrect === false && last) {',
    to: '  if (false && session.lastCorrect === false && last) { // MUT',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑨ 科目入口不统计待复习错题（错题数恒为 0）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '    if (isDueForReview(e)) opt.due += 1;',
    to: '    // MUT: 不统计待复习错题',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑩ 科目入口不收集题型（单一题型判定失效）',
    file: 'src/utils/questionBankAdaptive.ts',
    from: '    if (!opt.types.includes(q.type)) opt.types.push(q.type);',
    to: '    // MUT: 不收集题型',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑪ 页面把对错写死成 true（错题永远不会进补练）',
    file: 'src/pages/questionBank/index.tsx',
    from: '    const nextSession = applyAnswer(adaptive, answered, info.correct);',
    to: '    const nextSession = applyAnswer(adaptive, answered, true); // MUT: 对错写死',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑫ 答题视图把对错写死成 true',
    file: 'src/pages/questionBankAnswer/index.tsx',
    from: '              onClick={() => onNext({ questionId: question.id, correct: result })}',
    to: '              onClick={() => onNext({ questionId: question.id, correct: true })} // MUT',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑬ 页面不再接「下一题」出口（自适应练习卡在第一题）',
    file: 'src/pages/questionBank/index.tsx',
    from: '              onNext={adaptive ? advanceAdaptive : undefined}',
    to: '              onNext={undefined} // MUT: 不接下一题',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  },
  {
    label: '⑭ 科目 chip 不再开练（点了没反应）',
    file: 'src/pages/questionBank/index.tsx',
    from: '                        onClick={() => startAdaptive(opt)}',
    to: '                        onClick={() => setSubjectOpen((v) => !v)} // MUT: 不开练',
    cmd: 'node .tools/verify-question-adaptive.mjs'
  }
];
