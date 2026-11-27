/**
 * 词汇记忆的间隔重复（SRS）—— 百词斩式四档评分 + Leitner 间隔。
 *
 * 为什么单独一个文件（2026-11-27）：学习页重组为「语言学习 / 学科学习」两条赛道后，
 * 词汇记忆从"课程详情里翻两下卡片"变成了**独立的一等公民**：每天有到期复习队列。
 * 而"今天该学哪些词"这件事必须**纯函数可测**（门禁要能编译后直接跑断言），
 * 所以核心逻辑不依赖 Taro/React，只有读写存储的部分才碰 Taro。
 *
 * 口径（与百词斩一致的四档）：
 *   forgot 忘了   → 阶段清零，10 分钟后当天再见
 *   hard  有点难 → 阶段不升，1 天后
 *   good  记住了 → 阶段 +1，按间隔表推
 *   easy  太简单 → 阶段 +2，直接跳一档
 *
 * 阶段间隔表（stage → 下次到期）：10min / 1d / 2d / 4d / 7d / 15d / 30d。
 * stage 0 放 10 分钟是刻意的：百词斩的"忘了"必须在**本次学习内**再遇到一次，
 * 否则当天就学了个寂寞。
 */

/** 学习赛道（2026-11-27）：学习页的两条主线 */
export type LearnTrack = 'language' | 'subject';

/** 四档评分 */
export type SrsGrade = 'forgot' | 'hard' | 'good' | 'easy';

/** 单个词的记忆状态 */
export interface SrsState {
  /** 记忆阶段（0 = 未掌握；≥1 = 已进入间隔表） */
  stage: number;
  /** 下次到期时间戳（ms） */
  dueAt: number;
  /** 遗忘次数（被评 forgot 的次数） */
  lapses: number;
  /** 连续答对次数 */
  streak: number;
  /** 最近一次评分 */
  lastGrade?: SrsGrade;
  /** 最近一次评分时间 */
  lastAt: number;
}

export const MINUTE = 60 * 1000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * 间隔表：stage i 的下次间隔。
 * stage 0 = 10 分钟（当天重来），之后 1/2/4/7/15/30 天。
 */
export const SRS_INTERVALS: number[] = [10 * MINUTE, DAY, 2 * DAY, 4 * DAY, 7 * DAY, 15 * DAY, 30 * DAY];

/** 初始状态 */
export function newSrsState(now: number): SrsState {
  return { stage: 0, dueAt: now, lapses: 0, streak: 0, lastAt: 0 };
}

/** 间隔表取不到时兜底到最后一档（阶段不会越界到未知间隔） */
export function srsIntervalMs(stage: number): number {
  if (!Number.isFinite(stage) || stage < 0) return SRS_INTERVALS[0];
  const i = Math.floor(stage);
  return i < SRS_INTERVALS.length ? SRS_INTERVALS[i] : SRS_INTERVALS[SRS_INTERVALS.length - 1];
}

/**
 * 按评分推进状态（纯函数）。
 *
 * 规则：
 *  - forgot：阶段清零、遗忘 +1、连击清零；10 分钟后重来（当天内还会遇到）
 *  - hard ：阶段不变、连击不变；1 天后（阶段 0 时同样 10 分钟后，因为还没学会）
 *  - good ：阶段 +1、按新阶段间隔
 *  - easy ：阶段 +2、按新阶段间隔（直接跳一档，答得太快就该更早再见）
 */
export function srsNext(prev: SrsState | undefined, grade: SrsGrade, now: number): SrsState {
  const base: SrsState = prev ? { ...prev } : newSrsState(now);
  const stage = Math.max(0, Math.floor(base.stage || 0));
  if (grade === 'forgot') {
    return { ...base, stage: 0, lapses: base.lapses + 1, streak: 0, lastGrade: grade, lastAt: now, dueAt: now + SRS_INTERVALS[0] };
  }
  if (grade === 'hard') {
    // 阶段不升，但也不能退：已到 stage 0 的「有点难」仍按 10 分钟后重来
    const nextStage = stage;
    return { ...base, stage: nextStage, lastGrade: grade, lastAt: now, dueAt: now + srsIntervalMs(nextStage) };
  }
  if (grade === 'good') {
    const nextStage = stage + 1;
    return { ...base, stage: nextStage, streak: base.streak + 1, lastGrade: grade, lastAt: now, dueAt: now + srsIntervalMs(nextStage) };
  }
  // easy
  const nextStage = stage + 2;
  return { ...base, stage: nextStage, streak: base.streak + 1, lastGrade: grade, lastAt: now, dueAt: now + srsIntervalMs(nextStage) };
}

/** 是否到期可复习 */
export function isDue(state: SrsState | undefined, now: number): boolean {
  if (!state) return false;
  return (state.dueAt || 0) <= now;
}

/** 是否已"掌握"（进入间隔表的第 3 档及以上 ⇒ 间隔 ≥4 天） */
export function isMastered(state: SrsState | undefined): boolean {
  return !!state && (state.stage || 0) >= 3;
}

/** 该词下一档的可点选项（供 UI 展示"多久后再见"） */
export function nextDueLabel(state: SrsState | undefined, now: number): number {
  return Math.max(0, (state?.dueAt || now) - now);
}

/* ------------------------------------------------------------------ *
 * 存储相关放在 utils/learn.ts（那里已有 readLearnStore / writeLearnStore）。
 * 本文件**刻意不依赖 Taro/React**：核心判定必须是纯函数，
 * 门禁才能编译后直接跑断言（compile → require → 调 srsNext 比对间隔表）。
 * ------------------------------------------------------------------ */

