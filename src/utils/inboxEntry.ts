/**
 * 收件箱入口与未读数 —— **全站唯一实现**（2026-12-10）。
 *
 * 为什么单独抽一个模块：这次要给收件箱加**两个**新入口
 *   ① 晨报首屏页头（<1200px 没有桌面左栏，页头是首屏唯一能放的地方）
 *   ② 全站桌面左栏 `components/DesktopNav` 的「收件箱」项 + 晨报页自绘左栏的同名项
 * 三处显示同一件事，就必须取同一个数、写同一段跳转 —— 各自算一遍必然漂移
 * （本仓已经吃过两套导航列表各自漂移的亏，见 DesktopNav 头注释）。
 *
 * 口径（唯一，不另算一套）：徽标 = 收件箱「待整理」条数，即收件箱页 `drafts` 的
 * 持久化计数，键 `inbox-pending`。它和收件箱页右栏「待整理」是同一个量
 * （`pages/inbox` 的 `drafts.length`），不是按日期/未点开之类新发明的口径。
 *
 * 诚实边界（2026-12-10 实测的仓库现状）：
 * 基线 `263abe8` 上收件箱的 drafts/history **只存在组件 state 里，一个键都不落盘**
 * （全文件无 getStorageSync/setStorageSync；`3c3338e` 的 sessionStorage 落盘不在本基线）。
 * 所以本模块是**读侧**：键不存在 ⇒ 0 ⇒ 不画徽标（本项目纪律：没有真实数字就不显示，
 * 绝不为了"看起来像设计稿"编一个 2）。
 * 写侧是一个 3 行调用：收件箱页在 `setDrafts` 的同一个 effect 里调
 * `publishInboxPending(next.length)` 即可点亮。本任务边界明写「不改收件箱页本身」，
 * 故写侧未接，已在交付说明里单列。
 */
import { useEffect, useState } from 'react';
import Taro from '@tarojs/taro';

/** 收件箱「待整理」计数的持久化键（收件箱页 drafts 的镜像） */
export const INBOX_PENDING_KEY = 'inbox-pending';

/** 收件箱路由（非 tabBar 页 ⇒ 只能 navigateTo，switchTab 会直接抛错） */
export const INBOX_URL = '/pages/inbox/index';

/**
 * 读未读数。键缺失 / 非数字 / ≤0 一律 0（0 时调用方不渲染徽标）。
 * 上限 999：脏数据（比如被别的键塞了 1e9）不该把徽标撑成一串数字把页头挤爆。
 */
export function readInboxPending(): number {
  try {
    const raw = Taro.getStorageSync(INBOX_PENDING_KEY);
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
 * 写未读数 —— **给收件箱页接线用**（本任务不改该页，故当前无调用方）。
 * 传入非法值时按 0 处理（宁可徽标消失，也不要挂个 NaN）。
 */
export function publishInboxPending(count: number): void {
  const n = Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 999) : 0;
  try {
    Taro.setStorageSync(INBOX_PENDING_KEY, n);
  } catch (err) {
    console.warn('[inboxEntry] 写未读数失败:', err);
  }
}

/** 徽标文案：>99 收成「99+」，否则原样数字（调用方保证只在本值 >0 时渲染） */
export function formatInboxBadge(n: number): string {
  return n > 99 ? '99+' : String(n);
}

/**
 * 组件用的未读数：挂载即读，并在「回到本页 / 其它标签页改了值」时重读。
 * ⚠️ 不用 `Taro.useDidShow`：本模块同时被 `components/DesktopNav` 用，
 * 那是个外壳组件，不保证在 Taro 页面生命周期里。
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
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('hashchange', sync);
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
