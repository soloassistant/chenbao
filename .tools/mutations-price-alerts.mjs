/**
 * 变异用例：证明「降价提醒（P-01 / 比价）」这批断言**有判别力**。
 *
 * 每条变异对应一个真实缺陷模式；判据必须因此变红（CAUGHT）。
 * 变异对象必须是没有未提交改动的文件 —— 所以本文件在提交之后才跑。
 */
export default [
  {
    // 时机②在晨报页完全没渲染（2026-12-01 审计发现的真实缺口）：
    // 云端算好了 priceAlerts、订阅通道也有，页面却不显示 ⇒ 用户永远看不到提醒。
    label: '晨报页不渲染 priceAlerts（时机②在页面上零落地）',
    file: 'src/pages/briefing/index.tsx',
    from: '          {(briefing?.priceAlerts?.length ?? 0) > 0 ? (',
    to: '          {false ? (',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 去重落点退回客户端本地 storage ⇒ 服务端 lastNotifiedPrice 恒空
    // ⇒ 次日晨报对同一价位重复提醒（用户被重复打扰）。
    label: '手动提醒不回写服务端已提醒价（去重只在本机生效）',
    file: 'src/pages/shopping/index.tsx',
    from: '    void Promise.all(\n      alerts.map((alert) =>\n        apiShoppingMarkNotified(alert.itemId, alert.price).catch((err) => {',
    to: '    void Promise.all(\n      alerts.map((alert) =>\n        Promise.resolve(null).catch((err) => {',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 云函数侧不落库 ⇒ 手动提醒在服务端等于没发生（跨设备/跨天照样重复提醒）。
    label: '云函数 shopping 不回写 lastNotifiedPrice',
    file: 'cloudfunctions/shopping/index.js',
    from: '      await col.doc(event.id).update({ data: { lastNotifiedPrice: price } });',
    to: '      await col.doc(event.id).update({ data: {} });',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // hasContent 不计入降价提醒 ⇒ 只有提醒、没有日程待办的用户落进空态，提醒照样看不见。
    label: 'hasContent 不计入降价提醒（有提醒也进空态）',
    file: 'src/pages/briefing/index.tsx',
    from: '      (briefing.digest?.length ?? 0) > 0 || hasIntel || hasPriceAlerts);',
    to: '      (briefing.digest?.length ?? 0) > 0 || hasIntel);',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // H5 mock 不回写已提醒价 ⇒ 同一价位天天早上重复提醒。
    label: 'H5 mock 晨报命中后不回写已提醒价',
    file: 'src/data/getBriefing.ts',
    from: '      shopping({ action: \'markNotified\', id: alert.itemId, price: alert.price });',
    to: '      void alert;',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // services/cloud.ts 又自己算一份降价提醒 ⇒ 与 mock 分叉（去重/缓存口径不一致）。
    label: 'services/cloud.ts 重新自算一份降价提醒（与 mock 分叉）',
    file: 'src/services/cloud.ts',
    from: "import { type PriceAlert } from '../utils/price'",
    to: "import { evaluatePriceAlerts, type PricedItem, type PriceAlert } from '../utils/price'",
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 授权闸被摘掉 ⇒ 未授权用户也收到推送。
    // 微信一次性订阅逐模板授权：没授权就推必然 43101，
    // 且白白消耗掉用户仅有的那次下发机会（授权是「一次机会」）。
    label: '云端不检查降价提醒授权就推送（未授权也推 ⇒ 43101 + 浪费机会）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: '  if (authorized !== true) return 0;',
    to: '  // 变异：摘掉授权闸',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 客户端压根不申请降价提醒授权 ⇒ 云端永远推不出去（提醒只剩晨报内展示）。
    // 这是本轮审计发现的真实缺口：微信一次性订阅逐模板授权，
    // 晨报模板的授权对降价提醒模板无效。
    label: '购物页不申请降价提醒授权（推送通道形同虚设）',
    file: 'src/pages/shopping/index.tsx',
    from: '    void requestPriceAlertAuth();',
    to: '    // 变异：不申请降价提醒授权',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 降价提醒的授权记账与晨报模板混用 ⇒ 用户拒绝过降价提醒，
    // 晨报的自动弹窗也被一起关掉（canPromptSubscribe('briefing') 变 false）⇒
    // 晨报推送静默失效。
    label: '降价提醒与晨报模板共用一套拒绝记账（拒绝降价提醒会关掉晨报弹窗）',
    file: 'src/utils/subscribe.ts',
    from: "  return scope === 'priceAlert' ? PRICE_ALERT_DENY_KEY : DENY_KEY;",
    to: '  return DENY_KEY; // 变异：与晨报模板共用',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 降价提醒的授权去开晨报推送（越权触达）：
    // 用户只在购物页点了「允许」，第二天却开始收晨报推送。
    label: '降价提醒授权回写 subscribeAccepted（越权打开晨报推送）',
    file: 'src/utils/subscribe.ts',
    from: "            data: { priceAlertAccepted: true }",
    to: '            data: { subscribeAccepted: true } // 变异：越权写晨报授权',
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 43101 后继续发后续告警 ⇒ 用户已拒收还在打扰（每次都失败还白耗机会）。
    label: '43101 后继续发送后续告警（不 break）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: "        console.warn('[getBriefing] price alert skipped: user unsubscribed (43101)');\n        break;",
    to: "        console.warn('[getBriefing] price alert skipped: user unsubscribed (43101)');\n        continue; // 变异：不 break",
    cmd: 'node .tools/verify-price-alerts.mjs'
  },
  {
    // 推送用错模板 ⇒ 用户收到的是晨报模板的内容，字段对不上必然被微信拒。
    label: '降价提醒推送误用晨报模板 id',
    file: 'cloudfunctions/getBriefing/index.js',
    from: '        templateId,\n        page: \'pages/shopping/index\',',
    to: '        templateId: process.env.SUBSCRIBE_TEMPLATE_ID,\n        page: \'pages/shopping/index\',',
    cmd: 'node .tools/verify-price-alerts.mjs'
  }
];
