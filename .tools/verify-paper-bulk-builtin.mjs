#!/usr/bin/env node
/**
 * verify-paper-bulk-builtin.mjs —— 「索引外链批量自托管登记」（`paperBuiltinBulk.json`）的门禁。
 *
 * ## 守什么
 *
 * 2026-12-16 起按产品授权，把真题索引里的 CAIE 外链（papacambridge）批量自托管到站内。
 * 这批登记是**新增的一条自托管链路**，它的失败症状极安静：
 *   · 登记里的 key 与客户端推导不一致 ⇒ 界面点「阅读」得到 404；
 *   · 登记与盘上实体脱节（文件不在 / 哈希不符）⇒ 界面说「站内副本」但下载 404；
 *   · 抓取器白名单被放开 ⇒ 悄悄抓了未授权的站，来源事实被抹掉。
 *
 * ## 判定逻辑只有一份（AGENTS.md 规则 18）
 *
 * · 白名单算法、key 推导、登记完整性判定：`.tools/lib/paper-bulk-registry.mjs`（共享纯函数）；
 * · 客户端寻址：`src/services/paperAssets.ts` 的 `findPaperAsset()` / `parseBuiltinKey()`
 *   （本门禁用 esbuild 胶水**直接调用客户端实现**，不许另写一份）。
 *
 * ⇒ 门禁与产品必然说同一句话。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-bulk-builtin.mjs                 # 登记层（零网络，CI 可跑）
 *   node .tools/verify-paper-bulk-builtin.mjs --dist dist     # 追加盘上实体核对（发布前跑）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';
import {
  allowedHostsFromPolicy,
  bulkKeyOf,
  validateBulkRegistry,
  expectedBulkPath,
  findShadowedBulkItems,
  checkBulkCopiesOnDisk
} from './lib/paper-bulk-registry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = arg('dist', null) ? path.resolve(ROOT, String(arg('dist'))) : null;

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

const BULK_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltinBulk.json');
const PAIRS_FILE = path.join(ROOT, 'src', 'data', 'paperSourcePairs.json');
const BUILTIN_FILE = path.join(ROOT, 'src', 'data', 'paperBuiltin.json');

/* ── A 组：构造输入断言共享纯函数的判别力（与本机有没有语料无关） ──── */

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-bulk-gate-'));
const hashOf = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
const mkItem = (over) =>
  Object.assign(
    {
      key: '0500_s24_qp_11',
      role: 'qp',
      url: 'https://pastpapers.papacambridge.com/0500_s24_qp_11.pdf',
      path: 'papers/0500_s24_qp_11/qp.pdf',
      bytes: 9,
      sha256: '',
      sourceHost: 'pastpapers.papacambridge.com'
    },
    over
  );

/**
 * 造一个夹具目录：`root/papers/<key>/<role>.pdf`，并把**实测** sha256/字节数写回登记。
 *
 * ⚠ 登记的 sha256/bytes 必须来自**实际写盘的内容**，否则门禁自己先把「哈希不符」判红，
 *   后面的断言（体积、文件头）就永远走不到 ⇒ 夹具本身就是被测系统的一部分。
 */
function buildFixture(items, opts = {}) {
  const root = path.join(tmpRoot, 'fixture-' + Math.random().toString(36).slice(2));
  for (const it of items) {
    const abs = path.join(root, 'papers', it.key, `${it.role}.pdf`);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const body = opts.body
      ? Buffer.from(opts.body, 'latin1')
      : Buffer.from('%PDF-' + 'x'.repeat(Math.max(0, it.bytes - 5)), 'latin1');
    fs.writeFileSync(abs, body);
    it.sha256 = crypto.createHash('sha256').update(body).digest('hex');
    it.bytes = body.length;
  }
  return root;
}

const allowed = new Set(['pastpapers.papacambridge.com']);
/**
 * `outRoot` 语义 = **产物根**（如 `dist`）；副本根由共享纯函数自己拼成 `<outRoot>/papers`。
 *
 * ⚠ 2026-12-17 实测踩过：这里曾把 `dist/papers` 当产物根传进来，纯函数内部再拼一层
 *   `papers/` ⇒ 实际查 `dist/papers/papers/` ⇒ 7693 份副本全判「不在盘上」。
 *   现在根解析只有共享纯函数一份，本地 wrapper 不许再拼 `papers`。
 */
const validate = (items, outRoot, allowedHosts = allowed) =>
  validateBulkRegistry(items, {
    outRoot,
    hashFile: hashOf,
    statFile: (abs) => fs.statSync(abs).size,
    allowedHosts
  });

{
  const items = [mkItem({})];
  const root = buildFixture(items);
  const r = validate(items, root);
  const clean =
    r.dupKeys.length === 0 &&
    r.badKey.length === 0 &&
    r.badHost.length === 0 &&
    r.badPath.length === 0 &&
    r.bytesBad.length === 0 &&
    r.missing.length === 0 &&
    r.hashBad.length === 0 &&
    r.magicBad.length === 0;
  check('A1 合法登记不报任何问题', clean, JSON.stringify({ total: r.total, checked: r.checked.length }));
}
{
  const items = [mkItem({}), mkItem({})];
  const root = buildFixture(items);
  const r = validate(items, root);
  check('A2 重复 key 被报出', r.dupKeys.length === 1, `dupKeys=${JSON.stringify(r.dupKeys)}`);
}
{
  const items = [mkItem({ key: '0500_s24_qp_99' })];
  const root = buildFixture(items);
  const r = validate(items, root);
  check('A3 key 与 URL 反推不一致被报出', r.badKey.length === 1, `badKey=${JSON.stringify(r.badKey)}`);
}
{
  const items = [mkItem({})];
  const root = buildFixture(items);
  const r = validate(items, root, new Set());
  check('A4 源站不在许可白名单被报出', r.badHost.length === 1, `badHost=${JSON.stringify(r.badHost)}`);
}
{
  const items = [mkItem({ path: 'papers/0500_s24_qp_11/question.pdf' })];
  const root = buildFixture(items);
  const r = validate(items, root);
  check('A5 站内路径不符合约定被报出', r.badPath.length === 1, `badPath=${JSON.stringify(r.badPath)}`);
}
{
  const items = [mkItem({})];
  const root = buildFixture(items);
  /* 登记的字节数改成与盘上不符（内容不变 ⇒ 哈希仍对得上，只暴露体积口径） */
  items[0].bytes = 999999;
  const r = validate(items, root);
  check('A6 登记字节数与盘上不符被报出', r.bytesBad.length === 1, `bytesBad=${JSON.stringify(r.bytesBad)}`);
}
{
  const items = [mkItem({})];
  const root = buildFixture(items);
  fs.rmSync(path.join(root, 'papers', '0500_s24_qp_11', 'qp.pdf'));
  const r = validate(items, root);
  check('A7 副本文件缺失被报出', r.missing.length === 1, `missing=${JSON.stringify(r.missing)}`);
}
{
  const items = [mkItem({})];
  const root = buildFixture(items);
  fs.writeFileSync(path.join(root, 'papers', '0500_s24_qp_11', 'qp.pdf'), '%PDF-tampered');
  const r = validate(items, root);
  check('A8 副本内容被篡改（哈希不符）被报出', r.hashBad.length === 1, `hashBad=${JSON.stringify(r.hashBad)}`);
}
{
  /* 内容不是 PDF（错误页），但哈希与登记**一致** ⇒ 只该被「文件头」判红 */
  const items = [mkItem({})];
  const root = buildFixture(items, { body: '<html>404</html>' });
  const r = validate(items, root);
  check('A9 副本不是 PDF（错误页）被报出', r.magicBad.length === 1, `magicBad=${JSON.stringify(r.magicBad)}`);
}
{
  /* 「被别的登记覆盖」的识别必须**自己就有判别力**：
   * 真实数据里此刻没有重复条目 ⇒ 只靠 B15 的话，判据在干净态永远通过（变异打不红）。 */
  const items = [mkItem({})];
  const bySourceUrl = { [items[0].url]: { path: 'papers/9709_s26_11_qp/qp.pdf' } };
  const shadowed = findShadowedBulkItems(items, bySourceUrl);
  check('A10 被别的登记覆盖的条目被识别出来', shadowed.length === 1, `shadowed=${shadowed.length}`);
}
{
  /* 反面：没被覆盖的条目不许被误报 */
  const items = [mkItem({})];
  const shadowed = findShadowedBulkItems(items, { 'https://other/x.pdf': {} });
  check('A11 未被覆盖的条目不被误报', shadowed.length === 0, `shadowed=${shadowed.length}`);
}
{
  /* 「盘上副本核对」这条链路（根解析 + 文件存在 + 哈希 + 体积 + 文件头）必须自己就有判别力。
   * 用**构造夹具**走与真实盘上核对**同一条**入口（`checkBulkCopiesOnDisk`），
   * 于是「副本根多拼一层 papers/」这类错误会被这条断言打红，而不是等真实语料来暴露。 */
  const items = [mkItem({})];
  const root = buildFixture(items);
  const c = checkBulkCopiesOnDisk(items, root, {
    hashFile: hashOf,
    statFile: (abs) => fs.statSync(abs).size,
    allowedHosts: allowed
  });
  const r = c.result;
  const clean =
    !c.skipped &&
    r &&
    r.missing.length === 0 &&
    r.hashBad.length === 0 &&
    r.bytesBad.length === 0 &&
    r.magicBad.length === 0;
  check('A12 盘上副本核对（构造夹具）全项通过', clean, `skipped=${c.skipped} copyRoot=${c.copyRoot}`);
}
{
  /* 反面：把**副本根**当产物根传进来（历史 B11 红项的根因）⇒ 必须被判成「查不到」，
   * 不许静默通过。 */
  const items = [mkItem({})];
  const root = buildFixture(items);
  const c = checkBulkCopiesOnDisk(items, path.join(root, 'papers'), {
    hashFile: hashOf,
    statFile: (abs) => fs.statSync(abs).size,
    allowedHosts: allowed
  });
  const detected = c.skipped || (c.result && c.result.missing.length === items.length);
  check('A13 产物根传错时必须判出「查不到」而不是静默通过', detected, `skipped=${c.skipped} copyRoot=${c.copyRoot}`);
}

/* ── B 组：真实登记 ────────────────────────────────────────────────── */

if (!fs.existsSync(BULK_FILE)) {
  check('B1 批量登记文件存在', false, BULK_FILE);
} else {
  check('B1 批量登记文件存在', true, path.relative(ROOT, BULK_FILE));
  const bulk = readJson(BULK_FILE);
  const items = Array.isArray(bulk.items) ? bulk.items : [];

  check('B2 登记形状正确（version + items 数组）', bulk.version === 1 && Array.isArray(bulk.items), `items=${items.length}`);
  check('B3 登记非空（空登记 = 什么都没内置）', items.length > 0, `items=${items.length}`);

  const pairs = readJson(PAIRS_FILE);
  const policy = pairs.selfHostPolicy || {};
  const allowedHosts = allowedHostsFromPolicy(policy);

  const paperAssets = await loadTsImpl('src/services/paperAssets.ts');

  /* B4 客户端寻址层能命中每一条（界面点得开） */
  const missAddr = items.filter((it) => {
    const a = paperAssets.findPaperAsset(it.url);
    return !a || a.path !== it.path || Number(a.bytes) !== Number(it.bytes);
  });
  check('B4 客户端寻址层能命中每条登记', missAddr.length === 0, `寻址不到 ${missAddr.length} 条`);

  /* B5 客户端自己的 key 推导与登记一致（两套推导不许漂移） */
  const keyDrift = items.filter((it) => paperAssets.parseBuiltinKey(it.url) !== it.key);
  check('B5 客户端 parseBuiltinKey 与登记 key 一致', keyDrift.length === 0, `漂移 ${keyDrift.length} 条`);

  /* B6 共享纯函数推导的 key 与登记一致 */
  const libDrift = items.filter((it) => bulkKeyOf(it.url) !== it.key);
  check('B6 共享纯函数 bulkKeyOf 与登记 key 一致', libDrift.length === 0, `漂移 ${libDrift.length} 条`);

  /* B7 源站都在许可白名单内（默认不许可） */
  const offPolicy = items.filter((it) => !allowedHosts.has(new URL(it.url).host));
  check('B7 每条登记的源站都在许可白名单内', offPolicy.length === 0, `越界 ${offPolicy.length} 条`);

  /* B8 路径约定 */
  const badPath = items.filter((it) => String(it.path || '') !== expectedBulkPath(it));
  check('B8 每条登记的站内路径符合约定', badPath.length === 0, `越界 ${badPath.length} 条`);

  /* B9 key 不重复 */
  const seen = new Set();
  let dup = 0;
  for (const it of items) {
    if (seen.has(it.key)) dup += 1;
    else seen.add(it.key);
  }
  check('B9 登记 key 不重复', dup === 0, `重复 ${dup} 条`);

  /* B10 与官方原件登记（paperBuiltin.json）不抢同一个 key */
  const official = readJson(BUILTIN_FILE);
  const officialKeys = new Set((official.items || []).map((it) => it.key));
  const clash = items.filter((it) => officialKeys.has(it.key));
  check('B10 与官方原件登记不抢同一个 key', clash.length === 0, `冲突 ${clash.length} 条`);

  /* B15 同一份内容不许登记两次：源 URL 已被双源登记（paperAssetMap）覆盖时，
   *     批量登记就是重复副本（客户端会走另一套登记，批量这份永远不会被读到）。 */
  const assetMap = readJson(path.join(ROOT, 'src', 'data', 'paperAssetMap.json'));
  const bySourceUrl = assetMap.bySourceUrl || {};
  const shadowed = findShadowedBulkItems(items, bySourceUrl);
  check('B15 批量登记的源 URL 未被双源登记重复覆盖', shadowed.length === 0, `重复 ${shadowed.length} 条：${shadowed.slice(0, 3).map((x) => x.key).join(',')}`);

  /* B11 盘上实体（--dist 时） */
  if (!DIST) {
    console.log('SKIP B11 盘上实体核对 — 未传 --dist（CI 跑登记层；发布前请加 --dist dist）');
  } else {
    const c = checkBulkCopiesOnDisk(items, DIST, {
      hashFile: hashOf,
      statFile: (abs) => fs.statSync(abs).size,
      allowedHosts
    });
    if (c.skipped) {
      console.log(`SKIP B11 盘上实体核对 — ${c.copyRoot} 不存在`);
    } else {
      const r = c.result;
      check('B11 副本文件全部在盘上', r.missing.length === 0, `缺 ${r.missing.length} 份`);
      check('B12 副本内容指纹与登记一致', r.hashBad.length === 0, `不符 ${r.hashBad.length} 份`);
      check('B13 副本字节数与登记一致', r.bytesBad.length === 0, `不符 ${r.bytesBad.length} 份`);
      check('B14 副本都是真 PDF（不是错误页）', r.magicBad.length === 0, `非 PDF ${r.magicBad.length} 份`);
    }
  }
}

/* ── C 组：抓取器的 fail-closed 契约 ───────────────────────────────── */

{
  const emptyPolicy = path.join(tmpRoot, 'empty-policy.json');
  fs.writeFileSync(emptyPolicy, JSON.stringify({ selfHostPolicy: {} }), 'utf8');
  const tmpOut = path.join(tmpRoot, 'out-empty');
  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, '.tools', 'fetch-paper-builtin-caie-bulk.mjs'), '--out', tmpOut, '--policy', emptyPolicy, '--dry-run'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  check(
    'C1 白名单为空时抓取器必须非 0 退出（fail-closed，不许抓全网）',
    r.status !== 0,
    `exit=${r.status}`
  );
}
{
  const tmpOut = path.join(tmpRoot, 'out-real');
  const r = spawnSync(
    process.execPath,
    [path.join(ROOT, '.tools', 'fetch-paper-builtin-caie-bulk.mjs'), '--out', tmpOut, '--dry-run'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  check('C2 当前白名单下抓取器 dry-run 必须退出 0', r.status === 0, `exit=${r.status} ${(r.stderr || '').slice(0, 120)}`);
}
{
  /* 白名单里的每个 host 都必须有**结构化**授权依据（授权人 + 生效日期）。
   * ⚠ 不查 reason 里有没有「授权」两个字：说明文字里偶然出现也会让判据失灵。 */
  const pairs = readJson(PAIRS_FILE);
  const policy = pairs.selfHostPolicy || {};
  const allowedHosts = allowedHostsFromPolicy(policy);
  const noBasis = [...allowedHosts].filter((h) => {
    const p = policy[h] || {};
    const by = String(p.authorizedBy || '').trim();
    const at = String(p.authorizedAt || '').trim();
    return !by || !/^\d{4}-\d{2}-\d{2}$/.test(at);
  });
  check('C3 白名单里每个 host 都写明了授权人与生效日期', noBasis.length === 0, `缺依据 ${noBasis.length} 个：${noBasis.join(',')}`);
}

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch {
  /* 临时目录清不掉不算失败 */
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
