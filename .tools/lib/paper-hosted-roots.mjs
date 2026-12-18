#!/usr/bin/env node
/**
 * paper-hosted-roots.mjs —— 「台账里的已内置副本**在不在盘上**」的判定（共享纯函数）。
 *
 * ## 为什么抽出来（AGENTS.md 规则 18）
 *
 * 台账 `src/data/paperExternalGap.json` 的 `hosted[]` 每条都带一个**相对路径**
 * （`papers/<key>/<role>.pdf`）。这些副本**不都在同一个目录**：
 *   · 考试局官方原件 —— 已发布目录 `D:\Agent\dist`；
 *   · 批量自托管副本 —— 抓取暂存目录 `D:\Agent\papers-bulk-staging`。
 * 只查一个根 ⇒ 在盘上的文件被报成 `missing` ⇒ 门禁判红，
 * 而红的原因是**判据没覆盖事实**，不是产品有缺陷。
 *
 * ⇒ 判定逻辑只有**一份**（本文件），门禁**直接调用**它、
 *   用**构造输入**断言行为（不读源码、不用正则守行为）。
 *
 * ## 两个根的语义要分开（重要）
 *
 *   · `roots`（全部已知根）—— 副本实体在**任一**根上存在 ⇒ 登记与实体自洽；
 *   · `publishRoot`（发布根，通常是第一个）—— 副本在**发布根**上存在 ⇒ 站内真能读到。
 *
 * 两者不是一回事：暂存目录里有副本 ≠ 站点能下载到它。
 * 门禁把这两条**分成两条断言**（B12 / B12b），避免用一条糊过去。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 默认的存在性判定（注入 ⇒ 可测）。 */
export const defaultExists = (p) => fs.existsSync(p);

/**
 * 在多个根里找一份副本（**纯函数**：存在性由调用方注入）。
 *
 * @param {string[]} roots 根目录列表（按优先级）
 * @param {string} relPath 相对路径（形如 `papers/9709_s26_qp_11/qp.pdf`）
 * @param {(p:string)=>boolean} [exists]
 * @returns {{abs:string, root:string, isDir:boolean}|null} 命中的根与绝对路径；都没命中 ⇒ null
 */
export function resolveHostedCopy(roots, relPath, exists = defaultExists) {
  const list = (Array.isArray(roots) ? roots : [roots]).filter(Boolean);
  const rel = String(relPath || '').replace(/\//g, path.sep);
  if (!rel) return null;
  for (const root of list) {
    const abs = path.join(String(root), rel);
    if (exists(abs)) return { abs, root: String(root), isDir: false };
    /* 图片型副本登记的是**目录前缀**（页清单所在目录）⇒ 目录存在即算命中 */
    if (exists(abs + path.sep)) return { abs, root: String(root), isDir: true };
  }
  return null;
}

/**
 * 逐条核对台账里的已内置副本（**纯函数**：存在性与哈希由调用方注入）。
 *
 * @param {Array<{path?:string, kind?:string, sha256?:string}>} hosted 台账 hosted 条目
 * @param {string[]} roots 全部已知根（按优先级）
 * @param {object} deps
 * @param {(p:string)=>boolean} [deps.exists]
 * @param {(p:string)=>string} [deps.hashFile]
 * @returns {{missing:string[], hashBad:string[], checked:string[], total:number,
 *            foundIn:Map<string,string>, publishMissing:string[], publishChecked:number}}
 */
export function checkHostedOnDisk(hosted, roots, deps = {}) {
  const exists = typeof deps.exists === 'function' ? deps.exists : defaultExists;
  const hashFile = typeof deps.hashFile === 'function' ? deps.hashFile : null;
  const list = Array.isArray(hosted) ? hosted : [];
  const rootList = (Array.isArray(roots) ? roots : [roots]).filter(Boolean);
  const publishRoot = rootList.length ? String(rootList[0]) : '';

  const missing = [];
  const hashBad = [];
  const checked = [];
  const foundIn = new Map();
  const publishMissing = [];

  for (const h of list) {
    const rel = String((h && h.path) || '');
    if (!rel) continue;
    const hit = resolveHostedCopy(rootList, rel, exists);
    if (!hit) {
      missing.push(rel);
      publishMissing.push(rel);
      continue;
    }
    foundIn.set(rel, hit.root);
    /* 内容指纹只对**单文件 PDF**有意义（图片型的指纹是各页 sha256 串起来再哈希，不是文件哈希） */
    if (h.kind === 'pdf' && h.sha256 && hashFile) {
      let got = '';
      try {
        got = hashFile(hit.abs);
      } catch {
        missing.push(rel);
        publishMissing.push(rel);
        continue;
      }
      if (got !== h.sha256) {
        hashBad.push(rel);
        continue;
      }
    }
    checked.push(rel);
    if (publishRoot && hit.root !== publishRoot) publishMissing.push(rel);
  }

  return {
    missing,
    hashBad,
    checked,
    total: list.length,
    foundIn,
    publishMissing,
    publishChecked: checked.length
  };
}
