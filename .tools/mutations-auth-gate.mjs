/**
 * 变异用例：证明「登录门禁」这条门禁有判别力（2026-11-30）。
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 墙条件只拦「检查中」不拦「明确未登录」⇒ 未登录仍能进能点
    label: '门禁墙只拦检查中（明确未登录反而不拦）',
    file: 'src/app.tsx',
    from: 'needsAuthGate && authed !== true && !isLoginPage',
    to: 'needsAuthGate && authed !== false && !isLoginPage /* MUT */',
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
  }
];
