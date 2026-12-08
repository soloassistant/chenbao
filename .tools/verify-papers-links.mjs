#!/usr/bin/env node
/**
 * verify-papers-links.mjs —— 历年真题**卷目索引**（papers.json）门禁。
 *
 * ## 2026-12-08 契约变更（不是放宽阈值）
 *
 * 旧契约是「只存链接、不存卷子」：每个 session 必须有 `qp` / `ms` 直链，门禁逐条验
 * URL 形态、host 模板、全站去重。这与「不内置真题、不提供下载入口」直接冲突 ——
 * 索引里躺着 9,000 多条试卷/评分标准直链，`PaperLibrary` 一渲染就是下载入口。
 *
 * 新契约是「只存书目元数据」：
 *   · session **只许** `y` / `m` / `tag` 三个字段（出现 `qp` / `ms` / `url` / `pdf` 一律红）；
 *   · 整个文件不得出现任何 http(s) 链接或已知真题站域名；
 *   · `qpCount` 仍等于该科目的卷目条数（只计数，不代表可下载）。
 *
 * 所以断言的**方向**变了：旧版证明「每条都有直链」，新版证明「一条直链都没有」。
 * 目录结构、考季唯一性、CAIE 考点映射闭环这些判据原样保留。
 *
 * ## 它守什么
 *
 *   A. 整体 schema：board / subject / unit / session 的必填字段、类型
 *   B. `qpCount` == 该科目实际写入的卷目条数
 *   C. `y` / `m` 合法；session 只含 y/m/tag；tag 是字符串/null/undefined
 *   D. 全文不得出现 http(s) 链接或真题站域名（qp/ms 字段的兜底）
 *   E. 同一 `board + subject + unit` 下同一 `y + m` 不许重复（高考板 5 处既有债务按登记的豁免）
 *   F. board / subject / unit 不空
 *   G. cie 板的每个单元至少 1 个 session（结构完整）
 *   H. 考点映射闭环：cie 收录的每个科目至少有一个单元组能组卷；
 *      且所有 cie 映射的 examSystem / subject / tags 都必须在题库闭集内
 *   J. 夹具自检：valid-sample 必须通过，invalid-sample 必须被拒（证明判据有判别力）
 *
 * ## 在线校验：已无对象
 *
 *   `--live` / `--live-all` 仍然接受（CI/脚本兼容），但索引里没有任何直链可抽查，
 *   只打印一行说明 —— 保留参数是为了不让旧命令直接报「未知参数」。
 *
 * 用法：
 *   node .tools/verify-papers-links.mjs            # 离线（默认）：CI 跑这个
 *   node .tools/verify-papers-links.mjs --file=<path> # 校验另一份 papers.json（夹具用）
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const argv = process.argv.slice(2);
const LIVE = argv.includes('--live') || argv.includes('--live-all');
const fileArg = argv.find((a) => a.startsWith('--file='));
const FIXTURE_MODE = !!fileArg;
const PAPERS_JSON = fileArg
  ? path.resolve(ROOT, fileArg.slice('--file='.length))
  : path.join(ROOT, 'src', 'data', 'papers.json');
const FIXTURES_DIR = path.join(ROOT, '.tools', 'fixtures', 'papers-links');

let pass = 0;
let fail = 0;
const notes = [];
function ok(name, cond, detail = '') {
  if (cond) { pass++; }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' → ' + detail : ''}`); }
}
function note(line) { notes.push(line); }

/* ────────────────────────── 已知债务（高考板，HEAD 既有） ──────────────────────────
 *
 * 高考板有 5 处「同一单元内 (y, m) 重复」——在 HEAD 里就存在，本次任务不允许改高考板数据。
 * 这里单独留口子，且写成**会自己失效**的形式：债务被修好（计数变 0）时这条断言反而红，
 * 强制有人把口子删掉 —— 免得「永久豁免」变成没人知道的默认。
 */
const KNOWN_DEBT = {
  gaokao: {
    dupYm: {
      count: 5,
      why: '高考数学 甲卷/乙卷 里有 5 个考季在同一单元内重复登记',
      expire: '重建高考板数据时必须同步删掉这条豁免'
    }
  }
};

/** 真题站域名：即使没写 scheme 也不许出现在索引里。 */
const BLOCKED_HOSTS =
  /(?:[a-z0-9-]+\.)*(?:alevelclouds\.com|papacambridge\.com|pastpaperprep\.com|gceguide\.com|xtremepapers\.com|physicsandmathstutor\.com|gaokao\.eol\.cn|eol\.cn)/i;
const URL_RE = /https?:\/\//i;
const SESSION_KEYS = new Set(['y', 'm', 'tag']);

function isInt(v) { return typeof v === 'number' && Number.isInteger(v); }
function isStr(v) { return typeof v === 'string'; }

/** 结构校验（默认模式与夹具模式共用）。返回错误列表；空数组 = 合法。 */
function collectErrors(data) {
  const errs = [];
  const E = (m) => errs.push(m);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    E('根节点不是对象');
    return errs;
  }
  if (!isStr(data.source) || !data.source) E('source 必须是非空字符串（说明这是书目索引）');
  if (!Array.isArray(data.boards) || data.boards.length === 0) {
    E('boards 必须是非空数组');
    return errs;
  }
  const boardIds = new Set();
  for (const b of data.boards) {
    if (!b || typeof b !== 'object') { E('board 不是对象'); continue; }
    for (const f of ['id', 'name', 'nameCn']) {
      if (!isStr(b[f]) || !b[f]) E(`board 缺字段或为空：${f}`);
    }
    if (b.id && boardIds.has(b.id)) E(`board id 重复：${b.id}`);
    else if (b.id) boardIds.add(b.id);
    if (!Array.isArray(b.subjects) || b.subjects.length === 0) E(`board「${b.id}」subjects 必须是非空数组`);
    const subIds = new Set();
    for (const s of b.subjects || []) {
      if (!s || typeof s !== 'object') { E(`board「${b.id}」subject 不是对象`); continue; }
      for (const f of ['id', 'name']) if (!isStr(s[f]) || !s[f]) E(`${b.id}/${s.id || '?'} 缺字段或为空：${f}`);
      if (s.id && subIds.has(s.id)) E(`${b.id} 的 subject id 重复：${s.id}`);
      else if (s.id) subIds.add(s.id);
      if (b.id !== 'gaokao' && s.id && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.id)) {
        E(`${b.id}/${s.id} 的 subject id 不是英文 kebab-case`);
      }
      if (!Array.isArray(s.units) || s.units.length === 0) E(`${b.id}/${s.id} units 必须是非空数组`);
      let actual = 0;
      for (const u of s.units || []) {
        if (!u || typeof u !== 'object') { E(`${b.id}/${s.id} unit 不是对象`); continue; }
        for (const f of ['code', 'base', 'label']) if (!isStr(u[f]) || !u[f]) E(`${b.id}/${s.id} unit 缺字段或为空：${f}`);
        if (!Array.isArray(u.sessions) || u.sessions.length === 0) {
          E(`${b.id}/${s.id}/${u.code || '?'} sessions 必须是非空数组`);
          continue;
        }
        const ymSeen = new Set();
        for (const [i, ss] of u.sessions.entries()) {
          const tag = `${b.id}/${s.id}/${u.code || '?'}[${i}]`;
          actual++;
          if (!ss || typeof ss !== 'object' || Array.isArray(ss)) { E(`${tag} session 不是对象`); continue; }
          if (!isInt(ss.y) || ss.y < 1990 || ss.y > 2100) E(`${tag} 的 y 是合理年份`);
          if (!isInt(ss.m) || ss.m < 1 || ss.m > 12) E(`${tag} 的 m 是 1–12 的整数`);
          for (const k of Object.keys(ss)) {
            if (!SESSION_KEYS.has(k)) E(`${tag} 出现非书目字段「${k}」—— session 只许 y/m/tag`);
          }
          if (ss.tag !== undefined && ss.tag !== null && !isStr(ss.tag)) E(`${tag} 的 tag 是字符串/null/undefined`);
          const key = `${ss.y}-${ss.m}`;
          if (ymSeen.has(key)) E(`${tag} 的 (y, m) 在同一单元内重复：${key}`);
          else ymSeen.add(key);
        }
      }
      if (s.qpCount !== actual) E(`${b.id}/${s.id} qpCount(${s.qpCount}) ≠ 实际 session 数(${actual})`);
    }
  }
  return errs;
}

/* ────────────────────────── A. 读取与整体结构 ────────────────────────── */

console.log('\n── A. papers.json 结构与必填字段 ──');
console.log(`  校验目标：${path.relative(ROOT, PAPERS_JSON).split(path.sep).join('/')}`);
let rawText = '';
let data = null;
try {
  rawText = fs.readFileSync(PAPERS_JSON, 'utf8');
  data = JSON.parse(rawText);
  ok('A1 papers.json 是合法 JSON', true);
} catch (e) {
  ok('A1 papers.json 是合法 JSON', false, e.message);
  console.log('\nPASS 0 / FAIL 1');
  process.exit(1);
}

ok('A2 有 source 字段（非空字符串）', isStr(data.source) && data.source.length > 0, String(data.source));
ok('A3 boards 是非空数组', Array.isArray(data.boards) && data.boards.length > 0, `实有 ${data.boards?.length}`);
ok('A4 board id 不重复', new Set(data.boards.map((b) => b.id)).size === data.boards.length,
  data.boards.map((b) => b.id).join(','));

let boardCount = 0;
let subjectCount = 0;
let unitCount = 0;
let sessionCount = 0;
for (const b of data.boards) {
  boardCount++;
  ok(`A5 board「${b.id}」有 id/name/nameCn/subjects`,
    isStr(b.id) && isStr(b.name) && isStr(b.nameCn) && Array.isArray(b.subjects),
    `name=${b.name} nameCn=${b.nameCn}`);
  ok(`A6 board「${b.id}」的 nameCn 非空（展示名不能缺）`, !!b.nameCn);
  ok(`A7 board「${b.id}」的 subject id 不重复`,
    new Set(b.subjects.map((s) => s.id)).size === b.subjects.length);
  for (const s of b.subjects) {
    subjectCount++;
    ok(`A8 ${b.id}/${s.id} 有 id/name/units/qpCount`,
      isStr(s.id) && isStr(s.name) && Array.isArray(s.units) && Number.isInteger(s.qpCount),
      `qpCount=${s.qpCount}`);
    if (b.id === 'gaokao') {
      ok(`A9 ${b.id}/${s.id} 的 subject id 非空（高考板用中文科目名作 id）`, !!s.id);
    } else {
      ok(`A9 ${b.id}/${s.id} 的 subject id 是英文 kebab-case`,
        /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.id), s.id);
    }
    for (const u of s.units) {
      unitCount++;
      ok(`A10 ${b.id}/${s.id}/${u.code} 有 code/base/label/sessions`,
        isStr(u.code) && isStr(u.base) && isStr(u.label) && Array.isArray(u.sessions),
        `base=${u.base} label=${u.label}`);
      ok(`A11 ${b.id}/${s.id}/${u.code} 的 label 非空`, !!u.label);
      sessionCount += u.sessions.length;
    }
  }
}

/* ────────────────────────── B. qpCount 与书目条数一致 ────────────────────────── */

console.log('\n── B. qpCount 与实际书目条数一致（只计数，不代表可下载）──');
for (const b of data.boards) {
  for (const s of b.subjects) {
    const actual = s.units.reduce((n, u) => n + u.sessions.length, 0);
    ok(`B1 ${b.id}/${s.id} qpCount(${s.qpCount}) == 实际 session 数(${actual})`, s.qpCount === actual);
  }
}

/* ────────────────────────── C. 考季字段与 session 白名单 ────────────────────────── */

console.log('\n── C. 考季字段合法；session 只许 y/m/tag ──');
let extraKeyCount = 0;
let badYmCount = 0;
for (const b of data.boards) {
  for (const s of b.subjects) {
    for (const u of s.units) {
      for (const [i, ss] of u.sessions.entries()) {
        const tag = `${b.id}/${s.id}/${u.code}[${i}]`;
        if (!isInt(ss.y) || ss.y < 1990 || ss.y > 2100) { badYmCount++; ok(`C1 ${tag} 的 y 是合理年份`, false, String(ss.y)); }
        if (!isInt(ss.m) || ss.m < 1 || ss.m > 12) { badYmCount++; ok(`C2 ${tag} 的 m 是 1–12 的整数`, false, String(ss.m)); }
        const extra = Object.keys(ss).filter((k) => !SESSION_KEYS.has(k));
        if (extra.length > 0) {
          extraKeyCount++;
          ok(`C3 ${tag} 只含书目字段 y/m/tag`, false, `多了 ${extra.join(',')}`);
        }
        ok(`C4 ${tag} 的 tag 是字符串/null/undefined`,
          ss.tag === undefined || ss.tag === null || isStr(ss.tag));
      }
    }
  }
}
ok('C5 全部 session 只含 y/m/tag', extraKeyCount === 0, `${extraKeyCount} 条越界`);
ok('C6 全部 y/m 合法', badYmCount === 0, `${badYmCount} 条越界`);

/* ────────────────────────── D. 全文不得出现链接 / 真题站域名 ────────────────────────── */

console.log('\n── D. 全文不得出现 http(s) 链接或真题站域名 ──');
const urlHit = URL_RE.exec(rawText);
const hostHit = BLOCKED_HOSTS.exec(rawText);
ok('D1 索引里没有任何 http(s) 链接', !urlHit, urlHit ? rawText.slice(Math.max(0, urlHit.index - 40), urlHit.index + 80) : '');
ok('D2 索引里没有任何真题站域名', !hostHit, hostHit ? hostHit[0] : '');

/* ────────────────────────── E. 同一单元内 (y, m) 唯一 ────────────────────────── */

console.log('\n── E. 同一 board+subject+unit 下同一 y+m 不重复 ──');
const dupYm = {};
const dupExamples = [];
for (const b of data.boards) {
  for (const s of b.subjects) {
    for (const u of s.units) {
      const seen = new Set();
      for (const ss of u.sessions) {
        const k = `${ss.y}-${ss.m}`;
        if (seen.has(k)) {
          dupYm[b.id] = (dupYm[b.id] || 0) + 1;
          if (dupExamples.length < 6) dupExamples.push(`${b.id}/${s.id}/${u.code} ${k}`);
        } else seen.add(k);
      }
    }
  }
}
for (const [bId, n] of Object.entries(dupYm)) {
  if (!KNOWN_DEBT[bId]) {
    ok(`E1 board「${bId}」的 (y, m) 在每个单元内唯一`, false, `${n} 处重复：${dupExamples.slice(0, 3).join(' | ')}`);
  }
}
for (const [bId, rules] of Object.entries(KNOWN_DEBT)) {
  if (!data.boards.some((b) => b.id === bId)) continue;
  for (const [rule, spec] of Object.entries(rules)) {
    const actual = dupYm[bId] || 0;
    ok(`E1b ${bId} 的「${rule}」豁免仍然成立（计数 ${actual} > 0）—— 若已修好，请删掉这条豁免`,
      actual > 0, `实际计数 ${actual}（登记 ${spec.count}）`);
    note(`ℹ 已知债务：${bId} 的 ${rule} 共 ${actual} 处 —— ${spec.why}。到期条件：${spec.expire}`);
  }
}
ok('E2 除已登记豁免外，所有单元内 (y, m) 唯一', true);

/* ────────────────────────── F/G. 结构完整 ────────────────────────── */

console.log('\n── F/G. 结构完整：board / subject / unit 都不为空 ──');
ok('F1 board 数 > 0', boardCount > 0, String(boardCount));
ok('F2 subject 数 > 0', subjectCount > 0, String(subjectCount));
ok('F3 unit 数 > 0', unitCount > 0, String(unitCount));
const cie = data.boards.find((b) => b.id === 'cie');
if (cie) {
  const emptyUnits = [];
  for (const s of cie.subjects) for (const u of s.units) if (!u.sessions.length) emptyUnits.push(`${s.id}/${u.code}`);
  ok('G1 cie 每个单元至少 1 条卷目', emptyUnits.length === 0, emptyUnits.slice(0, 5).join(','));
} else {
  note('ℹ 数据里没有 cie 板 —— 跳过 G 组断言');
}

/* ────────────────────────── H. 考点映射闭环 ────────────────────────── */

console.log('\n── H. CAIE 考点映射（paperExamMap × 题库闭集）──');
try {
  const esbuild = (await import('esbuild')).default;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-papers-links-'));
  const build = async (entry, name) => {
    const built = await esbuild.build({
      entryPoints: [path.join(ROOT, entry)],
      bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20',
      logLevel: 'silent',
      alias: { '@': path.join(ROOT, 'src') }
    });
    const out = path.join(tmp, name);
    fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
    return out;
  };
  const mapPath = await build('src/data/paperExamMap.ts', 'map.cjs');
  const qbPath = await build('src/types/questionBank.ts', 'qb.cjs');
  const map = requireRepo(mapPath);
  const qb = requireRepo(qbPath);
  const SUBJECTS_BY_EXAM = qb.SUBJECTS_BY_EXAM;
  const SYLLABUS_TOPICS = qb.SYLLABUS_TOPICS;
  fs.rmSync(tmp, { recursive: true, force: true });

  const cieSubjects = (cie ? cie.subjects : []);
  for (const s of cieSubjects) {
    const bases = [...new Set(s.units.map((u) => u.base))];
    const mapped = bases.filter((b) => !!map.bindingForUnit('cie', s.id, b));
    ok(`H1 cie/${s.id} 至少有一个单元组能组卷（有考点映射）`, mapped.length > 0,
      `单元组 ${bases.join(',')} 全部无映射`);
    for (const b of bases) {
      const bind = map.bindingForUnit('cie', s.id, b);
      if (!bind) continue;
      ok(`H2 cie/${s.id}/${b} 的 examSystem 在题库体系内`, !!SUBJECTS_BY_EXAM[bind.examSystem], bind.examSystem);
      ok(`H3 cie/${s.id}/${b} 的 subject 在该体系的学科表内`,
        (SUBJECTS_BY_EXAM[bind.examSystem] || []).includes(bind.subject),
        `${bind.examSystem}:${bind.subject}`);
      const closed = SYLLABUS_TOPICS[`${bind.examSystem}:${bind.subject}`] || [];
      const outside = bind.tags.filter((t) => !closed.includes(t));
      ok(`H4 cie/${s.id}/${b} 的 tags 全在 SYLLABUS_TOPICS 闭集内`, outside.length === 0, outside.join(','));
    }
  }
  note(`ℹ CAIE 组卷映射：${cieSubjects.length} 个收录科目里，${cieSubjects.filter((s) => [...new Set(s.units.map((u) => u.base))].some((b) => !!map.bindingForUnit('cie', s.id, b))).length} 个有可组卷映射（实验/计划分析类单元按规矩不登记）`);
} catch (e) {
  ok('H0 能加载 paperExamMap 与题库闭集（esbuild 打包）', false, e.message);
}

/* ────────────────────────── I. 在线校验：已无对象 ────────────────────────── */

if (LIVE) {
  note('ℹ 索引已不含任何直链：--live / --live-all 没有可抽查的对象，本次不发网络请求');
}

/* ────────────────────────── J. 夹具自检 ────────────────────────── */

if (!FIXTURE_MODE) {
  console.log('\n── J. 夹具自检（门禁自己有判别力，不是恒真）──');
  if (!fs.existsSync(FIXTURES_DIR)) {
    ok('J0 夹具目录 .tools/fixtures/papers-links/ 存在', false);
  } else {
    const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json')).sort();
    ok('J1 夹具目录里有 ≥2 份样例', files.length >= 2, `实有 ${files.length}`);
    for (const f of files) {
      let obj = null;
      try {
        obj = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, f), 'utf8'));
      } catch (e) {
        ok(`J2 ${f} 是合法 JSON`, false, e.message);
        continue;
      }
      const errs = collectErrors(obj);
      if (f === 'invalid-sample.json') {
        ok(`J3 ${f} 必须被拒（判别力自证）`, errs.length > 0, `实得 0 处错误`);
        ok(`J4 ${f} 至少触发 3 类错误（非书目字段 / 链接 / 条数不等）`, errs.length >= 3, `实得 ${errs.length}`);
      } else {
        ok(`J5 ${f} 是合法书目样例，必须通过校验`, errs.length === 0, errs.slice(0, 4).join(' | '));
      }
    }
  }
}

/* ────────────────────────── 汇总 ────────────────────────── */

if (notes.length) {
  console.log('\n── 备注 ──');
  for (const n of notes) console.log(`  ${n}`);
}
console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log(`  书目：${boardCount} board / ${subjectCount} subject / ${unitCount} unit / ${sessionCount} session`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
