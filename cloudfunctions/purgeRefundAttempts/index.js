/**
 * refund_attempts 保留策略清理（每日定时）
 *
 * refund_attempts._id 同时是退款并发闸门，清理必须**只碰失败记录**：
 *   · accepted —— 永久保留（退款审计凭据，量极小），绝不删
 *   · pending  —— 永不按龄删（它就是锁；删掉会让同一退款重新拿到「发起权」）
 *   · failed   —— 保留 180 天后分批删除（每轮 100 条，余下留到下一轮）
 *
 * 不用数据库 TTL：云开发控制台没有 TTL 索引选项，只能靠定时任务。
 */
const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const ATTEMPTS = 'refund_attempts';
const BATCH = 100;
const FAILED_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

/** 终端用户来源：客户端 callFunction / 开发者工具 / 本地调试 —— 一律不是可信调用方 */
const TERMINAL_SOURCES = ['wx_client', 'wx_devtools', 'wx_localdebug', 'wx_crawler'];

/**
 * G22 调用来源校验：本函数是**定时器专用**的批量写操作。
 *
 * 改前行为：exports.main 直接开始干活，**没有任何准入校验**
 *   ⇒ 云函数虽然声明了 timer 触发器，但**同时可以被 wx.cloud.callFunction 直调**：
 *   客户端能驱动这个函数去清理退款审计凭据（accepted 是审计凭据、pending 是并发锁，
 *   本函数只删 failed，但入口完全敞开本身就是不可接受的攻击面）。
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
    throw new Error('[purgeRefundAttempts] 拒绝客户端调用（仅限定时器触发）');
  }
  if (!source && ctx.OPENID) {
    throw new Error('[purgeRefundAttempts] 拒绝带用户 OPENID 的调用（仅限定时器触发）');
  }
  const token = String((event && event.internalToken) || '');
  const expected = process.env.INTERNAL_CALL_TOKEN || '';
  if (token && expected && token !== expected) {
    throw new Error('[purgeRefundAttempts] internalToken 不匹配');
  }
}

exports.main = async (event) => {
  // G22：客户端直调必须被拒（定时器触发才放行）
  assertTrustedInvocation(event);

  const now = Date.now();
  const cutoff = new Date(now - FAILED_RETENTION_MS).toISOString();
  // 只删 failed：漏掉 status 条件会把 pending（并发锁）和 accepted（审计）一起删掉
  const cond = { status: 'failed', createTime: db.command.lt(cutoff) };
  let data = [];
  try {
    ({ data } = await db.collection(ATTEMPTS).where(cond).limit(BATCH).get());
  } catch (err) {
    // 全新环境里第一次退款发生前集合还不存在（云开发 -502005），无需清理
    if (err && err.errCode === -502005) return { ok: true, cutoff, scanned: 0, deleted: 0, skipped: 'collection-not-exist' };
    throw err;
  }

  let deleted = 0;
  for (const doc of data) {
    try {
      await db.collection(ATTEMPTS).doc(doc._id).remove();
      deleted += 1;
    } catch (err) {
      console.error('[purgeRefundAttempts] 删除失败:', doc._id, err && err.message);
    }
  }

  return { ok: true, cutoff, scanned: data.length, deleted, remainingInBatch: data.length - deleted };
};
