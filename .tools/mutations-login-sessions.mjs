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
    label: '去掉降级标记（取不到时谎报「只有这一台设备」）',
    file: 'src/data/loginSessions.ts',
    from: "    return emptyResult('call-failed');",
    to: "    return { sessions: [], degraded: false, reason: 'call-failed' };",
    cmd: 'node .tools/verify-login-sessions.mjs'
  },
  {
    label: '绕过本地双语字典，界面文案写回硬编码中文',
    file: 'src/pages/mine/index.tsx',
    from: '<Text className={styles.cardTitle}>{sessionCopy.title}</Text>',
    to: '<Text className={styles.cardTitle}>最近登录</Text>',
    cmd: 'node .tools/verify-login-sessions.mjs'
  }
];
