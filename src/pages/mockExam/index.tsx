/**
 * pages/mockExam —— 模拟考试。
 *
 * 卷面来源：历年真题库的**考卷结构**（考点范围），题目来自本地题库。
 * 卷面必须如实写清这一点 —— 用户看到「模拟卷」很容易理解成「原卷」，那是欺骗。
 *
 * 流程：组卷 → 计时作答 → 交卷 → 结果页判分（判据复用题库 gradeAnswer）。
 *
 * ★ 真题模式（2026-12-01 升级）：站内作答 + AI 按评分标准批改。
 *   以前真题模式只能外链 PDF：站内计时 + 两个外链按钮，作答区与判分都没有。
 *   现在真题的结构化数据（`src/data/paperStructures.json`）到位后：
 *     · 命中结构化数据 → **站内作答**：按题型渲染选项/输入框/文本域，站内计时、交卷、
 *       客观题本地判分、解答题 AI 按评分标准批改；
 *     · 未命中（该卷还没被流水线结构化）→ **回落到今天的行为**（外链 PDF + 计时），
 *       页面不崩、不白屏，并如实说明"这卷暂不支持站内作答"。
 *
 *   为什么结构化数据是前提：真题是数学解答题，从 PDF 文本层抽出来是 `(cid:24)` 残缺，
 *   **残缺题比没有题更糟**。所以数据由离线流水线（PDF → 页图 → 视觉模型）预先做好，
 *   站内只负责按数据出题与判分。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Input, Textarea, Image } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import type { LangKey } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { loadQuestionBank } from '@/data/questionBankQuery';
import { createQuestionBankRepo } from '@/data/questionBankRepo';
import { generateQuestions } from '@/services/paperGen';
import { appStorage } from '@/utils/appStorage';
import {
  buildMockExam,
  countMockExamCandidates,
  mockExamDurationMin,
  saveMockExamSession,
  MOCK_EXAM_COUNT_OPTIONS,
  MOCK_EXAM_DEFAULT_COUNT,
  type MockExamPlan
} from '@/data/mockExam';
import {
  buildPaperQuestionViews,
  getPaperDurationMin,
  getPaperMarkPoints,
  getPaperStructure,
  gradePaperObjective,
  loadPaperExamSession,
  resolvePaperTiming,
  savePaperExamSession,
  type PaperExamSession,
  type PaperObjectiveGrade,
  type PaperResponses,
  type PaperStructure
} from '@/services/paperExam';
import { gradeWrittenWithAi, type AiGradeQuestion } from '@/services/paperAiGrading';
import { paperImageUrl } from '@/services/paperImageQuestions';
import {
  gradeSelfAssess,
  planSelfAssess,
  toggleSelfAssessTick
} from '@/services/paperSelfAssess';
import type { Board, ExamSystem, Level, Question } from '@/types/questionBank';
import { EXAM_SYSTEMS, SYLLABUS_TOPICS } from '@/types/questionBank';
import type { UserResponse } from '@/utils/questionBankGrading';
import { pressableProps } from '@/utils/a11y';
import { openExternalPage } from '@/utils/externalLink';
import { MockExamResultView } from '@/pages/mockExamResult';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from '@/pages/questionBank/shared.module.scss';
import setupStyles from './index.module.scss';

function readParams(): Record<string, string> {
  const router = Taro.getCurrentInstance().router;
  return (router?.params || {}) as Record<string, string>;
}

/** 填空题的空位数 = 标准答案数组长度（一空一项）；答案缺失时至少 1 空。 */
function fillBlankCount(q: Question): number {
  return Array.isArray(q.answerKey) ? Math.max(1, q.answerKey.length) : 1;
}

/* ---------------- 组卷页的可选项（全部来自本地题库，不猜） ---------------- */

/** 题库里真的有题的体系，按 EXAM_SYSTEMS 的固定顺序排 */
function systemsOf(bank: Question[]): ExamSystem[] {
  const has = new Set(bank.map((q) => q.examSystem));
  return EXAM_SYSTEMS.filter((s) => has.has(s));
}

/** 某体系下真的有题的学科：题多的排前面（缺省就要选能开考的那个），同题量按名称 */
function subjectsOf(bank: Question[], sys: ExamSystem): string[] {
  const present = [...new Set(bank.filter((q) => q.examSystem === sys).map((q) => q.subject))];
  const countOf = (sub: string) => bank.filter((q) => q.examSystem === sys && q.subject === sub).length;
  return present.sort((a, b) => countOf(b) - countOf(a) || a.localeCompare(b, 'zh-Hans-CN'));
}

/**
 * 某体系·学科的考点全集。
 * 先用大纲闭集（题库录入时已按闭集校验），闭集缺失/为空时退回题库里真实出现过的 tag ——
 * 组卷引擎按 tag 分桶，传空数组会组出 0 题的「假成功」，所以这里必须给出非空集合。
 */
function tagsOfSubject(bank: Question[], sys: ExamSystem, subj: string): string[] {
  const closed = SYLLABUS_TOPICS[`${sys}:${subj}`] || [];
  if (closed.length) return [...closed];
  return [...new Set(bank.filter((q) => q.examSystem === sys && q.subject === subj).flatMap((q) => q.knowledgeTags))];
}

/** 缺省体系：入口给的体系真的有题就用它，否则取题量最多的体系 */
function pickSystem(bank: Question[], preferred: ExamSystem): ExamSystem {
  const systems = systemsOf(bank);
  if (!systems.length) return preferred;
  if (systems.includes(preferred)) return preferred;
  const countOf = (s: ExamSystem) => bank.filter((q) => q.examSystem === s).length;
  return systems.slice().sort((a, b) => countOf(b) - countOf(a))[0];
}

/** 缺省学科：入口给的学科真的有题就用它，否则取该体系下题量最多的学科 */
function pickSubject(bank: Question[], sys: ExamSystem, preferred: string): string {
  const subjects = subjectsOf(bank, sys);
  if (!subjects.length) return '';
  if (preferred && subjects.includes(preferred)) return preferred;
  const countOf = (sub: string) => bank.filter((q) => q.examSystem === sys && q.subject === sub).length;
  return subjects.slice().sort((a, b) => countOf(b) - countOf(a))[0];
}

export default function MockExamPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  /* 只在挂载时读一次：路由参数进来就不会变，每次渲染新建对象会让 useEffect 依赖不稳定
   * （2026-11-16 加真题模式时 lint 报 exhaustive-deps）。 */
  const params = useMemo(() => readParams(), []);
  /** v4 IA（M-5）：?view=result 时本页直接渲染成绩单视图，不再跳 mockExamResult */
  const isResultView = params.view === 'result';
  const examSystem = (params.examSystem || 'alevel') as ExamSystem;
  const subject = decodeURIComponent(params.subject || '');
  // 真题/组卷入口带上来的考试局与层级；缺省不猜（由 resolveGenMetadata 按体系兜底）
  const board = params.board ? (decodeURIComponent(params.board) as Board) : undefined;
  const level = params.level ? (decodeURIComponent(params.level) as Level) : undefined;
  const tagsKey = decodeURIComponent(params.tags || '');
  const tags = useMemo(() => tagsKey.split('|').filter(Boolean), [tagsKey]);
  const title = decodeURIComponent(params.title || '');

  const [status, setStatus] = useState<'loading' | 'setup' | 'ready' | 'error' | 'paper'>('loading');
  const [errText, setErrText] = useState('');
  const [plan, setPlan] = useState<MockExamPlan | null>(null);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [responses, setResponses] = useState<Record<string, UserResponse>>({});
  const [idx, setIdx] = useState(0);
  const [left, setLeft] = useState(0);
  /* ---------------- 组卷（2026-12-09 补） ----------------
   * 改前：点「模拟考场」带着上一次的考点直接开考，题不够也照开 —— 审计实测进了
   * 「10 分钟 / 1 道题」的考试，页面自己写「目标 20 题，少 19 题」；不带参数则是
   * 「无法开始模拟考试」死路。现在开考前先组卷：范围（体系/学科/本卷考点）+ 题量，
   * 题量不足当场阻断并说明，时长按实际入卷题量算。 */
  const [bank, setBank] = useState<Question[]>([]);
  const [scopeSystem, setScopeSystem] = useState<ExamSystem>(examSystem);
  const [scopeSubject, setScopeSubject] = useState<string>(subject);
  /** 考「整科」还是只考带进来的「本卷考点」；只有 qp/tags 入口才提供后者 */
  const [scopeMode, setScopeMode] = useState<'paper' | 'subject'>('subject');
  const [targetCount, setTargetCount] = useState<number>(MOCK_EXAM_DEFAULT_COUNT);
  /** 组卷页的可见失败原因（范围不够 / 组卷失败）——不静默失败 */
  const [setupMsg, setSetupMsg] = useState('');
  const didInitScope = useRef(false);
  /* AI 出题（2026-11-16）：空题库时的出路。生成的题直接写进本地题库，
   * 用户之后在「我的题库」里也能看到、能编辑、能复用。 */
  const [genState, setGenState] = useState<'idle' | 'busy' | 'fail'>('idle');
  const [genMsg, setGenMsg] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  /* 真题模式（2026-11-16）：从「历年真题」点进来时带 qp（试卷 PDF）/ ms（评分标准 PDF）。
   * 2026-12-01 起：命中结构化数据时**站内作答**；未命中则回落到外链模式。 */
  const [paper, setPaper] = useState<{ qp: string; ms: string; title: string } | null>(null);
  /** 站内作答用的结构化卷面（null = 这卷还没结构化 ⇒ 外链模式） */
  const [paperStructure, setPaperStructure] = useState<PaperStructure | null>(null);
  /** 真题模式内部阶段：exam=作答中，graded=已交卷（批改视图） */
  const [paperPhase, setPaperPhase] = useState<'exam' | 'graded'>('exam');
  /** 真题作答（题号 → 作答） */
  const [paperAnswers, setPaperAnswers] = useState<PaperResponses>({});
  /** 题面图加载失败（题号 → true）：如实告诉用户图没出来，不留空白 */
  const [paperImgBroken, setPaperImgBroken] = useState<Record<string, boolean>>({});
  /** 客观题本地判分结果 */
  const [paperObjective, setPaperObjective] = useState<PaperObjectiveGrade[]>([]);
  /** 解答题 AI 批改结果（题号 → 判定） */
  const [paperAiGrades, setPaperAiGrades] = useState<Record<string, AiGradeQuestion>>({});
  const [paperAiState, setPaperAiState] = useState<'idle' | 'busy' | 'fail' | 'done'>('idle');
  const [paperAiMsg, setPaperAiMsg] = useState('');
  /** 额度用尽 ⇒ AI 批改按钮禁用（并说明原因） */
  const [paperQuotaBlocked, setPaperQuotaBlocked] = useState(false);
  /** 存档损坏 / 保存失败的可见提示（失败必须出声） */
  const [paperNotice, setPaperNotice] = useState('');

  const startedAt = useRef(Date.now());
  const finishing = useRef(false);
  const responsesRef = useRef<Record<string, UserResponse>>({});
  /** 真题作答的镜像（提交/保存时读最新值，不依赖 state 的闭包时机） */
  const paperAnswersRef = useRef<PaperResponses>({});

  useEffect(() => {
    if (isResultView) return; // 成绩单视图不组卷、不计时
    /* 真题模式优先：有 qp 就不碰本地题库（用户没导入题也能开考）。
     * 时长以结构化数据的 durationMin 为准，缺失则 90 分钟
     * （Edexcel 单卷标准时长，PDF 首页写着 Time: 1 hour 30 minutes）。 */
    const qpParam = readParams().qp;
    const msParam = readParams().ms;
    const titleParam = readParams().title;
    if (qpParam) {
      /* title 必须在 URL 解码后才能显示 —— 上一版直接用了 params.title，
       * 页面上标题变成 %E7%88%B1%E5%BE%B7%E6%80%9D…（2026-11-16 实测截到）。
       * 解码失败（畸形编码）就回落到默认标题，不要让整页崩掉。 */
      let decoded = t('mock.paperTitle');
      if (titleParam) {
        try {
          decoded = decodeURIComponent(titleParam);
        } catch {
          decoded = titleParam;
        }
      }
      setPaper({ qp: qpParam, ms: msParam || '', title: decoded });

      /* 结构化数据命中 ⇒ 站内作答；未命中 ⇒ 外链模式（今天的行为） */
      const structure = getPaperStructure(qpParam);
      setPaperStructure(structure);
      const durationMin = getPaperDurationMin(structure);

      /* 恢复上次的作答（同 qp 的未交卷会话）：刷新/退出会话都不丢进度。
       * 读不出来（存档损坏）要**明确提示**，不能让用户以为还在考试。 */
      let session: PaperExamSession | null = null;
      try {
        const loaded = loadPaperExamSession(appStorage(), qpParam);
        if (loaded.status === 'corrupt') {
          setPaperNotice(t('mock.paperResumeFailed'));
        } else if (loaded.status === 'ok' && loaded.session && loaded.session.qp === qpParam) {
          session = loaded.session;
        }
      } catch (err) {
        console.error('[MockExam] paper session read failed:', err);
        setPaperNotice(t('mock.paperResumeFailed'));
      }

      /* 倒计时与阶段统一由 resolvePaperTiming 判定（2026-12-01 修复）：
       * 此前新会话（无存档）不给 left 赋初值 ⇒ 保持 useState 的初值 0 ⇒
       * 计时器首秒就判定"到点"并自动交卷，还把 finishedAt 写盘 ⇒
       * 再进这卷永远只能看批改结果。新会话必须给足 durationMin*60 秒。 */
      const timing = resolvePaperTiming({ durationMin, session, now: Date.now() });
      startedAt.current = timing.startedAt;
      setLeft(timing.left);
      setPaperPhase(timing.phase);
      if (session) {
        paperAnswersRef.current = session.answers || {};
        setPaperAnswers(paperAnswersRef.current);
        /* 上次已交卷 ⇒ 回到批改视图（AI 批改不自动重跑，不偷偷扣额度） */
        if (timing.phase === 'graded' && structure) {
          setPaperObjective(gradePaperObjective(structure, session.answers || {}));
        }
      }
      setStatus('paper');
      return;
    }
    const res = loadQuestionBank(appStorage());
    if (res.status !== 'ok') {
      setErrText(res.status === 'error' ? res.message : t('mock.loadFailed'));
      setStatus('error');
      return;
    }
    setBank(res.questions);
    /* 默认范围只在第一次进来时定：AI 出题后 reloadKey 让本 effect 重跑，
     * 不能把用户已经选好的体系/学科/题量重置回入口参数。 */
    if (!didInitScope.current) {
      didInitScope.current = true;
      /* 缺省范围要选「真的有题且题最多」的那一个：
       * 入口没带参数时如果随手选到只有 1 题的学科，用户一进来就撞上「题量不足」，
       * 看起来像功能坏了 —— 这也是旧版直接组出 1 题卷的成因之一。 */
      const sys = pickSystem(res.questions, examSystem);
      const subj = pickSubject(res.questions, sys, subject);
      setScopeSystem(sys);
      setScopeSubject(subj);
      /* 只有入口真的带了「本卷考点」、且这些考点在题库里能命中时才默认「只考本卷」；
       * 否则默认整科 —— 否则用户一进来就是「1 题」的窄范围，等于重演旧缺陷。 */
      const paperHit = tags.length > 0 && res.questions.some(
        (q) => q.examSystem === sys && q.subject === subj && q.knowledgeTags.some((tag) => tags.includes(tag))
      );
      setScopeMode(paperHit ? 'paper' : 'subject');
    }
    setStatus('setup');
  }, [examSystem, subject, tags, tagsKey, title, t, reloadKey, isResultView]);

  /* ---------------- 组卷页派生值 ---------------- */
  const systems = useMemo(() => systemsOf(bank), [bank]);
  const subjects = useMemo(() => subjectsOf(bank, scopeSystem), [bank, scopeSystem]);
  const subjectTags = useMemo(() => tagsOfSubject(bank, scopeSystem, scopeSubject), [bank, scopeSystem, scopeSubject]);
  const paperTagsUsable = useMemo(
    () =>
      tags.length > 0 &&
      bank.some(
        (q) => q.examSystem === scopeSystem && q.subject === scopeSubject && q.knowledgeTags.some((tag) => tags.includes(tag))
      ),
    [bank, scopeSystem, scopeSubject, tags]
  );
  /** 实际参与组卷的考点：本卷考点 或 整科大纲考点 */
  const scopeTags = useMemo(
    () => (scopeMode === 'paper' && paperTagsUsable ? tags : subjectTags),
    [scopeMode, paperTagsUsable, tags, subjectTags]
  );
  const available = useMemo(
    () => countMockExamCandidates(bank, { examSystem: scopeSystem, subject: scopeSubject, tags: scopeTags }),
    [bank, scopeSystem, scopeSubject, scopeTags]
  );
  /** 只考本卷考点时的可用题数（组卷页两个范围选项各自显示真实数量） */
  const paperAvailable = useMemo(
    () => (paperTagsUsable ? countMockExamCandidates(bank, { examSystem: scopeSystem, subject: scopeSubject, tags }) : 0),
    [bank, scopeSystem, scopeSubject, tags, paperTagsUsable]
  );
  /** 整科范围的可用题数（与「本卷考点」并列给用户看，方便判断该不该放宽） */
  const subjectAvailable = useMemo(
    () => countMockExamCandidates(bank, { examSystem: scopeSystem, subject: scopeSubject, tags: subjectTags }),
    [bank, scopeSystem, scopeSubject, subjectTags]
  );
  const minCount = MOCK_EXAM_COUNT_OPTIONS[0];
  const countFeasible = available >= minCount;
  /* 换范围后原题量可能装不下：自动收到「该范围能选的最大一档」，
   * 让「选的题量」始终是能开的，而不是让用户对着灰按钮猜原因。 */
  useEffect(() => {
    if (!countFeasible) return;
    if (targetCount <= available) return;
    const feasible = MOCK_EXAM_COUNT_OPTIONS.filter((n) => n <= available);
    setTargetCount(feasible.length ? feasible[feasible.length - 1] : minCount);
  }, [available, countFeasible, targetCount, minCount]);

  const scopeTitle = useMemo(() => {
    if (title) return title;
    const sysLabel = t(`qb.system.${scopeSystem}` as LangKey);
    return scopeSubject ? `${sysLabel} · ${scopeSubject}` : sysLabel;
  }, [title, scopeSystem, scopeSubject, t]);

  const startExam = useCallback(() => {
    if (!countFeasible || available < targetCount) {
      setSetupMsg(t('mock.setupShortage', { n: available, want: targetCount }));
      return;
    }
    const p = buildMockExam(bank, {
      title: scopeTitle,
      examSystem: scopeSystem,
      subject: scopeSubject,
      tags: scopeTags,
      targetCount
    });
    if (!p) {
      setSetupMsg(t('mock.noQuestions'));
      return;
    }
    const byId = new Map(bank.map((q) => [q.id, q]));
    const qs = p.questionIds.map((id) => byId.get(id)).filter(Boolean) as Question[];
    if (!qs.length) {
      setSetupMsg(t('mock.noQuestions'));
      return;
    }
    responsesRef.current = {};
    setResponses({});
    setIdx(0);
    setPlan(p);
    setQuestions(qs);
    startedAt.current = Date.now();
    setLeft(p.durationMin * 60);
    setSetupMsg('');
    setStatus('ready');
  }, [available, bank, countFeasible, scopeSubject, scopeSystem, scopeTags, scopeTitle, t, targetCount]);

  const finish = useCallback(() => {
    if (finishing.current || !plan) return;
    finishing.current = true;
    saveMockExamSession(appStorage(), {
      id: plan.id,
      title: plan.title,
      subtitle: plan.subtitle,
      plan,
      questions,
      responses: responsesRef.current,
      startedAt: startedAt.current,
      finishedAt: Date.now()
    });
    Taro.redirectTo({ url: `/pages/mockExam/index?view=result&id=${plan.id}` }).catch(() => {
      Taro.reLaunch({ url: '/pages/questionBank/index' });
    });
  }, [plan, questions]);

  /* ---------------- 真题模式：站内作答 ---------------- */

  const paperViews = useMemo(() => buildPaperQuestionViews(paperStructure), [paperStructure]);
  const paperWrittenNos = useMemo(
    () => paperViews.filter((v) => v.kind === 'written').map((v) => v.no),
    [paperViews]
  );

  /**
   * 主观题「自评勾分」的本地状态：题号 → 用户勾上的给分点键。
   *
   * 为什么是自评而不是自动判：解答题是过程分，自动判必然误判（写对了但步骤不同 ⇒
   * 判错；蒙对答案 ⇒ 判对）。所以只摊开官方评分标准，让用户自己勾，程序只负责求和。
   * ⚠️ 只有「给分点分值合计 == 题面标称分值」的题才给自评分数（见 planSelfAssess），
   * 否则宁可不给分，也不给一个看起来很确定的错分数。
   */
  const [paperSelfTicks, setPaperSelfTicks] = useState<Record<string, string[]>>({});

  const toggleSelfAssess = useCallback((no: string, key: string) => {
    setPaperSelfTicks((prev) => ({ ...prev, [no]: toggleSelfAssessTick(prev[no] || [], key) }));
  }, []);

  /** 保存真题作答进度（写失败必须出声：用户会以为存上了） */
  const persistPaperAnswers = useCallback(
    (next: PaperResponses, finishedAt?: number) => {
      try {
        const okSaved = savePaperExamSession(appStorage(), {
          qp: paper ? paper.qp : '',
          startedAt: startedAt.current,
          answers: next,
          ...(typeof finishedAt === 'number' ? { finishedAt } : {})
        });
        if (!okSaved) setPaperNotice(t('mock.paperSaveFailed'));
      } catch (err) {
        console.error('[MockExam] paper session write failed:', err);
        setPaperNotice(t('mock.paperSaveFailed'));
      }
    },
    [paper, t]
  );

  const setPaperAnswer = useCallback(
    (no: string, value: string | string[]) => {
      const next = { ...paperAnswersRef.current, [no]: value };
      paperAnswersRef.current = next;
      setPaperAnswers(next);
      persistPaperAnswers(next);
    },
    [persistPaperAnswers]
  );

  /** 真题交卷：客观题本地判分，切到批改视图（**不跳 mockExamResult** —— 那是本地题库模式的路径） */
  const submitPaper = useCallback(() => {
    if (!paperStructure || !paper) return;
    const answers = paperAnswersRef.current;
    setPaperObjective(gradePaperObjective(paperStructure, answers));
    setPaperPhase('graded');
    persistPaperAnswers(answers, Date.now());
  }, [paper, paperStructure, persistPaperAnswers]);

  /**
   * AI 按评分标准批改解答题。
   *
   * ★ 一次批改 = **一次批量 LLM 调用**：把本卷所有 written 题的学生答案 + 对应给分点
   *   一起发出去（`gradeWrittenWithAi` 内部只调一次模型），省调用次数与成本。
   *   每道大题上的按钮与顶部的总按钮走的是同一条路径 —— 批一次，全卷解答题一起出分。
   *   批改成功过就不再重复调用（结果已在本页 state 里）。
   */
  const runAiGrading = useCallback(async () => {
    if (paperAiState === 'busy') return;
    if (!paperStructure) return;
    const pending = paperWrittenNos.filter((no) => !paperAiGrades[no]);
    if (!pending.length) {
      setPaperAiState('done');
      return;
    }
    setPaperAiState('busy');
    setPaperAiMsg('');
    try {
      const out = await gradeWrittenWithAi({
        structure: paperStructure,
        answers: paperAnswersRef.current,
        questionNos: pending
      });
      if (out.ok) {
        const map: Record<string, AiGradeQuestion> = { ...paperAiGrades };
        for (const r of out.result.results) map[r.no] = r;
        setPaperAiGrades(map);
        setPaperAiState('done');
        setPaperAiMsg('');
        return;
      }
      /* 失败必须出声：不写任何分数（绝不显示编造的分数），并保留原答案 */
      setPaperAiState('fail');
      if (out.reason === 'quota') {
        setPaperQuotaBlocked(true);
        setPaperAiMsg(t('mock.paperAiQuota'));
      } else if (out.reason === 'unsafe') {
        setPaperAiMsg(t('mock.paperAiUnsafe'));
      } else if (out.reason === 'ai-unavailable') {
        setPaperAiMsg(t('mock.paperAiUnavailable'));
      } else if (out.reason === 'ai-bad-json') {
        setPaperAiMsg(t('mock.paperAiBadJson'));
      } else {
        setPaperAiMsg(t('mock.paperAiInvalid'));
      }
    } catch (err) {
      console.error('[MockExam] AI grading failed:', err);
      setPaperAiState('fail');
      setPaperAiMsg(t('mock.paperAiUnavailable'));
    }
  }, [paperAiGrades, paperAiState, paperStructure, paperWrittenNos, t]);

  // 计时：到点自动交卷（考试不能因为用户走神而永远挂着）
  useEffect(() => {
    if (status !== 'ready' && status !== 'paper') return;
    const timer = setInterval(() => {
      setLeft((v) => {
        if (v <= 1) {
          clearInterval(timer);
          // 真题模式：到点自动交卷 → 进入批改视图（本地题库模式才跳结果页）
          if (status === 'ready') setTimeout(finish, 0);
          else if (paperPhase === 'exam') setTimeout(submitPaper, 0);
          return 0;
        }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [status, finish, paperPhase, submitPaper]);

  const choose = (q: Question, v: UserResponse) => {
    responsesRef.current = { ...responsesRef.current, [q.id]: v };
    setResponses(responsesRef.current);
  };

  /* AI 按考点出一套题：生成 → 写入本地题库 → 触发重新组卷。
   * 范围以**组卷页当前选中的体系/学科/考点**为准（不是 URL 参数），
   * 否则用户换了范围再点「出一套」会拿错范围出题。
   * 失败必须出声（模型不可用 / JSON 不合法 / 全部校验不过），不能让按钮点了没反应。 */
  const genAi = useCallback(async () => {
    if (genState === 'busy') return;
    setGenState('busy');
    setGenMsg(t('mock.genBusy'));
    try {
      const r = await generateQuestions({
        topic: `${scopeTitle} · ${scopeSubject || ''}`.trim(),
        tags: scopeTags,
        count: 6,
        examSystem: scopeSystem,
        board,
        level,
        subject: scopeSubject || undefined
      });
      if (!r.ok) {
        setGenState('fail');
        setGenMsg(
          r.reason === 'ai-unavailable'
            ? t('mock.genNoAi')
            : r.reason === 'ai-bad-json' || r.reason === 'ai-all-invalid'
              ? t('mock.genBadOutput')
              : t('mock.genFailed')
        );
        return;
      }
      const repo = createQuestionBankRepo(appStorage());
      /* 统计**实际入库数**，不是生成数 —— repo.add() 会做校验（knowledgeTags 必须在
       * SYLLABUS_TOPICS 闭集内等），一条都进不去时如果说「已生成 6 道」就是撒谎。
       * 2026-11-16 实测：用假 tag 验证时 6 道全被拒，界面却显示成功。 */
      let added = 0;
      for (const q of r.questions) {
        try {
          repo.add(q);
          added += 1;
        } catch { /* 单题重复/非法跳过，继续尝试其余 */ }
      }
      setGenState('idle');
      if (added === 0) {
        setGenState('fail');
        setGenMsg(t('mock.genNotSaved'));
        return;
      }
      setGenMsg(t('mock.genDone', { n: String(added) }));
      setReloadKey((v) => v + 1); // 让组卷 effect 重跑
    } catch {
      setGenState('fail');
      setGenMsg(t('mock.genFailed'));
    }
  }, [genState, scopeTitle, scopeSubject, scopeTags, scopeSystem, board, level, t]);

  const back = useCallback(() => {
    Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/questionBank/index' }));
  }, []);

  if (isResultView) {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <MockExamResultView id={params.id || ''} />
        {/* 2026-12-10（全站「接下来」走查）：降级为一行 chips。
            「题库」在成绩页里已有真入口（同体系再练 / 返回题库），独有的是「看我的报告」
            ⇒ 出口保留，但不再占一张带标题与说明的卡片。 */}
        <FlowNextSteps from='mockExam' compact />
      </View>
    );
  }

  if (status === 'loading') {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.state}>
          <Text className={styles.stateTitle}>{t('mock.loading')}</Text>
        </View>
      </View>
    );
  }

  if (status === 'setup') {
    const totalScore = targetCount * 5;
    const passScore = Math.ceil(totalScore * 0.6);
    const durationMin = mockExamDurationMin(targetCount);
    const startable = countFeasible && available >= targetCount;
    const rangeNote = !countFeasible
      ? t('mock.setupShortage', { n: available, want: minCount })
      : setupMsg;
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.header}>
          <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          <Text className={styles.title}>{t('mock.title')}</Text>
        </View>

        {bank.length === 0 ? (
          <View className={styles.state}>
            <Text className={styles.stateIcon}>📚</Text>
            <Text className={styles.stateTitle}>{t('mock.setupEmptyTitle')}</Text>
            <Text className={styles.stateDesc}>{t('mock.setupEmptyDesc')}</Text>
            <View
              className={styles.primaryBtn}
              onClick={() => void Taro.navigateTo({ url: '/pages/questionBank/index' }).catch(() => undefined)}
              {...pressableProps(t('mock.setupToBank'))}
            >
              <Text className={styles.primaryText}>{t('mock.setupToBank')}</Text>
            </View>
          </View>
        ) : (
          <View>
            <Text className={setupStyles.intro}>{t('mock.setupIntro')}</Text>
            {title ? <Text className={setupStyles.paperName}>{t('mock.setupFrom', { name: title })}</Text> : null}

            <View className={setupStyles.card}>
              <Text className={setupStyles.cardTitle}>{t('mock.setupScope')}</Text>

              <Text className={setupStyles.fieldLabel}>{t('mock.setupSystem')}</Text>
              <View className={styles.chips}>
                {systems.map((s) => (
                  <View
                    key={s}
                    className={s === scopeSystem ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                    onClick={() => {
                      if (s === scopeSystem) return;
                      const nextSubjects = subjectsOf(bank, s);
                      setScopeSystem(s);
                      setScopeSubject(nextSubjects.includes(scopeSubject) ? scopeSubject : nextSubjects[0] || '');
                      /* 本卷考点只属于入口那一套体系/学科：换体系就回到整科范围 */
                      setScopeMode('subject');
                      setSetupMsg('');
                    }}
                    {...pressableProps(t(`qb.system.${s}` as LangKey))}
                  >
                    <Text>{t(`qb.system.${s}` as LangKey)}</Text>
                  </View>
                ))}
              </View>

              <Text className={setupStyles.fieldLabel}>{t('mock.setupSubject')}</Text>
              <View className={styles.chips}>
                {subjects.map((sub) => (
                  <View
                    key={sub}
                    className={sub === scopeSubject ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                    onClick={() => {
                      if (sub === scopeSubject) return;
                      setScopeSubject(sub);
                      setScopeMode('subject');
                      setSetupMsg('');
                    }}
                    {...pressableProps(sub)}
                  >
                    <Text>{sub}</Text>
                  </View>
                ))}
              </View>

              {paperTagsUsable ? (
                <>
                  <Text className={setupStyles.fieldLabel}>{t('mock.setupTags')}</Text>
                  <View className={styles.chips}>
                    <View
                      className={scopeMode === 'paper' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                      onClick={() => {
                        setScopeMode('paper');
                        setSetupMsg('');
                      }}
                      {...pressableProps(t('mock.setupPaperScope', { n: paperAvailable }))}
                    >
                      <Text>{t('mock.setupPaperScope', { n: paperAvailable })}</Text>
                    </View>
                    <View
                      className={scopeMode === 'subject' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                      onClick={() => {
                        setScopeMode('subject');
                        setSetupMsg('');
                      }}
                      {...pressableProps(t('mock.setupSubjectScope', { n: subjectAvailable }))}
                    >
                      <Text>{t('mock.setupSubjectScope', { n: subjectAvailable })}</Text>
                    </View>
                  </View>
                </>
              ) : null}
            </View>

            <View className={setupStyles.card}>
              <Text className={setupStyles.cardTitle}>{t('mock.setupCount')}</Text>
              <View className={styles.chips}>
                {MOCK_EXAM_COUNT_OPTIONS.map((n) => {
                  const disabled = n > available;
                  const active = n === targetCount;
                  return (
                    <View
                      key={n}
                      className={classnames(
                        styles.chip,
                        active && !disabled ? styles.chipActive : '',
                        disabled ? setupStyles.chipDisabled : ''
                      )}
                      onClick={
                        disabled
                          ? undefined
                          : () => {
                              setTargetCount(n);
                              setSetupMsg('');
                            }
                      }
                      {...(disabled ? {} : pressableProps(t('mock.setupCountUnit', { n })))}
                    >
                      <Text>{t('mock.setupCountUnit', { n })}</Text>
                    </View>
                  );
                })}
              </View>
              <Text className={styles.stateDesc}>{t('mock.setupCountHint', { n: available })}</Text>
              {/* 卷面口径只在「真能开考」时展示：题量不够时还写「20 题 · 30 分钟」会让人
                  以为这张卷可以开，和下面的阻断提示自相矛盾。 */}
              {startable ? (
                <Text className={setupStyles.planLine}>
                  {t('mock.setupPlan', {
                    n: targetCount,
                    min: durationMin,
                    pass: passScore,
                    total: totalScore
                  })}
                </Text>
              ) : null}
              <View
                className={startable ? styles.primaryBtn : `${styles.primaryBtn} ${styles.primaryBtnDisabled}`}
                onClick={startable ? startExam : undefined}
                {...(startable ? pressableProps(t('mock.setupStart')) : {})}
              >
                <Text className={styles.primaryText}>{t('mock.setupStart')}</Text>
              </View>
              {rangeNote ? <Text className={setupStyles.warn}>{rangeNote}</Text> : null}
            </View>

            <View
              className={styles.retry}
              onClick={() => void genAi()}
              {...pressableProps(t('mock.setupGen'))}
            >
              <Text className={styles.retryText}>
                {genState === 'busy' ? t('mock.genBusy') : t('mock.setupGen')}
              </Text>
            </View>
            {genMsg ? <Text className={styles.stateDesc}>{genMsg}</Text> : null}
          </View>
        )}
      </View>
    );
  }

  if (status === 'paper' && paper) {
    const pm = String(Math.floor(left / 60)).padStart(2, '0');
    const ps = String(left % 60).padStart(2, '0');
    const open = (url: string) => {
      if (!url) {
        Taro.showToast({ title: t('mock.paperNoLink'), icon: 'none' });
        return;
      }
      // 复用公共外链工具：协议白名单 + noopener/noreferrer + 小程序复制链接降级。
      // 路由参数可以被构造成任意地址，绝不能自己直接 window.open（2026-11-19）。
      void openExternalPage(url).then((r) => {
        if (r === 'opened') return;
        Taro.showToast({
          title: r === 'copied' ? t('mock.paperCopied') : t('mock.paperCopyFailed'),
          icon: 'none'
        });
      });
    };

    /* ---------- 未命中结构化数据 ⇒ 回落到今天的行为（外链 PDF + 计时） ---------- */
    if (!paperStructure) {
      return (
        <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
          <View className={styles.header}>
            <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t('common.back')}</Text>
            </View>
            <Text className={styles.title}>{t('mock.paperTitle')}</Text>
          </View>
          <View className={styles.state}>
            <Text className={styles.stateIcon}>📄</Text>
            <Text className={styles.stateTitle}>{paper.title}</Text>
            <Text className={styles.stateDesc}>{t('mock.paperHint')}</Text>
            <Text className={styles.stateDesc}>{t('mock.paperInlineUnavailable')}</Text>
            <Text className={styles.stateDesc}>{`⏱ ${pm}:${ps}`}</Text>
            <View className={styles.retry} onClick={() => open(paper.qp)}>
              <Text className={styles.retryText}>{t('mock.paperOpen')}</Text>
            </View>
            {paper.ms ? (
              <View className={styles.retry} onClick={() => open(paper.ms)}>
                <Text className={styles.retryText}>{t('mock.paperAnswer')}</Text>
              </View>
            ) : null}
            <Text className={styles.stateDesc}>{t('mock.paperTip')}</Text>
          </View>
        </View>
      );
    }

    /* ---------- 命中结构化数据 ⇒ 站内作答 / 批改 ---------- */
    const objectiveAwarded = paperObjective.reduce((s, g) => s + g.awarded, 0);
    const objectiveMax = paperObjective.reduce((s, g) => s + g.mark, 0);
    const aiAwarded = Object.keys(paperAiGrades).reduce(
      (s, no) => s + (paperAiGrades[no] ? paperAiGrades[no].awarded : 0),
      0
    );
    const aiMax = paperViews
      .filter((v) => v.kind === 'written')
      .reduce((s, v) => s + v.mark, 0);
    const answeredCount = paperViews.filter((v) => {
      const r = paperAnswers[v.no];
      if (r === null || r === undefined) return false;
      if (Array.isArray(r)) return r.length > 0;
      return String(r).trim() !== '';
    }).length;

    /* 题面图（2026-12-13）：含图 / 选项在图上的题，文本层抽不出题面
       ⇒ 题面用**官方原件渲染的图**；图加载失败要出声，不留空白。 */
    const renderQuestionImage = (v: (typeof paperViews)[number]) => {
      if (!v.image) return null;
      if (paperImgBroken[v.no]) {
        return <Text className={styles.stateDesc}>{t('mock.paperImageBroken')}</Text>;
      }
      return (
        <Image
          className={styles.questionImage}
          src={paperImageUrl(v.image)}
          mode='widthFix'
          lazyLoad
          onError={() => setPaperImgBroken((prev) => ({ ...prev, [v.no]: true }))}
        />
      );
    };

    const renderQuestionInput = (v: (typeof paperViews)[number]) => {
      const current = paperAnswers[v.no];
      if (v.inputType === 'single' || v.inputType === 'multiple') {
        const picked = Array.isArray(current) ? current : current ? [current] : [];
        const multiple = v.inputType === 'multiple';
        return (
          <View>
            {v.options.map((opt) => {
              const active = multiple ? picked.includes(opt) : picked[0] === opt;
              return (
                <View
                  key={opt}
                  className={active ? `${styles.option} ${styles.optionActive}` : styles.option}
                  onClick={() => {
                    if (!multiple) {
                      setPaperAnswer(v.no, opt);
                      return;
                    }
                    const next = active ? picked.filter((x) => x !== opt) : [...picked, opt];
                    setPaperAnswer(v.no, next);
                  }}
                  {...pressableProps(opt)}
                >
                  <Text className={styles.optionText}>{opt}</Text>
                </View>
              );
            })}
          </View>
        );
      }
      if (v.inputType === 'number') {
        return (
          <Input
            className={styles.fillInput}
            value={typeof current === 'string' ? current : ''}
            placeholder={t('mock.paperNumericPlaceholder')}
            onInput={(e) => setPaperAnswer(v.no, e.detail.value)}
          />
        );
      }
      return (
        <Textarea
          className={styles.importTextarea}
          value={typeof current === 'string' ? current : ''}
          placeholder={t('mock.paperWrittenPlaceholder')}
          onInput={(e) => setPaperAnswer(v.no, e.detail.value)}
        />
      );
    };

    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.header}>
          <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          <Text className={styles.title}>{t('mock.paperTitle')}</Text>
          {paperPhase === 'exam' ? (
            <Text className={styles.headerAction} data-contrast-ignore={undefined}>
              {`⏱ ${pm}:${ps}`}
            </Text>
          ) : null}
        </View>

        <Text className={styles.stateDesc}>{paper.title}</Text>
        {paperNotice ? <Text className={styles.stateDesc}>{paperNotice}</Text> : null}

        {paperPhase === 'exam' ? (
          <View>
            <View className={styles.meta}>
              <Text className={styles.badge}>{t('mock.paperTotalMarks', { n: String(paperStructure.totalMarks) })}</Text>
              <Text className={styles.badge}>
                {t('mock.paperDuration', { n: String(getPaperDurationMin(paperStructure)) })}
              </Text>
              <Text className={styles.badge}>{t('mock.paperProgress', { done: answeredCount, total: paperViews.length })}</Text>
            </View>

            {paperViews.map((v) => (
              <View key={v.no} className={styles.card}>
                <View className={styles.meta}>
                  <Text className={styles.badge}>{t('mock.paperQuestion', { no: v.no })}</Text>
                  <Text className={styles.badge}>{t('mock.paperMarks', { n: String(v.mark) })}</Text>
                </View>
                {renderQuestionImage(v)}
                <Text className={styles.questionStem}>{v.stem}</Text>
                {v.discounted ? <Text className={styles.stateDesc}>{t('mock.paperDiscounted')}</Text> : null}
                {v.command ? (
                  <Text className={styles.stateDesc}>{t('mock.paperCommand', { text: v.command })}</Text>
                ) : null}
                {renderQuestionInput(v)}
              </View>
            ))}

            <View className={styles.actions}>
              <View className={styles.secondaryBtn} onClick={back} {...pressableProps(t('common.back'))}>
                <Text>{t('common.back')}</Text>
              </View>
              <View className={styles.primaryBtn} onClick={submitPaper} {...pressableProps(t('mock.paperSubmit'))}>
                <Text className={styles.primaryText}>{t('mock.paperSubmit')}</Text>
              </View>
            </View>
          </View>
        ) : (
          /* ---------------- 批改视图（同一页，不跳结果页） ---------------- */
          <View>
            <View className={styles.result}>
              <Text className={styles.countValue}>
                {t('mock.paperTotalScore', {
                  awarded: String(objectiveAwarded + aiAwarded),
                  max: String(objectiveMax + aiMax)
                })}
              </Text>
              <View className={styles.counts}>
                <View className={styles.countItem}>
                  <Text className={styles.countValue}>{`${objectiveAwarded}/${objectiveMax}`}</Text>
                  <Text className={styles.countLabel}>{t('mock.paperObjective')}</Text>
                </View>
                <View className={styles.countItem}>
                  <Text className={styles.countValue}>{`${aiAwarded}/${aiMax}`}</Text>
                  <Text className={styles.countLabel}>{t('mock.paperWritten')}</Text>
                </View>
                <View className={styles.countItem}>
                  <Text className={styles.countValue}>
                    {`${String(Math.floor((Date.now() - startedAt.current) / 60000))}:${String(
                      Math.floor(((Date.now() - startedAt.current) % 60000) / 1000)
                    ).padStart(2, '0')}`}
                  </Text>
                  <Text className={styles.countLabel}>{t('mock.used')}</Text>
                </View>
              </View>
            </View>

            {paperWrittenNos.length ? (
              /* 额度用尽 ⇒ 按钮**禁用**（不挂 onClick、不给可聚焦语义），并由下面的
               * 提示语说明原因 —— 不能让用户点了没反应。 */
              <View
                className={styles.actionRow}
                style={paperQuotaBlocked ? { opacity: 0.5 } : undefined}
                onClick={paperQuotaBlocked ? undefined : () => void runAiGrading()}
                {...(paperQuotaBlocked ? {} : pressableProps(t('mock.paperAiGradeAll')))}
              >
                <Text className={paperQuotaBlocked ? styles.stateDesc : styles.actionText}>
                  {paperAiState === 'busy' ? t('mock.paperAiBusy') : t('mock.paperAiGradeAll')}
                </Text>
              </View>
            ) : null}
            {paperAiState === 'busy' ? <Text className={styles.stateDesc}>{t('mock.paperAiBusy')}</Text> : null}
            {paperAiMsg ? <Text className={styles.stateDesc}>{paperAiMsg}</Text> : null}

            {paperViews.map((v) => {
              const objective = paperObjective.find((g) => g.no === v.no);
              const ai = paperAiGrades[v.no];
              const graded = !!objective || !!ai;
              /* 自评：只有给分点分值合计与题面分值对得上时才给分数（planSelfAssess 守卫） */
              const saPlan =
                v.kind === 'written' && paperStructure
                  ? planSelfAssess(getPaperMarkPoints(paperStructure, v.no), v.mark)
                  : null;
              const saResult =
                saPlan && saPlan.usable ? gradeSelfAssess(saPlan.items, paperSelfTicks[v.no] || []) : null;
              return (
                <View key={v.no} className={styles.card}>
                  <View className={styles.meta}>
                    <Text className={styles.badge}>{t('mock.paperQuestion', { no: v.no })}</Text>
                    <Text className={styles.badge}>{t('mock.paperMarks', { n: String(v.mark) })}</Text>
                    {objective ? (
                      <Text className={objective.correct ? styles.resultGood : styles.resultBad}>
                        {t(objective.correct ? 'qb.correct' : 'qb.wrong')}
                      </Text>
                    ) : null}
                    {ai ? (
                      <Text className={styles.resultGood}>
                        {t('mock.paperScore', { awarded: String(ai.awarded), max: String(ai.maxMark) })}
                      </Text>
                    ) : null}
                  </View>
                  {renderQuestionImage(v)}
                  <Text className={styles.stem}>{v.stem}</Text>
                  {v.discounted ? <Text className={styles.detailRow}>{t('mock.paperDiscounted')}</Text> : null}
                  {objective ? (
                    <Text className={styles.detailRow}>
                      {t('mock.mine')}：{paperAnswers[v.no] ? String(paperAnswers[v.no]) : t('mock.unanswered')}
                    </Text>
                  ) : null}
                  {ai ? (
                    <View>
                      <Text className={styles.badge}>{t('mock.paperMarkScheme')}</Text>
                      {ai.points.map((p) => (
                        <Text key={p.code} className={styles.detailRow}>
                          {`${p.code} · ${t(p.hit ? 'mock.paperPointHit' : 'mock.paperPointMiss')}${
                            p.comment ? ` · ${p.comment}` : ''
                          }`}
                        </Text>
                      ))}
                      {ai.comment ? (
                        <Text className={styles.detailRow}>{`${t('mock.paperComment')}：${ai.comment}`}</Text>
                      ) : null}
                    </View>
                  ) : null}
                  {v.kind === 'written' ? (
                    <View>
                      <Text className={styles.badge}>{t('mock.paperSelfAssess')}</Text>
                      {saPlan && saPlan.usable ? (
                        <View>
                          {saPlan.items.map((it) => {
                            const ticked = (paperSelfTicks[v.no] || []).includes(it.key);
                            return (
                              <View
                                key={it.key}
                                className={styles.actionRow}
                                onClick={() => toggleSelfAssess(v.no, it.key)}
                                {...pressableProps(`${it.code} ${it.text}`)}
                              >
                                <Text className={styles.detailRow}>
                                  {`${ticked ? '☑' : '☐'} ${t('mock.paperSelfPoint', {
                                    code: it.code,
                                    mark: String(it.mark),
                                    text: it.text
                                  })}`}
                                </Text>
                              </View>
                            );
                          })}
                          {saResult ? (
                            <Text className={styles.detailRow}>
                              {t('mock.paperSelfScore', {
                                awarded: String(saResult.awarded),
                                max: String(saResult.max)
                              })}
                            </Text>
                          ) : null}
                        </View>
                      ) : (
                        <Text className={styles.detailRow}>
                          {t(
                            saPlan && saPlan.reason === 'no-scheme'
                              ? 'mock.paperSelfNoScheme'
                              : 'mock.paperSelfMismatch'
                          )}
                        </Text>
                      )}
                    </View>
                  ) : null}
                  {v.kind === 'written' && !ai ? (
                    <View
                      className={styles.actionRow}
                      style={paperQuotaBlocked ? { opacity: 0.5 } : undefined}
                      onClick={paperQuotaBlocked ? undefined : () => void runAiGrading()}
                      {...(paperQuotaBlocked ? {} : pressableProps(t('mock.paperAiGrade')))}
                    >
                      <Text className={paperQuotaBlocked ? styles.stateDesc : styles.actionText}>
                        {paperAiState === 'busy' ? t('mock.paperAiBusy') : t('mock.paperAiGrade')}
                      </Text>
                    </View>
                  ) : null}
                  {!graded && v.kind === 'written' ? (
                    <Text className={styles.detailRow}>{t('mock.paperNotGraded')}</Text>
                  ) : null}
                </View>
              );
            })}

            <View className={styles.actions}>
              <View className={styles.secondaryBtn} onClick={back} {...pressableProps(t('mock.backToBank'))}>
                <Text>{t('mock.backToBank')}</Text>
              </View>
            </View>
          </View>
        )}
      </View>
    );
  }

  if (status === 'error' || !plan || !questions.length) {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.header}>
          <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          <Text className={styles.title}>{t('mock.title')}</Text>
        </View>
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('mock.cannotStart')}</Text>
          <Text className={styles.stateDesc}>{errText}</Text>
          {/* 视觉审计 V-16：原来「返回」和「AI 出一套」同为描边按钮、返回在前，
              用户一失败就顺手退出。返回已在页头，这里只留**唯一可继续**的动作，且用实心主按钮。 */}
          <View
            className={styles.primaryBtn}
            onClick={() => void genAi()}
            {...pressableProps(t('mock.genBtn'))}
          >
            <Text className={styles.primaryText}>
              {genState === 'busy' ? t('mock.genBusy') : t('mock.genBtn')}
            </Text>
          </View>
          {genMsg ? <Text className={styles.stateDesc}>{genMsg}</Text> : null}
        </View>
      </View>
    );
  }

  const current = questions[idx];
  const answered = Object.keys(responses).length;
  const mm = String(Math.floor(left / 60)).padStart(2, '0');
  const ss = String(left % 60).padStart(2, '0');

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('mock.title')}</Text>
        <Text className={styles.headerAction} data-contrast-ignore={undefined}>
          {mm}:{ss}
        </Text>
      </View>

      <Text className={styles.stateDesc}>{plan.title}</Text>

      <View className={styles.progressTrack}>
        <View className={styles.progressBar} style={{ width: `${((idx + 1) / questions.length) * 100}%` }} />
      </View>
      <Text className={styles.count}>
        {t('mock.progress', { done: answered, total: questions.length })}
      </Text>

      {/* 卷面信息：题量 / 时长 / 及格线 / 覆盖考点 —— 也要如实说明题目来源 */}
      <View className={styles.card}>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t('mock.minutes', { n: plan.durationMin })}</Text>
          <Text className={styles.badge}>{t('mock.passMark', { n: plan.passScore })}</Text>
          <Text className={styles.badge}>{t('mock.totalScore', { n: plan.totalScore })}</Text>
        </View>
        <Text className={styles.stateDesc}>{t('mock.coverage', {
          tags: plan.coverage.filter((c) => c.count > 0).map((c) => c.tag).join('、') || '—'
        })}</Text>
        <Text className={styles.stateDesc}>{plan.sourceNote}</Text>
        {plan.shortage > 0 ? (
          <Text className={styles.stateDesc}>
            {t('mock.shortage', { n: plan.shortage, total: plan.targetCount })}
          </Text>
        ) : null}
      </View>

      {/* 当前题 */}
      <View className={styles.card}>
        <View className={styles.meta}>
          <Text className={styles.badge}>
            {t('mock.qno', { n: idx + 1, total: questions.length })}
          </Text>
          <Text className={styles.badge}>{current.subject}</Text>
          <Text className={styles.badge}>{t('qb.difficulty', { n: current.difficulty })}</Text>
        </View>
        <Text className={styles.questionStem}>{current.stem}</Text>

        {current.type === 'judge' ? (
          <View className={styles.judgeRow}>
            {[true, false].map((v) => (
              <Text
                key={String(v)}
                className={responses[current.id] === v ? `${styles.judgeBtn} ${styles.optionActive}` : styles.judgeBtn}
                onClick={() => choose(current, v)}
                {...pressableProps(t(v ? 'qb.true' : 'qb.false'))}
              >
                {t(v ? 'qb.true' : 'qb.false')}
              </Text>
            ))}
          </View>
        ) : current.type === 'multi' ? (
          current.options.map((o) => {
            const picked = Array.isArray(responses[current.id]) ? (responses[current.id] as string[]) : [];
            const active = picked.includes(o.key);
            return (
              <View
                key={o.key}
                className={active ? `${styles.option} ${styles.optionActive}` : styles.option}
                onClick={() => choose(current, active ? picked.filter((k) => k !== o.key) : [...picked, o.key])}
                {...pressableProps(`${o.key}. ${o.text}`)}
              >
                <Text className={styles.optionKey}>{o.key}</Text>
                <Text className={styles.optionText}>{o.text}</Text>
              </View>
            );
          })
        ) : current.type === 'fill' ? (
          <View>
            {Array.from({ length: fillBlankCount(current) }, (_, i) => {
              const values = Array.isArray(responses[current.id]) ? (responses[current.id] as string[]) : [];
              return (
                <Input
                  key={i}
                  className={styles.fillInput}
                  value={typeof values[i] === 'string' ? values[i] : ''}
                  placeholder={t('qb.fillPlaceholder')}
                  onInput={(e) => {
                    const next = Array.from({ length: fillBlankCount(current) }, (_v, k) =>
                      k === i ? e.detail.value : typeof values[k] === 'string' ? values[k] : ''
                    );
                    choose(current, next);
                  }}
                />
              );
            })}
          </View>
        ) : (
          current.options.map((o) => {
            const active = responses[current.id] === o.key;
            return (
              <View
                key={o.key}
                className={active ? `${styles.option} ${styles.optionActive}` : styles.option}
                onClick={() => choose(current, o.key)}
                {...pressableProps(`${o.key}. ${o.text}`)}
              >
                <Text className={styles.optionKey}>{o.key}</Text>
                <Text className={styles.optionText}>{o.text}</Text>
              </View>
            );
          })
        )}
      </View>

      <View className={styles.actions}>
        <View
          className={styles.secondaryBtn}
          onClick={() => setIdx((i) => Math.max(0, i - 1))}
          {...pressableProps(t('mock.prev'))}
        >
          <Text>{t('mock.prev')}</Text>
        </View>
        <View
          className={styles.secondaryBtn}
          onClick={() => setIdx((i) => Math.min(questions.length - 1, i + 1))}
          {...pressableProps(t('mock.next'))}
        >
          <Text>{t('mock.next')}</Text>
        </View>
        <View className={styles.primaryBtn} onClick={finish} {...pressableProps(t('mock.submit'))}>
          <Text className={styles.primaryText}>{t('mock.submit')}</Text>
        </View>
      </View>
    </View>
  );
}
