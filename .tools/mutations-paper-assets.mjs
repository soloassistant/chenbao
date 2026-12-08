/**
 * mutations-paper-assets.mjs —— `verify:paper-assets` 的变异用例。
 *
 * 打靶对象：
 *   · `src/services/paperAssets.ts`（副本寻址的共享实现，纯函数）
 *   · `src/data/paperAssetMap.json`（源站直链 → 本站副本的映射表）
 *   · `src/data/paperSourcePairs.json`（自托管白名单策略）
 *   · `src/components/PaperLibrary/index.tsx`（列表下载的接线）
 *
 * 为什么这些都要变异：这条门禁守的是「站内真的能下载到文件」。
 * 如果它恒绿，下列错误就抓不到：
 *   · 客户端又直连源站（CAIE 源站 403 + 无 ACAO ⇒ 下载必失败）；
 *   · H5 端给出绝对地址（跨域 ⇒ 又是 CORS）；
 *   · 映射表少一条（客户端回落源站 ⇒ 下载又坏了）；
 *   · 映射表 path 漂移 / 哈希对不上（404 或拿到别的文件）；
 *   · 白名单把「明文禁止再托管」的 papacambridge 放进来（法律风险，不是技术风险）。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '实现：客户端不再优先用本站副本（总回源站直链）⇒ B2 必须红',
    file: 'src/services/paperAssets.ts',
    from: '  const asset = paperAssetUrl(sourceUrl);\n  if (asset) return { url: asset, selfHosted: true };',
    to: '  const asset = paperAssetUrl(sourceUrl);\n  if (false && asset) return { url: asset, selfHosted: true };',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：H5 端给出绝对地址（跨域 ⇒ 又被 CORS 拦）⇒ B2b 必须红',
    file: 'src/services/paperAssets.ts',
    from: "  if (platform === 'h5') return `./${rel}`;",
    to: "  if (platform === 'h5') return `${PAPER_ASSET_ORIGIN}/${rel}`;",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：下载文件名退化成固定名（用户拿到一堆 paper.pdf）⇒ B4 必须红',
    file: 'src/services/paperAssets.ts',
    from: "  return `CAIE-${component}${paper ? '-' + paper : ''}-${role}.pdf`;",
    to: "  return 'paper.pdf';",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '接线：列表下载改回直连源站（不再走 resolvePaperUrl）⇒ C8 必须红',
    file: 'src/components/PaperLibrary/index.tsx',
    from: '      const resolved = resolvePaperUrl(row.qp);\n      const r = await downloadPaperToDevice(resolved.url, paperAssetFileName(row.qp) || undefined);',
    to: '      const resolved = { url: row.qp, selfHosted: false };\n      const r = await downloadPaperToDevice(resolved.url, paperAssetFileName(row.qp) || undefined);',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把映射表里一条的 sha256 改错 ⇒ C5 必须红',
    file: 'src/data/paperAssetMap.json',
    from:
      '    "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s26_qp_11.pdf": {\n' +
      '      "key": "9709_s26_11_qp",\n' +
      '      "role": "qp",\n' +
      '      "path": "papers/9709_s26_11_qp/qp.pdf",\n' +
      '      "bytes": 119163,\n' +
      '      "sha256": "ec79869627835e4c73a540286e0cb142985fe2597f30a3e8fe876bca9c130d9f",',
    to:
      '    "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s26_qp_11.pdf": {\n' +
      '      "key": "9709_s26_11_qp",\n' +
      '      "role": "qp",\n' +
      '      "path": "papers/9709_s26_11_qp/qp.pdf",\n' +
      '      "bytes": 119163,\n' +
      '      "sha256": "0000000000000000000000000000000000000000000000000000000000000000",',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把映射表里一条的 path 改漂移 ⇒ C4 必须红',
    file: 'src/data/paperAssetMap.json',
    from:
      '    "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s26_qp_11.pdf": {\n' +
      '      "key": "9709_s26_11_qp",\n' +
      '      "role": "qp",\n' +
      '      "path": "papers/9709_s26_11_qp/qp.pdf",',
    to:
      '    "https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s26_qp_11.pdf": {\n' +
      '      "key": "9709_s26_11_qp",\n' +
      '      "role": "qp",\n' +
      '      "path": "papers/9709_s26_11_qp/paper.pdf",',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把映射表里一条直链的映射删掉（客户端回落源站 ⇒ 下载又坏了）⇒ C3 必须红',
    file: 'src/data/paperAssetMap.json',
    from: '    "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf": {',
    to: '    "https://dynamicpapers.com/wp-content/uploads/2026/11/9709%20Mathematics%20June%202026%20Question%20Paper%20%2011.pdf-removed": {',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把唯一允许自托管的 host 关掉（功能变空）⇒ C1 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '    "dynamicpapers.com": {\n      "allowed": true,',
    to: '    "dynamicpapers.com": {\n      "allowed": false,',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把「明文禁止再托管」的 papacambridge 放进白名单 ⇒ C2 必须红',
    file: 'src/data/paperSourcePairs.json',
    from: '    "pastpapers.papacambridge.com": {\n      "allowed": false,',
    to: '    "pastpapers.papacambridge.com": {\n      "allowed": true,',
    cmd: 'node .tools/verify-paper-assets.mjs'
  }
];
