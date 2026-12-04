/**
 * 定级测评：9 道「看词选义」，按级别定档，给出课程起点与考试体系参考。
 *
 * 三条边界（别为了好看改掉）：
 *   ① 这是**词义识别速测**，不是完整考试 —— 结果页必须写明，不能让用户以为这是 JLPT/雅思成绩。
 *   ② 课程只覆盖到 N3 / B1 / TOPIK 3 级。测出更高不虚构课程，直接说「已超出当前覆盖」。
 *   ③ 雅思/托福是按 CEFR 换算的**参考区间**（官方不互认），必须标「参考」。
 *
 * 题目由现有词库生成，不新增语料 —— 测评不能比课程本身更"丰富"。
 */
import { LEARN_LANGS, type LearnLangId } from './learn';

/** 每级抽几题（3 级 × 3 题 = 9 题，一屏一题不会太累） */
const PER_LEVEL = 3;
/** 该级答对 ≥ 此数视为通过（允许错 1 题，避免手滑把起点打回零基础） */
const PASS_RATIO = 2 / 3;

/**
 * 级别 → 考试体系档位。
 *
 * ⚠️ 这些是**公开对照的常见区间**，不是官方换算：
 *   · JLPT 与 CEFR 官方不互认，N5≈A1–A2 / N4≈A2–B1 / N3≈B1–B2 是培训机构的通行说法；
 *   · 雅思/托福区间取自 ETS 与剑桥公布的 CEFR 对照表；
 *   · 一律标「参考」，不做「你雅思能考几分」的推断。
 */
export interface LevelRank {
  jlpt?: string;
  cefr?: string;
  topik?: string;
  ielts?: string;
  toefl?: string;
}

export const LEVEL_RANK: Record<string, LevelRank> = {
  'en-a1': { cefr: 'A1', ielts: '2.5–3.5', toefl: '0–31' },
  'en-a2': { cefr: 'A2', ielts: '3.5–4.5', toefl: '32–41' },
  'en-b1': { cefr: 'B1', ielts: '4.5–5.5', toefl: '42–71' },
  'ja-a1': { jlpt: 'N5', cefr: 'A1–A2' },
  'ja-a2': { jlpt: 'N4', cefr: 'A2–B1' },
  'ja-b1': { jlpt: 'N3', cefr: 'B1–B2' },
  'ko-a1': { topik: '1 级', cefr: 'A1' },
  'ko-a2': { topik: '2 级', cefr: 'A2' },
  'ko-b1': { topik: '3 级', cefr: 'B1' }
};

export interface PlacementQuestion {
  /** 词 id（同时作为答题记录 key） */
  id: string;
  /** 级别复合键：textbookId:levelId（不同教材可能有同名级别） */
  levelKey: string;
  levelIndex: number;
  term: string;
  reading?: string;
  /** 正确释义（= 词的中文意思） */
  answer: string;
  /** 4 个选项（含正确答案） */
  options: string[];
}

/** 稳定哈希：让每题干扰项不同、但每次进来题目一致（可复现、可测试） */
function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/**
 * 生成测评题：按级别从低到高，每级取前 PER_LEVEL 个词。
 * 用「前 N 个」而不是随机抽 —— 同一份词库每次出同一套题，结果可比、可复现。
 */
export function buildPlacement(langId: LearnLangId): PlacementQuestion[] {
  const lang = LEARN_LANGS.find((l) => l.id === langId);
  if (!lang) return [];

  const levels = lang.textbooks.flatMap((tb) =>
    tb.levels.map((lv) => ({ key: `${tb.id}:${lv.id}`, levels: lv }))
  );
  // 全部词义池：干扰项从这里取（同语种，不会冒出别的语言的释义）
  const pool = levels.flatMap((x) => x.levels.courses.flatMap((c) => c.words.map((w) => w.meaning)));
  const uniqPool = [...new Set(pool)];

  const questions: PlacementQuestion[] = [];
  levels.forEach((x, levelIndex) => {
    const words = x.levels.courses.flatMap((c) => c.words).slice(0, PER_LEVEL);
    words.forEach((w) => {
      const others = uniqPool.filter((m) => m !== w.meaning);
      const start = others.length > 0 ? hashStr(w.id) % others.length : 0;
      const distractors: string[] = [];
      for (let k = 0; k < 3 && k < others.length; k += 1) {
        const pick = others[(start + k) % others.length];
        if (!distractors.includes(pick)) distractors.push(pick);
      }
      questions.push({
        id: w.id,
        levelKey: x.key,
        levelIndex,
        term: w.term,
        reading: w.reading,
        answer: w.meaning,
        options: [w.meaning, ...distractors].sort()
      });
    });
  });
  return questions;
}

export interface PlacementLevelResult {
  levelKey: string;
  levelIndex: number;
  levelId: string;
  levelName: string;
  levelNameEn: string;
  correct: number;
  total: number;
  passed: boolean;
}

export interface PlacementOutcome {
  correct: number;
  total: number;
  byLevel: PlacementLevelResult[];
  /** 建议起点课程 id */
  courseId: string;
  /** 建议起点课程名（中/英） */
  courseTitle: string;
  courseTitleEn: string;
  /** 建议级别（该级的级别 id，用于取档位） */
  levelId: string;
  /** 建议级别的展示名（会话教材的级别没有 JLPT/CEFR 档位，用它兜底） */
  levelName: string;
  levelNameEn: string;
  /**
   * 用来展示档位的级别 id：已通过的级别里**最高且有考试体系映射**的那个。
   * 会话教材的「开口篇/表达篇」没有 JLPT/CEFR 对应 —— 全对时不能拿它当"你的水平"，
   * 否则英语全对会显示「表达篇」而不是 B1。
   */
  rankLevelId: string;
  /** 已到达当前课程覆盖上限（全级通过） */
  atCeiling: boolean;
  /** 连最低一级都没通过（档位应显示「入门以下」，不是「N5」） */
  belowEntry: boolean;
  /** 最高级别的展示名（用于「最高 {level}」文案） */
  topLevelName: string;
  topLevelNameEn: string;
  /** 最高级别的档位（上限说明用） */
  topRank: LevelRank;
}

/**
 * 评分与定档。
 *
 * 规则：按级别从低到高，第一个「答对不足 2/3」的级别就是起点级别；
 * 全级通过 ⇒ 起点落在最后一级的最后一课，并标记 atCeiling（课程已到顶）。
 * 不做「答对越多档位越高」的连续换算 —— 3 题一级的样本量撑不起更细的分档。
 */
export function scorePlacement(
  langId: LearnLangId,
  answers: Record<string, string>
): PlacementOutcome | null {
  const lang = LEARN_LANGS.find((l) => l.id === langId);
  if (!lang) return null;
  const questions = buildPlacement(langId);
  if (questions.length === 0) return null;

  const levels = lang.textbooks.flatMap((tb) =>
    tb.levels.map((lv) => ({ key: `${tb.id}:${lv.id}`, lv }))
  );

  const byLevel: PlacementLevelResult[] = levels.map((x, levelIndex) => {
    const qs = questions.filter((q) => q.levelIndex === levelIndex);
    const correct = qs.filter((q) => answers[q.id] === q.answer).length;
    const total = qs.length;
    return {
      levelKey: x.key,
      levelIndex,
      levelId: x.lv.id,
      levelName: x.lv.name,
      levelNameEn: x.lv.nameEn,
      correct,
      total,
      passed: total > 0 && correct / total >= PASS_RATIO
    };
  });

  const firstFailed = byLevel.find((b) => !b.passed);
  const atCeiling = !firstFailed;

  // 起点级别：第一个没通过的级别；全通过 ⇒ 最后一级
  const target = firstFailed || byLevel[byLevel.length - 1];
  const targetLevel = levels[target.levelIndex].lv;
  const targetCourse = atCeiling
    ? targetLevel.courses[targetLevel.courses.length - 1]
    : targetLevel.courses[0];

  const top = levels[levels.length - 1].lv;
  const topRank = LEVEL_RANK[top.id] || {};
  const rankLevel = [...byLevel].reverse().find((b) => b.passed && LEVEL_RANK[b.levelId]);

  return {
    correct: byLevel.reduce((n, b) => n + b.correct, 0),
    total: questions.length,
    byLevel,
    courseId: targetCourse.id,
    courseTitle: targetCourse.title,
    courseTitleEn: targetCourse.titleEn,
    levelId: targetLevel.id,
    levelName: targetLevel.name,
    levelNameEn: targetLevel.nameEn,
    rankLevelId: rankLevel ? rankLevel.levelId : '',
    atCeiling,
    belowEntry: byLevel.length > 0 && !byLevel[0].passed,
    topLevelName: top.name,
    topLevelNameEn: top.nameEn,
    topRank
  };
}

/** 取某级别的档位（找不到返回空对象，调用方按空处理） */
export function rankOf(levelId: string): LevelRank {
  return LEVEL_RANK[levelId] || {};
}
