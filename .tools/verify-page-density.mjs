#!/usr/bin/env node
/**
 * verify-page-density.mjs —— 首屏密度门禁（G-density）
 * 口径：固定底栏 5 个可点不计入内容可点（tabBarDelta.current 的 Tab 页统一扣 5）；内容选择器按 contentSelectors390 单列扣除
 * （依据「点击后是否改变路由」）。规则：无例外页 ≤200 字/≤12 可点；存量超标页须登记 notFixedByNewPages；例外只能收紧。
 * 用法：node .tools/verify-page-density.mjs [ia-target.json] | --self-test
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_IA = path.join(process.cwd(), 'docs', 'ia-target.json');
const TAB_BAR = 5;
const clone = (o) => JSON.parse(JSON.stringify(o));
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_VP = '390x844';

// ── 首屏元素快照（G-density 的 golden）──────────────────────────────────────
// 口径从「数文字 / 数可点」升级为「390×844 下首屏元素的块顺序 + 块高度 + 块内可点数」：
// 只改文案不改版式时数字会动、快照不动；改版式（块变高/换顺序/塞控件）则快照 diff 变红。
// 快照必须显式更新（--update-snapshot），否则任何漂移都按失败处理。
function blockName(sel) {
  const m = String(sel || '').match(/index-module__([A-Za-z0-9_]+?)___/);
  return m ? m[1] : (String(sel || '').split(/[\s.>#]/)[0] || '?');
}

function buildSnapshot(cap) {
  const pages = {};
  for (const p of cap) {
    const m = p.metrics;
    if (!m || !m.firstScreen) continue;
    const sorted = (m.clickables || [])
      .filter((c) => c.first)
      .slice()
      .sort((a, b) => (a.y - b.y) || (a.h - b.h) || String(a.sel).localeCompare(String(b.sel)));
    const blocks = [];
    for (const c of sorted) {
      const top = Number(c.y) || 0;
      const h = Number(c.h) || 0;
      const name = blockName(c.sel);
      const last = blocks[blocks.length - 1];
      if (!last || last.name !== name) {
        blocks.push({ order: blocks.length, name, top, bottom: top + h, clickables: 0 });
      }
      const b = blocks[blocks.length - 1];
      b.bottom = Math.max(b.bottom, top + h);
      b.clickables++;
    }
    pages[p.page] = {
      firstScreenClickables: m.firstScreen.clickables,
      blocks: blocks.map((b) => ({ order: b.order, name: b.name, height: +(b.bottom - b.top).toFixed(1), clickables: b.clickables })),
    };
  }
  return { viewport: SNAPSHOT_VP, pages };
}

function diffSnapshot(want, got) {
  const wp = want.pages || {};
  const gp = got.pages || {};
  for (const name of [...new Set([...Object.keys(wp), ...Object.keys(gp)])].sort()) {
    if (JSON.stringify(wp[name]) === JSON.stringify(gp[name])) continue;
    const fmt = (p) => (p && p.blocks ? p.blocks.map((b) => `${b.name}:${b.height}px×${b.clickables}可点`).join(' | ') : '(缺页)');
    return `页 ${name} 不一致\n    快照: ${fmt(wp[name])}\n    实测: ${fmt(gp[name])}`;
  }
  return '';
}

// 一人读友好的稳定格式：一页一行。整体 diff 只在变化的页上出现，不会因格式化膨胀。
function formatSnapshot(s) {
  const lines = Object.keys(s.pages).sort().map((k) => `    ${JSON.stringify(k)}: ${JSON.stringify(s.pages[k])}`);
  return `{\n  "viewport": ${JSON.stringify(s.viewport)},\n  "pages": {\n${lines.join(',\n')}\n  }\n}\n`;
}

function evaluate(ia) {
  const budget = ia.budget || {};
  const values = (ia.densityBaseline && ia.densityBaseline.values) || {};
  const exceptions = new Map((budget.exceptions || []).map((e) => [e.route, e]));
  const knownOver = new Map((ia.notFixedByNewPages || []).map((e) => [e.route, e]));
  const tabs = new Set((ia.tabBarDelta && ia.tabBarDelta.current) || []);
  const failures = [];
  const rows = [];
  const newNoData = [];
  const effective = (route, v) => {
    let n = Number(v.clickables390) || 0;
    if (tabs.has(route)) n -= TAB_BAR;
    if (v.contentSelectors390) n -= Number(v.contentSelectors390);
    return n;
  };
  for (const page of ia.pages || []) {
    const route = page.route;
    const v = values[route];
    if (!v) {
      if (page.status !== 'new') {
        failures.push(`${route}: existing 页缺密度基线`);
        continue;
      }
      const e = exceptions.get(route);
      if (e && (!e.why || e.why.trim().length < 10)) failures.push(`${route}: 新页例外缺理由`);
      if (e && !(e.firstScreenClickables > 0)) failures.push(`${route}: 新页例外额度无效`);
      if (!e) newNoData.push(route);
      continue;
    }
    const chars = Number(v.chars390);
    const raw = Number(v.clickables390);
    const clk = effective(route, v);
    const e = exceptions.get(route);
    let verdict;
    if (e) {
      if (!e.why || e.why.trim().length < 10) failures.push(`${route}: 例外缺理由`);
      if (e.firstScreenClickables > raw) failures.push(`${route}: 例外放宽 ${e.firstScreenClickables} > 基线 ${raw}`);
      if (clk > e.firstScreenClickables) failures.push(`${route}: 有效可点 ${clk} > 例外 ${e.firstScreenClickables}`);
      verdict = `例外≤${e.firstScreenClickables}`;
    } else if (chars <= budget.firstScreenChars && clk <= budget.firstScreenClickables) {
      verdict = '达标';
    } else {
      const k = knownOver.get(route);
      if (!k) failures.push(`${route}: 超标未登记 chars=${chars} clk=${clk}`);
      else {
        if (chars > (k.chars ?? Infinity)) failures.push(`${route}: 字符回潮 ${chars} > ${k.chars}`);
        if (raw > (k.clickables390 ?? Infinity)) failures.push(`${route}: 可点回潮 ${raw} > ${k.clickables390}`);
        verdict = '存量登记';
      }
    }
    if (v.clickablesTotal390 != null && Number(v.clickablesTotal390) < raw) failures.push(`${route}: 全页可点 < 首屏可点`);
    rows.push({ route, chars, raw, clk, verdict });
  }
  for (const m of (ia.mergeAllowance && ia.mergeAllowance.items) || []) {
    if (!m.why || m.why.trim().length < 10) failures.push(`mergeAllowance ${m.host}: 缺理由`);
    if ((m.allowedFirstScreenClickables ?? 0) > budget.firstScreenClickables) {
      failures.push(`mergeAllowance ${m.host}: 额度 > 默认 ${budget.firstScreenClickables}`);
    }
    if (!(ia.pages || []).some((p) => p.route === m.host)) failures.push(`mergeAllowance ${m.host}: 宿主页不存在`);
  }
  return { rows, failures, newNoData };
}

function printReport(ia, result) {
  const b = ia.budget || {};
  console.log(`口径：首屏 ≤${b.firstScreenChars} 字 / ≤${b.firstScreenClickables} 可点；底栏 ${TAB_BAR} 不计；内容选择器单列`);
  console.log('route'.padEnd(36), '字', '原可点', '有效', '判定');
  console.log('-'.repeat(76));
  for (const r of result.rows) {
    console.log(r.route.padEnd(36), String(r.chars).padStart(4), String(r.raw).padStart(6), String(r.clk).padStart(5), r.verdict);
  }
  if (result.newNoData.length) console.log('\n未上线新页（无基线，暂不判定）：' + result.newNoData.join(', '));
  console.log(`\n页数 ${result.rows.length}；存量登记 ${result.rows.filter((r) => r.verdict === '存量登记').length}；失败 ${result.failures.length}`);
}

/** ia-target.json 的形状校验 —— 形状不对必须报错退出，不能继续判。
 *  为什么必须有（2026-12-05 复验 N-1）：evaluate() 对**任何** JSON 都会返回
 *  「页数 0 / 失败 0」⇒ 把采集产物当 ia-target 传进来也会「全绿」退出 0。
 *  那是假绿，不是通过。宁可报错，也不要在空集上报绿。
 */
function assertIaShape(ia, src) {
  const problems = [];
  if (!ia || typeof ia !== 'object' || Array.isArray(ia)) problems.push('不是一个对象');
  const budget = ia && ia.budget;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)) problems.push('缺 budget');
  else {
    if (!Number.isFinite(Number(budget.firstScreenChars))) problems.push('budget.firstScreenChars 不是数字');
    if (!Number.isFinite(Number(budget.firstScreenClickables))) problems.push('budget.firstScreenClickables 不是数字');
  }
  const pages = ia && ia.pages;
  if (!Array.isArray(pages) || pages.length === 0) problems.push('pages 缺失或为空');
  else {
    const bad = pages.filter((p) => !p || typeof p.route !== 'string' || !p.route);
    if (bad.length) problems.push(`${bad.length} 个 page 缺 route`);
  }
  if (problems.length) {
    console.error(`✗ ia-target 形状不对（${src}）：${problems.join('；')}`);
    console.error('  这不是 IA 声明文件 —— 门禁拒绝在空集上「全绿」。');
    return false;
  }
  return true;
}

/** 参数解析：`--k=v` 与 `--k v` 两种写法都收。
 *  为什么两种都收（2026-12-05 复验 N-2）：只认等号形式时，
 *  `--capture x.json` 会被**静默忽略** ⇒ 快照比对不跑也不报错 ⇒ 门禁看起来是绿的，其实没比对。
 *  有 flag 却没有取值时记成空串，由调用方显式报错 —— 不能当没给。
 *  ⚠ 布尔型 flag（--self-test / --update-snapshot）**不吞下一个参数**：
 *  `--self-test ia.json` 里的 ia.json 是位置参数，不是 --self-test 的值。
 */
const BOOL_FLAGS = new Set(['self-test', 'update-snapshot']);
function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (typeof a !== 'string' || !a.startsWith('--')) { positional.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const key = a.slice(2);
    if (BOOL_FLAGS.has(key)) { flags[key] = 'true'; continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }
    else flags[key] = '';
  }
  return { flags, positional };
}

const args = process.argv.slice(2);
const { flags, positional } = parseArgs(args);
const iaPath = positional[0] || DEFAULT_IA;
const capturePath = flags.capture || null;
const snapshotPath = path.resolve(flags.snapshot || path.join(HERE, 'fixtures', 'density-snapshot-390x844.json'));

// 有 flag 却没有取值 ⇒ 明确报错退出（不静默跳过）
for (const k of ['capture', 'snapshot']) {
  if (k in flags && !flags[k]) { console.error(`✗ --${k} 缺少取值（写成 --${k}=<path> 或 --${k} <path>）`); process.exit(2); }
}

function runSnapshot(update) {
  if (!capturePath) {
    console.error('快照模式需要 --capture=<采集.json>');
    return false;
  }
  const actual = buildSnapshot(JSON.parse(fs.readFileSync(capturePath, 'utf8')));
  if (update) {
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    fs.writeFileSync(snapshotPath, formatSnapshot(actual), 'utf8');
    console.log(`快照已更新：${snapshotPath}（${Object.keys(actual.pages).length} 页，${SNAPSHOT_VP}）`);
    return true;
  }
  if (!fs.existsSync(snapshotPath)) {
    console.error(`✗ 缺快照：${snapshotPath}\n  显式生成：node .tools/verify-page-density.mjs --capture ${capturePath} --update-snapshot`);
    return false;
  }
  const diff = diffSnapshot(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')), actual);
  if (diff) {
    console.error(`✗ 首屏元素快照漂移（${SNAPSHOT_VP}）：\n  ${diff}\n  确认改动符合预期后显式更新：--update-snapshot`);
    return false;
  }
  console.log(`PASS 首屏元素快照一致（${SNAPSHOT_VP}，${Object.keys(actual.pages).length} 页）`);
  return true;
}

if (args.includes('--update-snapshot')) {
  process.exit(runSnapshot(true) ? 0 : 2);
}
if (capturePath && !args.includes('--self-test') && !runSnapshot(false)) process.exit(1);
if (args.includes('--self-test')) {
  const base = JSON.parse(fs.readFileSync(iaPath, 'utf8'));
  if (!assertIaShape(base, iaPath)) process.exit(2);
  const cases = [
    ['塞爆热点页', (d) => { d.densityBaseline.values['pages/library/index'].clickables390 += 20; }],
    ['把某页基线改大', (d) => { d.densityBaseline.values['pages/trade/index'].clickables390 += 1; }],
    ['新页例外无理由', (d) => { d.budget.exceptions.find((x) => x.route === 'pages/allFeatures/index').why = ''; }]
  ];
  let bad = 0;
  for (const [name, mutate] of cases) {
    const d = clone(base);
    mutate(d);
    const { failures } = evaluate(d);
    if (!failures.length) bad++;
    console.log(`${failures.length ? 'PASS' : 'FAIL'} ${name} ⇒ ${failures[0] || '没变红'}`);
  }
  // 快照判别力：把任意块高度 +1 ⇒ 必须判为漂移（证明 golden 不是摆设）
  if (capturePath) {
    const snap = buildSnapshot(JSON.parse(fs.readFileSync(capturePath, 'utf8')));
    const mutated = clone(snap);
    const first = Object.keys(mutated.pages)[0];
    if (first && mutated.pages[first].blocks[0]) {
      mutated.pages[first].blocks[0].height += 1;
      const d = diffSnapshot(snap, mutated);
      if (!d) bad++;
      console.log(`${d ? 'PASS' : 'FAIL'} 快照变异（${first} 块高度 +1）⇒ ${d ? '变红' : '没变红'}`);
    }
  }
  process.exit(bad ? 1 : 0);
}
if (!fs.existsSync(iaPath)) {
  console.error(`找不到 ia-target.json: ${iaPath}`);
  process.exit(2);
}
const ia = JSON.parse(fs.readFileSync(iaPath, 'utf8'));
if (!assertIaShape(ia, iaPath)) process.exit(2);
const result = evaluate(ia);
printReport(ia, result);
if (result.failures.length) {
  console.error('\nFAIL:');
  for (const f of result.failures) console.error(' - ' + f);
  process.exit(1);
}
console.log('\nPASS: G-density 全部通过');
