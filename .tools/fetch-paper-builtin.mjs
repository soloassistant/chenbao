#!/usr/bin/env node
/**
 * fetch-paper-builtin.mjs —— 把**考试局官方**真题原件自托管到本站（`dist/papers/<key>/<role>.pdf`）。
 *
 * ## 为什么官方原件也要自托管
 *
 * 用户要求「取消外链、题目内置、站内能直接做」⇒ 应用里不能再把人送到第三方站点。
 * 而真题索引里的 CAIE 直链指向 `pastpapers.papacambridge.com` —— 该站的副本内**明文禁止再托管**
 * （实测有 Trace ID）⇒ **不能**拿它当自托管来源。
 * 官方站 `www.cambridgeinternational.org` 自己发布的原件则没有这个问题（授权链也最短）。
 *
 * ## 口径（fail-closed）
 *
 *   · **白名单**：只允许 `paperBuiltin.json` 里登记的官方 host；
 *   · **逐份核 sha256**：与登记一致才落盘（对不上 ⇒ 不写、整轮作废）；
 *   · **文件头校验**：必须是 `%PDF-`（不是错误页）；
 *   · **体积上限**：单份 ≤ 单份上限、合计 ≤ 总上限（超了直接红，不落盘）。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   单实例锁（锁文件记 pid）· 断点续跑（盘上哈希一致就跳过）· 落盘带 runId（manifest 可审计）
 *
 * ## 用法
 *
 *   node .tools/fetch-paper-builtin.mjs --out dist
 *   node .tools/fetch-paper-builtin.mjs --out dist --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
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
/** 首次登记：把**实测**的 sha256 与字节数写回登记（官方原件的哈希此前只测过状态码与文件头） */
const RECORD = !!arg('record');
/**
 * `--allow-missing`：**只给构建路径用**（与 fetch-paper-assets 同一口径）。
 * 只降级网络层缺口（fetch failed / 传输中断），HTTP 非 2xx、不是 PDF、哈希或字节数不符照样红。
 */
const ALLOW_MISSING = !!arg('allow-missing');
const FETCH_TIMEOUT_MS = Number(arg('timeout', 15000)) || 15000;
const BREAK_AFTER = 5;
/** 构建路径少重试：源站整体抖时不让 96 份 × 3 次把 build 拖过二十分钟；人工抓取仍重试 3 次 */
const MAX_ATTEMPTS = ALLOW_MISSING ? 2 : 3;

const REG_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');
const registry = JSON.parse(fs.readFileSync(REG_FILE, 'utf8').replace(/^\uFEFF/, ''));
const POLICY = {
  host: registry.sourceHost || 'www.cambridgeinternational.org',
  maxFileBytes: Number(arg('max-file-bytes', 8 * 1024 * 1024)),
  maxTotalBytes: Number(arg('max-total-bytes', 200 * 1024 * 1024))
};

const ASSET_ROOT = path.join(OUT_DIR, 'papers');
const LOCK = path.join(ASSET_ROOT, '.fetch-builtin.lock');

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

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

const plan = [];
for (const it of registry.items || []) {
  if (hostOf(it.url) !== POLICY.host) {
    console.log(`· 跳过 ${it.key}：host ${hostOf(it.url)} 不在白名单（只允许 ${POLICY.host}）`);
    continue;
  }
  if (Number(it.bytes) > POLICY.maxFileBytes) {
    console.log(`· 跳过 ${it.key}：超过单份体积上限 ${POLICY.maxFileBytes}B`);
    continue;
  }
  plan.push(it);
}
const totalBytes = plan.reduce((n, it) => n + Number(it.bytes || 0), 0);
if (totalBytes > POLICY.maxTotalBytes) {
  console.error(`✗ 计划总体积 ${(totalBytes / 1048576).toFixed(1)} MB 超过上限 ${(POLICY.maxTotalBytes / 1048576).toFixed(0)} MB ⇒ 不抓。`);
  releaseLock();
  process.exit(5);
}
console.log(`计划抓取 ${plan.length} 份（out=${OUT_DIR}，合计 ${(totalBytes / 1048576).toFixed(1)} MB）`);
if (DRY_RUN) {
  releaseLock();
  console.log('--dry-run：不落盘。');
  process.exit(0);
}

const runId = new Date().toISOString().replace(/[:.]/g, '-');
let ok = 0;
let skipped = 0;
const failed = [];
const assets = {};

let netStreak = 0;
let abortedAt = -1;
for (let pi = 0; pi < plan.length; pi += 1) {
  const it = plan[pi];
  const dest = path.join(OUT_DIR, it.path.replace(/\//g, path.sep));
  if (!FORCE && fs.existsSync(dest)) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    if (got === it.sha256) {
      skipped += 1;
      assets[it.key] = { file: it.path, bytes: it.bytes, sha256: it.sha256, sourceHost: it.sourceHost, sourceUrl: it.url, role: it.role };
      console.log(`= ${it.key} 已存在且哈希一致 ⇒ 跳过`);
      continue;
    }
    console.log(`· ${it.key} 盘上文件哈希不符 ⇒ 重抓`);
  }
  let res = null;
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      res = await fetch(it.url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (res.ok) break;
      lastError = `HTTP ${res.status}`;
      res = null;
    } catch (e) {
      lastError = String(e.message || e);
      res = null;
    }
    if (attempt < MAX_ATTEMPTS) {
      console.log(`· ${it.key} 第 ${attempt} 次失败（${lastError}）⇒ 重试`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  if (!res) {
    failed.push(`${it.key}: 网络失败 ${lastError}`);
    netStreak += 1;
    if (ALLOW_MISSING && netStreak >= BREAK_AFTER) {
      abortedAt = pi;
      console.warn(`· 连续 ${netStreak} 份网络失败 ⇒ 判定源站整体不可达，停止继续扫（构建路径 --allow-missing）`);
      break;
    }
    continue;
  }
  netStreak = 0;
  let buf;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    failed.push(`${it.key}: 网络失败（传输中断）${String(e.message || e)}`);
    continue;
  }
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    failed.push(`${it.key}: 不是 PDF（头 ${buf.subarray(0, 8).toString('latin1')}）`);
    continue;
  }
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (!RECORD && it.sha256 && got !== it.sha256) {
    failed.push(`${it.key}: sha256 与登记不符（实测 ${got.slice(0, 12)}… 登记 ${String(it.sha256).slice(0, 12)}…）`);
    continue;
  }
  if (RECORD && it.bytes && Number(it.bytes) !== buf.length) {
    failed.push(`${it.key}: 字节数与实测不符（计划 ${it.bytes} 实测 ${buf.length}）⇒ 源站文件可能变了`);
    continue;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  ok += 1;
  if (RECORD) {
    it.sha256 = got;
    it.bytes = buf.length;
  }
  assets[it.key] = { file: it.path, bytes: buf.length, sha256: got, sourceHost: it.sourceHost, sourceUrl: it.url, role: it.role };
  console.log(`✓ ${it.key} ${buf.length} B（sha256 ${got.slice(0, 12)}…）`);
}

if (RECORD) {
  registry.generatedAt = new Date().toISOString();
  registry.note =
    '站内真题副本登记：**考试局官方原件**（www.cambridgeinternational.org）自托管副本。' +
    'key 与真题索引（src/data/papers.json）里的 CAIE 卷一一对应（`<code>_<season><yy>_<role>_<component>`）；' +
    '客户端按索引里的直链解析出 key ⇒ 找到本站副本 ⇒ 不再外跳。' +
    'sha256 与字节数由 .tools/fetch-paper-builtin.mjs --record **实测写入**，**不手写**。';
  fs.writeFileSync(REG_FILE, JSON.stringify(registry, null, 2) + '\n', 'utf8');
  console.log(`已写入登记 ${REG_FILE}（${registry.items.length} 条）`);
}

const manifestPath = path.join(ASSET_ROOT, 'manifest.json');
const prev = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))
  : { assets: {} };
fs.writeFileSync(
  manifestPath,
  JSON.stringify({ ...prev, version: 1, runId, generatedAt: new Date().toISOString(), assets: { ...(prev.assets || {}), ...assets } }, null, 2) + '\n',
  'utf8'
);

if (abortedAt >= 0) {
  for (const it of plan.slice(abortedAt + 1)) failed.push(`${it.key}: 网络失败（源站不可达，提前中止未尝试）`);
}

releaseLock();
console.log(`\nPASS ${ok} / FAIL ${failed.length}（跳过 ${skipped}，plan ${plan.length}）`);
for (const f of failed) console.log(`  ✗ ${f}`);

const netFailed = failed.filter((f) => f.includes('网络失败')).length;
const dataFailed = failed.length - netFailed;
if (failed.length) {
  fs.writeFileSync(
    path.join(OUT_DIR, 'papers', 'builtin-missing.json'),
    JSON.stringify({ version: 1, runId, generatedAt: new Date().toISOString(), ok, skipped, plan: plan.length, network: netFailed, data: dataFailed, failed }, null, 2) + '\n',
    'utf8'
  );
}
if (failed.length && ALLOW_MISSING && dataFailed === 0) {
  console.warn(
    `\n⚠ 缺件降级（--allow-missing）：${netFailed} 份内置卷因网络未取到，构建继续 —— 产物**不完整**，` +
      `清单见 ${path.join(OUT_DIR, 'papers', 'builtin-missing.json')}；发布前必须重跑本步取齐。`
  );
  process.exit(0);
}
process.exit(failed.length === 0 ? 0 : 1);
