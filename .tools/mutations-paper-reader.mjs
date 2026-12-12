/**
 * 变异用例：verify-paper-reader.mjs（真题「应用内阅读 / 下载 / 离线缓存」门禁）
 *
 * 为什么要有它：本仓库反复吃过「断言恒真 / 判据写松」的假绿 ——
 * 一条断言如果从来没有**变红过**，它等于没写。
 *
 * 变异打在这三个**已提交**的文件上：
 *   · `src/services/paperCache.ts` —— 缓存/下载服务的失败原因与缓存状态判定；
 *   · `src/components/PaperReader/index.tsx` —— 阅读浮层的两端接线；
 *   · `src/components/PaperLibrary/index.tsx` —— 列表页的入口；
 *   · `src/store/language.ts` —— 文案键是否齐全。
 *
 * ⚠️ 每条变异都必须让门禁**红**（CAUGHT），而且必须是**断言红**而不是
 *    「代码编译不过」—— 后者是假 CAUGHT（harness 退出码非零，但不是判据抓到的）。
 *    所以下面的变异都保持代码**语法合法**，只是把判据改坏。
 */
export default [
  {
    label: '把跨域被挡的原因从 cors-blocked 改成 network ⇒ A2a 必须红（CAIE 源站就是这一类）',
    file: 'src/services/paperCache.ts',
    from: "    return { ok: false, reason: 'cors-blocked' };",
    to: "    return { ok: false, reason: 'network' };",
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '去掉 %PDF 文件头校验 ⇒ A4（把错误页当卷子缓存）必须红',
    file: 'src/services/paperCache.ts',
    from: "  if (!head.startsWith('%PDF')) return { ok: false, reason: 'not-pdf' };",
    to: "  if (false) return { ok: false, reason: 'not-pdf' };",
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '把体积上限放大到 1000 倍 ⇒ A5（超大文件不再被拦）必须红',
    file: 'src/services/paperCache.ts',
    from: '  if (buf.byteLength > PAPER_CACHE_MAX_BYTES) return { ok: false, reason: \'too-large\' };',
    to: '  if (buf.byteLength > PAPER_CACHE_MAX_BYTES * 1000) return { ok: false, reason: \'too-large\' };',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '缓存失败时也把索引写成「已缓存」⇒ A2c（假绿）必须红',
    file: 'src/services/paperCache.ts',
    from:
      'export async function cachePaper(url: string): Promise<PaperFetchResult> {\n' +
      "  if (!url) return { ok: false, reason: 'unsupported', cached: false };\n" +
      '\n' +
      '  if (isH5) {\n' +
      '    const got = await fetchBytesH5(url);\n' +
      "    if (!got.ok) return { ok: false, reason: got.reason, cached: false };",
    to:
      'export async function cachePaper(url: string): Promise<PaperFetchResult> {\n' +
      "  if (!url) return { ok: false, reason: 'unsupported', cached: false };\n" +
      '\n' +
      '  if (isH5) {\n' +
      '    const got = await fetchBytesH5(url);\n' +
      '    if (!got.ok) {\n' +
      '      const idx0 = readIndex();\n' +
      '      idx0[url] = { url, bytes: 1, savedAt: new Date().toISOString() };\n' +
      '      writeIndex(idx0);\n' +
      "      return { ok: false, reason: got.reason, cached: false };\n" +
      '    }',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: 'isPaperCached 恒返回 false ⇒ A6b（缓存成功后状态没变）必须红',
    file: 'src/services/paperCache.ts',
    from: '  return !!readIndex()[url];',
    to: '  return false;',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '不再把 PDF 挂进页面 ⇒ B4（H5 应用内正文）必须红',
    file: 'src/components/PaperReader/index.tsx',
    from: '  document.body.appendChild(iframe);',
    to: '  void iframe;',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '小程序端不用 openDocument ⇒ B4b（微信原生阅读器）必须红',
    file: 'src/components/PaperReader/index.tsx',
    from: "        await taro.openDocument({ filePath: r.tempFilePath, showMenu: true, fileType: 'pdf' });",
    to: '        await Promise.resolve();',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '列表页的「下载」按钮不再调下载服务 ⇒ B3b 必须红',
    file: 'src/components/PaperLibrary/index.tsx',
    from: '                    onClick={() => void onDownload(row)}',
    to: '                    onClick={() => {}}',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '删掉一个阅读浮层文案键 ⇒ C1（中英文案齐全）必须红',
    file: 'src/store/language.ts',
    from: "  'papers.reader.cachedTag': '已缓存',\n",
    to: '',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '把 CAIE 从「拒绝内嵌」清单里拿掉 ⇒ B2b（CAIE 会被挂成 403 错误页）必须红',
    file: 'src/data/paperEmbed.ts',
    from: "  'pastpapers.papacambridge.com' // CAIE：iframe 内 403，直接导航 200",
    to: "  'example.invalid' // 变异：把 CAIE 从拒绝内嵌清单里拿掉",
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: 'canEmbedInApp 恒返回 true ⇒ B2b 必须红',
    file: 'src/data/paperEmbed.ts',
    from: '  return !EMBED_BLOCKED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));',
    to: '  return true;',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '浮层不再问能力表（直接挂 iframe）⇒ B2g 必须红',
    file: 'src/components/PaperReader/index.tsx',
    // ⚠️ 2026-12-10 锚点同步：取消外链后这一段加了 `!selfHosted &&`（本站副本同源 ⇒ 一定能内嵌）
    from:
      '      if (!selfHosted && !canEmbedInApp(url)) {\n' +
      '        setEmbedBlocked(true);\n' +
      '        return;\n' +
      '      }\n',
    to: '',
    cmd: 'node .tools/verify-paper-reader.mjs'
  },
  {
    label: '阅读器：给「拒绝内嵌」加回站外出口（window.open）⇒ B2h 必须红（外链已取消）',
    file: 'src/components/PaperReader/index.tsx',
    from:
      '      if (!selfHosted && !canEmbedInApp(url)) {\n' +
      '        setEmbedBlocked(true);\n',
    to:
      '      if (!selfHosted && !canEmbedInApp(url)) {\n' +
      '        setEmbedBlocked(true);\n' +
      '        window.open(url, \'_blank\');\n',
    cmd: 'node .tools/verify-paper-reader.mjs'
  }
];
