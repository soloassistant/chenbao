#!/usr/bin/env node
/**
 * build-paper-subjective-papers.mjs —— 生成「**看题 + 自评**」链路的数据。
 *
 * ## 解决什么
 *
 * 客观题能自动判分；**开放题 / 过程分题**不能（官方给的是 M1/A1/B2 这类**给分点**，
 * 或者等级描述）。站内对这类卷的形态是：**摊开官方评分标准，让用户自己评**。
 *
 * ## 统一模型（2026-12-13 重构）
 *
 * 所有卷（22 份）都收敛成同一套结构：
 *
 *   · `groups[]`  —— **大题**（题面图挂在这里，只渲一次；英语卷没有图）
 *   · `questions[]` —— **自评单元**（= 官方一个小问 / 一道小题），
 *     每个单元带 `points[]`（**官方给分点**）+ `cap`（封顶 = 官方分值）
 *
 *   ⇒ 自评粒度统一为「**按给分点勾选**」：分数 = 勾中的给分点分值之和（封顶官方分值）。
 *
 * ## 三种 ms 形态（由 `paperSubjectiveSources.json` 的 `msShape` 决定）
 *
 *   · `codes`   —— 数学 9709/11、9709/21、9709/31：ms 是**给分码表**（`ms-mark-points.mjs`）
 *   · `table`   —— 结构题卷 18 份（生物/化学/物理/数学）：ms 是 `Question|Answer|Marks` 表
 *     （`award-points.mjs`：码型 / 内嵌码 / 括注 / 清单 / 兜底五族）
 *   · `wording` —— 英语 0500/11：ms 的**官方措辞**决定给分点
 *     （`award-points.mjs` 的 `englishAwardPoints`）
 *
 * ## 互证（**口径不是手写的，是算出来的**）
 *
 *   每个自评单元都要过三关，任一不过 ⇒ **整卷不写盘**（fail-closed）：
 *
 *   ① 给分点分值合计 vs 官方分值（`checkAwardUnit`：逐点族有各自的判据）
 *   ② 官方分值的来源互证：题面标称 `[N]` ↔ ms `Marks` 列 ↔ ms 封面 `Maximum Mark`
 *   ③ 单元分值合计 == 卷面官方总分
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
import { extractQpPartMarks } from './lib/qp-part-marks.mjs';
import {
  extractAwardPoints,
  checkAwardUnit,
  sumAwardMarks,
  englishAwardPoints
} from './lib/award-points.mjs';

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

/** ms 封面上的 `Maximum Mark: N`（官方声明之一）。 */
function msMaximumMark(lines) {
  for (const l of lines || []) {
    const m = /^\s*Maximum\s+Mark\s*[:\-]\s*(\d{1,4})\s*$/i.exec(String(l.text || '').trim());
    if (m) return Number(m[1]);
  }
  return null;
}

/** 自评单元的**所属大题**（`1(a)(i)` → `1`）。 */
function bigOf(no) {
  return String(no || '').match(/^(\d{1,2})/)?.[1] || '';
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

  const paper = {
    key: qpCopy.key,
    layout: src.msShape === 'wording' ? 'text' : 'image',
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
    groups: [],
    questions: []
  };

  /* ══════════════ 形态 A：数学给分码表（ms-mark-points） ══════════════ */
  if (src.msShape === 'codes') {
    const { parts, problems: mpProblems } = extractMarkPoints(msLines);
    for (const p of mpProblems) problems.push(`${src.title}：${p}`);

    const byQuestion = new Map();
    for (const part of parts) {
      const q = bigOf(part.no);
      if (!byQuestion.has(q)) byQuestion.set(q, []);
      byQuestion.get(q).push(part);
    }

    const nos = [...byQuestion.keys()].map(Number).sort((a, b) => a - b);
    const { blocks, problems: locProblems } = locateSubjectiveBlocks(qpLayout, nos, { validNos: nos });
    for (const p of locProblems) problems.push(`${src.title}：${p}`);
    const blockByNo = new Map(blocks.map((b) => [String(b.no), b]));

    const imgDir = path.join(DIST, 'papers', qpCopy.key, 'img');
    if (!DRY && blocks.length) renderBlocks(qpPath, blocks, imgDir, 'q');
    const msImgDir = path.join(DIST, 'papers', msCopy.key, 'img');

    for (const q of nos) {
      const qParts = byQuestion.get(String(q)) || [];
      const mark = qParts.reduce((s, p) => s + (p.totalMark || 0), 0);
      for (const part of qParts) {
        const pointSum = sumPointMarks(part.points);
        if (pointSum !== part.totalMark) {
          problems.push(`${src.title}：小问 ${part.no} 给分点合计 ${pointSum} ≠ 官方分值 ${part.totalMark} ⇒ 不自评`);
        }
        paper.questions.push({
          no: part.no,
          group: String(q),
          mark: part.totalMark,
          cap: part.totalMark,
          pointKind: 'code',
          pointReason: '',
          pointGroups: [{ id: 'g0', cap: part.totalMark }],
          points: part.points.map((pt) => ({
            code: pt.code,
            mark: pt.mark,
            text: pt.guidance || '',
            group: 'g0',
            starred: !!pt.starred,
            ft: !!pt.ft
          })),
          text: '',
          criteria: '',
          bands: [],
          readingText: null
        });
      }

      const block = blockByNo.get(String(q));
      const image = block ? `papers/${qpCopy.key}/img/q-${q}.png` : '';
      if (block && !DRY) {
        const abs = path.join(imgDir, `q-${q}.png`);
        if (!fs.existsSync(abs)) problems.push(`${src.title}：第 ${q} 题题面图没产出`);
      }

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

      paper.groups.push({
        no: String(q),
        mark,
        image,
        page: block ? block.page : null,
        bbox: block ? block.bbox : null,
        msImages: msBlocks.map((b) => ({
          page: b.page,
          image: `papers/${msCopy.key}/img/ms-${b.no}.png`,
          bbox: b.bbox
        }))
      });
    }

    const total = paper.questions.reduce((s, q) => s + (q.mark || 0), 0);
    if (src.maxMark && total !== src.maxMark) {
      problems.push(`${src.title}：各小问分值合计 ${total} ≠ 官方 Maximum Mark ${src.maxMark} ⇒ 不写盘`);
      continue;
    }
    papers.push(paper);
    console.log(`${src.title}：小问 ${paper.questions.length} 个 / 大题 ${paper.groups.length} 个 / 分值合计 ${total}`);
    continue;
  }

  /* ══════════════ 形态 B：英语措辞型（englishAwardPoints） ══════════════ */
  if (src.msShape === 'wording') {
    const ems = extractEnglishMs(msLines, { officialTotal: src.maxMark });
    for (const p of ems.problems) problems.push(`${src.title}：${p}`);
    if (!ems.items.length) {
      problems.push(`${src.title}：ms 表 0 项 ⇒ 跳过`);
      continue;
    }
    const msMax = msMaximumMark(msLines);
    if (msMax === null) problems.push(`${src.title}：ms 封面读不到 Maximum Mark ⇒ 无法互证`);
    else if (msMax !== src.maxMark) problems.push(`${src.title}：ms 封面 ${msMax} ≠ 登记 ${src.maxMark}`);

    const qp = extractEnglishQpItems(qpLines);
    for (const p of qp.problems) problems.push(`${src.title}：${p}`);
    const qpByNo = new Map(qp.items.map((i) => [i.no, i]));

    for (const it of ems.items) {
      const r = englishAwardPoints({
        mark: it.mark ?? 0,
        criteria: it.criteria || '',
        bulletGroups: (it.groups || []).map((g) => g.text)
      });
      const unit = {
        no: it.no,
        group: bigOf(it.no),
        mark: it.mark ?? 0,
        cap: it.mark ?? 0,
        pointKind: r.kind,
        pointReason: r.reason || '',
        pointGroups: r.groups || [],
        points: r.points.map((p) => ({
          code: p.code || '',
          mark: p.mark,
          text: p.text || '',
          group: p.group || 'g0'
        })),
        text: '',
        criteria: '',
        bands: it.bands || [],
        readingText: null
      };
      /* 官方给分说明里、**第一个项目符号之前**的那段 = 官方措辞（要点另列在 points 里） */
      const crit = String(it.criteria || '');
      const cut = crit.indexOf('•');
      unit.criteria = (cut >= 0 ? crit.slice(0, cut) : crit).trim();
      const qi = qpByNo.get(it.no);
      if (qi) {
        unit.text = String(qi.text || '').replace(/\n?[•·]\n?/g, ' ').replace(/\s{2,}/g, ' ').trim();
        unit.readingText = qi.readingText || null;
        unit.page = qi.page ?? null;
        if (qi.mark != null && it.mark != null && qi.mark !== it.mark) {
          problems.push(`${src.title}：小题 ${it.no} 题面分值 ${qi.mark} ≠ ms 分值 ${it.mark}`);
        }
      } else {
        problems.push(`${src.title}：小题 ${it.no} 在题面里找不到对应项`);
      }

      const sum = sumAwardMarks(unit.points);
      const chk = checkAwardUnit({ kind: unit.pointKind, points: unit.points, groups: unit.pointGroups, cap: unit.cap });
      if (!chk.ok) problems.push(`${src.title}：小题 ${it.no} 给分点合计 ${sum} vs 官方分值 ${unit.cap} ⇒ ${chk.reason}`);
      paper.questions.push(unit);
    }

    const total = paper.questions.reduce((s, q) => s + (q.mark || 0), 0);
    if (src.maxMark && total !== src.maxMark) {
      problems.push(`${src.title}：各小题分值合计 ${total} ≠ 官方 Maximum Mark ${src.maxMark} ⇒ 不写盘`);
      continue;
    }

    /* 大题分组 */
    const bigMarks = new Map();
    for (const q of paper.questions) {
      const big = q.group || q.no;
      bigMarks.set(big, (bigMarks.get(big) || 0) + (q.mark || 0));
    }
    paper.groups = [...bigMarks.entries()]
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([no, mark]) => ({ no, mark, image: '', page: null, bbox: null, msImages: [] }));

    /* 阅读文本（insert）：渲染各页 + 标出每段文本从哪页开始 */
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
          paper.reading = { key: insCopy.key, pages, texts };
        }
      }
    }

    papers.push(paper);
    console.log(`${src.title}：小题 ${paper.questions.length} 道 / 分值合计 ${total}`);
    continue;
  }

  /* ══════════════ 形态 C：结构题卷（Question|Answer|Marks 表） ══════════════ */
  {
    /* 官方分值的**外部锚**：题面（qp）上每个小问末尾印的 `[N]` */
    const qpParts = extractQpPartMarks(qpLines);
    for (const p of qpParts.problems) problems.push(`${src.title}：${p}`);
    const qpMarks = new Map(qpParts.parts.map((p) => [p.no, p.mark]));

    const msMax = msMaximumMark(msLines);
    if (msMax === null) problems.push(`${src.title}：ms 封面读不到 Maximum Mark ⇒ 无法互证`);
    else if (msMax !== src.maxMark) problems.push(`${src.title}：ms 封面 ${msMax} ≠ 登记 ${src.maxMark}`);

    const res = extractAwardPoints(msLines, { qpMarks });
    for (const p of res.problems) problems.push(`${src.title}：${p}`);
    if (!res.units.length) {
      problems.push(`${src.title}：ms 表 0 项 ⇒ 跳过`);
      continue;
    }

    for (const u of res.units) {
      const sum = sumAwardMarks(u.points);
      const chk = checkAwardUnit(u);
      if (!chk.ok) {
        problems.push(`${src.title}：小问 ${u.no} 给分点合计 ${sum} vs 官方分值 ${u.cap} ⇒ ${chk.reason}`);
        continue;
      }      paper.questions.push({
        no: u.no,
        group: bigOf(u.no),
        mark: u.mark,
        cap: u.cap,
        pointKind: u.kind,
        pointReason: u.reason || '',
        pointGroups: u.groups || [],
        points: u.points.map((p) => ({
          code: p.code || '',
          mark: p.mark,
          text: p.text || '',
          group: p.group || 'g0'
        })),
        text: '',
        /* 官方说明（`both units must be used at least once` 之类）—— 不是给分点，
         * 但要让人看得见 ⇒ 单列在「官方给分说明」里。 */
        criteria: (u.notes || []).join(' / '),
        bands: [],
        readingText: null
      });
    }

    const total = paper.questions.reduce((s, q) => s + (q.mark || 0), 0);
    if (src.maxMark && total !== src.maxMark) {
      problems.push(`${src.title}：各小问分值合计 ${total} ≠ 官方 Maximum Mark ${src.maxMark} ⇒ 不写盘`);
      continue;
    }

    /* 题面按大题定位 → 渲染区域图 */
    const bigNos = [...new Set(paper.questions.map((q) => q.group).filter(Boolean))].map(Number);
    const { blocks, problems: locProblems } = locateSubjectiveBlocks(qpLayout, bigNos, { validNos: bigNos });
    for (const p of locProblems) problems.push(`${src.title}：${p}`);
    if (blocks.length !== bigNos.length) {
      problems.push(`${src.title}：题面定位 ${blocks.length}/${bigNos.length} ⇒ 不写盘`);
      continue;
    }
    const imgDir = path.join(DIST, 'papers', qpCopy.key, 'img');
    if (!DRY) renderBlocks(qpPath, blocks, imgDir, 'q');
    const blockByNo = new Map(blocks.map((b) => [String(b.no), b]));

    const bigMarks = new Map();
    for (const q of paper.questions) {
      const big = q.group || q.no;
      bigMarks.set(big, (bigMarks.get(big) || 0) + (q.mark || 0));
    }
    paper.groups = [...bigMarks.entries()]
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([no, mark]) => {
        const b = blockByNo.get(no);
        return {
          no,
          mark,
          image: b ? `papers/${qpCopy.key}/img/q-${no}.png` : '',
          page: b ? b.page : null,
          bbox: b ? b.bbox : null,
          msImages: []
        };
      });

    papers.push(paper);
    console.log(`${src.title}：小问 ${paper.questions.length} 个 / 大题 ${paper.groups.length} 个 / 分值合计 ${total}`);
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
      version: 2,
      generatedAt: new Date().toISOString(),
      note:
        '**看题 + 自评**链路的数据：主观题（开放题 / 过程分题）**不能自动判分** ⇒ ' +
        '站内摊开官方评分标准，让用户自己评。**自评粒度统一为「按给分点」**：' +
        '每个自评单元（= 官方一个小问 / 一道小题）带 `points[]`（官方给分点）与 `cap`（封顶 = 官方分值），' +
        '分数 = 勾中的给分点分值之和（封顶官方分值）。所有分值均由 ' +
        '.tools/build-paper-subjective-papers.mjs 从官方 qp/ms 实测派生，并做**互证**' +
        '（给分点合计 vs 官方分值 / 题面标称 [N] ↔ ms Marks 列 ↔ ms 封面 Maximum Mark）。',
      papers
    },
    null,
    2
  ) + '\n',
  'utf8'
);
console.log(`✓ 已写入 ${path.relative(ROOT, OUT)}`);
