/**
 * 京东联盟（官方 CPS）价格源 —— 唯一合规的「授权直连」路径。
 *
 * ## 为什么是它（2026-12-03）
 *
 * 用户提出「让用户授权我们连接，然后我们直接上去看价」。这条路只有一种合法形态：
 *   · ❌ 让用户在我们这里登录京东/淘宝，服务端拿他的 Cookie 去抓 —— 违反平台 ToS、
 *     触发账号风控、且我们要替用户保管登录态（出事就是我们的责任）。
 *   · ✅ 我们（运营方）以推广者身份接入**官方联盟 API**，服务端用 AppKey/Secret 查价。
 *     授权主体是运营方，不是每个用户；用户侧零登录、零凭据。
 *
 * 平台开放平台（JOS）确实不给个人 key，但**联盟这条线对个人实名开放**：
 * 京东联盟基础权限就含标题/价格/主图/基础销量（QPS 5，接口免费）。
 *
 * ## 配置与降级
 *
 * 环境变量（云函数 chat）：
 *   JD_UNION_APP_KEY / JD_UNION_APP_SECRET  必填，缺一个就整条链路不启用
 *   JD_UNION_PID                            可选，推广位（不填也能查价）
 *
 * 未配置 ⇒ isConfigured() = false，compare 仍走原来的通义联网检索（行为完全不变）。
 * 已配置但接口失败 ⇒ 返回 [] 并打日志，上层退回联网检索 —— **绝不因为上游故障把比价打死**。
 *
 * ## 纪律
 *
 * 价格只认接口返回值；字段缺失/非法就丢弃该行，不补默认价。source 只放 http(s)，
 * 拿不到 materialUrl 时用 skuId 拼京东商品页（这是确定的，不是编造）。
 */
const crypto = require('crypto');
const https = require('https');

const ENDPOINT = 'https://api.jd.com/routerjson';
const SEARCH_METHOD = 'jd.union.open.goods.search';
const TIMEOUT_MS = 8000;
/** 一次最多取几行（比价卡上限 8，给联网检索留位置） */
const MAX_ROWS = 5;

/** 读取配置；缺任一必填项返回 null（= 未启用，不是错误） */
function getConfig() {
  const appKey = String(process.env.JD_UNION_APP_KEY || '').trim();
  const appSecret = String(process.env.JD_UNION_APP_SECRET || '').trim();
  if (!appKey || !appSecret) return null;
  return { appKey, appSecret, pid: String(process.env.JD_UNION_PID || '').trim() };
}

function isConfigured() {
  return getConfig() !== null;
}

/**
 * 京东联盟签名：MD5(secret + 按 key 升序拼 `k+v` + secret)，大写。
 * 参与签名的参数不含 sign 本身；值用原始值（不再 URL 编码）。
 */
function sign(params, secret) {
  const keys = Object.keys(params)
    .filter((k) => k !== 'sign')
    .sort();
  const raw = secret + keys.map((k) => k + params[k]).join('') + secret;
  return crypto.createHash('md5').update(raw, 'utf8').digest('hex').toUpperCase();
}

/** 京东要求的时间格式：yyyy-MM-dd HH:mm:ss（本地时区） */
function formatTimestamp(date) {
  const d = date || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * 组装搜索请求的公共参数 + 业务参数，并签名。
 * 导出是为了门禁能在不联网的情况下验签名与参数形状。
 */
function buildSearchParams(config, keyword, options) {
  const opts = options || {};
  const pageSize = Number(opts.pageSize) > 0 ? Math.min(Number(opts.pageSize), 20) : 10;
  const goodsReqDTO = { keyword: String(keyword || '').trim(), pageSize };
  if (config.pid) goodsReqDTO.pid = config.pid;
  const params = {
    method: SEARCH_METHOD,
    app_key: config.appKey,
    timestamp: formatTimestamp(opts.now),
    format: 'json',
    v: '1.0',
    sign_method: 'md5',
    '360buy_param_json': JSON.stringify({ goodsReqDTO })
  };
  params.sign = sign(params, config.appSecret);
  return params;
}

/** 从 priceInfo 取一个可信价：优先 lowestPrice，其次 price；非正数一律不要 */
function pickPrice(priceInfo) {
  if (!priceInfo || typeof priceInfo !== 'object') return null;
  for (const key of ['lowestPrice', 'price']) {
    const n = Number(priceInfo[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * 把 routerjson 响应映射成比价行。
 * 响应形状：{ jd_union_open_goods_search_response: { result: "<JSON 字符串>" } }
 * result 里才是 { code, data: [...] }；任何一层不合法都返回 []（不抛）。
 */
function mapSearchResult(payload) {
  const resp = payload && payload.jd_union_open_goods_search_response;
  let result = resp && resp.result;
  if (typeof result === 'string') {
    try {
      result = JSON.parse(result);
    } catch (err) {
      console.warn('[jdUnion] result JSON parse failed:', err && err.message);
      return [];
    }
  }
  const list = result && Array.isArray(result.data) ? result.data : [];
  const rows = [];
  for (const goods of list) {
    if (!goods || typeof goods !== 'object') continue;
    const price = pickPrice(goods.priceInfo);
    if (!price) continue;
    const skuId = String(goods.skuId || '').trim();
    const rawUrl = String(goods.materialUrl || '').trim();
    const source = /^https?:\/\//i.test(rawUrl) ? rawUrl : skuId ? `https://item.jd.com/${skuId}.html` : undefined;
    const shopName = goods.shopInfo && goods.shopInfo.shopName ? String(goods.shopInfo.shopName).trim().slice(0, 30) : '';
    const row = { platform: '京东', price };
    if (shopName) row.note = shopName;
    if (source) row.source = source;
    rows.push(row);
    if (rows.length >= MAX_ROWS) break;
  }
  return rows;
}

/** POST form 到 routerjson；返回解析后的 JSON（失败抛错，由上层兜） */
function requestJson(params, requestImpl) {
  const body = Object.keys(params)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`)
    .join('&');
  if (requestImpl) return requestImpl({ url: ENDPOINT, body, timeoutMs: TIMEOUT_MS });
  return new Promise((resolve, reject) => {
    const req = https.request(
      ENDPOINT,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body)
        },
        timeout: TIMEOUT_MS
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            reject(new Error(`jdUnion HTTP ${res.statusCode}: ${raw.slice(0, 200)}`));
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('jdUnion timeout')));
    req.write(body);
    req.end();
  });
}

/**
 * 关键词搜索京东商品价。
 * @param {string} keyword 商品名
 * @param {{config?: object, requestImpl?: Function}} [options] 测试注入用
 * @returns {Promise<Array<{platform:string, price:number, note?:string, source?:string}>>}
 *   未配置/接口失败一律返回 [] —— 调用方据此退回联网检索。
 */
async function searchGoods(keyword, options) {
  const opts = options || {};
  const config = opts.config || getConfig();
  if (!config) return [];
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  try {
    const payload = await requestJson(buildSearchParams(config, kw, opts), opts.requestImpl);
    const err = payload && payload.error_response;
    if (err) {
      console.warn('[jdUnion] upstream error:', err.code, err.zh_desc || err.en_desc);
      return [];
    }
    return mapSearchResult(payload);
  } catch (err) {
    console.warn('[jdUnion] search failed:', err && err.message);
    return [];
  }
}

module.exports = {
  isConfigured,
  getConfig,
  sign,
  formatTimestamp,
  buildSearchParams,
  pickPrice,
  mapSearchResult,
  searchGoods,
  SEARCH_METHOD,
  ENDPOINT,
  MAX_ROWS
};
