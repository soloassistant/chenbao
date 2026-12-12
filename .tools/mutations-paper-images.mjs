/**
 * mutations-paper-images.mjs —— `verify:paper-images` 的变异用例（2026-12-13）。
 *
 * ## 为什么必须有它
 *
 * 本仓的 `verify:mutation-coverage` 门禁规定：新增一个 verify 脚本时，
 * 要么给它配一条变异，要么明确登记成 BROWSER/DEBT（漏登记就红，而 DEBT 上限已锁死）。
 * ⇒ 新门禁必须配变异。
 *
 * ## 打靶对象
 *
 *   · `src/services/paperImageQuestions.ts` —— 图题登记的解析与合并（客户端真正用的判定逻辑）
 *   · `.tools/lib/question-blocks.mjs`       —— 题面定位（版式 → 题号 → 区域）
 *
 * ## 判别力自证
 *
 * 每条变异都必须让 `node .tools/verify-paper-images.mjs` **变红**。
 * 打靶点都是**行为**（去重 / 排序 / 作废题 / 选项 / 地址 / 过滤 / 续页判定），
 * 门禁里对应的是**构造输入**的断言（不是读源码找符号）。
 *
 * ⚠️ 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言），
 *   所以这里用「整行 + 上下文」而不是裸词。
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 本批用例要等本轮改动**提交后**才跑得动。
 */
export default [
  {
    label: '图题去重失效（题号已在文本层里也再补一题 ⇒ 同一题出现两次，分数翻倍）',
    file: 'src/services/paperImageQuestions.ts',
    from: '    if (existing.has(img.no)) continue;          // ① 题号不重复',
    to: '    if (false) continue;          // ① 题号不重复',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '图题不再按题号排序（全部追加到末尾 ⇒ 卷面顺序与原卷不一致）',
    file: 'src/services/paperImageQuestions.ts',
    from: '  out.sort((a, b) => {                          // ② 按题号排序',
    to: '  if (false) out.sort((a, b) => {                          // ② 按题号排序',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '官方作废题仍然带答案（题被撤回却还能"答对"）',
    file: 'src/services/paperImageQuestions.ts',
    from: '      answer: letter && !img.discounted ? [letter] : [],',
    to: '      answer: letter ? [letter] : [],',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '官方作废题仍计分（分值不再是 0 ⇒ 总分比官方多一分）',
    file: 'src/services/paperImageQuestions.ts',
    from: '    const mark = img.discounted ? 0 : img.marks === null ? 1 : img.marks;  // ③',
    to: '    const mark = img.marks === null ? 1 : img.marks;  // ③',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '图题选项不再是 A–D（选项与官方字母对不上 ⇒ 判分恒错）',
    file: 'src/services/paperImageQuestions.ts',
    from: '      options: [...LETTERS],                    // ④',
    to: "      options: ['A', 'B'],                    // ④",
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: 'H5 图片地址丢掉相对前缀（同源相对地址失效 ⇒ 图裂）',
    file: 'src/services/paperImageQuestions.ts',
    from: "  if (platform === 'h5') return `./${rel}`;",
    to: '  if (platform === \'h5\') return rel;',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '小程序图片地址也用相对路径（小程序不认相对地址 ⇒ 图裂）',
    file: 'src/services/paperImageQuestions.ts',
    from: '  return `${PAPER_ASSET_ORIGIN}/${rel}`;',
    to: '  return rel;',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '登记里一道有效题都没有的卷也被留下（坏数据 ⇒ 站内出现"有卷没图"）',
    file: 'src/services/paperImageQuestions.ts',
    from: '  if (!questions.length) return null;',
    to: '  if (false) return null;',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '非法答案字母被放过（"Z" 也被当成正确选项）',
    file: 'src/services/paperImageQuestions.ts',
    from: '    answer: answer && LETTERS.includes(answer) ? answer : null,',
    to: '    answer: answer,',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '题号与页号换算差一（pageIndex 用 1 基 ⇒ 打开的 PDF 页错一页）',
    file: 'src/services/paperImageQuestions.ts',
    from: '      pageIndex: Math.max(0, (img.page || 1) - 1),',
    to: '      pageIndex: Math.max(0, img.page || 1),',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '定位器的散文过滤失效（"2 5 4 10 6" 这类化学式被当成题号 ⇒ 定位全乱）',
    file: '.tools/lib/question-blocks.mjs',
    from: '    const strong = countLetters(rest) >= MIN_STEM_LETTERS && looksLikeStem(rest);',
    to: '    const strong = looksLikeStem(rest);',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '定位器不再按官方题号集合过滤（坐标轴刻度 400/500 被当成题号 ⇒ 后面题全定位不到）',
    file: '.tools/lib/question-blocks.mjs',
    from: '    const no = Number(m[1]);\n    if (validNos && !validNos.has(no)) return null;',
    to: '    const no = Number(m[1]);\n    if (false && validNos && !validNos.has(no)) return null;',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '定位器把空续页也当成跨页（下一页开头就出题时拼上一条空白 ⇒ 图被拉长）',
    file: '.tools/lib/question-blocks.mjs',
    from: '        if (candLine.top - nextBody.top >= 3) {',
    to: '        if (true) {',
    cmd: 'node .tools/verify-paper-images.mjs'
  },
  {
    label: '定位器不再剔除数字开头的续行（"10 cm3 of 1.00 mol" 被当成第 10 题 ⇒ 题面对错题）',
    file: '.tools/lib/question-blocks.mjs',
    from: '  if (/^[a-z]/.test(t)) return false;      // 小写开头 ⇒ 多半是续行',
    to: '  if (false) return false;      // 小写开头 ⇒ 多半是续行',
    cmd: 'node .tools/verify-paper-images.mjs'
  }
];
