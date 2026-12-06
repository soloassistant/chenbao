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
export const QUESTION_BANK_PROGRESS_KEY = 'questionBankProgress';
export const QUESTION_BANK_PROGRESS_VERSION = 1;

/**
 * 每日答题次数（2026-12-03，练习热力图用）。
 *
 * 为什么不塞进 progress 文档：entries 是「每题一条」，天然没有「每天答了几次」这个维度；
 * 塞进去要给文档加字段、动版本号、写迁移，代价远大于收益。
 * 这里只累加、不迁移：老用户从升级当天开始有记录，之前的天数就是空的 —— 如实呈现，不补假数据。
 */
export const QUESTION_BANK_DAILY_KEY = 'questionBankDaily';
/** 只保留最近 400 天（热力图最多看 16 周，留足余量，避免无限增长） */
const DAILY_KEEP_DAYS = 400;

/**
 * 本地日期键（YYYY-MM-DD）。
 *
 * 不能直接切 ISO 串前 10 位：那是 UTC。UTC+8 早上 8 点前答题会被记到「昨天」，
 * 热力图会莫名其妙少一天。
 */
export function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function bumpDaily(storage: ProgressStorage, dateKey: string): void {
  try {
    const raw = storage.getStorageSync(QUESTION_BANK_DAILY_KEY);
    const map =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? { ...(raw as Record<string, number>) }
        : {};
    map[dateKey] = (map[dateKey] || 0) + 1;
    const keys = Object.keys(map).sort();
    if (keys.length > DAILY_KEEP_DAYS) {
      for (const k of keys.slice(0, keys.length - DAILY_KEEP_DAYS)) delete map[k];
    }
    storage.setStorageSync(QUESTION_BANK_DAILY_KEY, map);
  } catch (err) {
    // 热力图是锦上添花：写失败只留痕，绝不能反过来影响答题本身
    console.warn('[questionBankProgress] daily log write failed:', err);
  }
}

/** 读取每日答题次数。坏数据返回空对象 —— 一张统计图不该让整页崩掉。 */
export function readDailyCounts(storage: ProgressStorage): Record<string, number> {
  try {
    const raw = storage.getStorageSync(QUESTION_BANK_DAILY_KEY);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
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
  record(questionId: string, correct: boolean): ProgressEntry;
  get(questionId: string): ProgressEntry | null;
  list(): ProgressEntry[];
  /** 错题本：曾经答错过的题，按最近作答时间倒序。 */
  mistakes(): ProgressEntry[];
  stats(): ProgressStats;
}

export function createQuestionBankProgress(storage: ProgressStorage, options: { now?: () => string } = {}): QuestionBankProgress {
  const now = options.now ?? (() => new Date().toISOString());
  return {
    record(questionId, correct) {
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
      /* 日活累加放在进度写成功之后：进度都没落盘的话，热力图也不该多记一笔。
         统一在 record 里累加，单题练习、模拟考交卷两条路径自动都覆盖到（一处收口）。 */
      const at = new Date(now());
      bumpDaily(storage, localDateKey(Number.isFinite(at.getTime()) ? at : new Date()));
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
