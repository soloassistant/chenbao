import { Text, View } from '@tarojs/components';
import type { LangKey } from '@/store/language';
import { useT } from '@/store/language';
import { resolveDressing, type DressingTier } from '@/utils/dressing';
import styles from './index.module.scss';

/**
 * 晨报天气旁的「穿衣小人」。
 *
 * 数据只有那句天气文本（见 `src/utils/dressing.ts` 文件头），所以本组件
 * 自己解析、自己降级：解析不到温度就返回 null，不占位、不编造。
 * 移动端放在天气行下方，桌面右栏放在天气卡内（variant='rail'）。
 */
interface Props {
  weatherText?: string | null;
  /** inline：移动端情报区；rail：桌面右栏天气卡 */
  variant?: 'inline' | 'rail';
}

const TIER_TEXT: Record<DressingTier, LangKey> = {
  hot: 'dressing.hot',
  warm: 'dressing.warm',
  mild: 'dressing.mild',
  cool: 'dressing.cool',
  cold: 'dressing.cold',
  freezing: 'dressing.freezing'
};

const TIER_CLASS: Record<DressingTier, string> = {
  hot: styles.hot,
  warm: styles.warm,
  mild: styles.mild,
  cool: styles.cool,
  cold: styles.cold,
  freezing: styles.freezing
};

export default function DressingBuddy({ weatherText, variant = 'inline' }: Props) {
  const t = useT();
  const advice = resolveDressing(weatherText);
  if (!advice) return null;

  const { tier, rainy, snowy, swing } = advice;
  // 短袖只盖住上臂；短裤露小腿；mild 起加外套（薄→厚），cold 起加围巾，freezing 再戴护耳帽
  const longSleeve = tier !== 'hot' && tier !== 'warm';
  const hasCoat = tier !== 'hot' && tier !== 'warm';
  const scarf = tier === 'cold' || tier === 'freezing';
  const hat = tier === 'freezing';

  const notes = [
    t(TIER_TEXT[tier]),
    swing ? t('dressing.swing') : '',
    rainy ? t('dressing.rain') : '',
    snowy ? t('dressing.snow') : ''
  ].filter(Boolean);

  const mark = rainy ? '🌧' : snowy ? '❄️' : tier === 'hot' ? '☀️' : '';

  return (
    <View className={variant === 'rail' ? `${styles.dressing} ${styles.rail}` : styles.dressing}>
      {/* 纯装饰：人物本身没有交互，也不进首屏可点预算 */}
      <View className={`${styles.buddy} ${TIER_CLASS[tier]}`}>
        <View className={styles.plate} />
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
          <View className={`${styles.body} ${hasCoat ? styles.coatBody : ''}`}>
            {/* 围巾必须挂在 body 内：挂在 figure 上会相对整个人物定位，跑到头顶去 */}
            {scarf ? <View className={styles.scarf} /> : null}
            <View className={`${styles.arm} ${styles.armL} ${longSleeve ? styles.long : ''}`}>
              <View className={styles.sleeve} />
              <View className={styles.hand} />
            </View>
            <View className={`${styles.arm} ${styles.armR} ${longSleeve ? styles.long : ''}`}>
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
        {mark ? <Text className={styles.mark}>{mark}</Text> : null}
      </View>
      <View className={styles.copy}>
        {variant === 'inline' ? <Text className={styles.title}>{t('dressing.title')}</Text> : null}
        <Text className={styles.text}>{notes.join(' · ')}</Text>
      </View>
    </View>
  );
}
