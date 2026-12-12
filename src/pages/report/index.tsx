import { useCallback, useRef, useState } from 'react';
import classnames from 'classnames';
import { View, Text } from '@tarojs/components';
import { useDidShow } from '@tarojs/taro';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { useT } from '@/store/language';
import { apiGetBriefing, apiLedgerEntries } from '@/services/api';
import { computeValueReport } from '@/utils/valueReport';
import { filterByRange, summarize } from '@/utils/ledgerAggregate';
import { getReadStreak } from '@/utils/readStreak';
import { readUsageSummary } from '@/utils/usageLog';
import { countBriefingOpenDays, listBriefingArchive, type BriefingArchiveEntry } from '@/utils/briefingArchive';
import SubPageHeader from '@/components/SubPageHeader';
import EmptyState from '@/components/EmptyState';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from '../mine/index.module.scss';
import archiveStyles from './index.module.scss';

/**
 * 周报与晨报存档（2026-10-31，产品评估 §7.2 A/B）。
 *
 * A 价值周报：把近 7 天「做了多少事 / 花了多少账 / 连续读了几天」汇总成一张用户自己的账
 *   （付费动机①「时间账算得清」的落地件）。口径纪律：待办/日程/关键词 = computeWeeklyReview
 *   （与晨报页本周复盘卡同源）；「有数据才显示」—— 没有的行不渲染，绝不显示 0。
 * B 晨报存档：近 7 天每日定版回看（写入点在晨报页 loadBriefing，同日覆盖）。
 *
 * 数据源全部现读本地（本页不改任何数据）；briefing 用真加载（同一 apiGetBriefing 通路）。
 */
function ReportPage() {
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const t = useT();
  const [archive, setArchive] = useState<BriefingArchiveEntry[]>(() => listBriefingArchive());
  const [openIdx, setOpenIdx] = useState<number>(-1);
  const [rows, setRows] = useState<null | {
    todosDone: number;
    eventCount: number;
    keywords: string[];
    ledgerBalance: number | null;
    ledgerCount: number | null;
    readStreak: number | null;
    aiCalls7d: number | null;
    openDays: number | null;
  }>(null);
  /**
   * ★ 2026-11-29 失败态（U-05 同类问题）。
   *
   * 改前行为：`apiGetBriefing()` 的异常被 catch **吞掉**（只 console.warn），
   * events/todos 留空数组后照常往下算 ⇒ 渲染出「完成待办 **0 项** / 日程项数 **0 项**」。
   * ⇒ **加载失败被伪装成「真的 0 项」**，用户以为这周什么都没干。
   *
   * H5 走本地 mock 几乎不失败，但小程序端走云函数会失败 ⇒ 这不是假想问题。
   * 现在：失败与「真的是 0」走**两条不同的分支**：
   *   · 一次都没成功过（rows === null）→ 独立的错误态 + 可点的重试；
   *   · 之前成功过 → 保留上次数字，但挂一条常驻提示（说明这不是最新数据）。
   */
  const [loadError, setLoadError] = useState(false);
  /** rows 的 ref 副本：判断「有没有成功加载过」时不能读闭包里的旧值 */
  const rowsRef = useRef<typeof rows>(null);

  const loadReport = useCallback(async () => {
    setLoadError(false);
    let events = [] as never[];
    let todos = [] as never[];
    try {
      const b = await apiGetBriefing();
      events = (b?.events || []) as never[];
      todos = (b?.todos || []) as never[];
    } catch (err) {
      console.error('[ReportPage] briefing load failed:', err);
      // ★ 关键：失败就**不**继续算 rows。往下算就等于把「没取到数据」当成「这周 0 项」。
      setLoadError(true);
      return;
    }
    // 记账：近 7 天窗口，口径 = ledgerAggregate（分单位累加，避免浮点尾差）
    let ledger: { income: number; expense: number; count: number } | null = null;
    try {
      // 2026-12-02：改走统一读侧 apiLedgerEntries()，不再直读 storage。
      // 直读会拿到**墓碑**（删除标记 {id, deletedAt}）与未校验的脏数据 ——
      // 现在靠 summarize 恰好跳过「没有 amount 的墓碑」才没算错，
      // 那是下游巧合兜住的，不是读侧统一过滤（口径一变就会算错）。
      const entries = await apiLedgerEntries();
      const now = new Date();
      const p = (n: number) => String(n).padStart(2, '0');
      const to = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
      const from = `${start.getFullYear()}-${p(start.getMonth() + 1)}-${p(start.getDate())}`;
      const sum = summarize(filterByRange(entries, from, to));
      ledger = { income: sum.income, expense: sum.expense, count: sum.expenseCount };
    } catch (err) {
      console.warn('[ReportPage] ledger read failed:', err);
    }
    const r = computeValueReport({
      events,
      todos,
      ledger,
      readStreak: getReadStreak(),
      aiCalls7d: readUsageSummary().weekTotal,
      briefingOpenDays: countBriefingOpenDays(),
    });
    const next = {
      todosDone: r.todosDone,
      eventCount: r.eventCount,
      keywords: r.keywords,
      ledgerBalance: r.ledgerBalance,
      ledgerCount: r.ledgerCount,
      readStreak: r.readStreak,
      aiCalls7d: r.aiCalls7d,
      openDays: r.briefingOpenDays,
    };
    rowsRef.current = next;
    setRows(next);
  }, []);

  useDidShow(() => {
    setArchive(listBriefingArchive());
    void loadReport();
  });

  const numRow = (label: string, v: number | null, suffix?: string) =>
    v === null ? null : (
      <View className={styles.row} key={label}>
        <Text className={styles.rowLabel}>{label}</Text>
        <Text className={styles.valueText}>
          {v}
          {suffix || ''}
        </Text>
      </View>
    );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <SubPageHeader />
      {/* ===== A 价值周报 ===== */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('report.weekTitle')}</Text>
        {/* ★ 2026-11-29 失败态：加载失败与「真的是 0 项」是两条不同的分支。
            · 一次都没成功过（rows === null）→ 独立错误态 + 可点的重试（不显示任何数字）；
            · 之前成功过 → 保留上次数字，但挂一条常驻提示说明这不是最新数据。 */}
        {loadError && rows === null ? (
          <EmptyState
            icon='📡'
            title={t('report.loadFailedTitle')}
            hint={t('report.loadFailedHint')}
            action={t('report.retry')}
            onAction={() => void loadReport()}
          />
        ) : (
          <>
            {/* 之前成功加载过、这次刷新失败：保留上次数字，但必须说明这不是最新数据 */}
            {loadError ? (
              <View className={styles.row}>
                <Text className={styles.rowLabel}>{t('report.loadStaleHint')}</Text>
                <Text className={styles.valueText} onClick={() => void loadReport()}>
                  {t('report.retry')}
                </Text>
              </View>
            ) : null}
            {rows === null ? (
              <View className={styles.row}>
                <Text className={styles.rowLabel}>{t('common.loading')}</Text>
              </View>
            ) : (
              <>
                {numRow(t('report.weekTodos'), rows.todosDone, ` ${t('report.unitItems')}`)}
                {numRow(t('report.weekEvents'), rows.eventCount, ` ${t('report.unitItems')}`)}
                {numRow(t('report.openDays'), rows.openDays, ` ${t('report.unitDays')}`)}
                {numRow(t('report.readStreak'), rows.readStreak, ` ${t('report.unitDays')}`)}
                {numRow(t('report.aiCalls'), rows.aiCalls7d, ` ${t('report.unitTimes')}`)}
                {numRow(
                  rows.ledgerBalance !== null && rows.ledgerBalance < 0 ? t('report.ledgerOut') : t('report.ledgerIn'),
                  rows.ledgerBalance === null ? null : Math.abs(rows.ledgerBalance)
                )}
                {rows.keywords.length > 0 ? (
                  <View className={styles.row}>
                    <Text className={styles.rowLabel}>{t('report.weekKeywords')}</Text>
                    <Text className={styles.valueText}>{rows.keywords.join(' · ')}</Text>
                  </View>
                ) : null}
              </>
            )}
          </>
        )}
      </View>

      {/* ===== B 晨报存档（近 7 天）===== */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('report.archiveTitle')}</Text>
        {archive.length === 0 ? (
          <View className={styles.row}>
            <Text className={styles.rowLabel}>{t('report.archiveEmpty')}</Text>
          </View>
        ) : (
          archive.map((e, idx) => (
            <View key={e.date}>
              <View
                className={styles.row}
                onClick={() => setOpenIdx(openIdx === idx ? -1 : idx)}
              >
                <Text className={styles.rowLabel}>{e.date}</Text>
                <Text className={styles.valueText}>
                  {openIdx === idx ? '▴' : '▾'} {e.payload.greeting}
                </Text>
              </View>
              {openIdx === idx ? (
                <View className={archiveStyles.archiveBody}>
                  <Text className={styles.rowLabel}>
                    {t('report.archiveDigest', { n: (e.payload.events || []).length, m: (e.payload.todos || []).length })}
                  </Text>
                  {/* 存档回看必须能看到正文：此前只渲染「日程 n · 待办 m」一行，
                      digest / intel 存了却从不显示，用户点开等于没回看（2026-12-07 审计）。 */}
                  {(e.payload.events || []).length > 0 ? (
                    <View className={archiveStyles.archiveSection}>
                      <Text className={archiveStyles.archiveSectionTitle}>{t('report.archiveEvents')}</Text>
                      {(e.payload.events || []).map((ev, i) => (
                        <Text key={`ev-${ev.id || i}`} className={archiveStyles.archiveLine}>
                          {`${String(ev.startTime || '').slice(11, 16)} ${ev.title}`.trim()}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  {(e.payload.todos || []).length > 0 ? (
                    <View className={archiveStyles.archiveSection}>
                      <Text className={archiveStyles.archiveSectionTitle}>{t('report.archiveTodos')}</Text>
                      {(e.payload.todos || []).map((todo, i) => (
                        <Text key={`td-${todo.id || i}`} className={archiveStyles.archiveLine}>
                          {todo.dueDate ? `${todo.title} · ${todo.dueDate}` : todo.title}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  {Array.isArray(e.payload.digest) && e.payload.digest.length > 0 ? (
                    <View className={archiveStyles.archiveSection}>
                      <Text className={archiveStyles.archiveSectionTitle}>{t('report.archiveSelected')}</Text>
                      {e.payload.digest.map((line, i) => (
                        <Text key={`dg-${i}`} className={archiveStyles.archiveLine}>
                          {line}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  {e.payload.intel && e.payload.intel.intelItems && e.payload.intel.intelItems.length > 0 ? (
                    <View className={archiveStyles.archiveSection}>
                      <Text className={archiveStyles.archiveSectionTitle}>{t('report.archiveIntel')}</Text>
                      {e.payload.intel.intelItems.map((item, i) => (
                        <Text key={`in-${i}`} className={archiveStyles.archiveLine}>
                          {item.source ? `${item.text} · ${item.source}` : item.text}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          ))
        )}
      </View>
      <FlowNextSteps from='report' />
    </View>
  );
}

export default ReportPage;
