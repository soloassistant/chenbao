/**
 * pages/bookLibrary —— 图书库（接入预留，2026-12-09）。
 *
 * 现在只做骨架：标题、一句说明、空态。
 *   · 书目读取层：src/services/bookLibrary.ts（当前返回空数组）；
 *   · 入口开关：src/config/bookLibrary.ts（默认关闭，线上看不到入口）。
 *
 * 不画示例数据：这一页上的每一条都必须来自真实书目；没有数据就显示空态。
 * 页面根挂 themeModeClass / brandVars：小程序端没有 html 兜底，主题类必须由页面自带
 * （verify:interaction 的 M81 守这条）。
 */
import classnames from 'classnames';
import { Text, View } from '@tarojs/components';
import SubPageHeader from '@/components/SubPageHeader';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import styles from './index.module.scss';

export default function BookLibraryPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SubPageHeader fallbackUrl="/pages/mine/index" />
      <View className={styles.head}>
        <Text className={styles.title}>{t('bookLibrary.title')}</Text>
        <Text className={styles.desc}>{t('bookLibrary.desc')}</Text>
      </View>
      <View className={styles.empty}>
        <Text className={styles.emptyTitle}>{t('bookLibrary.emptyTitle')}</Text>
        <Text className={styles.emptyHint}>{t('bookLibrary.emptyHint')}</Text>
      </View>
    </View>
  );
}
