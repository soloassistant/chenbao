// =============================================================================
// .tools/boards-core.js —— 热榜板块的「零依赖 · 线上可跑」取数实现
// =============================================================================
//
// 【为什么有这个文件】
// 热榜此前只有一条取数路径：本机 .tools/DailyHotApi 服务（http://127.0.0.1:6688）。
// 但 GitHub Actions 的 runner **够不到本机 127.0.0.1** —— 于是每天定时刷新的
// GitHub Pages 线上站点永远拿不到热榜（.tools/fetch-data.js 里也留了这条已知差异的说明）。
// 本文件把「不需要 cookie / 不需要签名、裸请求就能取到」的板块做成**直接打上游**的实现，
// 让线上定时任务也能取到热榜，不再依赖本机服务。
//
// 【为什么只做这些】（下表是 2026-09-28 用**不带 cookie 的裸请求**实测的结果，2026-12-09 复测补两行）
//
//   板块            上游                                              实测结论
//   ---------------------------------------------------------------------------------------
//   HelloGitHub    https://abroad.hellogithub.com/v1/?sort_by=all      ✅ 200 / 12KB / 抽得出标题
//   果壳           https://www.guokr.com/beta/proxy/science_api/...    ✅ 200 / 63KB
//   数字尾巴       https://opser.api.dgtle.com/v2/news/index            ✅ 200 / 21KB
//   B站热榜        https://api.bilibili.com/x/web-interface/ranking/v2 ✅ 200 / 149KB（无需 WBI 签名）
//   百度热点       https://top.baidu.com/board?tab=realtime            ✅ 200 / 190KB（HTML 内嵌 JSON）
//   豆瓣电影       https://movie.douban.com/chart                      ✅ 200 / 50KB（服务端渲染 HTML）
//   微博热搜       https://weibo.com/ajax/side/hotSearch               ❌ 403 Forbidden（拒绝无 cookie 访问）
//   抖音热点       https://www.douyin.com/aweme/v1/web/hot/search/...  ❌ http 200 但 **0 字节**（需先取 cookie）
//
// ★ 2026-12-09 复测并**改口**：上面这张表是 2026-09-28 的读数，其中「知乎热榜 ❌ fetch failed」
//   已经过时 —— 用同样的裸请求（不带 cookie、不带 key）实测：
//     https://api.zhihu.com/topstory/hot-lists/total?limit=50   ✅ 200 / 57KB / 30 条 / 168ms
//     https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc ✅ 200 / 130KB / 50 条 / 160ms
//   两轮复测均 PASS（见 Bunny 产物 probe-sources-round{1,2}.json）。二者已加入 ROUTES。
//   注意知乎**走 api.zhihu.com**：www.zhihu.com/api/v3/... 同一个榜单返回
//   401 {"code":101,"name":"AuthenticationError"} ⇒ 「知乎要登录」这个结论只对 v3 成立。
//   微博仍然是 403（移动端 m.weibo.cn 回落成 HTML 登录页），**保持不实现** —— 那需要 cookie，
//   属于「要登录才看得到的内容」，按边界不抓、也不做绕反爬。
//
// ★ 2026-12-10 扩源实测（上海 / 中国移动 AS24400，裸请求，8s 超时；每个候选连打 2~3 次）：
//     https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar        ✅ 3/3 200 / 101KB / hotNews 20 条
//     https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=50     ✅ 3/3 200 / 474KB / newslist 51 条
//     https://api.juejin.cn/content_api/v1/content/article_rank?...     ✅ 3/3 200 /  41KB / 20 条
//     https://hn.algolia.com/api/v1/search?tags=front_page              ✅ 3/3 200 /  21KB / 20 条（国外组）
//     https://techcrunch.com/feed/                                      ✅ 3/3 200 /  17KB / 20 条（国外组）
//     https://feeds.npr.org/1001/rss.xml                                ✅ 3/3 200 /  15KB / 10 条（国外组）
//   ❌ 试过但不接（同一时段、同样本机网络）：
//     news.ycombinator.com / trends.google.com / feeds.bbci.co.uk / www.reuters.com /
//     theguardian.com / rss.nytimes.com / aljazeera.com / rss.dw.com —— 8s 超时或握手失败
//     （Google 系与多家国际媒体在国内直连不可达；firebaseio 虽通但要 1+10 次请求，改用 Algolia）
//     engadget.com/rss.xml 202 空体；v2ex.com 超时；top.sina.com.cn 404；ithome.com/rank/ 404
//   ⇒ 国内云环境**不要**再加这几家：接进去就是一条永远只走降级的板块。
//   国外组的展示由前端按时区决定（src/utils/region.ts），与抓取无关：照样抓、照样进快照。
//
// 拿不到的那两个（微博/抖音）**不在本文件实现**。
// 不要试图硬来：不内置任何 cookie、不伪造签名、不用第三方镜像站 —— 那类做法要么违法
// 平台条款/随时失效，要么等于把「热榜」变成不可控的第三方中间层。它们保持只在
// 本机 DailyHotApi 路径可用（见 .tools/static-server.js 的 hotBoard 清单）。
//
// 【这不是第四份实现，而是**唯一一份线上实现**】
// 本仓库已经有三处「源清单/取数」代码，每多抄一份就必然发散（.tools/static-server.js:280
// 与 .tools/fetch-data.js:62 都为此写过教训）。所以本文件的口径必须与现有实现**逐字对齐**：
//   · hash 算法与 .tools/fetch-data.js:19 完全一致（h*31 + charCode，>>>0，base36）
//   · 统一条目的 id / summary / source / tags 口径与 .tools/static-server.js:257 的
//     `hotBoard()` 完全同构 —— 同一条热榜无论在线上还是本机，算出的 id 与文案都一样。
// 本文件只做「取到 + 解析成统一条目」，**不做**聚合、去重、新鲜度闸门、AI 精选 ——
// 那些在集成侧（lead 把 fetchAllBoards() 接进取数链路时）复用已有实现，不在此重复。
//
// 【本文件不依赖任何第三方包】
// 只用 Node 内建（AbortController）+ 全局 fetch（Node 18+；Actions runner 与 Node 20 都可用）。
// 不引入 cheerio / jsdom：百度与豆瓣两处 HTML 用**定宽正则 + 容错解析**搞定，见各自解析函数。
//
// 自测：node .tools/boards-core.js --probe
// =============================================================================

'use strict';

/** 单板块超时（ms）。**必须**与生产 fetchText 的 8000ms 一致：
 *  超了这个数就等于「上线即失败」（.tools/board-probe.ts 里同名门槛的由来）。 */
const DEFAULT_TIMEOUT_MS = 8000;

/** 每板块默认取几条。与生产每源 10 条一致（static-server.js / fetch-data.js 都是 10）。 */
const DEFAULT_LIMIT = 10;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const ACCEPT_LANG = 'zh-CN,zh;q=0.9,en;q=0.8';

/** 与 .tools/fetch-data.js / .tools/static-server.js 同一个 hash 口径（base36、无符号）。 */
function hash(s) {
  let h = 0;
  const str = String(s);
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** 造一个带可读 reason 的错误。reason 会一路冒泡到 statuses[].reason。 */
function fail(reason, detail) {
  const e = new Error(reason);
  e.reason = reason;
  if (detail) e.detail = String(detail);
  return e;
}

/**
 * 取文本。超时用 AbortController（不用 Promise.race：race 在超时后请求仍在跑，
 * 不会释放连接；AbortController 会真正中断）。
 * @param {string} url
 * @param {{accept?:string, timeoutMs?:number, trace?:object, fetchImpl?:Function}} [opts]
 */
async function fetchText(url, opts) {
  const o = opts || {};
  const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const doFetch = o.fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw fail('no-fetch', 'global fetch 不可用（需 Node 18+）');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await doFetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: o.accept || ACCEPT_JSON,
        'Accept-Language': ACCEPT_LANG
      },
      redirect: 'follow',
      signal: ctrl.signal
    });
    if (o.trace) o.trace.http = res.status;
    if (!res.ok) throw fail('http-' + res.status);
    const text = await res.text();
    if (o.trace) o.trace.bytes = text.length;
    return text;
  } catch (e) {
    if (e && e.reason) throw e; // 已经是我们自己的可读 reason
    if (e && (e.name === 'AbortError' || /aborted/i.test(String(e.message)))) throw fail('timeout');
    const x = fail('network', (e && e.message) || e);
    throw x;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// 各板块解析器
//
// 契约：入参是上游响应的**原文**，出参是数组，每项形如
//   { title, url, mobileUrl, hot, desc }
// 字段允许缺失/为空串 —— 归一与兜底在 normalizeList() 里统一做，解析器本身不做防御式判断。
// 解析器**不允许**因为结构变化而抛「看不懂」的错：抽不到就返回 []，
// 由上方把 reason 记成 empty-parse（真抛了则记 parse-error）。
// ---------------------------------------------------------------------------

/* 解析与取数实现住在云函数目录（cloudfunctions/webSearch/hot-boards.js）：
 *   ① 微信云开发只打包 cloudfunctions/<name>/ 这棵子树，放在别处部署后 require 不到；
 *   ② H5 与小程序必须是**同一份**解析逻辑，否则同一个榜单两处解析迟早分叉。
 * 本文件只保留 H5/CI 特有的部分：Node fetch 取文本、统一条目构造（id/source/tags）、CLI 自测。 */
const {
  BOARD_DEFS: ROUTES,
  normalizeList,
  fetchBoardRaw,
  fetchBoards
} = require('../cloudfunctions/webSearch/hot-boards.js');

const BOARDS = ROUTES.map((b) => ({ id: b.id, label: b.label, tag: b.tag, group: b.group || '' }));

/**
 * 取单个板块。
 *
 * **契约：对上游的任何问题都不抛异常，一律返回数组**（取不到就是 []）。
 * 失败原因不丢，而是写进 opts.trace.reason（见下）—— 这样调用方拿到的永远是
 * 声明好的 Array 形状，同时 reason 又能在 fetchAllBoards / --probe 里如实上报。
 * 唯一会抛的是 `unknown-board`：那是调用方把 id 传错了（编码错误），不是上游状况。
 *
 * @param {string} id BOARDS 里的 id
 * @param {{limitPerBoard?:number, timeoutMs?:number, trace?:object,
 *          urlOverride?:Object<string,string>, fetch?:Function}} [opts]
 *   trace   —— 传入一个对象即可回读 { http, bytes, reason }，用于诊断与自测。
 *   urlOverride / fetch —— 给测试留的缝：不动线上代码、不真打生产 URL 也能做容错演练。
 * @returns {Promise<Array<{title:string,url:string,mobileUrl:string,hot:string,desc:string}>>}
 */
async function fetchBoard(id, opts) {
  const o = opts || {};
  const src = ROUTES.find((b) => b.id === id);
  if (!src) throw fail('unknown-board', id);
  const limit = Number(o.limitPerBoard) > 0 ? Number(o.limitPerBoard) : DEFAULT_LIMIT;
  const url = (o.urlOverride && o.urlOverride[id]) || src.url;

  try {
    const text = await fetchText(url, {
      accept: src.accept,
      timeoutMs: o.timeoutMs,
      trace: o.trace,
      fetchImpl: o.fetch
    });
    // 解析器本身也只返回数组；它若抛（JSON 坏 / 结构完全变了），在这里归类成可读 reason
    return normalizeList(src.parse(text, limit), limit);
  } catch (e) {
    const reason = (e && e.reason) || (src.kind === 'json' ? 'json-parse' : 'parse-error');
    if (o.trace) o.trace.reason = reason;
    return [];
  }
}

/**
 * 并发取全部板块 → 统一条目 + 状态。
 *
 * 关键性质：
 *   · **单个板块失败绝不影响其他板块**（每个板块各自 try/catch，Promise.all 只等不炸）
 *   · items 按 BOARDS 顺序**按板块分组**输出（板块内保持上游排名），
 *     是否跨板块轮询交错由集成侧的既有合并逻辑决定 —— 本文件不重复实现那套。
 *   · 统一条目口径与 .tools/static-server.js:257 的 hotBoard() 完全一致：
 *     id = 'hot_' + hash(label + title)、summary = "<label> 第 N 位[ · 热度 X]"、
 *     source = label、tags = ['热榜', tag]。
 *
 *   · `skipIds`（2026-12-09 新增）：退避窗口内**不发请求**的板块 id —— 由调用方按
 *     「连续失败次数」算出来（见 .tools/fetch-data.js 的 boardBackoff()）。
 *     被跳过的板块在 statuses 里 ok=false、reason='backoff'，调用方据此沿用上次成功数据。
 *     这里只管「不请求」，不持有任何状态：状态属于快照文件，本模块保持无状态。
 *
 *   · `boards`（2026-12-09 新增）：**按板块分组**的原始列表（含 rank），供「实时热榜」
 *     榜单 UI 直接用。items 是混进资讯流的统一条目，两者视角不同，别合并。
 *
 * @returns {Promise<{items:Array, statuses:Array<{id:string,label:string,ok:boolean,count:number,reason:string,ms:number}>,
 *                    boards:Array<{id:string,label:string,tag:string,ok:boolean,reason:string,ms:number,list:Array}>}>}
 */
/**
 * 并发取全部板块 → 统一条目 + 状态。
 *
 * 关键性质：
 *   · **单个板块失败绝不影响其他板块**（取数循环在 hot-boards.js，单板块 try/catch）
 *   · items 按 BOARDS 顺序**按板块分组**输出（板块内保持上游排名），
 *     是否跨板块轮询交错由集成侧的既有合并逻辑决定 —— 本文件不重复实现那套。
 *   · 统一条目口径与 .tools/static-server.js:257 的 hotBoard() 完全一致：
 *     id = 'hot_' + hash(label + title)、summary = "<label> 第 N 位[ · 热度 X]"、
 *     source = label、tags = ['热榜', tag]。
 *
 *   · `skipIds`（2026-12-09）：退避窗口内**不发请求**的板块 id —— 由调用方按
 *     「连续失败次数」算出来（见 .tools/fetch-data.js 的 boardBackoff()）。
 *     被跳过的板块在 statuses 里 ok=false、reason='backoff'，调用方据此沿用上次成功数据。
 *     这里只管「不请求」，不持有任何状态：状态属于快照文件，本模块保持无状态。
 *
 *   · `boards`（2026-12-09）：**按板块分组**的原始列表（含 rank），供「实时热榜」
 *     榜单 UI 直接用。items 是混进资讯流的统一条目，两者视角不同，别合并。
 *
 * @returns {Promise<{items:Array, statuses:Array<{id:string,label:string,ok:boolean,count:number,reason:string,ms:number}>,
 *                    boards:Array<{id:string,label:string,tag:string,ok:boolean,reason:string,ms:number,list:Array}>}>}
 */
async function fetchAllBoards(opts) {
  const o = opts || {};
  const { boards: results } = await fetchBoards({
    defs: ROUTES,
    limitPerBoard: o.limitPerBoard,
    timeoutMs: o.timeoutMs,
    skipIds: o.skipIds,
    urlOverride: o.urlOverride,
    fetchText: (url, fo) =>
      fetchText(url, {
        accept: fo && fo.accept,
        timeoutMs: o.timeoutMs,
        trace: o.trace,
        fetchImpl: o.fetch
      })
  });

  const items = [];
  const statuses = [];
  const boards = [];
  for (const r of results) {
    boards.push({
      id: r.id,
      label: r.label,
      tag: r.tag,
      group: r.group || '',
      ok: r.ok,
      reason: r.reason,
      ms: r.ms,
      list: r.list
    });
    // ★ 国外组（group=world）只进「榜单」视角，**不进资讯流的统一条目**（2026-12-10）：
    //   items 会在国内被直接渲染成热点卡，混进去就等于「国内默认看到外文标题」，
    //   与「只在境外展示国外组」的约定相反。榜单视角由前端按时区决定渲不渲染。
    if (r.group === 'world') {
      statuses.push({ id: r.id, label: r.label, ok: r.ok, count: r.list.length, reason: r.reason, ms: r.ms });
      continue;
    }
    for (let i = 0; i < r.list.length; i++) {
      const it = r.list[i];
      items.push({
        id: 'hot_' + hash(r.label + it.title),
        title: it.title,
        summary: r.label + ' 第 ' + (i + 1) + ' 位' + (it.hot ? ' · 热度 ' + it.hot : ''),
        source: r.label,
        url: it.mobileUrl || it.url || '',
        // 综合榜 tag 为空 → 只挂 ['热榜']，前端 categoryOf() 归为「综合热榜」（与 static-server 同口径）
        tags: r.tag ? ['热榜', r.tag] : ['热榜'],
        // 视频元信息（仅 B站热榜有，其余板块为 undefined ⇒ 键不存在）
        // 有了它，热点列表里那 10 条 B站条目才有封面，UI 的 <Image lazyLoad> 才有 src 可用。
        ...(it.image ? { image: it.image } : {}),
        ...(it.duration ? { duration: it.duration } : {}),
        ...(it.author ? { author: it.author } : {}),
        ...(it.play ? { play: it.play } : {}),
        ...(it.bvid ? { bvid: it.bvid } : {}),
        ...(it.publishedAt ? { publishedAt: it.publishedAt } : {}),
        // 板块自带描述（仅部分板块有）：此前被整个丢掉，条目只剩「XX 榜 第 N 位 · 热度 X」这种
        // 榜单位置串。留着它，视频条目才有可读的正文（见 .tools/fetch-data.js 的 videos 产出）。
        ...(it.desc ? { desc: it.desc } : {})
      });
    }
    statuses.push({
      id: r.id,
      label: r.label,
      ok: r.ok,
      count: r.list.length,
      reason: r.reason,
      ms: r.ms
    });
  }

  return { items, statuses, boards };
}

// ---------------------------------------------------------------------------
// CLI 自测：node .tools/boards-core.js --probe
//
// 逐板块打印 http / 耗时 / 条数 / 前 2 条标题，**任一板块失败也继续跑完**，
// 末尾汇总「可用 N/6」。因为要如实读耗时，这里**串行**跑（并发会互相争带宽，
// 耗时读数会失真）；并发能力由随后的 fetchAllBoards() 单独验证。
// 退出码：6 个全可用 → 0，否则 1（便于接进 CI 当门槛）。
// ---------------------------------------------------------------------------
async function probe() {
  console.log(
    '[boards-core] 逐板块探测 · 超时 ' + DEFAULT_TIMEOUT_MS + 'ms · 每板块 ' + DEFAULT_LIMIT + ' 条 · 共 ' + BOARDS.length + ' 个板块'
  );
  let okCount = 0;
  for (const board of BOARDS) {
    const trace = {};
    const t0 = Date.now();
    let list = [];
    let reason = '';
    try {
      list = await fetchBoard(board.id, { trace });
      if (!list.length) reason = trace.reason || 'empty-parse';
    } catch (e) {
      reason = (e && e.reason) || 'unknown';
    }
    const ms = Date.now() - t0;
    const ok = list.length > 0;
    if (ok) okCount++;
    const flags = [];
    if (ok && list.length < 5) flags.push('⚠ 条数<5');
    if (ms > DEFAULT_TIMEOUT_MS) flags.push('⚠ 超过 ' + DEFAULT_TIMEOUT_MS + 'ms');
    console.log(
      '  [' + (ok ? 'OK  ' : 'FAIL') + '] ' +
        board.id.padEnd(13) + board.label.padEnd(11) +
        ' http=' + String(trace.http == null ? '-' : trace.http).padEnd(4) +
        ' ' + String(ms).padStart(5) + 'ms' +
        ' 条数=' + String(list.length).padStart(2) +
        (reason ? '  reason=' + reason : '') +
        (flags.length ? '  ' + flags.join(' ') : '')
    );
    for (const t of list.slice(0, 2)) console.log('           - ' + t.title.slice(0, 60));
  }
  console.log('\n[boards-core] 可用 ' + okCount + '/' + BOARDS.length);

  // 顺便验证生产路径（并发 + 状态 + 统一条目），并留一份形状样例
  const { items, statuses } = await fetchAllBoards();
  console.log('[boards-core] fetchAllBoards() 统一条目 ' + items.length + ' 条');
  console.log('[boards-core] statuses = ' + JSON.stringify(statuses, null, 2));
  console.log('[boards-core] 前 2 条统一条目 = ' + JSON.stringify(items.slice(0, 2), null, 2));

  process.exit(okCount === BOARDS.length ? 0 : 1);
}

if (require.main === module && process.argv.indexOf('--probe') > -1) {
  probe().catch((e) => {
    console.error('[boards-core] probe 致命错误：' + ((e && e.message) || e));
    process.exit(1);
  });
}

module.exports = { BOARDS, fetchBoard, fetchAllBoards };
