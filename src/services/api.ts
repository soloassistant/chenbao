import Taro from '@tarojs/taro';
import type { LedgerBudget, LedgerCategory, LedgerEntry } from '@/types';
import {
  addCategory as ledgerAddCategory,
  addEntry as ledgerAddEntry,
  addEntryFromBill as ledgerAddEntryFromBill,
  ensureCategories as ledgerEnsureCategories,
  exportLedgerData as ledgerExportData,
  isBuiltinCategory as ledgerIsBuiltinCategory,
  loadBudget as ledgerLoadBudget,
  loadCategories as ledgerLoadCategories,
  loadEntries as ledgerLoadEntries,
  pruneLedgerTombstones as ledgerPruneTombstones,
  removeCategory as ledgerRemoveCategory,
  removeEntry as ledgerRemoveEntry,
  saveBudget as ledgerSaveBudget,
  updateCategory as ledgerUpdateCategory,
  updateEntry as ledgerUpdateEntry
} from '@/data/ledger';
import { getKeySyncTs } from './cloudSync';
/** 导出结果四态（H5 真下载 / weapp 剪贴板降级 / 空数据 / 失败），
 *  双端能力差异的依据见 data/ledger.ts 的导出段注释 */
import type { LedgerExportResult } from '@/data/ledger';
/** 仅取类型：schedule.ts 反向依赖 api.ts，用 import type 避免运行时循环依赖 */
import type { PlanProposalRaw } from '@/utils/schedule';
import { validateExtractResult } from '@/utils/aiSchema';
import { applyPlanLocally, setTodoStatus, updateEvent, deleteEvent } from '@/data/dailyPlan';
import { normalizeVideoItems } from '@/utils/videoNews';
import type { VideoNewsItem } from '@/utils/videoNews';
import { recordUsage } from '@/utils/usageLog';
import { callFunction, chatCloudStream, getHotspotPayload } from './cloud';
import type { ChatStreamHooks, ChatStreamResult } from './cloud';
import { invoke, isWeapp } from './dataSource';
import { searchWebNews } from './webSearch';
import { feedbackInsert } from './cloudDb';
import { getSession } from './cloudAuth';
import { buildProfileFromSession, writeProfileSettings } from './localProfile';
import type {
  Briefing,
  CollectionItem,
  ExtractResult,
  HotspotNews,
  CreateOrderResult,
  PayChannel,
  PayOrder,
  Usage,
  UserProfile
} from '../types';

/** 用户档案 —— **两端来源不同**。
 *
 *  · 小程序：`login` 云函数，身份由微信提供（openid 真实，档案在服务端）。
 *  · H5：该云函数不在 dataSource 的 RPC 白名单内（H5 取不到 getWXContext().OPENID），
 *    走它必然落到 src/data/login.ts 的 mock，昵称恒为「晨友」且与登录身份无关。
 *    故 H5 改为「真会话 + 本地可同步设置」，见 services/localProfile 的说明。
 *
 * 取不到会话时**抛错**（不返回假档案）：store 会提示初始化失败，
 * 这比静默给一个「看起来登录好了」的假档案诚实。 */
export async function apiLogin(): Promise<UserProfile> {
  if (isWeapp) return callFunction<UserProfile>('login');
  return buildProfileFromSession(await getSession());
}

/** AI 提取转发内容/截图 → 日程/待办/收藏（images 为 base64 数组，不含 dataURL 前缀） */
export function apiExtract(payload: { content?: string; images?: string[] }): Promise<ExtractResult> {
  // A06：模型返回必须过结构与类型校验；不合法直接抛 AiSchemaError，
  // 由调用方展示明确失败，不把半截数据渲染成「提取成功」。
  return callFunction<ExtractResult>('extract', payload).then((raw) => validateExtractResult(raw));
}

/** 确认提取结果入库 */
export function apiConfirmItem(payload: {
  events: ExtractResult['events'];
  todos: ExtractResult['todos'];
  collection?: ExtractResult['collection'];
}): Promise<{ saved: number }> {
  return callFunction<{ saved: number }>('confirmItem', payload);
}

/** 待办状态确定性写入（不经过 LLM 对话通道）。
 *  H5 直写本地 plan 并回读校验；weapp 调 todoStatus 云函数（服务端按 _id + openid 收敛）。
 *  失败一律返回 ok:false，调用方**不得**据此更新 UI —— 先改 UI 再写库就是「假完成」。 */
export async function apiTodoSetStatus(input: {
  id: string;
  status: 'done' | 'confirmed';
}): Promise<{ ok: boolean; reason?: string }> {
  if (!isWeapp) return setTodoStatus(input.id, input.status);
  try {
    const res = await callFunction<{ ok?: boolean; reason?: string }>('todoStatus', input);
    // 云函数契约是裸业务体 { ok, reason }：形状不对按调用失败处理，不能把 undefined 当成功
    if (!res || typeof res.ok !== 'boolean') return { ok: false, reason: 'call_failed' };
    return { ok: res.ok, reason: res.reason };
  } catch (err) {
    console.warn('[API] todoStatus call failed:', err);
    return { ok: false, reason: 'call_failed' };
  }
}

/** 编辑已有日程（标题/日期时间/地点/备注）。
 *
 *  · H5：直接写 `dailyPlanStore`（本地真实数据 + 回读校验），该键在 SYNC_KEYS 内，
 *    写盘即触发云同步推送；刷新/重登后仍在。
 *  · 小程序：走 `chat` 云函数的 `action='applyPlan'` 更新分支（服务端按 _id + openid 收敛），
 *    与一键重排同一条持久化通道，不新开旁路存储。
 *  失败一律返回 ok:false，调用方**不得**据此刷新成「已保存」。
 */
export interface EventUpdatePayload {
  id: string;
  title: string;
  /** 'YYYY-MM-DD HH:mm' */
  startTime: string;
  endTime?: string;
  location?: string;
  note?: string;
}
export async function apiUpdateEvent(payload: EventUpdatePayload): Promise<{ ok: boolean; reason?: string }> {
  if (!isWeapp) {
    return updateEvent(payload.id, {
      title: payload.title,
      startTime: payload.startTime,
      endTime: payload.endTime || null,
      location: payload.location || null,
      note: payload.note || null
    });
  }
  try {
    const res = await callFunction<{ saved?: number; ids?: string[] } | null>('chat', {
      action: 'applyPlan',
      events: [
        {
          eventId: payload.id,
          title: payload.title,
          startTime: payload.startTime,
          endTime: payload.endTime || '',
          location: payload.location || '',
          note: payload.note || ''
        }
      ]
    });
    const saved = res && typeof res.saved === 'number' ? res.saved : 0;
    return saved > 0 ? { ok: true } : { ok: false, reason: 'cloud_rejected' };
  } catch (err) {
    console.warn('[API] updateEvent cloud call failed:', err);
    return { ok: false, reason: 'call_failed' };
  }
}

/**
 * 删除日程（日历编辑面板的「删除」入口）。
 *
 *  · H5：`dailyPlan.deleteEvent` 本地删除 + 回读校验；writePlan 会给消失的条目留墓碑，
 *    删除事实才能同步到其他设备（直接清空数组会让另一台设备把它复活）。
 *  · 小程序：`chat` 云函数 `action='applyPlan'` + `deleted:true`，服务端按 _id + openid 收敛后硬删
 *    （晨报只查在库行，不需要墓碑）。
 *  失败一律返回 ok:false，调用方**不得**据此把行从界面移除。
 */
export async function apiDeleteEvent(id: string): Promise<{ ok: boolean; reason?: string }> {
  if (!isWeapp) return deleteEvent(id);
  try {
    const res = await callFunction<{ saved?: number } | null>('chat', {
      action: 'applyPlan',
      events: [{ eventId: id, deleted: true, title: '', startTime: '' }]
    });
    const saved = res && typeof res.saved === 'number' ? res.saved : 0;
    return saved > 0 ? { ok: true } : { ok: false, reason: 'cloud_rejected' };
  } catch (err) {
    console.warn('[API] deleteEvent cloud call failed:', err);
    return { ok: false, reason: 'call_failed' };
  }
}

/** 获取今日晨报。
 *
 *  2026-11-04（fix(calendar-edit)）：小程序云函数 `getBriefing` 直接返回数据库原始文档，
 *  日程/待办的唯一标识是 `_id`，而前端类型与所有写入接口（todoStatus / applyPlan）用的是 `id`。
 *  此前两端形状不一致 —— 小程序端日历渲染 key 为 undefined、编辑/勾选找不到条目。
 *  这里统一补 `id`（H5 本地 mock 本来就有 id，不受影响）。
 *
 *  2026-12-03：随请求带上用户城市。小程序端 `user-city` 只存在本机 storage（云函数读不到
 *  H5 那边的 user_kv），不传的话云端取天气时没有行程就一律回落到北京 —— 非北京用户会
 *  在微信里看到北京的天气，且毫无提示。空值不传，保持云端「默认北京」的既有行为。
 */
export function apiGetBriefing(): Promise<Briefing> {
  const city = String(Taro.getStorageSync('user-city') || '').trim();
  return callFunction<Briefing>('getBriefing', city ? { city } : undefined).then(normalizeBriefingIds);
}

/** 把云端原始文档的 `_id` 归一成前端契约里的 `id`（只补缺失，不覆盖已有值） */
function normalizeBriefingIds(briefing: Briefing): Briefing {
  const withId = <T extends { id?: string; _id?: string }>(row: T): T => {
    if (!row || row.id) return row;
    return row._id ? { ...row, id: row._id } : row;
  };
  return {
    ...briefing,
    events: Array.isArray(briefing.events) ? briefing.events.map(withId) : [],
    todos: Array.isArray(briefing.todos) ? briefing.todos.map(withId) : []
  };
}

/** 视频新闻（B站热榜，公开内容免登录）。
 *
 *  2026-10-30 改口径 —— **H5 端不再走 webSearch 云函数**：
 *  应用数据库里**没有** `webSearch` 这个 PG 函数（线上实测 404 PGRST202
 *  "Could not find the function public.webSearch"），所以原来这条调用在 H5 上
 *  **必然失败** ⇒ 晨报页的视频卡片在线上永远不渲染（小程序端 `Taro.cloud.callFunction` 正常）。
 *  现在 H5 改读**同源热点载荷里的 videos 字段**（由 .tools/fetch-data.js 从 B站热榜产出，
 *  与热点条目同一个 JSON、同一次请求 ⇒ 不新增任何网络请求，反而少掉那一发注定 404 的 rpc）。
 *  失败（拿不到热点载荷）抛错由调用方降级为「不渲染该卡片」——
 *  不提供本地 mock：视频新闻无法诚实地伪造，宁缺毋假。 */
export async function apiGetVideoNews(): Promise<VideoNewsItem[]> {
  if (!isWeapp) {
    const payload = await getHotspotPayload();
    return normalizeVideoItems(payload ? payload.videos : []);
  }
  const raw = await callFunction<unknown>('webSearch', { action: 'videoNews' });
  return normalizeVideoItems(raw);
}

/** 工作助手动作 */
export type WorkAction = 'summary' | 'points' | 'advice';

/** 语音/文字对话（deep=true 深度思考；work 传入时进入工作助手模式：总结/要点/建议；image 为 AI 附带图片）
 *  action='plan' 时附带 proposals（排班方案原文，云侧不写库）；
 *  memories 为 AI 抽取的长期偏好（M-03，由 utils/memory.ts 落库）；
 *  memories 入参为记忆回灌：发消息时带上用户长期记忆，服务端注入上下文供模型遵守 */
export function apiChat(
  message: string,
  type: 'text' | 'voice' = 'text',
  deep = false,
  work?: { action: WorkAction },
  memories?: string[]
): Promise<{
  reply: string;
  action: string;
  image?: string;
  proposals?: PlanProposalRaw[];
  memories?: string[];
}> {
  return callFunction<{
    reply: string;
    action: string;
    image?: string;
    proposals?: PlanProposalRaw[];
    memories?: string[];
  }>('chat', {
    message,
    type,
    deep,
    mode: work ? 'work' : undefined,
    workAction: work ? work.action : undefined,
    memories
  });
}

/**
 * H5 AI 流式对话（F-03）：cloud.llm 流式收集 + 客户端打字机增量回调，返回最终 reply/action；
 * 返回 null = 云端 LLM 不可用（未登录 / 无可用模型 / 流失败），调用方降级 apiChat 整段。
 * weapp 端受云函数非流式限制维持整段返回。
 * memories 为记忆回灌：随请求进入 system 契约与用户上下文。
 * 2026-10-24：返回类型由内联 `{reply, action}` 升级为 ChatStreamResult —— 上游
 * chatCloudStream 已透传 proposals（排班候选）/memories（记忆条目），包装层注解
 * 没同步，导致调用方读 streamed.proposals 编译不过（TS2339 ×7）。
 */
export function apiChatStream(
  message: string,
  deep: boolean,
  onDelta: (chunk: string) => void,
  memories?: string[],
  hooks?: ChatStreamHooks
): Promise<ChatStreamResult | null> {
  return chatCloudStream(message, deep, onDelta, memories, hooks);
}

/** 收藏列表 */
export function apiGetLibrary(): Promise<CollectionItem[]> {
  return callFunction<CollectionItem[]>('getLibrary');
}

/** 今日热点资讯（v2.0，来源强制标注；云函数就绪前双端走本地 mock） */
export function apiGetHotspot(): Promise<HotspotNews[]> {
  return callFunction<HotspotNews[]>('getHotspot');
}

/** 视频精选（2026-10-25；2026-10-30 改 H5 数据源）：B站热榜视频（带封面/时长/播放量）。
 *
 *  H5 端改读**同源热点载荷的 videos 字段** —— 原先走的是 webSearch 云函数的 videoNews 动作，
 *  而应用数据库里没有 `webSearch` 这个 PG 函数（线上实测 404 PGRST202）⇒ **必然失败**、
 *  返回 []、板块永不渲染。现在与热点条目共用同一次 JSON 请求 ⇒ 净请求数 **-1**。
 *
 *  任何失败（拿不到载荷 / 数据为空）一律返回 [] —— 调用方按空数组隐藏板块，
 *  不显示假加载态也不报错弹窗（免费增值内容，不值得打扰）。 */
export async function apiVideoNews(): Promise<HotspotNews[]> {
  if (!isWeapp) {
    try {
      const payload = await getHotspotPayload();
      return payload && Array.isArray(payload.videos) ? payload.videos : [];
    } catch (err) {
      console.warn('[api] videoNews failed:', err);
      return [];
    }
  }
  try {
    const payload = (await invoke('webSearch', { action: 'videoNews' })) as {
      code: number;
      data: HotspotNews[] | null;
      message?: string;
    };
    if (payload && payload.code === 0 && Array.isArray(payload.data)) return payload.data;
    return [];
  } catch (err) {
    console.warn('[api] videoNews failed:', err);
    return [];
  }
}

/** 全网资讯搜索（F29）。
 *
 *  2026-12-10 改口径 —— **H5 不再走 webSearch 云函数**（应用数据库里没有这个 PG 函数，
 *  线上实测 404 PGRST202；`invoke` 在发请求之前就会抛 `rpc-not-allowed:webSearch`，
 *  所以改前 H5 的「全网」永远是失败态、一个网络请求都不发）。
 *  H5 现在直连**公开资讯源**（站点自己的 WP REST 搜索接口，CORS 由源站开放，无需 key）：
 *  取数与归一化在 services/webSearch.ts + cloudfunctions/webSearch/news-search.js，
 *  与云函数共用同一份解析。返回 **null = 通道失败（可重试）**，**[] = 真的没搜到**。
 *
 *  weapp 端语义不变：仍走微信云函数（Taro.cloud.callFunction），不经过 H5 的直连通道。
 */
export async function apiNewsSearch(keyword: string): Promise<HotspotNews[] | null> {
  const kw = keyword.trim();
  if (!kw) return [];
  if (!isWeapp) {
    try {
      const res = await searchWebNews(kw);
      if (!res.ok) {
        // 全部源失败：如实返回失败态（不吞成 []，否则「没搜到」和「没连上」混为一谈）
        console.warn(
          '[api] newsSearch all sources failed:',
          res.sources.filter((s) => !s.ok).map((s) => `${s.id}:${s.reason}`).join(',')
        );
        return null;
      }
      // 功能记账：至少有一个源成功响应（含零结果）才算一次真实检索
      recordUsage('search');
      return res.items;
    } catch (err) {
      console.warn('[api] newsSearch failed:', err);
      return null;
    }
  }
  try {
    const payload = (await invoke('webSearch', { action: 'searchNews', keyword: kw.slice(0, 30) })) as {
      code: number;
      data: HotspotNews[] | null;
      message?: string;
    };
    if (payload && payload.code === 0 && Array.isArray(payload.data)) {
      // 功能记账：`code===0` 且是数组才算"真拿到结果"；下面两条失败分支都不记。
      recordUsage('search');
      return payload.data;
    }
    console.warn('[api] newsSearch bad payload:', payload && payload.message);
    return null;
  } catch (err) {
    console.warn('[api] newsSearch failed:', err);
    return null;
  }
}

/** 资讯反馈（F22）：记录 👍/👎，驱动内容瘦身；本地持久化 + 云端落库
 *
 *  2026-10-30 更正口径（**此前的注释是错的**）：
 *  H5 端**并不是**「从未落库」—— `newsFeedback` 在 `services/cloudSync.ts` 的 SYNC_KEYS 里，
 *  本地写入会被劫持并推到应用库的 `user_kv`（RLS 按 owner 隔离），**数据确实上云了**。
 *  真正的问题反过来：H5 端每次点赞还要**额外**调一次 webSearch 云函数的 feedback 动作，
 *  而应用数据库里没有 `webSearch` 这个 PG 函数（线上实测 404 PGRST202）⇒ 这一发**必然失败**：
 *  白费一个请求、还会把「webSearch」登记进降级表（于是页级横幅亮出「云端功能暂不可用」，
 *  在数据其实是真数据的热点页 = 把真实数据说成演示数据）。
 *
 *  ⇒ H5 直接跳过这次调用（cloudSync 负责上云），weapp 保留（微信云函数按 openid 聚合）。 */
export function apiNewsFeedback(id: string, feedback: 'up' | 'down'): Promise<{ id: string; feedback: 'up' | 'down' }> {
  // 本地持久化（双端即时生效；H5 由此经 cloudSync 上云）
  try {
    const raw = Taro.getStorageSync('newsFeedback') || {};
    raw[id] = feedback;
    Taro.setStorageSync('newsFeedback', raw);
  } catch (err) {
    console.warn('[api] newsFeedback persist failed:', err);
  }
  if (!isWeapp) {
    // H5：cloudSync 的 SYNC_KEYS 已包含 newsFeedback ⇒ 落库由它负责，这里不再发注定失败的一发。
    return Promise.resolve({ id, feedback });
  }
  // weapp：云函数落库；失败不阻塞本地标记（登录态/网络不通时静默降级为纯本地）
  return invoke('webSearch', { action: 'feedback', id, feedback })
    .then(() => ({ id, feedback }))
    .catch((err) => {
      console.warn('[api] newsFeedback cloud sync failed:', err);
      return { id, feedback };
    });
}

/**
 * 用户主动反馈（2026-10-24 新增）—— 补齐「有问题怎么办」的主动通道。
 *
 * 通道矩阵（与 dataSource 的白名单口径一致）：
 *   · weapp：调 feedback 云函数落 feedback 集合（含 openid 归属、类型白名单、长度上限）；
 *   · H5（2026-10-24 接通）：直接 insert 应用库 `feedback` 表（RLS insert-own，
 *     owner_id 由 DEFAULT auth.uid() 服务端填充；类型白名单/长度上限是表级 CHECK）。
 *     失败仍返回 false，由调用方如实告知「没提交成功」（2026-11-15 起不再引导发邮件 ——
 *     原来的 support@morningbrief.cn 域名从未注册，邮件必退信）。
 *
 * 返回值语义：true = 已落库；false = 未落库（调用方必须让用户看见，不能显示"提交成功"）。
 */
export async function apiSubmitFeedback(input: {
  type: 'suggestion' | 'data' | 'account' | 'other';
  content: string;
  contact?: string;
  page?: string;
}): Promise<boolean> {
  if (!isWeapp) return feedbackInsert(input);
  try {
    const res = (await invoke('feedback', {
      type: input.type,
      content: input.content,
      contact: input.contact || '',
      page: input.page || ''
    })) as { ok?: boolean } | null;
    return Boolean(res && res.ok === true);
  } catch (err) {
    // 生产构建会剔除 console.warn，故失败路径同时由返回值告诉 UI（不依赖日志）
    console.warn('[api] submitFeedback failed:', err);
    return false;
  }
}

/** 更新习惯设置。
 *
 * H5 同样不走云函数（原因同 apiLogin）：`updateSettings` 也不在白名单内，
 * mock 版只 `console.info` 不落盘 → 用户改了昵称/推送时间/偏好，刷新即丢。
 * H5 改为写 `user-settings`（已在 cloudSync 同步表内，写入即跨设备生效），
 * 再用真会话重建档案返回，保证返回值与下次 init 读到的一致。 */
export async function apiUpdateSettings(
  payload: Partial<Pick<UserProfile, 'nickname' | 'briefingTime' | 'preferences'>>
): Promise<UserProfile> {
  if (!isWeapp) {
    // 先确认会话再落盘：反过来的话，会话已失效时设置已经写进本地却返回失败，
    // 用户会看到「保存失败」但值其实变了 —— 下次登录又会读到那个"失败"的值。
    // ⚠️ 只判"有没有会话"，**不判 `user.id` 是否为空** —— 后者是 SDK 允许的合法状态
    //   （userFromSessionPayload: `id: typeof r.sub === 'string' ? r.sub : ''`），
    //   据此拒绝会让登录用户改不了设置。
    const session = await getSession();
    if (!session) throw new Error('no-cloud-session');
    writeProfileSettings(payload);
    // buildProfileFromSession 内部会重读刚写入的设置，返回值即刷新后的档案
    return buildProfileFromSession(session);
  }
  return callFunction<UserProfile>('updateSettings', payload);
}

/** 用量查询 */
export function apiGetUsage(): Promise<Usage> {
  return callFunction<Usage>('getUsage');
}

/** 创建订阅订单（三通道路由） */
export interface CreateOrderPayload {
  planId: PayOrder['planId'];
  channel: PayChannel;
  /** alipay 通道：buyerId（2088 开头 userId） */
  buyerId?: string;
  /** douyin 通道：openid（服务端 code2Session 换得） */
  openid?: string;
  /** callFunction 的 Record<string, unknown> 索引签名要求 */
  [key: string]: unknown;
}
export function apiCreateOrder(payload: CreateOrderPayload): Promise<CreateOrderResult> {
  return callFunction<CreateOrderResult>('createOrder', payload as unknown as Record<string, unknown>);
}

/** 注销账号并删除全部数据（F18） */
export function apiDeleteAccount(): Promise<{ deleted: boolean }> {
  return callFunction<{ deleted: boolean }>('deleteAccount');
}

/* ------------------------------------------------------------------ */
/* 排班「先提议后执行」（S-01）                                          */
/*                                                                      */
/* 约定：这里只放「落库所需的最小可用类型」。B1 批次的 src/utils/         */
/* schedule.ts 会 import 下面这些类型并在其基础上扩展（busyness / reason */
/* / score / conflict 等字段），本文件不再重复定义富类型，避免冲突。       */
/* ------------------------------------------------------------------ */

/** 候选时段（最小集：只保留起止时间，'YYYY-MM-DD HH:mm'） */
export interface SlotCandidate {
  startTime: string;
  endTime: string;
}

/** 排班方案条目（最小集） */
export interface PlanProposalItem {
  key?: string;
  title: string;
  /** 原时间（改期场景；新建时为空） */
  fromTime?: string;
  /** 新时间 */
  toTime?: string;
  endTime?: string;
  /** 改期场景为现有日程 id；新建场景为空 */
  eventId?: string;
  /** 默认全选（PRD S-01） */
  checked?: boolean;
  candidates?: SlotCandidate[];
}

/** 排班方案（AI 只提议，勾选后才由 apiApplyPlan 落库） */
export interface PlanProposal {
  id?: string;
  /** 卡片头部标题 */
  title?: string;
  /** 是否走了扩窗 / 次日兜底 */
  extended?: boolean;
  createdAt?: string;
  items: PlanProposalItem[];
}

/** 落库单条日程 */
export interface PlanApplyEvent {
  /** 有值 = 改期（update）；无值 = 新建（add） */
  eventId?: string;
  title: string;
  /** 'YYYY-MM-DD HH:mm' */
  startTime: string;
  endTime?: string;
}

/** apiApplyPlan 入参（兼容 schedule.ts 的 applyProposal() 返回值直接透传） */
export interface PlanApplyPayload {
  events: PlanApplyEvent[];
  /** 来源方案 id，便于云函数侧溯源 */
  proposalId?: string;
  /** schedule.ts applyProposal() 的 count，透传时忽略 */
  count?: number;
}

/** apiApplyPlan 出参 */
export interface PlanApplyResult {
  /** 实际写入条数 */
  saved: number;
  /** 写入 / 更新的日程 id 列表（云函数未返回时为空数组） */
  ids: string[];
  /** false = 落库失败（云函数未就绪等），调用方据此决定是否提示 */
  ok: boolean;
}

/**
 * 排班方案落库（S-01）：eventId 存在走 update，否则 add。
 * 走 chat 云函数的 action='applyPlan' 契约（本轮不新增云函数）；
 * 任何失败 console.warn 后降级返回 ok=false，不抛错阻断对话。
 */
export async function apiApplyPlan(payload: PlanApplyPayload): Promise<PlanApplyResult> {
  const raw = Array.isArray(payload.events) ? payload.events : [];
  const events = raw.filter((e) => e && e.title && e.startTime);
  if (events.length === 0) {
    // ⚠️ 必须区分两种"空"：
    //  · 调用方**根本没传**条目 → 合法的 no-op，返回 ok:true；
    //  · 调用方传了条目、但**全部**因缺 title/startTime 被过滤掉 → 这是失败。
    //    若此处返回 ok:true，调用方会据此宣称「已落库」——例如把习惯守护记录标记为
    //    「已撤销」并销毁重试入口，而远端**一个字都没写**，用户既没还原也失去重试能力。
    if (raw.length > 0) {
      console.warn('[api] applyPlan: all events malformed (missing title/startTime), nothing written');
      return { saved: 0, ids: [], ok: false };
    }
    return { saved: 0, ids: [], ok: true };
  }
  // H5：没有 chat 云函数，callFunction 会落到模型/示例数据，**根本不会写日程**。
  // 旧实现随后把缺失的 saved 默认成 events.length ⇒ 界面显示「已加入日程」，
  // 日历里一条都没有（2026-11-19 审计确认）。这里直接写本地 dailyPlanStore。
  // H5：没有 chat 云函数，旧实现会把缺失的 saved 默认成 events.length ⇒ UI 假成功。
  // 这里直接写本地 dailyPlanStore，并回读校验。
  if (!isWeapp) return applyPlanLocally(events);
  try {
    const res = await callFunction<Partial<PlanApplyResult> | null>('chat', {
      action: 'applyPlan',
      proposalId: payload.proposalId,
      events
    });
    // 只信云函数明确返回的 saved；缺失时不得默认成「全部成功」（那正是 H5 假成功的来源）
    if (!res || typeof res.saved !== 'number') {
      console.warn('[api] applyPlan: cloud returned no saved count, treat as failure');
      return { saved: 0, ids: [], ok: false };
    }
    const ids = Array.isArray(res.ids) ? res.ids : [];
    return { saved: res.saved, ids, ok: res.saved === events.length };
  } catch (err) {
    console.warn('[api] applyPlan failed:', err);
    return { saved: 0, ids: [], ok: false };
  }
}

/** 购物清单：list/add/toggleBought/remove/addPrice（真机用云函数按 openid 隔离；H5 走本地 mock） */
export interface ShoppingPrice {
  platform: string;
  price: number;
}
export interface ShoppingItem {
  id: string;
  name: string;
  targetPrice?: number;
  link?: string;
  bought: boolean;
  createdAt: string;
  prices: ShoppingPrice[];
  /** 上次已提醒的价格（P-01 降价提醒去重，由 utils/price.ts 维护） */
  lastNotifiedPrice?: number;
}
export function apiShoppingList(): Promise<ShoppingItem[]> {
  return callFunction<ShoppingItem[]>('shopping', { action: 'list' });
}
export function apiShoppingAdd(payload: { name: string; targetPrice?: number }): Promise<ShoppingItem | null> {
  return callFunction<ShoppingItem | null>('shopping', { action: 'add', ...payload });
}
export function apiShoppingToggleBought(id: string): Promise<{ id: string; bought: boolean } | null> {
  return callFunction<{ id: string; bought: boolean } | null>('shopping', { action: 'toggleBought', id });
}
export function apiShoppingRemove(id: string): Promise<{ id: string } | null> {
  return callFunction<{ id: string } | null>('shopping', { action: 'remove', id });
}
export function apiShoppingAddPrice(
  id: string,
  platform: string,
  price: number
): Promise<{ id: string; prices: ShoppingPrice[] } | null> {
  return callFunction<{ id: string; prices: ShoppingPrice[] } | null>('shopping', {
    action: 'addPrice',
    id,
    platform,
    price
  });
}

/** 设置心理价位（P-01 降价提醒阈值） */
export function apiShoppingSetTargetPrice(
  id: string,
  price: number
): Promise<{ id: string; targetPrice: number } | null> {
  return callFunction<{ id: string; targetPrice: number } | null>('shopping', {
    action: 'setTargetPrice',
    id,
    price
  });
}

/** 清除心理价位（P-01） */
export function apiShoppingClearTargetPrice(id: string): Promise<{ id: string } | null> {
  return callFunction<{ id: string } | null>('shopping', { action: 'clearTargetPrice', id });
}

/**
 * 标记「已提醒价」（P-01 去重的服务端落点）。
 *
 * 改前行为：手动记价命中后只写客户端本地 storage ⇒ 服务端 lastNotifiedPrice 恒空
 *   ⇒ 次日晨报对同一价位再次提醒，重复打扰用户。
 * 现在两端口径一致：真机写云端 shopping 集合，H5 写本地 mock 清单。
 */
export function apiShoppingMarkNotified(
  id: string,
  price: number
): Promise<{ id: string; lastNotifiedPrice: number } | null> {
  return callFunction<{ id: string; lastNotifiedPrice: number } | null>('shopping', {
    action: 'markNotified',
    id,
    price
  });
}

/* ---------------- 结构化比价（P-01 比价数据源，免 key）----------------
 * 数据来自 chat 云函数的 action='compare'（通义联网检索读公开商品页）。
 * 京东/淘宝/拼多多都不给个人主体发 API key，故不接平台 API、不自建抓价基建 ——
 * 价格由联网检索给出，rows 为空 = 诚实降级（检索不可用/无可靠结果），绝不编造。 */

/** 单个平台的一行比价（source 为该平台商品页链接，可能缺失） */
export interface PriceCompareRow {
  platform: string;
  price: number;
  note?: string;
  source?: string;
}
/** 一次结构化比价的结果 */
export interface PriceCompareResult {
  title: string;
  rows: PriceCompareRow[];
  /** 一句结论（点名最低价平台）；rows 为空时是诚实兜底文案 */
  reply: string;
  /** 带来源链接的行数（前端据此决定要不要显示「来源」列） */
  sourceCount: number;
}

/**
 * 结构化比价（当前多平台价）。query 可以是商品链接或商品名。
 * 返回 null = 调用失败（网络/云函数不可达等），调用方如实提示，不假装有结果。
 * ⚠️ H5 预览不支持（chat 云函数不在 H5 RPC 白名单，本地又不该编造价格）⇒ 会抛错，
 *    页面接住后显示「H5 预览不支持 AI 比价」。
 */
export function apiPriceCompare(query: string): Promise<PriceCompareResult | null> {
  return callFunction<PriceCompareResult | null>('chat', { action: 'compare', query });
}

/**
 * 截图比价（2026-12-03，key 走不通后的替代）：用户主动提供商品页截图，
 * 视觉模型只读截图里真实可见的价格，不登录平台、不抓接口、不代持账号。
 * 返回 null = 调用失败（额度/网络/识别失败），调用方如实提示。
 * ⚠️ 仅小程序端：H5 的 extract 走本地 LLM 代理，没有这条截图比价通道。
 */
export interface PriceScanResult {
  title: string;
  rows: PriceCompareRow[];
  reply: string;
}
export function apiPriceScan(images: string[]): Promise<{ price?: PriceScanResult } | null> {
  return callFunction<{ price?: PriceScanResult } | null>('extract', { purpose: 'price', images });
}

/* ---------------- 记账（v2.0 F23）----------------
 * 形态与购物清单一致：H5 走 src/data/ledger.ts 的本地实现（callFunction 会先试
 * invoke，而 ledger 不在 RPC 白名单，必然失败后落到本地）。
 * 记账是**用户真实本地数据**，故已在 services/cloud.ts 的 REAL_LOCAL_ACTIONS
 * 语义内处理 —— 不登记降级，UI 不会误标成「演示数据」。 */
export type { LedgerBudget, LedgerCategory, LedgerEntry, LedgerKind, LedgerSummary } from '@/types';
/* ⚠️ `export type { … } from` **不会**把类型引入本模块作用域，
   下面的函数签名要用它们，必须另写一条import —— 否则 tsc 报
   "Cannot find name 'LedgerEntry'"（2026-10-15 踩到）。 */

export interface LedgerAddPayload {
  amount: number;
  kind: 'expense' | 'income';
  categoryId: string;
  note?: string;
  date?: string;
  /** 外部交易号（银行/支付宝流水号）。导入时带上来并落库 ⇒ 重复导入按它去重；
   *  缺了它，同一笔账单每次导入都会全量再写一遍（2026-11-29 P0-B）。 */
  externalId?: string;
}

export function apiLedgerInit(): void {
  ledgerEnsureCategories();
  /**
   * 2026-12-03：清理过期墓碑（>90 天且本机确认过同步）。
   * 尽力而为 —— 清理失败绝不能把用户挡在记账页外面。
   */
  try {
    const dropped = ledgerPruneTombstones(Date.now(), (key) => getKeySyncTs(key));
    if (dropped > 0) console.warn(`[ledger] 清理过期墓碑 ${dropped} 条`);
  } catch (e) {
    console.warn('[ledger] 墓碑清理失败（不影响记账）', e);
  }
}
export function apiLedgerEntries(): Promise<LedgerEntry[]> {
  return Promise.resolve(ledgerLoadEntries());
}
export function apiLedgerCategories(): Promise<LedgerCategory[]> {
  return Promise.resolve(ledgerLoadCategories());
}
export function apiLedgerBudget(): Promise<LedgerBudget> {
  return Promise.resolve(ledgerLoadBudget());
}
export function apiLedgerAdd(payload: LedgerAddPayload): Promise<LedgerEntry | null> {
  return Promise.resolve(ledgerAddEntry(payload));
}
/** 账单转存（收件箱）：分类推断 + 日期归一都收口在 data/ledger.ts，页面不再自己拼 */
export function apiLedgerAddBill(bill: {
  title: string;
  amount: number;
  dueDate?: string | null;
  source?: string;
}): Promise<LedgerEntry | null> {
  return Promise.resolve(ledgerAddEntryFromBill(bill));
}
export function apiLedgerUpdate(
  id: string,
  // 2026-12-03：支持 kind（编辑时改收支方向，否则只能删了重记）
  patch: Partial<Pick<LedgerEntry, 'amount' | 'categoryId' | 'note' | 'date' | 'kind'>>
): Promise<LedgerEntry | null> {
  return Promise.resolve(ledgerUpdateEntry(id, patch));
}
export function apiLedgerRemove(id: string): Promise<boolean> {
  return Promise.resolve(ledgerRemoveEntry(id));
}
export function apiLedgerSaveBudget(budget: LedgerBudget): Promise<LedgerBudget | null> {
  return Promise.resolve(ledgerSaveBudget(budget));
}
export function apiLedgerAddCategory(
  name: string,
  kind: 'expense' | 'income',
  icon?: string
): Promise<LedgerCategory | null> {
  return Promise.resolve(ledgerAddCategory(name, kind, icon));
}
export function apiLedgerRemoveCategory(id: string): Promise<boolean> {
  return Promise.resolve(ledgerRemoveCategory(id));
}
/** 该分类是否内置（内置分类不可删除）—— 页面据此**不渲染**删除入口，
 *  避免给用户一个点了必然失败的按钮。数据层另有兜底（removeCategory 拒绝内置）。 */
export function apiLedgerIsBuiltinCategory(id: string): boolean {
  return ledgerIsBuiltinCategory(id);
}
/** 改分类（改名 / 换图标）。内置分类不可改 ⇒ 返回 null；失败也返回 null，调用方必须提示。 */
export function apiLedgerUpdateCategory(
  id: string,
  patch: { name?: string; icon?: string }
): Promise<LedgerCategory | null> {
  return Promise.resolve(ledgerUpdateCategory(id, patch));
}
/** 导出记账数据（CSV/JSON）。四态语义与双端能力差异见 data/ledger.ts。 */
export function apiLedgerExport(format: 'csv' | 'json'): Promise<LedgerExportResult> {
  return ledgerExportData(format);
}
