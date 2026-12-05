import { View } from '@tarojs/components';
import type { DressTier } from '@/utils/weatherView';
import styles from './index.module.scss';

/**
 * 晨报穿衣建议旁的「换装小人」。
 *
 * 档位不在这里判定：`dressTier()`（`src/utils/weatherView.ts`）与文案 `dressAdvice()`
 * 共用同一张 `DRESS_BANDS` 表和同一个体感温度 —— 否则会出现「文案说夹克、小人穿羽绒服」。
 *
 * 为什么用纯 View/CSS 而不是图片：微信端 inline `<svg>` 不渲染，8 套穿搭各出一张图
 * 还要处理 2x/3x 与深色模式；纯 CSS 两端同一份 DOM，体积为 0。尺寸用大写 `PX`
 * （小写 px 在 H5 会被 pxtransform 当 rpx 缩小，见 AGENTS.md §3.3）。
 */
interface Props {
  tier: DressTier;
  /** 收在穿衣行左侧（默认，40×46）；false 时按原尺寸 52×60 */
  compact?: boolean;
}

const TIER_CLASS: Record<DressTier, string> = {
  hot: styles.hot,
  tee: styles.tee,
  lightLayer: styles.lightLayer,
  jacket: styles.jacket,
  trench: styles.trench,
  warmCoat: styles.warmCoat,
  down: styles.down,
  heavyDown: styles.heavyDown
};

export default function DressingBuddy({ tier, compact = true }: Props) {
  // 短袖只盖住上臂；短裤露小腿；lightLayer 起加外套（薄→长→厚），warmCoat 起加围巾，heavyDown 再戴护耳帽
  const longSleeve = tier !== 'hot' && tier !== 'tee';
  const hasCoat =
    tier === 'lightLayer' ||
    tier === 'jacket' ||
    tier === 'trench' ||
    tier === 'warmCoat' ||
    tier === 'down' ||
    tier === 'heavyDown';
  const longCoat = tier === 'trench';
  const scarf = tier === 'warmCoat' || tier === 'down' || tier === 'heavyDown';
  const hat = tier === 'heavyDown';

  return (
    <View className={`${styles.buddy} ${TIER_CLASS[tier]} ${compact ? styles.compact : ''}`}>
      {/* 虚拟投影：向上光束 → 人物 → 地面光环 → 扫描纹理/扫描线（都在 buddy 内，随容器走） */}
      <View className={styles.beam} />
      <View className={styles.figure}>
        <View className={styles.head}>
          <View className={styles.hair} />
          {hat ? <View className={styles.hat} /> : null}
          <View className={styles.face}>
            <View className={`${styles.cheek} ${styles.cheekL}`} />
            <View className={`${styles.cheek} ${styles.cheekR}`} />
            <View className={`${styles.eye} ${styles.eyeL}`} />
            <View className={`${styles.eye} ${styles.eyeR}`} />
            <View className={styles.mouth} />
          </View>
        </View>
        <View className={`${styles.body} ${hasCoat ? styles.coatBody : ''} ${longCoat ? styles.longCoat : ''}`}>
          {/* 围巾必须挂在 body 内：挂在 figure 上会相对整个人物定位，跑到头顶去 */}
          {scarf ? <View className={styles.scarf} /> : null}
          <View
            className={`${styles.arm} ${styles.armL} ${longSleeve ? styles.long : ''} ${hasCoat ? styles.coatArm : ''}`}
          >
            <View className={styles.sleeve} />
            <View className={styles.hand} />
          </View>
          <View
            className={`${styles.arm} ${styles.armR} ${longSleeve ? styles.long : ''} ${hasCoat ? styles.coatArm : ''}`}
          >
            <View className={styles.sleeve} />
            <View className={styles.hand} />
          </View>
          {hasCoat ? <View className={styles.inner} /> : null}
        </View>
        <View className={`${styles.legs} ${tier === 'hot' ? styles.bare : ''}`}>
          <View className={styles.leg}>
            <View className={styles.shoe} />
          </View>
          <View className={styles.leg}>
            <View className={styles.shoe} />
          </View>
        </View>
      </View>
      <View className={styles.halo} />
      <View className={styles.scan} />
      <View className={styles.scanline} />
    </View>
  );
}
