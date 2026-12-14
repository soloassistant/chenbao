/**
 * pages/questionBank —— 题库列表（接入批次 2/5）。
 *
 * 三态是**三种不同的现实**，不许合并：
 *   · loading：正在读本机题库；
 *   · error  ：读不出来（存储损坏 / 版本不支持）—— 给重试，**绝不渲染成「题库 0 题」**；
 *   · ready  ：读出来了；再分「题库为空」与「筛选没命中」两种空态。
 * 筛选走 `questionBankQuery`：学科始终与体系成对使用（闭集 key 不扁平化）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { runtimeIsEn } from '@/utils/langRuntime';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { ExamSystem, Question } from '@/types/questionBank';
import { EXAM_SYSTEMS } from '@/types/questionBank';
import { filterQuestions, examSystemsOf, loadQuestionBank, subjectsOf, knowledgeTagsOf } from '@/data/questionBankQuery';
import { createQuestionBankRepo } from '@/data/questionBankRepo';
import { createQuestionBankProgress, type ProgressEntry } from '@/data/questionBankProgress';
import { tagMastery, MASTERY_TEXT } from '@/utils/questionBankMastery';
import {
  createAdaptiveSession,
  planNextQuestion,
  applyAnswer,
  subjectOptions,
  singleTypeSubjectCount,
  type AdaptiveDowngrade,
  type AdaptivePlan,
  type AdaptiveReason,
  type AdaptiveSession,
  type SubjectOption
} from '@/utils/questionBankAdaptive';
import { SEED_QUESTIONS } from '@/data/questionBankSeed';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import PaperLibrary from '@/components/PaperLibrary';
import { QuestionBankImportView } from '@/pages/questionBankImport';
import { QuestionBankAnswerView } from '@/pages/questionBankAnswer';
import { startMockExam } from '@/utils/mockExamNav';
import styles from './shared.module.scss';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; questions: Question[] };

type Tab = 'mine' | 'papers' | 'mistakes' | 'import' | 'answer';
/** 答题视图的来源段：返回时回到这里（缺省 = 题库列表） */
type AnswerFrom = Exclude<Tab, 'answer'>;

/**
 * 两个**主视图**（2026-12-10 合并口径）：
 *   · practice —— 练习题：题目列表 / 错题本 / 导入 / 答题（四段都在这一视图内）
 *   · papers   —— 真题卷：考卷结构 + 按结构组模拟卷（只存结构，不存卷面正文）
 *
 * 为什么分出主视图：改前「我的题库 / 历年真题 / 错题本 / 导入」是四个等权 chip，
 * 学习页也各有一张卡（题库练习 + 历年真题库），用户看到的是**两个并列题库**。
 * 现在主视图只回答「练习还是真题」，错题本/导入是练习视图内的段 —— 层级与页面归属一致。
 * 旧深链（?view=papers / mistakes / import / answer）全部保留，落到对应视图的对应段。
 */
type BankView = 'practice' | 'papers';
/** 练习视图内的段（答题不是可停靠的段：离开答题视图即回到列表，见 backFromAnswer） */
type PracticeTab = 'mine' | 'mistakes' | 'import';

/** 读窗口滚动位置：本页 `.page` 是窗口滚动，H5 下 window.scrollY 才是真值 */
function readWindowScrollTop(): number {
  if (typeof window === 'undefined') return 0;
  const top = window.scrollY || 0;
  return Number.isFinite(top) && top > 0 ? top : 0;
}

interface MistakeItem { entry: ProgressEntry; question: Question }
type MistakesState =
  | { status: 'loading' }
  | { status: 'error'; source: 'bank' | 'progress'; message: string }
  | { status: 'ready'; items: MistakeItem[] };

const NO_QUESTIONS: Question[] = [];

/**
 * 题库页本地双语字典（2026-11-29 审计 P1-8：题目录错了既改不了也删不掉）。
 *
 * 为什么不进 src/store/language.ts：本轮那个文件由另一条会话持有未提交改动，
 * 此刻往里插键，提交时只能连带把对方未完成的键一起入库（同款范式见
 * src/pages/mine/feedbackText.ts）。这里就地放一份页内字典，不新建文件。
 */
export const QB_PAGE_TEXT: Record<'zh' | 'en', {
  deleteTitle: string;
  deleteBody: string;
  deleted: string;
  /** 知识点筛选（2026-12-03）：折叠入口与「全部」 */
  byTag: string;
  allTags: string;
  /** 自适应练习（2026-12-14）：按科目开始练习 */
  bySubject: string;
  subjectHint: string;
  singleTypeHint: string;
  startSubject: string;
  dueBadge: string;
  sessionTitle: string;
  sessionProgress: string;
  sessionReason: string;
  sessionDone: string;
  sessionDoneHint: string;
  sessionAgain: string;
  sessionBack: string;
  nextQuestion: string;
}> = {
  zh: {
    deleteTitle: '删除这道题？',
    deleteBody: '删除后这道题会从本机题库移除，无法恢复（已产生的答题记录仍会保留）。',
    deleted: '已删除',
    byTag: '按知识点',
    allTags: '全部知识点',
    bySubject: '按科目开始练习',
    subjectHint: '点一个科目直接开练，下一题由系统按你的错题与掌握情况自动排。',
    singleTypeHint: '其中 {n} 个科目只有单一题型 ⇒ 连对后改为推进难度，不假装换型。',
    startSubject: '开始练习',
    dueBadge: '{n} 错',
    sessionTitle: '自适应练习 · {subject}',
    sessionProgress: '第 {done}/{total} 题 · 连对 {streak}',
    sessionReason: '这一题为什么给你：{reason}',
    sessionDone: '这个科目的题都练完了',
    sessionDoneHint: '这一轮 {total} 道题都做过了。可以再来一轮，或回题库换别的科目。',
    sessionAgain: '再来一轮',
    sessionBack: '回题库',
    nextQuestion: '下一题'
  },
  en: {
    deleteTitle: 'Delete this question?',
    deleteBody: 'It will be removed from your local question bank and cannot be restored (answer history is kept).',
    deleted: 'Deleted',
    byTag: 'By topic',
    allTags: 'All topics',
    bySubject: 'Practise by subject',
    subjectHint: 'Tap a subject to start; the next question is planned from your mistakes and mastery.',
    singleTypeHint: '{n} subject(s) have a single question type only ⇒ after a streak we raise difficulty instead of pretending to switch type.',
    startSubject: 'Start practising',
    dueBadge: '{n} wrong',
    sessionTitle: 'Adaptive practice · {subject}',
    sessionProgress: 'Question {done}/{total} · streak {streak}',
    sessionReason: 'Why this question: {reason}',
    sessionDone: 'Every question in this subject is done',
    sessionDoneHint: 'All {total} questions in this round are finished. Start another round, or go back and pick another subject.',
    sessionAgain: 'Another round',
    sessionBack: 'Back to bank',
    nextQuestion: 'Next question'
  }
};

/** 这一题为什么被选中（照实显示，不做营销） */
export const ADAPTIVE_REASON_TEXT: Record<'zh' | 'en', Record<AdaptiveReason, string>> = {
  zh: {
    'wrong-followup': '刚答错 · 同知识点补练',
    'weak-point': '错题优先',
    'type-switch': '连对 · 换题型',
    'difficulty-up': '连对 · 升难度',
    unseen: '新题',
    spaced: '掌握度最低',
    'pool-exhausted': '本轮已练完'
  },
  en: {
    'wrong-followup': 'Just missed it · same topic, easier',
    'weak-point': 'Your mistake comes first',
    'type-switch': 'Streak · switching question type',
    'difficulty-up': 'Streak · harder question',
    unseen: 'New question',
    spaced: 'Lowest mastery',
    'pool-exhausted': 'Round finished'
  }
};

/** 想做的升级做不到 —— 如实说明（内置题库目前全是单选，绝大多数科目换不了型） */
export const ADAPTIVE_DOWNGRADE_TEXT: Record<'zh' | 'en', Record<AdaptiveDowngrade, string>> = {
  zh: {
    'no-other-type': '这个科目只有这一种题型 ⇒ 连对后改为推进难度',
    'no-higher-difficulty': '这个科目没有更难的题了 ⇒ 保持当前难度',
    'no-related-question': '没有同知识点的题可补练 ⇒ 已按错题优先重排',
    'no-lower-difficulty': '同知识点没有更简单的题 ⇒ 先把同知识点练熟'
  },
  en: {
    'no-other-type': 'This subject only has one question type ⇒ raising difficulty instead',
    'no-higher-difficulty': 'No harder question left in this subject ⇒ keeping the current level',
    'no-related-question': 'No question shares the topic ⇒ replanned by mistake priority',
    'no-lower-difficulty': 'Nothing easier on this topic ⇒ drilling the same topic first'
  }
};

export default function QuestionBankPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [view, setView] = useState<ViewState>({ status: 'loading' });
  const [system, setSystem] = useState<ExamSystem | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  /** 知识点筛选（2026-12-03）：与学科是两个粒度，选学科才会出现 */
  const [tag, setTag] = useState<string | null>(null);
  const [tagOpen, setTagOpen] = useState(false);
  const [keyword, setKeyword] = useState('');
  // 练习视图 / 真题卷两个主视图；练习视图内再分 题库列表 / 错题本 / 导入 / 答题四段。
  // 后四段均已并入本页（原独立页 papers / questionBankMistakes / questionBankImport / questionBankAnswer）
  // v4 IA：旧路由降为转发壳，重定向到 ?view=papers / ?view=mistakes / ?view=import / ?view=answer ⇒ 这里按 view 落到对应段
  const router = useRouter();
  const initialTab: Tab =
    router.params?.view === 'papers'
      ? 'papers'
      : router.params?.view === 'mistakes'
        ? 'mistakes'
        : router.params?.view === 'import'
          ? 'import'
          : router.params?.view === 'answer'
            ? 'answer'
            : 'mine';
  const [tab, setTab] = useState<Tab>(initialTab);
  /**
   * 练习视图「上次停在哪一段」：从真题卷切回练习时回到这一段，
   * 不是每次都弹回题目列表（在错题本与真题卷之间来回对照时不该丢上下文）。
   */
  const lastPracticeTab = useRef<PracticeTab>(
    initialTab === 'papers' || initialTab === 'answer' ? 'mine' : initialTab
  );
  /** 切到练习视图的某一段（同时记为「上次停靠点」） */
  const goPracticeTab = useCallback((next: PracticeTab) => {
    lastPracticeTab.current = next;
    setTab(next);
  }, []);
  const primary: BankView = tab === 'papers' ? 'papers' : 'practice';
  const [answerId, setAnswerId] = useState(router.params?.id || '');
  /** 答题视图的来源段：redoMistake 传 mistakes，缺省回题库；直接带 from 路由也认 */
  const [answerFrom, setAnswerFrom] = useState<AnswerFrom>(
    router.params?.from === 'mistakes' ? 'mistakes' : 'mine'
  );
  /**
   * 自适应练习会话（2026-12-14）：点了「按科目开始练习」里的某个科目才激活。
   * null = 没在练习（此时答题视图就是普通单题答题，行为与改前完全一致）。
   */
  const [adaptive, setAdaptive] = useState<AdaptiveSession | null>(null);
  /** 当前这一题的出题理由（界面照实显示「为什么给你这道题」） */
  const [adaptivePlan, setAdaptivePlan] = useState<AdaptivePlan | null>(null);
  /** 科目练习区是否展开（默认展开：这是本次改动的入口，不该藏在二级里） */
  const [subjectOpen, setSubjectOpen] = useState(true);
  /** 进入答题前列表的滚动位置（返回时还原） */
  const listScrollTop = useRef(0);
  const copy = QB_PAGE_TEXT[runtimeIsEn() ? 'en' : 'zh'];
  const reasonText = ADAPTIVE_REASON_TEXT[runtimeIsEn() ? 'en' : 'zh'];
  const downgradeText = ADAPTIVE_DOWNGRADE_TEXT[runtimeIsEn() ? 'en' : 'zh'];

  /* 从模考报告跳进来时带筛选（2026-12-03）。
     参数只做**首次**初始化，之后用户自己的点击不被覆盖（ref 锁，不要用 effect 依赖去追）。
     一律校验：system 必须在 EXAM_SYSTEMS 里；subject 必须和 system 成对（闭集 key 不扁平化），
     所以只给 subject 不给 system 时，按「没传」处理而不是硬塞一个空体系。 */
  const queryApplied = useRef(false);
  useEffect(() => {
    if (queryApplied.current) return;
    queryApplied.current = true;
    const p = (router.params || {}) as Record<string, string | undefined>;
    const rawSys = typeof p.system === 'string' ? p.system : '';
    const sys = (EXAM_SYSTEMS as readonly string[]).includes(rawSys) ? (rawSys as ExamSystem) : null;
    const sub = typeof p.subject === 'string' && p.subject ? p.subject : null;
    let tg = typeof p.tag === 'string' && p.tag ? p.tag : null;
    if (tg) {
      try {
        tg = decodeURIComponent(tg);
      } catch {
        /* 参数不是合法编码就原样用，不要因为解码失败把筛选丢掉 */
      }
    }
    if (!sys) return;
    setSystem(sys);
    if (!sub) return;
    setSubject(sub);
    if (tg) {
      setTag(tg);
      setTagOpen(true);
    }
  }, [router.params]);

  const load = useCallback(() => {
    setView({ status: 'loading' });
    // 读取是本地同步操作，但仍走一次事件循环：加载态是真实渲染出来的，不是装饰
    void Promise.resolve().then(() => {
      const result = loadQuestionBank(appStorage());
      if (result.status === 'error') {
        console.error('[QuestionBank] load failed:', result.code, result.message);
        setView({ status: 'error', message: result.message });
      } else {
        setView({ status: 'ready', questions: result.questions });
      }
    });
  }, []);
  useEffect(load, [load]);

  // ── 错题本段（v4 IA M-2：原 pages/questionBankMistakes 并入本页）──
  const [mistakesView, setMistakesView] = useState<MistakesState>({ status: 'loading' });
  /** 错题本的知识点筛选（2026-12-03 能力保留）：按知识点看才谈得上「定位薄弱」 */
  const [mistakeTag, setMistakeTag] = useState<string | null>(null);
  const loadMistakes = useCallback(() => {
    setMistakesView({ status: 'loading' });
    void Promise.resolve().then(() => {
      const bank = loadQuestionBank(appStorage());
      if (bank.status === 'error') {
        setMistakesView({ status: 'error', source: 'bank', message: bank.message });
        return;
      }
      try {
        const entries = createQuestionBankProgress(appStorage()).mistakes();
        const items = entries
          .map((entry) => ({ entry, question: bank.questions.find((q) => q.id === entry.questionId) }))
          .filter((x): x is MistakeItem => !!x.question);
        setMistakesView({ status: 'ready', items });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setMistakesView({ status: 'error', source: 'progress', message });
      }
    });
  }, []);
  useEffect(() => {
    if (tab === 'mistakes') loadMistakes();
  }, [tab, loadMistakes]);

  /**
   * 从列表进入答题：先记下列表滚到哪了，再把窗口滚回顶部。
   * `.page` 是窗口滚动，不主动复位的话答案视图会停在长列表滚过的位置（2026-12-05 回归）。
   */
  const enterAnswer = useCallback((id: string, from: AnswerFrom) => {
    listScrollTop.current = readWindowScrollTop();
    setAnswerFrom(from);
    setAnswerId(id);
    setTab('answer');
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响切段 */
    }
  }, []);

  /** 从答题返回列表：回到来源段，并还原进入前的滚动位置 */
  const backFromAnswer = useCallback(() => {
    setTab(answerFrom);
    // 离开答题视图 ⇒ 自适应会话结束（下次点科目重新开始，不留半截状态）
    setAdaptive(null);
    setAdaptivePlan(null);
    // 停靠点只记练习视图内的段（papers 不是练习视图的段）
    if (answerFrom !== 'papers') lastPracticeTab.current = answerFrom;
    try {
      void Taro.pageScrollTo({ scrollTop: listScrollTop.current, duration: 0 });
    } catch {
      /* 还原失败不影响返回 */
    }
  }, [answerFrom]);

  const redoMistake = (id: string) => enterAnswer(id, 'mistakes');

  /* 按知识点聚合错题（原 pages/questionBankMistakes 的能力，v4 合并后保留）。
     改前宿主页只有一条按时间排的清单，用户看不出「函数与导数错了 5 次」。
     这里按题量降序给出可点的知识点 —— 这是从「存错题」到「定位薄弱」的那一步。 */
  const mistakeItems = mistakesView.status === 'ready' ? mistakesView.items : [];
  const mistakeTagCounts = useMemo(() => {
    const acc = new Map<string, number>();
    for (const it of mistakeItems) {
      for (const tg of it.question.knowledgeTags || []) acc.set(tg, (acc.get(tg) || 0) + 1);
    }
    return [...acc.entries()].sort((a, b) => b[1] - a[1]);
  }, [mistakeItems]);
  const shownMistakes = mistakeTag
    ? mistakeItems.filter((it) => (it.question.knowledgeTags || []).includes(mistakeTag))
    : mistakeItems;

  const renderMistakesBody = () => {
    if (mistakesView.status === 'loading') {
      return <View className={styles.state}><Text className={styles.stateTitle}>{t('qb.loading')}</Text></View>;
    }
    if (mistakesView.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t(mistakesView.source === 'bank' ? 'qb.loadFailed' : 'qb.progressFailed')}</Text>
          <Text className={styles.stateDesc}>{t(mistakesView.source === 'bank' ? 'qb.loadFailedHint' : 'qb.progressFailedHint')}</Text>
          <View className={styles.retry} onClick={loadMistakes}><Text className={styles.retryText}>{t('qb.retry')}</Text></View>
        </View>
      );
    }
    if (mistakeItems.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>✅</Text>
          <Text className={styles.stateTitle}>{t('qb.mistakesEmpty')}</Text>
          <Text className={styles.stateDesc}>{t('qb.mistakesEmptyHint')}</Text>
        </View>
      );
    }
    return shownMistakes.map(({ entry, question }) => (
      <View key={entry.questionId} className={styles.card} onClick={() => redoMistake(entry.questionId)}>
        <Text className={styles.stem} numberOfLines={2}>{question.stem}</Text>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t(`qb.system.${question.examSystem}`)}</Text>
          <Text className={styles.badge}>{question.subject}</Text>
          <Text className={styles.badge}>{t('qb.wrongTimes', { n: entry.wrongCount })}</Text>
          <Text className={styles.badge}>{t('qb.redo')}</Text>
        </View>
      </View>
    ));
  };

  const renderMistakeTags = () => {
    if (mistakesView.status !== 'ready' || mistakeTagCounts.length <= 1) return null;
    return (
      <View className={styles.chips}>
        <Text
          className={!mistakeTag ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          onClick={() => setMistakeTag(null)}
        >
          {copy.allTags}
        </Text>
        {mistakeTagCounts.map(([tg, n]) => (
          <Text
            key={tg}
            className={tg === mistakeTag ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => setMistakeTag(tg)}
          >
            {tg} · {n}
          </Text>
        ))}
      </View>
    );
  };

  const questions = view.status === 'ready' ? view.questions : NO_QUESTIONS;
  const systems = useMemo(() => examSystemsOf(questions), [questions]);
  const subjects = useMemo(() => (system ? subjectsOf(questions, system) : []), [questions, system]);
  /* 知识点维度：只有选定「体系 + 学科」才有意义（同一 tag 在数学/物理下不是一回事） */
  const tags = useMemo(
    () => (system && subject ? knowledgeTagsOf(questions, system, subject) : []),
    [questions, system, subject]
  );
  /* 掌握度：把答题记录接进来。读失败就当没有记录（全「未练」），不让筛选页崩掉 */
  const mastery = useMemo(() => {
    let entries: ProgressEntry[] = [];
    try {
      entries = createQuestionBankProgress(appStorage()).list();
    } catch (err) {
      console.warn('[QuestionBank] progress read failed, mastery falls back to untouched:', err);
    }
    const scope = system && subject
      ? questions.filter((q) => q.examSystem === system && q.subject === subject)
      : questions;
    return new Map(tagMastery(scope, entries).map((m) => [m.tag, m]));
  }, [questions, system, subject]);
  const filtered = useMemo(
    () => filterQuestions(questions, { examSystem: system, subject, tag, keyword }),
    [questions, system, subject, tag, keyword]
  );

  /* 自适应练习的派生量：本科目一共几题、这一轮是否已练完 */
  const adaptivePoolSize = useMemo(
    () =>
      adaptive
        ? questions.filter((q) => q.examSystem === adaptive.examSystem && q.subject === adaptive.subject).length
        : 0,
    [questions, adaptive]
  );
  const adaptiveDone = !!adaptive && !!adaptivePlan && adaptivePlan.question === null;

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  const openQuestion = (q: Question) => enterAnswer(q.id, 'mine');

  /**
   * 删除一道题（★ 2026-11-29 审计 P1-8：题目录错了既改不了也删不掉）。
   *
   * 改前是什么行为：仓储层的 `repo.remove` **没有任何 UI 调用点** ⇒ 用户看到错题
   * 只能干看着，既改不了也删不掉。
   * 改后：每道题旁给一个删除入口（确认后才删）；「改」由重新导入承担 ——
   * 导入层现在会把「同题干、内容改了」的题**就地更新**（id 不变 ⇒ 作答记录不断链）。
   */
  const removeQuestion = (q: Question) => {
    /* 界面语言读**运行时单点**（src/utils/langRuntime.ts），本页**不订阅语言 store**：
     * 既有门禁 verify:interaction-fixes 的 M66b 明确要求「题库页不读界面语言来改写题干」
     * （题目正文必须原样渲染，翻译题干会改变题义）。
     * 这里读语言只用于**删除确认框**的文案，不碰题目正文。 */
    // 改名避免遮蔽外层 copy（eslint no-shadow）
    const dialogText = QB_PAGE_TEXT[runtimeIsEn() ? 'en' : 'zh'];
    void Taro.showModal({
      title: dialogText.deleteTitle,
      content: dialogText.deleteBody,
      confirmText: t('common.delete'),
      cancelText: t('common.cancel')
    })
      .then((res) => {
        if (!res || !res.confirm) return;
        try {
          const repo = createQuestionBankRepo(appStorage());
          const ok = repo.remove(q.id);
          if (!ok) {
            Taro.showToast({ title: t('common.writeFailed'), icon: 'none' });
            return;
          }
          Taro.showToast({ title: dialogText.deleted, icon: 'none' });
          load();
        } catch (err) {
          console.error('[QuestionBank] remove failed:', err);
          Taro.showToast({ title: t('common.writeFailed'), icon: 'none' });
        }
      })
      .catch((err) => {
        console.warn('[QuestionBank] remove confirm failed:', err);
      });
  };

  /** 载入内置示例题：逐题 add，已存在（同 id）跳过；失败只说失败，不假装成功 */
  const seed = () => {
    try {
      const repo = createQuestionBankRepo(appStorage());
      let added = 0;
      for (const q of SEED_QUESTIONS) {
        try {
          repo.add(q);
          added += 1;
        } catch {
          // 重复 id / 校验不过：跳过，不打断其余题目
        }
      }
      Taro.showToast({ title: t('qb.seedDone', { n: added }), icon: 'none' });
      load();
    } catch (err) {
      console.error('[QuestionBank] seed failed:', err);
      Taro.showToast({ title: t('qb.seedFailed'), icon: 'none' });
    }
  };

  /** 每日一题：优先错题 → 没做过的题 → 全库随机。读进度失败则退回全库随机并留痕 */
  const startPractice = () => {
    if (questions.length === 0) {
      Taro.showToast({ title: t('qb.practiceEmpty'), icon: 'none' });
      return;
    }
    let pool = questions;
    try {
      const progress = createQuestionBankProgress(appStorage());
      const wrong = progress.mistakes().map((e) => e.questionId);
      const wrongPick = questions.find((q) => q.id === wrong[0]);
      const answered = new Set(progress.list().map((e) => e.questionId));
      const unseen = questions.filter((q) => !answered.has(q.id));
      pool = wrongPick ? [wrongPick] : (unseen.length ? unseen : questions);
    } catch (err) {
      console.error('[QuestionBank] practice progress read failed:', err);
    }
    const picked = pool[Math.floor(Math.random() * pool.length)];
    enterAnswer(picked.id, 'mine');
  };

  /* ── 自适应练习（2026-12-14）：点科目直接开练，下一题由系统排 ── */

  /** 读答题记录；读失败就当没有历史（不崩、不假装有错题） */
  const readProgressEntries = useCallback((): ProgressEntry[] => {
    try {
      return createQuestionBankProgress(appStorage()).list();
    } catch (err) {
      console.warn('[QuestionBank] progress read failed, adaptive practice uses empty history:', err);
      return [];
    }
  }, []);

  /** 科目入口清单（题数/错题数全部派生，不手写） */
  const subjectList = useMemo<SubjectOption[]>(
    () => subjectOptions(questions, readProgressEntries()),
    [questions, readProgressEntries]
  );
  /** 按体系分组（subjectOptions 已按体系既定顺序排好，这里只做相邻归组） */
  const subjectGroups = useMemo(() => {
    const groups: { system: ExamSystem; options: SubjectOption[] }[] = [];
    for (const opt of subjectList) {
      const last = groups[groups.length - 1];
      if (last && last.system === opt.examSystem) last.options.push(opt);
      else groups.push({ system: opt.examSystem, options: [opt] });
    }
    return groups;
  }, [subjectList]);
  /** 只有单一题型的科目数（界面据此如实说明「换不了型」） */
  const singleTypeCount = useMemo(() => singleTypeSubjectCount(subjectList), [subjectList]);

  /** 开始一次自适应练习（点一个科目就直接开练） */
  const startAdaptive = (opt: SubjectOption) => {
    const pool = questions.filter((q) => q.examSystem === opt.examSystem && q.subject === opt.subject);
    if (pool.length === 0) {
      Taro.showToast({ title: t('qb.practiceEmpty'), icon: 'none' });
      return;
    }
    const session = createAdaptiveSession(opt.examSystem, opt.subject);
    const plan = planNextQuestion({ session, questions: pool, entries: readProgressEntries() });
    setAdaptive(session);
    setAdaptivePlan(plan);
    if (!plan.question) return;
    enterAnswer(plan.question.id, 'mine');
  };

  /**
   * 答完一题 → 推进会话。
   * 连对 ⇒ 换题型/升难度；答错 ⇒ 同知识点补练；错题 ⇒ 优先清错题。
   * 判定全在 `planNextQuestion` 里（纯函数），这里只负责把结果接到界面上。
   */
  const advanceAdaptive = (info: { questionId: string; correct: boolean }) => {
    if (!adaptive) return;
    const pool = questions.filter((q) => q.examSystem === adaptive.examSystem && q.subject === adaptive.subject);
    const answered = pool.find((q) => q.id === info.questionId);
    if (!answered) return;
    const nextSession = applyAnswer(adaptive, answered, info.correct);
    const plan = planNextQuestion({ session: nextSession, questions: pool, entries: readProgressEntries() });
    setAdaptive(nextSession);
    setAdaptivePlan(plan);
    if (!plan.question) return;
    setAnswerId(plan.question.id);
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响推进 */
    }
  };

  /** 再来一轮（同一个科目，已出过的题重新进池） */
  const restartAdaptive = () => {
    if (!adaptive) return;
    const pool = questions.filter((q) => q.examSystem === adaptive.examSystem && q.subject === adaptive.subject);
    const session = createAdaptiveSession(adaptive.examSystem, adaptive.subject);
    const plan = planNextQuestion({ session, questions: pool, entries: readProgressEntries() });
    setAdaptive(session);
    setAdaptivePlan(plan);
    if (!plan.question) return;
    setAnswerId(plan.question.id);
  };

  const goClassroom = () => {
      const res = openClassroom();
      if (res === 'unsupported') Taro.showToast({ title: t('partner.classroomUnsupported'), icon: 'none', duration: 3000 });
      if (res === 'failed') Taro.showToast({ title: t('partner.classroomOpenFail'), icon: 'none' });
    };

  const changeSystem = (next: ExamSystem | null) => {
    setSystem(next);
    setSubject(null);
    setTag(null);
  };
  /* 换学科必须清掉知识点：不同学科下的 tag 不是一套东西，留着会筛出空结果 */
  const changeSubject = (next: string | null) => {
    setSubject(next);
    setTag(null);
  };

  const renderBody = () => {
    if (view.status === 'loading') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateTitle}>{t('qb.loading')}</Text>
        </View>
      );
    }
    if (view.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t('qb.loadFailed')}</Text>
          <Text className={styles.stateDesc}>{t('qb.loadFailedHint')}</Text>
          <View className={styles.retry} onClick={load}>
            <Text className={styles.retryText}>{t('qb.retry')}</Text>
          </View>
        </View>
      );
    }
    if (questions.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📚</Text>
          <Text className={styles.stateTitle}>{t('qb.empty')}</Text>
          <Text className={styles.stateDesc}>{t('qb.emptyHint')}</Text>
          <View className={styles.primaryBtn} onClick={seed} {...pressableProps(t('qb.seedCta'))}>
            <Text className={styles.primaryText}>{t('qb.seedCta')}</Text>
          </View>
          <Text className={styles.stateNote}>{t('qb.seedNote')}</Text>
          <View className={styles.classroom} onClick={() => void goClassroom()} {...pressableProps(t('qb.classroomCta'))}>
            <Text className={styles.classroomTitle}>{t('qb.classroomCta')} →</Text>
            <Text className={styles.classroomDesc}>{t('qb.classroomHint')}</Text>
          </View>
        </View>
      );
    }
    if (filtered.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>🔍</Text>
          <Text className={styles.stateTitle}>{t('qb.noMatch')}</Text>
          <Text className={styles.stateDesc}>{t('qb.noMatchHint')}</Text>
        </View>
      );
    }
    return filtered.map((q) => (
      <View key={q.id} className={styles.card} onClick={() => openQuestion(q)}>
        <Text className={styles.stem} numberOfLines={2}>{q.stem}</Text>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t(`qb.system.${q.examSystem}`)}</Text>
          <Text className={styles.badge}>{q.subject}</Text>
          <Text className={styles.badge}>{t('qb.difficulty', { n: q.difficulty })}</Text>
          {/* 删除入口（★ P1-8）：此前 repo.remove 没有任何 UI 调用点，题目录错了删不掉 */}
          <Text
            className={styles.headerAction}
            onClick={(e) => {
              e.stopPropagation();
              removeQuestion(q);
            }}
            {...pressableProps(t('common.delete'))}
          >
            {t('common.delete')}
          </Text>
        </View>
      </View>
    ));
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('qb.title')}</Text>
      </View>

      {/* 主视图切换（2026-12-10 合并）：只回答「练习还是真题卷」。
          改前是四个等权 chip（我的题库/历年真题/错题本/导入）+ 学习页两张并列卡，
          用户看到的是两个题库；现在层级与页面归属一致：错题本、导入属于练习视图。
          旧独立页仍是转发壳（papers / mistakes / import / answer），同一实现不会分叉。 */}
      <View className={styles.viewSwitch}>
        <Text
          className={primary === 'practice' ? `${styles.viewTab} ${styles.viewTabActive}` : styles.viewTab}
          onClick={() => setTab(lastPracticeTab.current)}
          {...pressableProps(t('qb.tabPractice'))}
        >
          {t('qb.tabPractice')}
        </Text>
        <Text
          className={primary === 'papers' ? `${styles.viewTab} ${styles.viewTabActive}` : styles.viewTab}
          onClick={() => setTab('papers')}
          {...pressableProps(t('qb.tabPapers'))}
        >
          {t('qb.tabPapers')}
        </Text>
      </View>

      {/* 练习视图内的三段。答题视图也保留这一行：从答题直接切走是既有行为，不改。 */}
      {primary === 'practice' ? (
        <View className={styles.chips}>
          <Text
            className={tab === 'mine' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => goPracticeTab('mine')}
            {...pressableProps(t('qb.tabAll'))}
          >
            {t('qb.tabAll')}
          </Text>
          <Text
            className={tab === 'mistakes' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => goPracticeTab('mistakes')}
            {...pressableProps(t('qb.mistakesTitle'))}
          >
            {t('qb.mistakesTitle')}
          </Text>
          <Text
            className={tab === 'import' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => goPracticeTab('import')}
            {...pressableProps(t('qb.openImport'))}
          >
            {t('qb.openImport')}
          </Text>
        </View>
      ) : null}

      {tab === 'mine' ? (
      <>
      <Input
        className={styles.search}
        value={keyword}
        placeholder={t('qb.searchPlaceholder')}
        onInput={(e) => setKeyword(e.detail.value)}
      />

      {questions.length > 0 ? (
        <View className={styles.practice} onClick={startPractice} {...pressableProps(t('qb.practiceCta'))}>
          <Text className={styles.practiceTitle}>{t('qb.practiceCta')} →</Text>
          <Text className={styles.practiceDesc}>{t('qb.practiceHint', { total: questions.length })}</Text>
        </View>
      ) : null}

      {/* 按科目开始练习（2026-12-14）：点一个科目直接开练 —— 不用再一道一道点。
          下一题由 `planNextQuestion` 按「错题优先 / 连对换型升难度 / 答错补练」排，
          判定逻辑只有一份（src/utils/questionBankAdaptive.ts，门禁直接调用它）。
          题数、错题数、单一题型科目数全部派生，不手写。 */}
      {subjectList.length > 0 ? (
        <View className={styles.subjectBlock}>
          <View
            className={styles.tagToggle}
            onClick={() => setSubjectOpen((v) => !v)}
            {...pressableProps(copy.bySubject)}
          >
            <Text className={styles.tagToggleText}>{copy.bySubject}（{subjectList.length}）</Text>
            <Text className={styles.tagToggleIcon}>{subjectOpen ? '▾' : '▸'}</Text>
          </View>
          {subjectOpen ? (
            <>
              <Text className={styles.subjectNote}>{copy.subjectHint}</Text>
              {singleTypeCount > 0 ? (
                <Text className={styles.subjectNote}>
                  {copy.singleTypeHint.replace('{n}', String(singleTypeCount))}
                </Text>
              ) : null}
              {subjectGroups.map((group) => (
                <View key={group.system} className={styles.subjectGroupBlock}>
                  <Text className={styles.subjectGroup}>{t(`qb.system.${group.system}`)}</Text>
                  <View className={styles.chips}>
                    {group.options.map((opt) => (
                      <Text
                        key={`${group.system}:${opt.subject}`}
                        className={styles.chip}
                        onClick={() => startAdaptive(opt)}
                        {...pressableProps(`${copy.startSubject} ${opt.subject}`)}
                      >
                        {opt.subject} · {opt.total}
                        {opt.due > 0 ? ` · ${copy.dueBadge.replace('{n}', String(opt.due))}` : ''} ▶
                      </Text>
                    ))}
                  </View>
                </View>
              ))}
            </>
          ) : null}
        </View>
      ) : null}

      {/* 课堂常驻入口（2026-12-10）：此前只在「空题库」与「选中知识点」两种状态出现，
          用户一旦有题、又没选知识点，整页就找不到课堂（实测 113 题时为 0 个入口）。
          放在开始练习之后：它回答的是「练完了想听课怎么办」，不抢主 CTA。
          选了知识点时由下面那张带 tag 的卡片接管，避免两张重复。 */}
      {questions.length > 0 && !tag ? (
        <View
          className={styles.classroom}
          onClick={() => void goClassroom()}
          {...pressableProps(t('qb.classroomCta'))}
        >
          <Text className={styles.classroomTitle}>{t('qb.classroomCta')} →</Text>
          <Text className={styles.classroomDesc}>{t('qb.classroomHint')}</Text>
        </View>
      ) : null}

      {systems.length > 0 ? (
        <View className={styles.chips}>
          <Text className={!system ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => changeSystem(null)}>
            {t('qb.allSystems')}
          </Text>
          {systems.map((s) => (
            <Text key={s} className={s === system ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => changeSystem(s)}>
              {t(`qb.system.${s}`)}
            </Text>
          ))}
        </View>
      ) : null}

      {system && subjects.length > 0 ? (
        <View className={styles.chips}>
          <Text className={!subject ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => changeSubject(null)}>
            {t('qb.allSubjects')}
          </Text>
          {subjects.map((s) => (
            <Text key={s} className={s === subject ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => changeSubject(s)}>
              {s}
            </Text>
          ))}
        </View>
      ) : null}

      {/* 知识点（2026-12-03）：默认折叠 —— 一个学科下能有十几个 tag，
          全部摊开会把「开始练习」和题目列表一起挤出首屏。
          展开后每个知识点带掌握度（练过几道 / 总共几道 + 阶梯标签）。 */}
      {system && subject && tags.length > 0 ? (
        <View className={styles.tagBlock}>
          <View className={styles.tagToggle} onClick={() => setTagOpen((v) => !v)}>
            <Text className={styles.tagToggleText}>
              {tag
                ? `${copy.byTag}：${tag}`
                : `${copy.byTag}（${tags.length}）`}
            </Text>
            <Text className={styles.tagToggleIcon}>{tagOpen ? '▾' : '▸'}</Text>
          </View>
          {tagOpen ? (
            <View className={styles.chips}>
              <Text
                className={!tag ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                onClick={() => setTag(null)}
              >
                {copy.allTags}
              </Text>
              {tags.map((tg) => {
                const m = mastery.get(tg);
                const lv = m ? m.level : 'untouched';
                return (
                  <Text
                    key={tg}
                    className={tg === tag ? `${styles.chip} ${styles.chipActive}` : styles.chip}
                    onClick={() => setTag(tg)}
                  >
                    {tg}
                    {m ? ` · ${m.attempted}/${m.total}` : ''}
                    <Text className={classnames(styles.masteryTag, styles[`mastery_${lv}`])}>
                      {MASTERY_TEXT[runtimeIsEn() ? 'en' : 'zh'][lv]}
                    </Text>
                  </Text>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}

      {view.status === 'ready' && filtered.length > 0 ? (
        <Text className={styles.count}>{t('qb.count', { n: filtered.length })}</Text>
      ) : null}

      {/* 选中知识点时给「补课」出口（2026-12-03）
          不加这句的话：用户看到「函数与导数 0/1 未练」，点进去只有一道题，
          练完还是不会 —— 定位到薄弱却没有下一步，闭环是断的。
          为什么只在选中知识点时出现：学科级的「去上课」太泛，指不到具体内容，
          与其给一个空泛入口，不如在定位到具体知识点时再给。
          为什么还要求 filtered.length > 0：题库为空时 renderBody 的空态里已有一张课堂卡，
          两张几乎一样的卡片会并排出现（2026-12-03 实测踩到）。 */}
      {tag && filtered.length > 0 ? (
        <View
          className={styles.classroom}
          onClick={() => void goClassroom()}
          {...pressableProps(`${t('qb.classroomCta')}：${tag}`)}
        >
          <Text className={styles.classroomTitle}>{t('qb.classroomCta')} →</Text>
          <Text className={styles.classroomDesc}>
            {tag} · {t('qb.classroomHint')}
          </Text>
        </View>
      ) : null}

      {renderBody()}
      </>
      ) : tab === 'papers' ? (
        <>
          {/* 真题卷视图口径（法务边界，别删）：只索引考卷结构，不存卷面正文；
              原卷/评分标准跳第三方站点，模拟卷的题来自本地题库、不是原卷真题。 */}
          <Text className={styles.viewNote}>{t('qb.papersBoundary')}</Text>
          <PaperLibrary
            showHeader={false}
            onStartMock={({ binding, title, tags: paperTags, board, level }) =>
              startMockExam(
                { title, examSystem: binding.examSystem, subject: binding.subject, tags: paperTags, board, level },
                t('mock.startFailed')
              )
            }
            onStartPaper={({ title, qp, ms, examSystem, subject: paperSubject, board, level }) =>
              startMockExam(
                { title, examSystem: examSystem as ExamSystem, subject: paperSubject, tags: [], paperQp: qp, paperMs: ms, board, level },
                t('mock.startFailed')
              )
            }
          />
        </>
      ) : tab === 'mistakes' ? (
        <>
          {mistakesView.status === 'ready' && mistakeItems.length > 0 ? (
            <Text className={styles.count}>{t('qb.count', { n: shownMistakes.length })}</Text>
          ) : null}
          {renderMistakeTags()}
          {renderMistakesBody()}
        </>
      ) : tab === 'import' ? (
        <QuestionBankImportView onImported={load} />
      ) : (
        <>
          {/* 自适应练习抬头：进度 + 这一题为什么给你（照实显示，不做营销）。
              没在练习时（adaptive 为 null）整块不渲染 ⇒ 单题答题行为与改前一致。 */}
          {adaptive ? (
            <View className={styles.sessionBar}>
              <View className={styles.sessionHead}>
                <Text className={styles.sessionTitle}>
                  {copy.sessionTitle.replace('{subject}', adaptive.subject)}
                </Text>
                <Text
                  className={styles.headerAction}
                  onClick={backFromAnswer}
                  {...pressableProps(copy.sessionBack)}
                >
                  {copy.sessionBack}
                </Text>
              </View>
              <Text className={styles.sessionMeta}>
                {copy.sessionProgress
                  .replace('{done}', String(adaptive.served.length))
                  .replace('{total}', String(adaptivePoolSize))
                  .replace('{streak}', String(adaptive.streak))}
              </Text>
              {adaptivePlan ? (
                <Text className={styles.sessionReason}>
                  {copy.sessionReason.replace('{reason}', reasonText[adaptivePlan.reason])}
                </Text>
              ) : null}
              {adaptivePlan && adaptivePlan.downgrades.length > 0 ? (
                <Text className={styles.sessionWarn}>{downgradeText[adaptivePlan.downgrades[0]]}</Text>
              ) : null}
            </View>
          ) : null}
          {adaptiveDone ? (
            <View className={styles.state}>
              <Text className={styles.stateIcon}>✅</Text>
              <Text className={styles.stateTitle}>{copy.sessionDone}</Text>
              <Text className={styles.stateDesc}>
                {copy.sessionDoneHint.replace('{total}', String(adaptivePoolSize))}
              </Text>
              <View className={styles.actions}>
                <View
                  className={styles.secondaryBtn}
                  onClick={restartAdaptive}
                  {...pressableProps(copy.sessionAgain)}
                >
                  <Text>{copy.sessionAgain}</Text>
                </View>
                <View
                  className={styles.primaryBtn}
                  onClick={backFromAnswer}
                  {...pressableProps(t('qb.backToList'))}
                >
                  <Text className={styles.primaryText}>{t('qb.backToList')}</Text>
                </View>
              </View>
            </View>
          ) : (
            <QuestionBankAnswerView
              id={answerId}
              onBack={backFromAnswer}
              onNext={adaptive ? advanceAdaptive : undefined}
              nextLabel={copy.nextQuestion}
            />
          )}
        </>
      )}
    </View>
  );
}
