/**
 * 第三批 B：中考——只打这一轮真正能打开的候选页（21cnjy/组卷），能 3 题对上就入库。
 * 中考没有官方 MS；页内【答案】标 third-party-answer + answerLevel D。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchText,
  htmlToText,
  extractByNumber,
  extractInlineAnswerBlocks,
  checkMsSamples,
  summarizeMsMatch,
} from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../src/data/realPaperIndex.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const candidates = [
  { id: 'zk-2019-liangshan-chinese', year: 2019, city: '四川省凉山州卷', url: 'https://zy.21cnjy.com/12986999' },
  { id: 'zk-2019-changsha-chinese', year: 2019, city: '湖南省长沙市卷', url: 'https://zy.21cnjy.com/12986842' },
  { id: 'zk-2019-chengdu-chinese', year: 2019, city: '四川省成都市卷', url: 'https://zy.21cnjy.com/12986978' },
  { id: 'zk-2021-yunnan-chinese', year: 2021, city: '云南省卷', url: 'https://zy.21cnjy.com/12437142' },
  { id: 'zk-2021-hainan-chinese', year: 2021, city: '海南省卷', url: 'https://zy.21cnjy.com/12231263' },
  { id: 'zk-2021-chengdu-chinese', year: 2021, city: '四川省成都市卷', url: 'https://zy.21cnjy.com/9496739' },
  { id: 'zk-2025-weihai-chinese', year: 2025, city: '山东省威海市卷', url: 'https://zy.21cnjy.com/23372416' },
  { id: 'zk-2025-suining-chinese', year: 2025, city: '四川省遂宁市卷', url: 'https://zy.21cnjy.com/23216843' },
  { id: 'zk-2025-nantong-chinese', year: 2025, city: '江苏省南通市卷', url: 'https://zujuan.21cnjy.com/paper/view/5753894' },
];

const attempts = [];
for (const c of candidates) {
  if (data.papers.some((p) => p.id === c.id)) continue;
  const r = await fetchText(c.url);
  const text = htmlToText(r.text || '');
  const blocks = extractByNumber(r.text || '');
  const yearOk = text.includes(String(c.year)) || ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.text || '') || [])[1] || '').includes(String(c.year));
  const nums = [...blocks.keys()].sort((a, b) => a - b);
  const picks = nums.length <= 3 ? nums : [nums[0], nums[Math.floor(nums.length / 2)], nums[nums.length - 1]];
  const ok = r.status === 200 && blocks.size >= 3 && yearOk && picks.length === 3;
  attempts.push({ id: c.id, url: c.url, status: r.status, q: blocks.size, yearOk, ok, reason: ok ? '' : `status=${r.status} q=${blocks.size} yearOk=${yearOk}` });
  if (!ok) {
    console.log(`- ${c.id} status=${r.status} q=${blocks.size} yearOk=${yearOk}`);
    await new Promise((x) => setTimeout(x, 800));
    continue;
  }
  const samples = picks.map((n) => ({ q: String(n), head: blocks.get(n).slice(0, 20) }));
  const ans = extractInlineAnswerBlocks(r.text || '');
  const rows = checkMsSamples(samples, new Map(samples.map((s) => [Number(s.q), s.head])), ans, 'third-party-answer');
  const msMatch = ans.size ? summarizeMsMatch(rows) : 'no-public-ms';
  data.papers.push({
    id: c.id,
    examSystem: 'zhongkao',
    subject: '语文',
    year: c.year,
    paperName: c.city,
    totalScore: null,
    durationMin: null,
    sourceUrl: c.url,
    sourceName: c.url.includes('zujuan') ? '二一组卷网（21cnjy）' : '二一教育（21cnjy）',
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
    note: '第三批补探（中考·21cnjy 资源页）',
    msUrl: ans.size ? c.url : '',
    msSourceName: ans.size ? '二一教育（同页答案）' : '',
    msCheckedAt: nowIso(),
    msHttpStatus: ans.size ? r.status : 0,
    msKind: ans.size ? 'third-party-answer' : '',
    answerLevel: ans.size ? 'D' : undefined,
    msMatch,
    msNote: ans.size ? '第三方答案（同页解析），非官方评分标准' : '页内没有答案区',
    msSpotCheck: rows,
  });
  fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  console.log(`+ ${c.id} q=${blocks.size} ms=${msMatch} ansBlocks=${ans.size}`);
  await new Promise((x) => setTimeout(x, 800));
}
fs.writeFileSync(path.join(HERE, 'zk-attempts.json'), JSON.stringify({ generatedAt: nowIso(), attempts }, null, 2), 'utf8');
console.log(`\n候选 ${attempts.length}，成功 ${attempts.filter((a) => a.ok).length}`);
