/**
 * 订阅订单（H5 通道）—— WorkBuddy 云数据库 `orders` 表（2026-10-27）。
 *
 * ## 为什么换掉微信云函数
 * 旧实现走 `Taro.cloud.callFunction('ordersList')`。那套只有小程序端有 `Taro.cloud`，
 * H5 根本没有这个对象 —— 于是「订阅记录」在网页端必然失败，而页面还给了一个
 * **点多少次都不会成功的「重试」按钮**。按「不按小程序做，用云服务自己的通道」的决定，
 * 订单改落 WorkBuddy 云数据库：客户端**只读**自己的行。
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
  /**
   * 2026-12-08：planDays 是**推定**出来的（订单表缺 plan_days 列，或该值缺失）。
   * 产品只有 7 天试用 ⇒ trial 行按 7 天推定；界面必须标注「旧口径估算」，不能当成服务端明说的天数。
   */
  planDaysInferred: boolean;
  /** ISO 时间串；缺失时为空串（调用方不要编一个日期出来） */
  createTime: string;
  paidTime: string | null;
}

/** 查询结果：ok=false 时带上原因，调用方据此决定「给不给重试」 */
export type OrdersFetch =
  | {
      ok: true;
      orders: CloudOrder[];
      /**
       * 2026-12-08：本次是**降级查询**（订单表缺 plan_days，用旧列集重查）。
       * true 时界面要如实说明「按旧口径估算」，不能假装一切正常。
       */
      degraded: boolean;
    }
  | { ok: false; reason: 'no-session' | 'db-error' | 'schema-error' };

/** 只取展示需要的列 —— 刻意不含 owner_id（客户端不需要，也不该拿到别人的） */
const ORDER_COLUMNS = 'order_id, channel, plan_id, amount_cents, months, plan_days, status, refund_status, created_at, paid_at';

/**
 * 旧列集（不含 plan_days）：生产库没执行 v10 时用它降级重查。
 * 为什么不是「先查列」：PostgREST 对不存在的列是**整条 SELECT 报错**，
 * 没有「查一列试试」的轻量接口；用一次失败换一次重查，比让所有付费用户显示未订阅便宜得多。
 */
const ORDER_COLUMNS_LEGACY =
  'order_id, channel, plan_id, amount_cents, months, status, refund_status, created_at, paid_at';

/** 产品口径：试用固定 7 天（v10 的 plan_days 只对试用有意义） */
export const TRIAL_PLAN_DAYS = 7;

/**
 * 是否是「列不存在 / schema 缓存对不上」类错误（2026-12-08）。
 * 42703 = undefined_column；PGRST204 = PostgREST 的 schema cache 类错误；
 * 其余按错误文本兜底（不同网关的 code 不稳定，但这句话是 PostgreSQL 的标准报错）。
 */
export function isMissingColumnError(err: { code?: unknown; message?: unknown } | null | undefined): boolean {
  const code = String(err && err.code ? err.code : '');
  const msg = String(err && err.message ? err.message : '');
  return /42703|PGRST204/.test(code) || /column [^ ]+ does not exist|schema cache/i.test(msg);
}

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
  const channel = String(row.channel || '');
  const explicitDays = Number.isFinite(planDays) && planDays > 0 ? Math.round(planDays) : null;
  /**
   * 2026-12-08：trial 行缺 plan_days（列不存在，或旧数据该字段为空）时按 7 天推定。
   * 不推成 months×30 的原因：试用是 7 天，按 1 个月回放会把 7 天说成 30 天（白送 23 天）。
   * 非 trial 行仍返回 null ⇒ 回放走 months×30，历史口径不变。
   */
  const planDaysInferred = explicitDays === null && channel === 'trial';
  return {
    orderId: String(row.order_id || ''),
    channel,
    planId: String(row.plan_id || ''),
    price: Number.isFinite(cents) ? Math.round(cents) / 100 : 0,
    months: Number.isFinite(months) && months > 0 ? months : 1,
    planDays: explicitDays === null ? (planDaysInferred ? TRIAL_PLAN_DAYS : null) : explicitDays,
    planDaysInferred,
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
    const build = (columns: string) => {
      const ordered = db
        .from('orders')
        .select(columns)
        .order(opts.orderBy, { ascending: opts.ascending });
      return opts.limit === undefined ? ordered : ordered.limit(Math.max(1, Math.min(opts.limit, 50)));
    };

    let res = await build(ORDER_COLUMNS).abortSignal(controller.signal);
    let degraded = false;
    if (res.error && isMissingColumnError(res.error)) {
      /**
       * ★ 2026-12-08（五项核查 ③）：生产库可能没执行 v10（orders 无 plan_days）。
       *   PostgREST 对不存在的列是**整条 SELECT 报错** ⇒ listOwn 直接 db-error ⇒
       *   entitlement 拿不到任何订单 ⇒ 所有 H5 付费/试用用户被显示成未订阅。
       *   这里用旧列集重查一次；成功即按降级口径返回，并**必须留痕**（不许静默）。
       */
      console.error(
        '[cloudOrders] orders 缺 plan_days，降级用旧列集重查:',
        res.error.code || '',
        res.error.message || ''
      );
      res = await build(ORDER_COLUMNS_LEGACY).abortSignal(controller.signal);
      degraded = true;
    }

    if (res.error) {
      const schema = isMissingColumnError(res.error);
      // console.error 而非 warn：后者会被生产构建剔除，线上零痕迹（本仓铁律）
      console.error('[cloudOrders] listOwn failed:', res.error.code || '', res.error.message || '', schema ? '(schema)' : '');
      return { ok: false, reason: schema ? 'schema-error' : 'db-error' };
    }

    const rows = Array.isArray(res.data) ? (res.data as Array<Record<string, unknown>>) : [];
    return { ok: true, orders: rows.map(toCloudOrder), degraded };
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

/**
 * ⚠️ 这里**故意没有** orderInsert：客户端写入订单的路径已移除（A-1）。
 * 需要写订单时走服务端函数（`subscription.recordPromoOrder` → `redeem_promo_order(p_code)`），
 * 不要在这个模块里重新加回 `from('orders').insert(...)`。
 */
