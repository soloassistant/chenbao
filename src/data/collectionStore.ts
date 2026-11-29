/** 收藏真实存储：收件箱「确认入库」的唯一落库点（此前 collection 被丢弃、收藏页全是 mock，已修复）。
 *  H5 本地 Taro storage（key 已加入云同步 SYNC_KEYS）；weapp 真机由云函数 confirmItem 落云数据库。
 *
 *  2026-11-29（G14 条目级合并）：数组里允许混着**墓碑**（删除标记 `{ id, deletedAt }`）。
 *  为什么：条目级合并是「两边取并集」，删除必须能随条目一起同步过去，
 *  否则在 A 端删掉的收藏会在 B 端复活。读侧过滤墓碑（界面照常看不到），写侧保留它们。 */
import Taro from '@tarojs/taro';
import type { CollectionItem, CollectionRecord } from '../types';

const STORE_KEY = 'collectionStore';

/** 是否是墓碑（删除标记） */
function isTombstone(item: unknown): item is { id: string; deletedAt: number } {
  return !!item && typeof item === 'object' && typeof (item as { deletedAt?: unknown }).deletedAt === 'number';
}

/** 原始数组（**含墓碑**）—— 写路径必须用它，否则下一次写入就把删除记录抹掉 */
function loadRaw(): CollectionRecord[] {
  try {
    const raw = Taro.getStorageSync(STORE_KEY);
    return Array.isArray(raw) ? (raw as CollectionRecord[]) : [];
  } catch (err) {
    console.warn('[collectionStore] load failed:', err);
    return [];
  }
}

/** 活收藏（不含墓碑）—— 界面只看到这些 */
function load(): CollectionItem[] {
  return loadRaw().filter((item): item is CollectionItem => !isTombstone(item) && !!item && typeof item === 'object');
}

/** 收藏列表（真实数据，无 mock 兜底；空列表由页面渲染空态） */
export function listCollections(): CollectionItem[] {
  return load();
}

/** 删除一条收藏；返回删除后的完整列表（调用方负责 syncNow 与 UI 刷新）。
 *  缺陷 B3：删掉最后一条会让 collectionStore 变成 []，必须由页面显式 syncNow(['collectionStore'])，
 *  否则空数组默认不上推，换设备后收藏会「复活」。
 *  X8：写盘失败返回 null —— 旧实现把内存里的 next 当结果返回，页面显示「已删除」，
 *  刷新后又复活，属「本地写失败吞提示」。
 *  G14（2026-11-29）：改成写**墓碑**而不是直接抹掉 —— 直接抹掉的话，
 *  另一台设备还留着这条，条目级合并后它又回来了（「删了又复活」）。 */
export function removeCollection(id: string): CollectionItem[] | null {
  const raw = loadRaw();
  const exists = raw.some(
    (item) => item && typeof item === 'object' && (item as { id?: unknown }).id === id && !isTombstone(item)
  );
  // 旧语义：即使目标不存在也会写一次（幂等）；这里只在目标真的存在时换成墓碑
  const next: CollectionRecord[] = exists
    ? raw.map((item) =>
        item && typeof item === 'object' && (item as { id?: unknown }).id === id && !isTombstone(item)
          ? { id, deletedAt: Date.now() }
          : item
      )
    : raw;
  try {
    Taro.setStorageSync(STORE_KEY, next);
  } catch (err) {
    console.warn('[collectionStore] remove failed:', err);
    return null;
  }
  // 回读：确认目标 id 真的不在了（storage 静默失败时不能报成功）
  if (load().some((item) => item.id === id)) return null;
  return load();
}

/** 新增收藏（时间倒序，最新在前）
 *
 * ⚠️ `opts.quota` 是**付费墙的唯一硬边界**（2026-10-12 增长审计）：
 *   「我的」页一直显示「收藏空间 0/50」，但旧实现**完全不校验** ——
 *   用户存到第 51 条照样成功，于是「50 条」只是个展示数字，订阅缺少触发理由。
 *   不传 `opts.quota` 时保持旧行为（不拦），避免影响内部/测试调用方。
 *   超限时**抛错而不静默丢弃** —— 调用方据此给出可操作的提示。 */
export function addCollection(
  item: Omit<CollectionItem, 'id' | 'createTime'>,
  opts?: { quota?: number }
): CollectionItem {
  const quota = opts && typeof opts.quota === 'number' ? opts.quota : 0;
  // 配额只算**活收藏**：墓碑是删除记录，不占额度
  const existing = load();
  const raw = loadRaw();
  if (quota > 0 && existing.length >= quota) {
    const err = new Error('collection-quota-exceeded');
    (err as Error & { quota?: number; current?: number }).quota = quota;
    (err as Error & { current?: number }).current = existing.length;
    throw err;
  }
  const full: CollectionItem = {
    ...item,
    id: `col-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createTime: new Date().toISOString(),
    // 2026-11-29（G14）：条目级合并凭据（跨设备按条目判新旧靠它）
    updatedAt: Date.now()
  };
  try {
    // 保留历史墓碑（raw），否则删除记录会被下一次新增抹掉
    Taro.setStorageSync(STORE_KEY, [full, ...raw]);
  } catch (err) {
    console.warn('[collectionStore] save failed:', err);
    throw new Error('collection-save-failed');
  }
  // 回读：写盘静默失败时不能把「已收藏」返回给调用方（X8）
  if (!load().some((row) => row.id === full.id)) throw new Error('collection-save-failed');
  return full;
}
