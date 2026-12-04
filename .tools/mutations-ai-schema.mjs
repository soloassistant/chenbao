/**
 * mutations-ai-schema.mjs —— 证明 verify-ai-schema.mjs 有判别力（2026-12-04）。
 *
 * 三条变异对应这次修的两个真实故障：
 *   ① 待办截止时间退回只认日期 = 模型给时刻时整次提取失败（本次修的 bug）
 *   ② 真实日历日校验被删 = 2026-02-30 被 dayjs 滚成 3-02 写进日程
 *   ③ 真实时刻校验被删 = 25:00 这类非法时间通过校验
 *
 * 契约同其它 mutations-*.mjs：from 在目标文件中正好出现一次；恢复后字节级一致。
 */
export default [
  {
    label: '待办截止时间退回只认日期（带时刻的待办被判非法）',
    file: 'src/utils/aiSchema.ts',
    from: 'dueDate: optionalDateOrDateTime(item.dueDate, `todos[${i}].dueDate`),',
    to: 'dueDate: optionalDate(item.dueDate, `todos[${i}].dueDate`),',
    cmd: 'node .tools/verify-ai-schema.mjs'
  },
  {
    label: '真实日历日校验被删（2026-02-30 通过）',
    file: 'src/utils/aiSchema.ts',
    from: '  if (typeof v !== \'string\' || !DATE_RE.test(v)) fail(`${field}:bad_date`);\n  if (!isRealDate(v)) fail(`${field}:invalid_date`);',
    to: '  if (typeof v !== \'string\' || !DATE_RE.test(v)) fail(`${field}:bad_date`);',
    cmd: 'node .tools/verify-ai-schema.mjs'
  },
  {
    label: '真实时刻校验被删（25:00 通过）',
    file: 'src/utils/aiSchema.ts',
    from: '    if (!isRealDateTime(v)) fail(`${field}:invalid_datetime`);',
    to: '    if (false) fail(`${field}:invalid_datetime`);',
    cmd: 'node .tools/verify-ai-schema.mjs'
  }
];
