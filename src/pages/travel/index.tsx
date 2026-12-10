import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Button, Input, ScrollView, Image } from '@tarojs/components';
import Taro from '@tarojs/taro';
import SubPageHeader from '@/components/SubPageHeader';
import { useT, useLanguageStore } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { pressableProps } from '@/utils/a11y';
import {
  TRAVEL_DESTINATIONS,
  type TravelInterest,
  type TravelPace,
  type TravelTier
} from '@/data/travelDestinations';
import { cityLabel, travelGuideForCity, type TravelCity } from '@/data/travelCities';
import {
  cityCountryLabel,
  cityLabelOf,
  exampleCities,
  resolveCityInIndex,
  suggestCitiesInIndex,
  type CitySuggestion
} from '@/data/travelCityIndex';
import { noteForCity } from '@/data/travelCityNotes';
import { VISA_FRESH_MONTHS, isVisaStale, visaStatusKey } from '@/data/travelVisa';
import { useCityTable } from '@/utils/travelCityStore';
import {
  DATA_CHECKED_AT,
  UNVERIFIED_ITEMS,
  buildChecklist,
  buildItinerary,
  buildRisks,
  checklistFor,
  estimateBudget,
  normalizeChecklistState,
  parseStartDate,
  pickNewEventIndexes,
  planToText,
  recommendDestinations,
  toggleChecklist,
  type ChecklistState
} from '@/utils/travelPlan';
import { buildTravelRoute, showsRailRow } from '@/utils/travelRoute';
import {
  normalizeTravelRecents,
  pushTravelRecent,
  type TravelPair
} from '@/utils/travelRecents';
import { fetchTravelWeather, type TravelWeatherDay } from '@/services/travelWeather';
import {
  TRAVEL_PHOTOS,
  type TravelPhoto
} from '@/data/travelPhotos';
import { TRAVEL_PHOTO_LICENSE, TRAVEL_PHOTO_LICENSE_URL } from '@/data/travelPhotoCredits';
import { nextId, readPlan, writePlan } from '@/data/dailyPlan';
import styles from './index.module.scss';

const INTERESTS: TravelInterest[] = ['food', 'nature', 'culture', 'family', 'photo'];
const TIERS: TravelTier[] = ['economy', 'comfort', 'premium'];
const PACES: TravelPace[] = ['compact', 'balanced', 'relaxed'];

/**
 * 境外城市「攻略待补」时给的行前清单（2026-12-10）。
 * 只放**能确定**的流程项：签证结论、票价、电压数值一律写「需自行核实」。
 * 没有数据源就不写 —— 一个看起来确定但会变的数字，比一句「请自查」更有害。
 */
const CROSS_BORDER_CHECKLIST: { zh: string; en: string }[] = [
  {
    zh: '护照有效期与空白页：按目的地官方要求逐条自查',
    en: 'Passport validity and blank pages: check each destination requirement'
  },
  {
    zh: '入境许可 / 签证：按中国普通护照自查，本页不下结论，以使领馆与官方公告为准',
    en: 'Entry permission and visa: check for a PRC ordinary passport; no conclusion here, follow the embassy and official notices'
  },
  {
    zh: '往返机票与住宿：本页不提供班次与价格',
    en: 'Flights and lodging: no schedules or prices are offered here'
  },
  {
    zh: '落地时间：按下面的时区自己排，别按国内作息订接机',
    en: 'Arrival timing: plan with the time zone below, not your home time'
  },
  {
    zh: '货币、电压与插头：需自行核实',
    en: 'Currency, voltage and plugs: verify locally'
  },
  {
    zh: '保险、离线地图与紧急联系人',
    en: 'Insurance, offline maps and an emergency contact'
  }
];

/** 行前清单勾选状态存本地（设备级进度，不是用户数据；换设备重勾即可）。 */
const CHECKLIST_KEY = 'travel-checklist-v1';
/** 最近用过的起终点（2026-12-10）：只存标准城市名，最多 3 对。 */
const RECENT_KEY = 'travel-recent-v1';

const pad2 = (n: number) => String(n).padStart(2, '0');

const isH5 = process.env.TARO_ENV === 'h5';

type CityFieldKey = 'origin' | 'dest';

/**
 * 卡片实拍（2026-12-09）。
 *
 * H5 给 srcset（1x/2x）+ 固有宽高 + lazy：390 宽的卡片图约 332×150 CSS px，
 * 2x 屏拿 720×324，1x 屏拿 360×162，不在首屏的图不抢先加载。
 * 小程序端 Image 不支持 srcset，统一用 2x（微信会按 DPR 自行缩放）。
 *
 * 失败兜底：换成同尺寸的暖色底块 + 图注，不留白框、不显示破图图标；
 * 换图（列表复用节点）时重置失败态。
 */
function DestinationPhoto({ photo, alt }: { photo: TravelPhoto; alt: string }) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [photo.src2x]);

  if (failed) {
    return (
      <View className={`${styles.cardScene} ${styles.cardSceneFallback}`}>
        <Text className={styles.cardSceneFallbackText}>{alt}</Text>
      </View>
    );
  }

  return (
    <Image
      className={styles.cardScene}
      src={photo.src2x}
      mode='aspectFill'
      onError={() => setFailed(true)}
      nativeProps={
        isH5
          ? {
              alt,
              srcSet: `${photo.src1x} 1x, ${photo.src2x} 2x`,
              sizes: '(max-width: 480px) 92vw, 340px',
              width: photo.width,
              height: photo.height,
              loading: 'lazy',
              decoding: 'async'
            }
          : { alt }
      }
    />
  );
}

/**
 * 默认出发日期（2026-12-03）：
 * 「加入日历」要把行程落到**真实日期**上。此前直接取「今天 09:00 起」——
 * 用户选 7 月出行，事件却写进了 12 月，日历里凭空多出一段错日期的行程。
 *
 * 默认值只负责给一个合理起点：当月出行 → 今天；未来月份 → 该月 1 号；
 * 已过去的月份 → 明年同月 1 号。用户可在「出发日期」里改成任意一天。
 */
function defaultStartDate(month: number): string {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let d = new Date(today.getFullYear(), month - 1, 1);
  if (d.getTime() < today.getTime()) d = new Date(today.getFullYear() + 1, month - 1, 1);
  if (month === today.getMonth() + 1) d = today;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/**
 * 门到门粗估的展示格式（2026-12-10）。
 * 与 estimateModes 的口径一致：取整到 15 分钟。中文/英文分开拼，**不复用**
 * sxmDecision.humanHours —— 它写死中文，英文界面会露中文。
 */
function formatRouteHours(hours: number, isEn: boolean): string {
  const total = Math.round((hours * 60) / 15) * 15;
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  if (isEn) return hh === 0 ? `${mm} min` : mm === 0 ? `${hh} hr` : `${hh} hr ${mm} min`;
  return hh === 0 ? `${mm} 分钟` : mm === 0 ? `${hh} 小时` : `${hh} 小时 ${mm} 分`;
}

/**
 * 旅行规划（2026-11-20）。
 *
 * 定位：晨报的「周末去哪儿」延伸，不是 OTA、不卖票、不报价。
 *
 * ★ 页面结构按「结论先行」组织（对标上市企业评审文档的体例）：
 *   ⓪ 起终点（2026-12-10：可自由输入，含候选与最近使用）
 *   ① 结论卡（推荐结果 + 预算结论 + 头号风险 + 这一段路的距离/耗时估算 + 待核实提醒）
 *   ② 出行参数（月份 / 天数 / 人数 / 档位 / 节奏 / 偏好）
 *   ③ 逐日行程；④ 预算明细；⑤ 风险矩阵；⑥ 行前清单；⑦ 数据口径与未核实项
 *
 * 诚实边界：所有金额都是估算区间中值；票价/营业时间/预约名额一律不进代码。
 * 路线：只给「直线距离 + 按平均速度的粗估」，不给车次/航班/票价（仓内没有地图服务）。
 */
export default function TravelPage() {
  const t = useT();
  // ★ 语言必须在这里取（2026-11-20 修）：事实库与规则引擎的每个字段都是 Zh/En 成对的，
  //   但页面此前一律渲染 *Zh —— 英文模式下整页（目的地名/逐日行程/预算口径/风险/清单）都露中文。
  //   这个仓栽过同款缺陷（774acec「英文模式不再露中文」），所以这里必须显式按语言取。
  const lang = useLanguageStore((s) => s.lang);
  const isEn = lang === 'en';
  /** 中英成对字段的统一取值口 —— 页面里所有 *Zh/*En 都必须经过它。 */
  const pick = useCallback(<T,>(zh: T, en: T): T => (isEn ? en : zh), [isEn]);
  /** 冒号：中文用全角「：」，英文用半角「: 」（全角冒号在英文界面很扎眼）。 */
  const colon = isEn ? ': ' : '：';
  // ★ 暗色模式（2026-11-20）：main 在 028f238 落地了 .theme-dark 体系（--dm-* 令牌），
  //   本页写在那之前 —— 不挂 themeModeClass / 不给 brandVars 的话，深色下会保留
  //   浅色底 + 浅色文字（实测 .tip 白底配近白字 ≈ 1.05:1，等于看不见）。
  const { theme } = useThemeStore();
  const { resolved } = useThemeMode();
  const now = new Date();
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [days, setDays] = useState(3);
  const [people, setPeople] = useState(2);
  const [tier, setTier] = useState<TravelTier>('comfort');
  const [pace, setPace] = useState<TravelPace>('balanced');
  const [interests, setInterests] = useState<TravelInterest[]>(['nature', 'food']);
  const [weather, setWeather] = useState<TravelWeatherDay[] | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherAt, setWeatherAt] = useState('');
  const [checkedByDest, setCheckedByDest] = useState<ChecklistState>({});
  const [startDate, setStartDate] = useState(() => defaultStartDate(now.getMonth() + 1));

  /* ── 起终点输入（2026-12-10）── */
  // 输入框里显示的是用户键入的原文（可能是别名/英文名）；解析结果单独求值。
  const [originQuery, setOriginQuery] = useState('');
  const [destQuery, setDestQuery] = useState('');
  const [focusedField, setFocusedField] = useState<CityFieldKey | null>(null);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [originBlurred, setOriginBlurred] = useState(false);
  const [destBlurred, setDestBlurred] = useState(false);
  const [recents, setRecents] = useState<TravelPair[]>([]);
  // 输入停顿后才判「认不出」：输入「杭」时还有候选，不能立刻报错；
  // 停顿 600ms 且**一条候选都没有**才提示（比「等失焦」可靠，Taro H5 的 onBlur 不保证落地）。
  const [originSettled, setOriginSettled] = useState(false);
  const [destSettled, setDestSettled] = useState(false);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ── 全球城市表（2026-12-10）：按需 fetch，3000+ 城；失败只认老 48 城并明说 ── */
  const { index: cityIndex, status: cityStatus } = useCityTable();
  /** 输入解析统一走全球索引；表没到时它只认老 48 城（不静默降级，页面另有提示）。 */
  const resolveCity = useCallback(
    (value: string | null | undefined) => resolveCityInIndex(cityIndex, value),
    [cityIndex]
  );

  const originCity = useMemo(() => resolveCity(originQuery), [resolveCity, originQuery]);
  const destCity = useMemo(() => resolveCity(destQuery), [resolveCity, destQuery]);
  /** 目的地对应的**国内**攻略；认不出/没有攻略时为 null（页面必须明说，不许回退到默认城市）。 */
  const selected = useMemo(() => travelGuideForCity(destCity), [destCity]);
  /** 目的地对应的**境外笔记**；只有 5 个城市有，其余境外城市显示「攻略待补」。 */
  const note = useMemo(() => noteForCity(destCity), [destCity]);
  /** 页面打开时的「现在」：签证时效只跟月份有关，一次渲染内取一次即可（也方便门禁注入固定时间）。 */
  const visaNow = useMemo(() => new Date(), []);
  /** 境外目的地（港澳台按国内处理，与跨境口径一致）。 */
  const overseas = Boolean(destCity && destCity.country !== 'CN');
  const route = useMemo(
    () => (originCity && destCity ? buildTravelRoute(originCity, destCity) : null),
    [originCity, destCity]
  );
  const originInvalid = originQuery.trim().length > 0 && !originCity && (originBlurred || originSettled);
  const destInvalid = destQuery.trim().length > 0 && !destCity && (destBlurred || destSettled);
  const suggestions = useMemo(
    () => (focusedField ? suggestCitiesInIndex(cityIndex, focusedField === 'origin' ? originQuery : destQuery, 6) : []),
    [focusedField, originQuery, destQuery, cityIndex]
  );
  const examples = useMemo(() => exampleCities(cityIndex), [cityIndex]);
  /** 「攻略待补」态里的示例出口：东京（有真笔记的城市） */
  const noteSample = useMemo(() => resolveCityInIndex(cityIndex, '东京'), [cityIndex]);
  const focusedQuery = focusedField === 'origin' ? originQuery : destQuery;
  const focusedCity = focusedField === 'origin' ? originCity : destCity;

  const recs = useMemo(
    () => recommendDestinations(TRAVEL_DESTINATIONS, month, interests, 3),
    [month, interests]
  );
  const plans = useMemo(
    () => (selected ? buildItinerary(selected, days, pace) : []),
    [selected, days, pace]
  );
  const budget = useMemo(
    () => (selected ? estimateBudget(selected, days, people, tier, month, originCity?.zh ?? null) : null),
    [selected, days, people, tier, month, originCity]
  );
  const risks = useMemo(
    () => (selected ? buildRisks(selected, month, days, people, tier) : []),
    [selected, month, days, people, tier]
  );
  const checklist = useMemo(
    () => (selected ? buildChecklist(selected, days, people, originCity?.zh ?? null) : []),
    [selected, days, people, originCity]
  );
  // 勾选按目的地隔离：换目的地不再串上一趟的进度（旧版扁平数据只作首次兜底）。
  const checked = useMemo(
    () => (selected ? checklistFor(checkedByDest, selected.id) : {}),
    [checkedByDest, selected]
  );
  const checkedCount = checklist.reduce((n, it) => n + (checked[it.id] ? 1 : 0), 0);
  const topRisk = risks[0] || null;

  // 天气：取不到就显示"暂不可用"，绝不填假数字（诚实性硬约束）。
  useEffect(() => {
    if (!selected) return undefined;
    let alive = true;
    setWeatherLoading(true);
    setWeather(null);
    setWeatherAt('');
    void fetchTravelWeather(selected.lat, selected.lon).then((data) => {
      if (!alive) return;
      setWeather(data);
      setWeatherLoading(false);
      setWeatherAt(new Date().toISOString());
    });
    return () => {
      alive = false;
    };
  }, [selected]);

  // 勾选状态：读本地（设备级进度；按目的地分组，旧版扁平结构由 normalize 归一）。
  useEffect(() => {
    try {
      const raw = Taro.getStorageSync(CHECKLIST_KEY);
      if (raw && typeof raw === 'object') setCheckedByDest(normalizeChecklistState(raw));
    } catch {
      /* 读失败不阻塞页面：清单本来就可以从零勾起 */
    }
  }, []);

  // 最近用过的起终点：下次打开直接落回上一次这一趟（2026-12-10）。
  // 2026-12-10 二次改造：最近记录里可能有境外城市（东京→巴黎），而全球表是异步加载的 ——
  // 必须等 `cityStatus === 'ready'` 再归一，否则初次挂载时会把境外条目全丢掉。
  // 仍然只跑一次（restoredRef）：语言切换、用户后续输入都不该被覆盖。
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    if (cityStatus === 'loading') return;
    restoredRef.current = true;
    try {
      const norm = normalizeTravelRecents(Taro.getStorageSync(RECENT_KEY), resolveCity);
      setRecents(norm.pairs);
      if (norm.last && !originQuery.trim() && !destQuery.trim()) {
        const o = resolveCity(norm.last.origin);
        const d = resolveCity(norm.last.dest);
        if (o) setOriginQuery(isEn ? o.en : o.zh);
        if (d) setDestQuery(isEn ? d.en : d.zh);
      }
    } catch {
      /* 读失败就从空态开始：绝不拿默认城市顶上 */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityStatus, resolveCity]);

  // 两端都认出来了才记一条「最近使用」；相同的一对不重复写盘。
  const pairOrigin = originCity?.zh ?? '';
  const pairDest = destCity?.zh ?? '';
  useEffect(() => {
    if (!pairOrigin || !pairDest) return;
    const next = pushTravelRecent(recents, { origin: pairOrigin, dest: pairDest }, resolveCity);
    if (next === recents) return;
    setRecents(next);
    try {
      Taro.setStorageSync(RECENT_KEY, {
        pairs: next,
        last: { origin: pairOrigin, dest: pairDest }
      });
    } catch {
      /* 存失败只影响「下次打开」：当前这一趟照常可用 */
    }
  }, [pairOrigin, pairDest, recents, resolveCity]);

  // 换月份 = 一份新计划：出发日期回到该月的默认起点（用户仍可手改）。
  useEffect(() => {
    setStartDate(defaultStartDate(month));
  }, [month]);

  useEffect(
    () => () => {
      if (blurTimer.current) clearTimeout(blurTimer.current);
    },
    []
  );

  useEffect(() => {
    setActiveIdx(-1);
  }, [suggestions]);

  // 认不出：停手 600ms 且**一条候选都没有**才提示（有候选时先让用户选）。
  // 表还在加载时不判「认不出」—— 否则输入「东京」会先闪一下错误再变成已识别。
  useEffect(() => {
    if (!originQuery.trim() || originCity || cityStatus === 'loading') {
      setOriginSettled(false);
      return undefined;
    }
    if (suggestCitiesInIndex(cityIndex, originQuery, 1).length > 0) {
      setOriginSettled(false);
      return undefined;
    }
    const timer = setTimeout(() => setOriginSettled(true), 600);
    return () => clearTimeout(timer);
  }, [originQuery, originCity, cityIndex, cityStatus]);

  useEffect(() => {
    if (!destQuery.trim() || destCity || cityStatus === 'loading') {
      setDestSettled(false);
      return undefined;
    }
    if (suggestCitiesInIndex(cityIndex, destQuery, 1).length > 0) {
      setDestSettled(false);
      return undefined;
    }
    const timer = setTimeout(() => setDestSettled(true), 600);
    return () => clearTimeout(timer);
  }, [destQuery, destCity, cityIndex, cityStatus]);

  const toggleInterest = (i: TravelInterest) => {
    setInterests((prev) => (prev.includes(i) ? prev.filter((x) => x !== i) : [...prev, i]));
  };

  const toggleCheck = useCallback((id: string) => {
    if (!selected) return;
    setCheckedByDest((prev) => {
      const next = toggleChecklist(prev, selected.id, id);
      try {
        Taro.setStorageSync(CHECKLIST_KEY, next);
      } catch {
        /* 存失败不打断勾选体验，只是下次进来要重勾 */
      }
      return next;
    });
  }, [selected]);

  /* ── 起终点交互（2026-12-10）── */

  const pickCity = useCallback(
    (field: CityFieldKey, city: TravelCity) => {
      if (field === 'origin') {
        setOriginQuery(isEn ? city.en : city.zh);
        setOriginBlurred(false);
      } else {
        setDestQuery(isEn ? city.en : city.zh);
        setDestBlurred(false);
      }
      setFocusedField(null);
      setActiveIdx(-1);
    },
    [isEn]
  );

  const submitCity = useCallback(
    (field: CityFieldKey) => {
      const hit = resolveCity(field === 'origin' ? originQuery : destQuery);
      if (hit) {
        pickCity(field, hit);
        return;
      }
      // 认不出就明说，并且让候选开着 —— 用户下一步就能点一个，而不是对着输入框发呆。
      if (field === 'origin') setOriginBlurred(true);
      else setDestBlurred(true);
      setFocusedField(field);
      setActiveIdx(-1);
    },
    [originQuery, destQuery, pickCity, resolveCity]
  );

  const changeCity = (field: CityFieldKey, value: string) => {
    if (field === 'origin') {
      setOriginQuery(value);
      setOriginBlurred(false);
    } else {
      setDestQuery(value);
      setDestBlurred(false);
    }
    setFocusedField(field);
    setActiveIdx(-1);
  };

  const handleCityFocus = (field: CityFieldKey) => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    setFocusedField(field);
    setActiveIdx(-1);
  };

  /** 延迟收起候选：点候选会先触发 blur，立刻收起会让点击落空。 */
  const handleCityBlur = (field: CityFieldKey) => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = setTimeout(() => {
      setFocusedField((cur) => (cur === field ? null : cur));
      if (field === 'origin') setOriginBlurred(true);
      else setDestBlurred(true);
    }, 180);
  };
  // H5 的 focusout 监听要拿到「最新一版」回调（它只碰 ref 与 setState，不会过期）。
  const blurRef = useRef(handleCityBlur);
  blurRef.current = handleCityBlur;

  /** 把焦点真的送进输入框（而不是只开候选面板），并把卡片滚到视野里。 */
  const focusField = (field: CityFieldKey) => {
    setFocusedField(field);
    setActiveIdx(-1);
    if (isH5) {
      const host = document.getElementById(`travel-city-${field}`);
      const el = host ? host.querySelector<HTMLInputElement>('input') : null;
      if (el) {
        el.focus();
        host?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    } else {
      void Taro.pageScrollTo({ scrollTop: 0, duration: 200 });
    }
  };

  const applyDestination = (nameZh: string, nameEn: string) => {
    setDestQuery(isEn ? nameEn : nameZh);
    setDestBlurred(false);
    setFocusedField(null);
    setActiveIdx(-1);
  };

  // 键盘上下选 / 回车确认 / Esc 收起。Taro 的 Input 类型里没有 onKeyDown，
  // 而「输入时用键盘选候选」只在 H5 有意义 —— 用一条原生监听，按容器归属判定。
  const kbRef = useRef({ suggestions, activeIdx, focusedField, pickCity, submitCity });
  kbRef.current = { suggestions, activeIdx, focusedField, pickCity, submitCity };
  useEffect(() => {
    if (!isH5) return undefined;
    const onKey = (e: KeyboardEvent) => {
      const s = kbRef.current;
      if (!s.focusedField) return;
      const host = document.getElementById(`travel-city-${s.focusedField}`);
      const target = e.target as Node | null;
      if (!host || !target || !host.contains(target)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const len = s.suggestions.length;
        if (!len) return;
        e.preventDefault();
        e.stopPropagation();
        setActiveIdx((i) => (e.key === 'ArrowDown' ? (i + 1) % len : (i - 1 + len) % len));
      } else if (e.key === 'Enter') {
        // 必须拦在捕获阶段：否则 Taro 的 keydown 还会再发一次 confirm（keyCode 13），
        // 用「用户键入的原文」再提交一次 —— 高亮选中的候选会被它覆盖，候选面板又弹回来。
        e.stopPropagation();
        if (s.activeIdx >= 0 && s.suggestions[s.activeIdx]) {
          e.preventDefault();
          s.pickCity(s.focusedField, s.suggestions[s.activeIdx]);
        } else {
          s.submitCity(s.focusedField);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setFocusedField(null);
        setActiveIdx(-1);
      }
    };
    // ⚠️ 必须用**捕获阶段**：Taro 的 taro-input-core 在 keydown 处理器里调用了
    //    e.stopPropagation()（node_modules/@tarojs/components/.../taro-input-core.js），
    //    冒泡到 document 的监听永远收不到按键。捕获阶段先于它执行，才能在它之前拦住。
    document.addEventListener('keydown', onKey, true);
    // 失焦同理：Taro H5 的 onBlur 在「原生 blur 移出焦点」这一路径上不一定落地
    // （实测 programmatic blur 不触发它）。再挂一个捕获阶段的 focusout —— 它由浏览器在
    // 焦点离开输入框时真正派发，用户点页面别处、点候选都能可靠走到「认不出」的提示。
    const onFocusOut = (e: FocusEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      for (const field of ['origin', 'dest'] as const) {
        const host = document.getElementById(`travel-city-${field}`);
        if (host && host.contains(target)) {
          blurRef.current(field);
          return;
        }
      }
    };
    document.addEventListener('focusout', onFocusOut, true);
    // 点两个输入框与候选区之外 → 收起候选（真实点击能可靠触发 pointerdown，
    // 不依赖 blur；否则候选面板会一直挂在页面上）。
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      const card = document.getElementById('travel-city-card');
      if (!target || !card || card.contains(target)) return;
      setFocusedField(null);
      setActiveIdx(-1);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  /** 把逐日行程写成全天日程（09:00 起，标题带目的地与天数）。
   *  2026-12-03：按用户填的「出发日期」落库，不再一律从今天算；
   *  并按「标题 + 开始时间」判重 —— 连点两次不能把同一段行程写两遍。 */
  const handleAddToCalendar = useCallback(() => {
    if (!selected || plans.length === 0) return;
    // 严格解析（拒 2026-02-30 这类会被 Date 静默进位的输入），失败就明确提示
    const start = parseStartDate(startDate);
    if (!start) {
      Taro.showToast({ title: t('travel.dateInvalid'), icon: 'none' });
      return;
    }
    const plan = readPlan();
    const budgetNote = budget
      ? `｜${t('travel.conclusionBudget')} ¥${budget.total} (${t('travel.budgetPerPerson')} ¥${budget.perPerson})`
      : '';
    // 先算出「要写什么」，再和已有日程判重；重复的不生成 id，避免留下半截事件
    const drafts = plans.map((day) => {
      const d = new Date(start);
      d.setDate(start.getDate() + day.day - 1);
      const iso = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} 09:00`;
      return {
        title: `${t('travel.calendarPrefix')} ${pick(selected.name, selected.nameEn)} · D${day.day}`,
        startTime: iso,
        status: 'confirmed' as const,
        source: 'travel' as const,
        note: `${day.items.map((it) => `${pick(it.slotZh, it.slotEn)} ${pick(it.textZh, it.textEn)}`).join('；')}${budgetNote}`
      };
    });
    const addIdx = pickNewEventIndexes(plan.events, drafts);
    const skipped = drafts.length - addIdx.length;
    const createTime = new Date().toISOString();
    for (const i of addIdx) {
      plan.events.push({ ...drafts[i], id: nextId('evt'), createTime });
    }
    writePlan(plan);
    if (skipped > 0) {
      Taro.showToast({
        title: t('travel.addedToastSkipped', { n: addIdx.length, m: skipped }),
        icon: 'none'
      });
    } else {
      Taro.showToast({ title: t('travel.addedToast', { n: addIdx.length }), icon: 'success' });
    }
  }, [plans, selected, budget, t, pick, startDate]);

  const handleCopy = useCallback(() => {
    if (!selected || !budget) return;
    const text = planToText(
      {
        dest: selected,
        days,
        people,
        tier,
        pace,
        month,
        originCity: originCity?.zh ?? null,
        plans,
        budget,
        risks,
        checklist
      },
      lang
    );
    Taro.setClipboardData({ data: text })
      .then(() => Taro.showToast({ title: t('travel.copied'), icon: 'none' }))
      .catch(() => Taro.showToast({ title: t('travel.copyFailed'), icon: 'none' }));
  }, [selected, budget, days, people, tier, pace, month, originCity, plans, risks, checklist, t, lang]);

  const riskLevelLabel = (level: string) =>
    level === 'high' ? t('travel.riskHigh') : level === 'medium' ? t('travel.riskMedium') : t('travel.riskLow');

  const routePickText =
    route?.pick === 'rail'
      ? t('travel.routePickRail')
      : route?.pick === 'air'
        ? t('travel.routePickAir')
        : t('travel.routePickTie');

  const recentLabel = (p: TravelPair) => {
    const o = resolveCity(p.origin);
    const d = resolveCity(p.dest);
    return `${o ? cityLabelOf(o, isEn) : p.origin} → ${d ? cityLabelOf(d, isEn) : p.dest}`;
  };

  /**
   * 候选行的副标题：国家（境外才显示）+ 攻略状态。
   * 境外城市的「没有攻略」必须写成**攻略待补**，不能和国内「暂无攻略」混为一谈 ——
   * 前者是「我们还没写」，后者是「这个站不在攻略范围内」。
   */
  const suggestMetaText = (s: CitySuggestion) => {
    const country = cityCountryLabel(s, isEn);
    const status =
      s.guideId || s.noteId
        ? t('travel.cityHasGuide')
        : s.country === 'CN'
          ? t('travel.cityNoGuide')
          : t('travel.notePending');
    return country ? `${country} · ${status}` : status;
  };

  return (
    <View className={`${styles.page} ${themeModeClass(resolved)}`} style={brandVars(theme, resolved)}>
      <SubPageHeader />

      <Text className={styles.title}>{t('travel.title')}</Text>
      <Text className={styles.subtitle}>{t('travel.subtitle')}</Text>

      {/* ⓪ 起终点（2026-12-10）：用户可以填自己的出发地与目的地。
          候选由 resolveTravelCity / suggestTravelCities 给出；认不出不会静默变默认城市。 */}
      <View className={styles.cityCard} id='travel-city-card'>
        <Text className={styles.cityCardTitle}>{t('travel.routeSection')}</Text>
        <View className={styles.cityFields}>
          <View className={styles.cityField} id='travel-city-origin'>
            <Text className={styles.cityLabel}>{t('travel.originField')}</Text>
            <Input
              className={`${styles.cityInput} ${originInvalid ? styles.cityInputError : ''}`}
              value={originQuery}
              maxlength={20}
              confirmType='search'
              placeholder={t('travel.originPlaceholder')}
              onInput={(e) => changeCity('origin', e.detail.value)}
              onFocus={() => handleCityFocus('origin')}
              onBlur={() => handleCityBlur('origin')}
              onConfirm={() => submitCity('origin')}
            />
            {originInvalid ? (
              <Text className={styles.cityError}>{t('travel.originInvalid', { q: originQuery })}</Text>
            ) : null}
          </View>
          <Text className={styles.cityArrow}>→</Text>
          <View className={styles.cityField} id='travel-city-dest'>
            <Text className={styles.cityLabel}>{t('travel.destField')}</Text>
            <Input
              className={`${styles.cityInput} ${destInvalid ? styles.cityInputError : ''}`}
              value={destQuery}
              maxlength={20}
              confirmType='search'
              placeholder={t('travel.destPlaceholder')}
              onInput={(e) => changeCity('dest', e.detail.value)}
              onFocus={() => handleCityFocus('dest')}
              onBlur={() => handleCityBlur('dest')}
              onConfirm={() => submitCity('dest')}
            />
            {destInvalid ? (
              <Text className={styles.cityError}>{t('travel.destInvalid', { q: destQuery })}</Text>
            ) : null}
          </View>
        </View>

        {focusedField ? (
          <View className={styles.suggestPanel}>
            <Text className={styles.suggestHead}>
              {focusedField === 'origin' ? t('travel.originField') : t('travel.destField')}
              {colon}
              {focusedQuery.trim().length === 0
                ? t('travel.cityPopular')
                : focusedCity
                  ? t('travel.cityPicked')
                  : suggestions[0]?.match === 'country'
                    ? t('travel.cityCountryTop')
                    : t('travel.cityMatches')}
            </Text>
            {suggestions.length > 0 ? (
              suggestions.map((s, i) => (
                <View
                  key={s.zh}
                  className={`${styles.suggestRow} ${i === activeIdx ? styles.suggestRowOn : ''}`}
                  onClick={() => pickCity(focusedField, s)}
                  {...pressableProps(`${cityLabelOf(s, isEn)}, ${suggestMetaText(s)}`)}
                >
                  <Text className={styles.suggestName}>{cityLabelOf(s, isEn)}</Text>
                  <Text
                    className={`${styles.suggestMeta} ${s.guideId || s.noteId ? styles.suggestMetaGuide : ''}`}
                  >
                    {suggestMetaText(s)}
                  </Text>
                </View>
              ))
            ) : cityStatus === 'loading' ? (
              // 表还在路上：明说「加载中」，不冒充「认不出」，也不回退默认城市
              <View className={styles.suggestEmpty}>
                <Text className={styles.suggestEmptyText}>{t('travel.cityLoading')}</Text>
              </View>
            ) : (
              <View className={styles.suggestEmpty}>
                <Text className={styles.suggestEmptyText}>
                  {t('travel.cityNoMatch', { q: focusedQuery })}
                </Text>
                <View className={styles.suggestExamples}>
                  {examples.map((s) => (
                    <Text
                      key={s.zh}
                      className={styles.chip}
                      onClick={() => pickCity(focusedField, s)}
                      {...pressableProps(cityLabelOf(s, isEn))}
                    >
                      {cityLabelOf(s, isEn)}
                    </Text>
                  ))}
                </View>
              </View>
            )}
          </View>
        ) : null}

        <Text className={styles.cityHint}>{t('travel.cityHint')}</Text>
        {cityStatus === 'failed' ? (
          <Text className={styles.cityWarning}>{t('travel.cityLoadFailed')}</Text>
        ) : null}

        {recents.length > 0 ? (
          <View className={styles.recentRow}>
            <Text className={styles.recentLabel}>{t('travel.recent')}</Text>
            {recents.map((p) => (
              <Text
                key={`${p.origin}-${p.dest}`}
                className={styles.chip}
                onClick={() => {
                  const o = resolveCity(p.origin);
                  const d = resolveCity(p.dest);
                  if (o) setOriginQuery(isEn ? o.en : o.zh);
                  if (d) setDestQuery(isEn ? d.en : d.zh);
                  setOriginBlurred(false);
                  setDestBlurred(false);
                  setFocusedField(null);
                  setActiveIdx(-1);
                }}
                {...pressableProps(recentLabel(p))}
              >
                {recentLabel(p)}
              </Text>
            ))}
          </View>
        ) : null}
      </View>

      {/* ① 结论先行：先把结论给出来，再给参数与明细。 */}
      <View className={styles.conclusion}>
        <Text className={styles.conclusionLabel}>{t('travel.conclusionLabel')}</Text>

        {selected && budget ? (
          <>
            <Text className={styles.conclusionTitle}>
              {pick(selected.name, selected.nameEn)} · {pick(selected.region, selected.regionEn)}
            </Text>
            <Text className={styles.conclusionMeta}>
              {days}
              {t('travel.dayUnit')} · {people}
              {people === 1 ? t('travel.personUnitOne') : t('travel.personUnit')} ·{' '}
              {t(`travel.tier.${tier}`)} · {t(`travel.pace.${pace}`)}
              {t('travel.paceUnit')}
            </Text>

            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.conclusionBudget')}</Text>
              <Text className={styles.conclusionValue}>
                ¥{budget.total}
                {isEn ? ` (${t('travel.budgetPerPerson')} ¥${budget.perPerson})` : `（${t('travel.budgetPerPerson')} ¥${budget.perPerson}）`}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.conclusionRisk')}</Text>
              <Text className={styles.conclusionValue}>
                {topRisk ? `${riskLevelLabel(topRisk.level)} · ${pick(topRisk.titleZh, topRisk.titleEn)}` : '—'}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.conclusionBooking')}</Text>
              <Text className={styles.conclusionValue}>
                {pick(selected.bookingNote, selected.bookingNoteEn)}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.conclusionVerify')}</Text>
              <Text className={styles.conclusionValue}>
                {t('travel.unverifiedCount', { n: UNVERIFIED_ITEMS.length })}
              </Text>
            </View>
          </>
        ) : note ? (
          // 境外城市有笔记攻略（5 城）：一句话结论 + 预算区间 + 预约要点，明细在下面「笔记」区。
          <>
            <Text className={styles.conclusionTitle}>
              {cityLabelOf(destCity!, isEn)} · {pick(note.countryZh, note.countryEn)}
            </Text>
            <Text className={styles.conclusionMeta}>{pick(note.oneLineZh, note.oneLineEn)}</Text>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.noteBudget')}</Text>
              <Text className={styles.conclusionValue}>
                ¥{note.budgetLow}–{note.budgetHigh}
                {t('travel.perDay')}
                {isEn ? '' : `（${t('travel.budgetExFlight')}）`}
                {isEn ? ` (${t('travel.budgetExFlight')})` : ''}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.noteDays')}</Text>
              <Text className={styles.conclusionValue}>
                {note.days.map((d) => /D\d+/.exec(pick(d.titleZh, d.titleEn))?.[0] ?? '').filter(Boolean).join(' · ')}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.noteBooking')}</Text>
              <Text className={styles.conclusionValue}>{pick(note.booking[0].zh, note.booking[0].en)}</Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.visaShort')}</Text>
              <Text className={styles.conclusionValue}>
                {note.visa
                  ? note.visa.status === 'free' && note.visa.stayDays
                    ? t('travel.visaSumFree', { n: note.visa.stayDays })
                    : note.visa.status === 'evisa' && note.visa.stayDays
                      ? t('travel.visaSumEvisa', { n: note.visa.stayDays })
                      : t(visaStatusKey(note.visa.status))
                  : t('travel.visaUnknown')}
              </Text>
            </View>
            <View className={styles.conclusionRow}>
              <Text className={styles.conclusionKey}>{t('travel.conclusionVerify')}</Text>
              <Text className={styles.conclusionValue}>{t('travel.noteVerifyLine')}</Text>
            </View>
          </>
        ) : destCity && overseas ? (
          // 境外城市但还没有笔记：给「路线 + 清单 + 攻略待补」，不拿通用模板冒充本地攻略。
          <>
            <Text className={styles.conclusionTitle}>
              {t('travel.notePendingTitle', { city: cityLabelOf(destCity, isEn) })}
            </Text>
            <Text className={styles.conclusionMeta}>{t('travel.notePendingBody')}</Text>
            <View className={styles.stateActions}>
              <Text
                className={styles.stateAction}
                onClick={() => focusField('dest')}
                {...pressableProps(t('travel.noGuideAction'))}
              >
                {t('travel.noGuideAction')}
              </Text>
              {noteSample ? (
                <Text
                  className={styles.chip}
                  onClick={() => applyDestination(noteSample.zh, noteSample.en)}
                  {...pressableProps(`${t('travel.tryInstead')} ${cityLabelOf(noteSample, isEn)}`)}
                >
                  {t('travel.tryInstead')} {cityLabelOf(noteSample, isEn)}
                </Text>
              ) : null}
            </View>
          </>
        ) : destCity ? (
          // 认出来了，但这一站没有攻略 —— 不切换内容、不假装有攻略，给出可操作的出口。
          <>
            <Text className={styles.conclusionTitle}>
              {t('travel.noGuideTitle', { city: cityLabel(destCity, isEn) })}
            </Text>
            <Text className={styles.conclusionMeta}>{t('travel.noGuideBody')}</Text>
            <View className={styles.stateActions}>
              <Text
                className={styles.stateAction}
                onClick={() => focusField('dest')}
                {...pressableProps(t('travel.noGuideAction'))}
              >
                {t('travel.noGuideAction')}
              </Text>
              {recs[0] ? (
                <Text
                  className={styles.chip}
                  onClick={() => applyDestination(recs[0].dest.name, recs[0].dest.nameEn)}
                  {...pressableProps(`${t('travel.tryInstead')} ${pick(recs[0].dest.name, recs[0].dest.nameEn)}`)}
                >
                  {t('travel.tryInstead')} {pick(recs[0].dest.name, recs[0].dest.nameEn)}
                </Text>
              ) : null}
            </View>
          </>
        ) : destInvalid ? (
          // 认不出这个地名：说明 + 下一步（回到候选里挑）。
          <>
            <Text className={styles.conclusionTitle}>{t('travel.destInvalidTitle', { q: destQuery })}</Text>
            <Text className={styles.conclusionMeta}>{t('travel.destInvalidBody')}</Text>
            <View className={styles.stateActions}>
              <Text
                className={styles.stateAction}
                onClick={() => focusField('dest')}
                {...pressableProps(t('travel.useSuggest'))}
              >
                {t('travel.useSuggest')}
              </Text>
            </View>
          </>
        ) : (
          // 还没有目的地（空输入，或只填了出发地）：不拿推荐结果冒充「用户选的」。
          <>
            <Text className={styles.conclusionTitle}>
              {originCity ? t('travel.needDestTitle') : t('travel.emptyTitle')}
            </Text>
            <Text className={styles.conclusionMeta}>
              {originCity
                ? t('travel.needDestBody', { city: cityLabel(originCity, isEn) })
                : t('travel.emptyBody')}
            </Text>
            <View className={styles.stateActions}>
              <Text
                className={styles.stateAction}
                onClick={() => focusField('dest')}
                {...pressableProps(t('travel.focusDest'))}
              >
                {t('travel.focusDest')}
              </Text>
              {recs[0] ? (
                <Text
                  className={styles.chip}
                  onClick={() => applyDestination(recs[0].dest.name, recs[0].dest.nameEn)}
                  {...pressableProps(`${t('travel.tryInstead')} ${pick(recs[0].dest.name, recs[0].dest.nameEn)}`)}
                >
                  {t('travel.tryInstead')} {pick(recs[0].dest.name, recs[0].dest.nameEn)}
                </Text>
              ) : null}
            </View>
          </>
        )}

        {/* 这一段路（2026-12-10）：只给直线距离与按平均速度的粗估，明确标「估算」。
            没有地图服务 ⇒ 不给车次、航班、票价，也不给一个看起来精确的到达时刻。 */}
        {route ? (
          <View className={styles.routeBlock}>
            <View className={styles.routeHead}>
              <Text className={styles.routeTitle}>{t('travel.routeTitle')}</Text>
              <Text className={styles.routeBadge}>{t('travel.routeEstimateBadge')}</Text>
            </View>
            <Text className={styles.routeEnds}>
              {cityLabel(route.origin, isEn)} → {cityLabel(route.dest, isEn)}
            </Text>
            {route.sameCity ? (
              <Text className={styles.routeNote}>{t('travel.sameCity')}</Text>
            ) : (
              <>
                <Text className={styles.routeDistance}>{t('travel.routeDistance', { km: route.km })}</Text>
                {route.scope === 'cross-border' ? (
                  // 跨境：**铁路整行不出现**。拿「高铁 250 km/h」估「北京→东京」会算出
                  // 一条不存在的铁路；这里只给飞行估算，并说明口径。
                  <>
                    {route.airHours !== null ? (
                      <View className={styles.routeMode}>
                        <Text className={styles.routeModeName}>{t('travel.routeAir')}</Text>
                        <Text className={styles.routeModeTime}>
                          {t('travel.routeHours', { h: formatRouteHours(route.airHours, isEn) })}
                        </Text>
                      </View>
                    ) : null}
                    <Text className={styles.routeNote}>{t('travel.routeCrossBorder')}</Text>
                    <Text className={styles.routeBasis}>{t('travel.routeCrossBorderBasis')}</Text>
                  </>
                ) : (
                  <>
                    {showsRailRow(route) ? (
                      <View className={styles.routeMode}>
                        <Text className={styles.routeModeName}>{t('travel.routeRail')}</Text>
                        <Text className={styles.routeModeTime}>
                          {route.railHours !== null
                            ? t('travel.routeHours', { h: formatRouteHours(route.railHours, isEn) })
                            : route.railCaveat === 'none'
                              ? t('travel.routeNoRail')
                              : t('travel.routeRailSlow')}
                        </Text>
                      </View>
                    ) : null}
                    {route.airHours !== null ? (
                      <View className={styles.routeMode}>
                        <Text className={styles.routeModeName}>{t('travel.routeAir')}</Text>
                        <Text className={styles.routeModeTime}>
                          {t('travel.routeHours', { h: formatRouteHours(route.airHours, isEn) })}
                        </Text>
                      </View>
                    ) : (
                      <Text className={styles.routeNote}>{t('travel.routeShortHaul')}</Text>
                    )}
                    {route.pick !== 'short' ? (
                      <Text className={styles.routePick}>{routePickText}</Text>
                    ) : null}
                    <Text className={styles.routeBasis}>{t('travel.routeBasis')}</Text>
                  </>
                )}
              </>
            )}
          </View>
        ) : selected || note || overseas ? (
          <View className={styles.routeBlock}>
            <View className={styles.routeHead}>
              <Text className={styles.routeTitle}>{t('travel.routeTitle')}</Text>
              <Text className={styles.routeBadge}>{t('travel.routeEstimateBadge')}</Text>
            </View>
            <Text className={styles.routeNote}>{t('travel.routeNeedOrigin')}</Text>
            <View className={styles.stateActions}>
              <Text
                className={styles.stateAction}
                onClick={() => focusField('origin')}
                {...pressableProps(t('travel.focusOrigin'))}
              >
                {t('travel.focusOrigin')}
              </Text>
            </View>
          </View>
        ) : null}

        {selected && budget ? (
          <Text className={styles.conclusionNote}>{t('travel.disclaimer')}</Text>
        ) : note ? (
          <Text className={styles.conclusionNote}>{t('travel.noteSourceNote')}</Text>
        ) : null}
      </View>

      {/* 境外笔记（2026-12-10）：短句、按天、避坑、预算、预约与清单 —— 用户要的「小红书式」形态。
          只给 5 个城市写；其余境外城市走下面的「攻略待补」，不拿通用模板冒充本地攻略。 */}
      {note && destCity ? (
        <View className={styles.detail}>
          <View className={styles.detailHead}>
            <Text className={styles.detailTitle}>{cityLabelOf(destCity, isEn)}</Text>
            <Text className={styles.detailMeta}>
              {t('travel.noteBadge')} · {pick(note.countryZh, note.countryEn)}
            </Text>
          </View>
          <Text className={styles.noteOneLine}>{pick(note.oneLineZh, note.oneLineEn)}</Text>

          <Text className={styles.blockTitle}>{t('travel.noteDays')}</Text>
          {note.days.map((d, i) => (
            <View key={`note-day-${i}`} className={styles.dayCard}>
              <Text className={styles.dayTitle}>{pick(d.titleZh, d.titleEn)}</Text>
              {d.items.map((it, j) => (
                <Text key={`note-day-${i}-${j}`} className={styles.noteItem}>
                  · {pick(it.zh, it.en)}
                </Text>
              ))}
            </View>
          ))}
          <Text className={styles.noteExtra}>
            {t('travel.noteExtraDay')}
            {colon}
            {pick(note.extraDayZh, note.extraDayEn)}
          </Text>

          <Text className={styles.blockTitle}>{t('travel.notePitfalls')}</Text>
          {note.pitfalls.map((it, i) => (
            <Text key={`pitfall-${i}`} className={styles.noteItem}>
              · {pick(it.zh, it.en)}
            </Text>
          ))}

          <Text className={styles.blockTitle}>{t('travel.noteBudget')}</Text>
          <Text className={styles.noteBudget}>
            ¥{note.budgetLow}–{note.budgetHigh}
            {t('travel.perDay')} · {pick(note.budgetNoteZh, note.budgetNoteEn)}
          </Text>

          <Text className={styles.blockTitle}>{t('travel.noteBooking')}</Text>
          {note.booking.map((it, i) => (
            <Text key={`booking-${i}`} className={styles.noteItem}>
              · {pick(it.zh, it.en)}
            </Text>
          ))}

          <Text className={styles.blockTitle}>{t('travel.notePacking')}</Text>
          {note.packing.map((it, i) => (
            <Text key={`packing-${i}`} className={styles.noteItem}>
              · {pick(it.zh, it.en)}
            </Text>
          ))}

          <Text className={styles.blockTitle}>{t('travel.notePractical')}</Text>
          {note.practical.map((it, i) => (
            <Text key={`practical-${i}`} className={styles.noteItem}>
              · {pick(it.zh, it.en)}
            </Text>
          ))}
          {destCity.tz ? (
            <Text className={styles.dataLine}>
              · {t('travel.dataTimezone')}
              {colon}
              {destCity.tz}
            </Text>
          ) : null}

          {/* 签证（2026-12-10）：结构化三态 + 停留天数 + 核对于 + 来源。
              这里的结论只来自 travelVisa.ts 的结构化数据，正文里不许再散写「免签」。
              过期（核对月距今超过阈值）就明确提示「政策可能已变」，别让旧结论看着像现行。 */}
          <Text className={styles.blockTitle}>{t('travel.visaTitle')}</Text>
          {note.visa ? (
            <>
              <View className={styles.visaRow}>
                <Text className={`${styles.visaChip} ${styles[`visa_${note.visa.status}`]}`}>
                  {t(visaStatusKey(note.visa.status))}
                </Text>
                {note.visa.stayDays ? (
                  <Text className={styles.visaStay}>{t('travel.visaStay', { n: note.visa.stayDays })}</Text>
                ) : null}
              </View>
              {isVisaStale(note.visa, visaNow) ? (
                <Text className={styles.visaStale}>{t('travel.visaStale', { months: VISA_FRESH_MONTHS })}</Text>
              ) : null}
              <Text className={styles.visaMeta}>
                {t('travel.visaChecked', { ym: note.visa.checkedYm })}
                {' · '}
                {t('travel.visaSource')}
                {colon}
                {pick(note.visa.sourceZh, note.visa.sourceEn)}
              </Text>
              <Text className={styles.visaNote}>{pick(note.visa.noteZh, note.visa.noteEn)}</Text>
            </>
          ) : (
            <>
              <Text className={styles.visaChip}>{t('travel.visaUnknown')}</Text>
              <Text className={styles.visaNote}>{t('travel.visaNoGuess')}</Text>
            </>
          )}
          <Text className={styles.visaScope}>{t('travel.visaScope')}</Text>

          <Text className={styles.dataMeta}>
            {t('travel.noteCheckedAt')}
            {colon}
            {note.checkedAt}
          </Text>
        </View>
      ) : null}

      {/* 境外城市但还没写笔记：明确「攻略待补」+ 能确定的部分（路线在上面、清单在这里）。
          不许拿「西湖/宽窄巷子」那套国内模板套上去 —— 那是编造。 */}
      {overseas && !note && destCity ? (
        <View className={styles.detail}>
          <View className={styles.detailHead}>
            <Text className={styles.detailTitle}>{cityLabelOf(destCity, isEn)}</Text>
            <Text className={styles.detailMeta}>{t('travel.notePending')}</Text>
          </View>
          <Text className={styles.noteOneLine}>{t('travel.notePendingCard')}</Text>
          <Text className={styles.blockTitle}>{t('travel.pendingListTitle')}</Text>
          {CROSS_BORDER_CHECKLIST.map((it) => (
            <Text key={it.en} className={styles.noteItem}>
              · {pick(it.zh, it.en)}
            </Text>
          ))}
          <Text className={styles.dataLine}>
            · {t('travel.dataTimezone')}
            {colon}
            {destCity.tz || t('travel.verifyYourself')}
          </Text>
          <Text className={styles.noteExtra}>{t('travel.pendingNoTemplate')}</Text>
        </View>
      ) : null}

      {/* ② 出行参数：全部由用户决定。境外目的地不给这套模板参数（笔记自带天数与预算），
          否则用户会以为「改人数/档位」也是在给境外城市算预算。 */}
      {!overseas ? (<><View className={styles.section}>
        <Text className={styles.label}>{t('travel.month')}</Text>
        <ScrollView scrollX className={styles.chipScroll}>
          <View className={styles.chipRow}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <Text
                key={m}
                className={`${styles.chip} ${m === month ? styles.chipOn : ''}`}
                onClick={() => setMonth(m)}
                {...pressableProps(t('travel.monthLabel', { m }))}
              >
                {m}
                {t('travel.monthUnit')}
              </Text>
            ))}
          </View>
        </ScrollView>
      </View>

      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.days')}</Text>
        <View className={styles.chipRow}>
          {[2, 3, 4, 5, 6, 7].map((d) => (
            <Text
              key={d}
              className={`${styles.chip} ${d === days ? styles.chipOn : ''}`}
              onClick={() => setDays(d)}
              {...pressableProps(t('travel.daysChip', { n: d }))}
            >
              {t('travel.daysChip', { n: d })}
            </Text>
          ))}
        </View>
      </View>

      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.people')}</Text>
        <View className={styles.chipRow}>
          {[1, 2, 3, 4, 5, 6].map((p) => (
            <Text
              key={p}
              className={`${styles.chip} ${p === people ? styles.chipOn : ''}`}
              onClick={() => setPeople(p)}
              {...pressableProps(p === 1 ? t('travel.peopleChipOne') : t('travel.peopleChip', { n: p }))}
            >
              {p === 1 ? t('travel.peopleChipOne') : t('travel.peopleChip', { n: p })}
            </Text>
          ))}
        </View>
      </View>

      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.tier')}</Text>
        <View className={styles.chipRow}>
          {TIERS.map((x) => (
            <Text
              key={x}
              className={`${styles.chip} ${x === tier ? styles.chipOn : ''}`}
              onClick={() => setTier(x)}
              {...pressableProps(t(`travel.tier.${x}`))}
            >
              {t(`travel.tier.${x}`)}
            </Text>
          ))}
        </View>
      </View>

      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.pace')}</Text>
        <View className={styles.chipRow}>
          {PACES.map((x) => (
            <Text
              key={x}
              className={`${styles.chip} ${x === pace ? styles.chipOn : ''}`}
              onClick={() => setPace(x)}
              {...pressableProps(t(`travel.pace.${x}`))}
            >
              {t(`travel.pace.${x}`)}
            </Text>
          ))}
        </View>
      </View>

      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.interest')}</Text>
        <View className={styles.chipRow}>
          {INTERESTS.map((i) => (
            <Text
              key={i}
              className={`${styles.chip} ${interests.includes(i) ? styles.chipOn : ''}`}
              onClick={() => toggleInterest(i)}
              {...pressableProps(t(`travel.interest.${i}`))}
            >
              {t(`travel.interest.${i}`)}
            </Text>
          ))}
        </View>
      </View>

</>) : null}

      {!overseas ? (<>{/* 推荐目的地 */}
      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.recommend')}</Text>
        {recs.map((r) => {
          const photo = TRAVEL_PHOTOS[r.dest.id];
          const destName = pick(r.dest.name, r.dest.nameEn);
          return (
            <View
              key={r.dest.id}
              className={`${styles.card} ${selected?.id === r.dest.id ? styles.cardOn : ''}`}
              onClick={() => applyDestination(r.dest.name, r.dest.nameEn)}
              {...pressableProps(destName)}
            >
              {/* 实拍（2026-12-09）：Unsplash 免费图，逐张署名见页尾「图片来源与许可」。
                  图注紧跟图片，必须描述照片里真实出现的内容（不是泛称「风景照」）。 */}
              {photo ? (
                <DestinationPhoto
                  photo={photo}
                  alt={`${destName} ${pick(photo.captionZh, photo.captionEn)}`}
                />
              ) : null}
              <Text className={styles.sceneNote}>
                {photo
                  ? `${pick(photo.captionZh, photo.captionEn)} · ${t('travel.photoCredit')} ${photo.author}`
                  : t('travel.photoUnavailable')}
              </Text>
              <View className={styles.cardHead}>
                <Text className={styles.cardName}>{destName}</Text>
                <Text className={styles.cardRegion}>{pick(r.dest.region, r.dest.regionEn)}</Text>
                <Text className={styles.cardBudget}>
                  ¥{r.dest.budgetPerDay}
                  {t('travel.perDay')}
                </Text>
              </View>
              <Text className={styles.cardReason}>{pick(r.reasonZh, r.reasonEn)}</Text>
              <Text className={styles.cardBooking}>{pick(r.dest.bookingNote, r.dest.bookingNoteEn)}</Text>
            </View>
          );
        })}
      </View></>) : null}

      {selected && budget ? (
        <View className={styles.detail}>
          <View className={styles.detailHead}>
            <Text className={styles.detailTitle}>{pick(selected.name, selected.nameEn)}</Text>
            <Text className={styles.detailMeta}>
              {t('travel.bestMonths')}
              {colon}
              {selected.bestMonths.map((m) => `${m}${t('travel.monthUnit')}`).join(' / ')}
            </Text>
          </View>

          <Text className={styles.tip}>{t('travel.tip', { text: pick(selected.tip, selected.tipEn) })}</Text>

          {/* 天气：实时数据，取数时间显式展示 */}
          <View className={styles.weatherRow}>
            {weatherLoading ? <Text className={styles.weatherText}>{t('travel.weatherLoading')}</Text> : null}
            {!weatherLoading && !weather ? (
              <Text className={styles.weatherText}>{t('travel.weatherUnavailable')}</Text>
            ) : null}
            {(weather || []).slice(0, days).map((w) => (
              <View key={w.date} className={styles.weatherCell}>
                <Text className={styles.weatherDate}>{w.date.slice(5)}</Text>
                <Text className={styles.weatherTemp}>
                  {w.min}° ~ {w.max}°
                </Text>
              </View>
            ))}
          </View>
          {weatherAt ? (
            <Text className={styles.weatherMeta}>
              {t('travel.weatherFetchedAt')}
              {colon}
              {weatherAt.slice(11, 16)}
            </Text>
          ) : null}

          {/* ③ 逐日行程 */}
          <Text className={styles.blockTitle}>{t('travel.itinerary')}</Text>
          {plans.map((day) => (
            <View key={day.day} className={styles.dayCard}>
              <Text className={styles.dayTitle}>
                D{day.day} · {pick(day.titleZh, day.titleEn)}
              </Text>
              {day.items.map((it, i) => (
                <View key={`${day.day}-${i}`} className={styles.dayItem}>
                  <Text className={styles.daySlot}>{pick(it.slotZh, it.slotEn)}</Text>
                  <Text className={styles.dayText}>{pick(it.textZh, it.textEn)}</Text>
                </View>
              ))}
            </View>
          ))}

          {/* ④ 预算明细：分项 + 占比 + 口径说明 */}
          <Text className={styles.blockTitle}>{t('travel.budget')}</Text>
          {budget.lines.map((line) => (
            <View key={line.key} className={styles.budgetRow}>
              <View className={styles.budgetHead}>
                <Text className={styles.budgetLabel}>{pick(line.labelZh, line.labelEn)}</Text>
                <Text className={styles.budgetAmount}>
                  {line.amount === null ? t('travel.budgetNotCounted') : `¥${line.amount}`}
                </Text>
              </View>
              {line.amount !== null && budget.total > 0 ? (
                <View className={styles.shareTrack}>
                  <View className={styles.shareFill} style={{ width: `${Math.round(line.share * 100)}%` }} />
                </View>
              ) : null}
              <Text className={styles.budgetNote}>{pick(line.noteZh, line.noteEn)}</Text>
            </View>
          ))}
          <View className={styles.budgetTotal}>
            <Text className={styles.budgetTotalLabel}>{t('travel.budgetTotal')}</Text>
            <Text className={styles.budgetTotalValue}>¥{budget.total}</Text>
          </View>
          <Text className={styles.budgetSummary}>
            {t('travel.budgetPerPerson')} ¥{budget.perPerson} · {t('travel.budgetPerDay')} ¥{budget.perDayPerPerson}
          </Text>
          <Text className={styles.budgetCaveatTitle}>{t('travel.budgetCaveats')}</Text>
          {pick(budget.caveatsZh, budget.caveatsEn).map((c) => (
            <Text key={c} className={styles.budgetCaveat}>
              · {c}
            </Text>
          ))}

          {/* ⑤ 风险矩阵 */}
          <Text className={styles.blockTitle}>{t('travel.risk')}</Text>
          {risks.map((risk) => (
            <View key={risk.id} className={styles.riskCard}>
              <View className={styles.riskHead}>
                <Text className={`${styles.riskBadge} ${styles[`riskBadge_${risk.level}`]}`}>
                  {riskLevelLabel(risk.level)}
                </Text>
                <Text className={styles.riskTitle}>{pick(risk.titleZh, risk.titleEn)}</Text>
              </View>
              <Text className={styles.riskLine}>
                {t('travel.riskImpact')}
                {colon}
                {pick(risk.impactZh, risk.impactEn)}
              </Text>
              <Text className={styles.riskLine}>
                {t('travel.riskAction')}
                {colon}
                {pick(risk.actionZh, risk.actionEn)}
              </Text>
              <Text className={styles.riskLine}>
                {t('travel.riskTrigger')}
                {colon}
                {pick(risk.triggerZh, risk.triggerEn)}
              </Text>
            </View>
          ))}

          {/* ⑥ 行前清单 */}
          <Text className={styles.blockTitle}>{t('travel.checklist')}</Text>
          <Text className={styles.checkProgress}>
            {t('travel.checklistProgress', { done: checkedCount, total: checklist.length })}
          </Text>
          {(['T-14', 'T-7', 'T-1', 'D0'] as const).map((phase) => {
            const items = checklist.filter((c) => c.phase === phase);
            if (items.length === 0) return null;
            return (
              <View key={phase} className={styles.checkGroup}>
                <Text className={styles.checkPhase}>
                  {phase === 'T-14'
                    ? t('travel.checklistT14')
                    : phase === 'T-7'
                      ? t('travel.checklistT7')
                      : phase === 'T-1'
                        ? t('travel.checklistT1')
                        : t('travel.checklistD0')}
                </Text>
                {items.map((item) => (
                  <View
                    key={item.id}
                    className={styles.checkItem}
                    onClick={() => toggleCheck(item.id)}
                    {...pressableProps(pick(item.textZh, item.textEn))}
                  >
                    <Text className={`${styles.checkBox} ${checked[item.id] ? styles.checkBoxOn : ''}`}>
                      {checked[item.id] ? '☑' : '☐'}
                    </Text>
                    <Text className={`${styles.checkText} ${checked[item.id] ? styles.checkTextOn : ''}`}>
                      {pick(item.textZh, item.textEn)}
                    </Text>
                  </View>
                ))}
              </View>
            );
          })}

          {/* ⑦ 数据口径与未核实项 */}
          <Text className={styles.blockTitle}>{t('travel.data')}</Text>
          <Text className={styles.dataLine}>· {t('travel.dataStable')}</Text>
          <Text className={styles.dataLine}>· {t('travel.dataEstimate')}</Text>
          <Text className={styles.dataLine}>· {t('travel.dataLive')}</Text>
          <Text className={styles.dataMeta}>
            {t('travel.dataCheckedAt')}
            {colon}
            {DATA_CHECKED_AT}
          </Text>
          <Text className={styles.dataSubTitle}>{t('travel.unverified')}</Text>
          {UNVERIFIED_ITEMS.map((item) => (
            <Text key={item.en} className={styles.dataLine}>
              · {pick(item.zh, item.en)}
            </Text>
          ))}

          <View className={styles.startRow}>
            <Text className={styles.startLabel}>{t('travel.startDate')}</Text>
            <Input
              className={styles.startInput}
              value={startDate}
              maxlength={10}
              placeholder='YYYY-MM-DD'
              onInput={(e) => setStartDate(e.detail.value)}
            />
          </View>

          <View className={styles.actions}>
            <Button className={styles.action} onClick={handleAddToCalendar}>
              {t('travel.addToCalendar')}
            </Button>
            <Button className={styles.actionGhost} onClick={handleCopy}>
              {t('travel.copy')}
            </Button>
          </View>
        </View>
      ) : null}

      {/* ⑧ 图片来源与许可（2026-12-09）：10 张实拍逐张给出作者、原始页面与许可。
          Unsplash License 不强制署名，这里仍然给 —— 换图时同一份清单也能被门禁核对。
          境外城市不显示这一块：图库只有国内 10 个目的地，混在一起会让人以为「东京这张图」也在此列。 */}
      {!overseas ? (<View className={styles.sources}>
        <Text className={styles.blockTitle}>{t('travel.photoSources')}</Text>
        <Text className={styles.sourceNote}>{t('travel.photoLicenseNote')}</Text>
        {TRAVEL_DESTINATIONS.map((d) => {
          const photo = TRAVEL_PHOTOS[d.id];
          if (!photo) return null;
          return (
            <View key={d.id} className={styles.sourceItem}>
              <Text className={styles.sourceTitle}>
                {pick(d.name, d.nameEn)} · {pick(photo.captionZh, photo.captionEn)}
              </Text>
              <Text className={styles.sourceMeta}>
                {photo.author} (@{photo.authorHandle}) · {TRAVEL_PHOTO_LICENSE}
              </Text>
              <Text className={styles.sourceUrl}>{photo.pageUrl.replace(/^https:\/\//, '')}</Text>
            </View>
          );
        })}
        <Text className={styles.sourceMeta}>{TRAVEL_PHOTO_LICENSE_URL}</Text>
      </View>) : null}
    </View>
  );
}
