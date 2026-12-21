/**
 * pages/paperSelfAssess —— 「看题 + 自评」页（开放题 / 过程分题）。
 *
 * ## 这条链路是什么
 *
 * 客观题能自动判分；**开放题 / 过程分题不能**：官方给的是给分点（数学 9709/11 的
 * M1 / A1 / B2…）、官方答案要点（生物/化学）或等级描述（英语）⇒ 不是唯一答案
 * ⇒ 让程序自动判过程分，写对了但步骤不同就会被误判为错。
 *
 * 所以站内只做两件事：
 *   ① **摊开官方评分标准**（题面图 + 官方给分点 + 官方给分说明 + 等级档位 + 阅读文本页图）；
 *   ② **用户自己评**，本地按**给分点求和**算出**自评得分**。
 *
 * ⚠️ 页面上必须写清这是**自评**，不是「系统判分」（见 `paperSelf.notice`）。
 *
 * ## 判定逻辑只写一份
 *
 * 求和 / 求总分 / 合法性判定全部走 `services/paperSubjective`（纯函数），
 * 页面**不自己算** —— 否则「页面算一套、门禁验另一套」会变成假绿。
 *
 * ## 两种交互（按官方有没有逐点分值决定，不按卷决定）
 *
 *   · 官方**给了**逐点分值 ⇒ **逐给分点勾选**，分数 = 勾中的给分点之和（按官方分组封顶）。
 *   · 官方**没给**逐点分值（分档题 / 表格题 / 开放题）⇒ 整题一个给分点，
 *     页面给**整题给分**输入框，并写清「为什么没能逐点拆」。
 *
 * ## 三道守卫生效的地方（页面必须如实呈现，不能藏）
 *
 *   · `plan.usable === false`（给分点分值合计与官方分值对不上）⇒ **不给分数**，
 *     只显示原因；这些题也**不计入**总分（服务层已排除）。
 *   · 整题给分非法 ⇒ 非法值**不计入**总分，并在题下显示原因。
 */
import { useCallback, useMemo, useState } from 'react';
import { View, Text, Input, Image } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import {
  getSubjectivePaper,
  gradeSubjectivePoints,
  isPointUnit,
  planSubjectivePoints,
  scoreManual,
  sumSubjective,
  type SubjectiveGroup,
  type SubjectiveUnit
} from '@/services/paperSubjective';
import { toggleSelfAssessTick } from '@/services/paperSelfAssess';
import { paperImageUrl } from '@/services/paperImageQuestions';
import { pressableProps } from '@/utils/a11y';
import styles from './index.module.scss';

/** 路由参数（?key=<paperKey>）—— 与 mockExam 页的 readParams 同一写法。 */
function readParams(): Record<string, string> {
  const router = Taro.getCurrentInstance().router;
  return (router?.params || {}) as Record<string, string>;
}

/** 畸形编码不能把整页炸掉：解不开就按原样用。 */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

/** 图的种类（决定加载失败时显示哪句提示）。 */
type ImageKind = 'question' | 'ms' | 'reading';

export default function PaperSelfAssessPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();

  /* 路由参数只在挂载时读一次：进来就不会变（与 mockExam 页一致）。 */
  const params = useMemo(() => readParams(), []);
  const paperKey = useMemo(() => safeDecode(String(params.key || '')).trim(), [params]);
  /** 取不到卷（key 缺失 / 未知）⇒ 空状态，不白屏、不报错。 */
  const paper = useMemo(() => getSubjectivePaper(paperKey), [paperKey]);

  /** 题号 → 勾上的给分点键 */
  const [ticks, setTicks] = useState<Record<string, string[]>>({});
  /** 题号 → 整题给分的原始字符串（官方没逐点分值的小问用） */
  const [manual, setManual] = useState<Record<string, string>>({});
  /** 图片加载失败（图片路径 → true）：如实出声，不留空白 */
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  /** 阅读文本（insert）页图是否展开 */
  const [readingOpen, setReadingOpen] = useState(false);

  const back = useCallback(() => {
    Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/questionBank/index?view=papers' }));
  }, []);

  const toggleTick = useCallback((no: string, key: string) => {
    setTicks((prev) => ({ ...prev, [no]: toggleSelfAssessTick(prev[no] || [], key) }));
  }, []);

  const setManualScore = useCallback((no: string, value: string) => {
    setManual((prev) => ({ ...prev, [no]: value }));
  }, []);

  /**
   * 汇总用的分数表：按给分点勾选的单元放「勾选的给分点键数组」，
   * 整题给分的单元放「手工输入的分数」⇒ 服务层按单元类型各取各的，页面不自己求和。
   */
  const scores = useMemo<Record<string, unknown>>(() => {
    const out: Record<string, unknown> = {};
    if (!paper) return out;
    for (const q of paper.questions || []) {
      if (isPointUnit(q)) out[q.no] = ticks[q.no] || [];
      else out[q.no] = manual[q.no] === undefined ? '' : manual[q.no];
    }
    return out;
  }, [paper, ticks, manual]);

  const total = useMemo(() => sumSubjective(paper, scores), [paper, scores]);
  /** 没结论的题（不可自评 / 分数非法）：单独列，不混进总分 */
  const unrated = useMemo(() => total.rows.filter((r) => !r.usable), [total.rows]);

  /**
   * 按大题分组（题面图挂在大题上，只渲一次）。
   *
   * 必须放在「空状态早退」**之前**：hook 的调用顺序在每次渲染中必须一致，
   * 早退之后再调 hook 会在两次渲染之间改变 hook 数量（react-hooks/rules-of-hooks 红）。
   */
  const groupUnits = useMemo(() => {
    const byGroup = new Map<string, SubjectiveUnit[]>();
    for (const q of paper?.questions || []) {
      const key = String(q.group || q.no).trim();
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key)!.push(q);
    }
    const groups = paper?.groups || [];
    const known = new Set(groups.map((g) => String(g.no)));
    const out: { group: SubjectiveGroup; units: SubjectiveUnit[] }[] = [];
    for (const g of groups) {
      out.push({ group: g, units: byGroup.get(String(g.no)) || [] });
    }
    /* 大题登记里没有的单元（兜底：不能悄悄丢） */
    for (const [k, units] of byGroup.entries()) {
      if (known.has(k)) continue;
      out.push({ group: { no: k, mark: units.reduce((s, u) => s + (Number(u.mark) || 0), 0) }, units });
    }
    return out;
  }, [paper]);

  /** 图片渲染：加载失败必须出声（不留空白，也不假装有图）。 */
  const renderImage = useCallback(
    (path: string, kind: ImageKind) => {
      const brokenText =
        kind === 'question'
          ? t('paperSelf.questionImageBroken')
          : kind === 'ms'
            ? t('paperSelf.msImageBroken')
            : t('paperSelf.readingImageBroken');
      const url = paperImageUrl(path);
      if (!url || brokenImages[path]) {
        return <Text className={styles.warn}>{brokenText}</Text>;
      }
      return (
        <Image
          className={styles.image}
          src={url}
          mode='widthFix'
          lazyLoad
          onError={() => setBrokenImages((prev) => ({ ...prev, [path]: true }))}
        />
      );
    },
    [brokenImages, t]
  );

  /** 给分点合计与题面分值对不上时，用人话说明「为什么不给分数」。 */
  const planReasonText = useCallback(
    (reason: string) => {
      if (reason === 'no-scheme') return t('paperSelf.reasonNoScheme');
      if (reason === 'mark-mismatch') return t('paperSelf.reasonMismatch');
      return reason || t('paperSelf.reasonUnknown');
    },
    [t]
  );

  /**
   * 整题给分的原因（服务层文案是中文）⇒ 已知模式走 i18n，
   * 认不出来就原样显示服务层给的原文（不替它编话）。
   */
  const manualReasonText = useCallback(
    (reason: string) => {
      if (reason.indexOf('不是数字') >= 0) return t('paperSelf.manualNotNumber');
      if (reason.indexOf('整数') >= 0) return t('paperSelf.manualNotInteger');
      if (reason.indexOf('必须在 0 到') >= 0) return t('paperSelf.manualOutOfRange');
      if (reason.indexOf('没有官方分值') >= 0) return t('paperSelf.manualNoMark');
      return reason;
    },
    [t]
  );

  /* ---------------- 一个自评单元 ---------------- */
  const renderUnit = (q: SubjectiveUnit) => {
    /* 官方没逐点分值 ⇒ 整题给分 */
    if (!isPointUnit(q)) {
      const raw = manual[q.no] === undefined ? '' : manual[q.no];
      const res = scoreManual(q, raw);
      return (
        <View key={q.no} className={styles.part}>
          <Text className={styles.partTitle}>
            {t('paperSelf.partNo', { no: q.no, mark: String(q.mark) })}
          </Text>

          {q.criteria ? (
            <View>
              <Text className={styles.sectionTitle}>{t('paperSelf.criteriaTitle')}</Text>
              <Text className={styles.criteria}>{q.criteria}</Text>
            </View>
          ) : null}

          {(q.bands || []).length ? (
            <View>
              <Text className={styles.sectionTitle}>{t('paperSelf.bandsTitle')}</Text>
              {(q.bands || []).map((b, i) => (
                <Text key={`${q.no}-band-${i}`} className={styles.bandRow}>
                  {t('paperSelf.bandRow', { level: String(b.level), marks: b.marks, text: b.text })}
                </Text>
              ))}
            </View>
          ) : null}

          {q.pointReason ? <Text className={styles.hint}>{q.pointReason}</Text> : null}

          <View className={styles.manualRow}>
            <Text className={styles.manualLabel}>
              {t('paperSelf.manualLabel', { max: String(q.mark) })}
            </Text>
            <Input
              className={styles.manualInput}
              type='number'
              value={raw}
              placeholder={t('paperSelf.manualPlaceholder', { max: String(q.mark) })}
              onInput={(e) => setManualScore(q.no, e.detail.value)}
            />
          </View>

          {res.ok ? (
            raw.trim() === '' ? (
              <Text className={styles.hint}>{t('paperSelf.manualEmpty')}</Text>
            ) : (
              <Text className={styles.scoreLine}>
                {t('paperSelf.selfScore', { awarded: String(res.awarded), max: String(res.max) })}
              </Text>
            )
          ) : (
            <View>
              <Text className={styles.warn}>{t('paperSelf.manualInvalid')}</Text>
              <Text className={styles.warn}>{manualReasonText(res.reason)}</Text>
            </View>
          )}
        </View>
      );
    }

    /* 按给分点勾选 */
    const plan = planSubjectivePoints(q);
    const ticked = ticks[q.no] || [];
    const graded = plan.usable ? gradeSubjectivePoints(q, ticked) : null;
    const groups = q.pointGroups || [];
    /** 这一组封顶比组内给分点少 ⇒ 要告诉用户「这一组最多几分」 */
    const groupCapOf = (gid: string) => {
      const g = groups.find((x) => x.id === gid);
      if (!g) return null;
      const inGroup = (q.points || []).filter((p) => (p.group || 'g0') === g.id);
      const raw = inGroup.reduce((s, p) => s + (Number(p.mark) || 0), 0);
      return raw > g.cap ? g.cap : null;
    };

    return (
      <View key={q.no} className={styles.part}>
        <Text className={styles.partTitle}>
          {t('paperSelf.partNo', { no: q.no, mark: String(q.mark) })}
        </Text>

        {q.criteria ? (
          <View>
            <Text className={styles.sectionTitle}>{t('paperSelf.criteriaTitle')}</Text>
            <Text className={styles.criteria}>{q.criteria}</Text>
          </View>
        ) : null}

        {(q.bands || []).length ? (
          <View>
            <Text className={styles.sectionTitle}>{t('paperSelf.bandsTitle')}</Text>
            {(q.bands || []).map((b, i) => (
              <Text key={`${q.no}-band-${i}`} className={styles.bandRow}>
                {t('paperSelf.bandRow', { level: String(b.level), marks: b.marks, text: b.text })}
              </Text>
            ))}
          </View>
        ) : null}

        {(q.points || []).map((pt, i) => {
          const item = plan.items[i];
          const key = item ? item.key : '';
          const on = key ? ticked.indexOf(key) >= 0 : false;
          const cap = groupCapOf(pt.group || 'g0');
          const label = `${pt.code || t('paperSelf.pointNo')}（${pt.mark} 分）${pt.text || ''}`;
          return (
            <View
              key={key || `${q.no}-${i}`}
              className={styles.pointRow}
              onClick={() => {
                if (key) toggleTick(q.no, key);
              }}
              {...pressableProps(`${on ? '已勾选 ' : ''}${label}`)}
            >
              <Text className={styles.pointBox}>{on ? '☑' : '☐'}</Text>
              <View className={styles.pointBody}>
                <Text className={styles.pointHead}>
                  {pt.code
                    ? t('paperSelf.pointHead', { code: pt.code, mark: String(pt.mark) })
                    : t('paperSelf.pointHeadPlain', { mark: String(pt.mark) })}
                </Text>
                {pt.text ? <Text className={styles.pointGuide}>{pt.text}</Text> : null}
                {cap != null ? (
                  <Text className={styles.pointTag}>{t('paperSelf.groupCap', { n: String(cap) })}</Text>
                ) : null}
                {pt.starred ? <Text className={styles.pointTag}>{t('paperSelf.starred')}</Text> : null}
                {pt.ft ? <Text className={styles.pointTag}>{t('paperSelf.ft')}</Text> : null}
              </View>
            </View>
          );
        })}

        {graded ? (
          <Text className={styles.scoreLine}>
            {t('paperSelf.selfScore', { awarded: String(graded.awarded), max: String(graded.max) })}
          </Text>
        ) : (
          <View>
            <Text className={styles.warn}>{t('paperSelf.notAssessable')}</Text>
            <Text className={styles.warn}>{planReasonText(plan.reason)}</Text>
          </View>
        )}
      </View>
    );
  };

  /* ---------------- 一个大题 ---------------- */
  const renderGroup = (g: SubjectiveGroup, units: SubjectiveUnit[]) => (
    <View key={`big-${g.no}`} className={styles.card}>
      <View className={styles.meta}>
        <Text className={styles.badge}>{t('paperSelf.bigQuestion', { no: g.no })}</Text>
        <Text className={styles.badge}>{t('paperSelf.maxMark', { n: String(g.mark) })}</Text>
      </View>

      {g.image ? renderImage(g.image, 'question') : null}

      {(g.msImages || []).map((ms, i) => (
        <View key={`${g.no}-ms-${ms.page}-${i}`}>
          <Text className={styles.sectionTitle}>{t('paperSelf.msTitle')}</Text>
          {renderImage(ms.image, 'ms')}
        </View>
      ))}

      {units.map((q) => (
        <View key={q.no}>
          {q.text ? <Text className={styles.stem}>{q.text}</Text> : null}
          {q.readingText ? (
            <Text className={styles.hint}>{t('paperSelf.readingFrom', { text: q.readingText })}</Text>
          ) : null}
          {renderUnit(q)}
        </View>
      ))}
    </View>
  );

  /* ---------------- 空状态：key 缺失 / 未知 ---------------- */
  if (!paper) {
    return (
      <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
        <View className={styles.header}>
          <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
            <Text className={styles.backIcon}>‹</Text>
            <Text className={styles.backText}>{t('common.back')}</Text>
          </View>
          <Text className={styles.title}>{t('paperSelf.title')}</Text>
        </View>
        <View className={styles.state}>
          <Text className={styles.stateIcon}>📄</Text>
          <Text className={styles.stateTitle}>{t('paperSelf.emptyTitle')}</Text>
          <Text className={styles.stateDesc}>{t('paperSelf.emptyDesc')}</Text>
          <View className={styles.backBtn} onClick={back} {...pressableProps(t('paperSelf.emptyBack'))}>
            <Text className={styles.backBtnText}>{t('paperSelf.emptyBack')}</Text>
          </View>
        </View>
      </View>
    );
  }

  const reading = paper.reading || null;
  const readingPages = reading ? reading.pages || [] : [];
  const readingTexts = reading ? reading.texts || [] : [];

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={back} {...pressableProps(t('common.back'))}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('paperSelf.title')}</Text>
      </View>

      {/* 卷头 */}
      <View className={styles.card}>
        <Text className={styles.paperTitle}>{paper.title}</Text>
        <View className={styles.meta}>
          <Text className={styles.badge}>{`${paper.subjectCode} ${paper.subjectName}`}</Text>
          <Text className={styles.badge}>{paper.level}</Text>
          <Text className={styles.badge}>{`${paper.season}/${paper.component}`}</Text>
          <Text className={styles.badge}>{t('paperSelf.maxMark', { n: String(paper.maxMark) })}</Text>
          {/* 时长：多体系卷的官方时长**未能核实** ⇒ 不显示（显示「0 分钟」是假信息）。 */}
          {paper.durationMin > 0 ? (
            <Text className={styles.badge}>{t('paperSelf.duration', { n: String(paper.durationMin) })}</Text>
          ) : null}
        </View>
        {/* 这一句必须显式出现：这是自评，不是系统判分。 */}
        <Text className={styles.notice}>{t('paperSelf.notice')}</Text>
      </View>

      {/* 阅读文本（insert）页图：放在题目列表上方 */}
      {readingPages.length ? (
        <View className={styles.readingBlock}>
          <View
            className={styles.readingToggle}
            onClick={() => setReadingOpen((v) => !v)}
            {...pressableProps(t('paperSelf.readingTitle'))}
          >
            <Text className={styles.readingToggleText}>
              {readingOpen ? t('paperSelf.readingCollapse') : t('paperSelf.readingExpand')}
            </Text>
          </View>
          {readingOpen ? (
            <View>
              {readingPages.map((pg) => {
                const caption = readingTexts
                  .filter((tx) => tx.page <= pg.page)
                  .map((tx) => tx.label)
                  .join(' / ');
                return (
                  <View key={`${pg.page}-${pg.image}`} className={styles.readingPage}>
                    <Text className={styles.readingCaption}>
                      {caption
                        ? t('paperSelf.readingCaption', { label: caption, page: String(pg.page) })
                        : t('paperSelf.readingPage', { page: String(pg.page) })}
                    </Text>
                    {renderImage(pg.image, 'reading')}
                  </View>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}

      {/* 题目列表：按大题分组 */}
      <View>
        {groupUnits.map((g) => renderGroup(g.group, g.units))}
      </View>

      {/* 底部汇总 */}
      <View className={styles.card}>
        <Text className={styles.totalText}>
          {t('paperSelf.total', { awarded: String(total.awarded), max: String(total.max) })}
        </Text>
        <Text className={styles.hint}>{t('paperSelf.totalNote')}</Text>

        {unrated.length ? (
          <View>
            <Text className={styles.sectionTitle}>{t('paperSelf.unratedTitle')}</Text>
            {unrated.map((r) => (
              <Text key={`unrated-${r.no}`} className={styles.warn}>
                {t('paperSelf.unratedItem', {
                  no: r.no,
                  reason:
                    r.reason === 'mark-mismatch' || r.reason === 'no-scheme'
                      ? planReasonText(r.reason)
                      : manualReasonText(r.reason)
                })}
              </Text>
            ))}
          </View>
        ) : null}

        <Text className={styles.sectionTitle}>{t('paperSelf.detailTitle')}</Text>
        {total.rows.map((r) => (
          <Text key={`row-${r.no}`} className={styles.detailRow}>
            {r.usable
              ? t('paperSelf.detailRow', { no: r.no, awarded: String(r.awarded), max: String(r.max) })
              : t('paperSelf.detailRowNoResult', { no: r.no })}
          </Text>
        ))}
      </View>
    </View>
  );
}
