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
  /** 知识点筛选（2026-12-03）：折叠入口与「全部」 */
  byTag: string;
  allTags: string;
}> = {
  zh: {
    deleteTitle: '删除这道题？',
    deleteBody: '删除后这道题会从本机题库移除，无法恢复（已产生的答题记录仍会保留）。',
    deleted: '已删除',
    byTag: '按知识点',
    allTags: '全部知识点'
  },
  en: {
    deleteTitle: 'Delete this question?',
    deleteBody: 'It will be removed from your local question bank and cannot be restored (answer history is kept).',
    deleted: 'Deleted',
    byTag: 'By topic',
    allTags: 'All topics'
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
  // 题库 / 真题库 两个 tab：历年真题库已并入本页（原先是独立页 pages/papers）
  const [tab, setTab] = useState<'mine' | 'papers'>('mine');
  const copy = QB_PAGE_TEXT[runtimeIsEn() ? 'en' : 'zh'];

  /* 从模考报告跳进来时带筛选（2026-12-03）。
     参数只做**首次**初始化，之后用户自己的点击不被覆盖（ref 锁，不要用 effect 依赖去追）。
     一律校验：system 必须在 EXAM_SYSTEMS 里；subject 必须和 system 成对（闭集 key 不扁平化），
     所以只给 subject 不给 system 时，按「没传」处理而不是硬塞一个空体系。 */
  const router = useRouter();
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
      ) : (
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
      )}
    </View>
  );
}
