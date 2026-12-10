/**
 * paperCache —— 真题「缓存 / 下载」的本地落地层。
 *
 * ## 定位（别把这件事说大）
 *
 * 真题 PDF 在第三方站点上，版权属各考试局。本模块**不在应用里镜像卷子**，
 * 只在**用户自己的设备上**做两件事：
 *   ① 下载到本地并保留（缓存）⇒ 之后离线也能读；
 *   ② 把文件交给系统（下载按钮）。
 * 应用仓库里不落任何卷子字节 —— 缓存是**用户设备上的副本**，不是我们的资产。
 *
 * ## 平台差异是硬事实，不能「统一」
 *
 *   · **微信小程序**：请求不走浏览器 CORS ⇒ 下载一定能成；
 *     `saveFile` 存进小程序沙盒（重启仍在）；`openDocument` 用微信原生阅读器打开
 *     （带右上角菜单，用户可以从菜单存到手机）。
 *     但**移动端小程序没有任何公开 API 能把文件写进手机文件管理器**
 *     （`saveFileToDisk` 只在 PC 微信可用）⇒ 移动端「下载」能做到
 *     「存进小程序内 + 原生阅读器里可存」，**做不到**「出现在手机文件管理器」。
 *     界面必须如实这么说。
 *   · **H5（浏览器）**：能不能下载取决于**源站是否允许跨域读**（ACAO 响应头）。
 *     实测：`alevelclouds.com`（Edexcel / AQA）是 `Access-Control-Allow-Origin: *`
 *     ⇒ 可以 fetch 成 Blob 落 IndexedDB；`pastpapers.papacambridge.com`（CAIE）
 *     **没有 ACAO 头** ⇒ 浏览器 JS 读不到字节，跨域 `<a download>` 也会被浏览器忽略，
 *     只能交给浏览器自带的 PDF 阅读器保存。
 *     这种情况下必须**如实说「此来源不支持离线缓存」**，不能假装下载成功。
 *
 * ## 为什么不用 Taro 的统一封装
 *
 * `Taro.downloadFile` / `saveFile` / `openDocument` 在 H5 端没有实现（调用即失败），
 * 而本应用 H5 是主力端之一 ⇒ 按**能力**分支，不按端写死，也不在 H5 端假装调用成功。
 */
import Taro from '@tarojs/taro';
import { appStorage } from '@/utils/appStorage';

const isH5 = process.env.TARO_ENV === 'h5';

/** 缓存索引在本地存储里的键（存元数据，不存字节） */
export const PAPER_CACHE_INDEX_KEY = 'paper-cache-index-v1';

/** 单卷体积上限：超出就不缓存（小程序沙盒与浏览器内存都扛不住大文件） */
export const PAPER_CACHE_MAX_BYTES = 10 * 1024 * 1024;

export interface PaperFileMeta {
  /** 直链（键） */
  url: string;
  /** 字节数 */
  bytes: number;
  /** 缓存时间（ISO） */
  savedAt: string;
  /** 小程序端：saveFile 之后的本地文件路径；H5 端为空（字节在 IndexedDB 里） */
  filePath?: string;
}

/** 失败原因：都要能被界面说成一句人话，不能只给 error code */
export type PaperFetchFailure =
  | 'cors-blocked'   // 源站不开放跨域读取（浏览器 JS 读不到字节）
  | 'http-error'     // 服务器返回非 2xx
  | 'not-pdf'        // 拿到的不是 PDF（多半是错误页）
  | 'too-large'      // 超过体积上限
  | 'network'        // 网络不可达
  | 'unsupported';   // 当前平台没有可用的本地文件能力

export type PaperFetchResult =
  | { ok: true; bytes: number; filePath?: string; cached: boolean }
  | { ok: false; reason: PaperFetchFailure; cached: false };

/* ────────────────────────── 缓存索引（本地存储） ────────────────────────── */

/**
 * 读缓存索引。
 *
 * 为什么不用 `Taro.getStorageSync` 直接调：本仓 H5 构建里存在两份 Taro 实例，
 * 页面 chunk 里拿到的那份不带存储 API（见 utils/appStorage.ts 的说明）。
 * 这里复用 appStorage()，它已经处理了「Taro 有就用、没有就退 localStorage」。
 */
function readIndex(): Record<string, PaperFileMeta> {
  try {
    const raw = appStorage().getStorageSync(PAPER_CACHE_INDEX_KEY);
    if (!raw || typeof raw !== 'object') return {};
    return raw as Record<string, PaperFileMeta>;
  } catch {
    return {};
  }
}

function writeIndex(idx: Record<string, PaperFileMeta>): void {
  try {
    appStorage().setStorageSync(PAPER_CACHE_INDEX_KEY, idx);
  } catch {
    /* 存不进去就当没缓存（界面读索引时读不到 ⇒ 显示未缓存） */
  }
}

/** 已缓存的卷子清单 */
export function listCachedPapers(): PaperFileMeta[] {
  const idx = readIndex();
  return Object.values(idx).sort((a, b) => (a.savedAt < b.savedAt ? 1 : -1));
}

/** 这套卷是否已缓存到本地 */
export function isPaperCached(url: string): boolean {
  if (!url) return false;
  return !!readIndex()[url];
}

/** 丢掉一个缓存（索引与字节一起丢） */
export async function removeCachedPaper(url: string): Promise<void> {
  const idx = readIndex();
  if (!idx[url]) return;
  delete idx[url];
  writeIndex(idx);
  if (isH5) await idbDelete(url);
}

/* ────────────────────────── H5：IndexedDB 存字节 ────────────────────────── */

const IDB_NAME = 'chenbao-paper-cache';
const IDB_STORE = 'papers';

function idbOpen(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(IDB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function idbGet(url: string): Promise<Blob | null> {
  const db = await idbOpen();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(url);
      req.onsuccess = () => resolve((req.result as Blob) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(url: string, blob: Blob): Promise<boolean> {
  const db = await idbOpen();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, url);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function idbDelete(url: string): Promise<void> {
  const db = await idbOpen();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(url);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/* ────────────────────────── 取字节 ────────────────────────── */

/**
 * 取一份卷子的字节（H5 专用）。
 *
 * **跨域被浏览器挡住时会抛 TypeError**（不是 HTTP 错误）——
 *   这种情况不是「服务器说不给」，是「源站不给浏览器读」，两者必须分开报。
 * 小程序端不走这里（见 cachePaperWeapp：小程序请求不走浏览器 CORS）。
 */
async function fetchBytesH5(url: string): Promise<
  { ok: true; bytes: ArrayBuffer; contentType: string } | { ok: false; reason: PaperFetchFailure }
> {
  if (typeof fetch !== 'function') return { ok: false, reason: 'unsupported' };
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    // fetch 抛错在浏览器里绝大多数是 CORS / 网络层拦截。
    // 两者无法从异常里区分，但**都不是**「服务器明确拒绝」⇒ 统一报 cors-blocked，
    // 界面文案是「此来源不支持在应用内离线保存」，不承诺网络一定通。
    return { ok: false, reason: 'cors-blocked' };
  }
  if (!res.ok) return { ok: false, reason: 'http-error' };
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const buf = await res.arrayBuffer();
  if (buf.byteLength > PAPER_CACHE_MAX_BYTES) return { ok: false, reason: 'too-large' };
  /* 头 4 字节不是 %PDF ⇒ 不是 PDF（多半是错误页/跳转页） */
  const head = new TextDecoder('latin1').decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
  if (!head.startsWith('%PDF')) return { ok: false, reason: 'not-pdf' };
  return { ok: true, bytes: buf, contentType };
}

/* ────────────────────────── 缓存一份卷子 ────────────────────────── */

/**
 * 把一份卷子缓存到本地。
 *
 * 返回值里的 `cached` 必须如实：H5 端如果源站不给跨域读，就**没缓存成功**，
 * 界面不能显示「已缓存」。
 */
export async function cachePaper(url: string): Promise<PaperFetchResult> {
  if (!url) return { ok: false, reason: 'unsupported', cached: false };

  if (isH5) {
    const got = await fetchBytesH5(url);
    if (!got.ok) return { ok: false, reason: got.reason, cached: false };
    const blob = new Blob([got.bytes], { type: got.contentType || 'application/pdf' });
    const okPut = await idbPut(url, blob);
    if (!okPut) return { ok: false, reason: 'unsupported', cached: false };
    const idx = readIndex();
    idx[url] = { url, bytes: got.bytes.byteLength, savedAt: new Date().toISOString() };
    writeIndex(idx);
    return { ok: true, bytes: got.bytes.byteLength, cached: true };
  }

  return cachePaperWeapp(url);
}

/** 小程序端缓存：downloadFile → saveFile → 写索引 */
async function cachePaperWeapp(url: string): Promise<PaperFetchResult> {
  const taro = Taro as unknown as {
    downloadFile?: (o: { url: string }) => Promise<{ tempFilePath?: string; statusCode?: number }>;
    saveFile?: (o: { tempFilePath: string }) => Promise<{ savedFilePath?: string }>;
    getFileSystemManager?: () => { statSync?: (o: { path: string }) => { size?: number } };
  };
  if (typeof taro.downloadFile !== 'function' || typeof taro.saveFile !== 'function') {
    return { ok: false, reason: 'unsupported', cached: false };
  }
  let tempFilePath = '';
  try {
    const r = await taro.downloadFile({ url });
    if (!r || !r.tempFilePath) return { ok: false, reason: 'network', cached: false };
    tempFilePath = r.tempFilePath;
  } catch {
    return { ok: false, reason: 'network', cached: false };
  }
  let bytes = 0;
  try {
    const fs = taro.getFileSystemManager?.();
    bytes = Number(fs?.statSync?.({ path: tempFilePath })?.size || 0);
  } catch {
    bytes = 0;
  }
  if (bytes > PAPER_CACHE_MAX_BYTES) return { ok: false, reason: 'too-large', cached: false };
  let savedFilePath = '';
  try {
    const r = await taro.saveFile({ tempFilePath });
    savedFilePath = r?.savedFilePath || tempFilePath;
  } catch {
    return { ok: false, reason: 'unsupported', cached: false };
  }
  const idx = readIndex();
  idx[url] = { url, bytes, savedAt: new Date().toISOString(), filePath: savedFilePath };
  writeIndex(idx);
  return { ok: true, bytes, filePath: savedFilePath, cached: true };
}

/* ────────────────────────── 读本地副本 ────────────────────────── */

/**
 * 拿到「可离线读的本地地址」。
 *
 * H5：IndexedDB 里的 Blob → `blob:` URL（**调用方负责在不用时 revoke**）。
 * 小程序：saveFile 之后的本地文件路径。
 * 没缓存 ⇒ 返回 null（调用方要回到网络源）。
 */
export async function resolveLocalPaperUrl(url: string): Promise<string | null> {
  const meta = readIndex()[url];
  if (!meta) return null;
  if (isH5) {
    const blob = await idbGet(url);
    if (!blob) return null;
    return URL.createObjectURL(blob);
  }
  return meta.filePath || null;
}

/* ────────────────────────── 下载到设备 ────────────────────────── */

/**
 * 「下载按钮」的行为。
 *
 * H5：fetch → Blob → `<a download>` ⇒ 浏览器把文件存进用户下载目录。
 *     源站不给跨域读时（CAIE）⇒ **做不到**，如实返回 cors-blocked，
 *     由界面引导「在应用内打开 → 用浏览器阅读器保存」。
 * 小程序：下载并存进小程序沙盒，再用 `openDocument` 打开（微信原生阅读器，
 *     右上角菜单里用户可以「保存到手机」）。移动端小程序**没有**把文件写进
 *     手机文件管理器的公开 API（saveFileToDisk 只在 PC 微信）⇒ 不假装能做到。
 */
export async function downloadPaperToDevice(url: string, filename?: string): Promise<PaperFetchResult> {
  if (!url) return { ok: false, reason: 'unsupported', cached: false };

  if (isH5) {
    const got = await fetchBytesH5(url);
    if (!got.ok) return { ok: false, reason: got.reason, cached: false };
    try {
      const blob = new Blob([got.bytes], { type: got.contentType || 'application/pdf' });
      const href = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = filename || fileNameFromUrl(url);
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      /* 立刻 revoke 会让部分浏览器下载失败 ⇒ 延后释放 */
      setTimeout(() => URL.revokeObjectURL(href), 30000);
      return { ok: true, bytes: got.bytes.byteLength, cached: false };
    } catch {
      return { ok: false, reason: 'unsupported', cached: false };
    }
  }

  /* 小程序：先缓存（=存进小程序本地），再用原生阅读器打开 */
  const cached = await cachePaperWeapp(url);
  if (!cached.ok) return cached;
  const taro = Taro as unknown as {
    openDocument?: (o: { filePath: string; showMenu?: boolean; fileType?: string }) => Promise<unknown>;
  };
  if (typeof taro.openDocument !== 'function') return cached;
  try {
    await taro.openDocument({ filePath: cached.filePath || '', showMenu: true, fileType: 'pdf' });
  } catch {
    /* 打不开不算下载失败：文件已经在本地了 */
  }
  return cached;
}

/** 从直链推一个文件名（没有就退回 hash 名） */
export function fileNameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const base = u.pathname.split('/').pop() || 'paper.pdf';
    return base.endsWith('.pdf') ? base : `${base}.pdf`;
  } catch {
    return 'paper.pdf';
  }
}
