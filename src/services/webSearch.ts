/**
 * H5 端「全网检索」的取数层（2026-12-10）。
 *
 * 传输事实（实测，不是推断）：
 *   · 生产 H5 是**纯静态托管**：`/api/*` 404（WorkBuddy），平台 SDK 只暴露
 *     auth / database / storage / llm 四个服务端模块，没有「函数/路由」能力；
 *     `/.cloud/llm` 的入参只有 model/messages/stream/…，**没有检索参数**；
 *     应用数据库里也没有 webSearch 这个 PG 函数（线上 PGRST202）。
 *   · ⇒ 服务端代取外部内容这条路在平台上不存在。H5 只能**直连**公开源。
 *   · 下列站点自己开放了 WP REST 搜索接口并返回 CORS 头（逐个实测，见
 *     cloudfunctions/webSearch/news-search.js 的源清单注释），不需要 key、不需要代理。
 *
 * 解析**不在这里**：归一化（wash / normalizeList）与源字段映射都在
 * cloudfunctions/webSearch/ 里，H5 与云函数共用同一份实现，本文件只做
 * 「注入 fetch + 映射成 HotspotNews」。
 *
 * 失败语义：ok=false 只代表**没有一个源成功**；ok=true + items=[] 是「真的没搜到」。
 * 调用方必须分开处理，不得把异常吞成空数组。
 */
import type { HotspotNews } from '@/types';
// 纯 JS 共享模块（与云函数同一份实现，位于 cloudfunctions/ 以满足云函数打包约束）：
// 只借用它的「源字段映射 + 归一化」，本文件不重复实现任何解析。
import { searchNews as searchPublicNews } from '../../cloudfunctions/webSearch/news-search.js';

/** 单源超时：与云端同口径（实测最慢中文源 4.2s，8s 留余量） */
const TIMEOUT_MS = 8000;
/** 每源条数 / 合并后总条数 */
const PER_SOURCE = 6;
const TOTAL_LIMIT = 24;

export interface WebSearchSourceStatus {
  id: string;
  name: string;
  ok: boolean;
  reason: string;
  ms: number;
  count: number;
}

export interface WebSearchResult {
  /** false = 全部源失败（网络/CORS/被挡），调用方应显示**可重试的失败态** */
  ok: boolean;
  items: HotspotNews[];
  sources: WebSearchSourceStatus[];
}

interface RawSearchItem {
  id?: string;
  title?: string;
  url?: string;
  desc?: string;
  publishedAt?: string;
  source?: string;
  tag?: string;
}

interface RawSearchResult {
  ok?: boolean;
  items?: RawSearchItem[];
  sources?: WebSearchSourceStatus[];
  okCount?: number;
  failCount?: number;
}

/** 浏览器直连公开源：简单 GET（只带 Accept，不触发预检），不携带任何凭据。 */
function fetchTextH5(url: string, opts?: { timeoutMs?: number; accept?: string }): Promise<string> {
  const timeoutMs = opts && opts.timeoutMs ? opts.timeoutMs : TIMEOUT_MS;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => {
    if (ctrl) ctrl.abort();
  }, timeoutMs);
  return fetch(url, {
    method: 'GET',
    // 跨域公开内容：不带 cookie / 身份，避免把用户凭据发给第三方
    credentials: 'omit',
    headers: { Accept: (opts && opts.accept) || 'application/json' },
    signal: ctrl ? ctrl.signal : undefined
  })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return res.text();
    })
    .finally(() => clearTimeout(timer));
}

/** 中间条目 → 页面用的 HotspotNews；id 稳定（源 id + 文章 id），无时间就不伪造。 */
function toHotspotNews(it: RawSearchItem, index: number): HotspotNews {
  return {
    id: it.id ? `web-${it.id}` : `web-${index}-${String(it.url || it.title || '')}`,
    title: String(it.title || ''),
    summary: String(it.desc || ''),
    source: String(it.source || ''),
    url: it.url || undefined,
    tags: it.tag ? [it.tag] : [],
    createTime: it.publishedAt || ''
  };
}

/** H5「全网检索」：并发搜索公开资讯源，返回三态所需的形状（失败 / 空 / 有结果）。 */
export async function searchWebNews(keyword: string): Promise<WebSearchResult> {
  const res = (await searchPublicNews({
    keyword,
    fetchText: fetchTextH5,
    perSource: PER_SOURCE,
    timeoutMs: TIMEOUT_MS,
    limit: TOTAL_LIMIT
  })) as RawSearchResult;

  const items = Array.isArray(res.items) ? res.items.map(toHotspotNews).filter((it) => !!it.title) : [];
  return {
    ok: res.ok === true,
    items,
    sources: Array.isArray(res.sources) ? res.sources : []
  };
}
