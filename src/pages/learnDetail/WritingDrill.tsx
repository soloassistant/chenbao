import { useMemo, useState } from 'react';
import { View, Text, Input } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { LearnCourse } from '@/data/learn';
import { buildWritingTasks, writingScore, WritingTask } from '@/utils/learnDrills';
import { addDrillResult } from '@/utils/learn';
import { useT, useLanguageStore } from '@/store/language';
import { learnText, type LearnTextPack } from '@/utils/learn';
import { DrillFinish, DrillProgress, DrillRevealBox, vibrateCorrect } from './DrillShared';
import styles from './index.module.scss';

interface WritingDrillProps {
  course: LearnCourse;
  accent: string;
  /** 文字/描边用的强调色（深色下由页面换高对比档；缺省同 accent） */
  accentText?: string;
  /** 该课写作练习历史最高分 */
  best: number;
}

/**
 * 写作练习：按中文提示写一句目标语，提交后按**文本相似度**给 0-100 分。
 *
 * ★ 2026-12-02 新增（用户诉求：教材要分「语法 / 单词 / 写作 / 听力 / 口语」模块）。
 *
 * 判分口径（utils/learnDrills.ts 的 writingScore）：
 *   · 相似度用 Dice bigram（与口语同款算法）——不要求逐字一致，句式接近就有分；
 *   · 关键词命中另占 40% 权重——关键词都写上了就不该判 0 分；
 *   · 什么都没写 ⇒ 0 分（绝不因为"没写"而给分）。
 *
 * 为什么不做 AI 批改：写作模块要**离线、即时、零额度**地给反馈，
 * 云端 LLM 批改引入延迟、失败态与额度成本；
 * 这里先给可核对的相似度分，AI 批改可作为后续增强。
 */
function WritingDrill({ course, accent, accentText = accent, best }: WritingDrillProps) {
  const t = useT();
  const uiLang = useLanguageStore((s) => s.lang) as 'zh' | 'en';
  const tasks = useMemo(() => buildWritingTasks(course), [course]);
  const [idx, setIdx] = useState(0);
  const [draft, setDraft] = useState('');
  const [score, setScore] = useState<number | null>(null);
  const [done, setDone] = useState(false);

  const task: WritingTask | undefined = tasks[idx];

  const submit = () => {
    if (!task) return;
    if (!draft.trim()) {
      Taro.showToast({ title: learnText(uiLang, 'writingEmpty'), icon: 'none' });
      return;
    }
    const pct = writingScore(task, draft);
    setScore(pct);
    if (pct >= 60) vibrateCorrect();
  };

  const next = () => {
    if (!task) return;
    if (idx + 1 >= tasks.length) {
      // 只记**真实**得分（不写死 100；见 SpeakingDrill 同款注释）
      if (score !== null) addDrillResult(course.id, 'writing', score);
      setDone(true);
    } else {
      setIdx(idx + 1);
      setDraft('');
      setScore(null);
    }
  };

  const restart = () => {
    setIdx(0);
    setDraft('');
    setScore(null);
    setDone(false);
  };

  if (done || !task) {
    return (
      <DrillFinish
        emoji='✍️'
        title={learnText(uiLang, 'writingDone')}
        score={learnText(uiLang, 'writingScore', { score: score ?? 0 })}
        best={Math.max(best, score ?? 0)}
        accent={accent}
        accentText={accentText}
        onRestart={restart}
      />
    );
  }

  const tone =
    score === null ? '' : score >= 80 ? 'writingGood' : score >= 50 ? 'writingClose' : 'writingRetry';

  return (
    <View className={styles.drillWrap}>
      <DrillProgress current={idx + 1} total={tasks.length} accent={accent} />
      <Text className={styles.drillHint}>{learnText(uiLang, 'writingHint')}</Text>

      <View className={styles.drillCard}>
        <Text className={styles.stem}>{task.prompt}</Text>
      </View>

      <View className={styles.writeBox}>
        <Input
          className={styles.writeInput}
          value={draft}
          placeholder={learnText(uiLang, 'writingPlaceholder')}
          placeholderClass={styles.writePlaceholder}
          onInput={(e) => setDraft(e.detail.value)}
          disabled={score !== null}
        />
        {score === null ? (
          <Text className={styles.btnPrimary} style={{ background: accent }} onClick={submit}>
            {learnText(uiLang, 'writingSubmit')}
          </Text>
        ) : null}
      </View>

      {score !== null ? (
        <DrillRevealBox>
          <Text className={styles.scoreNum} style={{ color: accentText }}>
            {learnText(uiLang, 'writingScore', { score })}
          </Text>
          <Text className={styles.revealCn}>{learnText(uiLang, tone as keyof LearnTextPack)}</Text>
          <Text className={styles.revealCn}>{task.reference}</Text>
          <Text className={styles.masteredCount}>{task.referenceCn}</Text>
          <Text
            className={styles.btnPrimary}
            style={{ background: accent }}
            onClick={next}
          >
            {idx + 1 >= tasks.length ? t('learn.finish') : t('learn.next')}
          </Text>
        </DrillRevealBox>
      ) : null}
    </View>
  );
}

export default WritingDrill;
