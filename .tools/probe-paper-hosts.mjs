/**
 * probe-paper-hosts.mjs —— 抓取源站可达性**探测**（证据采集，不落业务产物）。
 *
 * ## 为什么要有这个脚本
 *
 * 「外链没做到内置」这类缺口登记，**必须挂在实测证据上**，不能只写一句「做不到」。
 * 否则台账就退化成「人说了就算」，机器无法复核。
 *
 * 本脚本对索引里出现的每个 host 抽样探测，把
 * `状态码 / 耗时 / 字节 / 错误` 落成 `src/data/paperFetchProbes.json`，
 * 台账生成器（`make-paper-gap-registry.mjs`）据此给缺口写 detail。
 *
 * ## 用法
 *
 *   node .tools/probe-paper-hosts.mjs                    # 每 host 抽 3 条
 *   node .tools/probe-paper-hosts.mjs --sample 5
 *   node .tools/probe-paper-hosts.mjs --timeout 20000
 *   node .tools/probe-paper-hosts.mjs --out src/data/paperFetchProbes.json
 *
 * ## 口径（AGENTS.md 第 16 条）
 *
 * 只有 **404** 算「确定不存在」；其余失败一律记「不确定」，
 * **不许**把超���/连接失败写成「源站没有这个文件」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const SAMPLE = Number(arg('sample', 3));
const TIMEOUT = Number(arg('timeout', 20000));
const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperFetchProbes.json')));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const papers = readJson(path.join(ROOT, 'src', 'data', 'papers.json'));

/** 索引里出现的全部 host → URL 集合 */
const byHost = new Map();
for (const b of papers.boards || []) {
  for (const s of b.subjects || []) {
    for (const u of s.units || []) {
      for (const se of u.sessions || []) {
        for (const role of ['qp', 'ms']) {
          const url = se[role];
          if (!url) continue;
          let host = '';
          try {
            host = new URL(url).host;
          } catch {
            continue;
          }
          if (!byHost.has(host)) byHost.set(host, new Set());
          byHost.get(host).add(url);
        }
      }
    }
  }
}

/** 均匀抽样（取排序后首、中、尾，保证不是全取同一科目的连续样本） */
function sampleUrls(urls, n) {
  const arr = [...urls].sort();
  if (arr.length <= n) return arr;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    out.push(arr[Math.floor((i * (arr.length - 1)) / Math.max(1, n - 1))]);
  }
  return [...new Set(out)];
}

async function probe(url) {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), TIMEOUT);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: '*/*' },
      redirect: 'follow',
      signal: ctrl.signal
    });
    const buf = res.ok ? Buffer.from(await res.arrayBuffer()) : Buffer.alloc(0);
    clearTimeout(timer);
    return {
      url,
      status: res.status,
      ok: res.ok,
      bytes: buf.length,
      ms: Date.now() - t0,
      contentType: (res.headers.get('content-type') || '').slice(0, 60)
    };
  } catch (e) {
    clearTimeout(timer);
    return {
      url,
      status: 0,
      ok: false,
      bytes: 0,
      ms: Date.now() - t0,
      error: String((e && e.message) || e).slice(0, 120)
    };
  }
}

const hosts = [];
for (const [host, urls] of [...byHost.entries()].sort()) {
  const picked = sampleUrls(urls, SAMPLE);
  const results = [];
  for (const u of picked) results.push(await probe(u));
  const ok = results.filter((r) => r.ok).length;
  const failed = results.length - ok;
  const note =
    failed === 0
      ? `抽样 ${results.length} 条全部可达（HTTP 2xx）`
      : `抽样 ${results.length} 条，${ok} 条可达、${failed} 条失败（${results
          .filter((r) => !r.ok)
          .map((r) => (r.status === 0 ? r.error || '连接失败' : `HTTP ${r.status}`))
          .filter((v, i, a) => a.indexOf(v) === i)
          .join(' / ')}）`;
  hosts.push({ host, indexUrlCount: urls.size, sampleSize: results.length, ok, failed, note, results });
  console.log(`${host}  index=${urls.size}  sample=${results.length}  ok=${ok}  failed=${failed}`);
}

const out = {
  version: 1,
  probedAt: new Date().toISOString().slice(0, 10),
  timeoutMs: TIMEOUT,
  note:
    '外链源站可达性探测证据。每个 host 一条；失败样本保留原始状态码/错误。' +
    '只有 404 是确定不存在，其余失败均为「不确定」。',
  hosts
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`\n已写入 ${OUT}`);
