/**
 * 图书库接入预留（2026-12-09）。
 *
 * 现状：图书库跑在独立站点（BOOK_LIBRARY_SITE_ORIGIN，1334 本），主站这边
 * 先留接入点，不迁数据、不做正文阅读。数据层见 src/services/bookLibrary.ts。
 *
 * 开关用途：BOOK_LIBRARY_ENTRY_ENABLED 只控制「我的」页是否渲染图书库入口。
 *   · false（默认）—— 线上打开看不到入口；
 *   · true          —— 入口出现，点击进入 BOOK_LIBRARY_ROUTE。
 *
 * 路由本身**始终注册**（见 src/app.config.ts），开关不隐藏路由，只隐藏入口：
 * 直接带 hash 打开仍然能进页面，便于接入前检查与回归。
 */
export const BOOK_LIBRARY_ENTRY_ENABLED = false;

/** 图书库页路由（app.config.ts 注册；非 tabBar，navigateTo 进入） */
export const BOOK_LIBRARY_ROUTE = '/pages/bookLibrary/index';

/** 图书库来源站（数据源；字段对齐说明见 src/services/bookLibrary.ts 文件头） */
export const BOOK_LIBRARY_SITE_ORIGIN = 'https://r461njhsvi3cd.space.mcode.cn';
