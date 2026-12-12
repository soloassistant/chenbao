// ============================================
// 领域类型定义 —— 私人晨报助理
// ============================================

/** 日程事件 */
export interface ScheduleEvent {
  id: string;
  title: string;
  /** ISO 日期时间或 'YYYY-MM-DD HH:mm' */
  startTime: string;
  endTime?: string;
  location?: string;
  /** 用户备注（手动编辑可改） */
  note?: string;
  /** 来源消息摘要 */
  source?: string;
  /** confirmed: 已确认入库 / pending: 待确认 */
  status: 'confirmed' | 'pending';
  createTime?: string;
  /**
   * 条目级合并用的更新时间戳（epoch ms，2026-11-29 G14）。
   * 为什么要它：跨设备同步此前是**整键 LWW** —— 云端这个键更新就把本机整个换掉，
   * 于是「另一台设备加了一条日程，本机的日程全没了」。改成条目级合并后，
   * 每条自带时间戳才能判出「谁更新」。
   * 老条目没有这个字段 ⇒ 按「未知」处理（不因为缺字段就整键覆盖）。
   */
  updatedAt?: number;
}

/** 待办事项 */
export interface TodoItem {
  id: string;
  title: string;
  /** 截止日期，可选 */
  dueDate?: string;
  /** 来源消息摘要 */
  source?: string;
  status: 'confirmed' | 'pending' | 'done';
  createTime?: string;
  /** 条目级合并用的更新时间戳（epoch ms，2026-11-29 G14，见 ScheduleEvent.updatedAt） */
  updatedAt?: number;
}

/**
 * 条目级墓碑（删除标记）：条目被删除后留在数组里的一条占位 `{ id, deletedAt }`。
 *
 * 为什么必须有它（2026-11-29 G14）：条目级合并是「两边取并集」，
 * 少了墓碑的话，**在 A 设备删掉的条目会被 B 设备复活**（B 还留着它，合并后又被推回去）。
 * 删除这一事实必须能随条目一起传过去。
 *
 * 读侧一律过滤掉墓碑（它们不是条目，只是删除记录）；写侧要保留它们，否则下一次写入就把删除记录抹了。
 */
export interface SyncTombstone {
  /** 被删除条目的 id */
  id: string;
  /** 删除时间（epoch ms） */
  deletedAt: number;
  /**
   * 被删除条目的**发生日**（2026-12-02 起）。
   *
   * 为什么必须有：账本改成按月分片后，墓碑必须跟着「被删的那条」所在分片走，
   * 否则删除记录会被扔进别的月份，另一台设备按分片取并集时拿不到它 ⇒ **删除复活**。
   * 旧数据（2026-12-02 之前写的墓碑）没有这个字段，按「当前月份」兜底。
   */
  date?: string;
}

/** 收藏条目（转发文章/链接/内容的摘要归档） */
export interface CollectionItem {
  id: string;
  title: string;
  summary: string;
  tags: string[];
  /** 原文链接（若有） */
  url?: string;
  /** 原文类型：article 文章 / message 消息 / link 链接 */
  sourceType: 'article' | 'message' | 'link';
  createTime: string;
  /** 条目级合并用的更新时间戳（epoch ms，2026-11-29 G14，见 ScheduleEvent.updatedAt） */
  updatedAt?: number;
}

/** 收藏数组里可能混着墓碑（删除标记）—— 见 SyncTombstone */
export type CollectionRecord = CollectionItem | SyncTombstone;

/** 今日情报（F15）：天气 + 偏好资讯。
 *  免费档：RSS 原始 3 条（零 LLM，不做 AI 提炼）；订阅档：LLM 摘要 + 主题分组（日限额 10 次）。
 *  任一步失败均降级，绝不阻塞晨报。 */
export interface BriefingIntel {
  /** 是否订阅用户（决定档位；非订阅用户同样会拿到 intelItems，只是为 RSS 原始条目） */
  subscribed: boolean;
  /** 今日限额已满（10 次/日），此时 intelItems 为原始资讯降级 */
  limited?: boolean;
  /** 今日天气（数据源 Open-Meteo；取不到为 null）。
   *
   *  2026-12-03 起除 `text` 外还带**结构化事实**：渲染层据此按当前语言生成文案、
   *  按天气码选图标、按体感温度给穿衣建议（见 `utils/weatherView.ts`）。
   *  ⚠️ 旧云函数与旧缓存只有 `text`（中文整句）—— 消费方必须回退到它，
   *     不能假设 city/code/temp 一定存在，否则英文模式要么空行要么报错。 */
  weather: {
    text: string;
    updateTime: string;
    city?: string;
    /** WMO weather code */
    code?: number;
    /** 当前气温 °C */
    temp?: number;
    /** 今日最低/最高 °C */
    min?: number | null;
    max?: number | null;
    /** 今日最大降水概率 % */
    precip?: number | null;
    /** 当前体感温度 °C */
    apparent?: number | null;
    /** 当前风速 km/h */
    wind?: number | null;
    /** 今日逐小时温度（本地时刻偶数点 12 条，2026-12-09 加）。
     *  ⚠️ 可选：旧云函数/旧缓存没有它 ⇒ 晨报卡退回「区间条 + 现在的位置」，不能假设存在。
     *  形状与 `utils/weatherView.WeatherHour` 一致。 */
    hourly?: Array<{ h: number; t: number; p: number | null }> | null;
    /** true = 来自兜底缓存而不是刚取到的实时值（本地预览的磁盘缓存等）。
     *  渲染层必须明确标注「可能已过期」—— 把隔夜天气当实时展示属于静默失败。 */
    stale?: boolean;
  } | null;
  /** 情报条目，每条标注来源（合规要求）。
   *
   *  createTime：发布时间（ISO 串）。2026-10-26 起由 RSS pubDate 经热点契约透传，
   *  供突发识别的 24h 时效闸判定。缺失表示源未提供时间（热榜板块、或经 LLM 改写的
   *  1:N 摘要条目），消费侧**保守放行**，不伪造当前时间。 */
  intelItems: Array<{ text: string; source: string; createTime?: string; url?: string; image?: string }>;
  /** true = **本该有 AI 却没拿到**的降级内容（LLM 失败 / 限额耗尽 / 无内容）。
   *
   *  ⚠️ 语义边界：不要用它表达「本档位没有 AI」。免费档按设计没有 AI，
   *     若标成 true，前端会对免费用户**永久**显示「AI 提炼暂不可用」——明明没坏却一直显示坏了。 */
  degraded?: boolean;
  /** 本档位是否**按设计**提供 AI 提炼（free=false / pro=true）。
   *
   *  加这个**可选**字段是为区分「没有 AI」与「AI 坏了」两种不同状态；
   *  可选 ⇒ 纯增量，旧服务端不下发该字段时前端按 true 兜底，行为不回归。 */
  aiEnabled?: boolean;
}

/** 晨报自适应信号（F21） */
export interface BriefingAdaptive {
  /** 日程爆满（≥4 项或总时长 ≥5h） */
  busyDay: boolean;
  /** 次日外地行程目的地城市 */
  tripCity: string | null;
  /** 高优待办标题 */
  focusTodo: string | null;
  /** 当日日程总分钟数（负载条用；endTime 缺省按 1h 估算。旧数据缺失时负载条不渲染） */
  busyMinutes?: number;
  /** 当日日程数 */
  todayCount?: number;
}

/** 本周复盘统计（P1-G：过去 7 天含今天的确定性统计，不调 LLM） */
export interface WeeklyReview {
  /** 窗口内 done 状态的待办数 */
  todosDone: number;
  /** 窗口内日程数 */
  eventCount: number;
  /** 标题高频关键词 top5（出现 ≥2 次才保留，可为空数组） */
  keywords: string[];
}

/**
 * 降价提醒条目（P-01）。
 *
 * 由 src/utils/price.ts 的 evaluatePriceAlerts 产出（前端与 getBriefing 云函数同一套规则）。
 * canonical 定义放这里，utils/price.ts 从这里 import 再 re-export，
 * 避免「页面用一份、工具函数用另一份」的结构体漂移。
 */
export interface PriceAlert {
  itemId: string;
  name: string;
  /** 命中的最新低价 */
  price: number;
  targetPrice: number;
  platform: string;
}

/** 晨报 */
export interface Briefing {
  /** 'YYYY-MM-DD' */
  date: string;
  greeting: string;
  events: ScheduleEvent[];
  todos: TodoItem[];
  /** 昨日收藏精选摘要 */
  digest: string[];
  /** 今日情报（订阅专属；未订阅/生成失败为 null 或缺失，兼容旧数据） */
  intel?: BriefingIntel | null;
  /** 自适应信号（F21；旧数据缺失时前端可按 events/todos 现算） */
  adaptive?: BriefingAdaptive;
  /** 本周复盘（P1-G；旧缓存/云函数降级缺失时整卡不渲染） */
  weeklyReview?: WeeklyReview;
  /** 收尾冷知识（P2-X7；缺失不渲染） */
  trivia?: string;
  /** 周末轻量版标记（P1-X6；周末生成时置 true，资讯减量） */
  weekendEdition?: boolean;
  /** 已读标记 */
  read: boolean;
  /**
   * 降价提醒（P-01 时机②：晨报生成时比对心理价位）。
   *
   * ⚠️ 可选字段：旧缓存 / 旧云函数返回体里没有它 ⇒ 消费侧必须按「缺失 = 没有提醒」处理，
   * 不能假设它一定存在（与 intel / weeklyReview 同口径）。
   */
  priceAlerts?: PriceAlert[];
}

/** AI 提取结果（收件箱处理产物） */
export interface ExtractResult {
  events: Array<Omit<ScheduleEvent, 'id' | 'status' | 'createTime'>>;
  todos: Array<Omit<TodoItem, 'id' | 'status' | 'createTime'>>;
  /** 账单（2026-10-25 三类扩展）：可一键转存记账。amount 恒 >0（云函数已过滤） */
  bills?: Array<{ title: string; amount: number; dueDate?: string | null; source?: string }>;
  /** 想买的物品：可一键转存购物清单 */
  shoppingItems?: Array<{ title: string; note?: string | null; source?: string }>;
  /** 外文生词及释义：展示 + 复制（不自动入库） */
  vocabularies?: Array<{ word: string; meaning?: string; source?: string }>;
  collection?: Omit<CollectionItem, 'id' | 'createTime'>;
  /** 无法归类时的原文备注 */
  note?: string;
}

/** 用户资料与设置 */
export interface UserProfile {
  openid: string;
  nickname: string;
  /** 晨报推送时间 'HH:mm' */
  briefingTime: string;
  /** 内容偏好标签 */
  preferences: string[];
  subscribed: boolean;
  /** 订阅到期时间，null 为未订阅 */
  expiredAt: string | null;
  isEarlyBird: boolean;
}

/** 用量（免费额度） */
export interface Usage {
  /** 本月已用语音次数 */
  voiceUsed: number;
  /** 语音月额度（-1 表示无限） */
  voiceQuota: number;
  /** 当前收藏数量 */
  collectionCount: number;
  /** 收藏额度（-1 表示无限） */
  collectionQuota: number;
}

/** 对话消息 */
export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  type: 'text' | 'voice';
  content: string;
  /** 语音消息时长（秒） */
  duration?: number;
  /** 是否由深度思考模式生成 */
  deep?: boolean;
  /** AI 附带图片（真实内容图：资讯封面/商品图等） */
  image?: string;
  createTime: string;
}

/** 热点资讯（今日热点页，v2.0） */
export interface HotspotNews {
  id: string;
  title: string;
  summary: string;
  /** 来源媒体名（合规要求：必须标注） */
  source: string;
  /** 原文链接（若有） */
  url?: string;
  /** 同事件的其他来源媒体名（跨源合并时才有；不含本条自身 source，按出现顺序去重，上限 8） */
  alsoFrom?: string[];
  /** 真实配图（RSS media/enclosure/正文首图；AI 发图来源） */
  image?: string;
  tags: string[];
  createTime: string;
  /** AI 精选筛选理由（仅 AI 精选结果携带；合规要求标注 AI 生成） */
  aiReason?: string;
  /** Why it matters（P1-X1：为什么值得看，AI 过滤时生成，≤30 字；缺失不显示） */
  whyItMatters?: string;
  /** 站内阅读正文：**源自己在 feed 里发布的摘要/描述**（上限 1000 码点），不是抓取的正文页 ——
   *  合规口径「不转载正文」不变；缺失时站内视图退回 summary + 阅读原文（2026-10-25） */
  content?: string;
  /** 视频条目附加字段（webSearch action=videoNews 的 B 站热榜；仅 tags 含「视频」时出现） */
  duration?: string;
  author?: string;
  play?: number;
}

/** 浏览历史条目（v2.0） */
export interface HistoryEntry {
  id: string;
  /** 资讯标题 */
  title: string;
  /** 来源 */
  source?: string;
  /** 浏览时间 ISO */
  viewedAt: string;
}

/** 支付通道（三端自动识别：weapp→wechat, alipay→alipay, tt→douyin） */
export type PayChannel = 'wechat' | 'alipay' | 'douyin' | 'wechat_h5';

/** 创建订单返回 —— 含通道 + 支付拉起参数（三通道统一结构） */
export interface CreateOrderResult {
  ok: boolean;
  orderId: string;
  planId: 'earlybird_monthly' | 'monthly' | 'yearly';
  /** 元 */
  price: number;
  channel: PayChannel;
  /** 三通道各自的拉起参数（wechat→payment, alipay→tradeNO, douyin→prepayId） */
  payment: {
    channel: PayChannel;
    /** wechat: { timeStamp, nonceStr, package, signType, paySign } */
    wechatPay?: { timeStamp: string; nonceStr: string; package: string; signType: string; paySign: string };
    /** alipay: my.tradePay 的 tradeNO */
    tradeNO?: string;
    /** douyin: tt.requestPayment 的 prepayId */
    prepayId?: string;
  };
  status: 'created' | 'paid' | 'expired';
}

/** 支付订单（兼容旧 mock 返回 + 订单落库结构） */
export interface PayOrder {
  orderId: string;
  planId: 'earlybird_monthly' | 'monthly' | 'yearly';
  /** 元 */
  price: number;
  channel?: PayChannel;
  status: 'created' | 'paid' | 'expired';
}

/* ---------------- 记账（v2.0 F23 记账 / 晨报呈报） ---------------- */

/** 记账条目类型：支出或收入。
 *  ⚠️ 不用 enum —— Taro H5 端枚举在跨端打包时容易出undefined，
 *  且这里与 storage 里持久化的值必须严格一致，用字符串联合更安全。 */
export type LedgerKind = 'expense' | 'income';

/** 内置分类（用户可增删改，改动存在 ledger-categories 这个独立 key 里）。
 *  icon 存 emoji 而非图片路径 —— 无需额外资源、无上传、跨端一致。 */
export interface LedgerCategory {
  id: string;
  name: string;
  icon: string;
  kind: LedgerKind;
}

/** 一笔记账 */
export interface LedgerEntry {
  id: string;
  /** 金额，单位元。**恒为正数**，方向由 kind 表达 —— 避免「负数支出」这类
   *  在求和/展示/CSV 导出时反复出错的历史包袱。 */
  amount: number;
  kind: LedgerKind;
  categoryId: string;
  /** 备注，可空 */
  note?: string;
  /** 记账日期 'YYYY-MM-DD'（**按记账发生日**，不是写入日 ——
   *  支持补记昨天，前端按这个字段做日/月聚合） */
  date: string;
  createdAt: string;
  /**
   * 外部交易号（支付宝/微信账单里的「交易单号」「商户订单号」等）。
   * 2026-11-27：导入时保留下来，用作**首选去重键** ——
   * 只靠「同日+同金额+同分类」会把「同一天两笔同额的真实消费」误删。
   * 可选：手记的账没有这个号。
   */
  externalId?: string;
  /**
   * 条目级合并用的更新时间戳（epoch ms，2026-11-29 G14）。
   * 为什么需要：跨设备同步此前是整键 LWW —— 云端这个键更新就把本机**整个账本**换掉，
   * 于是「另一台设备记了一笔，本机的账全没了」。条目级合并要靠它判「谁更新」。
   * 老条目没有这个字段 ⇒ 按「未知」处理（不因为缺字段就整键覆盖）。
   */
  updatedAt?: number;
}

/** 记账数组里可能混着墓碑（删除标记）—— 见 SyncTombstone */
export type LedgerRecord = LedgerEntry | SyncTombstone;

/** 预算（按自然月，可只设其一） */
export interface LedgerBudget {
  /** 月预算上限（元）。空/未设 = 不限制 */
  monthly?: number;
  /** 日预算上限（元）。空/未设 = 不限制 */
  daily?: number;
}

/** 聚合结果（晨报卡片与记账页共用；纯函数产出，不持久化） */
export interface LedgerSummary {
  /** 区间内支出合计 */
  expense: number;
  /** 区间内收入合计 */
  income: number;
  /** 支出笔数 */
  expenseCount: number;
  /** 按分类汇总的支出，降序（仅含金额 > 0 的分类） */
  byCategory: Array<{ categoryId: string; amount: number; count: number }>;
  /** 是否已超日预算 */
  overDaily: boolean;
  /** 是否已超月预算 */
  overMonthly: boolean;
}
