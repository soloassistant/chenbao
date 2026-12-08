import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Input, ScrollView } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import classnames from 'classnames';
import EmptyState from '@/components/EmptyState';
import PromptModal from '@/components/PromptModal';
import DemoDataHint from '@/components/DemoDataHint';
import { brandVars, themeModeClass, useThemeMode, useThemeStore } from '@/store/theme';
import { useT } from '@/store/language';
import {
  getSyncPullState,
  retryPull,
  subscribeSyncPullState,
  type SyncPullState
} from '@/services/cloudSync';
import PartnerEntry, { PartnerSectionHeader } from '@/components/PartnerEntry';
import { SXM_ENTRY_URL } from '@/config/partners';
import {
  apiShoppingList,
  apiShoppingAdd,
  apiShoppingToggleBought,
  apiShoppingRemove,
  apiShoppingAddPrice,
  apiShoppingSetTargetPrice,
  apiShoppingClearTargetPrice,
  apiShoppingMarkNotified,
    apiLedgerAdd,
  apiPriceCompare,
  apiPriceScan,
  type ShoppingItem,
  type PriceCompareResult
} from '@/services/api';
import {
  evaluatePriceAlerts,
  formatAlert,
  markNotified,
  clearNotified,
  type PricedItem
} from '@/utils/price';
import { canPromptSubscribe, promptPriceAlertSubscribe } from '@/utils/subscribe';
import { PRICE_ALERT_CONFIGURED } from '@/config/subscribe';
import { openExternalPage } from '@/utils/externalLink';
import { manmanbuyHistoryUrl } from '@/utils/priceHistory';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from './index.module.scss';
  /** 记账里「购物」分类的 id（与 data/ledger.ts 的内置分类一致；方向写错会被 addEntry 拒） */
  const LEDGER_CATEGORY_SHOPPING = 'cat_shopping';


/** 记价弹窗的输入示例（格式：平台 价格） */
const PRICE_INPUT_SAMPLE = '例：京东 2599';

/**
 * 解析「平台 + 价格」。
 *
 * ★ 2026-11-29（P1-4）：改前用 `PRICE_PATTERN = /([一-龥A-Za-z]+)\s*([\d.,]+)/`
 *   取的是串里**第一组数字** ⇒ "iPhone 15 Pro 256G" 被当成「平台 iPhone / 价格 15 元」，
 *   而这个错价还会经「记一笔」**直接写进账本**（用户的钱少记/错记，页面不报错）。
 *   现在的规矩：金额必须是**串尾**的**唯一**一个数字组，
 *   串里出现**多个数字组一律拒收**（"iPhone 15 Pro 256G" ⇒ 拒收，让用户按「平台 金额」重填）。
 */
export function parsePlatformPrice(input: string): { platform: string; price: number } | null {
  const text = String(input || '').trim();
  if (!text) return null;
  const groups = text.match(/\d+(?:[.,]\d+)*/g) || [];
  if (groups.length !== 1) return null; // 多数字组一律拒收
  const num = groups[0];
  const at = text.indexOf(num);
  // 平台名里不该带货币符号（'¥2599' 不是平台+金额 ⇒ 拒收，让用户按「平台 金额」重填）
  const head = text.slice(0, at).trim().replace(/^[¥￥元块\s]+/, '').trim();
  const tail = text.slice(at + num.length).trim();
  if (!head) return null; // 强制「平台 金额」两段式
  if (!/^[¥￥元块]*$/.test(tail)) return null; // 价格必须是串尾
  const price = parsePriceNumber(num);
  if (price == null) return null;
  return { platform: head, price };
}

/** 金额串 → 数字（允许千分位；「1,23」这种欧洲写法不认 ⇒ 别把 1.23 读成 123） */
function parsePriceNumber(raw: string): number | null {
  const text = String(raw || '').replace(/[¥￥元块\s]/g, '');
  if (!text) return null;
  const parts = text.split(',');
  if (parts.length > 1 && !parts.slice(1).every((p) => p.length === 3)) return null;
  const digits = parts.join('');
  if (!/^\d+(\.\d{1,2})?$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 解析「实际成交价」（记一笔用）：只要金额，平台可选（写了平台就一并记进备注）。
 *
 * ★ 2026-11-29（P1-3/P1-4）：改前「记一笔」直接取**比价记录里的最低价**当成交价
 *   ⇒ 用户按贵的那家买时账本少记，备注还写着最低价那家的平台。
 *   现在：**一律问用户实际成交价**，绝不默认取最低价。
 */
export function parsePaidPrice(input: string): { price: number; platform: string } | null {
  const text = String(input || '').trim();
  if (!text) return null;
  const withPlatform = parsePlatformPrice(text);
  if (withPlatform) return { price: withPlatform.price, platform: withPlatform.platform };
  const price = parsePriceNumber(text);
  if (price == null) return null;
  return { price, platform: '' };
}
/** 降价提醒 toast 停留时长（ms） */
const ALERT_TOAST_MS = 3000;

/** 省心买已在小程序端原生重做，入口改为页面内跳转；H5 端保持"浏览器打开网页版"不变 */
const isH5 = process.env.TARO_ENV === 'h5';
const SXM_NATIVE_PATH = '/pages/sxm/index';

/** 结果区条目（P-03：isAd 区分 AI 推荐与推广内容，两者不得混排在同一张卡片内） */
interface ResultEntry {
  id: string;
  title: string;
  desc: string;
  isAd: boolean;
}

/**
 * 结果区内容源：当前版本无广告位，维持「无广告」状态（空数组）；
 * 接入推广时在此追加 isAd: true 的条目，页面会自动以「广告」区块独立渲染。
 */
const RESULT_ENTRIES: ResultEntry[] = [];

/** 购物清单 → 比价最小字段集（交给 utils/price.ts 做纯逻辑比对） */
function toPricedItem(item: ShoppingItem): PricedItem {
  return {
    id: item.id,
    name: item.name,
    targetPrice: item.targetPrice,
    prices: item.prices,
    lastNotifiedPrice: item.lastNotifiedPrice
  };
}

function ShoppingPage() {
  const t = useT();
  const { theme } = useThemeStore();
  // 暗色下必须把 resolved 传进 brandVars，否则 --brand-soft 仍是浅色 theme.soft，
  // 页面顶部渐变会留一条浅色带（2026-11-24 暗色门禁实测）。
  const { resolved } = useThemeMode();
  const [list, setList] = useState<ShoppingItem[]>([]);
  /** 加载失败态（2026-10-24 审计）：与「真空清单」区分 —— 原来 load 失败只 console.error，
   *  list 保持 []，页面渲染「购物清单还是空的」，把「拉取失败」伪装成「真的没数据」。 */
  const [loadFailed, setLoadFailed] = useState(false);
  /**
   * 2026-12-07（新增并入）：云端拉取状态。
   * 首屏的 list=[] 既可能是「还没拉完」也可能是「拉取失败」——两种都不是真空。
   * 只有 pull 已有结论且成功时，才允许出「购物清单还是空的」。
   */
  const [pull, setPull] = useState<SyncPullState>(() => getSyncPullState());
  useEffect(() => subscribeSyncPullState(setPull), []);
  const [name, setName] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  /** 2026-12-07 B5：添加忙态。连点两次不能写两条同名商品。 */
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);
  /**
   * AI 结构化比价（P-01 · 免 key 数据源）。
   * comparedLink 记录**发起比价时的输入**：用户比完再改输入框时，「查历史价」仍锚定
   * 卡片里那件商品，而不是跳到新输入的商品（两者混用会给出错误的历史价）。
   */
  const [compareQuery, setCompareQuery] = useState('');
  const [comparedLink, setComparedLink] = useState('');
  const [comparing, setComparing] = useState(false);
  /** 截图比价：视觉模型读用户主动提供的商品页截图（不登录平台、不抓接口） */
  const [scanning, setScanning] = useState(false);
  const [compareResult, setCompareResult] = useState<PriceCompareResult | null>(null);
  /** 输入弹窗：add = 记一条比价，target = 改心理价位 */
  const [priceDialog, setPriceDialog] = useState<
    { kind: 'add'; item: ShoppingItem } | { kind: 'target'; item: ShoppingItem } | { kind: 'expense'; item: ShoppingItem } | null
  >(null);

  /** 弹窗标题 / 占位按 kind 分流（add=记价格 / target=心理价位 / expense=记一笔的金额） */
  const dialogTitle =
    priceDialog?.kind === 'add'
      ? `给「${priceDialog.item.name}」记价格`
      : priceDialog?.kind === 'expense'
        ? t('shopping.recordExpenseAmountTitle', { name: priceDialog.item.name })
        : t('shopping.targetSet');
  const dialogPlaceholder =
    priceDialog?.kind === 'add'
      ? PRICE_INPUT_SAMPLE
      : priceDialog?.kind === 'expense'
        ? t('shopping.recordExpenseAmountPlaceholder')
        : t('shopping.targetPlaceholder');

  // 真机走云函数（云端按 openid），H5 走本地 mock storage，保证两端读到的是同一份清单
  const load = useCallback(async () => {
    try {
      const data = await apiShoppingList();
      setList(data || []);
      setLoadFailed(false);
    } catch (err) {
      console.error('[ShoppingPage] load failed:', err);
      // 不静默失败（铁律）：失败时置位 + toast，空态文案据此改为「加载失败」而不是「还是空的」
      setLoadFailed(true);
      Taro.showToast({ title: t('common.loadFailed'), icon: 'none' });
    }
  }, [t]);

  // 加载清单：首次挂载 + 每次切回本页（useDidShow 首次也会触发）时刷新，
  // 保证 AI 往清单加过商品后回来能看到最新数据
  useDidShow(() => {
    load();
  });

  /**
   * 时机① 手动更新价格后的即时比对（P-01）：命中则弹降价提醒并记录已提醒价，
   * 未命中返回 false，调用方继续走原来的「已记录比价」提示。
   *
   * ⚠️ 2026-12-01：命中后除了写本地 storage，还必须把「已提醒价」**回写到服务端清单**。
   * 改前只写本地 ⇒ 服务端 lastNotifiedPrice 恒空 ⇒ 次日晨报（云端 collectPriceAlerts）
   * 对同一价位又提醒一次，用户被重复打扰；且重新记同一价时购物页也再次弹提醒。
   * 回写失败**不打断提醒**（提醒本身已发生），但必须留痕，不静默吞掉。
   */
  const runPriceCheck = useCallback((item: ShoppingItem): boolean => {
    const alerts = evaluatePriceAlerts([toPricedItem(item)]);
    if (alerts.length === 0) return false;
    alerts.forEach((alert) => markNotified(alert.itemId, alert.price));
    setList((prev) =>
      prev.map((it) => {
        const hit = alerts.find((alert) => alert.itemId === it.id);
        return hit ? { ...it, lastNotifiedPrice: hit.price } : it;
      })
    );
    Taro.showToast({ title: formatAlert(alerts[0], t), icon: 'none', duration: ALERT_TOAST_MS });
    // 去重状态落服务端（失败不阻断提醒，但要留痕）
    void Promise.all(
      alerts.map((alert) =>
        apiShoppingMarkNotified(alert.itemId, alert.price).catch((err) => {
          console.error('[ShoppingPage] markNotified failed:', err);
          return null;
        })
      )
    );
    return true;
  }, [t]);

  const addItem = async () => {
    if (addingRef.current) return;
    const n = name.trim();
    if (!n) return;
    const p = Number(targetPrice.replace(/[^\d.]/g, ''));
    addingRef.current = true;
    setAdding(true);
    try {
      const added = await apiShoppingAdd({
        name: n,
        targetPrice: Number.isFinite(p) && p > 0 ? p : undefined
      });
      if (added) {
        setList((prev) => [added, ...prev]);
        setName('');
        setTargetPrice('');
        Taro.showToast({ title: t('shopping.added'), icon: 'success' });
      } else {
        // 不静默失败：apiShoppingAdd 返回 null（云端不可用/写入失败）时用户必须看见
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      }
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  };

  const toggleBought = async (id: string) => {
    const res = await apiShoppingToggleBought(id);
    if (res) {
      setList((prev) => prev.map((it) => (it.id === id ? { ...it, bought: res.bought } : it)));
    } else {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
    }
  };

  const removeItem = (id: string) => {
    Taro.showModal({
      title: t('shopping.deleteTitle'),
      content: t('shopping.deleteBody'),
      confirmText: t('shopping.deleteConfirm'),
      cancelText: t('shopping.deleteCancel'),
      confirmColor: '#ee5a29',
      success: async (res) => {
        if (res.confirm) {
          const done = await apiShoppingRemove(id);
          if (done) {
            setList((prev) => prev.filter((it) => it.id !== id));
          } else {
            // 2026-12-07（新增并入 · A3）：删除失败必须提示，不能点完什么都不发生
            Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
          }
        }
      }
    });
  };

  /** 记多平台价格（手动比价记录，对应 PRD F23 兜底形态）；记完立即比对心理价位 */
  const addPrice = (id: string) => {
    const item = list.find((it) => it.id === id);
    if (!item) return;
    // 用页内 PromptModal 而不是 showModal editable：后者在 H5 上不返回 content，
    // 输入永远被当成空串丢弃（详见 components/PromptModal 顶部说明）
    setPriceDialog({ kind: 'add', item });
  };

  /** 设置 / 修改心理价位（P-01：数字输入，单位元，可随时修改） */
  const editTargetPrice = (item: ShoppingItem) => {
    setPriceDialog({ kind: 'target', item });
  };

  /**
   * 记一笔到账本（2026-11-27 引入；2026-11-29 P1-3 改口径）。
   *
   * ★ 改前行为：金额口径 = **各平台比价记录里的最低价**（`Math.min(...prices)`）
   *   ⇒ 用户按贵的那家买时，账本少记一截，备注还写着最低价那家的平台（备注也写错）；
   *   而且这个错价没有任何提示，页面不报错。
   *   现在：**一律问用户「实际成交价」**（比价记录只是参考，绝不默认取最低价）。
   *
   * 为什么**不自动**入账：购物清单是"想买"，账本是"已花" ⇒ 自动混用会污染月度统计。
   * 所以是**显式一键**，且只在已买的条目上出现。
   */
  const recordExpense = (item: ShoppingItem) => {
    // 无论有没有比价记录，都问用户实际成交价（绝不替他决定花了多少）
    setPriceDialog({ kind: 'expense', item });
  };

  /** 写入账本：分类固定「购物」、方向支出、备注带商品名（平台是用户自己填的，不再猜最低价那家） */
  const writeExpense = async (item: ShoppingItem, amount: number, platform?: string) => {
    const note = platform ? `${item.name}（${platform}）` : item.name;
    const entry = await apiLedgerAdd({
      amount,
      kind: 'expense',
      categoryId: LEDGER_CATEGORY_SHOPPING,
      note
    });
    if (!entry) {
      Taro.showToast({ title: t('shopping.recordExpenseFail'), icon: 'none' });
      return;
    }
    Taro.showToast({ title: t('shopping.recordExpenseDone', { price: String(amount) }), icon: 'success' });
  };

  /**
   * 申请降价提醒模板的订阅授权（仅小程序端；H5 没有订阅消息通道）。
   * 不抛错、不打断主流程：授权只是让提醒多一条推送通道，拿不到也不影响晨报内展示。
   */
  const requestPriceAlertAuth = async () => {
    try {
      if (process.env.TARO_ENV !== 'weapp') return;
      if (!PRICE_ALERT_CONFIGURED) return;
      // 只在用户还没给过终态时自动弹；用户拒绝过就不再打扰（手动入口可 force 重来）
      if (!canPromptSubscribe('priceAlert')) return;
      await promptPriceAlertSubscribe();
    } catch (err) {
      console.warn('[ShoppingPage] price alert subscribe failed:', err);
    }
  };

  /**
   * 结构化比价（P-01 · 免 key）：走 chat 云函数 action='compare'，价格来自联网检索。
   * 失败/无结果一律如实提示，绝不把「没查到」画成「查到了」。
   * ⚠️ H5 端 chat 不在 RPC 白名单，面板整块替换为诚实说明（见下方 isH5 分支），不会走到这里。
   */
  const runCompare = async () => {
    const q = compareQuery.trim();
    if (!q) {
      Taro.showToast({ title: t('shopping.compareEmpty'), icon: 'none' });
      return;
    }
    if (comparing) return;
    setComparing(true);
    try {
      const res = await apiPriceCompare(q);
      if (!res) {
        Taro.showToast({ title: t('shopping.compareFail'), icon: 'none' });
        return;
      }
      setCompareResult(res);
      setComparedLink(/^https?:\/\//i.test(q) ? q : '');
    } catch (err) {
      console.error('[ShoppingPage] price compare failed:', err);
      Taro.showToast({ title: t('shopping.compareFail'), icon: 'none' });
    } finally {
      setComparing(false);
    }
  };

  /**
   * 截图比价（key 走不通后的替代路径）：用户选商品页截图 → 视觉模型只读截图里可见的价格。
   * 不做任何平台登录/抓取；读不到价格就如实提示，不编造。
   */
  const runPriceScan = () => {
    if (scanning || comparing) return;
    Taro.chooseMedia({
      count: 3,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const images: string[] = [];
        for (const f of res.tempFiles || []) {
          try {
            const b64 = String(Taro.getFileSystemManager().readFileSync(f.tempFilePath, 'base64') || '');
            if (b64.length > 100) images.push(b64);
          } catch (err) {
            console.warn('[ShoppingPage] read screenshot failed:', err);
          }
        }
        if (images.length === 0) {
          Taro.showToast({ title: t('shopping.compareShotFail'), icon: 'none' });
          return;
        }
        setScanning(true);
        try {
          const r = await apiPriceScan(images);
          const price = r && r.price;
          if (!price) {
            Taro.showToast({ title: t('shopping.compareShotFail'), icon: 'none' });
            return;
          }
          setCompareResult({ title: price.title, rows: price.rows, reply: price.reply, sourceCount: 0 });
          // 截图没有商品链接 ⇒ 历史价入口应置灰（不能拿上一次的链接去查）
          setComparedLink('');
        } catch (err) {
          console.error('[ShoppingPage] price scan failed:', err);
          Taro.showToast({ title: t('shopping.compareShotFail'), icon: 'none' });
        } finally {
          setScanning(false);
        }
      },
      fail: (err) => console.info('[ShoppingPage] chooseMedia cancelled:', err && err.errMsg)
    });
  };

  /**
   * 打开外部链接并如实反馈结果（与 sxm / library 同一范式）：
   * H5 新标签已开就不打扰；小程序只能复制，必须提示「去浏览器打开」，不能点了没反应。
   */
  const deliverExternal = async (url: string) => {
    const result = await openExternalPage(url);
    if (result === 'opened') return;
    Taro.showToast({
      title: result === 'copied' ? t('sxm.copyHint') : t('library.linkFailed'),
      icon: 'none',
      duration: 2200
    });
  };

  /**
   * 把比价卡的平台价写进购物清单（接上已有的心理价位 → 晨报降价提醒闭环）。
   * 同名条目复用，不重复建条目；同平台同价格已记过就跳过（云端 addPrice 不去重）。
   */
  const addCompareToList = async () => {
    if (!compareResult || compareResult.rows.length === 0) return;
    const itemName = (compareResult.title || compareQuery).trim();
    if (!itemName) return;

    const existing = list.find((it) => it.name.trim() === itemName);
    const known = existing ? existing.prices : [];
    const rows = compareResult.rows.filter(
      (row) => !known.some((p) => p.platform === row.platform && p.price === row.price)
    );
    if (rows.length === 0) {
      Taro.showToast({ title: t('shopping.priceSaved'), icon: 'none' });
      return;
    }

    let item = existing;
    if (!item) {
      const added = await apiShoppingAdd({ name: itemName });
      if (!added) {
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
        return;
      }
      item = added;
      setList((prev) => [added, ...prev]);
    }

    const itemId = item.id;
    let latest = item.prices;
    for (const row of rows) {
      const done = await apiShoppingAddPrice(itemId, row.platform, row.price);
      if (!done) {
        // 部分写入也绝不能装作全部成功：提示失败并重新拉取，让用户看到真实清单
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
        void load();
        return;
      }
      latest = done.prices;
    }

    setList((prev) => prev.map((it) => (it.id === itemId ? { ...it, prices: latest } : it)));
    // 与手动记价同一口径：写入后立即比对心理价位（命中则直接弹降价提醒）
    if (!runPriceCheck({ ...item, prices: latest })) {
      Taro.showToast({ title: t('shopping.added'), icon: 'success' });
    }
  };

  /** PromptModal 确认：按打开时的 kind 分流到原有两个写入路径 */
  const submitPriceDialog = async (raw: string) => {
    if (!priceDialog) return;
    const { kind, item } = priceDialog;
    const input = raw.trim();

    if (kind === 'expense') {
      // 实际成交价：用户自己填（可以带平台「京东 2599」，也可以只填金额）
      const parsed = parsePaidPrice(input);
      if (!parsed) {
        Taro.showToast({ title: t('shopping.invalidPrice'), icon: 'none' });
        return;
      }
      await writeExpense(item, parsed.price, parsed.platform);
      setPriceDialog(null);
      return;
    }

    if (kind === 'add') {
      const parsed = parsePlatformPrice(input);
      // 空输入与格式不合都必须给用户看见提示：旧实现 `if (!input) return` 在 H5 上
      // 因为拿不到 content 而静默失败，用户点了确认却什么都没发生
      if (!parsed) {
        Taro.showToast({ title: t('shopping.priceFormat'), icon: 'none' });
        return;
      }
      const done = await apiShoppingAddPrice(item.id, parsed.platform, parsed.price);
      if (!done) {
        Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
        return;
      }
      const next: ShoppingItem = { ...item, prices: done.prices };
      setList((prev) => prev.map((it) => (it.id === item.id ? { ...it, prices: done.prices } : it)));
      if (!runPriceCheck(next)) {
        Taro.showToast({ title: t('shopping.priceSaved'), icon: 'success' });
      }
      setPriceDialog(null);
      return;
    }

    // 心理价位沿用原来的宽松数字清洗，但空串/非法值不再静默 return
    const price = Number(input.replace(/[^\d.]/g, ''));
    if (!input || !Number.isFinite(price) || price <= 0) {
      Taro.showToast({ title: t('shopping.invalidPrice'), icon: 'none' });
      return;
    }
    const done = await apiShoppingSetTargetPrice(item.id, price);
    if (!done) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    const next: ShoppingItem = { ...item, targetPrice: done.targetPrice };
    setList((prev) => prev.map((it) => (it.id === item.id ? { ...it, targetPrice: done.targetPrice } : it)));
    runPriceCheck(next);
    setPriceDialog(null);
    // P-01：设了心理价位 = 用户想要「到价提醒」⇒ 在这里为**降价提醒模板**申请订阅授权。
    // ⚠️ 必须与晨报模板分开申请：微信一次性订阅逐模板授权，晨报模板的授权对降价提醒无效
    //   （此前只在晨报页申请晨报模板 ⇒ 云端 pushPriceAlert 必然 43101，推送形同虚设）。
    // 失败/拒绝都不阻断：心理价位已保存，提醒仍会出现在晨报里（P-01 的降级形态）。
    void requestPriceAlertAuth();
  };

  /** 清除心理价位（P-01）：同时清掉该商品的已提醒价，避免残留去重记录 */
  const clearTargetPrice = async (item: ShoppingItem) => {
    const done = await apiShoppingClearTargetPrice(item.id);
    if (!done) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    clearNotified(item.id);
    setList((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, targetPrice: undefined, lastNotifiedPrice: undefined } : it))
    );
  };

  const summary = useMemo(() => {
    const total = list.length;
    const bought = list.filter((it) => it.bought).length;
    return { total, bought };
  }, [list]);

  /** 比价卡里的最低价（只用于打「最低」标，不参与任何记账口径 —— 成交价永远问用户） */
  const compareLowest = useMemo(() => {
    if (!compareResult || compareResult.rows.length === 0) return null;
    return Math.min(...compareResult.rows.map((row) => row.price));
  }, [compareResult]);

  /** 历史价跳转地址：只认发起比价时的商品链接（改输入框不影响已出的卡片） */
  const compareHistoryUrl = manmanbuyHistoryUrl(comparedLink);

  // P-03：推广内容与 AI 推荐分离，只取 isAd 的条目进广告区块
  const adEntries = RESULT_ENTRIES.filter((entry) => entry.isAd);

  const bestPrice = (prices: { price: number }[]) =>
    prices.length ? `￥${Math.min(...prices.map((p) => p.price)).toLocaleString()}` : null;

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

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      <View className={styles.backButton} onClick={handleBack}>
        <Text className={styles.backIcon}>‹</Text>
        <Text className={styles.backText}>{t('common.back')}</Text>
      </View>
      {/* 云端不可用、已回退本地/演示实现时如实提示（诚实性，来源 briefing.degraded） */}
      {/* 2026-10-30：去掉 'shopping' —— 它在 cloud.ts 的 REAL_LOCAL_ACTIONS 里
          （H5 回退读写的是**真实本地**购物清单，不是演示数据）⇒ 永不登记降级。 */}
      <DemoDataHint actions={['createOrder']} />
      <View className={styles.addBar}>
        <Input
          className={styles.nameInput}
          value={name}
          placeholder={t('shopping.addPlaceholder')}
          onInput={(e) => setName(e.detail.value)}
          confirmType='done'
          onConfirm={addItem}
        />
        <Input
          className={styles.priceInput}
          value={targetPrice}
          placeholder={t('shopping.targetPlaceholder')}
          type='digit'
          onInput={(e) => setTargetPrice(e.detail.value)}
        />
        <View
          className={styles.addBtn}
          style={adding ? { opacity: 0.6 } : undefined}
          onClick={adding ? undefined : addItem}
        >
          {adding ? t('common.adding') : t('shopping.add')}
        </View>
      </View>

      <View className={styles.summaryBar}>
        <Text className={styles.summaryText}>
          {t('shopping.summaryCount', { total: summary.total, bought: summary.bought })}
        </Text>
        <Text className={styles.summaryHint}>{t('shopping.summaryHint')}</Text>
      </View>

      <ScrollView scrollY className={styles.list}>
        {/* AI 结构化比价（P-01 · 免 key）：价格来自联网检索，检索不到就明说，绝不填假数字 */}
        <View className={styles.compareCard}>
          <View className={styles.compareHead}>
            <Text className={styles.compareTitle}>{t('shopping.compareTitle')}</Text>
            <Text className={styles.compareHint}>{t('shopping.compareHint')}</Text>
          </View>

          {isH5 ? (
            <Text className={styles.compareNoteText}>{t('shopping.compareH5')}</Text>
          ) : (
            <>
              <View className={styles.compareBar}>
              <Input
                className={styles.compareInput}
                value={compareQuery}
                placeholder={t('shopping.comparePlaceholder')}
                onInput={(e) => setCompareQuery(e.detail.value)}
                confirmType='search'
                onConfirm={() => void runCompare()}
              />
              <View className={styles.compareBtn} onClick={() => void runCompare()}>
                <Text className={styles.compareBtnText}>
                  {comparing ? t('shopping.compareLoading') : t('shopping.compareBtn')}
                </Text>
              </View>
              </View>
              <View className={styles.compareShotBtn} onClick={runPriceScan}>
                <Text className={styles.compareShotText}>
                  {scanning ? t('shopping.compareShotLoading') : t('shopping.compareShotBtn')}
                </Text>
              </View>
            </>
          )}

          {!isH5 && compareResult ? (
            compareResult.rows.length > 0 ? (
              <View className={styles.compareResult}>
                {compareResult.title ? <Text className={styles.compareResultTitle}>{compareResult.title}</Text> : null}
                {compareResult.rows.map((row, i) => (
                  <View key={`${row.platform}-${i}`} className={styles.compareRow}>
                    <View className={styles.compareRowMain}>
                      <Text className={styles.comparePlatform}>{row.platform}</Text>
                      {row.note ? <Text className={styles.compareRowNote}>{row.note}</Text> : null}
                    </View>
                    <View className={styles.compareRowRight}>
                      <Text className={styles.comparePrice}>￥{row.price.toLocaleString()}</Text>
                      {compareLowest === row.price ? (
                        <Text className={styles.compareLowest}>{t('shopping.compareLowest')}</Text>
                      ) : null}
                      {row.source ? (
                        <Text
                          className={styles.compareSource}
                          onClick={() => {
                            if (row.source) void deliverExternal(row.source);
                          }}
                        >
                          {t('library.blockSource')}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                ))}
                {compareResult.reply ? <Text className={styles.compareReply}>{compareResult.reply}</Text> : null}
                {/* key 走不通（拿不到平台官方实时价）⇒ 必须写清这是检索价，不让用户误当下单价 */}
                <Text className={styles.compareSourceNote}>{t('shopping.compareSourceNote')}</Text>
                <View className={styles.compareActions}>
                  <View className={styles.compareAction} onClick={() => void addCompareToList()}>
                    {t('shopping.compareAdd')}
                  </View>
                  <View
                    className={compareHistoryUrl ? styles.compareAction : styles.compareActionDisabled}
                    onClick={() => {
                      if (!compareHistoryUrl) {
                        Taro.showToast({ title: t('shopping.compareHistoryNeedLink'), icon: 'none' });
                        return;
                      }
                      void deliverExternal(compareHistoryUrl);
                    }}
                  >
                    {t('shopping.compareHistory')}
                  </View>
                </View>
              </View>
            ) : (
              // rows 为空 = 诚实降级：只显示云函数给的说明，不留一张空价格表
              <Text className={styles.compareReply}>{compareResult.reply}</Text>
            )
          ) : null}
        </View>

        {list.length === 0 ? (
          // 三态顺序不能反：加载中 → 失败（可重试）→ 真空。
          // 2026-12-07 新增并入：断云时 callFunction 静默回退本地空数组，
          // 若不看 pull 状态，这一屏就是「购物清单还是空的」（用户以为数据被清空）。
          !pull.settled ? (    // 只认首轮：后续轮询不把空清单闪成加载态
            <EmptyState icon='⏳' title={t('shopping.syncingTitle')} hint={t('shopping.syncingHint')} />
          ) : loadFailed || pull.status === 'failed' ? (
            // 加载失败 ≠ 空清单：文案必须说清是「没读到」而不是「没有」，否则用户
            // 会以为自己清单被清空了（2026-10-24 审计，铁律「不静默失败」）
            <EmptyState
              icon='⚠️'
              title={t('shopping.loadFailTitle')}
              hint={t('shopping.loadFailHint')}
              action={t('common.retry')}
              onAction={() => {
                void retryPull().then(() => load());
              }}
            />
          ) : (
            <EmptyState icon='🛒' title={t('shopping.emptyTitle')} hint={t('shopping.emptyHint')} />
          )
        ) : (
          list.map((item) => {
            const cheapest = bestPrice(item.prices);
            return (
              <View key={item.id} className={styles.card}>
                <View className={styles.cardMain} onClick={() => addPrice(item.id)}>
                  <View className={styles.head}>
                    <Text className={item.bought ? styles.nameDone : styles.name}>{item.name}</Text>
                    {item.prices.length > 0 && cheapest ? (
                      <Text className={styles.cheapest}>{t('shopping.lowestRecorded', { price: cheapest })}</Text>
                    ) : null}
                  </View>
                  {item.prices.length > 0 ? (
                    <View className={styles.priceRow}>
                      {item.prices.map((p, i) => (
                        <Text key={i} className={styles.priceTag}>
                          {p.platform} ￥{p.price}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  <Text className={styles.hint}>{t('shopping.hint')}</Text>
                </View>

                {/* 心理价位：可设 / 可改 / 可清除 */}
                <View className={styles.targetRow}>
                  <Text className={styles.target}>{t('shopping.targetSet')}</Text>
                  <View className={styles.targetValue} onClick={() => editTargetPrice(item)}>
                    {item.targetPrice ? `￥${item.targetPrice.toLocaleString()}` : t('shopping.targetPlaceholder')}
                  </View>
                  {item.targetPrice ? (
                    <View className={styles.targetClearBtn} onClick={() => clearTargetPrice(item)}>
                      {t('shopping.targetClear')}
                    </View>
                  ) : null}
                </View>

                <View className={styles.actions}>
                  <View className={styles.actionBtn} onClick={() => toggleBought(item.id)}>
                    {item.bought ? t('shopping.unbought') : t('shopping.bought')}
                  </View>
                  {/* 已买 ⇒ 可以记一笔到账本（2026-11-27：把"省钱"与"记账"接起来）。
                      只在**已买**时出现：清单是"想买"，账本是"已花" ⇒ 自动入账会污染账目，
                      所以做成**显式一键**，由用户决定。 */}
                  {item.bought ? (
                    <View className={styles.actionBtn} onClick={() => recordExpense(item)}>
                      {t('shopping.recordExpense')}
                    </View>
                  ) : null}
                  <View className={styles.removeBtn} onClick={() => removeItem(item.id)}>
                    {t('shopping.removeShort')}
                  </View>
                </View>
              </View>
            );
          })
        )}

        {/* 关联产品入口：省心买是独立产品。H5 端它挂在同源子页 /sxm/，点开在浏览器打开；
            小程序端已**原生重做**（pages/sxm/index，见阶段 B 第一期），改为页面内跳转，
            不再让用户"复制链接再自己开浏览器"。
            放在推广区块**之前**，避免把「广告」标签挤到页面中部、破坏 P-03 的"推广只在末尾"约定。 */}
        <View className={styles.partnerBlock}>
          <PartnerSectionHeader />
          <PartnerEntry
            icon='🛒'
            title={t('partner.sxmTitle')}
            desc={t('partner.sxmDesc')}
            url={SXM_ENTRY_URL}
            onTap={isH5 ? undefined : () => Taro.navigateTo({ url: SXM_NATIVE_PATH })}
            actionText={isH5 ? undefined : t('partner.sxmOpen')}
          />
        </View>

        {/* P-03：推广区块独立渲染 —— 分割线 + ≥16px 间隔 + 顶部「广告」灰底标签，不与推荐混排 */}
        {adEntries.length > 0 ? (
          <View className={styles.adSection}>
            <Text className={styles.adDividerText}>{t('library.adDivider')}</Text>
            <View className={styles.adBlock}>
              <View className={styles.adLabelRow}>
                <Text className={styles.adLabel}>{t('library.adLabel')}</Text>
              </View>
              {adEntries.map((ad) => (
                <View key={ad.id} className={styles.adCard}>
                  <Text className={styles.adTitle}>{ad.title}</Text>
                  <Text className={styles.adDesc}>{ad.desc}</Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}
      </ScrollView>

      <PromptModal
        visible={priceDialog !== null}
        title={dialogTitle}
        placeholder={dialogPlaceholder}
        initialValue={
          priceDialog?.kind === 'target' && priceDialog.item.targetPrice ? String(priceDialog.item.targetPrice) : ''
        }
        confirmText={t('common.save')}
        cancelText={t('cancel')}
        onConfirm={(value) => void submitPriceDialog(value)}
        onCancel={() => setPriceDialog(null)}
      />
      <FlowNextSteps from='shopping' />
    </View>
  );
}

export default ShoppingPage;
