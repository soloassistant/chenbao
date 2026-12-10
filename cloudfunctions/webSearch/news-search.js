// =============================================================================
// cloudfunctions/webSearch/news-search.js —— 公开资讯源的关键词检索（**唯一实现**）
// =============================================================================
//
// 【为什么住在这里】与 hot-boards.js 同一理由：微信云开发打包云函数时只带本目录，
//   而 H5 端（纯静态托管，没有服务端）也要用同一份实现 —— 只能放在这里、两端 require。
//
// 【归一化口径不另写】本文件**不实现**任何标题/摘要清洗：
//   · wash / normalizeList 全部来自 ./hot-boards.js（热榜与新闻共用同一套口径）；
//   · 这里只做「源字段 → 归一化前的中间条目」映射，之后一律交给 normalizeList。
//
// 【本文件不 require 外部模块】纯函数 + 注入式取数：
//   fetchText(url, { accept, timeoutMs }) => Promise<string>
//   · H5：src/services/webSearch.ts 用全局 fetch + AbortController
//   · 云函数：index.js 用 https.get（微信云开发运行时没有全局 fetch）
//
// 【为什么是 WordPress REST，而不是 Bing News RSS】
//   2026-12-10 实测：cn.bing.com/news/search?format=RSS 返回 302 → /（RSS 已不可用），
//   所以原「Bing News RSS」通道在两端都已取不到数据。改用下列站点**自己开放的**
//   WP REST 搜索接口（/wp-json/wp/v2/posts?search=），它们自己返回 CORS 头，浏览器可直连，
//   不需要 key、不需要代理、不绕过任何风控。
//
// 【失败语义】单个源失败**不影响**其他源；返回值里 ok=false 专指「没有一个源成功」，
//   调用方据此区分「通道失败」与「真的零结果」，不得把异常吞成空数组。

/** 每源取几条（与云函数搜索结果上限 10 条同一量级；8 源 × 6 = 最多 48 条，去重后仍够用） */
const DEFAULT_PER_SOURCE = 6;
/** 单源超时（毫秒）：实测三路中文源 1.4–3.3s，8s 给慢源留余量 */
const DEFAULT_TIMEOUT_MS = 8000;
/** 关键词长度上限（与 index.js 的 SEARCH_KEYWORD_MAX、前端 kw.slice(0, 30) 同口径） */
const SEARCH_KEYWORD_MAX = 30;

/**
 * 公开资讯源清单。
 *
 * 准入条件（2026-12-10 逐条实测，不是照抄文档）：
 *   ① 站点自己的 WP REST 搜索接口可用（GET /wp-json/wp/v2/posts?search=）；
 *   ② 响应带 `Access-Control-Allow-Origin`（浏览器可直连，无需代理）；
 *   ③ 无需 key / 登录 / 验证码（被 WAF 挡下、返回 HTML 的站点一律不接）；
 *   ④ 中文源优先（产品用户是中文用户），英文文化源少量补充。
 *
 * 未接的候选与原因（防止以后重复踩坑）：
 *   · 虎嗅 huxiu.com：200 但响应体是阿里云 WAF 验证页（不是 JSON）；
 *   · 动点科技 cn.technode.com：首测 200，随后 403（WAF 限流）；
 *   · 机器之心 jiqizhixin.com：时好时坏（200 空体 / 404），不可靠；
 *   · 小众软件 appinn.com：401 rest_forbidden；
 *   · 爱范儿 ifanr.com：204 无内容；IT之家 500；钛媒体/机核/InfoQ 无此路由；
 *   · 少数派 sspai.com：/wp-json 落到 HTML 页（自定义路由）。
 */
const NEWS_SEARCH_SOURCES = [
  { id: 'qbitai', name: '量子位', tag: 'AI', base: 'https://www.qbitai.com' },
  { id: 'chedongxi', name: '车东西', tag: '汽车', base: 'https://chedongxi.com' },
  { id: 'sootoo', name: '速途网', tag: '商业', base: 'https://www.sootoo.com' },
  { id: 'variety', name: 'Variety', tag: '文化', base: 'https://variety.com' },
  { id: 'rollingstone', name: 'Rolling Stone', tag: '文化', base: 'https://www.rollingstone.com' },
  { id: 'indiewire', name: 'IndieWire', tag: '文化', base: 'https://www.indiewire.com' }
];

/** 关键词归一：去控制符、压空白、截断。空串 = 不发起任何请求。 */
function normalizeKeyword(raw) {
  const s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, SEARCH_KEYWORD_MAX);
}

/** 单源搜索 URL：只取展示需要的字段（_fields 把响应体压到几 KB）。 */
function buildSourceUrl(source, keyword, perSource) {
  const limit = Number(perSource) > 0 ? Math.floor(Number(perSource)) : DEFAULT_PER_SOURCE;
  return (
    source.base +
    '/wp-json/wp/v2/posts?search=' +
    encodeURIComponent(keyword) +
    '&per_page=' +
    limit +
    '&orderby=date&order=desc' +
    '&_fields=id,date_gmt,link,title,excerpt'
  );
}

/** WP 文章 → 归一化前的中间条目。这里**只搬运字段**，清洗交给 normalizeList。 */
function parseWpPosts(source, text) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('wp-payload-not-array');
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || {};
    const title = row.title && typeof row.title.rendered === 'string' ? row.title.rendered : '';
    const excerpt = row.excerpt && typeof row.excerpt.rendered === 'string' ? row.excerpt.rendered : '';
    // date_gmt 是 UTC 且不带 Z；补上 Z 再解析，避免按本地时区偏移。
    const gmt = typeof row.date_gmt === 'string' && row.date_gmt ? row.date_gmt + 'Z' : '';
    const ts = gmt ? Date.parse(gmt) : NaN;
    out.push({
      id: source.id + '-' + (row.id != null ? String(row.id) : i),
      title,
      url: typeof row.link === 'string' ? row.link : '',
      mobileUrl: typeof row.link === 'string' ? row.link : '',
      hot: '',
      desc: excerpt,
      publishedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : ''
    });
  }
  return out;
}

/** 失败归因（只用于诊断/上报，不影响是否展示） */
function classifySearchError(err) {
  const msg = String((err && err.message) || err || '');
  if (/abort|timeout/i.test(msg)) return 'timeout';
  const http = msg.match(/HTTP\s+(\d{3})/i);
  if (http) return 'http-' + http[1];
  if (/json|payload/i.test(msg)) return 'bad-json';
  return 'network';
}

/**
 * 并发检索全部公开资讯源。
 *
 * @param {Object} opts
 * @param {string} opts.keyword
 * @param {(url: string, init?: {accept?: string, timeoutMs?: number}) => Promise<string>} opts.fetchText
 * @param {Array} [opts.sources]  默认 NEWS_SEARCH_SOURCES（测试可注入）
 * @param {number} [opts.perSource]
 * @param {number} [opts.timeoutMs]
 * @param {number} [opts.limit]   合并后的总条数上限
 * @returns {Promise<{ok: boolean, keyword: string, items: Array, sources: Array, okCount: number, failCount: number}>}
 *   ok=false ⇒ **没有一个源成功**（网络/CORS/全被挡）；ok=true + items=[] ⇒ 真的没搜到。
 */
async function searchNews(opts) {
  const o = opts || {};
  const keyword = normalizeKeyword(o.keyword);
  const fetchText = o.fetchText;
  const sources = Array.isArray(o.sources) && o.sources.length ? o.sources : NEWS_SEARCH_SOURCES;
  const perSource = Number(o.perSource) > 0 ? Math.floor(Number(o.perSource)) : DEFAULT_PER_SOURCE;
  const timeoutMs = Number(o.timeoutMs) > 0 ? Math.floor(Number(o.timeoutMs)) : DEFAULT_TIMEOUT_MS;
  const limit = Number(o.limit) > 0 ? Math.floor(Number(o.limit)) : 30;

  if (!keyword || typeof fetchText !== 'function') {
    return { ok: false, keyword, items: [], sources: [], okCount: 0, failCount: sources.length };
  }

  // 延迟 require：只有真正搜索时才加载归一化模块（与 boards 的注入式取数同一风格）
  const { normalizeList } = require('./hot-boards.js');

  const results = await Promise.all(
    sources.map(async (source) => {
      const t0 = Date.now();
      try {
        const text = await fetchText(buildSourceUrl(source, keyword, perSource), {
          accept: 'application/json',
          timeoutMs
        });
        const parsed = parseWpPosts(source, text);
        const list = normalizeList(parsed, perSource).map((it) => ({
          ...it,
          source: source.name,
          tag: source.tag
        }));
        return {
          id: source.id,
          name: source.name,
          ok: true,
          reason: '',
          ms: Date.now() - t0,
          count: list.length,
          items: list
        };
      } catch (err) {
        return {
          id: source.id,
          name: source.name,
          ok: false,
          reason: classifySearchError(err),
          ms: Date.now() - t0,
          count: 0,
          items: []
        };
      }
    })
  );

  const okCount = results.filter((r) => r.ok).length;
  const failCount = results.length - okCount;

  // 合并：按 url 去重（WP 同一文章可能在多个源出现），按发布时间倒序，无时间的排末尾。
  const seen = Object.create(null);
  const merged = [];
  for (let i = 0; i < results.length; i++) {
    const items = results[i].items;
    for (let j = 0; j < items.length; j++) {
      const it = items[j];
      const key = String(it.url || '').replace(/[?#].*$/, '').replace(/\/+$/, '');
      if (!key || seen[key]) continue;
      seen[key] = true;
      merged.push(it);
    }
  }
  merged.sort((a, b) => {
    const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  return {
    ok: okCount > 0,
    keyword,
    items: merged.slice(0, limit),
    sources: results.map((r) => ({ id: r.id, name: r.name, ok: r.ok, reason: r.reason, ms: r.ms, count: r.count })),
    okCount,
    failCount
  };
}

module.exports = {
  NEWS_SEARCH_SOURCES,
  DEFAULT_PER_SOURCE,
  DEFAULT_TIMEOUT_MS,
  SEARCH_KEYWORD_MAX,
  normalizeKeyword,
  buildSourceUrl,
  parseWpPosts,
  classifySearchError,
  searchNews
};
