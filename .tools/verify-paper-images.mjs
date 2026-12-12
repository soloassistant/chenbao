#!/usr/bin/env node
/**
 * verify-paper-images —— 「题面图」管线的门禁（2026-12-13）。
 *
 * ## 它守什么
 *
 * 这条管线的失败模式都很安静：
 *
 *   A. **数据层**（读已提交的登记文件，零网络）
 *      A1 登记文件结构完整（版本 / 卷 / 题 / 路径）
 *      A2 每道图题的题号 = 「官方答案表题号 − 文本层已有题号」的**差集**（不多不少）
 *      A3 图题的答案 = 官方答案表里同题号的答案（作废题答案必须为空）
 *      A4 图题题号与文本层题号**不重叠**
 *      A5 图题答案与**文本层已有答案**逐题一致（两条独立抽取路径互证）
 *      A6 bbox 在页面范围内；图片路径与登记的源文件同目录
 *      A7 合并后题数 = 官方声明题数；作废题单独记账（不计分）
 *   B. **行为层**（构造输入打靶共享纯函数，**不读源码找符号**）
 *      B1 题号重复时不重复添加
 *      B2 按题号排序（不是追加到末尾）
 *      B3 官方作废题：分值 0、答案空
 *      B4 图题选项固定 A–D、答案是官方字母（可复用既有客观题判分）
 *      B5 图片地址：H5 相对同源 / 小程序绝对地址 / 无登记则空串
 *      B6 登记解析容错：坏数据只丢那一条
 *   C. **端到端**（真实登记 + 真实结构层 ⇒ 站内卷面）
 *      C1 每份卷合并后题数 = 官方声明题数，总分 = 计分题数
 *      C2 每道图题都能解析出站内图片地址
 *
 * ## 发布目录模式（`--dist`）
 *
 * 加 `--dist`（可带目录，或用 `PUBLISH_DIR` 环境变量）时，**额外**核对**产物**：
 * 每道图题在发布目录里都要有对应的 PNG（非空 + PNG 文件头正确）。
 * 这一段只在发布流程里跑（发布目录存在）；CI 的静态段不带 `--dist` ⇒ 不涉及产物。
 * ⇒ 缺产物 ⇒ 发布被拦住（fail-closed），不会把「点了没反应」的图发上线。
 *
 * ## 为什么数字是派生的
 *
 * 门禁里**不写死**「53 张图」「40 题」这种数字：
 * 官方声明题数取自 `paperAnswers.json`（来自官方 ms 的答案表），
 * 文本层已有题号取自 `paperStructures.json` ⇒ 差集才是应补的图题。
 * 登记文件多一张、少一张、题号错一个，**这里都会红**。
 *
 * ## 判别力
 *
 * 配套变异用例 `.tools/mutations-paper-images.mjs`（每条变异都必须让本门禁变红）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { locateQuestionBlocks } from './lib/question-blocks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));

const readJson = (rel) => {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
};

let checks = 0;
let failures = 0;
const failList = [];

function ok(cond, label, detail) {
  checks += 1;
  if (cond) {
    console.log(`  ✓ ${label}`);
  } else {
    failures += 1;
    failList.push(label + (detail ? ` — ${detail}` : ''));
    console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n── ${title} ──`);
}

/* ────────────────────────── 载入共享纯函数 ────────────────────────── */

async function loadImpl() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-images-'));
  const out = path.join(tmp, 'impl.cjs');
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/paperImageQuestions.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') }
  });
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  return requireRepo(out);
}

const IMPL = await loadImpl();

const imagesRaw = readJson('src/data/paperQuestionImages.json');
const answersRaw = readJson('src/data/paperAnswers.json');
const structuresRaw = readJson('src/data/paperStructures.json');

const structureList = Array.isArray(structuresRaw?.papers)
  ? structuresRaw.papers
  : Object.entries(structuresRaw?.papers || {}).map(([key, value]) => ({ key, ...value }));
const structureByKey = new Map(structureList.map((s) => [s.key, s]));

/* ────────────────────────── A. 数据层 ────────────────────────── */

section('A. 数据层（读已提交登记，零网络）');

ok(!!imagesRaw && imagesRaw.version === 1, 'A0 题面图登记存在且版本为 1');
ok(!!answersRaw && answersRaw.version === 1, 'A0 完整答案表存在且版本为 1');
ok(
  Array.isArray(imagesRaw?.papers) && imagesRaw.papers.length > 0,
  'A0 题面图登记里有卷'
);
ok(
  Array.isArray(answersRaw?.papers) && answersRaw.papers.length > 0,
  'A0 完整答案表里有卷'
);

const imagePapers = IMPL.parsePaperImagePapers(imagesRaw);
const answerPapers = Array.isArray(answersRaw?.papers) ? answersRaw.papers : [];
const answerByKey = new Map(answerPapers.map((p) => [p.key, p]));

ok(
  imagePapers.length === answerPapers.length,
  'A1 图题登记与答案表覆盖同一批卷',
  `图题 ${imagePapers.length} 份 / 答案 ${answerPapers.length} 份`
);

let totalImageQuestions = 0;
let totalDeclared = 0;
let totalTextQuestions = 0;
let totalDiscounted = 0;

for (const paper of imagePapers) {
  const ap = answerByKey.get(paper.key);
  const sp = structureByKey.get(paper.key);
  const label = paper.title.slice(0, 30);

  if (!ap) {
    ok(false, `A1 ${label} 有完整答案表`);
    continue;
  }
  if (!sp) {
    ok(false, `A1 ${label} 有对应的结构化卷面`);
    continue;
  }

  const declared = ap.answers.length;
  const textNos = new Set((sp.questions || []).map((q) => String(q.no)));
  const expectedMissing = ap.answers.map((a) => String(a.no)).filter((n) => !textNos.has(n));
  const imageNos = paper.questions.map((q) => q.no);

  totalDeclared += declared;
  totalTextQuestions += textNos.size;
  totalImageQuestions += paper.questions.length;

  ok(paper.declaredTotal === declared, `A2 ${label} 声明题数与答案表一致`, `登记 ${paper.declaredTotal} / 答案表 ${declared}`);
  ok(
    imageNos.length === expectedMissing.length &&
      expectedMissing.every((n) => imageNos.includes(n)),
    `A2 ${label} 图题题号 = 声明题号 − 文本层题号（差集）`,
    `期望 ${expectedMissing.length} 题 / 实际 ${imageNos.length} 题`
  );
  ok(
    new Set(imageNos).size === imageNos.length,
    `A4 ${label} 图题题号不重复`
  );
  ok(
    imageNos.every((n) => !textNos.has(n)),
    `A4 ${label} 图题与文本层题号不重叠`
  );

  /* A3 答案一致（图题 vs 官方答案表） */
  const msByNo = new Map(ap.answers.map((a) => [String(a.no), a]));
  const answerMismatch = paper.questions.filter((q) => {
    const ms = msByNo.get(q.no);
    if (!ms) return true;
    if (q.discounted) return q.answer !== null;
    return q.answer !== ms.answer;
  });
  ok(answerMismatch.length === 0, `A3 ${label} 图题答案与官方答案表一致`, answerMismatch.map((q) => `Q${q.no}`).join(','));

  /* A5 图题答案 vs 文本层已有答案（两条独立抽取路径互证） */
  const optAnswer = (q) => {
    const opts = q.options || [];
    const ans = q.answer || [];
    const idx = opts.findIndex((o) => ans.includes(o));
    return idx < 0 ? null : String.fromCharCode(65 + idx);
  };
  const crossMismatch = [];
  for (const q of sp.questions || []) {
    const no = String(q.no);
    const ms = msByNo.get(no);
    if (!ms) continue;
    const letter = optAnswer(q);
    if (!letter) continue;
    if (letter !== ms.answer) crossMismatch.push(`Q${no}(结构 ${letter} / ms ${ms.answer})`);
  }
  ok(
    crossMismatch.length === 0,
    `A5 ${label} 文本层答案与官方答案表逐题一致`,
    crossMismatch.slice(0, 4).join(' ')
  );

  /* A6 bbox 与路径 */
  const bboxBad = paper.questions.filter(
    (q) =>
      !(
        q.bbox.x0 >= 0 &&
        q.bbox.x1 > q.bbox.x0 &&
        q.bbox.top >= 0 &&
        q.bbox.bottom > q.bbox.top &&
        (!q.pageWidth || q.bbox.x1 <= q.pageWidth + 1) &&
        (!q.pageHeight || q.bbox.bottom <= q.pageHeight + 1)
      )
  );
  ok(bboxBad.length === 0, `A6 ${label} bbox 在页面范围内`, bboxBad.map((q) => `Q${q.no}`).join(','));

  const dir = paper.source.path ? path.basename(path.dirname(paper.source.path)) : '';
  const pathBad = paper.questions.filter((q) => q.image !== `papers/${dir}/img/q-${q.no}.png`);
  ok(
    dir && pathBad.length === 0,
    `A6 ${label} 图片路径与登记的源文件同目录`,
    pathBad.map((q) => `Q${q.no}`).join(',')
  );

  /* A7 作废题记账 */
  const discounted = paper.questions.filter((q) => q.discounted);
  totalDiscounted += discounted.length;
  const msDiscounted = (ap.discounted || []).map(String).sort();
  ok(
    discounted.map((q) => q.no).sort().join(',') === msDiscounted.join(','),
    `A7 ${label} 作废题与官方答案表一致`,
    `图题 ${discounted.map((q) => q.no).join(',')} / ms ${msDiscounted.join(',')}`
  );
}

/* ────────────────────────── B. 行为层（构造输入） ────────────────────────── */

section('B. 行为层（构造输入打靶共享纯函数）');

const mkImageQuestion = (over = {}) => ({
  no: '3',
  image: 'papers/9702_s24_qp_11/img/q-3.png',
  page: 3,
  bbox: { x0: 10, x1: 585, top: 100, bottom: 200 },
  pageWidth: 595,
  pageHeight: 842,
  answer: 'C',
  marks: 1,
  discounted: false,
  ...over
});
const mkPaper = (questions) => ({
  key: 'k',
  qpUrl: 'https://example.test/qp.pdf',
  msUrl: 'https://example.test/ms.pdf',
  title: '构造卷',
  declaredTotal: 40,
  mode: 'image-for-missing',
  source: { host: 'h', url: 'u', sha256: 's', path: 'papers/k/qp.pdf', kind: 'official' },
  questions
});

/* B1 题号重复 ⇒ 不重复添加 */
{
  const base = [{ no: '5', mark: 1, kind: 'mc', stem: 'x', options: ['A'], answer: ['A'], command: '', pageIndex: 0 }];
  const merged = IMPL.mergePaperImageQuestions(base, mkPaper([mkImageQuestion({ no: '5' })]));
  ok(merged.length === 1 && merged[0].no === '5', 'B1 题号重复时不重复添加', `合并后 ${merged.length} 题`);
}

/* B2 按题号排序 */
{
  const base = [
    { no: '10', mark: 1, kind: 'mc', stem: '', options: ['A'], answer: ['A'], command: '', pageIndex: 0 },
    { no: '2', mark: 1, kind: 'mc', stem: '', options: ['A'], answer: ['A'], command: '', pageIndex: 0 }
  ];
  const merged = IMPL.mergePaperImageQuestions(base, mkPaper([mkImageQuestion({ no: '5' })]));
  ok(
    merged.map((q) => q.no).join(',') === '2,5,10',
    'B2 图题按题号插进列表（不是追加到末尾）',
    merged.map((q) => q.no).join(',')
  );
}

/* B3 官方作废题：分值 0、答案空 */
{
  const merged = IMPL.mergePaperImageQuestions([], mkPaper([mkImageQuestion({ no: '3', discounted: true })]));
  ok(merged[0].mark === 0, 'B3 作废题分值记 0', `实际 ${merged[0].mark}`);
  ok(merged[0].answer.length === 0, 'B3 作废题不记答案', JSON.stringify(merged[0].answer));
}

/* B4 选项与答案 */
{
  const merged = IMPL.mergePaperImageQuestions([], mkPaper([mkImageQuestion({ no: '3', answer: 'C' })]));
  ok(merged[0].kind === 'mc', 'B4 图题按客观题（mc）处理');
  ok(merged[0].options.join('') === 'ABCD', 'B4 图题选项固定 A–D', merged[0].options.join(','));
  ok(merged[0].answer.join('') === 'C', 'B4 图题答案是官方答案字母', merged[0].answer.join(','));
  ok(merged[0].pageIndex === 2, 'B4 图题页号换算成 0 基', String(merged[0].pageIndex));
}

/* B5 图片地址 */
{
  const rel = 'papers/9702_s24_qp_11/img/q-3.png';
  ok(IMPL.paperImageUrlFor(rel, 'h5') === `./${rel}`, 'B5 H5 用相对同源地址', IMPL.paperImageUrlFor(rel, 'h5'));
  ok(
    IMPL.paperImageUrlFor(rel, 'weapp') === `https://soloassistant.github.io/chenbao/${rel}`,
    'B5 小程序用绝对地址',
    IMPL.paperImageUrlFor(rel, 'weapp')
  );
  ok(IMPL.paperImageUrlFor('', 'h5') === '', 'B5 没有登记时返回空串（调用方不许假装有图）');
}

/* B6 登记解析容错 */
{
  const parsed = IMPL.parsePaperImagePapers({
    version: 1,
    papers: [
      { key: 'good', qpUrl: 'https://example.test/a.pdf', questions: [mkImageQuestion()] },
      { key: 'no-qp', questions: [mkImageQuestion()] },
      { key: 'bad-q', qpUrl: 'https://example.test/b.pdf', questions: [{ no: '1' }] },
      { key: 'bad-q2', qpUrl: 'https://example.test/c.pdf', questions: [mkImageQuestion({ no: '' })] }
    ]
  });
  ok(parsed.length === 1 && parsed[0].key === 'good', 'B6 坏数据只丢那一条，不抛', `解析出 ${parsed.length} 份`);
}

/* B7 非法答案字母必须被丢弃（否则「Z」也会被当成正确选项） */
{
  const parsed = IMPL.parsePaperImagePapers({
    version: 1,
    papers: [
      { key: 'k', qpUrl: 'https://example.test/a.pdf', questions: [mkImageQuestion({ answer: 'Z' })] },
      { key: 'k2', qpUrl: 'https://example.test/b.pdf', questions: [mkImageQuestion({ answer: 'B' })] }
    ]
  });
  ok(parsed[0].questions[0].answer === null, 'B7 非法答案字母被丢弃', String(parsed[0].questions[0].answer));
  ok(parsed[1].questions[0].answer === 'B', 'B7 合法答案字母保留', String(parsed[1].questions[0].answer));
}

/* ────────────────────────── C. 端到端 ────────────────────────── */

section('C. 端到端（真实登记 + 真实结构层）');

for (const paper of imagePapers) {
  const sp = structureByKey.get(paper.key);
  const ap = answerByKey.get(paper.key);
  if (!sp || !ap) continue;
  const label = paper.title.slice(0, 30);
  const merged = IMPL.mergePaperImageQuestions(sp.questions || [], paper);
  const declared = ap.answers.length;
  const discounted = paper.questions.filter((q) => q.discounted).length;
  ok(
    merged.length === declared,
    `C1 ${label} 合并后题数 = 官方声明题数`,
    `合并 ${merged.length} / 声明 ${declared}`
  );
  const marks = merged.reduce((s, q) => s + (Number.isFinite(q.mark) ? q.mark : 0), 0);
  ok(
    marks === declared - discounted,
    `C1 ${label} 合并后总分 = 声明题数 − 作废题`,
    `总分 ${marks} / 期望 ${declared - discounted}`
  );
  const noUrl = merged.filter((q) => q.image && !IMPL.paperImageUrlFor(q.image, 'h5'));
  ok(noUrl.length === 0, `C2 ${label} 每道图题都能解析出站内图片地址`);
  const dup = merged.map((q) => q.no).filter((n, i, arr) => arr.indexOf(n) !== i);
  ok(dup.length === 0, `C2 ${label} 合并后题号无重复`, dup.join(','));
}

console.log(
  `\n派生口径：官方声明 ${totalDeclared} 题 = 文本层 ${totalTextQuestions} 题 + 题面图 ${totalImageQuestions} 题` +
    `（其中官方作废 ${totalDiscounted} 题不计分 ⇒ 计分 ${totalDeclared - totalDiscounted} 题）`
);

/* ────────────────────────── E. 定位器行为（构造版式） ────────────────────────── */

section('E. 定位器行为（构造版式打靶 locateQuestionBlocks）');

/** 造一份版式：每页给若干行文本（行距 20pt，页高 842）。 */
function mkLayout(pages) {
  return {
    pages: pages.map((lines, i) => {
      const withPos = lines.map((text, j) => ({
        text,
        x0: 50,
        x1: 500,
        top: 60 + j * 20,
        bottom: 72 + j * 20
      }));
      return {
        page: i + 1,
        width: 595,
        height: 842,
        contentTop: withPos.length ? withPos[0].top : 0,
        contentBottom: withPos.length ? withPos[withPos.length - 1].bottom : 0,
        lines: withPos
      };
    })
  };
}

{
  /* E1 化学卷场景：坐标轴刻度 / 化学式系数这类**假题号**不能打断定位，
     也不能把本题的**区域**截断（在目标题之后各放一条假行）。 */
  const layout = mkLayout([
    [
      '1 Sample X is added to water and made up to a total volume of 200 cm3.',
      '2 A mixture of 10 cm3 of methane and 10 cm3 of ethane was sparked.',
      '2 5 4 10 6',
      '400 (cid:1) C 500 (cid:1) C',
      '3 Z is a compound of two elements, X and Y.',
      '4 6 8 10'
    ]
  ]);
  const { blocks, problems } = locateQuestionBlocks(layout, [3], { validNos: [1, 2, 3, 4] });
  const b3 = blocks.find((b) => b.no === 3);
  ok(
    problems.length === 0 && !!b3 && /Z is a compound/.test(b3.startLine),
    'E1 假题号（坐标轴/化学式）不打断定位',
    problems.join(';') || (b3 ? b3.startLine.slice(0, 40) : '没定位到')
  );
  const contentBottom = layout.pages[0].contentBottom;
  ok(
    !!b3 && b3.bbox.bottom >= contentBottom - 0.5 && b3.bbox.bottom <= contentBottom + 7,
    'E1 假题号不截断本题区域（区域一直盖到本页内容底边）',
    `实际 ${b3?.bbox.bottom} / 内容底 ${contentBottom}`
  );
}

{
  /* E2 以数字开头的**续行**不是题号 */
  const layout = mkLayout([
    [
      '9 An energy cycle is shown.',
      '10 cm3 of 1.00 mol dm–3 HCl.',
      '10 For a certain endothermic reaction, the activation energy is twice the value of ΔH.'
    ]
  ]);
  const { blocks } = locateQuestionBlocks(layout, [10], { validNos: [9, 10] });
  const b10 = blocks.find((b) => b.no === 10);
  ok(
    !!b10 && /For a certain/.test(b10.startLine),
    'E2 数字开头的续行不被当成题号',
    b10 ? b10.startLine.slice(0, 40) : '没定位到'
  );
}

{
  /* E3 题号不在官方题号集合里 ⇒ 不算候选（否则它会把本题的区域截断） */
  const layout = mkLayout([
    ['5 Which statement about iodine is correct?', '99 Something that is not a question at all.']
  ]);
  const { blocks, problems } = locateQuestionBlocks(layout, [5], { validNos: [5] });
  const b5 = blocks.find((b) => b.no === 5);
  ok(
    problems.length === 0 && !!b5 && /iodine/.test(b5.startLine),
    'E3 题号集合外的候选被剔除',
    problems.join(';')
  );
  const contentBottom = layout.pages[0].contentBottom;
  ok(
    !!b5 && b5.bbox.bottom >= contentBottom - 0.5 && b5.bbox.bottom <= contentBottom + 7,
    'E3 题号集合外的候选不截断本题区域（区域一直盖到本页内容底边）',
    `实际 ${b5?.bbox.bottom} / 内容底 ${contentBottom}`
  );
}

{
  /* E4 下一题在下一页开头 ⇒ 本题在页底结束 ⇒ **没有**续页内容 */
  const layout = mkLayout([
    ['38 Compound X is treated with an excess of dilute aqueous potassium hydroxide.', 'A B C D'],
    ['39 Which wave cannot be a longitudinal wave?']
  ]);
  const { blocks } = locateQuestionBlocks(layout, [38, 39], { validNos: [38, 39] });
  const b38 = blocks.find((b) => b.no === 38);
  ok(!!b38 && b38.continuation === null, 'E4 下一题在下一页开头时不产生空续页', JSON.stringify(b38?.continuation || null));
}

{
  /* E5 真的跨页：下一页在下一题之前还有内容 ⇒ 要有续页块 */
  const layout = mkLayout([
    ['28 The diagram shows the shape at one instant in time of a string.'],
    ['tail of question 28 continues here', '29 Which wave cannot be a longitudinal wave?']
  ]);
  const { blocks } = locateQuestionBlocks(layout, [28], { validNos: [28, 29] });
  const b28 = blocks.find((b) => b.no === 28);
  ok(
    !!b28 && !!b28.continuation && b28.continuation.page === 2,
    'E5 真跨页时给出续页块',
    JSON.stringify(b28?.continuation || null)
  );
}

{
  /* E6 同页：本题下边界 = 下一题上边界 */
  const layout = mkLayout([['1 First question stem here.', '2 Second question stem here.']]);
  const { blocks } = locateQuestionBlocks(layout, [1], { validNos: [1, 2] });
  const b1 = blocks.find((b) => b.no === 1);
  const p = layout.pages[0];
  const q2Top = p.lines[1].top;
  ok(!!b1 && Math.abs(b1.bbox.bottom - q2Top) < 0.01, 'E6 同页时裁到下一题上边界', `实际 ${b1?.bbox.bottom} / 期望 ${q2Top}`);
}

/* ────────────────────────── D. 发布目录产物核对（仅 --dist） ────────────────────────── */

const distFlag = process.argv.indexOf('--dist');
if (distFlag >= 0) {
  section('D. 发布目录产物核对（题面图必须在产物里）');
  const next = process.argv[distFlag + 1];
  const distDir = next && !next.startsWith('--')
    ? path.resolve(ROOT, next)
    : path.resolve(process.env.PUBLISH_DIR || 'D:\\Agent\\dist');
  ok(fs.existsSync(distDir), `D0 发布目录存在：${distDir}`);
  const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const missing = [];
  const broken = [];
  for (const paper of imagePapers) {
    for (const q of paper.questions) {
      const abs = path.join(distDir, q.image.replace(/\//g, path.sep));
      if (!fs.existsSync(abs)) {
        missing.push(`${paper.key}/q-${q.no}`);
        continue;
      }
      const buf = fs.readFileSync(abs);
      if (buf.length < 64 || !buf.subarray(0, 8).equals(PNG_MAGIC)) broken.push(`${paper.key}/q-${q.no}`);
    }
  }
  ok(missing.length === 0, 'D1 每道图题在发布目录里都有 PNG', missing.slice(0, 8).join(' '));
  ok(broken.length === 0, 'D2 题面图是有效 PNG（文件头正确）', broken.slice(0, 8).join(' '));
}

/* ────────────────────────── 汇总 ────────────────────────── */

console.log(`\n${failures === 0 ? '✅' : '❌'} verify-paper-images：${checks - failures}/${checks} 通过`);
if (failures) {
  console.log('\n失败项：');
  for (const f of failList) console.log('  · ' + f);
  process.exit(1);
}
process.exit(0);
