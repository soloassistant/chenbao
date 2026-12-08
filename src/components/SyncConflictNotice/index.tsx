/**
 * 同步冲突的全局轻提示（2026-12-07 B10）。
 *
 * 改前：跨设备冲突只在「我的」页顶部有一张卡，其他页面完全看不见 ——
 * 数据静默停在旧版，用户永远不知道"这台设备的东西没上云"。
 *
 * 现在：
 *   · 晨报首屏挂一条可关闭的轻提示，点「去处理」直达「我的」；
 *   · 我的 tab 上尽量打一个数字角标（H5 的 Taro 未实现 setTabBarBadge，
 *     该调用在 H5 是空操作；小程序端生效 —— 两端都不假装做过没做的事）。
 * 冲突清空后提示自动消失。
 */
import { useEffect, useState } from 'react';
import { Text, View } from '@tarojs/components';
import Taro from '@tarojs/taro';
import { useT } from '@/store/language';
import { getSyncConflicts, subscribeSyncConflicts } from '@/services/cloudSync';
import type { SyncConflict } from '@/utils/syncConflict';
import styles from './index.module.scss';

/** tabBar「我的」的下标（app.config tabBar.list 第 5 项） */
const MINE_TAB_INDEX = 4;

export default function SyncConflictNotice() {
  const t = useT();
  const [conflicts, setConflicts] = useState<SyncConflict[]>(() => getSyncConflicts());
  const [hidden, setHidden] = useState(false);

  useEffect(() => subscribeSyncConflicts(setConflicts), []);

  // 小程序端角标；H5 没有该能力，try 住不抛
  useEffect(() => {
    const count = conflicts.length;
    try {
      if (count > 0) {
        void Taro.setTabBarBadge({ index: MINE_TAB_INDEX, text: String(count) }).catch(() => {});
      } else {
        void Taro.removeTabBarBadge({ index: MINE_TAB_INDEX }).catch(() => {});
      }
    } catch {
      /* H5 无 tabBar API */
    }
  }, [conflicts.length]);

  if (conflicts.length === 0 || hidden) return null;

  return (
    <View className={styles.notice}>
      <Text className={styles.noticeIcon}>⚠️</Text>
      <Text className={styles.noticeText}>{t('syncConflict.banner', { n: conflicts.length })}</Text>
      <Text
        className={styles.noticeGo}
        onClick={() => {
          // 我的 是 tabBar 页：只能 switchTab
          void Taro.switchTab({ url: '/pages/mine/index' }).catch((err) => {
            console.error('[SyncConflictNotice] jump to mine failed:', err);
            Taro.showToast({ title: t('syncConflict.jumpFailed'), icon: 'none' });
          });
        }}
      >
        {t('syncConflict.go')}
      </Text>
      <Text
        className={styles.noticeClose}
        aria-label={t('common.close')}
        onClick={() => setHidden(true)}
      >
        ✕
      </Text>
    </View>
  );
}
