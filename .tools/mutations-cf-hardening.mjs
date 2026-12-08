// 变异用例：云函数加固（harness: .tools/verify-cf-hardening.mjs）
//
// 每个 case 的 from 都必须在目标文件里**正好出现一次**（工具会断言），to 是变异后的形态。
// 目的：证明门禁的每一条判据**真的有判别力** —— 没被变异抓到的断言等于没写。
//
// ⚠️ 变异框架会拒绝变异「有未提交改动」的文件（避免动别人在飞的工作）。
//    本文件涉及的 6 个云函数此刻都是未提交状态 ⇒ 提交后再跑本文件。
export default [
  {
    // 守「events 单次最多落 20 条」：去掉长度上限 ⇒ 一次调用可塞 10^4 条 ⇒ 打爆 DB 写配额
    label: 'confirmItem 去掉 events 的长度上限（一次调用可写 10^4 条）',
    file: 'cloudfunctions/confirmItem/index.js',
    from: '  const eventList = events.slice(0, MAX_EVENTS);',
    to: '  const eventList = events.slice(0, events.length);',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「批量写」：改回逐条串行 add ⇒ 20 条 = 20 次往返，上限一放开就是 10^4 次
    label: 'confirmItem 把 events 的批量写改回逐条串行写',
    file: 'cloudfunctions/confirmItem/index.js',
    from: "    await db.collection('events').add({ data: eventDocs });",
    to: '    for (const one of eventDocs) { await db.collection(\'events\').add({ data: one }); }',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「收藏配额区分订阅档」：改回硬编码 50 ⇒ 订阅用户同样卡在 50 条（承诺没兑现）
    label: 'confirmItem 把收藏配额改回硬编码 50（不看订阅态）',
    file: 'cloudfunctions/confirmItem/index.js',
    from: '  if (wantsCollection && !(await isSubscribedUser(OPENID))) {',
    to: '  if (wantsCollection) {',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「管理函数拒绝客户端直调」：删掉入口校验 ⇒ 客户端能驱动定时任务去删退款凭据
    label: 'purgeRefundAttempts 删掉入口的可信调用校验',
    file: 'cloudfunctions/purgeRefundAttempts/index.js',
    from: '  assertTrustedInvocation(event);',
    to: '',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「管理函数拒绝 wx_client 来源」：把来源判断改成永假 ⇒ 客户端直调直接放行
    label: 'reconcileEntitlementRollbacks 去掉 wx_client 来源的拒绝判断',
    file: 'cloudfunctions/reconcileEntitlementRollbacks/index.js',
    from: '  if (parts.some((p) => TERMINAL_SOURCES.includes(p))) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「幂等键查重」：查重查不到 ⇒ 重复调用 = 多笔订单 = 多次扣款
    label: 'createOrder 删掉按幂等键的查重（重复调用建两笔订单）',
    file: 'cloudfunctions/createOrder/index.js',
    from: "    const res = await db.collection('orders').where({ openid, idempotencyKey: key }).limit(1).get();",
    to: '    const res = { data: [] };',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「付款身份与调用方绑定」：跳过绑定 ⇒ 任何人构造一个 2088 串就能下别人的支付宝单
    label: 'createOrder 跳过付款身份与调用方的绑定校验',
    file: 'cloudfunctions/createOrder/index.js',
    from: '  if (identity) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「确定性主键」：主键改回随机 ⇒ 并发首登建出两条档案，之后取哪条不确定
    label: 'login 的用户主键改回随机 id（并发首登会建出两条档案）',
    file: 'cloudfunctions/login/index.js',
    from: "  return 'user_' + crypto.createHash('sha256').update(String(openid)).digest('hex').slice(0, 32);",
    to: "  return 'u_' + Math.random().toString(36).slice(2, 10);",
    cmd: 'node .tools/verify-cf-hardening.mjs'
  },
  {
    // 守「失败必须可区分」：2026-12-08（P1-5）把失败体升级成带 code:-1 的失败信封 ——
    //   前端解包器（cloud.ts:761-768）只认 code，缺 code 的失败体会被原样当成成功。
    //   这条变异退回裸业务体（既有降级标记、但没有 code）⇒ 页面又显示「本月 0/20」。
    // 哪条变红：case 7 的「失败路径带 code:-1」。
    label: 'getUsage 失败体退回裸业务体（没有 code ⇒ 前端当成成功，显示 0/20）',
    file: 'cloudfunctions/getUsage/index.js',
    from: "    return { code: -1, message: 'getUsage failed', degraded: true, data: fallback };",
    to: '    return fallback;',
    cmd: 'node .tools/verify-cf-hardening.mjs'
  }
];
