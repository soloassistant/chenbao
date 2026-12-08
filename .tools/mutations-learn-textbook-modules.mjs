/**
 * mutations-learn-textbook-modules.mjs —— 证明「教材 + 模块」门禁
 * （.tools/verify-learn-textbook-modules.mjs）**有判别力**。
 *
 * 契约同族里的 mutations-*.mjs：
 *   · 从正例出现一次（锚点必须唯一，改 case 的 from，别猜）；
 *   · 目标文件无未提交改动（由 .tools/mutation-verify.mjs 强制）；
 *   · 基线绿（干净态跑一次门禁必须退出码 0）。
 *
 * 第一轮（教材 / 模块维度）：
 *   ① 教材选择不落盘                ⇒ 刷新后回到默认教材（选了等于没选）
 *   ② 教材选择存成全局一份           ⇒ 英语选进阶会把日语也改成进阶（串台）
 *   ③ 进度统计算全部教材的合计       ⇒ 换教材后进度条还是另一本教材的
 *   ④ 推荐路径不按教材过滤           ⇒ 换了教材推荐的却是别的教材的课
 *   ⑤ 词汇队列不按教材过滤           ⇒ 背的不是自己选的那本教材
 *   ⑥ 课程页 Tab 不按教材模块渲染     ⇒ 教材不开放的模块也出现在 Tab 里
 *   ⑦ 写作判分不看关键词命中         ⇒ 只写关键词也拿满分
 *   ⑧ 写作没写也给分                 ⇒ 空句被判高分
 *   ⑨ 显式语法题被忽略               ⇒ 新教材的语法退回无脑挖词填空
 *
 * 第二轮（模块 Tab 真正驱动界面 / 语种切换 / 返回兜底 / 存储层"练过"判定）：
 *   ⑩ 模块 Tab 不驱动界面            ⇒ 选了模块路径还是单词口径（看着像没生效）
 *   ⑪ 「开始练该模块」不带 ?module=   ⇒ 进课程页开错练习
 *   ⑫ 模块级进度不区分模块            ⇒ 五个模块进度一模一样
 *   ⑬ "练了 0 分"被当成"没练过"       ⇒ 模块进度虚高
 *   ⑭ addDrillResult 预填 0 占位      ⇒ 没练的课也算练过
 *   ⑮ 词汇页不能切语种                ⇒ 进错语种只能退回重进
 *   ⑯ 课程页返回兜底回「我的」        ⇒ 把用户甩到跟语言学习无关的页面
 *   ⑰ 词汇页返回兜底回晨报首页        ⇒ 同上
 *
 * 第三轮（单词书维度：单词按单词书来背，可切换）：
 *   ⑱ 单词书选择不落盘                ⇒ 刷新后回到默认词书（选了等于没选）
 *   ⑲ 单词书选择存成全局一份           ⇒ 英语选了会把日语也改掉
 *   ⑳ 单词模块进度不按词书算           ⇒ 换词书后进度还是别的词表的
 *   ㉑ 词汇页点单词书 Tab 不换          ⇒ 点了还是原来那本
 *   ㉒ 词汇页不渲染单词书 Tab           ⇒ 无处切词书
 *
 * 第四轮（复习池跨词书）：
 *   ㉓ 复习池不跨词书                    ⇒ 换词书后到期的词被丢掉（复习计划消失）
 *
 * 第五轮（每日词量 / 错词本）：
 *   ㉔ 队列忽略用户设置的每日新词量      ⇒ 调了等于没调
 *   ㉕ 错词本只扫当前词书                ⇒ 换书后错词消失
 *   ㉖ 错词本判据用 lapses               ⇒ 练会了也出不去（错词本只增不减）
 */
export default [
  {
    // ① 教材选择必须落盘
    label: '教材选择不落盘（刷新后回到默认教材）',
    file: 'src/utils/learn.ts',
    from: '  const store = readLearnStore();\n  store.activeTextbook = { ...(store.activeTextbook || {}), [langId]: textbookId };\n  writeLearnStore(store);\n  return true;',
    to: '  /* MUT: 不落盘 */\n  return true;',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ② 教材选择必须每语种各存一份
    label: '教材选择存成全局一份（英语选进阶会把日语也改成进阶）',
    file: 'src/utils/learn.ts',
    from: '  store.activeTextbook = { ...(store.activeTextbook || {}), [langId]: textbookId };',
    to: "  store.activeTextbook = { ...(store.activeTextbook || {}), ['en']: textbookId }; /* MUT: 全局一份 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ③ 进度统计必须按教材分开
    label: '进度统计算全部教材的合计（换教材后进度条还是另一本教材的）',
    file: 'src/utils/learn.ts',
    from: '  const targetId = textbookId || getActiveTextbookId(langId);\n  for (const book of getLangTextbooks(langId)) {\n    if (book.id !== targetId) continue;',
    to: '  const targetId = textbookId || getActiveTextbookId(langId);\n  for (const book of getLangTextbooks(langId)) {\n    /* MUT: 不按教材过滤 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ④ 推荐路径必须按教材过滤
    label: '推荐路径不按教材过滤（换了教材推荐的却是别的教材的课）',
    file: 'src/utils/learn.ts',
    from: '  const flat = book.levels.flatMap((lv) => lv.courses);',
    to: '  const flat = getLangTextbooks(langId).flatMap((b) => b.levels.flatMap((lv) => lv.courses)); /* MUT: 跨教材 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑤ 词汇队列必须按**单词书**过滤（背的是自己选的那本词书）
    label: '词汇队列不按单词书过滤（背的不是自己选的那本词书）',
    file: 'src/utils/learn.ts',
    from: '  const book = getLangWordBooks(langId).find((b) => b.id === targetId);',
    to: '  const book = getLangWordBooks(langId)[0]; /* MUT: 不按词书过滤 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑥ 课程页 Tab 必须按教材声明的模块渲染
    label: '课程页 Tab 不按教材模块渲染（教材不开放的模块也出现在 Tab 里）',
    file: 'src/pages/learnDetail/index.tsx',
    from: "  const openModules = found?.textbook.modules || (['words', 'grammar', 'listening', 'speaking'] as const);",
    to: "  const openModules = ['words', 'grammar', 'listening', 'speaking'] as const; /* MUT: 固定列表，不看教材声明 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑦ 写作判分必须看关键词命中
    label: '写作判分不看关键词命中（只写关键词也拿满分）',
    file: 'src/utils/learnDrills.ts',
    from: '  return Math.round(Math.min(100, (sim * 0.6 + kwRate * 0.4) * 100));',
    to: '  return Math.round(Math.min(100, sim * 100)); /* MUT: 不看关键词 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑧ 空句必须 0 分
    label: '写作没写也给分（空句被判高分）',
    file: 'src/utils/learnDrills.ts',
    from: "  const text = (answer || '').trim();\n  if (!text) return 0;",
    to: "  const text = (answer || '').trim();\n  if (!text) return 100; /* MUT: 空句也给分 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑨ 显式语法题必须被采用
    label: '显式语法题被忽略（新教材的语法退回无脑挖词填空）',
    file: 'src/utils/learnDrills.ts',
    from: '  if (course.grammar && course.grammar.length > 0) {',
    to: '  if (false && course.grammar && course.grammar.length > 0) { /* MUT: 忽略显式语法题 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑩ 模块 Tab 必须真的驱动界面
    label: '模块 Tab 不驱动界面（路径仍显示单词口径，选模块毫无变化）',
    file: 'src/pages/learn/index.tsx',
    from: `              const percent = moduleId === 'words'
                ? total > 0 ? Math.round((node.learned / total) * 100) : 0
                : node.modulePercent;`,
    to: `              const percent = total > 0 ? Math.round((node.learned / total) * 100) : 0; /* MUT: 模块不驱动路径 */`,
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑪ 「开始练该模块」必须带 ?module=
    label: '「开始练该模块」不带 ?module=（进课程页开错练习）',
    file: 'src/pages/learn/index.tsx',
    from: '    Taro.navigateTo({ url: `/pages/learnDetail/index?courseId=${course.id}&module=${moduleId}` }).catch(',
    to: '    Taro.navigateTo({ url: `/pages/learnDetail/index?courseId=${course.id}` }).catch( /* MUT: 不带 module */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑫ 模块级进度必须按模块算（不能所有模块都一样）
    label: '模块级进度不区分模块（所有模块共用单词口径）',
    file: 'src/utils/learn.ts',
    from: `    const percent = totalCourses ? Math.round((doneCourses / totalCourses) * 100) : 0;`,
    to: '    const percent = totalWords ? Math.round((learnedWords / totalWords) * 100) : 0; /* MUT: 不分模块 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑬ 存储层：必须能区分「没练过」与「练了 0 分」
    label: '旧数据里的 0 占位被当成练过（模块进度虚高）',
    file: 'src/utils/learn.ts',
    from: '  return (Object.keys(record) as DrillKind[]).filter((k) => !!MODULE_DRILL_KIND[k] && Number(record[k]) > 0);',
    to: '  return (Object.keys(record) as DrillKind[]).filter((k) => !!MODULE_DRILL_KIND[k] && Number(record[k]) >= 0); /* MUT: 0 分也算没练 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑭ addDrillResult 不能预填占位 0（否则"练过"判定失真）
    label: '不记录「练过」标记（0 分的练习被当成没练）',
    file: 'src/utils/learn.ts',
    from: '  done.add(kind);',
    to: '  /* MUT: 不记录练过标记 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑮ 词汇页必须能切语种
    label: '词汇页不能切语种（进错语种只能退回重进）',
    file: 'src/pages/learnWords/index.tsx',
    from: `  const handleLangChange = (id: LearnLangId) => {
    if (id === langId) return;`,
    to: `  const handleLangChange = (id: LearnLangId) => {
    if (id === langId) return;
    if (id !== langId) return; /* MUT: 切不动 */`,
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑯ 课程页返回兜底必须回学习页
    label: '课程页返回兜底回「我的」（把用户甩到跟语言学习无关的页面）',
    file: 'src/pages/learnDetail/index.tsx',
    from: `      Taro.reLaunch({ url: '/pages/learn/index' }).catch((err) =>
        console.warn('[LearnDetail] back failed:', err)
      );`,
    to: `      Taro.switchTab({ url: '/pages/mine/index' }).catch((err) =>
        console.warn('[LearnDetail] back failed:', err)
      ); /* MUT: 回「我的」 */`,
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑰ 词汇页返回兜底必须回学习页（不是晨报首页）
    label: '词汇页返回失败兜底回晨报首页（跟语言学习无关）',
    file: 'src/pages/learnWords/index.tsx',
    from: "      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/learn/index' }));",
    to: "      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' })); /* MUT: 回晨报首页 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑱ 单词书选择必须落盘
    label: '单词书选择不落盘（刷新后回到默认词书）',
    file: 'src/utils/learn.ts',
    from: '  store.activeWordBook = { ...(store.activeWordBook || {}), [langId]: wordBookId };',
    to: '  /* MUT: 不落盘 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑲ 单词书选择必须每语种各存一份
    label: '单词书选择存成全局一份（英语选了会把日语也改掉）',
    file: 'src/utils/learn.ts',
    from: '  store.activeWordBook = { ...(store.activeWordBook || {}), [langId]: wordBookId };',
    to: "  store.activeWordBook = { ...(store.activeWordBook || {}), ['en']: wordBookId }; /* MUT: 全局一份 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑳ 单词模块进度必须按词书算
    label: '单词模块进度不按词书算（换词书后进度还是别的词表的）',
    file: 'src/utils/learn.ts',
    from: '      const stats = getWordBookStats(langId);',
    to: '      const stats = { total: 0, learned: 0, mastered: 0, due: 0, unseen: 0 }; /* MUT: 不按词书算 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉑ 词汇页点单词书 Tab 必须真的换
    label: '词汇页点单词书 Tab 不换（点了还是原来那本）',
    file: 'src/pages/learnWords/index.tsx',
    from: '    if (!setActiveWordBook(langId, id)) return;',
    to: '    /* MUT: 点了不换 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉒ 词汇页必须渲染出单词书 Tab
    label: '词汇页不渲染单词书 Tab（无处切词书）',
    file: 'src/pages/learnWords/index.tsx',
    from: '{wordBooks.length > 1 ? (',
    to: '{false && wordBooks.length > 1 ? (',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉓ 复习池必须跨词书
    label: '复习池不跨词书（换词书后到期的词被丢掉）',
    file: 'src/utils/learn.ts',
    from: '    for (const item of allWords) {\n      if (item.courseId) courseOf[item.word.id] = item.courseId;\n      const st = srs[item.word.id];\n      if (!st) continue;',
    to: '    for (const item of bookWords) { /* MUT: 复习池不跨词书 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉔ 队列必须按用户设置的每日新词量发
    label: '队列忽略用户设置的每日新词量（用硬编码 12）',
    file: 'src/utils/learn.ts',
    from: '    const newQuota = Math.max(0, getDailyNewLimit() - usedNew);',
    to: '    const newQuota = Math.max(0, DAILY_NEW_LIMIT - usedNew); /* MUT: 忽略用户设置 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉕ 错词本必须跨词书
    label: '错词本只扫当前词书（换书后错词消失）',
    file: 'src/utils/learn.ts',
    from: '  for (const item of getAllLangWords(langId)) {',
    to: '  for (const item of getWordBookWords(langId)) { /* MUT: 只扫当前词书 */',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ㉖ 错词本判据必须是「最近一次评忘了」，不能是 lapses
    label: '错词本把 lapses>0 当判据（练会了也出不去）',
    file: 'src/utils/learn.ts',
    from: "    if (!st || st.lastGrade !== 'forgot') continue;",
    to: "    if (!st || (st.lapses || 0) <= 0) continue; /* MUT: 判据错了 */",
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  }
];
