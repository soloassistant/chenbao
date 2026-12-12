#!/usr/bin/env node
/**
 * extract-official-mc.mjs —— 把**考试局官方原件**抽成站内可作答真题（s24 客观题）。
 *
 * ## 它与既有 `extract-caie-mc.mjs` 的区别
 *
 * 既有抽取器的双源口径是「papacambridge × dynamicpapers 两份 **qp** 的题面逐题比对」，
 * 主源用的是 papacambridge 的副本。本轮自托管副本改用**考试局官方原件**
 * （papacambridge 明文禁止再托管）⇒ 主源换了，但**双源核验的口径不变**：
 * 题面逐题比对 + 答案表逐题比对，都用**共享实现**判定。
 *
 * ## 双源构成（先把「同源转载」和「独立源」分清）
 *
 *   · **主源（题面 + 答案）**：`www.cambridgeinternational.org` 的**官方原件**
 *     （自托管副本在 `dist/papers/<key>/<role>.pdf`，sha256 与 `paperBuiltin.json` 登记一致）。
 *   · **第二源（题面 + 答案）**：`dynamicpapers.com` 转载版。
 *
 *   实测结论（2026-12-10）：
 *     · papacambridge 的 s24 文件与官方原件**字节完全相同** ⇒ 同源转载，**不构成**第二源；
 *     · dynamicpapers 的 s24 是**自己重排版**的版本（字节不同）⇒ 真正独立；
 *     · 重排后曾出现「题面对不上」（9701 只对上 0/34）—— 根因是**行重建缺陷**
 *       （pypdf 文本矩阵排序退化成内容流顺序），不是内容分歧；换字级坐标后 100% 对上。
 *
 * ## 准入线（不满足 ⇒ 不写盘）
 *
 *   ① 第二源的 qp 与官方原件**字节不同**（否则是同源转载，不算双源）；
 *   ② 题面逐题比对 `dual-verified`（共享实现 `src/data/paperDualSource.ts`）；
 *   ③ 两份 ms 的答案表**逐题一致**；
 *   ④ 入库题数 == 期望题数（防源站改版/抽取退化时静默写盘）。
 *
 *   ⚠️ 0610（IGCSE 生物）两份 s24 **不满足 ①**：官方原件、papacambridge、dynamicpapers
 *     三处字节完全相同 ⇒ 没有独立第二源 ⇒ **不入库**（站内仍可读 PDF）。这不是缺陷，
 *     是纪律：宁可少给一份卷，也不把「同一份文件的两处托管」写成「已核验」。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   单实例锁（锁文件记 pid）· 断点续跑（已抽过的卷跳过）· 落盘带 runId。
 *
 * ## 用法
 *
 *   node .tools/extract-official-mc.mjs                 # 跑内置清单
 *   node .tools/extract-official-mc.mjs --dry-run       # 只出事实，不写盘
 *   node .tools/extract-official-mc.mjs --key=9702_s24_qp_11 --dry-run   # 单卷抽查
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE = path.join(ROOT, 'src', 'data', 'paperStructures.json');
const BUILTIN = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');
const CACHE = path.join(ROOT, '.tools', 'paper-cache', 'official-pairs');
const EVIDENCE = path.join(CACHE, 'evidence');
const LOCK = path.join(CACHE, '.extract.lock');

/* ── 参数 ─────────────────────────────────────────────────────────── */
const argv = process.argv.slice(2);
function arg(name, fallback = null) {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(`--${name}=`.length);
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const ONLY_KEY = arg('key');
const DRY_RUN = !!arg('dry-run');
const RUN_ID = arg('run-id') || new Date().toISOString().replace(/[:.]/g, '-');

/**
 * 内置清单：s24 客观题（MC）卷。
 *
 * `expectQuestions` 是**断言值**（源站改版或抽取退化时立刻红），不是正文数字；
 * 正文里的题数一律由抽取结果派生（标题里的「入库 N/M 题」）。
 *
 * `admit: false` 的卷**预期不入库**：跑它是为了留下**实测证据**（给缺口登记用），
 * 例如 0610 的三个 host 提供的是同一份文件 ⇒ 没有独立第二源。
 */
const SPECS = [
  { key: '0620_s24_qp_11', title: 'CAIE 化学 0620/11 · 2024-06 · 客观题', expectQuestions: 37 },
  { key: '0620_s24_qp_21', title: 'CAIE 化学 0620/21 · 2024-06 · 客观题', expectQuestions: 39 },
  { key: '0625_s24_qp_11', title: 'CAIE 物理 0625/11 · 2024-06 · 客观题', expectQuestions: 37 },
  { key: '0625_s24_qp_21', title: 'CAIE 物理 0625/21 · 2024-06 · 客观题', expectQuestions: 33 },
  { key: '9700_s24_qp_11', title: 'CAIE 生物 9700/11 · 2024-06 · 客观题', expectQuestions: 38 },
  { key: '9701_s24_qp_11', title: 'CAIE 化学 9701/11 · 2024-06 · 客观题', expectQuestions: 33 },
  { key: '9702_s24_qp_11', title: 'CAIE 物理 9702/11 · 2024-06 · 客观题', expectQuestions: 31 },
  { key: '0610_s24_qp_11', title: 'CAIE 生物 0610/11 · 2024-06 · 客观题', expectQuestions: 36, admit: false },
  { key: '0610_s24_qp_21', title: 'CAIE 生物 0610/21 · 2024-06 · 客观题', expectQuestions: 35, admit: false }
];

/* ── 单实例锁 ── */
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
fs.mkdirSync(EVIDENCE, { recursive: true });
if (fs.existsSync(LOCK)) {
  const pid = Number(String(fs.readFileSync(LOCK, 'utf8')).trim());
  if (pid && pidAlive(pid)) {
    console.error(`✗ 已有抽取进程在跑（pid=${pid}）⇒ 拒绝启动。`);
    process.exit(4);
  }
}
fs.writeFileSync(LOCK, String(process.pid), 'utf8');
process.on('exit', () => { try { fs.unlinkSync(LOCK); } catch { /* ignore */ } });

/* ── python（PDF 文本层） ── */
function findPython() {
  for (const [cmd, args] of [['python', []], ['python3', []], ['py', ['-3']]]) {
    const r = spawnSync(cmd, [...args, '-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
    if (!r.error && r.status === 0 && String(r.stdout).trim().startsWith('3')) return [cmd, args];
  }
  return null;
}
const PY = findPython();
if (!PY) { console.error('✗ 缺 python3 ⇒ 无法抽文本层。'); process.exit(2); }

/**
 * 取 PDF 的**视觉行**（按字级坐标重建）。
 *
 * 缓存文件名带引擎标记（`.plumber-lines.json`）——旧实现（pypdf 文本矩阵）留下的
 * `.lines.json` **不能**复用：那是内容流顺序的行，读了会得到错位的题面。
 */
function pdfLines(pdfPath) {
  const cachePath = `${pdfPath}.plumber-lines.json`;
  if (fs.existsSync(cachePath)) {
    try {
      const c = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''));
      if (Array.isArray(c.pages) && c.pages.length) return c.pages;
    } catch { /* 缓存坏了重算 */ }
  }
  const helper = path.join(ROOT, '.tools', 'lib', 'pdf_lines.py');
  const r = spawnSync(PY[0], [...PY[1], helper, pdfPath, cachePath], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, timeout: 600000
  });
  if (r.status !== 0) {
    console.error(`✗ 抽文本层失败：${pdfPath}\n${String(r.stderr || '').slice(0, 400)}`);
    return null;
  }
  return JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, '')).pages;
}

/* ── 共享实现（与门禁同源） ── */
const { parseMcLayout, needsFigureNote } =
  await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-mc-extract.mjs')).href);
const { coverFacts } = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'caie-cover.mjs')).href);
const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-official-mc-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/data/paperDualSource.ts')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', logLevel: 'silent'
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const { createRequire } = await import('node:module');
const impl = createRequire(path.join(ROOT, 'package.json'))(implPath);
const HEAD_LEN = impl.DEFAULT_HEAD_LENGTH ?? 160;

/* ── 官方原件登记 + 站内索引 ── */
const builtin = JSON.parse(fs.readFileSync(BUILTIN, 'utf8').replace(/^\uFEFF/, ''));
const builtinByKey = new Map((builtin.items || []).map((it) => [it.key, it]));
const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'papers.json'), 'utf8').replace(/^\uFEFF/, ''));
const cie = (index.boards || []).find((b) => b.id === 'cie');
const indexByKey = new Map();
for (const s of cie?.subjects || []) {
  for (const u of s.units || []) {
    for (const sess of u.sessions || []) {
      for (const role of ['qp', 'ms']) {
        const url = sess[role];
        if (!url) continue;
        const m = /\/(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i.exec(url);
        if (!m) continue;
        const key = `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}`;
        if (!indexByKey.has(key)) indexByKey.set(key, {});
        indexByKey.get(key)[role] = url;
      }
    }
  }
}

/* ── 下载（第二源） ── */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
async function fetchPdf(url, dest) {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      if (fs.existsSync(dest)) {
        const buf = fs.readFileSync(dest);
        if (buf.subarray(0, 5).toString('latin1') === '%PDF-') {
          return {
            ok: true, cached: true, status: 200, contentType: 'application/pdf',
            bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), buf
          };
        }
      }
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/pdf,*/*' }, redirect: 'follow' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('not-pdf');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
      return {
        ok: true, cached: false, status: r.status,
        contentType: String(r.headers.get('content-type') || 'application/pdf').split(';')[0].trim(),
        bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), buf
      };
    } catch (e) {
      if (attempt === 3) return { ok: false, error: String(e.message || e) };
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  return { ok: false, error: 'unreachable' };
}

/* ── 解析辅助 ── */
function parseMsAnswers(pages) {
  const answers = {};
  for (const p of pages) {
    for (const line of p.lines || []) {
      const m = /^\s*(\d{1,2})\s+([A-D])\s+(\d+)\s*$/.exec(line);
      if (m) answers[m[1]] = { letter: m[2], mark: Number(m[3]) };
    }
  }
  return answers;
}

/**
 * 从卷首声明派生「官方题数 / 总分 / 时长」——正文数字不手写。
 * 实现见 `.tools/lib/caie-cover.mjs`（与 s26 流水线共用一份，避免两边分叉）。
 */

const headsOf = (questions) =>
  questions.filter((q) => q.ok).map((q) => ({
    no: String(q.no),
    head: q.stem.replace(/\s+/g, ' ').trim().slice(0, HEAD_LEN)
  }));

/* ── 一份卷 ── */
async function extractOne(spec) {
  const key = spec.key;
  const [code, season, role, comp] = key.split('_');
  const qpKey = `${code}_${season}_qp_${comp}`;
  const msKey = `${code}_${season}_ms_${comp}`;
  const qpReg = builtinByKey.get(qpKey);
  const msReg = builtinByKey.get(msKey);
  if (!qpReg || !msReg) return { key, ok: false, error: `官方原件登记缺 ${!qpReg ? qpKey : msKey}` };

  const qpPath = path.join(ROOT, 'dist', qpReg.path.replace(/\//g, path.sep));
  const msPath = path.join(ROOT, 'dist', msReg.path.replace(/\//g, path.sep));
  for (const p of [qpPath, msPath]) {
    if (!fs.existsSync(p)) return { key, ok: false, error: `盘上缺自托管副本 ${p}（先跑 fetch-paper-builtin）` };
  }
  for (const [reg, p] of [[qpReg, qpPath], [msReg, msPath]]) {
    const got = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    if (got !== reg.sha256) return { key, ok: false, error: `${reg.key} 盘上哈希与登记不符` };
  }

  const qpPages = pdfLines(qpPath);
  const msPages = pdfLines(msPath);
  if (!qpPages || !msPages) return { key, ok: false, error: '文本层抽取失败' };

  const parsed = parseMcLayout(qpPages);
  const included = parsed.filter((q) => q.ok);
  const excluded = parsed.filter((q) => !q.ok);
  const cover = coverFacts(qpPages);
  const officialAnswers = parseMsAnswers(msPages);

  /* 第二源：dynamicpapers 转载版（qp 题面 + ms 答案表） */
  const dynQpUrl = `https://dynamicpapers.com/wp-content/uploads/2015/09/${code}_${season}_qp_${comp}.pdf?dl=1`;
  const dynMsUrl = `https://dynamicpapers.com/wp-content/uploads/2015/09/${code}_${season}_ms_${comp}.pdf?dl=1`;
  const dynQp = await fetchPdf(dynQpUrl, path.join(CACHE, code + '_' + season, `qp_${comp}.pdf`));
  if (!dynQp.ok) return { key, ok: false, error: `第二源 qp 下载失败：${dynQp.error}` };
  const dynMs = await fetchPdf(dynMsUrl, path.join(CACHE, code + '_' + season, `ms_${comp}.pdf`));
  if (!dynMs.ok) return { key, ok: false, error: `第二源 ms 下载失败：${dynMs.error}` };

  const dynQpPages = pdfLines(path.join(CACHE, code + '_' + season, `qp_${comp}.pdf`));
  const dynMsPages = pdfLines(path.join(CACHE, code + '_' + season, `ms_${comp}.pdf`));
  if (!dynQpPages || !dynMsPages) return { key, ok: false, error: '第二源文本层抽取失败' };
  const dynParsed = parseMcLayout(dynQpPages);
  const dynAnswers = parseMsAnswers(dynMsPages);

  /* ① 独立性：第二源 qp 必须与官方原件字节不同 */
  const independent = dynQp.sha256 !== qpReg.sha256;
  /* ② 题面逐题比对（共享实现） */
  const verdict = impl.verifyDualSource({
    key,
    primary: { sourceId: 'www.cambridgeinternational.org', host: 'www.cambridgeinternational.org', url: qpReg.url, questions: headsOf(parsed) },
    secondaries: [{ sourceId: 'dynamicpapers.com', host: 'dynamicpapers.com', url: dynQpUrl, questions: headsOf(dynParsed) }]
  });
  /* ③ 答案表逐题比对 */
  const answerDiff = [];
  for (const [no, a] of Object.entries(officialAnswers)) {
    const b = dynAnswers[no];
    if (!b) answerDiff.push(`${no}：第二源缺该题`);
    else if (b.letter !== a.letter) answerDiff.push(`${no}：${a.letter} vs ${b.letter}`);
  }
  for (const no of Object.keys(dynAnswers)) {
    if (!officialAnswers[no]) answerDiff.push(`${no}：官方答案表缺该题`);
  }

  const evidence = {
    runId: RUN_ID,
    key,
    checkedAt: new Date().toISOString().slice(0, 10),
    official: {
      host: 'www.cambridgeinternational.org', url: qpReg.url, bytes: qpReg.bytes, sha256: qpReg.sha256,
      msUrl: msReg.url, msBytes: msReg.bytes, msSha256: msReg.sha256
    },
    second: {
      host: 'dynamicpapers.com', url: dynQpUrl, status: dynQp.status, contentType: dynQp.contentType,
      bytes: dynQp.bytes, sha256: dynQp.sha256,
      msUrl: dynMsUrl, msStatus: dynMs.status, msContentType: dynMs.contentType, msBytes: dynMs.bytes, msSha256: dynMs.sha256
    },
    independent,
    stemStatus: verdict.status,
    stemMatched: verdict.matched,
    stemTotal: verdict.total,
    answerDiff,
    questions: included.length,
    officialQuestions: Object.keys(officialAnswers).length,
    declaredQuestions: cover.declaredQuestions
  };
  fs.writeFileSync(path.join(EVIDENCE, `${key}.json`), JSON.stringify(evidence, null, 1), 'utf8');

  /* ④ 准入线 */
  const blockers = [];
  if (!independent) blockers.push('第二源与官方原件字节相同（同源转载，不构成双源）');
  if (verdict.status !== 'dual-verified') blockers.push(`题面比对 ${verdict.status}（${verdict.matched}/${verdict.total}）`);
  if (answerDiff.length) blockers.push(`答案表不一致 ${answerDiff.length} 条`);
  if (spec.expectQuestions && included.length !== spec.expectQuestions) {
    blockers.push(`入库题数 ${included.length} ≠ 期望 ${spec.expectQuestions}`);
  }
  /* `admit: false` 的卷：预期不入库（缺口）。
   * 但**只允许**「缺独立第二源」这一个原因 —— 题面对不上 / 答案不一致 / 题数变了
   * 仍然是真错误 ⇒ 必须红。 */
  if (blockers.length && spec.admit === false) {
    const onlyIndependence = blockers.length === 1 && !independent;
    if (!onlyIndependence) return { key, ok: false, error: blockers.join('；'), evidence };
    return { key, ok: false, gap: true, error: blockers.join('；'), evidence };
  }
  if (blockers.length) return { key, ok: false, error: blockers.join('；'), evidence };

  /* 组卷 */
  const questions = [];
  const markScheme = [];
  for (const q of included) {
    const ans = officialAnswers[String(q.no)];
    const options = q.options;
    const answer = ans ? [options[ans.letter.charCodeAt(0) - 65]] : [];
    if (!ans || !answer[0]) return { key, ok: false, error: `题号 ${q.no} 没有答案（官方 ms 答案表缺这条）` };
    const stem = needsFigureNote(q.stem)
      ? `${q.stem} [Figure: see page ${q.page} of the original paper.]`
      : q.stem;
    questions.push({
      no: String(q.no), mark: ans.mark || 1, kind: 'mc', stem, options, answer, command: '', pageIndex: q.page - 1
    });
    markScheme.push({
      no: String(q.no), totalMark: ans.mark || 1,
      points: [{ code: `ANS${ans.letter}`, mark: ans.mark || 1, text: `Answer: ${ans.letter}` }]
    });
  }

  const totalMarks = questions.reduce((s, q) => s + q.mark, 0);
  /* 官方总题数：**优先取卷首声明**（`The total mark for this paper is 40`），
   * 退回到 ms 答案表的分数和。两边不一致时如实记录（实测：0625/21 的 ms 答案表
   * 只解析出 39 条，而卷首声明 40 题 ⇒ 标题里的 M 用卷首的 40）。 */
  const msTotal = Object.values(officialAnswers).reduce((s, a) => s + (a.mark || 0), 0);
  const officialTotal = cover.declaredTotalMark ?? msTotal;
  if (cover.declaredTotalMark && cover.declaredTotalMark !== msTotal) {
    console.warn(`  ! ${key}：卷首声明总分 ${cover.declaredTotalMark} 与 ms 答案表分数和 ${msTotal} 不一致 ⇒ 以卷首为准`);
  }
  /* 声明题数：标题分母与 note 的「另有 N 道题」必须由**同一个值**派生（2026-12-13）。
   * 此前 note 另算一份 `excluded.length`（解析失败条数，可能含重复/错号），与标题不同源：
   * 3 份卷 note 写 9/4/2，按「声明 − 入库」实际是 8/3/1。 */
  const declaredQuestions = cover.declaredQuestions ?? officialTotal;
  const indexQpUrl = indexByKey.get(qpKey)?.qp || '';
  const indexMsUrl = indexByKey.get(msKey)?.ms || '';
  if (!indexQpUrl) return { key, ok: false, error: '索引里没有这条卷（站内作答入口点不到）' };

  const paper = {
    key: crypto.createHash('sha1').update(indexQpUrl).digest('hex'),
    qpUrl: indexQpUrl,
    msUrl: indexMsUrl,
    title: `${spec.title}（文本层入库 ${included.length}/${declaredQuestions} 题）`,
    totalMarks,
    durationMin: cover.durationMin || 75,
    questions,
    markScheme,
    verification: {
      status: 'dual-verified',
      checkedAt: evidence.checkedAt,
      headLength: HEAD_LEN,
      note:
        `题面抽自**考试局官方原件**（www.cambridgeinternational.org，自托管副本 sha256 与 paperBuiltin 登记一致）；` +
        `与 dynamicpapers 转载版（字节不同 ⇒ 独立源）逐题比对题面 ${verdict.matched}/${verdict.total} 题一致；` +
        `两份 ms 的答案表逐题一致（${Object.keys(officialAnswers).length} 题，差异 ${answerDiff.length} 条）。` +
        (declaredQuestions > included.length
          ? `另有 ${declaredQuestions - included.length} 道题因含图/选项无法从文本层还原，未入库。`
          : ''),
      sources: [
        {
          sourceId: 'www.cambridgeinternational.org',
          host: 'www.cambridgeinternational.org',
          url: qpReg.url,
          role: 'primary',
          headKind: 'text-layer',
          sha256: qpReg.sha256,
          questions: headsOf(parsed)
        },
        {
          sourceId: 'dynamicpapers.com',
          host: 'dynamicpapers.com',
          url: dynQpUrl,
          role: 'secondary',
          headKind: 'text-layer',
          sha256: dynQp.sha256,
          questions: headsOf(dynParsed)
        }
      ]
    }
  };

  return {
    key, ok: true, paper, evidence,
    stats: {
      questions: questions.length,
      officialTotal,
      excluded: excluded.length,
      excludedReasons: excluded.reduce((acc, q) => {
        const r = q.reason || 'unknown';
        acc[r] = (acc[r] || 0) + 1;
        return acc;
      }, {}),
      officialAnswers: Object.keys(officialAnswers).length,
      dynAnswers: Object.keys(dynAnswers).length,
      answerDiff: answerDiff.length,
      stemStatus: verdict.status,
      stemMatched: verdict.matched,
      stemTotal: verdict.total,
      independent,
      durationMin: cover.durationMin,
      declaredQuestions: cover.declaredQuestions,
      declaredTotalMark: cover.declaredTotalMark,
      msTableTotal: msTotal
    }
  };
}

/* ── 跑 ── */
const specs = ONLY_KEY ? SPECS.filter((s) => s.key === ONLY_KEY) : SPECS;
if (!specs.length) { console.error(`✗ 清单里没有 ${ONLY_KEY}`); process.exit(2); }

const results = [];
for (const spec of specs) {
  const r = await extractOne(spec);
  results.push(r);
  if (!r.ok) {
    if (r.gap) {
      console.log(`○ ${spec.key}：预期不入库（缺口）—— ${r.error}`);
      continue;
    }
    console.error(`✗ ${spec.key}：${r.error}`);
    continue;
  }
  const s = r.stats;
  console.log(
    `✓ ${spec.key}：入库 ${s.questions}/${s.officialTotal} 题（排除 ${s.excluded} ${JSON.stringify(s.excludedReasons)}）｜` +
    `题面比对 ${s.stemStatus} ${s.stemMatched}/${s.stemTotal}｜答案 ${s.officialAnswers}/${s.dynAnswers} 差异 ${s.answerDiff}｜独立源 ${s.independent}`
  );
}

const ready = results.filter((r) => r.ok);
if (!ready.length) {
  console.error('\n没有任何一份卷通过准入线 ⇒ 不写盘。');
  process.exit(3);
}

if (DRY_RUN) {
  console.log('\n--dry-run：不写盘。');
  console.log(JSON.stringify(ready.map((r) => ({ key: r.key, stats: r.stats })), null, 1));
  process.exit(0);
}

/* ── merge 进 store（按 qpUrl 覆盖/追加） ── */
const storeRaw = fs.readFileSync(STORE, 'utf8');
const store = JSON.parse(storeRaw.replace(/^\uFEFF/, ''));
if (!Array.isArray(store.papers)) {
  console.error('✗ store.papers 不是数组 ⇒ 不写盘。');
  process.exit(3);
}
/* 序列化风格必须与原文件一致（缩进 2 + 原换行），否则整份文件被重排成巨大 diff */
const EOL = storeRaw.includes('\r\n') ? '\r\n' : '\n';
const serialize = (obj) => JSON.stringify(obj, null, 2).replace(/\n/g, EOL) + EOL;
if (serialize(store) !== storeRaw.replace(/^\uFEFF/, '')) {
  console.error('✗ store 的序列化风格与原文件不一致（往返自检失败）⇒ 不写盘。');
  process.exit(3);
}

const before = store.papers.length;
for (const r of ready) {
  const idx = store.papers.findIndex((p) => p.qpUrl === r.paper.qpUrl);
  if (idx >= 0) store.papers[idx] = r.paper;
  else store.papers.push(r.paper);
}
fs.writeFileSync(STORE, serialize(store), 'utf8');
console.log(`\n✓ 已写入 ${STORE}：${before} → ${store.papers.length} 份（runId=${RUN_ID}）`);
fs.rmSync(tmp, { recursive: true, force: true });
