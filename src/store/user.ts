import { create } from 'zustand';
import Taro from '@tarojs/taro';
import { apiLogin, apiGetUsage, apiUpdateSettings } from '../services/api';
import type { UserProfile, Usage } from '../types';

interface UserState {
  profile: UserProfile | null;
  usage: Usage | null;
  loading: boolean;
  /** 2026-12-07 B2：档案读取失败（≠ 未登录）。页面据此显示「加载失败 + 重试」而不是逐项 fallback。 */
  initError: boolean;
  init: () => Promise<void>;
  refreshUsage: () => Promise<void>;
  saveSettings: (payload: Partial<Pick<UserProfile, 'nickname' | 'briefingTime' | 'preferences'>>) => Promise<void>;
}

export const useUserStore = create<UserState>((set, get) => ({
  profile: null,
  usage: null,
  loading: false,
  initError: false,

  init: async () => {
    if (get().loading) return;
    set({ loading: true, initError: false });
    try {
      const [profile, usage] = await Promise.all([apiLogin(), apiGetUsage()]);
      set({ profile, usage });
      console.info('[UserStore] init done', { nickname: profile.nickname });
    } catch (err) {
      // 未登录是**正常状态**，不是初始化失败：门禁会把用户送去登录页。
      // 2026-12-01 实测：登录页控制台因此每刷一次就报一条 error，误导排查。
      const msg = String((err as { message?: string })?.message || err);
      if (msg.includes('no-cloud-session')) {
        set({ profile: null, usage: null });
        return;
      }
      console.error('[UserStore] init failed:', err);
      // 2026-12-07 B2：把失败显式存下来 —— 「我的」页不能把 null 当成免费版/未设置昵称
      set({ initError: true });
      Taro.showToast({ title: '初始化失败，请下拉重试', icon: 'none' });
    } finally {
      set({ loading: false });
    }
  },

  refreshUsage: async () => {
    try {
      const usage = await apiGetUsage();
      set({ usage });
    } catch (err) {
      const msg = String((err as { message?: string })?.message || err);
      if (!msg.includes('no-cloud-session')) console.error('[UserStore] refreshUsage failed:', err);
    }
  },

  saveSettings: async (payload) => {
    try {
      const profile = await apiUpdateSettings(payload);
      set({ profile });
      Taro.showToast({ title: '已保存', icon: 'success' });
    } catch (err) {
      console.error('[UserStore] saveSettings failed:', err);
      Taro.showToast({ title: '保存失败', icon: 'none' });
    }
  }
}));
