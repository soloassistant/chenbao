#!/usr/bin/env node
/**
 * verify-paper-dual-source.mjs —— 真题「双源核验」机制的行为门禁。
 *
 * ## 它守什么
 *
 * 站内真题从「只存外链」改成「站内可作答」后，准入线变成**双源**：
 * 同一道真题必须有两个**互相独立**的来源，且在「年份 / 考季 / 组件号 / 卷号 /
 * 题号 / 题干开头」上对得上。判定逻辑只有一份，在 `src/data/paperDualSource.ts`
 * （纯函数，零 I/O），本门禁**直接打包调用它**，不复刻一份。
 *
 * 分三组：
 *   A. 共享实现可加载（导出齐全、默认值明确）
 *   B. **行为断言**（构造输入，直接打靶判定逻辑）
 *   C. 真实数据一致性（`src/data/paperStructures.json` 里每份卷的核验记录）
 *
 * ## 为什么 B 组必须用构造输入
 *
 * 只读 JSON 声明的门禁是假绿温床（这仓库吃过好几次）。B 组用**构造出来的**
 * 题面去调判定函数，断言它的**行为**：
 *   · 只有一个来源 ⇒ single-source（不是 dual-verified）
 *   · 两个来源同站 ⇒ single-source（镜像同一份 PDF 不算两个独立来源）
 *   · 题号缺一道 ⇒ divergent
 *   · 题干开头对不上 ⇒ divergent
 *   · 来源取不到题面 ⇒ unresolved
 *   · 来源文本层是**乱码** ⇒ unresolved（不是 divergent：真相是「取不到题面」）
 *   · 空格/大小写/全角/LaTeX 记号差异 ⇒ 仍判一致
 *
 * 配套变异用例在 `.tools/mutations-paper-dual-source.mjs`（打在被测函数上）。
 *
 * ## 输出约定
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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
  const raw = fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

/* ── A. 加载共享实现 ───────────────────────────────────────────────── */
section('A. 共享判定实现（src/data/paperDualSource.ts）');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '.', 'verify-paper-dual-source-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/data/paperDualSource.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent'
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const { createRequire } = await import('node:module');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const impl = requireRepo(implPath);

for (const fn of ['verifyDualSource', 'compareQuestionSets', 'headOverlap', 'headsMatch', 'tokenize', 'normalizeForCompare', 'stripLatex', 'headOf', 'detectTextGarble', 'isGarbledText', 'findHeadDefect']) {
  ok(`A${fn ? ' ' + fn : ''} 导出存在且是函数`, typeof impl[fn] === 'function');
}
ok('A 默认阈值明确（headLength / minOverlap）',
  Number.isFinite(impl.DEFAULT_HEAD_LENGTH) && Number.isFinite(impl.DEFAULT_MIN_OVERLAP),
  `headLength=${impl.DEFAULT_HEAD_LENGTH} minOverlap=${impl.DEFAULT_MIN_OVERLAP}`);

/* ── B. 行为断言（构造输入）───────────────────────────────────────── */
section('B. 判定行为（构造输入，直接调共享实现）');

const q = (no, head) => ({ no: String(no), head });
const doc = (sourceId, host, questions) => ({ sourceId, host, questions });

// 一份「两源完全一致」的基准卷
const A = [
  q(1, 'Solve the equation 3x + 7 = 25 and show your working.'),
  q(2, 'The diagram shows a circle with centre O and radius 5 cm.'),
  q(3, 'A sample of 200 resistors gives a mean of 1.8 k')
];
const B = [
  q(1, 'Solve the equation 3x + 7 = 25 and show your working.'),
  q(2, 'The diagram shows a circle with centre O and radius 5 cm.'),
  q(3, 'A sample of 200 resistors gives a mean of 1.8 k')
];

const base = {
  key: 'fixture',
  primary: doc('official', 'official.example', A),
  secondaries: [doc('mirror', 'mirror.example', B)]
};

{
  const r = impl.verifyDualSource(base);
  ok('B1 两个独立来源全对上 ⇒ dual-verified', r.status === 'dual-verified', `status=${r.status} reasons=${r.reasons.join(' / ')}`);
  ok('B1b 对上题数等于题数', r.matched === 3 && r.total === 3, `matched=${r.matched} total=${r.total}`);
}
{
  const r = impl.verifyDualSource({ ...base, secondaries: [] });
  ok('B2 只有一个来源 ⇒ single-source（不算已核验）', r.status === 'single-source', `status=${r.status}`);
}
{
  const r = impl.verifyDualSource({ ...base, secondaries: [doc('mirror', 'mirror.example', [])] });
  ok('B3 第二来源取不到题面 ⇒ unresolved', r.status === 'unresolved', `status=${r.status}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', B.slice(0, 2))]
  });
  ok('B4 第二来源少一道题 ⇒ divergent', r.status === 'divergent', `status=${r.status}`);
  ok('B4b 分歧要指出具体题号',
    r.mismatches.length === 1 && r.mismatches[0].no === '3',
    JSON.stringify(r.mismatches.map((m) => m.no)));
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [q(1, A[0].head), q(2, 'A completely different question about tides and oceans.'), q(3, A[2].head)])]
  });
  ok('B5 题干开头对不上 ⇒ divergent', r.status === 'divergent', `status=${r.status}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('same-site', 'official.example', B)]
  });
  ok('B6 两个来源同站 ⇒ single-source（镜像同一份 PDF 不算独立双源）', r.status === 'single-source', `status=${r.status}`);
  ok('B6b 同站要写进 reasons',
    r.reasons.some((x) => x.includes('同站')),
    r.reasons.join(' / '));
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', B), doc('third', 'third.example', [q(1, A[0].head), q(2, A[1].head), q(3, 'Totally unrelated content about medieval pottery.')])]
  });
  ok('B7 三个来源里有一个对不上 ⇒ divergent', r.status === 'divergent', `status=${r.status}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [
      q(1, 'Solve  the  equation 3x + 7 = 25  and show your working.'),
      q(2, 'THE DIAGRAM SHOWS A CIRCLE WITH CENTRE O AND RADIUS 5 CM.'),
      q(3, 'a sample of 200 resistors gives a mean of 1.8 k')
    ])]
  });
  ok('B8 空格/大小写差异仍判一致', r.status === 'dual-verified', `status=${r.status} reasons=${r.reasons.join(' / ')}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [
      q(1, '解方程 3x + 7 = 25 并写出解题过程。'),
      q(2, '图示一个圆心为 O、半径 5 厘米的圆。'),
      q(3, '200 个电阻的样本平均值为 1.8 k')
    ])]
  });
  ok('B9 中文译文与英文原文词集合对不上 ⇒ divergent（不得因为「意思一样」就放过）',
    r.status === 'divergent', `status=${r.status}`);
}
{
  const latex = 'The curve $C$ has equation $y = \\frac{1}{8}x^3 - \\frac{24}{\\sqrt{x}} + 1$.';
  const plain = 'The curve C has equation y = 1 8 x3 - 24 x 1.';
  const r = impl.verifyDualSource({
    ...base,
    primary: doc('official', 'official.example', [q(1, latex)]),
    secondaries: [doc('mirror', 'mirror.example', [q(1, plain)])]
  });
  ok('B10 LaTeX 转写版与 PDF 原文能对上（记号差异不算差异）', r.status === 'dual-verified', `status=${r.status} reasons=${r.reasons.join(' / ')}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    primary: doc('official', 'official.example', [q(1, '')]),
    secondaries: [doc('mirror', 'mirror.example', [q(1, 'anything')])]
  });
  ok('B11 题干开头为空 ⇒ 判不出来 ⇒ unresolved', r.status === 'unresolved', `status=${r.status}`);
}
{
  const r = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [q(1, A[0].head), q(2, A[1].head), q(3, A[2].head), q(4, 'A question that only the mirror has.')])]
  });
  ok('B12 第二来源多一道题 ⇒ divergent（题号体系对不上就不是同一份卷）', r.status === 'divergent', `status=${r.status}`);
}
{
  const ov = impl.headOverlap('Solve the equation 3x + 7 = 25', 'Solve the equation 3x + 7 = 25', 0.6);
  ok('B13 词重合率：完全相同 ⇒ 1', ov === 1, `overlap=${ov}`);
  const ov2 = impl.headOverlap('abc def ghi', 'xyz uvw rst', 0.6);
  ok('B14 词重合率：完全不相干 ⇒ 0', ov2 === 0, `overlap=${ov2}`);
}
{
  const t = impl.tokenize('$\\frac{1}{8}x^3$');
  ok('B15 LaTeX 命令名不进词集合（否则双源永远判分歧）', !t.includes('frac'), JSON.stringify(t));
}

/* ── 乱码检测（2026-12-09 新增）────────────────────────────────────
 * 两个**实测**样本（不是编的）：
 *   · Pearson 图形页：字母整体移位 +3 ⇒ `)LJXUH  VKRZV WKH SODQ RI D JDUGHQ`
 *     （还原出来是 "Figure shows the plan of a garden"）
 *   · CAIE 页脚：Latin-1 扩展区高位字符 ⇒ `Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×`
 */
{
  const ROT = ')LJXUH  VKRZV WKH SODQ RI D JDUGHQ';
  const LATIN1 = 'Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×';

  const rotReport = impl.detectTextGarble(ROT);
  ok('B16 移位乱码样本被检出', rotReport.garbled === true, rotReport.reason);
  ok('B16b 命中的是 cipher-shift 判据（不许靠别的判据蒙混过关）',
    rotReport.signals.includes('cipher-shift'), JSON.stringify(rotReport.signals));
  const latin1Report = impl.detectTextGarble(LATIN1);
  ok('B17 Latin-1 乱码样本被检出', latin1Report.garbled === true, latin1Report.reason);
  ok('B17b 命中的是 latin-ext 判据',
    latin1Report.signals.includes('latin-ext'), JSON.stringify(latin1Report.signals));
  /* UTF-8 字节被按 cp1252 解码的**典型**长相：`“` ⇒ `â€œ` */
  const mojibakeReport = impl.detectTextGarble('â€œWhat is an SI base quantity?â€');
  ok('B17c UTF-8→cp1252 典型（â€œ…â€）被检出',
    mojibakeReport.garbled === true, mojibakeReport.reason);
  ok('B17d 命中的是 mojibake-bigram 判据',
    mojibakeReport.signals.includes('mojibake-bigram'), JSON.stringify(mojibakeReport.signals));
  ok('B18 正常英文题干不被误判为乱码（误判会把好题剔掉）',
    impl.detectTextGarble('Solve the equation 3x + 7 = 25 and show your working.').garbled === false);
  ok('B18b 含数学符号 / 中文 / 选项符号的题干不被误判',
    impl.detectTextGarble('u = 1.66 × 10–27 kg').garbled === false &&
    impl.detectTextGarble('解方程 3x + 7 = 25 并写出解题过程。').garbled === false &&
    impl.detectTextGarble('✗✗✓').garbled === false);

  const r1 = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [q(1, ROT), q(2, A[1].head), q(3, A[2].head)])]
  });
  ok('B19 第二来源是乱码 ⇒ unresolved（真相是「取不到题面」，不是「对不上」）',
    r1.status === 'unresolved', `status=${r1.status}`);
  ok('B19b 未取得的理由必须写明是乱码（能追到原因）',
    r1.reasons.some((x) => x.includes('乱码')), r1.reasons.join(' / '));

  const r2 = impl.verifyDualSource({
    ...base,
    primary: doc('official', 'official.example', [q(1, LATIN1), q(2, A[1].head), q(3, A[2].head)])
  });
  ok('B20 主来源是乱码 ⇒ unresolved', r2.status === 'unresolved', `status=${r2.status}`);

  const r3 = impl.verifyDualSource({
    ...base,
    secondaries: [doc('mirror', 'mirror.example', [q(1, ''), q(2, A[1].head), q(3, A[2].head)])]
  });
  ok('B21 第二来源某道题题干为空 ⇒ unresolved（取不到 ≠ 对不上）',
    r3.status === 'unresolved', `status=${r3.status}`);

  const defect = impl.findHeadDefect([q(1, 'fine text here'), q(2, ROT)]);
  ok('B22 能定位到第一个「取不到」的题号与类型',
    !!defect && defect.no === '2' && defect.kind === 'garbled',
    JSON.stringify(defect));
}

/* ── C. 真实数据一致性 ────────────────────────────────────────────── */
section('C. 真实数据（paperStructures.json 的核验记录）');

const structures = readJson('src/data/paperStructures.json');
if (!structures || !Array.isArray(structures.papers)) {
  ok('C1 paperStructures.json 可解析且 papers 是数组', false, '读不到或结构不对');
} else {
  const papers = structures.papers;
  const byStatus = { 'dual-verified': 0, 'single-source': 0, divergent: 0, unresolved: 0 };
  let claimedDual = 0;
  let statusMismatch = [];
  let noEvidence = [];
  let sameHost = [];
  let headMismatch = [];
  let garbledInStore = [];

  for (const p of papers) {
    const v = p.verification;
    if (!v) continue;
    const sources = Array.isArray(v.sources) ? v.sources : [];
    const primary = sources.find((s) => s.role === 'primary') || sources[0];
    const secondaries = sources.filter((s) => s !== primary);
    const recomputed = impl.verifyDualSource({
      key: p.key,
      primary: primary ? { sourceId: primary.sourceId, host: primary.host, url: primary.url, questions: primary.questions || [] } : { sourceId: '', host: '', questions: [] },
      secondaries: secondaries.map((s) => ({ sourceId: s.sourceId, host: s.host, url: s.url, questions: s.questions || [] }))
    });
    if (v.status !== recomputed.status) {
      statusMismatch.push(`${p.key || p.title}: 记录 ${v.status} vs 重算 ${recomputed.status}`);
    }
    if (byStatus[recomputed.status] !== undefined) byStatus[recomputed.status] += 1;

    if (recomputed.status === 'dual-verified') {
      claimedDual += 1;
      const hosts = new Set(recomputed.hosts);
      if (hosts.size < 2) sameHost.push(`${p.key || p.title}: hosts=${[...hosts].join(',')}`);
      // 主来源的题面必须与卷内题面对得上（题号齐全 + 词集合不冲突）
      const paperNos = new Set((p.questions || []).map((x) => String(x.no)));
      for (const item of (primary?.questions || [])) {
        if (!paperNos.has(String(item.no))) {
          headMismatch.push(`${p.key || p.title}: 主来源题号 ${item.no} 不在卷内`);
          continue;
        }
        const stem = (p.questions || []).find((x) => String(x.no) === String(item.no))?.stem || '';
        const score = impl.headOverlap(stem, item.head, 0.2);
        if (!(score > 0)) {
          headMismatch.push(`${p.key || p.title}: 题号 ${item.no} 的卷内题面与主来源题面无共同词`);
        }
      }
    }
    if (!primary || !(primary.questions || []).length) noEvidence.push(`${p.key || p.title}: 没有主来源题面证据`);

    /* 已入库的题面不得是乱码：乱码一旦入库，就是把坏内容发给用户。
       （判据用共享实现 ⇒ 与入库流水线同源） */
    for (const qq of p.questions || []) {
      if (impl.detectTextGarble(qq.stem || '').garbled) {
        garbledInStore.push(`${p.key || p.title}: 题号 ${qq.no} 的题干判为乱码`);
      }
      for (const opt of qq.options || []) {
        if (impl.detectTextGarble(String(opt)).garbled) {
          garbledInStore.push(`${p.key || p.title}: 题号 ${qq.no} 的选项判为乱码`);
        }
      }
    }
    for (const s of sources) {
      for (const item of s.questions || []) {
        if (impl.detectTextGarble(item.head || '').garbled) {
          garbledInStore.push(`${p.key || p.title}: 来源 ${s.host} 题号 ${item.no} 的题干开头判为乱码`);
        }
      }
    }
  }

  ok('C2 每份卷记录的核验状态与重算结果一致', statusMismatch.length === 0, statusMismatch.slice(0, 3).join(' | '));
  ok('C3 标成 dual-verified 的卷必须有两个不同 host', sameHost.length === 0, sameHost.slice(0, 3).join(' | '));
  ok('C4 主来源题面证据必须与卷内题面对得上', headMismatch.length === 0, headMismatch.slice(0, 3).join(' | '));
  ok('C5 有核验记录的卷必须带主来源题面证据', noEvidence.length === 0, noEvidence.slice(0, 3).join(' | '));

  const withRecord = papers.filter((p) => p.verification).length;
  console.log(`  ℹ 站内可作答真题：${papers.length} 份；带核验记录 ${withRecord} 份`);
  console.log(`  ℹ 核验状态分布：双源已核验 ${byStatus['dual-verified']} / 单源 ${byStatus['single-source']} / 分歧 ${byStatus.divergent} / 未取得 ${byStatus.unresolved}`);
  console.log(`  ℹ 未带核验记录的卷：${papers.length - withRecord} 份（这些卷**没有**被当成已核验）`);
  ok('C6 未做双源核验的卷不得被标成 dual-verified',
    papers.filter((p) => p.verification && p.verification.status === 'dual-verified' && !p.verification.sources).length === 0);
  ok('C7 已入库的题面不得是乱码（乱码入库 = 把坏内容发给用户）',
    garbledInStore.length === 0, garbledInStore.slice(0, 3).join(' | '));
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
