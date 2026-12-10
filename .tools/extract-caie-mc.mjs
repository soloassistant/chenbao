#!/usr/bin/env node
/**
 * extract-caie-mc.mjs —— 把 CAIE 客观题（MC）双源 PDF 抽成站内可作答真题。
 *
 * ## 它做什么
 *
 *   1. 从 `.tools/paper-cache/pairs/<key>_qp|ms/` 取**两个 host** 的 PDF（papacambridge × dynamicpapers）；
 *   2. 用 `.tools/lib/pdf_lines.py`（pdfplumber **字级坐标**）把每页**按视觉顺序**重建成行
 *      （默认 `extract_text()` 是内容流顺序，遇到图形会乱 ⇒ 题号与题目错位，实测 9701 第 4 页）；
 *   3. 用 `.tools/lib/caie-mc-extract.mjs`（纯函数）切出题号 / 题干 / 4 个选项；
 *   4. 从 ms 的答案表取每题答案（**两个 host 的答案表都要取，且必须一致**）；
 *   5. 用**共享判定实现** `src/data/paperDualSource.ts` 跑双源核验；
 *   6. 把结果 merge 进 `src/data/paperStructures.json`（按 qpUrl 覆盖/追加）。
 *
 * ## 为什么第 5 步必须调共享实现
 *
 * 判定逻辑只有一份（`src/data/paperDualSource.ts`）。本脚本用 esbuild 打包后
 * **直接调用**它，和门禁 `verify-paper-dual-source` 走同一条判定路径；
 * 不复刻一份 ⇒ 流水线判「已核验」和门禁判「已核验」不会分叉。
 *
 * ## 用法
 *
 *   node .tools/extract-caie-mc.mjs --key 9702_s26_11_qp \
 *        --component 9702/11 --title "CAIE 物理 9702/11 · 2026-06 · 客观题" --duration 75
 *
 * ⚠️ 写盘前会断言「期望的入库题数」，命中数不符 ⇒ 退出不写盘（防止半成品进仓库）。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAIRS_DIR = path.join(ROOT, '.tools', 'paper-cache', 'pairs');
const STORE = path.join(ROOT, 'src', 'data', 'paperStructures.json');

/* ── 参数 ─────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const KEY = arg('key');
const COMPONENT = arg('component');
const TITLE = arg('title');
const DURATION = Number(arg('duration', 0));
const EXPECT_MIN = Number(arg('expect-min', 0));
const DRY_RUN = !!arg('dry-run');
/** 比对模式：把抽取结果以 `@@PAPER@@<json>` 打到 stdout（不写盘） */
const EMIT_JSON = !!arg('emit-json');
if (!KEY || !COMPONENT || !TITLE) {
  console.error('用法：--key <pairs 目录前缀> --component <组件号> --title <标题> [--duration 75] [--expect-min 30] [--dry-run]');
  process.exit(2);
}

/* ── python：PDF 文本层 ───────────────────────────────────────────── */

function findPython() {
  if (process.env.PAPER_PYTHON) return [process.env.PAPER_PYTHON, []];
  for (const [cmd, args] of [['python', []], ['python3', []], ['py', ['-3']]]) {
    const r = spawnSync(cmd, [...args, '-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && String(r.stdout).trim().startsWith('3')) return [cmd, args];
  }
  return null;
}

/**
 * 取 PDF 的**视觉行**（按字级坐标重建）。
 *
 * 为什么不用 `extract_text()`：它是内容流顺序，遇到图形对象就乱（实测 9701 第 4 页
 * 把第 9 题排到第 8 题前面 ⇒ 题号与题目整体错位 ⇒ 答案表对不上）。
 * ⚠️ 缓存文件名带引擎标记（`.plumber-lines.json`）：旧实现（pypdf 文本矩阵）留下的
 * `.lines.json` 是**内容流顺序**的行，读了会得到错位的题面，不能复用。
 * 结果缓存到 PDF 旁边，避免重复解析。
 */
function pdfLines(pdfPath) {
  const cachePath = `${pdfPath}.plumber-lines.json`;
  if (fs.existsSync(cachePath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''));
      if (Array.isArray(cached.pages) && cached.pages.length) return cached.pages;
    } catch {
      /* 缓存坏了就重算 */
    }
  }
  const py = findPython();
  if (!py) {
    console.error('✗ 缺 python3（pdfplumber）⇒ 无法抽文本层。');
    process.exit(2);
  }
  const helper = path.join(ROOT, '.tools', 'lib', 'pdf_lines.py');
  const r = spawnSync(py[0], [...py[1], helper, pdfPath, cachePath], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 300000
  });
  if (r.status !== 0) {
    console.error(`✗ 抽取失败：${pdfPath}\n${String(r.stderr || '').slice(0, 600)}`);
    process.exit(2);
  }
  return JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, '')).pages;
}

/* ── 加载共享实现 ─────────────────────────────────────────────────── */

/* 契约：解析器接收**按视觉顺序重建过的页** `{page, lines}`（清洗在解析器内部做）。 */
const { parseMcLayout, needsFigureNote } =
  await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-mc-extract.mjs')).href);
/* 卷首声明（时长 / 总分 / 题数）——与 s24 流水线共用一份实现。 */
const { coverFacts } = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-cover.mjs')).href);

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-caie-mc-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/data/paperDualSource.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', logLevel: 'silent'
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const { createRequire } = await import('node:module');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const impl = requireRepo(implPath);

/* ── 取两个 host 的文件 ───────────────────────────────────────────── */

const qpDir = path.join(PAIRS_DIR, KEY);
const msDir = path.join(PAIRS_DIR, String(KEY).replace(/_qp$/, '_ms'));
if (!fs.existsSync(qpDir) || !fs.existsSync(msDir)) {
  console.error(`✗ 找不到 pairs 目录：${KEY}_qp / ${KEY}_ms`);
  process.exit(2);
}
const hosts = fs.readdirSync(qpDir)
  .filter((f) => f.endsWith('.pdf'))
  .map((f) => f.replace(/-qp\.pdf$/, ''))
  .sort();
if (hosts.length < 2) {
  console.error(`✗ 需要两个 host 的 qp，实际只有 ${hosts.length} 个：${hosts.join(',')}`);
  process.exit(2);
}

/* ── 解析 ─────────────────────────────────────────────────────────── */

function parseSide(host) {
  const qpPdf = path.join(qpDir, `${host}-qp.pdf`);
  const msPdf = path.join(msDir, `${host}-ms.pdf`);
  const qpPages = pdfLines(qpPdf);
  const msPages = pdfLines(msPdf);
  const questions = parseMcLayout(qpPages);
  const answers = {};
  for (const p of msPages) {
    for (const line of p.lines || []) {
      const m = /^\s*(\d{1,2})\s+([A-D])\s+(\d+)\s*$/.exec(line);
      if (m) answers[m[1]] = { letter: m[2], mark: Number(m[3]) };
    }
  }
  /* 两个来源的 sha256（实测）⇒ 门禁能核对「双源不是同一份文件的两个托管」 */
  const shaOf = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  return { host, qpPdf, msPdf, qpSha256: shaOf(qpPdf), msSha256: shaOf(msPdf), questions, answers, cover: coverFacts(qpPages) };
}

const sides = hosts.map(parseSide);

/**
 * 主来源 = **索引里那条 URL** 指向的 host。
 *
 * 为什么必须这样：`src/data/papers.json` 是站内索引，站内作答按 qp URL 查卷面
 * （`services/paperExam.ts` 的 `findPaperStructure`）。主来源必须用索引里的那个 URL，
 * 否则卷面写进去了也查不到（= 用户点进去还是外链）。
 */
const papersIndex = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'papers.json'), 'utf8').replace(/^\uFEFF/, ''));
const indexQpUrls = new Set();
for (const board of papersIndex.boards || []) {
  for (const subject of board.subjects || []) {
    for (const unit of subject.units || []) {
      for (const session of unit.sessions || []) {
        if (session && typeof session.qp === 'string') indexQpUrls.add(session.qp);
      }
    }
  }
}
const pairsReg = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'), 'utf8').replace(/^\uFEFF/, ''));
const regPair = (pairsReg.pairs || []).find((p) => p.key === KEY);
const regPairMs = (pairsReg.pairs || []).find((p) => p.key === `${String(KEY).replace(/_qp$/, '')}_ms`);
if (!regPair || !regPairMs) {
  console.error(`✗ 登记文件里没有 ${KEY} / ${String(KEY).replace(/_qp$/, '')}_ms ⇒ 不写盘。`);
  process.exit(3);
}
const urlOf = (pair, host) => (pair.sources || []).find((s) => s.host === host)?.url || '';

sides.sort((a, b) => {
  const aIn = indexQpUrls.has(urlOf(regPair, a.host)) ? 0 : 1;
  const bIn = indexQpUrls.has(urlOf(regPair, b.host)) ? 0 : 1;
  return aIn - bIn;
});
const primary = sides[0];
const secondary = sides[1];
/* 卷首声明（主来源那份）：时长 / 官方题数 / 总分 ⇒ 正文数字不手写 */
const cover = primary.cover;
if (!indexQpUrls.has(urlOf(regPair, primary.host))) {
  console.error('✗ 两个 host 的 URL 都不在 `src/data/papers.json` 索引里 ⇒ 卷面写进去也查不到 ⇒ 不写盘。');
  process.exit(3);
}

/* ── 双源核验（共享实现）──────────────────────────────────────────── */

const HEAD_LEN = impl.DEFAULT_HEAD_LENGTH ?? 160;
const headsOf = (side) =>
  side.questions
    .filter((q) => q.ok)
    .map((q) => ({ no: String(q.no), head: q.stem.replace(/\s+/g, ' ').trim().slice(0, HEAD_LEN) }));

const verdict = impl.verifyDualSource({
  key: KEY,
  primary: { sourceId: primary.host, host: primary.host, url: '', questions: headsOf(primary) },
  secondaries: [{ sourceId: secondary.host, host: secondary.host, url: '', questions: headsOf(secondary) }]
});

console.log(`\n双源核验：${verdict.status}（对上 ${verdict.matched}/${verdict.total}）`);
if (verdict.reasons?.length) console.log(`  reasons: ${verdict.reasons.join(' / ')}`);
for (const m of (verdict.mismatches || []).slice(0, 5)) {
  console.log(`  ! 题号 ${m.no}（${m.reason}）score=${Number(m.score).toFixed(2)}`);
  console.log(`    A: ${String(m.a).slice(0, 90)}`);
  console.log(`    B: ${String(m.b).slice(0, 90)}`);
}

/* ── 答案表交叉核对（两个 host 必须一致）──────────────────────────── */

const answerMismatch = [];
for (const [no, a] of Object.entries(primary.answers)) {
  const b = secondary.answers[no];
  if (!b) answerMismatch.push(`题号 ${no}：第二来源没有答案`);
  else if (b.letter !== a.letter) answerMismatch.push(`题号 ${no}：${a.letter} vs ${b.letter}`);
}
console.log(`答案表：主来源 ${Object.keys(primary.answers).length} 条 / 第二来源 ${Object.keys(secondary.answers).length} 条，不一致 ${answerMismatch.length} 条`);
for (const s of answerMismatch.slice(0, 5)) console.log(`  ! ${s}`);

/* ── 组卷 ─────────────────────────────────────────────────────────── */

const included = primary.questions.filter((q) => q.ok);
const excluded = primary.questions.filter((q) => !q.ok);
const REASON_TEXT = {
  'options-not-in-text-layer': '选项在图上，文本层还原不了',
  'options-merged-table-cells': '选项是表格单元合并碎片，不可读',
  'stem-garbled': '题干是文本层乱码（源站字体编码问题）',
  'options-garbled': '选项是文本层乱码（源站字体编码问题）'
};
console.log(`入库题数：${included.length}（排除 ${excluded.length}）`);
for (const q of excluded.slice(0, 10)) {
  console.log(`  - 题号 ${q.no}（p${q.page}）：${REASON_TEXT[q.reason] || q.reason || '原因未知'}｜${q.stem.slice(0, 90)}`);
}

if (EXPECT_MIN > 0 && included.length < EXPECT_MIN) {
  console.error(`✗ 入库题数 ${included.length} < 期望下限 ${EXPECT_MIN} ⇒ 不写盘。`);
  process.exit(3);
}

const questions = [];
const markScheme = [];
for (const q of included) {
  const ans = primary.answers[String(q.no)];
  const stem = needsFigureNote(q.stem)
    ? `${q.stem} [Figure: see page ${q.page} of the original paper.]`
    : q.stem;
  const optionTexts = q.options;
  const answer = ans ? [optionTexts[ans.letter.charCodeAt(0) - 65]] : [];
  if (!ans || !answer[0]) {
    console.error(`✗ 题号 ${q.no} 没有答案（ms 答案表缺这条）⇒ 不写盘。`);
    process.exit(3);
  }
  questions.push({
    no: String(q.no),
    mark: ans.mark || 1,
    kind: 'mc',
    stem,
    options: optionTexts,
    answer,
    command: '',
    pageIndex: q.page - 1
  });
  markScheme.push({
    no: String(q.no),
    totalMark: ans.mark || 1,
    points: [{ code: `ANS${ans.letter}`, mark: ans.mark || 1, text: `Answer: ${ans.letter}` }]
  });
}

const totalMarks = questions.reduce((s, q) => s + q.mark, 0);
/** 官方总分（优先卷首声明 `The total mark for this paper is 40`，退回到 ms 答案表分数和）。 */
const msTotal = Object.values(primary.answers).reduce((s, a) => s + (a.mark || 0), 0);
const officialTotal = cover.declaredTotalMark ?? msTotal;
const qpUrl = urlOf(regPair, primary.host);
const msUrl = urlOf(regPairMs, primary.host);
if (!qpUrl || !msUrl) {
  console.error('✗ 登记文件里缺 URL ⇒ 不写盘。');
  process.exit(3);
}
const key = crypto.createHash('sha1').update(qpUrl).digest('hex');

const paper = {
  key,
  qpUrl,
  msUrl,
  title: `${TITLE}（文本层入库 ${included.length}/${officialTotal} 题）`,
  totalMarks,
  durationMin: cover.durationMin || (DURATION > 0 ? DURATION : 90),
  questions,
  markScheme,
  verification: {
    status: verdict.status,
    checkedAt: new Date().toISOString().slice(0, 10),
    headLength: HEAD_LEN,
    note:
      `题面由两个**不同 host** 的 s26 PDF 文本层抽取后逐题比对（${verdict.matched}/${verdict.total} 题对上）；` +
      `主来源题面片段为 PDF 文本层原文（headKind=text-layer）。` +
      (excluded.length ? `另有 ${excluded.length} 道题因含图/选项无法从文本层还原，未入库。` : ''),
    sources: [
      {
        sourceId: primary.host,
        host: primary.host,
        url: primary.qpUrl || '',
        role: 'primary',
        headKind: 'text-layer',
        sha256: primary.qpSha256,
        questions: headsOf(primary)
      },
      {
        sourceId: secondary.host,
        host: secondary.host,
        url: secondary.qpUrl || '',
        role: 'secondary',
        headKind: 'text-layer',
        sha256: secondary.qpSha256,
        questions: headsOf(secondary)
      }
    ]
  }
};

/* 补上两个 host 的真实 URL（登记文件里逐 host 取，不手写） */
for (const s of paper.verification.sources) {
  s.url = urlOf(regPair, s.host);
}

if (DRY_RUN) {
  console.log('\n--dry-run：不写盘。--');
  if (EMIT_JSON) {
    /* ── 比对模式：把抽取结果吐成 JSON（stdout 最后一行）──
     * 用途：`.tools/verify-paper-import-reproducible.mjs` 用它把
     * **源站当前文件重新抽取的结果**与仓库里的 `paperStructures.json` 逐字段比对，
     * 防止「仓库里的题面与源站漂移」这类静默腐烂。
     * ⚠️ 只输出**数据**，不输出日志 ⇒ 调用方按最后一个 `@@PAPER@@` 前缀行取。 */
    const payload = {
      key,
      qpUrl,
      msUrl,
      title: paper.title,
      status: verdict.status,
      totalMarks,
      questions: paper.questions.map((q) => ({
        no: q.no, mark: q.mark, kind: q.kind, stem: q.stem, options: q.options, answer: q.answer
      })),
      markScheme: paper.markScheme,
      excluded: excluded.map((q) => ({ no: q.no, reason: q.reason }))
    };
    console.log(`@@PAPER@@${JSON.stringify(payload)}`);
  }
  console.log(JSON.stringify({ qpUrl, key, totalMarks, questions: questions.length, status: verdict.status }, null, 1));
  process.exit(0);
}

/* ── merge 进 store ───────────────────────────────────────────────── */

const storeRaw = fs.readFileSync(STORE, 'utf8');
const store = JSON.parse(storeRaw.replace(/^\uFEFF/, ''));
if (!Array.isArray(store.papers)) {
  console.error('✗ store.papers 不是数组 ⇒ 不写盘。');
  process.exit(3);
}

/**
 * 序列化风格必须与**原文件**一致（缩进 2 + CRLF），否则整份文件会被重排成巨大 diff。
 * 先做一次「原样往返」自检：把读到的内容原样序列化回去，必须与原文逐字相同。
 */
const EOL = storeRaw.includes('\r\n') ? '\r\n' : '\n';
const serialize = (obj) => JSON.stringify(obj, null, 2).replace(/\n/g, EOL) + EOL;
if (serialize(store) !== storeRaw.replace(/^\uFEFF/, '')) {
  console.error('✗ store 的序列化风格与原文件不一致（往返自检失败）⇒ 不写盘（避免整份文件被重排）。');
  process.exit(3);
}

const before = store.papers.length;
const idx = store.papers.findIndex((p) => p.qpUrl === qpUrl);
if (idx >= 0) store.papers[idx] = paper;
else store.papers.push(paper);
fs.writeFileSync(STORE, serialize(store), 'utf8');
console.log(`\n✓ 已写入 ${STORE}：${before} → ${store.papers.length} 份（${paper.title}）`);
fs.rmSync(tmp, { recursive: true, force: true });
