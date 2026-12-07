/**
 * 条目级合并（2026-11-29，G14「用户云数据冲突」）。
 *
 * 【为什么需要这个文件】
 * 跨设备同步此前是**整键 LWW**（per-key last-writer-wins）：云端某个键的 client_ts 更新，
 * 就把本机这个键**整个**覆盖掉。后果是「条目级丢失」——
 *   · 手机上新增了一笔记账，平板上新增了另一笔 ⇒ 平板拉取后，**手机那笔整条消失**；
 *   · 换设备后「我明明记过这一笔」却查无此账，用户只能理解为「云同步把我的数据吃了」。
 *
 * 【为什么不用现成库】
 * 调研结论（2026-11-28，已核实，不要重新调研）：
 *   · 主流做法是 HULC（混合唯一逻辑时钟）+ 条目级 LWW（actualbudget/actual）；
 *   · 但**没有** MIT/Apache/BSD 许可 + 小体积 + 小程序可用的条目级合并库：
 *     yjs 293KB 在微信小程序加载即崩，automerge/loro 是 3.5~4MB 的 WASM；
 *   · Signal 那种「整库 DROP 替换」是反面教材。
 * ⇒ **零依赖自研**，只借鉴算法思想：条目自带 updatedAt + 逐条 LWW + 条目级墓碑 + 计数型特例。
 *
 * 【为什么不做三方合并（base/local/remote）】
 * 晨报的 `cloud-sync-confirm` **只存哈希不存值**（cloudSync.ts 的 confirm 表），
 * 拿不到 base ⇒ 三方合并不可行 ⇒ 只能走「条目自带 updatedAt」这条路。
 *
 * 【纯函数契约】
 * 本文件**零 IO、零 Taro 依赖**（不 import @tarojs/taro、不读写 storage、不碰 Date.now），
 * 因此门禁可以编译后在 vm 里直接求值跑断言（.tools/verify-merge-items.mjs）。
 * 时间戳一律由调用方注入（opts.now），合并结果**可复现**。
 */
import { classifyItem } from './syncConflict';

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

/** 条目 id 的默认字段名 */
export const ITEM_ID_FIELD = 'id';
/** 条目更新时间的默认字段名 */
export const ITEM_TIME_FIELD = 'updatedAt';
/** 条目墓碑字段名（删除标记） */
export const ITEM_DELETED_FIELD = 'deletedAt';

/** 取条目的 id：字符串条目本身即 id；对象条目取 idField 字段。 */
export function itemIdOf(item: unknown, idField: string = ITEM_ID_FIELD): string | undefined {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return undefined;
  const v = (item as Record<string, unknown>)[idField];
  return typeof v === 'string' && v ? v : undefined;
}

/** 是否是**条目级墓碑**（删除标记：{ id, deletedAt }）。 */
export function isTombstone(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const d = (item as Record<string, unknown>)[ITEM_DELETED_FIELD];
  return typeof d === 'number' && Number.isFinite(d) && d > 0;
}

/**
 * 时间戳归一化：number 直接用；ISO 串按 Date.parse 解（学习进度用 ISO，
 * 记账/收藏用 epoch ms —— 两种都要能比）。
 * 解不出来 ⇒ undefined（**「未知」**，不是 0：0 会被误当成"1970 年"从而判成最旧）。
 */
export function toEpoch(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

/** 深比较（键序无关）。用于「内容是否真的不同」的判定。 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === 'object') {
    const ao = a as Record<string, unknown>;
    const bo = b as Record<string, unknown>;
    const ak = Object.keys(ao).sort();
    const bk = Object.keys(bo).sort();
    if (ak.length !== bk.length) return false;
    for (let i = 0; i < ak.length; i++) if (ak[i] !== bk[i]) return false;
    for (const k of ak) if (!deepEqual(ao[k], bo[k])) return false;
    return true;
  }
  return false;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/* ------------------------------------------------------------------ *
 * 合并结果
 * ------------------------------------------------------------------ */

/** 冲突原因 */
export type MergeConflictReason =
  /** 两端时间戳相同：无法判定谁更新 */
  | 'same-time'
  /** 至少一端没有时间戳（老数据）：无法判定谁更新 */
  | 'unknown-time'
  /** 设备时钟与服务端偏差过大：时间戳整体不可信 */
  | 'time-unreliable';

/** 一个**条目级**冲突（同 id，两端内容不同且无法判定谁更新） */
export interface MergeConflict {
  /**
   * 冲突条目的定位串：顶层数组就是条目 id；嵌套字段用 '#' 连接
   * （如 `events#evt-1`、`words#w_abc`）。resolveSyncConflicts 靠它把裁决结果写回正确的位置。
   */
  itemId: string;
  /** 本机版本（已按计数型字段取大后的结果） */
  local: unknown;
  /** 云端版本（已按计数型字段取大后的结果） */
  remote: unknown;
  /** 冲突原因 */
  reason: MergeConflictReason;
  /** 本机条目时间戳（未知则 undefined） */
  localTs?: number;
  /** 云端条目时间戳（未知则 undefined） */
  remoteTs?: number;
}

/** 合并选项 */
export interface MergeOptions {
  /** 条目 id 字段名（默认 'id'） */
  idField?: string;
  /** 条目时间戳字段名（默认 'updatedAt'） */
  timeField?: string;
  /**
   * 计数型字段：这些字段是**累计计数**（如题库的 attempts/correctCount/wrongCount），
   * 不是「最后一次写入的快照」⇒ 合并时**取大**，绝不能按时间戳 LWW。
   * 原因：时间戳新的一方可能只是没包含另一端的历史计数，按 LWW 会把累计值**倒退**。
   */
  countFields?: string[];
  /**
   * 计数型字段的合并口径（2026-11-29 审计 P1-6）：
   *  · 'max'（默认，历史行为）：逐字段取大。**改前题库进度用的就是这个**，
   *    两端各答同一题（手机 attempts=3/correct=3，平板 attempts=2/wrong=2）时
   *    合并出 attempts=3、correct=3、wrong=2 ⇒ correct+wrong(5) > attempts(3)
   *    ⇒ 正确率恒 100%、两端的错题被抹掉。
   *  · 'sum'：**可加**。两端互不包含（各有各的贡献）时相加；
   *    一端是另一端的**子集**（同一台设备的历史前缀）时取超集，**不相加**
   *    （否则同一批记录会被数两遍）。
   *    两种情形下 `correctCount + wrongCount === attempts` 都成立。
   */
  countMode?: 'max' | 'sum';
  /**
   * 并集型字段：这些字段是**集合**（如课程进度里已掌握的词 id 列表），
   * 合并时取**并集**而不是整值 LWW —— 否则另一端新掌握的词会被整份覆盖掉。
   */
  unionFields?: string[];
  /** 无法判定时的默认保留哪边（默认 'local'：本机值是用户眼前看到的，不该被静默换掉） */
  prefer?: 'local' | 'remote';
  /** 时间戳整体不可信（设备时钟偏差过大）⇒ 一律判冲突，不静默覆盖 */
  timeUnreliable?: boolean;
}

/** 数组型合并结果 */
export interface MergeResult<T> {
  /** 合并后的数组（含墓碑条目 —— 墓碑要留着才能把「已删除」传回另一端） */
  merged: T[];
  /** 条目级冲突：**不静默丢弃**，交用户裁决 */
  conflicts: MergeConflict[];
}

/* ------------------------------------------------------------------ *
 * 核心：按 id 合并两个数组
 * ------------------------------------------------------------------ */

/**
 * 计数型字段取大（累计计数不能倒退）。
 * 只在两边都有该字段时才写回；返回原对象表示无需改动（便于调用方判断「有没有变」）。
 */
function applyCounters<T>(base: T, other: T, countFields: string[] | undefined): T {
  if (!countFields || countFields.length === 0) return base;
  const b = base as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  if (!b || typeof b !== 'object') return base;
  let changed = false;
  const out: Record<string, unknown> = { ...b };
  for (const f of countFields) {
    const bv = typeof b[f] === 'number' && Number.isFinite(b[f]) ? (b[f] as number) : undefined;
    const ov = typeof o?.[f] === 'number' && Number.isFinite(o[f] as number) ? (o[f] as number) : undefined;
    if (bv === undefined && ov === undefined) continue;
    const max = Math.max(bv ?? 0, ov ?? 0);
    if (bv !== max) {
      out[f] = max;
      changed = true;
    }
  }
  return (changed ? (out as T) : base);
}

/** 取计数型字段的数值（缺失 / 非有限数按 0 算） */
function countValue(src: Record<string, unknown> | undefined, field: string): number {
  const v = src?.[field];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * 计数型字段**可加**合并（2026-11-29 审计 P1-6）。
 *
 * 改前是什么行为：题库进度走 applyCounters 的「逐字段取大」——
 * 两端各答同一题（手机 attempts=3/correct=3，平板 attempts=2/wrong=2）时
 * 合并出 attempts=3、correct=3、wrong=2 ⇒ **correct+wrong(5) > attempts(3)**，
 * 正确率恒 100%，平板那两道错题被抹掉。
 *
 * 改后：
 *  · 一端是另一端的**子集**（同一台设备的更早历史）⇒ 取超集，**不相加**
 *    （否则同一批记录被数两遍：手机把自己的 3 次又加了一遍）；
 *  · 两端**互不包含**（各有各的贡献）⇒ 相加。
 * 两种情形都保证 `correctCount + wrongCount === attempts`（各端自身一致时）。
 */
function applyCounterSum<T>(base: T, other: T, countFields: string[]): T {
  const b = base as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  if (!b || typeof b !== 'object') return base;
  const baseIsSubsetOfOther = countFields.every((f) => countValue(b, f) <= countValue(o, f));
  const otherIsSubsetOfBase = countFields.every((f) => countValue(o, f) <= countValue(b, f));
  let changed = false;
  const out: Record<string, unknown> = { ...b };
  for (const f of countFields) {
    const bv = countValue(b, f);
    const ov = countValue(o, f);
    let next: number;
    if (baseIsSubsetOfOther) next = ov;
    else if (otherIsSubsetOfBase) next = bv;
    else next = bv + ov;
    if (bv !== next) {
      out[f] = next;
      changed = true;
    }
  }
  return (changed ? (out as T) : base);
}

/** 按口径分派计数型字段的合并 */
function mergeCounters<T>(
  base: T,
  other: T,
  countFields: string[] | undefined,
  mode: 'max' | 'sum' | undefined
): T {
  if (!countFields || countFields.length === 0) return base;
  return mode === 'sum' ? applyCounterSum(base, other, countFields) : applyCounters(base, other, countFields);
}

/** 并集型字段取并集（去重，保持本机顺序优先） */
function applyUnions<T>(base: T, other: T, unionFields: string[] | undefined): T {
  if (!unionFields || unionFields.length === 0) return base;
  const b = base as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  if (!b || typeof b !== 'object') return base;
  let changed = false;
  const out: Record<string, unknown> = { ...b };
  for (const f of unionFields) {
    const bv = Array.isArray(b[f]) ? (b[f] as unknown[]) : undefined;
    const ov = Array.isArray(o?.[f]) ? (o?.[f] as unknown[]) : undefined;
    if (!bv && !ov) continue;
    const merged: unknown[] = [];
    const seen = new Set<string>();
    for (const v of [...(bv ?? []), ...(ov ?? [])]) {
      const k = typeof v === 'string' ? `s:${v}` : `j:${JSON.stringify(v)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(v);
    }
    if (!bv || bv.length !== merged.length) changed = true;
    out[f] = merged;
  }
  return (changed ? (out as T) : base);
}

/** 合并单个条目对（两边都有同一个 id） */
function mergePair<T>(
  localItem: T,
  remoteItem: T,
  conflictId: string,
  opts: Required<Pick<MergeOptions, 'idField' | 'timeField'>> & MergeOptions
): { value: T; conflict?: MergeConflict } {
  const localDead = isTombstone(localItem);
  const remoteDead = isTombstone(remoteItem);

  // 墓碑胜过更新：条目 id 全局唯一，删除之后不会再用同一个 id 重建 ⇒
  // 「删除」一定比「更新」更晚发生，取删除不会误删别的东西。
  if (localDead && remoteDead) return { value: localItem };
  if (localDead) return { value: localItem };
  if (remoteDead) return { value: remoteItem };

  const lTime = toEpoch((localItem as unknown as Record<string, unknown>)[opts.timeField]);
  const rTime = toEpoch((remoteItem as unknown as Record<string, unknown>)[opts.timeField]);

  // 内容相同 ⇒ 没有实质冲突（计数/并集字段仍取大/取并集）
  if (deepEqual(localItem, remoteItem)) {
    const v = applyUnions(
      mergeCounters(localItem, remoteItem, opts.countFields, opts.countMode),
      remoteItem,
      opts.unionFields
    );
    return { value: v };
  }

  const outcome = classifyItem({
    localValue: localItem,
    remoteValue: remoteItem,
    localTs: lTime,
    remoteTs: rTime,
    timeUnreliable: opts.timeUnreliable
  });

  if (outcome === 'overwrite') {
    // 判定为「可覆盖」⇒ 取时间较新的一边（计数/并集字段另行取大/取并集）
    const newer = (lTime ?? 0) >= (rTime ?? 0) ? localItem : remoteItem;
    const older = newer === localItem ? remoteItem : localItem;
    return {
      value: applyUnions(
        mergeCounters(newer, older, opts.countFields, opts.countMode),
        older,
        opts.unionFields
      )
    };
  }

  // conflict / restore / skip 都落到这里：无法判定 ⇒ **不静默丢弃**，交给用户裁决。
  // 两个版本都按计数/并集口径预处理过，用户无论选哪边都不会丢掉累计计数。
  const localVariant = applyUnions(
    mergeCounters(localItem, remoteItem, opts.countFields, opts.countMode),
    remoteItem,
    opts.unionFields
  );
  const remoteVariant = applyUnions(
    mergeCounters(remoteItem, localItem, opts.countFields, opts.countMode),
    localItem,
    opts.unionFields
  );
  const keep = opts.prefer === 'remote' ? remoteVariant : localVariant;
  const reason: MergeConflictReason = opts.timeUnreliable
    ? 'time-unreliable'
    : lTime === undefined || rTime === undefined
      ? 'unknown-time'
      : 'same-time';
  return {
    value: keep,
    conflict: {
      itemId: conflictId,
      local: localVariant,
      remote: remoteVariant,
      reason,
      localTs: lTime,
      remoteTs: rTime
    }
  };
}

/**
 * 按条目 id 合并两个数组（核心算法）。
 *
 * 语义：
 *   · 只有一边有 ⇒ 直接收下（不丢任何一边）；
 *   · 两边都有且内容相同 ⇒ 无冲突；
 *   · 两边都有、内容不同、时间戳可判定 ⇒ 取新的一边（计数型字段取大）；
 *   · 两边都有、内容不同、**时间相同或无法判定** ⇒ 进 conflicts（**不静默丢弃**）；
 *   · 一边是墓碑 ⇒ **删除胜过更新**。
 */
export function mergeById<T>(
  local: T[] | undefined | null,
  remote: T[] | undefined | null,
  opts: MergeOptions = {},
  path: string[] = []
): MergeResult<T> {
  const idField = opts.idField ?? ITEM_ID_FIELD;
  const timeField = opts.timeField ?? ITEM_TIME_FIELD;
  const mergedOpts = { ...opts, idField, timeField };
  const lItems = Array.isArray(local) ? local : [];
  const rItems = Array.isArray(remote) ? remote : [];

  const lMap = new Map<string, T>();
  const lNoId: T[] = [];
  for (const it of lItems) {
    const id = itemIdOf(it, idField);
    if (id === undefined) {
      // 没有 id 的条目**不能丢**（丢 = 静默删数据）：原样带进合并结果
      lNoId.push(it);
      continue;
    }
    if (!lMap.has(id)) lMap.set(id, it);
  }
  const rMap = new Map<string, T>();
  const rNoId: T[] = [];
  for (const it of rItems) {
    const id = itemIdOf(it, idField);
    if (id === undefined) {
      rNoId.push(it);
      continue;
    }
    if (!rMap.has(id)) rMap.set(id, it);
  }

  const merged: T[] = [];
  const conflicts: MergeConflict[] = [];
  const conflictId = (id: string) => (path.length ? `${path.join('#')}#${id}` : id);

  for (const [id, lItem] of lMap) {
    const rItem = rMap.get(id);
    if (rItem === undefined) {
      merged.push(lItem);
      continue;
    }
    const res = mergePair(lItem, rItem, conflictId(id), mergedOpts);
    merged.push(res.value);
    if (res.conflict) conflicts.push(res.conflict);
  }
  for (const [id, rItem] of rMap) {
    if (lMap.has(id)) continue;
    merged.push(rItem); // 只有云端有 ⇒ 收下（含墓碑：删除也要传回去）
  }
  // 没有 id 的条目：原样保留（宁可重复，也不能静默丢数据）
  merged.push(...lNoId, ...rNoId);
  return { merged, conflicts };
}

/**
 * map 型合并（Record<id, item>）：键取并集，同键按值 LWW。
 * 比数组更简单：不需要 id 字段，键本身就是 id。
 */
export function mergeMap<T>(
  local: Record<string, T> | undefined | null,
  remote: Record<string, T> | undefined | null,
  opts: MergeOptions = {},
  path: string[] = []
): { merged: Record<string, T>; conflicts: MergeConflict[] } {
  const idField = opts.idField ?? ITEM_ID_FIELD;
  const timeField = opts.timeField ?? ITEM_TIME_FIELD;
  const mergedOpts = { ...opts, idField, timeField };
  const lRec = isPlainObject(local) ? local : {};
  const rRec = isPlainObject(remote) ? remote : {};
  const out: Record<string, T> = {};
  const conflicts: MergeConflict[] = [];
  const keys = new Set([...Object.keys(lRec), ...Object.keys(rRec)]);
  const conflictId = (id: string) => (path.length ? `${path.join('#')}#${id}` : id);

  for (const k of keys) {
    const lItem = lRec[k];
    const rItem = rRec[k];
    if (lItem === undefined) {
      out[k] = rItem as T;
      continue;
    }
    if (rItem === undefined) {
      out[k] = lItem;
      continue;
    }
    const res = mergePair(lItem, rItem, conflictId(k), mergedOpts);
    out[k] = res.value;
    if (res.conflict) conflicts.push(res.conflict);
  }
  return { merged: out, conflicts };
}

/* ------------------------------------------------------------------ *
 * 按「形状规格」合并（一个键可能是数组 / map / 嵌套对象）
 * ------------------------------------------------------------------ */

/** 集合字段的形状 */
export type MergeSpec =
  /** 数组：按 id 合并条目 */
  | { kind: 'array'; idField?: string; timeField?: string; countFields?: string[]; countMode?: 'max' | 'sum'; unionFields?: string[] }
  /** map：键取并集 + 值 LWW */
  | { kind: 'map'; timeField?: string; countFields?: string[]; countMode?: 'max' | 'sum'; unionFields?: string[] }
  /** 集合（set）：同 id 只保留信息更全的那份，不产生冲突（如打卡日期列表） */
  | { kind: 'set'; idField?: string }
  /** 嵌套对象：逐字段按各自的形状合并 */
  | { kind: 'object'; fields: Record<string, MergeSpec> }
  /** 标量：整体取本机值（本机没有才取云端值） */
  | { kind: 'scalar' }
  /** 计数器：取大（如累计经验 xp） */
  | { kind: 'counter' }
  /** 计数 map：逐键取大（如练习最高分） */
  | { kind: 'counterMap' };

/** 按形状规格合并任意值（返回合并结果 + 条目级冲突） */
export function mergeBySpec(
  local: unknown,
  remote: unknown,
  spec: MergeSpec,
  opts: MergeOptions = {},
  path: string[] = []
): { merged: unknown; conflicts: MergeConflict[] } {
  switch (spec.kind) {
    case 'array': {
      const r = mergeById(
        Array.isArray(local) ? local : [],
        Array.isArray(remote) ? remote : [],
        {
          ...opts,
          idField: spec.idField,
          timeField: spec.timeField,
          countFields: spec.countFields,
          countMode: spec.countMode,
          unionFields: spec.unionFields
        },
        path
      );
      return { merged: r.merged, conflicts: r.conflicts };
    }
    case 'map': {
      const r = mergeMap(
        isPlainObject(local) ? local : {},
        isPlainObject(remote) ? remote : {},
        {
          ...opts,
          timeField: spec.timeField,
          countFields: spec.countFields,
          countMode: spec.countMode,
          unionFields: spec.unionFields
        },
        path
      );
      return { merged: r.merged, conflicts: r.conflicts };
    }
    case 'set': {
      // 同 id：留信息更全的那份（对象 > 纯字符串）；不产生冲突（集合本来就允许重复语义）
      const lArr = Array.isArray(local) ? local : [];
      const rArr = Array.isArray(remote) ? remote : [];
      const idField = spec.idField ?? ITEM_ID_FIELD;
      const out: unknown[] = [];
      const seen = new Map<string, unknown>();
      for (const it of [...lArr, ...rArr]) {
        const id = itemIdOf(it, idField);
        if (id === undefined) {
          out.push(it);
          continue;
        }
        const prev = seen.get(id);
        if (prev === undefined) {
          seen.set(id, it);
          out.push(it);
        } else if (typeof prev !== 'object' && typeof it === 'object') {
          const idx = out.findIndex((x) => itemIdOf(x, idField) === id);
          if (idx >= 0) out[idx] = it;
          seen.set(id, it);
        }
      }
      return { merged: out, conflicts: [] };
    }
    case 'object': {
      const lObj = isPlainObject(local) ? local : {};
      const rObj = isPlainObject(remote) ? remote : {};
      const out: Record<string, unknown> = {};
      const conflicts: MergeConflict[] = [];
      const keys = new Set([...Object.keys(lObj), ...Object.keys(rObj)]);
      for (const k of keys) {
        const child = spec.fields[k];
        if (!child) {
          // 规格里没写的字段 ⇒ 本机有就本机优先（保守：不知道语义就不动它）
          out[k] = lObj[k] !== undefined ? lObj[k] : rObj[k];
          continue;
        }
        const res = mergeBySpec(lObj[k], rObj[k], child, opts, [...path, k]);
        out[k] = res.merged;
        conflicts.push(...res.conflicts);
      }
      return { merged: out, conflicts };
    }
    case 'counter': {
      const l = typeof local === 'number' && Number.isFinite(local) ? local : 0;
      const r = typeof remote === 'number' && Number.isFinite(remote) ? remote : 0;
      return { merged: Math.max(l, r), conflicts: [] };
    }
    case 'counterMap': {
      const lRec = isPlainObject(local) ? local : {};
      const rRec = isPlainObject(remote) ? remote : {};
      const out: Record<string, unknown> = {};
      for (const k of new Set([...Object.keys(lRec), ...Object.keys(rRec)])) {
        const lv = typeof lRec[k] === 'number' ? (lRec[k] as number) : 0;
        const rv = typeof rRec[k] === 'number' ? (rRec[k] as number) : 0;
        out[k] = Math.max(lv, rv);
      }
      return { merged: out, conflicts: [] };
    }
    case 'scalar':
    default: {
      return { merged: local !== undefined ? local : remote, conflicts: [] };
    }
  }
}

/* ------------------------------------------------------------------ *
 * 各同步键的形状规格（单一事实源）
 * ------------------------------------------------------------------ */

/**
 * 需要**条目级合并**的同步键及其形状。
 *
 * 为什么把规格放在纯模块里：合并口径必须能被门禁直接加载测（不许只能在浏览器里试），
 * 而且规格一旦分散在 service / data / page 三处，迟早会漂移成两套口径。
 *
 * 时间字段的选择依据：
 *   · 记账 / 收藏 / 日程 / 题库：写入时打的 `updatedAt`（epoch ms）；
 *   · 学习进度：课程进度用 `lastAt`（ISO 串）、词汇 SRS 用 `lastAt`（epoch ms）——
 *     toEpoch 两种都能解。
 */
export const SYNC_MERGE_SPECS: Record<string, MergeSpec> = {
  // 记账：条目有稳定 id（lg-xxx）
  ledgerEntries: { kind: 'array', idField: 'id', timeField: 'updatedAt' },
  // 收藏：条目有稳定 id（col-时间戳-随机）
  collectionStore: { kind: 'array', idField: 'id', timeField: 'updatedAt' },
  // ⚠️ `ledger-categories` 刻意**不**走条目级合并：分类没有时间戳、没有墓碑，
  //   按条目合并后「在 A 端删掉的分类会在 B 端复活」（并集语义把删除抹掉了）。
  //   分类改动频率极低 ⇒ 维持整键 LWW（与本次改动前一致），不引入新风险。
  // 日程/待办：对象型键 ⇒ 嵌套一层合并
  dailyPlanStore: {
    kind: 'object',
    fields: {
      events: { kind: 'array', idField: 'id', timeField: 'updatedAt' },
      todos: { kind: 'array', idField: 'id', timeField: 'updatedAt' }
    }
  },
  // 学习进度：对象型键。progress/words 是 map 型（键取并集 + 值 LWW），
  // streak.days 是集合（打卡日期并集），xp 是累计计数（取大）。
  // ⚠️ 每日新词/复习配额（dailyNewCount / dailyReviewCount）**刻意不进规格**：
  //   配额是**设备本地**的一天额度（每台设备各记各的），跨端相加会凭空翻倍。
  //   不写进规格 ⇒ 合并时走「本机有就本机优先」，不会被云端值覆盖。
  learnStore: {
    kind: 'object',
    fields: {
      progress: { kind: 'map', timeField: 'lastAt', unionFields: ['learned', 'forgotten'] },
      words: { kind: 'map', timeField: 'lastAt' },
      drill: { kind: 'counterMap' },
      streak: {
        kind: 'object',
        fields: {
          days: { kind: 'set', idField: 'date' },
          freeze: {
            kind: 'object',
            fields: {
              cards: { kind: 'scalar' },
              granted: { kind: 'counter' },
              usedDates: { kind: 'set' }
            }
          },
          makeup: {
            kind: 'object',
            fields: {
              month: { kind: 'scalar' },
              used: { kind: 'counter' },
              dates: { kind: 'set' }
            }
          }
        }
      },
      activeLang: { kind: 'scalar' },
      track: { kind: 'scalar' },
      xp: { kind: 'counter' }
    }
  },
  // 题库（2026-11-29 接入跨设备同步）：题目有稳定 id 与 updatedAt
  questionBank: {
    kind: 'object',
    fields: {
      version: { kind: 'scalar' },
      questions: { kind: 'array', idField: 'id', timeField: 'updatedAt' }
    }
  },
  // 题库进度：**累计计数**（attempts/correctCount/wrongCount）。
  // ★ 2026-11-29 审计 P1-6：口径从「逐字段取大」改成**可加**（countMode: 'sum'）。
  // 改前是什么行为：手机 attempts=3/correct=3，平板 attempts=2/wrong=2 ⇒
  // 取大得 attempts=3、correct=3、wrong=2 ⇒ **correct+wrong(5) > attempts(3)**，
  // 正确率恒 100%、平板那两道错题被抹掉。
  // 改后：两端互不包含时相加（5/3/2 ⇒ 3+2=5 ✓）；一端是另一端子集时取超集（不相加，
  // 免得同一台设备把自己的历史再数一遍）。
  questionBankProgress: {
    kind: 'object',
    fields: {
      version: { kind: 'scalar' },
      entries: {
        kind: 'array',
        idField: 'questionId',
        timeField: 'lastAnsweredAt',
        countFields: ['attempts', 'correctCount', 'wrongCount'],
        countMode: 'sum'
      }
    }
  }
};

/** 该键是否走条目级合并 */
export function hasMergeSpec(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(SYNC_MERGE_SPECS, key);
}

/* ------------------------------------------------------------------ *
 * 裁决回写：把「采用云端」的那一条写回正确的位置
 * ------------------------------------------------------------------ */

/**
 * 用新值替换冲突条目（按冲突定位串回到它在结构里的位置）。
 * 裁决「采用云端」时调用：只替换**那一条**，其余条目保持合并后的结果。
 */
export function applyItemOverride(root: unknown, spec: MergeSpec, conflictId: string, newItem: unknown): unknown {
  const segs = String(conflictId).split('#');
  const itemId = segs.pop() ?? '';
  return overrideAt(root, spec, segs, itemId, newItem);
}

function overrideAt(value: unknown, spec: MergeSpec, path: string[], itemId: string, newItem: unknown): unknown {
  if (path.length === 0) {
    if (spec.kind === 'array') {
      const arr = Array.isArray(value) ? value.slice() : [];
      const idx = arr.findIndex((it) => itemIdOf(it, spec.idField ?? ITEM_ID_FIELD) === itemId);
      if (idx < 0) return arr;
      arr[idx] = newItem;
      return arr;
    }
    if (spec.kind === 'map' || spec.kind === 'set' || spec.kind === 'counterMap') {
      const rec = isPlainObject(value) ? value : {};
      return { ...rec, [itemId]: newItem };
    }
    return value;
  }
  if (spec.kind !== 'object') return value;
  const field = path[0];
  const child = spec.fields[field];
  if (!child) return value;
  const obj = isPlainObject(value) ? value : {};
  return { ...obj, [field]: overrideAt(obj[field], child, path.slice(1), itemId, newItem) };
}

/* ------------------------------------------------------------------ *
 * 保险箱导入：合并 + 逐键报告（2026-11-29，G14 ③）
 * ------------------------------------------------------------------ */

/** 导入时每个键的处置 */
export type VaultImportAction =
  /** 集合型键：已按条目合并 */
  | 'merged'
  /** 标量/设置型键：已采用备份值 */
  | 'applied'
  /** 本机有更新：保留本机值，未覆盖 */
  | 'kept'
  /** 不在白名单：跳过 */
  | 'skipped'
  /** 写盘失败：未落库（必须如实计数，不许算进已恢复） */
  | 'failed';

/** 逐键报告的一行 */
export interface VaultImportReportItem {
  key: string;
  action: VaultImportAction;
  /** 给人看的一句话说明 */
  detail: string;
}

/** 导入计划 */
export interface VaultImportPlan {
  /** 要写回本机的值（键 → **合并后**的值）；不在这里的键一律不写 */
  values: Record<string, unknown>;
  /** 逐键报告 */
  report: VaultImportReportItem[];
  /** 条目级冲突（需要用户裁决） */
  conflicts: Array<MergeConflict & { key: string }>;
}

/** 深度合并两个对象：叶子取新（本地有更新时间戳就比时间戳，否则按「本机是否未动」） */
function deepMergeLeaves(
  local: Record<string, unknown>,
  backup: Record<string, unknown>,
  localUntouched: boolean
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...local };
  for (const [k, bv] of Object.entries(backup)) {
    const lv = out[k];
    if (isPlainObject(lv) && isPlainObject(bv)) {
      out[k] = deepMergeLeaves(lv, bv, localUntouched);
      continue;
    }
    if (lv === undefined || lv === null || lv === '') {
      out[k] = bv; // 本机这一格是空的 ⇒ 用备份填上
      continue;
    }
    // 叶子带更新时间戳 ⇒ 取新的一边
    const lt = toEpoch(isPlainObject(lv) ? lv[ITEM_TIME_FIELD] : undefined);
    const bt = toEpoch(isPlainObject(bv) ? bv[ITEM_TIME_FIELD] : undefined);
    if (lt !== undefined && bt !== undefined) {
      if (bt > lt) out[k] = bv;
      continue;
    }
    if (localUntouched) out[k] = bv; // 本机自上次同步以来没动过 ⇒ 采用备份值
  }
  return out;
}

/**
 * 保险箱导入的**合并计划**（纯函数，不落盘）。
 *
 * 语义抄 Bitwarden 的 ImportResult：**目标已存在 + 能导的都导了 + 逐条回报**。
 * 关键改动：**不再整键覆盖**（此前 `setStorageSync(k, accepted[k])` 会把本机该键整体替换，
 * 导一份旧备份就等于把本机较新的数据清掉）。
 *
 * 分派口径：
 *   · 集合型键（有 merge 规格）⇒ 条目级合并，冲突条目单独上报；
 *   · 对象型键 ⇒ 深度合并，叶子取新；
 *   · 标量/设置型键 ⇒ 「本机值更新则不覆盖；本机未动（自上次同步以来没改过）则采用备份值」。
 *
 * @param backup  备份里的键值（已过白名单）
 * @param locals  本机当前值（键 → 值；缺键表示本机没有）
 * @param untouched 判断「本机该键自上次同步以来是否未改动」的回调（键 → boolean）
 * @param specs   集合型键的形状规格（默认用 SYNC_MERGE_SPECS）
 */
export function planVaultImport(params: {
  backup: Record<string, unknown>;
  locals: Record<string, unknown>;
  untouched: (key: string) => boolean;
  specs?: Record<string, MergeSpec>;
}): VaultImportPlan {
  const specs = params.specs ?? SYNC_MERGE_SPECS;
  const values: Record<string, unknown> = {};
  const report: VaultImportReportItem[] = [];
  const conflicts: Array<MergeConflict & { key: string }> = [];

  for (const [key, backupValue] of Object.entries(params.backup || {})) {
    const localValue = params.locals[key];
    const spec = specs[key];
    // 本机这一格是空的 ⇒ 直接采用备份值（没有可合并的东西）
    const empty = localValue === undefined || localValue === null || localValue === '';
    if (empty) {
      values[key] = backupValue;
      report.push({ key, action: 'applied', detail: '本机为空，采用备份值' });
      continue;
    }
    if (spec) {
      const res = mergeBySpec(localValue, backupValue, spec);
      values[key] = res.merged;
      report.push({
        key,
        action: 'merged',
        detail: res.conflicts.length
          ? `按条目合并，${res.conflicts.length} 处冲突待裁决`
          : '按条目合并（两端内容都保留）'
      });
      for (const c of res.conflicts) conflicts.push({ ...c, key });
      continue;
    }
    if (isPlainObject(localValue) && isPlainObject(backupValue)) {
      values[key] = deepMergeLeaves(localValue, backupValue, params.untouched(key));
      report.push({ key, action: 'merged', detail: '对象型：按叶子合并' });
      continue;
    }
    if (params.untouched(key)) {
      values[key] = backupValue;
      report.push({ key, action: 'applied', detail: '本机自上次同步后未改动，采用备份值' });
      continue;
    }
    report.push({ key, action: 'kept', detail: '本机有更新，保留本机值（未覆盖）' });
  }

  return { values, report, conflicts };
}
