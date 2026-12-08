/**
 * 变异用例：证明「记账导入 P0/P1」这条门禁**有判别力**（2026-11-29，记账域审计批次）。
 *
 * 为什么这批必须有独立变异：导入是**最容易静默算错账**的一段 ——
 * 页面不报错、toast 显示「导入成功」，但用户的账就是错的（收入被记成支出、
 * 同一份账单被写两遍、金额错 1000 倍）。
 * 静态断言证明不了这些 ⇒ 必须**真的把源码改坏**，看门禁会不会红。
 *
 * 契约同 mutations-*.mjs：
 *   · 每条变异指向本批新门禁 `node .tools/verify-ledger-import-p0.mjs`；
 *   · `from` 必须是目标文件里**唯一**存在的精确字符串（锚点漂移 = ERROR，不是 CAUGHT）；
 *   · 变异期间门禁必须**非零退出**（= 被抓住）；恢复后必须重新变绿。
 *
 * ⚠ 跑变异前**必须先提交**：.tools/mutation-verify.mjs 会拒绝变异
 *   「有未提交改动」的文件（避免动别人在飞的工作）⇒ 未提交时是 ERROR 不是 CAUGHT。
 */
export default [
  {
    // ① 方向兜底改回**恒等式**（改前就是这个样子）：
    //    没有「收/支」列时**收入行被记成支出**（¥8000 工资变支出）⇒ 月度收入 0、预算假超支。
    label: '方向兜底改回恒等式（无方向列时收入被记成支出）',
    file: 'src/utils/ledgerImport.ts',
    from: '  if (amount < 0) return { outcome: \'inferred\', kind: \'expense\' };\n  if (amount > 0) return { outcome: \'inferred\', kind: \'income\' };',
    to: '  if (amount < 0) return { outcome: \'inferred\', kind: \'expense\' };\n  if (amount > 0) return { outcome: \'inferred\', kind: \'expense\' }; /* MUT: 恒等式兜底 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ①b 方向判不出时**默认成支出**（改前的 normalizeLedgerKind 就是 `if (amount > 0) return 'expense'`）
    //    ⇒ 认不出的方向值不再拒收，而是被悄悄记成支出。
    label: '方向判不出时默认成支出（不再拒收该行）',
    file: 'src/utils/ledgerImport.ts',
    from: '    return {\n      outcome: \'unknown\',\n      detail: `方向值「${s}」认不出（只认 支出/收入/支/收/借/贷/不计收支/转账）`\n    };',
    to: '    return { outcome: \'explicit\', kind: \'expense\' }; /* MUT: 认不出就当支出 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ② 方向白名单去掉单字「支」（审计要求补「支/收」）⇒ 银行流水写「支」的行被拒收。
    label: '方向白名单去掉单字「支」「收」',
    file: 'src/utils/ledgerImport.ts',
    from: '  支: \'expense\',\n  收: \'income\',',
    to: '  /* MUT: 单字支/收 不认 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ③ 「不计收支」不再整行跳过 ⇒ 变成一支幻影支出（收入/支出都错）。
    label: '「不计收支」不再整行跳过（变成幻影支出）',
    file: 'src/utils/ledgerImport.ts',
    from: '    if (KIND_NEUTRAL_PATTERN.test(s)) {\n      return { outcome: \'neutral\', detail: `「${s}」不计入收支方向` };\n    }',
    to: '    /* MUT: 不再跳过不计收支 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ④ addEntry **不落** externalId（改前的行为）⇒ 首次导入后本机条目只剩「cmp:」键，
    //    再解析同一份文件仍是「ext:」键 ⇒ 键永不相等 ⇒ 同一份账单被全量再写一遍。
    label: 'addEntry 不落 externalId（重复导入全量再写一遍）',
    file: 'src/data/ledger.ts',
    from: '    ...(externalId ? { externalId } : {}),',
    to: '    /* MUT: 不落 externalId */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑤ 导入页写入时**不带**交易号 ⇒ 写盘后就没有稳定的去重键。
    label: '导入页写入时不带交易号',
    file: 'src/pages/ledgerImport/index.tsx',
    from: '          date: e.date,\n          externalId: e.externalId\n        };\n        const ok = await apiLedgerAdd(payload);\n        if (ok) written += 1;\n        else failed.push({ row: i + 1,',
    to: '          date: e.date\n        };\n        const ok = await apiLedgerAdd(payload);\n        if (ok) written += 1;\n        else failed.push({ row: i + 1,',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑥ 忽略导出 JSON 里的分类（改前的行为）⇒ 换设备/恢复备份时用户自建分类下的条目整批拒收。
    label: '忽略导出 JSON 里带回来的分类（换设备时条目整批被拒收）',
    file: 'src/utils/ledgerImport.ts',
    from: '    const exportedCats = readExportedCategories(j.categories);',
    to: '    const exportedCats: LedgerCategory[] = []; /* MUT: 忽略导出里的分类 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑦ 换设备时**不建**分类 ⇒ 导出带回来的分类在本机不存在 ⇒ 条目写不进去。
    label: '换设备时不先建分类（导出带回来的分类写不进去）',
    file: 'src/pages/ledgerImport/index.tsx',
    from: '    const created = await addCategory(c.name, c.kind, c.icon);\n    if (created) map[c.id] = created.id;',
    to: '    /* MUT: 不建分类，也不回填本机 id */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑧ 无交易号时**也**去重（退化成「同日+同向+同额+同类」）⇒ 同一天两笔 ¥25.50 的
    //    午饭和晚饭只剩一条 ⇒ 用户的真实消费被静默删掉。
    label: '无交易号时也去重（同日同额两笔真实消费被误删）',
    file: 'src/utils/ledgerImport.ts',
    from: '  return `${date}|${kind}|${Math.round(amount * 100)}|${categoryId}|${note || \'\'}`;',
    to: '  return `${date}|${kind}|${Math.round(amount * 100)}|${categoryId}`; /* MUT: 键里没有备注 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑨ 确认页**不列**将写入的每一行（改前只给总数）⇒ P0 类错误完全不可察觉。
    label: '确认页不列将写入的每一行（只给总数）',
    file: 'src/pages/ledgerImport/index.tsx',
    from: '                {buildLedgerPreviewRows(phase.result, phase.categories).map((row) => (',
    to: '                {([] as any[]).map((row) => (',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑩ 金额只去逗号（改前的行为）⇒ 欧洲写法 '1.234,50' 被读成 **1.23**（错 1000 倍）。
    label: '金额只去逗号（欧洲写法 1.234,50 被读成 1.23）',
    file: 'src/utils/ledgerImport.ts',
    from: '  let s = String(raw == null ? \'\' : raw).replace(/[¥￥元\\s]/g, \'\').trim();',
    to: '  let s = String(raw == null ? \'\' : raw).replace(/[¥￥元\\s,]/g, \'\').trim(); /* MUT: 逗号一律删 */',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑪ CSV 只按**名字**匹配分类（改前的行为）⇒ 分类改名后重导静默落到「其他支出」。
    label: 'CSV 只按分类名匹配（改名后重导落到「其他支出」）',
    file: 'src/utils/ledgerImport.ts',
    from: '  const wantId = String(categoryId == null ? \'\' : categoryId).trim();\n  if (wantId) {',
    to: '  const wantId = \'\'; /* MUT: 不按 id 命中 */\n  if (wantId) {',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑫ 记一笔又**默认取比价最低价**（改前的行为）⇒ 用户按贵的那家买时账本少记，备注平台也写错。
    label: '记一笔默认取比价最低价',
    file: 'src/pages/shopping/index.tsx',
    from: '  const recordExpense = (item: ShoppingItem) => {\n    // 无论有没有比价记录，都问用户实际成交价（绝不替他决定花了多少）\n    setPriceDialog({ kind: \'expense\', item });\n  };',
    to: '  const recordExpense = (item: ShoppingItem) => {\n    const prices = (item.prices || []).map((p) => Number(p.price)).filter((p) => Number.isFinite(p) && p > 0);\n    const amount = prices.length > 0 ? Math.min(...prices) : Number(item.targetPrice || 0);\n    void writeExpense(item, amount); /* MUT: 默认最低价 */\n  };',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑬ 价格解析回到「取串里第一组数字」（改前的 PRICE_PATTERN）
    //    ⇒ "iPhone 15 Pro 256G" 被当成 15 元，而这个错价会**直接写进账本**。
    label: '价格解析取第一组数字（iPhone 15 Pro 256G 被当成 15 元）',
    file: 'src/pages/shopping/index.tsx',
    from: '  if (!/^[¥￥元块]*$/.test(tail)) return null; // 价格必须是串尾',
    to: '  // MUT: 价格不必在串尾（取到第一组数字就当价格）',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑭（2026-12-08 P2-1）无方向列 + 金额全为正时**不再判歧义** ⇒ 退回按符号推成「收入」，
    //    支出整批变成收入、分类全部落「其他收入」。新断言必须红。
    label: 'P2-1 无方向列全正数时退回按符号推断（支出变收入）',
    file: 'src/utils/ledgerImport.ts',
    from:
      "    const directionAmbiguous = !kindColumn && !hasNegativeAmount;\n    const assumedKind: LedgerKind | null = directionAmbiguous ? ctx.directionOverride || 'expense' : null;",
    to:
      '    const directionAmbiguous = false; /* MUT: 退回按符号推断 */\n    const assumedKind: LedgerKind | null = null;',
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  },
  {
    // ⑮（2026-12-08 P2-1）默认方向从「支出」改成「收入」⇒ 又一次把支出记成收入（改前的症状）。
    label: 'P2-1 默认方向改成收入（支出被记成收入）',
    file: 'src/utils/ledgerImport.ts',
    from:
      "    const assumedKind: LedgerKind | null = directionAmbiguous ? ctx.directionOverride || 'expense' : null;",
    to:
      "    const assumedKind: LedgerKind | null = directionAmbiguous ? ctx.directionOverride || 'income' : null; /* MUT: 默认收入 */",
    cmd: 'node .tools/verify-ledger-import-p0.mjs'
  }
];
