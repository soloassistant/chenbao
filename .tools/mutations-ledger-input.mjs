// 变异用例：记账录入输入归一化（harness: .tools/verify-ledger-input.mjs）
// 守的是补记/备注这条链路的口径：日期校验、留空语义、备注截断、金额精度。
export default [
  {
    label: '日期留空不再回落 fallback（新增时也不给今天 ⇒ 补记入口直接废掉）',
    file: 'src/utils/ledgerInput.ts',
    from: "  if (!v) return { ok: true, date: fallback };",
    to: "  if (!v) return { ok: false, reason: 'invalid' };",
    cmd: 'node .tools/verify-ledger-input.mjs'
  },
  {
    label: '放宽日期校验（2026-02-30 这类不存在的日期被放行）',
    file: 'src/utils/ledgerInput.ts',
    from: "  if (!isValidLedgerDate(v)) return { ok: false, reason: 'invalid' };",
    to: "  if (!isValidLedgerDate(v)) return { ok: true, date: v };",
    cmd: 'node .tools/verify-ledger-input.mjs'
  },
  {
    label: '备注不再截断到 100 字（超长备注进载荷）',
    file: 'src/utils/ledgerInput.ts',
    from: '  return raw.trim().slice(0, LEDGER_NOTE_MAX);',
    to: '  return raw.trim();',
    cmd: 'node .tools/verify-ledger-input.mjs'
  },
  {
    label: '编辑时日期留空也把 date 写进载荷（清空输入框会把账目改日期）',
    file: 'src/utils/ledgerInput.ts',
    from: '      ...(raw ? { date: d.date } : {})',
    to: '      ...(raw ? { date: d.date } : { date: d.date })',
    cmd: 'node .tools/verify-ledger-input.mjs'
  },
  {
    label: '新增载荷不再四舍五入到分（3.456 原样进账本 ⇒ 汇总出现分位误差）',
    file: 'src/utils/ledgerInput.ts',
    // 2026-12-12：取整已收口到 utils/money 的 roundMoney（Math.round(x*100)/100 会把 1.005 读成 1.00），
    //   锚点跟着改 —— 否则变异打不上，1.005 这条「判别力自证」就是假绿。
    from: '      amount: roundMoney(amount),\n      kind: input.kind,',
    to: '      amount,\n      kind: input.kind,',
    cmd: 'node .tools/verify-ledger-input.mjs'
  },
  {
    label: '新增时金额校验放宽（0 元也能记账）',
    file: 'src/utils/ledgerInput.ts',
    from: "  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'amount' };\n  const d = normalizeLedgerDateInput(input.date, today);",
    to: "  if (!Number.isFinite(amount)) return { ok: false, reason: 'amount' };\n  const d = normalizeLedgerDateInput(input.date, today);",
    cmd: 'node .tools/verify-ledger-input.mjs'
  }
];
