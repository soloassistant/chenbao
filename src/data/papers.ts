/**
 * 历年真题**卷目索引**（只有书目信息，没有任何试卷 / 评分标准直链）。
 *
 * 2026-12-08 边界收口：`qp` / `ms` 两个直链字段已从 `papers.json` 删除。
 * 页面只按考试局 / 科目 / 单元 / 考季列出卷目，不提供下载入口；
 * 站内唯一能作答的是 `paperStructures.json` 里的自编样例卷。
 *
 * ⚠️ 别为了「体验完整」把直链加回来：仓库是 public，加回链接就等于我们替别人分发试卷。
 * 门禁 `verify:paper-boundary` 会扫 `src/data/**` 与 `src/pages/**`，命中即红。
 */
import raw from './papers.json';

export interface PaperSession {
  /** 年份，如 2026 */
  y: number;
  /** 月份，1 / 5 / 6 / 10 */
  m: number;
  /** 同年同单元内的区分标记，如高考「数学」的文/理、综合的文/理 */
  tag?: string | null;
}

export interface PaperUnit {
  /** 原始单元号，如 P1 / P1A（A 卷）/ P1R（备用卷） */
  code: string;
  /** 去掉变体后缀的单元号，如 P1 */
  base: string;
  /** 单元中文名，如「纯数 1」 */
  label: string;
  sessions: PaperSession[];
}

export interface PaperSubject {
  id: string;
  name: string;
  units: PaperUnit[];
  /** 该科目收录的卷目条数（只计数；不含评分标准，也不含任何链接） */
  qpCount: number;
}

export interface PaperBoard {
  id: string;
  name: string;
  nameCn: string;
  subjects: PaperSubject[];
}

interface PapersRaw {
  source: string;
  boards: PaperBoard[];
}

const DATA = raw as unknown as PapersRaw;

export const PAPER_BOARDS: PaperBoard[] = DATA.boards;

/** 一场考季 + 它来自哪个变体卷（A 卷 / R 卷 / 基准卷） */
export interface SessionRow extends PaperSession {
  code: string;
  /** 是否变体卷：code !== base 时为 true，界面上要标出来 */
  variant: boolean;
}

/** 同一单元号下的所有变体卷合并成一组，界面上一个 chip 对应一组 */
export interface UnitGroup {
  base: string;
  label: string;
  codes: string[];
  rows: SessionRow[];
}

export function groupUnits(subject: PaperSubject): UnitGroup[] {
  const order: string[] = [];
  const bucket = new Map<string, UnitGroup>();
  for (const unit of subject.units) {
    const key = unit.base;
    if (!bucket.has(key)) {
      bucket.set(key, { base: key, label: unit.label, codes: [], rows: [] });
      order.push(key);
    }
    const group = bucket.get(key)!;
    group.codes.push(unit.code);
    for (const s of unit.sessions) {
      group.rows.push({ ...s, code: unit.code, variant: unit.code !== key });
    }
  }
  for (const key of order) {
    const group = bucket.get(key)!;
    // 同一年同一考季里，基准卷排在变体卷前面
    group.rows.sort((a, b) => b.y - a.y || b.m - a.m || Number(a.variant) - Number(b.variant));
  }
  return order.map((key) => bucket.get(key)!);
}

/** 全站收录的卷目总数（各科目相加；只计数，不含任何下载链接） */
export function totalPapers(): number {
  return PAPER_BOARDS.reduce(
    (sum, b) => sum + b.subjects.reduce((s2, s) => s2 + s.qpCount, 0),
    0
  );
}
