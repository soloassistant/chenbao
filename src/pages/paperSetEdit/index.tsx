/**
 * pages/paperSetEdit —— 套卷与题目的站内新增/编辑（2026-12-10）。
 *
 * 只编辑「套卷」这一层：标题、来源、哈希、授权说明，以及每道题。
 * 保存时走 paperSetRepo（内置 validateQuestion），校验不过就明确报错，不静默丢弃。
 */
import { useCallback, useEffect, useState } from 'react';
import { View, Text, Input, Textarea, Picker } from '@tarojs/components';
import Taro, { useRouter } from '@tarojs/taro';
import classnames from 'classnames';
import { appStorage } from '@/utils/appStorage';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import type { PaperSet } from '@/types/paperSet';
import type { AnswerStatus, Board, ExamSystem, Level, Question, QuestionType } from '@/types/questionBank';
import { createPaperSetRepo } from '@/data/paperSetRepo';
import styles from '../questionBank/shared.module.scss';

const BOARDS: Board[] = ['edexcel', 'aqa', 'ocr', 'collegeboard', 'cie', 'ibo', 'china_moe', 'other'];
const SYSTEMS: ExamSystem[] = ['alevel', 'ap', 'igcse', 'ib', 'gaokao', 'zhongkao', 'other'];
const LEVELS: Level[] = ['as', 'a2', 'hl', 'sl', 'foundation', 'higher', 'standard', 'na'];
const TYPES: QuestionType[] = ['objective', 'free', 'single', 'multi', 'fill', 'judge'];
const STATUSES: AnswerStatus[] = ['key', 'rubric', 'missing'];

function blankPaper(): PaperSet {
  return {
    id: `paper_${Date.now().toString(36)}`,
    title: '',
    board: 'collegeboard',
    examSystem: 'other',
    subject: 'other',
    level: 'na',
    year: new Date().getFullYear(),
    session: '',
    qpUrl: '',
    msUrl: '',
    qpSha256: '',
    msSha256: '',
    questions: [],
    sourceNote: '',
    authorizedBy: '',
    authorizedAt: ''
  };
}

function blankQuestion(paperId: string, index: number): Question {
  return {
    id: `${paperId}_q${index + 1}`,
    stemHash: '',
    stem: '',
    options: [],
    type: 'free',
    answerKey: '',
    explanation: '',
    examSystem: 'other',
    board: 'collegeboard',
    subject: 'other',
    level: 'na',
    knowledgeTags: ['general'],
    difficulty: 3,
    source: 'official',
    langCode: 'zh',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    answerStatus: 'rubric',
    tolerance: 0,
    score: 1,
    paperId,
    questionNo: String(index + 1),
    explanationSource: 'official'
  };
}

function optionsText(q: Question): string {
  return q.options.map((o) => `${o.key}) ${o.text}`).join('\n');
}

function parseOptions(text: string): { key: string; text: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const m = line.match(/^([A-Za-z])[).、．]\s*(.+)$/);
      return m ? { key: m[1].toUpperCase(), text: m[2].trim() } : { key: String.fromCharCode(65 + i), text: line };
    });
}

export default function PaperSetEditPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const router = useRouter();
  const id = router.params.id || '';
  const [paper, setPaper] = useState<PaperSet>(blankPaper);
  const [error, setError] = useState('');
  const [optionTexts, setOptionTexts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!id) return;
    try {
      const found = createPaperSetRepo(appStorage()).getById(id);
      if (found) {
        setPaper(found);
        const map: Record<string, string> = {};
        for (const q of found.questions) map[q.id] = optionsText(q);
        setOptionTexts(map);
      } else {
        setError(t('paper.notFound'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [id, t]);

  const patch = (p: Partial<PaperSet>) => setPaper((prev) => ({ ...prev, ...p }));

  const updateQuestion = useCallback((index: number, p: Partial<Question>) => {
    setPaper((prev) => {
      const questions = prev.questions.slice();
      questions[index] = { ...questions[index], ...p, updatedAt: new Date().toISOString() };
      return { ...prev, questions };
    });
  }, []);

  const addQuestion = () => {
    setPaper((prev) => {
      const q = blankQuestion(prev.id, prev.questions.length);
      q.examSystem = prev.examSystem;
      q.board = prev.board;
      q.subject = prev.subject;
      q.level = prev.level;
      return { ...prev, questions: [...prev.questions, q] };
    });
  };

  const removeQuestion = (index: number) => {
    setPaper((prev) => ({ ...prev, questions: prev.questions.filter((_, i) => i !== index) }));
  };

  const save = () => {
    try {
      createPaperSetRepo(appStorage()).save(paper);
      Taro.showToast({ title: t('paper.saved'), icon: 'none' });
      setTimeout(() => {
        if (Taro.getCurrentPages().length > 1) Taro.navigateBack();
        else Taro.redirectTo({ url: '/pages/paperSet/index' });
      }, 400);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      Taro.showToast({ title: t('paper.saveFailed'), icon: 'none' });
    }
  };

  const pick = <T extends string>(values: readonly T[], current: T, onPick: (v: T) => void, label: string) => (
    <Picker
      mode='selector'
      range={values as unknown as string[]}
      value={Math.max(0, values.indexOf(current))}
      onChange={(e) => onPick(values[Number(e.detail.value)] || current)}
    >
      <View className={styles.formInput}>{label}：{current}</View>
    </Picker>
  );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={() => Taro.navigateBack()}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{id ? t('paper.editTitle') : t('paper.newTitle')}</Text>
        <Text className={styles.headerAction} onClick={save}>{t('paper.save')}</Text>
      </View>

      {error ? <View className={styles.rubricBox}><Text className={styles.rubricText}>{error}</Text></View> : null}

      <Text className={styles.formLabel}>{t('paper.fieldTitle')}</Text>
      <Input className={styles.formInput} value={paper.title} onInput={(e) => patch({ title: e.detail.value })} />
      <View className={styles.formRow}>
        {pick(BOARDS, paper.board, (v) => patch({ board: v }), t('paper.fieldBoard'))}
        {pick(SYSTEMS, paper.examSystem, (v) => patch({ examSystem: v }), t('paper.fieldSystem'))}
      </View>
      <View className={styles.formRow}>
        {pick(LEVELS, paper.level, (v) => patch({ level: v }), t('paper.fieldLevel'))}
        <Input className={styles.formInput} type='number' value={String(paper.year)} onInput={(e) => patch({ year: Number(e.detail.value) || 0 })} placeholder={t('paper.fieldYear')} />
      </View>
      <Input className={styles.formInput} value={paper.subject} onInput={(e) => patch({ subject: e.detail.value })} placeholder={t('paper.fieldSubject')} />

      <Text className={styles.formLabel}>{t('paper.fieldQp')}</Text>
      <Input className={styles.formInput} value={paper.qpUrl} onInput={(e) => patch({ qpUrl: e.detail.value })} />
      <Input className={styles.formInput} value={paper.qpSha256} onInput={(e) => patch({ qpSha256: e.detail.value })} placeholder='QP sha256' />
      <Text className={styles.formLabel}>{t('paper.fieldMs')}</Text>
      <Input className={styles.formInput} value={paper.msUrl} onInput={(e) => patch({ msUrl: e.detail.value })} />
      <Input className={styles.formInput} value={paper.msSha256} onInput={(e) => patch({ msSha256: e.detail.value })} placeholder='MS sha256' />
      <Text className={styles.formLabel}>{t('paper.fieldNote')}</Text>
      <Textarea className={styles.formTextarea} value={paper.sourceNote} onInput={(e) => patch({ sourceNote: e.detail.value })} />
      <Input className={styles.formInput} value={paper.authorizedBy} onInput={(e) => patch({ authorizedBy: e.detail.value })} placeholder={t('paper.fieldAuthorizedBy')} />

      <Text className={styles.formLabel}>{t('paper.questionsTitle', { n: paper.questions.length })}</Text>
      {paper.questions.map((q, index) => (
        <View key={q.id} className={styles.qBlock}>
          <View className={styles.qHead}>
            <Text className={styles.qNo}>#{index + 1} · {q.id}</Text>
            <Text className={styles.headerAction} onClick={() => removeQuestion(index)}>{t('paper.removeQuestion')}</Text>
          </View>
          <Textarea
            className={styles.formTextarea}
            value={q.stem}
            placeholder={t('paper.fieldStem')}
            onInput={(e) => updateQuestion(index, { stem: e.detail.value })}
          />
          <View className={styles.formRow}>
            {pick(TYPES, q.type, (v) => updateQuestion(index, { type: v, options: v === 'objective' || v === 'single' || v === 'multi' ? q.options : [] }), t('paper.fieldType'))}
            {pick(STATUSES, q.answerStatus ?? 'rubric', (v) => updateQuestion(index, { answerStatus: v }), t('paper.fieldStatus'))}
          </View>
          {q.type === 'objective' || q.type === 'single' || q.type === 'multi' ? (
            <Textarea
              className={styles.formTextarea}
              value={optionTexts[q.id] ?? optionsText(q)}
              placeholder={t('paper.fieldOptions')}
              onInput={(e) => {
                setOptionTexts((prev) => ({ ...prev, [q.id]: e.detail.value }));
                updateQuestion(index, { options: parseOptions(e.detail.value) });
              }}
            />
          ) : null}
          <View className={styles.formRow}>
            <Input className={styles.formInput} value={String(q.answerKey ?? '')} placeholder={t('paper.fieldAnswer')} onInput={(e) => updateQuestion(index, { answerKey: e.detail.value })} />
            <Input className={styles.formInput} type='digit' value={String(q.tolerance ?? 0)} placeholder={t('paper.fieldTolerance')} onInput={(e) => updateQuestion(index, { tolerance: Number(e.detail.value) || 0 })} />
          </View>
          <View className={styles.formRow}>
            <Input className={styles.formInput} type='number' value={String(q.score ?? 0)} placeholder={t('paper.fieldScore')} onInput={(e) => updateQuestion(index, { score: Number(e.detail.value) || 0 })} />
            <Input className={styles.formInput} value={q.keyPart ?? ''} placeholder={t('paper.fieldKeyPart')} onInput={(e) => updateQuestion(index, { keyPart: e.detail.value })} />
          </View>
          <Input className={styles.formInput} value={q.pageRef ?? ''} placeholder={t('paper.fieldPageRef')} onInput={(e) => updateQuestion(index, { pageRef: e.detail.value })} />
          <Textarea
            className={styles.formTextarea}
            value={q.explanation ?? ''}
            placeholder={t('paper.fieldExplanation')}
            onInput={(e) => updateQuestion(index, { explanation: e.detail.value })}
          />
          <Input
            className={styles.formInput}
            value={q.knowledgeTags.join(', ')}
            placeholder={t('paper.fieldTags')}
            onInput={(e) => updateQuestion(index, { knowledgeTags: e.detail.value.split(',').map((s) => s.trim()).filter(Boolean) })}
          />
        </View>
      ))}
      <View className={styles.secondaryBtn} onClick={addQuestion}><Text>{t('paper.addQuestion')}</Text></View>
      <View className={styles.primaryBtn} onClick={save}><Text className={styles.primaryText}>{t('paper.save')}</Text></View>
    </View>
  );
}
