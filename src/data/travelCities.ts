/**
 * 旅行页的城市识别与候选（2026-12-10）。
 *
 * 为什么要这一层：旅行页此前「出发地」只有 8 个 chip（TRAVEL_ORIGIN_CITIES），
 * 用户不能填自己的城市；目的地更是固定推荐 3 个、默认选第一个 —— 等于替用户做决定。
 * 现在起终点都能自由输入，这一层负责把输入**确定地**翻译成城市，不做模糊猜测。
 *
 * 复用：坐标与别名沿用省心买模块的 CITY_GEO / CITY_ALIAS（同一份公开地理数据，
 * 不另起一套，避免两处口径漂移）。只补两样它没有的东西：
 *   ① 48 城的英文名 —— 英文界面不许露出中文地名（门禁 B8 会逐字抓）；
 *   ② 旅行页常见的口语别名（京城／申城／山城…），只收**广为使用**的，不硬凑。
 *
 * 边界：
 *   - 只做精确匹配（标准名 / 别名 / 英文名 / 去掉行政后缀），认不出返回 null。
 *     **绝不返回默认城市** —— 认不出就该由页面明说认不出。
 *   - 坐标只用于估算直线距离，不做定位、不做导航。
 */
import { CITY_ALIAS, CITY_GEO } from '../config/sxmPlatforms';
import { TRAVEL_DESTINATIONS, type TravelDestination } from './travelDestinations';

/** 48 城的英文名。键必须覆盖 CITY_GEO 的全部键（门禁 A31 会核对）。 */
export const TRAVEL_CITY_EN: Record<string, string> = {
  北京: 'Beijing',
  上海: 'Shanghai',
  广州: 'Guangzhou',
  深圳: 'Shenzhen',
  成都: 'Chengdu',
  杭州: 'Hangzhou',
  西安: "Xi'an",
  重庆: 'Chongqing',
  南京: 'Nanjing',
  武汉: 'Wuhan',
  长沙: 'Changsha',
  昆明: 'Kunming',
  厦门: 'Xiamen',
  青岛: 'Qingdao',
  天津: 'Tianjin',
  郑州: 'Zhengzhou',
  三亚: 'Sanya',
  海口: 'Haikou',
  沈阳: 'Shenyang',
  大连: 'Dalian',
  哈尔滨: 'Harbin',
  济南: 'Jinan',
  福州: 'Fuzhou',
  贵阳: 'Guiyang',
  南宁: 'Nanning',
  乌鲁木齐: 'Urumqi',
  兰州: 'Lanzhou',
  太原: 'Taiyuan',
  石家庄: 'Shijiazhuang',
  南昌: 'Nanchang',
  合肥: 'Hefei',
  宁波: 'Ningbo',
  温州: 'Wenzhou',
  珠海: 'Zhuhai',
  桂林: 'Guilin',
  丽江: 'Lijiang',
  拉萨: 'Lhasa',
  呼和浩特: 'Hohhot',
  银川: 'Yinchuan',
  西宁: 'Xining',
  无锡: 'Wuxi',
  泉州: 'Quanzhou',
  烟台: 'Yantai',
  长春: 'Changchun',
  汕头: 'Shantou',
  中国香港: 'Hong Kong',
  中国澳门: 'Macau',
  中国台北: 'Taipei'
};

/**
 * 旅行页补充的口语别名（CITY_ALIAS 之外）。
 * 只收「当地人/媒体确实这么叫」的：宁缺毋滥，错一个别名比少一个更糟。
 */
const TRAVEL_CITY_ALIAS_EXTRA: Record<string, string> = {
  帝都: '北京',
  京城: '北京',
  申城: '上海',
  穗: '广州',
  花城: '广州',
  山城: '重庆',
  渝: '重庆',
  江城: '武汉',
  长安: '西安',
  春城: '昆明',
  金陵: '南京',
  鹭岛: '厦门',
  岛城: '青岛',
  泉城: '济南',
  冰城: '哈尔滨',
  椰城: '海口',
  盛京: '沈阳',
  青城: '呼和浩特',
  榕城: '福州',
  金城: '兰州',
  并州: '太原',
  甬城: '宁波',
  鹿城: '三亚',
  锡城: '无锡',
  鲤城: '泉州',
  香江: '中国香港',
  车城: '长春'
};

export interface TravelCity {
  zh: string;
  en: string;
  lat: number;
  lon: number;
  /** 有可切换攻略时是目的地 id，否则 null */
  guideId: string | null;
}

const GUIDE_BY_NAME = new Map<string, TravelDestination>(
  TRAVEL_DESTINATIONS.map((d) => [d.name, d])
);

const CITIES: TravelCity[] = Object.keys(CITY_GEO).map((zh) => ({
  zh,
  en: TRAVEL_CITY_EN[zh] ?? zh,
  lat: CITY_GEO[zh][0],
  lon: CITY_GEO[zh][1],
  guideId: GUIDE_BY_NAME.get(zh)?.id ?? null
}));

const BY_ZH = new Map(CITIES.map((c) => [c.zh, c]));
const BY_EN = new Map(CITIES.map((c) => [c.en.toLowerCase(), c]));

/** 每个城市可接受的写法（标准名 + 两套别名 + 英文名），用于候选与精确匹配。 */
const FORMS: Map<string, string[]> = new Map();
for (const city of CITIES) {
  const forms = new Set<string>([city.zh, city.en.toLowerCase()]);
  for (const [alias, target] of Object.entries(CITY_ALIAS)) {
    if (target === city.zh) forms.add(alias);
  }
  for (const [alias, target] of Object.entries(TRAVEL_CITY_ALIAS_EXTRA)) {
    if (target === city.zh) forms.add(alias);
  }
  FORMS.set(city.zh, [...forms]);
}

/** 行政后缀：只剥一层（「北京市」→「北京」），剥完仍认不出就返回 null。 */
const CITY_SUFFIXES = ['特别行政区', '自治区', '自治州', '地区', '省', '市'];

/** 输入归一：去空白（含全角空格）、去尾部标点。不做拼音转换 —— 没把握的事不做。 */
export function normalizeCityInput(input: string | null | undefined): string {
  return String(input ?? '')
    .replace(/[\s\u3000]/g, '')
    .replace(/[，,。.、；;：:]+$/g, '');
}

function matchOne(token: string): TravelCity | null {
  if (!token) return null;
  const lower = token.toLowerCase();
  const alias = TRAVEL_CITY_ALIAS_EXTRA[token] ?? CITY_ALIAS[token];
  if (alias) return BY_ZH.get(alias) ?? null;
  return BY_ZH.get(token) ?? BY_EN.get(lower) ?? null;
}

/** 把用户输入解析成标准城市；认不出返回 null（绝不回退到默认城市）。 */
export function resolveTravelCity(input: string | null | undefined): TravelCity | null {
  const raw = normalizeCityInput(input);
  if (!raw) return null;
  const direct = matchOne(raw);
  if (direct) return direct;
  for (const suffix of CITY_SUFFIXES) {
    if (!raw.endsWith(suffix)) continue;
    const stripped = raw.slice(0, -suffix.length);
    const hit = matchOne(stripped);
    if (hit) return hit;
  }
  return null;
}

export type CityMatchKind = 'exact' | 'prefix' | 'contains' | 'popular';

export interface CitySuggestion extends TravelCity {
  match: CityMatchKind;
}

/** 一个城市对某个查询的最佳匹配档位；0 表示不匹配。 */
function rankOf(city: TravelCity, q: string): number {
  const forms = FORMS.get(city.zh) ?? [city.zh];
  let best = 0;
  for (const form of forms) {
    if (form === q) return 3;
    if (form.startsWith(q)) best = Math.max(best, 2);
    else if (form.includes(q)) best = Math.max(best, 1);
  }
  return best;
}

/**
 * 候选提示：空输入给热门城市（CITY_GEO 的录入顺序即常用度），
 * 有输入按「完全命中 → 前缀 → 包含」排序，同档保持常用度顺序（结果稳定，不随机）。
 */
export function suggestTravelCities(
  input: string | null | undefined,
  limit = 6
): CitySuggestion[] {
  const q = normalizeCityInput(input).toLowerCase();
  if (!q) return CITIES.slice(0, limit).map((c) => ({ ...c, match: 'popular' as const }));

  const scored: { city: TravelCity; rank: number }[] = [];
  for (const city of CITIES) {
    const rank = rankOf(city, q);
    if (rank > 0) scored.push({ city, rank });
  }
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, limit).map(({ city, rank }) => ({
    ...city,
    match: rank === 3 ? 'exact' : rank === 2 ? 'prefix' : 'contains'
  }));
}

/** 城市对应的攻略（没有则 null）。 */
export function travelGuideForCity(city: TravelCity | null | undefined): TravelDestination | null {
  if (!city) return null;
  return GUIDE_BY_NAME.get(city.zh) ?? null;
}

/** 按标准中文名取城市（路线估算用；输入解析走 resolveTravelCity）。 */
export function findTravelCity(zh: string): TravelCity | null {
  return BY_ZH.get(zh) ?? null;
}

/** 城市在界面上的名字：英文界面用英文名，绝不露中文地名。 */
export function cityLabel(city: TravelCity, isEn: boolean): string {
  return isEn ? city.en : city.zh;
}
