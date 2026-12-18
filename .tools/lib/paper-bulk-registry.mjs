#!/usr/bin/env node
/**
 * paper-bulk-registry.mjs —— 「索引外链批量自托管登记」（`paperBuiltinBulk.json`）的判定逻辑。
 *
 * ## 为什么抽成共享纯函数（AGENTS.md 规则 18）
 *
 * 这批登记有**四个**消费方，任何一个各写各的判定逻辑都会分叉：
 *   · 抓取器 `.tools/fetch-paper-builtin-caie-bulk.mjs` —— 决定「抓哪些 host」；
 *   · 客户端寻址层 `src/services/paperAssets.ts` —— 决定「这个直链有没有站内副本」；
 *   · 门禁 `.tools/verify-paper-bulk-builtin.mjs` —— 决定「登记与盘上实体是否自洽」；
 *   · 台账生成 `.tools/make-paper-gap-registry.mjs` —— 决定「这条外链算不算已内置」。
 *
 * ⇒ 白名单算法、key 推导算法、登记完整性判定各只有**一份**，
 *   门禁**直接调用**它们、用构造输入断言行为（不读源码、不用正则守行为）。
 *
 * ## key 推导必须与客户端逐字一致
 *
 * 客户端 `parseBuiltinKey()` 从 URL 反推 key：
 *   `<code>_<season><yy>_<role>_<component>`（如 `0500_s24_qp_11`）
 * ⇒ 这里用**同一段正则**；门禁另有两条断言把本函数与客户端 TS 的结果对齐
 *   （B3），所以两边一旦漂移，构造输入打不红、真实数据断言会红。
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkBuiltinFilesOnDisk } from './paper-assets-on-disk.mjs';

/**
 * 批量登记的 key 形态（与客户端 `parseBuiltinKey()` 逐字同一段正则）。
 *
 * ⚠ 不能从索引字段拼：索引的 subject.id 是语义 id（'maths'），
 *   科目码在 unit.code='9709/11' 里，考季 's24' 还要从 y/m 推 ⇒ 易错。
 *   唯一可靠的是**从 URL 文件名反推**。
 */
export const BULK_KEY_RE = /(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i;

/** 从直链反推站内副本的 key；推不出来返回空串（不瞎猜）。 */
export function bulkKeyOf(url) {
  const m = BULK_KEY_RE.exec(String(url || ''));
  if (!m) return '';
  return `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}`;
}

/** URL 的 host；解析不了返回空串。 */
export function hostOf(url) {
  try {
    return new URL(String(url || '')).host;
  } catch {
    return '';
  }
}

/**
 * 自托管白名单：**默认不许可**（fail-closed）。
 * 只有 `selfHostPolicy` 里 `allowed === true` 的 host 才在内。
 */
export function allowedHostsFromPolicy(policy) {
  const p = policy || {};
  return new Set(Object.keys(p).filter((h) => p[h] && p[h].allowed === true));
}

/** 站内副本路径约定：`papers/<key>/<role>.pdf`（客户端按同一约定寻址）。 */
export function expectedBulkPath(item) {
  return `papers/${String(item.key || '')}/${String(item.role || '')}.pdf`;
}

/**
 * 副本根 = `<产物根>/papers`。
 *
 * ⚠ **调用方一律传「产物根」（如 `dist`），不要传副本根** ——
 *   2026-12-17 实测踩过：门禁把 `dist/papers` 当产物根传进来，判定逻辑内部又拼一层
 *   `papers/` ⇒ 实际查的是 `dist/papers/papers/` ⇒ 7693 份副本全部判成「不在盘上」。
 *   这类错误极安静（只红一条断言，像语料没抓完），所以路径解析必须只有这一份。
 */
export function bulkAssetRoot(outRoot) {
  return path.join(String(outRoot || ''), 'papers');
}

/** 某条登记在盘上的绝对路径（`''` = 路径字段为空，判不了）。 */
export function bulkCopyAbsPath(outRoot, item) {
  const rel = String((item && item.path) || '').replace(/^papers\//, '');
  if (!rel) return '';
  return path.join(bulkAssetRoot(outRoot), rel);
}

/**
 * 登记完整性判定（**纯函数**：盘上 I/O 通过注入的 hashFile / statFile 完成）。
 *
 * @param {Array<object>} items 登记条目
 * @param {object} opts
 * @param {string} opts.outRoot **产物根**（如 `dist`），不是副本根
 * @param {(abs:string)=>string} opts.hashFile 哈希函数（注入 ⇒ 可测）
 * @param {(abs:string)=>number} opts.statFile 文件大小（注入 ⇒ 可测）
 * @param {(abs:string)=>boolean} [opts.isPdf] 是不是 PDF
 * @param {Set<string>} opts.allowedHosts 许可 host 集合
 * @returns {{total:number, dupKeys:string[], badKey:string[], badHost:string[], badPath:string[],
 *            bytesBad:string[], missing:string[], hashBad:string[], magicBad:string[], checked:string[]}}
 */
export function validateBulkRegistry(items, opts) {
  const list = Array.isArray(items) ? items : [];
  const allowedHosts = opts.allowedHosts instanceof Set ? opts.allowedHosts : new Set();
  const statFile = typeof opts.statFile === 'function' ? opts.statFile : defaultStatFile;
  const outRoot = String(opts.outRoot || '');

  const dupKeys = [];
  const badKey = [];
  const badHost = [];
  const badPath = [];
  const bytesBad = [];
  const seen = new Set();

  for (const it of list) {
    const key = String(it.key || '');
    if (seen.has(key)) dupKeys.push(key);
    else seen.add(key);

    /* key 必须能从自己的 URL 反推出来（否则客户端寻址不到） */
    const derived = bulkKeyOf(it.url);
    if (!derived || derived !== key) {
      badKey.push(`${key} ⇔ ${derived || '(推不出 key)'}`);
    }

    /* 源站必须在许可白名单里（fail-closed） */
    const host = hostOf(it.url);
    if (!allowedHosts.has(host)) {
      badHost.push(`${key}: ${host || '(无 host)'}`);
    }

    /* 站内路径必须符合约定（客户端按这个约定拼地址） */
    const expect = expectedBulkPath(it);
    if (String(it.path || '') !== expect) {
      badPath.push(`${key}: ${it.path || '(空)'} ≠ ${expect}`);
    }

    /* 登记的字节数必须与盘上实测一致 */
    const abs = bulkCopyAbsPath(outRoot, it);
    if (abs) {
      let size = -1;
      try {
        size = statFile(abs);
      } catch {
        size = -1;
      }
      if (size >= 0 && Number(it.bytes) !== size) {
        bytesBad.push(`${it.path}: 登记 ${it.bytes} ≠ 盘上 ${size}`);
      }
    }
  }

  const disk = checkBuiltinFilesOnDisk(list, bulkAssetRoot(outRoot), opts.hashFile, opts.isPdf);

  return {
    total: list.length,
    dupKeys,
    badKey,
    badHost,
    badPath,
    bytesBad,
    missing: disk.missing,
    hashBad: disk.hashBad,
    magicBad: disk.magicBad,
    checked: disk.checked
  };
}

/** 默认的「文件多大」。 */
export function defaultStatFile(abs) {
  return fs.statSync(abs).size;
}

/**
 * 「站内副本真的在盘上」的**唯一入口**（门禁的构造夹具与真实盘上核对走同一条路径）。
 *
 * @param {Array<object>} items 批量登记条目
 * @param {string} outRoot **产物根**（如 `dist`）——不是副本根
 * @param {object} opts 透传给 `validateBulkRegistry`（hashFile / statFile / isPdf / allowedHosts）
 * @returns {{skipped:boolean, copyRoot:string, result:object|null}}
 *          `skipped=true` = 该产物根下没有 `papers/` 目录（环境不具备，不是通过）
 */
export function checkBulkCopiesOnDisk(items, outRoot, opts = {}) {
  const copyRoot = bulkAssetRoot(outRoot);
  if (!fs.existsSync(copyRoot)) {
    return { skipped: true, copyRoot, result: null };
  }
  const result = validateBulkRegistry(items, { ...opts, outRoot });
  return { skipped: false, copyRoot, result };
}

/**
 * 找出「被别的登记覆盖」的批量登记条目（同一份内容被登记了两次）。
 *
 * 场景：双源登记 `paperAssetMap.json` 里已经有某个 papacambridge 直链的站内副本
 * （key 形态 A：`9709_s26_11_qp`），批量登记又按 key 形态 B（`9709_s26_qp_11`）
 * 抓了一份 ⇒ 客户端寻址永远走另一套登记，批量这份是**读不到的死副本**。
 *
 * @param {Array<object>} items 批量登记条目
 * @param {Record<string, object>} bySourceUrl 双源登记的 bySourceUrl
 * @returns {Array<object>} 被覆盖的条目
 */
export function findShadowedBulkItems(items, bySourceUrl) {
  const by = bySourceUrl || {};
  return (Array.isArray(items) ? items : []).filter((it) => !!by[it.url]);
}
