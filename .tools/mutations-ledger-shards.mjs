// 变异用例：记账账本按月分片（harness: node .tools/verify-ledger-shards.mjs）
// 每个 case 的 from 都必须在目标文件里**正好出现一次**（工具会断言）。
// 判据：真跑行为 —— 被测模块在 vm 里被真调用，同步层真连云端桩。
export default [
  {
    label: '新增不写分片（回到旧的单键 ⇒ 512KB 的老问题原封不动）',
    file: 'src/data/ledger.ts',
    from: '  const shardKey = ledgerShardKeyForDate(date);',
    to: '  const shardKey = LEDGER_KEYS.legacyEntries;',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '跨月改日期时不从旧分片移除（同一条 id 出现在两个月里 ⇒ 看起来像重复账）',
    file: 'src/data/ledger.ts',
    // 2026-12-12：旧分片清理失败**不再 return null**（新片已生效，对用户是成功），
    //   所以原锚点 `if (!writeShard(foundKey, oldRecs)) return null;` 已不存在。
    //   改成直接摘掉「从旧片 splice」这一句 —— 保留的仍是同一条判据：
    //   旧片里还留着这条 id，读侧去重之外必须能被门禁看见。
    from: '    oldRecs.splice(foundIdx, 1);',
    to: '    // MUT: 不清理旧分片',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '删除直接抹掉条目（不写墓碑 ⇒ 另一台设备合并时删除会复活）',
    file: 'src/data/ledger.ts',
    // 2026-12-12：删一条现在会**遍历每一片**写墓碑（同一 id 可能因跨片失败残留两份），
    //   原锚点 `return writeShard(key, withTombstone(...))` 已不存在。改成把墓碑换成硬删除，
    //   判据不变：不写墓碑 ⇒ 另一台设备合并时删除会复活。
    from: 'withTombstone(recs, id, Date.now())',
    to: 'recs.filter((e) => e.id !== id)',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '墓碑不带 date（分片归属靠它 ⇒ 删除标记不知道该放哪个月）',
    file: 'src/data/ledger.ts',
    from: '      out.push(typeof date === \'string\' ? { id, deletedAt, date } : { id, deletedAt });',
    to: '      out.push({ id, deletedAt });',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '旧单键不迁移（老用户的账本凭空消失）',
    file: 'src/data/ledger.ts',
    from: '  removeRaw(LEDGER_KEYS.legacyEntries);',
    to: '  // MUT: 不删旧键',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '迁移时不按月份分桶（旧条目全塞进当月 ⇒ 历史月份汇总失真）',
    file: 'src/data/ledger.ts',
    from: '    const key = ledgerShardKeyForRecord(r as { date?: unknown }, currentMonth());',
    to: '    const key = ledgerShardKey(currentMonth());',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '同步层不认键族（分片键被静默丢弃：不上行也不下行 ⇒ 又一次静默分叉）',
    file: 'src/services/cloudSync.ts',
    from: '  return syncKeyFamilyBase(key) !== null;',
    to: '  return false;',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '推送时不枚举本机的键族成员（分片键永远推不上去）',
    file: 'src/services/cloudSync.ts',
    from: '  for (const k of listLocalFamilyKeys()) {',
    to: '  for (const k of [] as string[]) {',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '分片键不按基键取条目级合并规则（两台设备各记一笔会互相抹掉）',
    file: 'src/services/cloudSync.ts',
    from: '  const base = syncKeyFamilyBase(key);\n  return base ? SYNC_MERGE_SPECS[base] : undefined;',
    to: '  return undefined;',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '分片键不按基键取删除占位值（删空时写出 undefined ⇒ 云端拿到坏值）',
    file: 'src/services/cloudSync.ts',
    from: '  if (base && Object.prototype.hasOwnProperty.call(REMOVE_PLACEHOLDER, base)) return REMOVE_PLACEHOLDER[base];',
    to: '  return undefined;',
    cmd: 'node .tools/verify-ledger-shards.mjs'
  },
  {
    label: '键族前缀写错（数据层与同步层口径漂移 ⇒ 分片键不被认领）',
    file: 'src/utils/syncKeyFamily.ts',
    from: "  { prefix: 'ledgerEntries#', base: 'ledgerEntries' }",
    to: "  { prefix: 'ledgerEntries@', base: 'ledgerEntries' }",
    cmd: 'node .tools/verify-ledger-shards.mjs'
  }
];
