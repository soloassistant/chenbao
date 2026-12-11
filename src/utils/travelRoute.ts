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
 * ★ 2026-12-10 新增「跨境」口径（全球城市表落地后必须有，否则会算出一个假数字）：
 *   跨境（含境外任一端的城市对）**只给飞行估算**，铁路行整行不出现 ——
 *   拿「高铁 250 km/h」去估「北京→东京」这种线路，数学上就能算出 8 小时，
 *   而现实里根本没有这条铁路。铁路数字只在**确实有铁路的境内线路**上出现。
 *   进出藏/疆、跨海、港澳台的例外表保持原样（境内）。
 */
import { DOMESTIC_COUNTRY_GROUP, findTravelCity, type TravelCity } from '../data/travelCities';
import { greatCircleKm, estimateModes, modeVerdict } from './sxmDecision';

export type RoutePick = 'rail' | 'air' | 'tie' | 'short';
export type RailCaveat = 'slow' | 'none';
/** domestic = 境内（含港澳台）；cross-border = 任一端在境外 */
export type RouteScope = 'domestic' | 'cross-border';

export interface TravelRoute {
  origin: TravelCity;
  dest: TravelCity;
  /** 直线距离（公里，按 10 公里取整） */
  km: number;
  sameCity: boolean;
  scope: RouteScope;
  /** 铁路门到门粗估（小时）；例外线路与**跨境**为 null（不拿公式硬套） */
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

/** 港澳台与大陆同属一个出行范围；其余任一端在境外即为跨境。 */
export function isCrossBorder(origin: TravelCity, dest: TravelCity): boolean {
  const a = DOMESTIC_COUNTRY_GROUP.has(origin.country);
  const b = DOMESTIC_COUNTRY_GROUP.has(dest.country);
  return !(a && b);
}

/**
 * 页面要不要显示「铁路」这一行。
 * 跨境一行都不显示 —— 不是「显示成 0」也不是「写无直达铁路」：后者会让读者以为
 * 只是没有直达车，而真实情况是这条铁路不存在（公式却算得出一个数）。
 * 门禁 A39/A43 会同时钉逻辑与页面接线。
 */
export function showsRailRow(route: TravelRoute | null | undefined): boolean {
  return Boolean(route) && route!.scope === 'domestic';
}

function asCity(input: TravelCity | string | null | undefined): TravelCity | null {
  if (!input) return null;
  if (typeof input === 'string') return findTravelCity(input);
  return input.zh ? input : null;
}

/**
 * 生成一段路的估算。任一城市认不出 → null（页面必须明说，不许拿默认值顶）。
 * 入参可以是城市对象（页面用），也可以是老 48 城的中文名（门禁/旧调用用）。
 */
export function buildTravelRoute(
  originInput: TravelCity | string | null | undefined,
  destInput: TravelCity | string | null | undefined
): TravelRoute | null {
  const origin = asCity(originInput);
  const dest = asCity(destInput);
  if (!origin || !dest) return null;

  const scope: RouteScope = isCrossBorder(origin, dest) ? 'cross-border' : 'domestic';

  if (origin.zh === dest.zh) {
    return {
      origin,
      dest,
      km: 0,
      sameCity: true,
      scope,
      railHours: null,
      railCaveat: null,
      airHours: null,
      pick: 'short'
    };
  }

  const raw = greatCircleKm([origin.lat, origin.lon], [dest.lat, dest.lon]);
  const km = Math.max(1, Math.round(raw / 10) * 10);
  const modes = estimateModes(raw);
  const airHours = km >= 300 ? modes.air : null;

  // 跨境：铁路整行不给（公式在这里会算出一条不存在的铁路）
  if (scope === 'cross-border') {
    return {
      origin,
      dest,
      km,
      sameCity: false,
      scope,
      railHours: null,
      railCaveat: null,
      airHours,
      pick: airHours ? 'air' : 'short'
    };
  }

  const caveat = railCaveatOf(origin.zh, dest.zh);
  const railHours = caveat ? null : modes.rail;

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

  return { origin, dest, km, sameCity: false, scope, railHours, railCaveat: caveat, airHours, pick };
}
