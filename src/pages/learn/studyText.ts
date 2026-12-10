/**
 * 学科学习页的页内双语文案（2026-12-10 重建）。
 *
 * 为什么放页内而不是 src/store/language.ts：
 *   · 本轮硬约束是「中英 i18n 键集保持一致，不新增 key」；新界面需要的新句子
 *     不能往全局字典里插键（那会同时改 language.ts / language.en.ts，且与
 *     题库合并任务正在改这两个文件冲突）。
 *   · 同款做法见 `src/pages/questionBank/index.tsx` 的 `QB_PAGE_TEXT` 与
 *     `src/pages/mine/feedbackText.ts`：页内字典不是全局 key，不参与 i18n 键集。
 *
 * 纪律：zh / en 两份必须键位一致；en 里不得出现中文。
 */
export type StudyLang = 'zh' | 'en';

type Vars = Record<string, string | number>;

const ZH = {
  hubHint: '一次练习算一轮；答完回看这一轮的进度与错处',
  subjectCount: '{n} 个学科',
  subjectMeta: '{n} 题',
  subjectAnswered: '已练 {n}',
  subjectAccuracy: '正确率 {n}%',
  subjectWrong: '错 {n}',
  subjectUntouched: '未练',
  subjectLast: '上次 {correct}/{total}',
  loadFailed: '题库读取失败',
  loadFailedHint: '这不代表题库为空：可能是本机数据损坏或版本不兼容。',
  retry: '重新读取',
  loading: '正在读题库…',
  emptyBank: '题库里还没有题目',
  emptyBankHint: '先在题库载入示例题或导入自己的题目，再回来练。',
  emptySubject: '这一科暂时没有题目',
  emptySubjectHint: '题库里这一科的题被删光了；换一科，或去题库补题。',

  backToHub: '学科学习',
  roundSize: '本轮 {n} 题',
  startRound: '开始本轮',
  againRound: '再练一轮',
  detailHint: '按题库现有顺序轮转取题；不改题库内容与判分',
  mistakesDrill: '错题回练 · {n} 题',
  mistakesEmpty: '这一科还没有错题',
  recentTitle: '最近几轮',
  recentEmpty: '还没练过这一科',
  review: '回看',
  roundLabel: '第 {n} 轮',
  totalLabel: '共 {n} 题',
  answeredLabel: '已练 {n}',
  accuracyLabel: '正确率',
  wrongLabel: '错题',
  progressBroken: '练习进度读取失败，学科卡暂不显示已练与正确率',
  answeredShort: '已练',
  sessionBroken: '最近几轮读取失败',
  sessionBrokenHint: '练习回看记录损坏或版本不兼容；仍可开始新一轮，但不会覆盖旧记录。',

  exit: '退出本轮',
  questionNo: '第 {n} / {total} 题',
  submit: '提交本题',
  next: '下一题',
  finish: '查看本轮结果',
  correct: '✓ 答对了',
  wrong: '✗ 答错了',
  yourAnswer: '你的答案',
  correctAnswer: '正确答案',
  explanation: '解析',
  progressWriteFailed: '这道题的进度没记上，错题本里可能看不到它。',
  quitTitle: '退出这一轮？',
  quitBody: '已提交的题会留在练习进度里；这一轮不会出现在「最近几轮」。',
  quitConfirm: '退出',
  quitCancel: '继续答题',
  notAnswered: '未作答',
  questionMissing: '题目已删除',

  resultTitle: '本轮结果',
  resultDone: '这一轮完成了',
  resultCorrect: '答对 {n}',
  resultWrong: '答错 {n}',
  resultDuration: '用时 {t}',
  correctLabel: '答对',
  wrongLabelShort: '答错',
  durationLabel: '用时',
  again: '再来一轮',
  backSubject: '返回学科',
  filterWrong: '错题 {n}',
  filterAll: '全部 {n}',
  noWrong: '这一轮没有错题',
  reviewTitle: '逐题回看',
  saveFailed: '本轮结果没能保存：{msg}',
  missingHint: '这道题已从本机题库移除，回看只保留当时的作答。',
  expand: '看解析',
  collapse: '收起',
  heatmapTitle: '练习热力',
  heatmapHint: '本机记录',
  resourceTitle: '题库入口'
};

const EN: typeof ZH = {
  hubHint: 'One practice is one round. Review this round’s progress and mistakes when you finish.',
  subjectCount: '{n} subjects',
  subjectMeta: '{n} questions',
  subjectAnswered: '{n} practised',
  subjectAccuracy: '{n}% accuracy',
  subjectWrong: '{n} wrong',
  subjectUntouched: 'Not started',
  subjectLast: 'Last {correct}/{total}',
  loadFailed: 'Could not load the question bank',
  loadFailedHint: 'This does not mean the bank is empty: local data may be damaged or from an unsupported version.',
  retry: 'Retry',
  loading: 'Loading the question bank…',
  emptyBank: 'The question bank is empty',
  emptyBankHint: 'Load the sample questions or import your own, then come back.',
  emptySubject: 'No questions in this subject',
  emptySubjectHint: 'All questions in this subject were removed. Pick another subject or add questions.',

  backToHub: 'Subjects',
  roundSize: '{n} questions this round',
  startRound: 'Start this round',
  againRound: 'Practise another round',
  detailHint: 'Questions rotate in the bank’s existing order; bank content and marking are unchanged.',
  mistakesDrill: 'Mistake drill · {n} questions',
  mistakesEmpty: 'No mistakes in this subject yet',
  recentTitle: 'Recent rounds',
  recentEmpty: 'No rounds in this subject yet',
  review: 'Review',
  roundLabel: 'Round {n}',
  totalLabel: '{n} questions',
  answeredLabel: '{n} practised',
  accuracyLabel: 'Accuracy',
  wrongLabel: 'Mistakes',
  progressBroken: 'Practice progress could not be read, so subjects hide practised counts and accuracy.',
  answeredShort: 'Practised',
  sessionBroken: 'Could not read recent rounds',
  sessionBrokenHint: 'The review snapshot is damaged or from an unsupported version. You can still start a round, but old records will not be overwritten.',

  exit: 'Exit round',
  questionNo: 'Question {n} / {total}',
  submit: 'Submit answer',
  next: 'Next question',
  finish: 'See round result',
  correct: '✓ Correct',
  wrong: '✗ Incorrect',
  yourAnswer: 'Your answer',
  correctAnswer: 'Correct answer',
  explanation: 'Explanation',
  progressWriteFailed: 'This answer was not recorded in progress; it may not appear in the mistake book.',
  quitTitle: 'Exit this round?',
  quitBody: 'Submitted answers stay in practice progress, but this round will not appear under Recent rounds.',
  quitConfirm: 'Exit',
  quitCancel: 'Keep answering',
  notAnswered: 'Not answered',
  questionMissing: 'Question deleted',

  resultTitle: 'Round result',
  resultDone: 'Round complete',
  resultCorrect: '{n} correct',
  resultWrong: '{n} wrong',
  resultDuration: 'Time {t}',
  correctLabel: 'Correct',
  wrongLabelShort: 'Wrong',
  durationLabel: 'Time',
  again: 'Start another round',
  backSubject: 'Back to subject',
  filterWrong: 'Wrong {n}',
  filterAll: 'All {n}',
  noWrong: 'No wrong answers in this round',
  reviewTitle: 'Question review',
  saveFailed: 'This round could not be saved: {msg}',
  missingHint: 'This question was removed from the local bank; the review keeps only the answer you gave.',
  expand: 'Show explanation',
  collapse: 'Hide',
  heatmapTitle: 'Practice heatmap',
  heatmapHint: 'This device',
  resourceTitle: 'Question bank'
};

export const STUDY_TEXT: Record<StudyLang, typeof ZH> = { zh: ZH, en: EN };

export function studyText(lang: StudyLang, key: keyof typeof ZH, vars?: Vars): string {
  const template = STUDY_TEXT[lang][key] || STUDY_TEXT.zh[key] || String(key);
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : `{${name}}`
  );
}

/** 用时统一格式化为 m:ss（跨语言都读得懂，不必再翻译单位）。 */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
