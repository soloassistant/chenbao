/**
 * pages/realpapers —— 真题索引（外链）。
 *
 * 定位：**只负责带人去看原卷**。页面里没有题干、没有答案、没有评分标准，也没有站内下载；
 * 每条链接都带核验痕迹（抽了哪 3 题、什么时候验的、HTTP 状态）。
 *
 * 三条硬规矩体现在渲染上：
 *   ① 缺字段显示「未标注」，不拿常识补（满分/时长页面没写就留空）；
 *   ② 题级抽查没过的条目不进正常列表，只在底部「未通过核验 / 链接失效」单列；
 *   ③ 点击一律走 `openExternalPage`（H5 新标签 / 小程序复制链接并明确提示），
 *      绝不在站内 iframe / 抓取正文 —— 那会把「索引」变成「转载」。
 */
import { useCallback, useMemo, useState } from 'react';
import { View, Text } from '@tarojs/components';
import Taro from '@tarojs/taro';
import classnames from 'classnames';
import { useT } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { pressableProps } from '@/utils/a11y';
import { openExternalPage } from '@/utils/externalLink';
import {
  INDEX_GENERATED_AT,
  REAL_PAPERS,
  REAL_PAPER_SYSTEMS,
  filterPapers,
  groupBySystem,
  hasUsableBackup,
  isDead,
  isListed,
  subjectsOf,
  yearsOf,
} from '@/data/realPaperIndex';
import type { RealPaper } from '@/data/realPaperIndex';
import styles from './index.module.scss';

export default function RealPapersPage() {
  const t = useT();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const [year, setYear] = useState<number | null>(null);
  const [subject, setSubject] = useState<string | null>(null);
  const [msFilter, setMsFilter] = useState<'all' | 'has' | 'none' | 'mismatch'>('all');

  const listed = useMemo(() => REAL_PAPERS.filter(isListed), []);
  const excluded = useMemo(() => REAL_PAPERS.filter((p) => !isListed(p)), []);
  const years = useMemo(() => yearsOf(listed), [listed]);
  const subjects = useMemo(() => subjectsOf(listed), [listed]);
  const byMs = useMemo(() => {
    const hasMs = (p: RealPaper) => p.msMatch === 'matched' || p.msMatch === 'partial';
    const noneMs = (p: RealPaper) => !p.msMatch || p.msMatch === 'no-public-ms';
    if (msFilter === 'has') return listed.filter(hasMs);
    if (msFilter === 'none') return listed.filter(noneMs);
    if (msFilter === 'mismatch') return listed.filter((p) => p.msMatch === 'mismatch' || p.msMatch === 'dead');
    return listed;
  }, [listed, msFilter]);
  const filtered = useMemo(() => filterPapers(byMs, { year, subject }), [byMs, year, subject]);
  const groups = useMemo(() => groupBySystem(filtered), [filtered]);
  // 整块没有已核验条目的体系：页面要说「本期没有验过的公开原卷页」，不能默默不显示
  const missingSystems = useMemo(
    () => REAL_PAPER_SYSTEMS.filter((s) => !listed.some((p) => p.examSystem === s)),
    [listed]
  );

  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  const open = useCallback(
    async (url: string) => {
      const result = await openExternalPage(url);
      if (result === 'failed') Taro.showToast({ title: t('rp.openFailed'), icon: 'none' });
      else if (result === 'copied') Taro.showToast({ title: t('rp.openCopied'), icon: 'none', duration: 2500 });
    },
    [t]
  );

  const openLabel = (p: RealPaper) => `${t('rp.openLabel')}：${p.year} ${p.paperName} ${p.subject}`;

  /** MS（评分标准/参考答案）：matched/partial 可点，其余给灰字说明；第三方必须标注 */
  const renderMs = (p: RealPaper) => {
    const has = p.msMatch === 'matched' || p.msMatch === 'partial';
    if (has && p.msUrl) {
      const samePage = p.msKind === 'same-page-answer' || (p.msUrl && p.msUrl === p.sourceUrl);
      const third = p.msKind === 'third-party-answer' || p.answerLevel === 'D';
      const label = samePage ? t('rp.msSamePage') : third ? t('rp.msOpenThird') : t('rp.msOpenOfficial');
      return (
        <Text
          className={styles.msLink}
          onClick={(e) => {
            e.stopPropagation();
            void open(p.msUrl as string);
          }}
          {...pressableProps(`${label}：${p.year} ${p.paperName}`)}
        >
          {label} · {p.msMatch === 'matched' ? t('rp.msMatched', { n: 3 }) : t('rp.msPartial')}
        </Text>
      );
    }
    const why =
      p.msMatch === 'mismatch'
        ? t('rp.msMismatch')
        : p.msMatch === 'dead'
          ? t('rp.msDead')
          : t('rp.msNone');
    return <Text className={styles.msGrey}>{why}</Text>;
  };

  const renderCard = (p: RealPaper) => {
    const backup = hasUsableBackup(p) ? p.backupName || p.backupUrls[0] : '';
    return (
      <View
        key={p.id}
        className={styles.card}
        onClick={() => void open(p.sourceUrl)}
        {...pressableProps(openLabel(p))}
      >
        <View className={styles.cardTop}>
          <Text className={styles.paperName}>{p.paperName}</Text>
          <Text className={styles.year}>{p.year}</Text>
        </View>
        <View className={styles.meta}>
          <Text className={styles.badge}>{p.subject}</Text>
          <Text className={styles.badge}>
            {p.totalScore === null ? t('rp.unknown') : t('rp.score', { n: p.totalScore })}
          </Text>
          <Text className={styles.badge}>
            {p.durationMin === null ? t('rp.unknown') : t('rp.duration', { n: p.durationMin })}
          </Text>
        </View>
        <View className={styles.footer}>
          <Text className={styles.source}>{p.sourceName}</Text>
          <Text
            className={
              p.verified === '双源'
                ? styles.verifyDual
                : p.verified === '部分双源'
                  ? styles.verifyPartial
                  : styles.verifySingle
            }
          >
            {p.verified === '双源'
              ? t('rp.dual')
              : p.verified === '部分双源'
                ? t('rp.partial', { n: p.spotCheck?.crossSourceHits || 0 })
                : t('rp.single')}
          </Text>
        </View>
        <Text className={styles.spot}>
          {t('rp.spot', {
            q: (p.verifiedBy || []).join(' / '),
            at: (p.verifiedAt || '').slice(0, 10),
            n: p.qCount || 0,
          })}
        </Text>
        {renderMs(p)}
        {backup ? (
          <Text
            className={styles.backup}
            onClick={(e) => {
              // 备用链接是卡片内嵌的操作：别让点击冒泡成「打开主链」
              e.stopPropagation();
              void open(p.backupUrls[0]);
            }}
            {...pressableProps(`${t('rp.openBackup')}：${backup}`)}
          >
            {t('rp.backup', { name: backup })}
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.header}>
        <View className={styles.back} onClick={handleBack} {...pressableProps(t('common.back'))}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>{t('common.back')}</Text>
        </View>
        <Text className={styles.title}>{t('rp.title')}</Text>
      </View>

      {/* 这句话是产品承诺，不是免责声明套话：我们真的不存正文 */}
      <View className={styles.notice}>
        <Text className={styles.noticeTitle}>{t('rp.noticeTitle')}</Text>
        <Text className={styles.noticeBody}>{t('rp.noticeBody')}</Text>
        <Text className={styles.noticeBody}>{t('rp.msNotice')}</Text>
      </View>

      {years.length > 0 ? (
        <View className={styles.chips}>
          <Text
            className={year === null ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => setYear(null)}
            {...pressableProps(t('rp.allYears'))}
          >
            {t('rp.allYears')}
          </Text>
          {years.map((y) => (
            <Text
              key={y}
              className={year === y ? `${styles.chip} ${styles.chipActive}` : styles.chip}
              onClick={() => setYear(year === y ? null : y)}
              {...pressableProps(t('rp.yearChip', { y }))}
            >
              {y}
            </Text>
          ))}
        </View>
      ) : null}

      {subjects.length > 0 ? (
        <View className={styles.chips}>
          <Text
            className={subject === null ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => setSubject(null)}
            {...pressableProps(t('rp.allSubjects'))}
          >
            {t('rp.allSubjects')}
          </Text>
          {subjects.map((s) => (
            <Text
              key={s}
              className={subject === s ? `${styles.chip} ${styles.chipActive}` : styles.chip}
              onClick={() => setSubject(subject === s ? null : s)}
              {...pressableProps(s)}
            >
              {s}
            </Text>
          ))}
        </View>
      ) : null}

      {/* MS 状态筛选：有 MS / 无公开 MS / 不匹配（含失效） */}
      <View className={styles.chips}>
        {(
          [
            ['all', t('rp.msFilterAll')],
            ['has', t('rp.msFilterHas')],
            ['none', t('rp.msFilterNone')],
            ['mismatch', t('rp.msFilterMismatch')],
          ] as const
        ).map(([key, label]) => (
          <Text
            key={key}
            className={msFilter === key ? `${styles.chip} ${styles.chipActive}` : styles.chip}
            onClick={() => setMsFilter(key)}
            {...pressableProps(label)}
          >
            {label}
          </Text>
        ))}
      </View>

      {listed.length > 0 ? <Text className={styles.count}>{t('rp.total', { n: filtered.length })}</Text> : null}

      {groups.length === 0 ? (
        <View className={styles.state}>
          <Text className={styles.stateIcon}>🗂️</Text>
          <Text className={styles.stateTitle}>{listed.length ? t('rp.empty') : t('rp.emptyAll')}</Text>
          <Text className={styles.stateDesc}>{listed.length ? t('rp.emptyHint') : t('rp.emptyAllHint')}</Text>
        </View>
      ) : (
        groups.map((g) => (
          <View key={g.system} className={styles.section}>
            <View className={styles.sectionHead}>
              <Text className={styles.sectionTitle}>{t(`qb.system.${g.system}`)}</Text>
              <Text className={styles.sectionCount}>{g.papers.length}</Text>
            </View>
            {g.papers.map(renderCard)}
          </View>
        ))
      )}

      {/* 有些体系整块空缺时要说出来，否则用户会以为「这个体系没有真题」而不是「我们没验过」 */}
      {missingSystems.length > 0 ? (
        <Text className={styles.buildNote}>
          {t('rp.missingSystems', { list: missingSystems.map((s) => t(`qb.system.${s}`)).join(' / ') })}
        </Text>
      ) : null}

      {excluded.length > 0 ? (
        <View className={styles.excluded}>
          <Text className={styles.excludedTitle}>{t('rp.excludedTitle', { n: excluded.length })}</Text>
          <Text className={styles.excludedNote}>{t('rp.excludedNote')}</Text>
          {excluded.map((p) => {
            const dead = isDead(p);
            return (
              <View key={p.id} className={styles.excludedRow}>
                <View className={styles.excludedTop}>
                  <Text className={styles.excludedName}>
                    {p.year} {p.paperName} · {p.subject}
                  </Text>
                  <Text className={dead ? styles.badgeDead : styles.badgeUnverified}>
                    {dead ? t('rp.badDead') : t('rp.badUnverified')}
                  </Text>
                </View>
                <Text className={styles.excludedWhy}>
                  {t('rp.httpStatus', { code: p.httpStatus })} · {p.note || p.sourceName}
                </Text>
                {/* 这里**故意不给可点链接**：用户口径是「核验不过的一律不链」。
                    单列出来是为了让人知道「这些页面存在但我们不推荐」，不是给一条后门。 */}
                {dead && hasUsableBackup(p) ? <Text className={styles.excludedWhy}>{t('rp.useBackup')}</Text> : null}
              </View>
            );
          })}
        </View>
      ) : null}

      <Text className={styles.buildNote}>{t('rp.buildNote')}</Text>
      <Text className={styles.buildNote}>
        {t('rp.builtAt', { at: (INDEX_GENERATED_AT || '').slice(0, 10) })}
      </Text>
    </View>
  );
}
