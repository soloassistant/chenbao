#!/usr/bin/env node
/**
 * verify-login-bind-gate.mjs —— 登录后「切换到手机号账号」门禁（2026-12-08 重写，P1-2 / P2-2）
 *
 * 为什么重写：这条门禁原名「绑定手机号门禁」，守的是 2026-10 的产品口径
 * 「邮箱账号登录后必须绑手机」。但 SDK **没有绑定接口** —— 所谓绑定实际是
 * 「用手机号登录成另一个账号，再把旧账号的 user_kv 写进去」。审计 P1-2 已确认：
 * 目标号码若是已存在账号（家人/同事的手机号，或用户自己的另一个账号），
 * 会把当前账号的日程、记账、AI 记忆写进**对方账号**。
 *
 * 所以本轮的口径变成：
 *   · 入口与文案改名为「切换到手机号账号」（可选，不再强制）；
 *   · **目标号码已存在 ⇒ 中止**，一个字节都不写；
 *   · 迁移前展示条目数 + 二次确认；
 *   · 迁移是复制（旧账号数据保留），写入保留 migrated-from；
 *   · 标记按 uid 作用域，退出清理；「暂不切换」始终可达，不再由「连错 3 次」触发。
 *
 * 本 harness 两部分：
 *   A. 真跑 `decidePostLogin`（esbuild 编译真实源码）+ 变异验证（防假绿）；
 *   B. 对 login/index.tsx 的**行为形状**断言 —— 这些是最容易在后续重构里丢掉的约束。
 *
 * 用法: node .tools/verify-login-bind-gate.mjs [--json]
 * 退出码: 0 = 全通过；1 = 用例失败；2 = harness 自身出错
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src', 'services', 'bindPhoneGate.ts');
const LOGIN = path.join(ROOT, 'src', 'pages', 'login', 'index.tsx');
const asJson = process.argv.includes('--json');
const log = (...a) => { if (!asJson) console.log(...a); };

const source = readFileSync(SRC, 'utf8');
const loginSrc = readFileSync(LOGIN, 'utf8');

/** 编译一个源码变体（real 或 mutated）为可求值的 iife，导出 decidePostLogin。 */
async function buildVariant(srcText) {
  const harnessSrc = `${srcText}\nglobalThis.__t = { decidePostLogin: decidePostLogin };`;
  const built = await esbuild
    .build({
      stdin: { contents: harnessSrc, loader: 'ts', resolveDir: path.join(ROOT, 'src', 'services') },
      bundle: true,
      format: 'iife',
      platform: 'neutral',
      write: false,
      minify: false,
      treeShaking: false,
    })
    .catch((e) => {
      console.error('[FAIL] esbuild 编译失败：', e && e.message ? e.message : e);
      process.exit(2);
    });
  const sandbox = { console, globalThis: undefined };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  try {
    vm.runInContext(built.outputFiles[0].text, sandbox);
  } catch (e) {
    console.error('[FAIL] 求值失败：', e && e.message ? e.message : e);
    process.exit(2);
  }
  return sandbox.__t && sandbox.__t.decidePostLogin;
}

const decideReal = await buildVariant(source);
if (typeof decideReal !== 'function') {
  console.error('[FAIL] 真实 decidePostLogin 未成功导出 —— harness 没真正跑到被测逻辑（这是 harness 问题，不是通过）。');
  process.exit(2);
}

/* 变异：把「该 uid 已切换/跳过就不再提示」这条判定改成恒 false，模拟修复被回退。
 * 正确行为下这条变异必须让 switched/dismissed 用例失败 —— 否则测试是假绿。 */
const MUT_MARK = "if (input.switched || input.dismissed) return 'enter-app';";
if (!source.includes(MUT_MARK)) {
  console.error('[FAIL] 找不到变异锚点，源码可能被改写，无法做变异验证。');
  process.exit(2);
}
const mutated = source.replace(MUT_MARK, "if (false) return 'enter-app';");
const decideMut = await buildVariant(mutated);
if (typeof decideMut !== 'function') {
  console.error('[FAIL] 变异版 decidePostLogin 未成功导出。');
  process.exit(2);
}

const results = [];
function t(name, fn) {
  try {
    const ok = fn();
    if (ok === true) results.push({ name, pass: true, why: '' });
    else results.push({ name, pass: false, why: ok ? String(ok) : 'returned falsy: ' + String(ok) });
  } catch (e) {
    results.push({ name, pass: false, why: `threw: ${e.message}` });
  }
}

/* ── A. 纯函数：真实版必须全过 ── */
t('会话带手机号 → 进应用（前向兼容）', () => decideReal({ phone: '13800000000' }) === 'enter-app');
t('本次用手机号登录（identifierIsPhone）→ 不再提示切换', () =>
  decideReal({ phone: null, identifierIsPhone: true }) === 'enter-app');
t('该 uid 曾成功切换 → 进应用', () => decideReal({ phone: null, switched: true }) === 'enter-app');
t('该 uid 曾主动跳过 → 进应用（TTL 由调用方判定）', () => decideReal({ phone: null, dismissed: true }) === 'enter-app');
t('邮箱账号、从未切换/跳过 → 提示「切换账号」（可选）', () =>
  decideReal({ phone: null, switched: false, dismissed: false }) === 'show-switch');
t('phone 为空串视为无 → 仍提示', () => decideReal({ phone: '', switched: false }) === 'show-switch');
t('已切换 + 已跳过 → 进应用', () => decideReal({ phone: null, switched: true, dismissed: true }) === 'enter-app');
t('手机号优先于本地标记', () => decideReal({ phone: '13900000000', identifierIsPhone: false, switched: false, dismissed: false }) === 'enter-app');

/* 变异版：必须抓到回归 —— switched / dismissed 被忽略 */
const mutFailures = [
  { label: 'switched', input: { phone: null, switched: true } },
  { label: 'dismissed', input: { phone: null, dismissed: true } },
].filter((c) => decideMut(c.input) !== 'enter-app');
t('变异验证：回退「按 uid 的免提示标记」后测试能抓住', () => {
  if (mutFailures.length === 0) return '变异版未产生任何误判 —— 测试没能抓住回归（假绿）';
  return true;
});

/* ── B. 页面行为形状（P1-2 / P2-2 / P2-10 / P3-1 / P3-2） ── */

t('P1-2 目标号码已存在 ⇒ 中止（进入 blocked 态，不再往下验证）', () => {
  const blockedAt = loginSrc.indexOf('setBindBlocked(true)');
  if (blockedAt < 0) return '没有 setBindBlocked(true) —— 已存在账号仍可能被迁移';
  // 必须在写任何数据之前：blocked 分支紧跟在 sendLoginCode 的 isExistingUser 判断里
  const seg = loginSrc.slice(blockedAt - 600, blockedAt + 400);
  return /isExistingUser/.test(seg) || 'blocked 分支不在 isExistingUser 判断附近';
});

t('P1-2 明确告知「该手机号已有账号，不能把当前数据迁进去」', () => {
  return /auth\.switchTargetExists/.test(loginSrc) || '没有使用专用文案键 auth.switchTargetExists';
});

t('P1-2 迁移前二次确认，且展示条目数', () => {
  const hasModal = /showModal\(\{[\s\S]{0,400}auth\.switchConfirmBody/.test(loginSrc);
  const hasCount = /switchConfirmBody'\)[\s\S]{0,120}\.replace\('\{n\}'/.test(loginSrc);
  if (!hasModal) return '没有二次确认弹窗';
  if (!hasCount) return '二次确认没有带可迁移条目数';
  return true;
});

t('P1-2 快照在 verifyLoginCode **之前**读（切了会话就读不到旧数据）', () => {
  const snap = loginSrc.indexOf('const kvSnapshot = await kvGetAll()');
  const verify = loginSrc.indexOf('const res = await verifyLoginCode(', snap > 0 ? snap : 0);
  return snap > 0 && verify > snap ? true : '快照不在 verify 之前，或找不到快照';
});

t('P1-2 写入保留 migrated-from（含条目数）', () => {
  return /key: 'migrated-from'/.test(loginSrc) && /items: count/.test(loginSrc);
});

t('P1-2 迁移是复制：该流程里不得调用 kvClear / kvDeleteKeys（旧账号数据必须保留）', () => {
  const start = loginSrc.indexOf('const doBindVerify = async () =>');
  const end = loginSrc.indexOf('const skipBind = () =>');
  if (start < 0 || end < start) return '找不到 doBindVerify 函数体';
  const body = loginSrc.slice(start, end);
  return !/kvClear|kvDeleteKeys/.test(body) || '迁移流程里出现删除旧账号数据的调用';
});

t('P2-2 标记按 uid 作用域（switchDoneKey / switchDismissKey），不再读设备级旧键', () => {
  const usesScoped = /switchDoneKey\(uid\)/.test(loginSrc) && /switchDismissKey\(uid\)/.test(loginSrc);
  const readsLegacy = /getStorageSync\('sxm-phone-bind-done'\)/.test(loginSrc);
  if (!usesScoped) return '没有按 uid 读写标记';
  if (readsLegacy) return '仍在读设备级 sxm-phone-bind-done';
  return true;
});

t('P2-2 「暂不切换」不再由「连续输错 3 次」触发，且始终可达', () => {
  if (/bindFailCount/.test(loginSrc)) return '仍存在 bindFailCount（连错 3 次给出口）';
  if (!/onClick=\{skipBind\}/.test(loginSrc)) return '找不到 skipBind 的入口';
  // 反面：不能又被包进「只有 bindTrouble 才显示」的条件里
  const wrapped = /\{bindTrouble \?[\s\S]{0,200}skipBind/.test(loginSrc);
  return !wrapped || '「暂不切换」仍被条件包住（收不到短信的人会被锁死）';
});

t('P2-1 「不记住」在登录成功时写临时会话记录（不是只改勾选框）', () => {
  const hasApply = /function applySessionPersistence/.test(loginSrc);
  const callsEphemeral = /markEphemeralSession\(uid\)/.test(loginSrc);
  const callsPersistent = /markPersistentSession\(\)/.test(loginSrc);
  return hasApply && callsEphemeral && callsPersistent || '缺少 applySessionPersistence / 两个写入分支';
});

t('P2-10 验证码/重置场景把 invalid-request 映射为「验证码不正确或已过期」', () => {
  if (!/function otpErrText/.test(loginSrc)) return '没有 otpErrText';
  const submitOtpBody = loginSrc.slice(loginSrc.indexOf('const submitOtp = async'), loginSrc.indexOf('const submitPassword = async'));
  const submitResetBody = loginSrc.slice(loginSrc.indexOf('const submitReset = async'), loginSrc.indexOf('function goToApp'));
  const okOtp = /setError\(otpErrText\(res\.error, t\)/.test(submitOtpBody);
  const okReset = /setError\(otpErrText\(res\.error, t\)/.test(submitResetBody);
  if (!okOtp) return 'submitOtp 未使用 otpErrText';
  if (!okReset) return 'submitReset 未使用 otpErrText';
  // 密码登录必须保持反枚举通用文案
  const pwdBody = loginSrc.slice(loginSrc.indexOf('const submitPassword = async'), loginSrc.indexOf('const startReset = async'));
  return /safeAuth|signInWithPassword/.test(pwdBody) && /auth\.errWrongCredentials/.test(pwdBody)
    ? true
    : '密码登录的反枚举文案被改动';
});

t('P3-1 发码成功不再提示「该手机号已注册」', () => {
  if (/auth\.alreadyRegistered/.test(loginSrc)) return '仍在用 auth.alreadyRegistered';
  // 也不能再按 isExistingUser 自动切页签（切页签本身就是「已注册」的信号）
  if (/if \(tab === 'signup' && res\.data\.isExistingUser\)/.test(loginSrc)) {
    return '发码分支仍按 isExistingUser 自动切到验证码页签（等于告诉对方号码已注册）';
  }
  return true;
});

t('P3-2 注册与重置都过统一密码策略（checkPassword）', () => {
  const signup = /const chk = checkPassword\(password, account\)/.test(loginSrc);
  const reset = (loginSrc.match(/checkPassword\(password, account\)/g) || []).length >= 2;
  const pwdRule = /auth\.errPasswordWeak/.test(loginSrc);
  return signup && reset && pwdRule || '注册/重置未同时接入 checkPassword 或缺少弱口令文案';
});

t('P3-2 有强度提示（三档文案键被引用）', () => {
  return /auth\.pwdStrengthWeak/.test(loginSrc) && /auth\.pwdStrengthFair/.test(loginSrc) && /auth\.pwdStrengthStrong/.test(loginSrc);
});

/* ── C. 密码策略**真跑**（P3-2）：把 utils/passwordPolicy.ts 编译出来跑表 ── */
const policySrc = readFileSync(path.join(ROOT, 'src', 'utils', 'passwordPolicy.ts'), 'utf8');
const policyBuilt = await esbuild
  .build({
    stdin: { contents: `${policySrc}\nglobalThis.__p = { checkPassword: checkPassword, passwordStrength: passwordStrength };`, loader: 'ts', resolveDir: path.join(ROOT, 'src', 'utils') },
    bundle: true, format: 'iife', platform: 'neutral', write: false, treeShaking: false,
  })
  .catch((e) => {
    console.error('[FAIL] passwordPolicy 编译失败：', e && e.message ? e.message : e);
    process.exit(2);
  });
const ps = { console, globalThis: undefined };
ps.globalThis = ps;
vm.createContext(ps);
vm.runInContext(policyBuilt.outputFiles[0].text, ps);
const P = ps.__p;
if (!P || typeof P.checkPassword !== 'function') {
  console.error('[FAIL] passwordPolicy 未成功导出 checkPassword');
  process.exit(2);
}
const weakList = ['12345678', 'password', '11111111', 'abc12345', 'qwerty123', '1qaz2wsx', 'woaini1314'];
t('P3-2 常见弱口令全部被拒（12345678 / password / 11111111 / 连续键盘…）', () =>
  weakList.every((w) => P.checkPassword(w).ok === false) || `仍放行: ${weakList.filter((w) => P.checkPassword(w).ok).join(', ')}`);
t('P3-2 少于 8 位被拒（issue=short）', () => P.checkPassword('a1B2c3').issue === 'short');
t('P3-2 密码 = 手机号被拒（same-as-account）', () =>
  P.checkPassword('13800138000', '13800138000').issue === 'same-as-account');
t('P3-2 密码 = 邮箱本地部分被拒', () => P.checkPassword('geraldnelson', 'geraldnelson@example.com').issue === 'same-as-account');
t('P3-2 足够强的密码放行（≥12 位 + 多字符类）', () => P.checkPassword('Xk9#mQ2pLz7vN').ok === true);
t('P3-2 强度提示分档正确（弱/中/强）', () =>
  P.passwordStrength('12345678') === 'weak' &&
  P.passwordStrength('Xk9#mQ2pLz') === 'fair' &&
  P.passwordStrength('Xk9#mQ2pLz7vN') === 'strong');
t('P3-2 登录页不再用裸长度做唯一判据（无 password.length < 8 的策略分支）', () =>
  !/isSignup && password\.length < 8/.test(loginSrc) && !/if \(password\.length < 8\)/.test(loginSrc));

/* ── 汇总 ── */
const failed = results.filter((r) => !r.pass);
const out = { status: failed.length ? 'FAIL' : 'PASS', pass: results.length - failed.length, total: results.length, failures: failed };
if (asJson) {
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log(`\n登录后「切换到手机号账号」门禁（P1-2/P2-2）—— ${out.status}  ${out.pass}/${out.total}`);
  for (const r of results) console.log(`  [${r.pass ? 'PASS' : 'FAIL'}] ${r.name}${r.why ? '  ← ' + r.why : ''}`);
}
process.exit(failed.length ? 1 : 0);
