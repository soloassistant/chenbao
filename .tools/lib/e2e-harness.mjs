/**
 * e2e-harness.mjs —— 浏览器级门禁的共用底座（2026-12-08）
 *
 * 为什么抽出来：`verify:routes:all`（31 路由 × 2 档）与 `verify:flows`（六条交互闭环）
 * 都需要「起一个静态服务 + 一个 headless Chrome + 注入测试登录态 + 断言/截图」。
 * 两套各写一份的话，登录态种子、溢出判据、失败截图这些**踩过坑的细节**必然漂移
 * （本项目已经有过 visual-patrol 与 routes 的种子不同步、导致每页被引导层盖住的先例）。
 *
 * 风格与既有门禁一致，不引入新依赖：
 *   · Chrome 路径走 `.tools/lib/chrome.mjs`（与 verify-routes / verify-visual-patrol 同源）
 *   · 测试登录态直接复用 `.tools/cdp-probe-session.js`（审计任务用过的同一份桩）
 *   · 静态服务就是 verify-routes 里那套「SPA 回落 + /api/hotspot 特判」的最小实现
 *
 * ⚠️ 三条踩过的坑（都在代码里做了处理，别删）：
 *   ① 只改 hash 导航 = 同文档跳转，Taro 的 tab 页不卸载 ⇒ 量到累积 DOM。
 *      所以每次换路由都先 about:blank 再整页加载。
 *   ② 开屏 Splash 与合规同意层**都不会自动关**，不点掉就量到遮罩。
 *   ③ Taro H5 的 `getStorageSync` 只认 `{"data":...}` 包装（见 MEMORY.md），
 *      读断言统一走 unwrapStorage()，别直接 JSON.parse 裸值。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { resolveChrome } from './chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8'
};

/** 起一个只读静态服务（SPA 回落 index.html）。返回 {server, port, close} */
export async function startStaticServer(distDir) {
  const dist = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent((req.url || '/').split('?')[0]);
    if (u === '/api/hotspot') {
      const p = path.join(dist, 'api/hotspot.json');
      if (fs.existsSync(p)) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(fs.readFileSync(p));
        return;
      }
    }
    // 目录穿越保护：只允许 dist 之内的真实文件
    const f = path.resolve(dist, '.' + (u === '/' ? '/index.html' : u));
    if (f.startsWith(dist) && fs.existsSync(f) && fs.statSync(f).isFile()) {
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream' });
      res.end(fs.readFileSync(f));
      return;
    }
    if (/\.(js|css|json|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf)$/i.test(u)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(dist, 'index.html')));
  });
  const port = 9400 + Math.floor(Math.random() * 400);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return { server, port, close: () => new Promise((r) => server.close(r)) };
}

/** 拉起 headless Chrome（本地目标必须 --no-proxy-server，否则 127.0.0.1 会被拿去建隧道） */
export function launchChrome({ width = 390, height = 844 } = {}) {
  const chrome = process.env.CHROME_BIN || resolveChrome();
  const udd = path.join(os.tmpdir(), `e2e-${Date.now()}-${Math.floor(Math.random() * 1e4)}`);
  const port = 9500 + Math.floor(Math.random() * 400);
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--no-proxy-server',
      '--hide-scrollbars',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${udd}`,
      `--window-size=${width},${height}`,
      'about:blank'
    ],
    { stdio: 'ignore' }
  );
  return { child, port, udd, chrome };
}

/** 等 CDP 端点就绪（Chrome 起不来时不要无限等 —— 曾把整个 verify:all 拖死） */
export async function waitEndpoint(port, child) {
  let launchError = null;
  child.once('error', (e) => {
    launchError = e;
  });
  for (let i = 0; i < 100; i++) {
    if (launchError) break;
    try {
      const l = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      const page = l.find((t) => t.type === 'page');
      if (page) return page;
    } catch {
      /* 端口还没起来 */
    }
    await sleep(250);
  }
  throw new Error(`Chrome DevTools 未就绪（端口 ${port}）${launchError ? '：' + launchError.message : ''}`);
}

/** 最小 CDP 封装：请求-响应 + 事件收集（console / 异常 / HTTP 状态） */
export class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    /** 控制台 error 与未捕获异常（每条最多 200 字） */
    this.consoleErrors = [];
    /** 资源级失败：脚本/样式/文档等非图片的加载失败（带 URL，便于判断是本地还是外站） */
    this.loadFailures = [];
    /** requestId → URL（loadingFailed 只给 requestId，不给 URL） */
    this.reqUrls = new Map();
    /** HTTP 4xx/5xx：{url, status, type} */
    this.httpErrors = [];
    /** 全部请求计数（判断"网络静默"用） */
    this.reqCount = 0;
    this.pendingReqs = 0;
    this._resetBag();
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        return;
      }
      this._onEvent(msg);
    });
  }

  _resetBag() {
    this.consoleErrors = [];
    this.loadFailures = [];
    this.httpErrors = [];
    this.reqCount = 0;
    this.pendingReqs = 0;
  }
  /** 清空一次页面加载期间的错误收集（每页/每步之间调用） */
  reset() {
    this._resetBag();
  }

  _onEvent(m) {
    const p = m.params || {};
    switch (m.method) {
      case 'Runtime.consoleAPICalled':
        if (p.type === 'error') {
          const text = (p.args || [])
            .map((a) => (a.value !== undefined ? String(a.value) : a.description || a.type))
            .join(' ')
            .slice(0, 200);
          this.consoleErrors.push(text);
        }
        break;
      case 'Runtime.exceptionThrown': {
        const d = p.exceptionDetails || {};
        this.consoleErrors.push(
          ('EXCEPTION ' + (d.exception?.description || d.text || '')).slice(0, 200)
        );
        break;
      }
      case 'Network.requestWillBeSent':
        this.reqCount++;
        this.pendingReqs++;
        if (p.requestId) this.reqUrls.set(p.requestId, String(p.request?.url || '').slice(0, 200));
        break;
      case 'Network.loadingFinished':
      case 'Network.loadingFailed':
        this.pendingReqs = Math.max(0, this.pendingReqs - 1);
        if (m.method === 'Network.loadingFailed') {
          const t = p.type || '';
          const url = this.reqUrls.get(p.requestId) || '';
          // ① 图片失败不算页面故障：资讯缩略图来自第三方，被防盗链/ORB 拦是常态
          // ② ERR_ABORTED 也不算：门禁每换一页都会先导航 about:blank，
          //    上一页在途的 fetch 必然被中止（实测 640 档 6 条假红全是它）
          if (t !== 'Image' && p.errorText !== 'net::ERR_ABORTED') {
            this.loadFailures.push({ type: t, error: p.errorText || '', url });
          }
        }
        break;
      case 'Network.responseReceived': {
        const r = p.response || {};
        // data:/blob: 与 chrome-error 不算
        if (r.status >= 400 && /^https?:/.test(r.url || '')) {
          this.httpErrors.push({ url: String(r.url).slice(0, 180), status: r.status, type: p.type || '' });
        }
        break;
      }
      default:
        break;
    }
  }

  send(method, params = {}, timeoutMs = 15000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      // 页面崩掉 / CDP 不回包时没有超时就是整条门禁挂死（verify-routes 曾因此卡 30 分钟）
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP timeout: ${method}`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        }
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** 求值：表达式应返回 JSON 字符串或可直接序列化的值；异常以 {__error} 返回而非抛出 */
  async eval(expr, { awaitPromise = true } = {}) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
    if (r && r.exceptionDetails) {
      return { __error: (r.exceptionDetails.exception?.description || r.exceptionDetails.text || '').slice(0, 400) };
    }
    return r?.result?.value;
  }

  /** 求值并 JSON.parse（表达式里约定 JSON.stringify 返回） */
  async evalJson(expr) {
    const v = await this.eval(expr);
    if (v && v.__error) return v;
    if (typeof v !== 'string') return v;
    try {
      return JSON.parse(v);
    } catch {
      return { raw: v };
    }
  }

  async screenshot(file) {
    const shot = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    return file;
  }
}

/**
 * 打开一个已注入测试登录态的浏览器会话。
 * @param {{dist:string,width?:number,height?:number,seeds?:Record<string,unknown>}} opts
 *   seeds：额外预置的 storage（键 → 值，自动按 Taro 的 {data:...} 包装写入）
 */
export async function openSession(opts) {
  const { dist, width = 390, height = 844, seeds = {} } = opts;
  const { server, port: httpPort, close } = await startStaticServer(dist);
  const { child, port, udd } = await launchChrome({ width, height });
  const page = await waitEndpoint(port, child);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket 连接超时')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')));
  });

  const cdp = new CdpSession(ws);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 600
  });

  // ① 测试登录态（复用审计任务同一份桩；CDN 真 SDK 会在它之后加载，桩已设为不可写）
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: fs.readFileSync(path.join(ROOT, '.tools/cdp-probe-session.js'), 'utf8')
  });
  // ② 首启引导 / 合规同意 / 主题：不种这几项，每页都会被遮罩盖住（量到的是弹窗）
  const seedPairs = {
    'onboarded-v2': true,
    'onboarded-v2:probe-user-0001': true,
    'privacy-consent': true,
    'app-consent-v1': true,
    ...seeds
  };
  const seedCode = Object.entries(seedPairs)
    .map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)}, JSON.stringify({data:${JSON.stringify(v)}}));`)
    .join('');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `try{${seedCode}}catch(e){}` });

  return {
    cdp,
    base: `http://127.0.0.1:${httpPort}`,
    async close() {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      await close();
      // 用户数据目录是临时目录，删不掉也不影响结论
      try {
        fs.rmSync(udd, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  };
}

/* ------------------------------------------------------------------ *
 * 页面侧工具（以表达式形式注入，避免依赖任何构建产物里的符号）
 * ------------------------------------------------------------------ */

/** 关掉开屏与合规层（都不自动关；按类名点，不按文案 —— 文案会随版本变） */
export async function dismissOverlays(cdp) {
  await cdp.eval(
    `(()=>{const s=document.querySelector('[class*="__splash__"]')||document.querySelector('[class*="splash"]');if(s)s.click();const c=document.querySelector('[class*="consentAgree"]');if(c)c.click();return 1})()`
  );
  await sleep(900);
}

/** 整页加载某个路由（先 about:blank，避免同文档跳转累积 DOM）
 *  beforeNavigate：跳转到目标路由之前执行（用于「清空上一页的错误袋」——
 *  门禁换页时上一页在途请求会被中止，那些事件会在清袋后才到账，算到下一页头上）。 */
export async function gotoRoute(cdp, base, route, { query = '', beforeNavigate = null } = {}) {
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(120);
  if (beforeNavigate) await beforeNavigate();
  await cdp.send('Page.navigate', { url: `${base}/?e2e=${Date.now()}#/pages/${route}/index${query}` });
}

/**
 * 只把页面带到应用 origin（不落到具体路由）。
 * 为什么需要：`about:blank` 是不透明源，在那里读写 localStorage 会抛 SecurityError ——
 * 预置 fixture / 清 storage 之前必须先站在 origin 上（2026-12-08 踩过：清键静默失败，
 * 表现为「上一轮的数据带进了这一轮」）。
 */
export async function gotoShell(cdp, base) {
  const onOrigin = await cdp.eval(`(()=>{try{return location.origin===${JSON.stringify(base)}}catch(e){return false}})()`);
  if (onOrigin === true) return true;
  await cdp.send('Page.navigate', { url: `${base}/?e2e-shell=${Date.now()}` });
  return waitFor(cdp, `(()=>{try{return location.origin===${JSON.stringify(base)}&&!!document.body}catch(e){return false}})()`, {
    timeout: 15000
  });
}

/** 轮询直到表达式为真（默认 12s）；返回是否命中 */
export async function waitFor(cdp, expr, { timeout = 12000, interval = 250 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await cdp.eval(expr);
    if (v === true) return true;
    if (v && v.__error) {
      // 页面还没挂载时表达式会抛（找不到 document 上的东西），继续等
    }
    await sleep(interval);
  }
  return false;
}

/** 等页面挂载（可见 taro 节点数 ≥ 5） */
export async function waitMounted(cdp, timeout = 15000) {
  return waitFor(
    cdp,
    `(()=>{let n=0;document.querySelectorAll('taro-view-core,taro-text-core').forEach(e=>{if(e.checkVisibility&&e.checkVisibility({visibilityProperty:true,opacityProperty:true}))n++});return n>=5})()`,
    { timeout }
  );
}

/**
 * 等网络静默：无在途请求、且累计请求数在 idleMs 内没变化。
 * 与 `.tools/cdp-probe.mjs --idle-wait` 同一口径。
 * ⚠️ 只适合「数据来自网络」的页面；本应用多数页读**本地 mock**（不产生请求），
 *    空闲判据会在骨架态就返回 ⇒ 路由巡检改用了固定 settle（见 verify-routes-all 的注释）。
 */
export async function waitNetworkIdle(cdp, { idleMs = 600, timeout = 8000 } = {}) {
  const t0 = Date.now();
  let lastCount = cdp.reqCount;
  let lastChange = Date.now();
  while (Date.now() - t0 < timeout) {
    if (cdp.pendingReqs === 0 && cdp.reqCount === lastCount) {
      if (Date.now() - lastChange >= idleMs) return true;
    } else {
      lastCount = cdp.reqCount;
      lastChange = Date.now();
    }
    await sleep(120);
  }
  return false;
}

/**
 * 按可见文本点击「最小的那个可点元素」。
 * 为什么取最小：外层容器（页面/卡片）的文字同样包含目标文案，点它等于点了空白处。
 */
export async function clickText(cdp, text, { scope = 'document', exact = false, nth = 0 } = {}) {
  const expr = `(()=>{
    const pick=${JSON.stringify(String(text))};
    const exact=${exact ? 'true' : 'false'};
    const scope=${JSON.stringify(scope)};
    const root=scope==='document'?document:document.querySelector(scope);
    if(!root)return JSON.stringify({ok:false,reason:'no-scope'});
    const cands=[];
    root.querySelectorAll('*').forEach(el=>{
      if(el.closest('script,style'))return;
      const t=(el.innerText||el.textContent||'').replace(/\\s+/g,' ').trim();
      if(!t)return;
      const hit= exact ? t===pick : t.includes(pick);
      if(!hit)return;
      const r=el.getBoundingClientRect();
      if(r.width<=0||r.height<=0)return;
      const cs=getComputedStyle(el);
      if(cs.visibility==='hidden'||cs.display==='none'||cs.pointerEvents==='none')return;
      // 只保留「文字量接近目标」的元素，避免点到整页容器
      if(t.length>Math.max(pick.length*4,pick.length+30))return;
      if(el.disabled===true||el.getAttribute('aria-disabled')==='true')return;
      cands.push({el,area:r.width*r.height,len:t.length});
    });
    if(!cands.length)return JSON.stringify({ok:false,reason:'not-found'});
    cands.sort((a,b)=>a.len-b.len||a.area-b.area);
    const hit=cands[Math.min(${Number(nth) || 0},cands.length-1)];
    hit.el.scrollIntoView({block:'center'});
    hit.el.click();
    return JSON.stringify({ok:true,tag:hit.el.tagName,cls:String(hit.el.className||'').slice(0,60),text:(hit.el.innerText||'').replace(/\\s+/g,' ').trim().slice(0,60)});
  })()`;
  const v = await cdp.evalJson(expr);
  return v && v.ok ? v : { ok: false, reason: (v && (v.reason || v.__error)) || 'unknown' };
}

/**
 * 往输入框写值（Taro H5 的 Input 内层是真 <input>，必须走原生 setter + input 事件，
 * 直接改 .value 不会触发 React 的 onChange —— 表单类闭环全靠这一步）。
 * 定位顺序：placeholder 包含 → 可见输入框第 nth 个。
 */
export async function typeInto(cdp, { placeholder = null, nth = 0, value = '' } = {}) {
  const expr = `(()=>{
    const ph=${JSON.stringify(placeholder)};
    const list=[...document.querySelectorAll('input,textarea')].filter(el=>{
      if(el.type==='file'||el.type==='hidden')return false;
      const r=el.getBoundingClientRect();
      const cs=getComputedStyle(el);
      return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none';
    });
    let el=null;
    if(ph!==null){
      // ⚠️ 指定了 placeholder 就必须命中：静默回退到第 0 个输入框会把值写进别的表单
      //    （2026-12-08 实测：偏好页城市框的 placeholder 是「例如：杭州 / 深圳 / 成都」，
      //     按「城市」找不到时曾静默写进「怎么称呼你」，表现为「保存没反应」）
      el=list.find(e=>String(e.placeholder||'').includes(ph))||null;
      if(!el)return JSON.stringify({ok:false,reason:'placeholder-not-found',count:list.length,phs:list.map(e=>e.placeholder)});
    } else {
      el=list[${Number(nth) || 0}]||null;
    }
    if(!el)return JSON.stringify({ok:false,reason:'no-input',count:list.length,phs:list.map(e=>e.placeholder)});
    el.scrollIntoView({block:'center'});
    el.focus();
    const proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;
    const setter=Object.getOwnPropertyDescriptor(proto,'value').set;
    setter.call(el,${JSON.stringify(String(value))});
    el.dispatchEvent(new Event('input',{bubbles:true}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
    return JSON.stringify({ok:true,ph:el.placeholder||'',value:el.value});
  })()`;
  return cdp.evalJson(expr);
}

/** 读 localStorage 并按 Taro 的 {data:...} 包装解包 */
export async function readStore(cdp, key) {
  const v = await cdp.eval(`(()=>{try{return localStorage.getItem(${JSON.stringify(key)})}catch(e){return null}})()`);
  if (v === null || v === undefined) return null;
  try {
    const obj = JSON.parse(v);
    return obj && typeof obj === 'object' && 'data' in obj ? obj.data : obj;
  } catch {
    return v;
  }
}

/** 页面可见文本（去掉多余空行，截断） */
export async function pageText(cdp, limit = 4000) {
  const v = await cdp.eval(`(()=>{const t=(document.body.innerText||'').replace(/\\n{2,}/g,'\\n').trim();return t.slice(0,${Number(limit) || 4000})})()`);
  return typeof v === 'string' ? v : '';
}

/** 页面是否出现某段文案（用于 toast / 结果态） */
export async function hasText(cdp, text) {
  const v = await cdp.eval(
    `(()=>{const t=(document.body.innerText||'').replace(/\\s+/g,' ');return t.includes(${JSON.stringify(String(text))})})()`
  );
  return v === true;
}

/** 失败取证：截一张图 + 落一段 DOM 片段（只保留 body 前 20KB） */
export async function captureFailure(cdp, outDir, name) {
  const dir = path.join(outDir, 'failures');
  fs.mkdirSync(dir, { recursive: true });
  const png = path.join(dir, `${name}.png`);
  let shot = null;
  try {
    shot = await cdp.screenshot(png);
  } catch {
    shot = null;
  }
  const html = await cdp.eval(`(()=>{const h=document.body?document.body.outerHTML:'';return h.slice(0,20000)})()`);
  const domPath = path.join(dir, `${name}.dom.html`);
  fs.writeFileSync(domPath, typeof html === 'string' ? html : String(html || ''), 'utf8');
  const text = await pageText(cdp, 2000);
  return { png: shot, dom: domPath, text };
}

/** 当前视口内第一段**正文**文本（跳过开屏/合规层/桌面侧栏/底部 tabBar）
 *  ⚠️ 640 视口会出现 64px 的桌面侧栏（`index-module__nav___`），它在 DOM 里排在正文之前，
 *  不排除的话每页的「首段文本」都是同一串图标（晨 ☀️ 📚 …），量到的是导航不是页面。 */
export const FIRST_TEXT_EXPR = `(()=>{
  const SKIP='[class*="__nav___"],[class*="taro-tabbar__tabbar"],[class*="__splash__"],[class*="consentMask"],[class*="boot-skeleton"]';
  const els=[...document.querySelectorAll('taro-text-core,taro-view-core')];
  for(const el of els){
    if(el.closest(SKIP))continue;
    const t=(el.innerText||'').replace(/\\s+/g,' ').trim();
    if(t.length<2)continue;
    const r=el.getBoundingClientRect();
    if(r.width<=0||r.height<=0)continue;
    if(el.checkVisibility&&!el.checkVisibility({visibilityProperty:true,opacityProperty:true}))continue;
    return t.slice(0,120);
  }
  return '';
})()`;

export { ROOT };
