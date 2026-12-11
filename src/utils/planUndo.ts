/**
 * 排班方案批准后的撤销（2026-12-10 走查补）
 *
 * 问题：AI 排班 / 一键重排一按「全部批准」就成批写库，写完之后卡片直接消失 ——
 * 用户看不出「刚才到底改了几条」，也**没有任何回退入口**。日历页里唯一能补救的是
 * 逐条打开编辑面板改回去（每条 4 次点击 + 手打时间）。
 *
 * 这里只做一件事：把「刚写进去的这一批」改回批准前的样子。
 * - 原有日程（eventId 存在）：apiUpdateEvent 写回快照里的标题/时间/地点/备注；
 * - 新建日程（无 eventId）：在批准后的日程表里按「标题 + 开始时间 + 不在批准前快照里」
 *   找回 id，再 apiDeleteEvent 删掉。
 *
 * 失败必须如实报数：撤了 1 条、还剩 1 条不能说成成功（本项目的老毛病，见 AGENTS §8）。
 */
import { apiDeleteEvent, apiUpdateEvent } from '@/services/api';
import type { ScheduleEvent } from '@/types';
import type { PlanApplyEvent } from '@/utils/schedule';

export interface AppliedPlanSnapshot {
  /** 真正传给 apiApplyPlan 的条目 */
  events: PlanApplyEvent[];
  /** 批准**之前**的日程表：既用来写回原值，也用来判断「哪些条目是这次新建的」 */
  before: ScheduleEvent[];
}

export interface UndoResult {
  restored: number;
  removed: number;
  failed: number;
}

export async function undoAppliedPlan(
  snap: AppliedPlanSnapshot,
  current: ScheduleEvent[]
): Promise<UndoResult> {
  const before = Array.isArray(snap.before) ? snap.before : [];
  const beforeIds = new Set(before.map((e) => e && e.id).filter(Boolean) as string[]);
  const list = Array.isArray(current) ? current : [];
  const result: UndoResult = { restored: 0, removed: 0, failed: 0 };

  for (const ev of Array.isArray(snap.events) ? snap.events : []) {
    if (!ev) continue;
    if (ev.eventId) {
      const old = before.find((b) => b && b.id === ev.eventId);
      if (!old) {
        result.failed += 1;
        continue;
      }
      const res = await apiUpdateEvent({
        id: old.id,
        title: old.title,
        startTime: old.startTime,
        endTime: old.endTime,
        location: old.location,
        note: old.note
      });
      if (res.ok) result.restored += 1;
      else result.failed += 1;
      continue;
    }
    // 新建的：批准前不存在，所以「标题 + 开始时间」相同且 id 不在快照里的那条就是它
    const created = list.find(
      (e) => e && !beforeIds.has(e.id) && e.title === ev.title && e.startTime === ev.startTime
    );
    if (!created) {
      result.failed += 1;
      continue;
    }
    const res = await apiDeleteEvent(created.id);
    if (res.ok) result.removed += 1;
    else result.failed += 1;
  }

  return result;
}
