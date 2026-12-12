#!/usr/bin/env node
/**
 * fetch-paper-sources.mjs —— 按「双源配对登记」把两侧文件抓下来并校验。
 *
 * ## 它做什么
 *
 * 读 `src/data/paperSourcePairs.json`，对每条配对的两个来源各抓一次，
 * 落到 `.tools/paper-cache/pairs/<key>/<host>-<role>.pdf`，并核对
 * **sha256 与登记值是否一致**（不一致 ⇒ 该来源已变，必须重新核验，不能直接入库）。
 *
 * ## 为什么要有它
 *
 * 双源核验的机器判定要靠**两份都拿到**才能做：只抓一侧就无从比对。
 * 这个脚本把「两侧都在本地 + 哈希对得上」变成可复跑的事实，
 * 后面的抽取流水线（`.tools/paper-structure.mjs`）就能直接吃这两份文件。
 *
 * ## 增量与断点续跑
 *
 * · 抓完一份就写一次清单（`fetched.json`），中断后重跑会跳过已抓且哈希相符的；
 * · 锁文件带 pid，单实例运行（两个进程写同一份清单 ⇒ 数据自相矛盾，整轮作废）。
 *
 * 用法：
 *   node .tools/fetch-paper-sources.mjs                 # 全量
 *   node .tools/fetch-paper-sources.mjs --only=9709_s26_11_qp
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, '.tools', 'paper-cache', 'pairs');
const STATE = path.join(CACHE, 'fetched.json');
const LOCK = path.join(CACHE, '.fetch.lock');

/* 单实例锁：锁文件记 pid，进程还活着就拒绝启动 */
if (fs.existsSync(LOCK)) {
  const pid = Number(String(fs.readFileSync(LOCK, 'utf8')).trim());
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch { alive = false; }
  if (alive) {
    console.error(`✗ 另一个抓取进程还在跑（pid=${pid}）⇒ 拒绝启动（两个进程写同一份清单会互相污染）`);
    process.exit(3);
  }
  console.log(`ℹ 发现残留锁（pid=${pid} 已不在）⇒ 接管`);
}
fs.mkdirSync(CACHE, { recursive: true });
fs.writeFileSync(LOCK, String(process.pid), 'utf8');
process.on('exit', () => { try { fs.unlinkSync(LOCK); } catch { /* ignore */ } });

const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice('--only='.length);
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'), 'utf8').replace(/^\uFEFF/, ''));

let state = { runId: new Date().toISOString(), files: {} };
if (fs.existsSync(STATE)) {
  try { state = JSON.parse(fs.readFileSync(STATE, 'utf8').replace(/^\uFEFF/, '')); } catch { /* 坏清单就重来 */ }
}
state.files = state.files || {};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function fetchTo(url, dest) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000);
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/pdf,*/*' },
      redirect: 'follow', signal: ctrl.signal
    });
    const buf = Buffer.from(await r.arrayBuffer());
    if (r.status !== 200 && r.status !== 206) {
      return { status: r.status, ok: false, note: 'http-status', ctype: r.headers.get('content-type') || '' };
    }
    if (!/%PDF/.test(buf.subarray(0, 8).toString('latin1'))) {
      return { status: r.status, ok: false, note: 'not-pdf', ctype: r.headers.get('content-type') || '' };
    }
    fs.writeFileSync(dest, buf);
    return { status: r.status, ok: true, bytes: buf.length, sha256: sha256(buf), ctype: r.headers.get('content-type') || '' };
  } catch (e) {
    return { status: 0, ok: false, note: `error:${String(e && e.message).slice(0, 60)}` };
  } finally { clearTimeout(t); }
}

const targets = [];
for (const p of registry.pairs || []) {
  if (only && p.key !== only) continue;
  for (const s of p.sources) {
    targets.push({ key: p.key, subject: p.subject, role: p.role, source: s });
  }
}
console.log(`待抓 ${targets.length} 个文件（配对 ${registry.pairs?.length || 0} 条${only ? `，仅 ${only}` : ''}）`);

let okCount = 0;
let mismatch = 0;
let failed = 0;
for (const t of targets) {
  const dest = path.join(CACHE, t.key, `${t.source.host}-${t.role}.pdf`);
  const prev = state.files[dest];
  if (prev && prev.sha256 === t.source.sha256 && fs.existsSync(dest)) {
    okCount += 1;
    continue;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetchTo(t.source.url, dest);
  const rec = {
    key: t.key, subject: t.subject, role: t.role, host: t.source.host, url: t.source.url,
    status: r.status, bytes: r.bytes || 0, sha256: r.sha256 || '', note: r.note || '',
    expectedSha256: t.source.sha256, expectedBytes: t.source.bytes
  };
  if (r.ok) {
    if (rec.sha256 === t.source.sha256) {
      okCount += 1;
      rec.match = true;
    } else {
      mismatch += 1;
      rec.match = false;
      console.log(`  ✗ ${t.key}/${t.source.host}: 哈希与登记不符（登记 ${t.source.sha256.slice(0, 12)}… 实得 ${rec.sha256.slice(0, 12)}…）`);
    }
  } else {
    failed += 1;
    console.log(`  ✗ ${t.key}/${t.source.host}: 抓取失败 status=${r.status} ${r.note || ''}`);
  }
  state.files[dest] = rec;
  fs.writeFileSync(STATE, JSON.stringify(state, null, 1), 'utf8');   // 每份写一次
}

console.log(`\nPASS ${okCount} / FAIL ${mismatch + failed}（哈希不符 ${mismatch}，抓取失败 ${failed}）`);
console.log(`清单：${STATE}`);
process.exit(mismatch + failed === 0 ? 0 : 1);
