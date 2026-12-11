/**
 * PracticeInsight —— 分题型正确率 + 结论区（2026-12-09）。
 *
 * 为什么要有：热力图只回答「哪天练了多少」（活跃度），用户还得自己拿三个总数去推「哪种题在拖后腿」。
 * 这里把结论直接算出来：最低的是哪种、比整体差多少、最近七天在变好还是变差。
 *
 * 口径全部来自 `data/practiceLog.ts` 的 summarize（唯一实现），本组件**只负责展示**：
 *   · 正确率的分母是**作答次数**（同一题重做三次算三次），不是题目数；
 *   · 每条都带样本量；少于 MIN_SAMPLE（10）次**不给数值**，显示「样本不足」——
 *     1 次作答的 100% 看起来像结论，其实全是噪声；
 *   · 未完成（放弃）单独计数，不进分母。
 * 文案就地放组件内（同款范式见 mockExamResult 的 RESULT_TEXT）：language.ts / utils/learn.ts
 * 是并行会话高频改动的共享文件，为一个卡片往里插十几个键，冲突代价大于收益。
 */
import { View, Text } from '@tarojs/components';
import classnames from 'classnames';
import type { LearnUiLang } from '@/utils/learn';
import {
  MIN_SAMPLE,
  PRACTICE_TYPE_TRACK,
  type PracticeSummary,
  type PracticeType,
  type TypeStat
} from '@/data/practiceLog';
import styles from './index.module.scss';

interface TextPack {
  title: string;
  subtitle: string;
  conclusion: string;
  /** 记录范围（首末日 + 有作答天数）；没有记录时给一句空态 */
  range: (first: string, last: string, days: number) => string;
  emptyRange: string;
  lowestThin: string;
  trendThin: (a: number, b: number) => string;
  groupBank: string;
  groupWords: string;
  colType: string;
  colAttempts: string;
  colRate: string;
  unit: string;
  thin: string;
  none: string;
  abandon: (n: number) => string;
  overall: (pct: string, n: number) => string;
  overallThin: (n: number) => string;
  legacy: (n: number) => string;
  foot: string;
  lowestBadge: string;
  typeNames: Record<PracticeType, string>;
}

/** 数字口径：结论句与表格里的百分数**同源**（都用整数百分点），避免「显示 62% 但差值写 11」 */
const TEXT: Record<LearnUiLang, TextPack> = {
  zh: {
    title: '练习质量 · 分题型正确率',
    subtitle: '本机记录 · 分母是作答次数（重做算多次）',
    conclusion: '结论',
    range: (first, last, days) => `记录范围 ${first} ~ ${last} · ${days} 天有作答`,
    emptyRange: '还没有作答记录 —— 答完第一道题就会出现分题型统计',
    lowestThin: `各题型都还不到 ${MIN_SAMPLE} 次作答，暂不下「哪种最差」的结论 —— 样本够了我再给。`,
    trendThin: (a, b) =>
      `趋势样本不足（近 7 天 ${a} 次、前 7 天 ${b} 次，各需 ≥${MIN_SAMPLE} 次），不给方向，也不拿几次作答就说「在变好」。`,
    groupBank: '题库题型',
    groupWords: '词书练习',
    colType: '题型',
    colAttempts: '作答',
    colRate: '正确率',
    unit: '次',
    thin: '样本不足',
    none: '暂无作答',
    abandon: (n) => `放弃 ${n}`,
    overall: (pct, n) => `整体 ${pct}%（${n} 次作答）`,
    overallThin: (n) => `整体样本不足（${n} 次作答，需 ≥${MIN_SAMPLE} 次）`,
    legacy: (n) => `另有 ${n} 次升级前的作答只有次数、没有题型与对错，未计入正确率（不猜、不补）。`,
    foot: `口径：分母是作答次数（同一题做三次算三次）；中途放弃单独计「未完成」，不算对也不算错；少于 ${MIN_SAMPLE} 次作答不给正确率。`,
    lowestBadge: '最低',
    typeNames: {
      single: '单选',
      multi: '多选',
      fill: '填空',
      judge: '判断',
      listen: '听音选义',
      grammar: '选词填空',
      spell: '拼写',
      wordToImage: '看词选图',
      imageToWord: '看图选词'
    }
  },
  en: {
    title: 'Practice quality · accuracy by question type',
    subtitle: 'this device · denominator = attempts (redoing counts again)',
    conclusion: 'Takeaway',
    range: (first, last, days) => `${first} → ${last} · ${days} active days`,
    emptyRange: 'No attempts yet — the breakdown appears after your first answer',
    lowestThin: `No question type has ${MIN_SAMPLE}+ attempts yet, so there is no "weakest type" verdict to give.`,
    trendThin: (a, b) =>
      `Not enough data for a trend (last 7 days ${a} attempts, previous 7 days ${b}; ${MIN_SAMPLE}+ each needed). No direction is claimed from a handful of answers.`,
    groupBank: 'Question bank',
    groupWords: 'Word drills',
    colType: 'Type',
    colAttempts: 'Attempts',
    colRate: 'Accuracy',
    unit: '',
    thin: 'too few',
    none: 'no attempts',
    abandon: (n) => `${n} left`,
    overall: (pct, n) => `Overall ${pct}% (${n} attempts)`,
    overallThin: (n) => `Overall: too few attempts (${n}, needs ${MIN_SAMPLE}+)`,
    legacy: (n) => `${n} answers recorded before this update only kept counts, no type or correctness — excluded from accuracy (no guessing, no backfill).`,
    foot: `Definition: denominator is attempts (three runs of one question = three); a question abandoned mid-way is counted as "unfinished", neither right nor wrong; fewer than ${MIN_SAMPLE} attempts shows no percentage.`,
    lowestBadge: 'lowest',
    typeNames: {
      single: 'Single choice',
      multi: 'Multiple choice',
      fill: 'Fill in',
      judge: 'True / false',
      listen: 'Listen & pick',
      grammar: 'Pick the word',
      spell: 'Spelling',
      wordToImage: 'Word → picture',
      imageToWord: 'Picture → word'
    }
  }
};

function pctOf(stat: { ratePct: number | null }): string | null {
  return stat.ratePct === null ? null : `${stat.ratePct}%`;
}

export interface PracticeInsightProps {
  summary: PracticeSummary;
  uiLang: LearnUiLang;
}

export function PracticeInsight({ summary, uiLang }: PracticeInsightProps) {
  const t = TEXT[uiLang] || TEXT.zh;
  const { byType, total, lowest, gapPp, last7, prev7, trend, thinTypes, legacyA } = summary;

  const overallPct = pctOf(total);
  const lowestName = lowest ? t.typeNames[lowest.type] : '';
  const rangeLabel =
    summary.firstKey && summary.lastKey
      ? t.range(summary.firstKey, summary.lastKey, summary.activeDays)
      : t.emptyRange;

  /** 结论句 1：最低题型 + 与整体的差（整体也带样本门槛，否则差值没有基准） */
  const lowestLine = (() => {
    if (!lowest || gapPp === null) return t.lowestThin;
    const diff = Math.abs(gapPp);
    /* 差值为 0 时不能说"低 0 个百分点"（既不低也不高）：这时各题型与整体基本一致，
       如实说"持平"，别硬造一个差距出来。 */
    const cmp =
      gapPp === 0
        ? uiLang === 'en'
          ? 'level with overall'
          : '与整体持平'
        : uiLang === 'en'
          ? `${gapPp < 0 ? 'lower' : 'higher'} than overall by ${diff} pts`
          : `比整体${gapPp < 0 ? '低' : '高'} ${diff} 个百分点`;
    return uiLang === 'en'
      ? `Weakest: ${lowestName} at ${lowest.ratePct}% (${lowest.a} attempts), ${cmp}.`
      : `最低是${lowestName}：${lowest.ratePct}%（${lowest.a} 次作答），${cmp}。`;
  })();

  /** 结论句 2：近 7 天趋势（两个窗口都要够样本） */
  const trendLine = (() => {
    if (trend.direction === 'unknown' || trend.deltaPp === null) return t.trendThin(last7.a, prev7.a);
    if (uiLang === 'en') {
      const word = trend.direction === 'up' ? 'up' : trend.direction === 'down' ? 'down' : 'flat';
      return `Last 7 days ${last7.ratePct}% (${last7.a} attempts) — ${word}${
        trend.direction === 'flat' ? '' : ` ${Math.abs(trend.deltaPp)} pts`
      } vs previous 7 days (${prev7.a} attempts).`;
    }
    if (trend.direction === 'flat') {
      return `最近 7 天 ${last7.ratePct}%（${last7.a} 次），与前 7 天持平（都是 ${prev7.ratePct}%）。`;
    }
    return `最近 7 天 ${last7.ratePct}%（${last7.a} 次），比前 7 天${trend.direction === 'up' ? '高' : '低'} ${Math.abs(
      trend.deltaPp
    )} 个百分点（${trend.direction === 'up' ? '在变好' : '在变差'}）。`;
  })();

  /** 结论句 3：整体 + 样本不足的题型点名 */
  const overallLine = (() => {
    const head = overallPct === null ? t.overallThin(total.a) : t.overall(overallPct, total.a);
    if (!thinTypes.length) return head;
    const names = thinTypes.map((s) => `${t.typeNames[s.type]} ${s.a} ${t.unit}`.trim()).join(uiLang === 'en' ? ', ' : '、');
    return uiLang === 'en'
      ? `${head}; ${names} — too few attempts (<${MIN_SAMPLE}) for a number.`
      : `${head}；${names} 样本不足（<${MIN_SAMPLE} 次），不给数值。`;
  })();

  const renderRow = (stat: TypeStat) => {
    const isLowest = !!lowest && lowest.type === stat.type;
    const rate = pctOf(stat);
    return (
      <View className={classnames(styles.row, isLowest && styles.rowLowest)} key={stat.type}>
        <View className={styles.rowHead}>
          <Text className={styles.typeName}>{t.typeNames[stat.type]}</Text>
          {isLowest ? <Text className={styles.badge}>{t.lowestBadge}</Text> : null}
          <Text className={styles.attempts}>
            {stat.a} {t.unit}
          </Text>
          <Text className={classnames(styles.rate, rate === null && styles.rateThin)}>
            {rate === null ? (stat.a === 0 ? t.none : t.thin) : rate}
          </Text>
        </View>
        {/* 条形只画有数值的：样本不足画一半长度的条，会被读成"约 50%" */}
        <View className={styles.barTrack}>
          <View
            className={classnames(styles.barFill, isLowest && styles.barFillLowest)}
            style={{ width: rate === null ? '0%' : `${stat.ratePct}%` }}
          />
        </View>
        {stat.x > 0 ? <Text className={styles.abandon}>{t.abandon(stat.x)}</Text> : null}
      </View>
    );
  };

  const groups: { key: 'bank' | 'words'; label: string }[] = [
    { key: 'bank', label: t.groupBank },
    { key: 'words', label: t.groupWords }
  ];

  return (
    <View className={styles.wrap}>
      <View className={styles.head}>
        <Text className={styles.title}>{t.title}</Text>
        <Text className={styles.meta}>{t.subtitle}</Text>
      </View>
      <Text className={styles.range}>{rangeLabel}</Text>

      <View className={styles.conclusion}>
        <Text className={styles.conclusionTitle}>{t.conclusion}</Text>
        <View className={styles.line}>
          <Text className={styles.dot}>1</Text>
          <Text className={styles.lineText}>{lowestLine}</Text>
        </View>
        <View className={styles.line}>
          <Text className={styles.dot}>2</Text>
          <Text className={styles.lineText}>{trendLine}</Text>
        </View>
        <View className={styles.line}>
          <Text className={styles.dot}>3</Text>
          <Text className={styles.lineText}>{overallLine}</Text>
        </View>
      </View>

      <View className={styles.tableHead}>
        <Text className={styles.thType}>{t.colType}</Text>
        <Text className={styles.thNum}>{t.colAttempts}</Text>
        <Text className={styles.thRate}>{t.colRate}</Text>
      </View>

      {groups.map((g) => {
        const rows = byType.filter((s) => PRACTICE_TYPE_TRACK[s.type] === g.key);
        if (!rows.length) return null;
        return (
          <View className={styles.group} key={g.key}>
            <Text className={styles.groupTitle}>{g.label}</Text>
            {rows.map(renderRow)}
          </View>
        );
      })}

      {legacyA > 0 ? <Text className={styles.legacy}>{t.legacy(legacyA)}</Text> : null}
      <Text className={styles.foot}>{t.foot}</Text>
    </View>
  );
}

export default PracticeInsight;
