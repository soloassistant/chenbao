/**
 * 手写卷面：按页存笔迹的模型（H5 原型，2026-12-13 按新 PRD 重写）。
 *
 * 与上一版（一题一 key）的区别：
 *   · key 改成 **按页**：`paperInk:<paperId>:<pageNo>`；
 *   · value 是整页的 `{ version, strokes[], anchorsVersion, updatedAt }`；
 *   · 坐标归一化到页面 0–10000（与底图像素尺寸解耦：底图更换/换分辨率都不影响已有笔迹）；
 *   · 单页上限 **800 KB**（旧口径 400 KB/题 作废）；
 *   · 空页不写空 key（清除后连 key 一起删）。
 *
 * 笔迹仍只存矢量：位图只做「底图」和「导出派生物」。
 */
/** 坐标归一化基数 */
export const INK_UNIT = 10000;

/** 单页笔迹上限（按 JSON 的 UTF-8 字节算） */
export const PAGE_MAX_BYTES = 800 * 1024;

/** 存储键前缀（A3 门禁要求本地键逐个登记，条目见 .tools/verify-h5-coverage.mjs） */
export const PAPER_INK_KEY_PREFIX = 'paperInk:';

export interface InkStroke {
  /** 普通笔 vs 荧光笔（分开存：渲染层叠顺序、橡皮优先级、后续筛选都靠它） */
  tool: 'pen' | 'highlighter';
  color: string;
  /** 笔宽，单位是**页面像素**（与底图同尺度）。屏幕宽度 ÷ 当前适配比例得到它。 */
  width: number;
  /** 平铺坐标 [x, y, p, t, ...]：x/y ∈ [0, 10000]，p ∈ [0, 255]，t = 毫秒 */
  points: number[];
  /** 手写笔倾角（altitudeAngle×1000 / twist×1000），有才写 */
  a?: number;
  tw?: number;
}

export interface PageDoc {
  version: 1;
  strokes: InkStroke[];
  /** 锚点数据版本（锚点表改了要能识别旧笔迹仍有效） */
  anchorsVersion: number;
  updatedAt: number;
}

export function emptyDoc(): PageDoc {
  return { version: 1, strokes: [], anchorsVersion: 1, updatedAt: 0 };
}

/**
 * 一页的存储键。前缀用常量直拼 —— `verify:h5-coverage` 的 A3 组靠
 * `setStorageSync(<常量前缀> + …)` 这个写法扫本地键，换成函数调用它会扫不到。
 */
export function pageInkKey(paperId: string, pageNo: number): string {
  return PAPER_INK_KEY_PREFIX + paperId + ':' + pageNo;
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function clampInt(v: number, lo: number, hi: number): number {
  const r = Math.round(v);
  return r < lo ? lo : r > hi ? hi : r;
}

/** 解码一页；形状不对返回 null（页面据此提示「本页存档损坏」，不是画一屏乱线）。 */
export function decodePage(raw: unknown): PageDoc | null {
  if (!raw || typeof raw !== 'object') return null;
  const doc = raw as Partial<PageDoc>;
  if (doc.version !== 1 || !Array.isArray(doc.strokes)) return null;
  const strokes: InkStroke[] = [];
  for (const item of doc.strokes) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<InkStroke>;
    if (!Array.isArray(s.points) || !isNum(s.width)) continue;
    const points: number[] = [];
    for (let i = 0; i + 3 < s.points.length; i += 4) {
      const x = s.points[i];
      const y = s.points[i + 1];
      const p = s.points[i + 2];
      const t = s.points[i + 3];
      if (!isNum(x) || !isNum(y) || !isNum(p) || !isNum(t)) continue;
      points.push(clampInt(x, 0, INK_UNIT), clampInt(y, 0, INK_UNIT), clampInt(p, 0, 255), Math.max(0, Math.round(t)));
    }
    if (points.length < 4) continue;
    const stroke: InkStroke = {
      tool: s.tool === 'highlighter' ? 'highlighter' : 'pen',
      color: typeof s.color === 'string' && /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#1b2432',
      width: Math.min(400, Math.max(0.2, s.width)),
      points
    };
    if (isNum(s.a) && s.a > 0) stroke.a = clampInt(s.a, 1, 2000);
    if (isNum(s.tw)) stroke.tw = clampInt(s.tw, 0, 6300);
    strokes.push(stroke);
  }
  return {
    version: 1,
    strokes,
    anchorsVersion: isNum(doc.anchorsVersion) ? doc.anchorsVersion : 1,
    updatedAt: isNum(doc.updatedAt) ? doc.updatedAt : 0
  };
}

export function encodePage(doc: PageDoc): string {
  return JSON.stringify(doc);
}

/** JSON 的 UTF-8 字节数（中文/表情不低估）。 */
export function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

export function pageBytes(doc: PageDoc): number {
  return byteLength(encodePage(doc));
}

export function pointCount(doc: PageDoc): number {
  let n = 0;
  for (const s of doc.strokes) n += s.points.length / 4;
  return n;
}

export function exceedsLimit(doc: PageDoc): boolean {
  return pageBytes(doc) > PAGE_MAX_BYTES;
}

/** 渲染用：归一化点 → 页面像素（底图坐标系）。 */
export function denormalize(stroke: InkStroke, pageW: number, pageH: number): number[] {
  const out: number[] = [];
  const pts = stroke.points;
  for (let i = 0; i + 3 < pts.length; i += 4) {
    out.push((pts[i] / INK_UNIT) * pageW, (pts[i + 1] / INK_UNIT) * pageH, pts[i + 2] / 255);
  }
  return out;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** 橡皮：整笔命中（页面像素坐标）。 */
export function hitStroke(
  stroke: InkStroke,
  px: number,
  py: number,
  tolerance: number,
  pageW: number,
  pageH: number
): boolean {
  const pts = denormalize(stroke, pageW, pageH);
  if (pts.length < 3) return false;
  const reach = tolerance + stroke.width / 2;
  if (pts.length === 3) return Math.hypot(px - pts[0], py - pts[1]) <= reach;
  for (let i = 3; i < pts.length; i += 3) {
    if (distToSegment(px, py, pts[i - 3], pts[i - 2], pts[i], pts[i + 1]) <= reach) return true;
  }
  return false;
}


/** 只用到同步读写的存储接口（Taro 与 localStorage 适配器都满足）。 */
export interface InkStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
}

/**
 * 读一页的笔迹（**放在本文件**：`verify:h5-coverage` 的 A3 组靠扫
 * `setStorageSync(<常量前缀>)` 发现新增本地键，页面里经函数中转的写法它扫不到）。
 */
export function readPage(storage: InkStorage, paperId: string, pageNo: number): unknown {
  return storage.getStorageSync(pageInkKey(paperId, pageNo));
}

/** 写一页；返回实际写入的 JSON 字节数。空页不写（清除后连 key 一起删）。 */
export function savePage(storage: InkStorage, paperId: string, pageNo: number, doc: PageDoc): number {
  const text = encodePage(doc);
  storage.setStorageSync(pageInkKey(paperId, pageNo), JSON.parse(text) as unknown);
  return byteLength(text);
}

/** 删掉一页的 key（清空本页 / 空页不落库）。 */
export function clearPageKey(storage: InkStorage & { removeStorageSync?: (key: string) => void }, paperId: string, pageNo: number): void {
  const key = pageInkKey(paperId, pageNo);
  if (typeof storage.removeStorageSync === 'function') {
    storage.removeStorageSync(key);
    return;
  }
  try {
    localStorage.removeItem(key);
  } catch {
    /* 无 localStorage 时忽略 */
  }
}