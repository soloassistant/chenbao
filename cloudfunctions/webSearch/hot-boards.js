// =============================================================================
// cloudfunctions/webSearch/hot-boards.js —— 热榜板块的解析与取数（**唯一实现**）
// =============================================================================
//
// 【为什么住在云函数目录里】
//   微信云开发打包云函数时只带 cloudfunctions/<name>/ 这一棵子树 —— 放在仓库别处会
//   在部署后 require 不到。而 H5 的产出链路（.tools/boards-core.js）又要与小程序
//   用同一份解析逻辑，否则「同一个榜单两种解析」迟早分叉（本仓库为此吃过多次亏）。
//   因此：实现住在这里，H5 侧 require 它，云函数侧也 require 它。
//
// 【本文件不 require 任何外部模块】纯函数 + 注入式取数：
//   fetchText(url, { accept, timeoutMs }) => Promise<string>
//   · H5/CI：boards-core 用全局 fetch + AbortController
//   · 云函数：index.js 用 https.get（微信云开发的 Node 运行时**没有全局 fetch**，
//     该函数本来就自带 fetchText，见 index.js:226）
//
// 【契约】（与抽出前逐字一致，改动请同步跑 node .tools/boards-core.js --probe）
//   · 解析器只返回数组，条目形如 { title, url, mobileUrl, hot, desc, ...可选 }
//   · 单板块失败不抛：fetchBoards 以 { ok:false, reason } 上报
//
// 文件头原注释（板块可用性实测）保留在 .tools/boards-core.js。

/** 每板块默认取几条：与生产每源 10 条一致（.tools/fetch-data.js 的 RSS_PER_SOURCE）。 */
const DEFAULT_LIMIT = 10;

const ACCEPT_JSON = 'application/json, text/plain, */*';
const ACCEPT_HTML = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
/** RSS 2.0 的 Accept。三个国外源里 TechCrunch / NPR 走 RSS：
 *  只给 JSON 的 Accept 会被部分 CDN 判成「不认的内容类型」直接 406/空体。 */
const ACCEPT_XML = 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8';

/** 板块分组：**只在境外展示**的一组（2026-12-10）。
 *
 *  ★ 分组只影响**展示**，不影响抓取：这三个源照样由服务端定时抓取、照样进快照/缓存，
 *    失败照样按板块降级。前端按设备时区决定要不要渲染这一组（见 src/utils/region.ts），
 *    国内默认不显示，人到境外才出现 —— 这样国内用户不会在中文榜里突然看到一排外文标题，
 *    而国外用户可以拿到同一份快照里的国际榜。
 *
 *  ★ 为什么必须「服务端抓、客户端只做显示开关」：H5 是静态快照 + 小程序走云函数，
 *    两端都不直连源站（CORS 与一致性），所以「境外才显示」不能靠客户端直接去抓。 */
const GROUP_WORLD = 'world';

/** 常见命名实体（只收上游实际会用的那批；未登记的原样保留，不猜）。 */
const NAMED_ENTITIES = {
  nbsp: ' ',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  middot: '·',
  times: '×',
  bull: '•'
};

/** 实体解码：命名实体 + 十进制/十六进制数字实体。
 *  为什么必须支持数字实体：WordPress REST 的 title.rendered 会把弯引号/破折号输出成
 *  `&#8216;` / `&#8211;`，只认 `&#39;` 的话搜出来的标题会原样带一串 `&#8216;`。
 *  非法码点（0 / 代理区 / > U+10FFFF）原样保留 —— 解不出来的宁可留着，也不猜一个字符。 */
function decodeEntities(s) {
  return String(s == null ? '' : s).replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, body) => {
    if (body.charAt(0) === '#') {
      const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
      const n = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return m;
      try {
        return String.fromCodePoint(n);
      } catch (e) {
        return m;
      }
    }
    const v = NAMED_ENTITIES[body.toLowerCase()];
    return v == null ? m : v;
  });
}

/** 文本归一：解码常见实体 → 剥标签 → 折叠空白 → trim。
 *  这不是洁癖：数字尾巴的 title 实测带回车换行前缀（"\r\n智美新境，越级而来。智能…"），
 *  不压平会污染标题，也会污染由 title 求出的 id。 */
function wash(s) {
  // 命名实体与数字实体统一走 decodeEntities（NAMED_ENTITIES 含 nbsp/lt/gt/quot/apos/amp，
  // 数字实体含十进制与 &#x 十六进制，非法码点原样保留），两条分支的解码口径在这里合一。
  return decodeEntities(s)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}


/** HelloGitHub：JSON，条目在 data[]；item_id 是仓库 id（字符串 hash），
 *  链接形如 https://hellogithub.com/repository/<item_id>。hot 用 clicks_total。 */
function parseHelloGitHub(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data) ? d.data : [];
  return arr.map((it) => {
    const repoId = it && it.item_id != null ? String(it.item_id) : '';
    const url = repoId ? 'https://hellogithub.com/repository/' + repoId : '';
    return {
      title: it && (it.title || it.name),
      url,
      mobileUrl: url,
      hot: it && it.clicks_total,
      desc: it && it.summary
    };
  });
}

/** 果壳：JSON，**顶层就是数组**（不是 {data:[]}）。
 *  实测 summary 全为空串，故 desc 常常为空 —— 如实呈现，不拿别的字段冒充。
 *  hot 用 replies_count（实测多为 0，0 视作无热度）。 */
function parseGuokr(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d) ? d : Array.isArray(d && d.result) ? d.result : [];
  return arr.map((it) => {
    const id = it && it.id != null ? String(it.id) : '';
    const url = id ? 'https://www.guokr.com/article/' + id : '';
    const replies = Number(it && it.replies_count);
    return {
      title: it && it.title,
      url,
      mobileUrl: url,
      hot: replies > 0 ? String(replies) : '',
      desc: it && it.summary
    };
  });
}

/** 数字尾巴：JSON，条目在顶层 items[]（注意不是 data/result）。
 *  链接形如 https://www.dgtle.com/news-<id>-<type>.html，type 实测取值 14 / 5。
 *  hot 留空：上游只有 liketimes(0~1) / membernum / commentnum，都不是「热度」，不硬凑。 */
function parseDgtle(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.items) ? d.items : [];
  return arr.map((it) => {
    const id = it && it.id != null ? String(it.id) : '';
    const type = it && it.type != null ? String(it.type) : '';
    const url = id ? 'https://www.dgtle.com/news-' + id + '-' + type + '.html' : '';
    return {
      title: it && it.title,
      url,
      mobileUrl: url,
      hot: '',
      desc: it && (it.content || it.cate_name)
    };
  });
}

/** 秒 → mm:ss / h:mm:ss（B站 ranking/v2 的 duration 是**秒数**，实测 3435 = 57:15）。
 *  口径与前端 src/utils/videoNews.ts 的 safeDuration（mm:ss|h:mm:ss）一致。 */
function formatDuration(sec) {
  const s = Number(sec);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.floor(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(ss)}` : `${m}:${pad(ss)}`;
}

/** B站热榜：JSON data.list[]；**实测无需 WBI 签名**，裸请求即可。
 *  链接优先 short_link_v2（形如 https://b23.tv/BV14Baa6JENd，本身已是移动短链），
 *  兜底 https://www.bilibili.com/video/<bvid>。hot 用 stat.view（播放量）。
 *
 *  2026-10-30：补齐**视频元信息**（封面 / 时长 / UP主 / 播放量 / 发布时间）。
 *  之前这五样被整个丢掉 —— 于是线上热点里那 10 条 B站热榜条目**一张封面都没有**，
 *  「热点 + 短视频」这个组合在数据层根本没有素材。现在补上：
 *  ① 封面 pic（B站给的是 http://，统一升 https://，否则 H5 页面在 https 下会被浏览器拦成混合内容）；
 *  ② 时长 duration（**秒数**，转 mm:ss / h:mm:ss）；
 *  ③ UP主 owner.name（旧接口字段 author 兜底）；
 *  ④ 播放量 stat.view（数值型，供前端 formatPlayCount 格式化）；
 *  ⑤ 发布时间 pubdate（unix 秒 → ISO）。
 *  这些字段**只在 B站板块存在**，其余板块为 undefined —— 形状兼容，不影响别的板块。 */
function parseBilibili(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data && d.data.list) ? d.data.list : [];
  return arr.map((it) => {
    const bvid = it && it.bvid ? String(it.bvid) : '';
    const short = it && it.short_link_v2 ? String(it.short_link_v2) : '';
    const url = short || (bvid ? 'https://www.bilibili.com/video/' + bvid : '');
    const view = it && it.stat && it.stat.view;
    const pic = it && typeof it.pic === 'string' ? it.pic.replace(/^http:/, 'https:') : '';
    const duration = formatDuration(it && it.duration);
    const owner = it && it.owner && typeof it.owner.name === 'string' ? it.owner.name : '';
    const legacyAuthor = it && typeof it.author === 'string' ? it.author : '';
    const pubSec = Number(it && it.pubdate);
    const publishedAt =
      Number.isFinite(pubSec) && pubSec > 0 ? new Date(pubSec * 1000).toISOString() : '';
    return {
      title: it && it.title,
      url,
      mobileUrl: url,
      hot: view == null ? '' : String(view),
      desc: it && it.desc,
      image: pic,
      duration,
      author: owner || legacyAuthor,
      play: typeof view === 'number' && Number.isFinite(view) ? view : undefined,
      publishedAt,
      // bvid：视频页规范标识。链接可能是 b23.tv 短链（前端白名单只认 bilibili.com/video/BV… 形态），
      // 所以规范 URL 要靠 bvid 重建，不能靠短链。
      bvid
    };
  });
}

/** 百度热点：数据不在接口里，而是**页面 HTML 的注释节点**里内嵌一段 JSON：
 *      <!--s-data:{"data":{"cards":[{"component":"hotList","content":[...]}]}}-->
 *  实测该注释块长达 ~44KB / 51 个条目。这里用 matchAll 抓全部 s-data 块并**逐块容错**
 *  （单块 JSON 坏掉只跳过该块，不影响其他块）。条目字段：word/query 标题、
 *  desc 摘要、hotScore 热度、url 与 rawUrl 链接。 */
function parseBaidu(text) {
  const items = [];
  const re = /<!--s-data:([\s\S]*?)-->/g;
  let m;
  while ((m = re.exec(String(text)))) {
    let d;
    try {
      d = JSON.parse(m[1]);
    } catch (e) {
      continue; // 单块坏 → 跳过，不拖垮整板块
    }
    const cards = d && d.data && Array.isArray(d.data.cards) ? d.data.cards : [];
    for (const card of cards) {
      const content = card && Array.isArray(card.content) ? card.content : [];
      for (const e of content) {
        if (!e) continue;
        items.push({
          title: e.word || e.query,
          url: e.url || e.rawUrl || '',
          mobileUrl: e.rawUrl || e.url || '',
          hot: e.hotScore == null ? '' : String(e.hotScore),
          desc: e.desc
        });
      }
    }
  }
  return items;
}

/** 知乎热榜：官方 JSON，条目在 data[]，正文标题在 target.title。
 *
 *  ★ 链接必须用 **target.url 字符串重写**，不能用 target.id 拼：
 *    该 id 是 19 位整数（如 2113732610417504694），JSON.parse 成 number 会丢精度
 *    （实测解析成 2113732610417504800 ⇒ 拼出的链接指向一个不存在的问题）。
 *    target.url 是字符串形态的精确 id，重写 host 即可得到规范页。
 *
 *  hot 取 detail_text（"1771 万热度"）：它已经是给人看的形态，不再自己算。 */
function parseZhihu(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data) ? d.data : [];
  return arr.map((it) => {
    const t = (it && it.target) || {};
    const raw = typeof t.url === 'string' ? t.url : '';
    const url = raw
      .replace('https://api.zhihu.com/questions/', 'https://www.zhihu.com/question/')
      .replace('https://api.zhihu.com/articles/', 'https://zhuanlan.zhihu.com/p/');
    return {
      title: t.title,
      url,
      mobileUrl: url,
      hot: it && it.detail_text,
      desc: t.excerpt
    };
  });
}

/** 头条热榜：官方 hot-board JSON，条目在 data[]；字段是大写开头的 Title/Url/HotValue。
 *  Url 自带追踪参数（log_pb/base64），原样保留 —— 去掉参数反而可能打不开。 */
function parseToutiao(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data) ? d.data : [];
  return arr.map((it) => {
    const url = it && typeof it.Url === 'string' ? it.Url : '';
    const hot = it && it.HotValue != null ? it.HotValue : '';
    return {
      title: it && it.Title,
      url,
      mobileUrl: url,
      hot: hot === '' ? '' : String(hot),
      desc: it && it.Abstract
    };
  });
}

/** 豆瓣电影：服务端渲染 HTML，热门榜条目是 <tr class="item"> 行。
 *  用正则抽取（不引 cheerio）：按行切分再在**行内定长窗口**里找 `<a class="nbg" href title>`。
 *  坑（实测）：a 标签属性间是**两个空格**（`class="nbg" href="…"  title="…"`），
 *  所以属性间必须用 \s+ 而不是单个空格，否则 10 行一条都抽不出来。
 *  顺带把评分/评价人数塞进 desc（豆瓣的 rating 不是「热度」，故 hot 留空）。 */
function parseDouban(text) {
  const chunks = String(text).split(/<tr\s+class="item">/).slice(1);
  const out = [];
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 2000); // 行内定长窗口，避免跨行误抓
    const a = seg.match(/<a\s+class="nbg"\s+href="([^"]+)"\s+title="([^"]*)"/);
    if (!a) continue;
    const rating = (seg.match(/<span\s+class="rating_nums">([^<]*)<\/span>/) || [])[1] || '';
    const votes = (seg.match(/<span\s+class="pl">\(?([^<)]*?)\)?<\/span>/) || [])[1] || '';
    const parts = [];
    if (wash(rating)) parts.push('豆瓣评分 ' + wash(rating));
    if (wash(votes)) parts.push(wash(votes));
    out.push({
      title: a[2],
      url: a[1],
      mobileUrl: a[1],
      hot: '',
      desc: parts.join(' · ')
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 2026-12-10 新增的六个源（国内 3 + 国外 3）
//
// 每个源一个独立解析函数，原因不是洁癖：上游结构各不一样（右侧栏 JSON / 榜单 JSON /
// 文章榜 JSON / Algolia 检索 JSON / RSS 2.0），而且**一个源改坏不许影响别的源** ——
// 单源解析抛错在 fetchBoardRaw 里只会记成该板块的 reason，其他板块照跑。
//
// 所有新源都在 2026-12-10 用**不带 cookie、不带 key 的裸请求**实测过（两台口径见
// .tools/fixtures/hot-boards/meta.json 的 fetchedAt / http / 首两条标题），
// 没拿到 200 + 可解析条目的候选一律没进这张表（被拒清单见任务报告）。
// ---------------------------------------------------------------------------

/** 澎湃热榜：右侧栏 JSON 的 data.hotNews[]（实测 20 条）。
 *  链接优先用上游 link（外链时非空），否则用 contId 拼规范页。
 *  hot 取 **interactionNum（互动数）**：澎湃没有单一「热度」字段，praiseTimes 是点赞数，
 *  拿点赞冒充热度就会比别的榜低一个量级 —— 这里只用互动数，且 0 视作无热度。
 *  pubTime 是「14小时前」这种相对串，**不转绝对时间**（转了就是伪造），故不带 publishedAt。 */
function parseThepaper(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data && d.data.hotNews) ? d.data.hotNews : [];
  return arr.map((it) => {
    const id = it && it.contId != null ? String(it.contId) : '';
    const link = it && typeof it.link === 'string' ? it.link : '';
    const url = /^https?:\/\//.test(link) ? link : id ? 'https://www.thepaper.cn/newsDetail_forward_' + id : '';
    const hot = Number(it && it.interactionNum);
    return {
      title: it && it.name,
      url,
      mobileUrl: url,
      hot: Number.isFinite(hot) && hot > 0 ? String(hot) : '',
      desc: (it && it.nodeInfo && it.nodeInfo.name) || ''
    };
  });
}

/** 腾讯新闻热榜：idlist[0].newslist[]（实测 51 条，接口自称每 10 分钟更新）。
 *
 *  ★ 首条是**没有链接的说明项**（"腾讯新闻用户最关注的热点，每10分钟更新一次"），
 *    必须跳过：否则榜首位是一条永远打不开的提示，且会挤掉真正的第 10 名。
 *  ★ hot 留空：该接口只有 comments（评论数），不是热度，不硬凑。
 *  publishedAt 用 **timestamp（unix 秒）**，不用 time 字符串 —— "2026-12-10 20:48:57"
 *  不带时区，在云函数（UTC）与浏览器（+08）里 Date.parse 会差 8 小时。 */
function parseQqNews(text) {
  const d = JSON.parse(text);
  const groups = Array.isArray(d && d.idlist) ? d.idlist : [];
  const out = [];
  for (const g of groups) {
    const list = Array.isArray(g && g.newslist) ? g.newslist : [];
    for (const it of list) {
      const url = (it && (it.url || it.surl || it.short_url)) || '';
      if (!it || !url) continue; // 说明项 / 残缺项
      const sec = Number(it.timestamp);
      const publishedAt = Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : '';
      out.push({
        title: it.title || it.longtitle,
        url,
        mobileUrl: url,
        hot: '',
        desc: it.chlname || it.source || '',
        publishedAt
      });
    }
  }
  return out;
}

/** 掘金热榜：data[].content + content_counter.hot_rank（掘金自己的热度分）。
 *  链接用 content_id 拼 https://juejin.cn/post/<id>（接口不返回可点链接）。
 *  接口不返回发布时间（ctime 实测为 0），故不带 publishedAt。 */
function parseJuejin(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.data) ? d.data : [];
  return arr.map((it) => {
    const c = (it && it.content) || {};
    const id = c.content_id != null ? String(c.content_id) : '';
    const url = id ? 'https://juejin.cn/post/' + id : '';
    const rank = Number(it && it.content_counter && it.content_counter.hot_rank);
    return {
      title: c.title,
      url,
      mobileUrl: url,
      hot: Number.isFinite(rank) && rank > 0 ? String(rank) : '',
      desc: (it && it.author && it.author.name) || ''
    };
  });
}

/** RSS 2.0 的条目抽取（TechCrunch / NPR 共用）—— **不是第二份实现**：
 *  两个源的上游都是标准 RSS 2.0（<item><title><link><pubDate>），差异只在源名，
 *  所以由各自的解析函数传入源名，条目抽取只有这一份。
 *
 *  为什么不用 xml2js / cheerio：本文件「不 require 任何外部模块」是硬约束（云函数打包与
 *  H5/CI 两端共用），而 RSS 是机器生成的规整结构，定长窗口正则足够。
 *  抽不到就返回 []，由 fetchBoardRaw 记 empty-parse —— 解析器不抛「看不懂」。 */
function parseRssItems(text, sourceName) {
  const chunks = String(text).split(/<item[\s>]/).slice(1);
  const out = [];
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 4000); // 条目内定长窗口，避免跨条目误抓
    const t = seg.match(/<title[^>]*>([\s\S]*?)<\/title>/);
    const l = seg.match(/<link[^>]*>([\s\S]*?)<\/link>/);
    const p = seg.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/);
    const title = t ? wash(t[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '')) : '';
    const url = l ? wash(l[1].replace(/^<!\[CDATA\[/, '').replace(/\]\]>$/, '')) : '';
    const ts = p ? Date.parse(wash(p[1])) : NaN;
    out.push({
      title,
      url,
      mobileUrl: url,
      hot: '',
      desc: sourceName,
      publishedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : ''
    });
  }
  return out;
}

/** TechCrunch（科技媒体）：标准 RSS 2.0。hot 留空 —— RSS 里没有热度，只有发布时间。 */
function parseTechCrunch(text) {
  return parseRssItems(text, 'TechCrunch');
}

/** NPR（美国公共广播，综合新闻）：标准 RSS 2.0，字段与 TechCrunch 同构。 */
function parseNpr(text) {
  return parseRssItems(text, 'NPR');
}

/** Hacker News 首页（Algolia 的 front_page 快照，一次请求拿全）。
 *
 *  ★ 为什么不走官方 firebase（hacker-news.firebaseio.com/v0/topstories.json）：
 *    它只返回 500 个 id，取 10 条要 1+10 次请求 —— 对定时快照是 11 倍放大。
 *  ★ 为什么不走 news.ycombinator.com：2026-12-10 从国内实测 **8s 超时**（被墙），
 *    firebase / Algolia 两个接口反而 200（见 fixtures meta 的实测记录）。
 *  hot 用 points（HN 分数，本身就是热度）；publishedAt 用 created_at。 */
function parseHackerNews(text) {
  const d = JSON.parse(text);
  const arr = Array.isArray(d && d.hits) ? d.hits : [];
  return arr.map((it) => {
    const id = it && it.objectID != null ? String(it.objectID) : '';
    const ext = it && typeof it.url === 'string' ? it.url : '';
    // 纯文本帖（Ask HN 等）没有外链，落到 HN 讨论页
    const url = ext || (id ? 'https://news.ycombinator.com/item?id=' + id : '');
    const points = Number(it && it.points);
    const ts = it && it.created_at ? Date.parse(it.created_at) : NaN;
    return {
      title: it && (it.title || it.story_title),
      url,
      mobileUrl: url,
      hot: Number.isFinite(points) && points > 0 ? String(points) : '',
      desc: it && it.author ? 'by ' + it.author : '',
      publishedAt: Number.isFinite(ts) ? new Date(ts).toISOString() : ''
    };
  });
}

// ---------------------------------------------------------------------------
// 板块注册表 —— **唯一事实源**
// BOARD_DEFS 是唯一的板块注册表（.tools/boards-core.js 只从它派生 {id,label,tag}）
// 免得「公开清单」与「真实注册表」各自维护而发散（这仓库已经为此吃过两次亏）。
//
// tag 的取值：垂类榜填类目（开源 / 科学 / 数码 / 影视），**综合榜填空串**。
// 这与生产口径完全一致：.tools/static-server.js 的 hotBoard(route,label,limit,tag) 里，
// 综合榜（微博/知乎/百度/抖音/B站）**不传 tag**，条目 tags 只有 ['热榜']，前端 categoryOf()
// 因此把它们归为「综合热榜」一类；垂类榜才挂 ['热榜', 类目]。
// 2026-09-28 修正：本模块初版把 B站热榜/百度热点硬塞成「科技」，那会凭空造出一个假的科技类目、
// 并把综合榜的时政敞口伪装成垂类内容 —— 二者本质都是算法综合榜，必须还原为综合榜语义。
const BOARD_DEFS = [
  {
    id: 'hellogithub',
    label: 'HelloGitHub',
    tag: '开源',
    url: 'https://abroad.hellogithub.com/v1/?sort_by=all&tid=&page=1',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseHelloGitHub
  },
  {
    id: 'guokr',
    label: '果壳',
    tag: '科学',
    url: 'https://www.guokr.com/beta/proxy/science_api/articles?limit=30',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseGuokr
  },
  {
    id: 'dgtle',
    label: '数字尾巴',
    tag: '数码',
    url: 'https://opser.api.dgtle.com/v2/news/index',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseDgtle
  },
  {
    id: 'bilibili',
    label: 'B站热榜',
    tag: '', // 综合榜：不挂类目（与生产 hotBoard 不传 tag 一致）
    url: 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseBilibili
  },
  {
    id: 'baidu',
    label: '百度热点',
    tag: '', // 综合榜：不挂类目；另注意其榜单时政占比高，展示层降权策略须覆盖
    url: 'https://top.baidu.com/board?tab=realtime',
    accept: ACCEPT_HTML,
    kind: 'html',
    parse: parseBaidu
  },
  {
    id: 'zhihu',
    label: '知乎热榜',
    tag: '', // 综合榜：不挂类目
    // ★ 必须 api.zhihu.com：www.zhihu.com/api/v3/ 同一榜单要登录（实测 401 code 101）
    url: 'https://api.zhihu.com/topstory/hot-lists/total?limit=50',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseZhihu
  },
  {
    id: 'toutiao',
    label: '头条热榜',
    tag: '', // 综合榜：不挂类目
    url: 'https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseToutiao
  },
  {
    id: 'github',
    label: 'GitHub 趋势',
    tag: '开源',
    url: 'https://github.com/trending?since=daily',
    accept: ACCEPT_HTML,
    kind: 'html',
    parse: parseGithubTrending
  },
  {
    id: 'douban-movie',
    label: '豆瓣电影',
    tag: '影视',
    url: 'https://movie.douban.com/chart',
    accept: ACCEPT_HTML,
    kind: 'html',
    parse: parseDouban
  },
  // ── 2026-12-10 新增 · 国内榜 ───────────────────────────────────────────────
  // 三家都是「有排序的热榜」，不是文章流；均实测 200 且可解析（见 fixtures/meta.json）。
  {
    id: 'thepaper',
    label: '澎湃热榜',
    tag: '', // 综合榜
    url: 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseThepaper
  },
  {
    id: 'qq-news',
    label: '腾讯新闻热榜',
    tag: '', // 综合榜
    url: 'https://r.inews.qq.com/gw/event/hot_ranking_list?page_size=50',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseQqNews
  },
  {
    id: 'juejin',
    label: '掘金热榜',
    tag: '', // 综合榜（开发者内容，但排序是站内综合热度）
    url: 'https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseJuejin
  },
  // ── 2026-12-10 新增 · 国外榜（group=world ⇒ 只在境外展示） ─────────────────
  // 抓取位置**仍是服务端**（H5 烘焙快照 / 小程序云函数），客户端只决定渲不渲染。
  // 三家都是「在国内实测 200 的国外源」：被墙的 BBC / Reuters / Guardian / Google Trends
  // 等一律没进表 —— 服务端在国内云，接一个永远超时的源等于给页面加一条永远红的降级。
  {
    id: 'hackernews',
    label: 'Hacker News',
    tag: '',
    group: GROUP_WORLD,
    url: 'https://hn.algolia.com/api/v1/search?tags=front_page',
    accept: ACCEPT_JSON,
    kind: 'json',
    parse: parseHackerNews
  },
  {
    id: 'techcrunch',
    label: 'TechCrunch',
    tag: '',
    group: GROUP_WORLD,
    url: 'https://techcrunch.com/feed/',
    accept: ACCEPT_XML,
    kind: 'xml',
    parse: parseTechCrunch
  },
  {
    id: 'npr',
    label: 'NPR',
    tag: '',
    group: GROUP_WORLD,
    url: 'https://feeds.npr.org/1001/rss.xml',
    accept: ACCEPT_XML,
    kind: 'xml',
    parse: parseNpr
  }
];


/**
 * GitHub Trending（2026-11-26 新增，开发者类目）
 *
 * 官方没有 Trending API，但 /trending 是**服务端渲染 HTML**，结构稳定（article.Box-row）。
 * 与 GitHub Blog 不同：后者要 RSS、源已死；Trending 是活页。
 * 解析：每个 Box-row 取仓库链接（第一个 <h2> 下的 a）、描述、语言、今日 star。
 * 不做 star 数抓取（页面是 "N stars today" 文案，不是总数）——hot 只放今日增量。
 */
function parseGithubTrending(text) {
  const chunks = String(text).split(/<article\s+class="Box-row"/).slice(1);
  const out = [];
  for (const chunk of chunks) {
    const seg = chunk.slice(0, 6000); // 行内定长窗口，避免跨行误抓
    const h2 = seg.match(/<h2[^>]*>[\s\S]{0,400}?<a[^>]*href="\/([^"\/]+)\/([^"\/]+)"/);
    if (!h2) continue;
    const repo = h2[1] + '/' + h2[2];
    const descRaw = (seg.match(/<p[^>]*class="[^"]*color-fg-muted[^"]*"[^>]*>([\s\S]*?)<\/p>/) || [])[1] || '';
    const desc = descRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const lang = (seg.match(/itemprop="programmingLanguage"[^>]*>([^<]+)</) || [])[1] || '';
    const today = (seg.match(/([\d,]+)\s+stars today/) || [])[1] || '';
    const parts = [];
    if (lang) parts.push(lang);
    if (today) parts.push('+' + today + ' stars today');
    out.push({
      title: repo,
      url: 'https://github.com/' + repo,
      mobileUrl: 'https://github.com/' + repo,
      hot: today.replace(/,/g, ''),
      desc: desc || parts.join(' · '),
      // 描述里已有语言时仍补一句增量，便于卡片区分「今日热度」
      summary: desc,
      extra: parts.join(' · ')
    });
  }
  return out;
}

/** 公开板块清单：[{ id, label, tag }] */

/** 归一 + 截断：保证返回的一定是 {title,url,mobileUrl,hot,desc} 全为字符串的数组，
 *  丢掉空标题项，并按 limit 截断。任何字段类型不符（null/number/object）都被强转成字符串。
 *
 *  2026-10-30：透传**视频类板块的可选元信息**（image / duration / author / play）。
 *  只有 B站热榜产出这四样，其余板块为 undefined ⇒ 缺省即「没有」，形状对别的板块不变。 */
function normalizeList(list, limit) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const it of list) {
    if (!it) continue;
    const title = wash(it.title);
    if (!title) continue;
    const image = typeof it.image === 'string' ? it.image.trim() : '';
    const duration = typeof it.duration === 'string' ? it.duration.trim() : '';
    const author = typeof it.author === 'string' ? it.author.trim() : '';
    const play = Number(it.play);
    const publishedAt = typeof it.publishedAt === 'string' ? it.publishedAt.trim() : '';
    out.push({
      // 可选 id：资讯搜索需要稳定 key（热榜条目没有，故缺省不字段化）
      ...(it.id ? { id: String(it.id) } : {}),
      title,
      url: String(it.url || ''),
      mobileUrl: String(it.mobileUrl || ''),
      hot: wash(it.hot),
      desc: wash(it.desc),
      ...(image ? { image } : {}),
      ...(duration ? { duration } : {}),
      ...(author ? { author } : {}),
      ...(Number.isFinite(play) && play > 0 ? { play } : {}),
      ...(typeof it.bvid === 'string' && it.bvid ? { bvid: it.bvid } : {}),
      ...(publishedAt ? { publishedAt } : {})
    });
    if (out.length >= limit) break;
  }
  return out;
}


/** 单个板块取数：**任何上游问题都不抛**，失败写进 reason。
 *  def 来自 BOARD_DEFS；url 可被调用方覆盖（故障演练用）。 */
async function fetchBoardRaw(def, opts) {
  const o = opts || {};
  const url = o.url || def.url;
  const limit = Number(o.limitPerBoard) > 0 ? Number(o.limitPerBoard) : DEFAULT_LIMIT;
  const t0 = Date.now();
  try {
    const text = await o.fetchText(url, { accept: def.accept, timeoutMs: o.timeoutMs });
    const list = normalizeList(def.parse(text, limit), limit);
    return { list, reason: list.length ? '' : 'empty-parse', ms: Date.now() - t0 };
  } catch (e) {
    const msg = String((e && e.message) || e);
    const reason = (e && e.reason)
      ? e.reason
      : /timeout/i.test(msg)
        ? 'timeout'
        : /^HTTP \d+$/.test(msg)
          ? 'http-' + msg.slice(5)
          : def.kind === 'json'
            ? 'json-parse'
            : 'network';
    return { list: [], reason, ms: Date.now() - t0 };
  }
}

/** 并发取全部板块：单一板块失败绝不影响其他板块；skipIds 内的板块**不发请求**（退避）。
 *  @returns {Promise<{boards:Array<{id,label,tag,ok,reason,ms,list}>}>} */
async function fetchBoards(opts) {
  const o = opts || {};
  const defs = o.defs || BOARD_DEFS;
  const skip = new Set(Array.isArray(o.skipIds) ? o.skipIds : []);
  const results = await Promise.all(
    defs.map(async (def) => {
      const group = def.group || '';
      if (skip.has(def.id)) return { id: def.id, label: def.label, tag: def.tag, group, ok: false, reason: 'backoff', ms: 0, list: [] };
      const url = (o.urlOverride && o.urlOverride[def.id]) || undefined;
      const r = await fetchBoardRaw(def, { fetchText: o.fetchText, limitPerBoard: o.limitPerBoard, timeoutMs: o.timeoutMs, url });
      return { id: def.id, label: def.label, tag: def.tag, group, ok: r.list.length > 0, reason: r.reason, ms: r.ms, list: r.list };
    })
  );
  return { boards: results };
}

/** 板块失败的退避表（与 .tools/fetch-data.js 抽出的同一份口径）：
 *   连败 1 → 30min；2 → 1h；3 → 2h；4 → 4h；≥5 → 6h（封顶）。
 *  只控制「要不要再请求」，不影响展示：窗口内沿用上次成功数据并标 stale。 */
const BOARD_BACKOFF_BASE_MS = 30 * 60 * 1000;
const BOARD_BACKOFF_CAP_MS = 6 * 60 * 60 * 1000;
function boardRetryAt(streak, nowMs) {
  const n = Math.max(1, Number(streak) || 1);
  const ms = Math.min(BOARD_BACKOFF_BASE_MS * Math.pow(2, n - 1), BOARD_BACKOFF_CAP_MS);
  return new Date((Number(nowMs) || Date.now()) + ms).toISOString();
}

/** 把「本次抓取结果」与「上一份榜单」合并成对外载荷（H5 快照与云函数共用同一份语义）。
 *
 *  规则（2026-12-10 从 .tools/fetch-data.js 原样抽出，两端不再各写一遍）：
 *   · 本次拿到数据 → 用新数据，fetchedAt = nowIso，连败清零；
 *   · 本次失败     → 用上一份的条目，stale=true，fetchedAt 保持**上次成功**的时刻，
 *                    连败 +1，nextRetryAt 按退避表往后推；
 *   · 被退避跳过   → 同上，但**不累加连败**、不改 nextRetryAt（本次根本没请求）。
 *
 *  ⚠️ stale=true 时 items 是旧数据：调用方必须按 fetchedAt 显示「数据截至 X」，
 *     不能写成「更新于刚刚」。
 */
function mergeBoards(prevBoards, results, nowIso) {
  const prevById = new Map(
    (Array.isArray(prevBoards) ? prevBoards : []).filter((b) => b && b.id).map((b) => [b.id, b])
  );
  const now = Date.parse(nowIso) || Date.now();
  const boards = [];
  for (const b of Array.isArray(results) ? results : []) {
    const prevB = prevById.get(b.id) || null;
    const prevItems = prevB && Array.isArray(prevB.items) ? prevB.items : [];
    const prevStreak =
      prevB && Number.isFinite(Number(prevB.failStreak)) ? Number(prevB.failStreak) : 0;
    const fresh = b.ok && Array.isArray(b.list) && b.list.length > 0;
    const group = b.group || (prevB && prevB.group) || '';
    let entry;
    if (fresh) {
      entry = {
        id: b.id,
        label: b.label,
        ...(group ? { group } : {}),
        ok: true,
        reason: '',
        stale: false,
        fetchedAt: nowIso,
        failStreak: 0,
        nextRetryAt: null,
        items: b.list.map((it, i) => ({
          rank: i + 1,
          title: it.title,
          hot: it.hot || '',
          url: it.mobileUrl || it.url || '',
          // 发布时间（2026-12-10）：国外 RSS / HN 条目自带，供页面标「时间」。
          // 国内旧板块没有这个字段 ⇒ 键不存在，形状与旧快照一致。
          ...(it.publishedAt ? { publishedAt: it.publishedAt } : {})
        }))
      };
    } else {
      const skip = b.reason === 'backoff';
      const streak = skip ? prevStreak : prevStreak + 1;
      entry = {
        id: b.id,
        label: b.label,
        ...(group ? { group } : {}),
        ok: false,
        reason: b.reason || 'unknown',
        stale: prevItems.length > 0,
        fetchedAt: prevB && prevB.fetchedAt ? prevB.fetchedAt : null,
        failStreak: streak,
        nextRetryAt: skip && prevB && prevB.nextRetryAt ? prevB.nextRetryAt : boardRetryAt(streak, now),
        items: prevItems
      };
    }
    entry.count = entry.items.length;
    boards.push(entry);
  }
  return boards;
}

module.exports = {
  BOARD_DEFS,
  DEFAULT_LIMIT,
  BOARD_BACKOFF_BASE_MS,
  BOARD_BACKOFF_CAP_MS,
  boardRetryAt,
  mergeBoards,
  normalizeList,
  wash,
  fetchBoardRaw,
  fetchBoards
};
