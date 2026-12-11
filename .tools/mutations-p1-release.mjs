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
  }
];
