#!/usr/bin/env node
/**
 * verify-caie-import.mjs —— CAIE 双源客观题「入库」这条链路的行为门禁。
 *
 * ## 它守什么
 *
 * 站内真题正文从「只存外链」改成「站内可作答」后，第一份**双源核验通过**的
 * CAIE 卷走的是一条新链路：
 *
 *   两个 host 的 PDF 文本层 → `.tools/lib/caie-mc-extract.mjs`（纯函数）切题
 *   → `src/data/paperDualSource.ts`（共享判定）跑双源核验
 *   → merge 进 `src/data/paperStructures.json`
 *
 * 这条链路上最容易出错的不是「算错」，而是**把不该入库的东西放进去了**：
 *   · 题干里以大写字母开头的单词（`A ball is thrown …`）被当成选项标记；
 *   · 卷首的常量表（`1 u = 1.66 × 10–27 kg`）被当成题号；
 *   · 水印（`PapaCambridge · …`）混进题干；
 *   · 选项没凑齐 4 个也照样入库（用户看到的是一道缺选项的题）；
 *   · 题干提到图却没有告诉用户「图在原卷第几页」。
 *
 * 分三组：
 *   A. 抽取模块可加载（导出齐全）
 *   B. **行为断言**（构造输入，直接打靶抽取逻辑）
 *   C. 真实数据一致性（`src/data/paperStructures.json` 里的 CAIE 卷）
 *
 * ## 为什么 B 组必须用构造输入
 *
 * 只读 JSON 声明的门禁是假绿温床。B 组用**构造出来的**文本层片段去调抽取函数，
 * 断言它的**行为**。配套变异用例在 `.tools/mutations-caie-import.mjs`。
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
  } catch {
    return null;
  }
}

/* ── A. 抽取模块 ─────────────────────────────────────────────────── */
section('A. 抽取模块（.tools/lib/caie-mc-extract.mjs）');

const mod = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-mc-extract.mjs')).href);
for (const fn of ['cleanLine', 'cleanPages', 'splitLeadingOptions', 'splitTrailingOptions', 'matchLeadingQuestionNo', 'matchTrailingQuestionNo', 'matchLoneQuestionNo', 'needsFigureNote', 'parseLeadingLayout', 'parseTrailingLayout']) {
  ok(`A ${fn} 导出存在且是函数`, typeof mod[fn] === 'function');
}

/* ── B. 行为断言（构造输入）─────────────────────────────────────── */
section('B. 抽取行为（构造输入，直接调抽取实现）');

ok('B1 水印行被清掉',
  mod.cleanLine('PapaCambridge · papacambridge.com 9702/11 Question Paper June 2026') === '');
ok('B2 页眉行被清掉',
  mod.cleanLine('© Cambridge University Press & Assessment 2026') === '');
ok('B3 页码行被清掉',
  mod.cleanLine('12') === '');
ok('B4 正文行保留（且折叠空白）',
  mod.cleanLine('  What   is an SI base quantity? ') === 'What is an SI base quantity?');

ok('B5 卷首常量表不算题号',
  mod.matchLeadingQuestionNo('1 u = 1.66 × 10–27 kg', 1) === null,
  `实际=${mod.matchLeadingQuestionNo('1 u = 1.66 × 10–27 kg', 1)}`);
ok('B6 正常题号行认得出',
  mod.matchLeadingQuestionNo('1 What is an SI base quantity?', 1) === 1);
ok('B7 题号不连续就不认',
  mod.matchLeadingQuestionNo('5 What is an SI base quantity?', 1) === null);
ok('B8 问号在行尾的题号也认得出',
  mod.matchTrailingQuestionNo('Which specialised cells move mucus?2', 2) === 2);

{
  const parsed = mod.splitLeadingOptions('A ball is thrown across a flat field. A The ball lands with the same speed B It lands slower C It lands faster D It never lands');
  ok('B9 题干里以大写字母开头的单词不被当成选项标记',
    !!parsed && parsed.options.length === 4 && parsed.options[0] === 'The ball lands with the same speed',
    JSON.stringify(parsed));
}
{
  const parsed = mod.splitLeadingOptions('What is this? A one B two');
  ok('B10 选项不足 4 个 ⇒ 判不出（不产出半截选项）',
    parsed === null, JSON.stringify(parsed));
}
ok('B11 提到图 ⇒ 判为含图题',
  mod.needsFigureNote('The diagram shows four forces acting on a small object.') === true);
ok('B12 纯文字题 ⇒ 不判为含图题',
  mod.needsFigureNote('What is an SI base quantity?') === false);

{
  const pages = [
    { page: 3, lines: ['1 What is an SI base quantity?', 'A ampere', 'B charge', 'C coulomb', 'D current'] },
    { page: 4, lines: ['2 A ball is thrown across a flat field.', 'A The ball lands with the same speed', 'B It lands slower', 'C It lands faster', 'D It never lands'] }
  ];
  const qs = mod.parseLeadingLayout(pages);
  ok('B13 行首题号版式能切出题号与 4 个选项',
    qs.length === 2 && qs[0].no === '1' && qs[0].options.length === 4 && qs[1].no === '2',
    JSON.stringify(qs.map((q) => [q.no, q.options.length])));
  ok('B14 题号不按顺序递推的行不会被当成新题',
    !mod.parseLeadingLayout([{ page: 1, lines: ['1 first question here', 'A a', 'B b', 'C c', 'D d', '7 not a question', 'A x', 'B y', 'C z', 'D w'] }])
      .some((q) => q.no === '7'),
    '不应出现题号 7');
}

/* ── C. 真实数据 ─────────────────────────────────────────────────── */
section('C. 真实数据（paperStructures.json 里的 CAIE 卷）');

const structures = readJson('src/data/paperStructures.json');
const papersIndex = readJson('src/data/papers.json');
const pairsReg = readJson('src/data/paperSourcePairs.json');
/** 登记过的双源 qp URL（`src/data/paperSourcePairs.json` 的 role=qp 配对里两侧的 URL）。 */
const registeredQpUrls = new Set(
  ((pairsReg?.pairs || []).filter((p) => p.role === 'qp').flatMap((p) => (p.sources || []).map((s) => s.url)))
);
const indexQpUrls = new Set();
if (papersIndex) {
  for (const board of papersIndex.boards || []) {
    for (const subject of board.subjects || []) {
      for (const unit of subject.units || []) {
        for (const session of unit.sessions || []) {
          if (session && typeof session.qp === 'string') indexQpUrls.add(session.qp);
        }
      }
    }
  }
}

if (!structures || !Array.isArray(structures.papers)) {
  ok('C1 paperStructures.json 可解析且 papers 是数组', false, '读不到或结构不对');
} else {
  const caie = structures.papers.filter((p) =>
    (p.verification?.sources || []).some((s) => /papacambridge|dynamicpapers/.test(s.host || ''))
  );
  ok('C1 至少有一份 CAIE 双源卷已入库（否则这条链路是空的）', caie.length > 0, `实际 ${caie.length} 份`);

  let statusBad = [];
  let sameHost = [];
  let nosNotInSources = [];
  let answerNotInOptions = [];
  let notInIndex = [];
  let titleNotHonest = [];
  let figureNotNoted = [];

  for (const p of caie) {
    const v = p.verification || {};
    const sources = v.sources || [];
    const hosts = sources.map((s) => s.host);
    if (v.status !== 'dual-verified') statusBad.push(`${p.title}: status=${v.status}`);
    if (new Set(hosts).size < 2) sameHost.push(`${p.title}: hosts=${hosts.join(',')}`);
    const paperNos = new Set((p.questions || []).map((q) => String(q.no)));
    for (const s of sources) {
      for (const item of s.questions || []) {
        if (!paperNos.has(String(item.no))) {
          nosNotInSources.push(`${p.title}（${s.host}）题号 ${item.no} 不在卷内`);
        }
      }
    }
    for (const q of p.questions || []) {
      if (q.kind !== 'mc') continue;
      if (!Array.isArray(q.options) || q.options.length < 2) {
        answerNotInOptions.push(`${p.title} 题号 ${q.no}：选项不足 2 项`);
        continue;
      }
      for (const a of q.answer || []) {
        if (!q.options.includes(a)) answerNotInOptions.push(`${p.title} 题号 ${q.no}：答案 ${JSON.stringify(a)} 不在选项里`);
      }
    }
    if (!indexQpUrls.has(p.qpUrl)) notInIndex.push(`${p.title}：qpUrl 不在 papers.json 索引里 ⇒ 站内查不到`);
    // 索引里有很多同组件的卷（11/12/13…）⇒ 光「在索引里」不够：
    // 还必须是**登记过的双源 qp URL**（否则换个同组件的卷号照样能在索引里查到 ⇒ 假绿）。
    if (!registeredQpUrls.has(p.qpUrl)) {
      notInIndex.push(`${p.title}：qpUrl 不是登记过的双源 qp URL（${p.qpUrl}）`);
    }
    // 题数少于官方题数 ⇒ 标题必须写明「入库 N/M 题」（不能让人以为卷是完整的）
    const official = (v.sources || []).reduce((s, src) => s, 0);
    if (!/入库\s*\d+\s*\/\s*\d+\s*题/.test(p.title || '')) {
      titleNotHonest.push(`${p.title}：标题没写明入库题数/官方题数`);
    }
    // 题干提到图 ⇒ 题干里必须能看到「图见原卷第 N 页」的提示
    for (const q of p.questions || []) {
      if (/diagram|figure|graph/i.test(q.stem || '') && !/see page \d+ of the original paper/i.test(q.stem || '')) {
        figureNotNoted.push(`${p.title} 题号 ${q.no}：提到图但没标注原卷页码`);
      }
    }
  }

  ok('C2 CAIE 卷的核验状态必须是 dual-verified', statusBad.length === 0, statusBad.slice(0, 3).join(' | '));
  ok('C3 CAIE 卷必须有两个不同 host 的来源', sameHost.length === 0, sameHost.slice(0, 3).join(' | '));
  ok('C4 两个来源的题号必须都在卷内（题号齐全）', nosNotInSources.length === 0, nosNotInSources.slice(0, 3).join(' | '));
  ok('C5 客观题答案必须在选项里', answerNotInOptions.length === 0, answerNotInOptions.slice(0, 3).join(' | '));
  ok('C6 卷的 qpUrl 必须在 papers.json 索引里（否则站内查不到）', notInIndex.length === 0, notInIndex.slice(0, 3).join(' | '));
  ok('C7 题数不完整时标题必须写明「入库 N/M 题」', titleNotHonest.length === 0, titleNotHonest.slice(0, 3).join(' | '));
  ok('C8 提到图的题必须标注原卷页码', figureNotNoted.length === 0, figureNotNoted.slice(0, 3).join(' | '));

  console.log(`  ℹ CAIE 双源入库卷：${caie.length} 份`);
  for (const p of caie) {
    console.log(`    · ${p.title}｜题 ${(p.questions || []).length} 道｜核验 ${p.verification?.status}`);
  }
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
