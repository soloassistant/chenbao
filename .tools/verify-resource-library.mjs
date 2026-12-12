#!/usr/bin/env node
/**
 * verify-resource-library.mjs —— 「图书库」这条链路的行为门禁。
 *
 * ## 它守什么
 *
 * 图书库 = 教材性质资料（考试大纲 / 大纲更新 / 等级描述 / 考官报告 / 教学说明 / 通知）的
 * **站内自托管副本**。这条链路的每一环都可能悄悄坏掉：
 *
 *   ① **白名单**：只允许考试局官方 host（第三方转存站不在授权口径内）⇒ 默认不许可；
 *   ② **角色闭集**：只收闭集内的资料角色（试卷/评分标准/样卷属于真题，不能混进来）；
 *   ③ **体积上限**：单份与总体积都有上限（站点会被撑爆）；
 *   ④ **登记与副本一致**：sha256 / 字节数 / 路径三者必须对得上；
 *   ⑤ **客户端寻址**：读/下载**优先用本站副本**，没有副本才回落源站直链。
 *
 * 分三组：
 *   A. 共享实现可加载（打包 `src/services/resourceLibrary.ts`）
 *   B. **行为断言**（构造输入，直接调共享实现）
 *   C. 真实数据一致性（计划 / 登记 / 落盘副本）
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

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
section('A. 共享实现（src/services/resourceLibrary.ts）');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-resource-library-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/resourceLibrary.ts')],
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

for (const fn of [
  'findResourceAsset',
  'resourceAssetPath',
  'resourceAssetUrl',
  'resourceAssetUrlFor',
  'resolveResourceUrl',
  'resourceFileName',
  'resourceItemsForSubject',
  'resourceHostAllowed',
  'resourceRoleAllowed',
  'resourceWithinFileCap',
  'libraryTotalBytes',
  'libraryWithinTotalCap'
]) {
  ok(`A ${fn} 导出存在且是函数`, typeof impl[fn] === 'function');
}

/* ── B. 行为断言 ─────────────────────────────────────────────────── */
section('B. 行为断言（构造输入，直接调共享实现）');

const registry = readJson('src/data/resourceLibrary.json');
const plan = readJson('src/data/resourceLibraryPlan.json');
ok('B0 登记可读且有条目', !!registry && Array.isArray(registry.items) && registry.items.length > 0,
  registry ? `${(registry.items || []).length} 条` : '读不到');
ok('B0b 计划可读且有条目', !!plan && Array.isArray(plan.rows) && plan.rows.length > 0,
  plan ? `${(plan.rows || []).length} 条` : '读不到');

const sample = (registry?.items || [])[0] || null;
const sampleUrl = sample ? sample.url : '';
const unknownUrl = 'https://example.com/not-in-library.pdf';

if (sample) {
  const asset = impl.findResourceAsset(sampleUrl);
  ok('B1 有副本的直链能查到副本记录', !!asset, `sample=${sampleUrl.slice(0, 70)}`);
  ok('B1b 副本记录的 path 严格是 library/<role>/<file>.pdf',
    !!asset && /^library\/[a-z-]+\/.+\.pdf$/.test(asset.path), asset ? asset.path : '');
  ok('B1c 副本记录带 sha256 与字节数（可审计）',
    !!asset && typeof asset.sha256 === 'string' && asset.sha256.length === 64 && Number(asset.bytes) > 0,
    asset ? `${String(asset.sha256).slice(0, 12)}… ${asset.bytes}B` : '');

  const r = impl.resolveResourceUrl(sampleUrl);
  ok('B2 有副本 ⇒ 优先用本站副本（selfHosted=true）', r.selfHosted === true, JSON.stringify(r));
  ok('B2b H5 的副本地址是**相对**同源路径（无跨域、无 CORS）',
    impl.resourceAssetUrlFor(sampleUrl, 'h5').startsWith('./library/'), impl.resourceAssetUrlFor(sampleUrl, 'h5'));
  ok('B2c 小程序端必须给**绝对**地址（downloadFile 不接受相对路径）',
    impl.resourceAssetUrlFor(sampleUrl, 'weapp').startsWith('https://'), impl.resourceAssetUrlFor(sampleUrl, 'weapp'));

  const name = impl.resourceFileName(sampleUrl);
  ok('B3 下载文件名是人看得懂的科目码 + 角色', /^CAIE-\d{4}-[a-z-]+\.pdf$/.test(name), name);
  ok('B3b 未知直链 ⇒ 不编造文件名（空串）', impl.resourceFileName(unknownUrl) === '');
} else {
  ok('B1/B2/B3 需要至少一条登记', false, '登记为空');
}

{
  const r = impl.resolveResourceUrl(unknownUrl);
  ok('B4 没有副本 ⇒ 回落源站直链，且如实标记 selfHosted=false',
    r.selfHosted === false && r.url === unknownUrl, JSON.stringify(r));
  ok('B4b 空输入不崩（不返回副本）', impl.findResourceAsset('') === null && impl.resourceAssetUrl('') === '');
}

{
  const cap = Number(impl.RESOURCE_POLICY?.maxFileBytes || 0);
  ok('B5 单份体积上限有值（>0）', cap > 0, `${cap}`);
  ok('B5b 体积上限判定：刚好等于上限算通过', impl.resourceWithinFileCap(cap) === true, `${cap}B`);
  ok('B5c 体积上限判定：超上限不通过', impl.resourceWithinFileCap(cap + 1) === false, `${cap + 1}B`);
  ok('B5d 体积上限判定：0 字节不通过（占位文件不算数）', impl.resourceWithinFileCap(0) === false);
  ok('B5e 图书库总体积在总上限之内', impl.libraryWithinTotalCap() === true,
    `${impl.libraryTotalBytes()}B / 上限 ${impl.RESOURCE_POLICY?.maxTotalBytes}B`);
  const totalCap = Number(impl.RESOURCE_POLICY?.maxTotalBytes || 0);
  ok('B5f 总体积上限判定：刚好等于上限算通过', impl.libraryWithinTotalCap(totalCap) === true, `${totalCap}B`);
  ok('B5g 总体积上限判定：超上限不通过（构造输入 ⇒ 抓得住「恒真」变异）',
    impl.libraryWithinTotalCap(totalCap + 1) === false, `${totalCap + 1}B`);
}

{
  const host = impl.RESOURCE_POLICY?.host || '';
  ok('B6 白名单只认登记里的官方 host', impl.resourceHostAllowed(host) === true, host);
  ok('B6b 第三方转存站一律不许可（fail-closed）',
    impl.resourceHostAllowed('pastpapers.papacambridge.com') === false &&
      impl.resourceHostAllowed('dynamicpapers.com') === false);
  ok('B6c 空 host 不许可', impl.resourceHostAllowed('') === false);
}

{
  const roles = impl.RESOURCE_POLICY?.includedRoles || [];
  ok('B7 角色闭集非空', roles.length > 0, roles.join(','));
  ok('B7b 闭集内的角色被允许', impl.resourceRoleAllowed(roles[0]) === true, roles[0]);
  ok('B7c 闭集外的角色（试卷本体）不被允许',
    impl.resourceRoleAllowed('question-paper') === false && impl.resourceRoleAllowed('mark-scheme') === false);
  ok('B7d 未知角色不被允许', impl.resourceRoleAllowed('whatever') === false);
}

{
  const items = impl.resourceItemsForSubject('');
  ok('B8 空科目 id ⇒ 空列表（不返回全量）', Array.isArray(items) && items.length === 0);
  const firstSubject = (registry?.items || [])[0]?.subjectId || '';
  const forSubject = impl.resourceItemsForSubject(firstSubject);
  ok('B8b 按科目能查到资料，且都在角色闭集内',
    forSubject.length > 0 && forSubject.every((it) => impl.resourceRoleAllowed(it.role)),
    `${firstSubject}: ${forSubject.length} 条`);
}

/* ── C. 真实数据 ─────────────────────────────────────────────────── */
section('C. 真实数据（计划 / 登记 / 落盘副本）');

{
  const policy = registry?.policy || {};
  ok('C1 登记里带策略（host / 角色闭集 / 两个体积上限）',
    !!policy.host && Array.isArray(policy.includedRoles) && Number(policy.maxFileBytes) > 0 && Number(policy.maxTotalBytes) > 0,
    JSON.stringify(policy));

  const items = registry?.items || [];
  const planRows = plan?.rows || [];

  const missingFromReg = planRows.filter((r) => !items.some((it) => it.url === r.url));
  ok('C2 计划里的每一条都必须在登记里（不能悄悄少一条）',
    missingFromReg.length === 0, missingFromReg.slice(0, 3).map((r) => r.url).join(' | '));

  const extraInReg = items.filter((it) => !planRows.some((r) => r.url === it.url));
  ok('C3 登记里不许有计划外的条目（多一条 = 有人手塞）',
    extraInReg.length === 0, extraInReg.slice(0, 3).map((it) => it.url).join(' | '));

  const badHost = items.filter((it) => !impl.resourceHostAllowed(it.sourceHost));
  ok('C4 登记里每条的来源都在白名单内（官方原件）',
    badHost.length === 0, badHost.slice(0, 3).map((it) => `${it.code}:${it.sourceHost}`).join(' | '));

  const badRole = items.filter((it) => !impl.resourceRoleAllowed(it.role));
  ok('C5 登记里每条的角色都在闭集内（试卷/评分标准不许混进来）',
    badRole.length === 0, badRole.slice(0, 3).map((it) => `${it.code}:${it.role}`).join(' | '));

  const tooBig = items.filter((it) => !impl.resourceWithinFileCap(it.bytes));
  ok('C6 单份体积都在上限之内', tooBig.length === 0, tooBig.slice(0, 3).map((it) => `${it.code}:${it.bytes}`).join(' | '));
  ok('C6b 总体积在总上限之内', impl.libraryWithinTotalCap() === true,
    `${(impl.libraryTotalBytes() / 1048576).toFixed(1)} MB / 上限 ${(Number(policy.maxTotalBytes || 0) / 1048576).toFixed(0)} MB`);

  const badPath = items.filter((it) => !/^library\/[a-z-]+\/.+\.pdf$/.test(it.path));
  ok('C7 登记里的副本路径形状统一（library/<role>/<file>.pdf）',
    badPath.length === 0, badPath.slice(0, 3).map((it) => it.path).join(' | '));

  const badHash = items.filter((it) => typeof it.sha256 !== 'string' || it.sha256.length !== 64);
  ok('C8 登记里每条都有实测 sha256（64 位十六进制）', badHash.length === 0, badHash.length + ' 条不合格');

  /* 落盘副本：本地没抓过 ⇒ SKIP（CI 是「先抓再验」，不会有 SKIP） */
  const assetRoot = path.join(ROOT, 'dist', 'library');
  if (fs.existsSync(assetRoot)) {
    const missingFiles = [];
    const hashBad = [];
    const magicBad = [];
    for (const it of items) {
      const abs = path.join(ROOT, 'dist', it.path);
      if (!fs.existsSync(abs)) {
        missingFiles.push(it.path);
        continue;
      }
      const buf = fs.readFileSync(abs);
      const got = crypto.createHash('sha256').update(buf).digest('hex');
      if (got !== it.sha256) hashBad.push(`${it.path}：磁盘哈希与登记不符`);
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') magicBad.push(`${it.path}：不是 PDF`);
    }
    ok('C9 落盘副本必须存在（构建产物里不能少文件）', missingFiles.length === 0, missingFiles.slice(0, 3).join(' | '));
    ok('C10 落盘副本的 sha256 必须与登记一致', hashBad.length === 0, hashBad.slice(0, 3).join(' | '));
    ok('C11 落盘副本必须真的是 PDF（不是错误页）', magicBad.length === 0, magicBad.slice(0, 3).join(' | '));
  } else {
    console.log('  ⚠ SKIP library-not-fetched：本地没抓过图书库副本（CI 是「先抓再验」）');
  }

  /* 接线检查（不是行为断言）：界面必须走「副本优先」的解析函数，
   * 否则共享实现再对，页面也会直连源站（= 官方站不给 ACAO ⇒ 下载不了）。 */
  const librarySrc = fs.readFileSync(path.join(ROOT, 'src/components/PaperLibrary/index.tsx'), 'utf8');
  ok('C12 真题列表组件必须接上图书库（走 resolveResourceUrl）',
    /resolveResourceUrl\(/.test(librarySrc), `resolveResourceUrl=${/resolveResourceUrl\(/.test(librarySrc)}`);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
