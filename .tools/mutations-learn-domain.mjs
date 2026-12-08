/**
 * mutations-learn-domain.mjs —— 证明「学习与题库域」门禁
 * （.tools/verify-learn-domain.mjs）**有判别力**（2026-11-29 第二轮审计，任务 A）。
 *
 * 契约同族里的 mutations-*.mjs：
 *   · 从正例出现一次（锚点必须唯一，改 case 的 from，别猜）；
 *   · 目标文件无未提交改动（由 .tools/mutation-verify.mjs 强制）；
 *   · 基线绿（干净态跑一次门禁必须退出码 0）。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动提交后由维护者统一复跑。
 *
 * 每条对应本轮修的一个判据（改坏就红）：
 *   ① 去掉学习页对题库进度的保护   ⇒ 打开学习页整页白屏（P0）
 *   ② markWords 又删掌握集          ⇒ 评「忘了」把已通关课程打回未通关、下一关重新上锁
 *   ③ 去掉按天配额                  ⇒ 同一天可以无限灌新词
 *   ④ 「忘了」不再就地重新入队      ⇒ 本轮再也遇不到这个词
 *   ⑤ 模拟考入口去掉 query          ⇒ 进去必是「无法开考」错误页
 *   ⑥ 去掉 graded 标记              ⇒ 二次进入重复记账（正确率被稀释、错题本翻倍）
 *   ⑦ 计数改回取 max                ⇒ correct + wrong > attempts（正确率恒 100%）
 *   ⑧ 去掉重新学习窗口              ⇒ 「忘了」的词当天不再出现
 *   ⑨ 未作答的题也记进错题本        ⇒ 没做的题被当成错题
 *   ⑩ 判重指纹退回只含题干          ⇒ 改了答案重导被丢弃，题永远改不掉
 *   ⑪ 英文推荐路径退回中文文案      ⇒ 英文界面漏中文
 *   ⑫ 徽章文案退回硬编码中文        ⇒ 英文界面漏中文
 */
export default [
  {
    // ① 题库进度损坏时，学习页必须**不抛异常**并渲染失败态（改前整页白屏）
    label: '去掉学习页对题库进度的保护（损坏 ⇒ 整页白屏）',
    file: 'src/utils/learn.ts',
    from: '    return { stats: empty, error: message };',
    to: '    return { stats: createQuestionBankProgress(storage).stats(), error: null }; /* MUT: 去掉保护 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ② 掌握集必须单调：评「忘了 / 有点难」不许把词从 learned 里删掉
    label: 'markWords 又删掌握集（评「忘了」⇒ 已通关课程倒退、下一关重新上锁）',
    file: 'src/utils/learn.ts',
    from: '      forgot.add(id);',
    to: '      set.delete(id);\n      forgot.add(id); /* MUT: 又删掌握集 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ③ 每日新词必须按日历日配额（改前学完 12 个又是 12 个）
    label: '去掉按天配额（同一天可无限灌新词）',
    file: 'src/utils/learn.ts',
    from: '  const newQuota = Math.max(0, getDailyNewLimit() - usedNew);',
    to: '  const newQuota = DAILY_NEW_LIMIT; /* MUT: 去掉按天配额 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ④ 评「忘了」的词必须本轮再遇到一次
    label: '「忘了」的词不再就地重新入队（本轮再也遇不到）',
    file: 'src/utils/learn.ts',
    from: "    if (grade === 'forgot') {",
    to: "    if (false && grade === 'forgot') { /* MUT: 不重新入队 */",
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑤ 模拟考入口必须带真实参数（体系/学科/考点），否则进去必是「无法开考」
    label: '模拟考入口去掉 query（进去必是「无法开考」错误页）',
    file: 'src/utils/learn.ts',
    from: `    url:
      \`/pages/mockExam/index?examSystem=\${enc(q.examSystem)}\` +
      \`&subject=\${enc(q.subject)}\` +
      \`&tags=\${enc(tags.join('|'))}\` +
      \`&title=\${enc(q.subject)}\``,
    to: "    url: '/pages/mockExam/index' /* MUT: 不带 query */",
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑥ 判分后必须写 graded 标记 ⇒ 二次进入不重复记账
    label: '去掉 graded 标记（模考结果页二次进入重复记账）',
    file: 'src/pages/mockExamResult/index.tsx',
    from: '    const marked: GradedMockExamSession = { ...session, graded: true };',
    to: '    const marked: GradedMockExamSession = { ...session }; /* MUT: 不写 graded */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑦ 题库进度跨端合并必须可加（取 max ⇒ correct+wrong > attempts）
    label: '题库进度计数改回取 max（正确率恒 100%、两端的错题被抹掉）',
    file: 'src/utils/mergeItems.ts',
    from: "        countMode: 'sum'",
    to: "        countMode: 'max' /* MUT: 退回取 max */",
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑧ 「忘了」的词必须在重新学习窗口内回到队列
    label: '去掉重新学习窗口（「忘了」的词当天不再出现）',
    file: 'src/utils/learn.ts',
    from: '      if (isInRelearnWindow(st, now)) relearnWords.push(item.word);',
    to: '      if (false && isInRelearnWindow(st, now)) relearnWords.push(item.word); /* MUT: 去掉窗口 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑨ 未作答的题必须单列，不能按错记入错题本
    label: '未作答的题也记进错题本（没做的题被当成错题）',
    file: 'src/pages/mockExamResult/index.tsx',
    from: '  const answered = details.filter((d) => isResponseComplete(d.question, d.response));',
    to: '  const answered = details; /* MUT: 未作答也算已答 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑩ 判重指纹必须纳入选项与答案（改前只含题干 ⇒ 改答案后重导被丢弃）
    label: '判重指纹退回只含题干（改了答案重导被丢弃，题永远改不掉）',
    file: 'src/data/questionBankImport.ts',
    from: '  const keyOf = (q: Question) => `${q.langCode}:${contentFingerprint(q)}`;',
    to: '  const keyOf = (q: Question) => `${q.langCode}:${q.stemHash}`; /* MUT: 指纹只含题干 */',
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑪ 英文界面下推荐路径不许露中文
    label: '英文推荐路径退回中文课程名（英文界面漏中文）',
    file: 'src/utils/learn.ts',
    from: `      title: learnCourseTitle(course, uiLang),
      reason: learnText(uiLang, 'pathContinue', {`,
    to: `      title: course.title,
      reason: learnText(uiLang, 'pathContinue', { /* MUT: 退回中文标题 */`,
    cmd: 'node .tools/verify-learn-domain.mjs'
  },
  {
    // ⑫ 徽章文案必须走双语字典
    label: '徽章文案退回硬编码中文（英文界面漏中文）',
    file: 'src/utils/achievements.ts',
    from: "      name: copy['first-word'].name,",
    to: "      name: '开口第一词', /* MUT: 硬编码中文 */",
    cmd: 'node .tools/verify-learn-domain.mjs'
  }
];
