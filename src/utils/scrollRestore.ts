/**
 * scrollRestore —— 页面滚动位置的「保存 / 恢复」与弹层打开时的「背景滚动锁」。
 *
 * ═══ 为什么需要它（2026-11-29，实测）═══
 *
 * ① 返回子页后滚动位置必定归零。
 *    实测：热点页 `.taro_page` 滚到 2000 → 跳 `#/pages/report/index` → 跳回
 *    `#/pages/library/index` → `scrollTop = 0`，而该页 `scrollHeight = 129869`。
 *    原因：Taro H5 的 hash 路由每次跳回都会**新建页面实例**，浏览器不会保留
 *    滚动位置；本仓此前全仓 grep `scrollTop / scrollIntoView / scrollRestoration /
 *    savedScroll` 只命中 `AiAssistant` 的消息列表 —— 也就是说**页面级滚动位置
 *    从来没有被保存过**，用户每次返回都要重新滚一遍。
 *
 * ② 弹层打开时背景仍可滚动。
 *    实测：弹层打开后 `.taro_page` 的 `scrollTop` 由 0 → 200（滚轮从遮罩上滑过去，
 *    遮罩下的页面跟着动），用户以为弹层"漏了"。
 *
 * ═══ 设计约束（门禁 verify-dialog-ux.mjs 守着）═══
 *
 * · **纯工具**：只做 DOM 层面的事 —— 读/写 `scrollTop`、改 `style.overflow`、
 *   挂/摘 DOM 事件监听。**不碰** localStorage / sessionStorage / 网络，
 *   **不依赖 Taro 的 page API**（`Taro.getCurrentPages()` / `Taro.createSelectorQuery()`）。
 *   位置存哪儿由本模块自己用模块级 Map 管（进程内内存），不外泄、不持久化：
 *   持久化会牵出「多标签页 / 隐私模式 / 配额」一堆边界，收益却很小 ——
 *   需求只是「同一次会话内返回时别归零」。
 * · **不阻塞渲染**：恢复用 `requestAnimationFrame` 重试，**有硬性截止时间**，
 *   绝不无限等待；内容没到位就放弃（宁可位置没还原，也不能把首屏卡住）。
 * · **不与用户抢滚动**：用户在恢复完成前自己滚了 → 立刻放弃恢复，不把人拽回去。
 */

/** 页面滚动容器在 Taro H5 里的类名（见 @tarojs/router 的 style.js：`.taro_page` 才是滚动容器） */
const PAGE_CLASS = 'taro_page';

/** 恢复等待的默认上限（毫秒）。到期即放弃 —— 宁可位置没还原，也不许拖住渲染。 */
const DEFAULT_RESTORE_TIMEOUT_MS = 4000;

/**
 * 路由 → 稳定的页键。
 *
 * Taro H5 里同一个页面会得到好几种写法（hash `#/pages/a/index`、
 * `useDidShow` 给的 `pages/a/index`、带查询串的 `pages/a/index?x=1`），
 * 必须归一到同一个键，否则保存与恢复对不上号。
 */
export function routeToScrollKey(route: string): string {
  if (!route) return '';
  let s = String(route);
  const hashAt = s.indexOf('#');
  if (hashAt >= 0) s = s.slice(hashAt + 1);
  s = s.split('?')[0];
  s = s.replace(/^\/+/, '').replace(/\/+$/, '');
  return s;
}

/** 元素是否已经参与布局（没渲染出来 / 被隐藏的不算） */
function isRendered(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  return el.clientHeight > 0 && el.clientWidth > 0;
}

/**
 * 找某页的滚动容器。
 *
 * Taro H5 的页面容器是 `<div class="taro_page" id="页面路径">`（见 @tarojs/router
 * 的 `getPageContainer`：`document.querySelector('.taro_page#' + path)`），
 * 所以按 id 找最准；id 带查询串时退化为前缀匹配；再不行就取最后一个可见页面。
 */
export function findScrollContainer(key: string): HTMLElement | null {
  if (typeof document === 'undefined' || !key) return null;
  const direct = document.getElementById(key);
  if (direct instanceof HTMLElement && direct.classList.contains(PAGE_CLASS)) return direct;
  const all = Array.from(document.querySelectorAll<HTMLElement>(`.${PAGE_CLASS}`));
  const matched = all.find((el) => el.id === key || el.id.startsWith(`${key}?`));
  if (matched) return matched;
  const visible = all.filter(isRendered);
  return visible.length ? visible[visible.length - 1] : null;
}

/** 读某容器当前的滚动位置（元素不存在时返回 0） */
export function readScrollTop(el: HTMLElement | null | undefined): number {
  if (!el) return 0;
  const top = el.scrollTop;
  return Number.isFinite(top) && top > 0 ? top : 0;
}

/** 已保存的滚动位置（进程内内存，key = 页键） */
const savedPositions = new Map<string, number>();

/**
 * 记下某页的滚动位置。
 *
 * 0 也照实记：调用点是「导航发生前」读的实时位置，用户真的滚回顶部时 0 就是他的位置，
 * 抹掉会让他下次回来时莫名其妙停在半截。
 */
export function saveScrollPosition(key: string, top: number): void {
  if (!key) return;
  const value = Number(top);
  if (!Number.isFinite(value) || value < 0) return;
  savedPositions.set(key, value);
}

/**
 * 实时记录某页的滚动位置（返回解绑函数）。
 *
 * 为什么除了「导航前存一次」还要实时记：
 *   导航前那一次读的是 DOM 里的实时值，理论上一定准；但如果路由切换走的是
 *   「旧页元素已经被移除」的路径（例如 hash 直接改地址栏），就读不到了。
 *   实时记一份兜底，保证「离开时元素已不存在」也不丢位置。
 */
export function watchScrollPosition(key: string, el: HTMLElement | null | undefined): () => void {
  if (!key || !el || typeof el.addEventListener !== 'function') return () => {};
  const onScroll = () => saveScrollPosition(key, readScrollTop(el));
  el.addEventListener('scroll', onScroll, { passive: true });
  return () => el.removeEventListener('scroll', onScroll);
}

/** 读已保存的位置（不消费） */
export function peekScrollPosition(key: string): number | null {
  if (!key) return null;
  const v = savedPositions.get(key);
  return typeof v === 'number' ? v : null;
}

/** 读已保存的位置并清掉（一次性使用） */
export function consumeScrollPosition(key: string): number | null {
  const v = peekScrollPosition(key);
  if (v !== null) savedPositions.delete(key);
  return v;
}

/** 清掉某页已保存的位置 */
export function clearScrollPosition(key: string): void {
  savedPositions.delete(key);
}

export interface RestoreOptions {
  /** 最长等待多少毫秒（默认 4000）。到期即放弃，不阻塞渲染。 */
  timeoutMs?: number;
  /** 位置真的还原了才回调（用于日志/调试） */
  onRestored?: (top: number) => void;
}

/**
 * 把某页的滚动位置还原回去。
 *
 * ★ 关键：**必须在内容渲染完成之后**才设 `scrollTop`。
 *   热点页 `scrollHeight = 129869`，数据是异步到的；内容没到位时
 *   `scrollTop = 2000` 会被浏览器夹到当前最大可滚动距离（几乎是 0），
 *   等于白设。所以这里用 rAF 重试，直到 `scrollHeight - clientHeight >= 目标值`。
 *
 * ★ 也不会把人从手动滚动里拽回来：用户一旦自己滚了（wheel / touchstart），
 *   立刻放弃恢复。
 *
 * 返回「取消」函数（组件卸载 / 路由再变时调用）。
 */
export function restoreScrollPosition(key: string, options: RestoreOptions = {}): () => void {
  const target = peekScrollPosition(key);
  if (!key || target === null || target <= 0) return () => {};

  const timeoutMs = options.timeoutMs ?? DEFAULT_RESTORE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  let rafId = 0;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let watched: HTMLElement | null = null;

  const stop = () => {
    stopped = true;
    if (rafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      clearTimeout(timerId);
      timerId = null;
    }
  };

  /** 用户自己动手了 → 别再抢 */
  const onUserScrollIntent = () => stop();

  const detachWatch = () => {
    if (!watched) return;
    watched.removeEventListener('wheel', onUserScrollIntent);
    watched.removeEventListener('touchstart', onUserScrollIntent);
    watched = null;
  };

  const attempt = () => {
    if (stopped) return;
    const el = findScrollContainer(key);
    if (isRendered(el)) {
      if (watched !== el) {
        detachWatch();
        watched = el;
        el.addEventListener('wheel', onUserScrollIntent, { passive: true });
        el.addEventListener('touchstart', onUserScrollIntent, { passive: true });
      }
      const max = el.scrollHeight - el.clientHeight;
      if (max >= target - 1) {
        el.scrollTop = target;
        stop();
        detachWatch();
        if (options.onRestored) options.onRestored(target);
        return;
      }
    }
    if (Date.now() >= deadline) {
      // 内容到得太慢（弱网 / 接口挂了）→ 放弃，别把首屏拖住
      stop();
      detachWatch();
      return;
    }
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(attempt);
    } else {
      timerId = setTimeout(attempt, 60);
    }
  };

  attempt();
  return () => {
    stop();
    detachWatch();
  };
}

/* ================================================================== */
/* 背景滚动锁                                                          */
/* ================================================================== */

/** 当前锁的层数（多个弹层叠加时，只有全部关掉才解锁） */
let lockDepth = 0;

/** 加锁时每个容器被改掉的原始内联样式（解锁时逐字还原） */
let lockedStyles: Array<{ el: HTMLElement; overflow: string; overscroll: string; top: number }> = [];

function applyScrollLock(): void {
  if (typeof document === 'undefined') return;
  const els = Array.from(document.querySelectorAll<HTMLElement>(`.${PAGE_CLASS}`));
  lockedStyles = els.map((el) => {
    const snapshot = {
      el,
      overflow: el.style.overflow,
      overscroll: el.style.overscrollBehavior,
      top: el.scrollTop
    };
    // overflow:hidden —— 页面容器自己不再能被用户滚动（滚轮 / 触摸都停）。
    // overscroll-behavior:contain —— 断掉滚动链，滚到边界不再带动外层。
    el.style.overflow = 'hidden';
    el.style.overscrollBehavior = 'contain';
    // 少数浏览器在 overflow 变化时会把 scrollTop 归零 → 立刻补回去，
    // 否则「弹层打开时页面突然跳回顶部」比不锁还糟。
    if (el.scrollTop !== snapshot.top) el.scrollTop = snapshot.top;
    return snapshot;
  });
}

function releaseScrollLock(): void {
  lockedStyles.forEach((item) => {
    item.el.style.overflow = item.overflow;
    item.el.style.overscrollBehavior = item.overscroll;
    if (item.el.scrollTop !== item.top) item.el.scrollTop = item.top;
  });
  lockedStyles = [];
}

/**
 * 锁住背景滚动（弹层打开时调用），返回「解锁」函数。
 *
 * 可重入：多个弹层同时打开时每层各拿一个解锁函数，全部解锁后才真正恢复，
 * 不会出现「关掉上层就把下层的锁也解了」。
 *
 * 用法（React）：
 *   useEffect(() => {
 *     if (!visible) return;
 *     return lockBackgroundScroll();
 *   }, [visible]);
 */
export function lockBackgroundScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  lockDepth += 1;
  if (lockDepth === 1) applyScrollLock();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockDepth = Math.max(0, lockDepth - 1);
    if (lockDepth === 0) releaseScrollLock();
  };
}
