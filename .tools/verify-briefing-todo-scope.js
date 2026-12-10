#!/usr/bin/env node
/**
 * verify-briefing-todo-scope.mjs —— 晨报「摘要 vs 待办卡」口径门禁（2026-12-10）。
 *
 * 事故：同一屏里摘要写「今天没有日程和待办 · 情报 3 条」，下面的待办卡却列着
 * 「待办 1 项 · 写邮寄」。摘要只数今天到期的，卡片列的是所有没进今日时间线的
 * （未排期 / 已逾期 / 以后到期）⇒ 用户无法判断今天到底有没有事。
 *
 * 本门禁钉住的口径：
 *   ① 摘要与卡片必须取同一组数据（utils/briefingTodoScope 的 scopesOfLaterTodos）；
 *   ② 摘要说「今天没有日程和待办」⇔ 卡片不列任何待办；
 *   ③ 卡片列了待办 ⇒ 摘要必须点出「N 项待办未排期 / 另有 N 项待办不在今天」；
 *   ④ 已逾期项必须标「已逾期 · 原定 X」，不混进今天；
 *   ⑤ 中英键成对、占位符一致；
 *   ⑥ 页面确实接的是这套口径（不是另写一份过滤）。
 *
 * 用法：node .tools/verify-briefing-todo-scope.mjs
 * 退出码：0 全 PASS / 1 有 FAIL
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;

function ok(name, cond) {
  if (typeof cond !== 'boolean') {
    throw new TypeError(`断言「${name}」的 cond 必须是 boolean，实际是 ${typeof cond}`);
  }
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}`);
  }
}

/* ---------------- 0. 真执行纯逻辑模块（TS 转译后 require） ---------------- */
const ts = require('typescript');
const cacheDir = path.join(ROOT, '.tools', 'cache');
fs.mkdirSync(cacheDir, { recursive: true });
const modFile = path.join(cacheDir, 'verify-briefing-todo-scope-mod.js');
fs.writeFileSync(
  modFile,
  ts.transpileModule(fs.readFileSync(path.join(ROOT, 'src/utils/briefingTodoScope.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true }
  }).outputText,
  'utf8'
);
const { scopesOfLaterTodos, leanOverviewKey, leanOverviewParams, todoScopeKey } = require(modFile);

/* ---------------- 1. 文案字典：按 key 取中文/英文，并格式化占位符 ---------------- */
const zhSrc = fs.readFileSync(path.join(ROOT, 'src/store/language.ts'), 'utf8');
const enSrc = fs.readFileSync(path.join(ROOT, 'src/store/language.en.ts'), 'utf8');
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function dictOf(src, key) {
  const m = src.match(new RegExp(`'${escapeRe(key)}'\\s*:\\s*'([^']*)'`));
  return m ? m[1] : null;
}
const placeholders = (s) =>
  [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const fmt = (tpl, params) => tpl.replace(/\{(\w+)\}/g, (m, k) => (k in params ? String(params[k]) : m));

/* ---------------- 2. 固定数据 + 固定“今天”（不依赖跑门禁的日期） ---------------- */
const NOW = '2026-12-10T22:00:00';
const TODAY = '2026-12-10';
const T = (id, title, extra = {}) => ({ id, title, status: 'confirmed', ...extra });

const FIXTURES = [
  {
    id: 'A',
    label: '只有未排期待办（截图里的那一屏）',
    todos: [T('a', '写邮寄', { source: '晨报收藏' })],
    expect: { later: 1, unscheduled: 1, overdue: 0, upcoming: 0, mode: 'unscheduled-only' }
  },
  {
    id: 'B',
    label: '只有今天待办',
    todos: [T('b', '交周报', { dueDate: TODAY })],
    expect: { later: 0, unscheduled: 0, overdue: 0, upcoming: 0, mode: 'empty' }
  },
  {
    id: 'C',
    label: '未排期 + 今天待办',
    todos: [T('a', '写邮寄', { source: '晨报收藏' }), T('b', '交周报', { dueDate: TODAY })],
    expect: { later: 1, unscheduled: 1, overdue: 0, upcoming: 0, mode: 'unscheduled-only' }
  },
  {
    id: 'D',
    label: '只有过期待办',
    todos: [T('d', '补发票', { dueDate: '2026-12-08' })],
    expect: { later: 1, unscheduled: 0, overdue: 1, upcoming: 0, mode: 'mixed' }
  },
  {
    id: 'E',
    label: '混合：未排期 + 今天 + 过期 + 以后',
    todos: [
      T('a', '写邮寄', { source: '晨报收藏' }),
      T('b', '交周报', { dueDate: TODAY }),
      T('d', '补发票', { dueDate: '2026-12-08' }),
      T('u', '预约体检', { dueDate: '2026-12-13' })
    ],
    expect: { later: 3, unscheduled: 1, overdue: 1, upcoming: 1, mode: 'mixed' }
  }
];

console.log('\n── 1. 分类边界：今天 / 未排期 / 已逾期 / 以后 ──');
for (const f of FIXTURES) {
  const model = scopesOfLaterTodos(f.todos, NOW);
  const { expect } = f;
  ok(
    `${f.id} ${f.label}：later=${expect.later}（未排期 ${expect.unscheduled} / 已逾期 ${expect.overdue} / 以后 ${expect.upcoming}）`,
    model.counts.total === expect.later &&
      model.counts.unscheduled === expect.unscheduled &&
      model.counts.overdue === expect.overdue &&
      model.counts.upcoming === expect.upcoming &&
      model.leanMode === expect.mode
  );
  ok(
    `${f.id}：分类计数等于 later 条数（不重不漏）`,
    model.later.length === model.counts.total &&
      model.counts.unscheduled + model.counts.overdue + model.counts.upcoming === model.counts.total
  );
  // 今天到期的待办绝不能出现在卡片集合里（否则同一屏出现两次）
  const todayIds = new Set(
    f.todos.filter((t) => t.dueDate && t.dueDate.slice(0, 10) === TODAY).map((t) => t.id)
  );
  ok(
    `${f.id}：今天到期的待办不进 later（不混进“非今日”卡）`,
    model.later.every((row) => !todayIds.has(row.todo.id))
  );
}

console.log('\n── 2. 核心契约：摘要与卡片对同一组数据结论一致 ──');
for (const f of FIXTURES) {
  const model = scopesOfLaterTodos(f.todos, NOW);
  const key = leanOverviewKey(model.leanMode);
  const tpl = dictOf(zhSrc, key);
  ok(`${f.id}：摘要键在中文词典里存在（${key}）`, typeof tpl === 'string' && tpl.length > 0);
  const summary = fmt(tpl || '', leanOverviewParams(model, 3));
  const rows = model.later.length;
  ok(
    `${f.id}：卡片有 ${rows} 行 ⇔ 摘要不说「没有日程和待办」 —— ${summary}`,
    (rows === 0) === /没有日程和待办/.test(summary)
  );
  ok(
    `${f.id}：摘要说「没有…待办」时卡片必须为空（不许一处说没有、一处列出来）`,
    !(/没有.{0,6}待办/.test(summary) && rows > 0)
  );
  if (rows > 0) {
    ok(
      `${f.id}：卡片列了 ${rows} 行 ⇒ 摘要必须点出这 ${rows} 项（当前：${summary}）`,
      summary.includes(String(rows)) && summary.includes('待办')
    );
  }
}

console.log('\n── 3. 逐行口径：未排期 / 已逾期（原定日期）/ 以后 ──');
{
  const model = scopesOfLaterTodos(FIXTURES[4].todos, NOW);
  ok(
    'E：later 保持入参顺序（不改排序）',
    model.later.map((r) => r.todo.id).join(',') === 'a,d,u'
  );
  ok('E：未排期行 → briefing.todoUnscheduled（「未排期」）', todoScopeKey('unscheduled') === 'briefing.todoUnscheduled');
  ok('E：已逾期行 → briefing.todoOverdueOn（带原定日期）', todoScopeKey('overdue') === 'briefing.todoOverdueOn');
  ok('E：以后到期行 → null（沿用日期显示，不硬造状态）', todoScopeKey('upcoming') === null);
  const overdueTpl = dictOf(zhSrc, 'briefing.todoOverdueOn');
  ok('「已逾期」文案含原定日期占位符且不谎报今天', /已逾期/.test(overdueTpl || '') && /\{date\}/.test(overdueTpl || ''));
  const overdueRow = model.later.find((r) => r.scope === 'overdue');
  ok('D 类过期项仍保留原 dueDate（12-08），不被改写成今天', overdueRow && overdueRow.todo.dueDate === '2026-12-08');
}

console.log('\n── 4. 完成语义 / 空值 / 脏数据：不改既有语义 ──');
{
  const doneToday = scopesOfLaterTodos([T('x', '已完成今天', { dueDate: TODAY, status: 'done' })], NOW);
  ok('已完成且今天到期：仍归今天（不进 later），完成语义未被本模块改写', doneToday.counts.total === 0 && doneToday.leanMode === 'empty');
  const doneUnscheduled = scopesOfLaterTodos([T('y', '已完成未排期', { status: 'done' })], NOW);
  ok('已完成但未排期：仍列在卡片里（口径=未排期），勾选态由 status 决定', doneUnscheduled.counts.unscheduled === 1 && doneUnscheduled.leanMode === 'unscheduled-only');
  const invalid = scopesOfLaterTodos([T('z', '坏日期', { dueDate: '不是时间' })], NOW);
  ok('不可解析的 dueDate 归「未排期」，不抛错、不假装属于某天', invalid.counts.unscheduled === 1);
  const empty = scopesOfLaterTodos(undefined, NOW);
  ok('todos 缺失：later 为空、摘要才允许说「没有待办」', empty.counts.total === 0 && empty.leanMode === 'empty');
  const src = [T('m', '写邮寄'), T('n', '交周报', { dueDate: TODAY })];
  const snapshot = JSON.stringify(src);
  scopesOfLaterTodos(src, NOW);
  ok('纯函数：不修改入参（briefing.todos 原样保留）', JSON.stringify(src) === snapshot);
}

console.log('\n── 5. 中英成对 + 占位符一致 ──');
const I18N_KEYS = [
  'briefing.leanOverviewUnscheduled',
  'briefing.leanOverviewPending',
  'briefing.todoScopeUnscheduled',
  'briefing.todoScopeOverdue',
  'briefing.todoScopeUpcoming',
  'briefing.todoUnscheduled',
  'briefing.todoOverdueOn'
];
for (const key of I18N_KEYS) {
  const zh = dictOf(zhSrc, key);
  const en = dictOf(enSrc, key);
  ok(`${key}：中英各一份`, typeof zh === 'string' && zh.length > 0 && typeof en === 'string' && en.length > 0);
  ok(`${key}：中英占位符一致（${placeholders(zh)} vs ${placeholders(en)}）`, placeholders(zh) === placeholders(en));
}

console.log('\n── 6. 页面接线：摘要与卡片确实走同一口径 ──');
{
  const PAGE = fs.readFileSync(path.join(ROOT, 'src/pages/briefing/index.tsx'), 'utf8');
  ok('页面用 scopesOfLaterTodos 取 later 集合', PAGE.includes('const laterTodoModel = scopesOfLaterTodos(briefing?.todos);'));
  ok('laterTodos 直接取统一模型（不再自己按 timelineTodoIds 过滤）', PAGE.includes('const laterTodos = laterTodoModel.later;') && !PAGE.includes('timelineTodoIds'));
  ok(
    '摘要走 leanOverviewKey/leanOverviewParams（不再写死 leanOverview）',
    PAGE.includes('t(leanOverviewKey(laterTodoModel.leanMode), leanOverviewParams(laterTodoModel, intelCount))') &&
      !PAGE.includes("t('briefing.leanOverview'")
  );
  ok('卡片逐行标出口径', PAGE.includes('const scopeKey = todoScopeKey(scope);'));
  ok('过期行显示原定日期', PAGE.includes("t(scopeKey, { date: formatEventTime(todo.dueDate || '') })"));
  ok('卡片渲染范围提示（未排期/已逾期/以后计数）', PAGE.includes("data-todo-scope-parts={laterScopeParts.join('|')}"));
  ok('卡片行带机器可读口径属性（供截图/DOM 核对）', PAGE.includes('data-todo-scope={scope}') && PAGE.includes('data-todo-later-count={laterTodos.length}'));
}

console.log('');
if (fail > 0) {
  console.log(`FAIL ${fail} / ${pass + fail}`);
  process.exit(1);
}
console.log(`PASS ${pass} / ${pass} —— 晨报摘要与待办卡口径一致（未排期/已逾期不混进今天）`);
