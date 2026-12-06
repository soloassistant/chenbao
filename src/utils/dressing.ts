/**
 * 穿衣推荐（纯函数）—— 把晨报那句天气文本解析成「今天穿什么」。
 *
 * 为什么不给 weather 加结构化字段：天气有**三个同构的生产者**，文案格式固定为
 *   `${城市} ${描述}，当前 12°C，今日 8~15°C`
 * （`src/utils/weather.ts`、`.tools/static-server.js`、`cloudfunctions/webSearch` 各拼一份；
 *  云函数在设置了目的地时还会加 `目的地上海：` 前缀）。
 * 只在前端解析，旧版云函数/旧缓存返回的文本也能用；若新增字段，则要同时改三个生产者，
 * 而云函数当前无法部署（AGENTS.md §5），线上仍是旧版本 ⇒ 解析是唯一两端通吃的做法。
 */

export type DressingTier = 'hot' | 'warm' | 'mild' | 'cool' | 'cold' | 'freezing';

export interface DressingAdvice {
  tier: DressingTier;
  /** 判定用的温度（优先当前温度） */
  temp: number;
  min: number | null;
  max: number | null;
  rainy: boolean;
  snowy: boolean;
  /** 日温差 ≥ SWING_DELTA：早晚要添衣 */
  swing: boolean;
}

/**
 * 阈值依据：中国气象局「穿衣指数」常用的 6 级划分
 * （炎热 ≥28 / 热 23–27 / 舒适 18–22 / 较冷 12–17 / 冷 5–11 / 寒冷 <5）。
 * 用整数边界，便于和天气文案里的整度数对读。
 */
const TIER_TABLE: ReadonlyArray<{ from: number; tier: DressingTier }> = [
  { from: 28, tier: 'hot' },
  { from: 23, tier: 'warm' },
  { from: 18, tier: 'mild' },
  { from: 12, tier: 'cool' },
  { from: 5, tier: 'cold' },
  { from: -Infinity, tier: 'freezing' }
];

/**
 * 日温差判定阈值。依据：中央气象台天气提示里「昼夜温差大于 8℃」是提醒添衣的常用口径；
 * 低于 8℃ 时单日穿衣不需要分早晚两套。属于经验阈值，不是气象行业标准。
 */
const SWING_DELTA = 8;

/** 与生产者的拼接格式一一对应（云函数的 `目的地X：` 前缀不影响这两个正则） */
const CURRENT_RE = /当前\s*(-?\d+(?:\.\d+)?)\s*°C/;
const RANGE_RE = /今日\s*(-?\d+(?:\.\d+)?|\?)\s*[~～]\s*(-?\d+(?:\.\d+)?|\?)\s*°C/;

function toNum(raw: string | undefined): number | null {
  if (!raw || raw === '?') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export function parseCurrentTemp(text: string): number | null {
  const m = CURRENT_RE.exec(text);
  return m ? toNum(m[1]) : null;
}

export function parseDailyRange(text: string): { min: number | null; max: number | null } {
  const m = RANGE_RE.exec(text);
  if (!m) return { min: null, max: null };
  return { min: toNum(m[1]), max: toNum(m[2]) };
}

export function tierOf(temp: number): DressingTier {
  const hit = TIER_TABLE.find((row) => temp >= row.from);
  return hit ? hit.tier : 'freezing';
}

/**
 * 天气文本 → 穿搭建议；拿不到温度返回 null（调用方不渲染）。
 * 宁可不出小人，也不凭空猜一个温度 —— 天气失败时页面本来就该保持降级。
 */
export function resolveDressing(text?: string | null): DressingAdvice | null {
  if (!text) return null;
  const current = parseCurrentTemp(text);
  const { min, max } = parseDailyRange(text);
  // 当前温度缺失时用今日区间中值兜底：生产者的 current_weather 理论上必有，
  // 但被截断的旧缓存文本可能只剩日区间 —— 有区间就能给建议，不编造数字。
  const fallback = min !== null && max !== null ? Math.round((min + max) / 2) : null;
  const temp = current !== null ? current : fallback;
  if (temp === null) return null;

  return {
    tier: tierOf(temp),
    temp,
    min,
    max,
    rainy: /雨/.test(text),
    snowy: /雪/.test(text),
    swing: min !== null && max !== null && max - min >= SWING_DELTA
  };
}
