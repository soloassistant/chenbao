#!/usr/bin/env node
/**
 * paper-assets-on-disk.mjs —— 「站内自托管副本**真的落盘了**」的判定逻辑（共享纯函数）。
 *
 * ## 为什么抽出来
 *
 * 「官方原件已自托管」这件事有**两半**，必须分开验：
 *   · 登记半：`src/data/paperBuiltin.json` 里有没有这条（sha256 / bytes / path）；
 *   · 落盘半：构建产物 `dist/papers/...` 里**这个字节真的在**，且哈希与登记一致。
 *
 * 之前只有登记半被验 ⇒ **登记 96 份、产物里 0 份**这种状态是全绿的
 * （用户点「阅读」得到 404，而所有门禁都绿着）。
 * ⇒ 落盘半必须是可判定的；而它要能被变异打红，就不能只依赖「本机恰好抓过」
 * （本机清掉语料后判据就变成 SKIP ⇒ 变异打不红 ⇒ 假绿）。
 *
 * ## 为什么要注入 hashFile
 *
 * 判定逻辑要能被**构造输入**验证：门禁自己造一个临时目录（正确文件 / 缺文件 /
 * 哈希不符的文件），用同一份实现判定 ⇒ 判据的判别力与本机有没有语料无关。
 * `hashFile` 注入 ⇒ 单测可给假哈希，不受磁盘状态影响。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {Array<{path:string, sha256:string}>} items 登记条目（paperBuiltin.json 的 items）
 * @param {string} assetRoot 副本根目录（如 `<out>/papers`）
 * @param {(abs:string)=>string} hashFile 哈希函数（注入 ⇒ 可测）
 * @param {(abs:string)=>boolean} [isPdf] 是不是 PDF（注入 ⇒ 可测；默认按 `%PDF-` 头判）
 * @returns {{missing:string[], hashBad:string[], magicBad:string[], checked:string[], total:number}}
 */
export function checkBuiltinFilesOnDisk(items, assetRoot, hashFile, isPdf) {
  const missing = [];
  const hashBad = [];
  const magicBad = [];
  const checked = [];
  const pdf = typeof isPdf === 'function' ? isPdf : defaultIsPdf;
  const list = Array.isArray(items) ? items : [];
  for (const it of list) {
    const rel = String(it.path || '').replace(/^papers\//, '');
    if (!rel) {
      missing.push(String(it.path));
      continue;
    }
    const abs = path.join(assetRoot, rel);
    if (!fs.existsSync(abs)) {
      missing.push(it.path);
      continue;
    }
    let got = '';
    try {
      got = hashFile(abs);
    } catch {
      missing.push(it.path);
      continue;
    }
    if (got !== it.sha256) {
      hashBad.push(`${it.path}：磁盘哈希与登记不符`);
      continue;
    }
    if (!pdf(abs)) {
      magicBad.push(`${it.path}：不是 PDF`);
      continue;
    }
    checked.push(it.path);
  }
  return { missing, hashBad, magicBad, checked, total: list.length };
}

/** 默认的「是不是 PDF」：文件头必须是 `%PDF-`（不是错误页）。 */
export function defaultIsPdf(abs) {
  const fd = fs.openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(5);
    const n = fs.readSync(fd, buf, 0, 5, 0);
    return n === 5 && buf.toString('latin1') === '%PDF-';
  } finally {
    fs.closeSync(fd);
  }
}
