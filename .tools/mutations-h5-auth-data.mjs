/**
 * 变异用例：H5 访客态数据面（2026-11-30）
 * 契约同其它 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 *
 * 逐条对应「访客不得拿到编造内容」「通用兜底只允许真实本地数据」两个不变量：
 *   ① 后端不可达时**不能**判成访客（否则离线用户突然看不到内容）；
 *   ② mock 白名单不能放宽（否则假订单/假 openid/假注销成功会被发给访客）；
 *   ③ 热点与 chat 的访客拦截不能被摘掉。
 */
export default [
  {
    // 后端不可达 ⇒ 判成访客 ⇒ 离线用户从「演示数据 + 诚实横幅」退化成「内容消失」
    label: '后端不可达也判成访客（离线用户内容突然消失）',
    file: 'src/utils/visitorGuard.ts',
    from: '  return probe.ready === true && probe.hasSession === false',
    to: '  return probe.hasSession === false /* MUT: 不看 ready */',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // 已有会话也判成访客 ⇒ 登录用户反而看不到自己的数据
    label: '已有会话也判成访客（登录用户数据消失）',
    file: 'src/utils/visitorGuard.ts',
    from: '  return probe.ready === true && probe.hasSession === false',
    to: '  return probe.ready === true /* MUT: 不看 hasSession */',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // mock 白名单放宽 ⇒ createOrder/deleteAccount 等假成功重新能被发给访客
    label: 'mock 兜底白名单放宽（假订单/假注销成功被放行）',
    file: 'src/utils/visitorGuard.ts',
    from: "  if (typeof (realLocalActions as readonly string[]).indexOf === 'function') {\n" +
      '    return (realLocalActions as readonly string[]).indexOf(name) >= 0\n' +
      '  }',
    to: '  return true /* MUT: 白名单失效 */',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // 摘掉热点的访客拦截 ⇒ 访客又拿到 5 条写死假新闻
    label: '摘掉热点的访客拦截（访客拿到写死假新闻）',
    file: 'src/services/cloud.ts',
    from: "      if (await isVisitor()) {\n        throw visitorDataDeniedError('getHotspot')\n      }\n",
    to: '',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // 摘掉 chat 的访客拦截 ⇒ 访客又拿到「今天值得看的热点」的写死回复
    label: '摘掉 chat 的访客拦截（访客拿到写死热点回复）',
    file: 'src/services/cloud.ts',
    from: "      if (name === 'chat' && (await isVisitor())) {\n        throw visitorDataDeniedError('chat')\n      }\n",
    to: '',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // 通用兜底不再查白名单 ⇒ 假成功重新可被动态 import 出来
    label: '通用兜底不再查白名单（假成功重新可发）',
    file: 'src/services/cloud.ts',
    from: '    if (!mockFallbackAllowed(name, REAL_LOCAL_ACTIONS)) {\n      throw mockFallbackDeniedError(name)\n    }\n',
    to: '',
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  },
  {
    // 访客拦截被挪到 markDegraded 之后 ⇒ 访客态被登记成「演示数据降级」（反向不诚实）
    label: '访客拦截挪到 markDegraded 之后（谎报演示数据）',
    file: 'src/services/cloud.ts',
    from: "      if (await isVisitor()) {\n        throw visitorDataDeniedError('getHotspot')\n      }\n      markDegraded('getHotspot')",
    to: "      markDegraded('getHotspot')\n      if (await isVisitor()) {\n        throw visitorDataDeniedError('getHotspot')\n      }",
    cmd: 'node .tools/verify-h5-auth-data.mjs'
  }
];
