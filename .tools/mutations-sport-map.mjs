/**
 * 变异用例：证明 verify-sport-map.mjs 的断言有判别力。
 *
 * 每条把「已修好的写法」改回「有缺陷的写法 / 常见的偷懒写法」，
 * `node .tools/verify-sport-map.mjs` 必须由 PASS 变 FAIL。
 * 改不红 = 门禁是假绿的。
 */
export default [
  {
    label: '合计改成「把三个分类相加」（分类口径变时合计会跟着错）',
    file: 'src/data/sport.ts',
    from: `  const total = weeklyStat(runs, now);`,
    to: `  const total = { start, km: byType.run.km + byType.ride.km, count: byType.run.count + byType.ride.count };`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: '骑行也用配速当主指标（拿两把尺子量同一件事）',
    file: 'src/data/sport.ts',
    from: `  if (r.type === 'ride') {
    return { kind: 'speed', value: speedKmh(r.distanceM, r.durationSec), steps, cadence };
  }`,
    to: `  if (r.type === 'ride') {
    return { kind: 'pace', value: paceSecPerKm(r.distanceM, r.durationSec), steps, cadence };
  }`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: '没有步数时按距离估步数（把「没记录」伪装成「记录过」）',
    file: 'src/data/sport.ts',
    from: `  const steps = Number.isFinite(r.steps) && r.steps && r.steps > 0 ? r.steps : null;`,
    to: `  const steps = Number.isFinite(r.steps) && r.steps && r.steps > 0 ? r.steps : Math.round(r.distanceM / 0.7);`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: 'capability 未知态放开（没拿到服务端结论就当可用）',
    file: 'src/services/capabilities.ts',
    from: `  if (ent.source === 'unavailable') return { state: 'unknown', reason: 'entitlement-unavailable' };`,
    to: `  if (ent.source === 'unavailable') return { state: 'allowed', reason: 'pro-active' };`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: 'AI 提示词把经纬度一起发出去',
    file: 'src/utils/sportReviewPrompt.ts',
    from: `    '每公里分段：',`,
    to: `    '起点坐标：' + (record.samples[0] && record.samples[0].lat),
    '每公里分段：',`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: 'GPX 少于一秒也收（单点也画线）',
    file: 'src/utils/trackImport.ts',
    from: `  if (points.length < MIN_POINTS) return { ok: false, reason: 'too-few-points' };`,
    to: `  if (points.length < 1) return { ok: false, reason: 'too-few-points' };`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: '地图把单点也当成轨迹（画一条假线）',
    file: 'src/components/SportMap/geo.ts',
    from: `  if (!coords || coords.length < 2) return null;`,
    to: `  if (!coords || coords.length < 1) return null;`,
    cmd: 'node .tools/verify-sport-map.mjs'
  },
  {
    label: '页面绕开 capability 自己判会员',
    file: 'src/pages/sport/index.tsx',
    from: `  const aiCap = useCapability('sport.aiReview');`,
    to: `  const aiCap = useCapability('sport.aiReview');\n  const __probe = hasProEntitlement();`,
    cmd: 'node .tools/verify-sport-map.mjs'
  }
];
