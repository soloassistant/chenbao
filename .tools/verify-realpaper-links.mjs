#!/usr/bin/env node
/**
 * 真题索引外链核验（`src/data/realPaperIndex.json`）
 *
 * 两种用法：
 *   1) 采集期探针： `--probe <csv>`  逐条抓候选页，输出「状态/标题/题号数/前几题题号+题干前 20 字」，
 *      用来判断「页面到底是不是这份卷」，并据此人工选定 3 道抽查题。
 *   2) 落库复核：   `--check [--write] [--report <md>]`
 *      对数据里每条 sourceUrl / backup 重新 GET，把 httpStatus 与 checkedAt 写回；
 *      并用 `spotCheck.samples` 里的题号+题干前 20 字去页面正文里做包含匹配 ——
 *      **匹配不上就是 UNVERIFIED，不允许静默通过**。
 *
 * 为什么这么做（2026-12-08 用户改口径）：
 *   来源放宽到「任何可公开访问的试卷页」之后，风险从「站源是否官方」转成「这一页到底是不是这份卷」。
 *   所以准入条件改成题级抽查，并且把抽查证据写进数据、交给脚本可重复复核 ——
 *   没有可跑的证据，页面上那个「已核验」就是装饰。
 *
 * 边界：只读页面文本用于比对，不落盘正文、不写题库、不产出下载。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TIMEOUT_MS = 25000;
const MAX_REDIRECTS = 5;

/** 抓一个 URL（跟随跳转，只取文本）。返回 { status, finalUrl, bytes, contentType, text, error } */
function fetchText(url, redirects = 0) {
  return new Promise((resolve) => {
    let req;
    try {
      const u = new URL(url);
      const mod = u.protocol === 'https:' ? https : http;
      req = mod.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port: u.port || undefined,
          path: `${u.pathname}${u.search}`,
          method: 'GET',
          headers: {
            'User-Agent': UA,
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Encoding': 'identity',
            Connection: 'close',
          },
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location && redirects < MAX_REDIRECTS) {
            const next = new URL(res.headers.location, url).toString();
            res.resume();
            resolve(fetchText(next, redirects + 1));
            return;
          }
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buf = Buffer.concat(chunks);
            resolve({
              status,
              finalUrl: url,
              bytes: buf.length,
              contentType: String(res.headers['content-type'] || ''),
              text: decodeBody(buf, String(res.headers['content-type'] || '')),
            });
          });
        }
      );
    } catch (err) {
      resolve({ status: 0, finalUrl: url, bytes: 0, contentType: '', text: '', error: String(err && err.message) });
      return;
    }
    req.setTimeout(TIMEOUT_MS, () => {
      req.destroy(new Error(`timeout ${TIMEOUT_MS}ms`));
    });
    req.on('error', (err) => {
      resolve({ status: 0, finalUrl: url, bytes: 0, contentType: '', text: '', error: String(err && err.message) });
    });
    req.end();
  });
}

/** 字符集：先看响应头，再看 <meta charset>；GB 系统一交给 gb18030 */
function decodeBody(buf, contentType) {
  let charset = '';
  const m = /charset=["']?([\w-]+)/i.exec(contentType);
  if (m) charset = m[1];
  if (!charset) {
    const head = buf.subarray(0, 4096).toString('latin1');
    const m2 = /charset=["']?([\w-]+)/i.exec(head);
    if (m2) charset = m2[1];
  }
  charset = (charset || 'utf-8').toLowerCase();
  if (charset === 'gb2312' || charset === 'gbk') charset = 'gb18030';
  try {
    return new TextDecoder(charset).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

function decodeEntities(s) {
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/** HTML → 纯文本（按块级标签断行） */
function htmlToText(html) {
  let h = html;
  h = h.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  h = h.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  h = h.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  h = h.replace(/<!--[\s\S]*?-->/g, ' ');
  h = h.replace(/<br\s*\/?>/gi, '\n');
  h = h.replace(/<\/(p|div|li|h[1-6]|tr|section|article|td|dd|dt|blockquote|pre)>/gi, '\n');
  h = h.replace(/<[^>]+>/g, ' ');
  h = decodeEntities(h);
  h = h.replace(/[\u00a0\u3000]/g, ' ');
  h = h.replace(/[ \t\f\v]+/g, ' ');
  h = h.replace(/(\r?\n[ ]*){2,}/g, '\n');
  return h.trim();
}

/**
 * 抽「题号 + 题干」。
 *
 * 两条路，先结构化再兜底：
 *   ① 卡片式试卷页（本项目采集用的 GaokaoHub、组卷网一类）：题干在 `q-content`/`q-para` 里，
 *      题号在 `q-meta` 或 `aria-label="第 N 题"`，按卡片切块抽 —— 行式抽取会把
 *      「· 单选 · 中档」这种标签行当成题干（2026-12-08 实测踩到）。
 *   ② 普通文章型页面：按行首 `1.` / `第1题` 抽，并跳过标签行、答案行、考试说明。
 */
function extractQuestions(html, text) {
  const structured = [];
  if (html && /class="q-card/.test(html)) {
    const cards = html.split(/class="q-card/).slice(1);
    const seen = new Set();
    for (const card of cards) {
      const chunk = card.slice(0, 6000);
      // 题号优先取 data-question-number（实测 GaokaoHub 卡片上就是这个属性权威可信）；
      // 退路才是「第 N 题」文案
      const numM =
        /data-question-number="(\d{1,2})"/.exec(chunk) ||
        /class="q-meta">[^0-9]{0,6}(\d{1,2})/.exec(chunk) ||
        /aria-label="第\s*(\d{1,2})\s*题/.exec(chunk);
      if (!numM) continue;
      const blockM = /class="q-content"[^>]*>([\s\S]*?)<\/div>/.exec(chunk);
      if (!blockM) continue;
      const paraM = /class="q-para"[^>]*>([\s\S]*?)<\/p>/.exec(blockM[1]);
      const n = Number(numM[1]);
      if (n < 1 || n > 60 || seen.has(n)) continue;
      const body = htmlToText(paraM ? paraM[1] : blockM[1]).replace(/\s+/g, ' ').trim();
      if (body.length < 10) continue;
      seen.add(n);
      structured.push({ num: String(n), head: body.slice(0, 40) });
    }
    if (structured.length >= 5) return structured.sort((a, b) => Number(a.num) - Number(b.num));
  }

  const out = [];
  const seen = new Set();
  const lines = text.split('\n').map((l) => l.trim());
  const isMeta = (s) =>
    !s ||
    /^[·•]/.test(s) ||
    /^(答案|解析|参考答案|评分|分|页|单选|多选|解答|填空|判断)/.test(s) ||
    /^[（(]\d+[)）]/.test(s);
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    if (s.length < 4) continue;
    let m = /^(\d{1,2})\s*[.．、]\s*(.*)$/.exec(s);
    if (!m) m = /^第\s*(\d{1,2})\s*题[\s、.．:：]*(.*)$/.exec(s);
    if (!m) continue;
    const n = Number(m[1]);
    if (n < 1 || n > 60) continue;
    if (seen.has(n)) continue;
    // 题干可能被排版拆到下一行（题号一行、标签一行、题干一行），向后最多看 3 行
    let body = m[2].trim();
    let k = i;
    while (body.length < 10 && k + 1 < lines.length && k - i < 3) {
      k += 1;
      if (!isMeta(lines[k])) body = lines[k];
    }
    if (isMeta(body) || body.length < 10) continue;
    seen.add(n);
    out.push({ num: String(n), head: body.slice(0, 40) });
  }
  return out;
}

function norm(s) {
  return String(s)
    .replace(/[\s\u00a0\u3000]/g, '')
    .replace(/[，。、；：？！“”‘’（）【】《》〈〉…—－·,.;:?!"'()[\]{}<>/\\|`~@#$%^&*_+=]/g, '')
    .toLowerCase();
}

function titleOf(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

// ---------------------------------------------------------------- probe 模式

async function probe(csvPath, outPath) {
  const rows = fs
    .readFileSync(csvPath, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim() && !l.startsWith('#'))
    .map((l) => l.split(',').map((x) => x.trim()))
    .filter((c) => c.length >= 3)
    .map((c) => ({ key: c[0], role: c[1], url: c[2] }));

  const results = [];
  // 同一站点连续请求会被限流（实测 gaokaohub 连打 19 条后连续回 503 且正文只有 48B）。
  // 所以探针默认限速，避免把「限流」误判成「链接失效」。
  const delayMs = Number(process.env.PROBE_DELAY_MS || 1500);
  let lastHost = '';
  for (const row of rows) {
    const host = (() => {
      try {
        return new URL(row.url).host;
      } catch {
        return '';
      }
    })();
    if (host && host === lastHost && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    lastHost = host;
    process.stdout.write(`· ${row.key}/${row.role} ... `);
    const r = await fetchText(row.url);
    const html = r.text || '';
    const txt = htmlToText(html);
    const qs = extractQuestions(html, txt);
    const rec = {
      key: row.key,
      role: row.role,
      url: row.url,
      status: r.status,
      finalUrl: r.finalUrl,
      bytes: r.bytes,
      title: titleOf(html).slice(0, 90),
      qCount: qs.length,
      questions: qs.slice(0, 8),
      error: r.error || null,
    };
    results.push(rec);
    console.log(`${r.status} ${r.bytes}B q=${qs.length} | ${rec.title}`);
  }

  const payload = { probedAt: new Date().toISOString(), results };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\n→ ${outPath}（${results.length} 条）`);
  return results;
}

// ----------------------------------------------------------------- check 模式

const DATA_PATH = 'src/data/realPaperIndex.json';
const REPORT_PATH = 'evidence/realpapers/link-check-report.md';
const JSON_PATH = 'evidence/realpapers/link-check.json';

function readData(p) {
  const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
  const json = JSON.parse(raw);
  if (!Array.isArray(json.papers)) throw new Error('realPaperIndex.json 缺少 papers 数组');
  return { json, papers: json.papers };
}

async function check(opts) {
  const dataPath = opts.data || DATA_PATH;
  const { json, papers } = readData(dataPath);
  const now = new Date();
  const checkedAt = now.toISOString().replace(/\.\d{3}Z$/, 'Z');

  const detail = [];
  const gap = Number(process.env.CHECK_DELAY_MS || 1200);
  for (const p of papers) {
    // 连续打同一站点会被限流（实测 gaokaohub 连打 19 条后回 503），
    // 限速是为了别把「限流」记成「链接失效」。
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
    const main = await fetchText(p.sourceUrl);
    const mainText = htmlToText(main.text || '');
    const mainNorm = norm(mainText);
    const samples = (p.spotCheck && p.spotCheck.samples) || [];
    const sampleHits = samples.map((s) => ({
      q: String(s.q),
      head: s.head,
      found: mainNorm.includes(norm(s.head)),
    }));
    const hitCount = sampleHits.filter((s) => s.found).length;

    const backups = [];
    for (const b of p.backupUrls || []) {
      const r = await fetchText(b);
      backups.push({ url: b, httpStatus: r.status, ok: r.status >= 200 && r.status < 400 });
      process.stdout.write(`  ↳ backup ${r.status} ${b.slice(0, 70)}\n`);
    }

    let verdict = 'pass';
    if (main.status === 0 || (main.status >= 400 && main.status < 500)) verdict = 'dead';
    else if (main.status >= 500) verdict = 'server-error';
    else if (samples.length === 0) verdict = 'unverified'; // 本来就没进核验（页面看不到题干/混卷）
    else if (hitCount < 3) verdict = 'sample-miss';

    detail.push({
      id: p.id,
      examSystem: p.examSystem,
      subject: p.subject,
      year: p.year,
      paperName: p.paperName,
      sourceUrl: p.sourceUrl,
      finalUrl: main.finalUrl,
      httpStatus: main.status,
      bytes: main.bytes,
      title: titleOf(main.text || '').slice(0, 100),
      qCount: extractQuestions(main.text || '', mainText).length,
      sampleHits,
      verdict,
      backups,
      error: main.error || null,
    });

    // 写回：状态与时间戳一律来自本次真实请求
    p.httpStatus = main.status;
    p.checkedAt = checkedAt;
    if (p.spotCheck) {
      p.spotCheck.lastRun = { at: checkedAt, hit: hitCount, total: samples.length, verdict };
    }
    if (backups.length) p.backupStatus = backups.map((b) => b.httpStatus);
    process.stdout.write(
      `${verdict.padEnd(12)} ${String(main.status).padEnd(4)} ${p.id}  样本 ${hitCount}/${samples.length}\n`
    );
  }

  const counts = {
    total: detail.length,
    pass: detail.filter((d) => d.verdict === 'pass').length,
    dead: detail.filter((d) => d.verdict === 'dead').length,
    serverError: detail.filter((d) => d.verdict === 'server-error').length,
    sampleMiss: detail.filter((d) => d.verdict === 'sample-miss').length,
    unverified: detail.filter((d) => d.verdict === 'unverified').length,
  };
  const snapshot = { checkedAt, counts, detail };
  fs.writeFileSync(JSON_PATH, JSON.stringify(snapshot, null, 2), 'utf8');

  if (opts.write) {
    json.checkedAt = checkedAt;
    fs.writeFileSync(dataPath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
  }

  if (opts.report) {
    const lines = [];
    lines.push('# 真题索引 · 外链核验报告');
    lines.push('');
    lines.push(`- 核验时间：${checkedAt}`);
    lines.push(`- 数据文件：\`${dataPath}\``);
    lines.push(`- 脚本：\`.tools/verify-realpaper-links.mjs\``);
    lines.push(`- 条目总数：${counts.total}`);
    lines.push(`- 通过（200 且 3 道抽查题题干在页面中命中）：${counts.pass}`);
    lines.push(`- 失效（4xx / 连不上）：${counts.dead}`);
    lines.push(`- 服务端错误（5xx，链接存在但当下不可用）：${counts.serverError}`);
    lines.push(`- 题干对不上（抽查未命中）：${counts.sampleMiss}`);
    lines.push(`- 未核验（本来就没进核验：页面看不到题干 / 混卷）：${counts.unverified}`);
    lines.push('');
    lines.push('| 体系 | 年份 | 卷名 | 科目 | 主链状态 | 抽查命中 | 结论 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const d of detail) {
      const hit = `${d.sampleHits.filter((s) => s.found).length}/${d.sampleHits.length}`;
      lines.push(
        `| ${d.examSystem} | ${d.year} | ${d.paperName} | ${d.subject} | ${d.httpStatus} | ${hit} | ${d.verdict} |`
      );
    }
    lines.push('');
    const bad = detail.filter((d) => d.verdict !== 'pass');
    lines.push('## 未通过条目');
    if (!bad.length) lines.push('');
    if (!bad.length) lines.push('无。');
    for (const d of bad) {
      lines.push('');
      lines.push(`- \`${d.id}\` ${d.year} ${d.paperName} ${d.subject} — ${d.verdict} @ ${d.sourceUrl}`);
      if (d.error) lines.push(`  - 错误：${d.error}`);
      const miss = d.sampleHits.filter((s) => !s.found);
      if (miss.length) lines.push(`  - 未命中：${miss.map((m) => `第 ${m.q} 题（${m.head}）`).join('；')}`);
    }
    fs.writeFileSync(opts.report, `${lines.join('\n')}\n`, 'utf8');
    console.log(`\n→ 报告 ${opts.report}`);
  }

  console.log(
    `\n通过 ${counts.pass} / 失效 ${counts.dead} / 5xx ${counts.serverError} / 抽查未命中 ${counts.sampleMiss} / 未核验 ${counts.unverified}（共 ${counts.total}）`
  );
  return counts;
}

// ----------------------------------------------------------------------- main

const argv = process.argv.slice(2);
function arg(name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
const has = (name) => argv.includes(name);

if (has('--probe')) {
  const csv = arg('--probe');
  if (!csv) {
    console.error('用法： --probe <candidates.csv> [--out <json>]');
    process.exit(2);
  }
  const out = arg('--out') || 'evidence/realpapers/probe.json';
  fs.mkdirSync(path.dirname(out), { recursive: true });
  probe(csv, out).catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else if (has('--check')) {
  check({ data: arg('--data'), write: has('--write'), report: arg('--report') }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  console.log('用法：');
  console.log('  node .tools/verify-realpaper-links.mjs --probe <candidates.csv> [--out <json>]');
  console.log('  node .tools/verify-realpaper-links.mjs --check [--data <json>] [--write] [--report <md>]');
  process.exit(2);
}

export { fetchText, htmlToText, extractQuestions, norm };
