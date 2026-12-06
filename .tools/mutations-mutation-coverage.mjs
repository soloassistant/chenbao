/**
 * mutations-mutation-coverage.mjs —— 给「门禁的门禁」配变异（2026-12-06）
 *
 * 为什么必须有这个文件：
 *   `verify-mutation-coverage.mjs` 检查的是**别的门禁有没有变异覆盖**，
 *   它自己的 5 条判据（A1 形状 / B1 未登记 / B2 假豁免 / C1 豁免表腐烂 / C2 缺口上限）
 *   此前**零变异覆盖** ⇒ 它们的判别力是未知数。
 *   而这 5 条恰恰是「谁在管门禁」的规则：改坏了它们，
 *   缺口上限可以被悄悄放开、假豁免可以被悄悄登记、BROWSER 豁免表可以被悄悄堆大 ——
 *   **没有任何其它门禁会报红**（没人会想到去查「变异覆盖审计器自己是不是还在审计」）。
 *
 * 每条变异改坏一个判据 ⇒ `--self-test` 的真值表必须判红。
 * 判据抽成纯函数（见 verify-mutation-coverage.mjs 顶部）就是为了让这件事可测。
 */
export default [
  {
    // 行为后果：A1 不再要求 from !== to ⇒ 「删除型变异」（to 为空串）与「空改动」混同，
    //           形状审计形同虚设。
    // 哪条变红：self-test「A1 from === to ⇒ 判红」。
    label: 'A1 形状判据放过 from === to（空改动被当成合法变异）',
    file: '.tools/verify-mutation-coverage.mjs',
    from: '    c.from !== c.to',
    to: '    true',
    cmd: 'node .tools/verify-mutation-coverage.mjs --self-test'
  },
  {
    // 行为后果：B1 不再点名「零变异且未登记」的门禁 ⇒ 新增门禁可以完全不配变异就悄悄进仓。
    // 哪条变红：self-test「B1 orphan（零变异且未登记）⇒ 被点名」。
    label: 'B1 不再点名零变异且未登记的门禁（新门禁可以不配变异就进仓）',
    file: '.tools/verify-mutation-coverage.mjs',
    from: `  return verifyFiles.filter(
    (f) => !(cover.get(f) > 0) && !browser.has(f) && !debt.has(f)
  );`,
    to: '  return [];',
    cmd: 'node .tools/verify-mutation-coverage.mjs --self-test'
  },
  {
    // 行为后果：B2 假豁免检测被关掉 ⇒ 任何纯静态门禁都能自称「需要真 Chrome」，
    //           从而躲进 BROWSER 豁免表（比 DEBT 缺口更宽松：缺口有上限，假豁免没有）。
    // 哪条变红：self-test「B2 假豁免（无浏览器依赖）⇒ 被点名」。
    label: 'B2 假豁免检测被关掉（纯静态门禁可自称需 Chrome 而躲过上限）',
    file: '.tools/verify-mutation-coverage.mjs',
    from: '    if (!sig.test(src)) fake.push(f);',
    to: '    if (false) fake.push(f);',
    cmd: 'node .tools/verify-mutation-coverage.mjs --self-test'
  },
  {
    // 行为后果：C1 豁免表腐烂不再被发现 ⇒ 表里可以堆着「已被覆盖」「文件已删」的条目，
    //           豁免表会越滚越大而没人知道。
    // 哪条变红：self-test「C1 文件已不存在 ⇒ 被点名」/「C1 已被覆盖却还在表里 ⇒ 被点名」。
    label: 'C1 豁免表腐烂不再被发现（表可堆残留条目）',
    file: '.tools/verify-mutation-coverage.mjs',
    from: '  for (const k of tableKeys) {',
    to: '  for (const k of []) {',
    cmd: 'node .tools/verify-mutation-coverage.mjs --self-test'
  },
  {
    // 行为后果：C2 缺口上限形同虚设 ⇒ 零变异门禁可以无限增长（上限只许减不许增这条纪律归零）。
    // 哪条变红：self-test「C2 缺口超上限 ⇒ 判红」。
    label: 'C2 缺口上限被关掉（零变异门禁可无限增长）',
    file: '.tools/verify-mutation-coverage.mjs',
    from: '  return nDebt > cap ? `超了 ${nDebt - cap} 个` : \'\';',
    to: '  return \'\';',
    cmd: 'node .tools/verify-mutation-coverage.mjs --self-test'
  }
];
