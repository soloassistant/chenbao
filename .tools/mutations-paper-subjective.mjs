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

  /* ── 结构题卷（partLevel）：C2 组的四条不变量 ───────────────────
   *
   * 打靶点在**生成物**（src/data/paperSubjectivePapers.json）：
   * 这四条断言守的都是「数据落地后长什么样」；改生成器只会让它整份不写盘
   * （那时 C 组先红，C2 到不了）⇒ 直接改数据才是能区分判据的靶子。
   *
   * ⚠️ 字面量必须唯一命中：`q-1.png` 这类在多份卷里重复出现，
   *    所以靶只在**只出现 1 次**的位置（`0610_s24_qp_51/img/q-2.png` 等）。
   */
  {
    label: '结构题卷的一个小问写成 0 分（小问合计 ≠ 官方 maxMark）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"mark": 1,\n          "qpMark": 1,\n          "text": "",\n          "criteria": "carbon dioxide ;",',
    to: '"mark": 0,\n          "qpMark": 1,\n          "text": "",\n          "criteria": "carbon dioxide ;",',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '结构题卷的小问图挂错（挂成别的大题的图）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"image": "papers/0610_s24_qp_51/img/q-2.png"',
    to: '"image": "papers/0610_s24_qp_51/img/q-3.png"',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '结构题卷部分小问没挂题面图（用户看不到题）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"image": "papers/0610_s24_qp_61/img/q-2.png"',
    to: '"image": ""',
    cmd: 'node .tools/verify-paper-subjective.mjs'
  },
  {
    label: '结构题卷小问归错大题（图与题号对不上、图数 ≠ 大题数）⇒ C2 必须红',
    file: 'src/data/paperSubjectivePapers.json',
    from: '"question": "1",\n          "mark": 1,\n          "qpMark": 1,\n          "text": "",\n          "criteria": "carbon dioxide ;",',
    to: '"question": "99",\n          "mark": 1,\n          "qpMark": 1,\n          "text": "",\n          "criteria": "carbon dioxide ;",',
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
  }
];
