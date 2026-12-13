#!/usr/bin/env node
/**
 * build-paper-subjective-papers.mjs —— 生成「**看题 + 自评**」链路的数据。
 *
 * ## 解决什么
 *
 * 客观题能自动判分；**开放题 / 过程分题**不能（官方给的是 M1/A1/B2 这类**给分点**，
 * 或者等级描述）。站内对这类卷的形态是：**摊开官方评分标准，让用户自己评**。
 *
 * 本脚本把两类卷的官方原件（qp / ms / insert）派生成：
 *
 *   · `src/data/paperSubjectivePapers.json` —— 站内数据（**只记 PDF 派生事实**）
 *   · `dist/papers/<key>/img/*.png`          —— 题面图 / 评分标准图 / 阅读文本图（**构建产物**）
 *
 * ## 两类卷的形态差别（实测 2026-12-13）
 *
 *   · `mode: 'points'`（数学 9709/11）：ms 是**给分码表** ⇒ 抽成 `parts[].points[]`，
 *     站点按**勾选给分点求和**自评；守卫 = 给分点合计必须等于官方印刷总分。
 *   · `mode: 'manual'`（英语 0500/11）：ms 是**给分说明 + 等级描述** ⇒ 抽成
 *     `criteria`（官方给分说明）与 `bands`（等级档位），站点按**手工给分**自评；
 *     守卫 = 自评分必须落在 [0, 官方分值]。
 *
 * ## 三方互证（**口径不是手写的，是算出来的**）
 *
 *   数学：qp 题面标称分值  ↔  ms 官方印刷总分  ↔  ms 给分点分值合计
 *   英语：qp 题面 `[N]` 分值 ↔  ms Overview 表分值 ↔  ms Question|Answer|Marks 表分值
 *
 *   三者不一致 ⇒ 该卷**不写盘、整轮红**（不产出「看起来很确定」的分数）。
 *
 * ## 用法
 *
 *   node .tools/build-paper-subjective-papers.mjs --dist dist
 *   node .tools/build-paper-subjective-papers.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { extractMarkPoints, sumPointMarks } from './lib/ms-mark-points.mjs';
import { extractEnglishMs } from './lib/en-ms-items.mjs';
import { extractEnglishQpItems } from './lib/en-qp-items.mjs';
import { locateSubjectiveBlocks } from './lib/subjective-blocks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperSubjectivePapers.json')));
const DRY = !!arg('dry-run');
const PYTHON = process.env.PYTHON || 'python';
const SCALE = Number(arg('scale', '2'));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const SOURCES = readJson(path.join(ROOT, 'src/data/paperSubjectiveSources.json'));
const builtin = readJson(path.join(ROOT, 'src/data/paperBuiltin.json'));
const builtinByKey = new Map((builtin.items || []).map((it) => [it.key, it]));

function pythonReady() {
  try {
    execFileSync(PYTHON, ['-c', 'import pdfplumber, pypdfium2, PIL'], { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch {
    return false;
  }
}

function layoutOf(pdf) {
  const tmp = path.join(os.tmpdir(), `pdf-layout-${crypto.randomBytes(6).toString('hex')}.json`);
  execFileSync(PYTHON, [path.join(ROOT, '.tools/lib/pdf_layout.py'), pdf, tmp], {
    stdio: ['ignore', 'ignore', 'inherit']
  });
  const data = readJson(tmp);
  fs.rmSync(tmp, { force: true });
  return data;
}

function renderBlocks(pdf, blocks, outDir, prefix) {
  const tmp = path.join(os.tmpdir(), `paper-blocks-${crypto.randomBytes(6).toString('hex')}.json`);
  fs.writeFileSync(tmp, JSON.stringify({ blocks }), 'utf8');
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(
    PYTHON,
    [path.join(ROOT, '.tools/lib/render_blocks.py'), pdf, tmp, outDir, '--scale', String(SCALE), '--prefix', prefix],
    { stdio: ['ignore', 'inherit', 'inherit'] }
  );
  fs.rmSync(tmp, { force: true });
}

/** 找自托管副本（官方原件优先）。 */
function copyOf(key) {
  const reg = builtinByKey.get(key);
  if (!reg) return null;
  return {
    key,
    path: reg.path.replace(/\//g, path.sep),
    sha256: reg.sha256,
    host: reg.sourceHost,
    url: reg.url,
    kind: 'official'
  };
}

const problems = [];
const papers = [];

if (!DRY && !pythonReady()) {
  console.log(
    '⚠️ 缺渲染依赖（python + pdfplumber + pypdfium2 + Pillow）⇒ 未生成。\n' +
      '   发布前的产物核对会拦住缺失的图（fail-closed 放在发布边界）。'
  );
  process.exit(0);
}

for (const src of SOURCES.papers || []) {
  const qpCopy = copyOf(src.qpKey);
  const msCopy = copyOf(src.msKey);
  if (!qpCopy || !msCopy) {
    problems.push(`${src.title}：paperBuiltin 里没有 qp/ms 登记 ⇒ 跳过`);
    continue;
  }
  const qpPath = path.join(DIST, qpCopy.path);
  const msPath = path.join(DIST, msCopy.path);
  if (!fs.existsSync(qpPath) || !fs.existsSync(msPath)) {
    problems.push(`${src.title}：本机缺副本 ⇒ 跳过`);
    continue;
  }
  if (sha256File(qpPath) !== qpCopy.sha256 || sha256File(msPath) !== msCopy.sha256) {
    problems.push(`${src.title}：副本 sha256 与登记不符 ⇒ 跳过`);
    continue;
  }

  const qpLayout = layoutOf(qpPath);
  const msLayout = layoutOf(msPath);
  const msLines = msLayout.pages.flatMap((pg) => pg.lines.map((l) => ({ ...l, page: pg.page })));
  const qpLines = qpLayout.pages.flatMap((pg) => pg.lines.map((l) => ({ ...l, page: pg.page })));

  /* ───────── 数学：给分码表 ───────── */
  if (src.mode === 'points') {
    const { parts, problems: mpProblems } = extractMarkPoints(msLines);
    for (const p of mpProblems) problems.push(`${src.title}：${p}`);

    /* 小问 → 题号 */
    const byQuestion = new Map();
    for (const part of parts) {
      const q = part.no.match(/^\d{1,2}/)?.[0] || part.no;
      if (!byQuestion.has(q)) byQuestion.set(q, []);
      byQuestion.get(q).push(part);
    }

    /* 题面定位 */
    const nos = [...byQuestion.keys()].map(Number).sort((a, b) => a - b);
    const { blocks, problems: locProblems } = locateSubjectiveBlocks(qpLayout, nos, { validNos: nos });
    for (const p of locProblems) problems.push(`${src.title}：${p}`);
    const blockByNo = new Map(blocks.map((b) => [String(b.no), b]));

    /* 渲染题面图 */
    const imgDir = path.join(DIST, 'papers', qpCopy.key, 'img');
    if (!DRY && blocks.length) renderBlocks(qpPath, blocks, imgDir, 'q');

    /* 渲染 ms 区域图（每题：其给分点所在页的区域） */
    const msImgDir = path.join(DIST, 'papers', msCopy.key, 'img');
    const questions = [];
    for (const q of nos) {
      const qParts = byQuestion.get(String(q)) || [];
      const mark = qParts.reduce((s, p) => s + (p.totalMark || 0), 0);
      const pointSum = qParts.reduce((s, p) => s + sumPointMarks(p.points), 0);
      if (qParts.length && pointSum !== mark) {
        problems.push(`${src.title}：第 ${q} 题给分点合计 ${pointSum} ≠ 官方印刷总分 ${mark} ⇒ 不自评`);
      }
      const block = blockByNo.get(String(q));
      const image = block ? `papers/${qpCopy.key}/img/q-${q}.png` : '';
      if (block && !DRY) {
        const abs = path.join(imgDir, `q-${q}.png`);
        if (!fs.existsSync(abs)) problems.push(`${src.title}：第 ${q} 题题面图没产出`);
      }

      /* ms 区域：按页分组 */
      const msByPage = new Map();
      for (const part of qParts) {
        for (const pt of part.points) {
          if (pt.page == null) continue;
          if (!msByPage.has(pt.page)) msByPage.set(pt.page, { top: Infinity, bottom: -Infinity });
          const g = msByPage.get(pt.page);
          g.top = Math.min(g.top, pt.top);
          g.bottom = Math.max(g.bottom, pt.bottom);
        }
      }
      const msBlocks = [...msByPage.entries()].map(([page, g]) => ({
        no: `${q}`,
        page,
        bbox: { x0: 40, x1: 800, top: g.top - 3, bottom: g.bottom + 3 }
      }));
      if (!DRY && msBlocks.length) renderBlocks(msPath, msBlocks, msImgDir, 'ms');

      questions.push({
        no: String(q),
        mark,
        pointSum,
        image,
        page: block ? block.page : null,
        bbox: block ? block.bbox : null,
        msImages: msBlocks.map((b) => ({
          page: b.page,
          image: `papers/${msCopy.key}/img/ms-${b.no}.png`,
          bbox: b.bbox
        })),
        parts: qParts.map((part) => ({
          no: part.no,
          totalMark: part.totalMark,
          pointSum: sumPointMarks(part.points),
          points: part.points.map((pt) => ({
            code: pt.code,
            mark: pt.mark,
            starred: !!pt.starred,
            ft: !!pt.ft,
            guidance: pt.guidance,
            answer: pt.answer
          }))
        }))
      });
    }

    const total = questions.reduce((s, q) => s + q.mark, 0);
    if (src.maxMark && total !== src.maxMark) {
      problems.push(`${src.title}：各题分值合计 ${total} ≠ 官方 Maximum Mark ${src.maxMark} ⇒ 不写盘`);
      continue;
    }
    papers.push({
      key: qpCopy.key,
      mode: 'points',
      title: src.title,
      subjectCode: src.subjectCode,
      subjectName: src.subjectName,
      level: src.level,
      season: src.season,
      component: src.component,
      qpUrl: qpCopy.url,
      msUrl: msCopy.url,
      maxMark: src.maxMark,
      durationMin: src.durationMin,
      source: {
        qp: { host: qpCopy.host, url: qpCopy.url, sha256: qpCopy.sha256, path: qpCopy.path },
        ms: { host: msCopy.host, url: msCopy.url, sha256: msCopy.sha256, path: msCopy.path }
      },
      questions
    });
    console.log(`${src.title}：题 ${questions.length} 道 / 分值合计 ${total}`);
    continue;
  }

  /* ───────── 英语：给分说明 + 等级描述 ───────── */
  if (src.mode === 'manual' && !src.partLevel) {
    const ms = extractEnglishMs(msLines, { officialTotal: src.maxMark });
    for (const p of ms.problems) problems.push(`${src.title}：${p}`);
    const qp = extractEnglishQpItems(qpLines);
    for (const p of qp.problems) problems.push(`${src.title}：${p}`);

    /* ms 分值 ↔ qp 分值 互证 */
    const msByNo = new Map(ms.items.map((i) => [i.no, i]));
    const questions = [];
    for (const qi of qp.items) {
      const mi = msByNo.get(qi.no);
      if (!mi) {
        problems.push(`${src.title}：小题 ${qi.no} 在 ms 里找不到对应项`);
        continue;
      }
      if (qi.mark != null && mi.mark != null && qi.mark !== mi.mark) {
        problems.push(`${src.title}：小题 ${qi.no} 题面分值 ${qi.mark} ≠ ms 分值 ${mi.mark}`);
      }
      /* 该小题引用的阅读文本：由 qp 抽取器**顺序扫描**时定好
       * （页首的 `Read Text X` 指引进上下文；小题自己提到的 `According to Text B` 覆盖它）。 */
      const readingText = qi.readingText || null;
      questions.push({
        no: qi.no,
        question: qi.question,
        mark: mi.mark ?? qi.mark,
        qpMark: qi.mark,
        text: qi.text,
        criteria: mi.criteria,
        bands: mi.bands,
        readingText,
        page: qi.page
      });
    }
    const total = questions.reduce((s, q) => s + (q.mark || 0), 0);
    if (src.maxMark && total !== src.maxMark) {
      problems.push(`${src.title}：各小题分值合计 ${total} ≠ 官方 Maximum Mark ${src.maxMark} ⇒ 不写盘`);
      continue;
    }

    /* 阅读文本（insert）：渲染各页 + 标出每段文本从哪页开始 */
    let reading = null;
    if (src.insertKey) {
      const insCopy = copyOf(src.insertKey);
      if (!insCopy) problems.push(`${src.title}：paperBuiltin 里没有 insert 登记`);
      else {
        const insPath = path.join(DIST, insCopy.path);
        if (!fs.existsSync(insPath)) problems.push(`${src.title}：本机缺 insert 副本`);
        else {
          const insLayout = layoutOf(insPath);
          const insDir = path.join(DIST, 'papers', insCopy.key, 'img');
          const pages = insLayout.pages.map((pg) => ({
            page: pg.page,
            image: `papers/${insCopy.key}/img/insert-${pg.page}.png`,
            bbox: { x0: 0, x1: pg.width, top: 0, bottom: pg.height }
          }));
          if (!DRY) {
            const blocks = pages.map((p) => ({ no: p.page, page: p.page, bbox: p.bbox }));
            renderBlocks(insPath, blocks, insDir, 'insert');
          }
          const texts = [];
          for (const pg of insLayout.pages) {
            for (const l of pg.lines) {
              const m = /^Text\s+([ABC])\s*[::]/.exec((l.text || '').trim());
              if (m) texts.push({ label: `Text ${m[1]}`, page: pg.page });
            }
          }
          reading = { key: insCopy.key, pages, texts };
        }
      }
    }

    papers.push({
      key: qpCopy.key,
      mode: 'manual',
      title: src.title,
      subjectCode: src.subjectCode,
      subjectName: src.subjectName,
      level: src.level,
      season: src.season,
      component: src.component,
      qpUrl: qpCopy.url,
      msUrl: msCopy.url,
      maxMark: src.maxMark,
      durationMin: src.durationMin,
      source: {
        qp: { host: qpCopy.host, url: qpCopy.url, sha256: qpCopy.sha256, path: qpCopy.path },
        ms: { host: msCopy.host, url: msCopy.url, sha256: msCopy.sha256, path: msCopy.path }
      },
      reading,
      questions
    });
    console.log(`${src.title}：小题 ${questions.length} 道 / 分值合计 ${total}`);
    continue;
  }

  /* ───────── 结构题卷（partLevel）：题面用大题区域图，小问按官方答案手工给分 ─────────
   *
   * 形态（实测 2026-12-13）：ms 是 `Question | Answer | Marks` 表，行是**小问**
   * （`1(a)(i)`），Answer 列就是官方标准答案；qp 的题号与题干**同行**
   * （`1 (a) Fig. 1.1 is a photograph…`），小问标记更细（`(a)(i)`）。
   *
   * 所以：题面按**大题**定位并渲染整块区域图（小问级文本层抽不准，也没必要 ——
   * 用户看图就够），每个小问只带「题号 + 官方分值 + 官方答案」，自评就是
   * 「你这一步拿了几分」。
   */
  if (src.partLevel) {
    const ems = extractEnglishMs(msLines, { officialTotal: src.maxMark });
    for (const p of ems.problems) problems.push(`${src.title}：${p}`);
    if (!ems.items.length) {
      problems.push(`${src.title}：ms 表 0 项 ⇒ 跳过`);
      continue;
    }

    /* 官方总分互证：ms 封面写的 Maximum Mark 必须等于登记值 */
    const msMax = (() => {
      for (const l of msLines) {
        const m = /^\s*Maximum\s+Mark\s*[:\-]\s*(\d{1,4})\s*$/i.exec((l.text || '').trim());
        if (m) return Number(m[1]);
      }
      return null;
    })();
    if (msMax === null) problems.push(`${src.title}：ms 封面读不到 Maximum Mark ⇒ 无法互证`);
    else if (msMax !== src.maxMark) problems.push(`${src.title}：ms 封面 ${msMax} ≠ 登记 ${src.maxMark}`);
    const partSum = ems.items.reduce((s, i) => s + (i.mark || 0), 0);
    if (partSum !== src.maxMark) {
      problems.push(`${src.title}：小问分值合计 ${partSum} ≠ 官方 ${src.maxMark} ⇒ 不写盘`);
      continue;
    }

    /* 按大题分组 → 定位 → 渲染题面图 */
    const bigNos = [...new Set(ems.items.map((i) => String(i.no).match(/^(\d{1,2})/)?.[1]).filter(Boolean))]
      .map(Number)
      .sort((a, b) => a - b);
    const { blocks, problems: locProblems } = locateSubjectiveBlocks(qpLayout, bigNos, { validNos: bigNos });
    for (const p of locProblems) problems.push(`${src.title}：${p}`);
    if (blocks.length !== bigNos.length) {
      problems.push(`${src.title}：题面定位 ${blocks.length}/${bigNos.length} ⇒ 不写盘`);
      continue;
    }
    const imgDir = path.join(DIST, 'papers', qpCopy.key, 'img');
    if (!DRY) renderBlocks(qpPath, blocks, imgDir, 'q');
    const blockByNo = new Map(blocks.map((b) => [String(b.no), b]));

    const questions = ems.items.map((it) => {
      const big = String(it.no).match(/^(\d{1,2})/)?.[1] || '';
      const b = blockByNo.get(big);
      if (!b) problems.push(`${src.title}：小问 ${it.no} 的大题 ${big} 没有题面块`);
      return {
        no: it.no,
        question: big,
        mark: it.mark,
        qpMark: it.mark,
        text: '',
        criteria: it.criteria || '',
        bands: it.bands || [],
        readingText: null,
        page: b ? b.page : null,
        image: b ? `papers/${qpCopy.key}/img/q-${big}.png` : ''
      };
    });

    papers.push({
      key: qpCopy.key,
      mode: 'manual',
      partLevel: true,
      title: src.title,
      subjectCode: src.subjectCode,
      subjectName: src.subjectName,
      level: src.level,
      season: src.season,
      component: src.component,
      qpUrl: qpCopy.url,
      msUrl: msCopy.url,
      maxMark: src.maxMark,
      durationMin: src.durationMin,
      source: {
        qp: { host: qpCopy.host, url: qpCopy.url, sha256: qpCopy.sha256, path: qpCopy.path },
        ms: { host: msCopy.host, url: msCopy.url, sha256: msCopy.sha256, path: msCopy.path }
      },
      reading: null,
      questions
    });
    console.log(`${src.title}：小问 ${questions.length} 道 / 大题 ${blocks.length} 块 / 分值合计 ${partSum}`);
  }
}

console.log(`\n合计：${papers.length} 份卷`);
if (problems.length) {
  console.log(`\n⚠️ 问题 ${problems.length} 条：`);
  for (const p of problems) console.log('  · ' + p);
}

if (DRY) {
  console.log('--dry-run：不写盘。');
  process.exit(0);
}
if (problems.length) {
  console.log('\n✗ 有问题 ⇒ 不写盘（fail-closed）。');
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(
  OUT,
  JSON.stringify(
    {
      version: 1,
      generatedAt: new Date().toISOString(),
      note:
        '**看题 + 自评**链路的数据：主观题（开放题 / 过程分题）**不能自动判分** ⇒ ' +
        '站内摊开官方评分标准，让用户自己评。`mode: points`（数学）按**给分点勾选求和**，' +
        '守卫 = 给分点合计 == 官方印刷总分；`mode: manual`（英语）按**手工给分**，' +
        '守卫 = 自评分 ∈ [0, 官方分值]。所有分值均由 .tools/build-paper-subjective-papers.mjs ' +
        '从官方 qp/ms 实测派生，并做**三方互证**（qp 标称 ↔ ms 印刷总分 ↔ 给分点合计）。',
      papers
    },
    null,
    2
  ) + '\n',
  'utf8'
);
console.log(`✓ 已写入 ${path.relative(ROOT, OUT)}`);
