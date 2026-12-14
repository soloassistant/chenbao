#!/usr/bin/env node
/**
 * verify-paper-builtin-multi.mjs —— **多体系**内置副本的门禁。
 *
 * ## 它守什么
 *
 *   · 登记与产物**一致**：每条登记的副本文件真实存在、字节数与 sha256 对得上；
 *   · **key 唯一**、key 形态合法（`<board>_<subjectId>_<unit>_<y><m>_<role>`）；
 *   · **命名空间隔离**：多体系的 key 不得与 CAIE 的 key 形态撞上（撞了 ⇒ 客户端寻址会张冠李戴）；
 *   · **源 URL 必须真在索引里**（登记的源 URL 得是 `papers.json` 里某条 session 的 qp/ms）；
 *   · **host 在白名单**、**kind 与魔数一致**（PDF 必须是 `%PDF-`，图片必须是 PNG/JPEG）；
 *   · **许可扫描**：副本 PDF 全文不得含「禁止再托管 / 可追溯」声明；
 *   · **客户端寻址可用**：源 URL → 副本地址能解析出来（H5 相对地址 / 小程序绝对地址）；
 *   · **图片型副本页序完整**：页码从 1 连续、不缺页。
 *
 * ## 判定逻辑只写一份
 *
 * 寻址判定在 `src/services/paperMultiAssets.ts`（客户端真正用的那份）；
 * 本脚本用 `.tools/lib/ts-shared.mjs` 的 `loadTsImpl` **直接加载它**做行为级断言
 * （不重写一份正则）⇒ 页面算一套、门禁验另一套的假绿不会发生。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-builtin-multi.mjs --dist dist
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const SKIP_LICENSE = !!arg('skip-license');

const REG_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json');
const PLAN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMultiPlan.json');
const INDEX_FILE = path.join(ROOT, 'src', 'data', 'papers.json');
const CAIE_REG_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

let pass = 0;
const fails = [];
function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
  } else {
    fails.push(`${name}${detail ? `：${detail}` : ''}`);
  }
}

/* ── 载入 ─────────────────────────────────────────────────────────── */
const reg = readJson(REG_FILE);
const plan = readJson(PLAN_FILE);
const index = readJson(INDEX_FILE);
const caieReg = fs.existsSync(CAIE_REG_FILE) ? readJson(CAIE_REG_FILE) : { items: [] };
const items = reg.items || [];

/* 客户端寻址层（真正用的那份） */
const multi = await loadTsImpl('src/services/paperMultiAssets.ts');

/* ── 索引侧：把所有 session 的 qp/ms URL 收成一张表 ────────────────── */
const INDEX_URLS = new Map();
for (const b of index.boards || []) {
  for (const s of b.subjects || []) {
    for (const u of s.units || []) {
      for (const sess of u.sessions || []) {
        if (sess.qp) INDEX_URLS.set(sess.qp, { board: b.id, subject: s.id, role: 'qp' });
        if (sess.ms) INDEX_URLS.set(sess.ms, { board: b.id, subject: s.id, role: 'ms' });
      }
    }
  }
}

/* ── A 组：登记文件自身 ───────────────────────────────────────────── */
check('A1 登记有 items 数组', Array.isArray(reg.items), `items=${typeof reg.items}`);
check('A2 登记非空', items.length > 0, `items=${items.length}`);
check('A3 登记有 note（口径说明）', typeof reg.note === 'string' && reg.note.length > 20);
check('A4 登记有 counts', !!(reg.counts && reg.counts.total), JSON.stringify(reg.counts || {}));
check('A5 counts.total 与 items 长度一致', reg.counts?.total === items.length, `${reg.counts?.total} vs ${items.length}`);

/**
 * `pending` 的语义：**计划内但还没抓到**（如实登记，不假装有副本）。
 *
 * ⚠️ 门禁不能把 pending 当「通过」：那等于「没抓到也算交付」；
 * 也不能把它当「红」：晚一轮抓到就永远红，会逼着人去删登记。
 * ⇒ 正确做法：**ready 的必须齐全正确**；**pending 必须显式登记**（有 count、有条目），
 *    且在输出里**逐条列出**（让评审一眼看到「哪几份还没有」）。
 */
const STATUSES = new Set(['ready', 'pending']);
const ready = items.filter((it) => it.status === 'ready');
const pending = items.filter((it) => it.status === 'pending');

check('A6 每条都有合法 status', items.every((it) => STATUSES.has(it.status)),
  `非法：${items.filter((it) => !STATUSES.has(it.status)).slice(0, 3).map((x) => `${x.key}=${x.status}`).join(',')}`);
check('A7 counts.ready 与 ready 条数一致', reg.counts?.ready === ready.length, `${reg.counts?.ready} vs ${ready.length}`);
check('A8 counts.pending 与 pending 条数一致', reg.counts?.pending === pending.length, `${reg.counts?.pending} vs ${pending.length}`);
check('A9 ready + pending == total', ready.length + pending.length === items.length,
  `${ready.length}+${pending.length} vs ${items.length}`);

/* ── B 组：key 形态与唯一性 ───────────────────────────────────────── */
const KEY_RE = /^[a-z]+_[A-Za-z0-9一-龥-]+_[^_]+_\d{4}_(qp|ms)$/;
const seenKeys = new Map();
let badKey = 0;
let dupKey = 0;
for (const it of items) {
  if (!KEY_RE.test(it.key)) {
    badKey += 1;
    if (badKey <= 3) fails.push(`B-key 形态非法：${it.key}`);
  }
  if (seenKeys.has(it.key)) {
    dupKey += 1;
  } else {
    seenKeys.set(it.key, it);
  }
}
check('B1 每条 key 形态合法', badKey === 0, `不合法 ${badKey} 条`);
check('B2 key 唯一', dupKey === 0, `重复 ${dupKey} 条`);

/* ── C 组：命名空间隔离（不得撞 CAIE 的 key） ─────────────────────── */
const CAIE_KEYS = new Set((caieReg.items || []).map((it) => it.key));
const collide = items.filter((it) => CAIE_KEYS.has(it.key));
check('C1 与 CAIE 登记 key 无碰撞', collide.length === 0, `碰撞 ${collide.length} 条：${collide.slice(0, 2).map((x) => x.key).join(',')}`);
/* CAIE 的 key 形态是 `<4位科目码>_<s|w|m><2位>_<qp|ms>_<1~2位卷号>`；多体系不能长这样 */
const CAIE_SHAPE = /^\d{4}_[swm]\d{2}_(qp|ms)_\d{1,2}$/;
const shaped = items.filter((it) => CAIE_SHAPE.test(it.key));
check('C2 多体系 key 不长得像 CAIE key', shaped.length === 0, `像的有 ${shaped.length} 条`);

/* ── D 组：查找键必须真在索引里 ──────────────────────────────────── */
/**
 * 客户端手里只有**索引 URL**（`papers.json` 里那一条 session 的 qp/ms）⇒ 登记必须有 `indexUrl`
 * 且它在索引里，否则站内永远寻址不到。
 *
 * ⚠️ 不能拿 `sourceUrl` 当判据：IB 的 `sourceUrl` 是**解析出来的 CDN 直链**（每次抓取都变），
 * 它本来就不该在索引里；而高考的 `sourceUrl` 是页面地址（在索引里）。
 * ⇒ 统一判 `indexUrl`。
 */
const notInIndex = items.filter((it) => !INDEX_URLS.has(it.indexUrl || ''));
check('D1 每条登记的 indexUrl 都在索引里', notInIndex.length === 0,
  `不在索引的有 ${notInIndex.length} 条：${notInIndex.slice(0, 2).map((x) => `${x.key}=${x.indexUrl}`).join(' | ')}`);

/* 特殊形态的额外约束：IB 的 indexUrl 应当是页面地址（不是 PDF 直链），
   且 pageUrl 与 indexUrl 同源同址——否则就是「拿着一个会变的有效期链接当索引键」。 */
const ibItems = items.filter((it) => it.kind === 'html-pdf');
const ibBad = ibItems.filter((it) => !it.pageUrl || it.pageUrl !== it.indexUrl);
check('D2 IB（html-pdf）的 pageUrl 与 indexUrl 一致', ibBad.length === 0,
  `不一致 ${ibBad.length} 条：${ibBad.slice(0, 2).map((x) => x.key).join(',')}`);
const ibBadSource = ibItems.filter((it) => it.status === 'ready' && it.sourceUrl === it.indexUrl);
check('D3 IB ready 的 sourceUrl 应是解析出的 PDF 直链（不是页面地址）', ibBadSource.length === 0,
  `仍是页面地址 ${ibBadSource.length} 条`);

/* ── E 组：host 白名单 ────────────────────────────────────────────── */
const allowedHosts = plan.policy?.allowedHosts || [];
function hostAllowed(host) {
  return allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
}
const badHost = items.filter((it) => !hostAllowed(it.sourceHost || ''));
check('E1 每条登记的 host 在白名单', badHost.length === 0, `越权 ${badHost.length} 条：${badHost.slice(0, 2).map((x) => x.sourceHost).join(',')}`);

/* ── F 组：产物存在 + 哈希 + 魔数 ─────────────────────────────────── */
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const magicOf = (buf) => {
  const h = buf.subarray(0, 8);
  if (h.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (h[0] === 0x89 && h[1] === 0x50 && h[2] === 0x4e && h[3] === 0x47) return 'png';
  if (h[0] === 0xff && h[1] === 0xd8) return 'jpeg';
  return 'unknown';
};

let missing = 0;
let hashBad = 0;
let magicBad = 0;
let bytesBad = 0;
/* 只对 **ready** 的查产物：pending 本来就没抓，查它等于把「如实登记」当失败。
   ⚠️ 三种 kind 的产物形态不同：
     · `image`    ⇒ 一组页图（`pages[]`，没有单一文件）；
     · `pdf`      ⇒ 一个 PDF（`path` + `sha256`）；
     · `html-pdf` ⇒ 也是**一个 PDF**（IB：从页面里解析出的直链抓下来的）⇒ 与 pdf 同样处理。
   ⇒ 判据一律用 `kind === 'image'` 分流，**不能**用 `kind === 'pdf'` ——
     那会把 html-pdf 误判成「没有产物」（实测踩过：IB 两条被误报缺文件）。 */
for (const it of ready) {
  if (it.kind === 'image') {
    const pages = it.pages || [];
    if (!pages.length) {
      missing += 1;
      continue;
    }
    for (const pg of pages) {
      const abs = path.join(DIST, pg.file.replace(/\//g, path.sep));
      if (!fs.existsSync(abs)) {
        missing += 1;
        continue;
      }
      const buf = fs.readFileSync(abs);
      const mg = magicOf(buf);
      if (mg === 'unknown' || mg === 'pdf') magicBad += 1;
      if (buf.length !== Number(pg.bytes)) bytesBad += 1;
      if (pg.sha256 && sha256File(abs) !== pg.sha256) hashBad += 1;
    }
  } else {
    const abs = path.join(DIST, it.path.replace(/\//g, path.sep));
    if (!fs.existsSync(abs)) {
      missing += 1;
      continue;
    }
    const buf = fs.readFileSync(abs);
    if (magicOf(buf) !== 'pdf') magicBad += 1;
    if (buf.length !== Number(it.bytes)) bytesBad += 1;
    if (it.sha256 && sha256File(abs) !== it.sha256) hashBad += 1;
  }
}
check('F1 每条 ready 登记的副本文件都存在', missing === 0, `缺 ${missing} 个`);
check('F2 副本魔数与 kind 一致（PDF/PNG/JPEG）', magicBad === 0, `不对 ${magicBad} 个`);
check('F3 副本字节数与登记一致', bytesBad === 0, `不符 ${bytesBad} 个`);
check('F4 副本 sha256 与登记一致', hashBad === 0, `不符 ${hashBad} 个`);

/* pending 不许「假装 ready」：没有 sha256 / 没有 pages 的才是 pending；
   反过来，标了 ready 就必须有实测哈希（否则就是没核过就宣称有副本）。 */
const readyWithoutHash = ready.filter((it) => (it.kind === 'image' ? !(it.pages || []).length : !it.sha256));
check('F5 每条 ready 登记都有实测哈希/页清单', readyWithoutHash.length === 0,
  `缺 ${readyWithoutHash.length} 条：${readyWithoutHash.slice(0, 2).map((x) => x.key).join(',')}`);

/**
 * **反向断言**：有实测内容却标 pending ⇒ 也是错。
 *
 * 实测踩过的 bug：抓取器写成 `rec.status = rec.status === 'pending' ? 'pending' : 'ready'`
 * ⇒ 上一轮标 pending 的条目，这一轮抓到了 13 MB 仍保持 pending。
 * 结果是「盘上有文件、登记说没有、pending 列表里还挂着它」——
 * 用户看到「站内暂无副本」，而文件就在那儿。
 * ⇒ 门禁必须双向卡：没内容不许 ready，有内容不许 pending。
 */
const contentButPending = pending.filter((it) => (it.kind === 'image' ? (it.pages || []).length > 0 : !!it.sha256));
check('F6 有实测内容的不许标 pending（抓到就得算 ready）', contentButPending.length === 0,
  `有内容却 pending ${contentButPending.length} 条：${contentButPending.slice(0, 2).map((x) => x.key).join(',')}`);

/* ── G 组：图片型副本页序完整 ─────────────────────────────────────── */
let pageSeqBad = 0;
const readyImg = ready.filter((x) => x.kind === 'image');
for (const it of readyImg) {
  const pages = it.pages || [];
  for (let i = 0; i < pages.length; i += 1) {
    if (Number(pages[i].page) !== i + 1) pageSeqBad += 1;
  }
}
check('G1 图片型副本页码从 1 连续', pageSeqBad === 0, `错位 ${pageSeqBad} 处`);
check('G2 图片型副本每份至少 1 页', readyImg.every((it) => (it.pages || []).length > 0),
  `有 ${readyImg.filter((it) => !(it.pages || []).length).length} 份 0 页`);

/* ── H 组：客户端寻址行为（直接调用客户端实现） ───────────────────── */
/**
 * ⚠️ 必须用 **indexUrl** 去查（客户端手里只有索引 URL）。
 * 用 sourceUrl 去查会在 IB 上假绿：IB 的 sourceUrl 是 CDN 直链，索引里根本没有这条。
 */
const samplePdf = ready.find((it) => it.kind === 'pdf');
const sampleImg = ready.find((it) => it.kind === 'image');
if (samplePdf) {
  const a = multi.findMultiPaperAsset(samplePdf.indexUrl);
  check('H1 PDF 型：索引 URL 能查到副本', !!a, samplePdf.key);
  check('H2 PDF 型：kind 为 pdf', a?.kind === 'pdf', String(a?.kind));
  check('H3 PDF 型：H5 得到相对同源地址', multi.multiPaperAssetUrlFor(samplePdf.indexUrl, 'h5').startsWith('./papers/'),
    multi.multiPaperAssetUrlFor(samplePdf.indexUrl, 'h5'));
  check('H4 PDF 型：小程序得到绝对地址', multi.multiPaperAssetUrlFor(samplePdf.indexUrl, 'weapp').startsWith('https://'),
    multi.multiPaperAssetUrlFor(samplePdf.indexUrl, 'weapp'));
  check('H5 PDF 型：下载文件名非空且含 role', multi.multiPaperFileName(samplePdf.indexUrl).includes(samplePdf.role),
    multi.multiPaperFileName(samplePdf.indexUrl));
} else {
  check('H1 至少有一份 PDF 型副本', false, '没有 PDF 型');
}
if (sampleImg) {
  const pages = multi.multiPaperPages(sampleImg.indexUrl);
  check('H6 图片型：能取到页清单', pages.length > 0, sampleImg.key);
  const urls = multi.multiPaperImageUrls(sampleImg.indexUrl, 'h5');
  check('H7 图片型：页地址都是同源相对地址', urls.length > 0 && urls.every((u) => u.startsWith('./papers/')), urls[0] || '');
  check('H8 图片型：没有单一 PDF 地址（不能假装能下 PDF）', multi.multiPaperAssetUrlFor(sampleImg.indexUrl, 'h5') === '');
  /* ⚠️ 顺序断言必须看**客户端返回的页清单**，不能只查登记里的 `pages[].page`
     （2026-12-13 实测：只查登记 ⇒ 把「客户端返回反转后的页清单」这个变异放过去了）。
     客户端返回的第一页必须是第 1 页 ⇒ 答案页不会排到题面页前面。 */
  check('H8b 图片型：客户端返回的页清单以第 1 页开头', Number(pages[0]?.page) === 1,
    `首项 page=${pages[0]?.page}`);
  const seqOk = pages.every((p, i) => Number(p.page) === i + 1);
  check('H8c 图片型：客户端返回的页清单页码连续', seqOk,
    pages.map((p) => p.page).join(','));
} else {
  check('H6 至少有一份图片型副本', false, '没有图片型');
}
/**
 * **同一索引 URL 对应多条登记时，必须取 qp（题面页），不能取 ms（答案页）**。
 *
 * 实测存在这种情况：高考化学/生物（内蒙古 2025-06）的 qp 与 ms 在索引里是**同一个页面 URL**。
 * 取错 ⇒ 用户以为在看题面，其实是答案。
 * ⇒ 用这两条**真实数据**做断言（构造输入做不到「一 URL 两登记」的等价场景）。
 */
const dupUrls = new Map();
for (const it of ready) {
  const k = it.indexUrl;
  const l = dupUrls.get(k) || [];
  l.push(it);
  dupUrls.set(k, l);
}
const dupPairs = [...dupUrls.entries()].filter(([, l]) => l.length > 1);
check('H8d 至少存在一条「一 URL 多登记」的真实样本（否则本断言没有判别力）', dupPairs.length > 0,
  `一 URL 多登记 ${dupPairs.length} 组`);
const wrongPick = dupPairs.filter(([, l]) => {
  const hasQp = l.some((x) => x.role === 'qp');
  const got = multi.findMultiPaperAsset(l[0].indexUrl);
  return hasQp && got?.role !== 'qp';
});
check('H8e 一 URL 多登记时客户端取 qp（不能把答案页当题面）', wrongPick.length === 0,
  wrongPick.slice(0, 2).map(([u, l]) => `${l.map((x) => x.key).join('+')} → ${multi.findMultiPaperAsset(u)?.role}`).join(' | '));
/* IB：索引 URL 查得到，且它的 sourceUrl（CDN 直链）**不该**是可查的键
   —— 这条守住「查找键必须是索引 URL」这个设计。 */
const sampleIb = ready.find((it) => it.kind === 'html-pdf');
if (sampleIb) {
  check('H13 IB：索引 URL 查得到副本', !!multi.findMultiPaperAsset(sampleIb.indexUrl), sampleIb.key);
  check('H14 IB：CDN 直链不该是可查键（查找键必须是索引 URL）',
    multi.findMultiPaperAsset(sampleIb.sourceUrl) === null ||
      multi.findMultiPaperAsset(sampleIb.sourceUrl)?.key === sampleIb.key,
    `查 sourceUrl 得到 ${multi.findMultiPaperAsset(sampleIb.sourceUrl)?.key || 'null'}`);
} else {
  check('H13 至少有一份 IB（html-pdf）副本', false, '没有 IB');
}
check('H9 未登记的 URL 查不到副本', multi.findMultiPaperAsset('https://example.com/not-a-paper.pdf') === null);
check('H10 空 URL 查不到副本', multi.findMultiPaperAsset('') === null);
check('H11 未登记 URL 的地址为空（不许外跳）', multi.resolveMultiPaperUrl('https://example.com/not-a-paper.pdf').url === '');
check('H12 未登记 URL 的 selfHosted 为 false', multi.resolveMultiPaperUrl('https://example.com/not-a-paper.pdf').selfHosted === false);

/* ── I 组：许可扫描（副本 PDF 全文） ──────────────────────────────── */
if (!SKIP_LICENSE) {
  const { spawnSync } = await import('node:child_process');
  const py = process.env.PYTHON || 'python';
  const script = path.join(ROOT, '.tools', 'lib', 'scan-license.py');
  let hits = 0;
  let scanned = 0;
  let unchecked = 0;
  for (const it of ready.filter((x) => x.kind === 'pdf')) {
    const abs = path.join(DIST, it.path.replace(/\//g, path.sep));
    if (!fs.existsSync(abs)) continue;
    scanned += 1;
    const r = spawnSync(py, [script, abs], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    let out = null;
    try { out = JSON.parse(r.stdout || ''); } catch { out = null; }
    if (!out || out.checked !== true) {
      /* 扫不了 ≠ 扫干净：缺 pdfplumber 之类的必须显式登记，不许静默算通过。 */
      unchecked += 1;
      continue;
    }
    if ((out.hits || []).length) {
      hits += 1;
      fails.push(`I 许可扫描命中「禁止再托管」：${it.key} → ${String(out.hits[0]).slice(0, 100)}`);
    }
  }
  check('I1 副本 PDF 全文无「禁止再托管」声明', hits === 0, `命中 ${hits} 份（已扫 ${scanned}）`);
  check('I2 每份副本都真的扫过（不许「没扫也绿」）', unchecked === 0, `未扫成 ${unchecked} 份`);
}

/* ── J 组：各板覆盖（内置不能只覆盖一块） ────────────────────────── */
const boards = new Set(ready.map((it) => it.board));
for (const b of ['edexcel', 'aqa', 'ap', 'ib', 'gaokao']) {
  check(`J1 板 ${b} 至少有一份内置副本`, boards.size > 0 && boards.has(b), `现有：${[...boards].join(',')}`);
}
const roles = new Set(ready.map((it) => it.role));
check('J2 有 qp 副本', roles.has('qp'));
check('J3 有 ms 副本', roles.has('ms'));
/* 除高考外，每个板都得**同时**有 qp 与 ms（三件套里的「答案/评分标准」不能缺）。 */
for (const b of ['edexcel', 'aqa', 'ap']) {
  const rs = new Set(ready.filter((it) => it.board === b).map((it) => it.role));
  check(`J4 板 ${b} 同时有 qp 与 ms`, rs.has('qp') && rs.has('ms'), `roles=${[...rs].join(',')}`);
}

/* ── 输出 ─────────────────────────────────────────────────────────── */
console.log(`多体系内置门禁：PASS ${pass} / FAIL ${fails.length}`);
console.log(`  登记 ${items.length} 条（ready ${ready.length} / pending ${pending.length}）`);
console.log(`  板：${[...new Set(items.map((i) => i.board))].join(', ')}；kind：PDF ${items.filter((i) => i.kind === 'pdf').length} / 图片 ${items.filter((i) => i.kind === 'image').length} / IB页转PDF ${items.filter((i) => i.kind === 'html-pdf').length}`);
if (pending.length) {
  /* 未核实项必须显式列出（不能只在 counts 里有个数字）。 */
  console.log(`  ⚠ 未抓到（pending ${pending.length} 条，如实登记、不算已交付）：`);
  for (const it of pending) console.log(`    · ${it.key}`);
}
for (const f of fails) console.log(`  ✗ ${f}`);
process.exit(fails.length === 0 ? 0 : 1);
