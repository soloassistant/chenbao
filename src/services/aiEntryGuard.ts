/**
 * 所有「非助手」AI 入口的统一闸门（2026-11-19）。
 *
 * 背景：出题 / 错题讲解直接调 cloudLlmChat，绕过了助手里那套
 * 「内容检查 → 额度检查 → 调用 → 一次记账」的流程。结果用户的额度、
 * 后台统计与实际模型调用三者口径不一致。
 *
 * 这里只收口**调用前后**的纪律；真正的模型请求仍由 cloudLlmChat 发出，
 * 它自己写一条 llm_events。因此 afterAiCall 只补本地镜像，不再写第二条云端记录。
 *
 * ★ 2026-12-08（审计 P1-2）：入口分档。会员 = AI 对话与执行；免费 = 基础功能 +
 *   三项有额度的 AI（收件箱文字提取 / AI 精选 / AI 比价）。所以：
 *     · chat / gen / grade（对话、出题、批改）→ 免费上限 0（会员才有）；
 *     · extract（收件箱文字提取）→ 免费 10 次/天（与 AI 精选 INTEL_DAILY_LIMIT 同档）。
 *   `extractViaCloudLlm` 以前**完全没过闸门**，免费可无限调真实模型（真金白银）。
 */
import { screenContent } from '@/utils/contentSafety';
import { bumpLocalUsage, canChat, getAiQuota, type AiQuota } from './aiQuota';
import { FREE_CHAT_PER_DAY, FREE_EXTRACT_PER_DAY } from './aiQuotaRules';

/** AI 入口种类：决定免费档上限。新增入口必须在这里表态，不许隐式走默认。 */
export type AiEntryKind = 'chat' | 'extract' | 'gen' | 'grade';

const FREE_LIMIT_BY_ENTRY: Record<AiEntryKind, number> = {
  chat: FREE_CHAT_PER_DAY,
  gen: FREE_CHAT_PER_DAY,
  grade: FREE_CHAT_PER_DAY,
  extract: FREE_EXTRACT_PER_DAY
};

export type GuardOutcome =
  | { ok: true }
  | { ok: false; reason: 'unsafe' }
  /** quota 带上判定结果：调用方要展示「每天几次 / 会员不限」时不用再查一次云端。 */
  | { ok: false; reason: 'quota'; quota: AiQuota };

/**
 * 闸门拒绝。提取链路**必须原样上抛**：调用方一旦把它当普通失败吞掉，
 * 就会落到本地示例数据（假数据），用户看到的不是「额度用完」而是「提取成功」。
 */
export class AiEntryBlockedError extends Error {
  readonly reason: 'quota' | 'unsafe';
  /** 该入口的免费档上限；unsafe 时为 0（不涉及额度） */
  readonly limit: number;

  constructor(reason: 'quota' | 'unsafe', limit = 0) {
    super(`ai-entry-blocked:${reason}`);
    this.name = 'AiEntryBlockedError';
    this.reason = reason;
    this.limit = limit;
    // ES2017 目标下 Error 子类的原型链在压缩/转译后可能断，instanceof 兜底
    Object.setPrototypeOf(this, AiEntryBlockedError.prototype);
  }
}

/** 调用模型前：先内容检查，再额度闸门。任何一个不过都不许发出请求。 */
export async function guardAiEntry(userContent: string, entry: AiEntryKind = 'chat'): Promise<GuardOutcome> {
  if (!screenContent(userContent).ok) return { ok: false, reason: 'unsafe' };
  const quota = await getAiQuota(new Date(), FREE_LIMIT_BY_ENTRY[entry]);
  if (!canChat(quota)) return { ok: false, reason: 'quota', quota };
  return { ok: true };
}

/** 调用成功后：检查输出内容 + 补本地额度镜像（云端已由 cloudLlmChat 记过，绝不重复记）。 */
export function finishAiEntry(raw: string): { ok: true } | { ok: false; reason: 'unsafe' } {
  if (!screenContent(raw).ok) return { ok: false, reason: 'unsafe' };
  bumpLocalUsage();
  return { ok: true };
}
