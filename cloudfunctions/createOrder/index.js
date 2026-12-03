/**
 * 创建订阅订单 + 路由到对应支付通道下单
 *
 * 原功能不变：planId 校验、早鸟额度守卫、落 orders 集合。
 * 新增：channel 路由分发到 pay-wechat / pay-alipay / pay-douyin 云函数，
 *      三通道支付参数回填订单，返回统一 payment 结构给前端调起。
 *
 * 多通道买家标识映射：
 *   - wechat  → openid（cloud.getWXContext()）
 *   - alipay  → buyerId（event.buyerId，2088 开头 userId）
 *   - douyin  → openid（event.openid，抖音小程序 code2Session 换得）
 *
 * 调用方：前端订阅页，运行在 Taro getEnv() 对应编译目标
 */

const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const PLANS = {
  earlybird_monthly: { price: 690, months: 1, label: '早鸟月付' },
  monthly: { price: 990, months: 1, label: '月付' },
  yearly: { price: 7900, months: 12, label: '年付' }
};

const VALID_CHANNELS = ['wechat', 'alipay', 'douyin'];

/**
 * 幂等键的合法形态：8~64 位，限定字符集（只允许出现在订单文档里的短 token）。
 * 非法的一律**拒绝**而不是当没传 —— 静默降级成「没有幂等键」等于把防重复扣款悄悄关掉。
 */
const REQUEST_ID_RE = /^[A-Za-z0-9_.:-]{8,64}$/;

/** 订单还「在等用户付钱」的状态：这种订单遇到重复请求应当**复用**，而不是新建一笔 */
const PAYABLE_STATUSES = ['created', 'pending'];

exports.main = async (event) => {
  // ========== 0. 基础校验 ==========
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) throw new Error('no openid');

  const planId = event && event.planId;
  const plan = PLANS[planId];
  if (!plan) throw new Error('invalid planId: ' + planId);

  const channel = (event && event.channel) || 'wechat';
  if (!VALID_CHANNELS.includes(channel)) {
    throw new Error('invalid channel: ' + channel + '，可选 wechat / alipay / douyin');
  }

  // 通道特定入参校验
  // 付款人身份（alipay buyerId / douyin openid）：既是订单字段，也是「与调用方绑定」的凭据
  let identity = '';
  let identityOrderField = '';
  let identityUserField = '';
  if (channel === 'alipay') {
    if (!event.buyerId) throw new Error('alipay 通道需要 buyerId（2088 开头的支付宝 userId）');
    if (!/^2088\d{12,14}$/.test(event.buyerId)) throw new Error('buyerId 格式不对（必须 2088 开头、16-18 位数字）');
    identity = String(event.buyerId);
    identityOrderField = 'buyerId';
    identityUserField = 'alipayBuyerId';
  }
  if (channel === 'douyin') {
    if (!event.openid) {
      throw new Error('douyin 通道需要 openid（抖音小程序 code → code2Session）');
    }
    identity = String(event.openid);
    identityOrderField = 'douyinOpenid';
    identityUserField = 'douyinOpenid';
  }

  // ========== 1. 幂等：重复请求必须落回**同一笔**订单 ==========
  //
  // 改前行为：每次调用都新建一笔订单（orderId = 时间戳 + 随机数）
  //   ⇒ 重复调用（用户连点两下、网络重试、前端重试）= 多笔订单 = 多次扣款；
  //   而 pay-callback 的 replayExpiry 是**按 paid 订单数累加月份**的
  //   ⇒ 一次误操作扣两笔钱、还发两个月权益。
  // 改后行为：同一个幂等键 ⇒ 复用同一笔订单（返回同一个 orderId 与同一份支付参数）。
  const requestId = String((event && (event.requestId || event.clientToken)) || '').trim();
  const idempotencyKey = resolveIdempotencyKey({ requestId, openid: OPENID, planId, channel, identity });
  const existing = await findOrderByIdempotencyKey(OPENID, idempotencyKey);

  // 命中幂等键 ⇒ 复用同一笔订单（绝不新建第二笔）
  let order = null;
  let orderDocId = '';
  const reusable =
    existing &&
    existing.planId === planId &&
    existing.channel === channel &&
    isPayable(existing);

  if (reusable) {
    const reusedPayment = buildPaymentFromOrder(existing);
    if (reusedPayment) {
      // 通道参数还在 ⇒ 直接把**同一笔**订单返回给前端（它会继续用同一份支付参数）
      return {
        ok: true,
        orderId: existing.orderId,
        planId: existing.planId,
        price: Number(existing.price || 0) / 100,                    // 元
        channel: existing.channel,
        payment: reusedPayment,
        status: existing.status,
        idempotent: true
      };
    }
    // 通道参数没回填上（回填写库失败）⇒ 复用**同一笔**订单重新向通道下单，不新建订单
    order = existing;
    orderDocId = existing._id;
  }

  // ========== 2. 付款人身份与已认证调用方绑定 ==========
  if (identity) {
    await assertIdentityBound({
      openid: OPENID,
      identity,
      orderField: identityOrderField,
      userField: identityUserField
    });
  }

  // ========== 3. 早鸟额度守卫 ==========
  if (!reusable && planId === 'earlybird_monthly') {
    const countRes = await db
      .collection('orders')
      .where({ planId: 'earlybird_monthly', status: 'paid' })
      .count();
    if (countRes.total >= 500) {
      throw new Error('earlybird quota exhausted');
    }
  }

  // ========== 4. 创建本地订单 ==========
  const totalAmountFen = plan.price;                       // 单位：分（3 通道统一内部用分）

  if (!order) {
    const orderId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    order = {
      orderId,
      openid: OPENID,
      channel,                                                 // 新增：支付通道
      planId,
      price: totalAmountFen,                                   // 分
      months: plan.months,
      status: 'created',
      payStatus: 'pending',                                    // 新增：待通道支付
      idempotencyKey,                                          // 幂等键：重复请求据此落回同一笔订单
      requestId,                                               // 客户端显式给的键（原样留痕，便于对账）
      createTime: new Date().toISOString()
    };
    if (channel === 'alipay') order.buyerId = event.buyerId;
    if (channel === 'douyin') order.douyinOpenid = event.openid;

    // 保留 add() 返回的文档 _id：第 5 步回填必须按 _id 寻址。
    // orderId 是业务号不是文档 _id，doc(orderId) 会打到不存在的文档上（回填静默丢失）。
    const addRes = await db.collection('orders').add({ data: order });
    orderDocId = addRes._id;
  }

  // ========== 5. 路由到对应支付云函数 ==========
  const channelPayload = buildChannelPayload({ channel, order, plan });
  let payResult;
  try {
    payResult = await cloud.callFunction({
      name: 'pay-' + channel,
      data: channelPayload
    });
  } catch (callErr) {
    // 订单已落库，但通道下单失败。保留订单让用户重试，不自动删除。
    throw new Error(`[pay-${channel}] 下单失败: ${callErr.message || callErr.errMsg || String(callErr)}；订单已创建 ${order.orderId}，可重试`);
  }

  if (!payResult || !payResult.result || !payResult.result.ok) {
    throw new Error(`[pay-${channel}] 下单返回异常: ${JSON.stringify(payResult && payResult.result)}`);
  }

  // ========== 6. 回填订单的通道支付参数 ==========
  const channelResult = payResult.result;
  const patch = { channelPayStatus: 'pending' };
  if (channel === 'alipay') patch.alipayTradeNo = channelResult.tradeNo;
  if (channel === 'douyin') patch.douyinPrepayId = channelResult.prepayId;
  if (channel === 'wechat') patch.wechatPayment = channelResult.payment;

  await db.collection('orders').doc(orderDocId).update({ data: patch });

  // ========== 7. 返回给前端 ==========
  return {
    ok: true,
    orderId: order.orderId,
    planId,
    price: totalAmountFen / 100,                              // 元
    channel,
    payment: buildClientPayment(channel, channelResult, order.orderId),
    status: 'created',
    idempotent: reusable
  };
};

/**
 * 幂等键：同一个键 ⇒ 同一笔订单。
 *
 * · 客户端显式给的 requestId / clientToken 优先（推荐：一次「支付意图」一个键，
 *   重试时复用同一个键，服务端据此返回同一笔订单）。
 * · 没给时按「同一人 + 同方案 + 同通道 + 同付款身份 + 同一天」派生一个键：
 *   「点了两次支付」「网络重试」「页面刷新再来一次」都会命中同一笔；
 *   跨天的新购买天然是另一个键，不会被误合并。
 */
function resolveIdempotencyKey({ requestId, openid, planId, channel, identity }) {
  if (requestId) {
    if (!REQUEST_ID_RE.test(requestId)) {
      throw new Error('invalid requestId（只允许 8~64 位字母数字与 _ . : -）');
    }
    return 'req_' + requestId;
  }
  const day = new Date().toISOString().slice(0, 10);
  const seed = [openid, planId, channel, identity || '', day].join('|');
  return 'auto_' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 32);
}

/** 按幂等键找同一笔订单（找不到返回 null） */
async function findOrderByIdempotencyKey(openid, key) {
  try {
    const res = await db.collection('orders').where({ openid, idempotencyKey: key }).limit(1).get();
    return res && res.data && res.data[0] ? res.data[0] : null;
  } catch (err) {
    // 集合还不存在（全新环境）⇒ 没有历史订单
    if (err && err.errCode === -502005) return null;
    throw err;
  }
}

/** 这笔订单还在等用户付款吗？（已付 / 已关闭 / 已退款的都不算） */
function isPayable(order) {
  if (!order) return false;
  return PAYABLE_STATUSES.includes(String(order.status || '')) && String(order.payStatus || 'pending') !== 'paid';
}

/**
 * 付款人身份与**已认证调用方**绑定。
 *
 * 改前行为：alipay buyerId / douyin openid 只做**格式校验**就写进订单
 *   ⇒ 付款人身份与调用方**没有任何关系**：任何人构造一个 2088 开头的字符串，
 *   就能用自己的微信号下「别人的」支付宝单；订单与退款都挂在那个 buyerId 上，事后无法追责。
 * 改后行为：身份与调用方**一次性绑定并锁定**：
 *   ① 该身份已被**别的** openid 用过 ⇒ 拒绝（一个支付账号不能被多人共用）；
 *   ② 调用方档案上已绑了**另一个**身份 ⇒ 拒绝（一个账号不能换绑别人的支付身份）；
 *   ③ 首次使用 ⇒ 把身份写进调用方档案，之后每次都必须一致。
 */
async function assertIdentityBound({ openid, identity, orderField, userField }) {
  // ① 该身份是否已被别的 openid 用过
  try {
    const used = await db
      .collection('orders')
      .where({ [orderField]: identity, openid: db.command.neq(openid) })
      .limit(1)
      .get();
    if (used && used.data && used.data.length > 0) {
      throw new Error('该支付身份已绑定其他账号，不能用于本次下单');
    }
  } catch (err) {
    // 集合还不存在 ⇒ 没有任何历史订单，绑定约束自然满足
    if (err && err.errCode === -502005) {
      // fallthrough 到档案侧校验
    } else {
      throw err;
    }
  }

  // ② / ③ 调用方档案上的绑定
  let user = null;
  try {
    const res = await db.collection('users').where({ openid }).limit(1).get();
    user = res && res.data && res.data[0];
  } catch (err) {
    // 读不到档案（集合不存在 / 临时故障）⇒ 跳过档案侧绑定，订单侧约束仍然生效
    console.warn('[createOrder] 读取用户档案失败，跳过身份绑定校验:', err && (err.errCode || err.message));
    return;
  }
  if (!user) return;                                    // 还没有档案 ⇒ 无处可锁
  if (user[userField]) {
    if (String(user[userField]) !== String(identity)) {
      throw new Error('支付身份与账号已绑定的身份不一致，拒绝下单');
    }
    return;                                             // 已绑定且一致 ⇒ 放行
  }
  // 首次绑定：写进档案，之后这个账号只能用这一个支付身份
  await db.collection('users').doc(user._id).update({ data: { [userField]: identity } });
}

/** A3：签发内部调用 token，证明「这次支付下单来自 createOrder（已校验归属）」 */
function signInternalToken(orderId) {
  const secret = process.env.PAY_INTERNAL_TOKEN || '';
  if (!secret) return '';
  return crypto.createHmac('sha256', secret).update('pay:' + orderId).digest('hex');
}

/** 构造各通道支付云函数入参（pay-* 只认 orderId + internalToken，金额一律回库读） */
function buildChannelPayload({ channel, order, plan }) {
  return {
    orderId: order.orderId,
    internalToken: signInternalToken(order.orderId),
    subject: plan.label,
    attach: JSON.stringify({ orderId: order.orderId, months: order.months })
  };
}

/**
 * 从**已落库的订单**里还原支付参数（幂等复用路径用）。
 * 通道参数没回填上时返回 null —— 调用方据此知道要重新向通道下单。
 */
function buildPaymentFromOrder(order) {
  const channel = order.channel;
  if (channel === 'wechat') {
    return order.wechatPayment ? { channel, wechatPay: order.wechatPayment } : null;
  }
  if (channel === 'alipay') {
    return order.alipayTradeNo
      ? { channel, alipayTradeNo: order.alipayTradeNo, tradeNO: order.alipayTradeNo }
      : null;
  }
  if (channel === 'douyin') {
    return order.douyinPrepayId
      ? { channel, douyinPrepayId: order.douyinPrepayId, prepayId: order.douyinPrepayId }
      : null;
  }
  return null;
}

/** 构造前端消费的统一 payment 结构 */
function buildClientPayment(channel, channelResult, orderId) {
  if (channel === 'wechat') {
    // Taro.requestPayment({ provider: 'wxpay', ...payment })
    return {
      channel,
      wechatPay: channelResult.payment                         // { timeStamp, nonceStr, package, signType, paySign }
    };
  }
  if (channel === 'alipay') {
    // my.tradePay({ tradeNO: '...', success, fail })
    return {
      channel,
      alipayTradeNo: channelResult.tradeNo,
      tradeNO: channelResult.tradeNo                          // 前端直接用的字段名
    };
  }
  if (channel === 'douyin') {
    // 抖音小程序 Taro.requestPayment 或原生 JSB
    return {
      channel,
      douyinPrepayId: channelResult.prepayId,
      prepayId: channelResult.prepayId
    };
  }
  throw new Error('unknown channel: ' + channel);
}
