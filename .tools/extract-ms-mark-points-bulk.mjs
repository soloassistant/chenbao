#!/usr/bin/env node
/**
 * extract-ms-mark-points-bulk.mjs —— 把**已自托管的 ms 原件**批量抽成「给分点」，让每一份卷都能自评。
 *
 * ## 为什么要有这个脚本（2026-12-16）
 *
 * 「全部内置」之后，站内有几千份 CAIE 卷（qp + ms）。但**能读 ≠ 能答**：
 *   · `paperSubjectivePapers.json` 只有 22 份 CAIE 自评卷；
 *   · `paperMarkSchemes.json` 只有 4 份多体系卷。
 * ⇒ 剩下的卷「站内能打开 PDF，但点开没有可作答的自评」。
 *
 * 本脚本把「官方 ms 的给分点」批量抽出来：
 *   · 逐份用 `.tools/lib/pdf_layout.py` 取文本层（词 + 坐标）；
 *   · 用 `.tools/lib/ms-mark-points.mjs` 的 `extractMarkPoints()` 切
 *     Question/Answer/Marks/Guidance 四列，抽出**每个小问的官方总分与给分点**；
 *   · 与 ms 封面声明的 `Maximum Mark: N` **对账**：对不上 ⇒ 该份**不进可答题集合**
 *     （口径与上一轮多体系一致：官方总分对不上就不许进自评链路）。
 *
 * ## 版式覆盖（实测）
 *
 *   · `Question|Answer|Marks|Guidance` 四列表（数学 9709/11、/12、/13、/21、/22 …）
 *     ⇒ `extractMarkPoints` 直接能抽（实测抽样 5 份里 3 份成功）。
 *   · 另一种版式（实测 9709/31、/33 2018：表头不是这四个词）
 *     ⇒ 抽不出 ⇒ 如实记进缺口台账，**不猜、不用常识补全**。
 *
 * ## 三件套（长跑写文件的硬要求）
 *
 *   ① 单实例锁（锁文件记 pid）
 *   ② 断点续跑（输出里已有的 key 直接跳过）
 *   ③ 落盘带 runId + 每 N 条增量落盘
 *
 * ## 用法
 *
 *   node .tools/extract-ms-mark-points-bulk.mjs --out dist
 *   node .tools/extract-ms-mark-points-bulk.mjs --out dist --limit 50
 *   node .tools/extract-ms-mark-points-bulk.mjs --out dist --concurrency 8
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

/* 产物目录（--dist；也接受仓库里其它脚本惯用的 --out）
 *
 * ⚠ 允许**多个根**（`--dist` 可重复，或 `--dist-also <dir>`）：
 *   本机把「批量自托管副本」（暂存目录）与「考试局官方原件」（已发布目录）分开放，
 *   只查一个根 ⇒ **在盘上的**文件被误报成 `not-on-disk` ⇒ 缺口台账出现假缺口
 *   （实测 13 条，sha256 与登记完全一致、文件就在盘上）。
 *   CI 上只有一个根（dist）⇒ 行为不变。
 */
const DIST_ROOTS = (() => {
  const roots = [];
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] === '--dist' || argv[i] === '--dist-also') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      roots.push(argv[i + 1]);
    }
  }
  if (!roots.length) roots.push(String(arg('dist', arg('out', 'dist'))));
  const abs = [];
  for (const r of roots) {
    const p = path.resolve(ROOT, r);
    if (!abs.includes(p)) abs.push(p);
  }
  return abs;
})();
const DIST = DIST_ROOTS[0];
const OUT = path.resolve(ROOT, String(arg('out-file', 'src/data/paperBulkMarkPoints.json')));
const GAPS = path.resolve(ROOT, String(arg('gaps-file', 'src/data/paperBulkMarkPointsGaps.json')));
const LIMIT = Number(arg('limit', 0)) || 0;
const CONCURRENCY = Math.max(1, Math.min(16, Number(arg('concurrency', 6)) || 6));
const FLUSH_EVERY = Number(arg('flush-every', 25)) || 25;
/** `--require-all`：存在缺口就退 1（给「必须全部可答题」的验收场景）。 */
const REQUIRE_ALL = !!arg('require-all');
const PYTHON = process.env.PYTHON || 'python';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
/**
 * 读一个**可能正被另一个进程写**的 JSON（批量抓取器每 50 条重写一次登记）。
 * ⇒ 解析失败时重试几次；实在读不出来就当「本轮没有这一份」，不许崩。
 */
function readJsonStable(p, attempts = 5) {
  for (let i = 0; i < attempts; i += 1) {
    try {
      return readJson(p);
    } catch {
      const until = Date.now() + 400;
      while (Date.now() < until) {
        /* 忙等 400ms：写方通常就在这几毫秒内写完 */
      }
    }
  }
  return null;
}
const { extractMarkPoints, summarizeParts } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-mark-points.mjs')).href
);
/* 2026-12-18：给分点**明细**落盘（站内逐点自评要用）；判据只有一份（ms-points-detail.mjs）。 */
const { toPointsDetail } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-points-detail.mjs')).href
);
const { parseMsAnswerTable } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-answers.mjs')).href
);
const { extractLineMarkPoints, checkPaperTotal, checkQuestionTotals } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-line-marks.mjs')).href
);
const { selectExtraction, candidateReason } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-extract-select.mjs')).href
);
const { resolveMsFile } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-file-roots.mjs')).href
);
const {
  detectOldLayout,
  extractOldStyleMarkPoints,
  checkOldPaperTotal,
  declaredTotalOf: declaredTotalOfOldStyle
} = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-old-style.mjs')).href);
const { detectMcqKeyLayout, extractMcqKeyAnswers, checkMcqKeyTotal } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-mcq-key.mjs')).href
);
/* 2026-12-18：行内方括号分值版式（2015 年前后的 CAIE 旧卷 `… ; [1]`）。 */
const { parseBracketInline } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-bracket-inline.mjs')).href
);

/* ── 锁 ─────────────────────────────────────────────────────────────── */

/* 锁放在**产物文件旁边**（不是文件里面 —— 那会把产物路径变成目录） */
const LOCK = path.join(path.dirname(OUT), '.extract-ms-bulk.lock');
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}
if (fs.existsSync(LOCK)) {
  const raw = fs.readFileSync(LOCK, 'utf8');
  const pid = Number((raw.match(/pid=(\d+)/) || [])[1]);
  if (pid && pid !== process.pid && pidAlive(pid)) {
    console.error(`✗ 已有另一个抽取进程在跑（pid=${pid}）⇒ 不重复跑。`);
    process.exit(4);
  }
  console.log(`· 发现旧锁（pid=${pid}，进程已不在）⇒ 继续。`);
}
fs.mkdirSync(path.dirname(LOCK), { recursive: true });
fs.writeFileSync(LOCK, `pid=${process.pid}\nstartedAt=${new Date().toISOString()}\n`, 'utf8');
const releaseLock = () => {
  try {
    fs.unlinkSync(LOCK);
  } catch {
    /* 已经没了就算了 */
  }
};
process.on('exit', releaseLock);

/* ── 计划：所有已自托管的 ms 原件 ───────────────────────────────────── */

const BULK_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinBulk.json');
const BUILTIN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');

/** 三份登记里的 ms 原件（官方原件 + 批量自托管 + 多体系原件）。 */
function collectMs() {
  const list = [];
  const push = (it, registry) => {
    if (!it || it.role !== 'ms') return;
    const p = String(it.path || '');
    /* ⚠ **path 可以为空**：多体系里有「图片型 ms」（kind=image，没有单一 PDF），
     *   以前这类条目被直接跳过 ⇒ 既不在抽取产物、也不在缺口台账
     *   ⇒ 「已登记但没抽」被**静默吞掉**（实测多体系 11 份）。
     *   ⇒ 现在照样登记，让抽取器如实记一条 `not-on-disk`。 */
    list.push({
      key: it.key,
      role: 'ms',
      url: it.url || it.sourceUrl || '',
      path: p,
      sha256: it.sha256 || '',
      bytes: Number(it.bytes || 0),
      sourceHost: it.sourceHost || '',
      kind: it.kind || '',
      registry
    });
  };
  if (fs.existsSync(BUILTIN_FILE)) {
    const d = readJsonStable(BUILTIN_FILE);
    for (const it of (d && d.items) || []) push(it, 'paperBuiltin（考试局官方原件）');
  }
  if (fs.existsSync(BULK_FILE)) {
    const d = readJsonStable(BULK_FILE);
    for (const it of (d && d.items) || []) push(it, 'paperBuiltinBulk（索引外链批量自托管）');
  }
  const MULTI_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json');
  if (fs.existsSync(MULTI_FILE)) {
    const d = readJsonStable(MULTI_FILE);
    for (const it of (d && d.items) || []) {
      if (it.role !== 'ms') continue;
      /* ⚠ 图片型 ms（kind=image）**也要登记**：以前被 `continue` 跳过
       *   ⇒ 既不在抽取产物、也不在缺口台账 ⇒ 「已登记但没抽」被静默吞掉
       *   （实测多体系 11 份）。现在由抽取器如实记一条 `not-on-disk`。 */
      push({ ...it, url: it.sourceUrl, path: it.path }, 'paperBuiltinMulti（多体系原件）');
    }
  }
  return list;
}

const all = collectMs();
const seenKeys = new Set();
const unique = [];
for (const it of all) {
  if (seenKeys.has(it.key)) continue;
  seenKeys.add(it.key);
  unique.push(it);
}

let out = { version: 1, generatedAt: null, note: '', runId: null, papers: [] };
if (fs.existsSync(OUT)) out = readJson(OUT);
/**
 * `--retry-failed`：把**之前抽不出来的**再抽一遍。
 * 解析器改进后必须能重跑失败项（否则失败就是终局 ⇒ 版式永远补不上）。
 */
const RETRY_FAILED = !!arg('retry-failed');
/**
 * `--recompute <k1,k2,...>`：**定点重算**指定的 key（产物里已有记录的也重抽）。
 *
 * ⚠ 为什么需要它：解析器改了某条**判据**（而不是某份卷的读法）时，
 *   受影响的卷**事先不知道是哪几份** ⇒ 要么全量重跑（~1 小时），
 *   要么先跑一遍再按「走了这条判据的卷」定向重算（几分钟）。
 *   本项目实测：改「`Total:` 小问级求和口径」时，受影响的就是**所有走 line-marks 的卷**。
 */
const RECOMPUTE = new Set(
  String(arg('recompute', '') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);
const done = new Map((out.papers || []).map((p) => [p.key, p]));
if (RETRY_FAILED) {
  for (const [k, v] of [...done.entries()]) if (!v.ok) done.delete(k);
}
if (RECOMPUTE.size) {
  let hit = 0;
  for (const k of RECOMPUTE) {
    if (done.delete(k)) hit += 1;
  }
  console.log(`· 定点重算：指定 ${RECOMPUTE.size} 个 key，其中 ${hit} 个在产物里已有记录 ⇒ 本轮重抽`);
}
/**
 * `--recompute-ok`：把产物里**已经抽成功**的记录全部重抽一遍。
 *
 * ⚠ 用途（2026-12-18 接线）：抽取器的**落盘形态**变了（多落一份给分点明细）
 *   ⇒ 已有记录里没有那份明细 ⇒ 站内接上了也只能整题给分，拿不到逐点给分点。
 *   只重抽 ok 的（失败的那些份不差明细，重抽纯属浪费机时）。
 */
const RECOMPUTE_OK = !!arg('recompute-ok');
if (RECOMPUTE_OK) {
  let hit = 0;
  for (const [k, v] of [...done.entries()]) {
    /* ⚠ 只重抽**缺明细**的那些（已有明细的不动）⇒ 天然断点续跑：
     *   中途停掉再跑，已抽完的那批不会白跑一遍。 */
    if (v && v.ok && !(Array.isArray(v.pointsDetail) && v.pointsDetail.length)) {
      done.delete(k);
      hit += 1;
    }
  }
  console.log(`· 重抽缺明细的已成功项：${hit} 份（落盘形态变了 ⇒ 已有记录缺给分点明细；已有明细的不重抽 ⇒ 断点续跑）`);
}

const todo = unique.filter((it) => !done.has(it.key));
const target = LIMIT > 0 ? todo.slice(0, LIMIT) : todo;
console.log(
  `· 已自托管的 ms 原件 ${unique.length} 份；已抽取 ${done.size} 份；本次待抽 ${target.length} 份（并发 ${CONCURRENCY}）`
);

const runId = new Date().toISOString().replace(/[:.]/g, '-');
out.runId = runId;

/* ── 抽取 ───────────────────────────────────────────────────────────── */

/**
 * ms 封面声明的总分 —— 取自共享纯函数（唯一事实源）。
 * ⚠ 老卷（2015–2017）写的是「maximum raw mark 75」（**无冒号**）⇒ 两种写法都要认。
 */
const declaredTotalOf = declaredTotalOfOldStyle;

function layoutOf(pdf) {
  const tmp = path.join(os.tmpdir(), `pdf-layout-${crypto.randomBytes(6).toString('hex')}.json`);
  try {
    execFileSync(PYTHON, [path.join(ROOT, '.tools/lib/pdf_layout.py'), pdf, tmp], {
      stdio: ['ignore', 'ignore', 'ignore']
    });
    return readJson(tmp);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/**
 * 取文本层（**异步**版）。
 *
 * ⚠ 为什么必须有异步版（2026-12-18 实测）：原实现用 `execFileSync` ⇒ **同步阻塞事件循环**
 *   ⇒ 外层的 `Promise.all(chunk.map(...))` 其实是**串行**的 ⇒ `--concurrency` 形同虚设。
 *   实测：14 并发参数下只有 1 个 python 进程在跑，2463 份要跑 ~2 小时。
 *   ⇒ 改成异步 execFile 后，python 进程才真正并行（本机 14 核 ⇒ 12 并发 ≈ 10 分钟）。
 *
 * 判定逻辑一个字没改：只改**执行方式**（解析器仍是同一批共享纯函数）。
 */
function layoutOfAsync(pdf) {
  const tmp = path.join(os.tmpdir(), `pdf-layout-${crypto.randomBytes(6).toString('hex')}.json`);
  return new Promise((resolve, reject) => {
    execFile(
      PYTHON,
      [path.join(ROOT, '.tools/lib/pdf_layout.py'), pdf, tmp],
      { stdio: ['ignore', 'ignore', 'ignore'] },
      (err) => {
        try {
          if (err) {
            reject(err);
            return;
          }
          resolve(readJson(tmp));
        } catch (e) {
          reject(e);
        } finally {
          fs.rmSync(tmp, { force: true });
        }
      }
    );
  });
}

async function extractOne(it) {
  const abs = resolveMsFile(DIST_ROOTS, it.path);
  const source = { url: it.url, path: it.path, sha256: it.sha256, bytes: it.bytes, host: it.sourceHost, registry: it.registry };
  if (!abs) {
    return {
      key: it.key,
      ok: false,
      reason: 'not-on-disk',
      detail:
        it.kind === 'image'
          ? `图片型 ms（${it.path || '无路径'}）：没有单一 PDF 可解析 ⇒ 不进可答题集合`
          : `本机没有 ${it.path}（所有根目录都没找到：${DIST_ROOTS.join(' / ')}）`,
      source
    };
  }
  let layout;
  try {
    layout = await layoutOfAsync(abs);
  } catch (e) {
    return { key: it.key, ok: false, reason: 'pdf-parse-failed', detail: String((e && e.message) || e).slice(0, 200), source };
  }
  const lines = layout.pages.flatMap((pg) => pg.lines || []);
  const declared = declaredTotalOf(lines.map((l) => l.text || ''));

  /* ── 候选收集（实测 2026-12-17）：各版式**并行**产出候选，由 `selectExtraction()` 择优 ──
   * ⚠ 以前是「命中第一个版式就 return」⇒ 一刀切必然同时造成假阴（读不到）与假阳（抢占地毯）。
   *   现在：**所有版式都当候选**，取**第一个通过对账的**；全不过 ⇒ 取最接近的并如实登记。
   *   对账判据本身**没有放松**（官方总分对账仍是唯一判据），变的只是「怎么读」。 */
  const candidates = [];

  /**
   * 组装最终结果：候选优先级 = 数组顺序，**第一个通过对账的胜出**。
   *
   * ⚠ **短路**：某个候选一旦通过对账就立刻返回 ⇒ 优先级更低的候选不必再算。
   *   这**不改变结果**（优先级更高的都已试过，剩下的只会更差），
   *   但实测省掉大量重复解析：绝大多数卷走第一个候选就对了，
   *   而不短路时每份要跑 4–5 遍（mark-points / answer-table / old-style / line-marks×2）。
   */
  const finalize = () => {
    const picked = selectExtraction(candidates);
    if (!picked) {
      return {
        key: it.key,
        ok: false,
        mode: 'none',
        reason: 'no-points-in-source',
        detail: mp.problems[0] || 'ms 里没抽到任何给分点或答案表',
        declaredTotal: declared,
        problems: mp.problems.slice(0, 5),
        extractedAt: new Date().toISOString(),
        runId,
        source
      };
    }
    return {
      key: it.key,
      ok: picked.ok === true,
      mode: picked.mode,
      ...(picked.variant ? { variant: picked.variant } : {}),
      reason: picked.reason,
      detail: picked.detail,
      declaredTotal: picked.declared ?? declared,
      sumPartTotals: picked.sum,
      parts: picked.parts,
      matchedParts: picked.matchedParts,
      ...(picked.alternativeParts !== undefined ? { alternativeParts: picked.alternativeParts } : {}),
      ...(picked.notation !== undefined ? { notation: picked.notation } : {}),
      ...(picked.layoutKind !== undefined ? { layoutKind: picked.layoutKind } : {}),
      ...(picked.answers !== undefined ? { answers: picked.answers } : {}),
      ...(picked.partTotals !== undefined ? { partTotals: picked.partTotals } : {}),
      ...(picked.detailParts !== undefined ? { pointsDetail: picked.detailParts } : {}),
      problems: picked.problems || [],
      triedModes: candidates.map((c) => `${c.mode}${c.variant ? `(${c.variant})` : ''}:${c.ok ? 'ok' : 'fail'}`),
      extractedAt: new Date().toISOString(),
      runId,
      source
    };
  };

  /* ── 版式 A：Question | Answer | Marks | Guidance（给分码） ── */
  const mp = extractMarkPoints(lines);
  if (mp.parts.length && mp.parts.every((p) => p.totalMark !== null)) {
    const summary = summarizeParts(mp.parts);
    const withTotal = summary.filter((p) => p.totalMark !== null);
    /* 对得上 = 给分点合计 == 官方总分，**或** 多套可选解法每支各自等于官方总分
     * （EITHER / OR / OR1 / OR2 分支；直加会是官方分值的若干倍） */
    const matched = summary.filter((p) => p.match || p.alternatives).length;
    const alternatives = summary.filter((p) => p.alternatives).length;
    const sumTotals = withTotal.reduce((a, p) => a + Number(p.totalMark || 0), 0);
    const totalMatch = declared !== null && sumTotals === declared;
    const ok = totalMatch && matched === mp.parts.length;
    candidates.push({
      mode: 'mark-points',
      ok,
      reason: ok ? '' : totalMatch ? 'part-total-mismatch' : 'paper-total-mismatch',
      detail: ok
        ? ''
        : `官方封面总分 ${declared ?? '未能核实'}；小问总分合计 ${sumTotals}；逐小问对得上 ${matched}/${mp.parts.length}`,
      declared,
      sum: sumTotals,
      parts: summary.length,
      matchedParts: matched,
      alternativeParts: alternatives,
      partTotals: summary.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.pointCount })),
      detailParts: toPointsDetail(mp.parts),
      problems: mp.problems.slice(0, 10)
    });
    /* 优先级最高的候选已通过对账 ⇒ 后面不用再算 */
    if (ok) return finalize();
  }

  /* ── 版式 B：Question | Answer | Marks（客观题答案表） ── */
  const at = parseMsAnswerTable(lines.map((l) => l.text || ''));
  if (at.answers.length) {
    const sumMarks = at.answers.reduce((a, x) => a + Number(x.marks || 0), 0);
    const totalMatch = declared !== null && sumMarks === declared;
    const ok = totalMatch;
    candidates.push({
      mode: 'answer-table',
      ok,
      reason: ok ? '' : 'paper-total-mismatch',
      detail: ok ? '' : `官方封面总分 ${declared ?? '未能核实'}；答案表分值合计 ${sumMarks}`,
      declared,
      sum: sumMarks,
      parts: at.answers.length,
      matchedParts: ok ? at.answers.length : 0,
      answers: at.answers,
      problems: at.rejected.slice(0, 10).map((r) => `${r.reason}：${String(r.line).slice(0, 60)}`)
    });
    if (ok) return finalize();
  }

  /* ── 版式 B2：客观题**答案键表**（`Question Number | Key`，每题 1 分） ──
   * ⚠ 2026-12-18 实测：0610/0620/0625/9700/9701/9702 的**客观题卷** ms 只有一张答案键表，
   *   **没有 Marks 列**（每题固定 1 分）⇒ 前三个版式都读不到任何给分点
   *   ⇒ 这族卷全部落在 `no-points-in-source`（实测 98 份已对账通过）。
   *   判据：题号连续覆盖 1..N 且 **N == 封面总分**（每题 1 分 ⇒ 官方对账）。
   *   判定走共享纯函数 `.tools/lib/ms-mcq-key.mjs`（AGENTS.md 规则 18）。 */
  const mcqLayout = detectMcqKeyLayout(lines);
  if (mcqLayout) {
    const mcqEx = extractMcqKeyAnswers(lines, mcqLayout);
    if (mcqEx.parts.length) {
      const mcqChk = checkMcqKeyTotal(mcqEx, declared);
      const mcqOk = mcqChk.ok;
      candidates.push({
        mode: 'mcq-key',
        ok: mcqOk,
        reason: mcqOk ? '' : 'paper-total-mismatch',
        detail: mcqOk
          ? ''
          : `答案键表题数 ${mcqEx.count} ≠ 封面总分 ${declared ?? '未能核实'}（每题 1 分）`,
        declared,
        sum: mcqEx.count,
        parts: mcqEx.parts.length,
        matchedParts: mcqEx.parts.length,
        partTotals: mcqEx.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(mcqEx.parts),
        problems: mcqChk.problems.slice(0, 10)
      });
      if (mcqOk) return finalize();
    }
  }

  /* ── 版式 D：老版式（2015–2017：可能**没有列头**、列头变体、方括号或给分码记法） ──
   * ⚠ 必须排在「每行分值」版式**之前**：老卷的 `Question｜Answer｜Mark｜Total` 表头
   *   会被 line-marks 认成表头（Question+Answer+Marks 都在）⇒ 它读到的 Marks 列里
   *   是 `[1]` 这种方括号（不是裸数字）⇒ 读不到任何分值 ⇒ 变成「part-without-marks」。
   * ⚠ 带 **Guidance** 列的一律不归它管（那是现代四列表，归 mark-points / line-marks）。
   * ⚠⚠ **失败不许独占**（实测 2026-12-17）：老版式判据对**现代卷**会误接管
   *   （实测 0620/9700/9701/9702/9709 m20/w17 等 38 份），而它一旦接管就 return
   *   ⇒ 本可由 line-marks 解出的卷被抢走判负 ⇒ 越修越少。
   *   ⇒ 这里**只登记候选**，由 `selectExtraction()` 统一择优。 */
  const oldLayout = detectOldLayout(lines);
  if (oldLayout.kind !== 'unknown' && !oldLayout.hasGuidance) {
    const oldEx = extractOldStyleMarkPoints(lines, oldLayout);
    if (oldEx.parts.length) {
      const oldChk = checkOldPaperTotal(oldEx, declared);
      const oldNoPoints = oldEx.parts.filter((p) => !p.points.length).length;
      const oldOk = oldChk.ok && oldNoPoints === 0;
      candidates.push({
        mode: 'old-style',
        ok: oldOk,
        reason: oldOk ? '' : oldChk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: oldOk
          ? ''
          : `${oldChk.problems.join('；')}${oldNoPoints ? `；${oldNoPoints} 个小问没读到给分点` : ''}`,
        declared,
        sum: oldChk.sum,
        parts: oldEx.parts.length,
        matchedParts: oldEx.parts.length - oldNoPoints,
        notation: oldEx.notation,
        layoutKind: oldLayout.kind,
        partTotals: oldEx.parts.map((p) => ({
          no: p.no,
          totalMark: p.totalMark,
          points: p.points.length
        })),
        detailParts: toPointsDetail(oldEx.parts),
        problems: oldEx.problems.slice(0, 10)
      });
      if (oldOk) return finalize();
    }
  }

  /* ── 版式 E：**行内方括号分值**（2015 年前后的 CAIE 旧卷）
   * 形态（实测 0610_s15_ms_22、9702_s16_ms_22）：
   *   表头 `Question Answers Marks Guidance for examiners`；分值不在单列里，而是写在行尾的 `[1]`；
   *   小问总分 = 该小问所有 `[N]` 之和；另有 `[Total: N]` 大题行。
   * ⚠ 旧卷到处是以数字开头的普通句（`1 mark if YES / NO column correct`）⇒
   *   小问号必须**顺序推进**才认（共享纯函数 `acceptPartChange`，见 ms-bracket-inline.mjs）。
   * ⚠ 放在 old-style 之后、line-marks 之前：old-style 已判 ok 的卷会提前 return（优先级更高）。 */
  const brEx = parseBracketInline(lines);
  if (brEx.parts.length) {
    const brNoPoints = brEx.parts.filter((p) => !p.points.length).length;
    const brSumOk = declared !== null && brEx.sum === declared;
    const brOk = brSumOk && brNoPoints === 0;
    candidates.push({
      mode: 'bracket-inline',
      ok: brOk,
      reason: brOk ? '' : brSumOk ? 'part-without-marks' : 'paper-total-mismatch',
      detail: brOk
        ? ''
        : `${brSumOk ? '' : `官方封面总分 ${declared ?? '未能核实'}；方括号分值合计 ${brEx.sum}`}${
            brNoPoints ? `${brSumOk ? '' : '；'}${brNoPoints} 个小问没读到 [N] 分值` : ''
          }`,
      declared,
      sum: brEx.sum,
      parts: brEx.parts.length,
      matchedParts: brEx.parts.length - brNoPoints,
      partTotals: brEx.parts.map((p) => ({
        no: p.no,
        totalMark: p.totalMark,
        points: p.points.length
      })),
      detailParts: toPointsDetail(brEx.parts),
      problems: brEx.problems.slice(0, 10)
    });
    if (brOk) return finalize();
  }

  /* ── 版式 C：Marks 列是**每行分值**（结构题卷，如 0610/0620 Paper 3） ──
   * ⚠ Marks 左缘**两个边界都试**（实测 2026-12-17）：
   *   收到 6  ⇒ 9701/22 m17 不会把答案里的数字当给分点（否则多算 7 分）；
   *   放到 12 ⇒ 9709_s17 族的分值才读得到（收到 6 时 22 个小问全空 ⇒ 整卷判负）。
   *   一刀切必然一边翻车 ⇒ 两个候选都跑，靠**官方总分对账**挑对的那个。
   * ⚠ 另加**丢弃空壳小问**的变体（实测 9702/33 m26：水印行碎片被当成题号
   *   ⇒ 切出空壳小问 ⇒ 整卷判负）⇒ 也是候选，靠对账择优。 */
  for (const gap of [6, 12]) {
    for (const dropShell of [false, true]) {
      const lm = extractLineMarkPoints(lines, { marksLeftGap: gap, dropShellParts: dropShell });
      if (!lm.parts.length) continue;
      /**
       * 实操卷（9701/9702 的 Paper 22/33 等）：ms 里**每个大题有一行 `Total: N`**
       * ⇒ 判据改成「大题级对账」（Σ各大题官方总分 == 封面总分，且每个大题给分点合计 == 官方总分）。
       * ⚠ 不做这一步 ⇒ `Total: N` 会被当成给分点 ⇒ 各小问之和**正好翻倍**（实测 80 ≠ 40）
       *   ⇒ 这一族卷全部被判不可答题。
       */
      const hasQuestionTotals = Array.isArray(lm.questionTotals) && lm.questionTotals.length > 0;
      const chk = hasQuestionTotals
        ? checkQuestionTotals(lm.parts, lm.questionTotals, declared)
        : checkPaperTotal(lm.parts, declared);
      const noPoints = lm.parts.filter((p) => !p.points.length).length;
      const ok = chk.ok && noPoints === 0;
      candidates.push({
        mode: 'line-marks',
        variant: `marksLeftGap=${gap}${dropShell ? ',dropShell' : ''}`,
        ok,
        reason: ok ? '' : chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
        detail: ok
          ? ''
          : `${chk.problems.join('；')}${noPoints ? `；${noPoints} 个小问没读到分值` : ''}`,
        declared,
        sum: chk.sum,
        parts: lm.parts.length,
        matchedParts: lm.parts.length - noPoints,
        partTotals: lm.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
        detailParts: toPointsDetail(lm.parts),
        problems: lm.problems.slice(0, 10)
      });
      /* 优先级最高的候选已通过对账 ⇒ 后面不用再算 */
      if (ok) return finalize();
    }
  }

  /* ── 版式 C2：line-marks 的**给分码也当分值**变体（0580 现代卷混列）──
   * 0580 的 Marks 列（表头 `Question Answer Marks Partial Marks`）是**裸数字 + 给分码**混用
   * （`1` / `M1` / `A1` / `B1`…）⇒ 上面的 line-marks 只认裸数字 ⇒ 给分码行全丢 ⇒ 该小问没分值。
   * 缓存实测可救回 230 份（0580 187 / 9702 43 / 0625 40…）。 */
  for (const gap of [6, 12]) {
    for (const dropShell of [false, true]) {
    const lm = extractLineMarkPoints(lines, { marksLeftGap: gap, dropShellParts: dropShell, codesAsMarks: true });
    if (!lm.parts.length) continue;
    const hasQuestionTotals = Array.isArray(lm.questionTotals) && lm.questionTotals.length > 0;
    const chk = hasQuestionTotals
      ? checkQuestionTotals(lm.parts, lm.questionTotals, declared)
      : checkPaperTotal(lm.parts, declared);
    const noPoints = lm.parts.filter((p) => !p.points.length).length;
    const ok = chk.ok && noPoints === 0;
    candidates.push({
      mode: 'line-marks',
      variant: `marksLeftGap=${gap},codesAsMarks${dropShell ? ',dropShell' : ''}`,
      ok,
      reason: ok ? '' : chk.ok ? 'part-without-marks' : 'paper-total-mismatch',
      detail: ok
        ? ''
        : `${chk.problems.join('；')}${noPoints ? `；${noPoints} 个小问没读到分值` : ''}`,
      declared,
      sum: chk.sum,
      parts: lm.parts.length,
      matchedParts: lm.parts.length - noPoints,
      partTotals: lm.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length })),
      detailParts: toPointsDetail(lm.parts),
      problems: lm.problems.slice(0, 10)
    });
    if (ok) return finalize();
    }
  }

  /* ── 择优：第一个通过对账的候选胜出；全不过 ⇒ 取最接近的并如实登记 ── */
  return finalize();
}

function writeOut() {
  out.generatedAt = new Date().toISOString();
  out.note =
    '已自托管 ms 原件的**官方给分点**（批量抽取）。每份都过两道官方对账：' +
    '① ms 封面声明的 Maximum Mark == 各小问官方总分之和；② 每个小问的给分码分值合计 == 该小问官方总分。' +
    '任一不过 ⇒ 该份**不进可答题集合**，只在缺口台账里如实登记。';
  const papers = [...done.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  out.papers = papers;
  const okCount = papers.filter((p) => p.ok).length;
  out.counts = {
    total: papers.length,
    answerable: okCount,
    failed: papers.length - okCount,
    byReason: papers.filter((p) => !p.ok).reduce((acc, p) => {
      acc[p.reason] = (acc[p.reason] || 0) + 1;
      return acc;
    }, {})
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');

  const gaps = papers
    .filter((p) => !p.ok)
    .map((p) => ({
      key: p.key,
      reason: p.reason,
      detail: p.detail,
      declaredTotal: p.declaredTotal ?? null,
      sumPartTotals: p.sumPartTotals ?? null,
      parts: p.parts ?? null,
      matchedParts: p.matchedParts ?? null,
      problems: (p.problems || []).slice(0, 5),
      source: p.source || null,
      until: '2026-12-21'
    }));
  fs.writeFileSync(
    GAPS,
    JSON.stringify(
      {
        version: 1,
        generatedAt: new Date().toISOString(),
        note:
          '批量 ms 抽取的**缺口台账**：抽不出给分点 / 官方总分对不上的份数，逐条写明原因。' +
          '「未能核实」与「确定做不到」分开：版式不认识记 no-points-in-source（待取证），' +
          '总分对不上记 paper-total-mismatch / part-total-mismatch（口径待确认）。',
        counts: { gaps: gaps.length },
        gaps
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
}

/* 并发跑一批 */
let ok = 0;
let failed = 0;
for (let i = 0; i < target.length; i += CONCURRENCY) {
  const chunk = target.slice(i, i + CONCURRENCY);
  const results = await Promise.all(chunk.map((it) => extractOne(it)));
  for (const r of results) {
    done.set(r.key, r);
    if (r.ok) ok += 1;
    else failed += 1;
  }
  if (done.size % FLUSH_EVERY < CONCURRENCY || i + CONCURRENCY >= target.length) {
    writeOut();
    console.log(
      `· 已抽 ${done.size}/${unique.length}（本轮成功 ${ok} / 失败 ${failed}）｜可答题 ${[...done.values()].filter((p) => p.ok).length}`
    );
  }
}

writeOut();
releaseLock();
const finalOk = [...done.values()].filter((p) => p.ok).length;
console.log(
  `✔ 抽取结束：登记 ${done.size} 份｜可答题 ${finalOk}｜不可答 ${done.size - finalOk}｜写入 ${path.relative(ROOT, OUT)}`
);
/**
 * 退出码：
 *   0 = 本轮跑完（缺口已如实登记进台账 —— 「有缺口」是**数据**，不是运行失败）；
 *   1 = `--require-all` 且存在缺口（给「必须全部可答题」的场景用）；
 *   2 = 硬失败（写盘失败等）。
 */
process.exit(REQUIRE_ALL && done.size - finalOk > 0 ? 1 : 0);
