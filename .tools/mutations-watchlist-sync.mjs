// 变异用例：自选股同步门禁（harness: .tools/verify-watchlist-sync.mjs）
//
// 背景（2026-12-06）：`verify:watchlist-sync` 的 4 条页面级断言在 2026-12-04 之前
//   钉在 `src/pages/briefing/index.tsx` 上，而该页在 A-01 收敛时**按设计**移除了自选股 UI
//   ⇒ 断言自 58544d8 起必然红，却因为它挂在 CI_EXEMPT 里（理由「由 verify:all 覆盖」，
//   而 CI 从不跑 verify:all）⇒ 在 CI 里 0 次执行 ⇒ **坏了整整两天没人看见**。
//   现断言已改指 `src/pages/trade/index.tsx`，门禁也已接入 CI。
//
// 但这个门禁**从来没有配套的变异用例**（`.tools/verify-mutation-coverage.mjs` 的
// 「承认缺口」表里登记着它：纯静态、可变异，但还没配 mutations-watchlist）。
//   ⇒ 它的 4 条页面级断言到底有没有判别力，一直是未知数。
//   本文件补上：**每条页面级断言都要有一个变异能把它打红**。
//
// 写法约定（与本仓库其它 mutations-*.mjs 一致）：
//   · `from` 必须在目标文件里**正好出现一次**（否则框架判 MISS-ANCHOR，不算抓��）；
//   · 变异后 `cmd` 必须**失败**（门禁变红）才算 CAUGHT；
//   · 目标文件必须已提交（未提交的文件变异器拒绝变异）。
export default [
  {
    // 行为后果：云端恢复晚于首屏，挂载时读到的是旧/空自选 ⇒ 用户看到「明明有自选却显示空」。
    //          这与 2026-11-03 的自选股 P0 事故是同一条保护。
    // 哪条变红：门禁第 6 条「交易页等待云端恢复后再读自选」（要求 trade 页含 cloudSyncReady()）。
    label: '交易页不再等云端恢复就重读自选（首屏读到旧值）',
    file: 'src/pages/trade/index.tsx',
    from: '    void cloudSyncReady().then(() => {\n      void loadWatchlist();\n    });',
    to: '    // 变异：删掉「云端恢复后再读一次自选」',
    cmd: 'node .tools/verify-watchlist-sync.mjs'
  },
  {
    // 行为后果：从别的页面/后台回到交易页时不重读自选 ⇒ 跨设备新增或别处删除的自选不刷新。
    // 哪条变红：门禁第 7 条「交易页 useDidShow 重读自选」（要求 useDidShow 后 240 字符内有 loadWatchlist）。
    label: '交易页返回前台不再重读自选（跨设备改动不刷新）',
    file: 'src/pages/trade/index.tsx',
    from: '  useDidShow(() => {\n    setRunning(true);',
    to: '  useDidHide(() => {\n    setRunning(true);',
    cmd: 'node .tools/verify-watchlist-sync.mjs'
  },
  {
    // 行为后果：Taro 的 Text 不透传未知 props ⇒ `data-testid` 在真实 DOM 里不落地
    //          ⇒ 自动化选择器变成死选择器，删自选这条交互从此测不到。
    // 哪条变红：门禁第 8 条「删除按钮用稳定 className（勿回退 data-testid）」。
    label: '自选删除按钮退回 data-testid（选择器在真实 DOM 里不落地）',
    file: 'src/pages/trade/index.tsx',
    from: "className='watch-remove-btn'",
    to: "data-testid='watchlist-remove'",
    cmd: 'node .tools/verify-watchlist-sync.mjs'
  },
  {
    // 行为后果：删掉一条自选后仍停在管理态 ⇒ 用户连点 ✕ 会连删下一条。
    // 哪条变红：门禁第 10 条「删除后自动退出管理态」（要求 handleRemoveWatch 里有 setWlOpen(false)）。
    label: '删掉一条自选后不退出管理态（连点会连删下一条）',
    file: 'src/pages/trade/index.tsx',
    from: '    // ✕ 只在管理态出现；删一条后自动退出，避免误删下一条\n    setWlOpen(false);',
    to: '    // ✕ 只在管理态出现；删一条后自动退出，避免误删下一条\n    // 变异：删一条后不再退出管理态',
    cmd: 'node .tools/verify-watchlist-sync.mjs'
  }
];
