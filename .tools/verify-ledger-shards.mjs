#!/usr/bin/env node
/**
 * verify-ledger-shards.mjs — 记账账本**按月分片**的行为级门禁（2026-12-02）。
 *
 * 为什么要有这个门禁：账本从「一个 `ledgerEntries` 键」改成「一个月一个
 * `ledgerEntries#YYYY-MM` 键」是一次**存储布局**改动，而布局改错不会立刻报错 ——
 *   · 分片键没被同步层认领 ⇒ 看起来同步正常，实际永远单向（又一次静默分叉）；
 *   · 跨月改日期时条目没搬 ⇒ 同一条 id 出现在两个月里（看起来像重复账）；
 *   · 墓碑没跟着条目走 ⇒ 另一台设备合并时拿不到删除记录 ⇒ **删除复活**；
 *   · 旧单键不迁移 ⇒ 老用户的账本凭空消失。
 * 这几条都只能靠**行为级断言**钉住，源码级 grep 抓不到。
 *
 * 三段：
 *   A. 数据层：写哪个月、跨月搬条目、墓碑归属、旧键迁移、空分片删键
 *   B. 键族：前缀 / 基键 / 归属判定（同步层与数据层共用同一份口径）
 *   C. 同步层端到端：本地分片键**真的上云**、云端分片键**真的拉回本机**、旧单键不再上行
 *
 * 用法：node .tools/verify-ledger-shards.mjs [--json]
 * 退出码：0 = 全通过；1 = 有失败；2 = 环境缺失
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.resolve(process.env.LEDGER_SHARDS_SRC || path.join(REPO, 'src'));
const STUBS = path.join(REPO, '.tools', 'stubs');
const require = createRequire(path.join(REPO, 'package.json'));
const asJson = process.argv.includes('--json');

const cases = [];
/**
 * 记一条断言。
 *
 * `ok` 可以是布尔，也可以是**函数**（返回 true = 通过；返回字符串 = 失败原因；
 * 抛错 = 失败，异常信息即原因）。两种写法在本文件里都用到：数据层断言写成函数
 * （要“先做一步再断言”），同步层断言写成布尔 + 明细。
 */
const t = (name, ok, detail) => {
  let value = ok;
  let det = detail;
  if (typeof ok === 'function') {
    try {
      value = ok();
    } catch (e) {
      value = false;
      det = det || String(e && e.message ? e.message : e);
    }
    if (value === true) det = det || '';
    // 返回字符串 = 失败原因。改前这里把字符串原样留在 value 里、detail 留空 ⇒
    // 失败只打印断言名、**看不到为什么**（本文件新增的 9 条都是这种写法）。
    else if (typeof value === 'string') {
      det = det || value;
      value = false;
    } else {
      det = det || String(value);
      value = false;
    }
  }
  cases.push({ name, ok: value === true, detail: String(det ?? '') });
};

/* ------------------------------------------------------------------ *
 * A. 数据层：按月分片的读写行为
 * ------------------------------------------------------------------ */

/** Taro 存储桩：忠实复刻信封契约 + 键枚举（真实 Taro H5 有 getStorageInfoSync）。 */
const TARO_STUB = `
const mem = new Map();
const Taro = {
  getStorageSync(k) {
    if (!mem.has(k)) return '';
    const item = JSON.parse(mem.get(k));
    if (item && typeof item === 'object' && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, 'data')) return item.data;
    return item;
  },
  setStorageSync(k, v) {
    // 2026-12-03：写失败注入（配额满/存储异常）—— 跨分片搬条目的失败路径必须能被验
    if (globalThis.__failWriteKey && k === globalThis.__failWriteKey) throw new Error('quota exceeded');
    mem.set(k, JSON.stringify({ data: v === undefined ? null : v }));
  },
  removeStorageSync(k) { mem.delete(k); },
  clearStorageSync() { mem.clear(); },
  getStorageInfoSync() { return { keys: Array.from(mem.keys()), currentSize: 0, limitSize: 0 }; }
};
globalThis.__setMemo = (k, v) => { mem.set(k, JSON.stringify({ data: v === undefined ? null : v })); };
globalThis.__delMemo = (k) => { mem.delete(k); };
globalThis.__keys = () => Array.from(mem.keys());
globalThis.__getMemo = (k) => { const raw = mem.get(k); if (!raw) return undefined; const o = JSON.parse(raw); return o && typeof o === 'object' && 'data' in o ? o.data : o; };
export default Taro;
`;

const LEDGER_TAIL = `
globalThis.__ledger = {
  loadEntries: typeof loadEntries !== 'undefined' ? loadEntries : undefined,
  loadRecords: typeof loadRecords !== 'undefined' ? loadRecords : undefined,
  addEntry: typeof addEntry !== 'undefined' ? addEntry : undefined,
  updateEntry: typeof updateEntry !== 'undefined' ? updateEntry : undefined,
  removeEntry: typeof removeEntry !== 'undefined' ? removeEntry : undefined,
  ensureCategories: typeof ensureCategories !== 'undefined' ? ensureCategories : undefined,
  DEFAULT_CATEGORIES: typeof DEFAULT_CATEGORIES !== 'undefined' ? DEFAULT_CATEGORIES : [],
  pruneLedgerTombstones: typeof pruneLedgerTombstones !== 'undefined' ? pruneLedgerTombstones : undefined,
  LEDGER_TOMBSTONE_TTL_MS: typeof LEDGER_TOMBSTONE_TTL_MS !== 'undefined' ? LEDGER_TOMBSTONE_TTL_MS : undefined
};
`;

const stubPlugin = {
  name: 'taro-stub',
  setup(b) {
    b.onResolve({ filter: /^@tarojs\/taro$/ }, () => ({ path: 'taro', namespace: 'taro-stub' }));
    b.onLoad({ filter: /.*/, namespace: 'taro-stub' }, () => ({ contents: TARO_STUB, loader: 'js' }));
  }
};

async function compileLedger() {
  const ledgerPath = path.join(SRC, 'data', 'ledger.ts');
  const built = await esbuild.build({
    stdin: {
      contents: fs.readFileSync(ledgerPath, 'utf8') + LEDGER_TAIL,
      loader: 'ts',
      resolveDir: path.dirname(ledgerPath)
    },
    bundle: true,
    format: 'iife',
    platform: 'node',
    write: false,
    minify: false,
    treeShaking: false,
    plugins: [stubPlugin]
  });
  const sandbox = { console: { log: () => {}, warn: () => {}, error: () => {} }, process: { env: { TARO_ENV: 'h5' } } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox);
  return sandbox;
}

/**
 * 单独编译 utils/ledgerInput.ts —— 2026-12-03 的「备注清空」缺陷就在这里：
 * 数据层修好了，入口把空 note 吞掉 ⇒ 产品路径上仍然清不掉。必须能脱离页面验。
 */
async function compileInput() {
  const p = path.join(SRC, 'utils', 'ledgerInput.ts');
  const built = await esbuild.build({
    stdin: {
      contents: fs.readFileSync(p, 'utf8') + '\nglobalThis.__input = { buildLedgerEntryPatch, buildLedgerEntryPayload };',
      loader: 'ts',
      resolveDir: path.dirname(p)
    },
    bundle: true,
    format: 'iife',
    platform: 'node',
    write: false,
    minify: false,
    treeShaking: false
  });
  const sb = { console: { log: () => {}, warn: () => {}, error: () => {} }, process: { env: {} } };
  sb.globalThis = sb;
  vm.createContext(sb);
  vm.runInContext(built.outputFiles[0].text, sb);
  return sb.__input;
}

const LEGACY_KEY = 'ledgerEntries';
const CATS_KEY = 'ledger-categories';
const month = (ym) => `ledgerEntries#${ym}`;

let sandbox = null;
let L = null;
let IN = null;
try {
  sandbox = await compileLedger();
  L = sandbox.__ledger;
  IN = await compileInput();
} catch (e) {
  console.error('[FAIL] 数据层求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}
if (!L || typeof L.addEntry !== 'function' || !IN || typeof IN.buildLedgerEntryPatch !== 'function') {
  console.error('[FAIL] 被测导出未就绪 —— harness 没跑到被测逻辑（harness 问题，不是通过）。');
  process.exit(2);
}

const seed = (k, v) => sandbox.__setMemo(k, v);
const get = (k) => sandbox.__getMemo(k);
const keys = () => sandbox.__keys();
/** 让某个键的写入抛错（模拟配额满/存储异常）；传 null 恢复 */
const failWrite = (k) => { sandbox.__failWriteKey = k; };
const resetLedger = () => {
  for (const k of keys()) sandbox.__delMemo(k);
  seed(CATS_KEY, L.DEFAULT_CATEGORIES.map((c) => ({ ...c })));
};

const MONTH_NOW = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
})();
const MONTH_PREV = (() => {
  const d = new Date();
  const m = d.getMonth() === 0 ? 12 : d.getMonth();
  const y = d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear();
  return `${y}-${String(m).padStart(2, '0')}`;
})();
const dayIn = (ym, day) => `${ym}-${String(day).padStart(2, '0')}`;

/* ① 新增只写当月分片 */
t('新增一笔只写在「发生日所属月份」的分片里', () => {
  resetLedger();
  const e = L.addEntry({ amount: 12.5, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 3) });
  if (!e) return 'addEntry 返回 null';
  const shard = get(month(MONTH_NOW));
  return (Array.isArray(shard) && shard.length === 1 && shard[0].id === e.id)
    || `分片内容=${JSON.stringify(shard)}`;
});

t('新增一笔**不写**旧的单键（否则 512KB 的老问题原封不动）', () => {
  resetLedger();
  L.addEntry({ amount: 12.5, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 3) });
  return get(LEGACY_KEY) === undefined || `旧键里还有 ${JSON.stringify(get(LEGACY_KEY))}`;
});

/* ② 跨月补记写进那个月 */
t('补记上个月的账 ⇒ 写进上个月的分片（不是当月）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 28) });
  if (!e) return 'addEntry 返回 null';
  const prev = get(month(MONTH_PREV));
  const now = get(month(MONTH_NOW));
  return (Array.isArray(prev) && prev.length === 1 && (!now || now.length === 0))
    || `上月=${JSON.stringify(prev)} 当月=${JSON.stringify(now)}`;
});

/* ③ 跨月改日期 ⇒ 条目搬家，不重复 */
t('把一笔账的日期改到上个月 ⇒ 条目从本月分片搬到上月分片', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  const moved = L.updateEntry(e.id, { date: dayIn(MONTH_PREV, 28) });
  if (!moved) return 'updateEntry 返回 null';
  const prev = get(month(MONTH_PREV)) || [];
  const now = get(month(MONTH_NOW)) || [];
  return (prev.filter((x) => x.id === e.id).length === 1 && now.filter((x) => x.id === e.id).length === 0)
    || `上月=${JSON.stringify(prev)} 本月=${JSON.stringify(now)}`;
});

t('搬过月之后读侧仍然只有一条（不会变成重复账）', () => {
  const all = L.loadEntries().filter((x) => x.amount === 30);
  return all.length === 1 || `读到 ${all.length} 条`;
});

/* ④ 墓碑跟着条目走（跨设备删除不能复活） */
t('删除写的是墓碑（不是抹掉）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  const shard = get(month(MONTH_NOW)) || [];
  return shard.some((x) => x && x.id === e.id && typeof x.deletedAt === 'number')
    || `分片里没有墓碑：${JSON.stringify(shard)}`;
});

t('墓碑留在**同一个月分片**里（另一端按分片取并集才拿得到它）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 9) });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  const prev = get(month(MONTH_PREV)) || [];
  const now = get(month(MONTH_NOW)) || [];
  return (prev.some((x) => x && x.id === e.id && x.deletedAt) && !(now || []).some((x) => x && x.id === e.id))
    || `上月=${JSON.stringify(prev)} 本月=${JSON.stringify(now)}`;
});

t('墓碑带 date（分片归属靠它；没有它就不知道该放哪个月）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 9) });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  const tomb = (get(month(MONTH_PREV)) || []).find((x) => x && x.id === e.id);
  return !!(tomb && tomb.date === dayIn(MONTH_PREV, 9)) || `墓碑=${JSON.stringify(tomb)}`;
});

t('删除后读侧看不到这条（读侧过滤墓碑）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  L.removeEntry(e.id);
  return !L.loadEntries().some((x) => x.id === e.id) || '墓碑漏进读侧了';
});

/* ⑤ 旧单键迁移 */
t('旧单键里的账会被迁移成分片（老用户不能凭空丢账）', () => {
  resetLedger();
  seed(LEGACY_KEY, [
    { id: 'old-1', amount: 11, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 5), createdAt: '2026-01-01T00:00:00.000Z' },
    { id: 'old-2', amount: 22, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 6), createdAt: '2026-01-02T00:00:00.000Z' }
  ]);
  const entries = L.loadEntries();
  const ids = entries.map((e) => e.id).sort();
  return (ids.includes('old-1') && ids.includes('old-2')) || `读到 ${JSON.stringify(ids)}`;
});

t('迁移后旧单键被删掉（否则它会一直触发 512KB 跳过提示）', () => {
  resetLedger();
  seed(LEGACY_KEY, [
    { id: 'old-1', amount: 11, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 5), createdAt: '2026-01-01T00:00:00.000Z' }
  ]);
  L.loadEntries();
  return get(LEGACY_KEY) === undefined || `旧键还在：${JSON.stringify(get(LEGACY_KEY))}`;
});

t('迁移是按月份分桶的（旧条目进自己的月份，不是全塞当月）', () => {
  resetLedger();
  seed(LEGACY_KEY, [
    { id: 'old-1', amount: 11, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 5), createdAt: '2026-01-01T00:00:00.000Z' }
  ]);
  L.loadEntries();
  const prev = get(month(MONTH_PREV)) || [];
  const now = get(month(MONTH_NOW)) || [];
  return (prev.some((x) => x.id === 'old-1') && !(now || []).some((x) => x.id === 'old-1'))
    || `上月=${JSON.stringify(prev)} 本月=${JSON.stringify(now)}`;
});

t('迁移幂等：再读一次不会凭空多出条目', () => {
  resetLedger();
  seed(LEGACY_KEY, [
    { id: 'old-1', amount: 11, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_PREV, 5), createdAt: '2026-01-01T00:00:00.000Z' }
  ]);
  L.loadEntries();
  const once = L.loadEntries().length;
  const twice = L.loadEntries().length;
  return once === 1 && twice === 1 || `第一次 ${once} 条 / 第二次 ${twice} 条`;
});

t('迁移时**分片里已有的 id 优先**（不拿旧数据盖掉用户改过的）', () => {
  resetLedger();
  seed(month(MONTH_NOW), [
    { id: 'same', amount: 999, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 2), createdAt: '2026-01-01T00:00:00.000Z' }
  ]);
  seed(LEGACY_KEY, [
    { id: 'same', amount: 11, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 2), createdAt: '2026-01-01T00:00:00.000Z' }
  ]);
  const e = L.loadEntries().find((x) => x.id === 'same');
  return !!e && e.amount === 999 || `金额=${e && e.amount}`;
});

/* ⑥ 空分片不留空键 */
t('条目搬走后原分片不留空键（空键在云端会被当成「这个月删空了」的信号）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  const moved = L.updateEntry(e.id, { date: dayIn(MONTH_PREV, 5) });
  if (!moved) return 'updateEntry 返回 null';
  const now = get(month(MONTH_NOW));
  return now === undefined || `本月分片还在：${JSON.stringify(now)}`;
});

t('删掉的条目留下**墓碑**而不是空分片（墓碑要跟着条目走，否则删除会复活）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  const shard = get(month(MONTH_NOW)) || [];
  return (shard.length === 1 && shard[0].id === e.id && typeof shard[0].deletedAt === 'number')
    || `分片=${JSON.stringify(shard)}`;
});

/* 2026-12-03：失败路径 + 编辑能力（这批修的都是「页面不报错但账是错的/丢的」） */

t('跨月搬条目时**新分片写失败** ⇒ 账目不丢（改前是先删旧片，失败即消失）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 40, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  failWrite(month(MONTH_PREV));
  const moved = L.updateEntry(e.id, { date: dayIn(MONTH_PREV, 5) });
  failWrite(null);
  const stillThere = L.loadEntries().some((x) => x.id === e.id);
  return (moved === null && stillThere) || `moved=${moved === null ? 'null' : 'ok'} 还在=${stillThere}`;
});

t('跨月搬条目时**旧分片清理失败** ⇒ 读侧仍只有一条（按 id 去重，不重复计账）', () => {
  resetLedger();
  // 旧分片里多放一条：否则搬走唯一那条时 writeShard 走的是 removeRaw（不经过 setStorageSync），
  // 注入的写失败根本不会触发 —— 这条断言就变成了假绿。
  const other = L.addEntry({ amount: 10, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 2) });
  const e = L.addEntry({ amount: 40, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!other || !e) return 'addEntry 返回 null';
  failWrite(month(MONTH_NOW));
  const moved = L.updateEntry(e.id, { date: dayIn(MONTH_PREV, 5) });
  failWrite(null);
  const visible = L.loadEntries().filter((x) => x.id === e.id);
  return (!!moved && visible.length === 1 && visible[0].date === dayIn(MONTH_PREV, 5))
    || `moved=${!!moved} 读侧条数=${visible.length} date=${visible[0] && visible[0].date}`;
});

t('编辑可以改收支方向（支出 → 收入），分类跟着换', () => {
  resetLedger();
  const e = L.addEntry({ amount: 88, kind: 'expense', categoryId: 'cat_food', note: '记错了', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  const u = L.updateEntry(e.id, { kind: 'income', categoryId: 'cat_salary' });
  if (!u) return 'updateEntry 返回 null（方向仍不能改）';
  const reread = L.loadEntries().find((x) => x.id === e.id);
  return (u.kind === 'income' && u.categoryId === 'cat_salary' && u.note === '记错了' && reread && reread.kind === 'income')
    || `kind=${u.kind} cat=${u.categoryId} note=${u.note} reread=${reread && reread.kind}`;
});

t('方向与分类不同向 ⇒ 拒绝写入（不产生收支错位的账）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 20, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  const u = L.updateEntry(e.id, { kind: 'income', categoryId: 'cat_food' });
  const after = L.loadEntries().find((x) => x.id === e.id);
  return (u === null && after && after.kind === 'expense') || `u=${u === null ? 'null' : 'ok'} kind=${after && after.kind}`;
});

t('清空备注：走 buildLedgerEntryPatch 也能真的清掉（改前入口把空串吞了）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 25, kind: 'expense', categoryId: 'cat_food', note: '午饭', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  const r = IN.buildLedgerEntryPatch({ amount: '25', kind: 'expense', categoryId: 'cat_food', note: '', date: '' }, e.date);
  if (!r.ok) return 'patch 构造失败';
  const u = L.updateEntry(e.id, r.patch);
  if (!u) return 'updateEntry 返回 null';
  return u.note === undefined || `备注还在：${u.note}`;
});

t('1.005 元落库为 1.01（改前 1.00，少 1 分）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 1.005, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  return (!!e && e.amount === 1.01) || `amount=${e && e.amount}`;
});

t('录入载荷同样取整到分（builder 与数据层同一口径）', () => {
  const r = IN.buildLedgerEntryPayload({ amount: '1.005', kind: 'expense', categoryId: 'cat_food' }, dayIn(MONTH_NOW, 5));
  return (r.ok && r.payload.amount === 1.01) || `amount=${r.ok ? r.payload.amount : 'failed'}`;
});

t('历史分类被删的旧账仍可改金额（不因分类缺失被锁死）', () => {
  // updateEntry 只在「分类/方向被改动」时校验分类存在性；
  // 若改成无条件校验，分类一旦被删，那条旧账连金额都改不了（用户只能删掉重记）。
  resetLedger();
  seed(month(MONTH_NOW), [{
    id: 'lg_legacy',
    amount: 10,
    kind: 'expense',
    categoryId: 'cat_deleted_long_ago',
    date: dayIn(MONTH_NOW, 5),
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: 1
  }]);
  const u = L.updateEntry('lg_legacy', { amount: 15 });
  return (!!u && u.amount === 15) || `u=${JSON.stringify(u)}`;
});

/* 墓碑清理（2026-12-03，参照 Cassandra gc_grace：墓碑必须有宽限期） */
const PRUNE_NOW = Date.parse('2026-12-03T12:00:00+08:00');
const DAY = 24 * 60 * 60 * 1000;
const seedTombstone = (id, deletedAt) => ({
  id, deletedAt, date: dayIn(MONTH_NOW, 5)
});

t('过期墓碑（>90 天）且本机确认过同步 ⇒ 清掉，活条目不动', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 3) });
  if (!e) return 'addEntry 返回 null';
  seed(month(MONTH_NOW), [seedTombstone('dead', PRUNE_NOW - 91 * DAY), e]);
  const dropped = L.pruneLedgerTombstones(PRUNE_NOW, () => PRUNE_NOW);
  const shard = get(month(MONTH_NOW)) || [];
  return (dropped === 1 && shard.length === 1 && shard[0].id === e.id)
    || `dropped=${dropped} 片内=${JSON.stringify(shard.map((r) => r.id))}`;
});

t('过期墓碑但**没确认过同步** ⇒ 宁可留着（安全闸）', () => {
  resetLedger();
  seed(month(MONTH_NOW), [seedTombstone('dead', PRUNE_NOW - 200 * DAY)]);
  const dropped = L.pruneLedgerTombstones(PRUNE_NOW, () => PRUNE_NOW - 300 * DAY);
  const shard = get(month(MONTH_NOW)) || [];
  return (dropped === 0 && shard.length === 1 && typeof shard[0].deletedAt === 'number')
    || `dropped=${dropped} 片内=${JSON.stringify(shard)}`;
});

t('墓碑未过期 ⇒ 不清（90 天窗口）', () => {
  resetLedger();
  seed(month(MONTH_NOW), [seedTombstone('fresh', PRUNE_NOW - 89 * DAY)]);
  const dropped = L.pruneLedgerTombstones(PRUNE_NOW, () => PRUNE_NOW);
  const shard = get(month(MONTH_NOW)) || [];
  return (dropped === 0 && shard.length === 1) || `dropped=${dropped} 片内=${shard.length}`;
});

t('页面路径：分类被删的旧账，原样带 categoryId 也能改金额', () => {
  // 审计 B：页面编辑时每次都把 categoryId 一起提交。改前「带了就校验」⇒
  // 分类在另一台设备被删后，这条旧账改金额永远是「保存失败」。
  resetLedger();
  seed(month(MONTH_NOW), [{
    id: 'lg_ghost',
    amount: 10,
    kind: 'expense',
    categoryId: 'cat_deleted_long_ago',
    date: dayIn(MONTH_NOW, 5),
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: 1
  }]);
  const u = L.updateEntry('lg_ghost', {
    amount: 15,
    kind: 'expense',
    categoryId: 'cat_deleted_long_ago',
    note: ''
  });
  return (!!u && u.amount === 15) || `u=${JSON.stringify(u)}`;
});

t('同 id 残留在两个分片时，删除要给**每一片**都写墓碑', () => {
  // 审计 C：跨片搬移失败会留下两份。只墓碑第一片的话，另一片的活副本会随同步传出去，
  // 老客户端（没有读侧去重）会看到这条「复活」。
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  seed(month(MONTH_PREV), [{ ...e, date: dayIn(MONTH_PREV, 5) }]);
  const ok = L.removeEntry(e.id);
  const liveNow = (get(month(MONTH_NOW)) || []).filter((r) => r.id === e.id && typeof r.deletedAt !== 'number').length;
  const livePrev = (get(month(MONTH_PREV)) || []).filter((r) => r.id === e.id && typeof r.deletedAt !== 'number').length;
  const visible = L.loadEntries().filter((x) => x.id === e.id).length;
  return (ok === true && liveNow === 0 && livePrev === 0 && visible === 0)
    || `ok=${ok} 本月活=${liveNow} 上月活=${livePrev} 读侧=${visible}`;
});

t('同 id 的墓碑压过条目（与云端「删除胜过更新」同一口径，防复活）', () => {
  resetLedger();
  const e = L.addEntry({ amount: 30, kind: 'expense', categoryId: 'cat_food', date: dayIn(MONTH_NOW, 5) });
  if (!e) return 'addEntry 返回 null';
  L.removeEntry(e.id);
  // 手动把一条同 id 的「活条目」塞进另一个分片 —— 模拟另一端留下的旧副本（且时间戳更新）
  seed(month(MONTH_PREV), [{ ...e, updatedAt: (e.updatedAt || 0) + 9999 }]);
  const alive = L.loadEntries().some((x) => x.id === e.id);
  return alive === false || '墓碑被时间戳更新的旧副本盖掉了（删除会复活）';
});

/* ------------------------------------------------------------------ *
 * B. 键族：同步层与数据层共用的口径
 * ------------------------------------------------------------------ */
async function compileFamily() {
  const p = path.join(SRC, 'utils', 'syncKeyFamily.ts');
  const built = await esbuild.build({
    entryPoints: [p],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    write: false,
    logLevel: 'silent'
  });
  const mod = { exports: {} };
  new Function('module', 'exports', built.outputFiles[0].text)(mod, mod.exports);
  return mod.exports;
}

let FAM = null;
try {
  FAM = await compileFamily();
} catch (e) {
  console.error('[FAIL] 键族模块求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}

t('键族：分片键属于某个族（同步层据此认领它）', () => {
  return FAM.isSyncKeyFamily('ledgerEntries#2026-12') === true || '不是族成员';
});
t('键族：旧的单键**不是**族成员（它不再参与同步）', () => {
  return FAM.isSyncKeyFamily('ledgerEntries') === false || '旧单键被当成分片了';
});
t('键族：分片键归一化到基键（占位值/合并规则/摘要都按基键取）', () => {
  return FAM.syncKeyFamilyBase('ledgerEntries#2026-12') === 'ledgerEntries'
    || `base=${FAM.syncKeyFamilyBase('ledgerEntries#2026-12')}`;
});
t('键族：后缀是月份（冲突提示里显示「记账条目（2026-12）」）', () => {
  return FAM.syncKeyFamilySuffix('ledgerEntries#2026-12') === '2026-12'
    || `suffix=${FAM.syncKeyFamilySuffix('ledgerEntries#2026-12')}`;
});
t('键族：数据层用的前缀 == 同步层登记的前缀（两处各写一份必然漂移）', () => {
  const shardSrc = fs.readFileSync(path.join(SRC, 'data', 'ledgerShards.ts'), 'utf8');
  const usesShared = /syncKeyFamily/.test(shardSrc);
  const prefix = FAM.SYNC_KEY_FAMILIES[0].prefix;
  const dataPrefix = /LEDGER_SHARD_PREFIX\s*=\s*SYNC_KEY_FAMILIES\[0\]\.prefix/.test(shardSrc);
  return (usesShared && dataPrefix && prefix === 'ledgerEntries#')
    || `usesShared=${usesShared} dataPrefix=${dataPrefix} prefix=${prefix}`;
});

/* ------------------------------------------------------------------ *
 * C. 同步层端到端：分片键真的上行/下行
 * ------------------------------------------------------------------ */
const cloudStubPlugin = {
  name: 'cloud-stub',
  setup(b) {
    b.onResolve({ filter: /^\.\/cloudAuth$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-auth.cjs') }));
    b.onResolve({ filter: /^\.\/cloudDb$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-db.cjs') }));
  }
};

async function compileCloud() {
  const built = await esbuild.build({
    entryPoints: [path.join(SRC, 'services', 'cloudSync.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    alias: { '@tarojs/taro': path.join(STUBS, 'stub-taro-storage.cjs'), '@': path.join(SRC) },
    define: { 'process.env.TARO_ENV': JSON.stringify('h5') },
    plugins: [cloudStubPlugin],
    logLevel: 'silent'
  });
  return built.outputFiles[0].text;
}

let cloudText = '';
try {
  cloudText = await compileCloud();
} catch (e) {
  console.error('[FAIL] cloudSync 编译失败：', e && e.message ? e.message : e);
  process.exit(2);
}

function makeDevice(db, owner) {
  const store = new Map();
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require,
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
    process,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Date,
    Promise,
    JSON,
    Math,
    AbortController,
    __STORE__: store,
    __CLOUD_DB__: db,
    __CLOUD_SESSION__: { user: { id: owner } },
    window: {
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
        get length() { return store.size; },
        key: (i) => Array.from(store.keys())[i] ?? null
      },
      addEventListener: () => {}
    },
    document: { visibilityState: 'visible' }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(cloudText, sandbox, { filename: 'device-cloudSync.ts' });
  const mod = sandbox.module.exports;
  return {
    mod,
    seed(key, value) { store.set(key, JSON.stringify({ data: value })); },
    read(key) {
      const raw = store.get(key);
      if (!raw) return undefined;
      const o = JSON.parse(raw);
      return o && typeof o === 'object' && 'data' in o ? o.data : o;
    },
    setMeta(map) {
      store.set('cloud-sync-meta:' + owner, JSON.stringify(map));
    }
  };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const SHARD = 'ledgerEntries#2026-12';

/** 剥掉注释（源码级判据必须先滤注释，否则被注释掉的代码也会被当成真代码）。 */
function stripComments(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

try {
  const db = { rows: {}, calls: [] };
  const A = makeDevice(db, 'A');
  await A.mod.initCloudSync();
  A.seed(SHARD, [{ id: 's1', amount: 12, kind: 'expense', categoryId: 'cat_food', date: '2026-12-03', createdAt: '2026-12-03T00:00:00.000Z', updatedAt: 1000 }]);
  A.setMeta({ [SHARD]: 1000 });
  await A.mod.syncNow([SHARD]);
  await tick(20);

  t('本地分片键**真的上云**（不是只有本地有 ⇒ 跨设备看不到）', () => {
    const row = (db.rows.A || {})[SHARD];
    return !!(row && Array.isArray(row.value) && row.value.length === 1)
      || `云端行=${JSON.stringify((db.rows.A || {})[SHARD])}`;
  });

  t('旧的单键**不再上行**（否则那个超大键会一直触发 512KB 跳过提示）', () => {
    const rows = Object.keys(db.rows.A || {});
    return !rows.includes('ledgerEntries') || `云端仍有旧键：${rows.join(',')}`;
  });

  // B 端拉取：云端有分片键 ⇒ 本机出现
  const B = makeDevice(db, 'A');
  await B.mod.initCloudSync();
  await tick(40);
  t('云端分片键**能拉回另一台设备**（分片不是只写不读）', () => {
    const v = B.read(SHARD);
    return (Array.isArray(v) && v.length === 1 && v[0].id === 's1')
      || `B 端读到 ${JSON.stringify(v)}`;
  });

  t('分片键的条目级合并规则取基键的（否则两台设备会互相抹掉条目）', () => {
    const specSrc = fs.readFileSync(path.join(SRC, 'services', 'cloudSync.ts'), 'utf8');
    return /mergeSpecFor\(key\)/.test(specSrc) && /syncKeyFamilyBase\(key\)/.test(specSrc)
      || 'cloudSync 里没有族感知的合并规则查找';
  });

  t('分片键的删除占位值取基键的 []（否则写出会是 undefined）', () => {
    const specSrc = fs.readFileSync(path.join(SRC, 'services', 'cloudSync.ts'), 'utf8');
    return /function removePlaceholderFor/.test(specSrc) && /REMOVE_PLACEHOLDER\[base\]/.test(specSrc)
      || 'cloudSync 里没有族感知的占位值查找';
  });

  t('同步层不再有「只认固定键」的判定残留（否则分片键会被静默丢弃）', () => {
    const specSrc = stripComments(fs.readFileSync(path.join(SRC, 'services', 'cloudSync.ts'), 'utf8'));
    // 只允许 isSyncKey 自己那一处（它是唯一判定入口），别的地方再用 SYNC_KEYS.includes
    // ⇒ 分片键会被静默丢弃：不上行、也不下行。
    const hits = (specSrc.match(/SYNC_KEYS as readonly string\[\]\)\.includes/g) || []).length;
    return hits === 1 || `cloudSync 里还有 ${hits} 处 SYNC_KEYS.includes 判定（应只剩 isSyncKey 里那一处）`;
  });
} catch (e) {
  t('同步层端到端（编译/执行 harness 出错）', false, String(e && e.message ? e.message : e));
}

/* ------------------------------------------------------------------ */
const failed = cases.filter((c) => !c.ok);
if (asJson) {
  console.log(JSON.stringify({ status: failed.length ? 'FAIL' : 'PASS', pass: cases.length - failed.length, fail: failed.length, cases }, null, 2));
} else {
  console.log(`\n记账分片（按月）门禁 — ${failed.length ? 'FAIL' : 'PASS'}`);
  for (const c of cases) console.log(`  [${c.ok ? 'PASS' : 'FAIL'}] ${c.name}${c.ok || !c.detail ? '' : '  | ' + c.detail}`);
}
process.exit(failed.length ? 1 : 0);
