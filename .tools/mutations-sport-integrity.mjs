// 变异用例：证明 verify-sport-integrity.mjs 的断言有判别力。
//
// 每条把「已修的写法」改回「有缺陷的写法」，
// `node .tools/verify-sport-integrity.mjs` 必须由 PASS 变 FAIL。
// 改不红 = 门禁是假绿的。
//
// 三条缺陷对应三条变异：
//   ① 卸载残段路径漏扣「进行中」的暂停（时长凭空多出暂停时长）
//   ② 首页副标题把「距离未知」说成「0.00 公里」
//   ③ 两条落库路径的距离口径不一致（distanceKnown / source 分叉）
export default [
  {
    label: '卸载残段路径漏扣「进行中」的暂停（暂停 5 分钟再离开 ⇒ 时长多 5 分钟）',
    file: 'src/data/sport.ts',
    // 把 activeElapsedSec 的「进行中暂停」参数从 pausedAt 改成 0
    // ⇒ 时长里不再扣当前这段暂停（正是缺陷①的根因）。
    from: 'const durationSec = activeElapsedSec(d.startedAt, d.endedAt, d.pausedTotalMs, d.pausedAt);',
    to: 'const durationSec = activeElapsedSec(d.startedAt, d.endedAt, d.pausedTotalMs, 0);',
    cmd: 'node .tools/verify-sport-integrity.mjs'
  },
  {
    label: '距离可信退回「距离 > 0」（拿到定位但原地没动 ⇒ 被误判成距离未知）',
    file: 'src/data/sport.ts',
    from: 'const distanceKnown = d.geoOk === true;',
    to: 'const distanceKnown = d.distanceM > 0;',
    cmd: 'node .tools/verify-sport-integrity.mjs'
  },
  {
    label: '首页副标题退回把距离未知的记录说成 0.00 公里',
    file: 'src/pages/sport/index.tsx',
    from: `        : lastSummary.kind === 'distance'
          ? t('sport.subLatest', { km: formatKm(lastSummary.distanceM), when: lastWhen })`,
    to: `        : lastSummary.kind === 'distance'
          ? t('sport.subLatest', { km: formatKm(lastRun.distanceM), when: lastWhen })
          : lastSummary.kind === 'unknown'
            ? t('sport.subLatest', { km: formatKm(lastRun.distanceM), when: lastWhen })`,
    cmd: 'node .tools/verify-sport-integrity.mjs'
  },
  {
    label: '详情页大号距离退回对「距离未知」也显示 0.00 公里',
    file: 'src/pages/sport/index.tsx',
    from: `              <Text className={styles.distBig}>
                {detail.distanceKnown ? formatKm(detail.distanceM) : '—'}
              </Text>`,
    to: `              <Text className={styles.distBig}>
                {formatKm(detail.distanceM)}
              </Text>`,
    cmd: 'node .tools/verify-sport-integrity.mjs'
  }
];
