/**
 * mutations-travel.mjs —— 证明 verify-travel.mjs 有判别力（2026-11-20）。
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标必须先提交 / 恢复后字节级一致。
 *
 * 挑选原则：每条变异都必须**真的打掉**对应断言才有用。
 * 只变异静态组能抓到的部分 —— CI（checks 工作流）不构建 dist，浏览器组在 CI 上是 SKIP，
 * 靠它抓的变异在 CI 里等于没抓（会变成「not caught」的假红）。
 *
 * 2026-12-10：本文件所有用例统一跑 `--no-browser`。
 *   理由与上面同一条：CI 的 checks 不构建 dist ⇒ `verify-travel` 在 CI 里本来就是静态组；
 *   变异再逐条起 Chrome 跑 B/C 组（每次约 2 分钟 × 19 条）不增加任何判别力，
 *   只会让「改完就跑一遍变异」这件事变得没人愿意做。
 */
export default [
  {
    // 合计不再等于分项之和 ⇒ 用户看到的"合计"与明细对不上（预算表最基本的自洽）
    label: '预算合计不再等于分项之和',
    file: 'src/utils/travelPlan.ts',
    from: '  const total = raw.reduce((sum, line) => sum + (line.amount ?? 0), 0);',
    to: '  const total = raw.reduce((sum, line) => sum + (line.amount ?? 0), 0) + 1;',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 未选出发地时把大交通写成 0 ⇒ 页面上"大交通 ¥0"会被读成"不用花钱"
    label: '未选出发地时把大交通写成 0（冒充免费）',
    file: 'src/utils/travelPlan.ts',
    from: '      amount: transport ? transport.roundTrip * p : null,',
    to: '      amount: transport ? transport.roundTrip * p : 0,',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 风险不再按等级排序 ⇒ 头号风险沉到列表中间，用户看不到真正要紧的那条
    label: '风险矩阵不再按等级排序',
    file: 'src/utils/travelPlan.ts',
    from: '    const d = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level];\n    return d !== 0 ? d : a.id.localeCompare(b.id);',
    to: '    return a.id.localeCompare(b.id);',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 把易变的票价写进事实库 ⇒ 用户拿旧票价做决定（页面还写着"请自行核实"）
    label: '事实库写死票价（易变信息进代码）',
    file: 'src/data/travelDestinations.ts',
    from: '    ticketDaily: 100,',
    to: '    ticketDaily: 100,\n    ticketPrice: 100,',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 命中区 mixin 被删 ⇒ 可点元素回落到 22 CSS px（这正是全站 515/790 <44px 的成因）
    label: '删掉 chip 的命中区 mixin',
    file: 'src/pages/travel/index.module.scss',
    from: '.chip {\n  @include hit-expand-min(44PX);',
    to: '.chip {',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 英文词典漏一个键 ⇒ 英文界面直接显示键名原文
    // 2026-12-03：锚点改到 language.en.ts —— 英文词典已从 language.ts 拆出，
    // 旧锚点在拆分后 0 次命中，变异会以「锚点找不到」本身失败（假红）。
    label: '英文词典漏键',
    file: 'src/store/language.en.ts',
    from: "  'travel.copyFailed': 'Copy failed, please retry'",
    to: "  'travel.copyFailedX': 'Copy failed, please retry'",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 页面绕过 pick() 直接取中文那半 ⇒ 英文模式整页露中文（事实库/引擎本来是成对的）
    label: '页面绕过 pick() 直接取 *Zh',
    file: 'src/pages/travel/index.tsx',
    from: 'pick(topRisk.titleZh, topRisk.titleEn)',
    to: 'topRisk.titleZh',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 出发城市英文名表少一项 ⇒ 那个城市在英文界面露出中文地名
    label: '出发城市英文名表缺一项',
    file: 'src/data/travelDestinations.ts',
    from: "  西安: \"Xi'an\"",
    to: "  西安: ''",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 英文导出文本里用中文地名 ⇒ 复制/分享出去的方案露中文
    label: '英文导出文本用中文出发地名',
    file: 'src/utils/travelPlan.ts',
    from: "${plan.originCity ? originCityEn(plan.originCity) : 'not set'}",
    to: "${plan.originCity ?? 'not set'}",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 2026-11-20 合并 WorkBuddy 版（release/travel-live）带进来的两条：
    // ① 删掉「行程为规则生成」的声明 ⇒ 逐日行程会被读成实时攻略（诚实边界塌了）
    label: '删掉「行程为规则生成」声明（变成冒充实时攻略）',
    file: 'src/pages/travel/index.tsx',
    from: "          <Text className={styles.conclusionNote}>{t('travel.disclaimer')}</Text>\n",
    to: '',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 出发日期不做逐字段回比 ⇒ 2026-02-30 被 Date 静默进位成 3 月 2 日，
    // 用户填的日期与日历里写入的日期不是同一天（2026-12-03 修的缺陷的回归锚点）
    label: '出发日期不做严格校验（2 月 30 日被静默进位）',
    file: 'src/utils/travelPlan.ts',
    from: '  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;',
    to: '',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 去重失效 ⇒ 连点两次「加入日历」，日历里出现两套一样的事件
    label: '加入日历不再判重（连点写两遍）',
    file: 'src/utils/travelPlan.ts',
    from: '    if (seen.has(key)) return;',
    to: '    if (seen.has(key) && false) return;',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 清单不再按目的地隔离 ⇒ 勾选全写进同一个键，换目的地后两趟进度串成一份
    label: '清单勾选不按目的地隔离（换目的地串进度）',
    file: 'src/utils/travelPlan.ts',
    from: '  const next: ChecklistState = { ...state, [destId]: { ...merged, [itemId]: !merged[itemId] } };',
    to: "  const next: ChecklistState = { ...state, __shared__: { ...merged, [itemId]: !merged[itemId] } };",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 2026-12-10 重挂：示意图那套已被实拍替换（原文锚点消失，变异长期空转）。
    // 现在守的是「卡片上必须有作者署名」—— 删掉它，页面就变成一张没署名的图。
    label: '实拍卡片删掉作者署名（只剩图注）',
    file: 'src/pages/travel/index.tsx',
    from: "                  ? `${pick(photo.captionZh, photo.captionEn)} · ${t('travel.photoCredit')} ${photo.author}`",
    to: "                  ? `${pick(photo.captionZh, photo.captionEn)}`",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // ② 删掉路由注册 ⇒ 页面还在、门禁也还在，但用户进不去
    label: '删掉路由注册（页面存在但进不去）',
    file: 'src/app.config.ts',
    from: "    'pages/travel/index',\n",
    to: '',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },

  /* ── 2026-12-10：全球城市表与跨境口径（A36–A43）── */
  {
    // 跨境塞回铁路耗时 ⇒ 页面会给出「北京→东京 高铁 8 小时」这种不存在的线路
    label: '跨境仍按高铁速度给铁路耗时',
    file: 'src/utils/travelRoute.ts',
    from: '      scope,\n      railHours: null,\n      railCaveat: null,\n      airHours,',
    to: '      scope,\n      railHours: modes.rail,\n      railCaveat: null,\n      airHours,',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 跨境判定被写死成境内 ⇒ 境外线路走国内分支，铁路行又回来
    label: '跨境判定失效（把跨境当境内）',
    file: 'src/utils/travelRoute.ts',
    from: "  const scope: RouteScope = isCrossBorder(origin, dest) ? 'cross-border' : 'domestic';",
    to: "  const scope: RouteScope = 'domestic';",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 笔记里塞回「免签」「票价」这类字段 ⇒ 用户会拿编造信息做决定
    label: '境外笔记塞回 visa / 票价字段（编造信息）',
    file: 'src/data/travelCityNotes.ts',
    from: "    id: 'tokyo',\n    cityEn: 'Tokyo',",
    to: "    id: 'tokyo',\n    visaZh: '免签',\n    ticketPriceZh: 5200,\n    cityEn: 'Tokyo',",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 认不出时回退到第一个城市 ⇒ 用户填「火星」却拿到北京（最坏的一类静默错误）
    label: '认不出时回退默认城市',
    file: 'src/data/travelCityIndex.ts',
    from: '  return matchInScope(index, raw, null);\n}',
    to: '  return matchInScope(index, raw, null) ?? LEGACY_CITIES[0];\n}',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 候选上限被放大 ⇒ 候选面板一次吐 10 条，把结果区顶下去
    label: '候选上限被放大（6 → 10）',
    file: 'src/data/travelCityIndex.ts',
    from: '  const cap = Math.max(1, Math.min(limit, 20));',
    to: '  const cap = Math.max(1, Math.min(limit, 20)) + 4;',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 任何境外城市都拿第一份笔记顶上 ⇒ 「攻略待补」变成「塞一份东京攻略给巴黎」
    label: '待补城市拿别的城市笔记顶上（通用模板）',
    file: 'src/data/travelCityNotes.ts',
    from: '  return noteById(city.noteId) ?? (NOTE_BY_CITY.get(`${city.en.toLowerCase()}|${city.country}`) ?? null);',
    to: '  return noteById(city.noteId) ?? (NOTE_BY_CITY.get(`${city.en.toLowerCase()}|${city.country}`) ?? TRAVEL_CITY_NOTES[0]);',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 铁路行去掉 showsRailRow 守卫 ⇒ 跨境又出现「铁路（高铁/城际）」那两行
    label: '铁路行去掉 showsRailRow 守卫',
    file: 'src/pages/travel/index.tsx',
    from: '                    {showsRailRow(route) ? (',
    to: '                    {true ? (',
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },

  /* ── 2026-12-10：签证三态（A44–A46）——证明「编一个签证结论」会被抓 ── */
  {
    // 把「免签 30 天」散写回正文 ⇒ 结论绕开了结构化的来源与核对于
    label: '签证结论写回笔记正文（免签 30 天）',
    file: 'src/data/travelCityNotes.ts',
    from: "    oneLineZh: '别把寺庙、市集、河岸塞进同一天 —— 会堵在路上；按 BTS/MRT 沿线分区，晚上留给夜市。',",
    to: "    oneLineZh: '免签 30 天：别把寺庙、市集、河岸塞进同一天 —— 会堵在路上；按 BTS/MRT 沿线分区，晚上留给夜市。',",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 免签天数从 30 改成 60（结构合法、来源照抄）⇒ 只有独立核对表能抓
    label: '泰国免签停留天数 30 改成 60',
    file: 'src/data/travelVisa.ts',
    from: "  TH: {\n    status: 'free',\n    stayDays: 30,\n    checkedYm: '2026-07',",
    to: "  TH: {\n    status: 'free',\n    stayDays: 60,\n    checkedYm: '2026-07',",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 日本「需提前办理」被编成「免签」⇒ 状态与核对表不符，且免签必须写天数
    label: '日本签证编成免签',
    file: 'src/data/travelVisa.ts',
    from: "  JP: {\n    status: 'advance',\n    stayDays: null,",
    to: "  JP: {\n    status: 'free',\n    stayDays: null,",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 来源类别改成博客 ⇒ 类别枚举与机构名双杀（「写不出机构就不该有结论」）
    label: '签证来源改成博客',
    file: 'src/data/travelVisa.ts',
    from: "    sourceKind: 'mfa-cn',\n    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：中泰普通护照互免，2024-03-01 生效',",
    to: "    sourceKind: 'blog',\n    sourceZh: '中国领事服务网 · 中外互免签证协定一览表（2026-07 版）：中泰普通护照互免，2024-03-01 生效',",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 核对于写成未来 ⇒ 等于伪造「我核过」
    label: '核对于写到未来（2027-01）',
    file: 'src/data/travelVisa.ts',
    from: "    checkedYm: '2026-12',\n    sourceKind: 'immigration',\n    sourceZh: '新加坡移民与关卡局（ICA）",
    to: "    checkedYm: '2027-01',\n    sourceKind: 'immigration',\n    sourceZh: '新加坡移民与关卡局（ICA）",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  },
  {
    // 把有官方结论的国家悄悄回退成「需自行核实」⇒ 等于用「不知道」掩盖丢数据
    label: '泰国悄悄回退成需自行核实',
    file: 'src/data/travelCityNotes.ts',
    from: "    extraDayEn: 'With an extra day: Ayutthaya if you skipped it, or an overnight in Hua Hin by the sea.',\n    visa: TH,",
    to: "    extraDayEn: 'With an extra day: Ayutthaya if you skipped it, or an overnight in Hua Hin by the sea.',\n    visa: null,",
    cmd: 'node .tools/verify-travel.mjs --no-browser'
  }
];
