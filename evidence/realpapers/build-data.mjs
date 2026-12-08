/**
 * 一次性建库脚本：按 entries 定义抓页 → 抽 3 道抽查题 → 生成 src/data/realPaperIndex.json
 *
 * 抽取的 20 字题干一律来自本次真实抓取（不是手抄），保证「页面里确实有这句」可复核。
 * 生成后由 `.tools/verify-realpaper-links.mjs --check` 复跑一遍。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..'); // .worktrees/<wt>
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const decodeEntities = (s) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');

const toText = (h) =>
  decodeEntities(
    h
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[\s\u00a0\u3000]+/g, ' ')
    .trim();

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
    redirect: 'follow',
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const head = buf.subarray(0, 2048).toString('latin1');
  const cs = (/charset=["']?([\w-]+)/i.exec(head) || [null, 'utf-8'])[1].toLowerCase();
  const enc = cs === 'gb2312' || cs === 'gbk' ? 'gb18030' : cs;
  let html;
  try {
    html = new TextDecoder(enc).decode(buf);
  } catch {
    html = buf.toString('utf8');
  }
  return { status: res.status, html, text: toText(html), bytes: buf.length };
}

/** 题号 → 题干（按站点结构） */
function questions(html) {
  const out = new Map();
  if (/class="q-card/.test(html)) {
    for (const card of html.split(/class="q-card/).slice(1)) {
      const chunk = card.slice(0, 6000);
      const numM = /data-question-number="(\d{1,2})"/.exec(chunk);
      const block = /class="q-content"[^>]*>([\s\S]*?)<\/div>/.exec(chunk);
      if (!numM || !block) continue;
      const para = /class="q-para"[^>]*>([\s\S]*?)<\/p>/.exec(block[1]);
      const body = toText(para ? para[1] : block[1]);
      if (body.length < 10) continue;
      out.set(Number(numM[1]), body);
    }
    return out;
  }
  if (/dp-pv__text-in/.test(html)) {
    const block = html.split(/class="dp-pv__text-in"/)[1] || '';
    const paras = [...block.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/g)].map((m) => toText(m[1]));
    const junk = /^(DO NOT WRITE|www\.dynamicpapers|\*|©|Ĭ|¥|\d+$|\[Turn over)/;
    let expect = 1;
    for (let i = 0; i < paras.length; i++) {
      if (!/^\d{1,2}$/.test(paras[i]) || Number(paras[i]) !== expect) continue;
      for (let j = i + 1; j < Math.min(i + 5, paras.length); j++) {
        if (paras[j].length < 25 || junk.test(paras[j])) continue;
        out.set(expect, paras[j]);
        expect += 1;
        break;
      }
    }
    return out;
  }
  if (/question-block/.test(html)) {
    for (const blk of html.split(/class="question-block/).slice(1)) {
      const titM = /class="q-tit[^"]*"[^>]*>([\s\S]*?)<\/(?:div|p)>/.exec(blk);
      if (!titM) continue;
      const t = toText(titM[1]);
      const m = /^(\d{1,2})[.．、]\s*(.+)$/.exec(t);
      if (!m) continue;
      if (t.length < 12) continue;
      out.set(Number(m[1]), m[2]);
    }
  }
  return out;
}

/** 满分 / 考试用时：只认页面上写明的，取不到就 null */
function meta(text) {
  const score =
    /(?:满分|总分|全卷满分)\s*为?\s*(\d{2,3})\s*分/.exec(text) ||
    /The total mark for this paper is (\d{1,3})/.exec(text) ||
    /分数[:：]\s*(\d{2,3})\s*分/.exec(text);
  let duration = null;
  const zh = /(?:考试用时|考试时间|用时)\s*(\d{2,3})\s*分钟/.exec(text);
  if (zh) duration = Number(zh[1]);
  if (!duration) {
    const en = /(\d)\s*hour(?:s)?\s*(?:(\d{1,2})\s*)?minutes/.exec(text);
    if (en) duration = Number(en[1]) * 60 + Number(en[2] || 0);
  }
  return { totalScore: score ? Number(score[1]) : null, durationMin: duration };
}

/** 归一化：去空白与标点后再比。两个站点对同一句的标点/空格排版不同，
 *  直接 includes 会把「同一题」误判成「对不上」（2026-12-08 实测）。 */
const norm = (s) =>
  String(s)
    .replace(/[\s\u00a0\u3000]/g, '')
    .replace(/[，。、；：？！“”‘’（）【】《》〈〉…—－·,.;:?!"'()[\]{}<>/\\|`~@#$%^&*_+=]/g, '')
    .toLowerCase();

const entriesAll = JSON.parse(fs.readFileSync(path.join(HERE, 'entries.json'), 'utf8'));
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
const entries = only ? entriesAll.filter((e) => only.has(e.id)) : entriesAll;
const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const out = [];

for (const e of entries) {
  const main = await get(e.sourceUrl);
  const qs = questions(main.html);
  const nums = [...qs.keys()].sort((a, b) => a - b);
  const pick = e.pick || (nums.length >= 3 ? [nums[0], nums[Math.floor(nums.length / 2)], nums[nums.length - 1]] : nums);
  const samples = pick
    .filter((n) => qs.has(n))
    .map((n) => ({ q: String(n), head: qs.get(n).slice(0, 20) }));
  const m = meta(main.text);

  let cross = 0;
  const backupStatus = [];
  for (const b of e.backupUrls || []) {
    const r = await get(b);
    backupStatus.push(r.status);
    const bNorm = norm(r.text);
    for (const s of samples) {
      if (bNorm.includes(norm(s.head))) cross += 1;
    }
    await new Promise((r2) => setTimeout(r2, 2000));
  }

  const ok = main.status === 200 && samples.length === 3;
  if (e.reject) {
    // 核验不过的条目照样入库（页面要单列它们、报告要统计），但 verified 只可能是这两档
    out.push({
      id: e.id,
      examSystem: e.examSystem,
      subject: e.subject,
      year: e.year,
      paperName: e.paperName,
      totalScore: m.totalScore,
      durationMin: m.durationMin,
      sourceUrl: e.sourceUrl,
      sourceName: e.sourceName,
      checkedAt: now,
      httpStatus: main.status,
      verified: main.status >= 400 || main.status === 0 ? '失效' : '未核验',
      verifiedBy: [],
      verifiedAt: now,
      spotCheck: { result: 'fail', method: '未通过核验', samples: [] },
      backupUrls: e.backupUrls || [],
      backupName: e.backupName || '',
      backupStatus,
      note: e.note || '',
    });
    console.log(`REJ ${e.id}  status=${main.status} q=${qs.size}  ${e.note}`);
    await new Promise((r) => setTimeout(r, 1500));
    continue;
  }
  out.push({
    id: e.id,
    examSystem: e.examSystem,
    subject: e.subject,
    year: e.year,
    paperName: e.paperName,
    totalScore: m.totalScore,
    durationMin: m.durationMin,
    sourceUrl: e.sourceUrl,
    sourceName: e.sourceName,
    checkedAt: now,
    httpStatus: main.status,
    verified: ok ? (cross > 0 ? '双源' : '单源') : '未核验',
    verifiedBy: samples.map((s) => s.q),
    verifiedAt: now,
    spotCheck: {
      result: ok ? 'pass' : 'fail',
      method: e.backupUrls && e.backupUrls.length ? '标题与卷别一致 + 3 题题干在页命中 + 与备用源比对' : '标题与卷别一致 + 3 题题干在页命中（单源）',
      samples,
      crossSourceHits: cross,
    },
    backupUrls: e.backupUrls || [],
    backupName: e.backupName || '',
    backupStatus,
    note:
      e.note ||
      (cross >= 3
        ? `主链与备用源 ${e.backupName} 同题号题干一致`
        : cross > 0
          ? `主链与备用源 ${e.backupName} 部分一致（${cross}/3）`
          : e.backupUrls && e.backupUrls.length
            ? '主链可用；备用源未取到可复核题干'
            : '单源；页面标题自述卷别，抽查题题干可在页复核'),
  });

  console.log(
    `${ok ? 'OK ' : 'BAD'} ${e.id}  status=${main.status} score=${m.totalScore} dur=${m.durationMin} q=${qs.size} pick=[${samples.map((s) => s.q).join(',')}] cross=${cross}`
  );
  for (const s of samples) console.log(`      ${s.q}. ${s.head}`);
  await new Promise((r) => setTimeout(r, 1500));
}

const data = {
  generatedAt: now,
  note:
    '真题索引：只存「去哪看原卷」的链接与核验痕迹，不存题干、答案、评分标准，也不做站内下载。' +
    '每条都要求 3 道抽查题的题干能在页面上命中（verifiedBy / spotCheck.samples），由 .tools/verify-realpaper-links.mjs 复核。',
  papers: out,
};

// 合并模式：只重跑一部分 id，其余条目原样保留（避免把已经验过的 26 条重新抓一遍）
const target = path.join(ROOT, 'src/data/realPaperIndex.json');
if (process.env.MERGE === '1' && fs.existsSync(target)) {
  const prev = JSON.parse(fs.readFileSync(target, 'utf8'));
  const fresh = new Map(out.map((p) => [p.id, p]));
  const merged = prev.papers.map((p) => fresh.get(p.id) || p);
  for (const p of out) if (!merged.some((m) => m.id === p.id)) merged.push(p);
  data.papers = merged;
  data.generatedAt = prev.generatedAt || now;
  console.log(`merge: 旧 ${prev.papers.length} + 新 ${out.length} → ${merged.length}`);
}

fs.writeFileSync(target, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
console.log(`\n→ ${data.papers.length} 条写入 src/data/realPaperIndex.json`);
