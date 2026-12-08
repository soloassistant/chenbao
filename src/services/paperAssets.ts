/**
 * paperAssets —— 「卷子副本在本站」的寻址层（纯函数，零 I/O）。
 *
 * ## 为什么需要这一层
 *
 * 站内阅读/下载原本只能指向**源站直链**。实测（2026-12-08）：
 *   · `pastpapers.papacambridge.com`：浏览器式请求（`Sec-Fetch-Dest: empty|iframe`）一律 403，
 *     且没有 `Access-Control-Allow-Origin` ⇒ **既不能内嵌读，也不能下载**；
 *   · `dynamicpapers.com`：200 但同样没有 ACAO ⇒ 跨域读不到字节。
 * ⇒ 「在应用里下载到文件」这件事，前端直连源站做不到；**文件必须由我们自己托管**。
 *
 * ## 副本从哪来（不是随便 mirror 一个站）
 *
 * `.tools/fetch-paper-assets.mjs` 只从 `src/data/paperSourcePairs.json` 的
 * **自托管白名单**（`selfHostPolicy`）里取副本，默认不许可（fail-closed）：
 *   · `dynamicpapers.com` 允许 —— 副本内**无**再分发声明、无水印、无 Trace ID（实测）；
 *   · `pastpapers.papacambridge.com` **禁止** —— 副本内明文写着
 *     「Re-uploading, mirroring or re-hosting this file on any other website or domain
 *       is unauthorised and traceable.」且每页带 Trace ID（实测）。
 *
 * ## 两端地址不同，是平台限制
 *
 *   · **H5**：用**相对路径** `./papers/...` ⇒ 同源 ⇒ 无跨域 DNS/TLS、无 CORS、无 403。
 *   · **小程序**：`downloadFile` 必须给**绝对 https 地址**，且该域名要在微信后台配进
 *     「downloadFile 合法域名」⇒ 用本站静态托管的绝对地址（配置那步需要人工，代码里无法代劳）。
 */
import assetMap from '@/data/paperAssetMap.json';

export interface PaperAsset {
  /** 配对 key（如 `9702_s26_11_qp`） */
  key: string;
  /** 卷的哪一栏：`qp` 试卷 / `ms` 评分标准 */
  role: 'qp' | 'ms';
  /** 本站副本相对路径（如 `papers/9702_s26_11_qp/qp.pdf`） */
  path: string;
  /** 副本字节数 */
  bytes: number;
  /** 副本 sha256（与双源登记一致） */
  sha256: string;
  /** 副本是从哪个 host 抓来的 */
  copiedFrom: string;
}

/** 本站静态托管的绝对地址前缀（小程序端 `downloadFile` 必须给绝对地址）。 */
export const PAPER_ASSET_ORIGIN = 'https://soloassistant.github.io/chenbao';

const BY_URL = (assetMap as { bySourceUrl?: Record<string, PaperAsset> }).bySourceUrl || {};

/** 这个源站直链在本站有没有自托管副本？ */
export function findPaperAsset(url: string): PaperAsset | null {
  if (!url) return null;
  const hit = BY_URL[url];
  return hit || null;
}

/** 本站副本的**相对**路径（`papers/<key>/<role>.pdf`）；没有副本返回空串。 */
export function paperAssetPath(url: string): string {
  const hit = findPaperAsset(url);
  return hit ? hit.path : '';
}

/** 端类型：H5 用相对同源地址；小程序/其它端必须给绝对地址。 */
export type PaperPlatform = 'h5' | 'weapp' | 'other';

/**
 * 本站副本的可访问地址（**纯函数**：端由入参决定，便于门禁用构造输入断言行为）。
 *
 * H5 ⇒ 相对地址（同源 ⇒ 无跨域 DNS/TLS、无 CORS、无 403）；
 * 小程序/其它端 ⇒ 绝对地址（`downloadFile` 不接受相对路径）。
 * 没有副本 ⇒ 返回空串（调用方必须回落到源站直链，**不许假装有副本**）。
 */
export function paperAssetUrlFor(url: string, platform: PaperPlatform): string {
  const rel = paperAssetPath(url);
  if (!rel) return '';
  if (platform === 'h5') return `./${rel}`;
  return `${PAPER_ASSET_ORIGIN}/${rel}`;
}

/** 当前端上的本站副本地址（按构建端取 H5 / 小程序）。 */
export function paperAssetUrl(url: string): string {
  const env = process.env.TARO_ENV;
  return paperAssetUrlFor(url, env === 'h5' ? 'h5' : 'weapp');
}

/**
 * 站内阅读/下载**优先用本站副本**，没有副本才用源站直链。
 *
 * 返回 `selfHosted: true` ⇒ 这个地址是本站副本（同源 ⇒ 一定能读、一定能下载）。
 * 返回 `selfHosted: false` ⇒ 回落到源站直链，源站是否允许读取由源站决定（界面要如实说）。
 */
export function resolvePaperUrl(sourceUrl: string): { url: string; selfHosted: boolean } {
  const asset = paperAssetUrl(sourceUrl);
  if (asset) return { url: asset, selfHosted: true };
  return { url: sourceUrl || '', selfHosted: false };
}

/** 下载文件名（人看得懂的卷号，如 `CAIE-9702-11-qp.pdf`）。 */
export function paperAssetFileName(sourceUrl: string): string {
  const hit = findPaperAsset(sourceUrl);
  if (!hit) return '';
  const parts = hit.key.split('_'); // [component, session, paper, role]
  const component = parts[0] || 'paper';
  const paper = parts[2] || '';
  const role = hit.role;
  return `CAIE-${component}${paper ? '-' + paper : ''}-${role}.pdf`;
}
