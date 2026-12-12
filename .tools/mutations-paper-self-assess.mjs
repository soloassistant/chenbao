/**
 * mutations-paper-self-assess.mjs —— `verify:paper-self-assess` 的变异用例。
 *
 * 打靶对象：
 *   · `src/services/paperSelfAssess.ts`（自评求和的共享纯函数）
 *   · `src/data/paperMarkScheme.ts`（给分点**结构判定**的共享纯函数：主路线 vs 替代解法）
 *   · `src/data/paperStructures.json`（真实数据：分离守恒 / unresolved 登记）
 * 改坏它 ⇒ 门禁必须红。
 *
 * 特别注意：**「自评得分算错」比「自评功能没有」更危险** ——
 * 用户会拿这个分数去估自己的真实水平。所以求和、分值上限、重复键、
 * 脏键这几处都必须有变异证明抓得住。
 *
 * 另一处危险是**静默的数据损坏**：替代解法被删掉 / 溯源字段被改 / unresolved 被抹掉，
 * 都不会报错，只会让用户拿到一个错分数或看不到「未能核实」的提示。
 */

/**
 * JSON 里嵌套数组的缩进（每层 2 空格）—— **手数空格容易差 1 个字符**，
 * 差了就变成「锚点出现 0 次」（实测踩过：多 3 个空格，case 直接判 ERROR）。
 * 这里用 repeat() 构造，缩进只在一个地方定义。
 */
const J = (indent, line) => ' '.repeat(indent) + line;

export default [
  {
    label: '自评得分恒为 0（勾了也不给分）⇒ B6 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const awarded = hit.reduce((s, it) => s + normalizeMark(it.mark), 0);',
    to: '  const awarded = 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '满分恒为 0（自评上限显示错）⇒ B6/B7 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const max = list.reduce((s, it) => s + normalizeMark(it.mark), 0);',
    to: '  const max = 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '重复键被重复计分（勾一次算两次）⇒ B9 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    if (seen.has(key)) continue;',
    to: '    // 重复键不再去重',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '未知键被当成命中（脏数据悄悄算分）⇒ B9b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    if (item) hit.push(item);\n    else unknown.push(key);',
    to: '    if (item) hit.push(item);\n    else { unknown.push(key); hit.push({ key, code: key, mark: 1, text: "" }); }',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '给分点键改成用编号（重复编号会撞键，第二项点不动）⇒ B4 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    key: `p${i}`,',
    to: '    key: String(p?.code ?? i),',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '负数/非数分值不再归零（脏分值直接进总分）⇒ B5 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  if (!Number.isFinite(n) || n < 0) return 0;',
    to: '  if (!Number.isFinite(n)) return 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '取消勾选变成「再勾一次」（切换方向反了）⇒ B10 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  return cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];',
    to: '  return cur.includes(k) ? [...cur, k] : cur.filter((x) => x !== k);',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '切换时直接改入参（不是纯函数）⇒ B10b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const cur = Array.isArray(ticked) ? ticked.map(String) : [];',
    to: '  const cur = Array.isArray(ticked) ? (ticked as string[]) : [];\n  cur.push("MUT");',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: 'missed 不再按未勾选算（漏掉的给分点不算漏）⇒ B7b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const missed = list.filter((it) => !seen.has(it.key));',
    to: '  const missed = [];',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '给分点合计对不上题面分值时也放行自评 ⇒ B12 必须红（会给出一个看起来确定的错分数）',
    file: 'src/services/paperSelfAssess.ts',
    from: '  if (schemeMax !== qm) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },

  /* ── 给分点结构判定（src/data/paperMarkScheme.ts）────────────────── */
  {
    label: '替代解法不再分离（主路线吞掉全部给分点）⇒ B16 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: "        status: 'alternative-tail',\n        main: list.slice(0, k),\n        alternatives: list.slice(k),",
    to: "        status: 'alternative-tail',\n        main: [...list],\n        alternatives: [],",
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '取**最后一个**前缀而不是第一个（主路线切错位置）⇒ B19 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: '    if (run === qm) {',
    to: '    if (run === qm && k === list.length) {',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '对不上标称分值也当 consistent（把「未能核实」说成「一致」）⇒ B17 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: "  return {\n    status: 'mismatch',\n    main: [...list],",
    to: "  return {\n    status: 'consistent',\n    main: [...list],",
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '合计 ≥ 标称就算一致（替代解法被误当主路线）⇒ B16 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: '  if (totalMark === qm) {',
    to: '  if (totalMark >= qm) {',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '没有给分点时不判 mismatch ⇒ B18 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: "      status: 'mismatch',\n      main: [],",
    to: "      status: 'consistent',\n      main: [],",
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '负数分值不再归零（脏分值污染合计与前缀和）⇒ B20 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: '  if (!Number.isFinite(n) || n < 0) return 0;',
    to: '  if (!Number.isFinite(n)) return 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '结论不给原因（界面上拿不到解释）⇒ B21 必须红',
    file: 'src/data/paperMarkScheme.ts',
    from: "      reason: '没有给分点 ⇒ 无法自评'",
    to: "      reason: ''",
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },

  /* ── 真实数据（src/data/paperStructures.json）────────────────────── */
  {
    label: '抹掉 unresolved 标记（第 9 题的「未能核实」被悄悄抹平）⇒ C5 必须红',
    file: 'src/data/paperStructures.json',
    from: '"unresolved": true,',
    to: '"unresolved": false,',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: 'unresolved 不写原因 ⇒ C7 必须红',
    file: 'src/data/paperStructures.json',
    from: '"unresolvedReason": "给分点合计 6 分 ≠ 题面标称 7 分，且找不到分值等于标称分值的前缀 ⇒ 未能核实，不自评"',
    to: '"unresolvedReason": ""',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '删掉一条替代解法给分点（数据丢失）⇒ C6 必须红',
    file: 'src/data/paperStructures.json',
    from: [
      J(12, '{'),
      J(14, '"code": "dM1",'),
      J(14, '"mark": 1,'),
      J(14, '"text": "Substitute $x = 4$, $y = 1$ into their $f(x)$ containing $+c$ to obtain $c$"'),
      J(12, '},')
    ].join('\n') + '\n',
    to: '',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '改写溯源字段 sourcePointTotal（给分点合计被改）⇒ C5 必须红',
    file: 'src/data/paperStructures.json',
    from: '"sourcePointTotal": 19,',
    to: '"sourcePointTotal": 18,',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '把第 9 题的标称分值改成 6（让它凑巧能自评）⇒ C8 必须红（标了 unresolved 却仍可自评）',
    file: 'src/data/paperStructures.json',
    from: '          "no": "9",\n          "mark": 7,\n          "kind": "written",',
    to: '          "no": "9",\n          "mark": 6,\n          "kind": "written",',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  }
];
