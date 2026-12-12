/**
 * 记账账本的**按月分片**存储布局（2026-12-02）。
 *
 * 为什么必须分片：
 *   云端 KV 单值上限 512KB（`services/cloudSync.ts` 的 `KV_VALUE_LIMIT`）。
 *   改前整个账本挤在**一个** `ledgerEntries` 键里 ⇒ 记到几千条后这个键超过上限，
 *   服务端**静默丢弃**该行 ⇒ 那一端的云端副本从此停在旧版本，
 *   而用户只看到一句「已跳过同步」⇒ **账本静默分叉**（本地记的和云端不是同一份）。
 *
 * 分片后每个键只装**一个月**的条目，单键远小于上限 ⇒ 同步恢复。
 *
 * 键名：`ledgerEntries#YYYY-MM`，月份取**发生日**（`date`）所属月份。
 *
 * 为什么用 `#` 分隔：
 *   云端的键级删除标记是 `<业务键>#deletedAt`（`cloudSync.ts` 的 `TOMBSTONE_SUFFIX`）。
 *   `ledgerEntries#2026-12` 不会以 `#deletedAt` 结尾 ⇒ 不会被误判成墓碑行；
 *   反过来 `ledgerEntries#2026-12#deletedAt` 取 base 时正好还原成分片键 ✓。
 *
 * 本模块**纯函数、零 I/O、零依赖**（不 import Taro）：
 *   存储枚举在 `data/ledger.ts`（Taro 侧）与 `services/cloudSync.ts`（H5 localStorage 侧）
 *   各自实现，两边都用这里的纯函数过滤，避免口径漂移。
 */
import { SYNC_KEY_FAMILIES } from '../utils/syncKeyFamily';

/**
 * 分片键前缀。
 *
 * 单一事实源在 `utils/syncKeyFamily.ts`（同步层的键族登记表）——
 * 两边各写一份前缀，迟早会漂移 ⇒ 分片键不被同步层认领 ⇒ **同步静默失效**。
 */
export const LEDGER_SHARD_PREFIX = SYNC_KEY_FAMILIES[0].prefix;

/**
 * 旧版单键（2026-12-02 之前整个账本就这一个键）。
 *
 * 它**不再进同步键列表**：迁移后本机不再写它、云端那份旧行也该被忽略，
 * 否则「旧的超大键」会一直触发 512KB 跳过提示，让用户以为同步坏了。
 */
export const LEDGER_LEGACY_ENTRIES_KEY = 'ledgerEntries';

/** 'YYYY-MM-DD' → 'YYYY-MM'；日期不合法返回 null */
export function monthOfLedgerDate(date: string): string | null {
  if (typeof date !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  return `${m[1]}-${m[2]}`;
}

/** 'YYYY-MM' → 'ledgerEntries#YYYY-MM' */
export function ledgerShardKey(month: string): string {
  return `${LEDGER_SHARD_PREFIX}${month}`;
}

/** 按发生日取分片键；日期不合法返回 null */
export function ledgerShardKeyForDate(date: string): string | null {
  const month = monthOfLedgerDate(date);
  return month ? ledgerShardKey(month) : null;
}

/** 该键是不是记账分片键 */
export function isLedgerShardKey(key: string): boolean {
  return typeof key === 'string' && key.startsWith(LEDGER_SHARD_PREFIX) && ledgerShardMonth(key) !== null;
}

/** 'ledgerEntries#2026-12' → '2026-12'；不是分片键返回 null */
export function ledgerShardMonth(key: string): string | null {
  if (typeof key !== 'string' || !key.startsWith(LEDGER_SHARD_PREFIX)) return null;
  const month = key.slice(LEDGER_SHARD_PREFIX.length);
  return /^\d{4}-\d{2}$/.test(month) ? month : null;
}

/** 从一批键里挑出记账分片键（按月份倒序：新月份在前） */
export function filterLedgerShardKeys(keys: readonly string[]): string[] {
  const out: string[] = [];
  for (const k of keys || []) {
    if (isLedgerShardKey(k)) out.push(k);
  }
  out.sort((a, b) => (ledgerShardMonth(b) || '').localeCompare(ledgerShardMonth(a) || ''));
  return out;
}

/**
 * 一条记录（活条目或墓碑）该归到哪个分片。
 *
 * 墓碑也要有归属：删除标记必须跟着「被删的那条」走，否则另一台设备合并时
 * 拿不到这条删除记录 ⇒ **删除复活**。所以墓碑里保留 `date`（见 `withTombstone`）。
 *
 * `fallbackMonth` 只用于**旧数据里没有日期的墓碑**（2026-12-02 之前的墓碑形状是
 * `{ id, deletedAt }`）—— 归到当前月份即可：它的作用只是“别复活”，不影响任何统计。
 */
export function ledgerShardKeyForRecord(
  record: { date?: unknown },
  fallbackMonth: string
): string {
  const month = typeof record?.date === 'string' ? monthOfLedgerDate(record.date) : null;
  return ledgerShardKey(month || fallbackMonth);
}
