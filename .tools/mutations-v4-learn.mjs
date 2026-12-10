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
    // 2026-12-10：题库与真题卷合并成单入口后，这条变异从「真题卡回退旧路由」
    // 改指**单入口回退旧路由** —— 学习页若把「题库」卡改回 /pages/papers/index，
    // 门禁既会抓到残留入口（residual），也会抓到「学习页没有宿主页入口」。
    label: '学习 IA：学习页的题库单入口回退到旧真题路由',
    file: 'src/pages/learn/index.tsx',
    from: "<View className={styles.recCard} onClick={() => openPage('/pages/questionBank/index')}>",
    to: "<View className={styles.recCard} onClick={() => openPage('/pages/papers/index')}>",
    cmd: 'node .tools/verify-learn-ia.mjs'
  },
  {
    // 2026-12-10：入口合并后，页内切换就是唯一通路 —— 它点了不生效，真题卷就真进不去了。
    label: '题库页：真题卷主视图点击失效（切回练习列表）',
    file: 'src/pages/questionBank/index.tsx',
    from: "onClick={() => setTab('papers')}",
    to: "onClick={() => setTab('mine')}",
    cmd: 'node .tools/verify-learn-ia.mjs'
  },
  {
    // 2026-12-05：交卷回退到旧成绩路由 ⇒ test:mock-exam 必须变红
    label: '模拟考交卷跳回旧成绩路由（mockExamResult）',
    file: 'src/pages/mockExam/index.tsx',
    from: 'Taro.redirectTo({ url: `/pages/mockExam/index?view=result&id=${plan.id}` })',
    to: 'Taro.redirectTo({ url: `/pages/mockExamResult/index?id=${plan.id}` })',
    cmd: 'node .tools/test-mock-exam.mjs'
  }
];
