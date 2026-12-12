import { useCallback, useMemo, useState } from 'react';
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
  apiLedgerIsBuiltinCategory,
  apiLedgerRemove,
  apiLedgerRemoveCategory,
  apiLedgerSaveBudget,
  apiLedgerUpdate,
  apiLedgerUpdateCategory
} from '@/services/api';
import type { LedgerBudget, LedgerCategory, LedgerEntry, LedgerKind } from '@/types';
import { syncNow } from '@/services/cloudSync';
import {
  currentMonthStr,
  entriesInMonth,
  filterByRange,
  resolveCategory,
  shiftMonthStr,
  summarize,
  todayStr,
  yesterdayStr
} from '@/utils/ledgerAggregate';
import { buildLedgerEntryPatch, buildLedgerEntryPayload, LEDGER_NOTE_MAX } from '@/utils/ledgerInput';
import type { LedgerEntryPayload } from '@/utils/ledgerInput';
import FlowNextSteps from '@/components/FlowNextSteps';
import SyncConflictHint from '@/components/SyncConflictHint';
import { groupEntriesByDateDesc } from '@/utils/ledgerEntryForm';
import MonthReview from './MonthReview';
import styles from './index.module.scss';
import { findScrollContainer } from '@/utils/scrollRestore';

/** 本页在 Taro H5 里的页面容器 key（与 .taro_page 的 id 一致），滚动复位要用 */
const PAGE_KEY = 'pages/ledger/index';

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
 * 金额输入框的**显示口径**（2026-12-10 实测修复）：
 * 只保留数字与一个小数点、最多两位小数；首字符是点时补 0（".5" → "0.5"）。
 *
 * 只管输入/显示层 —— 落库精度由 `utils/money.ts` 的 `roundMoney`（toCents/取整）
 * 决定，这里不参与任何换算。原来允许输到 3 位小数（12.345），保存后落库 12.35，
 * 界面上「看到的数」和「存下的数」不是同一个，属于用户对不上账的来源。
 */
function normalizeAmountInput(raw: string): string {
  let s = raw.replace(/[^\d.]/g, '');
  const dot = s.indexOf('.');
  if (dot >= 0) {
    // 只留第一个小数点；小数位超过两位就截掉（而不是等落库时四舍五入）
    s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
    const [intPart, decPart] = s.split('.');
    s = `${intPart}.${(decPart || '').slice(0, 2)}`;
  }
  if (s.startsWith('.')) s = `0${s}`;
  return s;
}

/** 编辑回填：与列表/预算同一口径（两位小数），避免「输入框 12.5、行内 -¥12.50」两种读法。 */
function amountForInput(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : '';
}

/**
 * 分类图标候选（2026-12-02）。
 * 改前自建分类的图标永远是默认的 📦/📥（addCategory 硬编码）⇒ 用户没法区分
 * 「自己建的餐饮」和「自己建的另一个分类」。
 * 选一组覆盖常见消费/收入场景的 emoji；不引第三方图标库（一个 emoji 字体就够，
 * 免得多几 MB 的首屏体积）。
 */
const CATEGORY_ICONS = [
  '🍜', '🍚', '☕', '🍺', '🛒', '🚌', '🚇', '🚗', '⛽', '🏠',
  '🔁', '🎮', '🎬', '💊', '📚', '✈️', '🏋️', '🎁', '💰', '📈'
] as const;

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
  /** 金额字段级错误（2026-12-10）：原来的校验只有屏幕中央 toast，距输入框 300px 且不标记字段。
   *  现在错误直接挂在金额行下方，并给输入框红边；仍复用同一个 i18n 键，不新增 key。 */
  const [amountError, setAmountError] = useState(false);
  /** 备注（选填，≤100 字）—— 2026-12-02 补上：原先 note 只有导入/收件箱/购物三条外部链路会写 */
  const [note, setNote] = useState('');
  /** 记账日期（选填，留空 = 今天）—— 2026-12-02 补上：类型注释承诺「支持补记」但 UI 一直没有入口 */
  const [date, setDate] = useState('');
  /** 「备注与日期」是否展开（默认收起：首笔账仍然只要金额+分类两步） */
  const [moreOpen, setMoreOpen] = useState(false);
  const [tab, setTab] = useState<LedgerKind>('expense');
  const [pickedCategory, setPickedCategory] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  /** 预算编辑弹窗：记录正在编辑哪一档，null = 关闭 */
  const [budgetEdit, setBudgetEdit] = useState<'daily' | 'monthly' | null>(null);
  /** 正在改名的分类（2026-12-02）；null = 没在改名 */
  const [renameTarget, setRenameTarget] = useState<LedgerCategory | null>(null);
  /** 正在换图标的分类 id（2026-12-02）；null = 没在换图标 */
  const [iconTarget, setIconTarget] = useState<string | null>(null);
  /** 2026-11-03：正在编辑的账目 id。点行进入编辑，金额/分类回填到首屏录入区，FAB 变成「保存」。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  /**
   * 2026-12-03：正在查看的月份（默认本月，可往前翻）。
   * 改前只有「本月」+ 一个上月总额，核对上个月的具体账目只能导出 —— 对账是记账
   * 最常用的动作之一。窗口只在 entriesInMonth 里构造。
   */
  const [viewMonth, setViewMonth] = useState<string>(() => currentMonthStr());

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
  // 2026-12-02：账本条目改成**按月分片**（ledgerEntries#2026-12）⇒ 订阅要带通配前缀，
  //   否则另一台设备改了账目、本机页面不重读（用户看到的是旧数据）。
  useSyncRefresh(['ledgerEntries*', 'ledger-categories', 'ledgerBudget'], () => void reload(), {
    editing: () => editingId !== null
  });

  const today = todayStr();
  /** 输入框渲染用的金额：规范化只影响显示，不影响 state 里用户敲的原始串 */
  const amountValue = normalizeAmountInput(amount);
  const thisMonth = currentMonthStr();
  /** 是否在看本月：日预算、「今天」相关的提示只在看本月时才有意义 */
  const isThisMonth = viewMonth === thisMonth;
  /** 正在编辑那一档的当前上限（用于回填与是否展示「清除上限」） */
  const budgetEditValue = budgetEdit ? budget[budgetEdit] : undefined;
  /** 日期标签：今天/昨天用词，更早的显示 M/D（同一年内年份没有信息量） */
  const entryDateLabel = useMemo(() => {
    const d = date || today;
    if (d === today) return t('ledger.dateToday');
    if (d === yesterdayStr()) return t('ledger.dateYesterday');
    return d.slice(5).replace('-', '/');
  }, [date, today, t]);

  /**
   * 「本月」= **正在查看的那个自然月的整月**（2026-12-03 统一）。
   *
   * 改前：页面用 `-01`~`-31`（整月），MonthReview 用 monthEntries（上限=今天）
   * ⇒ 账本里一旦有晚于今天的日期（导入的预约扣款），同一屏就显示两个数。
   * 现在两边都走 entriesInMonth（同一份实现、同一份整月口径），翻月也用它。
   */
  const monthList = useMemo(() => entriesInMonth(entries, viewMonth), [entries, viewMonth]);
  const monthSum = useMemo(() => summarize(monthList, budget), [monthList, budget]);
  const todaySum = useMemo(() => summarize(filterByRange(entries, today, today), budget), [entries, today, budget]);
  /** 上一自然月（相对「正在查看的月份」，不是相对今天）—— 翻到 11 月时它应是 10 月 */
  const prevMonth = useMemo(() => shiftMonthStr(viewMonth, -1) ?? '', [viewMonth]);
  const prevSum = useMemo(
    () => summarize(prevMonth ? entriesInMonth(entries, prevMonth) : [], {}),
    [entries, prevMonth]
  );
  /** 翻月：非法结果保持原值，且不允许翻到未来（未来没有数据，点了像坏了） */
  const goMonth = useCallback(
    (delta: number) => {
      const next = shiftMonthStr(viewMonth, delta);
      if (!next || next > currentMonthStr()) return;
      setViewMonth(next);
    },
    [viewMonth]
  );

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
    setAmount(amountForInput(e.amount));
    setAmountError(false);
    setTab(e.kind);
    setPickedCategory(e.categoryId);
    // 2026-12-02：备注与日期也要回填 —— 否则用户点「编辑」看不到原来写的内容，
    // 一保存就把备注清空、日期改成今天。
    setNote(e.note ?? '');
    setDate(e.date);
    /* 2026-12-09 旅程审计 P2-5：录入区在页面顶部，用户是从列表中部点进来的 ⇒
     * 表单在屏幕外（实测输入框 y=-247），而右下「保存」按钮还在视口里 —— 用户会盲存。
     * 点行即把录入区滚回视口顶部，并把光标放进金额框（补记/改金额是最常见的编辑动作）。
     * 走 findScrollContainer 而不是 window：Taro H5 的滚动容器是 .taro_page，
     * 直接改 window.scrollY 在这套壳里无效（实测 scrollY 恒为 0）。 */
    const scroller = findScrollContainer(PAGE_KEY);
    if (scroller) {
      scroller.scrollTop = 0;
      const amountEl = scroller.querySelector('input[inputmode="decimal"]') as HTMLInputElement | null;
      if (amountEl) {
        try {
          amountEl.focus({ preventScroll: true });
        } catch {
          /* 老 WebView 不支持 focus(options)：聚焦失败不影响「表单可见」这个主目标 */
        }
      }
    }
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
    setAmount('');
    setAmountError(false);
    setPickedCategory('');
    setNote('');
    setDate('');
  }, []);

  const submit = useCallback(async () => {
    const editing = editingId ? entries.find((e) => e.id === editingId) : undefined;
    // 2026-12-02：载荷构造走纯函数（utils/ledgerInput.ts）——
    // 页面与数据层用同一套日期/备注判定，避免「页面以为合法、数据层拒绝 ⇒ 只看到『保存失败』」。
    let reason: 'amount' | 'date' | null = null;
    // 2026-12-03：patch 带上 kind（编辑时改方向），note 无条件带（空串=清空备注）
    let patch: {
      amount: number;
      kind: 'expense' | 'income';
      categoryId: string;
      note: string;
      date?: string;
    } | null = null;
    let payload: LedgerEntryPayload | null = null;
    if (editingId) {
      const r = buildLedgerEntryPatch(
        { amount, kind: tab, categoryId: pickedCategory, note, date },
        editing?.date ?? today
      );
      if (r.ok) patch = r.patch;
      else reason = r.reason;
    } else {
      const r = buildLedgerEntryPayload(
        { amount, kind: tab, categoryId: pickedCategory, note, date },
        today
      );
      if (r.ok) payload = r.payload;
      else reason = r.reason;
    }
    if (reason) {
      // 2026-12-10：金额错误落到字段级（贴在金额行下方 + 输入框红边），
      // 仍然是同一个 i18n 键；日期错误没有字段可挂，继续用 toast。
      if (reason === 'amount') {
        setAmountError(true);
      } else {
        Taro.showToast({ title: t('ledger.dateInvalid'), icon: 'none' });
      }
      return;
    }
    if (!pickedCategory) {
      Taro.showToast({ title: t('ledger.pickCategory'), icon: 'none' });
      return;
    }
    if (editingId && patch) {
      const updated = await apiLedgerUpdate(editingId, patch);
      if (!updated) {
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
        return;
      }
      setEditingId(null);
      setAmount('');
      setAmountError(false);
      setPickedCategory('');
      setNote('');
      setDate('');
      // 2026-12-03：改完日期可能跨月 ⇒ 跟新增一样跳到这条账所在月份。
      // 不跳的话，用户在 12 月视图把某笔改成 11 月，保存后它就「消失」了。
      setViewMonth(updated.date.slice(0, 7));
      await reload();
      Taro.showToast({ title: t('ledger.edited'), icon: 'success' });
      return;
    }
    const created = payload ? await apiLedgerAdd(payload) : null;
    if (!created) {
      Taro.showToast({ title: t('ledger.addFailed'), icon: 'none' });
      return;
    }
    setAmount('');
    setAmountError(false);
    setNote('');
    setDate('');
    // 2026-12-03：跳到这笔账所在的月份。在历史月份视图里记账（默认日期是今天），
    // 不跳过去的话新账立刻从当前列表里「消失」，用户会以为没记上。
    setViewMonth(created.date.slice(0, 7));
    await reload();
    // 超预算即时提示：晨报卡片是「事后呈报」，这里给「当场反馈」，
    // 避免用户记完超支了却要等到第二天才知道。
    const after = await summarize(filterByRange(await apiLedgerEntries(), today, today), await apiLedgerBudget());
    if (after.overDaily) {
      Taro.showToast({ title: t('ledger.overDailyNow'), icon: 'none', duration: 2200 });
    } else {
      Taro.showToast({ title: t('ledger.added'), icon: 'success' });
    }
  }, [amount, pickedCategory, tab, today, reload, t, editingId, note, date, entries]);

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
            // 缺陷 B3：删掉最后一条时该月分片变成空，默认的空数组策略不会上推。
            // 2026-12-02（分片）：空分片由同步层的「自动强制删除」路径处理
            //   （写盘钩子把被清空的键登记进 autoForceEmptyKeys ⇒ 推空 + 推墓碑），
            //   这里仍显式推一次，保证删除**立刻**上行而不是等防抖。
            void syncNow();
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

  /** 改名 / 换图标的入口（2026-12-02）：只对自建分类开放 */
  const openRename = useCallback((c: LedgerCategory) => {
    setRenameTarget(c);
  }, []);

  const confirmRename = useCallback(
    async (value: string) => {
      if (!renameTarget) return;
      const updated = await apiLedgerUpdateCategory(renameTarget.id, { name: value });
      if (!updated) {
        Taro.showToast({
          title: value.trim() ? t('ledger.catNameDuplicate') : t('ledger.catUpdateFailed'),
          icon: 'none'
        });
        return;
      }
      setRenameTarget(null);
      setCategories(await apiLedgerCategories());
    },
    [renameTarget, t]
  );

  const pickIcon = useCallback(
    async (icon: string) => {
      if (!iconTarget) return;
      const updated = await apiLedgerUpdateCategory(iconTarget, { icon });
      setIconTarget(null);
      if (!updated) {
        Taro.showToast({ title: t('ledger.catUpdateFailed'), icon: 'none' });
        return;
      }
      setCategories(await apiLedgerCategories());
    },
    [iconTarget, t]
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
      <View className={styles.entryBlock}>
        <View className={styles.entryCard}>
          {/* 金额行（2026-12-10）：原来是裸 Input，没有货币符号、字号与正文同级（实测 14.56px/400），
              左侧还比页面正文左缘左移 4px。现在 ¥ 符号 + 放大字重数字装进同一枚字段容器。 */}
          <View className={amountError ? `${styles.amountField} ${styles.amountFieldError}` : styles.amountField}>
            <Text className={styles.amountSymbol}>¥</Text>
            <Input
              className={styles.entryInput}
              type='digit'
              value={amountValue}
              placeholder={t('ledger.amountPlaceholder')}
              focus={false}
              // step 缺省=1 ⇒ 任何小数金额在浏览器里都是 :invalid（实测 12.5/12.50 validity.valid=false）
              nativeProps={{ inputMode: 'decimal', step: '0.01' }}
              onInput={(e) => {
                setAmount(e.detail.value);
                if (amountError) setAmountError(false);
              }}
            />
          </View>
          <Button className={styles.entryCatBtn} onClick={() => setSheetOpen(true)}>
            {pickedCategory ? resolveCategory(categories, pickedCategory).name : t('ledger.pickCategory')}
          </Button>
          {editingId ? (
            <Text className={styles.editCancel} onClick={cancelEdit}>
              {t('ledger.editCancel')}
            </Text>
          ) : null}
        </View>
        {/* 2026-12-02：备注与日期入口。
            设计取舍：**默认收起** —— 首笔账仍然只要「金额+分类」两步（记账最大的失败模式
            是录入太麻烦所以没人用）；需要补记或写备注时再展开。
            编辑既有账目时**强制展开**：否则用户看不到原来的备注与日期，一保存就被清空/改成今天。 */}
        <Text className={styles.entryMoreToggle} onClick={() => setMoreOpen((v) => !v)}>
          {moreOpen || editingId ? t('ledger.moreHide') : t('ledger.more')}
        </Text>
        {moreOpen || editingId ? (
          <View className={styles.entryExtraRow}>
            <Input
              className={styles.entryNoteInput}
              value={note}
              maxlength={LEDGER_NOTE_MAX}
              placeholder={t('ledger.notePlaceholder')}
              onInput={(e) => setNote(e.detail.value)}
            />
            {/* 2026-12-03：日期从「手打 YYYY-MM-DD」换成 Picker。
                手打在移动端必错（漏零、月日颠倒），错了只得到一句「日期不合法」；
                Picker 还顺手禁掉了未来日期。 */}
            <Picker mode='date' value={date || today} end={today} onChange={(e) => setDate(String(e.detail.value))}>
              <Text className={styles.dateChip}>📅 {entryDateLabel}</Text>
            </Picker>
          </View>
        ) : null}
        {amountError ? (
          <Text className={styles.amountError}>{t('ledger.invalidAmount')}</Text>
        ) : null}
      </View>

      {/* 同步冲突提示（2026-12-02）：此前只挂「我的」页 ⇒ 记账页里出冲突，
          用户不打开「我的」就看不到（未裁决 = 该键同步暂停，本机与云端继续分叉）。
          这里挂上并**只显示记账相关的冲突**（only=['ledger']），
          免得在记账页冒出计划/购物/设置的冲突。 */}
      <SyncConflictHint only={['ledger']} />
      {/* AI 月度消费点评（2026-10-31，产品评估 §7.2 D）：自包含组件，吃当前 entries */}
      {/* AI 月度消费点评（2026-10-31）：点评跟着「正在查看的月份」走 ——
          翻到 11 月时点评的就是 11 月，否则列表是 11 月、点评在讲 12 月。 */}
      <MonthReview entries={entries} month={viewMonth} />
      {/* 导入入口（2026-11-27）：记账支持导入账单文件 + 授权数据来源。
          放在录入区之后、月度汇总之前 —— 不占首屏最上面的位置（首屏第一眼仍是"能记账"）。 */}
      <View className={styles.dataTools}>
        <Text className={styles.dataToolLink} onClick={() => Taro.navigateTo({ url: '/pages/ledgerImport/index' })}>
          {t('ledgerImport.title')}
        </Text>
      </View>
      <View className={styles.head}>
        {/* 2026-12-03：月份可往前翻。翻月与「支出」拆两行 —— 320 宽下把
            ‹ 2026-12 › 和 ¥12,345.67 塞进同一行会挤爆。 */}
        <View className={styles.monthNavRow}>
          <View className={styles.monthNav}>
            <Text className={styles.monthArrow} onClick={() => goMonth(-1)}>
              ‹
            </Text>
            <Text className={styles.monthLabel}>{viewMonth}</Text>
            <Text
              className={isThisMonth ? `${styles.monthArrow} ${styles.monthArrowOff}` : styles.monthArrow}
              onClick={() => goMonth(1)}
            >
              ›
            </Text>
          </View>
          {isThisMonth ? null : (
            <Text className={styles.backThisMonth} onClick={() => setViewMonth(thisMonth)}>
              {t('ledger.backToThisMonth')}
            </Text>
          )}
        </View>
        <View className={styles.monthRow}>
          <Text className={styles.monthLabel}>{t('ledger.monthExpense')}</Text>
          <View>
            <Text className={styles.monthAmount}>{formatMoney(monthSum.expense)}</Text>
            {monthSum.income > 0 ? (
              <Text className={styles.incomeLabel}>　{t('ledger.income')} {formatMoney(monthSum.income)}</Text>
            ) : null}
          </View>
        </View>
        <Text className={styles.monthLabel}>
          {t('ledger.lastMonth')} {formatMoney(prevSum.expense)}
        </Text>

        <View className={styles.budgetRow}>
          {/* 日预算只对「今天」有意义：翻到历史月份时隐藏，避免把今天的进度
              摆在历史月份标题下面（用户会误读成那个月的日预算）。 */}
          {isThisMonth ? (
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
          ) : null}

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

        {(isThisMonth && todaySum.overDaily) || monthSum.overMonthly ? (
          <View className={styles.overHint}>
            <Text>⚠️</Text>
            <Text>
              {isThisMonth && todaySum.overDaily && budget.daily !== undefined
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
            {/* 导出入口：照 briefing habitAdd 的 Text 文字按钮范式 ——
                flex 行里用 Button 会被 taro-button-core 默认 width:100% 挤爆布局
                （见本文件 SCSS 的 .addBtn:233-244 注释），故用 Text + onClick */}
            <Text
              className={styles.catExport}
              style={exportBusy ? { opacity: 0.5 } : undefined}
              onClick={() => void exportData()}
            >
              {t('ledger.export')}
            </Text>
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
        /**
         * ★ 2026-12-10：本月空、但其他月份有账（典型场景：导入上个月的账单）时，
         *   不能再写「还没有记账」—— 那句会让用户以为导入失败了。
         *   这里如实说明：本月没有，其他月份有多少条，上月合计在上方。
         */
        entries.length > 0 ? (
          <EmptyState
            icon='🕘'
            title={t('ledger.emptyMonth')}
            hint={t('ledger.emptyMonthHint', { n: String(entries.length) })}
          />
        ) : (
          <EmptyState icon='🧾' title={t('ledger.empty')} hint={t('ledger.emptyHint')} />
        )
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
      <Button className={styles.fab} onClick={() => void submit()}>
        {editingId ? t('ledger.editSave') : t('ledger.record')}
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
                      {/* 内置分类不可删除（data/ledger.ts removeCategory）⇒ 不给一个
                          点了必然失败的按钮；想整理分类的用户删的是自己建的分类。 */}
                      {apiLedgerIsBuiltinCategory(c.id) ? null : (
                        <View className={styles.manageActions}>
                          <Text className={styles.manageAction} onClick={() => openRename(c)}>
                            {t('ledger.renameCat')}
                          </Text>
                          <Text className={styles.manageAction} onClick={() => setIconTarget(c.id)}>
                            {t('ledger.catIcon')}
                          </Text>
                          <Text className={styles.delBtn} onClick={() => void delCat(c.id)}>
                            {t('ledger.delete')}
                          </Text>
                        </View>
                      )}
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

      {/* 分类改名（2026-12-02）：只对**自建分类**开放（内置分类名是冲突摘要的事实源）。
          说明里提醒一句：导出用 JSON 才能保留分类对应关系（CSV 按分类名匹配）。 */}
      <PromptModal
        visible={renameTarget !== null}
        title={t('ledger.renameCatTitle')}
        description={t('ledger.renameCatDesc')}
        placeholder={t('ledger.newCatPlaceholder')}
        initialValue={renameTarget ? renameTarget.name : ''}
        confirmText={t('ledger.renameCat')}
        cancelText={t('cancel')}
        onConfirm={(value) => void confirmRename(value)}
        onCancel={() => setRenameTarget(null)}
      />

      {/* 分类图标选择（2026-12-02）：自建分类的图标此前永远是默认的 📦/📥 */}
      {iconTarget ? (
        <View className={styles.mask} onClick={() => setIconTarget(null)}>
          <View className={styles.sheet} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.sheetTitle}>{t('ledger.catIconTitle')}</Text>
            <ScrollView className={styles.catGrid} scrollY>
              <View className={styles.iconGrid}>
                {CATEGORY_ICONS.map((ic) => (
                  <Text key={ic} className={styles.iconCell} onClick={() => void pickIcon(ic)}>
                    {ic}
                  </Text>
                ))}
              </View>
            </ScrollView>
          </View>
        </View>
      ) : null}
      <FlowNextSteps from='ledger' avoidFab />
    </View>
  );
}

export default LedgerPage;