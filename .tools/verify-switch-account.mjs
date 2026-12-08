#!/usr/bin/env node
/**
 * verify-switch-account.mjs —— 登录后「切换到手机号账号」的运行时门禁（P1-2，2026-12-08）
 *
 * 守的两条**行为**（不是源码形状）：
 *   ① 入口/弹窗标题是「切换到手机号账号」，不是「绑定手机号」（SDK 没有绑定接口）；
 *   ② 目标号码**已有账号** ⇒ 立即中止：不切会话、不写任何 user_kv、不给继续验证的按钮。
 *      对照组：目标号码不存在 ⇒ 允许进入迁移（确认按钮可见、显示可迁移条目数）。
 *
 * 为什么要真浏览器：弹窗状态、按钮是否可见、会话有没有被切走，都是运行时事实。
 *
 * 桩：邮箱密码登录 → uid=u-email-1（会话不带 phone，必然触发弹窗）；
 *     sendOtp：13800138003 → isExistingUser=true（已存在）；13900139000 → false（新账号）；
 *     verifyOtp / kv_set_many 都记调用次数 —— 用来证明「已存在时一个字节都没写」。
 *
 * 用法: node .tools/verify-switch-account.mjs [--dist=dist]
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
const pub = /CLOUD_PUBLISHABLE_KEY = '([^']+)'/.exec(keysSrc);
if (!pub) harnessError('读不到 CLOUD_PUBLISHABLE_KEY');
const SESSION_KEY = `workbuddy-cloud.session.${pub[1]}`;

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

const STUB = `(function(){
  var KEY = ${JSON.stringify(SESSION_KEY)};
  window.__GATE__ = { verifyCalls: 0, kvSetManyCalls: 0, switchedUid: null };
  function write(s){ try { localStorage.setItem(KEY, JSON.stringify(s)); } catch(e){} }
  function read(){ try { var r = localStorage.getItem(KEY); return r ? JSON.parse(r) : null; } catch(e){ return null; } }
  var emailUser = { id: 'u-email-1', email: 'a@b.com', name: 'Gate', avatarUrl: '', isAnonymous: false, raw: {} };
  var phoneUser = { id: 'u-phone-1', name: 'Gate', avatarUrl: '', isAnonymous: false, raw: {} };
  function makeSession(user){ return { user: user, accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600e3 }; }
  var listeners = [];
  function emit(ev, s){ listeners.forEach(function(cb){ try { cb(ev, s); } catch(e){} }); }
  var auth = {
    getSession: function(){ var s = read(); return Promise.resolve({ data: s && s.refreshToken ? { user: s.user } : null, error: null }); },
    signInWithPassword: function(){ var s = makeSession(emailUser); write(s); emit('SIGNED_IN', { user: emailUser }); return Promise.resolve({ data: { user: emailUser }, error: null }); },
    sendOtp: function(input){
      var phone = String((input && input.phone) || '');
      var exists = phone.indexOf('13800138003') >= 0; // 唯一「已存在」的测试号
      window.__GATE__.lastSend = phone;
      return Promise.resolve({ data: { verificationId: 'v-1', isExistingUser: exists }, error: null });
    },
    verifyOtp: function(){
      window.__GATE__.verifyCalls += 1;
      window.__GATE__.switchedUid = 'u-phone-1';
      var s = makeSession(phoneUser); write(s); emit('SIGNED_IN', { user: phoneUser });
      return Promise.resolve({ data: { user: phoneUser }, error: null });
    },
    signOut: function(){ try { localStorage.removeItem(KEY); } catch(e){} emit('SIGNED_OUT', null); return Promise.resolve({ data: null, error: null }); },
    resetPasswordForEmail: function(){ return Promise.resolve({ data: null, error: { message: 'gate' } }); },
    resetPasswordForOld: function(){ return Promise.resolve({ data: null, error: { message: 'gate' } }); },
    onAuthStateChange: function(cb){ listeners.push(cb); setTimeout(function(){ try { cb('INITIAL_SESSION', null); } catch(e){} }, 0); return function(){}; }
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
      return {
        auth: auth,
        database: {
          from: function(){ return makeQuery(); },
          rpc: function(name){
            if (name === 'kv_set_many') window.__GATE__.kvSetManyCalls += 1;
            return Promise.resolve({ data: 0, error: null });
          }
        },
        llm: { chat: { completions: { create: function(){ return Promise.reject(new Error('gate')); } } } },
        storage: { upload: function(){ return Promise.reject(new Error('gate')); } }
      };
    },
    __gate: true
  };
  try { Object.defineProperty(window, 'WorkBuddyCloud', { value: STUBOBJ, writable: false, configurable: false, enumerable: true }); }
  catch(e) { window.WorkBuddyCloud = STUBOBJ; }
})();`;

const INIT = `(function(){
  try {
    localStorage.setItem('onboarded-v2', JSON.stringify({ data: true }));
    localStorage.setItem('privacy-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now() } }));
    localStorage.setItem('health-data-consent', JSON.stringify({ data: { agreed: true, version: 'v1.10-20261104', time: Date.now(), device: 'h5' } }));
    localStorage.setItem('location-cross-border-consent', JSON.stringify({ data: true }));
    localStorage.setItem('sxm-privacy-consent', JSON.stringify({ data: true }));
    localStorage.setItem('sxm-remember-login', JSON.stringify({ data: true }));
  } catch(e) {}
})();`;

/* ---------------- CDP ---------------- */
const port = 9600 + Math.floor(Math.random() * 90);
const udd = path.join(os.tmpdir(), `switch-account-${Date.now()}`);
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
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: STUB });
await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
await cdp.send('Page.navigate', { url: `${BASE}/#/pages/login/index` });

const OBSERVE = `(() => {
  const vis = (el) => el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
  const byMod = (mod) => [...document.querySelectorAll('*')].find((n) => {
    const c = typeof n.className === 'string' ? n.className : '';
    return c.split(/\\s+/).some((x) => x.indexOf('__' + mod + '_') >= 0) && vis(n);
  });
  const allText = (() => {
    const acc = [];
    const walk = (root) => {
      for (const n of (root.childNodes || [])) {
        if (n.nodeType === 3) { const t = (n.textContent || '').trim(); if (t) acc.push(t); }
        else if (n.nodeType === 1) { if (!vis(n)) continue; walk(n); }
      }
    };
    walk(document.body);
    return acc.join(' ');
  })();
  const session = (() => { try { const r = localStorage.getItem(${JSON.stringify(SESSION_KEY)}); return r ? JSON.parse(r) : null; } catch(e) { return null; } })();
  return JSON.stringify({
    hash: location.hash,
    text: allText.slice(0, 1200),
    hasSubmit: !!byMod('submit'),
    dialogTitle: (() => {
      // 页面卡片与弹窗都用 styles.title：取**全部**文本，断言其中包含弹窗标题
      // （只取第一个会拿到页面标题「登录后，晨报才认得出你」—— 实测踩过）
      const els = [...document.querySelectorAll('*')].filter((n) => {
        const c = typeof n.className === 'string' ? n.className : '';
        return c.split(/\\s+/).some((x) => x.indexOf('__title_') >= 0) && vis(n);
      });
      return els.map((el) => (el.innerText || '').trim()).filter(Boolean).join(' | ');
    })(),
    switchAbort: /已有账号，不能把当前数据迁进去/.test(allText),
    switchConfirmVisible: !!byMod('submit') && /(确认迁移|验证并迁移)/.test(allText),
    countShown: /检测到当前账号有 \\d+ 条可迁移的同步数据/.test(allText),
    blockedNoCode: !byMod('codeRow'),
    uid: session && session.user ? session.user.id : null,
    gate: window.__GATE__ || null
  });
})()`;

async function waitFor(pred, limitMs = 12000) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < limitMs) {
    last = JSON.parse(await cdp.eval(OBSERVE));
    if (pred(last)) return last;
    await sleep(150);
  }
  return last;
}

const setInput = (expr, value) => `(() => {
  const el = ${expr};
  if (!el) return 'no-input';
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return el.value;
})()`;

const ACCOUNT_INPUT = `[...document.querySelectorAll('input')].find((el) => el.closest('[class*="phoneRow"]') && el.getBoundingClientRect().width > 0)`;
const PWD_INPUT = `[...document.querySelectorAll('input')].filter((el) => el.type === 'password' && el.getBoundingClientRect().width > 0)[0]`;
const BIND_PHONE_INPUT = `[...document.querySelectorAll('input')].filter((el) => el.closest('[class*="phoneRow"]') && el.getBoundingClientRect().width > 0).pop()`;
const clickText = (text) => `(() => {
  const el = [...document.querySelectorAll('*')].find((n) => n.children.length === 0 && (n.innerText || '').trim() === ${JSON.stringify(text)} && n.getBoundingClientRect().width > 0);
  if (!el) return 'no-el';
  // 文案节点本身没有 onClick：点它最近的 taro-view-core 祖先（Taro 的 View 才是监听者）
  const target = el.closest('taro-view-core') || el.parentElement || el;
  target.click();
  return 'clicked';
})()`;
const clickMod = (mod) => `(() => {
  const el = [...document.querySelectorAll('*')].filter((n) => {
    const c = typeof n.className === 'string' ? n.className : '';
    return c.split(/\\s+/).some((x) => x.indexOf('__' + ${JSON.stringify(mod)} + '_') >= 0) && n.getBoundingClientRect().width > 0;
  }).pop();
  if (!el) return 'no-el';
  el.click();
  return 'clicked';
})()`;

const results = [];
const check = (name, pass, detail) => {
  results.push({ name, pass: !!pass });
  console.log(`  ${pass ? '✓' : '✗'} ${name}${pass ? '' : '  ← ' + JSON.stringify(detail || {})}`);
};

/** 写输入并等 React 状态落地（受控组件：setInput 后立刻点按钮会读到旧 state —— 实测踩过）。
 *  ⚠️ Taro 的 Input 有自己的 value 同步：只设一次 DOM value 偶发被 re-render 覆盖回空串
 *  （实测：控制台里 DOM=号码、React state=空 ⇒ 发码报『请输入手机号』）。
 *  这里写成「设置 → 等 350ms → 再确认值仍在」的循环，最多 3 轮。 */
async function setAndSettle(expr, value) {
  for (let round = 0; round < 3; round += 1) {
    const set = await cdp.eval(setInput(expr, value));
    if (set !== value) harnessError(`输入没写进去：${expr} → ${set}`);
    await sleep(350);
    const cur = await cdp.eval(`(() => { const el = ${expr}; return el ? el.value : null; })()`);
    if (cur === value) return;
  }
  harnessError(`输入被反复重置为旧值：${expr}`);
}

console.log('\n切换到手机号账号（P1-2）');

/* 1) 邮箱密码登录 → 弹窗 */
{
  const form = await waitFor((o) => o.hasSubmit, 15000);
  if (!form || !form.hasSubmit) harnessError('登录表单没出现');
  await setAndSettle(ACCOUNT_INPUT, 'a@b.com');
  await cdp.eval(clickText('密码登录'));
  await sleep(300);
  await setAndSettle(PWD_INPUT, 'whatever-123');
  await cdp.eval(clickMod('submit'));
  const dlg = await waitFor((o) => /切换到手机号账号/.test(o.dialogTitle) || /绑定手机号/.test(o.dialogTitle), 12000);
  check('1 弹窗标题是「切换到手机号账号」（不是绑定）', /切换到手机号账号/.test(dlg.dialogTitle), dlg);
}

/* 2) 目标号码已存在 ⇒ 中止，不切会话、不写 user_kv */
{
  await setAndSettle(BIND_PHONE_INPUT, '13800138003');
  // 弹窗里的发码按钮是最后一个 codeBtn
  await cdp.eval(clickMod('codeBtn'));
  const aborted = await waitFor((o) => o.switchAbort || o.switchConfirmVisible, 10000);
  check('2a 已存在账号时明确提示「不能把当前数据迁进去」', aborted.switchAbort === true, aborted);
  check('2b 已存在账号时不给继续验证的按钮', aborted.switchConfirmVisible === false, aborted);
  check('2c 已存在账号时不切换会话（uid 仍是邮箱账号）', aborted.uid === 'u-email-1', aborted);
  check('2d 已存在账号时没有调用 verifyOtp', (aborted.gate && aborted.gate.verifyCalls) === 0, aborted.gate);
  check('2e 已存在账号时没有写任何 user_kv（kv_set_many=0）', (aborted.gate && aborted.gate.kvSetManyCalls) === 0, aborted.gate);
}

/* 3) 对照：新号码 ⇒ 允许进入迁移（显示条目数 + 确认按钮） */
{
  await setAndSettle(BIND_PHONE_INPUT, '13900139000');
  await sleep(200);
  await cdp.eval(clickMod('codeBtn'));
  const allowed = await waitFor((o) => o.switchConfirmVisible, 10000);
  check('3 新号码允许迁移（确认按钮可见）', allowed.switchConfirmVisible === true, allowed);
  check('3b 迁移前展示可迁移条目数', allowed.countShown === true, allowed);
  check('3c 新号码路径仍未切换会话（要等二次确认 + 验证码）', allowed.uid === 'u-email-1', allowed);
}

/* 4) 「暂不切换」：写**按 uid** 的跳过标记，不写旧设备级键（P2-2） */
{
  await cdp.eval(clickText('暂不切换，用当前账号进入'));
  const left = await waitFor((o) => o.hash.indexOf('briefing') >= 0, 10000);
  check('4a 暂不切换后进入应用', left.hash.indexOf('briefing') >= 0, left);
  const marks = JSON.parse(
    await cdp.eval(`JSON.stringify({
      scoped: localStorage.getItem('sxm-phone-switch-dismiss:u-email-1'),
      legacyDone: localStorage.getItem('sxm-phone-bind-done'),
      legacyDismiss: localStorage.getItem('sxm-phone-bind-dismissed'),
      doneScoped: localStorage.getItem('sxm-phone-switch-done:u-email-1')
    })`)
  );
  check('4b 跳过标记按 uid 写入（sxm-phone-switch-dismiss:u-email-1）',
    typeof marks.scoped === 'string' && marks.scoped !== '', marks);
  check('4c 不再写旧设备级键（sxm-phone-bind-done / -dismissed 均为空）',
    marks.legacyDone === null && marks.legacyDismiss === null, marks);
  check('4d 没有误写「已完成切换」标记', marks.doneScoped === null, marks);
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
