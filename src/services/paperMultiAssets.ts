/**
 * paperMultiAssets —— **多体系**站内真题副本的寻址层（纯函数，零 I/O）。
 *
 * ## 为什么单独一层（不并进 `paperAssets.ts` 的登记表）
 *
 * 站里已有两套副本登记，各管各的 key 命名空间：
 *
 *   · `src/data/paperBuiltin.json`     —— **CAIE** 官方原件（97 份），
 *     key = `<code>_<season><yy>_<role>_<component>`（如 `0500_s24_qp_11`）；
 *   · `src/data/paperBuiltinMulti.json` —— **多体系**原件（Edexcel / AQA / AP / IB / 高考），
 *     key = `<board>_<subjectId>_<unit>_<y><m>_<role>`（如 `edexcel_maths_D1_2606_qp`）。
 *
 * 多体系的索引直链**不能**套 CAIE 的 key 形态（那些板没有 CAIE 科目码，硬套会造出假卷号），
 * 且**同一份源 URL 未必能解析出 key**（高考的索引 URL 是 HTML 页、IB 的 PDF 直链在页面里且每次都变），
 * ⇒ 多体系一律**按源 URL 精确登记**（`bySourceUrl`），不猜、不解析。
 *
 * ## 两种原件形态
 *
 *   · `kind = 'pdf'`    —— PDF 原件（Edexcel / AQA / AP / IB）⇒ 一个文件；
 *   · `kind = 'image'`  —— **题面长图**（高考，实测每个卷 4~7 张 PNG）⇒ 一组文件。
 *
 * 高考为什么不是 PDF：索引里的「卷」是 eol.cn 的 HTML 页，正文挂的是整卷拼图
 * （实测 `.../e_images/gk/2023/2023st/qgy/yuwen01.png` 612 794 B）⇒ 原件即图片。
 *
 * ## 口径（fail-closed）
 *
 *   · 登记里没有这条源 URL ⇒ **返回空**（调用方必须如实说「站内暂无副本」，不许外跳）；
 *   · `kind=image` 的副本**没有单一文件**⇒ 不能假装能下载一个 PDF ⇒ 返回空；
 *   · 端差异与 CAIE 那套一致：H5 用相对同源地址，小程序用绝对地址。
 */
import multiRegistry from '@/data/paperBuiltinMulti.json';

export interface MultiPaperPage {
  /** 第几页（1 起） */
  page: number;
  /** 站内相对路径 */
  file: string;
  bytes: number;
  sha256: string;
  /** 源图直链（可审计） */
  sourceUrl: string;
}

export interface MultiPaperAsset {
  key: string;
  role: 'qp' | 'ms';
  kind: 'pdf' | 'image';
  board: string;
  subjectId: string;
  /** PDF 原件：站内相对路径；图片型：空（是一组图） */
  path: string;
  bytes: number;
  sha256?: string;
  sourceHost: string;
  /** 字节实际来自哪（PDF 直链 / 页面地址）——可审计 */
  sourceUrl: string;
  /** 查找键：索引（`papers.json`）里的那条 URL —— 客户端手里只有它 */
  indexUrl: string;
  /** 图片型：逐页清单（有序） */
  pages?: MultiPaperPage[];
}

interface MultiItem {
  key: string;
  role: 'qp' | 'ms';
  kind: 'pdf' | 'image';
  board: string;
  subjectId: string;
  path: string;
  bytes: number;
  sha256?: string;
  sourceHost: string;
  sourceUrl: string;
  indexUrl: string;
  pages?: MultiPaperPage[];
}

const ITEMS = ((multiRegistry as { items?: MultiItem[] }).items || []);

/**
 * **索引 URL** → 副本登记。
 *
 * ⚠️ 查找键必须是**索引 URL**（`papers.json` 里那条 session 的 qp/ms 直链），
 * 不能用「字节实际来自哪」那个 URL：IB 的 PDF 直链（`free.pastpaperprep.com/papers/v1/<hash>.pdf`）
 * 每次抓取都会变，而客户端手里只有索引 URL ⇒ 用它当键才寻址得到。
 *
 * 同一份索引 URL 可能对应多份登记（实测：高考某些卷的 qp 与 ms 指向同一页面）。
 */
const BY_INDEX_URL = new Map<string, MultiItem[]>();
for (const it of ITEMS) {
  const key = it.indexUrl || it.sourceUrl;
  const list = BY_INDEX_URL.get(key) || [];
  list.push(it);
  BY_INDEX_URL.set(key, list);
}

/** 站里静态托管的绝对地址前缀（与 `paperAssets.ts` 同一处，避免两处漂移）。 */
export const PAPER_ASSET_ORIGIN = 'https://soloassistant.github.io/chenbao';

export type PaperPlatform = 'h5' | 'weapp' | 'other';

/**
 * 这个**索引 URL**在站内有没有自托管副本？
 *
 * 参数就叫 `indexUrl`（不是 `sourceUrl`）—— 这两个在 IB 上是**不同的**：
 * 索引 URL 是 `pastpaperprep.com/past-papers/...`（客户端手里就这个，每次都不变），
 * sourceUrl 是 `free.pastpaperprep.com/papers/v1/<hash>.pdf`（每次抓取都可能变）。
 * 用错会「站内明明有副本、却寻址不到」。
 */
export function findMultiPaperAsset(indexUrl: string): MultiPaperAsset | null {
  if (!indexUrl) return null;
  const list = BY_INDEX_URL.get(indexUrl);
  if (!list || !list.length) return null;
  /* 一条索引 URL 对应多条登记时，取**第一条 qp 优先**，再退 ms：
     高考某些卷的 qp 与 ms 指向同一页面（实测：生物/吉林的 qp 与 ms 同 URL），
     这时按 qp 取，避免把答案页当成题面页。 */
  const pick = list.find((it) => it.role === 'qp') || list[0];
  return {
    key: pick.key,
    role: pick.role,
    kind: pick.kind,
    board: pick.board,
    subjectId: pick.subjectId,
    path: pick.path || '',
    bytes: Number(pick.bytes || 0),
    sha256: pick.sha256,
    sourceHost: pick.sourceHost,
    sourceUrl: pick.sourceUrl,
    indexUrl: pick.indexUrl || pick.sourceUrl,
    pages: pick.pages || [],
  };
}

/** 图片型副本的页清单（PDF 型返回空数组）。 */
export function multiPaperPages(indexUrl: string): MultiPaperPage[] {
  const a = findMultiPaperAsset(indexUrl);
  return a && a.kind === 'image' ? a.pages || [] : [];
}

/** 本站副本的可访问地址（**纯函数**：端由入参决定，便于门禁用构造输入断言行为）。 */
export function multiPaperAssetUrlFor(indexUrl: string, platform: PaperPlatform): string {
  const a = findMultiPaperAsset(indexUrl);
  if (!a || a.kind !== 'pdf' || !a.path) return '';
  if (platform === 'h5') return `./${a.path}`;
  return `${PAPER_ASSET_ORIGIN}/${a.path}`;
}

/**
 * 图片型副本的**站内相对路径前缀**（H5 用）。
 * 图片型没有单一文件 ⇒ 不能返回「一个地址」，返回页清单。
 */
export function multiPaperImageUrls(indexUrl: string, platform: PaperPlatform): string[] {
  const pages = multiPaperPages(indexUrl);
  if (!pages.length) return [];
  return pages.map((p) => (platform === 'h5' ? `./${p.file}` : `${PAPER_ASSET_ORIGIN}/${p.file}`));
}

/**
 * 站内阅读/下载**只用本站副本**（与 CAIE 那套同一口径）。
 *
 * 返回 `selfHosted: true` ⇒ 地址是本站副本（同源 ⇒ 一定能读、一定能下载）。
 * 返回 `selfHosted: false` ⇒ **没有副本**，调用方必须显示「站内暂无副本」，不许外跳。
 */
export function resolveMultiPaperUrl(indexUrl: string): { url: string; selfHosted: boolean } {
  const url = multiPaperAssetUrlFor(indexUrl, 'h5');
  if (url) return { url, selfHosted: true };
  return { url: '', selfHosted: false };
}

/** 下载文件名（人看得懂的卷名，如 `Edexcel-数学-D1-2026-06-qp.pdf`）。 */
export function multiPaperFileName(indexUrl: string): string {
  const a = findMultiPaperAsset(indexUrl);
  if (!a) return '';
  const m = /^([a-z]+)_(.+)_([^_]+)_(\d{4})_(qp|ms)$/.exec(a.key);
  if (!m) return '';
  const board = m[1];
  const subject = m[2];
  const unit = m[3];
  const ym = m[4];
  const role = m[5];
  const boardName = board.toUpperCase();
  return `${boardName}-${subject}-${unit}-${ym.slice(0, 4)}-${ym.slice(4)}-${role}.pdf`;
}

/** 当前端上的本站副本地址（按构建端取 H5 / 小程序）。 */
export function multiPaperAssetUrl(indexUrl: string): string {
  const env = process.env.TARO_ENV;
  return multiPaperAssetUrlFor(indexUrl, env === 'h5' ? 'h5' : 'weapp');
}

/** 给门禁/报告用：全部多体系副本登记（只读快照）。 */
export function multiPaperItems(): MultiPaperAsset[] {
  return ITEMS.map((it) => ({
    key: it.key,
    role: it.role,
    kind: it.kind,
    board: it.board,
    subjectId: it.subjectId,
    path: it.path || '',
    bytes: Number(it.bytes || 0),
    sha256: it.sha256,
    sourceHost: it.sourceHost,
    sourceUrl: it.sourceUrl,
    indexUrl: it.indexUrl || it.sourceUrl,
    pages: it.pages || [],
  }));
}
