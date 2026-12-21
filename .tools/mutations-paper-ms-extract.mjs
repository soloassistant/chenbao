/**
 * mutations-paper-ms-extract.mjs —— `verify:paper-ms-extract` 的变异用例。
 *
 * 打靶对象：`.tools/lib/ms-line-marks.mjs`（**判定逻辑**的共享纯函数）。
 *
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么必须打这些点
 *
 * 「站内可答题」这条链路的失败症状极安静：
 *   · 小问号识别放宽/收紧 ⇒ 同一份卷被切成不一样的题（用户按错的题自评）；
 *   · 官方总分那一行被当成给分点 ⇒ 小问总分翻倍；
 *   · 表头找不到却照样产出 ⇒ 抽出的是错的列；
 *   · 卷级对账失效 ⇒ 分值对不上的卷也进了可答题集合；
 *   · 计数与明细脱节 ⇒ 报告里的「可答题 N 份」与实际对不上。
 *
 * ⚠ 判定逻辑**不许**打在产物 JSON 上：那份文件正被长跑抽取器持续改写
 *   ⇒ 变异会被写盘覆盖、还原也会被覆盖（RESTORE_MISMATCH）⇒ 判别力静默归零。
 *   ⇒ 全部打在共享纯函数上。
 */

const CMD = 'node .tools/verify-paper-ms-extract.mjs';

export default [
  {
    label: '小问号只认纯数字（1(a)(i) 这种带后缀的不认）⇒ A1 必须红（题被切成不一样的）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: 'const PART_NO = /^(\\d{1,2})((?:\\([a-z]+\\))*)$/i;',
    to: 'const PART_NO = /^(\\d{1,2})$/i;',
    cmd: CMD
  },
  {
    label: '独占一行的裸数字被丢掉（没给分点）⇒ A2 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    for (const v of bare) {',
    to: '    for (const v of aWords.length ? bare : []) {',
    cmd: CMD
  },
  {
    label: '表头找不到也照样往下走 ⇒ A1 必须红（抽出的是错的列）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  if (!hdr) {',
    to: '  if (false) {',
    cmd: CMD
  },
  {
    label: '卷级对账失效（永远算通过）⇒ A4 必须红（总分对不上也进可答题集合）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  } else if (sum !== declared) {',
    to: '  } else if (false) {',
    cmd: CMD
  },
  {
    label: '产物计数与明细脱节（可答题数直接抄总数）⇒ B4 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    answerable: okOnes.length,',
    to: '    answerable: list.length,',
    cmd: CMD
  },
  {
    label: '缺口台账核对恒真（漏登也不报）⇒ B6 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    ok: gapList.length === badOnes.length && missing.length === 0 && extra.length === 0,',
    to: '    ok: true,',
    cmd: CMD
  },
  {
    label: '已登记 ms 的收集漏掉一份登记（覆盖率静默少算）⇒ B8 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '      if (it && it.role === \'ms\' && it.key) keys.add(it.key);',
    to: '      if (it && it.role === \'ms\' && it.key && it.key.endsWith(\'_11\')) keys.add(it.key);',
    cmd: CMD
  },
  {
    label: '小问号退回单字母（3(ii) 不再被当成新小问）⇒ A9 必须红（2018 数学卷整卷被误判不可答）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: 'const PART_NO = /^(\\d{1,2})((?:\\([a-z]+\\))*)$/;',
    to: 'const PART_NO = /^(\\d{1,2})(\\([a-z]\\))?$/;',
    cmd: CMD
  },
  {
    label: '每行分值版式的小问号退回单字母（2(ii)/2(iii) 不认）⇒ A10 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: 'const PART_NO = /^(\\d{1,2})((?:\\([a-z]+\\))*)$/i;',
    to: 'const PART_NO = /^(\\d{1,2})((?:\\([a-z]\\)){0,2})$/i;',
    cmd: CMD
  },
  {
    label: '连写给分码不再拆分（M1A1 整词丢掉）⇒ A11 必须红（给分点合计对不上官方小问总分）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '  if (!atoms.length || covered !== t.length) return [];\n  return atoms;',
    to: '  if (!atoms.length || covered !== t.length) return [];\n  return [];',
    cmd: CMD
  },
  {
    label: 'ft 退回大小写敏感（A1A1ft 整词丢掉）⇒ A11 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: "const FT_SUFFIX = '([Ff](?:[Tt])?)?';",
    to: "const FT_SUFFIX = '([FT][Tt])?';",
    cmd: CMD
  },
  {
    label: '单个小写 f 后缀不认（A1f 整词丢掉）⇒ A20/A21 必须红（每份卷恰好少 1 分）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: "const FT_SUFFIX = '([Ff](?:[Tt])?)?';",
    to: "const FT_SUFFIX = '([Ff][Tt])?';",
    cmd: CMD
  },
  {
    label: '连写路径不拆多原子（A1fM1 只认第一个码）⇒ A21 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    covered = m.index + m[0].length;',
    to: '    covered = t.length;',
    cmd: CMD
  },
  {
    label: '「Alternative」标题改回按整行判（Guidance 列的注释也把主解法的分吞掉）⇒ A12 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    if (isAlternativeHeading(answerText, codes.length > 0)) {',
    to: '    if (isAlternativeHeading(text, codes.length > 0)) {',
    cmd: CMD
  },
  {
    label: '「Alternative」标题不再生效（分支码被算进总分）⇒ A13/A41 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    if (isAlternativeHeading(answerText, codes.length > 0)) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '分支标题只认 `alternative method`（漏掉 scheme / 无修饰两种官方写法）⇒ A39/A41 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '  if (!/^alternative\\b/i.test(t)) return false;',
    to: '  if (!/^alternative\\s+method\\b/i.test(t)) return false;',
    cmd: CMD
  },
  {
    label: '分支标题不再要求「指明是给哪道题的」（`for question N`）⇒ A40 必须红（散文被误判成标题）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '  return /\\bfor\\s+question\\s*\\d/i.test(t);',
    to: '  return true;',
    cmd: CMD
  },
  {
    label: '分支标题不再要求「这一行自己没有给分码」⇒ A40 必须红（主解法的分被吞掉）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '  if (rowHasCodes) return false;',
    to: '  if (false) return false;',
    cmd: CMD
  },
  {
    label: '可选解法（EITHER/OR 分支）不再判对得上 ⇒ A14/A15 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '      alternatives: !match && alternativesMatchTotal(p.points, p.totalMark)',
    to: '      alternatives: false',
    cmd: CMD
  },
  {
    label: '行尾 OR 不再切分支 ⇒ A15 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    else if (/\\bOR\\s*$/i.test(a) && i + 1 < list.length) starts.add(i + 1);',
    to: '    else if (false) starts.add(i + 1);',
    cmd: CMD
  },
  {
    label: 'Method N 不再切分支 ⇒ A17 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    else if (/\\bMethod\\s+[2-9]\\b/i.test(a) && i + 1 < list.length) starts.add(i + 1);',
    to: '    else if (false) starts.add(i + 1);',
    cmd: CMD
  },
  {
    label: '独立一行的 Method N 不再打分支起点标记 ⇒ A18 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '      if (/\\bMethod\\s+[2-9]\\b/i.test(text)) pendingBranch = true;',
    to: '      if (false) pendingBranch = true;',
    cmd: CMD
  },
  {
    label: 'branchStart 标记不再被分支切分识别 ⇒ A19 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '    if (list[i].branchStart === true) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '多根定位只看第一个根（官方原件在第二个根 ⇒ 被误报 not-on-disk）⇒ A23 必须红',
    file: '.tools/lib/ms-file-roots.mjs',
    from: '  for (const root of list) {',
    to: '  for (const root of list.slice(0, 1)) {',
    cmd: CMD
  },
  {
    label: '多根定位永远返回 null（在盘上的文件全被当成缺失）⇒ A22 必须红',
    file: '.tools/lib/ms-file-roots.mjs',
    from: '    if (exists(abs)) return abs;',
    to: '    if (false && exists(abs)) return abs;',
    cmd: CMD
  },
  {
    label: '递降给分码（B2, 1, 0）不再拼接（官方拆成三个词 ⇒ 整行被丢）⇒ A25/A26 必须红',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '      const m = GRADUATED.exec(joined);',
    to: '      const m = null;',
    cmd: CMD
  },
  {
    label: '递降给分码取最小值（0）而不是最高分 ⇒ A25/A26 必须红（给分点合计对不上官方总分）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '          mark: Number(m[2]),\n          raw: joined,',
    to: '          mark: Number(m[4]),\n          raw: joined,',
    cmd: CMD
  },
  {
    label: '`Total: N` 行不再识别（当成给分点 ⇒ 各小问之和翻倍）⇒ A28/A29/A30 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    if (totalWithNumber || totalBare) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '大题级对账恒真（给分点对不上官方总分也放行）⇒ A30 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  return { ok: problems.length === 0, problems, sum: sumTotals, sumTotals, declared, granularity };",
    to: "  return { ok: true, problems, sum: sumTotals, sumTotals, declared, granularity };",
    cmd: CMD
  },
  {
    label: 'Marks 列左缘余量：只认 12（丢掉 6 这一档候选）⇒ A78 必须红（答案列里的数字被当成给分点 ⇒ 整族错账）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  const legacyGap = Number(opts.marksLeftGap) || 6;',
    to: '  const legacyGap = Number(opts.marksLeftGap) || 12;',
    cmd: CMD
  },
  {
    label: 'Marks 列左缘余量：固定 6（丢掉 12 这一档候选）⇒ A78 必须红（分值词落在 6~12 之间的卷一个分值都读不到）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  const legacyGap = Number(opts.marksLeftGap) || 6;',
    to: '  const legacyGap = 6;',
    cmd: CMD
  },
  {
    label: '候选择优改成取**最后一个**通过对账的候选 ⇒ A42 必须红',
    file: '.tools/lib/ms-extract-select.mjs',
    from: '  const okOne = list.find((c) => c.ok === true);',
    to: '  const okOne = list.filter((c) => c.ok === true).pop();',
    cmd: CMD
  },
  {
    label: '候选择优改成取**最不接近**官方总分的那份 ⇒ A43/A44 必须红',
    file: '.tools/lib/ms-extract-select.mjs',
    from: '    if (g < bestGap) {',
    to: '    if (g > bestGap) {',
    cmd: CMD
  },
  {
    label: '候选择优并列时取小问数**少**的 ⇒ A44 必须红',
    file: '.tools/lib/ms-extract-select.mjs',
    from: '      if (Number(c.parts || 0) > Number(best.parts || 0)) best = c;',
    to: '      if (Number(c.parts || 0) < Number(best.parts || 0)) best = c;',
    cmd: CMD
  },
  {
    label: '失败原因不再认候选自带的 reason ⇒ A45 必须红',
    file: '.tools/lib/ms-extract-select.mjs',
    from: '  if (c.reason) return c.reason;',
    to: '  if (false) return c.reason;',
    cmd: CMD
  },
  {
    label: '缺失的合计不再先判空（Number(null)=0 被当成「读到 0 分」）⇒ A45 必须红',
    file: '.tools/lib/ms-extract-select.mjs',
    from: "    if (c.sum === null || c.sum === undefined || c.sum === '') return Number.POSITIVE_INFINITY;",
    to: '    /* 空值不再特殊处理 */',
    cmd: CMD
  },
  {
    label: '`Total:` 粒度恒判大题级（数学卷整族丢分）⇒ A48/A49 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "    if (n > 1) return 'part';",
    to: "    if (false) return 'part';",
    cmd: CMD
  },
  {
    label: '`Total:` 粒度恒判小问级（实操卷整族翻倍）⇒ A48/A50 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  return 'question';",
    to: "  return 'part';",
    cmd: CMD
  },
  {
    label: '小问级 `Total:` 不再当成该小问的给分点 ⇒ A49 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  if (granularity === 'part') {\n    const byPart = new Map();",
    to: "  if (false) {\n    const byPart = new Map();",
    cmd: CMD
  },
  {
    label: '对账不再按小问级粒度（只按大题级对账）⇒ A49 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  if (granularity === 'part') {\n    /* 小问级",
    to: "  if (false) {\n    /* 小问级",
    cmd: CMD
  },
  {
    label: '空壳小问不再可丢弃（水印行碎片切出的空壳 ⇒ 整卷判负）⇒ A52 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  if (dropShellParts) {',
    to: '  if (false) {',
    cmd: CMD
  },
  {
    label: '老版式卷级对账恒真（给分点对不上封面总分也放行）⇒ A34 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  return { ok: problems.length === 0, problems, sum, declared };',
    to: '  return { ok: true, problems, sum, declared };',
    cmd: CMD
  },
  {
    label: '兄弟小问段不再替换（(b) 被接在 (a) 后面 ⇒ 1(a)(b)(i)）⇒ A36 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '      st = { num: st ? st.num : null, letter: seg, roman: st ? st.roman : null };',
    to: '      st = { num: st ? st.num : null, letter: st ? st.letter : null, roman: st ? st.roman : null };',
    cmd: CMD
  },
  {
    label: '带 Guidance 列的现代四列表也被当成老版式 ⇒ A38 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: "    const hasGuidance = ws.some((w) => /^guidance$/i.test(String(w.text || '').trim()));",
    to: '    const hasGuidance = false;',
    cmd: CMD
  },
  {
    label: '无列头时 Marks 列右缘收紧（给分码被切在边界外）⇒ A35 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '    marksRight: mx + 34,',
    to: '    marksRight: mx + 6,',
    cmd: CMD
  },
  {
    label: '答案键表只认第一组列（并排两列只读一半 ⇒ 题数少一半）⇒ A53 必须红',
    file: '.tools/lib/ms-mcq-key.mjs',
    from: '    if (best !== null) columns.push({ questionX: qx, keyX: best });',
    to: '    if (best !== null && columns.length === 0) columns.push({ questionX: qx, keyX: best });',
    cmd: CMD
  },
  {
    label: '答案键表的答案字母不归一（大写变小写）⇒ A54 必须红',
    file: '.tools/lib/ms-mcq-key.mjs',
    from: "      const letter = String(keyWord.text || '').trim().toUpperCase();",
    to: "      const letter = String(keyWord.text || '').trim().toLowerCase();",
    cmd: CMD
  },
  {
    label: '答案键表不再核对题数与封面总分 ⇒ A55 必须红（没对账也放行）',
    file: '.tools/lib/ms-mcq-key.mjs',
    from: '  } else if (count !== declared) {',
    to: '  } else if (false) {',
    cmd: CMD
  },
  {
    label: '答案键表缺题号不再报出 ⇒ A56 必须红（表没读全也静默通过）',
    file: '.tools/lib/ms-mcq-key.mjs',
    from: '    if (!seen.has(i)) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '「key」表头放宽成「key 或 answer」⇒ A57 必须红（现代四列表被误当成答案键表）',
    file: '.tools/lib/ms-mcq-key.mjs',
    from: 'const H_KEY = /^key$/i;',
    to: 'const H_KEY = /^(key|answer)$/i;',
    cmd: CMD
  },
  {
    label: '明细：说明文字不再截断 ⇒ A60 必须红（悄悄截断，用户看不出来）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: '  if (raw.length <= MAX_POINT_TEXT) return raw;',
    to: '  return raw;',
    cmd: CMD
  },
  {
    label: '明细：多套解法不再只留对得上的一套 ⇒ A61 必须红（直加 ⇒ 分值翻倍）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: '  const hit = branches.find((b) => sum(b) === total);\n  return hit || list;',
    to: '  return list;',
    cmd: CMD
  },
  {
    label: '明细：每小问的官方总分被写成 0 ⇒ A58 必须红（自评上限归零）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: '      totalMark: Number.isFinite(totalMark) ? totalMark : 0,',
    to: '      totalMark: 0,',
    cmd: CMD
  },
  {
    label: '明细：给分点说明被丢掉 ⇒ A59 必须红（用户看不到官方答案要点）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: '          text: pointTextOf(x)',
    to: "          text: ''",
    cmd: CMD
  },
  {
    label: '明细：说明文字不再合并「官方答案要点 + 官方指导」⇒ A59 必须红（指导语丢失）',
    file: '.tools/lib/ms-points-detail.mjs',
    from: "      : [point.answer, point.guidance]\n          .filter((s) => typeof s === 'string' && s.trim())\n          .join(' ')\n          .trim();",
    to: "      : '';",
    cmd: CMD
  },
  {
    label: '连写小问号不再拆开（1(a) / 1(b)(i) 认不出）⇒ A63 必须红（同族 467 份落「认不出所属小问」）',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  if (i === 0 && list.length) {',
    to: '  if (false) {',
    cmd: CMD
  },
  {
    label: '行内方括号版式：小问号不再做顺序约束（`1 mark …` / 裸数字被当成新小问）⇒ A64 必须红',
    file: '.tools/lib/ms-bracket-inline.mjs',
    from: '  if (a === b) return /\\(/.test(merged);\n  return a === b + 1;',
    to: '  return true;',
    cmd: CMD
  },
  {
    label: '行内方括号版式：顶号读不出（顺序约束永远拒接 ⇒ 整族只留第一个小问）⇒ A64 必须红',
    file: '.tools/lib/ms-bracket-inline.mjs',
    from: "  const m = /^(\\d{1,2})/.exec(String(no || ''));\n  return m ? Number(m[1]) : null;",
    to: '  return null;',
    cmd: CMD
  },
  {
    label: 'line-marks 的 codesAsMarks 变体失效（给分码永远不算分值）⇒ A65 必须红（0580 混列 230 份丢）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    const codeNums = opts.codesAsMarks',
    to: '    const codeNums = false',
    cmd: CMD
  },
  {
    /* ── 2026-12-19：共享表头层（ms-header.mjs）── */
    label: '表头：`Mark scheme` 不再当答案列（第一个 `Mark` 被当成 Marks 列 ⇒ 列边界错）⇒ A66 必须红',
    file: '.tools/lib/ms-header.mjs',
    from: "  { text: 'mark scheme', re: /^mark\\s+scheme$/i, role: 'answer' },",
    to: "  { text: 'mark scheme', re: /^mark\\s+scheme$/i, role: 'marks' },",
    cmd: CMD
  },
  {
    label: '表头指纹：不再要求「整行都是列标签」（说明段落被当成表头候选 ⇒ 列边界全错）⇒ A67 必须红',
    file: '.tools/lib/ms-header.mjs',
    from: '  if (!f.allLabels) return null;\n  if (!f.question || !f.marks) return null;',
    to: '  if (!f.question || !f.marks) return null;',
    cmd: CMD
  },
  {
    label: '表头：不再要求「Marks 列必须有」⇒ A68 必须红（列头缺 Marks 也被当表头 ⇒ 切列全错）',
    file: '.tools/lib/ms-header.mjs',
    from: '  if (!f.question || !f.marks) return false;\n  return !!(f.answer || f.guidance);',
    to: '  if (!f.question) return false;\n  return !!(f.answer || f.guidance);',
    cmd: CMD
  },
  {
    label: '候选计划：Marks 左缘候选只留 6（丢掉 12）⇒ A76 必须红（候选被悄悄删掉 ⇒ 9709_s17 族整族判负）',
    file: '.tools/lib/ms-header-plan.mjs',
    from: 'export const MARKS_LEFT_GAPS = [6, 12];',
    to: 'export const MARKS_LEFT_GAPS = [6];',
    cmd: CMD
  },
  {
    label: '候选计划：legacy 的 mark-points 被换成 shared ⇒ A76 必须红（判据被替换 ⇒ 19 份回归复发）',
    file: '.tools/lib/ms-header-plan.mjs',
    from: "  push({ parser: 'mark-points', headerMode: 'legacy', variant: '' });",
    to: "  push({ parser: 'mark-points', headerMode: 'shared', variant: 'shared-header' });",
    cmd: CMD
  },
  {
    label: '候选计划：共享表头层候选被删掉 ⇒ A76 必须红（0610/0620 的新表头卷又读不出来了）',
    file: '.tools/lib/ms-header-plan.mjs',
    from: "  push({ parser: 'mark-points', headerMode: 'shared', variant: 'shared-header' });",
    to: "  /* 共享表头层候选被删掉了 */",
    cmd: CMD
  },
  {
    label: '候选收集：短路失效（第一个 ok 之后仍继续试 shared）⇒ A77 必须红（legacy 优先被打破）',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    if (candidate.ok) break;',
    to: '    if (false) break;',
    cmd: CMD
  },
  {
    label: 'legacy 表头口径：mark-points 的 Marks 右缘余量改成 12 ⇒ A70 必须红（列边界与旧实现不一致 ⇒ 回归）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: '  marksRightGap: 6,',
    to: '  marksRightGap: 12,',
    cmd: CMD
  },
  {
    label: 'legacy 表头口径：old-style 不再认 `Mark`（单数）⇒ A70 必须红（老卷的列头变体读不出来）',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  marksRe: /^marks?$/i,',
    to: '  marksRe: /^marks$/i,',
    cmd: CMD
  },
  {
    label: 'legacy 表头口径：答案列左缘从 q.x1+4 改成 q.x1+2 ⇒ A70 必须红（切列偏移与旧实现不一致）',
    file: '.tools/lib/ms-header.mjs',
    from: '      answerLeft: q.x1 + answerLeftOffset,',
    to: '      answerLeft: q.x1 + 2,',
    cmd: CMD
  },
  {
    label: 'mark-points：headerMode 分派失效（永远走 shared）⇒ A73 必须红（legacy 优先被打破）',
    file: '.tools/lib/ms-mark-points.mjs',
    from: "  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';",
    to: "  const headerMode = 'shared';",
    cmd: CMD
  },
  {
    label: 'line-marks：headerMode 分派失效（永远走 shared）⇒ A72 必须红（legacy 优先被打破）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';",
    to: "  const headerMode = 'shared';",
    cmd: CMD
  },
  {
    label: 'old-style：headerMode 分派失效（永远走 shared）⇒ A74 必须红（legacy 优先被打破）',
    file: '.tools/lib/ms-old-style.mjs',
    from: "  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';",
    to: "  const headerMode = 'shared';",
    cmd: CMD
  },
  {
    label: '表头：多个候选时改成取**最靠前**的（不再按重复次数择优）⇒ A69 必须红',
    file: '.tools/lib/ms-header.mjs',
    from: '    if (!bestList || list.length > bestList.length) bestList = list;',
    to: '    if (!bestList) bestList = list;',
    cmd: CMD
  },
  {
    label: '官方总分行：`Total:` 的数字被当成给分点（不再单独记账）⇒ A79 必须红（小问 Σ 翻倍 ⇒ 对不上封面）',
    file: '.tools/lib/ms-official-totals.mjs',
    from: '      continue;\n    }\n\n    /* ② 当前小问 */',
    to: '    }\n\n    /* ② 当前小问 */',
    cmd: CMD
  },
  {
    label: '官方总分行：`Total:` 只认「标签后**紧邻**的数字」放宽成「任意含数字的词」⇒ A83 必须红（`Total internal reflection…` 被误当成官方总分）',
    file: '.tools/lib/ms-official-totals.mjs',
    from: '  if (labelIndex + 1 >= list.length) return null;\n  const n = numberInWord(list[labelIndex + 1].text);\n  if (n === null || n <= 0) return null;\n  return { total: n, labelIndex };',
    to: '  for (let i = labelIndex + 1; i < list.length; i += 1) {\n    const n = numberInWord(list[i].text);\n    if (n !== null && n > 0) return { total: n, labelIndex };\n  }\n  return null;',
    cmd: CMD
  },
  {
    label: '官方总分行：卷级对账失效（永远算通过）⇒ A81 必须红（总分对不上也进可答题集合）',
    file: '.tools/lib/ms-official-totals.mjs',
    from: '  if (Number.isFinite(declared) && declared > 0 && sumPoints !== declared) {',
    to: '  if (false) {',
    cmd: CMD
  },
  {
    label: '官方总分行：大题级交叉核对失效（不再比对小问合计与官方 Total）⇒ A86 必须红',
    file: '.tools/lib/ms-official-totals.mjs',
    from: '    if (got > 0 && got !== Number(off)) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '候选计划：official-totals 候选被**重复登记**（同一判据在计划里跑两遍）⇒ A82 必须红（候选计划结构被污染）',
    file: '.tools/lib/ms-header-plan.mjs',
    from: "  for (const source of ['column', 'bracket']) {",
    to: "  push({ parser: 'official-totals', headerMode: 'legacy', variant: 'official-totals,column', partMarkSource: 'column' });\n  for (const source of ['column', 'bracket']) {",
    cmd: CMD
  },
  {
    label: '官方总分行：小问总分的两个载体被合并成一个（bracket 载体消失）⇒ A84 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: "  for (const source of ['column', 'bracket']) {",
    to: "  for (const source of ['column']) {",
    cmd: CMD
  },
  {
    label: '候选计划：判据 X 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A75/A95 必须红（代际顺序被破坏 ⇒ 可能抢在旧判据前面）',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[3];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 X：Marks 列的「裸数字 + 紧跟 mark/marks」判据失效（不再排除档位分值）⇒ A87/A93 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  const t = String(next.text || '').trim().toLowerCase();\n  return t === 'mark' || t === 'marks';",
    to: '  return false;',
    cmd: CMD
  },
  {
    label: '判据 X：噪声规则精确化失效（精确版退回宽松版）⇒ A88 必须红（正文里提到 published 的行被整行丢掉）',
    file: '.tools/lib/ms-line-marks.mjs',
    from: "  return NOISE.map((re) => (re.source === 'PUBLISHED' ? /^PUBLISHED$/i : re));",
    to: '  return NOISE;',
    cmd: CMD
  },
  {
    label: '判据 X：噪声精确化**没接进抽取器**（抽取时永远用宽松规则）⇒ A96 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '  const noise = noiseRules(opts.noisePublishedExact === true);',
    to: '  const noise = noiseRules(false);',
    cmd: CMD
  },
  {
    label: '判据 X：`excludeMarkWord` 开关失效（档位分值又被当成给分点）⇒ A93 必须红',
    file: '.tools/lib/ms-line-marks.mjs',
    from: '    const mWords = opts.excludeMarkWord\n      ? mWordsAll.filter((w) => !isBandMarkToken(ws, ws.indexOf(w)))\n      : mWordsAll;',
    to: '    const mWords = mWordsAll;',
    cmd: CMD
  },
  {
    label: '判据 X：等级档表**跨页断开不再合并**（同一张表被当成两张）⇒ A89 必须红',
    file: '.tools/lib/ms-level-bands.mjs',
    from: '    if (prev && `${prev.title}|${prev.tableName}` === key) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 X：等级档卷的**卷级对账失效**（Σ 对不上封面也放行）⇒ A90 必须红',
    file: '.tools/lib/ms-level-bands.mjs',
    from: '  if (sum !== declaredTotal) {',
    to: '  if (false) {',
    cmd: CMD
  },
  {
    label: '判据 X：块标题里的**题号抽不出来**（单元标签退化成「档N」）⇒ A91 必须红',
    file: '.tools/lib/ms-level-bands.mjs',
    from: '  const re = /Question\\s*\\(?([0-9]+(?:\\([a-z]+\\))*)\\)?/gi;',
    to: '  const re = /(?!)/g;',
    cmd: CMD
  },
  {
    label: '判据 X：等级档候选**永远判负**（官方总分对上了也不放行）⇒ A94 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'level-bands',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'level-bands',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 Y：Part 明写满分的标题正则失效（读不到 `maximum N marks`）⇒ A97/A98 必须红',
    file: '.tools/lib/ms-part-titles.mjs',
    from: "export const PART_TITLE_RE = /^Part\\s*\\(([a-z])\\)\\s*[–—-]?\\s*.*?\\(maximum\\s+(\\d{1,3})\\s*marks?\\)/i;",
    to: "export const PART_TITLE_RE = /^Part\\s*\\(([a-z])\\)\\s*[–—-]?\\s*.*?\\(max\\s+(\\d{1,3})\\s*marks?\\)/i;",
    cmd: CMD
  },
  {
    label: '判据 Y：每题满分改成「只取最后一个 Part」（不再求和）⇒ A97 必须红',
    file: '.tools/lib/ms-part-titles.mjs',
    from: "  const perQuestion = parts.reduce((a, p) => a + p.max, 0);",
    to: "  const perQuestion = parts.length ? parts[parts.length - 1].max : 0;",
    cmd: CMD
  },
  {
    label: '判据 Y：卷级对账失效（每题满分 × 题数 ≠ 封面总分也放行）⇒ A99 必须红',
    file: '.tools/lib/ms-part-titles.mjs',
    from: "  if (sum !== declared) {",
    to: "  if (false) {",
    cmd: CMD
  },
  {
    label: '判据 Y：明写题数与官方每题分值矛盾的检查失效（只挑一个信）⇒ A101 必须红',
    file: '.tools/lib/ms-part-titles.mjs',
    from: "    const bad = eachOuts.filter((v) => answerCount * v !== declared);",
    to: "    const bad = [];",
    cmd: CMD
  },
  {
    label: '判据 Y：官方「每题分值」只取第一句（后面的矛盾句被忽略）⇒ A101 必须红',
    file: '.tools/lib/ms-part-titles.mjs',
    from: "      if (Number.isFinite(n) && n > 0 && !eachOuts.includes(n)) eachOuts.push(n);",
    to: "      if (Number.isFinite(n) && n > 0 && eachOuts.length === 0) eachOuts.push(n);",
    cmd: CMD
  },
  {
    label: '判据 Y：候选 `part-titles` 永远判负（对上了也不放行）⇒ A103 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'part-titles',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'part-titles',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 Y：自评单元满分写成 0（官方 Part 满分没落进产物）⇒ A103 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "      units.push({ no: String(i + 1), totalMark: pt.perQuestion, points: [] });",
    to: "      units.push({ no: String(i + 1), totalMark: 0, points: [] });",
    cmd: CMD
  },
  {
    label: '候选计划：判据 Y 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A104 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[4];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 Z：官方满分句正则失效（读不到 `is marked out of N marks`）⇒ A106/A107 必须红',
    file: '.tools/lib/ms-band-per-question.mjs',
    from: "export const EACH_MARKED_OUT_RE = /Each\\s+[^.]{0,80}?\\bis\\s+marked\\s+out\\s+of\\s+(\\d{1,3})\\s*marks?/i;",
    to: "export const EACH_MARKED_OUT_RE = /Each\\s+[^.]{0,80}?\\bis\\s+noted\\s+out\\s+of\\s+(\\d{1,3})\\s*marks?/i;",
    cmd: CMD
  },
  {
    label: '判据 Z：满分句**跨行断开**不拼接（只用单行匹配）⇒ A106 必须红',
    file: '.tools/lib/ms-band-per-question.mjs',
    from: '    const pair = i + 1 < texts.length && texts[i + 1] ? `${t} ${texts[i + 1]}` : t;',
    to: '    const pair = t;',
    cmd: CMD
  },
  {
    label: '判据 Z：档表上界与官方每题满分的一致性检查失效 ⇒ A109 必须红',
    file: '.tools/lib/ms-band-per-question.mjs',
    from: "  if (!(bandMax > 0) || bandMax !== perQuestion) {",
    to: "  if (false) {",
    cmd: CMD
  },
  {
    label: '判据 Z：卷级对账失效（每题满分 × 题数 ≠ 封面总分也放行）⇒ A108 必须红',
    file: '.tools/lib/ms-band-per-question.mjs',
    from: "  const sum = perQuestion * count;\n  if (sum !== declared) {",
    to: "  const sum = perQuestion * count;\n  if (false) {",
    cmd: CMD
  },
  {
    label: '判据 Z：候选 `band-per-question` 永远判负（对上了也不放行）⇒ A112 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'band-per-question',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'band-per-question',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 Z：自评单元满分写成 0（官方每题满分没落进产物）⇒ A112 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '      units.push({ no: String(i + 1), totalMark: bz.perQuestion, points: [] });',
    to: '      units.push({ no: String(i + 1), totalMark: 0, points: [] });',
    cmd: CMD
  },
  {
    label: '候选计划：判据 Z 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A113 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[5];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
{
    label: '判据 W：`[Total: N]` 正则失效（读不到官方题级总分）⇒ A114/A115 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: "export const TOTAL_ROW_RE = /\\[\\s*Total\\s*[:：]?\\s*(\\d{1,3})\\s*\\]/gi;",
    to: "export const TOTAL_ROW_RE = /\\[\\s*Totals\\s*[:：]?\\s*(\\d{1,3})\\s*\\]/gi;",
    cmd: CMD
  },
  {
    label: '判据 W：题级总分的**数值上限**被收紧（一个都读不到）⇒ A114 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: '      if (Number.isFinite(n) && n > 0 && n <= MAX_UNIT_MARK) {',
    to: '      if (Number.isFinite(n) && n > 0 && n <= 0) {',
    cmd: CMD
  },
  {
    label: '判据 W：**卷级总分不再剔除**（等于封面总分的那条也当题级）⇒ A116 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: '  const kept = rows.filter((r) => r.totalMark !== declared);',
    to: '  const kept = rows.slice();',
    cmd: CMD
  },
  {
    label: '判据 W：卷级对账失效（Σ ≠ 封面总分也放行）⇒ A117 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: '  } else if (sum !== declared) {',
    to: '  } else if (false) {',
    cmd: CMD
  },
  {
    label: '判据 W：读不到任何题级总分时**照样判正** ⇒ A119 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: '    ok: problems.length === 0,',
    to: '    ok: problems.length === 0 || units.length === 0,',
    cmd: CMD
  },
  {
    label: '判据 W：单元标签不按**顺序号**（`1`…`N` 退化成 `0`…）⇒ A115 必须红',
    file: '.tools/lib/ms-official-total-rows.mjs',
    from: '  const units = kept.map((r, i) => ({ no: String(i + 1), totalMark: r.totalMark }));',
    to: '  const units = kept.map((r, i) => ({ no: String(i), totalMark: r.totalMark }));',
    cmd: CMD
  },
  {
    label: '判据 W：候选 `official-total-rows` 永远判负（对上了也不放行）⇒ A120 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'official-total-rows',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'official-total-rows',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 W：自评单元满分写成 0（官方题级总分没落进产物）⇒ A120 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    const units = chk.units.map((u) => ({ no: u.no, totalMark: u.totalMark, points: [] }));',
    to: '    const units = chk.units.map((u) => ({ no: u.no, totalMark: 0, points: [] }));',
    cmd: CMD
  },
  {
    label: '候选计划：判据 W 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A121 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[6];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
{
    label: '判据 V：字母段**不再重置**罗马段（`(b)` 又被拼成 `1(b)(iii)`）⇒ A122/A125 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '      st = { num: st ? st.num : null, letter: seg, roman: null };',
    to: '      st = { num: st ? st.num : null, letter: seg, roman: st ? st.roman : null };',
    cmd: CMD
  },
  {
    label: '判据 V：多字母噪声 `(so)` 不再忽略（又造出假小问）⇒ A123/A125 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '    if (seg.length > 1 && !ROMAN_SEG.test(seg)) continue; /* 多字母非罗马段 ⇒ 噪声，忽略 */',
    to: '    if (false) continue;',
    cmd: CMD
  },
  {
    label: '判据 V：容器小问不再剔除（题头行也当独立给分单元）⇒ A124/A125 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '    if (!p.points.length && isContainerPart(p.no, nos)) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 V：容器判定失效（**任何**小问号都是容器）⇒ A124/A125 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '  return (allNos || []).some((n) => n !== A && String(n).startsWith(`${A}(`));',
    to: '  return (allNos || []).some((n) => n !== A);',
    cmd: CMD
  },
  {
    label: '判据 V：官方题级总分行 `[Total: N]` 被当成小问分值（Σ 翻倍）⇒ A128 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: 'const BRACKET_MARK = /\\[\\s*(\\d{1,2})\\s*\\]/g;',
    to: 'const BRACKET_MARK = /\\[\\s*(?:Total\\s*:?\\s*)?(\\d{1,2})\\s*\\]/gi;',
    cmd: CMD
  },
  {
    label: '判据 V：卷级对账失效（Σ ≠ 封面总分也放行）⇒ A126 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '    if (sum !== declared) problems.push(`各小问分值之和 ${sum} ≠ 封面总分 ${declared}`);',
    to: '    if (false) problems.push(`各小问分值之和 ${sum} ≠ 封面总分 ${declared}`);',
    cmd: CMD
  },
  {
    label: '判据 V：「有问没读到分值」的检查失效 ⇒ A127 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '    if (empty.length) problems.push(`${empty.length} 个小问没读到 [N] 分值：${empty.slice(0, 5).join(\' \')}`);',
    to: '    if (false) problems.push(`${empty.length} 个小问没读到 [N] 分值：${empty.slice(0, 5).join(\' \')}`);',
    cmd: CMD
  },
  {
    label: '判据 V：候选 `bracket-inline-v2` 永远判负（对上了也不放行）⇒ A129 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'bracket-inline-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'bracket-inline-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 V：自评单元满分写成 0（官方小问分值没落进产物）⇒ A129 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '        detailParts: toPointsDetail(bv.parts),',
    to: '        detailParts: toPointsDetail(bv.parts).map((d) => ({ ...d, totalMark: 0 })),',
    cmd: CMD
  },
  {
    label: '候选计划：判据 V 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A130 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[7];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 U：选答说明正则失效（读不到 `Answer one question`）⇒ A131/A132 必须红',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: 'export const ONE_QUESTION_RE = /^\\s*Answer\\s+(?:one|any\\s+one)\\b/i;',
    to: 'export const ONE_QUESTION_RE = /^\\s*Answer\\s+(?:onee|any\\s+one)\\b/i;',
    cmd: CMD
  },
  {
    label: '判据 U：取**第一条**选答说明（封面页那条）而不是最后一条 ⇒ A131 必须红',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: '  const last = instr[instr.length - 1];',
    to: '  const last = instr[0];',
    cmd: CMD
  },
  {
    label: '判据 U：选答组内分值不等的检查失效 ⇒ A134 必须红（二选一的总分不唯一也放行）',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: '    if (!marks.every((m) => Number.isFinite(m) && m === marks[0])) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 U：选答题号越界检查失效 ⇒ A135 必须红',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: '    const missing = nums.filter((n) => !byNo.has(n));',
    to: '    const missing = [];',
    cmd: CMD
  },
  {
    label: '判据 U：选答组**不再合并成一个单元**（两题都计入 ⇒ Σ=115 ≠ 100）⇒ A132 必须红',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: '    if (units.some((u) => u.no === grp.no)) continue;',
    to: '    if (false) continue;',
    cmd: CMD
  },
  {
    label: '判据 U：卷级对账失效（Σ(必答 + 选答组之一) ≠ 封面也放行）⇒ A133 必须红',
    file: '.tools/lib/ms-qp-choice.mjs',
    from: '  if (sum !== declared) {\n    problems.push(`Σ(必答 + 选答组之一) ${sum} ≠ 封面总分 ${declared}`);',
    to: '  if (false) {\n    problems.push(`Σ(必答 + 选答组之一) ${sum} ≠ 封面总分 ${declared}`);',
    cmd: CMD
  },
  {
    label: '判据 U：候选 `qp-choice` 永远判正（对不上也放行）⇒ A141 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'qp-choice',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'qp-choice',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 U：没有 qp 版式也照样产出候选（不猜选答组失效）⇒ A138 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "    if (!qpLines || !qpLines.length) return { candidate: null, problems: ['qp 版式不可得'] };\n    const tr = extractOfficialTotalRows(lines);",
    to: "    if (false) return { candidate: null, problems: ['qp 版式不可得'] };\n    const tr = extractOfficialTotalRows(lines);",
    cmd: CMD
  },
  {
    label: '候选计划：判据 U 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A139 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[8];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  /* ── 判据 T（2026-12-20 新增）：官方 qp 交叉核对（按大题号归并的选答组二选一）── */
  {
    label: '判据 T：大题号提取失效（只认纯数字，`1(a)` 认不出大题）⇒ A142/A143 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: "  const m = String(no === null || no === undefined ? '' : no).match(/^\\s*(\\d{1,2})/);",
    to: "  const m = String(no === null || no === undefined ? '' : no).match(/^\\s*(\\d{1,2})$/);",
    cmd: CMD
  },
  {
    label: '判据 T：按大题号归并失效（每个小问各自成一个大题）⇒ A143 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '    map.set(q, (map.get(q) || 0) + v);',
    to: '    map.set(q, v);',
    cmd: CMD
  },
  {
    label: '判据 T：选答组内分值不等的检查失效 ⇒ A145 必须红（二选一的总分不唯一也放行）',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '    if (!marks.every((m) => Number.isFinite(m) && m === marks[0])) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 T：选答题号越界检查失效 ⇒ A146 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '    const missing = nums.filter((n) => !map.has(n));',
    to: '    const missing = [];',
    cmd: CMD
  },
  {
    label: '判据 T：选答组**不再合并成一个单元**（两题都计入 ⇒ Σ=115 ≠ 100）⇒ A143 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '    if (units.some((u) => u.no === grp.no)) continue;',
    to: '    if (false) continue;',
    cmd: CMD
  },
  {
    label: '判据 T：卷级对账失效（Σ(必答 + 选答组之一) ≠ 封面也放行）⇒ A144 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '  if (sum !== declared) {\n    problems.push(`Σ(必答 + 选答组之一) ${sum} ≠ 封面总分 ${declared}`);',
    to: '  if (false) {\n    problems.push(`Σ(必答 + 选答组之一) ${sum} ≠ 封面总分 ${declared}`);',
    cmd: CMD
  },
  {
    label: '判据 T：qp 没给出选答组也照样往下走（不许猜选答组失效）⇒ A147 必须红',
    file: '.tools/lib/ms-qp-choice-major.mjs',
    from: '  if (!groups.length) {\n    problems.push(',
    to: '  if (false) {\n    problems.push(',
    cmd: CMD
  },
  {
    label: '判据 T：候选 `qp-choice-major` 永远判正（对不上也放行）⇒ A151 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'qp-choice-major',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'qp-choice-major',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 T：没有 qp 版式也照样产出候选（不猜选答组失效）⇒ A149 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "    if (!qpLines || !qpLines.length) return { candidate: null, problems: ['qp 版式不可得'] };\n    const headerMode = step.headerMode === 'shared' ? 'shared' : 'legacy';",
    to: "    if (false) return { candidate: null, problems: ['qp 版式不可得'] };\n    const headerMode = step.headerMode === 'shared' ? 'shared' : 'legacy';",
    cmd: CMD
  },
  {
    label: '候选计划：判据 T 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A150 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[9];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 S：题号列 x 约束失效（答案续行的裸数字又被当成新题号）⇒ A152/A154 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const inColumn = (w) => !hasColumn || Number(w && w.x1) <= limit;',
    to: '  const inColumn = (w) => true;',
    cmd: CMD
  },
  {
    label: '判据 S：圆括号码放宽成任意位数（`(C10)` 也被当备选路线给分码）⇒ A153 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: 'export const PAREN_CODE = /^\\(([A-Z]{1,2})(\\d)\\)$/;',
    to: 'export const PAREN_CODE = /^\\(([A-Z]{1,2})(\\d+)\\)$/;',
    cmd: CMD
  },
  {
    label: '判据 S：圆括号给分码不再跳过（备选解法的给分码又被累加）⇒ A154/A155 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '      if (skipParenCodes && PAREN_CODE.test(t)) continue;',
    to: '      if (false) continue;',
    cmd: CMD
  },
  {
    label: '判据 S：`skipParenCodes` 开关没接进抽取（恒关）⇒ A154 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const skipParenCodes = !!(opts && opts.skipParenCodes);',
    to: '  const skipParenCodes = false;',
    cmd: CMD
  },
  {
    label: '判据 S：`questionInColumn` 开关没接进抽取（恒关）⇒ A154 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const questionInColumn = !!(opts && opts.questionInColumn);',
    to: '  const questionInColumn = false;',
    cmd: CMD
  },
  {
    label: '判据 S：候选 `old-style-v2` 永远判正（对不上也放行）⇒ A156 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v2Ok,",
    to: "        mode: 'old-style-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 S：候选 `old-style-v2` 永远判负（对上了也不放行）⇒ A155 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v2Ok,",
    to: "        mode: 'old-style-v2',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 S：候选不传「题号列约束」开关（只用圆括号规则）⇒ A155 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: 'extractOldStyleMarkPoints(lines, v2Layout, { questionInColumn: true, skipParenCodes: true })',
    to: 'extractOldStyleMarkPoints(lines, v2Layout, { questionInColumn: false, skipParenCodes: true })',
    cmd: CMD
  },
  {
    label: '判据 S：候选不再检查「每个小问都读到给分点」⇒ A157 必须红（空小问也放行）',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    const v2Ok = v2Chk.ok && v2NoPoints === 0;',
    to: '    const v2Ok = v2Chk.ok;',
    cmd: CMD
  },
  {
    label: '候选计划：判据 S 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A159 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[10];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 R：`(b` + `)` 不再拼回（PDF 词切开的括号片段丢掉小问号）⇒ A160/A163 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: "    if (/^\\([a-z]{1,3}$/i.test(t) && next === ')') {",
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 R：`1FT` 型给分码不再计分 ⇒ A161/A163 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '      else if (followThroughMarks && FOLLOW_BARE.test(t)) hits.push({ code: t, mark: Number(FOLLOW_BARE.exec(t)[1]), raw: t });',
    to: '      else if (false) hits.push({ code: t, mark: Number(FOLLOW_BARE.exec(t)[1]), raw: t });',
    cmd: CMD
  },
  {
    label: '判据 R：题号列右缘容差没接进抽取（恒 0）⇒ A162/A163 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const columnSlack = Number(opts && opts.questionColumnSlack) || 0;',
    to: '  const columnSlack = 0;',
    cmd: CMD
  },
  {
    label: '判据 R：候选不传「题号列容差」（slack=0）⇒ A163 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '  questionColumnSlack: 2,',
    to: '  questionColumnSlack: 0,',
    cmd: CMD
  },
  {
    label: '判据 R：候选不传「followThroughMarks」开关 ⇒ A163 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '  followThroughMarks: true,',
    to: '  followThroughMarks: false,',
    cmd: CMD
  },
  {
    label: '判据 R：候选不传「glueParenTokens」开关 ⇒ A163 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '  glueParenTokens: true',
    to: '  glueParenTokens: false',
    cmd: CMD
  },
  {
    label: '判据 R：候选 `old-style-v3` 永远判正（对不上也放行）⇒ A164 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v3Ok,",
    to: "        mode: 'old-style-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 R：候选 `old-style-v3` 永远判负（对上了也不放行）⇒ A163 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v3Ok,",
    to: "        mode: 'old-style-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 R：候选不再检查「每个小问都读到给分点」⇒ A166 必须红（空小问也放行）',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    const v3Ok = v3Chk.ok && v3NoPoints === 0;',
    to: '    const v3Ok = v3Chk.ok;',
    cmd: CMD
  },
  {
    label: '候选计划：判据 R 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A167/A159 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[11];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 Q：Band 区间取**下界**而不是上界（块满分算错）⇒ A168/A169 必须红',
    file: '.tools/lib/ms-band-old.mjs',
    from: '        rows.push({ upper: Number(rm[2]), idx: i });',
    to: '        rows.push({ upper: Number(rm[1]), idx: i });',
    cmd: CMD
  },
  {
    label: '判据 Q：版式 B 的「下一行行首区间」不再认（`Band` 单词行的区间漏掉）⇒ A168 必须红',
    file: '.tools/lib/ms-band-old.mjs',
    from: '      const lm = RANGE_LEAD.exec(txt);',
    to: '      const lm = null;',
    cmd: CMD
  },
  {
    label: '判据 Q：`Section X` 标题认不出（8693 的两段并成一块）⇒ A168 必须红',
    file: '.tools/lib/ms-band-old.mjs',
    from: '    if ((m = HEAD_SECTION.exec(txt)) && txt.length <= 80) {',
    to: '    if (false) {',
    cmd: CMD
  },
  {
    label: '判据 Q：标题重名不再加后缀（官方笔误 (a)/(a) 会撞标签）⇒ A171 必须红',
    file: '.tools/lib/ms-band-old.mjs',
    from: '      if (seen > 0) label = `${label}-${seen + 1}`;',
    to: '      if (false) label = `${label}-${seen + 1}`;',
    cmd: CMD
  },
  {
    label: '判据 Q：页左裸数字标题的 x 上限放宽到 500（Band 编号列被当成段落标题）⇒ A168 必须红',
    file: '.tools/lib/ms-band-old.mjs',
    from: 'const HEAD_BARE_X = 56;',
    to: 'const HEAD_BARE_X = 500;',
    cmd: CMD
  },
  {
    label: '判据 Q：没有 Band 行也照样产出候选（candidate null 守卫失效）⇒ A172 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    if (!bo.blocks.length) return { candidate: null, problems: bo.problems.slice(0, 10) };',
    to: '    if (false) return { candidate: null, problems: bo.problems.slice(0, 10) };',
    cmd: CMD
  },
  {
    label: '判据 Q：候选 `band-old` 永远判正（对不上也放行）⇒ A170 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'band-old',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'band-old',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 Q：候选 `band-old` 永远判负（对上了也不放行）⇒ A169 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'band-old',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'band-old',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '候选计划：判据 Q 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A174/A167 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[12];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 P：逗号不再拆开（`1,` 当成一个整体丢掉）⇒ A175/A176/A177 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: "  for (const piece of t.split(',')) {",
    to: "  for (const piece of [t]) {",
    cmd: CMD
  },
  {
    label: '判据 P：逗号开关不生效（v4 与 v3 行为相同）⇒ A176/A177 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '      else if (splitCommaMarks) {',
    to: '      else if (false) {',
    cmd: CMD
  },
  {
    label: '判据 P：候选 `old-style-v4` 永远判正（对不上也放行）⇒ A178 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v4',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v4Ok,",
    to: "        mode: 'old-style-v4',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 P：候选 `old-style-v4` 永远判负（对上了也不放行）⇒ A177 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v4',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v4Ok,",
    to: "        mode: 'old-style-v4',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 P：候选 `old-style-v4` 不再检查「每个小问都读到给分点」⇒ A187 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    const v4Ok = v4Chk.ok && v4NoPoints === 0;',
    to: '    const v4Ok = v4Chk.ok;',
    cmd: CMD
  },
  {
    label: '候选计划：判据 P 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A180/A174 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[13];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 O：行首裸数字后面是不是 `(` 不再检查（评分行又被当成新小问）⇒ A181/A182 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: "          allowed = next.startsWith('(');",
    to: "          allowed = true;",
    cmd: CMD
  },
  {
    label: '判据 O：开关默认打开（v2 逐字不变被破坏）⇒ A182 必须红',
    file: '.tools/lib/ms-bracket-inline-v2.mjs',
    from: '  const bareNumberNeedsParen = !!(opts && opts.bareNumberNeedsParen);',
    to: '  const bareNumberNeedsParen = true;',
    cmd: CMD
  },
  {
    label: '判据 O：候选 `bracket-inline-v3` 永远判正（对不上也放行）⇒ A184 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'bracket-inline-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'bracket-inline-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 O：候选 `bracket-inline-v3` 永远判负（对上了也不放行）⇒ A183 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'bracket-inline-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: chk.ok,",
    to: "        mode: 'bracket-inline-v3',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 O：候选 `bracket-inline-v3` 没有小问也照样产出（candidate null 守卫失效）⇒ A183 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    if (!bo.parts.length) return { candidate: null, problems: bo.problems.slice(0, 10) };',
    to: '    if (false) return { candidate: null, problems: bo.problems.slice(0, 10) };',
    cmd: CMD
  },
  {
    label: '候选计划：判据 O 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A186 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[14];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
  {
    label: '判据 M：分层过滤不生效（C 码照样累加）⇒ A189/A190/A191 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: "  const kept = list.filter((x) => !/^C/.test(String((x && x.code) || '')));",
    to: '  const kept = list;',
    cmd: CMD
  },
  {
    label: '判据 M：没有多分码的小问也被过滤（单分码小问被吃掉 C 码）⇒ A189/A190 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const hasMulti = list.some((x) => Number(x && x.mark) >= 2);',
    to: '  const hasMulti = true;',
    cmd: CMD
  },
  {
    label: '判据 M：全是 C 码时回退原样的守卫失效 ⇒ A189 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  return kept.length ? kept : list;',
    to: '  return kept;',
    cmd: CMD
  },
  {
    label: '判据 M：开关不生效（v5 与 v4 行为相同）⇒ A190/A191 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '  const tieredCodes = !!(opts && opts.tieredCodes);',
    to: '  const tieredCodes = false;',
    cmd: CMD
  },
  {
    label: '判据 M：分层后 Σ 不重算（仍用过滤前的 sum）⇒ A190/A191 必须红',
    file: '.tools/lib/ms-old-style.mjs',
    from: '    sum = parts.reduce((a, p) => a + p.points.reduce((b, x) => b + Number(x.mark || 0), 0), 0);',
    to: '    /* 变异：不重算 sum */',
    cmd: CMD
  },
  {
    label: '判据 M：候选 `old-style-v5` 永远判正（对不上也放行）⇒ A192 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v5',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v5Ok,",
    to: "        mode: 'old-style-v5',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: true,",
    cmd: CMD
  },
  {
    label: '判据 M：候选 `old-style-v5` 永远判负（对上了也不放行）⇒ A191 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: "        mode: 'old-style-v5',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: v5Ok,",
    to: "        mode: 'old-style-v5',\n        ...(step.variant ? { variant: step.variant } : {}),\n        ok: false,",
    cmd: CMD
  },
  {
    label: '判据 M：候选 `old-style-v5` 不再检查「每个小问都读到给分点」⇒ A194 必须红',
    file: '.tools/lib/ms-candidates.mjs',
    from: '    const v5Ok = v5Chk.ok && v5NoPoints === 0;',
    to: '    const v5Ok = v5Chk.ok;',
    cmd: CMD
  },
  {
    label: '候选计划：判据 M 那一代的**代际标记被降级**（混进 legacy 那一代）⇒ A195 必须红',
    file: '.tools/lib/ms-header-plan.mjs',
    from: '  stage = STAGES[15];',
    to: '  stage = STAGES[0];',
    cmd: CMD
  },
];
