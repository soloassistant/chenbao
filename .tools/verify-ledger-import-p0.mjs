#!/usr/bin/env node
/**
 * 验证「记账导入 P0/P1 批次」（2026-11-29，记账域审计）。
 *
 * 为什么这批要有独立门禁：导入是**最容易静默算错账**的一段（方向、去重、金额格式、
 * 分类归属）。这批修的全是「页面不报错、但用户的账就是错的」的问题：
 *   · P0-A 方向兜底是恒等式 ⇒ 没有「收/支」列时**收入行被记成支出**（月度收入显示 0）；
 *   · P0-B 重复导入把同一份账单**全量再写一遍**（收入/支出翻倍，且没有撤销入口）。
 * 静态断言证明不了这些 ⇒ 这里**真跑**：
 *   A. 纯逻辑（utils/ledgerImport.ts + utils/ledgerExport.ts + data/ledger.ts）：
 *      esbuild 编译后在 vm 里真调一遍；data/ledger.ts 用**忠实复刻 Taro 存储信封**的桩跑，
 *      所以「导入 → 落库 → 再导入」这条链路是**真的**走了一遍。
 *   B. 页面层（src/pages/ledgerImport、src/pages/shopping）：
 *      页面导出的**纯函数**（buildLedgerPreviewRows / ensureImportedCategories /
 *      parsePlatformPrice / parsePaidPrice）都在 vm 里真调一遍 ⇒ 「确认页真的列出了每一行」
 *      「换设备时真的先建分类」不是靠人眼看代码。
 *
 * 判别力自证：用 `git show HEAD:<file>` 取改动前版本跑本门禁 ⇒ **必须 FAIL**
 * （否则说明这些断言抓不住任何东西）。
 *   用法：LEDGER_P0_SRC=<改动前的 src 目录> node .tools/verify-ledger-import-p0.mjs
 *   （默认 LEDGER_P0_SRC=<仓库>/src；不设就是跑当前工作区）
 *
 * 运行：node .tools/verify-ledger-import-p0.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * 被测源码根目录。
 * ⚠ 可用环境变量 LEDGER_P0_SRC 指向别处 —— 判别力自证时要拿**改动前**的版本跑一遍，
 *   不改这个脚本本体（复制一份 src 出来即可）。
 */
const SRC = process.env.LEDGER_P0_SRC ? path.resolve(process.env.LEDGER_P0_SRC) : path.join(REPO, 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: detail === undefined ? '' : String(detail) });

/* ------------------------------------------------------------------ *
 * Taro 存储桩（忠实复刻信封契约：set 写 {data:…}，get 只认带 data 的信封）
 * ------------------------------------------------------------------ */
const TARO_STUB = `
const mem = new Map();
const Taro = {
  getStorageSync(k) {
    if (!mem.has(k)) return '';
    const item = JSON.parse(mem.get(k));
    if (item && typeof item === 'object' && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, 'data')) return item.data;
    return item;
  },
  setStorageSync(k, v) { mem.set(k, JSON.stringify({ data: v === undefined ? null : v })); },
  removeStorageSync(k) { mem.delete(k); },
  clearStorageSync() { mem.clear(); },
  __reset() { mem.clear(); },
  showToast() {}, showModal() {}, setClipboardData: async () => {},
  getCurrentPages() { return []; }, navigateBack: async () => {}, reLaunch: async () => {}, navigateTo: async () => {}
};
export default Taro;
export const useDidShow = () => {};
`;

/** 页面用到的依赖打桩（页面模块体只在**渲染时**才调它们 ⇒ 桩够用） */
const API_STUB = `
export const apiLedgerAdd = async () => null;
export const apiLedgerAddCategory = async () => null;
export const apiLedgerCategories = async () => [];
export const apiLedgerEntries = async () => [];
export const apiLedgerInit = () => {};
export const apiShoppingList = async () => [];
export const apiShoppingAdd = async () => null;
export const apiShoppingToggleBought = async () => null;
export const apiShoppingRemove = async () => false;
export const apiShoppingAddPrice = async () => null;
export const apiShoppingSetTargetPrice = async () => null;
export const apiShoppingClearTargetPrice = async () => null;
export const apiShoppingMarkNotified = async () => null;
/* 2026-12-03：购物页新增 AI 比价（chat action=compare）⇒ 桩必须跟上页面真实 import，
   否则「编译求值购物页价格解析」这条老断言会因 No matching export 整条红掉。 */
export const apiPriceCompare = async () => null;
/* 2026-12-04：购物页又新增截图比价（apiPriceScan）⇒ 桩继续跟上；
   这个门禁只要页面新增任何一个从 @/services/api 导入的符号，就必须同步补桩。 */
export const apiPriceScan = async () => null;
export default {};
`;

const STORE_STUB = `
export const useT = () => (k) => k;
export const brandVars = () => ({});
export const themeModeClass = () => '';
export const useThemeMode = () => ({ resolved: 'light' });
export const useThemeStore = () => ({ theme: {} });
export default {};
`;

const MISC_STUB = `
export const SXM_ENTRY_URL = '';
export const evaluatePriceAlerts = () => [];
export const formatAlert = () => '';
export const markNotified = () => {};
export const clearNotified = () => {};
export const disabledAttr = (v) => v;
export const grantLedgerSource = () => {};
export const listLedgerSources = () => [];
export const listSourcesWithoutProvider = () => [];
export const revokeLedgerSource = () => {};
export default {};
`;

/** React 组件桩：默认导出 + 具名导出（PartnerEntry / { PartnerSectionHeader }） */
const UI_STUB = `
const C = () => null;
export default C;
export const PartnerSectionHeader = C;
`;

/**
 * JSX 运行时桩。
 * ⚠ 仓库 tsconfig 里 jsx 是 "react-jsx" ⇒ esbuild 会用**自动**运行时（import {jsx} from 'react/jsx-runtime'）。
 *   真 react 在 vm 里没有调度器（ReactCurrentDispatcher）⇒ 页面模块一加载就炸。
 *   页面模块体只在**渲染时**才调组件 ⇒ 桩成空函数即可。
 */
const JSX_RUNTIME_STUB = `
export const Fragment = 'fragment';
export const jsx = () => null;
export const jsxs = () => null;
export default { Fragment, jsx, jsxs };
`;

const COMPONENTS_STUB = `
const C = () => null;
export const View = C; export const Text = C; export const Input = C; export const ScrollView = C;
export const Textarea = C; export const Button = C;
export default { View, Text, Input, ScrollView, Textarea, Button };
`;

const REACT_STUB = `
export const useState = (v) => [typeof v === 'function' ? v() : v, () => {}];
export const useCallback = (fn) => fn;
export const useMemo = (fn) => fn();
export const useEffect = () => {};
/* 2026-12-08：shopping 页面已引入 useRef，桩缺它会让「编译求值购物页价格解析」恒红
   （改前基线：pass=56 fail=1，失败原因就是这个 —— 门禁自身的桩过期，不是产品坏了）。 */
export const useRef = (v) => ({ current: typeof v === 'function' ? v() : v });
export default { useState, useCallback, useMemo, useEffect, useRef };
`;

const STYLE_STUB = `export default {};`;

const STUBS = {
  taro: TARO_STUB,
  components: COMPONENTS_STUB,
  react: REACT_STUB,
  jsxruntime: JSX_RUNTIME_STUB,
  style: STYLE_STUB,
  api: API_STUB,
  store: STORE_STUB,
  misc: MISC_STUB,
  ui: UI_STUB
};

/**
 * 桩模块插件：只拦「打桩名单」里的 import，其余交给 esbuild 正常解析。
 * ⚠ 用户插件的 onResolve **先于** esbuild 内置 alias 生效 ⇒ 名单里出现的路径
 *   会被桩掉，即使它同时在 alias 里 —— 所以打桩名单与 alias 不能重叠。
 */
function stubPlugin(stubMap) {
  return {
    name: 'stub',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const p = args.path;
        if (stubMap[p]) return { path: stubMap[p], namespace: 'stub' };
        if (p.endsWith('.scss')) return { path: 'style', namespace: 'stub' };
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
        contents: STUBS[args.path] || 'export default {};',
        loader: 'js'
      }));
    }
  };
}

/** 在 vm 里跑一个 bundle，把 console.log 的输出当成 JSON 结果 */
async function runBundle({ entry, alias, plugins }) {
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: REPO, sourcefile: 'verify-ledger-import-p0-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'iife',
    write: false,
    alias: alias || {},
    plugins: plugins || [],
    // ⚠ 被测源码可能在仓库外（判别力自证时是临时目录）⇒ 显式给 node_modules 路径，
    //   否则 'classnames' 这类依赖从临时目录往上找会找不到。
    nodePaths: [path.join(REPO, 'node_modules')],
    logLevel: 'silent'
  });
  const logs = [];
  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')), warn: () => {}, error: () => {} },
    process: { env: {} },
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Date,
    Math,
    JSON
  };
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  // 入口可能把结果放进一个 Promise（页面层有 async 逻辑）⇒ 等它落地再取 console 输出
  if (sandbox.__p) await sandbox.__p;
  return JSON.parse(logs.join('\n'));
}

/** 去掉源码里的注释（块注释 + 行注释）—— 判「源码里有没有这个写法」时必须先滤注释，
 *  否则注释里提了一句旧写法就被判成「还在用」。 */
function stripComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/* ------------------------------------------------------------------ *
 * A. 导入管线（纯逻辑 + 真实数据层）
 * ------------------------------------------------------------------ */
const LEDGER_ENTRY = `
import Taro from '@tarojs/taro';
import * as LI from '@/utils/ledgerImport';
import * as LE from '@/utils/ledgerExport';
import { addEntry, loadEntries } from '@/data/ledger';
import type { LedgerCategory, LedgerEntry } from '@/types';

const parseLedgerImport = LI.parseLedgerImport;
const normalizeLedgerAmount = LI.normalizeLedgerAmount;
// ⚠ 用命名空间取新导出的函数：改动前的版本**没有** decideLedgerDirection，
//   直接 import 会让整个 bundle 编译失败 ⇒ 判别力自证时只剩「一条编译错误」，
//   看不到每条行为判据各自的红/绿。取不到时返回 {__missing:true} ⇒ 照样能逐条判红。
const decideLedgerDirection = (LI as any).decideLedgerDirection;
const dir = (kind: unknown, amount: number) =>
  typeof decideLedgerDirection === 'function'
    ? decideLedgerDirection(kind, amount)
    : { __missing: true };

const NOW = '2026-11-29T00:00:00.000Z';
const CATS: LedgerCategory[] = [
  { id: 'cat_food', name: '餐饮', icon: 'X', kind: 'expense' },
  { id: 'cat_salary', name: '工资', icon: 'X', kind: 'income' },
  { id: 'cat_other_exp', name: '其他支出', icon: 'X', kind: 'expense' },
  { id: 'cat_other_inc', name: '其他收入', icon: 'X', kind: 'income' }
];
const reset = () => { Taro.__reset(); };
const sum = (arr) => arr.map((e) => e.kind).join(',');

const out: any = {};

/* ── P0-A 方向判定（函数级：判不出必须给 unknown，不能默认成支出） ── */
out.directionUnit = {
  noValuePositive: dir('', 100),
  noValueNegative: dir('', -100),
  noValueZero: dir('', 0),
  blankValueZero: dir('   ', 0),
  unknownWord: dir('其他', 100),
  neutral: dir('不计收支', 100),
  transfer: dir('转账', 100),
  shortExpense: dir('支', 100),
  shortIncome: dir('收', 100),
  wordExpense: dir('支出', 100),
  wordIncome: dir('收入', 100),
  supportWord: dir('支持', 100),
  collectWord: dir('收藏', 100)
};

// ① 没有「收/支」列：负金额 ⇒ 支出，正金额 ⇒ 收入（改前恒等式 ⇒ 全变支出）
out.noKindColumn = (() => {
  const csv = [
    '交易时间,交易金额,交易分类,商品说明',
    '2026-11-20,-12.50,餐饮,午饭',
    '2026-11-21,8000,工资,月薪'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return {
    count: r.entries.length,
    kinds: sum(r.entries),
    amounts: r.entries.map((e) => e.amount).join(','),
    inferred: (r.inferredEntryIds || []).length,
    rejected: r.rejected.length
  };
})();

// ①-b 没有「收/支」列 + 金额全为正 ⇒ 符号不携带方向（2026-12-08 P2-1）
//   改前行为：decideLedgerDirection('', 正数) 恒返回 income ⇒ 支出被整批记成收入，
//   而且分类（餐饮等支出分类）与 income 对不上 ⇒ 预览再报「本机没有的分类」。
out.noKindAllPositive = (() => {
  const csv = [
    '日期,金额,分类,备注',
    '2026-12-05,18.50,餐饮,午饭',
    '2026-12-06,3.00,餐饮,晚饭'
  ].join('\\n');
  const def = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  const inc = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW, directionOverride: 'income' });
  const withKind = parseLedgerImport(
    ['日期,金额,收/支,分类,备注', '2026-12-05,18.50,支出,餐饮,午饭'].join('\\n'),
    { categories: CATS, existing: [], now: NOW }
  );
  return {
    kindColumn: def.kindColumn,
    ambiguous: def.directionAmbiguous,
    assumedKind: def.assumedKind,
    kinds: sum(def.entries),
    assumed: (def.assumedEntryIds || []).length,
    inferred: (def.inferredEntryIds || []).length,
    cats: def.entries.map((e) => e.categoryId).join(','),
    unknown: def.unknownCategories.join('、'),
    wrongDirectionUnmatched: inc.entries.every((e) => e.categoryId === 'cat_other_inc'),
    overrideKinds: sum(inc.entries),
    overrideAssumedKind: inc.assumedKind,
    withKindKindColumn: withKind.kindColumn,
    withKindAmbiguous: withKind.directionAmbiguous,
    withKindKinds: sum(withKind.entries)
  };
})();

// ② 方向列有值但认不出 ⇒ 拒收该行（不猜），不能默认成支出
out.unknownKind = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,其他,餐饮,午饭'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return { count: r.entries.length, rejected: r.rejected.length, skipped: (r.skipped || []).length };
})();

// ③ 「不计收支」整行跳过：既不记收入也不记支出，也不算拒收
out.neutralKind = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,不计收支,餐饮,退款'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return { count: r.entries.length, rejected: r.rejected.length, skipped: (r.skipped || []).length };
})();

// ④ 「转账」同样不计入任何方向
out.transferKind = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,转账,餐饮,余额宝'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return { count: r.entries.length, rejected: r.rejected.length, skipped: (r.skipped || []).length };
})();

// ⑤ 方向白名单补「支 / 收」（原来只认 支出/收入 …）
out.shortKind = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,支,餐饮,午饭',
    '2026-11-21,8000,收,工资,月薪'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return { count: r.entries.length, kinds: sum(r.entries), inferred: (r.inferredEntryIds || []).length };
})();

/* ── P0-B 重复导入（带交易号） ── */
// 真跑一遍「解析 → 落库 → 再解析同一份文件」
out.reimportSameBill = (() => {
  reset();
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明,交易单号',
    '2026-11-20,12.50,支出,餐饮,午饭,4200001234567890',
    '2026-11-21,8000.00,收入,工资,月薪,4200009999999999',
    '2026-11-22,45,支出,餐饮,买药,4200008888888888'
  ].join('\\n');
  const first = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  for (const e of first.entries) {
    addEntry({
      amount: e.amount,
      kind: e.kind,
      categoryId: e.categoryId,
      note: e.note,
      date: e.date,
      externalId: e.externalId
    });
  }
  const stored = loadEntries();
  const second = parseLedgerImport(csv, { categories: CATS, existing: stored, now: NOW });
  return {
    firstCount: first.entries.length,
    storedCount: stored.length,
    storedWithExtId: stored.filter((e) => !!e.externalId).length,
    secondImported: second.entries.length,
    secondDuplicates: second.duplicates
  };
})();

/* ── P0-B 重复导入（**没有**交易号的账单：也必须导第二次 = 0 条） ── */
out.reimportNoExtId = (() => {
  reset();
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,支出,餐饮,午饭',
    '2026-11-21,8000.00,收入,工资,月薪'
  ].join('\\n');
  const first = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  for (const e of first.entries) {
    addEntry({ amount: e.amount, kind: e.kind, categoryId: e.categoryId, note: e.note, date: e.date });
  }
  const stored = loadEntries();
  const second = parseLedgerImport(csv, { categories: CATS, existing: stored, now: NOW });
  return {
    firstCount: first.entries.length,
    storedCount: stored.length,
    secondImported: second.entries.length,
    secondDuplicates: second.duplicates
  };
})();

/* ── P1-1 导出 JSON 带回的分类 ── */
out.jsonOnFreshDevice = (() => {
  const exported = {
    app: '私人晨报助理',
    schemaVersion: 1,
    exportedAt: NOW,
    categories: [
      { id: 'cat_food', name: '餐饮', icon: 'X', kind: 'expense' },
      { id: 'cat_pet', name: '宠物', icon: 'X', kind: 'expense' }
    ],
    entries: [
      { id: 'a', amount: 12.5, kind: 'expense', categoryId: 'cat_food', note: '午饭', date: '2026-11-20', createdAt: NOW },
      { id: 'b', amount: 88, kind: 'expense', categoryId: 'cat_pet', note: '狗粮', date: '2026-11-21', createdAt: NOW }
    ],
    budget: {}
  };
  const r = parseLedgerImport(JSON.stringify(exported), { categories: CATS, existing: [], now: NOW });
  return {
    count: r.entries.length,
    rejected: r.rejected.length,
    missing: (r.missingCategories || []).map((c) => c.name).join(','),
    cats: r.entries.map((e) => e.categoryId).join(',')
  };
})();

/* ── P1-2 同日同额两笔无交易号 ── */
out.sameAmountNoExtId = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,25.50,支出,餐饮,午饭',
    '2026-11-20,25.50,支出,餐饮,晚饭'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return {
    count: r.entries.length,
    duplicates: r.duplicates,
    notes: r.entries.map((e) => e.note || '').join('|')
  };
})();

/* ── P1-6 欧洲格式金额 ── */
out.euroAmount = {
  eu: normalizeLedgerAmount('1.234,50'),
  euDecimal: normalizeLedgerAmount('1,23'),
  en: normalizeLedgerAmount('1,234.50'),
  ambiguous: normalizeLedgerAmount('1.234'),
  plain: normalizeLedgerAmount('12.30'),
  thousands: normalizeLedgerAmount('1,234')
};
out.euroAmountInBill = (() => {
  // 账单里欧洲写法要用引号包起来（否则逗号就是 CSV 分隔符 ⇒ 那是「列数不一致」，
  // 拒收的理由与金额解析无关，测不到金额本身）
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,"1.234,50",支出,餐饮,大额'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return {
    count: r.entries.length,
    amount: r.entries.length ? r.entries[0].amount : null,
    rejected: r.rejected.length
  };
})();

/* ── P1-7 CSV 按 categoryId 命中（分类改名后重导） ── */
out.csvByCategoryId = (() => {
  const csv = [
    'id,date,kind,categoryId,categoryName,amount,note,createdAt,externalId',
    'lg-1,2026-11-20,expense,cat_food,吃饭,12.50,午饭,2026-11-20T00:00:00.000Z,EXT-1'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  return {
    count: r.entries.length,
    rejected: r.rejected.length,
    cats: r.entries.map((e) => e.categoryId).join(','),
    ext: r.entries.map((e) => e.externalId || '').join(',')
  };
})();

/* ── 导出 → 导入闭环（CSV 与 JSON 都要留住交易号） ── */
out.roundTrip = (() => {
  const entries: LedgerEntry[] = [
    { id: 'a', amount: 12.5, kind: 'expense', categoryId: 'cat_food', note: '午饭', date: '2026-11-20', createdAt: NOW, externalId: 'EXT-A' },
    { id: 'b', amount: 8000, kind: 'income', categoryId: 'cat_salary', date: '2026-11-21', createdAt: NOW, externalId: 'EXT-B' }
  ];
  const csv = LE.buildLedgerCsv(entries, CATS);
  const fromCsv = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  const json = LE.buildLedgerExportJson(entries, CATS, {}, NOW);
  const fromJson = parseLedgerImport(json, { categories: CATS, existing: [], now: NOW });
  return {
    csvHasExtIdColumn: csv.split('\\n')[0].indexOf('externalId') >= 0,
    csvCount: fromCsv.entries.length,
    csvExt: fromCsv.entries.map((e) => e.externalId || '').sort().join(','),
    csvRejected: fromCsv.rejected.length,
    jsonCount: fromJson.entries.length,
    jsonExt: fromJson.entries.map((e) => e.externalId || '').sort().join(','),
    jsonRejected: fromJson.rejected.length
  };
})();

console.log(JSON.stringify(out));
`;

let d = null;
try {
  d = await runBundle({
    entry: LEDGER_ENTRY,
    alias: {
      '@/utils/ledgerImport/decode': path.join(SRC, 'utils/ledgerImport/decode.ts'),
      '@/utils/ledgerImport/xlsx': path.join(SRC, 'utils/ledgerImport/xlsx.ts'),
      '@/utils/ledgerImport': path.join(SRC, 'utils/ledgerImport.ts'),
      '@/utils/ledgerExport': path.join(SRC, 'utils/ledgerExport.ts'),
      '@/data/ledger': path.join(SRC, 'data/ledger.ts'),
      '@/types': path.join(SRC, 'types/index.ts')
    },
    plugins: [stubPlugin({ '@tarojs/taro': 'taro', '@tarojs/components': 'components', react: 'react' })]
  });
} catch (err) {
  t('编译求值记账导入管线', false, String(err && err.stack ? err.stack : err));
}

/* ------------------------------------------------------------------ *
 * B. 导入页（预览行 + 换设备建分类）
 * ------------------------------------------------------------------ */
let page = null;
try {
  page = await runBundle({
    entry: `
import * as PageMod from '@/pages/ledgerImport/index';
import * as LI from '@/utils/ledgerImport';
import type { LedgerCategory } from '@/types';

// ⚠ 命名空间取新导出的纯函数：改动前的版本没有它们 ⇒ 取不到时记 {__missing:true}，
//   这样判别力自证时能看到**每条行为判据各自**的红，而不是只看到一条编译错误。
const buildLedgerPreviewRows = (PageMod as any).buildLedgerPreviewRows;
const ensureImportedCategories = (PageMod as any).ensureImportedCategories;
const LEDGER_PREVIEW_LIMIT = (PageMod as any).LEDGER_PREVIEW_LIMIT || 50;
const parseLedgerImport = LI.parseLedgerImport;

const NOW = '2026-11-29T00:00:00.000Z';
const CATS: LedgerCategory[] = [
  { id: 'cat_food', name: '餐饮', icon: 'X', kind: 'expense' },
  { id: 'cat_salary', name: '工资', icon: 'X', kind: 'income' },
  { id: 'cat_other_exp', name: '其他支出', icon: 'X', kind: 'expense' },
  { id: 'cat_other_inc', name: '其他收入', icon: 'X', kind: 'income' }
];

const out: any = {};

// 预览：一条账一行（含日期/方向/金额/分类名），方向靠推断得出的要标出来
out.preview = (() => {
  const csv = [
    '交易时间,交易金额,收/支,交易分类,商品说明',
    '2026-11-20,12.50,支出,餐饮,午饭',
    '2026-11-21,8000,收入,工资,月薪',
    '2026-11-22,-45,,餐饮,买药'
  ].join('\\n');
  const r = parseLedgerImport(csv, { categories: CATS, existing: [], now: NOW });
  if (typeof buildLedgerPreviewRows !== 'function') {
    return { __missing: true, entryCount: r.entries.length };
  }
  const rows = buildLedgerPreviewRows(r, CATS);
  return {
    limit: LEDGER_PREVIEW_LIMIT,
    rowCount: rows.length,
    entryCount: r.entries.length,
    first: rows[0] ? rows[0].date + '|' + rows[0].kindText + '|' + rows[0].amountText + '|' + rows[0].categoryName : '',
    inferredFlags: rows.map((x) => (x.inferred ? 'Y' : 'N')).join(''),
    hasAmountForEach: rows.every((x) => /^¥\\d+(\\.\\d{2})?$/.test(x.amountText)),
    hasCategoryForEach: rows.every((x) => !!x.categoryName && x.categoryName !== 'cat_other_exp')
  };
})();

// 预览：超过上限时只列前 N 条（并由页面如实报「共 M 条」）
out.previewLimit = (() => {
  if (typeof buildLedgerPreviewRows !== 'function') return { __missing: true };
  const rows = Array.from({ length: 120 }, (_, i) => ({
    id: 'e' + i,
    amount: 1,
    kind: 'expense',
    categoryId: 'cat_food',
    date: '2026-11-20',
    createdAt: NOW
  })) as any;
  const r = { entries: rows, rejected: [], skipped: [], duplicates: 0, unknownCategories: [], missingCategories: [], inferredEntryIds: [], total: 120 } as any;
  const outRows = buildLedgerPreviewRows(r, CATS);
  return { limit: LEDGER_PREVIEW_LIMIT, rowCount: outRows.length };
})();

// 换设备：导出带回来的分类本机没有 ⇒ 先建出来并回填 id
out.ensureCategories = (async () => {
  if (typeof ensureImportedCategories !== 'function') return { __missing: true };
  const missing: LedgerCategory[] = [{ id: 'cat_pet', name: '宠物', icon: '🐶', kind: 'expense' }];
  const created: string[] = [];
  const map = await ensureImportedCategories(missing, CATS, async (name, kind, icon) => {
    created.push(name + '|' + kind);
    return { id: 'cat_pet_local', name, icon: icon || '', kind };
  });
  return { created: created.join(','), mapped: map['cat_pet'] || '' };
})();

// 本机已有同名同向分类 ⇒ 复用，不重复建
out.ensureCategoriesReuse = (async () => {
  if (typeof ensureImportedCategories !== 'function') return { __missing: true };
  const missing: LedgerCategory[] = [{ id: 'cat_pet', name: '宠物', icon: '', kind: 'expense' }];
  const known: LedgerCategory[] = [{ id: 'cat_pet_local', name: '宠物', icon: '', kind: 'expense' }];
  let createdCount = 0;
  const map = await ensureImportedCategories(missing, known, async (name, kind) => {
    createdCount += 1;
    return { id: 'cat_pet_new', name, icon: '', kind };
  });
  return { createdCount, mapped: map['cat_pet'] || '' };
})();

// 结果放到 globalThis.__p（runner 会 await 它）—— iife 格式不支持顶层 await
(globalThis as any).__p = (async () => {
  console.log(JSON.stringify({
    preview: out.preview,
    previewLimit: out.previewLimit,
    ensureCategories: await out.ensureCategories,
    ensureCategoriesReuse: await out.ensureCategoriesReuse
  }));
})();
`,

    alias: {
      '@/pages/ledgerImport/index': path.join(SRC, 'pages/ledgerImport/index.tsx'),
      '@/utils/ledgerImport': path.join(SRC, 'utils/ledgerImport.ts'),
      '@/types': path.join(SRC, 'types/index.ts')
    },
    plugins: [
      stubPlugin({
        '@tarojs/taro': 'taro',
        '@tarojs/components': 'components',
        react: 'react',
        'react/jsx-runtime': 'jsxruntime',
        '@/services/api': 'api',
        '@/store/language': 'store',
        '@/store/theme': 'store',
        '@/utils/buttonDisabled': 'misc',
        '@/utils/ledgerAuth': 'misc'
      })
    ]
  });
} catch (err) {
  t('编译求值记账导入页', false, String(err && err.stack ? err.stack : err));
}

/* ------------------------------------------------------------------ *
 * C. 购物页的成交价解析（纯函数，从页面模块里直接取）
 * ------------------------------------------------------------------ */
let shop = null;
try {
  shop = await runBundle({
    entry: `
import * as ShopMod from '@/pages/shopping/index';
// ⚠ 命名空间取新导出的纯函数：改动前的版本没有它们 ⇒ 取不到时记 null，
//   这样判别力自证时能看到**每条行为判据各自**的红，而不是只看到一条编译错误。
const parsePlatformPrice = (ShopMod as any).parsePlatformPrice;
const parsePaidPrice = (ShopMod as any).parsePaidPrice;
const ppp = (v: string) => (typeof parsePlatformPrice === 'function' ? parsePlatformPrice(v) : null);
const ppr = (v: string) => (typeof parsePaidPrice === 'function' ? parsePaidPrice(v) : null);
console.log(JSON.stringify({
  hasParse: typeof parsePlatformPrice === 'function' && typeof parsePaidPrice === 'function',
  normal: ppp('京东 2599'),
  noSpace: ppp('京东2599'),
  multiNumbers: ppp('iPhone 15 Pro 256G'),
  priceInMiddle: ppp('京东 2599 到手'),
  thousand: ppp('京东 1,299'),
  decimal: ppp('京东 2599.99'),
  currencyOnly: ppp('¥2599'),
  paidOnly: ppr('2599'),
  paidWithPlatform: ppr('京东 2599'),
  paidMultiNumbers: ppr('iPhone 15 Pro 256G'),
  paidGarbage: ppr('abc'),
  paidZero: ppr('0')
}));
`,
    alias: {
      '@/pages/shopping/index': path.join(SRC, 'pages/shopping/index.tsx')
    },
    plugins: [
      stubPlugin({
        '@tarojs/taro': 'taro',
        '@tarojs/components': 'components',
        react: 'react',
        'react/jsx-runtime': 'jsxruntime',
        '@/services/api': 'api',
        '@/store/language': 'store',
        '@/store/theme': 'store',
        '@/utils/price': 'misc',
        '@/config/partners': 'misc',
        '@/components/EmptyState': 'ui',
        '@/components/PromptModal': 'ui',
        '@/components/DemoDataHint': 'ui',
        '@/components/PartnerEntry': 'ui',
        '@/components/FlowNextSteps': 'ui'
      })
    ]
  });
} catch (err) {
  t('编译求值购物页价格解析', false, String(err && err.stack ? err.stack : err));
}

/* ------------------------------------------------------------------ *
 * 断言
 * ------------------------------------------------------------------ */
if (d) {
  // ── P0-A ──
  const du = d.directionUnit || {};
  t(
    'P0-A 方向判定：无方向值 + 正金额 ⇒ 推断为收入',
    du.noValuePositive && du.noValuePositive.outcome === 'inferred' && du.noValuePositive.kind === 'income',
    JSON.stringify(du.noValuePositive)
  );
  t(
    'P0-A 方向判定：无方向值 + 负金额 ⇒ 推断为支出',
    du.noValueNegative && du.noValueNegative.outcome === 'inferred' && du.noValueNegative.kind === 'expense',
    JSON.stringify(du.noValueNegative)
  );
  t(
    'P0-A 方向判定：判不出（无方向值且金额无正负）⇒ unknown（拒收，不猜）',
    du.noValueZero && du.noValueZero.outcome === 'unknown',
    JSON.stringify(du.noValueZero)
  );
  t(
    'P0-A 方向判定：空白方向值 + 金额无正负 ⇒ unknown（不是默认 expense）',
    du.blankValueZero && du.blankValueZero.outcome === 'unknown',
    JSON.stringify(du.blankValueZero)
  );
  t(
    'P0-A 方向判定：认不出的方向值 ⇒ unknown（不是默认 expense）',
    du.unknownWord && du.unknownWord.outcome === 'unknown',
    JSON.stringify(du.unknownWord)
  );
  t(
    'P0-A 方向判定：「不计收支」/「转账」⇒ neutral（整行跳过）',
    du.neutral && du.neutral.outcome === 'neutral' && du.transfer && du.transfer.outcome === 'neutral',
    JSON.stringify([du.neutral, du.transfer])
  );
  t(
    'P0-A 方向判定：单字「支」⇒ 支出、「收」⇒ 收入（白名单补单字）',
    du.shortExpense && du.shortExpense.kind === 'expense' && du.shortIncome && du.shortIncome.kind === 'income',
    JSON.stringify([du.shortExpense, du.shortIncome])
  );
  t(
    'P0-A 方向判定：「支持」「收藏」**不能**被当成收支方向（单字只认整值相等）',
    du.supportWord && du.supportWord.outcome === 'unknown' && du.collectWord && du.collectWord.outcome === 'unknown',
    JSON.stringify([du.supportWord, du.collectWord])
  );

  t(
    'P0-A 无方向列：负金额 ⇒ 支出、正金额 ⇒ 收入（改前恒等式 ⇒ 全变支出）',
    d.noKindColumn.kinds === 'expense,income',
    JSON.stringify(d.noKindColumn)
  );
  t('P0-A 无方向列：金额绝对值正确', d.noKindColumn.amounts === '12.5,8000', JSON.stringify(d.noKindColumn));
  t('P0-A 无方向列：两行都标成「方向由推断得出」', d.noKindColumn.inferred === 2, JSON.stringify(d.noKindColumn));
  t('P0-A 无方向列：不产生拒收', d.noKindColumn.rejected === 0, JSON.stringify(d.noKindColumn));

  /* ── P2-1（2026-12-08）：无方向列 + 金额全为正 ⇒ 不能默认推成收入 ── */
  t(
    'P2-1 无「收/支」列且金额全为正 ⇒ 判为「方向无从判断」',
    d.noKindAllPositive.kindColumn === false && d.noKindAllPositive.ambiguous === true,
    JSON.stringify(d.noKindAllPositive)
  );
  t(
    'P2-1 默认按支出处理（改前是整批记成收入）',
    d.noKindAllPositive.kinds === 'expense,expense' && d.noKindAllPositive.assumedKind === 'expense',
    JSON.stringify(d.noKindAllPositive)
  );
  t(
    'P2-1 两行标「方向按所选」而不是「推断」',
    d.noKindAllPositive.assumed === 2 && d.noKindAllPositive.inferred === 0,
    JSON.stringify(d.noKindAllPositive)
  );
  t(
    'P2-1 分类列仍然生效（餐饮 ⇒ cat_food，不再落「其他收入」）',
    d.noKindAllPositive.cats === 'cat_food,cat_food' && d.noKindAllPositive.unknown === '',
    JSON.stringify(d.noKindAllPositive)
  );
  t(
    'P2-1 切到「按收入」后两行都变收入，分类落到其他收入（方向一致才匹配）',
    d.noKindAllPositive.overrideKinds === 'income,income' &&
      d.noKindAllPositive.overrideAssumedKind === 'income' &&
      d.noKindAllPositive.wrongDirectionUnmatched === true,
    JSON.stringify(d.noKindAllPositive)
  );
  t(
    'P2-1 有「收/支」列时不受影响（不进入假设分支）',
    d.noKindAllPositive.withKindKindColumn === true &&
      d.noKindAllPositive.withKindAmbiguous === false &&
      d.noKindAllPositive.withKindKinds === 'expense',
    JSON.stringify(d.noKindAllPositive)
  );

  t(
    'P0-A 方向列的值认不出 ⇒ 拒收该行（不是默认 expense）',
    d.unknownKind.count === 0 && d.unknownKind.rejected === 1,
    JSON.stringify(d.unknownKind)
  );
  t(
    'P0-A 「不计收支」行不进任何方向（跳过，不是支出也不是收入）',
    d.neutralKind.count === 0 && d.neutralKind.skipped === 1 && d.neutralKind.rejected === 0,
    JSON.stringify(d.neutralKind)
  );
  t(
    'P0-A 「转账」行不进任何方向',
    d.transferKind.count === 0 && d.transferKind.skipped === 1 && d.transferKind.rejected === 0,
    JSON.stringify(d.transferKind)
  );
  t(
    'P0-A 方向白名单含「支 / 收」（且不算推断）',
    d.shortKind.kinds === 'expense,income' && d.shortKind.inferred === 0,
    JSON.stringify(d.shortKind)
  );

  // ── P0-B ──
  t('P0-B 首次导入解析出 3 条', d.reimportSameBill.firstCount === 3, JSON.stringify(d.reimportSameBill));
  t(
    'P0-B 交易号必须落库（addEntry 存下来了）',
    d.reimportSameBill.storedWithExtId === 3,
    JSON.stringify(d.reimportSameBill)
  );
  t('P0-B 首次导入后本机只有 3 条（没翻倍）', d.reimportSameBill.storedCount === 3, JSON.stringify(d.reimportSameBill));
  t(
    'P0-B 同一份账单导入第二次 ⇒ 全部判为重复、导入 0 条',
    d.reimportSameBill.secondDuplicates === 3 && d.reimportSameBill.secondImported === 0,
    JSON.stringify(d.reimportSameBill)
  );
  t(
    'P0-B 没有交易号的账单：导第二次也必须导入 0 条（条目数不翻倍）',
    d.reimportNoExtId.firstCount === 2 &&
      d.reimportNoExtId.storedCount === 2 &&
      d.reimportNoExtId.secondImported === 0 &&
      d.reimportNoExtId.secondDuplicates === 2,
    JSON.stringify(d.reimportNoExtId)
  );

  // ── P1-1 ──
  t(
    'P1-1 导出 JSON 带回的分类 ⇒ 新设备上条目不整批被拒收',
    d.jsonOnFreshDevice.count === 2 && d.jsonOnFreshDevice.rejected === 0,
    JSON.stringify(d.jsonOnFreshDevice)
  );
  t(
    'P1-1 本机没有的分类被回报出来（页面据此先建出来）',
    d.jsonOnFreshDevice.missing === '宠物',
    JSON.stringify(d.jsonOnFreshDevice)
  );
  t(
    'P1-1 分类 id 正确落位（不是全落到兜底分类）',
    d.jsonOnFreshDevice.cats === 'cat_food,cat_pet',
    JSON.stringify(d.jsonOnFreshDevice)
  );

  // ── P1-2 ──
  t(
    'P1-2 同日同额两笔无交易号 ⇒ 两条都在（不误删真实消费）',
    d.sameAmountNoExtId.count === 2 && d.sameAmountNoExtId.duplicates === 0,
    JSON.stringify(d.sameAmountNoExtId)
  );
  t('P1-2 两笔的备注都在', d.sameAmountNoExtId.notes === '午饭|晚饭', JSON.stringify(d.sameAmountNoExtId));

  // ── P1-6 ──
  t('P1-6 欧洲格式 1.234,50 ⇒ 1234.5（改前是 1.23，错 1000 倍）', d.euroAmount.eu === 1234.5, String(d.euroAmount.eu));
  t('P1-6 欧洲格式绝不能被读成 1.23', d.euroAmount.eu !== 1.23, String(d.euroAmount.eu));
  t('P1-6 欧洲小数 1,23 ⇒ 1.23', d.euroAmount.euDecimal === 1.23, String(d.euroAmount.euDecimal));
  t('P1-6 英式 1,234.50 ⇒ 1234.5', d.euroAmount.en === 1234.5, String(d.euroAmount.en));
  t('P1-6 英式千分位 1,234 ⇒ 1234', d.euroAmount.thousands === 1234, String(d.euroAmount.thousands));
  t(
    'P1-6 歧义的 1.234 ⇒ 拒收（不猜），绝不能变成 1.23',
    d.euroAmount.ambiguous === null,
    String(d.euroAmount.ambiguous)
  );
  t('P1-6 12.30 ⇒ 12.3（普通金额不受影响）', d.euroAmount.plain === 12.3, String(d.euroAmount.plain));
  t(
    'P1-6 账单里的欧洲金额也被正确解析（1234.5，不是 1.23）',
    d.euroAmountInBill.count === 1 && d.euroAmountInBill.amount === 1234.5,
    JSON.stringify(d.euroAmountInBill)
  );

  // ── P1-7 ──
  t(
    'P1-7 CSV 按 categoryId 命中（分类改名后重导不再落到「其他支出」）',
    d.csvByCategoryId.cats === 'cat_food' && d.csvByCategoryId.count === 1,
    JSON.stringify(d.csvByCategoryId)
  );
  t('P1-7 CSV 里的交易号被读出来', d.csvByCategoryId.ext === 'EXT-1', JSON.stringify(d.csvByCategoryId));

  // ── 导出 → 导入闭环 ──
  t('闭环：导出的 CSV 带 externalId 列', d.roundTrip.csvHasExtIdColumn === true, JSON.stringify(d.roundTrip));
  t(
    '闭环：CSV 往返条数与交易号都保住',
    d.roundTrip.csvCount === 2 && d.roundTrip.csvExt === 'EXT-A,EXT-B' && d.roundTrip.csvRejected === 0,
    JSON.stringify(d.roundTrip)
  );
  t(
    '闭环：JSON 往返条数与交易号都保住',
    d.roundTrip.jsonCount === 2 && d.roundTrip.jsonExt === 'EXT-A,EXT-B' && d.roundTrip.jsonRejected === 0,
    JSON.stringify(d.roundTrip)
  );
}

if (page) {
  t(
    'P1-5 确认页真的**列出每一行**（条数 = 将写入的条目数）',
    page.preview.rowCount === page.preview.entryCount && page.preview.entryCount === 3,
    JSON.stringify(page.preview)
  );
  t(
    'P1-5 预览行含日期/方向/金额/分类名',
    page.preview.first === '2026-11-20|支出|¥12.50|餐饮',
    JSON.stringify(page.preview.first)
  );
  t(
    'P1-5 方向靠推断得出的行被单独标出来（第 3 行无「收/支」列 ⇒ 推断）',
    page.preview.inferredFlags === 'NNY',
    JSON.stringify(page.preview.inferredFlags)
  );
  t(
    'P1-5 预览行每行都有金额与分类名（不是 id、不是兜底分类）',
    page.preview.hasAmountForEach === true && page.preview.hasCategoryForEach === true,
    JSON.stringify(page.preview)
  );
  t(
    'P1-5 预览最多列 50 条（页面另行报「共 N 条」）',
    page.previewLimit.limit === 50 && page.previewLimit.rowCount === 50,
    JSON.stringify(page.previewLimit)
  );
  t(
    'P1-1 换设备：本机没有的分类**真的被建出来**并回填新 id',
    page.ensureCategories.created === '宠物|expense' && page.ensureCategories.mapped === 'cat_pet_local',
    JSON.stringify(page.ensureCategories)
  );
  t(
    'P1-1 本机已有同名同向分类 ⇒ 复用，不重复建',
    page.ensureCategoriesReuse.createdCount === 0 && page.ensureCategoriesReuse.mapped === 'cat_pet_local',
    JSON.stringify(page.ensureCategoriesReuse)
  );
}

if (shop) {
  t(
    'P1-3/P1-4 购物页导出了可测的价格解析函数（parsePlatformPrice / parsePaidPrice）',
    shop.hasParse === true,
    '页面没有把价格解析提成可测的纯函数 ⇒ 判据只能靠读源码'
  );
  t(
    'P1-4 「平台 金额」解析正常',
    shop.normal && shop.normal.platform === '京东' && shop.normal.price === 2599,
    JSON.stringify(shop.normal)
  );
  t('P1-4 没有空格也能解析', shop.noSpace && shop.noSpace.price === 2599, JSON.stringify(shop.noSpace));
  t(
    'P1-4 多数字组一律拒收（iPhone 15 Pro 256G 不能被当成 15 元）',
    shop.multiNumbers === null,
    JSON.stringify(shop.multiNumbers)
  );
  t('P1-4 价格必须在串尾', shop.priceInMiddle === null, JSON.stringify(shop.priceInMiddle));
  t('P1-4 千分位 1,299 ⇒ 1299', shop.thousand && shop.thousand.price === 1299, JSON.stringify(shop.thousand));
  t('P1-4 小数 2599.99 ⇒ 2599.99', shop.decimal && shop.decimal.price === 2599.99, JSON.stringify(shop.decimal));
  t('P1-4 只有货币符号没有平台 ⇒ 拒收（强制「平台 金额」两段式）', shop.currencyOnly === null, JSON.stringify(shop.currencyOnly));
  t('P1-3 成交价只填金额也认（平台可省）', shop.paidOnly && shop.paidOnly.price === 2599, JSON.stringify(shop.paidOnly));
  t(
    'P1-3 成交价带平台时平台也记下来',
    shop.paidWithPlatform && shop.paidWithPlatform.platform === '京东' && shop.paidWithPlatform.price === 2599,
    JSON.stringify(shop.paidWithPlatform)
  );
  t(
    'P1-3/P1-4 成交价也拒收多数字组（iPhone 15 Pro 256G 不能记成 15 元）',
    shop.paidMultiNumbers === null,
    JSON.stringify(shop.paidMultiNumbers)
  );
  t('P1-3 非法输入拒收', shop.paidGarbage === null, JSON.stringify(shop.paidGarbage));
  t('P1-3 0 元拒收', shop.paidZero === null, JSON.stringify(shop.paidZero));
}

/* ------------------------------------------------------------------ *
 * D. 接线（读源码；**先滤掉注释** —— 注释里提一句旧写法不算「还在用」）
 * ------------------------------------------------------------------ */
const importPage = stripComments(read('pages/ledgerImport/index.tsx'));
const shopPage = stripComments(read('pages/shopping/index.tsx'));
const ledgerData = stripComments(read('data/ledger.ts'));
const ledgerImport = stripComments(read('utils/ledgerImport.ts'));
const ledgerExport = stripComments(read('utils/ledgerExport.ts'));

// ⚠ 必须**两处**都带（首次写入 + 失败重试）：只数「出现次数」，
//   否则只查「页面里有没有 externalId」⇒ 漏掉其中一条写入路径也照样绿。
const extIdPayloadCount = (importPage.match(/externalId: e\.externalId/g) || []).length;
t(
  'P0-B 导入页写入时带上交易号（首次写入与失败重试**两处**都要带）',
  extIdPayloadCount === 2,
  `写入不带 externalId ⇒ 重复导入全量再写一遍（当前出现 ${extIdPayloadCount} 处，应为 2 处）`
);
t(
  'P0-B 数据层把 externalId 落库',
  ledgerData.includes('...(externalId ? { externalId } : {}),'),
  'addEntry 不落 externalId ⇒ 去重键写盘后就丢了'
);
t(
  'P0-B 导出 CSV 带 externalId 列（换设备/备份恢复后还有稳定的身份键）',
  ledgerExport.includes('externalId') && /id,date,kind,categoryId,categoryName,amount,note,createdAt,externalId/.test(ledgerExport),
  '导出丢掉交易号 ⇒ 只能退回会误删真实消费的去重'
);
t(
  'P0-B 导入侧按交易号去重（首选键是 ext:）',
  ledgerImport.includes('ext:') && ledgerImport.includes('externalId'),
  '去重键'
);
t(
  'P1-1 导入页先把导出带回来的分类建出来（且把 api 层注入进去）',
  importPage.includes('apiLedgerAddCategory') &&
    importPage.includes('missingCategories') &&
    importPage.includes('ensureImportedCategories(result.missingCategories, cats, apiLedgerAddCategory)'),
  '换设备时用户自建分类下的条目会被整批拒收'
);
t(
  'P1-5 确认页用纯函数渲染预览行（日期/方向/金额/分类名）',
  importPage.includes('buildLedgerPreviewRows(phase.result, phase.categories)') &&
    importPage.includes('LEDGER_PREVIEW_LIMIT'),
  '确认页只给总数 ⇒ P0 类错误不可察觉'
);
t(
  'P1-5 方向靠推断/选定得出的行单独标出来',
  importPage.includes('ledgerImport.directionInferred') &&
    importPage.includes('ledgerImport.directionAssumed') &&
    importPage.includes('assumedEntryIds') &&
    importPage.includes('inferred'),
  '推断与「按所选」必须是两种标记（P2-1 后不能混为一谈）'
);
t(
  'P2-1 无方向列时页面给出方向切换（不是只改一行文案）',
  importPage.includes('directionAmbiguous') &&
    importPage.includes('switchDirection') &&
    importPage.includes('ledgerImport.directionExpense'),
  '页面必须让用户选，且能重新解析'
);
t(
  'P1-3 记一笔不再默认取比价最低价',
  !shopPage.includes('Math.min(...prices)'),
  '按最低价记账 ⇒ 用户按贵的那家买时账本少记'
);
t(
  'P1-4 比价不再用「取第一组数字」的正则',
  !shopPage.includes('PRICE_PATTERN') && shopPage.includes('parsePlatformPrice'),
  'PRICE_PATTERN 会把 iPhone 15 当成 15 元'
);
t(
  'P1-3/P1-4 记一笔走「实际成交价」解析',
  shopPage.includes('parsePaidPrice') && shopPage.includes("kind: 'expense'"),
  '成交价解析'
);

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
