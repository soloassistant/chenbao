/**
 * 旅行页的城市识别与候选（2026-12-10；2026-12-10 二次改造：全球城市表）。
 *
 * 为什么要这一层：旅行页此前「出发地」只有 8 个 chip，用户不能填自己的城市；
 * 目的地更是固定推荐 3 个、默认选第一个 —— 等于替用户做决定。
 *
 * ★ 现在有两层城市：
 *   ① **老 48 城**（本文件的 LEGACY_CITIES，坐标与别名沿用省心买模块的 CITY_GEO / CITY_ALIAS）
 *      —— 它们的中文口语别名（沪 / 羊城 / 鹏城）**优先级最高**。把这层留在主包里，
 *      是因为「输入框刚点开、全球表还没到」时也得能认出国内城市。
 *   ② **全球城市表**（`assets/travel/cities.json`，3000+ 城，按需 fetch，不进主包）
 *      —— 数据源与筛选口径见 `.tools/build-travel-cities.mjs`。
 *      索引与匹配逻辑在 `travelCityIndex.ts`（纯逻辑，门禁可独立断言）。
 *
 * 边界（沿用上一版，不许放宽）：
 *   - 认不出返回 null，**绝不返回默认城市** —— 认不出就该由页面明说认不出。
 *   - 坐标只用于估算直线距离，不做定位、不做导航。
 *   - 只做确定性匹配（标准名/别名/英文名/国家+城市），不做拼音转换与模糊猜测。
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
  /** 国家/地区代码：CN / HK / MO / TW / JP / FR ……（跨境判断用） */
  country: string;
  countryZh: string;
  countryEn: string;
  lat: number;
  lon: number;
  /** 有可切换的**国内**攻略时是目的地 id，否则 null */
  guideId: string | null;
  /** 有**境外**笔记攻略时是笔记 id，否则 null（见 travelCityNotes.ts） */
  noteId: string | null;
  /** 人口（全球表才有；同档匹配时按它排先后） */
  pop?: number;
  /** IANA 时区（全球表才有；只用于「按地名数据」这一行的展示） */
  tz?: string;
  /** 数据集的繁体名 / 旧译 / 常见别译（只用于匹配，不上屏） */
  alt?: string[];
  /** 人工校订过的城市（精确匹配时优先登记，避免同名城市互相抢键） */
  primary?: boolean;
  /** 是否来自老 48 城（决定别名优先级与「热门」顺序） */
  legacy?: boolean;
}

const GUIDE_BY_NAME = new Map<string, TravelDestination>(
  TRAVEL_DESTINATIONS.map((d) => [d.name, d])
);

/** 老 48 城：国内 + 港澳台，国家代码统一按 CN 组处理（跨境判断见 travelRoute.ts）。 */
export const LEGACY_CITIES: TravelCity[] = Object.keys(CITY_GEO).map((zh) => ({
  zh,
  en: TRAVEL_CITY_EN[zh] ?? zh,
  country: 'CN',
  countryZh: '中国',
  countryEn: 'China',
  lat: CITY_GEO[zh][0],
  lon: CITY_GEO[zh][1],
  guideId: GUIDE_BY_NAME.get(zh)?.id ?? null,
  noteId: null,
  legacy: true
}));

const LEGACY_ORDER = new Map(LEGACY_CITIES.map((c, i) => [c, i]));

/** 老 48 城的顺序号（非老城市返回一个大数，用于同分排序）。 */
export function legacyIndex(city: TravelCity): number {
  const hit = LEGACY_ORDER.get(city);
  return hit === undefined ? 1000 : hit;
}

const LEGACY_BY_ZH = new Map(LEGACY_CITIES.map((c) => [c.zh, c]));
const LEGACY_BY_EN = new Map(LEGACY_CITIES.map((c) => [c.en.toLowerCase(), c]));

/** 每座老城可接受的写法（标准名 + 两套别名 + 英文名），用于候选与精确匹配。 */
const LEGACY_FORMS: Map<TravelCity, string[]> = new Map();
for (const city of LEGACY_CITIES) {
  const forms = new Set<string>([city.zh, city.en, city.en.toLowerCase()]);
  for (const [alias, target] of Object.entries(CITY_ALIAS)) {
    if (target === city.zh) forms.add(alias);
  }
  for (const [alias, target] of Object.entries(TRAVEL_CITY_ALIAS_EXTRA)) {
    if (target === city.zh) forms.add(alias);
  }
  LEGACY_FORMS.set(city, [...forms]);
}

/** 老 48 城的全部写法（不含归一，调用方自己归一）。 */
export function legacyForms(city: TravelCity): string[] {
  return LEGACY_FORMS.get(city) ?? [city.zh, city.en];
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
  if (alias) return LEGACY_BY_ZH.get(alias) ?? null;
  return LEGACY_BY_ZH.get(token) ?? LEGACY_BY_EN.get(lower) ?? null;
}

/**
 * 只在**老 48 城**里解析（不同步全球表）。
 * 用途：最近使用的默认归一、以及全球表还没加载时的兜底。页面输入解析走
 * travelCityIndex.resolveCityInIndex（认全球城市）。
 */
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

export type CityMatchKind = 'exact' | 'prefix' | 'contains' | 'popular' | 'country';

export interface CitySuggestion extends TravelCity {
  match: CityMatchKind;
}

/** 一个城市对某个查询的最佳匹配档位；0 表示不匹配。 */
function rankOf(city: TravelCity, q: string): number {
  const forms = LEGACY_FORMS.get(city) ?? [city.zh];
  let best = 0;
  for (const form of forms) {
    const f = form.toLowerCase();
    if (f === q) return 3;
    if (f.startsWith(q)) best = Math.max(best, 2);
    else if (f.includes(q)) best = Math.max(best, 1);
  }
  return best;
}

/**
 * 老 48 城的候选（不同步全球表；页面用 travelCityIndex.suggestCitiesInIndex）。
 * 空输入给热门城市（CITY_GEO 的录入顺序即常用度），有输入按「完全命中 → 前缀 → 包含」。
 */
export function suggestTravelCities(
  input: string | null | undefined,
  limit = 6
): CitySuggestion[] {
  const q = normalizeCityInput(input).toLowerCase();
  if (!q) return LEGACY_CITIES.slice(0, limit).map((c) => ({ ...c, match: 'popular' as const }));

  const scored: { city: TravelCity; rank: number }[] = [];
  for (const city of LEGACY_CITIES) {
    const rank = rankOf(city, q);
    if (rank > 0) scored.push({ city, rank });
  }
  scored.sort((a, b) => b.rank - a.rank);
  return scored.slice(0, limit).map(({ city, rank }) => ({
    ...city,
    match: rank === 3 ? 'exact' : rank === 2 ? 'prefix' : 'contains'
  }));
}

/** 城市对应的**国内**攻略（没有则 null）。 */
export function travelGuideForCity(city: TravelCity | null | undefined): TravelDestination | null {
  if (!city) return null;
  if (city.guideId) {
    const hit = TRAVEL_DESTINATIONS.find((d) => d.id === city.guideId);
    if (hit) return hit;
  }
  return GUIDE_BY_NAME.get(city.zh) ?? null;
}

/** 按标准中文名取老 48 城里的城市（路线估算用；输入解析走 resolveTravelCity）。 */
export function findTravelCity(zh: string): TravelCity | null {
  return LEGACY_BY_ZH.get(zh) ?? null;
}

/** 城市在界面上的名字：英文界面用英文名，绝不露中文地名。 */
export function cityLabel(city: TravelCity, isEn: boolean): string {
  return isEn ? city.en : city.zh;
}

/** 港澳台与大陆同属一个出行范围（跨境判断见 travelRoute.isCrossBorder）。 */
export const DOMESTIC_COUNTRY_GROUP = new Set(['CN', 'HK', 'MO', 'TW']);
