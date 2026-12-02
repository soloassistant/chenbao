/**
 * **同步键族**（2026-12-02）—— 键名带前缀的一族键，各自独立同步。
 *
 * 为什么需要：云端 KV 单值上限 512KB（`services/cloudSync.ts` 的 `KV_VALUE_LIMIT`），
 * 而 `SYNC_KEYS` 是**编译期字面量数组**、同步层只认这些精确键名
 * （collectLocal / hasNewerRemote / applyRemoteData / hookStorage 全部按 `includes(key)` 判定）。
 * ⇒ 想把「一个大键」拆成「一个月一个键」，就必须让同步层认识**键族**，
 *   否则分片键永远不会被上行、也不会下行 —— 看起来「同步正常」，实际永远单向。
 *
 * 记账账本是第一个用上键族的域：账本条目按月分片（`ledgerEntries#YYYY-MM`），
 * 理由见 `data/ledgerShards.ts`。
 *
 * 本模块**纯函数、零依赖**（不 import 任何业务模块）：
 *   data 层（data/ledger.ts）与同步层（services/cloudSync.ts）都用它，
 *   避免「两处各写一份前缀」导致口径漂移。
 */

/** 一个键族：前缀 + 归一化后的基键 */
export interface SyncKeyFamily {
  /** 键名前缀（如 'ledgerEntries#'） */
  prefix: string;
  /** 归一化基键（如 'ledgerEntries'）：占位值、合并规则、冲突摘要、标签都按它取 */
  base: string;
}

/**
 * 已登记的键族。
 *
 * ⚠️ 新增键族时必须同步检查三处（否则分片键会「看起来在同步、实际不生效」）：
 *   1. 占位值：REMOVE_PLACEHOLDER 里要有基键的占位（否则整键删除写不出占位）；
 *   2. 合并规则：mergeItems 的 SYNC_MERGE_SPECS 里要有基键的规则（否则按整键覆盖，会丢条目）；
 *   3. 标签与摘要：冲突提示要能把分片键显示成「基键名（月份）」。
 */
export const SYNC_KEY_FAMILIES: readonly SyncKeyFamily[] = [
  { prefix: 'ledgerEntries#', base: 'ledgerEntries' }
];

/** 该键属于哪个键族；不属于任何族返回 null */
export function syncKeyFamilyBase(key: string): string | null {
  if (typeof key !== 'string' || !key) return null;
  for (const f of SYNC_KEY_FAMILIES) {
    if (key.startsWith(f.prefix)) return f.base;
  }
  return null;
}

/** 该键是否是某个键族的成员 */
export function isSyncKeyFamily(key: string): boolean {
  return syncKeyFamilyBase(key) !== null;
}

/** 从一批键里挑出所有键族成员（保持输入顺序） */
export function filterSyncFamilyKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys || []) {
    if (isSyncKeyFamily(k)) out.push(k);
  }
  return out;
}

/**
 * 键族成员去掉前缀后的**后缀**（如 'ledgerEntries#2026-12' → '2026-12'）；
 * 不是键族成员返回 null。
 *
 * 用途：冲突提示里把分片键显示成「记账条目（2026-12）」而不是裸键名。
 */
export function syncKeyFamilySuffix(key: string): string | null {
  for (const f of SYNC_KEY_FAMILIES) {
    if (typeof key === 'string' && key.startsWith(f.prefix)) return key.slice(f.prefix.length);
  }
  return null;
}
