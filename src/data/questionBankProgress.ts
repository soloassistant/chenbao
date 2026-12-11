/**
 * 题库答题记录 / 错题本仓储（接入批次 5/6）。
 *
 * 只落本机 storage：`questionBankProgress` 已按设备级豁免登记在 verify-h5-coverage，
 * 到期条件是「进度接入 cloudSync」的那一笔必须删除豁免并挪进 CROSS_DEVICE_KEYS。
 *
 * 语义：
 *   · attempts / correctCount / wrongCount 是累计计数，答对不会把「曾经答错」抹掉；
 *   · mistakes() 只列 wrongCount > 0 的题（错题本是复习清单，不是「最近一次答错」）；
 *   · 读不懂的版本/损坏数据一律抛错，页面渲染失败态 —— 绝不静默当「没有错题」。
 */
import {
  PRACTICE_LOG_KEY,
  PRACTICE_LOG_KEEP_DAYS,
  appendAnswer,
  heatmapCounts,
  localDateKey,
  readPracticeLog,
  type PracticeType
} from './practiceLog';

export const QUESTION_BANK_PROGRESS_KEY = 'questionBankProgress';
export const QUESTION_BANK_PROGRESS_VERSION = 1;

/**
 * 每日答题日志（2026-12-03 起：只有次数；2026-12-09 起：加题型与对错）。
 *
 * 为什么不塞进 progress 文档：entries 是「每题一条」，天然没有「每天答了几次」这个维度；
 * 塞进去要给文档加字段、动版本号、写迁移，代价远大于收益。
 * 这里只累加、不迁移：老用户从升级当天开始有记录，之前的天数就是空的 —— 如实呈现，不补假数据。
 *
 * ★ 2026-12-09：键名**不变**（历史次数继续有效），值的形状升级为「天 → { a, c, x, t }」，
 *   读的时候允许旧值（number）混存。真正的口径与读写实现都在 `data/practiceLog.ts`，
 *   本文件只负责「题库作答」这条链路往里记一笔，避免两处各算一套。
 */
export const QUESTION_BANK_DAILY_KEY = PRACTICE_LOG_KEY;
/** 只保留最近 400 天（热力图最多看 16 周，留足余量，避免无限增长） */
export const DAILY_KEEP_DAYS = PRACTICE_LOG_KEEP_DAYS;

/**
 * 本地日期键（YYYY-MM-DD）—— 实现在 `data/practiceLog.ts`（那里是唯一口径）。
 *
 * 不能直接切 ISO 串前 10 位：那是 UTC。UTC+8 早上 8 点前答题会被记到「昨天」，
 * 热力图会莫名其妙少一天。
 */
export { localDateKey };

/**
 * 读取每日答题次数（热力图用）。只取「已提交作答次数」，坏数据返回空对象 ——
 * 一张统计图不该让整页崩掉。
 */
export function readDailyCounts(storage: ProgressStorage): Record<string, number> {
  return heatmapCounts(readPracticeLog(storage));
}

export interface ProgressStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
}

export class QuestionBankProgressError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'QuestionBankProgressError';
    this.code = code;
  }
}

export interface ProgressEntry {
  questionId: string;
  attempts: number;
  correctCount: number;
  wrongCount: number;
  lastCorrect: boolean;
  lastAnsweredAt: string;
}

export interface ProgressStats {
  answeredQuestions: number;
  attempts: number;
  correctRate: number;
  wrongQuestions: number;
}

interface ProgressDoc { version: number; entries: ProgressEntry[] }

function readDoc(storage: ProgressStorage): ProgressDoc {
  const raw = storage.getStorageSync(QUESTION_BANK_PROGRESS_KEY);
  if (raw === '' || raw === undefined || raw === null) return { version: QUESTION_BANK_PROGRESS_VERSION, entries: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new QuestionBankProgressError('questionBankProgress.corrupt', '答题记录不是对象，拒绝读取');
  const doc = raw as ProgressDoc;
  if (doc.version !== QUESTION_BANK_PROGRESS_VERSION) {
    throw new QuestionBankProgressError('questionBankProgress.versionUnsupported', `不支持的回答记录版本 ${doc.version}（当前 ${QUESTION_BANK_PROGRESS_VERSION}）`);
  }
  if (!Array.isArray(doc.entries)) throw new QuestionBankProgressError('questionBankProgress.corrupt', '答题记录的 entries 不是数组');
  return { version: QUESTION_BANK_PROGRESS_VERSION, entries: doc.entries.slice() };
}

function writeDoc(storage: ProgressStorage, entries: ProgressEntry[]): void {
  storage.setStorageSync(QUESTION_BANK_PROGRESS_KEY, { version: QUESTION_BANK_PROGRESS_VERSION, entries });
}

export interface QuestionBankProgress {
  /**
   * 记一次作答。
   * @param meta.type 题型。**必须传**才能进分题型正确率；不传只进当天总数
   *                  （宁可少归一类，也不许把没标题型的作答硬塞进某一类把统计算歪）。
   */
  record(questionId: string, correct: boolean, meta?: { type?: PracticeType }): ProgressEntry;
  get(questionId: string): ProgressEntry | null;
  list(): ProgressEntry[];
  /** 错题本：曾经答错过的题，按最近作答时间倒序。 */
  mistakes(): ProgressEntry[];
  stats(): ProgressStats;
}

export function createQuestionBankProgress(storage: ProgressStorage, options: { now?: () => string } = {}): QuestionBankProgress {
  const now = options.now ?? (() => new Date().toISOString());
  return {
    record(questionId, correct, meta) {
      if (typeof questionId !== 'string' || !questionId.trim()) throw new QuestionBankProgressError('questionBankProgress.invalidId', 'questionId 不能为空');
      const doc = readDoc(storage);
      const idx = doc.entries.findIndex((e) => e.questionId === questionId);
      const prev = idx >= 0 ? doc.entries[idx] : null;
      const entry: ProgressEntry = {
        questionId,
        attempts: (prev?.attempts ?? 0) + 1,
        correctCount: (prev?.correctCount ?? 0) + (correct ? 1 : 0),
        wrongCount: (prev?.wrongCount ?? 0) + (correct ? 0 : 1),
        lastCorrect: correct,
        lastAnsweredAt: now()
      };
      const entries = doc.entries.slice();
      if (idx >= 0) entries[idx] = entry; else entries.push(entry);
      writeDoc(storage, entries);
      /* 日活 + 题型累加放在进度写成功之后：进度都没落盘的话，日志也不该多记一笔。
         统一在 record 里累加，单题练习、模拟考交卷两条路径自动都覆盖到（一处收口）。
         ★ 2026-12-09：这里补上了**题型**（此前只记次数，看不出哪种题型在拖后腿）。 */
      const at = new Date(now());
      appendAnswer(storage, meta?.type ?? null, correct, Number.isFinite(at.getTime()) ? at : new Date());
      return entry;
    },
    get(questionId) {
      return readDoc(storage).entries.find((e) => e.questionId === questionId) ?? null;
    },
    list() {
      return readDoc(storage).entries;
    },
    mistakes() {
      return readDoc(storage).entries
        .filter((e) => e.wrongCount > 0)
        .sort((a, b) => (a.lastAnsweredAt < b.lastAnsweredAt ? 1 : -1));
    },
    stats() {
      const entries = readDoc(storage).entries;
      const attempts = entries.reduce((n, e) => n + e.attempts, 0);
      const correct = entries.reduce((n, e) => n + e.correctCount, 0);
      return {
        answeredQuestions: entries.length,
        attempts,
        correctRate: attempts === 0 ? 0 : correct / attempts,
        wrongQuestions: entries.filter((e) => e.wrongCount > 0).length
      };
    }
  };
}
