/**
 * 打开「晨报课堂」的唯一入口（2026-11-27）。
 *
 * 为什么收口成一个模块：学习页、题库页、答题页、模考结果页**四处**都有「去课堂」的 CTA，
 * 各自实现一遍 ⇒ 改一处漏三处（这正是本轮把外部灵犀课堂换成自有时最容易漏的地方）。
 *
 * 形态：H5 端是**同源子页**（/classroom/index.html，构建期由 Taro 的 copy 配置带进 dist/）
 * ⇒ 整页跳转（不是 SPA 路由，否则会被 Taro 路由接管）。
 * 小程序端没有耐久地址（本仓不发布独立站点）⇒ **如实说不可用**，不给会失效的链接。
 */
import { CLASSROOM_AVAILABLE, CLASSROOM_ENTRY_URL } from '@/config/partners';

export type ClassroomOpenResult =
  /** 已跳转（同源子页） */
  | 'opened'
  /** 本端不支持（小程序端） */
  | 'unsupported'
  /** 打不开 */
  | 'failed';

/** 打开晨报课堂；返回结果让调用方决定给什么反馈 */
export function openClassroom(): ClassroomOpenResult {
  if (!CLASSROOM_AVAILABLE || !CLASSROOM_ENTRY_URL) return 'unsupported';
  if (typeof window !== 'undefined' && window.location) {
    try {
      window.location.assign(CLASSROOM_ENTRY_URL);
      return 'opened';
    } catch (err) {
      console.warn('[openClassroom] navigate failed:', err);
      return 'failed';
    }
  }
  return 'failed';
}
