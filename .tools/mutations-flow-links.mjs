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
  }
];
