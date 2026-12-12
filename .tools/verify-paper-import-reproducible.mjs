#!/usr/bin/env node
/**
 * verify-paper-import-reproducible.mjs —— 「仓库里的真题正文」与「今天从源站重新抽出来的那份」
 * 是不是同一份。
 *
 * ## 它守什么
 *
 * `src/data/paperStructures.json` 里的题面是**从 PDF 文本层抽取**来的。
 * 源站换文件、抽取器改逻辑、卷面改版，都会让仓库里的题面**悄悄过期** ——
 * 症状是「用户在站内做的题和卷子对不上」，而所有静态门禁都还是绿的
 * （结构合法、答案在选项里、双源核验记录也在 —— 只是**内容**已经不是源站现在的那份了）。
 *
 * 分两层：
 *
 *   · **离线层（默认）**：对**共享判定实现** `.tools/lib/paper-import-check.mjs`
 *     用构造输入断言**行为**（题数/题干/选项/答案/给分点/状态/标题 任一不同 ⇒ 必须报出来；
 *     「图见原卷第 N 页」后缀这类**入库时追加的内容**必须被归一化掉，否则线上会恒红）。
 *     零网络、零 python ⇒ 直接进 CI 静态段。
 *   · **在线层（`--online`）**：抓源站 → 逐卷**重新抽取** → 与仓库里的那份比对。
 *     要外网 + python(pypdf) ⇒ 只能跑在**单独的联网 job** 里（`.github/workflows/paper-import.yml`）。
 *
 * ## 为什么判定逻辑只写一份
 *
 * 比对判定在 `.tools/lib/paper-import-check.mjs`（纯函数）；流水线与本门禁**都调用它**
 * ⇒ 不会出现「流水线说一致、门禁说不一致」的分叉。
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareExtractedPaper, normalizeStem } from './lib/paper-import-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ONLINE = process.argv.includes('--online');

let pass = 0;
let fail = 0;
const failures = [];
function ok(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}
function section(title) {
  console.log(`\n── ${title} ──`);
}
function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/* ── A. 共享实现可加载 ─────────────────────────────────────────── */
section('A. 共享比对实现（.tools/lib/paper-import-check.mjs）');
ok('A compareExtractedPaper 导出存在且是函数', typeof compareExtractedPaper === 'function');
ok('A normalizeStem 导出存在且是函数', typeof normalizeStem === 'function');

/* ── B. 行为断言（构造输入）───────────────────────────────────── */
section('B. 比对行为（构造输入，直接调共享实现）');

/** 一份「已入库的卷」与它的「重新抽取结果」 */
const STORED = {
  title: 'CAIE 物理 9702/11 · 2026-06 · 客观题（文本层入库 34/40 题）',
  verification: { status: 'dual-verified' },
  questions: [
    { no: '1', mark: 1, kind: 'mc', stem: 'What is an SI base quantity?', options: ['ampere', 'charge', 'coulomb', 'current'], answer: ['ampere'] },
    { no: '2', mark: 1, kind: 'mc', stem: 'The diagram shows a plan of a garden. [Figure: see page 3 of the original paper.]', options: ['A', 'B', 'C', 'D'], answer: ['A'] }
  ],
  markScheme: [
    { no: '1', totalMark: 1, points: [{ code: 'ANSA', mark: 1, text: 'Answer: A' }] },
    { no: '2', totalMark: 1, points: [{ code: 'ANSB', mark: 1, text: 'Answer: B' }] }
  ]
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const EXTRACTED = clone(STORED);
/* 重新抽取的载荷里，核验状态在**顶层** `status`（emit-json 的形状），
   而仓库里那份在 `verification.status` ⇒ 比对函数要同时认这两种形状。 */
EXTRACTED.status = STORED.verification.status;
EXTRACTED.questions[1].stem = 'The diagram shows a plan of a garden.';   // 重新抽取时没有那句后缀
EXTRACTED.markScheme[1].points = [{ code: 'ANSB', mark: 1, text: 'Answer: B' }];

{
  const r = compareExtractedPaper(EXTRACTED, STORED);
  ok('B1 完全一致 ⇒ 无差异', r.ok === true && r.diffs.length === 0, JSON.stringify(r.diffs).slice(0, 200));
}
{
  const e = clone(EXTRACTED);
  e.questions.pop();
  const r = compareExtractedPaper(e, STORED);
  ok('B2 题数不同 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field === '题数'), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.questions[0].stem = 'What is an SI derived quantity?';
  const r = compareExtractedPaper(e, STORED);
  ok('B3 题干被改 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('题干')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.questions[0].options = ['ampere', 'charge', 'coulomb', 'voltage'];
  const r = compareExtractedPaper(e, STORED);
  ok('B4 选项被改 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('选项')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.questions[0].answer = ['charge'];
  const r = compareExtractedPaper(e, STORED);
  ok('B5 答案被改 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('答案')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.markScheme[0].points = [{ code: 'ANSA', mark: 1, text: 'Answer: A（改了）' }];
  const r = compareExtractedPaper(e, STORED);
  ok('B6 给分点被改 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('给分点')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.status = 'divergent';
  e.verification = undefined;
  const s = clone(STORED);
  const r = compareExtractedPaper(e, s);
  ok('B7 双源核验状态不同 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field === '双源核验状态'), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.title = 'CAIE 物理 9702/11 · 2026-06 · 客观题（文本层入库 33/40 题）';
  const r = compareExtractedPaper(e, STORED);
  ok('B8 标题（派生的入库题数）不同 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field === '标题'), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.questions[0].mark = 2;
  const r = compareExtractedPaper(e, STORED);
  ok('B9 分值不同 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('分值')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  const e = clone(EXTRACTED);
  e.questions = e.questions.filter((q) => q.no !== '2');
  const r = compareExtractedPaper(e, STORED);
  ok('B10 仓库里多一道题 ⇒ 报出差异',
    r.ok === false && r.diffs.some((d) => d.field.includes('题号 2')), JSON.stringify(r.diffs.map((d) => d.field)));
}
{
  /* 归一化：入库时追加的「图见原卷第 N 页」后缀**不算差异**，
     否则线上那一半（凡是提到图的题）会恒红 ⇒ 这条断言是本门禁的关键。 */
  const e = clone(EXTRACTED);
  e.questions[1].stem = 'The diagram shows a plan of a garden.';
  const r = compareExtractedPaper(e, STORED);
  ok('B11 入库时追加的「图见原卷第 N 页」后缀被归一化 ⇒ 不算差异', r.ok === true, JSON.stringify(r.diffs).slice(0, 200));
}
{
  ok('B12 normalizeStem 会去掉后缀',
    normalizeStem('abc [Figure: see page 3 of the original paper.]') === 'abc');
}

/* ── C. 真实数据自洽 ───────────────────────────────────────────── */
section('C. 真实数据（paperStructures.json 的每份卷自比）');
{
  const structures = readJson('src/data/paperStructures.json');
  const papers = (structures && structures.papers) || [];
  let selfDiff = [];
  for (const p of papers) {
    /* 拿「它自己」当重新抽取的结果 ⇒ 必然一致（除了入库时追加的图注与派生标题）。
       若这里都报差异 ⇒ 判据本身有毛病（例如归一化漏了）。 */
    const fake = {
      title: p.title,
      status: (p.verification && p.verification.status) || '',
      questions: (p.questions || []).map((q) => ({
        no: q.no, mark: q.mark, kind: q.kind,
        stem: String(q.stem || '').replace(/\s*\[Figure: see page \d+ of the original paper\.\]\s*$/i, ''),
        options: q.options || [], answer: q.answer || []
      })),
      markScheme: p.markScheme || []
    };
    const r = compareExtractedPaper(fake, p);
    if (!r.ok) selfDiff.push(`${p.key || p.title}: ${r.diffs.map((d) => d.field).join('、')}`);
  }
  ok('C1 判据对仓库里的每一份卷都不误报', selfDiff.length === 0, selfDiff.slice(0, 3).join(' | '));
  console.log(`  ℹ 参与自比的卷：${papers.length} 份`);
}

/* ── D. 在线层：抓源站 → 重新抽取 → 比对 ───────────────────────── */
if (ONLINE) {
  section('D. 在线层（抓源站 → 重新抽取 → 与仓库比对）');
  const structures = readJson('src/data/paperStructures.json');
  const papers = ((structures && structures.papers) || []).filter(
    (p) => (p.verification?.sources || []).some((s) => /papacambridge|dynamicpapers/.test(s.host || ''))
  );
  if (!papers.length) {
    ok('D0 有可在线复现的 CAIE 卷', false, '仓库里没有带 papacambridge/dynamicpapers 来源的卷');
  } else {
    for (const p of papers) {
      /* 组件号与卷号从 qpUrl 解析（`9702_s26_11_qp.pdf` ⇒ 9702/11） */
      const m = /\/(\d{4})_[smw]\d{2}_qp_(\d{1,2})\.pdf$/.exec(p.qpUrl || '');
      if (!m) {
        ok(`D1 ${p.title} 的 qpUrl 形态可解析`, false, p.qpUrl);
        continue;
      }
      const key = `${m[1]}_${p.qpUrl.match(/_([smw]\d{2})_/)[1]}_${m[2]}_qp`;
      const title = String(p.title || '').replace(/（文本层入库 \d+\/\d+ 题）$/, '');
      const r = spawnSync(process.execPath, [
        path.join(ROOT, '.tools', 'extract-caie-mc.mjs'),
        '--dry-run', '--emit-json',
        '--key', key,
        '--component', `${m[1]}/${m[2]}`,
        '--title', title,
        '--duration', String(Number(p.durationMin) || 90)
      ], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600000 });
      const line = String(r.stdout || '').split(/\r?\n/).find((l) => l.startsWith('@@PAPER@@'));
      if (r.status !== 0 || !line) {
        ok(`D2 ${title} 重新抽取成功`, false, `exit=${r.status} ${String(r.stderr || '').slice(0, 160)}`);
        continue;
      }
      const extracted = JSON.parse(line.slice('@@PAPER@@'.length));
      const cmp = compareExtractedPaper(extracted, p);
      ok(`D3 ${title} 与仓库里的版本一致（题数 ${(extracted.questions || []).length}）`, cmp.ok === true,
        cmp.diffs.slice(0, 3).map((d) => `${d.field}: 仓库「${d.expected}」vs 重抽「${d.actual}」`).join(' | '));
    }
  }
} else {
  console.log('  ℹ 未传 --online ⇒ 跳过在线层（要外网 + python，只在 .github/workflows/paper-import.yml 里跑）');
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
