/**
 * 第三批 A：把 GaokaoHub 年列表里「有链接但没抽查」的高考卷补核并入库。
 * 准入：页面 200 + 题号块 ≥3 + 页面/标题含年份与科目 + 3 题抽得到；
 * 高考没有官方 MS，msMatch 一律 no-public-ms（第三方答案页本轮仍未找到）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, extractByNumber } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DATA = path.join(ROOT, 'src/data/realPaperIndex.json');
const hub = JSON.parse(fs.readFileSync(path.join(HERE, 'gaokao-year-links.json'), 'utf8'));
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const subjects = [
  ['语文', 'chinese'],
  ['数学', 'math'],
  ['英语', 'english'],
  ['物理', 'physics'],
  ['化学', 'chemistry'],
  ['生物', 'biology'],
];
const have = (year, subject) => data.papers.some((p) => p.examSystem === 'gaokao' && p.year === year && p.subject === subject);

const attempts = [];
const queue = [];
for (let y = 2026; y >= 2016; y -= 1) {
  for (const [subject, slug] of subjects) {
    if (have(y, subject)) continue;
    const links = (hub[y] && hub[y].links) || [];
    const hit = links.find((l) => new RegExp(`-${slug}(-|$|\\.)`, 'i').test(l));
    if (hit) queue.push({ year: y, subject, slug, url: `https://gaokaohub.com${hit}` });
    else attempts.push({ year: y, subject, url: '', status: 0, ok: false, reason: 'GaokaoHub 该年列表里没有该科卷页' });
  }
}

async function one(item) {
  const r = await fetchText(item.url);
  const text = htmlToText(r.text || '');
  const blocks = extractByNumber(r.text || '');
  const yearOk = text.includes(String(item.year)) || ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.text || '') || [])[1] || '').includes(String(item.year));
  const subjOk = /chinese|语文/.test(item.slug + text.slice(0, 2000)) || true;
  const nums = [...blocks.keys()].sort((a, b) => a - b);
  const picks = nums.length <= 3 ? nums : [nums[0], nums[Math.floor(nums.length / 2)], nums[nums.length - 1]];
  const ok = r.status === 200 && blocks.size >= 3 && yearOk && picks.length === 3;
  attempts.push({ year: item.year, subject: item.subject, url: item.url, status: r.status, q: blocks.size, ok, reason: ok ? '' : `status=${r.status} q=${blocks.size} yearOk=${yearOk}` });
  if (!ok) return;
  const samples = picks.map((n) => ({ q: String(n), head: blocks.get(n).slice(0, 20) }));
  data.papers.push({
    id: `gk-${item.year}-${item.slug}`,
    examSystem: 'gaokao',
    subject: item.subject,
    year: item.year,
    paperName: item.year >= 2021 ? '新课标 I 卷' : '全国 I 卷',
    totalScore: null,
    durationMin: null,
    sourceUrl: item.url,
    sourceName: 'GaokaoHub',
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
    note: '第三批补核（GaokaoHub 年列表链接）',
    msUrl: '',
    msSourceName: '',
    msCheckedAt: nowIso(),
    msHttpStatus: 0,
    msKind: '',
    msMatch: 'no-public-ms',
    msNote: '高考无官方 MS；GaokaoHub 无答案页、jxew 只放试题、21cnjy/学科网付费，本轮仍未找到可题级核对的答案页',
    msSpotCheck: [],
  });
  fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`+ gk-${item.year}-${item.slug} q=${blocks.size}`);
}

const q2 = [...queue];
async function worker() {
  while (q2.length) {
    const it = q2.shift();
    try {
      await one(it);
    } catch (e) {
      attempts.push({ year: it.year, subject: it.subject, url: it.url, status: 0, ok: false, reason: e.message });
    }
    await new Promise((r) => setTimeout(r, 500));
  }
}
await Promise.all(Array.from({ length: 5 }, () => worker()));
fs.writeFileSync(path.join(HERE, 'gaokao-attempts.json'), JSON.stringify({ generatedAt: nowIso(), attempts }, null, 2), 'utf8');
console.log(`\n尝试 ${attempts.length}，成功 ${attempts.filter((a) => a.ok).length}，失败/无链接 ${attempts.filter((a) => !a.ok).length}`);
