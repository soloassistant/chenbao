/** mock: confirmItem —— 将收件箱确认的日程/待办/收藏写入统一存储，晨报与 AI 即时可见 */
import type { CollectionItem, ScheduleEvent, TodoItem } from '../types';
import { readPlan, writePlan, nextId } from './dailyPlan';
import { addCollection } from './collectionStore';
import getUsage from './getUsage';

export default function confirmItem(data?: {
  events?: Array<Omit<ScheduleEvent, 'id' | 'status' | 'createTime'>>;
  todos?: Array<Omit<TodoItem, 'id' | 'status' | 'createTime'>>;
  collection?: Omit<CollectionItem, 'id' | 'createTime'>;
}) {
  const plan = readPlan();
  /** 本次新增的条目 id：落库后据此回读校验，saved 只报「真的写进去了」的条数 */
  const newIds: string[] = [];

  (data?.events || []).forEach((evt) => {
    const id = nextId('evt');
    plan.events.push({ ...evt, id, status: 'confirmed' });
    newIds.push(id);
  });
  (data?.todos || []).forEach((todo) => {
    const id = nextId('todo');
    plan.todos.unshift({ ...todo, id, status: 'confirmed' });
    newIds.push(id);
  });

  // 收藏真实落库（此前被静默丢弃，收藏页只能看到 mock）
  //
  // 配额在此接入：`collectionQuota` 来自 usage 账本（H5 上目前是 mock 常量，
  // 真机走云函数 getUsage）。超限会由 addCollection 抛 `collection-quota-exceeded`，
  // 调用方据此提示用户 —— **不静默丢弃，也不假装成功**。
  let collectionSaved = 0;
  if (data?.collection && data.collection.title) {
    addCollection(data.collection, { quota: getUsage().collectionQuota });
    collectionSaved = 1;
  }

  if (newIds.length > 0) writePlan(plan);

  // 回读校验：writePlan 故意吞掉 storage 异常（其他调用方依赖它不抛错），
  // 不回读就会把「一个字都没写进去」报成 saved=N —— 调用方据此提示「已添加」，
  // 用户回列表却看不到（2026-12-03 日历快速添加实测到的假成功形态）。
  const persisted = readPlan();
  const persistedIds = new Set([...persisted.events, ...persisted.todos].map((row) => row.id));
  const saved = newIds.filter((id) => persistedIds.has(id)).length + collectionSaved;

  console.info('[mock:confirmItem] saved:', saved);
  return { saved };
}