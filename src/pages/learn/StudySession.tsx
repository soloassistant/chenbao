/**
 * 学科学习 · 一轮作答（2026-12-10 重建）。
 *
 * 形态参照 U-challenge 的学生侧：一次练习 = 一次 session，逐题提交、即时反馈，
 * 走完一轮后交给结果页回看。这里只做呈现与流程；判分、题型、题目内容全部复用
 * `questionBankGrading` 与题库原对象，**不改判分口径**。
 *
 * 为什么要在这里再写一遍选项/填空控件（而不复用 questionBankAnswer）：
 * 题库合并任务正在改 `src/pages/questionBank/**`，本轮必须避让那组文件；
 * 本组件只读 Question，不与题库页共享可变实现，改题库入口时不会互相踩。
 */
import { useEffect, useRef, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import type { ExamSystem, Question } from '@/types/questionBank';
import type { UserResponse } from '@/utils/questionBankGrading';
import { formatAnswerKey, gradeAnswer, isResponseComplete } from '@/utils/questionBankGrading';
import { createQuestionBankProgress } from '@/data/questionBankProgress';
import { appendAbandon } from '@/data/practiceLog';
import { appStorage } from '@/utils/appStorage';
import { pressableProps } from '@/utils/a11y';
import { useLanguageStore, useT, type LangKey } from '@/store/language';
import {
  newStudySessionId,
  type StudySessionItem,
  type StudySessionRecord
} from '@/utils/studySession';
import { studyText } from './studyText';
import styles from './study.module.scss';

export interface StudySessionProps {
  examSystem: ExamSystem;
  subject: string;
  roundNo: number;
  questions: Question[];
  startedAt: number;
  onFinish: (record: StudySessionRecord) => void;
  onExit: () => void;
}

function initialResponse(q: Question): UserResponse {
  if (q.type === 'multi') return [];
  if (q.type === 'fill') return Array.isArray(q.answerKey) ? q.answerKey.map(() => '') : [''];
  if (q.type === 'single') return '';
  return null;
}

function responseText(question: Question, response: UserResponse, lang: 'zh' | 'en', t: (key: LangKey) => string): string {
  if (response === null || response === undefined || response === '') return studyText(lang, 'notAnswered');
  if (question.type === 'judge' && typeof response === 'boolean') {
    return t(response ? 'qb.true' : 'qb.false');
  }
  if (Array.isArray(response)) {
    const joined = response.filter((v) => String(v).trim() !== '').join('、');
    return joined || studyText(lang, 'notAnswered');
  }
  return String(response);
}

function expectedText(question: Question, t: (key: LangKey) => string): string {
  if (question.type === 'judge' && typeof question.answerKey === 'boolean') {
    return t(question.answerKey ? 'qb.true' : 'qb.false');
  }
  return formatAnswerKey(question);
}

export function StudySession({
  examSystem,
  subject,
  roundNo,
  questions,
  startedAt,
  onFinish,
  onExit
}: StudySessionProps) {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang);
  const lang = uiLang === 'en' ? 'en' : 'zh';
  const [index, setIndex] = useState(0);
  const [response, setResponse] = useState<UserResponse>(() =>
    questions[0] ? initialResponse(questions[0]) : null
  );
  const [result, setResult] = useState<boolean | null>(null);
  const [writeError, setWriteError] = useState(false);
  const itemsRef = useRef<StudySessionItem[]>([]);
  const currentRef = useRef<Question | null>(questions[0] || null);
  const settledRef = useRef(false);

  const question = questions[index] || null;
  const total = questions.length;

  /**
   * 中途离开 = 「打开过这道题、没提交」。与题库答题视图同口径（appendAbandon），
   * 否则这一轮里没提交的那道题会完全不留痕，和题库侧的分题型正确率对不上。
   */
  useEffect(
    () => () => {
      const q = currentRef.current;
      if (!q || settledRef.current) return;
      try {
        appendAbandon(appStorage(), q.type);
      } catch (err) {
        console.warn('[StudySession] abandon write failed:', err);
      }
    },
    []
  );

  useEffect(() => {
    currentRef.current = question;
  }, [question]);

  const fillValues = Array.isArray(response) ? response : [];
  const multiValues = Array.isArray(response) ? response : [];
  const canSubmit = !!question && isResponseComplete(question, response);

  const chooseOption = (key: string) => {
    if (!question) return;
    if (question.type === 'single') setResponse(key);
    if (question.type === 'multi') {
      setResponse(multiValues.includes(key) ? multiValues.filter((k) => k !== key) : [...multiValues, key]);
    }
  };

  const submit = () => {
    if (!question || !canSubmit || result !== null) return;
    const correct = gradeAnswer(question, response);
    setResult(correct);
    settledRef.current = true;
    itemsRef.current = [...itemsRef.current, { questionId: question.id, response, correct }];
    setWriteError(false);
    try {
      // 与题库答题视图同一行：带题型，分题型正确率不靠 questionId 反查
      createQuestionBankProgress(appStorage()).record(question.id, correct, { type: question.type });
    } catch (err) {
      console.error('[StudySession] progress write failed:', err);
      setWriteError(true);
    }
  };

  const goNext = () => {
    if (index + 1 >= total) {
      const now = Date.now();
      onFinish({
        id: newStudySessionId(),
        examSystem,
        subject,
        roundNo,
        startedAt,
        finishedAt: now,
        items: itemsRef.current.slice()
      });
      return;
    }
    const nextIndex = index + 1;
    const nextQuestion = questions[nextIndex];
    setIndex(nextIndex);
    setResponse(initialResponse(nextQuestion));
    setResult(null);
    setWriteError(false);
    settledRef.current = false;
    currentRef.current = nextQuestion;
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响下一题 */
    }
  };

  const confirmExit = () => {
    void Taro.showModal({
      title: studyText(lang, 'quitTitle'),
      content: studyText(lang, 'quitBody'),
      confirmText: studyText(lang, 'quitConfirm'),
      cancelText: studyText(lang, 'quitCancel')
    })
      .then((res) => {
        if (!res || !res.confirm) return;
        onExit();
      })
      .catch((err) => {
        console.warn('[StudySession] exit confirm failed:', err);
      });
  };

  if (!question) {
    return (
      <View className={styles.emptyCard}>
        <Text className={styles.emptyTitle}>{studyText(lang, 'emptySubject')}</Text>
        <Text className={styles.emptyHint}>{studyText(lang, 'emptySubjectHint')}</Text>
      </View>
    );
  }

  const buildBody = () => {
    if (question.type === 'single' || question.type === 'multi') {
      return (
        <View className={styles.options}>
          {question.options.map((o) => {
            const active = question.type === 'single' ? response === o.key : multiValues.includes(o.key);
            return (
              <View
                key={o.key}
                className={classnames(styles.option, active && styles.optionActive, 'study-option')}
                onClick={() => {
                  if (result === null) chooseOption(o.key);
                }}
                {...pressableProps(`${o.key} ${o.text}`)}
              >
                <Text className={styles.optionKey}>{o.key}</Text>
                <Text className={styles.optionText}>{o.text}</Text>
              </View>
            );
          })}
        </View>
      );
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
              disabled={result !== null}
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
            className={classnames(
              styles.judgeBtn,
              response === v && styles.optionActive,
              'study-option'
            )}
            onClick={() => {
              if (result === null) setResponse(v);
            }}
          >
            {t(v ? 'qb.true' : 'qb.false')}
          </Text>
        ))}
      </View>
    );
  };

  return (
    <View className={styles.session}>
      <View className={styles.sessionBar}>
        <View className={styles.sessionExit} onClick={confirmExit} {...pressableProps(studyText(lang, 'exit'))}>
          <Text>‹</Text>
          <Text>{studyText(lang, 'exit')}</Text>
        </View>
        <Text className={styles.sessionTitle}>
          {subject} · {studyText(lang, 'roundLabel', { n: roundNo })}
        </Text>
        <Text className={styles.sessionCount}>
          {studyText(lang, 'questionNo', { n: index + 1, total })}
        </Text>
      </View>
      <View className={styles.progressTrack}>
        <View
          className={styles.progressFill}
          style={{ width: `${Math.round(((index + 1) / Math.max(1, total)) * 100)}%` }}
        />
      </View>

      <View className={styles.questionCard}>
        <View className={styles.questionMeta}>
          <Text className={styles.metaChip}>{t(`qb.system.${question.examSystem}`)}</Text>
          <Text className={styles.metaChip}>{question.subject}</Text>
          <Text className={styles.metaChip}>{t('qb.difficulty', { n: question.difficulty })}</Text>
        </View>
        <Text className={styles.questionStem}>{question.stem}</Text>
        {result === null ? (
          <View>
            {buildBody()}
            <View
              className={classnames(canSubmit ? styles.submitBtn : styles.submitDisabled, 'study-submit')}
              onClick={submit}
              {...pressableProps(studyText(lang, 'submit'))}
            >
              <Text>{studyText(lang, 'submit')}</Text>
            </View>
          </View>
        ) : null}
      </View>

      {result !== null ? (
        <View
          className={classnames(
            styles.feedback,
            result ? styles.feedbackCorrect : styles.feedbackWrong,
            'study-feedback'
          )}
        >
          <Text
            className={classnames(
              styles.feedbackTitle,
              result ? styles.feedbackTitleCorrect : styles.feedbackTitleWrong
            )}
          >
            {result ? studyText(lang, 'correct') : studyText(lang, 'wrong')}
          </Text>
          <View className={styles.feedbackLine}>
            <Text className={styles.feedbackLabel}>{studyText(lang, 'yourAnswer')}</Text>
            <Text className={styles.feedbackText}>{responseText(question, response, lang, t)}</Text>
          </View>
          <View className={styles.feedbackLine}>
            <Text className={styles.feedbackLabel}>{studyText(lang, 'correctAnswer')}</Text>
            <Text className={styles.feedbackText}>{expectedText(question, t)}</Text>
          </View>
          {question.explanation ? (
            <View>
              <Text className={styles.feedbackLabel}>{studyText(lang, 'explanation')}</Text>
              <Text className={styles.explanation}>{question.explanation}</Text>
            </View>
          ) : null}
          {writeError ? (
            <Text className={styles.feedbackNotice}>{studyText(lang, 'progressWriteFailed')}</Text>
          ) : null}
        </View>
      ) : null}

      {result !== null ? (
        <View
          className={classnames(styles.nextBtn, index + 1 >= total ? 'study-finish' : 'study-next')}
          onClick={goNext}
          {...pressableProps(index + 1 >= total ? studyText(lang, 'finish') : studyText(lang, 'next'))}
        >
          <Text>{index + 1 >= total ? studyText(lang, 'finish') : studyText(lang, 'next')}</Text>
        </View>
      ) : null}
    </View>
  );
}

export default StudySession;
