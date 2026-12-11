/**
 * P0 批次门禁的变异用例（2026-12-05）
 *
 * 三条新门禁 + 一条基点既有欠账（verify-trial）各一条反向变异：
 * 把已知缺陷改回去，对应门禁必须变红，否则断言就是没有判别力的假绿。
 * 所有变异只临时改源码，mutation-verify 会逐字节恢复。
 */
export default [
  {
    label: '热点页：把 A/B 开发态开关改成恒真',
    file: 'src/pages/library/index.tsx',
    from: "const SHOW_AFFINITY_AB = process.env.NODE_ENV === 'development';",
    to: 'const SHOW_AFFINITY_AB = true;',
    cmd: 'node .tools/verify-p0-hotspot-ab-hidden.mjs'
  },
  {
    label: '收件箱：把完整提取结果重新打进 console',
    file: 'src/pages/inbox/index.tsx',
    from: "console.info('[InboxPage] extract done:', {",
    to: "console.info('[InboxPage] extract done:', result, {",
    cmd: 'node .tools/verify-inbox-log-privacy.mjs'
  },
  {
    label: '收件箱：确认入库失败时把勾选内容整包打进 console',
    file: 'src/pages/inbox/index.tsx',
    from: 'checked: checked.length',
    to: 'checked',
    cmd: 'node .tools/verify-inbox-log-privacy.mjs'
  },
  {
    label: '记账：新增载荷重新丢掉备注',
    file: 'src/utils/ledgerEntryForm.ts',
    from: '...(note ? { note } : {})',
    to: '...(false ? { note } : {})',
    cmd: 'node .tools/verify-ledger-entry-fields.mjs'
  },
  {
    label: '试用（基点欠账）：start_trial 改成接受客户端天数',
    file: '.tools/sql/v10-trial-7d.sql',
    from: 'CREATE OR REPLACE FUNCTION public.start_trial()',
    to: 'CREATE OR REPLACE FUNCTION public.start_trial(p_days integer)',
    cmd: 'node .tools/verify-trial.mjs'
  }
];
