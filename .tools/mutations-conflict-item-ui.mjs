/**
 * 变异用例：证明「G15 同步冲突逐条裁决」这条门禁（.tools/verify-conflict-item-ui.mjs）
 * **有判别力**。
 *
 * 契约同族里的 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动提交后由维护者统一复跑。
 *
 * 每条对应一条新判据：
 *   ① 去掉条目摘要                    ⇒ 用户只看到键级标签，看不出是哪一条在冲突
 *   ② resolveSyncConflicts 退回只按 key ⇒ 裁决一条 ⇒ 同键其它条目被一起覆盖
 *   ③ 逐条裁决改成整键裁决             ⇒ 裁掉一条 ⇒ 同键另一条的冲突被静默清掉
 *   ④ 摘要里带备注原文（敏感）        ⇒ 私密内容出现在冲突卡上（还会被截图/念出来）
 *   ⑤ 冲突列表退回按 key 渲染          ⇒ 同键多条撞 React key，且看不出是哪一条
 *   ⑥ 英文词典少一个键                 ⇒ 切英文时那一条退回中文/裸露键名
 *   ⑦ 去掉含摘要的 aria-label          ⇒ 读屏用户只听见「保留本机/采用云端」，不知道在裁决哪一条
 *   ⑧ 不抬高被裁决那条的 updatedAt      ⇒ 用户裁了也白裁：同一条下一轮又冲突
 */
export default [
  {
    label: '去掉条目摘要（用户看不出是哪一条在冲突）',
    file: 'src/utils/syncConflict.ts',
    from: `): string {
  if (value === undefined || value === null) return '';
  if (!itemId) {`,
    to: `): string {
  return ''; /* MUT: 去掉条目摘要 */
  if (value === undefined || value === null) return '';
  if (!itemId) {`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: 'resolveSyncConflicts 退回只按 key（裁决一条会覆盖同键其它条目）',
    file: 'src/services/cloudSync.ts',
    from: `  const wanted: SyncConflictTarget[] = (targets || []).map((t) =>
    typeof t === 'string' ? { key: t } : { key: t.key, itemId: t.itemId }
  );`,
    to: `  const wanted: SyncConflictTarget[] = (targets || []).map((t) =>
    typeof t === 'string' ? { key: t } : { key: t.key } /* MUT: 退回只按 key */
  );`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '逐条裁决改成整键裁决（同键另一条的冲突被静默清掉）',
    file: 'src/utils/syncConflict.ts',
    from: `  return list.filter(
    (c) => !targets.some((t) => t.key === c.key && (t.itemId === undefined || t.itemId === c.itemId))
  );`,
    to: `  return list.filter((c) => !targets.some((t) => t.key === c.key)); /* MUT: 整键裁决 */`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '摘要里带备注原文（私密内容出现在冲突卡上）',
    file: 'src/utils/syncConflict.ts',
    from: `  const d = shortDate(e.date);
  if (d) parts.push(d);
  return clipText(parts.join(' '), CONFLICT_SUMMARY_MAX);`,
    to: `  const d = shortDate(e.date);
  if (d) parts.push(d);
  const note = readString(e.note);
  if (note) parts.push(note); /* MUT: 摘要里带备注原文 */
  return clipText(parts.join(' '), CONFLICT_SUMMARY_MAX);`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '冲突列表退回按 key 渲染（同键多条撞 React key）',
    file: 'src/components/SyncConflictHint/index.tsx',
    from: "key={`${c.key}#${c.itemId ?? ''}`}",
    to: 'key={c.key} /* MUT: 退回按 key 渲染 */',
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '英文词典少一个键（切英文时那一条没有文案）',
    file: 'src/store/language.en.ts',
    from: `  'syncConflict.itemCount': '{n} conflicting entr(y/ies)',
`,
    to: '',
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '去掉含摘要的 aria-label（读屏用户不知道在裁决哪一条）',
    file: 'src/components/SyncConflictHint/index.tsx',
    from: `<View className={styles.item} key={\`\${c.key}#\${c.itemId ?? ''}\`} aria-label={aria}>`,
    to: `<View className={styles.item} key={\`\${c.key}#\${c.itemId ?? ''}\`}>`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  },
  {
    label: '保留本机时不抬高那条的 updatedAt（用户裁了也白裁，下一轮又冲突）',
    file: 'src/services/cloudSync.ts',
    from: `        value = applyItemOverride(value, spec, conflictId, {
          ...(current as Record<string, unknown>),
          [timeField]: nextTs
        });`,
    to: `        value = applyItemOverride(value, spec, conflictId, current); /* MUT: 不抬高时间戳 */`,
    cmd: 'node .tools/verify-conflict-item-ui.mjs'
  }
];
