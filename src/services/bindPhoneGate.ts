/**
 * 登录后「要不要提示切换到手机号账号」的纯决策 + 本机标记键名。
 *
 * ★ 2026-12-08 改名（P1-2 / P2-2）：原函数与键都叫 `bind`，但代码自己承认
 *   「SDK 没有绑定接口，这一步实际是用手机号登录」—— 名字在骗人。现在统一改成
 *   **切换账号（switch）**：提示语、入口、键名、注释都说同一件事。
 *
 * 判据可信度从高到低：
 *   1) 会话 user 带 phone（当前 H5 会话 user 不含 phone；保留给未来 SDK 下发）；
 *   2) 本机**该 uid** 曾成功切换 / 曾主动跳过 → 不再提示。
 * 都不满足 → 提示「切换到手机号账号（可选）」，验证通过才切换。
 *
 * ⚠️ 标记必须按 uid 作用域（`sxm-phone-switch-done:<uid>`）：
 *    改前是设备级键，同一浏览器上任何账号只要曾绑定/跳过，下一个账号就被放行 ——
 *    共享设备上等于「A 的标记替 B 免检」。旧设备级键**不迁移**（无法判断属于谁），
 *    直接忽略 ⇒ 老用户会在新版本里多看到一次提示，这是安全上正确的取舍。
 */

export type PostLoginDecision = 'enter-app' | 'show-switch';

export interface PostLoginInput {
  /** 会话 user 携带的手机号（H5 会话通常没有，恒 undefined）。 */
  phone?: string | null;
  /** 本次登录用的标识本身就是手机号（验证码/密码通道）—— 不需要再提示切换。 */
  identifierIsPhone?: boolean;
  /** 本机**当前 uid** 曾成功切换过手机号账号。 */
  switched?: boolean;
  /** 本机**当前 uid** 曾主动跳过切换（带 TTL）。 */
  dismissed?: boolean;
}

export function decidePostLogin(input: PostLoginInput): PostLoginDecision {
  if (input.phone) return 'enter-app';
  if (input.identifierIsPhone) return 'enter-app';
  if (input.switched || input.dismissed) return 'enter-app';
  return 'show-switch';
}

/** 旧版设备级键（只用于**退出时清理残留**，不再作为放行依据） */
export const LEGACY_SWITCH_DONE_KEY = 'sxm-phone-bind-done';
export const LEGACY_SWITCH_DISMISS_KEY = 'sxm-phone-bind-dismissed';

/** 当前 uid 曾成功切换到手机号账号 */
export function switchDoneKey(uid: string): string {
  return `sxm-phone-switch-done:${String(uid || '').trim()}`;
}

/** 当前 uid 曾主动跳过切换（值 = 时间戳，带 TTL） */
export function switchDismissKey(uid: string): string {
  return `sxm-phone-switch-dismiss:${String(uid || '').trim()}`;
}

/** 跳过后多久重新提示。跳过是「稍后」不是永久豁免。 */
export const SWITCH_DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
