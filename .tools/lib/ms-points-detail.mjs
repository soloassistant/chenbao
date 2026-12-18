/**
 * ms-points-detail —— 把各版式解析出来的**原始给分点**统一成「可落盘的明细」。
 *
 * ## 为什么要有这一层（2026-12-18 接线时发现的）
 *
 * 批量抽取产物以前只落了「每小问的官方总分 + 给分点**数量**」，
 * **给分点本身（编号 / 分值 / 说明文字）没落盘** ⇒ 站内接上了也只能「整题给分」，
 * 逐点勾选拿不到官方给分点。
 *
 * 各版式的原始给分点形状不一样：
 *
 *   · mark-points（Question|Answer|Marks|Guidance）：`{code, mark, raw, starred, ft, branchStart, answer, guidance, …}`
 *   · line-marks（Marks 列是每行分值）：**没有官方编号** ⇒ `{mark, answer, guidance}`（code 为空）
 *   · old-style（2015–2017 老版式）：`{code, mark, answer}`
 *   · mcq-key（客观题答案键表）：`{code, mark, answer, text}`
 *
 * ⇒ 这里统一成 `{code, mark, text}`，**判据只有一份**，门禁与抽取器共用。
 */

import { splitAlternativeBranches } from './ms-mark-points.mjs';

/** 说明文字的截断上限（字符）。超了要**显式标记**，不许悄悄截断。 */
export const MAX_POINT_TEXT = 200;

/**
 * 一个给分点的说明文字。
 *
 * 优先级：`text`（解析器已合并好的）→ `answer` + `guidance`（官方答案要点 + 官方指导）。
 */
export function pointTextOf(point) {
  if (!point || typeof point !== 'object') return '';
  const raw =
    typeof point.text === 'string' && point.text.trim()
      ? point.text
      : [point.answer, point.guidance]
          .filter((s) => typeof s === 'string' && s.trim())
          .join(' ')
          .trim();
  if (raw.length <= MAX_POINT_TEXT) return raw;
  return `${raw.slice(0, MAX_POINT_TEXT)}…（已截断）`;
}

/**
 * 多套解法（EITHER / OR / Method 2…）时，只留**与官方分值对得上**的那一套。
 *
 * ⚠ 为什么必须选：官方给了两套解法时，两套的给分点**直加**就是官方分值的若干倍
 *   （实测 9709/42 m22 7(a)：Σ=12 vs 官方 6；9709/22 m18 1(a)：Σ=8 vs 官方 4）
 *   ⇒ 站内逐点勾选会算出翻倍的假分。
 *
 * ⚠ 2026-12-18 实测修正：原来只按 `branchStart` 标记切分支，
 *   而**大多数多套解法是写在答案文本里的**（`EITHER:` / `OR:` / 行尾 `… OR` / `Method 2`）
 *   ⇒ 没切 ⇒ 直加 ⇒ 80 条小问级对不上。
 *   ⇒ 改用共享纯函数 `splitAlternativeBranches()`（它认这四种写法）。
 *
 * @param {Array} points 原始给分点
 * @param {number|null} totalMark 该小问的官方总分
 * @returns {Array} 选出来的那一套（找不到就原样返回，交给上层如实登记）
 */
export function pickMarkBranch(points, totalMark) {
  const list = Array.isArray(points) ? points.filter(Boolean) : [];
  if (list.length < 2) return list;
  const total = Number(totalMark);
  if (!Number.isFinite(total) || total <= 0) return list;
  const sum = (arr) => arr.reduce((a, p) => a + (Number(p.mark) || 0), 0);
  if (sum(list) === total) return list;

  const branches = splitAlternativeBranches(list);
  if (branches.length < 2) return list;
  const hit = branches.find((b) => sum(b) === total);
  return hit || list;
}

/**
 * 解析器产出的 parts → 可落盘的给分点明细。
 *
 * @param {Array<{no?:string,totalMark?:number|null,points?:Array}>} parts
 * @returns {Array<{no:string,totalMark:number,points:Array<{code:string,mark:number,text:string}>}>}
 */
export function toPointsDetail(parts) {
  const list = Array.isArray(parts) ? parts.filter(Boolean) : [];
  const out = [];
  for (const p of list) {
    const no = String(p.no ?? '').trim();
    if (!no) continue;
    const totalMark = Number(p.totalMark);
    const picked = pickMarkBranch(p.points, Number.isFinite(totalMark) ? totalMark : null);
    out.push({
      no,
      totalMark: Number.isFinite(totalMark) ? totalMark : 0,
      points: picked
        .filter((x) => x && Number.isFinite(Number(x.mark)))
        .map((x) => ({
          code: String(x.code ?? '').trim(),
          mark: Number(x.mark) || 0,
          text: pointTextOf(x)
        }))
    });
  }
  return out;
}

export default { MAX_POINT_TEXT, pointTextOf, pickMarkBranch, toPointsDetail };
