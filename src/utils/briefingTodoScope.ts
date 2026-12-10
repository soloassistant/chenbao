/**
 * 晨报「非今日待办」的唯一口径（2026-12-10）。
 *
 * 事故：摘要写「今天没有日程和待办 · 情报 3 条」，下面的待办卡却列着
 * 「待办 1 项 · 写邮寄」—— 摘要只数**今天到期**的，卡片列的是**所有没进今日时间线**的
 * （未排期 / 已逾期 / 以后到期）。同一屏一处说没有、一处列出来，用户无法判断今天到底有没有事。
 *
 * 收口：
 *   · 摘要与待办卡都从 `scopesOfLaterTodos` 取同一组数据；
 *   · 摘要只有在 `later` 为空时才允许说「今天没有日程和待办」；
 *   · 卡片逐条标出口径（未排期 / 已逾期 · 原定 X / 以后到期），过期的显示原定日期、不混进今天。
 *
 * 刻意不改：存储结构、完成语义（status/doneIds）、今日时间线排序、冲突预检。
 * 本模块只做「取数边界 + 展示分类」，纯函数、无 Taro/React 依赖，门禁可直接执行。
 */
import dayjs from 'dayjs';
import type { TodoItem } from '../types';

export type LaterTodoScope = 'unscheduled' | 'overdue' | 'upcoming';

/** 摘要口径：只在「今天没有日程」的轻量概览里用 */
export type LeanMode = 'empty' | 'unscheduled-only' | 'mixed';

export interface ScopedLaterTodo {
  todo: TodoItem;
  scope: LaterTodoScope;
}

export interface LaterTodosModel {
  /** 没进今日时间线的待办（未排期 / 已逾期 / 以后到期），**保持入参顺序** */
  later: ScopedLaterTodo[];
  counts: { unscheduled: number; overdue: number; upcoming: number; total: number };
  leanMode: LeanMode;
}

type NowInput = Date | string | number;

/** 与今日时间线同一判据：dueDate 可解析且与 now 同一自然日 */
function isDueToday(dueDate: string | undefined, now: NowInput): boolean {
  if (!dueDate) return false;
  const d = dayjs(dueDate);
  return d.isValid() && d.isSame(dayjs(now), 'day');
}

/**
 * 把「没进今日时间线的待办」分类。
 *
 * - 未排期：没有 dueDate，或 dueDate 不可解析（没有可用的排期，不能假装它属于某天）；
 * - 已逾期：dueDate 在 now 之前（按自然日）；
 * - 以后：dueDate 在 now 之后（按自然日）。
 *
 * 完成状态不影响归属：已完成的过期项仍然显示「已逾期 · 原定 X」，勾选态照旧由
 * `status/doneIds` 决定 —— 这里只回答「它原本排在哪一天」，不改完成语义。
 */
export function scopesOfLaterTodos(todos: TodoItem[] | undefined, now: NowInput = new Date()): LaterTodosModel {
  const later: ScopedLaterTodo[] = [];
  let unscheduled = 0;
  let overdue = 0;
  let upcoming = 0;

  for (const todo of todos || []) {
    if (isDueToday(todo.dueDate, now)) continue;
    let scope: LaterTodoScope;
    if (!todo.dueDate) {
      scope = 'unscheduled';
    } else {
      const d = dayjs(todo.dueDate);
      if (!d.isValid()) scope = 'unscheduled';
      else scope = d.isBefore(dayjs(now), 'day') ? 'overdue' : 'upcoming';
    }
    later.push({ todo, scope });
    if (scope === 'unscheduled') unscheduled += 1;
    else if (scope === 'overdue') overdue += 1;
    else upcoming += 1;
  }

  const total = later.length;
  const leanMode: LeanMode =
    total === 0 ? 'empty' : unscheduled === total ? 'unscheduled-only' : 'mixed';

  return { later, counts: { unscheduled, overdue, upcoming, total }, leanMode };
}

export type LeanOverviewKey =
  | 'briefing.leanOverview'
  | 'briefing.leanOverviewUnscheduled'
  | 'briefing.leanOverviewPending';

/**
 * 轻量概览用哪个文案键。
 *  · empty            → 「今天没有日程和待办 · 情报 N 条」（**只有真的没有 later 才允许**）
 *  · unscheduled-only → 「今天没有日程 · K 项待办未排期 · 情报 N 条」
 *  · mixed            → 「今天没有日程 · 另有 K 项待办不在今天 · 情报 N 条」
 */
export function leanOverviewKey(mode: LeanMode): LeanOverviewKey {
  if (mode === 'unscheduled-only') return 'briefing.leanOverviewUnscheduled';
  if (mode === 'mixed') return 'briefing.leanOverviewPending';
  return 'briefing.leanOverview';
}

/** 与 leanOverviewKey 配套的参数（empty 只需要 n；其余需要 k 与 n） */
export function leanOverviewParams(model: LaterTodosModel, intelCount: number): Record<string, number> {
  if (model.leanMode === 'empty') return { n: intelCount };
  return { k: model.counts.total, n: intelCount };
}

/**
 * 待办卡每行的口径文案键（null = 以后到期，沿用 formatEventTime 的日期显示）。
 *  · unscheduled → 「未排期」
 *  · overdue     → 「已逾期 · 原定 {date}」
 */
export function todoScopeKey(
  scope: LaterTodoScope
): 'briefing.todoUnscheduled' | 'briefing.todoOverdueOn' | null {
  if (scope === 'unscheduled') return 'briefing.todoUnscheduled';
  if (scope === 'overdue') return 'briefing.todoOverdueOn';
  return null;
}
