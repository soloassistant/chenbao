#!/usr/bin/env node
/**
 * verify-session-multitab.mjs —— 多标签退出 / 会话到期主动盖墙（P2-3，2026-12-08）
 *
 * 守的三条运行时事实（改前一条都不成立）：
 *   ① A 标签退出（清掉会话键）⇒ B 标签**立即**盖墙并回登录页，不用等 B 自己切页/发请求；
 *   ② 会话到期（expiresAt - 90s 到点，定时器触发）⇒ 不导航也主动盖墙并回登录页；
 *   ③ 切回前台（visibilitychange）时复查一次 —— 后台标签的定时器会被节流。
 *
 * 桩的 getSession 在 expiresAt 过期后返回 null（等价于刷新失败被 SDK abandon），
 * 这样断言的是「门禁是否真的重新查了」，而不只是「有没有画一个墙」。
 *
 * 用法: node .tools/verify-session-multitab.mjs [--dist=dist]
 * 退出码：0 = 全绿 / 1 = 断言失败 / 2 = harness 出错
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def = '') => {
  const hit = argv.find((s) => s === `--${name}` || s.startsWith(`--${name}=`));
  if (!hit) return def;
  const eq = hit.indexOf('=');
  return eq > 0 ? hit.slice(eq + 1) : '1';
};
const DIST = path.resolve(ROOT, arg('dist', 'dist'));
const CHROME =
  process.env.CHROME_BIN ||
  (process.platform === 'win32'
    ? 'C:\\Users\\geral\\.agent-browser\\browsers\\chrome-154.0.8037.92\\chrome.exe'
    : '/usr/bin/google-chrome');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const harnessError = (msg) => {
  console.log(`  SKIP ${msg}`);
  process.exit(2);
};
if (!fs.existsSync(path.join(DIST, 'index.html'))) harnessError(`dist 不存在：${DIST}（先构建 H5）`);
if (!fs.existsSync(CHROME)) harnessError(`找不到 Chrome：${CHROME}`);

const keysSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'cloudKeys.ts'), 'utf8');
const PUB_MATCH = /CLOUD_PUBLISHABLE_KEY = '([^']+)'/.exec(keysSrc);
if (!PUB_MATCH) harnessError('读不到 CLOUD_PUBLISHABLE_KEY');
const SESSION_KEY = `workbuddy-cloud.session.${PUB_MATCH[1]}`;

/* ---------------- 静态服务 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon'
};
const server = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u.startsWith('/.cloud/') || u.startsWith('/api/')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end('{"error":"gate-no-cloud"}');
  }
  let f = path.join(DIST, u.replace(/^\/+/, ''));
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(DIST, 'index.html');
  if (!fs.existsSync(f)) {
    res.writeHead(404);
    return res.end('nf');
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/* ---------------- 桩：按 expiresAt 判定会话是否还有效 ---------------- */
const makeStub = () => `(function(){
  var KEY = ${JSON.stringify(SESSION_KEY)};
  function read(){
    try { var raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : null; } catch(e){ return null; }
  }
  function clear(){ try { localStorage.removeItem(KEY); } catch(e){} }
  var listeners = [];
  function emit(ev, s){ listeners.forEach(function(cb){ try { cb(ev, s); } catch(e){} }); }
  var user = { id: 'u-gate-2', name: 'Gate', avatarUrl: '', isAnonymous: false, raw: {} };
  var auth = {
    getSession: function(){
      var s = read();
      if (!s || !s.refreshToken) return Promise.resolve({ data: null, error: null });
      // 本门禁离线：进入「到期前 90s」就等于刷新失败 ⇒ 清掉并返回 null。
      // 这正是用户不导航也会撞上的那种情况（网络断了/刷新令牌失效）。
      var expiring = typeof s.expiresAt === 'number' && s.expiresAt - Date.now() < 90000;
      if (expiring) { clear(); return Promise.resolve({ data: null, error: null }); }
      return Promise.resolve({ data: { user: s.user || user }, error: null });
    },
    sendOtp: function(){ return Promise.resolve({ data: { verificationId: 'v', isExistingUser: false }, error: null }); },
    verifyOtp: function(){ return Promise.resolve({ data: null, error: { kind: 'invalid-request', message: 'gate' } }); },
    signInWithPassword: function(){ return Promise.resolve({ data: null, error: { message: 'gate' } }); },
    signOut: function(){ clear(); emit('SIGNED_OUT', null); return Promise.resolve({ data: null, error: null }); },
    resetPasswordForEmail: function(){ return Promise.resolve({ data: null, error: { message: 'gate' } }); },
    resetPasswordForOld: function(){ return Promise.resolve({ data: null, error: { message: 'gate' } }); },
    onAuthStateChange: function(cb){
      listeners.push(cb);
      setTimeout(function(){ try { cb('INITIAL_SESSION', null); } catch(e){} }, 0);
      return function(){ listeners = listeners.filter(function(x){ return x !== cb; }); };
    }
  };
  function makeQuery(){
    var payload = Promise.resolve({ data: [], error: null, count: 0 });
    var api = new Proxy({}, { get: function(_, prop){
      if (prop === 'then') return function(a,b){ return payload.then(a,b); };
      if (prop === 'catch') return function(b){ return payload.catch(b); };
      if (prop === 'finally') return function(f){ return payload.finally(f); };
      return function(){ return api; };
    }});
    return api;
  }
  var STUBOBJ = {
    createWorkBuddyCloud: function(){
      return { auth: auth, database: { rpc: function(){ return Promise.resolve({ data: 0, error: null }); }, from: function(){ return makeQuery(); } },
        llm: { chat: { completions: { create: function(){ return Promise.reject(new Error('gate')); } } } },
        storage: { upload: function(){ return Promise.reject(new Error('gate')); } } };
    },
    __gate: true
  };
  try { Object.defineProperty(window, 'WorkBuddyCloud', { value: STUBOBJ, writable: false, configurable: false, enumerable: true }); }
  catch(e) { window.WorkBuddyCloud = STUBOBJ; }
})();`;

/* 每个标签页预置一个会话（expiresOffsetMs 相对打开时刻） */
const seedScript = (expiresOffsetMs) => `(function(){
  try {
    localStorage.setItem('onboarded-v2', JSON.stringify({ data: true }));
    localStorage.setItem('privacy-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now() } }));
    localStorage.setItem('health-data-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now(), device: 'h5' } }));
    localStorage.setItem('location-cross-border-consent', JSON.stringify({ data: true }));
    localStorage.setItem('sxm-remember-login', JSON.stringify({ data: true }));
    localStorage.setItem(${JSON.stringify(SESSION_KEY)}, JSON.stringify({
      user: { id: 'u-gate-2', name: 'Gate', avatarUrl: '', isAnonymous: false, raw: {} },
      accessToken: 'gate-access',
      refreshToken: 'gate-refresh',
      expiresAt: Date.now() + ${Number(expiresOffsetMs)}
    }));
  } catch(e) {}
})();`;

/* ---------------- CDP ---------------- */
const port = 9700 + Math.floor(Math.random() * 90);
const udd = path.join(os.tmpdir(), `sess-multitab-${Date.now()}`);
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--no-proxy-server',
    '--hide-scrollbars',
    '--disable-dev-shm-usage',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${udd}`,
    '--window-size=390,844',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

async function endpoint() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (r.ok) return await r.json();
    } catch {
      /* not ready */
    }
    await sleep(250);
  }
  return null;
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('EVAL: ' + (r.exceptionDetails.text || ''));
    return r.result.value;
  }
}

const ver = await endpoint();
if (!ver) harnessError('CDP endpoint 未就绪');

/** 打开一个标签页；clear=true 先清 origin 存储（避免上一场景串味） */
async function openTab(url, expiresOffsetMs, clear = false) {
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('ws 失败')), { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  if (clear) {
    await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage,session_storage' });
  }
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: makeStub() });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: seedScript(expiresOffsetMs) });
  await cdp.send('Page.navigate', { url });
  return cdp;
}

const OBSERVE = `(() => {
  const inputs = [...document.querySelectorAll('input')].filter((el) => el.getBoundingClientRect().width > 0);
  const hasSubmit = [...document.querySelectorAll('*')].some((n) => {
    const c = typeof n.className === 'string' ? n.className : '';
    return c.split(/\\s+/).some((x) => x.indexOf('__submit_') >= 0) && n.getBoundingClientRect().width > 0;
  });
  const wall = [...document.querySelectorAll('[role="alertdialog"]')].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  const blocked = document.body.classList.contains('auth-gate-blocked');
  // 「真的进了应用」的判据：TabBar 可见（登录页用 body.is-login-page 把它关掉）。
  // 不能用「没有登录按钮」—— 页面刚打开时确实没有按钮，那是空白，不是应用。
  const tabbar = document.querySelector('.weui-tabbar');
  const tabbarVisible = !!tabbar && getComputedStyle(tabbar).display !== 'none' && tabbar.getBoundingClientRect().height > 0;
  return JSON.stringify({
    hash: location.hash,
    hasLoginForm: hasSubmit && inputs.length > 0,
    tabbarVisible,
    wall,
    blocked,
    hasSessionKey: !!localStorage.getItem(${JSON.stringify(SESSION_KEY)})
  });
})()`;

async function waitFor(cdp, pred, limitMs = 12000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < limitMs) {
    last = JSON.parse(await cdp.eval(OBSERVE));
    if (pred(last)) return last;
    await sleep(120);
  }
  return last;
}

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass });
  console.log(`  ${pass ? '✓' : '✗'} ${name}  ${JSON.stringify(detail || {})}`);
};

console.log('\n多标签退出 / 会话到期主动盖墙（P2-3）');

/* ── 场景 1：A 标签退出 ⇒ B 标签立即被挡 ── */
{
  const a = await openTab(`${BASE}/#/pages/briefing/index`, 3600 * 1000, true);
  const b = await openTab(`${BASE}/#/pages/briefing/index`, 3600 * 1000, false);
  const bIn = await waitFor(b, (o) => o.tabbarVisible && !o.hasLoginForm, 12000);
  check('1a B 标签初始处于登录态', bIn && !bIn.hasLoginForm, bIn);
  // A 标签清掉会话键（= SDK signOut 的实际效果）⇒ 浏览器给 B 派发 storage 事件。
  // ⚠️ 之后**只等不轮询**再取一次：CDP 的反复 evaluate 会让标签页在前后台之间切换，
  //    从而触发 Taro 的 onShow → 门禁复查 —— 那会把「storage 监听」测成「onShow 触发」，
  //    基线也会假通过（实测：轮询时基线 1b 也绿）。
  await a.eval(`localStorage.removeItem(${JSON.stringify(SESSION_KEY)}); true`);
  await sleep(3000);
  const bOut = JSON.parse(await b.eval(OBSERVE));
  check('1b A 退出后，B 在 3s 内被挡（墙或登录页，且只靠 storage/Broadcast 通知）', bOut.hasLoginForm || bOut.wall || bOut.blocked, bOut);
  const bLogin = await waitFor(b, (o) => o.hasLoginForm, 8000);
  check('1c B 最终回到登录页（不是只画一层墙）', bLogin && bLogin.hasLoginForm, bLogin);
  await a.send('Page.close').catch(() => {});
  await b.send('Page.close').catch(() => {});
}

/* ── 场景 2：会话到期（expiresAt-90s 到点）⇒ 不导航也主动盖墙 ── */
{
  // 90s 是提前量；给 2.5s 的余量 ⇒ 打开后约 2.5s 定时器触发
  const c = await openTab(`${BASE}/#/pages/briefing/index`, 92_500, true);
  const inApp = await waitFor(c, (o) => o.tabbarVisible && !o.hasLoginForm, 12000);
  check('2a 到期前处于登录态（定时器没有误伤有效会话）', inApp && !inApp.hasLoginForm, inApp);
  const expired = await waitFor(c, (o) => o.hasLoginForm, 12000);
  check('2b 到期后主动回登录页（没有任何用户导航）', expired && expired.hasLoginForm, expired);
  await c.send('Page.close').catch(() => {});
}

/* ── 场景 3：切回前台时复查（定时器被后台节流时的兜底） ── */
{
  const d = await openTab(`${BASE}/#/pages/briefing/index`, 10 * 60 * 1000, true);
  const inApp = await waitFor(d, (o) => o.tabbarVisible && !o.hasLoginForm, 12000);
  check('3a 长有效期会话初始正常', inApp && !inApp.hasLoginForm, inApp);
  // 把本地会话改成「已过期」，但**不触发** storage 事件（同标签写入不会触发自己），
  // 且定时器离触发还很远 ⇒ 只有 visibilitychange 复查能救。
  await d.eval(`(() => {
    const k = ${JSON.stringify(SESSION_KEY)};
    const s = JSON.parse(localStorage.getItem(k) || '{}');
    s.expiresAt = Date.now() - 1000;
    localStorage.setItem(k, JSON.stringify(s));
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    return true;
  })()`);
  const afterVis = await waitFor(d, (o) => o.hasLoginForm, 8000);
  check('3b 切回前台复查后回登录页', afterVis && afterVis.hasLoginForm, afterVis);
  await d.send('Page.close').catch(() => {});
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${results.length - failed.length}/${results.length}`);
try {
  chrome.kill('SIGKILL');
} catch {
  /* ignore */
}
try {
  server.close();
} catch {
  /* ignore */
}
try {
  fs.rmSync(udd, { recursive: true, force: true });
} catch {
  /* ignore */
}
setTimeout(() => process.exit(failed.length ? 1 : 0), 200);
