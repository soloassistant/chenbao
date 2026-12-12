#!/usr/bin/env node
/**
 * gen-paper-asset-map.mjs —— 生成 `src/data/paperAssetMap.json`（站内自托管副本的寻址表）。
 *
 * ## 这张表解决什么
 *
 * 应用里拿到的卷子直链来自索引（`src/data/papers.json`），CAIE 那批是 **papacambridge** 的 URL；
 * 而我们自托管的副本来自 **dynamicpapers**（papacambridge 的副本内明文禁止再托管）。
 * ⇒ 需要一张「**源站直链 → 本站副本路径**」的映射表，客户端才能把阅读/下载切到本站副本。
 *
 * ## 口径
 *
 *   · 映射表里的每条路径都必须**真实存在**于构建产物里（`dist/papers/...`，由
 *     `.tools/fetch-paper-assets.mjs` 抓取并核过 sha256）⇒ 本脚本会检查文件在不在；
 *   · 一对配对里的**两个 host 的 URL 都指向同一份本站副本**（客户端拿哪个直链都能找到副本）；
 *   · 数字（bytes / sha256）全部来自登记文件，**不手写**。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'src', 'data', 'paperAssetMap.json');
const ASSET_ROOT = path.join(ROOT, 'dist', 'papers');

const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'paperSourcePairs.json'), 'utf8').replace(/^\uFEFF/, ''));
const policy = registry.selfHostPolicy || {};
const allowed = (host) => !!(policy[host] && policy[host].allowed === true);

const bySourceUrl = {};
let missing = [];
for (const pair of registry.pairs || []) {
  const selfHosted = (pair.sources || []).find((s) => allowed(s.host));
  if (!selfHosted) continue;
  const assetPath = `papers/${pair.key}/${pair.role}.pdf`;
  const abs = path.join(ASSET_ROOT, pair.key, `${pair.role}.pdf`);
  if (!fs.existsSync(abs)) {
    missing.push(`${pair.key}/${pair.role}（未抓取：${abs}）`);
    continue;
  }
  for (const s of pair.sources || []) {
    bySourceUrl[s.url] = {
      key: pair.key,
      role: pair.role,
      path: assetPath,
      bytes: selfHosted.bytes,
      sha256: selfHosted.sha256,
      copiedFrom: selfHosted.host
    };
  }
}

if (missing.length) {
  console.error('✗ 以下副本还没抓到（先跑 .tools/fetch-paper-assets.mjs）：');
  for (const m of missing) console.error(`  · ${m}`);
  process.exit(3);
}

const next = {
  version: 1,
  generatedAt: new Date().toISOString(),
  note:
    '源站直链 → 本站自托管副本的寻址表（由 .tools/gen-paper-asset-map.mjs 从 src/data/paperSourcePairs.json 派生，数字不手写）。' +
    '客户端读它把「阅读 / 下载」切到同源副本 ⇒ 不再受源站 CORS / 403 策略影响。',
  bySourceUrl
};

const raw = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').replace(/^\uFEFF/, '') : '';
const eol = raw.includes('\r\n') ? '\r\n' : '\n';
fs.writeFileSync(OUT, JSON.stringify(next, null, 2) + eol, 'utf8');
console.log(`已写入 ${OUT}：${Object.keys(bySourceUrl).length} 条直链映射`);
