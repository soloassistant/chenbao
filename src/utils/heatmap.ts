/**
 * 练习热力图的纯计算（2026-12-03）。
 *
 * 为什么单独抽出来：日期网格是这块最容易出错的地方 —— 周一/周日起始、UTC 与本地时区、
 * 未来格子要排除。放在组件里只能靠肉眼看截图，抽出来才能写断言。
 */
export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatmapCell {
  /** 本地日期键 YYYY-MM-DD */
  key: string;
  count: number;
  level: HeatmapLevel;
  /** 未来日期：渲染成占位，不参与统计 */
  future: boolean;
}

export interface HeatmapData {
  /** 按列（周）组织，每列 7 天，周一开头 */
  columns: HeatmapCell[][];
  /** 有练习的天数 */
  activeDays: number;
  /** 总答题次数 */
  total: number;
}

export const HEATMAP_ROWS = 7;

/** 格子严重程度分 4 档（0 档是「没练」） */
export function levelOf(count: number): HeatmapLevel {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 9) return 3;
  return 4;
}

/** 本地日期键。不能切 ISO 前 10 位：那是 UTC，UTC+8 早晨会算到前一天。 */
export function dateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * 生成热力图网格。
 *
 * @param counts 日期键 → 当天次数
 * @param weeks  列数
 * @param today  注入「今天」便于断言（默认真实今天）
 */
export function buildHeatmap(
  counts: Record<string, number>,
  weeks: number,
  today: Date = new Date()
): HeatmapData {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dow = (end.getDay() + 6) % 7; // 周一 = 0
  const weekStart = new Date(end);
  weekStart.setDate(end.getDate() - dow);
  const start = new Date(weekStart);
  start.setDate(weekStart.getDate() - (Math.max(1, weeks) - 1) * 7);

  const columns: HeatmapCell[][] = [];
  let activeDays = 0;
  let total = 0;

  for (let w = 0; w < Math.max(1, weeks); w += 1) {
    const col: HeatmapCell[] = [];
    for (let d = 0; d < HEATMAP_ROWS; d += 1) {
      const day = new Date(start);
      day.setDate(start.getDate() + w * 7 + d);
      const key = dateKey(day);
      const future = day.getTime() > end.getTime();
      const count = future ? 0 : counts[key] || 0;
      if (!future && count > 0) {
        activeDays += 1;
        total += count;
      }
      col.push({ key, count, level: levelOf(count), future });
    }
    columns.push(col);
  }

  return { columns, activeDays, total };
}
