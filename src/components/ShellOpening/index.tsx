import { View, Text } from '@tarojs/components';
import { useT } from '@/store/language';
import styles from './index.module.scss';

/**
 * 壳页占位（2026-12-07 C1）。
 *
 * 改前壳页渲染 `<View />`：从旧链接进入会先闪一帧空白，用户以为打不开。
 * 现在先给「正在打开…」，跳转失败时壳页的兜底 reLaunch 也会离开这一屏。
 */
export default function ShellOpening() {
  const t = useT();
  return (
    <View className={styles.page}>
      <Text className={styles.text}>{t('common.opening')}</Text>
    </View>
  );
}
