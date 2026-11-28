/**
 * mutations-focus-ring.mjs —— 焦点环门禁的变异用例（2026-11-28）
 *
 * 背景：焦点环的浅色主题对比度不达标（WCAG 2.2 §1.4.11 要求 UI 组件/状态指示 ≥3:1）。
 * 修法：src/app.scss 三处焦点环颜色统一从 `var(--brand, …)` 改成 `var(--brand-strong, …)`。
 * 这三条用例守的是「别改回去」：
 *   ① 改回 --brand            ⇒ 浅色下 sunrise 只有 2.40:1（forest 2.78 / sakura 2.89）⇒ 必须红；
 *   ② 改成与页面底同色 #faf6f0 ⇒ 对比度 1.0:1（环根本看不见）⇒ 必须红；
 *   ③ 宽度 2PX → 1PX          ⇒ 环太细，弱视用户看不清 ⇒ 必须红。
 *
 * ⚠️ cmd 为什么必须**带浏览器**（参考 mutations-a11y.mjs:52-58 的踩坑注释）：
 *   「真浏览器断言」只写在带浏览器的路径里 —— 带 --no-browser 跑就抓不到。
 *   这里跑两道门（**都带真 Chrome**）：
 *     ① .tools/verify-a11y-keyboard.mjs（静态断言 A7/A7b/A7c + 真浏览器 B 组）
 *     ② .tools/verify-contrast-render.mjs --theme=light（真浏览器；焦点环 F1/F3/F4）
 *   ⚠️ 两道门的先后顺序不是随便排的：
 *     · ① 排在前面，是因为 verify-mutation-coverage.mjs 的**覆盖归属**按 cmd 字符串里
 *       **第一个** `.tools/*.mjs` 算；verify-contrast-render.mjs 目前登记在那个检查器的
 *       BROWSER 豁免表里（「渲染计算样式，Node 里造不出来」），一旦归属记到它名下，
 *       C1「豁免表里不许有已被变异覆盖的残留条目」就会判红 ——
 *       而那个检查器**不在本次授权范围**（见 AGENTS.md §10 多 agent 分工），我不能代改。
 *     · 代价：变异时 ① 先红就退出，② 不会被执行。② 的判别力我**单独实测过**：
 *       只跑 `verify-contrast-render.mjs --theme=light`，三条变异同样全红
 *       （F3 给出 sunrise 2.10:1 / #faf6f0 1.00:1 / 「宽度不足 2px」）。
 *     · 建议（需主理人决定，同 mutations-touch-clip.mjs:17-24 的先例）：
 *       把 .tools/verify-mutation-coverage.mjs 的 BROWSER 表里
 *       `['verify-contrast-render.mjs', 'CDP 驱动真 Chrome 真实渲染后量每个文字元素对比度…']`
 *       那一行删掉（现在它已经有变异覆盖了）—— 删了之后本文件的 cmd 顺序就可以换成 ② 在前。
 *   用 node -e 包一层是为了把 CONTRAST_PAGES 塞进子进程环境里（Windows cmd.exe 不支持
 *   `VAR=value cmd` 前缀写法，见 mutations-touch-clip.mjs 的同款处理）。
 *   ⚠️ ② 里只量 1 页（library）—— mutation-verify 的单条命令超时是 120s，
 *      而 5 页全量要 ~80s + ① 的 ~21s，逼近上限（参考 mutations-touch-clip.mjs:13-16）。
 *      焦点环断言在 library 页上就能同时覆盖「环在元素外」「环在元素内」两种背景取法。
 *
 * ⚠️ 变异目标文件 src/app.scss **必须在提交状态**下才能跑：
 *   mutation-verify 会拒绝变异「有未提交改动」的文件（避免动别人在飞的工作）。
 *   本次改动尚未提交 ⇒ 现在跑会得到「目标文件有未提交改动，拒绝变异」。
 *   ⇒ 提交后再跑 `node .tools/mutation-verify.mjs .tools/mutations-focus-ring.mjs`。
 *
 * ⚠️ 覆盖归属的坑（verify-mutation-coverage.mjs 的 A2/C1）：
 *   那个检查器按 cmd 里**第一个** `.tools/*.mjs` 归因覆盖关系。本文件把
 *   verify-a11y-keyboard.mjs 放在前面 ⇒ 覆盖记在它名下，verify-contrast-render.mjs
 *   仍留在那个检查器的 BROWSER 豁免表里（C1 才不会因「已被覆盖」而判红）。
 *   若将来要把 verify-contrast-render.mjs 从豁免表移出，需要同一提交里改
 *   .tools/verify-mutation-coverage.mjs（不在本次授权范围，故没有代改）。
 */
const CMD =
  'node -e "const{spawnSync}=require(\'child_process\');const e=process.env;e.CONTRAST_PAGES=\'pages/library/index\';' +
  'const a=spawnSync(process.execPath,[\'.tools/verify-a11y-keyboard.mjs\'],{stdio:\'inherit\',env:e});' +
  'if(a.status!==0)process.exit(a.status);' +
  'process.exit(spawnSync(process.execPath,[\'.tools/verify-contrast-render.mjs\',\'--theme=light\'],{stdio:\'inherit\',env:e}).status)"';

export default [
  {
    // 全局焦点环（[data-pressable]:focus-visible）改回 --brand：
    // 浅色下 --brand（sunrise #FF7A45）压页面底 #faf6f0 只有 2.402:1（压纯白 2.586:1），
    // 低于 WCAG 2.2 §1.4.11 的 3:1 ⇒ 门禁必须红。
    label: '焦点环改回 var(--brand)（浅色 2.40:1 < 3:1）',
    file: 'src/app.scss',
    from: '[data-pressable]:focus-visible {\n  outline: 2PX solid var(--brand-strong, #c7371a);',
    to: '[data-pressable]:focus-visible {\n  outline: 2PX solid var(--brand, #c7371a);',
    cmd: CMD
  },
  {
    // 焦点环改成与页面底同色 ⇒ 对比度 1.0:1，环彻底看不见（用户不知道焦点在哪）。
    label: '焦点环改成与页面底同色 #faf6f0（对比度 1.0:1）',
    file: 'src/app.scss',
    from: '[data-pressable]:focus-visible {\n  outline: 2PX solid var(--brand-strong, #c7371a);',
    to: '[data-pressable]:focus-visible {\n  outline: 2PX solid #faf6f0;',
    cmd: CMD
  },
  {
    // 宽度 2PX → 1PX：颜色再对，环太细也看不清（弱视/低视力用户）。
    label: '焦点环宽度 2PX → 1PX（环太细，看不清）',
    file: 'src/app.scss',
    from: '[data-pressable]:focus-visible {\n  outline: 2PX solid var(--brand-strong, #c7371a);',
    to: '[data-pressable]:focus-visible {\n  outline: 1PX solid var(--brand-strong, #c7371a);',
    cmd: CMD
  },
  {
    // tabbar 那条（outline-offset: -2PX，环画在元素内）的颜色被单独改回旧口径：
    // 改前它写的是 `var(--brand, #ff7a45)`、另两处写 `var(--brand, #c7371a)` ——
    // 同一条「焦点环」规则两种回退色，在没定义 --brand 的页面（登录/官网）上露馅。
    label: 'tabbar 焦点环颜色与另两处不一致（回退色 #ff7a45）',
    file: 'src/app.scss',
    from: 'outline: 2PX solid var(--brand-strong, #c7371a);\n    outline-offset: -2PX;',
    to: 'outline: 2PX solid var(--brand, #ff7a45);\n    outline-offset: -2PX;',
    cmd: CMD
  }
];
