/**
 * 反馈块里的「复习计划」一行 —— 2026-12-10 收尾。
 *
 * 为什么单独抽成纯函数：`下次复习：1 天 · ease 2.5` 里两个数都取自**刚算出来的计划值**，
 * 只有写库后被读回比对通过（= 真的生效）才成立。旧版在反馈块里无条件渲染，
 * 保存失败时照样写「下次复习：1 天」—— 保存都没成功，却在承诺复习时间。
 *
 * 把「是否已落盘」做成入参，失败态在类型上就取不到这一行（返回 null），
 * 门禁也能直接断言，不靠"记得别写"。
 */
import { dueLabel, type Sm2State } from '@/utils/sm2';

/**
 * 复习计划行；`saved === false` 时返回 null（调用方不得回退到一个默认时间）。
 * @param saved 这次作答是否已被写库并读回确认
 * @param state 写入后的 SM-2 状态（未确认时它只是计划，不是事实）
 * @param nextDueLabel 「下次复习」这个词本身（随语言）
 */
export function planLine(
  saved: boolean,
  state: Sm2State,
  nextDueLabel: string,
  lang: 'zh' | 'en' = 'zh'
): string | null {
  if (!saved) return null;
  return `${nextDueLabel}：${dueLabel(state, lang)} · ease ${state.ef.toFixed(2)}`;
}
