/**
 * pages/mockExamResult —— 模拟考试结果。
 *
 * 判分复用题库 gradeAnswer；答错的题**同时写入错题本**（与题库单题作答同一条链路），
 * 这样「模拟考 → 错题本 → 重做」是连着的。
 */
import { useEffect, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import { useT } from '@/store/language';
import { appStorage } from '@/utils/appStorage';
import {
  loadMockExamSession,
  gradeMockExam,
  saveMockExamSession,
  type MockExamSession,
  type MockExamResult,
  type MockExamDetail
} from '@/data/mockExam';
import { loadStoredReview, reviewWrongAnswers, saveStoredReview, type ReviewItem } from '@/services/mockReview';
import { submitAndRank, RANK_MIN_SAMPLE, type RankResult } from '@/services/mockRank';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { formatAnswerKey, isResponseComplete } from '@/utils/questionBankGrading';
import { runtimeIsEn } from '@/utils/langRuntime';
import type { QuestionBankStorage } from '@/data/questionBankRepo';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import styles from '@/pages/questionBank/shared.module.scss';

/**
 * 判分后的会话：多一个 `graded` 标记。
 *
 * ★ 2026-11-29 审计 P1-5：改前是什么行为 ——
 *   结果页 useEffect([]) 每次进入都把整卷 20 条 progress.record() 写一遍；
 *   session 用**全局单键** `mock-exam-session` 且**从不消费**
 *   ⇒ H5 刷新 / 后退再进 ⇒ 同一批题 attempts 再 +1、wrongCount 再 +1
 *   ⇒ 正确率被稀释、错题本翻倍；而且**未作答的题也按错记入错题本**。
 * 改后：判分后写 `graded: true` ⇒ 二次进入跳过记账（幂等）；未作答单列、不计入错题。
 */
type GradedMockExamSession = MockExamSession & { graded?: boolean };

/**
 * 判分后记账（幂等 + 未作答单列）。可被门禁直接调用。
 *
 * @param storage  本机存储（注入 ⇒ 门禁能用假存储跑）
 * @param session  本次考试会话
 * @param details  判分后的逐题明细
 */
export function recordMockExamProgress(
  storage: QuestionBankStorage,
  session: GradedMockExamSession,
  details: MockExamDetail[]
): { recorded: boolean; recordedIds: string[]; unansweredIds: string[]; error: string | null } {
  const answered = details.filter((d) => isResponseComplete(d.question, d.response));
  const unanswered = details.filter((d) => !isResponseComplete(d.question, d.response));
  const unansweredIds = unanswered.map((d) => d.question.id);
  // 已经判过分 ⇒ 不再重复记账（改前这里没有任何幂等标记）
  if (session.graded) {
    return { recorded: false, recordedIds: [], unansweredIds, error: null };
  }
  try {
    const progress = createQuestionBankProgress(storage);
    // ★ 2026-12-09：带上题型（分题型正确率用）。未作答的题仍按原口径**不记** ——
    //   它们不是"放弃的那次"，而是"没答到"，混进来会把正确率拉成假的低值。
    for (const d of answered) progress.record(d.question.id, d.correct, { type: d.question.type });
    const marked: GradedMockExamSession = { ...session, graded: true };
    saveMockExamSession(storage, marked);
    return { recorded: true, recordedIds: answered.map((d) => d.question.id), unansweredIds, error: null };
  } catch (err) {
    // 写不进错题本不该让整张成绩页失败 —— 如实留痕，其余照常展示
    const message = err instanceof Error ? err.message : String(err);
    console.error('[MockExam] progress write failed:', err);
    return { recorded: false, recordedIds: [], unansweredIds, error: message };
  }
}

/**
 * 结果页页内字典（2026-12-03）：不往 language.ts 里插键 —— 那个文件长期被多条线同时改，
 * 就地放一份（同款范式见 questionBank 的 QB_PAGE_TEXT）。
 */
const RESULT_TEXT: Record<'zh' | 'en', {
  title: string;
  of: (wrong: number, total: number) => string;
  rankCta: string;
  rankLoading: string;
  rankError: string;
  rankThin: (sample: number) => string;
  rankPct: (pct: number, sample: number) => string;
  rankPrivacy: string;
}> = {
  zh: {
    title: '本次错在这些知识点',
    of: (w, t) => `${w}/${t} 题错`,
    rankCta: '看看我这次排在哪',
    rankLoading: '正在统计…',
    rankError: '排名暂时拿不到（网络或服务问题），题目与成绩不受影响。',
    rankThin: (n) => `还差 ${Math.max(0, RANK_MIN_SAMPLE - n)} 人凑够样本，暂时不显示排名`,
    rankPct: (pct, n) => `你超过了 ${pct}% 的考生（共 ${n} 人）`,
    rankPrivacy: '只上传「体系 / 学科 / 分数」，不含任何身份信息；不上传也不影响成绩。'
  },
  en: {
    title: 'Topics you missed in this paper',
    of: (w, t) => `${w}/${t} wrong`,
    rankCta: 'Where do I stand?',
    rankLoading: 'Counting…',
    rankError: 'Ranking is unavailable right now (network or service). Your score is unaffected.',
    rankThin: (n) => `${Math.max(0, RANK_MIN_SAMPLE - n)} more needed before a ranking is shown`,
    rankPct: (pct, n) => `You beat ${pct}% of test takers (n=${n})`,
    rankPrivacy: 'Uploads only system / subject / score — no identity. Skipping it does not affect your score.'
  }
};

export function MockExamResultView({ id }: { id: string }) {
  const t = useT();
  /** URL 上的卷 id（考试页交卷时带上）：用来校验「这份结果是不是这一卷的」 */
  const routeId = String(id || '').trim();
  const [session, setSession] = useState<MockExamSession | null>(null);
  const [result, setResult] = useState<MockExamResult | null>(null);
  const [missing, setMissing] = useState(false);
  const copy = RESULT_TEXT[runtimeIsEn() ? 'en' : 'zh'];
  /* 匿名排名（2026-12-03）：**用户点了才上传** —— 不点就不产生任何网络请求，
     这样「要不要参与」由用户自己决定，而不是默认替他上传。 */
  const [rankState, setRankState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [rank, setRank] = useState<RankResult | null>(null);
  /* AI 错题讲解（2026-11-16）：交卷后自动跑，只讲答错的题。
   * 状态三态显式区分，失败必须让用户看见 —— 不能让「讲解区空着」被理解成「我没有错题」。 */
  const [reviews, setReviews] = useState<Record<string, string>>({});
  const [rvState, setRvState] = useState<'idle' | 'busy' | 'fail' | 'done'>('idle');
  const [rvMsg, setRvMsg] = useState('');
  /** 错题清单只在判分时算一次；「获取讲解」按钮显式触发，不再进页面就花钱 */
  const [wrongItems, setWrongItems] = useState<ReviewItem[]>([]);
  /** ★ 2026-11-29（P1-5）：未作答的题单列（不算错、不进错题本） */
  const [unansweredIds, setUnansweredIds] = useState<string[]>([]);

  useEffect(() => {
    let s: GradedMockExamSession | null = null;
    try {
      s = loadMockExamSession(appStorage()) as GradedMockExamSession | null;
    } catch (err) {
      console.error('[MockExam] session read failed:', err);
    }
    if (!s) {
      setMissing(true);
      return;
    }
    // ★ 按 id 校验：URL 上的卷 id 必须与存储里的会话一致（改前完全不校验，
    //   任何一次进入结果页都会把「上一次那卷」重新判分并重新记账）。
    if (routeId && s.id !== routeId) {
      setMissing(true);
      return;
    }
    setSession(s);
    const r = gradeMockExam(s.questions, s.responses, s.plan.scorePerQuestion);
    setResult(r);
    // 只讲错题；**未作答不算错**（改前未作答的题被当成错题，既进错题本又要花钱讲）
    const wrong = r.details.filter((d) => !d.correct && isResponseComplete(d.question, d.response));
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
      // 记账：幂等（会话已判过分就跳过）+ 未作答单列不计入错题
      const outcome = recordMockExamProgress(appStorage(), s, r.details);
      setUnansweredIds(outcome.unansweredIds);
    } catch (err) {
      console.error('[MockExam] record failed:', err);
    }
    /* 依赖数组刻意留空：这个 effect 是「进页面判分一次」。
     * 把 t 加进来会在语言切换/重渲染时重跑 —— 那会重新调一次 AI 讲解（花钱且重复）。
     * 代价是切换语言后本页文案不即时刷新，可接受（用户重进页面就好）。
     * ★ 2026-11-29：路由 id 只在挂载时读一次（与 routeId 常量一致，不需要进依赖）。 */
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

  /* 本次错在哪些知识点（2026-12-03）：结果页原来只有总分和逐题对错，
     用户看完不知道「这次到底哪个知识点没拿下」—— 这是模考报告最该回答的一句。
     口径：未作答计入题数但不计错（与判分、错题本同一套语义）。 */
  const tagBreakdown = useMemo(() => {
    if (!result) return [] as Array<{ tag: string; total: number; wrong: number }>;
    const acc = new Map<string, { total: number; wrong: number }>();
    for (const d of result.details) {
      for (const tg of d.question.knowledgeTags || []) {
        const cur = acc.get(tg) || { total: 0, wrong: 0 };
        cur.total += 1;
        if (!d.correct && isResponseComplete(d.question, d.response)) cur.wrong += 1;
        acc.set(tg, cur);
      }
    }
    return [...acc.entries()]
      .map(([tag, v]) => ({ tag, total: v.total, wrong: v.wrong }))
      .filter((x) => x.wrong > 0)
      .sort((a, b) => b.wrong - a.wrong || b.total - a.total);
  }, [result]);

  /**
   * 点知识点 → 题库已按「体系 + 学科 + 知识点」筛好，直接开始补。
   * 体系/学科取自题目快照第一题（MockExamPlan 里没有这两个字段，卷面按 binding 组卷，同学科同学系）。
   */
  const goTag = (tg: string) => {
    const first = session?.questions[0];
    if (!first) return;
    Taro.navigateTo({
      url: `/pages/questionBank/index?system=${encodeURIComponent(first.examSystem)}&subject=${encodeURIComponent(
        first.subject
      )}&tag=${encodeURIComponent(tg)}`
    }).catch((err) => console.warn('[MockExamResult] goTag failed:', err));
  };

  /**
   * 匿名排名：点按钮才上传。
   * 传的是**得分 / 满分**（不是题数）—— 不同卷子每题分值可能不同，用得分率才可比。
   */
  const submitRank = () => {
    const first = session?.questions[0];
    if (!result || !first || rankState === 'loading') return;
    setRankState('loading');
    void submitAndRank({
      examSystem: first.examSystem,
      subject: first.subject,
      score: result.score,
      total: result.totalScore
    }).then((r) => {
      if (!r) {
        setRankState('error');
        return;
      }
      setRank(r);
      setRankState('done');
    });
  };

  const usedSec = useMemo(() => {    if (!session || !session.finishedAt) return 0;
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
      <View className={styles.state}>
        <Text className={styles.stateIcon}>📄</Text>
        <Text className={styles.stateTitle}>{t('mock.resultMissing')}</Text>
        <View className={styles.retry} onClick={back} {...pressableProps(t('mock.backToBank'))}>
          <Text className={styles.retryText}>{t('mock.backToBank')}</Text>
        </View>
      </View>
    );
  }

  const mm = String(Math.floor(usedSec / 60)).padStart(2, '0');
  const ss = String(usedSec % 60).padStart(2, '0');

  return (
    <>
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

      {/* 本次错在哪些知识点（2026-12-03）：点一行直接去题库，已按体系+学科+知识点筛好 */}
      {tagBreakdown.length ? (
        <View className={styles.weakBlock}>
          <Text className={styles.weakTitle}>{copy.title}</Text>
          {tagBreakdown.map((x) => (
            <View
              key={x.tag}
              className={styles.weakRow}
              onClick={() => goTag(x.tag)}
              {...pressableProps(`${x.tag} ${copy.of(x.wrong, x.total)}`)}
            >
              <Text className={styles.weakName}>{x.tag}</Text>
              <Text className={styles.weakMeta}>{copy.of(x.wrong, x.total)}</Text>
              <Text className={styles.weakGo}>›</Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* 匿名排名：默认不发起任何请求，用户点了才上传（2026-12-03） */}
      <View className={styles.rankBlock}>
        {rankState === 'idle' ? (
          <View className={styles.actionRow} onClick={submitRank} {...pressableProps(copy.rankCta)}>
            <Text className={styles.actionText}>📊 {copy.rankCta}</Text>
          </View>
        ) : null}
        {rankState === 'loading' ? <Text className={styles.stateDesc}>{copy.rankLoading}</Text> : null}
        {rankState === 'error' ? <Text className={styles.stateDesc}>{copy.rankError}</Text> : null}
        {rankState === 'done' && rank ? (
          <Text className={styles.rankResult}>
            {rank.pct === null ? copy.rankThin(rank.sample) : copy.rankPct(rank.pct, rank.sample)}
          </Text>
        ) : null}
        <Text className={styles.rankPrivacy}>{copy.rankPrivacy}</Text>
      </View>

      <Text className={styles.stateDesc}>{session.plan.title}</Text>
      <Text className={styles.stateDesc}>{session.plan.sourceNote}</Text>
      {/* 未作答单列（不算错、不进错题本）—— 如实告诉用户哪几题没做 */}
      {unansweredIds.length > 0 ? (
        <Text className={styles.stateDesc}>
          {t('mock.unanswered')}：{unansweredIds.length}
        </Text>
      ) : null}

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
      {result.details.map((d, i) => {
        /* ★ 未作答单列：改前未作答的题会被判成「答错」并进错题本（P1-5） */
        const unanswered = !isResponseComplete(d.question, d.response);
        return (
        <View key={d.question.id} className={styles.card}>
          <View className={styles.meta}>
            <Text className={styles.badge}>{t('mock.qno', { n: i + 1, total: result.total })}</Text>
            <Text className={styles.badge}>{d.question.subject}</Text>
            {unanswered ? (
              <Text className={styles.badge}>{t('mock.unanswered')}</Text>
            ) : (
              <Text className={d.correct ? styles.resultGood : styles.resultBad}>
                {t(d.correct ? 'qb.correct' : 'qb.wrong')}
              </Text>
            )}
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
        );
      })}

      <View className={styles.classroom} onClick={() => void goClassroom()} {...pressableProps(t('qb.classroomCta'))}>
        <Text className={styles.classroomTitle}>{t('mock.classroomAfter')} →</Text>
        <Text className={styles.classroomDesc}>{t('qb.classroomHint')}</Text>
      </View>

      <View className={styles.actions}>
        <View className={styles.secondaryBtn} onClick={back} {...pressableProps(t('mock.backToBank'))}>
          <Text>{t('mock.backToBank')}</Text>
        </View>
      </View>
    </>
  );
}

/** 兼容壳：旧路由 → mockExam?view=result&id=…（v4 IA M-5） */
export default function MockExamResultPage() {
  const router = useRouter();
  const id = router.params.id || '';
  const target = '/pages/mockExam/index?view=result';

  useEffect(() => {
    Taro.redirectTo({ url: id ? `${target}&id=${encodeURIComponent(id)}` : target }).catch((err) => {
      console.warn('[MockExamResult] redirect to mockExam failed:', err);
      Taro.reLaunch({ url: '/pages/questionBank/index' }).catch(() => {});
    });
  }, [id, target]);

  return <View />;
}
