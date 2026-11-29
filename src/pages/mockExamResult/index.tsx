/**
 * pages/mockExamResult —— 模拟考试结果。
 *
 * 判分复用题库 gradeAnswer；答错的题**同时写入错题本**（与题库单题作答同一条链路），
 * 这样「模拟考 → 错题本 → 重做」是连着的。
 */
import { useEffect, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { appStorage } from '@/utils/appStorage';
import { loadMockExamSession, gradeMockExam, type MockExamSession, type MockExamResult } from '@/data/mockExam';
import { loadStoredReview, reviewWrongAnswers, saveStoredReview, type ReviewItem } from '@/services/mockReview';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { formatAnswerKey } from '@/utils/questionBankGrading';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import styles from '@/pages/questionBank/shared.module.scss';
import FlowNextSteps from '@/components/FlowNextSteps';

export default function MockExamResultPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [session, setSession] = useState<MockExamSession | null>(null);
  const [result, setResult] = useState<MockExamResult | null>(null);
  const [missing, setMissing] = useState(false);
  /* AI 错题讲解（2026-11-16）：交卷后自动跑，只讲答错的题。
   * 状态三态显式区分，失败必须让用户看见 —— 不能让「讲解区空着」被理解成「我没有错题」。 */
  const [reviews, setReviews] = useState<Record<string, string>>({});
  const [rvState, setRvState] = useState<'idle' | 'busy' | 'fail' | 'done'>('idle');
  const [rvMsg, setRvMsg] = useState('');
  /** 错题清单只在判分时算一次；「获取讲解」按钮显式触发，不再进页面就花钱 */
  const [wrongItems, setWrongItems] = useState<ReviewItem[]>([]);

  useEffect(() => {
    const s = loadMockExamSession(appStorage());
    if (!s) {
      setMissing(true);
      return;
    }
    setSession(s);
    const r = gradeMockExam(s.questions, s.responses, s.plan.scorePerQuestion);
    setResult(r);
    // 只讲错题；全对时没有可讲的，不花这次调用
    const wrong = r.details.filter((d) => !d.correct);
    setWrongItems(wrong);
    if (!wrong.length) {
      setRvState('done');
    } else {
      // 同一张卷再进来：先用已存的讲解，绝不重复调用模型（2026-11-19）
      const saved = loadStoredReview(s.id);
      if (saved && Object.keys(saved.byId).length) {
        setReviews(saved.byId);
        setRvState('done');
        if (saved.count < wrong.length) {
          setRvMsg(t('mock.aiReviewPartial', { n: String(saved.count), total: String(wrong.length) }));
        }
      }
      // 否则留在 idle：等用户明确点「获取 AI 讲解」再调用
    }
    try {
      const progress = createQuestionBankProgress(appStorage());
      for (const d of r.details) progress.record(d.question.id, d.correct);
    } catch (err) {
      // 写不进错题本不该让整张成绩页失败 —— 如实留痕，其余照常展示
      console.error('[MockExam] progress write failed:', err);
    }
    /* 依赖数组刻意留空：这个 effect 是「进页面判分一次」。
     * 把 t 加进来会在语言切换/重渲染时重跑 —— 那会重新调一次 AI 讲解（花钱且重复）。
     * 代价是切换语言后本页文案不即时刷新，可接受（用户重进页面就好）。 */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 显式触发讲解（不再进页面自动调用）；成功结果按场次存，二次进入复用 */
  const startReview = () => {
    if (!session || rvState === 'busy' || !wrongItems.length) return;
    setRvState('busy');
    void reviewWrongAnswers(wrongItems)
      .then((out) => {
        if (out.ok) {
          setReviews(out.result.byId);
          saveStoredReview(session.id, out.result);
          setRvState('done');
          if (out.result.count < wrongItems.length) {
            setRvMsg(t('mock.aiReviewPartial', { n: String(out.result.count), total: String(wrongItems.length) }));
          }
        } else {
          setRvState('fail');
          setRvMsg(
            out.reason === 'quota'
              ? t('mock.aiReviewNoAi')
              : out.reason === 'unsafe'
                ? t('mock.aiReviewUnsafe')
                : out.reason === 'ai-unavailable'
                  ? t('mock.aiReviewNoAi')
                  : t('mock.aiReviewFail')
          );
        }
      })
      .catch(() => {
        setRvState('fail');
        setRvMsg(t('mock.aiReviewFail'));
      });
  };

  const myAnswer = (response: unknown): string => {
    if (response === null || response === undefined) return t('mock.unanswered');
    if (typeof response === 'boolean') return response ? t('qb.true') : t('qb.false');
    if (Array.isArray(response)) return response.join(', ');
    return String(response);
  };

  const usedSec = useMemo(() => {
    if (!session || !session.finishedAt) return 0;
    return Math.max(0, Math.round((session.finishedAt - session.startedAt) / 1000));
  }, [session]);

  const back = () => {
    Taro.reLaunch({ url: '/pages/questionBank/index' });
  };

  const goClassroom = () => {
      const res = openClassroom();
      if (res === 'unsupported') Taro.showToast({ title: t('partner.classroomUnsupported'), icon: 'none', duration: 3000 });
      if (res === 'failed') Taro.showToast({ title: t('partner.classroomOpenFail'), icon: 'none' });
    };

  if (missing || !session || !result) {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('mock.resultMissing')}</Text>
          <View className={styles.retry} onClick={back} {...pressableProps(t('mock.backToBank'))}>
            <Text className={styles.retryText}>{t('mock.backToBank')}</Text>
          </View>
        </View>
      </View>
    );
  }

  const mm = String(Math.floor(usedSec / 60)).padStart(2, '0');
  const ss = String(usedSec % 60).padStart(2, '0');

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={back} {...pressableProps(t('mock.backToBank'))}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('mock.backToBank')}</Text>
        </View>
        <Text className={styles.title}>{t('mock.resultTitle')}</Text>
      </View>

      <View className={styles.result}>
        <Text className={result.pass ? styles.resultGood : styles.resultBad}>
          {t(result.pass ? 'mock.pass' : 'mock.fail')}
        </Text>
        <Text className={styles.countValue}>
          {result.score} / {result.totalScore}
        </Text>
        <View className={styles.counts}>
          <View className={styles.countItem}>
            <Text className={styles.countValue}>{result.correctCount}/{result.total}</Text>
            <Text className={styles.countLabel}>{t('mock.correct')}</Text>
          </View>
          <View className={styles.countItem}>
            <Text className={styles.countValue}>
              {mm}:{ss}
            </Text>
            <Text className={styles.countLabel}>{t('mock.used')}</Text>
          </View>
          <View className={styles.countItem}>
            <Text className={styles.countValue}>{session.plan.passScore}</Text>
            <Text className={styles.countLabel}>{t('mock.passLine')}</Text>
          </View>
        </View>
      </View>

      <Text className={styles.stateDesc}>{session.plan.title}</Text>
      <Text className={styles.stateDesc}>{session.plan.sourceNote}</Text>

      {/* AI 讲解：用户明确点才调用模型；已有结果时不再出现按钮（2026-11-19） */}
      {rvState === 'idle' && wrongItems.length ? (
        <View className={styles.actionRow} onClick={startReview} {...pressableProps(t('mock.aiReviewStart'))}>
          <Text className={styles.actionText}>✨ {t('mock.aiReviewStart')}</Text>
        </View>
      ) : null}
      {/* AI 讲解状态：busy / fail / 部分成功 都要可见 */}
      {rvState === 'busy' ? (
        <Text className={styles.stateDesc}>{t('mock.aiReviewBusy')}</Text>
      ) : rvState === 'fail' ? (
        <Text className={styles.stateDesc}>{rvMsg || t('mock.aiReviewFail')}</Text>
      ) : rvState === 'done' && Object.keys(reviews).length ? (
        <>
          <Text className={styles.stateDesc}>{t('mock.aiReviewNote')}</Text>
          {rvMsg ? <Text className={styles.stateDesc}>{rvMsg}</Text> : null}
        </>
      ) : null}

      {/* 逐题明细 */}
      {result.details.map((d, i) => (
        <View key={d.question.id} className={styles.card}>
          <View className={styles.meta}>
            <Text className={styles.badge}>{t('mock.qno', { n: i + 1, total: result.total })}</Text>
            <Text className={styles.badge}>{d.question.subject}</Text>
            <Text className={d.correct ? styles.resultGood : styles.resultBad}>
              {t(d.correct ? 'qb.correct' : 'qb.wrong')}
            </Text>
          </View>
          <Text className={styles.stem}>{d.question.stem}</Text>
          <Text className={styles.detailRow}>
            {t('mock.mine')}：{myAnswer(d.response)} · {t('qb.answerKey')}：{formatAnswerKey(d.question)}
          </Text>
          {d.question.explanation ? (
            <>
              <Text className={styles.badge}>{t('qb.explanationTitle')}</Text>
              <Text className={styles.detailRow}>{d.question.explanation}</Text>
            </>
          ) : null}
          {/* AI 只讲错题；答对的题不重复讲，避免刷屏 */}
          {!d.correct && reviews[d.question.id] ? (
            <>
              <Text className={styles.badge}>{t('mock.aiReview')}</Text>
              <Text className={styles.detailRow}>{reviews[d.question.id]}</Text>
            </>
          ) : null}
        </View>
      ))}

      <View className={styles.classroom} onClick={() => void goClassroom()} {...pressableProps(t('qb.classroomCta'))}>
        <Text className={styles.classroomTitle}>{t('mock.classroomAfter')} →</Text>
        <Text className={styles.classroomDesc}>{t('qb.classroomHint')}</Text>
      </View>

      <View className={styles.actions}>
        <View className={styles.secondaryBtn} onClick={back} {...pressableProps(t('mock.backToBank'))}>
          <Text>{t('mock.backToBank')}</Text>
        </View>
      </View>
      <FlowNextSteps from='mockExamResult' />
    </View>
  );
}
