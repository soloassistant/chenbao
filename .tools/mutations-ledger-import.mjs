/**
 * 变异用例：证明「记账导入管线」这条门禁**有判别力**。
 *
 * 2026-11-27 新增。导入是**最容易静默算错账**的一段：日期口径、金额正负、分类方向、
 * 去重、脏数据。任何一条判错，用户看到的账就是错的，而页面不会报错 ⇒ 只能靠行为级断言守。
 *
 * 契约同 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 金额归一不认负号 ⇒ 支出被记成收入（用户看到月汇总凭空多出一大截）
    // （2026-11-29 锚点更新：normalizeLedgerAmount 重写后符号拆到 sign 变量，
    //   原锚点 `const n = Number(s)` 已不存在；改锚到符号应用行，变异语义不变）
    label: '金额归一丢掉负号（支出被记成收入）',
    file: 'src/utils/ledgerImport.ts',
    from: '  return Math.round(sign * n * 100) / 100;',
    to: '  return Math.round(Math.abs(sign) * n * 100) / 100; /* MUT */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 日期归一不校验真实存在性 ⇒ '2026-02-30' 变成 3 月 2 日（账记到错误那天）
    label: '日期归一不校验真实日期（2 月 30 日落到 3 月）',
    file: 'src/utils/ledgerImport.ts',
    from: "  if (dt.getFullYear() !== y || dt.getMonth() + 1 !== mo || dt.getDate() !== d) return null;",
    to: '  /* MUT: no real-date check */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 分类解析不校验方向 ⇒ 「工资」这种收入分类能被记成支出（月度汇总出现荒谬抵消）
    label: '分类解析不校验方向（收入分类能被记成支出）',
    file: 'src/utils/ledgerImport.ts',
    from: '    const hit = categories.find((c) => c.name === want && c.kind === kind);',
    to: '    const hit = categories.find((c) => c.name === want); /* MUT */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 去重被跳过 ⇒ 同一笔账重复导入会翻倍（用户看到同一顿饭付了两次）
    label: '去重被跳过（同一笔账重复导入会翻倍）',
    file: 'src/utils/ledgerImport.ts',
    from: '    if (seen.has(key)) {',
    to: '    if (false && seen.has(key)) { /* MUT */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 认不出格式时不再拒收（整批）⇒ 脏数据被当成 0 条"成功导入"，用户以为导进去了
    label: '认不出格式时静默通过（脏数据被当成成功导入）',
    file: 'src/utils/ledgerImport.ts',
    from: "      result.rejected.push({ row: 0, reason: 'batch', detail: '这份文件里找不到账单表头（需要同时有「日期/交易时间」与「金额」两列）' });",
    to: '      /* MUT: no batch rejection */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 本机导出 CSV 的表头认不出来 ⇒ 自己导出的文件导不回来（换设备/备份恢复断链）
    label: '认不出本机导出的 CSV 表头（导出的文件导不回来）',
    file: 'src/utils/ledgerImport.ts',
    from: '  if (APP_CSV_HEADER_LOWER.every((h) => head.includes(h))) return \'app-csv\';',
    to: '  /* MUT: app-csv not detected */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // GBK 分支被去掉 ⇒ 支付宝账单（GBK）整批拒收 ⇒ 用户看到的就是"导入不了"
    label: '去掉 GBK 分支（支付宝账单整批拒收）',
    file: 'src/utils/ledgerImport/decode.ts',
    from: '  try {\n    const gbk = factory(\'gbk\');',
    to: '  try {\n    if (true) throw new Error(\'MUT: no gbk\');\n    const gbk = factory(\'gbk\');',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 表头定位用精确匹配 ⇒ 微信账单的「金额(元)」列认不出 ⇒ 表头行找不到 ⇒ 整批拒收
    label: '表头定位用精确匹配（认不出「金额(元)」列）',
    file: 'src/utils/ledgerImport.ts',
    from: '    if (hasAlias(head, BILL_ALIASES.date) && hasAlias(head, BILL_ALIASES.amount)) return i;',
    to: '    if (BILL_ALIASES.date.some((n) => head.includes(n.toLowerCase())) && BILL_ALIASES.amount.some((n) => head.includes(n.toLowerCase()))) return i; /* MUT: exact */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // 去重不看交易单号 ⇒ 同一天两笔同额的真实消费被误删（用户的钱少了但页面没报错）
    label: '去重不看交易单号（同额两笔真实消费被误删）',
    file: 'src/utils/ledgerImport.ts',
    from: "    e.externalId ? `ext:${e.externalId}` : `cmp:${dupKey(e.date, e.kind, e.amount, e.categoryId, e.note)}`;",
    to: '    `cmp:${dupKey(e.date, e.kind, e.amount, e.categoryId, e.note)}`; /* MUT: ignore externalId */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  },
  {
    // xlsx 读取被跳过 ⇒ 微信账单（.xlsx）整批拒收
    label: '不读 xlsx（微信账单整批拒收）',
    file: 'src/utils/ledgerImport.ts',
    from: '      if (isZipContainer(input)) {',
    to: '      if (false && isZipContainer(input)) { /* MUT: no xlsx */',
    cmd: 'node .tools/verify-ledger-import.mjs'
  }
];
