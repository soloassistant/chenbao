/**
 * parse-paper-mark-schemes.mjs —— 把多体系卷的**评分标准（ms）**解析成给分点，
 * 把**题面（qp）**解析成题目结构，落成 `src/data/paperMarkSchemes.json`。
 *
 * ## 为什么按格式分治
 *
 * 三种官方 ms 格式结构完全不同：
 *   · **Edexcel** —— 三列（Question / Answer / Mark），**没有表格线**（边框是 rect），
 *     且题号格在行内**垂直居中** ⇒ 题号出现在它的标签**上方**。
 *     实测：`pdfplumber.extract_tables()` 会把外层行切成 9 列、到处是空洞
 *     （题面里的答案网格是嵌套表）⇒ **按列索引取值必然张冠李戴**。
 *   · **AQA** —— 四列（Question / Answer / Mark / **Guidance**），Guidance **不计分**。
 *   · **AP** —— 不是表格，用 `Point N (PN)` 形式的给分点编号。
 *
 * ⇒ 只导「词 + 坐标」（`.tools/lib/mark-scheme/extract-geometry.py`），
 *   列归属与题号一律在 Node 侧用**坐标聚类 + 题号模式**判定
 *   （`src/utils/paperMarkSchemeFormat.ts`，共享纯函数）。
 *
 * ## 用法
 *
 *   node .tools/parse-paper-mark-schemes.mjs
 *   node .tools/parse-paper-mark-schemes.mjs --only ap_calculus-ab_D1_2505
 *   node .tools/parse-paper-mark-schemes.mjs --out src/data/paperMarkSchemes.json
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperMarkSchemes.json')));
const GAPS_OUT = path.resolve(ROOT, String(arg('gaps', 'src/data/paperMarkSchemeGaps.json')));
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const ONLY = (argv.find((a) => a.startsWith('--only=')) || '').slice(7);
const CACHE = path.join(os.tmpdir(), 'msgeom-cache');
const PYTHON = process.env.PYTHON || 'python';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

/* 共享纯函数（与门禁、产品侧共用同一份判定） */
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const esbuild = requireRepo('esbuild');
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/utils/paperMarkSchemeFormat.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logLevel: 'silent'
});
const tmpImpl = path.join(os.tmpdir(), `ms-format-${process.pid}.cjs`);
fs.writeFileSync(tmpImpl, built.outputFiles[0].text, 'utf8');
const impl = requireRepo(tmpImpl);

const registry = readJson(path.join(ROOT, 'src/data/paperBuiltinMulti.json'));
const items = (registry.items || []).filter((it) => it.status === 'ready');

/* 按「卷」聚合：key 去掉结尾的 _qp / _ms */
const papers = new Map();
for (const it of items) {
  const paperKey = it.key.replace(/_(qp|ms)$/, '');
  if (!papers.has(paperKey)) papers.set(paperKey, { key: paperKey, board: it.board, byRole: {} });
  papers.get(paperKey).byRole[it.role] = it;
}

/* 几何抽取（带盘上缓存：PDF 抽取慢，同一份不必重跑） */
function geometry(pdfPath, tag) {
  const cacheFile = path.join(CACHE, `${tag}.json`);
  if (fs.existsSync(cacheFile)) return readJson(cacheFile);
  const script = path.join(ROOT, '.tools/lib/mark-scheme/extract-geometry.py');
  fs.mkdirSync(CACHE, { recursive: true });
  const r = spawnSync(PYTHON, [script, pdfPath, cacheFile], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || !fs.existsSync(cacheFile)) {
    throw new Error(`几何抽取失败 ${path.basename(pdfPath)}：${(r.stderr || '').slice(0, 160)}`);
  }
  return readJson(cacheFile);
}

const papersOut = [];
const gaps = [];

for (const [paperKey, p] of [...papers.entries()].sort()) {
  if (ONLY && paperKey.indexOf(ONLY) < 0) continue;
  const qp = p.byRole.qp;
  const ms = p.byRole.ms;

  /* 非 PDF 原件（高考题面长图 / IB 页转 PDF 的 HTML 源）⇒ 结构层缺口，如实登记 */
  if (!qp || !ms || qp.kind !== 'pdf' || ms.kind !== 'pdf') {
    const kind = qp ? qp.kind : (ms ? ms.kind : 'unknown');
    gaps.push({
      board: p.board,
      paperKey,
      reason: 'kind-not-pdf-table',
      detail: `原件形态是 ${kind}（不是 PDF 表格）⇒ 本轮不解析给分点`,
      until: '2026-12-21'
    });
    continue;
  }

  const qpFile = path.join(DIST, qp.path.replace(/\//g, path.sep));
  const msFile = path.join(DIST, ms.path.replace(/\//g, path.sep));
  if (!fs.existsSync(qpFile) || !fs.existsSync(msFile)) {
    gaps.push({
      board: p.board,
      paperKey,
      reason: 'extraction-failed',
      detail: `盘上副本缺失（qp=${fs.existsSync(qpFile)} ms=${fs.existsSync(msFile)}）⇒ 无法解析`,
      until: '2026-12-21'
    });
    continue;
  }

  let qpDoc = null;
  let msDoc = null;
  try {
    qpDoc = geometry(qpFile, `${paperKey}-qp`);
    msDoc = geometry(msFile, `${paperKey}-ms`);
  } catch (e) {
    gaps.push({
      board: p.board,
      paperKey,
      reason: 'extraction-failed',
      detail: String((e && e.message) || e).slice(0, 200),
      until: '2026-12-21'
    });
    continue;
  }

  const detection = impl.detectMarkSchemeFormat(msDoc);
  const parse = impl.parseMarkScheme(msDoc);

  /* 格式判定失败 ⇒ 走**显式降级路径**：不进成功表，改为逐条登记结构层缺口。
   * ⚠️ 缺口原因写「本轮没抽出给分点」，并把「源件本身有文本层」这条实测证据一起写上，
   *    免得读的人误以为是源站没给答案。 */
  if (parse.degraded || parse.format === 'unknown') {
    const words = (msDoc.pages || []).reduce((a, p) => a + (p.words || []).length, 0);
    const chars = (msDoc.pages || []).reduce(
      (a, p) => a + (p.words || []).reduce((b, w) => b + (w.t || '').length, 0),
      0
    );
    gaps.push({
      board: p.board,
      paperKey,
      reason: 'no-points-in-source',
      detail:
        `本轮未能从这份 ms 抽出给分点（格式判定失败：${detection.reason}）。` +
        `实测源件**有文本层**（${words} 词 / ${chars} 字符）⇒ 不是源站没给答案，` +
        `而是本轮解析器未覆盖这一版式 ⇒ 登记为缺口，复核到期日 2026-12-21`,
      until: '2026-12-21'
    });
    console.log(`${paperKey}\tformat=unknown\t降级（已登记结构层缺口）\t词=${words}`);
    continue;
  }

  const qpParse = impl.parseQuestionPaper(qpDoc, parse.format);

  const questions = parse.questions.map((q) => ({
    no: q.no,
    totalMark: q.totalMark,
    declaredTotal: q.declaredTotal,
    points: q.points.map((pt) => ({ code: pt.code, mark: pt.mark, text: pt.text })),
    diagnostics: q.diagnostics
  }));

  /* 与**官方声明的整题总分**对账。
   * ⚠️ `declaredTotal` 的可靠性**按体系而异**（实测：Edexcel 是逐题总分；
   *    AQA 取到的是累计值；AP 取到的是恒定值 ⇒ 不可靠）。
   *    所以这里只**登记差额**，不据此下结论；对不上的卷在缺口登记里逐条写明差多少。 */
  const declaredQ = parse.questions.filter((q) => q.declaredTotal != null);
  const mismatch = declaredQ.filter((q) => impl.sumPointMarks(q.points) !== q.declaredTotal);
  const declaredSum = declaredQ.reduce((a, q) => a + q.declaredTotal, 0);
  const pointSum = declaredQ.reduce((a, q) => a + impl.sumPointMarks(q.points), 0);
  if (mismatch.length) {
    gaps.push({
      board: p.board,
      paperKey,
      reason: 'points-mismatch-declared-total',
      detail:
        `抽出的给分点分值合计 ${pointSum} 分，官方声明合计 ${declaredSum} 分，` +
        `差 ${declaredSum - pointSum} 分（涉及 ${mismatch.length}/${declaredQ.length} 题：` +
        `${mismatch.map((q) => `${q.no}:${impl.sumPointMarks(q.points)}/${q.declaredTotal}`).join(' ')}）` +
        `⇒ 解析还不完整，本卷的给分点**不可直接用于判分**，复核到期日 2026-12-21`,
      until: '2026-12-21'
    });
  }

  const qpQuestions = qpParse.questions.map((q) => ({
    no: q.no,
    mark: q.mark,
    stem: q.stem,
    parts: q.parts.map((p) => ({ label: p.label, mark: p.mark, text: p.text }))
  }));

  papersOut.push({
    key: sha1(qp.indexUrl || qp.sourceUrl),
    paperKey,
    board: p.board,
    subjectId: qp.subjectId,
    unit: qp.unit,
    year: qp.year,
    month: qp.month,
    qpUrl: qp.indexUrl || qp.sourceUrl,
    msUrl: ms.indexUrl || ms.sourceUrl,
    qpSourceUrl: qp.sourceUrl,
    msSourceUrl: ms.sourceUrl,
    format: parse.format,
    degraded: parse.degraded,
    detection: { format: detection.format, reason: detection.reason, evidence: detection.evidence },
    totalMarks: parse.totalMark,
    qpTotalMark: qpParse.totalMark,
    questionCount: questions.length,
    pointCount: parse.pointCount,
    blockCount: parse.blocks.length,
    questions,
    qpQuestions,
    diagnostics: parse.diagnostics
  });

  console.log(
    `${paperKey}\tformat=${parse.format}\tdegraded=${parse.degraded}\t题=${questions.length}\t给分点=${parse.pointCount}\t总分=${parse.totalMark}`
  );
}

const byFormat = {};
for (const p of papersOut) byFormat[p.format] = (byFormat[p.format] || 0) + 1;

const out = {
  version: 1,
  generatedAt: new Date().toISOString(),
  note:
    '多体系卷的评分标准给分点与题面结构（本文件由 .tools/parse-paper-mark-schemes.mjs 生成，勿手改）。' +
    '判定逻辑在 src/utils/paperMarkSchemeFormat.ts（共享纯函数），门禁与产品侧共用。',
  counts: {
    papers: papersOut.length,
    questions: papersOut.reduce((a, p) => a + p.questionCount, 0),
    points: papersOut.reduce((a, p) => a + p.pointCount, 0),
    degraded: papersOut.filter((p) => p.degraded).length,
    byFormat,
    gaps: gaps.length
  },
  papers: papersOut
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
fs.writeFileSync(
  GAPS_OUT,
  JSON.stringify(
    {
      version: 1,
      generatedAt: new Date().toISOString(),
      note: '题面结构 / 给分点层的缺口登记（每条写明原因与复核到期日）。',
      counts: { gaps: gaps.length },
      gaps
    },
    null,
    2
  ) + '\n',
  'utf8'
);

console.log(`\n已写入 ${OUT}`);
console.log(`已写入 ${GAPS_OUT}`);
console.log(
  `卷 ${out.counts.papers}｜题 ${out.counts.questions}｜给分点 ${out.counts.points}｜降级 ${out.counts.degraded}｜结构缺口 ${out.counts.gaps}｜按格式 ${JSON.stringify(byFormat)}`
);
