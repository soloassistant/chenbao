/**
 * pages/papers —— 历年真题库（独立页）。
 *
 * ⚠️ 真题库主体已并入题库页（pages/questionBank 的「历年真题」tab）。
 * 本页保留只是为了不让旧链接死掉 —— 两边渲染**同一个组件**（components/PaperLibrary），
 * 不存在两份实现，也就不会分叉。
 */
import { View } from '@tarojs/components';
import PaperLibrary from '@/components/PaperLibrary';
import { useT } from '@/store/language';
import { brandVars, useThemeMode, useThemeStore, themeModeClass } from '@/store/theme';
import { startMockExam } from '@/utils/mockExamNav';
import type { ExamSystem } from '@/types/questionBank';
import FlowNextSteps from '@/components/FlowNextSteps';

export default function PapersPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  return (
    <View className={themeModeClass(resolved)} style={brandVars(theme, resolved)}>
      <PaperLibrary
        showHeader
        onStartMock={({ binding, title, tags, board, level }) =>
          startMockExam(
            { title, examSystem: binding.examSystem, subject: binding.subject, tags, board, level },
            t('mock.startFailed')
          )
        }
        onStartPaper={({ title, qp, ms, examSystem, subject, board, level }) =>
          startMockExam(
            { title, examSystem: examSystem as ExamSystem, subject, tags: [], paperQp: qp, paperMs: ms, board, level },
            t('mock.startFailed')
          )
        }
      />
      <FlowNextSteps from='papers' />
    </View>
  );
}
