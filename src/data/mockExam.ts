/**
 * 模拟考试组卷引擎。
 *
 * 定位（务必说清，别让用户误解）：
 *   历年真题库只存**考卷结构**（考试局 / 科目 / 单元 / 历年考季），不存试卷内容，
 *   版权在考试局与转存站；本仓库既不复制也不解析真题。
 *   所以这里的「模拟卷」= **按某套真题的考点范围，从本地题库抽题组卷**：
 *   考卷结构来自真题，题目来自本地题库（自编示例题）。
 *   它**不是**原卷真题，也**不含**真题内容 —— 这一点在卷面与结果页都要如实写出来。
 *
 * 组卷规则：
 *   ① 只抽 examSystem / subject 对得上、且考点落在该真题单元范围内的题；
 *   ② 按考点**轮转**抽题（而不是按题库顺序切一段），保证覆盖面而不是运气；
 *   ③ 本地题库不够时**如实报缺口**（shortage），不拿不相干的题凑数；
 *   ④ 判分复用题库的 gradeAnswer —— 不另写一套，避免两边口径分叉。
 */
import type { ExamSystem, Question, QuestionType } from '@/types/questionBank';
import { gradeAnswer, type UserResponse } from '@/utils/questionBankGrading';
import type { QuestionBankStorage } from './questionBankRepo';

export interface MockExamOptions {
  /** 卷名，例如「Edexcel 数学 · 纯数 1」 */
  title: string;
  /** 副标题：考卷来源说明 */
  subtitle?: string;
  /** 题库体系 */
  examSystem: ExamSystem;
  /** 题库里的学科 */
  subject: string;
  /** 该真题单元覆盖的考点（来自 paperExamMap 的显式映射） */
  tags: string[];
  /** 目标题量，默认 20 */
  targetCount?: number;
  /** 每题分值，默认 5 */
  scorePerQuestion?: number;
  /** 随机种子；不传则随机（测试里传固定值以保证可复现） */
  seed?: number;
  /**
   * 参与组卷的题型。默认四种题型全取 ——
   * 作答页已支持多选（可多选切换）与填空（按空位输入），不再把这两类排除在考试外。
   */
  includeTypes?: QuestionType[];
}

export interface MockExamPlan {
  id: string;
  title: string;
  subtitle: string;
  questionIds: string[];
  total: number;
  scorePerQuestion: number;
  totalScore: number;
  passScore: number;
  durationMin: number;
  /** 各考点的命中题数（卷面「覆盖考点」用） */
  coverage: { tag: string; count: number }[];
  /** 目标题量 */
  targetCount: number;
  /** 题库不足时的缺口（>0 表示本地题不够，卷面要如实说明） */
  shortage: number;
  /** 诚实性说明：卷面与结果页都要显示 */
  sourceNote: string;
}

export const MOCK_EXAM_SOURCE_NOTE =
  '题目来自本地题库（自编练习题），按该真题的考卷结构与考点范围组卷；不是原卷真题，也不含真题内容。';

export const MOCK_EXAM_DEFAULT_COUNT = 20;
export const MOCK_EXAM_DEFAULT_SCORE = 5;
/** 组卷页可选题量。小卷用来快速自测，大卷贴近真题节奏。 */
export const MOCK_EXAM_COUNT_OPTIONS = [5, 10, 20] as const;
/**
 * 每题时长（分钟）。卷面时长按**实际入卷题量**换算，不再写死 10 分钟下限 + 不设下限：
 * 旧实现 `max(10, ceil(n*1.5))` 让「1 题」也考 10 分钟（2026-12-09 旅程审计：点模拟考场
 * 直接进 10 分钟、1 道题的考试，页面自己写「目标 20 题，少 19 题」）。
 * 现在题量不足由组卷页在开考前阻断；能开考的卷至少 5 题，时长与题量同步变化。
 */
export const MOCK_EXAM_MINUTES_PER_QUESTION = 1.5;
export const MOCK_EXAM_MIN_DURATION = 10;
export const MOCK_EXAM_MAX_DURATION = 120;

/** 题量 → 时长（分钟）。组卷页展示与组卷引擎共用同一个函数，口径不会分叉。 */
export function mockExamDurationMin(count: number): number {
  const n = Math.max(1, Math.floor(Number.isFinite(count) ? count : 1));
  return Math.min(MOCK_EXAM_MAX_DURATION, Math.max(MOCK_EXAM_MIN_DURATION, Math.ceil(n * MOCK_EXAM_MINUTES_PER_QUESTION)));
}

export interface MockExamScope {
  examSystem: ExamSystem;
  subject: string;
  /** 该卷覆盖的考点；传空数组表示不按考点收窄 */
  tags: string[];
  includeTypes?: QuestionType[];
}

/**
 * 某范围下本地题库能组出多少题。
 * 组卷页用它**在开考前**回答「这个范围够不够 N 题」——引擎与页面共用同一过滤条件，
 * 不会出现「页面说够、开考只有 1 题」。buildMockExam 的候选筛选也走这里。
 */
export function mockExamCandidates(questions: Question[], scope: MockExamScope): Question[] {
  const types = scope.includeTypes ?? (['single', 'multi', 'fill', 'judge'] as QuestionType[]);
  const tagSet = new Set(scope.tags);
  return questions.filter(
    (q) =>
      q.examSystem === scope.examSystem &&
      q.subject === scope.subject &&
      types.includes(q.type) &&
      (tagSet.size === 0 || q.knowledgeTags.some((t) => tagSet.has(t)))
  );
}

export function countMockExamCandidates(questions: Question[], scope: MockExamScope): number {
  return mockExamCandidates(questions, scope).length;
}

/** Fisher–Yates；给了 seed 就可复现 */
function shuffle<T>(list: T[], seed?: number): T[] {
  const out = list.slice();
  let s = seed;
  const rnd = () => {
    if (s === undefined) return Math.random();
    // xorshift32：够随机且可复现
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

/**
 * 按真题考点范围组一套卷。
 * 返回 null = 本地题库里没有一道题落在该范围内（= 这套真题组不了卷）。
 */
export function buildMockExam(questions: Question[], opts: MockExamOptions): MockExamPlan | null {
  const target = opts.targetCount ?? MOCK_EXAM_DEFAULT_COUNT;
  const scorePerQuestion = opts.scorePerQuestion ?? MOCK_EXAM_DEFAULT_SCORE;
  // 默认四种题型都抽：作答页对多选/填空都有对应控件，判分也走同一条 gradeAnswer。
  // 候选筛选与「够不够 N 题」的判定共用 mockExamCandidates —— 页面说够几题，这里就是几题。
  const cands = mockExamCandidates(questions, {
    examSystem: opts.examSystem,
    subject: opts.subject,
    tags: opts.tags,
    includeTypes: opts.includeTypes
  });
  if (!cands.length) return null;
  /* 考点范围留空 = 整个学科：从候选里反推考点，避免「空 tags ⇒ 0 题入卷」的假成功。 */
  const scopeTags = opts.tags.length ? opts.tags : [...new Set(cands.flatMap((q) => q.knowledgeTags))];

  // 按考点分桶（一个题可落多个桶）
  const buckets = new Map<string, Question[]>();
  for (const tag of scopeTags) buckets.set(tag, []);
  for (const q of cands) {
    for (const t of q.knowledgeTags) {
      const bucket = buckets.get(t);
      if (bucket) bucket.push(q);
    }
  }

  // 轮转抽题：每轮每个考点各出 1 题（已被别的桶选走的跳过），保证覆盖面
  const picked: Question[] = [];
  const pickedIds = new Set<string>();
  /* 轮数上限必须够抽满 target —— 原来是 tags.length * 4，单个考点时最多抽 4 题，
   * 于是「AI 出一套」生成了 6 道却只考 4 道（2026-11-16 实测）。
   * 每轮每个考点各抽 1 题，所以轮数 = target / 标签数 就够；取两者较大值兼容标签多的场景。 */
  const maxRounds = Math.max(
    scopeTags.length * 4,
    Math.ceil(target / Math.max(1, scopeTags.length)) + 1
  );
  for (let round = 0; round < maxRounds && picked.length < target; round++) {
    let progressed = false;
    for (const tag of scopeTags) {
      if (picked.length >= target) break;
      const bucket = buckets.get(tag);
      if (!bucket) continue;
      const idx = bucket.findIndex((x) => !pickedIds.has(x.id));
      if (idx < 0) continue;
      pickedIds.add(bucket[idx].id);
      picked.push(bucket[idx]);
      bucket.splice(idx, 1);
      progressed = true;
    }
    if (!progressed) break;
  }

  const ordered = shuffle(picked, opts.seed);
  const coverage = scopeTags.map((tag) => ({
    tag,
    count: ordered.filter((q) => q.knowledgeTags.includes(tag)).length
  }));
  const totalScore = ordered.length * scorePerQuestion;

  return {
    id: `mock-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
    title: opts.title,
    subtitle: opts.subtitle || '',
    questionIds: ordered.map((q) => q.id),
    total: ordered.length,
    scorePerQuestion,
    totalScore,
    passScore: Math.ceil(totalScore * 0.6),
    durationMin: mockExamDurationMin(ordered.length),
    coverage,
    targetCount: target,
    shortage: Math.max(0, target - ordered.length),
    sourceNote: MOCK_EXAM_SOURCE_NOTE
  };
}

export interface MockExamDetail {
  question: Question;
  response: UserResponse;
  correct: boolean;
}

export interface MockExamResult {
  score: number;
  totalScore: number;
  pass: boolean;
  correctCount: number;
  total: number;
  /** 逐题明细（按卷面顺序） */
  details: MockExamDetail[];
}

/** 判分：判据复用题库的 gradeAnswer，不另写一套 */
export function gradeMockExam(
  questions: Question[],
  responses: Record<string, UserResponse>,
  scorePerQuestion: number = MOCK_EXAM_DEFAULT_SCORE
): MockExamResult {
  const details: MockExamDetail[] = questions.map((question) => {
    const response = responses[question.id];
    return { question, response, correct: gradeAnswer(question, response) };
  });
  const correctCount = details.filter((d) => d.correct).length;
  const totalScore = questions.length * scorePerQuestion;
  const score = correctCount * scorePerQuestion;
  return {
    score,
    totalScore,
    pass: score >= Math.ceil(totalScore * 0.6),
    correctCount,
    total: questions.length,
    details
  };
}

/* ---------------- 会话存取（考试页 → 结果页之间传卷面） ---------------- */

export interface MockExamSession {
  id: string;
  title: string;
  subtitle: string;
  plan: MockExamPlan;
  /** 题目快照：题库若在考试期间变动，判分要仍按出卷时的内容来 */
  questions: Question[];
  responses: Record<string, UserResponse>;
  startedAt: number;
  finishedAt?: number;
}

const SESSION_KEY = 'mock-exam-session';

export function saveMockExamSession(storage: QuestionBankStorage, session: MockExamSession): void {
  storage.setStorageSync(SESSION_KEY, session);
}

export function loadMockExamSession(storage: QuestionBankStorage): MockExamSession | null {
  const raw = storage.getStorageSync(SESSION_KEY);
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as MockExamSession;
  if (!s || !s.plan || !Array.isArray(s.questions) || !s.questions.length) return null;
  return s;
}
