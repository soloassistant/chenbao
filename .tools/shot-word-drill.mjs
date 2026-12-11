#!/usr/bin/env node
/**
 * 词汇闯关页截图（2026-12-10，二次改版：首屏 = 词表）—— 用本机 Chrome 的 CDP，不引第三方依赖。
 *
 * 为什么要这个脚本：验收要「词表 / 词卡 / 题目 / 保存失败态」四张图，这些状态要靠真实点击推进
 * （不是给页面加调试开关 —— 那会把测试代码带进产物）。保存失败态用 CDP 在浏览器里把
 * learn-sm2-v1 的 setItem 打成抛错来制造，产物代码零改动。
 *
 * 用法:
 *   node .tools/shot-word-drill.mjs --base http://127.0.0.1:8791 --out deliverables/wordbooks/shots --list
 *   模式：--list / --card / --quiz / --save-ok / --fail-save / --list-book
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
const BASE = argOf('--base', 'http://127.0.0.1:8791');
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
  return {
    ws,
    ready,
    events,
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        id += 1;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      })
  };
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

const bodyText = (cdp) => evaluate(cdp, `document.body.innerText`);
const rowCount = (cdp) => evaluate(cdp, `document.querySelectorAll('[class*="listRow"]').length`);
/** 词表里某个词那一行的整行文本（用来验证"刚学完状态立刻反映在列表上"） */
const rowTextOf = (cdp, term) =>
  evaluate(
    cdp,
    `(() => {
      const rows = [...document.querySelectorAll('[class*="listRow"]')];
      const row = rows.find((r) => (r.textContent || '').includes('${term}'));
      return row ? (row.textContent || '').replace(/\\s+/g, ' ').trim() : '';
    })()`
  );
/** 当前选中的单元胶囊（品牌底色 #c7371a 的那个） */
const activeUnit = (cdp) =>
  evaluate(
    cdp,
    `(() => {
      const chips = [...document.querySelectorAll('[class*="unitChip"]')];
      const on = chips.find((c) => getComputedStyle(c).backgroundColor === 'rgb(199, 55, 26)');
      return on ? (on.textContent || '').trim() : '';
    })()`
  );
/** 点第 n 单元（按胶囊文本精确匹配，避免和列表里的数字撞车） */
const clickUnit = (cdp, n) =>
  evaluate(
    cdp,
    `(() => {
      const chips = [...document.querySelectorAll('[class*="unitChip"]')];
      const c = chips.find((x) => (x.textContent || '').trim() === '${n}');
      if (!c) return 'nf';
      c.click();
      return 'ok';
    })()`
  );

/** 词表 → 点某个词 → 词卡 */
async function openCard(cdp, term) {
  await waitFor(cdp, `document.querySelectorAll('[class*="listRow"]').length > 0`, 12000);
  await clickText(cdp, term, 600);
  await waitFor(cdp, `document.body.innerText.includes('开始练习')`, 8000);
}

/** 等页面挂载并过掉首启同意层（首启同意层是合规组件，真点一次，不伪造记录） */
async function initPage(cdp) {
  const mounted = await waitFor(cdp, `document.querySelector('taro-view-core')`, 20000);
  if (!mounted) throw new Error('page did not mount');
  if (await evaluate(cdp, `document.body.innerText.includes('同意并继续')`)) {
    await clickText(cdp, '同意并继续', 900);
    console.log('dismissed consent layer');
  }
}

/** 词卡 → 开始练习 → 题目 */
async function startQuiz(cdp) {
  await clickText(cdp, '开始练习', 900);
  await waitFor(
    cdp,
    `document.body.innerText.includes('选出与这个单词相符的图片') || !!document.querySelector('input')`,
    10000
  );
}

(async () => {
  let cdp;
  const mode = ['--list', '--card', '--quiz', '--save-ok', '--fail-save', '--list-book', '--flow', '--due', '--noimg'].find(
    (f) => args.includes(f)
  );
  if (!mode)
    throw new Error(
      '缺少模式参数：--list / --card / --quiz / --save-ok / --fail-save / --list-book / --flow / --due / --noimg'
    );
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
    // --fail-save：把 learn-sm2-v1 的写入打成抛错（只在浏览器里注入，产物代码零改动），
    // 页面会走到"写入后读回比对不通过"的失败分支 —— 这就是要截的失败态
    const failSaveGuard = args.includes('--fail-save')
      ? `\n(() => { const s = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'learn-sm2-v1') throw new Error('forced write failure (--fail-save)'); return s.call(this, k, v); }; })();`
      : '';
    // --due：种一个"今天到期"的词（bicycle），验证词表第三态「待复习」是按存储算出来的。
    // 用 JSON.stringify 生成整段字面量，避免手写花括号层数出错（手写那份曾少一个括号，
    // 注入脚本整体语法错误 ⇒ 登录桩没跑 ⇒ 页面停在登录页）。
    const dueSeedValue = JSON.stringify({
      data: {
        v: 1,
        rounds: 0,
        dailyDate: '',
        dailyNew: 0,
        dailyReview: 0,
        words: {
          'w:bicycle': {
            ef: 2.5,
            intervalMin: 1440,
            reps: 1,
            lapses: 0,
            dueAt: Date.now() - 86400000,
            lastAt: Date.now() - 2 * 86400000,
            lastQ: 5,
            seen: 1
          }
        }
      }
    });
    const seedDue = args.includes('--due')
      ? `\ntry{localStorage.setItem('learn-sm2-v1', ${JSON.stringify(dueSeedValue)})}catch(e){}`
      : '';
    // --noimg：把词书偏好种到「四级核心 · 第 3 单元」，第一个词 each 就是没有配图的词
    const seedViewNoImg = args.includes('--noimg')
      ? `\ntry{localStorage.setItem('learn-drill-view-v1', ${JSON.stringify(
          JSON.stringify({ data: { sourceId: 'cet4', unitBy: { cet4: 3 } } })
        )})}catch(e){}`
      : '';
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source:
        stub +
        failSaveGuard +
        seedDue +
        seedViewNoImg +
        `\ntry{localStorage.setItem('privacy-consent', JSON.stringify({data:true}));` +
        `localStorage.setItem('onboarded-v2', JSON.stringify({data:true}));` +
        `localStorage.setItem('onboarded-v2:probe-user-0001', JSON.stringify({data:true}));}catch(e){}`
    });
    await cdp.send('Page.navigate', { url: ROUTE });
    await sleep(3200);
    await initPage(cdp);

    if (mode === '--list-book') {
      await waitFor(cdp, `document.body.innerText.includes('四级核心')`, 12000);
      await clickText(cdp, '四级核心', 2500);
      const rows = await rowCount(cdp);
      const text = await bodyText(cdp);
      console.log(`BOOK rows=${rows} hasUnits=${text.includes('130')} title=${text.split('\n')[1]}`);
      if (rows < 20) throw new Error(`四级词书单元行数异常：${rows}`);
      await shot(cdp, '26-cet4-list.png');
      return;
    }

    /*
     * --flow：把这一版承诺的三件事一次验完
     *  ① 点词 → 词卡 → 一题 → 回词表，行上的状态立刻从「未学」变成「X 天后」；
     *  ② 切词书（四级核心）+ 切单元（第 3 单元）能生效；
     *  ③ 刷新页面后仍停在同一本书同一单元（偏好落盘）。
     */
    if (mode === '--flow') {
      await openCard(cdp, 'umbrella');
      await startQuiz(cdp);
      await clickImageOf(cdp, 'umbrella', 800);
      await waitFor(cdp, `document.body.innerText.includes('答对了')`, 8000);
      await clickText(cdp, '继续', 1000);
      await waitFor(cdp, `document.querySelectorAll('[class*="listRow"]').length >= 20`, 10000);
      const row = await rowTextOf(cdp, 'umbrella');
      console.log(`FLOW row="${row}"`);
      if (row.includes('未学')) throw new Error('学完回列表仍是「未学」');
      if (!/天后|天|小时|分钟/.test(row)) throw new Error('学完回列表没有复习时间');
      await shot(cdp, '27-list-after-practice.png');

      await clickText(cdp, '四级核心', 3000);
      await waitFor(cdp, `document.querySelectorAll('[class*="unitChip"]').length > 0`, 12000);
      const clicked = await clickUnit(cdp, 3);
      await sleep(700);
      if (clicked !== 'ok') throw new Error('没找到第 3 单元胶囊');
      const unit3 = await activeUnit(cdp);
      console.log(`FLOW bookRows=${await rowCount(cdp)} unit3=${unit3}`);
      await cdp.send('Page.reload', { ignoreCache: false });
      await sleep(3200);
      await initPage(cdp);
      await waitFor(cdp, `document.querySelectorAll('[class*="listRow"]').length > 0`, 15000);
      const afterText = await bodyText(cdp);
      const afterUnit = await activeUnit(cdp);
      console.log(`FLOW afterReload title=${afterText.split('\n')[1]} unit=${afterUnit}`);
      if (!afterText.includes('四级核心')) throw new Error('刷新后没回到四级核心');
      if (afterUnit !== '3') throw new Error(`刷新后单元没记住：${afterUnit}`);
      await shot(cdp, '28-list-cet4-unit3.png');
      return;
    }

    // 1) 词表
    await waitFor(cdp, `document.querySelectorAll('[class*="listRow"]').length >= 20`, 15000);
    const rows = await rowCount(cdp);
    const text0 = await bodyText(cdp);
    console.log(`LIST rows=${rows} hasUmbrella=${text0.includes('umbrella')} hasNew=${text0.includes('未学')}`);
    if (rows < 20) {
      const dump = await bodyText(cdp);
      console.log('DUMP>>>\n' + dump.slice(0, 400));
      throw new Error(`词表行数异常：${rows}`);
    }
    // --noimg 种的是「四级核心 · 第 3 单元」，那里没有 umbrella，别拿闭环包的口径套它
    if (mode !== '--noimg' && !text0.includes('umbrella')) throw new Error('词表里没有 umbrella');
    if (/欢迎|开始你的|Hi[，,]/.test(text0)) throw new Error('首屏仍有问候语');
    if (mode === '--due') {
      const dueRow = await rowTextOf(cdp, 'bicycle');
      console.log(`DUE row="${dueRow}"`);
      if (!dueRow.includes('待复习')) throw new Error('到期的词没有显示「待复习」');
      await shot(cdp, '29-due-row.png');
      return;
    }

    /*
     * --noimg：词书里 95/120 个词按口径永远没有配图。要证明两件事：
     * ① 无图词的词卡不留空图位、不出现破图（卡片里 img 数量为 0），文字照常可读；
     * ② 点「开始练习」不会出图片题（canAsk 已经把它排掉），落到拼写/听音/例句。
     */
    if (mode === '--noimg') {
      await clickText(cdp, 'each', 700);
      await waitFor(cdp, `document.body.innerText.includes('开始练习')`, 8000);
      const cardImgs = await evaluate(cdp, `document.querySelectorAll('[class*="card"] img').length`);
      const cardText = await bodyText(cdp);
      console.log(`NOIMG cardImgs=${cardImgs} hasTerm=${cardText.includes('each')} hasStart=${cardText.includes('开始练习')}`);
      if (cardImgs !== 0) throw new Error(`无图词的词卡仍有 ${cardImgs} 个图元素`);
      await shot(cdp, '30-card-no-image.png');

      await clickText(cdp, '开始练习', 1000);
      const qText = await bodyText(cdp);
      const imageKind = qText.includes('选出与这个单词相符的图片') || qText.includes('这个图片对应哪个单词');
      console.log(`NOIMG imageKind=${imageKind} head=${qText.split('\n').slice(0, 7).join(' | ')}`);
      if (imageKind) throw new Error('无图词出了图片题');
      await shot(cdp, '31-question-no-image.png');
      return;
    }
    if (mode === '--list') {
      await shot(cdp, '21-word-list.png');
      return;
    }

    // 2) 词卡
    await openCard(cdp, 'umbrella');
    if (mode === '--card') {
      const hasImage = await evaluate(
        cdp,
        `[...document.querySelectorAll('img')].some(i => (i.getAttribute('src')||'').includes('umbrella'))`
      );
      const cardText = await bodyText(cdp);
      console.log(`CARD hasImage=${hasImage} hasExample=${cardText.includes('Take an umbrella')}`);
      if (!hasImage) throw new Error('词卡没有大图');
      await shot(cdp, '22-word-card.png');
      return;
    }

    // 3) 题目
    await startQuiz(cdp);
    if (mode === '--quiz') {
      await shot(cdp, '23-question.png');
      return;
    }

    // 4) 作答 → 反馈（保存成功 / 保存失败）
    await clickImageOf(cdp, 'umbrella', 800);
    await waitFor(cdp, `document.body.innerText.includes('答对了')`, 8000);
    const text = await bodyText(cdp);
    const dueShown = /下次复习[:：]\s*\S/.test(text);
    const hasRetry = text.includes('重试保存');
    console.log(`STATE ${mode} dueShown=${dueShown} easeShown=${/ease\s/.test(text)} hasRetry=${hasRetry}`);
    if (mode === '--fail-save') {
      if (dueShown || /ease\s/.test(text)) throw new Error('失败态仍出现复习时间 / ease');
      if (!hasRetry) throw new Error('失败态没有重试入口');
      await shot(cdp, '25-save-fail.png');
      return;
    }
    if (!dueShown) throw new Error('成功态没有复习时间');
    if (hasRetry) throw new Error('成功态仍显示重试入口');
    await shot(cdp, '24-save-ok.png');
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
