#!/usr/bin/env node
/**
 * verify-session-persistence.mjs —— 「下次自动登录」取消勾选后的会话生命周期（P2-1，2026-12-08）
 *
 * 守的运行时事实：
 *   ① 取消勾选 → 登录 → 会话**只在当前标签页**有效；
 *   ② 关掉标签页再开（= 浏览器重开）→ 回到登录页，本地会话键被清掉；
 *   ③ 对照：保持勾选 → 关掉标签页再开 → 仍然是登录态（没有误伤正常用户）。
 *
 * 为什么必须真浏览器：判据是 sessionStorage 的生命周期（关标签即失效）与 App 启动
 * 时的清理时序。Node 里没有标签页概念，单测只能验「有没有写标记」，验不了「重开之后」。
 *
 * 桩的口径与真 SDK 一致：会话存 `workbuddy-cloud.session.<publishableKey>`，
 * 值为 `{ user, accessToken, refreshToken, expiresAt }` 的 JSON；signOut 清该键。
 * 只在本机静态服务上跑，**不连任何云端、不发真实短信**。
 *
 * 用法: node .tools/verify-session-persistence.mjs [--dist=dist]
 * 退出码：0 = 全绿 / 1 = 有断言失败（代码缺陷）/ 2 = harness 出错（Chrome/dist 缺失）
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

const SESSION_KEY_FRAGMENT = 'workbuddy-cloud.session.';
/* 桩必须写**真实**的会话键：cloudAuth.hasStoredSession / isStoredSessionExpiring /
 * clearPersistedSession 都按 `workbuddy-cloud.session.<publishableKey>` 读写。
 * 桩若自造后缀，清理逻辑会删不到它 —— 那会测出一个「假通过/假失败」的结论。
 * publishable key 从源码读取（它本就是可公开的），避免这里再手抄一份而漂移。 */
const keysSrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'cloudKeys.ts'), 'utf8');
const PUB_MATCH = /CLOUD_PUBLISHABLE_KEY = '([^']+)'/.exec(keysSrc);
if (!PUB_MATCH) harnessError('读不到 CLOUD_PUBLISHABLE_KEY（cloudKeys.ts 结构变了？）');
const SESSION_KEY = `workbuddy-cloud.session.${PUB_MATCH[1]}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const harnessError = (msg) => {
  console.log(`  SKIP ${msg}`);
  process.exit(2);
};
if (!fs.existsSync(path.join(DIST, 'index.html'))) harnessError(`dist 不存在：${DIST}（先构建 H5）`);
if (!fs.existsSync(CHROME)) harnessError(`找不到 Chrome：${CHROME}（可用 CHROME_BIN 指定）`);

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

/* ---------------- 登录桩（含真实存储形状） ---------------- */
const STUB = `(function(){
  var KEY = ${JSON.stringify(SESSION_KEY)};
  function read(){
    try { var raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : null; } catch(e){ return null; }
  }
  function write(session){ try { localStorage.setItem(KEY, JSON.stringify(session)); } catch(e){} }
  function clear(){ try { localStorage.removeItem(KEY); } catch(e){} }
  var listeners = [];
  function emit(ev, s){ listeners.forEach(function(cb){ try { cb(ev, s); } catch(e){} }); }

  var user = { id: 'u-gate-1', name: 'Gate', avatarUrl: '', isAnonymous: false, raw: {} };
  var auth = {
    getSession: function(){
      var s = read();
      return Promise.resolve({ data: s && s.refreshToken ? { user: s.user || user } : null, error: null });
    },
    sendOtp: function(input){
      // 统一走「新账号」，避免与「切换账号」流程纠缠
      window.__GATE_SENDS__ = (window.__GATE_SENDS__ || 0) + 1;
      return Promise.resolve({ data: { verificationId: 'v-gate-1', isExistingUser: false }, error: null });
    },
    verifyOtp: function(input){
      if (String(input.token).trim() !== '246810') {
        return Promise.resolve({ data: null, error: { kind: 'invalid-request', message: 'invalid code' } });
      }
      var s = { user: user, accessToken: 'gate-access', refreshToken: 'gate-refresh', expiresAt: Date.now() + 3600 * 1000 };
      write(s); emit('SIGNED_IN', { user: user }); emit('TOKEN_REFRESHED', { user: user });
      return Promise.resolve({ data: { user: user }, error: null });
    },
    signInWithPassword: function(input){
      var s = { user: user, accessToken: 'gate-access', refreshToken: 'gate-refresh', expiresAt: Date.now() + 3600 * 1000 };
      write(s); emit('SIGNED_IN', { user: user });
      return Promise.resolve({ data: { user: user }, error: null });
    },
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
  var db = {
    rpc: function(){ return Promise.resolve({ data: 0, error: null }); },
    from: function(){ return makeQuery(); }
  };
  var STUBOBJ = {
    createWorkBuddyCloud: function(){
      return {
        auth: auth,
        database: db,
        llm: { chat: { completions: { create: function(){ return Promise.reject(new Error('gate: llm disabled')); } } } },
        storage: { upload: function(){ return Promise.reject(new Error('gate')); } }
      };
    },
    __gate: true
  };
  try { Object.defineProperty(window, 'WorkBuddyCloud', { value: STUBOBJ, writable: false, configurable: false, enumerable: true }); }
  catch(e) { window.WorkBuddyCloud = STUBOBJ; }
})();`;

/* 首访状态：隐私已同意（设备级）、已看过引导、未勾选「下次自动登录」 */
const INIT_BASE = `(function(){
  try {
    localStorage.setItem('onboarded-v2', JSON.stringify({ data: true }));
    localStorage.setItem('privacy-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now() } }));
    localStorage.setItem('health-data-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now(), device: 'h5' } }));
    localStorage.setItem('location-cross-border-consent', JSON.stringify({ data: true }));
    localStorage.setItem('sxm-privacy-consent', JSON.stringify({ data: true }));
    localStorage.setItem('sxm-remember-login', JSON.stringify({ data: __REMEMBER__ }));
  } catch(e) {}
})();`;

/* ---------------- CDP ---------------- */
const port = 9800 + Math.floor(Math.random() * 90);
const udd = path.join(os.tmpdir(), `sess-persist-${Date.now()}`);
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
if (!ver) harnessError('CDP endpoint 未就绪（Chrome 没能起来？）');

/** 打开一个新标签页（无 opener ⇒ sessionStorage 为空，等价于「关掉再开」）。
 *  clear=true 时先清该 origin 的本地存储 —— 每个场景从干净状态开始，
 *  否则上一个场景的会话/发码冷却会串进下一个场景（实测会误报 harness 失败）。 */
async function openTab(url, remember, clear = false) {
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
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: INIT_BASE.replace('__REMEMBER__', remember ? 'true' : 'false')
  });
  await cdp.send('Page.navigate', { url });
  return cdp;
}

const OBSERVE = `(() => {
  const txt = (document.body && document.body.innerText) || '';
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.indexOf('workbuddy-cloud.session.') === 0) keys.push(k);
  }
  const inputs = [...document.querySelectorAll('input')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  // 登录页判据用**控件形状**而不是文案：Taro 自定义元素里 innerText 的可见性判定不稳定，
  // 而 __submit_ 这个登录按钮只在登录页存在（TabBar 在登录页仍留在 DOM，不能当信号）。
  const hasSubmit = [...document.querySelectorAll('*')].some((n) => {
    const c = typeof n.className === 'string' ? n.className : '';
    return c.split(/\\s+/).some((x) => x.indexOf('__submit_') >= 0) && n.getBoundingClientRect().width > 0;
  });
  // 「真的进了应用」的判据：TabBar 可见（登录页用 body.is-login-page 关掉它）。
  // 不能用「没有登录按钮」—— 页面刚打开时确实没有按钮，那是空白，不是应用。
  const tabbar = document.querySelector('.weui-tabbar');
  const tabbarVisible = !!tabbar && getComputedStyle(tabbar).display !== 'none' && tabbar.getBoundingClientRect().height > 0;
  return JSON.stringify({
    hash: location.hash,
    hasLoginForm: hasSubmit && inputs.length > 0,
    tabbarVisible,
    sessionKeys: keys,
    ephemeral: localStorage.getItem('sxm-ephemeral-session'),
    tabMark: sessionStorage.getItem('sxm-ephemeral-tab'),
    notice: (txt.match(/验证码已发送[^\\n]*/) || [''])[0],
    errorText: (txt.match(/(请输入手机号|验证码不正确[^\\n]*|参数或状态不合法|秒后再试)/) || [''])[0]
  });
})()`;

const setInput = (selectorExpr, value) => `(() => {
  const el = ${selectorExpr};
  if (!el) return 'no-input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
})()`;

const PHONE_INPUT = `[...document.querySelectorAll('input')].find((el) => {
  const p = el.closest('[class*="phoneRow"]');
  return p && el.getBoundingClientRect().width > 0;
})`;
const CODE_INPUT = `[...document.querySelectorAll('input')].find((el) => {
  const p = el.closest('[class*="codeRow"]');
  return p && el.getBoundingClientRect().width > 0;
})`;
const clickMod = (mod) => `(() => {
  const el = [...document.querySelectorAll('*')].find((n) => {
    const c = typeof n.className === 'string' ? n.className : '';
    return c.split(/\\s+/).some((x) => x.indexOf('__${mod}_') >= 0) && n.getBoundingClientRect().width > 0;
  });
  if (!el) return 'no-el';
  el.click();
  return 'clicked';
})()`;

async function waitFor(cdp, pred, limitMs = 12000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < limitMs) {
    last = JSON.parse(await cdp.eval(OBSERVE));
    if (pred(last)) return last;
    await sleep(150);
  }
  return last;
}

/** 完整走一次 OTP 登录（隐私已预置同意，remember 由 INIT 预置） */
async function login(cdp, phone) {
  const form = await waitFor(cdp, (o) => o.hasLoginForm, 12000);
  if (!form || !form.hasLoginForm) throw new Error('登录表单没出现');
  const setPhone = await cdp.eval(setInput(PHONE_INPUT, phone));
  if (setPhone !== phone) throw new Error(`手机号没写进去：${setPhone}`);
  await cdp.eval(clickMod('codeBtn'));
  const sent = await waitFor(cdp, (o) => /验证码已发送/.test(o.notice), 8000);
  if (!sent || !/验证码已发送/.test(sent.notice)) throw new Error(`发码没成功：${sent && sent.errorText}`);
  await cdp.eval(setInput(CODE_INPUT, '246810'));
  await cdp.eval(clickMod('submit'));
  const app = await waitFor(cdp, (o) => o.sessionKeys.length > 0, 12000);
  if (!app || app.sessionKeys.length === 0) throw new Error(`登录后没有会话键：${JSON.stringify(app)}`);
  return app;
}

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass, detail });
  console.log(`  ${pass ? '✓' : '✗'} ${name}${pass ? '' : '  ← ' + JSON.stringify(detail)}`);
};

console.log('\n「下次自动登录」会话生命周期（P2-1）');

/* ── 场景 A：取消勾选 → 登录 → 关标签重开 ⇒ 回登录页 ── */
{
  const tab1 = await openTab(`${BASE}/#/pages/login/index`, false, true);
  let after;
  try {
    after = await login(tab1, '13800138001');
  } catch (err) {
    harnessError(`场景 A 登录流程没跑通：${err.message}`);
  }
  check('A1 勾选框未勾选时也能登录成功（未误伤登录）', after.sessionKeys.length > 0, after);
  check('A2 登录后写了「临时会话」记录', !!after.ephemeral, { ephemeral: after.ephemeral });
  check('A3 本标签页有临时标记（关标签即失效的判据）', after.tabMark === '1', { tabMark: after.tabMark });

  // 关掉标签页（直接关闭 CDP target），再开一个新标签页 —— sessionStorage 不会跟过去
  await tab1.send('Page.close').catch(() => {});
  await sleep(400);
  const tab2 = await openTab(`${BASE}/#/pages/briefing/index`, false);
  const restarted = await waitFor(tab2, (o) => o.hasLoginForm, 15000);
  check('A4 重开后回到登录页（不是应用首页）', restarted.hasLoginForm === true, restarted);
  check('A5 重开后本地会话键已被清掉', (restarted.sessionKeys || []).length === 0, restarted);
  await tab2.send('Page.close').catch(() => {});
}

/* ── 场景 B（对照）：保持勾选 → 登录 → 关标签重开 ⇒ 仍是登录态 ── */
{
  const tab1 = await openTab(`${BASE}/#/pages/login/index`, true, true);
  let after;
  try {
    after = await login(tab1, '13800138002');
  } catch (err) {
    harnessError(`场景 B 登录流程没跑通：${err.message}`);
  }
  check('B1 勾选时登录成功且没有写临时会话记录', after.sessionKeys.length > 0 && !after.ephemeral, after);
  await tab1.send('Page.close').catch(() => {});
  await sleep(400);
  const tab2 = await openTab(`${BASE}/#/pages/briefing/index`, true);
  const restarted = await waitFor(tab2, (o) => o.tabbarVisible && !o.hasLoginForm, 15000);
  check('B2 重开后仍是登录态（对照：没有把正常用户踢出去）', restarted.tabbarVisible && restarted.sessionKeys.length > 0, restarted);
  await tab2.send('Page.close').catch(() => {});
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
