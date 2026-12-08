/**
 * P1 批次门禁的变异用例（2026-12-05）
 *
 * fix/p1-trade 与 fix/p1-search 各新增一条门禁，但分支内没有配反向变异。
 * 这里各补一条：把已知缺陷改回去，对应门禁必须变红，否则断言就是没有判别力的假绿。
 * 所有变异只临时改源码，mutation-verify 会逐字节恢复。
 */
export default [
  {
    label: '搜索定位：定位后不再滚动到目标条目',
    file: 'src/hooks/useSearchFocusLocate.ts',
    from: 'scrollToFocus(focus.id)',
    to: "scrollToFocus('')",
    cmd: 'node .tools/verify-search-jump.mjs'
  },
  {
    label: '交易页：标题重新承诺「下单」',
    file: 'src/pages/trade/index.config.ts',
    from: "navigationBarTitleText: '行情与测算'",
    to: "navigationBarTitleText: '行情与下单'",
    cmd: 'node .tools/verify-trade-honesty.mjs'
  },
  {
    label: '交易页：删掉用户可见的只读边界标注',
    file: 'src/pages/trade/index.tsx',
    from: "        <View className={styles.readonlyNote}>\n          <Text>{t('trade.readonlyNote')}</Text>\n        </View>",
    to: '',
    cmd: 'node .tools/verify-trade-honesty.mjs'
  },
  {
    // 2026-12-08 五项核查 ①：把「按报价货币判」改回「按 symbol 前缀判」——
    // 这正是 XAUUSD 1 手 100 点算出 +0.26、仓位 3776 手的根因。T6/T8/T11 必须红。
    label: '行情测算：每点价值改回 symbol 前缀判（XAUUSD 变成 perLot/price）',
    file: 'src/utils/marketSim.ts',
    from: "  if (def.quoteCurrency === 'USD') return perLot;\n  if (!(price > 0)) return NaN;\n  return perLot / price;",
    to: "  if (def.baseCurrency === 'USD') return perLot; /* MUT: 旧判据 */\n  if (!(price > 0)) return NaN;\n  return perLot / price;",
    cmd: 'node .tools/verify-trade-honesty.mjs'
  },
  {
    // 风险回报比：删掉「止损=开仓」分支 ⇒ 除以 0 得到 Infinity，页面会把它当正常比值显示。
    label: '行情测算：止损=开仓不再单独判（RR 变成 Infinity）',
    file: 'src/utils/marketSim.ts',
    from: "  if (risk <= 1e-12) return { rr: null, issue: 'sl-equals-entry' };",
    to: "  /* MUT: 不区分止损=开仓 */",
    cmd: 'node .tools/verify-trade-honesty.mjs'
  },
  {
    // 非法价格：去掉计算器对 0/负数的拦截 ⇒ 又回到「0 当开仓价照算」的行为。
    label: '行情测算：非法价格不再拦截（0 当开仓价照算）',
    file: 'src/utils/marketSim.ts',
    from: "  if (hasInvalidPrice(entry, target, sl)) return { rr: null, issue: 'invalid-price' };",
    to: "  /* MUT: 不拦非法价格 */",
    cmd: 'node .tools/verify-trade-honesty.mjs'
  }
];
