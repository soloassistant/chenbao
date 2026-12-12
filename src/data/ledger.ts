/**
 * 记账数据层（H5）—— 条目 + 分类 + 预算，读写本地 storage。
 *
 * 为什么照 shopping.ts 的范式写（而不是走 callFunction）：
 *   H5 的 RPC 白名单（services/dataSource.ts:40）只放行 webSearch/chat/extract，
 *   shopping 这类 action 一律 invoke 必败 → 落到本文件。记账是纯用户本地数据，
 *   **返回的就是用户自己的真实记录，不是演示数据**，所以按 cloud.ts 的
 *   REAL_LOCAL_ACTIONS 处理：不登记降级（标成「演示数据」是反向不诚实）。
 *
 * 三个 storage key（后两个要进 cloudSync.SYNC_KEYS，见 services/cloudSync.ts）：
 *   ledgerEntries#YYYY-MM  一笔记账**按月分片**（LedgerRecord[]，一个键一个月）
 *   ledger-categories       自定义分类（LedgerCategory[]，含用户改动）
 *   ledgerBudget            预算（LedgerBudget）
 *   —— 刻意**分几个 key**而不是塞一个对象：分类/预算的写入频率远低于条目，
 *   分开才能让 cloudSync 的 per-key「新者赢」互不干扰
 *   （否则在别的设备加一笔账，会把另一端的预算设置一起覆盖掉）。
 *
 *   ⚠️ 2026-12-02：条目从「一个 `ledgerEntries` 键」改成**按月分片**。
 *   原因：云端 KV 单值上限 512KB，整个账本挤一个键 ⇒ 记到几千条后超限、
 *   服务端静默丢弃该行 ⇒ 账本**静默分叉**（本地与云端不是同一份，用户只看到
 *   「已跳过同步」）。分片后单键只装一个月 ⇒ 同步恢复。
 *   布局细节见 `data/ledgerShards.ts`；旧的单键会被**一次性迁移**成分片后删除。
 *
 * 所有读写都 try/catch + console.warn，**失败降级为默认值而不抛错** ——
 * 与 shopping.ts 一致：记账失败不该把用户从记账页踢走。
 */
import Taro from '@tarojs/taro';
import dayjs from 'dayjs';
import type { LedgerCategory, LedgerEntry, LedgerKind, LedgerBudget, LedgerRecord, SyncTombstone } from '../types';
import { isValidLedgerDate } from '../utils/ledgerDate';
import { buildLedgerCsv, buildLedgerExportJson, buildExportFilename } from '../utils/ledgerExport';
import { roundMoney } from '../utils/money';
import {
  LEDGER_LEGACY_ENTRIES_KEY,
  filterLedgerShardKeys,
  ledgerShardKeyForDate,
  ledgerShardKeyForRecord
} from './ledgerShards';

export const LEDGER_KEYS = {
  /**
   * 旧版单键（已停用，仅用于一次性迁移）。
   *
   * ⚠️ 它**不在** cloudSync.SYNC_KEYS 里：迁移后本机不再写它，
   *   云端那份旧行也应被忽略 —— 否则「超大的旧键」会一直触发 512KB 跳过提示，
   *   让用户以为同步坏了（而实际上分片后的同步是好的）。
   */
  legacyEntries: LEDGER_LEGACY_ENTRIES_KEY,
  categories: 'ledger-categories',
  budget: 'ledgerBudget'
} as const;

/**
 * 内置分类（首次进入时落库，之后以用户改动后的为准）。
 *
 * 为什么内置 6+2 个而不是让用户从零建：记账最怕的是「第一次记账要填 8 个字段」，
 * 那会让功能在第一次用就被放弃。内置分类让首笔账只需「金额+分类」两步。
 *
 * ⚠️ 覆盖式写入的取舍：`ensureCategories` 只在 storage 为空时写入，
 *   所以用户删掉某分类后重启 App **不会**被重新塞回来 —— 这个行为是对的。
 *   2026-12-02 起更稳了一层：**内置分类不可删除**（见 removeCategory），
 *   ⇒ 分类表永远不会空 ⇒ 「空表 ⇒ 写回默认」这条复活路径不可达。
 */
export const DEFAULT_CATEGORIES: LedgerCategory[] = [
  // 支出
  { id: 'cat_food', name: '餐饮', icon: '🍜', kind: 'expense' },
  { id: 'cat_transport', name: '交通', icon: '🚇', kind: 'expense' },
  { id: 'cat_shopping', name: '购物', icon: '🛍️', kind: 'expense' },
  { id: 'cat_home', name: '居住', icon: '🏠', kind: 'expense' },
  // 订阅（2026-10-25 用户需求「记账可以记其他 app 的订阅情况」）：流媒体/云盘/AI 工具月费 ——
  // 这类支出"查"的频率远高于"记"，独立成类才能在月度汇总一眼看到固定订阅花了多少
  { id: 'cat_subscription', name: '订阅', icon: '🔁', kind: 'expense' },
  { id: 'cat_fun', name: '娱乐', icon: '🎮', kind: 'expense' },
  { id: 'cat_other_exp', name: '其他支出', icon: '📦', kind: 'expense' },
  // 收入
  { id: 'cat_salary', name: '工资', icon: '💰', kind: 'income' },
  { id: 'cat_bonus', name: '奖金', icon: '🎁', kind: 'income' },
  { id: 'cat_other_inc', name: '其他收入', icon: '📥', kind: 'income' }
];

/**
 * 账单文本 → 支出分类 id（2026-12-03）。
 *
 * 为什么收口在数据层：收件箱的账单转存此前把 categoryId 写死成 `cat_subscription`，
 * 于是外卖、打车、水电费**一律**被记成「订阅」——月度汇总被系统性污染，用户只能逐条手改。
 * 分类归属是记账域的规则，放在这里，后续截图记账/语音记账等入口能复用同一套判定，
 * 不用在每个入口各猜一遍。
 *
 * 判定顺序即优先级：`京东会员` 要先命中订阅再命中购物，所以订阅排最前。
 * 匹配不到就落「其他支出」——宁可让用户改一次分类，也不猜一个错分类。
 * 返回值保证在当前分类表里且方向为支出（用户可能删过内置分类，
 * `addEntry` 遇到不存在的分类会直接返回 null，等于转存静默失败）。
 */
const BILL_CATEGORY_RULES: Array<[string, RegExp]> = [
  [
    'cat_subscription',
    /订阅|会员|月费|年费|续费|包月|套餐|流媒体|iCloud|Netflix|Spotify|YouTube|ChatGPT|Notion|WPS|网盘|爱奇艺|腾讯视频|优酷|网易云|QQ音乐|Apple Music/i
  ],
  [
    'cat_food',
    /外卖|餐厅|餐馆|饭店|食堂|早餐|午餐|晚餐|夜宵|聚餐|火锅|烧烤|咖啡|奶茶|星巴克|瑞幸|麦当劳|肯德基|必胜客|美团|饿了么|水果|生鲜|food|coffee|restaurant|lunch|dinner/i
  ],
  [
    'cat_transport',
    /打车|滴滴|出租车|网约车|地铁|公交|高铁|火车|机票|航班|加油|油费|停车|过路|ETC|uber|taxi|metro|train|flight|fuel|parking/i
  ],
  [
    'cat_home',
    /房租|租金|物业|水费|电费|燃气|取暖|宽带|家政|维修|rent|utility|electricity/i
  ],
  [
    'cat_shopping',
    /淘宝|天猫|京东|拼多多|超市|商场|购物|服饰|数码|盒马|山姆|Costco|Amazon|taobao|shopping/i
  ],
  ['cat_fun', /电影|游戏|演出|话剧|门票|KTV|影院|健身|旅游|酒店|game|movie|cinema|hotel/i]
];

/** 账单文本 → 分类 id。传 source 一起参与匹配（「支付宝-滴滴出行」靠它命中交通）。 */
export function guessExpenseCategory(text: string): string {
  const body = String(text || '');
  const cats = loadCategories().filter((c) => c && c.kind === 'expense');
  const has = (id: string) => cats.some((c) => c.id === id);
  for (const [id, re] of BILL_CATEGORY_RULES) {
    if (has(id) && re.test(body)) return id;
  }
  // 内置 id 可能被用户删掉：依次退到「其他支出」→ 第一个支出分类，保证一定写得进去
  if (has('cat_other_exp')) return 'cat_other_exp';
  return cats[0]?.id || 'cat_other_exp';
}

/**
 * 账单 → 记账条目（收件箱转存专用，2026-12-03）。
 *
 * 两件事必须在数据层做完，不能留给页面：
 * 1. **分类**：按原文推断，兜底「其他支出」；
 * 2. **日期**：账单自带 dueDate 就用它（账单月/扣款日才是这笔钱的归属月），
 *    只有缺日期时才用今天。此前一律写今天，跨月账单会掉进错误月份。
 */
export function addEntryFromBill(bill: {
  title: string;
  amount: number;
  dueDate?: string | null;
  source?: string;
}): LedgerEntry | null {
  if (!bill || typeof bill.title !== 'string') return null;
  const note = `${bill.title}${bill.source ? `（${bill.source}）` : ''}`;
  return addEntry({
    amount: bill.amount,
    kind: 'expense',
    categoryId: guessExpenseCategory(`${bill.title} ${bill.source || ''}`),
    note: note.slice(0, 60),
    // dueDate 非法（模型给出 2026-02-30 之类）就当没有，让 addEntry 用今天兜底
    date: isValidLedgerDate(bill.dueDate) ? bill.dueDate : undefined
  });
}

/**
 * 内置分类的 id 集合（**按 id 判定，不改数据形状**）。
 *
 * 为什么按 id 而不是给 LedgerCategory 加 `builtin` 字段：
 *   `ledger-categories` 是**跨设备同步**的键（cloudSync.SYNC_KEYS），加字段会牵动
 *   条目级/整键合并与旧设备数据的兼容；按 id 判定零迁移成本，
 *   行为对两台设备一致（两台机器的默认 id 相同）。
 */
export const BUILTIN_CATEGORY_IDS: ReadonlySet<string> = new Set(DEFAULT_CATEGORIES.map((c) => c.id));

/** 是否内置分类（内置分类**不可删除**，见 removeCategory）。 */
export function isBuiltinCategory(id: string): boolean {
  return BUILTIN_CATEGORY_IDS.has(id);
}

function readRaw<T>(key: string, fallback: T): T {
  try {
    const v = Taro.getStorageSync(key);
    if (v === '' || v === null || v === undefined) return fallback;
    return v as T;
  } catch (err) {
    console.warn('[ledger] read failed:', key, err);
    return fallback;
  }
}

function writeRaw(key: string, value: unknown): boolean {
  try {
    Taro.setStorageSync(key, value);
    return true;
  } catch (err) {
    console.warn('[ledger] write failed:', key, err);
    return false;
  }
}

function removeRaw(key: string): boolean {
  try {
    Taro.removeStorageSync(key);
    return true;
  } catch (err) {
    console.warn('[ledger] remove failed:', key, err);
    return false;
  }
}

/* ---------------- 分片（按月）读写原语 ---------------- */

/** 本机已存在的记账分片键（按月份倒序：新月份在前） */
function listShardKeys(): string[] {
  try {
    const info = Taro.getStorageInfoSync();
    const keys = info && Array.isArray(info.keys) ? (info.keys as string[]) : [];
    return filterLedgerShardKeys(keys);
  } catch (err) {
    console.warn('[ledger] list shards failed:', err);
    return [];
  }
}

/** 读某个分片的原始记录（含墓碑） */
function readShard(key: string): LedgerRecord[] {
  const list = readRaw<LedgerRecord[]>(key, []);
  return Array.isArray(list) ? list : [];
}

/**
 * 写某个分片。**空分片直接删键**：
 *   留一个空数组键在云端会被当成「这个月被删空了」的信号去覆盖别人，
 *   而删键让同步层走「键被删除 → 写占位 + 墓碑行」的既有语义（见 cloudSync 的 hookStorage）。
 */
function writeShard(key: string, list: LedgerRecord[]): boolean {
  if (!list || list.length === 0) return removeRaw(key);
  return writeRaw(key, list);
}

/** 当前月份（分片兜底用：旧墓碑没有日期） */
function currentMonth(): string {
  return dayjs().format('YYYY-MM');
}

/**
 * 一次性迁移：旧单键 `ledgerEntries` → 按月分片。
 *
 * 幂等：迁移完就把旧键删掉 ⇒ 第二次调用直接返回。
 * 分片里已有的 id 优先（分片是新的事实源）⇒ 迁移不会把用户改过的条目改回去。
 */
function migrateLegacyEntries(): void {
  const legacy = readRaw<LedgerRecord[]>(LEDGER_KEYS.legacyEntries, []);
  if (!Array.isArray(legacy) || legacy.length === 0) return;
  const existing = new Set<string>();
  for (const key of listShardKeys()) {
    for (const r of readShard(key)) {
      const id = r && typeof r === 'object' ? (r as { id?: unknown }).id : undefined;
      if (typeof id === 'string') existing.add(id);
    }
  }
  const buckets = new Map<string, LedgerRecord[]>();
  for (const r of legacy) {
    if (!r || typeof r !== 'object') continue;
    const id = (r as { id?: unknown }).id;
    if (typeof id !== 'string' || !id) continue;
    if (existing.has(id)) continue;
    const key = ledgerShardKeyForRecord(r as { date?: unknown }, currentMonth());
    const arr = buckets.get(key) || [];
    arr.push(r);
    buckets.set(key, arr);
  }
  for (const [key, recs] of buckets) {
    const cur = readShard(key);
    if (!writeShard(key, [...recs, ...cur])) return; // 写失败就**保留旧键**，下轮再试
  }
  removeRaw(LEDGER_KEYS.legacyEntries);
}

/**
 * 日期校验：只接受 'YYYY-MM-DD'，且必须是真实存在的日期。
 *
 * 2026-12-02：实现搬到 `src/utils/ledgerDate.ts`（纯函数，不拖 Taro），
 * 这里只做**再导出**，对外 API 不变 —— 页面层的输入校验要复用同一套判定。
 */
export { isValidLedgerDate };

/** 首次进入时写入内置分类（storage 为空才写，不覆盖用户改动） */
export function ensureCategories(): LedgerCategory[] {
  const existing = readRaw<LedgerCategory[]>(LEDGER_KEYS.categories, []);
  if (existing.length > 0) return ensureSubscriptionCategory(existing);
  writeRaw(LEDGER_KEYS.categories, DEFAULT_CATEGORIES);
  return DEFAULT_CATEGORIES;
}

/** 老用户补「订阅」分类（2026-10-25）：ensureCategories 空表才写默认，
 *  2026-10-25 之前建账的列表里没有 cat_subscription。幂等迁移：无该 id 且
 *  用户没自建过同名分类时追加；返回迁移后的列表（写库副作用含在内，失败只留痕不抛）。 */
function ensureSubscriptionCategory(list: LedgerCategory[]): LedgerCategory[] {
  if (list.some((c) => c && (c.id === 'cat_subscription' || c.name === '订阅'))) return list;
  const next = [...list, { id: 'cat_subscription', name: '订阅', icon: '🔁', kind: 'expense' as const }];
  writeRaw(LEDGER_KEYS.categories, next);
  return next;
}

export function loadCategories(): LedgerCategory[] {
  const list = readRaw<LedgerCategory[]>(LEDGER_KEYS.categories, []);
  // 存储损坏（不是数组）时回落到内置分类，而不是返回空数组 ——
  // 空数组会让分类选择器变成空白，用户以为功能坏了。
  if (Array.isArray(list) && list.length > 0) return ensureSubscriptionCategory(list);
  return DEFAULT_CATEGORIES;
}

/** 活条目（不含墓碑）—— 页面/统计/导出都只看这些 */
export function loadEntries(): LedgerEntry[] {
  const list = loadRecords();
  return list.filter((e): e is LedgerEntry => isValidEntry(e));
}

/**
 * 同一条 id 只保留一份（2026-12-03）。
 *
 * 为什么需要：跨分片搬条目**必须**写两个分片（新片 + 旧片），两次写入之间失败，
 * 同一个 id 就会同时留在两个月里。改前的顺序是「先删旧片、再写新片」——
 * 失败时**账目直接消失**（用户只看到「保存失败」，但那笔账已经没了）；
 * 改成「先写新片」后，最坏结果是短暂重复，而读侧按 id 去重 ⇒ 不会变成金额翻倍。
 *
 * 取舍：墓碑（deletedAt）与条目按时间戳比，谁新取谁 —— 删除必须胜过更早的更新，
 * 否则被删的账会从另一份里复活。
 */
function dedupeRecords(records: LedgerRecord[]): LedgerRecord[] {
  const isTomb = (r: LedgerRecord): boolean => typeof (r as { deletedAt?: unknown }).deletedAt === 'number';
  const stampOf = (r: LedgerRecord): number => {
    const o = r as { deletedAt?: unknown; updatedAt?: unknown };
    if (typeof o.deletedAt === 'number') return o.deletedAt;
    return typeof o.updatedAt === 'number' ? o.updatedAt : 0;
  };
  const byId = new Map<string, LedgerRecord>();
  for (const r of records) {
    const id = r && typeof r === 'object' ? (r as { id?: unknown }).id : undefined;
    if (typeof id !== 'string' || !id) continue;
    const prev = byId.get(id);
    if (!prev) {
      byId.set(id, r);
      continue;
    }
    // 墓碑**永远**压过条目：本应用没有「恢复已删」路径，删除是终态。
    // 这与云端条目级合并的口径一致（cloudSync：「删除胜过更新」）——
    // 若这里改成比时间戳，一次同毫秒的「改完就删」就会让账目复活。
    if (isTomb(prev) && !isTomb(r)) continue;
    if (!isTomb(prev) && isTomb(r)) {
      byId.set(id, r);
      continue;
    }
    if (stampOf(r) > stampOf(prev)) byId.set(id, r);
  }
  return [...byId.values()];
}

/**
 * 原始记录（**含墓碑**）—— 写路径必须用它，否则下一次写入会把删除记录抹掉。
 *
 * 2026-11-29（G14）：条目级合并是「两边取并集」，删除必须能传过去，
 * 所以删除一条不是「从数组里去掉」，而是「换成一条墓碑 `{ id, deletedAt }`」。
 *
 * 2026-12-02：改成**按月分片**后，这里把所有分片拼起来返回
 * （月份倒序 ⇒ 新月份在前；片内保持「新条目在前」的写入顺序）。
 * 2026-12-03：拼接后按 id 去重 —— 跨片搬移的失败路径会短暂留下两份。
 */
export function loadRecords(): LedgerRecord[] {
  migrateLegacyEntries();
  const out: LedgerRecord[] = [];
  for (const key of listShardKeys()) out.push(...readShard(key));
  return dedupeRecords(out);
}

/** 是否是墓碑（删除标记） */
function isTombstoneRecord(e: unknown): e is SyncTombstone {
  return !!e && typeof e === 'object' && typeof (e as { deletedAt?: unknown }).deletedAt === 'number';
}

/**
 * 把「本次删除掉的条目」写成墓碑，其余条目（含历史墓碑）原样保留。
 * 为什么不直接 filter 掉：另一台设备还留着这条，直接删会让它在合并时**复活**。
 *
 * 2026-12-02（分片）：墓碑**保留 `date`** ——
 *   删除标记必须跟着「被删的那条」所在的分片走，否则它会被扔进别的月份，
 *   而另一台设备合并时按分片取并集 ⇒ 拿不到这条删除记录 ⇒ **删除复活**。
 */
function withTombstone(records: LedgerRecord[], id: string, deletedAt: number): LedgerRecord[] {
  const out: LedgerRecord[] = [];
  let marked = false;
  for (const r of records) {
    const rid = r && typeof r === 'object' ? (r as { id?: unknown }).id : undefined;
    if (rid === id && !isTombstoneRecord(r)) {
      const date = (r as { date?: unknown }).date;
      out.push(typeof date === 'string' ? { id, deletedAt, date } : { id, deletedAt });
      marked = true;
      continue;
    }
    out.push(r);
  }
  if (!marked) out.push({ id, deletedAt });
  return out;
}

/** 条目结构校验：老数据/手改storage/云同步回来的脏数据都要挡掉，
 *  否则渲染时会因缺字段崩（LedgerEntry 全字段都是必需的）。
 *  墓碑（删除标记）**不是**条目：一律挡掉，否则会被当成 0 元支出混进统计。 */
export function isValidEntry(e: unknown): e is LedgerEntry {
  if (!e || typeof e !== 'object') return false;
  const o = e as Record<string, unknown>;
  if (typeof o.deletedAt === 'number') return false; // 墓碑
  if (typeof o.id !== 'string' || !o.id) return false;
  if (typeof o.amount !== 'number' || !Number.isFinite(o.amount) || o.amount <= 0) return false;
  if (o.kind !== 'expense' && o.kind !== 'income') return false;
  if (typeof o.categoryId !== 'string' || !o.categoryId) return false;
  if (!isValidLedgerDate(o.date)) return false;
  if (typeof o.createdAt !== 'string') return false;
  if (o.note !== undefined && typeof o.note !== 'string') return false;
  // 2026-11-29（P0-B）：externalId 是去重的首选键，脏数据（不是字符串）会让键变成 "[object Object]"
  // ⇒ 两条不同的账被判成同一笔。脏的挡掉，不让它进统计。
  if (o.externalId !== undefined && typeof o.externalId !== 'string') return false;
  return true;
}

export function loadBudget(): LedgerBudget {
  const b = readRaw<LedgerBudget>(LEDGER_KEYS.budget, {});
  if (!b || typeof b !== 'object') return {};
  const out: LedgerBudget = {};
  // 只接受正数上限；0/负数/NaN 一律当作「未设置」——
  // 把 0 当上限会让任何一笔支出都立刻超支，是明显错误的语义。
  if (typeof b.monthly === 'number' && Number.isFinite(b.monthly) && b.monthly > 0) out.monthly = b.monthly;
  if (typeof b.daily === 'number' && Number.isFinite(b.daily) && b.daily > 0) out.daily = b.daily;
  return out;
}

/** 生成条目 id。与 shopping.ts 同款形状（时间戳+随机），本机唯一即可。 */
function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface AddEntryPayload {
  amount: number;
  kind: LedgerKind;
  categoryId: string;
  note?: string;
  date?: string;
  /**
   * 外部交易号（支付宝/微信账单里的「交易单号」「商户订单号」等）。
   *
   * ★ 2026-11-29（P0-B）：这个字段**必须落库**，否则导入的去重键在写盘后就丢了：
   *   导入时的首选去重键是「交易号」，但改前 addEntry 落库的字段只有
   *   id/amount/kind/categoryId/note/date/createdAt/updatedAt —— **不含 externalId**。
   *   ⇒ 首次导入后本机条目只剩「同日同额」键，再解析同一份文件仍是「交易号」键
   *   ⇒ 键永不相等 ⇒ 同一份账单重复导入会把**全部条目再写一遍**（收入/支出翻倍，
   *   预算假超支，且没有撤销入口）。实测 reimportSameBill: count=3 / duplicates=0。
   *
   *   手记的账没有这个号 ⇒ 不传即可（不写这个 key）。
   */
  externalId?: string;
}

/** 新增一笔。返回落库后的条目，校验不过返回 null（调用方负责提示）。 */
export function addEntry(payload: AddEntryPayload): LedgerEntry | null {
  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (payload.kind !== 'expense' && payload.kind !== 'income') return null;
  const cats = loadCategories();
  const cat = cats.find((c) => c.id === payload.categoryId);
  // 分类必须存在**且方向一致** —— 把「工资」记成支出会让月度汇总出现荒谬的抵消。
  if (!cat || cat.kind !== payload.kind) return null;
  // 默认日期必须用**本地**口径：toISOString 是 UTC，凌晨 0–8 点记的账会落到昨天，
  // 跨月首日甚至会掉出当月筛选范围（统计侧 ledgerAggregate 同样按本地日期比较）
  const date = payload.date ?? dayjs().format('YYYY-MM-DD');
  if (!isValidLedgerDate(date)) return null;
  const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 100) : '';
  // 2026-11-29（P0-B）：外部交易号要**落库**（见 AddEntryPayload 的说明：
  // 不落库 ⇒ 重复导入时去重键对不上 ⇒ 同一份账单被写两遍）。
  const externalId = typeof payload.externalId === 'string' ? payload.externalId.trim().slice(0, 64) : '';
  const entry: LedgerEntry = {
    id: newId('lg'),
    // 2026-12-03：取整收口到 utils/money（Math.round(x*100)/100 会把 1.005 记成 1.00）
    amount: roundMoney(amount),
    kind: payload.kind,
    categoryId: cat.id,
    ...(note ? { note } : {}),
    ...(externalId ? { externalId } : {}),
    date,
    createdAt: new Date().toISOString(),
    // 2026-11-29（G14）：条目级合并凭据。没有它，跨设备合并只能按「整键谁新谁赢」，
    // 于是另一台设备记一笔账就会把本机整个账本换掉。
    updatedAt: Date.now()
  };
  // 2026-12-02（分片）：只写**这个月**那一个分片，不再重写整个账本
  //   （改前每次记一笔都要把整个账本数组读出来再写回去 ⇒ 账本越大越慢，
  //    而且云端那个键迟早撞上 512KB 上限）。
  const shardKey = ledgerShardKeyForDate(date);
  if (!shardKey) return null;
  const list = readShard(shardKey);
  if (!writeShard(shardKey, [entry, ...list])) return null;
  return entry;
}

export function updateEntry(
  id: string,
  // 2026-12-03：patch 支持 kind —— 记错收支要能就地改方向，否则只能删了重记（备注/日期一起丢）
  patch: Partial<Pick<LedgerEntry, 'amount' | 'categoryId' | 'note' | 'date' | 'kind'>>
): LedgerEntry | null {
  // 2026-11-29（G14）：用**原始数组**（含墓碑）改，不能用 loadEntries() ——
  // 后者过滤掉了墓碑，一改就把删除记录抹了（删除会复活）。
  // 2026-12-02（分片）：先定位「这条在哪个分片」，改完只写那一个（必要时两个）分片。
  migrateLegacyEntries();
  let foundKey = '';
  let foundIdx = -1;
  let prev: LedgerEntry | null = null;
  for (const key of listShardKeys()) {
    const recs = readShard(key);
    const idx = recs.findIndex((e) => e.id === id && !isTombstoneRecord(e));
    if (idx >= 0) {
      foundKey = key;
      foundIdx = idx;
      prev = recs[idx] as LedgerEntry;
      break;
    }
  }
  if (foundIdx < 0 || !prev) return null;
  const amount = patch.amount === undefined ? prev.amount : Number(patch.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (patch.date !== undefined && !isValidLedgerDate(patch.date)) return null;
  /**
   * 2026-12-03：**方向可改**。改前 patch 里没有 kind，而页面允许编辑时切「支出/收入」——
   * 用户切成收入、选了收入分类、点保存 ⇒ 分类方向与旧 kind 冲突 ⇒ 返回 null
   * ⇒ 页面只弹一句「保存失败」，用户完全不知道是"方向不能改"。
   */
  const kind: LedgerKind = patch.kind === undefined ? prev.kind : patch.kind;
  if (kind !== 'expense' && kind !== 'income') return null;
  const categoryId = patch.categoryId === undefined ? prev.categoryId : patch.categoryId;
  /**
   * 2026-12-03（审计 B）：只在**真的改了**分类/方向时才校验。
   *
   * 改前是「patch 里带了 categoryId 就校验」，而页面编辑时**每次都带**
   * ⇒ 分类在另一台设备被删掉后，这条旧账连改个金额都「保存失败」，
   * 用户只能删掉重记（备注和日期一起丢）。
   * 现在：值没变就不校验（条目保留原分类，界面回落成「未分类」）；
   * 值变了则必须存在且与新方向同向 —— 这条约束一点没松。
   */
  const categoryChanged = categoryId !== prev.categoryId;
  const kindChanged = kind !== prev.kind;
  if (categoryChanged || kindChanged) {
    const cat = loadCategories().find((c) => c.id === categoryId);
    if (!cat || cat.kind !== kind) return null;
  }
  const note =
    patch.note === undefined ? prev.note : String(patch.note).trim().slice(0, 100) || undefined;
  const next: LedgerEntry = {
    ...prev,
    // 2026-12-03：取整收口到 utils/money（1.005 元必须落 1.01）
    amount: roundMoney(amount),
    kind,
    categoryId,
    date: patch.date === undefined ? prev.date : patch.date,
    // 2026-12-02：备注必须**能被清空**。
    // 改前是 `...(note ? { note } : {})` —— `...prev` 已经把旧备注带过来了，
    // 条件展开在 note 为空时**不覆盖** ⇒ 清空备注无效（旧备注留在 next 里）。
    // 现在显式赋值：note 为空时该字段是 undefined ⇒ 落盘 JSON 里没有这个键。
    note,
    // 2026-12-03：**必须严格大于原值**。同一毫秒内连续改两次（或与首次写入同毫秒）时，
    // 「按 updatedAt 取最新」会退化成「看谁先被读到」，跨片去重就可能留下旧副本。
    updatedAt: Math.max(Date.now(), typeof prev.updatedAt === 'number' ? prev.updatedAt + 1 : 0)
  };
  // 2026-12-02（分片）：改日期可能**跨月** ⇒ 条目要从旧月分片搬到新月分片，
  //   否则同一条 id 会同时存在于两个分片（合并时取决于顺序，看起来像重复条目）。
  const newKey = ledgerShardKeyForDate(next.date);
  if (!newKey) return null;
  if (newKey === foundKey) {
    const recs = readShard(foundKey);
    recs[foundIdx] = next;
    if (!writeShard(foundKey, recs)) return null;
  } else {
    /**
     * ★ 2026-12-03（P0）：顺序必须是**先写新片、再删旧片**。
     *   改前是先删旧片、再写新片 ⇒ 新片写失败（配额满/存储异常）时，
     *   条目已经从旧片删掉、新片又没有 ⇒ 账目**直接消失**，而页面只弹「保存失败」。
     *   实测：强制新片写失败后 loadEntries 里已经没有这条。
     *   现在最坏结果是「两片各留一份」，读侧 dedupeRecords 按 updatedAt 取新的 ⇒ 不丢也不重。
     */
    const newRecs = readShard(newKey);
    // 同片内不该有同 id：上次跨片失败可能在这片留下旧副本，顺手清掉，
    // 否则每改一次就多一份（读侧去重挡住了统计错误，但存储会一直长）。
    if (!writeShard(newKey, [next, ...newRecs.filter((r) => (r as { id?: unknown }).id !== id)])) return null;
    const oldRecs = readShard(foundKey);
    oldRecs.splice(foundIdx, 1);
    if (!writeShard(foundKey, oldRecs)) {
      // 新片已经生效 ⇒ 对用户是成功的；旧片的残留由读侧去重兜住。
      // 不返回 null 是因为「改成功却提示失败」比留一条隐藏副本更误导。
      console.warn('[ledger] 跨月搬移：旧分片清理失败，读完按 id 去重（不丢账）', id, foundKey);
    }
  }
  return next;
}

/**
 * 删除一条：**写墓碑，不直接抹掉**（2026-11-29 G14）。
 *
 * 为什么改：条目级合并是「两边取并集」。直接抹掉的话，另一台设备还留着这条，
 * 合并后它又回来了（用户看到「删了又复活」）。墓碑把「这条被删了」一起同步过去。
 * 读侧（loadEntries）会过滤掉墓碑 ⇒ 界面照常看不到它。
 */
export function removeEntry(id: string): boolean {
  // 2026-12-02（分片）：墓碑写进**这条所在的那个分片**（删记录的归属跟着条目走）
  migrateLegacyEntries();
  let hit = false;
  for (const key of listShardKeys()) {
    const recs = readShard(key);
    if (!recs.some((e) => e.id === id && !isTombstoneRecord(e))) continue;
    /**
     * 2026-12-03（审计 C）：**每一片**都写墓碑，不在第一片就 return。
     * 同一 id 可能因为跨片搬移失败而残留两份；只墓碑第一片的话，另一片的活副本
     * 虽被读侧去重挡住，却仍会随同步传出去 —— 老客户端（没有去重）会看到它复活。
     */
    if (!writeShard(key, withTombstone(recs, id, Date.now()))) return hit;
    hit = true;
  }
  return hit;
}

/**
 * 墓碑保留期：90 天（2026-12-03）。
 *
 * 参照：Cassandra 的 `gc_grace_seconds` 默认 10 天 —— 那是「副本持续在线、由 repair
 * 在窗口内补齐」的前提。我们的设备可能长期不开 App，所以取 90 天：超过 90 天没同步过的
 * 设备本来也不该被当成权威副本（它连这 90 天里发生的删除都没见过）。
 *
 * 不清理的代价：墓碑永久累积，还会随分片同步传给别人（老客户端没有去重，就会看到复活）；
 * 清理的代价：超期设备回来可能把已删的账推回来。Cassandra 拿同一个赌注换「删除最终生效」。
 */
export const LEDGER_TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * 清理过期墓碑，返回丢弃条数。
 *
 * 两个条件**同时**满足才丢：
 *   ① `now - deletedAt > ttlMs`；
 *   ② `keySyncTs(分片键) >= deletedAt` —— 本机确认过这片在删除之后同步成功过。
 * 只满足①就是纯拿时间赌运气；②把「这条删除已经离开本机、云端有」这件事钉死。
 *
 * 调用方负责传 `keySyncTs`（同步层的 `getKeySyncTs`）—— 数据层不 import 同步层，
 * 否则云同步那套浏览器钩子会被拖进数据层，weapp 端也跟着变重。
 */
export function pruneLedgerTombstones(
  now: number,
  keySyncTs: (shardKey: string) => number,
  ttlMs: number = LEDGER_TOMBSTONE_TTL_MS
): number {
  migrateLegacyEntries();
  let dropped = 0;
  for (const key of listShardKeys()) {
    const recs = readShard(key);
    if (!recs.some(isTombstoneRecord)) continue;
    const confirmedAt = keySyncTs(key) || 0;
    const kept = recs.filter((r) => {
      if (!isTombstoneRecord(r)) return true;
      if (now - r.deletedAt <= ttlMs) return true;
      if (confirmedAt < r.deletedAt) return true;
      dropped += 1;
      return false;
    });
    if (kept.length !== recs.length) writeShard(key, kept);
  }
  return dropped;
}

/** 保存预算；storage 写失败返回 null（调用方必须提示，不能假装已保存）。 */
export function saveBudget(budget: LedgerBudget): LedgerBudget | null {
  const out: LedgerBudget = {};
  if (typeof budget.monthly === 'number' && Number.isFinite(budget.monthly) && budget.monthly > 0) {
    out.monthly = roundMoney(budget.monthly);
  }
  if (typeof budget.daily === 'number' && Number.isFinite(budget.daily) && budget.daily > 0) {
    out.daily = roundMoney(budget.daily);
  }
  if (!writeRaw(LEDGER_KEYS.budget, out)) return null;
  return out;
}

/** 新增自定义分类。id 自动生成；同名同向重复则拒绝（防手滑建出两个「餐饮」）。 */
export function addCategory(name: string, kind: LedgerKind, icon?: string): LedgerCategory | null {
  const trimmed = String(name || '').trim().slice(0, 8);
  if (!trimmed) return null;
  if (kind !== 'expense' && kind !== 'income') return null;
  const list = loadCategories();
  if (list.some((c) => c.name === trimmed && c.kind === kind)) return null;
  const cat: LedgerCategory = {
    id: newId('cat'),
    name: trimmed,
    // 默认图标按方向给一个中性的，省得让用户选emoji（记账不该有这一步）
    icon: String(icon || (kind === 'expense' ? '📦' : '📥')).trim().slice(0, 4) || '📦',
    kind
  };
  if (!writeRaw(LEDGER_KEYS.categories, [...list, cat])) return null;
  return cat;
}

export function removeCategory(id: string): boolean {
  // 2026-12-02：内置分类**不可删除**。
  // 改前用户能把 10 个内置分类逐个删光，于是：
  //   ① `ensureCategories` 的「storage 为空 ⇒ 写回默认分类」分支被触发
  //      ⇒ 用户删掉的分类**全部复活**（同一个文件上方注释承诺的恰恰相反）；
  //   ② 分类表空 ⇒ 冲突摘要（utils/syncConflict.ts 的内置分类名表）与
  //      `verify-conflict-item-ui` 的「内置分类表不漂移」断言失去前提。
  // 内置分类是「首笔账只需金额+分类」这条零成本路径的保证，不该被用户删掉。
  if (isBuiltinCategory(id)) return false;
  const list = loadCategories();
  if (!list.some((c) => c.id === id)) return false;
  const used = loadEntries().some((e) => e.categoryId === id);
  // 有条目在用就不让删：删掉会让历史账目挂在一个不存在的分类上，
  // 统计时按「其他」兜底会让用户以为金额算错了。
  if (used) return false;
  return writeRaw(LEDGER_KEYS.categories, list.filter((c) => c.id !== id));
}

/**
 * 改分类（改名 / 换图标）。2026-12-02 新增。
 *
 * 为什么**内置分类不许改**：
 *   内置分类的 id+名字是「冲突摘要」（utils/syncConflict.ts 的 LEDGER_CATEGORY_NAMES）
 *   与 `verify-conflict-item-ui` 的「内置分类表不漂移」断言的**事实源** ——
 *   内置分类名一改，冲突摘要就会显示错的名字（用户看到的是 id 原文）。
 *   用户想整理的是**自己建的**分类，所以只开放自建分类的改名/换图标。
 *
 * 失败一律返回 null（调用方必须提示，不能假装改成功）：
 *   · 分类不存在 / 是内置分类
 *   · 新名字为空、超 8 字、或与**同向**已有分类重名（防手滑建出两个「餐饮」）
 *   · 图标超 4 字（与 addCategory 的截断口径一致）
 *   · 写盘失败
 */
export function updateCategory(
  id: string,
  patch: { name?: string; icon?: string }
): LedgerCategory | null {
  if (isBuiltinCategory(id)) return null;
  const list = loadCategories();
  const cur = list.find((c) => c.id === id);
  if (!cur) return null;
  let name = cur.name;
  if (patch.name !== undefined) {
    const trimmed = String(patch.name || '').trim().slice(0, 8);
    if (!trimmed) return null;
    if (list.some((c) => c.id !== id && c.name === trimmed && c.kind === cur.kind)) return null;
    name = trimmed;
  }
  let icon = cur.icon;
  if (patch.icon !== undefined) {
    const trimmed = String(patch.icon || '').trim().slice(0, 4);
    if (!trimmed) return null;
    icon = trimmed;
  }
  if (name === cur.name && icon === cur.icon) return cur;
  const next = list.map((c) => (c.id === id ? { ...c, name, icon } : c));
  if (!writeRaw(LEDGER_KEYS.categories, next)) return null;
  return next.find((c) => c.id === id) ?? null;
}

/* ---------------- 导出（CSV / JSON） ----------------
 * 双端能力差异（如实说明，别让后人以为漏做了）：
 *   · H5：浏览器有完整的 Blob + a[download] 下载通道，任意文本都能落到
 *     用户文件系统，是真导出。
 *   · 微信小程序（移动端）：**没有任何公开 API 能把任意文本文件导出到
 *     用户手机文件系统**：
 *       - wx.openDocument 只收 doc/docx/xls/xlsx/ppt/pptx/pdf，不收 csv/txt/json；
 *       - wx.saveFileToDisk 仅 PC 微信（基础库 3.4.1+），移动端调用即失败；
 *       - wx.saveFile 只能写进小程序自己的 USER_DATA_PATH，用户在文件管理器里
 *         根本找不到，等于没导出。
 *     故 weapp 端**降级为复制到剪贴板**，并由 UI 如实告知用户
 *     （ledger.exportCopied）——不假装成功。用户可粘贴到备忘录/文件传输助手
 *     再自行保存，这是当前平台约束下的诚实最优解。
 */
export type LedgerExportResult = 'ok' | 'copied' | 'empty' | 'failed';

/** 导出记账数据。四态：ok=已开始下载(H5) / copied=已复制到剪贴板(weapp 降级) /
 *  empty=无数据（不产生任何文件/剪贴板）/ failed=失败（已留痕，绝不静默）。 */
export async function exportLedgerData(format: 'csv' | 'json'): Promise<LedgerExportResult> {
  try {
    const entries = loadEntries();
    // 空数据直接返回：导出一个只有表头的 CSV 只会让用户以为功能坏了
    if (entries.length === 0) return 'empty';
    const categories = loadCategories();
    const budget = loadBudget();
    const content =
      format === 'csv'
        ? buildLedgerCsv(entries, categories)
        : buildLedgerExportJson(entries, categories, budget, new Date().toISOString());

    if (process.env.TARO_ENV === 'h5') {
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = buildExportFilename(format, new Date());
      // 必须先挂到 DOM 再 click：个别浏览器对游离节点不触发下载
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      return 'ok';
    }

    // 小程序端：复制全文到剪贴板（双端能力差异见上方注释）
    await Taro.setClipboardData({ data: content });
    return 'copied';
  } catch (err) {
    // 绝不静默：留痕 + 返回 failed，UI 侧明确提示用户重试
    console.warn('[ledger] export failed:', err);
    return 'failed';
  }
}