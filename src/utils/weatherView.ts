/**
 * 天气展示层 —— 天气码表、图标、文案、穿衣建议的**单一事实来源**。
 *
 * 为什么单独一个文件（2026-12-03）：
 * 1. 原先 WMO 码表在 `src/utils/weather.ts`、`cloudfunctions/webSearch/index.js`、
 *    `.tools/static-server.js` 各存一份中文表（三处手工同步，注释自己写着"改一处要三处"）。
 *    数据层只该返回事实，**展示语义收口到这一个文件**，前端所有消费点（晨报行、桌面右栏、TTS）
 *    都从这里取，避免再次出现"三处各说一套"。
 * 2. 英文模式必须不残留中文（PRD 非功能要求）。原先把 `，当前 X°C，今日 a~b°C` 拼死在
 *    数据层，英文界面必然出中文。现在文案按 lang 在渲染时生成，语言问题在前端一处解决，
 *    云函数不需要知道用户语言（也就不用为多语言改接口签名）。
 * 3. 云函数/旧缓存可能只给 `text` 没有结构化字段 —— `formatWeatherLine` 会回退到 `text`，
 *    保证老数据不白屏、不显示空行。
 *
 * 约定：
 * - 城市名不翻译（专有名词，Open-Meteo geocoding 也不保证英文规范名）；
 *   只翻译「今日/降水/穿衣/带伞」这类界面词与天气现象名。
 * - 温度统一 °C，取整（晨报不需要小数位的假精度）。
 */

export type WeatherLang = 'zh' | 'en';

/** 天气事实（数据层返回的最小契约；字段缺失一律按"旧数据"降级处理） */
export interface WeatherFacts {
  /** 兼容旧消费方的整句文案（中文）；结构化字段齐全时渲染层不再使用 */
  text?: string;
  /** 城市名（用户设置/定位得到；不翻译） */
  city?: string;
  /** WMO weather code */
  code?: number;
  /** 当前气温 °C */
  temp?: number;
  /** 今日最低 °C */
  min?: number | null;
  /** 今日最高 °C */
  max?: number | null;
  /** 今日最大降水概率 %（0-100） */
  precip?: number | null;
  /** 当前体感温度 °C（穿衣建议优先用它） */
  apparent?: number | null;
  /** 当前风速 km/h */
  wind?: number | null;
  /** true = 兜底缓存而不是刚取到的实时值（本地预览的磁盘缓存等），渲染层须标注 */
  stale?: boolean;
}

interface WeatherMeta {
  zh: string;
  en: string;
  icon: string;
  /** 是否降水类（用于「带伞」提示，与降水概率取并集） */
  wet?: boolean;
}

/** WMO 天气码 → 名称 + 图标。中文名与历史输出保持一致，避免老用户看到措辞突变。 */
const WMO: Record<number, WeatherMeta> = {
  0: { zh: '晴', en: 'Clear', icon: '☀️' },
  1: { zh: '多云', en: 'Partly cloudy', icon: '⛅' },
  2: { zh: '多云', en: 'Partly cloudy', icon: '⛅' },
  3: { zh: '阴', en: 'Overcast', icon: '☁️' },
  45: { zh: '雾', en: 'Fog', icon: '🌫️' },
  48: { zh: '雾', en: 'Fog', icon: '🌫️' },
  51: { zh: '毛毛雨', en: 'Light drizzle', icon: '🌦️', wet: true },
  53: { zh: '毛毛雨', en: 'Drizzle', icon: '🌦️', wet: true },
  55: { zh: '毛毛雨', en: 'Heavy drizzle', icon: '🌦️', wet: true },
  56: { zh: '冻毛毛雨', en: 'Freezing drizzle', icon: '🌧️', wet: true },
  57: { zh: '冻毛毛雨', en: 'Freezing drizzle', icon: '🌧️', wet: true },
  61: { zh: '小雨', en: 'Light rain', icon: '🌧️', wet: true },
  63: { zh: '中雨', en: 'Rain', icon: '🌧️', wet: true },
  65: { zh: '大雨', en: 'Heavy rain', icon: '🌧️', wet: true },
  66: { zh: '冻雨', en: 'Freezing rain', icon: '🌧️', wet: true },
  67: { zh: '冻雨', en: 'Freezing rain', icon: '🌧️', wet: true },
  71: { zh: '小雪', en: 'Light snow', icon: '🌨️', wet: true },
  73: { zh: '中雪', en: 'Snow', icon: '🌨️', wet: true },
  75: { zh: '大雪', en: 'Heavy snow', icon: '🌨️', wet: true },
  77: { zh: '雪粒', en: 'Snow grains', icon: '🌨️', wet: true },
  80: { zh: '阵雨', en: 'Showers', icon: '🌦️', wet: true },
  81: { zh: '阵雨', en: 'Showers', icon: '🌦️', wet: true },
  82: { zh: '强阵雨', en: 'Heavy showers', icon: '🌧️', wet: true },
  85: { zh: '阵雪', en: 'Snow showers', icon: '🌨️', wet: true },
  86: { zh: '阵雪', en: 'Snow showers', icon: '🌨️', wet: true },
  95: { zh: '雷阵雨', en: 'Thunderstorm', icon: '⛈️', wet: true },
  96: { zh: '雷阵雨伴冰雹', en: 'Thunderstorm with hail', icon: '⛈️', wet: true },
  99: { zh: '雷阵雨伴冰雹', en: 'Thunderstorm with hail', icon: '⛈️', wet: true }
};

/** 码表未覆盖时的兜底：不假装知道，按"多云"给图标但文案说"未知"更诚实 —— 
 *  这里选择沿用旧行为（多云 + ⛅），因为 Open-Meteo 不会返回表外码，
 *  真出现表外码说明数据源变了，宁可显示一个中性值也不要空字符串。 */
const FALLBACK: WeatherMeta = { zh: '多云', en: 'Cloudy', icon: '⛅' };

function meta(code?: number): WeatherMeta | null {
  if (typeof code !== 'number') return null;
  return WMO[code] || FALLBACK;
}

/** 天气图标：无结构化 code（旧数据）时给中性图标，与旧界面一致 */
export function weatherIcon(code?: number): string {
  return meta(code)?.icon || '🌤';
}

/** 天气现象名 */
export function weatherLabel(code: number | undefined, lang: WeatherLang): string {
  const m = meta(code);
  if (!m) return '';
  return lang === 'en' ? m.en : m.zh;
}

function round(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
}

/**
 * 晨报天气行文案。
 * 结构化字段不全 → 回退 `text`（云端旧版本/旧缓存），绝不拼出「北京 0°C」这种假数据。
 */
export function formatWeatherLine(w: WeatherFacts, lang: WeatherLang): string {
  if (typeof w.code !== 'number' || typeof w.temp !== 'number') {
    return (w.text || '').trim();
  }
  const city = (w.city || '').trim();
  const label = weatherLabel(w.code, lang);
  const temp = `${round(w.temp)}°C`;
  const min = round(w.min);
  const max = round(w.max);
  const precip = round(w.precip);

  if (lang === 'en') {
    const head = [city, label].filter(Boolean).join(' ');
    const bits = [head ? `${head}, ${temp} now` : `${temp} now`];
    if (min != null && max != null) bits.push(`today ${min}–${max}°C`);
    // 0% 不显示：既占宽度（英文会把 "rain" 挤到第二行），又没有信息量
    // —— "不带伞" 的语义已由穿衣建议覆盖（有雨时才提示 take an umbrella）
    if (precip != null && precip > 0) bits.push(`${precip}% rain`);
    return bits.join(', ');
  }
  const head = [city, label].filter(Boolean).join(' ');
  const bits = [head ? `${head}，当前 ${temp}` : `当前 ${temp}`];
  if (min != null && max != null) bits.push(`今日 ${min}~${max}°C`);
  if (precip != null && precip > 0) bits.push(`降水 ${precip}%`);
  return bits.join('，');
}

/** 体感优先，其次当前气温，最后用今日均温估算 —— 三级兜底，绝不用 0°C 顶替未知 */
function feelsLike(w: WeatherFacts): number | null {
  const apparent = round(w.apparent);
  if (apparent != null) return apparent;
  const temp = round(w.temp);
  if (temp != null) return temp;
  const min = round(w.min);
  const max = round(w.max);
  if (min != null && max != null) return Math.round((min + max) / 2);
  return null;
}

/** 穿衣建议分段：**降序**排列，命中第一个 t >= min 的分段 */
const DRESS_BANDS: Array<{ min: number; zh: string; en: string }> = [
  { min: 30, zh: '短袖短裤，注意防晒补水', en: 'T-shirt and shorts; sunscreen and water' },
  { min: 25, zh: '短袖或薄长袖，室内备件薄外套', en: 'T-shirt or light long sleeves; a thin layer indoors' },
  { min: 20, zh: '长袖加长裤，早晚备件薄外套', en: 'Long sleeves and trousers; light jacket for mornings' },
  { min: 15, zh: '薄外套或针织衫，长裤', en: 'Light jacket or knitwear with trousers' },
  { min: 10, zh: '夹克或风衣，早晚偏凉', en: 'Jacket or trench coat; cool mornings' },
  { min: 5, zh: '厚外套或毛衣，注意保暖', en: 'Warm coat or sweater; keep warm' },
  { min: 0, zh: '棉服或羽绒服，做好防寒', en: 'Padded or down jacket' },
  { min: -99, zh: '羽绒服加保暖内衣，减少户外停留', en: 'Down jacket with thermal layers; limit time outdoors' }
];

/**
 * 小人换装档位：**下标与 DRESS_BANDS 一一对应**。
 * 改分段顺序/条数必须同时改这里 —— 否则文案与形象会各说一套。
 * 类型收窄到字面量联合，`DressingBuddy` 的映射表会在编译期查漏。
 */
export type DressTier =
  | 'hot'
  | 'tee'
  | 'lightLayer'
  | 'jacket'
  | 'trench'
  | 'warmCoat'
  | 'down'
  | 'heavyDown';

const DRESS_TIERS: DressTier[] = ['hot', 'tee', 'lightLayer', 'jacket', 'trench', 'warmCoat', 'down', 'heavyDown'];

/**
 * 穿衣档位（穿衣小人换装用）。与 `dressAdvice` 共用 `feelsLike` 与 `DRESS_BANDS`：
 * 文案说「夹克」时小人必定穿夹克。数据不足返回 null，调用方整行不渲染。
 */
export function dressTier(w: WeatherFacts): DressTier | null {
  const t = feelsLike(w);
  if (t == null) return null;
  const idx = DRESS_BANDS.findIndex((b) => t >= b.min);
  return DRESS_TIERS[idx >= 0 ? idx : DRESS_BANDS.length - 1];
}

/**
 * 穿衣建议：体感温度分段 + 两条现实约束（降水带伞、昼夜温差）。
 * 返回空串表示数据不足 —— 调用方整行不渲染，而不是显示「穿衣：多穿点」这种废话。
 */
export function dressAdvice(w: WeatherFacts, lang: WeatherLang): string {
  const t = feelsLike(w);
  if (t == null) return '';
  const band = DRESS_BANDS.find((b) => t >= b.min) || DRESS_BANDS[DRESS_BANDS.length - 1];
  const parts = [lang === 'en' ? band.en : band.zh];

  const precip = round(w.precip);
  const isWet = !!meta(w.code)?.wet;
  if (isWet || (precip != null && precip >= 50)) {
    parts.push(lang === 'en' ? 'take an umbrella' : '带伞');
  }
  const min = round(w.min);
  const max = round(w.max);
  if (min != null && max != null && max - min >= 10) {
    parts.push(
      lang === 'en' ? `${max - min}°C swing, dress in layers` : `昼夜温差 ${max - min}°C，注意增减衣物`
    );
  }
  return parts.join(lang === 'en' ? '; ' : '，');
}

/** TTS 播报句：晨报朗读用，句末带句号，避免连读时黏在一起 */
export function weatherSpeech(w: WeatherFacts, lang: WeatherLang): string {
  const line = formatWeatherLine(w, lang);
  const dress = dressAdvice(w, lang);
  if (!line) return '';
  if (lang === 'en') {
    return dress ? `${line}. ${dress}.` : `${line}.`;
  }
  return dress ? `${line}。穿衣建议：${dress}。` : `${line}。`;
}

/**
 * 是否具备结构化字段（决定图标能否精确匹配）。
 * 用于渲染层判断：false 时沿用旧逻辑只用 text + 中性图标。
 */
export function hasWeatherFacts(w: WeatherFacts | null | undefined): boolean {
  return !!w && typeof w.code === 'number' && typeof w.temp === 'number';
}
