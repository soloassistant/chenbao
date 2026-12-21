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
import builtinRegistry from '@/data/paperBuiltin.json';
import bulkRegistry from '@/data/paperBuiltinBulk.json';
import { findMultiPaperAsset, multiPaperFileName } from '@/services/paperMultiAssets';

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

/** 站内真题副本登记（考试局官方原件自托管）里的一条 */
interface BuiltinItem {
  key: string;
  role: 'qp' | 'ms';
  path: string;
  bytes: number;
  sha256: string;
  sourceHost: string;
  url: string;
  title?: string;
  subjectId?: string;
}

const BUILTIN = (builtinRegistry as { items?: BuiltinItem[] }).items || [];
const BUILTIN_BY_KEY = new Map(BUILTIN.map((it) => [it.key, it]));

/**
 * **索引外链批量自托管**登记（`paperBuiltinBulk.json`）。
 *
 * 2026-12-16 起按产品授权，把真题索引里的 CAIE 外链（papacambridge）批量自托管：
 * 抓取器实测 sha256/字节数并写盘 ⇒ 这里只按 **key** 命中（key 与 `parseBuiltinKey()`
 * 同一形态 ⇒ 索引直链能被寻址到本站副本）。
 */
const BULK = (bulkRegistry as { items?: BuiltinItem[] }).items || [];
const BULK_BY_KEY = new Map(BULK.map((it) => [it.key, it]));

/** 本站静态托管的绝对地址前缀（小程序端 `downloadFile` 必须给绝对地址）。 */
export const PAPER_ASSET_ORIGIN = 'https://soloassistant.github.io/chenbao';

const BY_URL = (assetMap as { bySourceUrl?: Record<string, PaperAsset> }).bySourceUrl || {};

/**
 * 从 CAIE 风格的直链里解析出「站内副本的 key」。
 *
 * 索引里的 CAIE 直链是 `.../0610_s24_qp_11.pdf` 这种命名 ⇒ key = `<code>_<season><yy>_<role>_<component>`。
 * 站内副本登记用的就是同一套 key ⇒ **不需要为每条直链单独登记**（登记里多一条，索引就少一条对应不上）。
 */
export function parseBuiltinKey(url: string): string {
  if (!url) return '';
  const m = url.match(/(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i);
  if (!m) return '';
  return `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}`;
}

/**
 * 解析「站内副本的 key」⇒ 拆成卷的四个要素。
 *
 * ## 为什么需要它（而不是直接 `key.split('_')`）
 *
 * 站里有**两套 key 命名**（各管各的登记表，但都会流到同一个寻址层）：
 *
 *   · `src/data/paperAssetMap.json`：`<code>_<session>_<component>_<role>`（如 `9709_s26_11_qp`）
 *   · `src/data/paperBuiltin.json`：`<code>_<season><yy>_<role>_<component>`（如 `0500_s24_qp_11`）
 *
 * 两者**字段顺序不同** ⇒ 按下标取字段会在其中一套上取错
 * （实测：内置卷下载文件名退化成 `CAIE-0500-qp-qp.pdf`，卷号变成 role）。
 * ⇒ 统一走这个纯函数：两种形态都认，解析不出来返回 null（不瞎猜）。
 */
export interface PaperKeyParts {
  /** 科目码（如 `9702`） */
  code: string;
  /** 考季+年份（如 `s24`、`s26`） */
  session: string;
  /** 卷别：`qp` 试卷 / `ms` 评分标准 */
  role: 'qp' | 'ms';
  /** 卷号（组件号，如 `11`、`21`） */
  component: string;
}

export function parsePaperKey(key: string): PaperKeyParts | null {
  if (!key) return null;
  /* 形态 A：<code>_<session>_<component>_<role>（paperAssetMap） */
  const a = /^(\d{4})_([smw]\d{2})_(\d{1,2})_(qp|ms)$/.exec(key);
  if (a) {
    return { code: a[1], session: a[2], component: a[3], role: a[4] as 'qp' | 'ms' };
  }
  /* 形态 B：<code>_<session>_<role>_<component>（paperBuiltin） */
  const b = /^(\d{4})_([smw]\d{2})_(qp|ms)_(\d{1,2})$/.exec(key);
  if (b) {
    return { code: b[1], session: b[2], component: b[4], role: b[3] as 'qp' | 'ms' };
  }
  return null;
}

/**
 * 这个源站直链在本站有没有自托管副本？
 *
 * ⚠️ **两套登记都要查**（2026-12-13 新增多体系内置后）：
 *   · CAIE 官方原件（`paperBuiltin.json`）—— 按 **key** 命中；
 *   · 多体系原件（`paperBuiltinMulti.json`）—— 按 **源 URL** 精确命中。
 * 顺序有讲究：CAIE 那批在 `paperAssetMap.json` 里已有 `bySourceUrl` 条目（配对来源），
 * 而多体系的源 URL 与 CAIE 的**不会重叠**（不同 host）⇒ 谁先命中都一样，但保持 CAIE 优先。
 */
export function findPaperAsset(url: string): PaperAsset | null {
  if (!url) return null;
  const hit = BY_URL[url];
  if (hit) return hit;
  /* 站内真题副本登记：按 key 命中
   * （① 考试局官方原件 `paperBuiltin.json`；② 索引外链批量自托管 `paperBuiltinBulk.json`） */
  const key = parseBuiltinKey(url);
  if (key) {
    const item = BUILTIN_BY_KEY.get(key) || BULK_BY_KEY.get(key);
    if (item) {
      return {
        key: item.key,
        role: item.role,
        path: item.path,
        bytes: Number(item.bytes),
        sha256: item.sha256,
        copiedFrom: item.sourceHost
      };
    }
  }
  /* 多体系自托管副本（Edexcel / AQA / AP / IB / 高考）：按源 URL 命中。
     ⚠️ 图片型（高考题面长图）**没有单一文件** ⇒ 不能当 PDF 副本返回（否则下载会拿到坏路径）。 */
  const multi = findMultiPaperAsset(url);
  if (multi && multi.kind === 'pdf' && multi.path) {
    return {
      key: multi.key,
      role: multi.role,
      path: multi.path,
      bytes: multi.bytes,
      sha256: multi.sha256 || '',
      copiedFrom: multi.sourceHost
    };
  }
  return null;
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
 * 站内阅读/下载**只用本站副本**。
 *
 * ## 为什么不再回落到源站直链（2026-12-10 用户指令「外链取消了」）
 *
 * 原来的口径是「没有副本才回落源站直链」⇒ 应用会把人送到第三方站点
 * （CAIE 那批直链在 papacambridge，而该站的副本内明文禁止再托管）。
 * 现在改成：**没有站内副本就没有可用的地址**（返回空串），
 * 界面必须如实说「站内暂无副本」，而不是把人推出去。
 *
 * 返回 `selfHosted: true` ⇒ 这个地址是本站副本（同源 ⇒ 一定能读、一定能下载）。
 * 返回 `selfHosted: false` ⇒ **没有副本**，调用方必须显示「站内暂无副本」，不许外跳。
 */
export function resolvePaperUrl(sourceUrl: string): { url: string; selfHosted: boolean } {
  const asset = paperAssetUrl(sourceUrl);
  if (asset) return { url: asset, selfHosted: true };
  return { url: '', selfHosted: false };
}

/** 下载文件名（人看得懂的卷号，如 `CAIE-9702-11-qp.pdf` / `EDEXCEL-数学-D1-2026-06-qp.pdf`）。 */
export function paperAssetFileName(sourceUrl: string): string {
  const hit = findPaperAsset(sourceUrl);
  if (!hit) return '';
  /* ⚠️ 不能按 key 的字段顺序取卷号：两套 key 命名顺序不同（见 parsePaperKey）。
   * 统一走共享解析 ⇒ 内置卷（形态 B）不会退化成 `CAIE-0500-qp-qp.pdf`。 */
  const parts = parsePaperKey(hit.key);
  if (parts) {
    const role = hit.role;
    return `CAIE-${parts.code}-${parts.component}-${role}.pdf`;
  }
  /* 多体系 key（`<board>_<subjectId>_<unit>_<y><m>_<role>`）不是 CAIE 形态 ⇒ 走多体系命名。 */
  const multiName = multiPaperFileName(sourceUrl);
  if (multiName) return multiName;
  return '';
}
