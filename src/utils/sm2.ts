/**
 * SM-2（简化变体）—— 词汇闯关的间隔重复核心，纯函数、零依赖。
 *
 * 为什么新起一份（2026-12-10）：
 *   现有 `utils/learnSrs.ts` 是「四档 + 固定 Leitner 间隔表」，**没有 ease**，
 *   间隔只由 stage 查表决定（10min/1d/2d/4d/7d/15d/30d），符合不了「答得越稳、
 *   间隔拉得越长」这一条。本文件按 SM-2 计算 ease 与间隔，独立存储命名空间
 *   （`learn-sm2-v1`），不动老的翻卡页，避免一次改全站。
 *   ⚠️ 已知双轨：老翻卡页仍走 learnSrs；闯关页走这里。下一步应把老页迁过来再删老表。
 *
 * 算法（与 SuperMemo 2 的差异只有三处，其余照抄）：
 *   1. 间隔用**分钟**存（`intervalMin`），因为"忘了"要在 10 分钟后重来，
 *      纯按天存会让当天重来失效；
 *   2. 首次答对 = 1 天，第二次 = 6 天，之后 `interval × EF`（SM-2 原式）；
 *   3. EF 下限 1.3，答错不降到底（原式同样是 1.3）。
 *
 *   EF' = EF + (0.1 − (5−q) × (0.08 + (5−q) × 0.02))
 *   q ≥ 3 视为答对：reps+1；reps=1 → 1 天；reps=2 → 6 天；其后 round(interval × EF')
 *   q < 3 视为答错：reps=0，lapses+1，interval=10 分钟（当天重来），EF 照上式下调
 */

export type Sm2Quality = 0 | 1 | 2 | 3 | 4 | 5;

export interface Sm2State {
  /** 难度系数（1.3–2.8 左右，下限 1.3） */
  ef: number;
  /** 当前间隔（分钟） */
  intervalMin: number;
  /** 连续答对次数（答错清零） */
  reps: number;
  /** 累计遗忘次数 */
  lapses: number;
  /** 下次到期时间戳（ms） */
  dueAt: number;
  /** 最近一次作答时间 */
  lastAt: number;
  /** 最近一次质量分（0–5） */
  lastQ: Sm2Quality;
  /** 累计作答次数 */
  seen: number;
}

export const DEFAULT_EF = 2.5;
export const MIN_EF = 1.3;
export const FIRST_INTERVAL_MIN = 24 * 60;
export const SECOND_INTERVAL_MIN = 6 * 24 * 60;
export const RELEARN_INTERVAL_MIN = 10;

export function newSm2State(now: number): Sm2State {
  return {
    ef: DEFAULT_EF,
    intervalMin: 0,
    reps: 0,
    lapses: 0,
    dueAt: now,
    lastAt: 0,
    lastQ: 3,
    seen: 0
  };
}

/** EF 更新式（SM-2 原文）。q 越小掉得越多，下限 1.3。 */
export function nextEf(ef: number, q: Sm2Quality): number {
  const base = Number.isFinite(ef) && ef > 0 ? ef : DEFAULT_EF;
  const diff = 5 - q;
  const next = base + (0.1 - diff * (0.08 + diff * 0.02));
  return Math.max(MIN_EF, Math.round(next * 1000) / 1000);
}

/**
 * 一次作答后的新状态（纯函数，不读写存储）。
 * @param prev 旧状态；首次作答传 undefined
 * @param q 质量分：5 秒答且未提示 / 4 答对 / 3 用了提示 / 2 答错 / 1 连错
 */
export function sm2Next(prev: Sm2State | undefined, q: Sm2Quality, now: number): Sm2State {
  const base: Sm2State = prev ? { ...prev } : newSm2State(now);
  const ef = nextEf(base.ef, q);
  const seen = (base.seen || 0) + 1;
  if (q < 3) {
    return {
      ...base,
      ef,
      reps: 0,
      lapses: (base.lapses || 0) + 1,
      intervalMin: RELEARN_INTERVAL_MIN,
      dueAt: now + RELEARN_INTERVAL_MIN * 60 * 1000,
      lastAt: now,
      lastQ: q,
      seen
    };
  }
  const reps = (base.reps || 0) + 1;
  let intervalMin: number;
  if (reps === 1) intervalMin = FIRST_INTERVAL_MIN;
  else if (reps === 2) intervalMin = SECOND_INTERVAL_MIN;
  else {
    const prevInterval = base.intervalMin > 0 ? base.intervalMin : FIRST_INTERVAL_MIN;
    intervalMin = Math.round(prevInterval * ef);
    // 兜底：间隔不许比上一档更短（否则 EF 掉到 1.3 时会越背越密，与"记住"矛盾）
    if (intervalMin <= base.intervalMin) intervalMin = Math.round(base.intervalMin * 1.2) || FIRST_INTERVAL_MIN;
  }
  return {
    ...base,
    ef,
    reps,
    intervalMin,
    dueAt: now + intervalMin * 60 * 1000,
    lastAt: now,
    lastQ: q,
    seen
  };
}

export function isDue(state: Sm2State | undefined, now: number): boolean {
  if (!state) return false;
  return (state.dueAt || 0) <= now;
}

/** 已掌握口径：连续答对 ≥ 2 且间隔 ≥ 6 天（与百词斩"长期记忆"接近） */
export function isMastered(state: Sm2State | undefined): boolean {
  return !!state && (state.reps || 0) >= 2 && (state.intervalMin || 0) >= SECOND_INTERVAL_MIN;
}

/** 距离到期的毫秒数（已过期为 0） */
export function dueInMs(state: Sm2State | undefined, now: number): number {
  if (!state) return 0;
  return Math.max(0, (state.dueAt || now) - now);
}

/**
 * 把间隔渲染成人话（中/英）。
 * 例：10 分钟 / 1 天 / 6 天 / 23 天
 */
export function formatInterval(minutes: number, lang: 'zh' | 'en' = 'zh'): string {
  const m = Math.max(0, Math.round(minutes || 0));
  if (m < 60) return lang === 'en' ? `${m} min` : `${m} 分钟`;
  if (m < 24 * 60) {
    const h = Math.round(m / 60);
    return lang === 'en' ? `${h} h` : `${h} 小时`;
  }
  const d = Math.round(m / (24 * 60));
  return lang === 'en' ? `${d} d` : `${d} 天`;
}

/** 状态 → 「下次复习」文案 */
export function dueLabel(state: Sm2State | undefined, lang: 'zh' | 'en' = 'zh'): string {
  if (!state) return lang === 'en' ? 'not started' : '未开始';
  return formatInterval(state.intervalMin, lang);
}
