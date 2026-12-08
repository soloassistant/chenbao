import { useCallback, useMemo, useRef, useState } from 'react';
import classnames from 'classnames';
import { View, Text, Input, Button, ScrollView, Picker } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useSyncRefresh } from '@/hooks/useSyncRefresh';
import EmptyState from '@/components/EmptyState';
import PromptModal from '@/components/PromptModal';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { useT } from '@/store/language';
import {
  apiLedgerAdd,
  apiLedgerAddCategory,
  apiLedgerBudget,
  apiLedgerCategories,
  apiLedgerEntries,
  apiLedgerExport,
  apiLedgerInit,
  apiLedgerRemove,
  apiLedgerRemoveCategory,
  apiLedgerSaveBudget,
  apiLedgerUpdate
} from '@/services/api';
import type { LedgerBudget, LedgerCategory, LedgerEntry, LedgerKind } from '@/types';
import { syncNow } from '@/services/cloudSync';
import {
  currentMonthStr,
  filterByRange,
  resolveCategory,
  summarize,
  todayStr
} from '@/utils/ledgerAggregate';
import FlowNextSteps from '@/components/FlowNextSteps';
import { groupEntriesByDateDesc, LEDGER_NOTE_MAX, toAddEntryPayload, toUpdateEntryPatch } from '@/utils/ledgerEntryForm';
import MonthReview from './MonthReview';
import styles from './index.module.scss';

/** 金额展示：整数部分带千分位，**统一两位小数**（2026-11-04 UI 口径统一）。
 *  历史行为是「有小数才显示」（¥80 / ¥80.5），与晨报卡片的 ¥80.00 不一致，用户对不上账。 */
function formatMoney(n: number): string {
  const v = Math.round(n * 100) / 100;
  const intPart = Math.floor(Math.abs(v));
  const grouped = String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = v < 0 ? '-' : '';
  return `${sign}¥${grouped}.${String(Math.round((Math.abs(v) - intPart) * 100)).padStart(2, '0')}`;
}

/** 预算条：已用占比。超过上限时把进度截到 100%（不能让条超出容器宽度）。 */
function budgetRatio(used: number, limit?: number): number {
  if (!limit || limit <= 0) return 0;
  return Math.max(0, Math.min(1, used / limit));
}

/**
 * 记账页。
 *
 * 设计取向：**首笔账只要两步**（金额 + 分类），日期默认记今天。
 * 记账功能最大的失败模式是「录入太麻烦所以没人用」，
 * 所以分类是横向 chip 一键选、预置常用项；备注不提供录入（导入账单自带的可展示），不打断记账。
 */
function LedgerPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();

  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [categories, setCategories] = useState<LedgerCategory[]>([]);
  const [budget, setBudget] = useState<LedgerBudget>({});
  const [amount, setAmount] = useState('');
  const [tab, setTab] = useState<LedgerKind>('expense');
  const [pickedCategory, setPickedCategory] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  /** 2026-12-07 B5：提交忙态。用 ref 守同一 tick 的连点，state 只负责按钮外观。 */
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  /** 预算编辑弹窗：记录正在编辑哪一档，null = 关闭 */
  const [budgetEdit, setBudgetEdit] = useState<'daily' | 'monthly' | null>(null);
  /** 2026-11-03：正在编辑的账目 id。点行进入编辑，金额/分类回填到首屏录入区，FAB 变成「保存」。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 记账日期（默认今天，可回填修改做补记）；备注可选，上限与落库口径一致 */
  const [entryDate, setEntryDate] = useState(() => todayStr());
  const [entryNote, setEntryNote] = useState('');

  const reload = useCallback(async () => {
    apiLedgerInit();
    const [e, c, b] = await Promise.all([apiLedgerEntries(), apiLedgerCategories(), apiLedgerBudget()]);
    setEntries(e);
    setCategories(c);
    setBudget(b);
  }, []);

  useDidShow(() => {
    void reload();
  });

  // 另一台设备增删改账目/分类/预算 → 非编辑态直接重读；
  // 正在编辑既有账目时延后，退出编辑后由 useDidShow 补上，避免把编辑目标抽走。
  useSyncRefresh(['ledgerEntries', 'ledger-categories', 'ledgerBudget'], () => void reload(), {
    editing: () => editingId !== null
  });

  const today = todayStr();
  /**
   * 2026-12-07 B7：月视图可切换。
   * 改前月份固定为「当前月」：补记上月、或把日期改到上月后，这笔账从列表里消失，
   * 用户以为没记上。现在标题可左右翻月，非当月提供「回到本月」。
   */
  const thisMonth = currentMonthStr();
  const [viewMonth, setViewMonth] = useState(() => currentMonthStr());
  const month = viewMonth;
  const shiftMonth = useCallback((ym: string, delta: number) => {
    const [y, m] = ym.split('-').map((v) => Number(v));
    const d = new Date(y, (m - 1) + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }, []);
  /** 正在编辑那一档的当前上限（用于回填与是否展示「清除上限」） */
  const budgetEditValue = budgetEdit ? budget[budgetEdit] : undefined;

  const monthList = useMemo(() => filterByRange(entries, `${month}-01`, `${month}-31`), [entries, month]);
  const monthSum = useMemo(() => summarize(monthList, budget), [monthList, budget]);
  const todaySum = useMemo(() => summarize(filterByRange(entries, today, today), budget), [entries, today, budget]);
  const prevSum = useMemo(() => {
    const pm = shiftMonth(month, -1);
    return summarize(filterByRange(entries, `${pm}-01`, `${pm}-31`), {});
  }, [entries, month, shiftMonth]);

  const tabCategories = useMemo(
    () => categories.filter((c) => c.kind === tab),
    [categories, tab]
  );

  // 切换支出/收入时把选中分类重置：两类分类 id 不同，
  // 保留旧选择会让 addEntry 因「分类方向不匹配」静默失败（data/ledger.ts 有此校验）。
  const switchTab = useCallback(
    (next: LedgerKind) => {
      setTab(next);
      setPickedCategory('');
    },
    []
  );

  /** 点行进入编辑：回填金额/分类/方向/日期/备注到首屏录入区；删除改由行尾独立按钮触发。 */
  const beginEdit = useCallback((e: LedgerEntry) => {
    setEditingId(e.id);
    setAmount(String(e.amount));
    setTab(e.kind);
    setPickedCategory(e.categoryId);
    setEntryDate(e.date);
    setEntryNote(e.note ?? '');
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setAmount('');
    setPickedCategory('');
    setEntryDate(todayStr());
    setEntryNote('');
  }, []);

  const handlePickDate = useCallback((e: { detail: { value: string } }) => {
    setEntryDate(e.detail.value);
  }, []);

  const submit = useCallback(async () => {
    if (submittingRef.current) return;
    /**
     * 2026-12-07 B8：金额解析按用户实际输入来。
     * 改前 `Number(amount)`：`1,000` 直接判无效（提示「请输入有效金额」，却不说不能带逗号）；
     * `12.345` 被静默取整成 12.35（用户以为记的是 12.345）。
     * 现在：剥离千分位；超过两位小数明确按分取整并在成功提示里说明。
     */
    const rawAmount = amount.trim().replace(/[,，\s]/g, '');
    const n = Number(rawAmount);
    const rounded = Number.isFinite(n) && Math.round(n * 100) / 100 !== n;
    if (!rawAmount || !Number.isFinite(n) || n <= 0) {
      Taro.showToast({ title: t('ledger.invalidAmountHint'), icon: 'none', duration: 2400 });
      return;
    }
    if (!pickedCategory) {
      Taro.showToast({ title: t('ledger.pickCategory'), icon: 'none' });
      return;
    }
    const amountValue = Math.round(n * 100) / 100;
    const form = { amount: amountValue, kind: tab, categoryId: pickedCategory, date: entryDate, note: entryNote };
    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (editingId) {
        const updated = await apiLedgerUpdate(editingId, toUpdateEntryPatch(form));
        if (!updated) {
          Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
          return;
        }
        setEditingId(null);
        setAmount('');
        setPickedCategory('');
        setEntryDate(todayStr());
        setEntryNote('');
        await reload();
        Taro.showToast({ title: t('ledger.edited'), icon: 'success' });
        return;
      }
      const created = await apiLedgerAdd(toAddEntryPayload(form));
      if (!created) {
        Taro.showToast({ title: t('ledger.addFailed'), icon: 'none' });
        return;
      }
      setAmount('');
      setEntryDate(todayStr());
      setEntryNote('');
      await reload();
      // B7：补记到非当月时，把视图切到那一个月 —— 否则这笔账"记上了但列表里看不到"。
      const entryMonth = entryDate.slice(0, 7);
      if (entryMonth && entryMonth !== thisMonth) setViewMonth(entryMonth);
      // 超预算即时提示：晨报卡片是「事后呈报」，这里给「当场反馈」，
      // 避免用户记完超支了却要等到第二天才知道。
      const after = await summarize(filterByRange(await apiLedgerEntries(), today, today), await apiLedgerBudget());
      // B7：成功提示与超支/补记说明合并成一条，别再让超支把"已记一笔"吞掉。
      const parts = [t('ledger.added')];
      if (after.overDaily) parts.push(t('ledger.overDailyShort'));
      if (entryMonth && entryMonth !== thisMonth) parts.push(t('ledger.addedOtherMonth', { m: entryMonth.slice(5) }));
      if (rounded) parts.push(t('ledger.amountRounded'));
      Taro.showToast({ title: parts.join(' · '), icon: 'none', duration: 2600 });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [amount, pickedCategory, tab, today, reload, t, editingId, entryDate, entryNote, thisMonth]);

  const remove = useCallback(
    (id: string) => {
      // 删除真实财务记录必须有二次确认 + 结果反馈（2026-10-24 审计）：
      // 原先点一下即硬删除、无确认无提示无撤销，误触一行就丢一条账目。
      // 与购物清单删除（pages/shopping 的 showModal 确认）保持同一口径；
      // 失败也必须 toast —— 铁律「不静默失败」。
      Taro.showModal({
        title: t('ledger.deleteTitle'),
        content: t('ledger.deleteConfirm'),
        confirmColor: '#ee5a29',
        success: async (res) => {
          if (!res.confirm) return;
          const ok = await apiLedgerRemove(id);
          if (ok) {
            await reload();
            // 缺陷 B3：删掉最后一条时账目变成 []，默认的空数组策略不会上推；
            // 这里显式声明「这是删除」，让远端拿到墓碑标记（否则换端会复活）。
            void syncNow(['ledgerEntries']);
            Taro.showToast({ title: t('ledger.deleted'), icon: 'success' });
          } else {
            Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
          }
        }
      });
    },
    [reload, t]
  );

  /**
   * 保存预算。
   *
   * 注意：空输入**不再**表示「取消上限」。
   * 旧实现依赖 Taro.showModal 的 editable，但 H5 端那个 API 不读取 editable、
   * 也不返回 content —— 拿到的一直是空串，于是「点开预算 → 确定」就静默删掉了上限。
   * 现在「清除上限」是弹窗里的独立次要操作，空输入一律按非法输入提示，不改数据。
   */
  const saveBudget = useCallback(
    async (raw: string) => {
      if (!budgetEdit) return;
      const value = raw.trim();
      if (!value) {
        Taro.showToast({ title: t('ledger.invalidAmount'), icon: 'none' });
        return;
      }
      const n = Number(value);
      if (!Number.isFinite(n) || n <= 0) {
        Taro.showToast({ title: t('ledger.invalidAmount'), icon: 'none' });
        return;
      }
      const saved = await apiLedgerSaveBudget({ ...budget, [budgetEdit]: n });
      if (!saved) {
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
        return;
      }
      setBudget(saved);
      setBudgetEdit(null);
    },
    [budgetEdit, budget, t]
  );

  /** 清除某一档上限：只删这一个 key，另一档保持不变 */
  const clearBudget = useCallback(async () => {
    if (!budgetEdit) return;
    const next: LedgerBudget = { ...budget };
    delete next[budgetEdit];
    const saved = await apiLedgerSaveBudget(next);
    if (!saved) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    setBudget(saved);
    setBudgetEdit(null);
  }, [budgetEdit, budget, t]);

  const addCat = useCallback(async () => {
    const name = newCatName.trim();
    if (!name) return;
    const created = await apiLedgerAddCategory(name, tab);
    if (!created) {
      Taro.showToast({ title: t('ledger.catDuplicate'), icon: 'none' });
      return;
    }
    setNewCatName('');
    const c = await apiLedgerCategories();
    setCategories(c);
    setPickedCategory(created.id);
  }, [newCatName, tab, t]);

  const delCat = useCallback(
    async (id: string) => {
      const ok = await apiLedgerRemoveCategory(id);
      if (!ok) {
        Taro.showToast({ title: t('ledger.catInUse'), icon: 'none', duration: 2000 });
        return;
      }
      setCategories(await apiLedgerCategories());
    },
    [t]
  );

  // 导出：ActionSheet 选 CSV / JSON → apiLedgerExport → 四态各自 toast。
  // busy 守卫防连点（导出中再点会叠出第二个 ActionSheet/第二次下载）。
  const exportData = useCallback(async () => {
    if (exportBusy) return;
    setExportBusy(true);
    try {
      let format: 'csv' | 'json';
      try {
        const res = await Taro.showActionSheet({ itemList: [t('ledger.exportCsv'), t('ledger.exportJson')] });
        // index 0=CSV / 1=JSON；越界值按取消处理（不导出）
        if (res.tapIndex !== 0 && res.tapIndex !== 1) return;
        format = res.tapIndex === 0 ? 'csv' : 'json';
      } catch (err) {
        // 用户取消（errMsg 含 cancel）不做事；ActionSheet 打开失败本身留痕
        const msg = (err as { errMsg?: string })?.errMsg || '';
        if (!msg.includes('cancel')) console.warn('[LedgerPage] showActionSheet failed:', err);
        return;
      }
      // 列口径确认（2026-12-05 补 D1）：导出前必须让用户看到「会拿到什么」。
      // 原设计把说明常驻在导出入口旁（首屏 +30 字，账本页首屏本就超标）；
      // 密度批次删掉说明后变成「口径只藏在代码里」—— 改成**在导出动作里披露**：
      // 先选格式 → 按该格式显示列口径 → 确认后才导出；取消就不导出。
      // 这样首屏不多一个字、不多一个可点，契约反而更靠近真正发生的那一刻。
      let confirmed = false;
      try {
        const r = await Taro.showModal({
          title: t('ledger.export'),
          content: format === 'csv' ? t('ledger.exportColumnsHint') : t('ledger.exportJsonHint'),
          confirmText: t('ledger.export'),
          cancelText: t('common.cancel')
        });
        confirmed = !!r.confirm;
      } catch (err) {
        console.warn('[LedgerPage] showModal failed:', err);
        return;
      }
      if (!confirmed) return;
      const result = await apiLedgerExport(format);
      if (result === 'ok') {
        Taro.showToast({
          title: t(format === 'csv' ? 'ledger.exportCsvOk' : 'ledger.exportJsonOk'),
          icon: 'success'
        });
      } else if (result === 'copied') {
        // 小程序端降级剪贴板：如实告知用户，不假装下载成功
        Taro.showToast({ title: t('ledger.exportCopied'), icon: 'none', duration: 3000 });
      } else if (result === 'empty') {
        Taro.showToast({ title: t('ledger.exportEmpty'), icon: 'none' });
      } else {
        Taro.showToast({ title: t('ledger.exportFailed'), icon: 'none' });
      }
    } finally {
      setExportBusy(false);
    }
  }, [exportBusy, t]);

  // 明细按记账日期倒序分组；补记/改期后落在新日期下（与导出 CSV 行序一致）
  const grouped = useMemo(() => groupEntriesByDateDesc(monthList), [monthList]);

  /**
   * 明确的返回入口：H5 的 TabRouter 不渲染原生导航栏，二级页没有返回键会走进死路。
   * 优先 navigateBack（保留来源页状态），栈里只剩本页时兜底 reLaunch 回晨报。
   */
  const handleBack = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => {
        Taro.reLaunch({ url: '/pages/briefing/index' });
      });
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  /* ---------------- 桌面右栏（p56/p57 的三栏版式） ----------------
     只做汇总类信息，不改原有手机版式的任何交互：手机上 .rail 是 display:none。
     数据全部来自本月账目，不新增任何统计口径。 */
  const railCats = useMemo(() => {
    const byCat = new Map<string, number>();
    for (const e of monthList) {
      if (e.kind !== 'expense') continue;
      byCat.set(e.categoryId, (byCat.get(e.categoryId) || 0) + e.amount);
    }
    const total = [...byCat.values()].reduce((a, b) => a + b, 0);
    const sorted = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 3).map(([id, catAmount]) => ({
      id,
      name: resolveCategory(categories, id).name,
      icon: resolveCategory(categories, id).icon,
      amount: catAmount,
      share: total > 0 ? Math.round((catAmount / total) * 100) : 0
    }));
    // 只列前 3 名时，占比加起来必然不足 100%（第 4 名起没地方去）。
    // 补一行「其他」把剩下的钱和百分点收口 —— 否则用户看到 96% 会以为数字算错了。
    if (sorted.length > 3) {
      const restAmount = sorted.slice(3).reduce((sum, [, v]) => sum + v, 0);
      const shownShare = top.reduce((sum, c) => sum + c.share, 0);
      top.push({
        id: '__rest',
        name: t('ledger.railOther'),
        icon: '·',
        amount: restAmount,
        share: Math.max(0, 100 - shownShare)
      });
    }
    return top;
  }, [monthList, categories, t]);

  const railRecent = useMemo(
    () => [...monthList].sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0)).slice(0, 4),
    [monthList]
  );

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.backButton} onClick={handleBack}>
        <Text className={styles.backIcon}>‹</Text>
        <Text className={styles.backText}>{t('common.back')}</Text>
      </View>
      {/* 2026-11-03：首屏第一眼必须是「能记账」。
          原顺序把 198px 高的 AI 月度点评放在最上面，录入区固定在底部，
          用户打开记账页看到的第一屏是点评而不是输入框。
          现在把「金额输入 + 分类」提到点评卡之前，记账按钮固定在右下拇指区。 */}
      <View className={styles.entryCard}>
        <Input
          className={styles.entryInput}
          /**
           * 2026-12-07 B8：改为文本输入 + 数字键盘。
           * `type='digit'` 在 H5 渲染成 number 输入框，粘贴「1,000」会被浏览器直接吞成空串 ——
           * 用户看到的仍是「请输入有效金额」，却不知道是逗号的问题。文本输入允许粘贴，
           * 由 submit 统一剥离千分位并校验。
           */
          type='text'
          value={amount}
          placeholder={t('ledger.amountPlaceholder')}
          focus={false}
          nativeProps={{ inputMode: 'decimal' }}
          onInput={(e) => setAmount(e.detail.value)}
        />
        <Button className={styles.entryCatBtn} onClick={() => setSheetOpen(true)}>
          {pickedCategory ? resolveCategory(categories, pickedCategory).name : t('ledger.pickCategory')}
        </Button>
        {editingId ? (
          <Text className={styles.editCancel} onClick={cancelEdit}>
            {t('ledger.editCancel')}
          </Text>
        ) : null}
        {/* 日期 + 备注：不占首行，但必须可录入 —— 否则补记/改日期/写备注都做不到 */}
        <View className={styles.entryMeta}>
          <Picker mode='date' value={entryDate} onChange={handlePickDate}>
            <View className={styles.datePicker}>
              <Text className={styles.dateLabel}>{t('ledger.date')}</Text>
              <Text className={styles.dateValue}>{entryDate === today ? t('ledger.today') : entryDate}</Text>
            </View>
          </Picker>
          <Input
            className={styles.noteInput}
            value={entryNote}
            maxlength={LEDGER_NOTE_MAX}
            placeholder={t('ledger.notePlaceholder')}
            onInput={(e) => setEntryNote(e.detail.value)}
          />
        </View>
      </View>

      {/* AI 月度消费点评（2026-10-31，产品评估 §7.2 D）：自包含组件，吃当前 entries */}
      <MonthReview entries={entries} />
      <View className={styles.head}>
        <View className={styles.monthRow}>
          {/* B7：月份可左右翻；非当月给「回到本月」 */}
          <View className={styles.monthNav}>
            <Text
              className={styles.monthArrow}
              aria-label={t('ledger.prevMonth')}
              onClick={() => setViewMonth((m) => shiftMonth(m, -1))}
            >
              ‹
            </Text>
            <Text className={styles.monthLabel}>
              {month} · {t('ledger.monthExpense')}
            </Text>
            <Text
              className={styles.monthArrow}
              aria-label={t('ledger.nextMonth')}
              onClick={() => setViewMonth((m) => shiftMonth(m, 1))}
            >
              ›
            </Text>
          </View>
          <View>
            <Text className={styles.monthAmount}>{formatMoney(monthSum.expense)}</Text>
            {monthSum.income > 0 ? (
              <Text className={styles.incomeLabel}>　{t('ledger.income')} {formatMoney(monthSum.income)}</Text>
            ) : null}
          </View>
        </View>
        <View className={styles.monthMetaRow}>
          <Text className={styles.monthLabel}>
            {t('ledger.lastMonth')} {formatMoney(prevSum.expense)}
          </Text>
          {month !== thisMonth ? (
            <Text className={styles.backThisMonth} onClick={() => setViewMonth(thisMonth)}>
              {t('ledger.backToThisMonth')}
            </Text>
          ) : null}
        </View>

        {/* C6：导出/导入常驻在月行下方 —— 改前导出写在「当月有支出」分支里（空月就消失），
            导入沉在 AI 点评之后。两者都是全量数据操作，不该随空态或页面长度消失。 */}
        <View className={styles.monthTools}>
          <Text
            className={styles.dataToolLink}
            style={exportBusy ? { opacity: 0.5 } : undefined}
            onClick={() => void exportData()}
          >
            {t('ledger.export')}
          </Text>
          <Text
            className={styles.dataToolLink}
            onClick={() => Taro.navigateTo({ url: '/pages/ledgerImport/index' })}
          >
            {t('ledgerImport.title')}
          </Text>
        </View>

        <View className={styles.budgetRow}>
          <View
            className={budget.daily !== undefined && todaySum.overDaily ? `${styles.budgetChip} ${styles.budgetChipOver}` : styles.budgetChip}
            onClick={() => setBudgetEdit('daily')}
          >
            <Text className={styles.budgetCap}>{t('ledger.dailyBudget')}</Text>
            <Text className={styles.budgetVal}>
              {budget.daily !== undefined ? formatMoney(budget.daily) : t('ledger.budgetUnset')}
            </Text>
            {budget.daily !== undefined ? (
              <View className={styles.bar}>
                <View
                  className={todaySum.overDaily ? `${styles.barFill} ${styles.barFillOver}` : styles.barFill}
                  style={{ width: `${budgetRatio(todaySum.expense, budget.daily) * 100}%` }}
                />
              </View>
            ) : null}
          </View>

          <View
            className={budget.monthly !== undefined && monthSum.overMonthly ? `${styles.budgetChip} ${styles.budgetChipOver}` : styles.budgetChip}
            onClick={() => setBudgetEdit('monthly')}
          >
            <Text className={styles.budgetCap}>{t('ledger.monthlyBudget')}</Text>
            <Text className={styles.budgetVal}>
              {budget.monthly !== undefined ? formatMoney(budget.monthly) : t('ledger.budgetUnset')}
            </Text>
            {budget.monthly !== undefined ? (
              <View className={styles.bar}>
                <View
                  className={monthSum.overMonthly ? `${styles.barFill} ${styles.barFillOver}` : styles.barFill}
                  style={{ width: `${budgetRatio(monthSum.expense, budget.monthly) * 100}%` }}
                />
              </View>
            ) : null}
          </View>
        </View>

        {todaySum.overDaily || monthSum.overMonthly ? (
          <View className={styles.overHint}>
            <Text>⚠️</Text>
            <Text>
              {todaySum.overDaily && budget.daily !== undefined
                ? t('ledger.overDaily', {
                    amount: formatMoney(Math.max(0, todaySum.expense - budget.daily))
                  })
                : t('ledger.overMonthly', {
                    amount: formatMoney(Math.max(0, monthSum.expense - (budget.monthly ?? 0)))
                  })}
            </Text>
          </View>
        ) : null}
      </View>

      {monthSum.byCategory.length > 0 ? (
        <View className={styles.catBlock}>
          <View className={styles.catTitleRow}>
            <Text className={styles.catTitle}>{t('ledger.monthByCategory')}</Text>
            {/* C6：导出入口已上移到月行常驻工具区（随空态消失是原来的缺陷） */}
          </View>
          {monthSum.byCategory.slice(0, 5).map((c) => {
            const cat = resolveCategory(categories, c.categoryId);
            return (
              <View key={c.categoryId} className={styles.catItem}>
                <Text className={styles.catIcon}>{cat.icon}</Text>
                <Text className={styles.catName}>{cat.name}</Text>
                <Text className={styles.catCount}>×{c.count}</Text>
                <Text className={styles.catAmount}>{formatMoney(c.amount)}</Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {grouped.length === 0 ? (
        <EmptyState icon='🧾' title={t('ledger.empty')} hint={t('ledger.emptyHint')} />
      ) : (
        <View className={styles.list}>
          {grouped.map(([date, list]) => (
            <View key={date}>
              <View className={styles.dayHeader}>
                {date === today ? t('ledger.today') : date}
              </View>
              {list.map((e) => {
                const cat = resolveCategory(categories, e.categoryId);
                return (
                  <View
                    key={e.id}
                    className={editingId === e.id ? `${styles.row} ${styles.rowEditing}` : styles.row}
                    onClick={() => beginEdit(e)}
                  >
                    <Text className={styles.rowIcon}>{cat.icon}</Text>
                    <View className={styles.rowMain}>
                      <Text className={styles.rowTitle}>{cat.name}</Text>
                      {e.note ? <Text className={styles.rowNote}>{e.note}</Text> : null}
                    </View>
                    <Text className={e.kind === 'income' ? `${styles.rowAmount} ${styles.rowAmountIncome}` : styles.rowAmount}>
                      {e.kind === 'income' ? '+' : '-'}
                      {formatMoney(e.amount)}
                    </Text>
                    {/* 2026-11-03：点行改为编辑，删除保留在行尾独立按钮（仍走二次确认），避免误触丢账。 */}
                    <Text
                      className={styles.rowDelete}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        remove(e.id);
                      }}
                    >
                      {t('common.delete')}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </View>
      )}

      {/* 记账主按钮：固定在右下拇指区（距底 96px、直径 56px），滚动时不隐藏。
          金额与分类在页面顶部，按钮始终可达，不必滚回底部再提交。 */}
      <Button
        className={styles.fab}
        style={submitting ? { opacity: 0.6 } : undefined}
        onClick={submitting ? undefined : () => void submit()}
      >
        {submitting ? t('common.saving') : editingId ? t('ledger.editSave') : t('ledger.record')}
      </Button>

      {sheetOpen ? (
        <View className={styles.mask} onClick={() => setSheetOpen(false)}>
          <View className={styles.sheet} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.sheetTitle}>{t('ledger.pickCategory')}</Text>
            <View className={styles.tabs}>
              <Button
                className={tab === 'expense' ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                onClick={() => switchTab('expense')}
              >
                {t('ledger.kindExpense')}
              </Button>
              <Button
                className={tab === 'income' ? `${styles.tab} ${styles.tabActive}` : styles.tab}
                onClick={() => switchTab('income')}
              >
                {t('ledger.kindIncome')}
              </Button>
            </View>

            <ScrollView className={styles.catGrid} scrollY>
              {tabCategories.map((c) => (
                <Button
                  key={c.id}
                  className={pickedCategory === c.id ? `${styles.catChip} ${styles.catChipActive}` : styles.catChip}
                  onClick={() => { setPickedCategory(c.id); setSheetOpen(false); }}
                >
                  {c.icon} {c.name}
                </Button>
              ))}
            </ScrollView>

            <View className={styles.catManage}>
              <Text className={styles.budgetCap} onClick={() => setManageOpen(!manageOpen)}>
                {t('ledger.manageCategories')}
              </Text>
              {manageOpen ? (
                <View>
                  {tabCategories.map((c) => (
                    <View key={c.id} className={styles.manageRow}>
                      <Text className={styles.manageName}>
                        {c.icon} {c.name}
                      </Text>
                      <Text className={styles.delBtn} onClick={() => void delCat(c.id)}>
                        {t('ledger.delete')}
                      </Text>
                    </View>
                  ))}
                  <View className={styles.addCatRow}>
                    <Input
                      className={styles.addCatInput}
                      value={newCatName}
                      placeholder={t('ledger.newCatPlaceholder')}
                      onInput={(e) => setNewCatName(e.detail.value)}
                    />
                    <Button className={styles.smallBtn} onClick={() => void addCat()}>
                      {t('ledger.addCat')}
                    </Button>
                  </View>
                </View>
              ) : null}
            </View>
          </View>
        </View>
      ) : null}

      {/* 桌面右栏：≥1200px 才显示（样式里控制），手机上完全不占位 */}
      <View className={styles.rail}>
        <View className={styles.railCard}>
          <Text className={styles.railTitle}>{t('ledger.railCats')}</Text>
          {railCats.length === 0 ? (
            <Text className={styles.railEmpty}>{t('ledger.railEmpty')}</Text>
          ) : (
            railCats.map((c) => (
              <View key={c.id} className={styles.railRow}>
                <Text className={styles.railRowName}>
                  {c.icon} {c.name}
                </Text>
                <Text className={styles.railRowVal}>{formatMoney(c.amount)}</Text>
                <Text className={styles.railRowPct}>{c.share}%</Text>
              </View>
            ))
          )}
        </View>

        <View className={styles.railCard}>
          <Text className={styles.railTitle}>{t('ledger.railRecent')}</Text>
          {railRecent.length === 0 ? (
            <Text className={styles.railEmpty}>{t('ledger.railEmpty')}</Text>
          ) : (
            railRecent.map((e) => (
              <View key={e.id} className={styles.railRow}>
                <Text className={styles.railRowName}>
                  {resolveCategory(categories, e.categoryId).icon}{' '}
                  {e.note || resolveCategory(categories, e.categoryId).name}
                </Text>
                <Text className={e.kind === 'income' ? styles.railRowIncome : styles.railRowVal}>
                  {e.kind === 'income' ? '+' : '-'}
                  {formatMoney(e.amount)}
                </Text>
              </View>
            ))
          )}
        </View>
      </View>

      <PromptModal
        visible={budgetEdit !== null}
        title={budgetEdit === 'daily' ? t('ledger.budgetDailyTitle') : t('ledger.budgetMonthlyTitle')}
        placeholder={t('ledger.budgetPlaceholder')}
        // 回填当前上限：用户想微调时不必重新输一遍
        initialValue={budgetEditValue !== undefined ? String(budgetEditValue) : ''}
        confirmText={t('ledger.saveBudget')}
        cancelText={t('cancel')}
        // 只有已设过上限才提供「清除」，避免对一个本就不存在的值做无意义操作
        secondaryText={budgetEditValue !== undefined ? t('ledger.clearBudget') : undefined}
        onSecondary={() => void clearBudget()}
        onConfirm={(value) => void saveBudget(value)}
        onCancel={() => setBudgetEdit(null)}
      />
      <FlowNextSteps from='ledger' avoidFab />
    </View>
  );
}

export default LedgerPage;