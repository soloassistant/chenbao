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
import { filterQuestions, examSystemsOf, loadQuestionBank, subjectsOf } from '@/data/questionBankQuery';
import { createQuestionBankRepo } from '@/data/questionBankRepo';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import type { ProgressEntry } from '@/data/questionBankProgress';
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
}> = {
  zh: {
    deleteTitle: '删除这道题？',
    deleteBody: '删除后这道题会从本机题库移除，无法恢复（已产生的答题记录仍会保留）。',
    deleted: '已删除'
  },
  en: {
    deleteTitle: 'Delete this question?',
    deleteBody: 'It will be removed from your local question bank and cannot be restored (answer history is kept).',
    deleted: 'Deleted'
  }
};

export default function QuestionBankPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [view, setView] = useState<ViewState>({ status: 'loading' });
  const [system, setSystem] = useState<ExamSystem | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  const [keyword, setKeyword] = useState('');
  // 题库 / 真题库 / 错题本 / 导入 四段：后三者已并入本页（原独立页 papers / questionBankMistakes / questionBankImport）
  // v4 IA：旧路由降为转发壳，重定向到 ?view=papers / ?view=mistakes / ?view=import ⇒ 这里按 view 落到对应段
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
  const [answerId, setAnswerId] = useState(router.params?.id || '');
  /** 答题视图的来源段：redoMistake 传 mistakes，缺省回题库；直接带 from 路由也认 */
  const [answerFrom, setAnswerFrom] = useState<AnswerFrom>(
    router.params?.from === 'mistakes' ? 'mistakes' : 'mine'
  );
  /** 进入答题前列表的滚动位置（返回时还原） */
  const listScrollTop = useRef(0);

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
    try {
      void Taro.pageScrollTo({ scrollTop: listScrollTop.current, duration: 0 });
    } catch {
      /* 还原失败不影响返回 */
    }
  }, [answerFrom]);

  const redoMistake = (id: string) => enterAnswer(id, 'mistakes');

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
    if (mistakesView.items.length === 0) {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>✅</Text>
          <Text className={styles.stateTitle}>{t('qb.mistakesEmpty')}</Text>
          <Text className={styles.stateDesc}>{t('qb.mistakesEmptyHint')}</Text>
        </View>
      );
    }
    return mistakesView.items.map(({ entry, question }) => (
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

  const questions = view.status === 'ready' ? view.questions : NO_QUESTIONS;
  const systems = useMemo(() => examSystemsOf(questions), [questions]);
  const subjects = useMemo(() => (system ? subjectsOf(questions, system) : []), [questions, system]);
  const filtered = useMemo(
    () => filterQuestions(questions, { examSystem: system, subject, keyword }),
    [questions, system, subject, keyword]
  );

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
    const copy = QB_PAGE_TEXT[runtimeIsEn() ? 'en' : 'zh'];
    void Taro.showModal({
      title: copy.deleteTitle,
      content: copy.deleteBody,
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
          Taro.showToast({ title: copy.deleted, icon: 'none' });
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

  const goClassroom = () => {
      const res = openClassroom();
      if (res === 'unsupported') Taro.showToast({ title: t('partner.classroomUnsupported'), icon: 'none', duration: 3000 });
      if (res === 'failed') Taro.showToast({ title: t('partner.classroomOpenFail'), icon: 'none' });
    };

  const changeSystem = (next: ExamSystem | null) => {
    setSystem(next);
    setSubject(null);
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

      {/* 题库 / 真题库 / 错题本 / 导入：后三者并入本页，旧独立页保留为转发壳（同一实现，不会分叉） */}
      <View className={styles.chips}>
        <Text
          className={tab === 'mine' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          onClick={() => setTab('mine')}
          {...pressableProps(t('qb.tabMine'))}
        >
          {t('qb.tabMine')}
        </Text>
        <Text
          className={tab === 'papers' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          onClick={() => setTab('papers')}
          {...pressableProps(t('qb.tabPapers'))}
        >
          {t('qb.tabPapers')}
        </Text>
        <Text
          className={tab === 'mistakes' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          onClick={() => setTab('mistakes')}
          {...pressableProps(t('qb.mistakesTitle'))}
        >
          {t('qb.mistakesTitle')}
        </Text>
        <Text
          className={tab === 'import' ? `${styles.chip} ${styles.chipActive}` : styles.chip}
          onClick={() => setTab('import')}
          {...pressableProps(t('qb.openImport'))}
        >
          {t('qb.openImport')}
        </Text>
      </View>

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
          <Text className={!subject ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => setSubject(null)}>
            {t('qb.allSubjects')}
          </Text>
          {subjects.map((s) => (
            <Text key={s} className={s === subject ? `${styles.chip} ${styles.chipActive}` : styles.chip} onClick={() => setSubject(s)}>
              {s}
            </Text>
          ))}
        </View>
      ) : null}

      {view.status === 'ready' && filtered.length > 0 ? (
        <Text className={styles.count}>{t('qb.count', { n: filtered.length })}</Text>
      ) : null}

      {renderBody()}
      </>
      ) : tab === 'papers' ? (
        <PaperLibrary
          showHeader={false}
          onStartMock={({ binding, title, tags, board, level }) =>
            startMockExam(
              { title, examSystem: binding.examSystem, subject: binding.subject, tags, board, level },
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
      ) : tab === 'mistakes' ? (
        <>
          {mistakesView.status === 'ready' && mistakesView.items.length > 0 ? (
            <Text className={styles.count}>{t('qb.count', { n: mistakesView.items.length })}</Text>
          ) : null}
          {renderMistakesBody()}
        </>
      ) : tab === 'import' ? (
        <QuestionBankImportView onImported={load} />
      ) : (
        <QuestionBankAnswerView id={answerId} onBack={backFromAnswer} />
      )}
    </View>
  );
}
