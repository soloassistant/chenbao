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
    from: '  return `CAIE-${parts.code}-${parts.component}-${role}.pdf`;',
    to: "  return 'paper.pdf';",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '接线：列表下载改回直连源站（不再走 resolvePaperUrl）⇒ C8 必须红',
    file: 'src/components/PaperLibrary/index.tsx',
    from: '  const resolvedPaper = resolvePaperUrl(row.qp);',
    to: '  const resolvedPaper = { url: row.qp, selfHosted: false };',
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
    label: '数据：把白名单里的「授权人」抹掉 ⇒ C2 必须红（许可必须有可核对的授权依据）',
    file: 'src/data/paperSourcePairs.json',
    from: '      "authorizedBy": "产品负责人",\n      "authorizedAt": "2026-12-16",\n      "reason": "2026-12-16 产品负责人授权：CAIE 外链',
    to: '      "authorizedBy": "",\n      "authorizedAt": "2026-12-16",\n      "reason": "2026-12-16 产品负责人授权：CAIE 外链',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：没有站内副本时仍然回源站直链（外链又回来了）⇒ B3 必须红',
    file: 'src/services/paperAssets.ts',
    from: "  const asset = paperAssetUrl(sourceUrl);\n  if (asset) return { url: asset, selfHosted: true };\n  return { url: '', selfHosted: false };",
    to: "  const asset = paperAssetUrl(sourceUrl);\n  if (asset) return { url: asset, selfHosted: true };\n  return { url: sourceUrl || '', selfHosted: false };",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：key 解析被改坏（索引直链找不到站内副本）⇒ B3b 必须红',
    file: 'src/services/paperAssets.ts',
    from: "  const m = url.match(/(\\d{4})_([smw])(\\d{2})_(qp|ms)_(\\d{1,2})\\.pdf/i);\n  if (!m) return '';",
    to: "  const m = null;\n  if (!m) return '';",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把站内副本的来源改成第三方转存站 ⇒ C11 必须红',
    file: 'src/data/paperBuiltin.json',
    from: '  "sourceHost": "www.cambridgeinternational.org",\n  "items": [',
    to: '  "sourceHost": "dynamicpapers.com",\n  "items": [',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把一条站内副本的 sha256 改错（用户拿到别的文件）⇒ C17 必须红',
    file: 'src/data/paperBuiltin.json',
    from: '      "sha256": "6123bf7bc150c6fc7ab39e7f4d942001a6fb0e3e8059df9ab603fc528385728f",',
    to: '      "sha256": "0123bf7bc150c6fc7ab39e7f4d942001a6fb0e3e8059df9ab603fc528385728f",',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：key 解析只认一种形态（内置卷文件名退化成 CAIE-<code>-qp-qp.pdf）⇒ B7 必须红',
    file: 'src/services/paperAssets.ts',
    from: "  const b = /^(\\d{4})_([smw]\\d{2})_(qp|ms)_(\\d{1,2})$/.exec(key);\n  if (b) {\n    return { code: b[1], session: b[2], component: b[4], role: b[3] as 'qp' | 'ms' };\n  }",
    to: "  const b = null;\n  if (b) {\n    return { code: b[1], session: b[2], component: b[4], role: b[3] as 'qp' | 'ms' };\n  }",
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '实现：下载文件名把卷号取成 role（内置卷拿到 CAIE-9702-qp-qp.pdf）⇒ B7 必须红',
    file: 'src/services/paperAssets.ts',
    from: '  return `CAIE-${parts.code}-${parts.component}-${role}.pdf`;',
    to: '  return `CAIE-${parts.code}-${role}-${parts.component}.pdf`;',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把一条站内副本的 key 改掉（索引里点不到的死副本）⇒ C14 必须红',
    file: 'src/data/paperBuiltin.json',
    from: '      "key": "0500_s24_qp_11"',
    to: '      "key": "0500_s24_qp_99"',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  /* ── 官方原件自托管语料（2026-12-10 新增）────────────────────────── */
  {
    label: '数据：官方原件语料的登记来源改成第三方站 ⇒ C5b 必须红',
    file: 'src/data/paperBuiltin.json',
    from:
      '      "sha256": "7887f00a08230707e441629a9fde4c0b66837abfde59bcb612a719ee47ad83e3",\n' +
      '      "path": "papers/9702_s24_qp_11/qp.pdf",\n' +
      '      "sourceHost": "www.cambridgeinternational.org",',
    to:
      '      "sha256": "7887f00a08230707e441629a9fde4c0b66837abfde59bcb612a719ee47ad83e3",\n' +
      '      "path": "papers/9702_s24_qp_11/qp.pdf",\n' +
      '      "sourceHost": "pastpapers.papacambridge.com",',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    label: '数据：把一条 s24 配对的卷号改掉（落到没有官方原件的卷上 ⇒ 映射表查不到）⇒ C3 必须红',
    file: 'src/data/paperSourcePairs.json',
    from:
      '      "key": "0620_s24_11_qp",\n' +
      '      "component": "0620",\n' +
      '      "session": "s24",\n' +
      '      "paper": "11",\n' +
      '      "role": "qp",\n' +
      '      "subject": "\u5316\u5b66",\n' +
      '      "sources": [\n' +
      '        {\n' +
      '          "sourceId": "pastpapers.papacambridge.com",',
    to:
      '      "key": "0620_s24_11_qp",\n' +
      '      "component": "0620",\n' +
      '      "session": "s24",\n' +
      '      "paper": "12",\n' +
      '      "role": "qp",\n' +
      '      "subject": "\u5316\u5b66",\n' +
      '      "sources": [\n' +
      '        {\n' +
      '          "sourceId": "pastpapers.papacambridge.com",',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  /* ── 落盘判定的判别力（2026-12-10 新增）──────────────────────────────
   * 打的是**共享纯函数** `.tools/lib/paper-assets-on-disk.mjs`（判定逻辑只有一份，
   * 门禁的 C16–C18 与构造输入断言 C19–C19d 共用它）。
   * ⚠️ 为什么这条不依赖「本机有没有语料」：C19 用构造输入（正确/缺/哈希不符/非 PDF）
   *    ⇒ 本机清掉语料后这条变异照样被打红 ⇒ 不会出现「清干净语料 ⇒ 变异失效 ⇒ 假绿」。 */
  {
    label: '实现：落盘判定不再比对哈希（错误页/被换掉的字节都算通过）⇒ C19 必须红',
    file: '.tools/lib/paper-assets-on-disk.mjs',
    from:
      '    if (got !== it.sha256) {\n' +
      '      hashBad.push(`${it.path}：磁盘哈希与登记不符`);',
    to:
      '    if (false) {\n' +
      '      hashBad.push(`${it.path}：磁盘哈希与登记不符`);',
    cmd: 'node .tools/verify-paper-assets.mjs'
  },
  {
    /* ⚠️ 前两版分别打在两条「报缺文件」的路径上，都 **NOT-CAUGHT**：
     *   ① 只改 `if (!fs.existsSync(abs))` 快路径 ⇒ 文件读不到时落到 `catch` 分支，
     *      catch 照样 `missing.push` ⇒ 行为没变；
     *   ② 只改 `catch` 分支 ⇒ 快路径先命中（existsSync 为假）⇒ catch 根本走不到。
     *   ⇒ 「缺文件」有**两条**报告路径，必须**一起**打掉才算真的改了行为。
     *   判据本身不用收紧：它已经能区分「缺文件」（C19b 构造输入已验）。 */
    label: '实现：落盘判定不再报「缺文件」（两条报告路径都打掉 ⇒ 产物少文件也算通过）⇒ C19b 必须红',
    file: '.tools/lib/paper-assets-on-disk.mjs',
    from:
      '    if (!fs.existsSync(abs)) {\n' +
      '      missing.push(it.path);\n' +
      '      continue;\n' +
      '    }\n' +
      '    let got = \'\';\n' +
      '    try {\n' +
      '      got = hashFile(abs);\n' +
      '    } catch {\n' +
      '      missing.push(it.path);\n' +
      '      continue;\n' +
      '    }',
    to:
      '    let got = \'\';\n' +
      '    try {\n' +
      '      got = hashFile(abs);\n' +
      '    } catch {\n' +
      '      continue;\n' +
      '    }',
    cmd: 'node .tools/verify-paper-assets.mjs'
  }
];
