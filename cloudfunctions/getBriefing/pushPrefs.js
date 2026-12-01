/**
 * 推送偏好（X3）的**纯逻辑**：清洗 → 免打扰判定 → 模块/数量裁剪。
 *
 * ★ 为什么独立成文件（而不是塞进 index.js）：
 *   ① 免打扰判定依赖「当前时刻」（周末/时段），纯函数把 now 作为入参 ⇒ 门禁可以喂任意
 *      日期与时刻，**不必依赖跑测当天是周几**（否则这条断言每个星期只绿两天）。
 *   ② index.js 依赖 wx-server-sdk（云环境 + 联网），纯逻辑不该被它污染；
 *      本文件不 require 任何 SDK ⇒ 门禁可零依赖直接 require 它。
 *   ③ 口径只有一份实现：服务端推送、门禁验收共用本文件，避免两处各写一遍慢慢漂移。
 *
 * ★ 口径来源（改任一条都必须同步另一处）：
 *   · 字段白名单与格式校验：cloudfunctions/chat/index.js 的 sanitizePrefs（savePrefs 侧）
 *   · 免打扰窗口算法：src/utils/prefs.ts 的 isInDnd（前端展示侧）
 *   · 情报条数上限：cloudfunctions/webSearch/index.js 的 INTEL_DAILY_LIMIT = 10
 *   · 模块含义：src/store/language.ts 的 settings.module* —— 天气 / 日程 / 资讯 / 复盘
 *     （**待办不在模块开关里**，它是独立模块，UI 上也没有它的开关 ⇒ 不受 modules.events 影响）
 */

/** user_prefs 集合（chat 云函数 savePrefs 按 openid 主键 upsert 到这里） */
const PREFS_COLLECTION = 'user_prefs';

/** 「推送数量」三档（与 chat 侧 PREF_PUSH_FREQS 同值） */
const PREF_PUSH_FREQS = ['low', 'mid', 'high'];

/** 免打扰时段格式：'HH:mm' 24 小时制 */
const PREF_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 四个推送模块 key（与 chat 侧 PREF_MODULE_KEYS 同值） */
const PREF_MODULE_KEYS = ['weather', 'events', 'news', 'review'];

/**
 * 「推送数量」三档 → 情报条目条数上限。
 * 依据：webSearch 的 INTEL_DAILY_LIMIT = 10（订阅档每天最多 10 条情报）、
 *      FREE_INTEL_ITEMS_LIMIT = 3（免费档 3 条）。
 * 较少 = 3（与免费档同量）、适中 = 5、较多 = 10（= 上限，不再裁剪）。
 * ★ 为什么不用「适中 = 不裁剪」：那会让「适中」与「较多」行为完全一样 ⇒ 三档里两档是假的，
 *   与本次要修的「开关只存不用」是同一种毛病（设置项看起来可选、实际无差别）。
 */
const PUSH_FREQ_INTEL_LIMIT = { low: 3, mid: 5, high: 10 };

/**
 * 清洗服务端读到的偏好（与 chat 侧 sanitizePrefs **同口径**）。
 *
 * 改前行为：没有任何服务端清洗 —— 偏好读不到，所以这段校验也不存在。
 * 改后行为：白名单 + 格式校验，脏数据一律**丢弃**而不是猜一个默认值出来；
 *   全部字段都不合法时返回 null（= 没有有效偏好 ⇒ 调用方按「未设置」处理）。
 */
function sanitizeServerPrefs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (PREF_PUSH_FREQS.indexOf(raw.pushFreq) >= 0) out.pushFreq = raw.pushFreq;
  if (typeof raw.dndStart === 'string' && PREF_TIME_RE.test(raw.dndStart)) out.dndStart = raw.dndStart;
  if (typeof raw.dndEnd === 'string' && PREF_TIME_RE.test(raw.dndEnd)) out.dndEnd = raw.dndEnd;
  if (typeof raw.weekendQuiet === 'boolean') out.weekendQuiet = raw.weekendQuiet;
  if (raw.modules && typeof raw.modules === 'object' && !Array.isArray(raw.modules)) {
    const mods = {};
    PREF_MODULE_KEYS.forEach((k) => {
      if (typeof raw.modules[k] === 'boolean') mods[k] = raw.modules[k];
    });
    if (Object.keys(mods).length > 0) out.modules = mods;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 模块是否开启。**未登记 = 开启**（与前端 DEFAULT_PREFS 的 modules 全 true 一致）——
 * 缺字段不是「用户关了」，是「没设置过」，不能反向解释。
 */
function moduleEnabled(prefs, key) {
  if (!prefs || !prefs.modules) return true;
  const v = prefs.modules[key];
  return v !== false;
}

/**
 * 当前时刻是否落在免打扰时段内（算法与 src/utils/prefs.ts 的 isInDnd 逐字对齐）。
 * 跨零点区间（如 22:00–07:00）正确处理；起止相同 = 不设免打扰。
 */
function isInDndWindow(prefs, now) {
  if (!prefs || typeof prefs.dndStart !== 'string' || typeof prefs.dndEnd !== 'string') return false;
  const sh = parseInt(prefs.dndStart.split(':')[0], 10) || 0;
  const sm = parseInt(prefs.dndStart.split(':')[1], 10) || 0;
  const eh = parseInt(prefs.dndEnd.split(':')[0], 10) || 0;
  const em = parseInt(prefs.dndEnd.split(':')[1], 10) || 0;
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start === end) return false;
  const d = now || new Date();
  const cur = d.getHours() * 60 + d.getMinutes();
  return start > end ? cur >= start || cur < end : cur >= start && cur < end;
}

/** 周末免打扰：用户开了「周末免打扰」且今天是周六/周日 */
function isQuietWeekend(prefs, now) {
  if (!prefs || prefs.weekendQuiet !== true) return false;
  const d = now || new Date();
  const dow = d.getDay();
  return dow === 0 || dow === 6;
}

/**
 * 「这次推送是否应该安静下来」—— 免打扰时段 ∪ 周末免打扰。
 * 没有偏好记录（prefs 为 null）⇒ 不安静（保持改前行为：用户没设置过就不替他做决定）。
 */
function isPushQuiet(prefs, now) {
  if (!prefs) return false;
  return isInDndWindow(prefs, now) || isQuietWeekend(prefs, now);
}

/**
 * 情报条数上限（按「推送数量」档位）。
 * 未登记档位 ⇒ null（不裁剪）：宁可保持现状，也不要凭猜的阈值砍掉用户的内容。
 */
function intelLimitFor(prefs) {
  if (!prefs || !prefs.pushFreq) return null;
  const limit = PUSH_FREQ_INTEL_LIMIT[prefs.pushFreq];
  return typeof limit === 'number' ? limit : null;
}

/**
 * 情报模块是否还需要拉取。
 * 资讯与天气都被关掉 ⇒ 拉了也没有展示的地方 ⇒ 不拉（省一次 webSearch 调用 + LLM 成本）。
 */
function shouldAttachIntel(prefs) {
  if (!prefs) return true;
  return moduleEnabled(prefs, 'news') || moduleEnabled(prefs, 'weather');
}

/**
 * 按模块开关与数量档位裁剪情报载荷。
 * 无变化时**返回原对象**（同一引用）⇒ 调用方可以用 `!==` 判断是否需要写库。
 */
function applyIntelPrefs(intel, prefs) {
  if (!intel || !prefs) return intel;
  let out = intel;
  if (!moduleEnabled(prefs, 'news')) {
    if (Array.isArray(out.intelItems) && out.intelItems.length > 0) {
      out = { ...out, intelItems: [] };
    }
  } else {
    const limit = intelLimitFor(prefs);
    if (limit != null && Array.isArray(out.intelItems) && out.intelItems.length > limit) {
      out = { ...out, intelItems: out.intelItems.slice(0, limit) };
    }
  }
  if (!moduleEnabled(prefs, 'weather') && out.weather) {
    const rest = { ...out };
    delete rest.weather;
    out = rest;
  }
  return out;
}

/**
 * 按模块开关裁剪晨报本体：
 *   · 日程（events）关掉 ⇒ 不带日程（待办是独立模块，不受影响）；
 *   · 复盘（review）关掉 ⇒ 不带 weeklyReview。
 * 无变化时返回原对象。
 */
function applyBriefingModules(briefing, prefs) {
  if (!briefing || !prefs) return briefing;
  let out = briefing;
  if (!moduleEnabled(prefs, 'events') && Array.isArray(out.events) && out.events.length > 0) {
    out = { ...out, events: [] };
  }
  if (!moduleEnabled(prefs, 'review') && out.weeklyReview) {
    const rest = { ...out };
    delete rest.weeklyReview;
    out = rest;
  }
  return out;
}

/**
 * 订阅消息的摘要文案：按模块开关拼装。
 *
 * ★ 不能直接用 briefing.events.length —— 日程模块关闭时服务端已把 events 裁成空数组，
 *   直接用就会对用户说「你有 0 个日程」（**编事实**：用户明明有 3 个日程）。
 *   所以关闭的模块**整句不提**，而不是报 0。
 * 待办是独立模块（UI 上没有它的开关）⇒ 恒进文案。
 */
function pushSummaryText(briefing, prefs) {
  const parts = [];
  if (moduleEnabled(prefs, 'events')) {
    parts.push(`${((briefing && briefing.events) || []).length} 个日程`);
  }
  parts.push(`${((briefing && briefing.todos) || []).length} 项待办`);
  return `你有 ${parts.join('、')}`;
}

module.exports = {
  PREFS_COLLECTION,
  PREF_PUSH_FREQS,
  PREF_TIME_RE,
  PREF_MODULE_KEYS,
  PUSH_FREQ_INTEL_LIMIT,
  sanitizeServerPrefs,
  moduleEnabled,
  isInDndWindow,
  isQuietWeekend,
  isPushQuiet,
  intelLimitFor,
  shouldAttachIntel,
  applyIntelPrefs,
  applyBriefingModules,
  pushSummaryText
};
