/**
 * 旅行页的全球城市表：索引与匹配（2026-12-10，纯逻辑，无 Taro / React / 网络依赖）。
 *
 * 为什么要单独一层索引：城市表有 3000+ 条，且是**按需 fetch 的静态资源**
 * （`assets/travel/cities.json`，见 .tools/build-travel-cities.mjs）。页面不能直接
 * import 它（会进主包），所以这一层只负责「给一份数据 → 建索引 → 回答两个问题」：
 *   ① 这个输入到底指哪座城（resolve，认不出就 null）；
 *   ② 输入中时该给哪 6 条候选（suggest，按匹配度 + 人口排序）。
 *
 * ★ 优先级（与 travelCities.ts 的老 48 城口径一致，不许反过来）：
 *   老 48 城的中文口语别名（沪 / 羊城 / 鹏城）**优先于**数据集里的通用名 ——
 *   数据集里 "York" 有英国约克与美国约克两条，用户写「约克」时先给英国那条
 *   （校订表指定的那条），而不是人口更大的美国小镇。
 *
 * ★ 认不出返回 null，**绝不返回默认城市** —— 页面据此明说「没认出来」。
 *
 * 支持写法：
 *   · 中文名 / 英文名 / 数据集里的繁体名与旧译（東京 / 漢城）；
 *   · 国家 + 城市：「日本 东京」「日本东京」「Tokyo, Japan」「Japan Tokyo」；
 *   · 只写国家：不当作城市（resolve 返回 null），但候选会给该国主要城市。
 */
import type { TravelCity } from './travelCities';
import { LEGACY_CITIES, legacyForms, legacyIndex } from './travelCities';
import { noteIdForCity } from './travelCityNotes';

/** cities.json 里的一行（字段名取短名，省 30% 体积；含义见 build 脚本） */
export interface CityTableRow {
  z: string;
  e: string;
  c: string;
  lat: number;
  lon: number;
  p: number;
  t?: string;
  alt?: string[];
  /** 1 = 人工校订 / 保留本名的城市（建精确匹配表时优先登记） */
  cur?: number;
}

export interface CityTableData {
  meta: Record<string, string | number>;
  countries: Record<string, { zh: string; en: string }>;
  cities: CityTableRow[];
}

export type CityMatchKind = 'exact' | 'prefix' | 'contains' | 'popular' | 'country';

export interface CitySuggestion extends TravelCity {
  match: CityMatchKind;
}

/** 归一：小写、去空白、去分隔符。英文 "New York" / "newyork" / "New-York" 视为同一个键。 */
export function normalizeCityKey(input: string | null | undefined): string {
  return String(input ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[-_.'’·・]/g, '');
}

/** 国家名的口语写法（数据集只有「美国/英国」这类标准简体名，繁体与俗称在此补齐）。 */
const COUNTRY_EXTRA: Record<string, string> = {
  中國: 'CN',
  美國: 'US',
  英國: 'GB',
  法國: 'FR',
  德國: 'DE',
  義大利: 'IT',
  意大利: 'IT',
  西班牙: 'ES',
  俄羅斯: 'RU',
  韓國: 'KR',
  泰國: 'TH',
  馬來西亞: 'MY',
  越南: 'VN',
  菲律賓: 'PH',
  印度尼西亞: 'ID',
  印尼: 'ID',
  澳大利亞: 'AU',
  紐西蘭: 'NZ',
  新西蘭: 'NZ',
  加拿大: 'CA',
  土耳其: 'TR',
  印度: 'IN',
  埃及: 'EG',
  南非: 'ZA',
  日本: 'JP'
};

/** 英文俗称（数据集里是正式名：United States of America / United Kingdom） */
const COUNTRY_EN_ALIAS: Record<string, string> = {
  usa: 'US',
  us: 'US',
  america: 'US',
  uk: 'GB',
  britain: 'GB',
  england: 'GB',
  korea: 'KR',
  'southkorea': 'KR',
  uae: 'AE',
  emirates: 'AE',
  holland: 'NL',
  deutschland: 'DE',
  czech: 'CZ'
};

export interface CityIndex {
  /** 合并去重后的城市（老 48 城在前，其后按人口降序） */
  cities: TravelCity[];
  countries: Record<string, { zh: string; en: string }>;
  /** 归一后的写法 → 城市（同名只留优先级最高的一条） */
  exact: Map<string, TravelCity>;
  /** 归一后的国家写法 → 国家代码 */
  countryKeys: Map<string, string>;
  /** 国家代码 → 该国城市（按人口降序） */
  byCountry: Map<string, TravelCity[]>;
  /** 每座城的全部可匹配写法（已归一） */
  forms: Map<TravelCity, string[]>;
  /** 空输入时的热门城市 */
  popular: TravelCity[];
}

/** 老 48 城的顺序即「常用度」，空态热门沿用这个顺序。 */
const POPULAR_LEGACY_COUNT = 6;

/** 把 fetch 回来的表 + 老 48 城建成本地索引。重复中文名以老 48 城为准。 */
export function buildCityIndex(data: CityTableData | null | undefined): CityIndex {
  const countries: Record<string, { zh: string; en: string }> = {};
  const cities: TravelCity[] = [];
  const seenZh = new Set<string>();

  for (const c of LEGACY_CITIES) {
    cities.push(c);
    seenZh.add(c.zh);
  }

  const table = data && Array.isArray(data.cities) ? data : null;
  if (table) {
    Object.assign(countries, table.countries || {});
    table.cities.forEach((row) => {
      if (!row || !row.z || !row.e || !row.c) return;
      if (seenZh.has(row.z)) return; // 老 48 城已经有一份，别给用户两条同名候选
      seenZh.add(row.z);
      const label = countries[row.c] || { zh: row.c, en: row.c };
      cities.push({
        zh: row.z,
        en: row.e,
        country: row.c,
        countryZh: label.zh,
        countryEn: label.en,
        lat: row.lat,
        lon: row.lon,
        guideId: null,
        noteId: noteIdForCity(row.e, row.c),
        pop: row.p,
        tz: row.t,
        alt: row.alt,
        primary: row.cur === 1,
        legacy: false
      });
    });
  }

  const exact = new Map<string, TravelCity>();
  const forms = new Map<TravelCity, string[]>();
  const byCountry = new Map<string, TravelCity[]>();

  for (const city of cities) {
    const list: string[] = [];
    const push = (s: string | null | undefined) => {
      const k = normalizeCityKey(s);
      if (k) list.push(k);
    };
    push(city.zh);
    push(city.en);
    // 数据集里的繁体名与旧译（東京 / 漢城 / NYC / 三藩市）也认；它们只是别名，不上屏
    (city.alt || []).forEach(push);
    if (city.legacy) legacyForms(city).forEach(push);
    else push(`${city.zh}${city.countryZh}`);
    forms.set(city, [...new Set(list)]);

    const bucket = byCountry.get(city.country) || [];
    bucket.push(city);
    byCountry.set(city.country, bucket);
  }

  // 精确命中：老 48 城与**人工校订城**先登记，其余不覆盖它们。
  // 反例：York 美国(218k) 与 York 英国(158k) 英文名相同，若按人口登记，
  // 用户输入「York」会拿到美国小镇，而「约克」拿到英国 —— 同一个词两个结果，说不清。
  const primary = cities.filter((c) => c.legacy || c.primary);
  const rest = cities.filter((c) => !(c.legacy || c.primary));
  for (const city of [...primary, ...rest]) {
    for (const key of forms.get(city) || []) {
      if (!exact.has(key)) exact.set(key, city);
    }
  }

  // 每个国家内按人口降序（老 48 城没有 pop，用 legacy 顺序占位）
  for (const [code, list] of byCountry) {
    list.sort((a, b) => (b.pop ?? 0) - (a.pop ?? 0) || legacyIndex(a) - legacyIndex(b));
    byCountry.set(code, list);
  }

  const countryKeys = new Map<string, string>();
  for (const [code, label] of Object.entries(countries)) {
    countryKeys.set(normalizeCityKey(code), code);
    countryKeys.set(normalizeCityKey(label.zh), code);
    countryKeys.set(normalizeCityKey(label.en), code);
  }
  for (const [raw, code] of Object.entries(COUNTRY_EXTRA)) {
    if (raw.endsWith('2')) continue;
    countryKeys.set(normalizeCityKey(raw), code);
  }
  for (const [raw, code] of Object.entries(COUNTRY_EN_ALIAS)) {
    countryKeys.set(normalizeCityKey(raw), code);
  }
  // 老 48 城所在的中国香港/澳门/台湾也允许写国家名（数据集里有这些地区标签）
  countryKeys.set(normalizeCityKey('中国香港'), 'HK');
  countryKeys.set(normalizeCityKey('中国澳门'), 'MO');
  countryKeys.set(normalizeCityKey('中国台湾'), 'TW');

  const popular = cities.slice(0, POPULAR_LEGACY_COUNT);

  return { cities, countries, exact, countryKeys, byCountry, forms, popular };
}

/** 行政区/通用后缀：只剥一层，「北京市」→「北京」，剥完仍认不出就 null。 */
const CITY_SUFFIXES = ['特别行政区', '自治区', '自治州', '地区', '省', '市', 'city'];

/** 把输入拆成「国家 + 城市」两半。返回的 city 部分是原文（未归一）。 */
export function splitCountryAndCity(
  index: CityIndex,
  input: string | null | undefined
): { country: string | null; city: string } {
  const raw = String(input ?? '').trim();
  if (!raw) return { country: null, city: '' };

  // ① 有分隔符：「日本 东京」「Tokyo, Japan」
  const tokens = raw.split(/[\s\u3000,，、/|;；]+/).filter(Boolean);
  if (tokens.length > 1) {
    let code: string | null = null;
    const rest: string[] = [];
    for (const token of tokens) {
      const hit = index.countryKeys.get(normalizeCityKey(token));
      if (hit && !code) code = hit;
      else rest.push(token);
    }
    if (code) return { country: code, city: rest.join(' ') };
  }

  // ② 没有分隔符：「日本东京」「Japan Tokyo」（按国家名的长度从长到短剥）
  const wholeKey = normalizeCityKey(raw);
  const countryList = [...index.countryKeys.entries()]
    .filter(([key]) => key.length >= 2)
    .sort((a, b) => b[0].length - a[0].length);
  for (const [key, code] of countryList) {
    // 两字母的国家代码（us / jp / in）太短，拿来当前缀剥会误伤英文城市名（chicago → ch + icago）
    if (/^[a-z]{2}$/.test(key)) continue;
    // 整串就是一个国家名（japan / 日本）时也要能识别成「只写了国家」，所以取 < 而不是 <=
    if (wholeKey.length < key.length) continue;
    if (wholeKey.startsWith(key)) {
      const restKey = wholeKey.slice(key.length);
      return { country: code, city: restKey };
    }
    if (wholeKey.endsWith(key)) {
      const restKey = wholeKey.slice(0, wholeKey.length - key.length);
      return { country: code, city: restKey };
    }
  }
  return { country: null, city: raw };
}

function matchInScope(index: CityIndex, query: string, country: string | null): TravelCity | null {
  const q = normalizeCityKey(query);
  if (!q) return null;
  const direct = index.exact.get(q);
  if (direct && (!country || direct.country === country)) return direct;
  if (direct && country && direct.country !== country) {
    // 国家限定与命中城不符：在该国里再找一次同名写法（如「圣地亚哥 智利」）
    const bucket = index.byCountry.get(country) || [];
    const hit = bucket.find((c) => (index.forms.get(c) || []).includes(q));
    if (hit) return hit;
  }
  for (const suffix of CITY_SUFFIXES) {
    if (!q.endsWith(normalizeCityKey(suffix))) continue;
    const stripped = q.slice(0, q.length - normalizeCityKey(suffix).length);
    if (!stripped) continue;
    const hit = index.exact.get(stripped);
    if (hit && (!country || hit.country === country)) return hit;
  }
  return null;
}

/** 认城市。认不出返回 null —— 调用方必须明说，不许拿默认城市顶上。 */
export function resolveCityInIndex(index: CityIndex | null, input: string | null | undefined): TravelCity | null {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  if (!index) return legacyResolve(raw);

  // ① 整串就是一个城市名（「新加坡」既是国家也是城市，城市优先）
  const whole = index.exact.get(normalizeCityKey(raw));
  if (whole) return whole;

  // ② 国家 + 城市
  const split = splitCountryAndCity(index, raw);
  if (split.country) {
    const hit = matchInScope(index, split.city, split.country);
    if (hit) return hit;
  }

  // ③ 剥行政区后缀
  return matchInScope(index, raw, null);
}

function legacyResolve(raw: string): TravelCity | null {
  const key = normalizeCityKey(raw);
  return LEGACY_CITIES.find((c) => legacyForms(c).some((f) => normalizeCityKey(f) === key)) || null;
}

function rankOf(forms: string[], q: string): number {
  let best = 0;
  for (const form of forms) {
    if (form === q) return 3;
    if (form.startsWith(q)) best = Math.max(best, 2);
    else if (q.length >= 2 && form.includes(q)) best = Math.max(best, 1);
  }
  return best;
}

const MATCH_LABEL: Record<number, CityMatchKind> = { 3: 'exact', 2: 'prefix', 1: 'contains' };

/**
 * 候选：空输入给热门城市；只写国家给该国主要城市；其余按
 * 「完全命中 → 前缀 → 包含」排序，同档按人口降序（结果稳定，不随机）。
 */
export function suggestCitiesInIndex(
  index: CityIndex | null,
  input: string | null | undefined,
  limit = 6
): CitySuggestion[] {
  const raw = String(input ?? '').trim();
  const cap = Math.max(1, Math.min(limit, 20));
  if (!index) {
    // 表还没到（或加载失败）：只认老 48 城，但匹配档位照实标，不假装这些是「热门」
    return LEGACY_CITIES.filter((c) => {
      if (!raw) return true;
      return rankOf(legacyForms(c), normalizeCityKey(raw)) > 0;
    })
      .slice(0, cap)
      .map((c) => {
        const rank = raw ? rankOf(legacyForms(c), normalizeCityKey(raw)) : 0;
        return { ...c, match: (rank ? MATCH_LABEL[rank] : 'popular') as CityMatchKind };
      });
  }
  if (!raw) return index.popular.slice(0, cap).map((c) => ({ ...c, match: 'popular' as const }));

  const split = splitCountryAndCity(index, raw);
  // 只写了国家时 split.city 是空串 —— 不能退回 raw（否则「japan」会被当成城市名去匹配，0 条）
  const q = split.country ? normalizeCityKey(split.city) : normalizeCityKey(raw);

  // 只写了国家：给该国主要城市（不是「认出了城市」，所以匹配档位单独标 count 类）
  // 只写了国家：给该国主要城市。但「新加坡」这种「国家名同时是城市名」的输入要先走城市匹配。
  if (split.country && !q && !index.exact.has(normalizeCityKey(raw))) {
    const bucket = index.byCountry.get(split.country) || [];
    return bucket.slice(0, cap).map((c) => ({ ...c, match: 'country' as const }));
  }

  const scored: { city: TravelCity; rank: number }[] = [];
  for (const city of index.cities) {
    if (split.country && city.country !== split.country) continue;
    const rank = rankOf(index.forms.get(city) || [city.zh], q);
    if (rank > 0) scored.push({ city, rank });
  }
  scored.sort(
    (a, b) =>
      b.rank - a.rank ||
      (b.city.pop ?? 0) - (a.city.pop ?? 0) ||
      legacyIndex(a.city) - legacyIndex(b.city)
  );
  return scored.slice(0, cap).map(({ city, rank }) => ({ ...city, match: MATCH_LABEL[rank] }));
}

/** 认不出时给的示例城市：国内 3 个 + 境外 3 个（用户能照着改）。 */
export const CITY_EXAMPLE_NAMES = ['北京', '上海', '杭州', '东京', '巴黎', '纽约'];

export function exampleCities(index: CityIndex | null): TravelCity[] {
  const out: TravelCity[] = [];
  for (const name of CITY_EXAMPLE_NAMES) {
    const hit = resolveCityInIndex(index, name);
    if (hit) out.push(hit);
  }
  return out;
}

/** 界面标签：英文界面用英文名，绝不露中文地名。 */
export function cityLabelOf(city: TravelCity, isEn: boolean): string {
  return isEn ? city.en : city.zh;
}

/** 境外城市才显示国家（国内城市多写一个国家名是噪音）。 */
export function cityCountryLabel(city: TravelCity, isEn: boolean): string {
  if (city.country === 'CN') return '';
  return isEn ? city.countryEn : city.countryZh;
}
