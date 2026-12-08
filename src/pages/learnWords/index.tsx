import { useCallback, useMemo, useRef, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useDidShow, useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import { LEARN_LANGS, type LearnLangId, type LearnWord } from '@/data/learn';
import {
  getDailyWordQueue,
  getLangWordStats,
  getLangWordBooks,
  getActiveWordBookId,
  setActiveWordBook,
  setActiveLang,
  gradeWord,
  gradeConsolidation,
  checkInToday,
  addXp,
  nextQueueAfterGrade,
  learnText,
  getDailyNewLimit,
  getDailyReviewLimit,
  setDailyNewLimit,
  DAILY_NEW_PRESETS,
  getWrongWords
} from '@/utils/learn';
import { langToTts } from '@/utils/learnDrills';
import { isTtsLangSupported, startSpeak, stopSpeak } from '@/utils/tts';
import { useT, useLanguageStore } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import styles from './index.module.scss';

/**
 * 词汇记忆（百词斩式）—— 2026-11-27 学习页重组新增。
 *
 * 与"课程详情里翻两下卡片"的区别（为什么另起一页）：
 *  · 队列是**每天算出来的**：到期复习的词优先，其次是今天的新词（上限 DAILY_NEW_LIMIT）
 *  · 评分是**四档**（忘了 / 有点难 / 记住了 / 太简单）⇒ 走 SRS 间隔重复
 *    （核心判定在 utils/learnSrs.ts，纯函数、门禁可直接编译后跑）
 *  · 结果留在 SRS 里 ⇒ 明天打开还会遇到今天"忘了"的词
 *  · ★ 2026-11-29（P1-3）：评「忘了」的词**本轮就会再出现一次**
 *    （就地重新入队，见 handleGrade）—— 与页脚「今天标『忘了』的词今晚还会出现」一致。
 *  · ★ 2026-12-02：
 *      ① 「再来一轮」不再是空按钮 —— 改走**巩固轮**（复习刚学过的词），
 *         巩固轮不消耗当日新词/复习额度，也不推进 SRS 阶段（避免同一天把词刷成"已掌握"）。
 *      ② 卡片加了**发音**（TTS），端不支持该语种时不出按钮（weapp 端 ja/ko 无发音能力）。
 *      ③ 队列一开始就是空的时**如实说明**（今天没到期的词），并显示今日额度用了多少。
 *      ④ 离开页面再回来**不重置本轮进度**（原先 useDidShow 每次都重建队列并清零计数）。
 */
function LearnWordsPage() {
  const t = useT();
  const router = useRouter();
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();
  // 界面语言（取自语言 store：跟着全局语言切换走，与 learnDetail 同口径）
  const uiLang = useLanguageStore((s) => s.lang) as 'zh' | 'en';

  // ★ 2026-12-02：语种改为**可切换**（此前只有 ?lang= 一个入口，
  // 进错语种只能退回学习页重进 ⇒ 用户在词汇页无法纠正）。
  const [langId, setLangId] = useState<LearnLangId>(
    () => (router.params.lang || 'en') as LearnLangId
  );
  const lang = LEARN_LANGS.find((l) => l.id === langId) || LEARN_LANGS[0];

  const [queue, setQueue] = useState<LearnWord[]>([]);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const [mastered, setMastered] = useState(0);
  const [combo, setCombo] = useState(0);
  const [finished, setFinished] = useState(false);
  /** 本轮词表（巩固轮的来源） */
  const [roundWords, setRoundWords] = useState<LearnWord[]>([]);
  /** 当前这一轮是不是「巩固轮」（复习刚学的词，不消耗额度、不推进 SRS 阶段） */
  const [consolidating, setConsolidating] = useState(false);
  /** 是否已经建过队列（避免 useDidShow 反复重建 ⇒ 本轮统计被清零） */
  const builtRef = useRef(false);

  const ttsLang = langToTts(langId);
  const audioSupported = isTtsLangSupported(ttsLang);

  // ★ 2026-12-02 单词书维度：词汇页跟随「当前选中单词书」（每语种各存一份）。
  // ⚠️ 改前跟随的是**教材**（换教材 ⇒ 换词表）。现在教材与单词书**互不决定**：
  //    教材管「学什么课」，单词书管「背哪本词」——用户要的是"按单词书背词"。
  const wordBooks = getLangWordBooks(langId);
  const [wordBookId, setWordBookId] = useState<string>(() => getActiveWordBookId(langId));
  const wordBook = wordBooks.find((b) => b.id === wordBookId) || wordBooks[0] || null;

  /**
   * 切换语种：队列 / 单词书 / 统计全部换成那个语种的。
   * 同时写盘当前语种（setActiveLang）⇒ 回到学习页时看到的也是这个语种。
   */
  const handleLangChange = (id: LearnLangId) => {
    if (id === langId) return;
    setActiveLang(id);
    setLangId(id);
    setWordBookId(getActiveWordBookId(id));
    setQueue([]);
    setRoundWords([]);
    setConsolidating(false);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(false);
    buildQueue(id);
  };

  /** 切换单词书：写盘 + 重建队列（队列是按词书算的） */
  const handleWordBookChange = (id: string) => {
    if (!setActiveWordBook(langId, id)) return;
    setWordBookId(id);
    setQueue([]);
    setRoundWords([]);
    setConsolidating(false);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(false);
    buildQueue();
  };

  /** 组装今天的队列：到期复习优先，再接新词（可指定语种：切语种时按新语种重建） */
  const buildQueue = useCallback((targetLang?: LearnLangId) => {
    const q = getDailyWordQueue(targetLang || langId);
    const list = [...q.reviewWords, ...q.newWords];
    setQueue(list);
    setRoundWords(list);
    setConsolidating(false);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(list.length === 0);
    setPracticingWrong(false);
    builtRef.current = true;
  }, [langId]);

  useDidShow(() => {
    // ★ 2026-12-02：只在第一次进入时建队列。
    // 改前每次 useDidShow 都重建队列并把 done/mastered/combo 清零
    // ⇒ 用户中途离开再回来，本轮进度（已学几个、连击）全部归零。
    if (builtRef.current) return;
    buildQueue();
  });

  const stats = useMemo(() => getLangWordStats(langId), [langId, queue.length]);
  const quota = useMemo(() => getDailyWordQueue(langId), [langId, queue.length, done]);
  const current = queue[index];

  // ★ 2026-12-02 每日词量可调（对标百词斩「自定义每日学习词数」）：
  //   只开放「新词量」一个旋钮，复习上限由它推导（见 getDailyReviewLimit）。
  const newLimit = getDailyNewLimit();
  const reviewLimit = getDailyReviewLimit();
  const [quotaOpen, setQuotaOpen] = useState(false);
  const handlePickNewLimit = (n: number) => {
    if (!setDailyNewLimit(n)) return;
    setQuotaOpen(false);
    // 额度变了 ⇒ 今日队列要重算（新词数按新额度发）
    buildQueue();
  };

  // ★ 2026-12-02 错词本：最近一次评「忘了」的词（跨词书），可一次性拉出来练。
  const wrongWords = useMemo(() => getWrongWords(langId), [langId, queue.length, done]);
  const [wrongOpen, setWrongOpen] = useState(false);
  /** 当前这一轮是不是「练错词」（标题与提示跟着换） */
  const [practicingWrong, setPracticingWrong] = useState(false);
  const startWrongPractice = () => {
    if (!wrongWords.length) return;
    setWrongOpen(false);
    setQueue(wrongWords);
    setRoundWords(wrongWords);
    setConsolidating(false);
    setPracticingWrong(true);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(false);
  };

  const handleGrade = (grade: 'forgot' | 'hard' | 'good' | 'easy') => {
    if (!current) return;
    if (consolidating) {
      // 巩固轮：不写 SRS 阶段、不占额度；只有「忘了 / 有点难」才回到复习队列。
      gradeConsolidation(current.id, grade);
    } else {
      const q = getDailyWordQueue(langId);
      gradeWord(current.id, grade, q.courseOf[current.id]);
    }
    // XP 只在**真实学习动作**后加（评了一个词）：记住了/太简单算 5 分，其余 2 分。
    // 不做签到送分、不做"打开页面就送"——那样 XP 就不是学习量的度量了。
    addXp(grade === 'good' || grade === 'easy' ? 5 : 2);
    if (grade === 'good' || grade === 'easy') {
      setMastered((n) => n + 1);
      setCombo((n) => n + 1);
    } else {
      setCombo(0);
    }
    setDone((n) => n + 1);
    setFlipped(false);
    /* ★ 2026-11-29 审计 P1-3：评「忘了」的词**就地重新入队**。
     * 改前是什么行为：队列是进入时的快照，评完「忘了」这个词 dueAt=now+10min，
     * 立刻重建队列时它还不到期 ⇒ 本轮不会再出现 —— 与 learnSrs.ts 自述的
     * 「必须在本次学习内再遇到一次」以及本页「忘了的词明天还会遇到」的文案矛盾。
     * 现在：把该词插回当前位置的下一个 ⇒ 本轮一定会再遇到它。 */
    const adv = nextQueueAfterGrade(queue, index, current, grade);
    setQueue(adv.queue);
    if (adv.index >= adv.queue.length) {
      setFinished(true);
      checkInToday();
    } else {
      setIndex(adv.index);
    }
  };

  /**
   * ★ 2026-12-02：完成页的「再来一轮」改走**巩固轮**。
   * 改前是什么行为：按钮调 buildQueue() 重算当日队列，而当日新词额度已被本轮吃光、
   * 评「记住了」的词到期时间在未来 ⇒ 重建出来的队列**必为空** ⇒ 点了毫无反应，
   * 用户以为功能坏了。
   * 现在：巩固轮直接复用**本轮刚学过的词表**（roundWords），
   * 且不消耗当日新词/复习额度、不推进 SRS 阶段（同一天不该把词刷成"已掌握"）。
   */
  const startConsolidation = useCallback(() => {
    const list = roundWords;
    if (!list.length) return;
    setQueue(list);
    setConsolidating(true);
    setPracticingWrong(false);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(false);
  }, [roundWords]);

  /** 发音：TTS（端不支持该语种时按钮不出现，weapp 端 ja/ko 无该语种发音能力） */
  const speak = useCallback(() => {
    if (!current || !audioSupported) return;
    stopSpeak();
    startSpeak(
      [current.term],
      {
        onError: (msg) => Taro.showToast({ title: msg, icon: 'none' })
      },
      { lang: ttsLang, rate: 0.9, scene: 'learning' }
    );
  }, [current, audioSupported, ttsLang]);

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      // ★ 2026-12-02：兜底回**学习页**（此前回「晨报」首页 ⇒ 从词汇页退回后
      // 落到一个跟语言学习无关的页面，等于把用户甩出去了）。
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/learn/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/learn/index' });
  }, []);

  const total = queue.length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const newQuotaUsed = Math.max(0, newLimit - quota.newQuotaLeft);
  const reviewQuotaUsed = Math.max(0, reviewLimit - quota.reviewQuotaLeft);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.topBar}>
        {/* 2026-12-04：原来 5 组控件塞一行，320/390 下顶栏直接出屏。
            拆两行：① 返回 + 语种 + 连击；② 词书 + 进度。 */}
        <View className={styles.topRow}>
          <View className={styles.backButton} onClick={handleBack}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          {/* ★ 2026-12-02 语种切换：进错语种不用退回重进。 */}
          <View className={styles.langTabs}>
            {LEARN_LANGS.map((l) => (
              <View
                key={l.id}
                className={classnames(styles.langTab, l.id === langId && styles.langTabActive)}
                style={l.id === langId ? { background: lang.accent, borderColor: lang.accent } : undefined}
                onClick={() => handleLangChange(l.id)}
              >
                <Text className={styles.langTabText}>{uiLang === 'en' ? l.nameEn : l.name}</Text>
              </View>
            ))}
          </View>
          {combo > 1 ? <Text className={styles.combo}>🔥 ×{combo}</Text> : null}
        </View>

        <View className={styles.topRowSecond}>
          {practicingWrong ? (
            <Text className={styles.wordBookName}>{learnText(uiLang, 'wrongPracticeTitle')}</Text>
          ) : (
            <>
              {/* ★ 2026-12-02 单词书维度：词汇页跟随当前单词书，并可就地切换。 */}
              {wordBooks.length > 1 ? (
                <View className={styles.wordBookTabs}>
                  {wordBooks.map((b) => (
                    <View
                      key={b.id}
                      className={classnames(styles.wordBookTab, b.id === wordBookId && styles.wordBookTabActive)}
                      style={b.id === wordBookId ? { background: lang.accent, borderColor: lang.accent } : undefined}
                      onClick={() => handleWordBookChange(b.id)}
                    >
                      <Text className={styles.wordBookTabText}>{uiLang === 'en' ? b.nameEn : b.name}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {/* 2026-12-08 视觉走查（P1）：有词书 Tab 时再渲染一次 current 名称，
                  同一行出现两遍「核心基础」（截图实测）。只有单本（无 Tab）时才需要名称。 */}
              {wordBook && !finished && wordBooks.length <= 1 ? (
                <Text className={styles.wordBookName}>{uiLang === 'en' ? wordBook.nameEn : wordBook.name}</Text>
              ) : null}
            </>
          )}
          {!finished ? (
            <View className={styles.progressWrap}>
              <View className={styles.progressTrack}>
                <View className={styles.progressFill} style={{ width: `${percent}%`, background: lang.accent }} />
              </View>
              <Text className={styles.progressText}>
                {done}/{total}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* ★ 2026-12-02 每日词量可调 + 错词本入口。
          为什么放在顶栏下面一行：顶栏已有语种/词书两组 Tab，再塞会挤爆 320 视口。 */}
      <View className={styles.quotaBar}>
        {/* ★ 2026-12-10：闯关入口。翻卡页保留（速览 + 自评），
            真正"一题一动作"的百词斩式练习在新页（配图/拼写/听音 + SM-2）。 */}
        <View
          className={classnames(styles.quotaChip, styles.quotaChipPrimary)}
          onClick={() => Taro.navigateTo({ url: '/pages/wordDrill/index' })}
        >
          <Text className={styles.quotaChipTextPrimary}>{uiLang === 'en' ? 'Drill' : '闯关背词 ›'}</Text>
        </View>
        <View className={styles.quotaChip} onClick={() => setQuotaOpen((v) => !v)}>
          <Text className={styles.quotaChipText}>{learnText(uiLang, 'quotaChip', { n: newLimit })}</Text>
        </View>
        {wrongWords.length > 0 ? (
          <View
            className={classnames(styles.quotaChip, wrongOpen && styles.quotaChipActive)}
            onClick={() => setWrongOpen((v) => !v)}
          >
            <Text className={styles.quotaChipText}>
              {learnText(uiLang, 'wrongBook', { n: wrongWords.length })}
            </Text>
          </View>
        ) : null}
      </View>
      {quotaOpen ? (
        <View className={styles.quotaPick}>
          <Text className={styles.quotaPickTitle}>{learnText(uiLang, 'quotaPickTitle')}</Text>
          <View className={styles.quotaOpts}>
            {DAILY_NEW_PRESETS.map((n) => (
              <View
                key={n}
                className={classnames(styles.quotaOpt, n === newLimit && styles.quotaOptActive)}
                style={n === newLimit ? { background: lang.accent, borderColor: lang.accent } : undefined}
                onClick={() => handlePickNewLimit(n)}
              >
                <Text className={styles.quotaOptText} style={n === newLimit ? { color: '#fff' } : undefined}>
                  {n}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
      {wrongOpen ? (
        <View className={styles.wrongPanel}>
          <Text className={styles.wrongHint}>{learnText(uiLang, 'wrongHint')}</Text>
          {wrongWords.length === 0 ? (
            <Text className={styles.wrongEmpty}>{learnText(uiLang, 'wrongEmpty')}</Text>
          ) : (
            <>
              <View className={styles.wrongList}>
                {wrongWords.slice(0, 12).map((w) => (
                  <View key={w.id} className={styles.wrongRow}>
                    <Text className={styles.wrongTerm}>{w.term}</Text>
                    <Text className={styles.wrongMeaning}>{w.meaning}</Text>
                  </View>
                ))}
              </View>
              <View className={styles.wrongActions}>
                <View className={styles.primaryBtn} onClick={startWrongPractice}>
                  <Text className={styles.primaryBtnText}>
                    {learnText(uiLang, 'wrongPracticeBtn', { n: wrongWords.length })}
                  </Text>
                </View>
              </View>
            </>
          )}
        </View>
      ) : null}

      {finished ? (
        <View className={styles.finishCard}>
          <Text className={styles.finishIcon}>{total === 0 ? '📭' : '🎉'}</Text>
          {/* ★ 2026-12-02：队列一开始就是空的 ⇒ 如实说「今天没有到期的词」，
           * 而不是显示「这轮学完啦」+ 0/0（看起来像学完了，其实是压根没东西可学）。 */}
          <Text className={styles.finishTitle}>
            {total === 0
              ? learnText(uiLang, 'queueEmptyToday')
              : consolidating
                ? learnText(uiLang, 'consolidateTitle')
                : t('learnWords.finishTitle')}
          </Text>
          {total > 0 ? (
            <Text className={styles.finishSub}>
              {t('learnWords.finishMastered', { mastered: mastered, total: total })}
            </Text>
          ) : null}
          {consolidating ? (
            <Text className={styles.finishSub}>{learnText(uiLang, 'consolidateHint')}</Text>
          ) : (
            <Text className={styles.finishSub}>{t('learnWords.finishHint')}</Text>
          )}
          {/* 今日额度用了多少（如实展示，别让用户以为「没词了」是数据丢了） */}
          {newQuotaUsed > 0 ? (
            <Text className={styles.finishSub}>
              {learnText(uiLang, 'quotaNewDone', { limit: newLimit })}
            </Text>
          ) : null}
          {reviewQuotaUsed > 0 ? (
            <Text className={styles.finishSub}>
              {learnText(uiLang, 'quotaReviewDone', { limit: reviewLimit })}
            </Text>
          ) : null}
          <View className={styles.statsRow}>
            <View className={styles.statItem}>
              <Text className={styles.statNum}>{stats.due}</Text>
              <Text className={styles.statLabel}>{t('learnWords.dueLabel')}</Text>
            </View>
            <View className={styles.statDivider} />
            <View className={styles.statItem}>
              <Text className={styles.statNum}>{stats.mastered}</Text>
              <Text className={styles.statLabel}>{t('learn.wordsLearned')}</Text>
            </View>
          </View>
          <View className={styles.finishActions}>
            {/* 「再来一轮」只在有词可复习时才是真动作（否则点了毫无反应） */}
            {roundWords.length > 0 ? (
              <View className={styles.primaryBtn} onClick={startConsolidation}>
                <Text className={styles.primaryBtnText}>{learnText(uiLang, 'consolidateTitle')}</Text>
              </View>
            ) : null}
            <View className={styles.ghostBtn} onClick={handleBack}>
              <Text className={styles.ghostBtnText}>{t('learn.backCourses')}</Text>
            </View>
          </View>
        </View>
      ) : current ? (
        <>
          {/* 卡牌：正面单词，背面释义+例句（点卡翻面） */}
          <View className={styles.cardWrap} onClick={() => setFlipped(!flipped)}>
            <View className={classnames(styles.card, flipped && styles.cardFlipped)}>
              {!flipped ? (
                <View className={styles.cardFront}>
                  <Text className={styles.cardTerm}>{current.term}</Text>
                  {current.reading ? <Text className={styles.cardReading}>{current.reading}</Text> : null}
                  {/* ★ 2026-12-02：发音按钮（端不支持该语种时不出，避免点了没声音） */}
                  {audioSupported ? (
                    <View
                      className={styles.speakBtn}
                      onClick={(e) => {
                        e.stopPropagation?.();
                        speak();
                      }}
                    >
                      <Text className={styles.speakBtnText}>🔊 {learnText(uiLang, 'wordSpeak')}</Text>
                    </View>
                  ) : null}
                  <Text className={styles.flipHint}>{t('learnWords.tapToFlip')}</Text>
                </View>
              ) : (
                <View className={styles.cardBack}>
                  <Text className={styles.cardMeaning}>{current.meaning}</Text>
                  <Text className={styles.cardExample}>{current.example}</Text>
                  <Text className={styles.cardExampleCn}>{current.exampleCn}</Text>
                </View>
              )}
            </View>
          </View>

          {/* 四档评分：百词斩的核心。没翻面就不给评分（先看词再评） */}
          {flipped ? (
            <View className={styles.gradeRow}>
              <View className={classnames(styles.gradeBtn, styles.gradeForgot)} onClick={() => handleGrade('forgot')}>
                <Text className={styles.gradeText}>{t('learnWords.gradeForgot')}</Text>
              </View>
              <View className={classnames(styles.gradeBtn, styles.gradeHard)} onClick={() => handleGrade('hard')}>
                <Text className={styles.gradeText}>{t('learnWords.gradeHard')}</Text>
              </View>
              <View className={classnames(styles.gradeBtn, styles.gradeGood)} onClick={() => handleGrade('good')}>
                <Text className={styles.gradeText}>{t('learnWords.gradeGood')}</Text>
              </View>
              <View className={classnames(styles.gradeBtn, styles.gradeEasy)} onClick={() => handleGrade('easy')}>
                <Text className={styles.gradeText}>{t('learnWords.gradeEasy')}</Text>
              </View>
            </View>
          ) : (
            <Text className={styles.flipHintStandalone}>{t('learnWords.flipFirst')}</Text>
          )}
        </>
      ) : null}
    </View>
  );
}

export default LearnWordsPage;
