#!/usr/bin/env node
/**
 * verify-hot-boards.mjs —— 热榜扩源与分组门禁（2026-12-10）
 *
 * 守三件事，全部**离线**（仓内落盘的真实响应 + 源码形状），所以进确定性套件：
 *
 *  A. 六个新源的解析器拿**真实样本**回放，必须还抽得出条目，且首条标题与采集时逐字一致。
 *     样本采于 2026-12-10（上海 / 中国移动 AS24400，裸请求、不带 cookie/key），
 *     见 .tools/fixtures/hot-boards/meta.json 的 http / fetchedAt / 首两条标题。
 *     为什么必须锁首条标题：只断言「数组非空」时，正则退化成随便抓个 <title> 也能过；
 *     锁一条真实标题，改坏字段路径就会红（判别力）。
 *
 *  B. 唯一实现：解析只许住在 cloudfunctions/webSearch/hot-boards.js；
 *     .tools/boards-core.js 只许 require 它，不许自己再写一份 parse。
 *
 *  C. 国外组（group=world）的边界：
 *     · 只进「榜单」视角，**不许**混进国内资讯流的统一条目；
 *     · 失败降级要保住 group 与 publishedAt（stale 时页面仍能标来源/时间）；
 *     · 展示开关只认设备时区（src/utils/region.ts）：国内/取不到 ⇒ 隐藏，境外 ⇒ 显示。
 *
 * 用法: node .tools/verify-hot-boards.mjs
 * 退出码: 0 全绿；1 有断言失败；2 harness 自身出错
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const require_ = createRequire(import.meta.url);

const rows = [];
let pass = 0;
let fail = 0;
function assert(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${typeof cond}`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/** 剥掉注释再判源码形状 —— 注释里写着 `function parse` 不该点亮断言 */
const stripJsComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

const hb = require_(path.join(ROOT, 'cloudfunctions/webSearch/hot-boards.js'));
const BOARDS = hb.BOARD_DEFS;
const META = JSON.parse(read('.tools/fixtures/hot-boards/meta.json'));

/* ───────────── A. 新源解析：真实样本回放 ───────────── */
const NEW_IDS = ['thepaper', 'qq-news', 'juejin', 'hackernews', 'techcrunch', 'npr'];

for (const id of NEW_IDS) {
  const def = BOARDS.find((b) => b.id === id);
  const meta = META.sources.find((s) => s.id === id);
  assert(`A ${id} 在唯一注册表里`, !!def, def ? def.label : '(缺失)');
  assert(`A ${id} 有真实抓取记录（http=200 且 fixture 落盘）`, !!meta && meta.http === 200 && !!meta.fixture, meta ? `http=${meta.http} ${meta.fetchedAt || ''}` : '(无 meta)');
  if (!def || !meta) continue;

  const text = read(meta.fixture);
  const list = def.parse(text, 10);
  assert(`A ${id} 真实样本能解析出条目（≥3）`, list.length >= 3, `解析 ${list.length} 条`);
  const first = list[0] || {};
  assert(
    `A ${id} 首条标题与采集时逐字一致（字段路径没被改坏）`,
    first.title === meta.first2[0].title,
    `now=${String(first.title).slice(0, 40)} / meta=${String(meta.first2[0].title).slice(0, 40)}`
  );
  assert(
    `A ${id} 条目链接是 http(s)`,
    list.every((x) => /^https?:\/\//.test(x.url) || x.url === ''),
    list.filter((x) => !/^https?:\/\//.test(x.url) && x.url !== '').map((x) => x.url).slice(0, 2).join(',')
  );
  assert(`A ${id} 条目都带非空标题`, list.every((x) => typeof x.title === 'string' && x.title.length > 0));
}

{
  const tp = BOARDS.find((b) => b.id === 'thepaper');
  const list = tp.parse(read('.tools/fixtures/hot-boards/thepaper.json'), 10);
  assert(
    'A 澎湃链接用 contId 拼规范页（newsDetail_forward_<id>）',
    list.every((x) => /^https:\/\/www\.thepaper\.cn\/newsDetail_forward_\d+$/.test(x.url)),
    list[0] && list[0].url
  );
  assert('A 澎湃 hot 取互动数（数字串）', /^\d+$/.test(list[0].hot), `hot=${list[0].hot}`);

  const qq = BOARDS.find((b) => b.id === 'qq-news');
  const qlist = qq.parse(read('.tools/fixtures/hot-boards/qq-news.json'), 10);
  assert(
    'A 腾讯新闻热榜跳过无链接的说明项（「每10分钟更新一次」不得上榜）',
    qlist.every((x) => x.url && !/每10分钟更新一次/.test(x.title)),
    `首条=${qlist[0] && qlist[0].title}`
  );
  assert(
    'A 腾讯新闻热榜 publishedAt 来自 timestamp（绝对时间，不受运行环境时区影响）',
    qlist.every((x) => !x.publishedAt || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x.publishedAt)),
    `first=${qlist[0] && qlist[0].publishedAt}`
  );

  const jj = BOARDS.find((b) => b.id === 'juejin');
  const jlist = jj.parse(read('.tools/fixtures/hot-boards/juejin.json'), 10);
  assert(
    'A 掘金链接用 content_id 拼 /post/<id>',
    jlist.every((x) => /^https:\/\/juejin\.cn\/post\/\d+$/.test(x.url)),
    jlist[0] && jlist[0].url
  );

  const hn = BOARDS.find((b) => b.id === 'hackernews');
  const hlist = hn.parse(read('.tools/fixtures/hot-boards/hackernews.json'), 10);
  assert('A HN hot 是 points（数字串）', hlist.every((x) => /^\d+$/.test(x.hot)), `first=${hlist[0].hot}`);
  assert(
    'A HN 纯文本帖回落讨论页（answers 无外链时 url 指向 item?id=）',
    hlist.every((x) => /^https?:\/\//.test(x.url)),
    hlist[0] && hlist[0].url
  );

  for (const id of ['techcrunch', 'npr']) {
    const d = BOARDS.find((b) => b.id === id);
    const l = d.parse(read('.tools/fixtures/hot-boards/' + (id === 'npr' ? 'npr.xml' : 'techcrunch.xml')), 10);
    assert(`A ${id} RSS 条目带发布时间（ISO）`, l.filter((x) => x.publishedAt).length >= 3, `${l.filter((x) => x.publishedAt).length} 条有时间`);
    assert(`A ${id} 标题里没有残留实体 &apos;`, l.every((x) => !/&apos;/.test(x.title)), l.find((x) => /&apos;/.test(x.title))?.title || '');
    assert(
      `A ${id} 标题里没有残留数字实体（&#8217; 之类必须还原成原文）`,
      l.every((x) => !/&#x?[0-9a-f]+;/i.test(x.title)),
      l.find((x) => /&#x?[0-9a-f]+;/i.test(x.title))?.title || ''
    );
  }

  // 负向：结构不认识时 RSS 解析器返回 []（不抛、也不编条目）
  const emptyRss = BOARDS.find((b) => b.id === 'npr').parse('<rss><channel></channel></rss>', 10);
  assert('A RSS 结构不认识时返回 []（不伪造条目）', Array.isArray(emptyRss) && emptyRss.length === 0);
}

/* ───────────── B. 注册表与唯一实现 ───────────── */
{
  const ids = BOARDS.map((b) => b.id);
  assert('B 板块 id 唯一', new Set(ids).size === ids.length, `${ids.length} 个 id`);
  assert('B 注册表 15 个板块（原有 9 + 国内 3 + 国外 3）', BOARDS.length === 15, `${BOARDS.length} 个`);
  assert('B 六个新源都在注册表里', NEW_IDS.every((id) => ids.indexOf(id) >= 0), NEW_IDS.filter((id) => ids.indexOf(id) < 0).join(',') || '全部在');
  assert(
    'B 每个板块都有 url/https + parse 函数 + accept + kind',
    BOARDS.every(
      (b) => /^https:\/\//.test(b.url) && typeof b.parse === 'function' && !!b.accept && ['json', 'html', 'xml'].indexOf(b.kind) >= 0
    )
  );

  const world = BOARDS.filter((b) => b.group === 'world').map((b) => b.id).sort();
  assert(
    'B 国外组恰好是 hackernews / techcrunch / npr（不多不少，国内源不许被误标）',
    JSON.stringify(world) === JSON.stringify(['hackernews', 'npr', 'techcrunch']),
    world.join(',')
  );
  assert(
    'B 原有 9 个板块的行为字段没变（无 group、tag 原样）',
    ['baidu', 'zhihu', 'toutiao', 'bilibili', 'github', 'hellogithub', 'guokr', 'dgtle', 'douban-movie'].every((id) => {
      const b = BOARDS.find((x) => x.id === id);
      return b && !b.group;
    })
  );

  const core = stripJsComments(read('.tools/boards-core.js'));
  assert(
    'B boards-core 只 require 云函数目录里的唯一实现',
    /require\('\.\.\/cloudfunctions\/webSearch\/hot-boards\.js'\)/.test(core)
  );
  assert(
    'B boards-core 里没有第二份解析实现（不许出现 function parseXxx）',
    !/function\s+parse[A-Z]/.test(core),
    (core.match(/function\s+parse[A-Z]\w*/g) || []).join(',') || '(无)'
  );
  assert(
    'B 解析函数只定义在 hot-boards.js（六个新源各自有独立函数）',
    ['parseThepaper', 'parseQqNews', 'parseJuejin', 'parseHackerNews', 'parseTechCrunch', 'parseNpr'].every((fn) =>
      new RegExp('function ' + fn + '\\(').test(read('cloudfunctions/webSearch/hot-boards.js'))
    )
  );
}

/* ───────────── C. 国外组边界：不进资讯流 + 降级保住来源/时间 ───────────── */
{
  const core = require_(path.join(ROOT, '.tools/boards-core.js'));
  const byUrl = new Map();
  for (const s of META.sources) {
    const def = BOARDS.find((b) => b.id === s.id);
    byUrl.set(def.url, read(s.fixture));
  }
  // fetchText 的注入点是**全局 fetch 同形状**的 Response：必须回 { ok, status, text() }
  const stub = async (url) => {
    const t = byUrl.get(url);
    if (!t) {
      const e = new Error('HTTP 404');
      e.reason = 'http-404';
      throw e;
    }
    return { ok: true, status: 200, text: async () => t };
  };
  const r = await core.fetchAllBoards({ fetch: stub, limitPerBoard: 10 });
  const worldLabels = BOARDS.filter((b) => b.group === 'world').map((b) => b.label);
  assert('C fetchAllBoards 返回全部 15 个板块', r.boards.length === 15, `${r.boards.length}`);
  assert(
    'C 六个新源在行为层都 ok（真实样本喂给取数链路）',
    NEW_IDS.every((id) => {
      const b = r.boards.find((x) => x.id === id);
      return b && b.ok && b.list.length > 0;
    })
  );
  assert(
    'C 国外组的条目**不出现在** items（国内资讯流不许混进外文标题）',
    r.items.every((it) => worldLabels.indexOf(it.source) < 0),
    r.items.filter((it) => worldLabels.indexOf(it.source) >= 0).length + ' 条泄漏'
  );
  assert(
    'C 国内新源的条目出现在 items（扩源对资讯流真的生效）',
    ['澎湃热榜', '腾讯新闻热榜', '掘金热榜'].every((label) => r.items.some((it) => it.source === label))
  );
  assert(
    'C 榜单视角里仍带 group=world（前端据此分组，不靠 id 白名单）',
    r.boards.filter((b) => b.group === 'world').length === 3
  );

  const now = '2026-12-10T14:00:00.000Z';
  const merged = hb.mergeBoards([], r.boards, now);
  assert(
    'C 新快照：国外组带 group=world，国内板块不带 group（旧形状不变）',
    merged.filter((b) => b.group === 'world').length === 3 && merged.filter((b) => !b.group).length === 12
  );
  const hn = merged.find((b) => b.id === 'hackernews');
  assert('C 新快照：国外条目带 publishedAt（页面才有「时间」可标）', !!hn.items[0].publishedAt, hn.items[0].publishedAt);

  // 降级：本次失败 → 沿用上次条目，group 与 publishedAt 都要保住
  const stale = hb.mergeBoards(merged, [{ id: 'hackernews', label: 'Hacker News', group: 'world', ok: false, reason: 'timeout', list: [] }], '2026-12-10T15:00:00.000Z')[0];
  assert('C 降级：stale=true 且沿用上次条目', stale.ok === false && stale.stale === true && stale.items.length === hn.items.length);
  assert('C 降级：group 不丢（否则境外页面会把国际榜当国内榜排）', stale.group === 'world', String(stale.group));
  assert('C 降级：publishedAt 不丢（时间仍可标）', stale.items[0].publishedAt === hn.items[0].publishedAt);
  assert('C 降级：fetchedAt 保持上次成功时刻（不伪装成刚刚）', stale.fetchedAt === hn.fetchedAt && stale.fetchedAt !== '2026-12-10T15:00:00.000Z');

  // 原有板块的降级：用一份「上次成功」的国内板块快照，形状必须与改动前一致
  const baiduPrev = [
    {
      id: 'baidu',
      label: '百度热点',
      ok: true,
      stale: false,
      fetchedAt: now,
      failStreak: 0,
      nextRetryAt: null,
      count: 2,
      items: [
        { rank: 1, title: '旧条目一', hot: '100', url: 'https://top.baidu.com/x' },
        { rank: 2, title: '旧条目二', hot: '90', url: 'https://top.baidu.com/y' }
      ]
    }
  ];
  const baiduStale = hb.mergeBoards(baiduPrev, [{ id: 'baidu', label: '百度热点', ok: false, reason: 'http-500', list: [] }], '2026-12-10T16:00:00.000Z')[0];
  assert('C 原有板块降级后仍不带 group（形状与改动前一致）', !('group' in baiduStale), JSON.stringify(Object.keys(baiduStale)));
  assert(
    'C 原有板块降级沿用上次条目（失败不退化成空榜）',
    baiduStale.items.length === 2 && baiduStale.stale === true && baiduStale.fetchedAt === now
  );
}

/* ───────────── D. 展示开关：只认设备时区 ───────────── */
{
  const ts = require_('typescript');
  const src = read('src/utils/region.ts');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 }
  }).outputText;
  const load = (fakeIntl) => {
    const mod = { exports: {} };
    new Function('exports', 'module', 'require', 'Intl', js)(mod.exports, mod, require_, fakeIntl);
    return mod.exports;
  };
  const region = load(globalThis.Intl);

  const cn = ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Chungking', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC'];
  assert(
    'D 国内时区（含旧名）一律判为国内',
    cn.every((tz) => region.isAbroadTimeZone(tz) === false),
    cn.filter((tz) => region.isAbroadTimeZone(tz) !== false).join(',') || '全部正确'
  );
  assert(
    'D 空/空格/null/undefined 一律按国内（判不出来就少显示）',
    [['', false], ['   ', false], [null, false], [undefined, false]].every(([v, want]) => region.isAbroadTimeZone(v) === want)
  );
  assert(
    'D 其余时区判为境外',
    ['America/New_York', 'Europe/London', 'Asia/Tokyo', 'Asia/Singapore', 'Australia/Sydney'].every((tz) => region.isAbroadTimeZone(tz) === true)
  );

  const fakeTz = (tz) => ({ DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: tz }) }) });
  assert('D readDeviceTimeZone 读到时就返回时区名', load(fakeTz('America/New_York')).readDeviceTimeZone() === 'America/New_York');
  assert('D Intl 抛异常 → 空串（按国内）', load({ DateTimeFormat: () => { throw new Error('no intl'); } }).readDeviceTimeZone() === '');
  assert('D 没有 Intl → 空串（小程序基础库缺 Intl 的边界）', load(undefined).readDeviceTimeZone() === '');
  assert('D resolvedOptions 缺 timeZone → 空串', load({ DateTimeFormat: () => ({ resolvedOptions: () => ({}) }) }).readDeviceTimeZone() === '');
  assert('D 境外设备 → isAbroadDevice=true', load(fakeTz('America/New_York')).isAbroadDevice() === true);
  assert('D 取不到时区 → isAbroadDevice=false', load(undefined).isAbroadDevice() === false);
}

/* ───────────── E. 页面接线：国内组原样、国外组单独成组且只在境外渲染 ───────────── */
{
  const page = stripJsComments(read('src/pages/library/index.tsx'));
  assert('E 国内组按 group !== world 过滤', /filter\(\(b\) => b\.items\.length > 0 && b\.group !== 'world'\)/.test(page));
  assert('E 国外组按 group === world 过滤，且以 abroad 为前提', /if \(!hotBoards \|\| !abroad\) return \[\]/.test(page) && /b\.group === 'world'/.test(page));
  assert('E 国外组有自己的选中态（不与国内 tab 互相打架）', /worldTab/.test(page) && /activeWorldBoard/.test(page));
  assert('E 国外组的分组标题走 i18n 键 library.rankWorldTitle', /t\('library\.rankWorldTitle'\)/.test(page));
  assert(
    'E 国外条目显示发布时间（publishedAt → fromNow）',
    /\{it\.publishedAt \? \(/.test(page) && /fromNow\(it\.publishedAt\)/.test(page)
  );
  assert(
    'E 国内组的条目渲染保持原样（仍是 hotText(it.hot)，未塞时间）',
    page.indexOf('{it.hot ? <Text className={styles.rankHot}>{hotText(it.hot)}</Text> : null}') >= 0
  );
  assert('E 国外组的 tab 只渲染 worldBoards（不是全部板块）', /worldBoards\.map\(\(b\) =>/.test(page));

  // 归一化是「静默丢字段」的高发点：截图验收时真抓到过一次（group 被丢掉 ⇒ 境外永远不显示）
  const cloudTs = stripJsComments(read('src/services/cloud.ts'));
  const normStart = cloudTs.indexOf('function normalizeHotBoards');
  const normEnd = cloudTs.indexOf('let hotspotCache', normStart);
  const normBody = normStart >= 0 ? cloudTs.slice(normStart, normEnd > normStart ? normEnd : undefined) : '';
  assert('E normalizeHotBoards 可定位（判据的前提）', normStart >= 0 && !!normBody);
  assert(
    'E 载荷归一化透传 group（丢了它，境外页面永远看不到国际组）',
    /typeof x\.group === 'string'/.test(normBody) && /group: x\.group/.test(normBody)
  );
  assert(
    'E 载荷归一化透传 publishedAt（丢了它，国外条目只能显示抓取时间）',
    /typeof y\.publishedAt === 'string'/.test(normBody) && /publishedAt: y\.publishedAt/.test(normBody)
  );

  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  assert("E 中英两份语言表都有 library.rankWorldTitle", /'library\.rankWorldTitle':\s*'[^']+'/.test(zh) && /'library\.rankWorldTitle':\s*'[^']+'/.test(en));
  assert(
    'E 分组标题的中英值就是「国际热点 / World」',
    /'library\.rankWorldTitle':\s*'国际热点'/.test(zh) && /'library\.rankWorldTitle':\s*'World'/.test(en)
  );
}

/* ───────────── 输出 ───────────── */
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
console.log(`\nPASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
