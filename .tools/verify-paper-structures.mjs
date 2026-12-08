#!/usr/bin/env node
/**
 * verify-paper-structures.mjs —— 真题结构化数据的静态门禁。
 *
 * 守什么（每条都对应一种「看起来对、其实错」的坏数据）：
 *   A. `src/data/paperStructures.json` 存在、schema 合法（version / papers 结构）。
 *   B. 站内结构化卷**只许自编样例**（2026-12-08 边界收口）：
 *        qpUrl / msUrl 只能是 `sample://` 站内标识，不得是可下载链接；
 *        title 必须明确标注「样例卷·自编题，非历年真题」；
 *        key 必须等于 sha1(qpUrl)；且该标识不得出现在真题索引 papers.json 里。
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
 *       校验 src/data/paperStructures.json（含「只许自编样例」+ 夹具自检）。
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

// ── B. 内置卷只许自编样例（仅默认模式）──────────────────────────────────
let crossErrors = () => [];
if (!ONLY_FILE) {
  console.log('\n── B. 内置卷只许自编样例（sample:// + 明确标注 + 不在真题索引里）──');
  const paperUrls = new Set();
  let paperRows = 0;
  try {
    const raw = JSON.parse(fs.readFileSync(PAPERS_JSON, 'utf8'));
    for (const b of raw.boards || []) for (const s of b.subjects || []) for (const u of s.units || []) for (const ss of u.sessions || []) {
      paperRows++;
      if (ss.qp) paperUrls.add(ss.qp);
      if (ss.ms) paperUrls.add(ss.ms);
    }
    ok(true, `papers.json 解析成功（${paperRows} 条卷目 / ${paperUrls.size} 个直链）`);
    ok(paperUrls.size === 0, 'papers.json 不含任何 qp/ms 直链', `${paperUrls.size} 个`);
  } catch (e) {
    ok(false, 'papers.json 解析成功', e.message);
  }
  crossErrors = (p) => {
    const errs = [];
    for (const field of ['qpUrl', 'msUrl']) {
      const v = p[field];
      if (typeof v !== 'string' || !v.startsWith('sample://')) {
        errs.push(`${field} 必须是站内 sample:// 标识（不能是可下载链接）：${v}`);
      } else if (paperUrls.has(v)) {
        errs.push(`${field} 出现在真题索引 papers.json 里（说明它是真题，不是自编样例）：${v}`);
      }
    }
    if (!String(p.title || '').includes('样例卷·自编题，非历年真题')) {
      errs.push('title 必须明确标注「样例卷·自编题，非历年真题」');
    }
    if (p.key && typeof p.qpUrl === 'string' && sha1(p.qpUrl) !== p.key) {
      errs.push(`key 与 sha1(qpUrl) 不一致（${p.key} ≠ ${sha1(p.qpUrl)}）`);
    }
    return errs;
  };
}

const storeErrs = validateStore(store, crossErrors);
ok(storeErrs.length === 0, `整份 store 通过 schema${ONLY_FILE ? '' : ' + 自编样例约束'}（${storeErrs.length} 处问题）`,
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
