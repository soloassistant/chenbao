/**
 * mutations-dialog-ux.mjs —— 证明 verify-dialog-ux.mjs 的每条新判据**有判别力**
 * （2026-11-29）。
 *
 * 契约（与其它 mutations-*.mjs 相同，见 AGENTS.md 6.1）：
 *   · from 必须**正好出现 1 次**（锚点写不准就别猜，改锚点）；
 *   · 目标文件必须无未提交改动（工具拒绝变异别人在飞的工作）；
 *   · 变异态下跑 cmd，退出码非 0 = 被抓住（CAUGHT）；退出码 0 = 判据没判别力（NOT-CAUGHT）；
 *   · 无论结果如何都会恢复原文件并做 sha256 逐字节校验。
 *
 * 每条对应一种「真实可能犯的错」：
 *   ① 把 PromptModal 的遮罩 onClick 删掉 → 回到「点背景关不掉」的老缺陷；
 *   ② 把 PromptModal 的 useEscapeKey 删掉 → 回到「按 Esc 没反应」的老缺陷；
 *   ③ 把 prefs 的 useEscapeKey 删掉 → 回到「只有 HotkeyHelp 响应 Esc」的老缺陷；
 *   ④ 把滚动锁的 overflow:hidden 去掉 → 弹层开着时背景又能滚了；
 *   ⑤ 把 app.tsx 里的恢复调用删掉 → 滚动位置保存了但没人还原（等于没修）；
 *   ⑥ 把卡片内容的 stopPropagation 删掉 → 点卡片会误关弹层；
 *   ⑦ 把 Input 的 adjustPosition 删掉 → 小程序端键盘盖住输入框；
 *   ⑧ 给 scrollRestore 塞进 Taro 依赖 → 破坏「纯工具」不变量；
 *   ⑨ 给 Onboarding 的遮罩加回 onClick → 破坏「引导点背景不关」这条**有意**的行为。
 *
 * 用法：node .tools/mutation-verify.mjs .tools/mutations-dialog-ux.mjs
 */
export default [
  {
    // ① PromptModal 遮罩的 onClick 被删 → 回到「点背景关不掉」
    label: 'PromptModal 遮罩去掉 onClick（点背景关不掉）',
    file: 'src/components/PromptModal/index.tsx',
    from:
      '      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset}PX` } : undefined}\n      onClick={requestCancel}',
    to: '      style={keyboardInset > 0 ? { paddingBottom: `${keyboardInset}PX` } : undefined}',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ② PromptModal 不再响应 Esc
    label: 'PromptModal 去掉 useEscapeKey（按 Esc 没反应）',
    file: 'src/components/PromptModal/index.tsx',
    from: '  useEscapeKey(requestCancel, visible);',
    to: '  // 变异：去掉 useEscapeKey',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ③ prefs 页不再响应 Esc
    label: 'prefs 页去掉 useEscapeKey（Esc 只在 HotkeyHelp 生效的老形态）',
    file: 'src/pages/prefs/index.tsx',
    from: '  useEscapeKey(() => setCityOpen(false), cityOpen);',
    to: '  // 变异：去掉 useEscapeKey',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ④ 滚动锁形同虚设：加锁时不再把 overflow 设成 hidden
    label: '滚动锁不再把 overflow 设成 hidden（弹层开着时背景又能滚）',
    file: 'src/utils/scrollRestore.ts',
    from: "    el.style.overflow = 'hidden';",
    to: "    el.style.overflow = '';",
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ⑤ 保存了位置却没人还原 —— 等于没修
    label: 'app.tsx 去掉 restoreScrollPosition 调用（位置存了但不还原）',
    file: 'src/app.tsx',
    from: '    restoreCancelRef.current = restoreScrollPosition(scrollKey, { timeoutMs: 4000 });',
    to: '    // 变异：去掉恢复调用',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ⑥ 卡片不再吞点击 → 点卡片会误关弹层
    label: 'PromptModal 卡片去掉 stopPropagation（点卡片误关弹层）',
    file: 'src/components/PromptModal/index.tsx',
    from: '      <View className={styles.card} onClick={(e) => e.stopPropagation()}>',
    to: '      <View className={styles.card}>',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ⑦ 小程序端键盘盖住输入框
    label: 'PromptModal 的 Input 去掉 adjustPosition（小程序端键盘遮挡）',
    file: 'src/components/PromptModal/index.tsx',
    from: '          // 软键盘（微信小程序端）：页面整体上移，别让输入框被键盘盖住\n          adjustPosition\n',
    to: '          // 软键盘（微信小程序端）：页面整体上移，别让输入框被键盘盖住\n',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ⑧ 破坏「scrollRestore 是纯工具」的不变量
    label: 'scrollRestore 里塞进 Taro 依赖（破坏纯工具不变量）',
    file: 'src/utils/scrollRestore.ts',
    from: 'export function routeToScrollKey(route: string): string {',
    to:
      "import Taro from '@tarojs/taro';\n\nvoid Taro.getCurrentPages;\n\nexport function routeToScrollKey(route: string): string {",
    cmd: 'node .tools/verify-dialog-ux.mjs'
  },
  {
    // ⑨ 破坏 Onboarding「点背景不关引导」这条有意的行为
    label: 'Onboarding 遮罩加回 onClick（引导被误触关掉）',
    file: 'src/components/Onboarding/index.tsx',
    from: '    <View className={styles.mask} style={brandVars(theme)}>',
    to: '    <View className={styles.mask} style={brandVars(theme)} onClick={() => finish()}>',
    cmd: 'node .tools/verify-dialog-ux.mjs'
  }
];
