#!/usr/bin/env node
/**
 * verify-paper-structures.mjs —— 真题结构化数据的静态门禁。
 *
 * 守什么（每条都对应一种「看起来对、其实错」的坏数据）：
 *   A. `src/data/paperStructures.json` 存在、schema 合法（version / papers 结构）。
 *   B. 每个卷子的 key 必须能在 `src/data/papers.json` 里找到对应的 qp URL
 *      —— 防「指向已删除的卷」（papers.json 是别的 agent 在改的活数据）。
 *   C. totalMarks == 各题 mark 之和 == 各 markScheme[].totalMark 之和。
 *   D. 每个题号在 questions 与 markScheme 中**一一对应**：
 *      不许「有题无给分点」（无法按 ms 批改），也不许「有给分点无题」（脏数据）。
 *   E. 题型自洽：mc/multi 有 ≥2 个 options、answer 非空且每项都在 options 里；
 *      numeric 的 answer 非空；written 的 answer 必须是空数组。
 *   F. 每道 written 题必须有 ≥1 个给分点（没有给分点就无法「按 ms 批改」）。
 *   G. 分值不越界：point.mark ≤ 该题 totalMark；awarded ≤ maxMark；awarded 之和 ≤ totalMark。
 *   H. 夹具自检：`.tools/fixtures/paper-structures/` 里的样例必须**合法**，
 *      且 `invalid-sample.json` 必须**被拒**（证明校验器有判别力，不是恒真）。
 *
 * 为什么跑在 CI 里：它**零网络、零 python**，纯 Node 读两个 JSON。
 * 流水线本身（下载/渲染/视觉理解）不进 CI —— 那需要外网与 python。
 *
 * 用法：
 *   node .tools/verify-paper-structures.mjs
 *       校验 src/data/paperStructures.json（含 papers.json 交叉校验 + 夹具自检）。
 *   node .tools/verify-paper-structures.mjs --file=<path>
 *       只校验 <path> 这一份 store 的 schema 与 C~G 不变量（**不做** papers.json 交叉校验：
 *       夹具用的是 example.invalid 假链接）。变异用例靠这个入口打靶。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validatePaper, validateStore, STORE_VERSION } from './lib/paper-structure-schema.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const fileArg = argv.find((a) => a.startsWith('--file='));
const STORE = fileArg
  ? path.resolve(ROOT, fileArg.slice('--file='.length))
  : path.join(ROOT, 'src', 'data', 'paperStructures.json');
const STORE_REL = path.relative(ROOT, STORE).split(path.sep).join('/');
const ONLY_FILE = !!fileArg;
const PAPERS_JSON = path.join(ROOT, 'src', 'data', 'papers.json');
const FIXTURES = path.join(ROOT, '.tools', 'fixtures', 'paper-structures');

let pass = 0, fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`); }
};
const sha1 = (s) => crypto.createHash('sha1').update(s, 'utf8').digest('hex');
const finish = () => {
  console.log('\n' + '─'.repeat(58));
  console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
  console.log('─'.repeat(58) + '\n');
  process.exit(fail > 0 ? 1 : 0);
};

console.log(`\n══ 校验目标：${STORE_REL}${ONLY_FILE ? '（仅此文件模式）' : ''} ══`);

console.log('\n── A. store 存在且 schema 合法 ──');
ok(fs.existsSync(STORE), `${STORE_REL} 存在`);
if (!fs.existsSync(STORE)) finish();
let store = null;
try {
  store = JSON.parse(fs.readFileSync(STORE, 'utf8'));
  ok(true, `${STORE_REL} 是合法 JSON`);
} catch (e) {
  ok(false, `${STORE_REL} 是合法 JSON`, e.message);
}
ok(store && store.version === STORE_VERSION, `version 必须是 ${STORE_VERSION}`, String(store?.version));
ok(store && Array.isArray(store.papers) && store.papers.length > 0,
  `papers 必须是非空数组（实有 ${store?.papers?.length ?? 0} 份卷子）`);

// ── B. key ↔ papers.json 的 qp URL 对应关系（仅默认模式）──────────────────
let crossErrors = () => [];
if (!ONLY_FILE) {
  console.log('\n── B. 每个卷子的 qp URL 必须能在 papers.json 里找到 ──');
  const paperUrls = new Set();
  let paperRows = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(PAPERS_JSON, 'utf8'));
    for (const b of raw.boards || []) for (const s of b.subjects || []) for (const u of s.units || []) for (const ss of u.sessions || []) {
      if (ss.qp) { paperUrls.add(ss.qp); paperRows++; }
      if (ss.ms) paperUrls.add(ss.ms);
    }
    ok(true, `papers.json 解析成功（${paperRows} 份卷子 / ${paperUrls.size} 个直链）`);
  } catch (e) {
    ok(false, 'papers.json 解析成功', e.message);
  }
  crossErrors = (p) => {
    const errs = [];
    if (typeof p.qpUrl !== 'string' || !paperUrls.has(p.qpUrl)) errs.push(`qpUrl 不在 papers.json 里：${p.qpUrl}`);
    if (p.msUrl && !paperUrls.has(p.msUrl)) errs.push(`msUrl 不在 papers.json 里：${p.msUrl}`);
    if (p.key && typeof p.qpUrl === 'string' && sha1(p.qpUrl) !== p.key) {
      errs.push(`key 与 sha1(qpUrl) 不一致（${p.key} ≠ ${sha1(p.qpUrl)}）`);
    }
    return errs;
  };
}

const storeErrs = validateStore(store, crossErrors);
ok(storeErrs.length === 0, `整份 store 通过 schema${ONLY_FILE ? '' : ' + 交叉校验'}（${storeErrs.length} 处问题）`,
  storeErrs.slice(0, 12).join(' | '));

// ── C/D/E/F/G 逐条显式断言（不只靠 validateStore 一句总账）────────────────
console.log('\n── C. 分值总额三处相等 ──');
for (const [i, p] of (store?.papers || []).entries()) {
  const sumQ = (p.questions || []).reduce((s, q) => s + (q.mark || 0), 0);
  const sumM = (p.markScheme || []).reduce((s, m) => s + (m.totalMark || 0), 0);
  ok(p.totalMarks === sumQ, `papers[${i}] totalMarks(${p.totalMarks}) == 各题 mark 之和(${sumQ})`);
  ok(p.totalMarks === sumM, `papers[${i}] totalMarks(${p.totalMarks}) == 各给分点组 totalMark 之和(${sumM})`);
}

console.log('\n── D. 题号 ↔ 给分点 一一对应 ──');
for (const [i, p] of (store?.papers || []).entries()) {
  const qNos = new Set((p.questions || []).map((q) => q.no));
  const mNos = new Set((p.markScheme || []).map((m) => m.no));
  const missing = [...qNos].filter((n) => !mNos.has(n));
  const orphan = [...mNos].filter((n) => !qNos.has(n));
  ok(missing.length === 0, `papers[${i}] 没有「有题无给分点」的题号`, missing.join(','));
  ok(orphan.length === 0, `papers[${i}] 没有「有给分点无题」的题号`, orphan.join(','));
}

console.log('\n── E/F. 题型自洽 + written 题必须有给分点 ──');
for (const [i, p] of (store?.papers || []).entries()) {
  const msByNo = new Map((p.markScheme || []).map((m) => [m.no, m]));
  for (const q of p.questions || []) {
    if (q.kind === 'mc' || q.kind === 'multi') {
      ok((q.options || []).length >= 2, `papers[${i}] 题 ${q.no}(${q.kind}) options ≥ 2 项`, `实有 ${(q.options || []).length}`);
      ok((q.answer || []).length > 0, `papers[${i}] 题 ${q.no}(${q.kind}) answer 非空`);
      const outside = (q.answer || []).filter((a) => !(q.options || []).includes(a));
      ok(outside.length === 0, `papers[${i}] 题 ${q.no}(${q.kind}) answer 每项都在 options 里`, outside.join(','));
    } else if (q.kind === 'numeric') {
      ok((q.answer || []).length > 0, `papers[${i}] 题 ${q.no}(numeric) answer 非空`);
    } else if (q.kind === 'written') {
      ok((q.answer || []).length === 0, `papers[${i}] 题 ${q.no}(written) answer 是空数组`);
      const m = msByNo.get(q.no);
      ok(!!m && (m.points || []).length > 0, `papers[${i}] 题 ${q.no}(written) 至少 1 个给分点`);
    }
  }
}

console.log('\n── G. 分值不越界 ──');
for (const [i, p] of (store?.papers || []).entries()) {
  for (const m of p.markScheme || []) {
    let sumAwarded = 0;
    let over = [];
    for (const pt of m.points || []) {
      if (typeof pt.mark === 'number' && pt.mark > m.totalMark) {
        over.push(`${pt.code} 的 mark(${pt.mark}) > totalMark(${m.totalMark})`);
      }
      if (typeof pt.awarded === 'number') {
        const cap = typeof pt.maxMark === 'number' ? pt.maxMark : pt.mark;
        if (typeof cap === 'number' && pt.awarded > cap) {
          over.push(`${pt.code} 的 awarded(${pt.awarded}) > ${cap}`);
        }
        sumAwarded += pt.awarded;
      }
    }
    ok(over.length === 0, `papers[${i}] 题 ${m.no} 没有越界的给分点`, over.join('; '));
    ok(sumAwarded <= m.totalMark, `papers[${i}] 题 ${m.no} awarded 之和(${sumAwarded}) ≤ totalMark(${m.totalMark})`);
  }
}

// ── I. 流水线的逐题交叉校验语义（2026-12-08）─────────────────────────────────
//
// 为什么这条要守：CAIE 的卷面**不写** "Q1 (Total 6 marks)" 这类逐题分值标注，
// 文本层抽出来的 `hints.questions` 是空的（实测：9709/21 的文本层只有
// "total mark for this paper is 50."，没有任何逐题标注）。
// 原实现把「文本层里查不到这个题号」当成「这个题号不存在于试卷里」
// ⇒ CAIE 的卷子**一道题都合不进去**（每题都报「题号 N 不在试卷里（已知题号：无）」）。
//
// 正确语义：**没有基准时跳过**（不是放过错，是没有可比的东西），并如实记一行；
// 基准非空时行为不变（缺题号 / 分值对不上仍然判失败 —— 那才是真·对不上）。
if (!ONLY_FILE) {
  console.log('\n── I. 流水线的逐题交叉校验语义 ──');
  // ⚠️ 这里**调用**共享实现（.tools/lib/paper-cross-check.mjs），不是用正则去读源码。
  //   原因：正则只能证明「代码里有这几个字」，不能证明「这几行真会这么判」——
  //   那种断言是本仓反复出现过的假绿来源。行为级断言才能被变异打红。
  const { crossCheckAgainstTextLayer } = await import('./lib/paper-cross-check.mjs');

  /* I1/I2/I3：基准为空（CAIE 卷面没有逐题分值标注）⇒ 跳过逐题比对，不误判 */
  {
    const paper = {
      totalMarks: 50,
      durationMin: 60,
      questions: [{ no: '1', mark: 20 }, { no: '2', mark: 30 }],
      markScheme: [{ no: '1', totalMark: 20 }, { no: '2', totalMark: 30 }]
    };
    const hintsNoPerQuestion = { totalMarks: 50, durationMin: 60, questions: [] };
    const r = crossCheckAgainstTextLayer(paper, hintsNoPerQuestion, 'TEST');
    ok(r.crossCheckable === false,
      'I1 文本层没有逐题分值时，判定为「不可逐题交叉校验」（crossCheckable=false）');
    ok(r.errors.length === 0,
      'I2 基准不可用时不把每一题都判成「不在试卷里」（否则 CAIE 卷一道题都合不进去）',
      r.errors.join('; '));
    ok(r.notes.length === 1 && /没有逐题分值标注/.test(r.notes[0]),
      'I3 基准不可用时如实记一行（不是静默跳过）', JSON.stringify(r.notes));
  }

  /* I4/I5：基准非空 ⇒ 缺题号 / 分值不一致仍然判失败（没被放过） */
  {
    const paper = {
      totalMarks: 50,
      questions: [{ no: '1', mark: 20 }, { no: '2', mark: 30 }],
      markScheme: [{ no: '1', totalMark: 20 }, { no: '2', totalMark: 30 }]
    };
    const missing = crossCheckAgainstTextLayer(
      paper, { totalMarks: 50, questions: [{ no: '1', mark: 20 }] }, 'TEST');
    ok(missing.crossCheckable === true, 'I4 基准非空时判定为可逐题交叉校验');
    ok(missing.errors.some((e) => /题号 2 不在试卷里/.test(e)),
      'I5 基准可用时「题号不在试卷里」仍然判失败（没被放过）', missing.errors.join('; '));

    const mismatch = crossCheckAgainstTextLayer(
      paper, { totalMarks: 50, questions: [{ no: '1', mark: 25 }, { no: '2', mark: 30 }] }, 'TEST');
    ok(mismatch.errors.some((e) => /题号 1 分值\(20\) 与试卷标注\(25\)/.test(e)),
      'I6 基准可用时逐题分值不一致仍然判失败', mismatch.errors.join('; '));

    const msMismatch = crossCheckAgainstTextLayer(
      paper, { totalMarks: 50, questions: [{ no: '1', mark: 20 }, { no: '2', mark: 30 }] }, 'TEST');
    ok(msMismatch.errors.length === 0,
      'I7 基准与卷面完全一致时不产生任何错误', msMismatch.errors.join('; '));
  }

  /* I8：merge 必须真的调用这份共享实现（不许各写一份） */
  {
    const toolSrc = fs.readFileSync(path.join(ROOT, '.tools', 'paper-structure.mjs'), 'utf8');
    ok(/crossCheckAgainstTextLayer\(paper,\s*hints,\s*label\)/.test(toolSrc),
      'I8 merge 走的是共享的 crossCheckAgainstTextLayer（不是自己内联一份）');
    ok(!/const hq = new Map\(hints\.questions/.test(toolSrc),
      'I9 merge 里不再留一份内联的逐题校验（避免两处逻辑分叉）');
  }
}

// ── J. note 的「未入库题数」= 声明题数 − 入库题面数（2026-12-13）────────────
// 为什么：note 曾另算一份 `excluded.length`（解析失败条数，可能含重复/错号），
// 与标题的声明题数不同源 ⇒ 3 份卷 note 写 9/4/2，按「声明 − 入库」实际是 8/3/1。
// 生成侧已收敛到 `declaredQuestions` 单一来源；这里守数据本身不再漂移。
if (!ONLY_FILE && store && Array.isArray(store.papers)) {
  console.log('\n── J. note 的未入库题数 = 声明题数 − 入库题面数 ──');
  let notePapers = 0;
  for (const p of store.papers) {
    const note = (p.verification && p.verification.note) || '';
    const noteN = /另有\s*(\d+)\s*道题/.exec(note);
    if (!noteN) continue;
    const titleM = /文本层入库\s*(\d+)\/(\d+)\s*题/.exec(p.title || '');
    ok(!!titleM, `${p.title || p.key}: 写了「另有未入库题」就必须在标题声明「入库 X/Y 题」`);
    if (!titleM) continue;
    notePapers++;
    const embedded = (p.questions || []).length;
    const declared = Number(titleM[2]);
    ok(Number(titleM[1]) === embedded,
      `${p.title}: 标题的入库题数(${titleM[1]}) == 实际题面数(${embedded})`);
    ok(Number(noteN[1]) === declared - embedded,
      `${p.title}: note 的未入库题数(${noteN[1]}) == 声明题数(${declared}) − 入库题面数(${embedded}) = ${declared - embedded}`);
  }
  ok(notePapers > 0, `至少校验 1 份带「另有 N 道题」note 的卷（实有 ${notePapers}）`);
}

// ── H. 夹具自检（门禁自己有判别力，不是恒真）—— 仅默认模式 ─────────────────
if (!ONLY_FILE) {
  console.log('\n── H. 夹具自检（门禁自己有判别力，不是恒真）──');
  if (fs.existsSync(FIXTURES)) {
    const files = fs.readdirSync(FIXTURES).filter((f) => f.endsWith('.json')).sort();
    ok(files.length >= 2, `夹具目录里有 ≥2 份样例（实有 ${files.length}）`);
    for (const f of files) {
      const obj = JSON.parse(fs.readFileSync(path.join(FIXTURES, f), 'utf8'));
      const errs = validateStore(obj, null);
      if (f === 'invalid-sample.json') {
        ok(errs.length > 0, `${f} 必须被校验器拒绝（判别力自证）`, `实得 ${errs.length} 处错误`);
        ok(errs.length >= 3, `${f} 至少触发 3 类错误（mc 选项数 / 题号不对应 / 总分不等）`, `实得 ${errs.length}`);
      } else {
        ok(errs.length === 0, `${f} 是合法样例，必须通过校验`, errs.slice(0, 6).join(' | '));
      }
    }
  } else {
    ok(false, '夹具目录 .tools/fixtures/paper-structures/ 存在');
  }
}

finish();
