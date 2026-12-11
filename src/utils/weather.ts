/**
 * Open-Meteo 天气直连（H5 线上无 /api/briefing 同源接口时的真实数据源）
 * 免 key、支持浏览器 CORS。
 *
 * 2026-12-03 调整：
 * - 改用 `current=` 接口（`current_weather=true` 是旧接口，字段名不带下划线且没有体感/风速）；
 *   一次取齐 温度/天气码/体感/风速 + 今日 最高/最低/最大降水概率，供穿衣建议使用。
 * - 返回**结构化事实**，文案交给 `utils/weatherView.ts` 按语言生成（英文模式不再残留中文）。
 *   `text` 字段仍保留并用中文拼好 —— 旧缓存、旧调用方（如桌面右栏历史数据）靠它兜底。
 */

import { formatWeatherLine, type WeatherFacts, type WeatherHour } from './weatherView';

const FETCH_TIMEOUT = 8000;

/** Open-Meteo geocoding 返回（只声明实际用到的字段） */
interface GeoResponse {
  results?: Array<{ name: string; latitude: number; longitude: number }>;
}

/** Open-Meteo forecast 返回（新 current 接口，字段带下划线） */
interface ForecastResponse {
  current?: {
    temperature_2m?: number;
    weather_code?: number;
    apparent_temperature?: number;
    wind_speed_10m?: number;
  };
  daily?: {
    temperature_2m_min?: number[];
    temperature_2m_max?: number[];
    precipitation_probability_max?: Array<number | null>;
  };
  hourly?: {
    /** 本地时刻 ISO 串，形如 2026-12-09T14:00（timezone=auto） */
    time?: string[];
    temperature_2m?: number[];
    precipitation_probability?: Array<number | null>;
  };
}

/**
 * hourly → 12 个偶数整点（0,2,…,22 时）。
 *
 * 为什么要抽成偶数点：24 个点在 300px 宽的卡上每点间距 12px，折线全是细碎抖动，
 * 反而看不出「几点最高、几点转凉」；隔一小时取一个点，形状清楚且省一半数据。
 * 时间取 `time[i]` 的**小时位**（接口按 timezone=auto 给本地时刻，不再二次换算）。
 * 少于 6 个点视为没有（半个白天的曲线没有形状可言，渲染层会退回区间条）。
 */
export function mapHourly(h: ForecastResponse['hourly']): WeatherHour[] | null {
  if (!h || !Array.isArray(h.time) || !Array.isArray(h.temperature_2m)) return null;
  const out: WeatherHour[] = [];
  for (let i = 0; i < h.time.length; i += 1) {
    const stamp = h.time[i];
    if (typeof stamp !== 'string' || stamp.length < 13) continue;
    const hour = Number(stamp.slice(11, 13));
    if (!Number.isFinite(hour) || hour % 2 !== 0) continue;
    const t = h.temperature_2m[i];
    if (typeof t !== 'number' || !Number.isFinite(t)) continue;
    const p = h.precipitation_probability?.[i];
    out.push({ h: hour, t: Math.round(t * 10) / 10, p: typeof p === 'number' ? Math.round(p) : null });
  }
  return out.length >= 6 ? out : null;
}

function fetchJson<T>(url: string): Promise<T> {
  return Promise.race([
    fetch(url).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json() as Promise<T>;
    }),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), FETCH_TIMEOUT))
  ]);
}

/** 结构化天气 + 兼容旧消费方的整句文案 */
export interface WeatherNow extends WeatherFacts {
  text: string;
  updateTime: string;
}

/** 城市名 → Open-Meteo 认可的规范地名；查不到返回 null。
 *
 * 为什么单独暴露：手动设置城市时若直接存用户输入（「杭州」写成「杭州市」「hangzhou」），
 * 下游 geocoding 可能命中别的同名地点或查不到 —— 用户会看到「已保存」但天气是错的。
 * 保存前先用这个函数换取规范名，存规范名，才算真的设置成功。
 */
export async function resolveCityName(name: string): Promise<string | null> {
  const keyword = name.trim();
  if (!keyword) return null;
  try {
    const geo = await fetchJson<GeoResponse>(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(keyword)}&count=1&language=zh`
    );
    const loc = (geo.results || [])[0];
    return loc ? loc.name : null;
  } catch (err) {
    console.warn('[weather] resolve city failed:', err);
    return null;
  }
}

/** 城市名 → 现况天气；失败返回 null（调用方保持降级，不阻塞晨报） */
export async function fetchWeatherDirect(city: string): Promise<WeatherNow | null> {
  try {
    const geo = await fetchJson<GeoResponse>(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=zh`
    );
    const loc = (geo.results || [])[0];
    if (!loc) return null;

    const fc = await fetchJson<ForecastResponse>(
      `https://api.open-meteo.com/v1/forecast?latitude=${loc.latitude}&longitude=${loc.longitude}` +
        '&current=temperature_2m,weather_code,apparent_temperature,wind_speed_10m' +
        '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max' +
        // 逐小时只取今天的温度与降水概率 —— 卡片上画的是「今天怎么变」，明天的曲线没人看
        '&hourly=temperature_2m,precipitation_probability' +
        '&timezone=auto&forecast_days=1'
    );
    const cur = fc.current;
    // 温度是硬前提：取不到就是这次失败，返回 null 让上层走降级（不编一个 0°C 出来）
    if (!cur || typeof cur.temperature_2m !== 'number') return null;

    const first = <T,>(arr?: T[]): T | undefined => (arr && arr.length > 0 ? arr[0] : undefined);
    const minRaw = first(fc.daily?.temperature_2m_min);
    const maxRaw = first(fc.daily?.temperature_2m_max);
    const precipRaw = first(fc.daily?.precipitation_probability_max);

    const weather: WeatherNow = {
      text: '',
      updateTime: new Date().toISOString(),
      city: loc.name,
      code: typeof cur.weather_code === 'number' ? cur.weather_code : undefined,
      temp: Math.round(cur.temperature_2m),
      min: typeof minRaw === 'number' ? Math.round(minRaw) : null,
      max: typeof maxRaw === 'number' ? Math.round(maxRaw) : null,
      precip: typeof precipRaw === 'number' ? Math.round(precipRaw) : null,
      apparent: typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : null,
      wind: typeof cur.wind_speed_10m === 'number' ? Math.round(cur.wind_speed_10m) : null,
      hourly: mapHourly(fc.hourly)
    };
    // 兼容字段：旧 UI / 旧缓存读 text。结构化字段齐全时新渲染层不会用它。
    weather.text = formatWeatherLine(weather, 'zh');
    return weather;
  } catch (err) {
    console.warn('[weather] direct fetch failed:', err);
    return null;
  }
}
