#!/usr/bin/env node
/**
 * verify-merge-items.mjs —— G14「用户云数据冲突」门禁（2026-11-29）。
 *
 * 覆盖四条被点名的债：
 *   ① P0：REMOVE_PLACEHOLDER 的形状必须与该键的**真实类型**一致
 *      （对象型键写成 [] ⇒ 墓碑落地会清空学习进度 / 日程待办）；
 *   ② 条目级合并（mergeItems 纯函数）：同 id 同内容不冲突 / 时间不同取新 /
 *      判不出时进冲突（不静默丢）/ 墓碑胜过更新 / 计数型字段取大；
 *   ③ applyRemoteData 对集合型键**不再整键 overwrite**（两台设备各加一条 ⇒ 两条都在）；
 *   ④ 保险箱导入**不再整键覆盖**（合并 + 逐键报告）；
 *   ⑤ 条目级冲突复用现有 SyncConflictHint（不另造一套弹窗）。
 *
 * 运行：node .tools/verify-merge-items.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUBS = path.join(REPO, '.tools', 'stubs');
const require = createRequire(import.meta.url);

/**
 * 记账账本在同步层里的**分片键**（2026-12-02：账本改成按月分片）。
 *
 * 旧的单键 'ledgerEntries' 已不再是同步键（它会把整个账本挤成一个超限的大值），
 * 分片键属于键族（utils/syncKeyFamily.ts）⇒ 走基键的条目级合并规则。
 */
const LEDGER_SHARD = 'ledgerEntries#2026-12';

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: String(detail ?? '') });
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const readOpt = (rel) => {
  try {
    return read(rel);
  } catch {
    return '';
  }
};
/** 去掉注释再匹配（否则「注释里提到 @tarojs/taro」会被当成真的 import） */
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ───────────────────────── 0. 编译工具 ───────────────────────── */

const stubPlugin = {
  name: 'stub-cloud-deps',
  setup(build) {
    build.onResolve({ filter: /^\.\/cloudAuth$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-auth.cjs') }));
    build.onResolve({ filter: /^\.\/cloudDb$/ }, () => ({ path: path.join(STUBS, 'stub-cloud-db.cjs') }));
  }
};

async function compile(entry) {
  const built = await esbuild.build({
    entryPoints: [path.join(REPO, entry)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    alias: { '@tarojs/taro': path.join(STUBS, 'stub-taro-storage.cjs'), '@': path.join(REPO, 'src') },
    define: { 'process.env.TARO_ENV': JSON.stringify('h5') },
    plugins: [stubPlugin],
    logLevel: 'silent'
  });
  return built.outputFiles[0].text;
}

/** 在 vm 里求值一个 CJS 模块，取它的 exports */
function evalCjs(text) {
  const mod = { exports: {} };
  new Function('module', 'exports', text)(mod, mod.exports);
  return mod.exports;
}

/* ───────────────────────── 1. mergeItems 纯逻辑 ───────────────────────── */

let M = null;
try {
  M = evalCjs(await compile('src/utils/mergeItems.ts'));
} catch (err) {
  t('编译 mergeItems.ts', false, String(err));
}

if (M) {
  const { mergeById, mergeBySpec, mergeMap, planVaultImport, SYNC_MERGE_SPECS, isTombstone } = M;

  // ── 纯函数契约：无 IO、无 Taro 依赖、输入不被改写 ──
  const src = read('src/utils/mergeItems.ts');
  const code = stripComments(src);
  t('mergeItems 不依赖 Taro', !/@tarojs\/taro/.test(code), 'import @tarojs/taro');
  t('mergeItems 不做 IO（无 storage / window / fetch）',
    !/localStorage|sessionStorage|window\.|document\.|fetch\(/.test(code), '出现 IO 调用');
  t('mergeItems 不自己取时间（时间由调用方注入）', !/Date\.now\(\)/.test(code), '出现 Date.now()');

  const frozenLocal = Object.freeze([Object.freeze({ id: 'x', v: 1, updatedAt: 10 })]);
  const frozenRemote = Object.freeze([Object.freeze({ id: 'x', v: 2, updatedAt: 20 })]);
  let threw = null;
  let out1 = null;
  let out2 = null;
  try {
    out1 = mergeById(frozenLocal, frozenRemote, {});
    out2 = mergeById(frozenLocal, frozenRemote, {});
  } catch (err) {
    threw = String(err);
  }
  t('mergeById 是纯函数：输入被冻结也不抛（不改写入参）', threw === null, threw || '');
  t('mergeById 是纯函数：同样入参两次结果一致',
    out1 && out2 && JSON.stringify(out1) === JSON.stringify(out2), '');

  // ① 同 id 同内容 ⇒ 不产生冲突
  const same = mergeById(
    [{ id: 'a', amount: 10, updatedAt: 100 }],
    [{ id: 'a', amount: 10, updatedAt: 100 }],
    {}
  );
  t('① 同 id 同内容：不产生冲突', same.conflicts.length === 0, JSON.stringify(same.conflicts));
  t('① 同 id 同内容：结果仍是那一条', same.merged.length === 1 && same.merged[0].amount === 10, JSON.stringify(same.merged));

  // ② 同 id 不同内容 + updatedAt 不同 ⇒ 取新
  const newer = mergeById(
    [{ id: 'a', amount: 10, updatedAt: 100 }],
    [{ id: 'a', amount: 20, updatedAt: 200 }],
    {}
  );
  t('② 同 id 不同内容且 updatedAt 不同：取新的一边', newer.merged[0].amount === 20, JSON.stringify(newer.merged));
  t('② 同 id 不同内容且 updatedAt 不同：不产生冲突', newer.conflicts.length === 0, JSON.stringify(newer.conflicts));

  // ③ 同 id 不同内容 + 时间相同 / 缺时间戳 ⇒ 进 conflicts（不静默丢）
  const sameTime = mergeById(
    [{ id: 'a', amount: 10, updatedAt: 100 }],
    [{ id: 'a', amount: 20, updatedAt: 100 }],
    {}
  );
  t('③ 同 id 不同内容且时间相同：进 conflicts', sameTime.conflicts.length === 1, JSON.stringify(sameTime.conflicts));
  t('③ 冲突条目**没有**被静默丢弃（两端版本都留在冲突记录里）',
    sameTime.conflicts.length === 1 &&
      sameTime.conflicts[0].local &&
      sameTime.conflicts[0].remote &&
      sameTime.conflicts[0].local.amount === 10 &&
      sameTime.conflicts[0].remote.amount === 20,
    JSON.stringify(sameTime.conflicts));
  const noTs = mergeById(
    [{ id: 'a', amount: 10 }],
    [{ id: 'a', amount: 20 }],
    {}
  );
  t('③ 老条目没有 updatedAt：按「无法判定」处理 ⇒ 进 conflicts', noTs.conflicts.length === 1, JSON.stringify(noTs.conflicts));
  const noTsLegacy = mergeById(
    [{ id: 'a', amount: 10 }],
    [{ id: 'b', amount: 20 }],
    {}
  );
  t('③ 老条目缺 updatedAt 也不会整键覆盖（另一条的条目仍然收下）',
    noTsLegacy.merged.length === 2 && noTsLegacy.merged.some((x) => x.id === 'b'),
    JSON.stringify(noTsLegacy.merged));

  // ④ 墓碑胜过更新
  const tomb = mergeById(
    [{ id: 'a', amount: 10, updatedAt: 100 }],
    [{ id: 'a', deletedAt: 500 }],
    {}
  );
  t('④ 墓碑胜过更新（删除后不会复活）', isTombstone(tomb.merged[0]) === true, JSON.stringify(tomb.merged));
  const tombLocal = mergeById(
    [{ id: 'a', deletedAt: 500 }],
    [{ id: 'a', amount: 10, updatedAt: 900 }],
    {}
  );
  t('④ 本机是墓碑时，云端更新也不复活它', isTombstone(tombLocal.merged[0]) === true, JSON.stringify(tombLocal.merged));

  // ⑤ 计数型字段取大（不是时间戳 LWW）
  const counter = mergeBySpec(
    { version: 1, entries: [{ questionId: 'q1', attempts: 3, correctCount: 2, wrongCount: 1, lastAnsweredAt: '2026-11-01T00:00:00.000Z' }] },
    { version: 1, entries: [{ questionId: 'q1', attempts: 5, correctCount: 4, wrongCount: 3, lastAnsweredAt: '2026-11-02T00:00:00.000Z' }] },
    SYNC_MERGE_SPECS.questionBankProgress
  );
  const cEntry = counter.merged.entries[0];
  t('⑤ 计数型字段取大（累计计数不能倒退）',
    !!cEntry && cEntry.attempts === 5 && cEntry.wrongCount === 3 && cEntry.correctCount === 4,
    JSON.stringify(counter.merged));
  const counterOlder = mergeBySpec(
    { version: 1, entries: [{ questionId: 'q1', attempts: 9, correctCount: 8, wrongCount: 1, lastAnsweredAt: '2026-11-02T00:00:00.000Z' }] },
    { version: 1, entries: [{ questionId: 'q1', attempts: 3, correctCount: 2, wrongCount: 1, lastAnsweredAt: '2026-11-09T00:00:00.000Z' }] },
    SYNC_MERGE_SPECS.questionBankProgress
  );
  t('⑤ 计数型字段即使云端更新但计数更小也不倒退（按 LWW 就会倒退）',
    counterOlder.merged.entries[0].attempts === 9 && counterOlder.merged.entries[0].correctCount === 8,
    JSON.stringify(counterOlder.merged));
  // 没有 id 的条目不能被静默丢掉
  const noIdItems = mergeById([{ v: 1 }], [{ v: 2 }], {});
  t('没有 id 的条目原样保留（不静默丢数据）', noIdItems.merged.length === 2, JSON.stringify(noIdItems.merged));

  // map 型合并（键取并集 + 值 LWW）
  const mapRes = mergeMap(
    { w1: { stage: 1, lastAt: 100 } },
    { w2: { stage: 2, lastAt: 200 } },
    { timeField: 'lastAt' }
  );
  t('map 型合并：键取并集', Object.keys(mapRes.merged).sort().join(',') === 'w1,w2', JSON.stringify(mapRes.merged));

  // 嵌套对象（dailyPlanStore 形状）
  const nested = mergeBySpec(
    { events: [{ id: 'e1', title: '本机', updatedAt: 100 }], todos: [] },
    { events: [{ id: 'e2', title: '云端', updatedAt: 200 }], todos: [{ id: 't1', updatedAt: 300 }] },
    SYNC_MERGE_SPECS.dailyPlanStore
  );
  t('嵌套对象合并：events 两端条目都在',
    nested.merged.events.length === 2 && nested.merged.events.some((e) => e.id === 'e1') && nested.merged.events.some((e) => e.id === 'e2'),
    JSON.stringify(nested.merged));
  t('嵌套对象合并：todos 也合并', nested.merged.todos.length === 1, JSON.stringify(nested.merged));

  // learnStore.words 是 map 型（键取并集 + 值 LWW）
  const learn = mergeBySpec(
    { progress: {}, streak: { days: [] }, words: { w1: { stage: 1, lastAt: 100 } }, xp: 10 },
    { progress: {}, streak: { days: ['2026-11-01'] }, words: { w2: { stage: 2, lastAt: 200 } }, xp: 30 },
    SYNC_MERGE_SPECS.learnStore
  );
  t('learnStore.words：map 型合并（键取并集）',
    Object.keys(learn.merged.words).sort().join(',') === 'w1,w2', JSON.stringify(learn.merged.words));
  t('learnStore.xp：累计计数取大', learn.merged.xp === 30, String(learn.merged.xp));
  t('learnStore.streak.days：打卡日期并集',
    Array.isArray(learn.merged.streak.days) && learn.merged.streak.days.length === 1,
    JSON.stringify(learn.merged.streak.days));

  // 题库进度：累计计数走 countFields
  t('题库进度用计数型字段（attempts/correctCount/wrongCount 取大，不按时间戳 LWW）',
    (SYNC_MERGE_SPECS.questionBankProgress.fields.entries.countFields || []).join(',') === 'attempts,correctCount,wrongCount',
    JSON.stringify(SYNC_MERGE_SPECS.questionBankProgress));

  // 保险箱导入：合并 + 逐键报告
  const plan = planVaultImport({
    backup: { ledgerEntries: [{ id: 'b1', amount: 5, updatedAt: 200 }], 'user-city': '北京' },
    locals: { ledgerEntries: [{ id: 'l1', amount: 7, updatedAt: 100 }], 'user-city': '上海' },
    untouched: () => false
  });
  t('保险箱导入：集合型键按条目合并（两端条目都在）',
    plan.values.ledgerEntries.length === 2, JSON.stringify(plan.values.ledgerEntries));
  t('保险箱导入：标量型键本机有更新 ⇒ 不覆盖',
    plan.values['user-city'] === undefined && plan.report.find((r) => r.key === 'user-city')?.action === 'kept',
    JSON.stringify(plan.report));
  t('保险箱导入：产出逐键报告', plan.report.length >= 2, JSON.stringify(plan.report));
  const planUntouched = planVaultImport({
    backup: { 'user-city': '北京' },
    locals: { 'user-city': '上海' },
    untouched: () => true
  });
  t('保险箱导入：本机未动过 ⇒ 采用备份值',
    planUntouched.values['user-city'] === '北京', JSON.stringify(planUntouched.values));
  const planEmpty = planVaultImport({
    backup: { 'user-city': '北京' },
    locals: {},
    untouched: () => false
  });
  t('保险箱导入：本机为空 ⇒ 采用备份值', planEmpty.values['user-city'] === '北京', JSON.stringify(planEmpty.values));
  const planEmptyCollection = planVaultImport({
    backup: { ledgerEntries: [{ id: 'b1', amount: 5, updatedAt: 200 }] },
    locals: { ledgerEntries: '' },
    untouched: () => false
  });
  t('保险箱导入：集合型键本机为空 ⇒ 整份采用备份值（不做空合并）',
    Array.isArray(planEmptyCollection.values.ledgerEntries) && planEmptyCollection.values.ledgerEntries.length === 1,
    JSON.stringify(planEmptyCollection.values));
}

/* ───────────────────────── 2. REMOVE_PLACEHOLDER 形状 ───────────────────────── */

const syncSrc = read('src/services/cloudSync.ts');
const syncCode = stripComments(syncSrc);

/** 从 cloudSync.ts 里把 REMOVE_PLACEHOLDER 这个字面量抠出来求值（它就是一段纯对象字面量） */
function readPlaceholders() {
  const start = syncSrc.indexOf('const REMOVE_PLACEHOLDER');
  if (start < 0) return null;
  const open = syncSrc.indexOf('{', start);
  const close = syncSrc.indexOf('\n};', open);
  if (open < 0 || close < 0) return null;
  // close 指向 '\n'，'}' 在 close + 1 ⇒ 切片要带上收尾的 '}'
  const literal = syncSrc.slice(open, close + 2);
  try {
    // eslint-disable-next-line no-new-func
    return new Function(`return (${literal});`)();
  } catch (err) {
    return { __error: String(err) };
  }
}

const placeholders = readPlaceholders();
t('能从 cloudSync.ts 里读出 REMOVE_PLACEHOLDER', !!placeholders && !placeholders.__error, placeholders?.__error || '');

if (placeholders && !placeholders.__error) {
  /**
   * 各键的**真实存储类型**（逐个读写入点确认）。
   * anchor = 佐证：类型必须能在源码里找到对应声明，避免这张表自己腐烂。
   */
  const TYPE_RULES = [
    { key: 'dailyPlanStore', type: 'object', file: 'src/data/dailyPlan.ts', re: /export interface DailyPlan\s*\{[\s\S]*?events:\s*ScheduleEvent\[\]/ },
    { key: 'learnStore', type: 'object', file: 'src/utils/learn.ts', re: /export interface LearnStore\s*\{/ },
    { key: 'questionBank', type: 'object', file: 'src/data/questionBankRepo.ts', re: /interface QuestionBankDoc\s*\{[^}]*version/ },
    { key: 'questionBankProgress', type: 'object', file: 'src/data/questionBankProgress.ts', re: /interface ProgressDoc\s*\{[^}]*version/ },
    { key: 'ledgerBudget', type: 'object', file: 'src/types/index.ts', re: /export interface LedgerBudget\s*\{/ },
    { key: 'user-settings', type: 'object', file: 'src/pages/prefs/index.tsx', re: /interface CustomSettings\s*\{/ },
    { key: 'ledgerEntries', type: 'array', file: 'src/data/ledger.ts', re: /loadEntries\(\):\s*LedgerEntry\[\]/ },
    { key: 'collectionStore', type: 'array', file: 'src/data/collectionStore.ts', re: /listCollections\(\):\s*CollectionItem\[\]/ },
    { key: 'shoppingList', type: 'array', file: 'src/services/api.ts', re: /ShoppingItem/ },
    { key: 'user-city', type: 'scalar', file: 'src/pages/prefs/index.tsx', re: /getStorageSync\('user-city'\)/ }
  ];

  for (const rule of TYPE_RULES) {
    const ph = placeholders[rule.key];
    t(`占位值存在：${rule.key}`, ph !== undefined, `REMOVE_PLACEHOLDER.${rule.key}`);
    const anchored = rule.re.test(readOpt(rule.file));
    t(`真实类型有源码佐证：${rule.key} = ${rule.type}`, anchored, rule.file);
    if (ph === undefined) continue;
    if (rule.type === 'object') {
      t(`占位值形状正确：${rule.key} 是对象（**不得是 []**）`,
        !!ph && typeof ph === 'object' && !Array.isArray(ph),
        `实际=${JSON.stringify(ph)}`);
    } else if (rule.type === 'array') {
      t(`占位值形状正确：${rule.key} 是数组`, Array.isArray(ph), `实际=${JSON.stringify(ph)}`);
    } else {
      t(`占位值形状正确：${rule.key} 是标量（非对象非数组）`,
        ph === '' || (typeof ph !== 'object' && ph !== undefined), `实际=${JSON.stringify(ph)}`);
    }
  }

  // 对象型键的占位必须能被读取端当成「空」而不是「损坏数据」
  const dailyPlanSrc = readOpt('src/data/dailyPlan.ts');
  const learnSrc = readOpt('src/utils/learn.ts');
  const dpPh = placeholders.dailyPlanStore;
  t('dailyPlanStore 占位是 { events: [], todos: [] }（readPlan 能读成空日程）',
    !!dpPh && Array.isArray(dpPh.events) && Array.isArray(dpPh.todos) &&
      /events:\s*Array\.isArray\(obj\?\.events\)/.test(dailyPlanSrc),
    JSON.stringify(dpPh));
  const lsPh = placeholders.learnStore;
  t('learnStore 占位是对象（readLearnStore 不会因「不是对象」而清空）',
    !!lsPh && typeof lsPh === 'object' && !Array.isArray(lsPh) &&
      /raw && typeof raw === 'object'/.test(learnSrc),
    JSON.stringify(lsPh));

  // 对象型键的占位绝不能是数组（本次 P0 的根因）
  const objectKeys = TYPE_RULES.filter((r) => r.type === 'object').map((r) => r.key);
  const badObject = objectKeys.filter((k) => Array.isArray(placeholders[k]));
  t('★对象型键的占位值没有一个是数组（墓碑落地不会清空对象型键）',
    badObject.length === 0, badObject.join(', '));
}

/* ───────────────────────── 3. collectLocal 空值保护覆盖对象型键 ───────────────────────── */

t('cloudSync 的空值判定覆盖对象型键（按占位形状深比较）',
  /isSyncEmptyValue\(key: string, v: unknown\)/.test(syncCode) &&
    /REMOVE_PLACEHOLDER\[key\]/.test(syncCode) &&
    /deepEqual\(v, placeholder\)/.test(syncCode),
  'isSyncEmptyValue');
t('collectLocal 用的是扩展后的空值判定（不是只判空数组）',
  /if \(isSyncEmptyValue\(k, v\)\)/.test(syncCode), 'collectLocal');
t('本地写入钩子也用扩展后的空值判定（对象型键删空 ⇒ 记入强制删除）',
  /isSyncEmptyValue\(key, value\)/.test(syncCode), 'markDirty');

/* ───────────────────────── 4. cloudSync 接线（静态） ───────────────────────── */

t('applyRemoteData 对集合型键走条目级合并（不再整键 overwrite）',
  // 2026-12-02：键族成员（记账分片）按基键取规则 ⇒ 判定函数是 hasMergeSpecFor
  /hasMergeSpecFor\(row\.key\)/.test(syncCode) && /applyItemMerge\(/.test(syncCode),
  'applyRemoteData');
t('条目级合并的规格表在纯模块里（单一事实源）',
  /SYNC_MERGE_SPECS/.test(syncCode) && /from '\.\.\/utils\/mergeItems'/.test(syncCode), 'import');
t('条目级冲突进的是**现有**的 SyncConflict 队列（复用 SyncConflictHint）',
  /itemId: c\.itemId/.test(syncCode) && /mergeConflicts\(conflictCache, newConflicts\)/.test(syncCode),
  'applyItemMerge → newConflicts');
t('外部冲突也能并入同一队列（保险箱导入复用同一套 UI）',
  /export function reportSyncConflicts/.test(syncCode), 'reportSyncConflicts');
t('「本机未动过」判定有对外接口（保险箱导入用）',
  /export function isKeyUnchangedSinceSync/.test(syncCode), 'isKeyUnchangedSinceSync');
t('题库与题库进度已接入 SYNC_KEYS（到期条件已到）',
  /'questionBank'/.test(syncCode) && /'questionBankProgress'/.test(syncCode), 'SYNC_KEYS');

/* ───────────────────────── 5. 保险箱导入不再整键覆盖 ───────────────────────── */

const prefsSrc = read('src/pages/prefs/index.tsx');
const prefsCode = stripComments(prefsSrc);
t('★保险箱导入不再出现整键覆盖式的 setStorageSync(k, accepted[k])',
  !/setStorageSync\(\s*k\s*,\s*accepted\[k\]\s*\)/.test(prefsCode),
  '仍存在整键覆盖写法');
t('保险箱导入走合并计划（planVaultImport）',
  /planVaultImport\(/.test(prefsCode), 'planVaultImport');
t('保险箱导入写回的是**合并后**的值（plan.values）',
  /setStorageSync\(\s*k\s*,\s*plan\.values\[k\]\s*\)/.test(prefsCode), '写入 plan.values');
t('保险箱导入把条目级冲突送进现有冲突队列',
  /reportSyncConflicts\(/.test(prefsCode), 'reportSyncConflicts');
t('保险箱导入产出并展示逐键报告',
  /setVaultReport\(/.test(prefsCode) && /vaultReport\.length > 0/.test(prefsCode), '报告 UI');

/* ───────────────────────── 6. 冲突复用 SyncConflictHint ───────────────────────── */

const compSrc = readOpt('src/components/SyncConflictHint/index.tsx');
t('SyncConflictHint 仍在订阅同一个冲突队列', compSrc.includes('subscribeSyncConflicts'), 'component');
t('SyncConflictHint 的裁决按钮仍调 resolveSyncConflicts',
  /handleResolve\(c\.key, 'local'\)/.test(compSrc) && /handleResolve\(c\.key, 'remote'\)/.test(compSrc),
  'buttons');
t('条目级冲突用所属同步键做 key（UI 才能取到可读标签、collectLocal 才能跳过该键）',
  /key,\s*itemId: c\.itemId/.test(syncCode), '冲突记录形状');

/* ───────────────────────── 7. 行为断言：两台设备各加一条，两条都在 ───────────────────────── */

let cloudText = '';
try {
  cloudText = await compile('src/services/cloudSync.ts');
} catch (err) {
  t('编译 cloudSync.ts', false, String(err));
}

if (cloudText) {
  const OWNER = 'A';
  const db = { rows: {}, calls: [] };
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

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
      /** 走写入钩子（模拟用户操作：会记时间戳 + 记入强制删除） */
      write(key, value) {
        sandbox.window.localStorage.setItem(key, JSON.stringify({ data: value }));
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

  const A = createDevice(db);
  await A.init();
  // A 端先推一条账（云端有 A 的条目）
  A.seed(LEDGER_SHARD, [{ id: 'a1', amount: 10, updatedAt: 1000 }]);
  A.setMeta({ [LEDGER_SHARD]: 1000 });
  await A.mod.syncNow([LEDGER_SHARD]);
  await tick();

  // B 端本机有另一条账（尚未推送），然后拉取
  const B = createDevice(db);
  await B.init();
  B.seed(LEDGER_SHARD, [{ id: 'b1', amount: 20, updatedAt: 2000 }]);
  B.setMeta({ [LEDGER_SHARD]: 500 });
  await B.tick();

  const merged = B.read(LEDGER_SHARD);
  const ids = Array.isArray(merged) ? merged.map((e) => e.id).sort() : [];
  t('★两台设备各加一条账 ⇒ 拉取后**两条都在**（不再是整键覆盖）',
    ids.join(',') === 'a1,b1', JSON.stringify(merged));
  t('条目级合并后没有产生冲突（不同 id 不算冲突）',
    B.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD).length === 0,
    JSON.stringify(B.mod.getSyncConflicts()));

  // 条目级冲突：同 id、内容不同、时间相同 ⇒ 进冲突队列（不静默丢）
  const C = createDevice(db);
  await C.init();
  C.seed(LEDGER_SHARD, [{ id: 'x', amount: 1, updatedAt: 3000 }]);
  C.setMeta({ [LEDGER_SHARD]: 500 });
  db.rows[OWNER] = db.rows[OWNER] || {};
  db.rows[OWNER][LEDGER_SHARD] = {
    key: LEDGER_SHARD,
    value: [{ id: 'x', amount: 999, updatedAt: 3000 }],
    clientTs: 3000
  };
  await C.tick();
  const conflicts = C.mod.getSyncConflicts().filter((c) => c.key === LEDGER_SHARD);
  t('★同 id 内容不同且时间相同 ⇒ 条目级冲突进队列（不静默丢弃）',
    conflicts.length === 1 && !!conflicts[0].itemId, JSON.stringify(conflicts));
  t('冲突条目保留了云端那一版（可交给用户裁决）',
    conflicts.length === 1 && JSON.stringify(conflicts[0].remoteValue).includes('999'),
    JSON.stringify(conflicts));
  t('冲突期间该键不推送（collectLocal 跳过未裁决的键）',
    !(db.rows[OWNER][LEDGER_SHARD].value || []).some((e) => e.id === 'x' && e.amount === 1),
    JSON.stringify(db.rows[OWNER][LEDGER_SHARD]));

  // 对象型键的空值保护：learnStore 删空 ⇒ 推空 + 推墓碑行（删除能跨设备生效）
  const D = createDevice(db);
  await D.init();
  D.write('learnStore', { progress: {}, streak: { days: [] } });
  D.setMeta({});
  await D.mod.syncNow(['learnStore']);
  await tick();
  const lsRow = db.rows[OWNER]?.learnStore;
  const lsTomb = db.rows[OWNER]?.['learnStore#deletedAt'];
  t('★对象型键删空 ⇒ 推空 + 推墓碑行（删除动作同步得出去）',
    !!lsRow && !!lsTomb, `row=${JSON.stringify(lsRow)} tomb=${JSON.stringify(lsTomb)}`);
  t('对象型键推上去的空值形状正确（不是 []）',
    !!lsRow && !Array.isArray(lsRow.value) && typeof lsRow.value === 'object',
    JSON.stringify(lsRow?.value));
}

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  | ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
