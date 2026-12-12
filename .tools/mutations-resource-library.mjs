/**
 * mutations-resource-library.mjs —— `verify:resource-library` 的变异用例。
 *
 * 打靶对象：
 *   · `src/services/resourceLibrary.ts`（图书库登记与寻址的共享实现，纯函数）
 *   · `src/data/resourceLibrary.json`（图书库登记：白名单 / 角色 / 体积上限 / sha256 / 计划对齐）
 *
 * 为什么这些都要变异：这条门禁守的是「站内真的能打开教材资料，而且只打开该开的」。
 * 如果它恒绿，下列错误就抓不到：
 *   · 客户端又直连源站（官方站不给 ACAO ⇒ 应用内下载不了）；
 *   · H5 端给出绝对地址（跨域 ⇒ 又是 CORS）；
 *   · 白名单放开第三方转存站（授权口径错，不是技术错）；
 *   · 角色闭集放开（试卷/评分标准混进「图书库」⇒ 两个入口两套口径）；
 *   · 体积上限失效（站点被撑爆）；
 *   · 登记里少一条 / 多一条 / 哈希写错（用户点开拿到别的文件或 404）。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '实现：客户端不再优先用本站副本（总回源站直链）⇒ B2 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: '  const asset = resourceAssetUrl(sourceUrl);\n  if (asset) return { url: asset, selfHosted: true };',
    to: '  const asset = resourceAssetUrl(sourceUrl);\n  if (false && asset) return { url: asset, selfHosted: true };',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '实现：H5 端给出绝对地址（跨域 ⇒ 又被 CORS 拦）⇒ B2b 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: "  if (platform === 'h5') return `./${rel}`;",
    to: "  if (platform === 'h5') return `${RESOURCE_ASSET_ORIGIN}/${rel}`;",
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '实现：单份体积上限判定失效（多大的文件都放行）⇒ B5c 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: '  return Number(bytes) > 0 && Number(bytes) <= cap;',
    to: '  return Number(bytes) > 0;',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '实现：总体积上限判定失效（站点被撑爆也不红）⇒ B5g 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: '  const total = totalBytes === undefined ? libraryTotalBytes() : Number(totalBytes);\n  return total <= cap;',
    to: '  const total = totalBytes === undefined ? libraryTotalBytes() : Number(totalBytes);\n  return true;',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '实现：白名单放开任意 host（第三方转存站也能进）⇒ B6b 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: '  return host === RESOURCE_POLICY.host;',
    to: '  return !!host;',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '实现：角色闭集放开（试卷/评分标准混进图书库）⇒ B7c 必须红',
    file: 'src/services/resourceLibrary.ts',
    from: '  return (RESOURCE_POLICY.includedRoles || []).includes(role);',
    to: '  return !!role;',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '数据：把一条资料的来源改成第三方转存站 ⇒ C4 必须红',
    file: 'src/data/resourceLibrary.json',
    from:
      '      "sha256": "040ee15b53a509bfb7351d98614bf36c18637651401543604b6f14544c6c03ce",\n' +
      '      "path": "library/examiner-report/521356-june-2024-examiner-report.pdf",\n' +
      '      "sourceHost": "www.cambridgeinternational.org"',
    to:
      '      "sha256": "040ee15b53a509bfb7351d98614bf36c18637651401543604b6f14544c6c03ce",\n' +
      '      "path": "library/examiner-report/521356-june-2024-examiner-report.pdf",\n' +
      '      "sourceHost": "dynamicpapers.com"',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '数据：把一条资料的角色改成试卷本体（闭集外）⇒ C5 必须红',
    file: 'src/data/resourceLibrary.json',
    from:
      '      "role": "examiner-report",\n' +
      '      "title": "521356 june 2024 examiner report.pdf",',
    to:
      '      "role": "question-paper",\n' +
      '      "title": "521356 june 2024 examiner report.pdf",',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '数据：把一条资料的 sha256 改错（用户拿到别的文件）⇒ C10 必须红',
    file: 'src/data/resourceLibrary.json',
    from: '"sha256": "040ee15b53a509bfb7351d98614bf36c18637651401543604b6f14544c6c03ce",',
    to: '"sha256": "0000000000000000000000000000000000000000000000000000000000000000",',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '数据：把总体积上限调到 1 MB（实际 61 MB ⇒ 超限）⇒ C6b 必须红',
    file: 'src/data/resourceLibrary.json',
    from: '    "maxTotalBytes": 83886080',
    to: '    "maxTotalBytes": 1048576',
    cmd: 'node .tools/verify-resource-library.mjs'
  },
  {
    label: '数据：把一条资料的直链改掉（登记与计划对不上 ⇒ 少一条）⇒ C2 必须红',
    file: 'src/data/resourceLibrary.json',
    from: '"url": "https://www.cambridgeinternational.org/Images/521356-june-2024-examiner-report.pdf",',
    to: '"url": "https://www.cambridgeinternational.org/Images/521356-june-2024-examiner-report-x.pdf",',
    cmd: 'node .tools/verify-resource-library.mjs'
  }
];
