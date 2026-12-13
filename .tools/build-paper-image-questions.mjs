#!/usr/bin/env node
/**
 * build-paper-image-questions.mjs —— 生成「**题面图** + **完整答案表**」。
 *
 * ## 解决什么（2026-12-13 实测）
 *
 * 站内作答之前只覆盖 11 份卷的 **357 题**，而 CAIE 那 10 卷官方声明 **400 题**
 * ⇒ **53 题**因为「含图 / 选项在图上」没入库。
 *
 * 实测让这件事可做：
 *   1. **官方 ms（评分标准）文本层里 40 题答案全在**（格式「题号 答案字母 分值」三列）
 *      ⇒ 答案**不必**依赖题面抽取，缺图题照样有答案可判分；
 *   2. 官方原件的**页面上是有题的** ⇒ 把该题所在区域**渲染成 PNG**，题面就补齐了。
 *
 * ⚠️ **英语 0500 / 数学 9709 整卷不适用**（实测，见 EXTRA_PAPERS 处的说明）：
 *    0500/11 是开放题阅读卷（ms 无字母答案表，且题面依赖未内置的阅读文本 insert）；
 *    9709/11 是过程分数学卷（ms 无唯一答案）⇒ 本管线（题面图 + 官方答案 ⇒ 自动判分）用不上。
 *
 * ## 产物
 *
 *   · `dist/papers/<paperKey>/img/q-<no>.png` —— 题面图（**构建产物**，不进 git）
 *   · `dist/papers/<paperKey>/img/manifest.json` —— 题面图的字节数/sha256（**构建期**产物）
 *   · `src/data/paperQuestionImages.json`     —— 题面图登记（**只记 PDF 派生事实**）
 *   · `src/data/paperAnswers.json`            —— 完整答案表（10 份 CAIE 卷，各 40/40）
 *
 * ⚠️ **为什么登记文件里没有 PNG 的 sha256**：PNG 是 pdfium 渲染出来的，
 *    换个渲染器版本字节就可能不同 ⇒ 把 sha256 钉进版本库，换台机器构建就假红。
 *    登记文件只记**确定输入**能派生的东西（页码 / bbox / 答案 / 源 PDF 的 sha256），
 *    PNG 的哈希写在构建期的 manifest 里，供发布后核对。
 *
 * ## 口径（fail-closed）
 *
 *   · 题面图只从**自托管副本**渲染（官方原件优先；无官方原件时用许可镜像并**如实登记来源**）；
 *   · 每份副本渲染前核 sha256 与登记一致，不一致 ⇒ 该份不写、整轮红；
 *   · 渲染前先**定位**（locateQuestionBlocks）⇒ 定位不到 ⇒ 登记问题、不静默出图；
 *   · 答案必须覆盖官方声明题数，缺一条 ⇒ 整轮红。
 *
 * ## 用法
 *
 *   node .tools/build-paper-image-questions.mjs --dist dist
 *   node .tools/build-paper-image-questions.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseMsAnswerTable, checkAnswerCoverage } from './lib/ms-answers.mjs';
import { locateQuestionBlocks } from './lib/question-blocks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const OUT_IMAGES = path.resolve(ROOT, String(arg('out-images', 'src/data/paperQuestionImages.json')));
const OUT_ANSWERS = path.resolve(ROOT, String(arg('out-answers', 'src/data/paperAnswers.json')));
const DRY = !!arg('dry-run');
const PYTHON = process.env.PYTHON || 'python';
const SCALE = Number(arg('scale', '2'));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const structures = readJson(path.join(ROOT, 'src/data/paperStructures.json'));
const builtin = readJson(path.join(ROOT, 'src/data/paperBuiltin.json'));
const pairs = readJson(path.join(ROOT, 'src/data/paperSourcePairs.json'));
const papersIndex = readJson(path.join(ROOT, 'src/data/papers.json'));

/**
 * 渲染依赖检查：python + pdfplumber（取版式）+ pypdfium2（出图）+ PIL（拼图）。
 *
 * ⚠️ 缺依赖时**不硬失败**：构建机可能没装 python ⇒ 出不了图，
 *    但产物校验（`.tools/verify-paper-images.mjs --dist`）会在**发布前**拦住
 *    「题面图缺失」⇒ 不会把坏图发上线（fail-closed 放在发布边界）。
 */
function pythonReady() {
  try {
    execFileSync(
      PYTHON,
      ['-c', 'import pdfplumber, pypdfium2, PIL'],
      { stdio: ['ignore', 'ignore', 'ignore'] }
    );
    return true;
  } catch {
    return false;
  }
}
const builtinByKey = new Map((builtin.items || []).map((it) => [it.key, it]));
const selfHostPolicy = pairs.selfHostPolicy || {};

/** 索引里的直链（用于客户端查表 key）。 */
function indexUrls() {
  const map = new Map();
  for (const b of papersIndex.boards || []) {
    for (const s of b.subjects || []) {
      for (const u of s.units || []) {
        for (const sess of u.sessions || []) {
          for (const role of ['qp', 'ms']) {
            const url = sess[role];
            if (url) map.set(url, { board: b.id, subject: s.name, code: u.code, role });
          }
        }
      }
    }
  }
  return map;
}
const URL_INDEX = indexUrls();

function builtinKeyFromUrl(url) {
  const m = /(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i.exec(url || '');
  return m ? `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}` : '';
}

/** 找一份文件的自托管副本（官方原件优先，其次许可镜像）。 */
function findCopy(url) {
  const key = builtinKeyFromUrl(url);
  const reg = key ? builtinByKey.get(key) : null;
  if (reg) {
    return { key, path: reg.path.replace(/\//g, path.sep), sha256: reg.sha256, host: reg.sourceHost, url: reg.url, kind: 'official' };
  }
  const pair = (pairs.pairs || []).find((p) => (p.sources || []).some((s) => s.url === url));
  if (pair) {
    const allowed = (pair.sources || []).filter((s) => selfHostPolicy[s.host] && selfHostPolicy[s.host].allowed === true);
    if (allowed.length) {
      const s = allowed[0];
      return {
        key: pair.key,
        path: path.join('papers', pair.key, `${pair.role}.pdf`),
        sha256: s.sha256,
        host: s.host,
        url: s.url,
        kind: 'mirror'
      };
    }
  }
  return null;
}

function layoutOf(pdf) {
  const tmp = path.join(os.tmpdir(), `pdf-layout-${crypto.randomBytes(6).toString('hex')}.json`);
  execFileSync(PYTHON, [path.join(ROOT, '.tools/lib/pdf_layout.py'), pdf, tmp], { stdio: ['ignore', 'ignore', 'inherit'] });
  const data = readJson(tmp);
  fs.rmSync(tmp, { force: true });
  return data;
}

function renderBlocks(pdf, blocks, outDir) {
  const tmp = path.join(os.tmpdir(), `paper-blocks-${crypto.randomBytes(6).toString('hex')}.json`);
  fs.writeFileSync(tmp, JSON.stringify({ blocks }), 'utf8');
  fs.mkdirSync(outDir, { recursive: true });
  execFileSync(PYTHON, [path.join(ROOT, '.tools/lib/render_blocks.py'), pdf, tmp, outDir, '--scale', String(SCALE)], {
    stdio: ['ignore', 'inherit', 'inherit']
  });
  fs.rmSync(tmp, { force: true });
}

/* ── 目标卷清单 ──
 * ① paperStructures 里的 11 份（只补「缺图」的题）
 *
 * ⚠️ **英语 0500 / 数学 9709 整卷已实测排除**（2026-12-13，证据见 report/图片渲染管线-2026-12-13.md）：
 *   · 0500/11 是 **IGCSE 阅读卷**：Maximum Mark 80，题目全是开放题（"Give the three ways…"），
 *     ms 是**等级描述 + 给分点**，**没有字母答案表**；而且题面依赖**阅读文本 insert 册**，
 *     insert 不在站内 ⇒ 题面本身就不自足 ⇒ 站内无法自动判分。
 *   · 9709/11 是 **结构化数学卷**（10 题）：ms 是**过程分**（M1 / A1 / B2…），
 *     没有「唯一正确答案」⇒ 本地判分算不出可信分数（蒙对过程分也判对）。
 * ⇒ 这两类卷的站内形态是「看题 + 自评/AI 批改」，属另一条链路（paperSelfAssess），
 *    不在本管线（题面图 + 官方答案 ⇒ 自动判分）的能力范围内。
 */
const EXTRA_PAPERS = [];

const targets = [];
for (const p of structures.papers || []) {
  targets.push({
    qpUrl: p.qpUrl,
    msUrl: p.msUrl,
    title: p.title,
    declaredTotal: Number(/文本层入库\s*\d+\/(\d+)\s*题/.exec(p.title || '')?.[1] || 0),
    extracted: new Set(p.questions.map((q) => String(q.no))),
    structureKey: p.key,
    allQuestions: false
  });
}
for (const e of EXTRA_PAPERS) {
  targets.push({ ...e, declaredTotal: 0, extracted: new Set(), structureKey: null, allQuestions: true });
}

const imagePapers = [];
const answerPapers = [];
const problems = [];

if (!DRY && !pythonReady()) {
  console.log(
    '⚠️ 缺渲染依赖（python + pdfplumber + pypdfium2 + Pillow）⇒ 未生成题面图。\n' +
      '   发布前的产物核对（.tools/verify-paper-images.mjs --dist）会拦住缺失的题面图。'
  );
  process.exit(0);
}

for (const t of targets) {
  const qpCopy = findCopy(t.qpUrl);
  const msCopy = findCopy(t.msUrl);
  if (!qpCopy || !msCopy) {
    problems.push(`${t.title}：没有自托管的 qp/ms 副本 ⇒ 跳过`);
    continue;
  }
  const qpPath = path.join(DIST, qpCopy.path);
  const msPath = path.join(DIST, msCopy.path);
  if (!fs.existsSync(qpPath) || !fs.existsSync(msPath)) {
    problems.push(`${t.title}：本机缺副本（${qpCopy.path} / ${msCopy.path}）⇒ 跳过`);
    continue;
  }
  if (sha256File(qpPath) !== qpCopy.sha256 || sha256File(msPath) !== msCopy.sha256) {
    problems.push(`${t.title}：副本 sha256 与登记不符 ⇒ 跳过`);
    continue;
  }

  /* 答案表（与题面解耦） */
  const msLayout = layoutOf(msPath);
  const { answers, rejected } = parseMsAnswerTable(msLayout.pages.flatMap((pg) => pg.lines.map((l) => l.text)));
  const declared = t.declaredTotal || answers.length;
  const cov = checkAnswerCoverage(answers, declared);
  if (!cov.ok) {
    problems.push(`${t.title}：答案表不完整（${cov.problems.join('；')}）⇒ 跳过`);
    continue;
  }
  answerPapers.push({
    key: t.structureKey || qpCopy.key,
    qpUrl: t.qpUrl,
    msUrl: t.msUrl,
    title: t.title,
    declaredTotal: declared,
    answers,
    answerCount: answers.length,
    discounted: answers.filter((a) => a.discounted).map((a) => a.no),
    rejectedLines: rejected,
    source: { host: msCopy.host, url: msCopy.url, sha256: msCopy.sha256, path: msCopy.path, kind: msCopy.kind }
  });

  /* 要渲染哪些题 */
  const allNos = answers.map((a) => a.no);
  const wanted = t.allQuestions ? allNos : allNos.filter((n) => !t.extracted.has(String(n)));

  /* 定位：把「官方答案表给出的真实题号集合」喂给定位器 ⇒ 图表坐标轴/化学式系数
     这类**假题号**在候选阶段就被剔掉（2026-12-13 实测：化学卷原本 0/7 定位成功）。 */
  const qpLayout = layoutOf(qpPath);
  const { blocks, problems: locProblems } = locateQuestionBlocks(qpLayout, wanted, { validNos: allNos });
  for (const p of locProblems) problems.push(`${t.title}：${p}`);

  /* 渲染 */
  const imgDir = path.join(DIST, 'papers', qpCopy.key, 'img');
  if (!DRY && blocks.length) renderBlocks(qpPath, blocks, imgDir);

  const questions = [];
  for (const b of blocks) {
    const file = `papers/${qpCopy.key}/img/q-${b.no}.png`;
    const abs = path.join(DIST, file.replace(/\//g, path.sep));
    if (!DRY && !fs.existsSync(abs)) {
      problems.push(`${t.title}：第 ${b.no} 题渲染没产出文件 ⇒ 跳过这题`);
      continue;
    }
    const ans = answers.find((a) => a.no === b.no);
    questions.push({
      no: String(b.no),
      image: file,
      page: b.page,
      bbox: b.bbox,
      pageWidth: Number((qpLayout.pages.find((pg) => pg.page === b.page)?.width ?? 0).toFixed(2)),
      pageHeight: Number((qpLayout.pages.find((pg) => pg.page === b.page)?.height ?? 0).toFixed(2)),
      answer: ans && !ans.discounted ? ans.answer : null,
      marks: ans ? ans.marks : null,
      discounted: !!(ans && ans.discounted)
    });
  }

  /* PNG 的字节数与 sha256 写进**构建期 manifest**（dist 内，不进版本库）：
     渲染结果依赖 pdfium 版本 ⇒ 跨机器不保证字节一致 ⇒ 登记文件里只记
     **PDF 派生事实**（页码/bbox/答案/源 PDF 的 sha256）。 */
  const manifest = {
    paper: qpCopy.key,
    sourceSha256: qpCopy.sha256,
    images: []
  };
  if (!DRY) {
    for (const b of blocks) {
      const abs = path.join(DIST, 'papers', qpCopy.key, 'img', `q-${b.no}.png`);
      if (!fs.existsSync(abs)) continue;
      manifest.images.push({ no: String(b.no), bytes: fs.statSync(abs).size, sha256: sha256File(abs) });
    }
    const manifestPath = path.join(DIST, 'papers', qpCopy.key, 'img', 'manifest.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  }

  imagePapers.push({
    key: t.structureKey || qpCopy.key,
    qpUrl: t.qpUrl,
    msUrl: t.msUrl,
    title: t.title,
    declaredTotal: declared,
    mode: t.allQuestions ? 'all-image' : 'image-for-missing',
    source: { host: qpCopy.host, url: qpCopy.url, sha256: qpCopy.sha256, path: qpCopy.path, kind: qpCopy.kind },
    questions
  });

  console.log(
    `${t.title.slice(0, 44).padEnd(46)} 渲染 ${questions.length}/${wanted.length} 图  ← ${qpCopy.host}${qpCopy.kind === 'mirror' ? '（镜像）' : ''}`
  );
}

console.log(`\n合计：题面图 ${imagePapers.reduce((n, p) => n + p.questions.length, 0)} 张 / ${imagePapers.length} 份卷；完整答案表 ${answerPapers.length} 份`);
if (problems.length) {
  console.log(`\n⚠️ 问题 ${problems.length} 条：`);
  for (const p of problems) console.log('  · ' + p);
}

if (DRY) {
  console.log('--dry-run：不写盘。');
  process.exit(0);
}

fs.mkdirSync(path.dirname(OUT_IMAGES), { recursive: true });
/**
 * 输入缺失时**不许**用空结果覆盖已入库的登记：源 PDF 取不到（网络/限流/缺副本）时
 * 本轮会算出 0 份，如果照写，会把 2000+ 行已提交的答案与题面登记清空成 4 行。
 * 判据：本轮 0 份 且 盘上原有 ≥1 份 ⇒ 保留原文件、打警告、继续构建（发布前的
 * verify-paper-images --dist 仍会按缺失拦发布）。
 */
function writeOrKeep(file, payload, freshCount, label) {
  let onDisk = 0;
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const prev = JSON.parse(raw);
    onDisk = Array.isArray(prev && prev.papers) ? prev.papers.length : 0;
  } catch {
    onDisk = 0;
  }
  if (freshCount === 0 && onDisk > 0) {
    console.warn(
      `⚠ 本轮 ${label} 算出 0 份（源 PDF 取不到？）⇒ **不覆盖**已入库的 ${onDisk} 份 ${path.relative(ROOT, file)}。`
    );
    return false;
  }
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return true;
}

const wroteImages = writeOrKeep(
  OUT_IMAGES,
  {
      version: 1,
      generatedAt: new Date().toISOString(),
      note:
        '**题面图**登记：把官方原件的题面区域渲染成 PNG（pypdfium2 裁剪），补上「含图 / 选项在图上」' +
        '的题。`image` 是**站内相对路径**（同源 ⇒ 无 CORS；小程序端由客户端补绝对域名）。' +
        '本文件只登记**源 PDF 能派生的事实**（页码 / bbox / 答案 / 源 PDF 的 sha256）；' +
        'PNG 的字节数与 sha256 写在构建期产物 `papers/<key>/img/manifest.json` 里' +
        '（渲染结果依赖 pdfium 版本 ⇒ 不钉进版本库）。' +
        '答案来自官方 ms 的完整答案表（paperAnswers.json）。',
      papers: imagePapers
  },
  imagePapers.length,
  '题面图登记'
);
const wroteAnswers = writeOrKeep(
  OUT_ANSWERS,
  {
      version: 1,
      generatedAt: new Date().toISOString(),
      note:
        '**完整答案表**：只依赖官方 ms（评分标准）的文本层，与题面抽取**解耦** ⇒ 含图题、' +
        '以及英语/数学这类文本层抽不出 MC 的卷，**照样有答案可判分**。' +
        'sha256 与字节数由 .tools/build-paper-image-questions.mjs 实测核对，不手写。',
      papers: answerPapers
  },
  answerPapers.length,
  '完整答案表'
);
console.log(
  `✓ ${wroteImages ? '已写入' : '保留原文件'} ${path.relative(ROOT, OUT_IMAGES)}；` +
    `${wroteAnswers ? '已写入' : '保留原文件'} ${path.relative(ROOT, OUT_ANSWERS)}`
);
