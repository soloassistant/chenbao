#!/usr/bin/env node
/**
 * verify-captcha.mjs —— 登录/注册/找回密码的**人机验证接线**门禁（2026-12-10）。
 *
 * 守的是什么（这一条最贵）：
 *   发码接口在平台侧且未登录可调（2026-10-31 探针 200）。前端人机验证是唯一在我们手里的
 *   那一层。它一旦「漏了一个入口」或「降级成静默放行」，表现是**线上一切正常**，
 *   只有短信账单会说话。所以这里用机械判据锁死三件事：
 *
 *   A. 入口清单完备：src 里每一个发码调用点都必须在白名单里，且**同一个函数内**
 *      「先 `await ensureCaptchaPassed()`、后发码」——顺序反了也算红。
 *      白名单是显式表：将来新增发码入口（换绑/二次验证/…）不改这张表就红。
 *   B. 失败策略：脚本加载失败 / 控件异常必须 `{ ok: false, reason: 'unavailable' }`，
 *      不许 `{ ok: true }`（2026-11-01 那版是静默放行，已按 2026-12-10 决策反转）。
 *      并在 mock 沙箱里**真跑**源码验行为，不只读源码形状。
 *   C. 配置位：AppId 只能来自构建环境变量 TARO_APP_CAPTCHA_APPID，仓库内不得出现真实
 *      AppId 字面量。`--dist` 模式额外验「填完真的进了产物」（没有 process.env 残留）。
 *
 * 用法：
 *   node .tools/verify-captcha.mjs            # 源码 + mock 行为（默认，离线，CI 可跑）
 *   node .tools/verify-captcha.mjs --dist     # 额外检查已构建的 dist/（需先 build:h5）
 *   node .tools/verify-captcha.mjs --json     # 机器可读
 *
 * 退出码：0 = 全通过；1 = 断言失败；2 = harness 自身出错（编译/读取失败）
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');
const wantDist = process.argv.includes('--dist');
const log = (...a) => { if (!asJson) console.log(...a); };

const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const CAPTCHA_SRC = 'src/utils/captcha.ts';
const LOGIN_SRC = 'src/pages/login/index.tsx';
const CONFIG_SRC = 'config/index.ts';
const SERVICE_SRC = 'src/services/cloudAuth.ts';

const results = [];
function ok(pass, name, detail = '') {
  results.push({ pass: !!pass, name, detail });
  log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail && !pass ? `\n        ${detail}` : ''}`);
}
function bail(msg) {
  console.error(`[FATAL] ${msg}`);
  process.exit(2);
}

const captchaSrc = (() => { try { return read(CAPTCHA_SRC); } catch (e) { bail(`读不到 ${CAPTCHA_SRC}: ${e.message}`); } })();
const loginSrc = (() => { try { return read(LOGIN_SRC); } catch (e) { bail(`读不到 ${LOGIN_SRC}: ${e.message}`); } })();
const configSrc = (() => { try { return read(CONFIG_SRC); } catch (e) { bail(`读不到 ${CONFIG_SRC}: ${e.message}`); } })();

/* ───────────────────────── A. 发码入口清单（白名单 + 顺序） ─────────────────────────
 * 表里三项缺一不可：函数名 / 该函数里的发码调用 / 文件。
 * 新增发码入口必须在 SEND_SITES 里登记，否则 A2 会把它当成「未登记的发码点」判红。 */
const SEND_SITES = [
  {
    fn: 'doSendCode',
    label: '登录/注册 —— 获取短信验证码（otp / signup 两个页签共用）',
    send: 'sendLoginCode',
  },
  {
    fn: 'doBindSendCode',
    label: '登录后绑定/换绑手机号 —— 绑定弹窗发码',
    send: 'sendLoginCode',
  },
  {
    fn: 'startReset',
    label: '找回密码 —— 手机号发短信（usage=PASSWORD_RESET）',
    send: 'requestPasswordResetByPhone',
  },
  {
    fn: 'startReset',
    label: '找回密码 —— 邮箱分支（resetPasswordForEmail 发邮件，同一个闸门覆盖）',
    send: 'requestPasswordReset',
  },
];

/** 取「`const name = async () => {` … 配平右括号」的函数体（含签名），找不到返回 null。 */
function functionBlock(src, name) {
  const head = new RegExp(`const\\s+${name}\\s*=\\s*async\\s*\\(`);
  const m = head.exec(src);
  if (!m) return null;
  const braceStart = src.indexOf('{', m.index + m[0].length - 1);
  if (braceStart < 0) return null;
  let depth = 0;
  for (let i = braceStart; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { start: m.index, end: i + 1, body: src.slice(m.index, i + 1) };
    }
  }
  return null;
}

log('\n── A. 发码入口：白名单 + 「先验后发」顺序 ──');

const gateCallRe = /await\s+ensureCaptchaPassed\s*\(\s*\)/;
let orderOk = true;
const orderDetail = [];
for (const site of SEND_SITES) {
  const block = functionBlock(loginSrc, site.fn);
  if (!block) {
    orderOk = false;
    orderDetail.push(`${site.fn}: 找不到函数体（源码被重命名/搬到别的文件？）`);
    continue;
  }
  const gateIdx = block.body.search(gateCallRe);
  const sendIdx = block.body.search(new RegExp(`\\bawait\\s+${site.send}\\s*\\(`));
  if (gateIdx < 0) {
    orderOk = false;
    orderDetail.push(`${site.fn}: 缺 ensureCaptchaPassed() → 发码无门槛`);
  } else if (sendIdx < 0) {
    orderOk = false;
    orderDetail.push(`${site.fn}: 找不到 await ${site.send}(（发码方式变了？请同步白名单）`);
  } else if (gateIdx > sendIdx) {
    orderOk = false;
    orderDetail.push(`${site.fn}: 顺序反了 —— 发码在验证之前`);
  }
  // 只「调用」还不够：必须按结果拦截（不然等于白调）
  if (gateIdx >= 0) {
    const handled = /if\s*\(\s*!\s*gate\.ok\s*\)/.test(block.body.slice(gateIdx, gateIdx + 300));
    if (!handled) {
      orderOk = false;
      orderDetail.push(`${site.fn}: 调了 ensureCaptchaPassed 但没按 !gate.ok 拦截`);
    }
  }
}
ok(orderOk, `A1 全部 ${SEND_SITES.length} 个发码点都在发码前过验证并按结果拦截`, orderDetail.join('；'));

/* A4：绑定弹窗是登录后的**强制**弹层，验证组件不可用时必须开逃生口，
 * 否则被广告拦截挡掉 turing 域名的用户「发不出码也退不出去」= 锁在弹窗里。
 * fail-closed 只该堵发码，不该堵住进门。 */
{
  const bindBlock = functionBlock(loginSrc, 'doBindSendCode');
  const gateIdx = bindBlock ? bindBlock.body.search(gateCallRe) : -1;
  const tail = gateIdx >= 0 ? bindBlock.body.slice(gateIdx, gateIdx + 500) : '';
  ok(
    gateIdx >= 0 && /setBindTrouble\(\s*true\s*\)/.test(tail),
    'A4 绑定弹窗在验证组件不可用时开逃生口（setBindTrouble），不把人锁在弹窗里'
  );
}

/* A2：反向扫描 —— 登录页里所有发码调用都必须落在白名单函数内（防止新增入口漏网）。 */
const SEND_FN_RE = /\bawait\s+(sendLoginCode|requestPasswordResetByPhone|requestPasswordReset)\s*\(/g;
const sendHits = [...loginSrc.matchAll(SEND_FN_RE)].map((m) => ({ fn: m[1], index: m.index }));
const allowed = SEND_SITES.map((s) => s.send);
const blockRanges = [...new Set(SEND_SITES.map((s) => s.fn))]
  .map((fn) => ({ fn, ...functionBlock(loginSrc, fn) }))
  .filter((b) => b.start !== undefined);
const unlisted = sendHits.filter((h) => !blockRanges.some((b) => h.index >= b.start && h.index <= b.end));
const missing = allowed.filter((name) => !sendHits.some((h) => h.fn === name));
ok(
  unlisted.length === 0 && missing.length === 0 && sendHits.length === SEND_SITES.length,
  `A2 登录页发码调用点集合与白名单完全一致（源码 ${sendHits.length} 处 / 白名单 ${SEND_SITES.length} 条）`,
  [
    unlisted.length ? `白名单外的发码点 ${unlisted.length} 处: ${unlisted.map((u) => u.fn).join(', ')}` : '',
    missing.length ? `白名单登记了但源码里没有: ${missing.join(', ')}` : ''
  ].filter(Boolean).join('；')
);

/* A3：整仓不得有第二条发码通道。允许的唯一位置 = 服务层 cloudAuth.ts（它只是透传，
 * 门槛由调用方在发码前把关）+ SDK 打包体。云函数里出现短信调用同样判红。
 * ⚠️ 先剥注释再扫：dialCodes.ts 的头注释在讲探针历史，不是在发码。 */
const SEND_ANYWHERE = /(sendOtp\s*\(|resetPasswordForEmail\s*\(|\/v1\/verification)/g;
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const otherFiles = [];
function walk(dir) {
  for (const ent of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (['node_modules', 'dist', 'dist-weapp', '.git', '.worktrees'].includes(ent.name)) continue;
      walk(rel);
      continue;
    }
    if (!/\.(ts|tsx|js|mjs|cjs)$/.test(ent.name)) continue;
    if (rel === SERVICE_SRC || rel === LOGIN_SRC || rel === CAPTCHA_SRC) continue;
    if (rel.startsWith('src/assets/') || rel.startsWith('src/classroom/')) continue; // 第三方 SDK / 课堂打包体
    let text;
    try { text = stripComments(read(rel)); } catch { continue; }
    const hits = [...text.matchAll(SEND_ANYWHERE)].map((m) => m[1]);
    if (hits.length) otherFiles.push(`${rel}: ${[...new Set(hits)].join(', ')}`);
  }
}
walk('src');
walk('cloudfunctions');
ok(
  otherFiles.length === 0,
  'A3 src/ 与 cloudfunctions/ 里没有第二条发码通道（sendOtp / resetPasswordForEmail / /v1/verification 只在 cloudAuth 服务层）',
  otherFiles.join('\n        ')
);

/* ───────────────────────── B. 失败策略与运行时行为（mock，零网络） ───────────────────────── */

log('\n── B. 降级策略：失败必须拦截，且要有超时 ──');

ok(
  /if\s*\(\s*!captchaEnabled\(\)\s*\)\s*return\s*\{\s*ok:\s*true\s*\}/.test(captchaSrc),
  'B1 配置位为空时放行（「空 = 功能关闭」的约定没被改）'
);
const okTrueReturns = (captchaSrc.match(/return\s*\{\s*ok:\s*true\s*\}/g) || []).length;
ok(okTrueReturns === 1, 'B2 源码里「放行」只有一处（配置位关闭）——失败路径不得放行', `实际 ${okTrueReturns} 处`);
ok(
  /catch[\s\S]{0,240}?return\s*\{\s*ok:\s*false,\s*reason:\s*'unavailable'\s*\}/.test(captchaSrc),
  'B3 脚本加载失败 → unavailable（fail-closed）'
);
ok(
  /SCRIPT_TIMEOUT_MS/.test(captchaSrc) && /setTimeout\([\s\S]{0,80}?SCRIPT_TIMEOUT_MS/.test(captchaSrc),
  'B4 脚本下载有超时（网络黑洞不会让按钮点了没反应）'
);
ok(/CHALLENGE_TIMEOUT_MS/.test(captchaSrc), 'B5 滑块停留有超时（不把请求挂在永不 settle 的 Promise 上）');
ok(
  /ret\s*===\s*0\s*&&\s*!!r\.ticket/.test(captchaSrc),
  'B6 通过判据仍是「ret===0 且持有 ticket」（缺 ticket 的 0 不放行）'
);

/** 把 captcha.ts 编译成可在 vm 里重复求值的 iife（每个场景一份，因为配置位是模块常量）。 */
async function buildCaptchaBundle() {
  const harnessSrc = `${captchaSrc}\nglobalThis.__c = { ensureCaptchaPassed, captchaEnabled };`;
  const built = await esbuild
    .build({
      stdin: { contents: harnessSrc, loader: 'ts', resolveDir: path.join(ROOT, 'src/utils') },
      bundle: true,
      format: 'iife',
      platform: 'neutral',
      write: false,
      minify: false,
      treeShaking: false,
    })
    .catch((e) => bail(`esbuild 编译 captcha.ts 失败：${e && e.message ? e.message : e}`));
  return built.outputFiles[0].text;
}

const realSetTimeout = globalThis.setTimeout;
const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

/**
 * 受控沙箱里跑一个场景。
 *   script: 'ok' | 'error' | 'timeout'  —— script 标签的结局
 *   ctor:   'ok' | 'throw'              —— 控件构造/ show 是否抛错
 *   reply:  { ret, ticket } | null      —— 控件回调（同步触发，等价于用户点完）
 * 关键：真实 SDK 是「脚本 onload 之后」才有 window.TencentCaptcha，这里必须同样时序，
 *      否则被测代码会走「脚本已在」的短路分支，B8/B9 就成了假测。
 */
async function runScenario(bundle, { appid, taroEnv = 'h5', scenario, calls = 1 }) {
  const timers = [];
  const scripts = [];
  const sandbox = {
    console: { error: () => {}, info: () => {}, warn: () => {}, log: () => {} },
    process: { env: { TARO_ENV: taroEnv, TARO_APP_CAPTCHA_APPID: appid } },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    Promise,
    Error,
    Math,
    JSON,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.document = {
    createElement: () => {
      const el = { src: '', async: false, onload: null, onerror: null };
      scripts.push(el);
      return el;
    },
    head: { appendChild: () => {} },
  };
  vm.createContext(sandbox);
  try {
    vm.runInContext(bundle, sandbox);
  } catch (e) {
    bail(`captcha 模块求值失败：${e && e.message ? e.message : e}`);
  }
  const caps = sandbox.__c;
  if (!caps || typeof caps.ensureCaptchaPassed !== 'function') bail('captcha 模块没有导出 ensureCaptchaPassed');

  const installWidget = () => {
    sandbox.TencentCaptcha = function TencentCaptcha(appId, cb) {
      sandbox.__appidPassed = appId;
      sandbox.__widgetCount = (sandbox.__widgetCount || 0) + 1;
      return {
        show: () => {
          if (scenario.ctor === 'throw') throw new Error('widget-broken');
          if (scenario.reply) cb(scenario.reply);
        },
        destroy: () => { sandbox.__destroyed = true; },
      };
    };
  };

  const started = [caps.ensureCaptchaPassed()];
  for (let i = 1; i < calls; i++) started.push(caps.ensureCaptchaPassed());
  await flush();

  if (scenario.script === 'ok' && scripts.length) {
    installWidget(); // SDK 在脚本 onload 后才挂到 window 上
    const el = scripts[0];
    el.onload && el.onload();
  } else if (scenario.script === 'error' && scripts.length) {
    scripts[0].onerror && scripts[0].onerror();
  } else if (scenario.script === 'timeout' && scripts.length) {
    timers[0] && timers[0]();
  }
  await flush();

  // 若控件一直不回调（nocallback 场景），把剩下的定时器放掉 = 模拟「停留超时」
  if (!scenario.reply) {
    for (let i = 1; i < timers.length; i++) {
      try { timers[i](); } catch { /* 场景内异常不掩盖结果 */ }
    }
    await flush();
  }

  // 防挂死：200ms 内不 settle 就判失败（而不是把整个门禁卡住）
  const settled = await Promise.race([
    Promise.all(started.map((p) => p.then((v) => v, (e) => ({ __err: String(e) })))),
    new Promise((resolve) => realSetTimeout(() => resolve('__HANG__'), 200)),
  ]);
  if (settled === '__HANG__') return { outcome: null, outcomes: null, second: null, appid: sandbox.__appidPassed, scripts: scripts.length };
  return {
    outcome: settled[0],
    outcomes: settled,
    second: settled[1] || null,
    appid: sandbox.__appidPassed,
    scripts: scripts.length,
  };
}

const bundle = await buildCaptchaBundle();

// B7：配置位为空 → 直接放行，且不加载脚本
{
  const r = await runScenario(bundle, { appid: '', scenario: { script: 'ok', ctor: 'ok' } });
  ok(r.outcome && r.outcome.ok === true && r.scripts === 0, 'B7 AppId 为空 = 功能关闭：直接放行且不加载 TCaptcha.js', JSON.stringify(r));
}
// B8：脚本 404 / 被拦 → 必须不放行（2026-11-01 版在这里 return true）
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'error', ctor: 'ok' } });
  ok(
    r.outcome && r.outcome.ok === false && r.outcome.reason === 'unavailable',
    'B8 脚本加载失败 → unavailable（不放行）—— 2026-12-10 反转的降级策略',
    JSON.stringify(r.outcome)
  );
}
// B9：脚本永远不回（网络黑洞）→ 超时后 unavailable，不是永远挂着
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'timeout', ctor: 'ok' } });
  ok(
    r.outcome && r.outcome.ok === false && r.outcome.reason === 'unavailable',
    'B9 脚本超时 → unavailable（Promise 不会永不 settle）',
    JSON.stringify(r.outcome)
  );
}
// B10：控件抛错 → unavailable
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'ok', ctor: 'throw', reply: null } });
  ok(
    r.outcome && r.outcome.ok === false && r.outcome.reason === 'unavailable',
    'B10 控件异常 → unavailable（不放行）',
    JSON.stringify(r.outcome)
  );
}
// B11：用户关闭 / 验证失败 → cancelled（静默，不误导）
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'ok', ctor: 'ok', reply: { ret: 1, ticket: '', randstr: '' } } });
  ok(
    r.outcome && r.outcome.ok === false && r.outcome.reason === 'cancelled',
    'B11 用户关闭滑块 → cancelled（静默返回，不报错）',
    JSON.stringify(r.outcome)
  );
}
// B12：ret 0 但没有 ticket → 不放行
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'ok', ctor: 'ok', reply: { ret: 0, ticket: '', randstr: 'x' } } });
  ok(r.outcome && r.outcome.ok === false, 'B12 ret===0 但 ticket 为空 → 不放行', JSON.stringify(r.outcome));
}
// B13/B14：真的验过 → 放行，且把配置的 AppId 交给控件
{
  const r = await runScenario(bundle, { appid: '123456789', scenario: { script: 'ok', ctor: 'ok', reply: { ret: 0, ticket: 'tk-1', randstr: 'rs-1' } } });
  ok(r.outcome && r.outcome.ok === true, 'B13 ret===0 且有 ticket → 放行', JSON.stringify(r.outcome));
  ok(r.appid === '123456789', 'B14 控件拿到的是配置位注入的 AppId', String(r.appid));
}
// B15：weapp 端不启用（那里没有短信通道）
{
  const r = await runScenario(bundle, { appid: '123456789', taroEnv: 'weapp', scenario: { script: 'ok', ctor: 'ok' } });
  ok(r.outcome && r.outcome.ok === true && r.scripts === 0, 'B15 小程序端不加载验证码（无短信通道）', JSON.stringify(r));
}
// B16：连点两次（并发调用）→ 第二次直接按「没验」处理，不另开滑块（否则最坏多发一条短信）
{
  const r = await runScenario(bundle, {
    appid: '123456789',
    calls: 2,
    scenario: { script: 'ok', ctor: 'ok', reply: { ret: 0, ticket: 'tk-1', randstr: 'rs-1' } },
  });
  ok(
    r.outcomes && r.outcome.ok === true && r.second && r.second.ok === false && r.second.reason === 'cancelled',
    'B16 并发两次调用：第一次正常验过，第二次静默取消（不另开滑块）',
    JSON.stringify(r.outcomes)
  );
  ok(r.scripts === 1, 'B17 并发两次也只加载一次脚本 / 只弹一个滑块', `scripts=${r.scripts}`);
}

/* ───────────────────────── C. 配置位与「仓库内无真实 AppId」 ───────────────────────── */

log('\n── C. 配置位与 AppId 边界 ──');
ok(
  /'process\.env\.TARO_APP_CAPTCHA_APPID'\s*:\s*JSON\.stringify/.test(configSrc),
  'C1 config/index.ts 用完整 process.env 键注入 TARO_APP_CAPTCHA_APPID（裸键替换不到，会 process is not defined）'
);
ok(
  /process\.env\.TARO_APP_CAPTCHA_APPID/.test(captchaSrc) &&
    !/CAPTCHA_APPID\s*=\s*['"]\d+['"]/.test(captchaSrc),
  'C2 captcha.ts 从环境变量读 AppId，没有写死的数字字面量'
);
const appidEnv = (process.env.TARO_APP_CAPTCHA_APPID || '').trim();
if (appidEnv) {
  ok(/^\d{6,12}$/.test(appidEnv), 'C3 构建机注入的 AppId 形态合法（纯数字，6–12 位）', `实际长度 ${appidEnv.length}`);
  // 仓库内不得出现真实 AppId：扫源码/配置/文档（dist 由 C7 单独处理）
  const leaks = [];
  const scan = (dir) => {
    for (const ent of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (ent.isDirectory()) {
        if (['node_modules', 'dist', 'dist-weapp', '.git', '.worktrees'].includes(ent.name)) continue;
        scan(path.posix.join(dir, ent.name));
        continue;
      }
      if (!/\.(ts|tsx|js|mjs|cjs|json|md|yml|yaml)$/.test(ent.name)) continue;
      const rel = path.posix.join(dir, ent.name);
      try {
        if (read(rel).includes(appidEnv)) leaks.push(rel);
      } catch { /* 二进制/权限问题跳过 */ }
    }
  };
  for (const d of ['src', 'config', 'docs', 'cloudfunctions', '.github']) {
    if (existsSync(path.join(ROOT, d))) scan(d);
  }
  ok(leaks.length === 0, 'C4 构建机上的真实 AppId 没有被写进仓库任何文件', leaks.join(', '));
} else {
  log('SKIP  C3/C4 构建机未设 TARO_APP_CAPTCHA_APPID（出厂状态：功能关闭），跳过「真实值不入库」的动态检查');
}

if (wantDist) {
  const distDir = path.join(ROOT, 'dist');
  const jsDir = path.join(distDir, 'js');
  if (!existsSync(jsDir)) {
    ok(false, 'C5 --dist 需要先构建 dist/（找不到 dist/js）');
  } else {
    const bundles = readdirSync(jsDir).filter((f) => f.endsWith('.js'));
    const joined = bundles.map((f) => readFileSync(path.join(jsDir, f), 'utf8')).join('\n');
    ok(joined.includes('turing.captcha.qcloud.com'), 'C5 产物里包含天御脚本地址（接线层真进了包）');
    ok(!joined.includes('process.env.TARO_APP_CAPTCHA_APPID'), 'C6 产物里没有 process.env 残留（defineConstants 真的替换了）');
    if (appidEnv) {
      ok(joined.includes(appidEnv), `C7 配置的 AppId 真进了产物（${appidEnv.length} 位数字，值不打印）`);
    } else {
      log('SKIP  C7 未设 TARO_APP_CAPTCHA_APPID，产物应为「功能关闭」状态');
    }
  }
}

/* ───────────────────────── 汇总 ───────────────────────── */
const failed = results.filter((r) => !r.pass);
log(`\n${failed.length === 0 ? 'PASS' : 'FAIL'}  captcha 接线门禁：${results.length - failed.length}/${results.length} 通过`);
if (asJson) console.log(JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
