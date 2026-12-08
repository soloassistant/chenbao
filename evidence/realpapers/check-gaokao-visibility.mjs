/**
 * 用户复核第 3 条：高考页是否「需登录才能看到整卷题干」。
 * 做法：逐条抓 GaokaoHub 页面，读页面自述「当前已收录 N 题」「答案 N/N 登录可看」，
 * 再核对 3 个样本题的题干是否真的出现在无登录 HTML 文本里。
 *   · 样本题干都在 → 题干公开（答案登录可看 ≠ 题干要登录），条目不动；
 *   · 样本题干不在 → 降级为未核验，note 写「需登录」。
 * 同时把「中考 msUrl 与 paperUrl 相同」的条目标成 same-page-answer。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, norm } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, '../../src/data/realPaperIndex.json');
const data = JSON.parse(fs.readFileSync(DATA, 'utf8'));
const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

// ---- 中考：同页答案
let zkSame = 0;
for (const p of data.papers) {
  if (p.examSystem !== 'zhongkao') continue;
  if (p.msUrl && p.msUrl === p.sourceUrl) {
    p.msKind = 'same-page-answer';
    p.answerLevel = 'D';
    p.msNote = '同页含答案（第三方，与试题同一页面）；不是独立评分标准';
    zkSame += 1;
  }
}
console.log('中考同页答案条目', zkSame);

// ---- 高考：逐条核对无登录可见性
const gk = data.papers.filter((p) => p.examSystem === 'gaokao');
const out = [];
const queue = [...gk];
async function worker() {
  while (queue.length) {
    const p = queue.shift();
    const r = await fetchText(p.sourceUrl);
    const text = htmlToText(r.text || '');
    const claimed = Number((/当前已收录\s*(\d+)\s*题/.exec(text) || [])[1] || 0);
    const loginAnswers = /答案\s*\d+\/\d+\s*登录可看/.test(text);
    const samples = (p.spotCheck && p.spotCheck.samples) || [];
    const visible = samples.filter((s) => norm(text).includes(norm(s.head))).length;
    const partial = /部分收录/.test(text);
    const ok = r.status === 200 && visible === samples.length && samples.length === 3;
    out.push({
      id: p.id,
      url: p.sourceUrl,
      status: r.status,
      claimed,
      loginAnswers,
      partial,
      qCount: p.qCount || 0,
      samplesVisible: visible,
      ok,
      at: nowIso(),
    });
    if (!ok) {
      p.verified = '未核验';
      p.verifiedAt = null;
      p.spotCheck = { ...(p.spotCheck || {}), result: 'fail', lastRun: { at: nowIso(), hit: visible, total: samples.length, verdict: 'login-gated' } };
      p.note = `未登录看不到全部抽查题干（可见 ${visible}/${samples.length}，页面自述收录 ${claimed} 题）→ 判需登录/不可公开核验`;
    } else if (partial) {
      p.note = `页面自述「部分收录（非完整试卷）」，已收录 ${claimed} 题；抽查题均在无登录页面可见`;
    } else {
      p.note = `无登录可见题目 ${claimed || p.qCount} 题；答案需登录（${loginAnswers ? '页面标注登录可看' : '未标注'}），题干不受影响`;
    }
    await new Promise((x) => setTimeout(x, 400));
  }
}
await Promise.all(Array.from({ length: 5 }, () => worker()));
fs.writeFileSync(path.join(HERE, 'gaokao-login-check.json'), JSON.stringify({ generatedAt: nowIso(), results: out }, null, 2), 'utf8');
fs.writeFileSync(DATA, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
const bad = out.filter((o) => !o.ok);
console.log(`高考 ${out.length} 条：无登录可见 ${out.length - bad.length}，判需登录/不可核验 ${bad.length}`);
for (const b of bad.slice(0, 10)) console.log('  -', b.id, b.samplesVisible, '/3 claimed', b.claimed);
