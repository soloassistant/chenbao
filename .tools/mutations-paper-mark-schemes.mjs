/**
 * mutations-paper-mark-schemes.mjs —— `verify:paper-mark-schemes` 的变异用例。
 *
 * 打靶对象：
 *   · `src/utils/paperMarkSchemeFormat.ts`（**格式分治解析**的共享纯函数）
 *   · `src/data/paperMarkSchemes.json` / `src/data/paperMarkSchemeGaps.json`（解析产物与缺口登记）
 *   · `.tools/fixtures/mark-scheme/*.json`（真实 ms 的文字几何夹具）
 *
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么必须打这些点
 *
 * 评分标准解析的危险不是「抽不出来」，而是**抽错且看起来很像对的**：
 *   · `A1(3)` 被当成代码 `A13`（一个不存在的给分点）⇒ 判分错；
 *   · Edexcel 题号格竖排居中 ⇒ 给分点挂到**邻题**上（本题最初就踩这个）；
 *   · AQA 的 Guidance（Comments）列被当成给分点 ⇒ 分值凭空多出来；
 *   · 格式判定失败却硬套另一种格式 ⇒ 抽出一堆看似合理的错答案。
 */

export default [
  {
    label: 'Marks 列的括号总分被当成代码（`A1(3)` ⇒ 代码 A13）⇒ A4/A5 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '    else if (m[1] != null) total = Number(m[1]);',
    to: '    else if (m[1] != null) codes.push(String(m[1]));',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '括号总分恒为 null ⇒ A7/A8 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '  return last;',
    to: '  return null;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '给分点分值求和恒为 0 ⇒ A9/B3/B4 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '  return points.reduce((s, p) => s + normNum(p?.mark), 0);',
    to: '  return 0;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '缺口原因闭集被换掉一项 ⇒ A1 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: "  'no-points-in-source',",
    to: "  'whatever',",
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '缺口原因归一化恒返回 null ⇒ A2 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '  return (GAP_REASONS as string[]).indexOf(s) >= 0 ? (s as GapReason) : null;',
    to: '  return null;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AP 的 Point N 证据判定失效 ⇒ B1（ap 格式判定）必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '      if (AP_POINT_RE.test(line.text)) evidence.ap += 1;',
    to: '      if (false) evidence.ap += 1;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AQA 的 Guidance（Comments）列定位失效 ⇒ B9 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '  const guidanceCell = cells.find((c) => /comments|guidance|notes/i.test(normalizeText(c.text)));',
    to: '  const guidanceCell = cells.find((c) => /nevermatchthis/i.test(normalizeText(c.text)));',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'Edexcel 给分点的题号归属从「最近标签」改成「最远标签」⇒ 题号错位 ⇒ B3/B6/B8 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from:
      '          let bestDist = Number.POSITIVE_INFINITY;\n          for (const label of pageLabels) {\n            const dist = Math.abs(label.y - mid);\n            if (dist < bestDist) {',
    to:
      '          let bestDist = Number.POSITIVE_INFINITY;\n          for (const label of pageLabels) {\n            const dist = Math.abs(label.y - mid);\n            if (dist > bestDist) {',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '解析产物里的计数被手写改大（数字与明细脱节）⇒ C3 必须红',
    file: 'src/data/paperMarkSchemes.json',
    from: '"papers": 4,',
    to: '"papers": 5,',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '结构层缺口的��因被换成闭集外的说法 ⇒ C8 必须红',
    file: 'src/data/paperMarkSchemeGaps.json',
    from: '"paperKey": "ap_arts_ART-H_2505",\n      "reason": "no-points-in-source",',
    to: '"paperKey": "ap_arts_ART-H_2505",\n      "reason": "not-attempted-this-round",',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  }
];
