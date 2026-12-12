/**
 * mutations-paper-cross-check.mjs —— `verify:paper-structures` 的 I 组
 * （逐题交叉校验语义）的变异用例。
 *
 * ## 为什么单独一个文件
 *
 * I 组断言在 2026-12-08 之前是**读源码的正则**（`/crossCheckable/` 之类）。
 * 那种断言只证明「代码里有这几个字」，不证明「这几行真的会这么判」——
 * 正是本仓反复吃过的那类假绿。所以判定逻辑被抽到
 * `.tools/lib/paper-cross-check.mjs`，门禁改成**直接调用**它并断言行为。
 *
 * 打靶对象就是这个共享纯函数。改坏它 ⇒ 门禁必须红。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 * 目标文件是 CRLF，但 mutation-verify 会把换行归一（两侧都归一），所以锚点按 LF 写。
 */
export default [
  {
    label: '把「基准可用性」的判定反过来（hq.size > 0 ⇒ hq.size === 0）⇒ I1/I2 必须红',
    file: '.tools/lib/paper-cross-check.mjs',
    from: 'const crossCheckable = hq.size > 0;',
    to: 'const crossCheckable = hq.size === 0;',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '基准为空时不再跳过逐题比对（去掉 break）⇒ I2 必须红（CAIE 卷会被逐题判「不在试卷里」）',
    file: '.tools/lib/paper-cross-check.mjs',
    from: '    if (!crossCheckable) break;\n    const no = String(q.no);',
    to: '    const no = String(q.no);',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '基准为空时不再如实记一行（notes 不推）⇒ I3 必须红',
    file: '.tools/lib/paper-cross-check.mjs',
    from:
      '  if (!crossCheckable) {\n' +
      '    notes.push(`${label}: 试卷文本层没有逐题分值标注 ⇒ 本卷不做逐题交叉校验（总分与时长仍会核对）`);\n' +
      '  }',
    to: '  if (!crossCheckable) { /* 静默跳过，不记一行 */ }',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '基准非空时「题号不在试卷里」不再判失败 ⇒ I5 必须红',
    file: '.tools/lib/paper-cross-check.mjs',
    from:
      '    if (!hq.has(no)) {\n' +
      '      errors.push(`${label}: 题号 ${no} 不在试卷里（已知题号：${[...hq.keys()].join(\',\') || \'无\'}）`);\n' +
      '      continue;\n' +
      '    }',
    to: '    if (!hq.has(no)) { continue; }',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '逐题分值不一致不再判失败 ⇒ I6 必须红',
    file: '.tools/lib/paper-cross-check.mjs',
    from: '    if (q.mark != null && Number(q.mark) !== hq.get(no)) {',
    to: '    if (false) {',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '完全一致时也误报（把分值比对恒判为不一致）⇒ I7 必须红',
    file: '.tools/lib/paper-cross-check.mjs',
    from: '    if (q.mark != null && Number(q.mark) !== hq.get(no)) {',
    to: '    if (q.mark != null) {',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: 'merge 改成自己内联一份逐题校验（不再调共享实现）⇒ I8/I9 必须红',
    file: '.tools/paper-structure.mjs',
    from: '      const cc = crossCheckAgainstTextLayer(paper, hints, label);',
    to: '      const cc = { errors: [], notes: [], crossCheckable: false };',
    cmd: 'node .tools/verify-paper-structures.mjs'
  }
];
