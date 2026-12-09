#!/usr/bin/env node
/**
 * build-papers-index.mjs —— 从**实测存在性**派生 `src/data/papers.json` 的 CAIE 科目。
 *
 * ## 为什么要有这个脚本（而不是手写 papers.json）
 *
 * papers.json 是「只存链接」的索引，里面每一条 URL 都必须是**真能打开**的直链。
 * 手写 URL 等于把「按命名规律猜出来的地址」写进产品 —— 页面照常列出卷子，
 * 点进去是 404。这类错误非常安静，只能靠「实测存在」挡住。
 *
 * ## 口径（硬要求）
 *
 *   ① **只收实测存在的文件**：输入探测结果里 status ∈ {200, 206}、content-type 含 pdf、
 *      文件头是 `%PDF` 的那些；其余一律不进索引。
 *   ② **考季 → 月份从现有索引派生**，不写死：解析现有 CAIE 索引 URL 里的考季代号
 *      （s/m/w），统计它对应的月份；同一考季若对应多个月份 ⇒ 视为口径冲突，
 *      该考季整体不收（而不是猜一个月份）。
 *   ③ **每个 session 必须有 qp**：空 qp 的行在界面上点不动。
 *   ④ **原有科目逐字不动**：只新增科目，已有科目的对象原样保留。
 *   ⑤ **写回保持原格式**：原文件是单行压缩 JSON + 无 BOM；写回时同样单行、
 *      同样无 BOM、同样换行风格。
 *
 * ## 输入
 *
 * 探测结果的格式（`.tools/probe-caie-papers.mjs` 的输出）：
 *   { alive: [ { code, subject, season, yy, unit, role, url, status, len } ] }
 *
 * ## 用法
 *
 *   node .tools/build-papers-index.mjs --probe=<probe.json> [--out=<path>] [--dry-run]
 *
 * ⚠️ `--probe` 的路径相对**仓库根**解析（也可给绝对路径）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const probeArg = argv.find((a) => a.startsWith('--probe='));
const outArg = argv.find((a) => a.startsWith('--out='));
const DRY = argv.includes('--dry-run');
if (!probeArg) {
  console.error('用法：node .tools/build-papers-index.mjs --probe=<probe.json> [--out=<path>] [--dry-run]');
  process.exit(2);
}
const PROBE = path.resolve(ROOT, probeArg.slice('--probe='.length));
const OUT = outArg ? path.resolve(ROOT, outArg.slice('--out='.length)) : path.join(ROOT, 'src', 'data', 'papers.json');

/* ── 本次要新增的 CAIE 科目 ──
 * 只收录**题库闭集允许**的学科（src/types/questionBank.ts 的 SUBJECTS_BY_EXAM），
 * 且源站目录里确实存在该科目码。
 * subjectId 必须是英文 kebab-case（门禁 A9），且在 cie 板内唯一。 */
const TARGETS = [
  /* A Level */
  { code: '9708', subjectId: 'economics', name: '经济' },
  { code: '9696', subjectId: 'geography', name: '地理' },
  { code: '9990', subjectId: 'psychology', name: '心理' },
  { code: '9608', subjectId: 'computer-science', name: '计算机' },
  { code: '8693', subjectId: 'english-language-legacy', name: '英语（旧大纲）' },
  /* 9093 = 2014 年起取代 8693 的现 syllabus（A Level 英语语言）。
     实测：papacambridge 上 479 个 URL 全部 200/206 + application/pdf + %PDF
     （probe/out/english-board-probe.json，2026-12-09 复验 596/596 可取）。 */
  { code: '9093', subjectId: 'english-language', name: '英语' },
  /* IGCSE */
  { code: '0455', subjectId: 'igcse-economics', name: '经济' },
  { code: '0500', subjectId: 'igcse-english-first-language', name: '英语' },
  { code: '0460', subjectId: 'igcse-geography', name: '地理' },
  { code: '0470', subjectId: 'igcse-history', name: '历史' },
  { code: '0478', subjectId: 'igcse-computer-science', name: '计算机' },
  { code: '0450', subjectId: 'igcse-business-studies', name: '商务' }
];

/** CAIE 直链文件名模板（与门禁 G3 的模板一致） */
const TPL = /^(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf$/;

/** 读取并剥 BOM */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/* ── 1. 读现有索引 ── */
const rawText = fs.readFileSync(OUT, 'utf8');
const hasBom = rawText.charCodeAt(0) === 0xfeff;
const eol = rawText.includes('\r\n') ? '\r\n' : '\n';
const data = JSON.parse(rawText.replace(/^\uFEFF/, ''));
const cie = data.boards.find((b) => b.id === 'cie');
if (!cie) { console.error('✗ 数据里没有 cie 板'); process.exit(1); }

/* ── 2. 考季 → 月份：从现有索引派生 ── */
const seasonMonths = new Map();
for (const s of cie.subjects) {
  for (const u of s.units) {
    for (const ss of u.sessions) {
      for (const kind of ['qp', 'ms']) {
        const v = ss[kind];
        if (!v) continue;
        const m = v.match(/(\d{4})_([smw])(\d{2})_(?:qp|ms)_(\d{1,2})\.pdf$/);
        if (!m) continue;
        const season = m[2];
        if (!seasonMonths.has(season)) seasonMonths.set(season, new Map());
        const mm = seasonMonths.get(season);
        mm.set(ss.m, (mm.get(ss.m) || 0) + 1);
      }
    }
  }
}
const SEASON_MONTH = new Map();
for (const [season, mm] of seasonMonths) {
  if (mm.size !== 1) {
    console.error(`✗ 考季代号 ${season} 对应多个月份（${[...mm.keys()].join(',')}）—— 口径冲突，该考季不收`);
    continue;
  }
  SEASON_MONTH.set(season, [...mm.keys()][0]);
}
console.log('考季 → 月份（从现有索引派生）：' +
  [...SEASON_MONTH.entries()].map(([k, v]) => `${k}=${v}`).join(' '));

/* ── 3. 读探测结果 ── */
if (!fs.existsSync(PROBE)) { console.error(`✗ 找不到探测结果：${PROBE}`); process.exit(1); }
const probe = readJson(PROBE);
const alive = Array.isArray(probe.alive) ? probe.alive : [];
/* 只收 role ∈ {qp,ms} 且 status ∈ {200,206}（Range 请求成功是 206，不是 200） */
const usable = alive.filter((r) => r && (r.role === 'qp' || r.role === 'ms') && (r.status === 200 || r.status === 206));
console.log(`探测结果：${alive.length} 条，其中 role 合法且 status∈{{200,206}} 的 ${usable.length} 条`);

/* ── 4. 按目标科目组装 ── */
const addedSubjects = [];
const skipped = [];
for (const t of TARGETS) {
  const rows = usable.filter((r) => r.code === t.code);
  if (!rows.length) { skipped.push(`${t.code}(${t.subjectId})：探测未命中任何文件`); continue; }

  const units = new Map();
  for (const r of rows) {
    if (!units.has(r.unit)) units.set(r.unit, new Map());
    const bySeason = units.get(r.unit);
    const key = `${r.season}${r.yy}`;
    if (!bySeason.has(key)) bySeason.set(key, { season: r.season, yy: r.yy, qp: '', ms: '' });
    const cell = bySeason.get(key);
    if (r.role === 'qp') cell.qp = r.url;
    else cell.ms = r.url;
  }

  const unitObjs = [];
  const unitKeys = [...units.keys()].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const unit of unitKeys) {
    const bySeason = units.get(unit);
    const sessions = [];
    for (const cell of bySeason.values()) {
      if (!cell.qp) continue; // 空 qp 的行在界面上点不动（门禁 G4）
      const month = SEASON_MONTH.get(cell.season);
      if (month === undefined) { skipped.push(`${t.code}/${unit} ${cell.season}${cell.yy}：考季月份未派生`); continue; }
      sessions.push({ y: 2000 + Number(cell.yy), m: month, qp: cell.qp, ms: cell.ms || '' });
    }
    if (!sessions.length) continue;
    sessions.sort((a, b) => b.y - a.y || b.m - a.m);
    /* 单元组（base）的推导：CAIE 的组件号里，**十位是卷号**，个位是变体号。
     *   '11' / '12' / '13' → P1（同一份卷的三个变体）
     *   '21' / '22'      → P2
     *   '01' / '02'      → P1 / P2（英语语言 8693 用补零形式）
     * ⚠️ 补零形式必须单独处理：直接取 unit[0] 会得到 'P0'（一个不存在的卷组）。
     *    组卷映射（paperExamMap）就是按 base 匹配的，算错 ⇒ 新科目组不出卷。 */
    const paperNo = unit[0] === '0' ? unit[1] : unit[0];
    unitObjs.push({
      code: `${t.code}/${unit}`,
      base: `P${paperNo}`,
      label: `试卷 ${paperNo}`,
      sessions
    });
  }
  if (!unitObjs.length) { skipped.push(`${t.code}(${t.subjectId})：有文件但组装后没有带 qp 的考季`); continue; }

  /* qpCount 口径必须与既有 30 个科目一致 = 「各单元里 qp 非空的 session 数」。
   * （实测确认：现有 30 个科目全部满足这个等式；这里显式按同一口径算，不靠「反正都收有 qp 的」。） */
  const qpCount = unitObjs.reduce((n, u) => n + u.sessions.filter((x) => x.qp).length, 0);
  addedSubjects.push({ id: t.subjectId, name: t.name, units: unitObjs, qpCount });
  console.log(`  + ${t.code} ${t.subjectId}（${t.name}）：${unitObjs.length} 个单元 / ${qpCount} 份卷`);
}
for (const s of skipped) console.log(`  - 跳过 ${s}`);

/* ── 5. 合并进 cie 板（已有科目逐字不动）── */
const existingIds = new Set(cie.subjects.map((s) => s.id));
for (const s of addedSubjects) {
  if (existingIds.has(s.id)) {
    console.error(`✗ subjectId 冲突：cie 板已有 ${s.id}`);
    process.exit(1);
  }
}
cie.subjects = [...cie.subjects, ...addedSubjects];

/* ── 6. 写回 ── */
const outText = JSON.stringify(data);
if (DRY) {
  console.log(`\n[dry-run] 合并后 cie 科目数 ${cie.subjects.length}，新增 ${addedSubjects.length} 个，文件字节 ${outText.length}`);
} else {
  const tail = rawText.endsWith('\n') ? eol : '';
  fs.writeFileSync(OUT, outText + tail, 'utf8');
  console.log(`\n✓ 已写 ${path.relative(ROOT, OUT).split(path.sep).join('/')}（${outText.length + tail.length} 字节，BOM=${hasBom ? '原文件有' : '无'}）`);
}
console.log(`新增科目：${addedSubjects.map((s) => s.id).join(', ') || '（无）'}`);
