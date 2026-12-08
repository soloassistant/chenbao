#!/usr/bin/env node
/**
 * 真题索引外链核验。
 *
 * 三种模式：
 *   node .tools/check-realpaper-links.mjs --probe <candidates.csv> [--out <json>]
 *   node .tools/check-realpaper-links.mjs --check [--data <json>] [--write] [--out <json>] [--report <md>]
 *   node .tools/check-realpaper-links.mjs --self-test
 *
 * ★ 写文件规则（2026-12-08 复核要求写清楚，之前 `--check` 会偷写 link-check.json）：
 *   · 默认 **只读**：不写数据、不写快照、不写报告，只打印结果。
 *   · `--write` 才把 httpStatus / checkedAt / verified / spotCheck 回写数据文件。
 *   · `--out` 才写核验快照（JSON），`--report` 才写报告（Markdown）。
 *
 * ★ 判据（2026-12-08 复核打回后改的，别退回整页 includes）：
 *   先把页面**按题号切块**，再要求「第 q 题那一块自己」包含题干开头 20 字。
 *   整页搜字符串会把参考答案、解析、别年的题算成命中——实测出现过
 *   「页面只渲染 11 题，sample 第 23 题照样命中」和「qCount=0 也报 3/3」。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  fetchText,
  htmlToText,
  extractByNumber,
  checkSamples,
  crossSourceHits,
  listedByData,
  norm,
  extractDpMsBlocks,
  extractInlineAnswerBlocks,
  checkMsSamples,
  summarizeMsMatch,
} from './lib/realpaper-extract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DATA = path.join(ROOT, 'src/data/realPaperIndex.json');

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** 单条评估：题号绑定 + 题干比对 + 备用链同题号比对。纯函数（fetch 由调用方注入）。 */
export async function evaluateEntry(entry, fetchFn = fetchText) {
  const mainAt = nowIso();
  const main = await fetchFn(entry.sourceUrl);
  const blocks = extractByNumber(main.text || '');
  const samples = entry.spotCheck && entry.spotCheck.samples ? entry.spotCheck.samples : [];
  const hits = checkSamples(samples, blocks);
  const matched = hits.filter((h) => h.found).length;

  const backups = [];
  let cross = 0;
  for (const url of entry.backupUrls || []) {
    const at = nowIso();
    const r = await fetchFn(url);
    backups.push({ url, httpStatus: r.status, checkedAt: at });
    const bBlocks = extractByNumber(r.text || '');
    cross = Math.max(cross, crossSourceHits(samples, bBlocks));
  }

  let verdict = 'pass';
  if (main.status === 0 || (main.status >= 400 && main.status < 500)) verdict = 'dead';
  else if (main.status >= 500) verdict = 'server-error';
  else if (samples.length !== 3) verdict = 'unverified';
  else if (matched < 3) verdict = 'sample-miss';

  return {
    id: entry.id,
    verdict,
    httpStatus: main.status,
    checkedAt: mainAt,
    qCount: blocks.size,
    samples: hits,
    matched,
    cross,
    backups,
    error: main.error || null,
    finalUrl: main.finalUrl,
    title: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(main.text || '') || [null, ''])[1]
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100),
  };
}

/**
 * 把评估结果写回条目（只有 --write 时由调用方执行）。
 * 关键：**降级是硬要求**——sample-miss / unverified 必须把 verified 拉出正常列表，
 * 否则页面还会显示「已核验」，用户点过去发现题对不上。
 */
export function applyEvaluation(entry, ev) {
  entry.httpStatus = ev.httpStatus;
  entry.checkedAt = ev.checkedAt;
  entry.qCount = ev.qCount;
  if (ev.backups.length) entry.backupStatus = ev.backups.map((b) => b.httpStatus);

  if (ev.verdict === 'pass') {
    entry.verified = ev.cross >= 3 ? '双源' : ev.cross > 0 ? '部分双源' : '单源';
    entry.verifiedAt = ev.checkedAt;
    entry.spotCheck = {
      ...(entry.spotCheck || {}),
      result: 'pass',
      samples: ev.samples.map((s) => ({ q: s.q, head: s.head })),
      crossSourceHits: ev.cross,
      lastRun: { at: ev.checkedAt, hit: ev.matched, total: ev.samples.length, verdict: ev.verdict },
    };
    return entry;
  }

  if (ev.verdict === 'dead' || ev.verdict === 'server-error') {
    entry.verified = '失效';
  } else {
    entry.verified = '未核验';
  }
  entry.verifiedAt = null; // 没通过就不写「核验时间」，免得看起来像验过
  entry.spotCheck = {
    ...(entry.spotCheck || {}),
    result: 'fail',
    samples: ev.samples.map((s) => ({ q: s.q, head: s.head })),
    lastRun: { at: ev.checkedAt, hit: ev.matched, total: ev.samples.length, verdict: ev.verdict },
  };
  return entry;
}

export async function runCheck(opts) {
  const dataPath = opts.dataPath || DEFAULT_DATA;
  const raw = fs.readFileSync(dataPath, 'utf8').replace(/^\uFEFF/, '');
  const json = JSON.parse(raw);
  const before = raw;
  const fetchFn = opts.fetchFn || fetchText;
  const gap = opts.gapMs === undefined ? 1200 : opts.gapMs;
  const detail = [];

  for (const entry of json.papers) {
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    const ev = await evaluateEntry(entry, fetchFn);
    applyEvaluation(entry, ev);
    detail.push(ev);
    if (!opts.quiet) {
      const hit = `${ev.matched}/${ev.samples.length}`;
      console.log(`${ev.verdict.padEnd(12)} ${String(ev.httpStatus).padEnd(4)} ${entry.id}  q=${ev.qCount} 命中 ${hit}`);
    }
  }

  const counts = {
    total: detail.length,
    pass: detail.filter((d) => d.verdict === 'pass').length,
    listed: json.papers.filter(listedByData).length,
    dead: detail.filter((d) => d.verdict === 'dead').length,
    serverError: detail.filter((d) => d.verdict === 'server-error').length,
    sampleMiss: detail.filter((d) => d.verdict === 'sample-miss').length,
    unverified: detail.filter((d) => d.verdict === 'unverified').length,
  };

  const written = [];
  if (opts.write) {
    json.checkedAt = nowIso();
    fs.writeFileSync(dataPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    written.push(dataPath);
  }
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify({ checkedAt: nowIso(), counts, detail }, null, 2), 'utf8');
    written.push(opts.outPath);
  }
  if (opts.reportPath) {
    fs.mkdirSync(path.dirname(opts.reportPath), { recursive: true });
    fs.writeFileSync(opts.reportPath, renderReport(json, detail, counts), 'utf8');
    written.push(opts.reportPath);
  }

  return { json, detail, counts, written, before, after: JSON.stringify(json, null, 2) + '\n' };
}

function renderReport(json, detail, counts) {
  const lines = [];
  lines.push('# 真题索引 · 外链核验报告');
  lines.push('');
  lines.push(`- 核验时间：${nowIso()}`);
  lines.push(`- 数据文件：\`src/data/realPaperIndex.json\`（${json.papers.length} 条）`);
  lines.push('- 脚本：`.tools/check-realpaper-links.mjs`（题号绑定；默认只读）');
  lines.push('');
  lines.push('| 结果 | 条数 |');
  lines.push('| --- | --- |');
  lines.push(`| 通过（200 且 3 道抽查题**在各自题号块内**命中） | ${counts.pass} |`);
  lines.push(`| 失效（4xx / 连不上 / 5xx） | ${counts.dead + counts.serverError} |`);
  lines.push(`| 抽查未命中（题号找不到或题干不在该题块） | ${counts.sampleMiss} |`);
  lines.push(`| 未核验（本来就没进核验） | ${counts.unverified} |`);
  lines.push(`| 合计 | ${counts.total} |`);
  lines.push('');
  lines.push('| 体系 | 年份 | 卷名 | 科目 | HTTP | 可见题块 | 抽查命中 | 结论 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  const sysName = { gaokao: '高考', zhongkao: '中考', igcse: 'IGCSE', alevel: 'A-Level', ap: 'AP' };
  for (const d of detail) {
    const p = json.papers.find((x) => x.id === d.id);
    lines.push(
      `| ${sysName[p.examSystem] || p.examSystem} | ${p.year} | ${p.paperName} | ${p.subject} | ${d.httpStatus} | ${d.qCount} | ${d.matched}/${d.samples.length} | ${d.verdict} |`
    );
  }
  lines.push('');
  const bad = detail.filter((d) => d.verdict !== 'pass');
  lines.push('## 未通过条目');
  lines.push('');
  if (!bad.length) lines.push('无。');
  for (const d of bad) {
    const p = json.papers.find((x) => x.id === d.id);
    lines.push(`- \`${d.id}\` ${p.year} ${p.paperName} ${p.subject} — ${d.verdict}（可见题块 ${d.qCount}）`);
    for (const s of d.samples.filter((x) => !x.found)) {
      lines.push(`  - 第 ${s.q} 题未命中（${s.reason}）：${s.head}`);
    }
    if (d.error) lines.push(`  - 错误：${d.error}`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

// --------------------------------------------------------------- MS 复核

/** 卷别一致性：MS 页必须能读到试卷号与场次年 */
export function msHeaderOk(text, paperName, year) {
  const code = /(\d{4})\/(\d{1,2})/.exec(paperName || '');
  const codeOk = code ? text.includes(`${code[1]}/${code[2]}`) : true;
  const yearOk = text.includes(String(year));
  return { ok: codeOk && yearOk, codeOk, yearOk };
}

export function msBlocksFor(entry, html) {
  if (entry.msKind === 'official') return extractDpMsBlocks(html);
  if (entry.msKind === 'third-party-answer' || entry.msKind === 'same-page-answer')
    return extractInlineAnswerBlocks(html);
  return extractByNumber(html);
}

/** 单条 MS 评估（纯函数，fetch 注入） */
export async function evaluateMs(entry, fetchFn = fetchText) {
  const at = nowIso();
  if (!entry.msUrl) {
    return { id: entry.id, msMatch: 'no-public-ms', msHttpStatus: 0, msCheckedAt: at, rows: [], text: '' };
  }
  const r = await fetchFn(entry.msUrl);
  if (r.status === 0 || r.status >= 400) {
    return { id: entry.id, msMatch: 'dead', msHttpStatus: r.status, msCheckedAt: at, rows: [], text: '' };
  }
  const text = htmlToText(r.text || '');
  const hdr = msHeaderOk(text, entry.paperName, entry.year);
  const msBlocks = msBlocksFor(entry, r.text || '');
  const paperBlocks = new Map(((entry.spotCheck && entry.spotCheck.samples) || []).map((s) => [Number(s.q), s.head]));
  const samples = (entry.spotCheck && entry.spotCheck.samples) || [];
  const rows = checkMsSamples(samples, paperBlocks, msBlocks, entry.msKind);
  const msMatch = hdr.ok ? summarizeMsMatch(rows) : 'mismatch';
  return { id: entry.id, msMatch, msHttpStatus: r.status, msCheckedAt: at, rows, text, header: hdr };
}

/** 只读/回写由调用方决定；回写只动 MS 字段 */
export async function runCheckMs(opts) {
  const dataPath = opts.dataPath || DEFAULT_DATA;
  const raw = fs.readFileSync(dataPath, 'utf8').replace(/^\uFEFF/, '');
  const json = JSON.parse(raw);
  const fetchFn = opts.fetchFn || fetchText;
  const gap = opts.gapMs === undefined ? 800 : opts.gapMs;
  const detail = [];
  // 有限并发：170 条串行 + 个别站点 25s 超时会把复核拖到半小时（2026-12-08 实测），
  // 这里默认 3 路；`MS_CONCURRENCY` 可覆盖。只读/写文件语义不变。
  const conc = Math.max(1, Number(process.env.MS_CONCURRENCY || 3));
  const queue = [...json.papers];
  async function worker() {
    while (queue.length) {
      const entry = queue.shift();
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      const ev = await evaluateMs(entry, fetchFn);
      entry.msHttpStatus = ev.msHttpStatus;
      entry.msCheckedAt = ev.msCheckedAt;
      if (ev.msMatch !== 'no-public-ms') {
        entry.msMatch = ev.msMatch;
        entry.msSpotCheck = ev.rows;
      }
      detail.push({ id: entry.id, msMatch: ev.msMatch, msHttpStatus: ev.msHttpStatus });
      if (!opts.quiet) console.log(`${ev.msMatch.padEnd(11)} ${String(ev.msHttpStatus).padEnd(4)} ${entry.id}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, queue.length) }, () => worker()));
  const counts = detail.reduce((a, d) => ((a[d.msMatch] = (a[d.msMatch] || 0) + 1), a), {});
  const written = [];
  if (opts.write) {
    fs.writeFileSync(dataPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    written.push(dataPath);
  }
  if (opts.outPath) {
    fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });
    fs.writeFileSync(opts.outPath, JSON.stringify({ checkedAt: nowIso(), counts, detail }, null, 2), 'utf8');
    written.push(opts.outPath);
  }
  return { json, counts, written };
}

// ------------------------------------------------------------------ self-test

async function selfTest() {
  let pass = 0;
  let fail = 0;
  const ok = (cond, msg, detail = '') => {
    if (cond === true) {
      pass += 1;
      console.log(`  ✓ ${msg}`);
    } else {
      fail += 1;
      console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`);
    }
  };

  // 1) 题号绑定：同样的题干出现在第 3 题，却拿第 1 题去比 → 必须不命中
  const html = `<div class="q-card" data-question-number="1"><div class="q-content"><p>第一题的问法在这里</p></div></div>
<div class="q-card" data-question-number="2"><div class="q-content"><p>第二题的问法在这里</p></div></div>
<div class="q-card" data-question-number="3"><div class="q-content"><p>第三题才是这句话的正确位置</p></div></div>`;
  const blocks = extractByNumber(html);
  const wrong = checkSamples([{ q: '1', head: '第三题才是这句话的正确位置' }], blocks);
  ok(wrong[0].found === false, 'S1 题号绑定：题干在别的题块里不算命中', JSON.stringify(wrong[0]));
  const right = checkSamples([{ q: '3', head: '第三题才是这句话的正确位置' }], blocks);
  ok(right[0].found === true, 'S1b 题号绑定：题号与题干同块才算命中');

  // 2) 只读：不带 --write/--out/--report 时，数据文件与临时目录都不变
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-selftest-'));
  const tmpData = path.join(tmp, 'data.json');
  const fixture = {
    generatedAt: 'x',
    papers: [
      {
        id: 't1',
        examSystem: 'gaokao',
        subject: '语文',
        year: 2024,
        paperName: '测试卷',
        sourceUrl: 'https://example.invalid/a',
        sourceName: 't',
        checkedAt: 'old',
        httpStatus: 200,
        verified: '双源',
        verifiedBy: ['1', '2', '3'],
        verifiedAt: 'old',
        spotCheck: {
          result: 'pass',
          method: 't',
          samples: [
            { q: '1', head: '第一题的问法在这里' },
            { q: '2', head: '第二题的问法在这里' },
            { q: '3', head: '第三题的问法在这里' },
          ],
        },
        backupUrls: [],
        backupName: '',
        backupStatus: [],
        note: '',
      },
    ],
  };
  fs.writeFileSync(tmpData, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
  const before = fs.readFileSync(tmpData, 'utf8');
  const stub = async () => ({ status: 200, text: html, bytes: html.length, finalUrl: 'https://example.invalid/a' });
  await runCheck({ dataPath: tmpData, fetchFn: stub, gapMs: 0, quiet: true });
  ok(fs.readFileSync(tmpData, 'utf8') === before, 'S2 只读：--check 不写数据（字节完全一致）');
  ok(fs.readdirSync(tmp).length === 1, 'S2b 只读：不留任何快照/报告文件', fs.readdirSync(tmp).join(','));

  // 3) 降级：sample-miss 必须把条目移出正常列表
  const missStub = async () => ({ status: 200, text: html, bytes: html.length, finalUrl: 'https://example.invalid/a' });
  const missFixture = JSON.parse(JSON.stringify(fixture));
  missFixture.papers[0].spotCheck.samples[0].head = '第三题才是这句话的正确位置'; // 放到第 1 题 → 必然不命中
  fs.writeFileSync(tmpData, `${JSON.stringify(missFixture, null, 2)}\n`, 'utf8');
  const r3 = await runCheck({ dataPath: tmpData, fetchFn: missStub, gapMs: 0, write: true, quiet: true });
  const p = r3.json.papers[0];
  ok(p.verified === '未核验', 'S3 降级：sample-miss 后 verified 变「未核验」', p.verified);
  ok(p.spotCheck.result === 'fail', 'S3b 降级：spotCheck.result 变 fail');
  ok(p.verifiedAt === null, 'S3c 降级：不写「核验时间」（verifiedAt=null）');
  ok(listedByData(p) === false, 'S3d 降级：listedByData=false（页面移出正常列表）');
  ok(fs.readFileSync(tmpData, 'utf8') !== before, 'S3e --write 确实回写了数据');

  // 4) MS：卷别不符必须判 mismatch（只看标题/文件名不算数）
  const msHtml = (code, year, body) =>
    `<div class="dp-pv__text-in"><p>Cambridge International A Level</p><p>${code}</p><p>${year}</p><p>MARK SCHEME</p>${body}</div>`;
  const wrongPaper = msHtml('9709/33', 'May/June 2024', '<p>Question 1</p><p>answer for another paper</p>');
  const entryA = {
    id: 't-ms',
    paperName: '9709/32 Paper 3 Pure Mathematics 3',
    year: 2024,
    msUrl: 'https://example.invalid/ms',
    msKind: 'official',
    spotCheck: { samples: [{ q: '1', head: 'Expand the bracket' }] },
  };
  const evA = await evaluateMs(entryA, async () => ({ status: 200, text: wrongPaper }));
  ok(evA.msMatch === 'mismatch', 'S4 MS 卷别不符（9709/33 vs 9709/32）判 mismatch', evA.msMatch);

  // 5) 题号对不上：MS 里没有第 1 题块
  const noQ = msHtml('9709/32', 'May/June 2024', '<p>Question 2</p><p>something else</p>');
  const evB = await evaluateMs(entryA, async () => ({ status: 200, text: noQ }));
  ok(evB.msMatch === 'mismatch', 'S5 MS 题号对不上（缺第 1 题块）判 mismatch', evB.msMatch);

  // 6) 答案键错位：块在、内容对不上 → 最多 partial，绝不许判 matched
  const wrongKey = msHtml('9709/32', 'May/June 2024', '<p>Question 1</p><p>unrelated content zzzz</p>');
  const evC = await evaluateMs(entryA, async () => ({ status: 200, text: wrongKey }));
  ok(evC.rows[0].result === 'partial' && evC.msMatch === 'partial', 'S6 答案键错位不判 matched（partial）', evC.rows[0].result);

  // 7) 第三方答案：同页解析必须能被解析，且带 answerLevel=D 标注
  const zkHtml =
    '<html><body><p>一、基础</p><p>1.下列词语中加点字的读音 correct question text</p><p>【答案】 A</p><p>【解析】 解析文字</p><p>2.第二题 question text</p><p>【答案】 B</p></body></html>';
  const entryZk = {
    id: 't-zk',
    paperName: '广东省卷',
    year: 2021,
    msUrl: 'https://example.invalid/zk',
    msKind: 'third-party-answer',
    answerLevel: 'D',
    spotCheck: { samples: [{ q: '1', head: '下列词语中加点字的读音' }] },
  };
  const evD = await evaluateMs(entryZk, async () => ({ status: 200, text: zkHtml }));
  ok(evD.rows[0].result === 'matched' && entryZk.answerLevel === 'D', 'S7 第三方答案可解析且标 answerLevel=D', `${evD.rows[0].result}/${entryZk.answerLevel}`);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nSELF-TEST PASS ${pass} / FAIL ${fail}`);
  return fail === 0;
}

// ----------------------------------------------------------------------- main

const argv = process.argv.slice(2);
const has = (n) => argv.includes(n);
const arg = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};

if (has('--self-test')) {
  const okAll = await selfTest();
  process.exit(okAll ? 0 : 1);
} else if (has('--probe')) {
  const csv = arg('--probe');
  if (!csv) {
    console.error('用法： --probe <candidates.csv> [--out <json>]');
    process.exit(2);
  }
  const rows = fs
    .readFileSync(csv, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split(',').map((x) => x.trim()));
  const results = [];
  const delay = Number(process.env.PROBE_DELAY_MS || 2500);
  let lastHost = '';
  for (const [key, , url] of rows) {
    let host = '';
    try {
      host = new URL(url).host;
    } catch {}
    if (host && host === lastHost) await new Promise((r) => setTimeout(r, delay));
    lastHost = host;
    const r = await fetchText(url);
    const blocks = extractByNumber(r.text || '');
    const rec = {
      key,
      url,
      status: r.status,
      bytes: r.bytes,
      qCount: blocks.size,
      nums: [...blocks.keys()].sort((a, b) => a - b),
      title: (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.text || '') || [null, ''])[1].replace(/\s+/g, ' ').slice(0, 80),
      error: r.error || null,
    };
    results.push(rec);
    console.log(`${String(r.status).padEnd(4)} q=${String(blocks.size).padEnd(2)} ${key} | ${rec.title}`);
  }
  const out = arg('--out');
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ probedAt: nowIso(), results }, null, 2), 'utf8');
    console.log(`→ ${out}`);
  }
} else if (has('--check-ms')) {
  const r = await runCheckMs({
    dataPath: arg('--data'),
    write: has('--write'),
    outPath: arg('--out'),
  });
  console.log(`\nMS 复核：${Object.entries(r.counts).map(([k, v]) => `${k}=${v}`).join(' / ')}`);
  console.log(`写文件：${r.written.length ? r.written.join(' , ') : '无（默认只读）'}`);
} else if (has('--check')) {
  const r = await runCheck({
    dataPath: arg('--data'),
    write: has('--write'),
    outPath: arg('--out'),
    reportPath: arg('--report'),
  });
  console.log(
    `\n通过 ${r.counts.pass} / 失效 ${r.counts.dead + r.counts.serverError} / 抽查未命中 ${r.counts.sampleMiss} / 未核验 ${r.counts.unverified}（共 ${r.counts.total}）· 可进列表 ${r.counts.listed}`
  );
  console.log(`写文件：${r.written.length ? r.written.join(' , ') : '无（默认只读）'}`);
} else {
  console.log('用法：');
  console.log('  node .tools/check-realpaper-links.mjs --probe <candidates.csv> [--out <json>]');
  console.log('  node .tools/check-realpaper-links.mjs --check [--data <json>] [--write] [--out <json>] [--report <md>]');
  console.log('  node .tools/check-realpaper-links.mjs --check-ms [--data <json>] [--write] [--out <json>]');
  console.log('  node .tools/check-realpaper-links.mjs --self-test');
  process.exit(2);
}
