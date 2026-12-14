/**
 * 自适应练习规划器（2026-12-14）。
 *
 * ## 要解决的问题
 *
 * 改前题库的做题方式是「一道一道点」：用户在题目列表里自己挑下一题。
 * 于是「学得怎么样」完全由用户自己决定 —— 想练的没练，不想练的反复练。
 *
 * 改后：**每个科目一个入口，点一次直接开练**，下一题由系统按下面的规则排：
 *
 *   1. 刚答错        → 同知识点、难度不高于上一题的题（立即补练）
 *   2. 还有错题没改  → 先清错题（按错得次数多 → 正确率低排序）
 *   3. 连对到阈值    → 换题型（阈值 `ADAPTIVE_TYPE_SWITCH_STREAK`）
 *   4. 连对更多      → 升难度（阈值 `ADAPTIVE_DIFFICULTY_UP_STREAK`）
 *   5. 没有错题      → 没做过的题（先易后难）
 *   6. 兜底          → 正确率最低的题（掌握度最低的先练）
 *
 * 规则 2 在规则 3/4 之前，是刻意的：**错题优先于升级**。
 * 用户还欠着薄弱点时先清欠账，等欠账清完（连对累积起来）才开始换题型/加难度 ——
 * 顺序反过来会让错题永远轮不到（每次都在「升级」，错题被饿死）。
 *
 * ## 诚实降级
 *
 * 内置题库目前 100% 是单选（196 题实测，见 `report/`），多数科目只有 2 道题。
 * ⇒ 「连对就换题型」在绝大多数科目**物理上做不到**。
 * 本模块不假装做到：换型/升难度的候选为空时，**如实记一条降级**（`downgrades`），
 * 由界面照实告诉用户「这个科目只有这一种题型，连对后改为推进难度」。
 *
 * ## 纯函数约定
 *
 * 本文件是**判定逻辑的唯一真源**：应用侧（题库页）与门禁侧
 * （`.tools/verify-question-adaptive.mjs`）都调用同一批函数，
 * 门禁用构造输入直接断言行为 —— 不许用「读源码正则」守行为。
 *
 * ★ **完全确定性**：没有 `Math.random()`，同一输入永远给同一结果。
 *   随机会让「这一题为什么是这一题」无法复盘，也会让门禁没法断言。
 */
import type { ExamSystem, Question, QuestionType } from '@/types/questionBank';
import { EXAM_SYSTEMS } from '@/types/questionBank';
import type { ProgressEntry } from '@/data/questionBankProgress';

/** 连对几题开始换题型 */
export const ADAPTIVE_TYPE_SWITCH_STREAK = 2;
/** 连对几题开始升难度 */
export const ADAPTIVE_DIFFICULTY_UP_STREAK = 3;
/** 错题的「尚未纠正」线：正确率低于它就算还欠着（曾答错 + 正确率低） */
export const ADAPTIVE_REVIEW_CORRECT_RATE = 0.7;

/** 这一题为什么被选中（界面照实显示，不做营销） */
export type AdaptiveReason =
  /** 上一题答错 → 同知识点补练 */
  | 'wrong-followup'
  /** 待复习错题（曾答错且未纠正） */
  | 'weak-point'
  /** 连对到阈值 → 换题型 */
  | 'type-switch'
  /** 连对更多 → 升难度 */
  | 'difficulty-up'
  /** 没做过的题 */
  | 'unseen'
  /** 兜底：掌握度最低 */
  | 'spaced'
  /** 该科目的题都出过了 */
  | 'pool-exhausted';

/** 想做的升级做不到 —— 如实登记，界面照实说 */
export type AdaptiveDowngrade =
  /** 该科目没有第二种题型 ⇒ 换型不可行 */
  | 'no-other-type'
  /** 没有更难的题 ⇒ 升难度不可行 */
  | 'no-higher-difficulty'
  /** 没有同知识点的题可补练 */
  | 'no-related-question'
  /** 同知识点有题，但都比刚做的那题难 ⇒ 降不下来 */
  | 'no-lower-difficulty';

/** 一次练习会话的状态（纯数据，可序列化） */
export interface AdaptiveSession {
  examSystem: ExamSystem;
  subject: string;
  /** 本轮已出过的题 id（保证同一轮不重复出题） */
  served: string[];
  /** 当前连对数 */
  streak: number;
  /** 上一题的 id */
  lastQuestionId: string | null;
  /** 上一题的题型 */
  lastType: QuestionType | null;
  /** 上一题的难度 */
  lastDifficulty: number | null;
  /** 上一题是否答对（null = 本轮还没答过） */
  lastCorrect: boolean | null;
}

export interface AdaptivePlan {
  /** 下一题（null = 该科目的题都出过了） */
  question: Question | null;
  reason: AdaptiveReason;
  /** 想做但做不到的升级（空数组 = 全部做到了） */
  downgrades: AdaptiveDowngrade[];
  /** 出这一题之后，该科目还剩几道没出过的 */
  remaining: number;
}

export interface AdaptivePlanInput {
  session: AdaptiveSession;
  /** 该科目的全部候选题 */
  questions: Question[];
  /** 答题记录（累计） */
  entries: ProgressEntry[];
}

/** 科目入口的一行（题库页「按科目开始练习」用） */
export interface SubjectOption {
  examSystem: ExamSystem;
  subject: string;
  /** 该科目总题数 */
  total: number;
  /** 待复习（曾答错且未纠正）的题数 */
  due: number;
  /** 答过的题数 */
  answered: number;
  /** 该科目出现过的题型 */
  types: QuestionType[];
  /** 只有一种题型 ⇒ 连对后换不了型（界面要如实说明） */
  singleType: boolean;
}

/** 新建一次会话（还没出题） */
export function createAdaptiveSession(examSystem: ExamSystem, subject: string): AdaptiveSession {
  return {
    examSystem,
    subject,
    served: [],
    streak: 0,
    lastQuestionId: null,
    lastType: null,
    lastDifficulty: null,
    lastCorrect: null
  };
}

/** 累计正确率（没答过 = 0） */
export function correctRateOf(entry: ProgressEntry | undefined): number {
  if (!entry || entry.attempts <= 0) return 0;
  return entry.correctCount / entry.attempts;
}

/**
 * 「这道题还欠着吗」——曾答错且还没纠正。
 * 口径：错过（wrongCount > 0）且（最近一次仍错 或 累计正确率低于 0.7）。
 * 只错过一次、后来一直答对的题不算欠账（否则会一直顶上来）。
 */
export function isDueForReview(entry: ProgressEntry | undefined): boolean {
  if (!entry || entry.wrongCount <= 0) return false;
  if (entry.lastCorrect === false) return true;
  return correctRateOf(entry) < ADAPTIVE_REVIEW_CORRECT_RATE;
}

function sharesTag(a: Question, b: Question): boolean {
  const tags = a.knowledgeTags || [];
  if (tags.length === 0) return false;
  const other = b.knowledgeTags || [];
  return tags.some((t) => other.includes(t));
}

/** 稳定排序：先按 id 升序（同样条件下永远选同一道题） */
function byId(a: Question, b: Question): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 难度升序，其次 id 升序（先易后难） */
function byDifficultyThenId(a: Question, b: Question): number {
  if (a.difficulty !== b.difficulty) return a.difficulty - b.difficulty;
  return byId(a, b);
}

/** 错题排序：错得多的先练，其次正确率低的先练 */
function byDueWeight(entryMap: Map<string, ProgressEntry>): (a: Question, b: Question) => number {
  return (a, b) => {
    const ea = entryMap.get(a.id);
    const eb = entryMap.get(b.id);
    const wa = ea ? ea.wrongCount : 0;
    const wb = eb ? eb.wrongCount : 0;
    if (wa !== wb) return wb - wa;
    const ra = correctRateOf(ea);
    const rb = correctRateOf(eb);
    if (ra !== rb) return ra - rb;
    return byDifficultyThenId(a, b);
  };
}

/** 兜底排序：掌握度最低（正确率最低）的先练 */
function byMastery(entryMap: Map<string, ProgressEntry>): (a: Question, b: Question) => number {
  return (a, b) => {
    const ra = correctRateOf(entryMap.get(a.id));
    const rb = correctRateOf(entryMap.get(b.id));
    if (ra !== rb) return ra - rb;
    return byDifficultyThenId(a, b);
  };
}

/**
 * 排下一题。
 *
 * 规则顺序见文件头。返回的 `question` 为 null 表示该科目的题都出过了
 * （`reason = 'pool-exhausted'`），界面应给出「本轮练完」的出口而不是空白。
 */
export function planNextQuestion(input: AdaptivePlanInput): AdaptivePlan {
  const { session } = input;
  const questions = input.questions;
  const served = new Set(session.served);
  const pool = questions.filter((q) => !served.has(q.id));
  if (pool.length === 0) {
    return { question: null, reason: 'pool-exhausted', downgrades: [], remaining: 0 };
  }

  const entryMap = new Map<string, ProgressEntry>();
  for (const e of input.entries) entryMap.set(e.questionId, e);

  const last = session.lastQuestionId
    ? questions.find((q) => q.id === session.lastQuestionId) || null
    : null;
  const downgrades: AdaptiveDowngrade[] = [];

  /* 规则 1：刚答错 → 同知识点、难度不高于上一题的题（立即补练） */
  if (session.lastCorrect === false && last) {
    const related = pool.filter((q) => sharesTag(q, last));
    if (related.length > 0) {
      const easier = related.filter((q) => q.difficulty <= last.difficulty);
      if (easier.length > 0) {
        return {
          question: [...easier].sort(byDifficultyThenId)[0],
          reason: 'wrong-followup',
          downgrades,
          remaining: pool.length - 1
        };
      }
      downgrades.push('no-lower-difficulty');
      return {
        question: [...related].sort(byDifficultyThenId)[0],
        reason: 'wrong-followup',
        downgrades,
        remaining: pool.length - 1
      };
    }
    downgrades.push('no-related-question');
  }

  /* 规则 2：还有错题没改 → 先清错题（错题优先于升级，避免薄弱点被饿死） */
  const due = pool.filter((q) => isDueForReview(entryMap.get(q.id)));
  if (due.length > 0) {
    return {
      question: [...due].sort(byDueWeight(entryMap))[0],
      reason: 'weak-point',
      downgrades,
      remaining: pool.length - 1
    };
  }

  /* 规则 3：连对到阈值 → 换题型 */
  if (session.streak >= ADAPTIVE_TYPE_SWITCH_STREAK && session.lastType) {
    const otherType = pool.filter((q) => q.type !== session.lastType);
    if (otherType.length > 0) {
      return {
        question: [...otherType].sort(byDifficultyThenId)[0],
        reason: 'type-switch',
        downgrades,
        remaining: pool.length - 1
      };
    }
    /* 该科目只有这一种题型 ⇒ 换不了，如实登记（不假装换型） */
    downgrades.push('no-other-type');
  }

  /* 规则 4：连对更多 → 升难度 */
  if (session.streak >= ADAPTIVE_DIFFICULTY_UP_STREAK && session.lastDifficulty != null) {
    const lastDifficulty = session.lastDifficulty;
    const harder = pool.filter((q) => q.difficulty > lastDifficulty);
    if (harder.length > 0) {
      return {
        question: [...harder].sort(byDifficultyThenId)[0],
        reason: 'difficulty-up',
        downgrades,
        remaining: pool.length - 1
      };
    }
    downgrades.push('no-higher-difficulty');
  }

  /* 规则 5：没做过的题（先易后难） */
  const unseen = pool.filter((q) => {
    const e = entryMap.get(q.id);
    return !e || e.attempts === 0;
  });
  if (unseen.length > 0) {
    return {
      question: [...unseen].sort(byDifficultyThenId)[0],
      reason: 'unseen',
      downgrades,
      remaining: pool.length - 1
    };
  }

  /* 规则 6：兜底 —— 掌握度最低的先练 */
  return {
    question: [...pool].sort(byMastery(entryMap))[0],
    reason: 'spaced',
    downgrades,
    remaining: pool.length - 1
  };
}

/** 答完一题后推进会话（连对 +1 / 答错清零；已出过的题记入 served） */
export function applyAnswer(session: AdaptiveSession, question: Question, correct: boolean): AdaptiveSession {
  return {
    ...session,
    served: session.served.includes(question.id) ? session.served.slice() : [...session.served, question.id],
    streak: correct ? session.streak + 1 : 0,
    lastQuestionId: question.id,
    lastType: question.type,
    lastDifficulty: question.difficulty,
    lastCorrect: correct
  };
}

/**
 * 科目入口列表（题库页「按科目开始练习」的数据源）。
 *
 * 排序：体系按 `EXAM_SYSTEMS` 的既定顺序，同体系内题多的先排。
 * 计数全部**派生**自题目与答题记录，不手写。
 */
export function subjectOptions(questions: Question[], entries: ProgressEntry[]): SubjectOption[] {
  const entryMap = new Map<string, ProgressEntry>();
  for (const e of entries) entryMap.set(e.questionId, e);

  const acc = new Map<string, SubjectOption>();
  for (const q of questions) {
    const key = `${q.examSystem} ${q.subject}`;
    let opt = acc.get(key);
    if (!opt) {
      opt = {
        examSystem: q.examSystem,
        subject: q.subject,
        total: 0,
        due: 0,
        answered: 0,
        types: [],
        singleType: true
      };
      acc.set(key, opt);
    }
    opt.total += 1;
    if (!opt.types.includes(q.type)) opt.types.push(q.type);
    const e = entryMap.get(q.id);
    if (e && e.attempts > 0) opt.answered += 1;
    if (isDueForReview(e)) opt.due += 1;
  }

  const list = [...acc.values()];
  for (const opt of list) {
    opt.types.sort();
    opt.singleType = opt.types.length <= 1;
  }
  const sysOrder = new Map(EXAM_SYSTEMS.map((s, i) => [s, i]));
  return list.sort((a, b) => {
    const sa = sysOrder.get(a.examSystem) ?? 99;
    const sb = sysOrder.get(b.examSystem) ?? 99;
    if (sa !== sb) return sa - sb;
    if (a.total !== b.total) return b.total - a.total;
    return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0;
  });
}

/** 只有单一题型的科目数（界面用来如实说明「换不了型」） */
export function singleTypeSubjectCount(options: SubjectOption[]): number {
  return options.filter((o) => o.singleType).length;
}
