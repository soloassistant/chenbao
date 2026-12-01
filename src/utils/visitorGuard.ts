/**
 * 访客态守卫（2026-11-30）
 * ---------------------------------------------------------------------------
 * 背景：H5 端的「云函数通道」整体不存在 —— `services/dataSource.ts` 的
 * `RPC_ALLOWLIST` **当前为空**（应用数据库里没有任何面向客户端的 PG 函数），
 * 于是 `invoke()` 在 H5 上必然抛错，所有调用都落到 `src/data/*` 的本地实现。
 * 这意味着 **H5 的 mock 兜底与登录态无关**：登录用户在 H5 上同样走 mock。
 *
 * 那为什么还要区分访客？因为 `src/data/` 里有两类东西：
 *   ① **读本机真实数据**的（ledger / library / shopping / questionBank…）
 *      —— 这是用户自己设备上的数据，访客拿到自己的数据没问题；
 *   ② **编造内容**的（`getHotspot.ts` 的 5 条写死假新闻 + 假配图、
 *      `chat.ts` 的规则兜底）—— 以真实资讯的形态出现，用户无法分辨真假，
 *      那是**内容层面的谎**，不该发给任何人（尤其是不该发给连门禁都没过的访客）。
 *
 * 所以本模块只回答三个纯问题（不碰网络、不碰 Taro ⇒ 可被门禁直接编译运行）：
 *   Q1 是不是「明确未登录的访客」（而不是「后端不可达 / 离线」）；
 *   Q2 某个 action 允不允许走本地 mock 兜底；
 *   Q3 某个错误是不是「被策略拒绝」（预期内的降级，而不是故障）。
 */

/** 访客判定所需的两个事实 */
export interface VisitorProbe {
  /** 云 SDK 是否就绪。false = 后端不可达（离线 / SDK 没起来）——
   *  这**不能**判定为访客：离线用户仍应看到演示数据 + 诚实的降级提示。 */
  ready: boolean
  /** 是否已有会话。false = 明确未登录。 */
  hasSession: boolean
}

/**
 * Q1：是否处于「访客态」。
 *
 * 只有**后端可达（ready）且确实没有会话**才算访客 —— 后端不可达时返回 false，
 * 保留「离线可用 + 诚实降级提示」的既有行为，不把网络故障误判成「你没登录」。
 */
export function isVisitorState(probe: VisitorProbe): boolean {
  return probe.ready === true && probe.hasSession === false
}

/**
 * Q2：某个 action 允不允许走本地 mock 兜底。
 *
 * 白名单只放「读本机真实数据」的那几个（由调用方传入 `REAL_LOCAL_ACTIONS`）。
 * 其余名字**直接抛错**而不是动态 import `src/data/<name>.ts` —— 那些模块里有
 * 假订单、假 openid、假档案、假注销成功（`createOrder` / `updateSettings` /
 * `login` / `deleteAccount`），一旦有人删掉 `api.ts` 里的 `!isWeapp` 分流就会引爆。
 */
export function mockFallbackAllowed(
  name: string,
  realLocalActions: ReadonlySet<string> | readonly string[]
): boolean {
  // 两种容器都支持（仓内 REAL_LOCAL_ACTIONS 是 Set，测试里用数组）
  if (typeof (realLocalActions as readonly string[]).indexOf === 'function') {
    return (realLocalActions as readonly string[]).indexOf(name) >= 0
  }
  return (realLocalActions as ReadonlySet<string>).has(name)
}

/** mock 兜底被拒时的错误码（UI 可据此区分「无权限」与「无数据」） */
export const MOCK_FALLBACK_DENIED = 'mock-not-allowed'

/** 访客态请求被拒时的错误码 */
export const VISITOR_DATA_DENIED = 'visitor-data-denied'

/**
 * 带**机器可读错误码**的错误。
 *
 * 为什么要 code 而不是让调用方去 match message：
 *   message 是给人看的（可能随时改文案），code 是给代码看的（契约）。
 *   调用方要据错误种类选择「留痕等级」——预期内的拒绝不该按故障上报，
 *   真故障必须留痕（生产构建只保留 console.error，warn 会被剔除 ⇒ 线上零痕迹）。
 *   一旦靠 match message，文案一改就静默失配 ⇒ 该上报的不上报了。
 */
export interface CodedError extends Error {
  code?: string
}

function withCode(message: string, code: string): CodedError {
  const err = new Error(message) as CodedError
  err.code = code
  return err
}

/** 构造 mock 兜底被拒的错误（消息里带 action 名，便于排障） */
export function mockFallbackDeniedError(name: string): CodedError {
  return withCode(`${MOCK_FALLBACK_DENIED}: ${name}`, MOCK_FALLBACK_DENIED)
}

/** 构造访客态数据被拒的错误 */
export function visitorDataDeniedError(name: string): CodedError {
  return withCode(`${VISITOR_DATA_DENIED}: ${name}`, VISITOR_DATA_DENIED)
}

/**
 * 这个错误是不是「被守卫按策略拒绝」——**预期内**的降级，不是故障。
 *
 * 两种拒绝都是设计上的边界，不是坏了：
 *   · mock-not-allowed  —— 该 action 不允许走本地 mock 兜底（防假成功）；
 *   · visitor-data-denied —— 访客态不得拿编造内容。
 * 调用方据此选择日志等级：预期内拒绝走 warn（生产被剔除、不污染线上错误统计），
 * 真故障走 error（留痕）。**不要**在这里吞掉错误 —— 降级与否由调用方决定。
 */
export function isPolicyDenial(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code
  return code === MOCK_FALLBACK_DENIED || code === VISITOR_DATA_DENIED
}
