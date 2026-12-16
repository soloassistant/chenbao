/**
 * mutations-paper-selfhost.mjs —— `verify:paper-selfhost` 的变异用例。
 *
 * 打靶对象：
 *   · `src/data/paperSelfhost.ts`（**判定逻辑**的共享纯函数：台账归属的唯一事实源）
 *   · `src/data/paperExternalGap.json`（台账数据：派生计数）
 *
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么必须打这些点
 *
 * 外链台账的危险不是「数字不好看」，而是**静默地放过漏登记**：
 *   · 把「已内置」判成「没内置」（或反之）⇒ 界面说谎；
 *   · 把「qp 与 ms 同址」算成两份缺口 ⇒ 缺口数虚高，看起来像更诚实，其实是把台账做糊；
 *   · 台账腐烂（已内置却登记成缺口）没人查 ⇒ 缺口表与真实副本两套账并存；
 *   · 缺口原因闭集被悄悄放开 ⇒ 出现「其它原因」这种没法复核的说法。
 */

export default [
  {
    label: '「已内置」判定失效（永远取不到副本）⇒ 台账里所有已内置条目变成未归属 ⇒ B3/B5 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: '    const copy = slot.url ? hostedByUrl.get(slot.url) : undefined;',
    to: '    const copy = undefined as never;',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '逐条缺口登记不再生效（只靠整板规则兜底）⇒ A2/B5 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: '    const g = gapByKey.get(slotKeyOf(slot));\n    if (g) {\n      gap += 1;',
    to: '    const g = undefined as never;\n    if (g) {\n      gap += 1;',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '「qp 与 ms 同址」不再识别 ⇒ 同址被当成两条独立缺口 ⇒ A5 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: '      if (qpUrl && slot.url && qpUrl === slot.url) {',
    to: '      if (false) {',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '台账腐烂检查被删（已内置却登记为缺口没人查）⇒ A6 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: '      if (g && !seenStale.has(slotKeyOf(slot))) {',
    to: '      if (false && g && !seenStale.has(slotKeyOf(slot))) {',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '槽位抽取漏掉 ms 角色 ⇒ 缺口总数少一半 ⇒ A8/B5 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: "          for (const role of ['qp', 'ms'] as const) {",
    to: "          for (const role of ['qp'] as const) {",
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '缺口原因闭集被放开一项（出现无法复核的「其它原因」）⇒ A9 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: "  'no-source-url',\n  'same-url-as-qp',",
    to: "  'no-source-url',\n  'whatever',\n  'same-url-as-qp',",
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '产品侧在没有副本时也返回「可读」⇒ A10 必须红（界面会说站内有副本）',
    file: 'src/data/paperSelfhost.ts',
    from: "  return { ok: false, reason: 'fetch-failed', detail: '未登记（台账缺一条）' };",
    to: "  return { ok: true, path: 'papers/fake/qp.pdf' };",
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '体系名映射表被删一项 ⇒ A12 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: "    gaokao: '高考'\n  };",
    to: "  };",
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '台账里的计数被手写改大（数字与明细脱节）⇒ B5 必须红',
    file: 'src/data/paperExternalGap.json',
    from: '"unaccounted": 0,',
    to: '"unaccounted": 1,',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '台账里的一条已内置副本被删（副本还在盘上但台账说没有）⇒ B6 必须红',
    file: 'src/data/paperExternalGap.json',
    from: '"url": "https://edemat.alevelclouds.com/26_06_QP_D1.pdf",',
    to: '"url": "https://edemat.alevelclouds.com/26_06_QP_D1.pdf-mutated",',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '整 host 规则退化成整板兜底（host 维度失效）⇒ A13 必须红',
    file: 'src/data/paperSelfhost.ts',
    from: '  if (rule.host) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  },
  {
    label: '数据：把已授权的 papacambridge 改回「禁止再托管」⇒ 台账与 policy 不一致 ⇒ B15 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '    "pastpapers.papacambridge.com": {\n      "allowed": true,',
    to: '    "pastpapers.papacambridge.com": {\n      "allowed": false,',
    cmd: 'node .tools/verify-paper-selfhost.mjs'
  }
];
