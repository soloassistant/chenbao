import Taro from '@tarojs/taro';

/** 搜索结果定位参数：只走 URL query（focus/focusDate/from/q/scroll），不落全局变量。 */
export interface SearchFocus {
  id: string;
  date: string;
  fromSearch: boolean;
  keyword: string;
  scroll: number;
}

const safeDecode = (v: string): string => {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
};
export function readSearchFocus(params?: Record<string, string | undefined>): SearchFocus {
  return {
    id: params?.focus ? safeDecode(String(params.focus)) : '',
    date: params?.focusDate ? safeDecode(String(params.focusDate)) : '',
    fromSearch: params?.from === 'search',
    keyword: params?.q ? safeDecode(String(params.q)) : '',
    scroll: Math.max(0, Number(params?.scroll) || 0)
  };
}
/** 目标页 URL：定位参数 + 返回搜索所需的上下文（q / scroll）。 */
export function buildSearchFocusUrl(
  route: string,
  focusId: string,
  keyword: string,
  scrollTop = 0,
  extra?: Record<string, string>
): string {
  const q = [`focus=${encodeURIComponent(focusId)}`, 'from=search'];
  const kw = keyword.trim();
  if (kw) q.push(`q=${encodeURIComponent(kw)}`);
  if (scrollTop > 0) q.push(`scroll=${Math.round(scrollTop)}`);
  Object.entries(extra || {}).forEach(([k, v]) => {
    if (v) q.push(`${k}=${encodeURIComponent(v)}`);
  });
  return `${route}?${q.join('&')}`;
}
/** DOM id 只保留安全字符，避免选择器语法错误。 */
export function focusDomId(id: string): string {
  return `focus-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}
/** 定位后 ~2s 内的高亮外观，由调用方按时清空。 */
export const focusHighlightStyle = {
  outline: '2px solid var(--brand-strong, #C7371A)',
  outlineOffset: '2px',
  backgroundColor: 'var(--brand-soft, #FFF0E8)'
};
export function scrollToFocus(id: string): void {
  Taro.pageScrollTo({ selector: `#${focusDomId(id)}`, duration: 260 }).catch(() => {
    /* 条目可能已刷新移除：滚动失败不阻塞页面，空态由调用方提示 */
  });
}
/** 有栈就回栈（保留已挂载的搜索页），否则带 q/scroll 重开搜索页。 */
export function backToSearch(focus: SearchFocus): void {
  if (!focus.fromSearch) return;
  const q: string[] = [];
  if (focus.keyword) q.push(`q=${encodeURIComponent(focus.keyword)}`);
  if (focus.scroll > 0) q.push(`scroll=${Math.round(focus.scroll)}`);
  const url = `/pages/search/index${q.length ? `?${q.join('&')}` : ''}`;
  if (Taro.getCurrentPages().length > 1) {
    Taro.navigateBack().catch(() => {
      Taro.reLaunch({ url });
    });
    return;
  }
  Taro.reLaunch({ url });
}
