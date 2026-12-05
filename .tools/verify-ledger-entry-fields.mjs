#!/usr/bin/env node
/**
 * verify-ledger-entry-fields.mjs —— 记账「日期 + 备注」读写闭环回归。
 * P0 复现：新增/编辑只提交金额与分类时，指定日期退回今天、备注丢失。
 * 直接跑生产代码（载荷函数 + data/ledger），断言新增/编辑能原样读回、列表按日期倒序、
 * 备注按仓库既有约定截到 100 字。
 * 退出码: 0 = 全通过；1 = 有用例失败；2 = harness 自身出错
 */
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const ENTRY = path.join(ROOT, '.tools', 'verify-ledger-entry-fields-entry.ts');

let built;
try {
  built = await esbuild.build({
    entryPoints: [ENTRY],
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    write: false,
    minify: false,
    logLevel: 'silent',
    nodePaths: [path.join(ROOT, 'node_modules')],
    alias: {
      '@tarojs/taro': path.join(ROOT, '.tools', 'ledger-taro-stub.ts'),
      dayjs: path.join(ROOT, 'node_modules', 'dayjs', 'dayjs.min.js'),
      '@/data/ledger': path.join(ROOT, 'src', 'data', 'ledger.ts'),
      '@/utils/ledgerEntryForm': path.join(ROOT, 'src', 'utils', 'ledgerEntryForm.ts')
    }
  });
} catch (e) {
  console.error('[FAIL] esbuild 失败：', e && e.message ? e.message : e);
  process.exit(2);
}

const logs = [];
const sandbox = {
  console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')) },
  process: { env: {} },
  Date,
  Math,
  JSON
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
} catch (e) {
  console.error('[FAIL] 求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}
let d;
try {
  d = JSON.parse(logs.join('\n'));
} catch (e) {
  console.error('[FAIL] 取不到结果 JSON：', logs.join('\n'));
  process.exit(2);
}

const results = [];
/** 判据只接受 true；失败原因以字符串带出，避免 truthy 误判成 PASS。 */
function t(name, fn) {
  try {
    const ok = fn();
    results.push({ name, pass: ok === true, why: ok === true ? '' : String(ok) });
  } catch (e) {
    results.push({ name, pass: false, why: `threw: ${e.message}` });
  }
}

t('新增：指定日期原样落库并读回', () => (d.read && d.read.date === '2026-01-15') || `got ${JSON.stringify(d.read)}`);
t('新增：备注原样落库并读回', () => (d.read && d.read.note === '补记：昨天的午饭') || `got ${JSON.stringify(d.read)}`);
t('列表：补记的账按记账日期倒序分组', () => {
  const got = d.groupedAdd.join(',');
  return got === '2026-02-20,2026-01-15' || `got ${got}`;
});
t('编辑：改日期后原样读回', () => (d.updated && d.updated.date === '2026-03-01') || `got ${JSON.stringify(d.updated)}`);
t('编辑：改备注后原样读回', () => (d.updated && d.updated.note === '改期：加班餐') || `got ${JSON.stringify(d.updated)}`);
t('列表：改期后按新日期重排', () => {
  const got = d.groupedUpdate.join(',');
  return (d.groupedUpdate[0] === '2026-03-01' && got.indexOf('2026-01-15') === -1) || `got ${got}`;
});
t('备注：超长按既有约定截到 100 字', () => d.longNoteLength === d.noteMax || `got ${d.longNoteLength} / ${d.noteMax}`);

const failed = results.filter((r) => !r.pass);
console.log(`\n记账日期/备注读写闭环 —— ${failed.length ? 'FAIL' : 'PASS'}  ${results.length - failed.length}/${results.length}`);
for (const r of results) console.log(`  [${r.pass ? 'PASS' : 'FAIL'}] ${r.name}${r.why ? '  ← ' + r.why : ''}`);
process.exit(failed.length ? 1 : 0);
