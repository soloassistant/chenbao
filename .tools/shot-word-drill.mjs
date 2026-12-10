#!/usr/bin/env node
/**
 * 词汇闯关页截图（2026-12-10）—— 用本机 Chrome 的 CDP，不引第三方依赖。
 *
 * 为什么要这个脚本：验收要求"各题型截图"，而题型状态要靠真实点击推进
 * （不是给页面加调试开关 —— 那会把测试代码带进产物）。
 *
 * 用法:
 *   node .tools/shot-word-drill.mjs --base http://127.0.0.1:8765 --out deliverables/wordbooks/shots
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME_BIN || 'C:\\Users\\geral\\.agent-browser\\browsers\\chrome-154.0.8037.92\\chrome.exe';
const args = process.argv.slice(2);
const argOf = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const BASE = argOf('--base', 'http://127.0.0.1:8765');
const OUT = path.resolve(argOf('--out', 'deliverables/wordbooks/shots'));
const PORT = 9400 + Math.floor(Math.random() * 300);
const ROUTE = `${BASE}/#/pages/wordDrill/index`;

fs.mkdirSync(OUT, { recursive: true });

const udd = path.join(os.tmpdir(), `shot-word-drill-${Date.now()}`);
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${udd}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=390,844',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitPort() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch {
      /* retry */
    }
    await sleep(250);
  }
  throw new Error('chrome devtools not reachable');
}

async function newTarget(url) {
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!r.ok) throw new Error(`target create failed: ${r.status}`);
  return r.json();
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', () => res());
    ws.addEventListener('error', (e) => rej(e));
  });
  return { ws, ready, events, send: (method, params = {}) => new Promise((resolve, reject) => { id += 1; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }) };
}

/** 在页面里执行表达式（返回可序列化值） */
async function evaluate(cdp, expression, awaitPromise = false) {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise, userGesture: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${r.exceptionDetails.text} ${r.result?.description || ''}`);
  return r.result?.value;
}

async function shot(cdp, name) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log(`shot ${name} (${fs.statSync(file).size} B)`);
}

async function waitFor(cdp, expr, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await evaluate(cdp, `!!(${expr})`).catch(() => false);
    if (v) return true;
    await sleep(200);
  }
  return false;
}

/** 点击文本等于 text 的可点元素（容忍空白差异；取最内层命中再向上找可点祖先） */
const CLICK_TEXT = (text) => `(() => {
  const norm = (s) => (s || '').replace(/\\s+/g, '').trim();
  const target = norm(${JSON.stringify(text)});
  const all = [...document.querySelectorAll('*')];
  const hits = all.filter((e) => e.children.length === 0 && norm(e.textContent) === target);
  const loose = hits.length ? hits : all.filter((e) => norm(e.textContent) === target).slice(-1);
  if (!loose.length) return 'not-found';
  let el = loose[loose.length - 1];
  const start = el;
  for (let i = 0; i < 6 && el; i++) {
    const cs = getComputedStyle(el);
    if (cs.cursor === 'pointer' || el.getAttribute('data-pressable') !== null || el.tagName === 'BUTTON') break;
    el = el.parentElement;
  }
  (el || start).click();
  return 'ok';
})()`;

async function clickText(cdp, text, waitMs = 450, tries = 8) {
  for (let i = 0; i < tries; i++) {
    const r = await evaluate(cdp, CLICK_TEXT(text));
    if (r === 'ok') {
      await sleep(waitMs);
      return true;
    }
    await sleep(250);
  }
  throw new Error(`click "${text}" failed after ${tries} tries`);
}

async function clickTextSoft(cdp, text, waitMs = 450) {
  for (let i = 0; i < 4; i++) {
    const r = await evaluate(cdp, CLICK_TEXT(text));
    if (r === 'ok') {
      await sleep(waitMs);
      return true;
    }
    await sleep(250);
  }
  return false;
}

async function clickImageOf(cdp, term, waitMs = 700) {
  const r = await evaluate(
    cdp,
    `(() => {
      const img = [...document.querySelectorAll('img')].find((i) => (i.getAttribute('src') || '').includes('${term}'));
      if (!img) return 'no-img';
      let el = img;
      for (let i = 0; i < 4 && el; i++) { if (getComputedStyle(el).cursor === 'pointer') break; el = el.parentElement; }
      (el || img).click();
      return 'ok';
    })()`
  );
  if (r !== 'ok') throw new Error(`click image ${term}: ${r}`);
  await sleep(waitMs);
}

async function typeInto(cdp, value) {
  const r = await evaluate(
    cdp,
    `(() => {
      const input = document.querySelector('input');
      if (!input) return 'no-input';
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.value;
    })()`
  );
  if (r !== value) throw new Error(`type failed: ${r}`);
  await sleep(250);
}

(async () => {
  let cdp;
  try {
    await waitPort();
    const target = await newTarget('about:blank');
    cdp = connect(target.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    // 复用仓库既有的登录桩（不进产物、不提交）：否则 H5 门禁会把人拦在登录页，内页永远截不到
    const stubPath = path.resolve(argOf('--stub', '.tools/cdp-probe-session.js'));
    const stub = fs.existsSync(stubPath) ? fs.readFileSync(stubPath, 'utf8') : '';
    // --seed-short：把 23/24 词种成"今天已学、明天到期"，本轮只剩 1 张卡 ⇒ 很快到结算页
    const seedShort = args.includes('--seed-short')
      ? (() => {
          const learned = [
            'umbrella', 'bicycle', 'coffee', 'airport', 'hospital', 'library', 'kitchen', 'garden', 'bridge',
            'camera', 'mountain', 'river', 'doctor', 'teacher', 'train', 'ticket', 'window', 'breakfast',
            'market', 'museum', 'restaurant', 'luggage', 'laptop'
          ];
          const due = Date.now() + 86400000;
          const words = learned
            .map((w) => `'w:${w}':{ef:2.5,intervalMin:1440,reps:1,lapses:0,dueAt:${due},lastAt:${Date.now()},lastQ:5,seen:1}`)
            .join(',');
          return `\ntry{localStorage.setItem('learn-sm2-v1', JSON.stringify({data:{v:1,rounds:0,dailyDate:'',dailyNew:0,dailyReview:0,words:{${words}}}}))}catch(e){}`;
        })()
      : '';
    // --fail-save：把 learn-sm2-v1 的写入打成抛错（只在浏览器里注入，产物代码零改动），
    // 页面会走到"写入后读回比对不通过"的失败分支 —— 这就是要截的失败态
    const failSaveGuard = args.includes('--fail-save')
      ? `\n(() => { const s = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'learn-sm2-v1') throw new Error('forced write failure (--fail-save)'); return s.call(this, k, v); }; })();`
      : '';
    // --fail-save-once：只让第一次写入失败，用来验证「重试保存」真能把这一题救回来（成功态随即接管）
    const failSaveOnceGuard = args.includes('--fail-save-once')
      ? `\n(() => { const s = Storage.prototype.setItem; let fired = false; Storage.prototype.setItem = function (k, v) { if (k === 'learn-sm2-v1' && !fired) { fired = true; throw new Error('forced write failure (--fail-save-once)'); } return s.call(this, k, v); }; })();`
      : '';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source:
        stub +
        seedShort +
        failSaveGuard +
        failSaveOnceGuard +
        `\ntry{localStorage.setItem('privacy-consent', JSON.stringify({data:true}));` +
        `localStorage.setItem('onboarded-v2', JSON.stringify({data:true}));` +
        `localStorage.setItem('onboarded-v2:probe-user-0001', JSON.stringify({data:true}));}catch(e){}`
    });
    await cdp.send('Page.navigate', { url: ROUTE });
    await sleep(3500);

    // 首屏可能是开屏/登录/首启同意层；本页是纯本地页，等它挂载即可
    const mounted = await waitFor(cdp, `document.querySelector('taro-view-core')`, 20000);
    if (!mounted) throw new Error('page did not mount');

    // 首启同意层（合法合规组件，真点一次，不伪造记录）
    const consent = await evaluate(cdp, `document.body.innerText.includes('同意并继续')`);
    if (consent) {
      await clickText(cdp, '同意并继续', 900);
      console.log('dismissed consent layer');
    }

    /*
     * 证据截图（2026-12-10 收尾）：保存失败态 / 保存成功态各一张，同一道题、同一个视口。
     * 视口拉到 390×760，一屏就能同时看见顶部状态牌与反馈块，不用拼图、也不留大片空白。
     * 判据落在文本上（不是看颜色）：失败态整页不得出现带值的复习时间与 ease，成功态必须出现。
     */
    if (args.includes('--fail-save') || args.includes('--save-ok')) {
      const isFail = args.includes('--fail-save');
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
      await waitFor(cdp, `[...document.querySelectorAll('img')].some(i => (i.getAttribute('src') || '').includes('umbrella'))`, 12000);
      await clickImageOf(cdp, 'umbrella');
      await sleep(700);
      const text = await evaluate(cdp, `document.body.innerText`);
      // 判据只认"带值的复习时间"：`下次复习：1 天 ...` 那种。失败说明里会出现"下次复习时间要等存上"，
      // 那是拒绝给时间，不是报时间 —— 用冒号把两者分开
      const dueShown = /下次复习[:：]\s*\S/.test(text);
      const easeShown = /ease\s/.test(text);
      console.log(`STATE ${isFail ? 'save-fail' : 'save-ok'} dueShown=${dueShown} easeShown=${easeShown}`);
      console.log('>>> PAGE TEXT\n' + text);
      await shot(cdp, isFail ? '11-save-fail.png' : '12-save-ok.png');
      if (isFail && (dueShown || easeShown)) throw new Error('失败态仍出现复习时间 / ease');
      if (!isFail && !dueShown) throw new Error('成功态没有复习时间');
      return;
    }

    /*
     * --fail-save-once：先失败、再点「重试保存」。要证明三件事：
     * ① 失败态没有复习时间；② 重试真的把这一题写进去了；③ 成功后反馈块立刻回到「下次复习 + 继续」，
     * 不残留"没存上"（否则就是三态互相打架）。
     */
    if (args.includes('--fail-save-once')) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
      await waitFor(cdp, `[...document.querySelectorAll('img')].some(i => (i.getAttribute('src') || '').includes('umbrella'))`, 12000);
      await clickImageOf(cdp, 'umbrella');
      await sleep(700);
      const before = await evaluate(cdp, `document.body.innerText`);
      console.log(`RETRY before: hasRetry=${before.includes('重试保存')} dueShown=${/下次复习[:：]/.test(before)}`);
      if (!before.includes('重试保存') || /下次复习[:：]/.test(before)) throw new Error('失败态不符：应给重试、且不报复习时间');
      await clickText(cdp, '重试保存', 900);
      const after = await evaluate(cdp, `document.body.innerText`);
      console.log(`RETRY after: hasRetry=${after.includes('重试保存')} dueShown=${/下次复习[:：]\s*\S/.test(after)} failText=${after.includes('没存上')}`);
      if (after.includes('重试保存') || after.includes('没存上') || !/下次复习[:：]\s*\S/.test(after)) {
        throw new Error('重试成功后仍在失败态，或没有回到「下次复习」');
      }
      await shot(cdp, '13-save-retry-ok.png');
      console.log('>>> PAGE TEXT\n' + after);
      return;
    }

    // --seed-short：只截「结算 + 词书库 + 单元网格」三张（1 张卡就能到结算页）
    if (args.includes('--seed-short')) {
      await waitFor(cdp, `[...document.querySelectorAll('img')].some(i => (i.getAttribute('src') || '').includes('passport'))`, 12000);
      await clickImageOf(cdp, 'passport');
      await clickTextSoft(cdp, '继续', 600);
      await waitFor(cdp, `document.body.innerText.includes('本轮完成')`, 10000);
      await sleep(400);
      await shot(cdp, '08-review-queue.png');
      await clickTextSoft(cdp, '词书库', 1200);
      await shot(cdp, '09-word-books.png');
      await clickTextSoft(cdp, '四级核心', 3000);
      await shot(cdp, '10-cet4-units.png');
      return;
    }

    // 1) 看词选图
    await waitFor(cdp, `[...document.querySelectorAll('img')].some(i => (i.src||'').includes('umbrella'))`, 10000);
    await shot(cdp, '01-word-to-image.png');

    // 2) 选正确图 → 反馈
    await clickImageOf(cdp, 'umbrella');
    await sleep(500);
    await shot(cdp, '02-feedback-correct.png');
    await clickText(cdp, '继续');

    // 3) 看图选词
    await sleep(500);
    await shot(cdp, '03-image-to-word.png');
    await clickText(cdp, 'bicycle');
    await clickText(cdp, '继续');

    // 4) 拼写
    await sleep(500);
    await shot(cdp, '04-spell.png');
    await typeInto(cdp, 'coffee');
    await clickText(cdp, '提交');
    await sleep(400);
    await shot(cdp, '05-spell-feedback.png');
    await clickText(cdp, '继续');

    // 5) 听音辨义
    await sleep(600);
    await shot(cdp, '06-listen.png');
    await clickText(cdp, 'n. 机场');
    await clickText(cdp, '继续');

    // 6) 例句填空
    await sleep(500);
    await shot(cdp, '07-cloze.png');
    await clickText(cdp, 'hospital');
    await clickText(cdp, '继续');

    // 7) 走完剩余卡片：优先点正确的，认不出来就点第一个；直到出现"本轮完成"
    const expected = ['library', 'kitchen', 'garden', 'bridge', 'camera', 'mountain', 'river'];
    let guard = 0;
    while (guard < 25) {
      guard += 1;
      const done = await evaluate(cdp, `document.body.innerText.includes('本轮完成')`);
      if (done) break;
      const hasInput = await evaluate(cdp, `!!document.querySelector('input')`);
      const hasImgOptions = await evaluate(cdp, `[...document.querySelectorAll('img')].some(i => (i.getAttribute('src')||'').includes('word-images'))`);
      if (hasInput) {
        const term = expected.shift() || 'word';
        await typeInto(cdp, term).catch(() => {});
        const okSubmit = await clickTextSoft(cdp, '提交', 400);
        if (!okSubmit) {
          const txt = await evaluate(cdp, `document.body.innerText.slice(-260)`);
          console.log('DIAG no-submit; page tail:', JSON.stringify(txt));
          await clickTextSoft(cdp, '继续', 400);
        }
      } else if (hasImgOptions) {
        const term = expected.shift() || 'library';
        await clickImageOf(cdp, term).catch(async () => {
          await evaluate(cdp, `(() => { const i=[...document.querySelectorAll('img')].find(x=>(x.getAttribute('src')||'').includes('word-images')); if(i){let el=i;for(let k=0;k<4&&el;k++){if(getComputedStyle(el).cursor==='pointer')break;el=el.parentElement;}(el||i).click();return 'ok'} return 'nf' })()`);
          await sleep(400);
        });
      } else {
        const picked = await evaluate(
          cdp,
          `(() => { const els=[...document.querySelectorAll('taro-view-core,taro-text-core')].filter(e=>/^[A-D]$/.test((e.textContent||'').trim())); if(!els.length) return 'nf'; let el=els[0]; for(let k=0;k<4&&el;k++){if(getComputedStyle(el).cursor==='pointer')break;el=el.parentElement;} (el||els[0]).click(); return 'ok' })()`
        );
        if (picked !== 'ok') break;
        await sleep(400);
      }
      await clickTextSoft(cdp, '继续', 450);
    }

    // 8) 结算 / 复习队列
    await waitFor(cdp, `document.body.innerText.includes('本轮完成')`, 15000);
    await sleep(400);
    await shot(cdp, '08-review-queue.png');

    // 9) 词书库
    await clickText(cdp, '词书库');
    await sleep(800);
    await shot(cdp, '09-word-books.png');

    // 10) 打开四级词书 → 单元网格
    await clickText(cdp, '四级核心');
    await sleep(2500);
    await shot(cdp, '10-cet4-units.png');

    const info = await evaluate(cdp, `({ title: document.title, text: document.body.innerText.slice(0, 400) })`);
    console.log(JSON.stringify(info, null, 2));
  } catch (err) {
    try {
      const bad = (cdp?.events || []).filter((e) => e.method === 'Runtime.exceptionThrown' || e.method === 'Log.entryAdded');
      for (const b of bad.slice(-6)) console.log('EVENT', b.method, JSON.stringify(b.params).slice(0, 400));
    } catch {}
    console.error('SHOT FAILED:', err.message);
    process.exitCode = 1;
  } finally {
    try {
      cdp?.ws.close();
    } catch {
      /* ignore */
    }
    chrome.kill();
    await sleep(300);
    try {
      fs.rmSync(udd, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
})();
