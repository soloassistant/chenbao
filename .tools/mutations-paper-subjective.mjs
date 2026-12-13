/**
 * mutations-paper-subjective.mjs —— `verify:paper-subjective` 的变异用例。
 *
 * 打靶对象（**共享纯函数**，不是页面）：
 *   · `src/services/paperSubjective.ts`（站内服务层：守卫 / 求和 / 汇总）
 *   · `.tools/lib/ms-mark-points.mjs`（数学 ms 给分点抽取）
 *   · `.tools/lib/en-ms-items.mjs`（英语 ms 抽取）
 *   · `.tools/lib/en-qp-items.mjs`（英语 qp 抽取）
 *   · `.tools/lib/paper-text.mjs`（PDF 文本层清洗）
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么这些点最危险
 *
 * 这条链路给用户的是**分数**。抽取逻辑悄悄失准时，用户会拿到一个
 * 「看起来很确定、其实错」的分数 —— 比没有功能更坏。
 * 所以以下每一条都必须有变异证明抓得住：
 *
 *   · **守卫被绕过**（合计对不上还自评 / 手工分越界还计入 / 不可自评的题混进总分）
 *   · **漏认给分码**（`*M1` 星号、`B1FT` 后缀）⇒ 少给分点 ⇒ 满分显示错
 *   · **多认给分码**（Alternative 块没排除）⇒ 满分翻倍
 *   · **切列切错**（列边界用表头行、数据行落空）⇒ 分值读成 undefined
 *   · **题号归属错**（`(b)` 被当独立题、罗马/字母顺序反了）⇒ 小题数与分值对不上
 *   · **文本层残码没清洗**（`(cid:3)`、私用区符号）⇒ 站内显示乱码
 */

export default [
  /* ── 服务层：守卫 ────────────────────────────────────────────── */
  {
    label: '手工分越界不再拒绝（给 99 分也计入）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  if (n < 0 || n > max) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '手工分不再要求整数（2.5 分也计入）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: "  if (!Number.isInteger(n)) return { ok: false, awarded: 0, max, reason: '自评分必须是整数' };",
    to: '  // 不再要求整数',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '非法手工分仍计入总分（越界分混进总分）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '    if (!res.ok) {',
    to: '    if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '给分点合计对不上也判为可自评（假分数）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '    usable: plan.usable,',
    to: '    usable: true,',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '不可自评时仍按勾选求和（分数被算出来）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  if (!plan.usable) return { awarded: 0, max: plan.schemeMax };',
    to: '  // 不再拦「不可自评」',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '直链 → key 的正则改错（真题库入口按钮不出现）⇒ B5 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  const m = /(\\d{4}_[smw]\\d{2}_qp_\\d{1,2})\\.pdf/i.exec(String(url || \'\'));',
    to: '  const m = /(\\d{4})\\.pdf/i.exec(String(url || \'\'));',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '给分点条目被重排（页面「点第 1 个」勾到最后一个的分）⇒ C1b 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  const items = plan.items.length ? plan.items : buildSelfAssessItems(points);',
    to: '  const items = plan.items.length ? plan.items.slice().reverse() : buildSelfAssessItems(points);',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '算分时不再按官方分组封顶（互斥选项全勾 ⇒ 超过官方分值）⇒ C1b 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  const res = gradeSelfAssess(plan.items, ticked, unit?.pointGroups || null, unit?.cap ?? null);',
    to: '  const res = gradeSelfAssess(plan.items, ticked, null, null);',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '整题给分的满分算错（多 1 分 ⇒ 自评上限超过官方分值）⇒ C1b 必须红',
    file: 'src/services/paperSubjective.ts',
    from: '  const max = Number(unit?.mark ?? 0);',
    to: '  const max = Number(unit?.mark ?? 0) + 1;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── 数学 ms：给分码识别 ─────────────────────────────────────── */
  {
    label: '星号码 *M1 不再识别（少 1 个给分点）⇒ B1 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: 'const CODE_TOKEN = /^\\*?\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?(FT)?$/;',
    to: 'const CODE_TOKEN = /^\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?(FT)?$/;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: 'FT 后缀码 B1FT 不再识别（少 1 个给分点）⇒ B1 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: 'const CODE_TOKEN = /^\\*?\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?(FT)?$/;',
    to: 'const CODE_TOKEN = /^\\*?\\(?([A-Z]{1,2})(\\d)(?:,\\d+,\\d+)?\\)?$/;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: 'Alternative 块不再排除（同一题给分码翻倍）⇒ B1 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    if (ALTERNATIVE_HEADING.test(text)) {',
    to: '    if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '同题号跨页不再合并（一道题被劈成两半）⇒ B1 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '      const existing = parts.find((p) => p.no === no);',
    to: '      const existing = null;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── 英语 ms：切列 ───────────────────────────────────────────── */
  {
    label: '概览表的数据行不再切列（分值读成 undefined）⇒ B2 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '      const [itemCol, aoCol, markCol] = assignToCols(cols, ws);',
    to: '      const [itemCol, aoCol, markCol] = assignToCols(cols, []);',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '概览表续行不再归属上一小题（1(f) 少 5 分）⇒ B2 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '        if (currentItem && Number.isFinite(m)) {',
    to: '        if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '分档表的数据行不再切列（等级档位全丢）⇒ B2 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '      const [levelCol, markCol, descCol] = assignToCols(cols, ws);',
    to: '      const [levelCol, markCol, descCol] = assignToCols(cols, []);',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── 英语 qp：题号归属 ───────────────────────────────────────── */
  {
    label: '罗马/字母判别失效（(i) 被当字母 ⇒ (b) 变成独立题）⇒ B3 必须红',
    file: '.tools/lib/en-qp-items.mjs',
    from: '    const isRoman = ROMAN.test(m[1]);',
    to: '    const isRoman = false;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '小问标记的第二段变成必需（(a) 这类单段标记认不出来）⇒ B3 必须红',
    file: '.tools/lib/en-qp-items.mjs',
    from: 'const PART_MARKER = /^\\(((?:[ivx]{1,4})|[a-z])\\)(?:\\(([a-z]|[ivx]{1,4})\\))?/;',
    to: 'const PART_MARKER = /^\\(((?:[ivx]{1,4})|[a-z])\\)\\(([a-z]|[ivx]{1,4})\\)/;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '题干里的答题线与分值标记不再剔除（站内显示乱码）⇒ B3 必须红',
    file: '.tools/lib/en-qp-items.mjs',
    from: "        body.push(head.replace(MARK_AT_END, '').replace(TRAILING_DOTS, '').trim());",
    to: '        body.push(head);',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── 文本层清洗 ─────────────────────────────────────────────── */
  {
    label: '(cid:3) 残码不再还原（站内显示乱码）⇒ B4 必须红',
    file: '.tools/lib/paper-text.mjs',
    from: "const CID_MAP = { 3: '’' };",
    to: 'const CID_MAP = {};',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '私用区符号不再还原成项目符号 ⇒ B4 必须红',
    file: '.tools/lib/paper-text.mjs',
    from: "    .replace(/[\\uE000-\\uF8FF]/g, '• ')",
    to: '    .replace(/[\\uE000-\\uF8FF]/g, "")',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '给分说明锚点失效（题面复述没被剥离）⇒ B2 必须红',
    file: '.tools/lib/paper-text.mjs',
    from: 'const GUIDANCE_ANCHOR = /\\b(Award|You must|Accept|Mark with|Indicative|Note|A[12])\\b/;',
    to: 'const GUIDANCE_ANCHOR = /\\bZZZ_NEVER_MATCH\\b/;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── B6 组：Marks 列的给分码解析 ─────────────────────────────────
   *
   * 这三个纯函数决定「物理/化学那批用给分码写分的卷能不能用」。
   * 打靶点必须是**函数实现**（门禁直接调用它们、用构造输入断言）。
   */
  {
    label: '给分码不再解析（B1/A3 全部读成 null）⇒ B6 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '  const m = /\\(?\\*?([BMAC])(\\d{1,2})(?:FT)?\\)?/.exec(t);',
    to: '  const m = null;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '(C2) 被当成独立分值（卷面总分虚高）⇒ B6 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '  if (/^\\(C\\d{1,2}\\)$/.test(t)) return null;',
    to: '  if (false) return null;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: 'isMarkCode 恒 false（给分码续行不再累加，分值少一半）⇒ B6 必须红',
    file: '.tools/lib/en-ms-items.mjs',
    from: '  return /^\\*?[BMAC]\\d{1,2}(?:FT)?$/.test(t);',
    to: '  return false;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── B7 组：给分点抽取（award-points）──────────────────────────────
   *
   * 这一组守「按给分点自评」的**全部计分口径**。每条都在**共享纯函数**上打靶，
   * 门禁直接调用同一份函数 ⇒ 行为变了必红。
   *
   * 为什么这些点最危险：它们全都**不会报错**，只会悄悄多给或少给分 ——
   * 少给分学生以为自己差；多给分（把备选解法、互斥选项、说明行算成给分点）
   * 会让满分虚高，用户按它练会把得分率算错。
   */
  {
    label: '括注码 (C1)/(C2) 被当成独立分值（第二套解法多算分）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  if (/^\\(/.test(t)) return null;',
    to: '  if (false) return null;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '内嵌码只认行首 M 的规则放宽成「任意大写+数字」（FA7/R1 被当给分码）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: 'const INLINE_CODE = /^M(\\d{1,2})(?![A-Za-z0-9])/;',
    to: 'const INLINE_CODE = /^([A-Z]{1,2})(\\d{1,2})(?![A-Za-z0-9])/;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '「any N from」指令行被当成候选要点（要点数虚高）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '    if (HINT_ONLY.test(line)) {',
    to: '    if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '官方分组封顶失效（互斥选项被算成一个个独立分）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '    total += Math.min(Number(g.cap) || 0, sum);',
    to: '    total += sum;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '官方说明行被当成给分点（`both units must be used…` 白送 1 分）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '    out.push({ text, alts: [], notes: [], point: !!isPoint });',
    to: '    out.push({ text, alts: [], notes: [], point: true });',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '分档措辞认不出来（表格题/分档题被硬拆成逐点分值）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  if (/\\b\\d{1,2}\\s+marks?\\s+if\\b/i.test(text)) return true;',
    to: '  if (false) return true;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '英语「any … from」措辞不再拦（备选项被当成逐点分值）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  const anyFrom = /award\\s+1\\s+mark\\s+for\\s+any\\b/i.test(t);',
    to: '  const anyFrom = false;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '英语「each idea 上限 N」被忽略（清单型封顶读成整题满分）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  if (wording.eachIdea && wording.max != null) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '英语「both strands」措辞不再拆要素（两个要素被并成整题一点）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  const strandM = /award\\s+(\\d{1,2})\\s+marks?\\s+for\\s+full\\s+explanation\\s*\\(\\s*both\\s+strands\\s*\\)/i.exec(t);',
    to: '  const strandM = null;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '项目符号判据失效（英语要点分组全丢）⇒ B7 必须红',
    file: '.tools/lib/award-points.mjs',
    from: '  return /[\\uE000-\\uF8FF]/.test(String(word?.text ?? \'\'));',
    to: '  return false;',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '题面小问级分值的字母/罗马合成失效（`1(a)(i)` 退化成 `1(a)`）⇒ B8 必须红',
    file: '.tools/lib/qp-part-marks.mjs',
    from: '        const no = big ? `${big}${letter ? `(${letter})` : \'\'}${roman ? `(${roman})` : \'\'}` : \'\';',
    to: '        const no = big ? (roman ? `${big}(${roman})` : letter ? `${big}(${letter})` : big) : \'\';',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },

  /* ── C1 组：统一模型的不变量（打靶在生成物）───────────────────────
   *
   * 这几条守「22 份卷收敛成同一套模型」之后的数据落地形态。
   * 靶必须**唯一命中**（字面量在多处出现 ⇒ 变异会打偏，跑出来是 NOT-CAUGHT）。
   */
  {
    label: '某个单元的官方分值被写成 0（卷面分值合计 ≠ 官方 maxMark）⇒ C1 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"mark": 1,\n              "text": "carbon dioxide",',
    to: '"mark": 0,\n              "text": "carbon dioxide",',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '某个单元没登记分档原因（official 没逐点给分却不说为什么）⇒ C1 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"pointKind": "single",\n          "pointReason": "官方只给了 3 条可拆要点、这一问 4 分 ⇒ 拆点会给出比官方更细的假分值，整小问一个给分点",',
    to: '"pointKind": "single",\n          "pointReason": "",',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '给分点挂到不存在的分组上（勾了也封顶不到）⇒ C1 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"text": "carbon dioxide",\n              "group": "g0"',
    to: '"text": "carbon dioxide",\n              "group": "gX"',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '大题题面图挂错（挂成别的大题的图）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"image": "papers/0610_s24_qp_61/img/q-2.png"',
    to: '"image": "papers/0610_s24_qp_61/img/q-3.png"',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '某份卷多登记一个空大题（图渲了没人用）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"groups": [\n        {\n          "no": "1",\n          "mark": 10,\n          "image": "papers/0610_s24_qp_31/img/q-1.png",',
    to: '"groups": [\n        {\n          "no": "99",\n          "mark": 0,\n          "image": "",\n          "page": null,\n          "bbox": null,\n          "msImages": []\n        },\n        {\n          "no": "1",\n          "mark": 10,\n          "image": "papers/0610_s24_qp_31/img/q-1.png",',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  }
];
