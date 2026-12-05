#!/usr/bin/env node
/**
 * verify-page-density.mjs —— 首屏密度门禁（G-density）
 * 口径：固定底栏 5 个可点不计入内容可点（tabBarDelta.current 的 Tab 页统一扣 5）；内容选择器按 contentSelectors390 单列扣除
 * （依据「点击后是否改变路由」）。规则：无例外页 ≤200 字/≤12 可点；存量超标页须登记 notFixedByNewPages；例外只能收紧。
 * 用法：node .tools/verify-page-density.mjs [ia-target.json] | --self-test
 *   未给路径时默认读「仓库根/report/ia-target.json」（由脚本自身位置推导，不依赖 cwd）；
 *   也可用环境变量 IA_TARGET_FILE / PAGE_DENSITY_IA 覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_IA = path.join(HERE, '..', 'report', 'ia-target.json');
const TAB_BAR = 5;
const clone = (o) => JSON.parse(JSON.stringify(o));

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

const args = process.argv.slice(2);
const cliPath = args.find((a) => !a.startsWith('--'));
const envPath = process.env.IA_TARGET_FILE || process.env.PAGE_DENSITY_IA || '';
const iaPath = path.resolve(cliPath || envPath || DEFAULT_IA);
// 缺文件给出可读的定位与覆盖方式（而不是 readFileSync 的堆栈）。
// 放在 --self-test 之前：自检也要读同一份基线，不能让自检先崩在堆栈里。
if (!fs.existsSync(iaPath)) {
  console.error('✗ 找不到密度基线 ia-target.json');
  console.error(`  使用路径: ${iaPath}`);
  if (!cliPath && !envPath) console.error(`  默认路径: ${DEFAULT_IA}（由脚本位置推导的仓库根 report/）`);
  console.error('  用法: node .tools/verify-page-density.mjs [ia-target.json]');
  console.error('        或设环境变量 IA_TARGET_FILE=<ia-target.json 的路径>');
  process.exit(2);
}
const ia = JSON.parse(fs.readFileSync(iaPath, 'utf8'));
if (args.includes('--self-test')) {
  const base = ia;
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
