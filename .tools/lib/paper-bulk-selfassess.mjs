/**
 * paper-bulk-selfassess —— 「批量抽取产物 ⇄ 站内自评链路」的 **key 映射**（唯一事实源）。
 *
 * ## 这里只放 key 映射，判定不放这儿（2026-12-18 收敛）
 *
 * ⚠ 「官方总分对账」这个判据住在**客户端**（`src/services/paperBulkSelfAssess.ts` 的
 *   `bulkPaperUsable`）—— 客户端是真正用它判卷的地方；这里再写一份就是**两套口径**。
 * ⇒ 本文件只负责**ms key → qp key** 的映射与 key 形态解析：
 *   派生脚本（`.tools/derive-paper-bulk-selfassess.mjs`）与门禁都直接调用它。
 */

/**
 * ms 的 key → qp 的 key（自评卷的 key）。
 *
 * `0500_m23_ms_12` → `0500_m23_qp_12`。
 */
export function bulkQpKey(msKey) {
  const raw = String(msKey || '').trim();
  if (!raw) return '';
  if (raw.includes('_ms_')) return raw.replace('_ms_', '_qp_');
  return raw;
}

/**
 * 自评卷 key 的形态：`0500_m23_qp_12`
 * ⇒ 科目号 `0500`、季 `m23`、组件 `12`。
 */
export function parseBulkKey(key) {
  const m = /^(\d{4})_([smw])(\d{2})_qp_(\d{1,2})$/.exec(String(key || '').trim());
  if (!m) return null;
  return {
    code: m[1],
    season: `${m[2]}${m[3]}`,
    component: m[4],
    year: 2000 + Number(m[3])
  };
}

export default { bulkQpKey, parseBulkKey };
