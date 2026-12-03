/**
 * mutations-pay-failclosed.mjs —— 「支付链路 fail-closed」门禁的变异用例（2026-11-29 两个 P1）
 *
 * 每条对应一种「P1 悄悄回来」的退化。运行方式：
 *   node .tools/mutation-verify.mjs .tools/mutations-pay-failclosed.mjs
 * （或走自动发现 runner：node .tools/verify-mutation-all.mjs）
 *
 * ⚠️ 变异器要求目标文件在 git 里**没有未提交改动**（拒绝变异别人在飞的工作）。
 *   本轮改动尚未提交 ⇒ 直接跑会被拒绝（ERROR，不是失败）。
 *   ⇒ 统一提交后再复跑，结果只认 caught=N not_caught=0 error=0 且 restored_green=true。
 *
 * 判别力的另一条独立证据（不需要变异器、随时可复跑）：
 *   node .tools/verify-pay-failclosed.mjs --base <改动前的源码树>
 *   —— 改动前版本必须 FAIL（exit 1），改动后必须 PASS（exit 0）。
 */
export default [
  {
    // 守「没有平台投递证据 ⇒ 一律拒绝」：
    // 改回 `if (sig.present && !sig.valid)` ⇒ 没有签名头（present=undefined）就**永远不拒**，
    // HTTP 触发器构造的伪造通知直接进微信分支 ⇒ 订单置 paid + 发放订阅。
    label: '微信分支改回「present 才校验」（没有签名头就不拒绝）',
    file: 'cloudfunctions/pay-callback/index.js',
    from:
      '  const sig = verifyWechatNotify(event);\n' +
      '  if (!sig.ok) {',
    to:
      '  const sig = verifyWechatNotify(event);\n' +
      '  if (sig.present && !sig.valid) {',
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「resultCode 缺失按失败处理」：
    // 改回 `event.resultCode && ...` ⇒ 省略 resultCode 就跳过检查 ⇒ 伪造通知（不带 resultCode）
    // 能一路走到写库。
    label: 'resultCode 的判定改回宽松（省略 resultCode 即放行）',
    file: 'cloudfunctions/pay-callback/index.js',
    from: "  if (event.resultCode !== 'SUCCESS') {",
    to: "  if (event.resultCode && event.resultCode !== 'SUCCESS') {",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「来源必须非空」：
    // 删掉空来源的拒绝 ⇒ HTTP 触发器（source=''、OPENID=''）又一路放行。
    label: '删掉「来源必须非空」的拒绝（source 为空一律放行）',
    file: 'cloudfunctions/pay-callback/index.js',
    from:
      '  if (!parts.length) {\n' +
      "    throw new Error('[wechat] 拒绝无来源特征的调用（平台回调必有 SOURCE）');\n" +
      '  }\n',
    to: '',
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「HTTP 触发器信封 ⇒ 判为非原生投递」：
    // 删掉信封检查 ⇒ 一旦来源看起来可信，HTTP 直投的伪造通知就能进微信分支。
    label: '删掉「HTTP 触发器信封」的形态判据（伪造通知可被当真）',
    file: 'cloudfunctions/pay-callback/index.js',
    from:
      '  if (hasHttpTriggerEnvelope(event)) {\n' +
      "    return { ok: false, reason: 'http-trigger-delivery: 事件带 HTTP 触发器信封字段，不是原生 cloudPay 回调' };\n" +
      '  }\n',
    to: '',
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「原生回调的 SOURCE 在白名单里」：
    // 去掉 'wx_paycallback' ⇒ 官方枚举里「微信支付回调」的 SOURCE 被来源校验误拒
    // ⇒ 正常形态的原生回调进不来（真付款拿不到权益）。
    label: '来源白名单去掉 wx_paycallback（原生回调会被来源校验误拒）',
    file: 'cloudfunctions/pay-callback/index.js',
    from: "const WX_TRUSTED_SOURCES = ['wx_paycallback', 'wx_trigger', 'wx_server', 'wx_cloudpay'];",
    to: "const WX_TRUSTED_SOURCES = ['wx_trigger', 'wx_server', 'wx_cloudpay'];",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「错误分支不回传上游原始响应」：
    // 加回 `raw: res` ⇒ 上游响应体（带 access_token / refresh_token）原样下发到小程序端。
    label: 'auth-alipay 错误分支加回 raw: res（上游 token 被原样下发）',
    file: 'cloudfunctions/auth-alipay/index.js',
    from: "      return { ok: false, error: 'no user_id in response' };",
    to: "      return { ok: false, error: 'no user_id in response', raw: res };",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「错误分支不回传上游原始响应」：
    // 加回 `raw: res` ⇒ 上游响应体（可能带 session_key）原样下发到小程序端。
    label: 'auth-douyin 错误分支加回 raw: res（上游 session_key 被原样下发）',
    file: 'cloudfunctions/auth-douyin/index.js',
    from: "      return { ok: false, error: 'no openid in response' };",
    to: "      return { ok: false, error: 'no openid in response', raw: res };",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「2088 账号日志脱敏」：
    // 改回明文 ⇒ 云函数日志里出现完整 buyerId（可枚举的账号标识）。
    label: 'buyerId 日志改回明文打印（2088 账号进日志）',
    file: 'cloudfunctions/auth-alipay/index.js',
    from: "    console.log('[auth-alipay] ✅ buyerId=' + maskId(buyerId));",
    to: "    console.log('[auth-alipay] ✅ buyerId=' + buyerId);",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  },
  {
    // 守「抖音 openid 日志脱敏」：
    // 改回明文 ⇒ 云函数日志里出现完整 openid。
    label: 'auth-douyin 的 openid 日志改回明文打印',
    file: 'cloudfunctions/auth-douyin/index.js',
    from: "    console.log('[auth-douyin] ✅ openid=' + maskId(openid));",
    to: "    console.log('[auth-douyin] ✅ openid=' + openid);",
    cmd: 'node .tools/verify-pay-failclosed.mjs'
  }
];
