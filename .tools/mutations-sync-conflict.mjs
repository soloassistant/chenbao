/**
 * 变异用例：证明「跨设备同步冲突裁决」这条门禁**有判别力**。
 *
 * 2026-11-27 新增 G12 相关用例：冲突判定**不能只信写入设备的本地时钟**。
 *   client_ts 是写入那台设备的时钟；设备时钟一偏，另一台设备的修改会被**静默覆盖**
 *   （本地干净时走 overwrite，连冲突提示都不出）⇒ 用户的数据就这么没了。
 *   修复：拿服务端写库时间（updated_at）当参照，偏差过大就不许静默覆盖，
 *   一律降级成冲突交给用户裁决。
 *
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 偏差过大时仍允许 overwrite ⇒ 回到"静默覆盖"，这是 G12 要消灭的那件事
    label: '时钟偏差过大时仍静默覆盖（overwrite 不降级为 conflict）',
    file: 'src/utils/syncConflict.ts',
    from: "  if (outcome === 'overwrite' && isClockSkewed(input.skewMs, thresholdMs)) return 'conflict';",
    to: "  if (false && outcome === 'overwrite' && isClockSkewed(input.skewMs, thresholdMs)) return 'conflict'; /* MUT */",
    cmd: 'node .tools/verify-sync-conflict.mjs'
  },
  {
    // 阈值放大到 1 年 ⇒ 任何偏差都算"没偏" ⇒ 等于没修
    label: '时钟偏差阈值被放大到失去意义',
    file: 'src/utils/syncConflict.ts',
    from: 'export const CLOCK_SKEW_THRESHOLD_MS = 5 * 60 * 1000;',
    to: 'export const CLOCK_SKEW_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000; /* MUT */',
    cmd: 'node .tools/verify-sync-conflict.mjs'
  },
  {
    // 偏差估计改用均值 ⇒ 一行离群值就能把结论带偏
    label: '时钟偏差估计用均值（离群值带偏结论）',
    file: 'src/utils/syncConflict.ts',
    from: '  const mid = Math.floor(diffs.length / 2);\n  return diffs.length % 2 ? diffs[mid] : Math.round((diffs[mid - 1] + diffs[mid]) / 2);',
    to: '  return Math.round(diffs.reduce((a, b) => a + b, 0) / diffs.length); /* MUT: mean */',
    cmd: 'node .tools/verify-sync-conflict.mjs'
  },
  {
    // 接线层：拉取时不传偏差 ⇒ 判定永远按"时钟可信"走
    label: '拉取时不再传时钟偏差（判定退回只信 client_ts）',
    file: 'src/services/cloudSync.ts',
    from: 'const outcome = classifyPullWithSkew({ remoteTs, metaTs, localValue, confirmedHash: confirm[row.key], skewMs });',
    to: "const outcome = classifyPullWithSkew({ remoteTs, metaTs, localValue, confirmedHash: confirm[row.key] }); /* MUT: no skew */",
    cmd: 'node .tools/verify-sync-conflict.mjs'
  },
  {
    // 取版本时不取服务端时间 ⇒ 拿不到参照，偏差无从估计
    label: '拉取不再取服务端时间（updated_at）',
    file: 'src/services/cloudDb.ts',
    from: "let q = db.from('user_kv').select('key, value, client_ts, updated_at').order('key');",
    to: "let q = db.from('user_kv').select('key, value, client_ts').order('key'); /* MUT */",
    cmd: 'node .tools/verify-sync-conflict.mjs'
  }
];
