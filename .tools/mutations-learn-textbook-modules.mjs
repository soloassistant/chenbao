/**
 * mutations-learn-textbook-modules.mjs —— 证明「教材 + 模块」门禁
 * （.tools/verify-learn-textbook-modules.mjs）**有判别力**（2026-12-02）。
 *
 * 契约同族里的 mutations-*.mjs：
 *   · 从正例出现一次（锚点必须唯一，改 case 的 from，别猜）；
 *   · 目标文件无未提交改动（由 .tools/mutation-verify.mjs 强制）；
 *   · 基线绿（干净态跑一次门禁必须退出码 0）。
 *
 * 每条对应本轮修的一个判据（改坏就红）：
 *   ① 教材选择不落盘                ⇒ 刷新后回到默认教材（选了等于没选）
 *   ② 教材选择存成全局一份           ⇒ 英语选进阶会把日语也改成进阶（串台）
 *   ③ 进度统计算全部教材的合计       ⇒ 换教材后进度条还是另一本教材的
 *   ④ 推荐路径不按教材过滤           ⇒ 换了教材推荐的却是别的教材的课
 *   ⑤ 词汇队列不按教材过滤           ⇒ 背的不是自己选的那本教材
 *   ⑥ 课程页 Tab 不按教材模块渲染     ⇒ 教材不开放的模块也出现在 Tab 里
 *   ⑦ 写作判分不看关键词命中         ⇒ 只写关键词也拿满分
 *   ⑧ 写作没写也给分                 ⇒ 空句被判高分
 *   ⑨ 显式语法题被忽略               ⇒ 新教材的语法退回无脑挖词填空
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
    // ⑤ 词汇队列必须按教材过滤
    label: '词汇队列不按教材过滤（背的不是自己选的那本教材）',
    file: 'src/utils/learn.ts',
    from: '    for (const book of getLangTextbooks(langId)) {\n      if (book.id !== targetId) continue;\n      for (const level of book.levels) {',
    to: '    for (const book of getLangTextbooks(langId)) {\n      /* MUT: 不按教材过滤 */\n      for (const level of book.levels) {',
    cmd: 'node .tools/verify-learn-textbook-modules.mjs'
  },
  {
    // ⑥ 课程页 Tab 必须按教材声明的模块渲染
    label: '课程页 Tab 不按教材模块渲染（教材不开放的模块也出现在 Tab 里）',
    file: 'src/pages/learnDetail/index.tsx',
    from: "  const openModules = found?.textbook.modules || (['words', 'grammar', 'listening', 'speaking'] as const);",
    to: "  const openModules = ['words', 'grammar', 'writing', 'listening', 'speaking'] as const; /* MUT: 不看教材声明 */",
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
  }
];
