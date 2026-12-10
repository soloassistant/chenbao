/**
 * 运动定位精度与轨迹（纯函数层，无 Taro / 无 DOM，门禁可直接跑）。
 *
 * ★ 这个文件只做系统 API 真的能给的事：
 *   · 系统只给经纬度与 accuracy（米），拿不到频段、星座、卫星编号或信噪比；
 *     所以这里不请求、不模拟双频/全星座/亚米级/RTK，也不对外宣称这些能力。
 *   · enableHighAccuracy / isHighAccuracy 只是「请系统尽力」，不保证精度。
 *   · 原始采样点（samples）**只读不改**：漂移点在这里被排除出显示与计距，
 *     但记录里仍保留原始点；平滑只产出画线用的副本，点数不变、不插值、不补点。
 */

/** 与 data/sport.ts 的 SportType 同构；此处独立声明，避免纯函数层依赖 Taro。 */
export type SportKind = 'run' | 'ride' | 'walk';

/** 与 data/sport.ts 的 RunSample 结构兼容（只读这里用到的字段）。 */
export interface SportPoint {
  t: number;
  d?: number;
  lat?: number;
  lng?: number;
  /** 该点的定位精度（米）。旧记录没有这个字段 = 精度未知，不能拿 0 冒充。 */
  acc?: number;
}

/** 过滤后的采样点（未平滑）。 */
export interface TrackPoint {
  lat: number;
  lng: number;
  t: number;
  acc?: number;
}

/** 一条连续可画的轨迹段；points 与 smoothed 一一对应（点数相同）。 */
export interface TrackSegment {
  points: TrackPoint[];
  smoothed: TrackPoint[];
}

export type AccuracyBand = 'good' | 'warn' | 'bad' | 'unknown';

/* ------------------------------------------------------------------ */
/* 阈值与依据（改数字前先把依据一起改，别只改数）                        */
/* ------------------------------------------------------------------ */

/**
 * 开始记录前的收敛目标：30 米。
 *
 * 依据：
 * · 手机 GNSS 开阔地典型水平精度 3–10 米（系统 accuracy 就是 1σ 量级的半径）；
 *   30 米意味着误差已经是正常值的 3–10 倍，属于明显的城市峡谷/树下/冷启动状态。
 * · 跑步 1 公里按 3 m/s 约 333 秒；若起点偏 30 米，整条轨迹会整体平移 30 米，
 *   对「跑了多远」的影响约 2×30/1000 = 6%，仍在可解释范围内；再差就会让
 *   1 公里的分段配速开始随定位漂移。
 * · 30 米也是「低精度提示」的起点：超过它，界面必须说「轨迹仅供参考」。
 */
export const ACCURACY_CONVERGE_M = 30;

/** 超过 30 米：显示提示，轨迹线改为虚线（仍可参考）。与收敛目标同值，避免两套口径。 */
export const ACCURACY_WARN_M = 30;

/**
 * 超过 50 米：不画轨迹线，只画采样点或干脆不画。
 *
 * 依据：
 * · 本项目原有的采样门槛就是「accuracy > 50 米直接丢弃」（见 pages/sport 旧实现），
 *   即 50 米以上的点从未参与过计距；把它们连成线等于给一条从没被采信过的路径画路线。
 * · 两个相邻点各有 50 米误差时，100 米的真实位移可以被画成 0–200 米；
 *   线形已经没有路线含义，只能如实展示「采样点」。
 */
export const ACCURACY_LINE_MAX_M = 50;

/**
 * 等待精度收敛的上限：15 秒。
 *
 * 依据：GNSS 冷启动 TTFF 常见 5–30 秒；15 秒覆盖多数开阔地冷启动，
 * 又不至于让用户在楼下站着干等半分钟。超时不是「失败」，而是交给用户决定
 * 「仍要开始（低精度）」还是「放弃」——不静默硬记。
 */
export const CONVERGE_DEADLINE_MS = 15_000;

/**
 * 相邻有效点间隔超过 20 秒就断开轨迹段（不跨段连线）。
 *
 * 依据：采样间隔 5 秒；20 秒 = 连续丢 3 个点，通常意味着暂停、进隧道/地库
 * 或系统停止回调。跨过去画一条直线就是编路径。
 */
export const TRACK_SEGMENT_GAP_SEC = 20;

/** 计距时同样不跨 20 秒的缺口累加（缺口里的距离就是没测到）。 */
export const DISTANCE_GAP_SEC = 20;

/**
 * 各运动的合理速度上限（米/秒）。超过即判为 GPS 跳点，不参与计距与连线。
 *
 * · 跑步 8 m/s（28.8 km/h）：马拉松世界纪录约 5.7 m/s，8 m/s 留出冲刺/下坡余量，
 *   又能挡住城市里常见的 15–50 m/s 瞬移。
 * · 骑行 25 m/s（90 km/h）：业余下坡可到 20 m/s 左右；25 m/s 以上基本只能是跳点。
 * · 健走 3.5 m/s（12.6 km/h）：快走约 2 m/s，竞走上限约 4.2 m/s；3.5 m/s
 *   覆盖快走，同时把骑车/开车产生的跳点挡在外面。
 *
 * ⚠️ 三种类型各用各的上限，不要拿跑步的 8 m/s 一套套到骑行/健走。
 */
export const DRIFT_SPEED_CAP_MPS: Record<SportKind, number> = {
  run: 8,
  ride: 25,
  walk: 3.5
};

export function driftCapMps(kind: SportKind = 'run'): number {
  return DRIFT_SPEED_CAP_MPS[kind] ?? DRIFT_SPEED_CAP_MPS.run;
}

/* ------------------------------------------------------------------ */
/* 精度                                                                 */
/* ------------------------------------------------------------------ */

/** 把系统给的 accuracy 分档；没有精度（旧记录/系统不给）就是 unknown，不猜。 */
export function accuracyBand(acc: number | null | undefined): AccuracyBand {
  if (typeof acc !== 'number' || !Number.isFinite(acc) || acc <= 0) return 'unknown';
  if (acc > ACCURACY_LINE_MAX_M) return 'bad';
  if (acc > ACCURACY_WARN_M) return 'warn';
  return 'good';
}

/**
 * 一次记录的代表精度：所有带 accuracy 的采样的中位数。
 * 用中位数而不是最后一个点/最小值：中位数不被首尾的极端点带偏，
 * 也不会把「中途钻了一次桥洞」洗成「全程都很好」。
 */
export function medianAccuracyM(samples: SportPoint[]): number | null {
  const vals = (samples || [])
    .map((s) =>
      typeof s.acc === 'number' && Number.isFinite(s.acc) && s.acc > 0 ? s.acc : null
    )
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  if (vals.length === 0) return null;
  const mid = Math.floor(vals.length / 2);
  const median = vals.length % 2 === 1 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
  // 0.1 米足够展示；不要四舍五入成「±0 米」
  return Math.round(median * 10) / 10;
}

/** 记录的代表精度分档；旧记录/导入文件没有 acc ⇒ unknown（仍按实线显示，不冒充高精度）。 */
export function samplesBand(samples: SportPoint[]): AccuracyBand {
  return accuracyBand(medianAccuracyM(samples));
}

/* ------------------------------------------------------------------ */
/* 漂移与显示轨迹                                                       */
/* ------------------------------------------------------------------ */

/** 两点球面距离（米）。与 data/sport.ts 的 haversineM 同式；此处不 import 是为了
 *  让纯函数层不把 Taro 拖进来（门禁/脚本可直接加载）。 */
export function haversineM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/** 只读过滤：经纬度有效，且精度不差于画线门槛（旧记录没有 acc ⇒ 按未知处理，保留）。 */
export function filterTrackPoints(samples: SportPoint[]): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (const s of samples || []) {
    if (!s || !Number.isFinite(s.t)) continue;
    if (typeof s.lat !== 'number' || !Number.isFinite(s.lat)) continue;
    if (typeof s.lng !== 'number' || !Number.isFinite(s.lng)) continue;
    if (typeof s.acc === 'number' && Number.isFinite(s.acc) && s.acc > ACCURACY_LINE_MAX_M) {
      continue;
    }
    out.push({
      lat: s.lat,
      lng: s.lng,
      t: s.t,
      ...(typeof s.acc === 'number' && Number.isFinite(s.acc) && s.acc > 0 ? { acc: s.acc } : {})
    });
  }
  return out;
}

/**
 * 平滑只给画线用：1-2-1 加权平均，首尾点保持原值，点数与输入完全相同。
 * 不插值、不补点——画出来的每一段都对应真实采样点。
 */
export function smoothTrackPoints(points: TrackPoint[]): TrackPoint[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return { ...p };
    const a = points[i - 1];
    const b = points[i];
    const c = points[i + 1];
    return {
      ...p,
      lat: (a.lat + 2 * b.lat + c.lat) / 4,
      lng: (a.lng + 2 * b.lng + c.lng) / 4
    };
  });
}

/**
 * 把原始采样切成「可以连线」的段：
 * · 相邻点推出的速度超过该运动的合理上限 ⇒ 判为漂移，**不画、不参与连线**；
 *   并且不更新锚点 —— GPS 抖一下不会连带把下一个正常点也误杀；
 * · 与上一个有效点间隔超过 20 秒 ⇒ 另起一段，不跨缺口连线；
 * · 返回的 points 是过滤后的原始点，smoothed 只用于画线，两者点数相同。
 */
export function buildTrackSegments(
  samples: SportPoint[],
  kind: SportKind = 'run'
): TrackSegment[] {
  const cap = driftCapMps(kind);
  const pts = filterTrackPoints(samples);
  const segments: TrackPoint[][] = [];
  let cur: TrackPoint[] = [];
  let anchor: TrackPoint | null = null;

  for (const p of pts) {
    if (!anchor) {
      cur = [p];
      anchor = p;
      continue;
    }
    const dt = p.t - anchor.t;
    if (dt <= 0) continue; // 同一秒的重复点/时间回退：跳过，不制造线段
    if (dt > TRACK_SEGMENT_GAP_SEC) {
      if (cur.length) segments.push(cur);
      cur = [p];
      anchor = p;
      continue;
    }
    if (haversineM(anchor, p) / dt > cap) continue; // 漂移点：丢弃，锚点保持不变
    cur.push(p);
    anchor = p;
  }
  if (cur.length) segments.push(cur);

  return segments.map((points) => ({ points, smoothed: smoothTrackPoints(points) }));
}
