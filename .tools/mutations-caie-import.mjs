/**
 * mutations-caie-import.mjs —— `verify:caie-import` 的变异用例。
 *
 * 打靶对象：
 *   · `.tools/lib/caie-mc-extract.mjs`（CAIE 客观题文本层抽取，纯函数）
 *   · `src/data/paperStructures.json`（已入库的双源卷数据）
 *
 * 为什么这些都要变异：这条门禁守的是「站内真题正文入库链路没有把坏数据放进来」。
 * 如果它恒绿，下列错误就抓不到：
 *   · 题干里以大写字母开头的单词（`A ball is thrown …`）被当成选项标记 ⇒ 切出错的选项；
 *   · 卷首常量表（`1 u = 1.66 × 10–27 kg`）被当成题号 ⇒ 整卷题号错位；
 *   · 题号不按顺序递推 ⇒ 跳号/串号；
 *   · 选项不足 4 个也放行 ⇒ 用户看到一道缺选项的题；
 *   · 水印混进题干；
 *   · 提到图却不告诉用户图在原卷第几页；
 *   · 已入库的卷：答案不在选项里 / 状态被改 / 标题不写明入库题数 / qpUrl 不在索引里。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '抽取：不再清洗水印/页眉页脚 ⇒ B1 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "  if (NOISE_PATTERNS.some((re) => re.test(line))) return '';",
    to: "  if (false && NOISE_PATTERNS.some((re) => re.test(line))) return '';",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：不再排除卷首常量表（`1 u = 1.66 × 10–27 kg`）⇒ B5 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "  if (/^\\d{1,2}\\s+[^\\s=]{1,14}\\s*=/.test(line)) return null;",
    to: "  if (false && /^\\d{1,2}\\s+[^\\s=]{1,14}\\s*=/.test(line)) return null;",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：题号不再按顺序递推（跳号也认）⇒ B7/B14 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from:
      'export function matchLeadingQuestionNo(line, expected) {\n' +
      '  const m = /^(\\d{1,2})\\s+(.*)$/.exec(line);\n' +
      '  if (!m) return null;\n' +
      '  const no = Number(m[1]);\n' +
      '  if (no !== expected) return null;',
    to:
      'export function matchLeadingQuestionNo(line, expected) {\n' +
      '  const m = /^(\\d{1,2})\\s+(.*)$/.exec(line);\n' +
      '  if (!m) return null;\n' +
      '  const no = Number(m[1]);\n' +
      '  if (false) return null;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：选项只取第一个 A 候选（题干里的大写字母会吃掉选项）⇒ B9 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from:
      "  const first = letterRe('A');\n" +
      '  let m;\n' +
      '  while ((m = first.exec(text)) !== null) {',
    to:
      "  const first = letterRe('A');\n" +
      '  let m;\n' +
      '  if ((m = first.exec(text)) !== null) {',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：选项凑不齐 4 个也放行 ⇒ B10 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from:
      '      const hit = re.exec(text);\n' +
      '      if (!hit) {\n' +
      '        ok = false;\n' +
      '        break;\n' +
      '      }\n' +
      '      const at = hit.index + hit[1].length;\n' +
      '      options.push(text.slice(cursor + 2, at).trim());\n' +
      '      cursor = at;\n' +
      '    }\n' +
      '    if (ok) {\n' +
      '      const last = text.slice(cursor + 2).trim();\n' +
      '      if (!last) continue;',
    to:
      '      const hit = re.exec(text);\n' +
      '      if (!hit) {\n' +
      '        break;\n' +
      '      }\n' +
      '      const at = hit.index + hit[1].length;\n' +
      '      options.push(text.slice(cursor + 2, at).trim());\n' +
      '      cursor = at;\n' +
      '    }\n' +
      '    if (ok) {\n' +
      '      const last = text.slice(cursor + 2).trim();\n' +
      '      if (!last) { return { stem: text.slice(0, aAt).trim(), options }; }',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：含图判定恒为 false ⇒ B11 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '  return /\\b(diagram|graph|figure|photograph|shown|sketch|table)\\b/i.test(stem);',
    to: '  return false;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：把某题的答案改成不在选项里的值 ⇒ C5 必须红',
    file: 'src/data/paperStructures.json',
    // ⚠️ 锚点必须按目标文件的**实际换行风格**构造（store 是 CRLF ⇒ 字面量用 \r\n）
    from: '          "answer": [\r\n            "current"\r\n          ],',
    to: '          "answer": [\r\n            "1.0 A"\r\n          ],',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：把已入库 CAIE 卷的核验状态改成 single-source ⇒ C2 必须红',
    file: 'src/data/paperStructures.json',
    from: '"status": "dual-verified",',
    to: '"status": "single-source",',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：标题不写明「入库 N/M 题」（让人以为卷是完整的）⇒ C7 必须红',
    file: 'src/data/paperStructures.json',
    from: '"title": "CAIE 物理 9702/11 · 2026-06 · 客观题（文本层入库 36/40 题）"',
    to: '"title": "CAIE 物理 9702/11 · 2026-06 · 客观题"',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：qpUrl 改成不在 papers.json 索引里的 URL（站内查不到）⇒ C6 必须红',
    file: 'src/data/paperStructures.json',
    from: '"qpUrl": "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9702_s26_qp_11.pdf",',
    to: '"qpUrl": "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9702_s26_qp_12.pdf",',
    cmd: 'node .tools/verify-caie-import.mjs'
  }
];
