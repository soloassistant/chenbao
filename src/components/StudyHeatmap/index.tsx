/**
 * StudyHeatmap —— 练习热力图（2026-12-03；2026-12-09 加「当天明细」）。
 *
 * 为什么要有：学习页学科侧只有三个数字（已练/正确率/错题），看不到「我哪天在练、哪天断了」。
 * 答题记录里本来就有日期，缺的只是这张图。
 *
 * 口径（必须说清，否则会误导）：
 *   · 每格 = 一天，深浅 = 当天**已提交作答次数**（重做同一题也算）；未完成不染色（见下）；
 *   · 只统计本机记录（该键不跨设备同步，副标题已注明）；
 *   · 升级前没有日活记录，所以老用户的历史是空的 —— 不猜、不补。
 *
 * ★ 2026-12-09（为什么要能点）：只有活跃度看不出学得好不好。点一格给**当天明细**：
 *   作答数、正确率（样本不足时明确说「样本不足」，不拿 1 次作答的 100% 骗人）、
 *   未完成次数、各题型分布。数据全部读 `data/practiceLog.ts`，本组件不再自己算口径。
 *
 * 日期计算全部在 utils/heatmap.ts（纯函数，有断言），这里只负责画。
 */
import { useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import classnames from 'classnames';
import { learnText, type LearnUiLang } from '@/utils/learn';
import { buildHeatmap, dateKey } from '@/utils/heatmap';
import {
  MIN_SAMPLE,
  PRACTICE_TYPE_ORDER,
  dayDetail,
  heatmapCounts,
  type PracticeLog,
  type PracticeType
} from '@/data/practiceLog';
import { pressableProps } from '@/utils/a11y';
import styles from './index.module.scss';

interface HeatmapText {
  detailTitle: string;
  attempts: (n: number) => string;
  correct: (pct: number) => string;
  thin: (n: number) => string;
  /** 行内（题型分布）用的短标签：长句会把 132rpx 的格子撑成三行 */
  thinShort: string;
  abandon: (n: number) => string;
  abandonShort: (n: number) => string;
  noRecord: string;
  legacy: string;
  distTitle: string;
  noneToday: string;
  unit: string;
  /** 整张网格是一个可操作容器：读屏念这一句（不是 112 个格子各念一次） */
  gridLabel: string;
  typeNames: Record<PracticeType, string>;
}

/** 就地放一份（同款范式见 mockExamResult 的 RESULT_TEXT）：共享语言文件并行改动太多，不往里插键 */
const TEXT: Record<LearnUiLang, HeatmapText> = {
  zh: {
    detailTitle: '当天明细',
    attempts: (n) => `作答 ${n} 次`,
    correct: (pct) => `正确率 ${pct}%`,
    thin: (n) => `样本不足（${n} 次，需 ≥${MIN_SAMPLE} 次才给正确率）`,
    thinShort: '样本不足',
    abandon: (n) => `未完成 ${n} 次`,
    abandonShort: (n) => `未完成 ${n}`,
    noRecord: '这天没有作答记录',
    legacy: '升级前的记录：只记了次数，没有题型与对错',
    distTitle: '题型分布',
    noneToday: '这天没有可拆分的题型记录',
    unit: '次',
    gridLabel: '练习热力图：点击某一天，查看那天答了多少、答得怎样、各题型分布',
    typeNames: {
      single: '单选',
      multi: '多选',
      fill: '填空',
      judge: '判断',
      listen: '听音选义',
      grammar: '选词填空',
      spell: '拼写',
      wordToImage: '看词选图',
      imageToWord: '看图选词'
    }
  },
  en: {
    detailTitle: 'Day detail',
    attempts: (n) => `${n} attempts`,
    correct: (pct) => `${pct}% correct`,
    thin: (n) => `too few attempts (${n}; ${MIN_SAMPLE}+ needed for a percentage)`,
    thinShort: 'too few',
    abandon: (n) => `${n} left unfinished`,
    abandonShort: (n) => `${n} left`,
    noRecord: 'No answers recorded this day',
    legacy: 'Recorded before this update: counts only, no type or correctness',
    distTitle: 'By question type',
    noneToday: 'No per-type records for this day',
    unit: '',
    gridLabel: 'Practice heatmap: pick a day to see how many questions you answered, how well, and by type',
    typeNames: {
      single: 'Single choice',
      multi: 'Multiple choice',
      fill: 'Fill in',
      judge: 'True / false',
      listen: 'Listen & pick',
      grammar: 'Pick the word',
      spell: 'Spelling',
      wordToImage: 'Word → picture',
      imageToWord: 'Picture → word'
    }
  }
};

export interface StudyHeatmapProps {
  /** 按天 × 题型的作答日志（热力图只取其中的「已提交作答次数」） */
  log: PracticeLog;
  /** 显示多少列（周）。默认 16 周 ≈ 4 个月 */
  weeks?: number;
  uiLang: LearnUiLang;
}

export function StudyHeatmap({ log, weeks = 16, uiLang }: StudyHeatmapProps) {
  const counts = useMemo(() => heatmapCounts(log), [log]);
  const { columns, activeDays, total } = useMemo(() => buildHeatmap(counts, weeks), [counts, weeks]);
  const t = TEXT[uiLang] || TEXT.zh;
  const todayKey = dateKey(new Date());
  /**
   * 默认选哪天：优先今天（有记录的话），否则**最近一个有记录的一天**。
   * 为什么不是无脑选今天：今天还没练时，一进页面就显示「这天没有作答记录」，
   * 看起来像功能坏了 —— 明明图上有色块。
   */
  const defaultKey = useMemo(() => {
    const has = (key: string) => {
      const d = log[key];
      return !!d && (d.a > 0 || d.x > 0);
    };
    if (has(todayKey)) return todayKey;
    const keys = Object.keys(log)
      .filter((k) => k <= todayKey && has(k))
      .sort();
    return keys.length ? keys[keys.length - 1] : todayKey;
  }, [log, todayKey]);
  /** null = 还没点过格子 ⇒ 跟着 defaultKey（数据变化时自动跟上） */
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const selected = pickedKey ?? defaultKey;

  const day = dayDetail(log, selected);
  const dayRate = day && !day.legacy && day.a >= MIN_SAMPLE ? Math.round((day.c / day.a) * 100) : null;
  const dayTypes = day
    ? PRACTICE_TYPE_ORDER.filter((type) => {
        const b = day.t[type];
        return !!b && (b.a > 0 || b.x > 0);
      })
    : [];

  /**
   * 为什么「点格子」不是给每个格子挂 onClick（2026-12-09）：
   * 一格只有 32rpx（≈16px），逐个挂 click ⇒ 112 个 <44px 的可点控件 ⇒
   * `verify:touch-target` 直接把学习页判红（该页基线为 0）。而且 16px 的手指目标本来就点不准。
   * 改法：整张网格当**一个**可操作容器（尺寸够大、有读屏名字），点击时按 `data-day` 反查是哪一天。
   * 悬停（桌面）走 onMouseEnter，不产生任何可聚焦元素。
   */
  const pickDay = (e: { target?: { dataset?: Record<string, string | undefined> } }) => {
    const key = e?.target?.dataset?.day;
    if (typeof key === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(key)) setPickedKey(key);
  };

  return (
    <View className={styles.wrap}>
      <View className={styles.head}>
        <Text className={styles.title}>{learnText(uiLang, 'heatmapTitle')}</Text>
        <Text className={styles.meta}>{learnText(uiLang, 'heatmapRange', { n: weeks })}</Text>
      </View>

      <View className={styles.grid} onClick={pickDay} {...pressableProps(t.gridLabel)}>
        {columns.map((col) => (
          <View className={styles.col} key={col[0].key}>
            {col.map((cell) => (
              <View
                key={cell.key}
                data-day={cell.future ? undefined : cell.key}
                className={classnames(
                  styles.cell,
                  !cell.future && styles[`lv${cell.level}`],
                  cell.future && styles.cellFuture,
                  !cell.future && cell.key === selected && styles.cellSelected
                )}
              />
            ))}
          </View>
        ))}
      </View>

      {/* ★ 2026-12-09：当天明细。点哪格看哪天，默认今天（避免一进来是空面板） */}
      <View className={styles.detail}>
        <View className={styles.detailHead}>
          <Text className={styles.detailDate}>{selected}</Text>
          <Text className={styles.detailTag}>{t.detailTitle}</Text>
        </View>
        {!day ? (
          <Text className={styles.detailEmpty}>{t.noRecord}</Text>
        ) : (
          <>
            <View className={styles.metrics}>
              <Text className={styles.metric}>{t.attempts(day.a)}</Text>
              <Text className={classnames(styles.metric, dayRate === null && styles.metricThin)}>
                {dayRate === null ? t.thin(day.a) : t.correct(dayRate)}
              </Text>
              {day.x > 0 ? <Text className={styles.metric}>{t.abandon(day.x)}</Text> : null}
            </View>
            {day.legacy ? <Text className={styles.detailNote}>{t.legacy}</Text> : null}
            {!day.legacy ? (
              <View className={styles.dist}>
                <Text className={styles.distTitle}>{t.distTitle}</Text>
                {dayTypes.length === 0 ? (
                  <Text className={styles.detailEmpty}>{t.noneToday}</Text>
                ) : (
                  dayTypes.map((type) => {
                    const b = day.t[type]!;
                    const rate = b.a >= MIN_SAMPLE ? `${Math.round((b.c / b.a) * 100)}%` : t.thinShort;
                    return (
                      <View className={styles.distRow} key={type}>
                        <Text className={styles.distName}>{t.typeNames[type]}</Text>
                        {b.x > 0 ? <Text className={styles.distAbandon}>{t.abandonShort(b.x)}</Text> : null}
                        <Text className={styles.distNum}>
                          {b.a} {t.unit}
                        </Text>
                        <Text className={classnames(styles.distRate, b.a < MIN_SAMPLE && styles.metricThin)}>
                          {rate}
                        </Text>
                      </View>
                    );
                  })
                )}
              </View>
            ) : null}
          </>
        )}
      </View>

      <View className={styles.foot}>
        <Text className={styles.meta}>
          {learnText(uiLang, 'heatmapActiveDays', { n: activeDays })}
          {total > 0 ? ` · ${total}` : ''}
        </Text>
        <View className={styles.legend}>
          <Text className={styles.meta}>{learnText(uiLang, 'heatmapLegendLess')}</Text>
          {[0, 1, 2, 3, 4].map((lv) => (
            <View key={lv} className={classnames(styles.legendCell, styles[`lv${lv}`])} />
          ))}
          <Text className={styles.meta}>{learnText(uiLang, 'heatmapLegendMore')}</Text>
        </View>
      </View>

      {activeDays === 0 ? <Text className={styles.empty}>{learnText(uiLang, 'heatmapEmpty')}</Text> : null}
    </View>
  );
}

export default StudyHeatmap;
