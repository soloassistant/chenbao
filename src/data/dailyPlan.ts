/** mock: dailyPlan —— 待办与日程的统一持久化存储（本地，真实数据不造演示 seed）
 *
 *  2026-11-29（G14 条目级合并）：数组里允许混着**墓碑**（删除标记 `{ id, deletedAt }`）。
 *  为什么：条目级合并是「两边取并集」，删除必须能随条目一起同步过去，
 *  否则在 A 端删掉的日程会在 B 端复活。读侧过滤墓碑（界面照常看不到），写侧保留它们。 */
import Taro from '@tarojs/taro';
import type { ScheduleEvent, TodoItem } from '../types';

const PLAN_KEY = 'dailyPlanStore';

export interface DailyPlan {
  events: ScheduleEvent[];
  todos: TodoItem[];
}

/** 生成唯一 id */
export function nextId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 是否是墓碑（删除标记） */
function isTombstone(item: unknown): boolean {
  return !!item && typeof item === 'object' && typeof (item as { deletedAt?: unknown }).deletedAt === 'number';
}

/** 取条目 id */
function idOf(item: unknown): string | undefined {
  if (!item || typeof item !== 'object') return undefined;
  const id = (item as { id?: unknown }).id;
  return typeof id === 'string' && id ? id : undefined;
}

/** 去掉 updatedAt 再比（只关心「内容有没有变」） */
function stripUpdatedAt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUpdatedAt);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>)) {
      if (k === 'updatedAt') continue;
      out[k] = stripUpdatedAt((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

/** 内容是否相同（忽略 updatedAt）。
 *  ⚠️ 这里**刻意不 import utils/mergeItems**：本文件被门禁（verify-todo-status / verify-calendar-edit）
 *  用 ts-node 直接 require，走的是 Node 的模块解析 ⇒ 对另一个 .ts 文件的**运行时** import
 *  会解析失败（Cannot find module '../utils/mergeItems'）。所以深比较就地实现一份（口径一致：
 *  对象键序无关）。 */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
    .join(',')}}`;
}

/** 内容是否相同（忽略 updatedAt） */
function sameContent(a: unknown, b: unknown): boolean {
  return canonical(stripUpdatedAt(a)) === canonical(stripUpdatedAt(b));
}

function tryParse(raw: unknown): DailyPlan {
  try {
    const obj = raw as Partial<DailyPlan>;
    return {
      // 墓碑不是条目：读侧一律过滤（界面不该看到「某条被删了」）
      events: Array.isArray(obj?.events)
        ? ((obj.events as unknown[]).filter((e) => !isTombstone(e)) as ScheduleEvent[])
        : [],
      todos: Array.isArray(obj?.todos)
        ? ((obj.todos as unknown[]).filter((t) => !isTombstone(t)) as TodoItem[])
        : []
    };
  } catch {
    return { events: [], todos: [] };
  }
}

/** 原始存储（含墓碑）—— 写路径要用它算「哪几条被删了」 */
function readRawPlan(): { events: unknown[]; todos: unknown[] } {
  try {
    const raw = Taro.getStorageSync(PLAN_KEY) as { events?: unknown[]; todos?: unknown[] } | '';
    if (!raw || typeof raw !== 'object') return { events: [], todos: [] };
    return {
      events: Array.isArray(raw.events) ? raw.events : [],
      todos: Array.isArray(raw.todos) ? raw.todos : []
    };
  } catch {
    return { events: [], todos: [] };
  }
}

export function readPlan(): DailyPlan {
  try {
    const raw = Taro.getStorageSync(PLAN_KEY);
    return tryParse(raw);
  } catch (err) {
    console.warn('[mock:dailyPlan] read failed:', err);
    return { events: [], todos: [] };
  }
}

/**
 * 写入日程/待办。
 *
 * 2026-11-29（G14）新增两件事：
 *   ① **给条目打时间戳**：改动过的条目 updatedAt 刷新（没改的保持原值）——
 *      条目级合并靠它判「谁更新」；没有它就只能整键 LWW（另一台设备加一条日程，本机全没了）。
 *   ② **给被删掉的条目留墓碑**：本次写入里消失的条目写成 `{ id, deletedAt }` 留在数组里 ——
 *      删除这一事实必须能同步过去，否则另一端会把它复活。
 *      读侧（readPlan）过滤墓碑 ⇒ 界面完全不受影响。
 */
export function writePlan(plan: DailyPlan): boolean {
  try {
    const prev = readRawPlan();
    Taro.setStorageSync(PLAN_KEY, {
      events: mergeRecords(prev.events, plan.events ?? []),
      todos: mergeRecords(prev.todos, plan.todos ?? [])
    });
    // 2026-12-07 B3：写盘结果必须回给调用方。此前本函数吞掉异常，
    // 旅行页/收件箱在写入失败时仍然弹「已写入日历」—— 假成功比报错更伤信任。
    // 回读校验一次：setStorageSync 在某些实现下不抛错但也没落盘。
    // 逐 id 比对（墓碑不算条目），不能只比长度 —— 删空时长度比较会给出假阳性。
    const back = Taro.getStorageSync(PLAN_KEY) as { events?: unknown[] } | '';
    if (!back || typeof back !== 'object') return false;
    const backIds = new Set(
      (Array.isArray(back.events) ? back.events : [])
        .filter((e) => !isTombstone(e))
        .map((e) => idOf(e))
        .filter((id): id is string => !!id)
    );
    const wantIds = (plan.events ?? []).map((e) => e.id).filter((id): id is string => !!id);
    if (wantIds.length !== backIds.size) return false;
    return wantIds.every((id) => backIds.has(id));
  } catch (err) {
    console.error('[mock:dailyPlan] write failed:', err);
    return false;
  }
}

/**
 * 把「本次写入」与「上次落盘」对齐：
 *   · 内容变过的条目 → 刷新 updatedAt；没变过的 → 保持原 updatedAt（否则每次读+写都会刷时间戳，
 *     让「谁更新」失去意义，两台设备会互相认为自己是新的）；
 *   · 上次有、这次没有的条目 → 写成墓碑；
 *   · 上次的墓碑 → 继续保留（除非该 id 又出现了）。
 */
function mergeRecords(prev: unknown[], next: Array<ScheduleEvent | TodoItem>): unknown[] {
  const prevById = new Map<string, unknown>();
  for (const p of prev) {
    const id = idOf(p);
    if (id && !isTombstone(p)) prevById.set(id, p);
  }
  const out: unknown[] = [];
  const keptIds = new Set<string>();
  for (const item of next) {
    const id = idOf(item);
    if (id) keptIds.add(id);
    const old = id ? prevById.get(id) : undefined;
    const changed = old === undefined || !sameContent(old, item);
    const oldTs = old && typeof old === 'object' ? (old as { updatedAt?: number }).updatedAt : undefined;
    out.push({
      ...item,
      updatedAt: changed ? Date.now() : oldTs ?? (item as { updatedAt?: number }).updatedAt ?? Date.now()
    });
  }
  // 墓碑：上次落盘里有、这次没了 ⇒ 记一条删除
  for (const p of prev) {
    const id = idOf(p);
    if (!id || keptIds.has(id)) continue;
    out.push(isTombstone(p) ? p : { id, deletedAt: Date.now() });
  }
  return out;
}

/** 排班方案写入本机（H5 唯一真实落库路径）。
 *  返回 saved 是**回读校验后**的真实条数：writePlan 会吞 storage 异常，
 *  不回读就宣称成功等于假成功。 */
export function applyPlanLocally(
  events: Array<{ eventId?: string; title: string; startTime: string; endTime?: string }>
): { saved: number; ids: string[]; ok: boolean } {
  const list = Array.isArray(events) ? events.filter((e) => e && e.title && e.startTime) : [];
  if (list.length === 0) return { saved: 0, ids: [], ok: false };

  const ids: string[] = [];
  // 先做改期：updateEvent 自己读改写 storage；若此时还用旧快照 writePlan 会把它覆盖回去
  const adds: typeof list = [];
  for (const e of list) {
    if (e.eventId) {
      const r = updateEvent(e.eventId, { title: e.title, startTime: e.startTime, endTime: e.endTime ?? null });
      if (r.ok) ids.push(e.eventId);
    } else {
      adds.push(e);
    }
  }
  if (adds.length > 0) {
    const plan = readPlan();
    for (const e of adds) {
      const id = nextId('evt');
      plan.events.push({
        id,
        title: e.title,
        startTime: e.startTime,
        endTime: e.endTime,
        status: 'confirmed',
        source: 'ai',
        createTime: new Date().toISOString(),
        // 2026-11-29（G14）：新条目自带时间戳，跨设备合并才能判新旧
        updatedAt: Date.now()
      });
      ids.push(id);
    }
    writePlan(plan);
  }
  const persisted = readPlan();
  const ok = ids.length === list.length && ids.every((id) => persisted.events.some((ev) => ev.id === id));
  return { saved: ok ? ids.length : 0, ids: ok ? ids : [], ok };
}

/** 可编辑字段（undefined = 不改；空串/null = 清空该可选字段） */
export interface EventPatch {
  title?: string;
  startTime?: string;
  endTime?: string | null;
  location?: string | null;
  note?: string | null;
}

/**
 * 更新单条日程并**回读校验**是否真的落盘（与 setTodoStatus 同一理由：
 * writePlan 刻意吞掉 storage 异常，「写成功」和「写失败」返回值一样）。
 * 页面据此决定是否刷新视图：ok:false 时不得宣称「已保存」。
 */
export function updateEvent(id: string, patch: EventPatch): { ok: boolean; reason?: string } {
  const plan = readPlan();
  const hit = plan.events.find((e) => e.id === id);
  if (!hit) return { ok: false, reason: 'not_found' };

  if (patch.title !== undefined) hit.title = patch.title;
  if (patch.startTime !== undefined) hit.startTime = patch.startTime;
  if (patch.endTime !== undefined) {
    if (patch.endTime) hit.endTime = patch.endTime;
    else delete hit.endTime;
  }
  if (patch.location !== undefined) {
    if (patch.location) hit.location = patch.location;
    else delete hit.location;
  }
  if (patch.note !== undefined) {
    if (patch.note) hit.note = patch.note;
    else delete hit.note;
  }
  // 2026-11-29（G14）：改动即刷新条目时间戳（条目级合并凭据）
  hit.updatedAt = Date.now();
  writePlan(plan);

  const check = readPlan().events.find((e) => e.id === id);
  if (!check) return { ok: false, reason: 'not_persisted' };
  if (check.title !== hit.title || check.startTime !== hit.startTime) return { ok: false, reason: 'not_persisted' };
  if (patch.endTime !== undefined && (check.endTime || '') !== (hit.endTime || '')) {
    return { ok: false, reason: 'not_persisted' };
  }
  return { ok: true };
}

/**
 * 删除单条日程，并**回读校验**。
 *
 * 为什么必须回读：`writePlan` 吞掉 storage 异常（其他调用方依赖它不抛错），
 * 不回读就会把「没删掉」报成成功，用户回到列表还在。
 * 删除事实靠 `writePlan` 的条目级墓碑（`{ id, deletedAt }`）同步到其他设备 ——
 * 直接从数组移除即可，不要手工清洗墓碑（那会让别的设备把这条日程复活）。
 */
export function deleteEvent(id: string): { ok: boolean; reason?: string } {
  const plan = readPlan();
  if (!plan.events.some((e) => e.id === id)) return { ok: false, reason: 'not_found' };
  plan.events = plan.events.filter((e) => e.id !== id);
  writePlan(plan);
  // 回读口径：readPlan 已过滤墓碑，这里看不到才算真删掉
  if (readPlan().events.some((e) => e.id === id)) return { ok: false, reason: 'not_persisted' };
  return { ok: true };
}

/**
 * 确定性写入单条待办状态，并**回读校验**是否真的落盘。
 *
 * 为什么必须回读：`writePlan` 刻意吞掉 storage 异常（其他调用方依赖它不抛错），
 * 所以「写成功」和「写失败」的返回值一模一样 —— 不回读就还是静默失败。
 * 页面据此决定是否更新 UI：返回 ok:false 时不改勾选态，避免「假完成」。
 */
export function setTodoStatus(id: string, status: 'done' | 'confirmed'): { ok: boolean; reason?: string } {
  const plan = readPlan();
  const hit = plan.todos.find((td) => td.id === id);
  if (!hit) return { ok: false, reason: 'not_found' };
  // 幂等：已是目标状态不重复写
  if (hit.status === status) return { ok: true };

  hit.status = status;
  // 2026-11-29（G14）：改动即刷新条目时间戳（条目级合并凭据）
  hit.updatedAt = Date.now();
  writePlan(plan);

  const check = readPlan().todos.find((td) => td.id === id);
  if (!check || check.status !== status) return { ok: false, reason: 'not_persisted' };
  return { ok: true };
}
