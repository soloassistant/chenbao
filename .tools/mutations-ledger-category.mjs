// 变异用例：分类改名 / 换图标 —— 数据层与页面接线（harness 分别是
// .tools/verify-ledger-invariants.mjs 与 .tools/verify-ledger-pages.mjs）
export default [
  {
    label: '数据层：内置分类也允许改名（冲突摘要的名字会失真）',
    file: 'src/data/ledger.ts',
    from: '  if (isBuiltinCategory(id)) return null;\n  const list = loadCategories();\n  const cur = list.find((c) => c.id === id);',
    to: '  const list = loadCategories();\n  const cur = list.find((c) => c.id === id);',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: '数据层：改名不再校验同向重名（能建出两个「餐饮」）',
    file: 'src/data/ledger.ts',
    from: '    if (list.some((c) => c.id !== id && c.name === trimmed && c.kind === cur.kind)) return null;',
    to: '    // MUT: 重名校验被删',
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: '数据层：名字不再截断到 8 字',
    file: 'src/data/ledger.ts',
    from: "    const trimmed = String(patch.name || '').trim().slice(0, 8);",
    to: "    const trimmed = String(patch.name || '').trim();",
    cmd: 'node .tools/verify-ledger-invariants.mjs'
  },
  {
    label: '页面：分类改名入口被摘掉（用户改不了自建分类的名字）',
    file: 'src/pages/ledger/index.tsx',
    from: "                          <Text className={styles.manageAction} onClick={() => openRename(c)}>",
    to: "                          <Text className={styles.manageAction} onClick={() => undefined}>",
    cmd: 'node .tools/verify-ledger-pages.mjs'
  },
  {
    label: '页面：分类图标选择被摘掉（图标永远是默认的 📦/📥）',
    file: 'src/pages/ledger/index.tsx',
    from: "                          <Text className={styles.manageAction} onClick={() => setIconTarget(c.id)}>",
    to: "                          <Text className={styles.manageAction} onClick={() => undefined}>",
    cmd: 'node .tools/verify-ledger-pages.mjs'
  }
];
