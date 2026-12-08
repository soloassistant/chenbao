/**
 * 订阅订单 —— **按端分流**的两条通道（2026-12-08 修正）。
 *
 * ## 谁读谁（改之前先读完）
 * - **H5**：WorkBuddy 云数据库 `orders` 表（`ordersListOwn` / `ordersListOwnForReplay`）。
 *   H5 没有 `Taro.cloud`，调不到微信云函数；订单也写在云库里。
 * - **weapp**：微信云开发 `orders` 集合，经云函数 `ordersList` 按 OPENID 查
 *   （`ordersListMine` 的 weapp 分支）。小程序没有 WorkBuddy 会话 ——
 *   `cloudAuth.getSession()` 在非 H5 恒返回 null —— 而订单写在微信云库里。
 *
 * ## 2026-10-27 那次改动的残留问题（P1-4）
 * 当时把「H5 也走 `Taro.cloud.callFunction('ordersList')`」换成云库，方向对 H5 是对的，
 * 但**顺带把 weapp 也改成了读云库**：weapp 没有会话 ⇒ `listOwn` 恒 no-session
 * ⇒ 会员页对**已登录**的微信用户显示「登录后查看订阅记录」，退款入口（依赖列表选中）
 * 整条不可达。`ordersList` 云函数一直在仓库里，只是前端零调用点。
 * 现在按端分流：`ordersListMine()` 是页面唯一入口。
 *
 * ## 安全边界（改这里之前先读完）
 * - A-1（2026-11-05）：客户端**没有任何写入口**。`v6-promo-server-codes.sql` 收回
 *   PUBLIC/authenticated/anon 的 INSERT/UPDATE/DELETE，唯一写入通道是服务端函数
 *   `redeem_promo_order(p_code)`（SECURITY DEFINER，只收码；天数/状态/金额全由服务端生成）。
 *   改前 INSERT 策略是 `WITH CHECK (owner_id = auth.uid())` —— 「插自己的一行」是合法写入，
 *   任何登录用户直插 `status:'paid', months:120` 就能回放成 10 年 PRO。
 * - 表**只 GRANT 给 `authenticated`，没有给 `anon`**。原因不是洁癖：匿名会话的
 *   `auth.uid()` 返回字面量 `'anon'`，所有匿名访客共用同一个 owner —— 给 anon 开
 *   SELECT 等于让所有未登录访客互相读到对方的订单（`client_errors` 踩过这个坑，
 *   当时实测读到了全部匿名用户的崩溃日志）。
 * - 没有 UPDATE / DELETE 策略：订单一旦写入，浏览器改不了；退款只能服务端做。
 *
 * ## 失败语义
 * 三态而不是两态：「没登录」和「后端故障」必须分开 —— 前者不该给重试按钮，
 * 后者才值得重试。所以返回 `{ ok:false, reason:'no-session' | 'db-error' }`。
 */

import { getCloudDatabase, getSession } from './cloudAuth';
import { callFunction } from './cloud';

/** 一条订单（列名已从 snake_case 转成前端用的驼峰） */
export interface CloudOrder {
  orderId: string;
  channel: string;
  planId: string;
  /** 金额（元）—— 库里存的是分 */
  price: number;
  months: number;
  status: string;
  refundStatus: string;
  /**
   * 精确天数（2026-12-03，试用订单专用）。null = 按 months×30 回放。
   * 试用是 7 天，用 months 表达不了：写 1 个月会送成 30 天，写 0 等于没权益。
   */
  planDays: number | null;
  /** ISO 时间串；缺失时为空串（调用方不要编一个日期出来） */
  createTime: string;
  paidTime: string | null;
}

/** 查询结果：ok=false 时带上原因，调用方据此决定「给不给重试」 */
export type OrdersFetch =
  | { ok: true; orders: CloudOrder[] }
  | { ok: false; reason: 'no-session' | 'db-error' };

/** 只取展示需要的列 —— 刻意不含 owner_id（客户端不需要，也不该拿到别人的） */
const ORDER_COLUMNS = 'order_id, channel, plan_id, amount_cents, months, plan_days, status, refund_status, created_at, paid_at';

/**
 * 拉取超时。没有超时的话，请求悬住时界面就永远停在「…」——和那个假重试按钮是同一类
 * 坏体验（用户看不出是在加载还是已经死了）。8s 与 cloudSync 的拉取超时保持一致。
 */
const LIST_TIMEOUT_MS = 8000;

/**
 * 行 → 视图模型。price 存的是**分**，且历史数据可能缺字段：
 * `Number(undefined)/100` 是 NaN，序列化到界面就成了「¥NaN」——必须兜底。
 */
export function toCloudOrder(row: Record<string, unknown>): CloudOrder {
  const cents = Number(row.amount_cents);
  const months = Number(row.months);
  const planDays = Number(row.plan_days);
  return {
    orderId: String(row.order_id || ''),
    channel: String(row.channel || ''),
    planId: String(row.plan_id || ''),
    price: Number.isFinite(cents) ? Math.round(cents) / 100 : 0,
    months: Number.isFinite(months) && months > 0 ? months : 1,
    // 缺列/旧数据一律 null —— 回放走 months×30，历史口径不变
    planDays: Number.isFinite(planDays) && planDays > 0 ? Math.round(planDays) : null,
    status: String(row.status || 'created'),
    refundStatus: String(row.refund_status || 'none'),
    createTime: typeof row.created_at === 'string' ? row.created_at : '',
    paidTime: typeof row.paid_at === 'string' ? row.paid_at : null
  };
}

interface OrdersListOptions {
  orderBy: 'created_at' | 'paid_at';
  ascending: boolean;
  /** 省略 = 不设条数上限（订阅回放必须拿到全部订单） */
  limit?: number;
}

/** 展示列表与订阅回放共用同一套超时/失败语义，只在排序与窗口上分叉 */
async function listOwn(opts: OrdersListOptions): Promise<OrdersFetch> {
  const session = await getSession();
  if (!session) return { ok: false, reason: 'no-session' };

  const db = await getCloudDatabase();
  if (!db) {
    console.error('[cloudOrders] 云数据库不可用（SDK 未就绪）');
    return { ok: false, reason: 'db-error' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
  try {
    const ordered = db
      .from('orders')
      .select(ORDER_COLUMNS)
      .order(opts.orderBy, { ascending: opts.ascending });
    const query = opts.limit === undefined ? ordered : ordered.limit(Math.max(1, Math.min(opts.limit, 50)));
    const res = await query.abortSignal(controller.signal);

    if (res.error) {
      // console.error 而非 warn：后者会被生产构建剔除，线上零痕迹（本仓铁律）
      console.error('[cloudOrders] listOwn failed:', res.error.code || '', res.error.message || '');
      return { ok: false, reason: 'db-error' };
    }

    const rows = Array.isArray(res.data) ? (res.data as Array<Record<string, unknown>>) : [];
    return { ok: true, orders: rows.map(toCloudOrder) };
  } catch (err) {
    // 中止（超时）或网络异常：一律算可重试的故障
    console.error('[cloudOrders] listOwn aborted/failed:', err instanceof Error ? err.message : String(err));
    return { ok: false, reason: 'db-error' };
  } finally {
    clearTimeout(timer);
  }
}

/** 读当前用户的订单（RLS 保证只返回自己的行）。limit 收敛到 [1, 50]。 */
export function ordersListOwn(limit = 20): Promise<OrdersFetch> {
  return listOwn({ orderBy: 'created_at', ascending: false, limit });
}

/**
 * 订阅回放专用：**按 paid_at 升序、不设条数上限**。
 *
 * 为什么不能复用 ordersListOwn(50)：它取 created_at 降序的前 50 条，第 51 笔订单进来时
 * **最老的一笔掉出窗口** → 回放少顺延一个月，到期日凭空倒退。回放要的是「全部已支付
 * 订单按时间升序」，窗口本身必须是全量（条数上限由服务端默认上限兜底，而非业务窗口）。
 */
export function ordersListOwnForReplay(): Promise<OrdersFetch> {
  return listOwn({ orderBy: 'paid_at', ascending: true });
}

/* ---------------- 小程序端：微信云开发 orders 集合 ---------------- */

/** 把可能是 string / Date / 数字的时间值统一成字符串（云库经 JSON 序列化通常是 ISO 串） */
function toTimeText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v).toISOString();
  return '';
}

/**
 * 云函数 `ordersList` 的 OrderSummary → CloudOrder。
 *
 * 与 `toCloudOrder` 的差别（别合并，字段口径不同）：
 * - `price` 云函数**已经换成元**（`ordersList/index.js:71`），不能再除 100；
 * - 云开发 orders 集合没有 `plan_days` 列（试用订单只发在 H5），固定 null。
 */
export function toCloudOrderFromWeapp(row: Record<string, unknown>): CloudOrder {
  const price = Number(row.price);
  const months = Number(row.months);
  return {
    orderId: String(row.orderId || ''),
    channel: String(row.channel || ''),
    planId: String(row.planId || ''),
    price: Number.isFinite(price) ? price : 0,
    months: Number.isFinite(months) && months > 0 ? months : 1,
    planDays: null,
    status: String(row.status || 'created'),
    refundStatus: String(row.refundStatus || 'none'),
    createTime: toTimeText(row.createTime),
    paidTime: toTimeText(row.paidTime) || null
  };
}

/**
 * 小程序端「我的订单」：云函数 `ordersList`（按 `getWXContext().OPENID` 查，客户端不传身份）。
 *
 * 失败语义与 H5 对齐：
 * - 云函数回 `no openid` ⇒ 真的没登录 ⇒ `no-session`（页面显示「登录后…」，不给重试）
 * - 其余（集合查询失败 / 函数没部署 / 网络）⇒ `db-error`（页面给重试）
 */
async function listWeapp(limit: number): Promise<OrdersFetch> {
  try {
    const res = await callFunction<{ ok?: boolean; orders?: Array<Record<string, unknown>>; error?: string }>(
      'ordersList',
      { limit: Math.max(1, Math.min(limit, 50)) }
    );
    if (!res || res.ok !== true) {
      const msg = String(res?.error || 'unknown');
      console.error('[cloudOrders] weapp ordersList failed:', msg);
      return { ok: false, reason: msg === 'no openid' ? 'no-session' : 'db-error' };
    }
    const rows = Array.isArray(res.orders) ? res.orders : [];
    return { ok: true, orders: rows.map(toCloudOrderFromWeapp) };
  } catch (err) {
    // callFunction 在云函数未部署 / 网络异常时抛错 —— 都算可重试故障，不是「没登录」
    console.error('[cloudOrders] weapp ordersList threw:', err instanceof Error ? err.message : String(err));
    return { ok: false, reason: 'db-error' };
  }
}

/**
 * 页面唯一入口：按端取「我的订阅记录」。
 * weapp 走微信云函数（订单在微信云库），H5 走 WorkBuddy orders 表（订单在云库）。
 * **不要**在页面里直接用 `ordersListOwn` —— 那在 weapp 上恒 no-session（P1-4）。
 */
export function ordersListMine(limit = 20): Promise<OrdersFetch> {
  return process.env.TARO_ENV === 'weapp' ? listWeapp(limit) : ordersListOwn(limit);
}

/**
 * ⚠️ 这里**故意没有** orderInsert：客户端写入订单的路径已移除（A-1）。
 * 需要写订单时走服务端函数（`subscription.recordPromoOrder` → `redeem_promo_order(p_code)`），
 * 不要在这个模块里重新加回 `from('orders').insert(...)`。
 */
