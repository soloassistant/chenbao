/**
 * 旅行页「最近用过」的起终点（2026-12-10，纯逻辑，只在页面层碰 Taro storage）。
 *
 * 只存**标准城市名**（不存用户输入的别名/英文名）：换语言、换设备后仍然认得出来。
 * 上限 3 对；同一对重复出现时提到最前，不新增条目（避免「点两次变成两条」）。
 * 非法/认不出的条目直接丢弃 —— 宁可少一条最近记录，也不要下次打开落在一个错城市上。
 */
import { resolveTravelCity } from '../data/travelCities';

export interface TravelPair {
  origin: string;
  dest: string;
}

export interface TravelRecents {
  pairs: TravelPair[];
  last: TravelPair | null;
}

export const MAX_TRAVEL_RECENTS = 3;

function canonicalPair(raw: unknown): TravelPair | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = resolveTravelCity((raw as TravelPair).origin);
  const d = resolveTravelCity((raw as TravelPair).dest);
  if (!o || !d || o.zh === d.zh) return null;
  return { origin: o.zh, dest: d.zh };
}

function samePair(a: TravelPair, b: TravelPair): boolean {
  return a.origin === b.origin && a.dest === b.dest;
}

/** 把本地读到的任意值归一成合法结构（版本升级/手改存储都不会把页面带崩）。 */
export function normalizeTravelRecents(raw: unknown): TravelRecents {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  const list = Array.isArray(obj?.pairs) ? obj.pairs : [];
  const pairs: TravelPair[] = [];
  for (const item of list) {
    const p = canonicalPair(item);
    if (!p || pairs.some((x) => samePair(x, p))) continue;
    pairs.push(p);
    if (pairs.length >= MAX_TRAVEL_RECENTS) break;
  }
  const last = canonicalPair(obj?.last) ?? pairs[0] ?? null;
  return { pairs, last };
}

/**
 * 写入一对起终点。返回**原数组引用**表示「没有变化」（调用方据此跳过落盘）。
 */
export function pushTravelRecent(list: TravelPair[], raw: unknown): TravelPair[] {
  const pair = canonicalPair(raw);
  if (!pair) return list;
  if (list.length > 0 && samePair(list[0], pair)) return list;
  const rest = list.filter((x) => !samePair(x, pair));
  return [pair, ...rest].slice(0, MAX_TRAVEL_RECENTS);
}
