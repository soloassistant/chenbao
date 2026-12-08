/**
 * mutations-h5-security.mjs —— 证明「H5 安全姿态 / 退出清理」两组断言**真的有判断力**。
 *
 * 对应门禁：
 *   · .tools/verify-h5-security-posture.mjs（P2-4 CSP / P2-5 发码冷却）
 *   · .tools/verify-logout-cleanup.mjs（P2-11 先删本地、SDK 阶段限时）
 *
 * 契约同其它 mutations-*.mjs：from 在目标文件里**恰好出现一次**；目标文件必须已提交且无未提交改动；
 * 每条用例跑完由框架恢复原文件并校验恢复。
 */
export default [
  {
    // P2-4：把 object-src 'none' 从源模板的 CSP 里删掉 ——
    // 「源模板与产物同一份 CSP」必须红（否则改源不重建，防线会悄悄缺一块）
    label: "CSP 删掉 object-src 'none'（源模板）",
    file: 'src/index.html',
    from: "frame-src 'none'; object-src 'none'; base-uri 'self'",
    to: "frame-src 'none'; base-uri 'self'",
    cmd: 'node .tools/verify-h5-security-posture.mjs'
  },
  {
    // P2-4：去掉 'unsafe-inline' —— 表面上更安全，实际会让 Taro 行内启动脚本被 CSP 拦掉，
    // 门禁必须要求「诚实保留 + 报告写明」，不能让人偷偷改成看起来更好的写法却不改注释
    label: "CSP 去掉 'unsafe-inline'（行内启动脚本会挂）",
    file: 'src/index.html',
    from: "script-src 'self' 'unsafe-inline' https://turing.captcha.qcloud.com;",
    to: "script-src 'self' https://turing.captcha.qcloud.com;",
    cmd: 'node .tools/verify-h5-security-posture.mjs'
  },
  {
    // P2-5：发码前不再查本地冷却（刷新即清零的老毛病会回来）。
    // ⚠️ 锚点要带上下文：`const cd = readOtpCooldown(id);` 在主表单与切换弹窗各出现一次，
    // 单独的 from 会被判「出现 2 次」而 ERROR（实测第一版）。
    label: '发码冷却不再落本地（删掉 readOtpCooldown 调用）',
    file: 'src/pages/login/index.tsx',
    from: "    const cd = readOtpCooldown(id);\n    if (cd && cd.nextAt > Date.now()) {\n      const left = Math.ceil((cd.nextAt - Date.now()) / 1000);\n      setCountdown(left);\n      setError(t('auth.errRateLimited'));",
    to: "    const cd = null;\n    if (false) {\n      const left = 0;\n      setCountdown(left);\n      setError(t('auth.errRateLimited'));",
    cmd: 'node .tools/verify-h5-security-posture.mjs'
  },
  {
    // P2-11：先删本地 → 改回「先调 SDK」—— 顺序断言必须红
    label: 'signOut 恢复成「先调 SDK 再清本地」',
    file: 'src/services/cloudAuth.ts',
    from: '  if (H5) {\n    try {\n      clearPersistedSession();\n    } catch {\n      /* ignore */\n    }\n    clearEphemeralMark();\n  }',
    to: '  if (H5) {\n    clearEphemeralMark();\n  }',
    cmd: 'node .tools/verify-logout-cleanup.mjs'
  },
  {
    // P2-11：SDK 阶段限时被去掉/放大 —— 界面会卡在 waitForSdk 的 8s
    label: 'SDK 阶段限时被放大到 8s',
    file: 'src/services/cloudAuth.ts',
    from: 'setTimeout(resolve, 2500);',
    to: 'setTimeout(resolve, 8000);',
    cmd: 'node .tools/verify-logout-cleanup.mjs'
  }
];
