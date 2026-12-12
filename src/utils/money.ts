/**
 * 金额取整（元 ↔ 分）—— 记账全域**唯一**的取整入口（2026-12-03）。
 *
 * 为什么需要单独一个文件：改前每处都手写 `Math.round(x * 100) / 100`，
 * 这个写法在 1.005 这类值上是**错的**：
 *   1.005 * 100 === 100.49999999999999（IEEE754 表示不出来）⇒ round 得 100
 *   ⇒ 用户输入 1.005 元，落库变成 1.00，少 1 分；导出与对账时对不上。
 * 加 EPSILON 后 100.50000000000001 → 101，得 1.01。
 *
 * 只做「元→分→元」这一件事：**不要**把展示格式化（¥1,234.50）塞进来 ——
 * 展示口径在页面里（pages/ledger/index.tsx 的 formatMoney），两者刻意不同。
 */

/** 元 → 整数分。非法/非有限值按 0 处理（调用方必须先校验，这里只兜底不抛）。 */
export function toCents(yuan: number): number {
  if (!Number.isFinite(yuan)) return 0;
  // 对绝对值加 EPSILON 再取整：负数方向也正确（-1.005 → -101 分）
  const abs = Math.abs(yuan);
  return Math.round((abs + Number.EPSILON) * 100) * (yuan < 0 ? -1 : 1);
}

/** 元 → 两位小数的元。落库/导出/聚合统一走它。 */
export function roundMoney(yuan: number): number {
  return toCents(yuan) / 100;
}
