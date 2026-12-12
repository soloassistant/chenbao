// 变异用例：记账域页面接线 —— 口径统一 / 冲突提示挂载 / 硬编码中文（harness: .tools/verify-ledger-pages.mjs）
export default [
  {
    label: '记账页的「本月」又改回手拼 1~31 号（与 AI 月度点评口径分叉）',
    file: 'src/pages/ledger/index.tsx',
    from: '  const monthList = useMemo(() => monthEntries(entries), [entries]);',
    to: '  const monthList = useMemo(() => filterByRange(entries, `${month}-01`, `${month}-31`), [entries, month]);',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '记账页的冲突提示去掉 only 过滤（记账页会冒出计划/购物的冲突）',
    file: 'src/pages/ledger/index.tsx',
    from: "      <SyncConflictHint only={['ledger']} />",
    to: '      <SyncConflictHint />',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: 'SyncConflictHint 的 only 过滤失效（过滤形同虚设）',
    file: 'src/components/SyncConflictHint/index.tsx',
    from: '  const scoped = only && only.length > 0 ? conflicts.filter((c) => only.some((p) => c.key.startsWith(p))) : conflicts;',
    to: '  const scoped = conflicts;',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: 'ledgerImport 的「跳过行数」退回硬编码中文（英文界面露中文）',
    file: 'src/pages/ledgerImport/index.tsx',
    from: "              {t('ledgerImport.skippedRows', { n: String(phase.result.skipped.length) })}",
    to: '              {`${phase.result.skipped.length} 行不计收支/转账，已跳过（不记入任何方向）`}',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: 'inbox 的「已记 N 笔」退回硬编码中文',
    file: 'src/pages/inbox/index.tsx',
    from: "            ? t('inbox.ledgerSavedSome', { saved: String(saved), total: String(bills.length) })",
    to: '            ? `已记 ${saved}/${bills.length} 笔，其余失败`',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  }
];
