#!/usr/bin/env node
/**
 * verify-ledger-pages.mjs —— 记账域「页面接线」回归（接线级断言）。
 *
 * 守的是两条**约定**，它们一旦破掉，行为级门禁（verify-ledger-invariants）根本看不见：
 *   ① 页面**不许绕过统一读侧**直读 storage 取记账数据 ——
 *      直读会拿到墓碑（删除标记 {id, deletedAt}）与未校验的脏数据；
 *      眼下只是「恰好没算错」，口径一变就会算错（report 页曾如此）。
 *   ② 页面**不许给内置分类渲染删除入口** —— 内置分类不可删除（data/ledger.ts），
 *      渲染出来就是给用户一个点了必然失败的按钮。
 *
 * 为什么是静态断言：这两条是「调用方式」的约定，页面层真跑要拖 React 运行时，
 * 代价远大于收益；判别力由 .tools/mutations-ledger-pages.mjs 的变异用例保证。
 *
 * 运行：node .tools/verify-ledger-pages.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEDGER_SRC ? path.resolve(process.env.LEDGER_SRC) : path.join(REPO, 'src');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const reportPage = readSrc('pages/report/index.tsx');
const ledgerPage = readSrc('pages/ledger/index.tsx');
const apiFile = readSrc('services/api.ts');

const cases = [];
/** ⚠️ 只认 `=== true`：失败分支返回的是原因字符串，非空字符串 truthy 会被判成 PASS。 */
function t(name, fn) {
  try {
    const ok = fn();
    cases.push({ name, ok: ok === true, detail: ok === true ? '' : String(ok) });
  } catch (e) {
    cases.push({ name, ok: false, detail: `threw: ${e && e.message ? e.message : e}` });
  }
}

t('报告页不再直读 storage 取记账（改走统一读侧）', () => {
  const direct = /getStorageSync\(\s*['"]ledgerEntries['"]/.test(reportPage);
  return direct === false || '报告页仍在直读 storage';
});
t('报告页改用 apiLedgerEntries', () => reportPage.includes('apiLedgerEntries') || '没看到 apiLedgerEntries');
t('api 门面导出 apiLedgerIsBuiltinCategory', () => {
  return /export function apiLedgerIsBuiltinCategory/.test(apiFile) || '门面没导出这个函数';
});
t('api 门面的内置判定转发到数据层（不是自己写死）', () => {
  const m = apiFile.match(/export function apiLedgerIsBuiltinCategory\(id: string\): boolean \{([^}]*)\}/);
  if (!m) return '找不到 apiLedgerIsBuiltinCategory 的实现';
  return /ledgerIsBuiltinCategory\(id\)/.test(m[1]) || `实现里没调用数据层: ${m[1].trim()}`;
});
t('记账页在渲染处用 apiLedgerIsBuiltinCategory 决定是否渲染删除入口', () => {
  // ⚠️ 只查「页面里出现过这个函数名」不够：那可能只是 import 还在（变异把调用换掉也照样通过）。
  // 判据必须落在**渲染处**：内置分类 → 不渲染删除入口。
  const guarded = /apiLedgerIsBuiltinCategory\(\s*c\.id\s*\)\s*\?/.test(ledgerPage);
  return guarded === true || '删除入口的渲染处没有用 apiLedgerIsBuiltinCategory 判断';
});

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  —— ${c.detail}`}`);
console.log(`\n${cases.length - failed.length}/${cases.length} 通过`);
process.exit(failed.length > 0 ? 1 : 0);
