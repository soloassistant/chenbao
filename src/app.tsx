import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { PropsWithChildren } from 'react';
import Taro, { useDidShow } from '@tarojs/taro';
import Splash from '@/components/Splash';
// 引导标记读写（拆分后只取布尔/写入函数，不拉入整屏引导组件）
import { ONBOARD_PENDING_KEY, markOnboardedFor } from '@/components/Onboarding/state';
import { HELP_EVENT, focusSearchBox, useGlobalHotkeys } from '@/hooks/useHotkeys';
import { hotkeyRoute, hotkeyTab } from '@/utils/hotkeys';
import type { HotkeyId } from '@/utils/hotkeys';
// 进入门禁：H5/发布版未登录不得进入（微信端身份由微信提供，直接放行）
import { needsAuthGate, getSession, markGateRedirect, getCloudUserId, hasStoredSession, isStoredSessionExpiring, onAuthSessionChange, getStoredSessionExpiresAt, SESSION_EXPIRY_LEEWAY_MS, AUTH_LOGIN_SHOW_EVENT, AUTH_LOGIN_HIDE_EVENT, AUTH_LOGIN_SUCCESS_EVENT } from '@/services/cloudAuth';
// P2-3：跨标签页登录态广播（只判会话键存在性，不解析令牌内容）
import { subscribeAuthChange } from '@/services/sessionBus';
// 只依赖「同意读写」小模块：三份法务正文（~11 KB gzip）不该为这一个布尔值进首屏包
import { hasAgreedConsent } from '@/data/legal-consent';
import { useLanguageStore, useT, dict, isEnDictLoaded, loadEnDict, STORAGE_KEY as LANG_KEY } from '@/store/language';
import { applyThemeClass, useThemeModeStore, useThemeStore, useTabBarTheme, STORAGE_KEY as THEME_KEY } from '@/store/theme';
import { useUiScaleStore, STORAGE_KEY as UI_SCALE_KEY } from '@/store/uiScale';
import { initCloudSync, subscribeSyncApplied } from '@/services/cloudSync';
import { syncHealthSyncExclusion } from '@/services/healthConsent';
import { restoreSubscriptionFromOrders } from '@/services/subscription';
import { useUserStore } from '@/store/user';
import { dismissBootSkeletonAfterPaint } from '@/utils/bootSkeleton';
import { showBootFailure } from '@/utils/bootFailure';
import { activatePressable, observePressables } from '@/utils/a11y';
// 页面滚动位置的保存/恢复（2026-11-29）：改前任何一次路由切换都把滚动位置归零
import {
  findScrollContainer,
  readScrollTop,
  restoreScrollPosition,
  routeToScrollKey,
  saveScrollPosition,
  watchScrollPosition
} from '@/utils/scrollRestore';
import { reportCrash, installH5CrashHandlers } from '@/services/crashReport';
import type { CrashPayload } from '@/services/crashReport';
import { clientErrorInsert } from '@/services/cloudDb';
// 全局样式
import './app.scss';

/**
 * 首启合规同意层改为按需加载（U-01 首屏字节）：已同意用户永远走不到这条分支，
 * 于是 `data/legal` 的三份正文（~11 KB gzip）不再进首屏包，只在首启/换版本时拉一个 chunk。
 * 失败场景沿用站点既有的 chunk 失败兜底（启动期不整页重载）。
 */
const ConsentGate = lazy(() => import('@/components/ConsentGate'));

/**
 * 外壳里「首屏默认不出现」的三层改为按需加载（2026-11-05 首屏字节）：
 *   · Onboarding —— 已看过引导的用户永不渲染（设备级/账号级标记为真）；
 *   · DesktopNav —— 只在 ≥600px 的桌面端挂载；
 *   · HotkeyHelp  —— 只在按 `?` 或从「我的 → 键盘快捷键」打开时渲染。
 * 三者在首屏（已引导、手机视口）都不渲染，因此不新增首屏请求；
 * chunk 失败沿用站点既有兜底（启动期不整页重载）。
 */
const Onboarding = lazy(() => import('@/components/Onboarding'));
const DesktopNav = lazy(() => import('@/components/DesktopNav'));
const HotkeyHelp = lazy(() => import('@/components/HotkeyHelp'));

// ========== 崩溃上报（P2） ==========
// 两条通道按端分派（细节与踩坑记录见 src/services/crashReport.ts 文件头）：
//   · 微信小程序：Taro.onError → reportError 云函数（要求 OPENID，H5 调不到）
//   · H5：window.onerror / unhandledrejection → 云库 log_client_error
//     （H5 的 Taro.onError 会把事件压扁成字符串，stack / filename / lineno 全丢，故不采用）
// 一律 fire-and-forget：上报失败静默，绝不阻断用户主流程。
const weappCrashTransport = async (p: CrashPayload): Promise<boolean> => {
  const cloud = (Taro as unknown as { cloud?: { callFunction?: (opt: { name: string; data: Record<string, unknown> }) => Promise<unknown> } }).cloud;
  if (!cloud?.callFunction) return false;
  await cloud.callFunction({
    name: 'reportError',
    data: { message: p.message, stack: p.stack, page: p.page, channel: p.channel, extra: { ua: p.ua } }
  });
  return true;
};

// H5 通道：只写不读的 SECURITY DEFINER 函数，原因见 cloudDb.clientErrorInsert 注释
const h5CrashTransport = (p: CrashPayload): Promise<boolean> => clientErrorInsert(p);

try {
  if (process.env.TARO_ENV === 'weapp') {
    Taro.onError((err: unknown) => {
      reportCrash(err, { transport: weappCrashTransport, channel: 'weapp' });
    });
  } else {
    installH5CrashHandlers(h5CrashTransport);
  }
} catch (hookErr) {
  // 用 console.error：生产构建会剔除 console.warn
  console.error('[App] 崩溃上报注册失败:', hookErr);
}

// 用户数据轻云同步（仅 H5）：必须在任何页面读取 storage 之前完成云端恢复，故模块加载即执行。
// 返回的 Promise 在**启动拉取结束后** resolve —— 重放必须挂在它后面（.then），
// 否则重放读到的是「恢复前」的 storage，跨设备改过的语言/主题/字号在首刷不生效。
// 2026-11-04（P0）：排除表是运行期状态，刷新后要按**已持久化**的同意状态重建。
// 必须在 initCloudSync 之前跑：否则撤回过的用户一刷新，sportRuns 又回到同步范围、
// 30s 轮询继续把 GPS 轨迹外传 —— 撤回就成了「只在当次会话有效」。
syncHealthSyncExclusion();
void initCloudSync().then(() => {
  rehydrateStoresAfterCloudPull();
  // 订阅回放（2026-10-29 审计 P1）：原本只在会员中心页触发，于是**付费用户换设备/清缓存后
  // 首页仍是免费版** —— AI 额度、语音条数、收藏上限全按免费档算，权益等于丢了。
  // 挂到启动链上与云同步同一顺序（先 user_kv 再按 orders 回放到期日）；
  // 未登录时 ordersListOwn 返回 no-session，是正常分支，不报错；失败只留痕，不阻断启动。
  // AC-03：权益只认服务端（本地凭证已不参与判定）。刷新完成后重建档案，
  // 否则首刷的 profile.subscribed 会停在上一次的旧值上（页面不会自己重读）。
  void restoreSubscriptionFromOrders()
    .then((r) => {
      // 未登录时重建档案必然抛 no-cloud-session（会弹「初始化失败」），这里跳过；
      // 登录门禁本身会在登录后触发 init。
      if (r.reason !== 'no-session') void useUserStore.getState().init();
    })
    .catch((err) => {
      console.error('[app] restore subscription from orders failed:', err);
    });
});

// 打开态下另一端改了语言/主题/字号：启动时已经重放过一次，但轮询拉回的新值同样要立刻生效。
// 只处理这三个键的变化，业务数据由各页面自己的 useSyncRefresh 重读。
subscribeSyncApplied((keys) => {
  if (!keys.some((k) => k === LANG_KEY || k === THEME_KEY || k === UI_SCALE_KEY)) return;
  rehydrateStoresAfterCloudPull();
});

/**
 * 云端恢复**重放**（2026-10-05 实测缺陷）：ESM 会把被 import 的 store 模块体求值提到
 * 上面 `initCloudSync()` 之前 —— 三个 store 在创建时读到的是「恢复前」的 storage，
 * 之后也不会自己重读。结果是**跨设备改过的语言/主题/字号在首刷不生效**：
 * 数据其实已经从云端拉回来了，但界面仍是默认值。
 *
 * 所以在启动拉取完成后（initCloudSync().then），按同一份 storage 重放一次。
 * **不要去改 store 模块体**去解决 —— 那会把「什么时候读」的时序问题散到三个文件里，
 * 而且下次加 store 又会漏。
 */
function rehydrateStoresAfterCloudPull(): void {
  try {
    // 先比当前值：setLang/setTheme/setScale 会**无条件写 storage**，
    // 不比较就会在每次拉到后重新 markDirty 抬时间戳、多推一轮（打开态轮询下会反复发生）。
    const lang = Taro.getStorageSync(LANG_KEY);
    if ((lang === 'zh' || lang === 'en') && lang !== useLanguageStore.getState().lang) {
      useLanguageStore.getState().setLang(lang);
    }
    const theme = Taro.getStorageSync(THEME_KEY);
    if (typeof theme === 'string' && theme && theme !== useThemeStore.getState().theme.id) {
      useThemeStore.getState().setTheme(theme);
    }
    const scale = Taro.getStorageSync(UI_SCALE_KEY);
    if (typeof scale === 'string' && scale && scale !== useUiScaleStore.getState().id) {
      useUiScaleStore.getState().setScale(scale);
    }
  } catch (err) {
    // 用 console.error：生产构建只保留 console.error（stripConsoleExceptError），
    // 这里失败 = 云端拉回的用户设置没落到 store（跨设备改过的语言/主题/字号首刷不生效），
    // 属于需要人工介入的数据路径故障，不能只 warn —— warn 在线上产物里根本不存在。
    console.error('[App] rehydrate stores after cloud pull failed:', err);
  }
}

/** TabBar 文案：语言切换时同步更新（index 与 app.config.ts tabBar list 顺序一致） */
const TAB_KEYS = ['tab.briefing', 'tab.learn', 'tab.hotspot', 'tab.calendar', 'tab.mine'] as const;

function syncTabBar(lang: 'zh' | 'en') {
  TAB_KEYS.forEach((key, index) => {
    try {
      Taro.setTabBarItem({ index, text: dict[lang][key] });
    } catch (err) {
      console.warn(`[App] setTabBarItem #${index} failed:`, err);
    }
  });
}

/**
 * 会话检查超时兜底（ms）：SDK 的 ensure() 在网络黑洞（连接建了但永远不回数据）时
 * 会一直 pending ⇒ 门禁永远等不到落地。墙能挡住内容，但用户永远转圈。
 * 取 8s：单次 refresh 往返正常在 1-3s 内（网关长尾 31s 是极端个例），
 * 8s 仍不回就按「检查未通过」处理。
 *
 * ★ 超时 **不等于未登录** ⇒ 不判负、也不自动重定向登录页
 *   （那会把「能无缝恢复的会话」变成「重新输密码」，2026-10-31 用户实测 #3 的老坑）；
 *   保持「未确认」（authed=null）⇒ 墙照样挡住受保护内容，迟到的好结果还能自动恢复。
 */
const SESSION_CHECK_TIMEOUT_MS = 8000;

function App(props: PropsWithChildren) {
  // 当前路由：用于把**应用外壳**（开屏动画）挡在登录页之外。
  // 实测依据（2026-10-05 浏览器核对）：登录页上确实渲染了 🤖 悬浮球与「点击进入」开屏，
  // 未登录用户会看到一个能用但点了没用的浮层 —— 属于状态泄漏。
  // H5 首帧就同步读 hash，避免先渲染再卸载造成闪动。
  const [route, setRoute] = useState(() => {
    if (process.env.TARO_ENV === 'h5' && typeof window !== 'undefined') return window.location.hash || '';
    return '';
  });
  const isLoginPage = route.indexOf('login') >= 0;
  const lang = useLanguageStore((s) => s.lang);
  // 2026-12-03：门禁墙 / 启动失败文案走中央词典（en 模式下此前漏中文）
  const t = useT();
  // 原生 TabBar 壳层跟随「跟随系统/浅色/深色」（应用级调用，避免从收件箱/日历启动时漏同步）
  useTabBarTheme();

  // 显示模式在应用根挂一次：页面级 hook 只覆盖了 10 个调用点，其余路由会整页浅色。
  useEffect(() => {
    applyThemeClass();
    return useThemeModeStore.subscribe((state) => applyThemeClass(state.resolved));
  }, []);

  // 应用级合规同意（H5 首启）：未同意前整屏遮罩，覆盖所有 tab 与 AI 悬浮球。
  // 小程序端依赖微信平台隐私弹窗，此处恒为 true 不参与。
  const [consentAgreed, setConsentAgreed] = useState(() =>
    process.env.TARO_ENV === 'h5' ? hasAgreedConsent() : true
  );

  /* ===== 桌面端键盘快捷键（2026-10-27）=====
     只有 H5 + 有物理指针设备时才生效（useGlobalHotkeys 内部判 `(pointer: fine)`）。

     三个门禁叠在一起，避免「用户还在登录页 / 同意页 / 开屏上就响应按键」：
       · 登录页 —— 没有可跳转的目标；
       · 未同意合规 —— 遮罩之下一切交互本就该被阻断；
       · 开屏未消失 —— 不透明全屏层，面板会在它下面打开，用户看到的是「按了没反应」。
     小程序端不挂（没有物理键盘，挂上去只是白打代码）。 */
  const [helpOpen, setHelpOpen] = useState(false);
  const [shellReady, setShellReady] = useState(process.env.TARO_ENV !== 'h5');
  // 首启引导：只对「刚完成注册的新用户」弹一次。
  // 2026-11-25 收口：以前按设备标记 + 账号标记在登录后补弹，老用户换设备/换账号
  // 都会被再弹一次；产品口径改成「注册成功才弹」。
  // 传递方式：注册成功时写 onboarding-pending，App 在离开登录页后消费。
  const [onboarded, setOnboarded] = useState(true); // 默认已看过；只有注册标记会置 false
  /** 是否已确认「有会话」：门禁异步查会话期间，引导不能抢在登录页前面出现。 */
  // authed 三态（2026-11-30）：null = 会话恢复中（未知，不盖墙，避免登录用户闪登录墙）；
  // true = 有会话；false = 明确未登录 ⇒ 全屏门禁墙拦住。weapp 端 needsAuthGate=false，恒 true。
  const [authed, setAuthed] = useState<boolean | null>(() => (needsAuthGate ? null : true));
  /**
   * 登录页**真的在屏**（P1-1，2026-12-08）：由登录页自己的 onShow/onHide 驱动，
   * 不看路由字符串。墙的撤除条件是「登录页在屏且没有被顶掉」，不是
   * 「location.hash 里写着 login」—— 实测 hash 回到 login 后记账页仍可见可点。
   */
  const [loginOnScreen, setLoginOnScreen] = useState(false);
  /** 未登录时登录页被别的页顶掉（或还没真正画出来）—— 墙立即恢复并重新送登录页 */
  const [gateHold, setGateHold] = useState(false);
  /** 供事件回调读到最新 authed（回调只注册一次，闭包会拿到旧值） */
  const authedRef = useRef<boolean | null>(authed);
  useEffect(() => {
    authedRef.current = authed;
  }, [authed]);
  // 当前会话的 uid：引导完成时按账号落库
  const [onboardUid, setOnboardUid] = useState<string | null>(null);
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || isLoginPage) return;
    let alive = true;
    let pending = false;
    try {
      pending = Taro.getStorageSync(ONBOARD_PENDING_KEY) === true;
      if (pending) Taro.removeStorageSync(ONBOARD_PENDING_KEY);
    } catch {
      /* 存储不可用：不弹引导，不影响登录 */
    }
    if (!pending) return;
    getCloudUserId()
      .then((uid) => {
        if (!alive) return;
        setOnboardUid(uid);
        setOnboarded(false);
      })
      .catch(() => {
        if (alive) setOnboarded(false);
      });
    return () => {
      alive = false;
    };
  }, [isLoginPage]);

  // 外壳左栏导航：H5 + ≥600px 挂载（手机继续用 Taro 底部 tabBar）。
  // 同时给 body 打类，让 app.scss 把 Taro tabBar 关掉并把内容列按断点右移（64/232/240）。
  // 断点从 1200 降到 600 的原因：Taro tabBar 最多 5 项，768 的 iPad 上记账/运动/省钱
  // 全没有入口（2026-10-29 线上巡检）；自绘栏从 600 起就是同一份 10 项。
  const [desktopNav, setDesktopNav] = useState(false);
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 600px)');
    const apply = () => {
      setDesktopNav(mq.matches);
      document.body.classList.toggle('has-desktop-nav', mq.matches);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      document.body.classList.remove('has-desktop-nav');
    };
  }, []);

  /**
   * 懒加载 chunk 加载失败的一次性自愈（2026-10-29 开启按页拆包后必需）。
   *
   * 场景：用户开着页面时我们发布了新版本 → 旧的页面 chunk（带内容 hash）被删除，
   * 他点开一个没加载过的页面，浏览器去拿 `js/p-xxx.<hash>.js` 拿到 404，
   * 页面停在空白/骨架屏上。历史上正是为了躲这个问题才把全站塞进一个 2.2MB 的单包里 ——
   * 但单包同样会 404（index.html 引用的 app.<hash>.js 一样会变），根因是**没有恢复机制**。
   *
   * 两类信号都要接：脚本元素 onerror（老浏览器的 chunk 失败只走这条）和
   * ChunkLoadError / "dynamically imported module" 的运行时错误。
   * 15 秒窗口内只救一次：第二次还失败说明不是版本漂移，重载只会变成刷屏死循环，
   * 那时应该让用户看到错误而不是无限刷新。
   *
   * ⚠️ 2026-10-30 加了**启动期豁免**：此前任何脚本加载失败（**包括网络抖动/超时**）
   *   都会整页 reload。而发布网关对单个请求有 20–31 秒的首字节长尾（实测），
   *   一次卡顿就会把用户从「已渲染的界面」打回「重新下载 900 KB + 骨架重来」——
   *   把一次局部抖动放大成整页重来，比不重载更糟。
   *   ⇒ 启动后 15 秒内不重载：那段时间多半是网络问题，不是版本漂移；
   *     真碰上版本漂移（首屏拿到的 index.html 是旧的）也有更好的出路 ——
   *     骨架的「重新加载」按钮带 cache-busting 的 query，会强制取一份**新的** index.html。
   *   启动期失败改为把骨架切到失败态（文案 + 可重试按钮），不再静默整页刷新。
   */
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;
    const KEY = 'chunk-reload-at';
    /** 启动后这段时间内的失败不整页重载（见上方注释） */
    const BOOT_GRACE_MS = 15000;
    const onError = (e: Event) => {
      const target = e.target as HTMLElement | null;
      const scriptFailed = target && target.tagName === 'SCRIPT';
      const msg = String((e as ErrorEvent).message || '');
      const chunkFailed = /ChunkLoadError|Loading chunk|dynamically imported module|Importing a module script failed/i.test(msg);
      if (!scriptFailed && !chunkFailed) return;
      const inBoot = (() => {
        try {
          return typeof performance !== 'undefined' && performance.now() < BOOT_GRACE_MS;
        } catch {
          return false;
        }
      })();
      if (inBoot) {
        // 启动期：优先交给骨架的失败态（它带进度与重试），骨架不在就直接插兜底层。
        // ⚠️ 骨架在**应用挂载成功那一刻就被撤掉了**，而最常见的失败恰恰发生在挂载之后
        //    （外壳起来了、切页的分包挂了）—— 那时 `skel` 为 null，原来这里静默无效：
        //    实测掐掉 js/855.*.js 后用户看到的是一个没有内容、没有提示、没有重试的页面。
        console.error('[App] 启动期资源加载失败:', scriptFailed ? 'script' : msg);
        let handedToSkeleton = false;
        try {
          const skel = document.getElementById('boot-skeleton');
          if (skel) {
            skel.classList.add('is-fail');
            handedToSkeleton = true;
          }
        } catch {
          /* DOM 不可用就走兜底层 */
        }
        // ⚠️ 不能一有 script 失败就盖全屏：`<script onerror>` 也包含 wb-sdk.js。
        //    SDK 挂了但应用本身照常能渲染简报，这时盖一层「页面没有加载出来」
        //    会把**本来能用**的界面挡掉 —— 比不处理更糟。
        // ⚠️ 也不能只靠 message 判：分包失败在浏览器里是 script 元素的 onerror，
        //    message 是空串（没有 ChunkLoadError 文本），按 message 判会把真正的
        //    页面打不开漏掉（实测 B8–B10 就是这么红的）。必须看失败脚本的 src。
        // 判「应用是否已经在渲染界面」不能只数节点：登录页只有 45 个节点，会被误判成"没挂载"。
        // Taro 一旦产出 .taro_page 就说明路由已经在渲染（哪怕渲染的是登录页）。
        const failSrc = (target as HTMLScriptElement | null)?.src || '';
        const mounted = !!document.querySelector('.taro_page') && document.querySelectorAll('taro-view-core').length > 10;
        const failedPageChunk = /\/js\/\d+\.[0-9a-f]+\.js(\?|$)/.test(failSrc);
        // SDK 是**可缺**的：它挂了只是云能力降级（登录/同步不可用），应用本身照常能跑。
        // 而且它在渲染之前就加载，失败时页面还没挂载，用 mounted 判会误盖全屏。
        // 所以这一条按文件直接排除，不看时机。
        const sdkFailed = /\/assets\/wb-sdk\.js/.test(failSrc);
        if (!handedToSkeleton && !sdkFailed && (chunkFailed || failedPageChunk || !mounted)) {
          showBootFailure(scriptFailed ? `script onerror: ${failSrc.split('/').pop() || '?'}` : msg);
        } else if (!handedToSkeleton) {
          console.error('[App] 非致命脚本失败，不盖全屏（交由功能降级处理）:', failSrc.split('/').pop() || msg);
        }
        return;
      }
      try {
        const last = Number(window.sessionStorage.getItem(KEY) || 0);
        if (Date.now() - last < 15000) {
          // 已经在 15s 内救过一次还失败 = 不是版本漂移，再刷就是刷屏死循环。
          // 以前这里直接 return（用户面对一个空白页无路可走），改成给一个能点的重试。
          showBootFailure(t('boot.bailOut', { msg }));
          return;
        }
        window.sessionStorage.setItem(KEY, String(Date.now()));
      } catch {
        showBootFailure(t('boot.noStorage'));
        return;
      }
      console.error('[App] chunk 加载失败，重载一次以获取最新版本:', scriptFailed ? 'script' : msg);
      window.location.reload();
    };
    // 捕获阶段才能拿到资源加载错误（它们不冒泡）
    window.addEventListener('error', onError, true);
    return () => window.removeEventListener('error', onError, true);
  }, [t]);

  const handleHelpKey = useCallback(() => setHelpOpen(true), []);
  const handleSearchKey = useCallback(() => {
    // 当前页有搜索框就聚焦它（在搜索页再按 / 不该又开一页），否则去搜索页
    if (focusSearchBox()) return;
    Taro.navigateTo({ url: '/pages/search/index' }).catch((err) => {
      console.error('[App] hotkey search navigate failed:', err);
    });
  }, []);
  const handleNavigateKey = useCallback((id: HotkeyId) => {
    // 路由来自 HOTKEYS 表（tools 门禁会断言每个跳转键的目标页真实存在），
    // 不在 App 里再抄一份 switch —— 两处各写一遍，改路径时必漏。
    const url = hotkeyRoute(id);
    if (!url) return;
    // 收件箱已从 Tab 降级为普通页 ⇒ 不能用 switchTab（会直接 reject）。
    const nav = hotkeyTab(id)
      ? Taro.switchTab({ url })
      : Taro.navigateTo({ url });
    nav.catch((err) => {
      console.error('[App] hotkey navigate failed:', err);
    });
  }, []);
  const handleSplashGone = useCallback(() => setShellReady(true), []);

  useGlobalHotkeys({
    onHelp: handleHelpKey,
    onSearch: handleSearchKey,
    onNavigate: handleNavigateKey,
    enabled: !isLoginPage && consentAgreed && shellReady
  });

  // 键盘可达性（2026-10-29）：把 Enter / Space 翻译成「点击当前聚焦的可操作元素」。
  // 之所以做成**全局代理**而不是每个 View 挂 onKeyDown：taro-view-core 只稳定转发 onClick，
  // 键盘事件由这里统一接原生事件更可靠，且新加的可操作元素只要带 data-pressable 就自动生效。
  // 让路规则（输入框 / 修饰键 / IME 组字）见 utils/a11y.ts 的注释。
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (activatePressable(e)) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    // 自定义元素上 React 的 tabIndex 不会落成属性（浏览器进 Tab 序列看的是属性），
    // 所以这里补 tabindex="0"，并用观察器覆盖动态渲染出来的列表项。见 utils/a11y.ts。
    const stopObserving = observePressables();
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      stopObserving();
    };
  }, []);

  /**
   * 英文词典是动态 chunk（2026-11-19 首屏字节）：英文用户首帧前必须等它，
   * 否则会先渲染一屏中文、chunk 到了再跳成英文。中文用户 langReady 初始就是 true。
   */
  const [langReady, setLangReady] = useState<boolean>(
    () => !(useLanguageStore.getState().lang === 'en' && !isEnDictLoaded())
  );
  useEffect(() => {
    if (langReady) return;
    let alive = true;
    void loadEnDict().then(() => {
      if (alive) setLangReady(true);
    });
    return () => {
      alive = false;
    };
  }, [langReady]);

  // 首屏骨架退场（2026-10-29）：骨架写在 src/index.html，是 app 挂载前的唯一可见内容。
  // 这里等两帧（挂载完成 → 真正上屏）再淡出，避免「骨架撤了、界面还没画」的白闪。
  // app 自己的开屏（splash）在这一帧已经渲染，所以用户看到的是 骨架 → 开屏 → 内容，中间不断档。
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    dismissBootSkeletonAfterPaint();
  }, []);

  // 「我的 → 键盘快捷键」入口：二级页没法直接改 App 的 state，走事件请求打开
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    // Taro 的 eventCenter.on 返回 void，解绑只能靠 off（见 useHotkeys 里的同款注释）
    Taro.eventCenter.on(HELP_EVENT, handleHelpKey);
    return () => {
      Taro.eventCenter.off(HELP_EVENT, handleHelpKey);
    };
  }, [handleHelpKey]);

  /* ================================================================== */
  /* 页面滚动位置：切走时保存、切回时恢复（2026-11-29）                  */
  /* ================================================================== */
  /**
   * 改前行为：**任何一次路由切换都把滚动位置归零**。实测：热点页 `.taro_page`
   * 滚到 2000 → 跳 `#/pages/report/index` → 跳回 `#/pages/library/index` →
   * `scrollTop = 0`，而该页 `scrollHeight = 129869`。用户每次返回都要重新滚一遍。
   *
   * 原因：Taro H5 的 hash 路由每次跳回都会新建页面实例，浏览器不保留滚动位置；
   * 而本仓此前全仓 grep `scrollTop / scrollIntoView / scrollRestoration / savedScroll`
   * 只命中 AI 对话组件内部的消息列表 —— 页面级滚动位置**从来没有被保存过**。
   *
   * 现在：切走前记下当前页的 scrollTop，切回后在**内容渲染完成**（scrollHeight 到位）
   * 再把它设回去。实现见 utils/scrollRestore（rAF 重试 + 硬性超时，不阻塞渲染）。
   */
  const scrollKey = routeToScrollKey(route);
  const scrollKeyRef = useRef(scrollKey);
  scrollKeyRef.current = scrollKey;
  const restoreCancelRef = useRef<(() => void) | null>(null);

  /**
   * 在导航**发生前**把当前页的滚动位置存下来。
   * 必须赶在 DOM 切换之前：Taro 的 hash 路由是「先 history.replaceState，
   * 再回调渲染」，所以包在 pushState / replaceState 里正好卡在切换之前。
   */
  const captureScroll = useCallback(() => {
    const key = scrollKeyRef.current;
    if (!key) return;
    const el = findScrollContainer(key);
    if (!el) return;
    saveScrollPosition(key, readScrollTop(el));
  }, []);

  /**
   * H5 路由跟随 —— **必须自己订阅导航，不能依赖 useDidShow**。
   *
   * 实测依据（2026-10-09，真 Chrome + CDP，在页面脚本前装路由事件记录器）：
   *   Taro H5 的页面跳转走 `history.replaceState` —— **既不派发 hashchange 也不派发 popstate**；
   *   而 App 级 `useDidShow` 随 app 显示触发，**不随导航重触发**。
   *   三种导航方式（replaceState / popstate / hashchange）逐一试过，`route` 状态都不更新。
   *
   * 后果（均在线上实测复现）：
   *   ① 从登录页登录进主应用后 `isLoginPage` 永远为 true → AI 悬浮球与开屏**永不挂载**，
   *      必须手动刷新才出现；C1 要求的「AI 对话页全程固定展示提示」因此在 H5 上拿不到。
   *   ② 反方向：未登录深链到受保护页、被门禁送回登录页后，外壳**仍留在登录页上**
   *      （未登录用户看到一个点了没用的浮层）—— 就是上面注释里说 2026-10-05 修掉的
   *      「状态泄漏」，其实当时只修了冷启动那半边。
   *
   * 所以这里直接盯住「导航本身」：包一层 history 方法 + 监听浏览器前进后退。
   * 只读 `window.location.hash`，与 Taro 的 router 内部状态无关，故不挑路由模式。
   */
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;

    const syncRoute = () => {
      // 切走前把当前页的滚动位置存下来（hashchange / popstate 路径：
      // Taro 的监听器先跑，DOM 可能已经切了，但旧页元素还在、scrollTop 还在，照样能取到）
      captureScroll();
      setRoute(window.location.hash || '');
    };
    syncRoute(); // 挂载时对齐一次（首帧的 useState 初值可能已过期，例如门禁重定向发生在首帧之后）

    window.addEventListener('hashchange', syncRoute);
    window.addEventListener('popstate', syncRoute);

    const pushOrig = window.history.pushState;
    const replaceOrig = window.history.replaceState;
    type HistoryArgs = Parameters<typeof window.history.pushState>;
    const wrap = (orig: typeof window.history.pushState) =>
      function (this: History, ...args: HistoryArgs) {
        // ★ 导航前存滚动位置：此刻 DOM 还没切，读到的一定是「离开的那一页」的位置
        captureScroll();
        const ret = orig.apply(this, args);
        syncRoute(); // replaceState 是同步的，返回时 location.hash 已是新值
        return ret;
      };
    window.history.pushState = wrap(pushOrig);
    window.history.replaceState = wrap(replaceOrig);

    return () => {
      window.removeEventListener('hashchange', syncRoute);
      window.removeEventListener('popstate', syncRoute);
      window.history.pushState = pushOrig;
      window.history.replaceState = replaceOrig;
    };
  }, [captureScroll]);

  /**
   * 切回某页后还原滚动位置。
   *
   * ★ 恢复**必须等数据渲染完成**：内容没到位时设 `scrollTop` 会被浏览器
   *   夹到当前最大可滚动距离（几乎为 0），等于白设。
   *   utils/scrollRestore 内部用 requestAnimationFrame 重试并带硬性超时，
   *   既不阻塞渲染，也不会无限等待（超时即放弃，位置没还原总比卡住首屏好）。
   */
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;
    if (!scrollKey || isLoginPage) return;
    restoreCancelRef.current?.();
    restoreCancelRef.current = restoreScrollPosition(scrollKey, { timeoutMs: 4000 });
    return () => {
      restoreCancelRef.current?.();
      restoreCancelRef.current = null;
    };
  }, [scrollKey, isLoginPage]);

  /**
   * 实时记录当前页的滚动位置（兜底）。
   * 「导航前存一次」已经能覆盖绝大多数路径；这一层是为了「离开时旧页元素已经被移除」
   * 的那种路径也不丢位置（实时记一份，离开时直接用）。
   */
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof window === 'undefined') return;
    if (!scrollKey) return;
    const el = findScrollContainer(scrollKey);
    if (!el) return;
    return watchScrollPosition(scrollKey, el);
  }, [scrollKey]);

  // 语言变化（含恢复本地选择）时同步 TabBar 文案；延迟执行等 H5 TabBar 渲染就绪，否则刷新后仍为默认文案
  useEffect(() => {
    const timer = setTimeout(() => syncTabBar(lang), 300);
    return () => clearTimeout(timer);
  }, [lang]);

  // 登录页是独立的全屏版式：Taro 的 TabBar 由路由层渲染，不在 React 树里，
  // 所以只能在 body 上打类、由 app.scss 关掉（否则登录页底部挂着主 TabBar，
  // 未登录用户可以直接点进 tab 页，也会看到「应用已就绪」的错觉）。
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    document.body.classList.toggle('is-login-page', isLoginPage);
    return () => document.body.classList.remove('is-login-page');
  }, [isLoginPage]);

  useEffect(() => {
    // 云开发初始化：仅微信小程序平台启用（H5/其他平台走 mock 数据）
    if (process.env.TARO_ENV === 'weapp') {
      if (Taro.cloud) {
        // 云环境 ID：config/index.ts defineConstants 编译期注入（系统环境变量 TARO_APP_CLOUD_ENV，或直接填值）；空串 = 默认环境
        Taro.cloud.init({ env: TARO_APP_CLOUD_ENV || '', traceUser: true });
        console.info('[App] cloud init done, env =', TARO_APP_CLOUD_ENV || '(default)');
      } else {
        console.error('[App] Taro.cloud is unavailable, please check base library version');
      }
    }
  }, []);

  /**
   * 登录门禁检查（2026-11-30 从 useDidShow 里抽出）：
   * 未登录且不在登录页 ⇒ reLaunch 回登录页。实现方式是**重定向 + 全屏墙**，
   * 而不是在 App 里不渲染 children —— 后者会打断 Taro 页面生命周期
   * （实测抛「没有找到页面实例」并整页白屏，只剩 Tab 栏）。
   */
  const runAuthGate = useCallback((currentRoute: string) => {
    if (!(needsAuthGate && currentRoute && !currentRoute.includes('login'))) return;
    // 2026-10-31（用户实测 #3）：getSession() 返回 null 有两种完全不同的原因——
    //   ① 本地无凭据（真未登录 / 会话过期被 SDK abandon 清掉）→ 送登录页正确；
    //   ② 本地**还存着**凭据但恢复请求网络失败（SDK 保留凭据只置 lastFailure）
    //      → 送登录页会把能无缝恢复的会话变成「重新输密码」。②先延迟重试
    //      （2s × 3 次），期间用户停在原页；仍失败才走重定向（网络长尾实测 20-30s，
    //      3 次重试约 6s，是「抖动」与「真断网」的合理分界）。
    let gateRetries = 0;
    // ★ 2026-12-01：会话检查超时兜底（见 SESSION_CHECK_TIMEOUT_MS）。
    //   timedOut 一旦置位，后续迟到的结果只用于「恢复」，不再走重定向。
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clearTimer = () => {
      if (timer) { clearTimeout(timer); timer = null; }
    };
    const runGateCheck = () => {
      /* ★ P2-1（2026-12-08）：「不记住」的会话生命周期判定在 `getSession()` 内部收口
         （cloudAuth.enforceEphemeralSessionLifetime）—— 必须在**任何**会话读取之前生效，
         否则冷启动直接落在登录页时，登录页自己那次 getSession 就会把残留会话恢复起来。 */
      getSession().then((s) => {
        clearTimer();
        if (timedOut) {
          // 超时之后才姗姗来迟的结果：拿到有效会话就恢复（撤墙），拿不到就维持墙。
          if (s) setAuthed(true);
          return;
        }
        if (s) { setAuthed(true); return; }
        setAuthed(false);
        if (hasStoredSession() && gateRetries < 3) {
          gateRetries += 1;
          console.error(`[App] 会话恢复失败（第 ${gateRetries}/3 次重试）——本地凭据还在，不送登录页`);
          setTimeout(runGateCheck, 2000);
          return;
        }
        if (hasStoredSession()) {
          console.error('[App] 会话恢复连续 3 次失败，转登录页让用户重新验证');
        }
        // ⚠️ 用 reLaunch 而非 redirectTo：前者只 unload 当前页但不清理 tabBar 缓存，
        // 导致 briefing 页一直留在 DOM 里且带 .taro_page_show.taro_page_stationed，
        // CSS 规则 `:not(.taro_tabbar_page)` 又不会隐藏 tabBar 页 → 真实访客跳登录后
        // 视觉上仍看着晨报页、完全登不了录（2026-10-20 CDP 实测）。reLaunch 会同步
        // 卸载 tabBar 缓存的页面实例，清掉双 stationed 导致的层层叠。
        // 记一笔「刚刚被门禁送来登录页」：登录页据此跳过自己那次会话检查。
        // 否则冷启动未登录会连着发两次 POST /.cloud/auth/v1/token（2026-10-28 实测）。
        markGateRedirect();
        Taro.reLaunch({ url: '/pages/login/index' }).catch((err) => {
          // 门禁重定向失败 = 未登录用户仍停留在受保护页，属真故障，必须留痕
          // （用 console.error：console.warn 会被生产构建剔除）
          console.error('[App] 门禁重定向登录页失败:', err);
        });
      }).catch((err) => {
        clearTimer();
        // 会话检查本身失败（网络抖动/后端不可达）⇒ 按「未登录」处理并放行登录墙。
        // 改前没有 catch：promise 一直 pending ⇒ authed 永远是 null ⇒ 用户既进不去
        // 也出不来（登录墙只在 authed===false 时出现，null 时不出现）——
        // 这是「登录还是拦不住」的另一半：门禁对失败是 fail-open。
        console.error('[App] 会话检查失败:', err);
        setAuthed(false);
      });
      // 超时兜底：给「永不 settle」的检查一个终点。
      // 判「未确认」而不是「未登录」⇒ 不判负、不重定向，墙照挡（fail-closed）；
      // 迟到的有效会话仍能自动恢复（见上面的 timedOut 分支）。
      if (!timer) {
        timer = setTimeout(() => {
          timedOut = true;
          console.error(`[App] 会话检查失败: 超时 ${SESSION_CHECK_TIMEOUT_MS}ms`);
          setAuthed(null);
        }, SESSION_CHECK_TIMEOUT_MS);
      }
    };
    runGateCheck();
  }, []);

  // 对应 onShow：感知当前路由（登录门禁与开屏外壳都按它判断）
  useDidShow(() => {
    const pages = Taro.getCurrentPages();
    const current = pages[pages.length - 1];
    const nextRoute = current ? current.route || '' : '';
    setRoute(nextRoute);
    // 门禁：未登录且不在登录页 → 送回登录页（实现抽到 runAuthGate；
    // H5 的应用内导航由下方「门禁跟随路由」effect 复查，不靠 useDidShow）。
    runAuthGate(nextRoute);
  });

  // 门禁跟随路由（2026-11-30）：H5 导航不触发 App.useDidShow（实测依据见上方
  // 路由跟随注释），会话过期后**应用内导航**也必须重新过门禁 ⇒ 每次 route 变化复查。
  // weapp 端 route 不在这条路径更新（needsAuthGate 也为 false），仍由 useDidShow 覆盖。
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    // ★ 2026-12-01：本地 token 已过期/临近过期 ⇒ **先盖墙再校验**。
    //   不这么做的话，SDK 刷新会话的那一个网络往返里 authed 还是 true，
    //   受保护内容可见可点（实测：回退后 150ms 屏幕中心命中的仍是晨报正文）。
    //   提前量与 SDK 的 isExpiring 一致 ⇒ 只在真要刷新时才盖墙，
    //   token 有效期内正常导航零闪烁。
    if (isStoredSessionExpiring()) setAuthed(null);
    runAuthGate(route);
  }, [route, runAuthGate]);

  /**
   * 登录态变化订阅（2026-12-01）：App 层此前**从不订阅** ⇒
   * ① SDK 因刷新失败 abandon 掉会话（emit SIGNED_OUT）；
   * ② 用户在另一个标签页登出；
   * 这两种情况门禁完全不知情，authed 一直是 true，只要不换页就一直放行。
   *
   * ★ 忽略 INITIAL_SESSION：SDK 注册监听后会**立即回调一次**，带的是
   *   `sessions.peek()`——本地存储里的会话对象（access token 可能早已过期）。
   *   拿它 setAuthed(true) 会在门禁刚判负之后又把墙撤掉 ⇒ 假绿。
   */
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5') return;
    return onAuthSessionChange((event, session) => {
      if (event === 'INITIAL_SESSION') return;
      setAuthed(!!session);
    });
  }, []);

  /**
   * P2-3（2026-12-08）：多标签页退出 / 会话到期主动盖墙。
   *
   * 改前只有两条路径能发现掉登录态：路由变化（useEffect [route]）和 SDK 的
   * onAuthSessionChange（只在**本标签页**内触发）。于是：
   *   · A 标签退出，B 标签继续显示已加载的受保护内容（直到 B 自己切页/发请求）；
   *   · token 过期后用户不导航，页面就一直停在那里，什么都不会发生。
   *
   * 这里补三条：
   *   ① 订阅跨标签页事件（BroadcastChannel 为主、storage 为兜底）——
   *      别的标签退出 ⇒ 本标签立即盖墙并重新过门禁；
   *   ② 按本地 expiresAt - 90s 设定时器（与 SDK 刷新提前量一致）主动盖墙；
   *   ③ 切回前台（visibilitychange）复查一次 —— 后台标签的定时器会被浏览器节流。
   * 墙只是"先挡住"，随后的 getSession 会把有效会话恢复回来（刷新成功即撤墙）。
   */
  useEffect(() => {
    if (!needsAuthGate || process.env.TARO_ENV !== 'h5') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const currentRoute = () => {
      const pages = Taro.getCurrentPages();
      const top = pages[pages.length - 1];
      return top ? top.route || '' : '';
    };
    /** 先盖墙，再走一次门禁（有效会话会被恢复，无效则送登录页） */
    const wall = () => {
      if (disposed) return;
      setAuthed(null);
      runAuthGate(currentRoute());
    };
    const arm = () => {
      if (disposed) return;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const at = getStoredSessionExpiresAt();
      if (!at) return;
      const now = Date.now();
      const pre = at - SESSION_EXPIRY_LEEWAY_MS;
      let delay: number;
      if (now < pre) {
        // 还没进入刷新窗口：到「到期前 90s」先盖墙，给 SDK 一个刷新往返的时间
        delay = pre - now;
      } else if (now < at + 250) {
        // 已进入窗口：刷新成功会写新的 expiresAt；这里再排一次「真正到期」的检查，
        // 避免「-90s 盖墙 → 刷新失败但没人再查」的窗口
        delay = Math.max(0, at + 250 - now);
      } else {
        wall();
        return;
      }
      // setTimeout 的上限是 2^31-1 ms（约 24.8 天）；更远的过期时间交给轮询
      if (delay > 2 ** 31 - 1) return;
      timer = setTimeout(() => {
        timer = null;
        wall();
      }, delay);
    };
    // 兜底轮询：定时器在后台会被节流，15s 一次的本地检查保证「最多晚 15s」而不是「永远不」
    const poll = setInterval(() => {
      if (isStoredSessionExpiring()) wall();
    }, 15_000);
    const unsub = subscribeAuthChange((ev) => {
      if (ev.kind === 'signout') {
        wall();
        return;
      }
      // 别的标签页登录成功：本标签页同步放开（会话是同一份 localStorage）
      setAuthed(true);
      arm();
    });
    const onVisibility = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      if (isStoredSessionExpiring()) wall();
      arm();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    arm();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      clearInterval(poll);
      unsub();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [runAuthGate]);

  /**
   * 登录页在屏状态（P1-1，2026-12-08）。
   *
   * 墙的旧开关是 `!isLoginPage`（路由字符串）。实测（390×844，80ms 采样）：
   *   · 未登录先开登录页、再把 hash 改成 ledger：hash 已回到 login，屏幕上却是
   *     完整记账页，**63 个采样点全部露出**，门禁墙一次都没在屏；
   *   · 冷启动直链受保护页也有 1 个采样点的窗口（墙撤除早于上一页隐藏）。
   * 根因是「hash 里的 login」不等于「登录页在屏」：迟到的受保护页 render 会以 PUSH
   * 落在登录页之上，或登录页先挂载、墙先撤，旧页还没隐藏。
   *
   * 这里改成听登录页自己的 onShow/onHide：只要未登录、登录页又不在屏，就恢复墙
   * （并给 body 挂 .auth-gate-blocked，CSS 里先把所有 .taro_page 藏起来），再重新送
   * 登录页。登录成功走 AUTH_LOGIN_SUCCESS_EVENT，不会把刚登录的人弹回去。
   */
  useEffect(() => {
    if (!needsAuthGate) return;
    let alive = true;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let releaseTimer: ReturnType<typeof setTimeout> | null = null;
    let releaseTries = 0;
    /** 页面栈顶是不是登录页（onShow 不等于在屏：迟到的受保护页紧接着就会 PUSH 上来） */
    const topIsLogin = () => {
      const pages = Taro.getCurrentPages();
      const top = pages[pages.length - 1];
      return !!top && String(top.route || '').indexOf('login') >= 0;
    };
    /** 登录页 DOM 真的画出来了（display 由 Taro 的 .taro_page_show 控制；
     *  visibility 会被 .auth-gate-blocked 临时压掉，这里不能看 visibility） */
    const loginPainted = () => {
      if (typeof document === 'undefined') return false;
      const loginEl = document.querySelector('.taro_page[id*="login"]');
      if (!loginEl) return false;
      const cs = getComputedStyle(loginEl);
      const r = loginEl.getBoundingClientRect();
      return cs.display !== 'none' && r.width > 0 && r.height > 0;
    };
    const blockPages = () => {
      if (typeof document !== 'undefined') document.body.classList.add('auth-gate-blocked');
    };
    const unblockPages = () => {
      if (typeof document !== 'undefined') document.body.classList.remove('auth-gate-blocked');
    };
    const clearRelease = () => {
      if (releaseTimer) {
        clearTimeout(releaseTimer);
        releaseTimer = null;
      }
    };
    const hold = () => {
      if (!alive) return;
      setLoginOnScreen(false);
      setGateHold(true);
      blockPages();
    };
    /** 撤墙条件：栈顶是登录页 **且** 登录页真的画出来了。
     *  只看栈顶不够 —— 栈顶已切换、旧页还没隐藏的那一帧会把人带进受保护页。 */
    const release = () => {
      if (!alive) return;
      if (!topIsLogin() || !loginPainted()) {
        hold();
        if (releaseTries < 20) {
          releaseTries += 1;
          clearRelease();
          releaseTimer = setTimeout(release, 60);
        } else {
          // 登录页 1.2s 还画不出来 ⇒ 保持墙（fail-closed），再送一次登录页；
          // 不在这里放行：放行就等于把上一页露出来。
          console.error('[App] 登录页 1.2s 内未画出，保持门禁墙并重送登录页');
          releaseTries = 0;
          markGateRedirect();
          void Taro.reLaunch({ url: '/pages/login/index' }).catch((err) => {
            console.error('[App] 登录页未画出后重送失败:', err);
          });
        }
        return;
      }
      releaseTries = 0;
      setLoginOnScreen(true);
      setGateHold(false);
      unblockPages();
    };
    /** 等这一轮迟到的 render 落地后再重送。
     *  ★ 不能在 onHide 里立刻 reLaunch：那一刻 Taro 的 render 还没走完
     *    （它紧接着才 stacks.method='' + handler.load 受保护页），实测墙在、登录页回不来。 */
    const resendLogin = () => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (!alive || authedRef.current === true) return;
        if (topIsLogin()) {
          release();
          return;
        }
        hold();
        markGateRedirect();
        void Taro.reLaunch({ url: '/pages/login/index' }).catch((err) => {
          console.error('[App] 登录页被顶掉后重新送登录页失败:', err);
        });
      }, 160);
    };
    const onLoginShow = () => {
      if (!topIsLogin()) {
        hold();
        return;
      }
      release();
    };
    const onLoginHide = () => {
      if (!alive) return;
      setLoginOnScreen(false);
      // 已登录后的正常离开不算；切后台也会触发页面 onHide（Taro H5 实测），不算
      if (authedRef.current === true) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      hold();
      resendLogin();
    };
    const onLoginSuccess = () => {
      // 登录页只在确认拿到会话后才发这个事件 ⇒ 直接按已登录处理，收起墙
      authedRef.current = true;
      setAuthed(true);
      setLoginOnScreen(true);
      setGateHold(false);
      unblockPages();
    };
    Taro.eventCenter.on(AUTH_LOGIN_SHOW_EVENT, onLoginShow);
    Taro.eventCenter.on(AUTH_LOGIN_HIDE_EVENT, onLoginHide);
    Taro.eventCenter.on(AUTH_LOGIN_SUCCESS_EVENT, onLoginSuccess);
    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (releaseTimer) clearTimeout(releaseTimer);
      Taro.eventCenter.off(AUTH_LOGIN_SHOW_EVENT, onLoginShow);
      Taro.eventCenter.off(AUTH_LOGIN_HIDE_EVENT, onLoginHide);
      Taro.eventCenter.off(AUTH_LOGIN_SUCCESS_EVENT, onLoginSuccess);
    };
  }, []);

  /**
   * 门禁墙的开关（P1-1）：未确认登录 且 不是「登录页真的在屏」。
   * 不再绑 `!isLoginPage` —— hash 回到 login 不代表受保护页已经卸载。
   */
  const gateBlocked = needsAuthGate && authed !== true && !(loginOnScreen && !gateHold);
  // ★ 零帧兜底：受保护页挂进 DOM 可能早于门禁墙的下一帧。用**同步**的 body 类在 CSS 里
  //   先把所有 .taro_page 藏起来（app.scss: body.auth-gate-blocked .taro_page）。不用
  //   useEffect：effect 在 paint 之后才跑，那一帧已经露出去了。
  if (process.env.TARO_ENV === 'h5' && typeof document !== 'undefined') {
    document.body.classList.toggle('auth-gate-blocked', gateBlocked);
  }
  // 卸载时清掉，避免把登录页/正常页留给下一个宿主（热更新、多入口时实测会残留）
  useEffect(() => {
    if (process.env.TARO_ENV !== 'h5' || typeof document === 'undefined') return;
    return () => document.body.classList.remove('auth-gate-blocked');
  }, []);

  return (
    <>
      {/* ★ 2026-10-30：侧栏必须排在正文**之前**。
          DesktopNav 是 position:fixed，放在 children 前后视觉上完全一样，
          但**Tab 顺序按 DOM 走** —— 放在 children 后面时，键盘用户得先穿过整个正文
          才摸得到导航（资料库页实测 2121 个停靠点、导航排在第 2121 位）。
          登录页不渲染侧栏，所以此处要自己带 isLoginPage 守卫（原来靠外层 Fragment 兜着）。 */}
      {!isLoginPage && desktopNav ? (
        <Suspense fallback={null}>
          <DesktopNav />
        </Suspense>
      ) : null}
      {langReady ? props.children : null}
      {/* 登录门禁墙（P1-1，2026-12-08：从 `{isLoginPage ? null : …}` 外壳里**挪出来**）。
          旧实现把墙放在 isLoginPage 外壳里，且开关是 `!isLoginPage`：hash 一变 login，
          整块墙连卸载都没了 —— 而受保护页可能还在屏（实测登录页内改 hash 到记账页，
          地址回到 login 后记账页可见可点，63 个采样点全部露出）。墙必须比「路由字符串」
          活得更久，所以开关改成「登录页是否真的在屏」（loginOnScreen / gateHold），
          authed 三态仍全部拦（null=检查中 / false=明确未登录）。
          叠放：压在正文之上、同意层之下（--z-auth-gate 1500 < --z-consent 2000）。 */}
      {gateBlocked ? (
        <div
          role='alertdialog'
          aria-label={t('auth.gateAria')}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 'var(--z-auth-gate, 1500)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '16PX',
            padding: '24PX',
            textAlign: 'center',
            background: 'var(--dm-bg-page, #f7f8fa)',
            color: 'var(--dm-text-primary, #1c1c1e)'
          }}
        >
          {authed === false ? (
            <>
              <p style={{ margin: 0, fontSize: '16PX', fontWeight: 600 }}>{t('auth.gateTitle')}</p>
              <p style={{ margin: 0, fontSize: '14PX', opacity: 0.75 }}>{t('auth.gateDesc')}</p>
            </>
          ) : (
            <p style={{ margin: 0, fontSize: '16PX', fontWeight: 600 }}>{t('auth.gateVerifying')}</p>
          )}
          <button
            type='button'
            onClick={() => {
              // ★ 2026-12-01：只在**已确认未登录**（authed===false）时才记「门禁送来的」。
              //   authed===null 是「检查中 / 检查超时」——会话可能还有效（只是没查出来），
              //   这时让登录页自己再查一次，才能无缝恢复；
              //   若这里也 markGateRedirect，登录页会跳过自己的会话检查（避免重复 token 请求），
              //   用户就被迫重新输密码了（2026-10-31 用户实测 #3 的老坑）。
              if (authed === false) markGateRedirect();
              void Taro.reLaunch({ url: '/pages/login/index' });
            }}
            style={{
              minHeight: '44PX',
              minWidth: '120PX',
              padding: '0 24PX',
              border: 'none',
              borderRadius: '999PX',
              background: 'var(--brand-strong, #c7371a)',
              color: '#fff',
              fontSize: '16PX'
            }}
          >
            {t('auth.gateCta')}
          </button>
        </div>
      ) : null}
      {/* 应用外壳一律不进登录页：未登录时它既无用又泄漏"应用已就绪"的错觉 */}
      {isLoginPage ? null : (
        <React.Fragment>
          {/* 2026-10-27：全局 AI 悬浮球已移除。全站唯一的 AI 入口是「我的 → AI 助手」
              （pages/assistant）。理由：它和晨报页底部输入条是同一件事的两个入口，
              两套实现各自维护；收敛成一个页面后，页面上不再有悬浮物遮挡正文。 */}
          {/* H5 首启合规同意层：未同意前整屏遮罩，覆盖所有 tab 页。
              fallback=null 是有意的：同意层只在首启出现，此刻 Splash 正盖在上面，
              不需要额外的加载占位（多渲染一个占位反而会闪）。 */}
          <Suspense fallback={null}>
            {!consentAgreed ? <ConsentGate onAgree={() => setConsentAgreed(true)} /> : null}
          </Suspense>
          {/* 首启引导：必须等隐私同意之后再挂（两个全屏层叠在一起，用户会点不到下面那层），
              也必须等开屏退场（shellReady），否则引导藏在开屏下面等于没出现。 */}
          {consentAgreed && shellReady && authed && !onboarded ? (
            // fallback=null：引导只在首启/换账号时出现，此刻 Splash 正盖在上面，占位会闪
            <Suspense fallback={null}>
              <Onboarding
                onDone={() => {
                  markOnboardedFor(onboardUid);
                  setOnboarded(true);
                }}
              />
            </Suspense>
          ) : null}
          {/* 键盘快捷键面板：`?` 或「我的 → 键盘快捷键」打开（H5 桌面端） */}
          <Suspense fallback={null}>
            <HotkeyHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
          </Suspense>
          {/* 开屏动画：每次冷启动展示，点击可跳过 */}
          <Splash onGone={handleSplashGone} />
        </React.Fragment>
      )}
    </>
  );
}

export default App;