/**
 * 语言学习进度（MVP）：本地 storage 持久化，结构向后兼容云同步。
 * - progress: 课程 -> 已掌握词
 * - streak.days: 学习打卡日期（yyyy-mm-dd，保留 180 天）；可为 string（旧）或 StreakDay（新，带 frozen/makeup 标记）
 * - streak.freeze / streak.makeup: 冻结卡与补签记录（L-01 / L-02）
 */
import Taro from '@tarojs/taro';
import dayjs from 'dayjs';
import {
  LEARN_LANGS,
  LEARN_WORD_BOOKS,
  LearnLangId,
  type LearnCourse,
  type LearnWord,
  type LearnTextbook,
  type LearnWordBook,
  type LearnModuleId,
  learnCourseTitle
} from '@/data/learn';
import { createQuestionBankProgress, type ProgressStorage } from '@/data/questionBankProgress';
import type { Question } from '@/types/questionBank';
import { createStreakEngine, toStreakDateStr } from './readStreak';
import { currentMonth } from './date';
import { runtimeIsEn } from './langRuntime';
import {
  srsNext,
  isDue,
  isMastered,
  isInRelearnWindow,
  SRS_INTERVALS,
  type LearnTrack,
  type SrsGrade,
  type SrsState
} from './learnSrs';

/** 语种 id 类型：对外转发导出，页面可直接从 utils/learn 引用 */
export type { LearnLangId };
export type { LearnTrack, SrsGrade, SrsState };
export { SRS_INTERVALS, srsNext, isDue, isMastered, isInRelearnWindow };

const LEARN_STORE_KEY = 'learnStore';
const DAY_LIMIT = 180;
/** 冻结卡：每连续满 7 天发 1 张（具名化既有内联魔法数，数值不变） */
const LEARN_FREEZE_INTERVAL_DAYS = 7;
/** 冻结卡持有上限（具名化既有内联魔法数，数值不变） */
const LEARN_FREEZE_MAX_CARDS = 2;

export interface CourseProgress {
  /**
   * 已掌握的词 id —— **只增不减**的掌握集（2026-11-29 审计 P1-1）。
   * 为什么单调：解锁门用这个集合判「本课已通关」，若它能被「忘了 / 有点难」删掉，
   * 用户复习一次就会把已通关的课打回未通关 ⇒ **下一关重新上锁、路径倒退**。
   * 「还没记住」不再删除掌握集，改记到 forgotten 里。
   */
  learned: string[];
  /** 记为「还没记住」的词 id（可增可减；掌握集单调，遗忘另记） */
  forgotten?: string[];
  lastAt?: string;
  completed?: boolean;
}

/** 打卡日：旧数据为 string，新数据为 StreakDay；读取时统一归一化 */
export interface StreakDay {
  /** 'YYYY-MM-DD' */
  date: string;
  /** true = 由冻结卡补入（PRD L-01） */
  frozen?: boolean;
  /** true = 由补签补入（PRD L-02） */
  makeup?: boolean;
}

/** 冻结卡：每连续满 7 天发 1 张，最多持有 2 张 */
export interface StreakFreeze {
  /** 当前持有张数（0~2） */
  cards: number;
  /** 累计已发放张数（用于按连续天数幂等发卡） */
  granted: number;
  /** 已消耗冻结卡覆盖的日期 */
  usedDates: string[];
}

/** 补签：自然月 1 次，自然月 1 号重置（PRD Q6） */
export interface MakeupRecord {
  /** 'YYYY-MM' */
  month: string;
  used: number;
  dates: string[];
}

/** settleStreakOnOpen 的返回，供页面做 toast */
export interface SettleResult {
  /** 本次自动消耗了冻结卡的日期 */
  frozenDates: string[];
  /** 本次发放的冻结卡数 */
  grantedCards: number;
  /** 是否发生状态变化（供 toast） */
  changed: boolean;
}

export interface LearnStore {
  progress: Record<string, CourseProgress>;
  streak: {
    /** 打卡日：string（旧）或 StreakDay（新）混合，向后兼容 */
    days: Array<string | StreakDay>;
    freeze?: StreakFreeze;
    makeup?: MakeupRecord;
  };
  activeLang?: LearnLangId;
  /**
   * 每个语种**当前选中的教材 id**（2026-12-02 教材维度新增，向后兼容：可缺省）。
   * 为什么按语种各存一份：用户可能「英语用会话进阶、日语用基础入门」，
   * 教材选择是**每语种独立**的偏好，不是全局一份。
   * 缺省时按 `getActiveTextbookId` 回退到该语种的第一本（默认教材）⇒ 老用户零迁移。
   */
  activeTextbook?: Partial<Record<LearnLangId, string>>;
  /**
   * 每个语种**当前选中的单词书 id**（2026-12-02 单词书维度新增，向后兼容：可缺省）。
   * 为什么按语种各存一份：单词书和教材一样是**每语种独立**的偏好
   * （英语背「高频常用」、日语背「核心基础」互不影响）。
   * 缺省时按 `getActiveWordBookId` 回退到该语种的第一本 ⇒ 老用户零迁移。
   */
  activeWordBook?: Partial<Record<LearnLangId, string>>;
  /** 练习统计（语法/听力/口语）：courseId -> 各类最高得分 */
  drill?: Record<string, Partial<Record<DrillKind, number>>>;
  /**
   * 显式的"练过哪些模块"标记（★ 2026-12-02）。
   * 没有它就只能靠"记录里有没有这个 key"来猜，而旧结构会给未练的 kind 写 0 占位
   * ⇒ 猜不出"没练过"。旧数据没有这个字段 ⇒ 回退到"分数 > 0 才算练过"。
   */
  drillDone?: Record<string, DrillKind[]>;
  /** 词汇记忆状态（SRS）：wordId -> 记忆阶段/到期时间（2026-11-27 新增，向后兼容：可缺省） */
  words?: Record<string, import('./learnSrs').SrsState>;
  /** 学习板块（2026-11-27）：语言学习 / 学科学习 的当前板块 */
  track?: import('./learnSrs').LearnTrack;
  /** 累计经验（2026-11-27）：多邻国式激励；只在真实学习动作后累加，不做假分 */
  xp?: number;
  /**
   * 每日新词配额（2026-11-29 审计 P1-2）：按**日历日**记当日已发的新词数。
   * 为什么要有：改前 DAILY_NEW_LIMIT 只作用于「还没有 SRS 状态」的词 ⇒
   * 学完 12 个新词后再取队列又是 12 个新词 ⇒ 同一天可以无限灌新词（等于没记）。
   * 日期不同 ⇒ 计数自动归零（新的一天重新给配额）。
   */
  dailyNewDate?: string;
  dailyNewCount?: number;
  /** 每日复习配额（与新词分开限额，避免复习把当天额度吃光） */
  dailyReviewDate?: string;
  dailyReviewCount?: number;
  /**
   * 用户自选的**每日新词量**（2026-12-02，向后兼容：可缺省 ⇒ DAILY_NEW_LIMIT）。
   * 为什么可调：对标行业做法（百词斩可自定义每日学习词数；墨墨把新词上限做成付费点）——
   * 词书难度/用户可用时间不同，固定 12/天对零基础偏多、对备考偏少。
   * 只开放新词量一个旋钮：复习上限由它推导（见 getDailyReviewLimit），
   * 避免给用户两个互相牵制的数字。
   */
  dailyNewLimit?: number;
}

/**
 * 练习类型：语法 / 单词 / 写作 / 听力 / 口语。
 *
 * ★ 2026-12-02：新增 `writing`（写作模块）。`words`（单词卡自测）不记分
 * —— 单词的掌握度记在 `progress[courseId].learned` 里，不是"练习分数"。
 */
export type DrillKind = 'grammar' | 'writing' | 'listening' | 'speaking';

/* ------------------------------------------------------------------ *
 * 本地双语字典（2026-11-29 审计 P1-7：英文界面漏中文）
 * ------------------------------------------------------------------ *
 * 为什么不进 src/store/language.ts：本轮那个文件由另一条会话持有未提交改动，
 * 此刻往里插键，提交时只能连带把对方未完成的键一起入库（项目里已因此返工过一次）。
 * 同款范式见 src/pages/mine/feedbackText.ts。
 *
 * 改前是什么行为：getRecommendedPath 返回的 reason 是硬编码中文
 * （「已掌握 3/6 词，接着学完这课」…），title 用的是课程的中文名 ⇒
 * 英文界面下整块「推荐路径」露中文。
 */
export type LearnUiLang = 'zh' | 'en';

export interface LearnTextPack {
  /** 续学：已掌握 n/m 词 */
  pathContinue: string;
  /** 复习：隔了 n 天没复习 */
  pathReview: string;
  /** 推进下一课 */
  pathNext: string;
  /** 零基础起步 */
  pathStart: string;
  /** 题库进度读不出来（失败态，不是白屏） */
  qbProgressBroken: string;
  /** 本地题库组不出卷时的引导 */
  mockExamNoBank: string;
  /** 「还没记住」的词数提示 */
  forgottenHint: string;
  /** 词汇卡发音按钮（无障碍标签） */
  wordSpeak: string;
  /** 巩固轮标题：本轮已学完，再练一遍刚学的词 */
  consolidateTitle: string;
  /** 巩固轮提示：这一轮不消耗当日新词/复习额度 */
  consolidateHint: string;
  /** 今日新词额度已用完 */
  quotaNewDone: string;
  /** 今日复习额度已用完 */
  quotaReviewDone: string;
  /** 今天的队列一开始就是空的（如实说明，不假装「学完了」） */
  queueEmptyToday: string;
  /* ---- 教材 / 模块（2026-12-02 教材维度） ---- */
  /** 教材选择器标题 */
  textbookTitle: string;
  /** 教材选择器说明 */
  textbookHint: string;
  /** 语法模块 */
  moduleGrammar: string;
  /** 单词模块 */
  moduleWords: string;
  /** 写作模块 */
  moduleWriting: string;
  /** 听力模块 */
  moduleListening: string;
  /** 口语模块 */
  moduleSpeaking: string;
  /** 写作模块的提示语 */
  writingHint: string;
  /** 写作输入框占位符 */
  writingPlaceholder: string;
  /** 写作提交按钮 */
  writingSubmit: string;
  /** 写作得分 */
  writingScore: string;
  /** 写作完成 */
  writingDone: string;
  /** 写作没写内容 */
  writingEmpty: string;
  /** 写作鼓励（达标） */
  writingGood: string;
  /** 写作鼓励（接近） */
  writingClose: string;
  /** 写作鼓励（差距大） */
  writingRetry: string;
  /* ---- 模块（2026-12-02） ---- */
  /** 模块进度的「已练/总数」 */
  moduleProgress: string;
  /** 模块还没开始练 */
  moduleNotStarted: string;
  /** 模块最佳分 */
  moduleBest: string;
  /** 开始练习该模块 */
  moduleStart: string;
  /** 词汇页的语种切换说明 */
  wordsLangHint: string;
  /** 练习热力图（2026-12-03）：按天统计答题次数 */
  heatmapTitle: string;
  heatmapRange: string;
  heatmapEmpty: string;
  heatmapLegendLess: string;
  heatmapLegendMore: string;
  heatmapActiveDays: string;
  /* ---- 每日词量 / 错词本（2026-12-02） ---- */
  /** 每日新词量 chip：每日 {n} 词 */
  quotaChip: string;
  /** 每日新词量选择器标题 */
  quotaPickTitle: string;
  /** 错词本入口：错词本 {n} */
  wrongBook: string;
  /** 错词本标题（练习中） */
  wrongPracticeTitle: string;
  /** 练这 n 个错词 */
  wrongPracticeBtn: string;
  /** 错词本为空 */
  wrongEmpty: string;
  /** 错词本说明（什么词会进来、怎么出去） */
  wrongHint: string;
}

export const LEARN_TEXT: Record<LearnUiLang, LearnTextPack> = {
  zh: {
    pathContinue: '已掌握 {learned}/{total} 词，接着学完这课',
    pathReview: '隔了 {days} 天没复习，巩固 {learned} 个词',
    pathNext: '当前级别推进下一课，循序渐进',
    pathStart: '零基础从这里开口，先迈出第一步',
    qbProgressBroken: '题库练习进度读取失败（数据损坏或版本不符），本板块暂不可用。',
    mockExamNoBank: '本地题库里还没有能组卷的题，先去题库导入或载入示例题。',
    forgottenHint: '还没记住 {n} 个（已排进复习）',
    wordSpeak: '朗读',
    consolidateTitle: '再来一轮',
    consolidateHint: '这一轮复习刚学过的词，不消耗今日新词额度',
    quotaNewDone: '今日新词额度已用完（{limit} 个），明天再来',
    quotaReviewDone: '今日复习额度已用完（{limit} 个）',
    queueEmptyToday: '今天没有到期的词了，明天再来',
    textbookTitle: '教材',
    textbookHint: '同一语种可换教材，进度按教材分别记录',
    moduleGrammar: '语法',
    moduleWords: '单词',
    moduleWriting: '写作',
    moduleListening: '听力',
    moduleSpeaking: '口语',
    writingHint: '按提示写一句话，写完看相似度评分',
    writingPlaceholder: '在这里写下你的句子',
    writingSubmit: '提交',
    writingScore: '相似度 {score}%',
    writingDone: '写作完成！',
    writingEmpty: '还没写内容，先写一句再提交',
    writingGood: '写得很准，表达也自然',
    writingClose: '意思对上了，措辞再打磨一下更好',
    writingRetry: '差得有点多，看看参考句怎么写的',
    moduleProgress: '{done}/{total}',
    moduleNotStarted: '未开始',
    moduleBest: '最佳 {score}%',
    moduleStart: '开始练{module}',
    wordsLangHint: '换语种',
    heatmapTitle: '练习热力图',
    heatmapRange: '近 {n} 周 · 本机记录',
    heatmapEmpty: '还没有练习记录 —— 做完第一道题就会亮起来',
    heatmapLegendLess: '少',
    heatmapLegendMore: '多',
    heatmapActiveDays: '{n} 天有练习',
    quotaChip: '每日 {n} 词 ▾',
    quotaPickTitle: '每天学几个新词？',
    wrongBook: '错词本 {n}',
    wrongPracticeTitle: '错词本',
    wrongPracticeBtn: '练这 {n} 个',
    wrongEmpty: '没有错词，继续保持',
    wrongHint: '最近标记为「忘了」的词都在这里；评「记住了」就会离开错词本'
  },
  en: {
    pathContinue: 'You have mastered {learned}/{total} words — finish this lesson',
    pathReview: '{days} days without review — refresh {learned} words',
    pathNext: 'Move on to the next lesson in this level, step by step',
    pathStart: 'Start from scratch and get your first words out',
    qbProgressBroken:
      'Question-bank progress could not be read (corrupt data or unsupported version). This section is unavailable.',
    mockExamNoBank: 'No questions in your local bank can make an exam yet — import or seed the question bank first.',
    forgottenHint: '{n} not remembered yet (queued for review)',
    wordSpeak: 'Play pronunciation',
    consolidateTitle: 'Another round',
    consolidateHint: 'This round reviews the words you just learned — no new-word quota used',
    quotaNewDone: "Today's new-word quota is used up ({limit}); come back tomorrow",
    quotaReviewDone: "Today's review quota is used up ({limit})",
    queueEmptyToday: 'No words are due today — come back tomorrow',
    textbookTitle: 'Textbook',
    textbookHint: 'Pick a textbook per language — progress is tracked separately for each',
    moduleGrammar: 'Grammar',
    moduleWords: 'Words',
    moduleWriting: 'Writing',
    moduleListening: 'Listening',
    moduleSpeaking: 'Speaking',
    writingHint: 'Write one sentence for the prompt, then check your similarity score',
    writingPlaceholder: 'Type your sentence here',
    writingSubmit: 'Submit',
    writingScore: '{score}% match',
    writingDone: 'Writing done!',
    writingEmpty: 'Nothing written yet — write a sentence and submit',
    writingGood: 'Spot on, and it reads naturally',
    writingClose: 'The meaning is right — polish the wording',
    writingRetry: 'Quite far off — look at how the reference says it',
    moduleProgress: '{done}/{total}',
    moduleNotStarted: 'Not started',
    moduleBest: 'Best {score}%',
    moduleStart: 'Practise {module}',
    wordsLangHint: 'Switch language',
    heatmapTitle: 'Practice heatmap',
    heatmapRange: 'Last {n} weeks · this device',
    heatmapEmpty: 'No practice yet — answer your first question and it lights up',
    heatmapLegendLess: 'Less',
    heatmapLegendMore: 'More',
    heatmapActiveDays: '{n} active days',
    quotaChip: '{n} new words/day ▾',
    quotaPickTitle: 'How many new words per day?',
    wrongBook: 'Wrong words {n}',
    wrongPracticeTitle: 'Wrong words',
    wrongPracticeBtn: 'Practise these {n}',
    wrongEmpty: 'No wrong words — keep it up',
    wrongHint: 'Words you last marked as forgotten live here; mark them as remembered to remove them'
  }
};

/** 取本地双语文案（{k} 占位符插值，与 store/language.ts 的 t() 同款口径） */
export function learnText(
  lang: LearnUiLang,
  key: keyof LearnTextPack,
  params?: Record<string, string | number>
): string {
  let s = LEARN_TEXT[lang][key] ?? LEARN_TEXT.zh[key];
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      s = s.split(`{${k}}`).join(String(v));
    });
  }
  return s;
}

/** 当前界面语言（读侧单点：src/utils/langRuntime.ts；不 import store ⇒ 纯工具仍可离线加载） */
export function currentLearnUiLang(): LearnUiLang {
  return runtimeIsEn() ? 'en' : 'zh';
}

/**
 * 归一化 drill 记录（★ 2026-12-02）。
 *
 * 为什么要这一步：旧版 addDrillResult 会把未练的 kind 也写成 0 占位，
 * 于是"这课练过写作"和"这课什么都没练"在存储里长得一样
 * ⇒ 模块级进度无法区分"练过但 0 分"与"没练过"。
 *
 * 规则：旧结构（四个 kind 齐全 ⇒ 说明是占位写出来的）里**值为 0 的 key 是占位**，
 * 删掉；只有 >0 的是真练过。新结构（只含实际练过的 kind）原样保留，
 * 因此"练过但 0 分"（单 key = 0）仍能被认出来。
 */
function normalizeDrill(raw: unknown): Record<string, Partial<Record<DrillKind, number>>> {
  const out: Record<string, Partial<Record<DrillKind, number>>> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [courseId, rec] of Object.entries(raw as Record<string, unknown>)) {
    if (!rec || typeof rec !== 'object') continue;
    const next: Partial<Record<DrillKind, number>> = {};
    for (const [k, v] of Object.entries(rec as Record<string, unknown>)) {
      const num = Number(v);
      if (!Number.isFinite(num)) continue;
      // 分数原样保留（含 0）："练过"由 drillDone 判定，不靠分数猜
      next[k as DrillKind] = num;
    }
    if (Object.keys(next).length > 0) out[courseId] = next;
  }
  return out;
}

export function readLearnStore(): LearnStore {
  try {
    const raw = Taro.getStorageSync(LEARN_STORE_KEY);
    if (raw && typeof raw === 'object') {
      const streakRaw = raw.streak && Array.isArray(raw.streak.days) ? raw.streak : { days: [] };
      return {
        progress: raw.progress || {},
        streak: {
          days: streakRaw.days || [],
          freeze:
            streakRaw.freeze && typeof streakRaw.freeze === 'object'
              ? {
                  cards: streakRaw.freeze.cards ?? 0,
                  granted: streakRaw.freeze.granted ?? 0,
                  usedDates: streakRaw.freeze.usedDates ?? []
                }
              : { cards: 0, granted: 0, usedDates: [] },
          makeup:
            streakRaw.makeup && typeof streakRaw.makeup === 'object'
              ? {
                  month: streakRaw.makeup.month ?? '',
                  used: streakRaw.makeup.used ?? 0,
                  dates: streakRaw.makeup.dates ?? []
                }
              : { month: '', used: 0, dates: [] }
        },
        activeLang: raw.activeLang,
        activeTextbook:
          raw.activeTextbook && typeof raw.activeTextbook === 'object'
            ? (raw.activeTextbook as Partial<Record<LearnLangId, string>>)
            : undefined,
        activeWordBook:
          raw.activeWordBook && typeof raw.activeWordBook === 'object'
            ? (raw.activeWordBook as Partial<Record<LearnLangId, string>>)
            : undefined,
        drill: normalizeDrill(raw.drill),
        drillDone:
          raw.drillDone && typeof raw.drillDone === 'object'
            ? (raw.drillDone as Record<string, DrillKind[]>)
            : undefined,
        words: raw.words && typeof raw.words === 'object' ? raw.words : {},
        track: raw.track === 'subject' ? 'subject' : raw.track === 'language' ? 'language' : undefined,
        xp: typeof raw.xp === 'number' && Number.isFinite(raw.xp) ? Math.max(0, Math.round(raw.xp)) : 0,
        // 每日配额（2026-11-29 P1-2）：日期不是合法串就当「没记过」，计数非负整数才认
        dailyNewDate: typeof raw.dailyNewDate === 'string' ? raw.dailyNewDate : undefined,
        dailyNewCount:
          typeof raw.dailyNewCount === 'number' && Number.isFinite(raw.dailyNewCount)
            ? Math.max(0, Math.floor(raw.dailyNewCount))
            : 0,
        dailyReviewDate: typeof raw.dailyReviewDate === 'string' ? raw.dailyReviewDate : undefined,
        dailyReviewCount:
          typeof raw.dailyReviewCount === 'number' && Number.isFinite(raw.dailyReviewCount)
            ? Math.max(0, Math.floor(raw.dailyReviewCount))
            : 0,
        dailyNewLimit: normalizeDailyNewLimit(raw.dailyNewLimit)
      };
    }
  } catch (err) {
    console.warn('[learn] read store failed:', err);
  }
  return {
    progress: {},
    streak: { days: [], freeze: { cards: 0, granted: 0, usedDates: [] }, makeup: { month: '', used: 0, dates: [] } },
    drill: {},
    words: {},
    track: undefined,
    xp: 0,
    activeTextbook: undefined,
    dailyNewDate: undefined,
    dailyNewCount: 0,
    dailyReviewDate: undefined,
    dailyReviewCount: 0
  };
}

function writeLearnStore(store: LearnStore) {
  try {
    Taro.setStorageSync(LEARN_STORE_KEY, store);
  } catch (err) {
    console.warn('[learn] write store failed:', err);
  }
}

export function setActiveLang(langId: LearnLangId) {
  const store = readLearnStore();
  store.activeLang = langId;
  writeLearnStore(store);
}

/* ------------------------------------------------------------------ *
 * 教材选择（2026-12-02 教材维度）
 * ------------------------------------------------------------------ */

/** 某语种的教材列表（第一本是默认教材） */
export function getLangTextbooks(langId: LearnLangId): LearnTextbook[] {
  const lang = LEARN_LANGS.find((l) => l.id === langId);
  return lang ? lang.textbooks : [];
}

/**
 * 某语种**当前选中的教材 id**。
 * 回退规则：存的 id 不存在（教材下架/语种换了）⇒ 落回该语种第一本。
 * 绝不返回空串：调用方拿它去查教材，空串会一路走到"没有教材"的死路。
 */
export function getActiveTextbookId(langId: LearnLangId): string {
  const books = getLangTextbooks(langId);
  const stored = readLearnStore().activeTextbook?.[langId];
  if (stored && books.some((b) => b.id === stored)) return stored;
  return books[0]?.id || '';
}

/** 某语种当前选中的教材对象（找不到返回 null） */
export function getActiveTextbook(langId: LearnLangId): LearnTextbook | null {
  const id = getActiveTextbookId(langId);
  if (!id) return null;
  return getLangTextbooks(langId).find((b) => b.id === id) || null;
}

/** 切换某语种的当前教材（写入存储；id 不存在时忽略，不写脏值） */
export function setActiveTextbook(langId: LearnLangId, textbookId: string): boolean {
  if (!getLangTextbooks(langId).some((b) => b.id === textbookId)) return false;
  const store = readLearnStore();
  store.activeTextbook = { ...(store.activeTextbook || {}), [langId]: textbookId };
  writeLearnStore(store);
  return true;
}

/* ------------------------------------------------------------------ *
 * 单词书维度（2026-12-02）
 * ------------------------------------------------------------------ */

/** 某语种的单词书列表（第一本为默认） */
export function getLangWordBooks(langId: LearnLangId): LearnWordBook[] {
  return LEARN_WORD_BOOKS[langId] || [];
}

/** 当前选中的单词书 id（缺省 ⇒ 第一本） */
export function getActiveWordBookId(langId: LearnLangId): string {
  const books = getLangWordBooks(langId);
  const stored = readLearnStore().activeWordBook?.[langId];
  if (stored && books.some((b) => b.id === stored)) return stored;
  return books[0]?.id || '';
}

/** 当前选中的单词书 */
export function getActiveWordBook(langId: LearnLangId): LearnWordBook | null {
  const id = getActiveWordBookId(langId);
  if (!id) return null;
  return getLangWordBooks(langId).find((b) => b.id === id) || null;
}

/** 切换单词书（写盘；id 不存在则拒绝） */
export function setActiveWordBook(langId: LearnLangId, wordBookId: string): boolean {
  if (!getLangWordBooks(langId).some((b) => b.id === wordBookId)) return false;
  const store = readLearnStore();
  store.activeWordBook = { ...(store.activeWordBook || {}), [langId]: wordBookId };
  writeLearnStore(store);
  return true;
}

/**
 * 某个词属于哪门课（若它也出现在某门课的词表里）。
 * 用途：背单词页评完一个词时，把成绩落到**这门课**的进度上（课内进度与词书进度不重复记）。
 * 单词书 ③「高频常用」的词不在任何课里 ⇒ 返回 undefined（不写课程进度，只写 SRS）。
 */
export function courseIdOfWord(langId: LearnLangId, wordId: string): string | undefined {
  for (const book of getLangTextbooks(langId)) {
    for (const level of book.levels) {
      for (const course of level.courses) {
        if (course.words.some((w) => w.id === wordId)) return course.id;
      }
    }
  }
  return undefined;
}

/**
 * 某本单词书的词表（附带课程归属）。
 * ⚠️ 单词书与教材**互不决定**：这里只认单词书，不看当前教材。
 */
export function getWordBookWords(
  langId: LearnLangId,
  wordBookId?: string
): { word: LearnWord; courseId?: string }[] {
  const targetId = wordBookId || getActiveWordBookId(langId);
  const book = getLangWordBooks(langId).find((b) => b.id === targetId);
  if (!book) return [];
  return book.words.map((word) => ({ word, courseId: courseIdOfWord(langId, word.id) }));
}

/**
 * 该语种**全部单词书**的词（按 id 去重，带课程归属）。
 *
 * ★ 2026-12-02：为什么需要它 —— **复习池必须跨词书**。
 * 改前队列只扫当前词书 ⇒ 用户换一本词书后，另一本里"评过忘了 / 到期该复习"的词
 * **静默消失**（界面上表现为"今日待复习 0"，像是复习完了，实际那批词没复习）。
 * SRS 记忆状态是**跨词书**的（词书 ①② 与教材共用同一批词 id）⇒ 复习也必须跨词书。
 */
export function getAllLangWords(langId: LearnLangId): { word: LearnWord; courseId?: string }[] {
  const seen = new Set<string>();
  const out: { word: LearnWord; courseId?: string }[] = [];
  for (const book of getLangWordBooks(langId)) {
    for (const word of book.words) {
      if (seen.has(word.id)) continue;
      seen.add(word.id);
      out.push({ word, courseId: courseIdOfWord(langId, word.id) });
    }
  }
  return out;
}

/**
 * 某本单词书的进度统计。
 *
 * ⚠️ 「学过」的判据：SRS 里 **stage ≥ 1**（至少被记住过一次：good +1 / easy +2 / forgot 归 0）。
 * 为什么不用「有 SRS 记录」：评过一次「忘了」的词也有记录，但那不算学过。
 * 为什么不用 isMastered（stage ≥ 3）：那是"长期记住"的更严口径，
 * 拿来当"背了多少词"的分母会让用户背完一轮还看到 0/36。
 */
export function getWordBookStats(langId: LearnLangId, wordBookId?: string, now: number = Date.now()) {
  const all = getWordBookWords(langId, wordBookId);
  const srs = getWordsSrsMap();
  let due = 0;
  let unseen = 0;
  let learned = 0;
  let mastered = 0;
  for (const item of all) {
    const st = srs[item.word.id];
    if (!st) {
      unseen += 1;
      continue;
    }
    if (isDue(st, now)) due += 1;
    if ((st.stage || 0) >= 1) learned += 1;
    if (isMastered(st)) mastered += 1;
  }
  return { total: all.length, due, unseen, learned, mastered };
}

/**
 * 错词本（2026-12-02）：**跨词书**收集「最近一次评的是『忘了』」的词。
 *
 * 判据为什么是 lastGrade === 'forgot' 而不是 lapses > 0：
 *   lapses 只增不减 ⇒ 一旦错过一次就永远在错词本里，练会了也出不去（越攒越多、失真）。
 *   lastGrade 是「最近一次评价」⇒ 再评「记住了」就自动离开错词本，符合用户直觉：
 *   「错词本 = 我标记为不认识、且之后还没再记住的词」。
 *
 * 排序：最近忘的排前面（lastAt 降序）—— 刚忘的更该先练。
 * 练法：走**正常评分**（不走巩固轮）⇒ 评「记住了」会推进 SRS 阶段并离开错词本。
 */
export function getWrongWords(langId: LearnLangId): LearnWord[] {
  const srs = getWordsSrsMap();
  const out: { word: LearnWord; lastAt: number }[] = [];
  for (const item of getAllLangWords(langId)) {
    const st = srs[item.word.id];
    if (!st || st.lastGrade !== 'forgot') continue;
    out.push({ word: item.word, lastAt: Number(st.lastAt) || 0 });
  }
  out.sort((a, b) => b.lastAt - a.lastAt);
  return out.map((x) => x.word);
}

export function getCourseProgress(courseId: string): CourseProgress {
  return readLearnStore().progress[courseId] || { learned: [] };
}

/** 今日打卡（幂等）：已打过返回 false，新打卡返回 true */
export function checkInToday(): boolean {
  const store = readLearnStore();
  const today = dayjs().format('YYYY-MM-DD');
  const hit = store.streak.days.some((d) => toStreakDateStr(d) === today);
  if (hit) return false;
  store.streak.days = [...store.streak.days, today].slice(-DAY_LIMIT);
  writeLearnStore(store);
  return true;
}

/**
 * 掌握/取消掌握单词；全课掌握时标记 completed 并自动打卡。
 *
 * ★ 2026-11-29 审计 P1-1：**掌握集改成「只增不减」**。
 * 改前是什么行为：`learned=false`（评「忘了 / 有点难」或课程页点「还没记住」）
 * 会把这个词从 `learned` 里**删掉** ⇒ 6 个词学完（learned=6, coursesDone=1），
 * 复习评一次「有点难」就变 5、评一次「忘了」就变 4 ⇒ coursesDone 归零 ⇒
 * **已解锁的下一关重新上锁、路径倒退**。
 * 改后：`learned=false` **不再删除掌握集**，改记到 `forgotten`（遗忘另记），
 * 解锁门用的 `learned` 因此是单调量（只会前进，不会倒退）。
 */
export function markWords(courseId: string, wordIds: string[], learned: boolean) {
  const store = readLearnStore();
  const cur = store.progress[courseId] || { learned: [] };
  const set = new Set(cur.learned);
  const forgot = new Set(cur.forgotten || []);
  wordIds.forEach((id) => {
    if (learned) {
      set.add(id);
      forgot.delete(id);
    } else {
      // 掌握集单调：不再删除，只记「还没记住」
      forgot.add(id);
    }
  });
  const next: CourseProgress = {
    learned: Array.from(set),
    forgotten: Array.from(forgot),
    lastAt: new Date().toISOString(),
    // completed 是**闩锁**：一旦通关就不因后续的「还没记住」掉回去（否则路径会倒退）
    ...(cur.completed ? { completed: true } : {})
  };
  store.progress[courseId] = next;
  // 顺序不可调换：writeLearnStore 是整体覆盖而非 merge，checkInToday() 内部会 read 一份新 store
  // 再写盘。若先 checkInToday() 再 writeLearnStore(store)，本次写盘会用上面的旧 store 整体覆盖，
  // 把刚打上的卡抹掉（与 addDrillResult() 保持一致的「先写盘、后打卡」顺序）。
  writeLearnStore(store);
  if (learned) checkInToday();
  return next;
}

/** 该课当前记为「还没记住」的词 id（遗忘另记；掌握集不受影响） */
export function getForgottenWords(courseId: string): string[] {
  return readLearnStore().progress[courseId]?.forgotten || [];
}

/**
 * 课程完成判定（由调用方在掌握全部词后写入）
 *
 * ★ 2026-11-29（P1-1）：`completed` 现在是**闩锁** —— 一旦为 true 就不会再变回 false。
 * 改前是什么行为：任何一次 markWords(..., false) 都会把掌握集改小、completed 被重算成 false，
 * 于是「已通关的课」被打回未通关、下一关重新上锁。
 */
export function setCourseCompleted(courseId: string, completed: boolean, totalWords: number) {
  const store = readLearnStore();
  const cur = store.progress[courseId] || { learned: [] };
  store.progress[courseId] = {
    ...cur,
    completed: (completed && cur.learned.length >= totalWords) || cur.completed === true,
    // 2026-11-29（G14）：改了内容就要刷新时间戳。
    // 课程进度是条目级合并的 map 值，时间字段是 lastAt —— 不刷新的话，
    // 「标记完成」与另一端的改动会被判成「同一时刻的两次修改」⇒ 误报冲突。
    lastAt: new Date().toISOString()
  };
  writeLearnStore(store);
}

/**
 * 学习连续引擎：注入 learnStore 适配器与学习版常量（与 readStreak 共用同一实现）。
 * 读侧仍走本模块的 readLearnStore（宽松归一化口径保持不变）。
 */
const learnEngine = createStreakEngine<LearnStore>({
  read: readLearnStore,
  write: writeLearnStore,
  getDays: (store) => store.streak.days,
  setDays: (store, days) => ({ ...store, streak: { ...store.streak, days } }),
  getFreeze: (store) => store.streak.freeze ?? { cards: 0, granted: 0, usedDates: [] },
  setFreeze: (store, freeze) => ({ ...store, streak: { ...store.streak, freeze } }),
  dayLimit: DAY_LIMIT,
  cardLimit: LEARN_FREEZE_MAX_CARDS,
  cardIntervalDays: LEARN_FREEZE_INTERVAL_DAYS
});

/**
 * 连续打卡天数：以今天（未学则从昨天）为锚点向前连续计数。
 * 冻结日（frozen）/ 补签日（makeup）也计入连续（L-03 统一口径）。
 */
export function getStreak(): number {
  return learnEngine.getStreak();
}

/** 今日是否已学（打卡态） */
export function isTodayCheckedIn(): boolean {
  return learnEngine.isTodayCheckedIn();
}

/** 当前持有冻结卡张数 */
export function getFreezeCards(): number {
  return learnEngine.getFreezeCards();
}

/**
 * 补签可行性：最近 2 天内（不含今天）的漏打卡日 + 当月额度。
 * - ok=true：date 为可补签的最近漏打卡日（优先昨天，其次前天）
 * - reason='exhausted'：本月额度已用尽
 * - reason='no-miss'：近 2 天无漏打卡日
 */
export function canMakeup(): { ok: boolean; date: string | null; reason: 'none' | 'exhausted' | 'no-miss' } {
  const store = readLearnStore();
  const mk = store.streak.makeup ?? { month: '', used: 0, dates: [] };
  if (mk.month === currentMonth() && mk.used >= 1) {
    return { ok: false, date: null, reason: 'exhausted' };
  }
  const days = new Set(store.streak.days.map(toStreakDateStr));
  const yesterday = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
  const twoDaysAgo = dayjs().subtract(2, 'day').format('YYYY-MM-DD');
  let candidate: string | null = null;
  if (!days.has(yesterday)) candidate = yesterday;
  else if (!days.has(twoDaysAgo)) candidate = twoDaysAgo;
  if (!candidate) return { ok: false, date: null, reason: 'no-miss' };
  return { ok: true, date: candidate, reason: 'none' };
}

/** 补签最近漏打卡日；成功返回 ok + 补签后连续天数 */
export function makeupMissed(): { ok: boolean; streak: number } {
  const can = canMakeup();
  if (!can.ok || !can.date) return { ok: false, streak: getStreak() };
  const store = readLearnStore();
  store.streak.days = [...store.streak.days, { date: can.date, makeup: true }].slice(-DAY_LIMIT);
  const mk = store.streak.makeup ?? { month: '', used: 0, dates: [] };
  if (mk.month !== currentMonth()) {
    mk.month = currentMonth();
    mk.used = 0;
    mk.dates = [];
  }
  mk.used += 1;
  mk.dates = [...mk.dates, can.date];
  store.streak.makeup = mk;
  writeLearnStore(store);
  return { ok: true, streak: getStreak() };
}

/**
 * 惰性结算（PRD Q5）：学习页 useDidShow 时调用。
 * ① 补算漏打卡日：有连续记录且昨日未打卡 + 有冻结卡 → 消耗 1 张并标记 frozen，保住连续记录
 * ② 连续天数每满 7 天发 1 张（上限 2）
 * 幂等：同一天多次调用不重复发卡/消耗（granted / usedDates 去重）。
 */
export function settleStreakOnOpen(): SettleResult {
  return learnEngine.settleOnOpen();
}

/**
 * 单语种学习统计：已掌握/总词数。
 *
 * ★ 2026-12-02 教材维度：统计**只算当前选中的教材**。
 * 改前是什么行为：语种下所有课都算在一起 ⇒ 用户换了教材，进度条还是另一本教材的进度
 * （看着像"我学了半天进度不动"，其实是算错了对象）。
 * 传 `textbookId` 可显式指定教材（课程页用它算该课所属教材的进度）。
 */
export function getLangStats(langId: LearnLangId, textbookId?: string): {
  learned: number;
  total: number;
  percent: number;
  coursesDone: number;
  coursesTotal: number;
} {
  const store = readLearnStore();
  let learned = 0;
  let total = 0;
  let coursesDone = 0;
  let coursesTotal = 0;
  const targetId = textbookId || getActiveTextbookId(langId);
  for (const book of getLangTextbooks(langId)) {
    if (book.id !== targetId) continue;
    book.levels.forEach((level) =>
      level.courses.forEach((course) => {
        const mastered = store.progress[course.id]?.learned.length || 0;
        learned += mastered;
        total += course.words.length;
        coursesTotal += 1;
        if (course.words.length > 0 && mastered >= course.words.length) coursesDone += 1;
      })
    );
  }
  return {
    learned,
    total,
    percent: total ? Math.round((learned / total) * 100) : 0,
    coursesDone,
    coursesTotal
  };
}

/** 推荐路径步骤类型：continue=续学未完成课 / next=开启新课 / review=隔天复习 */
export interface PathStep {
  type: 'continue' | 'next' | 'review';
  courseId: string;
  title: string;
  /** 推荐理由 */
  reason: string;
}

/**
 * 「课程 + 其进度」配对。用类型谓词把 filter 的隐含非空保证写进类型，
 * 使后续访问不再依赖 `!`（filter 条件被改动时类型系统会直接报错）。
 */
type CourseWithProgress = { course: LearnCourse; progress: CourseProgress };
/** 复习候选：进度里的 lastAt 同样被 filter 保证非空，故一并写进类型 */
type StaleCourse = { course: LearnCourse; progress: CourseProgress & { lastAt: string } };

/**
 * 个性化学习路径推荐（规则引擎，零成本）：按语种分析进度，
 * 优先级 续学未完成课 > 隔 ≥3 天复习已学课 > 开启下一门新课 > 零基础起步。
 *
 * ★ 2026-11-29 审计 P1-7：文案按界面语言出。
 * 改前是什么行为：title 直接用 course.title（中文常量）、reason 硬编码中文
 * ⇒ 英文界面下整块「推荐路径」露中文。现在 title 走 learnCourseTitle(course, lang)，
 * reason 走本地双语字典 LEARN_TEXT。
 *
 * ★ 2026-12-02 教材维度：推荐路径**只在当前选中的教材内**选课。
 * 改前是什么行为：语种下所有教材的课混在一起排 ⇒ 用户切到「会话进阶」，
 * 推荐的却是「基础入门」里的一课（换了教材却没换内容，看着像没生效）。
 */
export function getRecommendedPath(
  langId: LearnLangId,
  uiLang: LearnUiLang = currentLearnUiLang(),
  textbookId?: string
): PathStep[] {
  const book = getLangTextbooks(langId).find((b) => b.id === (textbookId || getActiveTextbookId(langId)));
  if (!book) return [];
  const store = readLearnStore();
  const steps: PathStep[] = [];
  const flat = book.levels.flatMap((lv) => lv.courses);
  const now = Date.now();

  // 1) 续学：进度过半但未完成的课
  const unfinished = flat
    .map((course) => ({ course, progress: store.progress[course.id] }))
    .filter(
      (x): x is CourseWithProgress =>
        !!x.progress && x.progress.learned.length > 0 && x.progress.learned.length < x.course.words.length
    );
  if (unfinished.length > 0) {
    const { course, progress } = unfinished[0];
    steps.push({
      type: 'continue',
      courseId: course.id,
      title: learnCourseTitle(course, uiLang),
      reason: learnText(uiLang, 'pathContinue', {
        learned: progress.learned.length,
        total: course.words.length
      })
    });
  }

  // 2) 复习：已学但超过 3 天没碰的课（间隔复习记忆更牢）
  const stale = flat
    .map((course) => ({ course, progress: store.progress[course.id] }))
    .filter(
      (x): x is StaleCourse =>
        !!x.progress &&
        x.progress.learned.length > 0 &&
        !unfinished.some((u) => u.course.id === x.course.id) &&
        !!x.progress.lastAt &&
        now - new Date(x.progress.lastAt).getTime() > 3 * 24 * 3600 * 1000
    )
    .sort((a, b) => (a.progress.lastAt || '').localeCompare(b.progress.lastAt || ''));
  if (stale.length > 0) {
    const { course, progress } = stale[0];
    const days = Math.floor((now - new Date(progress.lastAt).getTime()) / (24 * 3600 * 1000));
    steps.push({
      type: 'review',
      courseId: course.id,
      title: learnCourseTitle(course, uiLang),
      reason: learnText(uiLang, 'pathReview', { days, learned: progress.learned.length })
    });
  }

  // 3) 新课：第一门未开始的课
  const nextCourse = flat.find((c) => !store.progress[c.id] || store.progress[c.id].learned.length === 0);
  if (nextCourse && steps.length < 3) {
    steps.push({
      type: 'next',
      courseId: nextCourse.id,
      title: learnCourseTitle(nextCourse, uiLang),
      reason: learnText(
        uiLang,
        store.progress && flat.some((c) => (store.progress[c.id]?.learned.length || 0) > 0)
          ? 'pathNext'
          : 'pathStart'
      )
    });
  }

  return steps.slice(0, 3);
}

/** 记录一次练习成绩（取该课该类型历史最高分）；完成练习即自动打卡 */
export function addDrillResult(courseId: string, kind: DrillKind, scorePct: number) {
  const store = readLearnStore();
  // ★ 2026-12-02：不预填其它 kind 的占位 0。
  // 改前这里写死 { grammar:0, writing:0, listening:0, speaking:0 } ⇒ 练一次写作后
  // 该课记录里四个 kind 的 key 全在 ⇒ "有没有记录"永远为真 ⇒
  // 模块进度把**没练过**的课也算练过（且"练了 0 分"与"没练"分不开）。
  const cur: Partial<Record<DrillKind, number>> = store.drill?.[courseId] || {};
  store.drill = {
    ...(store.drill || {}),
    [courseId]: { ...cur, [kind]: Math.max(cur[kind] || 0, Math.round(scorePct)) }
  };
  // ★ 2026-12-02：显式记录"练过"（分数为 0 也算练过 —— 练了但全错也是练了）
  const done = new Set<DrillKind>(store.drillDone?.[courseId] || []);
  done.add(kind);
  store.drillDone = { ...(store.drillDone || {}), [courseId]: Array.from(done) };
  writeLearnStore(store);
  checkInToday();
}

  /** 读取某课练习最高分（无记录返回 0） */
  export function getDrillScore(courseId: string, kind: DrillKind): number {
    return readLearnStore().drill?.[courseId]?.[kind] || 0;
  }

/* ------------------------------------------------------------------ *
 * 模块级进度（2026-12-02 教材维度）
 *
 * 为什么需要它：模块 Tab 之前只是"下次点课默认开哪个 Tab"，自己不驱动界面
 * ⇒ 用户选完模块看不到这个模块练到哪了（看着像没生效）。
 * 现在每个模块都有可展示的进度：
 *   · 单词：已掌握词 / 总词（与课程掌握集同一口径）
 *   · 语法 / 写作 / 听力 / 口语：**练过该模块的课数 / 总课数**
 *     （"练过"= 该课该模块有成绩记录 ⇒ addDrillResult 写过 key；
 *      即使得分 0 也算练过 —— 练了但全错也是练了）
 * ------------------------------------------------------------------ */

/** 教材内五个模块的固定顺序（展示顺序 = 教材声明顺序，这里是兜底） */
export const ALL_MODULES: LearnModuleId[] = ['grammar', 'words', 'writing', 'listening', 'speaking'];

/** 模块 → 练习成绩的记录类型（单词模块不走 drill，走课程掌握集） */
const MODULE_DRILL_KIND: Partial<Record<LearnModuleId, DrillKind>> = {
  grammar: 'grammar',
  writing: 'writing',
  listening: 'listening',
  speaking: 'speaking'
};

/** 某门课在某个模块上的状态（首页模块 Tab 逐课渲染用） */
export interface ModuleCourseState {
  courseId: string;
  /** 该模块在这门课上**练过**（单词=掌握过任一词；其余=有成绩记录） */
  practiced: boolean;
  /** 该模块在这门课上**完成**（单词=全部掌握；其余=有成绩记录即算完成） */
  done: boolean;
  /** 单词模块：已掌握词数 */
  learned: number;
  /** 单词模块：总词数 */
  total: number;
  /** 进度条百分比 0-100（单词=词数占比；其余=最高分占比） */
  percent: number;
  /** 非单词模块：最高分（**没练过 = null**，别把"没练"当成 0 分） */
  score: number | null;
}

/** 某教材内所有课在某个模块上的状态 */
export function getModuleCourseStates(
  langId: LearnLangId,
  textbookId: string | undefined,
  module: LearnModuleId
): ModuleCourseState[] {
  const targetId = textbookId || getActiveTextbookId(langId);
  const book = getLangTextbooks(langId).find((b) => b.id === targetId);
  const store = readLearnStore();
  const out: ModuleCourseState[] = [];
  if (!book) return out;
  const kind = MODULE_DRILL_KIND[module];
  for (const level of book.levels) {
    for (const course of level.courses) {
      const total = course.words.length;
      const learned = store.progress[course.id]?.learned.length || 0;
      if (module === 'words') {
        out.push({
          courseId: course.id,
          practiced: learned > 0,
          done: total > 0 && learned >= total,
          learned,
          total,
          percent: total > 0 ? Math.round((learned / total) * 100) : 0,
          score: null
        });
        continue;
      }
      // ⚠️ 用显式的 drillDone 标记（而不是"记录里有没有这个 key"）：
      // 旧结构会给未练的 kind 写 0 占位 ⇒ 按 key 判会把没练的课算成练过；
      // 按"分数 > 0"判又会把"练了但全错（0 分）"当成没练。
      const practicedKinds = getDrillKinds(course.id);
      const has = !!kind && practicedKinds.includes(kind);
      const record = store.drill?.[course.id];
      const score = has ? Number(record?.[kind as DrillKind] ?? 0) : null;
      out.push({
        courseId: course.id,
        practiced: has,
        done: has,
        learned,
        total,
        percent: score === null ? 0 : Math.max(0, Math.min(100, score)),
        score
      });
    }
  }
  return out;
}

/** 某本教材的**模块级进度**（每个模块一条，可直接渲染） */
export interface ModuleProgress {
  module: LearnModuleId;
  /** 该教材内含此模块的课数 */
  totalCourses: number;
  /** 已练过此模块的课数（单词模块 = 已掌握的课数） */
  doneCourses: number;
  /** 已掌握词数（单词模块口径） */
  learnedWords: number;
  /** 总词数（单词模块口径） */
  totalWords: number;
  /** 百分比 0-100（单词模块按词数算，其余按课数算） */
  percent: number;
}

export function getModuleProgress(
  langId: LearnLangId,
  textbookId?: string
): Record<LearnModuleId, ModuleProgress> {
  const out = {} as Record<LearnModuleId, ModuleProgress>;
  for (const module of ALL_MODULES) {
    // ★ 2026-12-02 单词书维度：单词模块按**当前单词书**算（不再是教材里各课的词）。
    //   理由：背单词的来源是单词书 ⇒ 进度必须跟着那本词书，否则用户换了词书
    //   看到的还是另一本词表的数字（承诺与行为不一致）。
    if (module === 'words') {
      const books = getLangWordBooks(langId);
      const stats = getWordBookStats(langId);
      let finishedBooks = 0;
      for (const b of books) {
        const s = getWordBookStats(langId, b.id);
        if (s.total > 0 && s.learned >= s.total) finishedBooks += 1;
      }
      out[module] = {
        module,
        totalCourses: books.length,
        doneCourses: finishedBooks,
        learnedWords: stats.learned,
        totalWords: stats.total,
        percent: stats.total ? Math.round((stats.learned / stats.total) * 100) : 0
      };
      continue;
    }
    const states = getModuleCourseStates(langId, textbookId, module);
    let doneCourses = 0;
    let learnedWords = 0;
    let totalWords = 0;
    for (const st of states) {
      if (st.done) doneCourses += 1;
      learnedWords += st.learned;
      totalWords += st.total;
    }
    const totalCourses = states.length;
    const percent = totalCourses ? Math.round((doneCourses / totalCourses) * 100) : 0;
    out[module] = { module, totalCourses, doneCourses, learnedWords, totalWords, percent };
  }
  return out;
}

/**
 * 某门课**练过**哪些练习模块（显式标记 drillDone；旧数据回退"分数 > 0"）。
 * 单词模块不走这条路 ⇒ 永远不在列表里。
 */
export function getDrillKinds(courseId: string): DrillKind[] {
  const store = readLearnStore();
  const done = store.drillDone?.[courseId];
  if (done && Array.isArray(done) && done.length > 0) {
    return done.filter((k): k is DrillKind => !!MODULE_DRILL_KIND[k]);
  }
  // 旧数据（无 drillDone）：只有分数 > 0 的才算练过（旧结构把未练的 kind 写成 0 占位）
  const record = store.drill?.[courseId];
  if (!record) return [];
  return (Object.keys(record) as DrillKind[]).filter((k) => !!MODULE_DRILL_KIND[k] && Number(record[k]) > 0);
}

/** 某门课在某模块上的最高分（**没练过 = null**；单词模块不走这条路 ⇒ 永远 null） */
export function getModuleScoreOfCourse(courseId: string, module: LearnModuleId): number | null {
  const kind = MODULE_DRILL_KIND[module];
  if (!kind) return null;
  if (!getDrillKinds(courseId).includes(kind)) return null;
  const record = readLearnStore().drill?.[courseId];
  return Number(record?.[kind] ?? 0);
}

  /* ------------------------------------------------------------------ *
   * 词汇记忆（SRS）—— 2026-11-27：学习页重组为两条赛道后，
   * 词汇从"课程里翻卡片"变成**每天有到期队列**的一等公民。
   * 核心判定在 utils/learnSrs.ts（纯函数，可被门禁编译后直接跑）；
   * 这里只负责读写存储与组装队列。
   * ------------------------------------------------------------------ */

  /** 取全部词汇记忆状态 */
  export function getWordsSrsMap(): Record<string, SrsState> {
    return readLearnStore().words || {};
  }

  /** 取单个词的记忆状态 */
  export function getWordSrs(wordId: string): SrsState | undefined {
    return readLearnStore().words?.[wordId];
  }

  /**
   * 记录一次评分（百词斩四档），并同步课程进度：
   * 「记住了 / 太简单」算已掌握；「忘了 / 有点难」**不再从掌握集里删词**。
   *
   * ★ 2026-11-29 审计 P1-1：改前 `markWords(courseId, [wordId], known)` 里 known=false
   * 会把这个词从课程 `learned` 集合删掉 ⇒ 复习评一次「有点难」learned 6→5、
   * 评一次「忘了」6→4 且 coursesDone 归零 ⇒ **已解锁的下一关重新上锁、路径倒退**。
   * 改后：评「忘了 / 有点难」只把词记进 `forgotten`（遗忘另记），掌握集单调不减。
   *
   * ★ 2026-11-29 审计 P1-2：评分时按**日历日**累加当日配额（新词 / 复习分开计），
   * 于是「学完 12 个新词后再取队列又是 12 个新词」这个无限灌新词的漏洞被堵住。
   */
  export function gradeWord(
    wordId: string,
    grade: SrsGrade,
    courseId?: string,
    now: number = Date.now()
  ): SrsState {
    const store = readLearnStore();
    const words = store.words || {};
    const prev = words[wordId];
    const next = srsNext(prev, grade, now);
    words[wordId] = next;
    store.words = words;
    // 每日配额：新词（有/无 SRS 状态决定）与复习分开计；日期变了自动重置
    const today = dayjs(now).format('YYYY-MM-DD');
    if (!prev) {
      const used = store.dailyNewDate === today ? store.dailyNewCount || 0 : 0;
      store.dailyNewDate = today;
      store.dailyNewCount = used + 1;
    } else {
      const used = store.dailyReviewDate === today ? store.dailyReviewCount || 0 : 0;
      store.dailyReviewDate = today;
      store.dailyReviewCount = used + 1;
    }
    writeLearnStore(store);
    if (courseId) {
      const known = grade === 'good' || grade === 'easy';
      markWords(courseId, [wordId], known);
    }
    return next;
  }

  /**
   * 巩固轮评分（「再来一轮」用）：**不写 SRS 阶段、不占每日额度**。
   *
   * ★ 2026-12-02：巩固轮的语义是"再练一遍刚学的词"，不是新的学习量。
   * 改前若复用 gradeWord：① 同一天反复评「记住了」会把阶段一路推高
   *   ⇒ 一个词当天下午就变成"已掌握"（掌握度虚高）；
   *   ② 每次评分都吃当日新词/复习额度 ⇒ 用户点一次「再来一轮」就把额度吃掉，
   *   当天该学的新词被挤掉。
   * 现在：只有评「忘了 / 有点难」才把词排回复习队列（不推阶段、不占额度）；
   * 评「记住了 / 太简单」只记课程进度，不动 SRS。
   */
  export function gradeConsolidation(
    wordId: string,
    grade: SrsGrade,
    courseId?: string,
    now: number = Date.now()
  ): SrsState | undefined {
    if (grade === 'forgot' || grade === 'hard') {
      return markWordForReview(wordId, now);
    }
    if (courseId) {
      markWords(courseId, [wordId], true);
    }
    return undefined;
  }

  /**
   * 把一个词排进**复习队列**（课程页「还没记住」用）。
   *
   * ★ 2026-12-02：改前课程页点「还没记住」只写课程进度里的 forgotten，
   * 而词汇页的今日队列**只认 SRS**（getDailyWordQueue 只看 store.words）
   * ⇒ 界面写着「已排进复习」，实际这个词再也不会出现在词汇页的队列里
   * ⇒ 学习闭环断裂（承诺与行为不一致）。
   *
   * 现在：写一条 SRS 状态，口径与「评『忘了』」一致（阶段清零、10 分钟后再见），
   * 且落在**重新学习窗口**内 ⇒ 今天的词汇页队列里真的能看到它。
   *
   * 不占用「每日新词配额」：这不是词汇页队列发的新词，
   * 只是把一个已在课程里见过的词标记为待复习（否则用户会凭空少 12 个新词）。
   */
  export function markWordForReview(wordId: string, now: number = Date.now()): SrsState {
    const store = readLearnStore();
    const words = store.words || {};
    const next = srsNext(words[wordId], 'forgot', now);
    words[wordId] = next;
    store.words = words;
    writeLearnStore(store);
    return next;
  }

  /**
   * 评分后推进本轮队列（纯函数，页面直接调用）。
   *
   * ★ 2026-11-29 审计 P1-3：评「忘了」的词必须**本轮再遇到一次**。
   * 改前是什么行为：队列是进入时的快照，评完「忘了」这个词 dueAt=now+10min，
   * 立刻重建队列时它还不到期 ⇒ 本轮不再出现（与 learnSrs.ts 的自述矛盾）。
   * 改后：把该词**就地插回队列**（当前位置的下一个）⇒ 本轮一定会再遇到它。
   */
  export function nextQueueAfterGrade(
    queue: LearnWord[],
    index: number,
    word: LearnWord,
    grade: SrsGrade
  ): { queue: LearnWord[]; index: number } {
    if (grade === 'forgot') {
      const next = queue.slice();
      next.splice(index + 1, 0, word);
      return { queue: next, index: index + 1 };
    }
    return { queue, index: index + 1 };
  }

  /**
   * 今日队列：新词 + 到期复习词（百词斩式"今天学这些"）。
   *  - newWords：该词书里还没学过的词，按词书顺序
   *  - reviewWords：到期（dueAt <= now）的已学词 + 「忘了之后还在重新学习窗口内」的词
   *
   * ★ 2026-11-29 审计 P1-2：每日配额按**日历日**记（dailyNewDate/dailyNewCount），
   * 改前 DAILY_NEW_LIMIT 只作用于「还没有 SRS 状态」的词 ⇒ 学完 12 个新词后再取队列
   * 又是 12 个新词（同一天可以无限灌新词）。现在当日已学的新词数会吃掉配额。
   * 复习词另设 DAILY_REVIEW_LIMIT（与新词分开限额）。
   */
  export const DAILY_NEW_LIMIT = 12;
  /** 每日复习上限（与新词分开限额；2026-11-29 P1-2） */
  export const DAILY_REVIEW_LIMIT = 30;

  /* ---- 每日新词量可调（2026-12-02，对标百词斩「自定义每日学习词数」） ---- */

  /** 可选的每日新词量档位（从小到大；12 是默认值，故默认落在档位上） */
  export const DAILY_NEW_PRESETS = [5, 10, 12, 15, 20, 30] as const;
  /** 允许的最小/最大值（不信任外部传入：非整数/越界一律回落到默认） */
  const DAILY_NEW_MIN = 3;
  const DAILY_NEW_MAX = 60;

  function normalizeDailyNewLimit(v: unknown): number | undefined {
    // 非整数一律拒绝（12.5 这种不能靠 Math.round 悄悄变成 13）
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) return undefined;
    const n = Math.round(v);
    if (n < DAILY_NEW_MIN || n > DAILY_NEW_MAX) return undefined;
    return n;
  }

  /** 用户当前的每日新词量（缺省 = 12） */
  export function getDailyNewLimit(): number {
    const stored = readLearnStore().dailyNewLimit;
    return normalizeDailyNewLimit(stored) ?? DAILY_NEW_LIMIT;
  }

  /**
   * 每日复习上限：**由新词量推导**（2.5 倍，下限 20）。
   * 为什么不单独给用户一个旋钮：两个互相牵制的数字（新词拉高、复习压低）会让队列结构失真，
   * 而且用户很难理解两者的关系；行业（百词斩）也只开放「每日学习词数」一个数。
   * 默认 12 ⇒ 30，与原硬编码值一致（行为零变化）。
   */
  export function getDailyReviewLimit(): number {
    return Math.max(20, Math.round(getDailyNewLimit() * 2.5));
  }

  /** 设置每日新词量；非法值**不写脏值**（返回 false） */
  export function setDailyNewLimit(n: number): boolean {
    const v = normalizeDailyNewLimit(n);
    if (v === undefined) return false;
    const store = readLearnStore();
    store.dailyNewLimit = v;
    writeLearnStore(store);
    return true;
  }

  export interface DailyWordQueue {
    newWords: LearnWord[];
    reviewWords: LearnWord[];
    /** 新词所属课程（用于回写进度） */
    courseOf: Record<string, string>;
    dueCount: number;
    newCount: number;
    /** 当日剩余新词配额（页面可据此说明「今天到上限了」） */
    newQuotaLeft: number;
    /** 当日剩余复习配额 */
    reviewQuotaLeft: number;
  }

  export function getDailyWordQueue(langId: LearnLangId, now: number = Date.now()): DailyWordQueue {
    // ★ 2026-12-02 单词书维度：
    //   · **新词**只来自当前单词书（换词书 ⇒ 换一批新词）
    //   · **复习词**跨全部单词书（SRS 记忆状态是跨词书的；
    //     只扫当前词书 ⇒ 换词书后另一本里到期的词被静默丢掉，复习计划消失）
    const bookWords = getWordBookWords(langId);
    const allWords = getAllLangWords(langId);
    const store = readLearnStore();
    const srs = store.words || {};
    const today = dayjs(now).format('YYYY-MM-DD');
    const usedNew = store.dailyNewDate === today ? store.dailyNewCount || 0 : 0;
    const usedReview = store.dailyReviewDate === today ? store.dailyReviewCount || 0 : 0;
    // ★ 2026-12-02：额度跟用户设置走（默认 12/30，与原硬编码一致）
    const newQuota = Math.max(0, getDailyNewLimit() - usedNew);
    const reviewQuota = Math.max(0, getDailyReviewLimit() - usedReview);
    const courseOf: Record<string, string> = {};
    const newWords: LearnWord[] = [];
    // 「忘了」的词优先排进复习队列（本轮必须再遇到一次），再接普通到期词
    const relearnWords: LearnWord[] = [];
    const dueWords: LearnWord[] = [];
    // 新词：当前词书里还没学过的（受当日新词额度）
    for (const item of bookWords) {
      // 只在词确实属于某门课时才登记 courseOf（否则评分会往课程进度里塞陌生词 id）
      if (item.courseId) courseOf[item.word.id] = item.courseId;
      if (!srs[item.word.id] && newWords.length < newQuota) newWords.push(item.word);
    }
    // 复习词：**全部词书**里已学且到期（或还在"忘了之后"的重新学习窗口）的词
    for (const item of allWords) {
      if (item.courseId) courseOf[item.word.id] = item.courseId;
      const st = srs[item.word.id];
      if (!st) continue;
      if (isInRelearnWindow(st, now)) relearnWords.push(item.word);
      else if (isDue(st, now)) dueWords.push(item.word);
    }
    const reviewWords = [...relearnWords, ...dueWords].slice(0, reviewQuota);
    return {
      newWords,
      reviewWords,
      courseOf,
      dueCount: reviewWords.length,
      newCount: newWords.length,
      newQuotaLeft: Math.max(0, newQuota - newWords.length),
      reviewQuotaLeft: Math.max(0, reviewQuota - reviewWords.length)
    };
  }

  /**
   * 单词书维度词汇统计。
   * ⚠️ 口径混合但每个数字含义明确：
   *   · total / unseen / mastered = **当前单词书**（"这本背到哪了"）
   *   · due = **全部词书**里到期的词（与每日队列同口径 ⇒ 界面不会出现
   *     "待复习 0"但队列里其实有复习词的矛盾）
   */
  export function getLangWordStats(langId: LearnLangId, now: number = Date.now()) {
    const bookWords = getWordBookWords(langId);
    const allWords = getAllLangWords(langId);
    const srs = getWordsSrsMap();
    let due = 0;
    let unseen = 0;
    let mastered = 0;
    for (const item of allWords) {
      const st = srs[item.word.id];
      if (st && isDue(st, now)) due += 1;
    }
    for (const item of bookWords) {
      const st = srs[item.word.id];
      if (!st) unseen += 1;
      else if (isMastered(st)) mastered += 1;
    }
    return { total: bookWords.length, due, unseen, mastered };
  }

  /** 当前赛道（语言学习 / 学科学习） */
  export function getLearnTrack(): LearnTrack {
    return readLearnStore().track || 'language';
  }

  export function setLearnTrack(track: LearnTrack) {
    const store = readLearnStore();
    store.track = track;
    writeLearnStore(store);
  }

  /**
   * 累计经验（2026-11-27）：多邻国式激励。
   * 只在**真实学习动作**后累加（评了一个词 / 完成一课），不做假分、不做签到送分。
   */
  export function addXp(amount: number): number {
    if (!Number.isFinite(amount) || amount <= 0) return getTotalXp();
    const store = readLearnStore();
    store.xp = Math.max(0, Math.round((store.xp || 0) + amount));
    writeLearnStore(store);
    return store.xp;
  }

  export function getTotalXp(): number {
    const xp = readLearnStore().xp;
    return typeof xp === 'number' && Number.isFinite(xp) ? xp : 0;
  }

/* ------------------------------------------------------------------ *
 * 学科赛道：题库进度的安全读取 + 模拟考入口的组卷参数
 * （2026-11-29 审计 A-P0 / P1-4）
 * ------------------------------------------------------------------ */

export interface QuestionBankStatsSafe {
  /** 读失败时是全 0（页面据此显示失败态，不是白屏） */
  stats: { answeredQuestions: number; attempts: number; correctRate: number; wrongQuestions: number };
  /** 读取失败的原因（成功时为 null） */
  error: string | null;
}

/**
 * 安全地读题库练习进度。
 *
 * ★ 2026-11-29 审计 A-P0（学习页整页白屏）：
 * 改前是什么行为：学习页在**渲染期**直接 `createQuestionBankProgress(appStorage()).stats()`，
 * 而 stats() → readDoc 在「数据损坏 / 版本≠1」时**抛异常**
 * （questionBankProgress.ts:50,53），全仓又没有 ErrorBoundary
 * ⇒ 打开「学习」页就抛错 ⇒ 整页白屏、没有失败态也没有重试。
 * （题库页与错题本页都有失败态，唯独学习页没有。）
 * 改后：读失败返回全 0 + error 文案，页面渲染失败态（与题库页口径对齐）。
 */
export function safeQuestionBankStats(storage: ProgressStorage): QuestionBankStatsSafe {
  const empty = { answeredQuestions: 0, attempts: 0, correctRate: 0, wrongQuestions: 0 };
  try {
    return { stats: createQuestionBankProgress(storage).stats(), error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[learn] questionBankProgress read failed:', err);
    return { stats: empty, error: message };
  }
}

export interface MockExamEntry {
  /** 考试页 URL（带真实的体系 / 学科 / 考点） */
  url: string;
  examSystem: string;
  subject: string;
  tags: string[];
}

/**
 * 从本地题库推导一个**能组出卷**的模拟考入口参数（纯函数）。
 *
 * ★ 2026-11-29 审计 P1-4（模拟考入口必进「无法开考」错误页）：
 * 改前是什么行为：学习页的模拟考入口 `openPage('/pages/mockExam/index')` **不带任何 query**，
 * 而考试页取默认 `examSystem='alevel', subject='', tags=[]`
 * ⇒ buildMockExam 的 `q.subject === ''` 恒不匹配 ⇒ 返 null ⇒ 用户点进去必见「无法开考」。
 * 改后：按题库里**真实存在**的一道客观题（单选/判断）取出它的体系 / 学科 / 考点，
 * 拼成带 query 的 URL ⇒ buildMockExam 一定能组出卷。
 * 题库里一道客观题都没有时返回 null（由页面改跳题库页选卷，如实说明而不是给一个必然报错的空卷）。
 */
export function buildMockExamEntry(questions: Question[]): MockExamEntry | null {
  const q = (questions || []).find(
    (it) =>
      !!it &&
      (it.type === 'single' || it.type === 'judge') &&
      Array.isArray(it.knowledgeTags) &&
      it.knowledgeTags.length > 0
  );
  if (!q) return null;
  const tags = q.knowledgeTags.slice();
  const enc = (s: string) => encodeURIComponent(s);
  return {
    examSystem: q.examSystem,
    subject: q.subject,
    tags,
    url:
      `/pages/mockExam/index?examSystem=${enc(q.examSystem)}` +
      `&subject=${enc(q.subject)}` +
      `&tags=${enc(tags.join('|'))}` +
      `&title=${enc(q.subject)}`
  };
}
