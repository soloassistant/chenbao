import { View, Text } from '@tarojs/components';
import { useT } from '@/store/language';
import styles from './index.module.scss';

interface UndoBarProps {
  /** 刚写进去的条数（与 apiApplyPlan 返回的 saved 同口径） */
  count: number;
  /** 撤销回调：由宿主决定怎么写回（见 utils/planUndo.ts） */
  onUndo: () => void;
  /** 撤销进行中：按钮置灰，避免连点写出两次回退 */
  busy?: boolean;
}

/**
 * 「已写入 N 条 · 撤销」横条（2026-12-10 走查补）。
 *
 * 为什么单独做：AI 排班与日历一键重排共用同一条写库通道（apiApplyPlan），
 * 批准后都会把提案卡片整个移除 —— 用户既看不到改了哪几条，也没有回退入口。
 * 这个横条只做一件事：把「刚写了 N 条」和「撤销」摆在同一行，不新增页面、不改数据层。
 */
export default function UndoBar({ count, onUndo, busy = false }: UndoBarProps) {
  const t = useT();
  return (
    <View className={styles.bar}>
      <Text className={styles.text}>✓ {t('plan.applied', { n: count })}</Text>
      <View className={busy ? styles.undoBusy : styles.undo} onClick={busy ? undefined : onUndo}>
        <Text className={styles.undoText}>{busy ? '…' : t('plan.undo')}</Text>
      </View>
    </View>
  );
}
