/**
 * 验证「跨设备同步冲突不再静默覆盖」（2026-10-19）。
 *
 * 两层：
 *  A. 纯逻辑（utils/syncConflict.ts）：规范化哈希 + classifyPull 判定矩阵 + 冲突列表合并；
 *  B. 接线（读源码 + 编译真实 i18n 字典）：
 *     - cloudSync 用上 classifyPull、pushNow 落确认哈希、collectLocal 跳过未裁决键、导出裁决函数；
 *     - 组件订阅冲突并调用裁决；mine 页挂载组件；
 *     - SYNC_KEYS ∪ LEGACY_SYNC_KEYS（**实际同步键全集**，含已退役但仍可能留在
 *       持久化冲突记录里的键）在中英文案里都有可读标签（防 storageKey / i18n key 裸奔）。
 *
 * 运行：node .tools/verify-sync-conflict.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HERE = path.join(REPO, '.tools');
const entry = path.join(HERE, 'verify-sync-conflict-entry.ts');

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail });
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

// ---- A. 编译纯逻辑模块并在 vm 里求值 ----
const buildOne = async (entryFile, aliases) => {
  const built = await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: 'iife',
    write: false,
    alias: aliases,
    logLevel: 'silent'
  });
  const logs = [];
  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')) },
    process: { env: {} }
  };
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  return JSON.parse(logs.join('\n'));
};

let d = null;
try {
  d = await buildOne(entry, { '@/utils/syncConflict': path.join(REPO, 'src/utils/syncConflict.ts') });
} catch (err) {
  t('编译求值 syncConflict', false, String(err));
}

if (d) {
  t('规范化序列化：键序无关', d.stableOrderA === d.stableOrderB, `${d.stableOrderA}`);
  t('规范化序列化：数组保持有序', d.stableArray === '[{"a":2,"b":1}]', d.stableArray);
  t('规范化序列化：标量原样', d.stableScalar === '"x"', d.stableScalar);
  t('哈希：同内容（键序不同）同值', d.hashPlain === d.hashReordered, d.hashPlain);
  t('哈希：异内容异值', d.hashPlain !== d.hashDiff, d.hashPlain);
  t('哈希：数组与等形对象不同值', d.hashArrVsObj.split('|')[0] !== d.hashArrVsObj.split('|')[1], d.hashArrVsObj);

  t('pull: 远端更旧 → skip', d.pullSkipOlder === 'skip', d.pullSkipOlder);
  t('pull: 时间戳相等 → skip（严格大于才覆盖）', d.pullSkipEqual === 'skip', d.pullSkipEqual);
  t('pull: 本地无值 → restore', d.pullRestoreEmpty === 'restore', d.pullRestoreEmpty);
  t('pull: 本地无值（曾推送过）→ restore', d.pullRestoreNoLocalButConfirmed === 'restore', d.pullRestoreNoLocalButConfirmed);
  t('pull: 本地干净（与确认哈希一致）→ overwrite', d.pullOverwriteClean === 'overwrite', d.pullOverwriteClean);
  t('pull: 本地干净（键序不同）→ overwrite', d.pullOverwriteCleanReordered === 'overwrite', d.pullOverwriteCleanReordered);
  t('pull: 本地有新修改 → conflict（★不再静默覆盖）', d.pullConflictDirty === 'conflict', d.pullConflictDirty);
  t('pull: 本地有值但从未推送 → conflict', d.pullConflictNeverPushed === 'conflict', d.pullConflictNeverPushed);

  t('合并冲突：同键旧 localTs 不覆盖新记录', JSON.stringify(d.mergeResult) === JSON.stringify(['a:1', 'b:2']), JSON.stringify(d.mergeResult));
  t('合并冲突：同键新 localTs 胜出', JSON.stringify(d.mergeNewerWins) === JSON.stringify(['a:2']), JSON.stringify(d.mergeNewerWins));
  t('移除冲突：只删指定键', JSON.stringify(d.withoutResult) === JSON.stringify(['b']), JSON.stringify(d.withoutResult));

  // G12（2026-11-27）：冲突判定不能只信写入设备的本地时钟
  t('时钟偏差：正常量级（+0.1s）估计值很小', Math.abs(d.skewNormal) <= 1000, String(d.skewNormal));
  t('时钟偏差：设备快 1 小时 ⇒ 估计为负且约 -1h', d.skewDeviceAhead <= -3500000 && d.skewDeviceAhead >= -3700000, String(d.skewDeviceAhead));
  t('时钟偏差：离群行不影响中位数（抗离群）', Math.abs(d.skewWithOutlier) <= 1000, String(d.skewWithOutlier));
  t('时钟偏差：无采样 ⇒ 0', d.skewEmpty === 0, String(d.skewEmpty));
  t('时钟偏差判定：1 分钟不算偏、1 小时算偏', d.skewedSmall === false && d.skewedBig === true, `${d.skewedSmall}/${d.skewedBig}`);
  t('★偏差过大 + 本地干净 ⇒ 不静默覆盖，改判 conflict', d.pullOverwriteCleanSkewed === 'conflict', d.pullOverwriteCleanSkewed);
  t('偏差正常 + 本地干净 ⇒ 照旧 overwrite', d.pullOverwriteCleanNotSkewed === 'overwrite', d.pullOverwriteCleanNotSkewed);
  t('偏差过大 + 本机无此键 ⇒ 照旧 restore（不破坏任何东西）', d.pullRestoreSkewed === 'restore', d.pullRestoreSkewed);
  t('偏差过大 + 远端不比本地新 ⇒ 照旧 skip（不破坏）', d.pullSkipSkewed === 'skip', d.pullSkipSkewed);
}

// ---- B1. cloudSync 接线（读源码）----
const syncSrc = read('src/services/cloudSync.ts');
// 2026-11-27（G12）：判定改走 classifyPullWithSkew（时钟偏差过大时不静默覆盖），
//   但"判定必须来自纯模块 utils/syncConflict"这条不变 ⇒ 断言按意图收紧，不锁死 import 写法。
t('cloudSync 引入 syncConflict 的判定与合并工具',
  /from '\.\.\/utils\/syncConflict'/.test(syncSrc) &&
  syncSrc.includes('classifyPullWithSkew') && syncSrc.includes('mergeConflicts') &&
  syncSrc.includes('withoutConflicts') && syncSrc.includes('valueHash'), 'import');
t('applyRemoteData 按判定分流（restore/overwrite 才落地）', /outcome === 'conflict'/.test(syncSrc) && /const outcome = classifyPull/.test(syncSrc), 'applyRemoteData');
t('pushNow 落确认哈希', /confirm\[it\.key\] = valueHash\(it\.value\)/.test(syncSrc), 'pushNow');
t('collectLocal 跳过未裁决冲突键', /conflicted\.has\(k\)\)\s*continue/.test(syncSrc), 'collectLocal');
t('冲突持久化 + 订阅导出', syncSrc.includes('cloud-sync-conflict') && syncSrc.includes('export function subscribeSyncConflicts'), 'storage/listeners');
t('裁决函数导出（local/remote 两分支）', /export async function resolveSyncConflicts/.test(syncSrc) && syncSrc.includes("choice === 'remote'") && syncSrc.includes("choice === 'local'"), 'resolveSyncConflicts');
// ---- B1b. G12：时钟偏差接线 ----
t('cloudSync 用上 classifyPullWithSkew（偏差过大时不静默覆盖）', /classifyPullWithSkew\(\{/.test(syncSrc), 'classifyPullWithSkew');
// ⚠️ 必须连 skewMs 一起查、且**两个调用点都要查**：
//    只查出现了 classifyPullWithSkew( 的话，"把 skewMs 删掉"抓不住（实测 NOT-CAUGHT）；
//    只查其中一个调用点的话，另一个还带着 skewMs 也抓不住（实测 NOT-CAUGHT）。
const skewCallSites = (syncSrc.match(/classifyPullWithSkew\(\{[^}]*skewMs/gs) || []).length;
t('cloudSync 拉取时**两个判定点都真的把偏差传进去了**', skewCallSites >= 2, `callSites=${skewCallSites}`);
t('cloudSync 拉取时估计时钟偏差（estimateClockSkew）', /estimateClockSkew\(/.test(syncSrc), 'estimateClockSkew');
// 同理：updated_at 必须**两处 select 都取**且映射成 serverTs，
//    只查"文件里出现过 updated_at"的话，去掉其中一处也抓不住。
const dbSrc = read('src/services/cloudDb.ts');
const dbSelects = (dbSrc.match(/select\([^)]*updated_at[^)]*\)/g) || []).length;
t('cloudDb 两处取数都带回服务端时间（updated_at → serverTs）',
  dbSelects >= 2 && /toServerTs\(row\.updated_at\)/.test(dbSrc) && /serverTs\?: number/.test(dbSrc),
  `selects=${dbSelects}`);
t('时钟偏差提示可订阅 + 可清除（导出 get/subscribe/dismiss）',
  /export function getSyncClockSkew/.test(syncSrc) &&
  /export function subscribeSyncClockSkew/.test(syncSrc) &&
  /export function dismissSyncClockSkew/.test(syncSrc), 'clock skew api');

// ---- B2. UI 接线（读源码）----
const compSrc = read('src/components/SyncConflictHint/index.tsx');
t('组件订阅冲突状态', compSrc.includes('subscribeSyncConflicts'), 'component');
t('组件两个裁决按钮都接 resolveSyncConflicts', /handleResolve\(c\.key, 'local'\)/.test(compSrc) && /handleResolve\(c\.key, 'remote'\)/.test(compSrc), 'buttons');
t('组件展示时钟偏差提示并可清除（G12）',
  compSrc.includes('subscribeSyncClockSkew') && compSrc.includes('dismissSyncClockSkew') &&
  compSrc.includes('syncConflict.clockSkewTitle'), 'clock skew notice');
t('mine 页挂载组件', read('src/pages/mine/index.tsx').includes('import SyncConflictHint') && read('src/pages/mine/index.tsx').includes('<SyncConflictHint />'), 'mine page');

// ---- B3. i18n：实际同步键全集（SYNC_KEYS ∪ LEGACY_SYNC_KEYS）都要有中英可读标签 ----
let dictData = null;
try {
  dictData = await buildOne(path.join(HERE, 'verify-sync-conflict-dict-entry.ts'), {
    '@/store/language': path.join(REPO, 'src/store/language.ts'),
    '@tarojs/taro': path.join(HERE, 'verify-sync-conflict-taro-stub.ts')
  });
} catch (err) {
  t('编译求值 language.ts', false, String(err));
}

if (dictData) {
  const zh = dictData.zh;
  const en = dictData.en;
  // 键表从 cloudSync.ts 源码提取（Node 侧 fs 读，别塞进浏览器包）。
  // 2026-12-09：从「当前 SYNC_KEYS」升级为「实际同步键全集」——
  //   冲突记录持久化在 localStorage，旧版本留下的键（如 briefingChatLog）不会随删键消失；
  //   只查当前键的话，下一个新增键 / 下一个退役键仍会漏。
  const syncSrc0 = read('src/services/cloudSync.ts');
  const extractKeyBlock = (src, marker) => {
    const start = src.indexOf(marker);
    if (start < 0) return [];
    const end = src.indexOf('] as const;', start);
    if (end < 0) return [];
    return Array.from(src.slice(start, end).matchAll(/^\s*'([^']+)'/gm)).map((m) => m[1]);
  };
  const syncKeys = extractKeyBlock(syncSrc0, 'export const SYNC_KEYS = [');
  const legacyKeys = extractKeyBlock(syncSrc0, 'export const LEGACY_SYNC_KEYS = [');
  t('SYNC_KEYS 提取完整（不是空表 / 截断）', syncKeys.length >= 40, `n=${syncKeys.length}`);
  t('LEGACY_SYNC_KEYS 覆盖已退役键 briefingChatLog',
    legacyKeys.includes('briefingChatLog'), legacyKeys.join(',') || '(空)');
  const allKeys = Array.from(new Set([...syncKeys, ...legacyKeys]));
  t('标签门禁覆盖实际同步键全集（当前键 + 退役键，去重后无遗漏）',
    allKeys.length === syncKeys.length + legacyKeys.length,
    `cur=${syncKeys.length} legacy=${legacyKeys.length} all=${allKeys.length}`);

  const uiKeys = ['title', 'desc', 'keepLocal', 'takeRemote', 'toastLocal', 'toastRemote', 'failed'];
  for (const k of uiKeys) {
    const key = `syncConflict.${k}`;
    t(`i18n 双语存在：${key}`, typeof zh[key] === 'string' && zh[key].length > 0 && typeof en[key] === 'string' && en[key].length > 0, `${zh[key] || '-'}`);
    t(`i18n 中英不重复：${key}`, zh[key] !== en[key], '');
  }
  const missingLabels = [];
  for (const sk of allKeys) {
    const key = `sync.key.${sk}`;
    const okZh = typeof zh[key] === 'string' && zh[key].length > 0 && zh[key] !== sk && !zh[key].includes('sync.key.');
    const okEn = typeof en[key] === 'string' && en[key].length > 0 && en[key] !== sk && !en[key].includes('sync.key.');
    if (!okZh || !okEn) {
      missingLabels.push(key);
      t(`i18n 标签缺失：${key}`, false, `zh=${zh[key] || '-'} en=${en[key] || '-'}`);
    }
  }
  if (missingLabels.length === 0) {
    t(`i18n：${allKeys.length} 个实际同步键标签齐全（中英，含 ${legacyKeys.length} 个退役键）`,
      true, `${syncKeys.length} current + ${legacyKeys.length} legacy`);
  } else {
    t(`i18n：实际同步键标签有 ${missingLabels.length} 个缺失`, false, `${missingLabels.length} missing`);
  }
  // 反向：词典里不能留下不属于全集的 sync.key.* 孤儿标签（否则删键后标签还在，掩盖真实缺口）
  const keyPrefix = 'sync.key.';
  const allSet = new Set(allKeys);
  const orphans = Object.keys(zh)
    .filter((k) => k.startsWith(keyPrefix))
    .map((k) => k.slice(keyPrefix.length))
    .filter((k) => !allSet.has(k));
  t('词典里的 sync.key.* 都属于实际同步键全集（没有孤儿标签）',
    orphans.length === 0, orphans.join(','));
}

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  | ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
