/**
 * pages/paperSetAnswer —— 整卷作答 / 交卷 / 看答案（2026-12-10）。
 *
 * 判分口径：
 *   · objective / free(key)：自动判分，写入 questionBankProgress，答错进错题本；
 *   · free(rubric)：只展示官方评分标准，不判分，只记作答次数与用时（进 paperSetProgress）；
 *   · free(missing)：展示「暂无答案」，不判分、不计错。
 * 进度落本机：每次输入都会写 paperSetProgress，刷新后能接着答。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Textarea } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { PaperSet } from '@/types/paperSet';
import type { Question } from '@/types/questionBank';
import { createPaperSetRepo, createPaperProgressRepo } from '@/data/paperSetRepo';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { formatAnswerKey, gradeAnswer } from '@/utils/questionBankGrading';
import { pressableProps } from '@/utils/a11y';
import styles from '../questionBank/shared.module.scss';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'missing' }
  | { status: 'ready'; paper: PaperSet };

type Answers = Record<string, string>;

function statusOf(q: Question): 'key' | 'rubric' | 'missing' {
  if (q.answerStatus) return q.answerStatus;
  return q.type === 'objective' || q.type === 'single' ? 'key' : 'rubric';
}

function scored(q: Question): boolean {
  return statusOf(q) === 'key';
}

export default function PaperSetAnswerPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const router = useRouter();
  const id = router.params.id || '';
  const reviewMode = router.params.mode === 'review';
  const [view, setView] = useState<LoadState>({ status: 'loading' });
  const [answers, setAnswers] = useState<Answers>({});
  const [submitted, setSubmitted] = useState(false);
  const [results, setResults] = useState<Record<string, boolean | null>>({});
  const startRef = useRef<number>(Date.now());

  const load = useCallback(() => {
    setView({ status: 'loading' });
    void Promise.resolve().then(() => {
      try {
        const paper = createPaperSetRepo(appStorage()).getById(id);
        if (!paper) {
          setView({ status: 'missing' });
          return;
        }
        const progress = createPaperProgressRepo(appStorage()).get(id);
        const saved: Answers = {};
        for (const r of progress?.records ?? []) saved[r.questionId] = r.response;
        setAnswers(saved);
        const done = reviewMode || !!progress?.submittedAt;
        setSubmitted(done);
        if (done) {
          const mapped: Record<string, boolean | null> = {};
          for (const q of paper.questions) {
            const r = progress?.records.find((x) => x.questionId === q.id);
            mapped[q.id] = scored(q) && r ? r.correct : null;
          }
          setResults(mapped);
        }
        setView({ status: 'ready', paper });
        startRef.current = Date.now();
      } catch (err) {
        setView({ status: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    });
  }, [id, reviewMode]);
  useEffect(load, [load]);

  const paper = view.status === 'ready' ? view.paper : null;
  const total = paper?.questions.length ?? 0;
  const answered = useMemo(() => (paper ? paper.questions.filter((q) => (answers[q.id] || '').trim() !== '').length : 0), [paper, answers]);

  const back = () => {
    if (Taro.getCurrentPages().length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/paperSet/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/paperSet/index' });
  };

  const saveDraft = (q: Question, value: string) => {
    if (!paper) return;
    setAnswers((prev) => ({ ...prev, [q.id]: value }));
    try {
      createPaperProgressRepo(appStorage()).record(paper.id, {
        questionId: q.id,
        response: value,
        correct: null
      });
    } catch (err) {
      // 草稿保存失败不阻断作答；交卷时会再写一次
      console.warn('[PaperSetAnswer] draft save failed:', err);
    }
  };

  const submit = () => {
    if (!paper || !canSubmit) return;
    const nextResults: Record<string, boolean | null> = {};
    const progressRepo = createPaperProgressRepo(appStorage());
    let bank: ReturnType<typeof createQuestionBankProgress> | undefined;
    try {
      bank = createQuestionBankProgress(appStorage());
    } catch (err) {
      console.warn('[PaperSetAnswer] progress init failed:', err);
    }
    for (const q of paper.questions) {
      const response = answers[q.id] || '';
      if (!scored(q)) {
        nextResults[q.id] = null;
        progressRepo.record(paper.id, { questionId: q.id, response, correct: null });
        continue;
      }
      const correct = gradeAnswer(q, response);
      nextResults[q.id] = correct;
      progressRepo.record(paper.id, { questionId: q.id, response, correct });
      try {
        bank?.record(q.id, correct);
      } catch (err) {
        console.error('[PaperSetAnswer] bank progress write failed:', err);
      }
    }
    const duration = Math.round((Date.now() - startRef.current) / 1000);
    progressRepo.submit(paper.id, duration);
    setResults(nextResults);
    setSubmitted(true);
    Taro.showToast({ title: t('paper.submittedToast'), icon: 'none' });
  };

  const renderAnswerBlock = (q: Question) => {
    if (!submitted) return null;
    const status = statusOf(q);
    const result = results[q.id];
    return (
      <View className={styles.rubricBox}>
        {status === 'missing' ? (
          <>
            <Text className={styles.rubricTitle}>{t('paper.answerStatusMissing')}</Text>
            <Text className={styles.rubricText}>{t('paper.noAnswer')}</Text>
          </>
        ) : status === 'rubric' ? (
          <>
            <Text className={styles.rubricTitle}>{t('paper.rubricTitle')}</Text>
            <Text className={styles.rubricText}>{q.explanation || t('paper.noAnswer')}</Text>
          </>
        ) : (
          <>
            <Text className={styles.rubricTitle}>{t('paper.keyTitle')}</Text>
            <Text className={styles.rubricText}>{formatAnswerKey(q)}</Text>
            {q.explanation ? <Text className={styles.rubricText}>{q.explanation}</Text> : null}
          </>
        )}
        <View className={styles.statusRow}>
          {status === 'key' ? (
            <Text className={classnames(styles.statusPill, styles.statusKey)}>
              {result === null ? t('paper.unanswered') : result ? t('paper.correct') : t('paper.wrong')}
            </Text>
          ) : (
            <Text className={styles.statusPill}>{t('paper.notScored')}</Text>
          )}
          {q.pageRef ? <Text className={styles.statusPill}>{q.pageRef}</Text> : null}
        </View>
      </View>
    );
  };

  const renderQuestion = (q: Question, index: number) => {
    const status = statusOf(q);
    const response = answers[q.id] || '';
    return (
      <View key={q.id} className={styles.qBlock}>
        <View className={styles.qHead}>
          <Text className={styles.qNo}>{t('paper.qNo', { n: index + 1, total })}</Text>
          {q.score ? <Text className={styles.qScore}>{t('paper.score', { n: q.score })}</Text> : null}
        </View>
        <Text className={styles.qStem}>{q.stem}</Text>

        {q.type === 'objective' || q.type === 'single' ? (
          <View>
            {q.options.map((o) => (
              <View
                key={o.key}
                className={response === o.key ? `${styles.option} ${styles.optionActive}` : styles.option}
                onClick={() => { if (!submitted) saveDraft(q, o.key); }}
              >
                <Text className={styles.optionKey}>{o.key}</Text>
                <Text className={styles.optionText}>{o.text}</Text>
              </View>
            ))}
          </View>
        ) : (
          <Textarea
            className={styles.freeInput}
            value={response}
            disabled={submitted}
            placeholder={status === 'key' ? t('paper.freePlaceholderKey') : t('paper.freePlaceholderRubric')}
            onInput={(e) => { if (!submitted) saveDraft(q, e.detail.value); }}
          />
        )}

        <View className={styles.statusRow}>
          {status === 'key' ? (
            <Text className={classnames(styles.statusPill, styles.statusKey)}>{t('paper.keyPill')}</Text>
          ) : status === 'rubric' ? (
            <Text className={styles.statusPill}>{t('paper.rubricPill')}</Text>
          ) : (
            <Text className={classnames(styles.statusPill, styles.statusMissing)}>{t('paper.missingPill')}</Text>
          )}
          {q.keyPart ? <Text className={styles.statusPill}>{t('paper.keyPart', { part: q.keyPart })}</Text> : null}
          {q.pageRef ? <Text className={styles.statusPill}>{q.pageRef}</Text> : null}
        </View>
        {renderAnswerBlock(q)}
      </View>
    );
  };

  const renderState = () => {
    if (view.status === 'loading') return <View className={styles.state}><Text className={styles.stateTitle}>{t('paper.loading')}</Text></View>;
    if (view.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t('paper.loadFailed')}</Text>
          <Text className={styles.stateDesc}>{view.message}</Text>
          <View className={styles.retry} onClick={load}><Text className={styles.retryText}>{t('paper.retry')}</Text></View>
        </View>
      );
    }
    if (view.status === 'missing') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('paper.notFound')}</Text>
          <View className={styles.retry} onClick={back}><Text className={styles.retryText}>{t('paper.backToList')}</Text></View>
        </View>
      );
    }
    return null;
  };

  const canSubmit = !!paper && answered === total && !submitted;

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={back}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{reviewMode ? t('paper.reviewTitle') : t('paper.answerTitle')}</Text>
      </View>
      {renderState()}
      {paper ? (
        <View>
          <Text className={styles.paperTitle}>{paper.title}</Text>
          <Text className={styles.paperNote}>{paper.sourceNote}</Text>
          <View className={styles.paperMetaRow}>
            <Text className={styles.badge}>{t('paper.progress', { done: answered, total })}</Text>
            <Text className={styles.badge}>{paper.qpSha256.slice(0, 12)}…</Text>
          </View>
          {paper.questions.map(renderQuestion)}
          {!submitted ? (
            <View className={canSubmit ? styles.primaryBtn : styles.primaryBtnDisabled} onClick={submit} {...pressableProps(t('paper.submit'))}>
              <Text className={styles.primaryText}>{canSubmit ? t('paper.submit') : t('paper.submitNeedAll', { n: total - answered })}</Text>
            </View>
          ) : (
            <View className={styles.paperCard}>
              <Text className={styles.paperTitle}>{t('paper.afterSubmit')}</Text>
              <Text className={styles.paperNote}>{t('paper.afterSubmitHint')}</Text>
              <View className={styles.paperActions}>
                <View className={styles.linkAction} onClick={back}><Text>{t('paper.backToList')}</Text></View>
                <View className={styles.linkActionGhost} onClick={load}><Text>{t('paper.reload')}</Text></View>
              </View>
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}
