/**
 * pages/paperSelfAssess —— 「看题 + 自评」页（开放题 / 过程分题）。
 *
 * ## 这条链路是什么
 *
 * 客观题能自动判分；**开放题 / 过程分题不能**：官方给的是给分点（数学 9709/11 的
 * M1 / A1 / B2…）或等级描述 + 给分说明（英语 0500/11），不是唯一答案 ⇒ 让程序
 * 自动判过程分，写对了但步骤不同就会被误判为错。
 *
 * 所以站内只做两件事：
 *   ① **摊开官方评分标准**（数学：题面图 + 官方评分标准图 + 逐条给分点；
 *      英语：题干 + 官方给分说明 + 等级档位 + 阅读文本 insert 页图）；
 *   ② **用户自己评**，本地按给分点求和 / 手工给分算出**自评得分**。
 *
 * ⚠️ 页面上必须写清这是**自评**，不是「系统判分」（见 `paperSelf.notice`）。
 *
 * ## 判定逻辑只写一份
 *
 * 求和 / 求总分 / 合法性判定全部走 `services/paperSubjective`（纯函数），
 * 页面**不自己算** —— 否则「页面算一套、门禁验另一套」会变成假绿。
 *
 * ## 两道守卫生效的地方（页面必须如实呈现，不能藏）
 *
 *   · 数学：`plan.usable === false`（给分点分值合计与题面分值对不上）⇒ **不给分数**，
 *     只显示原因；这些题也**不计入**总分（服务层已排除）。
 *   · 英语：`scoreManual` 判定非法 ⇒ 非法值**不计入**总分，并在题下显示原因。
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
  planSubjectivePoints,
  scoreManual,
  sumSubjective,
  type SubjectiveQuestion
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

  /** 数学：题号 → 勾上的给分点键 */
  const [ticks, setTicks] = useState<Record<string, string[]>>({});
  /** 英语：题号 → 手工输入的自评分（原始字符串，合法性交给 scoreManual） */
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
   * 汇总用的分数表：数学放「勾选的给分点键数组」，英语放「手工输入的分数」。
   * 服务层 sumSubjective 按卷的 mode 分别取用，页面不自己求和。
   */
  const scores = useMemo<Record<string, string | number>>(() => {
    if (!paper) return {};
    if (paper.mode === 'points') return ticks as unknown as Record<string, string | number>;
    return manual;
  }, [paper, ticks, manual]);

  const total = useMemo(() => sumSubjective(paper, scores), [paper, scores]);
  /** 没结论的题（不可自评 / 分数非法）：单独列，不混进总分 */
  const unrated = useMemo(() => total.rows.filter((r) => !r.usable), [total.rows]);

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

  /** 数学：给分点合计与题面分值对不上时，用人话说明「为什么不给分数」。 */
  const planReasonText = useCallback(
    (reason: string) => {
      if (reason === 'no-scheme') return t('paperSelf.reasonNoScheme');
      if (reason === 'mark-mismatch') return t('paperSelf.reasonMismatch');
      return reason || t('paperSelf.reasonUnknown');
    },
    [t]
  );

  /**
   * 英语：scoreManual 给的原因（服务层文案是中文）⇒ 已知模式走 i18n，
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

  /* ---------------- 数学卷：勾给分点求和 ---------------- */
  const renderPointsQuestion = (q: SubjectiveQuestion) => {
    const plan = planSubjectivePoints(q);
    const ticked = ticks[q.no] || [];
    const graded = plan.usable ? gradeSubjectivePoints(q, ticked) : null;
    /* 给分点的键来自服务层（plan.items），跨小问连续编号 —— 不能自己数，
     * 否则与 gradeSubjectivePoints 认的键对不上。 */
    let flat = 0;
    return (
      <View key={q.no} className={styles.card}>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t('paperSelf.questionNo', { no: q.no })}</Text>
          <Text className={styles.badge}>{t('paperSelf.maxMark', { n: String(q.mark) })}</Text>
        </View>

        {q.image ? renderImage(q.image, 'question') : null}
        {(q.msImages || []).map((ms, i) => (
          <View key={`${q.no}-ms-${ms.page}-${i}`}>
            <Text className={styles.sectionTitle}>{t('paperSelf.msTitle')}</Text>
            {renderImage(ms.image, 'ms')}
          </View>
        ))}

        {(q.parts || []).map((part) => (
          <View key={part.no} className={styles.part}>
            <Text className={styles.partTitle}>
              {t('paperSelf.partNo', { no: part.no, mark: String(part.totalMark) })}
            </Text>
            {(part.points || []).map((pt) => {
              const item = plan.items[flat];
              flat += 1;
              const key = item ? item.key : '';
              const on = key ? ticked.indexOf(key) >= 0 : false;
              const label = `${pt.code}（${pt.mark} 分）${pt.guidance || ''}`;
              return (
                <View
                  key={key || `${part.no}-${pt.code}`}
                  className={styles.pointRow}
                  onClick={() => {
                    if (key) toggleTick(q.no, key);
                  }}
                  {...pressableProps(`${on ? '已勾选 ' : ''}${label}`)}
                >
                  <Text className={styles.pointBox}>{on ? '☑' : '☐'}</Text>
                  <View className={styles.pointBody}>
                    <Text className={styles.pointHead}>
                      {t('paperSelf.pointHead', { code: pt.code, mark: String(pt.mark) })}
                    </Text>
                    {pt.guidance ? <Text className={styles.pointGuide}>{pt.guidance}</Text> : null}
                    {pt.starred ? <Text className={styles.pointTag}>{t('paperSelf.starred')}</Text> : null}
                    {pt.ft ? <Text className={styles.pointTag}>{t('paperSelf.ft')}</Text> : null}
                  </View>
                </View>
              );
            })}
          </View>
        ))}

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

  /* ---------------- 英语卷：手工给分 ---------------- */
  const renderManualQuestion = (q: SubjectiveQuestion) => {
    const raw = manual[q.no] === undefined ? '' : manual[q.no];
    const res = scoreManual(q, raw);
    return (
      <View key={q.no} className={styles.card}>
        <View className={styles.meta}>
          <Text className={styles.badge}>{t('paperSelf.questionNo', { no: q.no })}</Text>
          <Text className={styles.badge}>{t('paperSelf.maxMark', { n: String(q.mark) })}</Text>
        </View>

        {q.readingText ? (
          <Text className={styles.hint}>{t('paperSelf.readingFrom', { text: q.readingText })}</Text>
        ) : null}

        {q.text ? <Text className={styles.stem}>{q.text}</Text> : null}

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
  };

  /* ---------------- 结构题卷：大题图 + 逐小问给分 ----------------
   *
   * 为什么按大题分组渲染：一份卷 41 个小问若各渲一张图 = 41 张重复图，
   * 既拖慢加载，也让用户看不出「这几小问属于同一道题」。所以：
   *   ① 图挂在**大题**上，只渲一次；
   *   ② 小问只显示「题号 + 官方分值 + 官方答案 + 输入框」。
   */
  const renderPartLevelPaper = (questions: SubjectiveQuestion[]) => {
    const byBig = new Map<string, SubjectiveQuestion[]>();
    for (const q of questions) {
      const big = String(q.question || q.no).trim();
      if (!byBig.has(big)) byBig.set(big, []);
      byBig.get(big)!.push(q);
    }
    return [...byBig.entries()].map(([big, qs]) => {
      const image = qs.find((x) => x.image)?.image || '';
      const bigMark = qs.reduce((s, x) => s + (Number(x.mark) || 0), 0);
      return (
        <View key={`big-${big}`} className={styles.card}>
          <View className={styles.meta}>
            <Text className={styles.badge}>{t('paperSelf.bigQuestion', { no: big })}</Text>
            <Text className={styles.badge}>{t('paperSelf.maxMark', { n: String(bigMark) })}</Text>
          </View>

          {image ? renderImage(image, 'question') : null}

          {qs.map((q) => {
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
                  raw.trim() === '' ? null : (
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
          })}
        </View>
      );
    });
  };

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
          <Text className={styles.badge}>{t('paperSelf.duration', { n: String(paper.durationMin) })}</Text>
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

      {/* 题目列表 */}
      <View>
        {paper.mode === 'points'
          ? paper.questions.map((q) => renderPointsQuestion(q))
          : paper.partLevel
            ? renderPartLevelPaper(paper.questions)
            : paper.questions.map((q) => renderManualQuestion(q))}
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
                  reason: paper.mode === 'points' ? planReasonText(r.reason) : manualReasonText(r.reason)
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
