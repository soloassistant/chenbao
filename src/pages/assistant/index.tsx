import classnames from 'classnames';
import { View } from '@tarojs/components';
import AiAssistant from '@/components/AiAssistant';
import FlowNextSteps from '@/components/FlowNextSteps';
import SubPageHeader from '@/components/SubPageHeader';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import styles from './index.module.scss';

/**
 * AI 助手（2026-10-27 新增）。
 *
 * 全站唯一的 AI 对话入口。之前有两个入口，而且各写了一套实现：
 *   · 晨报页底部常驻输入条（4 个快捷 chip + 输入行）—— 直接改日程，能力最强；
 *   · 悬浮球 + 浮层面板（AiAssistant 组件）—— 任何页面都能唤起。
 * 用户反馈「底部那条取消，AI 生成放设置里，剩下的全删掉」。
 *
 * 取舍说明（这是有意的功能收敛，不是遗漏）：
 *   整页模式复用 AiAssistant 组件，所以消息列表、语音输入、排班方案卡片、
 *   记忆溯源、合规常驻提示全部保留；丢掉的是晨报页那一套「4 个快捷指令 chip」，
 *   它们本质是「用自然语言下命令」的快捷方式，在对话框里直接打字同样能做到。
 */
export default function AssistantPage() {
  const theme = useThemeStore((s) => s.theme);
  const { resolved } = useThemeMode();

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SubPageHeader />
      {/* 对话区单独一层：自己占满「返回条之外」的一屏高度，
          不与下面的「接下来」抢高度（详见 index.module.scss 的 .chat / .flow）。 */}
      <View className={styles.chat}>
        <AiAssistant embedded />
      </View>
      {/* 「接下来」排在对话区**之下**：不叠在对话区上，也不压在输入行上；
          页面下滑即可完整露出、可点（滚动容器是 Taro 的 .taro_page）。 */}
      <View className={styles.flow}>
        <FlowNextSteps from='assistant' />
      </View>
    </View>
  );
}
