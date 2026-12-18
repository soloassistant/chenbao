#!/usr/bin/env node
/**
 * sync-paper-bulk-to-dist.mjs —— 把「批量自托管副本」从**暂存目录**合入**产物目录**。
 *
 * ## 为什么需要这个
 *
 * 批量抓取（`fetch-paper-builtin-caie-bulk.mjs`）默认写到暂存目录
 * （`D:\Agent\papers-bulk-staging`），**不**直接写产物目录 —— 理由是产物目录会被
 * 并行构建清空，抓 5 GB 的过程不该被一次构建打断。
 *
 * 但「已下载」≠「站内能下载」：
 *   · 台账记的是**站内副本**（`paperExternalGap.json` 的 `hosted[]`）；
 *   · 站点按**相对路径** `papers/<key>/<role>.pdf` 取文件；
 *   · 文件只在暂存目录 ⇒ 站点 404 ⇒ 台账在说谎。
 *
 * ⇒ 这个脚本负责把暂存目录里的副本**增量**合入产物目录，并**逐份核 sha256**。
 *
 * ## 三件套（长跑写盘 / 大批量拷贝的硬要求）
 *
 *   ① 单实例锁（锁文件记 pid）
 *   ② 断点续跑（目标已存在且哈希一致 ⇒ 跳过）
 *   ③ 落盘带 runId（manifest 可审计）
 *
 * ## 安全约束
 *
 *   · **只增不改**：目标已存在但哈希不符 ⇒ 报出来，**不覆盖**（可能是另一份正版）。
 *   · **零重叠预检**：先算相对路径交集，有交集且内容不同 ⇒ 直接退出（不写盘）。
 *
 * ## 用法
 *
 *   node .tools/sync-paper-bulk-to-dist.mjs --src D:\\Agent\\papers-bulk-staging --dst D:\\Agent\\dist
 *   node .tools/sync-paper-bulk-to-dist.mjs --src ... --dst ... --verify-only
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
  if (v == null || String(v).startsWith('--')) return true;
  return v;
}
const SRC = path.resolve(String(arg('src', 'D:\\Agent\\papers-bulk-staging')));
const DST = path.resolve(String(arg('dst', 'D:\\Agent\\dist')));
const VERIFY_ONLY = !!arg('verify-only');
const FLUSH_EVERY = Number(arg('flush-every', 200)) || 200;

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha256Of = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');

/* ── 锁（单实例） ─────────────────────────────────────────────────── */
const LOCK = path.join(SRC, '.sync-bulk-to-dist.lock');
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}
if (fs.existsSync(LOCK)) {
  const pid = Number(String(fs.readFileSync(LOCK, 'utf8')).match(/pid=(\d+)/)?.[1] || 0);
  if (pid && pidAlive(pid)) {
    console.error(`✗ 已有另一个合入进程在跑（pid=${pid}）⇒ 不重复跑。`);
    process.exit(4);
  }
  console.log(`· 发现旧锁（pid=${pid}，进程已不在）⇒ 继续。`);
}
fs.writeFileSync(LOCK, `pid=${process.pid}\nstartedAt=${new Date().toISOString()}\n`, 'utf8');
const releaseLock = () => {
  try {
    fs.unlinkSync(LOCK);
  } catch {
    /* 清不掉不算失败 */
  }
};

/* ── 待合入清单：台账 hosted 里「源站直链 → 站内副本」的 PDF ───────── */
const ledger = readJson(path.join(ROOT, 'src', 'data', 'paperExternalGap.json'));
const hosted = (ledger.hosted || []).filter((h) => h.path && h.kind === 'pdf');

const plan = [];
for (const h of hosted) {
  const rel = String(h.path).replace(/\\/g, '/');
  const srcAbs = path.join(SRC, ...rel.split('/'));
  if (!fs.existsSync(srcAbs)) continue;
  plan.push({ rel, abs: srcAbs, sha256: h.sha256 || '', bytes: Number(h.bytes || 0) });
}
console.log(`· 台账 hosted(PDF) ${hosted.length} 条；暂存目录里能找到 ${plan.length} 份`);

/* ── 零重叠预检：目标已存在但内容不同 ⇒ 直接退出 ─────────────────── */
let conflict = 0;
for (const it of plan) {
  const dstAbs = path.join(DST, ...it.rel.split('/'));
  if (!fs.existsSync(dstAbs)) continue;
  if (!it.sha256) continue;
  const got = sha256Of(dstAbs);
  if (got !== it.sha256) {
    conflict += 1;
    if (conflict <= 5) console.error(`  冲突：${it.rel}（目标内容与登记不一致）`);
  }
}
if (conflict > 0) {
  console.error(`✗ 有 ${conflict} 份目标文件与登记哈希不符 ⇒ 拒绝写入（可能是另一份正版，不覆盖）。`);
  releaseLock();
  process.exit(5);
}
console.log('· 零重叠预检通过（目标要么不存在，要么内容一致）');

if (VERIFY_ONLY) {
  let ok = 0;
  const missing = [];
  const bad = [];
  for (const it of plan) {
    const dstAbs = path.join(DST, ...it.rel.split('/'));
    if (!fs.existsSync(dstAbs)) {
      missing.push(it.rel);
      continue;
    }
    if (it.sha256 && sha256Of(dstAbs) !== it.sha256) {
      bad.push(it.rel);
      continue;
    }
    ok += 1;
  }
  console.log(`\n校验：目标目录已有 ${ok} 份｜缺 ${missing.length} 份｜哈希不符 ${bad.length} 份`);
  releaseLock();
  process.exit(missing.length || bad.length ? 1 : 0);
}

/* ── 增量拷贝（断点续跑） ────────────────────────────────────────── */
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const manifestFile = path.join(SRC, '.sync-bulk-to-dist.manifest.json');
let copied = 0;
let skipped = 0;
let failed = 0;
const failures = [];

for (let i = 0; i < plan.length; i += 1) {
  const it = plan[i];
  const dstAbs = path.join(DST, ...it.rel.split('/'));
  if (fs.existsSync(dstAbs)) {
    if (!it.sha256 || sha256Of(dstAbs) === it.sha256) {
      skipped += 1;
      continue;
    }
  }
  try {
    fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
    /* 先写临时文件再改名 ⇒ 中断不会留下半个文件 */
    const tmp = dstAbs + '.sync-tmp';
    fs.copyFileSync(it.abs, tmp);
    const got = sha256Of(tmp);
    if (it.sha256 && got !== it.sha256) {
      fs.unlinkSync(tmp);
      failed += 1;
      failures.push(`${it.rel}: 拷贝后哈希不符`);
      continue;
    }
    fs.renameSync(tmp, dstAbs);
    copied += 1;
  } catch (e) {
    failed += 1;
    failures.push(`${it.rel}: ${e && e.message ? e.message : e}`);
  }
  if ((i + 1) % FLUSH_EVERY === 0) {
    fs.writeFileSync(
      manifestFile,
      JSON.stringify(
        { runId, startedAt: runId, updatedAt: new Date().toISOString(), src: SRC, dst: DST, plan: plan.length, copied, skipped, failed },
        null,
        2
      ) + '\n',
      'utf8'
    );
    console.log(`· 已处理 ${i + 1}/${plan.length}｜拷贝 ${copied}｜跳过 ${skipped}｜失败 ${failed}`);
  }
}

fs.writeFileSync(
  manifestFile,
  JSON.stringify(
    {
      runId,
      startedAt: runId,
      finishedAt: new Date().toISOString(),
      src: SRC,
      dst: DST,
      plan: plan.length,
      copied,
      skipped,
      failed,
      failures: failures.slice(0, 50)
    },
    null,
    2
  ) + '\n',
  'utf8'
);
releaseLock();
console.log(`\n✔ 合入结束：拷贝 ${copied}｜跳过（已存在且一致）${skipped}｜失败 ${failed}`);
if (failures.length) {
  console.log('失败样例：');
  for (const f of failures.slice(0, 10)) console.log('  -', f);
}
process.exit(failed ? 1 : 0);
