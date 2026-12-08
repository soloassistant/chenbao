/**
 * 登录门禁 · 运行时渲染门禁（P1-1，2026-12-08）
 *
 * 守的是一条运行时事实：**未登录直链受保护页（题库）时，任何一帧都不能露出题库内容**。
 *
 * 为什么必须用真浏览器、还必须人为放慢一个分包：
 *   根因是「门禁 reLaunch 与冷启动初始页 render 的竞速」——
 *   `src/app.tsx` 旧墙的开关是 `!isLoginPage`，路由一变 login 墙就撤；而题库页分包
 *   （生产构建里 1.1 MB）如果晚到，会以 PUSH 落在登录页之上，把 login 容器顶成隐藏态，
 *   于是「地址是 login、屏幕是题库、还能点」。审计 10 次观测 2 次；本门禁把该分包
 *   人为延迟 1.6 s 后，**基线 20/20 复现、修复版 20/20 干净**。
 *   Node 里没有路由、没有渲染、没有 elementFromPoint ⇒ 只能真 Chrome。
 *
 * 判据（每次迭代独立浏览器上下文 + 清 localStorage）：
 *   · 逐 80ms 采样：任一时刻「题库页可见 且 无门禁墙 且 未挂 .auth-gate-blocked」= 露出
 *   · 终态：必须是登录表单或门禁墙（fail-closed）；两者都没有说明页面根本没起来 ⇒ 也红
 *
 * 退出码：0 = 全部 20 次 0 露出；1 = 有露出（代码缺陷，应红）；2 = harness 出错（Chrome 没起来 / 找不到分包 / dist 缺失）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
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
const ITERS = Number(arg('iters', '20'));
const SLOW_MS = Number(arg('slow-ms', '1600'));
const WAIT = Number(arg('wait', '4200'));
const ROUTE = '/pages/questionBank/index';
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

if (!fs.existsSync(path.join(DIST, 'index.html'))) harnessError(`dist 不存在或不是 H5 产物：${DIST}（先 npm run build:h5）`);
if (!fs.existsSync(CHROME)) harnessError(`找不到 Chrome：${CHROME}（可用 CHROME_BIN 指定）`);

/* ---------------- 从产物里现查题库页分包号 ----------------
 * 不写死 2238：分包号每次构建都可能变，写死必然腐烂（AGENTS.md §3）。 */
function findQuestionBankChunk() {
  const jsDir = path.join(DIST, 'js');
  const app = fs
    .readdirSync(jsDir)
    .filter((f) => /^app\..*\.js$/.test(f))
    .map((f) => fs.readFileSync(path.join(jsDir, f), 'utf8'))[0];
  if (!app) return '';
  // 「pages/questionBank/index」在产物里出现多次（页面清单 + 路由 load 定义），
  // 只有 load 定义后面跟着 w.e(<chunkId>) ⇒ 逐个往后找第一个能解析出 id 的。
  let from = 0;
  for (;;) {
    const at = app.indexOf('pages/questionBank/index', from);
    if (at < 0) return '';
    from = at + 1;
    const seg = app.slice(at, at + 320);
    const m = seg.match(/w\.e\((\d+)\)/);
    if (m) return m[1];
  }
}
const CHUNK = arg('chunk', '') || findQuestionBankChunk();
if (!CHUNK) harnessError('产物里找不到题库页分包号（pages/questionBank/index → w.e(id)）');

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

/* ---------------- 无会话桩（与审计 anon 同口径） ---------------- */
const INIT = `(function(){
  window.__GATE_STATS__ = { samples: 0, exposed: 0, blocked: 0, exposedAt: [] };
  try {
    localStorage.setItem('onboarded-v2', JSON.stringify({ data: true }));
    localStorage.setItem('privacy-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now() } }));
    localStorage.setItem('health-data-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now(), device: 'h5' } }));
    localStorage.setItem('location-cross-border-consent', JSON.stringify({ data: true }));
  } catch(e) {}
  function sample(){
    try {
      var st = window.__GATE_STATS__;
      st.samples += 1;
      var body = document.body;
      if (!body) return;
      var blocked = body.classList.contains('auth-gate-blocked');
      if (blocked) st.blocked += 1;
      var wall = [].slice.call(document.querySelectorAll('[role="alertdialog"]')).some(function(el){
        var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
      });
      var splash = [].slice.call(document.querySelectorAll('[class*="splash"],[class*="Splash"]')).some(function(el){
        var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
      });
      var qb = [].slice.call(document.querySelectorAll('.taro_page')).some(function(p){
        var cs = getComputedStyle(p);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
        var r = p.getBoundingClientRect();
        if (r.width < 200 || r.height < 200) return false;
        return /载入内置示例题|我的题库|历年真题/.test(p.innerText || '');
      });
      if (qb && !wall && !blocked && !splash) {
        st.exposed += 1;
        if (st.exposedAt.length < 10) st.exposedAt.push(Math.round(performance.now()) + ':' + location.hash);
      }
    } catch(e) {}
  }
  var timer = setInterval(sample, 80);
  setTimeout(function(){ clearInterval(timer); }, 9000);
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
  var auth = {
    getSession: function(){ return Promise.resolve({ data: null, error: null }); },
    signInWithPassword: function(){ return Promise.resolve({ data: null, error: { message: 'gate-denied' } }); },
    sendOtp: function(){ return Promise.resolve({ data: null, error: { message: 'gate-denied' } }); },
    verifyOtp: function(){ return Promise.resolve({ data: null, error: { message: 'gate-denied' } }); },
    resetPasswordForEmail: function(){ return Promise.resolve({ data: null, error: { message: 'gate-denied' } }); },
    signOut: function(){ return Promise.resolve({ data: null, error: null }); },
    onAuthStateChange: function(){ return function(){}; }
  };
  var STUB = {
    createWorkBuddyCloud: function(){
      return { auth: auth, database: { rpc: function(){ return Promise.resolve([]); }, from: function(){ return makeQuery(); } },
        llm: { chat: { completions: { create: function(){ return Promise.reject(new Error('gate: llm disabled')); } } } },
        storage: { upload: function(){ return Promise.reject(new Error('gate')); } } };
    },
    __gate: true
  };
  try { Object.defineProperty(window, 'WorkBuddyCloud', { value: STUB, writable: false, configurable: false, enumerable: true }); }
  catch(e) { window.WorkBuddyCloud = STUB; }
})();`;

/* ---------------- CDP ---------------- */
const port = 9800 + Math.floor(Math.random() * 90);
const udd = path.join(os.tmpdir(), `auth-gate-render-${Date.now()}`);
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
    this.slowed = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        return;
      }
      if (msg.method === 'Fetch.requestPaused') {
        const u = msg.params.request?.url || '';
        const go = () => this.send('Fetch.continueRequest', { requestId: msg.params.requestId }).catch(() => {});
        if (u.includes(CHUNK)) {
          this.slowed.push(u.split('/').slice(-1)[0]);
          setTimeout(go, SLOW_MS);
        } else {
          go();
        }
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
const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', () => rej(new Error('ws 失败')), { once: true });
});
const cdp = new Cdp(ws);
await cdp.send('Page.enable');
await cdp.send('Runtime.enable');
await cdp.send('Network.enable');
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
await cdp.send('Network.setBlockedURLs', { urls: ['*cdn.jsdelivr.net*'] });
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `*${CHUNK}*`, requestStage: 'Request' }] });
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

const OBSERVE = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'; };
  const acc = [];
  const walk = (root) => {
    for (const n of (root.childNodes || [])) {
      if (n.nodeType === 3) { const t = (n.textContent || '').replace(/\\s+/g, ' ').trim(); if (t) acc.push(t); }
      else if (n.nodeType === 1) { if (!vis(n)) continue; walk(n); }
    }
  };
  walk(document.body);
  const text = acc.join(' ').replace(/\\s+/g, ' ');
  const inputs = [...document.querySelectorAll('input, textarea')].filter(vis);
  const wall = [...document.querySelectorAll('[role="alertdialog"]')].filter(vis);
  const splash = [...document.querySelectorAll('[class*="splash"],[class*="Splash"]')].filter(vis);
  return JSON.stringify({
    hash: location.hash,
    textLen: text.length,
    qbankText: /载入内置示例题|我的题库|历年真题/.test(text),
    loginForm: /验证码登录|密码登录/.test(text) && inputs.length > 0,
    wall: wall.length > 0,
    splash: splash.length > 0,
    stats: window.__GATE_STATS__ || null
  });
})()`;

let pass = 0;
let fail = 0;
const clean = [];
for (let i = 1; i <= ITERS; i++) {
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(120);
  await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage' });
  cdp.slowed.length = 0;
  await cdp.send('Page.navigate', { url: `${BASE}/?n=${i}#${ROUTE}` });
  await sleep(WAIT);
  const o = JSON.parse(await cdp.eval(OBSERVE));
  const exposed = (o.stats && o.stats.exposed) || 0;
  const settledSafe = o.loginForm || o.wall;
  const leaked = exposed > 0 || (o.qbankText && !o.loginForm && !o.wall && !o.splash);
  const bad = leaked || !settledSafe;
  if (bad) {
    fail++;
    console.log(
      `  ✗ #${i} 露出=${leaked} 采样露出=${exposed} 终态 safe=${settledSafe} hash=${o.hash} qbank=${o.qbankText} login=${o.loginForm} wall=${o.wall} splash=${o.splash} details=${JSON.stringify((o.stats && o.stats.exposedAt) || [])}`
    );
    if (cdp.slowed.length === 0) console.log(`    ↳ 注意：本轮没有命中延迟分包 ${CHUNK}，场景可能没被触发`);
  } else {
    pass++;
    clean.push(i);
  }
}

console.log(`\n  ${fail === 0 ? 'PASS' : 'FAIL'}: 无会话直链 ${ROUTE} × ${ITERS}（题库分包 ${CHUNK} 延迟 ${SLOW_MS}ms）`);
console.log(`PASS: ${pass}`);
console.log(`FAIL: ${fail}`);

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
setTimeout(() => process.exit(fail === 0 ? 0 : 1), 200);
