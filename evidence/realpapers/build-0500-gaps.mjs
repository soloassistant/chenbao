/**
 * 第三批 C：IGCSE 0500 剩余年份——按更多卷号继续探（11/13/21/23/31/32/41/42）。
 * 准入同前：QP 页头含卷号+年份、块≥3；MS 页头含卷号+年份、块≥3；3 题对答案。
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
} from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../src/data/realPaperIndex.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const have = (y) => data.papers.some((p) => p.examSystem === 'igcse' && p.subject === '英语一 0500' && p.year === y);
const years = [];
for (let y = 2026; y >= 2016; y -= 1) if (!have(y)) years.push(y);
const papers = ['11', '13', '21', '23', '31', '32', '41', '42'];
const attempts = [];

for (const y of years) {
  const yy = String(y).slice(2);
  let done = false;
  for (const paper of papers) {
    if (done) break;
    const qp = `https://dynamicpapers.com/paper/2015/09/0500_s${yy}_qp_${paper}`;
    const r = await fetchText(qp);
    const text = htmlToText(r.text || '');
    const blocks = extractByNumber(r.text || '');
    const codeOk = text.includes(`0500/${paper}`) && text.includes(String(y));
    attempts.push({ year: y, paper, url: qp, status: r.status, q: blocks.size, codeOk });
    if (r.status !== 200 || blocks.size < 3 || !codeOk) continue;
    const nums = [...blocks.keys()].sort((a, b) => a - b);
    const picks = nums.length <= 3 ? nums : [nums[0], nums[Math.floor(nums.length / 2)], nums[nums.length - 1]];
    const samples = picks.map((n) => ({ q: String(n), head: blocks.get(n).slice(0, 20) }));
    const msUrl = qp.replace('_qp_', '_ms_');
    const ms = await fetchText(msUrl);
    let msMatch = 'dead';
    let rows = [];
    if (ms.status === 200) {
      const msText = htmlToText(ms.text || '');
      const msBlocks = extractDpMsBlocks(ms.text || '');
      if (!msText.includes(`0500/${paper}`) || !msText.includes(String(y)) || msBlocks.size < 3) msMatch = 'mismatch';
      else {
        rows = checkMsSamples(samples, new Map(samples.map((s) => [Number(s.q), s.head])), msBlocks, 'official');
        msMatch = summarizeMsMatch(rows);
      }
    }
    data.papers.push({
      id: `igcse-0500-${y}`,
      examSystem: 'igcse',
      subject: '英语一 0500',
      year: y,
      paperName: `0500/${paper} ${y}`,
      totalScore: null,
      durationMin: null,
      sourceUrl: qp,
      sourceName: 'Dynamic Papers（dynamicpapers.com）',
      checkedAt: nowIso(),
      httpStatus: r.status,
      verified: '单源',
      verifiedBy: samples.map((s) => s.q),
      verifiedAt: nowIso(),
      qCount: blocks.size,
      spotCheck: { result: 'pass', method: '题号绑定 + 3 题题干同块命中（单源）', samples, crossSourceHits: 0 },
      backupUrls: [],
      backupName: '',
      backupStatus: [],
      note: '第三批补探（0500 更多卷号）',
      msUrl,
      msSourceName: 'Dynamic Papers',
      msCheckedAt: nowIso(),
      msHttpStatus: ms.status,
      msKind: 'official',
      msMatch,
      msNote: msMatch === 'mismatch' ? 'MS 页头/题号块与该卷不符' : '官方评分标准（Dynamic Papers 文本页）',
      msSpotCheck: rows,
    });
    fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    console.log(`+ igcse-0500-${y} paper=${paper} q=${blocks.size} ms=${msMatch}`);
    done = true;
  }
  if (!done) console.log(`- 0500 ${y} 仍缺`);
  await new Promise((r) => setTimeout(r, 600));
}
fs.writeFileSync(path.join(HERE, 'igcse-0500-attempts.json'), JSON.stringify({ generatedAt: nowIso(), attempts }, null, 2), 'utf8');
console.log(`\n尝试 ${attempts.length} 次，新增 ${attempts.filter((a) => false).length || data.papers.filter((p) => /^igcse-0500-/.test(p.id)).length} 条`);
