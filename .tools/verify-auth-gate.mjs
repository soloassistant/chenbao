/**
 * 门禁：登录门禁「拦得住」（2026-11-30）
 *
 * 守的是用户实测的两件事：「不登录可以直接进」「热点随时登录刷新」。
 * 改前：门禁只在 App.useDidShow 里异步 reLaunch —— ① children 无条件渲染，
 * 重定向前受保护页已渲染、数据已加载，访客能看能用；② H5 导航不触发
 * useDidShow（app.tsx 内实测注释），会话过期后应用内导航不再过门禁；
 * ③ 会话检查 promise 一直 pending 时 authed 恒 null ⇒ 门禁 fail-open（能进能点）。
 *
 * 现在：① 门禁抽成 runAuthGate，H5 路由跟随时每次导航复查；
 *       ② authed 三态（null=检查中 / true / false），**未确认即拦**（authed !== true），
 *          盖在 children 之上、同意层之下 —— 不卸载 children，避免 Taro 页面生命周期
 *          被打断的白屏坑；③ 会话检查失败 ⇒ fail-closed（按未登录处理）；
 *       ④ needsAuthGate 仍只对 H5 开启。
 *
 * 判别力自证：AUTH_APP_SRC=<改动前 app.tsx> 跑同一脚本必须 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? `  | ${detail}` : ''}`); }
};

// 支持 AUTH_APP_SRC 指向改动前的 app.tsx（判别力自证）；绝对路径直接用
const appSrcPath = process.env.AUTH_APP_SRC && path.isAbsolute(process.env.AUTH_APP_SRC)
  ? process.env.AUTH_APP_SRC
  : path.join(ROOT, process.env.AUTH_APP_SRC || 'src/app.tsx');
const appSrc = fs.readFileSync(appSrcPath, 'utf8');
const authSrc = read('src/services/cloudAuth.ts');

/* A1 门禁跟随路由：H5 每次导航都复查（修「应用内导航不触发门禁」） */
ok('A1 门禁抽成 runAuthGate 并在 useDidShow 调用',
  appSrc.includes('const runAuthGate = useCallback((currentRoute: string) => {') &&
  appSrc.includes('runAuthGate(nextRoute);'), '');
ok('A1b H5 路由跟随 effect 每次导航复查门禁（在 runAuthGate 定义之后）',
  appSrc.includes('runAuthGate(route);') && appSrc.includes('[route, runAuthGate]'), '');

/* A2 未登录明确判负 ⇒ 全屏墙（修「不登录可以直接进」）
   ★ 2026-12-08 P1-1：开关从「路由字符串是 login」改成「登录页真的在屏」。
     旧条件 `authed !== true && !isLoginPage` 会让 hash 一变 login 墙就撤，
     而迟到的初始页 render 会把受保护页顶到登录页之上（实测：登录页内改 hash 到
     ledger，63 个 80ms 采样点全部露出）。 */
ok('A2 全屏墙条件：未确认即拦（authed !== true）且按「登录页真在屏」放行',
  appSrc.includes('const gateBlocked = needsAuthGate && authed !== true && !(loginOnScreen && !gateHold);') &&
  !appSrc.includes('authed !== true && !isLoginPage'), '');
ok('A2a 墙在 isLoginPage 外壳之外（否则路由一变 login，整块墙连卸载都没了）',
  appSrc.indexOf('{gateBlocked ? (') > 0 &&
  appSrc.indexOf('{gateBlocked ? (') < appSrc.indexOf('{isLoginPage ? null : ('), '');
ok('A2b 墙是全屏 fixed 层（不是卸载 children —— 卸载会打断 Taro 生命周期实测白屏）',
  appSrc.includes('{langReady ? props.children : null}') &&
  appSrc.includes("position: 'fixed'"), '');
ok('A2c 墙用独立层级变量 --z-auth-gate（不与同意层共用层级）',
  appSrc.includes('--z-auth-gate'), '');
/* A2c2 验真实层级，而不是源码位置顺序：
   同 z-index 时谁在上面只取决于 DOM 顺序（巧合，不是契约）⇒ 必须比数值。
   解析 app.scss 里的 CSS 变量定义，两条断言都对引号/缩进不敏感。 */
/* app.scss 同样可指向改动前的版本（判别力自证 / CSS 变异需要）。
   否则层级变量被改坏 ⇒ 这类改动门禁看不见（读的是当前文件，篡改）。 */
const cssSrcPath = process.env.AUTH_CSS_SRC && path.isAbsolute(process.env.AUTH_CSS_SRC)
  ? process.env.AUTH_CSS_SRC
  : path.join(ROOT, process.env.AUTH_CSS_SRC || 'src/app.scss');
const cssSrc = fs.readFileSync(cssSrcPath, 'utf8');
function cssVarNum(name) {
  const m = cssSrc.match(new RegExp('--' + name + '\\s*:\\s*(\\d+)'));
  return m ? Number(m[1]) : null;
}
const zConsent = cssVarNum('z-consent');
const zGate = cssVarNum('z-auth-gate');
ok('A2c2 同意层层级高于门禁墙（法务先行：新访客先看到同意层）',
  zConsent !== null && zGate !== null && zConsent > zGate &&
  appSrc.includes('var(--z-auth-gate'), '');
ok('A2d 墙上的「去登录」先 markGateRedirect 再 reLaunch（与门禁同口径）',
  appSrc.includes("void Taro.reLaunch({ url: '/pages/login/index' });") &&
  appSrc.includes('markGateRedirect();'), '');
ok('A2e 检查中（authed===null）也拦，且有独立文案（不许 fail-open）',
  appSrc.includes("t('auth.gateVerifying')") && !appSrc.includes('正在验证登录状态'), '');
const catchIdx = appSrc.indexOf("console.error('[App] 会话检查失败:'");
ok('A2f 会话检查失败 ⇒ fail-closed（判负，不卡在检查中）',
  catchIdx >= 0 && appSrc.indexOf('setAuthed(false);', catchIdx) > catchIdx, '');

/* A3 authed 三态：null=检查中（不闪墙给登录用户，登录用户进得快） */
ok('A3 authed 初值三态（H5=null 未知，weapp=true）',
  appSrc.includes('useState<boolean | null>(() => (needsAuthGate ? null : true))'), '');

/* A4 门禁仍只对 H5 开启（weapp 身份由微信提供） */
ok('A4 needsAuthGate 仍 = H5（weapp 不拦）',
  authSrc.includes('export const needsAuthGate = H5'), '');

/* A5 原有重定向语义保留（reLaunch + 失败留痕） */
ok('A5 门禁重定向失败必须留痕（console.error，不会被生产构建剔除）',
  appSrc.includes("console.error('[App] 门禁重定向登录页失败:', err);"), '');

/* A6 本地过期预判（2026-12-01）：SDK 刷新会话的那一个网络往返里，
   受保护内容必须已经挡住 —— 否则窗口 = 一个 refresh RTT（实测 150ms 仍命中晨报正文）。 */
ok('A6 cloudAuth 提供本地过期预判（读 expiresAt，不发网络请求）',
  authSrc.includes('export function isStoredSessionExpiring(): boolean') &&
  authSrc.includes('SESSION_EXPIRY_LEEWAY_MS'), '');
ok('A6b 本地预判真的看 expiresAt（不是恒 false 的空壳）',
  // 2026-12-08：解析逻辑抽到 sessionBus.readStoredExpiresAt（P2-1/P2-3 共用），
  // 断言从「必须有 parsed.expiresAt」改为「必须有 expiresAt 与提前量比较」，
  // 并额外要求它真的来自本地会话键的解析（防止有人改成恒 false 的空壳）。
  /expiresAt\s*-\s*Date\.now\(\)\s*<\s*SESSION_EXPIRY_LEEWAY_MS/.test(authSrc) &&
    /readStoredExpiresAt\(\)/.test(authSrc), '');
ok('A6c 路由复查前先盖墙（本地已过期 ⇒ authed=null ⇒ 墙挡住受保护内容）',
  appSrc.includes('if (isStoredSessionExpiring()) setAuthed(null);') &&
  appSrc.indexOf('if (isStoredSessionExpiring()) setAuthed(null);') <
    appSrc.indexOf('runAuthGate(route);'), '');

/* A7 登录态变化订阅：会话在服务端失效 / 被登出时，不换页也必须能锁上 */
ok('A7 App 订阅登录态变化（authed 随会话失效同步）',
  appSrc.includes('onAuthSessionChange(') && appSrc.includes('setAuthed(!!session);'), '');
ok('A7b 忽略 SDK 的 INITIAL_SESSION（带的是本地存储里的旧会话，用它会假绿）',
  appSrc.includes("if (event === 'INITIAL_SESSION') return;"), '');

/* A8 会话检查超时兜底：永不 settle 时门禁必须有终点（否则用户永远转圈） */
ok('A8 会话检查有超时兜底（永不 settle 时不永远转圈）',
  appSrc.includes('SESSION_CHECK_TIMEOUT_MS') && appSrc.includes('timedOut = true;'), '');
ok('A8b 超时不当成未登录（保持未确认，不误杀成「重新输密码」）',
  /timedOut = true;[\s\S]{0,200}?setAuthed\(null\);/.test(appSrc) &&
  !/timedOut = true;[\s\S]{0,200}?setAuthed\(false\);/.test(appSrc), '');
ok('A8c 墙的「去登录」只在已确认未登录时 markGateRedirect（超时态允许登录页自己复查会话）',
  appSrc.includes('if (authed === false) markGateRedirect();'), '');

/* A9 登录页「真在屏」是唯一事实来源（P1-1，2026-12-08）
   墙不能再信路由字符串：hash 已经是 login 时，受保护页仍可能可见可点。 */
const loginSrc = read('src/pages/login/index.tsx');
ok('A9 登录页上报 onShow / onHide（页面自己的生命周期，不是路由字符串）',
  loginSrc.includes('useDidShow(') && loginSrc.includes('AUTH_LOGIN_SHOW_EVENT') &&
  loginSrc.includes('useDidHide(') && loginSrc.includes('AUTH_LOGIN_HIDE_EVENT'), '');
ok('A9b App 订阅三个事件（show / hide / success）',
  appSrc.includes('AUTH_LOGIN_SHOW_EVENT, onLoginShow') &&
  appSrc.includes('AUTH_LOGIN_HIDE_EVENT, onLoginHide') &&
  appSrc.includes('AUTH_LOGIN_SUCCESS_EVENT, onLoginSuccess'), '');
ok('A9c 登录成功后先发「成功」再跳（否则 onHide 会被当成被顶掉，把人弹回登录页）',
  loginSrc.indexOf('AUTH_LOGIN_SUCCESS_EVENT') > 0 &&
  loginSrc.indexOf('AUTH_LOGIN_SUCCESS_EVENT') < loginSrc.indexOf("Taro.switchTab({ url: '/pages/briefing/index' })"), '');

/* A10 被顶掉后的恢复必须等这一轮 render 落地（立刻 reLaunch 会被 in-flight render 吃掉） */
ok('A10 登录页被顶掉后延时重送，并以页面栈顶是否为 login 判定',
  appSrc.includes('const resendLogin') && appSrc.includes('topIsLogin()') &&
  /resendLogin = \(\) => \{[\s\S]{0,400}?setTimeout\(/.test(appSrc), '');
ok('A10b onShow 不等于在屏：栈顶不是 login 时保持墙',
  /const onLoginShow = \(\) => \{[\s\S]{0,200}?if \(!topIsLogin\(\)\)/.test(appSrc), '');

/* A11 零帧兜底：异常窗口里所有 .taro_page 先不可见（React 墙要等下一帧才画得出来） */
ok('A11 未登录异常窗口同步挂 body.auth-gate-blocked，CSS 隐藏全部 .taro_page',
  appSrc.includes("document.body.classList.toggle('auth-gate-blocked', gateBlocked)") &&
  cssSrc.includes('body.auth-gate-blocked .taro_page') &&
  /body\.auth-gate-blocked \.taro_page\s*\{[^}]*visibility:\s*hidden\s*!important/.test(cssSrc), '');
ok('A11b 撤墙要求登录页 DOM 真的画出来（只看栈顶不够：旧页还没隐藏的那一帧会露出）',
  appSrc.includes('const loginPainted = () =>') &&
  appSrc.includes('if (!topIsLogin() || !loginPainted())'), '');

console.log(`\n_RESULT pass=${pass} fail=${fail} total=${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
