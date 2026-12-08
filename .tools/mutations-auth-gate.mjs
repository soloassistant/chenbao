/**
 * 变异用例：证明「登录门禁」这条门禁有判别力（2026-11-30）。
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 墙条件只拦「检查中」不拦「明确未登录」⇒ 未登录仍能进能点
    label: '门禁墙只拦检查中（明确未登录反而不拦）',
    file: 'src/app.tsx',
    from: 'const gateBlocked = needsAuthGate && authed !== true && !(loginOnScreen && !gateHold);',
    to: 'const gateBlocked = needsAuthGate && authed !== false && !(loginOnScreen && !gateHold); /* MUT */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 删掉路由跟随里的复查 ⇒ 会话过期后应用内导航不过门禁（H5 实测路径）
    label: '门禁不跟随路由（应用内导航不过门禁）',
    file: 'src/app.tsx',
    from: '    runAuthGate(route);\n  }, [route, runAuthGate]);',
    to: '  }, [route, runAuthGate]); /* MUT: no gate on navigation */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 墙改回「不渲染 children」⇒ 触发 Taro 页面生命周期中断（实测白屏只剩 TabBar）
    label: '门禁改回卸载 children（白屏回归）',
    file: 'src/app.tsx',
    from: '{langReady ? props.children : null}',
    to: '{langReady && authed !== false ? props.children : null} /* MUT: unmount */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // needsAuthGate 放宽到全端 ⇒ weapp 也被墙（微信身份由微信提供，不该拦）
    label: 'needsAuthGate 放宽到 weapp（小程序端被误拦）',
    file: 'src/services/cloudAuth.ts',
    from: 'export const needsAuthGate = H5;',
    to: 'export const needsAuthGate = true; /* MUT */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 会话检查失败不判负 ⇒ promise 失败/挂起时用户卡在「正在验证登录状态…」或直接放行
    label: '会话检查失败不判负（fail-open 回归）',
    file: 'src/app.tsx',
    from: "        console.error('[App] 会话检查失败:', err);\n        setAuthed(false);",
    to: "        console.error('[App] 会话检查失败:', err);\n        /* MUT: 不判负 —— 检查失败就放行 */",
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 删掉本地过期预判 ⇒ SDK 刷新会话的网络往返里受保护内容可见可点（实测窗口）
    label: '路由复查前不先盖墙（refresh 往返窗口暴露内容）',
    file: 'src/app.tsx',
    from: '    if (isStoredSessionExpiring()) setAuthed(null);\n',
    to: '    /* MUT: 不先盖墙 */\n',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // INITIAL_SESSION 也当真 ⇒ 门禁刚判负又被翻回 true（假绿，墙被撤掉）
    label: 'INITIAL_SESSION 也当真（门禁判负后被翻回可进入）',
    file: 'src/app.tsx',
    from: "      if (event === 'INITIAL_SESSION') return;\n",
    to: '      /* MUT: INITIAL_SESSION 也当真 */\n',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 超时兜底删掉 ⇒ 永不 settle 时用户永远卡在「正在验证登录状态…」
    label: '会话检查无超时兜底（永远转圈）',
    file: 'src/app.tsx',
    from: '          timedOut = true;\n',
    to: '          /* MUT: 无超时兜底 */\n',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 本地过期预判退化成恒 false ⇒ 等于没做这层加固
    label: '本地过期预判恒 false（等于没做）',
    file: 'src/services/cloudAuth.ts',
    from: '    return parsed.expiresAt - Date.now() < SESSION_EXPIRY_LEEWAY_MS;',
    to: '    return false; /* MUT */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 超时当未登录 ⇒ 误杀成「重新输密码」（2026-10-31 用户实测 #3 的老坑）
    label: '超时当未登录（误杀成重新输密码）',
    file: 'src/app.tsx',
    from: '          setAuthed(null);\n        }, SESSION_CHECK_TIMEOUT_MS);',
    to: '          setAuthed(false);\n        }, SESSION_CHECK_TIMEOUT_MS);',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 门禁墙层级与同意层同级 ⇒ 同 z-index 时谁在上面只靠 DOM 顺序（法务层可能被墙盖住）
    label: '门禁墙与同意层同层级（法务层可能被盖住）',
    file: 'src/app.scss',
    from: '  --z-auth-gate: 1500;',
    to: '  --z-auth-gate: 2000; /* MUT: 同层 */',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 直接删掉层级变量 ⇒ 墙回落 fallback，与同意层同级（且不再是独立层级）
    label: '删掉 --z-auth-gate 层级变量（墙回落同层）',
    file: 'src/app.scss',
    from: '  --z-auth-gate: 1500;\n',
    to: '',
    cmd: 'node .tools/verify-auth-gate.mjs'
  },
  {
    // 验证中文案回退字面量 ⇒ A2e 新契约（键接线 + 无硬编码）必须抓住
    label: 'i18n 验证中文案回退硬编码',
    file: 'src/app.tsx',
    from: "{t('auth.gateVerifying')}",
    to: '正在验证登录状态…',
    cmd: 'node .tools/verify-auth-gate.mjs'
  }

];
