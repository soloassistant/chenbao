/**
 * 变异用例：证明「主干流程」门禁**有判别力**（2026-11-27）。
 *
 * 这条门禁守的是「流程不许断」——如果它只会数节点，那把边删了它也不会红。
 * 三条变异分别对应：断点被删、tab 标记被摘、路由指向不存在的页。
 */
export default [
  {
    // 断点回归：购物清单 → 账本 这条边被删（用户记完一笔又回不去了）
    label: '删掉「购物清单 → 账本」的边',
    file: 'src/utils/flowMap.ts',
    from: "  E('shopping', 'ledger'),",
    to: "  // MUT: 断点被删\n  // E('shopping', 'ledger'),",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // tab 标记被摘：library 是 tabBar 页，少了 tab 标记就会用 navigateTo 跳 tab 页
    // ⇒ 小程序端直接跳不过去
    label: '摘掉 library 的 tab 标记',
    file: 'src/utils/flowMap.ts',
    from: "N('library', '/pages/library/index', 'today', 'flow.node.library', true)",
    to: "N('library', '/pages/library/index', 'today', 'flow.node.library') /* MUT */",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 路由指向不存在的页：流程图里的节点必须是 app.config.ts 里真实注册的路由
    label: '把 report 的路由改成不存在的页',
    file: 'src/utils/flowMap.ts',
    from: "N('report', '/pages/report/index', 'review', 'flow.node.report')",
    to: "N('report', '/pages/reportX/index', 'review', 'flow.node.report') /* MUT */",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 参数被摘掉（2026-11-28）：learn → learnDetail 必须带 courseId，
    // 缺了目标页就进「课程缺失」空页 —— 边还在，但目的地是空的。
    label: '摘掉「学习 → 课程详情」边的 courseId 参数要求',
    file: 'src/utils/flowMap.ts',
    from: "E('learn', 'learnDetail', { requires: ['courseId'] })",
    to: "E('learn', 'learnDetail') /* MUT: 缺 courseId */",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 2026-12-10：学习页删掉「接下来」块后改为**自实现跳转**（不再渲染组件），
    // 聚合断言随之改成「渲染组件 **或** 源码含全部出边目标路由」。
    // 这条变异把 learn → report 的真实入口摘掉，用来证明新口径**没有放水**：
    // 少实现一条出边，聚合断言必须变红（边级 ③ 同时也会红）。
    // 注：原用例「学习页不再把 courseId 交给「接下来」」随块删除已不再适用，故替换。
    label: '删掉学习页「我的报告」的真实入口（learn → report 断头）',
    file: 'src/pages/learn/index.tsx',
    from: "onClick={() => Taro.navigateTo({ url: '/pages/report/index' }).catch(() => {})}",
    to: "onClick={() => { /* MUT: 我的报告入口被删 */ }}",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 小程序端回路被摘（2026-11-28）：learnCommunity 只剩 H5 能回学习，
    // weapp 端这页变成断头页。
    label: '摘掉 learnCommunity 的「接下来」（小程序端会没回路）',
    file: 'src/pages/learnCommunity/index.tsx',
    from: "<FlowNextSteps from='learnCommunity' compact />",
    to: '{/* MUT: 摘掉 */}',
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 2026-12-10（全站「接下来」走查）：assistant 的「回晨报」边删掉后，它成了终点页。
    // 这条变异把它的**终点声明**删掉 —— 门禁必须红（否则「删光出边」就成了合法操作，
    // 以后任何页面漏接出边都能靠删边糊过去）。
    label: '删掉 assistant 的终点页声明（出边已 0，断言必须红）',
    file: 'src/utils/flowMap.ts',
    from: "  assistant: 'AI 对话是一个终点：排班/记账方案在对话内落地，离开就是返回（SubPageHeader / 系统返回）',",
    to: "  /* MUT: 终点声明被删 */",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 反向：声明成终点页却又有出边 ⇒ 说明它是中间页，声明写错了，必须红。
    label: '给已声明为终点的 assistant 接回一条出边',
    file: 'src/utils/flowMap.ts',
    from: "  E('notify', 'briefing'),",
    to: "  E('assistant', 'briefing'), /* MUT */\n  E('notify', 'briefing'),",
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 热点页：页尾「接下来」块已删，唯一真出口是页首那行「学习 ›」。
    // 把它删掉 ⇒ 边 library → learn 跳不动 + 接入面掉一条，门禁必须红
    // （证明这行是真入口，不是靠组件把断言糊绿的）。
    label: '删掉热点页页首的「去学习」入口（library → learn 断头）',
    file: 'src/pages/library/index.tsx',
    from: "onClick={() => Taro.switchTab({ url: '/pages/learn/index' })}",
    to: 'onClick={() => { /* MUT: 去学习入口被删 */ }}',
    cmd: 'node .tools/verify-flow-links.mjs'
  },
  {
    // 2026-12-10（「我的」页与偏好设置归并）：设置块全部搬进 prefs 后，「我的」页
    // 只剩这一行门通向设置。把页内跳转删掉 ⇒ 图上的 mine → prefs 变成"画了跳不动"，
    // 门禁必须红。这条变异守的是「入口真的在页面上」，不是"图上加一条边就算数"。
    label: '删掉「我的 → 偏好设置」的页内跳转（mine → prefs 断头）',
    file: 'src/pages/mine/index.tsx',
    from: "    Taro.navigateTo({ url: '/pages/prefs/index' }).catch((err) => {\n      console.error('[MinePage] open prefs failed:', err);\n    });",
    to: "    /* MUT: 偏好设置入口的跳转被删 */",
    cmd: 'node .tools/verify-flow-links.mjs'
  }
];
