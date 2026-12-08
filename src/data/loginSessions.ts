/**
 * 「最近登录」客户端取数层 + **本地双语字典**。
 *
 * ## 这个模块是什么
 *
 * 「异地 / 新设备登录」的**告知**链路。此前全仓 grep「异地|新设备|上次登录|登录设备|会话记录」
 * 只命中三条注释，**没有任何功能** ⇒ 这是零处理的缺口：
 * 用户在别的设备上登过号，事后**无从查证**。
 *
 * 本模块只做两件事：
 *   ① 通过**已有的**云函数调用通道（`src/services/cloud.ts` 的 `callFunction`，
 *      与 `src/services/api.ts` 同一套）取回**自己的**最近登录记录；
 *   ② 提供本模块自带的**本地双语字典**（见下）。
 *
 * ## 为什么文案不放在 `src/store/language.ts`
 *
 * 项目惯例是集中式 i18n（`t('mine.xxx')`）。这里例外，原因是**并行写入冲突**：
 * `src/store/language.ts` / `language.en.ts` 正由另一条会话持有未提交改动，
 * 此刻往里插键，提交时只能连带把对方未完成的键一起入库
 * （仓库里已因此返工过一次，`src/pages/mine/feedbackText.ts` 的文件头记着这件事）。
 *
 * 代价与约束：
 *   · 这是**临时位置**，`language.ts` 释放后应迁移为 `mine.loginSession*` 键并删除本文件；
 *   · 迁移前后行为一致：都按 `lang`（'zh' | 'en'）取串，不引入第三种语言。
 *
 * ## 只读、只认自己（仓库既有约定）
 *
 *   · 客户端**不传**身份标识 —— 归属一律由服务端从 `getWXContext().OPENID` 算。
 *     客户端就算在请求里塞了别人的标识，服务端也**不读**（见 cloudfunctions/login/index.js）。
 *   · 读取走 `login` 云函数的 `action:'sessions'`；清除走 `action:'clearSessions'`，
 *     两者都只作用于**调用者自己**的记录。
 *
 * ## 诚实性（硬约束）
 *
 * 拿不到记录时**如实降级**：返回空列表 + `degraded: true`。
 * ⛔ 绝不能把「取不到」显示成「只有这一台设备登录过」——
 *   那是一条**反向谎言**：用户据此以为账号没被别人碰过。
 *   同理，服务端返回的身份标识永远是**脱敏**形式（maskId），原文不出服务端。
 */

import { callFunction } from '@/services/cloud';
import { isPolicyDenial } from '@/utils/visitorGuard';

/** 云函数名（与 `src/services/api.ts` 里 `callFunction` 的用法同一套通道） */
const LOGIN_FUNCTION = 'login';

/** 服务端返回的单条会话记录 */
export interface LoginSessionRow {
  /** 服务端生成的随机会话 id */
  sessionId: string;
  /** 服务端时间（ISO 串） */
  at: string;
  /** 'weapp' | 'h5' | 'unknown' */
  platform: string;
  /** 端描述 token（白名单：weapp / h5 / …） */
  deviceHint: string;
  /** **脱敏**后的身份标识（服务端已 mask，客户端拿到的永远是脱敏形式） */
  openid: string;
}

export interface LoginSessionsResult {
  sessions: LoginSessionRow[];
  /**
   * true = **取不到**（降级）。
   * ⛔ 不得当成「只有这一台设备登录过」—— 那是反向谎言。
   */
  degraded: boolean;
  /** 降级原因（仅供排查，不直接展示给用户） */
  reason?: string;
}

export interface ClearLoginSessionsResult {
  cleared: number;
  degraded: boolean;
  reason?: string;
}

/* ------------------------------------------------------------------ *
 * 降级原因（契约）
 * ------------------------------------------------------------------ */

/**
 * 「这条通道本端结构性不可用」——**设计内的边界**，不是故障。
 *
 * H5 上 `login_sessions` 集合在**微信云开发**里，而 H5 走 WorkBuddy 云库，
 * 是两套运行时（COORDINATION §33.4.4 已登记为运维待办）⇒ H5 上取不到是**恒定**的。
 * 它不是「这次没取到」，而是「这台端取不到」。
 *
 * ⚠️ 这个区分必须贯穿到**页面层**：调用方据此决定要不要按故障留痕。
 * 改前 `detectReason` 用 `channel-unavailable` 表达同一件事，但那条路径在
 * `login` 的 mock 兜底被封之后已经**走不到**了（拿不到 mock 档案 ⇒ 只会抛错），
 * 且它是**靠 payload 形状**猜出来的（靠不靠 `nickname`/`openid` 字段判别）
 * —— 形状猜法在响应结构一变就失配。⇒ 改由**抛出的错误自带 code** 来判定。
 */
export const REASON_CHANNEL_UNAVAILABLE = 'channel-unavailable';

/**
 * 本次调用真失败了（网络/服务端/代码异常）—— 需要人工介入。
 */
export const REASON_CALL_FAILED = 'call-failed';

/**
 * 这个降级是不是「通道结构性不可用」（预期内，不是故障）。
 *
 * 页面层用它决定日志等级：**预期内 ⇒ warn**（生产构建会剔除 warn，
 * 不污染线上错误统计）；**真故障 ⇒ error**（生产构建只保留 error，必须留痕）。
 */
export function isChannelUnavailable(reason?: string): boolean {
  return reason === REASON_CHANNEL_UNAVAILABLE;
}

/**
 * 降级时**该不该给「重试」入口**。
 *
 * ★ 为什么要有这个判定（2026-12-01）：H5 上「最近登录」这条通道**恒不可用**
 *   （login_sessions 集合在微信云开发里，H5 走 WorkBuddy 云库，两套运行时）。
 *   改前行为：只要降级就一律给「重试 ›」，于是 H5 用户点它**必然再失败** ——
 *   仓库自己批评过这个模式（src/services/cloudOrders.ts：「页面还给了一个
 *   **点多少次都不会成功的「重试」按钮**」），但本模块一直没被一并修掉。
 *   改后行为：
 *     · 本端结构性不可用 ⇒ **不给重试**，如实说「本端不支持」并说明为什么；
 *     · 真故障（网络/服务端）⇒ 仍然给重试（那才是重试有意义的情况）。
 *
 * 页面层只做接线，判定收敛在这里 ⇒ 门禁能直接测这个函数，不依赖渲染。
 */
export function shouldOfferRetry(reason?: string): boolean {
  return !isChannelUnavailable(reason);
}

/* ------------------------------------------------------------------ *
 * 本地双语字典
 * ------------------------------------------------------------------ */

export interface LoginSessionCopy {
  /** 区块标题 */
  title: string;
  /** 区块说明（把「不做地理判定、不记录 IP」写给用户看） */
  hint: string;
  /** 第一条（本次会话）的标记 */
  current: string;
  /** 取到了但一条都没有 */
  empty: string;
  /** 正在取 */
  loading: string;
  /** 取不到 —— 如实说明，并给重试入口 */
  degraded: string;
  /**
   * **本端结构性不可用**（H5：这条通道恒不可用）—— 与「暂时取不到」不是一回事。
   * 用于摘要行：如实说「本端不支持」，而不是说「暂时取不到」（那会让人一直等）。
   */
  unavailable: string;
  /** 本端不可用时的展开说明（说清为什么），替代那个点不动的「重试」 */
  unavailableHint: string;
  /** 重试 */
  retry: string;
  /** 清除按钮 */
  clear: string;
  /** 清除二次确认（弹窗正文，可以长） */
  clearConfirm: string;
  /** 清除二次确认（弹窗标题）—— 短，Taro h5 的 showModal 对按钮文案有硬上限 */
  clearConfirmTitle: string;
  /** 正在清除 */
  clearing: string;
  /** 清除成功 */
  cleared: string;
  /** 清除失败 */
  clearFailed: string;
  /** 身份标识前缀 */
  account: string;
}

export const LOGIN_SESSION_TEXT: Record<'zh' | 'en', LoginSessionCopy> = {
  zh: {
    title: '最近登录',
    // 诚实性说明：这里只记录「哪种端在什么时候登录过」，**不记录 IP、不做地理位置判定**。
    // 「异地」在本产品里的口径只有一个：**是不是新的一台设备 / 新的一次会话**。
    hint: '这里只记录「哪种端在什么时候登录过」，用来发现是否换了新设备。不记录 IP，也不做地理位置判定。',
    current: '当前会话',
    empty: '还没有登录记录',
    loading: '正在取登录记录…',
    degraded: '暂时取不到登录记录',
    unavailable: '当前端暂不支持查看登录记录',
    unavailableHint: '登录记录保存在微信云开发里，当前端没有读取它的通道。',
    retry: '重试',
    clear: '清除这些记录',
    clearConfirm: '确定清除这些登录记录吗？清除后无法恢复。',
    clearConfirmTitle: '清除记录',
    clearing: '正在清除…',
    cleared: '已清除登录记录',
    clearFailed: '清除失败，请重试',
    account: '账号'
  },
  en: {
    title: 'Recent sign-ins',
    hint: 'Only records which app signed in and when, so you can spot a new device. No IP address, no location tracking.',
    current: 'Current session',
    empty: 'No sign-in records yet',
    loading: 'Loading sign-in records…',
    degraded: 'Sign-in records are temporarily unavailable',
    unavailable: 'Sign-in records are not available on this platform',
    unavailableHint: 'Sign-in records live in the WeChat cloud; this platform has no channel to read them.',
    retry: 'Retry',
    clear: 'Clear these records',
    clearConfirm: 'Clear these sign-in records? This cannot be undone.',
    clearConfirmTitle: 'Clear records',
    clearing: 'Clearing…',
    cleared: 'Sign-in records cleared',
    clearFailed: 'Could not clear the records, please retry',
    account: 'Account'
  }
};

/**
 * 端 token → 本地化设备描述。
 *
 * 为什么映射放在客户端：服务端存的是 token（'weapp' / 'h5'），
 * 成品文案有语言 —— 登录时写死成中文，用户后来切英文，界面上就会混排中文。
 * 各自只存/只说一种语言。
 */
export const LOGIN_SESSION_DEVICE_LABEL: Record<'zh' | 'en', Record<string, string>> = {
  zh: {
    weapp: '微信小程序',
    h5: '网页',
    web: '网页',
    miniapp: '微信小程序',
    'weapp-devtools': '微信小程序（开发版）',
    unknown: '未知设备'
  },
  en: {
    weapp: 'WeChat Mini Program',
    h5: 'Web',
    web: 'Web',
    miniapp: 'WeChat Mini Program',
    'weapp-devtools': 'WeChat Mini Program (devtools)',
    unknown: 'Unknown device'
  }
};

/** 取一条会话记录的本地化设备描述（platform 优先，其次 deviceHint，最后 unknown） */
export function loginSessionDeviceLabel(row: LoginSessionRow, lang: 'zh' | 'en'): string {
  const table = LOGIN_SESSION_DEVICE_LABEL[lang] || LOGIN_SESSION_DEVICE_LABEL.zh;
  const byPlatform = table[String(row.platform || '')];
  if (byPlatform) return byPlatform;
  const byHint = table[String(row.deviceHint || '')];
  if (byHint) return byHint;
  return table.unknown;
}

/**
 * 时间格式化：**设备本地时区**，`YYYY-MM-DD HH:mm`。
 *
 * 为什么不用 toLocaleString：各端/各机区的输出形状不一致（有的插斜杠、有的带 AM/PM），
 * 同一份数据在不同设备上长得不一样会让人怀疑数据错乱。
 * 固定格式 + 本地时区，两种语言一致，读数无歧义。
 */
export function formatLoginSessionTime(at: string): string {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '—';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ------------------------------------------------------------------ *
 * 取数 / 清除
 * ------------------------------------------------------------------ */

function emptyResult(reason: string): LoginSessionsResult {
  return { sessions: [], degraded: true, reason };
}

/** 把服务端返回体归一成一行；形状不对就当没有 */
function normalizeRow(raw: unknown): LoginSessionRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const sessionId = typeof r.sessionId === 'string' ? r.sessionId : '';
  const at = typeof r.at === 'string' ? r.at : '';
  // 至少要有会话 id 和时间，否则这条记录没法在界面上区分 ⇒ 丢掉
  if (!sessionId || !at) return null;
  return {
    sessionId,
    at,
    platform: typeof r.platform === 'string' ? r.platform : 'unknown',
    deviceHint: typeof r.deviceHint === 'string' ? r.deviceHint : 'unknown',
    openid: typeof r.openid === 'string' ? r.openid : ''
  };
}

/**
 * 区分「响应形状不对」与「通道不可用」。
 *
 * ⚠️ 2026-11-30：这条路径**已成死代码** —— `login` 的 mock 兜底被封之后
 * （通用兜底只允许读本机真实数据的 action），H5 上 `callFunction('login')`
 * 只可能抛错，**永远拿不到** mock 档案 ⇒ 这个「靠 payload 形状猜」的分法走不到。
 * 而且它本来也脆：响应结构一变（字段改名/换类型）就静默失配。
 * ⇒ 通道不可用改由**抛出的错误自带 code** 判定（见 `isPolicyDenial`），
 *   这里保留它只为兜住「服务端真返回了怪形状」——那仍属**数据异常**（真故障）。
 */
function detectReason(res: unknown): string {
  if (res && typeof res === 'object') {
    const r = res as Record<string, unknown>;
    if (!Array.isArray(r.sessions)) {
      if (typeof r.nickname === 'string' || typeof r.openid === 'string') return REASON_CHANNEL_UNAVAILABLE;
    }
  }
  return 'bad-payload';
}

/**
 * 取自己的最近登录记录。
 *
 * ⚠️ 请求体**只有** `action` —— **不传身份标识**（客户端也不该知道/传得了它）。
 * ⚠️ 失败一律降级成 `{ sessions: [], degraded: true }`，绝不返回「空列表但不标记」。
 *
 * **失败分两类，留痕等级不同**（2026-11-30）：
 *   · **策略拒绝**（`mock-not-allowed` / `visitor-data-denied`）—— 设计内的边界：
 *     H5 没有微信云上下文 ⇒ 这条通道结构性不可用（`login_sessions` 集合在微信云开发里，
 *     H5 走 WorkBuddy 云库，两套运行时，见 COORDINATION §33.4）。
 *     这**不是故障**：用户看得到「暂时取不到登录记录」+ 重试，界面已经如实降级。
 *     ⇒ 只用 `console.warn` 记一笔（生产构建会剔除 warn，不污染线上错误统计）。
 *   · **真故障**（网络/服务端/代码异常）—— 需要人工介入 ⇒ `console.error` 留痕
 *     （生产构建只保留 console.error，见 AGENTS.md「不静默失败」）。
 *
 * ⚠️ 为什么要分清：`verify-routes.mjs` 的 R2 判据是「页面上不能有 console.error」
 * （它把 console.error 当成「这个页面白屏/报错的信号」）。若把**预期内**的降级
 * 也按 error 上报，H5 的「我的」页每次打开都会红 —— 这正是 2026-11-30 那次
 * CI 红（contrast-render 3/87，mine 页 × 3 视口）的成因。
 * ⇒ 判据落在**错误的种类**上，不是把「页面不许有 console.error」这条规矩放松。
 */
export async function fetchLoginSessions(): Promise<LoginSessionsResult> {
  try {
    const res = await callFunction<unknown>(LOGIN_FUNCTION, { action: 'sessions' });
    if (!res || typeof res !== 'object') return emptyResult('bad-payload');
    const r = res as Record<string, unknown>;
    if (r.degraded === true) return emptyResult(String(r.reason || 'server-degraded'));
    if (!Array.isArray(r.sessions)) return emptyResult(detectReason(res));
    const rows = r.sessions.map(normalizeRow).filter((x): x is LoginSessionRow => x !== null);
    return { sessions: rows, degraded: false };
  } catch (err) {
    if (isPolicyDenial(err)) {
      console.warn('[loginSessions] channel unavailable (policy denied):', err);
      return emptyResult(REASON_CHANNEL_UNAVAILABLE);
    }
    console.error('[loginSessions] fetch failed:', err);
    return emptyResult(REASON_CALL_FAILED);
  }
}

/**
 * 清除自己的登录记录（「我的 → 最近登录 → 清除这些记录」）。
 *
 * ⚠️ 失败一律 degraded，**不谎报**「已清除」。
 * 失败分类与留痕等级同 `fetchLoginSessions`（策略拒绝 = warn，真故障 = error）。
 */
export async function clearLoginSessions(): Promise<ClearLoginSessionsResult> {
  try {
    const res = await callFunction<unknown>(LOGIN_FUNCTION, { action: 'clearSessions' });
    if (!res || typeof res !== 'object') return { cleared: 0, degraded: true, reason: 'bad-payload' };
    const r = res as Record<string, unknown>;
    if (r.degraded === true) return { cleared: 0, degraded: true, reason: String(r.reason || 'server-degraded') };
    const cleared = Number(r.cleared);
    return {
      cleared: Number.isFinite(cleared) && cleared > 0 ? Math.floor(cleared) : 0,
      degraded: false
    };
  } catch (err) {
    if (isPolicyDenial(err)) {
      console.warn('[loginSessions] clear channel unavailable (policy denied):', err);
      return { cleared: 0, degraded: true, reason: REASON_CHANNEL_UNAVAILABLE };
    }
    console.error('[loginSessions] clear failed:', err);
    return { cleared: 0, degraded: true, reason: REASON_CALL_FAILED };
  }
}
