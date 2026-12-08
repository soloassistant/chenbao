import { View, Text } from '@tarojs/components';
import styles from './index.module.scss';

interface EmptyStateProps {
  icon?: string;
  title: string;
  hint?: string;
  /**
   * 主行动按钮文案。**只在同时给了 onAction 时才渲染。**
   *
   * 为什么加（2026-10-12 增长审计）：空状态里写「去收件箱把微信消息转发进来」，
   * 用户却被迫自己在底栏找「收件箱」——文案指挥了一个**不可点击**的动作，
   * 激活漏斗上这是个死胡同（晨报首屏对新用户 100% 是空态）。
   */
  action?: string;
  onAction?: () => void;
  /**
   * 2026-12-07 C7：次级入口（纯文字链接）。
   * 收藏空态原来只有「订阅解锁云端同步」——文案说去收件箱、按钮却指向付款，
   * 用户点了只会更困惑。主 CTA 回到「去收件箱」，订阅降为这里的次级链接。
   */
  secondaryAction?: string;
  onSecondaryAction?: () => void;
}

/** 空状态占位组件 */
export default function EmptyState({
  icon = '🌅',
  title,
  hint,
  action,
  onAction,
  secondaryAction,
  onSecondaryAction
}: EmptyStateProps) {
  return (
    <View className={styles.container}>
      <Text className={styles.icon}>{icon}</Text>
      <Text className={styles.title}>{title}</Text>
      {hint ? <Text className={styles.hint}>{hint}</Text> : null}
      {action && onAction ? (
        <View className={styles.action} onClick={onAction}>
          <Text className={styles.actionText}>{action}</Text>
        </View>
      ) : null}
      {secondaryAction && onSecondaryAction ? (
        <Text className={styles.secondary} onClick={onSecondaryAction}>
          {secondaryAction}
        </Text>
      ) : null}
    </View>
  );
}
