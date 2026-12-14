/**
 * pages/questionBankAnswer —— 答题 + 结果页（接入批次 4/6；v4 起是题库页的页内答题视图）。
 * 本笔只做「答题 + 判分 + 结果」，不写进度/错题本（下一笔接入）。
 * 读取失败仍走独立失败态 + 重试；题目被删是「不存在」而不是「出错」。
 *
 * v4 IA（M-3）：默认导出降为 redirectTo /pages/questionBank/index?view=answer&id=… 的壳；
 * 真正实现在命名导出 QuestionBankAnswerView，由题库页内渲染，不再分叉。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import type { Question } from '@/types/questionBank';
import { loadQuestionBank } from '@/data/questionBankQuery';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { appendAbandon } from '@/data/practiceLog';
import { formatAnswerKey, gradeAnswer, isResponseComplete, type UserResponse } from '@/utils/questionBankGrading';
import { openClassroom } from '@/utils/openClassroom';
import { pressableProps } from '@/utils/a11y';
import styles from '../questionBank/shared.module.scss';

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

/**
 * 题库页内的答题视图。
 *
 * ★ 2026-12-14（自适应练习）：新增两个**可选** prop ——
 *   `onNext`   ：答完后的「下一题」出口。自适应练习用它把这一题的对错交回题库页，
 *               由题库页排下一题（判定逻辑在 `utils/questionBankAdaptive.ts`）。
 *   `nextLabel`：按钮文案（由宿主页给，避免在两个页面各写一份词典）。
 * 不传 `onNext` 时行为与改前**完全一致**（主按钮仍是「返回列表」）。
 */
export function QuestionBankAnswerView({
  id,
  onBack,
  onNext,
  nextLabel
}: {
  id: string;
  onBack: () => void;
  onNext?: (info: { questionId: string; correct: boolean }) => void;
  nextLabel?: string;
}) {
  const t = useT();
  const [view, setView] = useState<LoadState>({ status: 'loading' });
  const [response, setResponse] = useState<UserResponse>(null);
  const [result, setResult] = useState<boolean | null>(null);
  /** 当前这道题（卸载时要拿它的题型记「未完成」，不能靠闭包里的旧值） */
  const currentRef = useRef<Question | null>(null);
  /** 这道题是否已经提交过 —— 提交过就不算未完成 */
  const settledRef = useRef(false);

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
      setResponse(initialResponse(question));
      setResult(null);
      currentRef.current = question;
      settledRef.current = false;
      setView({ status: 'ready', question });
    });
  }, [id]);
  useEffect(load, [load]);

  /**
   * ★ 2026-12-09：中途放弃 = 「打开过这道题、没提交就离开」。
   * 单独记一次未完成（既不算对也不算错，不进正确率分母）—— 改前这类作答**不留任何痕迹**，
   * 于是"做了三次错两次"里跑掉的那次会被静默忽略，用户看到的分母比实际小。
   * 只记一次：提交过的题（settledRef）不再记；读题失败/题目不存在不算放弃。
   */
  useEffect(
    () => () => {
      const q = currentRef.current;
      if (!q || settledRef.current) return;
      try {
        appendAbandon(appStorage(), q.type);
      } catch (err) {
        console.warn('[QuestionBankAnswer] abandon write failed:', err);
      }
    },
    []
  );

  const question = view.status === 'ready' ? view.question : null;
  const fillValues = Array.isArray(response) ? response : [];
  const multiValues = Array.isArray(response) ? response : [];
  const canSubmit = !!question && isResponseComplete(question, response);

  const submit = () => {
    if (!question || !canSubmit) return;
    const correct = gradeAnswer(question, response);
    setResult(correct);
    settledRef.current = true;
    try {
      // ★ 2026-12-09：带上题型 —— 分题型正确率靠它，缺了就只能靠 questionId 反查题库（删题即断）
      createQuestionBankProgress(appStorage()).record(question.id, correct, { type: question.type });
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
    if (question.type === 'single' || question.type === 'multi') {
      return question.options.map((o) => {
        const active = question.type === 'single' ? response === o.key : multiValues.includes(o.key);
        return (
          <View key={o.key} className={active ? `${styles.option} ${styles.optionActive}` : styles.option} onClick={() => chooseOption(o.key)}>
            <Text className={styles.optionKey}>{o.key}</Text>
            <Text className={styles.optionText}>{o.text}</Text>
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
              placeholder={t('qb.fillPlaceholder')}
              onInput={(e) => setResponse(fillValues.map((x, idx) => (idx === i ? e.detail.value : x)))}
            />
          ))}
        </View>
      );
    }
    return (
      <View className={styles.judgeRow}>
        {[true, false].map((v) => (
          <Text
            key={String(v)}
            className={response === v ? `${styles.judgeBtn} ${styles.optionActive}` : styles.judgeBtn}
            onClick={() => setResponse(v)}
          >
            {t(v ? 'qb.true' : 'qb.false')}
          </Text>
        ))}
      </View>
    );
  };

  const renderResult = () => {
    if (!question || result === null) return null;
    const expectedText =
      question.type === 'judge' && typeof question.answerKey === 'boolean'
        ? t(question.answerKey ? 'qb.true' : 'qb.false')
        : formatAnswerKey(question);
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
          <View className={styles.secondaryBtn} onClick={() => { setResponse(initialResponse(question)); setResult(null); settledRef.current = false; }}>
            <Text>{t('qb.tryAgain')}</Text>
          </View>
          {/* 自适应练习：主按钮变成「下一题」，把对错交回宿主页排下一题。
              不传 onNext 时仍是原来的「返回列表」（行为与改前一致）。 */}
          {onNext ? (
            <View
              className={styles.primaryBtn}
              onClick={() => onNext({ questionId: question.id, correct: result })}
              {...pressableProps(nextLabel || t('qb.backToList'))}
            >
              <Text className={styles.primaryText}>{nextLabel || t('qb.backToList')}</Text>
            </View>
          ) : (
            <View className={styles.primaryBtn} onClick={onBack}>
              <Text className={styles.primaryText}>{t('qb.backToList')}</Text>
            </View>
          )}
        </View>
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
          <View className={styles.retry} onClick={onBack}><Text className={styles.retryText}>{t('qb.backToList')}</Text></View>
        </View>
      );
    }
    return null;
  };

  return (
    <>
      {renderState()}
      {question ? (
        <View>
          <View className={styles.meta}>
            <Text className={styles.badge}>{t(`qb.system.${question.examSystem}`)}</Text>
            <Text className={styles.badge}>{question.subject}</Text>
            <Text className={styles.badge}>{t('qb.difficulty', { n: question.difficulty })}</Text>
          </View>
          <Text className={styles.questionStem}>{question.stem}</Text>
          {result === null ? (
            <View>
              {buildBody()}
              <View className={canSubmit ? styles.primaryBtn : styles.primaryBtnDisabled} onClick={submit}>
                <Text className={styles.primaryText}>{t('qb.submit')}</Text>
              </View>
            </View>
          ) : null}
          {renderResult()}
        </View>
      ) : null}
    </>
  );
}

/** 兼容壳：旧路由 → questionBank?view=answer&id=…（v4 IA M-3） */
export default function QuestionBankAnswerPage() {
  const router = useRouter();
  const id = router.params.id || '';
  const target = '/pages/questionBank/index?view=answer';

  useEffect(() => {
    Taro.redirectTo({ url: id ? `${target}&id=${encodeURIComponent(id)}` : target }).catch((err) => {
      console.warn('[QuestionBankAnswer] redirect to questionBank failed:', err);
      Taro.reLaunch({ url: '/pages/briefing/index' }).catch(() => {});
    });
  }, [id, target]);

  return <View />;
}
