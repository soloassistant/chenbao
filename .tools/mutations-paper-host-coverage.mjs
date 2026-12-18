/**
 * mutations-paper-host-coverage.mjs —— 两个**新共享纯函数**的变异用例。
 *
 * 打靶对象（AGENTS.md 规则 18：判定逻辑只有一份，门禁直接调用它）：
 *   · `.tools/lib/paper-host-coverage.mjs`   —— 「哪些 host 仍有缺口」的判定
 *   · `.tools/lib/paper-hosted-roots.mjs`    —— 「副本在不在盘上」的判定
 *
 * 这两个文件是 2026-12-17 新抽出来的（原先判据散在台账生成器与门禁里，各写一份）。
 * 抽出之后**必须配变异**：否则「共享纯函数」只是换了个地方，两份判据照样能悄悄漂移。
 *
 * ## 为什么这几条能抓住
 *
 * 判据在门禁里的落点是**构造输入断言**（A15–A20），与本机有没有语料无关：
 *   · A15 覆盖统计按**唯一 URL** 计数；
 *   · A16 只有 remain>0 的 host 才需要规则；
 *   · A17 缺规则的 host 能被找出来、给了规则就不算缺；
 *   · A18 已全内置 / 已不存在的 host 上的规则是过期声明；
 *   · A19 多根查找命中第二根即算存在；发布根缺它时**单独**报出来；
 *   · A20 内容指纹不符被报出；
 *   · A21 许可禁止的源站不许被算成「已内置」（许可口径改了，台账不许悄悄说谎）；
 *   · A22 许可允许的源站不许被误报。
 *
 * ⇒ 把纯函数改坏 ⇒ 对应断言必须转红。
 *
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标文件已提交且干净 / 基线绿。
 *
 * ⚠ 基线命令为什么带 `--dist .mutation-no-dist`：
 *   门禁的 B12/B13/B12b 三条断言核的是「盘上实体」，而盘上实体由**联网抓取**产生
 *   ⇒ 基线就会随网络抖动而红（抓不全 ⇒ 门禁红 ⇒ 变异器判「基线就是红的」⇒ 拒绝变异）。
 *   ⇒ 变异用例只针对**判定逻辑**，给一个**不存在的**根 ⇒ 那三条按设计 SKIP，
 *      其余断言（台账自洽 + 构造输入 A15–A20）照跑 ⇒ 基线确定、判别力不受语料影响。
 *      被变异打红的 A15–A20 全是**构造输入**断言（与本机有没有语料无关）。
 */
export default [
  {
    label: '覆盖统计把「已内置数」算成 0（remain 虚高）⇒ A15 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    const hostedCount = hostedUrls.size;',
    to: '    const hostedCount = 0;',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '覆盖统计把「唯一 URL 数」按槽位数算（不去重）⇒ A15 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    set.add(String(s.url));',
    to: '    set.add(String(s.url) + Math.random());',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '缺口算成负数（remain < 0）⇒ 「仍需规则」的 host 集合变空 ⇒ A16 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    out.set(h, { unique, hosted: hostedCount, remain: unique - hostedCount });',
    to: '    out.set(h, { unique, hosted: hostedCount, remain: -1 });',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「仍需规则」判据放宽成 remain>=0（已全内置的 host 也算需要规则）⇒ A16 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    if (st.remain > 0) out.push(h);',
    to: '    if (st.remain >= 0) out.push(h);',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「缺规则的 host」永远返回空（漏报缺规则）⇒ A17 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '  return (needed || []).filter((h) => !ruleHosts.has(h));',
    to: '  return [];',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「过期规则」判据放宽成「host 不在索引里才算过期」（已全内置的 host 不报）⇒ A18 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    if (!st || st.remain <= 0) out.push(h);',
    to: '    if (!st) out.push(h);',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '多根查找只查第一个根（暂存目录里的副本被当成不存在）⇒ A19 必须红',
    file: '.tools/lib/paper-hosted-roots.mjs',
    from: '  for (const root of list) {',
    to: '  for (const root of list.slice(0, 1)) {',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「发布根缺它」判据失效（暂存目录里有副本也算站内可下载）⇒ A19 必须红',
    file: '.tools/lib/paper-hosted-roots.mjs',
    from: '    if (publishRoot && hit.root !== publishRoot) publishMissing.push(rel);',
    to: '    if (false && publishRoot && hit.root !== publishRoot) publishMissing.push(rel);',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '内容指纹校验被跳过（副本被换掉也算通过）⇒ A20 必须红',
    file: '.tools/lib/paper-hosted-roots.mjs',
    from: '      if (got !== h.sha256) {',
    to: '      if (false) {',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '缺文件的副本被算成「已存在」（漏报 missing）⇒ A19 必须红',
    file: '.tools/lib/paper-hosted-roots.mjs',
    from: '    if (!hit) {\n      missing.push(rel);',
    to: '    if (!hit) {\n      /* 漏报：缺文件也算在盘上 */',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「许可禁止的源站不许算已内置」判据被关掉 ⇒ A21 必须红（许可口径改了台账悄悄说谎）',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    if (rule && rule.allowed === false) counts.set(h, (counts.get(h) || 0) + 1);',
    to: '    if (false) counts.set(h, (counts.get(h) || 0) + 1);',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  },
  {
    label: '「许可禁止」判据写成 allowed===true（把授权源站误判成违禁）⇒ A21/A22 必须红',
    file: '.tools/lib/paper-host-coverage.mjs',
    from: '    if (rule && rule.allowed === false) counts.set(h, (counts.get(h) || 0) + 1);',
    to: '    if (rule && rule.allowed === true) counts.set(h, (counts.get(h) || 0) + 1);',
    cmd: 'node .tools/verify-paper-selfhost.mjs --dist .mutation-no-dist'
  }
];
