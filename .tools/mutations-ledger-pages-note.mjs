// 变异用例：记账页面接线约定 —— 补记/备注入口（harness: .tools/verify-ledger-pages.mjs）
export default [
  {
    label: '记账页不渲染备注输入（补记/备注入口被摘掉）',
    file: 'src/pages/ledger/index.tsx',
    from: '              className={styles.entryNoteInput}',
    to: '              className={styles.entryNoteInputMUT}',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '编辑态不再强制展开备注/日期行（用户看不到原值就保存 ⇒ 备注被清空）',
    file: 'src/pages/ledger/index.tsx',
    from: '        {moreOpen || editingId ? (',
    to: '        {moreOpen ? (',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '编辑时不回填日期（补记的原日期看不到）',
    file: 'src/pages/ledger/index.tsx',
    from: '    setDate(e.date);',
    to: '    setDate("");',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '录入载荷不再走纯函数（页面自己拼载荷 ⇒ 口径与数据层分叉）',
    file: 'src/pages/ledger/index.tsx',
    from: '      const r = buildLedgerEntryPayload(',
    to: '      const r = { ok: true, payload: { amount: Number(amount), kind: tab, categoryId: pickedCategory, date: today } };',
    cmd: 'node .tools/verify-ledger-pages.mjs'
  }
];
