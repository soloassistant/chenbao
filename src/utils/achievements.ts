/**
 * 学习成就激励（MVP）：徽章由真实学习数据驱动解锁，本地 storage 持久化解锁时间。
 * 结构向后兼容云同步（后续接社区云库时可直接上云）。
 */
import Taro from '@tarojs/taro';
import { LEARN_LANGS } from '@/data/learn';
import { readLearnStore, getStreak } from './learn';
import { appStorage } from './appStorage';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { runtimeIsEn } from './langRuntime';
import type { LearnTrack } from './learnSrs';

const ACHIEVE_STORE_KEY = 'learnAchievements';

export interface Achievement {
  id: string;
  icon: string;
  name: string;
  desc: string;
  unlockedAt: string | null;
  /** 0-100 解锁进度（未解锁时展示） */
  progress: number;
}

/**
 * 徽章文案的双语字典（2026-11-29 审计 P1-7：英文界面漏中文）。
 *
 * 为什么不进 src/store/language.ts：那一个文件本轮由别的会话持有未提交改动，
 * 此刻插键会把对方未完成的键一起带进提交（同款范式见 src/pages/mine/feedbackText.ts）。
 *
 * 改前是什么行为：8 枚徽章的 name / desc 全部硬编码中文
 * ⇒ 英文界面下整块「成就」露中文。
 */
export const ACHIEVEMENT_TEXT: Record<'zh' | 'en', Record<string, { name: string; desc: string }>> = {
  zh: {
    'first-word': { name: '开口第一词', desc: '掌握第一个单词' },
    'words-20': { name: '词汇新手', desc: '累计掌握 20 个单词' },
    'words-60': { name: '词汇达人', desc: '累计掌握 60 个单词' },
    'streak-3': { name: '三日之约', desc: '连续打卡 3 天' },
    'streak-7': { name: '一周不断', desc: '连续打卡 7 天' },
    'first-course': { name: '首课通关', desc: '完成第一门课程' },
    'courses-3': { name: '课程三连', desc: '完成 3 门课程' },
    polyglot: { name: '多语之星', desc: '在 2 个语种都有学习记录' },
    'qb-first': { name: '首题开张', desc: '在题库完成第一道题' },
    'qb-10': { name: '刷题十道', desc: '累计完成 10 道题' },
    'qb-accuracy': { name: '八成命中', desc: '答满 10 次且正确率达到 80%' },
    'qb-clean': { name: '错题翻篇', desc: '错题本里的每道题都至少做对过一次' }
  },
  en: {
    'first-word': { name: 'First Word', desc: 'Master your first word' },
    'words-20': { name: 'Word Starter', desc: 'Master 20 words in total' },
    'words-60': { name: 'Word Expert', desc: 'Master 60 words in total' },
    'streak-3': { name: 'Three-Day Pact', desc: 'Check in 3 days in a row' },
    'streak-7': { name: 'Full Week', desc: 'Check in 7 days in a row' },
    'first-course': { name: 'First Course Done', desc: 'Finish your first course' },
    'courses-3': { name: 'Course Trio', desc: 'Finish 3 courses' },
    polyglot: { name: 'Polyglot', desc: 'Practise in 2 languages' },
    'qb-first': { name: 'First Question', desc: 'Answer your first question in the bank' },
    'qb-10': { name: 'Ten Down', desc: 'Answer 10 questions in total' },
    'qb-accuracy': { name: 'Sharp Shooter', desc: '80% accuracy over at least 10 attempts' },
    'qb-clean': { name: 'All Cleared', desc: 'Every mistake has been answered right at least once' }
  }
};

/**
 * 全语种聚合统计。
 *
 * ★ 2026-12-02 教材维度：跨**所有教材**聚合（成就看的是"总共掌握了多少词"，
 * 不是"当前教材学了多少"）⇒ 换教材不该让已解锁的成就掉回去。
 */
function totalStats() {
  const store = readLearnStore();
  let learned = 0;
  let coursesDone = 0;
  const langsTouched = new Set<string>();
  let coursesTotal = 0;
  LEARN_LANGS.forEach((lang) =>
    lang.textbooks.forEach((book) =>
      book.levels.forEach((lv) =>
        lv.courses.forEach((c) => {
          coursesTotal += 1;
          const mastered = store.progress[c.id]?.learned.length || 0;
          if (mastered > 0) langsTouched.add(lang.id);
          learned += mastered;
          if (c.words.length > 0 && mastered >= c.words.length) coursesDone += 1;
        })
      )
    )
  );
  return { learned, coursesDone, langsTouched: langsTouched.size, coursesTotal };
}

/** 评估中间态：带命中标记 */
type EvaluatedAchievement = Achievement & { hit: boolean };

/** 成就定义与判定（streak/词数/课数/语种广度）
 *
 * ★ 2026-11-29（P1-7）：name / desc 不再硬编码中文，改由 ACHIEVEMENT_TEXT 按界面语言取。
 * 判定逻辑（hit / progress）保持不变。
 */
type AchievementDef = Omit<Achievement, 'unlockedAt'> & { hit: boolean };

/**
 * 学科赛道的真实数据源（题库进度 + 错题明细）。
 *
 * 为什么直接读 createQuestionBankProgress 而不是 safeQuestionBankStats：
 * 后者只返回聚合数字，而「错题翻篇」这枚徽章需要**每条错题的最后一次是否做对**。
 * 异常处理与 safe 保持同口径：读不出来按 0 + 留痕，不让存储损坏把整页成就带崩。
 */
function subjectStats() {
  try {
    const progress = createQuestionBankProgress(appStorage());
    const stats = progress.stats();
    const mistakes = progress.mistakes();
    return {
      ...stats,
      mistakesTotal: mistakes.length,
      mistakesMastered: mistakes.filter((m) => m.lastCorrect).length
    };
  } catch (err) {
    console.warn('[achievements] question bank stats read failed:', err);
    return {
      answeredQuestions: 0,
      attempts: 0,
      correctRate: 0,
      wrongQuestions: 0,
      mistakesTotal: 0,
      mistakesMastered: 0
    };
  }
}

/** 语言赛道 8 枚（原有逻辑不变，只是从 evaluate 里抽出来） */
function languageDefs(copy: Record<string, { name: string; desc: string }>): AchievementDef[] {
  const total = totalStats();
  const streak = getStreak();
  return [
    {
      id: 'first-word',
      icon: '🌱',
      name: copy['first-word'].name,
      desc: copy['first-word'].desc,
      hit: total.learned >= 1,
      progress: Math.min(100, total.learned * 100)
    },
    {
      id: 'words-20',
      icon: '📚',
      name: copy['words-20'].name,
      desc: copy['words-20'].desc,
      hit: total.learned >= 20,
      progress: Math.min(100, Math.round((total.learned / 20) * 100))
    },
    {
      id: 'words-60',
      icon: '🎓',
      name: copy['words-60'].name,
      desc: copy['words-60'].desc,
      hit: total.learned >= 60,
      progress: Math.min(100, Math.round((total.learned / 60) * 100))
    },
    {
      id: 'streak-3',
      icon: '🔥',
      name: copy['streak-3'].name,
      desc: copy['streak-3'].desc,
      hit: streak >= 3,
      progress: Math.min(100, Math.round((streak / 3) * 100))
    },
    {
      id: 'streak-7',
      icon: '⚡',
      name: copy['streak-7'].name,
      desc: copy['streak-7'].desc,
      hit: streak >= 7,
      progress: Math.min(100, Math.round((streak / 7) * 100))
    },
    {
      id: 'first-course',
      icon: '🏁',
      name: copy['first-course'].name,
      desc: copy['first-course'].desc,
      hit: total.coursesDone >= 1,
      progress: Math.min(100, Math.round((total.coursesDone / 1) * 100))
    },
    {
      id: 'courses-3',
      icon: '🏆',
      name: copy['courses-3'].name,
      desc: copy['courses-3'].desc,
      hit: total.coursesDone >= 3,
      progress: Math.min(100, Math.round((total.coursesDone / 3) * 100))
    },
    {
      id: 'polyglot',
      icon: '🌍',
      name: copy.polyglot.name,
      desc: copy.polyglot.desc,
      hit: total.langsTouched >= 2,
      progress: Math.min(100, Math.round((total.langsTouched / 2) * 100))
    }
  ];
}

/**
 * 学科赛道 4 枚（2026-12-03）。
 *
 * 为什么之前没有：社区页固定返回语言那 8 枚 ⇒ 学科用户刷再多题也永远 0/8，
 * 页面上没有任何一枚徽章是他能解锁的。这里每一枚都**由题库真实统计派生**，
 * 没有数据就如实 0% —— 不为了好看给假进度。
 */
function subjectDefs(copy: Record<string, { name: string; desc: string }>): AchievementDef[] {
  const s = subjectStats();
  return [
    {
      id: 'qb-first',
      icon: '📝',
      name: copy['qb-first'].name,
      desc: copy['qb-first'].desc,
      hit: s.answeredQuestions >= 1,
      progress: Math.min(100, s.answeredQuestions * 100)
    },
    {
      id: 'qb-10',
      icon: '🧮',
      name: copy['qb-10'].name,
      desc: copy['qb-10'].desc,
      hit: s.answeredQuestions >= 10,
      progress: Math.min(100, Math.round((s.answeredQuestions / 10) * 100))
    },
    {
      id: 'qb-accuracy',
      icon: '🎯',
      name: copy['qb-accuracy'].name,
      desc: copy['qb-accuracy'].desc,
      // 先攒够 10 次再谈正确率：3 次里蒙对 2 次不算「八成命中」
      hit: s.attempts >= 10 && s.correctRate >= 0.8,
      progress:
        s.attempts < 10
          ? Math.min(100, Math.round((s.attempts / 10) * 100))
          : Math.min(100, Math.round((s.correctRate / 0.8) * 100))
    },
    {
      id: 'qb-clean',
      icon: '🧹',
      name: copy['qb-clean'].name,
      desc: copy['qb-clean'].desc,
      /* ★ 2026-12-03 审计：改前是「答满 5 次且 wrongQuestions === 0」——
         wrongCount 只增不减（questionBankProgress 的设计：错题是复习清单，不是「最近一次答错」），
         只要错过一题就永远 > 0 ⇒ 这枚徽章实际上**不可解锁**，等于画饼。
         改成可达成且诚实的口径：错题本里每道题的**最后一次**都做对了（全都翻篇）。
         参照业界做法（连续答对才算出坑），这里只要求「每条错题最后一次做对」，
         因为数据层只有 lastCorrect，没有连续计数 —— 不为了凑指标去改数据模型。 */
      hit: s.mistakesTotal > 0 && s.mistakesMastered === s.mistakesTotal,
      progress:
        s.mistakesTotal === 0
          ? 0
          : Math.round((s.mistakesMastered / s.mistakesTotal) * 100)
    }
  ];
}

function evaluate(lang: 'zh' | 'en', track: LearnTrack = 'language'): EvaluatedAchievement[] {
  const copy = ACHIEVEMENT_TEXT[lang] || ACHIEVEMENT_TEXT.zh;
  const defs = track === 'subject' ? subjectDefs(copy) : languageDefs(copy);
  return defs.map(({ hit, ...d }) => ({ ...d, hit, unlockedAt: null as string | null }));
}

/**
 * 读取成就列表：解锁状态即时计算，解锁时间落库固化。
 *
 * ★ 2026-11-29（P1-7）：lang 缺省时按**当前界面语言**取（读侧单点 src/utils/langRuntime.ts）——
 * 调用方（pages/learnCommunity）不在本轮可改范围里，所以语言必须在这里自取。
 */
export function getAchievements(lang?: 'zh' | 'en', track: LearnTrack = 'language'): Achievement[] {
  const uiLang: 'zh' | 'en' = lang || (runtimeIsEn() ? 'en' : 'zh');
  let saved: Record<string, string> = {};
  try {
    const raw = Taro.getStorageSync(ACHIEVE_STORE_KEY);
    if (raw && typeof raw === 'object') saved = raw;
  } catch (err) {
    console.warn('[achievements] read failed:', err);
  }
  const evaluated = evaluate(uiLang, track);
  const result: Achievement[] = [];
  let changed = false;
  evaluated.forEach((a) => {
    if (a.hit) {
      const at = saved[a.id] || new Date().toISOString();
      if (!saved[a.id]) {
        saved[a.id] = at;
        changed = true;
      }
      result.push({ ...a, unlockedAt: at, progress: 100 });
    } else {
      result.push({ ...a, unlockedAt: null });
    }
  });
  if (changed) {
    try {
      Taro.setStorageSync(ACHIEVE_STORE_KEY, saved);
    } catch (err) {
      console.warn('[achievements] write failed:', err);
    }
  }
  return result;
}

/** 供社区动态展示的当前昵称（可后续接登录体系） */
export function getLearnerName(): string {
  try {
    const raw = Taro.getStorageSync('learnNickname');
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  } catch (err) {
    console.warn('[achievements] nickname read failed:', err);
  }
  return '我';
}

export function setLearnerName(name: string) {
  try {
    Taro.setStorageSync('learnNickname', name.trim().slice(0, 12));
  } catch (err) {
    console.warn('[achievements] nickname write failed:', err);
  }
}
