#!/usr/bin/env node
/**
 * fetch-paper-assets.mjs —— 把真题 PDF 副本抓成本站静态资源（供站内阅读 / 下载）。
 *
 * ## 为什么需要它（实测，2026-12-08）
 *
 * 「站内提供下载」在 H5 端对**源站直连**是走不通的：
 *   · `pastpapers.papacambridge.com`：浏览器式请求（带 `Sec-Fetch-Dest: empty|iframe`）一律 **403**，
 *     而且**没有 `Access-Control-Allow-Origin`** ⇒ 既不能内嵌读，也不能 fetch 成字节下载；
 *   · `dynamicpapers.com`：浏览器式请求 200，但同样**没有 ACAO** ⇒ 跨域读不到字节。
 * ⇒ 结论：**想让用户在应用里下载到文件，文件必须由我们自己托管**（同源 ⇒ 无 CORS、无 403）。
 *
 * ## 它做什么
 *
 *   1. 读 `src/data/paperSourcePairs.json` 的**双源配对登记**（哪份文件在哪个 host、sha256 是多少）；
 *   2. 只从**自托管白名单**里的 host 取副本（`selfHostPolicy`，默认不许可 ⇒ fail-closed）；
 *   3. 逐份核对 **sha256** 与登记一致才落盘（对不上 ⇒ 不写、整轮作废）；
 *   4. 落盘到 `<out>/papers/<key>/<role>.pdf`，并写 `manifest.json`（可审计：来源、字节数、哈希、抓取时间）。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   · **单实例锁**（锁文件记 pid；进程还活着就拒绝再跑）
 *   · **断点续跑**（盘上已有的文件先核哈希，一致就跳过）
 *   · **落盘带 runId**（manifest 里写 runId，不同批次不互相覆盖）
 *
 * ## 用法
 *
 *   node .tools/fetch-paper-assets.mjs --out dist                 # 抓全部
 *   node .tools/fetch-paper-assets.mjs --out dist --only 9702_s26_11_qp
 *   node .tools/fetch-paper-assets.mjs --out dist --dry-run        # 只报计划，不落盘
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
const ONLY = argv.reduce((acc, v, i) => (v === '--only' ? [...acc, argv[i + 1]] : acc), []);
const DRY_RUN = !!arg('dry-run');
const FORCE = !!arg('force');
/**
 * `--allow-missing`：**只给构建路径用**。源站不可达（fetch failed / 传输中断）时
 * 记一笔缺口继续构建，不让一次网络抖动把整条 build 打断；默认仍然失败。
 * 只降级「网络层」缺口：HTTP 非 2xx、sha256 不符、不是 PDF 一律照样红
 * （那是数据/登记本身有问题，放过就会把错文件当对的发出去）。
 */
const ALLOW_MISSING = !!arg('allow-missing');
/** 单请求上限：源站半死不活时不能让一次 fetch 把构建挂住（实测有请求卡在响应体上不下来） */
const FETCH_TIMEOUT_MS = Number(arg('timeout', 15000)) || 15000;
/**
 * 熔断：`--allow-missing` 下连续这么多次网络失败就认定「源站整体不可达」，
 * 停止继续扫，剩下的按缺口记账 —— 否则 60 份 × 3 次 × 超时会把 build 拖到几十分钟。
 */
const BREAK_AFTER = 5;
/** 构建路径少重试：源站整体抖时不让 96 份 × 3 次把 build 拖过二十分钟；人工抓取仍重试 3 次 */
const MAX_ATTEMPTS = ALLOW_MISSING ? 2 : 3;

const REGISTRY = path.join(ROOT, 'src', 'data', 'paperSourcePairs.json');
const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8').replace(/^\uFEFF/, ''));

/** 自托管白名单：默认不许可（没显式 allowed:true 的一律不许） */
const policy = registry.selfHostPolicy || {};
function selfHostAllowed(host) {
  return policy[host] && policy[host].allowed === true;
}

/* ── 单实例锁 ─────────────────────────────────────────────────────── */

const ASSET_ROOT = path.join(OUT_DIR, 'papers');
const LOCK = path.join(ASSET_ROOT, '.fetch.lock');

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

/* ── 计划 ─────────────────────────────────────────────────────────── */

const runId = new Date().toISOString().replace(/[:.]/g, '-');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const plan = [];
for (const pair of registry.pairs || []) {
  if (ONLY.length && !ONLY.some((k) => pair.key === k || pair.key.startsWith(k))) continue;
  const sources = (pair.sources || []).filter((s) => selfHostAllowed(s.host));
  if (!sources.length) {
    console.log(`· 跳过 ${pair.key}：没有自托管许可的来源（策略默认不许可）`);
    continue;
  }
  for (const s of sources) {
    plan.push({ key: pair.key, role: pair.role, host: s.host, url: s.url, sha256: s.sha256, bytes: s.bytes });
  }
}

console.log(`计划抓取 ${plan.length} 份（out=${OUT_DIR}）`);
for (const p of plan) console.log(`  · ${p.key} ← ${p.host}（${p.bytes} B，期望 sha256 ${String(p.sha256).slice(0, 12)}…）`);
if (DRY_RUN) {
  releaseLock();
  console.log('--dry-run：不落盘。');
  process.exit(0);
}

/* ── 抓取 + 校验 + 落盘 ─────────────────────────────────────────── */

function sha256File(p) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(p));
  return h.digest('hex');
}

const manifest = {
  version: 1,
  runId,
  generatedAt: new Date().toISOString(),
  note: '自托管副本清单：每份都核过 sha256（与 src/data/paperSourcePairs.json 登记一致）。',
  assets: {}
};

let ok = 0;
let skipped = 0;
const failed = [];

let netStreak = 0;
let abortedAt = -1;
for (let pi = 0; pi < plan.length; pi += 1) {
  const p = plan[pi];
  const dir = path.join(ASSET_ROOT, p.key);
  const dest = path.join(dir, `${p.role}.pdf`);
  fs.mkdirSync(dir, { recursive: true });

  /* 断点续跑：盘上已有且哈希一致 ⇒ 跳过 */
  if (!FORCE && fs.existsSync(dest)) {
    const got = sha256File(dest);
    if (got === p.sha256) {
      skipped += 1;
      manifest.assets[p.key] = {
        ...manifest.assets[p.key],
        [p.role]: { file: `${p.key}/${p.role}.pdf`, bytes: p.bytes, sha256: p.sha256, sourceHost: p.host, sourceUrl: p.url }
      };
      console.log(`= ${p.key}/${p.role} 已存在且哈希一致 ⇒ 跳过`);
      continue;
    }
    console.log(`· ${p.key}/${p.role} 盘上文件哈希不符 ⇒ 重抓`);
  }

  let res;
  let lastError = '';
  /* 重试 3 次：源站会限流（实测连抓两轮各有几份「fetch failed」）⇒
   * 网络层失败属「不确定」，重试后再判；只有拿到文件才算成功。 */
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      res = await fetch(p.url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (res.ok) break;
      lastError = `HTTP ${res.status}`;
      res = null;
    } catch (e) {
      lastError = String(e.message || e);
      res = null;
    }
    if (attempt < MAX_ATTEMPTS) {
      console.log(`· ${p.key}/${p.role} 第 ${attempt} 次失败（${lastError}）⇒ 重试`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  if (!res) {
    failed.push(`${p.key}/${p.role}: 网络失败 ${lastError}`);
    netStreak += 1;
    if (ALLOW_MISSING && netStreak >= BREAK_AFTER) {
      abortedAt = pi;
      console.warn(`· 连续 ${netStreak} 份网络失败 ⇒ 判定源站整体不可达，停止继续扫（构建路径 --allow-missing）`);
      break;
    }
    continue;
  }
  netStreak = 0;
  if (!res.ok) {
    failed.push(`${p.key}/${p.role}: HTTP ${res.status}`);
    continue;
  }
  let buf;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    // 实测：源站在响应体传输途中 abort（ECONNRESET ⇒ undici 抛 terminated）。
    // 以前这一下会变成未捕获异常把整个构建打断，现在按「网络失败」记账（可被 --allow-missing 降级）。
    failed.push(`${p.key}/${p.role}: 网络失败（传输中断）${String(e.message || e)}`);
    continue;
  }
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== p.sha256) {
    failed.push(`${p.key}/${p.role}: sha256 不符（拿到 ${got.slice(0, 12)}…，登记 ${String(p.sha256).slice(0, 12)}…）`);
    continue;
  }
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    failed.push(`${p.key}/${p.role}: 不是 PDF（头 ${buf.subarray(0, 8).toString('latin1')}）`);
    continue;
  }
  fs.writeFileSync(dest, buf);
  ok += 1;
  manifest.assets[p.key] = {
    ...manifest.assets[p.key],
    [p.role]: { file: `${p.key}/${p.role}.pdf`, bytes: buf.length, sha256: got, sourceHost: p.host, sourceUrl: p.url }
  };
  console.log(`✓ ${p.key}/${p.role} ${buf.length} B（sha256 一致）`);
}

if (abortedAt >= 0) {
  for (const p of plan.slice(abortedAt + 1)) failed.push(`${p.key}/${p.role}: 网络失败（源站不可达，提前中止未尝试）`);
}

/* manifest 每写一次都带 runId ⇒ 中断也不丢已抓部分 */
const manifestPath = path.join(ASSET_ROOT, 'manifest.json');
const prev = fs.existsSync(manifestPath)
  ? JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''))
  : { assets: {} };
const merged = {
  ...prev,
  version: 1,
  runId,
  generatedAt: new Date().toISOString(),
  assets: { ...(prev.assets || {}), ...manifest.assets }
};
fs.writeFileSync(manifestPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');

releaseLock();
console.log(`\nPASS ${ok} / FAIL ${failed.length}（跳过 ${skipped}，plan ${plan.length}）`);
for (const f of failed) console.log(`  ✗ ${f}`);

/* 缺口清单：不管降不降级都落一份，发布前能一眼看到缺了哪几份（别只看 exit code） */
const netFailed = failed.filter((f) => f.includes('网络失败')).length;
const dataFailed = failed.length - netFailed;
if (failed.length) {
  fs.writeFileSync(
    path.join(ASSET_ROOT, 'missing.json'),
    JSON.stringify(
      { version: 1, runId, generatedAt: new Date().toISOString(), ok, skipped, plan: plan.length, network: netFailed, data: dataFailed, failed },
      null,
      2
    ) + '\n',
    'utf8'
  );
}

if (failed.length && ALLOW_MISSING && dataFailed === 0) {
  console.warn(
    `\n⚠ 缺件降级（--allow-missing）：${netFailed} 份因网络未取到，构建继续 —— 产物**不完整**，` +
      `清单见 ${path.join(ASSET_ROOT, 'missing.json')}；发布前必须重跑本步取齐。`
  );
  process.exit(0);
}
process.exit(failed.length === 0 ? 0 : 1);
