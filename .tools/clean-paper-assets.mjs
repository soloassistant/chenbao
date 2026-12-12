#!/usr/bin/env node
/**
 * clean-paper-assets.mjs —— 清掉**本机**上的真题/图书库原件与抓取缓存。
 *
 * ## 为什么需要这个
 *
 * 自托管语料（考试局官方原件 + dynamicpapers 重排版）加起来约 **150MB**。
 * 它们只是**构建/部署的中间产物**：
 *   · 站点真正要的是**部署产物**里的那一份（云端静态托管上）；
 *   · 本机留一份只是为了让「抽取 / 复现 / 门禁」能跑；
 *   · CI（云端 runner）会自己抓、自己构建 ⇒ **本机不必常驻这份语料**。
 *
 * 所以规矩是：**抓 → 抽 → 构建 → 部署 → 清**。
 *
 * ## 删什么 / 不删什么
 *
 * 删（都是可再生的产物）：
 *   · `dist/papers/`、`dist/library/` —— 自托管原件（构建产物，git 忽略）
 *   · `dist/papers/` 里的 `*.plumber-lines.json` 行缓存（也在上面目录里）
 *   · `.tools/paper-cache/` —— 抓取缓存（源站 PDF / 抽取行缓存 / 配对证据）
 *
 * 不删（仓库里的**事实**）：
 *   · `src/data/paperBuiltin.json`（官方原件登记：sha256 / 字节 / URL）
 *   · `src/data/paperAssetMap.json`、`src/data/paperSourcePairs.json`（配对与缺口）
 *   · `src/data/paperStructures.json`（已入库的题面 —— 就是「能在里面做」的题）
 *
 * ## 用法
 *
 *   node .tools/clean-paper-assets.mjs            # 只报告，不删
 *   node .tools/clean-paper-assets.mjs --yes      # 真删
 *
 * 删完再要跑抽取/复现，先重新抓：
 *   node .tools/fetch-paper-builtin.mjs --out dist
 *   node .tools/fetch-paper-sources.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const YES = process.argv.includes('--yes');

/** 可删目标：全部是构建产物/缓存，删了能再抓回来。 */
const TARGETS = [
  { rel: 'dist/papers', kind: '自托管真题原件（构建产物）' },
  { rel: 'dist/library', kind: '自托管图书库原件（构建产物）' },
  { rel: '.tools/paper-cache', kind: '抓取缓存（源站 PDF / 抽取行缓存 / 配对证据）' }
];

function dirSize(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return null;
  let bytes = 0;
  let files = 0;
  const walk = (p) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const child = path.join(p, e.name);
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) { files += 1; bytes += fs.statSync(child).size; }
    }
  };
  walk(abs);
  return { bytes, files };
}

let totalBytes = 0;
let totalFiles = 0;
const plan = [];
for (const t of TARGETS) {
  const size = dirSize(t.rel);
  if (!size) {
    console.log(`· ${t.rel}：本来就不在`);
    continue;
  }
  totalBytes += size.bytes;
  totalFiles += size.files;
  plan.push({ ...t, ...size });
  console.log(`· ${t.rel}：${size.files} 个文件 / ${(size.bytes / 1024 / 1024).toFixed(1)} MB（${t.kind}）`);
}

console.log(`\n合计可清：${totalFiles} 个文件 / ${(totalBytes / 1024 / 1024).toFixed(1)} MB`);
if (!plan.length) {
  console.log('本机没有可清的语料副本。');
  process.exit(0);
}

if (!YES) {
  console.log('\n（未加 --yes ⇒ 只是报告，没有删任何东西）');
  console.log('确认要清就再跑一次：node .tools/clean-paper-assets.mjs --yes');
  process.exit(0);
}

/* 只删 ROOT 之下、且确实是上面列出的那几个相对路径 ⇒ 不用绝对路径拼错。 */
for (const p of plan) {
  const abs = path.resolve(ROOT, p.rel);
  if (!abs.startsWith(path.resolve(ROOT) + path.sep)) {
    console.error(`✗ 目标越界，跳过：${abs}`);
    process.exit(1);
  }
  fs.rmSync(abs, { recursive: true, force: true });
  console.log(`✓ 已删除 ${p.rel}`);
}
console.log(
  '\n✓ 本机已无真题/图书库原件。仓库里的登记（paperBuiltin / paperSourcePairs / paperStructures）' +
  '和**云端部署产物**里的副本都不受影响。'
);
console.log('  · 要再抽题面：node .tools/fetch-paper-builtin.mjs --out dist');
console.log('  · 要再跑双源复现：node .tools/fetch-paper-sources.mjs');
console.log('  · 本地门禁此时会对「落盘副本」打印 SKIP（CI 是「先抓再验」，CI 里不会有 SKIP）。');
