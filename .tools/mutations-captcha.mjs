/**
 * mutations-captcha.mjs —— 证明 verify-captcha.mjs 有判别力（2026-12-10）。
 *
 * 四条变异各守一类真实事故：
 *   ① 找回密码的闸门被删 → 最容易被刷的发码入口又变成无门槛（2026-12-10 就是补的这一条）
 *   ② 脚本加载失败改回「静默放行」 → 装个广告拦截就能无限发码（2026-11-01 的旧行为）
 *   ③ 顺序反了（先发码后验证）→ 验证变成装饰，短信已经发出去了
 *   ④ AppId 写死进源码 → public 仓库里出现真实 AppId 的风险
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标必须先提交 / 恢复后字节级一致。
 */
export default [
  {
    label: '找回密码的发码闸门被删（漏接入口回归）',
    file: 'src/pages/login/index.tsx',
    from: `    const gate = await ensureCaptchaPassed();
    if (!gate.ok) {
      if (gate.reason === 'unavailable') setError(t('auth.errCaptchaUnavailable'));
      return;
    }
    clearMsg();
    setBusy(true);
    // 按**用户实际输入的标识**分流`,
    to: `    clearMsg();
    setBusy(true);
    // 按**用户实际输入的标识**分流`,
    cmd: 'node .tools/verify-captcha.mjs'
  },
  {
    label: '脚本加载失败改回静默放行（降级策略回归）',
    file: 'src/utils/captcha.ts',
    from: `    console.error('[captcha] TCaptcha.js 加载失败，本次不发码（fail-closed）:', err);
    challengeOpen = false;
    return { ok: false, reason: 'unavailable' };`,
    to: `    console.error('[captcha] TCaptcha.js 加载失败，本次不发码（fail-closed）:', err);
    challengeOpen = false;
    return { ok: true };`,
    cmd: 'node .tools/verify-captcha.mjs'
  },
  {
    label: '先发码后验证（顺序反转）',
    file: 'src/pages/login/index.tsx',
    from: `    const gate = await ensureCaptchaPassed();
    if (!gate.ok) {
      setBindBusy(false);
      if (gate.reason === 'unavailable') {
        setBindError(t('auth.errCaptchaUnavailable'));
        /* 2026-12-10：验证组件不可用时也必须开逃生口。
         * 绑定弹窗是登录后的强制弹层，而「跳过」只在 bindTrouble / 连续失败 3 次时可达；
         * 少了这一行，被广告拦截挡掉 turing 域名的用户会**发不出码也退不出去**，
         * 等于把人锁在弹窗里 —— fail-closed 只该堵发码，不该堵住进门。 */
        setBindTrouble(true);
      }
      return;
    }
    const res = await sendLoginCode({ phone });`,
    to: `    const res = await sendLoginCode({ phone });
    const gate = await ensureCaptchaPassed();
    if (!gate.ok) {
      setBindBusy(false);
      return;
    }`,
    cmd: 'node .tools/verify-captcha.mjs'
  },
  {
    label: 'AppId 写死进源码（配置化被回退）',
    file: 'src/utils/captcha.ts',
    from: "const CAPTCHA_APPID = (process.env.TARO_APP_CAPTCHA_APPID || '').trim();",
    to: "const CAPTCHA_APPID = '123456789';",
    cmd: 'node .tools/verify-captcha.mjs'
  },
  {
    label: '绑定弹窗的逃生口被摘（验证组件坏了 = 人被锁在弹窗里）',
    file: 'src/pages/login/index.tsx',
    from: `        setBindTrouble(true);
      }
      return;
    }`,
    to: `      }
      return;
    }`,
    cmd: 'node .tools/verify-captcha.mjs'
  },
  {
    label: '并发保护被删（连点两次 = 两个滑块 = 两条短信）',
    file: 'src/utils/captcha.ts',
    from: "  if (challengeOpen) return { ok: false, reason: 'cancelled' };\n  challengeOpen = true;",
    to: '  challengeOpen = true;',
    cmd: 'node .tools/verify-captcha.mjs'
  },
];
