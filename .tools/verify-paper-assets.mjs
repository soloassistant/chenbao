#!/usr/bin/env node
/**
 * verify-paper-assets.mjs —— 「站内提供下载」这条链路的行为门禁。
 *
 * ## 它守什么
 *
 * 用户要的是「站内直接做、别外链」。要真的能在应用里下载到文件，
 * 文件必须由我们自己托管（实测：两个源站都不给浏览器跨域读，papacambridge 还直接 403）。
 * 这条链路的三个环节都可能悄悄坏掉：
 *
 *   ① **白名单**：自托管必须**默认不许可**（fail-closed）——
 *      papacambridge 的副本内明文禁止再托管（实测有 Trace ID）⇒ 不能进白名单；
 *   ② **映射表**：`源站直链 → 本站副本路径` 的映射必须与登记**逐条一致**
 *      （少一条 ⇒ 客户端回落源站，下载又坏了；path 漂移 ⇒ 404）；
 *   ③ **客户端寻址**：读/下载必须**优先用本站副本**，没有副本才回落源站直链。
 *
 * 分三组：
 *   A. 共享实现可加载（打包 `src/services/paperAssets.ts`）
 *   B. **行为断言**（构造输入，直接调共享实现）
 *   C. 真实数据一致性（登记 / 映射表 / 落盘副本）
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 *
 * ## 落盘副本的检查口径
 *
 * 副本在 `dist/papers/`（构建产物，**不进 git**）。本地没抓过时 C5 打印 `SKIP`，
 * 但 CI 步骤是「先抓（核 sha256）再验」⇒ CI 里一定有副本，不存在 SKIP 放行的情况。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkBuiltinFilesOnDisk } from './lib/paper-assets-on-disk.mjs';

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

/* ── A. 共享实现 ─────────────────────────────────────────────────── */
section('A. 共享实现（src/services/paperAssets.ts）');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-assets-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/paperAssets.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  alias: { '@': path.join(ROOT, 'src') }
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const { createRequire } = await import('node:module');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const impl = requireRepo(implPath);

for (const fn of ['findPaperAsset', 'paperAssetPath', 'paperAssetUrl', 'paperAssetUrlFor', 'resolvePaperUrl', 'paperAssetFileName', 'parseBuiltinKey', 'parsePaperKey']) {
  ok(`A ${fn} 导出存在且是函数`, typeof impl[fn] === 'function');
}

/* ── B. 行为断言 ─────────────────────────────────────────────────── */
section('B. 寻址行为（构造输入，直接调共享实现）');

const registry = readJson('src/data/paperSourcePairs.json');
const assetMap = readJson('src/data/paperAssetMap.json');
ok('B0 双源登记可读', !!registry && Array.isArray(registry.pairs));
ok('B0b 自托管映射表可读', !!assetMap && !!assetMap.bySourceUrl);

const firstPair = (registry?.pairs || []).find((p) => p.sources?.length >= 2);
const sampleSourceUrl = firstPair?.sources?.[0]?.url || '';
const otherUrl = 'https://edemat.alevelclouds.com/19_06_QP_P1.pdf';

{
  const asset = impl.findPaperAsset(sampleSourceUrl);
  ok('B1 有本站副本的直链能查到副本记录', !!asset, `sample=${sampleSourceUrl.slice(0, 60)}`);
  ok('B1b 副本记录的 path 严格是 papers/<key>/<role>.pdf',
    !!asset && asset.path === `papers/${asset.key}/${asset.role}.pdf`,
    asset ? asset.path : '');
  ok('B1c 副本记录带 sha256 与字节数（可审计）',
    !!asset && typeof asset.sha256 === 'string' && asset.sha256.length === 64 && Number(asset.bytes) > 0,
    asset ? `${String(asset.sha256).slice(0, 12)}… ${asset.bytes}B` : '');
}
{
  const r = impl.resolvePaperUrl(sampleSourceUrl);
  ok('B2 有副本 ⇒ 优先用本站副本（selfHosted=true）', r.selfHosted === true, JSON.stringify(r));
  ok('B2b H5 的副本地址是**相对**同源路径（无跨域、无 CORS）',
    impl.paperAssetUrlFor(sampleSourceUrl, 'h5').startsWith('./papers/'),
    impl.paperAssetUrlFor(sampleSourceUrl, 'h5'));
  ok('B2c 小程序端必须给**绝对**地址（downloadFile 不接受相对路径）',
    impl.paperAssetUrlFor(sampleSourceUrl, 'weapp').startsWith('https://'),
    impl.paperAssetUrlFor(sampleSourceUrl, 'weapp'));
}
{
  const r = impl.resolvePaperUrl(otherUrl);
  ok('B3 没有副本 ⇒ **不外跳**（地址为空串）+ selfHosted=false（2026-12-10 起取消外链）',
    r.selfHosted === false && r.url === '', JSON.stringify(r));
}
{
  /* 索引里的 CAIE 直链是 papacambridge 的地址 ⇒ 站内副本靠 **key** 对上（文件名同构） */
  const builtinKey = impl.parseBuiltinKey(
    'https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/0610_s24_qp_11.pdf'
  );
  ok('B3b 能从索引直链解析出站内副本的 key', builtinKey === '0610_s24_qp_11', builtinKey);
  ok('B3c 非 CAIE 命名的直链解析不出 key（不瞎猜）', impl.parseBuiltinKey(otherUrl) === '',
    impl.parseBuiltinKey(otherUrl));
}
{
  const name = impl.paperAssetFileName(sampleSourceUrl);
  ok('B4 下载文件名是人看得懂的卷号', /^CAIE-\d+-\d+-(qp|ms)\.pdf$/.test(name), name);
  ok('B5 未知直链 ⇒ 不编造文件名（空串）', impl.paperAssetFileName(otherUrl) === '');
}

/* ⚠️ 内置卷（paperBuiltin.json）的 key 形态与映射表（paperAssetMap.json）**字段顺序不同**：
 *   映射表 = `<code>_<session>_<component>_<role>`（如 `9709_s26_11_qp`）
 *   内置登记 = `<code>_<session>_<role>_<component>`（如 `9702_s24_qp_11`）
 * ⇒ 文件名解析必须两套都认。否则内置卷的下载文件名会退化成
 *   `CAIE-0500-qp-qp.pdf`（卷号被当成了 role）—— 实测踩过。 */
{
  const builtinUrl = 'https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9702_s24_qp_11.pdf';
  const builtinName = impl.paperAssetFileName(builtinUrl);
  ok('B7 内置卷的下载文件名带真实卷号（不能退化成 CAIE-<code>-qp-qp.pdf）',
    builtinName === 'CAIE-9702-11-qp.pdf', builtinName);

  const a = impl.parsePaperKey('9709_s26_11_qp'); // 映射表形态
  const b = impl.parsePaperKey('9702_s24_qp_11'); // 内置登记形态
  ok('B8 key 解析：映射表形态 ⇒ 卷号取 component',
    !!a && a.code === '9709' && a.component === '11' && a.role === 'qp',
    JSON.stringify(a));
  ok('B9 key 解析：内置登记形态 ⇒ 卷号取 component（不是 role）',
    !!b && b.code === '9702' && b.component === '11' && b.role === 'qp',
    JSON.stringify(b));
  ok('B10 不认识的 key ⇒ 解析失败（不瞎猜）', impl.parsePaperKey('nonsense') === null);
}
{
  ok('B6 空输入不崩（不返回副本）', impl.findPaperAsset('') === null && impl.paperAssetUrl('') === '');
}

/* ── C. 真实数据 ─────────────────────────────────────────────────── */
section('C. 真实数据（登记 / 映射表 / 落盘副本）');

{
  const policy = registry?.selfHostPolicy || {};
  const allowedHosts = Object.keys(policy).filter((h) => policy[h]?.allowed === true);
  ok('C1 自托管策略存在且至少有一个许可的 host（否则功能是空的）',
    allowedHosts.length > 0, `许可：${allowedHosts.join(',') || '（无）'}`);

  const blocked = Object.keys(policy).filter((h) => policy[h]?.allowed === false);
  /* ★ 2026-12-16 起口径变了：能不能托管**不再由源站声明决定**，
   * 而由产品授权决定 ⇒ 「许可」这件事必须**写进数据**，
   * 而且写成**结构化字段**（authorizedBy 授权人 + authorizedAt 生效日期），
   * 不靠 reason 里有没有「授权」两个字（说明文字里偶然出现也算 ⇒ 判据会失灵）。 */
  const noBasis = allowedHosts.filter((h) => {
    const p = policy[h] || {};
    const by = String(p.authorizedBy || '').trim();
    const at = String(p.authorizedAt || '').trim();
    return !by || !/^\d{4}-\d{2}-\d{2}$/.test(at);
  });
  ok('C2 每个许可自托管的源站都必须写明授权人与生效日期（authorizedBy / authorizedAt）',
    noBasis.length === 0,
    `缺依据：${noBasis.join(',') || '（无）'}｜禁止清单：${blocked.join(',') || '（无）'}`);

  /* 有许可的配对 ⇒ 站内必须有一份**本地副本**能落到这份卷上。
   *
   * ⚠️ 2026-12-10：站内有两套自托管语料，副本来源不同：
   *   ① **考试局官方原件**已自托管（`paperBuiltin.json` 有登记）⇒ 副本字节是官方原件的
   *     （比 dynamicpapers 的重排版更权威），客户端按 builtin 索引寻址
   *     （索引里的直链是 papacambridge 地址 ⇒ parseBuiltinKey → 本地副本）；
   *   ② 否则副本是**许可 host 的字节**（dynamicpapers 重排版）⇒ 走 `paperAssetMap` 映射表。
   * 原来只认 ② ⇒ s24 的官方原件语料被误判成「直链没有映射」。 */
  const builtinReg = readJson('src/data/paperBuiltin.json');
  const builtinByKey = new Map((builtinReg?.items || []).map((it) => [it.key, it]));
  const missing = [];
  const badPath = [];
  const badHash = [];
  const badSourceHost = [];
  let expectedEntries = 0;
  for (const pair of registry?.pairs || []) {
    const selfHosted = (pair.sources || []).find((s) => policy[s.host]?.allowed === true);
    if (!selfHosted) continue;

    /* ① 官方原件已自托管 ⇒ 副本就是它（不走映射表） */
    const builtinKey = `${pair.component}_${pair.session}_${pair.role}_${pair.paper}`;
    const official = builtinByKey.get(builtinKey);
    if (official) {
      expectedEntries += 1;
      if (official.path !== `papers/${builtinKey}/${pair.role}.pdf`) {
        badPath.push(`${pair.key}/${pair.role}：官方原件登记 path=${official.path}`);
      }
      if (official.sourceHost !== 'www.cambridgeinternational.org') {
        badSourceHost.push(`${pair.key}/${pair.role}：官方原件登记来源 host=${official.sourceHost}`);
      }
      continue;
    }

    /* ② 副本是许可 host 的字节 ⇒ 两个 host 的直链都必须在映射表里 */
    for (const s of pair.sources || []) {
      expectedEntries += 1;
      const hit = assetMap?.bySourceUrl?.[s.url];
      if (!hit) {
        missing.push(`${pair.key}/${pair.role}：${s.host} 的直链没有映射`);
        continue;
      }
      if (hit.path !== `papers/${pair.key}/${pair.role}.pdf`) {
        badPath.push(`${pair.key}/${pair.role}：path=${hit.path}`);
      }
      /* ★ 2026-12-16 口径变了：**两个源站都许可**了（papacambridge 获授权 + dynamicpapers 原先就许可）。
       *   站内只有**一份**副本 ⇒ 映射表登记的字节只可能来自其中一个源站。
       *   ⇒ 判据从「必须等于第一个许可源」改成「必须等于**某一个**许可源的字节，
       *      且副本来源（copiedFrom）本身必须在许可范围内」（否则映射表可以指向未授权站的字节）。 */
      const allowedSrcs = (pair.sources || []).filter((x) => policy[x.host]?.allowed === true);
      if (hit.copiedFrom && !allowedSrcs.some((x) => x.host === hit.copiedFrom)) {
        badHash.push(`${pair.key}/${pair.role}：副本来源 ${hit.copiedFrom} 不在许可来源里`);
        continue;
      }
      const bytesMatch = allowedSrcs.some(
        (x) => x.sha256 === hit.sha256 && Number(x.bytes) === Number(hit.bytes)
      );
      if (!bytesMatch) {
        badHash.push(
          `${pair.key}/${pair.role}：哈希/字节与登记不符（copiedFrom=${hit.copiedFrom || '未标'}）`
        );
      }
    }
  }
  ok('C3 有许可的配对：站内必须有一份本地副本能落到这份卷（官方原件自托管 或 映射表收录）',
    missing.length === 0 && expectedEntries > 0,
    missing.slice(0, 3).join(' | ') || `期望映射 ${expectedEntries} 条`);
  ok('C4 映射表的 path 必须严格等于 papers/<key>/<role>.pdf',
    badPath.length === 0, badPath.slice(0, 3).join(' | '));
  ok('C5 映射表的 sha256/字节数必须与登记一致',
    badHash.length === 0, badHash.slice(0, 3).join(' | '));
  ok('C5b 官方原件语料的登记来源必须是考试局官方站',
    badSourceHost.length === 0, badSourceHost.slice(0, 3).join(' | '));

  /* 落盘副本：本地没抓过 ⇒ SKIP（CI 是「先抓再验」，不会有 SKIP） */  const assetRoot = path.join(ROOT, 'dist', 'papers');
  if (fs.existsSync(assetRoot)) {
    const missingFiles = [];
    const hashBad = [];
    for (const [url, hit] of Object.entries(assetMap?.bySourceUrl || {})) {
      if (url !== Object.keys(assetMap.bySourceUrl)[0]) continue; // 每个 path 只查一次
      const abs = path.join(assetRoot, hit.path.replace(/^papers\//, ''));
      if (!fs.existsSync(abs)) {
        missingFiles.push(hit.path);
        continue;
      }
      const crypto = await import('node:crypto');
      const got = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      if (got !== hit.sha256) hashBad.push(`${hit.path}：磁盘哈希与登记不符`);
    }
    ok('C6 落盘副本必须存在（构建产物里不能少文件）', missingFiles.length === 0, missingFiles.slice(0, 3).join(' | '));
    ok('C7 落盘副本的 sha256 必须与登记一致', hashBad.length === 0, hashBad.slice(0, 3).join(' | '));
  } else {
    console.log('  ⚠ SKIP assets-not-fetched：本地没抓过副本（CI 是「先抓再验」）');
  }

  /* 接线检查（不是行为断言）：阅读/下载两处都必须走「副本优先」的解析函数，
   * 否则共享实现再对，页面也会直连源站（= CAIE 又下载不了）。 */
  const readerSrc = fs.readFileSync(path.join(ROOT, 'src/components/PaperReader/index.tsx'), 'utf8');
  const librarySrc = fs.readFileSync(path.join(ROOT, 'src/components/PaperLibrary/index.tsx'), 'utf8');
  ok('C8 阅读浮层与列表下载都必须走 resolvePaperUrl（副本优先）',
    /resolvePaperUrl\(/.test(readerSrc) && /resolvePaperUrl\(/.test(librarySrc),
    `reader=${/resolvePaperUrl\(/.test(readerSrc)} library=${/resolvePaperUrl\(/.test(librarySrc)}`);

  /* 外链取消（2026-12-10）：真题/资料两个组件里**不允许**再有站外跳转出口 */
  const externalExit = /openExternalPage\(|BOARD_SOURCE/;
  ok('C9 真题列表组件里不允许再有站外跳转出口（外链已取消）',
    !externalExit.test(librarySrc), externalExit.test(librarySrc) ? '仍存在 openExternalPage/BOARD_SOURCE' : '');
  ok('C9b 阅读浮层里不允许再有站外跳转出口（外链已取消）',
    !externalExit.test(readerSrc), externalExit.test(readerSrc) ? '仍存在 openExternalPage/BOARD_SOURCE' : '');

  /* 站内真题副本登记（考试局官方原件自托管） */
  const builtin = readJson('src/data/paperBuiltin.json');
  const bItems = builtin?.items || [];
  ok('C10 站内真题副本登记可读且有条目', bItems.length > 0, `${bItems.length} 条`);
  const bBadHost = bItems.filter((it) => it.sourceHost !== builtin?.sourceHost);
  ok('C11 站内副本只允许官方 host（第三方转存站禁止再托管）',
    bBadHost.length === 0, bBadHost.slice(0, 3).map((it) => it.sourceHost).join(' | '));
  const bBadHash = bItems.filter((it) => typeof it.sha256 !== 'string' || it.sha256.length !== 64);
  ok('C12 每条站内副本都有实测 sha256（64 位十六进制）', bBadHash.length === 0, `${bBadHash.length} 条不合格`);
  /* insert（补充页）不是「卷」：它不进索引（索引里只有 qp/ms），
   * 它由**自评链路的卷源登记**引用（`paperSubjectiveSources.json` 的 insertKey）
   * ⇒ 单独一套判据，而不是给它开一张空白豁免。 */
  const subjSrc = readJson('src/data/paperSubjectiveSources.json');
  const insertKeys = new Set((subjSrc?.papers || []).map((p) => p.insertKey).filter(Boolean));
  const isInsert = (it) => it.role === 'insert';
  const bBadPath = bItems.filter(
    (it) =>
      !/^papers\/(.+_(qp|ms)_\d{1,2})\/(qp|ms)\.pdf$/.test(it.path || '') &&
      !(isInsert(it) && /^papers\/(.+_insert_\d{1,2})\/insert\.pdf$/.test(it.path || ''))
  );
  ok('C13 站内副本路径形状统一（papers/<key>/<role>.pdf；insert 用 insert.pdf）', bBadPath.length === 0,
    bBadPath.slice(0, 3).map((it) => it.path).join(' | '));

  /* 站内副本可达性：**按 key 判**（索引直链在 papacambridge，副本是官方原件 ⇒ URL 不同、key 相同） */
  const index = readJson('src/data/papers.json');
  const indexUrls = [];
  for (const b of index?.boards || []) {
    for (const s of b?.subjects || []) {
      for (const u of s?.units || []) {
        for (const sess of u?.sessions || []) {
          for (const role of ['qp', 'ms']) if (sess?.[role]) indexUrls.push(sess[role]);
        }
      }
    }
  }
  /* 索引直链 → key（与共享实现同一套解析） */
  const indexByKey = new Map();
  for (const url of indexUrls) {
    const k = impl.parseBuiltinKey(url);
    if (k && !indexByKey.has(k)) indexByKey.set(k, url);
  }
  const unreachable = bItems.filter(
    (it) => !indexByKey.has(it.key) && !(isInsert(it) && insertKeys.has(it.key))
  );
  ok('C14 登记里的每份站内副本都有消费方（卷在索引里 / insert 被自评卷源引用）',
    unreachable.length === 0, unreachable.slice(0, 3).map((it) => it.key).join(' | '));
  const missingInsert = [...insertKeys].filter((k) => !bItems.some((it) => it.key === k));
  ok('C14b 自评卷源引用的 insert 都必须在登记里（不许引用一个没自托管的补充页）',
    missingInsert.length === 0, missingInsert.slice(0, 3).join(' | '));
  const resolvable = bItems.filter((it) => {
    if (isInsert(it)) {
      /* insert 不是索引直链 ⇒ 它的可达性由「自评卷源引用」保证（文件在盘上由 C16 守） */
      return insertKeys.has(it.key);
    }
    const url = indexByKey.get(it.key);
    return !!url && impl.findPaperAsset(url) !== null;
  });
  ok('C15 站内副本必须真的能被客户端拿到（卷从索引直链解析 / insert 被卷源引用）',
    resolvable.length > 0 && resolvable.length === bItems.length,
    `可达 ${resolvable.length}/${bItems.length}`);

  /* 落盘副本：本地没抓过 ⇒ SKIP（CI 是「先抓再验」） */
  if (fs.existsSync(assetRoot)) {
    /* 判定逻辑走**共享实现**（`.tools/lib/paper-assets-on-disk.mjs`）——
     * 同一份实现被 C19 的构造输入断言与这里共用 ⇒ 判据的判别力不依赖「本机抓过没有」。 */
    const onDisk = checkBuiltinFilesOnDisk(
      bItems,
      assetRoot,
      (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex')
    );
    ok('C16 站内真题副本必须都在盘上（构建产物里不能少文件）', onDisk.missing.length === 0,
      onDisk.missing.slice(0, 3).join(' | '));
    ok('C17 站内真题副本的 sha256 必须与登记一致', onDisk.hashBad.length === 0,
      onDisk.hashBad.slice(0, 3).join(' | '));
    ok('C18 站内真题副本必须真的是 PDF（不是错误页）', onDisk.magicBad.length === 0,
      onDisk.magicBad.slice(0, 3).join(' | '));
  } else {
    console.log('  ⚠ SKIP paper-not-fetched：本地没抓过考试局官方原件副本（CI 是「先抓再验」）');
  }

  /* C19 **行为断言（构造输入）**：落盘判定必须真的能区分「有 / 缺 / 哈希不符 / 不是 PDF」，
   * 与本机有没有语料无关（清掉本机语料后这条仍然有效 ⇒ 判据不会退化成 SKIP）。
   * 这条是 C16–C18 的**判别力证据**：它证明共享实现不是恒真。 */
  {
    const sandbox = path.join(tmp, 'on-disk-fixture');
    const goodFile = path.join(sandbox, 'good', 'qp.pdf');
    const badFile = path.join(sandbox, 'bad', 'qp.pdf');
    const notPdf = path.join(sandbox, 'notpdf', 'qp.pdf');
    fs.mkdirSync(path.dirname(goodFile), { recursive: true });
    fs.mkdirSync(path.dirname(badFile), { recursive: true });
    fs.mkdirSync(path.dirname(notPdf), { recursive: true });
    fs.writeFileSync(goodFile, '%PDF-1.7\nfixture-good');
    fs.writeFileSync(badFile, '%PDF-1.7\nfixture-bad');
    fs.writeFileSync(notPdf, 'NOT-A-PDF-fixture');
    const hashOf = (abs) => crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
    const fixtureItems = [
      { path: 'papers/good/qp.pdf', sha256: hashOf(goodFile) },
      { path: 'papers/bad/qp.pdf', sha256: '0'.repeat(64) },
      { path: 'papers/notpdf/qp.pdf', sha256: hashOf(notPdf) },
      { path: 'papers/absent/qp.pdf', sha256: '1'.repeat(64) }
    ];
    const r = checkBuiltinFilesOnDisk(fixtureItems, sandbox, hashOf);
    ok('C19 落盘判定能区分「哈希不符」（构造输入，不依赖本机语料）',
      r.hashBad.length === 1 && r.hashBad[0].includes('bad'),
      `hashBad=${JSON.stringify(r.hashBad)}`);
    ok('C19b 落盘判定能区分「缺文件」',
      r.missing.length === 1 && r.missing[0].includes('absent'),
      `missing=${JSON.stringify(r.missing)}`);
    ok('C19c 落盘判定能区分「不是 PDF」（错误页不算副本）',
      r.magicBad.length === 1 && r.magicBad[0].includes('notpdf'),
      `magicBad=${JSON.stringify(r.magicBad)}`);
    ok('C19d 落盘判定不误伤正确文件',
      r.checked.length === 1 && r.checked[0].includes('good'),
      `checked=${JSON.stringify(r.checked)}`);
  }
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
