import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Button, Image, Input, Switch, ScrollView, Textarea } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import classnames from 'classnames';
import PromptModal from '@/components/PromptModal';
import DemoDataHint from '@/components/DemoDataHint';
import SyncConflictHint from '@/components/SyncConflictHint';
import { useUserStore } from '@/store/user';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { useT, useLanguageStore } from '@/store/language';
import { apiDeleteAccount, apiApplyPlan, apiSubmitFeedback } from '@/services/api';
import { signOut, resetPasswordForOld, getSession } from '@/services/cloudAuth';
import { feedbackListMine, kvClear, purgeMyH5Data, closureTicketInsert, supportTicketInsert, supportTicketListMine, ticketRepliesMine, type MyFeedbackRow, type MySupportTicketRow, type MyTicketReplyRow } from '@/services/cloudDb';
import { TERMS_TEXT, PRIVACY_TEXT, AI_SERVICES_TEXT } from '@/data/legal';
// 「最近登录」取数层 + 本地双语字典（2026-11-29 新增）。
// ⚠️ 文案**不走** src/store/language.ts —— 那个文件正被另一条会话占用（并行改动），
//    往里插键会连带把对方未完成的改动一起入库；本地字典的范式见 ./feedbackText.ts。
import {
  LOGIN_SESSION_TEXT,
  clearLoginSessions,
  fetchLoginSessions,
  formatLoginSessionTime,
  isChannelUnavailable,
  loginSessionDeviceLabel,
  shouldOfferRetry,
  type LoginSessionRow
} from '@/data/loginSessions';
import { AI_LABEL_VERSION } from '@/utils/aiLabel';
import { disabledAttr } from '@/utils/buttonDisabled';
import { openExternalPage } from '@/utils/externalLink';
import { pressableProps } from '@/utils/a11y';
import { guardUserText } from '@/utils/userTextGuard';
import { AVATAR_CLOUD_PREFIX, deleteAvatar, resolveAvatarUrl, uploadAvatar } from '@/services/cloudStorage';
import { SXM_ENTRY_URL } from '@/config/partners';
// 图书库接入预留（2026-12-09）：入口是否渲染由开关决定，默认关闭（线上看不到）。
import { BOOK_LIBRARY_ENTRY_ENABLED, BOOK_LIBRARY_ROUTE } from '@/config/bookLibrary';
import { fromNow, dayKey } from '@/utils/date';
import { getActivityLogs } from '@/utils/activityLog';
import type { ActivityLogItem } from '@/utils/activityLog';
import { useEscapeKey } from '@/hooks/useHotkeys';
import { lockBackgroundScroll } from '@/utils/scrollRestore';
import { resolveRenewal, shouldRemind } from '@/utils/renewal';
import {
  listHabits,
  removeHabit,
  setHabitAutoGuard,
  listRestorableRecords,
  undoHabitGuard,
  listHabitNotices,
  markHabitNoticeRead
} from '@/utils/habit';
import type { Habit, HabitGuardRecord, HabitNotice } from '@/utils/habit';
import { FEEDBACK_TEXT, FEEDBACK_TYPES, type FeedbackType } from './feedbackText';
import styles from './index.module.scss';

const isWeapp = process.env.TARO_ENV === 'weapp';
const isH5 = process.env.TARO_ENV === 'h5';
const AVATAR_KEY = 'user-avatar';
/** H5 预览端可选的预设头像 */
const AVATAR_PRESETS = ['🌅', '🌞', '🌱', '🐳', '🦊', '🐼'];
/** 「最近登录」最多展示几条（服务端保留 20 条，界面只列最近 5 条 —— 再多就成流水账了） */
const LOGIN_SESSION_DISPLAY_LIMIT = 5;

/** 通道标签 i18n key 映射 */



/** 危险操作确认按钮统一色值（设计文档第六章 B） */
const DANGER_COLOR = '#E85D2A';

/* 2026-12-10：设置类常量（偏好标签 / 回复风格 / 界面大小 / 屏蔽维度 / 推送三档与模块）
 * 随对应设置块一起搬到 pages/prefs —— 「我的」页不再渲染任何设置项，只留一行入口。
 * 搬移不改值、不改键名，见 prefs/index.tsx 头部说明。 */

/**
 * C-04 注销校验词：用户需在确认弹窗内键入该词才能提交。
 * ⚠️ 这是「用户输入的校验 token」，不是界面文案，故不走 i18n；
 *    英文语境下同样要求键入「清除」二字（与 mine.deleteInputHint 提示一致）。
 */
const DELETE_CONFIRM_WORD = '清除';

/* 2026-11-15 删除 SERVICE_CORP_ID：它只是 'TODO_CORP_ID' 占位，唯一的调用点
 * （openCustomerServiceChat 分支）已随客服入口改造一起删除。将来真要接企业微信客服，
 * 再按那时候的 API 重新加，不留一个看起来配过、实际是 TODO 的常量。 */
/* 2026-11-15 删除 SERVICE_EMAIL：'support@morningbrief.cn' 这个域名从未注册
 * （nslookup 返回 Non-existent domain），邮件必退信。客服统一走站内反馈 → 后台工单，
 * 不再对外暴露任何邮箱地址。 */

const LAST_DELETE_KEY = 'mb-last-delete-at';
const TICKET_HISTORY_KEY = 'mb-support-tickets';
const TICKET_KINDS = ['llm_events', 'feedback', 'client_errors'] as const;
type TicketKind = (typeof TICKET_KINDS)[number];
interface TicketHistoryItem { no: string; at: number; kinds: TicketKind[]; }
interface TicketForm {
  no: string;
  userRef: string;
  deletedAt: string;
  kinds: TicketKind[];
  note: string;
  contact: string;
  sending: boolean;
  error: string;
  done: boolean;
}
const makeTicketNo = () =>
  `T${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
const readTicketHistory = (): TicketHistoryItem[] => {
  try {
    const raw = Taro.getStorageSync(TICKET_HISTORY_KEY);
    return Array.isArray(raw) ? raw.slice(0, 5) : [];
  } catch {
    return [];
  }
};
const ticketDeletedAtLabel = (at: string) =>
  at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '';
interface TicketOutcome {
  no: string;
  /** 完成页是否允许展示单号：只有「插入成功 **且** 回读核到这一行」才为 true */
  ok: boolean;
}
interface CloseOutcome extends TicketOutcome {
  /** 云端是否真的清干净了（purge=ok 且 kvClear 有结果）；false 时完成页必须如实说未清完 */
  cleared: boolean;
}

/**
 * 注销时自动提单（2026-11-05）。
 * ⚠️ 顺序铁律：必须在 `signOut()` 之前调用 —— 工单写入依赖当前 `auth.uid()`，
 *    会话销毁后插入必失败；也不能把「用户重新登录再补提」当成默认路径。
 * 单号由调用方**在 purge 之前**生成并交给 purge 排除（v23），两处必须是同一个号，
 * 否则排除的不是这张单。返回 ok=false 时**不许**吞掉：完成页据此显示「工单未提交成功」，
 * 失败不阻断注销本身（数据该清的照清，登出照做）。
 */
const autoClosureTicket = async (no: string): Promise<TicketOutcome> => {
  try {
    // 注销回执只写 ticket_no / request_type；owner_id、created_at 由表默认值填。
    // 不传 userRef / note / contact —— 工单不是客服对话，不携带正文或 PII。
    const r = await closureTicketInsert({ ticketNo: no });
    if (r !== 'ok' && r !== 'duplicate') {
      console.error('[MinePage] close ticket insert =', r);
      return { no, ok: false };
    }
    return { no, ok: true };
  } catch (err) {
    console.error('[MinePage] close ticket insert threw:', err);
    return { no, ok: false };
  }
};
// 法务文本统一取自 src/data/legal.ts（与首启同意弹窗共用），勿在此重复声明
// v1.2 起 AI 记忆统一由 src/utils/memory.ts 管理；三入口（逐条删除 / 清空 / 开关）
// 已随 AI 个性化设置一起搬到 pages/prefs（2026-12-10）。
// 已知用户可见变更：老用户升级后原有的 4 条演示记忆不再预置，空态展示「暂无记忆」。

/* ---------------- 续费提醒偏好（2026-10-24） ----------------
 * 两个 key 都是**本机偏好**，刻意不进 cloudSync：
 *   · `mb_renew_remind`     —— 开关（默认开）
 *   · `mb_renew_remind_day` —— 上次提示的日期，用于"一天最多一次"的节流
 * 为什么不进同步：提醒是"在这台设备上看到的"，与账号无关；而且这是高频写（每次提示都写），
 * 进同步只会制造无意义的拉取/覆盖。功能记账（feature-usage）才需要跨端一致。 */
const RENEW_REMIND_KEY = 'mb_renew_remind';
const RENEW_REMIND_DAY_KEY = 'mb_renew_remind_day';

function readRenewRemindPref(): boolean {
  try {
    const v = Taro.getStorageSync(RENEW_REMIND_KEY);
    // 缺键返回 ''（不是 undefined）—— 默认开，所以只有明确写 false 才关
    return v === false ? false : true;
  } catch {
    return true;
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
    console.warn('[MinePage] save renew remind day failed:', err);
  }
}

function MinePage() {
  const { profile, usage, init } = useUserStore();
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const t = useT();
  const { lang } = useLanguageStore();
  const [avatar, setAvatar] = useState('');
  /** 云存储对象键（仅 H5 上传成功后有值）—— 换头像/换 emoji 时据此删旧文件，避免孤儿对象 */
  const [avatarObjectKey, setAvatarObjectKey] = useState('');
  const [logs, setLogs] = useState<ActivityLogItem[]>([]);
  const [docView, setDocView] = useState<'terms' | 'privacy' | 'ai' | null>(null);
  /** 注销二次确认弹窗 */
  const [deleteOpen, setDeleteOpen] = useState(false);
  // === 意见反馈（2026-10-24）：主动投诉/建议通道 ===
  // 草稿在关闭弹层后**保留**（mask 误触不该丢已写的内容），只有真正提交成功才清空。
  const [fbOpen, setFbOpen] = useState(false);
  const [fbType, setFbType] = useState<FeedbackType>('suggestion');
  const [fbContent, setFbContent] = useState('');
  const [fbContact, setFbContact] = useState('');
  const [fbSending, setFbSending] = useState(false);
  const [tk, setTk] = useState<TicketForm | null>(null);
  const [tkHistory, setTkHistory] = useState<TicketHistoryItem[]>([]);
  /** H5 注销完成页（含自动提单结果）；null = 未注销 */
  const [closeDone, setCloseDone] = useState<CloseOutcome | null>(null);
  /** 注销流程重入锁（useRef 而非 state：同一 tick 内连按两次，state 还没重渲染就已经进了第二轮） */
  const deleteBusyRef = useRef(false);
  // v2.2（2026-10-24）：续费提醒
  // 额度 / 功能记账 / 连续阅读已移入「会员中心」—— 同类信息只在一个地方出现
  const [remindOn, setRemindOn] = useState(true);
  // v2.1：习惯守护（列表 + 自动守护开关 + 守护记录 + 站内信）
  const [habits, setHabits] = useState<Habit[]>([]);
  const [guardRecords, setGuardRecords] = useState<HabitGuardRecord[]>([]);
  const [habitNotices, setHabitNotices] = useState<HabitNotice[]>([]);
  /* 「最近登录」（2026-11-29 新增）：异地 / 新设备 登录的告知链路。
   * 此前全仓没有任何实现 ⇒ 用户在别的设备上登过号，事后无从查证。
   * 诚实性：sessionsDegraded=true 表示**取不到**（不是「只有本机登录过」）——
   *   那种情况下界面必须说「暂时取不到登录记录」并给重试，不能显示成空列表。 */
  const [loginSessions, setLoginSessions] = useState<LoginSessionRow[]>([]);
  const [sessionsDegraded, setSessionsDegraded] = useState(false);
  /**
   * 降级原因（2026-12-01 新增）：用来区分「暂时取不到」（真故障/网络）与
   * 「**本端结构性不可用**」（H5：login_sessions 在微信云开发里，这条通道恒不可用）。
   * 两者在页面上**不能给同样的出口** —— 后者点「重试」多少次都不会成功。
   */
  const [sessionsReason, setSessionsReason] = useState<string | undefined>(undefined);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsClearing, setSessionsClearing] = useState(false);
  /** 「最近登录」区块是否展开（2026-11-29）：**默认收起** —— 见 JSX 处的 IA 约束说明。 */
  const [sessionsOpen, setSessionsOpen] = useState(false);
  /** 本地双语字典（不占 src/store/language.ts，见文件头 import 处的说明） */
  const sessionCopy = LOGIN_SESSION_TEXT[lang] || LOGIN_SESSION_TEXT.zh;

  /** 拉取最近登录记录。失败一律降级（空列表 + degraded），**不谎报**「只有这一台设备」。 */
  const loadLoginSessions = async () => {
    setSessionsLoading(true);
    const res = await fetchLoginSessions();
    setSessionsLoading(false);
    setLoginSessions(res.degraded ? [] : res.sessions);
    setSessionsDegraded(res.degraded);
    setSessionsReason(res.degraded ? res.reason : undefined);
  };

  /** 手动重试（取不到时唯一的出路 —— 必须给，否则用户只能干等） */
  const handleReloadSessions = () => {
    void loadLoginSessions();
  };

  /** 清除这些记录：服务端只删**自己**的（按上下文里的身份算，客户端传不了别人的）。
   *  失败必须说「清除失败」—— 谎报「已清除」会让用户以为记录没了其实还在。 */
  const handleClearSessions = () => {
    void (async () => {
      const confirmRes = await Taro.showModal({
        title: sessionCopy.clearConfirmTitle,
        content: sessionCopy.clearConfirm,
        // ⚠️ 按钮文案写成 zh/en 三元字面量（不是字典项）：
        //   ① Taro h5 的 showModal 对按钮文案有硬上限（中文 ≤4 个汉字 / 其它 ≤8 字符）；
        //   ② .tools/verify-modal-text.mjs 只能静态解析 t('key') 或 zh/en 字面量三元 ——
        //      变量（sessionCopy.xxx）它解析不出来，会判「无法静态解析成文案」而红。
        //   ③ 本轮不能往 src/store/language.ts 加键（那个文件正被另一条会话占用）。
        //   同文件既有先例：反馈复制结果弹窗的 confirmText 就是这么写的。
        confirmText: lang === 'zh' ? '清除' : 'Clear',
        cancelText: t('cancel'),
        confirmColor: DANGER_COLOR
      });
      if (!confirmRes.confirm) return;
      setSessionsClearing(true);
      const res = await clearLoginSessions();
      setSessionsClearing(false);
      if (res.degraded) {
        // ⚠️ 按**降级原因**分流，不是一律 error（2026-11-30 审查修复）：
        //   「通道本端结构性不可用」= 设计内的边界（H5 上 login_sessions 在微信云开发里，
        //   两套运行时）⇒ 按故障上报会把「我的」页判红
        //   （verify-routes 的 R2 判据：页面上不许有 console.error）。
        //   真故障（网络/服务端/代码异常）才留 error 痕迹（生产构建只保留 error）。
        if (isChannelUnavailable(res.reason)) {
          console.warn('[MinePage] clear login sessions unavailable (channel):', res.reason);
        } else {
          console.error('[MinePage] clear login sessions degraded:', res.reason);
        }
        Taro.showToast({ title: sessionCopy.clearFailed, icon: 'none' });
        return;
      }
      Taro.showToast({ title: sessionCopy.cleared, icon: 'success' });
      await loadLoginSessions();
    })();
  };

  /** 收起态那一行的摘要（2026-11-29）：**说真话**，四种状态各说各的。
   *  · 取不到  → 明说取不到（不是「只有本机登录过」那种反向谎言）
   *  · 正在取  → 明说在取
   *  · 一条没有 → 明说没有
   *  · 取到了  → 显示**最近一次**登录的时间（用户要判断的是「有没有我没印象的那次」）
   * 文案全部来自本地双语字典（src/data/loginSessions.ts），本页不新增硬编码中文界面文案。 */
  const sessionSummary = sessionsDegraded
    ? isChannelUnavailable(sessionsReason)
      ? sessionCopy.unavailable
      : sessionCopy.degraded
    : sessionsLoading && loginSessions.length === 0
      ? sessionCopy.loading
      : loginSessions.length === 0
        ? sessionCopy.empty
        : formatLoginSessionTime(loginSessions[0].at);

  useEffect(() => {
    init();
    // 仅挂载执行一次：init 为 store 动作，重渲染/语言切换无需重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // profile 就绪后回填习惯守护与站内信（设置类状态已搬到 pages/prefs，本页不再持有）
  useEffect(() => {
    setHabits(listHabits());
    setGuardRecords(listRestorableRecords());
    setHabitNotices(listHabitNotices());
  }, [profile]);



  // 每次切回「我的」页刷新近期动态（最新 3 条）+ 可能被其他页面改动过的共享状态
  useDidShow(() => {
    setLogs(getActivityLogs().slice(0, 3));
    setHabits(listHabits());
    setGuardRecords(listRestorableRecords());
    setHabitNotices(listHabitNotices());
    // 续费提醒开关在「会员中心」页改，回到本页要重读 —— 否则本页的到期提示会按旧开关走
    setRemindOn(readRenewRemindPref());
    // 最近登录：每次切回「我的」页重拉一次（登录记录是**跨设备**的事实，
    // 本机缓存看不到别的设备上刚发生的登录）。
    void loadLoginSessions();
  });

  /* ---------------- 续费管理（2026-10-24） ---------------- */
  // 判定全在 utils/renewal.ts（纯函数、有断言）。这里只负责「拿 profile → 决定要不要提示」。
  // profile 是异步来的（store.init），所以放在依赖 profile 的 effect 里，而不是 useDidShow：
  // 冷启动时 useDidShow 早于 profile 落库，在那里判会永远判成 status='none'。
  const renewal = useMemo(
    () =>
      resolveRenewal({
        subscribed: !!profile?.subscribed,
        expiredAt: profile?.expiredAt || undefined,
        today: dayKey()
      }),
    [profile?.subscribed, profile?.expiredAt]
  );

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


  /* ---------------- 支付对账兜底定时器（2026-12-10：偏好上报那支已随设置搬到 prefs） ---------------- */
  /** 支付成功后的对账兜底定时器（1800ms）；卸载时清理，避免卸载后 setState + 重复查单 */
  const payReconcileTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (payReconcileTimerRef.current) clearTimeout(payReconcileTimerRef.current);
    },
    []
  );

  // 恢复头像。三种取值来源（2026-10-26 接云存储后）：
  //   · `cloud:<对象键>` —— H5 上传到 WorkBuddy 云存储的头像（跨设备可用）：要换签名 URL 才能显示
  //   · emoji（长度 ≤4）—— 预设头像，本机/云端都能原样显示
  //   · 其它（小程序 saveFile 的本地路径）—— 只在微信端有效，H5 端读到一律按「无头像」处理（显示默认）
  useEffect(() => {
    try {
      const saved = Taro.getStorageSync(AVATAR_KEY) as string;
      if (!saved) return;
      if (saved.startsWith(AVATAR_CLOUD_PREFIX)) {
        const key = saved.slice(AVATAR_CLOUD_PREFIX.length);
        setAvatarObjectKey(key);
        void resolveAvatarUrl(key).then((url) => {
          // 取不到签名 URL（未登录/网络/后端不可用）→ 不硬塞空 src（会显示裂图），回退默认头像
          if (url) setAvatar(url);
          else console.error('[MinePage] cloud avatar unresolvable, fallback to default');
        });
        return;
      }
      if (saved.length <= 4 || isWeapp) setAvatar(saved);
    } catch (err) {
      console.warn('[MinePage] restore avatar failed:', err);
    }
  }, []);

  const doChangeAvatar = () => {
    if (isWeapp) {
      Taro.chooseMedia({
        count: 1,
        mediaType: ['image'],
        sizeType: ['compressed'],
        success: (res) => {
          const path = res.tempFiles?.[0]?.tempFilePath;
          if (!path) return;
          // 2026-10-26 修「重启后头像失效却提示已更新」：tempFilePath 是**临时**文件，
          // 微信重启/清理后失效，此处此前直接存它并提示成功 = 假成功。
          // 改为 saveFile 转存为本地永久文件（重启后仍可显示）；云存储 uploadFile→fileID
          // 仍是更优解，但依赖云开发环境（WX_APPID 三件套未就绪），届时替换这一处即可。
          Taro.saveFile({ tempFilePath: path })
            .then((r) => {
              // Taro 的 saveFile promise 类型是 Success|Fail 联合（lib 定义较糙），此处按成功分支收窄
              const saved = (r as { savedFilePath?: string }).savedFilePath;
              if (!saved) throw new Error('empty savedFilePath');
              setAvatar(saved);
              const ok = persistAvatar(saved);
              Taro.showToast({
                title: t(ok ? 'mine.avatarSaved' : 'mine.avatarTempOnly'),
                icon: ok ? 'success' : 'none'
              });
            })
            .catch((err) => {
              // 转存失败（本地缓存满等）：**不谎称已保存** —— 本次会话内显示新头像，
              // 明确告知重启后需重设，与真实行为一致。
              console.warn('[MinePage] save avatar failed:', err);
              setAvatar(path);
              Taro.showToast({ title: t('mine.avatarTempOnly'), icon: 'none' });
            });
        },
        fail: (err) => console.info('[MinePage] chooseMedia cancelled:', err && err.errMsg)
      });
    } else {
      // H5：这里只放预设 emoji。**Taro H5 的 showActionSheet 最多 6 项**，
      // 之前「上传照片 + 6 个 emoji」= 7 项会被 API 直接 fail，再被 catch 静默吞掉，
      // 表现就是「点更换头像毫无反应」。上传照片因此移到第一层菜单（见 handleAvatarTap）。
      Taro.showActionSheet({ itemList: AVATAR_PRESETS })
        .then((res) => {
          const next = AVATAR_PRESETS[res.tapIndex];
          if (!next) return;
          // 换成 emoji：云上那张图不再被引用 —— 删掉，避免孤儿对象；删失败只留痕
          if (avatarObjectKey) void deleteAvatar(avatarObjectKey);
          setAvatarObjectKey('');
          setAvatar(next);
          const ok = persistAvatar(next);
          Taro.showToast({
            title: t(ok ? 'mine.avatarSaved' : 'mine.avatarTempOnly'),
            icon: ok ? 'success' : 'none'
          });
        })
        .catch(() => {
          /* 静默：showActionSheet 被用户取消时 reject，是正常操作而非错误 */
        });
    }
  };

  /** H5 选图并上传到云存储。每个失败原因给**具体**提示，不谎称成功。
   *  未登录时明确说「登录后才能存到云端」——存储只对已登录用户开放，这是平台约束不是 bug。 */
  const pickAndUploadAvatar = () => {
    if (typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,image/gif';
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (!file) return;
      void (async () => {
        // 兜底 catch：uploadAvatar 自身已保证不抛，但这是挂在用户点击上的 async 回调 ——
        // 一旦某天有人往里加了个会抛的调用，没有这层就会变成「点了没反应」的静默失败。
        try {
          const res = await uploadAvatar(file);
          if (!res.ok) {
            const msg =
              res.reason === 'no-session'
                ? t('mine.avatarNoSession')
                : res.reason === 'too-large'
                  ? t('mine.avatarTooLarge')
                  : res.reason === 'too-large-compressed'
                    ? t('mine.avatarTooLargeCompressed')
                    : res.reason === 'bad-type'
                      ? t('mine.avatarBadType')
                      : t('mine.avatarNoStorage');
            Taro.showToast({ title: msg, icon: 'none', duration: 3000 });
            return;
          }
          // 立刻换签名 URL 显示（1 小时有效；下次进页面会重新取）
          const url = await resolveAvatarUrl(res.path);
          const prevKey = avatarObjectKey;
          setAvatarObjectKey(res.path);
          if (url) setAvatar(url);
          const persisted = persistAvatar(AVATAR_CLOUD_PREFIX + res.path);
          if (prevKey && prevKey !== res.path) void deleteAvatar(prevKey);
          // 存成功了但换不出可显示的 URL（签名服务异常）时**不谎称「已更新」**——
          // 用户眼前根本没变化，说「已更新」就是假成功。如实说「已保存、重进本页可见」。
          Taro.showToast({
            title: !persisted
              ? t('mine.avatarTempOnly')
              : url
                ? t('mine.avatarSaved')
                : t('mine.avatarSavedNoPreview'),
            icon: persisted && url ? 'success' : 'none',
            duration: persisted && url ? 1500 : 3000
          });
        } catch (err) {
          console.error('[MinePage] avatar upload crashed:', String((err && (err as Error).message) || err));
          Taro.showToast({ title: t('mine.avatarNoStorage'), icon: 'none', duration: 3000 });
        }
      })();
    };
    input.click();
  };

  /** 点头像：更换头像 或 查看浏览历史（v2.0 F26；2026-10-25 历史页并入热点页 ——
   *  switchTab 过去并置展开标记，热点页 useDidShow 读标记自动展开「最近浏览」） */
  /** 头像持久化：storage 满时 setStorageSync 会抛，抛了却报「已保存」就是假成功。
   *  返回 false 时调用方必须改成「本次会话有效」的文案。 */
  const persistAvatar = (value: string): boolean => {
    try {
      Taro.setStorageSync(AVATAR_KEY, value);
      return Taro.getStorageSync(AVATAR_KEY) === value;
    } catch (err) {
      console.error('[MinePage] persist avatar failed:', err);
      return false;
    }
  };

  const handleAvatarTap = () => {
    // 第三项「上传照片」单独放在这一层：Taro H5 的 showActionSheet 上限 6 项，
    // 塞进预设 emoji 那一层会变成 7 项而被 API 拒绝（历史 bug：点更换头像无反应）。
      Taro.showActionSheet({ itemList: [t('mine.avatarChange'), t('mine.browseHistory'), t('mine.avatarUpload')] })
      .then((res) => {
        if (res.tapIndex === 0) doChangeAvatar();
        else if (res.tapIndex === 2) pickAndUploadAvatar();
        else if (res.tapIndex === 1) {
          try {
            Taro.setStorageSync('library-open-history', 1);
          } catch {
            /* 标记写不进去就只是不自动展开 */
          }
          Taro.switchTab({ url: '/pages/library/index' }).catch(() => {
            Taro.navigateTo({ url: '/pages/library/index' });
          });
        }
      })
      .catch((err) => {
        // 取消是正常操作，不刷日志；其它失败（如参数超限）以前被静默吞掉，这里留痕便于排查
        const msg = String((err && (err as { errMsg?: string }).errMsg) || '');
        if (!/cancel/i.test(msg)) console.warn('[MinePage] avatar sheet failed:', msg || err);
      });
  };

  const isEmojiAvatar = (val: string) => val.length <= 4;


  /** 立即订阅：自动识别三端通道 → 下单 → 拉起支付 */

  /* 2026-12-10：偏好标签 / 回复风格 / 个性化推荐 / AI 记忆 / 屏蔽清单的处理函数
   * 已随对应设置块搬到 pages/prefs（逻辑逐字搬移，未改默认值与键名）。 */

  /* ---------------- v2.1 习惯守护：列表 / 开关 / 还原 / 站内信 ---------------- */
  /** 未读习惯站内信（仅展示未读，与价格通知同构） */
  const unreadHabitNotices = useMemo(() => habitNotices.filter((n) => !n.read), [habitNotices]);

  /** 重新拉取习惯相关本地状态（任何变更后统一刷新，避免多处遗漏） */
  const reloadHabitState = () => {
    setHabits(listHabits());
    setGuardRecords(listRestorableRecords());
    setHabitNotices(listHabitNotices());
  };

  /** 切换自动守护开关（默认关闭，开启即用户显式授权自动调整） */
  const handleToggleHabitGuard = (id: string, on: boolean) => {
    setHabitAutoGuard(id, on);
    reloadHabitState();
    Taro.showToast({ title: on ? t('habit.autoGuardOn') : t('habit.autoGuardOff'), icon: 'none' });
  };

  /** 删除习惯（二次确认，复用 memory 删除的同构写法） */
  const handleRemoveHabit = (habit: Habit) => {
    Taro.showModal({
      title: t('habit.removeTitle'),
      content: t('habit.removeBody', { title: habit.title }),
      cancelText: t('cancel'),
      confirmText: t('habit.removeConfirm'),
      confirmColor: DANGER_COLOR,
      success: (res) => {
        if (!res.confirm) return;
        removeHabit(habit.id);
        reloadHabitState();
      }
    });
  };

  /**
   * 撤销窗口内一键还原某次自动挪动。
   * 顺序：**先把日程改回原时段，远端成功后才在本地标记已撤销** ——
   * 否则写库失败会让记录从可还原列表消失、用户失去重试入口，却看到「已还原」。
   */
  const handleRestoreGuardRecord = async (record: HabitGuardRecord) => {
    const target = listRestorableRecords().find((r) => r.id === record.id);
    if (!target) {
      Taro.showToast({ title: t('habit.undoExpired'), icon: 'none' });
      reloadHabitState();
      return;
    }
    const result = await apiApplyPlan({
      events: [{ eventId: target.eventId, title: target.title, startTime: target.fromTime }]
    });
    if (!result.ok) {
      // 不改本地状态：记录仍留在可还原列表里，用户可重试
      console.warn('[MinePage] restoreHabitGuard failed, record kept for retry');
      Taro.showToast({ title: t('habit.undoFailed'), icon: 'none' });
      reloadHabitState();
      return;
    }
    undoHabitGuard(record.id);
    Taro.showToast({ title: t('habit.undoDone'), icon: 'none' });
    reloadHabitState();
  };

  /** 标记习惯站内信已读 */
  const handleReadHabitNotice = (id: string) => {
    markHabitNoticeRead(id);
    setHabitNotices(listHabitNotices());
  };

  /* 2026-12-10：屏蔽清单 / AI 精选 / 推送偏好 / 未成年人模式（含家长密码弹层）的处理函数
   * 已随对应设置块搬到 pages/prefs（逻辑逐字搬移，未改键名与默认值）。 */

  const handleOpenPrivacyManage = () => {
    const openPrivacyContract = (Taro as unknown as { openPrivacyContract?: (opt?: Record<string, unknown>) => Promise<unknown> })
      .openPrivacyContract;
    if (isWeapp && typeof openPrivacyContract === 'function') {
      openPrivacyContract
        .call(Taro, {})
        .catch(() => Taro.showToast({ title: t('mine.privacyWechatManage'), icon: 'none' }));
    } else {
      Taro.showToast({ title: t('mine.privacyWechatOnly'), icon: 'none' });
    }
  };

  /**
   * C-04 注销：我的（Tab）→ 账号与合规区块 → 账号注销行 → 弹窗内输入「注销」并确认 = 3 步。
   * 输入校验与确认合并在同一个 editable showModal 内，不新增层级。
   */
  /**
   * 退出登录（2026-10-15）。
   *
   * 与「注销账号」的分工（本条存在的全部理由）：
   *   · **登出** = 清掉云SDK 会话 + 本机的登录偏好，**保留全部业务数据**
   *     （日程/记账/购物清单/学习进度都在，换号登录后还在）；
   *   · **注销** = 不可逆，清本机 + 清云端 user_kv。
   * 此前只有后者，用户想换个账号只能注销，代价与意图严重不匹配。
   *
   * ⚠️ 清本机时**只删登录态相关键，不碰数据键**：
   *   一律用 removeStorageSync 精确删，而不是 Taro.clearStorageSync() ——
   *   后者会把记账、日程这些同步键一起清掉，用户重登后数据全没了，
   *   那就不是「退出登录」而是「注销账号」了。
   */
  const handleSignOut = () => {
    void (async () => {
      const confirmRes = await Taro.showModal({
        title: t('mine.signOutConfirmTitle'),
        content: t('mine.signOutConfirmContent'),
        confirmText: t('mine.signOutConfirmOk'),
        cancelText: t('common.cancel'),
        confirmColor: '#B42318',
      });
      if (!confirmRes.confirm) return;
      try {
        await signOut();
        // 清「下次自动登录」偏好：既然用户主动登出了，下次不该再被自动记住。
        // 反过来不清会让下次打开又被自动登录 —— 与「我刚退出了」的意图相反。
        try {
          Taro.removeStorageSync('sxm-remember-login');
        } catch {
          /* 存储不可用不影响登出本身 */
        }
        // 回到登录页：必须走 reLaunch 而非 navigateBack ——
        // 门禁在 App 层（app.tsx 的 useDidShow），留在栈里会显示一堆受保护页面。
        Taro.reLaunch({ url: '/pages/login/index' });
      } catch (err) {
        console.error('[MinePage] signOut failed:', err);
        Taro.showToast({ title: t('common.loadFailed'), icon: 'none' });
      }
    })();
  };

  /** 宫格·省心买（2026-10-25 外放）：行为逐端镜像购物页 PartnerEntry ——
   *  H5 打开同源独立服务 /sxm/（完整 PWA），失败降级复制提示；小程序进原生页。 */
  const handleGridSxm = () => {
    if (isH5) {
      void openExternalPage(SXM_ENTRY_URL).then((r) => {
        if (r !== 'opened') {
          Taro.showToast({
            title: r === 'copied' ? t('partner.copyHint') : t('partner.copyFail'),
            icon: 'none',
            duration: 3000
          });
        }
      });
      return;
    }
    Taro.navigateTo({ url: '/pages/sxm/index' });
  };

  const handleDeleteAccount = () => {
    setDeleteOpen(true);
  };

  /** 修改密码（2026-10-25，「账号与合规」卡片常驻入口）。
   *
   *  安全措施（一个都不少）：
   *    ① 必须先出示**旧密码** —— 服务端 sudo 校验通过才发 sudo_token，拿着别人手机改不了密；
   *    ② 新密码 ≥8 位（与登录注册同一阈值）；
   *    ③ 新密码 + 确认输入两次一致，防手滑设错把自己锁在外面；
   *    ④ password 类型输入不回显；提交按钮 busy 防连点；
   *    ⑤ 失败文案过 sdkDownText 口径：后端不可用 ≠ 旧密码错，不误导用户反复试。
   *  ⚠️ 只支持「知道旧密码」的改密。没设过密码的账户（手机号注册时未填）无法补设 ——
   *     服务端没有短信重置接口（SDK 穷举实录，见 cloudAuth.resetPasswordForOld 注释），
   *     弹窗底部如实说明，短信登录不受影响。 */
  /** 我的页分区折叠（2026-10-25 瘦身）：低频区默认收起，主路径（个人卡/宫格/订阅/通用设置）常开。
   *  折叠只是视觉收纳 —— 各区块的原 JSX 原样保留在折叠体里，门禁断言的源码模式不受影响。 */
  const [foldUsage, setFoldUsage] = useState(false);
  const [foldAccount, setFoldAccount] = useState(false);
  const [pwdOpen, setPwdOpen] = useState(false);
  const [oldPwd, setOldPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdErr, setPwdErr] = useState('');

  const openPwdEditor = () => {
    setOldPwd('');
    setNewPwd('');
    setConfirmPwd('');
    setPwdErr('');
    setPwdOpen(true);
  };

  const submitChangePassword = async () => {
    if (pwdBusy) return;
    if (!oldPwd || !newPwd) {
      setPwdErr(t('auth.errPassword'));
      return;
    }
    if (newPwd.length < 8) {
      setPwdErr(t('auth.errPassword'));
      return;
    }
    if (newPwd !== confirmPwd) {
      setPwdErr(t('mine.pwdErrMismatch'));
      return;
    }
    setPwdErr('');
    setPwdBusy(true);
    const res = await resetPasswordForOld({ oldPassword: oldPwd, newPassword: newPwd });
    setPwdBusy(false);
    if (res.error) {
      // sudo 失败通常是旧密码不对；后端整体不可用是另一回事，必须分开说（否则误导反复试）
      const down = res.error.kind === 'backend-unavailable' ? t('auth.errSdkUnavailable') : '';
      setPwdErr(down || t('auth.errWrongCredentials'));
      return;
    }
    setPwdOpen(false);
    Taro.showToast({ title: t('mine.pwdDone'), icon: 'success' });
  };

  /** 注销二次确认：必须逐字输入 DELETE_CONFIRM_WORD，H5 与小程序同一判据 */
  const confirmDeleteAccount = async (typed: string) => {
    // 旧实现在 showModal 拿不到 content（H5 的全部情况）时用 `: true` 兜底，
    // 等于 H5 上点一次确认就执行 kvClear + signOut + 清本机 —— 不可逆且无法挽回。
    // 现在没有兜底：内容不匹配一律拦下，弹窗保持打开让用户重输。
    if (typed.trim() !== DELETE_CONFIRM_WORD) {
      Taro.showToast({ title: t('mine.deleteInputMismatch'), icon: 'none' });
      return;
    }
    // 重入锁（2026-12-09）：确认弹窗能挡双击，挡不住回车连按 / 弹窗刚关又点一次。
    // 两轮并发注销时，后一轮的 purge 会把前一轮刚落库的回执一起删掉 —— 单号又对不上。
    // 锁只在本次页面会话内，跨标签仍需服务端排除（v23 的 p_keep_ticket）兜底。
    if (deleteBusyRef.current) return;
    deleteBusyRef.current = true;
    setDeleteOpen(false);
    // 删除后的收尾：H5 带自动提单结果 → 完成页；weapp 沿用 toast + 回首页
    const finishDelete = (close?: CloseOutcome) => {
      try {
        Taro.clearStorageSync();
        Taro.setStorageSync(LAST_DELETE_KEY, new Date().toISOString());
      } catch (err) {
        console.error('[MinePage] clear storage failed:', err);
      }
      if (close) {
        // 本机留档：自动提的单也要能在「补提交注销工单」里翻到
        const next = [
          { no: close.no, at: Date.now(), kinds: [...TICKET_KINDS] as TicketKind[] },
          ...readTicketHistory()
        ].slice(0, 5);
        try {
          Taro.setStorageSync(TICKET_HISTORY_KEY, next);
        } catch {
          /* 留档失败不影响注销结果 */
        }
        setCloseDone(close);
        return;
      }
      Taro.showToast({
        // ⚠️ 文案必须说真话（2026-10-29 审计）：weapp 的 deleteAccount 是**当场删**，
        //    H5 只清了 user_kv（llm_events / feedback / client_errors 仍在云端）。
        //    H5 的完成页由 finishDelete(close) 单独渲染，不走这条 toast。
        title: t(process.env.TARO_ENV === 'h5' ? 'mine.deleteDoneH5' : 'mine.deleteDone'),
        icon: 'none'
      });
      setTimeout(() => Taro.reLaunch({ url: '/pages/briefing/index' }), 1200);
    };
    // C-04 注销分端语义（2026-10-08 修正 H5 死路，2026-10-15 修正数据保留）：
    //   · h5：没有微信上下文（deleteAccount 云函数只认 getWXContext().OPENID，必抛 no openid），
    //     故 H5 不再调那个注定失败的云函数 —— 但**不等于服务端没有数据可删**。
    //     2026-10-13 H5 迁移后，cloudSync 的 18 个 SYNC_KEYS（购物清单/日程/浏览历史/
    //     学习进度/AI 记忆/聊天记录/设置…）是真写进云数据库 user_kv 的，owner_id 由
    //     DEFAULT auth.uid() 填充。此前这里只登出 + 清本机，**云端那份原封不动留着**
    //     （cloudDb.kvClear 有定义、零调用点），用户以为注销了，数据还在。
    //     故 H5 的「注销」= 先清云端同步键 → 登出 → 清本机。
    //     ⚠️ 顺序不可换：kvClear 依赖会话身份（RLS 按 auth.uid() 过滤），
    //        先 signOut 会让删除请求被数据库侧拒绝，data 变成「登出但云端还在」。
    //   · weapp：保持原逻辑，调 deleteAccount 真删服务端数据。
    if (process.env.TARO_ENV === 'h5') {
      // 清云端同步键。失败**不阻断**注销（不能因为云端抖动把用户卡在注销页），
      // 但必须留痕 —— 静默失败会变成又一份「以为删了其实没删」的数据。
      // 2026-10-31（I3b 客户端半件）：并行发起三表残留清偿（llm_events/feedback/
      // client_errors）。函数未部署（v3-h5-purge.sql 未在控制台执行）时返回
      // 'not-deployed' —— 属预期灰度状态，console.info 会被生产构建剔除，无需留痕；
      // 真失败才 console.error。必须在 signOut 之前把请求发出去（RLS 按 auth.uid()
      // 收敛，登出后调用会被数据库侧拒绝）。
      // 42501 按成因分流（2026-11-08 复审）：'denied-anon' = 会话已过期、请求实际以
      // anon 发出，属灰度态（完成页走工单补删）；'denied-authenticated' = 带有效会话
      // 仍被拒，说明 authenticated 的 EXECUTE 被改坏，**所有用户都清不掉数据** ——
      // 必须走 console.error，绝不能和灰度态一起静默。
      // 顺序铁律（2026-12-09 定稿）：先 await 清云端 8 表 → 清 kv → 提单 → 登出。
      // 旧写法是 void purge，purge 与 autoClosureTicket 存在竞态：工单刚插就被 purge
      // 删掉（purge 自己会清 support_tickets），而完成页照旧显示单号。
      // 现在两道闸：① 必须等 purge 返回再提单；② 单号提前生成并随 purge 下发，
      // 服务端清 support_tickets 时排除它（v23 的 p_keep_ticket）—— 就算这次请求在
      // 客户端超时、服务端还在跑，本轮回执也不在删除范围里。
      // 为什么不合成「清表 + 提单」一个服务端函数：那样客户端只剩一次调用，
      // 「清表 / 清 kv / 提单」三个结果就没法分别如实汇报（哪一步失败、要不要提示
      // 人工核查都失去了依据），与既定口径不符。这里保留四步、逐步 await + 回读。
      void (async () => {
        // 本轮回执号：**必须在 purge 之前定下来**。purge 拿它做删除排除（v23 的
        // p_keep_ticket），提单再用同一个号；分两次 makeTicketNo 等于「排除了一张、
        // 提交了另一张」，排除就白做了。
        const closureNo = makeTicketNo();
        const status = await purgeMyH5Data(closureNo).catch((err) => {
          console.error('[MinePage] purgeMyH5Data threw:', err);
          return 'failed' as const;
        });
        // 流程中途不再弹「已自动提交删除工单」的 toast：那一刻工单还没写，
        // 文案等于替尚未发生的事背书。清没清干净、单有没有落库，统一由完成页
        // 按 cleared / ok 如实分流（失败不谎报成功）。
        if (status !== 'ok') {
          console.error(`[MinePage] purgeMyH5Data = ${status} — 云端数据未清偿，需人工核查`);
        } else {
          console.info('[MinePage] purgeMyH5Data = ok');
        }

        const kvN = await kvClear().catch((err) => {
          console.error('[MinePage] kvClear failed:', err);
          return null;
        });
        if (kvN === null) {
          // ⚠️ 必须是 console.error：生产构建只保留 error，info/warn 会被整条剔除。
          console.error('[MinePage] kvClear returned null — 云端同步键可能未清除，需人工核查');
        } else {
          console.info('[MinePage] cloud user_kv cleared, rows =', kvN);
        }

        // 2026-11-05：注销即自动提单 —— 顺序 = 清云端 → 清同步键 → 提单 → 登出 → 完成页。
        // 前三步都依赖当前 auth.uid()，必须在 signOut 之前；提单失败不阻断注销。
        // autoClosureTicket 内部会回读核对：ok=true 才代表这张单真的能在库里核到。
        const ticket = await autoClosureTicket(closureNo);
        const cleared = status === 'ok' && kvN !== null;
        try {
          await signOut();
        } catch (err) {
          console.error('[MinePage] signOut failed:', err);
        }
        finishDelete({ ...ticket, cleared });
      })()
        .catch(async (err) => {
          console.error('[MinePage] delete flow failed:', err);
          finishDelete({ no: '', ok: false, cleared: false });
        })
        .finally(() => {
          deleteBusyRef.current = false;
        });
    } else {
      apiDeleteAccount()
        .then(() => finishDelete())
        .catch((err) => {
          console.error('[MinePage] deleteAccount failed:', err);
          Taro.showToast({ title: t('mine.deleteFailed'), icon: 'none', duration: 3000 });
        })
        .finally(() => {
          deleteBusyRef.current = false;
        });
    }
  };

  /* 2026-11-15：客服入口改为「直接提交反馈」。
   * 原来的实现让用户复制 support@morningbrief.cn 或公众号名再离开应用去发 —— 但那个
   * 邮箱域名根本没注册（nslookup 返回 Non-existent domain），邮件必退信，等于把投诉
   * 引到死路上。站内反馈已直通后台（feedback 表 + 后台可回复），所以入口直接打开反馈。 */
  const handleContactService = () => {
    setFbOpen(true);
  };

  const patchTk = (p: Partial<TicketForm>) => setTk((prev) => (prev ? { ...prev, ...p } : prev));

  const openTicket = () => {
    let at = '';
    try {
      at = String(Taro.getStorageSync(LAST_DELETE_KEY) || '');
    } catch {
      at = '';
    }
    setTkHistory(readTicketHistory());
    setTk({ no: makeTicketNo(), userRef: '', deletedAt: at, kinds: [...TICKET_KINDS], note: '', contact: '', sending: false, error: '', done: false });
    getSession()
      .then((s) => patchTk({ userRef: s?.user?.id || '' }))
      .catch(() => undefined);
  };

  const submitTicket = async () => {
    if (!tk) return;
    if (!tk.userRef) return patchTk({ error: t('mine.ticketNoUser') });
    if (!tk.kinds.length) return patchTk({ error: t('mine.ticketNoKind') });
    // A06：注销工单备注同属客服通道，只提示不硬拦；联系方式（A07）不扫。
    const noteOk = await guardUserText(tk.note.trim(), 'feedback', lang, {
      keepLabel: lang === 'zh' ? '仍然提交' : 'Submit anyway'
    });
    if (!noteOk) return;
    patchTk({ sending: true, error: '' });
    try {
      const r = await supportTicketInsert({
        ticketNo: tk.no,
        userRef: tk.userRef,
        localDeletedAt: tk.deletedAt || undefined,
        recordKinds: tk.kinds,
        note: tk.note.trim(),
        contact: tk.contact.trim()
      });
      if (r !== 'ok' && r !== 'duplicate') return patchTk({ sending: false, error: t('mine.ticketFail') });
      const next = [{ no: tk.no, at: Date.now(), kinds: tk.kinds }, ...tkHistory].slice(0, 5);
      setTkHistory(next);
      try {
        Taro.setStorageSync(TICKET_HISTORY_KEY, next);
      } catch { /* 本地留档失败不影响已提交结果 */ }
      patchTk({ sending: false, done: true });
    } catch (err) {
      console.error('[MinePage] supportTicketInsert failed:', err);
      patchTk({ sending: false, error: t('mine.ticketFail') });
    }
  };

  const closeClosureDone = () => {
    setCloseDone(null);
    Taro.reLaunch({ url: '/pages/briefing/index' });
  };

  const fbCopy = FEEDBACK_TEXT[lang];

  /**
   * 关闭反馈弹层：**不清草稿**。
   * 误触遮罩就丢掉刚打完的一段字，是最容易让人放弃反馈的那种细节。
   */
  /* 「我提交过的反馈与工单」（2026-11-15 起，2026-12-09 扩到删除工单）。
   * 为什么必须有：后台能给 feedback.reply 写答复、能给工单改状态，但用户侧没有入口
   * 就等于没回 —— 提交完再也找不到自己那条，也不知道有人处理过。
   * 读取靠 RLS（feedback_select_own / support_tickets_select_own / ticket_replies 的
   * own 策略），不需要新后端能力。
   * null = 还没加载/读失败，必须与「真的没有」分开渲染。
   * 三种数据分开存：删除工单表和回复表都是 v22 才有的，任何一个读不到都不该
   * 把已经能读到的反馈一起变成「空」。 */
  const [fbHistory, setFbHistory] = useState<MyFeedbackRow[] | null>(null);
  const [fbHistoryErr, setFbHistoryErr] = useState(false);
  const [stHistory, setStHistory] = useState<MySupportTicketRow[] | null>(null);
  const [stHistoryErr, setStHistoryErr] = useState(false);
  const [ticketReplies, setTicketReplies] = useState<MyTicketReplyRow[] | null>(null);
  const loadFbHistory = async () => {
    const [rows, tickets, replies] = await Promise.all([
      feedbackListMine(10),
      supportTicketListMine(10),
      ticketRepliesMine(30)
    ]);
    if (rows === null) {
      setFbHistoryErr(true);
      setFbHistory([]);
    } else {
      setFbHistoryErr(false);
      setFbHistory(rows);
    }
    if (tickets === null) {
      setStHistoryErr(true);
      setStHistory([]);
    } else {
      setStHistoryErr(false);
      setStHistory(tickets);
    }
    setTicketReplies(replies || []);
  };
  // 打开反馈弹层时拉一次（弹层关闭期间提交的记录，下次打开会看到）
  useEffect(() => {
    if (fbOpen) void loadFbHistory();
  }, [fbOpen]);
  const closeFeedback = () => setFbOpen(false);

  /* 工单状态口径：库里存 open/processing/done/rejected（feedback 老数据可能是中文），
   * 两种都归一后再显示 —— 用户不该看到英文枚举，也不该看到两种叫法。 */
  const ticketStatusText = (s: string) => {
    const v = String(s || '').trim().toLowerCase();
    if (v === 'processing' || v === '处理中') return lang === 'zh' ? '处理中' : 'In progress';
    if (v === 'done' || v === '已闭环' || v === 'closed') return lang === 'zh' ? '已处理' : 'Resolved';
    if (v === 'rejected' || v === '已驳回') return lang === 'zh' ? '未采纳' : 'Closed';
    return lang === 'zh' ? '待处理' : 'Pending';
  };

  /* 把两种工单 + 回复串成一张列表。feedback 有历史单条 reply（镜像列），
   * 没有线程时退回它 —— 老数据也能看到答复，不会因为上 v22 而失联。 */
  type MineHistoryItem = {
    key: string;
    tag: string;
    status: string;
    at: string;
    summary: string;
    replies: Array<{ body: string; at: string }>;
  };
  const historyItems: MineHistoryItem[] = (() => {
    const out: MineHistoryItem[] = [];
    const repliesOf = (source: string, id: string) =>
      (ticketReplies || [])
        .filter((r) => r.source === source && String(r.ticket_id) === String(id))
        .slice()
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
    (fbHistory || []).forEach((f) => {
      const thread = repliesOf('feedback', String(f.id));
      out.push({
        key: 'fb:' + f.id,
        tag: lang === 'zh' ? '反馈' : 'Report',
        status: ticketStatusText(f.status),
        at: String(f.created_at || ''),
        summary: String(f.content || '').slice(0, 40),
        replies: thread.length
          ? thread.map((r) => ({ body: r.body, at: r.created_at }))
          : (f.reply ? [{ body: f.reply, at: '' }] : [])
      });
    });
    (stHistory || []).forEach((t) => {
      out.push({
        key: 'st:' + t.id,
        tag: lang === 'zh' ? '删除工单' : 'Deletion',
        status: ticketStatusText(t.status),
        at: String(t.created_at || ''),
        summary: `${t.ticket_no} · ${lang === 'zh' ? '清除云端数据' : 'Clear cloud data'}`,
        replies: repliesOf('support', String(t.id)).map((r) => ({ body: r.body, at: r.created_at }))
      });
    });
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);
  })();

  /**
   * 提交意见反馈。
   *
   * 诚实性铁律：只有云端真实落库（`apiSubmitFeedback` 返回 true）才可以说「已收到」。
   * 其余一切路径 —— H5 表插入失败（会话失效/网络/约束拒绝）/ 抛错 —— 都走「复制全文 +
   * 告知邮件入口」，**不显示任何成功态**。把用户的投诉吞掉还回一句「提交成功」，
   * 比没有这个入口更糟。
   */
  const handleSubmitFeedback = async () => {
    if (fbSending) return;
    const content = fbContent.trim();
    const contact = fbContact.trim();
    if (!content) {
      Taro.showToast({ title: fbCopy.emptyHint, icon: 'none' });
      return;
    }
    /* A04：反馈是举报通道，共享模块已把 block 降级为 warn；这里只给“仍然提交”的
       显式出口，不做硬拦、不写审计表、不静默丢。 */
    const contentOk = await guardUserText(content, 'feedback', lang, {
      keepLabel: lang === 'zh' ? '仍然提交' : 'Submit anyway'
    });
    if (!contentOk) return;
    setFbSending(true);
    let landed = false;
    try {
      landed = await apiSubmitFeedback({ type: fbType, content, contact, page: 'mine' });
    } catch (err) {
      console.error('[MinePage] submitFeedback failed:', err);
      landed = false;
    }
    setFbSending(false);
    if (landed) {
      setFbContent('');
      setFbContact('');
      setFbOpen(false);
      Taro.showToast({ title: fbCopy.success, icon: 'none', duration: 2600 });
      void loadFbHistory();   // 下次打开弹层就能看到刚提交的这条
      return;
    }
    // 未落库：复制成可直接粘贴的邮件正文，明确告诉用户下一步
    const typeLabel = (FEEDBACK_TYPES.find((o) => o.id === fbType) || FEEDBACK_TYPES[0])[lang];
    const mailBody = `${fbCopy.title} · ${typeLabel}\n\n${content}${contact ? `\n\n${fbCopy.contactLabel}: ${contact}` : ''}`;
    let copied = false;
    try {
      await Taro.setClipboardData({ data: mailBody });
      copied = true;
    } catch (err) {
      console.error('[MinePage] copy feedback failed:', err);
    }
    Taro.showModal({
      title: copied ? fbCopy.copiedTitle : fbCopy.copyFailedTitle,
      content: copied ? fbCopy.copiedBody : fbCopy.copyFailedBody,
      confirmText: lang === 'zh' ? '知道了' : 'Got it',
      showCancel: false
    });
  };

  /**
   * 打开二级页。用 navigateTo（不是 switchTab）—— membership / prefs 都不是 tabBar 页，
   * 这样系统返回手势能回到「我的」，用户不会觉得"点进去就回不来了"。
   */
  const handleOpenMembership = () => {
    Taro.navigateTo({ url: '/pages/membership/index' }).catch((err) => {
      console.error('[MinePage] open membership failed:', err);
    });
  };

  const handleOpenPrefs = () => {
    Taro.navigateTo({ url: '/pages/prefs/index' }).catch((err) => {
      console.error('[MinePage] open prefs failed:', err);
    });
  };

  /** AI 助手（2026-10-27）：全站唯一 AI 入口。原晨报页底部输入条 + 全局悬浮球已移除。 */
  const handleOpenAssistant = () => {
    Taro.navigateTo({ url: '/pages/assistant/index' }).catch((err) => {
      console.error('[MinePage] open assistant failed:', err);
    });
  };

  /** 图书库（接入预留）：入口只在 BOOK_LIBRARY_ENTRY_ENABLED 为 true 时渲染。 */
  const handleOpenBookLibrary = () => {
    Taro.navigateTo({ url: BOOK_LIBRARY_ROUTE }).catch((err) => {
      console.error('[MinePage] open book library failed:', err);
    });
  };

  const renderRow = (label: string, valueNode: React.ReactNode, onClick?: () => void) => (
    <View className={styles.row} onClick={onClick}>
      <Text className={styles.rowLabel}>{label}</Text>
      <View className={styles.rowValue}>{valueNode}</View>
    </View>
  );

  /* ================================================================== */
  /* 弹层：Esc 关闭 + 背景滚动锁（2026-11-29）                          */
  /* ================================================================== */
  /**
   * Esc 关掉当前这一层（改前行为：本页 5 处 docMask **只接了背景点击**，
   * 按 Esc 毫无反应 —— 全仓只有 HotkeyHelp 接了 useEscapeKey）。
   *
   * 每层各挂一个 useEscapeKey：它内部有层栈，只让**最上层**响应 Esc，
   * 所以多层同时开着时 Esc 只关最上面那个，不会一次关掉两层。
   * 关闭动作与「点遮罩」完全一致（同一批 closeXxx），语义不分裂。
   */
  useEscapeKey(() => setDocView(null), docView !== null);
  useEscapeKey(() => closeFeedback(), fbOpen);
  useEscapeKey(() => {
    if (!tk || tk.sending) return;
    setTk(null);
  }, tk !== null);
  useEscapeKey(() => closeClosureDone(), closeDone !== null);
  useEscapeKey(() => setPwdOpen(false), pwdOpen);

  /**
   * 弹层打开时锁住背景滚动（改前行为：本页弹层开着时，遮罩下的页面仍能被滚轮滚走）。
   * 任一弹层开着就锁，全部关掉才恢复（lockBackgroundScroll 内部按层数计）。
   */
  const anyDialogOpen =
    docView !== null || fbOpen || tk !== null || closeDone !== null || pwdOpen;
  useEffect(() => {
    if (!anyDialogOpen) return;
    return lockBackgroundScroll();
  }, [anyDialogOpen]);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      {/* 云端不可用、已回退本地/演示实现时如实提示（诚实性，来源 briefing.degraded） */}
      {/* 2026-10-30：去掉 'getUsage' —— 它在 cloud.ts 的 REAL_LOCAL_ACTIONS 里
          （H5 回退读的是**真实本地**用量计数，不是演示数据）⇒ 永不登记降级，
          写在横幅清单里只是死配置，还会让人误以为「额度会降级」。 */}
      <DemoDataHint actions={['updateSettings', 'deleteAccount']} />
      {/* 跨设备同步冲突（本机未上传的修改 vs 云端较新版本）：未裁决前挂着，不静默丢数据 */}
      <SyncConflictHint />
      <View className={styles.userCard}>
        <Button className={styles.avatarBtn} onClick={handleAvatarTap}>
          <View className={styles.avatar}>
            {avatar ? (
              isEmojiAvatar(avatar) ? (
                <Text className={styles.avatarText}>{avatar}</Text>
              ) : (
                // 无障碍（2026-10-12）：头像给**有意义的 alt**（此前是空 alt + aria-hidden，按纯装饰处理）。
                // 理由：头像是「我是谁」的身份图像，给出名字比留白更有用；外层按钮的「点头像」文字
                // 表达的是**动作**，不能替代头像自身的含义。
                // Taro 的 Image 没有 alt 属性，H5 端唯一能透传到真实 <img> 的入口是 nativeProps
                // （见 @tarojs/components/dist/esm/image-*.js 的 render：h("img", {...nativeProps})），
                // 且 nativeProps 仅 h5 支持，故只在 H5 端传。
                <Image
                  className={styles.avatarImg}
                  src={avatar}
                  mode='aspectFill'
                  nativeProps={isH5 ? { alt: t('mine.avatarAlt'), decoding: 'async' } : undefined}
                />
              )
            ) : (
              <Text className={styles.avatarText}>🌅</Text>
            )}
          </View>
          <Text className={styles.avatarEdit}>{t('mine.avatarEdit')}</Text>
        </Button>
        <View className={styles.userBody}>
          {/* ⚠️ 不要在这里给"占位昵称"（原为 `|| '晨友'`）。档案取不到时（会话失效 / init 失败）
              显示一个名字，等于让用户以为"登录好了"—— 这正是本轮在修的"假身份"问题本身。
              空串只是没有名字，不是错误声明。（`07:30` 那处不同：那是应用的默认值，不是身份。）
              2026-11-19：数据层在「昵称为空」时回落到脱敏邮箱（如 p***@example.test），
              那是**身份**不是**称呼**，直接展示会让用户被一串邮箱号叫住。展示层按晨报页
              同一口径过滤（含 @ 视为非人名），退回「未设置昵称」——诚实，且不伪装成别人。 */}
          <Text className={styles.nickname}>
            {profile?.nickname && !profile.nickname.includes('@') ? profile.nickname : t('mine.noNickname')}
          </Text>
          {/* 档位只在一个地方说：卡片这里只写**到期日**（只有订阅才有），
              免费版的「免费版」统一交给下方订阅条 —— 原来昵称下写「免费版用户」、
              订阅条写「未订阅」、额度写「本月语音 0/20」，同一件事三种说法并排出现
              （2026-10-29 线上巡检）。 */}
          {profile?.subscribed && profile?.expiredAt ? (
            <Text className={styles.userMeta}>
              {t('mine.subStatusActive', { date: profile.expiredAt.slice(0, 10) })}
            </Text>
          ) : null}
        </View>
        {profile?.subscribed ? (
          <View className={styles.subBadge}>
            <Text className={styles.subBadgeText}>
              {profile.isEarlyBird ? t('mine.earlyBirdBadge') : t('mine.memberBadge')}
            </Text>
          </View>
        ) : null}
      </View>

      {/* ===== 功能宫格（2026-10-25）：高频功能从页面底部捞到顶部 =====
          记账/购物/学习原先埋在「其他入口」底卡（本轮已去重上移，底卡整卡移除）；
          浏览历史此前只藏在头像 actionSheet 里，全网搜索只在晨报页头部 ——
          宫格是它们第一排的一等入口。放在个人卡与订阅卡之间：先「我能用什么」再「要不要付费」。
          省心买（2026-10-25 外放）：独立产品，行为逐端镜像购物页 PartnerEntry ——
          H5 打开同源独立服务 /sxm/，小程序进原生页。 */}
      <View className={styles.featureGrid}>
        {([
          { icon: '🧾', label: t('mine.gridLedger'), url: '/pages/ledger/index' },
          { icon: '🛒', label: t('mine.gridShopping'), url: '/pages/shopping/index' },
          { icon: '🛍️', label: t('mine.gridSxm'), url: '/pages/sxm/index', external: true },
          { icon: '📚', label: t('mine.gridLearn'), url: '/pages/learn/index' },
          // 收件箱从 Tab 降级后，这里补一个固定入口（晨报首屏卡之外的第二个可达点）
          { icon: '📥', label: t('mine.gridInbox'), url: '/pages/inbox/index' },
          { icon: '🔍', label: t('mine.gridSearch'), url: '/pages/search/index' },
          { icon: '🏃', label: t('mine.gridSport'), url: '/pages/sport/index' },
          { icon: '🔔', label: t('mine.gridNotify'), url: '/pages/notify/index' }
        ] as Array<{ icon: string; label: string; url: string; external?: boolean }>).map((it) => (
          <View
            key={it.url}
            className={styles.featureTile}
            onClick={() => (it.external ? handleGridSxm() : Taro.navigateTo({ url: it.url }))}
          >
            <Text className={styles.featureIcon}>{it.icon}</Text>
            <Text className={styles.featureLabel}>{it.label}</Text>
          </View>
        ))}
      </View>

      {/* ===== 订阅状态条（2026-10-26）=====
          原 526px 订阅卡（方案 / 锁价 / 支付 / 续费管理）、139px 订阅记录、调价站内信，
          已整体移入「会员中心」页（pages/membership）。
          这里只留一行事实：我现在是什么档、这个月还能说几句话 —— 谈钱的事进去再谈。
          为什么状态条必须留在首屏：「我的」页第一个要回答的问题就是「我还是会员吗」，
          把这句话也藏进二级页，等于让人每次确认身份都要多点一次。 */}
      <View className={styles.subBar} onClick={handleOpenMembership}>
        <View className={styles.subBarMain}>
          <Text className={styles.subBarTitle}>
            {profile?.subscribed
              ? t('mine.subStatusActive', { date: (profile.expiredAt || '').slice(0, 10) })
              : t('mine.subStatusNone')}
          </Text>
          <Text className={styles.subBarMeta}>
            {usage && usage.voiceQuota > 0
              ? t('mine.quotaShort', { used: usage.voiceUsed, quota: usage.voiceQuota })
              : t('mine.quotaUnlimited')}
          </Text>
        </View>
        {/* 免费版用户的按钮不能写「管理订阅」——没有订阅可管理，点了只会进一个推销页。
            两个状态分别给对应动作，跳转目标仍是同一个会员中心。 */}
        <Text className={styles.subBarAction}>
          {profile?.subscribed ? t('mine.manageSub') : t('mine.subscribe')} ›
        </Text>
      </View>

      {/* 分组标题（2026-10-30）：把「常用」和「设置」分开。
          此前 10 张白卡视觉权重完全一致，用户扫不出主次。 */}
      <Text className={styles.groupLabel}>{t('mine.groupTools')}</Text>

      {/* 习惯守护与近期动态（2026-10-25 折叠 / 2026-10-26 改名）：
          额度、功能记账、连续阅读已移入「会员中心」—— 同类信息只在一个地方出现，
          这里只留「我的」页独有的：习惯列表与活动日志。
          默认收起：低频查看，展开才占高度。 */}
      <View className={styles.foldHeadCard} onClick={() => setFoldUsage(!foldUsage)}>
        <Text className={styles.foldIcon}>📊</Text>
        <Text className={styles.foldTitle}>{t('mine.foldHabit')}</Text>
        <Text className={styles.foldCaret}>{foldUsage ? '▾' : '›'}</Text>
      </View>
      {foldUsage ? (
        <>
      {/* v2.1 习惯守护：习惯列表 + 自动守护开关（默认关闭）+ 撤销窗口内一键还原 */}
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.habitSection')}</Text>
        <Text className={styles.habitHint}>{t('habit.sectionHint')}</Text>
        {habits.length > 0 ? (
          habits.map((habit) => (
            <View className={styles.row} key={habit.id}>
              <View className={styles.rowMain}>
                <Text className={styles.rowLabel}>{habit.title}</Text>
                <Text className={styles.valueHint}>
                  {habit.preferredStart} · {t('habit.durationLabel', { n: habit.durationMinutes })}
                </Text>
              </View>
              <Switch
                checked={habit.autoGuard}
                color={theme.color}
                onChange={(e) => handleToggleHabitGuard(habit.id, e.detail.value)}
              />
              <Text className={styles.memoryDelete} onClick={() => handleRemoveHabit(habit)}>
                {t('habit.removeConfirm')}
              </Text>
            </View>
          ))
        ) : (
          <Text className={styles.memoryEmpty}>{t('habit.none')}</Text>
        )}
        {/* 风险提示：自动守护默认关闭，开启即用户显式授权 */}
        <View className={styles.noticeBar}>
          <Text className={styles.noticeBarText}>{t('habit.autoGuardRisk')}</Text>
        </View>
        {/* 守护记录：仅在撤销窗口内展示，可一键还原到原时段 */}
        {guardRecords.length > 0 ? (
          <View className={styles.subSection}>
            <Text className={styles.subSectionTitle}>{t('habit.history')}</Text>
            {guardRecords.map((rec) => (
              <View className={styles.blockItem} key={rec.id}>
                <Text className={styles.blockValue}>
                  {t('habit.guardBarText', { title: rec.title, time: rec.toTime.slice(-5) })}
                </Text>
                <Text className={styles.linkText} onClick={() => handleRestoreGuardRecord(rec)}>
                  {t('habit.restore')}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>

      {/* v2.1 习惯守护站内信（独立 mb_habit_notices，仅展示未读） */}
      {unreadHabitNotices.length > 0 ? (
        <View className={styles.card}>
          {unreadHabitNotices.map((notice) => (
            <View className={styles.noticeItem} key={notice.id}>
              <Text className={styles.noticeTitle}>{t(notice.titleKey)}</Text>
              <Text className={styles.noticeBody}>{t(notice.bodyKey, notice.params)}</Text>
              <View className={styles.noticeActions}>
                <Text className={styles.linkText} onClick={() => handleReadHabitNotice(notice.id)}>
                  {t('mine.docRead')}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* 近期动态：最新 3 条日志（v2.0） */}
      <View className={styles.logCard}>
        <Text className={styles.logTitle}>{t('mine.recent')}</Text>
        {logs.length > 0 ? (
          logs.map((log) => (
            <View className={styles.logRow} key={log.id}>
              <Text className={styles.logIcon}>{log.icon}</Text>
              <Text className={styles.logText}>{log.text}</Text>
              <Text className={styles.logTime}>{fromNow(log.time)}</Text>
            </View>
          ))
        ) : (
          <Text className={styles.logEmpty}>
            {t('mine.recentEmpty')}
          </Text>
        )}
      </View>
        </>
      ) : null}

      {/* ===== AI 助手（2026-10-27）=====
          全站唯一的 AI 入口。之前有两处：晨报页底部常驻输入条、全局悬浮球。
          用户要求收敛成一个并放进设置层，页面上不再有悬浮物遮挡正文。 */}
      <View className={styles.card} onClick={handleOpenAssistant}>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('mine.assistantTitle')}</Text>
          <View className={styles.rowValue}>
            <Text className={styles.valueHint}>{t('mine.assistantDesc')}</Text>
            <Text className={styles.arrow}>›</Text>
          </View>
        </View>
      </View>

      {/* ===== 图书库（接入预留，2026-12-09）=====
          开关 BOOK_LIBRARY_ENTRY_ENABLED 默认 false ⇒ 线上不渲染这张卡；
          改成 true 才出现入口，点击进 pages/bookLibrary/index。
          与上面的 AI 助手卡同形同级：一行标题 + 右侧提示 + 箭头。 */}
      {BOOK_LIBRARY_ENTRY_ENABLED ? (
        <View className={styles.card} onClick={handleOpenBookLibrary}>
          <View className={styles.row}>
            <Text className={styles.rowLabel}>{t('bookLibrary.title')}</Text>
            <View className={styles.rowValue}>
              <Text className={styles.valueHint}>{t('bookLibrary.entryHint')}</Text>
              <Text className={styles.arrow}>›</Text>
            </View>
          </View>
        </View>
      ) : null}

      <Text className={styles.groupLabel}>{t('mine.groupSettings')}</Text>

      {/* ===== 数据保存说明（仅小程序端）=====
          小程序端 cloudSync.initCloudSync 非 H5 直接 return：44 个 SYNC_KEYS 全部不参与同步。
          此处如实告知“本机保存 / 不同步”，不承诺换机恢复，也不提“云端备份”。
          网页版与小程序版账号体系不同（auth.uid() vs openid），所以另加一句跨端不互通。 */}
      {process.env.TARO_ENV === 'weapp' ? (
        <View className={styles.card}>
          <Text className={styles.cardTitle}>{t('data.localOnlyTitle')}</Text>
          <Text className={styles.valueHint}>{t('data.localOnlyBody')}</Text>
          <Text className={styles.valueHint}>{t('data.crossEndNote')}</Text>
        </View>
      ) : null}

      {/* ===== 偏好设置入口（2026-10-26 建立；2026-12-10 成为本页唯一入口）=====
          2026-10-26：原 366px 通用设置卡（称呼 / 推送时间 / 提醒 / 城市 / 语速 / 音色，共 6 行）
          先移入 pages/prefs，本页留一行门。
          2026-12-10：推送偏好 / 未成年人模式 / AI 个性化 / 外观**也搬走了** ——
          此前本页既有设置项又有设置入口，等于一件事两个入口。现在这里只有门：
          「我的」回答「我是谁、我买了什么、我能去哪」，改设置统一进 pages/prefs。
          门必须显眼（放在设置分组第一张卡），因为「改推送时间」是真实高频动作。 */}
      <View className={styles.card} onClick={handleOpenPrefs}>
        <View className={styles.row}>
          <Text className={styles.rowLabel}>{t('mine.prefsTitle')}</Text>
          <View className={styles.rowValue}>
            <Text className={styles.valueHint}>{t('mine.prefsDesc')}</Text>
            <Text className={styles.arrow}>›</Text>
          </View>
        </View>
      </View>

      {/* 2026-12-10：外观（主题色 / 显示模式 / 界面大小 / 语言）随设置一起搬入 pages/prefs。 */}

      {/* 2026-12-10：推送偏好（数量三档 / 免打扰 / 模块开关 / 周末设置）与未成年人模式
          （含家长密码弹层）随设置一起搬入 pages/prefs。 */}

      {/* 账号与合规（F18 提审硬门槛；2026-10-25 折叠：法务文档与注销属极低频动作） */}
      <View className={styles.foldHeadCard} onClick={() => setFoldAccount(!foldAccount)}>
        <Text className={styles.foldIcon}>👤</Text>
        <Text className={styles.foldTitle}>{t('mine.settingAccount')}</Text>
        <Text className={styles.foldCaret}>{foldAccount ? '▾' : '›'}</Text>
      </View>
      {foldAccount ? (
        <>
      <View className={styles.card}>
        <Text className={styles.cardTitle}>{t('mine.settingAccount')}</Text>
        {/* 修改密码（2026-10-25 常驻入口）：安全措施见 submitChangePassword 注释。
            放在卡片首位 —— 账号安全先于合规文档阅读。 */}
        {renderRow(
          t('mine.pwdRow'),
          <>
            <Text className={styles.valueText}>{t('mine.pwdAction')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          openPwdEditor
        )}
        {renderRow(
          t('mine.terms'),
          <Text className={styles.arrow} onClick={() => setDocView('terms')}>
            ›
          </Text>,
          () => setDocView('terms')
        )}
        {renderRow(
          t('mine.privacy'),
          <Text className={styles.arrow} onClick={() => setDocView('privacy')}>
            ›
          </Text>,
          () => setDocView('privacy')
        )}
        {renderRow(
          t('mine.aiNotice'),
          <Text className={styles.arrow} onClick={() => setDocView('ai')}>
            ›
          </Text>,
          () => setDocView('ai')
        )}
        {renderRow(
          t('mine.privacyManage'),
          <>
            <Text className={styles.valueText}>{t('mine.manageAuth')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          handleOpenPrivacyManage
        )}
        {/* P0-2 合规可见性：只读展示 AI 标识说明与标识规范版本（法规强制，无开关） */}
        {renderRow(
          t('ai.metaHint'),
          <Text className={styles.valueText}>{t('ai.labelVersion', { version: AI_LABEL_VERSION })}</Text>
        )}
        {/* 注销后删除云端记录：页内工单（2026-11-05）。
            不再走邮件/复制邮箱；表单提交进 support_tickets，客服按 15 个工作日处理。 */}
        {renderRow(
          t('mine.ticketEntry'),
          <>
            <Text className={styles.linkText}>{t('mine.ticketHint')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          openTicket
        )}
        {renderRow(
          t('mine.service'),
          <Text className={styles.linkText}>{t('mine.serviceOnline')}</Text>,
          handleContactService
        )}
        {renderRow(t('mine.feedback'), null, () => setFbOpen(true))}
        {/* C-04：注销不可逆提示 + 15 个工作日处理时限（页内明示） */}
        <Text className={styles.deleteWarn}>{t('mine.deleteWarn')}</Text>
        {renderRow(
          t('mine.deleteAccount'),
          <>
            <Text className={styles.dangerText}>{t('mine.deleteData')}</Text>
            <Text className={styles.arrow}>›</Text>
          </>,
          handleDeleteAccount
        )}
      </View>

      {/* 隐私说明收进折叠体（2026-11-01，用户反馈「我的页下面没设计好」）：
          原先它是页尾一张独立大灰卡，把退出登录和法务区压得头重脚轻。
          法务正文本来就在本折叠体内可达（合规入口不变），摘要是补充说明，跟着进来语义也顺。 */}
      <View className={styles.privacyCard}>
        <Text className={styles.privacyText}>
          {t('mine.privacyNote')}
        </Text>
      </View>

        </>
      ) : null}

      {/* 「最近登录」（2026-11-29 新增）：异地 / 新设备 登录的**告知**。
          改前行为：全仓 grep「异地|新设备|上次登录|登录设备|会话记录」只命中三条注释 ⇒
          **零处理**，用户在别的设备上登过号，事后无从查证。
          文案全部来自本地双语字典（src/data/loginSessions.ts），本页不新增硬编码中文界面文案。
          诚实性：取不到时显示「暂时取不到登录记录」并给重试，
          **绝不**显示成「只有本机登录过」—— 那是反向谎言（用户据此以为账号没被别人碰过）。

          ⚠️ 2026-11-29 改成**默认收起**（只留一行入口，展开才渲染列表）。
             为什么：这块新增后把「我的」页总高顶破了 —— 实测 375 视口 1510px、640 视口 1453px，
             而 IA 约束是「总高 ≤ 1.8 屏」（上限分别是 1462px / 1440px，
             见 .tools/verify-layout-pages.mjs 的「我的页总高 ≤ 1.8 屏」断言）。
             那条上限是 2026-10 瘦身（交易与偏好拆到 membership / prefs 两页）的成果，**不许放宽**；
             改默认值是唯一正确的解法 —— 与本页习惯 / AI / 推送 / 账号四个低频区同一套折叠交互。
             **展开态的高度不受约束**：那是用户主动打开的，默认页高里根本没有它。
             收起态那行仍把状态说清楚（取不到 / 在取 / 没有 / 最近一次何时）⇒ 收起不等于隐瞒。 */}
      {/* LOGIN-SESSIONS-BLOCK-START */}
      <View className={styles.card}>
        {/* 折叠入口：标题 + 摘要 + 箭头，整行可点（点一下展开/收起）。
            行高 44PX（.row 的既有实尺）⇒ 命中区达标；不靠透明外扩，命中区不会压到邻居。 */}
        <View
          className={styles.row}
          onClick={() => setSessionsOpen((v) => !v)}
          {...pressableProps(sessionCopy.title)}
        >
          <Text className={styles.cardTitle}>{sessionCopy.title}</Text>
          <Text className={styles.sessionSummary}>{sessionSummary}</Text>
          <Text className={styles.arrow}>{sessionsOpen ? '▾' : '›'}</Text>
        </View>
        {sessionsOpen ? (
          <>
            <Text className={styles.valueHint}>{sessionCopy.hint}</Text>
            {sessionsDegraded ? (
              shouldOfferRetry(sessionsReason) ? (
                <>
                  {/* 摘要行已经说了「取不到」，这里只给重试入口（不重复同一句话）。
                      ⚠️ 只有**真故障**才给重试：本端结构性不可用（H5）时那条通道恒不可用，
                      点了必然再失败 —— 见 src/data/loginSessions.ts 的 shouldOfferRetry。 */}
                  <Text className={styles.sessionLink} onClick={handleReloadSessions}>
                    {sessionCopy.retry} ›
                  </Text>
                </>
              ) : (
                /* 本端结构性不可用（H5：这条通道恒不可用）⇒ **不给「重试」**。
                   如实说「本端不支持」并说明为什么，比给一个点不动的按钮更可信。 */
                <Text className={styles.valueHint}>{sessionCopy.unavailableHint}</Text>
              )
            ) : sessionsLoading && loginSessions.length === 0 ? (
              <Text className={styles.valueText}>{sessionCopy.loading}</Text>
            ) : loginSessions.length === 0 ? (
              <Text className={styles.valueText}>{sessionCopy.empty}</Text>
            ) : (
              <>
                {loginSessions.slice(0, LOGIN_SESSION_DISPLAY_LIMIT).map((row, idx) => (
                  <View className={styles.row} key={row.sessionId || `${row.at}-${idx}`}>
                    <Text className={styles.rowLabel}>{loginSessionDeviceLabel(row, lang)}</Text>
                    <View className={styles.rowValue}>
                      {/* 最新一条 = 本次登录写下的那条 ⇒ 标「当前会话」 */}
                      {idx === 0 ? (
                        <View className={styles.tag}>
                          <Text className={styles.tagText}>{sessionCopy.current}</Text>
                        </View>
                      ) : null}
                      <Text className={styles.valueText}>{formatLoginSessionTime(row.at)}</Text>
                    </View>
                  </View>
                ))}
                {/* 身份标识只给**脱敏**形式（服务端已 mask，原文不出服务端） */}
                {loginSessions[0] && loginSessions[0].openid ? (
                  <View className={styles.row}>
                    <Text className={styles.rowLabel}>{sessionCopy.account}</Text>
                    <View className={styles.rowValue}>
                      <Text className={styles.valueText}>{loginSessions[0].openid}</Text>
                    </View>
                  </View>
                ) : null}
                <Text className={styles.sessionLink} onClick={handleClearSessions}>
                  {sessionsClearing ? sessionCopy.clearing : sessionCopy.clear} ›
                </Text>
              </>
            )}
          </>
        ) : null}
      </View>
      {/* LOGIN-SESSIONS-BLOCK-END */}

      {/* 退出登录（2026-10-15）：与「注销账号」严格分开的两件事。
          此前**只有注销、没有登出** —— 用户想只是退出登录（换账号、把设备给别人），
          唯一的出口是「注销账号」，那会连带清空本机数据与云端同步键，代价过大。
          独立成条后：登出 = 清会话、留数据；注销 = 清数据、不可逆。
          放在「其他入口」之前、注销区块之后，保持「危险度递减」的阅读顺序。 */}
      <View className={styles.settingCard}>
        {/* 说明文字必须弱化（2026-10-30）：原来直接塞了个裸 Text，字号和「退出登录」
            一样大、并排在右侧，读起来像一句话被劈成两半。用 valueHint（小字次级色）。 */}
        {renderRow(
          t('mine.signOut'),
          <Text className={styles.valueHint}>{t('mine.signOutHint')}</Text>,
          handleSignOut
        )}
      </View>

      {/* 记账/购物/学习三行已上移至顶部功能宫格（2026-10-25 去重，原「其他入口」底卡整卡移除）。
          晨报页记账卡的「查看全部」直达保留，双入口不冲突。 */}

      {/* 协议/隐私半屏查看层 */}
      {docView ? (
        <View className={styles.docMask} onClick={() => setDocView(null)}>
          <View className={styles.docPanel} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>
              {docView === 'terms' ? t('mine.terms') : docView === 'privacy' ? t('mine.privacy') : t('mine.aiNotice')}
            </Text>
            <ScrollView scrollY className={styles.docBody}>
              <Text className={styles.docText}>
                {/* 法务原文只有中文版：英文界面下必须先声明「以中文版为准」，
                    不能让用户以为读到的是英文条款（诚实性，2026-10-12） */}
                {lang === 'en' ? `${t('legal.langNotice')}\n\n` : ''}
                {docView === 'terms' ? TERMS_TEXT : docView === 'privacy' ? PRIVACY_TEXT : AI_SERVICES_TEXT}
              </Text>
            </ScrollView>
            <Button className={styles.docClose} onClick={() => setDocView(null)}>
              {t('mine.docRead')}
            </Button>
          </View>
        </View>
      ) : null}

      {/* 2026-12-10：家长密码弹层随未成年人模式搬入 pages/prefs。 */}

      {/* 意见反馈弹层（2026-10-24）：类型四选 + 描述 + 可选联系方式。
          选择半屏层而不是新页面：反馈是「顺手说一句」，跳页会丢掉当前上下文，
          且不新增路由 = 不动 app.config、不增加首屏分包体积。
          提交按钮**只在提交中**才 disabled —— 内容为空时按下去要有 toast 说明缺什么，
          按了没反应才是更差的体验。 */}
      {fbOpen ? (
        <View className={styles.docMask} onClick={closeFeedback}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{fbCopy.title}</Text>
            <ScrollView scrollY className={styles.fbScroll}>
              <Text className={styles.fbIntro}>{fbCopy.intro}</Text>
              <Text className={styles.fbLabel}>{fbCopy.typeLabel}</Text>
              <View className={styles.fbTypes}>
                {FEEDBACK_TYPES.map((opt) => (
                  <View
                    key={opt.id}
                    className={classnames(styles.fbChip, fbType === opt.id && styles.fbChipActive)}
                    onClick={() => setFbType(opt.id)}
                  >
                    <Text className={classnames(styles.fbChipText, fbType === opt.id && styles.fbChipTextActive)}>
                      {opt[lang]}
                    </Text>
                  </View>
                ))}
              </View>
              <Text className={styles.fbLabel}>{fbCopy.contentLabel}</Text>
              <Textarea
                className={styles.fbTextarea}
                value={fbContent}
                maxlength={500}
                placeholder={fbCopy.contentPlaceholder}
                onInput={(e) => setFbContent(e.detail.value)}
              />
              <Text className={styles.fbCount}>{fbContent.length}/500</Text>
              <Text className={styles.fbLabel}>{fbCopy.contactLabel}</Text>
              <Input
                className={styles.fbInput}
                value={fbContact}
                maxlength={80}
                placeholder={fbCopy.contactPlaceholder}
                onInput={(e) => setFbContact(e.detail.value)}
              />
              {/* H5 没有 feedback 的 RPC 通道：提交前就说清实际送达方式，不留到点完才告知 */}
              {isWeapp ? null : <Text className={styles.fbNote}>{fbCopy.h5Note}</Text>}
            </ScrollView>
            <View className={styles.fbActions}>
              <Button className={styles.fbCancel} onClick={closeFeedback}>
                {t('cancel')}
              </Button>
              <Button
                className={styles.fbSubmit}
                disabled={disabledAttr(fbSending)}
                onClick={() => void handleSubmitFeedback()}
              >
                {fbSending ? fbCopy.submitting : fbCopy.submit}
              </Button>
            </View>
            {/* 人工通道不丢：原来的「复制邮箱 / 复制公众号 / 服务时间」action sheet 挂在这里 */}
            <Text className={styles.fbService} onClick={handleContactService}>
              {fbCopy.service}
            </Text>

            {/* 我提交过的反馈与工单 + 后台答复/状态（2026-12-09 扩到删除工单）。
                没有这个区块，后台写了回复用户也看不见；只显示反馈则注销申请像没提交过。 */}
            <View style={{ marginTop: '20PX' }}>
              <Text className={styles.fbLabel}>
                {lang === 'zh' ? '我提交过的反馈与工单' : 'My reports & requests'}
              </Text>
              {fbHistory === null || stHistory === null ? (
                <Text className={styles.fbIntro}>{lang === 'zh' ? '加载中…' : 'Loading…'}</Text>
              ) : historyItems.length === 0 ? (
                <Text className={styles.fbIntro}>
                  {fbHistoryErr || stHistoryErr
                    ? (lang === 'zh' ? '读取失败，稍后再试' : 'Could not load, try again later')
                    : (lang === 'zh' ? '还没有提交过反馈或工单' : 'Nothing submitted yet')}
                </Text>
              ) : (
                <>
                  {fbHistoryErr || stHistoryErr ? (
                    <Text className={styles.fbIntro} style={{ fontSize: '12PX' }}>
                      {lang === 'zh' ? '有一部分没读出来，下面是能读到的' : 'Some items could not be loaded'}
                    </Text>
                  ) : null}
                  {historyItems.map((it) => (
                    <View
                      key={it.key}
                      style={{ padding: '10PX 0', borderTop: '1PX solid rgba(0,0,0,0.06)' }}
                    >
                      <Text className={styles.fbIntro} style={{ fontSize: '13PX' }}>
                        {`[${it.tag}] ${it.status} · ${it.at.slice(0, 10)} · ${it.summary}`}
                      </Text>
                      {it.replies.map((r, i) => (
                        <Text
                          key={i}
                          className={styles.fbIntro}
                          style={{ marginTop: '6PX', fontSize: '13PX' }}
                        >
                          {`${lang === 'zh' ? '答复' : 'Reply'}${it.replies.length > 1 ? ' ' + (i + 1) : ''}：${r.body}`}
                        </Text>
                      ))}
                    </View>
                  ))}
                </>
              )}
            </View>
          </View>
        </View>
      ) : null}
      {tk ? (
        <View className={styles.docMask} onClick={() => !tk.sending && setTk(null)}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('mine.ticketTitle')}</Text>
            {isWeapp ? (
              <Text className={styles.fbNote}>{t('mine.ticketWeapp')}</Text>
            ) : tk.done ? (
              <>
                <Text className={styles.fbLabel}>{t('mine.ticketDoneTitle')}</Text>
                <Text className={styles.valueText}>{tk.no}</Text>
                <Text className={styles.fbNote}>{t('mine.ticketEta')}</Text>
              </>
            ) : (
              <>
                <Text className={styles.fbLabel}>{t('mine.ticketUser')}</Text>
                <Text className={styles.fbNote}>
                  {tk.userRef ? `${tk.userRef.slice(0, 4)}…${tk.userRef.slice(-4)}` : t('mine.ticketNoUser')}
                </Text>
                <Text className={styles.fbLabel}>{t('mine.ticketDeletedAt')}</Text>
                <Text className={styles.fbNote}>{ticketDeletedAtLabel(tk.deletedAt) || t('mine.ticketNoTime')}</Text>
                <Text className={styles.fbLabel}>{t('mine.ticketKinds')}</Text>
                <View className={styles.fbTypes}>
                  {TICKET_KINDS.map((kind) => (
                    <View key={kind} className={classnames(styles.fbChip, tk.kinds.includes(kind) && styles.fbChipActive)} onClick={() => patchTk({ kinds: tk.kinds.includes(kind) ? tk.kinds.filter((k) => k !== kind) : [...tk.kinds, kind] })}>
                      <Text className={classnames(styles.fbChipText, tk.kinds.includes(kind) && styles.fbChipTextActive)}>{kind}</Text>
                    </View>
                  ))}
                </View>
                <Textarea className={styles.fbTextarea} value={tk.note} maxlength={500} placeholder={t('mine.ticketNote')} onInput={(e) => patchTk({ note: e.detail.value })} />
                <Input className={styles.fbInput} value={tk.contact} maxlength={80} placeholder={t('mine.ticketContact')} onInput={(e) => patchTk({ contact: e.detail.value })} />
                {tk.error ? <Text className={styles.fbError}>{tk.error}</Text> : null}
                {tkHistory.length ? <Text className={styles.fbNote}>{t('mine.ticketHistory')}{tkHistory.map((i) => i.no).join(' / ')}</Text> : null}
              </>
            )}
            <View className={styles.fbActions}>
              {!isWeapp && !tk.done ? (
                <Button className={styles.fbSubmit} disabled={disabledAttr(tk.sending)} onClick={() => void submitTicket()}>
                  {tk.sending ? t('mine.ticketSending') : tk.error ? t('mine.ticketRetry') : t('mine.ticketSubmit')}
                </Button>
              ) : null}
              <Button className={styles.fbCancel} onClick={() => !tk.sending && setTk(null)}>{t('cancel')}</Button>
            </View>
          </View>
        </View>
      ) : null}

      {closeDone ? (
        <View className={styles.docMask} onClick={closeClosureDone}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('mine.closureDoneTitle')}</Text>
            {closeDone.ok ? (
              <>
                <Text className={styles.fbLabel}>{t('mine.closureTicketNo')}</Text>
                <Text className={styles.valueText}>{closeDone.no}</Text>
                {/* 清没清干净必须单独说：单号只代表「这张回执在库里」，不代表数据已删干净。
                    清表/purge 或清 kv 任一步失败都不能让完成页只显示成功。 */}
                {closeDone.cleared ? null : <Text className={styles.fbError}>{t('mine.deleteCloudWarn')}</Text>}
                <Text className={styles.fbNote}>{t('mine.closureEta')}</Text>
              </>
            ) : (
              <>
                <Text className={styles.fbError}>{t('mine.closureTicketFail')}</Text>
                <Text className={styles.fbNote}>{t('mine.closureTicketFailHint')}</Text>
              </>
            )}
            <View className={styles.fbActions}>
              <Button className={styles.fbSubmit} onClick={closeClosureDone}>
                {t('mine.closureDoneBtn')}
              </Button>
            </View>
          </View>
        </View>
      ) : null}

      {/* 修改密码弹层（与城市/反馈共用半屏语言与控件样式，不引入第三套观感） */}
      {pwdOpen ? (
        <View className={styles.docMask} onClick={() => setPwdOpen(false)}>
          <View className={classnames(styles.docPanel, styles.fbPanel)} onClick={(e) => e.stopPropagation()}>
            <Text className={styles.docTitle}>{t('mine.pwdRow')}</Text>
            <Input
              className={styles.fbInput}
              password
              value={oldPwd}
              maxlength={64}
              placeholder={t('mine.pwdOld')}
              onInput={(e) => setOldPwd(e.detail.value)}
            />
            <Input
              className={styles.fbInput}
              password
              value={newPwd}
              maxlength={64}
              placeholder={t('auth.passwordPlaceholder')}
              onInput={(e) => setNewPwd(e.detail.value)}
            />
            <Input
              className={styles.fbInput}
              password
              value={confirmPwd}
              maxlength={64}
              placeholder={t('mine.pwdConfirm')}
              onInput={(e) => setConfirmPwd(e.detail.value)}
            />
            {pwdErr ? <Text className={styles.fbError}>{pwdErr}</Text> : null}
            {/* 诚实边界：补设密码无服务端接口。短信登录不受影响，不会被锁在门外。 */}
            <Text className={styles.fbIntro}>{t('mine.pwdHintPasswordless')}</Text>
            <View className={styles.fbActions}>
              <Button className={styles.fbCancel} onClick={() => setPwdOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                className={styles.fbSubmit}
                disabled={disabledAttr(pwdBusy)}
                onClick={() => void submitChangePassword()}
              >
                {t('mine.pwdSubmit')}
              </Button>
            </View>
          </View>
        </View>
      ) : null}

      <PromptModal
        visible={deleteOpen}
        title={t('mine.deleteTitle')}
        description={t(process.env.TARO_ENV === 'h5' ? 'mine.deleteWarnH5' : 'mine.deleteWarn')}
        placeholder={t('mine.deleteInputHint')}
        initialValue=''
        confirmText={t('mine.deleteSubmit')}
        cancelText={t('cancel')}
        danger
        onConfirm={(value) => void confirmDeleteAccount(value)}
        onCancel={() => setDeleteOpen(false)}
      />
    </View>
  );
}

export default MinePage;
