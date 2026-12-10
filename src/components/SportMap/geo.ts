/**
 * 地图几何（纯函数，无 DOM / 无网络，可单测）。
 *
 * 用 Web Mercator（OSM 标准）而不是简单的线性缩放：比例尺要能对得上，
 * 线性缩放会把 30°N 的一段路画长出 ~15%。
 */

export const MAP_W = 640;
export const MAP_H = 320;
export const MAP_PAD = 28;
export const TILE = 256;
/** Web Mercator 在 ±85.0511° 之外没有定义 */
export const MAX_LAT = 85.0511;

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
