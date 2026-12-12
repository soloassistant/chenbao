#!/usr/bin/env node
/**
 * verify-conflict-item-ui.mjs —— G15「同步冲突逐条裁决」门禁（2026-11-29）。
 *
 * 背景：跨设备同步冲突此前是**整键**粒度 ——
 *   · 冲突提示只显示键级标签（「记账条目」），用户看不出**是哪一条**在打架；
 *   · 裁决也是整键级 ⇒ 同键里**没被改的那条**也被一起覆盖。
 * 本门禁守住「逐条」这条线：
 *   ① 冲突条目有可读摘要（本机那条 / 云端那条），且**不含敏感全文**（备注 / 正文）；
 *   ② resolveSyncConflicts 支持 key + itemId，且**逐条裁决不影响同键其它条目**；
 *   ③ SyncConflictHint 按 itemId 渲染、每条两个动作、批量操作作用于每一条；
 *   ④ 每条冲突有**含摘要**的 aria-label；
 *   ⑤ 中英词典键集**完全对齐**；
 *   ⑥ 内容读不出来时按状态降级（值太大 / 类型不支持 / 解析失败），**不把「快照没存」误报成已删除**；
 *   ⑦ 实际同步键全集（含退役的 briefingChatLog）都有中英可读标签。
 *
 * 运行：node .tools/verify-conflict-item-ui.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 *
 * ⚠️ 判别力自证（必须做）：用 `git archive HEAD src` 把改动前的源码抽到临时目录，
 *   再 `CONFLICT_UI_SRC=<临时目录>/src node .tools/verify-conflict-item-ui.mjs`
 *   ⇒ 必须 FAIL（退出码非 0）。否则这条门禁就是「永远绿」的假门禁。
 */
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUBS = path.join(REPO, '.tools', 'stubs');
const require = createRequire(path.join(REPO, 'package.json'));
const esbuild = require('esbuild');

/**
 * 源码根：默认仓库的 src/。
 * 可用环境变量 CONFLICT_UI_SRC 指向别处 —— 判别力自证时把 HEAD 的 src 抽到临时目录再跑。
 */
const SRC_ROOT = path.resolve(process.env.CONFLICT_UI_SRC || path.join(REPO, 'src'));

/**
 * 记账账本在同步层里的**分片键**（2026-12-02：账本改成按月分片）。
 *
 * 旧的单键 'ledgerEntries' 已不再是同步键（它会把整个账本挤成一个超限的大值）；
 * 分片键属于键族 ⇒ 走基键的条目级合并规则与冲突摘要。
 */
const LEDGER_SHARD = 'ledgerEntries#2026-12';

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: String(detail ?? '') });
const read = (rel) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8');
const readOpt = (rel) => {
  try {
    return read(rel);
  } catch {
    return '';
  }
};
/** 去掉注释再匹配（否则「注释里提到 @tarojs/taro」会被当成真的 import） */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ───────────────────────── 0. 编译工具 ───────────────────────── */

const stubPlugin = {
  name: 'stub-cloud-deps',
  setup(build) {
    build.onResolve({ filter: /^\.\/cloudAuth$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-auth.cjs') }));
    build.onResolve({ filter: /^\.\/cloudDb$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-db.cjs') }));
  }
};

/**
 * 词典（language.ts）依赖 react / zustand / taro。react 与 zustand 用**虚拟模块**顶掉，
 * 免得为了门禁在仓库里新增桩文件（仓库约定：.tools/ 下只新增约定的脚本）。
 */
const virtualPlugin = {
  name: 'virtual-react-zustand',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'v' }));
    build.onResolve({ filter: /^zustand$/ }, () => ({ path: 'zustand', namespace: 'v' }));
    build.onLoad({ filter: /.*/, namespace: 'v' }, (args) => {
      if (args.path === 'react') {
        return {
          contents:
            'export const useCallback = (fn) => fn;' +
            'export const useSyncExternalStore = () => ({});' +
            'export const useRef = () => ({ current: null });' +
            'export const useEffect = () => {};' +
            'export const useState = () => [null, () => {}];',
          loader: 'js'
        };
      }
      return {
        contents:
          'export const create = (fn) => { const init = fn({ set(){} });' +
          ' const hook = () => init; hook.setState = () => {}; hook.getState = () => init; return hook; };',
        loader: 'js'
      };
    });
  }
};

async function compile(rel, extraPlugins = []) {
  const built = await esbuild.build({
    entryPoints: [path.join(SRC_ROOT, rel)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    alias: { '@tarojs/taro': path.join(STUBS, 'stub-taro-storage.cjs'), '@': SRC_ROOT },
    define: { 'process.env.TARO_ENV': JSON.stringify('h5') },
    plugins: [stubPlugin, virtualPlugin, ...extraPlugins],
    logLevel: 'silent'
  });
  return built.outputFiles[0].text;
}

/** 在 vm 里求值一个 CJS 模块，取它的 exports */
function evalCjs(text) {
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', text)(mod, mod.exports, require);
  return mod.exports;
}

/* ───────────────────────── 1. 摘要纯函数 ───────────────────────── */

// 改动前的源码里根本没有 describeConflictItem —— 先用空实现顶掉，
// 让门禁**说人话地报 FAIL**（而不是抛 TypeError 崩掉，看不出是哪条判据红）。
let describeConflictItem = () => ({
  local: '',
  remote: '',
  localMissing: true,
  remoteMissing: true,
  itemLevel: false
});

let SC = null;
try {
  SC = evalCjs(await compile('utils/syncConflict.ts'));
} catch (err) {
  t('编译 utils/syncConflict.ts', false, String(err));
}

if (SC) {
  const { CONFLICT_SUMMARY_MAX } = SC;
  const hasDescribe = typeof SC.describeConflictItem === 'function';
  if (hasDescribe) describeConflictItem = SC.describeConflictItem;

  t('syncConflict 导出 describeConflictItem（冲突条目的可读摘要）', hasDescribe, 'describeConflictItem 缺失');
  t('摘要有明确的长度上限（≤24 字，一行放得下）',
    typeof CONFLICT_SUMMARY_MAX === 'number' && CONFLICT_SUMMARY_MAX > 0 && CONFLICT_SUMMARY_MAX <= 24,
    String(CONFLICT_SUMMARY_MAX));

  // ── 记账：金额 + 分类 + 日期 ──
  const ledgerEntry = {
    id: 'lg-1',
    amount: 12.5,
    kind: 'expense',
    categoryId: 'cat_food',
    note: '绝密备注：老板的生日礼物清单',
    date: '2026-11-29',
    updatedAt: 1000
  };
  const d1 = describeConflictItem(LEDGER_SHARD, 'lg-1', ledgerEntry, { ...ledgerEntry, amount: 20 });
  t('① 记账摘要含金额', d1.local.includes('12.50'), JSON.stringify(d1));
  t('① 记账摘要含分类', d1.local.includes('餐饮'), JSON.stringify(d1));
  t('① 记账摘要含日期', d1.local.includes('11-29'), JSON.stringify(d1));
  t('★① 记账摘要**不含备注原文**（敏感）',
    !d1.local.includes('绝密') && !d1.local.includes('生日礼物'), JSON.stringify(d1));
  t('① 记账摘要不含分类 id 原文（有中文名就用中文名）',
    !d1.local.includes('cat_food'), JSON.stringify(d1));

  // 用户自建分类：调用方传入的名字要生效（内置表里没有）
  const d1b = describeConflictItem(
    LEDGER_SHARD,
    'lg-1',
    { ...ledgerEntry, categoryId: 'cat_pet' },
    { ...ledgerEntry, categoryId: 'cat_pet', amount: 20 },
    { categoryNames: { cat_pet: '宠物' } }
  );
  t('① 用户自建分类用调用方传入的名字', d1b.local.includes('宠物'), JSON.stringify(d1b));

  // ── 收藏：标题(+日期)，不含 summary 原文 ──
  const coll = { id: 'col-1', title: '晨间快讯', summary: '这里是文章正文全文……不应出现在摘要里', tags: [], createTime: '2026-11-28T09:00:00.000Z', updatedAt: 1000 };
  const d2 = describeConflictItem('collectionStore', 'col-1', coll, { ...coll, title: '晨间快讯（修订）' });
  t('① 收藏摘要含标题', d2.local.includes('晨间快讯'), JSON.stringify(d2));
  t('★① 收藏摘要**不含 summary 原文**（正文）',
    !d2.local.includes('文章正文全文'), JSON.stringify(d2));

  // ── 日程：标题(+时间) ──
  const evt = { id: 'evt-1', title: '季度评审', startTime: '2026-11-30 09:30', note: '内部纪要', status: 'confirmed', updatedAt: 1000 };
  const d3 = describeConflictItem('dailyPlanStore', 'events#evt-1', evt, { ...evt, startTime: '2026-11-30 10:00' });
  t('① 日程摘要含标题', d3.local.includes('季度评审'), JSON.stringify(d3));
  t('① 日程摘要含时间', d3.local.includes('11-30') && d3.local.includes('09:30'), JSON.stringify(d3));
  t('★① 日程摘要**不含备注原文**', !d3.local.includes('内部纪要'), JSON.stringify(d3));

  // ── 待办：标题(+截止日) ──
  const todo = { id: 'todo-1', title: '交周报', dueDate: '2026-12-01', status: 'pending', updatedAt: 1000 };
  const d4 = describeConflictItem('dailyPlanStore', 'todos#todo-1', todo, todo);
  t('① 待办摘要含标题与截止日', d4.local.includes('交周报') && d4.local.includes('12-01'), JSON.stringify(d4));

  // ── 题库：绝不能把题干正文带出来 ──
  const q = { id: 'q1', stem: '题干正文：下列关于光合作用的说法正确的是', updatedAt: 1000 };
  const d5 = describeConflictItem('questionBank', 'questions#q1', q, { ...q, stem: '改过的题干正文' });
  t('★① 题库摘要**不含题干正文**', !d5.local.includes('光合作用') && !d5.remote.includes('题干正文'), JSON.stringify(d5));

  // ── 一行 ≤24 字 ──
  const longTitle = '这是一个非常非常非常长的标题用来测试摘要会不会把卡片撑破';
  const d6 = describeConflictItem('collectionStore', 'col-2', { ...coll, title: longTitle }, coll);
  t('① 摘要一行不超过上限（超长标题被截断）',
    d6.local.length <= CONFLICT_SUMMARY_MAX, `len=${d6.local.length} ${d6.local}`);
  t('① 超长摘要带省略号（用户知道被截断了）', d6.local.includes('…'), d6.local);

  // ── 键级冲突：没有条目粒度的摘要 ──
  const d7 = describeConflictItem('user-settings', undefined, { theme: 'dark' }, { theme: 'light' });
  t('① 键级冲突：没有条目级摘要（itemLevel=false）',
    d7.itemLevel === false && d7.local === '' && d7.remote === '', JSON.stringify(d7));

  // ── missing 语义 ──
  const d8 = describeConflictItem(LEDGER_SHARD, 'lg-9', undefined, ledgerEntry);
  t('① 本机没有这一条时 localMissing=true', d8.localMissing === true, JSON.stringify(d8));
  t('① 云端没有这一条时 remoteMissing=true',
    describeConflictItem(LEDGER_SHARD, 'lg-9', ledgerEntry, undefined).remoteMissing === true, JSON.stringify(d8));

  // ── 2026-12-09：内容读不出来时的可区分降级 ──
  // 改前：键级对象/数组摘要一律空串 ⇒ 组件只剩「内容无法读取」；
  //       本机大值被 smallSnapshot 丢掉 ⇒ 被误报成「已删除」（键级冲突判定前提就是本机有值）。
  const bigLocal = Array.from({ length: 80 }, (_, i) => ({ id: `m${i}`, text: '记忆'.repeat(20) }));
  const bigRemote = Array.from({ length: 81 }, (_, i) => ({ id: `m${i}`, text: '云端'.repeat(20) }));
  const dToo = describeConflictItem('ai-memory', undefined, undefined, bigRemote, {
    localSnapshot: { state: 'too-large', kind: 'list', bytes: 6 * 1024, count: 80 },
    remoteSnapshot: { state: 'present', kind: 'list', bytes: 6.2 * 1024, count: 81 },
    localTs: 1700000000000,
    remoteTs: 1700000600000
  });
  t('★① 值太大：本机**不再误报已删除**（state=too-large，localMissing=false）',
    dToo.localMissing === false && dToo.localSide?.state === 'too-large', JSON.stringify(dToo.localSide));
  t('★① 值太大：保留形状/项数/体积（告诉用户这是什么、大概多大）',
    dToo.localSide?.kind === 'list' && dToo.localSide?.count === 80 && dToo.localSide?.bytes === 6144,
    JSON.stringify(dToo.localSide));
  t('★① 值太大：键级两侧都带修改时间（什么时候改的）',
    dToo.localSide?.updatedAt === 1700000000000 && dToo.remoteSide?.updatedAt === 1700000600000,
    `${dToo.localSide?.updatedAt}/${dToo.remoteSide?.updatedAt}`);
  t('★① 键级对象不再只剩空摘要：结构可读（kind/count/bytes）',
    dToo.remoteSide?.state === 'present' && dToo.remoteSide?.kind === 'list' && dToo.remoteSide?.count === 81 &&
      dToo.remoteSide?.bytes > 0, JSON.stringify(dToo.remoteSide));
  t('① 键级对象的结构摘要**仍不含任何正文**（text 为空串）',
    dToo.local === '' && dToo.remote === '', JSON.stringify({ local: dToo.local, remote: dToo.remote }));

  // 条目级时间：必须用**条目自己的** updatedAt/lastAt，不能用键级 localTs/remoteTs
  const dItemTime = describeConflictItem(
    'ledgerEntries',
    'lg-1',
    { id: 'lg-1', amount: 1, updatedAt: 1700000000000 },
    { id: 'lg-1', amount: 2, updatedAt: 1700000600000 },
    { localTs: 999999, remoteTs: 999999 }
  );
  t('★① 条目级时间用条目自己的 updatedAt（不是键级 localTs/remoteTs）',
    dItemTime.localSide?.updatedAt === 1700000000000 && dItemTime.remoteSide?.updatedAt === 1700000600000,
    `${dItemTime.localSide?.updatedAt}/${dItemTime.remoteSide?.updatedAt}`);
  const dLearnTime = describeConflictItem(
    'learnStore',
    'progress#w1',
    { id: 'w1', lastAt: 1700000000000 },
    { id: 'w1', lastAt: 1700000600000 }
  );
  t('★① 条目级时间兼容 lastAt（学习进度）',
    dLearnTime.localSide?.updatedAt === 1700000000000 && dLearnTime.remoteSide?.updatedAt === 1700000600000,
    `${dLearnTime.localSide?.updatedAt}/${dLearnTime.remoteSide?.updatedAt}`);

  const dUnsupported = describeConflictItem('ledgerEntries', 'lg-1', 42, { id: 'lg-1', amount: 1 });
  t('★① 类型不支持：条目级拿到标量 ⇒ state=unsupported，不伪装成已删除',
    dUnsupported.localSide?.state === 'unsupported' && dUnsupported.localMissing === false,
    JSON.stringify(dUnsupported.localSide));

  const dUnreadable = describeConflictItem('user-settings', undefined, undefined, { theme: 'light' }, {
    localSnapshot: { state: 'unreadable' },
    remoteSnapshot: { state: 'present', kind: 'object', count: 1, bytes: 18 }
  });
  t('★① 解析失败：state=unreadable，且与 missing 可区分',
    dUnreadable.localSide?.state === 'unreadable' && dUnreadable.localMissing === false,
    JSON.stringify(dUnreadable.localSide));
  t('★① 解析失败：云端仍有可读结构（能看出哪边有数据）',
    dUnreadable.remoteSide?.state === 'present' && dUnreadable.remoteSide?.kind === 'object' &&
      dUnreadable.remoteSide?.count === 1, JSON.stringify(dUnreadable.remoteSide));

  const dLegacy = describeConflictItem('user-settings', undefined, undefined, { theme: 'light' });
  t('★① 老记录没有快照状态：键级**不猜已删除**（state=unknown，localMissing=false）',
    dLegacy.localSide?.state === 'unknown' && dLegacy.localMissing === false,
    JSON.stringify(dLegacy.localSide));

  const dNull = describeConflictItem('user-settings', undefined, null, { theme: 'light' });
  t('① null 是「空值」而不是「已删除」', dNull.localMissing === false && dNull.localSide?.kind === 'empty',
    JSON.stringify(dNull.localSide));

  // 体积/时间格式（两种语言共用单位）。旧代码没有这两个 helper：
  // 用 typeof 守卫，让「在 HEAD 上跑本门禁」时输出可读的 FAIL，而不是崩在 TypeError。
  const hasSnapshotFn = typeof SC.snapshotConflictValue === 'function';
  const bigSnap = hasSnapshotFn
    ? SC.snapshotConflictValue(Array.from({ length: 80 }, (_, i) => ({ id: i, text: 'x'.repeat(40) })), {
        maxSerializedChars: 1024
      })
    : undefined;
  t('★① 快照：超过 1024 字符 ⇒ too-large（不保存值本身），但保留 kind/count/bytes',
    !!bigSnap && bigSnap.state === 'too-large' && bigSnap.kind === 'list' && bigSnap.count === 80 &&
      bigSnap.bytes > 1024, JSON.stringify(bigSnap));
  const smallSnap = hasSnapshotFn ? SC.snapshotConflictValue({ theme: 'dark' }) : undefined;
  t('★① 快照：小值 ⇒ present（可正常生成摘要）',
    !!smallSnap && smallSnap.state === 'present' && smallSnap.kind === 'object' && smallSnap.count === 1,
    JSON.stringify(smallSnap));
  const unreadableSnap = hasSnapshotFn ? SC.snapshotConflictValue(undefined, { unreadable: true }) : undefined;
  t('★① 快照：存储有原始串但解析失败 ⇒ unreadable（不是 missing）',
    !!unreadableSnap && unreadableSnap.state === 'unreadable', JSON.stringify(unreadableSnap));

  const hasFormatHelpers =
    typeof SC.formatConflictBytes === 'function' && typeof SC.formatConflictTime === 'function';
  t('① 体积文案：B / KB / MB',
    hasFormatHelpers && SC.formatConflictBytes(980) === '980 B' &&
      SC.formatConflictBytes(1536) === '1.5 KB' && SC.formatConflictBytes(1.5 * 1024 * 1024) === '1.5 MB',
    hasFormatHelpers
      ? `${SC.formatConflictBytes(980)}|${SC.formatConflictBytes(1536)}|${SC.formatConflictBytes(1572864)}`
      : 'formatConflictBytes 缺失');
  t('① 时间文案：MM-DD HH:mm',
    hasFormatHelpers && /^\d{2}-\d{2} \d{2}:\d{2}$/.test(SC.formatConflictTime(1700000000000)),
    hasFormatHelpers ? SC.formatConflictTime(1700000000000) : 'formatConflictTime 缺失');

  // ── 内置分类表不漂移（事实源是 data/ledger.ts 的 DEFAULT_CATEGORIES）──
  const ledgerSrc = readOpt('data/ledger.ts');
  const defaults = [...ledgerSrc.matchAll(/\{\s*id:\s*'(cat_[a-z_]+)',\s*name:\s*'([^']+)'/g)];
  t('内置分类表能被 data/ledger.ts 的 DEFAULT_CATEGORIES 佐证', defaults.length >= 8, `n=${defaults.length}`);
  const missingCat = defaults.filter((m) => !describeConflictItem(
    LEDGER_SHARD,
    'lg-x',
    { id: 'lg-x', amount: 1, categoryId: m[1], date: '2026-11-29' },
    { id: 'lg-x', amount: 2, categoryId: m[1], date: '2026-11-29' }
  ).local.includes(m[2]));
  t('★内置分类表与 DEFAULT_CATEGORIES 完全对齐（不漂移）',
    missingCat.length === 0, missingCat.map((m) => m[1]).join(','));
}

/* ───────────────────────── 2. 双设备仿真：冲突记录 + 逐条裁决 ───────────────────────── */

let cloudText = '';
try {
  cloudText = await compile('services/cloudSync.ts');
} catch (err) {
  t('编译 services/cloudSync.ts', false, String(err));
}

if (cloudText) {
  const OWNER = 'A';
  const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

  /**
   * 每个场景用**独立的云库**：设备裁决完会把结果推回云端，
   * 共用一个库会让后一个场景看到前一个场景推上去的数据（用例之间互相污染 ⇒ 假绿/假红）。
   */
  function freshDb(ledgerValue) {
    return {
      rows: {
        [OWNER]: {
          [LEDGER_SHARD]: { key: LEDGER_SHARD, value: ledgerValue, clientTs: 3000 }
        }
      },
      calls: []
    };
  }

  function createDevice(sharedDb) {
    const store = new Map();
    const timers = [];
    const sandbox = {
      module: { exports: {} },
      exports: {},
      require,
      console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
      process,
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearInterval: () => {},
      Date,
      Promise,
      JSON,
      Math,
      AbortController,
      __STORE__: store,
      __CLOUD_DB__: sharedDb,
      __CLOUD_SESSION__: { user: { id: OWNER } },
      window: {
        localStorage: {
          getItem: (k) => (store.has(k) ? store.get(k) : null),
          setItem: (k, v) => store.set(k, String(v)),
          removeItem: (k) => store.delete(k),
          clear: () => store.clear(),
          // 真实 Storage 有 length + key(i)（浏览器按标准实现）——
          // 同步层枚举键族成员（记账分片键）时要用到，别只实现 get/set。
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
      store,
      timers,
      /** 直写 storage（绕过写入钩子，用于构造场景） */
      seed(key, value) {
        store.set(key, JSON.stringify({ data: value }));
      },
      read(key) {
        const raw = store.get(key);
        if (!raw) return undefined;
        const o = JSON.parse(raw);
        return o && typeof o === 'object' && 'data' in o ? o.data : o;
      },
      setMeta(map) {
        store.set(`cloud-sync-meta:${OWNER}`, JSON.stringify(map || {}));
      },
      async init() {
        await mod.initCloudSync();
        await tick();
      },
      async tick() {
        const timer = timers[timers.length - 1];
        if (!timer) throw new Error('没有注册轮询定时器');
        await timer.fn();
        await tick();
      }
    };
  }

  const find = (dev, itemId) => {
    const list = dev.read(LEDGER_SHARD);
    const arr = Array.isArray(list) ? list : [];
    return arr.find((e) => e && e.id === itemId);
  };

  /* ── 场景 A：同键两条冲突，逐条裁决互不影响 ── */
  const dbA = freshDb([
    { id: 'x', amount: 999, updatedAt: 3000 },
    { id: 'y', amount: 888, updatedAt: 3000 }
  ]);
  const B = createDevice(dbA);
  await B.init();
  B.seed(LEDGER_SHARD, [
    { id: 'x', amount: 11, updatedAt: 3000 },
    { id: 'y', amount: 22, updatedAt: 3000 }
  ]);
  B.setMeta({ [LEDGER_SHARD]: 500 });
  await B.tick();

  const conflicts = B.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD);
  t('★同键的两条冲突都在队列里（不会互相吞掉）',
    conflicts.length === 2 && conflicts.some((c) => c.itemId === 'x') && conflicts.some((c) => c.itemId === 'y'),
    JSON.stringify(conflicts.map((c) => c.itemId)));

  // ── ② 冲突记录能同时给出本机那条与云端那条 ──
  const cx = conflicts.find((c) => c.itemId === 'x');
  t('★② 冲突记录带本机那一条的版本（localValue）',
    !!cx && !!cx.localValue && cx.localValue.amount === 11, JSON.stringify(cx));
  t('★② 冲突记录带云端那一条的版本（remoteValue）',
    !!cx && !!cx.remoteValue && cx.remoteValue.amount === 999, JSON.stringify(cx));

  const descOf = (c) => describeConflictItem(c.key, c.itemId, c.localValue, c.remoteValue);
  const dx = descOf(cx);
  t('★② 冲突记录能给出本机那条的摘要', dx.local.length > 0, JSON.stringify(dx));
  t('★② 冲突记录能给出云端那条的摘要', dx.remote.length > 0, JSON.stringify(dx));

  // ── ② 逐条裁决：只处理那一条，同键其它条目不受影响 ──
  await B.mod.resolveSyncConflicts('local', [{ key: LEDGER_SHARD, itemId: 'x' }]);
  const after = B.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD);
  t('★② 逐条裁决后，被裁决的那条冲突从队列消失',
    !after.some((c) => c.itemId === 'x'), JSON.stringify(after.map((c) => c.itemId)));
  t('★② 逐条裁决后，**同键另一条冲突仍然在队列里**（不会被一起清掉）',
    after.length === 1 && after[0].itemId === 'y', JSON.stringify(after.map((c) => c.itemId)));

  const xAfter = find(B, 'x');
  const yAfter = find(B, 'y');
  t('★② 被裁决的那条保留本机版本', xAfter && xAfter.amount === 11, JSON.stringify(xAfter));
  t('★② 被裁决的那条 updatedAt 被抬高（下次合并不再判冲突）',
    xAfter && Number(xAfter.updatedAt) > 3000, JSON.stringify(xAfter));
  t('★② 同键其它条目的值**完全没被动过**',
    yAfter && yAfter.amount === 22 && Number(yAfter.updatedAt) === 3000, JSON.stringify(yAfter));

  // ── ② 采用云端：也只替换那一条 ──
  await B.mod.resolveSyncConflicts('remote', [{ key: LEDGER_SHARD, itemId: 'y' }]);
  const yRemote = find(B, 'y');
  const xRemote = find(B, 'x');
  t('② 采用云端只替换被选中的那一条', yRemote && yRemote.amount === 888, JSON.stringify(yRemote));
  t('② 采用云端不动同键其它条目', xRemote && xRemote.amount === 11, JSON.stringify(xRemote));
  t('② 全部裁决后冲突队列清空',
    B.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD).length === 0,
    JSON.stringify(B.mod.getSyncConflicts()));

  /* ── 场景 B：向后兼容（只传 key = 整键裁决） ── */
  const dbB = freshDb([
    { id: 'x', amount: 999, updatedAt: 3000 },
    { id: 'y', amount: 888, updatedAt: 3000 }
  ]);
  const B2 = createDevice(dbB);
  await B2.init();
  B2.seed(LEDGER_SHARD, [
    { id: 'x', amount: 11, updatedAt: 3000 },
    { id: 'y', amount: 22, updatedAt: 3000 }
  ]);
  B2.setMeta({ [LEDGER_SHARD]: 500 });
  await B2.tick();
  const before2 = B2.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD);
  t('② 兼容：只传 key 时该键下的冲突都会进队列', before2.length === 2, JSON.stringify(before2.map((c) => c.itemId)));
  await B2.mod.resolveSyncConflicts('remote', [LEDGER_SHARD]);
  t('② 兼容：只传 key = 整键裁决（该键下所有条目冲突一并清掉）',
    B2.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD).length === 0,
    JSON.stringify(B2.mod.getSyncConflicts()));
  const x2 = find(B2, 'x');
  const y2 = find(B2, 'y');
  t('② 兼容：整键裁决下两条都换成云端版本',
    x2 && x2.amount === 999 && y2 && y2.amount === 888, JSON.stringify({ x2, y2 }));

  /* ── 场景 C：抬高时间戳 ⇒ 推回云端 ⇒ 另一台设备不再撞同一条 ── */
  const dbC = freshDb([{ id: 'z', amount: 77, updatedAt: 3000 }]);
  const B3 = createDevice(dbC);
  await B3.init();
  B3.seed(LEDGER_SHARD, [{ id: 'z', amount: 7, updatedAt: 3000 }]);
  B3.setMeta({ [LEDGER_SHARD]: 500 });
  await B3.tick();
  const c3 = B3.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD);
  t('② 单条冲突也能进队列', c3.length === 1 && c3[0].itemId === 'z', JSON.stringify(c3.map((c) => c.itemId)));
  await B3.mod.resolveSyncConflicts('local', [{ key: LEDGER_SHARD, itemId: 'z' }]);
  await B3.tick(); // 等防抖推送
  const pushed = dbC.rows[OWNER][LEDGER_SHARD];
  const pushedZ = (pushed && pushed.value || []).find((e) => e && e.id === 'z');
  t('★② 保留本机后，那一条带抬高的时间戳推回云端',
    !!pushedZ && pushedZ.amount === 7 && Number(pushedZ.updatedAt) > 3000, JSON.stringify(pushed));

  // 另一台设备拉取：本地那条时间戳更旧 ⇒ 取云端的新版本，**不再产生冲突**
  const A = createDevice(dbC);
  await A.init();
  A.seed(LEDGER_SHARD, [{ id: 'z', amount: 77, updatedAt: 3000 }]);
  A.setMeta({ [LEDGER_SHARD]: 500 });
  await A.tick();
  const aZ = find(A, 'z');
  t('★② 抬高时间戳后，另一台设备拉取**不再冲突**（同一条不再反复弹）',
    A.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD).length === 0,
    JSON.stringify(A.mod.getSyncConflicts()));
  t('② 另一台设备收到了保留本机后的版本', aZ && aZ.amount === 7, JSON.stringify(aZ));
}

/* ───────────────────────── 3. SyncConflictHint 静态断言 ───────────────────────── */

const compSrc = readOpt('components/SyncConflictHint/index.tsx');
const cloudSrc = readOpt('services/cloudSync.ts');

t('★② cloudSync 键级冲突落 localSnapshot（大值不再被当成「已删除」）',
  /localSnapshot:\s*snapshotConflictValue\(localValue,/.test(cloudSrc) &&
    /maxSerializedChars:\s*KEY_CONFLICT_SNAPSHOT_MAX/.test(cloudSrc),
  '未见 localSnapshot');
t('★② cloudSync 读取旧冲突记录时补齐快照状态（不把 undefined 直接当删除）',
  /function healConflictRecord\(/.test(cloudSrc) && /\.map\(healConflictRecord\)/.test(cloudSrc),
  '未见 healConflictRecord');
t('★② cloudSync 区分「存储存在但解析失败」（unreadable）',
  /unreadable:\s*!!localRaw && localValue === undefined/.test(cloudSrc), '未见 unreadable 判定');

t('③ SyncConflictHint 用 describeConflictItem 取条目摘要',
  /describeConflictItem\(/.test(compSrc), '组件未取摘要');
t('③ 冲突列表按 itemId 渲染（React key 里带 itemId，同键多条不会撞 key）',
  /key=\{`\$\{c\.key\}#\$\{c\.itemId \?\? ''\}`\}/.test(compSrc), '渲染 key 未带 itemId');
t('③ 每条冲突都有两个动作（保留本机 / 采用云端）',
  /handleResolve\(c\.key, 'local'\)/.test(compSrc) &&
    /handleResolve\(c\.key, 'remote'\)/.test(compSrc), '动作未逐条传 itemId');
t('★③ 每条动作绑定了**这一条**的 itemId（闭包捕获，不是整键）',
  /resolveConflict\([^)]*,\s*choice,\s*c\.itemId\)/.test(compSrc), '动作未绑定本条 itemId');
t('★③ 裁决调用按 key + itemId 传（不是只传 key ⇒ 不会整键覆盖）',
  /resolveSyncConflicts\(choice, \[\{ key, itemId \}\]\)/.test(compSrc), 'resolveSyncConflicts 未按条目传');
t('③ 批量操作作用于**每一条**（逐条 map 出 key+itemId，而不是按 key 聚合）',
  // 2026-12-02：批量操作作用的集合变量名从 conflicts 改成 scoped（组件新增 only 过滤，
  // 「我的」页不传 only ⇒ scoped === conflicts，行为不变）。
  // 判据因此放宽为「集合变量名不限，但必须**逐条** map 出 key+itemId」——
  // 行为要求没变（不能按 key 聚合），变的只是变量名。
  /(?:scoped|conflicts)\.filter\(\(c\) => c\.remoteTs >= c\.localTs\)\.map\(\(c\) => \(\{ key: c\.key, itemId: c\.itemId \}\)\)/.test(compSrc) &&
    /(?:scoped|conflicts)\.filter\(\(c\) => c\.remoteTs < c\.localTs\)\.map\(\(c\) => \(\{ key: c\.key, itemId: c\.itemId \}\)\)/.test(compSrc),
  '批量操作未逐条');
t('③ 计数区分「几条冲突」（按条数而不是按键数）',
  /syncConflict\.itemCount/.test(compSrc), '未见 itemCount');
t('③ 分组标题仍用 sync.key.<键>（可读的键名，不是 storageKey 原文）',
  // 2026-12-12（合并）：标题改走 syncKeyLabel(key) —— 同一个 helper 还要负责键族的
  //   「基键名 + 月份后缀」（分片键 ledgerEntries#2026-12）。判据落在「组件确实用
  //   sync.key.<键> 拼标签」这层，而不是钉在某个内联表达式上。
  /sync\.key\.\$\{/.test(compSrc) && /syncKeyLabel\(key\)/.test(compSrc), '未见 sync.key 分组标题');
t('★③ 每条冲突有含摘要的 aria-label',
  /aria-label=\{aria\}/.test(compSrc) && /syncConflict\.item\.aria/.test(compSrc), '未见含摘要的 aria-label');
t('③ 摘要行也各自带 aria-label（读屏念得出本机/云端各是什么）',
  /aria-label=\{localText\}/.test(compSrc) && /aria-label=\{remoteText\}/.test(compSrc), '摘要行缺 aria-label');
t('③ 摘要行单行截断（320px 下不溢出）',
  /styles\.itemSummary/.test(compSrc), '未见 itemSummary');
t('★③ 组件按快照状态降级（too-large / unsupported / unreadable / unknown）',
  ["'too-large'", "'unsupported'", "'unreadable'", "'unknown'"].every((s) => compSrc.includes(s)),
  '未见状态分支');
t('★③ 组件用 syncKeyLabel 兜底：缺词时不显示内部 i18n key',
  /syncKeyLabel\(key\)/.test(compSrc) && compSrc.includes('syncConflict.item.unknownKey'),
  '未见 syncKeyLabel 兜底');
t('★③ 组件显示结构/体积/修改时间（列表、对象、改于）',
  ['syncConflict.item.kindList', 'syncConflict.item.kindObject', 'syncConflict.item.changedLocal', 'syncConflict.item.changedRemote'].every((s) =>
    compSrc.includes(s)
  ), '未见结构/体积/时间文案');

// SCSS：摘要必须能截断（overflow hidden + ellipsis + nowrap），否则 320px 下会横向溢出
const scssSrc = readOpt('components/SyncConflictHint/index.module.scss');
const summaryBlock = (() => {
  const m = /\.itemSummary\s*\{([\s\S]*?)\}/.exec(scssSrc);
  return m ? m[1] : '';
})();
t('★③ 摘要样式带 overflow:hidden + text-overflow:ellipsis + white-space:nowrap（320px 不溢出）',
  /overflow:\s*hidden/.test(summaryBlock) &&
    /text-overflow:\s*ellipsis/.test(summaryBlock) &&
    /white-space:\s*nowrap/.test(summaryBlock),
  summaryBlock.replace(/\s+/g, ' ').trim());

// 时间行：独立于单行摘要，允许换行 —— 否则「什么时候改的」会被省略号吃掉
t('★③ 时间行有独立样式（不挤进单行摘要）',
  /styles\.itemMeta/.test(compSrc) && /\.itemMeta\s*\{/.test(scssSrc), '未见 itemMeta');
t('③ 时间行允许换行（不被单行截断）',
  !/\.itemMeta\s*\{[^}]*white-space:\s*nowrap/.test(scssSrc), 'itemMeta 仍 nowrap');
t('★③ 时间片段整体换行（日期与时间不会被拆到两行）',
  /\.itemMetaPart\s*\{[^}]*white-space:\s*nowrap/.test(scssSrc), 'itemMetaPart 未 nowrap');

// 旧的整键渲染（按 key 渲染单条、只显示键级标签）必须已经不在了
t('★③ 冲突列表不再退回「按 key 渲染一条」（同键多条会撞 React key）',
  !/key=\{c\.key\}/.test(compSrc), '仍按 c.key 作 React key');
t('③ 旧的键级标签行已移除（改为逐条摘要）',
  !/styles\.itemLabel/.test(compSrc), '仍用 itemLabel 显示键级标签');

/* ───────────────────────── 4. i18n：中英键集完全对齐 ───────────────────────── */

let zhDict = null;
let enDict = null;
try {
  zhDict = evalCjs(await compile('store/language.ts')).dict.zh;
} catch (err) {
  t('编译 store/language.ts（取中文词典）', false, String(err));
}
try {
  enDict = evalCjs(await compile('store/language.en.ts')).en;
} catch (err) {
  t('编译 store/language.en.ts（取英文词典）', false, String(err));
}

if (zhDict && enDict) {
  const zhKeys = Object.keys(zhDict).sort();
  const enKeys = Object.keys(enDict).sort();
  const missingEn = zhKeys.filter((k) => !enKeys.includes(k));
  const extraEn = enKeys.filter((k) => !zhKeys.includes(k));
  t('★④ 中英词典键集**完全对齐**（英文不缺键）',
    missingEn.length === 0, `缺 ${missingEn.slice(0, 8).join(',')}`);
  t('★④ 中英词典键集**完全对齐**（英文不多键）',
    extraEn.length === 0, `多 ${extraEn.slice(0, 8).join(',')}`);
  t('④ 词典规模正常（抽取没有失真）', zhKeys.length > 1000 && enKeys.length > 1000,
    `zh=${zhKeys.length} en=${enKeys.length}`);

  const NEW_KEYS = [
    'syncConflict.itemCount',
    'syncConflict.item.local',
    'syncConflict.item.remote',
    'syncConflict.item.localMissing',
    'syncConflict.item.remoteMissing',
    'syncConflict.item.unknown',
    'syncConflict.item.unsupported',
    'syncConflict.item.unreadable',
    'syncConflict.item.tooLarge',
    'syncConflict.item.content',
    'syncConflict.item.kindList',
    'syncConflict.item.kindObject',
    'syncConflict.item.kindText',
    'syncConflict.item.kindNumber',
    'syncConflict.item.kindBoolean',
    'syncConflict.item.kindEmpty',
    'syncConflict.item.changedLocal',
    'syncConflict.item.changedRemote',
    'syncConflict.item.unknownKey',
    'syncConflict.item.aria'
  ];
  for (const k of NEW_KEYS) {
    t(`④ 新增键中英齐全：${k}`,
      typeof zhDict[k] === 'string' && zhDict[k].length > 0 &&
        typeof enDict[k] === 'string' && enDict[k].length > 0,
      `zh=${zhDict[k] || '-'} en=${enDict[k] || '-'}`);
    t(`④ 新增键中英不重复：${k}`, zhDict[k] !== enDict[k], '');
  }
  t('④ sync.key.<键> 仍作为分组标题保留（可读键名齐全）',
    typeof zhDict['sync.key.ledgerEntries'] === 'string' &&
      typeof enDict['sync.key.ledgerEntries'] === 'string', '');
  t('★④ 退役键 briefingChatLog 仍有中英可读标签（旧冲突记录不露内部键名）',
    typeof zhDict['sync.key.briefingChatLog'] === 'string' &&
      zhDict['sync.key.briefingChatLog'].length > 0 &&
      !zhDict['sync.key.briefingChatLog'].includes('sync.key.') &&
      typeof enDict['sync.key.briefingChatLog'] === 'string' &&
      enDict['sync.key.briefingChatLog'].length > 0 &&
      !enDict['sync.key.briefingChatLog'].includes('sync.key.'),
    `zh=${zhDict['sync.key.briefingChatLog'] || '-'} en=${enDict['sync.key.briefingChatLog'] || '-'}`);
  t('★④ 三种降级文案互不相同（值太大 / 类型不支持 / 解析失败）',
    new Set([
      zhDict['syncConflict.item.tooLarge'],
      zhDict['syncConflict.item.unsupported'],
      zhDict['syncConflict.item.unreadable']
    ]).size === 3, '');
  t('④ 模块分组文案仍保留（中英齐全）',
    ['plan', 'ledger', 'shopping', 'library', 'learn', 'settings'].every(
      (g) => typeof zhDict[`syncConflict.group.${g}`] === 'string' && typeof enDict[`syncConflict.group.${g}`] === 'string'
    ), '');
}

/* ───────────────────────── 输出 ───────────────────────── */

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  | ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
