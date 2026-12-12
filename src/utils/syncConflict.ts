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
import { syncKeyFamilyBase } from './syncKeyFamily';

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
  /** 本机那一侧的落盘快照元信息（2026-12-09）。undefined = 老版本记录；
   *  渲染层据此区分「值太大 / 类型不支持 / 解析失败 / 真删除」，不再统一说「无法读取」。 */
  localSnapshot?: ConflictSideSnapshot;
  /** 云端那一侧的落盘快照元信息 */
  remoteSnapshot?: ConflictSideSnapshot;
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
 *  条目级冲突的 key 与所属同步键相同 ⇒ 整键裁决会一并清掉该键下的条目冲突。
 *  ⚠️ 2026-11-29（G15）：逐条裁决请改用 withoutResolvedConflicts ——
 *  这个函数是**整键**语义（给一个 key 就清掉该键下所有条目冲突）。 */
export function withoutConflicts(list: SyncConflict[], keys: string[]): SyncConflict[] {
  const drop = new Set(keys);
  return list.filter((c) => !drop.has(c.key));
}

/** 逐条裁决要移除的目标：只给 key = 整键移除；给 key + itemId = 只移除那一条 */
export interface SyncConflictTarget {
  key: string;
  /** 条目级冲突的定位串；undefined = 整键 */
  itemId?: string;
}

/**
 * 逐条裁决后从冲突列表里移除对应条目（2026-11-29，G15）。
 *
 * 为什么不能继续用 withoutConflicts（整键语义）：**同一条键上可能同时有多条条目冲突**
 * （手机改了 A 条、平板改了 B 条）。用户只裁决了 A 条，B 条必须**留在队列里**继续等裁决 ——
 * 整键移除会把 B 条的冲突记录一起抹掉 ⇒ 那条冲突就再也不会提示用户了（静默丢失）。
 *
 * 规则：
 *   · 目标的 itemId 为 undefined ⇒ 移除该键下的**全部**冲突（整键裁决，向后兼容旧调用方）；
 *   · 目标的 itemId 有值      ⇒ **只**移除 key + itemId 都相等的那一条。
 */
export function withoutResolvedConflicts(
  list: SyncConflict[],
  targets: SyncConflictTarget[]
): SyncConflict[] {
  if (!targets || targets.length === 0) return list.slice();
  return list.filter(
    (c) => !targets.some((t) => t.key === c.key && (t.itemId === undefined || t.itemId === c.itemId))
  );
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

/* ------------------------------------------------------------------ *
 * 冲突条目的可读摘要（2026-11-29，G15）
 *
 * 【为什么要摘要】
 * 冲突提示此前只显示**键级标签**（「记账条目」这种），用户看不出到底是哪一条在打架；
 * 裁决也是整键级 ⇒ 同键里**没被改的那条**也被一起覆盖。
 * 摘要的作用：让用户看见「本机这条是什么」「云端那条是什么」，才能逐条裁决。
 *
 * 【为什么要「不含敏感全文」】
 * 摘要会出现在冲突卡上（也可能被截图/念出来），所以**只取标识性字段**：
 *   · 记账：金额 + 分类 + 日期 —— **不给备注原文**（note 可能是私密内容）；
 *   · 收藏：标题 (+ 日期) —— **不给 summary 原文**（那是文章正文）；
 *   · 日程/待办：标题 (+ 时间) —— **不给备注/来源原文**；
 *   · 题库等其它集合：**不给 stem 原文**（那是题干正文）。
 *
 * 【纯函数契约】
 * 零 IO：不读 storage、不取当前时间、不 import Taro ⇒ 门禁可以直接在 vm 里求值跑断言。
 * ------------------------------------------------------------------ */

/** 摘要的最大字数（一行）。超了截断加省略号。
 *  为什么是 24：冲突卡在 320px 视口下左侧正文栏约 200px 宽，
 *  中文一行放得下约 20~24 字；再长就只能靠 CSS 省略号硬截，信息也读不全。 */
export const CONFLICT_SUMMARY_MAX = 24;

/** 标题类字段最多占多少字（给金额 / 日期留位置） */
const SUMMARY_TITLE_MAX = 12;

/** 记账分类 id → 名称（摘要里显示「餐饮」而不是 categoryId 原文）。
 *  ⚠️ 事实源是 src/data/ledger.ts 的 DEFAULT_CATEGORIES；这里抄一份**只读副本**，
 *  因为本文件必须保持零依赖（不 import Taro、不 import 数据层）。
 *  用户自建分类由调用方通过 opts.categoryNames 传入（覆盖这里的内置名）。
 *  门禁 verify-conflict-item-ui.mjs 会断言这两份不漂移。 */
const LEDGER_CATEGORY_NAMES: Record<string, string> = {
  cat_food: '餐饮',
  cat_transport: '交通',
  cat_shopping: '购物',
  cat_home: '居住',
  cat_subscription: '订阅',
  cat_fun: '娱乐',
  cat_other_exp: '其他支出',
  cat_salary: '工资',
  cat_bonus: '奖金',
  cat_other_inc: '其他收入'
};

/* ------------------------------------------------------------------ *
 * 冲突一侧的「快照状态」（2026-12-09）
 *
 * 【为什么需要它】
 * 冲突记录持久化在 localStorage，但整份值可能很大（ai-memory / browseHistory 能到几百 KB），
 * cloudSync 只在小体积时保存 localValue。旧实现把「快照没保存」直接当成 undefined，
 * 渲染层再把它翻译成「本机：已删除」——**这是假话**：
 * 键级冲突只在 `classifyPull` 判定 localValue !== undefined 时才产生（见上方矩阵），
 * 所以「本机确实没有这个键」在键级冲突里根本不可能发生。
 *
 * 现在 cloudSync 在落盘时记录这一侧的**形状/体积/状态**，渲染层据此给有区分度的降级文案：
 *   · too-large   值能读到，但超过快照上限 ⇒「列表 · 80 项 · 6.2 KB（过大）」
 *   · unsupported 类型不支持（函数/符号/大整数；条目级拿到标量）⇒「类型不支持」
 *   · unreadable  存储里有原始串但反序列化失败 / 序列化抛错 ⇒「解析失败」
 *   · missing     这一侧确实没有（条目级没有这一条）
 *   · unknown     老版本冲突记录没留下任何状态 ⇒ 不猜成「已删除」
 * ------------------------------------------------------------------ */

/** 冲突一侧的内容快照状态 */
export type ConflictSideState = 'present' | 'too-large' | 'unsupported' | 'unreadable' | 'missing' | 'unknown';

/** 值的结构类型（用于生成「列表 · 12 项」这类不含正文的摘要） */
export type ConflictValueKind = 'list' | 'object' | 'text' | 'number' | 'boolean' | 'empty';

/** cloudSync 落盘时保存的一侧快照元信息（不含值本身） */
export interface ConflictSideSnapshot {
  state: ConflictSideState;
  /** JSON 序列化后的 UTF-8 字节数（能算出来时） */
  bytes?: number;
  /** 结构类型 */
  kind?: ConflictValueKind;
  /** 列表项数 / 对象字段数 / 文本字数 */
  count?: number;
}

/** 渲染层拿到的一侧描述（在快照元信息上补可读摘要与时间） */
export interface ConflictSideDescription extends ConflictSideSnapshot {
  /** 可读摘要（只含标识性字段；结构类为空串，由渲染层按 kind/count 生成文案） */
  text: string;
  /** 这一侧的写入时间（epoch ms；仅键级冲突有） */
  updatedAt?: number;
}

/** 摘要的可选输入（调用方提供本机的分类名等显示用信息） */
export interface ConflictItemSummaryOptions {
  /** 记账分类 id → 名称（用户自建分类传这里；不传则用内置表，再不行退回 id 原文） */
  categoryNames?: Record<string, string>;
  /** 本机那一侧的快照状态（cloudSync 落盘时写入；缺省 = 老版本记录） */
  localSnapshot?: ConflictSideSnapshot;
  /** 云端那一侧的快照状态 */
  remoteSnapshot?: ConflictSideSnapshot;
  /** 本机那一侧的写入时间（epoch ms，键级冲突用） */
  localTs?: number;
  /** 云端那一侧的写入时间（epoch ms，键级冲突用） */
  remoteTs?: number;
}

/** 一个冲突条目的双端摘要 */
export interface ConflictItemDescription {
  /** 本机那一条的摘要（空串 = 取不到条目级摘要，调用方退回键级标签） */
  local: string;
  /** 云端那一条的摘要（空串 = 同上） */
  remote: string;
  /** 本机这一侧「没有这一条」（已被删除 / 本机根本没有） */
  localMissing: boolean;
  /** 云端这一侧「没有这一条」 */
  remoteMissing: boolean;
  /** 摘要是否来自条目本身（false = 键级冲突，没有条目粒度的摘要） */
  itemLevel: boolean;
  /** 本机那一侧的完整描述（状态 + 形状 + 体积 + 时间；渲染层据此降级） */
  localSide: ConflictSideDescription;
  /** 云端那一侧的完整描述 */
  remoteSide: ConflictSideDescription;
}

/** 截断到指定字数（超出加省略号）。空串原样返回。 */
function clipText(s: unknown, max: number): string {
  const t = typeof s === 'string' ? s.trim() : '';
  if (!t) return '';
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(1, max - 1))}…`;
}

function readString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 日期 ⇒ 'MM-DD'（摘要只显示月日：年份对「哪条在冲突」没有帮助，还占地方）。 */
function shortDate(v: unknown): string {
  const s = readString(v);
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[2]}-${m[3]}`;
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

/** 日期时间 ⇒ 'MM-DD HH:mm'（'YYYY-MM-DD HH:mm' 与 ISO 串都能解）。 */
function shortDateTime(v: unknown): string {
  const s = readString(v);
  if (!s) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ]?(\d{2}:\d{2})/.exec(s);
  if (m) return `${m[2]}-${m[3]} ${m[4]}`;
  const d = new Date(s);
  if (!Number.isFinite(d.getTime())) return shortDate(s);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

/**
 * 记账条目摘要：金额 + 分类 + 日期。
 * ⚠️ **不给 note（备注原文）** —— 备注可能是私密内容，摘要会出现在提示卡上。
 */
function ledgerSummary(value: unknown, opts?: ConflictItemSummaryOptions): string {
  if (!value || typeof value !== 'object') return '';
  const e = value as Record<string, unknown>;
  const parts: string[] = [];
  const amount = Number(e.amount);
  if (Number.isFinite(amount)) {
    // 整数不带小数位（¥12），非整数保留两位（¥12.50）
    parts.push(`¥${Number.isInteger(amount) ? String(amount) : amount.toFixed(2)}`);
  }
  const cid = readString(e.categoryId);
  if (cid) {
    const name = opts?.categoryNames?.[cid] || LEDGER_CATEGORY_NAMES[cid] || '';
    parts.push(name ? clipText(name, 6) : clipText(cid, 8));
  }
  const d = shortDate(e.date);
  if (d) parts.push(d);
  return clipText(parts.join(' '), CONFLICT_SUMMARY_MAX);
}

/** 收藏条目摘要：标题 (+ 日期)。⚠️ **不给 summary 原文**（那是收藏的文章正文）。 */
function collectionSummary(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const it = value as Record<string, unknown>;
  const title = clipText(it.title, SUMMARY_TITLE_MAX);
  const d = shortDate(it.createTime);
  return clipText([title, d].filter(Boolean).join(' '), CONFLICT_SUMMARY_MAX);
}

/** 日程条目摘要：标题 (+ 时间)。⚠️ 不给 location / note / source 原文。 */
function eventSummary(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const it = value as Record<string, unknown>;
  const title = clipText(it.title, SUMMARY_TITLE_MAX);
  const time = shortDateTime(it.startTime);
  return clipText([title, time].filter(Boolean).join(' '), CONFLICT_SUMMARY_MAX);
}

/** 待办条目摘要：标题 (+ 截止日)。 */
function todoSummary(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const it = value as Record<string, unknown>;
  const title = clipText(it.title, SUMMARY_TITLE_MAX);
  const due = shortDate(it.dueDate);
  return clipText([title, due].filter(Boolean).join(' '), CONFLICT_SUMMARY_MAX);
}

/**
 * 其它集合键（题库 / 学习进度…）的兜底摘要：**只认标题类字段**。
 * ⚠️ 绝不能把题库的 stem（题干正文）带进来 —— 那既是正文，也可能是用户自己的整理内容。
 */
function genericSummary(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const it = value as Record<string, unknown>;
  const title = readString(it.title) || readString(it.name);
  if (!title) return '';
  return clipText(title, CONFLICT_SUMMARY_MAX);
}

/** 键级冲突（没有 itemId）时，标量型键还能给出一点信息（城市、语言…）。 */
function scalarSummary(value: unknown): string {
  if (typeof value === 'string') return value.length <= 24 ? value.trim() : '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  return '';
}

/** UTF-8 字节数（不依赖 TextEncoder：门禁会在 vm 里求值本模块）。 */
function utf8ByteLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      // 代理对算一个 4 字节字符，并跳过低位代理
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

/** 值的结构类型；返回 undefined = 不支持的类型（function / symbol / bigint）。 */
export function conflictValueKind(value: unknown): ConflictValueKind | undefined {
  if (value === null) return 'empty';
  if (Array.isArray(value)) return 'list';
  const t = typeof value;
  if (t === 'object') return 'object';
  if (t === 'string') return 'text';
  if (t === 'number') return 'number';
  if (t === 'boolean') return 'boolean';
  return undefined;
}

/** 列表项数 / 对象字段数 / 文本字数（其它类型没有） */
function shapeCount(kind: ConflictValueKind, value: unknown): number | undefined {
  if (kind === 'list' && Array.isArray(value)) return value.length;
  if (kind === 'object' && value && typeof value === 'object') return Object.keys(value as Record<string, unknown>).length;
  if (kind === 'text' && typeof value === 'string') return value.length;
  return undefined;
}

/**
 * 生成一侧的快照元信息（纯函数，无 IO）。
 *
 * @param opts.maxSerializedChars 超过这个序列化长度 ⇒ state='too-large'（不保存值本身）
 * @param opts.unreadable         调用方已经确认「存储里有原始串但解析失败」
 */
export function snapshotConflictValue(
  value: unknown,
  opts?: { maxSerializedChars?: number; unreadable?: boolean }
): ConflictSideSnapshot {
  if (opts?.unreadable) return { state: 'unreadable' };
  if (value === undefined) return { state: 'missing' };
  const kind = conflictValueKind(value);
  if (!kind) return { state: 'unsupported' };
  if (kind === 'empty') return { state: 'present', kind: 'empty', bytes: 4 };
  let serialized: string;
  try {
    const s = JSON.stringify(value);
    if (typeof s !== 'string') return { state: 'unsupported', kind };
    serialized = s;
  } catch {
    // 循环引用等：内容确实读不出来（与「类型不支持」区分）
    return { state: 'unreadable', kind };
  }
  const snap: ConflictSideSnapshot = { state: 'present', kind, bytes: utf8ByteLength(serialized) };
  const count = shapeCount(kind, value);
  if (count !== undefined) snap.count = count;
  if (opts?.maxSerializedChars && serialized.length > opts.maxSerializedChars) snap.state = 'too-large';
  return snap;
}

/** 体积文案（中英通用单位）：`6.2 KB` / `980 B` / `1.3 MB`。 */
export function formatConflictBytes(bytes: number | undefined): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** 时间文案：`MM-DD HH:mm`（本地时区）。无效时间返回空串。 */
export function formatConflictTime(ts: number | undefined): string {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  if (!Number.isFinite(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

/** 按同步键选择摘要口径 */
function summarizeByKey(
  key: string,
  itemId: string | undefined,
  value: unknown,
  opts?: ConflictItemSummaryOptions
): string {
  if (value === undefined || value === null) return '';
  if (!itemId) {
    // 键级冲突：只有标量能给出可读摘要，其余退回键名
    return scalarSummary(value);
  }
  if (typeof value !== 'object') return '';
  // 键族成员（2026-12-02）：分片键按**基键**取摘要规则 ——
  //   记账条目分片后每个分片仍是同一套摘要（金额+分类+日期），否则用户看到的是裸字段。
  const summaryKey = syncKeyFamilyBase(key) || key;
  if (summaryKey === 'ledgerEntries') return ledgerSummary(value, opts);
  if (summaryKey === 'collectionStore') return collectionSummary(value);
  if (summaryKey === 'dailyPlanStore') {
    // 定位串形如 'events#evt-1' / 'todos#todo-1'：第一段是集合名
    const segs = String(itemId).split('#');
    const kind = segs.length > 1 ? segs[0] : '';
    return kind === 'todos' ? todoSummary(value) : eventSummary(value);
  }
  return genericSummary(value);
}

/** 时间字段 ⇒ epoch ms（兼容数字与 ISO 字符串）。 */
function toEpochMs(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string') {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
    const d = Date.parse(value);
    if (Number.isFinite(d)) return d;
  }
  return undefined;
}

/**
 * 条目自己的修改时间（2026-12-10）。
 *
 * ⚠️ 不能用冲突记录里的 `localTs` / `remoteTs`：条目级冲突的 `remoteTs` 是**云端整键**的
 * client_ts，`localTs` 是 `meta[key]`（键级确认时间），都不属于某一条。
 * 条目级合并判新旧用的是 `SYNC_MERGE_SPECS` 的 timeField，覆盖这三种：
 *   · updatedAt（记账 / 收藏 / 日程 / 待办 / 题库）
 *   · lastAt（学习进度 / 单词）
 *   · lastAnsweredAt（题库答题记录）
 */
function itemTimeOf(value: unknown): number | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  for (const field of ['updatedAt', 'lastAt', 'lastAnsweredAt']) {
    const ts = toEpochMs(v[field]);
    if (ts !== undefined) return ts;
  }
  return undefined;
}

/**
 * 一侧描述：优先按**实际值**生成摘要；值不在（被快照上限省略 / 解析失败 / 真没有）时，
 * 按 cloudSync 记录的 snapshot 状态降级，**不把「未保存」误报成「已删除」**。
 */
function describeConflictSide(
  key: string,
  itemId: string | undefined,
  value: unknown,
  snapshot: ConflictSideSnapshot | undefined,
  opts: ConflictItemSummaryOptions | undefined,
  updatedAt: number | undefined
): ConflictSideDescription {
  if (value !== undefined) {
    if (value === null) return { state: 'present', kind: 'empty', bytes: 4, text: '', updatedAt };
    const kind = conflictValueKind(value);
    if (!kind) return { state: 'unsupported', text: '', updatedAt };
    // 条目级拿到标量 ⇒ 不符合条目契约（类型不支持），不要伪装成一条可读摘要。
    if (itemId && (kind === 'text' || kind === 'number' || kind === 'boolean' || kind === 'empty')) {
      return { state: 'unsupported', kind, text: '', updatedAt };
    }
    let bytes = Number(snapshot?.bytes);
    if (!Number.isFinite(bytes) || bytes < 0) {
      try {
        const s = JSON.stringify(value);
        bytes = typeof s === 'string' ? utf8ByteLength(s) : Number.NaN;
      } catch {
        // 循环引用等：内容确实读不出来（与「类型不支持」区分）
        return { state: 'unreadable', kind, text: '', updatedAt };
      }
    }
    if (!Number.isFinite(bytes)) return { state: 'unreadable', kind, text: '', updatedAt };
    const count = shapeCount(kind, value);
    return {
      state: 'present',
      kind,
      bytes,
      ...(count === undefined ? {} : { count }),
      text: summarizeByKey(key, itemId, value, opts),
      updatedAt
    };
  }
  const hint = snapshot?.state;
  if (hint && hint !== 'present') {
    return {
      state: hint,
      ...(snapshot?.kind ? { kind: snapshot.kind } : {}),
      ...(snapshot?.bytes === undefined ? {} : { bytes: snapshot.bytes }),
      ...(snapshot?.count === undefined ? {} : { count: snapshot.count }),
      text: '',
      updatedAt
    };
  }
  // 老版本记录：localValue 被 smallSnapshot 丢掉时没有留下状态。
  // 条目级 undefined 仍按「没有这一条」；键级只能说「旧记录未保存摘要」——
  // 不能断言已删除：键级冲突的判定前提就是本机有值（见 classifyPull 矩阵）。
  return {
    state: itemId ? 'missing' : 'unknown',
    ...(snapshot?.kind ? { kind: snapshot.kind } : {}),
    ...(snapshot?.bytes === undefined ? {} : { bytes: snapshot.bytes }),
    ...(snapshot?.count === undefined ? {} : { count: snapshot.count }),
    text: '',
    updatedAt
  };
}

/**
 * 冲突条目的双端摘要（纯函数，无 IO）。
 *
 * @param key        所属同步键
 * @param itemId     条目定位串；undefined = 键级冲突（没有条目粒度的摘要）
 * @param localValue 本机那一条的版本（条目级 = 那一条；键级 = 整键或 undefined）
 * @param remoteValue 云端那一条的版本
 * @param opts       分类名 + 两侧快照状态 + 键级写入时间
 *
 * 返回的两端摘要**各自 ≤ CONFLICT_SUMMARY_MAX 字**，且只含标识性字段（无备注 / 正文原文）。
 * `local` / `remote` 保持旧契约：只放**内容摘要**（结构类为空串）；
 * 结构类与降级信息在 `localSide` / `remoteSide` 里，由渲染层按词典组装。
 */
export function describeConflictItem(
  key: string,
  itemId: string | undefined,
  localValue: unknown,
  remoteValue: unknown,
  opts?: ConflictItemSummaryOptions
): ConflictItemDescription {
  const itemLevel = !!itemId;
  // 条目级：用**条目自己的**时间字段；键级：用拉取记录的 localTs/remoteTs。
  // （条目级记录的 localTs 是 meta[key]、remoteTs 是云端整键 client_ts，不能标到某一条上。）
  const localUpdatedAt = itemLevel ? itemTimeOf(localValue) : opts?.localTs;
  const remoteUpdatedAt = itemLevel ? itemTimeOf(remoteValue) : opts?.remoteTs;
  const localSide = describeConflictSide(
    key,
    itemId,
    localValue,
    opts?.localSnapshot,
    opts,
    localUpdatedAt
  );
  const remoteSide = describeConflictSide(
    key,
    itemId,
    remoteValue,
    opts?.remoteSnapshot,
    opts,
    remoteUpdatedAt
  );
  return {
    local: localSide.text,
    remote: remoteSide.text,
    localMissing: localSide.state === 'missing',
    remoteMissing: remoteSide.state === 'missing',
    itemLevel,
    localSide,
    remoteSide
  };
}
