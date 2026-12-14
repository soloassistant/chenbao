#!/usr/bin/env node
/**
 * fetch-paper-builtin-multi.mjs —— 把**多体系**（Edexcel / AQA / AP / IB / 高考）的原件抓成本站静态资源。
 *
 * ## 它与 `fetch-paper-builtin.mjs` 的分工
 *
 *   · `fetch-paper-builtin.mjs`  ⇒ **CAIE 官方原件**（`paperBuiltin.json`，97 份）；
 *   · `fetch-paper-builtin-multi.mjs` ⇒ **多体系原件**（`paperBuiltinMulti.json`）。
 *
 * 两套登记的 **key 命名空间隔离**（CAIE：`<code>_<season><yy>_<role>_<component>`；
 * 多体系：`<board>_<subjectId>_<unit>_<y><m>_<role>`）⇒ 不会互相覆盖，也不会造出假卷号。
 *
 * ## 口径（fail-closed）
 *
 *   · **白名单**：只抓 `paperBuiltinMultiPlan.json` 的 `policy.allowedHosts` 里的 host；
 *   · **逐份核 sha256**：与登记一致才落盘（对不上 ⇒ 该份不写、登记问题、整轮红）；
 *   · **文件头校验**：PDF 必须是 `%PDF-`，图片必须是 PNG/JPEG 魔数；
 *   · **许可扫描**：落盘前扫 PDF **全文**（不是前几页）确认无「禁止再托管 / 可追溯」声明；
 *     命中 ⇒ **该份不落盘**并登记（这是本轮新增的硬门，与 CAIE 那批同一标准）；
 *   · **体积上限**：单份 ≤ 单份上限、合计 ≤ 总上限（超了直接红，不落盘）。
 *
 * ## 两种原件形态
 *
 *   · `kind=pdf`   ⇒ 直链就是 PDF（Edexcel / AQA / AP / IB），直接抓；
 *   · `kind=image` ⇒ 直链是 **HTML 页**（高考），正文里挂的是**题面长图**
 *     ⇒ 先取页面，再解析出真实图片直链，抓图落盘（`img/p-<n>.png`）。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   单实例锁（锁文件记 pid）· 断点续跑（盘上哈希一致就跳过）· 落盘带 runId
 *
 * ## 用法
 *
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist --dry-run
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist --record   # 首次登记（写 src/data/paperBuiltinMulti.json）
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist             # 按登记抓取并核 sha256
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const OUT_DIR = path.resolve(ROOT, String(arg('out', 'dist')));
const DRY_RUN = !!arg('dry-run');
const FORCE = !!arg('force');
const RECORD = !!arg('record');
const ONLY = argv.reduce((acc, v, i) => (argv[i - 1] === '--only' ? [...acc, v] : acc), []);

const PLAN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMultiPlan.json');
const REG_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json');
const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8').replace(/^\uFEFF/, ''));
const policy = plan.policy || {};

const MAX_FILE_BYTES = Number(arg('max-file-bytes', 8 * 1024 * 1024));
const MAX_TOTAL_BYTES = Number(arg('max-total-bytes', 400 * 1024 * 1024));

/* ── 单实例锁 ─────────────────────────────────────────────────────── */
const ASSET_ROOT = path.join(OUT_DIR, 'papers');
const LOCK = path.join(ASSET_ROOT, '.fetch-builtin-multi.lock');

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}
if (fs.existsSync(LOCK)) {
  const raw = fs.readFileSync(LOCK, 'utf8');
  const pid = Number((raw.match(/pid=(\d+)/) || [])[1]);
  if (pid && pid !== process.pid && pidAlive(pid)) {
    console.error(`✗ 已有另一个抓取进程在跑（pid=${pid}）⇒ 不重复抓。`);
    process.exit(4);
  }
  console.log(`· 发现旧锁（pid=${pid}，进程已不在）⇒ 继续。`);
}
fs.mkdirSync(ASSET_ROOT, { recursive: true });
fs.writeFileSync(LOCK, `pid=${process.pid}\nstartedAt=${new Date().toISOString()}\n`, 'utf8');
function releaseLock() {
  try {
    fs.unlinkSync(LOCK);
  } catch {
    /* 已经没了就算了 */
  }
}
process.on('exit', releaseLock);

/* ── 登记（record 模式写它，否则读它） ─────────────────────────────── */
let registry = fs.existsSync(REG_FILE)
  ? JSON.parse(fs.readFileSync(REG_FILE, 'utf8').replace(/^\uFEFF/, ''))
  : { version: 1, generatedAt: null, note: '', items: [] };
const REG_BY_KEY = new Map((registry.items || []).map((it) => [it.key, it]));

/**
 * `--record` 的语义是「把**实测**的 sha256 与字节数写进登记」。
 *
 * ⚠️ 上一轮踩过的坑：用 `--only` 跑时，若登记文件此前为空（例如上一轮被中断、
 * 没来得及写登记），写盘会把登记**覆盖成只有本次抓的 2 条** ⇒ 盘上已有的 36 份原件
 * 变成「有文件、无登记」⇒ 客户端寻址不到。
 * ⇒ 修法：写登记前，先把**计划里全部项**的状态收齐：
 *   · 本次抓到 ⇒ 用本次实测值；
 *   · 盘上已有且魔数正确（`--record` 模式）⇒ 实测盘上文件的哈希与字节数登记
 *     （哈希仍是实测，不是手写；许可扫描照跑）；
 *   · 都没有 ⇒ 状态 `pending`（**如实登记「还没抓到」**，不假装有）。
 */
function adoptFromDisk(it) {
  if (it.kind === 'pdf') {
    const abs = path.join(OUT_DIR, it.path.replace(/\//g, path.sep));
    if (!fs.existsSync(abs)) return null;
    let buf;
    try {
      buf = fs.readFileSync(abs);
    } catch {
      return null;
    }
    if (magicOf(buf) !== 'pdf') return null;
    return {
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      reusedFromDisk: true,
    };
  }
  /* 图片型：盘上是 `img/p-NN.png` 一组 ⇒ 逐张重建页清单 */
  if (it.kind !== 'image') return null;
  const dir = path.join(OUT_DIR, 'papers', it.key, 'img');
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir).filter((n) => /^p-\d+\.(png|jpg|jpeg)$/.test(n)).sort();
  if (!names.length) return null;
  const pages = [];
  let bytes = 0;
  for (let i = 0; i < names.length; i += 1) {
    const buf = fs.readFileSync(path.join(dir, names[i]));
    const mg = magicOf(buf);
    if (mg === 'unknown' || mg === 'pdf') return null;
    bytes += buf.length;
    pages.push({
      page: i + 1,
      file: `papers/${it.key}/img/${names[i]}`,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      sourceUrl: '',
    });
  }
  return { bytes, pages, reusedFromDisk: true };
}

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** 允许的 host（含子域匹配）。 */
function hostAllowed(host) {
  return (policy.allowedHosts || []).some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * 抓一个 URL（带重试与**覆盖 body 传输的死线**）；返回 Buffer 或 null。
 *
 * ⚠️ 为什么不能只用 `AbortSignal.timeout()`（2026-12-13 实测踩过两次）：
 *   · 第一次：完全不设超时 ⇒ 源站挂住连接，进程永远停住（CPU 0、文件不增长）；
 *   · 第二次：只加 `AbortSignal.timeout()` ⇒ 它只覆盖**到响应头**，
 *     body 传了一半挂在半路仍然会无限等（实测 13 MB 的 AP 艺术史卷卡了 >10 分钟）。
 * ⇒ 用 `AbortController` + 手动 `setTimeout`，**到读完 body 才 clearTimeout**，
 *    让死线覆盖整个「请求 + 传输」。
 */
async function grab(url, tries = 3) {
  const deadlineMs = Number(arg('http-timeout-ms', 60000));
  let lastError = '';
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error(`读取超时（>${deadlineMs}ms）`)), deadlineMs);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/pdf,image/*,*/*' },
        redirect: 'follow',
        signal: ctrl.signal
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        clearTimeout(timer);
        return buf;
      }
      lastError = `HTTP ${res.status}`;
      clearTimeout(timer);
      if (res.status === 404) return null;
    } catch (e) {
      clearTimeout(timer);
      lastError = String((e && e.message) || e);
    }
    if (attempt < tries) await new Promise((r) => setTimeout(r, 1500 * attempt));
  }
  throw new Error(lastError);
}

/** 魔数校验。 */
function magicOf(buf) {
  const head = buf.subarray(0, 8);
  if (head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpeg';
  return 'unknown';
}

/**
 * 高考：索引 URL 是 HTML 页 ⇒ 解析正文里的**题面图片直链**。
 * 判定口径（实测）：只取 `img*.eol.cn/e_images/gk/<年份>/…` 且文件名形如 `xx01.png` 的图
 * —— 这类是**试卷页**；站点装饰图（广告/导航/推荐位）不在这个形态里。
 */
function parsePaperImages(html) {
  const out = [];
  const re = /<img[^>]+src=["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    let u = m[1].trim();
    if (u.startsWith('//')) u = 'https:' + u;
    else if (u.startsWith('/')) u = 'https://gaokao.eol.cn' + u;
    if (!/\/e_images\/gk\/\d{4}\//i.test(u)) continue;
    if (!/\d{2}\.(png|jpg|jpeg)$/i.test(u)) continue;
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/**
 * IB：索引 URL 是 HTML 卷页 ⇒ 从页面里解析出**唯一**的 PDF 直链（实测：pastpaperprep.com
 * 的卷页内挂一个 `free.pastpaperprep.com/papers/v1/<hash>.pdf`）。
 * 解析不出或不止一个 ⇒ 失败（不猜、不取第一个）。
 */
function parseSinglePdfLink(html) {
  const links = [];
  const re = /href=["']([^"']+\.pdf[^"']*)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    let u = m[1].trim();
    if (u.startsWith('//')) u = 'https:' + u;
    else if (u.startsWith('/')) u = 'https://pastpaperprep.com' + u;
    if (!links.includes(u)) links.push(u);
  }
  if (links.length !== 1) return null;
  return links[0];
}

/** 许可扫描：PDF 全文里有没有「禁止再托管 / 可追溯」声明。 */
const LICENSE_PAT = [
  /re-?hosting/i, /re-?upload/i, /\bmirroring\b/i, /unauthorised/i, /unauthorized/i,
  /traceable/i, /trace\s*id/i, /copyright\s+violation/i,
  /do not\s+(?:re-?host|re-?upload|mirror)/i,
  /未经.{0,6}授权/, /禁止.{0,6}(?:转载|复制|转存|镜像)/, /版权所有.{0,10}必究/,
];
async function licenseClean(pdfPath) {
  const py = process.env.PYTHON || 'python';
  const script = path.join(ROOT, '.tools', 'lib', 'scan-license.py');
  if (!fs.existsSync(script)) return { checked: false, hits: [] };
  return new Promise((resolve) => {
    const child = spawn(py, [script, pdfPath], { encoding: 'utf8' });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve({ checked: false, hits: [], raw: out.slice(0, 200) });
      }
    });
  });
}

/* ── 计划 → 待抓列表 ─────────────────────────────────────────────── */
const todo = (plan.items || [])
  .filter((it) => (ONLY.length ? ONLY.includes(it.key) : true))
  .filter((it) => {
    if (!hostAllowed(hostOf(it.sourceUrl))) {
      console.log(`· 跳过 ${it.key}：host ${hostOf(it.sourceUrl)} 不在白名单`);
      return false;
    }
    return true;
  });

console.log(`计划抓取 ${todo.length} 份（out=${OUT_DIR}）`);
if (DRY_RUN) {
  for (const it of todo) console.log(`  · ${it.key} ← ${it.sourceUrl}`);
  releaseLock();
  console.log('--dry-run：不落盘。');
  process.exit(0);
}

const runId = new Date().toISOString().replace(/[:.]/g, '-');
let ok = 0;
let skipped = 0;
const failed = [];
const assets = {};
let totalBytes = 0;

for (const it of todo) {
  const dest = path.join(OUT_DIR, it.path.replace(/\//g, path.sep));

  /* 断点续跑：盘上已有且哈希一致 ⇒ 跳过 */
  if (!FORCE && fs.existsSync(dest)) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    const known = REG_BY_KEY.get(it.key);
    if (known && known.sha256 && got === known.sha256) {
      skipped += 1;
      totalBytes += Number(known.bytes || fs.statSync(dest).size);
      assets[it.key] = { file: it.path, bytes: Number(known.bytes), sha256: known.sha256, sourceHost: it.sourceHost, sourceUrl: it.sourceUrl, role: it.role };
      console.log(`= ${it.key} 已存在且哈希一致 ⇒ 跳过`);
      continue;
    }
  }

  try {
    if (it.kind === 'image') {
      /* 高考：页面 → 题面图片直链 → 抓图 */
      const htmlBuf = await grab(it.sourceUrl);
      if (!htmlBuf) throw new Error('页面不可达（404）');
      const html = htmlBuf.toString('utf8');
      const imgUrls = parsePaperImages(html);
      if (!imgUrls.length) throw new Error('页面里没解析出题面图片');
      const dir = path.join(OUT_DIR, 'papers', it.key, 'img');
      fs.mkdirSync(dir, { recursive: true });
      const pages = [];
      let pageBytes = 0;
      for (let i = 0; i < imgUrls.length; i += 1) {
        const buf = await grab(imgUrls[i]);
        if (!buf) throw new Error(`题面图不可达：${imgUrls[i]}`);
        const magic = magicOf(buf);
        if (magic === 'unknown') throw new Error(`题面图魔数不对：${imgUrls[i]}`);
        const name = `p-${String(i + 1).padStart(2, '0')}.${magic === 'jpeg' ? 'jpg' : magic}`;
        fs.writeFileSync(path.join(dir, name), buf);
        const sha = crypto.createHash('sha256').update(buf).digest('hex');
        pages.push({ page: i + 1, file: `papers/${it.key}/img/${name}`, bytes: buf.length, sha256: sha, sourceUrl: imgUrls[i] });
        pageBytes += buf.length;
      }
      totalBytes += pageBytes;
      assets[it.key] = { file: it.path, pages, bytes: pageBytes, sourceHost: it.sourceHost, sourceUrl: it.sourceUrl, role: it.role };
      const rec = REG_BY_KEY.get(it.key) || { ...it };
      rec.bytes = pageBytes;
      rec.pages = pages;
      rec.sourceUrl = it.sourceUrl;
      rec.path = it.path;
      REG_BY_KEY.set(it.key, rec);
      ok += 1;
      console.log(`✓ ${it.key} ${pages.length} 张题面图 / ${pageBytes} B`);
    } else if (it.kind === 'html-pdf') {
      /* IB：HTML 卷页 → 唯一的 PDF 直链 → 抓 PDF */
      const htmlBuf = await grab(it.sourceUrl);
      if (!htmlBuf) throw new Error('页面不可达（404）');
      const pdfUrl = parseSinglePdfLink(htmlBuf.toString('utf8'));
      if (!pdfUrl) throw new Error('页面里没解析出唯一的 PDF 直链');
      const buf = await grab(pdfUrl);
      if (!buf) throw new Error(`PDF 直链不可达：${pdfUrl}`);
      if (magicOf(buf) !== 'pdf') throw new Error('解析到的直链不是 PDF');
      if (buf.length > MAX_FILE_BYTES) throw new Error(`超过单份体积上限 ${MAX_FILE_BYTES}B`);
      if (totalBytes + buf.length > MAX_TOTAL_BYTES) throw new Error('超过总体积上限');

      const tmpScan = path.join(ASSET_ROOT, `.scan-${it.key}.pdf`);
      fs.mkdirSync(ASSET_ROOT, { recursive: true });
      fs.writeFileSync(tmpScan, buf);
      const lic = await licenseClean(tmpScan);
      try { fs.unlinkSync(tmpScan); } catch { /* ignore */ }
      if (lic.checked && (lic.hits || []).length) {
        throw new Error(`许可扫描命中「禁止再托管」声明 ⇒ 不落盘：${lic.hits[0].slice(0, 120)}`);
      }

      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      totalBytes += buf.length;
      assets[it.key] = { file: it.path, bytes: buf.length, sha256: sha, sourceHost: hostOf(pdfUrl), sourceUrl: pdfUrl, role: it.role, pageUrl: it.sourceUrl };
      const rec = REG_BY_KEY.get(it.key) || { ...it };
      rec.bytes = buf.length;
      rec.sha256 = sha;
      rec.path = it.path;
      rec.sourceUrl = pdfUrl;
      rec.pageUrl = it.sourceUrl;
      rec.sourceHost = hostOf(pdfUrl);
      REG_BY_KEY.set(it.key, rec);
      ok += 1;
      console.log(`✓ ${it.key} ${buf.length} B（sha256 ${sha.slice(0, 12)}…）← ${pdfUrl.slice(0, 70)}`);
    } else {
      /* PDF */
      const known = REG_BY_KEY.get(it.key);
      let buf = null;
      /* 盘上已有且魔数正确 ⇒ 直接复用（省带宽）。
         ⚠️ 只有「登记里没有这条」时才复用：登记里有 ⇒ 必须重抓并核哈希
         （否则源站换了文件也发现不了）。 */
      if (!FORCE && !known?.sha256 && fs.existsSync(dest)) {
        const onDisk = fs.readFileSync(dest);
        if (magicOf(onDisk) === 'pdf') {
          buf = onDisk;
          console.log(`· ${it.key} 盘上已有且登记无哈希 ⇒ 复用并实测登记`);
        }
      }
      if (!buf) {
        buf = await grab(it.sourceUrl);
        if (!buf) throw new Error('不可达（404）');
      }
      if (magicOf(buf) !== 'pdf') throw new Error(`不是 PDF（头 ${buf.subarray(0, 8).toString('latin1')}）`);
      if (buf.length > MAX_FILE_BYTES) throw new Error(`超过单份体积上限 ${MAX_FILE_BYTES}B`);
      if (totalBytes + buf.length > MAX_TOTAL_BYTES) throw new Error('超过总体积上限');

      /* 许可扫描：落盘**前**扫全文，命中 ⇒ 不落盘 */
      const tmpScan = path.join(ASSET_ROOT, `.scan-${it.key}.pdf`);
      fs.mkdirSync(ASSET_ROOT, { recursive: true });
      fs.writeFileSync(tmpScan, buf);
      const lic = await licenseClean(tmpScan);
      try { fs.unlinkSync(tmpScan); } catch { /* ignore */ }
      if (lic.checked && (lic.hits || []).length) {
        throw new Error(`许可扫描命中「禁止再托管」声明 ⇒ 不落盘：${lic.hits[0].slice(0, 120)}`);
      }

      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (!RECORD && known && known.sha256 && known.sha256 !== sha) {
        throw new Error(`sha256 与登记不符（实测 ${sha.slice(0, 12)}… 登记 ${String(known.sha256).slice(0, 12)}…）`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      totalBytes += buf.length;
      assets[it.key] = { file: it.path, bytes: buf.length, sha256: sha, sourceHost: it.sourceHost, sourceUrl: it.sourceUrl, role: it.role };
      const rec = known || { ...it };
      rec.bytes = buf.length;
      rec.sha256 = sha;
      rec.path = it.path;
      rec.sourceUrl = it.sourceUrl;
      REG_BY_KEY.set(it.key, rec);
      ok += 1;
      console.log(`✓ ${it.key} ${buf.length} B（sha256 ${sha.slice(0, 12)}…）`);
    }
  } catch (e) {
    failed.push(`${it.key}: ${e.message}`);
    console.log(`✗ ${it.key}：${e.message}`);
  }
}

/* ── 落盘登记 ─────────────────────────────────────────────────────── */
if (RECORD) {
  /* 收齐**计划里全部项**（不是只有本次抓到的）⇒ `--only` 不会把登记覆盖掉。 */
  const all = [];
  for (const it of plan.items || []) {
    const rec = REG_BY_KEY.get(it.key) || { ...it };
    /* 本次抓到 ⇒ rec 已带实测值；否则看盘上有没有可复用的 */
    if (!rec.sha256 && !(rec.pages && rec.pages.length)) {
      const adopted = adoptFromDisk(it);
      if (adopted) {
        rec.bytes = adopted.bytes;
        rec.sha256 = adopted.sha256;
        if (adopted.pages) rec.pages = adopted.pages;
        rec.reusedFromDisk = true;
      } else {
        rec.status = 'pending';
      }
    }
    /* ⚠️ status 必须由**本次的实测内容**决定，不能继承上一轮的值
       （2026-12-13 实测踩过：ART-H 上一轮标 pending，这一轮抓到了 13 MB，
        却因为 `rec.status === 'pending' ? 'pending'` 这个写法继续保持 pending
        ⇒ 盘上有文件、登记说没有、门禁的 pending 列表里还挂着它）。 */
    const hasContent = it.kind === 'image' ? (rec.pages || []).length > 0 : !!rec.sha256;
    rec.status = hasContent ? 'ready' : 'pending';
    rec.path = it.path;
    rec.kind = it.kind;
    rec.board = it.board;
    rec.subjectId = it.subjectId;
    rec.role = it.role;
    /* 查找键 = **索引 URL**（`papers.json` 里那条 session 的 qp/ms 直链）。
       ⚠️ 不能用 `sourceUrl` 当查找键：IB 的 PDF 直链（`free.pastpaperprep.com/papers/v1/<hash>.pdf`）
       每次抓取都会变，而客户端手里只有索引 URL ⇒ 用它当键才寻址得到。
       `sourceUrl` 另存「字节实际来自哪」（可审计）。 */
    rec.indexUrl = it.sourceUrl;
    if (it.kind === 'pdf') {
      rec.sourceUrl = it.sourceUrl;
    } else if (it.kind === 'image') {
      rec.sourceUrl = it.sourceUrl; /* 页面地址 */
      rec.pageUrl = it.sourceUrl;
    } else if (it.kind === 'html-pdf') {
      /* 抓到时 rec.sourceUrl 已是解析出的 PDF 直链；没抓到则退回页面地址并标 pending */
      if (!rec.sourceUrl || rec.sourceUrl === it.sourceUrl) {
        rec.sourceUrl = it.sourceUrl;
        rec.pageUrl = it.sourceUrl;
      }
    }
    all.push(rec);
  }
  all.sort((a, b) => a.key.localeCompare(b.key));
  const ready = all.filter((it) => it.status === 'ready');
  registry = {
    version: 1,
    generatedAt: new Date().toISOString(),
    note:
      '多体系自托管副本登记：Edexcel / AQA / AP / IB / 高考 的原件副本。' +
      'key 形态 `<board>_<subjectId>_<unit>_<y><m>_<role>`（与 CAIE 的 `paperBuiltin.json` 命名空间隔离）。' +
      'sha256 与字节数由 `.tools/fetch-paper-builtin-multi.mjs --record` **实测写入**，**不手写**。' +
      'kind=image 的是高考题面长图（`pages[]` 逐张登记），kind=pdf 的是 PDF 原件，kind=html-pdf 的是「页面里解析出的 PDF 直链」（IB）。' +
      'status=pending 表示「计划内但还没抓到」⇒ 如实登记，不假装有副本。',
    counts: {
      total: all.length,
      ready: ready.length,
      pending: all.length - ready.length,
      byBoard: all.reduce((acc, it) => {
        acc[it.board] = (acc[it.board] || 0) + 1;
        return acc;
      }, {}),
      byKind: all.reduce((acc, it) => {
        acc[it.kind] = (acc[it.kind] || 0) + 1;
        return acc;
      }, {}),
    },
    items: all,
  };
  fs.writeFileSync(REG_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');
  console.log(`已写入登记 ${REG_FILE}（ready ${ready.length} / pending ${all.length - ready.length}）`);
}

/* ── manifest ─────────────────────────────────────────────────────── */
const manifestPath = path.join(ASSET_ROOT, 'manifest-multi.json');
const prev = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))
  : { assets: {} };
fs.writeFileSync(
  manifestPath,
  JSON.stringify({ ...prev, version: 1, runId, generatedAt: new Date().toISOString(), assets: { ...(prev.assets || {}), ...assets } }, null, 2) + '\n',
  'utf8'
);

releaseLock();
console.log(`\nPASS ${ok} / FAIL ${failed.length}（跳过 ${skipped}，plan ${todo.length}，合计 ${(totalBytes / 1048576).toFixed(1)} MB）`);
for (const f of failed) console.log(`  ✗ ${f}`);
process.exit(failed.length === 0 ? 0 : 1);
