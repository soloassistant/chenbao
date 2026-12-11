/**
 * 收件箱入口与未读数 —— **全站唯一实现**（2026-12-10）。
 *
 * 为什么单独抽一个模块：这次要给收件箱加**两个**新入口
 *   ① 晨报首屏页头（<748px 没有左栏/左栏只剩图标，页头是首屏唯一能放的地方）
 *   ② 桌面左栏 `components/DesktopNav` 的「收件箱」项 + 晨报页自绘左栏的同名项
 * 三处显示同一件事，就必须取同一个数、写同一段跳转 —— 各自算一遍必然漂移
 * （本仓已经吃过两套导航列表各自漂移的亏，见 DesktopNav 头注释）。
 *
 * 口径（唯一，不另算一套）：徽标 = 收件箱「待整理」条数，即收件箱页 `drafts` 的
 * 条数镜像，与收件箱页右栏「待整理」是同一个量，不是按日期/未点开之类新发明的口径。
 * 写入方只有一处：`pages/inbox/index.tsx` 里 `setDrafts` 的镜像 effect。
 *
 * ── 落在哪一层存储：**会话级**（2026-12-10 决策，§9 的结论）─────────────────
 * 结论：**H5 用 sessionStorage，不用 localStorage**。
 * 理由（按重要性）：
 *  ① 基线里收件箱的 drafts **只在组件 state**，刷新即丢。若计数写进 localStorage，
 *     刷新后徽标还挂着「3」而收件箱是空的 —— 那正是本项目明令禁止的「假未读 / 编一个 2」
 *     （见 DesktopNav 头注释的既有纪律）。
 *     sessionStorage 的生命周期（本标签页、本次会话）与 drafts 同类：刷新后一起归零，
 *     导航到别的页时两者都还在 —— 恰好是徽标需要的那段存活期。
 *  ② 并行分支 `3c3338e` 把收件箱草稿/历史落到 sessionStorage（**不在本基线**）。
 *     计数若用 localStorage，合进来之后就会出现「数字在、草稿没了」的假未读。
 * 代价（如实登记）：换浏览器标签页看不到徽标（另一个标签页里也没有 drafts，不算失真）；
 *   小程序没有会话级存储 API ⇒ 退回 `Taro.setStorageSync`（持久），冷启动后到下次进
 *   收件箱之前可能多挂一个数字 —— 这是平台能力差异，不是口径分叉。
 *
 * 诚实边界：0 ⇒ 调用方**不渲染徽标节点**（不是隐藏）。绝不为了"看起来像设计稿"编数字。
 */
import { useEffect, useState } from 'react';
import Taro from '@tarojs/taro';

/** 收件箱「待整理」计数的持久化键（收件箱页 drafts 的镜像） */
export const INBOX_PENDING_KEY = 'inbox-pending';

/** 收件箱路由（非 tabBar 页 ⇒ 只能 navigateTo，switchTab 会直接抛错） */
export const INBOX_URL = '/pages/inbox/index';

/**
 * 会话级存储：H5 走 window.sessionStorage（与 drafts 同寿命）；
 * 小程序无此 API ⇒ 返回 null，调用方退回 Taro 存储。
 */
function session(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.sessionStorage || null;
  } catch {
    // 隐私模式/被策略禁用时访问 sessionStorage 会抛
    return null;
  }
}

/**
 * 读未读数。键缺失 / 非数字 / ≤0 一律 0（0 时调用方不渲染徽标）。
 * 上限 999：脏数据（比如被别的键塞了 1e9）不该把徽标撑成一串数字把页头挤爆。
 */
export function readInboxPending(): number {
  try {
    const store = session();
    const raw = store ? store.getItem(INBOX_PENDING_KEY) : Taro.getStorageSync(INBOX_PENDING_KEY);
    if (raw === '' || raw === null || raw === undefined) return 0;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.floor(n), 999);
  } catch (err) {
    console.warn('[inboxEntry] 读未读数失败:', err);
    return 0;
  }
}

/**
 * 写未读数 —— 唯一调用方是 `pages/inbox/index.tsx` 的 drafts 镜像 effect。
 * 传入非法值时按 0 处理（宁可徽标消失，也不要挂个 NaN）。
 */
export function publishInboxPending(count: number): void {
  const n = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 999) : 0;
  try {
    const store = session();
    if (store) store.setItem(INBOX_PENDING_KEY, String(n));
    else Taro.setStorageSync(INBOX_PENDING_KEY, n);
  } catch (err) {
    console.warn('[inboxEntry] 写未读数失败:', err);
  }
}

/** 徽标文案：>99 收成「99+」，否则原样数字（调用方保证只在本值 >0 时渲染） */
export function formatInboxBadge(n: number): string {
  return n > 99 ? '99+' : String(n);
}

/**
 * 组件用的未读数：挂载即读，并在「回到本页 / 另一处入口改了值」时重读。
 * ⚠️ 不用 `Taro.useDidShow`：本模块同时被 `components/DesktopNav` 用，
 * 那是个外壳组件，不保证在 Taro 页面生命周期里。
 * ⚠️ `storage` 事件对 sessionStorage **不会跨标签页触发**（规范如此），
 * 真正兜住「从收件箱返回晨报」的是 hashchange / popstate —— 实测 Taro H5 的
 * navigateBack 走 `history.go(-delta)`，两者都会发。
 */
export function useInboxPending(): number {
  const [pending, setPending] = useState(readInboxPending);

  useEffect(() => {
    const sync = () => setPending(readInboxPending());
    sync(); // 首帧到挂载之间可能已经变了（导航回来）
    if (typeof window === 'undefined') return;
    window.addEventListener('storage', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('popstate', sync);
    };
  }, []);

  return pending;
}

/** 一步到收件箱。`source` 只进日志，便于排查"点了没反应"是哪一处入口。 */
export function goInbox(source: string): void {
  Taro.navigateTo({ url: INBOX_URL }).catch((err) => {
    console.error(`[inboxEntry] 跳转收件箱失败（${source}）:`, err);
  });
}
