#!/usr/bin/env node
/**
 * verify-page-density.mjs —— 首屏密度门禁（G-density）
 * 口径：固定底栏 5 个可点不计入内容可点（tabBarDelta.current 的 Tab 页统一扣 5）；内容选择器按 contentSelectors390 单列扣除
 * （依据「点击后是否改变路由」）。规则：无例外页 ≤200 字/≤12 可点；存量超标页须登记 notFixedByNewPages；例外只能收紧。
 *
 * 用法：
 *   node .tools/verify-page-density.mjs                        # 默认读仓库根 docs/ia-target.json
 *   node .tools/verify-page-density.mjs <ia-target.json>       # 指定基线
 *   node .tools/verify-page-density.mjs --capture <采集.json>  # 同时校验 390x844 首屏元素快照
 *   node .tools/verify-page-density.mjs --capture=<采集.json>  # 同上（两种写法等价）
 *   node .tools/verify-page-density.mjs --self-test            # 判据自检
 *   --snapshot <path>      覆盖快照位置（默认 .tools/fixtures/density-snapshot-390x844.json）
 *   --update-snapshot      显式更新快照（必须同时给 --capture）
 *
 * 约定：默认路径由脚本自身位置推导，不依赖 cwd；环境变量 IA_TARGET_FILE / PAGE_DENSITY_IA 可覆盖。
 *      出现 --capture 但取不到有效路径、或路径不存在/不是数组，一律 exit 2（不静默跳过）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_IA = path.join(HERE, '..', 'docs', 'ia-target.json');
const DEFAULT_SNAPSHOT = path.join(HERE, 'fixtures', 'density-snapshot-390x844.json');
const TAB_BAR = 5;
const SNAPSHOT_VP = '390x844';
const clone = (o) => JSON.parse(JSON.stringify(o));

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
  // 「页数」= 目标页总数（ia.pages.length），不是有基线可判的行数 —— 防止桩文件把覆盖数说小。
  console.log(`\n页数 ${(ia.pages || []).length}（有基线判定 ${result.rows.length}，新页无基线 ${result.newNoData.length}）；存量登记 ${result.rows.filter((r) => r.verdict === '存量登记').length}；失败 ${result.failures.length}`);
}

// ── 参数解析：--k=v 与 --k v 两种写法都支持 ──────────────────────────────────
// 老版本只认 `--capture=<path>`，`--capture <path>` 会解析成 null 并静默不跑；
// 且 `args.find(a => !a.startsWith('--'))` 会把 `--capture` 的路径误当成 ia 位置参数。
const argv = process.argv.slice(2);
const opts = { ia: null, capture: null, snapshot: null, selfTest: false, updateSnapshot: false };
const parseErrors = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--self-test') { opts.selfTest = true; continue; }
  if (a === '--update-snapshot') { opts.updateSnapshot = true; continue; }
  if (a === '--capture' || a === '--snapshot') {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) parseErrors.push(`${a} 需要一个路径参数`);
    else { opts[a.slice(2)] = v; i++; }
    continue;
  }
  if (a.startsWith('--capture=')) {
    const v = a.slice('--capture='.length);
    if (!v) parseErrors.push('--capture 的路径为空');
    else opts.capture = v;
    continue;
  }
  if (a.startsWith('--snapshot=')) {
    const v = a.slice('--snapshot='.length);
    if (!v) parseErrors.push('--snapshot 的路径为空');
    else opts.snapshot = v;
    continue;
  }
  if (a.startsWith('--')) { parseErrors.push(`未知参数: ${a}`); continue; }
  if (opts.ia === null) opts.ia = a;
  else parseErrors.push(`多余的位置参数: ${a}`);
}
if (parseErrors.length) {
  console.error('✗ 参数解析失败：');
  for (const e of parseErrors) console.error('  - ' + e);
  console.error('  用法: node .tools/verify-page-density.mjs [ia-target.json] [--capture <采集.json>] [--self-test]');
  process.exit(2);
}

const envPath = process.env.IA_TARGET_FILE || process.env.PAGE_DENSITY_IA || '';
const iaPath = path.resolve(opts.ia || envPath || DEFAULT_IA);
const capturePath = opts.capture ? path.resolve(opts.capture) : null;
const snapshotPath = path.resolve(opts.snapshot || DEFAULT_SNAPSHOT);

if (opts.updateSnapshot && !capturePath) {
  console.error('✗ --update-snapshot 需要同时提供 --capture <采集.json>');
  process.exit(2);
}
if (capturePath && !fs.existsSync(capturePath)) {
  console.error(`✗ 找不到采集 JSON: ${capturePath}`);
  process.exit(2);
}

function readCapture() {
  let cap;
  try {
    cap = JSON.parse(fs.readFileSync(capturePath, 'utf8'));
  } catch (e) {
    console.error(`✗ 采集 JSON 解析失败: ${capturePath}\n  ${e.message}`);
    process.exit(2);
  }
  if (!Array.isArray(cap)) {
    console.error(`✗ 采集 JSON 顶层必须是数组: ${capturePath}`);
    process.exit(2);
  }
  return cap;
}

function runSnapshot(update) {
  const actual = buildSnapshot(readCapture());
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

// ── ia-target.json 内容校验（防「任何 JSON 都 exit 0」的假绿）──────────────────
function validateIa(ia) {
  if (!ia || typeof ia !== 'object' || Array.isArray(ia)) return ['顶层必须是对象'];
  const errs = [];
  const b = ia.budget;
  if (!b || typeof b !== 'object' || Array.isArray(b)) {
    errs.push('缺少 budget 对象');
  } else {
    if (!Number.isInteger(b.firstScreenChars) || b.firstScreenChars < 50 || b.firstScreenChars > 1000) {
      errs.push(`budget.firstScreenChars 必须是 50..1000 的整数，实际: ${JSON.stringify(b.firstScreenChars)}`);
    }
    if (!(typeof b.firstScreenClickables === 'number' && Number.isFinite(b.firstScreenClickables) && b.firstScreenClickables > 0)) {
      errs.push(`budget.firstScreenClickables 必须是正数，实际: ${JSON.stringify(b.firstScreenClickables)}`);
    }
  }
  if (!Array.isArray(ia.pages) || ia.pages.length === 0) {
    errs.push('pages 必须是非空数组');
  } else {
    // 防假绿：桩文件（4 页）会让密度门禁只判 3 页就 PASS；目标页数必须与声明一致且不得少于 20。
    if (ia.pages.length < 20) {
      errs.push(`pages 只有 ${ia.pages.length} 页（<20）⇒ 疑似把桩文件当基线，拒绝放行`);
    }
    if (!b || !Number.isInteger(b.pageCount)) {
      errs.push('budget.pageCount 必须是整数（目标页数唯一真源）');
    } else if (b.pageCount !== ia.pages.length) {
      errs.push(`budget.pageCount=${b.pageCount} ≠ pages.length=${ia.pages.length}`);
    }
    ia.pages.forEach((p, i) => {
      if (!p || typeof p !== 'object' || Array.isArray(p) || typeof p.route !== 'string' || p.route.trim() === '') {
        errs.push(`pages[${i}] 缺少非空 route 字符串`);
      }
    });
  }
  return errs;
}

function readIa() {
  if (!fs.existsSync(iaPath)) {
    console.error('✗ 找不到密度基线 ia-target.json');
    console.error(`  使用路径: ${iaPath}`);
    if (!opts.ia && !envPath) console.error(`  默认路径: ${DEFAULT_IA}（由脚本位置推导的仓库根 docs/）`);
    console.error('  用法: node .tools/verify-page-density.mjs [ia-target.json]');
    console.error('        或设环境变量 IA_TARGET_FILE=<ia-target.json 的路径>');
    process.exit(2);
  }
  let ia;
  try {
    ia = JSON.parse(fs.readFileSync(iaPath, 'utf8'));
  } catch (e) {
    console.error(`✗ ia-target.json 解析失败: ${iaPath}\n  ${e.message}`);
    process.exit(2);
  }
  const errs = validateIa(ia);
  if (errs.length) {
    console.error(`✗ ia-target.json 内容不合法: ${iaPath}`);
    for (const e of errs) console.error('  - ' + e);
    process.exit(2);
  }
  return ia;
}

if (opts.updateSnapshot) {
  process.exit(runSnapshot(true) ? 0 : 2);
}
if (capturePath && !opts.selfTest && !runSnapshot(false)) process.exit(1);

const ia = readIa();

if (opts.selfTest) {
  const cases = [
    ['塞爆热点页', (d) => { d.densityBaseline.values['pages/library/index'].clickables390 += 20; }],
    ['把某页基线改大', (d) => { d.densityBaseline.values['pages/trade/index'].chars390 = 260; }],
    ['新页例外无理由', (d) => { d.budget.exceptions.find((x) => x.route === 'pages/allFeatures/index').why = ''; }]
  ];
  let bad = 0;
  for (const [name, mutate] of cases) {
    const d = clone(ia);
    mutate(d);
    const { failures } = evaluate(d);
    if (!failures.length) bad++;
    console.log(`${failures.length ? 'PASS' : 'FAIL'} ${name} ⇒ ${failures[0] || '没变红'}`);
  }
  // 快照判别力：把任意块高度 +1 ⇒ 必须判为漂移（证明 golden 不是摆设）
  if (capturePath) {
    const snap = buildSnapshot(readCapture());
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

const result = evaluate(ia);
printReport(ia, result);
if (result.failures.length) {
  console.error('\nFAIL:');
  for (const f of result.failures) console.error(' - ' + f);
  process.exit(1);
}
console.log('\nPASS: G-density 全部通过');
