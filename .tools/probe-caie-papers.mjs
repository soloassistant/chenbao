#!/usr/bin/env node
/**
 * probe-caie-papers.mjs —— 探测 CAIE 直链在源站**真实存在**哪些文件。
 *
 * ## 为什么必须探测而不是按规律猜 URL
 *
 * 规律只是假设 —— 科目码、单元号、考季代号（s/m/w）都是源站定的，
 * 猜出来的 URL 写进索引就是「页面上点得进去、点进去是 404」。
 * 所以这里的口径是：**只有真的取到 `%PDF` 文件头的文件才算存在**。
 *
 * ## 为什么用 Range GET 而不是 HEAD（2026-12-08 实测）
 *
 * 对不存在的文件，源站对 HEAD 请求**不立刻回 404，而是挂住**（20s 超时）。
 * 13680 个 URL 里大部分不存在 ⇒ HEAD 版本跑了 27 分钟还没跑完。
 * 换成 `GET` + `Range: bytes=0-1023`：
 *   · 存在的文件 → **206** Partial Content（注意不是 200），前 1KB 就能验 `%PDF` 头；
 *   · 不存在的 → 404，立刻回。
 *
 * ## 「不存在」与「没测出来」必须分开（2026-12-08 实测踩坑）
 *
 * v2 版本把 `status 0`（连接失败）与 `status 504`（源站过载）**一律当「不存在」**，
 * 结果 15314 个 URL 里有 **5009 个（占三分之一）**其实是源站没响应，
 * ⇒ 8693 英语语言整科被误判成「不存在」（假阴性）。
 *
 * v3 口径：
 *   · 存在 ⇔ status ∈ {200, 206} 且 content-type 含 pdf 且文件头是 %PDF；
 *   · 404 ⇔ 确定不存在（源站明确回 404）；
 *   · status ∈ {0, 429, 500, 502, 503, 504, 520, 522, 525} ⇔ **不确定**
 *     ⇒ 最多重试 3 次（退避 1.5s / 3s / 6s），仍失败则记为 `unresolved`，
 *     **`unresolved` 的 URL 不进索引**，并在报告里如实登记「未能核实」。
 *
 * 另外两处修正：
 *   · **单元候选补上补零形式**（`01`–`09`）。CAIE 英语语言的卷号是 `01`/`02`，
 *     只试 `11`–`63` 会整科漏测。
 *   · **并发默认 16 → 8**：源站在高并发下大量 504。
 *   · **增量落盘**：每 200 条写一次结果文件（只在最后写 ⇒ 中断全丢）。
 *
 * ## 用法
 *
 *   node .tools/probe-caie-papers.mjs --out=<probe.json> [--codes=9708,9696,...] [--concurrency=16]
 *
 * 输出的 JSON 正是 `.tools/build-papers-index.mjs --probe=` 的输入。
 */
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const outArg = argv.find((a) => a.startsWith('--out='));
const codesArg = argv.find((a) => a.startsWith('--codes='));
const concArg = argv.find((a) => a.startsWith('--concurrency='));
const tasksArg = argv.find((a) => a.startsWith('--tasks='));

const BASE = 'https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/';
const OUT = outArg ? path.resolve(ROOT, outArg.slice('--out='.length)) : path.join(ROOT, '.tools', 'paper-cache', 'caie-probe.json');

/** 目标科目：题库闭集允许、且源站目录里存在的 */
const DEFAULT_CODES = {
  '9708': 'economics',
  '9696': 'geography',
  '9990': 'psychology',
  '9608': 'computer-science',
  '8693': 'english-language',
  '0455': 'igcse-economics',
  '0500': 'igcse-english-first-language',
  '0460': 'igcse-geography',
  '0470': 'igcse-history',
  '0478': 'igcse-computer-science',
  '0450': 'igcse-business-studies',
  /* 对照组：已在索引里的两个科目码，用来验证探针本身没坏 */
  '9709': 'maths-existing',
  '0580': 'igcse-maths-existing'
};

/* ── 单实例锁 ──
 *
 * 2026-12-08 实测踩过：两个探测进程同时写同一个 JSON，
 * 落盘文件里出现了「done=2200 却含第 5 个科目的记录」这种自相矛盾的数据，整轮作废。
 * ⇒ 启动时写锁文件（含 pid），发现已有活着的进程就直接退出。 */
const LOCK = OUT + '.lock';
function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
if (fs.existsSync(LOCK)) {
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(LOCK, 'utf8')); } catch { /* 锁坏了 ⇒ 当作没有 */ }
  if (prev && prev.pid && processAlive(prev.pid)) {
    console.error(`✗ 已有探测在跑（pid ${prev.pid}，runId ${prev.runId}）—— 不重复启动`);
    process.exit(3);
  }
  console.log(`（发现上次残留的锁 pid ${prev && prev.pid}，进程已不在 ⇒ 接管）`);
}
const RUN_ID = new Date().toISOString();
fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, runId: RUN_ID, startedAt: RUN_ID }), 'utf8');
process.on('exit', () => { try { fs.unlinkSync(LOCK); } catch { /* 已删 */ } });

const CODES = codesArg
  ? Object.fromEntries(
      codesArg
        .slice('--codes='.length)
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
        .map((c) => [c, DEFAULT_CODES[c] || 'custom'])
    )
  : DEFAULT_CODES;

const SEASONS = [];
for (const yy of [26, 25, 24, 23, 22, 21, 20, 19]) SEASONS.push(['s', yy]);
for (const yy of [26, 25, 24, 23, 22, 21]) SEASONS.push(['m', yy]);
for (const yy of [25, 24, 23, 22, 21]) SEASONS.push(['w', yy]);

/* 单元号候选：CAIE 的组件号不统一（数学 11~73、经济 11~53、英语 01/02…），全试一遍。
 * ⚠️ 必须含**补零形式** 01–09：CAIE 英语语言（8693）的卷号是 01/02，
 *    只试两位形式会把整科漏成 0 命中（v2 实测）。 */
const UNITS = [
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10',
  '11', '12', '13', '14', '15', '16', '17', '18', '19',
  '21', '22', '23', '24', '25', '26', '27', '28', '29',
  '31', '32', '33', '34', '35', '36', '37', '38', '39',
  '41', '42', '43', '44', '45', '46', '47', '48', '49',
  '51', '52', '53', '54', '55', '56', '57', '58', '59',
  '61', '62', '63', '64', '65', '66', '67', '68', '69',
  '71', '72', '73'
];

const TIMEOUT_MS = 12000;
/* 并发默认 8：源站在高并发下大量 504（v2 用 16 时有 2568 个 504）。 */
const CONC = concArg ? Number(concArg.slice('--concurrency='.length)) : 8;
/* 不确定状态（源站过载/连接失败）⇒ 重试 */
const UNCERTAIN = new Set([0, 429, 500, 502, 503, 504, 520, 522, 525]);
const RETRY_DELAYS = [1500, 3000, 6000];

function probe1k(url) {
  return new Promise((resolve) => {
    const req = https.request(
      url,
      { method: 'GET', timeout: TIMEOUT_MS, headers: { Range: 'bytes=0-1023', 'user-agent': 'Mozilla/5.0 (papers-probe)' } },
      (res) => {
        let n = 0;
        const chunks = [];
        res.on('data', (c) => {
          n += c.length;
          if (chunks.length < 4) chunks.push(c);
        });
        res.on('end', () => {
          const head = Buffer.concat(chunks).slice(0, 4).toString('latin1');
          const cr = res.headers['content-range'] || '';
          const total = cr.includes('/') ? Number(cr.split('/')[1]) : Number(res.headers['content-length'] || 0);
          resolve({
            status: res.statusCode,
            type: (res.headers['content-type'] || '').toLowerCase(),
            len: Number.isFinite(total) ? total : 0,
            magic: head
          });
        });
      }
    );
    req.on('error', () => resolve({ status: 0, type: '', len: 0, magic: '' }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, type: '', len: 0, magic: '' }); });
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 探一次，必要时重试；返回最终结果与重试次数。 */
async function probeWithRetry(url) {
  let last = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
    last = await probe1k(url);
    if (!UNCERTAIN.has(last.status)) return { ...last, retries: attempt };
    if (attempt < RETRY_DELAYS.length) await sleep(RETRY_DELAYS[attempt]);
  }
  return { ...last, retries: RETRY_DELAYS.length };
}

async function run(list, onProgress) {
  const alive = [];
  const unresolved = [];
  let i = 0;
  let done = 0;
  async function worker() {
    while (i < list.length) {
      const t = list[i++];
      const r = await probeWithRetry(t.url);
      const rec = { ...t, status: r.status, type: r.type, len: r.len, magic: r.magic, retries: r.retries };
      const isAlive = (r.status === 200 || r.status === 206) && /pdf/.test(r.type) && r.magic.startsWith('%PDF');
      if (isAlive) alive.push(rec);
      else if (UNCERTAIN.has(r.status)) unresolved.push(rec);
      done++;
      if (done % 200 === 0) {
        if (onProgress) onProgress({ done, alive, unresolved });
        console.error(`  进度 ${done}/${list.length}`);
      }
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  return { alive, unresolved, done };
}

/* ── 断点续跑：读已有结果，跳过跑过的 URL ──
 * 2026-12-08 实测踩过：长跑任务被中断 ⇒ 只在最后写盘 ⇒ 前功尽弃。
 * 续跑时把 alive/unresolved 的 URL 集合当作「已跑过」。 */
let alive = [];
let unresolved = [];
const doneUrls = new Set();
if (fs.existsSync(OUT)) {
  try {
    const prev = JSON.parse(fs.readFileSync(OUT, 'utf8').replace(/^\uFEFF/, ''));
    for (const a of prev.alive || []) { alive.push(a); doneUrls.add(a.url); }
    for (const u of prev.unresolved || []) { unresolved.push(u); doneUrls.add(u.url); }
    console.log(`续跑：已有 alive ${alive.length} / unresolved ${unresolved.length}（runId ${prev.runId || '?'}）`);
  } catch (e) {
    console.log(`（旧结果读不了，${e.message} ⇒ 从头跑）`);
  }
}

/* ── 任务组装 ──
 * 默认：全网格（自包含，换台机器就能跑）。
 * `--tasks=<file>`：用外部候选清单（单元集来自**上一次实测数据**的并集，
 *   而不是全网格 33098 个 URL）—— 跑得更快，且单元集是测出来的不是猜的。 */
const tasks = [];
const seenUrls = new Set();
function addTask(code, subject, season, yy, unit, role) {
  const url = `${BASE}${code}_${season}${yy}_${role}_${unit}.pdf`;
  if (seenUrls.has(url)) return;
  seenUrls.add(url);
  tasks.push({ code, subject, season, yy, unit, role, url });
}
if (tasksArg) {
  const spec = JSON.parse(fs.readFileSync(path.resolve(ROOT, tasksArg.slice('--tasks='.length)), 'utf8').replace(/^\uFEFF/, ''));
  for (const code of spec.codes) {
    const subject = DEFAULT_CODES[code] || code;
    for (const [season, yy] of spec.seasons) {
      for (const unit of (spec.unitsByCode && spec.unitsByCode[code]) || UNITS) {
        for (const role of ['qp', 'ms']) addTask(code, subject, season, yy, unit, role);
      }
    }
    /* 发现轮：全单元 × 一个考季（兜住「某单元在旧一轮全被 504 淹没」） */
    if (spec.discovery && spec.discovery[code]) {
      for (const unit of spec.discovery[code]) {
        for (const role of ['qp', 'ms']) addTask(code, subject, 's', 26, unit, role);
      }
    }
  }
} else {
  for (const [code, subject] of Object.entries(CODES)) {
    for (const [season, yy] of SEASONS) {
      for (const unit of UNITS) {
        for (const role of ['qp', 'ms']) addTask(code, subject, season, yy, unit, role);
      }
    }
  }
}

const todo = tasks.filter((t) => !doneUrls.has(t.url));
console.log(`待探测 ${todo.length} 个 URL（总计 ${tasks.length}，已跑 ${tasks.length - todo.length}；并发 ${CONC}，超时 ${TIMEOUT_MS}ms，不确定状态最多重试 ${RETRY_DELAYS.length} 次）…`);
const t0 = Date.now();
/* 增量落盘：每 200 条写一次（只在最后写 ⇒ 中断全丢，本轮踩过）。 */
const flush = (done, a, u) => {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(
    OUT,
    JSON.stringify({ runId: RUN_ID, updatedAt: new Date().toISOString(), total: tasks.length, done, alive: a, unresolved: u }, null, 1),
    'utf8'
  );
};
const r4 = await run(todo, ({ done, alive: a, unresolved: u }) => {
  flush(done, a, u);
});
alive = r4.alive;
unresolved = r4.unresolved;
flush(tasks.length, alive, unresolved);
console.log(`探测完成：${((Date.now() - t0) / 1000).toFixed(0)}s，命中 ${alive.length} / ${tasks.length}`);
console.log(`不确定（重试后仍失败，不进索引）：${unresolved.length}`);
const stat = {};
for (const r of [...alive, ...unresolved]) stat[r.status] = (stat[r.status] || 0) + 1;
console.log('状态分布：' + Object.entries(stat).map(([k, v]) => `${k}=${v}`).join(' '));
const byCode = new Map();
for (const r of alive) {
  if (!byCode.has(r.code)) byCode.set(r.code, { subject: r.subject, units: new Set(), seasons: new Set(), n: 0 });
  const e = byCode.get(r.code);
  e.units.add(`${r.unit}/${r.role}`);
  e.seasons.add(`${r.season}${r.yy}`);
  e.n++;
}
for (const [code, e] of byCode) {
  console.log(`  ${code} ${e.subject}: ${e.n} 个文件 | 单元 ${[...e.units].sort().join(',')} | 考季 ${[...e.seasons].sort().join(',')}`);
}

const unresolvedCodes = new Map();
for (const r of unresolved) {
  if (!unresolvedCodes.has(r.code)) unresolvedCodes.set(r.code, 0);
  unresolvedCodes.set(r.code, unresolvedCodes.get(r.code) + 1);
}
if (unresolvedCodes.size) {
  console.log('  ⚠ 仍有不确定的科目（重试后仍未定论）：' +
    [...unresolvedCodes.entries()].map(([c, n]) => `${c}=${n}`).join(' '));
}
console.log(`已写 ${OUT}`);
