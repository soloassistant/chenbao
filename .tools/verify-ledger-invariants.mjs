#!/usr/bin/env node
/**
 * verify-ledger-invariants.mjs —— 记账数据层「分类 / 删除 / 备注」不变量回归。
 *
 * 守的是**用户看得见但很难自查**的几类坏：
 *   ① 分类「删了又回来」：内置分类被删光 ⇒ `ensureCategories` 的「空表 ⇒ 写回默认」
 *      分支被触发 ⇒ 用户删掉的分类全部复活（与 data/ledger.ts 自己的注释承诺相反）。
 *   ② 删除必须写**墓碑**（跨端不复活），不能直接抹掉。
 *   ③ 潜伏 bug：`updateEntry` 的备注**清不掉**（展开顺序问题）。
 *
 * 断言形态：**行为级** —— esbuild 编译 src 源码后在 vm 里真调 data/ledger.ts
 *   （Taro 存储按真实信封契约打桩），不是 grep 源码。
 *
 * 判别力自证：拿改动前的 src 跑本门禁必须 FAIL
 *   （用法：LEDGER_SRC=<改动前的 src 目录> node .tools/verify-ledger-invariants.mjs）。
 *
 * 运行：node .tools/verify-ledger-invariants.mjs [--json]
 * 退出码：0 = 全 PASS；1 = 有 FAIL；2 = harness 自身出错（不是通过）。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEDGER_SRC ? path.resolve(process.env.LEDGER_SRC) : path.join(REPO, 'src');
const asJson = process.argv.includes('--json');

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

/** Taro 存储桩：忠实复刻信封契约（set 写 {data:…}；get 只认带 data 的信封）。 */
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
  // 2026-12-02：账本改按月分片后，数据层要**枚举本机已有的分片键** ⇒ 必须有
  // getStorageInfoSync。真实 Taro H5 的实现就是 Object.keys(localStorage)，
  // 这里如实复刻（桩里少一个 API，断言就会误报「没有墓碑」这类假失败）。
  getStorageInfoSync() { return { keys: Array.from(mem.keys()), currentSize: 0, limitSize: 0 }; }
};
globalThis.__setMemo = (k, v) => { mem.set(k, JSON.stringify({ data: v === undefined ? null : v })); };
export default Taro;
`;

/**
 * 被测模块的导出（追加一段取导出的尾巴）。
 * ⚠️ 用 typeof 取：判别力自证时会拿**改动前**的 src 来跑，那时还没有 isBuiltinCategory ——
 *   直接引用会 ReferenceError（harness 自身出错 ≠ 断言失败）。
 */
const TAIL = `
globalThis.__ledger = {
  DEFAULT_CATEGORIES: typeof DEFAULT_CATEGORIES !== 'undefined' ? DEFAULT_CATEGORIES : [],
  isBuiltinCategory: typeof isBuiltinCategory === 'function' ? isBuiltinCategory : undefined,
  ensureCategories: typeof ensureCategories === 'function' ? ensureCategories : undefined,
  loadCategories: typeof loadCategories === 'function' ? loadCategories : undefined,
  loadEntries: typeof loadEntries === 'function' ? loadEntries : undefined,
  loadRecords: typeof loadRecords === 'function' ? loadRecords : undefined,
  addEntry: typeof addEntry === 'function' ? addEntry : undefined,
  updateEntry: typeof updateEntry === 'function' ? updateEntry : undefined,
  removeEntry: typeof removeEntry === 'function' ? removeEntry : undefined,
  addCategory: typeof addCategory === 'function' ? addCategory : undefined,
  removeCategory: typeof removeCategory === 'function' ? removeCategory : undefined,
  updateCategory: typeof updateCategory === 'function' ? updateCategory : undefined
};
`;

const stubPlugin = {
  name: 'taro-stub',
  setup(b) {
    b.onResolve({ filter: /^@tarojs\/taro$/ }, () => ({ path: 'taro', namespace: 'taro-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'taro-stub' }, () => ({ contents: TARO_STUB, loader: 'js' }));
  }
};

const ledgerPath = path.join(SRC, 'data', 'ledger.ts');
let built;
try {
  built = await esbuild.build({
    stdin: { contents: fs.readFileSync(ledgerPath, 'utf8') + TAIL, loader: 'ts', resolveDir: path.dirname(ledgerPath) },
    bundle: true,
    format: 'iife',
    platform: 'node',
    write: false,
    minify: false,
    treeShaking: false,
    plugins: [stubPlugin]
  });
} catch (e) {
  console.error('[FAIL] esbuild 失败：', e && e.message ? e.message : e);
  process.exit(2);
}
const sandbox = { console, process: { env: { TARO_ENV: 'h5' } } };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(built.outputFiles[0].text, sandbox);
} catch (e) {
  console.error('[FAIL] 求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}
const L = sandbox.__ledger;
if (!L || typeof L.removeCategory !== 'function') {
  console.error('[FAIL] 被测导出未就绪 —— harness 没跑到被测逻辑（harness 问题，不是通过）。');
  process.exit(2);
}

const KEY = { entries: 'ledgerEntries', categories: 'ledger-categories' };
const cats = () => L.DEFAULT_CATEGORIES.map((c) => ({ ...c }));
const seed = (k, v) => sandbox.__setMemo(k, v);
const reset = () => { seed(KEY.categories, cats()); seed(KEY.entries, []); };

/* ① 内置分类不可删除 */
t('内置分类删不掉（removeCategory 返回 false）', () => {
  reset();
  const ok = L.removeCategory('cat_food');
  return ok === false || `returned ${String(ok)}`;
});
t('内置分类删不掉 ⇒ 分类表原样还在', () => {
  reset();
  L.removeCategory('cat_food');
  return L.loadCategories().some((c) => c.id === 'cat_food') || '分类表里没有 cat_food';
});
t('自定义分类仍可删除（不能把功能一起堵死）', () => {
  reset();
  const cat = L.addCategory('测试类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  const ok = L.removeCategory(cat.id);
  return ok === true || `returned ${String(ok)}`;
});

/* ② 删掉的自定义分类不会「复活」 */
t('删掉的自定义分类不会被 ensureCategories 写回来', () => {
  reset();
  const cat = L.addCategory('一次性类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  L.removeCategory(cat.id);
  const after = L.ensureCategories();
  return !after.some((c) => c.id === cat.id) || `复活了: ${after.map((c) => c.id).join(',')}`;
});
t('ensureCategories 不覆盖用户已有的分类（不会把自定义分类抹掉）', () => {
  reset();
  const cat = L.addCategory('保留类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  L.ensureCategories();
  return L.loadCategories().some((c) => c.id === cat.id) || '自定义分类被写掉了';
});
t('分类表永不为空 ⇒「空表 ⇒ 写回默认」的复活路径不可达', () => {
  reset();
  for (const c of L.loadCategories().slice()) L.removeCategory(c.id);
  const left = L.loadCategories();
  const after = L.ensureCategories();
  return left.length > 0 && after.length > 0 || `left=${left.length} after=${after.length}`;
});

/* ③ 内置分类仍可正常记账（防「修成什么都记不了」） */
t('内置分类仍能正常记一笔', () => {
  reset();
  const e = L.addEntry({ amount: 12.5, kind: 'expense', categoryId: 'cat_food' });
  return !!e && e.amount === 12.5 || `addEntry 返回 ${JSON.stringify(e)}`;
});
t('方向不一致仍然拒绝（工资分类不能记成支出）', () => {
  reset();
  const e = L.addEntry({ amount: 100, kind: 'expense', categoryId: 'cat_salary' });
  return e === null || `addEntry 返回 ${JSON.stringify(e)}`;
});

/* ④ 墓碑语义：删除写墓碑，不直接抹掉 */
t('删除后读侧看不到该条', () => {
  reset();
  const e = L.addEntry({ amount: 5, kind: 'expense', categoryId: 'cat_food' });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  return !L.loadEntries().some((x) => x.id === e.id) || '还活着';
});
t('删除写的是墓碑（原始数组留删除标记，不是抹掉）', () => {
  reset();
  const e = L.addEntry({ amount: 5, kind: 'expense', categoryId: 'cat_food' });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  const tomb = L.loadRecords().find((x) => x && x.id === e.id);
  return !!tomb && typeof tomb.deletedAt === 'number' || `没有墓碑: ${JSON.stringify(L.loadRecords())}`;
});

/* ⑤ 备注能清空（改前 `...(note ? {note}:{})` 不覆盖 prev.note ⇒ 清不掉） */
t('备注能被清空（清空后落盘里没有 note）', () => {
  reset();
  const e = L.addEntry({ amount: 8, kind: 'expense', categoryId: 'cat_food', note: '午饭' });
  if (!e) return 'addEntry 返回 null';
  if (!L.updateEntry(e.id, { note: '' })) return 'updateEntry 返回 null';
  const stored = L.loadEntries().find((x) => x.id === e.id);
  if (!stored) return '条目不见了';
  return stored.note === undefined || `note 还是 ${JSON.stringify(stored.note)}`;
});
t('备注不被清空时照旧保留', () => {
  reset();
  const e = L.addEntry({ amount: 8, kind: 'expense', categoryId: 'cat_food', note: '午饭' });
  if (!e) return 'addEntry 返回 null';
  L.updateEntry(e.id, { amount: 9 });
  const stored = L.loadEntries().find((x) => x.id === e.id);
  return stored && stored.note === '午饭' || `note=${JSON.stringify(stored && stored.note)}`;
});

/* ⑥ 分类改名 / 换图标（2026-12-02 第四轮）：只对**自建分类**开放 */
t('内置分类不可改名（它的名字是冲突摘要的事实源）', () => {
  reset();
  const ok = L.updateCategory('cat_food', { name: '我的一日三餐' });
  if (ok !== null) return `返回了 ${JSON.stringify(ok)}`;
  const still = L.loadCategories().find((c) => c.id === 'cat_food');
  return still && still.name === '餐饮' || `名字变成了 ${still && still.name}`;
});
t('内置分类不可换图标', () => {
  reset();
  return L.updateCategory('cat_food', { icon: '🍚' }) === null || '内置分类被换掉了图标';
});
t('自建分类可以改名', () => {
  reset();
  const cat = L.addCategory('原始名', 'expense');
  if (!cat) return 'addCategory 返回 null';
  const updated = L.updateCategory(cat.id, { name: '新名字' });
  if (!updated) return 'updateCategory 返回 null';
  const stored = L.loadCategories().find((c) => c.id === cat.id);
  return stored && stored.name === '新名字' || `落库名字=${stored && stored.name}`;
});
t('改名后分类 id 不变（历史账目的 categoryId 仍然指向它）', () => {
  reset();
  const cat = L.addCategory('原始名', 'expense');
  if (!cat) return 'addCategory 返回 null';
  L.updateCategory(cat.id, { name: '新名字' });
  const stored = L.loadCategories().find((c) => c.id === cat.id);
  return stored && stored.id === cat.id || `id 变成了 ${stored && stored.id}`;
});
t('改名后方向不变（分类仍属于原来那一侧）', () => {
  reset();
  const cat = L.addCategory('收入类', 'income');
  if (!cat) return 'addCategory 返回 null';
  const updated = L.updateCategory(cat.id, { name: '改成支出名' });
  return updated && updated.kind === 'income' || `kind=${updated && updated.kind}`;
});
t('同向重名被拒（防手滑建出两个「餐饮」）', () => {
  reset();
  const cat = L.addCategory('测试类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  const dup = L.addCategory('重复类', 'expense');
  if (!dup) return '第二个 addCategory 返回 null';
  return L.updateCategory(cat.id, { name: '重复类' }) === null || '重名被放行了';
});
t('空名被拒', () => {
  reset();
  const cat = L.addCategory('测试类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  return L.updateCategory(cat.id, { name: '   ' }) === null || '空名被放行';
});
t('名字截断到 8 字（与 addCategory 同一口径）', () => {
  reset();
  const cat = L.addCategory('测试类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  L.updateCategory(cat.id, { name: '一二三四五六七八九十' });
  const stored = L.loadCategories().find((c) => c.id === cat.id);
  return stored && stored.name.length === 8 || `长度=${stored && stored.name.length}`;
});
t('可以换图标', () => {
  reset();
  const cat = L.addCategory('测试类', 'expense');
  if (!cat) return 'addCategory 返回 null';
  const updated = L.updateCategory(cat.id, { icon: '🍚' });
  return updated && updated.icon === '🍚' || `icon=${updated && updated.icon}`;
});
t('不存在的分类 id 被拒', () => {
  reset();
  return L.updateCategory('cat-not-exist', { name: 'X' }) === null || '不存在的分类被改了';
});

const failed = cases.filter((c) => !c.ok);
if (asJson) {
  console.log(JSON.stringify({ total: cases.length, failed: failed.length, cases }, null, 2));
} else {
  for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  —— ${c.detail}`}`);
  console.log(`\n${cases.length - failed.length}/${cases.length} 通过`);
}
process.exit(failed.length > 0 ? 1 : 0);
