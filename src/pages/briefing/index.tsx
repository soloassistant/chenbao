import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Button, ScrollView } from '@tarojs/components';
import Taro, { usePullDownRefresh, useDidShow, useDidHide, useShareAppMessage, useRouter } from '@tarojs/taro';
import { pressableProps } from '@/utils/a11y';
import dayjs from 'dayjs';
import classnames from 'classnames';
import EmptyState from '@/components/EmptyState';
import PermissionDialog from '@/components/PermissionDialog';
import SearchJumpBar from '@/components/SearchJumpBar';
import { useSearchFocusLocate } from '@/hooks/useSearchFocusLocate';
import { focusDomId, focusHighlightStyle } from '@/utils/searchFocus';
import IntelGroupCard, { IntelItemRow } from '@/components/IntelGroupCard';
import HabitGuardBar from '@/components/HabitGuardBar';
import PlanProposalCard from '@/components/PlanProposalCard';
import { nextId, readPlan, writePlan } from '@/data/dailyPlan';
import { buildSportBrief, dayPeriod, formatDuration, formatKm, readGoalKm, readRuns } from '@/data/sport';
import type { SportBrief } from '@/data/sport';
import { hasHealthConsent } from '@/services/healthConsent';
import { BriefingSkeleton } from '@/components/Skeleton';
import BurstBanner from '@/components/BurstBanner';
import { NAV_MAIN, NAV_MORE, type Item as NavItem } from '@/components/DesktopNav';
import NavIcon from '@/components/NavIcon';
import BrandMark from '@/components/BrandMark';
import { formatInboxBadge, goInbox, useInboxPending } from '@/utils/inboxEntry';
import { avatarInitial } from '@/utils/avatarInitial';
import { recordBriefingArchive } from '@/utils/briefingArchive';
import { resolveIntelGroups, resolveIntelGroupTitle } from '@/utils/intelGroups';
import type { IntelSourceRef } from '@/utils/intelGroups';
import { apiGetBriefing, apiApplyPlan, apiTodoSetStatus, apiGetLibrary } from '@/services/api';
import { buildPlanProposal, DEFAULT_DURATION_MINUTES } from '@/utils/schedule';
import type { PlanProposal, PlanApplyEvent } from '@/utils/schedule';
import { guardHabitsOnOpen, commitHabitGuards, listRestorableRecords, undoHabitGuard, createHabit } from '@/utils/habit';
import type { HabitGuardRecord } from '@/utils/habit';
import { locateCity } from '@/services/location';
import { openExternalPage } from '@/utils/externalLink';
import { isPageForeground } from '@/utils/pageRoute';
import {
  ensurePermission,
  getLastLocateFailure,
  isDeniedDegraded,
  openAppSetting,
  recordPermissionResult,
  resetPermissionDenials,
  shouldShowDialog
} from '@/utils/permission';
import type { LocateFailReason } from '@/utils/permission';
import { useUserStore } from '@/store/user';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { dayKey, formatEventTime, isDateOnly } from '@/utils/date';
import { leanOverviewKey, leanOverviewParams, scopesOfLaterTodos, todoScopeKey } from '@/utils/briefingTodoScope';
import { logActivity } from '@/utils/activityLog';
import { computeAdaptive } from '@/utils/adaptive';
import { formatAlert } from '@/utils/price';
import { sceneByHour, splitTtsChunks, startSpeak, stopSpeak } from '@/utils/tts';
import {
  beginReadSession,
  markSectionSeen,
  settleReadOnHide,
  settleReadStreakOnOpen,
  tickReadSession,
  getReadStreak,
  isTodayRead,
  migrateFromLearnStreak
} from '@/utils/readStreak';
import type { ReadSectionKind, ReadSession } from '@/utils/readStreak';
import { canPromptSubscribe, promptSubscribe, isSubscriptionStale } from '@/utils/subscribe';
import type { Briefing, CollectionItem, ScheduleEvent, TodoItem } from '@/types';
import { pushNotify } from '@/data/notifyLog';
import { useT, useLanguageStore } from '@/store/language';
import FlowNextSteps from '@/components/FlowNextSteps';
import DressingBuddy from '@/components/DressingBuddy';
import WeatherGlyph from '@/components/WeatherGlyph';
import type { LangKey } from '@/store/language';
import { readPrefs } from '@/utils/prefs';
// 天气展示收口（2026-12-03）：图标/文案/穿衣建议都从 weatherView 取，
// 不在页面里各拼一套（英文模式曾因数据层写死中文而整句出中文）
import {
  curveGeometry,
  dressBandText,
  dressExplain,
  dressTier,
  hourlySeries,
  nowPosition,
  todayRange,
  umbrellaVerdict,
  weatherGlyph,
  weatherLabel,
  weatherSpeech,
  type UmbrellaVerdict
} from '@/utils/weatherView';
import { detailSummary, dayLabelOf, type WeatherDetailDay } from '@/utils/weatherDetail';
// 天气卡第二层（逐小时曲线 / 穿衣依据）的展开态：默认收起，会话内记忆
import { readWeatherFold, writeWeatherFold } from '@/utils/weatherFold';
import { loadWeatherDetail } from '@/services/cloud';
import shareCover from '@/assets/share-cover.jpg';
// 穿衣行的小人：档位与文案同源（weatherView.dressTier / dressAdvice 共用 DRESS_BANDS），
// 纯 View/CSS 绘制，不引图片（原 14px 衣服图标已被它取代）。
// 订阅模板 id 集中配置（上线三件事）：空串 = 未配置，promptSubscribe 内部 noop
import { SUBSCRIBE_CONFIGURED, SUBSCRIBE_TEMPLATE_ID } from '@/config/subscribe';
import styles from './index.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';
/** H5 预览端底部有 50px TabBar，输入栏需避让 */
const isH5 = process.env.TARO_ENV === 'h5';

/** 设计 px → rem 换算（内联 style 专用）。
 *
 *  依据 src/app.scss 的 `html { font-size: calc(min(100vw, 500PX) / 20) }`：
 *  750 设计宽 = 20rem，故 1 设计 px = 1/37.5 rem（与 .module.scss 里
 *  `24rpx → 0.64rem` 的编译结果精确一致）。
 *
 *  ⚠️ 为什么需要它：内联 style 里写 `rpx` 是**无效 CSS**——浏览器不认该单位，
 *  整条声明被丢弃（不是留个错值）。AGENTS.md 3.3 陷阱二有实测：晨报记账卡片的
 *  金额大字号与内外边距在 H5 上曾因此全部失效。.module.scss 里的 rpx 不受影响
 *  （pxtransform 编译期处理），只有内联 style 必须走这里换算成 rem。
 *  ⚠️ 不要改用 Taro.pxTransform：它按 1/20 rem 换算，在本项目会放大一倍。 */
const DESIGN_PX_PER_REM = 750 / 20;
const r2r = (n: number): string => `${(n / DESIGN_PX_PER_REM).toFixed(5)}rem`;

/** 订阅消息模板 ID：从 src/config/subscribe.ts 集中读取（未配置为空串时 promptSubscribe noop） */

/** F-04 晨报当日缓存 key：{ date: 'YYYY-MM-DD', data: Briefing }，同日二次进入秒开 */
const BRIEFING_CACHE_KEY = 'briefingDailyCache';
/** 带伞三态 → 文案 key。结论必须落到一句人话，不能只丢一个概率让用户自己算 */
const UMBRELLA_KEY: Record<UmbrellaVerdict, LangKey> = {
  yes: 'briefing.umbrellaYes',
  maybe: 'briefing.umbrellaMaybe',
  no: 'briefing.umbrellaNo'
};
/** X8 连读徽章 storage key：{ last: 'YYYY-MM-DD', count: n }，进页即记当天 */
const BRIEF_STREAK_KEY = 'mb-brief-streak';

/**
 * F92：收藏 → 待办（2026-11-21）。
 * 晨报的「收藏精选」此前只展示，看完即止；这里给它一个出口。
 * 与其他写路径一致：writePlan 会吞掉 storage 异常，必须**回读**确认真的落盘，
 * 否则「已加入待办」就是假的。
 */
function addDigestAsTodo(text: string): 'ok' | 'duplicate' | 'fail' {
  const title = text.trim().slice(0, 60);
  if (!title) return 'fail';
  const plan = readPlan();
  // 幂等：同一收藏重复点击不再塞第二条（用户看不到 id，只能按标题+来源判重）
  if (plan.todos.some((item) => item.title === title && item.source === '晨报收藏')) return 'duplicate';
  const todo = {
    id: nextId('todo'),
    title,
    status: 'confirmed' as const,
    source: '晨报收藏',
    createTime: new Date().toISOString()
  };
  plan.todos.push(todo);
  writePlan(plan);
  return readPlan().todos.some((item) => item.id === todo.id) ? 'ok' : 'fail';
}

/**
 * 计划指纹：当日缓存是否还有效的判据（2026-12-03）。
 *
 * 真实账号实测的缺陷：早上缓存了「今天没有日程」，用户在日历里加了 4 条，回到晨报
 * **仍然显示没有日程**；删掉 3 条，晨报还显示旧的 4 条。原因是缓存只按「日期」判命中，
 * 一天之内计划怎么变都不失效 —— 用户看到的是过期的晨报，且没有任何提示。
 *
 * 为什么不监听事件总线：H5 的 tab 页都常驻，但冷启动/直接落在晨报页时没人发事件；
 * 指纹是「读的时候当场比」，不依赖谁先挂载。
 *
 * 口径：id + 开始时刻 + 标题（日程）/ id + 到期 + 状态 + 标题（待办）。
 * 加、删、改时间、改标题、勾选完成都会让指纹变化 ⇒ 缓存判为未命中 ⇒ 重新拉一次。
 * getBriefing 是纯数据库读取（云函数内无 LLM 调用），重拉成本可接受。
 */
function planFingerprint(): string {
  const plan = readPlan();
  const events = (plan.events || []).map((e) => `${e.id}@${e.startTime}~${e.title}`).join(',');
  const todos = (plan.todos || []).map((x) => `${x.id}@${x.dueDate || ''}~${x.status || ''}~${x.title}`).join(',');
  return `${events}#${todos}`;
}

/** 读当日晨报缓存：跨日、损坏、或计划已变（指纹不符）时视为未命中 */
function readBriefingCache(): Briefing | null {
  try {
    const raw = Taro.getStorageSync(BRIEFING_CACHE_KEY) as
      | { date?: string; data?: Briefing; fp?: string }
      | undefined;
    if (!raw || raw.date !== dayjs().format('YYYY-MM-DD') || !raw.data) return null;
    // 老格式（无 fp）一律当未命中：否则升级后的第一次打开仍会拿到过期快照
    if (raw.fp !== planFingerprint()) {
      // 顺手清掉，别让它继续占着 storage 并在下次被误判
      Taro.removeStorageSync(BRIEFING_CACHE_KEY);
      return null;
    }
    return raw.data;
  } catch (err) {
    console.warn('[BriefingPage] read briefing cache failed:', err);
  }
  return null;
}

/** 写晨报当日缓存（失败仅静默，不影响主流程）；一并记住写入时的计划指纹 */
function writeBriefingCache(data: Briefing) {
  try {
    Taro.setStorageSync(BRIEFING_CACHE_KEY, { date: dayjs().format('YYYY-MM-DD'), data, fp: planFingerprint() });
  } catch (err) {
    console.warn('[BriefingPage] write briefing cache failed:', err);
  }
}

/**
 * X8 连读徽章：本地统计「连续打开晨报页」天数。
 * 算法：今天已记（last=今天）→ 原样返回；last=昨天 → count+1；否则（首次/断档）→ 重置 1。
 * 与 readStreak（有效阅读打卡）相互独立：本徽章只看「有没有来」，门槛低（≥2 天即显示）。
 */
function bumpBriefStreak(): number {
  try {
    const today = dayjs().format('YYYY-MM-DD');
    const yesterday = dayjs().subtract(1, 'day').format('YYYY-MM-DD');
    const raw = Taro.getStorageSync(BRIEF_STREAK_KEY) as { last?: string; count?: number } | undefined;
    if (raw && raw.last === today) {
      return typeof raw.count === 'number' && raw.count > 0 ? raw.count : 1;
    }
    const prev = raw && raw.last === yesterday && typeof raw.count === 'number' && raw.count > 0 ? raw.count : 0;
    const count = prev + 1;
    Taro.setStorageSync(BRIEF_STREAK_KEY, { last: today, count });
    return count;
  } catch (err) {
    console.warn('[BriefingPage] brief streak failed:', err);
    return 0;
  }
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** 阅读计时心跳间隔（毫秒）：前台累计停留时长，30s 阈值下 5s 心跳精度足够且开销小 */
const READ_TICK_INTERVAL_MS = 5000;
/** 习惯自动挪动后 toast 的展示时长（毫秒）：与「5 秒撤销」窗口一致 */
const HABIT_TOAST_MS = 5000;
/** U-01 骨架屏延迟：加载超过该时长才显示骨架（防快速命中缓存时闪烁） */
const SKELETON_DELAY_MS = 300;

/* 桌面右栏只放**左栏没有的**入口（购物清单、全网搜索）。
   标签复用 mine.grid* 键（与「我的」宫格同一份功能名录）。
   记账/学习/旅行在 DesktopNav 里已有，重复一遍只是让右栏变成第二份导航。
   2026-12-10：图标由 emoji（🛒 🔍）换成同一套线稿的几何键；🔍 直接复用页头「搜索」同一枚。 */
const TOOL_TILES = [
  { icon: 'cart', label: 'mine.gridShopping', url: '/pages/shopping/index' },
  { icon: 'search', label: 'mine.gridSearch', url: '/pages/search/index' }
] as const;

/** 桌面端左侧栏导航（2026-10-27 参考稿改版）。
 *
 *  ⚠️ **不再自己写一份列表**：直接取 `DesktopNav` 的 `NAV_MAIN`/`NAV_MORE`（全站桌面
 *  左栏的唯一数据源），再插入晨报页专属的「行情」。
 *  2026-10-29 巡检的根因就是这里有第二份列表、且只有 6 项 —— 桌面用户在晨报页
 *  找不到学习/运动/省钱/记账，而换到别的页又能看到，同一台机器上两套导航。
 *
 *  顺序：主导航 8 项 → 行情（晨报页专属，二级页）→ 设置/我的。
 *  账号类入口一律收尾（手机 tabBar 与 DesktopNav 也都是「我的」结尾）。
 *  第一项是当前页（晨报），点击不动作。 */
const TRADE_ITEM: NavItem = {
  key: 'trade',
  icon: 'trade',
  labelKey: 'briefing.navTrade',
  url: '/pages/trade/index',
  tab: false
};
const SIDE_NAV: NavItem[] = [...NAV_MAIN, TRADE_ITEM, ...NAV_MORE];

/** PR-2：定位失败类别 → toast 文案 key（拒绝 / 永久拒绝 / 非安全上下文 / 超时 / 不可用 / 不支持） */
const LOCATE_FAIL_KEY: Record<LocateFailReason, LangKey> = {
  denied: 'briefing.locateDenied',
  blocked: 'briefing.locateFailBlocked',
  insecure: 'briefing.locateFailInsecure',
  timeout: 'briefing.locateFailTimeout',
  unavailable: 'briefing.locateFailUnavailable',
  unsupported: 'briefing.locateFailUnsupported'
};

function BriefingPage() {
  const t = useT();
  const lang = useLanguageStore((s) => s.lang);
  /* 收件箱未读数（2026-12-10）：与桌面左栏同一个 hook、同一个键 —— 不许在本页另算一套。
     0 时徽标不渲染；1–999 显示数字；>99 显示「99+」。 */
  const inboxPending = useInboxPending();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  /** 运动快照（F74d）：与 briefing 解耦的独立 state，每次 useDidShow 同步重读本地。
   *  为什么不同步塞进 briefing：运动数据在本地 storage（sportRuns），进 briefing 缓存
   *  会被当日快照冻住 —— 早上跑完步，中午回到晨报还是「本周 0 次」。
   *  null 语义：**一条记录都没有，或健康数据同意已撤回** ⇒ 整块不渲染。 */
  const [sportBrief, setSportBrief] = useState<SportBrief | null>(null);
  /* 搜索结果定位（P1）：URL query 参数，数据到位后滚动 + 短暂高亮；找不到给常驻空态。 */
  const router = useRouter();
  const todoExists = useCallback(
    (id: string) => (briefing?.todos || []).some((todo) => todo.id === id),
    [briefing]
  );
  const { focus, missing: focusMissing, highlightId } = useSearchFocusLocate(router.params, !!briefing, todoExists);
  /** 每日回顾（flomo 模式）：≥30 天前的随机一条旧收藏；null = 不渲染 */
  const [memoryFlash, setMemoryFlash] = useState<CollectionItem | null>(null);
  /** 「今日已读完」判据（Kagi 定版模式）：今日浏览过热点（browseHistory 由热点页写入）。
   *  每次进页面现读 —— 不做 state，避免阅读后要等重渲染才亮。 */
  const viewedToday = useMemo(() => {
    try {
      const list = Taro.getStorageSync('browseHistory') as Array<{ viewedAt?: string }> | '';
      if (!Array.isArray(list)) return false;
      // 本地日（dayKey），不是 UTC 日：toISOString().slice(0,10) 在北京 00:00–08:00
      // 会算成「昨天」，读完的条目过 08:00 徽章就消失。
      // viewedAt 存的是 UTC ISO，先还原成时刻再取**本地**日期，跨时区读写口径才一致。
      const today = dayKey();
      return list.some((h) => typeof h.viewedAt === 'string' && dayKey(new Date(h.viewedAt)) === today);
    } catch {
      return false;
    }
    // briefing 仅作重算钥匙（数据变了页面会重渲染，此时重读一次历史开销可忽略）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefing]);
  const intelCount = briefing?.intel?.intelItems?.length ?? 0;
  // U-05：degraded 只由 cloud.ts 的失败 catch 置位；此时 intelCount=0 是「没取到」，
  // 不是「今天是 0 条」，概览与空态都不能按 0 渲染。
  const intelFailed = Boolean(briefing?.intel?.degraded);

  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());
  const [isSpeaking, setIsSpeaking] = useState(false);
  const { profile, init, refreshUsage } = useUserStore();
  // U-01 骨架屏：首屏加载 >300ms 才显示（briefing 到位后熄灭，下拉刷新有旧内容不闪骨架）
  const [showSkeleton, setShowSkeleton] = useState(false);
  const skeletonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 加载失败态。必须与「真空态」分开：
   * 原来 catch 里只 toast 一句、briefing 仍为 null → 页面落进 !hasContent 分支，
   * 显示的却是「今天还没有安排 / 去收件箱粘贴」。断网时用户被告知今天没安排，
   * 照做也救不回来，而 toast 1.5 秒后连失败痕迹都没有（2026-10-24）。
   * 判据只在「请求失败且手上没有任何旧数据」时成立；有缓存就先展示缓存。
   */
  const [loadError, setLoadError] = useState(false);

  /* ---------------- X8 连读徽章 + X6 周末轻量版用户偏好（进页读取一次） ---------------- */
  const [briefStreak] = useState(() => bumpBriefStreak());
  // X6 用户偏好覆盖：weekendEdition=false 时不显示横幅、不做展示侧减量（生成侧标记保留但被忽略）
  const [prefsWeekendEdition] = useState(() => readPrefs().weekendEdition);
  // X4 订阅临期续订提醒条：用户关闭后本次会话内不再显示（state 即可，不落 storage）
  const [renewBarHidden, setRenewBarHidden] = useState(false);

  /* ---------------- v2.1 每日读晨报连续（streak 改挂晨报） ---------------- */
  // 阅读会话内存态（不入 storage）：只存 ref，避免心跳 setInterval 闭包读到过期 state
  const readSessionRef = useRef<ReadSession | null>(null);
  const readTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [readStreak, setReadStreak] = useState(0);
  const [todayRead, setTodayRead] = useState(false);
  // 会话序号：每次 useDidShow 递增，作为区块上报 effect 的触发钥匙
  // （否则「返回页面」时会话重建但 briefing 未变，effect 不重跑 → 区块曝光丢失）
  const [readSessionEpoch, setReadSessionEpoch] = useState(0);

  /* ---------------- v2.1 习惯自动守护（增量 3） ---------------- */
  // 待还原的守护记录（自动挪动且未撤销、仍在撤销窗口内）
  const [guardRecords, setGuardRecords] = useState<HabitGuardRecord[]>([]);
  // 高风险转方案（交 PlanProposalCard 走既有 S-01~S-04 确认链路）
  const [habitProposal, setHabitProposal] = useState<PlanProposal | null>(null);
  // 自动挪动后的 toast（5 秒内可撤销，同 memory 撤销模式）
  const [habitToast, setHabitToast] = useState<HabitGuardRecord | null>(null);
  const habitToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // briefing 引用：useDidShow 时可能尚未拿到最新 briefing，用 ref 兜住「返回页面」场景
  const briefingRef = useRef<Briefing | null>(null);
  /**
   * ★ 2026-11-29 手动刷新的 in-flight 守卫。
   * 改前行为：🔄 按钮直接 `loadBriefing(true)`，**没有并发守卫** ⇒ 连点几下就并发触发
   * 多个 apiGetBriefing（云函数被重复调用、响应乱序时后到的旧响应会覆盖新数据）。
   * 参照 library 页 218 / 579-580 的 refreshingRef 模式（同一仓已有先例）。
   */
  const refreshingRef = useRef(false);


  // 转发分享（F30）：带品牌分享封面
  // 标题 AI 显式标识须门控（合规硬门槛）：仅订阅档 AI 启用且未降级才挂「AI 整理｜」前缀，
  // 与免责页脚（common.disclaimerAI）同一口径；免费档/降级档转发不得声称 AI 整理 ——
  // 免费档情报来自公开 RSS 的本地分组、全程无 LLM，署 AI 名即对功能能力的虚假陈述。
  useShareAppMessage((res) => {
    // 单条情报转发（2026-10-24 对标 weapp-benchmark P1-2）：IntelItemRow 的 Button
    // open-type='share' 带 data-intel-title/url；命中 dataset 时转发该条原文标题，
    // 无 dataset（右上角菜单转发整页）走下方原品牌封面逻辑。
    // 条目文本是 RSS 原标题（LLM 只产组导语、不产条目），不涉及 AI 生成内容标识，故不挂 AI 前缀。
    const ds = (res?.target as { dataset?: { intelTitle?: string; intelUrl?: string } } | undefined)
      ?.dataset;
    if (ds?.intelTitle) {
      return { title: ds.intelTitle, path: '/pages/briefing/index' };
    }
    return {
      title: t(intelResolved.aiEnabled && !intelResolved.degraded ? 'share.titleAI' : 'share.title', { title: t('share.title') }),
      path: '/pages/briefing/index',
      imageUrl: shareCover
    };
  });

  /**
   * 守护结算串行化（in-flight 互斥）。
   *
   * 为什么必须有：`useDidShow` 与 `loadBriefing` 的完成回调在冷启动 / 下拉刷新时几乎同时触发，
   * 而 `guardHabitsOnOpen` 内部要 `await` 远端写库。两次并发规划会各自生成**不同 id** 的记录，
   * 于是 `commitHabitGuards` 的「按记录 id 幂等」完全失效 —— 结果是同一次冲突被重复写入两次、
   * 用户收到两条站内信、还会弹两次「已守护」。
   *
   * 用 promise 链把结算排成队列（而不是直接丢弃后一次）：
   * 后一次必然在前一次**提交完成之后**才规划，届时规划器已能看到「同习惯同日已守护」而自动跳过；
   * 若前一次因写库失败未提交，后一次会重新规划 —— 正好等价于重试，不会丢守护。
   */
  const guardQueueRef = useRef<Promise<void>>(Promise.resolve());

  /**
   * 习惯自动守护惰性结算（与 settleReadStreakOnOpen 同构）：进页面 / 刷新晨报后调用。
   * - 低风险 → 自动挪动（记录 + 站内信），此处 toast + 5s 撤销，并尽力经既有写库通道落库；
   * - 高风险 → 生成提案交 PlanProposalCard，绝不自动挪动。
   * 逻辑全部在 utils/habit.ts（纯函数），此处只做事件翻译。
   */
  const runHabitGuard = useCallback((events: ScheduleEvent[]) => {
    const task = guardQueueRef.current.then(async () => {
      try {
        const outcome = guardHabitsOnOpen(events);
        if (outcome.autoMoved.length > 0) {
          // 顺序很重要：**先落库、确认成功后再登记本地记录与站内信**。
          // 反过来的话，写库失败会留下「已守护」记录与站内信，让用户以为日程已经改好，实际却没有。
          const payload: PlanApplyEvent[] = outcome.autoMoved.map((r) => ({
            eventId: r.eventId,
            title: r.title,
            startTime: r.toTime
          }));
          // 注意：apiApplyPlan 内部已 catch，**不会 reject**，所以必须检查返回值的 ok 而不是挂 .catch
          const result = await apiApplyPlan({ events: payload });
          if (result.ok) {
            commitHabitGuards(outcome.autoMoved);
            setHabitToast(outcome.autoMoved[0]);
            if (habitToastTimerRef.current) clearTimeout(habitToastTimerRef.current);
            habitToastTimerRef.current = setTimeout(() => setHabitToast(null), HABIT_TOAST_MS);
          } else {
            // 落库失败：不记录、不通知、不提示成功；下次进页面重新规划即等价于重试
            console.warn('[BriefingPage] habit guard apply failed, skipped recording');
          }
        }
        if (outcome.proposals.length > 0) {
          // 已有未处理的方案时不覆盖（避免打断用户就地改时段）
          setHabitProposal((prev) => prev ?? buildPlanProposal(outcome.proposals, events));
        }
        setGuardRecords(listRestorableRecords());
      } catch (err) {
        console.warn('[BriefingPage] guardHabitsOnOpen failed:', err);
      }
    });
    // 队列自身永不 reject：否则一次异常会让后续所有结算被永远跳过
    guardQueueRef.current = task.catch(() => {});
    return guardQueueRef.current;
  }, []);

  /**
   * 拉取晨报。F-04 当日缓存：非强制时先读当日快照（秒开，不发网络）；
   * 手动刷新（下拉刷新/重新定位）传 force=true 跳过缓存重拉。
   */
  const loadBriefing = useCallback(
    async (force = false) => {
      if (!force) {
        const cached = readBriefingCache();
        if (cached) {
          setBriefing(cached);
          briefingRef.current = cached;
          // 缓存命中同样要做习惯守护惰性结算（幂等）
          runHabitGuard(cached.events || []);
          // 打开晨报即记存档（同日覆盖；写失败只告警不连累主流程）
          recordBriefingArchive(cached);
          return;
        }
      }
      try {
        // 首屏尚无内容时才武装骨架定时器：>300ms 显示骨架，快速命中缓存则不显示
        if (!briefingRef.current) {
          if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
          skeletonTimerRef.current = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS);
        }
        const data = await apiGetBriefing();
        setBriefing(data);
        briefingRef.current = data;
        setLoadError(false);
        writeBriefingCache(data);
        recordBriefingArchive(data);
        // 取得最新日程后立即守护（幂等，重复调用无副作用）
        if (data) runHabitGuard(data.events || []);
      } catch (err) {
        console.error('[BriefingPage] loadBriefing failed:', err);
        // 手上已有旧数据（缓存命中/下拉刷新）时只 toast，不把整页换成失败态；
        // 一屏都没有数据时才进入失败态，并给一个能真正重试的按钮。
        if (!briefingRef.current) setLoadError(true);
        Taro.showToast({ title: t('briefing.loadFailed'), icon: 'none' });
      } finally {
        if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
        skeletonTimerRef.current = null;
        setShowSkeleton(false);
      }
    },
    [t, runHabitGuard]
  );

  /**
   * ★ 2026-11-29 手动刷新（🔄 按钮）的入口。
   *
   * 改前行为：按钮直接 `loadBriefing(true)`，**无 in-flight 守卫** ⇒ 连点会并发触发
   * 多个 apiGetBriefing（云函数被重复调用；响应乱序时旧响应会覆盖新数据）。
   * 现在有 refreshingRef 守卫：已经在飞就直接返回。
   */
  const handleRefreshBriefing = useCallback(async () => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      await loadBriefing(true);
    } finally {
      refreshingRef.current = false;
    }
  }, [loadBriefing]);

  /**
   * 突发可见性（2026-11-19）：BurstBanner 只在打开页面时评估一次，
   * 用户停留在晨报页时突发新闻进来了也看不见。页面可见时每 10 分钟静默重取一次，
   * force=true 跳过当日缓存；归档写入按日去重，重复调用无副作用。
   */
  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void loadBriefing(true);
      }
    }, 10 * 60 * 1000);
    return () => clearInterval(timer);
  }, [loadBriefing]);

  /* ---------------- C-02 位置权限：功能触发式授权（App 启动严禁弹窗） ---------------- */
  const [locating, setLocating] = useState(false);
  const [showLocDialog, setShowLocDialog] = useState(false);
  const [locDeniedBar, setLocDeniedBar] = useState(false);

  /** PR-2：按失败类别给文案；weapp 永久拒绝立即升级为「去设置」提示条，不等 3 次 */
  const reportLocateFailure = useCallback(() => {
    const reason = getLastLocateFailure() ?? 'denied';
    setLocDeniedBar(isDeniedDegraded('location') || (isWeapp && reason === 'blocked'));
    Taro.showToast({
      title: t(LOCATE_FAIL_KEY[reason]),
      icon: 'none',
      duration: reason === 'insecure' ? 4000 : 2000
    });
  }, [t]);

  /** 真正发起定位：locateCity 内部有权限闸门，未授权返回 null，不抛错 */
  const runLocate = async () => {
    setLocating(true);
    const city = await locateCity();
    setLocating(false);
    if (city) {
      setLocDeniedBar(false);
      Taro.showToast({ title: t('briefing.located') + city, icon: 'none' });
      loadBriefing(true);
    } else {
      reportLocateFailure();
    }
  };

  /** 点击定位按钮（唯一触发点）：未询问/曾拒绝 → 弹应用内说明弹窗；已同意 → 直接定位 */
  const handleLocate = async () => {
    if (locating) return;
    if (shouldShowDialog('location')) {
      setShowLocDialog(true);
      return;
    }
    // 连续拒绝达上限：不再弹窗，降级为轻量提示条 +「去设置开启」
    if (isDeniedDegraded('location')) {
      setLocDeniedBar(true);
      return;
    }
    const ok = await ensurePermission('location');
    if (!ok) {
      reportLocateFailure();
      return;
    }
    await runLocate();
  };

  /** 弹窗「同意并开启」：拉起系统授权（H5 由浏览器原生弹窗接管） */
  const handleLocAgree = async () => {
    setShowLocDialog(false);
    const ok = await ensurePermission('location');
    if (!ok) {
      reportLocateFailure();
      return;
    }
    await runLocate();
  };

  /** 弹窗「暂不使用」/ 点遮罩：记一次拒绝并展示提示条；第 3 次起不再弹窗，仅保留提示条 */
  const handleLocCancel = () => {
    setShowLocDialog(false);
    recordPermissionResult('location', false);
    setLocDeniedBar(true);
  };

  /** 提示条「去设置开启」：weapp 跳系统设置；H5 无此能力，提示平台不支持 */
  const handleOpenLocSetting = async () => {
    const ok = await openAppSetting('location');
    if (!ok) {
      // H5 没有系统设置页可跳（openAppSetting 直接 return false）。降级态若只提示
      // 「平台不支持」，≥3 次拒绝后用户永远走不回授权流程 —— 清零拒绝计数并重新弹说明框。
      if (!isWeapp) {
        resetPermissionDenials('location');
        setLocDeniedBar(false);
        setShowLocDialog(true);
        return;
      }
      Taro.showToast({ title: t('perm.platformUnsupported'), icon: 'none' });
      return;
    }
    // 从设置返回后重新对账：已授权则收起提示条
    setLocDeniedBar(isDeniedDegraded('location'));
  };

  /* ---------------- 桌面三栏：≥1024px 时放开面板限宽（app.scss body.briefing-desktop） ---------------- */
  // 仅 H5 生效（weapp 无 document/matchMedia）。tab 页切走只触发 didHide 不卸载，
  // 所以 show/hide 也要挂一下，避免别的 tab 页被撑宽。
  const desktopMqRef = useRef<MediaQueryList | null>(null);
  useEffect(() => {
    if (!isH5 || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    desktopMqRef.current = mq;
    const apply = () => {
      if (mq.matches && isPageForeground('pages/briefing/index')) document.body.classList.add('briefing-desktop');
      else document.body.classList.remove('briefing-desktop');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      document.body.classList.remove('briefing-desktop');
    };
  }, []);

  // 站内通知：晨报真正拿到数据才记一条。
  // 2026-11-26：去重键从「日期」改成**内容指纹** —— 原来跨日一律重推，
  // 同一批日程/情报连着几天推 N 遍（外部对标 OPT-01）。现在同内容只记一次，
  // 内容变了（新增日程/情报）才会再提醒。指纹只取可读标题，不含时间戳。
  useEffect(() => {
    if (!briefing) return;
    const parts = [
      ...(briefing.events || []).map((e) => e.title),
      ...(briefing.todos || []).map((td) => td.title),
      ...(briefing.intel?.intelItems || []).map((it) => it.text)
    ];
    let h = 5381;
    const raw = parts.join('\u0001');
    for (let i = 0; i < raw.length; i++) h = ((h << 5) + h + raw.charCodeAt(i)) & 0x7fffffff;
    const contentKey = h.toString(36);
    const n = (briefing.events || []).length;
    pushNotify({
      kind: 'briefing',
      title: t('notify.briefingTitle'),
      desc: n > 0 ? t('notify.briefingDesc', { n }) : t('notify.briefingDescEmpty'),
      dedupeKey: `briefing:${contentKey}`
    });
    // t 故意不进依赖：它每次渲染都可能换引用，进依赖会让这个 effect 反复跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefing]);

  /* 站内提醒：日程开始前 60 分钟记一条通知（同日同日程只记一次）。
     H5 没有后台推送，所以这里只保证「打开网站时」能看到；文案里不冒充已推送。 */
  useEffect(() => {
    if (!briefing) return;
    const now = Date.now();
    for (const e of briefing.events || []) {
      if (e.status !== 'confirmed') continue;
      const start = dayjs(e.startTime).valueOf();
      if (!Number.isFinite(start)) continue;
      const diff = Math.round((start - now) / 60000);
      if (diff < -5 || diff > 60) continue;
      pushNotify({
        kind: 'reminder',
        title: t('notify.reminderTitle', { title: e.title }),
        desc:
          diff <= 0
            ? t('notify.reminderDescNow', { time: dayjs(e.startTime).format('HH:mm') })
            : t('notify.reminderDescSoon', { n: diff, time: dayjs(e.startTime).format('HH:mm') }),
        dedupeKey: `remind:${e.id}:${dayjs(e.startTime).format('YYYY-MM-DD')}`
      });
    }
    // t 同上面的理由不进依赖；dedupeKey 保证重复执行只写一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefing]);

  useEffect(() => {
    init();
    loadBriefing();
    // 每日回顾（竞品倒推 2026-10-25，flomo/Readwise 模式）：拉收藏，挑一条 ≥30 天前的做
    // 「与过去的收藏不期而遇」。失败静默（无回顾卡，不打扰）；不足 30 天的收藏不算 ——
    // 太新的没有「回望」感，等于普通收藏列表。
    apiGetLibrary()
      .then((list) => {
        const cutoff = Date.now() - 30 * 86400 * 1000;
        const old = list.filter((c) => {
          const ts = Date.parse(c.createTime || '');
          return Number.isFinite(ts) && ts < cutoff;
        });
        if (old.length > 0) setMemoryFlash(old[Math.floor(Math.random() * old.length)]);
      })
      .catch((err) => console.warn('[BriefingPage] memory flash load failed:', err));
    // 仅挂载执行一次：init 为 store 动作，loadBriefing 为 useCallback；语言切换无需重跑拉取，故二者都不列入 deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------------- v2.1 阅读计时与结算 ---------------- */
  /** 停掉前台心跳定时器（幂等） */
  const stopReadTimer = () => {
    if (readTimerRef.current !== null) {
      clearInterval(readTimerRef.current);
      readTimerRef.current = null;
    }
  };

  /**
   * 进入前台：先做一次性迁移标记 + 惰性补算（昨日漏打卡 / 发冻结卡），再新建会话并启动心跳。
   * 用 useDidShow（Taro 双端一致：weapp 页面显示 / H5 visibilitychange）。
   */
  useDidShow(() => {
    stopSpeak();
    // 运动（F74d）：同步读本地 storage，零网络零异步 —— 与自选股/记账同一时机，
    // 保证「跑完步回到晨报」能看到本周数字变化，而不是被当日缓存冻住。
    // ★ 撤回健康数据单独同意后必须整块不出现：闸门放在这里，不能只靠运动页自己藏。
    setSportBrief(hasHealthConsent() ? buildSportBrief(readRuns(), readGoalKm(), Date.now()) : null);
    // 桌面三栏：从别的 tab 回到晨报页时恢复面板限宽豁免（卸载不发生，必须在 show 里补挂）
    if (isH5 && desktopMqRef.current?.matches && isPageForeground('pages/briefing/index')) {
      document.body.classList.add('briefing-desktop');
    }
    // 首次进入标记旧 learn streak 已归档（幂等，仅标记不迁移天数）
    migrateFromLearnStreak();
    const settled = settleReadStreakOnOpen();
    if (settled.frozenDates.length > 0) {
      Taro.showToast({ title: t('readStreak.freezeUsed'), icon: 'none', duration: 2500 });
    } else if (settled.grantedCards > 0) {
      Taro.showToast({ title: t('readStreak.freezeGranted', { n: settled.grantedCards }), icon: 'none', duration: 2500 });
    }
    setReadStreak(getReadStreak());
    setTodayRead(isTodayRead());
    readSessionRef.current = beginReadSession();
    setReadSessionEpoch((n) => n + 1);
    stopReadTimer();
    readTimerRef.current = setInterval(() => {
      if (readSessionRef.current) {
        readSessionRef.current = tickReadSession(readSessionRef.current);
      }
    }, READ_TICK_INTERVAL_MS);
    // 习惯自动守护：返回页面时用最近一份 briefing 惰性结算（幂等，关闭 autoGuard 时零副作用）
    runHabitGuard(briefingRef.current?.events || []);
  });

  // 离开页面/切后台：停播 + 暂停计时并结算（满足阈值则打卡、同日幂等）
  useDidHide(() => {
    stopSpeak();
    // 桌面三栏：切到别的 tab 页时立即收回面板限宽豁免（tab 页不卸载，光靠 cleanup 不够）
    if (isH5) document.body.classList.remove('briefing-desktop');
    setIsSpeaking(false);
    stopReadTimer();
    if (readSessionRef.current) {
      const res = settleReadOnHide(readSessionRef.current);
      readSessionRef.current = null;
      if (res.checkedIn) {
        const streak = getReadStreak();
        setReadStreak(streak);
        setTodayRead(true);
        Taro.showToast({ title: t('readStreak.toast', { n: streak }), icon: 'none', duration: 2500 });
        // 读完晨报即「签到成功」——这是订阅授权转化率最高的时机（PM 竞品分析 Top2）。
        // 仅自动弹一次（canPromptSubscribe 已保证：用户给过任何终态就收口，避免骚扰）。
        if (isWeapp && canPromptSubscribe()) {
          promptSubscribe(SUBSCRIBE_TEMPLATE_ID).then((s) => {
            if (s === 'accept') Taro.showToast({ title: t('briefing.subscribeOk'), icon: 'success' });
          });
        }
      }
    }
  });

  // 卸载兜底：清理定时器（防 H5 路由快速切换导致定时器泄漏）
  useEffect(
    () => () => {
      stopReadTimer();
      if (habitToastTimerRef.current) clearTimeout(habitToastTimerRef.current);
      if (skeletonTimerRef.current) clearTimeout(skeletonTimerRef.current);
    },
    []
  );

  /**
   * 待办的已勾选态必须从服务端状态回填。
   *
   * 缺陷：doneIds 初始化为空 Set，全文件从不读 briefing.todos[].status（类型在
   * src/types/index.ts:28 是 'confirmed' | 'pending' | 'done'）。后果是刚勾完的待办
   * 重进页面全部变回未勾选 —— 用户每天重复勾同一件事；语音播报（TTS 用
   * !doneIds.has(id) 过滤）还会把已完成的待办念出来。
   *
   * 依赖 briefing 引用而不是 todos 数组：刷新拿到新对象就重新对齐服务端真值；
   * 本地勾选只改 doneIds、不改 briefing，所以不会被这条 effect 回灌旧值。
   */
  useEffect(() => {
    if (!briefing) return;
    const done = (briefing.todos || []).filter((td) => td.status === 'done').map((td) => td.id);
    setDoneIds(new Set(done));
  }, [briefing]);

  /**
   * 区块曝光上报：**只在「真的渲染了」时上报**，而不是组件挂载即上报。
   * 用各区块现有的渲染条件判断（避免空区块也被计入曝光，破坏「≥2 个不同区块」语义）。
   */
  useEffect(() => {
    if (!readSessionRef.current || !briefing) return;
    const kinds: Array<{ kind: ReadSectionKind; shown: boolean }> = [
      { kind: 'schedule', shown: todaySchedule.length > 0 },
      // ⚠️ todos/digest 必须空值保护：briefing 可来自当日缓存（旧格式缺字段）或降级数据，
      // 裸访问 .length 缺字段即 TypeError 整页白屏。与下方 loadBriefing 的 (briefing.todos || []) 同口径。
      { kind: 'todo', shown: (briefing.todos?.length ?? 0) > 0 },
      { kind: 'fav', shown: (briefing.digest?.length ?? 0) > 0 },
      { kind: 'intel', shown: (briefing.intel?.intelItems?.length ?? 0) > 0 }
    ];
    kinds.forEach(({ kind, shown }) => {
      if (shown && readSessionRef.current) {
        readSessionRef.current = markSectionSeen(readSessionRef.current, kind);
      }
    });
    // todaySchedule 由 briefing 派生，briefing 变化已覆盖其重算；且它声明在本组件后段（约 650 行），
    // 渲染期在 deps 里引用会直接触发 TDZ 报错（TS2448/TS2454），故不列入；readSessionEpoch 保证每次进页面重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [briefing, readSessionEpoch]);

  usePullDownRefresh(async () => {
    await Promise.all([loadBriefing(true), refreshUsage()]);
    Taro.stopPullDownRefresh();
  });

  const handleGoSearch = () => {
    Taro.navigateTo({ url: '/pages/search/index' });
  };

  /** 待办勾选完成：走确定性写库接口，不经过 LLM 对话通道。 */
  const handleToggleTodo = async (todoId: string, title: string) => {
    const next = new Set(doneIds);
    const finishing = !next.has(todoId);
    if (finishing) next.add(todoId);
    else next.delete(todoId);
    // 状态变更不再经过 LLM 通道：LLM 只负责理解自然语言指令，不承担状态写入。
    // 先落库、成功才更新 UI —— 否则写失败时勾选态留在界面上，刷新后回退就是「假完成」。
    const res = await apiTodoSetStatus({
      id: todoId,
      status: finishing ? 'done' : 'confirmed'
    });
    if (!res.ok) {
      Taro.showToast({ title: t('common.saveFailed'), icon: 'none' });
      return;
    }
    setDoneIds(next);
    if (finishing) logActivity('✅', `完成待办：${title.slice(0, 14)}`);
  };

  /**
   * 点日程行 → 日历 tab（2026-12-03 巡检：同一列表里待办可点、日程点了没反应，
   * 是明确的死区）。日历页默认选中「今天」，日程本来就在今天，因此无需传参；
   * 编辑入口在日历页（点事件行可改时间/地点），不在这里重复造一套编辑器。
   */
  const handleOpenCalendar = () => {
    // tabBar 页只能 switchTab（navigateTo 会直接抛错）
    Taro.switchTab({ url: '/pages/calendar/index' }).catch(() => {
      // 失败不静默：用户点了没反应会以为是应用卡死
      Taro.showToast({ title: t('common.navFailed'), icon: 'none' });
    });
  };

  /** PRO 角标 / 免费档 CTA 点击：直达「会员中心」（2026-10-26 从「我的」页拆出） */
  const handleGoSubscribe = () => {
    Taro.navigateTo({ url: '/pages/membership/index' }).catch((err) => {
      // 理论上不会失败；兜底回「我的」页（订阅状态条仍在首屏，用户还能点进去）
      console.error('[BriefingPage] 跳转会员中心失败，回退「我的」:', err);
      Taro.switchTab({ url: '/pages/mine/index' }).catch(() => {
        /* 两条通道都失败才是真故障，上面已留痕 */
      });
    });
  };

  /** 订阅临期提醒条点击：force=true 手动触发（与页面常驻订阅按钮同一通道）。
   *  模板 id 跟随本页既有 SUBSCRIBE_TEMPLATE_ID（TODO 占位时 promptSubscribe 内部 noop，不弹不计数）。 */
  const handleRenewSubscribe = async () => {
    if (!SUBSCRIBE_CONFIGURED) {
      Taro.showToast({ title: t('briefing.subscribeUnavailable'), icon: 'none' });
      return;
    }
    const status = await promptSubscribe(SUBSCRIBE_TEMPLATE_ID, true);
    if (status === 'accept') {
      Taro.showToast({ title: t('briefing.subscribeOk'), icon: 'success' });
    } else if (status === 'ban') {
      Taro.showToast({ title: t('briefing.subscribeBanned'), icon: 'none' });
    }
    // reject / noop：不打扰用户
  };

  const todayEvents = (briefing?.events || []).filter((e) => dayjs(e.startTime).isSame(dayjs(), 'day'));
  /**
   * 今日时间线：今日日程 + 今日到期待办，按时间排序（用户需求：待办并入今日日程）。
   *
   * ⚠️ 2026-12-03（日程块 UI 巡检）：待办的 dueDate 可能**只有日期**（AI 提取的形状）。
   *   `hasTime:false` 的条目不能按 00:00 参与排序 —— 否则「交周报」会排到 09:00 的
   *   会议之前，时间列还显示成「00:00」，读起来像「这条任务在半夜」。
   *   所以：有时刻的按时间升序在前，无时刻（全天）的排在当天最后。
   */
  const todaySchedule = [
    ...todayEvents.map((e) => ({
      kind: 'event' as const,
      id: e.id,
      title: e.title,
      time: e.startTime,
      hasTime: true,
      location: e.location
    })),
    ...(briefing?.todos || [])
      // 类型谓词：把「filter 恰好滤掉了空 dueDate」这件事从**运行期巧合**升级成
      // 类型系统保证，否则下面只能靠 `todo.dueDate!` 非空断言 —— 一旦 filter 条件被改动，
      // 断言不会报错，运行期会静默把 undefined 当成时间塞进时间线。
      // 注：这里的 `todo` 原名 `t`，会遮蔽上面的 i18n `t`（useT()），已改名以免误调用。
      .filter((todo): todo is TodoItem & { dueDate: string } => Boolean(todo.dueDate) && dayjs(todo.dueDate).isSame(dayjs(), 'day'))
      .map((todo) => ({
        kind: 'todo' as const,
        id: todo.id,
        title: todo.title,
        time: todo.dueDate,
        hasTime: !isDateOnly(todo.dueDate),
        location: undefined as string | undefined
      }))
  ].sort((a, b) => {
    if (a.hasTime !== b.hasTime) return a.hasTime ? -1 : 1;
    return dayjs(a.time).valueOf() - dayjs(b.time).valueOf();
  });
  /**
   * 待办卡与摘要共用同一口径（2026-12-10）：later = 没进今日时间线的
   * 未排期 / 已逾期 / 以后到期。摘要的「今天没有日程和待办」只在 later 为空时成立。
   */
  const laterTodoModel = scopesOfLaterTodos(briefing?.todos);
  const laterTodos = laterTodoModel.later;
  /** 卡片范围提示：未排期 / 已逾期 / 以后各几项（只列非零项） */
  const laterScopeParts = [
    laterTodoModel.counts.unscheduled > 0
      ? t('briefing.todoScopeUnscheduled', { n: laterTodoModel.counts.unscheduled })
      : '',
    laterTodoModel.counts.overdue > 0
      ? t('briefing.todoScopeOverdue', { n: laterTodoModel.counts.overdue })
      : '',
    laterTodoModel.counts.upcoming > 0
      ? t('briefing.todoScopeUpcoming', { n: laterTodoModel.counts.upcoming })
      : ''
  ].filter(Boolean);

  /**
   * 今日「接下来」的那条日程（对标 Sunsama / Structured / Motion 的 Now/Next 头部）：
   * 取尚未结束的最近一条；缺 endTime 时按 DEFAULT_DURATION_MINUTES 推算，与 utils/schedule.ts 同口径。
   * ⚠️ 刻意**不**用 useMemo 缓存：它依赖 `Date.now()`，缓存会在 briefing 不变的这段时间里
   * 让「接下来 14:00」在 14:30 之后仍然显示 —— 比多算一次排序更糟。
   */
  const nowMs = Date.now();
  const nextEventToday =
    todayEvents
      .filter((e) => {
        const startMs = dayjs(e.startTime).valueOf();
        if (!Number.isFinite(startMs)) return false;
        const endMs = e.endTime ? dayjs(e.endTime).valueOf() : startMs + DEFAULT_DURATION_MINUTES * 60000;
        return endMs > nowMs;
      })
      .sort((a, b) => dayjs(a.startTime).valueOf() - dayjs(b.startTime).valueOf())[0] ?? null;

  /**
   * 头部问候 = 时间基调 + **内容事实**。修三件事（2026-10-24 视觉巡检截图发现）：
   * ① 原 `getGreeting()` 在 12–14 点固定说「下午的日程在这」、14–18 点说「别忘了待办清单」——
   *    当天没有日程/待办时这是**谎报**（截图里首屏只有情报，问候语却说日程在这）；
   * ② 原实现是硬编码中文，英文界面（lang='en'）也显示中文；
   * ③ 上市产品首屏都给「接下来是什么」，这里用同一行文字承载，不新增 UI 元素、不改布局。
   */
  const greetingHour = dayjs().hour();
  const greetingBaseKey =
    greetingHour < 6
      ? 'greet.night'
      : greetingHour < 11
        ? 'greet.morning'
        : greetingHour < 14
          ? 'greet.noon'
          : greetingHour < 18
            ? 'greet.afternoon'
            : 'greet.evening';
  const greetingBase = t(greetingBaseKey);
  const pendingTodayTodos = (briefing?.todos || []).filter(
    (td) => td.status !== 'done' && !!td.dueDate && dayjs(td.dueDate).isSame(dayjs(), 'day')
  ).length;
  /** 已完成待办：只算**今天到期**的（2026-12-04 修口径）。
      原实现只按 doneIds 计数，昨天完成、今天仍留在列表里的待办会被算进「今天已完成」。 */
  const doneTodayCount = (briefing?.todos || []).filter(
    (td) => doneIds.has(td.id) && !!td.dueDate && dayjs(td.dueDate).isSame(dayjs(), 'day')
  ).length;
  /** 「今天 N 条」的唯一口径：今日日程 + 今日未完成待办 + 今日情报（失败不计）。
      头行与概览 pill 原来各算一套（3 / 6），同一屏两个数字打架。 */
  const todayTotalCount =
    todaySchedule.length + pendingTodayTodos + (intelFailed ? 0 : intelCount);
  /**
   * 今天到底有没有「安排」。全 0 时概览卡要降级（2026-10-30）。
   * 原来无论有没有内容都画那张深色四格卡：日程 0 / 待办 0 / 已完成 0 —— 用整页最重的
   * 底色和最大的数字，去告诉用户「你什么都没做」。没有安排的日子应该轻描淡写，
   * 把版面让给唯一有内容的东西（今日情报）。
   */
  const hasAnyPlan = todaySchedule.length + pendingTodayTodos + doneTodayCount > 0;
  /**
   * 头部称呼：只在昵称「像人名」时才展示。
   * H5 会话链路里 nickname 可能回落到**邮箱**（视觉巡检截图实测：
   * `p***@example.test，中午好 · 今天没有安排`）。上市产品不会用邮箱称呼用户，
   * 这类值直接不展示、退化为纯问候；不动数据层（`updateSettings` 仍可写任意昵称）。
   *
   * 2026-12-03（真账号实测补）：手机号登录后**首帧** nickname 会回落到脱敏手机号
   * `21***32`（账号资料异步到手后才变成真实昵称）。原来只挡邮箱 ⇒ 首屏显示
   * 「21***32，晚上好」，30 个字符宽把标题撑成 3 行（实测 129px），随后又跳一下变成
   * 「主人，晚上好」。脱敏手机号不是称呼，一并挡掉。
   */
  const maskedPhone = /^\d{2,4}\*{2,4}\d{2,4}$/;
  const displayName =
    profile?.nickname && !profile.nickname.includes('@') && !maskedPhone.test(profile.nickname)
      ? profile.nickname
      : '';

  /**
   * 2026-12-03（日程块 UI 巡检实测）：原来把「时间基调 + 接下来哪条」拼成一个标题，
   * 长日程名下在 390 视口被撑成 **5 行 / 212px**（占首屏 25%），把今日日程整块挤出首屏
   * （第一行日程的 top≈748px）。现在：
   *   标题 = 只有时间基调（+昵称），恒为一行；
   *   事实（接下来 / 已结束 / 剩余待办）下移为一行副标题，单行省略。
   * 事实分支一个不少（C4 门禁仍按三个 greet.* 键校验），只是换了承载位置。
   */
  const headerGreeting = greetingBase;
  const headerSubline = !briefing
    ? // 数据未到（首帧骨架期）：事实副行留空，**不能**断言「今天没有安排」——
      // 那是把「还没加载」谎报成「确实没安排」，与本次修的问候语问题同源。
      ''
    : nextEventToday
      ? t('greet.next', {
          time: dayjs(nextEventToday.startTime).format('HH:mm'),
          title: nextEventToday.title
        })
      : todayEvents.length > 0
        ? t('greet.allDone')
        : pendingTodayTodos > 0
          ? t('greet.todoOnly', { n: pendingTodayTodos })
          : // 2026-10-30：没有安排时**不再往标题里追加「今天没有安排」**。
            // 下面那张概览卡（hasAnyPlan 为假时）已经写着「今天没有日程和待办 · 情报 3 条」，
            // 标题再补一句就是同一件事说两遍，还把标题顶成两行。
            '';
  /**
   * 首屏「有没有东西可看」的唯一判据 —— contentFade 只在它为真时挂载。
   * ⚠️ 情报（briefing.intel）必须计入：它渲染在 contentFade 内部（见 sectionIntel），
   * 而这里早前只看日程/待办/收藏，于是「今天没安排日程、但有情报/天气」的用户
   * 会看到空态卡「今天还没有安排」，整块情报凭空消失 —— 用户不会报错，
   * 只会以为这个产品没内容（2026-10-24 审计发现）。
   */
  const hasIntel =
    Boolean(briefing?.intel?.intelItems && briefing.intel.intelItems.length > 0) ||
    Boolean(briefing?.intel?.weather);
  /**
   * 降价提醒（P-01 时机②）也算「今天有内容」。
   *
   * ⚠️ 2026-12-01：此前晨报页**完全不渲染** briefing.priceAlerts ⇒
   *   「用户设了心理价位、记了价格，晨报里却一条提醒都没有」——
   *   云端算好了、推送通道也有，唯独页面不显示（PRD P-01 的验收项「晨报内出现一条提醒」未落地）。
   *   而且它必须计入 hasContent：只有降价提醒、没有日程待办的用户，
   *   否则会落进「今天还没有安排」空态，提醒照样看不见。
   */
  const hasPriceAlerts = (briefing?.priceAlerts?.length ?? 0) > 0;
  const hasContent =
    briefing &&
    (todaySchedule.length > 0 ||
      (briefing.todos?.length ?? 0) > 0 ||
      (briefing.digest?.length ?? 0) > 0 || hasIntel || hasPriceAlerts);

  /* ---------------- v2.1 习惯守护：入口与撤销 ---------------- */
  /** 把今日某条日程「设为习惯」（默认不开启自动守护，需用户到「我的」页显式开启） */
  const handleAddHabit = () => {
    if (todayEvents.length === 0) {
      Taro.showToast({ title: t('habit.addNoSchedule'), icon: 'none' });
      return;
    }
    Taro.showActionSheet({ itemList: todayEvents.map((e) => e.title) })
      .then((res) => {
        const ev = todayEvents[res.tapIndex];
        if (!ev) return;
        const dur = ev.endTime ? Math.max(30, dayjs(ev.endTime).diff(dayjs(ev.startTime), 'minute')) : undefined;
        createHabit({
          title: ev.title,
          preferredStart: dayjs(ev.startTime).format('HH:mm'),
          durationMinutes: dur,
          eventId: ev.id
        });
        Taro.showToast({ title: t('habit.addedToast', { title: ev.title }), icon: 'none' });
      })
      .catch(() => {
        /* 静默：showActionSheet 被用户取消时 reject，是正常操作而非错误；
           createHabit 自身已把习惯落本地，失败亦无 UI 反馈诉求 */
      });
  };

  /**
   * 撤销一次自动挪动。
   * 顺序：**先把日程真的改回原时段，远端成功后才在本地标记已撤销**。
   * 反过来的话，写库失败会让记录被标记 undone 而从「可还原」列表消失 ——
   * 用户既没能还原，也失去了重试入口。
   * @returns 'ok' 已还原 / 'expired' 记录不存在或已超窗口 / 'failed' 远端写入失败（可重试）
   */
  const undoGuard = async (recordId: string): Promise<'ok' | 'expired' | 'failed'> => {
    const target = listRestorableRecords().find((r) => r.id === recordId);
    if (!target) return 'expired';
    const result = await apiApplyPlan({
      events: [{ eventId: target.eventId, title: target.title, startTime: target.fromTime }]
    });
    if (!result.ok) {
      // 不改本地状态：记录仍留在「可还原」列表里，用户可重试
      console.warn('[BriefingPage] restoreHabitGuard failed, record kept for retry');
      return 'failed';
    }
    undoHabitGuard(recordId);
    return 'ok';
  };

  /** 撤销结果 → 提示文案（区分「超时」与「写入失败」，后者可重试） */
  const undoToastKey = (r: 'ok' | 'expired' | 'failed'): LangKey =>
    r === 'ok' ? 'habit.undoDone' : r === 'expired' ? 'habit.undoExpired' : 'habit.undoFailed';

  /** toast 内 5 秒撤销 */
  const handleUndoHabit = async () => {
    if (!habitToast) return;
    const r = await undoGuard(habitToast.id);
    Taro.showToast({ title: t(undoToastKey(r)), icon: 'none' });
    if (habitToastTimerRef.current) clearTimeout(habitToastTimerRef.current);
    setHabitToast(null);
    setGuardRecords(listRestorableRecords());
  };

  /** 提示条内一键还原（24h 撤销窗口内） */
  const handleRestoreGuard = async (recordId: string) => {
    const r = await undoGuard(recordId);
    Taro.showToast({ title: t(undoToastKey(r)), icon: 'none' });
    setGuardRecords(listRestorableRecords());
  };

  const handleRestoreAllGuards = async () => {
    const list = listRestorableRecords();
    let okCount = 0;
    // 串行还原：避免同时打多个写请求，也让失败的那条能被独立识别
    for (const r of list) {
      if ((await undoGuard(r.id)) === 'ok') okCount += 1;
    }
    const key: LangKey = okCount > 0 ? 'habit.undoDone' : 'habit.undoFailed';
    Taro.showToast({ title: t(key), icon: 'none' });
    setGuardRecords(listRestorableRecords());
  };

  /** 批准习惯方案：透传 apiApplyPlan 落库（复用 S-01 既有确认链路） */
  const handleApproveHabitProposal = async (events: PlanApplyEvent[]) => {
    if (events.length === 0) return;
    const result = await apiApplyPlan({ events, count: events.length });
    if (result.ok) {
      Taro.showToast({ title: t('plan.savedToast', { n: result.saved }), icon: 'success' });
      setHabitProposal(null);
      loadBriefing(true); // 落库成功后强制重拉，同步更新当日缓存
    } else {
      Taro.showToast({ title: t('common.writeFailed'), icon: 'none' });
    }
  };

  /* ---------------- 增量 2 情报分组：分组优先，无则本地兜底，均无则平铺 ---------------- */
  // 分组解析放在渲染前一次算好（纯函数，无副作用）；`briefing.intel` 为宽化读取
  const intelResolved = resolveIntelGroups(briefing?.intel);

  /* ---------------- 天气展示（移动端情报区 / TTS 共用同一份结果） ----------------
   * 数据层只给事实，这里按当前语言生成文案。旧云函数/旧缓存没有结构化字段时
   * 整块天气退回一行文字（`weather.text`）—— 不会出现空天气行，也不会假装有曲线。 */
  const weather = briefing?.intel?.weather ?? null;
  // 小人档位与文案同源：同一体感温度、同一张 DRESS_BANDS ⇒ 文案说夹克时小人不会穿羽绒服
  const weatherTier = weather ? dressTier(weather) : null;
  const wBand = weather ? dressBandText(weather, lang) : '';
  const wExplain = weather ? dressExplain(weather) : null;
  const wSeries = weather ? hourlySeries(weather) : null;
  const wCurve = wSeries ? curveGeometry(wSeries) : null;
  const wRange = weather ? todayRange(weather) : null;
  const wNowPos = weather ? nowPosition(weather) : null;
  const wUmbrella = weather ? umbrellaVerdict(weather) : null;
  const wGlyph = weatherGlyph(weather?.code);
  const wNow = typeof weather?.temp === 'number' ? Math.round(weather.temp) : null;
  // 现在的整点：用来在曲线上点「你在这里」。序列是偶数整点，奇数小时要落到前一格，
  // 否则一天里有一半时间这颗点不亮（用户会以为标记坏了）。
  const wNowHour = new Date().getHours();
  const wHour = wNowHour % 2 === 0 ? wNowHour : wNowHour - 1;

  /* ---------------- 天气卡分层（2026-12-10） ----------------
   * 首屏只留四个结论：当前温度 / 体感（含与气温的差）/ 降水（含带伞结论）/ 穿衣。
   * 「今天怎么变」（逐小时曲线 + 高低温时刻）和「为什么定这一档」（穿衣因果链 +
   * 昼夜温差）都是**过程**，降到第二层：默认收起，点一下展开。
   *
   * 为什么不删：曲线回答的是「几点开始转凉」，删掉之后「最低 3° · 5:00」又变回
   * 一对孤立数字；因果链是「这档按几度判的」的唯一可核对依据。
   * 为什么收起：用户原话是「天气不需要在首屏铺这么长，上面给温度体感降水加穿衣就够」——
   * 首屏的任务是给结论，不是把全部依据一次铺开。
   */
  const [weatherOpen, setWeatherOpen] = useState<boolean>(() => readWeatherFold());
  const toggleWeatherFold = useCallback(() => {
    setWeatherOpen((open) => {
      const next = !open;
      writeWeatherFold(next);
      return next;
    });
  }, []);
  /** 第二层是否有内容可展开。旧数据（只有 text）时整块没有依据，就不给一个点不开的入口 */
  const wHasMore = Boolean(
    (wCurve && wRange) || (wRange && wNow != null) || (wBand && weatherTier && wExplain)
  );

  /* ---------------- 天气详情弹层（15 天） ----------------
   * 只在用户点开时请求：15 天 × 5 字段的请求不进首屏关键路径。
   * 打开期间关闭（点遮罩 / 点 × / 返回键）都直接丢弃结果 —— 不写缓存，
   * 避免「今天上午的预报」被当成现在的。 */
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailDays, setDetailDays] = useState<WeatherDetailDay[] | null>(null);

  const openWeatherDetail = useCallback(() => {
    const city = weather?.city;
    if (!city) return;
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailDays(null); // 每次打开都重新拉：预报会变，留着上一次的就是拿旧数据充数
    void loadWeatherDetail(city)
      .then((days) => setDetailDays(days))
      .catch(() => setDetailDays(null))
      .finally(() => setDetailLoading(false));
  }, [weather?.city]);

  const closeWeatherDetail = useCallback(() => {
    setDetailOpen(false);
    setDetailDays(null); // 关闭即丢弃，不在后台留一份「刚才那次的预报」
  }, []);

  /* 弹层打开时锁住 H5 背景滚动（遮罩是 fixed，但页面仍会被手指带着滚）。
     小程序端没有 document，且原生页面滚动本来就不穿透弹层，跳过。 */
  useEffect(() => {
    if (!detailOpen || process.env.TARO_ENV !== 'h5') return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [detailOpen]);

  /** 点击导语内联引用 [n]：弹出对应条目来源（合规：来源必须可见；越界引用已被组件过滤） */
  const handleCiteClick = useCallback(
    (groupIndex: number, itemIndex: number) => {
      const group = intelResolved.groups[groupIndex];
      const ref = group?.items?.[itemIndex];
      if (!ref) return;
      Taro.showModal({
        // ★ 2026-11-29 英文界面漏中文：group.title 是本地兜底分组的中文常量
        //   （科技前沿 / 综合资讯 …），此前弹窗标题直接原样显示 ⇒ 英文界面露中文。
        //   现在统一按 INTEL_GROUP_TITLE_KEYS 覆盖（云端 LLM 标题不在表内 → 原样显示）。
        title: resolveIntelGroupTitle(group.title, t),
        content: `${ref.text}\n\n${t('briefing.refSource', { source: ref.source })}`,
        showCancel: false
      });
    },
    [intelResolved, t]
  );

  /* ---------------- F21 晨报自适应 ---------------- */
  // 信号：优先用云端/mock 下发的 adaptive，缺失时前端同口径现算
  const adaptive = briefing ? briefing.adaptive ?? computeAdaptive(briefing.events, briefing.todos) : null;
  const busyMinutes = todayEvents.reduce((sum, e) => {
    const mins = e.endTime ? dayjs(e.endTime).diff(dayjs(e.startTime), 'minute') : 60;
    return sum + (mins > 0 ? mins : 60);
  }, 0);
  /* 最近一条「60 分钟内开始」的日程：横幅只提示，不拦截操作 */
  const dueReminder = (() => {
    const now = Date.now();
    const due = (briefing?.events || [])
      .filter((e) => e.status === 'confirmed')
      .map((e) => ({ e, start: dayjs(e.startTime).valueOf() }))
      .filter((x) => Number.isFinite(x.start))
      .map((x) => ({ ...x, diff: Math.round((x.start - now) / 60000) }))
      .filter((x) => x.diff >= -5 && x.diff <= 60)
      .sort((a, b) => a.start - b.start)[0];
    if (!due) return null;
    return due;
  })();

  const adaptiveBanner = (() => {
    if (!adaptive) return null;
    if (adaptive.busyDay) {
      return t('briefing.adaptiveBusy', { count: todayEvents.length, hours: Math.max(1, Math.round(busyMinutes / 60)) });
    }
    if (adaptive.tripCity) return t('briefing.adaptiveTrip', { city: adaptive.tripCity });
    if (adaptive.focusTodo) return t('briefing.adaptiveFocus', { title: adaptive.focusTodo });
    return null;
  })();

  /* ---------------- 负载条：adaptive.busyMinutes 可视化 ---------------- */
  // 三档阈值与 busyDay 同口径：≥300 分钟或 ≥4 项红（爆满）、≥150 橙（偏满）、否则绿（宽松）。
  // 按分钟/600 计算填充比例（10 小时封顶）。busyMinutes 缺失（旧缓存数据）时返回 null，整块不渲染。
  const loadInfo = (() => {
    const mins = adaptive?.busyMinutes;
    // Number.isFinite：上面已用 typeof 收窄为 number，两者对 number 行为完全一致，
    // 且避免全局 isFinite 的隐式字符串强转（isFinite('5') === true）。
    if (typeof mins !== 'number' || !Number.isFinite(mins)) return null;
    const count = typeof adaptive?.todayCount === 'number' ? adaptive.todayCount : todayEvents.length;
    const pct = Math.min(100, Math.round((mins / 600) * 100));
    const tier: 'low' | 'mid' | 'high' = mins >= 300 || count >= 4 ? 'high' : mins >= 150 ? 'mid' : 'low';
    return { mins, count, pct, tier };
  })();
  const loadFillClass = loadInfo
    ? loadInfo.tier === 'high'
      ? styles.loadFillHigh
      : loadInfo.tier === 'mid'
        ? styles.loadFillMid
        : styles.loadFillLow
    : '';

  /* ---------------- P1-G 本周复盘卡片 ---------------- */
  // weeklyReview 缺失（旧当日缓存/云函数降级）或计数全 0 且无关键词时整卡不渲染，无需迁移缓存结构
  const weeklyReview = (() => {
    const wr = briefing?.weeklyReview;
    if (!wr) return null;
    if (wr.todosDone <= 0 && wr.eventCount <= 0 && (wr.keywords || []).length === 0) return null;
    return wr;
  })();

  /* ---------------- F20 音频晨报 ---------------- */
  /** 整份晨报转播报稿：开场点名（自适应）→ 天气 → 日程 → 待办 → 精选，≤3 分钟 */
  const handleAudioToggle = () => {
    if (isSpeaking) {
      stopSpeak();
      setIsSpeaking(false);
      return;
    }
    if (!briefing) return;
    const lines: string[] = [briefing.greeting];
    if (adaptive?.focusTodo) lines.push(t('briefing.ttsFocus', { text: adaptive.focusTodo }));
    if (briefing.intel?.weather) {
      // 播报稿同样按语言生成，并带上穿衣建议（原来直接读 text，英文模式会朗读中文）
      const speech = weatherSpeech(briefing.intel.weather, lang);
      if (speech) lines.push(speech);
    }
    if (todayEvents.length) {
      lines.push(t('briefing.ttsAgenda'));
      todayEvents.forEach((e) =>
        lines.push(
          e.location
            ? t('briefing.ttsEventWithPlace', {
                time: formatEventTime(e.startTime),
                title: e.title,
                location: e.location
              })
            : t('briefing.ttsEvent', { time: formatEventTime(e.startTime), title: e.title })
        )
      );
    }
    const pendingTodos = briefing.todos.filter((td) => !doneIds.has(td.id));
    if (pendingTodos.length) {
      lines.push(t('briefing.ttsTodos'));
      pendingTodos.forEach((td) =>
        lines.push(
          td.dueDate
            ? t('briefing.ttsTodoWithTime', { time: formatEventTime(td.dueDate), title: td.title })
            : td.title
        )
      );
    }
    if (briefing.digest.length) {
      lines.push(t('briefing.ttsDigest'));
      briefing.digest.forEach((d) => lines.push(d));
    }
    // V-07：晨报场景走场景音色表（22:00–07:00 自动切 night 柔和音色）；用户固定音色由 tts.ts 内的持久化偏好决定
    // X10 语音问候：问候句（含当日日期）单独作为首个 chunk 传入，与后续内容块之间由 gapMs 机制自然停顿
    const dateText = lang === 'en' ? dayjs().format('MMM D') : dayjs().format('M月D日');
    const greetingChunk = `${t('briefing.ttsGreeting')}，${dateText}`;
    startSpeak(
      [greetingChunk, ...splitTtsChunks(lines.join('。'))],
      {
        onEnd: () => setIsSpeaking(false),
        onError: (msg) => {
          setIsSpeaking(false);
          Taro.showToast({ title: msg, icon: 'none' });
        }
      },
      { scene: sceneByHour(dayjs().hour(), 'briefing') }
    );
    setIsSpeaking(true);
  };

  /** 运动块「最近一次」的时间标签：12/2 傍晚（与运动页同格式，不另起一套写法） */
  const sportLastWhen = (ts: number): string =>
    `${new Date(ts).getMonth() + 1}/${new Date(ts).getDate()} ${t(`sport.period.${dayPeriod(ts)}`)}`;

  return (
    <View className={`${styles.page} ${themeModeClass(resolved)}`} style={brandVars(theme, resolved)}>
      {/* 桌面端左侧栏（≥1024px 才显示，移动端 display:none）：真实 tabBar 路由，全部走
          switchTab（navigateTo 对 tabBar 页会直接抛错）；底部为登录用户信息 ——
          profile 只有昵称与订阅档位，没有手机号字段，不编。 */}
      <View className={styles.desktopNav}>
        <View className={styles.sideBrand}>
          <View className={styles.sideLogo}>
            {/* 与桌面左栏同一枚标记（2026-12-10 品牌改版）；尺寸/圆角沿用 .sideLogo */}
            <BrandMark />
          </View>
          <View className={styles.sideBrandText}>
            <Text className={styles.sideBrandTitle}>{t('app.title')}</Text>
            {/* 副标题只能是**标语**，不能又写一遍产品名：share.title 是「私人晨报助理 · 把明天，
                安排明白」，和上面的标题重复一次，再被 200px 宽度挤成两行 + 一行省略号，
                同一个名字在左栏出现三遍（2026-10-29 巡检截图）。 */}
            <Text className={styles.sideBrandSub}>{t('briefing.brandTagline')}</Text>
          </View>
        </View>
        <View className={styles.sideNavList}>
          {SIDE_NAV.map((nav, i) => (
            <View
              key={nav.url}
              className={classnames(styles.sideNavItem, i === 0 && styles.sideNavItemActive)}
              // 键盘可达：`View` 渲染成自定义元素 `taro-view-core`，React 的 tabIndex 只写
              // DOM property、不进 HTML 属性，浏览器 Tab 序列读的是属性 —— 故统一走
              // pressableProps（data-pressable 标记 + aria-label），由 a11y.ensureFocusable
              // 运行时补 tabindex="0"。2026-10-29 实测：加之前 1440 下 focusables 为空，
              // 屏幕上 6 行导航键盘一个都到不了。
              {...pressableProps(
                t('briefing.navA11y', {
                  // 收件箱带未读时把条数念出来（与页头按钮同一句文案，不另写一份）
                  name:
                    nav.key === 'inbox' && inboxPending > 0
                      ? t('briefing.inboxA11y', { n: inboxPending })
                      : t(nav.labelKey as never),
                  state: i === 0 ? t('briefing.navCurrent') : t('briefing.navGo')
                })
              )}
              onClick={() => {
                // 第一项就是当前页（晨报），点了不动作；其余按 nav.tab 分流 ——
                // tabBar 页只能 switchTab（navigateTo 会直接抛错），二级页只能 navigateTo。
                if (i === 0) return;
                const jump = nav.tab
                  ? Taro.switchTab({ url: nav.url })
                  : Taro.navigateTo({ url: nav.url });
                jump.catch((err) => {
                  console.error('[BriefingPage] 侧栏跳转失败:', nav.url, err);
                });
              }}
            >
              <NavIcon name={nav.icon} className={styles.sideNavIcon} />
              <Text className={styles.sideNavLabel}>{t(nav.labelKey as never)}</Text>
              {/* 未读数与页头按钮/DesktopNav 同源（utils/inboxEntry）；0 时不画 */}
              {nav.key === 'inbox' && inboxPending > 0 ? (
                <Text className={styles.sideNavCount}>{formatInboxBadge(inboxPending)}</Text>
              ) : null}
            </View>
          ))}
        </View>
        {profile ? (
          <View className={styles.sideUser}>
            <View className={styles.sideUserAvatar}>
              <Text className={styles.sideUserAvatarText}>{avatarInitial(displayName)}</Text>
            </View>
            <View className={styles.sideUserMeta}>
              {/* ⚠️ 昵称缺失时不能拿「免费档」当名字：下一行本来就写着档位，
                  两行都显示「免费档」，读起来像渲染残留。*/}
              <Text className={styles.sideUserName}>{displayName || t('mine.noNickname')}</Text>
              <Text className={styles.sideUserPlan}>
                {profile.subscribed ? t('mine.badgeSubscribed') : t('briefing.freePlan')}
              </Text>
            </View>
          </View>
        ) : null}
      </View>

      <View className={styles.mainCol}>
      <SearchJumpBar focus={focus} missing={focusMissing} />
      {/* 突发/重大新闻横幅（2026-10-24）：复用已拿到的情报条目做关键词识别，零额外请求。
          诚实边界见 components/BurstBanner 头注释 —— 不是推送、不是官方通报，且可当天关闭。 */}
      <BurstBanner items={briefing?.intel?.intelItems} />
      <View className={styles.header}>

      {dueReminder ? (
        <View className={styles.adaptiveBanner}>
          <NavIcon name='clock' size={18} className={styles.adaptiveIcon} />
          <Text className={styles.adaptiveText}>
            {t('briefing.dueReminder', {
              time: dayjs(dueReminder.e.startTime).format('HH:mm'),
              title: dueReminder.e.title
            })}
            {' · '}
            {dueReminder.diff <= 0
              ? t('briefing.dueReminderNow')
              : t('briefing.dueReminderSoon', { n: dueReminder.diff })}
          </Text>
        </View>
      ) : null}

      {hasContent && adaptiveBanner ? (
        <View className={styles.adaptiveBanner}>
          <NavIcon name='bolt' size={18} className={styles.adaptiveIcon} />
          <Text className={styles.adaptiveText}>{adaptiveBanner}</Text>
        </View>
      ) : null}

      {/* X6 周末轻量版横幅：仅生成侧标记了 weekendEdition 且用户未关闭周末版偏好时显示；
          旧当日缓存无该字段（=== true 不成立）不显示横幅 */}
      {hasContent && briefing?.weekendEdition === true && prefsWeekendEdition ? (
        <View className={styles.weekendBanner}>
          <NavIcon name='basket' size={18} className={styles.weekendIcon} />
          <Text className={styles.weekendText}>{t('briefing.weekendBanner')}</Text>
        </View>
      ) : null}
        <View className={styles.headerTop}>
          <View className={styles.headerMain}>
            {/* 2026-12-10 响应式接缝：昵称与问候语拆开渲染（昵称 / 逗号 / 问候语三个 Text），
                **昵称可省略、问候语不截断**。页头多了收件箱入口后（4 枚 44PX 按钮），
                390 档标题可用宽 143.3px，「小明，下午好」在 52rpx 下要 162.3px
                ⇒ 整串换行，页头多出 43.3px。
                现在：① 标题恒为一行（nowrap）；② 窄档字号降到 42rpx（390 实测 131px 放得下）；
                ③ 更长的昵称只省略昵称本身（「欧阳小…，下午好」），不把「下午好」截掉。 */}
            <Text className={styles.greeting}>
              {displayName ? (
                <>
                  <Text className={styles.greetingName}>{displayName}</Text>
                  <Text className={styles.greetingSep}>，</Text>
                </>
              ) : null}
              <Text className={styles.greetingBase}>{headerGreeting}</Text>
            </Text>
            {/* 事实副行：接下来哪条 / 今天已结束 / 还剩 N 个待办。单行省略 ——
                长日程名不再把标题顶成 5 行（2026-12-03 巡检实测 212px → 一行） */}
            {headerSubline ? <Text className={styles.headerSubline}>{headerSubline}</Text> : null}
            <View className={styles.dateRow}>
              <Text className={styles.date}>
                {lang === 'en' ? dayjs().format('MMM D') : dayjs().format('M月D日')}{' '}
                {(lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH)[dayjs().day()]}
              </Text>
              {/* 参考稿副行「今天 12 条」：真实条数 = 今日日程 + 今日待办；没有就不显示，
                  「读完大概 N 分钟」无真实阅读时长数据源，不做。 */}
              {hasContent && todayTotalCount > 0 ? (
                <Text className={styles.date}>· {t('briefing.todayCountLine', { n: todayTotalCount })}</Text>
              ) : null}
              {/* 2026-12-04 减法：首屏不再放「升级 PRO」徽标。
                  付费入口保留在情报区的上下文 CTA（用户读到免费档限制时才有意义），
                  不在问候语旁做无场景的收银台。 */}
              {profile?.subscribed ? (
                <Text className={styles.badge}>{t('mine.badgeSubscribed')}</Text>
              ) : null}
              {/* v2.1：晨报连续阅读打卡（主 streak 已改挂晨报）
                  2026-10-30：连续 0 天且今天还没读时**不渲染**。
                  原来会显示「🔥 0 天连续」—— 0 天是负向状态，却配火焰和橙色，
                  读起来像在庆祝；而且它和第 4 块那条打卡提示条挨着，两句都在催人做事。 */}
              {todayRead || readStreak > 0 ? (
                <View className={classnames(styles.readStreak, todayRead && styles.readStreakDone)}>
                  <Text className={styles.readStreakFlame}>🔥</Text>
                  <Text className={styles.readStreakText}>
                    {todayRead ? t('readStreak.today') : t('readStreak.days', { n: readStreak })}
                  </Text>
                </View>
              ) : null}
              {/* X8 连读徽章：连续打开晨报页 ≥2 天时展示（与有效阅读打卡相互独立） */}
              {briefStreak >= 2 ? (
                <Text className={styles.streakBadge}>🔥 {t('briefing.streak', { n: briefStreak })}</Text>
              ) : null}
            </View>
          </View>
          <View className={styles.headerActions}>
            {/* ★ 2026-12-10 收件箱常驻入口：用户原话「收件箱现在路径藏的很深，不太友好」。
                改前首屏唯一入口是空态卡上的按钮 —— 而空态卡只在**没有内容**时出现，
                一旦有内容，收件箱就只能去页脚 chips 或「我的」宫格里翻。
                这里与音频/搜索/刷新同一行、同样 44PX（既有命中区下限），
                不占标题行；**只在 <748px 显示**：748 起全站左栏是带文字的完整栏，
                同一条「收件箱」已带同一份未读数，页头再来一个就是重复入口。
                600–747 图标栏那一档允许两个入口共存（角落徽标可读性差），
                但图标栏行上的徽标隐藏，同一个数字不会同屏出现两次
                （见 DesktopNav 的 .count 媒体查询）。
                徽标只在有真实未读数时画，0 时**一个数字都不出现**。 */}
            <Button
              className={styles.inboxButton}
              onClick={() => goInbox('briefing-header')}
              aria-label={
                inboxPending > 0
                  ? t('briefing.inboxA11y', { n: inboxPending })
                  : t('briefing.inboxA11yEmpty')
              }
            >
              <View className={classnames(styles.headerIcon, styles.iconInbox)} />
              {inboxPending > 0 ? (
                <Text className={styles.inboxBadge}>{formatInboxBadge(inboxPending)}</Text>
              ) : null}
            </Button>
            {hasContent ? (
              <Button
                className={classnames(styles.audioButton, isSpeaking && styles.audioButtonActive)}
                onClick={handleAudioToggle}
                aria-label={isSpeaking ? t('briefing.audioStop') : t('briefing.audioPlay')}
              >
                {/* 两态各一枚线稿：同一只喇叭，右侧标记换成实心方块（停止）。
                    此前两态共用一个 emoji 靠 aria 区分，视觉上「点了没变」不可辨。 */}
                <View
                  className={classnames(
                    styles.headerIcon,
                    isSpeaking ? styles.iconAudioStop : styles.iconAudioPlay
                  )}
                />
              </Button>
            ) : null}
            {/* ★ 2026-11-29 无障碍：这两个按钮**曾经只画了一个 emoji**，此前也没有 aria-label。
                Taro 在 H5 下拿 textContent 兜底当无障碍名 ⇒ 实测 DOM 是 aria-label="🔍"，
                读屏念的是「放大镜」而不是「搜索」。同页紧邻的音频按钮本来就有 aria-label
                ⇒ 那是漏写，不是设计。两条都补上可读名（中英各一条）。
                2026-12-10 图标改成线稿（无文本节点），aria-label 仍是这两个按钮的唯一无障碍名。 */}
            <Button
              className={styles.searchButton}
              onClick={handleGoSearch}
              aria-label={t('briefing.searchBtn')}
            >
              <View className={classnames(styles.headerIcon, styles.iconSearch)} />
            </Button>
            {/* ⑤ 手动刷新（竞品倒推 2026-10-25，SmartNews 模式）：force=true 跳过当日缓存重拉。
                与下拉刷新同一通道；不加 loading 转圈（apiGetBriefing 秒级返回,骨架已有）。
                ★ 2026-11-29 加 in-flight 守卫（refreshingRef）：此前无守卫，可连点并发触发
                多个 apiGetBriefing（参照 library 页 218/579-580 的 refreshingRef 模式）。 */}
            <Button
              className={styles.searchButton}
              onClick={() => void handleRefreshBriefing()}
              aria-label={t('briefing.refreshBtn')}
            >
              <View className={classnames(styles.headerIcon, styles.iconRefresh)} />
            </Button>
          </View>
        </View>
      </View>


      {/* X4 订阅临期续订提醒条：晨报加载完成后（有内容）且授权临期时显示，仅 weapp；可关闭（本次会话不再显示）。
          样式复用周末横幅类，语义为「横幅区提示条」。 */}
      {hasContent && isWeapp && !renewBarHidden && isSubscriptionStale() ? (
        <View className={styles.weekendBanner} onClick={handleRenewSubscribe}>
          <Text className={styles.weekendIcon}>🔔</Text>
          <Text className={styles.weekendText}>{t('subscribe.renew')}</Text>
          <Text
            className={styles.weekendIcon}
            onClick={(e) => {
              e.stopPropagation();
              setRenewBarHidden(true);
            }}
          >
            ✕
          </Text>
        </View>
      ) : null}

      {/* 2026-10-30：撤掉「再停留 30 秒、多看 2 个区块，即可达成今日阅读」提示条。
          理由：那是产品的打卡指标，不是用户的目标 —— 人早上打开是「看看今天要干嘛」，
          不是来完成阅读任务。它当时排在概览卡上方（首屏第 4 块），把情报又压低一屏。
          打卡逻辑本身没动：进入页面停留即累计，达成后日期行会显示「今日已读晨报」。 */}

      {/* v2.1 习惯守护提示条：有自动挪动记录时展示，可查看 + 一键还原 */}
      <HabitGuardBar
        records={guardRecords}
        onRestore={handleRestoreGuard}
        onRestoreAll={handleRestoreAllGuards}
        // pages/mine 是 tabBar 页（src/app.config.ts:80），navigateTo 在 weapp 会直接抛
        // 「cannot navigateTo a tabbar page」，点了完全没反应 —— 而这是查守护记录的唯一入口。
        // 与同页 625/635 行的写法保持一致：switchTab，失败再退回 redirectTo。
        onView={() => {
          Taro.switchTab({ url: '/pages/mine/index' }).catch(() => {
            Taro.redirectTo({ url: '/pages/mine/index' }).catch((err) => {
              console.error('[BriefingPage] 跳转「我的」失败:', err);
            });
          });
        }}
      />

      {/* U-01 四态：首帧占位 → 加载中(>300ms)骨架 → 加载失败 → 有内容淡入 / 真空态。
          首帧占位这一态是补上去的：原来 briefing=null 且骨架未武装时直接落到「真空态」，
          于是每次冷启动都先闪一下「今天还没有安排」，再闪骨架，再出内容 —— 看起来像页面出故障。 */}
      {!briefing && !showSkeleton && !loadError ? null : !briefing && showSkeleton ? (
        <BriefingSkeleton />
      ) : loadError ? (
        <View className={styles.section}>
          {/* 失败态必须与「真空态」区分：断网时说「今天还没有安排、去收件箱粘贴」是句谎话 */}
          <EmptyState
            icon='📡'
            title={t('briefing.loadFailedTitle')}
            hint={t('briefing.loadFailedHint')}
            action={t('briefing.retry')}
            onAction={() => loadBriefing(true)}
          />
        </View>
      ) : !hasContent ? (
        <View className={styles.section}>
          {/* 空态带**可点的主行动**：文案让用户「去收件箱」，这句话以前是指不动的
              （EmptyState 原本只有 icon/title/hint 三个 prop），用户得自己在底栏
              找「收件箱」。晨报首屏对新用户 100% 是这个空态 —— 它就是激活漏斗的第一步，
              不该是死胡同（2026-10-12 增长审计）。 */}
          <EmptyState
            icon='☕'
            title={t('briefing.emptyTitle')}
            // 云端没接通导致的空态，必须说明白原因 —— 否则用户会以为是自己没转发内容，
            // 反复去收件箱试。「去复制消息」对他此刻毫无意义（云端都没接）。
            // 判据用 briefing.intel.degraded，而不是 !briefing.intel：
            // 前者只由 cloud.ts 的 catch 置位，语义精确；后者在新用户首次进站时也成立。
            hint={briefing?.intel?.degraded ? t('briefing.degraded') : t('briefing.emptyHint')}
            action={t('briefing.emptyCta')}
            onAction={() => {
              // 收件箱已从 Tab 降级为普通页（2026-12-05 v4 IA）⇒ 只能 navigateTo
              Taro.navigateTo({ url: '/pages/inbox/index' }).catch((err) => {
                console.error('[BriefingPage] 跳转收件箱失败:', err);
              });
            }}
          />
        </View>
      ) : (
        <View className={styles.contentFade}>
          {/* 深色概览卡（参考稿「今日概览」）：四个数字全部来自真实数据 —— 日程数、
              待办数、已完成待办、情报条数；睡眠/专注/省钱无数据源，一律不造假。
              右上角胶囊：真有「已读完」状态（今日有效阅读打卡）才显示已读完，否则只显示条数。
              2026-10-30：全 0 时不画这张卡（见 hasAnyPlan 注释），改成一行轻量说明。 */}
          {hasAnyPlan ? (
          <View className={styles.overviewCard}>
            <View className={styles.overviewHead}>
              <Text className={styles.overviewTitle}>{t('briefing.sectionOverview')}</Text>
              {todayRead ? (
                <Text className={styles.overviewPillDone}>✓ {t('briefing.readDoneShort')}</Text>
              ) : todayTotalCount > 0 ? (
                <Text className={styles.overviewPill}>
                  {t('briefing.todayCountLine', { n: todayTotalCount })}
                </Text>
              ) : null}
            </View>
            <View className={styles.overviewStats}>
              {/* 概览四格用短标签：320 宽英文下格子只有 ~66px，
                  「Today's Schedule / Today Briefing Intel」会折成两行、把数字块顶高（2026-12-03 实测）。
                  中文文案保持不变，只把英文换成能单行放下的词。 */}
              <View className={styles.overviewStat}>
                <Text className={styles.overviewNum}>{todaySchedule.length}</Text>
                <Text className={styles.overviewLabel}>{t('briefing.statSchedule')}</Text>
              </View>
              <View className={styles.overviewStat}>
                <Text className={styles.overviewNum}>{pendingTodayTodos}</Text>
                <Text className={styles.overviewLabel}>{t('briefing.statTodo')}</Text>
              </View>
              <View className={styles.overviewStat}>
                <Text className={styles.overviewNum}>{doneTodayCount}</Text>
                <Text className={styles.overviewLabel}>{t('briefing.statDone')}</Text>
              </View>
              <View className={styles.overviewStat}>
                <Text className={styles.overviewNum}>{intelFailed ? '—' : intelCount}</Text>
                <Text className={styles.overviewLabel}>
                  {intelFailed ? t('briefing.intelFailedShort') : t('briefing.statIntel')}
                </Text>
              </View>
            </View>
            {/* 底行替代参考稿的睡眠行：连续阅读天数是 readStreak 的真实数据，没有就不渲染 */}
            {readStreak > 0 ? (
              <View className={styles.overviewFoot}>
                <Text className={styles.overviewFootText}>🔥 {t('briefing.streak', { n: readStreak })}</Text>
              </View>
            ) : null}
          </View>
          ) : (
            <View className={styles.overviewLean}>
              <Text className={styles.overviewLeanText}>
                {intelFailed
                  ? t('briefing.intelFailedShort')
                  : t(leanOverviewKey(laterTodoModel.leanMode), leanOverviewParams(laterTodoModel, intelCount))}
              </Text>
            </View>
          )}
          {todaySchedule.length > 0 ? (
            <View className={styles.section}>
              <View className={styles.sectionHeader}>
                <Text className={styles.sectionIcon}>📅</Text>
                <Text className={styles.sectionTitle}>{t('briefing.sectionToday')}</Text>
                <Text className={styles.sectionCount}>
                  {todaySchedule.length} {t('common.itemCount')}
                </Text>
                {/* v2.1 习惯守护：把今日日程一键设为习惯（默认不自动守护） */}
                {todayEvents.length > 0 ? (
                  <Text className={styles.habitAdd} onClick={handleAddHabit}>
                    {t('habit.addFromSchedule')}
                  </Text>
                ) : null}
              </View>
              {loadInfo ? (
                <View className={styles.loadBar}>
                  <Text className={styles.loadLabel}>
                    {t('briefing.loadLabel', { hours: (loadInfo.mins / 60).toFixed(1), count: loadInfo.count })}
                  </Text>
                  <View className={styles.loadTrack}>
                    <View className={classnames(styles.loadFill, loadFillClass)} style={{ width: `${loadInfo.pct}%` }} />
                  </View>
                </View>
              ) : null}
              {/* P1-G 本周复盘卡片：放在今日列表之后（2026-12-03 巡检）——
                  原来紧随负载条 ⇒ 114px 的卡夹在标题与第一条日程之间，
                  390×844 上第一条日程被它顶到首屏外。复盘是「回看」，日程是「今天」，
                  顺序应当是先今天、后回看；内容与样式都没改，只换了位置。 */}
              {todaySchedule.map((item) => {
                const done = item.kind === 'todo' && doneIds.has(item.id);
                return (
                  <View
                    key={item.id}
                    className={classnames(
                      styles.eventItem,
                      // 参考稿「当前/下一个」橙色竖条：只标真实算出的 nextEventToday
                      item.kind === 'event' && nextEventToday && item.id === nextEventToday.id && styles.eventItemNext
                    )}
                    onClick={item.kind === 'todo' ? () => handleToggleTodo(item.id, item.title) : handleOpenCalendar}
                  >
                    <View className={styles.timeBlock}>
                      {/* 只有日期的待办没有时刻：显示「全天」而不是编造 00:00（2026-12-03 巡检） */}
                      <Text className={classnames(styles.time, !item.hasTime && styles.timeAllDay)}>
                        {item.hasTime ? dayjs(item.time).format('HH:mm') : t('briefing.allDay')}
                      </Text>
                    </View>
                    <View className={styles.eventBody}>
                      {item.kind === 'todo' ? (
                        <View className={styles.todoInline}>
                          <View className={classnames(styles.checkbox, done && styles.checkboxDone)}>
                            {done ? <Text className={styles.checkboxMark}>✓</Text> : null}
                          </View>
                          <Text className={classnames(styles.eventTitle, done && styles.todoDone)}>{item.title}</Text>
                        </View>
                      ) : (
                        <>
                          <Text className={styles.eventTitle}>{item.title}</Text>
                          {item.location ? <Text className={styles.eventLocation}>📍 {item.location}</Text> : null}
                        </>
                      )}
                    </View>
                  </View>
                );
              })}
              {/* P1-G 本周复盘卡片：紧随今日列表之后（2026-12-03 巡检改位置）——
                  内容/样式未改，只是不再插在标题与第一条日程之间（114px 卡把首条日程顶出首屏）。 */}
              {weeklyReview ? (
                <View className={styles.weekCard}>
                  <Text className={styles.weekTitle}>{t('briefing.weekTitle')}</Text>
                  <Text className={styles.weekStat}>{t('briefing.weekTodosDone', { n: weeklyReview.todosDone })}</Text>
                  <Text className={styles.weekStat}>{t('briefing.weekEvents', { n: weeklyReview.eventCount })}</Text>
                  {(weeklyReview.keywords || []).length > 0 ? (
                    <View className={styles.weekKeywordRow}>
                      <Text className={styles.weekKeywordLabel}>{t('briefing.weekKeywords')}</Text>
                      <View className={styles.weekChips}>
                        {(weeklyReview.keywords || []).map((kw) => (
                          <Text key={kw} className={styles.weekChip}>
                            {kw}
                          </Text>
                        ))}
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          

          {/* 待办区只列**没进今日时间线**的：未排期 / 已逾期 / 以后到期。
              2026-12-10：每行必须标出它属于哪一类（未排期 / 已逾期 · 原定 X），
              否则摘要说「没有待办」、这里列着写邮寄，用户无法判断今天到底有没有事。
              过期的显示原定日期，不混进今天。 */}
          {briefing && laterTodos.length > 0 ? (
            <View className={styles.section} data-todo-card data-todo-later-count={laterTodos.length}>
              <View className={styles.sectionHeader}>
                <Text className={styles.sectionIcon}>✅</Text>
                <Text className={styles.sectionTitle}>{t('briefing.sectionTodo')}</Text>
                <Text className={styles.sectionCount}>
                  {laterTodos.length} {t('common.itemCount')}
                </Text>
              </View>
              {laterScopeParts.length > 0 ? (
                <Text
                  className={styles.todoScope}
                  data-todo-scope-line
                  data-todo-scope-parts={laterScopeParts.join('|')}
                >
                  {laterScopeParts.join(' · ')}
                </Text>
              ) : null}
              {laterTodos.map(({ todo, scope }) => {
                const done = doneIds.has(todo.id);
                const scopeKey = todoScopeKey(scope);
                const dueLabel = scopeKey
                  ? t(scopeKey, { date: formatEventTime(todo.dueDate || '') })
                  : formatEventTime(todo.dueDate || '');
                return (
                  <View
                    key={todo.id}
                    id={focusDomId(todo.id)}
                    style={highlightId === todo.id ? focusHighlightStyle : undefined}
                    className={styles.todoItem}
                    data-todo-id={todo.id}
                    data-todo-scope={scope}
                    onClick={() => handleToggleTodo(todo.id, todo.title)}
                  >
                    <View className={classnames(styles.checkbox, done && styles.checkboxDone)}>
                      {done ? <Text className={styles.checkboxMark}>✓</Text> : null}
                    </View>
                    <Text className={classnames(styles.todoTitle, done && styles.todoDone)}>{todo.title}</Text>
                    <Text className={styles.todoDue}>{dueLabel}</Text>
                  </View>
                );
              })}
            </View>
          ) : null}

          {/* 运动（F74d —— PRD §4.8「单向流入晨报」的第五条）：有记录才出现，
              撤回健康数据单独同意后整块消失。只读，晨报不写回运动数据。
              点击进运动页（二级页 ⇒ navigateTo，不是 switchTab）。 */}
          {sportBrief ? (
            <View className={styles.section}>
              <View className={styles.sectionHeader}>
                <Text className={styles.sectionIcon}>🏃</Text>
                <Text className={styles.sectionTitle}>{t('sport.title')}</Text>
                <Text className={styles.sectionCount}>
                  {sportBrief.weekCount > 0
                    ? t('sport.weekTimes', { km: sportBrief.weekKm.toFixed(1), n: sportBrief.weekCount })
                    : t('sport.weekEmpty')}
                </Text>
              </View>
              <View
                className={styles.sportRow}
                {...pressableProps(`${t('sport.title')} · ${t('sport.viewDetail')}`)}
                onClick={() => Taro.navigateTo({ url: '/pages/sport/index' })}
              >
                <View className={styles.sportRowText}>
                  <Text className={styles.sportRowGoal}>
                    {t('sport.goal', { km: sportBrief.goalKm })}
                    {' · '}
                    {sportBrief.remainKm > 0
                      ? t('sport.goalRemain', { km: sportBrief.remainKm.toFixed(1) })
                      : t('sport.goalDone')}
                  </Text>
                  {sportBrief.last ? (
                    <Text className={styles.sportRowLast}>
                      {t('sport.latest', { when: sportLastWhen(sportBrief.last.startedAt) })}
                      {' · '}
                      {/* 距离未知只报时长：把「没测到」写成 0.00 公里就是编数据；
                          单位词走 i18n（unit.km）—— 与上面「周目标」同一套，避免同一张卡
                          出现「公里」与「km」两种写法 */}
                      {sportBrief.last.distanceM === null
                        ? `${formatDuration(sportBrief.last.durationSec)} · ${t('sport.distanceUnknown')}`
                        : `${formatKm(sportBrief.last.distanceM)} ${t('unit.km')} · ${formatDuration(sportBrief.last.durationSec)}`}
                    </Text>
                  ) : null}
                </View>
                <Text className={styles.sportRowArrow}>›</Text>
              </View>
            </View>
          ) : null}

          {briefing && (briefing.digest?.length ?? 0) > 0 ? (
            <View className={styles.section}>
              <View className={styles.sectionHeader}>
                <Text className={styles.sectionIcon}>📚</Text>
                <Text className={styles.sectionTitle}>{t('briefing.sectionFav')}</Text>
              </View>
              {(briefing.digest || []).map((text, i) => (
                <View key={i} className={styles.digestItem}>
                  <Text className={styles.digestText}>{text}</Text>
                  <Text
                    className={styles.digestAdd}
                    {...pressableProps(t('briefing.favToTodo'))}
                    onClick={() => {
                      const result = addDigestAsTodo(text);
                      Taro.showToast({
                        title: t(
                          result === 'ok'
                            ? 'briefing.favToTodoDone'
                            : result === 'duplicate'
                              ? 'briefing.favToTodoDup'
                              : 'briefing.favToTodoFail'
                        ),
                        icon: result === 'ok' ? 'success' : 'none'
                      });
                    }}
                  >
                    {t('briefing.favToTodo')}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {/* 降价提醒（P-01 时机②，PRD：「晨报内出现一条『💰 降价提醒：<商品名> 已到 ¥X（你的心理价位 ¥Y）』」）。
              ⚠️ 2026-12-01：此前本页**完全没有**这段渲染 —— 云端算好了 priceAlerts、
              订阅消息通道也有，唯独页面不显示 ⇒ 用户设了心理价位也永远看不到提醒。
              位置放在 contentFade 内（与日程/待办同级）：它属于「今天的内容」，不是附加卡片。
              点一行直达购物清单（二级页 ⇒ navigateTo，不是 tabBar 页）。 */}
          {(briefing?.priceAlerts?.length ?? 0) > 0 ? (
            <View className={styles.section}>
              {(briefing?.priceAlerts || []).map((alert) => (
                <View
                  key={alert.itemId}
                  className={styles.digestItem}
                  {...pressableProps(t('shopping.alertToast', {
                    name: alert.name,
                    price: alert.price,
                    target: alert.targetPrice
                  }))}
                  onClick={() => Taro.navigateTo({ url: '/pages/shopping/index' })}
                >
                  <Text style={{ fontSize: r2r(26), color: 'var(--dm-text-secondary, #4e5969)', lineHeight: r2r(40) }}>
                    {formatAlert(alert, t)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {/* U-05：情报源全挂时给明确的失败态 + 重试，不再用「情报 0 条」冒充空数据 */}
          {intelFailed ? (
            <View className={styles.section}>
              <EmptyState
                icon='📡'
                title={t('briefing.intelFailedTitle')}
                hint={t('briefing.intelFailedHint')}
                action={t('briefing.retry')}
                onAction={() => loadBriefing(true)}
              />
            </View>
          ) : null}

          {/* 门禁含 weather：只有天气没有新闻时（源全挂/免费档无条目），
              定位按钮和天气跟着一起消失，用户会以为功能坏了（2026-10-24）。 */}
          {!intelFailed &&
          briefing?.intel &&
          ((briefing.intel.intelItems && briefing.intel.intelItems.length > 0) || briefing.intel.weather) ? (
            <View className={styles.section}>
              <View className={styles.sectionHeader}>
                <Text className={styles.sectionIcon}>🌐</Text>
                <Text className={styles.sectionTitle}>{t('briefing.sectionIntel')}</Text>
                {/* 订阅用户 + AI 启用中 → PRO 角标（AI 提炼专属标识） */}
                {profile?.subscribed && intelResolved.aiEnabled && !intelResolved.degraded ? (
                  <Text className={styles.sectionProTag}>PRO</Text>
                ) : null}
              </View>
              {/* X2 栏目署名：早报员人设挂在情报（AI 精选）区块标题下方 */}
              <Text className={styles.curatorTag}>{t('library.curator')}</Text>
              {weather ? (
                <View className={styles.digestItem}>
                  {/* 天气卡分两层（2026-12-10 用户反馈「天气不需要在首屏铺这么长」）：
                      第一层只给四项结论 —— ① 当前温度（大字 + 城市/现象）② 体感（含与气温的差）
                      ③ 降水（概率 + 带伞结论）④ 穿衣一句（小人 + 档位结论）。
                      第二层默认收起：逐小时曲线/高低温时刻、穿衣因果链、昼夜温差 —— 点「展开」
                      原地展开。层次靠**信息分层**，不再靠字号把一整条曲线塞进第一屏。 */}
                  <View className={styles.weatherHead}>
                    <View className={styles.weatherCityRow}>
                      {/* 图标随天气码变（原写死 🌤：下雪也显示晴间多云，与文字自相矛盾）；
                          2026-12-09 起换成 24px 线稿，跟全站功能图标同一套语言 */}
                      <WeatherGlyph family={wGlyph} />
                      <Text className={styles.weatherCity}>{weather.city || ''}</Text>
                      <Text className={styles.weatherCond}>{weatherLabel(weather.code, lang)}</Text>
                    </View>
                    {/* C-02：定位入口双端开放（weapp 是主端，需可触达才可验证授权链路） */}
                    <Text className={styles.locateBtn} onClick={handleLocate}>
                      {locating ? t('briefing.locating') : t('briefing.locateBtn')}
                    </Text>
                  </View>

                  {/* ① 现在多少度 + 体感（首屏第一项结论）。
                      体感后面必须带「比气温低/高几度」——只给一个「体感 2°」看不出是风冷、
                      湿度大还是穿少了，差值才是可核对的信息。 */}
                  <View
                    className={styles.weatherNow}
                    onClick={openWeatherDetail}
                    {...pressableProps(t('briefing.weatherDetailHint'))}
                  >
                    <View className={styles.weatherNowLeft}>
                      {wNow != null ? (
                        <View className={styles.weatherTempRow}>
                          <Text className={styles.weatherTemp}>{wNow}</Text>
                          <Text className={styles.weatherUnit}>°C</Text>
                        </View>
                      ) : (
                        // 旧数据（只有 text）：不编温度，原句照排 —— 宁可少一层层次
                        <Text className={styles.weatherLegacyText}>{weather.text}</Text>
                      )}
                      {wExplain && wExplain.hasFeels ? (
                        <Text className={styles.weatherFeels}>
                          {t('briefing.weatherFeels')} {wExplain.feels}°
                          {wExplain.delta != null && Math.abs(wExplain.delta) >= 1
                            ? ` · ${t(
                                wExplain.delta > 0
                                  ? 'briefing.weatherFeelsColder'
                                  : 'briefing.weatherFeelsWarmer',
                                { n: Math.abs(wExplain.delta) }
                              )}`
                            : ''}
                        </Text>
                      ) : null}
                    </View>
                    <Text className={styles.weatherDetailLink}>{t('briefing.weatherDetail')} ›</Text>
                  </View>

                  {/* ③ 要不要带伞：给结论，不沉默。降水概率是依据，跟着一起出现 */}
                  {wUmbrella ? (
                    <View className={styles.umbrellaRow}>
                      <Text className={styles.umbrellaPrecip}>
                        {t('briefing.weatherPrecip')}
                        {weather.precip != null ? ` ${Math.round(weather.precip)}%` : ' —'}
                      </Text>
                      <Text
                        className={`${styles.umbrellaVerdict} ${
                          wUmbrella === 'yes' ? styles.umbrellaYes : ''
                        }`}
                      >
                        {t(UMBRELLA_KEY[wUmbrella])}
                      </Text>
                    </View>
                  ) : null}

                  {/* ④ 穿衣一句：小人 + 档位结论。数据不足/档位缺失时整行不渲染（不写废话）。
                      左侧小人按同一档位换装 —— 文案与形象同源，不会各说一套。
                      「为什么定这一档」（气温·风→体感→档位）是过程，降到第二层。 */}
                  {wBand && weatherTier && wExplain ? (
                    <View className={styles.weatherDress}>
                      <DressingBuddy tier={weatherTier} />
                      <View className={styles.dressBody}>
                        <Text className={styles.dressAdvice}>
                          <Text className={styles.dressLabel}>{t('briefing.weatherDress')}</Text>
                          {wBand}
                        </Text>
                      </View>
                    </View>
                  ) : null}

                  {/* 第二层入口：逐小时走势 + 穿衣依据。默认收起（首屏只留四项结论），
                      但曲线与因果链**不删** —— 点这一行就在原地展开，再点收起。
                      整行 44PX 命中区；「展开/收起」+ 箭头同时表达状态，不靠颜色暗示。 */}
                  {wHasMore ? (
                    <View
                      className={styles.weatherFold}
                      onClick={toggleWeatherFold}
                      {...pressableProps(
                        t(weatherOpen ? 'briefing.weatherFoldHide' : 'briefing.weatherFoldShow')
                      )}
                    >
                      <Text className={styles.weatherFoldTitle}>{t('briefing.weatherFoldTitle')}</Text>
                      <Text className={styles.weatherFoldAction}>
                        {weatherOpen ? t('briefing.weatherFoldHide') : t('briefing.weatherFoldShow')}
                        <Text className={styles.weatherFoldArrow}>{weatherOpen ? '▴' : '▾'}</Text>
                      </Text>
                    </View>
                  ) : null}

                  {weatherOpen ? (
                    <View className={styles.weatherMore}>
                      {/* 今天怎么变：逐小时曲线。旧缓存/未重新部署的云端没有 hourly，
                          退回「今日区间条 + 现在的位置」，同样是可比基准，不是孤立数字 */}
                      {wCurve && wRange ? (
                        <View className={styles.trend}>
                          <View className={styles.trendHead}>
                            <Text className={styles.trendTitle}>{t('briefing.weatherTrend')}</Text>
                            <Text className={styles.trendAxisLabel}>0 – 24 {t('briefing.weatherHour')}</Text>
                          </View>
                          <View className={styles.curveBox}>
                            <View className={styles.curveInner}>
                              {wCurve.segs.map((s, i) => (
                                <View
                                  key={`s${i}`}
                                  className={styles.curveSeg}
                                  style={{
                                    left: `${s.x}%`,
                                    top: `${s.y}%`,
                                    width: `${s.len}%`,
                                    transform: `rotate(${s.angle}deg)`
                                  }}
                                />
                              ))}
                              {wCurve.points.map((p) => (
                                <View
                                  key={`p${p.h}`}
                                  className={`${styles.curveDot} ${
                                    p.h === wHour ? styles.curveDotNow : ''
                                  }`}
                                  style={{ left: `${p.x}%`, top: `${p.y}%` }}
                                />
                              ))}
                            </View>
                          </View>
                          <View className={styles.trendFoot}>
                            <Text className={styles.trendFootItem}>
                              {t('briefing.weatherLow')} {wRange.lo}°
                              {wRange.loH != null ? ` · ${wRange.loH}:00` : ''}
                            </Text>
                            <Text className={styles.trendFootItem}>
                              {t('briefing.weatherHigh')} {wRange.hi}°
                              {wRange.hiH != null ? ` · ${wRange.hiH}:00` : ''}
                            </Text>
                          </View>
                        </View>
                      ) : wRange && wNow != null ? (
                        <View className={styles.trend}>
                          <View className={styles.trendHead}>
                            <Text className={styles.trendTitle}>{t('briefing.weatherTrend')}</Text>
                            <Text className={styles.trendAxisLabel}>
                              {t('briefing.weatherLow')} {wRange.lo}° – {t('briefing.weatherHigh')}{' '}
                              {wRange.hi}°
                            </Text>
                          </View>
                          <View className={styles.rangeBar}>
                            <View className={styles.rangeTrack} />
                            {wNowPos != null ? (
                              <View className={styles.rangeNow} style={{ left: `${wNowPos * 100}%` }}>
                                <View className={styles.rangeNowDot} />
                                <Text className={styles.rangeNowText}>
                                  {t('briefing.weatherNow')} {wNow}°
                                </Text>
                              </View>
                            ) : null}
                          </View>
                        </View>
                      ) : null}

                      {/* 穿衣依据：气温 + 风 → 体感 → 落在哪一档。每一环都是真数据，
                          不写「感觉偏凉」这种没法核对的理由。
                          没有体感字段时这一环直接省掉（而不是把气温抄一遍当体感） */}
                      {wBand && weatherTier && wExplain ? (
                        <>
                          <Text className={styles.dressChain}>
                            <Text className={styles.dressWhyLabel}>
                              {t('briefing.weatherDressWhy')}
                            </Text>
                            {wExplain.air != null ? `${t('briefing.weatherAir')} ${wExplain.air}°` : ''}
                            {wExplain.air != null && wExplain.wind != null ? ' · ' : ''}
                            {wExplain.wind != null
                              ? `${t('briefing.weatherWind')} ${wExplain.wind}km/h`
                              : ''}
                            {(wExplain.air != null || wExplain.wind != null) && wExplain.hasFeels
                              ? ' → '
                              : ''}
                            {wExplain.hasFeels ? `${t('briefing.weatherFeels')} ${wExplain.feels}°` : ''}
                            {wExplain.range ? ` → ${wExplain.range} ${t('briefing.dressBand')}` : ''}
                          </Text>
                          {wExplain.swing ? (
                            <Text className={styles.dressNote}>
                              {t('briefing.dressSwing', { n: wExplain.swing })}
                            </Text>
                          ) : null}
                        </>
                      ) : null}
                    </View>
                  ) : null}

                  {/* 兜底缓存必须自曝身份：隔夜天气和实时天气长得一样，属于静默失败 */}
                  {weather.stale ? (
                    <Text className={styles.weatherStale}>⚠️ {t('briefing.weatherStale')}</Text>
                  ) : null}
                  {/* C-02 降级提示条：位置未开启 / 多次拒绝后常驻，附「去设置开启」 */}
                  {locDeniedBar ? (
                    <View className={styles.locDeniedBar}>
                      <Text className={styles.locDeniedText}>
                        {isDeniedDegraded('location') ? t('perm.repeatDeniedLoc') : t('perm.locDeniedBar')}
                      </Text>
                      <Text className={styles.locDeniedAction} onClick={handleOpenLocSetting}>
                        {t('perm.goSettings')}
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : null}
              {/* 有云端/Local 分组时渲染分组卡片（主题 + 导语含内联引用 + 组内条目）；否则保持平铺 */}
              {intelResolved.groups.length > 0
                ? intelResolved.groups.map((group, gi) => (
                    <IntelGroupCard
                      key={`${group.title}-${gi}`}
                      group={group}
                      citeHint={t('briefing.intelCiteHint')}
                      onCiteClick={(itemIndex) => handleCiteClick(gi, itemIndex)}
                    />
                  ))
                : (briefing.intel.intelItems ?? []).map((item, i) => (
                    // 宽化读取： BriefingIntel.intelItems 的类型是冻结文件里的 {text,source}，
                    // 云端 fallback 路径实际还带 image/url（2026-10-22 增量）——按 intelGroups.ts
                    // 的 IntelSourceRef 读，缺字段时自动降级纯文本，不会崩。
                    <IntelItemRow key={i} item={item as IntelSourceRef} />
                  ))}
              {/* 只有「确实由 AI 生成」的导语才挂 AI 署名（合规）：必须本档位启用 AI（aiEnabled）
                  且未降级。免费档 aiEnabled=false、导语来自 groupIntelLocally 的纯文本拼接
                  （如「科技前沿：共 1 条相关资讯」），并非 AI 生成 —— 挂此署名会与下方
                  「暂不含 AI 提炼」文案自相矛盾，构成 AI 虚假归因。 */}
              {intelResolved.groups.length > 0 && intelResolved.aiEnabled && !intelResolved.degraded ? (
                <Text className={styles.intelLeadTag}>{t('briefing.intelGroupLead')}</Text>
              ) : null}
              {/* intelNote：三态文案（免费档/降级/正常）；免费档带内联 CTA 跳订阅 */}
              {!intelResolved.aiEnabled ? (
                <View className={styles.intelNote}>
                  <Text className={styles.intelNoteText}>{t('briefing.intelFreeNote')}</Text>
                  <Text className={styles.intelNoteCta} onClick={handleGoSubscribe}>
                    ⚡ {t('briefing.intelFreeCta')} →
                  </Text>
                </View>
              ) : intelResolved.degraded ? (
                <Text className={styles.intelNote}>{t('briefing.intelRawNote')}</Text>
              ) : (
                <Text className={styles.intelNote}>{t('briefing.aiTag')}</Text>
              )}
            </View>
          ) : null}
        </View>
      )}

      {/* 快捷工具行（2026-10-25；2026-12-04 减法）：
          只保留左栏/右栏没有的购物清单、全网搜索；桌面右栏已有同一组 ⇒ ≥1024 隐藏。 */}
      {/* 移动端快捷工具行：右栏在 <1024px 不显示，这里补购物清单/全网搜索两个入口。
          桌面端隐藏（右栏已有同一组），不再让两张大卡重复占主列。 */}
      {/* 💾 每日回顾（竞品倒推 2026-10-25，flomo/Readwise 模式）：随机回望 ≥30 天前的旧收藏，
          把「存了就忘」变「存了会回」。点击查看原文（openExternalPage 与热点页同语义）。 */}
      {memoryFlash ? (
        <View style={{ margin: `0 ${r2r(32)} ${r2r(24)}`, background: 'var(--dm-bg-card, #fff)', border: '1rpx solid var(--card-border, rgba(29,33,41,0.06))', borderRadius: r2r(24), padding: r2r(24) }}>
          <Text style={{ fontSize: r2r(26), color: 'var(--dm-text-secondary, #657080)' }}>{t('briefing.memoryFlashTitle')}</Text>
          <Text style={{ fontSize: r2r(30), fontWeight: '600', display: 'block', marginTop: r2r(8) }}>
            {memoryFlash.title}
          </Text>
          <Text style={{ fontSize: r2r(26), color: '#4e5969', display: 'block', marginTop: r2r(8), lineHeight: 1.6 }}>
            {memoryFlash.summary}
          </Text>
          {memoryFlash.url ? (
            <Text
              style={{ fontSize: r2r(26), color: '#c7371a', display: 'block', marginTop: r2r(12) }}
              onClick={() => void openExternalPage(memoryFlash.url!)}
            >
              {t('library.readOriginal')} ›
            </Text>
          ) : null}
        </View>
      ) : null}

      {/* ✓ 今日已读完（竞品倒推 2026-10-25，Kagi「每日一份定版」模式）：有情报且今天
          浏览过热点 → 给"读完"闭环感。判据刻意从宽（浏览≥1条即算），不搞打卡压力。 */}
      {hasContent && intelCount > 0 && viewedToday ? (
        <View style={{ margin: `0 ${r2r(32)} ${r2r(24)}`, padding: r2r(20), borderRadius: r2r(20), background: '#f0f9eb', textAlign: 'center' }}>
          <Text style={{ fontSize: r2r(26), color: '#00b42a' }}>✓ {t('briefing.readDone')}</Text>
        </View>
      ) : null}

      {/* v2.1 高风险习惯调整方案：走既有 PlanProposalCard 确认链路，绝不自动改动 */}
      {habitProposal ? (
        <View className={styles.habitProposalWrap}>
          <Text className={styles.habitProposalHint}>
            {t('habit.proposalHint', { title: habitProposal.items[0]?.title || '' })}
          </Text>
          <PlanProposalCard
            proposal={habitProposal}
            existing={briefing?.events || []}
            onApprove={handleApproveHabitProposal}
            onAbandon={() => setHabitProposal(null)}
          />
        </View>
      ) : null}

      {/* L3 免责页脚：晨报含天气/财经资讯，合规要求常驻。
    合规修正（2026-10-12）：「内容由 AI 整理」只在**本档位确实走了 AI 且未降级**时才署名 ——
    免费档情报来自公开 RSS 的本地分组，全程无 AI，署 AI 名即对功能能力的虚假陈述。 */}
      <View className={styles.disclaimerFooter}>
        <Text className={styles.disclaimerText}>
          {t(intelResolved.aiEnabled && !intelResolved.degraded ? 'common.disclaimerAI' : 'common.disclaimer')}
        </Text>
      </View>

      {/* v2.1 习惯自动挪动 toast：5 秒内可撤销（同 memory 撤销模式） */}
      {habitToast ? (
        <View className={styles.habitToast}>
          <Text className={styles.habitToastText}>
            🛡 {t('habit.guardedToast', { title: habitToast.title, time: dayjs(habitToast.toTime).format('HH:mm') })}
          </Text>
          <Text className={styles.habitToastUndo} onClick={handleUndoHabit}>
            {t('habit.undo')}
          </Text>
        </View>
      ) : null}

      {/* C-02 位置权限说明弹窗：仅用户点击定位时触发，App 启动不弹 */}
      <PermissionDialog visible={showLocDialog} name='location' onAgree={handleLocAgree} onCancel={handleLocCancel} />

      {/* 「接下来」：保留流程图出口，但 2026-12-04 收成一行 chips ——
          原目录块 10 行，把晨报底部变成第二套导航。 */}
      <View className={styles.flowSlot}>
        <FlowNextSteps from='briefing' compact />
      </View>
      </View>

      {/* 桌面端右栏（≥1024px 才显示，移动端 display:none）：
          只留左栏没有的快捷入口；天气已在主列顶部，不再重复。 */}
      <View className={styles.rightRail}>
        <View className={styles.railCard}>
          <Text className={styles.railCardTitle}>{t('briefing.helpers')}</Text>
          <View className={styles.railHelperList}>
            {TOOL_TILES.map((tool) => (
              <View
                key={tool.url}
                className={styles.railHelperItem}
                onClick={() => Taro.navigateTo({ url: tool.url })}
              >
                <NavIcon name={tool.icon} className={styles.railHelperIcon} />
                <Text className={styles.railHelperLabel}>{t(tool.label)}</Text>
              </View>
            ))}
          </View>
        </View>
      </View>

      {/* 天气详情弹层：15 天逐日 + 每日降水概率。数据只在打开时拉一次，关闭即丢弃
          （不缓存 —— 预报会变，缓存过的「今天下午」下午再看就是错的）。 */}
      {detailOpen ? (
        <View className={styles.sheetMask} onClick={closeWeatherDetail}>
          <View className={styles.sheet} onClick={(e) => e.stopPropagation()}>
            <View className={styles.sheetHead}>
              <Text className={styles.sheetTitle}>
                {weather?.city
                  ? `${weather.city} · ${t('briefing.weatherDetail')}`
                  : t('briefing.weatherDetail')}
              </Text>
              <Text className={styles.sheetClose} onClick={closeWeatherDetail}>
                ✕
              </Text>
            </View>
            {detailLoading ? (
              <Text className={styles.sheetHint}>{t('common.loading')}</Text>
            ) : detailDays && detailDays.length > 0 ? (
              <View className={styles.sheetBody}>
                <Text className={styles.sheetSummary}>{detailSummary(detailDays, lang)}</Text>
                <ScrollView className={styles.sheetList} scrollY>
                  {detailDays.map((d, i) => (
                    <View key={d.date} className={`${styles.dayRow} ${i === 0 ? styles.dayRowToday : ''}`}>
                      <Text className={styles.dayDate}>{dayLabelOf(d.date, i, lang)}</Text>
                      <View className={styles.dayIcon}>
                        <WeatherGlyph family={weatherGlyph(d.code)} size={20} />
                      </View>
                      <Text className={styles.dayLabel}>{weatherLabel(d.code, lang)}</Text>
                      <Text className={styles.dayTemp}>
                        {d.min}~{d.max}°C
                      </Text>
                      <Text
                        className={`${styles.dayRain} ${
                          d.precipProb != null && d.precipProb >= 50 ? styles.dayRainHigh : ''
                        }`}
                      >
                        {d.precipProb != null ? `${d.precipProb}%` : '—'}
                      </Text>
                    </View>
                  ))}
                </ScrollView>
              </View>
            ) : (
              <Text className={styles.sheetHint}>{t('briefing.weatherEmpty')}</Text>
            )}
            <Text className={styles.sheetFoot}>{t('briefing.weatherSource')}</Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

export default BriefingPage;

