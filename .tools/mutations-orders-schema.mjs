/**
 * 变异用例：证明「订单表缺 plan_days 降级」门禁有判别力（2026-12-08 五项核查 ③）。
 *
 * 两条都直接把已知缺陷改回去：
 *   ① 删掉降级重查 ⇒ 缺列时直接 schema-error（付费/试用用户显示未订阅）；
 *   ② 删掉 trial 7 天推定 ⇒ trial 行 planDays=null，回放按 months×30 把 7 天说成 30 天。
 *
 * 跑法：node .tools/mutation-verify.mjs .tools/mutations-orders-schema.mjs
 * ⚠ 跑前必须先提交（mutation-verify 拒绝变异有未提交改动的文件）。
 */
export default [
  {
    label: '订单表：缺列不再降级重查（付费用户显示未订阅）',
    file: 'src/services/cloudOrders.ts',
    from: 'if (res.error && isMissingColumnError(res.error)) {',
    to: 'if (false) { /* MUT: 不降级重查 */',
    cmd: 'node .tools/verify-orders-schema.mjs'
  },
  {
    label: '订单表：trial 缺 plan_days 不按 7 天推定（回放成 months×30）',
    file: 'src/services/cloudOrders.ts',
    from: "const planDaysInferred = explicitDays === null && channel === 'trial';",
    to: 'const planDaysInferred = false; /* MUT: 不推定 7 天 */',
    cmd: 'node .tools/verify-orders-schema.mjs'
  },
  {
    label: '订单行：状态渲染回 i18n key（页面上直接出现 mine.orderStatusPaid）',
    file: 'src/pages/membership/index.tsx',
    from: '{t(statusLabel)}',
    to: '{statusLabel /* MUT: 渲染 key */}',
    cmd: 'node .tools/verify-orders-schema.mjs'
  },
  {
    label: '订单行：渠道标签判断退回 dict 顶层（所有渠道显示「其他」）',
    file: 'src/pages/membership/index.tsx',
    from: 'channelKey && channelKey in dict.zh',
    to: 'channelKey && channelKey in dict /* MUT: 顶层恒 false */',
    cmd: 'node .tools/verify-orders-schema.mjs'
  }
];
