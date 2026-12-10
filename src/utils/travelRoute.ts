/**
 * 旅行页「这一段路」的估算（2026-12-10，纯逻辑，无 Taro / React / 网络依赖）。
 *
 * ★ 为什么是估算、而不是车次/航班/票价：
 *   本仓没有接任何地图或出行服务（无 key、无实时线路数据）。能确定拿到的只有
 *   两城中心坐标与由此算出的**直线距离**。因此这里只做两件事：
 *     ① 直线距离（大圆距离，公开地理数据）；
 *     ② 按**写死的经验系数**给出门到门耗时粗估（系数来自 sxmDecision.estimateModes，
 *        原值移植自省心买模块：铁路 250 km/h 含停站 + 0.5h，飞机 700 km/h + 3h 机场时间）。
 *   **不产出**车次、航班号、票价、精确到分钟的行程 —— 那些必须有实时数据源才能说。
 *
 * ★ 为什么有例外表：把「铁路 250 km/h」套到进藏、进疆、跨海线路会算出**明显错误**的耗时
 *   （北京→拉萨实际铁路 40 小时量级，按公式只有 10 小时）。这些线路要么不给铁路耗时，
 *   要么直接说明「无直达铁路」。宁可少给一个数，也不给一个会被一眼看穿的数。
 */
import { findTravelCity, type TravelCity } from '../data/travelCities';
import { greatCircleKm, estimateModes, modeVerdict } from './sxmDecision';

export type RoutePick = 'rail' | 'air' | 'tie' | 'short';
export type RailCaveat = 'slow' | 'none';

export interface TravelRoute {
  origin: TravelCity;
  dest: TravelCity;
  /** 直线距离（公里，按 10 公里取整） */
  km: number;
  sameCity: boolean;
  /** 铁路门到门粗估（小时）；例外线路为 null（不拿公式硬套） */
  railHours: number | null;
  /** 铁路例外：slow = 有铁路但明显慢于高铁；none = 无直达铁路 */
  railCaveat: RailCaveat | null;
  /** 飞机门到门粗估（小时）；300 公里以内不提供（短途飞机不现实） */
  airHours: number | null;
  /** 推荐走法：rail / air / tie = 两者接近 / short = 短途，本页不估算公路 */
  pick: RoutePick;
}

/** 这些城市之间的铁路无法按「高铁速度」估算（见文件头）。 */
const HAINAN = new Set(['海口', '三亚']);

function railCaveatOf(a: string, b: string): RailCaveat | null {
  if (a === '中国澳门' || b === '中国澳门') return 'none';
  if (a === '中国台北' || b === '中国台北') return 'none';
  if (a === '拉萨' || b === '拉萨') return 'slow';
  if (a === '乌鲁木齐' || b === '乌鲁木齐') return 'slow';
  // 海南岛内（海口↔三亚）是环岛高铁，按正常速度；跨海进出才慢。
  const touchesHainan = HAINAN.has(a) || HAINAN.has(b);
  if (touchesHainan && !(HAINAN.has(a) && HAINAN.has(b))) return 'slow';
  return null;
}

/**
 * 生成一段路的估算。任一城市不在坐标表里 → null（页面必须明说，不许拿默认值顶）。
 */
export function buildTravelRoute(
  originZh: string | null | undefined,
  destZh: string | null | undefined
): TravelRoute | null {
  const origin = findTravelCity(String(originZh ?? ''));
  const dest = findTravelCity(String(destZh ?? ''));
  if (!origin || !dest) return null;

  if (origin.zh === dest.zh) {
    return {
      origin,
      dest,
      km: 0,
      sameCity: true,
      railHours: null,
      railCaveat: null,
      airHours: null,
      pick: 'short'
    };
  }

  const raw = greatCircleKm([origin.lat, origin.lon], [dest.lat, dest.lon]);
  const km = Math.max(1, Math.round(raw / 10) * 10);
  const caveat = railCaveatOf(origin.zh, dest.zh);
  const modes = estimateModes(raw);
  const railHours = caveat ? null : modes.rail;
  const airHours = km >= 300 ? modes.air : null;

  let pick: RoutePick;
  if (!airHours && caveat === 'none') {
    // 短途 + 无直达铁路（如广州→澳门）：本页不给公路耗时，只提示短途。
    pick = 'short';
  } else if (caveat && km >= 500) {
    // 铁路明显慢于高铁的线路，不按公式推荐铁路。
    pick = 'air';
  } else if (!airHours) {
    pick = 'rail';
  } else {
    const verdict = modeVerdict(raw).pick;
    pick = verdict === 'rail' ? 'rail' : verdict === 'air' ? 'air' : 'tie';
  }

  return { origin, dest, km, sameCity: false, railHours, railCaveat: caveat, airHours, pick };
}
