/**
 * 变异用例：证明「购物清单 → 记账」的接线**有判别力**（2026-11-27）。
 *
 * 这条链路的三个要害（金额问用户实际成交价 / 分类与方向正确 / 真的写进账本），
 * 任何一条写错，用户的账都会错，而页面**不会报错** ⇒ 只能靠行为级断言守。
 */
export default [
  {
    // 金额不按用户填的实际成交价入账 ⇒ 记的是心理价位/比价最低价，账不是真实消费
    label: '记一笔的金额用目标价兜底（不问用户实际成交价）',
    file: 'src/pages/shopping/index.tsx',
    from: 'await writeExpense(item, parsed.price, parsed.platform);',
    to: 'await writeExpense(item, Number(item.targetPrice || 0), parsed.platform); /* MUT */',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 分类写错 ⇒ 记到别的类里（月度分类统计错乱）
    label: '记一笔的分类改成「餐饮」而不是「购物」',
    file: 'src/pages/shopping/index.tsx',
    from: "const LEDGER_CATEGORY_SHOPPING = 'cat_shopping';",
    to: "const LEDGER_CATEGORY_SHOPPING = 'cat_food'; /* MUT */",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // 方向写错 ⇒ 支出记成收入（月度收支出现荒谬抵消）
    label: '记一笔的方向改成收入（支出被记成收入）',
    file: 'src/pages/shopping/index.tsx',
    from: "      kind: 'expense',",
    to: "      kind: 'income', /* MUT */",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  }
];
