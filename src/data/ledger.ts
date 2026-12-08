/**
 * 记账数据层（H5）—— 条目 + 分类 + 预算，读写本地 storage。
 *
 * 为什么照 shopping.ts 的范式写（而不是走 callFunction）：
 *   H5 的 RPC 白名单（services/dataSource.ts:40）只放行 webSearch/chat/extract，
 *   shopping 这类 action 一律 invoke 必败 → 落到本文件。记账是纯用户本地数据，
 *   **返回的就是用户自己的真实记录，不是演示数据**，所以按 cloud.ts 的
 *   REAL_LOCAL_ACTIONS 处理：不登记降级（标成「演示数据」是反向不诚实）。
 *
 * 三个 storage key（都要进 cloudSync.SYNC_KEYS，见 services/cloudSync.ts）：
 *   ledgerEntries    一笔记账（LedgerEntry[]）
 *   ledgerCategories 自定义分类（LedgerCategory[]，含用户改动）
 *   ledgerBudget     预算（LedgerBudget）
 *   —— 刻意**分三个 key**而不是塞一个对象：分类/预算的写入频率远低于条目，
 *   分开才能让 cloudSync 的 per-key「新者赢」互不干扰
 *   （否则在别的设备加一笔账，会把另一端的预算设置一起覆盖掉）。
 *
 * 所有读��写都 try/catch + console.warn，**失败降级为默认值而不抛错** ——
 * 与 shopping.ts 一致：记账失败不该把用户从记账页踢走。
 */
import Taro from '@tarojs/taro';
import dayjs from 'dayjs';
import type { LedgerCategory, LedgerEntry, LedgerKind, LedgerBudget, LedgerRecord, SyncTombstone } from '../types';
import { buildLedgerCsv, buildLedgerExportJson, buildExportFilename } from '../utils/ledgerExport';

export const LEDGER_KEYS = {
  entries: 'ledgerEntries',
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

/** 日期校验：只接受 'YYYY-MM-DD'，且必须是真实存在的日期。
 *  理由：date 是日/月聚合的唯一依据，放进 '2026-1-5' 或 'abc' 会静默算错账。 */
export function isValidLedgerDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  // 用 Date 复核「日历上真的存在这一天」——挡掉 2026-02-30 这类
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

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
  const list = readRaw<LedgerRecord[]>(LEDGER_KEYS.entries, []);
  if (!Array.isArray(list)) return [];
  return list.filter((e): e is LedgerEntry => isValidEntry(e));
}

/**
 * 原始数组（**含墓碑**）—— 写路径必须用它，否则下一次写入会把删除记录抹掉。
 *
 * 2026-11-29（G14）：条目级合并是「两边取并集」，删除必须能传过去，
 * 所以删除一条不是「从数组里去掉」，而是「换成一条墓碑 `{ id, deletedAt }`」。
 */
export function loadRecords(): LedgerRecord[] {
  const list = readRaw<LedgerRecord[]>(LEDGER_KEYS.entries, []);
  return Array.isArray(list) ? list : [];
}

/** 是否是墓碑（删除标记） */
function isTombstoneRecord(e: unknown): e is SyncTombstone {
  return !!e && typeof e === 'object' && typeof (e as { deletedAt?: unknown }).deletedAt === 'number';
}

/**
 * 把「本次删除掉的条目」写成墓碑，其余条目（含历史墓碑）原样保留。
 * 为什么不直接 filter 掉：另一台设备还留着这条，直接删会让它在合并时**复活**。
 */
function withTombstone(records: LedgerRecord[], id: string, deletedAt: number): LedgerRecord[] {
  const out: LedgerRecord[] = [];
  let marked = false;
  for (const r of records) {
    const rid = r && typeof r === 'object' ? (r as { id?: unknown }).id : undefined;
    if (rid === id && !isTombstoneRecord(r)) {
      out.push({ id, deletedAt });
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
    amount: Math.round(amount * 100) / 100,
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
  const list = loadRecords();
  if (!writeRaw(LEDGER_KEYS.entries, [entry, ...list])) return null;
  return entry;
}

export function updateEntry(
  id: string,
  patch: Partial<Pick<LedgerEntry, 'amount' | 'categoryId' | 'note' | 'date'>>
): LedgerEntry | null {
  // 2026-11-29（G14）：用**原始数组**（含墓碑）改，不能用 loadEntries() ——
  // 后者过滤掉了墓碑，一改就把删除记录抹了（删除会复活）。
  const list = loadRecords();
  const idx = list.findIndex((e) => e.id === id && !isTombstoneRecord(e));
  if (idx < 0) return null;
  const prev = list[idx] as LedgerEntry;
  const amount = patch.amount === undefined ? prev.amount : Number(patch.amount);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (patch.date !== undefined && !isValidLedgerDate(patch.date)) return null;
  let categoryId = patch.categoryId === undefined ? prev.categoryId : patch.categoryId;
  if (patch.categoryId !== undefined) {
    // 换分类时同样要校验方向，避免改着改着把支出改成收入
    const cat = loadCategories().find((c) => c.id === categoryId);
    if (!cat || cat.kind !== prev.kind) return null;
  }
  const note =
    patch.note === undefined ? prev.note : String(patch.note).trim().slice(0, 100) || undefined;
  const next: LedgerEntry = {
    ...prev,
    amount: Math.round(amount * 100) / 100,
    categoryId,
    date: patch.date === undefined ? prev.date : patch.date,
    ...(note ? { note } : {}),
    // 2026-11-29（G14）：改动即刷新条目时间戳，条目级合并才知道「这一条更新了」
    updatedAt: Date.now()
  };
  const out = [...list];
  out[idx] = next;
  if (!writeRaw(LEDGER_KEYS.entries, out)) return null;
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
  const list = loadRecords();
  if (!list.some((e) => e.id === id && !isTombstoneRecord(e))) return false;
  return writeRaw(LEDGER_KEYS.entries, withTombstone(list, id, Date.now()));
}

/** 保存预算；storage 写失败返回 null（调用方必须提示，不能假装已保存）。 */
export function saveBudget(budget: LedgerBudget): LedgerBudget | null {
  const out: LedgerBudget = {};
  if (typeof budget.monthly === 'number' && Number.isFinite(budget.monthly) && budget.monthly > 0) {
    out.monthly = Math.round(budget.monthly * 100) / 100;
  }
  if (typeof budget.daily === 'number' && Number.isFinite(budget.daily) && budget.daily > 0) {
    out.daily = Math.round(budget.daily * 100) / 100;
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
  const list = loadCategories();
  if (!list.some((c) => c.id === id)) return false;
  const used = loadEntries().some((e) => e.categoryId === id);
  // 有条目在用就不让删：删掉会让历史账目挂在一个不存在的分类上，
  // 统计时按「其他」兜底会让用户以为金额算错了。
  if (used) return false;
  return writeRaw(LEDGER_KEYS.categories, list.filter((c) => c.id !== id));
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