import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Button, Input, ScrollView, Image } from '@tarojs/components';
import Taro from '@tarojs/taro';
import SubPageHeader from '@/components/SubPageHeader';
import { useT, useLanguageStore } from '@/store/language';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import { pressableProps } from '@/utils/a11y';
import {
  TRAVEL_DESTINATIONS,
  TRAVEL_ORIGIN_CITIES,
  TRAVEL_ORIGIN_CITIES_EN,
  type TravelInterest,
  type TravelPace,
  type TravelTier
} from '@/data/travelDestinations';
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

/** 行前清单勾选状态存本地（设备级进度，不是用户数据；换设备重勾即可）。 */
const CHECKLIST_KEY = 'travel-checklist-v1';

const pad2 = (n: number) => String(n).padStart(2, '0');

const isH5 = process.env.TARO_ENV === 'h5';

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
 * 旅行规划（2026-11-20）。
 *
 * 定位：晨报的「周末去哪儿」延伸，不是 OTA、不卖票、不报价。
 *
 * ★ 页面结构按「结论先行」组织（对标上市企业评审文档的体例）：
 *   ① 结论卡（推荐结果 + 预算结论 + 头号风险 + 待核实提醒）—— 不让用户翻到最后才知道结论；
 *   ② 出行参数（全部由用户决定：出发地 / 月份 / 天数 / 人数 / 档位 / 节奏 / 偏好）；
 *   ③ 逐日行程；④ 预算明细（分项 + 占比 + 口径说明）；⑤ 风险矩阵（等级/影响/应对/触发）；
 *   ⑥ 行前清单（T-14 / T-7 / T-1 / 当日，可勾选）；
 *   ⑦ 数据口径与未核实项（哪些是稳定事实、哪些是估算、哪些必须自行核实）。
 *
 * 诚实边界：所有金额都是估算区间中值；票价/营业时间/预约名额一律不进代码，
 * 由页面显式列出「出行前须自行确认」清单。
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
  const [origin, setOrigin] = useState<string | null>(null);
  const [interests, setInterests] = useState<TravelInterest[]>(['nature', 'food']);
  const [selectedId, setSelectedId] = useState<string>('');
  const [weather, setWeather] = useState<TravelWeatherDay[] | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherAt, setWeatherAt] = useState('');
  const [checkedByDest, setCheckedByDest] = useState<ChecklistState>({});
  const [startDate, setStartDate] = useState(() => defaultStartDate(now.getMonth() + 1));

  const recs = useMemo(
    () => recommendDestinations(TRAVEL_DESTINATIONS, month, interests, 3),
    [month, interests]
  );
  const selected = recs.find((r) => r.dest.id === selectedId)?.dest || recs[0]?.dest;
  const plans = useMemo(
    () => (selected ? buildItinerary(selected, days, pace) : []),
    [selected, days, pace]
  );
  const budget = useMemo(
    () => (selected ? estimateBudget(selected, days, people, tier, month, origin) : null),
    [selected, days, people, tier, month, origin]
  );
  const risks = useMemo(
    () => (selected ? buildRisks(selected, month, days, people, tier) : []),
    [selected, month, days, people, tier]
  );
  const checklist = useMemo(
    () => (selected ? buildChecklist(selected, days, people, origin) : []),
    [selected, days, people, origin]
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

  // 换月份 = 一份新计划：出发日期回到该月的默认起点（用户仍可手改）。
  useEffect(() => {
    setStartDate(defaultStartDate(month));
  }, [month]);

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
        originCity: origin,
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
  }, [selected, budget, days, people, tier, pace, month, origin, plans, risks, checklist, t, lang]);

  const riskLevelLabel = (level: string) =>
    level === 'high' ? t('travel.riskHigh') : level === 'medium' ? t('travel.riskMedium') : t('travel.riskLow');

  return (
    <View className={`${styles.page} ${themeModeClass(resolved)}`} style={brandVars(theme, resolved)}>
      <SubPageHeader />

      <Text className={styles.title}>{t('travel.title')}</Text>
      <Text className={styles.subtitle}>{t('travel.subtitle')}</Text>

      {/* ① 结论先行：先把结论给出来，再给参数与明细。 */}
      {selected && budget ? (
        <View className={styles.conclusion}>
          <Text className={styles.conclusionLabel}>{t('travel.conclusionLabel')}</Text>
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
          {/* 2026-11-20 合并 WorkBuddy 版：把「行程是规则生成的、不含票价等易变信息」写进结论卡。
              之前只有「金额是估算」这一句，读者仍可能把逐日行程当成实时攻略。 */}
          <Text className={styles.conclusionNote}>{t('travel.disclaimer')}</Text>
        </View>
      ) : null}

      {/* ② 出行参数：全部由用户决定。 */}
      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.origin')}</Text>
        <ScrollView scrollX className={styles.chipScroll}>
          <View className={styles.chipRow}>
            <Text
              className={`${styles.chip} ${origin === null ? styles.chipOn : ''}`}
              onClick={() => setOrigin(null)}
              {...pressableProps(t('travel.originUnset'))}
            >
              {t('travel.originUnset')}
            </Text>
            {TRAVEL_ORIGIN_CITIES.map((city) => (
              <Text
                key={city}
                className={`${styles.chip} ${origin === city ? styles.chipOn : ''}`}
                onClick={() => setOrigin(city)}
                {...pressableProps(pick(city, TRAVEL_ORIGIN_CITIES_EN[city]))}
              >
                {pick(city, TRAVEL_ORIGIN_CITIES_EN[city])}
              </Text>
            ))}
          </View>
        </ScrollView>
      </View>

      <View className={styles.section}>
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

      {/* 推荐目的地 */}
      <View className={styles.section}>
        <Text className={styles.label}>{t('travel.recommend')}</Text>
        {recs.map((r) => {
          const photo = TRAVEL_PHOTOS[r.dest.id];
          const destName = pick(r.dest.name, r.dest.nameEn);
          return (
            <View
              key={r.dest.id}
              className={`${styles.card} ${selected?.id === r.dest.id ? styles.cardOn : ''}`}
              onClick={() => setSelectedId(r.dest.id)}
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
      </View>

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
          Unsplash License 不强制署名，这里仍然给 —— 换图时同一份清单也能被门禁核对。 */}
      <View className={styles.sources}>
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
      </View>
    </View>
  );
}
