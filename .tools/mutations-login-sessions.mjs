/**
 * 变异用例：证明「异地 / 新设备登录」这条门禁（.tools/verify-login-sessions.mjs）
 * **有判别力**。
 *
 * 契约同族里的 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动提交后由维护者统一复跑。
 *
 * 每条对应一条新判据：
 *   ① 不写会话记录      ⇒ 登录不留痕，事后无从查证「是不是换了设备」
 *   ② 记录里加 IP/位置   ⇒ 越过隐私红线（不记 IP、不做地理画像）
 *   ③ 返回体带原始标识   ⇒ 身份标识原文出服务端（脱敏形同虚设）
 *   ④ 客户端可传身份标识 ⇒ 越权读/删别人记录的口子
 *   ⑤ 去掉条数上限       ⇒ 集合无限增长，越用越慢
 *   ⑥ 去掉降级标记       ⇒ 取不到时谎报「只有这一台设备」（反向谎言）
 *   ⑦ 绕过本地双语字典   ⇒ 界面文案又变回硬编码中文（切英文时露中文）
 */
export default [
  {
    label: '不写会话记录（登录不留痕，事后无从查证换没换设备）',
    file: 'cloudfunctions/login/index.js',
    from: '  await db.collection(SESSION_COLLECTION).add({ data: sessionDoc });',
    to: '  // MUT: 不写会话记录',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '会话记录里加 IP / 城市字段（越过隐私红线）',
    file: 'cloudfunctions/login/index.js',
    from: '    openidHash: ownerKey(OPENID),',
    to: "    openidHash: ownerKey(OPENID),\n    ip: '203.0.113.7',\n    city: 'Hangzhou',",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '返回体带身份标识原文（脱敏形同虚设）',
    file: 'cloudfunctions/login/index.js',
    from: '        openid: masked',
    to: '        openid: OPENID',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '客户端可以传身份标识（越权读别人记录的口子）',
    file: 'src/data/loginSessions.ts',
    from: "callFunction<unknown>(LOGIN_FUNCTION, { action: 'sessions' })",
    to: "callFunction<unknown>(LOGIN_FUNCTION, { action: 'sessions', openid: 'injected-openid' })",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '去掉条数上限（集合无限增长）',
    file: 'cloudfunctions/login/index.js',
    from: '  await trimSessions(ownerKey(OPENID));',
    to: '  // MUT: 不裁剪，记录无限增长',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '上限放到十万条（等于没有上限）',
    file: 'cloudfunctions/login/index.js',
    from: 'const MAX_SESSIONS = 20;',
    to: 'const MAX_SESSIONS = 100000;',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // ⚠️ 锚点随实现更新过（2026-12-01 审查修复）：取数失败那行从
    //    `return emptyResult('call-failed')` 改成了 `emptyResult(REASON_CALL_FAILED)`
    //    （统一降级口径，页面层要用同一个判据分流）⇒ 锚点跟着改，**语义不变**：
    //    仍是「取不到时谎报『只有这一台设备』」。
    label: '去掉降级标记（取不到时谎报「只有这一台设备」）',
    file: 'src/data/loginSessions.ts',
    from: "    return emptyResult(REASON_CALL_FAILED);",
    to: "    return { sessions: [], degraded: false, reason: REASON_CALL_FAILED };",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '绕过本地双语字典，界面文案写回硬编码中文',
    file: 'src/pages/mine/index.tsx',
    from: '<Text className={styles.cardTitle}>{sessionCopy.title}</Text>',
    to: '<Text className={styles.cardTitle}>最近登录</Text>',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 2026-11-30 审查修复：P1 —— mine 页的**清除**分支仍是无条件 console.error，
    //   策略拒绝照样打 error ⇒ 违反 verify-routes 的 R2 判据（页面上不许有 console.error）。
    //   预期：verify-login-sessions 的 A10 组判红（清除分支没按 res.reason 分流）。
    label: 'mine 页清除分支不再分流（策略拒绝又被打成 console.error ⇒ P1 复现）',
    file: 'src/pages/mine/index.tsx',
    from: "        if (isChannelUnavailable(res.reason)) {\n          console.warn('[MinePage] clear login sessions unavailable (channel):', res.reason);\n        } else {\n          console.error('[MinePage] clear login sessions degraded:', res.reason);\n        }",
    to: "        console.error('[MinePage] clear login sessions degraded:', res.reason);",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // P1 的另一半：把分流判据从清除分支挪走（判定还在，但不在降级分支里）
    //   ⇒ 静态断言必须锚在「同一分支内」才抓得住。预期：A10 组判红。
    label: 'mine 页的分流判据被挪出降级分支（判定存在但不在分支里 ⇒ 页面层分流失效）',
    file: 'src/pages/mine/index.tsx',
    from: "        if (isChannelUnavailable(res.reason)) {\n          console.warn('[MinePage] clear login sessions unavailable (channel):', res.reason);\n        } else {\n          console.error('[MinePage] clear login sessions degraded:', res.reason);\n        }",
    to: "        console.warn('[MinePage] clear login sessions unavailable (channel):', res.reason);\n        console.error('[MinePage] clear login sessions degraded:', res.reason);",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // P2：清除路径的分流被改坏（数据层）—— C6b 组专测这一半。
    //   预期：C6b「清除路径：策略拒绝 ⇒ 走 console.warn」判红。
    label: '清除路径的策略拒绝被按故障上报（C6b 覆盖的那一半被改坏）',
    file: 'src/data/loginSessions.ts',
    from: "    if (isPolicyDenial(err)) {\n      console.warn('[loginSessions] clear channel unavailable (policy denied):', err);",
    to: "    if (isPolicyDenial(err)) {\n      console.error('[loginSessions] clear channel unavailable (policy denied):', err);",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // P2：两条路径的降级口径被改成不一致 ⇒ 页面层没法用同一个判据分流。
    //   预期：C6b「降级原因与取数路径同一套口径」判红。
    label: '清除路径与取数路径的降级口径不一致（页面层无法用同一判据分流）',
    file: 'src/data/loginSessions.ts',
    from: "      return { cleared: 0, degraded: true, reason: REASON_CHANNEL_UNAVAILABLE };",
    to: "      return { cleared: 0, degraded: true, reason: 'cleared-channel-down' };",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 2026-11-30：把「策略拒绝」也按故障上报（console.error）——
    //   这正是 CI 的 contrast-render job 3/87 红的成因（mine 页 × 3 档视口，
    //   因为 verify-routes 的 R2 判据是「页面上不许有 console.error」）。
    //   预期：verify-login-sessions 的 C6 组判红（策略拒绝 ⇒ 不走 console.error）。
    label: '策略拒绝被按故障上报（预期降级 → console.error ⇒ 路由门禁判红）',
    file: 'src/data/loginSessions.ts',
    from: "    if (isPolicyDenial(err)) {\n      console.warn('[loginSessions] channel unavailable (policy denied):', err);",
    to: "    if (isPolicyDenial(err)) {\n      console.error('[loginSessions] channel unavailable (policy denied):', err);",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 反向：把真故障也降级成 warn ⇒ 线上零痕迹（生产构建剔除 warn），
    //   真出事时查不到。预期：C6 组「真故障 ⇒ 走 console.error」判红。
    label: '真故障不再留 console.error 痕迹（线上零痕迹，故障不可查）',
    file: 'src/data/loginSessions.ts',
    from: "    console.error('[loginSessions] fetch failed:', err);",
    to: "    console.warn('[loginSessions] fetch failed:', err);",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 2026-12-01：把「本端结构性不可用」也当成可重试的失败 ⇒ H5 上又出现那个
    //   「点多少次都不会成功的重试按钮」。预期：C7 组判红。
    label: 'shouldOfferRetry 恒返回 true（本端不可用时仍给点不动的重试）',
    file: 'src/data/loginSessions.ts',
    from: '  return !isChannelUnavailable(reason);',
    to: '  return true; // MUT: 本端不可用也给重试',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 反向：真故障也不给重试 ⇒ 用户连「再试一次」的出路都没有。
    //   预期：C7 组「真故障 ⇒ 仍然给重试」判红。
    label: 'shouldOfferRetry 恒返回 false（真故障也没有重试出路）',
    file: 'src/data/loginSessions.ts',
    from: '  return !isChannelUnavailable(reason);',
    to: '  return false; // MUT: 一律不给重试',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 页面层绕过判据，直接无条件给「重试」⇒ 回到改前那个点不动的按钮。
    //   预期：A11 组（降级分支必须按 shouldOfferRetry 分流）判红。
    label: 'mine 页绕过 shouldOfferRetry（无条件给重试按钮）',
    file: 'src/pages/mine/index.tsx',
    from: '              shouldOfferRetry(sessionsReason) ? (',
    to: '              true ? ( // MUT: 无条件给重试',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 反向：把两个分支写反（重试给到「本端不可用」那一侧）。
    //   预期：A11 组（重试与「本端不支持」必须分处两个分支）判红。
    label: 'mine 页把重试与「本端不支持」写反（重试又落到不可用那一侧）',
    file: 'src/pages/mine/index.tsx',
    from: '                <Text className={styles.valueHint}>{sessionCopy.unavailableHint}</Text>',
    to: '                <Text className={styles.sessionLink} onClick={handleReloadSessions}>{sessionCopy.retry} ›</Text>',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 守卫的判定被改坏：把「被策略拒绝」认成真故障 ⇒ 上面那条分流整个失效。
    //   预期：C6 组判红。
    label: 'isPolicyDenial 恒返回 false（策略拒绝被认成真故障 ⇒ 分流失效）',
    file: 'src/utils/visitorGuard.ts',
    from: '  return code === MOCK_FALLBACK_DENIED || code === VISITOR_DATA_DENIED',
    to: '  return false /* MUT: 认不出策略拒绝 */',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 守卫的判定被改坏：把「真故障」也认成策略拒绝 ⇒ 所有错误都只 warn ⇒ 线上零痕迹。
    //   预期：C6 组判红。
    label: 'isPolicyDenial 恒返回 true（真故障也被当成策略拒绝 ⇒ 线上零痕迹）',
    file: 'src/utils/visitorGuard.ts',
    from: '  return code === MOCK_FALLBACK_DENIED || code === VISITOR_DATA_DENIED',
    to: '  return true /* MUT: 全当策略拒绝 */',
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    // 错误对象不再带机器可读 code ⇒ 调用方只能 match message（文案一改就静默失配）。
    //   预期：C6 组判红（策略拒绝被认成真故障 ⇒ 又走 console.error）。
    label: '错误对象不带 code（只能 match message ⇒ 文案一改就静默失配）',
    file: 'src/utils/visitorGuard.ts',
    from: '  const err = new Error(message) as CodedError\n  err.code = code',
    to: '  const err = new Error(message) as CodedError',
    cmd: 'node .tools/verify-login-sessions.mjs'
  }
];
