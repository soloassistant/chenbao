/**
 * 学科学习 · 入口 / 学科 / 一轮 / 回看（2026-12-10 重建）。
 *
 * 页面内四屏，不新增路由：这样做有两个硬理由：
 *   ① 题库合并任务正在改题库页与练习/真题入口，本轮必须避让那组文件；
 *   ② 本轮约束是「一次练习 = 一次 session」，session 是**界面状态**，不是新 IA 节点；
 *      没有新增路由就不必改 ia-target / flowMap 的节点计数，也不会与题库线抢路由。
 *
 * 数据边界：只读 `questionBank` 与 `questionBankProgress`；回看快照写 `studySessions`。
 * 判分只在 `StudySession` 里调用既有 `gradeAnswer`，本组件不判分。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import type { ExamSystem, Question } from '@/types/questionBank';
import { examSystemsOf, loadQuestionBank } from '@/data/questionBankQuery';
import { createQuestionBankProgress, type ProgressEntry } from '@/data/questionBankProgress';
import type { PracticeLog, PracticeSummary } from '@/data/practiceLog';
import { appStorage } from '@/utils/appStorage';
import { useT, useLanguageStore } from '@/store/language';
import { pressableProps } from '@/utils/a11y';
import {
  STUDY_ROUND_SIZE,
  appendStudySession,
  pickMistakeQuestions,
  pickRoundQuestions,
  readStudySessions,
  sessionScore,
  sessionsForSubject,
  summarizeSubjects,
  type StudySessionRecord,
  type StudySubjectRow
} from '@/utils/studySession';
import { PracticeInsight } from '@/components/PracticeInsight';
import { StudyHeatmap } from '@/components/StudyHeatmap';
import { StudySession } from './StudySession';
import { StudyResult } from './StudyResult';
import { studyText } from './studyText';
import styles from './study.module.scss';

type BankState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; questions: Question[] };

type Screen =
  | { kind: 'hub' }
  | { kind: 'subject'; row: StudySubjectRow }
  | {
      kind: 'session';
      row: StudySubjectRow;
      questions: Question[];
      roundNo: number;
      startedAt: number;
    }
  | { kind: 'result'; row: StudySubjectRow; record: StudySessionRecord; saveError: string | null };

export interface StudyAreaProps {
  qbError: string | null;
  practiceLog: PracticeLog;
  practiceSummary: PracticeSummary;
  uiLang: 'zh' | 'en';
  refreshToken: number;
  onScreenChange?: (kind: 'hub' | 'subject' | 'session' | 'result') => void;
  /** 一轮结束/中途退出时通知宿主页重算顶部总览（进度已写进 questionBankProgress） */
  onProgressChanged?: () => void;
}

const keyOf = (examSystem: ExamSystem, subject: string) => `${examSystem}\u0000${subject}`;

function formatDate(ts: number): string {
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return '';
  const m = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}/${day} ${hh}:${mm}`;
}

export function StudyArea({ qbError, practiceLog, practiceSummary, uiLang, refreshToken, onScreenChange, onProgressChanged }: StudyAreaProps) {
  const t = useT();
  const lang = useLanguageStore((s) => (s.lang === 'en' ? 'en' : 'zh'));
  const [bank, setBank] = useState<BankState>({ status: 'loading' });
  const [entries, setEntries] = useState<ProgressEntry[]>([]);
  const [sessions, setSessions] = useState<StudySessionRecord[]>([]);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [selectedSystem, setSelectedSystem] = useState<ExamSystem | null>(null);
  const [screen, setScreen] = useState<Screen>({ kind: 'hub' });

  const reload = useCallback(() => {
    const res = loadQuestionBank(appStorage());
    if (res.status === 'error') {
      setBank({ status: 'error', message: res.message });
    } else {
      setBank({ status: 'ready', questions: res.questions });
    }
    try {
      setEntries(createQuestionBankProgress(appStorage()).list());
    } catch (err) {
      console.warn('[StudyArea] progress read failed:', err);
      setEntries([]);
    }
    const read = readStudySessions(appStorage());
    if (read.ok) {
      setSessions(read.sessions);
      setSessionError(null);
    } else {
      setSessions([]);
      setSessionError(read.error);
    }
  }, []);

  useEffect(reload, [reload, refreshToken]);

  // 让宿主页知道当前是不是还在「学科入口」：详情/作答/结果时收起宿主页的赛道与总览，
  // 否则会同时出现两个「学科学习」标题与两份统计。
  useEffect(() => {
    onScreenChange?.(screen.kind);
  }, [screen.kind, onScreenChange]);

  const questions = bank.status === 'ready' ? bank.questions : [];
  const rows = useMemo(() => (bank.status === 'ready' ? summarizeSubjects(bank.questions, entries) : []), [bank, entries]);
  const systems = useMemo(() => (bank.status === 'ready' ? examSystemsOf(bank.questions) : []), [bank]);
  const questionsById = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

  const lastByKey = useMemo(() => {
    const map = new Map<string, StudySessionRecord>();
    for (const s of sessions) {
      const key = keyOf(s.examSystem, s.subject);
      if (!map.has(key)) map.set(key, s);
    }
    return map;
  }, [sessions]);

  const activeSystem = useMemo(() => {
    if (selectedSystem && systems.includes(selectedSystem)) return selectedSystem;
    const latest = sessions[0]?.examSystem;
    if (latest && systems.includes(latest)) return latest;
    let best: ExamSystem | null = systems[0] || null;
    let bestAnswered = -1;
    for (const s of systems) {
      const sum = rows.filter((r) => r.examSystem === s).reduce((n, r) => n + r.answered, 0);
      if (sum > bestAnswered) {
        best = s;
        bestAnswered = sum;
      }
    }
    return best;
  }, [selectedSystem, systems, sessions, rows]);

  const systemRows = useMemo(() => {
    if (!activeSystem) return [];
    return rows
      .filter((r) => r.examSystem === activeSystem)
      .slice()
      .sort((a, b) => {
        const la = lastByKey.get(keyOf(a.examSystem, a.subject))?.finishedAt || 0;
        const lb = lastByKey.get(keyOf(b.examSystem, b.subject))?.finishedAt || 0;
        if (lb !== la) return lb - la;
        if (b.answered !== a.answered) return b.answered - a.answered;
        if (b.total !== a.total) return b.total - a.total;
        return a.subject.localeCompare(b.subject);
      });
  }, [rows, activeSystem, lastByKey]);

  const openSubject = (row: StudySubjectRow) => {
    setSelectedSystem(row.examSystem);
    setScreen({ kind: 'subject', row });
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响切屏 */
    }
  };

  const startRound = (row: StudySubjectRow, mode: 'round' | 'mistakes') => {
    const pool = questions.filter((q) => q.examSystem === row.examSystem && q.subject === row.subject);
    const history = sessionsForSubject(sessions, row.examSystem, row.subject);
    const roundNo = history.length + 1;
    const picked =
      mode === 'mistakes'
        ? pickMistakeQuestions(pool, entries, STUDY_ROUND_SIZE)
        : pickRoundQuestions(pool, roundNo, STUDY_ROUND_SIZE);
    if (picked.length === 0) {
      Taro.showToast({
        title: studyText(lang, mode === 'mistakes' ? 'mistakesEmpty' : 'emptySubject'),
        icon: 'none',
        duration: 2200
      });
      return;
    }
    setScreen({ kind: 'session', row, questions: picked, roundNo, startedAt: Date.now() });
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响开一轮 */
    }
  };

  const finishRound = (row: StudySubjectRow, record: StudySessionRecord) => {
    onProgressChanged?.();
    let saveError: string | null = null;
    try {
      appendStudySession(appStorage(), record);
    } catch (err) {
      console.error('[StudyArea] session save failed:', err);
      saveError = err instanceof Error ? err.message : String(err);
    }
    reload();
    setScreen({ kind: 'result', row, record, saveError });
    try {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });
    } catch {
      /* 滚动复位失败不影响结果页 */
    }
  };

  const renderHub = () => {
    if (bank.status === 'loading') {
      return (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyTitle}>{studyText(lang, 'loading')}</Text>
        </View>
      );
    }
    if (bank.status === 'error') {
      return (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyTitle}>{studyText(lang, 'loadFailed')}</Text>
          <Text className={styles.emptyHint}>{studyText(lang, 'loadFailedHint')}</Text>
          <View
            className={classnames(styles.retryBtn, 'study-retry')}
            onClick={reload}
            {...pressableProps(studyText(lang, 'retry'))}
          >
            <Text>{studyText(lang, 'retry')}</Text>
          </View>
        </View>
      );
    }
    if (rows.length === 0) {
      return (
        <View className={styles.emptyCard}>
          <Text className={styles.emptyTitle}>{studyText(lang, 'emptyBank')}</Text>
          <Text className={styles.emptyHint}>{studyText(lang, 'emptyBankHint')}</Text>
        </View>
      );
    }
    return (
      <View className='study-hub'>
        <View className={classnames(styles.systemBar, 'study-system-chips')}>
          {systems.map((s) => (
            <View
              key={s}
              className={classnames(styles.systemChip, s === activeSystem && styles.systemChipActive)}
              onClick={() => setSelectedSystem(s)}
              {...pressableProps(t(`qb.system.${s}`))}
            >
              <Text>{t(`qb.system.${s}`)}</Text>
            </View>
          ))}
        </View>

        {qbError ? (
          <Text className={classnames(styles.notice, styles.hubNotice)}>
            {studyText(lang, 'progressBroken')}
          </Text>
        ) : null}

        <View className={classnames(styles.subjectGrid, 'study-subject-grid')}>
          {systemRows.map((row) => {
            const last = lastByKey.get(keyOf(row.examSystem, row.subject));
            const lastScore = last ? sessionScore(last) : null;
            const percent = row.total > 0 ? Math.round((row.answered / row.total) * 100) : 0;
            return (
              <View
                key={keyOf(row.examSystem, row.subject)}
                className={classnames(styles.subjectCard, 'study-subject-card')}
                onClick={() => openSubject(row)}
                {...pressableProps(`${row.subject}，${studyText(lang, 'subjectMeta', { n: row.total })}`)}
              >
                <View className={styles.subjectTop}>
                  <Text className={styles.subjectName}>{row.subject}</Text>
                </View>
                <View className={styles.subjectBar}>
                  <View className={styles.subjectBarFill} style={{ width: `${percent}%` }} />
                </View>
                <View className={styles.subjectMeta}>
                  <Text>{studyText(lang, 'subjectMeta', { n: row.total })}</Text>
                  {qbError ? null : (
                    <>
                      <Text>{studyText(lang, 'subjectAnswered', { n: row.answered })}</Text>
                      <Text>{studyText(lang, 'subjectAccuracy', { n: Math.round(row.correctRate * 100) })}</Text>
                      {row.wrong > 0 ? (
                        <Text className={styles.subjectWrong}>{studyText(lang, 'subjectWrong', { n: row.wrong })}</Text>
                      ) : null}
                    </>
                  )}
                </View>
                {lastScore ? (
                  <Text className={classnames(styles.subjectMeta, styles.subjectLast)}>
                    {studyText(lang, 'subjectLast', {
                      correct: lastScore.correct,
                      total: lastScore.total
                    })}
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      </View>
    );
  };

  const renderSubject = (row: StudySubjectRow) => {
    const pool = questions.filter((q) => q.examSystem === row.examSystem && q.subject === row.subject);
    const history = sessionsForSubject(sessions, row.examSystem, row.subject);
    const latest = history[0];
    const roundSize = Math.min(STUDY_ROUND_SIZE, pool.length);
    const canStart = pool.length > 0;
    return (
      <View className={classnames(styles.detail, 'study-detail')}>
        <View
          className={classnames(styles.detailHead, 'study-back')}
          onClick={() => setScreen({ kind: 'hub' })}
          {...pressableProps(studyText(lang, 'backToHub'))}
        >
          <Text className={styles.detailBackIcon}>‹</Text>
          <Text>{studyText(lang, 'backToHub')}</Text>
        </View>

        <View className={styles.detailBody}>
          <Text className={styles.eyebrow}>{t(`qb.system.${row.examSystem}`)}</Text>
          <Text className={styles.detailTitle}>{row.subject}</Text>
          <Text className={styles.detailSub}>{studyText(lang, 'totalLabel', { n: row.total })}</Text>

          {qbError ? (
            <Text className={styles.notice}>{studyText(lang, 'progressBroken')}</Text>
          ) : (
            <View className={styles.detailStats}>
              <View className={styles.detailStat}>
                <Text className={styles.detailStatNum}>{row.answered}</Text>
                <Text className={styles.detailStatLabel}>{studyText(lang, 'answeredShort')}</Text>
              </View>
              <View className={styles.detailStat}>
                <Text className={styles.detailStatNum}>{Math.round(row.correctRate * 100)}%</Text>
                <Text className={styles.detailStatLabel}>{studyText(lang, 'accuracyLabel')}</Text>
              </View>
              <View className={styles.detailStat}>
                <Text className={styles.detailStatNum}>{row.wrong}</Text>
                <Text className={styles.detailStatLabel}>{studyText(lang, 'wrongLabel')}</Text>
              </View>
            </View>
          )}

          {canStart ? (
            <View className={styles.startCard}>
              <Text className={styles.startTitle}>
                {latest ? studyText(lang, 'againRound') : studyText(lang, 'startRound')}
              </Text>
              <Text className={styles.startHint}>
                {studyText(lang, 'roundSize', { n: roundSize })} · {studyText(lang, 'detailHint')}
              </Text>
              <View className={styles.startActions}>
                <View
                  className={classnames(styles.primaryBtn, 'study-start-round')}
                  onClick={() => startRound(row, 'round')}
                  {...pressableProps(studyText(lang, 'startRound'))}
                >
                  <Text>
                    {latest ? studyText(lang, 'againRound') : studyText(lang, 'startRound')}
                  </Text>
                </View>
                {row.wrong > 0 ? (
                  <View
                    className={classnames(styles.secondaryBtn, 'study-start-mistakes')}
                    onClick={() => startRound(row, 'mistakes')}
                    {...pressableProps(studyText(lang, 'mistakesDrill', { n: Math.min(STUDY_ROUND_SIZE, row.wrong) }))}
                  >
                    <Text>{studyText(lang, 'mistakesDrill', { n: Math.min(STUDY_ROUND_SIZE, row.wrong) })}</Text>
                  </View>
                ) : null}
              </View>
            </View>
          ) : (
            <View className={styles.emptyCard}>
              <Text className={styles.emptyTitle}>{studyText(lang, 'emptySubject')}</Text>
              <Text className={styles.emptyHint}>{studyText(lang, 'emptySubjectHint')}</Text>
            </View>
          )}

          <View className={styles.sectionHead}>
            <Text className={styles.sectionTitle}>{studyText(lang, 'recentTitle')}</Text>
            {sessionError ? <Text className={styles.sectionHint}>{studyText(lang, 'sessionBroken')}</Text> : null}
          </View>
          {sessionError ? <Text className={styles.notice}>{studyText(lang, 'sessionBrokenHint')}</Text> : null}
          {history.length === 0 ? (
            <Text className={styles.reviewEmpty}>{studyText(lang, 'recentEmpty')}</Text>
          ) : (
            <View className={styles.recentList}>
              {history.slice(0, 3).map((record) => {
                const score = sessionScore(record);
                return (
                  <View
                    key={record.id}
                    className={classnames(styles.recentRow, 'study-recent-row')}
                    onClick={() => setScreen({ kind: 'result', row, record, saveError: null })}
                    {...pressableProps(studyText(lang, 'review'))}
                  >
                    <Text className={styles.recentRound}>{studyText(lang, 'roundLabel', { n: record.roundNo })}</Text>
                    <Text className={styles.recentMeta}>{formatDate(record.finishedAt)}</Text>
                    <Text className={styles.recentScore}>
                      {score.correct}/{score.total} · {score.percent}%
                    </Text>
                    <Text className={styles.recentGo}>{studyText(lang, 'review')} ›</Text>
                  </View>
                );
              })}
            </View>
          )}

          {!qbError ? (
            <View className={styles.heatBlock}>
              <PracticeInsight summary={practiceSummary} uiLang={uiLang} />
              <StudyHeatmap log={practiceLog} uiLang={uiLang} />
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  if (screen.kind === 'session') {
    return (
      <StudySession
        examSystem={screen.row.examSystem}
        subject={screen.row.subject}
        roundNo={screen.roundNo}
        questions={screen.questions}
        startedAt={screen.startedAt}
        onFinish={(record) => finishRound(screen.row, record)}
        onExit={() => {
          onProgressChanged?.();
          setScreen({ kind: 'subject', row: screen.row });
        }}
      />
    );
  }

  if (screen.kind === 'result') {
    return (
      <StudyResult
        record={screen.record}
        questionsById={questionsById}
        saveError={screen.saveError}
        onAgain={() => startRound(screen.row, 'round')}
        onBack={() => setScreen({ kind: 'subject', row: screen.row })}
      />
    );
  }

  if (screen.kind === 'subject') return renderSubject(screen.row);
  return renderHub();
}

export default StudyArea;
