#!/usr/bin/env node
/**
 * fetch-library-assets.mjs —— 把「图书库」的第一批资料（考试局**官方**原件）抓成本站静态资源。
 *
 * ## 它是什么
 *
 * 「图书库」= 教材性质的资料（考试大纲 / 大纲更新 / 等级描述 / 考官报告 / 教学说明 / 通知），
 * **不含**试卷与评分标准（那些属于真题，已由 `src/data/papers.json` 的 5142 份卷索引覆盖）。
 *
 * ## 为什么只收官方原件
 *
 * 授权链最短：直链来自 `www.cambridgeinternational.org/Images/{id}-{名称}.pdf`，
 * 即**考试局自己发布的原件**；而 papacambridge / dynamicpapers 是第三方转存
 * （前者副本内明文禁止再托管）⇒ 图书库这一批**不做**第三方转存副本。
 *
 * ## 口径（fail-closed）
 *
 *   · **白名单**：只允许 `plan.policy.host` 这一个 host（默认不许可其它）；
 *   · **角色闭集**：只抓 `plan.policy.includedRoles` 里的角色；
 *   · **体积上限**：单份 ≤ `maxFileBytes`、合计 ≤ `maxTotalBytes`（超了直接红，不落盘）；
 *   · **逐份核 sha256**：与 `src/data/resourceLibrary.json` 登记一致才落盘（`--record` 模式是**首次登记**，
 *     它把实测 sha256 写进登记文件；之后一律按登记核 ⇒ 源站换文件会红，不会悄悄换内容）。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   · 单实例锁（锁文件记 pid）· 断点续跑（盘上已有且哈希一致就跳过）· 落盘带 runId
 *
 * ## 用法
 *
 *   node .tools/fetch-library-assets.mjs --out dist             # 按登记抓取并核 sha256
 *   node .tools/fetch-library-assets.mjs --out dist --record    # 首次登记（写 src/data/resourceLibrary.json）
 *   node .tools/fetch-library-assets.mjs --out dist --dry-run   # 只报计划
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
const RECORD = !!arg('record');
const DRY_RUN = !!arg('dry-run');
const FORCE = !!arg('force');
/** 构建路径专用（与 fetch-paper-assets 同口径）：只降级网络层缺口，数据问题照样红 */
const ALLOW_MISSING = !!arg('allow-missing');
const FETCH_TIMEOUT_MS = Number(arg('timeout', 15000)) || 15000;
const BREAK_AFTER = 5;
/** 构建路径少重试：源站整体抖时不让 96 份 × 3 次把 build 拖过二十分钟；人工抓取仍重试 3 次 */
const MAX_ATTEMPTS = ALLOW_MISSING ? 2 : 3;

const PLAN_FILE = path.join(ROOT, 'src', 'data', 'resourceLibraryPlan.json');
const REG_FILE = path.join(ROOT, 'src', 'data', 'resourceLibrary.json');
const plan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8').replace(/^\uFEFF/, ''));
const policy = plan.policy || {};
const registry = fs.existsSync(REG_FILE)
  ? JSON.parse(fs.readFileSync(REG_FILE, 'utf8').replace(/^\uFEFF/, ''))
  : { items: [] };

/* ── 单实例锁 ─────────────────────────────────────────────────────── */

const ASSET_ROOT = path.join(OUT_DIR, 'library');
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

/* ── 计划（白名单 / 角色闭集 / 体积上限三重闸） ───────────────────── */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

const included = new Set(policy.includedRoles || []);
const planRows = [];
for (const row of plan.rows || []) {
  if (!included.has(row.role)) {
    console.log(`· 跳过 ${row.code} ${row.role}：角色不在闭集里`);
    continue;
  }
  if (hostOf(row.url) !== policy.host) {
    console.log(`· 跳过 ${row.code} ${row.role}：host ${hostOf(row.url)} 不在白名单（只允许 ${policy.host}）`);
    continue;
  }
  if (Number(row.bytes) > Number(policy.maxFileBytes)) {
    console.log(`· 跳过 ${row.code} ${row.role} ${row.title}：超过单份体积上限`);
    continue;
  }
  planRows.push(row);
}

const totalBytes = planRows.reduce((n, r) => n + Number(r.bytes || 0), 0);
if (totalBytes > Number(policy.maxTotalBytes)) {
  console.error(`✗ 计划总体积 ${(totalBytes / 1048576).toFixed(1)} MB 超过上限 ${(policy.maxTotalBytes / 1048576).toFixed(0)} MB ⇒ 不抓。`);
  releaseLock();
  process.exit(5);
}

console.log(`计划抓取 ${planRows.length} 份（out=${OUT_DIR}，合计 ${(totalBytes / 1048576).toFixed(1)} MB，登记模式=${RECORD}）`);
if (DRY_RUN) {
  for (const r of planRows) console.log(`  · ${r.code} ${r.role} ${r.title}（${r.bytes} B）`);
  releaseLock();
  console.log('--dry-run：不落盘。');
  process.exit(0);
}

/* ── 抓取 + 校验 + 落盘 ─────────────────────────────────────────── */

function sha256Buf(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const runId = new Date().toISOString().replace(/[:.]/g, '-');
const regByUrl = new Map((registry.items || []).map((it) => [it.url, it]));
const items = [];
let ok = 0;
let skipped = 0;
const failed = [];

let netStreak = 0;
let abortedAt = -1;
for (let pi = 0; pi < planRows.length; pi += 1) {
  const row = planRows[pi];
  const base = decodeURIComponent(row.url.split('?')[0].split('/').pop() || 'file.pdf');
  const dest = path.join(ASSET_ROOT, row.role, base);
  const rel = path.join('library', row.role, base).replace(/\\/g, '/');
  const known = regByUrl.get(row.url);

  /* 断点续跑：盘上已有且哈希与登记一致 ⇒ 跳过 */
  if (!FORCE && !RECORD && fs.existsSync(dest) && known) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    if (got === known.sha256) {
      skipped += 1;
      items.push({ ...known, path: rel });
      console.log(`= ${row.code} ${row.role} ${base} 已存在且哈希一致 ⇒ 跳过`);
      continue;
    }
    console.log(`· ${row.code} ${row.role} ${base} 盘上文件哈希不符 ⇒ 重抓`);
  }

  let res = null;
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      res = await fetch(row.url, { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (res.ok) break;
      lastError = `HTTP ${res.status}`;
      res = null;
    } catch (e) {
      lastError = String(e.message || e);
      res = null;
    }
    if (attempt < MAX_ATTEMPTS) {
      console.log(`· ${row.code} ${row.role} ${base} 第 ${attempt} 次失败（${lastError}）⇒ 重试`);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  if (!res) {
    failed.push(`${row.code}/${row.role}/${base}: 网络失败 ${lastError}`);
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
    failed.push(`${row.code}/${row.role}/${base}: 网络失败（传输中断）${String(e.message || e)}`);
    continue;
  }
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
    failed.push(`${row.code}/${row.role}/${base}: 不是 PDF（头 ${buf.subarray(0, 8).toString('latin1')}）`);
    continue;
  }
  const got = sha256Buf(buf);
  if (!RECORD && known && known.sha256 !== got) {
    failed.push(`${row.code}/${row.role}/${base}: sha256 与登记不符（实测 ${got.slice(0, 12)}… 登记 ${String(known.sha256).slice(0, 12)}…）`);
    continue;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buf);
  ok += 1;
  items.push({
    id: `${row.code}-${row.role}-${base.replace(/\.pdf$/i, '').replace(/\s+/g, '-')}`,
    code: row.code,
    board: row.board,
    subjectId: row.subjectId,
    subjectName: row.subjectName,
    level: row.level,
    role: row.role,
    title: row.title,
    url: row.url,
    bytes: buf.length,
    sha256: got,
    path: rel,
    sourceHost: hostOf(row.url)
  });
  console.log(`✓ ${row.code} ${row.role} ${base} ${buf.length} B（sha256 ${got.slice(0, 12)}…）`);
}

/* ── 登记（--record 才写；写前先跑完自检） ───────────────────────── */

if (RECORD) {
  const next = {
    version: 1,
    generatedAt: new Date().toISOString(),
    note:
      '图书库登记：考试局官方原件（大纲 / 大纲更新 / 等级描述 / 考官报告 / 教学说明 / 通知）。' +
      'sha256 与字节数由 .tools/fetch-library-assets.mjs --record 实测写入，**不手写**；' +
      '客户端读它把阅读 / 下载切到同源副本。',
    policy: {
      host: policy.host,
      includedRoles: policy.includedRoles,
      maxFileBytes: policy.maxFileBytes,
      maxTotalBytes: policy.maxTotalBytes
    },
    items: items.sort((a, b) => (a.code + a.role + a.title).localeCompare(b.code + b.role + b.title))
  };
  const raw = fs.existsSync(REG_FILE) ? fs.readFileSync(REG_FILE, 'utf8').replace(/^\uFEFF/, '') : '';
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  fs.writeFileSync(REG_FILE, JSON.stringify(next, null, 2) + eol, 'utf8');
  console.log(`已写入登记 ${REG_FILE}（${next.items.length} 条）`);
}

/* ── manifest（可审计：来源、字节数、哈希、抓取批次） ────────────── */

const manifestPath = path.join(ASSET_ROOT, 'manifest.json');
const prev = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) : { items: {} };
const merged = {
  ...prev,
  version: 1,
  runId,
  generatedAt: new Date().toISOString(),
  items: { ...(prev.items || {}), ...Object.fromEntries(items.map((it) => [it.url, it])) }
};
fs.writeFileSync(manifestPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');

releaseLock();
console.log(`\nPASS ${ok} / FAIL ${failed.length}（跳过 ${skipped}，plan ${planRows.length}）`);
for (const f of failed) console.log(`  ✗ ${f}`);

if (abortedAt >= 0) {
  for (const row of planRows.slice(abortedAt + 1)) {
    const base = decodeURIComponent(row.url.split('?')[0].split('/').pop() || 'file.pdf');
    failed.push(`${row.code}/${row.role}/${base}: 网络失败（源站不可达，提前中止未尝试）`);
  }
}
const netFailed = failed.filter((f) => f.includes('网络失败')).length;
const dataFailed = failed.length - netFailed;
if (failed.length) {
  fs.writeFileSync(
    path.join(ASSET_ROOT, 'missing.json'),
    JSON.stringify({ version: 1, runId, generatedAt: new Date().toISOString(), ok, skipped, plan: planRows.length, network: netFailed, data: dataFailed, failed }, null, 2) + '\n',
    'utf8'
  );
}
if (failed.length && ALLOW_MISSING && dataFailed === 0) {
  console.warn(`\n⚠ 缺件降级（--allow-missing）：${netFailed} 份馆藏资源因网络未取到，构建继续 —— 产物**不完整**，发布前必须重跑本步。`);
  process.exit(0);
}
process.exit(failed.length === 0 ? 0 : 1);
