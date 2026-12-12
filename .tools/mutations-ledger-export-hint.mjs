// 变异用例：导出列提示与实际 CSV 表头逐列对齐（harness: .tools/verify-ledger-export-hint.mjs）
// 守的是「文案与数据各说各话」：提示少列/多列都必须红。
// ⚠️ 锚点必须与 src/store/language*.ts 的**当前**文案逐字一致，否则变异没打上 ⇒ 假绿。
export default [
  {
    label: '中文提示少写一列（交易号）',
    file: 'src/store/language.ts',
    from: "  'ledger.exportColumnsHint': 'CSV 共 9 列：条目 id、日期、收支类型、分类 id（categoryId）、分类（categoryName）、金额、备注、创建时间、交易号（externalId）',",
    to: "  'ledger.exportColumnsHint': 'CSV 共 9 列：条目 id、日期、收支类型、分类 id（categoryId）、分类（categoryName）、金额、备注、创建时间',",
    cmd: 'node .tools/verify-ledger-export-hint.mjs'
  },
  {
    label: '英文提示少写一列（externalId）',
    file: 'src/store/language.en.ts',
    from: "  'ledger.exportColumnsHint': 'CSV columns: id, date, kind, categoryId, categoryName, amount, note, createdAt, externalId',",
    to: "  'ledger.exportColumnsHint': 'CSV columns: id, date, kind, categoryId, categoryName, amount, note, createdAt',",
    cmd: 'node .tools/verify-ledger-export-hint.mjs'
  },
  {
    label: 'CSV 加了一列但提示没跟着改（文案与数据分叉）',
    file: 'src/utils/ledgerExport.ts',
    from: "const CSV_HEADER = 'id,date,kind,categoryId,categoryName,amount,note,createdAt,externalId';",
    to: "const CSV_HEADER = 'id,date,kind,categoryId,categoryName,amount,note,createdAt,externalId,channel';",
    cmd: 'node .tools/verify-ledger-export-hint.mjs'
  }
];
