/**
 * mutations-briefing-density.mjs —— 证明 verify-briefing-density.mjs 有判别力。
 *
 * 三条都对应 A-01 明确要防的回潮：
 *   ① 账本卡重新挂回晨报（首屏又变 8 域）
 *   ② 页尾目录加回账本出口（10 行目录的起点）
 *   ③ 今天条数退回「只算日程」（同屏数字再次打架）
 */
export default [
  {
    label: '账本卡重新挂回晨报',
    file: 'src/pages/briefing/index.tsx',
    from: "<Text className={styles.sectionTitle}>{t('briefing.sectionIntel')}</Text>",
    to: "<Text className={styles.sectionTitle}>{t('briefing.sectionLedger')}</Text>",
    cmd: 'node .tools/verify-briefing-density.mjs'
  },
  {
    label: '页尾目录加回账本出口',
    file: 'src/utils/flowMap.ts',
    from: "  E('briefing', 'calendar'),\n",
    to: "  E('briefing', 'calendar'),\n  E('briefing', 'ledger'),\n",
    cmd: 'node .tools/verify-briefing-density.mjs'
  },
  {
    label: '今天条数退回只算日程',
    file: 'src/pages/briefing/index.tsx',
    from: "<Text className={styles.date}>· {t('briefing.todayCountLine', { n: todayTotalCount })}</Text>",
    to: "<Text className={styles.date}>· {t('briefing.todayCountLine', { n: todaySchedule.length })}</Text>",
    cmd: 'node .tools/verify-briefing-density.mjs'
  }
];
