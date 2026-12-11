/**
 * 闯关页的存储层（SM-2 状态 + 每日配额）—— 2026-12-10。
 *
 * 独立命名空间 `learn-sm2-v1`，**不写**老的 `learn-progress`：
 *   老翻卡页的 SrsState 是 {stage,dueAt,...}，没有 ease；两个引擎写同一份状态
 *   必然互相踩（一个按表推间隔、一个按 EF 推）。在把老页迁过来之前，两套分开存，
 *   闯关页的复习队列只看自己的状态，语义自洽。迁移计划写进文档「已知限制」。
 *
 * 每日配额：新词默认 12（与老页 DAILY_NEW_LIMIT 同口径，用户不困惑），
 * 复习上限 = 新词 × 2.5（下限 20），也与老页一致。
 */
import Taro from '@tarojs/taro';
import { isDue, isMastered, newSm2State, sm2Next, type Sm2Quality, type Sm2State } from './sm2';

export const SM2_STORAGE_KEY = 'learn-sm2-v1';

export interface DrillStore {
  v: 1;
  words: Record<string, Sm2State>;
  /** 当日日期（YYYY-MM-DD，本地时区） */
  dailyDate?: string;
  dailyNew?: number;
  dailyReview?: number;
  /** 已完成的轮次数（用于题型错位，避免同一个词永远同一种题） */
  rounds?: number;
}

export const DAILY_NEW_DEFAULT = 12;

function emptyStore(): DrillStore {
  return { v: 1, words: {}, rounds: 0 };
}

function todayKey(now: number): string {
  const d = new Date(now);
  const m = `${d.getMonth() + 1}`.padStart(2, '0');
  const day = `${d.getDate()}`.padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

export function readDrillStore(): DrillStore {
  try {
    const raw = Taro.getStorageSync(SM2_STORAGE_KEY);
    if (!raw) return emptyStore();
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || !parsed.words) return emptyStore();
    return { ...emptyStore(), ...parsed, v: 1 };
  } catch (err) {
    console.warn('[wordDrill] read store failed:', err);
    return emptyStore();
  }
}

export function writeDrillStore(store: DrillStore): void {
  try {
    Taro.setStorageSync(SM2_STORAGE_KEY, store);
  } catch (err) {
    console.warn('[wordDrill] write store failed:', err);
  }
}

export function getSm2(wordId: string): Sm2State | undefined {
  return readDrillStore().words[wordId];
}

export function getAllSm2(): Record<string, Sm2State> {
  return readDrillStore().words || {};
}

export interface GradeResult {
  state: Sm2State;
  /** 这个词之前有没有学习记录（决定算新词还是复习） */
  isNew: boolean;
}

/** 记一次作答：写 SM-2 状态 + 当日配额 */
export function gradeDrill(wordId: string, q: Sm2Quality, now: number = Date.now()): GradeResult {
  const store = readDrillStore();
  const prev = store.words[wordId];
  const next = sm2Next(prev, q, now);
  store.words[wordId] = next;
  const today = todayKey(now);
  if (store.dailyDate !== today) {
    store.dailyDate = today;
    store.dailyNew = 0;
    store.dailyReview = 0;
  }
  if (!prev) store.dailyNew = (store.dailyNew || 0) + 1;
  else store.dailyReview = (store.dailyReview || 0) + 1;
  writeDrillStore(store);
  return { state: next, isNew: !prev };
}

/** 只记「本轮过了哪些词」，不动 SRS（用于轮次错位） */
export function finishRound(): number {
  const store = readDrillStore();
  store.rounds = (store.rounds || 0) + 1;
  writeDrillStore(store);
  return store.rounds;
}

export function getRound(): number {
  return readDrillStore().rounds || 0;
}

export interface SessionOptions {
  newLimit?: number;
  reviewLimit?: number;
  now?: number;
}

export interface SessionResult {
  /** 复习词（到期优先，按到期时间升序） */
  reviewWords: string[];
  /** 新词（按词表顺序） */
  newWords: string[];
  /** 今日剩余新词额度 */
  newQuotaLeft: number;
  /** 今日剩余复习额度 */
  reviewQuotaLeft: number;
}

/**
 * 今天的队列：到期复习优先，再接新词。
 * 到期判据是**独立状态**：isDue(state, now)。
 */
export function buildSession(wordIds: string[], opts: SessionOptions = {}): SessionResult {
  const now = opts.now ?? Date.now();
  const newLimit = opts.newLimit ?? DAILY_NEW_DEFAULT;
  const reviewLimit = opts.reviewLimit ?? Math.max(20, Math.round(newLimit * 2.5));
  const store = readDrillStore();
  const today = todayKey(now);
  const usedNew = store.dailyDate === today ? store.dailyNew || 0 : 0;
  const usedReview = store.dailyDate === today ? store.dailyReview || 0 : 0;
  const newQuota = Math.max(0, newLimit - usedNew);
  const reviewQuota = Math.max(0, reviewLimit - usedReview);

  const due: Array<{ id: string; dueAt: number }> = [];
  const fresh: string[] = [];
  for (const id of wordIds) {
    const st = store.words[id];
    if (!st) fresh.push(id);
    else if (isDue(st, now)) due.push({ id, dueAt: st.dueAt });
  }
  due.sort((a, b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id));
  const reviewWords = due.slice(0, reviewQuota).map((d) => d.id);
  const newWords = fresh.slice(0, newQuota);
  return {
    reviewWords,
    newWords,
    newQuotaLeft: Math.max(0, newQuota - newWords.length),
    reviewQuotaLeft: Math.max(0, reviewQuota - reviewWords.length)
  };
}

export interface DrillStats {
  total: number;
  learned: number;
  mastered: number;
  due: number;
}

export function getStats(wordIds: string[], now: number = Date.now()): DrillStats {
  const words = readDrillStore().words;
  let learned = 0;
  let mastered = 0;
  let due = 0;
  for (const id of wordIds) {
    const st = words[id];
    if (!st) continue;
    learned += 1;
    if (isMastered(st)) mastered += 1;
    if (isDue(st, now)) due += 1;
  }
  return { total: wordIds.length, learned, mastered, due };
}

/** 首次进入用的空状态（测试与页面共用，避免两处写死） */
export function ensureNewState(now: number = Date.now()): Sm2State {
  return newSm2State(now);
}
