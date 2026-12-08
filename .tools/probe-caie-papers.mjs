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
 * ## 口径
 *
 * 只有 **status ∈ {200, 206} 且 content-type 含 pdf 且文件头是 %PDF** 才算存在。
 * 超时（status 0）与 404 都算「不存在」—— 但**两者分别计数**，不混成一种结果。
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

/* 单元号候选：CAIE 的组件号不统一（数学 11~73、经济 11~53、ICT 2/3…），全试一遍 */
const UNITS = ['1', '2', '3', '4', '5', '11', '12', '13', '14', '15', '21', '22', '23', '24', '25',
  '31', '32', '33', '34', '35', '41', '42', '43', '44', '45', '51', '52', '53', '61', '62', '63'];

const TIMEOUT_MS = 9000;
const CONC = concArg ? Number(concArg.slice('--concurrency='.length)) : 16;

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

async function run(tasks) {
  const out = [];
  let i = 0;
  let done = 0;
  async function worker() {
    while (i < tasks.length) {
      const t = tasks[i++];
      const r = await probe1k(t.url);
      out.push({ ...t, ...r });
      done++;
      if (done % 500 === 0) console.error(`  进度 ${done}/${tasks.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  return out;
}

const tasks = [];
for (const [code, subject] of Object.entries(CODES)) {
  for (const [season, yy] of SEASONS) {
    for (const unit of UNITS) {
      for (const role of ['qp', 'ms']) {
        tasks.push({
          code, subject, season, yy, unit, role,
          url: `${BASE}${code}_${season}${yy}_${role}_${unit}.pdf`
        });
      }
    }
  }
}

console.log(`待探测 ${tasks.length} 个 URL（并发 ${CONC}，超时 ${TIMEOUT_MS}ms）…`);
const t0 = Date.now();
const res = await run(tasks);
const alive = res.filter((r) => (r.status === 200 || r.status === 206) && /pdf/.test(r.type) && r.magic.startsWith('%PDF'));
const stat = {};
for (const r of res) stat[r.status] = (stat[r.status] || 0) + 1;
console.log(`探测完成：${((Date.now() - t0) / 1000).toFixed(0)}s，命中 ${alive.length} / ${res.length}`);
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

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ probedAt: new Date().toISOString(), alive }, null, 1), 'utf8');
console.log(`已写 ${OUT}`);
