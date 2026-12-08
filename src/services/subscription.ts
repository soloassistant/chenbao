/**
 * 订阅生效链路（2026-10-28，「支付后的订阅」）。
 *
 * ## 设计：订单是权益的唯一事实源
 * 支付通道接通后，支付成功分支只做一件事：往 `orders` 表落一条 status='paid'
 * 的订单（服务端函数写入，见 cloudOrders 的 A-1 说明）。订阅状态**不单独存**，
 * 而是从已支付订单**回放**出来 —— 这样：
 *   - 换设备 / 重装 / 清缓存：登录后回放一遍，订阅自动回来（不需要「找回」入口）；
 *   - 退款：订单 refund_status 变了，回放时自然剔除（浏览器改不了订单，服务端说了算）；
 *   - 现在（无支付通道）：促销码兑换是第一个真实写入方 —— 兑换成功即落一条
 *     paid 订单，链路与未来支付完全同构，不是为演示另开的小灶。
 *
 * ## 到期日口径
 * 月 = 30 天（与促销码 planDays 的语义一致）。回放 = 把 paid 且未退款的订单按
 * paid_at 升序，从最早一笔的日期起逐笔顺延 months×30 天。纯函数，可单测。
 */

import { type CloudOrder } from './cloudOrders';
import { refreshEntitlement } from './entitlement';
import { getSession, getCloudDatabase } from './cloudAuth';

/** 是否计入订阅回放：已支付且未退款（退款中也不算 —— 宁可先停权益再恢复） */
function isPaidAndActive(order: CloudOrder): boolean {
  return order.status === 'paid' && order.refundStatus !== 'refunded' && order.refundStatus !== 'refunding';
}

function addDays(base: string, days: number): string {
  const d = new Date(base + 'T00:00:00');
  d.setDate(d.getDate() + Math.round(days));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 从订单列表回放到期日。纯函数。
 * @param today 今天 'YYYY-MM-DD'（注入便于测试）
 * @returns 最终到期日；没有任何有效 paid 订单返回 null
 *
 * 2026-12-03：试用订单（channel='trial'，planDays=7）按**天**顺延，其余订单仍按
 * months×30。混用两种口径是有意的：试用必须精确到 7 天，而买 1 个月仍是 30 天
 * （促销码的 plan_days=30 与 months=1 等价，历史订单口径不动）。
 */
export function computeExpiryFromOrders(orders: CloudOrder[], today: string): string | null {
  const paid = orders
    .filter(isPaidAndActive)
    .filter((o) => o.paidTime) // 没有 paid_at 的旧脏数据不参与（无从排序）
    .sort((a, b) => (a.paidTime! < b.paidTime! ? -1 : 1));
  if (paid.length === 0) return null;
  let expiry = paid[0].paidTime!.slice(0, 10);
  for (const o of paid) {
    // 每笔从「上一笔到期日」与「本笔支付日」中取较晚者起算 —— 中断后再买的用户不吃亏也不白送
    const start = expiry > o.paidTime!.slice(0, 10) ? expiry : o.paidTime!.slice(0, 10);
    const days = o.planDays && o.planDays > 0 ? o.planDays : Math.round(o.months) * 30;
    expiry = addDays(start, days);
  }
  return expiry >= today ? expiry : null; // 回放出来已过期 = 如实未订阅
}

/**
 * 兑换成功后登记一条 promo 订单。
 *
 * A-1：客户端不再直插 `orders` 表（那条路径可被任何登录用户伪造），改为调用服务端
 * 函数 `redeem_promo_order(p_code)` —— **只传兑换码，不传天数**：天数、码的有效期、
 * 是否已用过全部由服务端查表判定（改前传 p_days 等于把后门换成另一扇门）。
 * 返回 false 时调用方必须如实提示「未登记」，不能报成功（见 membership 页）。
 * SQL 未执行时这里会收到 PGRST202，同样返回 false。
 */
export async function recordPromoOrder(code: string): Promise<boolean> {
  if (!(await getSession())) return false;
  const db = await getCloudDatabase();
  if (!db) return false;
  try {
    const res = await db.rpc('redeem_promo_order', { p_code: code.trim().toUpperCase() });
    if (res.error) {
      console.error('[subscription] redeem_promo_order failed:', res.error.code || '', res.error.message || '');
      return false;
    }
    return true;
  } catch (err) {
    console.error('[subscription] record_promo_order threw:', err instanceof Error ? err.message : String(err));
    return false;
  }
}

/**
 * H5 支付成功后核销「已付款凭证」→ 服务端写订单并发权益（v9）。
 *
 * 为什么客户端只是「转交」：凭证明文里有 orderId/plan/amount/paidAt/owner/sig，
 * 但 sig 只有支付网关能出（HMAC 用服务端密钥），服务端函数验签通过才落单。
 * 客户端**不传天数、不传金额判定** —— 天数与金额白名单都在函数里，验签后再比对。
 *
 * 返回值语义（调用方必须区分，不能一律当成功）：
 *   'granted'    本次开通（已落订单，权益应立刻刷新）
 *   'already'    之前已核销过（重复点击/重放），权益同样有效
 *   'unsigned'   函数未部署或未授权（PGRST202 / 权限错误）→ 需人工兜底，不谎报开通
 *   'rejected'   验签/归属/金额不通过 → 服务端明确拒绝
 *   'no-session' 未登录
 *   'db-error'   网络或未知错误
 */
export type RedeemPaidResult = 'granted' | 'already' | 'unsigned' | 'rejected' | 'no-session' | 'db-error';

export async function recordPaidOrder(claim: {
  orderId: string;
  planId: string;
  amountCents: number;
  paidAt: number;
  ownerId: string;
  sig: string;
}): Promise<RedeemPaidResult> {
  if (!(await getSession())) return 'no-session';
  const db = await getCloudDatabase();
  if (!db) return 'db-error';
  try {
    const res = await db.rpc('redeem_paid_order', {
      p_order_id: claim.orderId,
      p_plan_id: claim.planId,
      p_amount_cents: claim.amountCents,
      p_paid_at: claim.paidAt,
      p_owner_id: claim.ownerId,
      p_sig: claim.sig
    });
    if (res.error) {
      const code = String(res.error.code || '');
      const msg = String(res.error.message || '');
      console.error('[subscription] redeem_paid_order failed:', code, msg);
      // 函数未部署/未授权：PGRST202 = 函数不在 schema 缓存里；42501 = 权限不足
      if (code === 'PGRST202' || code === '42501' || /permission denied|could not find/i.test(msg)) {
        return 'unsigned';
      }
      return 'rejected';
    }
    const body = (res.data ?? null) as { ok?: boolean; already?: boolean } | null;
    if (!body || body.ok !== true) return 'rejected';
    return body.already === true ? 'already' : 'granted';
  } catch (err) {
    console.error('[subscription] redeem_paid_order threw:', err instanceof Error ? err.message : String(err));
    return 'db-error';
  }
}

/**
 * 7 天免费试用（v10-trial-7d.sql）。
 *
 * 为什么不做「本地记一个试用开始时间」：试用发的是真会员权益，本地标记等于
 * 谁都能改系统时间白拿。唯一写入通道是服务端无参函数 `start_trial()` ——
 * 天数（7）、套餐（trial）、金额（0）全部由服务端决定，客户端连天数都传不了。
 *
 * 返回值语义（页面必须逐种给不同文案，不能一条 toast 走天下）：
 *   'granted'       本次领取成功
 *   'already'       这个账号领过试用（含并发双击）
 *   'not-eligible'  有历史订单（促销码/真实支付），不属于试用对象
 *   'unsigned'      函数未部署或未授权（PGRST202 / 42501）→ 如实说不可用
 *   'no-session'    未登录
 *   'db-error'      网络或未知错误
 */
export type TrialResult = 'granted' | 'already' | 'not-eligible' | 'unsigned' | 'no-session' | 'db-error';

export async function startTrial(): Promise<TrialResult> {
  if (!(await getSession())) return 'no-session';
  const db = await getCloudDatabase();
  if (!db) return 'db-error';
  try {
    const res = await db.rpc('start_trial', {});
    if (res.error) {
      const code = String(res.error.code || '');
      const msg = String(res.error.message || '');
      console.error('[subscription] start_trial failed:', code, msg);
      /**
       * ★ 2026-12-08（P2-4）：「函数没部署 / 没授权」的识别面放宽。
       * 改前只认 PGRST202 / 42501 两个码 ⇒ 换一个 PostgREST 版本（或网关返回 404）
       * 时同一件事会落进 db-error，页面报成「网络异常」，用户只会反复重试。
       * 这里把「找不到函数」「权限不足」「schema 缓存没有」都算 unsigned（如实说不可用），
       * 把明确的鉴权失败算 no-session —— 都不再冒充「网络异常」。
       */
      if (/PGRST202|42501|PGRST204|42703|404|not allowed/i.test(code) || /could not find|does not exist|permission denied|schema cache|not allowed/i.test(msg)) {
        return 'unsigned';
      }
      if (/PGRST301|401|JWT|not authorized|unauthorized/i.test(code) || /jwt|not authorized|unauthorized/i.test(msg)) {
        return 'no-session';
      }
      return 'db-error';
    }
    const body = (res.data ?? null) as { ok?: boolean; reason?: string } | null;
    if (!body) return 'db-error';
    if (body.ok === true) return 'granted';
    if (body.reason === 'already') return 'already';
    if (body.reason === 'not-eligible') return 'not-eligible';
    return 'db-error';
  } catch (err) {
    console.error('[subscription] start_trial threw:', err instanceof Error ? err.message : String(err));
    return 'db-error';
  }
}

export interface RestoreResult {
  /** 是否发生了恢复动作（本地落后于云端时 true） */
  restored: boolean;
  /** 回放出的到期日（null = 云端没有有效订阅） */
  expiredAt: string | null;
  reason: 'no-session' | 'no-orders' | 'up-to-date' | 'restored' | 'db-error';
}

/**
 * 登录态下把订单回放成权益（跨设备恢复）。
 *
 * AC-03 改前：这里会把回放出的到期日**写回本地凭证** `h5-subscription`，
 * 于是本地存储成了事实源（伪造一个 2099 的日期即可永久会员）。
 * 改后：回放只更新进程内的服务端权益缓存（`services/entitlement`），
 * **不再写本地凭证** —— 本地存储不再参与任何权益判定。
 */
export async function restoreSubscriptionFromOrders(): Promise<RestoreResult> {
  // entitlement 依赖本文件的纯函数 computeExpiryFromOrders，形成模块环；
  // 两边的函数都在调用期才执行，环不会在求值阶段触发（esbuild/ESM 均按 live binding 处理）。
  const ent = await refreshEntitlement();
  if (ent.source === 'unavailable') {
    return { restored: false, expiredAt: null, reason: 'db-error' };
  }
  if (ent.source === 'none') {
    return { restored: false, expiredAt: null, reason: 'no-session' };
  }
  if (!ent.active || !ent.expiredAt) {
    return { restored: false, expiredAt: null, reason: 'no-orders' };
  }
  return { restored: true, expiredAt: ent.expiredAt, reason: 'restored' };
}
