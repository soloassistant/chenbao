/**
 * 退款后「权益回滚失败」的轻量对账（每日定时触发）
 *
 * refundOrder 两段提交：退款事实先落库，扣权益失败时只留 `entitlementRollbackStatus='failed'`。
 * 本函数把 failed 收敛成 rolled_back，连续失败 MAX_ATTEMPTS 次转 manual_required，
 * 只推进状态，**不提供任何人工操作入口**。
 *
 * 幂等：首次尝试先持久化 `entitlementRollbackBase`（当时到期日）与
 * `entitlementRollbackTarget`（应扣到的绝对值），再对 users 绝对赋值 → 重试不重复扣；
 * 回滚窗口内到期日被新购买改大则绝不覆盖，直接转人工。
 */

const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const MAX_ATTEMPTS = 3;
const BATCH = 20;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** 终端用户来源：客户端 callFunction / 开发者工具 / 本地调试 —— 一律不是可信调用方 */
const TERMINAL_SOURCES = ['wx_client', 'wx_devtools', 'wx_localdebug', 'wx_crawler'];

/**
 * G22 调用来源校验：本函数是**定时器专用**的权益回滚对账。
 *
 * 改前行为：exports.main 直接开始干活，**没有任何准入校验**
 *   ⇒ 云函数虽然声明了 timer 触发器，但**同时可以被 wx.cloud.callFunction 直调**：
 *   客户端能驱动这个函数去**回滚自己的订阅到期日**（把 expiredAt 往前推），
 *   也就是「自己把自己的会员退掉」——听着像省钱，实际是把已付费的权益改没了，
 *   同时也会污染订单上的回滚状态字段（entitlementRollbackStatus / entitlementRollbackError），
 *   让真正的退款对账失去依据。
 * 改后行为：照抄 closeOrder/index.js 的 assertTrustedInvocation 口径：
 *   · SOURCE 含 wx_client（客户端 callFunction）⇒ 拒绝；
 *   · 带终端用户 OPENID 的调用 ⇒ 拒绝（定时器 / 内部调用不带终端用户身份）；
 *   · 显式 internalToken 与环境变量不一致 ⇒ 拒绝。
 */
function assertTrustedInvocation(event) {
  const ctx = cloud.getWXContext() || {};
  const source = String(ctx.SOURCE || '');
  // SOURCE 会跟随调用链传递，可能是 'wx_client,scf' 这种链式调用 ⇒ 按逗号分段判，不能精确等于
  const parts = source.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.some((p) => TERMINAL_SOURCES.includes(p))) {
    throw new Error('[reconcileEntitlementRollbacks] 拒绝客户端调用（仅限定时器触发）');
  }
  if (!source && ctx.OPENID) {
    throw new Error('[reconcileEntitlementRollbacks] 拒绝带用户 OPENID 的调用（仅限定时器触发）');
  }
  const token = String((event && event.internalToken) || '');
  const expected = process.env.INTERNAL_CALL_TOKEN || '';
  if (token && expected && token !== expected) {
    throw new Error('[reconcileEntitlementRollbacks] internalToken 不匹配');
  }
}

exports.main = async (event) => {
  // G22：客户端直调必须被拒（定时器触发才放行）
  assertTrustedInvocation(event);

  const snap = await db.collection('orders')
    .where({ entitlementRollbackStatus: 'failed' })
    .limit(BATCH)
    .get();
  const list = snap.data || [];
  const result = { scanned: list.length, rolledBack: 0, retried: 0, manual: 0 };

  for (const order of list) {
    const outcome = await reconcileOne(order);
    result[outcome] = (result[outcome] || 0) + 1;
  }
  console.log('[reconcileRollbacks] 本轮:', JSON.stringify(result));
  return Object.assign({ ok: true }, result);
};

async function reconcileOne(order) {
  const userRes = await db.collection('users').where({ openid: order.openid }).limit(1).get();
  const user = userRes.data && userRes.data[0];
  if (!user) return recordFailure(order, 'user-not-found'); // 账号已注销/数据缺失：永久失败

  const months = Number(order.months) || 0;
  if (!months) {
    await updateOrder(order._id, {
      entitlementRollbackStatus: 'manual_required',
      entitlementRollbackError: 'months 缺失，无法计算回滚天数'
    });
    return 'manual';
  }

  const rollbackMs = months * 30 * MS_PER_DAY;
  let base = order.entitlementRollbackBase;
  let target = order.entitlementRollbackTarget;
  if (!base || !target) {
    base = new Date(user.expiredAt || Date.now()).toISOString();
    target = new Date(new Date(base).getTime() - rollbackMs).toISOString();
    // 先落基准与目标，再动用户数据：崩溃后重试是同一个绝对赋值，不会重复扣
    if (!(await updateOrder(order._id, { entitlementRollbackBase: base, entitlementRollbackTarget: target }))) {
      return 'retried';
    }
  }

  const current = new Date(user.expiredAt || 0).getTime();
  const baseMs = new Date(base).getTime();
  const targetMs = new Date(target).getTime();

  if (current <= targetMs) {
    // 已经到位（上一次扣减成功但状态没写成）→ 只补状态，不再扣
    await updateOrder(order._id, {
      entitlementRollbackStatus: 'rolled_back',
      entitlementRollbackAt: new Date().toISOString(),
      entitlementRollbackError: ''
    });
    return 'rolledBack';
  }
  if (current !== baseMs) {
    // 回滚窗口内到期日又被新购买/兑换改大 → 覆盖会吃掉新权益，交人工
    await updateOrder(order._id, {
      entitlementRollbackStatus: 'manual_required',
      entitlementRollbackError: '回滚期间到期日发生变化，需人工核对'
    });
    return 'manual';
  }

  try {
    await db.collection('users').doc(user._id).update({
      data: {
        expiredAt: target,
        subscribed: targetMs > Date.now(),
        updatedAt: new Date().toISOString()
      }
    });
  } catch (err) {
    return recordFailure(order, err.message || String(err));
  }

  await updateOrder(order._id, {
    entitlementRollbackStatus: 'rolled_back',
    entitlementRollbackAt: new Date().toISOString(),
    entitlementRollbackError: ''
  });
  return 'rolledBack';
}

async function recordFailure(order, message) {
  const attempts = (Number(order.entitlementRollbackAttempts) || 0) + 1;
  const manual = attempts >= MAX_ATTEMPTS;
  await updateOrder(order._id, {
    entitlementRollbackAttempts: attempts,
    entitlementRollbackStatus: manual ? 'manual_required' : 'failed',
    entitlementRollbackError: String(message || 'rollback failed').slice(0, 200),
    entitlementRollbackLastAt: new Date().toISOString()
  });
  return manual ? 'manual' : 'retried';
}

async function updateOrder(id, patch) {
  try {
    await db.collection('orders').doc(id).update({ data: patch });
    return true;
  } catch (err) {
    console.error('[reconcileRollbacks] 订单回写失败:', id, err.message);
    return false;
  }
}
