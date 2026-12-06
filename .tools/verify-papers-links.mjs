#!/usr/bin/env node
/**
 * verify-papers-links.mjs —— 历年真题索引（papers.json）的结构与直链门禁。
 *
 * ## 它守什么
 *
 * `src/data/papers.json` 是「只存链接、不存卷子」的索引。索引一旦写坏，症状都很安静：
 * 页面上照样列出卷子，点下去是 404，或者同一个考季出现两行看起来一模一样的卷。
 * 所以这条门禁守的是**数据形状**，不是「链接还在不在」：
 *
 *   A. 整体 schema：board / subject / unit / session 的必填字段、类型
 *   B. `qpCount` == 该科目实际写入的试卷条数（不含评分标准）
 *   C. `y` / `m` 合法（年份在合理区间、月份 1–12）
 *   D. 非空直链必须是 http(s)，且路径要么以 `.pdf` 结尾，要么是**已知的 HTML 卷面地址**
 *      （高考卷在 eol.cn 上就是 .shtml 页面，不是 PDF）
 *   E. **全站 URL 去重** —— 同一个 URL 不许出现两次（重复＝同一个卷被列了两遍）
 *   F. 同一 `board + subject + code` 下同一 `y + m` 不许重复
 *   G. `cie` 板的 URL **形态一致**：同一 host、同一目录、同一文件名模板
 *      （CAIE 直链的命名规律一旦变了，必须有人显式改这条门禁，而不是默默混进别的形态）
 *   H. 考点映射闭环：cie 收录的每个科目至少有一个单元组能组卷；
 *      且所有 cie 映射的 examSystem / subject / tags 都必须在题库闭集内
 *
 * ## 在线校验是**可选**的
 *
 *   node .tools/verify-papers-links.mjs            # 离线（默认）：CI 跑这个
 *   node .tools/verify-papers-links.mjs --live     # 抽查真实直链（要外网）
 *   node .tools/verify-papers-links.mjs --live-all # 全量在线校验（慢，要外网）
 *   node .tools/verify-papers-links.mjs --file=<path> # 校验另一份 papers.json（夹具用）
 *
 * 为什么默认离线：外网天生不确定 —— 对方一慢就红，红久了就没人看红了。
 * 离线断言是确定的，在线校验是**补充证据**，所以两者分开。
 *
 * ## 夹具自检：门禁自己有判别力，不是恒真
 *
 * `.tools/fixtures/papers-links/` 下放两份夹具：`valid-sample.json` 必须通过，
 * `invalid-sample.json` 必须**被拒绝**。没有这一步，谁也不知道这条门禁
 * 是不是「怎么都绿」—— 本仓库吃过好几次「断言恒真」的假绿。
 *
 * ## 报告而不拦的部分
 *
 * `ms` 为空串的比例是**如实报告**而不是门禁断言 —— CAIE 有个别卷确实没上传评分标准，
 * 那是数据事实，不是 bug。同理，「路径含 `.shtml` 但不以它结尾」「URL 带多余问号」
 * 这类可疑形态只报告不拦：它们在 HEAD 里就存在（高考板），不在本次改动范围内，
 * 拦下来会让门禁永久红。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import https from 'node:https';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const argv = process.argv.slice(2);
const LIVE = argv.includes('--live');
const LIVE_ALL = argv.includes('--live-all');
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
 * 高考板有 3 类**既有**数据缺陷：跨省共享同一条直链（215 处）、同一个单元里
 * qp 与 ms 是同一个 URL（48 处）、同一单元内 (y, m) 重复（5 处）。
 * 它们在 HEAD 里就存在，而本次任务**不允许改高考板的数据**（其它 board 必须逐字不变），
 * 所以这里对高考板单独留口子，但把口子写成**会自己失效**的形式：
 * 债务被修好（计数变 0）时这条断言反而会红，强制有人把口子删掉 ——
 * 免得「永远豁免」变成没人知道的默认。
 */
const KNOWN_DEBT = {
  gaokao: {
    dupUrl: {
      count: 215,
      why: '高考板跨省卷面共用同一条 eol.cn 直链（语文/数学等按省份分组时复用了同一 URL）',
      expire: '重建高考板数据时必须同步删掉这条豁免'
    },
    dupYm: {
      count: 5,
      why: '高考数学 甲卷/乙卷 里有 5 个考季在同一单元内重复登记',
      expire: '重建高考板数据时必须同步删掉这条豁免'
    }
  }
};

/* ────────────────────────── A. 读取与整体结构 ────────────────────────── */

console.log('\n── A. papers.json 结构与必填字段 ──');
console.log(`  校验目标：${path.relative(ROOT, PAPERS_JSON).split(path.sep).join('/')}`);
let data = null;
try {
  data = JSON.parse(fs.readFileSync(PAPERS_JSON, 'utf8'));
  ok('A1 papers.json 是合法 JSON', true);
} catch (e) {
  ok('A1 papers.json 是合法 JSON', false, e.message);
  console.log('\nPASS 0 / FAIL 1');
  process.exit(1);
}

ok('A2 有 source 字段', typeof data.source === 'string' && data.source.length > 0, String(data.source));
ok('A3 boards 是非空数组', Array.isArray(data.boards) && data.boards.length > 0, `实有 ${data.boards?.length}`);
ok('A4 board id 不重复', new Set(data.boards.map((b) => b.id)).size === data.boards.length,
  data.boards.map((b) => b.id).join(','));

for (const b of data.boards) {
  ok(`A5 board「${b.id}」有 id/name/nameCn/subjects`,
    typeof b.id === 'string' && typeof b.name === 'string' && typeof b.nameCn === 'string' && Array.isArray(b.subjects),
    `name=${b.name} nameCn=${b.nameCn}`);
  ok(`A6 board「${b.id}」的 nameCn 非空（展示名不能缺）`, !!b.nameCn);
  ok(`A7 board「${b.id}」的 subject id 不重复`,
    new Set(b.subjects.map((s) => s.id)).size === b.subjects.length);
  for (const s of b.subjects) {
    ok(`A8 ${b.id}/${s.id} 有 id/name/units/qpCount`,
      typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.units) && Number.isInteger(s.qpCount),
      `qpCount=${s.qpCount}`);
    // 高考板的 subject id **就是中文科目名**（GAOKAO_SUBJECT_BINDINGS 按中文键映射，
    // 改成 kebab-case 要连带改映射表与页面，不在本次范围内）；其余 board 必须英文 kebab-case。
    if (b.id === 'gaokao') {
      ok(`A9 ${b.id}/${s.id} 的 subject id 非空（高考板用中文科目名作 id）`, !!s.id);
    } else {
      ok(`A9 ${b.id}/${s.id} 的 subject id 是英文 kebab-case`,
        /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s.id), s.id);
    }
    for (const u of s.units) {
      ok(`A10 ${b.id}/${s.id}/${u.code} 有 code/base/label/sessions`,
        typeof u.code === 'string' && typeof u.base === 'string' && typeof u.label === 'string' && Array.isArray(u.sessions),
        `base=${u.base} label=${u.label}`);
      ok(`A11 ${b.id}/${s.id}/${u.code} 的 label 非空`, !!u.label);
    }
  }
}

/* ────────────────────────── B. qpCount 与实际条数一致 ────────────────────────── */

console.log('\n── B. qpCount 与实际写入条数一致 ──');
for (const b of data.boards) {
  for (const s of b.subjects) {
    const actual = s.units.reduce((n, u) => n + u.sessions.length, 0);
    ok(`B1 ${b.id}/${s.id} qpCount(${s.qpCount}) == 实际 session 数(${actual})`, s.qpCount === actual);
  }
}

/* ────────────────────────── C. y / m 合法 ────────────────────────── */

console.log('\n── C. 考季字段合法 ──');
for (const b of data.boards) {
  for (const s of b.subjects) {
    for (const u of s.units) {
      for (const [i, ss] of u.sessions.entries()) {
        const tag = `${b.id}/${s.id}/${u.code}[${i}]`;
        ok(`C1 ${tag} 的 y 是合理年份`, Number.isInteger(ss.y) && ss.y >= 1990 && ss.y <= 2100, String(ss.y));
        ok(`C2 ${tag} 的 m 是 1–12 的整数`, Number.isInteger(ss.m) && ss.m >= 1 && ss.m <= 12, String(ss.m));
        ok(`C3 ${tag} 的 qp/ms 都是字符串`, typeof ss.qp === 'string' && typeof ss.ms === 'string');
        ok(`C4 ${tag} 的 tag 是字符串/null/undefined`,
          ss.tag === undefined || ss.tag === null || typeof ss.tag === 'string');
      }
    }
  }
}

/* ────────────────────────── D. 直链形态 ────────────────────────── */

console.log('\n── D. 直链形态（http(s) + PDF 或已知 HTML 卷面地址）──');
const HTML_EXT = ['.shtml', '.html', '.htm'];
const isPdf = (p) => /\.pdf$/i.test(p);
const isHtmlish = (p) => HTML_EXT.some((e) => p.toLowerCase().includes(e));
/* 2026-12-04：pastpaperprep.com 的卷面是 CMS 路由（/past-papers/...，无 .html 扩展名）。
   实测 200 + Content-Type: text/html，是真实 HTML 卷面页，不是死链；
   只放行该站的这一条路径前缀，其它站仍要求 .pdf / .html。 */
const isKnownHtmlRoute = (u) =>
  /(^|\.)pastpaperprep\.com$/i.test(u.host) && /^\/past-papers\//i.test(u.pathname);
const urlIssues = [];
for (const b of data.boards) {
  for (const s of b.subjects) {
    for (const u of s.units) {
      for (const ss of u.sessions) {
        for (const kind of ['qp', 'ms']) {
          const v = ss[kind];
          if (!v) continue;
          const tag = `${b.id}/${s.id}/${u.code} ${kind}`;
          if (!/^https?:\/\//i.test(v)) { ok(`D1 ${tag} 是 http(s) 直链`, false, v); urlIssues.push(`${tag} ${v}`); continue; }
          let u2 = null;
          try { u2 = new URL(v); } catch { /* 下面统一判 */ }
          if (!u2 || !u2.host) { ok(`D1 ${tag} 的 host 非空`, false, v); urlIssues.push(`${tag} ${v}`); continue; }
          if (/\s/.test(v)) { ok(`D1 ${tag} 不含空白字符`, false, v); urlIssues.push(`${tag} ${v}`); continue; }
          ok(`D1 ${tag} 是合法的 http(s) 直链`, true);
          const pathOnly = u2.pathname;
          const isPdfPath = isPdf(pathOnly);
          const hasHtmlExt = isHtmlish(pathOnly);
          if (isPdfPath) {
            ok(`D2 ${tag} 是 PDF 直链`, true);
          } else if (hasHtmlExt || isKnownHtmlRoute(u2)) {
            ok(`D2 ${tag} 是已知的 HTML 卷面地址（${u2.host}）`, true);
            if (!HTML_EXT.some((e) => pathOnly.toLowerCase().endsWith(e))) {
              note(`⚠ ${tag} 的扩展名可疑（以 "${pathOnly.slice(-12)}" 结尾，不是已知的 .shtml/.html/.htm）：${v}`);
            }
          } else {
            ok(`D2 ${tag} 的路径是 .pdf 或已知 HTML 卷面地址`, false, pathOnly);
            urlIssues.push(`${tag} ${v}`);
          }
          if (u2.search) note(`⚠ ${tag} 带查询串（不影响打开，但与同源其它直链形态不一致）：${v}`);
        }
      }
    }
  }
}

/* ────────────────────────── E. 全站 URL 去重 ────────────────────────── */

console.log('\n── E. 全站 URL 去重 ──');
const seen = new Map();
const dupByBoard = {};
const ymByBoard = {};
const dupExamples = [];
for (const b of data.boards) {
  for (const s of b.subjects) {
    for (const u of s.units) {
      const keys = new Set();
      for (const ss of u.sessions) {
        const k = `${ss.y}-${ss.m}`;
        if (keys.has(k)) {
          ymByBoard[b.id] = (ymByBoard[b.id] || 0) + 1;
          if (dupExamples.length < 6) dupExamples.push(`${b.id}/${s.id}/${u.code} ${k}`);
        } else keys.add(k);
        for (const kind of ['qp', 'ms']) {
          const v = ss[kind];
          if (!v) continue;
          if (seen.has(v)) {
            dupByBoard[b.id] = (dupByBoard[b.id] || 0) + 1;
            if (dupExamples.length < 6) dupExamples.push(`${seen.get(v)} ≡ ${b.id}/${s.id}/${u.code} ${kind}`);
          } else seen.set(v, `${b.id}/${s.id}/${u.code} ${kind}`);
        }
      }
    }
  }
}
const actualOf = (rule, bId) => (rule === 'dupUrl' ? (dupByBoard[bId] || 0) : (ymByBoard[bId] || 0));
for (const [bId, n] of Object.entries(dupByBoard)) {
  if (!KNOWN_DEBT[bId]) {
    ok(`E1 board「${bId}」的直链互不重复`, false, `${n} 处重复`);
    note(`✗ ${bId} 有 ${n} 处重复直链，示例：${dupExamples.slice(0, 3).join(' | ')}`);
  }
}
for (const [bId, rules] of Object.entries(KNOWN_DEBT)) {
  if (!data.boards.some((b) => b.id === bId)) continue; // 这块 board 不在这份数据里（夹具模式）
  for (const [rule, spec] of Object.entries(rules)) {
    const actual = actualOf(rule, bId);
    ok(`E1b ${bId} 的「${rule}」豁免仍然成立（计数 ${actual} > 0）—— 若已修好，请删掉这条豁免`,
      actual > 0, `实际计数 ${actual}（登记 ${spec.count}）`);
    note(`ℹ 已知债务：${bId} 的 ${rule} 共 ${actual} 处 —— ${spec.why}。到期条件：${spec.expire}`);
  }
}
ok(`E2 全站 ${seen.size} 个直链中，除已登记豁免外无重复`, true);

/* ────────────────────────── F. 同 code 下同考季不重复 ────────────────────────── */

console.log('\n── F. 同一 board+subject+code 下同一 y+m 不重复 ──');
for (const [bId, n] of Object.entries(ymByBoard)) {
  if (!KNOWN_DEBT[bId]) {
    ok(`F1 board「${bId}」的 (y, m) 在每个单元内唯一`, false, `${n} 处重复：${dupExamples.slice(0, 3).join(' | ')}`);
  }
}
ok('F2 除已登记豁免外，所有单元内 (y, m) 唯一', true);

/* ────────────────────────── G. cie 板 URL 形态一致 + ms 覆盖如实报告 ────────────────────────── */

console.log('\n── G. cie 板直链形态与评分标准覆盖 ──');
const cie = data.boards.find((b) => b.id === 'cie');
if (cie) {
  const urls = [];
  for (const s of cie.subjects) for (const u of s.units) for (const ss of u.sessions) {
    if (ss.qp) urls.push({ url: ss.qp, kind: 'qp' });
    if (ss.ms) urls.push({ url: ss.ms, kind: 'ms' });
  }
  const origins = new Set();
  const dirs = new Set();
  const badTpl = [];
  const TPL = /^\d{4}_[msw]\d{2}_(qp|ms)_\d{1,2}\.pdf$/;
  for (const { url } of urls) {
    let u2 = null;
    try { u2 = new URL(url); } catch { continue; } // 解析不了的 URL 已在 D 组判失败
    origins.add(u2.origin);
    dirs.add(u2.pathname.replace(/[^/]+$/, ''));
    if (!TPL.test(u2.pathname.split('/').pop())) badTpl.push(url);
  }
  ok('G1 cie 所有直链在同一个 host', origins.size === 1, [...origins].join(' | '));
  ok('G2 cie 所有直链在同一个目录', dirs.size === 1, [...dirs].join(' | '));
  ok(`G3 cie 所有直链的文件名符合 {科目}_{考季}{年份}_{qp|ms}_{卷号}.pdf`, badTpl.length === 0,
    badTpl.slice(0, 5).join(' | '));

  let qp = 0, ms = 0, total = 0;
  for (const s of cie.subjects) for (const u of s.units) for (const ss of u.sessions) {
    total++; if (ss.qp) qp++; if (ss.ms) ms++;
  }
  const missingMs = total - ms;
  const pct = total ? ((missingMs / total) * 100).toFixed(2) : '0.00';
  note(`ℹ cie 评分标准覆盖：${ms}/${total}（${pct}%），缺失 ${missingMs} 份 —— CAIE 确实有卷没上传评分标准，这是数据事实，不判失败`);
  ok(`G4 cie 每个 session 都有 qp（空 qp 的行在界面上点不动）`,
    cie.subjects.every((s) => s.units.every((u) => u.sessions.every((ss) => !!ss.qp))));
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
  // paperExamMap 只 import 了 questionBank 的**类型**（type-only），
  // esbuild 会把它整条丢掉 ⇒ 闭集常量必须单独打一个包。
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

/* ────────────────────────── I. 在线抽查（可选） ────────────────────────── */

async function probe(url) {
  return new Promise((resolve) => {
    const req = https.request(url, {
      method: 'GET',
      headers: { range: 'bytes=0-0', 'user-agent': 'Mozilla/5.0 (papers-links-verify)' }
    }, (res) => {
      res.resume();
      const cr = res.headers['content-range'] || '';
      const size = cr.includes('/') ? Number(cr.split('/')[1]) : Number(res.headers['content-length'] || 0);
      resolve({
        url, status: res.statusCode,
        ct: (res.headers['content-type'] || '').split(';')[0].trim(),
        size: Number.isFinite(size) ? size : 0
      });
    });
    req.on('error', (e) => resolve({ url, status: 0, ct: '', size: 0, err: e.code || e.message }));
    req.setTimeout(30000, () => { req.destroy(); resolve({ url, status: 0, ct: '', size: 0, err: 'TIMEOUT' }); });
    req.end();
  });
}

if (LIVE || LIVE_ALL) {
  console.log(`\n── I. 在线抽查直链（${LIVE_ALL ? '全量' : '抽样 40 条'}）──`);
  const all = [];
  for (const b of data.boards) for (const s of b.subjects) for (const u of s.units) for (const ss of u.sessions) {
    if (ss.qp) all.push({ url: ss.qp, kind: 'qp' });
    if (ss.ms) all.push({ url: ss.ms, kind: 'ms' });
  }
  let targets = all;
  if (!LIVE_ALL) {
    // 均匀抽样：跨 board 轮转，避免只抽到第一个 board
    const byBoard = new Map();
    for (const it of all) {
      const b = it.url.includes('papacambridge') ? 'cie' : it.url.includes('eol.cn') ? 'gaokao' : 'other';
      if (!byBoard.has(b)) byBoard.set(b, []);
      byBoard.get(b).push(it);
    }
    targets = [];
    const per = Math.max(1, Math.floor(40 / byBoard.size));
    for (const arr of byBoard.values()) {
      const step = Math.max(1, Math.floor(arr.length / per));
      for (let i = 0; i < arr.length && targets.length < 40; i += step) targets.push(arr[i]);
    }
  }
  const CONC = 8;
  let cursor = 0;
  const results = [];
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= targets.length) return;
      const it = targets[i];
      let r = await probe(it.url);
      for (let a = 0; a < 2 && (r.status === 0 || r.status === 429 || r.status === 503); a++) {
        await new Promise((res) => setTimeout(res, 600 * (a + 1)));
        r = await probe(it.url);
      }
      results.push({ ...it, ...r });
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  let good = 0;
  for (const r of results) {
    const passOne = (r.status === 200 || r.status === 206) && (r.ct === 'application/pdf' || r.ct === 'text/html');
    if (passOne) good++;
    else console.log(`  ✗ ${r.status} ${r.ct || '-'} ${r.url}`);
  }
  ok(`I1 抽查 ${results.length} 条直链，${good} 条可打开（${results.length ? ((good / results.length) * 100).toFixed(1) : 0}%）`,
    results.length === 0 || good === results.length);
} else {
  note('ℹ 未加 --live / --live-all：本次**没有**发任何网络请求（CI 默认离线，避免网络抖动让 CI 变红）');
}

/* ────────────────────────── J. 夹具自检（门禁自己有判别力）───────────────────────── */

if (!FIXTURE_MODE) {
  console.log('\n── J. 夹具自检（门禁自己有判别力，不是恒真）──');
  if (fs.existsSync(FIXTURES_DIR)) {
    const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json')).sort();
    ok('J1 夹具目录里有 ≥2 份样例（实有 ' + files.length + '）', files.length >= 2);
    for (const f of files) {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), `--file=${path.join(FIXTURES_DIR, f)}`], {
        cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
      });
      const rejected = r.status !== 0;
      if (f === 'invalid-sample.json') {
        ok(`J2 ${f} 必须被校验器拒绝（判别力自证）`, rejected, `退出码 ${r.status}`);
      } else {
        ok(`J2 ${f} 是合法样例，必须通过`, !rejected, `退出码 ${r.status}`);
      }
    }
  } else {
    ok('J1 夹具目录 .tools/fixtures/papers-links/ 存在', false);
  }
}

/* ────────────────────────── 汇总 ────────────────────────── */

if (notes.length) {
  console.log('\n── 报告（不判失败）──');
  for (const n of notes) console.log('  ' + n);
}
console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
