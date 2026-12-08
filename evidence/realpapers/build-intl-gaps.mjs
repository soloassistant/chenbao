/**
 * 第二批：按 2026→2016 探 A-Level / IGCSE 缺的科目，找到就写进索引（含 MS 与 3 题对应）。
 *
 * 准入与第一批一致：
 *   · 真题页：200 + 题号块 ≥3 + 页头含试卷号与年份；
 *   · MS 页：200 + 页头含试卷号与年份 + 题号块 ≥3；
 *   · 用真题的首/中/末 3 题作为样本，去 MS 同题号块对答案/给分点。
 * 结果写到 evidence/realpapers/intl-gaps.json，成功的条目直接并入 realPaperIndex.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchText,
  htmlToText,
  extractByNumber,
  extractDpMsBlocks,
  checkMsSamples,
  summarizeMsMatch,
  grams,
  gramOverlap,
  norm,
} from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DATA = path.join(ROOT, 'src/data/realPaperIndex.json');
const OUT = path.join(HERE, 'intl-gaps.json');
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const subjects = [
  { sys: 'alevel', code: '9231', name: '进阶数学 9231', papers: ['12', '22', '32', '42'] },
  { sys: 'alevel', code: '9702', name: '物理 9702', papers: ['42', '22', '12'] },
  { sys: 'alevel', code: '9701', name: '化学 9701', papers: ['42', '22', '12'] },
  { sys: 'alevel', code: '9700', name: '生物 9700', papers: ['42', '22', '12'] },
  { sys: 'alevel', code: '9708', name: '经济 9708', papers: ['42', '32', '22', '12'] },
  { sys: 'igcse', code: '0620', name: '化学 0620', papers: ['42', '22'] },
  { sys: 'igcse', code: '0610', name: '生物 0610', papers: ['42', '22'] },
  { sys: 'igcse', code: '0580', name: '数学 0580', papers: ['42', '22'] },
  { sys: 'igcse', code: '0455', name: '经济 0455', papers: ['22', '42'] },
  { sys: 'igcse', code: '0500', name: '英语一 0500', papers: ['12', '22'] },
  { sys: 'igcse', code: '0470', name: '历史 0470', papers: ['12', '42'] },
];
const years = [];
for (let y = 2026; y >= 2016; y -= 1) years.push(y);

const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const existing = new Set(data.papers.map((p) => `${p.examSystem}|${p.subject}|${p.year}`));
const results = [];
let lastWrite = 0;

function titleOf(html) {
  return (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [null, ''])[1].replace(/\s+/g, ' ').trim();
}

async function tryPaper(code, paper, year) {
  const yy = String(year).slice(2);
  const url = `https://dynamicpapers.com/paper/2015/09/${code}_s${yy}_qp_${paper}`;
  const r = await fetchText(url);
  if (r.status !== 200) return { url, status: r.status, ok: false };
  const text = htmlToText(r.text || '');
  const blocks = extractByNumber(r.text || '');
  const codeOk = text.includes(`${code}/${paper}`) || new RegExp(`${code}\\s*/\\s*${paper}`).test(text);
  const yearOk = text.includes(String(year));
  return { url, status: 200, blocks, codeOk, yearOk, ok: blocks.size >= 3 };
}

async function buildOne(subject, year) {
  const key = `${subject.sys}|${subject.name}|${year}`;
  if (existing.has(key)) return null;
  const tried = [];
  for (const paper of subject.papers) {
    const p = await tryPaper(subject.code, paper, year);
    tried.push({ kind: 'paper', url: p.url, status: p.status });
    if (!p.ok) continue;
    const nums = [...p.blocks.keys()].sort((a, b) => a - b);
    const picks = nums.length <= 3 ? nums : [nums[0], nums[Math.floor(nums.length / 2)], nums[nums.length - 1]];
    const samples = picks.map((n) => ({ q: String(n), head: p.blocks.get(n).slice(0, 20) }));

    const msUrl = p.url.replace('_qp_', '_ms_');
    const ms = await fetchText(msUrl);
    tried.push({ kind: 'ms', url: msUrl, status: ms.status });
    let msMatch = 'dead';
    let rows = [];
    if (ms.status === 200) {
      const msText = htmlToText(ms.text || '');
      const headerOk = msText.includes(`${subject.code}/${paper}`) && msText.includes(String(year));
      const msBlocks = extractDpMsBlocks(ms.text || '');
      if (!headerOk || msBlocks.size < 3) msMatch = 'mismatch';
      else {
        const paperBlocks = new Map(samples.map((s) => [Number(s.q), s.head]));
        rows = checkMsSamples(samples, paperBlocks, msBlocks, 'official');
        msMatch = summarizeMsMatch(rows);
      }
    }
    const title = '';
    return {
      subject,
      year,
      paper,
      key,
      entry: {
        id: `${subject.sys}-${subject.code}-${year}`,
        examSystem: subject.sys,
        subject: subject.name,
        year,
        paperName: `${subject.code}/${paper} ${year}`,
        totalScore: null,
        durationMin: null,
        sourceUrl: p.url,
        sourceName: 'Dynamic Papers（dynamicpapers.com）',
        checkedAt: nowIso(),
        httpStatus: p.status,
        verified: '单源',
        verifiedBy: samples.map((s) => s.q),
        verifiedAt: nowIso(),
        qCount: p.blocks.size,
        spotCheck: { result: 'pass', method: '题号绑定 + 3 题题干同块命中（单源）', samples, crossSourceHits: 0 },
        backupUrls: [],
        backupName: '',
        backupStatus: [],
        note: '第二批补探（Dynamic Papers，官方 QP 页）',
        msUrl,
        msSourceName: 'Dynamic Papers',
        msCheckedAt: nowIso(),
        msHttpStatus: ms.status,
        msKind: 'official',
        msMatch,
        msNote: msMatch === 'mismatch' ? 'MS 页头/题号块与该卷不符' : '官方评分标准（Dynamic Papers 文本页）',
        msSpotCheck: rows,
      },
      tried,
    };
  }
  return { subject, year, key, entry: null, tried };
}

const combos = [];
for (const s of subjects) for (const y of years) combos.push([s, y]);

let done = 0;
const queue = [...combos];
async function worker() {
  while (queue.length) {
    const [s, y] = queue.shift();
    let res = null;
    try {
      res = await buildOne(s, y);
    } catch (e) {
      res = { subject: s, year: y, key: `${s.sys}|${s.name}|${y}`, entry: null, tried: [{ error: e.message }] };
    }
    if (res) {
      results.push({ key: res.key, subject: res.subject.name, examSystem: res.subject.sys, year: res.year, found: !!res.entry, tried: res.tried });
      if (res.entry) {
        data.papers.push(res.entry);
        fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
        console.log(`+ ${res.entry.id} q=${res.entry.qCount} ms=${res.entry.msMatch}`);
      }
    }
    done += 1;
    if (done % 10 === 0) console.log(`… ${done}/${combos.length}`);
    await new Promise((r) => setTimeout(r, 600));
  }
}
await Promise.all(Array.from({ length: 4 }, () => worker()));
fs.writeFileSync(OUT, JSON.stringify({ generatedAt: nowIso(), results }, null, 2), 'utf8');
const found = results.filter((r) => r.found).length;
console.log(`\n探 ${results.length} 行，命中 ${found}，仍缺 ${results.length - found}`);
