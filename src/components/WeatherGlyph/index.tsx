import { View } from '@tarojs/components';
import type { GlyphFamily } from '@/utils/weatherView';
import styles from './index.module.scss';

/**
 * 天气线稿图标（24px 基准，纯 View/CSS）。
 *
 * 为什么不用 emoji / 图片：
 * 1. 全站功能图标是 24px 线稿，emoji 是彩色写实图，一颗 🌧 混在一排线稿里会自成一套语言；
 * 2. emoji 的观感由系统字体决定 —— iOS、Android、Windows 三个字形宽度/基线都不同，
 *    同一行文字在两端对不齐（本项目两端同码，不能接受这种差异）；
 * 3. inline `<svg>` 在小程序端不渲染，图片要按 2x/3x 出图且不跟主题变色。
 *    纯 CSS 两端同一份 DOM，颜色走 `currentColor`，深色模式不用额外出图。
 *
 * 「描边」怎么画：云是**复合形状**（底部长条 + 两个圆弧），没有单元素能描出它的轮廓。
 * 这里用「墨色剪影 + 内缩的卡片底色剪影」叠出 1.5px 描边 —— 内层不是白色字面量，
 * 而是 `--glyph-bg`（默认取卡片底色 token），深色模式下自动跟着换。
 *
 * 尺寸：`size=24` 是 UI 规范的默认值；`size=20` 只给 15 天预报的紧凑行用，
 * 用 transform 等比缩，几何只维护一份。
 *
 * ⚠️ 形状族类名带 `fam` 前缀：`.cloud` 既是元素类名又要当族名的话，CSS Modules
 * 会生成同一个类名，元素和族互相污染（这里没有踩，是因为一开始就分开了）。
 */
interface Props {
  /** 由 `weatherGlyph(code)` 归一出来的形状族 */
  family: GlyphFamily;
  size?: 20 | 24;
  className?: string;
}

/** 8 根太阳光，从正上方开始每 45° 一根 */
const RAYS = [0, 45, 90, 135, 180, 225, 270, 315];

export default function WeatherGlyph({ family, size = 24, className }: Props) {
  const fam = styles[`fam${family.charAt(0).toUpperCase()}${family.slice(1)}`];
  return (
    <View
      className={`${styles.glyph} ${fam} ${size === 20 ? styles.s20 : ''} ${className || ''}`}
      aria-hidden
    >
      <View className={styles.canvas}>
        {/* 晴 / 多云共用：多云时缩小并挪到左上，让云压住右下角 */}
        <View className={styles.sunSun}>
          {RAYS.map((deg) => (
            <View key={deg} className={styles.ray} style={{ transform: `rotate(${deg}deg)` }} />
          ))}
          <View className={styles.sunDisc} />
        </View>
        {/* 多云时给云留一圈底色间隙，否则云和太阳的线会黏在一起 */}
        <View className={styles.gap} />
        <View className={styles.cloud} />
        <View className={styles.cloudFill} />
        {/* 雨 / 雪 / 雾 / 雷的附加符号 */}
        <View className={`${styles.fall} ${styles.fallA}`} />
        <View className={`${styles.fall} ${styles.fallB}`} />
        <View className={`${styles.fall} ${styles.fallC}`} />
        <View className={`${styles.hline} ${styles.hlineA}`} />
        <View className={`${styles.hline} ${styles.hlineB}`} />
        <View className={`${styles.bolt} ${styles.boltA}`} />
        <View className={`${styles.bolt} ${styles.boltB}`} />
      </View>
    </View>
  );
}
