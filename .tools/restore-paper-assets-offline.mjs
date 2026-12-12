#!/usr/bin/env node
/**
 * restore-paper-assets-offline.mjs —— **源站不可达时**离线恢复自托管副本 + 重建 manifest。
 *
 * ## 什么时候用（2026-12-08 实测触发）
 *
 *   H5 重建（Taro）**先清空 `dist`** ⇒ 站内自托管的真题副本被一起冲掉
 *   ⇒ `verify:paper-assets` 的断言数从 26 掉到 24（少的 2 条就是缺失的副本）。
 *   紧接着重跑 `fetch-paper-assets.mjs` 想补回来，却发现**源站连不上了**：
 *   `UND_ERR_CONNECT_TIMEOUT`（连 example.com 也一样 ⇒ 本机出网问题，不是源站挂了）。
 *   ⇒ 副本补不回来 ⇒ 资产门禁一直红。
 *
 * ## 它怎么做（字节级等价，不是「凑数」）
 *
 * 1. 只认 **sha256 与 `src/data/paperSourcePairs.json` 登记完全一致**的本地原件
 *    （原件就在 `.tools/paper-cache/pairs/<key>/` 里，当初抓这两个 host 时落盘的）；
 * 2. 复制到 `dist/papers/<key>/<role>.pdf`，**重新核一遍 sha256**，对不上就跳过并如实报告；
 * 3. 按登记重建 `dist/papers/manifest.json`，并在 `note` 里写明**这批是离线恢复的**
 *    （runId 前缀 `offline-restore-`）⇒ 不会被误读成联网抓取。
 *
 * ⚠️ 断网时**不能**改登记里的 sha256 去迁就本地文件 —— 那等于把「下载到的不是官方那份」
 *    写成「官方那份」。本脚本只做**字节完全相同**的恢复，对不上就红。
 *
 * ## 用法
 *
 *   node .tools/restore-paper-assets-offline.mjs [--out dist]
 *
 * 退出码：0 = 全部恢复；1 = 有恢复不掉的（看输出里的明细）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const outArg = argv.find((a) => a.startsWith('--out='));
const OUT = path.resolve(ROOT, outArg ? outArg.slice('--out='.length) : 'dist');
const ASSET_ROOT = path.join(OUT, 'papers');
const CACHE = path.join(ROOT, '.tools', 'paper-cache', 'pairs');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const sha256File = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const registry = readJson(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'));
const policy = readJson(path.join(ROOT, 'src', 'data', 'paperAssetMap.json'));

/* 自托管白名单：映射表里登记了 `copiedFrom` 的那个 host 才算许可（fail-closed） */
const allowedHosts = new Set();
for (const meta of Object.values(policy.bySourceUrl || {})) {
  if (meta && meta.key) allowedHosts.add(meta.copiedFrom || meta.sourceHost || meta.host || '');
}

const runId = `offline-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const assets = {};
const restored = [];
const failed = [];

for (const pair of registry.pairs || []) {
  for (const src of pair.sources || []) {
    if (!allowedHosts.has(src.host)) continue;
    const dest = path.join(ASSET_ROOT, pair.key, `${pair.role}.pdf`);
    const want = src.sha256;
    let hit = null;
    /* ⚠️ 缓存目录名就是 key 本身（key 里已经带了 role 后缀）——拼成 `<key>_<role>` 会找不到。 */
    const dir = path.join(CACHE, pair.key);
    if (fs.existsSync(dir)) {
      for (const name of fs.readdirSync(dir).sort()) {
        if (!name.endsWith('.pdf')) continue;
        const p = path.join(dir, name);
        if (sha256File(p) === want) { hit = p; break; }
      }
    }
    if (!hit) { failed.push(`${pair.key}/${pair.role}: 缓存里没有哈希一致的原件`); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(hit, dest);
    const got = sha256File(dest);
    if (got !== want) { failed.push(`${pair.key}/${pair.role}: 恢复后哈希不符`); continue; }
    assets[pair.key] = {
      ...(assets[pair.key] || {}),
      [pair.role]: {
        file: `${pair.key}/${pair.role}.pdf`,
        bytes: fs.statSync(dest).size,
        sha256: got,
        sourceHost: src.host,
        sourceUrl: src.url
      }
    };
    restored.push(`${pair.key}/${pair.role}`);
    console.log(`✓ ${pair.key}/${pair.role}  ${got.slice(0, 12)}  ${fs.statSync(dest).size} B`);
  }
}

const manifestPath = path.join(ASSET_ROOT, 'manifest.json');
const prev = fs.existsSync(manifestPath) ? readJson(manifestPath) : { assets: {} };
const merged = {
  ...prev,
  version: 1,
  runId,
  generatedAt: new Date().toISOString(),
  note: '自托管副本清单：每份都核过 sha256（与 src/data/paperSourcePairs.json 登记一致）。' +
    '【本批为离线恢复】：源站当时不可达（CONNECT_TIMEOUT），副本取自本地缓存里哈希完全一致的原件（字节级等价）。',
  assets: { ...(prev.assets || {}), ...assets }
};
fs.mkdirSync(ASSET_ROOT, { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');

console.log(`\n恢复 ${restored.length} 份，未恢复 ${failed.length} 份；manifest 已写 ${path.relative(ROOT, manifestPath)}`);
for (const f of failed) console.log(`  ✗ ${f}`);
process.exit(failed.length === 0 ? 0 : 1);
