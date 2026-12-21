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
 *   · Edexcel 的 `Notes for Question N` 段**跨页**延续 ⇒ 下一题的第一个
 *     给分点代码（排在题号标签**之前**）被当成 Notes 丢掉 ⇒ 少 1 分；
 *   · AQA 的 Guidance（Comments）列被当成给分点 ⇒ 分值凭空多出来；
 *   · AQA 的小写代码 `m1` 不认 ⇒ 题级总分对不上；
 *   · AQA 同一个小问的两套解法**重复计分** ⇒ 题级总分凭空多一倍；
 *   · AP 的散文里的 `point` 被当成给分点抬头 ⇒ 每题 13 个点（官方 9 个）；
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
    label: 'Edexcel 的「新表 ⇒ Notes 段结束」被去掉 ⇒ 下一题首个代码丢失 ⇒ B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '      bounds = own;\n      notesMode = false;',
    to: '      bounds = own;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'Edexcel 的括号总分不再收组 ⇒ 代码全堆到最后一题 ⇒ B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '      if (total != null) {\n        const group = groupCodes;',
    to: '      if (false) {\n        const group = groupCodes;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AQA 的「Question N total」总分行不再识别 ⇒ 没有官方总分 ⇒ B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: String.raw`      const totalRow = /question\s+(\d{1,2})\s+total/i.exec(answerText);`,
    to: String.raw`      const totalRow = /zzznevermatch/i.exec(answerText);`,
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AQA 重复小问的去重口径改成「全都留」⇒ Q4 重复计分 ⇒ B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: "    if (sumOf(unique) === declaredTotal) return { chosen: unique, variant: 'unique', diagnostics };",
    to: "    if (sumOf(unique) === declaredTotal) return { chosen: list, variant: 'all', diagnostics };",
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '给分点代码不认小写（AQA 的 m1 漏抽）⇒ A12/B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: String.raw`([A-Za-z]{1,2}\\d{1,2}(?:ft)?)`,
    to: String.raw`([A-Z]{1,2}\\d{1,2}(?:ft)?)`,
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AP 的给分点抬头识别失效 ⇒ AP 给分点归零 ⇒ B2/B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '    return { code: pm[1].toUpperCase(), index: i };',
    to: '    return null;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AP 的题号抬头识别失效 ⇒ 没有官方题分 ⇒ B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: String.raw`      const qHead = /^question\s+(\d{1,2})\b/i.exec(line.text.trim());`,
    to: '      const qHead = null;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: 'AQA 的小问标签不再识别 ⇒ 给分点无处归属 ⇒ B2/B13 必须红',
    file: 'src/utils/paperMarkSchemeFormat.ts',
    from: '      if (qm && qm[2]) {',
    to: '      if (false) {',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '多体系自评链路：对账检查恒通过（总分对不上的单元也放行）⇒ D6 必须红',
    file: 'src/services/paperMultiSelfAssess.ts',
    from: '  return declared > 0 && sum === declared;',
    to: '  return declared > 0;',
    cmd: 'node .tools/verify-paper-mark-schemes.mjs'
  },
  {
    label: '多体系自评链路：满分数值被手写改大（与明细脱节）⇒ D4 必须红',
    file: 'src/services/paperMultiSelfAssess.ts',
    from: '      maxMark += unit.mark;',
    to: '      maxMark += unit.mark + 1;',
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
