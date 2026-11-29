// 入口：被 esbuild 编译成 iife 后在 vm 里求值（verify-sync-conflict.mjs 的配套文件）。
// 本模块纯逻辑，不引 Taro/React。
// 变量名别叫 t；别用 export（vm 无 ESM 解析器）。
import {
  stableStringify,
  valueHash,
  classifyPull,
  classifyPullWithSkew,
  estimateClockSkew,
  isClockSkewed,
  mergeConflicts,
  withoutConflicts
} from '@/utils/syncConflict';

const out = {
  // 1. 规范化序列化：内容相同、键序不同 → 串相同（防 JSONB 回包键序差异误报冲突）
  stableOrderA: stableStringify({ a: 1, b: [1, 2], c: { x: 1, y: 2 } }),
  stableOrderB: stableStringify({ c: { y: 2, x: 1 }, b: [1, 2], a: 1 }),
  stableArray: stableStringify([{ b: 1, a: 2 }]),
  stableScalar: stableStringify('x'),
  // 2. 值哈希：同内容同哈希、异内容异哈希
  hashPlain: valueHash({ a: 1, b: 2 }),
  hashReordered: valueHash({ b: 2, a: 1 }),
  hashDiff: valueHash({ a: 1, b: 3 }),
  hashArrVsObj: valueHash([1, 2]) + '|' + valueHash({ 0: 1, 1: 2 }),
  // 3. classifyPull 矩阵
  pullSkipOlder: classifyPull({ remoteTs: 100, metaTs: 200, localValue: { v: 1 }, confirmedHash: 'zzz' }),
  pullSkipEqual: classifyPull({ remoteTs: 200, metaTs: 200, localValue: { v: 1 }, confirmedHash: 'zzz' }),
  pullRestoreEmpty: classifyPull({ remoteTs: 300, metaTs: 200, localValue: undefined, confirmedHash: undefined }),
  pullRestoreNoLocalButConfirmed: classifyPull({ remoteTs: 300, metaTs: 200, localValue: undefined, confirmedHash: 'abc' }),
  pullOverwriteClean: classifyPull({
    remoteTs: 300,
    metaTs: 200,
    localValue: { v: 1 },
    confirmedHash: valueHash({ v: 1 })
  }),
  pullOverwriteCleanReordered: classifyPull({
    remoteTs: 300,
    metaTs: 200,
    localValue: { b: 2, a: 1 },
    confirmedHash: valueHash({ a: 1, b: 2 })
  }),
  pullConflictDirty: classifyPull({
    remoteTs: 300,
    metaTs: 200,
    localValue: { v: 2 },
    confirmedHash: valueHash({ v: 1 })
  }),
  pullConflictNeverPushed: classifyPull({
    remoteTs: 300,
    metaTs: 200,
    localValue: { v: 1 },
    confirmedHash: undefined
  }),
  // 4. 冲突列表合并 / 移除
  mergeResult: mergeConflicts(
    [{ key: 'a', remoteTs: 1, remoteValue: 1, localTs: 10, at: 1 }],
    [
      { key: 'a', remoteTs: 2, remoteValue: 2, localTs: 5, at: 2 }, // 同键旧本地时间：不覆盖
      { key: 'b', remoteTs: 2, remoteValue: 2, localTs: 5, at: 2 }
    ]
  ).map((c) => c.key + ':' + c.remoteTs),
  mergeNewerWins: mergeConflicts(
    [{ key: 'a', remoteTs: 1, remoteValue: 1, localTs: 10, at: 1 }],
    [{ key: 'a', remoteTs: 2, remoteValue: 2, localTs: 20, at: 2 }]
  ).map((c) => c.key + ':' + c.remoteTs),
  withoutResult: withoutConflicts(
    [
      { key: 'a', remoteTs: 1, remoteValue: 1, localTs: 10, at: 1 },
      { key: 'b', remoteTs: 1, remoteValue: 1, localTs: 10, at: 1 }
    ],
    ['a']
  ).map((c) => c.key),
  // 5. G12（2026-11-27）：时钟偏差 ⇒ 不许静默覆盖
  //   偏差估计：取中位数（抗离群），正数 = 设备快
  skewNormal: estimateClockSkew([
    { clientTs: 1000000, serverTs: 1000100 },
    { clientTs: 2000000, serverTs: 2000200 }
  ]),
  skewDeviceAhead: estimateClockSkew([
    { clientTs: 1000000, serverTs: 1000000 - 3600000 }, // 设备快 1 小时
    { clientTs: 2000000, serverTs: 2000000 - 3600000 }
  ]),
  skewWithOutlier: estimateClockSkew([
    { clientTs: 1000000, serverTs: 1000100 },
    { clientTs: 2000000, serverTs: 2000200 },
    { clientTs: 3000000, serverTs: 3000000 - 86400000 } // 一行离群（网络/并发）
  ]),
  skewEmpty: estimateClockSkew([]),
  // 偏差阈值判定
  skewedSmall: isClockSkewed(60 * 1000),
  skewedBig: isClockSkewed(60 * 60 * 1000),
  // 判定降级：本地干净 + 远端更新 + 偏差过大 ⇒ 不覆盖，改成冲突交人裁决
  pullOverwriteCleanSkewed: classifyPullWithSkew({
    remoteTs: 300,
    metaTs: 200,
    localValue: { v: 1 },
    confirmedHash: valueHash({ v: 1 }),
    skewMs: 60 * 60 * 1000
  }),
  pullOverwriteCleanNotSkewed: classifyPullWithSkew({
    remoteTs: 300,
    metaTs: 200,
    localValue: { v: 1 },
    confirmedHash: valueHash({ v: 1 }),
    skewMs: 30 * 1000
  }),
  // 偏差过大时，restore（本地没这个键）仍照旧：用远端填上不破坏任何东西
  pullRestoreSkewed: classifyPullWithSkew({
    remoteTs: 300,
    metaTs: 200,
    localValue: undefined,
    confirmedHash: undefined,
    skewMs: 60 * 60 * 1000
  }),
  // 偏差过大时，skip（远端不比本地新）仍照旧：不破坏
  pullSkipSkewed: classifyPullWithSkew({
    remoteTs: 100,
    metaTs: 200,
    localValue: { v: 1 },
    confirmedHash: 'zzz',
    skewMs: 60 * 60 * 1000
  })
};
console.log(JSON.stringify(out));
