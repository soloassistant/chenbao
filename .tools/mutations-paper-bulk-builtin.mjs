/**
 * mutations-paper-bulk-builtin.mjs —— `verify:paper-bulk-builtin` 的变异用例。
 *
 * 打靶对象：
 *   · `.tools/lib/paper-bulk-registry.mjs`（**判定逻辑**的共享纯函数：白名单 / key 推导 / 登记完整性）
 *   · `.tools/fetch-paper-builtin-caie-bulk.mjs`（抓取器的 fail-closed 契约）
 *   · `src/services/paperAssets.ts`（**客户端寻址层的合并逻辑**）
 *   · `src/data/paperSourcePairs.json`（许可口径）
 *
 * 改坏它 ⇒ 门禁必须红。
 *
 * ## 为什么必须打这些点
 *
 * 「全部内置」这批登记的危险不是数字不好看，而是**静默地不再可用**：
 *   · key 推导漂移 ⇒ 界面点「阅读」得到 404（客户端按 URL 反推 key，与登记对不上）；
 *   · 客户端寻址层漏了批量登记 ⇒ 全部内置的卷在站内一张也打不开；
 *   · 抓取器的 fail-closed 被去掉 ⇒ 空白名单时抓全网，来源事实被抹掉；
 *   · 许可口径被改 ⇒ 已授权的源站被当成「未授权」而不入索引。
 *
 * ⚠ 门禁的判别力不依赖「本机恰好抓过多少卷」：
 *   A 组用**构造输入**打共享纯函数，B 组用真实登记 ⇒ 两组都要能打红。
 */

const CMD = 'node .tools/verify-paper-bulk-builtin.mjs';

export default [
  {
    label: 'key 推导把卷号与角色位置写反 ⇒ B5/B6 必须红（客户端寻址不到）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '  return `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}`;',
    to: '  return `${m[1]}_${m[2]}${m[3]}_${m[5]}_${m[4]}`;',
    cmd: CMD
  },
  {
    label: '重复 key 检测被删 ⇒ A2 必须红（同一份卷被登记两次）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '    if (seen.has(key)) dupKeys.push(key);',
    to: '    seen.add(key);',
    cmd: CMD
  },
  {
    label: '登记字节数与盘上实测的核对被关掉 ⇒ A6 必须红（登记写了多少就是多少）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '      if (size >= 0 && Number(it.bytes) !== size) {',
    to: '      if (false && size >= 0 && Number(it.bytes) !== size) {',
    cmd: CMD
  },
  {
    label: '源站白名单核对被关掉 ⇒ A4 必须红（未授权的源站也能进登记）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '    if (!allowedHosts.has(host)) {',
    to: '    if (false && !allowedHosts.has(host)) {',
    cmd: CMD
  },
  {
    label: '站内路径约定被改 ⇒ B8 必须红（客户端按约定拼地址，路径对不上）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: "  return `papers/${String(item.key || '')}/${String(item.role || '')}.pdf`;",
    to: "  return `papers/${String(item.key || '')}.pdf`;",
    cmd: CMD
  },
  {
    label: '「被双源登记重复覆盖」的核对被删 ⇒ B15 必须红（同一份内容存了两份，只有一份读得到）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '  return (Array.isArray(items) ? items : []).filter((it) => !!by[it.url]);',
    to: '  return [];',
    cmd: CMD
  },
  {
    label: '抓取器的空白名单 fail-closed 被去掉 ⇒ C1 必须红（会抓全网）',
    file: '.tools/fetch-paper-builtin-caie-bulk.mjs',
    from: '  process.exit(3);',
    to: '  /* fail-closed 被变异掉 */',
    cmd: CMD
  },
  {
    label: '客户端寻址层漏掉批量登记 ⇒ B4 必须红（全部内置的卷站内一张也打不开）',
    file: 'src/services/paperAssets.ts',
    from: '    const item = BUILTIN_BY_KEY.get(key) || BULK_BY_KEY.get(key);',
    to: '    const item = BUILTIN_BY_KEY.get(key);',
    cmd: CMD
  },
  {
    label: '许可口径把已授权的 papacambridge 改回禁止 ⇒ B7 必须红（已内置的卷被判成未授权）',
    file: 'src/data/paperSourcePairs.json',
    from: '    "pastpapers.papacambridge.com": {\n      "allowed": true,',
    to: '    "pastpapers.papacambridge.com": {\n      "allowed": false,',
    cmd: CMD
  },
  {
    label: '许可口径把授权人（authorizedBy）抹掉 ⇒ C3 必须红（许可没有可核对的授权依据）',
    file: 'src/data/paperSourcePairs.json',
    from:
      '      "authorizedBy": "产品负责人",\n      "authorizedAt": "2026-12-16",\n      "reason": "2026-12-16 产品负责人授权：CAIE 外链',
    to:
      '      "authorizedBy": "",\n      "authorizedAt": "2026-12-16",\n      "reason": "2026-12-16 产品负责人授权：CAIE 外链',
    cmd: CMD
  },
  {
    label: '副本根多拼一层 papers/ ⇒ A1/A12 必须红（查的是 papers/papers/，副本全判不在盘上）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: "  return path.join(String(outRoot || ''), 'papers');",
    to: "  return path.join(String(outRoot || ''), 'papers', 'papers');",
    cmd: CMD
  },
  {
    label: '盘上绝对路径不再剥 papers/ 前缀 ⇒ A6 必须红（体积核对打在错的文件上 ⇒ 静默失效）',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: "  const rel = String((item && item.path) || '').replace(/^papers\\//, '');",
    to: "  const rel = String((item && item.path) || '');",
    cmd: CMD
  },
  {
    label: '盘上核对的产物根被换成副本根（2026-12-17 B11 红项的根因）⇒ A12 必须红',
    file: '.tools/lib/paper-bulk-registry.mjs',
    from: '  const result = validateBulkRegistry(items, { ...opts, outRoot });',
    to: '  const result = validateBulkRegistry(items, { ...opts, outRoot: copyRoot });',
    cmd: CMD
  }
];
