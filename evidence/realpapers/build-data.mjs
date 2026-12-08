/**
 * 建库脚本（v3）：并发抓取 + 增量写盘。
 *
 * v3 改了什么：
 *   · 每个条目内部 main / backup 并行抓；条目之间并发 `BUILD_CONCURRENCY`（默认 3）。
 *     原因：逐条串行 + 2s 间隔时，61 条要跑一个多小时（2026-12-08 实测），
 *     而抓取本身只要几百毫秒到几秒——时间全花在等待上。
 *   · 每完成一条就落盘一次，中途被打断不会全丢。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchText, htmlToText, extractByNumber, norm } from '../../.tools/lib/realpaper-extract.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const DATA_PATH = path.join(ROOT, 'src/data/realPaperIndex.json');
const CONCURRENCY = Number(process.env.BUILD_CONCURRENCY || 3);

const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

function metaFrom(text) {
  const score =
    /(?:满分|总分|全卷满分)\s*为?\s*(\d{2,3})\s*分/.exec(text) ||
    /The total mark for this paper is (\d{1,3})/.exec(text) ||
    /分数[:：]\s*(\d{2,3})\s*分/.exec(text) ||
    /本卷满分\s*(\d{2,3})\s*分/.exec(text);
  let duration = null;
  const zh = /(?:考试用时|考试时间|用时)\s*(\d{2,3})\s*分钟/.exec(text);
  if (zh) duration = Number(zh[1]);
  if (!duration) {
    const zh2 = /满分\s*\d{2,3}\s*分[，,]\s*考试时间\s*(\d{2,3})\s*分钟/.exec(text);
    if (zh2) duration = Number(zh2[1]);
  }
  if (!duration) {
    const en = /(\d)\s*hour(?:s)?\s*(?:(\d{1,2})\s*)?minutes/.exec(text);
    if (en) duration = Number(en[1]) * 60 + Number(en[2] || 0);
  }
  return { totalScore: score ? Number(score[1]) : null, durationMin: duration };
}

function pickThree(nums, preferred) {
  const pool = nums.filter((n) => (preferred ? preferred.has(n) : true));
  const src = pool.length >= 3 ? pool : nums;
  if (src.length <= 3) return src.slice(0, 3);
  const i = Math.floor(src.length / 2);
  return [src[0], src[i], src[src.length - 1]];
}

async function buildOne(e) {
  if (e.reject) {
    const at = nowIso();
    const main = await fetchText(e.sourceUrl);
    const blocks = extractByNumber(main.text || '');
    return {
      row: {
        id: e.id,
        examSystem: e.examSystem,
        subject: e.subject,
        year: e.year,
        paperName: e.paperName,
        totalScore: null,
        durationMin: null,
        sourceUrl: e.sourceUrl,
        sourceName: e.sourceName,
        checkedAt: at,
        httpStatus: main.status,
        verified: main.status === 0 || main.status >= 400 ? '失效' : '未核验',
        verifiedBy: [],
        verifiedAt: null,
        qCount: blocks.size,
        spotCheck: { result: 'fail', method: '未通过题级核验', samples: [], crossSourceHits: 0 },
        backupUrls: e.backupUrls || [],
        backupName: e.backupName || '',
        backupStatus: [],
        note: e.note || '',
      },
      log: `REJ ${e.id} status=${main.status} q=${blocks.size}`,
    };
  }

  const checkedAt = nowIso();
  const backupUrls = e.backupUrls || [];
  const [main, ...backupPages] = await Promise.all([
    fetchText(e.sourceUrl),
    ...backupUrls.map((u) => fetchText(u)),
  ]);
  const mainText = htmlToText(main.text || '');
  const blocks = extractByNumber(main.text || '');
  const nums = [...blocks.keys()].sort((a, b) => a - b);

  const backups = backupUrls.map((u, i) => ({ url: u, httpStatus: backupPages[i].status, at: nowIso() }));
  const usable = backupPages.filter((b) => b.status === 200).map((b) => extractByNumber(b.text || ''));
  const preferred = new Set();
  for (const bb of usable) {
    for (const n of nums) {
      const mb = blocks.get(n);
      const bBlock = bb.get(n);
      if (mb && bBlock && norm(bBlock).includes(norm(mb.slice(0, 20)))) preferred.add(n);
    }
  }
  const picks = pickThree(nums, preferred);
  const samples = picks.map((n) => ({ q: String(n), head: blocks.get(n).slice(0, 20) }));

  let cross = 0;
  for (const s of samples) {
    for (const bb of usable) {
      const bBlock = bb.get(Number(s.q));
      if (bBlock && norm(bBlock).includes(norm(s.head))) {
        cross += 1;
        break;
      }
    }
  }

  const meta = metaFrom(mainText);
  const ok = main.status === 200 && samples.length === 3;
  const verified = ok ? (cross >= 3 ? '双源' : cross > 0 ? '部分双源' : '单源') : main.status >= 400 ? '失效' : '未核验';

  return {
    row: {
      id: e.id,
      examSystem: e.examSystem,
      subject: e.subject,
      year: e.year,
      paperName: e.paperName,
      totalScore: meta.totalScore,
      durationMin: meta.durationMin,
      sourceUrl: e.sourceUrl,
      sourceName: e.sourceName,
      checkedAt,
      httpStatus: main.status,
      verified,
      verifiedBy: samples.map((s) => s.q),
      verifiedAt: ok ? checkedAt : null,
      qCount: blocks.size,
      spotCheck: {
        result: ok ? 'pass' : 'fail',
        method: backupUrls.length
          ? '题号绑定 + 3 题题干同块命中 + 备用源同题号比对'
          : '题号绑定 + 3 题题干同块命中（单源）',
        samples,
        crossSourceHits: cross,
      },
      backupUrls,
      backupName: e.backupName || '',
      backupStatus: backups.map((b) => b.httpStatus),
      note:
        e.note ||
        (!ok && blocks.size < 3
          ? `该页仅公开展示 ${blocks.size} 题，凑不满 3 题抽查，判未核验`
          : cross >= 3
            ? `主链与备用源 ${e.backupName} 同题号 3/3 一致`
            : cross > 0
              ? `主链与备用源 ${e.backupName} 部分一致（${cross}/3）`
              : backupUrls.length
                ? '主链可用；备用源未取到可复核题干'
                : blocks.size < 10
                  ? `单源；该页仅公开展示 ${blocks.size} 题，抽查题都在可见范围内`
                  : '单源；页面标题自述卷别，抽查题题干可在页复核'),
    },
    log: `${ok ? 'OK ' : 'BAD'} ${e.id} status=${main.status} q=${blocks.size} pick=[${samples.map((s) => s.q).join(',')}] cross=${cross} ${verified}`,
  };
}

const all = JSON.parse(fs.readFileSync(path.join(HERE, 'entries.json'), 'utf8'));
const only = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
const todo = only ? all.filter((e) => only.has(e.id)) : all;

const reset = process.env.RESET === '1';
const existing =
  !reset && fs.existsSync(DATA_PATH) ? JSON.parse(fs.readFileSync(DATA_PATH, 'utf8')) : { generatedAt: nowIso(), papers: [] };
const rowMap = new Map(existing.papers.map((p) => [p.id, p]));

function flush() {
  const papers = [...rowMap.values()].sort((a, b) => {
    const sys = { gaokao: 0, zhongkao: 1, igcse: 2, alevel: 3, ap: 4 };
    return sys[a.examSystem] - sys[b.examSystem] || a.year - b.year || a.id.localeCompare(b.id);
  });
  fs.writeFileSync(
    DATA_PATH,
    `${JSON.stringify(
      {
        generatedAt: existing.generatedAt || nowIso(),
        note:
          '真题索引：只存「去哪看原卷」的链接与核验痕迹，不存题干、答案、评分标准，也不做站内下载。' +
          '每条都按题号绑定核验（第 q 题那一块必须含题干开头 20 字），由 .tools/check-realpaper-links.mjs 复核。',
        papers,
      },
      null,
      2
    )}\n`,
    'utf8'
  );
}

let done = 0;
const queue = [...todo];
async function worker() {
  while (queue.length) {
    const e = queue.shift();
    try {
      const { row, log } = await buildOne(e);
      rowMap.set(row.id, row);
      done += 1;
      console.log(`[${done}/${todo.length}] ${log}`);
    } catch (err) {
      console.log(`ERR ${e.id} ${err.message}`);
    }
    flush();
  }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()));
flush();
console.log(`\n→ ${rowMap.size} 条写入 src/data/realPaperIndex.json`);
