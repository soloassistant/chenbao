/**
 * mutations-consent-hitarea.mjs —— 同意层 / 引导层命中区静态门禁的变异用例（2026-11-28）
 *
 * ## 这组变异守的是什么
 *
 * `.tools/verify-consent-hitarea.mjs` 守的是「同意层 / 引导层里**可点**的控件，
 * 自己声明的高度必须 ≥44 CSS px」。
 *
 * 为什么值得守（不是"给新门禁配变异"这种形式主义的理由）：
 *   · 首启同意层的两个按钮是**每个新用户看到的第一个按钮**；
 *   · 现有的浏览器命中区门禁（`.tools/verify-touch-target.mjs`）**量不到它们** ——
 *     它测量前会先种下「已同意」标记（读 `src/data/legal-consent.ts` 的
 *     `LEGAL_CONSENT_VERSION` 写进 localStorage 的 `privacy-consent`），同意层根本没挂载
 *     ⇒ 这两个按钮的命中区**从来没有被量过** ⇒ 没有任何门禁能抓住它们写小。
 *   ⇒ 静态门禁是这里唯一有牙齿的那道防线，它必须有判别力（每条变异都必须被抓住）。
 *
 * ## 锚点约定
 *
 * 锚点一律选**不含注释**的连续声明块，避免"改个注释就把变异用例改哑"这种脆弱性；
 * 每条锚点在目标文件里必须**正好出现 1 次**（mutation-verify.mjs 会硬查）。
 *
 * ## 跑法
 *
 *   node .tools/mutation-verify.mjs .tools/mutations-consent-hitarea.mjs
 *
 * ⚠️ 变异器会拒绝变异「有未提交改动」的文件（避免动别人在飞的工作）⇒
 *   这两个 scss 改动**提交之后**才能跑通本组用例；未提交时是 ERROR（工具级）而不是 NOT-CAUGHT。
 */
export default [
  {
    // 2026-11-28：同意层「同意」按钮退回改前的样子（80rpx = 375 档 40px）。
    // 这是最典型的回归：有人为了「和其他按钮对齐」把 44PX 改回 80rpx。
    label: '同意层「同意」按钮高度退回 80rpx（375 档只有 40px）',
    file: 'src/components/ConsentGate/index.module.scss',
    from:
      '  height: 44PX;\n  line-height: 44PX;\n  border-radius: $radius-round;\n  // 2026-10-24',
    to:
      '  height: 80rpx;\n  line-height: 80rpx;\n  border-radius: $radius-round;\n  // 2026-10-24',
    cmd: 'node .tools/verify-consent-hitarea.mjs'
  },
  {
    label: '同意层「不同意」按钮高度退回 80rpx（375 档只有 40px）',
    file: 'src/components/ConsentGate/index.module.scss',
    from:
      '  height: 44PX;\n  line-height: 44PX;\n  border-radius: $radius-round;\n  background: $color-bg-page;',
    to:
      '  height: 80rpx;\n  line-height: 80rpx;\n  border-radius: $radius-round;\n  background: $color-bg-page;',
    cmd: 'node .tools/verify-consent-hitarea.mjs'
  },
  {
    // Onboarding 的可点控件：改前**根本没有高度声明**（一行 24rpx 的文字，行盒 ≈15px）。
    // 这条变异还原成"没有 min-height"的样子 —— 门禁必须判红，而不是"看起来有 flex 就放过"。
    label: '引导层「稍后再说」按钮的 44PX 最小高度被抹掉（回到一行文字 ≈18px）',
    file: 'src/components/Onboarding/index.module.scss',
    from: '  min-height: 44PX;\n  min-width: 44PX;\n  margin-top: $spacing-md;',
    to: '  min-height: 24rpx;\n  min-width: 44PX;\n  margin-top: $spacing-md;',
    cmd: 'node .tools/verify-consent-hitarea.mjs'
  },
  {
    // 宽度守卫的判别力：中文「跳过」只有 24px 宽、英文 "Later" 只有 ≈30px ⇒ 横向也得够 44px。
    label: '引导层「跳过」的 44PX 最小宽度被改小（横向不够 44px）',
    file: 'src/components/Onboarding/index.module.scss',
    from: '  min-height: 44PX;\n  min-width: 44PX;\n  font-size: $font-size-sm;',
    to: '  min-height: 44PX;\n  min-width: 24PX;\n  font-size: $font-size-sm;',
    cmd: 'node .tools/verify-consent-hitarea.mjs'
  },
  {
    // 窄屏档的判别力：96rpx 在 320 视口只有 41px（375 档 48px 看着没事）
    // ⇒ 门禁必须同时守 320 档，否则这条回归会从缝里溜过去。
    label: '引导层主按钮的 44PX 兜底被删（320 窄屏退回 41px）',
    file: 'src/components/Onboarding/index.module.scss',
    from: '  min-height: 44PX;\n  border-radius: $radius-button;',
    to: '  border-radius: $radius-button;',
    cmd: 'node .tools/verify-consent-hitarea.mjs'
  }
];
