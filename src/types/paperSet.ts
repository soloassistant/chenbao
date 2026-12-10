/**
 * 真题套卷模型（2026-12-10）。
 *
 * 与单题题库同源：套卷里的每道题都是标准 Question，判分、错题本、进度复用同一套逻辑。
 * `questions` 直接内嵌，导入/导出 JSON 时一套卷自带全部题目，不依赖外部文件。
 */
import type { Board, ExamSystem, Level, Question } from './questionBank';

export interface PaperSet {
  id: string;
  title: string;
  board: Board;
  examSystem: ExamSystem;
  subject: string;
  level: Level;
  year: number;
  session: string;
  /** 原卷与评分标准地址、哈希：用于核对站内录入是否与来源一致。 */
  qpUrl: string;
  msUrl: string;
  qpSha256: string;
  msSha256: string;
  questions: Question[];
  /** 版权/来源/授权说明，卷面必须展示。 */
  sourceNote: string;
  authorizedBy: string;
  authorizedAt: string;
}

export interface PaperSetDoc {
  version: number;
  papers: PaperSet[];
}

/** 单套卷的本机作答进度（rubric 题不判分，也记在这里）。 */
export interface PaperAnswerRecord {
  questionId: string;
  /** 用户作答原文；rubric 题也保存，便于回看。 */
  response: string;
  /** key 题的对错；rubric / missing 为 null（不判分）。 */
  correct: boolean | null;
  answeredAt: string;
}

export interface PaperProgress {
  paperId: string;
  records: PaperAnswerRecord[];
  /** 交卷时间；未交卷为 null。 */
  submittedAt: string | null;
  /** 用时（秒），从打开卷面到交卷。 */
  durationSec: number;
}
