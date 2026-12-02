import { useCallback, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useDidShow, useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import { LEARN_LANGS, type LearnLangId, type LearnWord } from '@/data/learn';
import {
  getDailyWordQueue,
  getLangWordStats,
  gradeWord,
  checkInToday,
  addXp,
  nextQueueAfterGrade
} from '@/utils/learn';
import { useT } from '@/store/language';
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
 */
function LearnWordsPage() {
  const t = useT();
  const router = useRouter();
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();

  const langId = (router.params.lang || 'en') as LearnLangId;
  const lang = LEARN_LANGS.find((l) => l.id === langId) || LEARN_LANGS[0];

  const [queue, setQueue] = useState<LearnWord[]>([]);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [done, setDone] = useState(0);
  const [mastered, setMastered] = useState(0);
  const [combo, setCombo] = useState(0);
  const [finished, setFinished] = useState(false);

  /** 组装今天的队列：到期复习优先，再接新词 */
  const buildQueue = useCallback(() => {
    const q = getDailyWordQueue(langId);
    const list = [...q.reviewWords, ...q.newWords];
    setQueue(list);
    setIndex(0);
    setFlipped(false);
    setDone(0);
    setMastered(0);
    setCombo(0);
    setFinished(list.length === 0);
    if (list.length === 0) {
      // 没有到期的词也没有新词时，如实说明（而不是空白页）
      setFinished(true);
    }
  }, [langId]);

  useDidShow(() => {
    buildQueue();
  });

  const stats = useMemo(() => getLangWordStats(langId), [langId, queue.length]);
  const current = queue[index];

  const handleGrade = (grade: 'forgot' | 'hard' | 'good' | 'easy') => {
    if (!current) return;
    const q = getDailyWordQueue(langId);
    gradeWord(current.id, grade, q.courseOf[current.id]);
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

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/learn/index' });
  }, []);

  const total = queue.length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.topBar}>
        <View className={styles.backButton} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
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
        {combo > 1 ? <Text className={styles.combo}>🔥 ×{combo}</Text> : null}
      </View>

      {finished ? (
        <View className={styles.finishCard}>
          <Text className={styles.finishIcon}>🎉</Text>
          <Text className={styles.finishTitle}>{t('learnWords.finishTitle')}</Text>
          <Text className={styles.finishSub}>
            {t('learnWords.finishMastered', { mastered: mastered, total: total })}
          </Text>
          <Text className={styles.finishSub}>{t('learnWords.finishHint')}</Text>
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
            <View className={styles.primaryBtn} onClick={buildQueue}>
              <Text className={styles.primaryBtnText}>{t('learnWords.again')}</Text>
            </View>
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
