/**
 * 用户数据云同步：localStorage ←→ WorkBuddy 云数据库（user_kv 表）。
 *
 * 数据流（2026-10-13 H5 迁移后）：本地 storage ←→ 云数据库 user_kv（一行一个同步键），
 * 身份由 cloud.auth 会话在请求层自动附带，服务端按 owner_id（RLS）隔离。
 * 策略不变：per-key 时间戳 + 服务端「新者赢」（防旧设备覆盖新数据）；
 * 启动/登录后拉取远端较新的 key 覆盖本地（跨设备恢复）。
 *
 * 【迁移前是什么】此前走同源 `/api/user/data`(拉) / `/api/user/sync`(推)，
 * 而发布环境是静态文件网关，这两个端点恒 404/501 —— **跨设备同步从未真正工作过**
 * （2026-10-05 实测：登录页 172 秒内失败 9 次、控制台零输出）。现已整体换成云数据库。
 *
 * 重要：本模块运行于 Taro 引擎就绪之前的模块加载期，因此一律使用原生 localStorage 直读直写，
 * 绝不经过 Taro.setStorageSync——模块加载期 Taro API 可能尚未注入，会静默失败导致恢复失效（已踩坑验证）。
 * 仅 H5 生效：weapp 走微信 openid + 云数据库，不进本模块。
 *
 * 登录态门禁：云数据库请求必须带会话。未登录 → 推送直接跳过（不是故障）；
 * 登录成功 → onAuthStateChange 触发「先拉后推」；会话过期 → 推送自然停。
 *
 * 恢复时序：启动拉取是异步的，**不保证「先于首屏」**——调用方须 `await initCloudSync()`
 * 或 `await cloudSyncReady()` 之后，再渲染 / 重放依赖云端恢复的界面（语言 / 主题 / 字号等）。
 */
import Taro from '@tarojs/taro';
import { getSession, onAuthStateChange } from './cloudAuth';
import { kvDeleteKeys, kvGetAll, kvGetVersions, kvSetMany } from './cloudDb';
import type { KvRow, KvVersion } from './cloudDb';
import { classifyPullWithSkew, estimateClockSkew, isClockSkewed, mergeConflicts, snapshotConflictValue, withoutConflicts, withoutResolvedConflicts, valueHash, type ClockSample, type SyncConflict, type SyncConflictTarget } from '../utils/syncConflict';
import {
  SYNC_MERGE_SPECS,
  applyItemOverride,
  deepEqual,
  hasMergeSpec,
  itemIdOf,
  mergeBySpec,
  toEpoch
} from '../utils/mergeItems';
import type { MergeSpec } from '../utils/mergeItems';
import { filterSyncFamilyKeys, syncKeyFamilyBase } from '../utils/syncKeyFamily';

const META_KEY = 'cloud-sync-meta'; // { [storageKey]: ts } 本地各 key 最后一次确认同步的时间
const CONFIRM_KEY = 'cloud-sync-confirm'; // { [storageKey]: hash } 各 key 上次成功推送的值哈希（冲突检测用）
const CONFLICT_KEY = 'cloud-sync-conflict'; // SyncConflict[] 待用户裁决的同步冲突（持久化，刷新不丢提示）
const SYNC_INTERVAL = 30_000; // 兜底轮询：每 30 秒「先拉一次、再推一次」（2026-11-05 SY-03）
const DEBOUNCE = 1500; // 写入后防抖 1.5 秒再推，合并连续写入
const PULL_TIMEOUT_MS = 8000; // 启动拉取超时（SDK 请求自行 abort，避免悬挂）

/** 需要上云的 key（与 src 内实际使用一一对应；设备级隐私同意不上云）。
 * 2026-10-31 起导出：数据保险箱（prefs 页全量导出/导入）按这份清单收集，别再写第二份。 */
export const SYNC_KEYS = [
  'shoppingList',     // 购物清单
  'dailyPlanStore',   // 日程/待办
  'browseHistory',    // 浏览历史
  'newsFeedback',     // 资讯反馈
  'news-interests',        // AI 精选兴趣标签
  'news-interests-custom', // AI 精选自定义关键词
  'activity-log',     // 活动记录
  'learnStore',       // 学习进度
  'ai-memory',        // AI 记忆
  'user-settings',    // 我的页设置
  'user-city',        // 城市
  'collectionStore',  // 收藏库（收件箱确认入库）
  'usage-voice',      // 语音用量月度计数
  'feature-usage',    // 功能记账：按天聚合的各功能真实调用次数（2026-10-24）
  'aiAssistantLog',   // 悬浮球 AI 对话（限长 60）
  'brand-theme',      // 主题
  'app-lang',         // 语言
  'ui-scale',          // 字号
  'user-avatar',       // 头像（2026-10-26 接云存储：H5 存 `cloud:<对象键>`，跨设备重取签名 URL；
                       //   小程序端存本地路径，别端读到不认识的值时按无头像处理，不裂图）
  // 记账（2026-12-02 起）：条目**按月分片**，键名形如 'ledgerEntries#2026-12'，
  //   属于键族（见 utils/syncKeyFamily.ts）⇒ 不再是 SYNC_KEYS 里的固定字面量。
  //   为什么分片：云端 KV 单值上限 512KB，整个账本挤一个键 ⇒ 超限后服务端**静默丢弃**
  //   该行 ⇒ 那一端永远停在旧版本 ⇒ **账本静默分叉**。分片后单键只装一个月。
  //   旧的单键 'ledgerEntries' **刻意不在列表里**：迁移后本机不再写它，
  //   云端那份旧行也应被忽略（否则那个超大键会一直触发「已跳过同步」提示）。
  'ledger-categories', // 记账分类（含用户增删改）
  'ledgerBudget',      // 记账预算（日/月上限）
  // 自选股（2026-10-25）：跨设备同步 —— 手机上加了茅台，平板打开就该看到。
  // 字符串数组（≤8 项腾讯代码），体积可忽略； quotes.ts 的 WATCHLIST_KEY 是唯一写入方。
  'watchlist',
  // 追踪关键词（2026-10-31）：用户盯的词，跨设备一致（与自选股 watchlist 是两码事，键名刻意区分）。
  // briefing-archive 刻意不同步：7 天整包晨报太重，且存档是端上体验，不是要带着走的数据。
  'intel-watchlist',
  // 运动（2026-10-28）：跑步记录 + 周目标。与记账同款拆两个 key ——
  // 记录写入频繁、周目标几乎不改，分开才不会互相覆盖。
  'sportRuns',
  'sport-goal-km',
  // ── 2026-10-30 补齐：这些键**写了本地存储却没进 SYNC_KEYS** ──
  // 后果：换设备 / 重装 / 清缓存 ⇒ 这份数据静默消失（用户视角：功能像坏了，
  // 而界面不提示任何东西）。与「webSearch 打不存在的 PG 函数」同族：
  // 通路断在暗处，用户只看到「数据没了」。
  // 判据：键里装的是**用户自己的内容或权益状态**，且**跨设备有意义**。
  // 明确**不**纳入的（各带理由）：
  //   · mb-cat-affinity-ab / mb_ai_audio_trace —— A/B 分流与追踪计数器，代码注释已写明不上云；
  //   · privacy-consent / sxm-privacy-consent / location-cross-border-consent —— 合规同意，设备级；
  //   · onboarded-v2 / burst-banner-dismissed / sxm-phone-bind-* —— 引导与弹窗展示状态，设备级；
  //   · llm-conversation-id / subscribeStat / subscribeDeny / mb-sub-auth-at —— 会话与实验分流；
  //   · briefingDailyCache / library-open-history / sxm-dial-code / sxm-remember-login —— 缓存与设备偏好；
  //   · h5-subscription —— **派生值**（真值在 orders 表，由订阅回放算出来）；同步缓存反而会与回放打架。
  'learnCommunityStore',  // 学习社区动态 + 打卡（社区页换设备要能接着发）
  'learnAchievements',    // 学习成就徽章（已解锁时间）
  'learnNickname',        // 学习昵称
  'habitStore',           // 习惯守护（连续天数/目标）
  'readStreakStore',      // 阅读连续天数
  'mb-brief-streak',      // 晨报连续天数
  'mb_news_blocklist',    // 资讯屏蔽词（换设备后被屏蔽的内容不能复活）
  'mb-cat-affinity',      // 类目亲和度（影响资讯排序偏好）
  'mb-prefs',             // 内容偏好（科学/文化/健康…，selectByPreference 要用）
  'mb_personalization',   // 个性化开关与画像
  'ai_chat_usage',        // AI 对话本地用量计数（配额显示要一致）
  'notify-log',           // 通知历史
  'mb_tts_voice',         // 语音音色偏好
  'hotspot-disabled-sources', // 资讯来源开关（用户关掉了哪些源；换设备后不该"复活"）
  'mb_renew_remind',      // 续费提醒开关（权益相关提醒）
  'mb_renew_remind_day',  // 续费提醒节流日期
  'mb_locked_price',      // 早鸟终身锁价（2026-10-30 补：**权益**，不派生自 orders 表 ⇒ 不会自动恢复；
                          //   不同步 ⇒ 换设备后用户看到现价，早鸟权益消失）
  // ── 2026-11-29（G14）：题库与答题进度接入跨设备同步 ──
  // 此前这两项登记在 verify-h5-coverage 的 DEVICE_ONLY_KEYS 里，并写了「到期条件」：
  // 「题库接入 cloudSync / SYNC_KEYS 的那一笔必须删除该条目并挪进 CROSS_DEVICE_KEYS」。
  // 这一笔就是那笔 PR ⇒ 到期条件已到，豁免必须解除（否则题库会永久跳过「换设备是否失忆」的检查）。
  // ⚠️ 待办（不在本文件范围内，需登记）：verify-h5-coverage.mjs 里删掉 questionBank /
  //   questionBankProgress 两条 DEVICE_ONLY_KEYS，并加进 CROSS_DEVICE_KEYS。
  'questionBank',          // 题库本地仓储（题目有稳定 id 与 updatedAt ⇒ 走条目级合并）
  'questionBankProgress'   // 题库答题记录 / 错题本（累计计数 ⇒ 计数型字段取大，不是 LWW）
] as const;

/**
 * 已从 SYNC_KEYS 移除、但**仍可能出现在持久化冲突记录里**的键（2026-12-09）。
 *
 * 为什么要单列：冲突记录持久化在 `cloud-sync-conflict`，旧版本留下的条目不会因为
 * 删键而消失；而 `t('sync.key.<键>')` 缺词时会**原样返回内部键名**，
 * 用户看到的就是 `sync.key.briefingChatLog` 这种串（2026-12-09 截图即此）。
 * 标签门禁 verify:sync 按「SYNC_KEYS ∪ LEGACY_SYNC_KEYS」断言全集，
 * 下一个新增键或下一个退役键都必须有中英可读名。
 *
 * 事实依据：`git log -S` 扫过 cloudSync.ts 全部 36 个历史版本，被移除的同步键只有
 * `briefingChatLog`（2026-11-22 死键清理，PRD.md 第 12 节第 15 条）。
 */
export const LEGACY_SYNC_KEYS = [
  'briefingChatLog',
  // 2026-12-02（按月分片）：整个账本从**一个** `ledgerEntries` 键改成 `ledgerEntries#YYYY-MM`。
  //   旧键刻意不再同步（迁移后本机不写它），但它仍会出现在**已持久化的冲突记录**里
  //   （`cloud-sync-conflict` 是旧版本写下的），缺标签时用户看到的就是 `sync.key.ledgerEntries`。
  'ledgerEntries'
] as const;

/**
 * 该键是否参与同步：SYNC_KEYS 里的精确键，**或**某个键族的成员（2026-12-02）。
 *
 * ⚠️ 这是同步层「认不认这个键」的**唯一判定入口** ——
 *   凡是原来写 `(SYNC_KEYS as readonly string[]).includes(key)` 的地方
 *   （hasNewerRemote / applyRemoteData / hookStorage.markDirty …）都必须换成它，
 *   否则键族成员（分片键）会被**静默丢弃**：不上行、也不下行，
 *   看起来「同步正常」，实际永远单向 ⇒ 又一次静默分叉。
 */
export function isSyncKey(key: string): boolean {
  if ((SYNC_KEYS as readonly string[]).includes(key)) return true;
  return syncKeyFamilyBase(key) !== null;
}

/**
 * 归一化基键：键族成员取它的 base（占位值/合并规则/冲突摘要/标签都按基键取），
 * 普通键取自己。
 */
export function syncKeyBase(key: string): string {
  return syncKeyFamilyBase(key) || key;
}

/**
 * 本机**实际存在**的键族成员（键族是动态的，不能写死在 SYNC_KEYS 里）。
 *
 * 同步层读写的是 `window.localStorage`（H5 的最终落点，见 hookStorage 的注释），
 * 所以这里枚举 localStorage 的键；非 H5 环境返回空数组（同步本就是 H5-only）。
 */
export function listLocalFamilyKeys(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const ls = window.localStorage;
    const keys: string[] = [];
    // 标准做法：length + key(i)（Chrome/Firefox 都支持）。
    if (typeof ls.length === 'number' && typeof ls.key === 'function') {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k) keys.push(k);
      }
    } else {
      // 退化路径：测试替身（只实现 getItem/setItem）⇒ 用 Object.keys 取。
      for (const k of Object.keys(ls as unknown as Record<string, unknown>)) keys.push(k);
    }
    return filterSyncFamilyKeys(keys);
  } catch (err) {
    console.warn('[cloudSync] list family keys failed:', err);
    return [];
  }
}

/**
 * 本机要参与同步的**全部**键：固定键 + 本机存在的键族成员。
 *
 * 凡是原来 `for (const k of SYNC_KEYS)` 的地方（collectLocal / 账号隔离 / 还原）
 * 都要换成它 —— 否则键族成员不会被推送、也不会被隔离
 * （切账号后旧账号的账目留在本机 ⇒ 串号，这正是 2026-11-05 记过的 B1 事故）。
 */
export function listSyncKeys(): string[] {
  const out: string[] = [...(SYNC_KEYS as readonly string[])];
  for (const k of listLocalFamilyKeys()) {
    if (!out.includes(k)) out.push(k);
  }
  return out;
}

/**
 * 该键的条目级合并规则（键族成员按**基键**取，2026-12-02）。
 *
 * 为什么解析放在这里而不是 mergeItems：mergeItems 是**纯模块**（不 import 任何
 * 业务模块，好放进 vm 里直接跑断言），键族表是同步层的概念 ⇒ 边界不越。
 *
 * 不做族解析的后果：分片键取不到合并规则 ⇒ 走**整键覆盖** ⇒
 * 两台设备各记一笔就会互相抹掉条目（比不分片更糟）。
 */
function mergeSpecFor(key: string): MergeSpec | undefined {
  const direct = SYNC_MERGE_SPECS[key];
  if (direct) return direct;
  const base = syncKeyFamilyBase(key);
  return base ? SYNC_MERGE_SPECS[base] : undefined;
}

/** 该键是否走条目级合并（键族成员按基键取） */
function hasMergeSpecFor(key: string): boolean {
  if (hasMergeSpec(key)) return true;
  const base = syncKeyFamilyBase(key);
  return !!base && hasMergeSpec(base);
}

/**
 * 给定一批键，返回它们的条目级合并规则（键族成员按基键取）。
 *
 * 给「保险箱导入」用：它要在**合并**而不是覆盖的前提下写回备份里的分片键 ——
 * 没有规则就会整键覆盖 ⇒ 导入一次备份就把本机该月的账目抹掉。
 */
export function mergeSpecsForKeys(keys: readonly string[]): Record<string, MergeSpec> {
  const out: Record<string, MergeSpec> = {};
  for (const k of keys || []) {
    const spec = mergeSpecFor(k);
    if (spec) out[k] = spec;
  }
  return out;
}

/**
 * removeStorageSync 之后的占位值 —— 必须与该 key 的**真实存储类型**一致。
 *
 * 语义：删除某个 SYNC_KEYS 后写回一个「空值」，让删除动作也能同步到云端
 * （collectLocal 会对 ''/null/undefined 跳过，不写占位就同步不出去）。
 *
 * 类型依据（逐 key 读写入点确认，2026-10-08；2026-11-29 按真实类型补正）：
 *   · 数组类 → `[]`：列表/日志/集合类 key，各处 setStorageSync 写入的都是数组。
 *   · 对象类 → `{}` 或**该键真实的空形状**。
 *   · 标量类 → `''`：城市/用量/主题/语言/字号，写入的是字符串（既非列表也非对象）。
 *
 * ⚠️ 2026-11-29（G14 P0 止血）：**对象型键的占位值此前写成了 `[]`** ——
 *   `dailyPlanStore` 与 `learnStore` 被放在「数组类」注释块下，但它们的真实类型是**对象**
 *   （dailyPlan.ts 的 DailyPlan = { events, todos }；learn.ts 的 LearnStore = { progress, streak, ... }）。
 *   墓碑落地路径（applyRemoteData 的 rawSet(base, JSON.stringify({data: placeholder}))）
 *   会把 `[]` 写进去 ⇒ readLearnStore() 拿到 [] ⇒ **学习进度整体清空**；
 *   readPlan() 拿到 [] ⇒ **日程待办全丢**。这不是理论风险：只要另一端删除过这个键就会触发。
 *   现在按真实类型写：对象型键一律用**它的真实空形状**。
 *
 * 注意：当前没有任何调用点会单独 remove 这些 key —— 全仓 removeStorageSync 只命中
 * pages/history 的 browseHistory（数组，写 `[]` 正确）与两个不在 SYNC_KEYS 里的 affinity key，
 * 而 pages/mine 的 clearStorageSync 走的是 Taro H5 的 localStorage.clear()、不经过本钩子。
 * 因此这是**防御性修复**，不是线上故障。
 */
const REMOVE_PLACEHOLDER: Record<string, unknown> = {
  // 数组类
  shoppingList: [],
  // 对象型键（G14）：日程/待办是对象 { events, todos }，占位必须是对象 ⇒
  // 写成 [] 会让 readPlan() 拿到非数组，整个日程待办消失。
  dailyPlanStore: { events: [], todos: [] },
  browseHistory: [],
  newsFeedback: [],
  'news-interests': [],
  'news-interests-custom': [],
  'activity-log': [],
  // 对象型键（G14）：学习进度是对象 { progress, streak, ... }，占位必须是对象 ⇒
  // 写成 [] 会让 readLearnStore() 判定「不是对象」⇒ **学习进度整体清空**。
  learnStore: { progress: {}, streak: { days: [] } },
  'ai-memory': [],
  collectionStore: [],
  aiAssistantLog: [],
  sportRuns: [],
  'mb_news_blocklist': [],
  'mb-cat-affinity': [],
  'notify-log': [],
  // 2026-10-30 补齐（此前这 5 个键漏了占位值 ⇒ 万一整键被删除，删除动作同步不出去，
  // 云端会留着旧数据）。类型逐个读写入点确认：ledgerEntries / ledger-categories 是数组、
  // ledgerBudget 是 { 日上限, 月上限 } 对象、watchlist 是字符串数组、user-avatar 是字符串。
  'ledgerEntries': [],
  'ledger-categories': [],
  'ledgerBudget': {},
  'watchlist': [],
  'intel-watchlist': [],
  'user-avatar': '',
  // 对象类
  'user-settings': {},
  // 功能记账是 `{ 'YYYY-MM-DD': { chat: n } }` 的对象，占位必须是空对象；
  // 写成 '' 会被 parseBuckets 当成空账本 —— 删除动作传不出去，云端留着旧计数。
  'feature-usage': {},
  // 2026-11-29（G14）：题库与答题进度接入同步 ⇒ 占位必须与它们的文档结构一致
  // （questionBankRepo / questionBankProgress 的 { version, ... } 形状），
  // 写成 [] 会被 readDoc 判成「损坏数据」并抛错。
  questionBank: { version: 1, questions: [] },
  questionBankProgress: { version: 1, entries: [] },
  // 2026-10-30 补齐的 15 个键：占位值必须与**该键真实存储类型**一致
  // （逐个读写入点确认：achievements 存 id→ISO 映射、brief-streak 存 { last, count }、
  //  ai_chat_usage 存 { day, used }、prefs 存 UserPrefs、habit/readStreak 存对象）。
  'learnCommunityStore': {},
  'learnAchievements': {},
  'habitStore': {},
  'readStreakStore': {},
  'mb-brief-streak': {},
  'mb-prefs': {},
  'mb_personalization': {},
  'ai_chat_usage': {},
  'mb_locked_price': {},
  // 标量类
  'user-city': '',
  'usage-voice': '',
  'brand-theme': '',
  'app-lang': '',
  'ui-scale': '',
  'sport-goal-km': '',
  'learnNickname': '',
  'mb_tts_voice': '',
  'mb_renew_remind_day': '',
  // 资讯来源开关：存储形态是数组（关掉的源名），占位必须是空数组 ——
  // 写成 '' 会让云端把它当"未设置"，用户清空开关后另一端不会跟着恢复成全部开启
  'hotspot-disabled-sources': [],
  // 布尔类（开关）：占位必须是布尔，写成 '' 会被读取端当成「未设置」
  'mb_renew_remind': false
};

/**
 * 取某个键的「删除占位值」—— 键族成员按**基键**取（2026-12-02）。
 *
 * 为什么：分片键（ledgerEntries#2026-12）不在 REMOVE_PLACEHOLDER 里，
 * 而它们的真实存储类型与基键一致（都是数组）⇒ 取基键的占位 `[]`。
 * 若这里返回 undefined，分片被删空时会写出 `undefined` 占位 ⇒ 云端拿到坏值。
 */
function removePlaceholderFor(key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(REMOVE_PLACEHOLDER, key)) return REMOVE_PLACEHOLDER[key];
  const base = syncKeyFamilyBase(key);
  if (base && Object.prototype.hasOwnProperty.call(REMOVE_PLACEHOLDER, base)) return REMOVE_PLACEHOLDER[base];
  return undefined;
}

/** 用户把某个数组键写成 `[]` 时自动视为显式删除：下一轮推送允许推空并产生墓碑（2026-11-05，SY-05）。
 *
 *  为什么需要：shoppingList / browseHistory / intel-watchlist / ledger-categories 等没有页面级
 *  `syncNow(force)` 调用点，删最后一条后 `collectLocal` 会跳过空数组 ⇒ 删除只在本地生效，
 *  换设备后云端旧值又把它拉回来（「删了又复活」）。
 *
 *  只覆盖数组：对象空值本来就会推；标量 `''` 的墓碑化会改变「清空城市」等语义，留待单独评审（PR-5）。
 */
const autoForceEmptyKeys = new Set<string>();

/**
 * 与 collectLocal 的跳过口径对齐：把「空值」视为需要强制删除。
 *
 * 2026-11-29（G14 P0）：此前只认「空数组」⇒ **对象型键的空值走不到这条路径**：
 *   · 空数组 → 视为「用户删空了」→ 推空 + 推墓碑（删除才能跨设备生效）；
 *   · 对象型键（dailyPlanStore / learnStore / feature-usage / ledgerBudget…）删空后是
 *     「空对象」，此前既不会被标成强制删除，也不会被 collectLocal 跳过
 *     ⇒ 「本机删掉了却同步不出去」。
 * 现在按**该键的真实占位形状**判定：与 REMOVE_PLACEHOLDER[key] 深相等 ⇒ 就是空值。
 * （占位值本身已在 G14 里按真实类型补正 —— 对象型键不再是 []。）
 */
function isSyncEmptyValue(key: string, v: unknown): boolean {
  // 空数组（自选股/浏览历史等列表清空）—— 这一条是 verify:watchlist-sync 盯着的老保护，语义不变
  if (Array.isArray(v) && v.length === 0) return true;
  if (v && typeof v === 'object') {
    const placeholder = removePlaceholderFor(key);
    if (placeholder === undefined) return false;
    return deepEqual(v, placeholder);
  }
  return false;
}

/** 键级冲突记录里允许保存的「本机那一份」的最大序列化长度（字符）。
 *  为什么有上限：冲突记录持久化在 localStorage，把整个键抄一份会让记录体积翻倍
 *  （ai-memory / browseHistory 这类键能到几百 KB）⇒ 超出就只保留键名展示。 */
const KEY_CONFLICT_SNAPSHOT_MAX = 1024;

/**
 * 键级冲突的「本机那一份」快照（返回 undefined = 不存值，只留 ConflictSideSnapshot）。
 *
 * ⚠️ 返回 undefined **不代表本机没有这个键**：键级冲突的判定前提就是本机有值
 * （classifyPull 见 utils/syncConflict.ts 的矩阵）。调用方必须同时写入
 * `localSnapshot`（state='too-large'），否则渲染层会把「快照没存」误报成「已删除」。
 */
function smallSnapshot(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== 'object') return v;
  try {
    const s = JSON.stringify(v);
    return s.length <= KEY_CONFLICT_SNAPSHOT_MAX ? v : undefined;
  } catch {
    return undefined; // 循环引用等异常值：不存，别让冲突记录写不进去
  }
}

let pushTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let pulling = false;
/** 「启动恢复完成」信号：initCloudSync() 返回它，也供 cloudSyncReady() 读取 */
let readyPromise: Promise<void> | null = null;
/** 连续「硬失败」次数：带 PostgreSQL 错误码的失败（表不存在 42P01 / 权限 42501 等）
 *  属于**不会自愈**的故障 —— 与网络抖动（抛错，下一轮照常重试）区分开。
 *  为什么需要它：云数据库若缺表/缺策略，每次防抖+轮询都会打一次，30 秒一次地刷 warn
 *  既查不到重点也耗流量。连续 DB_FAIL_LIMIT 次就停掉轮询并 console.error 一次说清楚。 */
let hardFailures = 0;
let syncDisabled = false;

/* ---------------- 运行期同步排除（2026-11-04，P0：撤回健康同意被架空） ----------------
 *
 * 事故：`sportRuns`（含 GPS 轨迹）在 SYNC_KEYS 里，pushNow 每 30s 把本地所有同步键
 * 整包上传；而撤回健康数据同意只删了本地同意标记 ⇒ 撤回后轨迹继续外传，
 * 与「撤回后不再记录新数据」的告知不一致（敏感个人信息）。
 *
 * 为什么不是直接把 `sportRuns` 从 SYNC_KEYS 删掉：用户**重新授权**后仍应恢复跨设备备份。
 * 所以排除是**运行期状态**：撤回时置位、重新同意时清除，并要求跨刷新生效
 * （由 app 入口在 initCloudSync 之前按当前同意状态调用 setSyncKeyExcluded）。
 *
 * 排除表命中时四处都要短路，缺一处就还有一条出网路径：
 *   collectLocal（不打包）→ markDirty（不排推送）→ applyRemoteData（不把云端副本拉回本机）
 */
const runtimeExcludedKeys = new Set<string>();

/** 设置某同步键是否排除出同步（撤回/重新授权时调用；立即生效） */
export function setSyncKeyExcluded(key: string, excluded: boolean): void {
  if (excluded) {
    runtimeExcludedKeys.add(key);
    // 撤回瞬间取消**尚未发出**的防抖推送，否则 1.5s 后还会按旧计划发一次带轨迹的请求
    cancelPendingPush();
  } else {
    runtimeExcludedKeys.delete(key);
  }
}

/** 某同步键当前是否被排除（供 UI/门禁读取） */
export function isSyncKeyExcluded(key: string): boolean {
  return runtimeExcludedKeys.has(key);
}

/** 串行化推送：撤回同意要求「在途推送要么等完、要么丢弃」，不允许两次 push 并发跑。
 *  同时保证排队的那一次读到的是**最新**排除表，而不是过期快照。 */
let pushInFlight: Promise<void> | null = null;

/** 取消尚未发出的防抖推送（撤回同意时用：别让撤回后还有一次出网） */
export function cancelPendingPush(): void {
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
}

/** 等待当前在途推送结束（撤回同意时先等它落地，再删云端副本） */
export async function waitForPushIdle(): Promise<void> {
  if (!pushInFlight) return;
  try {
    await pushInFlight;
  } catch {
    // doPush 内部已按失败语义处理，这里只等它收尾
  }
}

/* ---------------- 熔断可见化（2026-11-04，缺陷 X6） ----------------
 *
 * 事故：云数据库缺表/缺策略等硬故障连续 5 次后 `disableSync()` 只 console.error，
 * 页面照常显示「已登录、已同步」，用户以为数据在云上，换设备才发现没有。
 *
 * 修复：熔断状态暴露给 UI（常驻提示 + 手动重试）；重试会重新开始轮询，
 * 仍失败则继续熔断并如实返回 false。本地数据始终不受影响。
 */
export interface SyncDisabledState {
  disabled: boolean;
  reason: string;
  at: number;
  failures: number;
}

let syncDisabledState: SyncDisabledState = { disabled: false, reason: '', at: 0, failures: 0 };
const syncDisabledListeners = new Set<(state: SyncDisabledState) => void>();

function emitSyncDisabled(): void {
  const snapshot = syncDisabledState;
  syncDisabledListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch (err) {
      console.warn('[cloudSync] disabled listener failed:', err);
    }
  });
}

export function getSyncDisabledState(): SyncDisabledState {
  return syncDisabledState;
}

export function subscribeSyncDisabled(cb: (state: SyncDisabledState) => void): () => void {
  syncDisabledListeners.add(cb);
  cb(syncDisabledState);
  return () => {
    syncDisabledListeners.delete(cb);
  };
}

/** 手动重试同步：解除熔断、重启轮询并立即拉推一次；返回是否成功 */
export async function retrySync(): Promise<boolean> {
  syncDisabled = false;
  hardFailures = 0;
  syncDisabledState = { disabled: false, reason: '', at: 0, failures: 0 };
  emitSyncDisabled();
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => void pollTick(), SYNC_INTERVAL);
  await pullRemote();
  await pushNow();
  if (hardFailures > 0) {
    syncDisabled = true;
    syncDisabledState = {
      disabled: true,
      reason: '手动重试仍失败（云端不可达或缺少表/策略）',
      at: Date.now(),
      failures: hardFailures
    };
    emitSyncDisabled();
    return false;
  }
  return true;
}

function disableSync(reason: string) {
  syncDisabled = true;
  syncDisabledState = { disabled: true, reason, at: Date.now(), failures: hardFailures };
  emitSyncDisabled();
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  console.error(
    `[cloudSync] 连续 ${DB_FAIL_LIMIT} 次云数据库失败，已停止轮询（跨设备同步当前不可用），本地数据不受影响。` +
      `首次失败原因：${reason}`
  );
  // 熔断不能只写控制台：用户在任何页面都应看到一次明确提示（缺陷 X6）。
  const isEn = String(taroUnwrap(rawGet('app-lang')) || '') === 'en';
  void Taro.showToast({
    title: isEn ? 'Sync paused — your local data is safe' : '跨设备同步已暂停，本地数据安全',
    icon: 'none',
    duration: 4000
  });
}
const DB_FAIL_LIMIT = 5;

// ---- 原生 localStorage 封装（模块加载期可用，不依赖 Taro） ----
// 注意：Taro H5 的存储是信封格式——setStorageSync 写入 JSON.stringify({ data: 值 })，
// getStorageSync 只认带 data 属性的信封对象（裸值会被当「非 Taro 数据」返回空）。
// 因此恢复数据必须按信封格式写入，读取时解信封，否则页面读到的一律是空（已踩坑验证）。
function rawGet(key: string): string {
  // 有意静默：localStorage 在隐私模式 / 被禁用时会直接抛错，这里按「无数据」降级即可；
  // 该函数在每次存储读写时都会命中，warn 只会刷屏，且调用方对「要用到的数据缺失」另有兜底。
  try { return window.localStorage.getItem(key) || ''; } catch { return ''; }
}
/** 内部写盘标记：pull / 推送确认 / 隔离搬迁写的不是「用户改动」，
 *  不能被下面的 storage 钩子当成新写入去抬时间戳（否则 pull 完立刻又推一遍）。 */
let internalStorageWrite = false;
function rawSet(key: string, value: string) {
  // 有意静默：与 rawGet 对称的写兜底。localStorage 不可用（被禁用 / 配额满）时，
  // 同步能力本身已失效；而「应用远端数据」这条关键路径另有 console.warn 兜底（见 applyRemoteData）。
  internalStorageWrite = true;
  try { window.localStorage.setItem(key, value); } catch { /* localStorage 被禁用（隐私模式）/ 配额满：静默兜底，关键路径另有 console.warn（见 applyRemoteData） */ }
  finally { internalStorageWrite = false; }
}
/** 内部删除：隔离/还原动作不是「用户删除」，不能触发删除占位值与推送。 */
function rawRemove(key: string) {
  internalStorageWrite = true;
  try { window.localStorage.removeItem(key); } catch { /* localStorage 被禁用（隐私模式）/ 配额满：隔离是尽力而为，失败也继续 */ }
  finally { internalStorageWrite = false; }
}
/** 按 Taro 语义读值：信封 { data } 解包返回，裸值原样返回 */
function taroUnwrap(raw: string): unknown {
  let item: unknown;
  // 有意静默：本地可能残留非 JSON 的裸值（历史数据），解析失败按「无值」跳过即可。
  try { item = JSON.parse(raw); } catch { return undefined; }
  if (item && typeof item === 'object' && !Array.isArray(item) && Object.prototype.hasOwnProperty.call(item, 'data')) {
    return (item as { data: unknown }).data;
  }
  return item;
}
function rawGetJSON<T>(key: string, fallback: T): T {
  const s = rawGet(key);
  if (!s) return fallback;
  // 有意静默：脏数据（非 JSON）降级为 fallback。readMeta 在**每次**存储写入时都会被调用，
  // 在此 warn 会随写入频率刷屏，故保持静默。
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

/**
 * 同步元数据按 **owner（账号 uid）隔离**（2026-11-03，自选股 P0 修复）。
 *
 * 事故：`cloud-sync-meta/confirm` 原来不带 uid，A 账号确认过 `watchlist` 后，
 * 换到 B 账号登录，B 的远端较新「空数组」被当成 clean 覆盖本地，且空数组又被回推云端 ——
 * 用户看到的现象就是「自选股突然没了」。
 * 现在：每个 uid 一份 meta/confirm；升级时把旧全局键**原样备份**再复制进首个 owner，
 * 不删除旧键（兼容读），任何账号都不会因迁移丢数据。
 */
let activeOwner: string | null = null;

function ownerKey(base: string): string {
  return activeOwner ? `${base}:${activeOwner}` : base;
}

/* ---------------- 换账号隔离（2026-11-04，缺陷 B1：隐私） ----------------
 *
 * 事故链：H5 退出登录只清了登录键，**业务同步键全部留在本机**；
 * 下一位用户登录后 initCloudSync 的「先拉后推」直接 collectLocal → kvSetMany，
 * 把上一位用户的数据（记账/收藏/运动/聊天记录…）推进新账号，属于跨账号数据串号。
 *
 * 修复原则：
 *   1. 本机业务数据有**明确的归属标记** `cloud-sync-owner`（谁登录时写下的）；
 *   2. 登录账号与标记不一致 → 先把旧数据整体搬进 `pii-quarantine-<旧owner>`，
 *      再允许新账号 pull/push（绝不静默）；
 *   3. push 前后各校验一次 owner，期间账号被切换 → 直接 abort，不写 confirm/meta。
 *
 * 隔离是**移动**（原 key 删除），不是复制：否则 collectLocal 仍会把旧数据推上去。
 * 归档键不在 SYNC_KEYS 里，后续同步不会再碰它。
 */
const OWNER_KEY = 'cloud-sync-owner'; // { owner, at } —— 本机业务数据归谁
const OWNER_NOTICE_KEY = 'cloud-sync-owner-notice'; // 最近一次换账号隔离提示（持久化，刷新不丢）
const QUARANTINE_PREFIX = 'pii-quarantine-';

export interface SyncOwnerNotice {
  kind: 'owner-switch';
  from: string;
  to: string;
  keys: number;
  quarantineKey: string;
  at: number;
}

const ownerNoticeListeners = new Set<(notice: SyncOwnerNotice | null) => void>();
let ownerNoticeCache: SyncOwnerNotice | null = rawGetJSON<SyncOwnerNotice | null>(OWNER_NOTICE_KEY, null);

function emitOwnerNotice(): void {
  const snapshot = ownerNoticeCache;
  ownerNoticeListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch (err) {
      console.warn('[cloudSync] owner notice listener failed:', err);
    }
  });
}

/** 当前待展示的「已换账号、旧数据已归档」提示（供 UI 订阅前读取） */
export function getSyncOwnerNotice(): SyncOwnerNotice | null {
  return ownerNoticeCache;
}

/** 用户确认看到提示后清掉（不删隔离数据；隔离数据留给用户人工找回） */
export function dismissSyncOwnerNotice(): void {
  ownerNoticeCache = null;
  rawSet(OWNER_NOTICE_KEY, '');
  emitOwnerNotice();
}

  /** 订阅换账号提示：订阅时立即回调一次当前值，返回取消订阅函数 */
  export function subscribeSyncOwnerNotice(cb: (notice: SyncOwnerNotice | null) => void): () => void {
    ownerNoticeListeners.add(cb);
    cb(ownerNoticeCache);
    return () => {
      ownerNoticeListeners.delete(cb);
    };
  }

  /* ---------------- 设备时钟偏差提示（G12，2026-11-27） ----------------
   *
   * 为什么要单独提示：整条「新者赢」都建立在 `client_ts`（**写入设备**的时钟）上。
   * 设备时钟被改 / 时区错 / NTP 没同步时，另一台设备的修改会被**静默覆盖**
   * （本地干净 → 走 overwrite，连冲突提示都不出）⇒ 用户的数据就这么没了。
   * 修复：拿服务端写库时间（updated_at）当参照，偏差超过阈值就不许静默覆盖，
   * 一律降级成冲突交给用户裁决 —— 并且**如实告诉用户去校准时间**。
   */
  export interface SyncClockSkewNotice {
    /** 设备时钟 − 服务端时钟（ms，正数 = 设备快） */
    skewMs: number;
    /** 本次采样条数 */
    samples: number;
    at: number;
  }

  const CLOCK_SKEW_KEY = 'cloud-sync-clock-skew';
  const clockSkewListeners = new Set<(n: SyncClockSkewNotice | null) => void>();
  let clockSkewCache: SyncClockSkewNotice | null = rawGetJSON<SyncClockSkewNotice | null>(CLOCK_SKEW_KEY, null);

  function emitClockSkew(): void {
    const snapshot = clockSkewCache;
    clockSkewListeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch (err) {
        console.error('[cloudSync] clock skew listener failed:', err);
      }
    });
  }

  /** 当前待展示的时钟偏差提示（供 UI 订阅前读取） */
  export function getSyncClockSkew(): SyncClockSkewNotice | null {
    return clockSkewCache;
  }

  /** 用户确认看到（或已校准时间）后清掉提示 */
  export function dismissSyncClockSkew(): void {
    if (!clockSkewCache) return;
    clockSkewCache = null;
    rawSet(CLOCK_SKEW_KEY, '');
    emitClockSkew();
  }

  /** 订阅时钟偏差提示：订阅时立即回调一次当前值 */
  export function subscribeSyncClockSkew(cb: (n: SyncClockSkewNotice | null) => void): () => void {
    clockSkewListeners.add(cb);
    cb(clockSkewCache);
    return () => {
      clockSkewListeners.delete(cb);
    };
  }

  /** 记录一次偏差观测：超过阈值才提示（正常偏差不该打扰用户） */
  function noteClockSkew(skewMs: number, samples: number): void {
    if (!isClockSkewed(skewMs)) return;
    const minutes = Math.round(Math.abs(skewMs) / 60000);
    // console.error 而非 console.warn：后者会被生产构建剔除，线上零痕迹（铁律）
    console.error(
      `[cloudSync] 设备时钟与服务端相差约 ${minutes} 分钟（${skewMs > 0 ? '设备快' : '设备慢'}）` +
      '⇒ "新者赢"的判定不可信，本轮已改为由用户裁决'
    );
    const prev = clockSkewCache;
    if (prev && Math.abs(prev.skewMs - skewMs) < 60 * 1000) return; // 没变化就不重复提示
    clockSkewCache = { skewMs, samples, at: Date.now() };
    rawSet(CLOCK_SKEW_KEY, JSON.stringify(clockSkewCache));
    emitClockSkew();
  }


/* ---------------- 单键超限提示（2026-11-04，缺陷 X5：512KB 静默丢弃） ----------------
 *
 * 事故：云端 `kv_set_many` 有硬约束 `pg_column_size(value) < 524288`，超限行**直接不写入**，
 * RPC 只返回「写入了几行」。客户端不比对行数，于是浏览历史/AI 记忆等大键
 * 「看着同步成功、换设备却没有」—— 用户只会认为数据丢了。
 *
 * 修复：推送前按 UTF-8 字节预估，超过 512KB 的键**不发**，落一条持久提示并在 UI 明示；
 * 该键不写 meta/confirm（下一轮仍会重试，直到用户清理或导出）。
 * 注意：不能用 `JSON.stringify(value).length` 估字节——中文 1 字符 = 3 字节，会低估 3 倍。
 */
const SIZE_NOTICE_KEY = 'cloud-sync-oversize-notice';
const SIZE_TOAST_KEY = 'cloud-sync-oversize-toast-at';
const KV_VALUE_LIMIT = 512 * 1024;
const SIZE_NOTICE_MAX_ITEMS = 20;

export interface SyncOversizeItem {
  key: string;
  bytes: number;
}

export interface SyncSizeNotice {
  kind: 'oversize';
  at: number;
  items: SyncOversizeItem[];
}

const sizeNoticeListeners = new Set<(notice: SyncSizeNotice | null) => void>();
let sizeNoticeCache: SyncSizeNotice | null = rawGetJSON<SyncSizeNotice | null>(SIZE_NOTICE_KEY, null);

function emitSizeNotice(): void {
  const snapshot = sizeNoticeCache;
  sizeNoticeListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch (err) {
      console.warn('[cloudSync] size notice listener failed:', err);
    }
  });
}

/** 当前待展示的「单键超过 512KB、未同步」提示 */
export function getSyncSizeNotice(): SyncSizeNotice | null {
  return sizeNoticeCache;
}

/** 用户确认后清掉提示（不清数据；下一次推送若仍超限会再次出现） */
export function dismissSyncSizeNotice(): void {
  sizeNoticeCache = null;
  rawSet(SIZE_NOTICE_KEY, '');
  emitSizeNotice();
}

export function subscribeSyncSizeNotice(cb: (notice: SyncSizeNotice | null) => void): () => void {
  sizeNoticeListeners.add(cb);
  cb(sizeNoticeCache);
  return () => {
    sizeNoticeListeners.delete(cb);
  };
}

/** UTF-8 字节数（含代理对处理），用于对齐云端 512KB 上限 */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4; // 代理对：两个 char 合计 4 字节
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** 同步值序列化后的字节数（无法序列化时按「超限」处理，宁可不传也不静默丢） */
function kvByteSize(value: unknown): number {
  try {
    return utf8Bytes(JSON.stringify(value) ?? 'null');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/** 记录超限键并（最多 6 小时一次）弹 toast；绝不静默 */
function recordOversize(items: SyncOversizeItem[]): void {
  if (items.length === 0) return;
  const prev = sizeNoticeCache?.items || [];
  const merged = new Map<string, number>();
  for (const it of prev) merged.set(it.key, it.bytes);
  for (const it of items) merged.set(it.key, it.bytes);
  sizeNoticeCache = {
    kind: 'oversize',
    at: Date.now(),
    items: Array.from(merged, ([key, bytes]) => ({ key, bytes })).slice(0, SIZE_NOTICE_MAX_ITEMS)
  };
  rawSet(SIZE_NOTICE_KEY, JSON.stringify(sizeNoticeCache));
  emitSizeNotice();
  console.error('[cloudSync] 单键超过 512KB，已跳过同步:', items);

  const now = Date.now();
  const lastToast = Number(rawGetJSON<{ at?: number }>(SIZE_TOAST_KEY, {}).at) || 0;
  if (now - lastToast < 6 * 3600 * 1000) return;
  rawSet(SIZE_TOAST_KEY, JSON.stringify({ at: now }));
  const isEn = String(taroUnwrap(rawGet('app-lang')) || '') === 'en';
  void Taro.showToast({
    title: isEn
      ? `${items.length} item(s) exceed 512KB and were not synced`
      : `有 ${items.length} 项数据超过 512KB，未同步`,
    icon: 'none',
    duration: 4000
  });
}

function readOwnerMarker(): string | null {
  const raw = rawGetJSON<{ owner?: unknown }>(OWNER_KEY, {});
  return typeof raw.owner === 'string' && raw.owner ? raw.owner : null;
}

function writeOwnerMarker(owner: string): void {
  rawSet(OWNER_KEY, JSON.stringify({ owner, at: Date.now() }));
}

function scopedKey(base: string, owner: string): string {
  return `${base}:${owner}`;
}

/**
 * 把本机所有业务同步键**移动**到 `pii-quarantine-<fromOwner>`（含未裁决冲突快照与同步元数据）。
 *
 * 同时清空该账号在本机的 meta/confirm：数据已经不在本机了，这些「已确认同步」时间戳若留着，
 * 下次切回该账号时 `remoteTs <= metaTs` 会让云端数据被跳过 —— 用户会以为数据丢了。
 * 元数据随隔离快照一起保存，切回时按原样恢复（含「有未推送修改」的信息，避免误判 clean）。
 */
function quarantineLocalPii(fromOwner: string): { quarantineKey: string; keys: number } {
  const quarantineKey = `${QUARANTINE_PREFIX}${fromOwner}`;
  const snapshot = rawGetJSON<Record<string, string>>(quarantineKey, {});
  let keys = 0;
  for (const k of listSyncKeys()) {
    const raw = rawGet(k);
    if (!raw) continue;
    snapshot[k] = raw; // 保留原始信封，可原样还原
    keys++;
    rawRemove(k);
  }
  // 冲突快照里含**远端明文**（旧账号数据），同样属于隐私数据，一并隔离
  const conflicts = rawGet(CONFLICT_KEY);
  if (conflicts) {
    snapshot[CONFLICT_KEY] = conflicts;
    rawRemove(CONFLICT_KEY);
  }
  const oldMeta = rawGet(scopedKey(META_KEY, fromOwner));
  const oldConfirm = rawGet(scopedKey(CONFIRM_KEY, fromOwner));
  if (oldMeta) {
    snapshot['__meta'] = oldMeta;
    rawSet(scopedKey(META_KEY, fromOwner), '{}');
  }
  if (oldConfirm) {
    snapshot['__confirm'] = oldConfirm;
    rawSet(scopedKey(CONFIRM_KEY, fromOwner), '{}');
  }
  if (keys > 0 || conflicts || oldMeta || oldConfirm) rawSet(quarantineKey, JSON.stringify(snapshot));
  // 内存态也要清：否则冲突提示仍展示旧账号的数据
  conflictCache = [];
  emitConflicts();
  // 旧账号的防抖推送必须取消，避免隔离后又被抢跑推一次
  if (pushTimer) {
    clearTimeout(pushTimer);
    pushTimer = null;
  }
  return { quarantineKey, keys };
}

/** 切到某账号时，把它上次离开本机时归档的数据放回来（本机已有同名 key 时不覆盖） */
function restoreQuarantineFor(owner: string): number {
  const quarantineKey = `${QUARANTINE_PREFIX}${owner}`;
  const snapshot = rawGetJSON<Record<string, string>>(quarantineKey, {});
  if (Object.keys(snapshot).length === 0) return 0;
  let restored = 0;
  // 2026-12-02：按**快照里的键**恢复，而不是按「本机现有的键」——
  //   键族成员（记账分片）是动态的：隔离时被搬走了 ⇒ 本机此刻**没有**这个键，
  //   按本机枚举会把它的归档永远留在隔离区（切回账号时账目不回来）。
  for (const k of Object.keys(snapshot)) {
    if (k === '__meta' || k === '__confirm') continue;
    if (!isSyncKey(k)) continue;
    const raw = snapshot[k];
    if (!raw || rawGet(k)) continue; // 本机已有当前数据：以现值为准，归档留作备份
    rawSet(k, raw);
    delete snapshot[k];
    restored++;
  }
  const metaPath = scopedKey(META_KEY, owner);
  const confirmPath = scopedKey(CONFIRM_KEY, owner);
  const meta = rawGetJSON<Record<string, number>>(metaPath, {});
  const confirm = rawGetJSON<Record<string, string>>(confirmPath, {});
  const archivedMeta = snapshot['__meta'];
  if (archivedMeta) {
    // 有意静默：归档数据损坏时保留空表即可，不能因此阻断登录
    try {
      Object.assign(meta, JSON.parse(archivedMeta) as Record<string, number>);
    } catch { /* 归档 __meta 损坏（非法 JSON）：保留空表即可，不能阻断登录 */ }
    delete snapshot['__meta'];
  }
  const archivedConfirm = snapshot['__confirm'];
  if (archivedConfirm) {
    try {
      Object.assign(confirm, JSON.parse(archivedConfirm) as Record<string, string>);
    } catch { /* 归档 __confirm 损坏（非法 JSON）：保留空表即可，不能阻断登录 */ }
    delete snapshot['__confirm'];
  }
  rawSet(metaPath, JSON.stringify(meta));
  rawSet(confirmPath, JSON.stringify(confirm));
  if (Object.keys(snapshot).length === 0) {
    rawRemove(quarantineKey);
  } else {
    rawSet(quarantineKey, JSON.stringify(snapshot));
  }
  return restored;
}

/** 登录态变化时调用：切 owner 前先把旧全局元数据备份并复制到新 owner（只做一次） */
export function setSyncOwner(uid: string | null | undefined): void {
  const next = uid || null;
  if (!next) {
    activeOwner = null;
    return; // 登出只解绑，不动数据：再次登录同一账号仍能看到自己的数据
  }
  if (next === activeOwner) {
    writeOwnerMarker(next);
    return;
  }

  const prevOwner = readOwnerMarker();
  activeOwner = next; // 先切命名空间：后续 meta/confirm 都写新账号的

  if (prevOwner && prevOwner !== next) {
    const q = quarantineLocalPii(prevOwner);
    // 若该账号上次在本机也留下过归档，先放回来：切回自己的账号应当能看到自己的数据
    const back = restoreQuarantineFor(next);
    if (back > 0) console.info('[cloudSync] 恢复本账号归档数据:', back, 'keys');
    const notice: SyncOwnerNotice = {
      kind: 'owner-switch',
      from: prevOwner,
      to: next,
      keys: q.keys,
      quarantineKey: q.quarantineKey,
      at: Date.now()
    };
    ownerNoticeCache = notice;
    rawSet(OWNER_NOTICE_KEY, JSON.stringify(notice));
    emitOwnerNotice();
    // 明确提示，不能静默：隔离发生在登录瞬间，toast 之外「我的」页还会常驻一条可关闭的提示
    try {
      Taro.showToast({ title: '已切换账号，本机旧数据已归档', icon: 'none', duration: 3000 });
    } catch { /* toast 在个别端不可用：提示失败不影响已经完成的账号隔离 */ }
    console.warn('[cloudSync] 账号切换，已隔离本机旧数据:', q.keys, 'keys ->', q.quarantineKey);
  } else if (!prevOwner) {
    // 首次启用归属标记：迁移旧全局 meta/confirm 进首个 owner（只做一次）
    for (const base of [META_KEY, CONFIRM_KEY]) {
      const scoped = `${base}:${next}`;
      if (rawGet(scoped)) continue; // 该账号已有自己的元数据，不覆盖
      const legacy = rawGet(base);
      if (!legacy) continue;
      const backup = `${base}-backup-${next}`;
      if (!rawGet(backup)) rawSet(backup, legacy); // 迁移前备份，只留一份最早的
      rawSet(scoped, legacy); // 兼容读：旧全局数据继续生效，但之后只写 owner 键
    }
  }

  writeOwnerMarker(next);
}

/** 会话账号与本机数据归属是否不一致（不一致 = 绝不允许该会话读写本机业务数据） */
function ownerMismatch(sessionOwner: string | null): boolean {
  const localOwner = readOwnerMarker();
  return !!sessionOwner && !!localOwner && localOwner !== sessionOwner;
}

function readMeta(): Record<string, number> {
  return rawGetJSON<Record<string, number>>(ownerKey(META_KEY), {});
}
function writeMeta(meta: Record<string, number>) {
  rawSet(ownerKey(META_KEY), JSON.stringify(meta));
}

/**
 * 某个 storage key 在本机的**最后确认同步时间**（ms）；没有记录返回 0。
 *
 * 2026-12-03：给账本墓碑清理当安全闸用 —— 只有「本机确认这片的删除已经同步出去」之后，
 * 才敢在过期后丢掉墓碑。没有这条，清理就只是拿时间赌别台设备不会回来。
 */
export function getKeySyncTs(key: string): number {
  const ts = readMeta()[key];
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : 0;
}

/** 读「上次成功推送的值哈希」表（2026-10-19 新增，旧版本没有此键 → 空表） */
function readConfirm(): Record<string, string> {
  return rawGetJSON<Record<string, string>>(ownerKey(CONFIRM_KEY), {});
}
function writeConfirm(confirm: Record<string, string>) {
  rawSet(ownerKey(CONFIRM_KEY), JSON.stringify(confirm));
}

/**
 * 待裁决的同步冲突（内存缓存 + 持久化）。
 * 持久化的理由：冲突常在「登录后拉取」时发现，用户可能先离开页面再处理；
 * 只存内存的话刷新一次提示就没了，而未裁决意味着该键同步一直停着。
 */
let conflictCache: SyncConflict[] = readConflictsFromStorage();
const conflictListeners = new Set<(list: SyncConflict[]) => void>();

/**
 * 老版本冲突记录的展示信息补齐（2026-12-09）。
 *
 * 旧版本只存 `localValue`，大值又被 smallSnapshot 丢掉 ⇒ 读回来只有 undefined，
 * 渲染层于是显示「本机：已删除」——但键级冲突的判定前提就是本机有值，这个结论是假的。
 * 这里用**当前**本机存储判方向：有原始串且能解析 ⇒ 至少给出形状/体积；
 * 原始串解析失败 ⇒ unreadable；确实没有 ⇒ missing。
 *
 * ⚠️ 只补展示字段，不改裁决语义：
 *   「保留本机」仍以当前存储为准（resolveSyncConflicts 不读 localValue），
 *   「采用云端」仍用 remoteValue / 重新拉取的最新值。
 */
function healConflictRecord(c: SyncConflict): SyncConflict {
  const next: SyncConflict = { ...c };
  if (!next.localSnapshot) {
    if (next.localValue !== undefined) {
      next.localSnapshot = snapshotConflictValue(next.localValue);
    } else if (!next.itemId) {
      const localRaw = rawGet(next.key);
      const localValue = localRaw ? taroUnwrap(localRaw) : undefined;
      next.localSnapshot = snapshotConflictValue(localValue, {
        maxSerializedChars: KEY_CONFLICT_SNAPSHOT_MAX,
        unreadable: !!localRaw && localValue === undefined
      });
      // 小值顺手补回快照：卡片能直接显示摘要；大值只留形状/体积，不再说「已删除」
      if (next.localSnapshot.state === 'present') next.localValue = smallSnapshot(localValue);
    } else {
      // 条目级旧记录缺 localValue：没有可展示的条目，但不能猜成「已删除」
      next.localSnapshot = { state: 'unknown' };
    }
  }
  if (!next.remoteSnapshot) next.remoteSnapshot = snapshotConflictValue(next.remoteValue);
  return next;
}

function readConflictsFromStorage(): SyncConflict[] {
  const raw = rawGetJSON<unknown>(CONFLICT_KEY, []);
  if (!Array.isArray(raw)) return [];
  // 形状校验：只认带 string key 的条目，脏数据整条丢弃（冲突提示丢了可以再检测，不可信数据不能留）
  return raw
    .filter(
      (c): c is SyncConflict =>
        !!c && typeof c === 'object' && typeof (c as { key?: unknown }).key === 'string'
    )
    .map(healConflictRecord);
}
function writeConflicts(list: SyncConflict[]) {
  rawSet(CONFLICT_KEY, JSON.stringify(list));
}
function emitConflicts() {
  const snapshot = conflictCache.slice();
  conflictListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch (err) {
      console.warn('[cloudSync] conflict listener failed:', err);
    }
  });
}

/** 当前待裁决的同步冲突快照（供 UI 订阅前读取） */
export function getSyncConflicts(): SyncConflict[] {
  return conflictCache.slice();
}

/** 订阅同步冲突变化：订阅时立即回调一次当前快照，返回取消订阅函数 */
export function subscribeSyncConflicts(cb: (list: SyncConflict[]) => void): () => void {
  conflictListeners.add(cb);
  cb(conflictCache.slice());
  return () => {
    conflictListeners.delete(cb);
  };
}

/**
 * 把外部产生的冲突并入待裁决队列（2026-11-29，G14）。
 *
 * 谁在用：数据保险箱导入（prefs 页）。导入一份旧备份时，同一条目在两端内容不同
 * 且判不出新旧 ⇒ 这属于**同一个「双端冲突」问题**，必须进同一个队列、
 * 复用同一个 UI（SyncConflictHint），不能另造一套弹窗。
 */
export function reportSyncConflicts(list: SyncConflict[]): void {
  if (!list || list.length === 0) return;
  conflictCache = mergeConflicts(conflictCache, list);
  writeConflicts(conflictCache);
  emitConflicts();
}

/**
 * 该键自上次成功推送以来是否**未改动**（2026-11-29，G14）。
 *
 * 用途：保险箱导入的合并判定 ——「本机值更新则不覆盖；本机未动则采用备份值」。
 * 判据是**确认哈希**：本机当前值与上次推上去的值一致 ⇒ 本机没动过。
 *
 * 为什么不用「本地有没有值」：本机有值也可能只是从云端拉下来的旧副本，
 * 与「用户自己改过」不是一回事 —— 后者才该保护本机。
 *
 * 从未推送过的键（confirm 里没有哈希）⇒ 判定为「动过」（保守：不能证明没动过，
 * 就不能拿备份覆盖本机）。
 */
export function isKeyUnchangedSinceSync(key: string): boolean {
  const confirmed = readConfirm()[key];
  if (confirmed === undefined) return false;
  const raw = rawGet(key);
  if (!raw) return true; // 本机没有这个键 ⇒ 本机侧没有任何「改动」
  return valueHash(taroUnwrap(raw)) === confirmed;
}

/** 墓碑行后缀：`<业务键>#deletedAt`，value 存删除时的 ts。用于「删除最后一条」跨端生效。 */
const TOMBSTONE_SUFFIX = '#deletedAt';

/**
 * 版本门禁（PR-3）：远端所有行的 client_ts 都不比本地 meta 新时，没必要再拉 value。
 * 墓碑行按 base key 比较，与 applyRemoteData 的 `remoteTs <= metaTs` 口径保持一致。
 */
function hasNewerRemote(versions: KvVersion[], meta: Record<string, number>): boolean {
  for (const v of versions) {
    const base = v.key.endsWith(TOMBSTONE_SUFFIX) ? v.key.slice(0, -TOMBSTONE_SUFFIX.length) : v.key;
    if (!isSyncKey(base)) continue;
    if (v.clientTs > (Number(meta[base]) || 0)) return true;
  }
  return false;
}

/** 收集本地需推送的 key → [{ key, value, ts }]；ts 取本地记录时间（无记录用 1 兜底，输给远端真实版本） */
function collectLocal(forceEmptyKeys: string[] = []): Array<{ key: string; value: unknown; ts: number }> {
  const meta = readMeta();
  const items: Array<{ key: string; value: unknown; ts: number }> = [];
  // 未裁决的冲突键**不推**：它的 ts 必然旧于远端（否则不会被判成冲突），推上去也是 0 行，
  // 白耗一次 RPC；且用户明确选「保留本机」时会抬 ts 再推，选「采用云端」则本机就该被覆盖。
  const conflicted = new Set(conflictCache.map((c) => c.key));
  for (const k of listSyncKeys()) {
    // 2026-11-04（P0）：已撤回同意/被排除的键**不打包**。这是「不再上传」的第一道闸，
    // 后面的空数组/超限逻辑都到不了这里，因此不会因 forceEmptyKeys 绕过。
    if (runtimeExcludedKeys.has(k)) continue;
    if (conflicted.has(k)) continue;
    const s = rawGet(k);
    if (!s) continue;
    const v = taroUnwrap(s);
    if (v === '' || v === null || v === undefined) continue;
    // 2026-11-04（缺陷：日历云端不落库）：`1` 是旧版「没有可信时间戳」的哨兵。
    // 继续拿它推 = 服务端按 ts 判旧（远端行本来就是 client_ts=1 或更大），**永远写 0 行**，
    // 云端值被永久冻结（实测 user_kv.dailyPlanStore 恒 {"events":[]} / client_ts=1，
    // 而同期 kv_set_many 请求体里确实带着改后的标题）。
    // initCloudSync 是「先拉后推」，拉取会把每个现存远端 key 的 meta 对齐成真实 remoteTs；
    // 未裁决冲突键也不会进到这里。因此「没有本地计时」时按当前时刻推是安全的：
    // 它只让真正的本地改动成功落地，不会覆盖刚从云端拉下来的更新值。
    const recorded = Number(meta[k]);
    const ts = recorded > 1 ? recorded : Date.now();
    // 2026-11-03（自选股 P0）：**空值不上推**。
    // 事故链：远端较新的 [] 覆盖本地 → 本地变空 → 30s 后把 [] 回写云端，全端一起清空。
    // 这条规则让「空」永远不能覆盖「有」，宁可牺牲「跨设备同步清空」，也不再丢用户数据。
    // 例外：用户**明确删除**（forceEmptyKeys）时必须推空 —— 否则删掉最后一条自选
    // 就只剩本地生效，云端旧列表下次登录会把它整体拉回来（2026-11-03 实测缺口）。
    // 2026-11-29（G14）：空值判定扩到**对象型键**（此前只判空数组 ⇒ 对象型键的
    // 「删空」既不会被强制推送、也不会被跳过，删除动作传不出去）。
    if (isSyncEmptyValue(k, v)) {
      if (!forceEmptyKeys.includes(k)) continue;
      // 缺陷 B3：**显式墓碑**。空数组本身要推（云端存成空），但另一端的「空数组保护」
      // 会拒绝它；墓碑行是独立 key，携带同一个 ts，接收端据此确认「这是删除，不是残影」。
      // 只有走 forced 路径才产生墓碑 ⇒ 非删除场景（空数组不回推）的保护仍然有效。
      items.push({ key: `${k}${TOMBSTONE_SUFFIX}`, value: ts, ts });
    }
    items.push({ key: k, value: v, ts });
  }
  return items;
}

function schedulePush(delay = DEBOUNCE) {
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = null;
    void pushNow();
  }, delay);
}

/* ---------------- 云端副本删除（撤回敏感授权用，2026-11-04 P0） ---------------- */

const PURGE_PENDING_KEY = 'cloud-sync-purge-pending'; // 待删的云端键（删除失败后排队重试）

function readPendingPurges(): string[] {
  const list = rawGetJSON<string[]>(PURGE_PENDING_KEY, []);
  return Array.isArray(list) ? list.filter((k) => typeof k === 'string') : [];
}

function writePendingPurges(keys: string[]): void {
  if (keys.length === 0) rawRemove(PURGE_PENDING_KEY);
  else rawSet(PURGE_PENDING_KEY, JSON.stringify(keys));
}

function queuePurge(keys: string[]): void {
  const next = new Set(readPendingPurges());
  for (const k of keys) next.add(k);
  writePendingPurges([...next]);
}

function dequeuePurge(keys: string[]): void {
  writePendingPurges(readPendingPurges().filter((k) => !keys.includes(k)));
}

/**
 * 删除云端指定同步键，并**回读校验**。
 *
 * 为什么不把「调用过删除」当成功：DELETE 成功也可能被 RLS / 触发器拦下（返回 200 但 0 行），
 * 明确告知用户「已从云端删除」之前必须再拉一次、确认行真的没了。
 * 返回：deleted 成功 / failed 失败（已排队重试）/ no-session 未登录（本机就没有云端副本）。
 */
export async function purgeSyncKeysFromCloud(keys: string[]): Promise<'deleted' | 'failed' | 'no-session'> {
  if (keys.length === 0) return 'deleted';
  const session = await getSession();
  if (!session?.user?.id) return 'no-session';
  const removed = await kvDeleteKeys(keys);
  if (removed === null) {
    queuePurge(keys);
    return 'failed';
  }
  const rows = await kvGetAll();
  if (rows === null) {
    queuePurge(keys);
    return 'failed';
  }
  // console.error 而非 warn：生产构建会剔除 warn，删除失败必须留痕
  const leftover = rows.filter((r) => keys.includes(r.key));
  if (leftover.length > 0) {
    console.error('[cloudSync] 云端副本删除未生效，已排队重试:', leftover.map((r) => r.key).join(','));
    queuePurge(keys);
    return 'failed';
  }
  dequeuePurge(keys);
  return 'deleted';
}

/** 推送周期里补删上次失败的云端副本（30s 一次，成功后出队） */
async function flushPendingPurges(): Promise<void> {
  const pending = readPendingPurges();
  if (pending.length === 0) return;
  const removed = await kvDeleteKeys(pending);
  if (removed === null) return; // 下轮再试
  const rows = await kvGetAll();
  if (rows === null) return;
  if (rows.some((r) => pending.includes(r.key))) return; // 还在，继续排队
  writePendingPurges([]);
  console.info('[cloudSync] 云端副本补删成功:', pending.join(','));
}

/** 推送本地数据到云端（云数据库 kv_set_many，服务端新者赢）。
 *
 *  未登录 → 直接跳过：这不是故障，是「还没到能同步的时候」。
 *  登录后由 onAuthStateChange 补一次「先拉后推」，本地积累的写入不会丢。 */
async function pushNow(forceEmptyKeys: string[] = []): Promise<void> {
  if (syncDisabled) return;
  // 串行化：等待上一轮结束（含「撤回同意时正在飞行的那一次」），再按**最新**排除表收集。
  // 这样撤回后排队的推送不会带着撤回前的快照把轨迹再发一次。
  const previous = pushInFlight;
  const run: Promise<void> = (async () => {
    if (previous) {
      try {
        await previous;
      } catch {
        // 上一轮的失败已在 doPush 内部处理，与本次无关
      }
    }
    await doPush(forceEmptyKeys);
  })();
  pushInFlight = run;
  try {
    await run;
  } finally {
    if (pushInFlight === run) pushInFlight = null;
  }
}

async function doPush(forceEmptyKeys: string[] = []): Promise<void> {
  // 小程序端不开放跨设备同步（对外文案写死了这句）。这里的闸门以前只挂在 initCloudSync，
  // 而 sport 页直接调 syncNow，pushNow/doPush 只靠「getSession 恰好为空」兜着 ——
  // 一旦小程序端拿到会话就会开始上传。把闸门下沉到真正发请求的这一层。
  if (process.env.TARO_ENV === 'weapp') return;
  const session = await getSession();
  const sessionOwner = session?.user?.id || null;
  if (!sessionOwner) return; // 未登录：跳过（不计失败）

  // 撤回敏感授权后若云端删除失败，会排进待删队列；每次推送先尝试补删（30s 一次，
  // 满足「云端删除失败，稍后会重试」的告知）。删成功即出队，不再重复打。
  await flushPendingPurges();

  // 缺陷 B1：推之前先校验「会话账号 == 本机数据归属」。
  // 首次登录（还没有标记）时补记；不一致说明 setSyncOwner 尚未完成隔离（或账号在推送排队期间被切换），
  // 此时**直接 abort**，绝不让本机旧账号数据进新账号的 user_kv。
  if (!readOwnerMarker()) writeOwnerMarker(sessionOwner);
  if (ownerMismatch(sessionOwner)) {
    console.error(
      '[cloudSync] push aborted: 本机数据归属',
      readOwnerMarker(),
      '但当前会话是',
      sessionOwner,
      '（账号切换未完成隔离）'
    );
    return;
  }

  const forcedKeys = new Set([...forceEmptyKeys, ...autoForceEmptyKeys]);
  const items = collectLocal([...forcedKeys]);
  if (items.length === 0) return;
  // 缺陷 X5：云端单键上限 512KB（SQL `pg_column_size(value) < 524288`），超限行会被服务端
  // **静默丢弃**。客户端先按 UTF-8 字节预筛：超限键不发送、不落确认，并明确告知用户。
  const sendable: typeof items = [];
  const oversized: SyncOversizeItem[] = [];
  for (const it of items) {
    const bytes = kvByteSize(it.value);
    if (bytes > KV_VALUE_LIMIT) oversized.push({ key: it.key, bytes });
    else sendable.push(it);
  }
  if (oversized.length > 0) recordOversize(oversized);
  if (sendable.length === 0) return;
  try {
    const written = await kvSetMany(sendable);
    if (written === null) {
      // null = 真故障（SDK 不可用 / 数据库报错）。区分「写不进去」与「被更新的远端挡住」：
      // 后者返回 0 是正常的（旧设备推送陈旧版本），不计失败。
      hardFailures += 1;
      if (hardFailures >= DB_FAIL_LIMIT) disableSync('kv_set_many 返回 null（详见上方 warn）');
      return;
    }
    // 缺陷 B1：推完再校验一次。账号在请求飞行期间被切换 → 数据可能已经落到旧会话的
    // 云端命名空间，但**绝不能**把这次结果记成新账号的已确认状态（否则后续拉取判断全错）。
    const afterOwner = (await getSession())?.user?.id || null;
    if (afterOwner !== sessionOwner) {
      console.error(
        '[cloudSync] push aborted: 会话账号在上传过程中变化（',
        sessionOwner,
        '→',
        afterOwner,
        '），本次不写本地确认记录'
      );
      return;
    }
    hardFailures = 0;
    // 确认时间落本地 meta：后续只推比这个时间更新的写入。
    // 注意「写入 0 行」也要落 —— 那意味着云端已有更新版本，拉取会对齐，不会把旧值推回去。
    // 同时落确认哈希：这条 key 现在相对「已推送状态」是干净的，下次拉取若远端更新可直接覆盖。
    //
    // 缺陷 B3：**只记「本次实际发出的 ts」，不要记 Date.now()**。
    // 旧写法把 meta 抬到当前时间，而云端可能只到本次发出的 ts（写入 0 行 = 被同 ts/更新版本挡住）。
    // 于是另一端随后产生的删除墓碑（ts 介于两者之间）会被 `remoteTs <= metaTs` 判成过旧、
    // 直接跳过 —— 删除永远不生效。取 max(现有 meta, it.ts) 同时兼容「推送飞行中又有本地写入」
    // （那次写入已经把 meta 抬得更高，不能被回退）。
    const meta = readMeta();
    const confirm = readConfirm();
    for (const it of sendable) {
      meta[it.key] = Math.max(Number(meta[it.key]) || 0, it.ts);
      confirm[it.key] = valueHash(it.value);
    }
    writeMeta(meta);
    writeConfirm(confirm);
    // 「写入空数组」的强制意图已经落地（含墓碑），清掉自动标记，避免后续每轮都按删除处理。
    // 只清本次真正发出的键：超限/被冲突跳过的键保留意图，下一轮继续尝试。
    const sentKeys = new Set(sendable.map((it) => it.key));
    for (const k of forcedKeys) if (sentKeys.has(k)) autoForceEmptyKeys.delete(k);
  } catch (err) {
    // 网络失败等瞬时错误：下一轮轮询再试，不计入硬失败
    console.warn('[cloudSync] push failed (transient):', err);
  }
}

/**
 * 立即推送一次（2026-11-03，自选股删除「真同步」修复）。
 *
 * 为什么需要：`hookStorage()` 会把本地写入排进 1.5s 防抖 + 30s 轮询才推，
 * 删除自选后用户若立刻退出/换设备，云端旧值还留着 —— 下次拉取「云端较新」又把它拉回来，
 * 表现为「删了又复活」。删除这类**用户明确表达删除意图**的写入必须当场推。
 *
 * 失败语义与 pushNow 完全一致：未登录直接跳过（不是故障）；网络失败下轮再试，不抛错。
 *
 * `forceEmptyKeys`：用户明确删除后需要把空值推上去的 key（如删掉最后一条自选）。
 * 默认空数组仍不推（见 collectLocal 的说明）。
 */
export async function syncNow(forceEmptyKeys: string[] = []): Promise<void> {
  await pushNow(forceEmptyKeys);
}

/**
 * 远端变更「已应用到本机」事件（2026-11-05，SY-03 配套）。
 *
 * 事故：轮询只推不拉 ⇒ 打开着的页面看不到另一台设备的改动；补上拉取后还有第二个缺口 ——
 * `applyRemoteData` 只写 localStorage，页面/store 仍停在旧内存值，用户必须切页或刷新才看到。
 *
 * 修法：把**真正写进本机的 key** 广播出去，由页面按白名单自行重读。
 * 只广播 key 集合、不广播值：值已经在 storage 里，订阅方重读即可，避免事件携带大对象。
 */
export type SyncAppliedHandler = (keys: string[]) => void;
const appliedListeners = new Set<SyncAppliedHandler>();

function emitApplied(keys: string[]): void {
  if (keys.length === 0) return;
  const snapshot = keys.slice();
  appliedListeners.forEach((cb) => {
    try {
      cb(snapshot);
    } catch (err) {
      console.warn('[cloudSync] applied listener failed:', err);
    }
  });
}

/** 订阅「远端变更已写入本机」（不立即回调）；返回取消订阅函数 */
export function subscribeSyncApplied(cb: SyncAppliedHandler): () => void {
  appliedListeners.add(cb);
  return () => {
    appliedListeners.delete(cb);
  };
}

/**
 * 条目级合并落地（2026-11-29，G14）。
 *
 * 【改前是什么行为】集合型键（记账条目 / 收藏 / 日程待办 / 学习进度 / 题库）走**整键覆盖**：
 * 云端这个键的 client_ts 更新 ⇒ 把本机这个键**整个**换掉。
 * 后果：手机记了一笔账、平板记了另一笔 ⇒ 平板一拉，**手机那笔整条消失**（条目级丢失）。
 *
 * 【改后是什么行为】按条目合并：
 *   · 每条自带 updatedAt ⇒ 同 id 判「谁更新」，取新的；
 *   · 删除用条目级墓碑（{ id, deletedAt }）⇒ 删除胜过更新（否则删除会被复活）；
 *   · 累计计数型字段（题库的 attempts/correctCount/wrongCount）**取大**，不按时间戳 LWW；
 *   · 判不出来（时间相同 / 老数据没有时间戳 / 设备时钟不可信）⇒ **进冲突队列交用户裁决，
 *     不静默丢弃**（复用现有 SyncConflictHint 机制，不另造弹窗）。
 *
 * 合并结果与本机不同 ⇒ 抬时间戳（remoteTs + 1）让它能被推回云端，
 * 两端才会真正收敛；用 Date.now() 会让本机时钟跑在前面，把另一端后续的更新判成「旧」。
 */
function applyItemMerge(
  key: string,
  remoteValue: unknown,
  remoteTs: number,
  meta: Record<string, number>,
  confirm: Record<string, string>,
  skewMs: number
): { applied: boolean; conflicts: SyncConflict[] } {
  const spec = mergeSpecFor(key) as MergeSpec;
  const localRaw = rawGet(key);
  const localValue = localRaw ? taroUnwrap(localRaw) : undefined;
  const { merged, conflicts } = mergeBySpec(localValue, remoteValue, spec, {
    // 设备时钟与服务端偏差过大 ⇒ 条目级时间戳同样不可信 ⇒ 一律判冲突，不静默取新
    timeUnreliable: isClockSkewed(skewMs)
  });
  const itemConflicts: SyncConflict[] = conflicts.map((c) => ({
    key,
    itemId: c.itemId,
    remoteTs,
    remoteValue: c.remote,
    // 条目级两侧都是真实条目（mergePair 只在两边都有时判冲突）⇒ 快照可直接取
    remoteSnapshot: snapshotConflictValue(c.remote),
    localTs: Number(meta[key]) || 0,
    localValue: c.local,
    localSnapshot: snapshotConflictValue(c.local),
    at: Date.now()
  }));
  const changed = !deepEqual(merged, localValue);
  try {
    if (changed) rawSet(key, JSON.stringify({ data: merged }));
    confirm[key] = valueHash(merged);
    if (changed && itemConflicts.length === 0) {
      // 吸收了云端的条目 ⇒ 抬到 remoteTs + 1，让合并结果能被推回云端（两端收敛）
      meta[key] = Math.max(Number(meta[key]) || 0, remoteTs + 1);
    } else {
      // 有未裁决的条目冲突 ⇒ 不抬时间戳（也不推送该键，见 collectLocal 的 conflicted 跳过）
      meta[key] = Math.max(Number(meta[key]) || 0, remoteTs);
    }
  } catch (err) {
    console.warn('[cloudSync] item merge apply failed for', key, err);
    return { applied: false, conflicts: itemConflicts };
  }
  if (itemConflicts.length > 0) {
    console.warn('[cloudSync] 条目级冲突（未静默丢弃，等用户裁决）:', key, itemConflicts.map((c) => c.itemId).join(','));
  }
  return { applied: changed, conflicts: itemConflicts };
}

/**
 * 纯函数：把远端数据合并进本地（只认**同步键**——SYNC_KEYS 的精确键 ∪ 键族成员，
 * 且只覆盖 clientTs 比本地已确认值更新的 key）。
 * 按 Taro 信封格式写入本地，页面 getStorageSync 才能读到。返回本次恢复的 key 数。
 *
 * 冲突检测（2026-10-19）：远端较新、但**本机该键有尚未推送的修改**时，不再静默覆盖 ——
 * 记入待裁决冲突（两端数据都保留），由 UI 提示用户选择。判定矩阵见 utils/syncConflict.ts。
 *
 * 2026-11-29（G14）：集合型键改走**条目级合并**（applyItemMerge），
 * 不再整键 overwrite —— 整键覆盖会让「另一台设备加的一条」把本机整份数据换掉。
 *
 * 抽成纯函数是为了可单测：传输层从 /api 换成云数据库后，**合并口径保持不变**。
 */
  function applyRemoteData(remote: KvRow[]): number {
    const meta = readMeta();
    const confirm = readConfirm();
    const newConflicts: SyncConflict[] = [];
    let restored = 0;
    /** 本次真正写进本机的 key（2026-11-05 SY-03）：供「已应用」事件通知页面重读 */
    const appliedKeys: string[] = [];
    // G12（2026-11-27）：先估「设备时钟 − 服务端时钟」的偏差。
    // client_ts 是写入设备的时钟；设备时钟一偏，"新者赢"就判错 ⇒ 别的设备的修改会被
    // **静默覆盖**（本地干净时走 overwrite，连冲突提示都不出）。服务端写库时本来就有
    // updated_at（DEFAULT now()）⇒ 拿它当参照，偏差过大就不许静默覆盖。
    const skewSamples: ClockSample[] = [];
    for (const row of remote) {
      if (row && typeof row.clientTs === 'number' && typeof row.serverTs === 'number') {
        skewSamples.push({ clientTs: row.clientTs, serverTs: row.serverTs });
      }
    }
    const skewMs = estimateClockSkew(skewSamples);
    if (skewSamples.length >= 2) noteClockSkew(skewMs, skewSamples.length);
    // 2026-11-29（G14）：先把墓碑行收起来 —— **删除信号优先于内容**。
    // 为什么：同一个键可能既有内容行（`ledgerEntries`）又有墓碑行（`ledgerEntries#deletedAt`），
    // 两者 ts 相同。若按行顺序处理，内容行会先推进 meta ⇒ 墓碑行被 `remoteTs <= metaTs` 跳过
    // ⇒ 「用户删掉了整个键」这个显式删除信号**丢失**（verify:sync-pull 就是这么红的）。
    // 规则：墓碑行 ts ≥ 内容行 ts ⇒ 整键清空（删除赢），内容行不再合并。
    const tombstoneRows = new Map<string, KvRow>();
    for (const row of remote) {
      if (!row || typeof row.key !== 'string') continue;
      if (!row.key.endsWith(TOMBSTONE_SUFFIX)) continue;
      const base = row.key.slice(0, -TOMBSTONE_SUFFIX.length);
      const prev = tombstoneRows.get(base);
      if (!prev || (Number(row.clientTs) || 0) > (Number(prev.clientTs) || 0)) tombstoneRows.set(base, row);
    }
  for (const row of remote) {
    if (!row || typeof row.key !== 'string' || !('value' in row)) continue;
    // 缺陷 B3：墓碑行（`<key>#deletedAt`）——显式删除的唯一可信来源。
    // 只有用户走 forced 路径删除时才会产生；普通「空数组回推」没有墓碑，仍被下面的保护拦下。
    if (row.key.endsWith(TOMBSTONE_SUFFIX)) {
      const base = row.key.slice(0, -TOMBSTONE_SUFFIX.length);
      if (!isSyncKey(base)) continue;
      // 2026-11-04（P0）：被排除键的墓碑也不落地 —— 撤回后云端副本正在删除，
      // 不能因为一条旧墓碑把本机记录改成占位值（本机记录按告知是「保留」）。
      if (runtimeExcludedKeys.has(base)) continue;
      const remoteTs = Number(row.clientTs) || 0;
      const metaTs = Number(meta[base]) || 0;
      if (remoteTs <= metaTs) continue;
      const localRaw = rawGet(base);
      const localValue = localRaw ? taroUnwrap(localRaw) : undefined;
      const placeholder = removePlaceholderFor(base) ?? [];
      // 2026-11-29（G14）：墓碑行是「用户把**整个键**删掉了」的显式信号 ⇒ 整键清空，
      // 语义与本次改动前一致（verify:sync-pull / verify:sync-delete 盯着这条行为）。
      // 「删掉其中一条」走的是**条目级墓碑**（{ id, deletedAt }），不产生墓碑行 ——
      // 所以日常删一条不会误伤本机其它条目。
      const outcome = classifyPullWithSkew({ remoteTs, metaTs, localValue, confirmedHash: confirm[base], skewMs });
      if (outcome === 'skip') continue;
      if (outcome === 'conflict') {
        newConflicts.push({
          key: base,
          remoteTs,
          remoteValue: placeholder,
          remoteSnapshot: snapshotConflictValue(placeholder),
          localTs: metaTs,
          localValue: smallSnapshot(localValue),
          localSnapshot: snapshotConflictValue(localValue, {
            maxSerializedChars: KEY_CONFLICT_SNAPSHOT_MAX,
            unreadable: !!localRaw && localValue === undefined
          }),
          at: Date.now()
        });
        continue;
      }
      // 删除落地：写占位值（数组 → []），并与墓碑时间对齐，避免下轮把旧值推回去
      try {
        rawSet(base, JSON.stringify({ data: placeholder }));
        meta[base] = remoteTs;
        confirm[base] = valueHash(placeholder);
        restored++;
        appliedKeys.push(base);
        console.warn('[cloudSync] 已应用远端删除标记:', base);
      } catch (err) {
        console.warn('[cloudSync] apply tombstone failed for', base, err);
      }
      continue;
    }
    if (!isSyncKey(row.key)) continue;
    // 2026-11-04（P0）：被排除键**不从云端拉回本机**。撤回后云端副本会被删除，
    // 若仍按远端较新覆盖本地，删除动作反而会「复活」一份轨迹数据。
    if (runtimeExcludedKeys.has(row.key)) continue;
    const remoteTs = Number(row.clientTs) || 0;
    const metaTs = Number(meta[row.key]) || 0;
    if (remoteTs <= metaTs) continue; // 远端不比本地已确认的新：廉价先行判断，省掉后面的本地值读取
    // 2026-11-29（G14）：同一键有更新的墓碑行 ⇒ 「整键被删了」是更强的信号 ⇒ 内容行不再合并
    const tomb = tombstoneRows.get(row.key);
    if (tomb && (Number(tomb.clientTs) || 0) >= remoteTs) continue;
    const localRaw = rawGet(row.key);
    const localValue = localRaw ? taroUnwrap(localRaw) : undefined;
    // 2026-11-29（G14）：集合型键走**条目级合并**，不再整键 overwrite。
    // 整键覆盖的后果：另一台设备加了一条，本机这一整份就被换掉（用户视角「数据被吃了」）。
    if (hasMergeSpecFor(row.key)) {
      const res = applyItemMerge(row.key, row.value, remoteTs, meta, confirm, skewMs);
      newConflicts.push(...res.conflicts);
      if (res.applied) {
        restored++;
        appliedKeys.push(row.key);
      }
      continue;
    }
    // 2026-11-03（自选股 P0）：远端「空数组」永远不覆盖本地「有内容」。
    // 空值只可能是别的设备被清空/回推的残影，宁可保留本地，也不让用户看到数据消失。
    if (Array.isArray(row.value) && row.value.length === 0 && Array.isArray(localValue) && localValue.length > 0) {
      console.warn('[cloudSync] 远端为空数组，拒绝覆盖本地非空数据:', row.key);
      continue;
    }
    const outcome = classifyPullWithSkew({ remoteTs, metaTs, localValue, confirmedHash: confirm[row.key], skewMs });
    if (outcome === 'skip') continue;
    if (outcome === 'conflict') {
      // 双端都有未同步修改：不覆盖任何一端，留给用户裁决（remoteValue 快照供「采用云端」落地）
      newConflicts.push({
        key: row.key,
        remoteTs,
        remoteValue: row.value,
        remoteSnapshot: snapshotConflictValue(row.value),
        localTs: metaTs,
        // 2026-11-29（G15）：键级冲突也要带**本机那一份**的快照 ——
        // 冲突卡要能同时显示「本机这条」与「云端这条」的摘要；
        // 之前只存了云端那份 ⇒ 用户只能看到一半信息。
        // ⚠️ 但只存**小值**：冲突记录持久化在 localStorage，把整个键抄一份会让记录翻倍
        // （ai-memory 这类键能到几百 KB）⇒ 大值退回按键名展示（见 smallSnapshot）。
        // 2026-12-09：同时落 localSnapshot —— 否则「快照没存」会被渲染层误报成「已删除」。
        localValue: smallSnapshot(localValue),
        localSnapshot: snapshotConflictValue(localValue, {
          maxSerializedChars: KEY_CONFLICT_SNAPSHOT_MAX,
          unreadable: !!localRaw && localValue === undefined
        }),
        at: Date.now()
      });
      continue;
    }
    // restore / overwrite：本地无值或相对上次推送无新修改，安全采用远端
    try {
      rawSet(row.key, JSON.stringify({ data: row.value }));
      meta[row.key] = remoteTs; // 与远端对齐，避免下轮把旧值又推回去
      confirm[row.key] = valueHash(row.value);
      restored++;
      appliedKeys.push(row.key);
    } catch (err) {
      console.warn('[cloudSync] apply failed for', row.key, err);
    }
  }
  if (restored) writeMeta(meta);
  if (restored || newConflicts.length > 0) writeConfirm(confirm);
  if (newConflicts.length > 0) {
    conflictCache = mergeConflicts(conflictCache, newConflicts);
    writeConflicts(conflictCache);
    console.warn(
      '[cloudSync] 检测到同步冲突（本机未上传的修改已保留，未被覆盖）:',
      newConflicts.map((c) => c.key).join(', ')
    );
    emitConflicts();
  }
  emitApplied(appliedKeys);
  return restored;
}

/**
 * 裁决同步冲突（UI 的「保留本机 / 采用云端」按钮调用）。
 *
 * - `remote`：把云端版本落到本机。**会放弃该条目在本机未上传的修改**（这正是按钮的语义），
 *   云端值取拉取时记录的快照，并尽量重新拉一次最新值——设备 B 在提示挂起期间可能又写过，
 *   用过期快照落地会「复活」旧版本。
 * - `local`：保留本机版本。版本取 max(当前时间, 云端版本+1, 本机历史+1)，
 *   不依赖设备墙上时钟是否准确（时钟回拨也能盖过云端）。
 *
  * 【粒度（2026-11-29 G15）】targets 可以是：
  *   · 字符串（键名）—— **整键**裁决（向后兼容旧调用方：该键下所有条目冲突一并裁决）；
  *     2026-12-02 起记账条目是**按月分片**（ledgerEntries#YYYY-MM）⇒ 传分片键 = 裁决那个月。
  *   · 对象 `{ key, itemId }`   —— **逐条**裁决：只处理那一条，同键的其它条目**不受影响**。
 * targets 省略 = 处理全部冲突。未裁决前该键不推送（collectLocal 跳过），
 * 因此冲突会一直挂着直到用户选择——这是有意的：宁停同步，不静默丢数据。
 */
export async function resolveSyncConflicts(
  choice: 'local' | 'remote',
  targets?: Array<string | SyncConflictTarget>
): Promise<void> {
  // 归一化目标：字符串 = 整键；对象 = 逐条（itemId 缺省时也按整键）
  const wanted: SyncConflictTarget[] = (targets || []).map((t) =>
    typeof t === 'string' ? { key: t } : { key: t.key, itemId: t.itemId }
  );
  const selected = wanted.length
    ? conflictCache.filter((c) =>
        wanted.some((w) => w.key === c.key && (w.itemId === undefined || w.itemId === c.itemId))
      )
    : conflictCache.slice();
  if (selected.length === 0) return;

  const meta = readMeta();
  const confirm = readConfirm();
  const now = Date.now();

  if (choice === 'remote') {
    // 尽量拿当前云端值；拉取失败（未登录/网络）才退回记录时的快照
    let rows: KvRow[] | null = null;
    try {
      rows = await kvGetAll();
    } catch (err) {
      console.warn('[cloudSync] resolve(remote): refresh pull failed, using snapshot:', err);
    }
    // 2026-11-29（G14）：条目级冲突与整键冲突分开处理 ——
    //   整键冲突：整键换成云端版本（沿用旧语义）；
    //   条目级冲突：**只把那一条**换成云端版本，其余条目保持合并后的结果
    //   （否则「采用云端」会把本机独有的条目一起抹掉 —— 那正是本次要消灭的丢数据）。
    const itemLevel = selected.filter((c) => !!c.itemId);
    const keyLevel = selected.filter((c) => !c.itemId);
    for (const c of keyLevel) {
      const fresh = rows?.find((r) => r.key === c.key);
      const value = fresh && 'value' in fresh ? fresh.value : c.remoteValue;
      rawSet(c.key, JSON.stringify({ data: value }));
      meta[c.key] = Number(fresh?.clientTs) || Number(c.remoteTs) || now;
      confirm[c.key] = valueHash(value);
    }
    const byKey = new Map<string, SyncConflict[]>();
    for (const c of itemLevel) {
      const list = byKey.get(c.key) || [];
      list.push(c);
      byKey.set(c.key, list);
    }
    for (const [key, list] of byKey) {
      const spec = mergeSpecFor(key) as MergeSpec;
      if (!spec) continue;
      const raw = rawGet(key);
      let value = raw ? taroUnwrap(raw) : undefined;
      for (const c of list) {
        value = applyItemOverride(value, spec, c.itemId as string, c.remoteValue);
      }
      rawSet(key, JSON.stringify({ data: value }));
      // 采用云端后本机值变了 ⇒ 抬时间戳，让合并结果能推回云端（否则两端永远不一致）
      meta[key] = Math.max(Number(meta[key]) || 0, now);
      confirm[key] = valueHash(value);
    }
  } else {
    // 本机历史最大版本：即使设备时钟被往回拨，也不能让「保留本机」推出版本更小的值
    const maxLocalTs = Object.values(meta).reduce((m, v) => Math.max(m, Number(v) || 0), 0);
    for (const c of selected) {
      // 三个来源取最大：当前时间 / 云端版本+1 / 本机历史+1。
      // 前两个解决「设备时钟落后于云端」，第三个解决「设备时钟被回拨」。
      const remoteTs = Number(c.remoteTs) || 0;
      meta[c.key] = Math.max(now, remoteTs + 1, maxLocalTs + 1);
    }
    // 2026-11-29（G15）：条目级「保留本机」必须**把那一条自己的时间戳抬高并落盘**。
    // 【改前是什么行为】条目级冲突的「保留本机」只抬了**键级** meta，
    //   那一条的 updatedAt 原封不动 ⇒ 下一次拉取时本机那条仍被判成「与云端同时刻」
    //   ⇒ 冲突反复出现，用户裁了也白裁（而且每次都重新弹）。
    // 【为什么不能只抬键级】条目级合并判新旧看的是**条目自己的 updatedAt**，
    //   键级 meta 只影响「这个键要不要推」，不参与条目之间的比较。
    const itemLevel = selected.filter((c) => !!c.itemId);
    const byKey = new Map<string, SyncConflict[]>();
    for (const c of itemLevel) {
      const list = byKey.get(c.key) || [];
      list.push(c);
      byKey.set(c.key, list);
    }
    for (const [key, list] of byKey) {
      const spec = mergeSpecFor(key) as MergeSpec;
      if (!spec) continue;
      const raw = rawGet(key);
      let value = raw ? taroUnwrap(raw) : undefined;
      let touched = false;
      for (const c of list) {
        const conflictId = c.itemId as string;
        // 取**当前**那一条（不是冲突记录里的旧快照）——
        // 用户在冲突挂起期间又改过这一条时，不能用旧快照把它改回去。
        const current = pickItemByConflictId(value, spec, conflictId);
        if (current === undefined || current === null || typeof current !== 'object') continue;
        const timeField = timeFieldOf(spec, conflictId);
        const curTs = toEpoch((current as Record<string, unknown>)[timeField]) ?? 0;
        // 远端那一条的时间戳：优先取**条目自己的**（updatedAt/lastAt…），
        // 拿不到才退回键级时间戳。
        // ⚠️ `Number(x) ?? 0` 是错的：Number(undefined) 是 NaN，?? 不会兜住 NaN ⇒
        //    后面 Math.max 会算出 NaN，时间戳就废了。这里用 `|| 0` 才兜得住。
        const remoteItemTs = toEpoch(((c.remoteValue ?? {}) as Record<string, unknown>)[timeField]);
        const remoteTs = remoteItemTs ?? (Number(c.remoteTs) || 0);
        const nextTs = Math.max(now, remoteTs + 1, curTs + 1);
        value = applyItemOverride(value, spec, conflictId, {
          ...(current as Record<string, unknown>),
          [timeField]: nextTs
        });
        touched = true;
      }
      if (!touched) continue;
      rawSet(key, JSON.stringify({ data: value }));
      confirm[key] = valueHash(value);
    }
  }

  writeMeta(meta);
  writeConfirm(confirm);
  // 2026-11-29（G15）：逐条裁决**只**移除被裁决的那几条；
  // 同键上尚未裁决的条目冲突必须留在队列里（否则那条冲突再也不会提示用户 = 静默丢失）。
  //   · 键级冲突：整键移除（沿用 withoutConflicts 的整键语义）；
  //   · 条目级冲突：只移除 key + itemId 都相等的那几条（withoutResolvedConflicts）。
  const keyLevelRemoved = selected.filter((c) => !c.itemId).map((c) => c.key);
  const itemLevelRemoved = selected
    .filter((c) => !!c.itemId)
    .map((c) => ({ key: c.key, itemId: c.itemId }));
  conflictCache = withoutResolvedConflicts(withoutConflicts(conflictCache, keyLevelRemoved), itemLevelRemoved);
  writeConflicts(conflictCache);
  emitConflicts();
  // 采用云端后 UI 要立刻变（否则要等切页/刷新，与本次修复的「打开态不更新」是同一问题）
  if (choice === 'remote') emitApplied(selected.map((c) => c.key));
  if (choice === 'local') {
    // 本机选择「保留」时若该键恰好被用户清空，普通推送会被 collectLocal 跳过空数组，
    // 云端旧值下次登录又拉回来。这里只对空数组补 force，非空值仍走普通推送。
    const emptyKeys = selected
      .filter((c) => {
        const raw = rawGet(c.key);
        return raw ? isSyncEmptyValue(c.key, taroUnwrap(raw)) : false;
      })
      .map((c) => c.key);
    if (emptyKeys.length > 0) void pushNow(emptyKeys);
    else schedulePush(0); // 保留本机：立刻推上去，别等下一个防抖/轮询
  }
}

/**
 * 按冲突定位串取出**当前**本机那一条（2026-11-29 G15）。
 *
 * 定位串格式与 mergeItems 一致：`路径#条目id`（顶层数组就是条目 id，如 `events#evt-1`）。
 * 为什么要自己走一遍路径：mergeItems 的 overrideAt 是私有的，而「保留本机」需要先读到
 * 那一条**当前**的内容（用户可能在冲突挂起期间又改过它）才能给它抬时间戳。
 */
function pickItemByConflictId(root: unknown, spec: MergeSpec, conflictId: string): unknown {
  const segs = String(conflictId).split('#');
  const itemId = segs.pop() ?? '';
  let cur: unknown = root;
  for (const seg of segs) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  if (Array.isArray(cur)) {
    const idField = spec.kind === 'array' ? spec.idField ?? 'id' : 'id';
    return cur.find((it) => itemIdOf(it, idField) === itemId);
  }
  if (cur && typeof cur === 'object') return (cur as Record<string, unknown>)[itemId];
  return undefined;
}

/**
 * 找出冲突定位串对应条目的**时间字段名**（updatedAt / lastAt / lastAnsweredAt…）。
 * 为什么要按规格取而不是写死 updatedAt：学习进度用 lastAt、题库答题记录用 lastAnsweredAt，
 * 抬错字段 ⇒ 那一条的时间戳没抬 ⇒ 下一次合并仍判成冲突（用户裁了也白裁）。
 */
function timeFieldOf(spec: MergeSpec, conflictId: string): string {
  const segs = String(conflictId).split('#');
  segs.pop(); // 去掉条目 id 本身，剩下的就是字段路径
  let cur: MergeSpec = spec;
  for (const seg of segs) {
    if (cur.kind !== 'object') return 'updatedAt';
    const child = cur.fields[seg];
    if (!child) return 'updatedAt';
    cur = child;
  }
  if (cur.kind === 'array' || cur.kind === 'map') return cur.timeField ?? 'updatedAt';
  return 'updatedAt';
}

/**
 * 启动/登录后拉取：远端 clientTs 较新的 key 覆盖本地（跨设备恢复）。
 * 未登录 → 直接返回（不是故障）；拉取失败 → warn 一次，本地数据不受影响。
 */
async function pullRemote(): Promise<void> {
  if (syncDisabled) return; // 熔断后停的是「整个跨设备同步」：缺表/缺策略不会自愈，拉取每次都会同样失败
  if (pulling) return;
  pulling = true;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PULL_TIMEOUT_MS);
  try {
    const sessionOwner = (await getSession())?.user?.id || null;
    if (!sessionOwner) return; // 未登录：无云端数据可拉
    // 缺陷 B1：拉取前校验归属；若本机还挂着旧账号数据（隔离未完成），绝不能把新账号的
    // 远端数据写进同一个本地命名空间，否则旧数据会被「新数据」混着展示、甚至反推回新账号。
    if (ownerMismatch(sessionOwner)) {
      console.error('[cloudSync] pull aborted: 本机数据归属与当前会话不一致');
      return;
    }
    // 2026-11-05（PR-3）：先拿版本，没有更新的行就不拉 value —— 打开态每 30 秒拉一次时，
    // 全量 value（browseHistory / sportRuns / ai-memory 可达数百 KB）省下来，只有 key+ts 的往返。
    const versions = await kvGetVersions(controller.signal);
    if (versions === null) return; // 真故障，kvGetVersions 内已 warn
    if (!hasNewerRemote(versions, readMeta())) return; // 远端没有更新：本轮无需全量拉
    const rows = await kvGetAll(controller.signal);
    if (rows === null) return; // 真故障，kvGetAll 内已 warn
    const afterOwner = (await getSession())?.user?.id || null;
    if (afterOwner !== sessionOwner) {
      console.error('[cloudSync] pull aborted: 会话账号在拉取过程中变化（', sessionOwner, '→', afterOwner, '）');
      return;
    }
    const restored = applyRemoteData(rows);
    if (restored) console.info('[cloudSync] restored', restored, 'keys from cloud');
  } catch (err) {
    // 网络失败 / 超时中止：有意静默降级（本地数据不受影响），warn 一次便于排查。
    console.warn('[cloudSync] pull failed:', err);
  } finally {
    clearTimeout(timer);
    pulling = false;
  }
}

/**
 * 一次轮询 tick（2026-11-05 SY-03）。
 *
 * 原实现只调 pushNow，于是「另一端删了、这一端已打开的页面」永远收不到，必须刷新/重登才生效。
 * 改成可见时「先拉后推」：拉取按 per-key 新者赢 + 冲突判定落地，幂等且不会覆盖本地未推送的修改；
 * 随后推送时 meta 已对齐到远端 ts，同 ts 在服务端写 0 行，不会把刚拉下来的值盖回去。
 *
 * 页面隐藏时保持原行为（只推）：后台标签页不该在用户看不见时改本机数据；切回可见会补一轮。
 */
async function pollTick(): Promise<void> {
  if (syncDisabled) return;
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (hidden) {
    await pushNow();
    return;
  }
  try {
    await pullRemote();
    await pushNow();
  } catch (err) {
    console.warn('[cloudSync] poll tick failed:', err);
  }
}

/** 立即拉取一次（手动刷新、验证脚本用）。内部有重入保护与 8s 超时。 */
export async function pullNow(): Promise<void> {
  await pullRemote();
}

/** 劫持本地写入：任何**同步键**（SYNC_KEYS 的精确键 ∪ 键族成员）的写/删都触发防抖推送（不改动任何业务代码）。
 *
 *  2026-11-04（缺陷：日历云端不落库）—— 原实现是把 `Taro.setStorageSync` 整个替换掉。
 *  实测该赋值**并不生效**（真机日志里改完日程后 `cloud-sync-meta:<uid>.dailyPlanStore`
 *  仍是旧值 1，且写入探针显示只有 `dailyPlanStore` 被 setItem、meta 没有跟着写），
 *  于是所有本地写入都不记时间戳 ⇒ collectLocal 取到哨兵 1 ⇒ 推送永远 0 行 ⇒ 云端永久冻结。
 *
 *  现在改挂 `window.localStorage.setItem/removeItem`：这是 Taro H5 存储的**最终落点**
 *  （实测确认），与模块加载顺序无关，也不依赖 Taro 对象是否可写。
 *  内部写盘（pull 对齐 / 推送确认 / 隔离搬迁）走 rawSet 的标记，不会触发自己。
 */
function hookStorage(): void {
  try {
    const ls = window.localStorage;
    const origSet = ls.setItem.bind(ls);
    const origRemove = ls.removeItem.bind(ls);
    const markDirty = (key: string, value?: unknown) => {
      if (!isSyncKey(key)) return;
      // 2026-11-04（P0）：被排除的键**不抬时间戳、不排推送**。
      // 即使有别的代码路径在撤回后仍写了一次 sportRuns，也不会触发一次出网。
      if (runtimeExcludedKeys.has(key)) return;
      // 空数组 = 用户删空了这个列表：记入自动强制，否则 collectLocal 会跳过它（SY-05）。
      // 空对象（对象型键删空）同理 —— 2026-11-29（G14）把空值判定扩到对象型键。
      // 写回非空值时撤销标记，避免「删空又新建」后仍按删除推送墓碑。
      if (isSyncEmptyValue(key, value)) autoForceEmptyKeys.add(key);
      else autoForceEmptyKeys.delete(key);
      const meta = readMeta();
      meta[key] = Date.now(); // 本地写入即计时；推送确认后更新为确认时间
      writeMeta(meta);
      schedulePush();
    };
    ls.setItem = (key: string, value: string) => {
      origSet(key, value);
      if (!internalStorageWrite) markDirty(key, taroUnwrap(value));
    };
    ls.removeItem = (key: string) => {
      origRemove(key);
      if (internalStorageWrite || !isSyncKey(key)) return;
      // 被排除的键（撤回健康同意后的 sportRuns）：本地删除只在本机生效，不写占位、不排推送
      if (runtimeExcludedKeys.has(key)) return;
      // 删除后写入与该 key 类型一致的占位值（见 REMOVE_PLACEHOLDER），保证删除动作同步到云端
      const ph = removePlaceholderFor(key);
      rawSet(key, JSON.stringify({ data: ph }));
      markDirty(key, ph);
    };
  } catch (err) {
    console.warn('[cloudSync] hook failed:', err);
  }
}

/**
 * 应用入口调用：仅 H5。启动恢复（异步）→ 接管写入 → 登录态订阅 → 轮询兜底。
 *
 * 返回的 Promise 在**恢复完成后** resolve。调用方若在首屏渲染 / 存储重放前依赖云端恢复的数据
 * （语言 / 主题 / 字号等），必须 await 或 .then() 这个 Promise。
 */
export function initCloudSync(): Promise<void> {
  if (process.env.TARO_ENV !== 'h5') return Promise.resolve();
  hookStorage();
  // 启动恢复：已登录就拉（未登录立即 resolve；登录后的拉取走下面的订阅）
  readyPromise = getSession()
    .then((s) => {
      // 2026-11-03（自选股 P0）：拉取前先绑定 owner，元数据按账号隔离并做迁移备份。
      setSyncOwner(s?.user?.id);
      return s ? pullRemote() : undefined;
    })
    .catch((err) => {
      console.warn('[cloudSync] bootstrap session check failed:', err);
    });
  // 登录成功 → 先拉后推：把另一台设备上的较新数据合进来，再把本机积累的推送上去。
  // 不挑事件名（SIGNED_IN / INITIAL_SESSION 都以「带会话」为准）——SDK 的事件名字面
  // 没有在文档里承诺，按「有没有会话」判最稳。
  onAuthStateChange((session) => {
    // 2026-11-03（自选股 P0）：每次登录态变化都切 owner（含登出置空），
    // 不同账号的 meta/confirm 互不污染。
    setSyncOwner(session?.user?.id);
    if (!session) return;
    void pullRemote().then(() => pushNow());
  });
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => void pollTick(), SYNC_INTERVAL);
  // 页面隐藏/关闭前兜底推送一次；切回可见立即补一轮「拉 + 推」，不用等下一个 30 秒
  try {
    window.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void pushNow();
      else void pollTick();
    });
  } catch (err) {
    // 注册失败不阻断主流程（30s 轮询仍在），但值得留痕：否则「关页前不推送」将无从排查。
    console.warn('[cloudSync] visibilitychange 兜底推送注册失败（关闭页面前不再兜底推送）:', err);
  }
  return readyPromise;
}

/** 「启动恢复完成」信号：供无法捕获 initCloudSync() 返回值的调用方 await（未初始化时立即 resolve） */
export function cloudSyncReady(): Promise<void> {
  return readyPromise || Promise.resolve();
}
