/**
 * v4 学习 IA 门禁的变异用例（2026-12-05）
 *
 * feat/v4-learn 新增 verify:learn-ia，但分支内没有配反向变异。
 * 这里补一条：把「学习 Tab 直接进宿主页」回退成旧 12 页结构的入口，
 * 门禁必须变红，否则「页数 6 / 无残留入口」只是没有判别力的假绿。
 * 变异只临时改源码，mutation-verify 会逐字节恢复。
 */
export default [
  {
    label: '学习 IA：学习 Tab 的真题入口回退到旧路由',
    file: 'src/pages/learn/index.tsx',
    from: "openPage('/pages/questionBank/index?view=papers')",
    to: "openPage('/pages/papers/index')",
    cmd: 'node .tools/verify-learn-ia.mjs'
  }
];
