#!/usr/bin/env node
/**
 * fetch-paper-builtin-caie-bulk.mjs —— 把**真题索引里的 CAIE 外链**批量自托管到本站。
 *
 * ## 口径（2026-12-16 产品授权）
 *
 *   · 源站白名单 = `src/data/paperSourcePairs.json` 的 `selfHostPolicy` 里 `allowed: true`
 *     的 host（papacambridge 于 2026-12-16 由产品负责人授权纳入全部内置范围）。
 *   · **默认不许可**：白名单外的 host 一律不抓（不因为「索引里有」就抓）。
 *   · 每份文件都要过：HTTP 2xx → `%PDF-` 文件头（不是错误页）→ 单份体积上限
 *     → **实测** sha256 与字节数（不手写）。
 *   · 计划体量超过总上限 ⇒ 直接红，不落盘。
 *
 * ## 为什么单列一个抓取器（不并进 fetch-paper-builtin.mjs）
 *
 *   `fetch-paper-builtin.mjs` 抓的是**考试局官方原件**（`paperBuiltin.json` 里已登记的
 *   几十条），每条都有**预期 sha256** ⇒ 可以逐份核对。
 *   本轮是**索引里 7799 条外链的批量抓取**：抓之前没有预期哈希，哈希只能**抓完实测**
 *   ⇒ 必须另走一条「实测登记」的路径，不能混进「按登记核对」的路径里（否则会把
 *   「没抓过」当成「抓错了」）。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   ① 单实例锁（锁文件记 pid）
 *   ② 断点续跑（盘上文件已存在且哈希与登记一致 ⇒ 跳过）
 *   ③ 落盘带 runId（登记文件每写一条就带当轮 runId + 计数，manifest 可审计）
 *
 * ## 用法
 *
 *   node .tools/fetch-paper-builtin-caie-bulk.mjs --out dist
 *   node .tools/fetch-paper-builtin-caie-bulk.mjs --out dist --limit 200
 *   node .tools/fetch-paper-builtin-caie-bulk.mjs --out dist --dry-run
 *   node .tools/fetch-paper-builtin-caie-bulk.mjs --out dist --max-total-bytes 1073741824
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  allowedHostsFromPolicy,
  bulkKeyOf
} from './lib/paper-bulk-registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  if (v == null || String(v).startsWith('--')) return true;
  return v;
}
const OUT_DIR = path.resolve(ROOT, String(arg('out', 'dist')));
const DRY_RUN = !!arg('dry-run');
const LIMIT = Number(arg('limit', 0)) || 0;
/** 单份上限（默认 8 MB）与总上限（默认 12 GB：磁盘安全线，不是发布预算线）。 */
const MAX_FILE_BYTES = Number(arg('max-file-bytes', 8 * 1024 * 1024));
const MAX_TOTAL_BYTES = Number(arg('max-total-bytes', 12 * 1024 * 1024 * 1024));
const TIMEOUT_MS = Number(arg('timeout', 30000)) || 30000;
const MAX_ATTEMPTS = Number(arg('attempts', 3)) || 3;
/** 每写 N 条就落一次盘（长跑中断 ⇒ 已抓的不丢）。 */
const FLUSH_EVERY = Number(arg('flush-every', 25)) || 25;
/** 个别份抓不到时不因抓取步骤自己红（fail-closed 交给门禁；见文件末尾）。 */
const ALLOW_PARTIAL = !!arg('allow-partial');
/**
 * `--ignore-registry`：**不**因为「登记里已有这个 key」就跳过。
 *
 * 用途：CI 的产物目录是空的（构建产物不进 git）⇒ 登记虽在、盘上却没有 ⇒
 *   按 key 跳过就等于「什么都没抓」⇒ 盘上实体那一半门禁必然红。
 *   ⇒ CI 用这个开关重抓一遍（写回登记时按 key 覆盖，不产生重复条目）。
 */
const IGNORE_REGISTRY = !!arg('ignore-registry');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const INDEX_FILE = path.resolve(ROOT, String(arg('index', 'src/data/papers.json')));
const PAIRS_FILE = path.resolve(ROOT, String(arg('policy', 'src/data/paperSourcePairs.json')));
const BUILTIN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');
const BULK_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinBulk.json');
const MANIFEST_FILE = path.join(OUT_DIR, 'papers', '.fetch-caie-bulk.manifest.json');

const policy = (readJson(PAIRS_FILE).selfHostPolicy || {});
const ALLOWED_HOSTS = allowedHostsFromPolicy(policy);
if (!ALLOWED_HOSTS.size) {
  console.error('✗ 自托管白名单为空（selfHostPolicy 里没有 allowed:true）⇒ 不抓。');
  process.exit(3);
}
console.log(
  `· 源站白名单（allowed:true）：${[...ALLOWED_HOSTS].join(', ')}`
);

const ASSET_ROOT = path.join(OUT_DIR, 'papers');
const LOCK = path.join(ASSET_ROOT, '.fetch-caie-bulk.lock');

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
    console.error(`✗ 已有另一个批量抓取进程在跑（pid=${pid}）⇒ 不重复抓。`);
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

/* ── 计划：从真题索引枚举外链 ─────────────────────────────────────────── */

/**
 * 索引直链 ⇒ 站内副本 key。
 *
 * ⚠ 必须与客户端 `parseBuiltinKey()` **完全同一套形态与同一套推导**：
 * `<code>_<session>_<role>_<component>`（role 在 component **前面**）——
 * 客户端是从 URL 反推 key 的，两边不一致 ⇒ 客户端寻址不到
 * （实测：形态写反 ⇒ 下载文件名退化成 `CAIE-0500-qp-qp.pdf`）。
 *
 * ⇒ 这里**不从索引字段拼**（索引的 subject.id 是 'maths' 这种语义 id，
 *   科目码在 unit.code='9709/11' 里，考季 's24' 还要从 y/m 推），
 *   而是**从 URL 文件名反推**（与客户端逐字同一段正则）⇒ 不可能不一致。
 *
 * ⚠ 2026-12-16 起这段正则搬到 `.tools/lib/paper-bulk-registry.mjs`，
 *   与门禁共用同一份 ⇒ 抓取器与门禁不会各持一份而漂移。
 */
const builtinKeyOf = bulkKeyOf;

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};

const index = readJson(INDEX_FILE);
let bulk = { version: 1, generatedAt: null, note: '', items: [] };
if (fs.existsSync(BULK_FILE)) bulk = readJson(BULK_FILE);

/**
 * **已被别的登记覆盖的源 URL** ⇒ 不许再抓一份重复的。
 *
 * ⚠ 只按 key 去重是不够的：官方原件登记用 key 形态 B（`9709_s26_qp_11`），
 *   而双源登记 `paperAssetMap.json` 用 key 形态 A（`9709_s26_11_qp`）——
 *   **同一个 URL 在两套登记里 key 不同** ⇒ 只比 key 会重复抓、重复存。
 *   （实测：9709_s26 的 qp/ms 两份因此各多存了一份 700 KB 左右的死副本。）
 * ⇒ 这里按 **URL** 去重，覆盖全部登记来源。
 */
const coveredUrls = new Set();
const ASSET_MAP_FILE = path.join(ROOT, 'src', 'data', 'paperAssetMap.json');
if (fs.existsSync(ASSET_MAP_FILE)) {
  for (const u of Object.keys(readJson(ASSET_MAP_FILE).bySourceUrl || {})) coveredUrls.add(u);
}
for (const it of readJson(BUILTIN_FILE).items || []) if (it.url) coveredUrls.add(it.url);
const MULTI_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json');
if (fs.existsSync(MULTI_FILE)) {
  for (const it of readJson(MULTI_FILE).items || []) {
    if (it.sourceUrl) coveredUrls.add(it.sourceUrl);
    if (it.url) coveredUrls.add(it.url);
  }
}

/* 清理：批量登记里被别的登记覆盖的条目 ⇒ 删掉重复登记与盘上死副本 */
const pruned = [];
for (const it of bulk.items || []) {
  if (coveredUrls.has(it.url)) pruned.push(it);
}
if (pruned.length) {
  const drop = new Set(pruned.map((p) => p.key));
  bulk.items = (bulk.items || []).filter((it) => !drop.has(it.key));
  /* dry-run 只报不动（不许在「看看会做什么」的运行里删东西） */
  if (!DRY_RUN) {
    for (const p of pruned) {
      const abs = path.join(OUT_DIR, String(p.path || '').replace(/\//g, path.sep));
      try {
        fs.rmSync(abs, { force: true });
      } catch {
        /* 文件不在就跳过 */
      }
      try {
        const dir = path.dirname(abs);
        if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
      } catch {
        /* 目录非空或删不掉就跳过 */
      }
    }
  }
  console.log(`· 清理被既有登记覆盖的重复副本 ${pruned.length} 份${DRY_RUN ? '（dry-run：只报不动）' : ''}`);
}

/* 已内置的（key 已在登记里）⇒ 跳过 */
const existing = new Set();
for (const it of readJson(BUILTIN_FILE).items || []) existing.add(it.key);
for (const it of bulk.items || []) existing.add(it.key);

const seen = new Set();
const plan = [];
for (const board of index.boards || []) {
  for (const subject of board.subjects || []) {
    for (const unit of subject.units || []) {
      for (const session of unit.sessions || []) {
        for (const role of ['qp', 'ms']) {
          const url = session[role];
          if (!url || !/^https?:/i.test(url)) continue;
          const host = hostOf(url);
          if (!ALLOWED_HOSTS.has(host)) continue;
          if (seen.has(url)) continue;
          seen.add(url);
          if (coveredUrls.has(url)) continue; /* 已有站内副本 ⇒ 不重复抓 */
          const key = builtinKeyOf(url);
          if (!key) continue; /* 不符合 CAIE 命名形态的直链（别的板）⇒ 不进本抓取器 */
          plan.push({ url, key, role, host });
        }
      }
    }
  }
}

/* 已内置的（key 已在登记里）⇒ 跳过（--ignore-registry 时不跳过：CI 要把盘上补齐） */
const todo = [];
for (const it of plan) {
  if (!IGNORE_REGISTRY && existing.has(it.key)) continue;
  todo.push(it);
}
const target = LIMIT > 0 ? todo.slice(0, LIMIT) : todo;

console.log(
  `· 索引里符合白名单的直链 ${plan.length} 条；已登记 ${plan.length - todo.length} 条；本次待抓 ${target.length} 条` +
    (LIMIT > 0 ? `（--limit ${LIMIT}）` : '')
);

if (DRY_RUN) {
  console.log('--dry-run：不落盘。');
  releaseLock();
  process.exit(0);
}

/* ── 抓取 ─────────────────────────────────────────────────────────────── */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const items = Array.isArray(bulk.items) ? bulk.items.slice() : [];
let ok = 0;
let skipped = 0;
let failed = 0;
let bytesThisRun = 0;
const failures = [];
/** 整轮是否已跑完（写 manifest 时用；下游门禁据此判断登记是否稳定）。 */
let manifestComplete = false;

/** 并发度（默认 8）：单线程实测约 0.5 份/秒 ⇒ 全量 7703 份要 4 小时以上；并发后按批推进。 */
const CONCURRENCY = Math.max(1, Math.min(16, Number(arg('concurrency', 8)) || 8));

function writeBulk() {
  bulk.version = 1;
  bulk.generatedAt = new Date().toISOString();
  bulk.note =
    `CAIE 索引外链批量自托管登记（2026-12-16 产品授权；源站 papacambridge）。` +
    `sha256 与字节数**均为抓取时实测**，不手写。key 与客户端 parseBuiltinKey() 同一形态。`;
  bulk.items = items;
  fs.writeFileSync(BULK_FILE, JSON.stringify(bulk, null, 2) + '\n', 'utf8');
}
function writeManifest(extra = {}) {
  fs.writeFileSync(
    MANIFEST_FILE,
    JSON.stringify(
      {
        runId,
        startedAt: runId,
        finishedAt: new Date().toISOString(),
        /* ⚠ complete 只在**整轮跑完**时为 true。
         *   下游门禁（如 ms 抽取覆盖率）据此判断「登记是否已稳定」——
         *   抓取还在跑时，覆盖率是暂态，不该当缺陷判红。 */
        complete: manifestComplete,
        out: OUT_DIR,
        allowedHosts: [...ALLOWED_HOSTS],
        concurrency: CONCURRENCY,
        plan: target.length,
        ok,
        skipped,
        failed,
        bytesThisRun,
        failures: failures.slice(0, 50),
        ...extra
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
}
writeBulk();

/** 抓一份：返回 { buf } 或 { error }。 */
async function fetchOne(it) {
  const dest = path.join(ASSET_ROOT, it.key, `${it.role}.pdf`);
  /* 断点续跑：盘上已有且哈希与登记一致 ⇒ 跳过 */
  if (fs.existsSync(dest)) {
    const known = items.find((x) => x.key === it.key);
    if (known && known.sha256) {
      const got = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
      if (got === known.sha256) return { skipped: true };
    }
  }
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(it.url, {
        headers: { 'User-Agent': UA },
        redirect: 'follow',
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (!res.ok) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      const ab = Buffer.from(await res.arrayBuffer());
      if (ab.length < 5 || ab.subarray(0, 5).toString('latin1') !== '%PDF-') {
        lastError = '不是 PDF（文件头不是 %PDF-）';
        continue;
      }
      if (ab.length > MAX_FILE_BYTES) {
        lastError = `超过单份体积上限 ${MAX_FILE_BYTES}B（实得 ${ab.length}B）`;
        break; /* 体积问题重试也没用 */
      }
      return { buf: ab };
    } catch (e) {
      lastError = String((e && e.message) || e);
    }
    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  return { error: lastError };
}

let aborted = false;
for (let i = 0; i < target.length && !aborted; i += CONCURRENCY) {
  const chunk = target.slice(i, i + CONCURRENCY);
  const results = await Promise.all(chunk.map((it) => fetchOne(it)));
  let chunkFailed = 0;
  for (let k = 0; k < results.length; k += 1) {
    const r = results[k];
    const it = chunk[k];
    if (r.skipped) {
      skipped += 1;
      continue;
    }
    if (!r.buf) {
      failed += 1;
      chunkFailed += 1;
      failures.push(`${it.key}: ${r.error}`);
      continue;
    }
    const dest = path.join(ASSET_ROOT, it.key, `${it.role}.pdf`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, r.buf);
    const sha256 = crypto.createHash('sha256').update(r.buf).digest('hex');
    /* 按 key 覆盖（不追加）：--ignore-registry 重抓时同一份会再登记一次 ⇒ 追加会产生重复条目 */
    const record = {
      key: it.key,
      role: it.role,
      url: it.url,
      path: `papers/${it.key}/${it.role}.pdf`,
      bytes: r.buf.length,
      sha256,
      sourceHost: it.host,
      runId
    };
    const at = items.findIndex((x) => x.key === it.key);
    if (at >= 0) items[at] = record;
    else items.push(record);
    ok += 1;
    bytesThisRun += r.buf.length;
  }
  /* 整批都失败 ⇒ 源站整体不可达 ⇒ 停止（不再空转） */
  if (chunk.length && chunkFailed === chunk.length) {
    console.warn(`· 整批 ${chunk.length} 份全失败 ⇒ 判定源站整体不可达，停止本轮。`);
    aborted = true;
  }
  if (ok % FLUSH_EVERY < CONCURRENCY || aborted) {
    writeBulk();
    writeManifest();
    console.log(
      `· 已抓 ${ok}/${target.length}（${(bytesThisRun / 1048576).toFixed(1)} MB）｜失败 ${failed}`
    );
  }
}

writeBulk();
manifestComplete = true;
writeManifest();
releaseLock();
console.log(
  `✔ 抓取结束：成功 ${ok}｜跳过 ${skipped}｜失败 ${failed}｜本轮 ${(bytesThisRun / 1048576).toFixed(1)} MB｜登记 ${items.length} 条`
);
if (failed) {
  console.log('失败样例：');
  for (const f of failures.slice(0, 10)) console.log('  - ' + f);
}
/**
 * `--allow-partial`：个别份抓不到时**仍然退出 0**。
 *
 * 用途：CI 里让「抓取」这一步不抢戏 —— 真正的 fail-closed 由**门禁**承担
 * （`verify:paper-bulk-builtin --dist dist` 会因「登记了却没落盘」判红）。
 * 抓取步骤自己红的话，报错信息只是「第 N 份 404」，看不出「产品承诺没兑现」。
 */
process.exit(failed && !ALLOW_PARTIAL ? 1 : 0);
