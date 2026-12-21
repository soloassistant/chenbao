/**
 * mutations-paper-bulk-selfassess —— 「批量抽取产物 → 站内自评链路」的判定逻辑变异集。
 *
 * ## 变异打在哪儿
 *
 * 判定逻辑抽在**一份**共享纯函数里：`src/services/paperBulkSelfAssess.ts`
 * （`bulkQpKey` / `bulkPaperUsable` / `bulkGroupOf` / `bulkUnitOf` /
 *   `buildBulkSelfAssessPapers`）。
 * 门禁 `.tools/verify-paper-bulk-selfassess.mjs` 用 esbuild 打包后**直接调用**它们，
 * 用**构造输入**断言行为（不读源码正则 —— AGENTS.md 规则 18）。
 *
 * ⚠ 目标文件是 **TypeScript**：门禁每次运行都重新 esbuild 打包 ⇒ 改源文件即改实现，
 *   变异照样被抓住（不需要额外的打包步骤）。
 *
 * ## 变异写法
 *
 * 锚点必须在目标文件里**正好出现 1 次**；`to` 与 `from` 不同。
 * 跑法：`node .tools/mutation-verify.mjs .tools/mutations-paper-bulk-selfassess.mjs`
 */
export default [
  {
    label: '接线：ms key 不再换成 qp key（站内取不到卷）',
    file: '.tools/lib/paper-bulk-selfassess.mjs',
    from: "return raw.replace('_ms_', '_qp_');",
    to: 'return raw;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '判定：对账判据不再看小问级官方总分（所有卷都判成对账通过）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '  const parts = bulkPartTotals(record);\n  if (!parts.length) return false;',
    to: '  const parts = [];\n  if (!parts.length) return false;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '判定：封面总分读不到（0）也放过',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: 'if (!Number.isFinite(declared) || declared <= 0) return false;',
    to: 'if (!Number.isFinite(declared)) return false;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '判定：官方总分对账放松成「≥」（多算的分也算对账通过）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: 'return sum === declared;',
    to: 'return sum >= declared;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '分组：大题号不再取小问号的数字前缀',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: 'return m ? m[1] : raw;',
    to: 'return raw;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '单元：有逐点给分点时也退化成整题给分',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "pointKind: hasPoints ? 'code' : 'single',",
    to: "pointKind: 'single',",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '单元：把「我们还没抽到」谎报成「官方没给逐点分值」',
    file: 'src/services/paperBulkSelfAssess.ts',
    from:
      "'本站自动抽取还没拿到这一小问的**逐点分值** ⇒ 只能整题给分（官方 ms 是逐点给分的）。'",
    to: "'官方未给逐点分值 ⇒ 整题给分。'",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '单元：官方分值写成 0（自评上限归零）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '    mark,\n    cap: mark,',
    to: '    mark: 0,\n    cap: mark,',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '过滤：不再要求站内有题面副本',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '    if (!rec.qpUrl) continue;',
    to: '    /* 变异：不再检查题面副本 */',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '分组：每个小问各自成一个大题（不再按数字前缀聚合）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: 'const g = u.group || u.no;',
    to: 'const g = u.no;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '明细：多套解法不再切分支（EITHER/OR 直加 ⇒ 分值翻倍）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: '  const branches = splitAlternativeBranches(list);',
    to: '  const branches = [];',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '单元：零分给分点不再过滤（表头噪声混进勾选清单）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from:
      "    .filter((p) => Array.isArray(p) && Number(p[1]) > 0)\n    .map((p) => ({ code: String(p[0] || '').trim(), mark: Number(p[1]) || 0, text: String(p[2] || '') }));",
    to:
      "    .filter((p) => Array.isArray(p))\n    .map((p) => ({ code: String(p[0] || '').trim(), mark: Number(p[1]) || 0, text: String(p[2] || '') }));",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '单元：官方没给编号的给分点又被过滤掉（1524 份退化成整题给分）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "    .filter((p) => Array.isArray(p) && Number(p[1]) > 0)\n    .map((p) => ({ code: String(p[0] || '').trim(),",
    to: "    .filter((p) => Array.isArray(p) && String(p[0] || '').trim())\n    .map((p) => ({ code: String(p[0] || '').trim(),",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '瘦身：totalMark 缺省时不再从给分点求和（写成 0 ⇒ 整卷对账崩）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '      : (p.points || []).reduce((a, x) => a + (Number(x[1]) || 0), 0)',
    to: '      : 0',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: 'wire：三元组解码错位（官方码读成了分值）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "    .map((p) => ({ code: String(p[0] || '').trim(), mark: Number(p[1]) || 0, text: String(p[2] || '') }));",
    to: "    .map((p) => ({ code: String(p[1] || '').trim(), mark: Number(p[1]) || 0, text: String(p[2] || '') }));",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: 'wire：小问总分从三元组求和时读错位置（读成官方码）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '      : (p.points || []).reduce((a, x) => a + (Number(x[1]) || 0), 0)',
    to: '      : (p.points || []).reduce((a, x) => a + (Number(x[0]) || 0), 0)',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: 'wire：msUrl 省略时不再由 qpUrl 派生（3456 份拿不到评分标准直链）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "  if (typeof record.msUrl === 'string') return record.msUrl;",
    to: "  if (true) return String(record.msUrl || '');",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: 'wire：msUrl 显式空串也去派生（派生出没登记过的地址）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "  if (typeof record.msUrl === 'string') return record.msUrl;",
    to: "  if (record.msUrl) return record.msUrl;",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '文案：wholeForm=question 也照说「官方 ms 是逐点给分的」（334 份不准）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: "  if (form === 'question') return '这份卷的官方 ms 只印到**题级**总分 ⇒ 只能整题给分。';",
    to: "  if (form === 'question') return '本站自动抽取还没拿到这一小问的**逐点分值** ⇒ 只能整题给分（官方 ms 是逐点给分的）。';",
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  },
  {
    label: '文案：不再读 wholeForm（官方只印到题级的卷又照说「逐点给分」）',
    file: 'src/services/paperBulkSelfAssess.ts',
    from: '  const form = record ? record.wholeForm : undefined;',
    to: '  const form = undefined;',
    cmd: 'node .tools/verify-paper-bulk-selfassess.mjs'
  }
];
