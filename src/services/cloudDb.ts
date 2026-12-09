/**
 * 云数据库访问层（H5）—— user_kv 同步键 + llm_events 用量记账 + feedback 用户反馈。
 *
 * 为什么需要它（2026-10-13 H5 迁移）：产品从微信小程序迁到 H5 + WorkBuddy 云后端。
 * 此前 H5 的用户数据只有 localStorage，`/api/user/data` 与 `/api/user/sync` 两个同步端点
 * 在静态托管下恒 404/501 —— **跨设备同步从未真正工作过**。本层把同步落到云数据库：
 * `user_kv`（一行一个 localStorage 同步键）+ `llm_events`（只增不改的用量事件）；
 * 2026-10-24 起新增 `feedback` 表直插（用户反馈此前在 H5 只能走邮件兜底）。
 *
 * 安全边界（平台硬规则，code-generation.md 原文）：
 *   · 身份由 `cloud.auth` 会话在请求层自动附带，**客户端绝不传 token / user id / owner_id**；
 *   · 表的 owner 列由 `DEFAULT auth.uid()` 服务端填充，RLS（owner_id = auth.uid()）兜底；
 *   · 不手写任何 `/.cloud/**` fetch —— 一律走 SDK 的 `from()` / `rpc()`。
 *
 * 失败语义：所有函数失败返回 null（不抛），调用方决定降级；
 * 但**「没登录」与「后端不可用」是两回事** —— 前者由调用方先用 getSession() 判掉，
 * 本层的 null 一律意味着真故障，值得 console.error 留痕（铁律：console.warn 会被
 * 生产构建剔除，留痕必须用 console.error）。
 */

import { getCloudDatabase, getSession } from './cloudAuth';
import type { DbResponse } from './cloudAuth';

/** user_kv 一行（同步键） */
export interface KvRow {
  key: string;
  value: unknown;
  /** 客户端写入时间戳（epoch ms），跨设备「新者赢」用 */
  clientTs: number;
  /**
   * 服务端写入时间戳（epoch ms，取自 user_kv.updated_at）。
   * G12：client_ts 是**写入设备**的时钟，设备时钟一偏，"新者赢"就判错 ⇒
   * 拿服务端时间做参照，才能发现时钟偏差（偏差过大时不允许静默覆盖）。
   * 后端还没返回这一列时为 undefined（兼容旧库：退化回原来的判定）。
   */
  serverTs?: number;
}

/** 把 updated_at（ISO 串或时间戳）转成 epoch ms；拿不到就 undefined */
function toServerTs(raw: unknown): number | undefined {
  if (raw == null) return undefined;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** llm_events.kind 的合法值 */
export type LlmEventKind = 'chat' | 'voice';

/** 把 SDK 信封归一：error 非空即失败（返回 null），顺带留痕 */
function unwrap<T>(res: DbResponse<T>, what: string): T | null {
  if (res.error) {
    // console.error 而非 console.warn：后者会被生产构建剔除，线上零痕迹（铁律）
    console.error(`[cloudDb] ${what} failed:`, res.error.code || '', res.error.message || '');
    return null;
  }
  return res.data;
}

/**
 * 归一错误码（2026-12-09 实测）：本平台（WorkBuddy 云数据库）把 PostgreSQL / PostgREST
 * 的错误码统一加了 `DATABASE_` 前缀 —— 实测拿到的是 `DATABASE_42501`（权限拒绝）与
 * `DATABASE_PGRST202`（函数不存在），而 SDK 层文档写的是裸 `42501` / `PGRST202`。
 *
 * 为什么必须做这一步：注销链路的分流全靠这三个码 ——
 *   · PGRST202 → 'not-deployed'（SQL 未上线，灰度静默）
 *   · 42501    → 'denied-anon' / 'denied-authenticated'（会话过期 vs 真故障）
 *   · 23505    → 单号已存在（重复提单）
 * 用裸码比较时**一次都不会命中**，全部塌成 'failed'：灰度分支静默失效、
 * 每次重试都被报成失败、完成页因此更容易谎报「未提交」。两种形态都认。
 */
const pgCode = (code?: string | null) => String(code || '').replace(/^DATABASE_/, '');

/**
 * 读当前用户全部同步键。
 * RLS 保证只返回自己的行；未登录时数据库侧直接拒绝（返回 null）。
 * signal 供调用方做拉取超时（SDK 构建器原生支持 abortSignal）。
 */
export async function kvGetAll(signal?: AbortSignal): Promise<KvRow[] | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  let q = db.from('user_kv').select('key, value, client_ts, updated_at').order('key');
  if (signal) q = q.abortSignal(signal);
  const res = await q;
  const rows = unwrap(res, 'kvGetAll');
  if (!rows) return null;
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      key: String(row.key || ''),
      value: row.value,
      clientTs: Number(row.client_ts) || 0,
      serverTs: toServerTs(row.updated_at)
    };
  });
}

/** user_kv 的轻量版本行：只带 key 与 client_ts，不带宽字段 value（PR-3 版本门禁用） */
export interface KvVersion {
  key: string;
  clientTs: number;
  /** 服务端写入时间戳（epoch ms）—— G12：用于估计设备时钟偏差 */
  serverTs?: number;
}

/**
 * 读当前用户全部同步键的**版本号**（key + client_ts），不取 value。
 *
 * 用途：轮询先拿版本，与本地 meta 比对；没有更新就不做全量 kvGetAll。
 * 代价：多一次请求，但响应只有「key + 时间戳」——典型 46 个同步键约 2KB，
 * 而全量拉的 value 可达数百 KB（browseHistory / sportRuns / ai-memory）。
 * 失败语义与 kvGetAll 一致：true 故障返回 null。
 */
export async function kvGetVersions(signal?: AbortSignal): Promise<KvVersion[] | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  let q = db.from('user_kv').select('key, client_ts, updated_at').order('key');
  if (signal) q = q.abortSignal(signal);
  const res = await q;
  const rows = unwrap(res, 'kvGetVersions');
  if (!rows) return null;
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => {
    const row = r as Record<string, unknown>;
    return {
      key: String(row.key || ''),
      clientTs: Number(row.client_ts) || 0,
      serverTs: toServerTs(row.updated_at)
    };
  });
}

/**
 * 批量 upsert 同步键（一次推送一条 RPC，避免 N 次往返）。
 * 服务端「新者赢」：仅当 incoming ts > 已存 ts 才覆盖 —— 旧设备离线后的陈旧推送
 * 不会盖掉新设备已写入的新值。返回实际写入行数；0 = 全部被更新的远端版本挡住（正常）。
 */
export async function kvSetMany(items: Array<{ key: string; value: unknown; ts: number }>): Promise<number | null> {
  if (items.length === 0) return 0;
  const db = await getCloudDatabase();
  if (!db) return null;
  const payload = items.map((it) => ({ key: it.key, value: it.value, ts: it.ts }));
  const res = await db.rpc<number>('kv_set_many', { p_items: payload });
  const n = unwrap(res, 'kv_set_many');
  return typeof n === 'number' ? n : null;
}

/**
 * 删除当前用户的指定同步键（2026-11-04，P0：撤回健康同意后删除已上传的运动轨迹）。
 *
 * 为什么可以直接删表而不用新增 RPC：`user_kv` 对 authenticated 授了 DELETE，
 * RLS 还要求 `owner_id = auth.uid()`（见 .tools/sql/v1-h5-cloud.sql）——
 * 「删自己的行」不需要任何迁移。
 *
 * 返回值：行数；0 = 本来就没有副本（也算成功）；null = 真故障。
 * ⚠️ PostgREST 的 DELETE 默认不返回 representation（成功时 data 可能为 null），
 *    所以这里**不能用 unwrap**（它把 data=null 当成失败），只看 error。
 */
export async function kvDeleteKeys(keys: string[]): Promise<number | null> {
  if (keys.length === 0) return 0;
  const db = await getCloudDatabase();
  if (!db) return null;
  const res = await db.from('user_kv').delete().in('key', keys);
  if (res.error) {
    // console.error 而非 warn：warn 会被生产构建剔除，线上零痕迹
    console.error('[cloudDb] kvDeleteKeys failed:', res.error.code || '', res.error.message || '');
    return null;
  }
  return Array.isArray(res.data) ? res.data.length : 0;
}

/** 清空当前用户全部同步键（注销账号 / 清除云端数据）。返回删除行数。 */
export async function kvClear(): Promise<number | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  const res = await db.rpc<number>('kv_clear', {});
  const n = unwrap(res, 'kv_clear');
  return typeof n === 'number' ? n : null;
}

/**
 * 清偿当前用户在 H5 自有三表的注销残留（llm_events / feedback / client_errors，I3b）。
 *
 * 走 SECURITY DEFINER 的 `purge_my_h5_data`（上线 SQL：.tools/sql/v3-h5-purge.sql，
 * 由主理人在平台控制台执行后才存在）。**灰度顺序是刻意的**：先发客户端、再执行 SQL——
 * 函数未部署时 PostgREST 返回 PGRST202，本函数如实返回 'not-deployed'，调用方静默跳过，
 * 线上行为与未接此函数时完全一致（零破坏）；只有真实错误才 console.error 留痕。
 * 返回值是状态不是布尔——什么时候都不能把「没删成」说成「已清除」。
 *
 * 42501（权限不足）必须按成因分开判（2026-11-08 复审）：
 *   · 会话已过期 → 请求实际以 anon 发出 → 'denied-anon'，属灰度态（登录后补删即可）；
 *   · 带有效会话仍被拒 → authenticated 的 EXECUTE 被改坏 → 'denied-authenticated'，
 *     这是**所有用户都清不掉数据**的真故障，必须留 console.error，绝不能吞成「预期态」。
 */
export async function purgeMyH5Data(
  /**
   * 本轮注销回执的工单号：服务端清 `support_tickets` 时排除它（v23 的 `p_keep_ticket`）。
   *
   * 为什么单号要由客户端先定好再交给 purge（2026-12-09，P1 竞态）：
   * 注销的既定顺序是「清表 → 清 kv → 提单 → 登出」，工单注定在 purge 之后才插入。
   * 只把 `void purge` 改成 `await` 能挡住「正常返回」的情况，**挡不住请求在客户端超时/
   * 断网、服务端仍在执行**的情况 —— 那时 insert 会落在 purge 的删除窗口里，完成页
   * 显示的单号在库里不存在。带上号让服务端自己排除，才不依赖两边时序。
   */
  keepTicket?: string
): Promise<'ok' | 'not-deployed' | 'denied-anon' | 'denied-authenticated' | 'failed' | 'no-db'> {
  const db = await getCloudDatabase();
  if (!db) return 'no-db';
  // 先取会话（这是「本次请求是否带有效会话」的唯一可信判据；localStorage 里有残留不代表有效）。
  const session = await getSession();
  const hadSession = Boolean(session);
  const call = (params: Record<string, unknown>) => db.rpc<{ purged?: boolean }>('purge_my_h5_data', params);
  const ticket = (keepTicket || '').trim();
  let res = ticket ? await call({ p_keep_ticket: ticket }) : await call({});
  if (ticket && pgCode(res.error?.code) === 'PGRST202') {
    // v23 未执行（线上仍是零参签名）时，PostgREST 报「找不到带该参数的函数」，**一句 SQL 都没跑**。
    // 退回零参调用：行为与迁移前逐字一致，不因为参数没上线就让注销卡住。
    // 留 info 而不是 error —— 这是灰度期预期态，和真故障必须分开（生产构建只保留 error）。
    console.info('[cloudDb] purge_my_h5_data 尚无 p_keep_ticket（v23 未执行），回退零参调用');
    res = await call({});
  }
  if (res.error) {
    if (pgCode(res.error.code) === 'PGRST202') return 'not-deployed';
    if (pgCode(res.error.code) === '42501') {
      if (!hadSession) {
        console.info('[cloudDb] purge_my_h5_data 42501 without session (anon request):', res.error.message || '');
        return 'denied-anon';
      }
      console.error('[cloudDb] purge_my_h5_data 42501 WITH active session — authenticated 的 EXECUTE 可能被收回，三表残留未清偿:', res.error.message || '');
      return 'denied-authenticated';
    }
    console.error('[cloudDb] purge_my_h5_data failed:', res.error.code || '', res.error.message || '');
    return 'failed';
  }
  return 'ok';
}

/**
 * 记一条 LLM 用量事件（chat / voice）。只增不改，配额无法被抹掉。
 *
 * 2026-11-15 起带用量明细（model / 输入输出字符数），供后台做 token 用量管理。
 *
 * ⚠️ 为什么存**字符数**而不是 token 数：SDK（src/assets/wb-sdk.js）的
 * `llm.chat.completions.create` 是白名单式构造请求参数，`stream_options` 在整个 SDK 里
 * 出现 0 次 —— 它不会请求 include_usage，所以流式响应里的 usage 拿不到。
 * 服务端本身是支持的（实测 `stream_options:{include_usage:true}` 时最后一块带
 * prompt_tokens/completion_tokens），但客户端 SDK 不给透传口子。
 * 所以这里如实存字符数，后台按经验系数折算并**标注是估算**，不假装精确。
 */
export interface LlmUsageMeta {
  model?: string;
  /** 输入侧字符数（系统提示 + 用户消息） */
  promptChars?: number;
  /** 输出侧字符数（可见回复，不含 reasoning） */
  completionChars?: number;
}

export async function llmEventInsert(kind: LlmEventKind, meta?: LlmUsageMeta): Promise<boolean> {
  const db = await getCloudDatabase();
  if (!db) return false;
  const res = await db.from('llm_events').insert({
    kind,
    model: (meta && meta.model) || '',
    prompt_chars: Math.max(0, Math.round((meta && meta.promptChars) || 0)),
    completion_chars: Math.max(0, Math.round((meta && meta.completionChars) || 0))
  });
  return unwrap(res, 'llm_events insert') !== null;
}

/** feedback 提交输入（与 apiSubmitFeedback 入参一致） */
export interface FeedbackInput {
  type: 'suggestion' | 'data' | 'account' | 'other';
  content: string;
  contact?: string;
  page?: string;
}

/**
 * 落一条用户反馈（H5 通道，2026-10-24 接通）。
 *
 * 直接 insert `feedback` 表（平台 code-generation.md 的 INSERT 范式），**不是** RPC：
 *   · owner_id 不传 —— `DEFAULT auth.uid()` 服务端填充；RLS 两条策略（insert-own /
 *     select-own）都只 TO authenticated；匿名访客对表无 GRANT，实测 42501 拒绝
 *     （2026-10-24 探针），不存在 client_errors 那种「匿名共主 'anon' 互读」问题；
 *   · 类型白名单 / 长度上限由表级 CHECK 约束强制（对齐微信云函数 feedback 的校验，
 *     客户端被绕过也写不进脏数据）；
 *   · H5 强制登录（needsAuthGate），走到这里的都是真实会话。
 *
 * 失败返回 false（不抛）—— 调用方（apiSubmitFeedback）据此走「复制内容 + 邮件」的诚实降级。
 */
export async function feedbackInsert(input: FeedbackInput): Promise<boolean> {
  const db = await getCloudDatabase();
  if (!db) return false;
  const res = await db.from('feedback').insert({
    type: input.type,
    content: input.content,
    contact: input.contact || '',
    page: input.page || ''
  });
  return unwrap(res, 'feedback insert') !== null;
}

/** 「我的反馈」列表行（2026-11-15）。 */
export interface MyFeedbackRow {
  id: number;
  type: string;
  content: string;
  status: string;
  /** 后台写的答复；空串 = 还没回 */
  reply: string;
  created_at: string;
}

/**
 * 读当前用户自己提交过的反馈（含后台答复）。
 *
 * 不需要任何新后端能力：`feedback_select_own` 策略（owner_id = auth.uid()）早就存在，
 * 用户本来就能读自己那行。返回 null 表示读不到（未登录/网络），调用方必须区分
 * 「读失败」与「真的没有」—— 把失败渲染成空态会让用户以为自己的反馈丢了。
 */
export async function feedbackListMine(limit = 20): Promise<MyFeedbackRow[] | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  const res = await db
    .from('feedback')
    .select('id, type, content, status, reply, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  const rows = unwrap(res, 'feedbackListMine');
  if (!rows) return null;
  return Array.isArray(rows) ? (rows as unknown as MyFeedbackRow[]) : [];
}

/**
 * 读当前用户自己的「清除云端数据」回执单（2026-12-09）。
 *
 * 为什么放在「我的 - 反馈」里：用户在后台看到的两种工单（反馈 / 删除工单）都应该
 * 能在应用内查到进度；只显示反馈会让人以为注销申请没提交。
 * 读取靠 v7 的 `support_tickets_select_own`（owner_id = auth.uid()），不需要新后端能力。
 * 返回 null = 读不到（未登录 / 网络 / 表未建），调用方必须与「真的没有」分开渲染。
 */
export interface MySupportTicketRow {
  id: string;
  ticket_no: string;
  request_type: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export async function supportTicketListMine(limit = 10): Promise<MySupportTicketRow[] | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  const res = await db
    .from('support_tickets')
    .select('id, ticket_no, request_type, status, created_at, updated_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  const rows = unwrap(res, 'supportTicketListMine');
  if (!rows) return null;
  return Array.isArray(rows) ? (rows as unknown as MySupportTicketRow[]) : [];
}

/**
 * 读当前用户自己的工单回复（2026-12-09）。
 *
 * RLS 判据是 `ticket_owner = auth.uid() AND ticket_owner <> 'anon'`
 * （见 .tools/sql/v22-support-tickets-console.sql），所以这里不需要再传 owner。
 * feedback 与 support 两种来源共表，按 source + ticket_id 归并到列表行上。
 * 返回 null 表示读不到（v22 未执行 / 网络），界面必须退回「只看 feedback.reply」。
 */
export interface MyTicketReplyRow {
  source: 'feedback' | 'support';
  ticket_id: string;
  body: string;
  author_role: string;
  created_at: string;
}

export async function ticketRepliesMine(limit = 30): Promise<MyTicketReplyRow[] | null> {
  const db = await getCloudDatabase();
  if (!db) return null;
  const res = await db
    .from('ticket_replies')
    .select('source, ticket_id, body, author_role, created_at')
    .order('created_at', { ascending: false })
    .limit(limit);
  const rows = unwrap(res, 'ticketRepliesMine');
  if (!rows) return null;
  return Array.isArray(rows) ? (rows as unknown as MyTicketReplyRow[]) : [];
}

/** 注销工单（H5）。owner_id 由 DEFAULT auth.uid() 填充，RLS 只允许插入自己的行。 */
export interface SupportTicketInput {
  ticketNo: string;
  userRef: string;
  localDeletedAt?: string;
  recordKinds: Array<'llm_events' | 'feedback' | 'client_errors'>;
  note?: string;
  contact?: string;
}

/** duplicate = 同号工单已落库（网络重试场景），对用户应视为提交成功。 */
export type SupportTicketResult = 'ok' | 'duplicate' | 'failed' | 'no-db';

/**
 * 注销闭包工单（2026-12-09）。
 *
 * 只写 ticket_no / request_type；owner_id 与 created_at 走表默认值。
 * **不写 note / contact / user_ref / record_kinds**——注销回执不是客服对话，
 * 不应携带任何正文或 PII。ticket_no 是用户注销后唯一的回执。
 */
export async function closureTicketInsert(input: { ticketNo: string }): Promise<SupportTicketResult> {
  const db = await getCloudDatabase();
  if (!db) return 'no-db';
  const res = await db.from('support_tickets').insert({
    ticket_no: input.ticketNo,
    request_type: 'delete_cloud_records'
  });
  const duplicate = pgCode(res.error?.code) === '23505';
  if (res.error && !duplicate) {
    unwrap(res, 'support_tickets insert');
    return 'failed';
  }
  // insert 不要求返回 representation；data=null 不代表失败。
  // 旧写法 `unwrap(...) !== null` 会把「行已写入但 data 为空」误报成 failed，
  // 注销完成页因此显示「工单未提交成功」，用户可能重复提单。
  //
  // 但「写成功」也不等于「这张单是我的、且真的在库里」（2026-12-09 复审）：
  // ticket_no 是全局唯一，23505 可能来自别人的同号行；而完成页一旦显示单号，
  // 就等于向用户承诺「客服侧有这张单」。所以回读一次（RLS 只放行自己的行）：
  // 读不到 = 不可承诺，如实返回 failed，绝不把别人的号展示成回执。
  const chk = await db.from('support_tickets').select('ticket_no').eq('ticket_no', input.ticketNo).limit(1);
  const rows = unwrap(chk, 'support_tickets verify');
  if (!Array.isArray(rows) || rows.length !== 1) {
    console.error('[cloudDb] closure ticket verify failed: 回执行不可读，拒绝宣称已提交', input.ticketNo);
    return 'failed';
  }
  return duplicate ? 'duplicate' : 'ok';
}

export async function supportTicketInsert(input: SupportTicketInput): Promise<SupportTicketResult> {
  const db = await getCloudDatabase();
  if (!db) return 'no-db';
  const res = await db.from('support_tickets').insert({
    ticket_no: input.ticketNo,
    request_type: 'delete_cloud_records',
    user_ref: input.userRef,
    local_deleted_at: input.localDeletedAt || null,
    record_kinds: input.recordKinds,
    note: input.note || '',
    contact: input.contact || ''
  });
  if (pgCode(res.error?.code) === '23505') return 'duplicate';
  return unwrap(res, 'support_tickets insert') !== null ? 'ok' : 'failed';
}

/** 客户端崩溃上报的一条内容（字段与 `log_client_error` 入参一一对应） */
export interface ClientErrorInput {
  message: string;
  stack?: string;
  page?: string;
  channel?: string;
  ua?: string;
}

/**
 * 写一条客户端崩溃日志（H5 通道）。
 *
 * 走 `log_client_error` 这个 `SECURITY DEFINER` 函数，**不是**直接 insert 表 ——
 * 原因（2026-10-23 实测，别改回去）：
 *   · 未登录访客的 `auth.uid()` 返回字面量 `'anon'`，所有匿名访客**共用同一个 owner**。
 *     若给表上 `owner_id = auth.uid()` 的 SELECT 策略，任何匿名访客都能读到**全部匿名用户的
 *     崩溃日志**（实测确实读到了），这是真实的隐私泄露。
 *   · 所以 `client_errors` 对 authenticated/anon **已 REVOKE 全部表权限**、RLS 下无任何策略，
 *     客户端只能通过这个只写不读、返回 void 的函数落库，读只能由管理端做。
 *   · 因此这里**不能**改成 `db.from('client_errors').insert(...)`，那样会 42501。
 *
 * 失败返回 false（不抛）—— 崩溃上报失败绝不能反过来影响主流程。
 */
export async function clientErrorInsert(input: ClientErrorInput): Promise<boolean> {
  const db = await getCloudDatabase();
  if (!db) return false;
  const res = await db.rpc<void>('log_client_error', {
    p_message: input.message,
    p_stack: input.stack ?? '',
    p_page: input.page ?? '',
    p_channel: input.channel ?? 'h5',
    p_ua: input.ua ?? ''
  });
  // 函数返回 void → data 恒为 null，所以**不能**用 unwrap（它会把它当成失败）。只认 error。
  if (res.error) {
    // 用 console.error：生产构建会剔除 console.warn（见 src/app.tsx 既有约定）
    console.error('[cloudDb] log_client_error failed:', res.error.code || '', res.error.message || '');
    return false;
  }
  return true;
}
