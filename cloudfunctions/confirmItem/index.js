const cloud = require('wx-server-sdk');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

const FREE_COLLECTION_QUOTA = 50;

/**
 * 单次调用最多落库的条数上限（**产品决策**：默认 events ≤ 20、todos ≤ 20）
 *
 * 改前行为：events / todos 原样遍历，**没有任何长度上限** ⇒
 *   一次 callFunction 传 10^4 条 events 就产生 10^4 次**串行** db.add()，
 *   单次调用即可打爆数据库写配额（DoS），且函数会长时间不返回。
 *   对照同族口径：cloudfunctions/chat/index.js 有 MAX_APPLY_EVENTS = 20 / MAX_BATCH_EVENTS = 5。
 * 改后行为：超出部分**丢弃并在返回体里如实上报**（dropped / truncated），
 *   绝不「静默截断还告诉前端都存好了」——那和把失败伪装成成功是一类问题。
 */
const MAX_EVENTS = 20;
const MAX_TODOS = 20;

/**
 * 单字段长度上限。
 * 改前行为：title / summary / tags 有 slice，但 location / source / url **没有** ⇒
 *   同一条记录里三个字段可以无限长（口径不一致），也是「一条记录撑爆一条文档」的入口。
 * 改后行为：三个字段与 title / summary 一样有上限。
 */
const MAX_LOCATION_LEN = 100;
const MAX_SOURCE_LEN = 50;
const MAX_URL_LEN = 500;

/**
 * 读用户订阅态（**与 getUsage/index.js 同口径**）。
 *
 * 改前行为：收藏配额写死 FREE_COLLECTION_QUOTA = 50，**完全不看订阅态**；
 *   而 getUsage 返回的 collectionQuota 是 `isSubscribed ? -1 : 50`（订阅 = 不限次）
 *   ⇒ 付费用户照样卡在 50 条，「订阅解锁收藏」的承诺在服务端根本没兑现。
 * 改后行为：订阅档（subscribed 且未过期）**不限次**；读不到档案时按未订阅处理
 *   （fail-closed：宁可少给额度，也绝不因为一次读取失败就白送无限额度）。
 */
async function isSubscribedUser(openid) {
  try {
    const res = await db.collection('users').where({ openid }).limit(1).get();
    const user = res && res.data && res.data[0];
    return !!(user && user.subscribed && user.expiredAt && new Date(user.expiredAt) > new Date());
  } catch (err) {
    // 集合还不存在（全新环境）或临时故障 ⇒ 按未订阅处理，绝不因读失败而放行无限额度
    console.warn('[confirmItem] 读取订阅态失败，按未订阅处理:', err && (err.errCode || err.message));
    return false;
  }
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  // 取不到微信上下文就拒绝：本函数往 events / todos / items 三个集合写 openid，
  // openid 为 undefined 会让所有无上下文调用方的记录混在同一个桶里、并共用同一份配额。
  if (!OPENID) throw new Error('no openid');
  const { events = [], todos = [], collection } = event || {};
  const now = new Date().toISOString();
  let saved = 0;

  // ⚠️ 这里**故意不校验 startTime 的格式**，只要求它非空。理由（2026-10 实测确认）：
  //   本函数的两个调用方给出的时间形态并不统一 ——
  //   · src/pages/calendar/index.tsx:169 快速添加：`${selected} ${hm}`，严格 'YYYY-MM-DD HH:mm'；
  //   · src/pages/inbox/index.tsx:378 收件箱确认：`d.time || origin.startTime`，其中 d.time
  //     来自 extract 的 LLM 产出（契约见 src/services/cloudLlm.ts:377「只有日期没有具体时刻时，
  //     该时刻留空字符串」），且用户可在草稿卡里手改。
  //   下游 getBriefing 用 `startTime: _.gte(todayStr())` 做**字符串前缀比较**（'YYYY-MM-DD' 对
  //   'YYYY-MM-DD HH:mm' 天然按日期段优先），再用 new Date() 解析，日期串同样成立。
  //   若在此加严格正则，会把「日期只有天、没有时刻」以及用户手改的时间从"可能脏"直接变成
  //   "整批存不进去"（P1 回归）—— 收益不抵风险，故保持宽松、依赖上游契约。
  const validEvent = (e) => e && e.title && e.startTime;
  const validTodo = (t) => t && t.title;

  // 入参形状：events / todos 必须是数组。
  // 改前行为：直接 events.every(...)，传非数组会抛 TypeError（错误信息对调用方毫无意义）。
  if (!Array.isArray(events) || !Array.isArray(todos)) {
    throw new Error('invalid event/todo payload');
  }

  // 长度上限：先截断再校验（超限部分本来也不会入库）。
  const eventList = events.slice(0, MAX_EVENTS);
  const todoList = todos.slice(0, MAX_TODOS);
  const dropped = {
    events: Math.max(0, events.length - eventList.length),
    todos: Math.max(0, todos.length - todoList.length)
  };

  if (!eventList.every(validEvent) || !todoList.every(validTodo)) {
    throw new Error('invalid event/todo payload');
  }

  // 收藏配额预检必须放在**任何写入之前**。
  // 旧顺序是「先写 events/todos → 再查 items 配额 → 超限抛错」，于是配额超限时日程/待办已经
  // 入库而接口报错：用户看到「保存失败」重试一次，就多出一整套重复日程/待办（非原子写入）。
  const wantsCollection = !!(collection && collection.title && collection.summary);
  // 订阅档不限次（与 getUsage 同口径）：collectionQuota = isSubscribed ? -1 : 50
  if (wantsCollection && !(await isSubscribedUser(OPENID))) {
    const countRes = await db.collection('items').where({ openid: OPENID }).count();
    if (countRes.total >= FREE_COLLECTION_QUOTA) {
      throw new Error('collection quota exceeded, please subscribe');
    }
  }

  // 批量写：改前是**逐条串行** await db.collection(x).add(...)，
  //   20 条就是 20 次往返（10^4 条时是 10^4 次 ⇒ 打爆写配额）。
  //   改后一次 add({ data: [...] }) 落一整批（云数据库原生支持数组批量插入）。
  const eventDocs = eventList.map((evt) => ({
    openid: OPENID,
    title: String(evt.title).slice(0, 100),
    startTime: evt.startTime,
    endTime: evt.endTime || null,
    location: evt.location ? String(evt.location).slice(0, MAX_LOCATION_LEN) : null,
    source: evt.source ? String(evt.source).slice(0, MAX_SOURCE_LEN) : null,
    status: 'confirmed',
    createTime: now
  }));
  if (eventDocs.length > 0) {
    await db.collection('events').add({ data: eventDocs });
    saved += eventDocs.length;
  }

  const todoDocs = todoList.map((todo) => ({
    openid: OPENID,
    title: String(todo.title).slice(0, 100),
    dueDate: todo.dueDate || null,
    source: todo.source ? String(todo.source).slice(0, MAX_SOURCE_LEN) : null,
    status: 'confirmed',
    createTime: now
  }));
  if (todoDocs.length > 0) {
    await db.collection('todos').add({ data: todoDocs });
    saved += todoDocs.length;
  }

  if (wantsCollection) {
    await db.collection('items').add({
      data: {
        openid: OPENID,
        title: String(collection.title).slice(0, 100),
        summary: String(collection.summary).slice(0, 300),
        tags: Array.isArray(collection.tags) ? collection.tags.slice(0, 5).map(String) : [],
        url: collection.url ? String(collection.url).slice(0, MAX_URL_LEN) : null,
        sourceType: ['article', 'message', 'link'].includes(collection.sourceType)
          ? collection.sourceType
          : 'message',
        createTime: now
      }
    });
    saved += 1;
  }

  // 如实上报截断：前端能区分「全存下了」与「只存下了前 N 条」。
  // 成功路径不返回 degraded（成功就是成功），失败一律抛错，不存在「失败伪装成 0 条」。
  return {
    saved,
    truncated: dropped.events > 0 || dropped.todos > 0,
    dropped
  };
};
