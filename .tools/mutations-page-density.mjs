/**
 * mutations-page-density.mjs —— 证明 verify-page-density.mjs 的判定有判别力。
 *
 * 密度门禁读的是数据夹具 docs/ia-target.json（纯静态口径判定），所以大部分变异点在夹具本身：
 * 这里改坏数据，门禁必须变红；改不红就说明判据是摆设。四条分别对应真实可能犯的错：
 *   1. 某页首屏被塞爆（可点暴涨）却仍判「达标」；
 *   2. 把某页字数基线改大（记录值被放宽）却没人发现；
 *   3. 新页例外删掉理由（例外失去可核查性）却照样放行；
 *   4. 已登记棘轮的上限被悄悄抬高（账本 15 → 16）却仍判「存量登记」。
 *
 * 另外两条（⑥⑦）直接改**门禁源码的判据**，cmd 也指向门禁自身并吃最小夹具：
 *   - ⑥ 预算比较被改坏（超标页不再判红）；
 *   - ⑦ 底栏扣减反号（有效可点算错 ⇒ 超标漏判）。
 *   这两条是从 integrate 侧移植的判据自证：数据变异只能证明「数据坏了会红」，
 *   证明不了「比较逻辑本身坏了会红」。
 *
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // ★ 2026-12-06 换靶：夹具/演示基线页已退出判定集（见 ⑪）⇒ 改 library（夹具页）的数字
    //   不再影响判定，这条变异会失去判别力（实测 NOT_CAUGHT）。
    //   改打真实采集页 inbox：首屏可点 7 → 27，超默认预算 12 且 inbox 没有存量登记 ⇒ 必须判红。
    label: '塞爆 inbox 首屏可点（7 → 27）仍判达标',
    file: 'docs/ia-target.json',
    from: '"pages/inbox/index": { "chars390": 157, "clickables390": 7',
    to: '"pages/inbox/index": { "chars390": 157, "clickables390": 27',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '把 prefs 页字数基线改大（179 → 260）仍判达标',
    file: 'docs/ia-target.json',
    from: '"pages/prefs/index": { "chars390": 179, "clickables390": 11',
    to: '"pages/prefs/index": { "chars390": 260, "clickables390": 11',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '删掉新页例外理由仍被放行',
    file: 'docs/ia-target.json',
    from: '"why": "「全部功能」是目录页：11 个条目 + 返回 1 = 12（固定底栏 5 项不计入首屏内容可点）。等于默认预算 12，显式登记以便 A22 将目录结构与例外绑定 —— 不登记则新页一律 ≤12。"',
    to: '"why": ""',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    // 账本「首屏 10 点」过去只是口头约定、没有断言。真实重采为 15 后按 15 登记棘轮：
    // 再把基线抬到 16 必须判「可点回潮」，否则这条上限仍然守不住。
    label: '账本首屏可点从 15 涨到 16（超登记上限）仍被放行',
    file: 'docs/ia-target.json',
    from: '"pages/ledger/index": { "chars390": 174, "clickables390": 15',
    to: '"pages/ledger/index": { "chars390": 174, "clickables390": 16',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    // ⑥ 预算比较被改坏：超标页不再判红（字符侧恒真）。夹具里 library 100 字 > 0 ⇒ 必须红。
    label: '⑥ 预算比较被改坏（超标页不再判红）',
    file: '.tools/verify-page-density.mjs',
    from: '    } else if (chars <= budget.firstScreenChars && clk <= budget.firstScreenClickables) {',
    to: '    } else if (chars <= 0 && clk <= budget.firstScreenClickables) {',
    cmd: 'node .tools/verify-page-density.mjs .tools/fixtures/ia-target-minimal.json'
  },
  {
    // ⑦ 底栏扣减反号：demo 页基线 8 可点、底栏扣 5 ⇒ 反号后 13 > 12 默认预算 ⇒ 必须红。
    label: '⑦ 底栏扣减被改反号（有效可点算错 ⇒ 超标漏判）',
    file: '.tools/verify-page-density.mjs',
    from: '    if (tabs.has(route)) n -= TAB_BAR;',
    to: '    if (tabs.has(route)) n += TAB_BAR;',
    cmd: 'node .tools/verify-page-density.mjs .tools/fixtures/ia-target-minimal.json'
  },
  {
    // ⑧ 底栏名单与 app.config.ts 脱钩：把 inbox 塞回 current（顶掉 learn）。
    // 门禁必须因「多记 inbox / 漏记 learn」判红 —— 否则 inbox 会被多扣 5 点、白送余量。
    label: '⑧ tabBarDelta 把 inbox 塞回底栏名单（与 app.config.ts 不一致）仍被放行',
    file: 'docs/ia-target.json',
    from: '"current": [\n      "pages/briefing/index",\n      "pages/learn/index",',
    to: '"current": [\n      "pages/briefing/index",\n      "pages/inbox/index",',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    // ⑨ 页间重复检测被改坏：真实采集页之间度量完全相同也不再判红。
    // 真实事故：已入库采集件里 login ≡ briefing（注入登录态后 /pages/login 被重定向到晨报）
    // ⇒ 登录页基线是脏的，却没人报出来。这条判据就是堵这个洞的。
    label: '⑨ 页间重复检测被改坏（真实采集页度量相同不再判红）',
    file: '.tools/verify-page-density.mjs',
    from: "    if (group.every((g) => g.source === 'real-capture')) realDup.push(line);",
    to: "    if (false) realDup.push(line);",
    cmd: 'node .tools/verify-page-density.mjs --self-test --capture .tools/fixtures/density-capture-390x844.json'
  },
  {
    // ⑩ 覆盖检查不再对「已上线判定目标缺路由」判红。
    // 旧判据对所有未注册路由的判定目标一律只报告 ⇒ 一个已上线页面若没进覆盖基线会被静默放过。
    label: '⑩ 覆盖检查不再对已上线判定目标缺路由判红（静默放过）',
    file: '.tools/verify-page-density.mjs',
    from: '  for (const r of uncoveredLive) failures.push(',
    to: '  for (const r of []) failures.push(',
    cmd: 'node .tools/verify-page-density.mjs --self-test --capture .tools/fixtures/density-capture-390x844.json'
  },
  {
    // 行为后果：夹具/演示基线页又被拉回判定集 ⇒ 26 页里 21 页重新拿「反推数字」当实测比，
    //           又回到「看上去像实测、其实是自己编的」那个最危险的状态。
    // 哪条变红：self-test「夹具基线页不参与判定」期望 judged 只含真实采集页。
    label: '⑪ 夹具基线页又被拉回判定集（反推值当实测比）',
    file: '.tools/verify-page-density.mjs',
    from: "      if (src !== 'real-capture') {",
    to: "      if (false) {",
    cmd: 'node .tools/verify-page-density.mjs --self-test --capture .tools/fixtures/density-capture-390x844.json'
  },
  {
    // 行为后果：判定页数下限失效 ⇒ 把真实采集页标成 fixture 就能让门禁少判页、不再判红，
    //           「剔除夹具页」立刻变成一条新的沉默通道。
    // 哪条变红：self-test「判定页数低于下限 ⇒ 判红」。
    label: '⑫ 判定页数下限不再判红（标成夹具就能缩小判定集）',
    file: '.tools/verify-page-density.mjs',
    from: '  if (judgedCount < floor) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-page-density.mjs --self-test --capture .tools/fixtures/density-capture-390x844.json'
  }
];
