// 变异用例：证明 verify-weather-view.mjs 的断言有判别力。
//
// 每条把「已修好的写法」改回「有缺陷的写法」，
// `node .tools/verify-weather-view.mjs` 必须由 PASS 变 FAIL。
// 改不红 = 门禁是假绿的。
//
// 覆盖这次修的四类问题：
//   ① 图标写死（下雪也显示晴间多云）
//   ② 英文文案回退中文（数据层拼死中文的老问题）
//   ③ 穿衣建议不分档 / 有雨不提示带伞
//   ④ 城市不随请求带（微信端永远北京）/ 过期天气隐瞒 stale
export default [
  {
    label: '图标退回写死的 🌤（晴天也显示晴间多云，与文字矛盾）',
    file: 'src/utils/weatherView.ts',
    from: "  return meta(code)?.icon || '🌤';",
    to: "  return '🌤';",
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '天气现象名英文模式回退中文（英文界面出「晴/多云」）',
    file: 'src/utils/weatherView.ts',
    from: "  return lang === 'en' ? m.en : m.zh;",
    to: '  return m.zh;',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '旧数据（只有 text）不再回退，直接返回空串（老缓存显示空天气行）',
    file: 'src/utils/weatherView.ts',
    from: "    return (w.text || '').trim();",
    to: "    return '';",
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '降水 0% 也渲染（英文把 rain 挤到第二行，且是无信息量的噪音）',
    file: 'src/utils/weatherView.ts',
    from: '    if (precip != null && precip > 0) bits.push(`${precip}% rain`);',
    to: '    if (precip != null) bits.push(`${precip}% rain`);',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '穿衣建议不分档，永远给最热那一档（0°C 也推荐短袖短裤）',
    file: 'src/utils/weatherView.ts',
    from: '  const at = idx >= 0 ? idx : DRESS_BANDS.length - 1;',
    to: '  const at = 0;',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '降水类天气不提示带伞（下雨天穿衣建议里没有「带伞」）',
    file: 'src/utils/weatherView.ts',
    from: '  if (isWet || (precip != null && precip >= 50)) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '同源接口的 stale 不再透传（隔夜缓存冒充实时天气）',
    file: 'src/services/cloud.ts',
    from: '      if (p && p.weather) return { ...p.weather, stale: p.stale === true }',
    to: '      if (p && p.weather) return p.weather',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '晨报请求不再带用户城市（微信端没有行程就永远取北京天气）',
    file: 'src/services/api.ts',
    from: "  return callFunction<Briefing>('getBriefing', city ? { city } : undefined).then(normalizeBriefingIds);",
    to: "  return callFunction<Briefing>('getBriefing').then(normalizeBriefingIds);",
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '详情缺温度的天不再跳过（缺失被 Math.round(null) 补成 0°C）',
    file: 'src/utils/weatherDetail.ts',
    from: '    if (typeof max !== \'number\' || typeof min !== \'number\') continue;',
    to: '    if (false) continue;',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '降水判定阈值失效（「哪几天要带伞」永远是空）',
    file: 'src/utils/weatherDetail.ts',
    from: '  return list.filter((d) => (d.precipProb != null && d.precipProb >= threshold) || (d.precipSum != null && d.precipSum > 0));',
    to: '  return list.filter((d) => d.precipProb != null && d.precipProb >= 101);',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '全干时摘要不再明说「暂无降水」（含糊成「天气不错」）',
    file: 'src/utils/weatherDetail.ts',
    from: "  if (rainy.length === 0) return '未来 15 天暂无降水';",
    to: "  if (rainy.length === 0) return '天气不错';",
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '「今天」那一行被写成「明天」（日期标签整体错位一天）',
    file: 'src/utils/weatherDetail.ts',
    from: "  if (index === 0) return lang === 'en' ? 'Today' : '今天';",
    to: "  if (index === 0) return lang === 'en' ? 'Today' : '明天';",
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '英文界面日期标签回退中文（Today/Sat 变成今天/周六）',
    file: 'src/utils/weatherDetail.ts',
    from: '  return (lang === \'en\' ? en : zh)[w];',
    to: '  return zh[w];',
    cmd: 'node .tools/verify-weather-view.mjs'
  },
  {
    label: '非法日期不再回退，直接把 NaN 那行丢给界面',
    file: 'src/utils/weatherDetail.ts',
    from: '  if (w < 0) return date;',
    to: "  if (w < 0) return 'NaN';",
    cmd: 'node .tools/verify-weather-view.mjs'
  }
];
