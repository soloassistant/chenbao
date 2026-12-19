/**
 * make-paper-gap-registry.mjs —— 生成「外链自托管台账」`src/data/paperExternalGap.json`。
 *
 * ## 这个文件是什么
 *
 * 产品里每一条指向站外的真题链接，都必须落到两种状态之一：
 *   ① 已自托管（hosted）—— 站内有一份副本，登记路径 + 字节 + sha256；
 *   ② 已登记缺口（gap）—— 写明为什么做不到 + 证据 + 复核到期日。
 *
 * 本脚本把「索引里的外链」与「站内副本登记」对撞，**派生**出这个台账。
 * 台账里的每个数字都由数据算出，**不手写**（AGENTS.md 规则 4）。
 *
 * ## 「已内置」怎么判定 —— 复用客户端自己的寻址层
 *
 * 不重写一遍「哪些副本算站内可用」的规则：直接调用
 * `src/services/paperAssets.ts` 的 `findPaperAsset` 与
 * `src/services/paperMultiAssets.ts` 的 `findMultiPaperAsset`
 * （与 `.tools/lib/ts-shared.mjs` 同一条 esbuild 胶水）。
 * ⇒ 门禁说「有副本」与产品说「有副本」必然一致，不会分叉。
 *
 * ## 缺口的四种来源
 *
 *   · `no-source-url`      索引里这个角色压根没有链接（IB 53 / CAIE 27 / 高考 12）
 *   · `same-url-as-qp`     qp 与 ms 指向同一个 URL（高考 21 组）⇒ 不重复计一份
 *   · `volume-over-budget` 整板全量内置的体量超出静态发布预算
 *   · `fetch-failed`       本轮实测源站抓不到（探测证据见 `paperFetchProbes.json`）
 *
 * ## 用法
 *
 *   node .tools/make-paper-gap-registry.mjs
 *   node .tools/make-paper-gap-registry.mjs --until 2026-12-21
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';
import { computeHostCoverage, hostsNeedingRule } from './lib/paper-host-coverage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const UNTIL = String(arg('until', '2026-12-21'));
const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperExternalGap.json')));
const PROBES = path.resolve(ROOT, String(arg('probes', 'src/data/paperFetchProbes.json')));

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const kb = (n) => Math.round((n / 1024) * 10) / 10;
const mb = (n) => Math.round((n / 1048576) * 10) / 10;

const papers = readJson(path.join(ROOT, 'src', 'data', 'papers.json'));
const selfhost = await loadTsImpl('src/data/paperSelfhost.ts');
const paperAssets = await loadTsImpl('src/services/paperAssets.ts');
const paperMulti = await loadTsImpl('src/services/paperMultiAssets.ts');

const slots = selfhost.extractPaperSlots(papers.boards || []);

/* ── 1. 已内置的副本（复用客户端寻址层） ───────────────────────────── */

const hostedByUrl = new Map();
for (const slot of slots) {
  if (!slot.url || hostedByUrl.has(slot.url)) continue;
  const asset = paperAssets.findPaperAsset(slot.url);
  if (asset) {
    hostedByUrl.set(slot.url, {
      url: slot.url,
      path: asset.path,
      bytes: Number(asset.bytes || 0),
      sha256: asset.sha256 || '',
      board: slot.board,
      kind: 'pdf',
      key: asset.key
    });
    continue;
  }
  const multi = paperMulti.findMultiPaperAsset(slot.url);
  if (multi) {
    const pages = multi.pages || [];
    const bytes = pages.length ? pages.reduce((a, p) => a + Number(p.bytes || 0), 0) : Number(multi.bytes || 0);
    /* 多文件（图片型）没有单一 sha256 ⇒ 用「各页 sha256 串起来再哈希」作为内容指纹 */
    const sha256 = pages.length
      ? pages.map((p) => p.sha256 || '').join('')
      : multi.sha256 || '';
    hostedByUrl.set(slot.url, {
      url: slot.url,
      path: pages.length ? path.posix.dirname(pages[0].file) : multi.path || '',
      bytes,
      sha256,
      board: multi.board || slot.board,
      kind: multi.kind === 'image' ? 'image' : 'pdf',
      key: multi.key
    });
  }
}

/* ── 2. 逐条缺口 ─────────────────────────────────────────────────── */

const gaps = [];

/* 2a. 索引里没有链接的槽位 */
for (const slot of slots) {
  if (slot.url) continue;
  gaps.push({
    board: slot.board,
    subjectId: slot.subjectId,
    unit: slot.unit,
    unitBase: slot.unitBase,
    year: slot.year,
    month: slot.month,
    tag: slot.tag,
    role: slot.role,
    reason: 'no-source-url',
    detail: `索引里没有 ${slot.role} 的链接（该 session 只有 ${slot.role === 'qp' ? 'ms' : 'qp'}）⇒ 源站本身没有这份材料`,
    until: UNTIL
  });
}

/* 2b. qp 与 ms 同址（且该地址未被内置） */
const qpUrlBySession = new Map();
for (const s of slots) {
  if (s.role === 'qp') qpUrlBySession.set(selfhost.sessionKeyOf(s), s.url);
}
for (const slot of slots) {
  if (slot.role !== 'ms' || !slot.url) continue;
  if (hostedByUrl.has(slot.url)) continue;
  const qpUrl = qpUrlBySession.get(selfhost.sessionKeyOf(slot));
  if (!qpUrl || qpUrl !== slot.url) continue;
  gaps.push({
    board: slot.board,
    subjectId: slot.subjectId,
    unit: slot.unit,
    unitBase: slot.unitBase,
    year: slot.year,
    month: slot.month,
    tag: slot.tag,
    role: slot.role,
    reason: 'same-url-as-qp',
    detail: 'qp 与 ms 指向同一个 URL（索引数据本身如此）⇒ 登记内容相同，不重复内置',
    until: UNTIL
  });
}

/* ── 3. 整 host 规则（逐 host 一条，原因按证据派生） ─────────────── */

/* 3a. 许可政策（仓库已登记的证据：`src/data/paperSourcePairs.json`） */
const pairs = readJson(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'));
const selfHostPolicy = pairs.selfHostPolicy || {};

const uniqueUrlsByHost = new Map();
const hostBoard = new Map();
for (const s of slots) {
  if (!s.url) continue;
  const host = selfhost.hostOf(s.url);
  if (!host) continue;
  if (!uniqueUrlsByHost.has(host)) uniqueUrlsByHost.set(host, new Set());
  uniqueUrlsByHost.get(host).add(s.url);
  if (!hostBoard.has(host)) hostBoard.set(host, s.board);
}

const hostedCountByHost = new Map();
const hostedBytesByHost = new Map();
for (const h of hostedByUrl.values()) {
  const host = selfhost.hostOf(h.url);
  if (!host) continue;
  hostedCountByHost.set(host, (hostedCountByHost.get(host) || 0) + 1);
  hostedBytesByHost.set(host, (hostedBytesByHost.get(host) || 0) + h.bytes);
}

const probeByHost = new Map();
if (fs.existsSync(PROBES)) {
  const raw = readJson(PROBES);
  for (const h of raw.hosts || []) probeByHost.set(h.host, h);
}

const globalAvg = hostedByUrl.size
  ? [...hostedByUrl.values()].reduce((a, h) => a + h.bytes, 0) / hostedByUrl.size
  : 0;

const rules = [];
/**
 * 「哪些 host 仍有缺口」走**共享纯函数**（`.tools/lib/paper-host-coverage.mjs`）——
 * 与门禁 `verify-paper-selfhost.mjs` 判据同源（AGENTS.md 规则 18）。
 * 之前两边各写各的：生成器按「URL 数 − 已内置数」判，门禁按「每个 host 都得有规则」判
 * ⇒ 某个 host 被全部内置后，生成器认为「不用写规则了」，门禁仍要求「必须有规则」⇒ 无端判红。
 */
const coverage = computeHostCoverage(slots, [...hostedByUrl.values()]);
const needingRule = hostsNeedingRule(coverage);
for (const host of needingRule) {
  const urls = uniqueUrlsByHost.get(host) || new Set();
  const hostedCount = hostedCountByHost.get(host) || 0;
  const remain = urls.size - hostedCount;
  const board = hostBoard.get(host) || '';
  const policy = selfHostPolicy[host];
  const probe = probeByHost.get(host);
  const avg = hostedCount > 0 ? (hostedBytesByHost.get(host) || 0) / hostedCount : globalAvg;
  const projected = avg > 0 ? Math.round(avg * remain) : 0;

  let reason;
  let why;
  if (policy && policy.allowed === false) {
    reason = 'license-forbids-rehosting';
    why = `源站明文禁止再托管：${policy.reason}`;
  } else if (probe && probe.failed > 0) {
    reason = 'fetch-failed';
    why = `本轮实测源站抓不到：${probe.note}`;
  } else {
    reason = 'volume-over-budget';
    why = `按已内置样本均值 ${kb(avg)} KB/份 估算，全量内置需约 ${mb(projected)} MB，超出静态发布预算（当前发布目录约 201 MB）`;
  }

  rules.push({
    board,
    host,
    roles: [],
    reason,
    detail:
      `该 host 在索引里有 ${urls.size} 个唯一 URL，站内已内置 ${hostedCount} 个；` +
      `余 ${remain} 个本轮未内置 ⇒ ${why}`,
    until: UNTIL
  });
}

/* ── 4. 抓取探测证据 ─────────────────────────────────────────────── */

let probes = [];
if (fs.existsSync(PROBES)) {
  const raw = readJson(PROBES);
  probes = (raw.hosts || []).map((h) => ({
    host: h.host,
    probedAt: raw.probedAt,
    sampleSize: h.sampleSize,
    ok: h.ok,
    failed: h.failed,
    note: h.note,
    until: UNTIL
  }));
}

/* ── 5. 派生计数 + 写盘前的断言 ──────────────────────────────────── */

const ledger = {
  hosted: [...hostedByUrl.values()].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)),
  gaps,
  rules,
  probes
};

const report = selfhost.classifyPaperSlots(slots, ledger);

/* 断言：台账不完整就不许写盘（否则会把「漏登记」固化成事实） */
if (report.unaccounted > 0) {
  console.error(`✗ 有 ${report.unaccounted} 个槽位既无副本也无登记 ⇒ 拒绝写盘。样例：`);
  for (const v of report.unaccountedSlots.slice(0, 10)) {
    console.error(`  ${v.slot.board}/${v.slot.subjectId}/${v.slot.unit} ${v.slot.year}-${v.slot.month} ${v.slot.role} ${v.slot.url || '(无 URL)'}`);
  }
  process.exit(2);
}
if (report.staleGaps > 0) {
  console.error(`✗ 有 ${report.staleGaps} 个槽位已内置却仍登记为缺口（台账腐烂）⇒ 拒绝写盘。`);
  process.exit(2);
}

const byBoard = {};
for (const [board, st] of Object.entries(report.byBoard)) {
  byBoard[board] = st;
}

const out = {
  version: 2,
  generatedAt: new Date().toISOString(),
  note:
    '外链自托管台账（本文件由 .tools/make-paper-gap-registry.mjs 生成，勿手改）。' +
    '口径：索引里的每一条站外真题链接，必须是「已内置」或「已登记缺口」；' +
    '两者都没有就是缺陷，由 .tools/verify-paper-selfhost.mjs 判红。',
  policy: {
    reviewUntil: UNTIL,
    publishBudgetBytes: 201 * 1024 * 1024,
    gapReasons: [...selfhost.PAPER_GAP_REASONS]
  },
  counts: {
    slots: report.total,
    hosted: report.hosted,
    gap: report.gap,
    unaccounted: report.unaccounted,
    staleGaps: report.staleGaps,
    hostedUrls: hostedByUrl.size,
    gapEntries: gaps.length,
    gapRules: rules.length,
    byReason: report.byReason,
    byBoard
  },
  hosted: ledger.hosted,
  gaps: ledger.gaps,
  rules: ledger.rules,
  probes: ledger.probes
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`已写入 ${OUT}`);
console.log(
  `槽位 ${report.total}｜已内置 ${report.hosted}（唯一 URL ${hostedByUrl.size}）｜已登记缺口 ${report.gap}｜未登记 ${report.unaccounted}｜台账腐烂 ${report.staleGaps}`
);
console.log('缺口原因分布：' + JSON.stringify(report.byReason));
console.log('按板：' + JSON.stringify(byBoard));
