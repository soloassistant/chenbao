/**
 * ms 原件在**多个根目录**下的定位（共享纯函数）。
 *
 * ## 为什么需要它（2026-12-16 实测）
 *
 * 「已自托管的 ms 原件」并不都在同一个目录里：
 *   · `paperBuiltin`（考试局官方原件）—— 在**已发布目录** `D:\Agent\dist`；
 *   · `paperBuiltinBulk`（批量自托管副本）—— 在抓取暂存目录 `D:\Agent\papers-bulk-staging`。
 * 抽取器以前只看**一个**根 ⇒ 在盘上的文件被误报成 `not-on-disk`
 *   ⇒ 缺口台账出现**假缺口**（实测 13 条，sha256 与登记**完全一致**，文件就在盘上）。
 *
 * CI 上只有一个根（`dist`）⇒ 行为不变；本机多根 ⇒ 依次找。
 *
 * ## 为什么是纯函数
 *
 * 「找文件」这件事要能被门禁**直接调用**、用**构造输入**断言行为
 *   ⇒ 存在性判定由调用方注入（`exists`），默认才用 fs。
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * 在多个根目录里按顺序找一份 ms 原件。
 *
 * @param {string[]} roots 根目录列表（按优先级）
 * @param {string} relPath 登记里的相对路径（形如 `papers/9709_m19_ms_72/ms.pdf`）
 * @param {(p: string) => boolean} exists 存在性判定（默认 fs.existsSync）
 * @returns {string|null} 命中的绝对路径；都没命中 ⇒ null
 */
export function resolveMsFile(roots, relPath, exists = (p) => fs.existsSync(p)) {
  const list = Array.isArray(roots) ? roots : [roots];
  const rel = String(relPath || '').replace(/\//g, path.sep);
  if (!rel) return null;
  for (const root of list) {
    if (!root) continue;
    const abs = path.join(String(root), rel);
    if (exists(abs)) return abs;
  }
  return null;
}

export default { resolveMsFile };
