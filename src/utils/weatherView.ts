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
  /**
   * 今日逐小时温度（本地时刻 0–23 时，偶数点 12 条）。
   *
   * 存在的理由：`今日 11~18°C` 只是一对孤立数字，回答不了「今天怎么变」——
   * 15 时最高和 3 时最高，穿衣服的决定完全不同。曲线要两端可比，必须与高低温同源
   * （`todayRange` 优先用本序列的极值，避免曲线刻度与文字数字差 1° 自相矛盾）。
   *
   * ⚠️ 可选：旧云函数 / 旧缓存 / 未重新部署的小程序端都没有它 —— 渲染层必须降级成
   * 「区间条 + 现在的位置」，不能假设它存在（否则老数据整块天气卡空白）。
   */
  hourly?: WeatherHour[] | null;
  /** true = 兜底缓存而不是刚取到的实时值（本地预览的磁盘缓存等），渲染层须标注 */
  stale?: boolean;
}

/** 一个整点的温度（h=0..23 本地时刻；p=该时降水概率%，取不到为 null） */
export interface WeatherHour {
  h: number;
  t: number;
  p: number | null;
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

/**
 * 线稿图标的形状族（`components/WeatherGlyph` 消费）。
 *
 * 为什么单独一层而不是直接给 code：WMO 码有 30 多个，形状只有 7 个 ——
 * 组件按「族」画，码表仍只有这一份。分族依据是**要传达的信息**（出不出太阳、
 * 下的是雨还是雪、有没有雷），不是码的相近程度。
 */
export type GlyphFamily = 'sun' | 'partly' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm';

export function weatherGlyph(code?: number): GlyphFamily {
  if (typeof code !== 'number') return 'cloud';
  if (code === 0) return 'sun';
  if (code === 1 || code === 2) return 'partly';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 95) return 'storm';
  if (code >= 71 && code <= 77) return 'snow';
  if (code === 85 || code === 86) return 'snow';
  if (code >= 51) return 'rain';
  return 'cloud';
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
  const hit = bandAt(w);
  return hit ? DRESS_TIERS[hit.idx] : null;
}

/** 命中档位（降序表里第一个 t >= min）；温度缺失返回 null */
function bandAt(w: WeatherFacts): { band: (typeof DRESS_BANDS)[number]; idx: number } | null {
  const t = feelsLike(w);
  if (t == null) return null;
  const idx = DRESS_BANDS.findIndex((b) => t >= b.min);
  const at = idx >= 0 ? idx : DRESS_BANDS.length - 1;
  return { band: DRESS_BANDS[at], idx: at };
}

/**
 * 档位的温度区间文案：`10–14°` / `≥30°` / `<0°`。
 * 为什么要有：只写「夹克」用户没法核对这档是按几度判的；写了区间，因果链才闭合。
 * 表是降序的 ⇒ 第 i 档的区间是 [min_i, min_{i-1} − 1]。
 */
export function dressBandRange(w: WeatherFacts): string | null {
  const hit = bandAt(w);
  if (!hit) return null;
  const { idx } = hit;
  if (idx === 0) return `≥${DRESS_BANDS[0].min}°`;
  const lo = DRESS_BANDS[idx].min;
  const hi = DRESS_BANDS[idx - 1].min - 1;
  if (lo < -90) return `<${hi + 1}°`;
  return `${lo}–${hi}°`;
}

/**
 * 穿衣因果链（渲染用）。每一环都是**真数据**，不是替用户编的理由：
 *   气温 → （风/湿造成的）体感偏差 → 体感 → 落在哪个温度档 → 该档的穿法
 * `apparent` 缺失时链子自然变短（只剩气温 → 档），而不是编一个「风寒 −3°」。
 */
export interface DressExplain {
  /** 定档用的体感温度 */
  feels: number;
  /** 接口真的给了体感温度（false 时 feels 是回退到气温的值，界面不该标「体感」） */
  hasFeels: boolean;
  /** 当前气温（拿不到为 null） */
  air: number | null;
  /** 气温 − 体感：正数 = 风/湿让体感更冷；|delta| < 1 视为无偏差 */
  delta: number | null;
  wind: number | null;
  /** 命中档位的温度区间，如 `10–14°` */
  range: string | null;
  /** 昼夜温差（max − min），<10 时为 null（阈值与 dressAdvice 一致） */
  swing: number | null;
}

export function dressExplain(w: WeatherFacts): DressExplain | null {
  const feels = feelsLike(w);
  if (feels == null) return null;
  const hasFeels = round(w.apparent) != null;
  const air = round(w.temp);
  const wind = round(w.wind);
  const delta = air == null || !hasFeels ? null : air - feels;
  const min = round(w.min);
  const max = round(w.max);
  const swing = min != null && max != null && max - min >= 10 ? max - min : null;
  return { feels, hasFeels, air, delta, wind, range: dressBandRange(w), swing };
}

/**
 * 要不要带伞：三态，**必须给结论**。
 *
 * 原实现只在「要带伞」时才说话，其余情况整句消失 —— 用户问的是「要不要带伞」，
 * 沉默既不等于「不用」，也不等于「数据没了」。三态的分界：
 *   ≥50% 或天气码本身是降水类 → 带伞
 *   20–49%                      → 备把折叠伞（够不上带伞，又不该当晴天）
 *   <20%                        → 不用带伞
 */
export type UmbrellaVerdict = 'yes' | 'maybe' | 'no';

export function umbrellaVerdict(w: WeatherFacts): UmbrellaVerdict | null {
  const precip = round(w.precip);
  const wet = !!meta(w.code)?.wet;
  if (wet || (precip != null && precip >= 50)) return 'yes';
  if (precip == null) return null;
  if (precip >= 20) return 'maybe';
  return 'no';
}

/** 今日高低温 + 各自的整点。优先用逐小时序列（与曲线同源），没有就用 daily 的极值。 */
export interface TodayRange {
  lo: number;
  hi: number;
  /** 最低/最高出现的整点（0–23）；来自 daily 时为 null（只知道数值不知道时刻） */
  loH: number | null;
  hiH: number | null;
  /** 数值来源：hourly = 与曲线同一组数；daily = 只有日极值 */
  from: 'hourly' | 'daily';
}

/** 逐小时序列：丢掉非法点、按时刻排序，少于 6 个点当作没有（半个白天的曲线没有形状可言） */
export function hourlySeries(w: WeatherFacts): WeatherHour[] | null {
  const raw = w.hourly;
  if (!Array.isArray(raw)) return null;
  const seen = new Set<number>();
  const out: WeatherHour[] = [];
  for (const p of raw) {
    if (!p || typeof p.h !== 'number' || typeof p.t !== 'number') continue;
    if (!Number.isFinite(p.t) || p.h < 0 || p.h > 23 || seen.has(p.h)) continue;
    seen.add(p.h);
    out.push({ h: p.h, t: p.t, p: typeof p.p === 'number' && Number.isFinite(p.p) ? p.p : null });
  }
  if (out.length < 6) return null;
  return out.sort((a, b) => a.h - b.h);
}

export function todayRange(w: WeatherFacts): TodayRange | null {
  const series = hourlySeries(w);
  if (series) {
    let lo = series[0];
    let hi = series[0];
    for (const p of series) {
      if (p.t < lo.t) lo = p;
      if (p.t > hi.t) hi = p;
    }
    return { lo: Math.round(lo.t), hi: Math.round(hi.t), loH: lo.h, hiH: hi.h, from: 'hourly' };
  }
  const min = round(w.min);
  const max = round(w.max);
  if (min == null || max == null) return null;
  return { lo: min, hi: max, loH: null, hiH: null, from: 'daily' };
}

/** 现在落在今日区间的哪个位置（0=最低，1=最高）；区间退化或当前温度缺失返回 null */
export function nowPosition(w: WeatherFacts): number | null {
  const now = round(w.temp);
  const range = todayRange(w);
  if (now == null || !range || range.hi <= range.lo) return null;
  const pos = (now - range.lo) / (range.hi - range.lo);
  return Math.min(1, Math.max(0, pos));
}

/* ---------------- 逐小时折线（「今天怎么变」那块） ----------------
 * 为什么几何要在这里算：CSS 画折线需要每段的**角度**，而角度取决于宽高比 ——
 * 百分比宽度 + 百分比高度的斜线，在纯 CSS 里算不出角度。这里把容器高度定义为
 * 「宽度的 aspect 倍」（外层 padding-top 撑开），于是所有角度都只与 aspect 有关、
 * 与屏幕宽度无关 ⇒ 一次算好，任何宽度都成立，不用测量 DOM。
 */
export interface CurvePoint {
  /** 0–100（相对容器宽度） */
  x: number;
  /** 0–100（相对容器高度） */
  y: number;
  /** 整点 0–23 */
  h: number;
  /** 该点温度（整） */
  t: number;
}

export interface CurveSeg {
  x: number;
  y: number;
  /** 段长，单位 = 容器宽度的百分比 */
  len: number;
  /** 段角度（度） */
  angle: number;
}

/** 折线两端各留 12% 余量：最高点不能贴顶、最低点不能贴底，否则线被裁掉 */
const CURVE_PAD = 12;

export function curveGeometry(
  hours: WeatherHour[],
  aspect = 0.18
): { points: CurvePoint[]; segs: CurveSeg[] } | null {
  if (!Array.isArray(hours) || hours.length < 6) return null;
  const ts = hours.map((p) => p.t);
  let lo = Math.min(...ts);
  let hi = Math.max(...ts);
  if (hi - lo < 2) {
    // 全天一条直线：把刻度撑开 2°，否则所有点挤在中间一行，看不出「没变化」
    lo -= 1;
    hi += 1;
  }
  const usable = 100 - CURVE_PAD * 2;
  const points: CurvePoint[] = hours.map((p) => ({
    // x 按**真实时钟**取位（24 时 = 100%），不把首末点拉满：
    // 序列只到 22 时，若强行铺满右端，「0–24 时」的刻度就成了假的
    x: (p.h / 24) * 100,
    y: CURVE_PAD + (1 - (p.t - lo) / (hi - lo)) * usable,
    h: p.h,
    t: p.t
  }));
  const segs: CurveSeg[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dy = (b.y - a.y) * aspect;
    segs.push({
      x: a.x,
      y: a.y,
      len: Math.sqrt(dx * dx + dy * dy),
      angle: (Math.atan2(dy, dx) * 180) / Math.PI
    });
  }
  return { points, segs };
}

/**
 * 穿衣建议的**分档那一句**（不含带伞/温差）。
 * 拆出来是因为晨报卡把「带伞」放进了天气区（那是「要不要带伞」的答案，不是穿衣结论），
 * 同一张卡里说两遍就是啰嗦。播报稿仍用完整的 `dressAdvice`。
 */
export function dressBandText(w: WeatherFacts, lang: WeatherLang): string {
  const hit = bandAt(w);
  if (!hit) return '';
  return lang === 'en' ? hit.band.en : hit.band.zh;
}

/**
 * 穿衣建议：体感温度分段 + 两条现实约束（降水带伞、昼夜温差）。
 * 返回空串表示数据不足 —— 调用方整行不渲染，而不是显示「穿衣：多穿点」这种废话。
 */
export function dressAdvice(w: WeatherFacts, lang: WeatherLang): string {
  const band = dressBandText(w, lang);
  if (!band) return '';
  const parts = [band];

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
