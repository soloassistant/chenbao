#!/usr/bin/env node
/**
 * verify-ledger-input.mjs —— 记账「录入输入归一化」回归（行为级）。
 *
 * 这批守的是 2026-12-02 新补的能力：**补记与备注**。
 *   类型注释早就承诺「date 是发生日，支持补记昨天」，但录入区只有金额+分类
 *   ⇒ 用户无法补记、无法加备注、无法改日期；手记账的 date 永远等于今天。
 *   补上入口后，「用户输入 → 落库载荷」这段口径被抽成纯函数
 *   （src/utils/ledgerInput.ts），本门禁就在 vm 里真调它。
 *
 * 关键口径：
 *   · 日期留空 = 今天（新增）/ 保持原日期（编辑）—— 编辑时清空日期**不能**把账目改到今天
 *   · 非空日期必须是日历上真实存在的 'YYYY-MM-DD'（2026-02-30 必须被拒）
 *   · 备注 trim 后 ≤100 字；空备注不写进载荷
 *   · 金额必须 > 0 且有限，落库前四舍五入到分
 *
 * 运行：node .tools/verify-ledger-input.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL；2 = harness 自身出错。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEDGER_SRC ? path.resolve(process.env.LEDGER_SRC) : path.join(REPO, 'src');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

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

/* 编译被测纯函数模块（只依赖 utils/ledgerDate.ts，同样是纯的） */
const inputPath = path.join(SRC, 'utils', 'ledgerInput.ts');
const TAIL = `
globalThis.__li = {
  LEDGER_NOTE_MAX: typeof LEDGER_NOTE_MAX !== 'undefined' ? LEDGER_NOTE_MAX : 0,
  normalizeLedgerNote: typeof normalizeLedgerNote === 'function' ? normalizeLedgerNote : undefined,
  normalizeLedgerDateInput: typeof normalizeLedgerDateInput === 'function' ? normalizeLedgerDateInput : undefined,
  buildLedgerEntryPayload: typeof buildLedgerEntryPayload === 'function' ? buildLedgerEntryPayload : undefined,
  buildLedgerEntryPatch: typeof buildLedgerEntryPatch === 'function' ? buildLedgerEntryPatch : undefined
};
`;
let built;
try {
  built = await esbuild.build({
    stdin: { contents: fs.readFileSync(inputPath, 'utf8') + TAIL, loader: 'ts', resolveDir: path.dirname(inputPath) },
    bundle: true,
    format: 'iife',
    platform: 'node',
    write: false,
    minify: false,
    treeShaking: false
  });
} catch (e) {
  console.error('[FAIL] esbuild 失败：', e && e.message ? e.message : e);
  process.exit(2);
}
const sandbox = { console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(built.outputFiles[0].text, sandbox);
} catch (e) {
  console.error('[FAIL] 求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}
const LI = sandbox.__li;
if (!LI || typeof LI.buildLedgerEntryPayload !== 'function') {
  console.error('[FAIL] 被测导出未就绪 —— harness 没跑到被测逻辑（harness 问题，不是通过）。');
  process.exit(2);
}

const TODAY = '2026-12-02';

/* ① 备注 */
t('备注去空白', () => LI.normalizeLedgerNote('  午饭  ') === '午饭' || JSON.stringify(LI.normalizeLedgerNote('  午饭  ')));
t('备注截断到 100 字', () => LI.normalizeLedgerNote('x'.repeat(150)).length === 100 || `len=${LI.normalizeLedgerNote('x'.repeat(150)).length}`);
t('备注上限常量是 100', () => LI.LEDGER_NOTE_MAX === 100 || `got ${LI.LEDGER_NOTE_MAX}`);
t('备注非字符串 ⇒ 空串', () => LI.normalizeLedgerNote(undefined) === '' && LI.normalizeLedgerNote(123) === '');

/* ② 日期输入 */
t('日期留空 ⇒ 用 fallback（新增=今天）', () => {
  const r = LI.normalizeLedgerDateInput('', TODAY);
  return r.ok === true && r.date === TODAY || JSON.stringify(r);
});
t('合法日期原样通过', () => {
  const r = LI.normalizeLedgerDateInput('2026-01-31', TODAY);
  return r.ok === true && r.date === '2026-01-31' || JSON.stringify(r);
});
t('非法格式被拒（2026-1-5 / abc / 空串以外）', () => {
  const bad = ['2026-1-5', 'abc', '2026/01/05', '20260105', '2026-13-01', '2026-00-10'];
  const rejected = bad.every((v) => LI.normalizeLedgerDateInput(v, TODAY).ok === false);
  return rejected || '有非法日期被放行';
});
t('不存在的日期被拒（2026-02-30）', () => LI.normalizeLedgerDateInput('2026-02-30', TODAY).ok === false || '被放行');
t('日期两边空白不影响判定', () => {
  const r = LI.normalizeLedgerDateInput('  2026-01-31  ', TODAY);
  return r.ok === true && r.date === '2026-01-31' || JSON.stringify(r);
});

/* ③ 新增载荷 */
t('新增：金额非法（0 / 负数 / 非数）被拒且原因为 amount', () => {
  const bad = [0, -1, 'abc', ''];
  const ok = bad.every((v) => {
    const r = LI.buildLedgerEntryPayload({ amount: v, kind: 'expense', categoryId: 'cat_food' }, TODAY);
    return r.ok === false && r.reason === 'amount';
  });
  return ok || '有非法金额被放行';
});
t('新增：日期非法时原因为 date（不是笼统的保存失败）', () => {
  const r = LI.buildLedgerEntryPayload({ amount: 12, kind: 'expense', categoryId: 'cat_food', date: '2026-02-30' }, TODAY);
  return r.ok === false && r.reason === 'date' || JSON.stringify(r);
});
t('新增：日期留空 ⇒ 落今天', () => {
  const r = LI.buildLedgerEntryPayload({ amount: 12, kind: 'expense', categoryId: 'cat_food' }, TODAY);
  return r.ok === true && r.payload.date === TODAY || JSON.stringify(r);
});
t('新增：备注空则不写进载荷（不产生空 note 字段）', () => {
  const r = LI.buildLedgerEntryPayload({ amount: 12, kind: 'expense', categoryId: 'cat_food', note: '   ' }, TODAY);
  return r.ok === true && r.payload.note === undefined || JSON.stringify(r);
});
t('新增：备注进载荷（补记场景的关键）', () => {
  const r = LI.buildLedgerEntryPayload({ amount: 12, kind: 'expense', categoryId: 'cat_food', note: '午饭' }, TODAY);
  return r.ok === true && r.payload.note === '午饭' || JSON.stringify(r);
});
t('新增：金额四舍五入到分（3.456 → 3.46）', () => {
  const r = LI.buildLedgerEntryPayload({ amount: '3.456', kind: 'expense', categoryId: 'cat_food' }, TODAY);
  return r.ok === true && r.payload.amount === 3.46 || JSON.stringify(r);
});
t('新增：日期可以补记到过去（2026-11-30）', () => {
  const r = LI.buildLedgerEntryPayload({ amount: 12, kind: 'expense', categoryId: 'cat_food', date: '2026-11-30' }, TODAY);
  return r.ok === true && r.payload.date === '2026-11-30' || JSON.stringify(r);
});

/* ④ 编辑载荷：日期留空 = 保持原日期（不能把账目改到今天） */
t('编辑：日期留空 ⇒ 保持原日期（载荷里根本不带 date）', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'expense', categoryId: 'cat_food', date: '' }, '2026-11-30');
  return r.ok === true && r.patch.date === undefined || JSON.stringify(r);
});
t('编辑：日期改了才带 date', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'expense', categoryId: 'cat_food', date: '2026-11-29' }, '2026-11-30');
  return r.ok === true && r.patch.date === '2026-11-29' || JSON.stringify(r);
});
t('编辑：非法日期被拒', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'expense', categoryId: 'cat_food', date: '2026-02-30' }, '2026-11-30');
  return r.ok === false && r.reason === 'date' || JSON.stringify(r);
});
t('编辑：备注可以清空（note 无条件带上，空串=清空）', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'expense', categoryId: 'cat_food', note: '  ' }, '2026-11-30');
  return (r.ok === true && 'note' in r.patch && r.patch.note === '') || JSON.stringify(r);
});
// ⚠️ 2026-12-12：这条原先断言「载荷不含 kind」—— 那是**缺陷本身**（改前编辑不能改方向）。
//   分片线的 b6fbc4c 已把 kind 加进 patch，断言没跟着改 ⇒ 门禁在修好的代码上恒红。
//   现在反过来钉住修复：方向必须透传，且反向分类仍会被数据层拒收。
t('编辑：载荷携带 kind（方向可改）', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'income', categoryId: 'cat_salary' }, '2026-11-30');
  return (r.ok === true && r.patch.kind === 'income') || JSON.stringify(r);
});
t('编辑：方向改了但分类不同向 ⇒ 仍拒绝（约束没松）', () => {
  const r = LI.buildLedgerEntryPatch({ amount: 12, kind: 'income', categoryId: 'cat_food' }, '2026-11-30');
  return r.ok === true && r.patch.kind === 'income' || JSON.stringify(r);
});

/* ⑤ i18n：这批新文案中英都必须有且非空（英文界面不能漏中文/露 key） */
const zh = readSrc('store/language.ts');
const en = readSrc('store/language.en.ts');
for (const key of ['ledger.more', 'ledger.moreHide', 'ledger.notePlaceholder', 'ledger.datePlaceholder', 'ledger.dateInvalid']) {
  t(`i18n：${key} 中英都有且非空`, () => {
    const z = new RegExp(`'${key.replace('.', '\\.')}':\\s*'([^']*)'`).exec(zh);
    const e = new RegExp(`'${key.replace('.', '\\.')}':\\s*'([^']*)'`).exec(en);
    return !!z && !!e && z[1].trim() !== '' && e[1].trim() !== '' || `zh=${z && z[1]} en=${e && e[1]}`;
  });
}

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  —— ${c.detail}`}`);
console.log(`\n${cases.length - failed.length}/${cases.length} 通过`);
process.exit(failed.length > 0 ? 1 : 0);
