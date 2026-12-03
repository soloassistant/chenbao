/**
 * 天气详情：15 天逐日预报（Open-Meteo daily 接口，免 key）。
 *
 * 为什么单独一个文件而不是塞进 weather.ts：weather.ts 是「今日一行」的数据源，
 * 只取 forecast_days=1；详情要 15 天 × 5 个字段，请求形状和缓存策略都不同。
 * 两者共用 `utils/weatherView.ts` 的天气码映射，展示语义仍然只有一处。
 *
 * 关于「降雨地区」：Open-Meteo 不提供降雨分布图/雷达（那是彩云、和风的强项，
 * 需要商业授权），能表达的是「哪几天有雨、概率多大、预计下多少」。
 * 本模块按这个口径取数，不假装有雷达图。
 */

const FETCH_TIMEOUT = 8000;

export interface WeatherDetailDay {
  /** YYYY-MM-DD（接口给什么就是什么，不做时区二次转换） */
  date: string;
  /** WMO 天气码，渲染时用 weatherIcon / weatherLabel 转 */
  code: number;
  max: number;
  min: number;
  /** 当日最大降水概率 %，取不到为 null */
  precipProb: number | null;
  /** 当日降水量合计 mm，取不到为 null */
  precipSum: number | null;
}

interface GeoResponse {
  results?: Array<{ name: string; latitude: number; longitude: number }>;
}

interface ForecastDailyResponse {
  daily?: {
    time?: string[];
    temperature_2m_max?: number[];
    temperature_2m_min?: number[];
    weather_code?: number[];
    precipitation_probability_max?: Array<number | null>;
    precipitation_sum?: number[];
  };
}

function fetchJson<T>(url: string): Promise<T> {
  return Promise.race([
    fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json() as Promise<T>;
    }),
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), FETCH_TIMEOUT))
  ]);
}

/** 把 daily 数组转成逐日记录；任一天缺温度就跳过那一天（不编数字） */
export function mapDaily(d: ForecastDailyResponse['daily']): WeatherDetailDay[] {
  if (!d || !Array.isArray(d.time) || d.time.length === 0) return [];
  const out: WeatherDetailDay[] = [];
  for (let i = 0; i < d.time.length; i += 1) {
    const max = d.temperature_2m_max?.[i];
    const min = d.temperature_2m_min?.[i];
    if (typeof max !== 'number' || typeof min !== 'number') continue;
    const prob = d.precipitation_probability_max?.[i];
    const sum = d.precipitation_sum?.[i];
    out.push({
      date: d.time[i],
      code: d.weather_code?.[i] ?? 0,
      max: Math.round(max),
      min: Math.round(min),
      precipProb: typeof prob === 'number' ? Math.round(prob) : null,
      precipSum: typeof sum === 'number' ? Math.round(sum * 10) / 10 : null
    });
  }
  return out;
}

/** H5 直连（浏览器 CORS 可用）。微信小程序端走云函数 action=weatherDetail。 */
export async function fetchWeatherDetailDirect(city: string, days = 15): Promise<WeatherDetailDay[] | null> {
  try {
    const geo = await fetchJson<GeoResponse>(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh`
    );
    const loc = (geo.results || [])[0];
    if (!loc) return null;
    const fc = await fetchJson<ForecastDailyResponse>(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
        '&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,precipitation_sum' +
        `&timezone=auto&forecast_days=${Math.min(Math.max(days, 1), 16)}`
    );
    const list = mapDaily(fc.daily);
    return list.length > 0 ? list : null;
  } catch (err) {
    console.warn('[weatherDetail] fetch failed:', err);
    return null;
  }
}

/** 供断言使用的纯函数：挑出「有雨」的天（概率 ≥ 阈值 或 降水量 > 0） */
export function rainyDays(list: WeatherDetailDay[], threshold = 50): WeatherDetailDay[] {
  if (!Array.isArray(list)) return [];
  return list.filter((d) => (d.precipProb != null && d.precipProb >= threshold) || (d.precipSum != null && d.precipSum > 0));
}

/** 详情页顶部的一句话摘要：把「哪天有雨」压成一行，没有雨就明说。
 *
 *  报**概率最高**的那一天，不是第一个有雨的日子 —— 12-05 概率 14% 和 12-07 概率 61%
 *  同为「有雨」，拿 14% 当代表会让人以为这波雨很虚（实测截图就是这么显示的）。 */
export function detailSummary(list: WeatherDetailDay[], lang: 'zh' | 'en'): string {
  const rainy = rainyDays(list);
  if (lang === 'en') {
    if (rainy.length === 0) return 'No rain expected in the next 15 days';
    const peak = rainy.reduce((a, b) => ((b.precipProb ?? 0) > (a.precipProb ?? 0) ? b : a));
    return `Wettest day ${peak.date} (${peak.precipProb ?? '—'}%), ${rainy.length} day(s) with rain`;
  }
  if (rainy.length === 0) return '未来 15 天暂无降水';
  const peak = rainy.reduce((a, b) => ((b.precipProb ?? 0) > (a.precipProb ?? 0) ? b : a));
  return `${peak.date} 降水概率最高（${peak.precipProb ?? '—'}%），共 ${rainy.length} 天有降水`;
}

/** 详情行的日期标签：前两行说「今天/明天」，其余说星期。
 *
 *  为什么不显示 M/D：15 天内不会跨月歧义，而「周五」比「12/5」更能回答
 *  「这周末能不能出门」。日期本身已经在顶部标题的语境里。
 */
export function dayLabelOf(date: string, index: number, lang: 'zh' | 'en'): string {
  const zh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const en = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (index === 0) return lang === 'en' ? 'Today' : '今天';
  if (index === 1) return lang === 'en' ? 'Tomorrow' : '明天';
  const d = new Date(`${date}T00:00:00`);
  const w = Number.isNaN(d.getTime()) ? -1 : d.getDay();
  if (w < 0) return date;
  return (lang === 'en' ? en : zh)[w];
}
