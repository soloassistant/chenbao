/**
 * mutations-page-density.mjs —— 首屏密度门禁（G-density）自身的变异用例。
 *
 * 为什么门禁自己也要有变异：verify-page-density.mjs 是**判定门禁**，
 * 它的失败模式不是「判红」，而是**假绿** —— 门禁不会因为自己写错而变红，
 * 只会在「什么都没查」的情况下报绿。所以必须由外部用例盯住它的行为。
 *
 * 每条变异的 cmd 都是 `node .tools/test-page-density.mjs`：
 * 那份黑盒自测按**退出码**判定（非法输入、缺值、漂移都必须非零退出）。
 * 变异后它必须变红（退出码非零）⇒ 这条变异才算被抓到。
 */
export default [
  {
    // N-1 守护：去掉 ia-target 形状校验 ⇒ 传任意 JSON 都「页数 0 / 失败 0 / exit 0」= 假绿。
    label: '① 去掉 ia-target 形状校验（非法输入也报绿 = 假绿）',
    file: '.tools/verify-page-density.mjs',
    from: 'if (!assertIaShape(ia, iaPath)) process.exit(2);',
    to: '// MUT: 去掉 ia-target 形状校验',
    cmd: 'node .tools/test-page-density.mjs'
  },
  {
    // N-1 守护（--self-test 分支）：自测也必须先校验入参，否则「自证判别力」本身能被喂脏数据。
    label: '② --self-test 分支去掉形状校验（非法输入也报绿）',
    file: '.tools/verify-page-density.mjs',
    from: 'if (!assertIaShape(base, iaPath)) process.exit(2);',
    to: '// MUT: --self-test 去掉形状校验',
    cmd: 'node .tools/test-page-density.mjs'
  },
  {
    // N-2 守护：只认等号形式 ⇒ `--capture x.json` 被静默忽略 ⇒ 快照比对不跑也不报错。
    label: '③ --k v 空格写法不被识别（快照比对静默不跑）',
    file: '.tools/verify-page-density.mjs',
    from: "if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; }",
    to: 'if (false) { flags[key] = next; i++; }',
    cmd: 'node .tools/test-page-density.mjs'
  },
  {
    // N-2 守护：有 flag 没取值时不再报错 ⇒ 静默跳过（本该报错退出）。
    label: '④ --capture 缺取值不再报错（静默跳过）',
    file: '.tools/verify-page-density.mjs',
    from: '  if (k in flags && !flags[k]) { console.error(`✗ --${k} 缺少取值（写成 --${k}=<path> 或 --${k} <path>）`); process.exit(2); }',
    to: '  // MUT: 缺取值不再报错',
    cmd: 'node .tools/test-page-density.mjs'
  },
  {
    // 判定力：首屏元素快照漂移也放行 ⇒ 版式改了门禁看不见。
    label: '⑤ 首屏元素快照漂移也判通过',
    file: '.tools/verify-page-density.mjs',
    from: '  if (diff) {',
    to: '  if (false) {',
    cmd: 'node .tools/test-page-density.mjs'
  },
  {
    // 下面两条**以门禁自身为 cmd**（不是自测脚本）：
    //   verify-mutation-coverage 的覆盖表按「变异 cmd 指向哪个文件」计数，
    //   只有 cmd 是 verify-page-density.mjs 的用例，门禁自己才算「有变异守护」。
    //   它们改的是**判据**：判据改坏后门禁必须变红（退出码非零）⇒ 变异被抓到。
    label: '⑥ 预算比较被改坏（超标页不再判红）',
    file: '.tools/verify-page-density.mjs',
    from: '    } else if (chars <= budget.firstScreenChars && clk <= budget.firstScreenClickables) {',
    to: '    } else if (chars <= 0 && clk <= budget.firstScreenClickables) {',
    cmd: 'node .tools/verify-page-density.mjs .tools/fixtures/ia-target-minimal.json'
  },
  {
    // 底栏扣减被改反号 ⇒ 有效可点算大 ⇒ 本该判红的页漏判 ⇒ 门禁必须红。
    label: '⑦ 底栏扣减被改反号（有效可点算错 ⇒ 超标漏判）',
    file: '.tools/verify-page-density.mjs',
    from: '    if (tabs.has(route)) n -= TAB_BAR;',
    to: '    if (tabs.has(route)) n += TAB_BAR;',
    cmd: 'node .tools/verify-page-density.mjs .tools/fixtures/ia-target-minimal.json'
  }
];
