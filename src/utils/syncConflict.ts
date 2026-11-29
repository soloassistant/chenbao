/**
 * 跨设备同步冲突判定（纯函数，2026-10-19）。
 *
 * 背景：cloudSync 的策略是 per-key「新者赢」—— 服务端只保留 clientTs 最新的版本，
 * 拉取时远端较新就覆盖本地。此前的盲区：**本机有尚未推送的修改**时，一次拉取会
 * 把它静默覆盖掉（用户在 A 设备改完没同步，在 B 设备登录一拉，A 的修改凭空消失，
 * 且没有任何提示）。本模块把「该不该覆盖」的判定抽成纯函数，供 cloudSync 调用。
 *
 * 核心概念：
 * - `confirmedHash`：某个 key **上次成功推送的值**的哈希（cloudSync 持久化在
 *   `cloud-sync-confirm`）。它回答唯一一个问题：「本地现在的值，相对上次推上去的变了没有」。
 * - 判定矩阵（remoteTs > metaTs，即远端确实更新时）：
 *   · 本地没有这个键                     → `restore`   直接落地，没什么可丢的
 *   · 本地值 == 上次推送的值（无新修改）  → `overwrite` 安全覆盖（旧版车上掉的那份已推走）
 *   · 本地值 != 上次推送的值（有新修改）  → `conflict`  **不覆盖任何一端**，交用户裁决
 *
 * 为什么哈希而不是直接比较值：确认表要落 localStorage，存整份值会让元数据与数据等量；
 * 且 JSONB 回包的对象键序与本地写入序不一定一致，故用**规范化序列化**后再哈希，
 * 「内容相同、键序不同」视为未修改，避免把正常同步误报成冲突。
 */

/** 待裁决的同步冲突（持久化在 localStorage，刷新页面不丢提示） */
export interface SyncConflict {
  /** 同步键（SYNC_KEYS 之一）。
   *  ⚠️ **条目级冲突也用所属的同步键**（不是拼出来的复合键）：
   *   ① `collectLocal` 按「键」跳过未裁决的键 —— 用复合键会让「这个键还有冲突没裁决」
   *      这层保护失效（未裁决的合并结果会被推上云，把云端那份覆盖掉）；
   *   ② UI 组件（SyncConflictHint）按 `sync.key.<键>` 取可读标签，复合键会显示成裸 id。
   *  同一条键上的**多个**条目冲突靠 `itemId` 区分（见 mergeConflicts 的去重口径）。 */
  key: string;
  /** 云端版本的写入时间（另一台设备的写入） */
  remoteTs: number;
  /** 云端版本的值快照（「采用云端」时落地用）。
   *  键级冲突 = 整键快照；**条目级冲突 = 那一条的云端版本**（裁决时只替换这一条）。 */
  remoteValue: unknown;
  /** 发现冲突时本机版本的写入时间 */
  localTs: number;
  /** 冲突记录时间（epoch ms） */
  at: number;
  /** 条目级冲突：冲突条目的定位串（顶层数组=条目 id；嵌套用 '#' 连接，如 `events#evt-1`）。
   *  undefined = 整键冲突（沿用旧语义）。 */
  itemId?: string;
  /** 条目级冲突：本机那一条的版本（裁决「保留本机」时用它核对，不覆盖别的条目） */
  localValue?: unknown;
}

/**
 * 规范化 JSON 序列化：对象键按字典序输出。
 * 只服务于哈希（值相等判定），不要求可读性；循环引用会抛错，由调用方的 try 兜底。
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/**
 * 值哈希：FNV-1a 32 位 + 输入长度前缀。
 * 长度前缀让「不同内容但同哈希串长」这类碰撞面再降一档；纯变更检测用途，
 * 不承担安全对抗，故不用 SHA 之类重算法（每次写入都要算，值可能上百条）。
 */
export function valueHash(value: unknown): string {
  let s: string;
  try {
    s = stableStringify(value);
  } catch {
    s = String(value); // 循环引用等极端情况：退化成 toString，至少不会抛
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

/** 拉取判定结果 */
export type PullOutcome =
  /** 远端不比本机已确认的新，跳过 */
  | 'skip'
  /** 本地没有这个键（或为空），直接采用远端 */
  | 'restore'
  /** 本地相对上次推送无新修改，安全覆盖 */
  | 'overwrite'
  /** 本地有未推送的新修改，双端冲突——不覆盖任何一端，交用户裁决 */
  | 'conflict';

export interface PullInput {
  /** 云端版本的 clientTs */
  remoteTs: number;
  /** 本机 meta 记录的该键时间（本地写入时间 / 上次同步确认时间） */
  metaTs: number;
  /** 解壳后的本地值；undefined = 本机没有这个键 */
  localValue: unknown;
  /** 该键上次成功推送的值哈希；undefined = 这个键从未推送过 */
  confirmedHash: string | undefined;
  /** 设备时钟相对服务端的偏差（毫秒，正数=设备快）；G12：偏差过大时不允许静默覆盖 */
  skewMs?: number;
}

/** 拉取判定（纯函数，矩阵见文件头注释） */
export function classifyPull(input: PullInput): PullOutcome {
  const remoteTs = Number(input.remoteTs) || 0;
  const metaTs = Number(input.metaTs) || 0;
  if (remoteTs <= metaTs) return 'skip';
  if (input.localValue === undefined) return 'restore';
  if (input.confirmedHash !== undefined && valueHash(input.localValue) === input.confirmedHash) {
    return 'overwrite';
  }
  return 'conflict';
}

/* ------------------------------------------------------------------ *
 * G12（2026-11-27）：冲突判定**不能只信写入设备的本地时钟**。
 *
 * 背景：`client_ts` 是**写入那台设备**的时钟。整条"新者赢"的判定都建立在它上面 ⇒
 * 一旦某台设备时钟被改、时区错、或 NTP 没同步：
 *   · 那台设备的写入永远"更新" ⇒ 另一台设备的修改会被**静默覆盖**（本地干净时走 overwrite，
 *     **连冲突提示都不出** ⇒ 用户的数据就这么没了）；
 *   · 反向更糟：时钟慢的设备写的真实新数据会被当成旧的 ⇒ 永久不生效。
 *
 * 处置：服务端写库时本来就有 `updated_at`（DEFAULT now()）⇒ 拿它当**服务端时间**，
 * 与该行自己的 `client_ts` 相减，就得到「这台设备的时钟相对服务端偏了多少」。
 * 偏差超过阈值 ⇒ "谁更新"不可信 ⇒ **不许静默覆盖**，一律降级成冲突交给用户裁决，
 * 同时如实告诉用户"你本机时间与服务端差 X 分钟，请先校准时间"。
 *
 * 只降级**破坏性**的判定（overwrite = 覆盖本机数据）：
 *   · 'restore'（本机没这个键 ⇒ 用远端填上）不破坏任何东西 ⇒ 照旧；
 *   · 'skip'（远端不比本地新）只是"没更新" ⇒ 照旧（最多是数据偏旧，不会丢）。
 */

/** 时钟偏差阈值：5 分钟。低于它可认为两台设备时钟基本一致（网络往返误差远小于此）。 */
export const CLOCK_SKEW_THRESHOLD_MS = 5 * 60 * 1000;

/** 一次写入的时间采样：客户端写的时间戳 + 服务端收到的时间戳 */
export interface ClockSample {
  clientTs: number;
  serverTs: number;
}

/**
 * 估计「设备时钟 − 服务端时钟」的偏差（毫秒，正数=设备快）。
 * 取**中位数**：一次拉取里可能有几行是异常值（网络抖动/并发写），中位数比均值抗离群。
 */
export function estimateClockSkew(samples: ClockSample[]): number {
  const diffs = (samples || [])
    .map((s) => Number(s && s.serverTs) - Number(s && s.clientTs))
    .filter((n) => Number.isFinite(n) && Math.abs(n) < 365 * 24 * 60 * 60 * 1000)
    .sort((a, b) => a - b);
  if (!diffs.length) return 0;
  const mid = Math.floor(diffs.length / 2);
  return diffs.length % 2 ? diffs[mid] : Math.round((diffs[mid - 1] + diffs[mid]) / 2);
}

/** 时钟偏差是否大到"不能信 client_ts 判新旧" */
export function isClockSkewed(skewMs: number | undefined, thresholdMs: number = CLOCK_SKEW_THRESHOLD_MS): boolean {
  const s = Number(skewMs);
  if (!Number.isFinite(s)) return false;
  return Math.abs(s) > thresholdMs;
}

/**
 * 带时钟偏差的拉取判定。
 * 与 classifyPull 的唯一差别：偏差过大时，**overwrite 降级为 conflict**（不覆盖本机数据，
 * 交给用户裁决）；restore / skip 语义不变。
 */
export function classifyPullWithSkew(
  input: PullInput & { skewMs?: number },
  thresholdMs: number = CLOCK_SKEW_THRESHOLD_MS
): PullOutcome {
  const outcome = classifyPull(input);
  if (outcome === 'overwrite' && isClockSkewed(input.skewMs, thresholdMs)) return 'conflict';
  return outcome;
}

/** 冲突列表合并：同 key 只保留**新记录**的一条（后到的本地写入时间更大）。
 *
 * 2026-11-29（G14 条目级合并）：去重口径从「key」升级为「key + 条目 id」——
 * 同一个键上可能同时存在**多条**条目级冲突（手机改了 A 条、平板改了 B 条），
 * 按 key 去重会把它们压成一条 ⇒ 另一条冲突被**静默丢弃**（正是这次要消灭的行为）。 */
export function mergeConflicts(existing: SyncConflict[], incoming: SyncConflict[]): SyncConflict[] {
  const dedupeKey = (c: SyncConflict) => `${c.key} ${c.itemId ?? ''}`;
  const byKey = new Map(existing.map((c) => [dedupeKey(c), c]));
  for (const c of incoming) {
    const prev = byKey.get(dedupeKey(c));
    if (!prev || (Number(c.localTs) || 0) >= (Number(prev.localTs) || 0)) byKey.set(dedupeKey(c), c);
  }
  return Array.from(byKey.values());
}

/** 从冲突列表移除指定 key（裁决完成后调用）。
 *  条目级冲突的 key 与所属同步键相同 ⇒ 整键裁决会一并清掉该键下的条目冲突。 */
export function withoutConflicts(list: SyncConflict[], keys: string[]): SyncConflict[] {
  const drop = new Set(keys);
  return list.filter((c) => !drop.has(c.key));
}

/* ------------------------------------------------------------------ *
 * 条目级判定（2026-11-29，G14）
 *
 * 【为什么要把上面的矩阵下沉到条目级】
 * 整键判定回答的是「这个**键**能不能被云端覆盖」；但集合型键（记账条目 / 收藏 /
 * 日程 / 学习进度 / 题库）真正的语义是「**这一条**能不能被覆盖」。
 * 用整键判定去管集合 ⇒ 在别的设备加一条账，本机这一整份账就被换掉（条目级丢失）。
 * ⇒ 判定必须能落到单条上：同 id 的两条，谁新取谁；判不出来就进冲突队列。
 * ------------------------------------------------------------------ */

/** 条目级判定结果（与整键判定同一套语义，只是作用在一条上） */
export type ItemOutcome =
  /** 云端这条不必管（本地没有 / 内容相同 / 只有本地有） */
  | 'skip'
  /** 本机没有这一条 ⇒ 直接收下云端的 */
  | 'restore'
  /** 时间可判定 ⇒ 取新的一边（内容相同也走这里：写回的值一样） */
  | 'overwrite'
  /** 判不出来（时间相同 / 缺时间戳 / 时钟不可信）⇒ 交用户裁决，不静默覆盖 */
  | 'conflict';

export interface ItemInput {
  /** 本机那一条；undefined = 本机没有这一条 */
  localValue: unknown;
  /** 云端那一条；undefined = 云端没有这一条 */
  remoteValue: unknown;
  /** 本机条目的更新时间（epoch ms）；undefined = 未知（老数据没有时间戳） */
  localTs?: number;
  /** 云端条目的更新时间（epoch ms）；undefined = 未知 */
  remoteTs?: number;
  /** 时间戳整体不可信（设备时钟与服务端偏差过大）⇒ 一律判冲突 */
  timeUnreliable?: boolean;
}

/**
 * 条目级判定（纯函数）。
 *
 * 矩阵：
 *   · 本机没有这条            → `restore`（收下云端的）
 *   · 云端没有这条 / 内容相同 → `skip`（不用动）
 *   · 两边时间都已知且不等    → `overwrite`（取新的一边）
 *   · 时间相同 / 缺时间戳     → `conflict`（**不静默覆盖**，交用户裁决）
 *   · 时钟不可信              → `conflict`（同 G12：不可信的"谁更新"不许当依据）
 *
 * 与整键判定的关键差别：整键判定有 confirmedHash（本地是否改过）这一层，
 * 条目级没有 —— 条目自带 updatedAt 就是它的时间凭据；缺时间戳的老数据按「未知」处理，
 * **不因为缺字段就整键覆盖**（那正是本次要修的丢数据路径）。
 */
export function classifyItem(input: ItemInput): ItemOutcome {
  if (input.remoteValue === undefined) return 'skip';
  if (input.localValue === undefined) return 'restore';
  if (stableStringify(input.localValue) === stableStringify(input.remoteValue)) return 'skip';
  const l = Number(input.localTs);
  const r = Number(input.remoteTs);
  const lKnown = Number.isFinite(l);
  const rKnown = Number.isFinite(r);
  if (input.timeUnreliable) return 'conflict';
  if (!lKnown || !rKnown) return 'conflict';
  if (l === r) return 'conflict';
  return 'overwrite';
}
