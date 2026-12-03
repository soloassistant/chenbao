/**
 * 旅行目的地事实库（核实时点：2026-11-20）。
 *
 * ★ 诚实边界分三层，页面按这三层分别标注，不要混为一谈：
 *   ① **稳定事实**（城市 / 区域 / 最佳月份 / 典型景点 / 当地食物）—— 长期不变，可放心复用；
 *   ② **预算参考**（人均日均、日均门票）—— **估算区间，不是报价**，出行前必须自行核对；
 *   ③ **未核实项**（票价 / 营业时间 / 预约状态 / 班次 / 实时房价）—— **刻意不写进代码**，
 *      页面显式列成「出行前须自行确认」清单（见 travelPlan.ts 的 UNVERIFIED_ITEMS）。
 *
 * 为什么票价不进代码：门票、住宿、机票每天都在变，写死等于让用户拿旧信息做决定，
 * 而一个「看起来很精确」的旧数字比一句「请自行核对」更有害。
 *
 * 坐标为城市中心近似值（公开地理数据），仅用于算直线距离进而判断交通方式，
 * 不用于任何定位或导航用途。
 */

import type { TravelScene } from '@/utils/travelScene';

export type TravelInterest = 'food' | 'nature' | 'culture' | 'family' | 'photo';
/** 行程节奏：紧凑（多点）/ 均衡（默认）/ 轻松（少点，留白） */
export type TravelPace = 'compact' | 'balanced' | 'relaxed';
/** 预算档位：经济 / 舒适 / 品质 */
export type TravelTier = 'economy' | 'comfort' | 'premium';
/** 风险等级与发生概率（定性，不给伪精确的数字概率） */
export type RiskLevel = 'high' | 'medium' | 'low';
export type RiskProbability = 'high' | 'medium' | 'low';

/** 目的地固有风险（含季节性）。months 缺省 = 全年命中。 */
export interface TravelRiskSeed {
  id: string;
  level: RiskLevel;
  probability: RiskProbability;
  /** 仅这些月份命中；缺省表示全年都成立 */
  months?: number[];
  titleZh: string;
  titleEn: string;
  impactZh: string;
  impactEn: string;
  actionZh: string;
  actionEn: string;
  /** 触发条件：什么情况下这条风险真的会发生 */
  triggerZh: string;
  triggerEn: string;
}

export interface TravelDestination {
  id: string;
  name: string;
  nameEn: string;
  region: string;
  regionEn: string;
  lat: number;
  lon: number;
  /** 最佳出行月份（1-12） */
  bestMonths: number[];
  /** 旺季月份：住宿 / 交通价格与人流上浮 */
  peakMonths: number[];
  interests: TravelInterest[];
  /** 示意图场景（2026-12-03）：本地生成的抽象插画，明确标注「非实拍」，不是照片 */
  scene: TravelScene;
  /** 人均每天大致花费（元）：住宿 + 餐饮 + 门票 + 市内交通，**不含大交通**，区间中值，非报价 */
  budgetPerDay: number;
  /** 典型景点，行程生成时轮转使用 */
  highlights: string[];
  highlightsEn: string[];
  /** 当地食物，写进每日行程 */
  foods: string[];
  foodsEn: string[];
  /** 一条实用提醒 */
  tip: string;
  tipEn: string;
  /** 预约 / 闭馆等硬规则 —— 最容易踩坑、也最常变的一类，出发前必须复核 */
  bookingNote: string;
  bookingNoteEn: string;
  /** 日均门票预算（元/人/天，估算；多数城市以免费景点为主，故取值偏低） */
  ticketDaily: number;
  /** 目的地固有风险 */
  risks: TravelRiskSeed[];
  /** 目的地特有的行前事项 */
  checklist: { zh: string; en: string }[];
}

export const TRAVEL_DESTINATIONS: TravelDestination[] = [
  {
    id: 'hangzhou',
    scene: 'water',
    name: '杭州',
    nameEn: 'Hangzhou',
    region: '浙江',
    regionEn: 'Zhejiang',
    lat: 30.2741,
    lon: 120.1551,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [4, 5, 10],
    interests: ['nature', 'culture', 'photo', 'food'],
    budgetPerDay: 520,
    highlights: ['西湖', '灵隐寺', '龙井村', '西溪湿地', '南宋御街'],
    highlightsEn: ['West Lake', 'Lingyin Temple', 'Longjing Village', 'Xixi Wetland', 'Southern Song Imperial Street'],
    foods: ['片儿川', '西湖醋鱼', '葱包桧'],
    foodsEn: ['Pian Er Chuan noodles', 'West Lake fish', 'Cong Bao Hui'],
    tip: '西湖边步行与骑行都方便，周末景区周边限行，尽量地铁到达。',
    tipEn: 'Walking and cycling around West Lake work well; weekend traffic restrictions apply near the scenic area.',
    bookingNote:
      '灵隐飞来峰（灵隐寺）自 2025-12-01 起免票，但**强制实名预约 + 分时入园**（可提前 1–7 天预约，不接当日票，错过时段谢绝入园）；西湖本体免票、景区本身不需预约。',
    bookingNoteEn:
      'Feilai Peak (Lingyin Temple) has been free since 2025-12-01 but requires real-name timed booking (1–7 days ahead, no same-day entry, missed slots are refused); West Lake itself is free and needs no booking.',
    ticketDaily: 60,
    risks: [
      {
        id: 'hz-holiday-traffic',
        level: 'medium',
        probability: 'high',
        months: [4, 5, 10],
        titleZh: '节假日西湖周边限行与停车紧张',
        titleEn: 'Holiday traffic restrictions around West Lake',
        impactZh: '自驾可能堵在景区外围，停车费与时间成本都超预期',
        impactEn: 'Driving may queue outside the scenic area, with parking fees and time cost above plan',
        actionZh: '优先地铁或公交；自驾选外围停车场，并预留 40 分钟缓冲',
        actionEn: 'Prefer metro or bus; use outlying parking and allow a 40-minute buffer',
        triggerZh: '五一、国庆等法定假期',
        triggerEn: 'Public holidays such as Labour Day and National Day'
      },
      {
        id: 'hz-plum-rain',
        level: 'medium',
        probability: 'medium',
        months: [6],
        titleZh: '梅雨季连日降雨',
        titleEn: 'Extended plum-rain season',
        impactZh: '连续降雨影响骑行与部分室外景点的体验',
        impactEn: 'Continuous rain disrupts cycling and outdoor sights',
        actionZh: '把骑行排进晴天窗口，随身带雨具',
        actionEn: 'Schedule cycling for dry days and carry rain gear',
        triggerZh: '6 月连续 3 天以上降雨',
        triggerEn: 'Three or more consecutive rainy days in June'
      },
      {
        id: 'hz-typhoon',
        level: 'medium',
        probability: 'medium',
        months: [7, 8, 9],
        titleZh: '台风影响期',
        titleEn: 'Typhoon season',
        impactZh: '杭州湾与钱塘江沿线可能出现强风暴雨，户外与水上项目受影响',
        impactEn: 'Storm winds and heavy rain around Hangzhou Bay affect outdoor and water activities',
        actionZh: '出行前查台风路径；9–10 月的台风尾季同样要留意',
        actionEn: 'Track typhoon tracks before departure; watch the tail season in September–October',
        triggerZh: '台风路径覆盖浙江沿海',
        triggerEn: 'A typhoon track covering the Zhejiang coast'
      },
      {
        id: 'hz-summer-uv',
        level: 'low',
        probability: 'medium',
        months: [7, 8],
        titleZh: '夏季高温与强紫外线',
        titleEn: 'Summer heat and strong UV',
        impactZh: '午后户外游览体感不适',
        impactEn: 'Midday outdoor visits become uncomfortable',
        actionZh: '把户外行程排在上午，中午留室内',
        actionEn: 'Schedule outdoor time in the morning and indoor slots at midday',
        triggerZh: '7–8 月午后户外停留',
        triggerEn: 'Outdoor stays on July–August afternoons'
      }
    ],
    checklist: [
      { zh: '查清西湖周边限行时段与外围停车点（自驾前必做）', en: 'Check West Lake traffic-restriction hours and outlying parking' },
      { zh: '灵隐飞来峰实名预约 + 分时入园（提前 7 天开售，不接当日票）', en: 'Real-name timed booking for Feilai Peak (7 days ahead, no same-day tickets)' }
    ]
  },
  {
    id: 'chengdu',
    scene: 'city',
    name: '成都',
    nameEn: 'Chengdu',
    region: '四川',
    regionEn: 'Sichuan',
    lat: 30.5728,
    lon: 104.0668,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [7, 8, 10],
    interests: ['food', 'culture', 'family'],
    budgetPerDay: 460,
    highlights: ['宽窄巷子', '武侯祠', '成都大熊猫繁育研究基地', '人民公园', '锦里'],
    highlightsEn: ['Kuanzhai Alley', 'Wuhou Shrine', 'Panda Base', "People's Park", 'Jinli'],
    foods: ['火锅', '担担面', '钟水饺'],
    foodsEn: ['Hotpot', 'Dan Dan noodles', 'Zhong dumplings'],
    tip: '熊猫基地上午更活跃，建议开园后尽早到；市区景点之间地铁基本可达。',
    tipEn: 'Pandas are more active in the morning; arrive early. Most downtown sights are metro-accessible.',
    bookingNote:
      '大熊猫繁育研究基地**全线上实名预约 + 分时限流**（可预约近 14 日、每日限量，恶劣天气会临时关闭）；四川博物院等馆需预约且周一闭馆；武侯祠可现场购票。',
    bookingNoteEn:
      'The Panda Base is online-only with real-name timed entry and daily limits (bookable about 14 days ahead, may close in severe weather); Sichuan Museum needs booking and closes Mondays; Wuhou Shrine sells on site.',
    ticketDaily: 70,
    risks: [
      {
        id: 'cd-panda-crowd',
        level: 'medium',
        probability: 'high',
        months: [7, 8, 10],
        titleZh: '熊猫基地暑期与假期人流拥堵',
        titleEn: 'Panda Base crowds in summer and holidays',
        impactZh: '进园排队时间长，可能看不到活跃时段的熊猫',
        impactEn: 'Long entry queues and possibly missing the pandas at their most active',
        actionZh: '开园即入，下午人流高峰前离开',
        actionEn: 'Enter at opening and leave before the afternoon peak',
        triggerZh: '7–8 月与法定假期的上午时段',
        triggerEn: 'July–August mornings and public holidays'
      },
      {
        id: 'cd-panda-booking',
        level: 'high',
        probability: 'high',
        months: [7, 8, 10],
        titleZh: '熊猫基地实名预约抢不到',
        titleEn: 'Panda Base sold out on real-name booking',
        impactZh: '全线上实名预约 + 分时限流，约不到就进不去，行程中最具代表性的一站落空',
        impactEn: 'The visit is online-only with timed entry, so a missed slot means missing it entirely',
        actionZh: '放票即约；备选方案改为上午时段抢票或调整到其他大熊猫科普点',
        actionEn: 'Book at release, and keep an early-morning slot or an alternative panda site as backup',
        triggerZh: '放票后短时间售罄，节假日尤甚',
        triggerEn: 'Slots sell out shortly after release, especially on holidays'
      },
      {
        id: 'cd-flood-season',
        level: 'medium',
        probability: 'medium',
        months: [6, 7, 8],
        titleZh: '主汛期暴雨与地质灾害',
        titleEn: 'Flood-season downpours and landslides',
        impactZh: '山区与岷江河谷道路可能中断，户外行程取消',
        impactEn: 'Roads in the hills and river valleys can close, cancelling outdoor plans',
        actionZh: '避开连续降雨日；都江堰、青城山一带遇暴雨预警就改室内',
        actionEn: 'Avoid consecutive rainy days and switch to indoor sites when warnings are issued',
        triggerZh: '6–8 月连续降雨或暴雨预警',
        triggerEn: 'Continuous rain or storm warnings from June to August'
      },
      {
        id: 'cd-summer-heat',
        level: 'medium',
        probability: 'medium',
        months: [7, 8],
        titleZh: '湿热高温',
        titleEn: 'Muggy summer heat',
        impactZh: '户外步行多时容易中暑或过度疲劳',
        impactEn: 'Long outdoor walks risk heat exhaustion',
        actionZh: '把户外集中在一早一晚，中午进馆',
        actionEn: 'Group outdoor time early and late, use museums at midday',
        triggerZh: '连续 3 天以上 35℃ 以上',
        triggerEn: 'Three or more days above 35°C'
      }
    ],
    checklist: [
      { zh: '大熊猫基地实名预约（全线上、分时限流，放票即抢）', en: 'Real-name timed booking for the Panda Base (online only, sells out fast)' },
      { zh: '博物馆周一闭馆，行程别撞周一', en: 'Many museums close Mondays — keep them off the itinerary' }
    ]
  },
  {
    id: 'xian',
    scene: 'city',
    name: '西安',
    nameEn: "Xi'an",
    region: '陕西',
    regionEn: 'Shaanxi',
    lat: 34.3416,
    lon: 108.9398,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [4, 5, 10],
    interests: ['culture', 'food', 'family'],
    budgetPerDay: 430,
    highlights: ['秦始皇兵马俑', '西安城墙', '大雁塔', '陕西历史博物馆', '回民街'],
    highlightsEn: ['Terracotta Army', 'City Wall', 'Giant Wild Goose Pagoda', 'Shaanxi History Museum', 'Muslim Quarter'],
    foods: ['肉夹馍', '羊肉泡馍', '凉皮'],
    foodsEn: ['Roujiamo', 'Yangrou paomo', 'Liangpi'],
    tip: '陕西历史博物馆需提前预约；兵马俑离市区较远，留出半天交通时间。',
    tipEn: 'Book the Shaanxi History Museum ahead; the Terracotta Army is far from downtown—allow half a day.',
    bookingNote:
      '陕西历史博物馆需**实名预约**（名额紧张、周一闭馆）；秦始皇帝陵博物院（兵马俑）同样**须实名线上预约**、单日限流，不可现场购票；城墙与钟鼓楼登楼另收费。',
    bookingNoteEn:
      'The Shaanxi History Museum needs real-name booking (tight slots, closed Mondays); the Terracotta Army site also requires real-name online booking with a daily cap and no on-site purchase; wall and tower climbs cost extra.',
    ticketDaily: 90,
    risks: [
      {
        id: 'xa-museum-booking',
        level: 'high',
        probability: 'high',
        titleZh: '陕西历史博物馆预约抢不到',
        titleEn: 'Shaanxi History Museum sold out',
        impactZh: '核心人文行程落空，需要临时替换整天',
        impactEn: 'A core stop falls through and needs a full-day replacement',
        actionZh: '出发前数日就预约；同时准备小雁塔与城墙作为备选',
        actionEn: 'Book days ahead and keep Small Wild Goose Pagoda or the city wall as backups',
        triggerZh: '放票即抢，节假日几乎秒空',
        triggerEn: 'Slots vanish at release, especially on holidays'
      },
      {
        id: 'xa-museum-monday',
        level: 'medium',
        probability: 'medium',
        titleZh: '周一博物馆闭馆',
        titleEn: 'Museums closed on Mondays',
        impactZh: '行程里排了博物馆却扑空',
        impactEn: 'A planned museum visit turns into a wasted day',
        actionZh: '行程表按开馆日排，别把博物馆落在周一',
        actionEn: 'Plan museums around opening days, never Mondays',
        triggerZh: '行程跨到周一',
        triggerEn: 'Any Monday in the itinerary'
      },
      {
        id: 'xa-terracotta-distance',
        level: 'low',
        probability: 'high',
        titleZh: '兵马俑距市区较远',
        titleEn: 'Terracotta Army is far from downtown',
        impactZh: '单程交通吃掉大半天，压缩其他安排',
        impactEn: 'Round-trip travel consumes most of a day',
        actionZh: '单独留半天，或参加一日游团',
        actionEn: 'Reserve half a day, or join a day tour',
        triggerZh: '当天还排了别的市区景点',
        triggerEn: 'Other downtown sights planned the same day'
      }
    ],
    checklist: [
      { zh: '陕西历史博物馆实名预约（提前数日，放票即抢，周一闭馆）', en: 'Real-name booking for the Shaanxi History Museum (closed Mondays)' },
      { zh: '兵马俑（秦陵博物院）实名线上预约 + 往返交通班次', en: 'Real-name online booking for the Terracotta Army plus return transport' }
    ]
  },
  {
    id: 'xiamen',
    scene: 'coast',
    name: '厦门',
    nameEn: 'Xiamen',
    region: '福建',
    regionEn: 'Fujian',
    lat: 24.4798,
    lon: 118.0894,
    bestMonths: [3, 4, 5, 11, 12],
    peakMonths: [7, 8, 10],
    interests: ['nature', 'photo', 'food', 'family'],
    budgetPerDay: 500,
    highlights: ['鼓浪屿', '环岛路', '曾厝垵', '厦门大学', '南普陀寺'],
    highlightsEn: ['Gulangyu', 'Island Ring Road', 'Zengcuoan', 'Xiamen University', 'Nanputuo Temple'],
    foods: ['沙茶面', '海蛎煎', '花生汤'],
    foodsEn: ['Satay noodles', 'Oyster omelette', 'Peanut soup'],
    tip: '鼓浪屿船票需实名预订；台风季关注停航通知，别把返程排在同一天。',
    tipEn: 'Ferry tickets to Gulangyu require real-name booking; in typhoon season watch for suspensions.',
    bookingNote:
      '鼓浪屿船票必须**提前实名预订**且分时段；厦门大学自 2026-01-20 起需预约 + **随机摇号**；台风天停航，汛期延续至 10 月中旬。',
    bookingNoteEn:
      'Gulangyu ferries need advance real-name booking with time slots; Xiamen University requires booking with a random lottery since 2026-01-20; typhoons suspend sailings and the flood season runs into mid-October.',
    ticketDaily: 80,
    risks: [
      {
        id: 'xm-typhoon',
        level: 'high',
        probability: 'medium',
        months: [7, 8, 9, 10],
        titleZh: '台风季停航与航班取消',
        titleEn: 'Typhoon suspensions of ferries and flights',
        impactZh: '鼓浪屿上不去、返程回不来，行程直接断裂',
        impactEn: 'Gulangyu unreachable and the return trip broken',
        actionZh: '查停航公告；返程别排在台风窗口末日，留改签余量',
        actionEn: 'Check suspension notices and keep a spare day for rebooking',
        triggerZh: '台风路径覆盖福建沿海',
        triggerEn: 'A typhoon track covering the Fujian coast'
      },
      {
        id: 'xm-ferry-soldout',
        level: 'medium',
        probability: 'high',
        months: [5, 7, 8, 10],
        titleZh: '鼓浪屿船票售罄',
        titleEn: 'Gulangyu ferry tickets sold out',
        impactZh: '岛上住宿白订，核心行程落空',
        impactEn: 'Island lodging wasted and a core stop lost',
        actionZh: '提前订船票再订岛上的住宿；留一天作为机动',
        actionEn: 'Book the ferry before island lodging and keep a spare day',
        triggerZh: '旺季与节假日的上午船班',
        triggerEn: 'Morning sailings in peak season and holidays'
      },
      {
        id: 'xm-humid-heat',
        level: 'low',
        probability: 'high',
        months: [7, 8],
        titleZh: '沿海湿热与强紫外线',
        titleEn: 'Coastal humidity and strong UV',
        impactZh: '长时间步行不适、海边暴晒',
        impactEn: 'Long walks feel uncomfortable and the shore is exposed',
        actionZh: '上午户外、午后室内；防晒帽必备',
        actionEn: 'Outdoors in the morning, indoors after noon; bring sun protection',
        triggerZh: '7–8 月午后海边长时间停留',
        triggerEn: 'Long afternoon stays on the shore in July–August'
      }
    ],
    checklist: [
      { zh: '鼓浪屿船票（实名、分时段，提前订）', en: 'Gulangyu ferry tickets (real-name, timed slots, book early)' },
      { zh: '厦门大学预约 + 随机摇号规则（2026-01-20 起）', en: 'Xiamen University booking and lottery rules (since 2026-01-20)' },
      { zh: '台风季的停航公告与改签预案（汛期至 10 月中旬）', en: 'Typhoon notices and a rebooking plan (flood season into mid-October)' }
    ]
  },
  {
    id: 'qingdao',
    scene: 'coast',
    name: '青岛',
    nameEn: 'Qingdao',
    region: '山东',
    regionEn: 'Shandong',
    lat: 36.0671,
    lon: 120.3826,
    bestMonths: [5, 6, 7, 8, 9, 10],
    peakMonths: [7, 8],
    interests: ['nature', 'photo', 'food'],
    budgetPerDay: 480,
    highlights: ['栈桥', '八大关', '崂山', '五四广场', '啤酒博物馆'],
    highlightsEn: ['Zhanqiao Pier', 'Badaguan', 'Laoshan', 'May Fourth Square', 'Beer Museum'],
    foods: ['海鲜', '青岛啤酒', '鲅鱼水饺'],
    foodsEn: ['Seafood', 'Tsingtao beer', 'Mackerel dumplings'],
    tip: '海边紫外线强，夏季注意防晒；崂山景区范围大，穿好走的鞋。',
    tipEn: 'Coastal sun is strong in summer; Laoshan covers a large area—wear comfortable shoes.',
    bookingNote:
      '崂山需**实名预约、提前 7 天限量**（节假日自驾须另约车辆通道）；啤酒博物馆等室内展馆需预约或现场取号，旺季名额紧张。',
    bookingNoteEn:
      'Laoshan needs real-name booking with slots limited seven days ahead (holiday self-drive cars need a separate booking); indoor venues such as the Beer Museum use timed entry that tightens in peak season.',
    ticketDaily: 80,
    risks: [
      {
        id: 'qd-peak-crowd',
        level: 'medium',
        probability: 'high',
        months: [7, 8],
        titleZh: '旺季人多、住宿与交通溢价',
        titleEn: 'Peak-season crowds and price premiums',
        impactZh: '住宿与部分服务价格明显上浮，预算需要上浮',
        impactEn: 'Lodging and services cost noticeably more than planned',
        actionZh: '提前一个月订房；预算按旺季系数上浮',
        actionEn: 'Book a month ahead and inflate the budget line',
        triggerZh: '7–8 月与国庆',
        triggerEn: 'July–August and National Day'
      },
      {
        id: 'qd-ulva',
        level: 'medium',
        probability: 'medium',
        months: [6, 7],
        titleZh: '浒苔绿潮',
        titleEn: 'Ulva (green algae) blooms',
        impactZh: '近岸海水与沙滩出现绿藻，部分海滨景观受影响',
        impactEn: 'Green algae drift inshore and affect beaches and waterfront views',
        actionZh: '6–7 月出海前查当年的浒苔监测通报；海上项目按实时情况再定',
        actionEn: 'Check the annual algae bulletin before sea activities in June–July',
        triggerZh: '6 月起高发，沿海监测到大规模绿藻聚集',
        triggerEn: 'Blooms become common from June, with mass concentrations reported along the coast'
      },
      {
        id: 'qd-laoshan-scale',
        level: 'low',
        probability: 'high',
        titleZh: '崂山景区范围大',
        titleEn: 'Laoshan covers a large area',
        impactZh: '步行量大、索道排队，容易拖垮半天行程',
        impactEn: 'Long walks and cable-car queues can wreck a half-day plan',
        actionZh: '只走一条主线路，索道排长队就改徒步短线',
        actionEn: 'Pick one main route and switch to a short walk if queues are long',
        triggerZh: '安排整天或半天走崂山',
        triggerEn: 'Planning a half-day or more in Laoshan'
      }
    ],
    checklist: [
      { zh: '崂山实名预约（提前 7 天限量放票）', en: 'Real-name booking for Laoshan (slots limited seven days ahead)' },
      { zh: '旺季住宿提前订（提前一个月价格差明显）', en: 'Book peak-season lodging a month ahead' }
    ]
  },
  {
    id: 'dali',
    scene: 'water',
    name: '大理',
    nameEn: 'Dali',
    region: '云南',
    regionEn: 'Yunnan',
    lat: 25.6065,
    lon: 100.2676,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [7, 8, 10],
    interests: ['nature', 'photo', 'culture'],
    budgetPerDay: 420,
    highlights: ['洱海', '大理古城', '苍山', '喜洲古镇', '双廊'],
    highlightsEn: ['Erhai Lake', 'Dali Old Town', 'Cangshan', 'Xizhou', 'Shuanglang'],
    foods: ['饵丝', '乳扇', '酸辣鱼'],
    foodsEn: ['Ersi noodles', 'Rushan cheese', 'Sour-spicy fish'],
    tip: '环洱海骑行注意海拔与日晒；古城与湖区之间打车比公交省时。',
    tipEn: 'Mind altitude and sun when cycling Erhai; taxis are faster than buses between old town and lake.',
    bookingNote:
      '未发现景区级硬性预约规则（洱海生态廊道多数路段免费）；苍山索道与崇圣寺三塔按分时段售票，索道遇大风可能停运。',
    bookingNoteEn:
      'No hard park-wide booking rules found (most greenway sections are free); the Cangshan cable car and the Three Pagodas sell timed slots, and the cable car can close in strong winds.',
    ticketDaily: 60,
    risks: [
      {
        id: 'dl-altitude-uv',
        level: 'medium',
        probability: 'high',
        months: [4, 5, 6, 7, 8, 9, 10],
        titleZh: '高原海拔与强紫外线',
        titleEn: 'Altitude and strong UV',
        impactZh: '环洱海骑行与登苍山易头痛、气短、晒伤',
        impactEn: 'Cycling Erhai and climbing Cangshan may cause headache, breathlessness and sunburn',
        actionZh: '骑行放平路段、慢走勤补水；防晒帽与唇膏必备',
        actionEn: 'Keep cycling flat, pace slowly, hydrate, and use sun protection',
        triggerZh: '晴天中午在湖区或山径停留',
        triggerEn: 'Midday stays on the lake or mountain trails in clear weather'
      },
      {
        id: 'dl-rainy-season',
        level: 'medium',
        probability: 'medium',
        months: [5, 6, 7, 8, 9, 10],
        titleZh: '雨季集中降雨',
        titleEn: 'Rainy-season downpours',
        impactZh: '5–10 月是全年降雨集中期（可占全年降水的八成以上），环湖路与山径可能管制，索道大风停运',
        impactEn: 'May to October brings most of the annual rainfall, with road closures and cable-car suspensions',
        actionZh: '把骑行与山脊线排在上午；备好古城内的室内备选',
        actionEn: 'Keep cycling and ridge walks in the morning and have an indoor old-town backup',
        triggerZh: '5–10 月的连续降雨或大风预警',
        triggerEn: 'Continuous rain or gale warnings from May to October'
      },
      {
        id: 'dl-lake-traffic',
        level: 'low',
        probability: 'medium',
        titleZh: '环湖路限时与禁行',
        titleEn: 'Lake road time limits and closures',
        impactZh: '自驾绕行、租车违停带来额外费用',
        impactEn: 'Detours and parking fines add unplanned cost',
        actionZh: '租车前确认环湖路通行规定，按官方指引走',
        actionEn: 'Check lake road rules before renting a car and follow official guidance',
        triggerZh: '自驾环湖旺季',
        triggerEn: 'Peak-season self-drive around the lake'
      }
    ],
    checklist: [
      { zh: '苍山索道与三塔的预约/时段（旺季提前）', en: 'Cangshan cable car and Three Pagodas timed slots' },
      { zh: '防晒与高原反应准备（保湿、慢走、备药）', en: 'Sun protection and altitude preparation' }
    ]
  },
  {
    id: 'beijing',
    scene: 'city',
    name: '北京',
    nameEn: 'Beijing',
    region: '北京',
    regionEn: 'Beijing',
    lat: 39.9042,
    lon: 116.4074,
    bestMonths: [4, 5, 9, 10],
    peakMonths: [5, 10],
    interests: ['culture', 'family', 'photo'],
    budgetPerDay: 560,
    highlights: ['故宫', '八达岭长城', '颐和园', '天坛', '国家博物馆'],
    highlightsEn: ['Forbidden City', 'Badaling Great Wall', 'Summer Palace', 'Temple of Heaven', 'National Museum'],
    foods: ['烤鸭', '炸酱面', '豆汁'],
    foodsEn: ['Peking duck', 'Zhajiang noodles', 'Douzhi'],
    tip: '故宫与国家博物馆都要实名预约，周一多数博物馆闭馆，排行程先避开。',
    tipEn: 'The Forbidden City and National Museum require real-name booking; many museums close on Mondays.',
    bookingNote:
      '故宫需**实名预约、7 日前 20:00 开售、不售当日票**，周一闭馆；国博提前 7 日预约、周一闭馆；天安门广场需预约；八达岭旺季需预约。',
    bookingNoteEn:
      'The Forbidden City needs real-name booking sold at 20:00 seven days ahead with no same-day tickets and closes Mondays; the National Museum books seven days ahead and closes Mondays; Tiananmen Square requires booking; Badaling needs booking in peak season.',
    ticketDaily: 120,
    risks: [
      {
        id: 'bj-booking-race',
        level: 'high',
        probability: 'high',
        months: [5, 10],
        titleZh: '热门场馆预约抢不到',
        titleEn: 'Sold-out museum slots',
        impactZh: '故宫、国博是行程核心，约不到等于损失半天以上',
        impactEn: 'Losing the Forbidden City or National Museum costs half a day or more',
        actionZh: '放票即约；备好天坛、颐和园、国子监等替代点',
        actionEn: 'Book at release and keep Temple of Heaven, Summer Palace or Imperial College as backups',
        triggerZh: '法定假期与旺季放票日',
        triggerEn: 'Slot releases during holidays and peak season'
      },
      {
        id: 'bj-monday-closed',
        level: 'medium',
        probability: 'medium',
        titleZh: '周一闭馆日',
        titleEn: 'Monday closures',
        impactZh: '按常规排景点会集体扑空',
        impactEn: 'A standard itinerary hits closed doors',
        actionZh: '行程先按开馆日排，再补户外景点',
        actionEn: 'Plan around opening days first, then fill outdoor stops',
        triggerZh: '行程含周一',
        triggerEn: 'Any Monday in the trip'
      },
      {
        id: 'bj-spring-dust',
        level: 'medium',
        probability: 'medium',
        months: [4, 5],
        titleZh: '春季扬尘与沙尘',
        titleEn: 'Spring dust and sandstorms',
        impactZh: '4–5 月扬尘天气对 PM2.5 贡献可达两三成，户外能见度与体感都变差',
        impactEn: 'Spring dust contributes a large share of particulate matter, hurting visibility and comfort outdoors',
        actionZh: '关注空气质量预报；扬尘天把行程换成室内馆',
        actionEn: 'Watch the air-quality forecast and swap outdoor stops for indoor museums',
        triggerZh: '4–5 月出现扬尘或沙尘天气',
        triggerEn: 'Dust or sandstorm days in April–May'
      },
      {
        id: 'bj-winter-dry-cold',
        level: 'medium',
        probability: 'high',
        months: [12, 1, 2],
        titleZh: '冬季干冷大风',
        titleEn: 'Dry, windy winter',
        impactZh: '户外时间偏长时不适，且部分景点风大体感更差',
        impactEn: 'Long outdoor stays feel harsh, worse on exposed sites',
        actionZh: '把室外行程压缩，室内博物馆与商场穿插',
        actionEn: 'Shorten outdoor blocks and interleave museums and indoor stops',
        triggerZh: '12–2 月的户外长时间停留',
        triggerEn: 'Long outdoor stays from December to February'
      }
    ],
    checklist: [
      { zh: '故宫预约（7 日前 20:00 开售，不售当日票）', en: 'Forbidden City booking (20:00 seven days ahead, no same-day tickets)' },
      { zh: '国博预约（提前 7 日）+ 避开周一闭馆', en: 'National Museum booking (7 days ahead) and avoiding Mondays' },
      { zh: '天安门广场预约（若要看升旗）', en: 'Tiananmen Square booking (if you want the flag ceremony)' }
    ]
  },
  {
    id: 'changsha',
    scene: 'city',
    name: '长沙',
    nameEn: 'Changsha',
    region: '湖南',
    regionEn: 'Hunan',
    lat: 28.2282,
    lon: 112.9388,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [5, 10],
    interests: ['food', 'culture', 'family'],
    budgetPerDay: 380,
    highlights: ['岳麓山', '橘子洲', '湖南博物院', '太平老街', '谢子龙影像馆'],
    highlightsEn: ['Yuelu Mountain', 'Orange Isle', 'Hunan Museum', 'Taiping Old Street', 'Xie Zilong Photo Museum'],
    foods: ['臭豆腐', '口味虾', '糖油粑粑'],
    foodsEn: ['Stinky tofu', 'Spicy crayfish', 'Sugar-oil rice cakes'],
    tip: '夜宵是长沙的主场，安排行程时把晚上留给小吃街；橘子洲焰火以官方公告为准。',
    tipEn: 'Nights are the main event in Changsha; check official notices for Orange Isle fireworks.',
    bookingNote:
      '岳麓山与橘子洲**非预约不入园**（提前 3 天分时放票）；湖南博物院需实名预约、周一闭馆；橘子洲焰火并非每日举行，以官方公告为准。',
    bookingNoteEn:
      'Yuelu Mountain and Orange Isle admit only booked visitors (timed slots released three days ahead); the Hunan Museum needs real-name booking and closes Mondays; Orange Isle fireworks are not nightly — check official notices.',
    ticketDaily: 70,
    risks: [
      {
        id: 'cs-yuelu-booking',
        level: 'medium',
        probability: 'high',
        titleZh: '岳麓山 / 橘子洲非预约不入园',
        titleEn: 'Yuelu Mountain and Orange Isle need bookings',
        impactZh: '不预约到门口进不去，两个免费景点直接落空',
        impactEn: 'Two free highlights vanish if you turn up without a booking',
        actionZh: '提前 3 天分时预约；把时段排在上午',
        actionEn: 'Book a timed slot three days ahead and take an early slot',
        triggerZh: '没在放票时间内预约',
        triggerEn: 'Missing the slot release window'
      },
      {
        id: 'cs-night-foods',
        level: 'low',
        probability: 'medium',
        titleZh: '夜宵时段人流与交通',
        titleEn: 'Late-night crowds and transport',
        impactZh: '深夜返程打车等待久、步行路线不熟',
        impactEn: 'Long waits for rides and unfamiliar night-time walking',
        actionZh: '提前记好返程集合点与地铁末班时间',
        actionEn: 'Agree on a meeting point and check the last metro time',
        triggerZh: '22:00 后离开小吃街',
        triggerEn: 'Leaving the night-food streets after 22:00'
      },
      {
        id: 'cs-museum-booking',
        level: 'medium',
        probability: 'medium',
        titleZh: '湖南省博物馆预约与闭馆',
        titleEn: 'Hunan Museum booking and closures',
        impactZh: '闭馆日或名额不足会空跑一趟',
        impactEn: 'A wasted trip on a closed day or without a slot',
        actionZh: '提前预约并核对开馆日',
        actionEn: 'Book ahead and confirm opening days',
        triggerZh: '行程落在周一或放票滞后',
        triggerEn: 'A Monday in the plan or slow ticket release'
      }
    ],
    checklist: [
      { zh: '岳麓山 / 橘子洲分时预约（提前 3 天放票，非预约不入园）', en: 'Timed booking for Yuelu Mountain / Orange Isle (3 days ahead, no walk-ins)' },
      { zh: '湖南博物院预约与开馆日', en: 'Hunan Museum booking and opening days' },
      { zh: '夜宵街区的返程集合点与末班地铁时间', en: 'Meeting point and last metro time for the night-food area' }
    ]
  },
  {
    id: 'suzhou',
    scene: 'water',
    name: '苏州',
    nameEn: 'Suzhou',
    region: '江苏',
    regionEn: 'Jiangsu',
    lat: 31.2989,
    lon: 120.5853,
    bestMonths: [3, 4, 5, 9, 10, 11],
    peakMonths: [4, 5, 10],
    interests: ['culture', 'photo', 'family'],
    budgetPerDay: 450,
    highlights: ['拙政园', '平江路', '虎丘', '苏州博物馆', '山塘街'],
    highlightsEn: ['Humble Administrator Garden', 'Pingjiang Road', 'Tiger Hill', 'Suzhou Museum', 'Shantang Street'],
    foods: ['苏式汤面', '松鼠鳜鱼', '蟹壳黄'],
    foodsEn: ['Suzhou noodles', 'Squirrel fish', 'Crab-shell pastry'],
    tip: '园林早上开门后一小时人最少；苏州博物馆需预约，周一闭馆。',
    tipEn: 'Gardens are quietest in the first hour after opening; book the Suzhou Museum ahead—closed Mondays.',
    bookingNote:
      '拙政园、留园、狮子林、**虎丘**均需实名预约；苏州博物馆本馆为**全预约**（提前 7 天放票、周一闭馆）。',
    bookingNoteEn:
      'The Humble Administrator Garden, Lingering Garden, Lion Grove Garden and Tiger Hill all require real-name booking; the Suzhou Museum is fully booked-only (slots seven days ahead, closed Mondays).',
    ticketDaily: 90,
    risks: [
      {
        id: 'sz-garden-queue',
        level: 'medium',
        probability: 'high',
        months: [4, 5, 10],
        titleZh: '园林旺季限流与排队',
        titleEn: 'Peak-season garden limits and queues',
        impactZh: '热门园林需分时段入场，现场排队 1 小时起',
        impactEn: 'Timed entry with queues of an hour or more',
        actionZh: '按分时段预约入场，开门第一小时进',
        actionEn: 'Book a timed slot and go in the first hour after opening',
        triggerZh: '节假日与春季花期',
        triggerEn: 'Holidays and the spring blossom season'
      },
      {
        id: 'sz-museum-closed',
        level: 'medium',
        probability: 'medium',
        titleZh: '苏州博物馆预约难、周一闭馆',
        titleEn: 'Suzhou Museum booking and Monday closure',
        impactZh: '室内替代项落空，雨天没有备选',
        impactEn: 'The indoor fallback disappears, leaving nothing for rainy days',
        actionZh: '提前预约，并准备平江路等免费室内商业替代',
        actionEn: 'Book ahead and keep free indoor alternatives such as Pingjiang Road',
        triggerZh: '行程含周一或雨天',
        triggerEn: 'A Monday in the plan or rainy weather'
      }
    ],
    checklist: [
      { zh: '拙政园 / 留园 / 狮子林 / 虎丘 的预约时段（均需实名）', en: 'Timed slots for the Humble Administrator, Lingering, Lion Grove gardens and Tiger Hill' },
      { zh: '苏州博物馆本馆全预约（提前 7 天）+ 周一闭馆', en: 'Suzhou Museum is booking-only (7 days ahead) and closed Mondays' }
    ]
  },
  {
    id: 'guilin',
    scene: 'mountain',
    name: '桂林',
    nameEn: 'Guilin',
    region: '广西',
    regionEn: 'Guangxi',
    lat: 25.2736,
    lon: 110.29,
    bestMonths: [5, 9, 10, 11],
    peakMonths: [5, 8, 10],
    interests: ['nature', 'photo'],
    budgetPerDay: 400,
    highlights: ['漓江', '阳朔西街', '龙脊梯田', '象鼻山', '遇龙河'],
    highlightsEn: ['Li River', 'Yangshuo West Street', 'Longji Terraces', 'Elephant Trunk Hill', 'Yulong River'],
    foods: ['桂林米粉', '啤酒鱼', '油茶'],
    foodsEn: ['Guilin rice noodles', 'Beer fish', 'Oil tea'],
    tip: '漓江精华段建议坐船而非赶路；龙脊梯田离市区远，单独留一天。',
    tipEn: 'Take the boat for the best Li River stretch; Longji Terraces deserve a separate day.',
    bookingNote: '漓江游船分不同航段与码头，需在官方渠道购票并确认上船点；龙脊梯田部分观景台另收小额费用。',
    bookingNoteEn: 'Li River cruises differ by section and pier — buy through official channels and confirm the boarding point; some Longji viewpoints charge extra.',
    ticketDaily: 100,
    risks: [
      {
        id: 'gl-water-level',
        level: 'medium',
        probability: 'medium',
        months: [5, 6, 7, 8, 9],
        titleZh: '漓江水位影响航段与码头',
        titleEn: 'Li River water levels change routes and piers',
        impactZh: '购票的航段可能临时调整，看不到预期景点',
        impactEn: 'The booked section may be rerouted and sights missed',
        actionZh: '购票前确认航段与上船码头，出行前一天再核对',
        actionEn: 'Confirm section and pier before booking, and re-check the day before',
        triggerZh: '丰水期或上游放水',
        triggerEn: 'High-water season or upstream releases'
      },
      {
        id: 'gl-rain-flood',
        level: 'high',
        probability: 'medium',
        months: [4, 5, 6],
        titleZh: '雨季山洪与漂流停运',
        titleEn: 'Rainy-season floods suspend rafting',
        impactZh: '4–6 月汛期可能出现超警洪水，漓江竹筏全线停航、景区临时封园',
        impactEn: 'Floods from April to June can suspend Li River bamboo rafting and close scenic areas',
        actionZh: '汛期出行先查水位与封航通告；把竹筏换成骑行或古村陆路',
        actionEn: 'Check water levels and closure notices; swap rafting for cycling or village routes',
        triggerZh: '4–6 月出现超警洪水或封航封园通告',
        triggerEn: 'Water levels above warning level or closure notices, April–June'
      },
      {
        id: 'gl-longji-walk',
        level: 'low',
        probability: 'high',
        titleZh: '龙脊梯田步行强度大',
        titleEn: 'Longji Terraces demand real walking',
        impactZh: '单程车程加长时间步行，老人小孩吃不消',
        impactEn: 'Long drives plus long walks exhaust elderly and young travellers',
        actionZh: '量力而行，或只走一段观景台',
        actionEn: 'Pace yourselves or walk a single viewpoint section',
        triggerZh: '带老人小孩且安排全天',
        triggerEn: 'A full day with elderly or young children'
      }
    ],
    checklist: [
      { zh: '漓江游船的航段与上船码头（购票前确认）', en: 'Li River cruise section and boarding pier' },
      { zh: '龙脊梯田单程车程与步行强度', en: 'Longji Terraces drive time and walking effort' },
      { zh: '汛期水位与漂流停航的备选方案', en: 'Backup plan if water levels suspend rafting' }
    ]
  }
];

/** 出发地可选城市。坐标复用省心买模块的 CITY_GEO（同一份公开地理数据，不另起一套）。 */
export const TRAVEL_ORIGIN_CITIES = [
  '北京',
  '上海',
  '广州',
  '深圳',
  '杭州',
  '成都',
  '武汉',
  '西安'
] as const;

export type TravelOriginCity = (typeof TRAVEL_ORIGIN_CITIES)[number];

/**
 * 出发城市的英文名（英文界面不许露出中文地名）。
 * 键必须覆盖 TRAVEL_ORIGIN_CITIES 的每一项 —— 漏一个，英文界面就会露出一个中文城市名。
 * 门禁 verify-travel 的 A17 会核对这张表的键集合与 TRAVEL_ORIGIN_CITIES 完全一致。
 */
export const TRAVEL_ORIGIN_CITIES_EN: Record<TravelOriginCity, string> = {
  北京: 'Beijing',
  上海: 'Shanghai',
  广州: 'Guangzhou',
  深圳: 'Shenzhen',
  杭州: 'Hangzhou',
  成都: 'Chengdu',
  武汉: 'Wuhan',
  西安: "Xi'an"
};
