/**
 * pages/notify —— 通知（设计稿 p17）。
 *
 * 数据只来自 notifyLog：应用里真实发生过的事件（晨报生成、提取完成…）。
 * 没有事件时就是空态 —— 不用假条目把页面填满（用户会照通知去收件箱找，找不到就是骗）。
 *
 * ★ 2026-12-09 旅程审计 P2-7：
 *   ① 副文案写「点开看看」，但行**没有 onClick** —— 点了没有任何反应（hash 都不变）。
 *      现在每行都能打开对应内容：晨报 → 晨报页、日程提醒 → 日程页、提取完成 → 收件箱；
 *      没有去向的条目点一下会明确说「这条通知没有可打开的页面」，不做空承诺。
 *   ② 20 分钟刷了 3 条「晨报已生成」。新写入由 notifyLog 合并（NOTIFY_MERGE_WINDOW_MS），
 *      历史日志里已有的多条在**展示层**合并成一条并用 ×N 标明 —— 不静默删历史。
 */
import { useCallback, useMemo, useState } from 'react';
import classnames from 'classnames';
import { View, Text } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import {
  KEEP_DAYS,
  NOTIFY_MERGE_WINDOW_MS,
  formatNotifyTime,
  groupNotify,
  listNotify,
  type NotifyEntry,
  type NotifyKind
} from '@/data/notifyLog';
import { pressableProps } from '@/utils/a11y';
import styles from './index.module.scss';

const KIND_ICON: Record<NotifyKind, string> = {
  briefing: '📄',
  extract: '✓',
  reminder: '⏰',
  system: 'ⓘ'
};

/** 通知 → 对应内容。briefing / reminder 是 tab 页（switchTab），其余是普通二级页。 */
const KIND_ROUTE: Partial<Record<NotifyKind, { url: string; tab: boolean }>> = {
  briefing: { url: '/pages/briefing/index', tab: true },
  reminder: { url: '/pages/calendar/index', tab: true },
  extract: { url: '/pages/inbox/index', tab: false }
};

type NotifyRow = NotifyEntry & { mergedCount: number };

/**
 * 展示层合并：把同一类、相隔不超过合并窗口的连续条目并成一条（保留最新那条）。
 * 只合并 briefing —— 每条 reminder 对应不同日程，合并会把真正的提醒吞掉。
 */
function collapseNotifies(entries: NotifyEntry[]): NotifyRow[] {
  const out: NotifyRow[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.kind === 'briefing' && e.kind === 'briefing' && last.at - e.at <= NOTIFY_MERGE_WINDOW_MS) {
      last.mergedCount += 1;
      continue;
    }
    out.push({ ...e, mergedCount: 1 });
  }
  return out;
}

export default function NotifyPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const [entries, setEntries] = useState<NotifyEntry[]>([]);
  const [now, setNow] = useState(Date.now());

  const reload = useCallback(() => {
    setNow(Date.now());
    setEntries(listNotify());
  }, []);

  useDidShow(reload);

  const rows = useMemo(() => collapseNotifies(entries), [entries]);
  const groups = useMemo(() => groupNotify(rows, now), [rows, now]);

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  /** 点条目 → 打开对应内容。跳转失败必须出声（点了没反应正是这次要修的缺陷）。 */
  const openEntry = useCallback(
    (row: NotifyRow) => {
      const target = KIND_ROUTE[row.kind];
      if (!target) {
        Taro.showToast({ title: t('notify.noTarget'), icon: 'none', duration: 2000 });
        return;
      }
      const task = target.tab ? Taro.switchTab({ url: target.url }) : Taro.navigateTo({ url: target.url });
      task.catch(() => {
        // tab 页在个别入口上 switchTab 会被拒：退回 reLaunch 保证「点得动」
        Taro.reLaunch({ url: target.url }).catch(() => {
          Taro.showToast({ title: t('notify.openFailed'), icon: 'none' });
        });
      });
    },
    [t]
  );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={handleBack} {...pressableProps(t('common.back'))}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('notify.title')}</Text>
        <Text className={styles.keep}>{t('notify.keep', { days: KEEP_DAYS })}</Text>
      </View>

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
              {g.items.map((e) => {
                const actionable = !!KIND_ROUTE[e.kind];
                return (
                  <View
                    key={e.id}
                    className={actionable ? `${styles.row} ${styles.rowActionable}` : styles.row}
                    data-notify-kind={e.kind}
                    data-notify-target={KIND_ROUTE[e.kind]?.url || ''}
                    onClick={() => openEntry(e)}
                    {...pressableProps(e.title)}
                  >
                    <View className={`${styles.badge} ${styles[`badge_${e.kind}`] || ''}`}>
                      <Text className={styles.badgeText}>{KIND_ICON[e.kind]}</Text>
                    </View>
                    <View className={styles.rowMain}>
                      <Text className={styles.rowTitle}>{e.title}</Text>
                      <Text className={styles.rowDesc}>{e.desc}</Text>
                    </View>
                    <View className={styles.rowSide}>
                      <Text className={styles.rowTime}>{formatNotifyTime(e.at, now)}</Text>
                      {e.mergedCount > 1 ? (
                        <Text className={styles.rowMerged}>{`×${e.mergedCount}`}</Text>
                      ) : null}
                    </View>
                    {actionable ? <Text className={styles.rowChevron}>›</Text> : null}
                  </View>
                );
              })}
            </View>
          </View>
        ))
      )}
    </View>
  );
}
