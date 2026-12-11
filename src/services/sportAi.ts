/**
 * 运动 AI 意见的**调用与失败处理**（会员能力，见 services/capabilities）。
 *
 * 三条硬约束（改之前先读）：
 *  1. **前端没有 key**：调用走 `cloudLlmChat`（H5 由平台云端网关下发模型，key 在服务端）。
 *     本文件不出现任何 API key / endpoint / 秘钥，也不允许以后加。
 *  2. **只发算出来的指标，不发轨迹坐标**：提示词构造在 utils/sportReviewPrompt（纯函数），
 *     那里没有任何经纬度。
 *  3. **不编**：拿不到结果就返回结构化失败，页面显示「暂时拿不到建议」+ 重试；
 *     数据不足直接 `no-data`，不硬生成一段套话。
 */
import { buildReviewPrompt, hasAnalyzableData } from '@/utils/sportReviewPrompt';
import type { RunRecord } from '@/data/sport';
import { cloudLlmChat } from './cloudLlm';

export type SportReviewFailure =
  /** 数据不足（没有距离/时长太短），不该消耗一次生成 */
  | 'no-data'
  /** 云端不可用 / 超时 / 被熔断 */
  | 'unavailable'
  /** 返回内容不可用（空串、明显不是建议） */
  | 'bad-output';

export type SportReviewResult = { ok: true; text: string } | { ok: false; reason: SportReviewFailure };

/** 进程内缓存：同一条记录 + 同一份数据不重复生成（刷新页面后仍会重新问） */
const cache = new Map<string, string>();

function cacheKey(r: RunRecord): string {
  return [r.id, r.type, r.distanceM, r.durationSec, r.samples.length, r.steps ?? 0].join('|');
}

/**
 * 生成一条意见。永不 reject（失败返回结构化原因）。
 * `runs` 用来做同期对比；`now` 由调用方传，便于测试固定时间。
 */
export async function requestSportReview(
  record: RunRecord,
  runs: RunRecord[],
  now: number = Date.now()
): Promise<SportReviewResult> {
  if (!hasAnalyzableData(record)) return { ok: false, reason: 'no-data' };
  const key = cacheKey(record);
  const hit = cache.get(key);
  if (hit) return { ok: true, text: hit };

  const { system, userContent } = buildReviewPrompt(record, runs, now);
  let raw: string | null = null;
  try {
    raw = await cloudLlmChat({ system, userContent });
  } catch (err) {
    console.warn('[sportAi] request failed:', err);
    return { ok: false, reason: 'unavailable' };
  }
  if (!raw) return { ok: false, reason: 'unavailable' };

  // 模型偶尔会把 JSON 契约回显出来（cloudLlmChat 只保证拿到文本，不校验业务语义）
  const text = String(raw)
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/^\s*\{[\s\S]*\}\s*$/, '')
    .trim();
  if (!text || text.length < 12) return { ok: false, reason: 'bad-output' };

  cache.set(key, text);
  return { ok: true, text };
}
