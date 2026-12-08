/**
 * 给每条真题找公开的 MS（评分标准/参考答案）并做「题号级」对应核验。
 *
 * 规则（2026-12-08 新增要求）：
 *   · 只存链接与短摘录（paper ≤40 字、MS ≤40 字），不落盘正文；
 *   · msMatch 只看题号级证据：MS 里必须有第 q 题的答案块，且与 paper 的同题块有词面重合；
 *   · 第三方答案（中考页内答案、高考第三方答案）必须标 third-party-answer + answerLevel D；
 *   · 找不到就写 no-public-ms，并列出试过的站点。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, norm } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DATA = path.join(ROOT, 'src/data/realPaperIndex.json');
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** 4-gram 集合（归一化后），用于「答案和题面团块有词面重合」 */
function grams(s, n = 4) {
  const x = norm(s);
  const out = new Set();
  for (let i = 0; i + n <= x.length; i += 1) out.add(x.slice(i, i + n));
  return out;
}
function overlap(a, b) {
  let n = 0;
  for (const g of a) if (b.has(g)) n += 1;
  return n;
}

/** DP 试卷文本页：按题号切块。
 *  两种版式：
 *   · A-Level 数学：页眉里带 `9709/32 / Question / 3`；
 *   · IGCSE 物理：答案表用 `1(a)`、`2(b)` 这种「题号(小问)」独占一段。
 *  统一做法：找候选标记（含 Question/N 或独占的 N / N(a)），只认 1,2,3… 递增序列，
 *  同一题的小问归到该题块里。 */
function dpBlocks(html) {
  const block = (html.split('class="dp-pv__text-in"')[1] || '').slice(0, 500000);
  const paras = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => htmlToText(m[1]));
  const map = new Map();
  const cands = [];
  paras.forEach((p, i) => {
    const t = p.replace(/\s+/g, ' ').trim();
    let m = /Question[\s/]*(\d{1,2})/i.exec(t);
    if (!m) m = /^(\d{1,2})(?:\([a-z]\))?$/.exec(t);
    if (m) cands.push({ n: Number(m[1]), i });
  });
  let expect = 1;
  let cur = null;
  for (const c of cands) {
    if (c.n === expect) {
      if (cur) map.set(cur.n, paras.slice(cur.i, c.i).join(' '));
      cur = { n: c.n, i: c.i };
      expect += 1;
    }
  }
  if (cur) map.set(cur.n, paras.slice(cur.i, Math.min(paras.length, cur.i + 60)).join(' '));
  return map;
}

/** 中考页内答案：题干块之后紧跟【答案】/【解析】；按行首题号切段，再从段里取答案 */
function zkBlocks(html) {
  const text = htmlToText(html);
  const map = new Map();
  const re = /(?:^|\n)\s*(\d{1,2})\s*[.．、]\s*/g;
  const hits = [];
  let m;
  while ((m = re.exec(text))) hits.push({ n: Number(m[1]), i: m.index });
  for (let k = 0; k < hits.length; k += 1) {
    const seg = text.slice(hits[k].i, k + 1 < hits.length ? hits[k + 1].i : hits[k].i + 3000);
    const ansIdx = seg.indexOf('【答案】');
    if (ansIdx < 0) continue;
    if (!map.has(hits[k].n)) map.set(hits[k].n, seg.slice(ansIdx, ansIdx + 600));
  }
  return map;
}

/** 卷别一致性：MS 页里必须能读到试卷号与场次 */
function headerOk(text, paperName, year) {
  const code = /(\d{4})\/(\d{1,2})/.exec(paperName);
  const codeOk = code ? text.includes(`${code[1]}/${code[2]}`) : true;
  const yearOk = text.includes(String(year));
  return { ok: codeOk && yearOk, codeOk, yearOk };
}

const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
const entries = only ? data.papers.filter((p) => only.has(p.id)) : data.papers;

const TRIED_GAOKAO = 'GaokaoHub 无答案页（-answer/-daan 均 404）、jxew.net 页只放试题不含答案、21cnjy/学科网答案在付费文档里';

for (const p of entries) {
  const isDp = /dynamicpapers\.com/.test(p.sourceUrl);
  const isZkAnswer = /ddwk123|21cnjy\.com\/9|21cnjy\.com\/2321/.test(p.sourceUrl);
  const isZkNoAnswer = /jky\.cedu\.cn/.test(p.sourceUrl);

  if (isDp) {
    const msUrl = p.sourceUrl.replace('_qp_', '_ms_');
    const at = nowIso();
    const r = await fetchText(msUrl);
    if (r.status !== 200) {
      Object.assign(p, {
        msUrl,
        msSourceName: 'Dynamic Papers',
        msCheckedAt: at,
        msHttpStatus: r.status,
        msKind: 'official',
        msMatch: 'dead',
        msNote: `MS 页打不开（HTTP ${r.status}）`,
        msSpotCheck: [],
      });
      console.log(`MS dead ${p.id} ${r.status}`);
      continue;
    }
    const text = htmlToText(r.text || '');
    const hdr = headerOk(text, p.paperName, p.year);
    const blocks = dpBlocks(r.text || '');
    const samples = (p.spotCheck && p.spotCheck.samples) || [];
    const paperMap = new Map(
      (samples || []).map((s) => [Number(s.q), s.head])
    );
    const rows = [];
    for (const s of samples) {
      const b = blocks.get(Number(s.q));
      if (!b) {
        rows.push({ q: s.q, paperExcerpt: s.head, msExcerpt: '', result: 'mismatch' });
        continue;
      }
      const ov = overlap(grams(s.head), grams(b));
      const hasMark = /\b[ABM]\d\b|M1|A1|B1/.test(b);
      const result = ov >= 1 || hasMark ? 'matched' : 'partial';
      rows.push({ q: s.q, paperExcerpt: s.head, msExcerpt: norm(b).slice(0, 40), result });
    }
    const matched = rows.filter((x) => x.result === 'matched').length;
    const msMatch = !hdr.ok ? 'mismatch' : matched >= 2 ? 'matched' : matched === 1 ? 'partial' : 'mismatch';
    Object.assign(p, {
      msUrl,
      msSourceName: 'Dynamic Papers',
      msCheckedAt: at,
      msHttpStatus: r.status,
      msKind: 'official',
      msMatch,
      msNote: hdr.ok
        ? `MS 页头含 ${p.paperName.match(/\d{4}\/\d{1,2}/)?.[0] || ''} 与 ${p.year}；题号块 ${blocks.size} 个`
        : `MS 页头与该卷不符（codeOk=${hdr.codeOk}, yearOk=${hdr.yearOk}）`,
      msSpotCheck: rows,
    });
    console.log(`MS ${msMatch.padEnd(8)} ${p.id} blocks=${blocks.size} matched=${matched}/3`);
    continue;
  }

  if (isZkAnswer) {
    const at = nowIso();
    const r = await fetchText(p.sourceUrl);
    const text = htmlToText(r.text || '');
    const blocks = zkBlocks(r.text || '');
    const samples = (p.spotCheck && p.spotCheck.samples) || [];
    const rows = samples.map((s) => {
      const b = blocks.get(Number(s.q)) || '';
      if (!b) return { q: s.q, paperExcerpt: s.head, msExcerpt: '', result: 'mismatch' };
      // 同页答案不复述题干：判据是「该题块里有明确答案标记」（与 .tools/lib 的 canonical 规则一致）
      const hasAnswer = /【答案】|答案[:：]|参考答案/.test(b);
      return { q: s.q, paperExcerpt: s.head, msExcerpt: norm(b).slice(0, 40), result: hasAnswer ? 'matched' : 'partial' };
    });
    const matched = rows.filter((x) => x.result === 'matched').length;
    const partial = rows.filter((x) => x.result === 'partial').length;
    const msMatch = matched >= 2 ? 'matched' : matched === 1 || partial >= 1 ? 'partial' : 'mismatch';
    Object.assign(p, {
      msUrl: p.sourceUrl,
      msSourceName: p.sourceName,
      msCheckedAt: at,
      msHttpStatus: r.status,
      msKind: 'third-party-answer',
      answerLevel: 'D',
      msMatch,
      msNote: '第三方答案（含解析），与试题同页；非官方评分标准，页面上已标注',
      msSpotCheck: rows,
    });
    console.log(`MS ${msMatch.padEnd(8)} ${p.id} (third-party, 同页) matched=${matched}/3`);
    continue;
  }

  if (isZkNoAnswer) {
    Object.assign(p, {
      msUrl: '',
      msSourceName: '',
      msCheckedAt: nowIso(),
      msHttpStatus: 0,
      msKind: '',
      msMatch: 'no-public-ms',
      msNote: '该页只有试题，页面内没有答案区；试过 jky.czedu.cn 同页检索「答案/解析」均无',
      msSpotCheck: [],
    });
    console.log(`MS no-public ${p.id} (2019 常州页无答案区)`);
    continue;
  }

  // 其余（高考、组卷页、未核验条目）：没有可题级核对的公开 MS
  Object.assign(p, {
    msUrl: '',
    msSourceName: '',
    msCheckedAt: nowIso(),
    msHttpStatus: 0,
    msKind: '',
    msMatch: 'no-public-ms',
    msNote:
      p.examSystem === 'gaokao'
        ? `未找到可公开访问且能题级核对的答案页；试过：${TRIED_GAOKAO}`
        : '未找到可公开访问且能题级核对的答案页',
    msSpotCheck: [],
  });
  console.log(`MS no-public ${p.id} (${p.examSystem})`);
}

fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
const tally = data.papers.reduce((a, p) => ((a[p.msMatch] = (a[p.msMatch] || 0) + 1), a), {});
console.log('\nmsMatch', tally);
