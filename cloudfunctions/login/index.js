const cloud = require('wx-server-sdk');
const crypto = require('crypto');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

/**
 * 登录会话记录集合名。
 *
 * ⚠️ **运维动作（仓库里没有 DDL 可写，必须在微信云开发控制台手工建）**：
 *   集合 `login_sessions` 需要**在控制台创建**，并把权限配成
 *   「**仅服务端（云函数）可写，客户端不可直读**」。
 *   理由：集合里是「谁在什么时间、从哪种端登录过」的明细；
 *   客户端若能直读，等于把每个人的登录流水公开给任何拿到 appid 的人。
 *   读取一律走本云函数（服务端按调用者身份过滤，只返回自己的那几条）。
 *   建议同时建两个索引：`openidHash`（等值过滤）与 `at`（排序）。
 *
 * 改前行为：本函数**只**负责建/更新 `users` 档案，登录过一次就什么都不留
 *   —— 「我是不是在别的设备上被人登过」这件事**没有任何记录可查**。
 */
const SESSION_COLLECTION = 'login_sessions';

/**
 * 每个账号保留的最近会话条数上限。
 *
 * 为什么必须有上限：这条集合**只增不减**（除非用户自己点「清除这些记录」），
 * 不裁剪 ⇒ 每天登录一次多一条，几年后单账号几千条；
 * 而 `sessions` 动作每次都要 where + orderBy 过滤，越用越慢。
 * 20 条 ≈ 两三周的登录轨迹，足够回答「是不是换了台设备」。
 */
const MAX_SESSIONS = 20;

/**
 * 客户端可以自报「自己是哪种端」的**白名单 token**。
 *
 * 为什么是白名单而不是自由文本：客户端能传任意字符串，
 * 不设闸就等于开了一个「往数据库里塞任意文本」的口子，
 * 而这个集合本该只描述「哪种端」，不该承载任何可标识到人/设备的内容。
 * 白名单外的值一律丢弃，退回按端推导（见 sanitizeDeviceHint）。
 */
const DEVICE_HINTS = ['weapp', 'h5', 'web', 'miniapp', 'weapp-devtools'];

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

/**
 * 身份标识脱敏：口径与 cloudfunctions/<fn>/maskId.js **逐字一致**（首尾各留 4 位）。
 *
 * 为什么照抄那个口径：仓库里已有的脱敏实现就在 maskId.js，
 * 日志、告警、跨函数透传都用它 —— 同一个标识在不同地方脱敏成不同形状，
 * 反而会让人以为「这两串不是同一个人」。
 */
function maskId(id) {
  const s = id == null ? '' : String(id);
  if (!s) return '';
  if (s.length <= 8) return '*'.repeat(s.length);
  return s.slice(0, 4) + '*'.repeat(s.length - 8) + s.slice(-4);
}

/**
 * 归属键：身份标识的 sha256 前 32 位。
 *
 * 为什么存哈希而不是原文：会话记录只需要回答「这几条是不是同一个人」，
 * 不需要原文；而原文一旦成列落库，它就变成一份**可被批量导出的身份清单**。
 * 服务端拿哈希做 where 过滤 ⇒ 客户端既拿不到、也传不了这个字段。
 */
function ownerKey(id) {
  return crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 32);
}

/**
 * 端标识归一：'weapp' | 'h5' | 'unknown'。
 *
 * 取值优先级（服务端能拿到的最可靠来源在前）：
 *   ① 客户端显式标识（event.TARO_ENV / event.platform）——
 *      仓库既有口径见 cloudfunctions/reportError/index.js（channel 取 event.TARO_ENV）；
 *      ⚠️ 当前 app 侧调 login 时**不带任何参数**（api.ts 不在本轮改动范围）⇒ 实测会落到 ③。
 *   ② 微信上下文 SOURCE（形如 'wx_client,scf'，见 pay-callback 的注释）⇒ weapp。
 *   ③ 有 APPID ⇒ weapp（微信侧调用）；否则 unknown。
 *
 * 取不到就是 unknown —— **不猜**：猜错会让用户以为「这条是网页版登录的」。
 */
function normalizePlatform(event, ctx) {
  const explicit = String(((event && (event.TARO_ENV || event.platform)) || '')).trim().toLowerCase();
  if (explicit === 'weapp' || explicit === 'h5') return explicit;
  if (explicit === 'web') return 'h5';
  const source = String((ctx && ctx.SOURCE) || '').toLowerCase();
  if (source.indexOf('wx_client') >= 0 || source.indexOf('wx_devtools') >= 0) return 'weapp';
  if (ctx && ctx.APPID) return 'weapp';
  return 'unknown';
}

/**
 * 设备描述归一：**只接受白名单里的端标识**，其余一律退回按端推导。
 *
 * 存的是 token（'weapp' / 'h5'）而不是「微信小程序」这种成品文案：
 * 成品文案有语言，登录时写死成中文 ⇒ 用户后来切英文，界面上会混排中文。
 * token 由**客户端的本地双语字典**翻译（见 src/data/loginSessions.ts），
 * 两边各自只存/只说一种语言。
 */
function sanitizeDeviceHint(raw, fallback) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase();
  if (s && DEVICE_HINTS.indexOf(s) >= 0) return s;
  return fallback;
}

exports.main = async (event) => {
  // 身份只认微信上下文：OPENID 直接从上下文**解构**（与其它云函数同款口径）。
  // 改前行为：`const ctx = cloud.getWXContext(); const OPENID = ctx.OPENID;`
  //   —— 语义完全等价（同样只认服务端上下文），但与全仓其它云函数的写法不一致：
  //   静态门禁 .tools/verify-prelaunch-fixes.js 的 E 组要求
  //   「OPENID 从 getWXContext() 解构出来 + 紧接着缺了就拒绝」，
  //   认不出 `const OPENID = ctx.OPENID` 这种写法 ⇒ 把一条**已经守住了**的要求判成假红（实测 85/1）。
  //   统一成解构写法即可（门禁不动、判据不放松）。
  const { OPENID } = cloud.getWXContext();
  // 取不到微信上下文就拒绝：否则会建出 openid 为 undefined 的「用户」，随后所有人的
  // 查询都命中这一条共享档案（昵称、订阅状态、偏好全部串在一起）。
  if (!OPENID) throw new Error('no openid');
  // 平台判定（normalizePlatform）还要用上下文里的 SOURCE / APPID ——
  // 它们不在上面的解构里（OPENID 是唯一的身份来源，单独一眼可辨）⇒ 这里再取一次上下文。
  // getWXContext() 是纯读（同一份上下文返回等价副本），取两次无副作用。
  const ctx = cloud.getWXContext();
  const action = String((event && event.action) || '').trim();
  // 只读自己的记录 / 清除自己的记录：**归属一律由服务端从上下文算**，
  // 客户端就算在 event 里塞了别人的身份参数也读不到、删不掉别人的数据。
  if (action === 'sessions') return listSessions(OPENID);
  if (action === 'clearSessions') return clearSessions(OPENID);
  const profile = await ensureProfile(OPENID);
  try {
    await recordSession(OPENID, ctx, event);
  } catch (err) {
    console.error('[login] record session failed:', err && (err.errMsg || err.message));
  }
  return profile;
};

/**
 * 建立/更新用户档案（改前行为不变，只是从 main 里抽出来，好让 main 能先做动作分发）。
 */
async function ensureProfile(OPENID) {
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
}

/**
 * 裁剪：只保留最近 MAX_SESSIONS 条，多出来的（最旧的）删掉。
 *
 * 为什么按 `at` 倒序取再截：会话记录里只有 ISO 时间串，没有自增序号，
 * 倒序取到的前 N 条就是最近的 N 条（ISO 串定长同格式 ⇒ 字典序 == 时间序）。
 *
 * ⚠️ 一次**扫**多少条：TRIM_SCAN_LIMIT（服务端 SDK 单次 get 的上限）。
 *   取少了会漏删（例：库里积压 25 条，只看 21 条就只能删掉 1 条，剩下的继续堆）。
 */
const TRIM_SCAN_LIMIT = 1000;

async function trimSessions(key) {
  const res = await db
    .collection(SESSION_COLLECTION)
    .where({ openidHash: key })
    .orderBy('at', 'desc')
    .limit(TRIM_SCAN_LIMIT)
    .get();
  const rows = (res && res.data) || [];
  if (rows.length <= MAX_SESSIONS) return 0;
  const stale = rows.slice(MAX_SESSIONS);
  for (const row of stale) {
    // ⚠️ 每次都重新取 collection 句柄：查询对象是有状态的，复用会带上上一条 where 条件。
    await db.collection(SESSION_COLLECTION).doc(row._id).remove();
  }
  return stale.length;
}

/**
 * 取**自己的**最近登录记录。
 *
 * ⚠️ 归属只认 getWXContext().OPENID —— 客户端即使在 event 里塞身份参数也**一律忽略**。
 * ⚠️ 返回给客户端的身份标识一律是**脱敏**形式（maskId），原文不出服务端。
 *
 * 读不到（集合还没在控制台建好）时**如实降级**：返回空列表 + degraded 标记，
 * 绝不返回「空列表但不标记」—— 那会让界面显示成「只有这一台设备登录过」。
 */
async function listSessions(OPENID) {
  const masked = maskId(OPENID);
  try {
    const res = await db
      .collection(SESSION_COLLECTION)
      .where({ openidHash: ownerKey(OPENID) })
      .orderBy('at', 'desc')
      .limit(MAX_SESSIONS)
      .get();
    const rows = (res && res.data) || [];
    return {
      sessions: rows.map((row) => ({
        sessionId: String((row && row.sessionId) || ''),
        at: String((row && row.at) || ''),
        platform: String((row && row.platform) || 'unknown'),
        deviceHint: String((row && row.deviceHint) || 'unknown'),
        openid: masked
      })),
      degraded: false,
      count: rows.length
    };
  } catch (err) {
    console.error('[login] list sessions failed:', err && (err.errMsg || err.message));
    return { sessions: [], degraded: true, reason: 'unavailable', count: 0 };
  }
}

/**
 * 清除**自己的**登录记录（「我的 → 最近登录 → 清除这些记录」）。
 *
 * ⚠️ 只按服务端算出的归属键删；客户端传来的任何身份参数**一律不读**。
 * ⚠️ 删不掉（集合不存在）时**如实降级**返回 degraded，不谎报「已清除」。
 */
async function clearSessions(OPENID) {
  try {
    const res = await db.collection(SESSION_COLLECTION).where({ openidHash: ownerKey(OPENID) }).get();
    const rows = (res && res.data) || [];
    let cleared = 0;
    for (const row of rows) {
      await db.collection(SESSION_COLLECTION).doc(row._id).remove();
      cleared += 1;
    }
    return { cleared, degraded: false };
  } catch (err) {
    console.error('[login] clear sessions failed:', err && (err.errMsg || err.message));
    return { cleared: 0, degraded: true, reason: 'unavailable' };
  }
}

/**
 * 写一条登录会话记录。
 *
 * 记录里只有这些（**一个位置类字段都没有**）：
 *   · openidHash —— 身份标识的哈希（**不存原文**）
 *   · at         —— 服务端时间（ISO 串）
 *   · platform   —— weapp / h5 / unknown
 *   · deviceHint —— 端描述（白名单 token）
 *   · sessionId  —— 随机 id
 *
 * ⚠️ **明确不写**：IP、精确位置、地理坐标、城市、省份、设备指纹。
 *   「异地登录」在这里**不靠地理位置判定** —— 个人产品的数据量与合规都不该做地理画像；
 *   唯一的判定口径是「**是不是新的一台设备 / 新的一次会话**」。
 * ⚠️ 写失败**不阻断登录**：集合还没在控制台建好时登录必须照常成功，
 *   但要留痕（console.error 在生产构建里不会被剔除）—— 静默失败会变成
 *   「功能看起来上线了，其实一条都没记」。
 */
async function recordSession(OPENID, ctx, event) {
  const platform = normalizePlatform(event, ctx);
  const deviceHint = sanitizeDeviceHint(event && event.deviceHint, platform);
  const sessionId = crypto.randomBytes(12).toString('hex');
  const sessionDoc = {
    openidHash: ownerKey(OPENID),
    at: new Date().toISOString(),
    platform: platform,
    deviceHint: deviceHint,
    sessionId: sessionId
  };
  await db.collection(SESSION_COLLECTION).add({ data: sessionDoc });
  await trimSessions(ownerKey(OPENID));
  return sessionDoc;
}
