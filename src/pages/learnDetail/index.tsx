import { useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import EmptyState from '@/components/EmptyState';
import SubPageHeader from '@/components/SubPageHeader';
import { LEARN_LANGS, findCourse, learnCourseTitle, type LearnWord } from '@/data/learn';
import {
  getCourseProgress,
  markWords,
  markWordForReview,
  setCourseCompleted,
  getDrillScore,
  learnText,
  type LearnTextPack,
  LearnLangId
} from '@/utils/learn';
import { langToTts } from '@/utils/learnDrills';
import { isTtsLangSupported, startSpeak, stopSpeak } from '@/utils/tts';
import { pressableProps } from '@/utils/a11y';
import { useT, useLanguageStore } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import GrammarDrill from './GrammarDrill';
import ListeningDrill from './ListeningDrill';
import SpeakingDrill from './SpeakingDrill';
import WritingDrill from './WritingDrill';
import styles from './index.module.scss';

/**
 * 课程页的五种练习模式（★ 2026-12-02）。
 *
 * 与教材的「模块」是同一个集合：课程页的 Tab 就是教材声明的模块
 * （textbook.modules）⇒ 教材说不开放写作，课程页就没有写作 Tab。
 */
type DrillMode = 'words' | 'grammar' | 'writing' | 'listening' | 'speaking';

/** 课程学习页：单词卡自测 + 语法填空 + 听力选义 + 口语跟读（四模式 Tab，进度统一写入 learn store） */
function LearnDetailPage() {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang);
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();
  const router = useRouter();
  const courseId = router.params.courseId || '';
  // ★ 2026-12-02：进入课程页时可指定模块（?module=）⇒ 直接打开对应能力的练习。
  // 非法/缺失一律落回 'words'（单字卡自测），不认未知值。
  const [mode, setMode] = useState<DrillMode>(() => {
    const raw = String(router.params.module || '');
    const ok: DrillMode[] = ['words', 'grammar', 'writing', 'listening', 'speaking'];
    return ok.includes(raw as DrillMode) ? (raw as DrillMode) : 'words';
  });

  const found = useMemo(() => findCourse(courseId), [courseId]);

  const initial = useMemo(() => getCourseProgress(courseId), [courseId]);
  const [learned, setLearned] = useState<Set<string>>(() => new Set(initial.learned));
  // ★ 2026-11-29（P1-1）：「还没记住」**不再从掌握集里删词**（掌握集只增不减），
  //   改记到这里（遗忘另记）⇒ 已通关的课不会被打回未通关、下一关不会重新上锁。
  const [forgotten, setForgotten] = useState<Set<string>>(() => new Set(initial.forgotten || []));
  /**
   * 断点续学：从第一个还没掌握的单词开始。
   * 原来固定从 0 开始 —— 昨天学完 4/6，今天进来还得从第一个词重学一遍。
   * 全掌握时回 0（当完整复习）。
   */
  const [index, setIndex] = useState(() => {
    const hit = findCourse(courseId);
    if (!hit) return 0;
    const done = new Set(initial.learned);
    const first = hit.course.words.findIndex((w) => !done.has(w.id));
    return first >= 0 ? first : 0;
  });
  /**
   * null = 本轮过全课；数组 = 只重练这些词（完成页「再练没记住的」）。
   * 存 id 不存词对象：课程数据更新后不会错位。
   */
  const [retryIds, setRetryIds] = useState<string[] | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [finished, setFinished] = useState(false);

  const langId: LearnLangId = (found?.lang.id || 'en') as LearnLangId;
  const ttsLang = useMemo(() => langToTts(langId), [langId]);
  const audioSupported = useMemo(() => isTtsLangSupported(ttsLang), [ttsLang]);

  /** 空态的两个可执行动作（2026-11-04 空态评审）：
   *  原来只有一行「回到课程列表重新选择」的不可点文案，用户被指挥却无处可去。
   *  这里给「返回课程」按钮 + 3 门可直接点开的推荐课。 */
  const backToList = () => {
    if (Taro.getCurrentPages().length > 1) {
      Taro.navigateBack().catch(() => {
        Taro.redirectTo({ url: '/pages/learn/index' });
      });
      return;
    }
    Taro.redirectTo({ url: '/pages/learn/index' });
  };

  // ★ 2026-12-02：跨**所有教材**找推荐课（教材是容器，课可能在任意一本里）
  const fallbackCourses = useMemo(
    () =>
      LEARN_LANGS.flatMap((l) =>
        l.textbooks.flatMap((book) =>
          book.levels.flatMap((lv) =>
            lv.courses.map((c) => ({
              id: c.id,
              // ★ 2026-11-29（P1-7）：英文界面下这里此前是中文课程名与中文语种名。
              title: learnCourseTitle(c, uiLang),
              lang: uiLang === 'en' ? l.nameEn : l.name
            }))
          )
        )
      ).slice(0, 3),
    [uiLang]
  );

  if (!found) {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <EmptyState
          icon='📖'
          title={t('learn.courseMissing')}
          hint={t('learn.backToPick')}
          action={t('learn.backCourses')}
          onAction={backToList}
        />
        <View className={styles.recBlock}>
          <Text className={styles.recBlockTitle}>✨ {t('learn.recommendTitle')}</Text>
          {fallbackCourses.map((c) => (
            <View
              key={c.id}
              className={styles.recItem}
              onClick={() => Taro.redirectTo({ url: `/pages/learnDetail/index?courseId=${c.id}` })}
              {...pressableProps(`${c.lang} · ${c.title}`)}
            >
              <Text className={styles.recItemTitle}>{c.title}</Text>
              <Text className={styles.recItemMeta}>{c.lang}</Text>
            </View>
          ))}
        </View>
      </View>
    );
  }

  const { course, lang } = found;
  const words = course.words;
  /** 本轮实际要过的词：默认全课；点「再练没记住的」后只含没记住的词 */
  const activeWords: LearnWord[] = retryIds
    ? (retryIds.map((id) => words.find((w) => w.id === id)).filter(Boolean) as LearnWord[])
    : words;
  const word = activeWords[index];
  // 深色下语种原色（en #2F6DB5 / ja #C7394A / ko #5B4FC4）压暗卡片不足 4.5:1，
  // 只把「文字/描边」用途换到 --dm-secondary-strong；进度条/主按钮等填充仍用 accent 保留语种识别。
  const accentText = resolved === 'dark' ? 'var(--dm-secondary-strong)' : lang.accent;

  const switchMode = (next: DrillMode) => {
    if (next === mode) return;
    stopSpeak();
    setMode(next);
  };

  /** ★ 2026-12-02：单词卡加**发音**（改前单词模式只有听力 Tab 有声音，
   * 用户在单词卡上看不到读音 ⇒ 无法确认怎么读；百词斩/多邻国的核心体验缺失）。
   * 端不支持该语种时不出按钮（weapp 端 ja/ko 无发音能力）。 */
  const speakWord = (text: string) => {
    if (!audioSupported || !text) return;
    stopSpeak();
    startSpeak(
      [text],
      {
        onError: (msg) => Taro.showToast({ title: msg, icon: 'none' })
      },
      { lang: ttsLang, rate: 0.9, scene: 'learning' }
    );
  };

  const handleMark = (isKnown: boolean) => {
    if (!word) return;
    const next = new Set(learned);
    const nextForgot = new Set(forgotten);
    if (isKnown) {
      next.add(word.id);
      nextForgot.delete(word.id);
    } else {
      // 掌握集**单调**：不再 delete(word.id)（改前会把这个词从 learned 里删掉，
      // 于是「已通关的课」被打回未通关、下一关重新上锁、路径倒退）。
      nextForgot.add(word.id);
      // ★ 2026-12-02：点「还没记住」时**真的把它排进复习队列**（写 SRS）。
      // 改前只写课程进度里的 forgotten，而词汇页的今日队列只认 SRS
      // ⇒ 界面写着「已排进复习」，实际这个词再也不会出现在词汇页队列里
      // ⇒ 学习闭环断裂（承诺与行为不一致）。现在两条路径都写 ⇒ 文案为真。
      markWordForReview(word.id);
    }
    setLearned(next);
    setForgotten(nextForgot);
    markWords(courseId, [word.id], isKnown);
    // 全课掌握 → 标记课程完成（含打卡）
    if (next.size >= words.length) setCourseCompleted(courseId, true, words.length);

    if (index + 1 >= activeWords.length) {
      setFinished(true);
    } else {
      setIndex(index + 1);
      setFlipped(false);
    }
  };

  /** 重过整课（清掉「只练没记住的」队列；掌握标记保留） */
  const restart = () => {
    setRetryIds(null);
    setIndex(0);
    setFlipped(false);
    setFinished(false);
  };

  /**
   * 只重练本轮没记住的词。
   * 判定用 forgotten ∩ ¬learned —— 新的掌握集是单调的（点「还没记住」不删 learned），
   * 所以不能像旧版那样用 !learned.has() 当未掌握。
   */
  const startRetryMissed = () => {
    const missed = words.filter((w) => forgotten.has(w.id) && !learned.has(w.id)).map((w) => w.id);
    if (missed.length === 0) return;
    setRetryIds(missed);
    setIndex(0);
    setFlipped(false);
    setFinished(false);
  };

  const back = () => {
    // ★ 2026-12-02：兜底回**学习页**。
    // 改前兜底是 switchTab('/pages/mine/index')（「我的」是 tabBar 页）⇒
    // 用户从课程页返回却被丢到个人中心，与语言学习毫无关系。
    Taro.navigateBack().catch(() => {
      Taro.reLaunch({ url: '/pages/learn/index' }).catch((err) =>
        console.warn('[LearnDetail] back failed:', err)
      );
    });
  };

  // ★ 2026-12-02：Tab = 教材声明的模块（写进教材.modules）。
  // 教材没开放某个模块 ⇒ 课程页就没有那个 Tab（不给点进去才发现是空的）。
  const MODULE_META: Record<DrillMode, { icon: string; labelKey: keyof LearnTextPack }> = {
    words: { icon: '🃏', labelKey: 'moduleWords' },
    grammar: { icon: '✏️', labelKey: 'moduleGrammar' },
    writing: { icon: '✍️', labelKey: 'moduleWriting' },
    listening: { icon: '🎧', labelKey: 'moduleListening' },
    speaking: { icon: '🗣', labelKey: 'moduleSpeaking' }
  };
  const openModules = found?.textbook.modules || (['words', 'grammar', 'listening', 'speaking'] as const);
  const tabs = (openModules as readonly DrillMode[])
    .filter((m) => MODULE_META[m])
    .map((m) => ({ id: m, icon: MODULE_META[m].icon, label: learnText(uiLang, MODULE_META[m].labelKey) }));

  const renderWordsMode = () => {
    if (finished || !word) {
      const mastered = learned.size;
      const allMastered = words.length > 0 && mastered >= words.length;
      const missed = Math.max(words.length - mastered, 0);

      // ★ 未全掌握：不庆祝、不打勾，只如实报进度 + 给「再练没记住的」这条唯一下一步。
      //   改前无论点的是什么，翻完最后一张都弹「🎉 这轮学完啦！0/6 个单词已掌握」
      //   —— 庆祝一件没发生的事，违反诚实性约束。
      if (!allMastered) {
        return (
          <View className={styles.finishCard}>
            <Text className={styles.finishEmoji}>📝</Text>
            <Text className={styles.finishTitle}>{t('learn.roundDoneTitle')}</Text>
            <Text className={styles.finishStat}>
              {mastered}/{words.length} {t('learn.wordsMastered')}
            </Text>
            <Text className={styles.finishHint}>{t('learn.roundDoneHint')}</Text>
            <View className={styles.finishActions}>
              {missed > 0 ? (
                <Text className={styles.btnPrimary} onClick={startRetryMissed}>
                  {t('learn.retryMissed', { n: missed })}
                </Text>
              ) : null}
              <Text className={styles.btnGhost} onClick={back}>
                {t('learn.backCourses')}
              </Text>
            </View>
          </View>
        );
      }

      return (
        <View className={styles.finishCard}>
          <Text className={styles.finishEmoji}>🎉</Text>
          <Text className={styles.finishTitle}>{t('learn.finishTitle')}</Text>
          <Text className={styles.finishStat}>
            {mastered}/{words.length} {t('learn.wordsMastered')}
          </Text>
          <Text className={styles.finishHint}>{t('learn.finishHint')}</Text>
          <View className={styles.finishActions}>
            <Text className={styles.btnGhost} onClick={restart}>
              {t('learn.again')}
            </Text>
            <Text className={styles.btnPrimary} onClick={back}>
              {t('learn.backCourses')}
            </Text>
          </View>
        </View>
      );
    }

    return (
      <View>
        <View className={styles.progressTrack}>
          <View className={styles.progressFill} style={{ width: `${((index + 1) / activeWords.length) * 100}%`, background: lang.accent }} />
        </View>

        {/* 单词卡：点按翻转 */}
        <View className={styles.cardWrap} onClick={() => setFlipped(!flipped)}>
          <View className={classnames(styles.card, flipped && styles.cardFlipped)}>
              {!flipped ? (
              <View className={styles.cardFront}>
                <Text className={styles.term} style={{ color: accentText }}>
                  {word.term}
                </Text>
                {word.reading ? <Text className={styles.reading}>{word.reading}</Text> : null}
                {audioSupported ? (
                  <View
                    className={styles.speakBtn}
                    onClick={(e) => {
                      e.stopPropagation?.();
                      speakWord(word.term);
                    }}
                  >
                    <Text className={styles.speakBtnText}>🔊 {t('learn.speakPlay')}</Text>
                  </View>
                ) : null}
                <Text className={styles.flipHint}>{t('learn.tapToFlip')}</Text>
              </View>
            ) : (
              <View className={styles.cardBack}>
                <Text className={styles.meaning}>{word.meaning}</Text>
                <Text className={styles.example}>{word.example}</Text>
                <Text className={styles.exampleCn}>{word.exampleCn}</Text>
              </View>
            )}
          </View>
        </View>

        {/* 自测按钮 */}
        <View className={styles.actions}>
          <Text className={styles.btnGhost} onClick={() => handleMark(false)}>
            {t('learn.notYet')}
          </Text>
          <Text className={styles.btnPrimary} onClick={() => handleMark(true)}>
            {t('learn.gotIt')}
          </Text>
        </View>
        <Text className={styles.masteredCount}>
          {t('learn.sessionMastered', { count: learned.size, total: words.length })}
        </Text>
        {/* 「还没记住」的词如实说清楚（掌握集不变，遗忘另记并排进复习） */}
        {forgotten.size > 0 ? (
          <Text className={styles.masteredCount}>
            {learnText(uiLang, 'forgottenHint', { n: forgotten.size })}
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SubPageHeader fallbackUrl='/pages/learn/index' />
      <View className={styles.header}>
        {/* ★ 2026-11-29（P1-7）：课程名此前是中文常量，英文界面下漏中文 ⇒ 按界面语言取 */}
        <Text className={styles.courseTitle}>{learnCourseTitle(course, uiLang)}</Text>
        {mode === 'words' && !finished && word ? (
          <Text className={styles.counter}>
            {index + 1}/{activeWords.length}
          </Text>
        ) : null}
      </View>

      {/* 四模式 Tab */}
      <View className={styles.modeBar}>
        {tabs.map((tab) => (
          <View
            key={tab.id}
            className={classnames(styles.modeTab, mode === tab.id && styles.modeTabActive)}
            style={mode === tab.id ? { borderColor: accentText, color: accentText } : undefined}
            onClick={() => switchMode(tab.id)}
          >
            <Text>
              {tab.icon} {tab.label}
            </Text>
          </View>
        ))}
      </View>

      {/* U-02：key=mode 使切 Tab 时内容区重挂载并播放 160ms 淡入过渡 */}
      <View key={mode} className={styles.modeContent}>
        {mode === 'words' ? (
          renderWordsMode()
        ) : mode === 'grammar' ? (
          <GrammarDrill
            key={`g-${course.id}`}
            course={course}
            accent={lang.accent}
            accentText={accentText}
            best={getDrillScore(course.id, 'grammar')}
          />
        ) : mode === 'writing' ? (
          <WritingDrill
            key={`w-${course.id}`}
            course={course}
            accent={lang.accent}
            accentText={accentText}
            best={getDrillScore(course.id, 'writing')}
          />
        ) : mode === 'listening' ? (
          audioSupported ? (
            <ListeningDrill
              key={`l-${course.id}`}
              course={course}
              accent={lang.accent}
              accentText={accentText}
              ttsLang={ttsLang}
              best={getDrillScore(course.id, 'listening')}
            />
          ) : (
            <EmptyState icon='🔇' title={t('learn.ttsUnsupportedTitle')} hint={t('learn.ttsUnsupported')} />
          )
        ) : (
          <SpeakingDrill
            key={`s-${course.id}`}
            course={course}
            langId={langId}
            accent={lang.accent}
            accentText={accentText}
            best={getDrillScore(course.id, 'speaking')}
            audioSupported={audioSupported}
          />
        )}
      </View>
    </View>
  );
}

export default LearnDetailPage;
