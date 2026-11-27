import { View, Text } from '@tarojs/components';
import { useT } from '@/store/language';
import type { LangKey } from '@/store/language';
import { flowNextSteps, openFlowNode, type FlowNode } from '@/utils/flowMap';
import styles from './index.module.scss';

/**
 * 「接下来」——由流程图（src/utils/flowMap.ts）驱动的下一步出口。
 *
 * 为什么做成组件而不是各页手写跳转：
 *   · 流程只有**一处**事实源；加一条流程 = 图里加一行 + 页面上放一个 <FlowNextSteps />
 *   · 门禁（.tools/verify-flow-links.mjs）能逐条核对「图上有、代码里跳得动」
 *   · 命中区与深色主题统一走样式，不用每页各写一遍
 */
export function FlowNextSteps({ from }: { from: string }) {
  const t = useT();
  const steps: FlowNode[] = flowNextSteps(from);
  if (steps.length === 0) return null;

  return (
    <View className={styles.block}>
      <Text className={styles.title}>{t('flow.nextTitle')}</Text>
      <Text className={styles.hint}>{t('flow.nextHint')}</Text>
      <View className={styles.list}>
        {steps.map((node) => (
          <View
            key={node.id}
            className={styles.row}
            data-flow-target={node.route}
            onClick={() => openFlowNode(node)}
          >
            <Text className={styles.rowTitle}>{t(node.titleKey as LangKey)}</Text>
            <Text className={styles.rowGo}>›</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export default FlowNextSteps;
