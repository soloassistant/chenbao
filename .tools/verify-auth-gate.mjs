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
/* app.scss 同样可指向改动前版本（判别力自证 / CSS 变异需要）——
   否则「层级变量被改坏」这类改动门禁看不见（读的是当前文件，恒真）。 */
const cssSrcPath = process.env.AUTH_CSS_SRC && path.isAbsolute(process.env.AUTH_CSS_SRC)
  ? process.env.AUTH_CSS_SRC
  : path.join(ROOT, process.env.AUTH_CSS_SRC || 'src/app.scss');
const cssSrc = fs.readFileSync(cssSrcPath, 'utf8');
const authSrc = read('src/services/cloudAuth.ts');

/* A1 门禁跟随路由：H5 每次导航都复查（修「应用内导航不触发门禁」） */
ok('A1 门禁抽成 runAuthGate 并在 useDidShow 调用',
  appSrc.includes('const runAuthGate = useCallback((currentRoute: string) => {') &&
  appSrc.includes('runAuthGate(nextRoute);'), '');
ok('A1b H5 路由跟随 effect 每次导航复查门禁（在 runAuthGate 定义之后）',
  appSrc.includes('runAuthGate(route);') && appSrc.includes('[route, runAuthGate]'), '');

/* A2 未登录明确判负 ⇒ 全屏墙（修「不登录可以直接进」） */
ok('A2 全屏墙条件：未确认即拦（authed !== true）',
  appSrc.includes('needsAuthGate && authed !== true && !isLoginPage'), '');
ok('A2b 墙是全屏 fixed 层（不是卸载 children —— 卸载会打断 Taro 生命周期实测白屏）',
  appSrc.includes('{langReady ? props.children : null}') &&
  appSrc.includes("position: 'fixed'"), '');
ok('A2c 墙用独立层级变量 --z-auth-gate（不与同意层共用层级）',
  appSrc.includes('--z-auth-gate'), '');
/* A2c2 验真实层级，而不是源码位置顺序：
   同 z-index 时谁在上面只取决于 DOM 顺序（巧合，不是契约）⇒ 必须比数值。
   解析 app.scss 里的 CSS 变量定义，两条断言都对引号/缩进不敏感。 */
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
  appSrc.includes('正在验证登录状态'), '');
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

console.log(`\n_RESULT pass=${pass} fail=${fail} total=${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
