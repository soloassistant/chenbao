/**
 * 旅行推荐与方案生成（纯逻辑，无 Taro / React 依赖，门禁可直接跑）。
 *
 * ★ 诚实边界（改之前先读）：
 *   1. 推荐依据只有三件事：**当月是否最佳季节、兴趣标签是否匹配、预算区间**。
 *      不假装读过点评、不假装知道实时人流。
 *   2. 行程是**规则生成**：景点按顺序轮转、每天两到三个点，不声称是「AI 定制」。
 *   3. 预算里所有金额都是**估算区间的中值，不是报价**；票价、营业时间、预约状态、
 *      班次一律不进代码（见 UNVERIFIED_ITEMS），页面显式列成待核实清单。
 *   4. 风险矩阵给的是**定性等级 + 触发条件 + 应对**，不给伪精确的概率数字。
 *
 * 复用：城市坐标与直线距离复用省心买模块（config/sxmPlatforms.ts 的 CITY_GEO、
 * utils/sxmDecision.ts 的 greatCircleKm / modeVerdict）—— 同一份公开地理数据，
 * 不另起一套，避免两处口径漂移。票价模型仓内没有，**自建且标为估算**。
 */

import {
  TRAVEL_ORIGIN_CITIES,
  TRAVEL_ORIGIN_CITIES_EN,
  type RiskLevel,
  type TravelDestination,
  type TravelInterest,
  type TravelPace,
  type TravelRiskSeed,
  type TravelTier
} from '../data/travelDestinations';
import { CITY_GEO } from '../config/sxmPlatforms';
import { TRAVEL_CITY_EN } from '../data/travelCities';
import { greatCircleKm, modeVerdict } from './sxmDecision';

/**
 * 出发城市的英文名（英文模式下不许露出中文地名）。
 * 2026-12-10：出发地由 8 个 chip 放开成 48 城自由输入，只查 8 城对照表会让
 * 「南京/重庆/长沙…」在英文界面露出中文 —— 改为先查 48 城英文名，再退回旧表。
 * 仍取不到就退回原值：宁可显示中文地名，也不要显示空字符串（空 = 信息丢了）。
 */
export function originCityEn(city: string | null | undefined): string {
  if (!city) return '';
  return (
    TRAVEL_CITY_EN[city] ||
    (TRAVEL_ORIGIN_CITIES_EN as Record<string, string>)[city] ||
    city
  );
}

/** 目的地事实的核实时点（页面与导出的方案都要显示它）。 */
export const DATA_CHECKED_AT = '2026-11-20';

/**
 * 出行前**必须自行核实**的项 —— 这些每天都在变，刻意不进代码。
 * 页面单独列出来，避免用户以为「方案里的都准」。
 */
export const UNVERIFIED_ITEMS: { zh: string; en: string }[] = [
  { zh: '各景点门票价格与优惠票（学生/老人/免票政策各不相同）', en: 'Ticket prices and concession policies' },
  { zh: '景点开放时间与闭馆日（周一闭馆、节假日调整很常见）', en: 'Opening hours and closure days' },
  { zh: '需要预约的景点是否还有名额（放票即抢）', en: 'Whether bookable attractions still have slots' },
  { zh: '往返交通班次、票价与是否需要换乘', en: 'Transport schedules, fares and transfers' },
  { zh: '住宿实时价格与是否含早、能否免费取消', en: 'Live lodging prices, breakfast and cancellation terms' },
  { zh: '出行期间的天气与是否有灾害预警', en: 'Weather and any disaster warnings' }
];

export interface TravelRecommendation {
  dest: TravelDestination;
  score: number;
  /** 为什么推荐它：页面直接显示，不让用户猜 */
  reasonZh: string;
  reasonEn: string;
}

export interface DayPlanItem {
  slotZh: string;
  slotEn: string;
  textZh: string;
  textEn: string;
}

export interface DayPlan {
  day: number;
  titleZh: string;
  titleEn: string;
  items: DayPlanItem[];
}

/* ───────────────────────── 预算 ───────────────────────── */

/** 档位系数表。数字来源与口径见每项注释；**全部是估算参考，不是报价**。 */
export const TIER_RULES: Record<
  TravelTier,
  {
    /** 每间每晚（元）—— 按每 2 人一间计 */
    stayPerRoom: number;
    /** 每人每天餐饮（元） */
    foodPerPersonDay: number;
    /** 每人每天市内交通（元） */
    localPerPersonDay: number;
    /** 门票预算相对目的地基准值的倍数 */
    ticketFactor: number;
  }
> = {
  economy: { stayPerRoom: 220, foodPerPersonDay: 90, localPerPersonDay: 30, ticketFactor: 1 },
  comfort: { stayPerRoom: 420, foodPerPersonDay: 160, localPerPersonDay: 50, ticketFactor: 1.3 },
  premium: { stayPerRoom: 760, foodPerPersonDay: 280, localPerPersonDay: 80, ticketFactor: 1.8 }
};

export interface BudgetLine {
  key: 'transport' | 'stay' | 'food' | 'ticket' | 'local';
  labelZh: string;
  labelEn: string;
  /** 合计（元）。未计入时为 null —— 不用 0 冒充「不需要花」 */
  amount: number | null;
  perPerson: number | null;
  /** 占总计的比例 0..1 */
  share: number;
  /** 口径说明：这笔钱是怎么算出来的 */
  noteZh: string;
  noteEn: string;
}

export interface TransportEstimate {
  mode: 'train' | 'flight';
  modeZh: string;
  modeEn: string;
  distanceKm: number;
  /** 单程估算（元） */
  oneWay: number;
  /** 往返估算（元） */
  roundTrip: number;
  /** 估算可信度：高铁线路成熟度 / 是否有直飞 */
  confidence: 'high' | 'medium' | 'low';
  basisZh: string;
  basisEn: string;
}

export interface TravelBudget {
  days: number;
  people: number;
  tier: TravelTier;
  tierLabelZh: string;
  tierLabelEn: string;
  nights: number;
  rooms: number;
  transport: TransportEstimate | null;
  lines: BudgetLine[];
  total: number;
  perPerson: number;
  perDayPerPerson: number;
  /** 口径与限制说明 */
  caveatsZh: string[];
  caveatsEn: string[];
}

/**
 * 大交通估算。
 *
 * 规则（**估算，不是报价**；依据写在这里以便复算与质疑）：
 *  · 高铁/城际二等座 ≈ 0.45 元/km（全国多数线路落在 0.4–0.55 元/km），下限 30 元；
 *  · 国内经济舱单程 ≈ 400 + 0.35 元/km（用京沪、京蓉、沪深三亚等常见航线反推的量级）；
 *  · 选哪种方式沿用省心买模块的 modeVerdict（<900km 高铁，<1300km 两者相当，>1300km 飞机），
 *    「两者相当」时取估算价更低的一种并注明；
 *  · 旺季（目的地 peakMonths 命中）高铁 ×1.15、机票 ×1.35 —— 经验系数，未核实时价。
 */
export function estimateTransport(
  originCity: string | null | undefined,
  dest: TravelDestination,
  month: number
): TransportEstimate | null {
  if (!originCity) return null;
  const coord = CITY_GEO[originCity];
  if (!coord) return null;
  const km = greatCircleKm([coord[0], coord[1]], [dest.lat, dest.lon]);
  const railOne = Math.max(30, Math.round(km * 0.45));
  const airOne = Math.round(400 + km * 0.35);
  const verdict = modeVerdict(km).pick;
  const peak = dest.peakMonths.includes(month);
  const railPrice = Math.round(railOne * (peak ? 1.15 : 1));
  const airPrice = Math.round(airOne * (peak ? 1.35 : 1));

  let mode: 'train' | 'flight';
  let oneWay: number;
  if (verdict === 'rail') {
    mode = 'train';
    oneWay = railPrice;
  } else if (verdict === 'air') {
    mode = 'flight';
    oneWay = airPrice;
  } else {
    // 两者相当：取估算价更低的一种
    if (railPrice <= airPrice) {
      mode = 'train';
      oneWay = railPrice;
    } else {
      mode = 'flight';
      oneWay = airPrice;
    }
  }
  const confidence: 'high' | 'medium' | 'low' = km <= 1000 ? 'high' : km <= 2000 ? 'medium' : 'low';
  return {
    mode,
    modeZh: mode === 'train' ? '高铁/城际' : '飞机',
    modeEn: mode === 'train' ? 'Rail' : 'Flight',
    distanceKm: Math.round(km),
    oneWay,
    roundTrip: oneWay * 2,
    confidence,
    basisZh: `直线距离约 ${Math.round(km)} 公里，按${mode === 'train' ? '二等座 0.45 元/km' : '经济舱 400+0.35 元/km'}估算单程${oneWay} 元${peak ? '，含旺季上浮系数' : ''}；未核实时价。`,
    basisEn: `About ${Math.round(km)} km straight line; one-way estimated at ¥${oneWay}${peak ? ' including a peak-season factor' : ''}; not a live fare.`
  };}

/** 生成预算明细：分项 + 占比 + 合计 + 口径说明。 */
export function estimateBudget(
  dest: TravelDestination,
  days: number,
  people: number,
  tier: TravelTier,
  month: number,
  originCity: string | null
): TravelBudget {
  const d = Math.min(7, Math.max(1, Math.floor(days) || 1));
  const p = Math.max(1, Math.floor(people) || 1);
  const rule = TIER_RULES[tier];
  const nights = Math.max(0, d - 1);
  const rooms = Math.ceil(p / 2);
  const transport = estimateTransport(originCity, dest, month);

  const raw: Omit<BudgetLine, 'share'>[] = [
    {
      key: 'transport',
      labelZh: '大交通（往返）',
      labelEn: 'Transport (round trip)',
      amount: transport ? transport.roundTrip * p : null,
      perPerson: transport ? transport.roundTrip : null,
      noteZh: transport
        ? `${transport.modeZh}，${transport.basisZh}`
        : // 2026-12-10：境外出发（东京→杭州）不在国内估费模型里，不能写成「没选出发地」
          originCity
          ? '出发地在境外或不在国内估费模型内，大交通未估算，请按机票实际价格另算。'
          : '未选择出发城市，未估算大交通 —— 这部分预算缺口请自己补上。',
      noteEn: transport
        ? `${transport.modeEn}. ${transport.basisEn}`
        : originCity
          ? 'Origin is overseas or outside the domestic fare model, so transport is not estimated; add your actual flight cost.'
          : 'No origin city selected, so transport is not estimated — fill this gap yourself.'
    },
    {
      key: 'stay',
      labelZh: '住宿',
      labelEn: 'Lodging',
      amount: nights * rooms * rule.stayPerRoom,
      perPerson: Math.round((nights * rooms * rule.stayPerRoom) / p),
      noteZh: `${nights} 晚 × ${rooms} 间（按每 2 人一间）× ¥${rule.stayPerRoom}/间/晚（${tierLabelZh(tier)}档估算）`,
      noteEn: `${nights} nights × ${rooms} room(s) × ¥${rule.stayPerRoom}/room/night (${tierLabelEn(tier)} estimate)`
    },
    {
      key: 'food',
      labelZh: '餐饮',
      labelEn: 'Food',
      amount: d * p * rule.foodPerPersonDay,
      perPerson: d * rule.foodPerPersonDay,
      noteZh: `${d} 天 × ${p} 人 × ¥${rule.foodPerPersonDay}/人/天（${tierLabelZh(tier)}档估算，不含特色大餐）`,
      noteEn: `${d} days × ${p} people × ¥${rule.foodPerPersonDay}/person/day (${tierLabelEn(tier)} estimate)`
    },
    {
      key: 'ticket',
      labelZh: '门票',
      labelEn: 'Tickets',
      amount: Math.round(d * p * dest.ticketDaily * rule.ticketFactor),
      perPerson: Math.round(d * dest.ticketDaily * rule.ticketFactor),
      noteZh: `¥${dest.ticketDaily}/人/天基准 × ${rule.ticketFactor}（${tierLabelZh(tier)}档系数）；票价未核实，多数城市以免费景点为主，此项偏保守`,
      noteEn: `¥${dest.ticketDaily}/person/day base × ${rule.ticketFactor}; fares are not verified and many sights are free`
    },
    {
      key: 'local',
      labelZh: '市内交通',
      labelEn: 'Local transport',
      amount: d * p * rule.localPerPersonDay,
      perPerson: d * rule.localPerPersonDay,
      noteZh: `${d} 天 × ${p} 人 × ¥${rule.localPerPersonDay}/人/天（${tierLabelZh(tier)}档估算，按地铁/打车混合）`,
      noteEn: `${d} days × ${p} people × ¥${rule.localPerPersonDay}/person/day (${tierLabelEn(tier)} estimate)`
    }
  ];

  const total = raw.reduce((sum, line) => sum + (line.amount ?? 0), 0);
  const lines: BudgetLine[] = raw.map((line) => ({
    ...line,
    share: total > 0 && line.amount !== null ? line.amount / total : 0
  }));

  const peak = dest.peakMonths.includes(month);
  const caveatsZh = [
    '金额是估算区间中值，不是报价；实际支出随订票时间与淡旺季浮动。',
    '不含购物、纪念品、特种票（如索道/游船）与临时打车费。',
    transport
      ? '大交通按直线距离与票价系数推算，未核实时价；临近出发请以实际查询为准。'
      : originCity
        ? '出发地在境外，大交通未计入 —— 总价因此偏低，不要当成全包价。'
        : '未选择出发城市，大交通未计入 —— 总价因此偏低，不要当成全包价。',
    '门票价格、开放时间、预约名额均未核实，出发前逐项确认。'
  ];
  if (peak) caveatsZh.push(`${month} 月是该地旺季，住宿与机票通常明显上浮，预算建议再留 15% 机动。`);
  const caveatsEn = [
    'Amounts are mid-range estimates, not quotes.',
    'Excludes shopping, souvenirs, special tickets (cable cars, cruises) and ad-hoc taxis.',
    transport
      ? 'Transport is derived from straight-line distance and fare factors — live fares are not verified.'
      : originCity
        ? 'Overseas origin: transport is excluded, so the total is not all-inclusive.'
        : 'No origin city selected: transport is excluded, so the total is not all-inclusive.',
    'Ticket prices, opening hours and booking slots are not verified — confirm before departure.'
  ];
  if (peak) caveatsEn.push(`${month} is peak season here; allow another 15% as buffer.`);

  return {
    days: d,
    people: p,
    tier,
    tierLabelZh: tierLabelZh(tier),
    tierLabelEn: tierLabelEn(tier),
    nights,
    rooms,
    transport,
    lines,
    total,
    perPerson: Math.round(total / p),
    perDayPerPerson: Math.round(total / p / d),
    caveatsZh,
    caveatsEn
  };
}

export function tierLabelZh(tier: TravelTier): string {
  return tier === 'economy' ? '经济' : tier === 'comfort' ? '舒适' : '品质';
}
export function tierLabelEn(tier: TravelTier): string {
  return tier === 'economy' ? 'Economy' : tier === 'comfort' ? 'Comfort' : 'Premium';
}
export function paceLabelZh(pace: TravelPace): string {
  return pace === 'compact' ? '紧凑' : pace === 'balanced' ? '均衡' : '轻松';
}
export function paceLabelEn(pace: TravelPace): string {
  return pace === 'compact' ? 'Compact' : pace === 'balanced' ? 'Balanced' : 'Relaxed';
}

/* ───────────────────────── 推荐与行程 ───────────────────────── */

/** 按月份 + 兴趣排序推荐。分数规则显式写死，便于门禁复算。 */
export function recommendDestinations(
  destinations: TravelDestination[],
  month: number,
  interests: TravelInterest[],
  limit = 3
): TravelRecommendation[] {
  const picked = new Set(interests);
  const scored = destinations.map((dest) => {
    const inSeason = dest.bestMonths.includes(month);
    const matched = dest.interests.filter((i) => picked.has(i)).length;
    // 季节不符不是一票否决：淡季也能去，只是不排在最前
    const score = (inSeason ? 3 : 0) + matched * 2;
    const seasonZh = inSeason ? `${month} 月正是当地好时节` : `${month} 月不是最旺季，人少一些`;
    const matchZh = matched > 0 ? `，符合你选的 ${matched} 个偏好` : '，作为不同方向的选择';
    const seasonEn = inSeason ? `Month ${month} is a good season there` : `Month ${month} is off-peak, with fewer crowds`;
    const matchEn = matched > 0 ? `, matching ${matched} of your interests` : ', offered as a different direction';
    return {
      dest,
      score,
      reasonZh: `${seasonZh}${matchZh}`,
      reasonEn: `${seasonEn}${matchEn}`
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // 同分按名字固定排序，保证同一输入每次结果一致（不做随机，否则「每次刷新都不一样」）
    return a.dest.id.localeCompare(b.dest.id);
  });
  return scored.slice(0, Math.max(1, limit));
}

/** 每天安排的景点数：紧凑 3 / 均衡 3（首末日减）/ 轻松 2。 */
function spotsPerDay(pace: TravelPace, day: number, total: number): number {
  if (pace === 'relaxed') return 2;
  if (pace === 'balanced') return day === 1 || day === total ? 2 : 3;
  return 3;
}

/** 生成逐日行程：首日抵达 + 一个点，中间每天两到三个点，末日收尾 + 返程。 */
export function buildItinerary(dest: TravelDestination, days: number, pace: TravelPace = 'balanced'): DayPlan[] {
  const total = Math.min(7, Math.max(1, Math.floor(days) || 1));
  const spots = dest.highlights;
  const foods = dest.foods;
  const plans: DayPlan[] = [];
  let cursor = 0;
  const nextSpot = () => spots[cursor++ % spots.length];
  const nextFood = () => foods[cursor % foods.length];

  for (let day = 1; day <= total; day += 1) {
    const isFirst = day === 1;
    const isLast = day === total && total > 1;
    const items: DayPlanItem[] = [];
    const want = spotsPerDay(pace, day, total);

    if (isFirst) {
      items.push({
        slotZh: '上午',
        slotEn: 'Morning',
        textZh: '抵达、入住，先把行李放下',
        textEn: 'Arrive and check in—drop the bags first'
      });
      items.push({
        slotZh: '下午',
        slotEn: 'Afternoon',
        textZh: `${nextSpot()}，不赶行程，按体力走`,
        textEn: `${nextSpotEn(dest, cursor - 1)} at an easy pace`
      });
      items.push({
        slotZh: '晚上',
        slotEn: 'Evening',
        textZh: `附近吃${nextFood()}，早点休息`,
        textEn: `Try ${nextFoodEn(dest, cursor)} nearby, then rest early`
      });
    } else if (isLast) {
      items.push({
        slotZh: '上午',
        slotEn: 'Morning',
        textZh: `${nextSpot()}，留出拍照和闲逛的时间`,
        textEn: `${nextSpotEn(dest, cursor - 1)}—leave time for photos and wandering`
      });
      items.push({
        slotZh: '下午',
        slotEn: 'Afternoon',
        textZh: '回酒店取行李，按车次/航班时间返程',
        textEn: 'Pick up luggage and head back according to your train or flight'
      });
    } else {
      items.push({
        slotZh: '上午',
        slotEn: 'Morning',
        textZh: `${nextSpot()}（开门后一小时人最少）`,
        textEn: `${nextSpotEn(dest, cursor - 1)} (quietest in the first hour)`
      });
      if (want >= 3) {
        items.push({
          slotZh: '下午',
          slotEn: 'Afternoon',
          textZh: `${nextSpot()}，中间找个茶馆或咖啡歇脚`,
          textEn: `${nextSpotEn(dest, cursor - 1)}, with a tea or coffee break`
        });
      } else {
        items.push({
          slotZh: '下午',
          slotEn: 'Afternoon',
          textZh: '留白：茶馆、咖啡馆或书店，慢一点',
          textEn: 'Slow afternoon: a teahouse, café or bookshop'
        });
      }
      items.push({
        slotZh: '晚上',
        slotEn: 'Evening',
        textZh: `晚饭吃${nextFood()}`,
        textEn: `Dinner: ${nextFoodEn(dest, cursor)}`
      });
    }

    plans.push({
      day,
      titleZh: isFirst ? '抵达与安顿' : isLast ? '收尾与返程' : `第 ${day} 天`,
      titleEn: isFirst ? 'Arrive and settle in' : isLast ? 'Wrap up and head home' : `Day ${day}`,
      items
    });
  }
  return plans;
}

function nextSpotEn(dest: TravelDestination, index: number): string {
  const i = ((index % dest.highlightsEn.length) + dest.highlightsEn.length) % dest.highlightsEn.length;
  return dest.highlightsEn[i];
}

function nextFoodEn(dest: TravelDestination, index: number): string {
  const i = ((index % dest.foodsEn.length) + dest.foodsEn.length) % dest.foodsEn.length;
  return dest.foodsEn[i];
}

/* ───────────────────────── 风险矩阵 ───────────────────────── */

export interface TravelRisk extends TravelRiskSeed {
  /** destination=目的地固有 / universal=所有出行都有 / dynamic=由本次参数触发 */
  scope: 'destination' | 'universal' | 'dynamic';
}

const LEVEL_ORDER: Record<RiskLevel, number> = { high: 0, medium: 1, low: 2 };

/** 通用风险：任何一次出行都会遇到的那几类。 */
const UNIVERSAL_RISKS: TravelRiskSeed[] = [
  {
    id: 'uni-transport-delay',
    level: 'medium',
    probability: 'medium',
    titleZh: '交通延误与取消',
    titleEn: 'Transport delays and cancellations',
    impactZh: '打乱首日安排，返程赶不上会直接影响后续行程',
    impactEn: 'Shifts the first day and a missed return leg breaks the rest of the trip',
    actionZh: '往返都选可改签的车次/航班，返程当天不安排硬时间点',
    actionEn: 'Book refundable legs and leave no hard bookings on return day',
    triggerZh: '恶劣天气、节假日客流、设备故障',
    triggerEn: 'Severe weather, holiday crowds or equipment failure'
  },
  {
    id: 'uni-budget-overrun',
    level: 'medium',
    probability: 'high',
    titleZh: '预算超支',
    titleEn: 'Budget overrun',
    impactZh: '临时打车、升级餐饮、纪念品是最常见的超支来源',
    impactEn: 'Ad-hoc taxis, nicer meals and souvenirs are the usual culprits',
    actionZh: '按明细表分项设上限，每天留 10% 机动额度',
    actionEn: 'Cap each budget line and keep a 10% daily buffer',
    triggerZh: '天气变化导致改签、临时加景点',
    triggerEn: 'Weather changes forcing rebooking or extra stops'
  },
  {
    id: 'uni-booking-missed',
    level: 'medium',
    probability: 'medium',
    titleZh: '需要预约的景点没约上',
    titleEn: 'Missed bookings for timed-entry sights',
    impactZh: '到了现场进不去，人已经到那儿了',
    impactEn: 'You arrive and are turned away',
    actionZh: '每个目的地准备 2 个备选景点，T-7 未约到就启用',
    actionEn: 'Keep two backup sights per destination and switch at T-7',
    triggerZh: '放票即抢的名额在出行前 1–2 周售罄',
    triggerEn: 'Slots for popular timed-entry sights sell out one to two weeks out'
  },
  {
    id: 'uni-weather-change',
    level: 'medium',
    probability: 'medium',
    titleZh: '天气突变导致行程作废',
    titleEn: 'Weather changes void a day',
    impactZh: '户外景点无法进行，一整天落空',
    impactEn: 'Outdoor plans fall through and the day is wasted',
    actionZh: '每天准备一个室内备选（博物馆/展馆/商场），行程里写清楚',
    actionEn: 'Keep one indoor backup per day and write it into the plan',
    triggerZh: '连续降雨、大风、极端高温',
    triggerEn: 'Continuous rain, strong wind or extreme heat'
  },
  {
    id: 'uni-documents',
    level: 'low',
    probability: 'low',
    titleZh: '证件与保险遗漏',
    titleEn: 'Missing documents or insurance',
    impactZh: '无法乘车入场；出险没有保障',
    impactEn: 'No transport or entry; no coverage if something goes wrong',
    actionZh: '出发前核对证件有效期与保单，截图存手机',
    actionEn: 'Check ID validity and policy details, and keep screenshots on your phone',
    triggerZh: '证件过期、忘带保单',
    triggerEn: 'Expired ID or a missing policy'
  }
];

/**
 * 组装风险矩阵：通用 + 目的地固有（按月份过滤）+ 本次参数触发。
 * 排序按等级（高 → 低），同等级按 id 稳定排序，保证同一输入每次结果一致。
 */
export function buildRisks(
  dest: TravelDestination,
  month: number,
  days: number,
  people: number,
  tier: TravelTier
): TravelRisk[] {
  const risks: TravelRisk[] = [];

  for (const r of UNIVERSAL_RISKS) risks.push({ ...r, scope: 'universal' });

  for (const r of dest.risks) {
    if (r.months && !r.months.includes(month)) continue;
    risks.push({ ...r, scope: 'destination' });
  }

  if (!dest.bestMonths.includes(month)) {
    risks.push({
      id: 'dyn-off-season',
      level: 'low',
      probability: 'high',
      scope: 'dynamic',
      titleZh: '淡季出行：价格低但部分项目可能限流',
      titleEn: 'Off-season: cheaper, but some sites restrict access',
      impactZh: '个别景点与体验项目在淡季缩减或不开放',
      impactEn: 'A few sights or programmes scale back out of season',
      actionZh: '出发前确认想去的项目淡季是否开放',
      actionEn: 'Confirm your must-do items run in the off-season',
      triggerZh: `出发月 ${month} 不在最佳月份之列`,
      triggerEn: `Departure month ${month} is outside the best months`
    });
  }

  if (dest.peakMonths.includes(month)) {
    risks.push({
      id: 'dyn-peak-season',
      level: 'medium',
      probability: 'high',
      scope: 'dynamic',
      titleZh: '旺季溢价与人流',
      titleEn: 'Peak-season premiums and crowds',
      impactZh: '住宿与交通上浮，热门点位排队时间长',
      impactEn: 'Lodging and transport cost more, popular stops queue longer',
      actionZh: '提前一个月订房与车票，热门景点按分时段预约',
      actionEn: 'Book a month ahead and use timed entry for popular sights',
      triggerZh: `出发月 ${month} 属于旺季`,
      triggerEn: `Departure month ${month} is peak season`
    });
  }

  if (days >= 5) {
    risks.push({
      id: 'dyn-long-trip-fatigue',
      level: 'medium',
      probability: 'medium',
      scope: 'dynamic',
      titleZh: '长线疲劳',
      titleEn: 'Fatigue on a longer trip',
      impactZh: '后半程效率下降，景点变成打卡',
      impactEn: 'The back half slows down and stops become box-ticking',
      actionZh: '把最想去的放在前三天，留一天机动',
      actionEn: 'Front-load the must-sees and keep one spare day',
      triggerZh: `行程 ${days} 天`,
      triggerEn: `A ${days}-day itinerary`
    });
  }

  if (people >= 4) {
    risks.push({
      id: 'dyn-group-coordination',
      level: 'low',
      probability: 'medium',
      scope: 'dynamic',
      titleZh: '多人同行协调',
      titleEn: 'Coordinating a group',
      impactZh: '集合时间与分头行动容易扯皮，行程被等待拖慢',
      impactEn: 'Waiting for each other eats into the day',
      actionZh: '约定集合点与「走散了就到下一个点会合」的规则',
      actionEn: 'Agree a meeting point and a "meet at the next stop" rule',
      triggerZh: `同行 ${people} 人`,
      triggerEn: `${people} travellers`
    });
  }

  if (tier === 'premium') {
    risks.push({
      id: 'dyn-premium-price',
      level: 'low',
      probability: 'medium',
      scope: 'dynamic',
      titleZh: '品质档价格波动更大',
      titleEn: 'Premium tier is more price-sensitive',
      impactZh: '旺季或临期订房时品质档涨幅远高于经济档',
      impactEn: 'Late or peak-season premium rates move much more than economy ones',
      actionZh: '价格不可接受就降一档，或提前锁定可免费取消的房',
      actionEn: 'Drop a tier if it fails your ceiling, or lock a refundable rate',
      triggerZh: '旺季或临期订房',
      triggerEn: 'Peak season or late booking'
    });
  }

  return risks.sort((a, b) => {
    const d = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level];
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
}

/* ───────────────────────── 行前清单 ───────────────────────── */

export type ChecklistPhase = 'T-14' | 'T-7' | 'T-1' | 'D0';

export interface ChecklistItem {
  id: string;
  phase: ChecklistPhase;
  textZh: string;
  textEn: string;
}

/** 行前清单：按 T-14 / T-7 / T-1 / 当日 四个里程碑分组。 */
export function buildChecklist(
  dest: TravelDestination,
  days: number,
  people: number,
  originCity: string | null
): ChecklistItem[] {
  const items: ChecklistItem[] = [
    { id: 'T14-book-transport', phase: 'T-14', textZh: '订好往返大交通，尽量选可改签的车次/航班', textEn: 'Book the return transport, preferably refundable' },
    { id: 'T14-book-stay', phase: 'T-14', textZh: '订住宿（先订可免费取消的，确认后再决定去不去）', textEn: 'Book lodging (refundable first, decide later)' },
    { id: 'T14-list-booking', phase: 'T-14', textZh: '列出需要预约的景点清单，确认放票时间', textEn: 'List the sights that need booking and when slots open' },
    { id: 'T7-check-weather', phase: 'T-7', textZh: '看一次出行当天的天气与灾害预警', textEn: 'Check the forecast and any warnings for the travel dates' },
    { id: 'T7-do-bookings', phase: 'T-7', textZh: '完成所有预约抢票，没约到就启用备选景点', textEn: 'Complete every booking; switch to backups when sold out' },
    { id: 'T7-documents', phase: 'T-7', textZh: '核对证件有效期、购买旅行保险并截图保单', textEn: 'Check ID validity, buy travel insurance and screenshot the policy' },
    { id: 'T1-pack', phase: 'T-1', textZh: '收拾行李：证件、充电宝、常用药、防晒、雨具', textEn: 'Pack: ID, power bank, medication, sun protection, rain gear' },
    { id: 'T1-save-proof', phase: 'T-1', textZh: '把车票、订单、预约码截图存到手机离线可看', textEn: 'Screenshot tickets, bookings and reservation codes for offline access' },
    { id: 'T1-transfer', phase: 'T-1', textZh: '确认首日接驳方式与集合点', textEn: 'Confirm first-day transfer and the meeting point' },
    { id: 'D0-id', phase: 'D0', textZh: '带好身份证与订单信息', textEn: 'Bring your ID and the booking details' },
    { id: 'D0-arrive-early', phase: 'D0', textZh: '提前 60–90 分钟到车站/机场', textEn: 'Arrive at the station or airport 60–90 minutes early' },
    { id: 'D0-first-stop', phase: 'D0', textZh: '出门前再看一次天气，决定首站要不要换', textEn: 'Check the weather one last time and swap the first stop if needed' }
  ];

  for (const c of dest.checklist) {
    items.push({ id: `dest-${dest.id}-${c.en.slice(0, 12)}`, phase: 'T-7', textZh: c.zh, textEn: c.en });
  }

  if (originCity) {
    items.push({
      id: 'T14-origin',
      phase: 'T-14',
      textZh: `确认从${originCity}出发的班次衔接（换乘等待时间留够）`,
      textEn: `Check connections for the departure from ${originCityEn(originCity)}`
    });
  }
  if (people >= 4) {
    items.push({
      id: 'T1-group-rule',
      phase: 'T-1',
      textZh: '和同行的人约定集合点与走散后的会合规则',
      textEn: 'Agree a meeting point and a rule for splitting up'
    });
  }
  if (days >= 5) {
    items.push({
      id: 'T7-buffer-day',
      phase: 'T-7',
      textZh: '留一天机动：把可取消的项目放在机动日附近',
      textEn: 'Keep a buffer day and put refundable bookings near it'
    });
  }

  return items;
}

/* ───────────────────────── 导出文本 ───────────────────────── */

export interface TravelPlan {
  dest: TravelDestination;
  days: number;
  people: number;
  tier: TravelTier;
  pace: TravelPace;
  month: number;
  originCity: string | null;
  plans: DayPlan[];
  budget: TravelBudget;
  risks: TravelRisk[];
  checklist: ChecklistItem[];
}

/**
 * 解析「出发日期」YYYY-MM-DD（2026-12-03）。
 *
 * 为什么不能直接 `new Date(input)`：`2026-02-30` 会被静默进位成 3 月 2 日、
 * `2026-13-01` 会变成 2027-01-01 —— 用户看着自己填的日期，日历里却写到了别的日子。
 * 这里严格到**逐字段回比**，只有真实存在的日期才放行；返回时间已归一到当天 09:00。
 */
export function parseStartDate(input: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(input || '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  dt.setHours(9, 0, 0, 0);
  return dt;
}

/* ---------------- 行前清单状态 + 日历去重（2026-12-03） ---------------- */

/**
 * 行前清单的本地状态：**按目的地隔离** —— `{ destId: { itemId: true } }`。
 *
 * 为什么必须隔离：清单里既有「订大交通」这类通用项，也有目的地专属项。
 * 旧实现是一个扁平 map，用户勾完厦门再切到成都，成都清单上仍带着厦门的勾 ——
 * 两趟行程的进度混成一份，用户会以为「成都的票已经订了」。
 *
 * 旧数据（扁平 `{itemId:true}`）归一后挂在 `''` 这个临时键下：
 * 读取时作为兜底显示，**第一次勾选时并入当前目的地并删除临时键**，不丢用户的勾。
 */
export type ChecklistState = Record<string, Record<string, boolean>>;

/** 存储读回后的归一：只保留布尔值，兼容旧版扁平结构（挂到 `''`）。 */
export function normalizeChecklistState(raw: unknown): ChecklistState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ChecklistState = {};
  const legacy: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner: Record<string, boolean> = {};
      for (const [ik, iv] of Object.entries(v as Record<string, unknown>)) {
        if (typeof iv === 'boolean') inner[ik] = iv;
      }
      out[k] = inner;
    } else if (typeof v === 'boolean') {
      legacy[k] = v;
    }
  }
  if (Object.keys(legacy).length > 0) out[''] = legacy;
  return out;
}

/** 某个目的地当前该显示的勾选：优先自己的，没有就退回旧版遗留。 */
export function checklistFor(state: ChecklistState, destId: string): Record<string, boolean> {
  const own = state[destId] || {};
  if (Object.keys(own).length > 0) return own;
  return state[''] || {};
}

/** 勾选/取消某一项：只改这个目的地，其它目的地原样保留；旧版遗留首次写入时并入。 */
export function toggleChecklist(state: ChecklistState, destId: string, itemId: string): ChecklistState {
  const merged = { ...(state[''] || {}), ...(state[destId] || {}) };
  const next: ChecklistState = { ...state, [destId]: { ...merged, [itemId]: !merged[itemId] } };
  delete next[''];
  return next;
}

/**
 * 加入日历时按「标题 + 开始时间」判重：连点两次不该把同一段行程写两遍。
 * 返回应当新增的 incoming 下标（保持原顺序；同一批内部的重复也只保留第一条）。
 */
export function pickNewEventIndexes(
  existing: Array<{ title: string; startTime: string }>,
  incoming: Array<{ title: string; startTime: string }>
): number[] {
  const seen = new Set(existing.map((e) => `${e.title}|${e.startTime}`));
  const out: number[] = [];
  incoming.forEach((e, i) => {
    const key = `${e.title}|${e.startTime}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(i);
  });
  return out;
}

/** 把整份方案转成可复制文本（分享/导出用，不依赖页面组件）。 */
export function planToText(plan: TravelPlan, lang: 'zh' | 'en'): string {
  const zh = lang === 'zh';
  const { dest, plans, budget, risks, checklist } = plan;
  const lines: string[] = [];

  lines.push(zh ? `${dest.name} · ${plan.days} 天行程方案` : `${dest.nameEn} · ${plan.days}-day travel plan`);
  lines.push(
    zh
      ? `出发：${plan.originCity ?? '未指定'} ｜ 月份：${plan.month} ｜ 人数：${plan.people} ｜ 档位：${budget.tierLabelZh} ｜ 节奏：${paceLabelZh(plan.pace)}`
      : `From: ${plan.originCity ? originCityEn(plan.originCity) : 'not set'} | Month: ${plan.month} | People: ${plan.people} | Tier: ${budget.tierLabelEn} | Pace: ${paceLabelEn(plan.pace)}`
  );
  lines.push(
    zh
      ? `预算估算：合计约 ¥${budget.total}（人均约 ¥${budget.perPerson}，人均每天约 ¥${budget.perDayPerPerson}）`
      : `Budget estimate: about ¥${budget.total} total (¥${budget.perPerson} per person, ¥${budget.perDayPerPerson} per person per day)`
  );
  lines.push(zh ? '※ 金额为估算区间中值，不是报价。' : '※ Amounts are mid-range estimates, not quotes.');
  lines.push('');

  lines.push(zh ? '【行程】' : '[Itinerary]');
  for (const day of plans) {
    lines.push(zh ? day.titleZh : day.titleEn);
    for (const item of day.items) {
      lines.push(`  ${zh ? item.slotZh : item.slotEn}: ${zh ? item.textZh : item.textEn}`);
    }
  }
  lines.push('');

  lines.push(zh ? '【预算明细】' : '[Budget breakdown]');
  for (const line of budget.lines) {
    const amount = line.amount === null ? (zh ? '未计入' : 'not counted') : `¥${line.amount}`;
    lines.push(`  ${zh ? line.labelZh : line.labelEn}：${amount}（${zh ? line.noteZh : line.noteEn}）`);
  }
  lines.push(zh ? `  合计：¥${budget.total}（人均 ¥${budget.perPerson}）` : `  Total: ¥${budget.total} (¥${budget.perPerson} per person)`);
  lines.push('');

  lines.push(zh ? '【风险矩阵】' : '[Risk matrix]');
  for (const risk of risks) {
    lines.push(
      zh
        ? `  [${risk.level === 'high' ? '高' : risk.level === 'medium' ? '中' : '低'}] ${risk.titleZh}｜影响：${risk.impactZh}｜应对：${risk.actionZh}｜触发：${risk.triggerZh}`
        : `  [${risk.level}] ${risk.titleEn} | Impact: ${risk.impactEn} | Action: ${risk.actionEn} | Trigger: ${risk.triggerEn}`
    );
  }
  lines.push('');

  lines.push(zh ? '【行前清单】' : '[Pre-travel checklist]');
  for (const phase of ['T-14', 'T-7', 'T-1', 'D0'] as ChecklistPhase[]) {
    const phaseItems = checklist.filter((i) => i.phase === phase);
    if (phaseItems.length === 0) continue;
    lines.push(`  ${phase}:`);
    for (const item of phaseItems) lines.push(`    - ${zh ? item.textZh : item.textEn}`);
  }
  lines.push('');

  lines.push(zh ? '【出行前须自行核实】' : '[Verify before departure]');
  for (const item of UNVERIFIED_ITEMS) lines.push(`  - ${zh ? item.zh : item.en}`);
  lines.push(
    zh
      ? `（目的地事实核实时点：${DATA_CHECKED_AT}；天气来自实时接口，页面显示取数时间）`
      : `(Destination facts checked at ${DATA_CHECKED_AT}; weather comes from a live API with its fetch time shown)`
  );

  return lines.join('\n');
}

/** 出发地候选（供页面渲染）。 */
export { TRAVEL_ORIGIN_CITIES };
