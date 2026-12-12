/**
 * mutations-paper-dual-source.mjs —— `verify:paper-dual-source` 的变异用例。
 *
 * ## 打靶对象
 *
 * `src/data/paperDualSource.ts`（共享的**双源判定纯函数**）
 * 以及 `src/data/paperTextQuality.ts`（共享的**文本层乱码检测纯函数**）。
 * 门禁不复刻判定逻辑，而是 esbuild 打包后**直接调用**它 ⇒ 改坏它门禁必须红。
 *
 * ## 为什么必须配变异
 *
 * 这条门禁判的是「判定逻辑对不对」。如果判定逻辑里有一处恒真（比如
 * 「有分歧也不报分歧」），门禁会一直绿，而机制在真实数据上会把
 * **对不上的卷判成已核验** —— 这是最坏的一类假绿：它让错误看起来像成果。
 * 所以每条判定分支都要有一条变异证明它抓得住。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '没有独立来源时也放行（independent.length === 0 不再短路）⇒ B2 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '  if (independent.length === 0) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '同站来源也算「互相独立」⇒ B6 必须红（镜像同一份 PDF 会被当成双源）',
    file: 'src/data/paperDualSource.ts',
    from: "    return h && h !== String(primary.host || '').trim().toLowerCase();",
    to: '    return h;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '两源对不上也不判分歧（mismatches 不再短路）⇒ B4/B5/B7/B12 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '  if (mismatches.length > 0) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '主来源的「取不到」（题头为空 / 是乱码）不再判「未取得」⇒ B11/B20 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '  const primaryDefect = findHeadDefect(primary.questions);',
    to: '  const primaryDefect = null;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '第二来源题面为空时不判「未取得」⇒ B3 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '    if (!Array.isArray(sec.questions) || sec.questions.length === 0) {',
    to: '    if (false) {',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '不再剥离 LaTeX 记号 ⇒ B15/B10 必须红（转写版与 PDF 原文永远对不上 ⇒ 机制形同虚设）',
    file: 'src/data/paperDualSource.ts',
    from: '  const s = normalizeForCompare(stripLatex(input));',
    to: '  const s = normalizeForCompare(input);',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '词重合率恒为 1（什么都算对上）⇒ B5/B14 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '  return denom === 0 ? 0 : inter / denom;',
    to: '  return 1;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '词重合率的分母翻倍（阈值被悄悄抬高一半）⇒ B1/B13 必须红',
    file: 'src/data/paperDualSource.ts',
    from: '  const denom = Math.max(sa.size, sb.size);',
    to: '  const denom = Math.max(sa.size, sb.size) * 2;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '第二来源多出来的题号不再算分歧 ⇒ B12 必须红',
    file: 'src/data/paperDualSource.ts',
    from: "      mismatches.push({ no, a: '', b: q.head, score: 0, reason: 'missing-in-primary' });",
    to: '      void q;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '第二来源缺一道题时不再算分歧 ⇒ B4/B4b 必须红',
    file: 'src/data/paperDualSource.ts',
    from: "      mismatches.push({ no, a: q.head, b: '', score: 0, reason: 'missing-in-secondary' });",
    to: '      void q;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  /* ── 乱码检测（2026-12-09 新增）────────────────────────────────── */
  {
    label: '第二来源的「取不到」（空/乱码）不再判「未取得」⇒ B19/B21 必须红（乱码会被误判成分歧）',
    file: 'src/data/paperDualSource.ts',
    from: '    const secDefect = findHeadDefect(sec.questions);',
    to: '    const secDefect = null;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '乱码检测整体失效（永远判「不是乱码」）⇒ B16/B17/B19/B20 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: '  const garbled = signals.length > 0;',
    to: '  const garbled = false;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '高位乱码密度阈值被悄悄放宽（0.15 → 0.9）⇒ B17b 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: 'export const GARBLE_MIN_SUSPICIOUS_RATIO = 0.15;',
    to: 'export const GARBLE_MIN_SUSPICIOUS_RATIO = 0.9;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: '移位乱码阈值被悄悄放宽（0.2 → 0.9）⇒ B16b 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: 'export const GARBLE_MIN_CIPHER_STOPWORD_RATIO = 0.2;',
    to: 'export const GARBLE_MIN_CIPHER_STOPWORD_RATIO = 0.9;',
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  },
  {
    label: 'mojibake 二连判据失效（`â€œ…â€` 这类检不出）⇒ B17c/B17d 必须红',
    file: 'src/data/paperTextQuality.ts',
    from: "  if (hasMojibakeBigram(text)) signals.push('mojibake-bigram');",
    to: "  if (false) signals.push('mojibake-bigram');",
    cmd: 'node .tools/verify-paper-dual-source.mjs'
  }
];
