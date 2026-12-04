/**
 * mutations-travel.mjs —— 证明 verify-travel.mjs 有判别力（2026-11-20）。
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标必须先提交 / 恢复后字节级一致。
 *
 * 挑选原则：每条变异都必须**真的打掉**对应断言才有用。
 * 只变异静态组能抓到的部分 —— CI（checks 工作流）不构建 dist，浏览器组在 CI 上是 SKIP，
 * 靠它抓的变异在 CI 里等于没抓（会变成「not caught」的假红）。
 */
export default [
  {
    // 合计不再等于分项之和 ⇒ 用户看到的"合计"与明细对不上（预算表最基本的自洽）
    label: '预算合计不再等于分项之和',
    file: 'src/utils/travelPlan.ts',
    from: '  const total = raw.reduce((sum, line) => sum + (line.amount ?? 0), 0);',
    to: '  const total = raw.reduce((sum, line) => sum + (line.amount ?? 0), 0) + 1;',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 未选出发地时把大交通写成 0 ⇒ 页面上"大交通 ¥0"会被读成"不用花钱"
    label: '未选出发地时把大交通写成 0（冒充免费）',
    file: 'src/utils/travelPlan.ts',
    from: '      amount: transport ? transport.roundTrip * p : null,',
    to: '      amount: transport ? transport.roundTrip * p : 0,',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 风险不再按等级排序 ⇒ 头号风险沉到列表中间，用户看不到真正要紧的那条
    label: '风险矩阵不再按等级排序',
    file: 'src/utils/travelPlan.ts',
    from: '    const d = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level];\n    return d !== 0 ? d : a.id.localeCompare(b.id);',
    to: '    return a.id.localeCompare(b.id);',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 把易变的票价写进事实库 ⇒ 用户拿旧票价做决定（页面还写着"请自行核实"）
    label: '事实库写死票价（易变信息进代码）',
    file: 'src/data/travelDestinations.ts',
    from: '    ticketDaily: 100,',
    to: '    ticketDaily: 100,\n    ticketPrice: 100,',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 命中区 mixin 被删 ⇒ 可点元素回落到 22 CSS px（这正是全站 515/790 <44px 的成因）
    label: '删掉 chip 的命中区 mixin',
    file: 'src/pages/travel/index.module.scss',
    from: '.chip {\n  @include hit-expand-min(44PX);',
    to: '.chip {',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 英文词典漏一个键 ⇒ 英文界面直接显示键名原文
    // 2026-12-03：锚点改到 language.en.ts —— 英文词典已从 language.ts 拆出，
    // 旧锚点在拆分后 0 次命中，变异会以「锚点找不到」本身失败（假红）。
    label: '英文词典漏键',
    file: 'src/store/language.en.ts',
    from: "  'travel.copyFailed': 'Copy failed, please retry'",
    to: "  'travel.copyFailedX': 'Copy failed, please retry'",
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 页面绕过 pick() 直接取中文那半 ⇒ 英文模式整页露中文（事实库/引擎本来是成对的）
    label: '页面绕过 pick() 直接取 *Zh',
    file: 'src/pages/travel/index.tsx',
    from: 'pick(topRisk.titleZh, topRisk.titleEn)',
    to: 'topRisk.titleZh',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 出发城市英文名表少一项 ⇒ 那个城市在英文界面露出中文地名
    label: '出发城市英文名表缺一项',
    file: 'src/data/travelDestinations.ts',
    from: "  西安: \"Xi'an\"",
    to: "  西安: ''",
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 英文导出文本里用中文地名 ⇒ 复制/分享出去的方案露中文
    label: '英文导出文本用中文出发地名',
    file: 'src/utils/travelPlan.ts',
    from: "${plan.originCity ? originCityEn(plan.originCity) : 'not set'}",
    to: "${plan.originCity ?? 'not set'}",
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 2026-11-20 合并 WorkBuddy 版（release/travel-live）带进来的两条：
    // ① 删掉「行程为规则生成」的声明 ⇒ 逐日行程会被读成实时攻略（诚实边界塌了）
    label: '删掉「行程为规则生成」声明（变成冒充实时攻略）',
    file: 'src/pages/travel/index.tsx',
    from: "          <Text className={styles.conclusionNote}>{t('travel.disclaimer')}</Text>\n",
    to: '',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 出发日期不做逐字段回比 ⇒ 2026-02-30 被 Date 静默进位成 3 月 2 日，
    // 用户填的日期与日历里写入的日期不是同一天（2026-12-03 修的缺陷的回归锚点）
    label: '出发日期不做严格校验（2 月 30 日被静默进位）',
    file: 'src/utils/travelPlan.ts',
    from: '  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;',
    to: '',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 去重失效 ⇒ 连点两次「加入日历」，日历里出现两套一样的事件
    label: '加入日历不再判重（连点写两遍）',
    file: 'src/utils/travelPlan.ts',
    from: '    if (seen.has(key)) return;',
    to: '    if (seen.has(key) && false) return;',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 清单不再按目的地隔离 ⇒ 勾选全写进同一个键，换目的地后两趟进度串成一份
    label: '清单勾选不按目的地隔离（换目的地串进度）',
    file: 'src/utils/travelPlan.ts',
    from: '  const next: ChecklistState = { ...state, [destId]: { ...merged, [itemId]: !merged[itemId] } };',
    to: "  const next: ChecklistState = { ...state, __shared__: { ...merged, [itemId]: !merged[itemId] } };",
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // 删掉「示意图（非实拍）」标注 ⇒ 插画被当成景点照片（诚实边界塌了）
    label: '删掉示意图的「非实拍」标注',
    file: 'src/pages/travel/index.tsx',
    from: "            <Text className={styles.sceneNote}>{t('travel.sceneNote')}</Text>\n",
    to: '',
    cmd: 'node .tools/verify-travel.mjs'
  },
  {
    // ② 删掉路由注册 ⇒ 页面还在、门禁也还在，但用户进不去
    label: '删掉路由注册（页面存在但进不去）',
    file: 'src/app.config.ts',
    from: "    'pages/travel/index',\n",
    to: '',
    cmd: 'node .tools/verify-travel.mjs'
  }
];
