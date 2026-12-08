/**
 * pages/notify —— 通知（设计稿 p17）。
 *
 * 数据只来自 notifyLog：应用里真实发生过的事件（晨报生成、提取完成…）。
 * 没有事件时就是空态 —— 不用假条目把页面填满（用户会照通知去收件箱找，找不到就是骗）。
 *
 * 2026-12-07 C3：此前本页只能看。现在：
 *   · 行可点 → 按 kind 回到发生地（晨报 / 收件箱），不再"看到了却去不了"；
 *   · 顶部「全部已读 / 清空」—— 清空走二次确认，写盘失败如实提示（不谎报已清）；
 *   · 已读条目弱化显示，标题旁标未读数。
 */
import { useCallback, useMemo, useState } from 'react';
import classnames from 'classnames';
import { View, Text } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import {
  KEEP_DAYS,
  clearNotifyChecked,
  countNotifyUnread,
  formatNotifyTime,
  groupNotify,
  listNotify,
  markAllNotifyRead,
  type NotifyEntry,
  type NotifyKind
} from '@/data/notifyLog';
import styles from './index.module.scss';

const KIND_ICON: Record<NotifyKind, string> = {
  briefing: '📄',
  extract: '✓',
  reminder: '⏰',
  system: 'ⓘ'
};

export default function NotifyPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const [entries, setEntries] = useState<NotifyEntry[]>([]);
  const [unread, setUnread] = useState(0);
  const [now, setNow] = useState(Date.now());

  const reload = useCallback(() => {
    setNow(Date.now());
    setEntries(listNotify());
    setUnread(countNotifyUnread());
  }, []);

  useDidShow(reload);

  const groups = useMemo(() => groupNotify(entries, now), [entries, now]);

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  /**
   * 通知 → 发生地。
   * 晨报是 tabBar 页只能 switchTab（navigateTo 会直接抛）；收件箱是二级页只能 navigateTo。
   * 跳转失败给 toast —— 点了没反应是本轮反复修的同一类缺陷。
   */
  const openEntry = useCallback(
    (entry: NotifyEntry) => {
      if (entry.kind === 'system') return;
      const go =
        entry.kind === 'extract'
          ? Taro.navigateTo({ url: '/pages/inbox/index' })
          : Taro.switchTab({ url: '/pages/briefing/index' });
      go.catch((err) => {
        console.error('[NotifyPage] open entry failed:', err);
        Taro.showToast({ title: t('notify.openFailed'), icon: 'none' });
      });
    },
    [t]
  );

  const handleMarkAll = useCallback(() => {
    if (unread === 0) {
      Taro.showToast({ title: t('notify.allReadAlready'), icon: 'none' });
      return;
    }
    if (!markAllNotifyRead()) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    reload();
    Taro.showToast({ title: t('notify.allReadDone'), icon: 'none' });
  }, [reload, t, unread]);

  const handleClear = useCallback(() => {
    Taro.showModal({
      title: t('notify.clearTitle'),
      content: t('notify.clearConfirm'),
      confirmText: t('notify.clear'),
      cancelText: t('common.cancel'),
      confirmColor: '#ee5a29',
      success: (res) => {
        if (!res.confirm) return;
        if (!clearNotifyChecked()) {
          Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
          return;
        }
        reload();
        Taro.showToast({ title: t('notify.cleared'), icon: 'none' });
      }
    }).catch(() => undefined);
  }, [reload, t]);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>
          {t('notify.title')}
          {unread > 0 ? <Text className={styles.unread}>{` ${unread}`}</Text> : null}
        </Text>
        <Text className={styles.keep}>{t('notify.keep', { days: KEEP_DAYS })}</Text>
      </View>

      {entries.length > 0 ? (
        <View className={styles.tools}>
          <Text
            className={unread === 0 ? `${styles.toolLink} ${styles.toolLinkDim}` : styles.toolLink}
            onClick={handleMarkAll}
          >
            {t('notify.markAllRead')}
          </Text>
          <Text className={styles.toolLink} onClick={handleClear}>
            {t('notify.clear')}
          </Text>
        </View>
      ) : null}

      {groups.length === 0 ? (
        <View className={styles.emptyBox}>
          <Text className={styles.emptyIcon}>🔔</Text>
          <Text className={styles.emptyTitle}>{t('notify.empty')}</Text>
          <Text className={styles.emptyDesc}>{t('notify.emptyDesc')}</Text>
        </View>
      ) : (
        groups.map((g) => (
          <View key={g.key} className={styles.group}>
            <Text className={styles.groupLabel}>{t(`notify.group.${g.key}`)}</Text>
            <View className={styles.card}>
              {g.items.map((e) => (
                <View
                  key={e.id}
                  className={classnames(styles.row, e.readAt && styles.rowRead, e.kind !== 'system' && styles.rowTap)}
                  onClick={() => openEntry(e)}
                >
                  <View className={`${styles.badge} ${styles[`badge_${e.kind}`] || ''}`}>
                    <Text className={styles.badgeText}>{KIND_ICON[e.kind]}</Text>
                  </View>
                  <View className={styles.rowMain}>
                    <Text className={styles.rowTitle}>{e.title}</Text>
                    <Text className={styles.rowDesc}>{e.desc}</Text>
                  </View>
                  <Text className={styles.rowTime}>{formatNotifyTime(e.at, now)}</Text>
                  {e.kind !== 'system' ? <Text className={styles.rowArrow}>›</Text> : null}
                </View>
              ))}
            </View>
          </View>
        ))
      )}
    </View>
  );
}
