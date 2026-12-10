/**
 * 真题套卷仓储（2026-12-10）。
 *
 * 存储只落本机：`paperSets` 存套卷与题目，`paperSetProgress` 存每套卷的作答/交卷/用时。
 * 与 questionBankRepo 的分工：
 *   · 套卷是「卷」的身份，题目是「题」的身份；套卷保存后会把题目同步进题库，
 *     这样错题本、单题练习、进度统计仍然只有一套数据源。
 *   · 读取失败（损坏/版本不支持）一律抛错，页面渲染失败态，绝不静默当空卷。
 */
import type { PaperProgress, PaperSet, PaperSetDoc } from '../types/paperSet';
import type { Question } from '../types/questionBank';
import { validateQuestion, stemHash } from '../utils/questionBank';
import { createQuestionBankRepo } from './questionBankRepo';

export const PAPER_SETS_KEY = 'paperSets';
export const PAPER_SETS_VERSION = 1;
export const PAPER_PROGRESS_KEY = 'paperSetProgress';
export const PAPER_PROGRESS_VERSION = 1;

export interface PaperStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
}

export class PaperSetError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'PaperSetError';
    this.code = code;
  }
}

function readDoc(storage: PaperStorage): PaperSetDoc {
  const raw = storage.getStorageSync(PAPER_SETS_KEY);
  if (raw === '' || raw === undefined || raw === null) return { version: PAPER_SETS_VERSION, papers: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new PaperSetError('paperSets.corrupt', '套卷存储不是对象，拒绝读取');
  const doc = raw as PaperSetDoc;
  if (doc.version !== PAPER_SETS_VERSION) {
    throw new PaperSetError('paperSets.versionUnsupported', `不支持的套卷版本 ${String(doc.version)}（当前 ${PAPER_SETS_VERSION}）`);
  }
  if (!Array.isArray(doc.papers)) throw new PaperSetError('paperSets.corrupt', '套卷存储的 papers 不是数组');
  return { version: PAPER_SETS_VERSION, papers: doc.papers.slice() };
}

function writeDoc(storage: PaperStorage, papers: PaperSet[]): void {
  storage.setStorageSync(PAPER_SETS_KEY, { version: PAPER_SETS_VERSION, papers });
}

function normalizePaper(input: PaperSet): PaperSet {
  if (!input || typeof input !== 'object') throw new PaperSetError('paperSets.invalid', '套卷必须是对象');
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!id) throw new PaperSetError('paperSets.invalidId', '套卷 id 不能为空');
  if (!title) throw new PaperSetError('paperSets.invalidTitle', '套卷标题不能为空');
  if (!Array.isArray(input.questions) || input.questions.length === 0) {
    throw new PaperSetError('paperSets.empty', `套卷「${title}」没有题目`);
  }
  const seen = new Set<string>();
  const questions = input.questions.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') throw new PaperSetError('paperSets.invalidQuestion', `第 ${idx + 1} 题不是对象`);
    if (seen.has(raw.id)) throw new PaperSetError('paperSets.duplicateQuestion', `题目 id「${raw.id}」在同一套卷内重复`);
    seen.add(raw.id);
    const q: Question = { ...raw, stemHash: stemHash(raw.stem) };
    const verdict = validateQuestion(q);
    if (!verdict.ok) {
      throw new PaperSetError(
        'paperSets.invalidQuestion',
        `第 ${idx + 1} 题未通过校验：${verdict.errors.map((e) => e.message).join('；')}`
      );
    }
    return q;
  });
  return { ...input, id, title, questions };
}

/** 把套卷题目同步进题库：已存在的 id 跳过，避免覆盖用户改过的单题。 */
export function syncPaperQuestionsToBank(storage: PaperStorage, paper: PaperSet): number {
  const repo = createQuestionBankRepo(storage);
  const existing = new Set(repo.list().map((q) => q.id));
  let added = 0;
  for (const q of paper.questions) {
    if (existing.has(q.id)) continue;
    try {
      repo.add(q);
      added += 1;
    } catch (err) {
      // 单题校验失败不能把整卷同步打断；套卷本身已在保存时校验过
      console.warn('[PaperSet] sync question failed:', q.id, err);
    }
  }
  return added;
}

export interface PaperSetRepo {
  list(): PaperSet[];
  getById(id: string): PaperSet | null;
  save(paper: PaperSet): PaperSet;
  remove(id: string): boolean;
  importJson(text: string): { added: number; updated: number };
  exportJson(): string;
  seed(papers: PaperSet[]): number;
}

export function createPaperSetRepo(storage: PaperStorage): PaperSetRepo {
  return {
    list() {
      return readDoc(storage).papers;
    },
    getById(id) {
      return readDoc(storage).papers.find((p) => p.id === id) ?? null;
    },
    save(paper) {
      const doc = readDoc(storage);
      const next = normalizePaper(paper);
      const idx = doc.papers.findIndex((p) => p.id === next.id);
      const papers = doc.papers.slice();
      if (idx >= 0) papers[idx] = next;
      else papers.push(next);
      writeDoc(storage, papers);
      syncPaperQuestionsToBank(storage, next);
      return next;
    },
    remove(id) {
      const doc = readDoc(storage);
      const next = doc.papers.filter((p) => p.id !== id);
      if (next.length === doc.papers.length) return false;
      writeDoc(storage, next);
      return true;
    },
    importJson(text) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new PaperSetError('paperSets.badJson', '不是合法 JSON');
      }
      const obj = parsed as Partial<PaperSetDoc> & Partial<PaperSet>;
      const incoming: PaperSet[] = Array.isArray(obj.papers)
        ? (obj.papers as PaperSet[])
        : obj.id
          ? [obj as PaperSet]
          : [];
      if (!incoming.length) throw new PaperSetError('paperSets.badShape', 'JSON 里没有 papers 数组，也没有单套卷 id');
      const doc = readDoc(storage);
      const byId = new Map(doc.papers.map((p) => [p.id, p]));
      let added = 0;
      let updated = 0;
      for (const raw of incoming) {
        const paper = normalizePaper(raw);
        if (byId.has(paper.id)) updated += 1;
        else added += 1;
        byId.set(paper.id, paper);
      }
      writeDoc(storage, [...byId.values()]);
      for (const raw of incoming) syncPaperQuestionsToBank(storage, normalizePaper(raw));
      return { added, updated };
    },
    exportJson() {
      return JSON.stringify({ version: PAPER_SETS_VERSION, papers: readDoc(storage).papers }, null, 2);
    },
    seed(papers) {
      const doc = readDoc(storage);
      const existing = new Set(doc.papers.map((p) => p.id));
      const fresh = papers.filter((p) => !existing.has(p.id)).map(normalizePaper);
      if (fresh.length) writeDoc(storage, [...doc.papers, ...fresh]);
      for (const p of fresh) syncPaperQuestionsToBank(storage, p);
      return fresh.length;
    }
  };
}

interface ProgressDoc { version: number; papers: PaperProgress[] }

function readProgress(storage: PaperStorage): ProgressDoc {
  const raw = storage.getStorageSync(PAPER_PROGRESS_KEY);
  if (raw === '' || raw === undefined || raw === null) return { version: PAPER_PROGRESS_VERSION, papers: [] };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new PaperSetError('paperProgress.corrupt', '套卷进度不是对象');
  const doc = raw as ProgressDoc;
  if (doc.version !== PAPER_PROGRESS_VERSION) {
    throw new PaperSetError('paperProgress.versionUnsupported', `不支持的套卷进度版本 ${String(doc.version)}`);
  }
  if (!Array.isArray(doc.papers)) throw new PaperSetError('paperProgress.corrupt', '套卷进度的 papers 不是数组');
  return { version: PAPER_PROGRESS_VERSION, papers: doc.papers.slice() };
}

export interface PaperProgressRepo {
  get(paperId: string): PaperProgress | null;
  record(paperId: string, record: Omit<PaperProgress['records'][number], 'answeredAt'> & { answeredAt?: string }): PaperProgress;
  submit(paperId: string, durationSec: number): PaperProgress;
  list(): PaperProgress[];
}

export function createPaperProgressRepo(storage: PaperStorage, options: { now?: () => string } = {}): PaperProgressRepo {
  const now = options.now ?? (() => new Date().toISOString());
  const save = (papers: PaperProgress[]) => storage.setStorageSync(PAPER_PROGRESS_KEY, { version: PAPER_PROGRESS_VERSION, papers });
  return {
    get(paperId) {
      return readProgress(storage).papers.find((p) => p.paperId === paperId) ?? null;
    },
    record(paperId, record) {
      const doc = readProgress(storage);
      const idx = doc.papers.findIndex((p) => p.paperId === paperId);
      const prev: PaperProgress = idx >= 0 ? doc.papers[idx] : { paperId, records: [], submittedAt: null, durationSec: 0 };
      const records = prev.records.filter((r) => r.questionId !== record.questionId);
      records.push({ ...record, answeredAt: record.answeredAt ?? now() });
      const next: PaperProgress = { ...prev, records };
      const papers = doc.papers.slice();
      if (idx >= 0) papers[idx] = next;
      else papers.push(next);
      save(papers);
      return next;
    },
    submit(paperId, durationSec) {
      const doc = readProgress(storage);
      const idx = doc.papers.findIndex((p) => p.paperId === paperId);
      const prev: PaperProgress = idx >= 0 ? doc.papers[idx] : { paperId, records: [], submittedAt: null, durationSec: 0 };
      const next: PaperProgress = { ...prev, submittedAt: now(), durationSec: Math.max(0, Math.round(durationSec)) };
      const papers = doc.papers.slice();
      if (idx >= 0) papers[idx] = next;
      else papers.push(next);
      save(papers);
      return next;
    },
    list() {
      return readProgress(storage).papers;
    }
  };
}
