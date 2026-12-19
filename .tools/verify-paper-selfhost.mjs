/**
 * verify-paper-selfhost.mjs —— 「外链要么内置、要么如实登记」的门禁。
 *
 * ## 守什么
 *
 * 索引（`src/data/papers.json`）里每一条指向站外的真题链接，必须落到两种状态之一：
 *   ① 已自托管（hosted）：站内有副本，登记了路径 + 字节 + 指纹；
 *   ② 已登记缺口（gap）：写明了原因 + 证据 + 复核到期日。
 *
 * 既没副本、也没登记 ⇒ **判红**（`unaccounted`）。
 * 已经内置了、却还登记成缺口 ⇒ **判红**（`staleGaps`，台账腐烂）。
 *
 * ## 为什么判定走共享纯函数（AGENTS.md 规则 18）
 *
 * 判定逻辑只在 `src/data/paperSelfhost.ts` 一份，本门禁**直接调用**它，
 * 用构造输入断言行为；不读源码、不用正则守行为。
 * ⇒ 产品侧与门禁必然说同一句话。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-selfhost.mjs              # 登记层（盘上实体那组 SKIP）
 *   node .tools/verify-paper-selfhost.mjs --dist dist   # 追加盘上实体核对（发布前/CI 用）
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';
import {
  computeHostCoverage,
  hostsNeedingRule,
  findHostsWithoutRule,
  findStaleRuleHosts,
  findHostedForbiddenHosts
} from './lib/paper-host-coverage.mjs';
import { checkHostedOnDisk } from './lib/paper-hosted-roots.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
/**
 * 盘上实体那一组**只在显式给了根目录时**才跑。
 *
 * ⚠ 2026-12-17 实测踩过：默认根 = 仓库自己的 `dist/`（一次旧构建产物）。
 *   批量自托管副本（7693 份）落在发布根/暂存目录，不在仓库 `dist/` 里
 *   ⇒ 不带 `--dist` 跑时 B12/B12b 必然判红 7693 条 ⇒
 *     ① `npm run verify:paper-selfhost` 常态红；
 *     ② `mutations-paper-selfhost` 的**基线就是红的** ⇒ 整组判别力静默归零。
 *   ⇒ 不给根 = 只跑登记层（并显式打 SKIP，让 CI 的 fail-closed 判红能看见）。
 */
const DIST_EXPLICIT = argv.some((a) => a === '--dist' || a === '--dist-also');
/**
 * 追加根目录（`--dist-also <dir>`，可重复；`--dist` 也可重复）。
 * 本机把「批量自托管副本」（暂存目录）与「考试局官方原件」（已发布目录）分开放，
 * 只查一个根 ⇒ 在盘上的文件被误报成 missing ⇒ 门禁无端判红。
 */
const DIST_ALSO = (() => {
  const roots = [];
  for (let i = 0; i < argv.length; i += 1) {
    if ((argv[i] === '--dist' || argv[i] === '--dist-also') && argv[i + 1] && !argv[i + 1].startsWith('--')) {
      const p = path.resolve(ROOT, argv[i + 1]);
      if (p !== DIST && !roots.includes(p)) roots.push(p);
    }
  }
  return roots;
})();
const LEDGER_FILE = path.join(ROOT, 'src', 'data', 'paperExternalGap.json');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

let pass = 0;
let fail = 0;
const failures = [];
function check(label, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`PASS ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    failures.push(label);
    console.log(`FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const selfhost = await loadTsImpl('src/data/paperSelfhost.ts');
const paperAssets = await loadTsImpl('src/services/paperAssets.ts');
const paperMulti = await loadTsImpl('src/services/paperMultiAssets.ts');

/* ── A 组：构造输入断言共享纯函数的行为 ─────────────────────────── */

const mkSlot = (over) => Object.assign(
  {
    board: 'x',
    subjectId: 's',
    unit: 'u',
    unitBase: 'ub',
    year: 2026,
    month: 6,
    tag: null,
    role: 'qp',
    url: null
  },
  over
);
const emptyLedger = { hosted: [], gaps: [], rules: [] };

{
  /* A1 没有登记 ⇒ unaccounted（不许悄悄算成 gap） */
  const slots = [mkSlot({ url: 'https://h/a.pdf' })];
  const r = selfhost.classifyPaperSlots(slots, emptyLedger);
  check('A1 未登记的外链判 unaccounted', r.unaccounted === 1 && r.gap === 0, `unaccounted=${r.unaccounted}`);
}
{
  /* A2 逐条登记 ⇒ gap */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const ledger = {
    hosted: [],
    gaps: [Object.assign({}, slot, { reason: 'fetch-failed', detail: 'd', until: '2099-01-01' })],
    rules: []
  };
  const r = selfhost.classifyPaperSlots([slot], ledger);
  check('A2 逐条登记的槽位判 gap', r.gap === 1 && r.unaccounted === 0, `gap=${r.gap}`);
}
{
  /* A3 hosted 命中 */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const ledger = { hosted: [{ url: slot.url, path: 'papers/x/qp.pdf', bytes: 1, sha256: 'a' }], gaps: [], rules: [] };
  const r = selfhost.classifyPaperSlots([slot], ledger);
  check('A3 有站内副本的槽位判 hosted', r.hosted === 1 && r.gap === 0, `hosted=${r.hosted}`);
}
{
  /* A4 整板规则兜底 */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const ledger = { hosted: [], gaps: [], rules: [{ board: 'x', roles: [], reason: 'volume-over-budget', detail: 'd', until: '2099-01-01' }] };
  const r = selfhost.classifyPaperSlots([slot], ledger);
  check('A4 整板规则命中的槽位判 gap', r.gap === 1 && r.unaccounted === 0, `gap=${r.gap}`);
}
{
  /* A5 qp 与 ms 同址 ⇒ same-url-as-qp，不重复计两份 */
  const qp = mkSlot({ role: 'qp', url: 'https://h/same' });
  const ms = mkSlot({ role: 'ms', url: 'https://h/same' });
  const r = selfhost.classifyPaperSlots([qp, ms], emptyLedger);
  check('A5 qp/ms 同址判 same-url-as-qp', r.gap === 1 && r.byReason['same-url-as-qp'] === 1, JSON.stringify(r.byReason));
}
{
  /* A5b 同址但已内置 ⇒ 两边都算 hosted */
  const qp = mkSlot({ role: 'qp', url: 'https://h/same' });
  const ms = mkSlot({ role: 'ms', url: 'https://h/same' });
  const ledger = { hosted: [{ url: 'https://h/same', path: 'p', bytes: 1, sha256: 'a' }], gaps: [], rules: [] };
  const r = selfhost.classifyPaperSlots([qp, ms], ledger);
  check('A5b 同址且已内置 ⇒ 两个槽位都算 hosted', r.hosted === 2, `hosted=${r.hosted}`);
}
{
  /* A6 台账腐烂：已内置却登记为缺口 */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const ledger = {
    hosted: [{ url: slot.url, path: 'p', bytes: 1, sha256: 'a' }],
    gaps: [Object.assign({}, slot, { reason: 'fetch-failed', detail: 'd', until: '2099-01-01' })],
    rules: []
  };
  const r = selfhost.classifyPaperSlots([slot], ledger);
  check('A6 已内置却登记为缺口 ⇒ staleGaps=1', r.staleGaps === 1, `staleGaps=${r.staleGaps}`);
}
{
  /* A7 无 URL 的槽位没有登记 ⇒ 也是 unaccounted（缺口必须显式登记） */
  const slot = mkSlot({ role: 'ms', url: null });
  const r = selfhost.classifyPaperSlots([slot], emptyLedger);
  check('A7 索引里无链接的槽位未登记 ⇒ unaccounted', r.unaccounted === 1, `unaccounted=${r.unaccounted}`);
}
{
  /* A8 无 URL 的槽位登记了 no-source-url ⇒ gap */
  const slot = mkSlot({ role: 'ms', url: null });
  const ledger = {
    hosted: [],
    gaps: [Object.assign({}, slot, { reason: 'no-source-url', detail: 'd', until: '2099-01-01' })],
    rules: []
  };
  const r = selfhost.classifyPaperSlots([slot], ledger);
  check('A8 登记了 no-source-url ⇒ gap', r.gap === 1 && r.byReason['no-source-url'] === 1, JSON.stringify(r.byReason));
}
{
  /* A9 缺口原因必须在闭集内 */
  const ok = Array.isArray(selfhost.PAPER_GAP_REASONS) && selfhost.PAPER_GAP_REASONS.length === 6;
  check('A9 缺口原因闭集存在且为 6 项', ok, JSON.stringify(selfhost.PAPER_GAP_REASONS));
}
{
  /* A13 整 host 规则必须按 host 精确匹配（不许退化成整板兜底） */
  const slot = mkSlot({ board: 'edexcel', url: 'https://edemat.alevelclouds.com/x.pdf' });
  const other = mkSlot({ board: 'edexcel', url: 'https://edephy.alevelclouds.com/y.pdf' });
  const rule = { board: 'edexcel', host: 'edemat.alevelclouds.com', roles: [], reason: 'fetch-failed', detail: 'd', until: '2099-01-01' };
  const hit = selfhost.ruleMatchesSlot(rule, slot);
  const miss = selfhost.ruleMatchesSlot(rule, other);
  check('A13 整 host 规则只命中同 host 的槽位', hit === true && miss === false, `hit=${hit} miss=${miss}`);
}
{
  /* A14 许可原因必须在闭集内（源站禁止再托管是一种「做不到」，不是「不想做」） */
  check('A14 缺口原因闭集包含「许可禁止再托管」', selfhost.PAPER_GAP_REASONS.includes('license-forbids-rehosting'), JSON.stringify(selfhost.PAPER_GAP_REASONS));
}
{
  /* A10 产品侧：没有副本时必须说「读不了」，不许假装有 */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const r = selfhost.canReadOnSite(slot, emptyLedger);
  check('A10 无副本无登记时 canReadOnSite 返回不可读', r.ok === false, JSON.stringify(r));
}
{
  /* A11 有副本时必须给出站内路径 */
  const slot = mkSlot({ url: 'https://h/a.pdf' });
  const ledger = { hosted: [{ url: slot.url, path: 'papers/x/qp.pdf', bytes: 1, sha256: 'a' }], gaps: [], rules: [] };
  const r = selfhost.canReadOnSite(slot, ledger);
  check('A11 有副本时 canReadOnSite 给出站内路径', r.ok === true && r.path === 'papers/x/qp.pdf', JSON.stringify(r));
}
{
  /* A12 体系名映射 */
  check('A12 boardLabel 认得全部六个板', ['cie', 'edexcel', 'aqa', 'ap', 'ib', 'gaokao'].every((b) => selfhost.boardLabel(b) !== b), JSON.stringify(selfhost.boardLabel('gaokao')));
}

/* ── A2 组：新增共享纯函数的**判别力**（构造输入，与本机有没有语料无关） ──
 *
 * 为什么要构造输入：真实数据里 papacambridge 恰好「已全内置」，
 * 于是「缺规则」与「规则过期」两种情况在真实数据上都**没有样本**
 * ⇒ 只靠 B14/B14b，判据在干净态恒通过 ⇒ 变异打不红 ⇒ 假绿。
 * ⇒ 这里用构造输入把两种情况各造一个，直接调共享纯函数断言行为。
 */
{
  /* A15 覆盖统计：唯一 URL 数、已内置数、缺口数（按 URL 去重，不按槽位） */
  const slotsC = [
    { url: 'https://a.test/1.pdf' },
    { url: 'https://a.test/1.pdf' },   /* 同一 URL 出现两次（qp/ms 同址）⇒ 只算一个 */
    { url: 'https://a.test/2.pdf' },
    { url: 'https://b.test/1.pdf' }
  ];
  const hostedC = [{ url: 'https://a.test/1.pdf' }];
  const cov = computeHostCoverage(slotsC, hostedC);
  const a = cov.get('a.test');
  const b = cov.get('b.test');
  check(
    'A15 覆盖统计按唯一 URL 计数（已内置数 / 缺口数）',
    !!a && a.unique === 2 && a.hosted === 1 && a.remain === 1 && !!b && b.unique === 1 && b.remain === 1,
    JSON.stringify({ a, b })
  );
}
{
  /* A16 仍需规则的 host 集合：只有 remain>0 的才算
   * （a.test 的唯一 URL 已全部内置 ⇒ remain=0 ⇒ 不需要规则；
   *   b.test 一个都没内置 ⇒ remain=1 ⇒ 需要规则） */
  const cov = computeHostCoverage(
    [{ url: 'https://a.test/1.pdf' }, { url: 'https://b.test/1.pdf' }],
    [{ url: 'https://a.test/1.pdf' }]
  );
  const need = hostsNeedingRule(cov);
  check(
    'A16 只有仍有缺口的 host 才需要整 host 规则',
    need.length === 1 && need[0] === 'b.test',
    JSON.stringify(need)
  );
}
{
  /* A17 缺规则的 host 能被找出来（判据有判别力）；给了规则就不算缺 */
  const cov = computeHostCoverage(
    [{ url: 'https://a.test/1.pdf' }, { url: 'https://b.test/1.pdf' }],
    [{ url: 'https://a.test/1.pdf' }]
  );
  const need = hostsNeedingRule(cov);
  const missing1 = findHostsWithoutRule(need, []);
  const missing2 = findHostsWithoutRule(need, [{ host: 'b.test' }]);
  check(
    'A17 缺规则的 host 能被找出来，给了规则就不算缺',
    missing1.length === 1 && missing1[0] === 'b.test' && missing2.length === 0,
    JSON.stringify({ missing1, missing2 })
  );
}
{
  /* A18 已全内置的 host 上的规则是**过期声明** ⇒ 必须被报出来 */
  const cov = computeHostCoverage(
    [{ url: 'https://a.test/1.pdf' }, { url: 'https://b.test/1.pdf' }],
    [{ url: 'https://a.test/1.pdf' }, { url: 'https://b.test/1.pdf' }]
  );
  const stale = findStaleRuleHosts(cov, [{ host: 'a.test' }, { host: 'b.test' }, { host: 'gone.test' }]);
  check(
    'A18 已全内置 / 已不存在的 host 上的规则被报为过期',
    stale.length === 3 && stale.includes('a.test') && stale.includes('b.test') && stale.includes('gone.test'),
    JSON.stringify(stale)
  );
}
{
  /* A19 多根查找：副本在**第二个根**上也要算「在盘上存在」，
   * 但**发布根**（第一个根）缺它时要单独报出来（暂存 ≠ 可下载）。
   * ⚠ 路径比较必须按 `path.join` 的结果（即分隔符已归一）比对。 */
  const rel = 'papers/x/qp.pdf';
  const absInB = path.join('rootB', ...rel.split('/'));
  const existsC = (p) => p === absInB;
  const items = [{ path: rel, kind: 'pdf', sha256: '' }];
  const r = checkHostedOnDisk(items, ['rootA', 'rootB'], { exists: existsC });
  const rPub = checkHostedOnDisk(items, ['rootA'], { exists: existsC });
  check(
    'A19 多根查找命中第二根即算存在；发布根缺它时单独报出',
    r.missing.length === 0 && r.checked.length === 1 &&
      /* 副本在第二根 ⇒ 实体存在，但发布根（第一根）没有 ⇒ 必须单独报出来 */
      r.publishMissing.length === 1 &&
      rPub.missing.length === 1 && rPub.publishMissing.length === 1,
    JSON.stringify({ r: { missing: r.missing, checked: r.checked.length, pub: r.publishMissing.length }, rPub: { missing: rPub.missing.length, pub: rPub.publishMissing.length } })
  );
}
{
  /* A20 内容指纹不符必须被报出来（副本被换掉了不能算通过） */
  const rel = 'papers/x/qp.pdf';
  const absInA = path.join('rootA', ...rel.split('/'));
  const r = checkHostedOnDisk([{ path: rel, kind: 'pdf', sha256: 'good' }], ['rootA'], {
    exists: (p) => p === absInA,
    hashFile: () => 'bad'
  });
  check('A20 内容指纹不符被报出', r.hashBad.length === 1 && r.missing.length === 0, JSON.stringify(r.hashBad));
}
{
  /* A21 「许可禁止」的源站不许被算成「已内置」（许可口径改了，台账不许悄悄说谎）。
   * 判定走共享纯函数 `findHostedForbiddenHosts`（AGENTS.md 规则 18）。 */
  const hosted = [
    { url: 'https://forbidden.example/x.pdf' },
    { url: 'https://forbidden.example/y.pdf' },
    { url: 'https://allowed.example/z.pdf' }
  ];
  const policy = {
    'forbidden.example': { allowed: false },
    'allowed.example': { allowed: true }
  };
  const bad = findHostedForbiddenHosts(hosted, policy);
  check(
    'A21 许可禁止的源站不许被算成已内置',
    bad.length === 1 && bad[0].host === 'forbidden.example' && bad[0].count === 2,
    JSON.stringify(bad)
  );
}
{
  /* A22 反面：许可允许的源站不许被误报 */
  const bad = findHostedForbiddenHosts([{ url: 'https://allowed.example/z.pdf' }], {
    'allowed.example': { allowed: true }
  });
  check('A22 许可允许的源站不被误报', bad.length === 0, JSON.stringify(bad));
}

/* ── B 组：真实数据一致性 ───────────────────────────────────────── */

if (!fs.existsSync(LEDGER_FILE)) {
  check('B1 外链台账文件存在', false, LEDGER_FILE);
} else {
  check('B1 外链台账文件存在', true, path.relative(ROOT, LEDGER_FILE));
  const ledger = readJson(LEDGER_FILE);
  const papers = readJson(path.join(ROOT, 'src', 'data', 'papers.json'));
  const slots = selfhost.extractPaperSlots(papers.boards || []);

  check(
    'B2 台账形状正确（hosted/gaps/rules/probes/counts 齐备）',
    Array.isArray(ledger.hosted) && Array.isArray(ledger.gaps) && Array.isArray(ledger.rules) && !!ledger.counts,
    `hosted=${(ledger.hosted || []).length} gaps=${(ledger.gaps || []).length} rules=${(ledger.rules || []).length}`
  );

  const report = selfhost.classifyPaperSlots(slots, ledger);

  check(
    'B3 索引里每条外链都有归属（无未登记）',
    report.unaccounted === 0,
    `unaccounted=${report.unaccounted}（槽位 ${report.total}）`
  );
  check('B4 无台账腐烂（已内置却登记为缺口）', report.staleGaps === 0, `staleGaps=${report.staleGaps}`);

  const c = ledger.counts || {};
  check(
    'B5 台账里的计数与重新派生一致（数字不许手写）',
    c.slots === report.total &&
      c.hosted === report.hosted &&
      c.gap === report.gap &&
      c.unaccounted === report.unaccounted &&
      c.staleGaps === report.staleGaps &&
      JSON.stringify(c.byReason) === JSON.stringify(report.byReason),
    `声明 ${JSON.stringify({ slots: c.slots, hosted: c.hosted, gap: c.gap, unaccounted: c.unaccounted })} / 派生 ${JSON.stringify({ slots: report.total, hosted: report.hosted, gap: report.gap, unaccounted: report.unaccounted })}`
  );

  /* B6 台账声称「已内置」的每条，客户端寻址层必须真能寻址到 */
  const notFound = (ledger.hosted || []).filter((h) => {
    const a = paperAssets.findPaperAsset(h.url);
    if (a) return false;
    const m = paperMulti.findMultiPaperAsset(h.url);
    return !m;
  });
  check('B6 台账里的已内置条目，客户端寻址层都能寻址到', notFound.length === 0, `寻址不到 ${notFound.length} 条`);

  /* B7 台账里的已内置 URL 必须都在索引里（不许登记索引外的东西） */
  const indexUrls = new Set(slots.map((s) => s.url).filter(Boolean));
  const notInIndex = (ledger.hosted || []).filter((h) => !indexUrls.has(h.url));
  check('B7 已内置条目都在索引里', notInIndex.length === 0, `越界 ${notInIndex.length} 条`);

  /* B8 缺口原因必须在闭集内 */
  const badReason = [
    ...(ledger.gaps || []).filter((g) => !selfhost.PAPER_GAP_REASONS.includes(g.reason)),
    ...(ledger.rules || []).filter((r) => !selfhost.PAPER_GAP_REASONS.includes(r.reason))
  ];
  check('B8 缺口原因都在闭集内', badReason.length === 0, `越界 ${badReason.length} 条`);

  /* B9 复核到期日必须在未来（到期即须重判） */
  const today = new Date().toISOString().slice(0, 10);
  const expired = [
    ...(ledger.gaps || []).filter((g) => !g.until || g.until < today),
    ...(ledger.rules || []).filter((r) => !r.until || r.until < today),
    ...(ledger.probes || []).filter((p) => !p.until || p.until < today)
  ];
  check('B9 每条缺口/规则/探测都有未来的复核到期日', expired.length === 0, `过期 ${expired.length} 条（今天 ${today}）`);

  /* B10 索引里的每个 host 都必须有抓取探测证据 */
  const hosts = new Set();
  for (const s of slots) {
    if (!s.url) continue;
    try {
      hosts.add(new URL(s.url).host);
    } catch {
      /* 非法 URL 不计入 host 集合 */
    }
  }
  const probed = new Set((ledger.probes || []).map((p) => p.host));
  const missingProbe = [...hosts].filter((h) => !probed.has(h));
  check('B10 索引里的每个 host 都有抓取探测证据', missingProbe.length === 0, `缺 ${missingProbe.length} 个：${missingProbe.slice(0, 4).join(',')}`);

  /* B11 每条探测都必须真的抽样过（不许空证据） */
  const emptyProbe = (ledger.probes || []).filter((p) => !p.sampleSize || p.sampleSize <= 0);
  check('B11 每条抓取探测都有实际抽样', emptyProbe.length === 0, `空证据 ${emptyProbe.length} 条`);

  /* B14 **每个仍有缺口的 host** 都必须有一条整 host 规则（否则它的缺口没有归属依据）。
   *
   * ⚠ 判据 2026-12-17 修正：之前写的是「索引里的**每个** host 都必须有规则」。
   *   那要求过头了 —— 一个 host 被**全部内置**后（remain=0），它没有缺口、也就不需要规则；
   *   实测 papacambridge 7799/7799 已全内置却仍被要求「必须有规则」⇒ 无端判红。
   *   真正的归属要求是：**仍有缺口**的 host 必须有规则（否则缺口没有依据），
   *   且**已全内置**的 host 不该再挂规则（挂了就成过期声明，界面会误导）。
   *   判据与生成器共用 `.tools/lib/paper-host-coverage.mjs`（AGENTS.md 规则 18）。 */
  const coverage = computeHostCoverage(slots, ledger.hosted || []);
  const needingRule = hostsNeedingRule(coverage);
  const hostWithoutRule = findHostsWithoutRule(needingRule, ledger.rules || []);
  check(
    'B14 每个仍有缺口的 host 都有整 host 规则',
    hostWithoutRule.length === 0,
    `缺 ${hostWithoutRule.length} 个：${hostWithoutRule.slice(0, 4).join(',')}`
  );
  const staleRuleHosts = findStaleRuleHosts(coverage, ledger.rules || []);
  check(
    'B14b 已全部内置的 host 不再挂整 host 规则（过期声明）',
    staleRuleHosts.length === 0,
    `过期 ${staleRuleHosts.length} 个：${staleRuleHosts.slice(0, 4).join(',')}`
  );

  /* B15 缺口原因必须按证据挑对，且**台账与自托管 policy 双向一致**：
   *   · policy.allowed === false 的 host ⇒ 原因必须是 license-forbids-rehosting；
   *   · policy.allowed === true  的 host ⇒ 原因**不能**是 license-forbids-rehosting
   *     （已授权却还写成「许可禁止」= 台账没跟上口径 ⇒ 那批缺口被静默吞掉）。
   * 2026-12-16 起 papacambridge 已由产品负责人授权 ⇒ 后半句才是有效的那一半。 */
  const pairsFile = readJson(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'));
  const policy = pairsFile.selfHostPolicy || {};
  const wrongLicense = (ledger.rules || []).filter(
    (r) => policy[r.host] && policy[r.host].allowed === false && r.reason !== 'license-forbids-rehosting'
  );
  const staleLicense = (ledger.rules || []).filter(
    (r) => policy[r.host] && policy[r.host].allowed === true && r.reason === 'license-forbids-rehosting'
  );
  check(
    'B15 台账原因与自托管 policy 双向一致（许可禁止 ⇔ 原因 license-forbids-rehosting）',
    wrongLicense.length === 0 && staleLicense.length === 0,
    `写错 ${wrongLicense.length} 条 / 过期 ${staleLicense.length} 条`
  );

  /* B15b 台账「已内置」的源站不得在「许可禁止」名单里。
   * ⚠ 旧 B15 只看**整 host 规则** ⇒ 已全内置的 host（本来就没规则）改回「许可禁止」时
   *   台账仍把 7799 份算成「已内置」而无人报警（实测：mutations-paper-selfhost 判 NOT-CAUGHT）。
   *   判定走共享纯函数 `findHostedForbiddenHosts`（AGENTS.md 规则 18）。 */
  const forbiddenHosted = findHostedForbiddenHosts(ledger.hosted || [], policy);
  check(
    'B15b 台账已内置副本的源站不在「许可禁止」名单里',
    forbiddenHosted.length === 0,
    `违禁 ${forbiddenHosted.length} 个 host：${forbiddenHosted
      .slice(0, 3)
      .map((x) => `${x.host}×${x.count}`)
      .join(',')}`
  );

  /* B12 副本实体在盘上（--dist 时）；缺 dist ⇒ SKIP
   *
   * ⚠ 支持**多个根**（`--dist` 可重复 / `--dist-also`）：
   *   「已自托管的副本」不都在同一个目录 —— 考试局官方原件在已发布目录，
   *   批量自托管副本在抓取暂存目录。只查一个根 ⇒ 在盘上的文件被报成 missing
   *   ⇒ 门禁无端判红（实测 7693 份，sha256 与登记完全一致、文件就在盘上）。
   *   判定走共享纯函数 `.tools/lib/paper-hosted-roots.mjs`（AGENTS.md 规则 18）。
   *
   * B12  = 副本实体在**任一**已知根上存在（登记 ↔ 实体自洽）
   * B12b = 副本实体在**发布根**上存在（站内真能下载）
   *        —— 暂存目录里有副本 ≠ 站点能读到它，两件事必须分开说。 */
  const distPapers = path.join(DIST, 'papers');
  if (!DIST_EXPLICIT) {
    console.log(
      'SKIP B12/B12b 盘上实体核对 — 未传 --dist/--dist-also（登记层断言已跑；盘上实体请带 --dist dist）'
    );
  } else if (!fs.existsSync(distPapers) && !DIST_ALSO.some((r) => fs.existsSync(path.join(r, 'papers')))) {
    console.log(`SKIP B12 副本实体核对 — ${distPapers} 不存在`);
  } else {
    const roots = [DIST, ...DIST_ALSO];
    const r = checkHostedOnDisk(ledger.hosted || [], roots, {
      exists: (p) => fs.existsSync(p),
      hashFile: (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
    });
    check('B12 台账里的已内置副本在盘上存在', r.missing.length === 0, `缺 ${r.missing.length} 份`);
    check('B13 已内置 PDF 副本的内容指纹与台账一致', r.hashBad.length === 0, `不符 ${r.hashBad.length} 份`);
    check(
      'B12b 已内置副本在发布目录里存在（站内真能下载，不只是在暂存目录）',
      r.publishMissing.length === 0,
      `发布根缺 ${r.publishMissing.length} 份${r.publishMissing.length ? '：' + r.publishMissing.slice(0, 3).join(',') : ''}`
    );
  }
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
