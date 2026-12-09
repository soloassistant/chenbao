/**
 * 图书库书目读取层（接入预留，2026-12-09）。
 *
 * ## 现在是什么
 * 只有类型与函数签名；实现一律返回空（`[]` / `null`），页面因此显示空态。
 * ⛔ 这里不调用任何尚不存在的接口，也不内置书目副本 —— 不拿示例数据冒充馆藏。
 *
 * ## 以后从哪接
 * 数据源：图书库独立站点（`BOOK_LIBRARY_SITE_ORIGIN`）
 *   · 目录：`GET {origin}/data/catalog.json`
 *     顶层 `{ count, byClass, byLang, bySource, books[] }`；
 *   · 详情：目录里没有独立详情文档，详情字段就在 `books[]` 的同一条记录上
 *     （站点详情是本地弹层，没有可深链的 per-book URL；要做深链得先给站点加路由）。
 *
 * ## 字段对齐（`catalog.books[]` → 本文件的类型）
 *   id                 → id
 *   title              → title
 *   authors[]          → authors（站点是数组；空数组表示佚名，不要补作者）
 *   clc                → category 的类号部分（CLC 一级类号 A–Z；类名在站点 js/clc.js 的 CLC_CLASSES）
 *   callNo             → callNumber（站点按「分类号/著者号-语种码」生成，不冒充官方编目）
 *   readMode           → availability：'local' → 'inSite'；'source' → 'source'
 *   sourceHttpStatus   → 非 200、或 sourceUrl 为空 → 'unavailable'
 *   sourceUrl          → sourceUrl（第三方公版源书页；站内书为空串）
 *   sourceName         → sourceName（古登堡 / 维基文库 / 标准电子书 / 本站）
 *   year / lang / chapterCount / chars → 详情字段
 *
 * ## 实现时的行为约束
 * 只读、不写；读取失败要抛错让页面显示失败态，**不要**静默返回空数组冒充「没有书」。
 * 1334 条的目录包体积不小，列表页应对 catalog 做一次会话内缓存，别每屏重拉。
 */
import { BOOK_LIBRARY_SITE_ORIGIN } from '@/config/bookLibrary';

/**
 * 可获得状态。
 *   inSite      站内可读（正文随图书库站点发布）
 *   source      只在来源站读（点开新窗口到第三方公版源书页）
 *   unavailable 来源页核验不通过 / 没有可用链接
 */
export type BookAvailability = 'inSite' | 'source' | 'unavailable';

/** 书目列表项：书单与目录页只需要这些字段 */
export interface BookListItem {
  /** 站点 books[].id，如 `bk-pg-56383` */
  id: string;
  title: string;
  /** 作者数组；空数组 = 佚名 */
  authors: string[];
  /** 分类：类号 + 类名，如 `I · 文学` */
  category: string;
  /** 索书号，如 `A/A013-EN` */
  callNumber: string;
  availability: BookAvailability;
  /** 来源站书页；站内书为空串 */
  sourceUrl: string;
}

/** 书目详情：在列表项之上补来源与正文规模 */
export interface BookDetail extends BookListItem {
  /** 来源站名称；站内书为「本站」 */
  sourceName: string;
  /** 出版 / 成书年；未知为 null（站点 year 字段可为 null） */
  year: number | null;
  /** 站点语言码：`ZH` / `EN` */
  language: string;
  /** 章数；外链书为 0（正文不在图书库站点） */
  chapterCount: number;
  /** 字数；外链书为 0 */
  charCount: number;
}

/** 目录 JSON 地址（预留：实现时从这里取） */
export const BOOK_LIBRARY_CATALOG_URL = `${BOOK_LIBRARY_SITE_ORIGIN}/data/catalog.json`;

/**
 * 读取书目列表。
 * 预留实现：返回空数组。接入时在这里 fetch `BOOK_LIBRARY_CATALOG_URL` 并按文件头映射字段。
 */
export async function listBooks(): Promise<BookListItem[]> {
  return [];
}

/**
 * 读取单本书目详情。
 * 预留实现：返回 null。接入时从同一份 catalog 的 `books[]` 里按 id 取（没有独立详情文档）。
 */
export async function getBookDetail(_id: string): Promise<BookDetail | null> {
  return null;
}
