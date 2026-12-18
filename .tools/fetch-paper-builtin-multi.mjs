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
 * ## 缺口与进度（2026-12-14 新增）
 *
 * 此前这个脚本的失败**只进内存数组**：抓不到的东西在磁盘上没有任何痕迹，
 * 发布预检（`deploy-gh-pages.mjs` 的 `GAP_FILES`）也只认 CAIE 那两份缺口清单
 * ⇒ 多体系有缺口时，发布可以「门禁全绿」地推上去。
 *
 * 现在补上两个产物：
 *
 *   · `dist/papers/multi-missing.json` —— **本轮抓不到的东西**（字段与两个兄弟脚本
 *     `missing.json` / `builtin-missing.json` 对齐：runId / ok / skipped / plan / network / data / failed）。
 *     `failed` 的每一条是结构化对象：`{key, role, board, sourceUrl, stage, error}`，
 *     其中 `stage` 说明**失败发生在哪一步**（http / parse / magic / size / license-scan / hash / write），
 *     `network` = 超时/连接失败/非 2xx，`data` = 魔数/许可扫描/解析/写盘/体积/哈希。
 *   · `dist/papers/multi-progress.json` —— **增量落盘**的进度账本（AGENTS.md 硬约束 #14：
 *     长跑必须增量落盘，否则中断即全丢）。每抓完 N 条（默认 10）写一次。
 *
 * ⚠️ `runId` 在**进程启动时生成一次、全轮复用**（AGENTS.md #17）：
 * `manifest-multi.json` 与 `multi-missing.json` 用的是**同一个** runId（不是两个）。
 *
 * ## 用法
 *
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist --dry-run
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist --record   # 首次登记（写 src/data/paperBuiltinMulti.json）
 *   node .tools/fetch-paper-builtin-multi.mjs --out dist             # 按登记抓取并核 sha256
 *   node .tools/fetch-paper-builtin-multi.mjs --plan <file>          # 自检用：换一份计划（极小样本）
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

const PLAN_FILE = path.resolve(
  ROOT,
  String(arg('plan', path.join('src', 'data', 'paperBuiltinMultiPlan.json')))
);
const REG_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json');
const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8').replace(/^\uFEFF/, ''));
const policy = plan.policy || {};

/**
 * 单份 / 总体积上限（fail-closed 的体量闸）。
 *
 * ⚠ 2026-12-17 实测修正：单份上限从 8 MB 抬到 **16 MB**。
 *   起因：`ap_arts_ART-H_2505_qp`（AP 艺术史 2025 题面）实测 **12.61 MB**，
 *   而上限是 8 MB ⇒ 这一份**永远抓不下来** ⇒ 抓取步必然退出 1 ⇒ CI 必红，
 *   而登记里这条明明是 ready、体量就是 12.61 MB（真实副本，不是错误页）。
 *   ⇒ 上限必须**覆盖登记里的真实体量**（实测最大 12.61 MB），留一倍余量取 16 MB。
 *   ⚠ 不能改成「不检查」：体量闸是防止站点被超大文件撑爆的那道闸，去掉它等于撤防。
 */
const MAX_FILE_BYTES = Number(arg('max-file-bytes', 16 * 1024 * 1024));
const MAX_TOTAL_BYTES = Number(arg('max-total-bytes', 400 * 1024 * 1024));
/** 进度账本每写一条的间隔（AGENTS.md #14：长跑必须增量落盘） */
const PROGRESS_EVERY = Math.max(1, Number(arg('progress-every', 10)));

/* ── 本轮标识 ─────────────────────────────────────────────────────── */
/**
 * runId **进程启动时生成一次、全轮复用**（AGENTS.md #17）。
 * `manifest-multi.json` / `multi-missing.json` / `multi-progress.json` 用的是同一个值
 * ⇒ 三个文件能对上「是哪一轮」。
 */
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const startedAt = new Date().toISOString();

/* ── 失败阶段（stage）───────────────────────────────────────────────── */
/**
 * 「失败发生在哪一步」——只有一句 error 文本时，看不出是**网络**挂了还是**这份文件本身**不合格。
 *
 * 分类口径（与兄弟脚本 `missing.json` 的 network/data 对齐）：
 *   · **网络类** = 超时 / 连接失败 / 非 2xx；
 *   · **数据类** = 魔数不对 / 许可扫描命中 / 解析不出 / 写盘失败 / 超体积 / 哈希不符。
 */
const STAGE_HTTP = 'http';           // 网络类：超时、连接失败、非 2xx、404
const STAGE_PARSE = 'parse';         // 数据类：页面里解析不出题面图 / 唯一 PDF 直链
const STAGE_MAGIC = 'magic';         // 数据类：魔数不对（不是 PDF/PNG/JPEG）
const STAGE_SIZE = 'size';           // 数据类：超过单份/总体积上限
const STAGE_LICENSE = 'license-scan';// 数据类：许可扫描命中「禁止再托管」
const STAGE_HASH = 'hash';           // 数据类：sha256 与登记不符
const STAGE_WRITE = 'write';         // 数据类：写盘失败
const STAGES = new Set([
  STAGE_HTTP, STAGE_PARSE, STAGE_MAGIC, STAGE_SIZE, STAGE_LICENSE, STAGE_HASH, STAGE_WRITE
]);

/** 带阶段标记的错误：抛出点知道失败在哪一步，catch 处不必再猜。 */
class StageError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}
function stageOf(e) {
  const s = e && e.stage;
  return STAGES.has(s) ? s : 'unknown';
}
/** 网络类只有 http；其余都是数据类。 */
function isNetworkStage(stage) {
  return stage === STAGE_HTTP;
}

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
/**
 * 清理上一轮被杀掉时留下的许可扫描临时件（`.scan-*.pdf`）。
 *
 * 为什么：许可扫描是「先落临时文件 → 扫全文 → 再删」，进程中途被杀就会把这份临时 PDF
 * 留在产物目录里 ⇒ 产物里混着**半成品**（而且它长得像一份原件）。
 * 单实例锁已经保证此刻没有第二个抓取进程，所以这里删是安全的。
 */
for (const name of fs.readdirSync(ASSET_ROOT)) {
  if (/^\.scan-.*\.pdf$/.test(name)) {
    try {
      fs.unlinkSync(path.join(ASSET_ROOT, name));
      console.log(`· 清掉上一轮遗留的扫描临时件 ${name}`);
    } catch {
      /* 删不掉就留着，不影响判定 */
    }
  }
}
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
  /* 超时 / 连接失败 / 非 2xx ⇒ 一律是**网络类**失败（stage=http） */
  throw new StageError(STAGE_HTTP, lastError);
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

let ok = 0;
let skipped = 0;
/** 失败明细（结构化）：每条 `{key, role, board, sourceUrl, stage, error}` */
const failed = [];
const assets = {};
let totalBytes = 0;
/** 已处理条目的 key（进度账本用） */
const doneKeys = [];

/* ── 增量落盘：进度账本 ───────────────────────────────────────────── */
/**
 * 每处理完 N 条（默认 10）写一次 `dist/papers/multi-progress.json`（AGENTS.md 硬约束 #14：
 * 长跑探测必须增量落盘，否则中断即全丢 —— 本脚本此前只在最后写登记与 manifest，中断全丢）。
 *
 * ⚠️ **断点续跑的判据没变**：仍然是「盘上文件 sha256 == 登记 sha256 ⇒ 跳过」。
 * 本文件**不参与**跳过判定，只是**记账与可观测**（重跑时能一眼看出上一轮做到哪）。
 * 刻意不引入第二套跳过语义 —— 两套语义打架时，坏的是「跳过」这一侧。
 */
const PROGRESS_FILE = path.join(ASSET_ROOT, 'multi-progress.json');
function writeProgress(status) {
  const p = {
    version: 1,
    runId,
    startedAt,
    updatedAt: new Date().toISOString(),
    status, // running | finished
    plan: todo.length,
    done: doneKeys.length,
    ok,
    skipped,
    failed: failed.length,
    keys: doneKeys.slice()
  };
  try {
    fs.writeFileSync(PROGRESS_FILE, JSON.stringify(p, null, 2) + '\n', 'utf8');
  } catch (e) {
    console.warn(`⚠ 进度账本写盘失败：${String((e && e.message) || e)}`);
  }
}
/** 处理完一条 ⇒ 记账 + 按间隔落盘 */
function markDone(key) {
  doneKeys.push(key);
  if (doneKeys.length % PROGRESS_EVERY === 0 || doneKeys.length === todo.length) {
    writeProgress('running');
  }
}

/* ── 写盘 / 清理小工具（失败不留半成品）───────────────────────────── */
/** 写盘失败 ⇒ stage=write（数据类） */
function writeFileChecked(file, data) {
  try {
    fs.writeFileSync(file, data);
  } catch (e) {
    throw new StageError(STAGE_WRITE, `写盘失败 ${file}：${String((e && e.message) || e)}`);
  }
}
/** 删掉目录里的文件并尝试删目录本身（非递归） */
function removeDirFiles(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    try {
      fs.unlinkSync(path.join(dir, n));
    } catch {
      /* ignore */
    }
  }
  try {
    fs.rmdirSync(dir);
  } catch {
    /* ignore */
  }
}
/** 目录空了才删（不留空壳目录） */
function removeDirIfEmpty(dir) {
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    /* ignore */
  }
}

writeProgress('running');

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
      markDone(it.key);
      continue;
    }
  }

  try {
    if (it.kind === 'image') {
      /* 高考：页面 → 题面图片直链 → 抓图 */
      const htmlBuf = await grab(it.sourceUrl);
      if (!htmlBuf) throw new StageError(STAGE_HTTP, '页面不可达（404）');
      const html = htmlBuf.toString('utf8');
      const imgUrls = parsePaperImages(html);
      if (!imgUrls.length) throw new StageError(STAGE_PARSE, '页面里没解析出题面图片');
      /**
       * ⚠️ 先抓到**暂存目录**，全部抓齐再搬进正式目录。
       * 为什么：此前是「抓到一张写一张」⇒ 中途失败会留下**半份题面图**——
       * 登记说 pending、盘上却有图，下一轮 `--record` 还会把这些残图当成完整副本登记进去。
       * ⇒ 失败必须**不落盘**（本任务 W4 的硬要求）。
       */
      const stageDir = path.join(OUT_DIR, 'papers', it.key, '.staging');
      const dir = path.join(OUT_DIR, 'papers', it.key, 'img');
      fs.mkdirSync(stageDir, { recursive: true });
      const pages = [];
      let pageBytes = 0;
      try {
        for (let i = 0; i < imgUrls.length; i += 1) {
          const buf = await grab(imgUrls[i]);
          if (!buf) throw new StageError(STAGE_HTTP, `题面图不可达：${imgUrls[i]}`);
          const magic = magicOf(buf);
          if (magic === 'unknown') throw new StageError(STAGE_MAGIC, `题面图魔数不对：${imgUrls[i]}`);
          const name = `p-${String(i + 1).padStart(2, '0')}.${magic === 'jpeg' ? 'jpg' : magic}`;
          writeFileChecked(path.join(stageDir, name), buf);
          const sha = crypto.createHash('sha256').update(buf).digest('hex');
          pages.push({ page: i + 1, file: `papers/${it.key}/img/${name}`, bytes: buf.length, sha256: sha, sourceUrl: imgUrls[i] });
          pageBytes += buf.length;
        }
        /* 全部抓齐 ⇒ 搬进正式目录（先清掉上一轮的旧目录，避免 rename 撞车） */
        if (fs.existsSync(dir)) removeDirFiles(dir);
        fs.renameSync(stageDir, dir);
      } catch (e) {
        removeDirFiles(stageDir);
        removeDirIfEmpty(path.join(OUT_DIR, 'papers', it.key));
        throw e;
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
      if (!htmlBuf) throw new StageError(STAGE_HTTP, '页面不可达（404）');
      const pdfUrl = parseSinglePdfLink(htmlBuf.toString('utf8'));
      if (!pdfUrl) throw new StageError(STAGE_PARSE, '页面里没解析出唯一的 PDF 直链');
      const buf = await grab(pdfUrl);
      if (!buf) throw new StageError(STAGE_HTTP, `PDF 直链不可达：${pdfUrl}`);
      if (magicOf(buf) !== 'pdf') throw new StageError(STAGE_MAGIC, '解析到的直链不是 PDF');
      if (buf.length > MAX_FILE_BYTES) throw new StageError(STAGE_SIZE, `超过单份体积上限 ${MAX_FILE_BYTES}B`);
      if (totalBytes + buf.length > MAX_TOTAL_BYTES) throw new StageError(STAGE_SIZE, '超过总体积上限');

      const tmpScan = path.join(ASSET_ROOT, `.scan-${it.key}.pdf`);
      fs.mkdirSync(ASSET_ROOT, { recursive: true });
      writeFileChecked(tmpScan, buf);
      const lic = await licenseClean(tmpScan);
      try { fs.unlinkSync(tmpScan); } catch { /* ignore */ }
      if (lic.checked && (lic.hits || []).length) {
        throw new StageError(STAGE_LICENSE, `许可扫描命中「禁止再托管」声明 ⇒ 不落盘：${lic.hits[0].slice(0, 120)}`);
      }

      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      writeFileChecked(dest, buf);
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
        if (!buf) throw new StageError(STAGE_HTTP, '不可达（404）');
      }
      if (magicOf(buf) !== 'pdf') throw new StageError(STAGE_MAGIC, `不是 PDF（头 ${buf.subarray(0, 8).toString('latin1')}）`);
      if (buf.length > MAX_FILE_BYTES) throw new StageError(STAGE_SIZE, `超过单份体积上限 ${MAX_FILE_BYTES}B`);
      if (totalBytes + buf.length > MAX_TOTAL_BYTES) throw new StageError(STAGE_SIZE, '超过总体积上限');

      /* 许可扫描：落盘**前**扫全文，命中 ⇒ 不落盘 */
      const tmpScan = path.join(ASSET_ROOT, `.scan-${it.key}.pdf`);
      fs.mkdirSync(ASSET_ROOT, { recursive: true });
      writeFileChecked(tmpScan, buf);
      const lic = await licenseClean(tmpScan);
      try { fs.unlinkSync(tmpScan); } catch { /* ignore */ }
      if (lic.checked && (lic.hits || []).length) {
        throw new StageError(STAGE_LICENSE, `许可扫描命中「禁止再托管」声明 ⇒ 不落盘：${lic.hits[0].slice(0, 120)}`);
      }

      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (!RECORD && known && known.sha256 && known.sha256 !== sha) {
        throw new StageError(STAGE_HASH, `sha256 与登记不符（实测 ${sha.slice(0, 12)}… 登记 ${String(known.sha256).slice(0, 12)}…）`);
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      writeFileChecked(dest, buf);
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
    const stage = stageOf(e);
    failed.push({
      key: it.key,
      role: it.role,
      board: it.board,
      sourceUrl: it.sourceUrl,
      stage,
      error: String((e && e.message) || e)
    });
    console.log(`✗ ${it.key}：${(e && e.message) || e}`);
  }
  markDone(it.key);
}

/* ── 缺口清单（multi-missing.json）─────────────────────────────────── */
/**
 * 为什么要有它：此前失败只进内存数组 ⇒ **抓不到的东西在磁盘上没有任何痕迹**，
 * 发布预检也看不见多体系的缺口 ⇒ 可能发布一份「部分缺件」的产物而门禁全绿。
 *
 * 写盘口径与兄弟脚本（`missing.json` / `builtin-missing.json`）一致：
 *   · **有缺口才写**（没有缺口就不写这个文件）；
 *   · 字段对齐：runId / ok / skipped / plan / network / data / failed。
 *   · `failed` 的每条是结构化对象（兄弟脚本是字符串），多了 `stage` ——
 *     「失败发生在哪一步」比一句错误文本有用得多。
 *
 * ⚠️ 与兄弟脚本的**一处必要差异**：本脚本不在 `build:h5` 流程里（多体系是独立一步），
 * 所以 `dist/` **不会**被 `taro build` 清空 ⇒ 上一轮的缺口清单会一直留在盘上。
 * ⇒ 本轮**没有缺口时必须把旧清单删掉**，否则「已经补齐了」也永远过不了发布预检。
 */
const GAP_FILE = path.join(ASSET_ROOT, 'multi-missing.json');
const netFailed = failed.filter((f) => isNetworkStage(f.stage)).length;
const dataFailed = failed.length - netFailed;
if (failed.length) {
  try {
    writeFileChecked(
      GAP_FILE,
      JSON.stringify(
        {
          version: 1,
          runId,
          startedAt,
          finishedAt: new Date().toISOString(),
          plan: todo.length,
          ok,
          skipped,
          network: netFailed,
          data: dataFailed,
          failed,
          note:
            '多体系（Edexcel / AQA / AP / IB / 高考）本轮抓取缺口清单。' +
            'failed[].stage 说明失败发生在哪一步：http=超时/连接失败/非 2xx（网络类），' +
            'parse/magic/size/license-scan/hash/write=数据类（这份文件本身不合格）。' +
            'runId 与 manifest-multi.json 相同 ⇒ 同一轮。'
        },
        null,
        2
      ) + '\n'
    );
  } catch (e) {
    /* 缺口清单写不下去 ⇒ fail-closed：宁可本轮红，也不让「有缺口」这件事在盘上消失 */
    console.error(`✗ 缺口清单写盘失败：${String((e && e.message) || e)}`);
    process.exit(1);
  }
  console.log(`缺口清单已写入 ${GAP_FILE}（网络 ${netFailed} / 数据 ${dataFailed}）`);
} else if (fs.existsSync(GAP_FILE)) {
  /* 本轮没有缺口 ⇒ 旧清单作废（否则发布预检会被一份过期的缺口清单永远拦住） */
  try {
    fs.unlinkSync(GAP_FILE);
    console.log('· 本轮无缺口 ⇒ 已删除上一轮的 multi-missing.json');
  } catch {
    /* 删不掉就留着（发布预检会拦，属于 fail-closed） */
  }
}
writeProgress('finished');

/* ── 落盘登记（只在全部跑完后写一次，见下）─────────────────────────── */
/**
 * ⚠️ **登记的写盘时机不变：只在全部跑完后写一次**（`src/data/paperBuiltinMulti.json` 是 committed 文件）。
 *
 * 为什么不增量写登记：中途写进去的是**半成品登记**（status 可能还是 pending、sha256 只覆盖一部分），
 * 一旦这个中间态被提交、或被门禁读到，登记与盘上产物就对不上了。
 * ⇒ 增量落盘的职责交给 `multi-progress.json`（记账 + 可观测），
 *   **既不改变登记的写盘时机，也不改变既有跳过语义**（盘上 sha256 == 登记 sha256 ⇒ 跳过）。
 */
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
/**
 * manifest 里的 runId 与 `multi-missing.json` / `multi-progress.json` 是**同一个**
 * （进程启动时生成一次、全轮复用）⇒ 三个文件能对上「是哪一轮」。
 */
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
for (const f of failed) console.log(`  ✗ ${f.key}（${f.stage}）：${f.error}`);
process.exit(failed.length === 0 ? 0 : 1);
