const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const { callLLM } = require('./llm');
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
// 原子计数（_.inc）：读-改-写（usage.xxxUsed + 1）在并发下会互相覆盖 ⇒ 计数丢失 ⇒ 限额可被绕过
const _ = db.command;

const SYSTEM_PROMPT = `你是私人晨报助理的提取引擎。分析用户转发的微信消息/文章，输出 JSON（不要输出任何其他文本）：
{
  "events": [{ "title": string, "startTime": "YYYY-MM-DD HH:mm", "endTime": string|null, "location": string|null, "source": string }],
  "todos": [{ "title": string, "dueDate": "YYYY-MM-DD HH:mm"|null, "source": string }],
  "bills": [{ "title": string, "amount": number, "dueDate": "YYYY-MM-DD"|null, "source": string }],
  "shoppingItems": [{ "title": string, "note": string|null, "source": string }],
  "vocabularies": [{ "word": string, "meaning": string(60字内), "source": string }],
  "collection": { "title": string, "summary": string(80字内), "tags": string[], "url": string|null, "sourceType": "article"|"message"|"link" } | null,
  "note": string|null
}
规则：
1. 相对时间基于"当前时间"推算绝对时间；
2. 只有明确的会议/约会/行程才算 event，需要去做的事算 todo；
3. 长文本（>120字）且像文章/链接内容才输出 collection；消息原文较短时 collection 为 null；
4. bills：明确的账单/扣费/还款提醒才输出（amount 是数字，单位元；没有明确金额不输出）；"需要买的东西"不算账单，进 shoppingItems；
5. shoppingItems：想买/要买的物品清单（无金额或金额只是意向价）；
6. vocabularies：外文生词及其释义（仅当原文里真的出现该词）；
7. 三类都没有时对应数组输出 []；
8. 无法归类的内容放进 note；
9. 全部字段使用简体中文（vocabularies.word 保留原文）。`;

/**
 * 截图比价提示词（2026-12-03，key 走不通后的替代路径）。
 * 只读**用户主动提供的截图中真实可见**的价格：不推测、不补全、不编造链接。
 * 同一平台同一价格只留一条；看不清的价格直接不要这一行。
 */
const PRICE_SYSTEM_PROMPT = `你是购物比价助手。从用户提供的商品页截图中提取价格，只输出 JSON（不要输出任何其他文本）：
{
  "title": string(商品名，20字内),
  "rows": [{ "platform": string(京东/淘宝/拼多多/抖音商城等), "price": number(元，只填数字), "note": string(20字内，如 券后价/需凑单/PLUS价) }],
  "reply": string(30字内，点名最低价平台)
}
规则：
1. 只提取截图里**真实可见**的价格；看不清、被遮挡、没有价格 ⇒ 不要这一行；
2. 不要推测原价/券后价，不要补全商品名，不要编造链接；
3. 同一平台同一价格只保留一条；最多 8 行；
4. 全部字段使用简体中文；一行价格都没有时 rows 输出 []，reply 写「截图里没读到明确价格」。`;

/** 截图里一行价格都没读出来时的兜底（不假装识别成功） */
const PRICE_EMPTY_REPLY = '截图里没读到明确价格，换一张包含价格的截图试试。';

/** 截图比价的视觉额度（与收件箱提取分开计数，避免互相抢额度） */
const PRICE_VISION_MONTHLY_LIMIT = 10;

/** 清洗截图比价行：平台非空 ≤20、价格有限正数才保留；note ≤30；不带任何链接（截图给不出来源） */
function sanitizePriceRows(rows) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const platform = String(r.platform || '').trim().slice(0, 20);
    const price = Number(r.price);
    if (!platform || !Number.isFinite(price) || price <= 0) continue;
    const note = String(r.note || '').trim().slice(0, 30);
    out.push({ platform, price, ...(note ? { note } : {}) });
    if (out.length >= 8) break;
  }
  return out;
}

/** 「无法判定」话术：接口超时/5xx 时既不说用户违规，也不把内部错误码抛给用户 */
const SECURITY_UNAVAILABLE_MSG = '内容暂时无法校验，请稍后再试。';
/** 明确违规话术（不透露具体命中类别） */
const SECURITY_VIOLATION_MSG = '内容未通过安全检查，请修改后再试。';
const MODERATION_COLLECTION = 'moderation_failures';

/* ---------------- 额度闸门（2026-11-29 补：改前完全没有） ---------------- */

/**
 * 提取额度。
 *
 * 改前：全文**没有** usage 集合的读写、**没有**额度判定，main 里直接
 * `await callLLM(...)` 把用户内容发给了模型 ⇒ 改包客户端可以无限刷 LLM
 * （带截图时刷的还是更贵的视觉模型）。同族口径：chat 有 FREE_VOICE_QUOTA = 20、
 * webSearch 有 INTEL_DAILY_LIMIT = 10 —— 只有 extract 是裸奔的。
 *
 * 现在与 chat 同口径：
 *   · 免费档每月 20 次（订阅档不限次，同 chat：订阅未过期即不限次数）；
 *   · **带截图走更贵档位**：视觉模型是独立供应商（默认智谱 GLM-4V-Flash）、单价更高
 *     ⇒ 单独一个更严的额度（EXTRACT_VISION_MONTHLY_LIMIT）；
 *   · 判定与计数都在调 LLM **之前**（额度用尽就不该产生 LLM 调用）；
 *   · 计数用 _.inc 原子加：写成 `usage.xxxUsed + 1` 的读-改-写会被并发覆盖。
 */
const EXTRACT_MONTHLY_LIMIT = 20;
const EXTRACT_VISION_MONTHLY_LIMIT = 5;

/**
 * 额度分档表：字段名即计数器名（usage 文档上的独立字段），
 * 与 chat 的 voiceUsed、webSearch 的 intelUsed 互不干扰。
 */
const EXTRACT_TIERS = {
  text: { field: 'extractUsed', limit: EXTRACT_MONTHLY_LIMIT },
  vision: { field: 'extractVisionUsed', limit: EXTRACT_VISION_MONTHLY_LIMIT },
  // 截图比价单独计（2026-12-03）：与收件箱提取互不抢额度
  priceVision: { field: 'priceVisionUsed', limit: PRICE_VISION_MONTHLY_LIMIT }
};

/** 文本指纹：sha256 前 32 位。同一段文本可归因，但无法还原原文。 */
function textHash(text) {
  return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 32);
}

/**
 * 失败留证（与 chat 同款，云函数各自部署故各自实现）：写一条 moderation_failures + 一行
 * console.error，**绝不存原文**；写库失败不影响主流程，但必须再打一条 error。
 */
async function recordModerationFailure(openid, reason, errCode, detail, text) {
  const hash = textHash(text);
  const ts = new Date().toISOString();
  console.error(`[extract] moderation ${reason}: errCode=${errCode} detail=${detail}`);
  try {
    await db.collection(MODERATION_COLLECTION).add({ data: { openid, action: 'extract', reason, errCode, detail, ts, textHash: hash } });
  } catch (err) {
    console.error('[extract] moderation record write failed:', err && (err.errMsg || err.message));
  }
}

/** msgSecCheck 异常归类：`violation` = 87014 明确违规；`unavailable` = 超时/5xx/系统繁忙（拿不到结论） */
function classifyModerationError(err) {
  const rawCode = err && (err.errCode !== undefined ? err.errCode : err.code);
  const errCode = typeof rawCode === 'number' || typeof rawCode === 'string' ? rawCode : null;
  if (errCode === 87014) return { reason: 'violation', errCode: 87014, detail: 'violation' };
  const msg = String((err && (err.errMsg || err.message)) || '');
  const timeout = /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|ENOTFOUND|socket hang up/i.test(msg);
  const server = errCode === -1 || errCode === 500 || /\b5\d\d\b/.test(msg);
  return { reason: 'unavailable', errCode, detail: timeout ? 'timeout' : server ? 'server' : 'unknown' };
}

/**
 * 内容安全：过微信 msgSecCheck，命中则拒绝。返回 `{ ok, reason }`。
 * 异常时 **fail-closed**：改前 catch 里 `return true`，超时/抖动即全量放行且线上无痕迹。
 */
async function securityCheck(content, openid) {
  try {
    const res = await cloud.openapi.security.msgSecCheck({
      version: 2,
      openid,
      scene: 1,
      content: content.slice(0, 2500)
    });
    const result = (res && res.result) || {};
    if (result.suggest && result.suggest !== 'pass') {
      // errCode 留 null：结论来自正常返回而非异常，别和接口错误码混用同一个字段
      const label = typeof result.label === 'number' ? result.label : null;
      await recordModerationFailure(openid, 'violation', null, `suggest:${result.suggest}/label:${label}`, content);
      return { ok: false, reason: 'violation' };
    }
    return { ok: true };
  } catch (err) {
    const verdict = classifyModerationError(err);
    await recordModerationFailure(openid, verdict.reason, verdict.errCode, verdict.detail, content);
    return { ok: false, reason: verdict.reason };
  }
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (e) {
        /* fallthrough */
      }
    }
    return null;
  }
}

/* ---------------- 额度：usage 文档 + 原子计数 ---------------- */

function monthStart() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/**
 * 本月 usage 文档（可能不止一条：并发首访会各建一条）。
 *
 * 返回 { doc, docs }：
 *   · doc  = 计数要落到的那条（_id 最小 ⇒ 稳定的 canonical）；
 *   · docs = 本月**全部** usage 文档 —— 额度判定必须对它**求和**：
 *     并发首访建出的第二条文档如果不被算进来，用量就被藏起来了 ⇒ 额度翻倍。
 */
async function getUsageDoc(openid) {
  const month = monthStart();
  let res;
  try {
    res = await db.collection('usage').where({ openid, month }).get();
  } catch (err) {
    // 集合不存在（-502005，部署漏建 usage）⇒ 当作「还没有用量」，建一条开始计；
    // 其它读失败（网络/超时）⇒ 无法确认当前用量 ⇒ fail-closed：直接抛，
    // 宁可这次提取失败，也不能在「读不到账」的情况下当成 0 次放行。
    if (!isCollectionMissing(err)) throw err;
    console.warn('[extract] usage collection missing, starting a new usage doc');
    res = { data: [] };
  }
  const docs = res.data || [];
  if (docs.length > 0) return { doc: canonicalUsageDoc(docs), docs };
  const doc = { openid, month, voiceUsed: 0, updatedAt: new Date().toISOString() };
  const added = await db.collection('usage').add({ data: doc });
  return { doc: { _id: added._id, ...doc }, docs: [{ _id: added._id, ...doc }] };
}

/** 计数要落到的那条：_id 最小的那条（稳定 canonical，避免并发建出多条后计数分散） */
function canonicalUsageDoc(docs) {
  let c = docs[0];
  for (const d of docs) {
    if (String(d._id) < String(c._id)) c = d;
  }
  return c;
}

/** 集合不存在（真实错误码 -502005 / 集合不存在）：当作「还没有这一份数据」 */
function isCollectionMissing(err) {
  const code = err && (err.errCode !== undefined ? err.errCode : err.code);
  if (code === -502005) return true;
  const msg = String((err && (err.errMsg || err.message)) || '');
  return /collection not exist|集合不存在|not exists/i.test(msg);
}

/** 订阅档不限次（与 chat 同口径：订阅未过期即不限次数） */
async function isSubscribedUser(openid) {
  try {
    const res = await db.collection('users').where({ openid }).limit(1).get();
    const user = res.data[0] || null;
    return !!(user && user.subscribed && user.expiredAt && new Date(user.expiredAt) > new Date());
  } catch (err) {
    // 读不到档案 ⇒ 按免费档处理（fail-closed 到**更严**的那一档）：
    // 宁可少给额度，也绝不因为一次读失败就把付费用户当成不限次。
    console.warn('[extract] user read failed, treat as free tier:', err && (err.errMsg || err.message));
    return false;
  }
}

/**
 * 额度判定（读）。返回 { allowed, limit, used, tier, spec, doc }。
 * used 是判断时刻的快照：并发请求可能一起通过判定，但随后的计数是原子的
 * ⇒ 超出的那部分照样记进账里，不会被"忘记"。
 * doc = 计数要落到的那条 usage 文档（canonical）。
 */
async function checkExtractQuota(openid, tier) {
  const spec = EXTRACT_TIERS[tier] || EXTRACT_TIERS.text;
  const { doc, docs } = await getUsageDoc(openid);
  // 求和而不是只看一条：并发首访会建出第二条 usage 文档，
  // 只看其中一条 ⇒ 用量被藏起来 ⇒ 额度翻倍（这正是「限额被绕过」的一种形态）。
  const used = docs.reduce((sum, d) => sum + Number(d[spec.field] || 0), 0);
  return { allowed: used < spec.limit, limit: spec.limit, used, tier, spec, doc };
}

/**
 * 消耗一次额度：**原子计数**（_.inc）。
 * 绝不写成 `usage.xxxUsed + 1` 的读-改-写 —— 那是本条闸门最大的坑：
 * 多个并发请求读到同一个旧值、互相覆盖 ⇒ 计数丢失 ⇒ 限额被绕过。
 */
async function consumeExtractQuota(quota) {
  // 记不上账就拒绝（fail-closed）：宁可这次提取失败，也不能退化成"无限额度"。
  if (!quota || !quota.doc || !quota.doc._id) {
    throw new Error('extract usage doc unavailable');
  }
  await db.collection('usage').doc(quota.doc._id).update({
    data: { [quota.spec.field]: _.inc(1), updatedAt: new Date().toISOString() }
  });
}

exports.main = async (event) => {
  // 身份只认微信上下文：本函数跑在微信云开发里，`cloud.getWXContext().OPENID` 才是权威身份。
  // **不接受 event.openid** —— 接受调用方自传的身份，等于让调用方自证身份（谁都能填别人的 openid）；
  // 平台文档也要求身份由会话自动附带、不得由客户端传 user id/openid。
  // 取不到就拒绝：openid 为 undefined 时 msgSecCheck 无主体，且下游会以 undefined 身份落库。
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) throw new Error('no openid');
  const purpose = event && event.purpose === 'price' ? 'price' : 'extract';
  const content = (event && event.content ? String(event.content) : '').trim();
  // 截图/图片提取：base64 数组（不含 dataURL 前缀），最多 3 张
  const images = Array.isArray(event && event.images)
    ? event.images.filter((s) => typeof s === 'string' && s.length > 100).slice(0, 3)
    : [];
  if (!content && images.length === 0) throw new Error('content or images is required');
  if (purpose === 'price' && images.length === 0) throw new Error('price scan requires images');
  if (content.length > 5000) throw new Error('content too long (max 5000)');

  // TODO：图片内容安全走 security.imgSecCheck（需 base64 -> Buffer），当前先检查文字部分
  const check = await securityCheck(content || '截图提取', OPENID);
  if (!check.ok) {
    // 两种拒绝给不同的话术：明确违规 = 改内容；接口不可用 = 稍后再试（不透出错误码）
    throw new Error(check.reason === 'unavailable' ? SECURITY_UNAVAILABLE_MSG : SECURITY_VIOLATION_MSG);
  }

  const now = new Date();
  const nowStr = `${now.toLocaleDateString('sv-SE')} ${now.toTimeString().slice(0, 5)}`;

  // ── 额度闸门（2026-11-29 补）──────────────────────────────────────────────
  // 改前这里**什么都没有**：没有额度判定、没有计数，直接 callLLM(...)
  // ⇒ 改包客户端可无限刷 LLM（带截图时刷的还是更贵的视觉模型）。
  //
  // 现在的口径（与 chat 同口径，判定与计数都在**调 LLM 之前**）：
  //   · 分档：带截图 ⇒ vision 档（视觉模型单价更高，额度更严）；纯文本 ⇒ text 档；
  //   · 免费档按月计数（EXTRACT_TIERS），订阅档不限次（同 chat）；
  //   · 计数用 _.inc 原子加（读-改-写会被并发覆盖 ⇒ 限额可被绕过）。
  const tier = purpose === 'price' ? 'priceVision' : images.length > 0 ? 'vision' : 'text';
  if (!(await isSubscribedUser(OPENID))) {
    const quota = await checkExtractQuota(OPENID, tier);
    if (!quota.allowed) throw new Error('extract quota exceeded');
    await consumeExtractQuota(quota);
  }

  // 多模态：有截图时切换视觉模型（GLM-4V-Flash 免费且国内备案；可用 LLM_VISION_MODEL/LLM_VISION_BASE_URL 覆盖）
  let userMessage;
  const llmOptions = {};
  if (images.length > 0) {
    llmOptions.model = process.env.LLM_VISION_MODEL || 'glm-4v-flash';
    llmOptions.base = process.env.LLM_VISION_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4';
    // 视觉模型是独立供应商（默认智谱），必须用独立 key；未配 LLM_VISION_API_KEY 则回退主力 key（同供应商时才可用）
    llmOptions.apiKey = process.env.LLM_VISION_API_KEY || process.env.LLM_API_KEY;
    userMessage = [
      ...images.map((b64) => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${b64}` } })),
      {
        type: 'text',
        text:
          purpose === 'price'
            ? '请从这些商品页截图中提取商品名、平台与价格（只读截图里真实可见的）'
            : `当前时间：${nowStr}\n${content ? `用户附言：\n${content}` : '请从截图中提取日程、待办或值得收藏的内容'}`
      }
    ];
  } else {
    userMessage = `当前时间：${nowStr}\n用户转发内容：\n${content}`;
  }

  const raw = await callLLM(
    [
      { role: 'system', content: purpose === 'price' ? PRICE_SYSTEM_PROMPT : SYSTEM_PROMPT },
      { role: 'user', content: userMessage }
    ],
    true,
    llmOptions
  );
  const parsed = safeParse(raw);
  if (!parsed) {
    console.error('[extract] bad LLM output:', raw);
    throw new Error('extract failed: invalid LLM output');
  }

  if (purpose === 'price') {
    const rows = sanitizePriceRows(parsed.rows);
    const lowest = rows.reduce((best, r) => (!best || r.price < best.price ? r : best), null);
    return {
      price: {
        title: typeof parsed.title === 'string' ? parsed.title.slice(0, 40) : '',
        rows,
        reply: rows.length > 0 ? String(parsed.reply || `最低：${lowest.platform} ￥${lowest.price}`).slice(0, 60) : PRICE_EMPTY_REPLY
      }
    };
  }

  return {
    events: Array.isArray(parsed.events) ? parsed.events.slice(0, 10) : [],
    todos: Array.isArray(parsed.todos) ? parsed.todos.slice(0, 10) : [],
    // 三类扩展（2026-10-25）：账单/购物/生词。金额过滤——没有正数金额的"账单"转存记账
    // 会造出 0 元流水，宁可丢弃（字段缺失的老客户端拿到的数组里也不该有脏数据）
    bills: (Array.isArray(parsed.bills) ? parsed.bills : [])
      .filter((b) => b && typeof b.amount === 'number' && b.amount > 0)
      .slice(0, 10),
    shoppingItems: (Array.isArray(parsed.shoppingItems) ? parsed.shoppingItems : [])
      .filter((s) => s && typeof s.title === 'string' && s.title)
      .slice(0, 10),
    vocabularies: (Array.isArray(parsed.vocabularies) ? parsed.vocabularies : [])
      .filter((v) => v && typeof v.word === 'string' && v.word)
      .slice(0, 10),
    collection: parsed.collection || undefined,
    note: parsed.note || undefined
  };
};
