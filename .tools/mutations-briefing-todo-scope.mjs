// 变异用例：晨报「摘要 vs 待办卡」口径（harness: .tools/verify-briefing-todo-scope.js）
//
// 运行方式：
//   node .tools/mutation-verify.mjs .tools/mutations-briefing-todo-scope.mjs
//
// 每条都把 2026-12-10 修掉的缺陷改回去，口径门禁必须变红。
// 改不红 = 断言没有判别力，等于没修。
//
// ⚠️ 锚点一律不带换行（本仓工作区是 CRLF，见 mutations-briefing.mjs 的同款警告）。
export default [
  {
    // 守「非今日待办存在时摘要仍说没有待办」：把 mixed 也当成 empty 之外的 unscheduled-only
    // 会让「已逾期/以后到期」被摘要说成「未排期」，D/E 两组分类断言必须红。
    label: 'mixed 被误判成 unscheduled-only（过期/以后被说成未排期）',
    file: 'src/utils/briefingTodoScope.ts',
    from: "    total === 0 ? 'empty' : unscheduled === total ? 'unscheduled-only' : 'mixed';",
    to: "    total === 0 ? 'empty' : unscheduled === total ? 'unscheduled-only' : 'unscheduled-only';",
    cmd: 'node .tools/verify-briefing-todo-scope.js'
  },
  {
    // 守「过期项不混进今天、也不被当成以后」：交换 overdue/upcoming 判定。
    label: '已逾期与以后到期判反（原定日期归属错误）',
    file: 'src/utils/briefingTodoScope.ts',
    from: "      else scope = d.isBefore(dayjs(now), 'day') ? 'overdue' : 'upcoming';",
    to: "      else scope = d.isBefore(dayjs(now), 'day') ? 'upcoming' : 'overdue';",
    cmd: 'node .tools/verify-briefing-todo-scope.js'
  },
  {
    // 守「摘要必须按同一集合选文案」：强制 empty → 卡片有行时摘要仍说「没有日程和待办」，
    // 正是这次事故的原样。
    label: '摘要写死 empty（卡片有行仍说「今天没有日程和待办」）',
    file: 'src/pages/briefing/index.tsx',
    from: '                  : t(leanOverviewKey(laterTodoModel.leanMode), leanOverviewParams(laterTodoModel, intelCount))}',
    to: "                  : t(leanOverviewKey('empty'), leanOverviewParams(laterTodoModel, intelCount))}",
    cmd: 'node .tools/verify-briefing-todo-scope.js'
  },
  {
    // 守「逐行口径」：未排期/已逾期行不再标状态，用户又只能看到一条裸待办。
    label: '待办行不再标未排期/已逾期（口径丢失）',
    file: 'src/pages/briefing/index.tsx',
    from: '                const scopeKey = todoScopeKey(scope);',
    to: '                const scopeKey = null;',
    cmd: 'node .tools/verify-briefing-todo-scope.js'
  }
];
