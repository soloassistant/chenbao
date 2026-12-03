/**
 * pages/questionBank —— 题库列表（接入批次 2/5）。
 *
 * 三态是**三种不同的现实**，不许合并：
 *   · loading：正在读本机题库；
 *   · error  ：读不出来（存储损坏 / 版本不支持）—— 给重试，**绝不渲染成「题库 0 题」**；
 *   · ready  ：读出来了；再分「题库为空」与「筛选没命中」两种空态。
 * 筛选走 `questionBankQuery`：学科始终与体系成对使用（闭集 key 不扁平化）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { runtimeIsEn } from '@/utils/langRuntime';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { ExamSystem, Question } from '@/types/questionBank';
import { filterQuestions, examSystemsOf, loadQuestionBank, subjectsOf } from '@/data/questionBankQuery';
import { createQuestionBankRepo } from '@/data/questionBankRepo';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { SEED_QUESTIONS } from '@/data/questionBankSeed';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import PaperLibrary from '@/components/PaperLibrary';
import { startMockExam } from '@/utils/mockExamNav';
import styles from './shared.module.scss';

type ViewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; questions: Question[] };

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
  /** 管理模式（2026-12-03）：删除不再是每张卡常驻的红字 —— 113 张卡就是 113 处误触点 */
  manage: string;
  done: string;
  manageNote: string;
  seedTitle: string;
  seedBody: (n: number) => string;
  seedConfirm: string;
  removeSeeds: (n: number) => string;
  removeSeedsTitle: string;
  removeSeedsBody: (n: number) => string;
  removedSeeds: (n: number) => string;
}> = {
  zh: {
    deleteTitle: '删除这道题？',
    deleteBody: '删除后这道题会从本机题库移除，无法恢复（已产生的答题记录仍会保留）。',
    deleted: '已删除',
    manage: '管理',
    done: '完成',
    manageNote: '管理模式下每道题右侧才出现「删除」；平时不显示，避免误触。',
    seedTitle: '载入内置示例题？',
    seedBody: (n) =>
      `将向本机题库写入 ${n} 道示例题（自编，不来自真题）。写入后可以逐题删除，也可以用「移除示例题」一次清掉。`,
    seedConfirm: '载入',
    removeSeeds: (n) => `移除 ${n} 道示例题`,
    removeSeedsTitle: '移除全部示例题？',
    removeSeedsBody: (n) => `将从本机题库删除 ${n} 道内置示例题；你自己导入或录入的题目不受影响。`,
    removedSeeds: (n) => `已移除 ${n} 道`
  },
  en: {
    deleteTitle: 'Delete this question?',
    deleteBody: 'It will be removed from your local question bank and cannot be restored (answer history is kept).',
    deleted: 'Deleted',
    manage: 'Manage',
    done: 'Done',
    manageNote: 'Delete only shows in manage mode — it stays hidden the rest of the time to avoid mistaps.',
    seedTitle: 'Load the built-in samples?',
    seedBody: (n) =>
      `This writes ${n} sample questions (written by us, not past-paper items) into your local bank. You can delete them one by one, or clear them all with “Remove samples”.`,
    seedConfirm: 'Load',
    removeSeeds: (n) => `Remove ${n} samples`,
    removeSeedsTitle: 'Remove all samples?',
    removeSeedsBody: (n) => `This deletes ${n} built-in sample questions; your own imported questions are untouched.`,
    removedSeeds: (n) => `Removed ${n}`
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
  // 题库 / 真题库 两个 tab：历年真题库已并入本页（原先是独立页 pages/papers）
  const [tab, setTab] = useState<'mine' | 'papers'>('mine');
  /** 管理模式（2026-12-03）：删除按钮只在管理态出现，平时不显示 */
  const [manage, setManage] = useState(false);
  /* 界面语言读运行时单点；本页不订阅语言 store（见 removeQuestion 里的 M66b 说明），
     只用它取页内字典 */
  const copy = QB_PAGE_TEXT[runtimeIsEn() ? 'en' : 'zh'];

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

  const openQuestion = (q: Question) => {
    Taro.navigateTo({ url: `/pages/questionBankAnswer/index?id=${q.id}` }).catch((err) =>
      console.warn('[QuestionBank] navigate failed:', err)
    );
  };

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
     * copy 在组件级取，这里只用于删除确认框的文案，不碰题目正文。 */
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

  /**
   * 载入内置示例题：逐题 add，已存在（同 id）跳过；失败只说失败，不假装成功。
   *
   * ★ 2026-12-03：改前点了就写、没有任何确认 —— 空态按钮又正好是主 CTA，
   *   用户「试一下」的代价是题库被灌进 113 道陌生题目，而且只能逐题删。
   *   现在先确认；批量撤销由 removeSeeds 承担。
   */
  const seed = () => {
    void Taro.showModal({
      title: copy.seedTitle,
      content: copy.seedBody(SEED_QUESTIONS.length),
      confirmText: copy.seedConfirm,
      cancelText: t('common.cancel')
    })
      .then((res) => {
        if (!res || !res.confirm) return;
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
      })
      .catch((err) => console.warn('[QuestionBank] seed confirm failed:', err));
  };

  /** 题库里现存的示例题（按 SEED_QUESTIONS 的 id 判定，用户自己导入的同名题不受影响） */
  const seedIds = useMemo(() => new Set(SEED_QUESTIONS.map((q) => q.id)), []);
  const seedCount = useMemo(
    () => questions.filter((q) => seedIds.has(q.id)).length,
    [questions, seedIds]
  );

  /** 一次移除全部示例题（2026-12-03）：填了 113 道之后必须给一条批量退路 */
  const removeSeeds = () => {
    void Taro.showModal({
      title: copy.removeSeedsTitle,
      content: copy.removeSeedsBody(seedCount),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel')
    })
      .then((res) => {
        if (!res || !res.confirm) return;
        try {
          const repo = createQuestionBankRepo(appStorage());
          let removed = 0;
          for (const q of questions) {
            if (!seedIds.has(q.id)) continue;
            if (repo.remove(q.id)) removed += 1;
          }
          Taro.showToast({ title: copy.removedSeeds(removed), icon: 'none' });
          /* 清空后自动退出管理态：此时没有任何题可删，留在管理态只剩一句无意义的说明 */
          setManage(false);
          load();
        } catch (err) {
          console.error('[QuestionBank] remove seeds failed:', err);
          Taro.showToast({ title: t('common.writeFailed'), icon: 'none' });
        }
      })
      .catch((err) => console.warn('[QuestionBank] remove seeds confirm failed:', err));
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
    Taro.navigateTo({ url: `/pages/questionBankAnswer/index?id=${picked.id}` }).catch((err) =>
      console.warn('[QuestionBank] navigate failed:', err)
    );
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
          {/* 删除入口只在管理态出现（2026-12-03）：113 道题 = 113 处常驻红字，
              既是视觉噪音，也是误触点。管理态由计数行的「管理」进入。 */}
          {manage ? (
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
          ) : null}
        </View>
      </View>
    ));
  };

  const headerLink = (url: string, label: string) => (
    <Text
      className={styles.headerAction}
      onClick={() => Taro.navigateTo({ url }).catch((err) => console.warn('[QuestionBank] navigate failed:', err))}
    >
      {label}
    </Text>
  );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('qb.title')}</Text>
        <View className={styles.headerLinks}>
          {headerLink('/pages/questionBankImport/index', t('qb.openImport'))}
          {headerLink('/pages/questionBankMistakes/index', t('qb.openMistakes'))}
        </View>
      </View>

      {/* 题库 / 真题库：真题库并入本页，原独立页保留为薄壳（同一组件，不会分叉） */}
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
        <View className={styles.listToolbar}>
          <Text className={styles.count}>{t('qb.count', { n: filtered.length })}</Text>
          <Text
            className={styles.headerAction}
            onClick={() => setManage((v) => !v)}
            {...pressableProps(manage ? copy.done : copy.manage)}
          >
            {manage ? copy.done : copy.manage}
          </Text>
        </View>
      ) : null}

      {/* 管理态：说明 + 批量移除示例题（2026-12-03）。
          示例题只能逐题删的话，误点一次「载入示例题」就要点 113 次才能收拾干净。 */}
      {manage && view.status === 'ready' && questions.length > 0 ? (
        <>
          <Text className={styles.manageNote}>{copy.manageNote}</Text>
          {seedCount > 0 ? (
            <Text
              className={styles.dangerLink}
              onClick={removeSeeds}
              {...pressableProps(copy.removeSeeds(seedCount))}
            >
              {copy.removeSeeds(seedCount)}
            </Text>
          ) : null}
        </>
      ) : null}

      {renderBody()}
      </>
      ) : (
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
      )}
    </View>
  );
}
