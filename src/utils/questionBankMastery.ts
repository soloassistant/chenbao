/**
 * 知识点掌握度（2026-12-03）。
 *
 * 为什么要它：题库里 78 个 knowledgeTags 一直只是卡片上的一个角标 ——
 * 用户看不到「哪个知识点会、哪个不会」，也就没法像粉笔/Khan 那样按薄弱点练。
 * 这里把「题目上的 tag」和「答题记录」接起来，给出每个知识点的掌握阶梯。
 *
 * 阶梯口径（写死在这里，别在各页面各编一套）：
 *   untouched  一题都没答
 *   attempted  答过，正确率 < 70%
 *   familiar   ≥ 70%（Khan 的 Familiar 同口径）
 *   proficient ≥ 85%
 *   mastered   ≥ 95% 且该知识点下的题**全部**答过（没答过不算掌握）
 *
 * 正确率按「这些题的累计正确率」算（correctCount 之和 / attempts 之和），
 * 不是「最后一道对不对」—— 蒙对一次不能算会。
 */
import type { Question } from '@/types/questionBank';
import type { ProgressEntry } from '@/data/questionBankProgress';

export type MasteryLevel = 'untouched' | 'attempted' | 'familiar' | 'proficient' | 'mastered';

export interface TagMastery {
  tag: string;
  /** 该知识点下有多少道题 */
  total: number;
  /** 其中答过多少道 */
  attempted: number;
  /** 累计正确率（0–1）；没答过是 0 */
  correctRate: number;
  level: MasteryLevel;
}

function levelOf(attempted: number, total: number, correctRate: number): MasteryLevel {
  if (attempted === 0) return 'untouched';
  if (correctRate >= 0.95 && attempted >= total) return 'mastered';
  if (correctRate >= 0.85) return 'proficient';
  if (correctRate >= 0.7) return 'familiar';
  return 'attempted';
}

/**
 * 按知识点聚合掌握度。
 *
 * @param questions 参与统计的题目（通常是「当前体系+学科」筛出来的那批）
 * @param entries   答题记录（questionBankProgress.list()）
 */
export function tagMastery(questions: Question[], entries: ProgressEntry[]): TagMastery[] {
  const byId = new Map<string, ProgressEntry>();
  for (const e of entries) byId.set(e.questionId, e);

  const acc = new Map<string, { total: number; attempted: number; attempts: number; correct: number }>();
  for (const q of questions) {
    const e = byId.get(q.id);
    for (const tag of q.knowledgeTags || []) {
      const cur = acc.get(tag) || { total: 0, attempted: 0, attempts: 0, correct: 0 };
      cur.total += 1;
      if (e && e.attempts > 0) {
        cur.attempted += 1;
        cur.attempts += e.attempts;
        cur.correct += e.correctCount;
      }
      acc.set(tag, cur);
    }
  }

  const out: TagMastery[] = [];
  acc.forEach((v, tag) => {
    const rate = v.attempts > 0 ? v.correct / v.attempts : 0;
    out.push({
      tag,
      total: v.total,
      attempted: v.attempted,
      correctRate: rate,
      level: levelOf(v.attempted, v.total, rate)
    });
  });
  /* 排法：先把「该练的」顶上来 —— 未碰过 / 正确率低的在前，已掌握的沉底；
     同档按题量多的在前（题多的知识点更值得先处理）。 */
  const weight: Record<MasteryLevel, number> = {
    untouched: 0,
    attempted: 1,
    familiar: 2,
    proficient: 3,
    mastered: 4
  };
  return out.sort((a, b) => {
    if (weight[a.level] !== weight[b.level]) return weight[a.level] - weight[b.level];
    if (a.correctRate !== b.correctRate) return a.correctRate - b.correctRate;
    return b.total - a.total;
  });
}

/** 掌握度的一句话标签（页内文案，不碰 language.ts） */
export const MASTERY_TEXT: Record<'zh' | 'en', Record<MasteryLevel, string>> = {
  zh: {
    untouched: '未练',
    attempted: '练过',
    familiar: '入门',
    proficient: '熟练',
    mastered: '掌握'
  },
  en: {
    untouched: 'Not tried',
    attempted: 'Attempted',
    familiar: 'Familiar',
    proficient: 'Proficient',
    mastered: 'Mastered'
  }
};
