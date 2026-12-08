/**
 * StudyHeatmap —— 练习热力图（2026-12-03）。
 *
 * 为什么要有：学习页学科侧只有三个数字（已练/正确率/错题），
 * 看不到「我哪天在练、哪天断了」。答题记录里本来就有日期，缺的只是这张图。
 *
 * 口径（必须说清，否则会误导）：
 *   · 每格 = 一天，深浅 = 当天**答题次数**（record 一次算一次，重做同一题也算）；
 *   · 只统计本机记录（该键不跨设备同步，副标题已注明）；
 *   · 升级前没有日活记录，所以老用户的历史是空的 —— 不猜、不补。
 *
 * 不支持点击：目前没有按天回看的能力，做个能点却点不出东西的格子是在骗人。
 * 日期计算全部在 utils/heatmap.ts（纯函数，有断言），这里只负责画。
 */
import { useMemo } from 'react';
import { View, Text } from '@tarojs/components';
import classnames from 'classnames';
import { learnText, type LearnUiLang } from '@/utils/learn';
import { buildHeatmap } from '@/utils/heatmap';
import styles from './index.module.scss';

export interface StudyHeatmapProps {
  /** 日期键（YYYY-MM-DD）→ 当天答题次数 */
  counts: Record<string, number>;
  /** 显示多少列（周）。默认 16 周 ≈ 4 个月 */
  weeks?: number;
  uiLang: LearnUiLang;
}

export function StudyHeatmap({ counts, weeks = 16, uiLang }: StudyHeatmapProps) {
  const { columns, activeDays, total } = useMemo(() => buildHeatmap(counts, weeks), [counts, weeks]);

  return (
    <View className={styles.wrap}>
      <View className={styles.head}>
        <Text className={styles.title}>{learnText(uiLang, 'heatmapTitle')}</Text>
        <Text className={styles.meta}>{learnText(uiLang, 'heatmapRange', { n: weeks })}</Text>
      </View>

      <View className={styles.grid}>
        {columns.map((col) => (
          <View className={styles.col} key={col[0].key}>
            {col.map((cell) => (
              <View
                key={cell.key}
                className={classnames(
                  styles.cell,
                  !cell.future && styles[`lv${cell.level}`],
                  cell.future && styles.cellFuture
                )}
              />
            ))}
          </View>
        ))}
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
