#!/usr/bin/env node
/**
 * verify-page-density.mjs —— 首屏密度门禁（G-density）
 * 口径：固定底栏 5 个可点不计入内容可点（tabBarDelta.current 的 Tab 页统一扣 5）；内容选择器按 contentSelectors390 单列扣除
 * （依据「点击后是否改变路由」）。规则：无例外页 ≤200 字/≤12 可点；存量超标页须登记 notFixedByNewPages；例外只能收紧。
 * 底栏名单硬约束：tabBarDelta.current 必须与 src/app.config.ts 的 tabBar.list 逐项一致（漏记 ⇒ 少扣 5 点假绿；多记 ⇒ 多扣 5 点假红），
 * 跑仓库真源时不一致直接判失败。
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
 * 采集文件格式（2026-12-06 起强制）：`{ "_meta": { source, capturedAt, build, realPages }, "pages": [...] }`。
 *   _meta 缺失、source 写成「由快照反推」这类派生口径、无构建指纹（build.head + inputsHash/srcHash）、
 *   realPages 为空、或页级 source 不是 real-capture / fixture/demo，一律 exit 2（机器判，不靠注释）。
 *
 * 口径（2026-12-06 合并定稿，两个数分开存、分开报）：
 *   · **判定基线**：`docs/ia-target.json` 的 26 页目标（budget.pageCount === pages.length），
 *     只对有可见首屏的页面判预算；
 *   · **覆盖基线**：`docs/ia-coverage.json` 的全部实际路由（= src/app.config.ts 注册数），
 *     用于断言「路由 / 采集 / 页面集合」不漂移，不参与预算判定。
 *   两者刻意分文件：把全部路由塞回 ia-target 会让重定向壳被迫记假基线或永久例外。
 *
 * 约定：默认路径由脚本自身位置推导，不依赖 cwd；环境变量 IA_TARGET_FILE / PAGE_DENSITY_IA 可覆盖。
 *      出现 --capture 但取不到有效路径、或路径不存在/不是数组，一律 exit 2（不静默跳过）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_IA = path.join(HERE, '..', 'docs', 'ia-target.json');
const DEFAULT_COVERAGE = path.join(HERE, '..', 'docs', 'ia-coverage.json');
const DEFAULT_SNAPSHOT = path.join(HERE, 'fixtures', 'density-snapshot-390x844.json');
const DEFAULT_CAPTURE = path.join(HERE, 'fixtures', 'density-capture-390x844.json');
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

/**
 * 判定页数下限（2026-12-06）：真实采集参与判定的页数不得低于此值。
 * 动机：一旦「夹具页不参与判定」落地，就存在一种新的作恶路径 ——
 *   把**真实采集页**在采集件里标成 fixture/demo，它就不判了 ⇒ 红了也不报。
 *   ⇒ 参与判定的真实页数必须守住下限；重采后可以上调，不得下调。
 */
const JUDGED_PAGES_FLOOR = 4;

/** 采集件页名 → 路由（pages/<name>/index） */
function routeOfPage(page) {
  return `pages/${page}/index`;
}

/** 采集件 → 路由级来源表（real-capture / fixture-demo） */
function buildSourceMap(capturePages) {
  const map = new Map();
  for (const p of capturePages || []) {
    if (!p || typeof p.page !== 'string') continue;
    map.set(routeOfPage(p.page), p.source || 'unknown');
  }
  return map;
}

/** 判定页数下限检查（独立成函数 ⇒ 可被自测真值表钉住） */
export function checkJudgedFloor(judgedCount, floor = JUDGED_PAGES_FLOOR) {
  const failures = [];
  if (judgedCount < floor) {
    failures.push(
      `真实采集参与判定的页数 ${judgedCount} < 下限 ${floor}（有人把真实采集页标成夹具来躲红？）`
    );
  }
  return failures;
}

function evaluate(ia, sourceMap) {
  const budget = ia.budget || {};
  const values = (ia.densityBaseline && ia.densityBaseline.values) || {};
  const exceptions = new Map((budget.exceptions || []).map((e) => [e.route, e]));
  const knownOver = new Map((ia.notFixedByNewPages || []).map((e) => [e.route, e]));
  const tabs = new Set((ia.tabBarDelta && ia.tabBarDelta.current) || []);
  const failures = [];
  const rows = [];
  const newNoData = [];
  const fixturePages = [];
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
    // ★ 2026-12-06：夹具/演示基线**不参与判定**。
    //   旧口径把夹具反推值和真实采集值混在同一个判定里（31 页里只有 4 页是真实采集），
    //   看上去像实测，实际比的是自己编的数字。⇒ 夹具基线页从判定集里剔除，
    //   列入 fixturePages 清单并在输出里点名（重采后自动回到判定集）。
    if (sourceMap) {
      const src = sourceMap.get(route);
      if (!src) {
        failures.push(`${route}: 判定目标有密度基线，但采集件里没有这一页 ⇒ 基线来源未知`);
        continue;
      }
      if (src !== 'real-capture') {
        fixturePages.push({ route, source: src });
        continue;
      }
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
  // fixturePages === null 表示「本次没按采集来源剔除」（自定义 ia-target 的合成夹具，
  // 它的路由本来就不在仓库采集件里）⇒ 报告行要如实区分，不能说成「都参与判定」。
  return { rows, failures, newNoData, fixturePages: sourceMap ? fixturePages : null };
}

function printReport(ia, result) {
  const b = ia.budget || {};
  const knownOver = new Map((ia.notFixedByNewPages || []).map((e) => [e.route, e]));
  console.log(`口径：首屏 ≤${b.firstScreenChars} 字 / ≤${b.firstScreenClickables} 可点；底栏 ${TAB_BAR} 不计；内容选择器单列`);
  console.log('route'.padEnd(36), '字', '原可点', '有效', '判定');
  console.log('-'.repeat(76));
  for (const r of result.rows) {
    console.log(r.route.padEnd(36), String(r.chars).padStart(4), String(r.raw).padStart(6), String(r.clk).padStart(5), r.verdict);
  }
  if (result.newNoData.length) console.log('\n未上线新页（无基线，暂不判定）：' + result.newNoData.join(', '));
  // 「页数」= 目标页总数（ia.pages.length），不是有基线可判的行数 —— 防止桩文件把覆盖数说小。
  // 判定基线（26 页目标）与覆盖基线（31 路由）分开报：这里只报判定侧。
  const fx = result.fixturePages;
  const inert = (fx || []).filter((f) => knownOver.has(f.route)).length;
  const scopeText =
    fx === null
      ? `判定 ${result.rows.length} 页（自定义 ia-target，未按采集来源剔除）`
      : `真实采集参与判定 ${result.rows.length}，夹具基线不参与判定 ${fx.length}`;
  console.log(`\n判定基线 ${b.pageCount ?? '?'} 页（pages=${(ia.pages || []).length}，${scopeText}，新页无基线 ${result.newNoData.length}）；存量登记 ${result.rows.filter((r) => r.verdict === '存量登记').length}${inert ? `（另有 ${inert} 条存量登记对应夹具页，登记暂不生效，待重采）` : ''}；失败 ${result.failures.length}`);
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
    if (!v || v.startsWith('--')) parseErrors.push(`${a} 缺少取值（需要一个路径参数）`);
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
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(capturePath, 'utf8'));
  } catch (e) {
    console.error(`✗ 采集 JSON 解析失败: ${capturePath}\n  ${e.message}`);
    process.exit(2);
  }
  const errs = validateCaptureSource(raw, capturePath);
  if (errs.length) {
    console.error(`✗ 采集文件来源校验失败: ${capturePath}`);
    for (const e of errs) console.error('  - ' + e);
    process.exit(2);
  }
  return raw.pages;
}

/**
 * 采集来源校验（机器判，不靠注释）：
 * 2026-12-06 事故：仓库里的 density-capture / density-snapshot 曾按金标准快照反推重建，
 * 再拿它去比对快照 ⇒ 自己证明自己，首屏真变了也验不出来。
 * 因此采集文件必须是 {_meta, pages}，且 _meta 写清「来源 + 采集时间 + 构建指纹 + 真实页」；
 * 缺失、或来源写成「由快照反推」这类派生口径，一律 exit 2。
 */
const PROVENANCE_BAD = /(反推|由快照|快照反推|reverse|derived|snapshot[-_ ]?only|自证)/i;
const FIXTURE_SOURCE = /(fixture|demo|夹具)/i;
function validateCaptureSource(raw, file) {
  const errs = [];
  const where = file ? `（${file}）` : '';
  if (Array.isArray(raw)) {
    errs.push(`采集文件顶层是裸数组，缺少 _meta${where}：须写明 source / capturedAt / build / realPages`);
    return errs;
  }
  if (!raw || typeof raw !== 'object') {
    errs.push(`采集文件顶层必须是对象${where}`);
    return errs;
  }
  const meta = raw._meta;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    errs.push('缺少 _meta 对象：须写明 source / capturedAt / build / realPages');
  } else {
    if (typeof meta.source !== 'string' || !meta.source.trim()) {
      errs.push('_meta.source 缺失');
    } else if (PROVENANCE_BAD.test(meta.source)) {
      errs.push(`_meta.source 声明为反推/派生（“${meta.source}”）⇒ 不能作为真实采集`);
    } else if (FIXTURE_SOURCE.test(meta.source)) {
      errs.push(`_meta.source 是夹具/演示（“${meta.source}”），与真实采集声明矛盾`);
    }
    if (!Array.isArray(meta.realPages) || meta.realPages.length === 0) {
      errs.push('_meta.realPages 必须是非空数组（标明哪些页是真实采集）');
    }
    if (!Number.isFinite(Date.parse(meta.capturedAt))) {
      errs.push('_meta.capturedAt 不是合法时间');
    }
    if (!meta.build || typeof meta.build !== 'object' || Array.isArray(meta.build)) {
      errs.push('_meta.build 缺失：须含 head 与 inputsHash/srcHash 构建指纹');
    } else {
      if (typeof meta.build.head !== 'string' || !/^[0-9a-f]{7,40}$/i.test(meta.build.head)) {
        errs.push('_meta.build.head 非法：须为 7–40 位十六进制 commit');
      }
      const hashOk = (v) => typeof v === 'string' && /^[0-9a-f]{16,128}$/i.test(v);
      if (!hashOk(meta.build.inputsHash) && !hashOk(meta.build.srcHash)) {
        errs.push('_meta.build 缺 inputsHash/srcHash 构建指纹');
      }
    }
  }
  const pages = raw.pages;
  if (!Array.isArray(pages) || pages.length === 0) {
    errs.push('采集文件 pages 必须是非空数组');
  }
  const list = Array.isArray(pages) ? pages : [];
  const realSet = new Set(meta && Array.isArray(meta.realPages) ? meta.realPages : []);
  for (const p of list) {
    if (!p || typeof p !== 'object') { errs.push('pages 含非法条目'); continue; }
    if (typeof p.source !== 'string' || !p.source.trim()) {
      errs.push(`页 ${p.page ?? '?'} 缺 source（real-capture / fixture/demo）`);
      continue;
    }
    if (p.source === 'fixture/demo') {
      if (!/尚未真实采集/.test(String(p.note || ''))) errs.push(`页 ${p.page} 标 fixture/demo 但未写「尚未真实采集」`);
      if (realSet.has(p.page)) errs.push(`页 ${p.page} 同时在 _meta.realPages 与 fixture/demo 中`);
    } else if (p.source === 'real-capture') {
      if (!realSet.has(p.page)) errs.push(`页 ${p.page} 标 real-capture 但不在 _meta.realPages`);
    } else {
      errs.push(`页 ${p.page} source 非法：${p.source}（只允许 real-capture / fixture/demo）`);
    }
  }
  for (const r of realSet) {
    if (!list.some((p) => p && p.page === r)) errs.push(`_meta.realPages 含不存在的页 ${r}`);
  }
  return errs;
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

/**
 * 覆盖基线（独立文件 `docs/ia-coverage.json`）：= src/app.config.ts 实际路由数。
 *
 * 为什么不并进 ia-target：判定基线只有 26 个「有可见首屏」的目标页；把全部路由塞进同一份
 * pages[] 会逼着 5 个重定向壳 + learnPlacement 记假基线或永久例外。两个口径必须分开存。
 * 这里只做结构断言：路由数与 app.config.ts 一致、每条都有 route；非目标路由必须显式登记 kind/why。
 */
function readCoverage() {
  if (!fs.existsSync(DEFAULT_COVERAGE)) {
    console.error(`✗ 找不到覆盖基线 ia-coverage.json: ${DEFAULT_COVERAGE}`);
    process.exit(2);
  }
  let cov;
  try {
    cov = JSON.parse(fs.readFileSync(DEFAULT_COVERAGE, 'utf8'));
  } catch (e) {
    console.error(`✗ ia-coverage.json 解析失败: ${DEFAULT_COVERAGE}\n  ${e.message}`);
    process.exit(2);
  }
  const routes = Array.isArray(cov.routes) ? cov.routes : [];
  const errs = [];
  if (!Number.isInteger(cov.routeCount)) errs.push('routeCount 必须是整数');
  else if (cov.routeCount !== routes.length) errs.push(`routeCount=${cov.routeCount} ≠ routes.length=${routes.length}`);
  if (!routes.length) errs.push('routes 不能为空');
  if (new Set(routes).size !== routes.length) errs.push('routes 有重复');
  for (const r of routes) if (typeof r !== 'string' || !r.trim()) errs.push('routes 含空 route');
  for (const x of cov.nonTarget || []) {
    if (!x || typeof x.route !== 'string' || !x.route) errs.push('nonTarget 缺少 route');
    else if (!['shell', 'notInFlowMap'].includes(x.kind)) errs.push(`nonTarget ${x.route}: kind 必须是 shell / notInFlowMap`);
    if (!x || typeof x.why !== 'string' || x.why.trim().length < 10) errs.push(`nonTarget ${x?.route || '?'}: why 太短`);
  }
  if (errs.length) {
    console.error(`✗ ia-coverage.json 内容不合法: ${DEFAULT_COVERAGE}`);
    for (const e of errs) console.error('  - ' + e);
    process.exit(2);
  }
  return cov;
}

/** 覆盖断言：目标 26 ⊆ 覆盖 31；覆盖里多出的路由必须登记为壳/不在 flowMap；采集页集必须等于覆盖集。 */
function checkCoverage(ia, cov, capture) {
  const failures = [];
  const targets = new Set((ia.pages || []).map((p) => p.route));
  const routes = new Set(cov.routes);
  const registered = new Map((cov.nonTarget || []).map((x) => [x.route, x]));
  // 判定目标可以包含「尚未注册路由」的规划页（如 allFeatures），此时只报告、不判失败；
  // 反向必须严格：覆盖基线里的每个路由要么是判定目标，要么在 nonTarget 里显式登记。
  const uncoveredTarget = [...targets].filter((r) => !routes.has(r));
  // ★ 2026-12-06：区分「规划页」与「已上线页」。
  //   旧判据对所有未注册路由的判定目标一律只报告 ⇒ 一个**已上线**的页面若没进覆盖基线，
  //   也会被静默放过（覆盖检查是它唯一的归属检查）。⇒ 已上线（status !== 'new'）的
  //   判定目标没有注册路由 = 真缺口 ⇒ 判红；规划页（status === 'new'）继续只报告。
  const uncoveredLive = uncoveredTarget.filter((r) => {
    const p = (ia.pages || []).find((x) => x.route === r);
    return !p || p.status !== 'new';
  });
  const extra = [...routes].filter((r) => !targets.has(r));
  for (const r of extra) if (!registered.has(r)) failures.push(`覆盖路由未登记为非目标: ${r}`);
  for (const [r] of registered) if (!routes.has(r)) failures.push(`nonTarget 登记了不存在的路由: ${r}`);
  for (const r of uncoveredLive) failures.push(`已上线的判定目标未注册路由（覆盖基线缺）: ${r}`);
  if (capture) {
    const capPages = new Set(capture.map((p) => p.page));
    const miss = [...routes].filter((r) => !capPages.has(r.replace(/^pages\//, '').replace(/\/index$/, '')));
    const extraCap = [...capPages].filter((p) => !routes.has(`pages/${p}/index`));
    if (miss.length) failures.push(`采集缺页（覆盖路由）: ${miss.join(', ')}`);
    if (extraCap.length) failures.push(`采集多出未登记页: ${extraCap.join(', ')}`);
  }
  return { failures, targetCount: targets.size, routeCount: routes.size, nonTarget: extra.length, targetNotRouted: uncoveredTarget };
}

/**
 * 页间重复检测（2026-12-06）：两页的采集度量**逐字段完全相同** ⇒ 至少有一页采错了。
 *
 * 真实事故：已入库采集件里 `login` 与 `briefing` 的 metrics 完全一样 ——
 *   采集登录页时注入了登录态，`/pages/login` 被重定向到晨报 ⇒ 量到的是晨报
 *   ⇒ 登录页的基线是脏的，而没有任何门禁报得出来（"两页数字完全相同就该怀疑"）。
 *
 * 口径（分两类，不能混）：
 *   · real-capture 页之间重复 ⇒ **判红**：真实采集不该出现这种情况；
 *   · fixture/demo 页之间重复 ⇒ **只报告**：它们本来就没真实采集，
 *     但必须在输出里点名 —— 否则「27 页是夹具」会被读成「27 页是实测」。
 */
function checkPageDuplicates(raw) {
  const pages = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.pages) ? raw.pages : []);
  const bySig = new Map();
  for (const p of pages) {
    if (!p || !p.metrics) continue;
    const sig = JSON.stringify(p.metrics);
    if (!bySig.has(sig)) bySig.set(sig, []);
    bySig.get(sig).push({ page: p.page, source: p.source || 'unknown' });
  }
  const realDup = [];
  const fixtureDup = [];
  for (const group of bySig.values()) {
    if (group.length < 2) continue;
    const line = group.map((g) => g.page).join(' ≡ ');
    if (group.every((g) => g.source === 'real-capture')) realDup.push(line);
    else fixtureDup.push(line);
  }
  return { realDup, fixtureDup };
}

/**
 * 底栏名单口径：`tabBarDelta.current` 是门禁扣减 5 的唯一依据，必须与 `src/app.config.ts`
 * 的 `tabBar.list` 逐项一致（含顺序）。历史事故（2026-12-06）：current 仍记 inbox、漏记 learn，
 * 于是 inbox 每屏被多扣 5 点（7 → 2，白送 5 点余量），learn 反而没扣。
 * 这里只解析配置，不猜测页面设计：页面到底该不该有底栏，以 app.config.ts 为准。
 */
function readAppConfigTabBar() {
  const appPath = path.join(HERE, '..', 'src', 'app.config.ts');
  if (!fs.existsSync(appPath)) return { error: `找不到 ${appPath}` };
  const src = fs.readFileSync(appPath, 'utf8');
  const tabAt = src.indexOf('tabBar:');
  if (tabAt < 0) return { error: 'src/app.config.ts 找不到 tabBar 配置' };
  const listAt = src.indexOf('list:', tabAt);
  if (listAt < 0) return { error: 'src/app.config.ts 的 tabBar 缺 list' };
  const open = src.indexOf('[', listAt);
  if (open < 0) return { error: 'tabBar.list 不是数组' };
  let depth = 0;
  let close = -1;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (depth === 0) { close = i; break; }
    }
  }
  if (close < 0) return { error: 'tabBar.list 数组未闭合' };
  const list = [...src.slice(open + 1, close).matchAll(/pagePath:\s*'([^']+)'/g)].map((m) => m[1]);
  if (!list.length) return { error: 'tabBar.list 解析出 0 个 pagePath' };
  return { list };
}

function checkTabBar(ia) {
  const actual = readAppConfigTabBar();
  if (actual.error) {
    return { failures: [`底栏名单无法与 src/app.config.ts 比对: ${actual.error}`], actual: [], declared: [] };
  }
  const declared = Array.isArray(ia?.tabBarDelta?.current) ? ia.tabBarDelta.current : [];
  const failures = [];
  const miss = actual.list.filter((r) => !declared.includes(r));
  const extra = declared.filter((r) => !actual.list.includes(r));
  if (miss.length) {
    failures.push(`tabBarDelta.current 漏记底栏页: ${miss.join(', ')}（实际带底栏，门禁会少扣 ${TAB_BAR} 点）`);
  }
  if (extra.length) {
    failures.push(`tabBarDelta.current 多记底栏页: ${extra.join(', ')}（实际不带底栏，门禁会多扣 ${TAB_BAR} 点）`);
  }
  if (!miss.length && !extra.length && JSON.stringify(declared) !== JSON.stringify(actual.list)) {
    failures.push(`tabBarDelta.current 顺序与 src/app.config.ts 不一致: 声明 ${JSON.stringify(declared)}，实际 ${JSON.stringify(actual.list)}`);
  }
  if (new Set(declared).size !== declared.length) failures.push('tabBarDelta.current 有重复页');
  return { failures, actual: actual.list, declared };
}

if (opts.updateSnapshot) {
  process.exit(runSnapshot(true) ? 0 : 2);
}
if (capturePath && !opts.selfTest && !runSnapshot(false)) process.exit(1);

const ia = readIa();

// 无 --capture 时也要机器校验仓库采集夹具的来源，而不是只让「快照自洽」自证。
if (!capturePath) {
  if (!fs.existsSync(DEFAULT_CAPTURE)) {
    console.error(`✗ 缺仓库采集夹具: ${DEFAULT_CAPTURE}`);
    process.exit(2);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(DEFAULT_CAPTURE, 'utf8'));
  } catch (e) {
    console.error(`✗ 采集 JSON 解析失败: ${DEFAULT_CAPTURE}\n  ${e.message}`);
    process.exit(2);
  }
  const errs = validateCaptureSource(raw, DEFAULT_CAPTURE);
  if (errs.length) {
    console.error(`✗ 采集文件来源校验失败: ${DEFAULT_CAPTURE}`);
    for (const e of errs) console.error('  - ' + e);
    process.exit(2);
  }
}

// 判定范围用的采集来源表（--capture 优先，否则用仓库自带采集夹具）。
// 夹具/演示基线页从判定集里剔除（见 evaluate 的 sourceMap 参数）。
const scopePages = capturePath
  ? readCapture()
  : (fs.existsSync(DEFAULT_CAPTURE)
      ? JSON.parse(fs.readFileSync(DEFAULT_CAPTURE, 'utf8')).pages
      : null);
const sourceMap = buildSourceMap(scopePages);

if (opts.selfTest) {
  const cases = [
    ['塞爆热点页', (d) => { d.densityBaseline.values['pages/library/index'].clickables390 += 20; }],
    ['把某页基线改大', (d) => { d.densityBaseline.values['pages/trade/index'].chars390 = 260; }],
    ['新页例外无理由', (d) => { d.budget.exceptions.find((x) => x.route === 'pages/allFeatures/index').why = ''; }]
  ];
  // 账本在真实 IA 里登记了 15 点棘轮；最小夹具（自测样本）没有该页，不能硬编码进去。
  if (ia.densityBaseline.values['pages/ledger/index']) {
    cases.push(['账本首屏可点超上限', (d) => { d.densityBaseline.values['pages/ledger/index'].clickables390 = 16; }]);
  }
  let bad = 0;
  let extraSelfTest = 0;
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
  // 页间重复检测的判别力：把两个 real-capture 页的度量改成完全一样 ⇒ 必须判红
  if (capturePath) {
    const pages = readCapture();
    const real = pages.filter((p) => p.source === 'real-capture');
    if (real.length >= 2) {
      const mutated = clone(pages);
      const b = mutated.find((p) => p.page === real[1].page);
      b.metrics = JSON.parse(JSON.stringify(real[0].metrics));
      const r = checkPageDuplicates(mutated);
      if (!r.realDup.length) bad++;
      console.log(`${r.realDup.length ? 'PASS' : 'FAIL'} 页间重复检测（两个 real-capture 页度量相同）⇒ ${r.realDup.length ? '变红' : '没变红'}`);
    }
  }
  // 覆盖检查的判别力：把一个**已上线**判定目标的路由从覆盖集里去掉 ⇒ 必须判红
  if (!opts.ia) {
    const cov = readCoverage();
    const live = (ia.pages || []).find((p) => p.status !== 'new' && (cov.routes || []).includes(p.route));
    if (live) {
      const cov2 = { ...cov, routes: cov.routes.filter((r) => r !== live.route) };
      const r = checkCoverage(ia, cov2, null);
      if (!r.failures.length) bad++;
      console.log(`${r.failures.length ? 'PASS' : 'FAIL'} 覆盖检查（已上线判定目标缺路由）⇒ ${r.failures.length ? '变红' : '没变红'}`);
    }
  }
  // ★ 2026-12-06：夹具基线不参与判定的判别力。
  //   合成场景：2 个判定目标，1 个标 real-capture、1 个标 fixture/demo
  //   ⇒ 真实采集那页进判定集，夹具那页必须**不进**判定集、且不判红。
  {
    const fakeIa = {
      budget: { firstScreenChars: 200, firstScreenClickables: 12, pageCount: 2, exceptions: [] },
      pages: [
        { route: 'pages/fakeA/index', status: 'existing' },
        { route: 'pages/fakeB/index', status: 'existing' }
      ],
      densityBaseline: {
        values: {
          'pages/fakeA/index': { chars390: 100, clickables390: 5 },
          'pages/fakeB/index': { chars390: 100, clickables390: 5 }
        }
      },
      notFixedByNewPages: [],
      mergeAllowance: { items: [] }
    };
    const sm = new Map([
      ['pages/fakeA/index', 'real-capture'],
      ['pages/fakeB/index', 'fixture/demo']
    ]);
    const r = evaluate(fakeIa, sm);
    const judged = r.rows.map((x) => x.route);
    const ok1 =
      judged.length === 1 &&
      judged[0] === 'pages/fakeA/index' &&
      r.fixturePages.length === 1 &&
      r.fixturePages[0].route === 'pages/fakeB/index' &&
      r.failures.length === 0;
    if (!ok1) bad++;
    console.log(`${ok1 ? 'PASS' : 'FAIL'} 夹具基线页不参与判定（真实采集页进判定集，夹具页进清单） ⇒ judged=${JSON.stringify(judged)} fixture=${JSON.stringify(r.fixturePages)}`);
    // 夹具页被标回 real-capture ⇒ 立刻回到判定集（重采后自动恢复判定）
    const sm2 = new Map(sm);
    sm2.set('pages/fakeB/index', 'real-capture');
    const r2 = evaluate(fakeIa, sm2);
    const ok2 = r2.rows.length === 2 && r2.fixturePages.length === 0;
    if (!ok2) bad++;
    console.log(`${ok2 ? 'PASS' : 'FAIL'} 夹具页重采后自动回到判定集 ⇒ rows=${r2.rows.length} fixture=${r2.fixturePages.length}`);
    extraSelfTest += 2;
  }
  // ★ 判定页数下限的判别力：低于下限必须判红，达到下限不判红。
  {
    const low = checkJudgedFloor(3, 4);
    const ok3 = low.length === 1 && low[0].includes('3') && low[0].includes('4');
    if (!ok3) bad++;
    console.log(`${ok3 ? 'PASS' : 'FAIL'} 判定页数低于下限 ⇒ 判红 ⇒ ${JSON.stringify(low)}`);
    const ok4 = checkJudgedFloor(4, 4).length === 0;
    if (!ok4) bad++;
    console.log(`${ok4 ? 'PASS' : 'FAIL'} 判定页数达到下限 ⇒ 不判红`);
    extraSelfTest += 2;
  }
  process.exit(bad ? 1 : 0);
}

// 按采集来源剔除夹具基线**只对仓库真源生效**：自定义 ia-target（自测/变异用的合成夹具）
// 的路由本来就不在仓库采集件里，按来源剔除会把它们判成「来源未知」。
const result = evaluate(ia, opts.ia ? null : sourceMap);
printReport(ia, result);
// 覆盖口径独立读、独立报：不塞进 ia-target 的任何字段。
// 只在跑仓库真源时校验；显式传自定义 ia-target（自测/变异夹具）时跳过 —— 夹具路由本就不在实际路由里。
const coverageResult = opts.ia
  ? { failures: [], targetCount: (ia.pages || []).length, routeCount: 0, nonTarget: 0, targetNotRouted: [], skipped: true }
  : checkCoverage(ia, readCoverage(), capturePath ? readCapture() : null);
console.log(coverageResult.skipped
  ? '覆盖基线 跳过（自定义 ia-target）'
  : `覆盖基线 ${coverageResult.routeCount} 路由（判定集 ${coverageResult.targetCount}，非目标登记 ${coverageResult.nonTarget}${coverageResult.targetNotRouted.length ? `，未注册的判定目标 ${coverageResult.targetNotRouted.join(',')}` : ''}）`);
for (const f of coverageResult.failures) console.error(' - ' + f);

// 底栏名单：只对仓库真源做断言；自测/变异用的最小夹具不是真实 tabBar，跳过。
const tabBarResult = opts.ia
  ? { failures: [], actual: [], declared: [], skipped: true }
  : checkTabBar(ia);
console.log(tabBarResult.skipped
  ? '底栏口径 跳过（自定义 ia-target）'
  : `底栏口径 ${tabBarResult.actual.length} 项：${tabBarResult.failures.length ? '与 src/app.config.ts 不一致' : '与 src/app.config.ts 逐项一致'}`);
for (const f of tabBarResult.failures) console.error(' - ' + f);

// 判定页数下限：真实采集参与判定的页数不得低于下限（防止把真页标成夹具来躲红）。
// 只对仓库真源断言；自定义 ia-target（自测/变异夹具）跳过 —— 夹具路由本就不在 31 路由里。
const floorFailures = opts.ia ? [] : checkJudgedFloor(result.rows.length, JUDGED_PAGES_FLOOR);
console.log(opts.ia
  ? '判定下限 跳过（自定义 ia-target）'
  : `判定下限：真实采集参与判定 ${result.rows.length} 页，下限 ${JUDGED_PAGES_FLOOR} 页${floorFailures.length ? ' ⇒ 不足' : ''}`);
for (const f of floorFailures) console.error(' - ' + f);

const failures = [...result.failures, ...coverageResult.failures, ...tabBarResult.failures, ...floorFailures];

// ── 页间重复 + 证据范围（2026-12-06）────────────────────────────────────
// 真实采集页之间度量完全相同 ⇒ 至少有一页采错了（典型：登录态注入后 /pages/login
// 被重定向到晨报，量到的是晨报）⇒ 判红。夹具页之间的重复**只报告但要点名** ——
// 「27 页是夹具」这件事必须出现在输出里，否则会被读成「27 页是实测」。
const dupPages = capturePath
  ? readCapture()
  : (fs.existsSync(DEFAULT_CAPTURE) ? JSON.parse(fs.readFileSync(DEFAULT_CAPTURE, 'utf8')).pages : null);
const dupResult = dupPages ? checkPageDuplicates(dupPages) : { realDup: [], fixtureDup: [] };
if (dupResult.realDup.length) {
  for (const d of dupResult.realDup) failures.push(`真实采集页度量完全相同（至少有一页采错了）: ${d}`);
  console.error(`✗ 真实采集页之间度量完全相同: ${dupResult.realDup.join(' / ')}`);
} else {
  console.log(
    `  页间重复：真实采集页之间无重复${dupResult.fixtureDup.length
      ? `；夹具/演示页存在重复组（不参与判定，但该页基线不可信，需重采）: ${dupResult.fixtureDup.join(' / ')}`
      : ''}`
  );
}

if (failures.length) {
  console.error('\nFAIL:');
  for (const f of failures) console.error(' - ' + f);
  process.exit(1);
}
console.log('\nPASS: G-density 全部通过');
