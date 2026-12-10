/**
 * 运动 AI 意见的**提示词构造**（纯函数，不联网、不带 key、可单测）。
 *
 * 与 services/sportAi.ts 的分工：本文件只负责「把真实数据变成一段可核对的事实 + 约束」，
 * 调用与失败处理在 service 里。这样门禁可以直接断言「提示词里到底有什么」，
 * 而不需要假装调一次模型。
 *
 * 隐私：**不出现任何经纬度**。只发算出来的指标（距离/时长/配速/速度/分段/步数）。
 */
import {
  formatDuration,
  formatPace,
  formatSpeed,
  metricOf,
  paceSecPerKm,
  runSplits,
  speedKmh,
  weeklyByType
} from '@/data/sport';
import type { RunRecord, SportType } from '@/data/sport';

export const TYPE_ZH: Record<SportType, string> = { run: '跑步', ride: '骑行', walk: '健走' };

/** 本周期同类型汇总：只给「合计」，不给别人的数据 */
function weeklyLine(runs: RunRecord[], now: number, type: SportType): string {
  const w = weeklyByType(runs, now);
  const t = w.byType[type];
  return `本周${TYPE_ZH[type]}：${t.count} 次 / ${t.km.toFixed(2)} 公里（全部类型合计 ${w.total.count} 次 / ${w.total.km.toFixed(2)} 公里）`;
}

/** 最近同类型记录（最多 3 条，只给摘要） */
function recentLines(runs: RunRecord[], current: RunRecord, type: SportType): string[] {
  return runs
    .filter((r) => r.type === type && r.id !== current.id && r.startedAt < current.startedAt)
    .slice(0, 3)
    .map((r) => {
      const pace = paceSecPerKm(r.distanceM, r.durationSec);
      const speed = speedKmh(r.distanceM, r.durationSec);
      const when = new Date(r.startedAt);
      const date = `${when.getMonth() + 1}/${when.getDate()}`;
      const metric =
        type === 'ride'
          ? speed !== null
            ? `均速 ${formatSpeed(speed)} km/h`
            : '速度算不出'
          : pace !== null
            ? `配速 ${formatPace(pace)}/km`
            : '配速算不出';
      return `- ${date}：${formatDuration(r.durationSec)}，${(r.distanceM / 1000).toFixed(2)} 公里，${metric}`;
    });
}

/**
 * 组装提示词。**所有数字都来自这条记录本身**，没有一句是模板里的假设。
 * 缺口写「未记录」而不是留空 —— 模型不会把空白当成 0。
 */
export function buildReviewPrompt(
  record: RunRecord,
  runs: RunRecord[],
  now: number
): { system: string; userContent: string } {
  const splits = runSplits(record.samples, record.distanceM);
  const metric = metricOf(record);
  const pace = paceSecPerKm(record.distanceM, record.durationSec);
  const speed = speedKmh(record.distanceM, record.durationSec);
  const splitLines = splits.length
    ? splits
        .map((sp, i) => {
          const label =
            sp.distanceM >= 950 ? `第 ${i + 1} 公里` : `最后 ${(sp.distanceM / 1000).toFixed(2)} 公里`;
          if (record.type === 'ride') {
            const v = speedKmh(sp.distanceM, sp.sec);
            return `- ${label}：${v !== null ? `${formatSpeed(v)} km/h` : '速度不可用'}`;
          }
          return `- ${label}：${formatPace(paceSecPerKm(sp.distanceM, sp.sec))}/km（用时 ${formatDuration(sp.sec)}）`;
        })
        .join('\n')
    : '（没有轨迹采样，算不出分段 —— 不要编分段）';

  const facts = [
    `类型：${TYPE_ZH[record.type]}`,
    `日期：${new Date(record.startedAt).toLocaleDateString('zh-CN')}`,
    `距离：${record.distanceKnown ? `${(record.distanceM / 1000).toFixed(2)} 公里（实测）` : '未记录（没有定位，也没手填）'}`,
    `时长：${formatDuration(record.durationSec)}`,
    record.type === 'ride'
      ? `平均速度：${speed !== null ? `${formatSpeed(speed)} km/h` : '算不出'}`
      : `平均配速：${pace !== null ? `${formatPace(pace)}/km` : '算不出'}`,
    `步数：${metric.steps !== null ? `${metric.steps} 步（记录值）` : '未记录'}`,
    `步频：${metric.cadence !== null ? `${metric.cadence} 步/分钟` : '未记录'}`,
    `本机采集：${
      record.trackSource === 'gps'
        ? '有（页面 GPS）'
        : record.trackSource === 'import'
          ? '来自导入文件'
          : record.trackSource === 'manual'
            ? '手动补的起终点（两点直线，不是实测轨迹）'
            : '没有轨迹'
    }`,
    '',
    '每公里分段：',
    splitLines,
    '',
    weeklyLine(runs, now, record.type),
    '',
    '最近同类型记录（最近的在前）：',
    ...(recentLines(runs, record, record.type).length
      ? recentLines(runs, record, record.type)
      : ['- 没有更早的同类型记录'])
  ].join('\n');

  const system = [
    '你是一名克制、具体的运动教练。你只会看到一次运动的客观数据，看不到用户的心率、睡眠、天气与主观感受。',
    '要求：',
    '1. 只用给出的数字下结论；缺的字段（心率、步数、分段）就是没有，不许推测或补一个数字。',
    '2. 第一句必须点出这次数据里最明显的一件事（例如分段前快后慢、距离与时长对应的强度、与最近几次的差别）。',
    '3. 第二句给一个可执行、与该数据直接相关的建议（例如配速分配、距离增量、恢复）。',
    '4. 不要写「坚持就是胜利」「保持良好的作息」这类放之四海皆准的句子；不要提你没有的数据。',
    '5. 3–4 句，中文，不超过 120 字。不要用列表，不要加标题。'
  ].join('\n');

  return { system, userContent: facts };
}

/** 这条记录值不值得生成（没有距离/时长就没得分析）—— 与 service 的 no-data 判定同一口径 */
export function hasAnalyzableData(record: RunRecord): boolean {
  return record.distanceKnown && record.distanceM > 0 && record.durationSec >= 60;
}
