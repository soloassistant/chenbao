/**
 * 历史价跳转入口（P-01 · 比价，2026-12-03）。
 *
 * ⚠️ 为什么是「跳转」而不是「抓取」：
 *   京东/淘宝/拼多多不给个人主体发 API key；慢慢买等第三方比价站的历史价接口
 *   又带反爬（Authorization + 动态 token + Cookie），抓它 = 违反对方 ToS、接口随改版即失效、
 *   且它是直接竞品。本仓 PRD 也明确「商品历史价打不过专业比价站，不正面竞争」。
 *   ⇒ 合规做法：把商品链接**跳转到慢慢买**的历史价查询页，让用户在那看曲线。
 *   这与「省心买」的外链跳转同一范式（src/utils/externalLink.ts）。
 *
 * URL 格式取自慢慢买自己的查询页 JS（tool.manmanbuy.com/history.aspx）：
 *   if (skey && skey.indexOf('http') > -1)
 *     location.href = '//tool.manmanbuy.com/HistoryLowest.aspx?url=' + encodeURIComponent(skey);
 * 即 HistoryLowest.aspx?url=<encodeURIComponent(商品链接)>。
 */
import { isSafeExternalUrl } from './externalLink';

/** 慢慢买历史价查询页（商品链接经 ?url= 传入） */
export const MMB_HISTORY_BASE = 'https://tool.manmanbuy.com/HistoryLowest.aspx';

/**
 * 构造「查历史价」跳转地址。
 * @param productLink 商品页链接（用户粘贴）
 * @returns 可安全打开的慢慢买历史价查询地址；**非 http(s) 商品链接一律返回 null**
 *   （历史价必须锚定具体商品页，纯商品名查不了 —— 前端据此禁用入口并如实提示，不假装能查）。
 */
export function manmanbuyHistoryUrl(productLink: string): string | null {
  const link = String(productLink || '').trim();
  // 只接受绝对 http(s) 商品链接：isSafeExternalUrl 会放行站内绝对路径，但历史价查询
  // 锚定的是**站外的具体商品页**，站内路径没有意义，这里额外要求绝对地址。
  if (!/^https?:\/\//i.test(link) || !isSafeExternalUrl(link)) return null;
  return `${MMB_HISTORY_BASE}?url=${encodeURIComponent(link)}`;
}
