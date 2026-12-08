/**
 * 会话安全总线（2026-12-08，P2-1 / P2-3 / P2-11）：
 *
 * 职责只有三件，全部围绕「**本机到底还该不该保持登录**」：
 *   1. 兜底清掉 SDK 的本地会话键 —— SDK 不可用 / 抛错时也必须能清干净（P2-11）。
 *   2. 「下次自动登录」取消勾选后的**会话生命周期**（P2-1）：
 *      SDK 只把会话写 localStorage，本应用无法让它改存 sessionStorage；
 *      于是登录时多写一份「本次会话是临时的」记录（localStorage），并在**本标签页**
 *      写 sessionStorage 标记。浏览器重开 ⇒ 标签页级标记消失 ⇒ 启动时据此清会话回登录页。
 *   3. 跨标签页的登录/登出广播（P2-3）：`BroadcastChannel` 为主、`storage` 事件为兜底。
 *
 * ⚠️ 不 import Taro：这里只在 H5 生效，直接用 window/storage 才能被 Node 门禁单独求值。
 * ⚠️ 不读令牌内容：只判「有没有」「何时过期」，避免把凭据带进日志或 React 状态。
 */
import { SESSION_STORAGE_KEY } from './cloudKeys';

/** 临时会话记录（localStorage）：`{ uid, at }`。存在 = 这次登录选了「不记住」。 */
const EPHEMERAL_RECORD_KEY = 'sxm-ephemeral-session';
/** 本标签页存活标记（sessionStorage）：关掉标签页即消失，这是「重开浏览器」的判据。 */
const EPHEMERAL_TAB_KEY = 'sxm-ephemeral-tab';
/** 跨标签页广播的兜底标记（localStorage，storage 事件不带 payload 时也能拿到种类） */
const AUTH_BUS_KEY = 'sxm-auth-bus';
const AUTH_CHANNEL = 'sxm-auth';

export type AuthBusKind = 'signin' | 'signout';

function ls(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function ss(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** 本地是否还存着 SDK 的会话 JSON（不解析令牌，只判存在） */
export function hasPersistedSession(): boolean {
  try {
    return !!ls()?.getItem(SESSION_STORAGE_KEY);
  } catch {
    return false;
  }
}

/**
 * 兜底清理 SDK 的本地会话键。
 * 返回 true = 确实删掉了东西（用于日志/门禁判断，不进用户文案）。
 * 与 SDK 的 signOut 并存：SDK 可用时它会自己清；这里再删一次是幂等的。
 */
export function clearPersistedSession(): boolean {
  try {
    const store = ls();
    if (!store) return false;
    const had = store.getItem(SESSION_STORAGE_KEY) !== null;
    store.removeItem(SESSION_STORAGE_KEY);
    return had;
  } catch {
    return false;
  }
}

/** 本地会话的过期时间戳（ms）；没有 / 非法 / 非本 SDK 形状 → null */
export function readStoredExpiresAt(): number | null {
  try {
    const raw = ls()?.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { expiresAt?: unknown };
    return typeof parsed?.expiresAt === 'number' && Number.isFinite(parsed.expiresAt) ? parsed.expiresAt : null;
  } catch {
    return null;
  }
}

/* ---------------- 「不记住」的会话生命周期（P2-1） ---------------- */

/** 登录成功且用户取消勾选「下次自动登录」时调用。 */
export function markEphemeralSession(uid: string): void {
  try {
    ls()?.setItem(EPHEMERAL_RECORD_KEY, JSON.stringify({ uid: String(uid || ''), at: Date.now() }));
  } catch {
    /* 存储不可用：本次仍然按「不记住」处理不了 —— 见 isEphemeralRestart 的保守判定 */
  }
  try {
    ss()?.setItem(EPHEMERAL_TAB_KEY, '1');
  } catch {
    /* 同上 */
  }
}

/** 登录成功且用户**保留**勾选时调用：把上一次「不记住」的残留记录清掉。 */
export function markPersistentSession(): void {
  try {
    ls()?.removeItem(EPHEMERAL_RECORD_KEY);
  } catch {
    /* ignore */
  }
  try {
    ss()?.removeItem(EPHEMERAL_TAB_KEY);
  } catch {
    /* ignore */
  }
}

/** 退出/注销时清掉临时会话记录本身（会话键由 clearPersistedSession 清） */
export function clearEphemeralMark(): void {
  markPersistentSession();
}

/** 当前是否处于「不记住」模式（仅用于说明文案/报告，不做安全判定） */
export function isEphemeralSession(): boolean {
  try {
    return !!ls()?.getItem(EPHEMERAL_RECORD_KEY);
  } catch {
    return false;
  }
}

/**
 * 是不是「上次选了不记住，但浏览器已经重开」。
 *
 * 判据：localStorage 有临时会话记录，而**本标签页**的 sessionStorage 标记不存在。
 * sessionStorage 的生命周期恰好等于标签页 ⇒ 重开/新标签页 = 标记消失。
 *
 * 保守性：sessionStorage 不可用（隐私模式等）时 `ss()` 为 null，读不到标记 ⇒ 判 true，
 * 即**清会话回登录页**。宁可让用户重登一次，也不能把「不记住」变成「记住了」。
 */
export function isEphemeralRestart(): boolean {
  let record = false;
  try {
    record = !!ls()?.getItem(EPHEMERAL_RECORD_KEY);
  } catch {
    record = false;
  }
  if (!record) return false;
  try {
    return !ss()?.getItem(EPHEMERAL_TAB_KEY);
  } catch {
    return true;
  }
}

/* ---------------- 跨标签页登录态广播（P2-3） ---------------- */

type BusMessage = { kind: AuthBusKind; at: number; nonce: string };

function newNonce(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

let channel: BroadcastChannel | null = null;
let channelBroken = false;

function getChannel(): BroadcastChannel | null {
  if (channelBroken) return null;
  if (channel) return channel;
  try {
    if (typeof BroadcastChannel !== 'function') {
      channelBroken = true;
      return null;
    }
    channel = new BroadcastChannel(AUTH_CHANNEL);
    return channel;
  } catch {
    channelBroken = true;
    return null;
  }
}

/**
 * 广播一次登录态变化。
 * 双通道是刻意的：BroadcastChannel 更即时且带 payload；storage 事件几乎全平台可用，
 * 但**只在其它标签页触发**（正好符合需要）。两者都不抛错。
 */
export function notifyAuthChange(kind: AuthBusKind): void {
  const msg: BusMessage = { kind, at: Date.now(), nonce: newNonce() };
  try {
    getChannel()?.postMessage(msg);
  } catch {
    /* 通道坏了还有 storage 兜底 */
  }
  try {
    ls()?.setItem(AUTH_BUS_KEY, JSON.stringify(msg));
  } catch {
    /* 存储不可用：本标签页自己已经知道，其它标签页只能靠 storage 里的会话键变化 */
  }
}

export interface AuthBusEvent {
  kind: AuthBusKind;
  /** 触发来源：broadcast = BroadcastChannel，storage = 兜底标记，session-key = 会话键变化 */
  via: 'broadcast' | 'storage' | 'session-key';
}

/**
 * 订阅跨标签页登录态变化。返回取消订阅函数。
 *
 * ⚠️ 同一标签页内**不会**收到自己的事件（BroadcastChannel 与 storage 事件都只发给别人），
 *    所以调用方不能指望「我登出了 → 我自己的回调会跑」，本标签页必须自己 setAuthed。
 */
export function subscribeAuthChange(cb: (ev: AuthBusEvent) => void): () => void {
  if (typeof window === 'undefined') return () => {};

  const ch = getChannel();
  const onMessage = (e: MessageEvent) => {
    const data = e.data as Partial<BusMessage> | null;
    if (!data || (data.kind !== 'signin' && data.kind !== 'signout')) return;
    cb({ kind: data.kind, via: 'broadcast' });
  };
  if (ch) ch.addEventListener('message', onMessage as EventListener);

  const onStorage = (e: StorageEvent) => {
    if (e.key === AUTH_BUS_KEY && e.newValue) {
      try {
        const data = JSON.parse(e.newValue) as Partial<BusMessage>;
        if (data.kind === 'signin' || data.kind === 'signout') {
          cb({ kind: data.kind, via: 'storage' });
          return;
        }
      } catch {
        /* 坏值忽略，继续看会话键 */
      }
    }
    // 兜底：SDK 自己在别的标签页清/写会话（例如刷新失败被 abandon）时也要跟上。
    // 只判存在性，不解析令牌。
    if (e.key === SESSION_STORAGE_KEY) {
      cb({ kind: e.newValue ? 'signin' : 'signout', via: 'session-key' });
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    if (ch) ch.removeEventListener('message', onMessage as EventListener);
    window.removeEventListener('storage', onStorage);
  };
}
