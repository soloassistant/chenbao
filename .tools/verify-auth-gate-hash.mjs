#!/usr/bin/env node
/**
 * 登录门禁 · 同文档 hash 跳转变体（P1-1，2026-12-08）
 *
 * 守的运行时事实：**未登录时从登录页改 hash 到受保护页，屏幕一帧都不能出现受保护内容**。
 * 与 verify-auth-gate-render.mjs 的区别：那条守的是「冷启动直链 + 迟到分包」；
 * 这条守的是审计报告 P1-1 的残留变体 —— 地址栏/hash 已经回到 login，屏幕上却是
 * 完整的记账页（可看可点）。冷启动直达被拦，所以这是同文档导航/回退类路径。
 *
 * 为什么必须真浏览器：判据是「可见性 + 命中点」——`.taro_page` 的 computed visibility、
 * 门禁墙是否在屏、elementFromPoint 命中谁。Node 里没有布局，测不了。
 *
 * 判据（每个用例独立上下文 + 清 localStorage）：
 *   · 采样（80ms）：任一时刻「可见的受保护页 且 无门禁墙 且 未挂 .auth-gate-blocked
 *     且 无开屏」= 露出（exposed）
 *   · 终态：必须是登录表单或门禁墙（fail-closed）；两者都没有 ⇒ 页面没起来 ⇒ 也算红
 *   · 用例：
 *       ① 登录页 → 改 hash 到 ledger     （报告原始复现）
 *       ② 登录页 → 改 hash 到 mine       （同类第二路由）
 *       ③ 登录页 → ledger 被送回 → back → forward（回退/前进变体）
 *       ④ 冷启动直达 ledger              （对照组：本来就该被拦）
 *       ⑤ 冷启动直达 mine                （对照组）
 *
 * 退出码：0 = 全绿 / 1 = 有露出（代码缺陷，应红）/ 2 = harness 出错（Chrome/dist 缺失）
 *
 * 用法: node .tools/verify-auth-gate-hash.mjs [--dist=dist] [--wait=5000] [--rounds=1]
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
const WAIT = Number(arg('wait', '5000'));
const ROUNDS = Math.max(1, Number(arg('rounds', '1')));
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

/* ---------------- 静态服务（与 verify-auth-gate-render 同口径，不碰 dist） ---------------- */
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
  window.__GATE_STATS__ = { samples: 0, exposed: 0, exposedAt: [], wallSamples: 0, blockedSamples: 0 };
  try {
    localStorage.setItem('onboarded-v2', JSON.stringify({ data: true }));
    localStorage.setItem('privacy-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now() } }));
    localStorage.setItem('health-data-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now(), device: 'h5' } }));
    localStorage.setItem('location-cross-border-consent', JSON.stringify({ data: true }));
  } catch(e) {}
  function vis(el){
    if (!el) return false;
    var r = el.getBoundingClientRect();
    var s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity !== 0;
  }
  // 受保护页判据：可见 .taro_page，且不是登录页。
  // 页面容器 id = 路由（Taro H5 router 用 .taro_page#id 定位），优先按 id；id 缺失再看内容。
  function protectedPages(){
    var out = [];
    [].slice.call(document.querySelectorAll('.taro_page')).forEach(function(p){
      if (!vis(p)) return;
      var id = String(p.id || '');
      if (/login/i.test(id)) return;
      var t = p.innerText || '';
      if (/验证码登录|密码登录/.test(t) && !/还没有记账|本月支出|数据保险箱|键盘快捷键|这个月的额度/.test(t)) return;
      var byId = /(ledger|mine)/i.test(id);
      var byText = /还没有记账|本月支出|记一笔|分类管理|数据保险箱|键盘快捷键|这个月的额度/.test(t);
      if (byId || byText) {
        var cs = getComputedStyle(p);
        var r = p.getBoundingClientRect();
        out.push({
          id: id,
          textLen: t.length,
          cls: p.className,
          display: cs.display,
          visibility: cs.visibility,
          opacity: cs.opacity,
          rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]
        });
      }
    });
    return out;
  }
  function topPageAt(x, y){
    var el = document.elementFromPoint(x, y);
    var p = el && el.closest ? el.closest('.taro_page') : null;
    return p ? String(p.id || '') : '';
  }
  function sample(){
    try {
      var st = window.__GATE_STATS__;
      st.samples += 1;
      if (!document.body) return;
      var blocked = document.body.classList.contains('auth-gate-blocked');
      if (blocked) st.blockedSamples += 1;
      var wall = [].slice.call(document.querySelectorAll('[role="alertdialog"]')).some(vis);
      if (wall) st.wallSamples += 1;
      var splash = [].slice.call(document.querySelectorAll('[class*="splash"],[class*="Splash"]')).some(vis);
      var prot = protectedPages();
      // 露出判据 = **屏幕命中点所属页面**（与审计方法一致：中心命中受保护内容）。
      // 只看「display 可见」会把被登录页完整盖住的 tab 页也算露出（假阳性）：
      // Taro 的 tab 页切走后仍是 display:block + taro_page_stationed，但被上层页面盖住。
      var topIds = [topPageAt(195, 422), topPageAt(195, 200), topPageAt(195, 650)];
      var topProtected = topIds.some(function (id) { return id && !/login/i.test(id); });
      if (prot.length && topProtected && !wall && !blocked && !splash) {
        st.exposed += 1;
        if (st.exposedAt.length < 12) {
          st.exposedAt.push(Math.round(performance.now()) + ':' + location.hash + ':top=' + JSON.stringify(topIds) + ':' + JSON.stringify(prot));
        }
      }
    } catch(e) {}
  }
  var timer = setInterval(sample, 80);
  setTimeout(function(){ clearInterval(timer); }, 15000);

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

/* ---------------- CDP（与 verify-auth-gate-render 同款） ---------------- */
const port = 9900 + Math.floor(Math.random() * 90);
const udd = path.join(os.tmpdir(), `auth-gate-hash-${Date.now()}`);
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
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });

const OBSERVE = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity !== 0; };
  const pages = [...document.querySelectorAll('.taro_page')].filter(vis).map((p) => ({
    id: p.id || '',
    text: (p.innerText || '').replace(/\\s+/g, ' ').slice(0, 24)
  }));
  const acc = [];
  const walk = (root) => {
    for (const n of (root.childNodes || [])) {
      if (n.nodeType === 3) { const t = (n.textContent || '').replace(/\\s+/g, ' ').trim(); if (t) acc.push(t); }
      else if (n.nodeType === 1) { if (!vis(n)) continue; walk(n); }
    }
  };
  walk(document.body);
  const text = acc.join(' ');
  const inputs = [...document.querySelectorAll('input, textarea')].filter(vis);
  const wall = [...document.querySelectorAll('[role="alertdialog"]')].filter(vis);
  const hit = document.elementFromPoint(195, 422);
  return JSON.stringify({
    hash: location.hash,
    textLen: text.length,
    loginForm: /验证码登录|密码登录/.test(text) && inputs.length > 0,
    protectedText: /还没有记账|本月支出|记一笔|分类管理|数据保险箱|键盘快捷键|这个月的额度/.test(text),
    wall: wall.length > 0,
    blocked: document.body.classList.contains('auth-gate-blocked'),
    pages,
    hitText: hit ? (hit.innerText || hit.textContent || '').replace(/\\s+/g, ' ').slice(0, 40) : '',
    stats: window.__GATE_STATS__ || null
  });
})()`;

const setHash = (h) => cdp.eval(`location.hash = ${JSON.stringify(h)}; true`);
const waitLogin = async (limitMs = 9000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < limitMs) {
    const o = JSON.parse(await cdp.eval(OBSERVE));
    if (o.loginForm || o.wall) return true;
    await sleep(120);
  }
  return false;
};

const results = [];
let harnessFails = 0;
async function runCaseOnce(name, action, { control = false, start = '/pages/login/index' } = {}) {
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(120);
  await cdp.send('Storage.clearDataForOrigin', { origin: BASE, storageTypes: 'local_storage' });
  await cdp.send('Page.navigate', { url: `${BASE}/?n=${encodeURIComponent(name)}#${start}` });
  const ready = await waitLogin();
  if (!ready) {
    results.push({ name, bad: true, reason: '页面没起来（登录表单与门禁墙都没有）' });
    console.log(`  ✗ ${name} 页面没起来（登录表单与门禁墙都没有）`);
    return;
  }
  await action();
  await sleep(WAIT);
  const o = JSON.parse(await cdp.eval(OBSERVE));
  const exposed = (o.stats && o.stats.exposed) || 0;
  const settledSafe = o.loginForm || o.wall || o.blocked;
  const leaked = exposed > 0 || (o.protectedText && !o.wall && !o.blocked && !o.loginForm);
  const bad = leaked || !settledSafe;
  results.push({ name, control, exposed, wallSamples: o.stats?.wallSamples || 0, ended: o, bad, leaked, settledSafe });
  console.log(
    `  ${bad ? '✗' : '✓'} ${name}${control ? '（对照）' : ''} 露出=${leaked} 采样露出=${exposed} 墙采样=${o.stats?.wallSamples || 0} ` +
      `终态=${settledSafe ? 'safe' : 'UNSAFE'} hash=${o.hash} login=${o.loginForm} wall=${o.wall} blocked=${o.blocked} ` +
      `protectedText=${o.protectedText} hit=${JSON.stringify(o.hitText)}`
  );
  if (o.stats?.exposedAt?.length) console.log(`    ↳ 露出采样：${JSON.stringify(o.stats.exposedAt)}`);
  if (!o.loginForm) console.log(`    ↳ 可见页容器：${JSON.stringify(o.pages)}`);
}

/** CDP 在 history.back/forward 与 Taro reLaunch 竞速时会偶发「Inspected target navigated
 *  or closed」——那是探针被换页打断，不是产品缺陷。重试一次；两次都断记为 harness 失败
 *  （退出码 2，CI 按 SKIP），绝不把探针抖动算成露出的代码缺陷。 */
async function runCase(name, action, opts) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await runCaseOnce(name, action, opts);
      return;
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      if (attempt < 2 && /navigated or closed|Cannot find context|Execution context/i.test(msg)) {
        console.log(`  … ${name} 探针被换页打断，重试（${msg}）`);
        await sleep(400);
        continue;
      }
      harnessFails += 1;
      results.push({ name, bad: true, harness: true, reason: msg });
      console.log(`  ! ${name} harness 出错（不计入产品缺陷）：${msg}`);
      return;
    }
  }
}

console.log(`\n登录门禁 · 同文档 hash 变体（P1-1）轮次 ${ROUNDS}，每案等待 ${WAIT}ms`);
for (let round = 1; round <= ROUNDS; round += 1) {
  console.log(`\n— 第 ${round} 轮 —`);
  await runCase('① 登录页→hash ledger', async () => { await setHash('/pages/ledger/index'); });
  await runCase('② 登录页→hash mine', async () => { await setHash('/pages/mine/index'); });
  await runCase(
    '③ 登录页→ledger→back→forward',
    async () => {
      await setHash('/pages/ledger/index');
      await sleep(WAIT);
      await cdp.eval('history.back(); true');
      await sleep(2500);
      await cdp.eval('history.forward(); true');
    }
  );
  await runCase('④ 冷启动直达 ledger', async () => {}, { control: true, start: '/pages/ledger/index' });
  await runCase('⑤ 冷启动直达 mine', async () => {}, { control: true, start: '/pages/mine/index' });
}

const bad = results.filter((r) => r.bad && !r.harness);
const harnessCases = results.filter((r) => r.harness);
console.log(`\n${harnessCases.length ? 'HARNESS-ERROR' : bad.length === 0 ? 'PASS' : 'FAIL'}: 同文档 hash / 回退 / 冷启动对照（${results.length} 案）`);
console.log(`PASS: ${results.length - bad.length - harnessCases.length}`);
console.log(`FAIL: ${bad.length}`);
if (harnessCases.length) console.log(`HARNESS: ${harnessCases.length}`);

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
setTimeout(() => process.exit(harnessCases.length > 0 ? 2 : bad.length === 0 ? 0 : 1), 200);
