/**
 * mutations-paper-builtin-multi.mjs —— `verify:paper-builtin-multi` 的变异用例。
 *
 * 打靶对象：
 *   · `src/services/paperMultiAssets.ts`（**寻址判定**的共享纯函数：客户端真正用的那份）
 *   · `src/data/paperBuiltinMulti.json`（登记数据：唯一性 / 命名空间 / 页序）
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么打这几个点
 *
 * 内置链路最危险的不是「功能没有」，而是**静默地指向错的东西**：
 *   · 查找键用错（拿「字节来自哪」当键，而不是索引 URL）⇒ IB 那类「直链每次都变」的
 *     卷在站内寻址不到，用户看到「站内暂无副本」，而文件其实就在盘上；
 *   · 图片型（高考）被当成 PDF 返回 ⇒ 下载按钮给出一个打不开的路径；
 *   · 页清单顺序错乱 ⇒ 答案页排在题面页前面；
 *   · 没有副本却返回一个地址 ⇒ 把用户送出站。
 * 这些都不会报错，只会「安静地不给用」⇒ 必须有变异证明门禁抓得住。
 */

export default [
  {
    label: '查找键从「索引 URL」换成「按 sourceUrl 线性找」⇒ IB 这类直链每次都变的卷寻址不到 ⇒ H1/H13 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: '  const list = BY_INDEX_URL.get(indexUrl);',
    to: '  const list = ITEMS.filter((it) => it.sourceUrl === indexUrl);',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '查不到时不再返回 null（返回空对象）⇒ H9/H10 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: '  if (!list || !list.length) return null;',
    to: '  if (!list || !list.length) return {} as never;',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '图片型副本也给出「单一 PDF 地址」⇒ H8 必须红（下载按钮会给出打不开的路径）',
    file: 'src/services/paperMultiAssets.ts',
    from: "  if (!a || a.kind !== 'pdf' || !a.path) return '';",
    to: "  if (!a || !a.path) return '';",
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '页清单反转（答案页排到题面页前面）⇒ G1/H7 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: '    pages: pick.pages || [],',
    to: '    pages: (pick.pages || []).slice().reverse(),',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: 'H5 也给绝对地址（不同源 ⇒ 跨域读不到）⇒ H3 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: "  if (platform === 'h5') return `./${a.path}`;",
    to: "  if (platform === 'h5') return `${PAPER_ASSET_ORIGIN}/${a.path}`;",
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '没有副本也回落到源 URL（把用户送出站）⇒ H11/H12 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: "  const url = multiPaperAssetUrlFor(indexUrl, 'h5');\n  if (url) return { url, selfHosted: true };\n  return { url: '', selfHosted: false };",
    to: "  const url = multiPaperAssetUrlFor(indexUrl, 'h5');\n  if (url) return { url, selfHosted: true };\n  return { url: indexUrl, selfHosted: true };",
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '同一索引 URL 对应多条登记时优先取 ms（答案页）而不是 qp（题面页）⇒ H1/H2 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: "  const pick = list.find((it) => it.role === 'qp') || list[0];",
    to: "  const pick = list.find((it) => it.role === 'ms') || list[0];",
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '下载文件名不再含卷别（qp/ms 混淆，下下来分不清是哪份）⇒ H5 必须红',
    file: 'src/services/paperMultiAssets.ts',
    from: '  return `${boardName}-${subject}-${unit}-${ym.slice(0, 4)}-${ym.slice(4)}-${role}.pdf`;',
    to: '  return `${boardName}-${subject}-${unit}.pdf`;',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '`pending` 被当成 `ready`（没抓到也算交付）⇒ A7/A8/A9 必须红',
    file: 'src/data/paperBuiltinMulti.json',
    from: '"ready": 60,',
    to: '"ready": 61,',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '抓到了却仍标 `pending`（盘上有文件、登记说没有 ⇒ 用户看到「站内暂无副本」）⇒ F6 必须红',
    file: 'src/data/paperBuiltinMulti.json',
    from: '"sha256": "e2e59d3df411342f10630c9553e5685eecc9d92025db842357d097eecacb1108",\n      "status": "ready",',
    to: '"sha256": "e2e59d3df411342f10630c9553e5685eecc9d92025db842357d097eecacb1108",\n      "status": "pending",',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  },
  {
    label: '登记里删掉一条 indexUrl（客户端寻址不到）⇒ D1 必须红',
    file: 'src/data/paperBuiltinMulti.json',
    from: '"indexUrl": "https://edemat.alevelclouds.com/26_06_QP_D1.pdf"',
    to: '"indexUrl": ""',
    cmd: 'node .tools/verify-paper-builtin-multi.mjs --dist dist --skip-license'
  }
];
