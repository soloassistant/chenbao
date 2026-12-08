import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getAiQuota, type AiQuota } from '@/services/aiQuota';
import { View, Text, Button, Switch, Input, ScrollView } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import classnames from 'classnames';
import { useUserStore } from '@/store/user';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { useT, useLanguageStore, dict } from '@/store/language';
import type { LangKey } from '@/store/language';
import { apiCreateOrder, apiSubmitFeedback, type CreateOrderPayload } from '@/services/api';
import { ordersListOwn, type CloudOrder } from '@/services/cloudOrders';
import { recordPaidOrder, recordPromoOrder, startTrial } from '@/services/subscription';
import { getSession } from '@/services/cloudAuth';
import { refreshEntitlement } from '@/services/entitlement';
import { getPayChannel, getChannelAuth, invokePayment } from '@/services/pay';
import type { PayChannel, PayOrder } from '@/types';
import { disabledAttr } from '@/utils/buttonDisabled';
import { dayKey } from '@/utils/date';
import { copyKeyOf, resolveRenewal, shouldRemind } from '@/utils/renewal';
import type { RenewalCopyKey } from '@/utils/renewal';
import { markPromoUsed, redeemPromo } from '@/utils/promo';
import {
  EARLYBIRD_PRICE,
  formatPrice,
  listInboxNotices,
  lockPrice,
  markNoticeRead,
  readLockedPrice
} from '@/utils/subscription';
import type { LockedPriceInfo, PriceChangeNotice } from '@/utils/subscription';
import { TERMS_TEXT, PRIVACY_TEXT } from '@/data/legal';
import { FEATURES } from '@/utils/featureUsage';
import type { FeatureKey, UsageSummary } from '@/utils/featureUsage';
import { readUsageSummary } from '@/utils/usageLog';
import { clearReadStreak, getReadFreezeCards, getReadStreak } from '@/utils/readStreak';
import { claimH5Order, createH5Order, queryH5Order, readReturnedOrderId, redirectToPayUrl } from '@/services/h5Pay';
import SubPageHeader from '@/components/SubPageHeader';
import { useEscapeKey } from '@/hooks/useHotkeys';
import { lockBackgroundScroll } from '@/utils/scrollRestore';
import FlowNextSteps from '@/components/FlowNextSteps';
import styles from '../mine/index.module.scss';

/**
 * 会员中心（2026-10-26 从「我的」页拆出）。
 *
 * 为什么单独成页：原「我的」页里订阅卡独占 526px（390×844 视口下整整 62% 屏），
 * 且排在第三位 —— 用户为了找「我买了什么、还剩多少」要在一张收银台前滚动。
 * 拆出后「我的」页回到「我是谁 + 我能用什么」的身份页，购买/账单/额度按需进入。
 *
 * 界线（和「我的」页的分工）：
 *   · 这里 = 交易与计量：方案、支付、续费提醒、账单、额度、功能记账、连续阅读；
 *   · 「我的」页 = 身份与偏好：头像、昵称、工具宫格、通知、偏好设置入口、合规。
 *
 * ⚠️ 支付链路（handleSubscribe）是**整段搬来**的，没有重写：
 *    锁价必须在 `payRes.success` 分支内、对账兜底定时器必须在卸载时清理，
 *    这两条都是踩过坑的约束（见下方各处注释），拆页时不许"顺手简化"。
 */

/** 危险操作确认按钮统一色值（设计文档第六章 B） */
const DANGER_COLOR = '#E85D2A';

/* ---------------- 续费提醒偏好（本机偏好，刻意不进 cloudSync） ---------------- */
const RENEW_REMIND_KEY = 'mb_renew_remind';
const RENEW_REMIND_DAY_KEY = 'mb_renew_remind_day';

function readRenewRemindPref(): boolean {
  try {
    const v = Taro.getStorageSync(RENEW_REMIND_KEY);
    return v === '' || v === undefined || v === null ? true : !!v;
  } catch {
    return true;
  }
}
function writeRenewRemindPref(on: boolean): void {
  try {
    Taro.setStorageSync(RENEW_REMIND_KEY, on);
  } catch (err) {
    console.warn('[MembershipPage] save renew remind pref failed:', err);
  }
}
function readRenewRemindDay(): string {
  try {
    return String(Taro.getStorageSync(RENEW_REMIND_DAY_KEY) || '');
  } catch {
    return '';
  }
}
function writeRenewRemindDay(day: string): void {
  try {
    Taro.setStorageSync(RENEW_REMIND_DAY_KEY, day);
  } catch (err) {
    console.warn('[MembershipPage] save renew remind day failed:', err);
  }
}

const PLAN_LIST: Array<{ id: PayOrder['planId']; label: string }> = [
  { id: 'earlybird_monthly', label: '早鸟月付' },
  { id: 'monthly', label: '月付' },
  { id: 'yearly', label: '年付' }
];

/** 存储值保持中文，展示时按当前语言翻译 */
const PLAN_LABEL_KEY: Record<string, LangKey> = {
  earlybird_monthly: 'mine.planEarlyBird',
  monthly: 'mine.planMonthly',
  yearly: 'mine.planYearly'
};

const RENEW_STATUS_KEY: Record<RenewalCopyKey, LangKey> = {
  statusNone: 'mine.renewStatusNone',
  statusActive: 'mine.renewStatusActive',
  statusExpiring: 'mine.renewStatusExpiring',
  statusToday: 'mine.renewStatusToday',
  statusExpired: 'mine.renewStatusExpired'
};

/** 通道图标：键是库里存的通道名。未知通道用通用图标兜底，不猜也不崩。 */
const CHANNEL_ICON: Record<string, string> = {
  wechat: '💬',
  alipay: '💰',
  douyin: '🎵',
  wechat_h5: '💬'
};
const CHANNEL_ICON_FALLBACK = '🧾';

function getOrderStatusLabel(status: string, refundStatus: string): LangKey {
  if (refundStatus === 'refunded') return 'mine.orderStatusRefunded';
  if (refundStatus === 'refunding') return 'mine.orderStatusRefunding';
  switch (status) {
    case 'paid':
      return 'mine.orderStatusPaid';
    case 'created':
      return 'mine.orderStatusCreated';
    case 'closed':
      return 'mine.orderStatusClosed';
    default:
      return 'mine.orderStatusCreated';
  }
}

/** 订单状态 → 展示色（与「我的」页原实现逐字一致） */
function getOrderStatusColor(status: string, refundStatus: string): string {
  if (refundStatus === 'refunded') return '#999999';
  if (refundStatus === 'refunding') return '#E85D2A';
  if (status === 'paid') return '#16A34A'; // 绿
  if (status === 'created') return '#F59E0B'; // 橙
  if (status === 'closed') return '#999999'; // 灰
  return '#666666';
}

/** 功能记账的展示顺序与文案键（顺序与 utils/featureUsage.ts 的 FEATURES 一致） */
const FEATURE_LABEL_KEY: Record<FeatureKey, LangKey> = {
  chat: 'mine.fUsageChat',
  extract: 'mine.fUsageExtract',
  voice: 'mine.fUsageVoice',
  search: 'mine.fUsageSearch'
};

function MembershipPage() {
  const { resolved } = useThemeMode();
  const { profile, usage, init } = useUserStore();
  const { theme } = useThemeStore();
  const t = useT();
  const { lang } = useLanguageStore();

  const [planId, setPlanId] = useState<PayOrder['planId']>('earlybird_monthly');
  /** AI 对话额度（2026-10-29）：异步取（要一次云端 count），取不到时显示 …，不编数字 */
  const [aiQuota, setAiQuota] = useState<AiQuota | null>(null);
  const [paying, setPaying] = useState(false);
  const [locked, setLocked] = useState<LockedPriceInfo | null>(null);
  const [notices, setNotices] = useState<PriceChangeNotice[]>([]);
  const [remindOn, setRemindOn] = useState(true);
  const [orders, setOrders] = useState<CloudOrder[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState(false);
  /** 2026-12-08：订单表缺 plan_days ⇒ 降级查询（旧列集），界面要说明「按旧口径估算」 */
  const [ordersDegraded, setOrdersDegraded] = useState(false);
  /** 2026-12-08：真正的结构不匹配（缺列且重查也失败）——不是网络问题，文案必须分开 */
  const [ordersSchemaError, setOrdersSchemaError] = useState(false);
  /** 未登录：既不是「没有订单」也不是「加载失败」，第三种状态 */
  const [ordersNoAuth, setOrdersNoAuth] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const [readStreak, setReadStreak] = useState(0);
  const [readFreezeCards, setReadFreezeCards] = useState(0);
  const [promoOpen, setPromoOpen] = useState(false);
  /** H5 无支付通道时，点「立即订阅」不能只弹 3 秒 toast（一闪就没，等于没有转化路径）。
   *  改成常驻说明 + 直接指向已存在的促销码兑换入口——这是当前唯一真实可开通的方式。 */
  const [payGuideOpen, setPayGuideOpen] = useState(false);
  /** 支付已到账但权益没开成（函数未部署/凭证不属于本账号）—— 要显式告诉用户怎么兜底 */
  const [h5ClaimIssue, setH5ClaimIssue] = useState<string | null>(null);
  /** U-11：支付前可读的条款/隐私弹层 */
  const [docView, setDocView] = useState<'terms' | 'privacy' | null>(null);
  const [promoInput, setPromoInput] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoErr, setPromoErr] = useState('');
  /** 7 天试用（v10）。trialBlocked 只用于「服务端说不行」后不再重复展示按钮；
   *  真正的资格判定永远在服务端函数里，本机这个布尔改不了任何权益。 */
  const [trialBusy, setTrialBusy] = useState(false);
  /** C4：同一 tick 的连点守卫（state 要等下一次渲染才变） */
  const trialBusyRef = useRef(false);
  const [trialBlocked, setTrialBlocked] = useState(false);
  const [trialMsg, setTrialMsg] = useState<string | null>(null);
  /**
   * 2026-12-08（P2-4）：试用失败后的**常驻**状态。
   * 改前：所有失败都只写一行 trialMsg，按钮还在 ⇒ 用户看到的是一句「网络异常」，
   * 重复点击还是同一句，没有任何下一步。
   * 现在：区分「服务端试用通道未开通」与「没连上服务端」，面板常驻并给两条出路
   * （重试 / 用促销码开通），按钮不再邀请用户反复点。
   */
  const [trialError, setTrialError] = useState<'unavailable' | 'network' | null>(null);
  /** 支付成功但对账失败/未确认时的可见提示（X7）：不允许只写 console.warn 让用户干等 */
  const [reconcileIssue, setReconcileIssue] = useState<{ orderId: string; text: string } | null>(null);
  const [rechecking, setRechecking] = useState(false);

  /** 支付成功后的对账兜底定时器（1800ms）；卸载时清理，避免卸载后 setState + 重复查单 */
  const payReconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (payReconcileTimerRef.current) clearTimeout(payReconcileTimerRef.current);
    },
    []
  );

  /* ---------------- 订阅记录（WorkBuddy 云数据库 orders 表） ---------------- */
  // 退款要服务端调支付通道的退款接口（云函数 refundOrder）。网页端没有这条通道，
  // 所以不渲染退款按钮 —— 和「订阅记录」同一条原则：做不到的入口一个都不给。
  const refundAvailable = (() => {
    const cloud = (Taro as unknown as { cloud?: { callFunction?: unknown } }).cloud;
    return typeof cloud?.callFunction === 'function';
  })();

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    setOrdersError(false);
    setOrdersNoAuth(false);
    setOrdersSchemaError(false);
    const res = await ordersListOwn(20);
    setOrdersLoading(false);
    if (res.ok) {
      setOrders(res.orders);
      setOrdersDegraded(res.degraded);
      return;
    }
    setOrdersDegraded(false);
    // 三态而不是两态：没登录不该给「重试」（重试也不会变成已登录），
    // 后端故障才值得重试。旧实现在 H5 把「这条链路根本不存在」也算成失败，
    // 于是那个「重试」按钮点多少次都不会成功。
    if (res.reason === 'no-session') {
      setOrders([]);
      setOrdersNoAuth(true);
      return;
    }
    /* 2026-12-08：结构不匹配（缺列且降级重查也失败）≠ 网络失败。分开渲染，别让用户去查网络。 */
    if (res.reason === 'schema-error') {
      setOrdersSchemaError(true);
      return;
    }
    setOrdersError(true);
  }, []);

  /**
   * 支付成功后的主动对账（X7）。
   *
   * 改前：只在不处于订阅态时调 `queryOrder`，且把 `cloud.callFunction` 的返回值
   * `{ result }` 当成业务对象直接读 `.paid` —— 永远读到 undefined，成功对账也不会
   * 被识别；失败分支只 `console.warn`，用户付完钱看到「支付成功」后没有任何后续说明。
   *
   * 改后：正确解包 `result`；任何「钱可能已付但权益没到」的情况都落到可见卡片，
   * 展示订单号 + 通道状态 + 重试入口，而不是静默。
   */
  const reconcilePaidOrder = useCallback(
    async (paidOrderId: string) => {
      try {
        await init();
        await loadOrders();
        if (useUserStore.getState().profile?.subscribed) {
          setReconcileIssue(null);
          return;
        }

        const cloud = (
          Taro as unknown as {
            cloud?: {
              callFunction?: (opt: { name: string; data: Record<string, unknown> }) => Promise<unknown>;
            };
          }
        ).cloud;
        if (!cloud?.callFunction) {
          setReconcileIssue({
            orderId: paidOrderId,
            text: `当前端不支持自动核对权益。请稍后到「我的」查看订阅状态；若 10 分钟内仍未到账，请联系客服并提供订单号 ${paidOrderId}。`
          });
          return;
        }

        const q = await cloud.callFunction({ name: 'queryOrder', data: { orderId: paidOrderId } });
        const qRes = ((q as { result?: unknown } | null)?.result ?? q) as {
          ok?: boolean;
          paid?: boolean;
          reconciled?: boolean;
          channelStatus?: string;
          error?: string;
        } | null;

        if (qRes?.paid) {
          await init();
          if (useUserStore.getState().profile?.subscribed) {
            setReconcileIssue(null);
            console.info('[MembershipPage] ✅ queryOrder 主动对账完成，权益已到账');
            return;
          }
          setReconcileIssue({
            orderId: paidOrderId,
            text: `已确认支付成功，权益正在到账（通常 1–2 分钟内）。订单号 ${paidOrderId}，可点「重新核对」刷新。`
          });
          return;
        }

        const status = qRes?.channelStatus || '';
        let reason = `通道尚未确认到账（${status || '未知'}）`;
        if (qRes?.ok === false) reason = `核对服务返回失败${qRes.error ? `：${qRes.error}` : ''}`;
        else if (status === 'query_failed') reason = '查单服务暂时不可用（网络或配置异常）';
        else if (status === 'reconcile_failed') reason = '已确认支付，但权益发放失败，可重试补发';
        else if (status === 'amount_mismatch') reason = '通道金额与订单不一致，已拒绝入账，请联系客服';
        else if (status === 'unconfigured') reason = '支付通道未配置，暂时无法核对';
        else if (status === 'unsupported') reason = '未知支付通道，无法核对';

        setReconcileIssue({
          orderId: paidOrderId,
          text: `支付结果待核对：${reason}。订单号 ${paidOrderId}，可点「重新核对」；持续未到账请联系客服并提供该订单号。`
        });
      } catch (e) {
        console.warn('[MembershipPage] 支付后对账兜底异常:', e);
        setReconcileIssue({
          orderId: paidOrderId,
          text: `网络异常，暂时无法核对权益。订单号 ${paidOrderId}，可稍后点「重新核对」；若仍未到账请联系客服。`
        });
      }
    },
    [init, loadOrders]
  );

  const handleRecheck = useCallback(async () => {
    if (!reconcileIssue || rechecking) return;
    setRechecking(true);
    try {
      await reconcilePaidOrder(reconcileIssue.orderId);
    } finally {
      setRechecking(false);
    }
  }, [reconcileIssue, rechecking, reconcilePaidOrder]);

  // 每次进页面重算本地数据（别的页面可能刚发生过 AI 调用/语音）+ 重新拉账单
  useDidShow(() => {
    setLocked(readLockedPrice());
    setNotices(listInboxNotices());
    setUsageSummary(readUsageSummary());
    setReadStreak(getReadStreak());
    setReadFreezeCards(getReadFreezeCards());
    setRemindOn(readRenewRemindPref());
    void loadOrders();
    // AC-03：进页面先向服务端确认权益（orders 回放），再重建档案。
    // 无论结果真假都要 init —— 不然「上次是会员、这次没续费」的页面会一直停留在旧状态。
    void refreshEntitlement().then(() => {
      void init();
    });
  });

  // AI 对话额度（2026-10-29）：一次云端 count。失败时 getAiQuota 内部已降级到本地镜像，
  // 不会 reject；真的拿不到就保持 null → UI 显示 …（不编数字）。
  useEffect(() => {
    let alive = true;
    void getAiQuota().then((q) => {
      if (alive) setAiQuota(q);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    void init();
    // 仅挂载执行一次：init 为 store 动作
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- 续费状态 ---------------- */
  const renewal = useMemo(
    () =>
      resolveRenewal({
        subscribed: !!profile?.subscribed,
        expiredAt: profile?.expiredAt || undefined,
        today: dayKey()
      }),
    [profile?.subscribed, profile?.expiredAt]
  );

  const renewalStatusText = useMemo(() => {
    const k = copyKeyOf(renewal);
    const n = Math.abs(renewal.daysLeft || 0);
    return t(RENEW_STATUS_KEY[k], { n });
  }, [renewal, t]);

  useEffect(() => {
    if (!renewal.remind || !remindOn) return;
    const today = dayKey();
    if (!shouldRemind(readRenewRemindDay(), today, renewal)) return;
    // 站内提示（不是推送）：产品明确不做自动续费，也不发模板消息，这里只提醒一次/天。
    Taro.showToast({
      title:
        renewal.status === 'expired'
          ? t('mine.renewWarnExpired')
          : (renewal.daysLeft || 0) === 0
            ? t('mine.renewToastToday')
            : t('mine.renewToast', { n: renewal.daysLeft || 0 }),
      icon: 'none',
      duration: 2600
    });
    writeRenewRemindDay(today);
  }, [renewal, remindOn, t]);

  const handleToggleRemind = useCallback((next: boolean) => {
    setRemindOn(next);
    writeRenewRemindPref(next);
    // 重新打开时清掉"今天已提示过"：否则开关拨回来却什么都不会发生，用户会以为开关是坏的
    if (next) writeRenewRemindDay('');
  }, []);

  const handleReadNotice = (id: string) => {
    markNoticeRead(id);
    setNotices(listInboxNotices());
  };

  const unreadNotices = useMemo(() => notices.filter((n) => !n.read), [notices]);

  /**
   * H5 支付回跳：聚合支付付完会把用户送回本页，URL 带 `?h5pay_order=<orderId>`。
   *
   * 这里是「钱 → 权益」唯一的交接点，必须按真实状态分叉，不能一条 toast 走天下：
   *   1) 查单：paid / closed / pending|unknown（线上游不通时说「待确认」，绝不说失败）
   *   2) paid → 取「已付款凭证」（网关只对已付订单签发，带 HMAC 签名 + 下单账号）
   *   3) 凭证交给服务端函数核销（验签 + 金额白名单 + 一单一发）→ 落 orders 表
   *   4) 刷新权益（entitlement 从 orders 回放，**不写本地凭证**），界面才真的变会员
   *
   * 核销失败也绝不谎报「已开通」：unsigned（函数没部署）走人工兜底文案，
   * rejected（验签/归属不过）说明这笔凭证不可信，两个都不是「成功」。
   */
  /**
   * 2026-12-07 A4：H5 支付回跳的可见状态机。
   *
   * 改前：pending / 凭证失败只弹 3 秒 toast，随后无论结果如何都把 URL 上的
   * `h5pay_order` 删掉 —— 用户付了钱，页面看起来和没付一样，订单号也没了。
   * 现在：
   *   · 进页立刻挂「正在确认支付结果…」常驻卡（含订单号），期间禁用订阅/试用；
   *   · pending 每 5 秒自动重查，共 3 次；仍未确认就停在卡上，可手动重试；
   *   · 只有到了终态（已开通 / 订单已关闭）才从 URL 清掉订单号；
   *   · 任何"钱可能已付但权益没到"都留在卡上，不清 URL、不谎报成功。
   */
  const [payReturn, setPayReturn] = useState<
    { orderId: string; phase: 'checking' | 'pending' | 'claimFailed' | 'closed' | 'granted' } | null
  >(null);
  const [payRetry, setPayRetry] = useState(0);
  /** A4：阶段 → 文案键（集中一处，避免模板字符串拼 key） */
  const PAY_RETURN_TITLE: Record<'checking' | 'pending' | 'claimFailed' | 'closed' | 'granted', LangKey> = {
    checking: 'mine.payReturn.checking.title',
    pending: 'mine.payReturn.pending.title',
    claimFailed: 'mine.payReturn.claimFailed.title',
    closed: 'mine.payReturn.closed.title',
    granted: 'mine.payReturn.granted.title'
  };
  const PAY_RETURN_BODY: Record<'checking' | 'pending' | 'claimFailed' | 'closed' | 'granted', LangKey> = {
    checking: 'mine.payReturn.checking.body',
    pending: 'mine.payReturn.pending.body',
    claimFailed: 'mine.payReturn.claimFailed.body',
    closed: 'mine.payReturn.closed.body',
    granted: 'mine.payReturn.granted.body'
  };

  useEffect(() => {
    const orderId = readReturnedOrderId();
    if (!orderId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearParam = () => {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('h5pay_order');
        window.history.replaceState(null, '', url.toString());
      } catch {
        /* 非浏览器环境不需要清理 */
      }
    };

    const run = async (attempt: number) => {
      if (cancelled) return;
      setPayReturn({ orderId, phase: attempt === 0 ? 'checking' : 'pending' });
      const r = await queryH5Order(orderId);
      if (cancelled) return;

      if (r.status === 'closed') {
        setPayReturn({ orderId, phase: 'closed' });
        clearParam();
        return;
      }
      if (r.status !== 'paid') {
        // pending / unknown：上游不通时用户可能已经付了钱，不下结论
        setPayReturn({ orderId, phase: 'pending' });
        if (attempt < 3) timer = setTimeout(() => void run(attempt + 1), 5000);
        return;
      }

      // —— 已付款：走核销，把权益真正落到服务端 ——
      const claimed = await claimH5Order(orderId);
      if (cancelled) return;
      if (claimed.state !== 'ok') {
        setPayReturn({ orderId, phase: 'claimFailed' });
        setH5ClaimIssue(t('mine.h5payClaimFailed'));
        return;
      }
      const redeemed = await recordPaidOrder(claimed.claim);
      if (cancelled) return;
      if (redeemed === 'granted' || redeemed === 'already') {
        await refreshEntitlement();
        if (cancelled) return;
        await init();
        if (cancelled) return;
        setPayReturn({ orderId, phase: 'granted' });
        clearParam();
        Taro.showToast({ title: t('mine.h5paySuccess'), icon: 'success' });
        void loadOrders();
        void reconcilePaidOrder(orderId);
      } else if (redeemed === 'unsigned') {
        setPayReturn({ orderId, phase: 'claimFailed' });
        setH5ClaimIssue(t('mine.h5payNeedManual', { orderId }));
      } else if (redeemed === 'no-session') {
        setPayReturn({ orderId, phase: 'claimFailed' });
        setH5ClaimIssue(t('mine.h5payNeedLoginRetry', { orderId }));
      } else {
        setPayReturn({ orderId, phase: 'claimFailed' });
        setH5ClaimIssue(t('mine.h5payRejected', { orderId }));
      }
    };

    void run(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // payRetry 用于卡上的「重新核对」：重跑同一套状态机
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payRetry]);

  /** 支付确认进行中：订阅/试用按钮先别响应，避免"正在对账又下一单" */
  const payReturnBusy = !!payReturn && (payReturn.phase === 'checking' || payReturn.phase === 'pending');

  /**
   * C4：异常卡片里的客服入口。
   * 改前反复要求「联系客服并提供订单号」，页内却没有任何客服入口 —— 死胡同。
   * 现在：把订单号连同问题描述作为一条 feedback（type=account）真正提交到后台，
   * 失败如实提示并提供「复制订单号」兜底；不承诺任何时限。
   */
  const ticketBusyRef = useRef(false);
  const [ticketBusy, setTicketBusy] = useState(false);
  const submitOrderTicket = useCallback(
    async (orderId: string) => {
      if (!orderId || ticketBusyRef.current) return;
      ticketBusyRef.current = true;
      setTicketBusy(true);
      try {
        const ok = await apiSubmitFeedback({
          type: 'account',
          content: `支付订单待核对：${orderId}。请协助核对到账并补发权益。`,
          page: 'membership'
        });
        Taro.showToast({
          title: ok ? t('mine.ticketSubmitted') : t('mine.ticketFailed'),
          icon: 'none',
          duration: 2600
        });
        if (!ok) {
          await Taro.setClipboardData({ data: orderId }).catch(() => undefined);
        }
      } finally {
        ticketBusyRef.current = false;
        setTicketBusy(false);
      }
    },
    [t]
  );

  /* ---------------- 支付 ---------------- */
  const handleSubscribe = async () => {
    // A4：正在确认上一笔支付时，不再放行新的下单
    if (paying || payReturnBusy) return;

    const channel = getPayChannel();
    if (!channel) {
      // 网页端没有在线支付通道（getPayChannel 恒 null）。不再把人往小程序赶 ——
      // 小程序这条线不做了，指过去等于让用户去一个不存在的地方。
      Taro.showToast({ title: t('mine.payH5Unavailable'), icon: 'none', duration: 3000 });
      return;
    }

    // H5：聚合支付网关。密钥在服务端（server/pay-gateway），前端只拿 payUrl 跳转，
    // 付完回到本页由 URL 上的 h5pay_order 触发查单（见下面的回跳 effect）。
    if (channel === 'wechat_h5') {
      if (profile?.subscribed) {
        const ok = await new Promise<boolean>((resolve) => {
          Taro.showModal({
            title: t('mine.renewTitle'),
            content: t('mine.renewBody', { date: (profile.expiredAt || '').slice(0, 10) }),
            cancelText: t('cancel'),
            confirmText: t('mine.renewConfirm'),
            success: (r) => resolve(!!r.confirm),
            fail: () => resolve(false)
          });
        });
        if (!ok) return;
      }
      setPaying(true);
      // 创建订单可能等网关 6s+；不给 loading 就是「点了没反应」
      Taro.showLoading({ title: t('mine.subscribing'), mask: true });
      try {
        /* ownerId 必须来自**会话**，不能只读 store 里的 profile：
         * profile 由 init() 异步填充，init 失败/未完成时它是 null —— 此时点「立即订阅」
         * 会拿着空 ownerId 去下单，网关返回 no-session，页面提示「请先登录」。
         * 用户明明登录着却被说没登录，这是最容易被当成「你们产品坏了」的那类文案。
         * 所以这里以 profile 为主、会话兜底；两者都取不到才算真的未登录。 */
        let ownerId = useUserStore.getState().profile?.openid || '';
        if (!ownerId) {
          const session = await getSession();
          ownerId = session?.user?.id?.trim() || '';
        }
        const created = await createH5Order(planId, ownerId);
        if (created.state === 'ok' && created.payUrl) {
          if (!redirectToPayUrl(created.payUrl)) {
            Taro.showToast({ title: t('mine.h5payBadUrl'), icon: 'none' });
          }
          // 跳转后本页就离开了；返回时靠 h5pay_order 查单
          return;
        }
        // 每一种状态都有独立文案：未配置 ≠ 未登录 ≠ 超时 ≠ 网关报错
        const key =
          created.state === 'unconfigured'
            ? 'mine.h5payUnconfigured'
            : created.state === 'no-session'
              ? 'mine.h5payNeedLogin'
              : created.state === 'timeout'
                ? 'mine.h5payTimeout'
                : 'mine.h5payGatewayError';
        Taro.showToast({ title: t(key), icon: 'none', duration: 3000 });
      } finally {
        Taro.hideLoading();
        setPaying(false);
      }
      return;
    }

    // 已订阅用户再点「立即订阅」会**重复下单扣费** —— 先做二次确认。
    // ⚠️ 必须放在 channel 判空之后：H5 没有支付通道，不能先弹续费确认、
    //    再告诉用户「请在小程序打开」，那是一次无意义的交互往返。
    if (profile?.subscribed) {
      const ok = await new Promise<boolean>((resolve) => {
        Taro.showModal({
          title: t('mine.renewTitle'),
          content: t('mine.renewBody', { date: (profile.expiredAt || '').slice(0, 10) }),
          cancelText: t('cancel'),
          confirmText: t('mine.renewConfirm'),
          success: (r) => resolve(!!r.confirm),
          fail: () => resolve(false)
        });
      });
      if (!ok) return;
    }
    setPaying(true);

    try {
      const auth = await getChannelAuth(channel);
      const payload: CreateOrderPayload = { planId, channel };
      if (channel === 'alipay') payload.buyerId = auth?.buyerId || '';
      if (channel === 'douyin') payload.openid = auth?.openid || '';

      const result = await apiCreateOrder(payload);
      if (!result.ok) throw new Error('createOrder 返回 ok=false');
      console.info('[MembershipPage] order created:', result.orderId, 'channel:', channel, 'plan:', result.planId);

      try {
        const payRes = await invokePayment(channel, result.payment);
        if (payRes.success) {
          // 锁价（B-01）：**必须**在支付成功分支内。原先写在下单后、支付前，
          // 用户取消支付 / 支付失败同样会写入 active 锁价，getEffectivePrice 此后
          // 一直返回这个未成交价，UI 常驻「锁价 ¥6.9」——把没成交的单子当成成交价展示。
          setLocked(lockPrice(result.planId, result.price));
          Taro.showToast({ title: t('mine.h5paySuccess'), icon: 'success' });
          const paidOrderId = result.orderId;
          payReconcileTimerRef.current = setTimeout(() => {
            // 主动查单 + 失败可见化（X7）；不再把 { result } 误当业务对象
            void reconcilePaidOrder(paidOrderId);
          }, 1800);
        }
      } catch (payErr) {
        const msg = String(payErr?.message || payErr || '');
        // 用户主动取消（微信：cancel；支付宝/douyin：canceled、用户取消）不算失败
        if (/cancel|取消/i.test(msg)) {
          console.info('[MembershipPage] user cancelled payment');
          Taro.showToast({ title: t('mine.payCancel'), icon: 'none' });
        } else {
          console.error('[MembershipPage] invokePayment failed:', payErr);
          Taro.showToast({ title: t('mine.payRetry'), icon: 'none' });
        }
      }
    } catch (err) {
      console.error('[MembershipPage] createOrder failed:', err);
      Taro.showToast({ title: t('mine.payOrderFail'), icon: 'none' });
    } finally {
      setPaying(false);
    }
  };

  const handleRefund = useCallback(
    async (orderId: string, channel: string) => {
      if (refunding) return;
      // 抖音暂不支持自动退款 → 提示联系客服
      if (channel === 'douyin') {
        Taro.showModal({
          title: t('mine.refundBtn'),
          content: t('mine.refundDouyinNote'),
          showCancel: false,
          confirmText: 'OK'
        });
        return;
      }
      try {
        const res = await Taro.showModal({
          title: t('mine.refundBtn'),
          content: t('mine.refundBtn') + '？',
          confirmColor: DANGER_COLOR
        });
        if (!res.confirm) return;
        setRefunding(true);
        const cloud = (
          Taro as unknown as {
            cloud?: { callFunction?: (opt: { name: string; data: Record<string, unknown> }) => Promise<unknown> };
          }
        ).cloud;
        if (!cloud?.callFunction) {
          Taro.showToast({ title: t('mine.refundFailed'), icon: 'none' });
          return;
        }
        // 只传 orderId：refundOrder 云函数内部按订单反查通道，客户端给 channel 反而是多余的可信输入
        const callRes = await cloud.callFunction({ name: 'refundOrder', data: { orderId } });
        const r = callRes as { result?: { ok?: boolean; manualRefund?: boolean; error?: string } } | null;
        if (r?.result?.ok) {
          Taro.showToast({ title: t('mine.refundSuccess'), icon: 'success' });
          await init(); // 刷新订阅状态（refundOrder 云函数已回滚 expiredAt）
          await loadOrders();
        } else if (r?.result?.manualRefund) {
          Taro.showToast({ title: t('mine.refundDouyinNote'), icon: 'none', duration: 2500 });
        } else {
          Taro.showToast({ title: r?.result?.error || t('mine.refundFailed'), icon: 'none' });
        }
      } catch (err) {
        console.warn('[MembershipPage] handleRefund error:', err);
        Taro.showToast({ title: t('mine.refundFailed'), icon: 'none' });
      } finally {
        setRefunding(false);
      }
    },
    [refunding, t, init, loadOrders]
  );

  /* ---------------- 7 天试用 ---------------- */
  const handleStartTrial = useCallback(async () => {
    // C4：ref 守卫同一 tick 的连点（state 要等下一次渲染才变）
    if (trialBusy || trialBusyRef.current || payReturnBusy) return;
    trialBusyRef.current = true;
    setTrialBusy(true);
    setTrialMsg(null);
    setTrialError(null);
    try {
      const res = await startTrial();
      if (res === 'granted') {
        // 权益真值在服务端 orders 回放：必须先刷新 entitlement 再重建档案，
        // 否则页面还按免费档渲染，用户会以为没开通（兑换促销码同一条链路）。
        const ent = await refreshEntitlement();
        await init();
        await loadOrders();
        // 服务端已开通但回放没拿到（网络/库故障）：不能报「生效至 」这种半截成功，
        // 也不能假装没发生 —— 如实说已开通、状态待确认，让用户重进页面核对。
        if (ent.active && ent.expiredAt) {
          Taro.showToast({ title: t('mine.trialDone', { date: ent.expiredAt }), icon: 'success', duration: 2500 });
        } else {
          setTrialMsg(t('mine.trialRefreshPending'));
        }
        return;
      }
      if (res === 'already') {
        setTrialBlocked(true);
        Taro.showToast({ title: t('mine.trialAlready'), icon: 'none' });
        return;
      }
      if (res === 'not-eligible') {
        setTrialBlocked(true);
        Taro.showToast({ title: t('mine.trialNotEligible'), icon: 'none' });
        return;
      }
      if (res === 'unsigned') {
        // 函数没部署/没授权：如实说不可用，不假装「已开通」，也不说成网络问题
        setTrialError('unavailable');
        return;
      }
      if (res === 'no-session') {
        setTrialMsg(t('mine.trialNeedLogin'));
        return;
      }
      setTrialError('network');
    } finally {
      // 整个流程（含刷新权益）结束才解禁：否则刷新那 1–2 秒里按钮又能点，
      // 第二次请求会拿到 already，弹一句「已经领取过」，用户会以为自己点坏了。
      trialBusyRef.current = false;
      setTrialBusy(false);
    }
  }, [trialBusy, t, init, loadOrders, payReturnBusy]);

  /* ---------------- 促销码 ---------------- */
  const handleRedeemPromo = async () => {
    if (promoBusy) return;
    setPromoErr('');
    setPromoBusy(true);
    // 服务端只认码：客户端本地校验只是提前反馈，权益天数由服务端按码查表决定
    const code = promoInput.trim().toUpperCase();
    const res = redeemPromo(code);
    if (!res.ok) {
      setPromoBusy(false);
      setPromoErr(
        t(
          res.reason === 'format'
            ? 'mine.promoBadFormat'
            : res.reason === 'expired'
              ? 'mine.promoExpired'
              : res.reason === 'used'
                ? 'mine.promoUsed'
                : 'mine.promoUnknown'
        )
      );
      return;
    }
    setPromoBusy(false);
    setPromoOpen(false);
    setPromoInput('');
    // AC-03：兑换成功 = 权益必须先在服务端留下可回放的记录（orders 表）。
    // 改前：本地写凭证就算「开通」，未登录/落库失败时用户看到「已开通」但服务端什么都没写 ——
    // 换设备即消失，且本地凭证本身可被伪造。改后：落库失败就不报成功。
    let recorded = false;
    try {
      recorded = await recordPromoOrder(code);
    } catch (err) {
      console.error('[MembershipPage] recordPromoOrder failed:', err);
    }
    if (!recorded) {
      setPromoErr(t('mine.promoUnverified'));
      Taro.showToast({ title: t('mine.promoUnverified'), icon: 'none', duration: 3000 });
      await init();
      await loadOrders();
      return;
    }
    const ent = await refreshEntitlement();
    await init();
    await loadOrders();
    if (ent.active) {
      // 权益已在服务端回放成立，才把码记入本机已用账本（订单失败不白吃码）
      markPromoUsed(code);
      Taro.showToast({ title: t('mine.promoDone', { date: ent.expiredAt || '' }), icon: 'none', duration: 3000 });
    } else {
      setPromoErr(t('mine.promoUnverified'));
      Taro.showToast({ title: t('mine.promoUnverified'), icon: 'none', duration: 3000 });
    }
  };

  /* ---------------- 额度百分比 ---------------- */
  const voicePercent = useMemo(() => {
    if (!usage) return 0;
    if (usage.voiceQuota < 0) return 0;
    return Math.min(100, Math.round((usage.voiceUsed / usage.voiceQuota) * 100));
  }, [usage]);

  const collectionPercent = useMemo(() => {
    if (!usage) return 0;
    if (usage.collectionQuota < 0) return 0;
    return Math.min(100, Math.round((usage.collectionCount / usage.collectionQuota) * 100));
  }, [usage]);

  const currentPayChannel: PayChannel | null = getPayChannel();
  const channelLabelKey = {
    wechat: 'mine.payChannelWechat',
    alipay: 'mine.payChannelAlipay',
    douyin: 'mine.payChannelDouyin',
    wechat_h5: 'mine.payChannelWechatH5'
  } as Record<PayChannel, LangKey>;
  const isH5 = process.env.TARO_ENV === 'h5';

  const handleClearReadStreak = () => {
    Taro.showModal({
      title: t('readStreak.clearTitle'),
      content: t('readStreak.clearBody', { n: readStreak }),
      cancelText: t('cancel'),
      confirmText: t('readStreak.clearConfirm'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        clearReadStreak();
        setReadStreak(getReadStreak());
        setReadFreezeCards(getReadFreezeCards());
        Taro.showToast({ title: t('readStreak.cleared'), icon: 'none' });
      }
    });
  };

  /* ================================================================== */
  /* 弹层：Esc 关闭 + 背景滚动锁（2026-11-29）                          */
  /* ================================================================== */
  /**
   * Esc 关掉当前这一层（改前行为：本页 3 处 docMask **只接了背景点击**，
   * 按 Esc 毫无反应）。每层各挂一个 useEscapeKey：它内部有层栈，
   * 只让最上层响应 Esc，多层同开时不会一次关两层。
   */
  useEscapeKey(() => setPayGuideOpen(false), payGuideOpen);
  useEscapeKey(() => setPromoOpen(false), promoOpen);
  useEscapeKey(() => setDocView(null), docView !== null);

  /**
   * 弹层打开时锁住背景滚动（改前行为：弹层开着时遮罩下的页面仍能被滚轮滚走）。
   */
  const anyDialogOpen = payGuideOpen || promoOpen || docView !== null;

  /** 试用只对「从未下过单」的账号开放 —— 订单列表里出现过 trial 就不再展示按钮。
   *  这只是减少一次无效点击；能不能领仍由服务端 start_trial() 判定。 */
  const trialUsed = orders.some((o) => o.channel === 'trial');

  useEffect(() => {
    if (!anyDialogOpen) return;
    return lockBackgroundScroll();
  }, [anyDialogOpen]);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      {/* H5 二级页返回入口（原生导航栏不渲染）。
          2026-12-07 C1：直链进入（栈里只有本页）时兜底回「我的」而不是晨报 ——
          会员是从「我的」进来的，把人扔到晨报等于丢了来路。 */}
      <SubPageHeader fallbackUrl='/pages/mine/index' />
      {/* ===== 订阅区（B-01 锁价文案 / B-02 涨价通知 / 三通道支付） ===== */}
      <View className={styles.subCard}>
        <Text className={styles.subTitle}>{t('mine.subTitle')}</Text>
        <Text className={styles.subDesc}>{t('mine.subDesc')}</Text>
        {/* 7 天试用（v10）：只对 H5、未订阅、从没下过单的账号展示。
            不做「本地记开始时间」那套 —— 权益只能由服务端 orders 回放产生。 */}
        {isH5 && !profile?.subscribed && !trialBlocked && !trialUsed ? (
          <View className={styles.trialBlock}>
            <Text className={styles.trialTitle}>{t('mine.trialTitle')}</Text>
            <Text className={styles.trialDesc}>{t('mine.trialDesc')}</Text>
            {trialError ? (
              /* 失败常驻面板：不再只用一行「网络异常」+ 一个还能反复点的按钮 */
              <View className={styles.trialFailBox}>
                <Text className={styles.trialFailTitle}>{t('mine.trialFailTitle')}</Text>
                <Text className={styles.trialFailReason}>
                  {trialError === 'unavailable' ? t('mine.trialUnavailable') : t('mine.trialFailed')}
                </Text>
                <Text className={styles.trialFailHint}>{t('mine.trialFailHint')}</Text>
                <View className={styles.trialFailActions}>
                  <Text
                    className={styles.trialFailBtn}
                    onClick={() => {
                      setTrialError(null);
                      void handleStartTrial();
                    }}
                  >
                    {t('mine.trialRetry')}
                  </Text>
                  <Text
                    className={styles.trialFailBtnPrimary}
                    onClick={() => {
                      setTrialError(null);
                      setPromoOpen(true);
                    }}
                  >
                    {t('mine.trialGoPromo')}
                  </Text>
                </View>
              </View>
            ) : (
              <Text
                className={classnames(styles.trialBtn, (trialBusy || payReturnBusy) && styles.trialBtnBusy)}
                style={trialBusy || payReturnBusy ? { opacity: 0.6 } : undefined}
                aria-disabled={trialBusy || payReturnBusy}
                onClick={trialBusy || payReturnBusy ? undefined : handleStartTrial}
              >
                {trialBusy ? t('mine.trialBusy') : t('mine.trialBtn')}
              </Text>
            )}
            {trialMsg ? <Text className={styles.trialMsg}>{trialMsg}</Text> : null}
          </View>
        ) : null}
        {profile?.subscribed ? (
          <Text className={styles.subscribedUntil}>
            {t('mine.subscribedUntil', { date: (profile.expiredAt || '').slice(0, 10) })}
          </Text>
        ) : null}

        {/* ①-b 续费管理：到期倒计时 + 到期后会怎样 + 提醒开关。
            **必须始终渲染**，分两条理由：
              ① 产品上：没订阅的人更需要知道「不会自动扣费」，藏起来等于让人猜；
              ② 工程上：H5 的 `subscribed` 恒为 false（`localProfile.buildProfileFromSession`
                 没有订阅态来源），若按「有订阅才显示」收起，这块在**唯一能跑的形态里
                 就是不可达代码**，永远测不到、也永远看不到。
            none 态**只给状态徽标 + 不自动扣费**：不给到期日、不给倒计时、不给提醒开关
            （`daysLeft` 是 null，编一个日期出来就是假信息）。 */}
        <View className={styles.renewBlock}>
          <View className={styles.renewHead}>
            <Text className={styles.renewTitle}>{t('mine.renewMgmtTitle')}</Text>
            <View className={renewal.status === 'active' ? styles.renewTagIdle : styles.renewTag}>
              <Text className={renewal.status === 'active' ? styles.renewTagTextIdle : styles.renewTagText}>
                {renewalStatusText}
              </Text>
            </View>
          </View>
          {renewal.status === 'none' ? (
            <Text className={styles.renewUntil}>{t('mine.renewNoneHint')}</Text>
          ) : (
            <Text className={styles.renewUntil}>{t('mine.renewUntil', { date: renewal.expiredAt })}</Text>
          )}
          {renewal.status === 'active' || renewal.status === 'none' ? null : (
            <Text className={styles.renewWarn}>
              {renewal.status === 'expired' ? t('mine.renewWarnExpired') : t('mine.renewWarnExpiring')}
            </Text>
          )}
          {renewal.status === 'none' ? null : (
            <View className={styles.renewSwitchRow}>
              <Text className={styles.renewSwitchLabel}>{t('mine.renewRemind')}</Text>
              <Switch
                className={styles.renewSwitch}
                checked={remindOn}
                color='#ffd24a'
                onChange={(e) => handleToggleRemind(!!e.detail.value)}
              />
            </View>
          )}
          {/* 明确写出"不自动续费"：否则用户会默认以为到期自动扣款，反而不敢开提醒 */}
          <Text className={styles.renewNote}>{t('mine.renewNoAuto')}</Text>
          {/* 促销码兑换：H5 无支付通道时的开通路径。
              **仅 H5 显示**：weapp 的兑换走 redeemCode 云函数（一码一用，服务端 users 表发权益），
              该云函数待部署三件套就绪前 weapp 没有任何兑换入口 —— 比放一个写本地凭证的
              「假订阅」入口诚实（weapp 订阅态以服务端为准，本地凭证不改变云函数额度）。 */}
          {isH5 ? (
            <Text className={styles.promoEntry} onClick={() => setPromoOpen(true)}>
              {t('mine.promoEntry')} ›
            </Text>
          ) : null}
        </View>

        {/* A4：支付回跳的常驻确认卡（订单号 + 分阶段说明 + 重试） */}
        {payReturn ? (
          <View className={styles.reconcileCard}>
            <Text className={styles.reconcileTitle}>{t(PAY_RETURN_TITLE[payReturn.phase])}</Text>
            <Text className={styles.reconcileText}>
              {t(PAY_RETURN_BODY[payReturn.phase])}
              {` ${t('mine.payReturn.orderNo', { id: payReturn.orderId })}`}
            </Text>
            <View className={styles.reconcileActions}>
              <Text
                className={classnames(styles.reconcileRetry, ticketBusy && styles.reconcileRetryBusy)}
                onClick={() => void submitOrderTicket(payReturn.orderId)}
              >
                {ticketBusy ? t('mine.ticketBusy') : t('mine.submitTicket')}
              </Text>
              {payReturn.phase === 'pending' || payReturn.phase === 'claimFailed' ? (
                <Text
                  className={classnames(styles.reconcileRetry, payReturn.phase === 'pending' && styles.reconcileRetryBusy)}
                  onClick={() => {
                    if (payReturnBusy) return;
                    setPayRetry((n) => n + 1);
                  }}
                >
                  {payReturn.phase === 'pending' ? t('membership.rechecking') : t('membership.recheck')}
                </Text>
              ) : null}
              <Text className={styles.reconcileDismiss} onClick={() => setPayReturn(null)}>
                {t('common.close')}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 支付成功但权益未确认（X7）：可见卡片 + 订单号 + 重新核对，不静默 */}
        {reconcileIssue ? (
          <View className={styles.reconcileCard}>
            <Text className={styles.reconcileTitle}>{t('mine.reconcileTitle')}</Text>
            <Text className={styles.reconcileText}>{reconcileIssue.text}</Text>
            <View className={styles.reconcileActions}>
              <Text
                className={classnames(styles.reconcileRetry, ticketBusy && styles.reconcileRetryBusy)}
                onClick={() => void submitOrderTicket(reconcileIssue.orderId)}
              >
                {ticketBusy ? t('mine.ticketBusy') : t('mine.submitTicket')}
              </Text>
              <Text
                className={classnames(styles.reconcileRetry, rechecking && styles.reconcileRetryBusy)}
                onClick={handleRecheck}
              >
                {rechecking ? t('membership.rechecking') : t('membership.recheck')}
              </Text>
              <Text className={styles.reconcileDismiss} onClick={() => setReconcileIssue(null)}>
                {t('common.close')}
              </Text>
            </View>
          </View>
        ) : null}

        {/* 支付已到账但权益没开成：钱收了就必须给说法，不能只在控制台留一行日志。
            三种原因各有不同处置（函数没部署 / 未登录 / 凭证不属于本账号），
            共同点都是「带订单号，让客服能凭它人工开通」。 */}
        {h5ClaimIssue ? (
          <View className={styles.reconcileCard}>
            <Text className={styles.reconcileTitle}>{t('mine.h5claimIssueTitle')}</Text>
            <Text className={styles.reconcileText}>{h5ClaimIssue}</Text>
            <View className={styles.reconcileActions}>
              {payReturn?.orderId ? (
                <Text
                  className={classnames(styles.reconcileRetry, ticketBusy && styles.reconcileRetryBusy)}
                  onClick={() => void submitOrderTicket(payReturn.orderId)}
                >
                  {ticketBusy ? t('mine.ticketBusy') : t('mine.submitTicket')}
                </Text>
              ) : null}
              <Text className={styles.reconcileDismiss} onClick={() => setH5ClaimIssue(null)}>
                {t('mine.h5claimIssueDismiss')}
              </Text>
            </View>
          </View>
        ) : null}

        {/* ① 方案卡片横排（替换原 Picker） */}
        {/* 2026-11-28：H5 没有在线支付通道时，价格区上方必须如实说明「不可在线购买」
            （实测：H5 的支付网关地址在构建期没注入 ⇒ 点订阅只会弹说明层，零网络请求；
              而页面照常显示三档价格 ⇒ 用户以为是自己操作错了）。 */}
        {isH5 && !currentPayChannel ? (
          <Text className={styles.h5NoPurchase}>{t('mine.h5NoPurchase')}</Text>
        ) : null}
        <View className={styles.planList}>
          {PLAN_LIST.map((p) => {
            const active = p.id === planId;
            const isEarlyBird = p.id === 'earlybird_monthly';
            // ⚠️ EARLYBIRD_PRICE 的单位就是**元**（6.9 / 9.9 / 88，见 utils/subscription.ts）。
            // 这里曾再除一次 100，页面显示「早鸟 ¥0.069/月、年付 ¥0.88/年」，
            // 与价目表差 100 倍 —— 价格标示与实际成交不一致（2026-10-29 审计 P0）。
            const priceYuan = EARLYBIRD_PRICE[p.id];
            return (
              <View
                key={p.id}
                className={classnames(
                  styles.planCard,
                  active && styles.planCardActive,
                  isEarlyBird && styles.planCardEarlyBird
                )}
                onClick={() => setPlanId(p.id)}
              >
                {isEarlyBird ? <Text className={styles.planBadge}>{t('mine.planEarlyBirdTag')}</Text> : null}
                <Text className={styles.planLabel}>{t(PLAN_LABEL_KEY[p.id])}</Text>
                <Text className={styles.planPrice}>
                  ¥{Number.isInteger(priceYuan) ? priceYuan : priceYuan.toFixed(1)}
                  <Text className={styles.planUnit}>
                    {p.id === 'yearly' ? t('mine.planPerYear') : t('mine.planPerMonth')}
                  </Text>
                </Text>
              </View>
            );
          })}
        </View>

        {/* ② 锁价文案常驻（B-01：价格下方、支付按钮上方） */}
        <View className={styles.lockBlock}>
          <View className={styles.lockHead}>
            <Text className={styles.lockTitle}>{t('mine.lockTitle')}</Text>
            {locked && locked.active ? <Text className={styles.lockPrice}>{formatPrice(locked.price)}</Text> : null}
          </View>
          <Text className={styles.lockBody}>{t('mine.lockBody')}</Text>
          <Text className={styles.lockLose}>{t('mine.lockLose')}</Text>
          {/* 2026-10-31 订阅话术补强（产品评估 §7.3）：涨价预告是订阅惯例里的信任件 ——
              早鸟的「锁价」只有配上「调价前 30 天通知」才构成完整承诺。 */}
          <Text className={styles.lockLose}>{t('mine.lockRise')}</Text>
        </View>

        {/* U-11：支付按钮上方前置条款与续费说明（红线是「付款前可读」） */}
        <View className={styles.payLegal}>
          <Text className={styles.payLegalText}>{t('mine.payTermsPrefix')}</Text>
          <Text className={styles.payLegalLink} onClick={() => setDocView('terms')}>
            {t('mine.terms')}
          </Text>
          <Text className={styles.payLegalText}>{t('mine.payTermsJoin')}</Text>
          <Text className={styles.payLegalLink} onClick={() => setDocView('privacy')}>
            {t('mine.privacy')}
          </Text>
        </View>
        <Text className={styles.renewNoAuto}>{t('mine.payRenewNote')}</Text>

        {/* ③ 支付按钮 + 通道提示 */}
        <View className={styles.subButtonRow}>
          <View className={styles.subButtonGroup}>
            <Button
              className={styles.subButton}
              onClick={isH5 && !currentPayChannel ? () => setPayGuideOpen(true) : handleSubscribe}
              loading={paying}
              disabled={disabledAttr(paying)}
            >
              {paying
                ? t('mine.subscribing')
                : isH5 && !currentPayChannel
                  ? t('mine.payGuideBtn')
                  : profile?.subscribed
                    ? t('mine.renew')
                    : t('mine.subscribe')}
            </Button>
            {currentPayChannel ? (
              <View className={styles.channelTag}>
                <Text className={styles.channelIcon}>{CHANNEL_ICON[currentPayChannel]}</Text>
                <Text className={styles.channelText}>{t(channelLabelKey[currentPayChannel])}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </View>

      {/* ===== 订阅记录 ===== */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.ordersTitle')}</Text>
        {/* 2026-12-08：降级查询（订单表缺 plan_days）必须如实说明，不能假装一切正常 */}
        {ordersDegraded ? <Text className={styles.orderDegraded}>{t('mine.ordersDegraded')}</Text> : null}
        {ordersLoading && orders.length === 0 ? (
          <Text className={styles.orderLoading}>…</Text>
        ) : ordersNoAuth ? (
          /* 未登录：既不是「没有订单」也不是「加载失败」。不给重试（重试不会让人
             变成已登录），也不说「暂无记录」（那是在替用户断言他没买过）。 */
          <Text className={styles.orderUnavailable}>{t('mine.ordersNeedLogin')}</Text>
        ) : ordersSchemaError && orders.length === 0 ? (
          <View className={styles.orderErrorBox}>
            <Text className={styles.orderErrorText}>{t('mine.ordersSchemaError')}</Text>
            <Text className={styles.orderRetry} onClick={() => void loadOrders()}>
              {t('common.retry')}
            </Text>
          </View>
        ) : ordersError && orders.length === 0 ? (
          /* 查询失败与「真的没有记录」必须分开：老写法把两者都渲染成 ordersEmpty，
             已付费用户查不到订单时会看到「暂无订阅记录」——这是把故障伪装成空态。
             错误态三要素 = 发生了什么 + 为什么 + 怎么办。 */
          <View className={styles.orderErrorBox}>
            <Text className={styles.orderErrorText}>{t('mine.ordersError')}</Text>
            <Text className={styles.orderRetry} onClick={() => void loadOrders()}>
              {t('common.retry')}
            </Text>
          </View>
        ) : orders.length === 0 ? (
          <Text className={styles.orderEmpty}>{t('mine.ordersEmpty')}</Text>
        ) : (
          <ScrollView scrollY className={styles.orderList}>
            {orders.map((o) => {
              // channel 来自云端行、是不可信输入：空串时 ch[0] 为 undefined，
              // .toUpperCase() 直接抛错整页崩。空值/未知值都回落到原始串展示。
              const ch = String(o.channel || '');
              // 通道值可能是 wechat_h5 / alipay 这类带后缀的形态，直接拼 key 会渲染成
              // mine.orderChannelWechat_h5 这种裸键名。取主通道名，未知值给「其他」。
              const channelBase = ch.split('_')[0];
              const channelKey = channelBase
                ? (`mine.orderChannel${channelBase[0].toUpperCase()}${channelBase.slice(1)}` as LangKey)
                : null;
              // 2026-12-08：原来写 `channelKey in dict`，而 dict 是 {zh, en} 两张表 ——
              // 键永远不在 dict 顶层里，于是所有渠道都显示「其他」。按表内键集判断才对
              // （zh/en 的 orderChannel* 键集一致，这里查 zh 即可）。
              const channelLabel = channelKey && channelKey in dict.zh
                ? t(channelKey)
                : t('mine.orderChannelOther');
              const channelIcon = CHANNEL_ICON[ch] || CHANNEL_ICON_FALLBACK;
              const statusLabel = getOrderStatusLabel(o.status, o.refundStatus);
              const statusColor = getOrderStatusColor(o.status, o.refundStatus);
              const canRefund =
                refundAvailable &&
                o.status === 'paid' &&
                o.refundStatus !== 'refunded' &&
                o.refundStatus !== 'refunding';
              const date = o.createTime ? new Date(o.createTime).toISOString().slice(0, 10) : '';
              // 试用不是「买了一个月」：列表里必须显示 7 天 + 免费，
              // 否则用户会以为被扣了钱、或以为享有一个月的会员（实测会这么读）。
              const isTrial = ch === 'trial';
              const planLabel = isTrial
                ? t('mine.orderPlanTrial')
                : PLAN_LABEL_KEY[o.planId as PayOrder['planId']]
                  ? t(PLAN_LABEL_KEY[o.planId as PayOrder['planId']])
                  : o.planId;
              return (
                <View className={styles.orderItem} key={o.orderId}>
                  <View className={styles.orderHead}>
                    <Text className={styles.orderChannelTag}>
                      {channelIcon} {channelLabel}
                    </Text>
                    <Text className={styles.orderStatus} style={{ color: statusColor }}>
                      {t(statusLabel)}
                    </Text>
                  </View>
                  <View className={styles.orderBody}>
                    <Text className={styles.orderPlan}>{planLabel}</Text>
                    <Text className={styles.orderPrice}>
                      {isTrial
                        ? `${t('mine.orderTrialSpan', { n: o.planDays || 7 })}${o.planDaysInferred ? t('mine.orderTrialInferred') : ''}`
                        : `¥${o.price} · ${t('mine.orderMonths', { n: o.months })}`}
                    </Text>
                  </View>
                  <View className={styles.orderFoot}>
                    <Text className={styles.orderDate}>{date}</Text>
                    {canRefund ? (
                      <Text className={styles.orderRefundBtn} onClick={() => handleRefund(o.orderId, o.channel)}>
                        {t('mine.refundBtn')}
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* B-02：调价站内信 */}
      {unreadNotices.length > 0 ? (
        <View className={styles.card}>
          {unreadNotices.map((notice) => (
            <View className={styles.noticeItem} key={notice.id}>
              <Text className={styles.noticeTitle}>{t(notice.titleKey)}</Text>
              <Text className={styles.noticeBody}>{t(notice.bodyKey, notice.params)}</Text>
              <View className={styles.noticeActions}>
                <Text className={styles.linkText} onClick={() => handleReadNotice(notice.id)}>
                  {t('mine.docRead')}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* ===== 用量与统计 ===== */}
      <View className={styles.quotaCard}>
        <Text className={styles.quotaTitle}>{t('mine.quotaTitle')}</Text>
        <View className={styles.quotaRow}>
          <View className={styles.quotaHead}>
            <Text className={styles.quotaLabel}>{t('mine.quotaVoice')}</Text>
            <Text className={styles.quotaValue}>
              {usage
                ? usage.voiceQuota < 0
                  ? t('mine.unlimited')
                  : `${usage.voiceUsed}/${usage.voiceQuota}${lang === 'zh' ? ' 条' : ''}`
                : '…'}
            </Text>
          </View>
          <View className={styles.bar}>
            <View
              className={voicePercent >= 90 ? styles.barFillWarning : styles.barFill}
              style={{ width: `${voicePercent}%` }}
            />
          </View>
        </View>
        <View className={styles.quotaRow}>
          <View className={styles.quotaHead}>
            <Text className={styles.quotaLabel}>{t('mine.quotaFav')}</Text>
            <Text className={styles.quotaValue}>
              {usage
                ? usage.collectionQuota < 0
                  ? t('mine.unlimited')
                  : `${usage.collectionCount}/${usage.collectionQuota}${lang === 'zh' ? ' 条' : ''}`
                : '…'}
            </Text>
          </View>
          <View className={styles.bar}>
            <View
              className={collectionPercent >= 90 ? styles.barFillWarning : styles.barFill}
              style={{ width: `${collectionPercent}%` }}
            />
          </View>
        </View>
        {/* AI 对话额度（2026-10-29）：llm_events 以前只写不读，用户既看不到剩余也无从得知上限。
            这里只读展示，扣减走 AiAssistant 的闸门；取不到（未登录/断网）显示 …，不编数字。 */}
        <View className={styles.quotaRow}>
          <View className={styles.quotaHead}>
            <Text className={styles.quotaLabel}>{t('mine.quotaAi')}</Text>
            <Text className={styles.quotaValue}>
              {aiQuota === null
                ? '…'
                : aiQuota.unlimited
                  ? t('mine.unlimited')
                  : `${aiQuota.used}/${aiQuota.limit}${lang === 'zh' ? ' 条/天' : ' / day'}`}
            </Text>
          </View>
          <View className={styles.bar}>
            <View
              className={aiQuota && !aiQuota.unlimited && aiQuota.used >= aiQuota.limit * 0.9 ? styles.barFillWarning : styles.barFill}
              style={{
                width: `${aiQuota && !aiQuota.unlimited && aiQuota.limit > 0 ? Math.min(100, Math.round((aiQuota.used / aiQuota.limit) * 100)) : 0}%`
              }}
            />
          </View>
        </View>
        {/* 功能记账：额度条只说明"还剩多少"，这里说明"用在哪"。 */}
        <View className={styles.usageBlock}>
          <View className={styles.usageHead}>
            <Text className={styles.usageTitle}>{t('mine.usageTitle')}</Text>
            <Text className={styles.usageRange}>{t('mine.usageWeek')}</Text>
          </View>
          {usageSummary === null ? (
            <Text className={styles.usageEmpty}>…</Text>
          ) : usageSummary.weekTotal === 0 ? (
            <Text className={styles.usageEmpty}>{t('mine.usageEmpty')}</Text>
          ) : (
            <View className={styles.usageList}>
              {FEATURES.map((f) => (
                <View className={styles.usageItem} key={f}>
                  <Text className={styles.usageName}>{t(FEATURE_LABEL_KEY[f])}</Text>
                  <Text className={styles.usageNum}>
                    {usageSummary.week[f]}
                    <Text className={styles.usageToday}>
                      {` · ${t('mine.usageToday')} ${usageSummary.today[f]}`}
                    </Text>
                  </Text>
                </View>
              ))}
            </View>
          )}
          <Text className={styles.usageNote}>{t('mine.usageNote')}</Text>
        </View>
      </View>

      {/* v2.1：晨报连续阅读（只读展示 + 清空入口；主 streak 已改挂晨报） */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.readStreakTitle')}</Text>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('readStreak.hint')}</Text>
          <View className={styles.rowValue}>
            <Text className={styles.valueText}>{t('mine.readStreakValue', { n: readStreak })}</Text>
            {readFreezeCards > 0 ? (
              <Text className={styles.valueHint}>{t('readStreak.cardLabel', { n: readFreezeCards })}</Text>
            ) : null}
          </View>
        </View>
        {readStreak > 0 || readFreezeCards > 0 ? (
          <View className={styles.memoryActions}>
            <Text className={styles.dangerText} onClick={handleClearReadStreak}>
              {t('readStreak.clearTitle')}
            </Text>
          </View>
        ) : null}
      </View>

      {/* 促销码兑换弹层（与反馈/城市共用半屏语言与控件样式，不引入第三套观感） */}
      {/* H5 无支付通道时的说明层：把「去哪开通」讲清楚，并给出唯一真实入口（促销码）。
          小程序线已停，这里绝不能把人往不存在的地方指。 */}
      {payGuideOpen ? (
        <View className={styles.docMask} onClick={() => setPayGuideOpen(false)}>
          <View className={styles.docCard} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('mine.payGuideTitle')}</Text>
            <Text className={styles.docBody}>{t('mine.payGuideBody')}</Text>
            <View className={styles.fbRow}>
              <Button className={styles.fbCancel} onClick={() => setPayGuideOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                className={styles.fbSubmit}
                onClick={() => {
                  setPayGuideOpen(false);
                  setPromoOpen(true);
                }}
              >
                {t('mine.payGuideAction')}
              </Button>
            </View>
          </View>
        </View>
      ) : null}
      {promoOpen ? (
        <View className={styles.docMask} onClick={() => setPromoOpen(false)}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('mine.promoTitle')}</Text>
            <Text className={styles.fbIntro}>{t('mine.promoHint')}</Text>
            <Input
              className={styles.fbInput}
              type='text'
              value={promoInput}
              maxlength={14}
              placeholder={t('mine.promoPlaceholder')}
              onInput={(e) => {
                setPromoInput(String(e.detail.value || '').toUpperCase());
                setPromoErr('');
              }}
            />
            {promoErr ? <Text className={styles.fbError}>{promoErr}</Text> : null}
            <View className={styles.fbActions}>
              <Button className={styles.fbCancel} onClick={() => setPromoOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                className={styles.fbSubmit}
                disabled={disabledAttr(promoBusy)}
                onClick={() => void handleRedeemPromo()}
              >
                {t('mine.promoSubmit')}
              </Button>
            </View>
          </View>
        </View>
      ) : null}
      {/* U-11：条款/隐私原文弹层（复用 mine 的半屏语言） */}
      {docView ? (
        <View className={styles.docMask} onClick={() => setDocView(null)}>
          <View className={styles.docPanel} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{docView === 'terms' ? t('mine.terms') : t('mine.privacy')}</Text>
            <ScrollView scrollY className={styles.docBody}>
              <Text className={styles.docText}>
                {lang === 'en' ? `${t('legal.langNotice')}\n\n` : ''}
                {docView === 'terms' ? TERMS_TEXT : PRIVACY_TEXT}
              </Text>
            </ScrollView>
            <Button className={styles.docClose} onClick={() => setDocView(null)}>
              {t('mine.docRead')}
            </Button>
          </View>
        </View>
      ) : null}
      <FlowNextSteps from='membership' />
    </View>
  );
}

export default MembershipPage;
