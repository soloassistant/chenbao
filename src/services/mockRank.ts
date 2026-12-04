/**
 * 匿名模考排名（2026-12-03）。
 *
 * 为什么走服务端：分布必须聚合多个用户，而云库 RLS 是 owner_id = auth.uid()，
 * 客户端**读不到别人的行**。所以分数落在 mock_rankings（只允许 insert、没有 select 策略），
 * 由 security definer 函数 mock_rank_percentile 在服务端算百分位，**只返回一个数字**，
 * 任何人的明细都不出库。
 *
 * 匿名设计（写死在表上，不是承诺）：
 *   · 表里只有 exam_system / subject / score / total / created_at；
 *   · 没有 user id、没有设备指纹、没有 IP；
 *   · 因此无法回溯「这条是谁传的」，也无法撤单条 —— 只能整体删除。
 *
 * 样本不足不显示：少于 5 人时百分位没有意义，还容易反推（就你一个人）。
 */
import { getCloudDatabase, getCloudRpc } from './cloudAuth';

export interface RankResult {
  /** 超过多少比例的考生（0–100）；null = 样本不足，按 UI 约定不显示 */
  pct: number | null;
  /** 该「体系+学科」桶里的样本数 */
  sample: number;
}

/** 与服务端 mock_rank_percentile 里的 5 保持一致 */
export const RANK_MIN_SAMPLE = 5;

export interface RankInput {
  examSystem: string;
  subject: string;
  score: number;
  total: number;
}

/**
 * 提交本次分数并取回百分位。
 *
 * 失败一律返回 null（不抛）：排名是锦上添花，拿不到不能让成绩页崩。
 * 但「没登录 / 后端不可用」都值得留痕 —— console.error（warn 会被生产构建剔除）。
 */
export async function submitAndRank(input: RankInput): Promise<RankResult | null> {
  const db = await getCloudDatabase();
  if (!db) {
    console.error('[mockRank] cloud database unavailable');
    return null;
  }
  try {
    const ins = await db.from('mock_rankings').insert({
      exam_system: input.examSystem,
      subject: input.subject,
      score: input.score,
      total: input.total
    });
    if (ins && ins.error) {
      console.error('[mockRank] insert failed:', ins.error.code || '', ins.error.message || '');
      return null;
    }

    const rpc = await getCloudRpc();
    if (!rpc) {
      console.error('[mockRank] rpc unavailable');
      return null;
    }
    const res = await rpc<Array<{ pct: number | null; sample: number }>>('mock_rank_percentile', {
      p_system: input.examSystem,
      p_subject: input.subject,
      p_score: input.score
    });
    if (res.error) {
      console.error('[mockRank] percentile failed:', res.error.code || '', res.error.message || '');
      return null;
    }
    const row = Array.isArray(res.data) ? res.data[0] : null;
    if (!row) return null;
    return {
      pct: typeof row.pct === 'number' ? row.pct : null,
      sample: Number(row.sample) || 0
    };
  } catch (err) {
    console.error('[mockRank] submitAndRank threw:', err);
    return null;
  }
}
