/**
 * 把「本轮未探」的中考空行逐行探一遍：用组卷站内搜索（年份+科目+中考真题），
 * 记录真实打开的搜索页 URL、HTTP 状态、命中条数与失败原因。
 * 命中（标题含年份+中考+科目、排除期中考）的再打开卷页试 3 题；没有就记「无对应卷页」。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, extractByNumber } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../src/data/realPaperIndex.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const subjects = ['语文', '数学', '英语', '物理', '化学', '生物'];
const years = [];
for (let y = 2026; y >= 2016; y -= 1) years.push(y);
const covered = new Set(data.papers.filter((p) => p.examSystem === 'zhongkao').map((p) => `${p.year}|${p.subject}`));
const gaps = [];
for (const y of years) for (const s of subjects) if (!covered.has(`${y}|${s}`)) gaps.push({ year: y, subject: s });

const out = [];
let idx = 0;
async function worker() {
  while (idx < gaps.length) {
    const g = gaps[idx];
    idx += 1;
    const kw = `${g.year}年中考${g.subject}真题`;
    const searchUrl = `https://zujuan.21cnjy.com/paper/search?keyword=${encodeURIComponent(kw)}`;
    const r = await fetchText(searchUrl);
    const items = [...(r.text || '').matchAll(/<a[^>]+href="(\/paper\/view\/\d+)"[^>]*>([\s\S]{0,150}?)<\/a>/g)]
      .map((m) => ({ href: m[1], title: htmlToText(m[2]).replace(/\s+/g, '').trim() }))
      .filter((i) => i.title.length > 8);
    const hits = items.filter(
      (i) => i.title.includes(String(g.year)) && i.title.includes('中考') && !i.title.includes('期中考') && i.title.includes(g.subject)
    );
    const rec = {
      year: g.year,
      subject: g.subject,
      searchUrl,
      status: r.status,
      resultCount: items.length,
      hits: hits.map((h) => ({ href: h.href, title: h.title.slice(0, 60) })),
      ok: false,
      reason: '',
      checkedAt: nowIso(),
    };
    if (r.status !== 200) rec.reason = `搜索页 HTTP ${r.status}`;
    else if (!hits.length) rec.reason = `搜索页返回 ${items.length} 条，无「${g.year} 中考${g.subject}」卷页（多为期中考/其他年份）`;
    else {
      // 有命中：开第一条试 3 题
      const p = await fetchText('https://zujuan.21cnjy.com' + hits[0].href);
      const blocks = extractByNumber(p.text || '');
      rec.pageUrl = 'https://zujuan.21cnjy.com' + hits[0].href;
      rec.pageStatus = p.status;
      rec.q = blocks.size;
      rec.reason = p.status === 200 && blocks.size >= 3 ? '' : `卷页 HTTP ${p.status}、题块 ${blocks.size}`;
    }
    out.push(rec);
    console.log(`${rec.ok === false ? '-' : '+'} ${g.year} ${g.subject} status=${r.status} hits=${hits.length} ${rec.reason}`);
    await new Promise((x) => setTimeout(x, 700));
  }
}
await Promise.all(Array.from({ length: 3 }, () => worker()));
fs.writeFileSync(path.join(HERE, 'zk-search-attempts.json'), JSON.stringify({ generatedAt: nowIso(), attempts: out }, null, 2), 'utf8');
console.log(`\n探 ${out.length} 行，直接命中可开卷页 ${out.filter((o) => o.pageUrl).length}`);
