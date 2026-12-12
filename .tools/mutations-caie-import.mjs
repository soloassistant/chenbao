/**
 * mutations-caie-import.mjs —— `verify:caie-import` 的变异用例。
 *
 * 打靶对象：
 *   · `.tools/lib/caie-mc-extract.mjs`（CAIE 客观题抽取，纯函数）
 *   · `src/data/paperTextQuality.ts`（共享的**文本层乱码检测纯函数**）
 *   · `src/data/paperStructures.json`（已入库的双源卷数据）
 *
 * 为什么这些都要变异：这条门禁守的是「站内真题正文入库链路没有把坏数据放进来」。
 * 如果它恒绿，下列错误就抓不到：
 *   · 题干里以大写字母开头的说明句（`A , B , C and D all have …`）被当成选项行；
 *   · 选项字母顺序不对（A/B/C/D 乱了）也被当成选项块；
 *   · 题干里的编号列表（`2 NaOH(aq) reacts with …`）被当成新题 ⇒ 题号整体错位；
 *   · 卷首常量表（`1 u = 1.66 × 10–27 kg`）被当成题号；
 *   · 选项文字跨行时不并进上一个选项 ⇒ 选项被截断；
 *   · 图题（选项在图上）硬凑出选项 ⇒ 用户看到的是错的选项；
 *   · 图题把下一题的选项吞进来；
 *   · 表格单元合并碎片（`good when solidreacts64`）被当成可读选项；
 *   · 题干提到图却不告诉用户图在原卷第几页；
 *   · 题干/选项是**文本层乱码**（源站字体编码问题）却被当成可读内容入库；
 *   · 已入库的卷：答案不在选项里 / 答案与评分标准脱节 / 状态被改 /
 *     标题不写明入库题数 / 标题题数与实际不符 / qpUrl 不在索引里。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '抽取：不再清洗水印/页脚 ⇒ B1 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "  if (NOISE_PATTERNS.some((re) => re.test(line))) return '';",
    to: "  if (false && NOISE_PATTERNS.some((re) => re.test(line))) return '';",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：选项文字允许以标点开头（题干里的说明句会被当成选项）⇒ B6 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '  if (!firstText || /^[,.;:)\\]]/.test(firstText)) return null;',
    to: '  if (!firstText) return null;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：不校验选项字母顺序 ⇒ B7 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '          if (expect >= 4 || o.letter !== letters[expect]) {',
    to: '          if (expect >= 4) {',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：题号不再要求递增（题干里的编号列表会被当成新题）⇒ B15 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '    if (!q || q.no <= lastNo) continue;',
    to: '    if (!q) continue;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：不再挡卷首常量表（`1 u = 1.66 × 10–27 kg`）⇒ B8 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '  const real = words.filter((w) => /[A-Za-z]{2,}/.test(w));',
    to: '  const real = words;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：选项文字跨行时不并进上一个选项 ⇒ B14 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '        cur.text += ` ${items[j].text}`;',
    to: '        cur.text += "";',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：不再识别表格单元合并碎片 ⇒ B11 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from:
      '    if (/[a-z]\\d{2,}/.test(t)) return true;\n' +
      '    if (/\\d{2,}[a-z]/.test(t)) return true;',
    to:
      '    if (false) return true;\n' +
      '    if (false) return true;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：选项块不再受「下一题起点」约束（图题会吞掉下一题的选项）⇒ B17/B18 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '    const scoped = findOptionBlocks(items, start.idx + 1, nextStart);',
    to: '    const scoped = findOptionBlocks(items, start.idx + 1);',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：一行里只切第一个选项（`A ± 1.0% B ± 1.5% …` 切不出来）⇒ B5/B16 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "  for (const next of ['B', 'C', 'D']) {",
    to: '  for (const next of []) {',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：含图判定恒为 false ⇒ B9 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '  return /\\b(diagrams?|graphs?|figures?|photographs?|micrographs?|photomicrographs?|shows?|shown|showing|sketches|tables?)\\b/i.test(',
    to: '  return false && /\\b(diagrams?|graphs?|figures?|photographs?|micrographs?|photomicrographs?|shows?|shown|showing|sketches|tables?)\\b/i.test(',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：含图判定不认复数（`The diagrams show …` 认不出）⇒ B20 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    // ⚠️ 必须把**整组**复数写法都去掉（只改 `diagrams?` 不够：同一句里的 `shows`
    //    也能命中 ⇒ 变异抓不住 ⇒ 实测 NOT-CAUGHT）。
    from: 'diagrams?|graphs?|figures?|photographs?|micrographs?|photomicrographs?|shows?|shown|showing|sketches|tables?',
    to: 'diagram|graph|figure|photograph|micrograph|photomicrograph|show|shown|showing|sketch|table',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：把答案改成另一个选项（仍在选项里，但与评分标准脱节）⇒ C12 必须红',
    file: 'src/data/paperStructures.json',
    // ⚠️ 锚点必须按目标文件的**实际换行风格**构造（store 是 CRLF ⇒ 字面量用 \r\n）
    from: '          "answer": [\r\n            "ciliated cells"\r\n          ],',
    to: '          "answer": [\r\n            "neurones"\r\n          ],',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：把答案改成不在选项里的值 ⇒ C5 必须红',
    file: 'src/data/paperStructures.json',
    // ⚠️ 答案文本必然与某个选项文本相同（答案就是选项之一）⇒ 只锚答案行会命中 2 次
    //    （选项数组里也有它）⇒ 必须再带上 `"command"` / `"pageIndex"` 才唯一。
    from:
      '          "answer": [\r\n' +
      '            "The reaction C(s) + CO (g) \u2192 2CO(g) absorbs heat from its surroundings. 2"\r\n' +
      '          ],\r\n' +
      '          "command": "",\r\n' +
      '          "pageIndex": 3\r\n' +
      '        },',
    to:
      '          "answer": [\r\n' +
      '            "absorbs heat from its surroundings"\r\n' +
      '          ],\r\n' +
      '          "command": "",\r\n' +
      '          "pageIndex": 3\r\n' +
      '        },',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：标题不写明「入库 N/M 题」（让人以为卷是完整的）⇒ C7 必须红',
    file: 'src/data/paperStructures.json',
    from: '"title": "CAIE \u751f\u7269 0610/11 \u00b7 2026-06 \u00b7 \u5ba2\u89c2\u9898\uff08\u6587\u672c\u5c42\u5165\u5e93 35/40 \u9898\uff09"',
    to: '"title": "CAIE \u751f\u7269 0610/11 \u00b7 2026-06 \u00b7 \u5ba2\u89c2\u9898"',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：标题里的入库题数与卷内实际题数不符 ⇒ C9 必须红',
    file: 'src/data/paperStructures.json',
    from: '"title": "CAIE \u5316\u5b66 9701/11 \u00b7 2026-06 \u00b7 \u5ba2\u89c2\u9898\uff08\u6587\u672c\u5c42\u5165\u5e93 32/40 \u9898\uff09"',
    to: '"title": "CAIE \u5316\u5b66 9701/11 \u00b7 2026-06 \u00b7 \u5ba2\u89c2\u9898\uff08\u6587\u672c\u5c42\u5165\u5e93 33/40 \u9898\uff09"',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：把某卷的核验状态改成 single-source ⇒ C2 必须红',
    file: 'src/data/paperStructures.json',
    from:
      '        "status": "dual-verified",\r\n' +
      '        "checkedAt": "2026-12-10",\r\n' +
      '        "headLength": 160,\r\n' +
      '        "note": "\u9898\u9762\u62bd\u81ea**\u8003\u8bd5\u5c40\u5b98\u65b9\u539f\u4ef6**\uff08www.cambridgeinternational.org\uff0c\u81ea\u6258\u7ba1\u526f\u672c sha256 \u4e0e paperBuiltin \u767b\u8bb0\u4e00\u81f4\uff09\uff1b\u4e0e dynamicpapers \u8f6c\u8f7d\u7248\uff08\u5b57\u8282\u4e0d\u540c \u21d2 \u72ec\u7acb\u6e90\uff09\u9010\u9898\u6bd4\u5bf9\u9898\u9762 31/31 \u9898\u4e00\u81f4\uff1b',
    to:
      '        "status": "single-source",\r\n' +
      '        "checkedAt": "2026-12-10",\r\n' +
      '        "headLength": 160,\r\n' +
      '        "note": "\u9898\u9762\u62bd\u81ea**\u8003\u8bd5\u5c40\u5b98\u65b9\u539f\u4ef6**\uff08www.cambridgeinternational.org\uff0c\u81ea\u6258\u7ba1\u526f\u672c sha256 \u4e0e paperBuiltin \u767b\u8bb0\u4e00\u81f4\uff09\uff1b\u4e0e dynamicpapers \u8f6c\u8f7d\u7248\uff08\u5b57\u8282\u4e0d\u540c \u21d2 \u72ec\u7acb\u6e90\uff09\u9010\u9898\u6bd4\u5bf9\u9898\u9762 31/31 \u9898\u4e00\u81f4\uff1b',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：qpUrl 改成不在 papers.json 索引里的 URL（站内查不到）⇒ C6 必须红',
    file: 'src/data/paperStructures.json',
    from: '"qpUrl": "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/0610_s26_qp_11.pdf",',
    to: '"qpUrl": "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/0610_s26_qp_12.pdf",',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  /* ── 乱码检测（2026-12-09 新增）────────────────────────────────── */
  {
    label: '抽取：乱码题干不再判为不可用 ⇒ B24 必须红（乱码会被入库发给用户）',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "    if (stemGarbled) reason = 'stem-garbled';",
    to: "    if (false) reason = 'stem-garbled';",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：乱码选项不再判为不可用 ⇒ B25 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: "    else if (optionsGarbled) reason = 'options-garbled';",
    to: "    else if (false) reason = 'options-garbled';",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '乱码检测：移位判据阈值被悄悄放宽（0.2 → 0.9）⇒ B21 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: 'export const GARBLE_MIN_CIPHER_STOPWORD_RATIO = 0.2;',
    to: 'export const GARBLE_MIN_CIPHER_STOPWORD_RATIO = 0.9;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '乱码检测：控制字符不再算乱码信号 ⇒ B22b 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: "  if (controls > 0) signals.push('control-char');",
    to: "  if (false) signals.push('control-char');",
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  /* ── 表格碎片第二种版式 + 测量值豁免（2026-12-10 新增）──────────── */
  {
    label: '抽取：表格碎片第二种版式（数值列在最左）不再判为不可用 ⇒ B11b/B11d 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: '    if (/^\\d{2,}\\s+[a-z]{3,}\\s+[a-z]{2,}/.test(t) && !/^\\d[\\d.,]*\\s+\\w+\\s+per\\s+\\w+/i.test(t)) return true;',
    to: '    if (false) return true;',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '抽取：测量值豁免被去掉（`123 counts per second` 会被误判成碎片）⇒ B11c 必须红',
    file: '.tools/lib/caie-mc-extract.mjs',
    from: ' && !/^\\d[\\d.,]*\\s+\\w+\\s+per\\s+\\w+/i.test(t)',
    to: '',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  /* ── 双源证据与自托管来源（2026-12-10 新增）──────────────────────── */
  {
    label: '数据：第二来源的 sha256 没了 ⇒ C14 必须红（双源没有实测证据）',
    file: 'src/data/paperStructures.json',
    from: '            "sha256": "249b69c5c02c6b2e04bf3aece42f48e6debfbf8d42218324ccf4efecd85bf669",',
    to: '            "sha256": "0",',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：第二来源的 sha256 改成与主来源相同（同源转载却标 dual-verified）⇒ C15 必须红',
    file: 'src/data/paperStructures.json',
    from: '            "sha256": "249b69c5c02c6b2e04bf3aece42f48e6debfbf8d42218324ccf4efecd85bf669",',
    to: '            "sha256": "7887f00a08230707e441629a9fde4c0b66837abfde59bcb612a719ee47ad83e3",',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：主来源 host 改成 papacambridge（官方原件已自托管却不是主来源）⇒ C16 必须红',
    file: 'src/data/paperStructures.json',
    from:
      '            "host": "www.cambridgeinternational.org",\r\n' +
      '            "url": "https://www.cambridgeinternational.org/Images/567870-june-2024-question-paper-11.pdf",',
    to:
      '            "host": "pastpapers.papacambridge.com",\r\n' +
      '            "url": "https://www.cambridgeinternational.org/Images/567870-june-2024-question-paper-11.pdf",',
    cmd: 'node .tools/verify-caie-import.mjs'
  },
  {
    label: '数据：自托管副本登记的 sha256 被改（题面来源追不到原件）⇒ C17 必须红',
    file: 'src/data/paperBuiltin.json',
    from: '      "sha256": "7887f00a08230707e441629a9fde4c0b66837abfde59bcb612a719ee47ad83e3",',
    to: '      "sha256": "0000000000000000000000000000000000000000000000000000000000000000",',
    cmd: 'node .tools/verify-caie-import.mjs'
  }
];
