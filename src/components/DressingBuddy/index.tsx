import { View } from '@tarojs/components';
import type { DressTier } from '@/utils/weatherView';
import styles from './index.module.scss';

/**
 * 晨报穿衣建议旁的「换装小人」。
 *
 * 档位不在这里判定：`dressTier()`（`src/utils/weatherView.ts`）与文案 `dressAdvice()`
 * 共用同一张 `DRESS_BANDS` 表和同一个体感温度 —— 否则会出现「文案说夹克、小人穿羽绒服」。
 *
 * 为什么是**线稿 + 淡填充**而不是纯线稿：这个小人承担的是「扫一眼知道穿什么」，
 * 纯线稿在 44×52 上能把「有没有外套」画清楚，却画不清「外套有多厚、里面穿没穿」——
 * 层次信息（内外、厚薄）靠面积差表达，只剩线就会退化成几个套在一起的框。
 * 淡填充只用来分区（皮肤 / 内搭 / 外套 / 下装），不承担档位判定；档位一律靠轮廓：
 * 袖长（短/长）、裤型（短裤/长裤）、外套有无、外套长度、外套厚度、围巾、护耳帽。
 *
 * 为什么用纯 View/CSS 而不是图片：微信端 inline `<svg>` 不渲染，8 套穿搭各出一张图
 * 还要处理 2x/3x 与深色模式；纯 CSS 两端同一份 DOM，体积为 0。
 * 尺寸用大写 `PX`（小写 px 在 H5 会被 pxtransform 当 rpx 缩小，见 AGENTS.md §3.3）。
 *
 * 结构是**静态的**：8 档的每一件衣服都在 DOM 里，显隐与尺寸全部由档位类上的
 * CSS 变量控制。好处是「档位差异」只有一处可改（scss），也不用在 JSX 里写 8 个
 * 三元表达式；对外还能整块复制出去做两版对比（同一份 DOM + 同一份 CSS）。
 */
interface Props {
  tier: DressTier;
  /** 收在穿衣行左侧（默认 44×52）；false 时按原尺寸 56×66 */
  compact?: boolean;
  /**
   * 视觉版本：`line` = 纯线稿；`lineFill` = 线稿 + 淡填充（默认）。
   * 保留两版是为了能并排出图比较，实际只渲染 `lineFill`。
   */
  variant?: 'line' | 'lineFill';
}

export default function DressingBuddy({ tier, compact = true, variant = 'lineFill' }: Props) {
  return (
    <View
      className={`${styles.buddy} ${styles[tier]} ${compact ? styles.compact : ''} ${
        variant === 'line' ? styles.vLine : ''
      }`}
    >
      <View className={styles.plate} />
      <View className={styles.figure}>
        {/* 画序 = DOM 序：腿 → 头 → 上身（外套/开襟/围巾/手臂）。
            腿必须最先画，否则腿的顶边会压在上身下摆上、把腰线切开。 */}
        <View className={styles.legs}>
          <View className={styles.leg}>
            <View className={styles.shoe} />
          </View>
          <View className={styles.leg}>
            <View className={styles.shoe} />
          </View>
        </View>
        <View className={styles.head}>
          <View className={styles.hair} />
          <View className={styles.hat} />
          <View className={styles.face}>
            <View className={`${styles.cheek} ${styles.cheekL}`} />
            <View className={`${styles.cheek} ${styles.cheekR}`} />
            <View className={`${styles.eye} ${styles.eyeL}`} />
            <View className={`${styles.eye} ${styles.eyeR}`} />
            <View className={styles.mouth} />
          </View>
        </View>
        {/* 手臂画在**上身之前**：肩关节被上身盖住，袖根不会在肩外吊着一个圆头，
            袖子的内边也不会和外套的轮廓并成两条线（第一版两个毛病都踩了） */}
        <View className={`${styles.arm} ${styles.armL}`}>
          <View className={styles.sleeve} />
          <View className={styles.hand} />
        </View>
        <View className={`${styles.arm} ${styles.armR}`}>
          <View className={styles.sleeve} />
          <View className={styles.hand} />
        </View>
        <View className={styles.body}>
          <View className={styles.coat} />
          <View className={styles.inner} />
          <View className={styles.scarf} />
        </View>
      </View>
    </View>
  );
}
