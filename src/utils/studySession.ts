/**
 * 学科学习的「一轮练习」数据层（2026-12-10 重建）。
 *
 * 边界（与题库线、会员线划清）：
 *   · **只读**题库（Question）与既有答题进度（questionBankProgress），不改题干、解析、
 *     难度、抽题顺序，也不碰任何判分函数；
 *   · 本模块只做三件事：把题库按「体系 + 学科」聚合、为**一轮**切题、存这一轮的回看快照。
 *   · 长期错题与正确率仍由 `questionBankProgress` 承担；本模块的 session 只是
 *     「这一次练习的逐题作答与对错」，不参与错题判定，也不参与会员/额度判定。
 *
 * 为什么切题按「题库现有顺序轮转」而不是重写抽题：
 *   用户要求「一次练习 = 一次 session」；session 需要一个固定的题量边界，但不能借机
 *   改题库线的组卷/抽题口径。这里只做**顺序切片**（第 n 轮从 (n-1)*10 开始，取 10 题，
 *   到尾回绕），不按难度挑题、不重排、不随机 —— 抽题顺序仍由题库线决定。
 */
import type { ExamSystem, Question } from '@/types/questionBank';
import type { UserResponse } from '@/utils/questionBankGrading';
import type { ProgressEntry } from '@/data/questionBankProgress';

/** 一轮的题量。10 题是移动端一屏能交代清楚、又能形成「一轮」的最小闭环。 */
export const STUDY_ROUND_SIZE = 10;
/** 回看快照只留本机最近 50 轮；题目与进度已由题库同步，快照不是长期资产。 */
export const STUDY_SESSION_KEEP = 50;
export const STUDY_SESSION_KEY = 'studySessions';
export const STUDY_SESSION_VERSION = 1;

export interface StudySessionItem {
  questionId: string;
  /** 与判分函数同一形状：单选 string / 多选与填空 string[] / 判断 boolean / 未答 null */
  response: UserResponse;
  correct: boolean;
}

export interface StudySessionRecord {
  id: string;
  examSystem: ExamSystem;
  subject: string;
  /** 该学科的第几轮（按创建时的历史条数 +1；用于「第 3 轮」文案） */
  roundNo: number;
  startedAt: number;
  finishedAt: number;
  items: StudySessionItem[];
}

export interface StudySubjectRow {
  examSystem: ExamSystem;
  subject: string;
  total: number;
  answered: number;
  attempts: number;
  correctRate: number;
  wrong: number;
}

export interface StudySessionStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
}

export type StudySessionRead =
  | { ok: true; sessions: StudySessionRecord[] }
  | { ok: false; error: string };

interface StudySessionDoc {
  version: number;
  sessions: StudySessionRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalizeItem(raw: unknown): StudySessionItem | null {
  if (!isRecord(raw)) return null;
  const questionId = typeof raw.questionId === 'string' ? raw.questionId : '';
  if (!questionId) return null;
  const correct = raw.correct === true;
  const response = raw.response;
  if (
    response !== null &&
    typeof response !== 'string' &&
    typeof response !== 'boolean' &&
    !(Array.isArray(response) && response.every((v) => typeof v === 'string'))
  ) {
    return null;
  }
  return { questionId, response: response as UserResponse, correct };
}

function normalizeSession(raw: unknown): StudySessionRecord | null {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  const examSystem = typeof raw.examSystem === 'string' ? (raw.examSystem as ExamSystem) : null;
  const subject = typeof raw.subject === 'string' ? raw.subject : '';
  const roundNo = typeof raw.roundNo === 'number' && Number.isFinite(raw.roundNo) ? Math.max(1, Math.floor(raw.roundNo)) : 1;
  const startedAt = typeof raw.startedAt === 'number' && Number.isFinite(raw.startedAt) ? raw.startedAt : 0;
  const finishedAt = typeof raw.finishedAt === 'number' && Number.isFinite(raw.finishedAt) ? raw.finishedAt : 0;
  if (!id || !examSystem || !subject || !startedAt || !finishedAt) return null;
  if (!Array.isArray(raw.items) || raw.items.length === 0) return null;
  const items: StudySessionItem[] = [];
  for (const item of raw.items) {
    const next = normalizeItem(item);
    if (!next) return null;
    items.push(next);
  }
  return { id, examSystem, subject, roundNo, startedAt, finishedAt, items };
}

function readDoc(storage: StudySessionStorage): StudySessionDoc {
  const raw = storage.getStorageSync(STUDY_SESSION_KEY);
  if (raw === '' || raw === undefined || raw === null) {
    return { version: STUDY_SESSION_VERSION, sessions: [] };
  }
  if (!isRecord(raw)) throw new Error('练习回看记录不是对象，拒绝读取');
  if (raw.version !== STUDY_SESSION_VERSION) {
    throw new Error(`不支持的练习回看版本 ${String(raw.version)}（当前 ${STUDY_SESSION_VERSION}）`);
  }
  if (!Array.isArray(raw.sessions)) throw new Error('练习回看记录的 sessions 不是数组');
  const sessions: StudySessionRecord[] = [];
  for (const row of raw.sessions) {
    const next = normalizeSession(row);
    if (!next) throw new Error('练习回看记录里有无法识别的条目，拒绝读取');
    sessions.push(next);
  }
  return { version: STUDY_SESSION_VERSION, sessions };
}

/** 读取回看快照。失败返回原因，**不静默当成空**：空列表和坏数据是两件事。 */
export function readStudySessions(storage: StudySessionStorage): StudySessionRead {
  try {
    return { ok: true, sessions: readDoc(storage).sessions };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 追加一轮。写失败**抛错**，由页面显式告诉用户「本轮没保存」，不静默丢。 */
export function appendStudySession(storage: StudySessionStorage, record: StudySessionRecord): StudySessionRecord {
  const doc = readDoc(storage);
  const next = [record, ...doc.sessions].slice(0, STUDY_SESSION_KEEP);
  storage.setStorageSync(STUDY_SESSION_KEY, { version: STUDY_SESSION_VERSION, sessions: next });
  return record;
}

/** 某学科的回看记录，新的在前。 */
export function sessionsForSubject(
  sessions: StudySessionRecord[],
  examSystem: ExamSystem,
  subject: string
): StudySessionRecord[] {
  return sessions
    .filter((s) => s.examSystem === examSystem && s.subject === subject)
    .sort((a, b) => b.finishedAt - a.finishedAt);
}

/** 从既有答题进度聚合「体系 + 学科」的学科卡数据。 */
export function summarizeSubjects(questions: Question[], entries: ProgressEntry[]): StudySubjectRow[] {
  const rows = new Map<string, StudySubjectRow>();
  const byId = new Map<string, Question>();
  for (const q of questions) {
    byId.set(q.id, q);
    const key = `${q.examSystem}\u0000${q.subject}`;
    const row = rows.get(key);
    if (row) row.total += 1;
    else rows.set(key, {
      examSystem: q.examSystem,
      subject: q.subject,
      total: 1,
      answered: 0,
      attempts: 0,
      correctRate: 0,
      wrong: 0
    });
  }
  const correct = new Map<string, number>();
  for (const entry of entries) {
    const q = byId.get(entry.questionId);
    if (!q) continue;
    const key = `${q.examSystem}\u0000${q.subject}`;
    const row = rows.get(key);
    if (!row) continue;
    if (entry.attempts > 0) row.answered += 1;
    row.attempts += entry.attempts;
    if (entry.wrongCount > 0) row.wrong += 1;
    correct.set(key, (correct.get(key) || 0) + entry.correctCount);
  }
  for (const [key, row] of rows) {
    const c = correct.get(key) || 0;
    row.correctRate = row.attempts > 0 ? c / row.attempts : 0;
  }
  return [...rows.values()];
}

/** 按题库现有顺序切一轮：第 n 轮从 (n-1)*size 开始，取 size 题，到尾回绕。 */
export function pickRoundQuestions(pool: Question[], roundNo: number, size = STUDY_ROUND_SIZE): Question[] {
  if (pool.length === 0) return [];
  const take = Math.min(Math.max(1, Math.floor(size)), pool.length);
  const start = ((Math.max(1, Math.floor(roundNo)) - 1) * take) % pool.length;
  const out: Question[] = [];
  for (let i = 0; i < take; i++) out.push(pool[(start + i) % pool.length]);
  return out;
}

/** 错题回练：只取既有进度里 wrongCount>0 的题，按最近作答时间倒序，最多一轮。 */
export function pickMistakeQuestions(
  pool: Question[],
  entries: ProgressEntry[],
  size = STUDY_ROUND_SIZE
): Question[] {
  const inPool = new Set(pool.map((q) => q.id));
  const ordered = entries
    .filter((e) => e.wrongCount > 0 && inPool.has(e.questionId))
    .sort((a, b) => (a.lastAnsweredAt < b.lastAnsweredAt ? 1 : -1));
  const picked: Question[] = [];
  const seen = new Set<string>();
  for (const entry of ordered) {
    if (picked.length >= size) break;
    if (seen.has(entry.questionId)) continue;
    const q = pool.find((item) => item.id === entry.questionId);
    if (!q) continue;
    seen.add(entry.questionId);
    picked.push(q);
  }
  return picked;
}

/** 本轮得分：只数 items 里的 correct，分母是实际作答条数（不把未答算错）。 */
export function sessionScore(record: StudySessionRecord): { correct: number; total: number; percent: number } {
  const total = record.items.length;
  const correct = record.items.filter((item) => item.correct).length;
  return { correct, total, percent: total === 0 ? 0 : Math.round((correct / total) * 100) };
}

/** 本轮用时（毫秒），负数/异常按 0。 */
export function sessionDurationMs(record: StudySessionRecord): number {
  const ms = record.finishedAt - record.startedAt;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** 生成 session id：时间 + 短随机，不依赖题库 id。 */
export function newStudySessionId(): string {
  return `study-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
