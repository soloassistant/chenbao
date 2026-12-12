#!/usr/bin/env node
/**
 * verify-ledger-category.mjs — 分类改名 / 换图标的**浏览器级**端到端门禁。
 *
 * 为什么要有这一层（2026-12-02）：
 *   `verify-ledger-pages.mjs` 是**源码级**接线断言，只能证明「页面里写了改名入口」。
 *   但用户真正要的是「点得到、改得动、落库生效」——
 *   而这两件事历史上都出过事故：
 *     · 入口写成了折叠面板里的另一个按钮 ⇒ 用户根本点不到；
 *     · 改完名字不落库，界面看着变了、刷新又回去。
 *   所以这里用真 Chrome 点一遍：打开分类面板 → 改名 → 换图标 → 读 localStorage 断言。
 *
 * 用法：node .tools/verify-ledger-category.mjs [--json]
 * 退出码：0 = 全通过；1 = 有失败；2 = 环境缺失（SKIP）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PROBE = path.join(ROOT, '.tools', 'cdp-probe.mjs');
const STUB = path.join(ROOT, '.tools', 'cdp-probe-session.js');
const MERGED = path.join(ROOT, '.tools', '.seed-category.tmp.js');
const asJson = process.argv.includes('--json');

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  'C:\\Users\\geral\\.agent-browser\\browsers\\chrome-154.0.8037.92\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * 种子：一个内置分类（不可改名）+ 一个自建分类（可改名/换图标）。
 * 必须用 Taro 的存储格式 `{data: 值}`，否则 getStorageSync 读到空串（见 seed-ledger.js 注释）。
 */
const SEED = `
(function () {
  try {
    var taroSet = function (key, value) {
      localStorage.setItem(key, JSON.stringify({ data: value }));
    };
    taroSet('ledger-categories', [
      { id: 'cat_food', name: '餐饮', icon: '🍜', kind: 'expense' },
      { id: 'cat_custom', name: '我的分类', icon: '📦', kind: 'expense' },
    ]);
    taroSet('ledgerEntries', []);
  } catch (e) {}
})();
`;

function serveDist() {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0]);
    let file = path.resolve(DIST, '.' + url);
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function runProbe(url, expr, waitMs, initScript) {
  return new Promise((resolve) => {
    const args = [
      PROBE, url, '375', '812',
      '--expr', expr,
      '--wait', String(waitMs),
      '--init-script', initScript,
      '--block-url', 'cdn.jsdelivr.net', 'unpkg.com', 'cdnjs.cloudflare.com',
    ];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env } });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ code: -1, parsed: null, stdout: out, stderr: `${err}\nspawn: ${e.message}` }));
    child.on('close', (code) => {
      let parsed = null;
      // 探针把结果整段 JSON.stringify(x, null, 2) 打到 stdout ⇒ 整体 parse，
      // 不能只取最后一行（那是 pretty-print 的 "}"）。
      try { parsed = JSON.parse(out.trim()); } catch { parsed = null; }
      resolve({ code, parsed, stdout: out, stderr: err });
    });
  });
}

/** 页面内脚本：真点一遍改名 / 换图标，最后回读 localStorage。 */
const PAGE_EXPR = `(async ()=>{
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const all = () => Array.from(document.querySelectorAll('*'));
  // CSS Module 的类名形如 index-module__manageActions___HASH，
  // 必须按 '__<name>_' 精确匹配，否则 'manageAction' 会命中外层 'manageActions' 容器。
  const hasMod = (el, name) => {
    const c = typeof el.className === 'string' ? el.className : '';
    return c.split(/\\s+/).some((x) => x.includes('__' + name + '_'));
  };
  const byMod = (name) => all().find((el) => hasMod(el, name));
  const byModAll = (name) => all().filter((el) => hasMod(el, name));

  // 等应用真的挂载（骨架屏退场 + 录入按钮出现）
  for (let i = 0; i < 40; i++) {
    const btn = byMod('entryCatBtn');
    const root = document.getElementById('app');
    if (btn && root && root.children.length > 0) break;
    await sleep(250);
  }

  const out = { steps: [] };
  const note = (step, ok, detail) => out.steps.push({ step, ok: !!ok, detail: detail || '' });

  // 1) 打开分类面板
  const catBtn = byMod('entryCatBtn');
  if (!catBtn) { note('打开分类面板', false, '找不到分类按钮'); return JSON.stringify(out); }
  catBtn.click();
  for (let i = 0; i < 20 && !byMod('catManage'); i++) await sleep(150);
  const manageBox = byMod('catManage');
  note('打开分类面板', !!manageBox, manageBox ? 'catManage 出现' : 'catManage 未出现');
  if (!manageBox) return JSON.stringify(out);

  // 2) 展开「管理分类」（折叠面板里的开关）
  const toggle = manageBox.querySelector('[class*="__budgetCap_"]');
  if (!toggle) { note('展开管理分类', false, '找不到管理开关'); return JSON.stringify(out); }
  toggle.click();
  for (let i = 0; i < 20 && byModAll('manageRow').length === 0; i++) await sleep(150);
  const rows = byModAll('manageRow');
  note('展开管理分类', rows.length > 0, 'rows=' + rows.length);
  if (rows.length === 0) return JSON.stringify(out);

  // 3) 内置分类行不给改名/换图标入口，自建分类行必须有
  //    注意：外层容器类名是 'manageActions'，它**包含** 'manageAction' 子串，
  //    直接 querySelectorAll('[class*="manageAction"]') 会把容器一起选中 ⇒ 点容器没反应。
  //    所以统一走「容器 > 直接子元素」这一层，容器/按钮的层次才不会混。
  const actionsOf = (row) => {
    const box = row.querySelector('[class*="__manageActions_"]');
    return box ? Array.from(box.children) : [];
  };
  const rowInfo = rows.map((r) => ({
    text: (r.innerText || '').replace(/\\s+/g, ' ').trim(),
    actions: actionsOf(r).length,
  }));
  const customRow = rows.find((r) => (r.innerText || '').indexOf('我的分类') >= 0);
  const builtinRow = rows.find((r) => (r.innerText || '').indexOf('餐饮') >= 0);
  note('自建分类行有改名/换图标入口', !!customRow && actionsOf(customRow).length >= 3,
    customRow ? 'actions=' + actionsOf(customRow).length : '没找到自建分类行');
  note('内置分类行不给改名/换图标入口', !!builtinRow && actionsOf(builtinRow).length === 0,
    builtinRow ? 'actions=' + actionsOf(builtinRow).length : '没找到内置分类行');

  // 4) 点「改名」→ 改值 → 确认 → 断言落库
  let renamed = null;
  if (customRow) {
    const renameBtn = actionsOf(customRow)[0];
    if (renameBtn) renameBtn.click();
    for (let i = 0; i < 20 && !byMod('overlay'); i++) await sleep(150);
    const overlay = byMod('overlay');
    note('改名弹窗出现', !!overlay, overlay ? 'overlay 出现' : 'overlay 未出现');
    const input = overlay ? overlay.querySelector('input') : null;
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, '外卖');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      const confirmBtn = overlay.querySelector('[class*="__confirm_"]');
      if (confirmBtn) confirmBtn.click();
      await sleep(600);
      let cats = [];
      try { cats = (JSON.parse(localStorage.getItem('ledger-categories') || '{}').data) || []; } catch (e) {}
      renamed = cats.find((c) => c && c.id === 'cat_custom');
      note('改名已落库', !!renamed && renamed.name === '外卖', renamed ? 'name=' + renamed.name : '落库读不到');
    } else {
      note('改名弹窗出现', false, '弹窗里没有 input');
    }
  }

  // 5) 点「换图标」→ 选一个别的图标 → 断言落库
  let iconPicked = null;
  const customRow2 = byModAll('manageRow').find((r) => (r.innerText || '').indexOf('外卖') >= 0)
    || byModAll('manageRow').find((r) => (r.innerText || '').indexOf('我的分类') >= 0);
  if (customRow2) {
    const actions = actionsOf(customRow2);
    if (actions.length >= 2) actions[1].click();
    for (let i = 0; i < 20 && byModAll('iconCell').length === 0; i++) await sleep(150);
    const cells = byModAll('iconCell');
    note('图标选择面板出现', cells.length > 0, 'cells=' + cells.length);
    if (cells.length > 0) {
      const cur = (() => {
        try {
          const cats = (JSON.parse(localStorage.getItem('ledger-categories') || '{}').data) || [];
          const c = cats.find((x) => x && x.id === 'cat_custom');
          return c ? c.icon : '';
        } catch (e) { return ''; }
      })();
      const target = cells.find((c) => (c.innerText || '').trim() && (c.innerText || '').trim() !== cur);
      iconPicked = target ? (target.innerText || '').trim() : null;
      if (target) target.click();
      await sleep(600);
      let cats = [];
      try { cats = (JSON.parse(localStorage.getItem('ledger-categories') || '{}').data) || []; } catch (e) {}
      const c = cats.find((x) => x && x.id === 'cat_custom');
      note('换图标已落库', !!c && !!iconPicked && c.icon === iconPicked, c ? 'icon=' + c.icon + ' picked=' + iconPicked : '落库读不到');
    }
  }

  out.rowInfo = rowInfo;
  out.renamed = renamed;
  out.iconPicked = iconPicked;
  out.allOk = out.steps.every((s) => s.ok);
  return JSON.stringify(out);
})()`;

async function main() {
  const chrome = CHROME_CANDIDATES.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  });
  const skip = (reason) => {
    console.log(asJson ? JSON.stringify({ status: 'SKIP', reason }) : `[SKIP] ${reason}`);
    return 2;
  };
  if (!chrome) return skip('未找到 Chrome（需 CHROME_BIN 或本机已装 Chrome）');
  if (!fs.existsSync(path.join(DIST, 'index.html'))) return skip('dist 不存在，先跑 build:h5 + copy-assets');
  if (!fs.existsSync(STUB)) return skip('缺 .tools/cdp-probe-session.js');

  process.env.CHROME_BIN = chrome;
  fs.writeFileSync(MERGED, fs.readFileSync(STUB, 'utf8') + '\n' + SEED);

  const { server, port } = await serveDist();
  let r;
  try {
    r = await runProbe(`http://127.0.0.1:${port}/#/pages/ledger/index`, PAGE_EXPR, 14000, MERGED);
  } finally {
    server.close();
    try { fs.unlinkSync(MERGED); } catch { /* 临时文件删不掉不影响结论 */ }
  }

  const v = r.parsed && r.parsed.value;
  let d = null;
  try { d = v && typeof v === 'string' ? JSON.parse(v) : v; } catch { /* 探针没给出 JSON */ }
  if (!d) {
    console.log(asJson
      ? JSON.stringify({ status: 'FAIL', why: '探针未取到页面数据', probeCode: r.code, stderr: r.stderr.slice(0, 400) }, null, 2)
      : `[FAIL] 探针未取到页面数据\n${r.stdout.slice(0, 800)}`);
    return 1;
  }

  const steps = Array.isArray(d.steps) ? d.steps : [];
  const checks = steps.map((s) => ({ name: s.step, pass: !!s.ok, got: s.detail }));
  const pass = checks.length > 0 && checks.every((c) => c.pass);
  const out = { status: pass ? 'PASS' : 'FAIL', checks, detail: d };
  if (asJson) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`\n分类改名/换图标 端到端 — ${out.status}`);
    for (const c of checks) console.log(`  [${c.pass ? 'PASS' : 'FAIL'}] ${c.name}: ${c.got}`);
  }
  return pass ? 0 : 1;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error(err);
  process.exit(1);
});
