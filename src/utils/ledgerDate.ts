/**
 * 记账的日期口径（纯函数，零 I/O）。
 *
 * 为什么单独拆出来：`isValidLedgerDate` 原先住在 `src/data/ledger.ts`，而那个模块
 * `import Taro from '@tarojs/taro'` ⇒ 任何想复用它的**纯**逻辑都得连 Taro 一起编译/打桩，
 * 门禁就没法「真调一个纯函数」。拆到这里后：
 *   · `src/data/ledger.ts` 继续 re-export（对外 API 不变，别处 import 不用改）；
 *   · 页面层的输入校验（`src/utils/ledgerInput.ts`）可以直接复用，不必拖 Taro。
 *
 * 判定口径（**不许放宽**）：只接受 'YYYY-MM-DD'，且必须是日历上真实存在的那一天 ——
 * date 是日/月聚合的唯一依据，放进 '2026-1-5' 或 '2026-02-30' 会静默算错账。
 */
export function isValidLedgerDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  // 用 Date 复核「日历上真的存在这一天」——挡掉 2026-02-30 这类
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}
