import { pressableProps } from '@/utils/a11y';
import { ONBOARD_PENDING_KEY } from '@/components/Onboarding/state';
import React, { useEffect, useState } from 'react';
import Taro, { useDidShow, useDidHide } from '@tarojs/taro';
import { View, Text, Input } from '@tarojs/components';
import { themeModeClass, useThemeMode } from '@/store/theme';
import { useT } from '@/store/language';
import {
  needsAuthGate,
  isCloudReady,
  getSession,
  consumeGateRedirect,
  AUTH_LOGIN_SHOW_EVENT,
  AUTH_LOGIN_HIDE_EVENT,
  AUTH_LOGIN_SUCCESS_EVENT,
  signInWithPassword,
  sendLoginCode,
  verifyLoginCode,
  requestPasswordReset,
  requestPasswordResetByPhone,
  signOut,
  isPhoneIdentifier,
  type AuthIdentifier
} from '@/services/cloudAuth';
import { ensureCaptchaPassed } from '@/utils/captcha';
import { checkPassword, passwordStrength } from '@/utils/passwordPolicy';
import { markEphemeralSession, markPersistentSession, notifyAuthChange } from '@/services/sessionBus';
import { kvGetAll, kvSetMany } from '@/services/cloudDb';
import {
  decidePostLogin,
  switchDoneKey,
  switchDismissKey,
  SWITCH_DISMISS_TTL_MS
} from '@/services/bindPhoneGate';
import DialCodePicker from '@/components/DialCodePicker';
import { DEFAULT_DIAL_CODE, isSupportedDialCode } from '@/data/dialCodes';
import { buildPhoneE164, normalizeNational, validateNational } from '@/utils/phoneIntl';
import styles from './index.module.scss';

/** 阶段：校验中 → 显示登录表单。已登录不在这里"放行渲染"，而是**跳转到应用首页**。 */
type Phase = 'checking' | 'form';
type Tab = 'password' | 'otp' | 'signup' | 'forgot';

/** 页签的 i18n 键（三处共用：渲染文案、键盘 aria-label）。抽出来避免两处写法漂移。 */
const TAB_LABEL_KEY: Record<Tab, 'auth.tabPassword' | 'auth.tabOtp' | 'auth.tabSignup' | 'auth.tabForgot'> = {
  password: 'auth.tabPassword',
  otp: 'auth.tabOtp',
  signup: 'auth.tabSignup',
  forgot: 'auth.tabForgot'
};
/** 登录标识通道：邮箱 或 手机号（短信验证码）。默认手机号（产品决策）。 */
type IdChannel = 'email' | 'phone';

/**
 * 是否 H5（发布版）通道。
 * ⚠️ 微信小程序端**没有短信通道**：身份由微信提供（云函数 login 拿 openid），
 *    压根不需要「账号 + 密码」这套。所以那里**不许**给出「忘记密码」入口 ——
 *    给一个做不到的入口，用户点下去只会撞上一句「云服务不可用」（2026-10-29 审计）。
 */
const IS_H5 = process.env.TARO_ENV === 'h5';

/** 「获取验证码」同一次流程里的凭据。**必须活在事件之外** ——
 *  SDK 约定：获取验证码与提交验证是两个独立动作，提交时**不得再次发送**（否则每个码都作废）。 */
interface PendingOtp {
  id: AuthIdentifier;
  verificationId: string;
  isExistingUser: boolean;
}

const RESEND_SECONDS = 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** 手机号校验已交给 `validateNational(dialCode, account)`（支持国际区号）。
 *  原 `PHONE_RE = /^1\d{10}$/` 只适用于中国大陆，支持国际号码后必须删掉 ——
 *  否则 +852 的 8 位号码永远过不了前端校验。
 *  大陆的 `/^1[3-9]\d{9}$/` 形态约束（11 位、1 开头、第二位 3–9，排除 12 服务号）
 *  移到了 dialCodes 表的 `pattern` 字段。 */

/** 区号偏好的本地留存键。换区号 = 换登录标识，与「记住登录」无关，只记用户的选择。 */
const DIAL_CODE_KEY = 'sxm-dial-code';

/** 读区号偏好。⚠️ Taro 对不存在的键返回**空串 `''` 而不是 undefined**
 *  （见 readRememberLogin 的同一处证据），所以必须显式判类型 + 判是否受支持，
 *  否则一个空串或历史脏值就会被当成合法区号，拼出 `+` 开头的空号码。 */
function readDialCode(): string {
  try {
    const v = Taro.getStorageSync(DIAL_CODE_KEY);
    return typeof v === 'string' && isSupportedDialCode(v) ? v : DEFAULT_DIAL_CODE;
  } catch {
    return DEFAULT_DIAL_CODE;
  }
}

/** 翻译函数的最小结构类型（只为下面那个错误归一用，避免为此把 LangKey 拖进来） */
type AuthErrKey =
  | 'auth.errSdkUnavailable'
  | 'auth.errNetwork'
  | 'auth.errRateLimited'
  | 'auth.errOtpInvalid'
  | 'auth.errInvalidRequest';
type TranslateFn = (key: AuthErrKey) => string;

/**
 * 错误归一（**一处收口**）：`cloudAuth.safeAuth` 在「SDK 根本没加载 / 连不上后端」时
 * 返回 `error.kind === 'backend-unavailable'`，它和「凭证错」「验证码错」是**完全不同的事实**。
 * 如果不在展示层把它识别出来，各提交分支就会各写各的文案 —— 实测过：CDN 被屏蔽时
 * 用户填**完全正确**的邮箱密码点登录，拿到的是「账号或密码不正确」，于是去重置密码（同样会失败），
 * 把「依赖挂了」误判成「自己记错了」。那是不实告知。
 *
 * 所有提交分支都必须过这个函数；返回 null 时才用各自的兜底文案。
 * 注意不要顺手把 `error.message` 透出去 —— 密码登录刻意不区分"账号不存在/密码错"，
 * 透传 SDK 原文会破坏这个反枚举口径（见 submitPassword）。
 *
 * ★ 2026-10-29 审计复检：**按 kind 分流到不同文案，不能只判一种**。
 *   原来只认 `backend-unavailable`，其余全部落到分支兜底文案，于是：
 *     · `rate-limited`（被限流）→ 显示「多半是网络抖了一下，再点一次」
 *       ⇒ 用户会照着连续点，而连续点必然继续被拒 ⇒ 死循环；
 *     · `network`（网络不可达）→ 也显示「多半是网络抖了一下」，但它的正确说法是
 *       「连不上服务器，**这一步不是你的密码错了**」——否则用户会先去改密码；
 *     · `invalid-request`（参数/状态不合法）→ 归到通用文案，用户不知道自己该换什么。
 *   SDK 实际会回的 kind 见 src/assets/wb-sdk.js（network / invalid-request / email /
 *   phone / unauthenticated）+ 服务端 429（rate-limited），本仓自造的还有
 *   `backend-unavailable` 与 `unknown`。
 */
function sdkDownText(
  error: { kind?: string; message?: string } | null | undefined,
  t: TranslateFn
): string | null {
  if (!error || !error.kind) return null;
  switch (error.kind) {
    case 'backend-unavailable':
      return t('auth.errSdkUnavailable');
    case 'network':
      return t('auth.errNetwork');
    case 'rate-limited':
    case 'rate_limited':
      return t('auth.errRateLimited');
    case 'invalid-request':
    case 'invalid_request':
      return t('auth.errInvalidRequest');
    default:
      return null;
  }
}

/**
 * 验证码校验场景的错误文案（P2-10，2026-12-08）。
 *
 * 为什么不能复用 sdkDownText：SDK 把**所有** HTTP 400 都归成 `invalid-request`
 * （`src/assets/wb-sdk.js` 的 `case 400:return"invalid-request"`），而验证码错/过期
 * 在服务端正是 400。于是改前用户输错验证码，看到的是「参数或状态不合法」——
 * 既不是他做错的事，也不知道下一步该干什么，只会反复重试直到被限流。
 *
 * 这里**只对验证码/重置场景**改口径：密码登录仍走 sdkDownText + 反枚举通用文案，
 * 因为那里说真话会泄露「账号是否存在」。验证码场景没有枚举风险（码是发到
 * 用户声称持有的号码上的），应该说清楚。
 */
function otpErrText(error: { kind?: string; message?: string } | null | undefined, t: TranslateFn): string | null {
  if (!error) return null;
  if (error.kind === 'invalid-request' || error.kind === 'invalid_request') return t('auth.errOtpInvalid');
  return sdkDownText(error, t);
}

/** 隐私同意的本地留存键。**默认不勾选** —— 未经用户主动同意不得发起任何登录/取码动作。 */
const PRIVACY_CONSENT_KEY = 'sxm-privacy-consent';

/**
 * 「下次自动登录」的本地留存键。
 *
 * ⚠️ 这里存的**不是令牌** —— 会话令牌由云 SDK 的 SessionStore 持有，
 * 写在其内部的 localStorage（key 前缀 `workbuddy-cloud.session.`），本应用不碰。
 * 本键只记「用户是否希望被记住」这一个偏好值。
 *
 * 为什么要做这个开关：会话**本来就会**被持久化（关掉页面再打开仍然是登录态）。
 * 若 UI 上不给选择，等于替用户默认做了决定 —— 那既不合《个人信息保护法》的
 * 「自主决定权」，也让「换人用这台电脑」变得不可控。
 * 取消勾选 = 登出时**主动清掉 SDK 的会话**，下次必须重新走验证码。
 */
const REMEMBER_LOGIN_KEY = 'sxm-remember-login';

/* ---------------- 发码冷却（P2-5，2026-12-08） ----------------
 * 改前只有 React state 里的 60s 倒计时：刷新页面即清零 ⇒ 同号码可以无限连发。
 * 现在把「下次可发时间 + 失败等级」落到本地，刷新后仍然生效；429 走指数退避。
 * ⚠️ 这只是**前端**限流，挡不住改脚本/换设备；服务端配额必须在平台侧配置（见报告）。 */
const OTP_COOLDOWN_KEY = 'sxm-otp-cooldown';
const OTP_BASE_MS = 60_000;
const OTP_MAX_MS = 15 * 60_000;
/** 非限流类发码失败的冷却：短，防连点即可；网络类不冷却（用户应当可以立刻重试） */
const OTP_SOFT_RETRY_MS = 15_000;

function otpIdKey(id: AuthIdentifier): string {
  return isPhoneIdentifier(id) ? `phone:${id.phone}` : `email:${id.email.trim().toLowerCase()}`;
}

function readOtpCooldown(id: AuthIdentifier): { nextAt: number; level: number } | null {
  try {
    const raw = Taro.getStorageSync(OTP_COOLDOWN_KEY);
    if (!raw || typeof raw !== 'object') return null;
    const rec = (raw as Record<string, unknown>)[otpIdKey(id)] as { nextAt?: unknown; level?: unknown } | undefined;
    if (!rec || typeof rec.nextAt !== 'number') return null;
    return { nextAt: rec.nextAt, level: typeof rec.level === 'number' ? rec.level : 0 };
  } catch {
    return null;
  }
}

function writeOtpCooldown(id: AuthIdentifier, nextAt: number, level: number): void {
  try {
    const raw = Taro.getStorageSync(OTP_COOLDOWN_KEY);
    const map = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    map[otpIdKey(id)] = { nextAt, level };
    Taro.setStorageSync(OTP_COOLDOWN_KEY, map);
  } catch {
    /* 存储不可用：本次会话内仍有 state 倒计时 */
  }
}

/** 429 的指数退避：60s → 120s → 240s → 480s → 900s（封顶） */
function rateLimitBackoffMs(level: number): number {
  return Math.min(OTP_BASE_MS * 2 ** Math.max(0, level - 1), OTP_MAX_MS);
}


/** 默认记住：与实际行为一致（SDK 侧本来就持久化），且登录态是本应用的门禁前提。 */
function readRememberLogin(): boolean {
  try {
    const v = Taro.getStorageSync(REMEMBER_LOGIN_KEY);
    // ⚠️ Taro 对**不存在的键返回空串 ''，不是 undefined**（证据：cloudSync.ts:156
    // 「rawGet 为空串 '' 时也跳过」）。所以这里必须把 '' / null / undefined 都
    // 当成「用户从没设置过」→ 默认 true。
    // 踩过一次：最初写成 `v === undefined ? true : v === true`，
    // 而空串走else 分支得false → 首访就是未勾选，与设计意图相反。
    if (v === undefined || v === null || v === '') return true;
    return v === true;
  } catch {
    return true;
  }
}

/* ---------------- 切换账号（P1-2 / P2-2）：标记按 uid 作用域 ---------------- */

/** 读当前 uid 的「已切换」标记。旧设备级键**故意不读**：无法判断属于哪个账号，
 *  继承它等于让 A 的标记替 B 免检（审计 P2-2 的核心问题）。 */
function readSwitchDone(uid: string): boolean {
  if (!uid) return false;
  try {
    return Taro.getStorageSync(switchDoneKey(uid)) === true;
  } catch {
    return false;
  }
}

/** 读当前 uid 的「跳过」标记并判 TTL（值为时间戳）。 */
function readSwitchDismissed(uid: string): boolean {
  if (!uid) return false;
  try {
    const v = Taro.getStorageSync(switchDismissKey(uid)) as number | boolean | '';
    const at = typeof v === 'number' ? v : 0;
    return at > 0 && Date.now() - at < SWITCH_DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

function markSwitchDone(uid: string): void {
  if (!uid) return;
  try {
    Taro.setStorageSync(switchDoneKey(uid), true);
  } catch {
    /* 存储不可用也不阻塞：最坏只是下次多提示一次 */
  }
}

function readPrivacyConsent(): boolean {
  try {
    return Taro.getStorageSync(PRIVACY_CONSENT_KEY) === true;
  } catch {
    return false;
  }
}

/** 两个 AuthIdentifier 是否指向同一账号（同通道且同值）。用于「换了通道/号码必须重新取码」。 */
function sameId(a: AuthIdentifier | null, b: AuthIdentifier): boolean {
  if (!a) return false;
  if (isPhoneIdentifier(a) && isPhoneIdentifier(b)) return a.phone === b.phone;
  if (!isPhoneIdentifier(a) && !isPhoneIdentifier(b)) return a.email === b.email;
  return false;
}

/**
 * 进入门禁：**未登录一律不得进入应用**（H5 / 发布版）。
 *
 * 为什么要有它：发布版是公开链接，此前任何人拿到链接就能进入，而 H5 的数据隔离用的是
 * localStorage 里自生成的 UUID —— 等于没有身份。现在进入前必须通过云服务认证。
 *
 * ⚠️ 2026-10-13 更正（此前注释有误）：早期注释称「Web 应用不支持手机号登录、别加手机号」——
 *   那是 2026-10-05 对旧 SDK 的读数。**当前 cloud-service 的 auth 规范明确 Phone (SMS) OTP
 *   在 Web app 受支持**（能力表 Phone (SMS) OTP: Web=yes），且 `services/cloudAuth.ts` 的
 *   `sendOtp/verifyOtp` 早已按 `{ phone }` 实现。故本页提供**邮箱 / 手机号双通道**，默认手机号。
 *   ⚠️ 运行前提：手机号短信 Provider 需在 WorkBuddy 管理后台为「私人晨报助理」**打开开关**；
 *     未打开时手机号取码会在服务端报错（UI 会给明确提示，可切回邮箱）。
 *
 * 平台差异（有意为之）：
 *   · H5 / 发布版：走云服务认证（邮箱 / 手机号）。未登录时**由 app.tsx 重定向到本页**（独立页面，
 *     不是"在 App 里不渲染 children"—— 那种做法会打断 Taro 的页面生命周期，
 *     实测抛「没有找到页面实例」并整页白屏）。
 *   · 微信小程序：身份由微信提供（云函数 login 拿 openid），无需再让用户登一次，
 *     故 `needsAuthGate` 为 false 时直接放行 —— 这不是"游客通道"，见 services/cloudAuth 的说明。
 *
 * 安全边界：这是**前端门禁**。真正的数据保护在服务端（云服务按身份 + RLS 隔离）；
 * 前端这层只负责"不登录就不给用"。**不做任何假身份兜底**：没有 mock session、没有本地假用户。
 */
export default function LoginPage() {
  const t = useT();
  const [phase, setPhase] = useState<Phase>('checking');
  const [channel] = useState<IdChannel>('phone');  // 2026-11-13：通道不再可切换
  const [tab, setTab] = useState<Tab>('otp');
  const [account, setAccount] = useState('');
  // 手机号通道的区号（不带 `+`）。默认中国大陆；主表单与绑定弹窗共用同一个值，
  // 避免"登录用 +852、绑定用 +86"这种同一设备内自相矛盾的状态。
  const [dialCode, setDialCode] = useState<string>(readDialCode);
  // 区号弹层的开关（与登录页的 bindPhone 遮罩并列渲染）
  const [dialPickerOpen, setDialPickerOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState<PendingOtp | null>(null);
  const [resetTicket, setResetTicket] = useState<{
    updateUser(input: { nonce: string; password: string }): Promise<{ error: { message?: string } | null }>;
  } | null>(null);
  const { resolved } = useThemeMode();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [countdown, setCountdown] = useState(0);
  // 个保法要求的明示同意：默认 false，用户主动勾选后才允许提交
  const [privacyOk, setPrivacyOk] = useState(readPrivacyConsent);
  // 「下次自动登录」：默认 true —— 与 SDK 侧的实际行为一致（会话本就持久化）。
  // 用户取消勾选时，下次登录成功后会主动清掉 SDK 会话。
  const [rememberLogin, setRememberLogin] = useState(readRememberLogin);

  /* P1-1（2026-12-08）：把「登录页是否真的在屏」报给 app.tsx 的门禁墙。
     墙不能再用路由字符串当开关 —— 冷启动里迟到的初始页 render 会把受保护页
     顶到登录页之上，而 hash 仍停在 login（登录页内改 hash 到记账页，实测 63 个
     80ms 采样点全部露出）。这里用页面自己的 onShow/onHide 作为唯一事实来源；
     登录成功时先发 SUCCESS，避免这次 onHide 被当成「被顶掉」而把人弹回来。 */
  useDidShow(() => {
    Taro.eventCenter.trigger(AUTH_LOGIN_SHOW_EVENT);
  });
  useDidHide(() => {
    Taro.eventCenter.trigger(AUTH_LOGIN_HIDE_EVENT);
  });
  useEffect(() => {
    // 子组件的 effect 早于 App 的订阅 effect ⇒ 挂载那一刻补发的 SHOW 会被漏掉。
    // 放进 setTimeout(0)：App 的订阅已注册，墙不会在登录页上多留一帧。
    const timer = setTimeout(() => Taro.eventCenter.trigger(AUTH_LOGIN_SHOW_EVENT), 0);
    return () => {
      clearTimeout(timer);
      Taro.eventCenter.trigger(AUTH_LOGIN_HIDE_EVENT);
    };
  }, []);

  // 邮箱账号登录后「切换到手机号账号（可选）」弹窗状态
  const [bindPhone, setBindPhone] = useState(false);
  /** 弹窗所属账号 uid：标记按 uid 写，退出时也能精确清理（P2-2） */
  const [bindUid, setBindUid] = useState('');
  const [bindPhoneVal, setBindPhoneVal] = useState('');
  const [bindCode, setBindCode] = useState('');
  const [bindPending, setBindPending] = useState<PendingOtp | null>(null);
  const [bindCountdown, setBindCountdown] = useState(0);
  const [bindBusy, setBindBusy] = useState(false);
  const [bindError, setBindError] = useState('');
  const [bindNotice, setBindNotice] = useState('');
  /** 发码接口真的失败过（通道坏了）—— 这是唯一允许「稍后再说」的情形（P2-2） */
  const [bindTrouble, setBindTrouble] = useState(false);
  /** 目标号码已有账号 ⇒ 拒绝迁移，明确告知（P1-2） */
  const [bindBlocked, setBindBlocked] = useState(false);
  /** 当前账号的可迁移条目数；null = 还没读到 */
  const [bindItemCount, setBindItemCount] = useState<number | null>(null);

  // 挂载校验：已有会话就进应用；否则显示登录表单。微信端身份由微信提供，直接放行。
  useEffect(() => {
    if (!needsAuthGate) {
      goToApp();
      return;
    }
    // 门禁刚确认过「后端可达 + 无会话」并把人送到这里 —— 直接显示表单，
    // 不再重复查会话（否则冷启动会连发两次 POST /.cloud/auth/v1/token）。
    if (consumeGateRedirect()) {
      setPhase('form');
      return;
    }
    let alive = true;
    // 先判「后端是否可达」：连不上就别让用户对着一个必然失败的表单空点
    isCloudReady()
      .then((ready) => {
        if (!alive) return;
        if (!ready) setError(t('auth.errSdkUnavailable'));
      })
      .catch(() => {
        /* 由下面的 getSession 统一收口 */
      });
    // 2026-11-24：会话检查没有超时，后端慢时用户会一直看着「稍等，先看看你是不是登录过」
    // （本机实测超过 12s）。2.5s 内没结果就先放行到表单，让用户能开始输入。
    // 2026-11-25 修：超时后晚到的**有效会话不能被吞掉** —— 之前的 settled 早退会让
    // 慢后端用户永久停在登录表单、被要求重输账号密码。现在晚到的会话照常进应用。
    let settled = false;
    const release = () => {
      if (!alive || settled) return;
      settled = true;
      setPhase('form');
    };
    const timer = setTimeout(release, 2500);
    getSession()
      .then((s) => {
        clearTimeout(timer);
        if (!alive) return;
        if (s) {
          settled = true;
          goToApp();
          return;
        }
        if (settled) return;
        settled = true;
        setPhase('form');
      })
      .catch(() => {
        clearTimeout(timer);
        release();
      });
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // t 仅用于「后端不可达」错误文案；本 effect 负责会话校验/加载，语言切换无需重跑请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (bindCountdown <= 0) return;
    const timer = setTimeout(() => setBindCountdown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [bindCountdown]);

  const clearMsg = () => {
    setError('');
    setNotice('');
  };

  /** 未同意隐私说明时拦住一切提交动作（登录 / 取码 / 注册 / 改密都算） */
  const requirePrivacy = (): boolean => {
    if (privacyOk) return true;
    setError(t('auth.errPrivacy'));
    return false;
  };

  const togglePrivacy = () => {
    const next = !privacyOk;
    setPrivacyOk(next);
    try {
      if (next) Taro.setStorageSync(PRIVACY_CONSENT_KEY, true);
      else Taro.removeStorageSync(PRIVACY_CONSENT_KEY);
    } catch {
      /* 存储不可用也不影响本次会话内的门禁 —— 状态在 React 里 */
    }
    if (next) setError('');
  };

  /**
   * 切换「下次自动登录」。
   *
   * 2026-12-08 语义补齐（P2-1）：
   *   · 勾选 = 会话跨浏览器保留（SDK 默认行为）；取消 = 本次会话**只在当前标签页有效**，
   *     关闭标签页/重开浏览器后回登录页（启动时由 App 清掉 SDK 的会话键）。
   *   · 因此取消勾选时若当前已登录，必须**立即登出** —— 否则「不记住」对这次会话不生效。
   *   · 反过来，登录成功时若未勾选，afterLogin 会写临时会话记录（applySessionPersistence）。
   */
  const toggleRememberLogin = () => {
    const next = !rememberLogin;
    setRememberLogin(next);
    try {
      Taro.setStorageSync(REMEMBER_LOGIN_KEY, next);
    } catch {
      /* 存储不可用：本次会话内仍以 React state 为准 */
    }
    if (next) {
      // 改回「记住」：清掉可能残留的临时会话记录，避免下次启动被误判成重开
      try {
        markPersistentSession();
      } catch {
        /* ignore */
      }
      return;
    }
    void (async () => {
      try {
        const s = await getSession();
        // 没有会话 = 本来就没登录，取消勾选不需要任何副作用
        if (!s) return;
        await signOut();
        setNotice(t('auth.rememberLoggedOut'));
      } catch {
        /* 登出失败不打扰用户：开关状态已记住，下次登录时按新偏好走 */
      }
    })();
  };

  /** 当前通道的登录标识。
   *
   *  手机号必须由前端拼成 E.164（`+85291234567`）再交给 SDK —— 这里**不能**只传本地号码：
   *  SDK 的 `normalizePhone` 只对 `+86` 做归一，其他区号原样透传；若只传 8 位本地号码，
   *  服务端收到的就是一个没有区号的裸号码。
   *  （旧注释「国际区号归一由 SDK 内部完成」是错的，已按实测纠正。
   *   另注意：区号表刻意不含 `+1`，因为 SDK 会把任何 1 开头的 11 位数字改写成 +86 号码，
   *   详见 `src/data/dialCodes.ts` 头注释。） */
  // 2026-11-24：账号框允许直接输入邮箱。此前通道写死 phone + 输入框 type=number，
  // 邮箱账号连字符都打不进去，等于没有邮箱登录入口。
  const accountIsEmail = (v: string = account) => v.includes('@');
  const currentId = (): AuthIdentifier =>
    accountIsEmail() || channel !== 'phone'
      ? { email: account.trim() }
      : { phone: buildPhoneE164(dialCode, account) };

  /**
   * 切换区号。
   *
   * 换区号 = 换登录标识（+85291234567 与 +8691234567 是两个账号），所以：
   *   1) 必须作废已经拿到的 verificationId —— 它的 challenge 是绑定在旧号码上的，
   *      继续用它提交只会得到「请先为当前账号获取验证码」，更糟的情况是拿旧 challenge 验证了新号码；
   *   2) 必须把 countdown 归零 —— 否则「获取验证码」按钮会被上一个区号的 60 秒倒计时锁住，
   *      用户切了区号却点不动，只能干等。
   *  绑定弹窗的同类状态一并清掉（两地共用 dialCode，任何一处换了另一边都已失效）。 */
  const changeDialCode = (next: string) => {
    setDialCode(next);
    try {
      Taro.setStorageSync(DIAL_CODE_KEY, next);
    } catch {
      /* 存储不可用：本次会话内仍以 React state 为准 */
    }
    setPending(null);
    setCode('');
    setCountdown(0);
    setBindPending(null);
    setBindCode('');
    setBindCountdown(0);
    setBindError('');
    setBindNotice('');
    clearMsg();
  };

  /* 2026-11-13：switchChannel 已删除。通道切换 UI 下线后它没有调用点，
   * 留着只会成为一条能绕过"必须用手机号"的隐路径。 */

  /** 切页签时清空验证码凭据：换了方式/账号就必须重新取码，不能拿旧 challenge 去提交 */
  const switchTab = (next: Tab) => {
    setTab(next);
    setPending(null);
    setResetTicket(null);
    setCode('');
    setPassword('');
    clearMsg();
  };

  /** 账号输入框编辑：清掉字段级错误（邮箱格式 / 手机号格式） */
  const onAccountInput = () => {
    setError('');
  };

  const ensureAccount = (): boolean => {
    const v = account.trim();
    if (accountIsEmail()) {
      if (!EMAIL_RE.test(v)) {
        setError(t('auth.errEmail'));
        return false;
      }
      return true;
    }
    if (channel === 'phone') {
      // 校验交给区号表驱动的 validateNational：位数区间按区号不同，
      // 中国大陆还额外校验 `/^1[3-9]\d{9}$/`（11 位、1 开头、第二位 3–9）。
      // 'unsupported' / 'format' 都归到「无效手机号」。
      const issue = validateNational(dialCode, account);
      if (issue === 'empty') {
        setError(t('auth.errPhoneEmpty'));
        return false;
      }
      if (issue === 'length') {
        setError(t('auth.errPhoneLen'));
        return false;
      }
      if (issue !== null) {
        setError(t('auth.errPhone'));
        return false;
      }
      return true;
    }
    return true;
  };

  const doSendCode = async () => {
    if (busy || countdown > 0) return;
    if (!requirePrivacy()) return;
    if (!ensureAccount()) return;
    const id = currentId();
    // P2-5：刷新页面不能让冷却清零 —— 冷却时间落本地，点之前先查。
    const cd = readOtpCooldown(id);
    if (cd && cd.nextAt > Date.now()) {
      const left = Math.ceil((cd.nextAt - Date.now()) / 1000);
      setCountdown(left);
      setError(t('auth.errRateLimited'));
      return;
    }
    // 2026-11-01 人机验证门槛（配置位：utils/captcha.ts 的 CAPTCHA_APPID，空=关闭且行为不变）。
    // 验证码短信是会被脚本刷的真金白银（探针实测发码接口未登录可调）；返回 false = 用户关掉了滑块。
    if (!(await ensureCaptchaPassed())) return;
    clearMsg();
    setBusy(true);
    const res = await sendLoginCode(id);
    setBusy(false);
    if (res.error) {
      const kind = res.error.kind || '';
      const prev = cd?.level || 0;
      if (kind === 'rate-limited' || kind === 'rate_limited') {
        // 429：指数退避，并把「还要等多久」说清楚（统一文案补上秒数）
        const level = prev + 1;
        const wait = rateLimitBackoffMs(level);
        writeOtpCooldown(id, Date.now() + wait, level);
        setCountdown(Math.ceil(wait / 1000));
        setError(t('auth.errRateLimitedWait').replace('{s}', String(Math.ceil(wait / 1000))));
        return;
      }
      // 其余失败：短冷却防连点；网络类不冷却（可能只是抖了一下，应允许立刻重试）
      if (kind !== 'network') {
        writeOtpCooldown(id, Date.now() + OTP_SOFT_RETRY_MS, prev);
        setCountdown(Math.ceil(OTP_SOFT_RETRY_MS / 1000));
      }
      setError(sdkDownText(res.error, t) || t('auth.errGeneric'));
      return;
    }
    setPending({ id, verificationId: res.data.verificationId, isExistingUser: !!res.data.isExistingUser });
    // ★ P3-1（2026-12-08）：发码成功一律同一文案。
    //   改前在注册页签发现 `isExistingUser` 就提示「该手机号已注册」——
    //   任何人对任意号码点一次取码即可枚举注册状态（代价一条短信）。
    //   现在不再提示、也不再自动切页签：是否已存在只在验证码通过后由服务端处理。
    writeOtpCooldown(id, Date.now() + OTP_BASE_MS, 0);
    setCountdown(RESEND_SECONDS);
    setNotice(channel === 'phone' ? t('auth.smsSent') : t('auth.otpSent'));
  };

  /** 提交验证码。**这里绝不调用 sendLoginCode** —— 重发只在「获取验证码」按钮上发生。 */
  const submitOtp = async (withPassword: boolean) => {
    if (busy) return;
    const id = currentId();
    if (!pending || !sameId(pending.id, id)) {
      setError(t('auth.errCodeNeeded'));
      return;
    }
    // 新账号注册**必须设密码**（2026-10-30 用户定的口径：邮箱和手机号首次登录都要设）。
    // 此前手机号通道是选填 —— 理由是"短信本就能登"，但那等于允许账号永远没有密码，
    // 一旦换号/换设备就只能靠短信，找回路径单一。现在两条通道一视同仁，都 ≥8 位。
    const isSignup = withPassword && !pending.isExistingUser;
    if (isSignup) {
      // P3-2：注册放行口径 = 长度 + 弱口令 + 明显规律 + 不与账号相同（utils/passwordPolicy）
      const chk = checkPassword(password, account);
      if (!chk.ok) {
        setError(
          chk.issue === 'same-as-account'
            ? t('auth.errPasswordSame')
            : chk.issue === 'short'
              ? t('auth.errPassword')
              : t('auth.errPasswordWeak')
        );
        return;
      }
    }
    const wantsPassword = isSignup;
    clearMsg();
    setBusy(true);
    const res = await verifyLoginCode({
      id: pending.id,
      verificationId: pending.verificationId,
      isExistingUser: pending.isExistingUser,
      token: code.trim(),
      password: wantsPassword ? password : undefined
    });
    setBusy(false);
    if (res.error) {
      setError(otpErrText(res.error, t) || t('auth.errGeneric'));
      return;
    }
    setPending(null);
    // 只有「真的注册了新账号」才弹首启引导；老用户登录不弹。
    if (isSignup) {
      try {
        Taro.setStorageSync(ONBOARD_PENDING_KEY, true);
      } catch {
        /* 存储不可用则不弹，不影响登录 */
      }
    }
    // 手机号通道登录成功 = 这次用的标识就是手机号，afterLogin 据此不再提示「切换」
    void afterLogin({ identifierIsPhone: isPhoneIdentifier(pending.id) });
  };

  const submitPassword = async () => {
    if (busy) return;
    if (!ensureAccount()) return;
    // 登录不校验长度：老账号可能存在 8 位以下的密码，本地拦下会让本人也登不进去。
    // 只有注册 / 重置（设置新密码）才要求 8 位；正确性由服务端判定。
    if (!password) {
      setError(t('auth.errPasswordEmpty'));
      return;
    }
    clearMsg();
    setBusy(true);
    // 标识随通道：手机号传 E.164（currentId 已封装），邮箱传地址 —— SDK 的
    // resolveAuthIdentifier 两种都收，服务端统一按 username 比对。
    const res = await signInWithPassword(currentId(), password);
    setBusy(false);
    if (res.error) {
      // 不区分「账号不存在」与「密码错」—— 避免暴露账号是否存在。
      // 但「后端根本没连上」不是凭证问题，必须单独说清楚（否则是误导用户去改密码）。
      setError(sdkDownText(res.error, t) || t('auth.errWrongCredentials'));
      return;
    }
    void afterLogin({ identifierIsPhone: isPhoneIdentifier(currentId()) });
  };

  const startReset = async () => {
    if (busy) return;
    if (!ensureAccount()) return;
    clearMsg();
    setBusy(true);
    // 按**用户实际输入的标识**分流：账号框允许邮箱后，channel 恒为 phone，
    // 再用 channel 判断会把邮箱地址拼成 +86 号码去发短信。
    const res = accountIsEmail()
      ? await requestPasswordReset(account.trim())
      : await requestPasswordResetByPhone(buildPhoneE164(dialCode, account));
    setBusy(false);
    if (res.error) {
      setError(sdkDownText(res.error, t) || t('auth.errGeneric'));
      return;
    }
    setResetTicket({ updateUser: res.data.updateUser });
    setCountdown(RESEND_SECONDS);
    setNotice(t('auth.forgotSent'));
  };

  const submitReset = async () => {
    if (busy || !resetTicket) return;
    // P3-2：重置同样过统一密码策略（弱口令/规律/与账号相同都拒）
    const chk = checkPassword(password, account);
    if (!chk.ok) {
      setError(
        chk.issue === 'same-as-account'
          ? t('auth.errPasswordSame')
          : chk.issue === 'short'
            ? t('auth.errPassword')
            : t('auth.errPasswordWeak')
      );
      return;
    }
    clearMsg();
    setBusy(true);
    const res = await resetTicket.updateUser({ nonce: code.trim(), password });
    setBusy(false);
    if (res.error) {
      // 重置流程的 400 绝大多数是「验证码错/过期」，按 P2-10 说清楚
      setError(otpErrText(res.error, t) || t('auth.errGeneric'));
      return;
    }
    // 重置成功后 SDK 会直接建立会话；再取一次确认，取不到就回登录页（不放行）
    const s = await getSession();
    if (s) {
      applySessionPersistence(s.user?.id?.trim() || '');
      goToApp();
    } else setError(t('auth.errGeneric'));
  };

  /** 进入应用：switchTab 跳首个 tab（登录页不是 tab 页，不能留在导航栈里） */
  function goToApp() {
    // 已确认拿到会话才走到这里 ⇒ 先告诉门禁「登录成功」，再跳；否则这次 onHide
    // 会被当成「登录页被顶掉」而把人弹回登录页。
    Taro.eventCenter.trigger(AUTH_LOGIN_SUCCESS_EVENT);
    Taro.switchTab({ url: '/pages/briefing/index' }).catch(() => {
      // 主通道（tab 跳转）失败时退回普通跳转；登录已成功，两条通道都失败会卡在登录页，必须留痕
      Taro.redirectTo({ url: '/pages/briefing/index' }).catch((err) => {
        console.error('[LoginPage] 登录后跳转晨报页失败:', err);
      });
    });
  }

  /**
   * 落「下次自动登录」的实际行为（P2-1，2026-12-08）。
   *
   * 为什么不是简单地「不记住就不写会话」：会话由 SDK 的 SessionStore 写 localStorage，
   * 本应用改不了它的存储介质。能做的诚实实现是：
   *   · 勾选 → 清掉临时会话记录，行为与原来一致（关掉浏览器仍是登录态）；
   *   · 取消 → 写一份「本次是临时会话」记录（localStorage）+ 本标签页标记（sessionStorage）。
   *     App 启动时若发现记录在、标签页标记不在（= 浏览器重开）⇒ 清会话回登录页。
   * 这样「关闭标签页即失效」在 SDK 架构内成立，且不需要动 SDK。
   */
  function applySessionPersistence(uid: string) {
    try {
      if (rememberLogin) markPersistentSession();
      else markEphemeralSession(uid);
    } catch (err) {
      console.error('[LoginPage] 会话持久化偏好落盘失败:', err);
    }
    notifyAuthChange('signin');
  }

  /** 读当前账号可迁移条目数（只用于展示；真正的快照在提交时**重新读一次**）。
   *  -1 = 读不到（展示「暂时读不到」，提交时会再拦一次）。 */
  async function refreshBindCount() {
    setBindItemCount(null);
    const rows = await kvGetAll().catch(() => null);
    setBindItemCount(rows ? rows.length : -1);
  }

  /** 登录成功后：判断要不要提示「切换到手机号账号（可选）」。
   *
   *  ★ 2026-12-08（P1-2）：这个弹窗**不再是绑定**，也不再是强制。
   *    改前的产品口径是「强制绑手机」，但代码自己承认 SDK 没有绑定接口 ——
   *    所谓绑定实际是「切到另一个手机号账号并把旧数据写进去」，且目标可能是别人的账号。
   *    既然做不成绑定，就不能再用「绑定」的名义逼用户做一次账号切换。
   *    现在的语义：可选、可拒绝、只在目标**尚未注册**时允许迁移、迁移前二次确认。
   *
   *  放行判据：会话带 phone / 本次就是用手机号登录 / 该 uid 已切换过或主动跳过过。 */
  async function afterLogin(opts?: { identifierIsPhone?: boolean }) {
    const session = await getSession().catch(() => null);
    const uid = session?.user?.id?.trim() || '';
    applySessionPersistence(uid);
    let phone: string | null = null;
    try {
      const raw = (session?.user as unknown as
        | { raw?: { phone_number?: string; phone?: string; user?: { phone?: string } } }
        | undefined)?.raw;
      phone =
        session?.user?.phone ||
        raw?.phone_number ||
        raw?.phone ||
        raw?.user?.phone ||
        null;
    } catch {
      /* 取不到会话也继续判：identifierIsPhone / 本机标记仍可放行 */
    }
    const switched = readSwitchDone(uid);
    const dismissed = readSwitchDismissed(uid);
    if (
      decidePostLogin({
        phone,
        switched,
        dismissed,
        identifierIsPhone: !!opts?.identifierIsPhone
      }) === 'enter-app'
    ) {
      goToApp();
      return;
    }
    // 打开弹窗前把状态清干净：上一次的号码/验证码/错误绝不能带进来
    setBindUid(uid);
    setBindPhoneVal('');
    setBindCode('');
    setBindPending(null);
    setBindCountdown(0);
    setBindError('');
    setBindNotice('');
    setBindTrouble(false);
    setBindBlocked(false);
    setBindPhone(true);
    void refreshBindCount();
  }

  /** 绑定弹窗遮罩（H5 内联，px/rgba，不写 rpx 以免被丢弃） */
  const overlayStyle: React.CSSProperties = {
    position: 'fixed',
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    background: 'rgba(0,0,0,0.5)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 'var(--z-dialog)',
    padding: '0 24px'
  };

  /**
   * 切换账号第一步：给目标号码发码，并**先判断目标账号是否存在**。
   *
   * 为什么必须在发码后立刻判断：SDK 没有「查询号码是否注册」的接口，而把验证码交出去
   * 就等于用对方的账号登了录（会话当场切换）。唯一在切换**之前**能拿到的判据，就是
   * `sendLoginCode` 返回的 `isExistingUser`。所以：
   *   已存在 → 立即中止（不进入验证步骤、不切会话、不写任何数据）；
   *   不存在 → 才允许进入「迁移确认 → 验证」。
   * ⚠️ 短信已经发出（无法撤回），但比「把数据写进别人的账号」代价小得多。
   */
  const doBindSendCode = async () => {
    if (bindBusy || bindCountdown > 0 || bindBlocked) return;
    // 弹窗与主表单共用 dialCode：换区号时 changeDialCode 已经把两侧的 pending 都作废了。
    const issue = validateNational(dialCode, bindPhoneVal);
    if (issue === 'empty') {
      setBindError(t('auth.errPhoneEmpty'));
      return;
    }
    if (issue === 'length') {
      setBindError(t('auth.errPhoneLen'));
      return;
    }
    if (issue !== null) {
      setBindError(t('auth.errPhone'));
      return;
    }
    const id: AuthIdentifier = { phone: buildPhoneE164(dialCode, bindPhoneVal) };
    const cd = readOtpCooldown(id);
    if (cd && cd.nextAt > Date.now()) {
      const left = Math.ceil((cd.nextAt - Date.now()) / 1000);
      setBindCountdown(left);
      setBindError(t('auth.errRateLimitedWait').replace('{s}', String(left)));
      return;
    }
    setBindError('');
    setBindNotice('');
    setBindBusy(true);
    // 切换账号同样发短信——同人机验证门槛（配置位关闭时行为不变）
    if (!(await ensureCaptchaPassed())) {
      setBindBusy(false);
      return;
    }
    const res = await sendLoginCode(id);
    setBindBusy(false);
    if (res.error) {
      const kind = res.error.kind || '';
      const prev = cd?.level || 0;
      if (kind === 'rate-limited' || kind === 'rate_limited') {
        const level = prev + 1;
        const wait = rateLimitBackoffMs(level);
        writeOtpCooldown(id, Date.now() + wait, level);
        setBindCountdown(Math.ceil(wait / 1000));
        setBindError(t('auth.errRateLimitedWait').replace('{s}', String(Math.ceil(wait / 1000))));
        return;
      }
      setBindError(sdkDownText(res.error, t) || t('auth.errGeneric'));
      setBindTrouble(true); // 真实发码失败 → 唯一允许「暂不切换」尽快出现的情形
      return;
    }
    writeOtpCooldown(id, Date.now() + OTP_BASE_MS, 0);
    setBindCountdown(RESEND_SECONDS);
    if (res.data.isExistingUser) {
      // ★ P1-2 核心：目标号码已有账号 ⇒ 明确中止，绝不把当前账号的数据迁进去
      setBindBlocked(true);
      setBindPending(null);
      setBindError(t('auth.switchTargetExists'));
      return;
    }
    setBindPending({ id, verificationId: res.data.verificationId, isExistingUser: false });
    setBindNotice(t('auth.switchCodeSentNew'));
    void refreshBindCount();
  };

  /**
   * 切换账号第二步：验证码 + 二次确认 + 复制数据。
   *
   * 顺序是硬约束：
   *   ① 快照必须**在 verifyLoginCode 之前**读（之后会话已切到新账号，读的是空库）；
   *   ② 二次确认必须在**切换之前**（切了再问就晚了 —— 会话已经换人）；
   *   ③ 写入只在验证成功后，且带 `migrated-from`；
   *   ④ 旧账号数据**不删**（迁移是复制），界面明说可随时用原方式回原账号。
   */
  const doBindVerify = async () => {
    if (bindBusy || !bindPending || bindBlocked) return;
    // 与 doBindSendCode 用同一个拼法：pending.id 与这里的 id 必须逐字符相等，
    // sameId 比较的是 phone 字符串，任何一处少了 `+区号` 都会判成「换了号码」。
    const id: AuthIdentifier = { phone: buildPhoneE164(dialCode, bindPhoneVal) };
    if (!sameId(bindPending.id, id)) {
      setBindError(t('auth.errCodeNeeded'));
      return;
    }
    // 双保险：发码阶段已拦过；万一状态漂移（旧标签页、回退），这里再拒一次
    if (bindPending.isExistingUser) {
      setBindBlocked(true);
      setBindError(t('auth.switchTargetExists'));
      return;
    }
    setBindError('');
    setBindBusy(true);
    const kvSnapshot = await kvGetAll().catch(() => null);
    if (!kvSnapshot) {
      // 读不到快照就不能切换：切了以后旧账号数据再也拿不回来（会话已换人）
      setBindBusy(false);
      setBindError(t('auth.switchSnapshotFailed'));
      return;
    }
    const beforeUid = (await getSession().catch(() => null))?.user?.id?.trim() || '';
    const count = kvSnapshot.length;
    const confirmed = await Taro.showModal({
      title: t('auth.switchConfirmTitle'),
      content: t('auth.switchConfirmBody')
        .replace('{n}', String(count))
        .replace('{phone}', `${id.phone}`),
      confirmText: t('auth.switchConfirmOk'),
      cancelText: t('common.cancel')
    });
    if (!confirmed.confirm) {
      setBindBusy(false);
      return;
    }
    const res = await verifyLoginCode({
      id: bindPending.id,
      verificationId: bindPending.verificationId,
      isExistingUser: bindPending.isExistingUser,
      token: bindCode.trim()
    });
    setBindBusy(false);
    if (res.error) {
      setBindError(otpErrText(res.error, t) || t('auth.errGeneric'));
      return;
    }
    const newUid = (await getSession().catch(() => null))?.user?.id?.trim() || '';
    if (kvSnapshot.length) {
      const items = kvSnapshot.map((r) => ({ key: r.key, value: r.value, ts: r.clientTs }));
      if (beforeUid) {
        items.push({
          key: 'migrated-from',
          value: { uid: beforeUid, at: Date.now(), items: count },
          ts: Date.now()
        });
      }
      const migrated = await kvSetMany(items);
      if (migrated === null) {
        // 不阻塞登录，但必须让人看见：数据没搬全，旧账号那份还在
        Taro.showToast({ title: t('auth.switchMigrateFailed'), icon: 'none', duration: 5000 });
      }
    }
    setBindPhone(false);
    setBindPending(null);
    markSwitchDone(newUid || bindUid);
    goToApp();
  };

  /**
   * 「暂不切换」—— **始终可达**。
   *
   * 改前它只在「发码失败」或「连续验证失败 3 次」后出现，用户可故意输错 3 次绕过（P2-2）；
   * 但更根本的问题是：现在这个操作**不是绑定**，而是切到另一个账号。把「切换账号」
   * 做成不可拒绝的强制流程，本身就是错的 —— 用户有权留在当前账号。
   * 记录按 uid + 24h TTL：只是「稍后别烦我」，不是永久豁免，也不会影响其它账号。
   */
  const skipBind = () => {
    if (bindUid) {
      try {
        Taro.setStorageSync(switchDismissKey(bindUid), Date.now());
      } catch {
        /* 存储不可用也不阻塞：最坏下次多提示一次 */
      }
    }
    setBindPhone(false);
    goToApp();
  };

  const handleSubmit = () => {
    if (busy) return;
    if (!requirePrivacy()) return;
    if (tab === 'password') void submitPassword();
    else if (tab === 'otp') void submitOtp(false);
    else if (tab === 'signup') void submitOtp(true);
    else if (!resetTicket) void startReset();
    else void submitReset();
  };

  if (phase === 'checking') {
    return (
      <View className={`${styles.screen} ${themeModeClass(resolved)}`}>
        <Text className={styles.checking}>{t('auth.checking')}</Text>
      </View>
    );
  }

  const canResend = countdown <= 0 && !busy;
  // P3-2：设置密码处（注册 / 重置）给强度提示。只做提示，放行判定在 checkPassword。
  const pwdStrength = passwordStrength(password);
  const pwdStrengthText = password
    ? t(
        pwdStrength === 'strong'
          ? 'auth.pwdStrengthStrong'
          : pwdStrength === 'fair'
            ? 'auth.pwdStrengthFair'
            : 'auth.pwdStrengthWeak'
      )
    : '';
  // 两个通道都有「密码登录」（SDK 的 signInWithPassword 接受 phone 标识），
  // 也都有「忘记密码」：邮箱走 SDK 的 resetPasswordForEmail，手机号走
  // cloudAuth.requestPasswordResetByPhone（2026-10-29 探测服务端后补齐）。
  // 手机号那条没走 SDK 是因为 SDK 把 email/usage 写死在函数体里，没有注入点。
  // ⚠️ 但「忘记密码」只在 H5 通道成立（小程序端没有短信通道，见 IS_H5 的说明）。
  // ⚠️ baseTabs 单独一行：数组字面量直接进 .filter() 会被拓宽成 string[]（TS2322），
  //    先用 Tab[] 收住类型；同时这段表达式保持**纯 JS 可求值**——
  //    门禁要把它真跑一遍（IS_H5=false/true 两种），所以里面不能掺 TS 专有语法。
  const baseTabs: Tab[] = channel === 'phone' ? ['otp', 'password', 'signup', 'forgot'] : ['password', 'otp', 'signup', 'forgot'];
  const tabs: Tab[] = baseTabs.filter((k) => IS_H5 || k !== 'forgot');

  return (
    <View className={`${styles.screen} ${themeModeClass(resolved)}`}>
      <View className={styles.card}>
        {/* 品牌区：logo emoji + 应用标题 */}
        <View className={styles.brand}>
          <Text className={styles.brandLogo}>📰</Text>
          <Text>{t('app.title')}</Text>
        </View>
        <Text className={styles.title}>{t('auth.title')}</Text>
        <Text className={styles.subtitle}>{t('auth.subtitle')}</Text>

        {/* 2026-11-13：通道切换 UI 已下线（产品要求只用手机号）。
            channel 默认就是 'phone'，switchChannel 没有调用点后不会再切到 email；
            type / baseTabs 刻意保留原样 —— 构建对其他形态的改动会卡死（实测），
            最小改动优先。 */}

        <View className={styles.tabs}>
          {tabs.map((k) => (
            <View
              key={k}
              className={`${styles.tab} ${tab === k ? styles.tabActive : ''}`}
              onClick={() => switchTab(k)}
              {...pressableProps(t(TAB_LABEL_KEY[k]))}
            >
              <Text className={tab === k ? styles.tabTextActive : styles.tabText}>
                {t(TAB_LABEL_KEY[k])}
              </Text>
            </View>
          ))}
        </View>

        <View className={styles.field}>
          <Text className={styles.label}>{channel === 'phone' ? t('auth.phone') : t('auth.email')}</Text>
          {channel === 'phone' ? (
            // 区号按钮 + 本地号码输入。两者分在两个字段里存，提交时才拼 E.164。
            <View className={styles.phoneRow}>
              <View
                className={styles.dialBtn}
                style={accountIsEmail() ? { display: 'none' } : undefined}
                onClick={() => setDialPickerOpen(true)}
              >
                <Text className={styles.dialText}>{`+${dialCode}`}</Text>
                <Text className={styles.dialCaret}>▾</Text>
              </View>
              <Input
                className={`${styles.input} ${styles.phoneInput}`}
                type='text'
                value={account}
                maxlength={64}
                // 大陆用户看到「11 位手机号」最直观；其他国家只能提示「不含区号」，
                // 否则用户会把 +852 再输一遍（区号已经由左侧按钮提供）。
                placeholder={dialCode === '86' ? t('auth.phonePlaceholder') : t('auth.phoneIntlPlaceholder')}
                onInput={(e) => {
                  const raw = String(e.detail.value || '');
                  // 含 @ 视为邮箱账号：保留原样；否则按本地号码剥成纯数字，
                  // 保证 E.164 拼接只有合法字符。
                  setAccount(raw.includes('@') ? raw.trimStart() : normalizeNational(raw));
                  onAccountInput();
                }}
              />
            </View>
          ) : (
            <Input
              className={styles.input}
              type='text'
              value={account}
              placeholder={t('auth.emailPlaceholder')}
              onInput={(e) => {
                setAccount(String(e.detail.value || ''));
                onAccountInput();
              }}
            />
          )}
        </View>

        {tab === 'password' ? (
          <View className={styles.field}>
            <Text className={styles.label}>{t('auth.password')}</Text>
            <Input
              className={styles.input}
              password
              value={password}
              placeholder={t('auth.loginPasswordPlaceholder')}
              onInput={(e) => setPassword(String(e.detail.value || ''))}
            />
            {/* 手机号也能重置密码（2026-10-29）：服务端 /v1/verification 支持
                usage=PASSWORD_RESET + phone_number，SDK 只是没封装。入口切到 forgot tab，
                走「短信验证码 → 新密码 → 自动登录」，与邮箱流程同一段 UI。 */}
            {channel === 'phone' && IS_H5 ? (
              <>
                {/* 2026-12-01：手机号首次用验证码注册的账号**没有密码**，
                    直接来密码登录只会得到「账号或密码不正确」。先给一条明路。 */}
                <View
                  className={styles.forgotPhoneRow}
                  onClick={() => switchTab('otp')}
                  {...pressableProps(t('auth.noPasswordHint'))}
                >
                  <Text className={styles.forgotPhoneText}>{t('auth.noPasswordHint')}</Text>
                </View>
                <View
                  className={styles.forgotPhoneRow}
                  onClick={() => switchTab('forgot')}
                  {...pressableProps(t('auth.forgotPhoneHint'))}
                >
                  <Text className={styles.forgotPhoneText}>{t('auth.forgotPhoneHint')}</Text>
                </View>
              </>
            ) : null}
          </View>
        ) : null}

        {tab === 'otp' || tab === 'signup' ? (
          <React.Fragment>
            <View className={styles.field}>
              <Text className={styles.label}>{t('auth.code')}</Text>
              <View className={styles.codeRow}>
                <Input
                  className={`${styles.input} ${styles.codeInput}`}
                  type='number'
                  value={code}
                  placeholder={channel === 'phone' ? t('auth.smsCodePlaceholder') : t('auth.codePlaceholder')}
                  onInput={(e) => setCode(String(e.detail.value || ''))}
                />
                <View
                  className={`${styles.codeBtn} ${canResend ? '' : styles.btnDisabled}`}
                  onClick={doSendCode}
                >
                  <Text className={styles.codeBtnText}>
                    {countdown > 0 ? t('auth.resend').replace('{s}', String(countdown)) : t('auth.sendCode')}
                  </Text>
                </View>
              </View>
            </View>
            {/* 新账号注册**必须设密码**（邮箱/手机号都必填，见 submitOtp 的 isSignup 判定）。
                设了密码之后还能用「密码登录」页签；也避免账号只剩短信一条找回路径。 */}
            {tab === 'signup' || (pending && !pending.isExistingUser) ? (
              <View className={styles.field}>
                <Text className={styles.label}>{t('auth.password')}</Text>
                <Input
                  className={styles.input}
                  password
                  value={password}
                  placeholder={t('auth.passwordPlaceholder')}
                  onInput={(e) => setPassword(String(e.detail.value || ''))}
                />
                {pwdStrengthText ? <Text className={styles.hint}>{pwdStrengthText}</Text> : null}
              </View>
            ) : null}
          </React.Fragment>
        ) : null}

        {tab === 'forgot' && resetTicket ? (
          <React.Fragment>
            <View className={styles.field}>
              <Text className={styles.label}>{t('auth.code')}</Text>
              <Input
                className={`${styles.input} ${styles.codeInput}`}
                type='number'
                value={code}
                placeholder={t(channel === 'phone' ? 'auth.smsCodePlaceholder' : 'auth.codePlaceholder')}
                onInput={(e) => setCode(String(e.detail.value || ''))}
              />
            </View>
            <View className={styles.field}>
              <Text className={styles.label}>{t('auth.newPassword')}</Text>
              <Input
                className={styles.input}
                password
                value={password}
                placeholder={t('auth.passwordPlaceholder')}
                onInput={(e) => setPassword(String(e.detail.value || ''))}
              />
              {pwdStrengthText ? <Text className={styles.hint}>{pwdStrengthText}</Text> : null}
            </View>
          </React.Fragment>
        ) : null}

        {notice ? <Text className={styles.notice}>{notice}</Text> : null}
        {/* 用户报「收不到验证码」时，最常见的原因就是进了垃圾箱或地址/号码写错 —— 直接给排查方向 */}
        {notice && (tab === 'otp' || tab === 'signup' || (tab === 'forgot' && channel === 'phone')) ? (
          <Text className={styles.hint}>{channel === 'phone' ? t('auth.smsSentHint') : t('auth.otpSentHint')}</Text>
        ) : null}
        {error ? <Text className={styles.error}>{error}</Text> : null}

        {/* 个保法「明示同意」：默认未勾选（☐），且未勾选时提交会被 requirePrivacy 拦下。
            整块可点，扩大勾选热区 —— 移动端小对勾很难点准。 */}
        <View className={styles.privacyRow} onClick={togglePrivacy}>
          <Text className={styles.privacyBox}>{privacyOk ? '☑' : '☐'}</Text>
          <View className={styles.privacyBody}>
            <Text className={styles.privacyText}>{t('auth.privacyNotice')}</Text>
            <Text className={styles.privacyAgree}>{t('auth.privacyAgree')}</Text>
          </View>
        </View>

        {/* 「下次自动登录」（2026-10-15）：独立于隐私同意，且**默认勾选**。
            两者性质不同，不能共用一个开关：
              · 隐私同意 = 处理个人信息的合法性前提，默认必须「未同意」；
              · 记住登录 = 纯便利偏好，默认「已记住」（因为 SDK 侧本来就会持久化会话），
                不给选择等于替用户默认做了决定。
            取消勾选 → 下次登录成功后会主动清除 SDK 会话，必须重新验证码。 */}
        <View className={styles.rememberRow} onClick={toggleRememberLogin}>
          <Text className={styles.rememberBox}>{rememberLogin ? '☑' : '☐'}</Text>
          <View className={styles.rememberBody}>
            <Text className={styles.rememberText}>{t('auth.rememberLogin')}</Text>
            <Text className={styles.rememberHint}>{t('auth.rememberLoginHint')}</Text>
          </View>
        </View>

        <View
          className={`${styles.submit} ${busy || !privacyOk ? styles.btnDisabled : ''}`}
          onClick={handleSubmit}
          {...pressableProps(t(tab === 'signup' ? 'auth.signup' : tab === 'forgot' ? (resetTicket ? 'auth.resetSubmit' : 'auth.sendCode') : 'auth.login'))}
        >
          <Text className={styles.submitText}>
            {t(
              tab === 'password'
                ? 'auth.login'
                : tab === 'otp'
                  ? 'auth.login'
                  : tab === 'signup'
                    ? 'auth.signup'
                    : resetTicket
                      ? 'auth.resetSubmit'
                      : 'auth.sendCode'
            )}
          </Text>
        </View>
      </View>
      {bindPhone ? (
        <View style={overlayStyle}>
          <View className={styles.card}>
            {/* P1-2：标题/说明全部改成「切换账号 + 迁移数据」。
                绝不出现「绑定」——SDK 没有绑定接口，说绑定就是骗人。 */}
            <Text className={styles.title}>{t('auth.switchTitle')}</Text>
            <Text className={styles.subtitle}>{t('auth.switchSubtitle')}</Text>
            {bindItemCount !== null ? (
              <Text className={styles.hint}>
                {bindItemCount < 0
                  ? t('auth.switchCountUnknown')
                  : t('auth.switchCount').replace('{n}', String(bindItemCount))}
              </Text>
            ) : null}
            <View className={styles.field}>
              <Text className={styles.label}>{t('auth.phone')}</Text>
              <View className={styles.phoneRow}>
                <View className={styles.dialBtn} onClick={() => setDialPickerOpen(true)}>
                  <Text className={styles.dialText}>{`+${dialCode}`}</Text>
                  <Text className={styles.dialCaret}>▾</Text>
                </View>
                <Input
                  className={`${styles.input} ${styles.phoneInput}`}
                  type='number'
                  value={bindPhoneVal}
                  maxlength={15}
                  placeholder={dialCode === '86' ? t('auth.phonePlaceholder') : t('auth.phoneIntlPlaceholder')}
                  onInput={(e) => {
                    setBindPhoneVal(normalizeNational(String(e.detail.value || '')));
                    setBindError('');
                    // 换了号码 = 换了目标：作废旧 challenge，也不许再显示「已存在」结论
                    setBindPending(null);
                    setBindBlocked(false);
                  }}
                />
              </View>
            </View>
            {/* 目标号码已有账号：明确中止，不再给验证码输入框 —— 避免用户以为还能继续 */}
            {bindBlocked ? null : (
              <View className={styles.field}>
                <Text className={styles.label}>{t('auth.code')}</Text>
                <View className={styles.codeRow}>
                  <Input
                    className={`${styles.input} ${styles.codeInput}`}
                    type='number'
                    value={bindCode}
                    placeholder={t('auth.smsCodePlaceholder')}
                    onInput={(e) => setBindCode(String(e.detail.value || ''))}
                  />
                  <View
                    className={`${styles.codeBtn} ${bindCountdown <= 0 && !bindBusy ? '' : styles.btnDisabled}`}
                    onClick={doBindSendCode}
                  >
                    <Text className={styles.codeBtnText}>
                      {bindCountdown > 0 ? t('auth.resend').replace('{s}', String(bindCountdown)) : t('auth.sendCode')}
                    </Text>
                  </View>
                </View>
              </View>
            )}
            {bindNotice ? <Text className={styles.notice}>{bindNotice}</Text> : null}
            {bindError ? <Text className={styles.error}>{bindError}</Text> : null}
            {bindBlocked ? null : (
              <View className={`${styles.submit} ${bindBusy ? styles.btnDisabled : ''}`} onClick={doBindVerify}>
                <Text className={styles.submitText}>{t('auth.switchConfirmOk')}</Text>
              </View>
            )}
            {/* 「暂不切换」**始终可达**（P2-2）：这不是绑定，是切到另一个账号 ——
                用户有权留在当前账号。改前它只在「发码失败 / 连错 3 次」后出现，
                既能把人锁死，也能被故意输错 3 次绕过。 */}
            <View style={{ marginTop: '12px', textAlign: 'center' }} onClick={skipBind}>
              <Text style={{ color: '#888', fontSize: '14px' }}>{t('auth.switchSkip')}</Text>
            </View>
            {bindTrouble ? <Text className={styles.hint}>{t('auth.switchTroubleHint')}</Text> : null}
          </View>
        </View>
      ) : null}
      {/* 区号弹层与绑定弹窗并列挂在页面根节点：放在卡片外面，避免被卡片的
          背景/overflow 裁掉；DOM 顺序在后 → 同 z-index 下会盖在绑定弹窗之上。 */}
      <DialCodePicker
        visible={dialPickerOpen}
        value={dialCode}
        onSelect={(next) => {
          changeDialCode(next);
          setDialPickerOpen(false);
        }}
        onClose={() => setDialPickerOpen(false)}
      />
    </View>
  );
}
