/**
 * 变异用例：证明「G14 用户云数据冲突」这条门禁（.tools/verify-merge-items.mjs）**有判别力**。
 *
 * 契约同族里的 mutations-*.mjs：从正例出现一次 / 目标文件无未提交改动 / 基线绿。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动提交后由维护者统一复跑。
 *
 * 每条对应一条新判据：
 *   ① 对象型键的占位值写成 []            ⇒ 墓碑落地会清空学习进度 / 日程待办（P0）
 *   ② 删掉条目级合并分支                  ⇒ 退回整键 overwrite（另一端加一条 ⇒ 本机整份被换掉）
 *   ③ 冲突条目被静默丢弃                 ⇒ 用户永远不知道哪一条没合上
 *   ④ 墓碑不生效                         ⇒ 删掉的条目在另一端复活
 *   ⑤ 计数字段退回时间戳 LWW             ⇒ 累计计数倒退（答题记录越同步越少）
 *   ⑥ 保险箱导入退回整键覆盖              ⇒ 导一份旧备份就把本机较新的数据清掉
 *   ⑦ dailyPlanStore 占位写成 []          ⇒ 同 ①，但影响的是日程待办
 *   ⑧ 空值保护退回「只判空数组」           ⇒ 对象型键删空后删除动作同步不出去
 */
export default [
  {
    label: 'learnStore 的占位值改回 []（墓碑落地会清空学习进度）',
    file: 'src/services/cloudSync.ts',
    from: '  learnStore: { progress: {}, streak: { days: [] } },',
    to: '  learnStore: [], /* MUT: 对象型键写成数组 */',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '删掉条目级合并分支（退回整键 overwrite）',
    file: 'src/services/cloudSync.ts',
    from: `    if (hasMergeSpecFor(row.key)) {
      const res = applyItemMerge(row.key, row.value, remoteTs, meta, confirm, skewMs);
      newConflicts.push(...res.conflicts);
      if (res.applied) {
        restored++;
        appliedKeys.push(row.key);
      }
      continue;
    }
`,
    to: '',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '条目级冲突被静默丢弃（用户不知道哪一条没合上）',
    file: 'src/utils/mergeItems.ts',
    from: `    conflict: {
      itemId: conflictId,
      local: localVariant,
      remote: remoteVariant,
      reason,
      localTs: lTime,
      remoteTs: rTime
    }`,
    to: '    conflict: undefined /* MUT: 冲突被静默丢弃 */',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '墓碑不生效（删掉的条目在另一端复活）',
    file: 'src/utils/mergeItems.ts',
    from: `  if (localDead) return { value: localItem };
  if (remoteDead) return { value: remoteItem };`,
    to: `  if (false && localDead) return { value: localItem };
  if (false && remoteDead) return { value: remoteItem };`,
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '累计计数退回时间戳 LWW（答题记录越同步越少）',
    file: 'src/utils/mergeItems.ts',
    from: "        countFields: ['attempts', 'correctCount', 'wrongCount']",
    to: '        countFields: [] /* MUT: 退回时间戳 LWW */',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '保险箱导入退回整键覆盖（导一份旧备份就清掉本机较新数据）',
    file: 'src/pages/prefs/index.tsx',
    from: '        Taro.setStorageSync(k, plan.values[k]);',
    to: '        Taro.setStorageSync(k, accepted[k]); /* MUT: 退回整键覆盖 */',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: 'dailyPlanStore 占位写成 []（墓碑落地会清空日程待办）',
    file: 'src/services/cloudSync.ts',
    from: '  dailyPlanStore: { events: [], todos: [] },',
    to: '  dailyPlanStore: [], /* MUT: 对象型键写成数组 */',
    cmd: 'node .tools/verify-merge-items.mjs'
  },
  {
    label: '空值保护退回「只判空数组」（对象型键删空后删除同步不出去）',
    file: 'src/services/cloudSync.ts',
    from: `  if (Array.isArray(v) && v.length === 0) return true;
  if (v && typeof v === 'object') {`,
    to: `  if (Array.isArray(v) && v.length === 0) return true;
  if (false && v && typeof v === 'object') {`,
    cmd: 'node .tools/verify-merge-items.mjs'
  }
];
