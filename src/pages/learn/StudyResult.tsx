/**
 * 学科学习 · 本轮回看（2026-12-10 重建）。
 *
 * 只读这一轮的 session 快照 + 题库原对象；题目被删时如实显示「题目已删除」，
 * 不把旧作答硬套到新题上。这里不重新判分：`item.correct` 是作答当时由
 * `gradeAnswer` 算出的结果，回看只展示，不二次计算。
 */
import { useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import classnames from 'classnames';
import type { Question } from '@/types/questionBank';
import type { UserResponse } from '@/utils/questionBankGrading';
import { formatAnswerKey } from '@/utils/questionBankGrading';
import { useLanguageStore, useT, type LangKey } from '@/store/language';
import { pressableProps } from '@/utils/a11y';
import { sessionDurationMs, sessionScore, type StudySessionRecord } from '@/utils/studySession';
import { formatDuration, studyText } from './studyText';
import styles from './study.module.scss';

export interface StudyResultProps {
  record: StudySessionRecord;
  questionsById: Map<string, Question>;
  saveError?: string | null;
  onAgain: () => void;
  onBack: () => void;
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

export function StudyResult({ record, questionsById, saveError, onAgain, onBack }: StudyResultProps) {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang);
  const lang = uiLang === 'en' ? 'en' : 'zh';
  const score = sessionScore(record);
  const wrongItems = useMemo(() => record.items.filter((item) => !item.correct), [record.items]);
  const [filter, setFilter] = useState<'wrong' | 'all'>(wrongItems.length > 0 ? 'wrong' : 'all');
  const [openId, setOpenId] = useState<string | null>(wrongItems[0]?.questionId || null);
  const entries = record.items.map((item, index) => ({ item, index }));
  const shown = filter === 'wrong' ? entries.filter((e) => !e.item.correct) : entries;

  const renderRow = (itemIndex: number) => {
    const item = record.items[itemIndex];
    const question = questionsById.get(item.questionId) || null;
    const open = openId === item.questionId;
    return (
      <View key={`${item.questionId}-${itemIndex}`} className={classnames(styles.reviewRow, 'study-result-row')}>
        <View
          className={styles.reviewRowHead}
          onClick={() => setOpenId(open ? null : item.questionId)}
          {...pressableProps(open ? studyText(lang, 'collapse') : studyText(lang, 'expand'))}
        >
          <Text className={styles.reviewNo}>{itemIndex + 1}</Text>
          <Text
            className={classnames(
              styles.reviewStatus,
              item.correct ? styles.reviewStatusGood : styles.reviewStatusBad
            )}
          >
            {item.correct ? '✓' : '✗'}
          </Text>
          <Text className={styles.reviewStem}>
            {question ? question.stem : studyText(lang, 'questionMissing')}
          </Text>
          <Text className={styles.reviewGo}>{open ? '⌃' : '⌄'}</Text>
        </View>
        {open ? (
          <View className={styles.reviewBody}>
            {question ? (
              <>
                <View className={styles.reviewLine}>
                  <Text className={styles.reviewLabel}>{studyText(lang, 'yourAnswer')}</Text>
                  <Text className={styles.reviewAnswer}>{responseText(question, item.response, lang, t)}</Text>
                </View>
                <View className={styles.reviewLine}>
                  <Text className={styles.reviewLabel}>{studyText(lang, 'correctAnswer')}</Text>
                  <Text className={styles.reviewAnswer}>{expectedText(question, t)}</Text>
                </View>
                {question.explanation ? (
                  <Text className={styles.reviewExplanation}>{question.explanation}</Text>
                ) : null}
                <View className={styles.reviewLine}>
                  <Text className={styles.reviewLabel}>{t(`qb.system.${question.examSystem}`)}</Text>
                  <Text className={styles.reviewAnswer}>
                    {question.subject} · {t('qb.difficulty', { n: question.difficulty })}
                  </Text>
                </View>
              </>
            ) : (
              <>
                <View className={styles.reviewLine}>
                  <Text className={styles.reviewLabel}>{studyText(lang, 'yourAnswer')}</Text>
                  <Text className={styles.reviewAnswer}>{String(item.response ?? studyText(lang, 'notAnswered'))}</Text>
                </View>
                <Text className={styles.reviewExplanation}>{studyText(lang, 'missingHint')}</Text>
              </>
            )}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <View className={styles.result}>
      <View className={styles.resultHead}>
        <Text className={styles.resultTitle}>{studyText(lang, 'resultTitle')}</Text>
        <Text className={styles.resultDone}>{studyText(lang, 'resultDone')}</Text>
      </View>

      <View className={styles.scoreCard}>
        <View className={styles.scoreRow}>
          <Text className={styles.scoreBig}>
            {score.correct} / {score.total}
          </Text>
          <Text className={styles.scorePercent}>{score.percent}%</Text>
        </View>
        <View className={styles.scoreBar}>
          <View className={styles.scoreBarFill} style={{ width: `${score.percent}%` }} />
        </View>
        <View className={styles.resultStats}>
          <View className={styles.resultStat}>
            <Text className={styles.resultStatNum}>{score.correct}</Text>
            <Text className={styles.resultStatLabel}>{studyText(lang, 'correctLabel')}</Text>
          </View>
          <View className={styles.resultStat}>
            <Text className={styles.resultStatNum}>{score.total - score.correct}</Text>
            <Text className={styles.resultStatLabel}>{studyText(lang, 'wrongLabelShort')}</Text>
          </View>
          <View className={styles.resultStat}>
            <Text className={styles.resultStatNum}>{formatDuration(sessionDurationMs(record))}</Text>
            <Text className={styles.resultStatLabel}>{studyText(lang, 'durationLabel')}</Text>
          </View>
        </View>
      </View>

      {saveError ? (
        <Text className={styles.resultNotice}>{studyText(lang, 'saveFailed', { msg: saveError })}</Text>
      ) : null}

      <View className={styles.resultActions}>
        <View
          className={classnames(styles.resultPrimary, 'study-again')}
          onClick={onAgain}
          {...pressableProps(studyText(lang, 'again'))}
        >
          <Text>{studyText(lang, 'again')}</Text>
        </View>
        <View
          className={classnames(styles.resultSecondary, 'study-back-subject')}
          onClick={onBack}
          {...pressableProps(studyText(lang, 'backSubject'))}
        >
          <Text>{studyText(lang, 'backSubject')}</Text>
        </View>
      </View>

      <View className={styles.filterBar}>
        <View
          className={classnames(
            styles.filterChip,
            filter === 'wrong' && styles.filterChipActive,
            'study-filter-wrong'
          )}
          onClick={() => setFilter('wrong')}
          {...pressableProps(studyText(lang, 'filterWrong', { n: wrongItems.length }))}
        >
          <Text>{studyText(lang, 'filterWrong', { n: wrongItems.length })}</Text>
        </View>
        <View
          className={classnames(
            styles.filterChip,
            filter === 'all' && styles.filterChipActive,
            'study-filter-all'
          )}
          onClick={() => setFilter('all')}
          {...pressableProps(studyText(lang, 'filterAll', { n: record.items.length }))}
        >
          <Text>{studyText(lang, 'filterAll', { n: record.items.length })}</Text>
        </View>
      </View>

      {shown.length === 0 ? (
        <Text className={styles.reviewEmpty}>{studyText(lang, 'noWrong')}</Text>
      ) : (
        <View className={styles.reviewList}>
          {shown.map(({ index }) => renderRow(index))}
        </View>
      )}
    </View>
  );
}

export default StudyResult;
