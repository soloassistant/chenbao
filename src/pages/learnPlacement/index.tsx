import { useMemo, useRef, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import SubPageHeader from '@/components/SubPageHeader';
import { LEARN_LANGS } from '@/data/learn';
import { buildPlacement, scorePlacement, rankOf, type PlacementOutcome } from '@/data/placement';
import { readLearnStore, type LearnLangId } from '@/utils/learn';
import { useT, useLanguageStore } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import styles from './index.module.scss';

type Phase = 'intro' | 'quiz' | 'result';

/**
 * 定级测评页（2026-12-03）。
 *
 * 为什么需要它：课程只到 N3 / B1 / TOPIK 3 级，用户进来却只能从第一课开始
 * （原来连"我该从哪学"都无从判断）。9 道词义题给出一个起点，比让人从头翻课有用。
 *
 * 三条边界写在界面上，不能只在代码注释里：
 *   ① 是词义速测，不是正式考试成绩；
 *   ② 课程到顶时直说「已超过当前覆盖」，不虚构 N2/N1 课程；
 *   ③ 雅思/托福是 CEFR 参考区间，标「参考」。
 */
function LearnPlacementPage() {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang);
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const router = useRouter();

  const rawLang = String(router.params.lang || '');
  const langId = (['en', 'ja', 'ko'].includes(rawLang) ? rawLang : readLearnStore().activeLang || 'en') as LearnLangId;
  const lang = LEARN_LANGS.find((l) => l.id === langId) || LEARN_LANGS[0];
  const isEn = uiLang === 'en';

  const questions = useMemo(() => buildPlacement(langId), [langId]);
  const [phase, setPhase] = useState<Phase>('intro');
  const [idx, setIdx] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<PlacementOutcome | null>(null);

  /**
   * 答案存 ref 而不是 state：最后一题点完「看结果」时，setState 还没落到
   * 下一次渲染的 answers 上，读 state 会漏掉最后一题。
   */
  const answersRef = useRef<Record<string, string>>({});

  const q = questions[idx];
  const isLast = idx + 1 >= questions.length;

  const pick = (opt: string) => {
    if (picked !== null || !q) return;
    answersRef.current[q.id] = opt;
    setPicked(opt);
  };

  const next = () => {
    if (isLast) {
      setOutcome(scorePlacement(langId, answersRef.current));
      setPhase('result');
      return;
    }
    setIdx(idx + 1);
    setPicked(null);
  };

  const restart = () => {
    answersRef.current = {};
    setIdx(0);
    setPicked(null);
    setOutcome(null);
    setPhase('quiz');
  };

  const goStart = () => {
    if (!outcome) return;
    Taro.navigateTo({ url: `/pages/learnDetail/index?courseId=${outcome.courseId}` }).catch((err) =>
      console.warn('[Placement] navigate failed:', err)
    );
  };

  /** 档位主展示：日语看 JLPT，韩语看 TOPIK，英语看 CEFR（雅思托福另列） */
  const rank = outcome ? rankOf(outcome.rankLevelId || outcome.levelId) : {};
  /** 介绍页显示体系名（结果页才显示档位） */
  const systemName = langId === 'ja' ? 'JLPT' : langId === 'ko' ? 'TOPIK' : 'CEFR';
  /**
   * 档位取值优先级：体系档位 > 级别名 > 占位符。
   * 会话教材的「开口篇 / 表达篇」没有 JLPT/CEFR 映射 —— 不能编一个，
   * 退回级别本身的名字，用户至少知道自己落在哪个单元。
   */
  const systemRank = langId === 'ja' ? rank.jlpt : langId === 'ko' ? rank.topik : rank.cefr;
  const primaryRank = outcome?.belowEntry
    ? t('placement.rankBelow')
    : systemRank ||
      (outcome ? (isEn ? outcome.levelNameEn : outcome.levelName) : '') ||
      t('placement.rankUnknown');
  const hasScoreRef = langId === 'en' && (rank.ielts || rank.toefl);

  return (
    <View className={themeModeClass(resolved)} style={brandVars(theme, resolved)}>
      <SubPageHeader fallbackUrl='/pages/learn/index' />

      {/* ── 介绍 ── */}
      {phase === 'intro' ? (
        <View className={styles.page}>
          <Text className={styles.badge}>🎯 {t('placement.title')}</Text>
          <Text className={styles.title}>{t('placement.introTitle')}</Text>
          <Text className={styles.desc}>{t('placement.introDesc', { n: questions.length })}</Text>

          <View className={styles.factCard}>
            <View className={styles.factRow}>
              <Text className={styles.factNum}>{questions.length}</Text>
              <Text className={styles.factLabel}>{t('placement.factQuestions')}</Text>
            </View>
            <View className={styles.factDivider} />
            <View className={styles.factRow}>
              <Text className={styles.factNum}>{new Set(questions.map((x) => x.levelKey)).size}</Text>
              <Text className={styles.factLabel}>{t('placement.factLevels')}</Text>
            </View>
            <View className={styles.factDivider} />
            <View className={styles.factRow}>
              <Text className={styles.factNum}>{systemName}</Text>
              <Text className={styles.factLabel}>{t('placement.factSystem')}</Text>
            </View>
          </View>

          <Text className={styles.note}>{t('placement.introNote')}</Text>
          {/* 英文界面下词义仍是中文（课程语料没有英文释义）—— 必须说出来，
              不能让英文用户点进来以为这是一套英文题。 */}
          {isEn && t('placement.enMeaningNote') ? (
            <Text className={styles.note}>{t('placement.enMeaningNote')}</Text>
          ) : null}
          <View className={styles.btnPrimary} onClick={() => setPhase('quiz')}>
            <Text className={styles.btnTextOn}>{t('placement.start')}</Text>
          </View>
        </View>
      ) : null}

      {/* ── 答题 ── */}
      {phase === 'quiz' && q ? (
        <View className={styles.page}>
          <View className={styles.quizHead}>
            <Text className={styles.quizProgress}>{t('placement.progress', { n: idx + 1, total: questions.length })}</Text>
            <View className={styles.progressTrack}>
              <View
                className={styles.progressFill}
                style={{ width: `${((idx + 1) / questions.length) * 100}%`, background: lang.accent }}
              />
            </View>
          </View>

          <View className={styles.termCard}>
            <Text className={styles.term} style={{ color: lang.accent }}>
              {q.term}
            </Text>
            {q.reading ? <Text className={styles.reading}>{q.reading}</Text> : null}
            <Text className={styles.pickHint}>{t('placement.pickHint')}</Text>
          </View>

          <View className={styles.options}>
            {q.options.map((opt) => {
              const chosen = picked === opt;
              const isAnswer = opt === q.answer;
              const revealed = picked !== null;
              return (
                <View
                  key={opt}
                  className={[
                    styles.option,
                    revealed && isAnswer ? styles.optionRight : '',
                    revealed && chosen && !isAnswer ? styles.optionWrong : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => pick(opt)}
                >
                  <Text className={styles.optionText}>{opt}</Text>
                  {revealed && isAnswer ? <Text className={styles.optionMark}>✓</Text> : null}
                  {revealed && chosen && !isAnswer ? <Text className={styles.optionMark}>✕</Text> : null}
                </View>
              );
            })}
          </View>

          {picked !== null ? (
            <View className={styles.feedback}>
              <Text className={picked === q.answer ? styles.fbRight : styles.fbWrong}>
                {picked === q.answer ? t('placement.correct') : t('placement.wrong')}
              </Text>
              {picked !== q.answer ? (
                <Text className={styles.fbAnswer}>{t('placement.answerIs', { answer: q.answer })}</Text>
              ) : null}
            </View>
          ) : null}

          {picked !== null ? (
            <View className={styles.btnPrimary} onClick={next}>
              <Text className={styles.btnTextOn}>{isLast ? t('placement.seeResult') : t('placement.next')}</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* ── 结果 ── */}
      {phase === 'result' && outcome ? (
        <View className={styles.page}>
          <Text className={styles.badge}>✅ {t('placement.resultTitle')}</Text>

          <View className={styles.rankCard}>
            <Text className={styles.rankLabel}>{t('placement.levelLabel')}</Text>
            <Text className={styles.rankMain} style={{ color: lang.accent }}>
              {primaryRank || t('placement.rankUnknown')}
            </Text>
            <Text className={styles.rankSub}>{t('placement.scoreLine', { correct: outcome.correct, total: outcome.total })}</Text>
            {outcome.atCeiling ? (
              <Text className={styles.rankCeiling}>
                {t('placement.ceiling', {
                  level: isEn ? outcome.topLevelNameEn : outcome.topLevelName
                })}
              </Text>
            ) : null}
          </View>

          {/* 考试体系参考：英语有雅思/托福映射，日韩展示 CEFR 对应。
              「入门以下」时不能显示 CEFR —— 档位都还没到，给区间是自相矛盾。 */}
          {!outcome.belowEntry && (hasScoreRef || rank.cefr) ? (
            <View className={styles.refCard}>
              <Text className={styles.refTitle}>{t('placement.refTitle')}</Text>
              {rank.cefr ? <Text className={styles.refLine}>CEFR {rank.cefr}</Text> : null}
              {rank.ielts ? <Text className={styles.refLine}>{t('placement.refIelts', { range: rank.ielts })}</Text> : null}
              {rank.toefl ? <Text className={styles.refLine}>{t('placement.refToefl', { range: rank.toefl })}</Text> : null}
              <Text className={styles.refNote}>{t('placement.refNote')}</Text>
            </View>
          ) : null}

          {/* 逐级结果：让用户看到「哪一级掉下来了」，而不是只有一个总分 */}
          <View className={styles.breakdown}>
            {outcome.byLevel.map((b) => (
              <View key={b.levelKey} className={styles.brRow}>
                <Text className={styles.brName}>{isEn ? b.levelNameEn : b.levelName}</Text>
                <Text className={styles.brScore}>
                  {b.correct}/{b.total}
                </Text>
                <Text className={b.passed ? styles.brPass : styles.brFail}>
                  {b.passed ? '✓' : '·'}
                </Text>
              </View>
            ))}
          </View>

          <View className={styles.fromCard}>
            <Text className={styles.fromLabel}>{t('placement.fromLabel')}</Text>
            <Text className={styles.fromTitle}>{isEn ? outcome.courseTitleEn : outcome.courseTitle}</Text>
          </View>

          <View className={styles.btnPrimary} onClick={goStart}>
            <Text className={styles.btnTextOn}>{t('placement.goStart')}</Text>
          </View>
          <View className={styles.btnGhost} onClick={restart}>
            <Text className={styles.btnGhostText}>{t('placement.retake')}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default LearnPlacementPage;
