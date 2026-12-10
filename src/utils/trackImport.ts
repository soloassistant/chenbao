/**
 * GPX / TCX 轨迹导入（P0 替代路径）。
 *
 * 为什么要有它：定位拿不到时（非 https、微信内置浏览器、用户拒绝授权、小程序旧版本），
 * 运动记录就只剩计时，轨迹永远补不回来 —— 用户感知是「轨迹用不了，而且没救」。
 * 手表/骑行码表/手机自带的运动 App 都能导出 GPX 或 TCX，导入是**不依赖浏览器定位**的
 * 唯一实测轨迹来源。
 *
 * 诚实边界（这几条是这个模块的全部价值，改之前先读）：
 *  1. 只认文件里**真实存在**的坐标点；解析不出坐标就报 no-points，不生成任何占位轨迹。
 *  2. 距离由导入点按 haversine 真算，**不读**文件里声明的总距离（声明值与点常不一致，
 *     且不同设备口径不同；用点算至少与地图上看到的线一致）。
 *  3. 步数只认文件里显式的 <Steps>/<TotalSteps>；没有就是没有，
 *     不用距离×步幅估一个（那会把「没记录」伪装成「记录过」）。
 *  4. 不用 DOMParser：小程序端没有它。两个格式的元素结构都很固定，用标签匹配足够，
 *     但**必须**容忍命名空间前缀（`gpx:trkpt`）与自闭合标签。
 */
import type { RunSample, SportType } from '@/data/sport';

export type TrackImportError =
  | 'empty'
  | 'too-big'
  | 'unknown-format'
  | 'malformed'
  | 'no-points'
  | 'too-few-points';

export interface ImportedTrack {
  samples: RunSample[];
  /** 由点算出的累计距离（米） */
  distanceM: number;
  /** 文件里的第一个时间戳（ms）；没有时间就是 undefined */
  startedAt?: number;
  /** 由首尾时间算出的时长（秒）；没有时间就是 undefined */
  durationSec?: number;
  /** 文件里显式的步数；没有就是 undefined */
  steps?: number;
  /** 文件里声明的运动类型（只有 TCX 的 Sport 属性可能给出） */
  type?: SportType;
}

export type TrackImportResult =
  | { ok: true; track: ImportedTrack }
  | { ok: false; reason: TrackImportError };

/** 文件大小上限：8 MB。轨迹文本再大也远超一次正常运动，超过基本是选错文件。 */
const MAX_BYTES = 8 * 1024 * 1024;
/** 入库点数上限：按 5 秒采样一次，马拉松约 8500 个点；storage 只有 1 MB，
 *  必须抽稀。抽稀保留首尾，轨迹形状不变。 */
const MAX_POINTS = 1200;
/** 少于 2 个点画不出线，也不该冒充一条轨迹。 */
const MIN_POINTS = 2;

const R = 6371000;
function haversine(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function num(v: string | undefined): number | null {
  if (v === undefined || v === null) return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/** 第一个大写字母开头的 XML 名 → 兼容 `gpx:` / `ns0:` 前缀 */
function tagRe(name: string): RegExp {
  return new RegExp(`<(?:[A-Za-z0-9_.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?${name}>`, 'i');
}

function firstMatch(text: string, name: string): string | null {
  const m = tagRe(name).exec(text);
  return m ? m[1].trim() : null;
}

/** ISO 时间 → ms；解析失败返回 null（不用 Date.parse 的宽松兜底） */
function parseTime(raw: string | null): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

interface RawPoint {
  lat: number;
  lng: number;
  time: number | null;
}

/**
 * 抽出所有轨迹点。GPX: <trkpt lat lon><time>；TCX: <Trackpoint><Position><LatitudeDegrees>。
 * 两种放在同一个正则里：先抓元素整体，再在元素内部找坐标/时间。
 */
function extractPoints(text: string): RawPoint[] {
  const out: RawPoint[] = [];
  const elementRe = /<(?:[A-Za-z0-9_.-]+:)?(trkpt|Trackpoint)\b([\s\S]*?)(?:\/>|<\/(?:[A-Za-z0-9_.-]+:)?\1\s*>)/gi;
  let m: RegExpExecArray | null = elementRe.exec(text);
  while (m) {
    const body = m[2] || '';
    let lat: number | null = null;
    let lng: number | null = null;
    // GPX：属性在开标签上（body 的第一段就是属性区）
    const attrLat = /(?:^|\s)lat\s*=\s*["']([^"']+)["']/i.exec(body);
    const attrLng = /(?:^|\s)lon\s*=\s*["']([^"']+)["']/i.exec(body);
    if (attrLat && attrLng) {
      lat = num(attrLat[1]);
      lng = num(attrLng[1]);
    }
    if (lat === null || lng === null) {
      // TCX：坐标是子元素
      lat = num(firstMatch(body, 'LatitudeDegrees') ?? undefined);
      lng = num(firstMatch(body, 'LongitudeDegrees') ?? undefined);
    }
    const time = parseTime(firstMatch(body, 'time') ?? firstMatch(body, 'Time'));
    if (lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      out.push({ lat, lng, time });
    }
    m = elementRe.exec(text);
  }
  return out;
}

/** 抽稀到 MAX_POINTS：等间隔取样，保留首尾。 */
function downsample(points: RawPoint[]): RawPoint[] {
  if (points.length <= MAX_POINTS) return points;
  const step = (points.length - 1) / (MAX_POINTS - 1);
  const out: RawPoint[] = [];
  for (let i = 0; i < MAX_POINTS; i++) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

export function parseTrackFile(text: string, fileName?: string): TrackImportResult {
  if (!text || !text.trim()) return { ok: false, reason: 'empty' };
  if (text.length > MAX_BYTES) return { ok: false, reason: 'too-big' };
  const lower = `${fileName || ''} ${text.slice(0, 4096)}`.toLowerCase();
  const looksGpx = /\.gpx\b|<\s*(?:[a-z0-9_.-]+:)?gpx\b/.test(lower);
  const looksTcx = /\.tcx\b|<\s*(?:[a-z0-9_.-]+:)?trainingcenterdatabase\b/.test(lower);
  if (!looksGpx && !looksTcx) return { ok: false, reason: 'unknown-format' };
  // 有根元素但完全抓不到点：格式坏或文件里没有轨迹段
  const raw = extractPoints(text);
  if (!raw.length) {
    return { ok: false, reason: /<\s*(?:[a-z0-9_.-]+:)?trkpt\b/i.test(text) ? 'malformed' : 'no-points' };
  }
  const points = downsample(raw);
  if (points.length < MIN_POINTS) return { ok: false, reason: 'too-few-points' };

  const startTime = points[0].time;
  const samples: RunSample[] = [];
  let acc = 0;
  let prev: RawPoint | null = null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (prev) acc += haversine(prev.lat, prev.lng, p.lat, p.lng);
    // 时间戳缺失 / 不单调：退回按 1 秒/点的序号（只影响配速曲线的时间轴，
    // 距离与轨迹形状仍是真的）。整条都没有时间时 t 用序号。
    const t =
      startTime !== null && p.time !== null && p.time >= startTime
        ? Math.round((p.time - startTime) / 1000)
        : i;
    samples.push({ t, d: Math.round(acc), lat: p.lat, lng: p.lng });
    prev = p;
  }

  const lastTime = points[points.length - 1].time;
  const durationSec =
    startTime !== null && lastTime !== null && lastTime > startTime
      ? Math.round((lastTime - startTime) / 1000)
      : undefined;

  const stepsRaw =
    num(firstMatch(text, 'TotalSteps') ?? undefined) ?? num(firstMatch(text, 'Steps') ?? undefined);
  const steps = stepsRaw !== null && stepsRaw > 0 && stepsRaw <= 200000 ? Math.round(stepsRaw) : undefined;

  // TCX 的 Sport 属性：Biking / Running / Walking（没有就是 undefined，不猜）
  const sportAttr = /<\s*(?:[A-Za-z0-9_.-]+:)?Activity\b[^>]*\bSport\s*=\s*["']([^"']+)["']/i.exec(text);
  let type: SportType | undefined;
  if (sportAttr) {
    const v = sportAttr[1].toLowerCase();
    if (/bik|cycl/.test(v)) type = 'ride';
    else if (/walk|hiking/i.test(v)) type = 'walk';
    else if (/run/.test(v)) type = 'run';
  }

  return {
    ok: true,
    track: {
      samples,
      distanceM: Math.round(acc),
      ...(startTime !== null ? { startedAt: startTime } : {}),
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(steps !== undefined ? { steps } : {}),
      ...(type ? { type } : {})
    }
  };
}
