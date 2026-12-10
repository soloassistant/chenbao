import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useSyncRefresh } from '@/hooks/useSyncRefresh';
import classnames from 'classnames';
import {
  LEARN_LANGS,
  LearnLangId,
  LearnCourse,
  LearnModuleId,
  learnLevelName,
  learnCourseTitle,
  learnCourseTheme
} from '@/data/learn';
import {
  getLangStats,
  getStreak,
  isTodayCheckedIn,
  getCourseProgress,
  setActiveLang,
  readLearnStore,
  getRecommendedPath,
  settleStreakOnOpen,
  getFreezeCards,
  canMakeup,
  makeupMissed,
  getDailyWordQueue,
  getLangWordStats,
  getLearnTrack,
  setLearnTrack,
  getTotalXp,
  getLangTextbooks,
  getActiveTextbookId,
  setActiveTextbook,
  getLangWordBooks,
  getActiveWordBookId,
  setActiveWordBook,
  getWordBookStats,
  getModuleProgress,
  getModuleCourseStates,
  safeQuestionBankStats,
  buildMockExamEntry,
  learnText,
  type LearnTextPack,
  type LearnStore,
  type LearnTrack
} from '@/utils/learn';
import { useT, useLanguageStore } from '@/store/language';
import { pressableProps } from '@/utils/a11y';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { appStorage } from '@/utils/appStorage';
import { readPracticeLog, summarize } from '@/data/practiceLog';
import { loadQuestionBank } from '@/data/questionBankQuery';
import type { Question } from '@/types/questionBank';
import LearnSources from '@/components/LearnSources';
import { StudyArea } from './StudyArea';
import { studyText } from './studyText';
import styles from './index.module.scss';

/** 模拟考路由（flow-links 的可达性靠这个真实字面量，不靠注释） */
const MOCK_EXAM_ROUTE = '/pages/mockExam/index';

/**
 * 教材内的五个能力模块（★ 2026-12-02）。
 *
 * 为什么模块与教材是两个维度：教材决定「学哪套材料」，模块决定「用哪种能力练」。
 * 例如「会话进阶」这套教材，语法可以单独练、写作也可以单独练 —— 两者正交。
 * labelKey 走全局 i18n；icon 是纯装饰（emoji）。
 */
const MODULE_TABS: { id: LearnModuleId; icon: string; labelKey: keyof LearnTextPack }[] = [
  { id: 'grammar', icon: '✏️', labelKey: 'moduleGrammar' },
  { id: 'words', icon: '🃏', labelKey: 'moduleWords' },
  { id: 'writing', icon: '✍️', labelKey: 'moduleWriting' },
  { id: 'listening', icon: '🎧', labelKey: 'moduleListening' },
  { id: 'speaking', icon: '🗣', labelKey: 'moduleSpeaking' }
];

/** 在若干教材里按 courseId 找课（courseId 全局唯一 ⇒ 跨教材找也唯一） */
function findCourseInTextbooks(books: { id: string; levels: { courses: LearnCourse[] }[] }[], courseId: string): LearnCourse | null {
  for (const b of books) {
    for (const lv of b.levels) {
      const c = lv.courses.find((it) => it.id === courseId);
      if (c) return c;
    }
  }
  return null;
}

/**
 * 学习主页（2026-11-27 重构）：分成**语言学习**与**学科学习**两条赛道。
 *
 * 为什么重构成两条赛道（用户诉求）：原先这页是纯语言学习（语桥课程 + 单词），
 * 学科资源（题库 / A Level 真题 / 社区）散在页面底部，两类学习互相稀释，
 * 用户进来分不清"我是来背单词的还是来做题的"。
 *
 * 语言学习（多邻国 + 百词斩的组合）：
 *  · 今日任务（新词 / 复习 / 打卡 / XP）+ 多邻国式关卡路径（锁定-可学-完成）
 *  · 单词记忆走百词斩式四档评分 + 间隔重复（在 pages/learnWords）
 * 学科学习：把已有的题库 / 错题本 / A Level 真题 / 模拟考 / 社区聚成入口，
 * 并如实显示题库练习进度（已练、正确率、错题）。
 *
 * 两条赛道的进度**互不干扰**：语言赛道记 learnStore，学科赛道记题库自己的进度。
 */
function LearnPage() {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang);
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();
  // 深色卡片上 accent 对比度不够（实测 2.87–3.17:1），文字用 accentDark；边框/底色仍用 accent
  const accentText = (l: { accent: string; accentDark?: string }) =>
    resolved === 'dark' ? l.accentDark || l.accent : l.accent;
  const [langId, setLangId] = useState<LearnLangId>(() => readLearnStore().activeLang || 'en');
  // 只需 setStore 触发重渲染（渲染数据走 getLangStats/getCourseProgress 直读工具层）；store 值本身不使用
  const [, setStore] = useState<LearnStore>(() => readLearnStore());
  const [track, setTrack] = useState<LearnTrack>(() => getLearnTrack());
  /** 学科区刷新令牌：父级 useDidShow / 同步回写时递增，StudyArea 据此重读题库与进度 */
  const [subjectRefresh, setSubjectRefresh] = useState(0);
  /** 学科区当前屏：hub / subject / session / result。非 hub 时收起本页赛道与总览，避免双标题 */
  const [studyView, setStudyView] = useState<'hub' | 'subject' | 'session' | 'result'>('hub');
  const subjectFocused = track === 'subject' && studyView !== 'hub';
  const [streak, setStreak] = useState(0);
  const [checkedIn, setCheckedIn] = useState(false);
  const [freezeCards, setFreezeCards] = useState(0);
  const [xp, setXp] = useState(0);
  const [makeup, setMakeup] = useState<{ ok: boolean; date: string | null; reason: string }>({
    ok: false,
    date: null,
    reason: 'none'
  });
  const [ruleOpen, setRuleOpen] = useState(false);
  // ★ 2026-12-02 教材维度：当前选中的教材（每语种各存一份，见 utils/learn.ts）
  const [textbookId, setTextbookId] = useState<string>(() =>
    getActiveTextbookId((readLearnStore().activeLang || 'en') as LearnLangId)
  );
  // ★ 2026-12-02 模块维度：教材内的能力模块（语法 / 单词 / 写作 / 听力 / 口语）
  const [moduleId, setModuleId] = useState<LearnModuleId>('words');
  // ★ 2026-12-02 单词书维度：当前选中的单词书（每语种各存一份）
  const [wordBookId, setWordBookId] = useState<string>(() =>
    getActiveWordBookId((readLearnStore().activeLang || 'en') as LearnLangId)
  );

  const refresh = () => {
    setSubjectRefresh((n) => n + 1);
    setStore(readLearnStore());
    setStreak(getStreak());
    setCheckedIn(isTodayCheckedIn());
    setFreezeCards(getFreezeCards());
    setMakeup(canMakeup());
    setXp(getTotalXp());
  };

  useEffect(refresh, []);

  // 从课程页/词汇页返回后刷新进度；同时做惰性结算（补算漏打卡 + 发冻结卡，PRD Q5）
  useDidShow(() => {
    const settled = settleStreakOnOpen();
    if (settled.frozenDates.length > 0) {
      Taro.showToast({ title: t('learn.freezeUsed'), icon: 'none', duration: 2500 });
    } else if (settled.grantedCards > 0) {
      Taro.showToast({ title: t('learn.freezeGain'), icon: 'none', duration: 2500 });
    }
    refresh();
  });

  // 另一台设备的打卡/进度/成就 → 本页重读（refresh 只重算展示数据，不碰路由与弹层）
  useSyncRefresh(['learnStore', 'learnAchievements', 'learnNickname'], refresh);

  /** 补签最近漏打卡日（每月 1 次） */
  const handleMakeup = () => {
    if (!makeup.ok) {
      Taro.showToast({ title: t('learn.makeupExhausted'), icon: 'none' });
      return;
    }
    const res = makeupMissed();
    if (res.ok) {
      Taro.showToast({ title: t('learn.makeupToast', { n: res.streak }), icon: 'success' });
      refresh();
    }
  };

  const lang = LEARN_LANGS.find((l) => l.id === langId) || LEARN_LANGS[0];
  // ★ 2026-12-02：教材列表与当前教材（进度统计按教材分开）
  const textbooks = getLangTextbooks(langId);
  const textbook = textbooks.find((b) => b.id === textbookId) || textbooks[0] || null;
  // ★ 2026-12-02 单词书维度：单词书与教材**互不决定**（教材管课，单词书管背词）
  const wordBooks = getLangWordBooks(langId);
  const activeWordBook = wordBooks.find((b) => b.id === wordBookId) || wordBooks[0] || null;
  const stats = getLangStats(langId, textbook?.id);
  // ★ 2026-12-02 模块维度：模块级进度 + 逐课状态（让模块 Tab 真正驱动界面）
  const moduleProgress = getModuleProgress(langId, textbook?.id);
  const moduleStates = useMemo(
    () => getModuleCourseStates(langId, textbook?.id, moduleId),
    [langId, textbook?.id, moduleId, readLearnStore().drill, readLearnStore().progress]
  );
  const activeModule = moduleProgress[moduleId];
  // 个性化学习路径：随进度/打卡状态实时刷新（★ 文案按界面语言出，2026-11-29 P1-7）
  const path = getRecommendedPath(langId, uiLang, textbook?.id);
  const recBadgeLabel: Record<string, string> = {
    continue: t('learn.recContinue'),
    next: t('learn.recNext'),
    review: t('learn.recReview')
  };

  const handleLangChange = (id: LearnLangId) => {
    setLangId(id);
    setActiveLang(id);
    // ★ 2026-12-02：教材是**每语种各存一份**的偏好 ⇒ 切语种要切到那个语种自己的教材
    // （否则会出现"英语会话进阶 / 日语基础入门"串台）。
    // 单词书同理（英语背高频常用 / 日语背核心基础 互不影响）。
    setTextbookId(getActiveTextbookId(id));
    setWordBookId(getActiveWordBookId(id));
  };

  /** 切换单词书（写盘 + 立即生效，背词页与单词模块进度都跟着换） */
  const handleWordBookChange = (id: string) => {
    if (!setActiveWordBook(langId, id)) return;
    setWordBookId(id);
    refresh();
  };

  /** 切换教材（写盘 + 立即生效，进度/路径/关卡都跟着换） */
  const handleTextbookChange = (id: string) => {
    if (!setActiveTextbook(langId, id)) return;
    setTextbookId(id);
  };

  const handleTrackChange = (next: LearnTrack) => {
    setStudyView('hub');
    setTrack(next);
    setLearnTrack(next);
  };

  const openCourse = (course: LearnCourse) => {
    // ★ 2026-12-02：带上当前模块（?module=）⇒ 课程页直接打开对应能力的练习
    Taro.navigateTo({ url: `/pages/learnDetail/index?courseId=${course.id}&module=${moduleId}` }).catch(
      (err) => console.warn('[LearnPage] navigate failed:', err)
    );
  };

  /**
   * 「开始练该模块」：找到这个模块**还没练过**的第一门课，直接进去做这个模块。
   * 单词模块走词汇页（每日队列），其余模块进课程页并打开对应练习。
   */
  const startModule = () => {
    if (moduleId === 'words') {
      openWords();
      return;
    }
    const next = moduleStates.find((st) => !st.done);
    if (!next) {
      Taro.showToast({ title: learnText(uiLang, 'moduleNotStarted'), icon: 'none', duration: 2500 });
      return;
    }
    const course = findCourseInTextbooks(textbooks, next.courseId);
    if (course) openCourse(course);
  };

  /** 推荐路径步骤点击：按 courseId 找到课程后跳转（跨教材找：courseId 全局唯一） */
  const openCourseById = (courseId: string) => {
    for (const b of textbooks) {
      for (const l of b.levels) {
        const c = l.courses.find((it) => it.id === courseId);
        if (c) {
          openCourse(c);
          return;
        }
      }
    }
  };

  /**
   * 多邻国式关卡路径：由 level（单元）+ course（关卡）派生，**不复制数据**。
   * 解锁规则：上一关完成才开下一关；第一关永远可学（否则新用户进来全是锁）。
   */
  const pathNodes = useMemo(() => {
    const nodes: {
      key: string;
      levelName: string;
      course: LearnCourse;
      learned: number;
      state: 'done' | 'current' | 'locked';
      /** 选中模块口径的进度（0-100） */
      modulePercent: number;
      /** 选中模块的最高分（没练过 = null） */
      moduleScore: number | null;
    }[] = [];
    let unlocked = true;
    // ★ 2026-12-02：关卡路径只列**当前教材**的课（换教材 ⇒ 换一整套关卡）
    // ★ 2026-12-02 模块维度：完成状态按**选中模块**算
    //   单词模块 = 该课单词全部掌握；其余模块 = 该模块已练过（有成绩记录）
    //   ⇒ 切模块会切出不同的进度与上锁情况（模块真的在驱动界面）。
    const stateByCourse = new Map(moduleStates.map((st) => [st.courseId, st]));
    for (const level of textbook ? textbook.levels : []) {
      for (const course of level.courses) {
        const learned = getCourseProgress(course.id).learned.length;
        const total = course.words.length;
        const st = stateByCourse.get(course.id);
        const done =
          moduleId === 'words' ? total > 0 && learned >= total : !!st && st.done;
        /**
         * ★ 已有进度但未完成的课不上锁。
         * 为什么要这条：新增前置课（日语 ja-a1-0 五十音）后，老用户原本在学的
         * ja-a1-1 会因为「前一关没完成」变成 locked，而 locked 节点点了没反应
         * —— 等于把用户正在学的课锁死，是回归不是新规则。
         */
        const hasProgress = learned > 0;
        const state: 'done' | 'current' | 'locked' = done
          ? 'done'
          : unlocked || hasProgress
            ? 'current'
            : 'locked';
        // ★ 2026-11-29 英文界面漏中文：级别名此前是中文常量（入门 A1 / 冲刺 B1 …），
        //   英文界面下整条学习路径露中文 ⇒ 按界面语言取 nameEn。
        nodes.push({
          key: course.id,
          levelName: learnLevelName(level, uiLang),
          course,
          learned,
          state,
          modulePercent: st ? st.percent : 0,
          moduleScore: st ? st.score : null
        });
        if (!done && !hasProgress) unlocked = false;
      }
    }
    return nodes;
  // ★ 2026-11-29：uiLang 进依赖 —— 切语言后级别名要跟着换（此前 deps 里没有它）。
  }, [langId, uiLang, textbook?.id, moduleId, moduleStates, readLearnStore().progress]);

  // 「接下来」跳转需要的参数（2026-11-28 独立复核发现：经组件跳转会丢参）：
  //   courseId —— 课程详情页按 ?courseId= 找课程，缺了就进「课程缺失」空页
  //   lang     —— 背单词页按 ?lang= 选语种，缺了就强制落英语
  // 取当前推荐路径里**下一个该学**的关卡（没有就退到第一个）。
  const flowCourseId = useMemo(() => {
    const next = pathNodes.find((n) => n.state === 'current') || pathNodes[0];
    return next ? next.course.id : '';
  }, [pathNodes]);
  
  // 今日词汇队列（新词 + 到期复习）
  const queue = getDailyWordQueue(langId);
  const wordStats = getLangWordStats(langId);

  // 学科侧：题库练习进度（本地题库自己的进度，不并入语言赛道）
  // ★ 2026-11-29 审计 A-P0（学习页整页白屏）：改前这里是**裸调用**
  //   `createQuestionBankProgress(appStorage()).stats()`，而 stats() 在「数据损坏 / 版本≠1」
  //   时会抛异常（questionBankProgress.ts:50,53）⇒ 打开学习页即抛 ⇒ 整页白屏、无失败态。
  //   现在走 safeQuestionBankStats：读失败返回 0 + error，页面渲染失败态（与题库页口径对齐）。
  //   appStorage() 本身在没有可用存储时也会抛 ⇒ 一并兜住，绝不让渲染期抛错。
  const qb = (() => {
    try {
      return safeQuestionBankStats(appStorage());
    } catch (err) {
      return {
        stats: { answeredQuestions: 0, attempts: 0, correctRate: 0, wrongQuestions: 0 },
        error: err instanceof Error ? err.message : String(err)
      };
    }
  })();
  const qbStats = qb.stats;
  const qbError = qb.error;
  /* 练习热力图数据（2026-12-03）：与 qbStats 同款 —— 渲染期直读，切回本页即刷新。
     读不出来就给空对象：热力图是锦上添花，不该跟统计一起变失败态。
     ★ 2026-12-09：读的是「按天 × 题型」的完整日志（热力图只取其中的作答次数），
     分题型正确率与当天明细都从这一份数据算 —— 不再另读一份，避免两个口径打架。 */
  const practiceLog = (() => {
    try {
      return readPracticeLog(appStorage());
    } catch {
      return {};
    }
  })();
  /* summarize 是纯函数（data/practiceLog.ts）：样本门槛、趋势窗口、最低题型都在那里算，
     页面与组件都不许自己再算一套。 */
  const practiceSummary = summarize(practiceLog);

  const openWords = () => {
    Taro.navigateTo({ url: `/pages/learnWords/index?lang=${langId}` }).catch((err) =>
      console.warn('[LearnPage] learnWords navigate failed:', err)
    );
  };

  const openPage = (url: string) => {
    Taro.navigateTo({ url }).catch((err) => console.warn('[LearnPage] navigate failed:', err));
  };

  /**
   * 模拟考入口（★ 2026-11-29 审计 P1-4）。
   *
   * 改前是什么行为：`openPage('/pages/mockExam/index')` **不带任何 query** ⇒
   * 考试页取默认 `examSystem='alevel', subject='', tags=[]`
   * ⇒ buildMockExam 的 `q.subject === ''` 恒不匹配 ⇒ 返 null
   * ⇒ 用户点「模拟考」**必进「无法开考」错误页**。
   *
   * 改后：按本地题库里**真实存在**的一道客观题取体系/学科/考点，带 query 进去 ⇒ 能组出卷；
   * 本地题库一道客观题都没有（如实读不到 / 库是空的）⇒ 改跳题库页去导入或载入示例题，
   * 而不是把用户丢进一个必然报错的空卷。
   */
  const openMockExam = () => {
    let questions: Question[] = [];
    try {
      const res = loadQuestionBank(appStorage());
      if (res.status === 'ok') questions = res.questions;
    } catch (err) {
      console.warn('[LearnPage] mock exam entry read bank failed:', err);
    }
    const entry = buildMockExamEntry(questions);
    if (entry && entry.url.startsWith(MOCK_EXAM_ROUTE)) {
      openPage(entry.url);
      return;
    }
    Taro.showToast({ title: learnText(uiLang, 'mockExamNoBank'), icon: 'none', duration: 3000 });
    openPage('/pages/questionBank/index');
  };

  /**
   * 明确的返回入口：H5 的 TabRouter 不渲染原生导航栏，二级页没有返回键会走进死路。
   * 优先 navigateBack（保留来源页状态），栈里只剩本页时兜底 reLaunch 回晨报。
   */
  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => {
        Taro.reLaunch({ url: '/pages/briefing/index' });
      });
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      {!subjectFocused ? (
        <>
          <View className={styles.backButton} onClick={handleBack}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>

          {/* 两条赛道（2026-11-27）：语言学习 / 学科学习 —— 用户进来先选"我要干嘛" */}
          <View className={styles.trackBar}>
            <View
              className={classnames(styles.trackTab, track === 'language' && styles.trackTabActive)}
              onClick={() => handleTrackChange('language')}
            >
              <Text className={styles.trackIcon}>🅰️</Text>
              <Text className={styles.trackName}>{t('learn.trackLanguage')}</Text>
            </View>
            <View
              className={classnames(styles.trackTab, track === 'subject' && styles.trackTabActive)}
              onClick={() => handleTrackChange('subject')}
            >
              <Text className={styles.trackIcon}>📐</Text>
              <Text className={styles.trackName}>{t('learn.trackSubject')}</Text>
            </View>
          </View>
        </>
      ) : null}

      {track === 'language' ? (
        <>
          {/* 今日任务（多邻国式）：新词 / 复习 / 打卡 / XP —— 一眼看到"今天该做什么" */}
          <View className={styles.todayPanel}>
            <View className={styles.todayHead}>
              <Text className={styles.todayTitle}>{t('learn.todayTitle')}</Text>
              <Text className={styles.todayXp}>⚡ {xp} XP</Text>
            </View>
            <View className={styles.todayStats}>
              <View className={styles.todayStat}>
                <Text className={styles.todayNum}>{queue.newCount}</Text>
                <Text className={styles.todayLabel}>{t('learn.todayNew')}</Text>
              </View>
              <View className={styles.todayStat}>
                <Text className={styles.todayNum}>{queue.dueCount}</Text>
                <Text className={styles.todayLabel}>{t('learn.todayReview')}</Text>
              </View>
              <View className={styles.todayStat}>
                <Text className={styles.todayNum}>{streak}</Text>
                <Text className={styles.todayLabel}>{t('learn.streak')}</Text>
              </View>
            </View>
            <View
              className={classnames(styles.todayBtn, (queue.newCount + queue.dueCount) === 0 && styles.todayBtnDone)}
              onClick={openWords}
            >
              <Text className={styles.todayBtnText}>
                {(queue.newCount + queue.dueCount) === 0 ? t('learn.todayDone') : t('learn.todayStart')}
              </Text>
            </View>
          </View>

          {/* 语种切换 */}
          {/* ⚠️ 激活项用该语种自己的 accent 填底 + 白字（原因写在 .langTabActive 的注释里）。
              不要再往这里加 `color: l.accent`：内联色会盖掉 class 的白字，
              实测「英语」的蓝字压在自己的彩色底上只有 1.50:1。 */}
          <View className={styles.langBar}>
            {LEARN_LANGS.map((l) => (
              <View
                key={l.id}
                className={classnames(styles.langTab, l.id === langId && styles.langTabActive)}
                style={l.id === langId ? { background: l.accent, borderColor: l.accent } : undefined}
                onClick={() => handleLangChange(l.id)}
              >
                <Text className={styles.langDot} style={{ background: l.accent }} />
                <Text>{uiLang === 'en' ? l.nameEn : l.name}</Text>
              </View>
            ))}
          </View>

          {/* ★ 2026-12-02 教材选择器：同一语种下可切不同教材。
              教材是「学哪套材料」，与下面的模块（用哪种能力练）正交。
              切换教材后：进度统计 / 推荐路径 / 关卡路径 / 词汇队列都跟着换。 */}
          {textbooks.length > 1 ? (
            <View className={styles.textbookBlock}>
              <View className={styles.pathHead}>
                <Text className={styles.pathTitle}>{learnText(uiLang, 'textbookTitle')}</Text>
                <Text className={styles.pathHint}>{learnText(uiLang, 'textbookHint')}</Text>
              </View>
              <View className={styles.textbookRow}>
                {textbooks.map((b) => {
                  const active = textbook?.id === b.id;
                  return (
                    <View
                      key={b.id}
                      className={classnames(styles.textbookCard, active && styles.textbookCardActive)}
                      style={active ? { borderColor: lang.accent } : undefined}
                      onClick={() => handleTextbookChange(b.id)}
                    >
                      <Text
                        className={styles.textbookName}
                        style={active ? { color: accentText(lang) } : undefined}
                      >
                        {uiLang === 'en' ? b.nameEn : b.name}
                      </Text>
                      <Text className={styles.textbookDesc}>{uiLang === 'en' ? b.descEn : b.desc}</Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ) : null}

          {/* ★ 2026-12-02 模块 Tab：教材内的五个能力维度。
              选中的模块会带着进课程页（?module=），课程页据此打开对应练习。 */}
          {textbook ? (
            <View className={styles.moduleBar}>
              {textbook.modules.map((mid) => {
                const tab = MODULE_TABS.find((m) => m.id === mid);
                if (!tab) return null;
                const active = moduleId === mid;
                return (
                  <View
                    key={mid}
                    className={classnames(styles.moduleTab, active && styles.moduleTabActive)}
                    style={active ? { background: lang.accent, borderColor: lang.accent } : undefined}
                    onClick={() => setModuleId(mid)}
                  >
                    <Text className={styles.moduleTabIcon}>{tab.icon}</Text>
                    <Text className={styles.moduleTabLabel}>{learnText(uiLang, tab.labelKey)}</Text>
                    {/* ★ 2026-12-02：Tab 上直接显示该模块进度（选了就能看到练到哪） */}
                    <Text className={styles.moduleTabBadge}>
                      {mid === 'words'
                        ? `${moduleProgress[mid].learnedWords}/${moduleProgress[mid].totalWords}`
                        : `${moduleProgress[mid].doneCourses}/${moduleProgress[mid].totalCourses}`}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}

          {/* ★ 2026-12-02 模块进度面板：模块 Tab 的"选中反馈"。
              改前选完模块界面上毫无变化 ⇒ 看着像没生效。 */}
          {textbook ? (
            <View className={styles.modulePanel}>
              <View className={styles.modulePanelHead}>
                <Text className={styles.modulePanelTitle}>
                  {MODULE_TABS.find((m) => m.id === moduleId)?.icon}{' '}
                  {learnText(uiLang, MODULE_TABS.find((m) => m.id === moduleId)?.labelKey || 'moduleWords')}
                </Text>
                <Text className={styles.modulePanelStat}>
                  {moduleId === 'words'
                    ? `${activeModule.learnedWords}/${activeModule.totalWords}`
                    : `${activeModule.doneCourses}/${activeModule.totalCourses}`}
                </Text>
              </View>
              {/* 模块进度条用**独立类名**：学习页的 progressTrack 是"课程总进度"，
                  只有一份（既有不变量）；模块进度是另一个维度，不能混用同一个类名。 */}
              <View className={styles.moduleProgressTrack}>
                <View
                  className={styles.moduleProgressFill}
                  style={{ width: `${activeModule.percent}%`, background: lang.accent }}
                />
              </View>
              {/* ★ 2026-12-02 单词书维度：单词模块下列出该语种的**单词书**（可切换）。
                  背词按词书走 ⇒ 这里必须能选词书，否则"换个词书"这件事无处发生。 */}
              {moduleId === 'words' ? (
                <View className={styles.wordBookList}>
                  {wordBooks.map((b) => {
                    const s = getWordBookStats(langId, b.id);
                    const active = b.id === (activeWordBook?.id || '');
                    return (
                      <View
                        key={b.id}
                        className={classnames(styles.wordBookRow, active && styles.wordBookRowActive)}
                        style={active ? { borderColor: lang.accent } : undefined}
                        onClick={() => handleWordBookChange(b.id)}
                      >
                        <Text
                          className={styles.wordBookRowName}
                          style={active ? { color: accentText(lang) } : undefined}
                        >
                          {uiLang === 'en' ? b.nameEn : b.name}
                        </Text>
                        <Text className={styles.wordBookRowMeta}>
                          {uiLang === 'en' ? b.descEn : b.desc}
                        </Text>
                        <Text className={styles.wordBookRowStat}>
                          {s.learned}/{s.total}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}
              <View className={styles.moduleStartBtn} onClick={startModule}>
                <Text className={styles.moduleStartText}>
                  {learnText(uiLang, 'moduleStart', {
                    module: learnText(uiLang, MODULE_TABS.find((m) => m.id === moduleId)?.labelKey || 'moduleWords')
                  })}
                </Text>
              </View>
            </View>
          ) : null}

          {/* 多邻国式关卡路径：单元 → 关卡（锁定 / 可学 / 已完成） */}
          <View className={styles.pathBlock}>
            <View className={styles.pathHead}>
              <Text className={styles.pathTitle}>{t('learn.pathTitle')}</Text>
              <Text className={styles.pathHint}>{t('learn.pathHint')}</Text>
            </View>
            {/* 路径始终是**课程路径**（单元 → 关卡）。
                ⚠️ 单词模块也列课程，不列单词书：
                课程路径承担着「掌握集单调 ⇒ 已通关的课不倒退/下一关不锁」的界面表达，
                换成单词书就把这个不变量从界面上抹掉了。
                单词书在**模块面板**里选（见上），词汇页也有单词书 Tab。 */}
            {pathNodes.map((node) => {
              const total = node.course.words.length;
              // ★ 2026-12-02：进度条与数字按**选中模块**显示
              //   单词模块 = 词数；其余模块 = 该模块最高分（没练过显示"未开始"）
              const percent = moduleId === 'words'
                ? total > 0 ? Math.round((node.learned / total) * 100) : 0
                : node.modulePercent;
              return (
                <View key={node.key} className={styles.pathRow}>
                  <View
                    className={classnames(
                      styles.pathNode,
                      node.state === 'done' && styles.pathNodeDone,
                      node.state === 'current' && styles.pathNodeCurrent,
                      node.state === 'locked' && styles.pathNodeLocked
                    )}
                  >
                    <Text className={styles.pathNodeIcon}>
                      {node.state === 'done' ? '✓' : node.state === 'locked' ? '🔒' : '★'}
                    </Text>
                  </View>
                  <View
                    className={classnames(styles.pathBody, node.state === 'locked' && styles.pathBodyLocked)}
                    onClick={() => {
                      if (node.state !== 'locked') openCourse(node.course);
                    }}
                  >
                    {/* ★ 2026-11-29 英文界面漏中文：课程名 / 副标题此前是中文常量
                        （问候与自我介绍 / 第一次见面就能开口 …）⇒ 按界面语言取 *En 字段。 */}
                    <Text className={styles.pathCourse}>{learnCourseTitle(node.course, uiLang)}</Text>
                    <Text className={styles.pathMeta}>
                      {node.levelName} · {learnCourseTheme(node.course, uiLang)}
                    </Text>
                    <View className={styles.pathBar}>
                      <View
                        className={styles.pathBarFill}
                        style={{ width: `${percent}%`, background: lang.accent }}
                      />
                    </View>
                    <Text className={styles.pathStat}>
                      {moduleId === 'words'
                        ? `${node.learned}/${total} ${t('learn.wordsUnit')}`
                        : node.moduleScore === null
                          ? learnText(uiLang, 'moduleNotStarted')
                          : learnText(uiLang, 'moduleBest', { score: node.moduleScore })}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>

          {/* 唯一进度源：LX 课程。Plus 与灵犀课堂的进度都不并入这里 */}
          <View className={styles.sourceHead}>
            <Text className={styles.sourceHeadTitle}>{t('learn.practiceTitle')}</Text>
            <Text className={styles.sourceHeadDesc}>{t('learn.practiceDesc')}</Text>
          </View>

          {/* 打卡与进度 */}
          <View className={styles.statsCard}>
            <View className={styles.statItem}>
              <Text className={styles.statNum}>{streak}</Text>
              <Text className={styles.statLabel}>{t('learn.streak')}</Text>
            </View>
            <View className={styles.statDivider} />
            <View className={styles.statItem}>
              <Text className={styles.statNum}>
                {wordStats.mastered}
                <Text className={styles.statUnit}>/{wordStats.total}</Text>
              </Text>
              <Text className={styles.statLabel}>{t('learn.wordsLearned')}</Text>
            </View>
            <View className={styles.statDivider} />
            <View
              className={styles.statItem}
              /* 「今日未学」是状态，不该是看得见摸不着的死角：点它进当前该学的那一关。
                 打卡仍由「记住一个词 / 做完一次练习」触发，这里不另开第二个打卡口径。 */
              onClick={checkedIn ? undefined : () => flowCourseId && openCourseById(flowCourseId)}
              {...(checkedIn ? {} : pressableProps(t('learn.goLearn')))}
            >
              <Text className={classnames(styles.statNum, checkedIn && styles.statNumOn)}>
                {checkedIn ? '✓' : '·'}
              </Text>
              <Text className={styles.statLabel}>{checkedIn ? t('learn.checkedIn') : t('learn.notCheckedIn')}</Text>
            </View>
          </View>
          {/* v2.1：主 streak 已改挂「每日读晨报」，此处明示学习连续为已归档口径，避免用户误以为数据丢失 */}
          <Text className={styles.progressHint}>{t('learn.streakArchived')}</Text>
          <View className={styles.progressTrack}>
            <View className={styles.progressFill} style={{ width: `${stats.percent}%`, background: lang.accent }} />
          </View>
          <Text className={styles.progressHint}>
            {t('learn.progressHint', { percent: stats.percent, done: stats.coursesDone, total: stats.coursesTotal })}
          </Text>

          {/* 定级测评入口（2026-12-03）：解决「不知道该从哪一课开始」。
              测评结果会给一个具体起点课程，所以入口放在进度条下面、关卡路径之前。 */}
          <View
            className={styles.placementEntry}
            onClick={() => Taro.navigateTo({ url: `/pages/learnPlacement/index?lang=${langId}` }).catch(() => {})}
            {...pressableProps(t('placement.title'))}
          >
            <Text className={styles.placementIcon}>🎯</Text>
            <View className={styles.placementBody}>
              <Text className={styles.placementTitle}>{t('placement.title')}</Text>
              <Text className={styles.placementDesc}>{t('placement.entryDesc')}</Text>
            </View>
            <Text className={styles.placementGo}>{t('placement.entryAction')} ›</Text>
          </View>

          {/* 冻结卡 + 补签（L-01 / L-02） */}
          <View className={styles.streakToolbar}>
            <View className={styles.freezeBadge} onClick={() => setRuleOpen((v) => !v)}>
              <Text className={styles.freezeText}>{t('learn.freezeLabel', { n: freezeCards })}</Text>
            </View>
            {makeup.ok || makeup.reason === 'exhausted' ? (
              <View
                className={classnames(styles.makeupBtn, !makeup.ok && styles.makeupDisabled)}
                onClick={handleMakeup}
              >
                <Text className={styles.makeupText}>
                  {makeup.ok ? t('learn.makeupBtn') : t('learn.makeupExhausted')}
                </Text>
              </View>
            ) : null}
          </View>
          {ruleOpen ? <Text className={styles.ruleText}>{t('learn.freezeRule')}{'\n'}{t('learn.makeupRule')}</Text> : null}

          {/* 个性化学习路径推荐 */}
          {path.length > 0 ? (
            <View className={styles.recCard}>
              <View className={styles.recHeader}>
                <Text className={styles.recTitle}>✨ {t('learn.recommendTitle')}</Text>
                <Text className={styles.recHint}>{t('learn.recommendHint')}</Text>
              </View>
              {path.map((step, idx) => (
                <View
                  key={step.courseId + step.type}
                  className={styles.recStep}
                  onClick={() => openCourseById(step.courseId)}
                >
                  <Text className={styles.recBadge} style={{ background: lang.accent, opacity: 1 - idx * 0.18 }}>
                    {recBadgeLabel[step.type]}
                  </Text>
                  <View className={styles.recBody}>
                    <Text className={styles.recCourse}>{step.title}</Text>
                    <Text className={styles.recReason}>{step.reason}</Text>
                  </View>
                  <Text className={styles.recGo}>›</Text>
                </View>
              ))}
            </View>
          ) : null}

          {/* 「接下来」块已于 2026-12-10 删除：首屏重点是词表入口，这块把下一步动作
              又列了一遍（6 条边里 4 条同页已有入口）。它不承载任何状态（没有「上次学到哪」，
              只转发 courseId / lang，两个值页面自己就有），所以没有信息需要迁出。
              ★ 唯一的功能面变化：语言轨道不再有「题库 / 模拟考」的跨轨道快捷入口，
                这两页在「学科学习」轨道内各有一张卡（index.tsx 下方）。 */}

          <View className={styles.footer}>
            {/* 外部来源统一入口：Plus 升级层 + 灵犀课堂课程源（都不展示进度） */}
            <LearnSources />

            <View className={styles.communityEntry} onClick={() => Taro.navigateTo({ url: '/pages/learnCommunity/index' })}>
              <Text className={styles.communityIcon}>🏅</Text>
              <View className={styles.communityTextWrap}>
                <Text className={styles.communityTitle}>{t('community.entryTitle')}</Text>
                <Text className={styles.communityDesc}>{t('community.entryDesc')}</Text>
              </View>
              <Text className={styles.courseArrow}>›</Text>
            </View>
            {/* 我的报告（周报 + 晨报存档）：2026-12-10 补的页内直入口。
                此前整页除了底部「接下来」目录块，**没有别处能进 /pages/report**
                （语言轨道里题库/模拟考同病：它们的卡只在学科轨道）。
                块一收窄/摘掉，报告就成了只有流程图才知道的隐藏页。
                刻意放在页脚、不放进「今日练习」区：报告是**全 App 的周报与晨报存档**
                （ia-target 里它的父级是晨报页，正文是本周价值账 + 晨报存档），摆在练习区
                会让用户以为是学习统计。 */}
            <View
              className={styles.reportEntry}
              onClick={() => Taro.navigateTo({ url: '/pages/report/index' }).catch(() => {})}
              {...pressableProps(t('flow.node.report'))}
            >
              <Text className={styles.communityIcon}>📊</Text>
              <View className={styles.communityTextWrap}>
                <Text className={styles.communityTitle}>{t('flow.node.report')}</Text>
                <Text className={styles.communityDesc}>{t('report.weekTitle')}</Text>
              </View>
              <Text className={styles.courseArrow}>›</Text>
            </View>
            <Text className={styles.footerText}>{t('learn.moreComing')}</Text>
          </View>
        </>
      ) : (
        <>
          {studyView === 'hub' ? (
            <>
          {/* 学科学习（2026-12-10 重建）：入口从「统计 + 四张资源卡」改成
              「学科卡 → 学科详情 → 一轮作答 → 本轮回看」。
              统计只留一条总览；分题型正确率与热力图下沉到学科详情，
              避免首屏被分析卡占满。 */}
          <View className={styles.sourceHead}>
            <Text className={styles.sourceHeadTitle}>{t('learn.subjectTitle')}</Text>
            <Text className={styles.sourceHeadDesc}>{studyText(uiLang, 'hubHint')}</Text>
          </View>

          {/* 学科侧的统计用**独立类名**：语言侧的 statsCard 全页只出现一次
              （verify:learn-sources 的既有不变量：学习页只有一份统计与进度条），
              两条赛道的统计各自独立、互不冒充。
              ★ 2026-11-29 A-P0：读不出来时**渲染失败态**（不是白屏、也不是假装 0 题）。 */}
          {qbError ? (
            <View className={styles.recCard}>
              <Text className={styles.recHint}>{learnText(uiLang, 'qbProgressBroken')}</Text>
            </View>
          ) : (
            <View className={styles.subjectStats}>
              <View className={styles.subjectStat}>
                <Text className={styles.subjectStatNum}>{qbStats.answeredQuestions}</Text>
                <Text className={styles.subjectStatLabel}>{t('learn.subjectAnswered')}</Text>
              </View>
              <View className={styles.subjectStatDivider} />
              <View className={styles.subjectStat}>
                <Text className={styles.subjectStatNum}>{Math.round(qbStats.correctRate * 100)}%</Text>
                <Text className={styles.subjectStatLabel}>{t('learn.subjectAccuracy')}</Text>
              </View>
              <View className={styles.subjectStatDivider} />
              <View className={styles.subjectStat}>
                <Text className={styles.subjectStatNum}>{qbStats.wrongQuestions}</Text>
                <Text className={styles.subjectStatLabel}>{t('learn.subjectWrong')}</Text>
              </View>
            </View>
          )}

            </>
          ) : null}

          <StudyArea
            qbError={qbError}
            practiceLog={practiceLog}
            practiceSummary={practiceSummary}
            uiLang={uiLang}
            refreshToken={subjectRefresh}
            onScreenChange={setStudyView}
            onProgressChanged={() => setSubjectRefresh((n) => n + 1)}
          />

          {studyView === 'hub' ? (
            <>
          {/* 学科 hub 的二级出口（冲突解法：保留集成的题库单入口，不采纳分支的「真题」直连）。
              题库（2026-12-10 合并）：改前这里有两张并列卡 ——「题库练习」与「历年真题库」，
              点进去落在同一页的两个 chip 上 ⇒ 用户看到的是两个题库、两条入口。
              现在只留这一张卡，页内用「练习 / 真题卷」切换（真题卷只索引考卷结构，不存卷面正文）。
              错题本是同一页「练习」视图内的段，保留为快捷深链 —— 它是「我的错题」这个状态，
              不是第二个题库入口。
              ★ 分支 ca7ca8e 想把这里压成一行文本出口（含真题卷直连）；未采纳，理由见报告：
              verify:learn-ia 硬断言学习页不得出现真题卷的 view 直连，且 mutations-v4-learn 的变异锚点
              就是下面这张 recCard —— 取分支会让 learn-ia 红、变异找不到目标。 */}
          <View className={styles.recCard} onClick={() => openPage('/pages/questionBank/index')}>
            <View className={styles.recHeader}>
              <Text className={styles.recTitle}>📚 {t('qb.learnEntryTitle')}</Text>
              <Text className={styles.recGo}>›</Text>
            </View>
            <Text className={styles.recHint}>{t('qb.learnEntryHint')}</Text>
          </View>

          <View className={styles.recCard} onClick={() => openPage('/pages/questionBank/index?view=mistakes')}>
            <View className={styles.recHeader}>
              <Text className={styles.recTitle}>🔁 {t('learn.subjectMistakes')}</Text>
              <Text className={styles.recGo}>›</Text>
            </View>
            <Text className={styles.recHint}>{t('learn.subjectMistakesHint')}</Text>
          </View>

          <View className={styles.recCard} onClick={openMockExam}>
            <View className={styles.recHeader}>
              <Text className={styles.recTitle}>🖊️ {t('learn.subjectMock')}</Text>
              <Text className={styles.recGo}>›</Text>
            </View>
            <Text className={styles.recHint}>{t('learn.subjectMockHint')}</Text>
          </View>

          {/* 报告：ca7ca8e 的单行出口里有它，题库收成单卡后这里仍要能点到，
              沿用语言赛道同一条出口行（同一份文案键），不新增词典。 */}
          <View
            className={styles.reportEntry}
            onClick={() => openPage('/pages/report/index')}
            {...pressableProps(t('flow.node.report'))}
          >
            <Text className={styles.communityIcon}>📊</Text>
            <View className={styles.communityTextWrap}>
              <Text className={styles.communityTitle}>{t('flow.node.report')}</Text>
              <Text className={styles.communityDesc}>{t('report.weekTitle')}</Text>
            </View>
            <Text className={styles.courseArrow}>›</Text>
          </View>

          <View className={styles.communityEntry} onClick={() => Taro.navigateTo({ url: '/pages/learnCommunity/index' })}>
            <Text className={styles.communityIcon}>🏅</Text>
            <View className={styles.communityTextWrap}>
              <Text className={styles.communityTitle}>{t('community.entryTitle')}</Text>
              <Text className={styles.communityDesc}>{t('community.entryDesc')}</Text>
            </View>
            <Text className={styles.courseArrow}>›</Text>
          </View>
            </>
          ) : null}
        </>
      )}
      </View>
    );
  }
  
  export default LearnPage;
