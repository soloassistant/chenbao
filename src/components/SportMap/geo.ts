/**
 * 地图几何（纯函数，无 DOM / 无网络，可单测）。
 *
 * 用 Web Mercator（OSM 标准）而不是简单的线性缩放：比例尺要能对得上，
 * 线性缩放会把 30°N 的一段路画长出 ~15%。
 */
import type { AccuracyBand, TrackSegment } from '@/utils/sportGeo';

export const MAP_W = 640;
export const MAP_H = 320;
export const MAP_PAD = 28;
export const TILE = 256;
/** Web Mercator 在 ±85.0511° 之外没有定义 */
export const MAX_LAT = 85.0511;

/* ---------------- SVG → data URL（纯函数，可单测） ---------------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 字符串 → UTF-8 字节（手写，不依赖 TextEncoder / btoa：小程序运行时两者都不可靠） */
function utf8Bytes(input: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i);
    // 代理对（BMP 外字符）：高低位合成一个码位，否则会编码成两个非法码元
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
  }
  return out;
}

/**
 * 轨迹 SVG → data URL（base64）。
 *
 * 为什么自己实现而不用 btoa / encodeURIComponent：
 *   · 小程序运行时**没有 btoa**；走 URL 编码那条路在 weapp 上会渲染成空白
 *     —— 宁可多二十行，也不要在小程序端静默没有轨迹。
 * ⚠️ 必须按 **UTF-8** 编码（2026-12-10 单位口径统一时修正）：比例尺标签在中文界面是
 *   「公里 / 米」，按 `charCodeAt` 当字节逐字符编码会把 >0xFF 的码位截断，
 *   base64 解出来的就是 U+FFFD 乱码（原来的「内容全是 ASCII」前提不再成立）。
 */
export function svgDataUrl(svg: string): string {
  const bytes = utf8Bytes(svg);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b1 = bytes[i];
    const b2 = i + 1 < bytes.length ? bytes[i + 1] : NaN;
    const b3 = i + 2 < bytes.length ? bytes[i + 2] : NaN;
    const e2 = ((b1 & 3) << 4) | (Number.isNaN(b2) ? 0 : b2 >> 4);
    const e3 = Number.isNaN(b2) ? 64 : ((b2 & 15) << 2) | (Number.isNaN(b3) ? 0 : b3 >> 6);
    const e4 = Number.isNaN(b3) ? 64 : b3 & 63;
    out +=
      B64[b1 >> 2] + B64[e2] + (e3 === 64 ? '=' : B64[e3]) + (e4 === 64 ? '=' : B64[e4]);
  }
  return `data:image/svg+xml;base64,${out}`;
}

export interface XY {
  x: number;
  y: number;
}

export interface Coord {
  lat: number;
  lng: number;
}

/** 经纬度 → 指定 zoom 下的世界像素坐标（256 px/瓦片） */
export function worldPx(lat: number, lng: number, z: number): XY {
  const scale = TILE * Math.pow(2, z);
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  const sinLat = Math.sin((clamped * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale
  };
}

/** 该纬度、该 zoom 下每个**设计单位**对应的米数（比例尺的唯一依据） */
export function metersPerUnit(lat: number, z: number): number {
  const clamped = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
  return (156543.03392 * Math.cos((clamped * Math.PI) / 180)) / Math.pow(2, z);
}

/** 比例尺取整：条长落在 48–168 设计单位之间，且尽量接近 110 */
export function scaleBar(mPerUnit: number): { meters: number; units: number } {
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  let best = steps[steps.length - 1];
  let bestDiff = Infinity;
  for (const m of steps) {
    const units = m / mPerUnit;
    const diff = Math.abs(units - 110);
    if (units >= 48 && units <= 168 && diff < bestDiff) {
      best = m;
      bestDiff = diff;
    }
  }
  return { meters: best, units: best / mPerUnit };
}

/** 抽稀到 ≤ max 个点：只减少画线顶点，不改任何数据 */
export function thin(pts: XY[], max = 240): XY[] {
  if (pts.length <= max) return pts;
  const step = (pts.length - 1) / (max - 1);
  const out: XY[] = [];
  for (let i = 0; i < max; i++) out.push(pts[Math.round(i * step)]);
  return out;
}

export interface GeoLayout {
  z: number;
  left: number;
  top: number;
  pts: XY[];
  mPerUnit: number;
  scale: { meters: number; units: number };
}

/**
 * 把一条轨迹装进固定的设计画布：选一个能装下的最高 zoom，再给出裁剪原点。
 * 坐标不足 2 个 → null（没有线可画，由调用方给空态）。
 */
export function layoutTrack(coords: Coord[]): GeoLayout | null {
  if (!coords || coords.length < 2) return null;
  const lats = coords.map((c) => c.lat);
  const lngs = coords.map((c) => c.lng);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const centerLat = (minLat + maxLat) / 2;
  const centerLng = (minLng + maxLng) / 2;

  let z = 18;
  for (; z >= 2; z--) {
    const a = worldPx(minLat, minLng, z);
    const b = worldPx(maxLat, maxLng, z);
    if (
      Math.abs(b.x - a.x) <= MAP_W - MAP_PAD * 2 &&
      Math.abs(b.y - a.y) <= MAP_H - MAP_PAD * 2
    ) {
      break;
    }
  }
  const center = worldPx(centerLat, centerLng, z);
  const left = center.x - MAP_W / 2;
  const top = center.y - MAP_H / 2;
  const pts = thin(
    coords.map((c) => {
      const p = worldPx(c.lat, c.lng, z);
      return { x: p.x - left, y: p.y - top };
    })
  );
  const mPerUnit = metersPerUnit(centerLat, z);
  return { z, left, top, pts, mPerUnit, scale: scaleBar(mPerUnit) };
}

export interface TileRef {
  key: string;
  z: number;
  x: number;
  y: number;
  left: number;
  top: number;
}

/** 覆盖层配色（全部来自主题令牌，调用方传入；这里不写死品牌色） */
export interface OverlayColors {
  line: string;
  start: string;
  end: string;
  halo: string;
}

export interface OverlayOptions {
  /** 本次记录的代表精度分档：bad = 只画采样点，不画线 */
  band: AccuracyBand;
  /** 记录中：还没有终点，不画终点标记 */
  recording?: boolean;
  /**
   * 比例尺单位词（2026-12-10 单位口径统一）：由调用方从 i18n 传进来（中文 公里/米，英文 km/m）。
   * 这里**只拼字符串、不判断语言** —— 纯几何模块拿不到界面语言，按语言写死分支就会
   * 出现「中文界面写 km」这类混用（本次要修的就是它）。缺省值只为兼容既有调用/门禁。
   */
  kmUnit?: string;
  mUnit?: string;
}

function project(layout: GeoLayout, c: Coord): XY {
  const p = worldPx(c.lat, c.lng, layout.z);
  return { x: p.x - layout.left, y: p.y - layout.top };
}

/**
 * 轨迹覆盖层（纯函数，输出 SVG 字符串；不下载瓦片、不碰 DOM）。
 *
 * ★ 低精度降级（2026-12-10）：
 *   · band='bad'（代表精度 >50 米）⇒ **只画采样点，没有 polyline**。
 *     线会让人以为「这就是跑过的路线」；50 米以上的点连起来没有路线含义。
 *   · band='warn'（30–50 米）⇒ 虚线，页面同时写「轨迹仅供参考」。
 *   · good / unknown ⇒ 实线；unknown 只用于旧记录/导入文件（没有 acc，不冒充精度）。
 *
 * ★ 不伪造轨迹：
 *   · 传入的每段来自真实采样点；这里只做投影与 1-2-1 平滑（点数不变），
 *     不插值、不补点、不为了线好看改原始数据。
 *   · 段与段之间不连线（调用方已按漂移/缺口切段）。
 */
export function trackOverlaySvg(
  layout: GeoLayout,
  segments: TrackSegment[],
  allPoints: Coord[],
  colors: OverlayColors,
  opts: OverlayOptions
): string {
  const bar = layout.scale;
  const barX = MAP_PAD;
  const barY = MAP_H - MAP_PAD - 6;
  const label =
    bar.meters >= 1000
      ? `${(bar.meters / 1000).toFixed(bar.meters % 1000 ? 1 : 0)} ${opts.kmUnit ?? 'km'}`
      : `${bar.meters} ${opts.mUnit ?? 'm'}`;

  let body = '';
  if (opts.band === 'bad') {
    // 只画采样点：每个点都是真实读数；不画线，避免被读成路线
    for (const c of allPoints) {
      const p = project(layout, c);
      body += `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4" fill="${colors.line}" fill-opacity="0.55"/>`;
    }
  } else {
    for (const seg of segments) {
      const pts = thin(seg.smoothed.map((p) => project(layout, p)));
      if (pts.length >= 2) {
        const path = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        const dash = opts.band === 'warn' ? ' stroke-dasharray="10 8"' : '';
        body += `<polyline points="${path}" fill="none" stroke="${colors.halo}" stroke-opacity="0.85" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
        body += `<polyline points="${path}" fill="none" stroke="${colors.line}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"${dash}/>`;
      } else if (pts.length === 1) {
        body += `<circle cx="${pts[0].x.toFixed(1)}" cy="${pts[0].y.toFixed(1)}" r="5" fill="${colors.line}"/>`;
      }
    }
  }

  // 起终点：用实际绘制数据的两端，不额外造点
  const flat =
    opts.band === 'bad'
      ? allPoints
      : segments.length
        ? [segments[0].points[0], segments[segments.length - 1].points[segments[segments.length - 1].points.length - 1]]
        : [];
  const first = flat.length ? project(layout, flat[0]) : null;
  const last = flat.length ? project(layout, flat[flat.length - 1]) : null;
  const marks = first
    ? `<circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="9" fill="${colors.start}" stroke="${colors.halo}" stroke-width="4"/>${
        opts.recording || !last
          ? ''
          : `<circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="10" fill="${colors.halo}" stroke="${colors.end}" stroke-width="5"/>`
      }`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${MAP_W} ${MAP_H}" width="${MAP_W}" height="${MAP_H}">
<g font-family="system-ui,-apple-system,sans-serif" font-size="20" font-weight="600">
${body}${marks}
<line x1="${barX}" y1="${barY}" x2="${(barX + bar.units).toFixed(1)}" y2="${barY}" stroke="${colors.line}" stroke-width="4" stroke-linecap="round"/>
<line x1="${barX}" y1="${barY - 7}" x2="${barX}" y2="${barY + 7}" stroke="${colors.line}" stroke-width="4"/>
<line x1="${(barX + bar.units).toFixed(1)}" y1="${barY - 7}" x2="${(barX + bar.units).toFixed(1)}" y2="${barY + 7}" stroke="${colors.line}" stroke-width="4"/>
<text x="${barX}" y="${barY - 12}" fill="${colors.line}">${label}</text>
</g>
</svg>`;
}

/** 覆盖画布需要的瓦片（最多 max 张；经度环绕，纬度越界跳过） */
export function tilesFor(layout: GeoLayout, max = 12): TileRef[] {
  const n = Math.pow(2, layout.z);
  const x0 = Math.floor(layout.left / TILE);
  const y0 = Math.floor(layout.top / TILE);
  const x1 = Math.floor((layout.left + MAP_W) / TILE);
  const y1 = Math.floor((layout.top + MAP_H) / TILE);
  const out: TileRef[] = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      if (y < 0 || y >= n) continue;
      const tx = ((x % n) + n) % n;
      out.push({ key: `${layout.z}/${x}/${y}`, z: layout.z, x: tx, y, left: x * TILE - layout.left, top: y * TILE - layout.top });
      if (out.length >= max) return out;
    }
  }
  return out;
}
