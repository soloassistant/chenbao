const cloud = require('wx-server-sdk');
const maskId = require('./maskId');
// X3 推送偏好：纯逻辑（清洗 / 免打扰判定 / 模块与数量裁剪）独立成文件，便于门禁确定性验收。
const pushPrefs = require('./pushPrefs');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const _ = db.command;

function todayStr(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('sv-SE');
}

function greetingByHour(hour) {
  if (hour < 6) return '夜深了，先看看明天的安排';
  if (hour < 11) return '早上好，新的一天从晨报开始';
  if (hour < 14) return '中午好，下午的日程在这';
  if (hour < 18) return '下午好，别忘了待办清单';
  return '晚上好，为明天做好准备';
}

// ---------- 自适应信号（F21，前端 src/utils/adaptive.ts 的云函数内联版） ----------
// 云函数环境无 dayjs，用原生 Date 保持同一排序口径：mock 与真机晨报一致
const TRAVEL_KEYWORDS = /(机场|航班|飞机|高铁|火车|动车|出差|出发)/;
const URGENT_KEYWORDS = /(尽快|急|务必|今天必须|上午要)/;
const DEFAULT_EVENT_MINUTES = 60;

// ---------- 定时任务（runScheduled）----------
/** 定时任务并发度：纯串行会在几十个用户后撞上云函数超时，其后的人当天静默无晨报 */
const SCHEDULED_CONCURRENCY = 10;
/** 定时任务时间预算（毫秒）：留足余量主动退出，避免被云函数超时硬截断后无人知晓 */
const SCHEDULED_DEADLINE_MS = 15000;
/** 单次定时任务拉取的用户数上限。受 SCHEDULED_DEADLINE_MS 预算约束：1000 在 15s 预算下
 *  永远跑不完（超出部分会被明确计入 skipped，不再静默截断），属已知上限；
 *  真正规模化需要 fan-out/续跑，当前用户量下不引入那套复杂度。 */
const SCHEDULED_USER_BATCH_MAX = 1000;

/**
 * 订阅消息下发失败中「用户侧已不可达」的错误码 —— 这类失败**重试没有意义**：
 *  - 43101：用户拒收该模板 / 已取消订阅 / 可接收次数已耗尽（openid 维度）
 * 这类错误此前与「网络抖动、模板参数写错」混在一个 catch 里，后果有两个：
 *  ① 每天为同一个已拒收用户重复推送（对微信侧是无效调用，对本函数是白跑）；
 *  ② `failed` 计数被这类"用户主观选择"的失败灌满，掩盖了真正的故障（日志失真）。
 * 因此单独识别、单独计数、并把用户标记为不再接收。
 * 只收口 43101：43104/43107 等模板/参数类错误仍按普通失败处理，避免扩大改动面。
 */
const SUBSCRIBE_USER_GONE_ERR_CODES = new Set([43101]);
function isUserUnsubscribedErr(err) {
  if (!err) return false;
  const code = err.errCode != null ? err.errCode : err.errcode;
  if (code != null && SUBSCRIBE_USER_GONE_ERR_CODES.has(Number(code))) return true;
  // SDK 有的分支只给 errMsg 字符串，故仍需兜底匹配码值
  const msg = String(err.errMsg || err.message || '');
  return /(^|[^0-9])43101([^0-9]|$)/.test(msg);
}

function sameDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function computeAdaptive(events, todos) {
  const now = new Date();

  // 1) 日程爆满（≥4 项或总时长 ≥5h）→ 日程区前置
  const todayEvents = events.filter((e) => {
    const s = new Date(e.startTime);
    return !isNaN(s) && sameDay(s, now);
  });
  const busyMinutes = todayEvents.reduce((sum, e) => {
    let mins = DEFAULT_EVENT_MINUTES;
    if (e.endTime) {
      const diff = (new Date(e.endTime) - new Date(e.startTime)) / 60000;
      if (diff > 0) mins = diff;
    }
    return sum + mins;
  }, 0);
  const busyDay = todayEvents.length >= 4 || busyMinutes >= 300;

  // 2) 次日外地行程 → 提取目的地城市（情报切目的地天气）
  const tomorrow = new Date(now.getTime() + 86400000);
  const tripEvent = events.find((e) => {
    const s = new Date(e.startTime);
    if (isNaN(s) || !sameDay(s, tomorrow)) return false;
    return TRAVEL_KEYWORDS.test(`${e.title || ''} ${e.location || ''} ${e.source || ''}`);
  });
  let tripCity = null;
  if (tripEvent) {
    const text = `${tripEvent.title || ''} ${tripEvent.location || ''}`;
    const m = text.match(/(?:去|到|飞|抵达|前往)\s*([\u4e00-\u9fa5]{2,6})/);
    tripCity = m ? m[1] : (tripEvent.location || '').replace(/\s/g, '').slice(0, 6) || null;
  }

  // 3) 高优待办：今天 12:00 前到期或含紧急词，取最早一条
  const focus = todos
    .filter((t) => t.status !== 'done' && t.dueDate)
    .filter((t) => {
      const d = new Date(t.dueDate);
      return !isNaN(d) && sameDay(d, now) && (d.getHours() < 12 || URGENT_KEYWORDS.test(t.title || ''));
    })
    .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate))[0];

  return { busyDay, tripCity, focusTodo: focus ? focus.title : null, busyMinutes, todayCount: todayEvents.length };
}

// ---------- 本周复盘（P1-G，前端 src/utils/weeklyReview.ts 的云函数内联版） ----------
// 口径必须一致：与 src/utils/weeklyReview.ts 的 computeWeeklyReview 保持同一算法、同一停用词表、
// 同一窗口定义（now 当天 00:00 起往前共 7 天含今天，闭区间），任何一侧改动必须同步另一侧。
const ZH_STOP_CHARS = new Set(
  '的吗呢吧啊呀哦嘛了着过在和与及或也很就都还把被让给从到地对得之其这那有个不用里上中为以但等再又才'.split('')
);
const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'of', 'to', 'a', 'in', 'on', 'at', 'is', 'are', 'be', 'am',
  'with', 'my', 'me', 'it', 'this', 'that', 'by', 'from', 'or', 'as', 'will',
  'can', 'has', 'have', 'had', 'do', 'does', 'not', 'no', 'yes', 'ok', 'pm', 'am'
]);

function weeklyInWindow(dateStr, now) {
  if (!dateStr) return false;
  const d = new Date(String(dateStr).replace(' ', 'T'));
  if (isNaN(d.getTime())) return false;
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
  return d.getTime() >= start && d.getTime() <= end;
}

function weeklyExtractTokens(title) {
  if (!title) return [];
  const tokens = [];
  const zhRuns = String(title).match(/[\u4e00-\u9fa5]{2,}/g) || [];
  for (const run of zhRuns) {
    for (let i = 0; i + 2 <= run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      let stopped = false;
      for (const ch of bigram) {
        if (ZH_STOP_CHARS.has(ch)) {
          stopped = true;
          break;
        }
      }
      if (!stopped) tokens.push(bigram);
    }
  }
  const words = String(title).toLowerCase().match(/[a-z]{3,}/g) || [];
  for (const w of words) {
    if (!EN_STOPWORDS.has(w)) tokens.push(w);
  }
  return tokens;
}

/** 本周复盘统计：todosDone=窗口内 done 待办数（窗口锚点 dueDate||createTime）、eventCount=窗口内日程数（锚点 startTime）、
 *  keywords=窗口内 event/todo 标题合并计频 top5（中文 2 字滑窗 bigram / 英文小写整词 ≥3 字母，出现 ≥2 次才保留） */
function computeWeeklyReview(events, todos, now = new Date()) {
  const weekEvents = (events || []).filter((e) => weeklyInWindow(e && e.startTime, now));
  const weekTodos = (todos || []).filter((t) => weeklyInWindow(t && (t.dueDate || t.createTime), now));
  const todosDone = weekTodos.filter((t) => t.status === 'done').length;

  const freq = new Map();
  const bump = (token) => freq.set(token, (freq.get(token) || 0) + 1);
  weekEvents.forEach((e) => weeklyExtractTokens(e.title).forEach(bump));
  weekTodos.forEach((t) => weeklyExtractTokens(t.title).forEach(bump));

  const keywords = Array.from(freq.entries())
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1]) // 稳定排序：同频保持首次出现序
    .slice(0, 5)
    .map(([word]) => word);

  return { todosDone, eventCount: weekEvents.length, keywords };
}

// ---------- 收尾冷知识（X7）+ 周末轻量版（X6） ----------
// 冷知识池：无害的科技/生活冷知识。选取必须**确定性**（日期 % 池长度），同一天缓存与重拉结果一致；
// 口径与前端 src/data/getBriefing.ts 完全一致（dateStr 去掉 '-' 后的数字 % 池长度），任何一侧改动必须同步另一侧。
const TRIVIA_POOL = [
  '蜂蜜是极少数几乎不会变质的食物之一，考古学家曾在古墓中发现三千年前仍可食用的蜂蜜。',
  '章鱼有三颗心脏，其中两颗负责给鳃供血，一颗负责全身循环。',
  '香蕉在植物学上属于浆果，而草莓反而不是。',
  '闪电通道的温度可达约三万摄氏度，接近太阳表面温度的五倍。',
  '人类大脑约六成由脂肪构成，是体内脂肪比例最高的器官之一。',
  '蜂鸟是唯一能倒着飞的鸟类。',
  '猫的鼻纹和人类指纹一样，独一无二。',
  '长颈鹿的脖子虽然很长，但颈椎只有七块，和人类一样多。',
  '咖啡豆其实是咖啡树的种子，植物学上并不属于豆类。',
  '微波炉的发明灵感，来自工程师口袋里被雷达设备融化的巧克力。',
  '骆驼的驼峰里储存的是脂肪，而不是水。',
  '打喷嚏时的气流速度可以超过每小时一百五十公里。',
  '北极熊的皮肤其实是黑色的，毛发是透明中空的。',
  '太空没有大气散射，宇航员看到的太空背景是纯黑色的，即使身处「白天」。',
  '世界上最短的商用机场跑道位于加勒比海的萨巴岛，只有约四百米。',
  '鸵鸟的眼睛比它的大脑还大。'
];

/** 确定性选取当日冷知识：日期数字 % 池长度（不用随机数，同日恒定） */
function pickTrivia(dateStr) {
  const n = Number(String(dateStr).replace(/-/g, '')) || 0;
  return TRIVIA_POOL[n % TRIVIA_POOL.length];
}

/** X6 周末轻量版：周六/周日生成时标记 weekendEdition（工作日缺省不标记） */
function isWeekendToday() {
  const dow = new Date().getDay();
  return dow === 0 || dow === 6;
}

/**
 * X6 周末资讯减量：条数减半（min 2 条）。
 * 只在周末标记存在时调用；条目本身 ≤2 条或减半后不足 2 条时保持原样（不少于 2 条语义）。
 */
function trimIntelForWeekend(intel) {
  if (!intel || !Array.isArray(intel.intelItems)) return intel;
  const n = intel.intelItems.length;
  if (n <= 2) return intel;
  const keep = Math.max(2, Math.floor(n / 2));
  if (keep >= n) return intel;
  return { ...intel, intelItems: intel.intelItems.slice(0, keep) };
}

// ---------- 降价提醒（P-01）----------
// 零 API 成本：不主动抓价，只在「晨报生成时」读 shopping 集合里已有的价格记录做比对。
// 算法与前端 src/utils/price.ts 的 evaluatePriceAlerts 保持一致（云函数无 dayjs，纯原生实现）。
// 命中条件：最低记录价 <= 心理价位，且与 lastNotifiedPrice 不同（同价位不重复提醒）。
function evaluatePriceAlerts(items) {
  const alerts = [];
  for (const item of items || []) {
    const target = Number(item && item.targetPrice);
    if (!isFinite(target) || target <= 0) continue;

    const prices = Array.isArray(item.prices) ? item.prices : [];
    let lowest = null;
    for (const record of prices) {
      const price = Number(record && record.price);
      if (!isFinite(price) || price <= 0) continue;
      if (!lowest || price < lowest.price) {
        lowest = { platform: (record && record.platform) || '', price };
      }
    }
    if (!lowest || lowest.price > target) continue;

    const last = Number(item.lastNotifiedPrice);
    if (isFinite(last) && last === lowest.price) continue; // 同价位不重复提醒

    alerts.push({
      itemId: item.id,
      name: item.name || '',
      price: lowest.price,
      targetPrice: target,
      platform: lowest.platform
    });
  }
  return alerts;
}

/** 读购物清单并比对心理价位；命中后写回 lastNotifiedPrice 保证同一价位只提醒一次。任何失败降级为空数组 */
async function collectPriceAlerts(openid) {
  try {
    const res = await db.collection('shopping').where({ openid }).limit(50).get();
    const items = (res.data || []).map((d) => ({
      id: d._id,
      name: d.name || '',
      targetPrice: d.targetPrice,
      prices: Array.isArray(d.prices) ? d.prices : [],
      lastNotifiedPrice: d.lastNotifiedPrice
    }));
    const alerts = evaluatePriceAlerts(items);
    for (const alert of alerts) {
      await db
        .collection('shopping')
        .doc(alert.itemId)
        .update({ data: { lastNotifiedPrice: alert.price } })
        .catch(() => {});
    }
    return alerts;
  } catch (err) {
    console.warn('[getBriefing] collectPriceAlerts failed:', err && (err.errMsg || err.message));
    return [];
  }
}

/**
 * 降价提醒订阅消息推送（P-01）。
 * 模板 ID 走环境变量 PRICE_ALERT_TEMPLATE_ID：**读不到（未配置）直接跳过**，
 * 只在晨报内展示；任何异常只 warn，绝不阻断晨报生成。
 *
 * @param openid 收件人
 * @param alerts 命中的降价提醒
 * @param authorized 用户是否授权过**降价提醒模板**（users.priceAlertAccepted）。
 *   ⚠️ 微信一次性订阅逐模板授权：没授权就推 ⇒ 必然 43101，且会白白消耗掉
 *   用户仅有的那次下发机会（授权是「一次机会」，用掉就没了）。
 *   传 false 时直接不发 —— 提醒仍会出现在晨报里（P-01 允许的降级形态）。
 */
async function pushPriceAlert(openid, alerts, authorized) {
  const templateId = process.env.PRICE_ALERT_TEMPLATE_ID;
  if (!templateId || !Array.isArray(alerts) || alerts.length === 0) return 0;
  if (authorized !== true) return 0;
  let sent = 0;
  for (const alert of alerts) {
    try {
      await cloud.openapi.subscribeMessage.send({
        touser: openid,
        templateId,
        page: 'pages/shopping/index',
        data: {
          thing1: { value: String(alert.name).slice(0, 20) },
          amount2: { value: String(alert.price) },
          thing3: { value: String(alert.targetPrice) }
        }
      });
      sent += 1;
    } catch (err) {
      if (isUserUnsubscribedErr(err)) {
        // 43101：该用户已拒收/次数耗尽 → 同一次调用里后续告警同样发不出去，直接停止重试。
        // 注意：这里**不**改用户的 subscribeAccepted —— 那是「晨报模板」的授权标记，
        // 降价提醒走的是另一个模板（PRICE_ALERT_TEMPLATE_ID），两者授权互相独立。
        console.warn('[getBriefing] price alert skipped: user unsubscribed (43101)');
        break;
      }
      console.warn('[getBriefing] price alert push failed:', err && (err.errMsg || err.message));
    }
  }
  return sent;
}

/**
 * 读用户档案里的「降价提醒模板授权」标记。
 * 只在**确实有降价提醒要推**时才查（没有提醒就一次查询都不发），
 * 避免给晨报主链路凭空加一次 RTT。查失败按「未授权」处理（不发推送，不影响晨报）。
 */
async function readPriceAlertAuthorized(openid) {
  try {
    const res = await db.collection('users').where({ openid }).limit(1).get();
    const doc = (res && res.data && res.data[0]) || null;
    return !!(doc && doc.priceAlertAccepted === true);
  } catch (err) {
    console.warn('[getBriefing] read priceAlertAccepted failed:', err && (err.errMsg || err.message));
    return false;
  }
}

/**
 * 追加「今日情报」（webSearch 云函数：天气 + 偏好排序 RSS；订阅档再走 LLM 提炼）。
 * 免费/订阅用户都会拿到情报 —— 档位由 webSearch 内部判定，免费档零 LLM 成本。
 * tripCity：次日外地行程目的地（adaptive 计算），透传 webSearch 切目的地天气。
 * city：用户设置的城市（客户端随请求带来）。为什么不由服务端读：小程序端只存本机
 *   storage，云函数读不到 H5 那边的 user_kv；不传的话没有行程就永远是北京。
 * 懒加载策略：不在定时触发器里调 LLM（逐用户串行会超 cron 时长），而是用户首次
 * 打开晨报时补充并落库，之后直接随缓存晨报返回；任何失败降级为 null，不阻塞晨报。
 */
async function attachIntel(openid, tripCity, city) {
  try {
    // S-1 安全修复（2026-10-12）：webSearch 不再接受客户端自传的 openid，服务端代传必须
    // 携带 INTERNAL_CALL_TOKEN。该变量需在 getBriefing 与 webSearch **两个云函数的环境变量里
    // 配成同一个值**；未配置时 webSearch 会拒掉本调用（返回 no openid），此处显式告警。
    const token = process.env.INTERNAL_CALL_TOKEN;
    if (!token) {
      console.error('[getBriefing] INTERNAL_CALL_TOKEN 未配置，attachIntel 会被 webSearch 拒绝 —— 请在两个云函数的环境变量中配置同一个值');
    }
    const res = await cloud.callFunction({
      name: 'webSearch',
      data: {
        action: 'briefing',
        openid,
        tripCity: tripCity || undefined,
        city: city || undefined,
        __internalToken: token
      }
    });
    const payload = res && res.result;
    if (payload && payload.code === 0 && payload.data) return payload.data;
    console.warn('[getBriefing] attachIntel bad payload:', payload && payload.message);
    return null;
  } catch (err) {
    console.warn('[getBriefing] attachIntel failed:', err && (err.errMsg || err.message));
    return null;
  }
}

/** 城市名清洗：去控制字符、trim、截断 12 字（与 webSearch 的 sanitizeCity 同口径）。
 *  `event.city` 是客户端入参，必须收敛长度 —— 它会被写进 briefings 的天气缓存。 */
function sanitizeCity(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 12);
}

/** 城市名比对：去掉行政区后缀再比。
 *  geocoding 可能返回「北京市」而用户在偏好里存的是「北京」——
 *  严格相等会让每次打开都误判成「城市变了」，白刷一次天气。 */
function sameCity(a, b) {
  const norm = (s) => String(s || '').trim().replace(/[市省县区]$/, '');
  if (!norm(a) || !norm(b)) return false;
  return norm(a) === norm(b);
}

/**
 * 城市变更后刷新当天晨报里的天气（2026-12-03）。
 *
 * 为什么需要：briefings 按 date 存一整天，天气是**生成那一刻**的快照。用户在偏好里改了
 * 城市，当天再打开还是旧城市的天气 —— 用户会以为设置没生效。
 * 只调 webSearch 的 `action=weather`：不重抓 RSS、不花 LLM 额度。
 * 取不到新天气时**保留旧值**（有数据总比清空好），但绝不静默换成北京。
 */
async function refreshWeatherIfCityChanged(openid, doc, tripCity, city) {
  const expected = String(tripCity || city || '').trim();
  if (!expected || !doc || !doc.intel) return doc;
  const current = doc.intel.weather && doc.intel.weather.city;
  if (sameCity(current, expected)) return doc;
  try {
    const res = await cloud.callFunction({
      name: 'webSearch',
      data: {
        action: 'weather',
        openid,
        city: expected,
        tripCity: tripCity || undefined,
        __internalToken: process.env.INTERNAL_CALL_TOKEN
      }
    });
    const payload = res && res.result;
    const weather = payload && payload.code === 0 && payload.data && payload.data.weather;
    if (!weather) {
      console.warn('[getBriefing] 城市已变更但天气刷新为空，保留旧天气:', expected);
      return doc;
    }
    doc.intel.weather = weather;
    await db
      .collection('briefings')
      .doc(doc._id)
      .update({ data: { intel: doc.intel } })
      .catch(() => {});
    return doc;
  } catch (err) {
    console.warn('[getBriefing] weather refresh failed:', err && (err.errMsg || err.message));
    return doc;
  }
}

/** 情报是否有可展示内容（空情报不落库，否则「资讯源临时全挂」会被缓存一整天） */
function hasIntelContent(intel) {
  if (!intel) return false;
  const n = Array.isArray(intel.intelItems) ? intel.intelItems.length : 0;
  return n > 0 || !!intel.weather;
}

/**
 * X3：读该用户的推送偏好（user_prefs 集合；chat 云函数的 savePrefs 按 openid upsert 到那里）。
 *
 * ★ 改前行为：偏好**只存不用** —— chat 云函数把 dndStart/dndEnd/weekendQuiet/pushFreq/modules
 *   写进 user_prefs，但本文件从头到尾没读过这个集合 ⇒ 用户在「我的 → 推送设置」里改的
 *   免打扰时段、周末免打扰、数量三档、模块开关全是装饰（前端也只拿它们显示状态，从不裁剪）。
 * ★ 改后行为：定时推送据此决定「推不推」，晨报载荷据此决定「推什么」。
 * ★ 读不到 / 无记录 / 脏数据 ⇒ 返回 null（= 用户没设置过 ⇒ 保持改前行为，不替他猜默认值）。
 */
async function readUserPrefs(openid) {
  try {
    const res = await db.collection(pushPrefs.PREFS_COLLECTION).where({ openid }).limit(1).get();
    const row = res && res.data && res.data[0];
    if (!row) return null;
    return pushPrefs.sanitizeServerPrefs(row);
  } catch (err) {
    console.warn('[getBriefing] readUserPrefs failed:', err && (err.errMsg || err.message));
    return null;
  }
}

/** 聚合某用户的晨报数据 */
async function aggregate(openid, prefs) {
  // 三次查询互不依赖：并发发出，省掉 2 个串行 RTT
  // （定时路径上百用户、以及用户首次打开晨报，都走这里）
  // 查询条件/排序/limit 与改动前逐字一致；任一 reject 行为与原串行一致，由上层统一处理
  const [eventsRes, todosRes, itemsRes] = await Promise.all([
    db
      .collection('events')
      .where({ openid, status: 'confirmed', startTime: _.gte(todayStr()) })
      .orderBy('startTime', 'asc')
      .limit(20)
      .get(),
    db
      .collection('todos')
      .where({ openid, status: 'confirmed' })
      .orderBy('dueDate', 'asc')
      .limit(20)
      .get(),
    db
      .collection('items')
      .where({ openid, createTime: _.gte(new Date(Date.now() - 86400000).toISOString()) })
      .orderBy('createTime', 'desc')
      .limit(5)
      .get()
  ]);

  const hour = new Date().getHours();
  const adaptive = computeAdaptive(eventsRes.data, todosRes.data);

  // 自适应开场（F21）：爆满日强调日程前置；有高优待办先点名
  let greeting = greetingByHour(hour);
  if (adaptive.busyDay) greeting = '今天日程很满，先看日程再逐项推进';
  else if (adaptive.focusTodo) greeting = `先办「${adaptive.focusTodo}」，其他从容推进`;

  // P-01 时机②：晨报生成时比对心理价位（复用已有价格记录，零 API 成本）
  const priceAlerts = await collectPriceAlerts(openid);

  // P1-G 本周复盘：过去 7 天 events/todos 查询（events 只取 confirmed 与主查询同口径；
  // todos 不能限 status——completed 态是 'done'，主查询只查 confirmed 会漏掉已完成项）。
  // 失败不阻塞晨报（v1.3 原则）：降级为不返回 weeklyReview 字段，前端整卡不渲染。
  let weeklyReview;
  try {
    const [weekEventsRes, weekTodosRes] = await Promise.all([
      db
        .collection('events')
        .where({ openid, status: 'confirmed', startTime: _.gte(todayStr(-6)) })
        .limit(100)
        .get(),
      db.collection('todos').where({ openid }).limit(100).get()
    ]);
    weeklyReview = computeWeeklyReview(weekEventsRes.data, weekTodosRes.data);
  } catch (err) {
    console.warn('[getBriefing] weeklyReview failed:', err && (err.errMsg || err.message));
  }

  // X6 周末轻量版 + X7 冷知识：工作日不标记 weekendEdition（缺省），trivia 按日期确定性选取
  const weekendEdition = isWeekendToday();

  const briefing = {
    date: todayStr(),
    greeting,
    events: eventsRes.data,
    todos: todosRes.data,
    digest: itemsRes.data.map((it) => `《${it.title}》：${it.summary}`),
    read: false,
    adaptive,
    priceAlerts,
    trivia: pickTrivia(todayStr()),
    ...(weekendEdition ? { weekendEdition: true } : {}),
    ...(weeklyReview ? { weeklyReview } : {})
  };
  // X3：模块开关在服务端生效 —— 关掉的模块不进晨报（前端拿到的就是裁剪后的载荷）。
  //   待办是独立模块（UI 上没有它的开关）⇒ 不受 modules.events 影响。
  return pushPrefs.applyBriefingModules(briefing, prefs);
}

/**
 * P1a：定时推送尊重每位用户的 briefingTime（此前硬编码 7:30，briefingTime 形同虚设）。
 * WeChat 定时触发器只能离散配置，故按小时分桶触发（config.json 里 brief05~brief09 各在
 * 对应整点的 :30 触发），再在这里按用户 briefingTime 的小时分流：落在 [5,9] 的用户仅当
 * 触发器小时 == 该小时才推送；不在支持区间或缺失 → 回落默认 7:30（由 brief07 触发）。
 * 这样既让每位用户在自己设定的时刻附近收到晨报，又把单触发器要处理的用户量拆薄，
 * 反而更不容易撞上 SCHEDULED_DEADLINE_MS 预算。
 */
const SUPPORTED_BRIEF_HOURS = [5, 6, 7, 8, 9];

/** 从触发器事件解析「当前触发的是哪个整点」：优先触发器名（brief07→7），其次 cron 第三段，
 *  最后兜底云函数运行环境当前小时。三档兜底保证即便事件字段缺失也不会把整批人漏发或错发。 */
function resolveTriggerHour(event) {
  const name = (event && event.TriggerName) || '';
  const m = name.match(/(\d{1,2})$/);
  if (m) {
    const h = parseInt(m[1], 10);
    if (h >= 0 && h <= 23) return h;
  }
  const cron = event && event.Cron;
  if (cron) {
    const parts = String(cron).trim().split(/\s+/);
    if (parts.length >= 3) {
      const h = parseInt(parts[2], 10);
      if (!isNaN(h)) return h;
    }
  }
  return new Date().getHours();
}

/** 用户应被推送的整点：取 briefingTime 的小时，不在支持区间则回落 7（默认 7:30）。 */
function resolveUserHour(briefingTime) {
  const hh = parseInt(String(briefingTime || '').trim().split(':')[0], 10);
  if (SUPPORTED_BRIEF_HOURS.includes(hh)) return hh;
  return 7;
}

/**
 * 定时路径的**可信来源校验**（口径照抄 closeOrder 的 assertTrustedInvocation，G22）。
 *
 * 改前行为：定时路径对任何入参开放 —— exports.main 第一行就按 event.Type/event.TriggerName
 *          分流（见 runScheduled 的注释），且判定发生在 getWXContext() 之前 ⇒ 调用方自己说了算。
 * 改后行为：只认**服务端可信上下文**（getWXContext 的结果，调用方伪造不了）：
 *   ① SOURCE === 'wx_client' ⇒ 客户端 callFunction，一律拒绝；
 *   ② 带 OPENID ⇒ 带终端用户身份的调用，一律拒绝。
 * 两条同时满足才算可信来源（定时器触发 / 云函数内部调用）。
 */
function isTrustedTimerContext(ctx) {
  const source = String((ctx && ctx.SOURCE) || '');
  if (source === 'wx_client') return false;
  if (ctx && ctx.OPENID) return false;
  return true;
}

/**
 * 「这次调用带的是不是定时触发器事件」。
 *
 * ⚠️ 这个判定**只**用来选「推几点那一桶」（resolveTriggerHour），**不**用来决定
 * 「能不能走定时路径」——那件事由 isTrustedTimerContext 说了算。
 * 改前行为：它与 `return runScheduled(event)` 写在同一行，等于「入参决定走哪条路」。
 */
function isTimerEvent(event) {
  if (!event || typeof event !== 'object') return false;
  return event.Type === 'Timer' || !!event.TriggerName;
}

/**
 * 「今天的这份晨报是否已经推送过」。
 * 读 briefings.pushedAt —— 由 markPushed 在**订阅消息下发成功后**写入。
 * 改前行为：briefings 文档里根本没有推送标记 ⇒ 定时任务每跑一次都可能重复下发，
 *          而一次性订阅次数被耗尽后微信回 43101（见 43101 分支的注释）。
 */
function isPushedToday(briefing) {
  if (!briefing || !briefing.pushedAt) return false;
  const d = new Date(briefing.pushedAt);
  if (isNaN(d.getTime())) return false;
  return d.toLocaleDateString('sv-SE') === todayStr();
}

/**
 * 记「今天已推送」。写失败只告警不抛：漏记的最坏后果是下次重跑多发一条，
 * 不能因此把整个用户的处理算成失败。
 */
async function markPushed(briefingId) {
  if (!briefingId) return;
  try {
    await db
      .collection('briefings')
      .doc(briefingId)
      .update({ data: { pushedAt: new Date().toISOString() } });
  } catch (e) {
    console.warn('[getBriefing.scheduled] mark pushedAt failed:', e && (e.errMsg || e.message));
  }
}

/**
 * 定时批量晨报 + 订阅消息推送。
 *
 * ★ 准入（2026-11-29 P0 修复）：本函数**只**允许服务端/触发器调用，调用方不能自己选。
 *   改前行为：exports.main 第一行就是
 *       if (event.Type === 'Timer' || event.TriggerName) return runScheduled(event);
 *   判定完全由**调用方入参**决定，且发生在 getWXContext() 之前 ⇒ 任何小程序用户只要
 *       wx.cloud.callFunction({ name:'getBriefing', data:{ TriggerName:'brief07' } })
 *   就能进来干四件事：① 读全量 users（limit 1000）；② 按 triggerHour 逐桶命中全部用户；
 *   ③ 给每个 subscribeAccepted 用户下发订阅消息（**无去重**，当天已收过的会再收一条 ⇒ 平台回 43101）；
 *   ④ 把 {scanned,total,...} 规模信息回给调用方（用户规模与活跃分布可被枚举）。
 *   改后行为：
 *     ① 准入只看**服务端可信上下文**（getWXContext 的结果，调用方伪造不了）：
 *        SOURCE === 'wx_client' 拒绝；带 OPENID 拒绝（见 isTrustedTimerContext）。
 *     ② 下发去重：briefings 文档记 pushedAt，当天已推送过的用户直接跳过。
 *     ③ 43101 一律**不改** subscribeAccepted（那是客户端授权位，只由用户点「允许」时写）。
 *     ④ 对外返回体不含规模数字（scanned/total 只进日志行）。
 *
 * @param {object} event 触发器事件（只决定「推几点那一桶」，不再决定「能不能进定时路径」）
 * @param {object} [options]
 * @param {boolean} [options.includeScale] 是否把规模数字（scanned/total）放进返回体。
 *   仅供**旧触发器兼容分支**用（控制台 handler 还没从 main 改成 scheduled 时，exports.main
 *   走的那条路）；规范入口 exports.scheduled 不传这个开关，返回体里没有规模数字。
 */
async function runScheduled(event, options = {}) {
  const templateId = process.env.SUBSCRIBE_TEMPLATE_ID;
  const startedAt = Date.now();
  const usersRes = await db.collection('users').limit(SCHEDULED_USER_BATCH_MAX).get();
  const allUsers = (usersRes && usersRes.data) || [];
  // P1a：按当前触发整点分流，只保留本小时应推送的用户；统计口径也只算这批人，
  // scanned 记录全量以便核对被分桶到其他时段的用户数。
  const triggerHour = resolveTriggerHour(event);
  const users = allUsers.filter((u) => resolveUserHour(u.briefingTime) === triggerHour);
  const total = users.length;
  let ok = 0;
  // 真正送达数：ok 只代表「处理完」，不等于发出去（2026-12-03 审计 S1）
  let delivered = 0;
  let noTemplate = 0;
  let notAccepted = 0;
  let failed = 0;
  let skipped = 0;
  // 用户主动不可达（43101）单独计数：既不算成功也不算失败，必须与真故障分开看。
  let unsubscribed = 0;
  // 当天已推送过、被去重跳过的用户数：与「预算耗尽跳过」分开统计，
  // 运维一眼能分辨「没人收到」和「收到了、只是没重复发」。
  let alreadyPushed = 0;
  // X3 免打扰命中（免打扰时段 / 周末免打扰）：**不是失败**，是用户主动要求别打扰。
  //   单独计数，否则会被误读成「推送链路坏了」。
  let quiet = 0;

  /**
   * 处理单个用户：**先查重再聚合** —— 今日晨报已生成的用户（如当天已打开过）直接复用，
   * 不再白跑 aggregate() 的 3~4 次查询。单个用户失败只 warn，不影响他人。
   */
  const processOne = async (user) => {
    if (Date.now() - startedAt >= SCHEDULED_DEADLINE_MS) {
      skipped += 1; // 预算耗尽：明确记为跳过，不做半截工作
      return;
    }
    try {
      const dup = await db
        .collection('briefings')
        .where({ openid: user.openid, date: todayStr() })
        .limit(1)
        .get();
      // X3：读该用户的推送偏好（无记录 ⇒ null ⇒ 保持改前行为）
      const prefs = await readUserPrefs(user.openid);
      let briefing;
      let briefingId = '';
      if (dup.data.length === 0) {
        briefing = await aggregate(user.openid, prefs);
        const added = await db.collection('briefings').add({ data: { openid: user.openid, ...briefing } });
        briefingId = (added && added._id) || '';
        // 降价提醒推送：模板 ID 未配置时 pushPriceAlert 内部直接跳过，不影响主流程。
        // 只推给授权过**降价提醒模板**的用户（授权是「一次机会」，推错人＝浪费）。
        await pushPriceAlert(user.openid, briefing.priceAlerts, user.priceAlertAccepted === true);
      } else {
        briefing = dup.data[0]; // 已存在：直接复用，含 events/todos，够发订阅消息
        briefingId = briefing._id || '';
      }
      // ★ 去重：当天已经推送过的用户直接跳过，不重复下发。
      //   改前行为：这里没有任何推送标记 ⇒ 定时任务重跑一次（控制台手点、失败重试、并发）
      //   就会给同一个人多发一条订阅消息；一次性订阅次数被耗尽后微信回 43101，
      //   于是「当天已经收过推送的用户」反而被判成「拒收」，晨报推送随后被静默关掉。
      if (isPushedToday(briefing)) {
        alreadyPushed += 1;
        return;
      }
      // ★ X3 免打扰：处于免打扰时段或开了周末免打扰 ⇒ **不下发订阅消息**。
      //   改前行为：dndStart/dndEnd/weekendQuiet 只存不用 ⇒ 用户设的免打扰完全无效。
      //   改后行为：
      //     ① 晨报**照常生成并落库**（用户打开 App 仍看得到完整晨报 —— 免打扰是「别弹我」，
      //        不是「别给我」）；
      //     ② 不写 pushedAt —— 当天若在非免打扰时段重跑（控制台手点 / 失败重试）仍可补推；
      //     ③ 单独计数 quiet，不混进 failed（不是故障）。
      if (pushPrefs.isPushQuiet(prefs, new Date())) {
        quiet += 1;
        return;
      }
      if (!templateId) {
        noTemplate += 1;
        if (!warnedNoTemplate) {
          console.warn('[getBriefing.scheduled] SUBSCRIBE_TEMPLATE_ID 未配置，本次跳过全部推送');
          warnedNoTemplate = true;
        }
      } else if (!user.subscribeAccepted) {
        // 未授权不是失败，但必须计数；否则日志会把「零送达」写成健康
        notAccepted += 1;
      } else {
        try {
          await cloud.openapi.subscribeMessage.send({
            touser: user.openid,
            templateId,
            page: 'pages/briefing/index',
            data: {
              thing1: { value: pushPrefs.pushSummaryText(briefing, prefs) },
              time2: { value: user.briefingTime || '07:30' }
            }
          });
          delivered += 1;
          // 推送成功才记 pushedAt：下发失败的用户下次重跑还能补推
          await markPushed(briefingId);
        } catch (sendErr) {
          if (!isUserUnsubscribedErr(sendErr)) throw sendErr; // 真故障：交给外层 catch 计入 failed
          // 43101：用户已拒收/次数耗尽。晨报**已经生成并落库**，下发只是做不到 ——
          // 所以不能算这个用户失败，要从 failed 口径里摘出来。
          // ★ 改前行为：这里把 users.subscribeAccepted 写成 false ⇒ 用户的晨报推送被**静默永久关闭**
          //   （用户完全无感知；而客户端只在自己点「允许」时才会把这个字段置回 true，
          //    等于用户再也收不到晨报 —— 这是本次 P0 里最阴的一条）。
          //   改后行为：**不碰 subscribeAccepted**（那是客户端的授权位）。
          //   代价：已拒收用户每天多一次无效下发尝试（每天 1 次，可接受）；
          //   收益：不会因为一次多余的推送就把用户的晨报永久关掉。
          unsubscribed += 1;
          console.warn('[getBriefing.scheduled] 43101：用户侧已拒收或次数耗尽，跳过本用户（不改 subscribeAccepted）');
        }
      }
      ok += 1;
    } catch (err) {
      failed += 1;
      // errMsg 是微信 SDK 错误的字段，普通 Error 没有 —— 两者都要取，否则失败原因恒为 undefined
      console.error('[getBriefing.scheduled] user failed:', maskId(user.openid), err && (err.errMsg || err.message));
    }
  };

  // 分片并发：每批 SCHEDULED_CONCURRENCY 个并行，批次间串行推进；
  // 不一次性 Promise.all 全部用户（会打爆数据库连接与内存）。
  // 每批开始前与每个用户处理前都检查时间预算，超预算则明确跳过剩余用户并计数。
  for (let i = 0; i < users.length; i += SCHEDULED_CONCURRENCY) {
    if (Date.now() - startedAt >= SCHEDULED_DEADLINE_MS) {
      skipped += users.length - i;
      break;
    }
    await Promise.all(users.slice(i, i + SCHEDULED_CONCURRENCY).map(processOne));
  }

  const elapsedMs = Date.now() - startedAt;
  // ★ 对外返回体：**不含规模数字**。
  //   改前行为：返回 { scanned, total, ... }，而改前任何小程序用户都能触发定时路径并读到它
  //   ⇒ 用户规模与活跃分布可被枚举。规模数字现在只进日志行（运维在云函数日志里看得到）。
  const summary = { triggerHour, ok, delivered, noTemplate, notAccepted, failed, skipped, unsubscribed, alreadyPushed, quiet, elapsedMs };
  const scale = { scanned: allUsers.length, total };
  // 有声：此前无返回值、无汇总日志，超时/失败完全静默（不报错、不崩溃，只是无声少给了一些人）
  const line = `[getBriefing.scheduled] triggerHour=${triggerHour} scanned=${scale.scanned} total=${scale.total} ok=${ok} delivered=${delivered} noTemplate=${noTemplate} notAccepted=${notAccepted} failed=${failed} skipped=${skipped} unsubscribed=${unsubscribed} alreadyPushed=${alreadyPushed} quiet=${quiet} elapsedMs=${elapsedMs}`;
  // ★ 2026-12-03（推送审计 S1/S3）：ok 只代表「该用户被处理完」，不代表送达。
  //   单独记 delivered / noTemplate / notAccepted，并把「有用户但零送达」「窗口内无用户」
  //   打成 error/warn —— 否则 ok=1 failed=0 会把零送达伪装成健康。
  if (total === 0) console.warn(`${line} no-users-in-window`);
  else if (failed > 0 || skipped > 0 || delivered === 0) console.error(`${line} zero-delivery`);
  else console.log(line);
  // 旧触发器兼容（控制台 handler 还是 main 时，exports.main 的兼容分支走这里）：
  //   按旧格式回规模数字。仅服务端可信来源能走到（见 isTrustedTimerContext），
  //   不会把用户规模泄露给用户；控制台 handler 改成 scheduled 后这条兼容路径不再产生。
  return options.includeScale === true ? { ...summary, ...scale } : summary;
}

/** 模板 ID 未配置时每次定时任务都会「静默跳过推送」——
 *  线上排查时看不出是没授权还是没模板。这里只告警一次，避免按用户刷日志。 */
let warnedNoTemplate = false;

exports.main = async (event = {}) => {
  // ★ P0（2026-11-29）：定时路径的准入判定必须依赖**服务端可信来源**，不能由入参决定。
  //   改前行为：第一行就是 `if (event.Type === 'Timer' || event.TriggerName) return runScheduled(event);`
  //   —— 判定在 getWXContext() 之前、且只看调用方入参 ⇒ 任何小程序用户都能构造入参触发全量推送
  //   （顺带读到用户规模信息、让受害者的晨报推送被静默关闭）。
  //   改后行为：先取服务端上下文；只有「非客户端来源 + 不带 OPENID」才允许走定时路径。
  //   入参只决定「推几点那一桶」，不再决定「走不走定时路径」。
  //   规范入口是 exports.scheduled；这段只是过渡期兼容（控制台触发器 handler
  //   尚未从 main 改成 scheduled 时不至于把推送整条掐断），过渡期结束即可删掉。
  const ctx = cloud.getWXContext() || {};
  if (isTimerEvent(event) && isTrustedTimerContext(ctx)) {
    return runScheduled(event, { includeScale: true });
  }

  const { OPENID } = ctx;
  // 走到这里只可能是客户端发起的用户请求：定时触发器没有 OPENID，已在上面分流；
  // 客户端调用必带 OPENID 且 SOURCE === 'wx_client'，同样落在用户路径。
  // 缺 OPENID 必须直接拒绝：否则 where({ openid: undefined }) 会退化成「无归属查询」，
  // 随后 aggregate(undefined) + add({ data: { openid: undefined, ... } }) 还会向 briefings
  // 写入 openid 为空的脏记录——与 login 云函数当年「建出 openid 为 undefined 的共享用户」
  // 是同一类问题。其余 16 个读 WXContext 的函数都守了这一条，这里原本漏了。
  if (!OPENID) throw new Error('no openid');
  const today = todayStr();

  // X3：读推送偏好（无记录 ⇒ null ⇒ 保持改前行为，不替用户猜默认值）
  const prefs = await readUserPrefs(OPENID);
  // 资讯与天气都被关掉 ⇒ 不拉情报（拉了也没有展示的地方，还白花一次 webSearch 调用与 LLM 成本）
  const wantIntel = pushPrefs.shouldAttachIntel(prefs);
  // 用户设置的城市（客户端随请求带来；小程序端只存本机 storage，云函数读不到）
  const clientCity = sanitizeCity(event && event.city);

  // 已有今日晨报直接返回
  const existing = await db
    .collection('briefings')
    .where({ openid: OPENID, date: today })
    .limit(1)
    .get();
  if (existing.data.length > 0) {
    const doc = existing.data[0];
    // 晨报已有但缺今日情报（如由定时器生成）：首次打开时懒加载补充
    if (!doc.intel && wantIntel) {
      const rawIntel = await attachIntel(OPENID, doc.adaptive && doc.adaptive.tripCity, clientCity);
      if (rawIntel) {
        const trimmed = doc.weekendEdition === true ? trimIntelForWeekend(rawIntel) : rawIntel;
        const intel = pushPrefs.applyIntelPrefs(trimmed, prefs);
        doc.intel = intel; // 本次请求照常返回给用户
        if (hasIntelContent(intel)) {
          // 仅非空情报落库，避免「源临时全挂」被缓存一整天
          await db.collection('briefings').doc(doc._id).update({ data: { intel } }).catch(() => {});
        }
      }
    } else if (doc.intel) {
      // 城市改了就只刷天气（2026-12-03）：晨报按日缓存，不刷的话当天永远是旧城市的天气。
      // 必须在下面 applyIntelPrefs 之前做 —— 否则裁剪会基于旧天气对象。
      if (wantIntel) {
        await refreshWeatherIfCityChanged(OPENID, doc, doc.adaptive && doc.adaptive.tripCity, clientCity);
      }
      // ★ 情报已在库里，但用户可能在生成之后改了模块开关/数量档位 ⇒ 按当前偏好重新裁剪（幂等）。
      //   裁完若没有可展示内容 ⇒ 整块去掉（否则会残留「AI 提炼暂不可用」之类的空提示）。
      const shaped = pushPrefs.applyIntelPrefs(doc.intel, prefs);
      if (shaped !== doc.intel) {
        const empty = !hasIntelContent(shaped);
        if (empty) delete doc.intel;
        else doc.intel = shaped;
        await db
          .collection('briefings')
          .doc(doc._id)
          .update({ data: { intel: empty ? null : shaped } })
          .catch(() => {});
      }
    }
    // ★ 模块开关同样对已落库的晨报生效（用户可能在晨报生成后才关掉日程/复盘）
    const shapedDoc = pushPrefs.applyBriefingModules(doc, prefs);
    if (shapedDoc !== doc) {
      await db
        .collection('briefings')
        .doc(doc._id)
        .update({
          data: {
            events: shapedDoc.events,
            ...(shapedDoc.weeklyReview ? { weeklyReview: shapedDoc.weeklyReview } : { weeklyReview: null })
          }
        })
        .catch(() => {});
      return shapedDoc;
    }
    return doc;
  }

  const briefing = await aggregate(OPENID, prefs);
  if (wantIntel) {
    const intel = await attachIntel(OPENID, briefing.adaptive && briefing.adaptive.tripCity, clientCity);
    if (intel) {
      // X6：周末轻量版情报减量（min 2 条）；X3：模块开关与数量档位裁剪
      const trimmed = briefing.weekendEdition === true ? trimIntelForWeekend(intel) : intel;
      briefing.intel = pushPrefs.applyIntelPrefs(trimmed, prefs);
    }
  }
  await db.collection('briefings').add({ data: { openid: OPENID, ...briefing } });
  // 新生成的晨报顺带推送降价提醒；未配置 PRICE_ALERT_TEMPLATE_ID 时静默跳过。
  // 只推给授权过降价提醒模板的用户（没有提醒时不发查询，避免凭空给主链路加 RTT）。
  if (Array.isArray(briefing.priceAlerts) && briefing.priceAlerts.length > 0) {
    const authorized = await readPriceAlertAuthorized(OPENID);
    await pushPriceAlert(OPENID, briefing.priceAlerts, authorized);
  }
  return briefing;
};

/**
 * 定时任务的**规范入口**（控制台定时触发器应该只调它）。
 *
 * ★ 运维动作（代码改不了，必须去控制台做）：云开发控制台里 getBriefing 的 5 个定时触发器
 *   （brief05 / brief06 / brief07 / brief08 / brief09）的 **handler 要从 `main` 改成 `scheduled`**。
 *   改前控制台触发器打的是 main，main 靠入参分流才认得定时事件 —— 那正是本次 P0 的根因。
 *   cloudfunctions/getBriefing/config.json 里的 5 条 7 段 cron **不用改**（只改 handler，不改 cron）。
 *   在控制台改完之前，exports.main 里那段「仅服务端可信来源可达」的兼容分支会兜住推送，不会断。
 */
exports.scheduled = (event = {}) => runScheduled(event);
