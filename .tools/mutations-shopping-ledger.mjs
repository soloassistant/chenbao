/**
 * 变异用例：证明「购物清单 → 记账」的接线**有判别力**（2026-11-27）。
 *
 * 这条链路的三个要害（金额取最低价 / 分类与方向正确 / 只在已买时出现），
 * 任何一条写错，用户的账都会错，而页面**不会报错** ⇒ 只能靠行为级断言守。
 */
export default [
  {
    // 金额按最高价记 ⇒ 用户的账虚高（"省下来的"反而记成最贵的）
    label: '记一笔的金额取最高比价（不是最低价）',
    file: 'src/pages/shopping/index.tsx',
    from: 'const amount = prices.length > 0 ? Math.min(...prices) : Number(item.targetPrice || 0);',
    to: 'const amount = prices.length > 0 ? Math.max(...prices) : Number(item.targetPrice || 0); /* MUT */',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 分类写错 ⇒ 记到别的类里（月度分类统计错乱），或方向错 ⇒ addEntry 直接拒
    label: '记一笔的分类改成「餐饮」而不是「购物」',
    file: 'src/pages/shopping/index.tsx',
    from: "const LEDGER_CATEGORY_SHOPPING = 'cat_shopping';",
    to: "const LEDGER_CATEGORY_SHOPPING = 'cat_food'; /* MUT */",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 根本不写账本 ⇒ 点了"记一笔"没反应
    label: '记一笔不写账本（点了没反应）',
    file: 'src/pages/shopping/index.tsx',
    from: '    const entry = await apiLedgerAdd({',
    to: '    const entry = null as Awaited<ReturnType<typeof apiLedgerAdd>>; /* MUT */
    if (entry) await apiLedgerAdd({',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  }
];
