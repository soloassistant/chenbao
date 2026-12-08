/**
 * mutations-paper-exam.mjs —— `verify:paper-exam` 的变异用例（2026-12-01）。
 *
 * 为什么必须有它：本仓的 `verify:mutation-coverage` 门禁规定 ——
 * 「新增一个 verify 脚本时：要么给它配一条变异，要么明确登记成 BROWSER/DEBT。
 *   漏登记就红。」而 DEBT 债务上限已锁死 14（现有 14 条），不许再加 ⇒ 只能配变异。
 *
 * 每条变异都必须让门禁**变红**，否则说明这条断言没有判别力（恒真 = 没写）。
 *
 * 打靶对象分两类：
 *   · `src/services/paperExam.ts` —— 判分口径（mc/multi/numeric）与查表
 *   · `src/services/paperAiGrading.ts` —— 模型回复的逐题校验（越界/缺题/给分点不对应）
 *
 * ⚠️ 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言），
 *   所以这里用「整行 + 上下文」而不是裸词。
 *
 * ⚠️ 变异框架要求「目标文件没有未提交改动」⇒ 这批用例要等本轮改动**提交后**才跑得动
 *   （未提交时 mutation-verify 会拒绝变异并报 ERROR —— 那是框架的保护，不是本文件的错）。
 */
export default [
  {
    label: 'mc 判分恒真（选什么都算对 ⇒ 客观题分数全是假的）',
    file: 'src/services/paperExam.ts',
    from: '    return q.answer.some((a) => normalizePaperText(a) === picked);',
    to: '    return true;',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'multi 少选/多选也算对（集合比较被拆掉 ⇒ 漏选的题也拿分）',
    file: 'src/services/paperExam.ts',
    from: '    if (picked.length !== expected.length) return false;',
    to: '    if (false) return false;',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'numeric 容差被放大到 100%（任何数值都算对 ⇒ 数值题全给分）',
    file: 'src/services/paperExam.ts',
    from: '  const tol = Math.max(0.01, Math.abs(nb) * 0.005);',
    to: '  const tol = Math.max(100, Math.abs(nb) * 1);',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '查表命中失败时返回空对象而不是 null（页面会把"没命中"当成"命中"⇒ 空卷面白屏）',
    file: 'src/services/paperExam.ts',
    from: '  return null;\n}\n\n/** 按 qp 查结构化卷面（用内置索引）；查不到返回 null。 */',
    to: '  return { title: "", totalMarks: 0, durationMin: 90, questions: [], markScheme: [] };\n}\n\n/** 按 qp 查结构化卷面（用内置索引）；查不到返回 null。 */',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'AI 批改不再校验分值越界（模型给 100 分也照收 ⇒ 成绩单是假的）',
    file: 'src/services/paperAiGrading.ts',
    from: '    if (!Number.isInteger(awarded) || awarded < 0 || awarded > exp.maxMark) {\n      return { ok: false, reason: \'ai-invalid\' };\n    }',
    to: '    if (!Number.isInteger(awarded)) {\n      return { ok: false, reason: \'ai-invalid\' };\n    }',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'AI 批改不再校验"少题"（模型漏判一题也当成功 ⇒ 少给的分被当成满分）',
    file: 'src/services/paperAiGrading.ts',
    from: '  if (seen.size !== expected.length) return { ok: false, reason: \'ai-invalid\' };',
    to: '  if (false) return { ok: false, reason: \'ai-invalid\' };',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'AI 批改不再校验给分点与 ms 一一对应（少报/多报给分点都放行）',
    file: 'src/services/paperAiGrading.ts',
    from: '    if (!samePointMultiset(codes, exp.codes)) return { ok: false, reason: \'ai-invalid\' };',
    to: '    if (false) return { ok: false, reason: \'ai-invalid\' };',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '多重集比较只比前缀不比长度（少报一个给分点也放过）',
    file: 'src/services/paperAiGrading.ts',
    from: '  if (a.length !== b.length) return false;\n  const sa = [...a].sort();',
    to: '  if (false) return false;\n  const sa = [...a].sort();',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '额度闸门被绕过（quota 时也照样调模型 ⇒ 额度用尽还能烧钱）',
    file: 'src/services/paperAiGrading.ts',
    from: '  const guard = await guardAiEntry(prompt);\n  if (!guard.ok) {',
    to: '  const guard = { ok: true };\n  if (!guard.ok) {',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '真题新会话剩余时长返回 0（复现"进卷 1 秒自动交卷"的缺陷 ⇒ 计时判定必须有判别力）',
    file: 'src/services/paperExam.ts',
    from: "    return { left: durationSec, phase: 'exam', resumed: false, startedAt: input.now };",
    to: "    return { left: 0, phase: 'exam', resumed: false, startedAt: input.now };",
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '页面不把 timing.left 喂给 setLeft（改回字面 0 ⇒ 真题新会话又是 00:00 且秒交卷）',
    file: 'src/pages/mockExam/index.tsx',
    from: '      setLeft(timing.left);',
    to: '      setLeft(0);',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'hasPaperStructure 恒真（所有卷都自称「站内作答」⇒ 点进去才发现只能看 PDF）',
    file: 'src/services/paperExam.ts',
    from: 'export function hasPaperStructure(qp: string): boolean {\n  return findPaperStructure(STRUCTURE_INDEX, qp) !== null;\n}',
    to: 'export function hasPaperStructure(qp: string): boolean {\n  return true;\n}',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: 'hasPaperStructure 恒假（所有卷都自称「仅原卷」⇒ 能站内作答的卷也点不进去）',
    file: 'src/services/paperExam.ts',
    from: 'export function hasPaperStructure(qp: string): boolean {\n  return findPaperStructure(STRUCTURE_INDEX, qp) !== null;\n}',
    to: 'export function hasPaperStructure(qp: string): boolean {\n  return false;\n}',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '列表页又按 row.qp 生成逐卷入口（下载入口回来了）',
    file: 'src/components/PaperLibrary/index.tsx',
    from: '            onClick={startSample}',
    to: '            onClick={() => void open(row.qp)}',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '页脚外链又指向外部 PDF（官方考纲被换成下载地址）',
    file: 'src/components/PaperLibrary/index.tsx',
    from: "  edexcel: 'https://qualifications.pearson.com/en/qualifications/edexcel-international-advanced-levels.html',",
    to: "  edexcel: 'https://example.invalid/paper.pdf',",
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '样例标题去掉「非历年真题」标注（用户分不清真假卷）',
    file: 'src/data/paperStructures.json',
    from: '"title": "自编样例卷 · 纯数基础（样例卷·自编题，非历年真题）",',
    to: '"title": "自编样例卷 · 纯数基础",',
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '整卷模考页头又写回「历年真题」（样例卷被标成真题）',
    file: 'src/store/language.ts',
    from: "'mock.paperTitle': '整卷模考',",
    to: "'mock.paperTitle': '历年真题',",
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '组模拟卷文案说成「按这套真题的考卷结构」（实际是按单元考点组卷 ⇒ 文案说错事）',
    file: 'src/store/language.ts',
    from: "'papers.mockStart': '按本单元考点组一套模拟卷',",
    to: "'papers.mockStart': '按这套真题的考卷结构组一套模拟卷',",
    cmd: 'node .tools/verify-paper-exam.mjs'
  },
  {
    label: '真题作答页标题又写回「模拟卷」（用户从真题点进来，页头说自己是模拟卷）',
    file: 'src/pages/mockExam/index.tsx',
    from: '          <Text className={styles.title}>{t(\'mock.paperTitle\')}</Text>\n          {paperPhase === \'exam\' ? (',
    to: '          <Text className={styles.title}>{t(\'mock.title\')}</Text>\n          {paperPhase === \'exam\' ? (',
    cmd: 'node .tools/verify-paper-exam.mjs'
  }
];
