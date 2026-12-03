import { View, Text } from '@tarojs/components';
import classnames from 'classnames';
import { useT } from '@/store/language';
import type { LangKey } from '@/store/language';
import { flowNextSteps, openFlowNode, type FlowStep } from '@/utils/flowMap';
import styles from './index.module.scss';

/**
 * 「接下来」——由流程图（src/utils/flowMap.ts）驱动的下一步出口。
 *
 * 为什么做成组件而不是各页手写跳转：
 *   · 流程只有**一处**事实源；加一条流程 = 图里加一行 + 页面上放一个 <FlowNextSteps />
 *   · 门禁（.tools/verify-flow-links.mjs）能逐条核对「图上有、代码里跳得动」
 *   · 命中区与深色主题统一走样式，不用每页各写一遍
 *
 * params：页面把自己知道的查询参数交给组件（如学习页的 courseId / 当前语种 lang）。
 *   组件**只**把「这条边声明需要的参数」拼进目标 URL（见 flowMap 的 buildFlowUrl）
 *   ⇒ 别的目标页不会收到无关参数；缺参由门禁拦（requires 必须由起点页提供）。
 *
 * avoidFab：页面右下角有**固定定位的圆形按钮**（账本页的「记账」FAB，56PX 宽、
 *   距右 32rpx）时必须传 true —— 否则「接下来」的行会横穿 FAB 的位置，
 *   点行尾会点到 FAB 上（命中区门禁实测：320 档重叠 45×35）。
 */
export function FlowNextSteps({
  from,
  avoidFab,
  params,
  track
}: {
  from: string;
  avoidFab?: boolean;
  params?: Record<string, string>;
  /** 学习页的两条赛道（2026-12-03）：传了只出该赛道的下一步，不传 = 全部 */
  track?: 'language' | 'subject';
}) {
  const t = useT();
  const steps: FlowStep[] = flowNextSteps(from, track);
  if (steps.length === 0) return null;

  return (
    <View className={classnames(styles.block, avoidFab && styles.blockFabSafe)}>
      <Text className={styles.title}>{t('flow.nextTitle')}</Text>
      <Text className={styles.hint}>{t('flow.nextHint')}</Text>
      <View className={styles.list}>
        {steps.map((node) => (
          <View
            key={node.id}
            className={styles.row}
            data-flow-target={node.route}
            onClick={() => openFlowNode(node, params)}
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
