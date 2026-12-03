/**
 * pages/questionBankAnswer —— 答题 + 结果页（接入批次 4/6）。
 * 本笔只做「答题 + 判分 + 结果」，不写进度/错题本（下一笔接入）。
 * 读取失败仍走独立失败态 + 重试；题目被删是「不存在」而不是「出错」。
 */
import classnames from 'classnames';
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { Question } from '@/types/questionBank';
import { loadQuestionBank } from '@/data/questionBankQuery';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { formatAnswerDisplay, gradeAnswer, isResponseComplete, type UserResponse } from '@/utils/questionBankGrading';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import { runtimeIsEn } from '@/utils/langRuntime';
import styles from '../questionBank/shared.module.scss';

/**
 * 页内双语字典（2026-12-03）。
 *
 * 为什么不进 src/store/language.ts：该文件当前由另一条线持有未提交改动（weather 相关），
 * 此刻插键只能连带把对方的半成品一起入库 ⇒ 沿用 questionBank/index.tsx 的 QB_PAGE_TEXT 范式。
 */
const QB_ANSWER_TEXT: Record<'zh' | 'en', { next: string; noMore: string; hintJudged: string }> = {
  zh: {
    next: '下一题',
    noMore: '已是最后一题',
    hintJudged: '答案已判分，选项已标出对错'
  },
  en: {
    next: 'Next question',
    noMore: 'Last question',
    hintJudged: 'Graded — the correct option is highlighted'
  }
};

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'missing' }
  | { status: 'ready'; question: Question };

function initialResponse(q: Question): UserResponse {
  if (q.type === 'multi') return [];
  if (q.type === 'fill') return Array.isArray(q.answerKey) ? q.answerKey.map(() => '') : [''];
  if (q.type === 'single') return '';
  return null;
}

export default function QuestionBankAnswerPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const router = useRouter();
  const id = router.params.id || '';
  const [view, setView] = useState<LoadState>({ status: 'loading' });
  const [response, setResponse] = useState<UserResponse>(null);
  const [result, setResult] = useState<boolean | null>(null);
  /* 下一题的目标 id：由题库顺序派生（2026-12-03）。
     改前判题后只有「再答一次 / 返回题库」，每日一题做错就断流 ——
     用户要退回列表再点一次才能继续。null = 已是最后一题。 */
  const [nextId, setNextId] = useState<string | null>(null);

  const load = useCallback(() => {
    setView({ status: 'loading' });
    void Promise.resolve().then(() => {
      const loaded = loadQuestionBank(appStorage());
      if (loaded.status === 'error') {
        console.error('[QuestionBankAnswer] load failed:', loaded.code, loaded.message);
        setView({ status: 'error', message: loaded.message });
        return;
      }
      const question = loaded.questions.find((q) => q.id === id);
      if (!question) {
        setView({ status: 'missing' });
        return;
      }
      // 下一题按题库自然顺序取（与列表页未筛选时的顺序一致）
      const idx = loaded.questions.findIndex((q) => q.id === id);
      setNextId(idx >= 0 && idx + 1 < loaded.questions.length ? loaded.questions[idx + 1].id : null);
      setResponse(initialResponse(question));
      setResult(null);
      setView({ status: 'ready', question });
    });
  }, [id]);
  useEffect(load, [load]);

  const backToList = () => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/questionBank/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/questionBank/index' });
  };

  const question = view.status === 'ready' ? view.question : null;
  const copy = QB_ANSWER_TEXT[runtimeIsEn() ? 'en' : 'zh'];
  const fillValues = Array.isArray(response) ? response : [];
  const multiValues = Array.isArray(response) ? response : [];
  const canSubmit = !!question && isResponseComplete(question, response);

  const submit = () => {
    if (!question || !canSubmit) return;
    const correct = gradeAnswer(question, response);
    setResult(correct);
    try {
      createQuestionBankProgress(appStorage()).record(question.id, correct);
    } catch (err) {
      // 记录失败不阻断判分结果；错题本页会以失败态提示读取问题
      console.error('[QuestionBankAnswer] progress write failed:', err);
    }
  };

  /** 解析看不懂时的下一步：把「这道题」和「课程」接上，而不是让用户自己去找 */
  const goClassroom = () => {
      const res = openClassroom();
      if (res === 'unsupported') Taro.showToast({ title: t('partner.classroomUnsupported'), icon: 'none', duration: 3000 });
      if (res === 'failed') Taro.showToast({ title: t('partner.classroomOpenFail'), icon: 'none' });
    };

  const chooseOption = (key: string) => {
    if (!question) return;
    if (question.type === 'single') setResponse(key);
    if (question.type === 'multi') {
      setResponse(multiValues.includes(key) ? multiValues.filter((k) => k !== key) : [...multiValues, key]);
    }
  };

  const buildBody = () => {
    if (!question) return null;
    /* 判题后**不再卸载选项**（2026-12-03）。
       改前：{result === null ? 选项 : null} ⇒ 判完只剩「正确答案 C」，
       用户既看不到自己选了 B，也不知道 C 的内容是什么（选项已经不在页面上）。 */
    const judged = result !== null;
    const answerKeys = new Set(
      Array.isArray(question.answerKey)
        ? question.answerKey.map((k) => String(k))
        : typeof question.answerKey === 'string'
          ? [question.answerKey]
          : []
    );
    if (question.type === 'single' || question.type === 'multi') {
      return question.options.map((o) => {
        const active = question.type === 'single' ? response === o.key : multiValues.includes(o.key);
        const markCorrect = judged && answerKeys.has(o.key);
        const markWrong = judged && active && !markCorrect;
        return (
          <View
            key={o.key}
            className={classnames(
              styles.option,
              !judged && active && styles.optionActive,
              markCorrect && styles.optionCorrect,
              markWrong && styles.optionWrong
            )}
            onClick={() => {
              if (!judged) chooseOption(o.key);
            }}
          >
            <Text className={styles.optionKey}>{o.key}</Text>
            <Text className={styles.optionText}>{o.text}</Text>
            {markCorrect ? <Text className={styles.optionMark}>✓</Text> : null}
            {markWrong ? <Text className={styles.optionMarkWrong}>✕</Text> : null}
          </View>
        );
      });
    }
    if (question.type === 'fill') {
      return (
        <View>
          {fillValues.map((v, i) => (
            <Input
              key={i}
              className={styles.fillInput}
              value={v}
              disabled={judged}
              placeholder={t('qb.fillPlaceholder')}
              onInput={(e) => setResponse(fillValues.map((x, idx) => (idx === i ? e.detail.value : x)))}
            />
          ))}
        </View>
      );
    }
    return (
      <View className={styles.judgeRow}>
        {[true, false].map((v) => {
          const active = response === v;
          const markCorrect = judged && typeof question.answerKey === 'boolean' && question.answerKey === v;
          const markWrong = judged && active && !markCorrect;
          return (
            <Text
              key={String(v)}
              className={classnames(
                styles.judgeBtn,
                !judged && active && styles.optionActive,
                markCorrect && styles.optionCorrect,
                markWrong && styles.optionWrong
              )}
              onClick={() => {
                if (!judged) setResponse(v);
              }}
            >
              {t(v ? 'qb.true' : 'qb.false')}
            </Text>
          );
        })}
      </View>
    );
  };

  /** 下一题：redirectTo 而非 navigateTo —— 连续点十几次不会把返回栈堆成十几层 */
  const goNext = () => {
    if (!nextId) return;
    const url = `/pages/questionBankAnswer/index?id=${nextId}`;
    Taro.redirectTo({ url }).catch((err) => {
      console.warn('[QuestionBankAnswer] redirect next failed, fallback:', err);
      Taro.navigateTo({ url }).catch((e) => console.warn('[QuestionBankAnswer] next navigate failed:', e));
    });
  };

  const renderResult = () => {
    if (!question || result === null) return null;
    const expectedText =
      question.type === 'judge' && typeof question.answerKey === 'boolean'
        ? t(question.answerKey ? 'qb.true' : 'qb.false')
        : /* 选项型题展开成「C. {1, 2}」：只给字母时用户看不出 C 是什么（2026-12-03） */
          formatAnswerDisplay(question);
    return (
      <View className={styles.result}>
        <Text className={result ? styles.resultGood : styles.resultBad}>{t(result ? 'qb.correct' : 'qb.wrong')}</Text>
        <View className={styles.answerLine}>
          <Text className={styles.badge}>{t('qb.answerKey')}</Text>
          <Text className={styles.answerText}>{expectedText}</Text>
        </View>
        {question.explanation ? (
          <View>
            <Text className={styles.badge}>{t('qb.explanationTitle')}</Text>
            <Text className={styles.explanation}>{question.explanation}</Text>
          </View>
        ) : null}
        <View className={styles.classroom} onClick={() => void goClassroom()} {...pressableProps(t('qb.classroomCta'))}>
          <Text className={styles.classroomTitle}>
            {t(result ? 'qb.classroomMore' : 'qb.explainHelp')} →
          </Text>
          <Text className={styles.classroomDesc}>{t('qb.classroomHint')}</Text>
        </View>
        <View className={styles.actions}>
          <View className={styles.secondaryBtn} onClick={() => { setResponse(initialResponse(question)); setResult(null); }}>
            <Text>{t('qb.tryAgain')}</Text>
          </View>
          <View className={styles.secondaryBtn} onClick={backToList}>
            <Text>{t('qb.backToList')}</Text>
          </View>
        </View>
        {/* 下一题（2026-12-03）：改前只有「再答一次 / 返回题库」，做错就断流 */}
        {nextId ? (
          <View className={styles.primaryBtn} onClick={goNext} {...pressableProps(copy.next)}>
            <Text className={styles.primaryText}>{copy.next}</Text>
          </View>
        ) : (
          <View className={styles.primaryBtnDisabled}>
            <Text className={styles.primaryText}>{copy.noMore}</Text>
          </View>
        )}
      </View>
    );
  };

  const renderState = () => {
    if (view.status === 'loading') return <View className={styles.state}><Text className={styles.stateTitle}>{t('qb.loading')}</Text></View>;
    if (view.status === 'error') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>⚠️</Text>
          <Text className={styles.stateTitle}>{t('qb.loadFailed')}</Text>
          <Text className={styles.stateDesc}>{t('qb.loadFailedHint')}</Text>
          <View className={styles.retry} onClick={load}><Text className={styles.retryText}>{t('qb.retry')}</Text></View>
        </View>
      );
    }
    if (view.status === 'missing') {
      return (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('qb.notFound')}</Text>
          <Text className={styles.stateDesc}>{t('qb.notFoundHint')}</Text>
          <View className={styles.retry} onClick={backToList}><Text className={styles.retryText}>{t('qb.backToList')}</Text></View>
        </View>
      );
    }
    return null;
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={backToList}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('qb.answerTitle')}</Text>
      </View>
      {renderState()}
      {question ? (
        <View>
          <View className={styles.meta}>
            <Text className={styles.badge}>{t(`qb.system.${question.examSystem}`)}</Text>
            <Text className={styles.badge}>{question.subject}</Text>
            <Text className={styles.badge}>{t('qb.difficulty', { n: question.difficulty })}</Text>
          </View>
          <Text className={styles.questionStem}>{question.stem}</Text>
          {buildBody()}
          {result === null ? (
            <View className={canSubmit ? styles.primaryBtn : styles.primaryBtnDisabled} onClick={submit}>
              <Text className={styles.primaryText}>{t('qb.submit')}</Text>
            </View>
          ) : null}
          {renderResult()}
        </View>
      ) : null}
    </View>
  );
}
