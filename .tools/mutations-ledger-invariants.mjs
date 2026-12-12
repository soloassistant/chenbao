// 变异用例：记账数据层不变量（harness: .tools/verify-ledger-invariants.mjs）
// 每个 case 的 from 都必须在目标文件里**正好出现一次**（工具会断言）。
// 判据：不靠「符号出现过」，而是真跑行为 —— 被测模块在 vm 里被真调用。
export default [
  {
    label: '去掉 removeCategory 的内置分类保护（内置分类可被删 ⇒ 分类表能空 ⇒ 复活路径打开）',
    file: 'src/data/ledger.ts',
    from: '  if (isBuiltinCategory(id)) return false;',
    to: '  // MUT: 内置保护被删',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: 'ensureCategories 无条件写回默认分类（删掉的自定义分类被复活）',
    file: 'src/data/ledger.ts',
    from: '  if (existing.length > 0) return ensureSubscriptionCategory(existing);',
    to: '  writeRaw(LEDGER_KEYS.categories, DEFAULT_CATEGORIES);\n  if (existing.length > 0) return DEFAULT_CATEGORIES;',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: 'removeEntry 直接抹掉条目（不再写墓碑 ⇒ 跨端会复活）',
    file: 'src/data/ledger.ts',
    // 2026-12-02（按月分片）：删除写进**条目所在的那个分片**，锚点跟着改。
    from: '    return writeShard(key, withTombstone(recs, id, Date.now()));',
    to: '    return writeShard(key, recs.filter((e) => e.id !== id));',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: '还原 updateEntry 的展开顺序 bug（备注清不掉）',
    file: 'src/data/ledger.ts',
    from: '    note,\n    // 2026-11-29（G14）：改动即刷新条目时间戳',
    to: '    ...(note ? { note } : {}),\n    // 2026-11-29（G14）：改动即刷新条目时间戳',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: '去掉 addEntry 的分类方向校验（工资能被记成支出）',
    file: 'src/data/ledger.ts',
    from: '  if (!cat || cat.kind !== payload.kind) return null;',
    to: '  if (!cat) return null;',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: 'loadEntries 不过滤墓碑/脏数据（删掉的账又出现在统计里）',
    file: 'src/data/ledger.ts',
    from: '  return list.filter((e): e is LedgerEntry => isValidEntry(e));',
    to: '  return list as LedgerEntry[];',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  }
];
