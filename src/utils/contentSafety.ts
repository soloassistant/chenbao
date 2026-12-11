/**
 * H5 端 AI 对话的红线护栏（X11）—— 兼容层。
 *
 * 2026-12-10 起，6 条规则的**唯一实现**搬到 `src/contentSafety/index.ts`：
 *   · 同一份规则同时服务 AI 对话、昵称/社区/反馈/课堂；
 *   · 本文件只保留原导出名，避免 10+ 个调用点各改一遍，也避免出现“两套规则”；
 *   · 6 条正则的语义与 `07f945d` 完全一致（爆炸物/制毒/侵害未成年人/教唆自残/
 *     洗钱套现/代写代考），本轮不扩大、不缩小。
 *
 * 边界不变：这是**本地关键词红线**，不是第三方内容审核；不联网、不上传文本、不落盘。
 */
import { screenAiRequest, safetyRefusal, SAFETY_REFUSAL_ZH, SAFETY_REFUSAL_EN } from '../contentSafety';
import type { SafetyVerdict } from '../contentSafety';

export type { SafetyVerdict };

export function screenContent(text: string): SafetyVerdict {
  return screenAiRequest(text);
}

export { safetyRefusal, SAFETY_REFUSAL_ZH, SAFETY_REFUSAL_EN };
