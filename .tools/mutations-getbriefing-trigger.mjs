/**
 * mutations-getbriefing-trigger.mjs —— 「定时触发入口」门禁的变异用例（2026-11-29 P0 修复）
 *
 * 每条对应一种「P0 悄悄回来」的退化。运行方式：
 *   node .tools/mutation-verify.mjs .tools/mutations-getbriefing-trigger.mjs
 *
 * ⚠️ 变异器要求目标文件在 git 里**没有未提交改动**（拒绝变异别人在飞的工作）。
 *   本轮改动尚未提交 ⇒ 直接跑会被拒绝（ERROR，不是失败）。
 *   ⇒ 统一提交后再复跑，结果只认 caught=N not_caught=0 error=0 且 restored_green=true。
 *
 * 判别力的另一条独立证据（不需要变异器、随时可复跑）：
 *   node .tools/verify-getbriefing-trigger.mjs --file <改动前的 index.js>
 *   —— 改动前版本必须 FAIL（exit 1），改动后必须 PASS（exit 0）。
 */
export default [
  {
    // 守「exports.main 里不得再有由入参决定的定时判定」：
    // 改回 `if (event.TriggerName)` ⇒ 任何小程序用户构造 { TriggerName:'brief07' }
    // 就能直接进入 runScheduled（全量扫描 + 批量下发 + 回规模信息）。
    label: 'exports.main 的定时判定改回由入参决定（event.TriggerName）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: '  if (isTimerEvent(event) && isTrustedTimerContext(ctx)) {',
    to: '  if (event.TriggerName) {',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「定时分支必须过服务端可信来源校验」：
    // 去掉 isTrustedTimerContext ⇒ 客户端调用（SOURCE=wx_client、带 OPENID）也能进定时路径。
    label: '定时分支不再校验来源可信性（客户端也能触发全量推送）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: '  if (isTimerEvent(event) && isTrustedTimerContext(ctx)) {',
    to: '  if (isTimerEvent(event)) {',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「可信来源校验必须拒绝客户端来源与带 OPENID 的调用」：
    // 整段校验退化成 return true ⇒ 等于没有校验。
    label: '可信来源校验退化成恒真（wx_client 与带 OPENID 都放行）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: "  const source = String((ctx && ctx.SOURCE) || '');\n  if (source === 'wx_client') return false;\n  if (ctx && ctx.OPENID) return false;\n  return true;",
    to: '  return true;',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「当天已推送过就跳过该用户」：
    // 删掉去重 ⇒ 定时任务重跑一次就多发一条订阅消息 ⇒ 一次性订阅次数耗尽 ⇒ 微信回 43101。
    label: '删掉「当天已推送则跳过」的去重判断（重跑就重复下发）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: '      if (isPushedToday(briefing)) {\n        alreadyPushed += 1;\n        return;\n      }\n',
    to: '',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「推送成功之后才记 pushedAt」：
    // 提前记 ⇒ 下发失败的用户也被标成「已推送」，补推路径被永久堵死。
    label: 'pushedAt 在下发之前就记（失败的用户再也补不了推）',
    file: 'cloudfunctions/getBriefing/index.js',
    from:
      '          await cloud.openapi.subscribeMessage.send({\n' +
      '            touser: user.openid,\n' +
      '            templateId,\n' +
      "            page: 'pages/briefing/index',\n" +
      '            data: {\n' +
      // 2026-12-02：锚点随推送文案改造同步更新（文案改为 pushPrefs.pushSummaryText，
      //   口径：模块开关关闭时不能再说「0 个日程」）。语义不变：仍是「推送成功才记 pushedAt」。
      '              thing1: { value: pushPrefs.pushSummaryText(briefing, prefs) },\n' +
      "              time2: { value: user.briefingTime || '07:30' }\n" +
      '            }\n' +
      '          });\n' +
      '          // 推送成功才记 pushedAt：下发失败的用户下次重跑还能补推\n' +
      '          await markPushed(briefingId);',
    to:
      '          await markPushed(briefingId);\n' +
      '          await cloud.openapi.subscribeMessage.send({\n' +
      '            touser: user.openid,\n' +
      '            templateId,\n' +
      "            page: 'pages/briefing/index',\n" +
      '            data: {\n' +
      '              thing1: { value: pushPrefs.pushSummaryText(briefing, prefs) },\n' +
      "              time2: { value: user.briefingTime || '07:30' }\n" +
      '            }\n' +
      '          });',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「43101 不得改写 subscribeAccepted」：
    // 加回置 false ⇒ 受害用户的晨报推送被静默永久关闭（用户无感知）。
    label: '43101 分支把 subscribeAccepted 写回 false（用户的晨报被静默关掉）',
    file: 'cloudfunctions/getBriefing/index.js',
    from:
      "          unsubscribed += 1;\n" +
      "          console.warn('[getBriefing.scheduled] 43101：用户侧已拒收或次数耗尽，跳过本用户（不改 subscribeAccepted）');",
    to:
      "          unsubscribed += 1;\n" +
      '          if (user._id) {\n' +
      '            await db\n' +
      "              .collection('users')\n" +
      '              .doc(user._id)\n' +
      '              .update({ data: { subscribeAccepted: false } })\n' +
      '              .catch(() => {});\n' +
      '          }\n' +
      "          console.warn('[getBriefing.scheduled] 43101：用户侧已拒收或次数耗尽，跳过本用户（不改 subscribeAccepted）');",
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「定时路径的对外返回体不含规模字段」：
    // 把 scanned/total 放回返回体 ⇒ 用户规模与活跃分布又可被枚举。
    label: '定时路径的返回体又带上 scanned/total（规模信息重新外泄）',
    file: 'cloudfunctions/getBriefing/index.js',
    // 2026-12-02：锚点随 summary 新增 quiet 计数（免打扰静默计数）同步更新 —— 语义不变：
    //   定时路径的对外返回体仍**不含规模数字**（scanned/total 只进日志行）。
    from: '  const summary = { triggerHour, ok, failed, skipped, unsubscribed, alreadyPushed, quiet, elapsedMs };',
    to: '  const summary = { triggerHour, scanned: allUsers.length, total, ok, failed, skipped, unsubscribed, alreadyPushed, quiet, elapsedMs };',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「规范入口 exports.scheduled 不打开规模开关」：
    // 控制台 handler 指向 scheduled 时返回体里又出现规模数字。
    label: '规范入口 exports.scheduled 打开规模开关（返回体带 scanned/total）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: 'exports.scheduled = (event = {}) => runScheduled(event);',
    to: 'exports.scheduled = (event = {}) => runScheduled(event, { includeScale: true });',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  },
  {
    // 守「用户路径的老守卫不能被顺手删掉」：
    // 缺 OPENID 不拒绝 ⇒ where({openid:undefined}) 退化成无归属查询 + 写脏记录。
    label: '用户路径不再拒绝缺 OPENID 的调用（退回无归属查询 + 脏记录）',
    file: 'cloudfunctions/getBriefing/index.js',
    from: "  if (!OPENID) throw new Error('no openid');",
    to: '',
    cmd: 'node .tools/verify-getbriefing-trigger.mjs'
  }
];
