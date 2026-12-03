/**
 * mutations-learn-words-loop.mjs —— 证明「语言学习词汇闭环」门禁
 * （.tools/verify-learn-words-loop.mjs）**有判别力**（2026-12-02）。
 *
 * 契约同族里的 mutations-*.mjs：
 *   · 从正例出现一次（锚点必须唯一，改 case 的 from，别猜）；
 *   · 目标文件无未提交改动（由 .tools/mutation-verify.mjs 强制）；
 *   · 基线绿（干净态跑一次门禁必须退出码 0）。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动提交后由维护者统一复跑。
 *
 * 每条对应本轮修的一个判据（改坏就红）：
 *   ① 课程页「还没记住」不再写 SRS      ⇒ 词不进复习队列（文案成了假承诺）
 *   ② 巩固轮评「记住了」也写 SRS        ⇒ 同一天把词刷成「已掌握」（掌握度虚高）
 *   ③ 巩固轮评「记住了」也占当日额度    ⇒ 点一次「再来一轮」就把额度吃掉
 *   ④ 巩固轮评「忘了」不排复习队列      ⇒ 用户说没记住的词再也不出现
 *   ⑤ 「再来一轮」改回重建当日队列      ⇒ 重建出来必为空 ⇒ 按钮点了没反应
 *   ⑥ 离开页面再回来又重建队列并清零    ⇒ 本轮进度归零
 *   ⑦ 队列为空时不说「今天没有到期的词」 ⇒ 假装「这轮学完啦 0/0」
 *   ⑧ 端不支持该语种时也渲染发音按钮    ⇒ 给了点了没声音的死按钮
 */
export default [
  {
    // ① 「还没记住」必须真的写 SRS（否则词永远不会回到词汇页队列）
    label: '课程页「还没记住」不写 SRS（词不进复习队列，文案成假承诺）',
    file: 'src/pages/learnDetail/index.tsx',
    from: '      markWordForReview(word.id);',
    to: '      /* MUT: 不写 SRS */',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ② 巩固轮评「记住了」不得推进 SRS 阶段（同一天不该刷成已掌握）
    label: '巩固轮评「记住了」也推进 SRS 阶段（同一天把词刷成已掌握）',
    file: 'src/utils/learn.ts',
    from: '    if (courseId) {\n      markWords(courseId, [wordId], true);\n    }\n    return undefined;',
    to: '    const st = srsNext(getWordSrs(wordId), grade, now);\n    const store = readLearnStore();\n    store.words = { ...(store.words || {}), [wordId]: st };\n    writeLearnStore(store);\n    if (courseId) {\n      markWords(courseId, [wordId], true);\n    }\n    return undefined; /* MUT: 推进了阶段 */',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ③ 巩固轮不得消耗当日额度（点一次「再来一轮」就把额度吃掉 ⇒ 当天新词被挤掉）
    label: '巩固轮评「记住了」也消耗当日新词/复习额度',
    file: 'src/utils/learn.ts',
    from: '    if (courseId) {\n      markWords(courseId, [wordId], true);\n    }\n    return undefined;',
    to: '    if (courseId) {\n      gradeWord(wordId, grade, courseId, now); /* MUT: 走了会占额度的 gradeWord */\n    }\n    return undefined;',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ④ 巩固轮评「忘了」必须把词排回复习队列
    label: '巩固轮评「忘了」不排复习队列（用户说没记住的词再也不出现）',
    file: 'src/utils/learn.ts',
    from: "    if (grade === 'forgot' || grade === 'hard') {\n      return markWordForReview(wordId, now);\n    }",
    to: "    if (false) {\n      return markWordForReview(wordId, now);\n    } /* MUT: 不排复习队列 */",
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ⑤ 「再来一轮」必须复用本轮词表（重建当日队列 ⇒ 必为空 ⇒ 点了没反应）
    label: '「再来一轮」改回重建当日队列（重建出来是空的，按钮点了没反应）',
    file: 'src/pages/learnWords/index.tsx',
    from: '  const startConsolidation = useCallback(() => {\n    const list = roundWords;',
    to: '  const startConsolidation = useCallback(() => {\n    const list = [...getDailyWordQueue(langId).reviewWords, ...getDailyWordQueue(langId).newWords]; /* MUT: 重建当日队列 */',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ⑥ 离开页面再回来不得重建队列并清零本轮计数
    label: '离开页面再回来又重建队列并清零本轮进度',
    file: 'src/pages/learnWords/index.tsx',
    from: '    if (builtRef.current) return;\n    buildQueue();',
    to: '    buildQueue(); /* MUT: 每次都重建，本轮进度归零 */',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ⑦ 队列为空时必须如实说明「今天没有到期的词」
    label: '队列为空时不说明「今天没有到期的词」（假装「这轮学完啦 0/0」）',
    file: 'src/pages/learnWords/index.tsx',
    from: "            {total === 0\n              ? learnText(uiLang, 'queueEmptyToday')",
    to: "            {false\n              ? learnText(uiLang, 'queueEmptyToday') /* MUT: 不如实说明 */",
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  },
  {
    // ⑧ 端不支持该语种时不得渲染发音按钮（点了没声音的死按钮）
    label: '端不支持该语种发音时也渲染发音按钮（点了没声音）',
    file: 'src/pages/learnWords/index.tsx',
    from: '                  {audioSupported ? (\n                    <View\n                      className={styles.speakBtn}',
    to: '                  {true ? (\n                    <View\n                      className={styles.speakBtn} /* MUT: 无条件渲染 */',
    cmd: 'node .tools/verify-learn-words-loop.mjs'
  }
];
