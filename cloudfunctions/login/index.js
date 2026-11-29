const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

/**
 * 确定性用户主键：user_<sha256(openid) 前 32 位>
 *
 * 改前行为：建档走 collection.add({ data: profile })，_id 由服务端**随机**生成；
 *   而「先 where 查有没有 → 没有就 add」这两步之间**没有任何唯一约束**
 *   ⇒ 同一 openid 并发首登（小程序冷启动时前端重试、双端同时登录）会建出**两条** users 档案，
 *   之后所有 where({ openid }).limit(1) 取到哪一条**不确定**
 *   （昵称、订阅状态、过期时间、偏好会在两条档案之间随机跳）。
 * 改后行为：主键由 openid 唯一决定 ⇒ 并发写入撞**同一个 _id**，
 *   最多只可能存在一条档案（写操作是 upsert，后写者覆盖先写者，内容相同）。
 *   哈希而不是直接拼 openid：openid 长度与字符集随平台变化，
 *   哈希后固定 32 位十六进制，任何环境都能当合法 _id 用。
 */
function deterministicUserId(openid) {
  return 'user_' + crypto.createHash('sha256').update(String(openid)).digest('hex').slice(0, 32);
}

/**
 * 「这条文档不存在」的错误判定。
 * 真实 SDK：doc(id).get() 命中空文档抛 errCode -1；集合还没建出来抛 -502005。
 * 这两种都是**正常路径**（首次登录必然遇到），不能当故障抛给用户。
 */
function isDocNotFound(err) {
  if (!err) return false;
  const code = err.errCode !== undefined ? err.errCode : err.code;
  if (code === -502005) return true;
  const msg = String((err.errMsg || err.message) || '');
  return code === -1 && /not\s*exist|not\s*found|不存在/i.test(msg);
}

exports.main = async () => {
  const { OPENID } = cloud.getWXContext();
  // 取不到微信上下文就拒绝：否则会建出 openid 为 undefined 的「用户」，随后所有人的
  // 查询都命中这一条共享档案（昵称、订阅状态、偏好全部串在一起）。
  if (!OPENID) throw new Error('no openid');
  const userId = deterministicUserId(OPENID);

  // ① 先按**确定性主键**取：并发首登时后到的那个请求会在这里读到先到者刚建好的档案
  // ⚠️ 每次查询都重新取一次 collection 句柄：查询对象是**有状态**的
  //   （doc() / where() 会把它改写成另一种查询），复用同一个句柄会让第二次查询
  //   悄悄变成「按 _id 取」—— 查不到就抛「文档不存在」，登录直接失败。
  let existing = null;
  try {
    const got = await db.collection('users').doc(userId).get();
    existing = got && got.data ? got.data : null;
  } catch (err) {
    if (!isDocNotFound(err)) {
      console.error('[login] query by deterministic id failed:', err);
      throw err;
    }
  }

  // ② 兼容老版本留下的**随机 _id** 档案：命中就返回它，
  //    绝不新建第二条（同一个人两条档案 = 订阅状态分裂的根源）。
  if (!existing) {
    try {
      const found = await db.collection('users').where({ openid: OPENID }).limit(1).get();
      if (found && found.data && found.data.length > 0) existing = found.data[0];
    } catch (err) {
      console.error('[login] query failed:', err);
      throw err;
    }
  }

  if (existing) return existing;

  const profile = {
    openid: OPENID,
    nickname: '晨友',
    briefingTime: '07:30',
    preferences: [],
    subscribed: false,
    expiredAt: null,
    isEarlyBird: false,
    createdAt: new Date().toISOString()
  };

  try {
    // 用确定性主键 upsert：并发首登时两次写入撞同一个 _id ⇒ 只可能建出一条档案。
    // （不用 add() 是因为它由服务端随机生成 _id，挡不住并发重复建档。）
    const added = (await db.collection('users').doc(userId).set({ data: profile })) || {};
    // set() 的返回体各 SDK 版本形状不一（有的只给 stats）⇒ _id 一律以我们算出的主键为准
    if (!added._id) added._id = userId;
    // 回传 _id：首次创建与「已有档案」两条路径的返回形状必须一致，
    // 否则前端第一次拿到的是没有 _id 的 profile（拿它做 key / doc 寻址就是 undefined）。
    return { _id: added._id, ...profile };
  } catch (err) {
    console.error('[login] create user failed:', err);
    throw err;
  }
};
