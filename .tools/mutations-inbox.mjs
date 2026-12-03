// 变异用例：收件箱三条 P0/P1 修复 + UI 回归（2026-12-03）
// harness: .tools/verify-inbox.mjs
// 每个 from 都必须在目标文件里**正好出现一次**（工具会断言）。
export default [
  {
    label: '账单转存回到「页面写死订阅分类」',
    file: 'src/pages/inbox/index.tsx',
    from: '          apiLedgerAddBill({',
    to: "          apiLedgerAdd({ categoryId: 'cat_subscription',",
    cmd: 'node .tools/verify-inbox.mjs'
  },
  {
    label: '冲突检测回到只在挂载时拉一次简报（useDidShow 摘掉）',
    file: 'src/pages/inbox/index.tsx',
    from: '  useDidShow(() => {',
    to: '  setTimeout(() => {',
    cmd: 'node .tools/verify-inbox.mjs'
  },
  {
    label: '截图读取失败回到静默（返回的 failed 恒为 0）',
    file: 'src/pages/inbox/index.tsx',
    from: '    return { list: out, failed };',
    to: '    return { list: out, failed: 0 };',
    cmd: 'node .tools/verify-inbox.mjs'
  },
  {
    label: '账单转存部分失败时又清空整块（失败项无法重试）',
    file: 'src/pages/inbox/index.tsx',
    from: '      setBills(failed);',
    to: '      setBills([]);',
    cmd: 'node .tools/verify-inbox.mjs'
  },
  {
    label: '勾选框命中区退回 20px（误触风险回来）',
    file: 'src/pages/inbox/index.module.scss',
    from: '  width: 44PX;\n  height: 44PX;',
    to: '  width: 40rpx;\n  height: 40rpx;',
    cmd: 'node .tools/verify-inbox.mjs'
  }
];
