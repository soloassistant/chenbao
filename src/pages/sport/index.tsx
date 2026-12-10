/**
 * pages/sport —— 运动（跑步记录）。设计稿 p43 / p44 / p45 / p46 四屏，
 * 这里用**一个页面 + 四个视图**实现：首页、记录中、单次详情、记录列表。
 *
 * 为什么不拆四个路由：跑步记录是"一个东西的四个视角"，拆开就要在四个页面间传
 * 一个 RunRecord；用视图切换既能保住设计稿的层次，又不会让返回栈变深。
 *
 * ★ 诚实边界（本页的硬约束，改代码前先读）：
 *   1. 心率：H5 没有数据源。界面写「心率未连接设备」，**不填数字**。
 *   2. 步频：需要加速度计，同样没有。趋势卡只谈配速，不提步频。
 *   3. 距离：只有拿到 GPS 采样才算；定位被拒时记 source='timer'，界面只说时长。
 *   4. 恢复度/睡眠/HRV：一概没有。首页那张卡叫「本周完成度」，用真实跑量算。
 */
import classnames from 'classnames';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Input, Picker, Image } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useT } from '@/store/language';
import type { LangKey } from '@/store/language';
import { pressableProps } from '@/utils/a11y';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import SportMap from '@/components/SportMap';
import {
  DEFAULT_GOAL_KM,
  SPORT_TYPES,
  attachTrack,
  buildManualRun,
  buildRunRecord,
  countTrackPoints,
  dayPeriod,
  formatDuration,
  formatKm,
  formatPace,
  formatSpeed,
  haversineM,
  activeElapsedSec,
  metricOf,
  paceDeltaSec,
  paceSecPerKm,
  readGoalKm,
  readRuns,
  removeRun,
  runSplits,
  saveRun,
  shouldSample,
  speedDeltaKmh,
  speedKmh,
  streakDays,
  summarizeLastRun,
  weekAdvice,
  weekBuckets,
  weeklyByType,
  writeGoalKm
} from '@/data/sport';
import type { RunRecord, RunSample, SportType } from '@/data/sport';
import { syncNow } from '@/services/cloudSync';
import {
  confirmWithdrawHealthConsent,
  ensureHealthConsent,
  hasHealthConsent
} from '@/services/healthConsent';
import { geoSupported, startTrack } from '@/services/sportLocation';
import type { GeoFailReason } from '@/services/sportLocation';
import { useCapability } from '@/services/capabilities';
import { requestSportReview } from '@/services/sportAi';
import type { SportReviewFailure } from '@/services/sportAi';
import { parseTrackFile } from '@/utils/trackImport';
import type { TrackImportError } from '@/utils/trackImport';
import styles from './index.module.scss';

type ViewName = 'home' | 'recording' | 'detail' | 'records' | 'manual';

/** 类型 → 样式类（只用已有令牌的配色，不新增色值） */
function typeChipClass(s: Record<string, string>, type: SportType): string {
  if (type === 'ride') return s.typeRide;
  if (type === 'walk') return s.typeWalk;
  return s.typeRun;
}

/** 定位失败 → 文案 key。**如实说原因**，不再把超时/非 https 说成「被拒绝」。 */
function geoFailKey(reason: GeoFailReason | null): LangKey {
  switch (reason) {
    case 'denied':
      return 'sport.geoDenied';
    case 'insecure':
      return 'sport.geoInsecure';
    case 'timeout':
      return 'sport.geoTimeout';
    case 'unsupported':
      return 'sport.geoUnsupported';
    default:
      return 'sport.geoUnavailable';
  }
}

/** AI 失败 → 文案 key（三种原因分别说清，不笼统「失败」） */
function aiFailureText(reason: SportReviewFailure | null, t: (k: string) => string): string {
  if (reason === 'no-data') return t('sport.aiNoData');
  if (reason === 'bad-output') return t('sport.aiBadOutput');
  return t('sport.aiUnavailable');
}

/** 今天（本地时区）的 'YYYY-MM-DD'：Picker mode='date' 只认这个格式 */
function isoToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}
type GeoState = 'idle' | 'waiting' | 'ok' | 'failed';

/** 配速/速度曲线：按样本点算分段值（不画没数据的部分）。样本不足 3 个返回 null。
 *  ★ 2026-12-10：用 ≥10 秒的窗口算一段，而不是逐 5 秒点。
 *    采样时间取整后 dt 会在 5/6 秒之间跳，逐点算出来的配速会形成锯齿（看起来像坏了），
 *    而那不是用户真实的速度变化。窗口只影响**画线**，不改记录里的任何数据。
 *  骑行看速度（越高越快），跑/走看配速（越小越快）。 */
function metricCurveSvgUrl(samples: RunSample[], kind: 'pace' | 'speed'): string | null {
  if (samples.length < 3) return null;
  const values: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    let j = i - 2;
    while (j >= 0 && samples[i].t - samples[j].t < 10) j -= 1;
    if (j < 0) continue;
    const dd = samples[i].d - samples[j].d;
    const dt = samples[i].t - samples[j].t;
    if (dd <= 0 || dt <= 0) continue;
    const v = kind === 'speed' ? speedKmh(dd, dt) : paceSecPerKm(dd, dt);
    if (v !== null) values.push(v);
  }
  if (values.length < 3) return null;
  const min = Math.min(...values), max = Math.max(...values);
  const span = max - min || 1;
  const W = 320, H = 120, PAD = 12;
  const step = (W - PAD * 2) / (values.length - 1);
  const pts = values.map((v, i) => {
    const x = PAD + i * step;
    const ratio = (v - min) / span;
    // 配速越小越快 → 反比；速度越大越快 → 正比。两种都让「快」在上方。
    const y = kind === 'speed' ? PAD + (1 - ratio) * (H - PAD * 2) : PAD + ratio * (H - PAD * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">
<polyline points="${pts.join(' ')}" fill="none" stroke="#ff7a45" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export default function SportPage() {
  const { resolved } = useThemeMode();
  const t = useT();
  const { theme } = useThemeStore();
  const [view, setView] = useState<ViewName>('home');
  const [runs, setRuns] = useState<RunRecord[]>([]);
  // 健康数据单独同意状态（敏感个人信息，见 services/healthConsent.ts）
  const [healthOk, setHealthOk] = useState<boolean>(() => hasHealthConsent());
  const [goalKm, setGoalKm] = useState<number>(DEFAULT_GOAL_KM);
  const [now, setNow] = useState<number>(() => Date.now());
  const [detailId, setDetailId] = useState<string>('');

  /** 补录表单（跑步机 / 忘带手机 / 手表记录）：距离留空 = 没量过，不按配速反推 */
  const [manualDate, setManualDate] = useState<string>(() => isoToday());
  const [manualMin, setManualMin] = useState<string>('');
  const [manualKm, setManualKm] = useState<string>('');
  /** 补录的运动类型（与「要记录的类型」分开：补录的是过去的事） */
  const [manualType, setManualType] = useState<SportType>('run');
  /** 健走步数：只有用户自己数的才填，留空 = 没数过 */
  const [manualSteps, setManualSteps] = useState<string>('');
  /** 手动补点（可选）：两点直线，保存后会标成「手动补点」而不是实测轨迹 */
  const [manualTrackOpen, setManualTrackOpen] = useState(false);
  const [manualStartLat, setManualStartLat] = useState<string>('');
  const [manualStartLng, setManualStartLng] = useState<string>('');
  const [manualEndLat, setManualEndLat] = useState<string>('');
  const [manualEndLng, setManualEndLng] = useState<string>('');

  /** 本次要记录的类型：首页三选一（跑步 / 骑行 / 健走） */
  const [trackType, setTrackType] = useState<SportType>('run');
  /** 记录列表的类型过滤：'all' = 合计 */
  const [filterType, setFilterType] = useState<SportType | 'all'>('all');

  /** 详情页 AI 意见：只有点「生成」才会调用（不自动烧额度） */
  const aiCap = useCapability('sport.aiReview');
  const [aiPhase, setAiPhase] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [aiText, setAiText] = useState<string>('');
  const [aiReason, setAiReason] = useState<SportReviewFailure | null>(null);

  // 记录中的状态（不写进 state 的部分放 ref：定位回调里要读到最新值，
  // 而 setState 是异步的 —— 用 state 会把同一秒内的两个点都算成"起点"）
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [distanceM, setDistanceM] = useState(0);
  const [geo, setGeo] = useState<GeoState>('idle');
  /** 定位失败的原因（如实分类；不再一律说「被拒绝」） */
  const [geoReason, setGeoReason] = useState<GeoFailReason | null>(null);
  const [samples, setSamples] = useState<RunSample[]>([]);

  const startedAtRef = useRef(0);
  const pausedAtRef = useRef(0);
  const pausedTotalRef = useRef(0);
  const lastPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const distRef = useRef(0);
  const samplesRef = useRef<RunSample[]>([]);
  /** 采点停止函数（H5 = clearWatch，weapp = clearInterval）；null = 没在采 */
  const stopTrackRef = useRef<(() => void) | null>(null);
  /** 「本次记录的类型」的 ref 版本：卸载清理里读不到 state */
  const trackTypeRef = useRef<SportType>('run');
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 是否曾经拿到过一个**有效**定位点（accuracy ≤ 50 米）。
   *  为什么不看 `geo` state：定位中途出错时 error 回调会把 geo 改成 'denied'，
   *  但此前已经采到的点是真的 —— 距离可信度不能因为一次报错就翻脸。
   *  用 ref 而不是 state：卸载清理里读不到新 state。 */
  const geoOkRef = useRef(false);
  /** 是否处于"记录中且尚未收尾"的状态。用 ref 而不是 state：卸载清理里读不到新 state。
   *  作用：用户按浏览器返回/左栏切走时，把已经跑出来的这段**存下来**而不是静默丢弃。 */
  const activeRef = useRef(false);

  const reload = useCallback(() => {
    setRuns(readRuns());
    setGoalKm(readGoalKm());
    setNow(Date.now());
  }, []);

  useDidShow(() => reload());
  useEffect(() => {
    reload();
  }, [reload]);

  useEffect(
    () => () => {
      if (tickRef.current) clearInterval(tickRef.current);
      stopTrackRef.current?.();
      stopTrackRef.current = null;
      // 没点「结束」就离开页面（浏览器返回、左栏切走、刷新前）：
      // 把已经跑出来的这一段存下来，别让用户白跑。
      // 与「显式结束」走**同一个** buildRunRecord ⇒ 时长口径、距离口径完全一致
      // （2026-12-02：此前这条路径自己算时长，漏扣了进行中的暂停 ⇒ 暂停 5 分钟再离开，
      //   时长凭空多 5 分钟；且距离口径与显式结束不同 ⇒ 周跑量随保存方式而变）。
      if (activeRef.current) {
        // 健康数据单独同意已被撤回时不落库（撤回即停止新采集）
        const rec = buildRunRecord(`run_${startedAtRef.current}_${Math.random().toString(36).slice(2, 8)}`, {
          startedAt: startedAtRef.current,
          endedAt: Date.now(),
          pausedTotalMs: pausedTotalRef.current,
          pausedAt: pausedAtRef.current,
          distanceM: distRef.current,
          geoOk: geoOkRef.current,
          samples: samplesRef.current,
          type: trackTypeRef.current
        });
        // SP-03：与显式结束同一门槛（纯时长 30 秒），不再用「有距离就存」绕过
        if (rec && hasHealthConsent()) {
          saveRun(rec);
        }
        activeRef.current = false;
      }
    },
    []
  );

  const week = useMemo(() => weeklyByType(runs, now), [runs, now]);
  /** 记录列表按当前过滤口径：'all' 是合计，其余是单类型 */
  const filteredRuns = useMemo(
    () => (filterType === 'all' ? runs : runs.filter((r) => r.type === filterType)),
    [runs, filterType]
  );
  const filterStat = useMemo(
    () => weekBuckets(runs, now, 8, filterType === 'all' ? undefined : filterType),
    [runs, now, filterType]
  );
  const advice = useMemo(() => weekAdvice(week.total.km, goalKm), [week.total.km, goalKm]);
  const buckets = filterStat;
  const rideDelta = useMemo(() => speedDeltaKmh(runs), [runs]);
  const streak = useMemo(() => streakDays(runs, now), [runs, now]);
  const lastRun = runs[0];
  const detail = runs.find((r) => r.id === detailId) || null;

  /* ---------------- 记录控制 ---------------- */

  const stopWatch = useCallback(() => {
    stopTrackRef.current?.();
    stopTrackRef.current = null;
  }, []);

  const stopTick = useCallback(() => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }, []);

  const start = useCallback(async () => {
    // 敏感个人信息的单独同意闸门：未同意不开始（不能先采集后补同意）
    const consented = await ensureHealthConsent();
    setHealthOk(consented);
    if (!consented) {
      Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
      return;
    }
    trackTypeRef.current = trackType;
    startedAtRef.current = Date.now();
    pausedTotalRef.current = 0;
    pausedAtRef.current = 0;
    lastPosRef.current = null;
    distRef.current = 0;
    samplesRef.current = [];
    geoOkRef.current = false;
    setGeoReason(null);
    setSamples([]);
    setElapsed(0);
    setDistanceM(0);
    setPaused(false);
    setAiPhase('idle');
    setAiText('');
    setAiReason(null);
    activeRef.current = true;
    setRecording(true);
    setView('recording');

    tickRef.current = setInterval(() => {
      // SP-01：暂停期间计时表必须停走（把「当前这段暂停」也扣掉）
      setElapsed(activeElapsedSec(startedAtRef.current, Date.now(), pausedTotalRef.current, pausedAtRef.current));
    }, 500);

    // 小程序端没有 navigator：这里统一走 services/sportLocation（H5=watchPosition，weapp=getLocation 轮询）
    if (!geoSupported()) {
      setGeo('failed');
      setGeoReason('unsupported');
      return;
    }
    setGeo('waiting');
    stopTrackRef.current = startTrack(
      (pos) => {
        if (pausedAtRef.current !== 0) return; // 暂停期间的点不计入
        const cur = { lat: pos.lat, lng: pos.lng };
        // 精度差于 50 米直接丢弃：城市里这种点会让里程凭空多出几百米
        if (typeof pos.accuracy === 'number' && pos.accuracy > 50) return;
        // 拿到过有效定位 ⇒ 这次的距离是**测到的**（哪怕最终是 0 米，也不是未知）
        geoOkRef.current = true;
        const prev = lastPosRef.current;
        if (prev) {
          const step = haversineM(prev, cur);
          // 单步 >100 米（5 秒内）判定为跳点，不累加
          if (step > 100) {
            lastPosRef.current = cur;
            return;
          }
          distRef.current += step;
          setDistanceM(distRef.current);
        }
        lastPosRef.current = cur;
        setGeo('ok');
        const t0 = Math.floor((Date.now() - startedAtRef.current - pausedTotalRef.current) / 1000);
        const lastT = samplesRef.current.length
          ? samplesRef.current[samplesRef.current.length - 1].t
          : null;
        if (shouldSample(lastT, t0)) {
          const next = [...samplesRef.current, { t: t0, d: distRef.current, ...cur }];
          samplesRef.current = next;
          setSamples(next);
        }
      },
      (reason) => {
        // 已经采到过点：一次超时不该把「测到的距离」翻脸成未知，只提示、不降级
        if (geoOkRef.current) {
          if (reason === 'timeout' || reason === 'unavailable') return;
        }
        setGeo('failed');
        setGeoReason(reason);
      }
    );
  }, [t, trackType]);

  const togglePause = useCallback(() => {
    if (!recording) return;
    if (paused) {
      pausedTotalRef.current += Date.now() - pausedAtRef.current;
      pausedAtRef.current = 0;
      setPaused(false);
    } else {
      pausedAtRef.current = Date.now();
      setPaused(true);
    }
  }, [paused, recording]);

  const finish = useCallback(() => {
    const startedAt = startedAtRef.current;
    // SP-01：结束在暂停状态下时，必须把这段暂停也扣掉（否则暂停 5 秒白送 5 秒）
    // 与卸载残段走同一个 buildRunRecord ⇒ 两条落库路径口径完全一致。
    const rec = buildRunRecord(`run_${startedAt}_${Math.random().toString(36).slice(2, 8)}`, {
      startedAt,
      endedAt: Date.now(),
      pausedTotalMs: pausedTotalRef.current,
      pausedAt: pausedAtRef.current,
      distanceM: distRef.current,
      geoOk: geoOkRef.current,
      samples: samplesRef.current,
      type: trackTypeRef.current
    });
    stopTick();
    stopWatch();
    // SP-03：显式结束此前无最短门槛，11 秒 / 0.2km 的记录会直接入账并让周跑量 +1；
    // 与「离开页面」路径统一为 30 秒门槛（buildRunRecord 内判定，不足则返回 null）。
    if (!rec) {
      activeRef.current = false;
      setRecording(false);
      setPaused(false);
      pausedAtRef.current = 0;
      setView('home');
      Taro.showToast({ title: t('sport.tooShort'), icon: 'none' }).catch(() => undefined);
      return;
    }
    activeRef.current = false;
    // 撤回同意（或同意记录丢失）时不落库：只结束本次记录，不写任何健康数据
    if (!hasHealthConsent()) {
      setHealthOk(false);
      setRecording(false);
      setPaused(false);
      pausedAtRef.current = 0;
      setView('home');
      Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
      return;
    }
    const next = saveRun(rec);
    setRuns(next);
    setRecording(false);
    setPaused(false);
    pausedAtRef.current = 0;
    setDetailId(rec.id);
    setView('detail');
  }, [stopTick, stopWatch, t]);

  const discard = useCallback(() => {
    Taro.showModal({
      title: t('sport.discard'),
      content: t('sport.discardConfirm'),
      confirmText: t('sport.discard'),
      cancelText: t('common.cancel'),
      success: (res) => {
        if (!res.confirm) return;
        activeRef.current = false;
        stopTick();
        stopWatch();
        setRecording(false);
        setPaused(false);
        pausedAtRef.current = 0;
        setView('home');
      }
    }).catch(() => undefined);
  }, [stopTick, stopWatch, t]);

  /**
   * 记录中切后台/锁屏：H5 会停掉 watchPosition 采样（后台定时器被节流），
   * 距离从此**静默不再增长** —— 用户以为在记，其实没记。
   *
   * 只做两件事：① 记录区常驻提示「保持前台」；② 回到前台且离开 ≥10 秒时明确告知。
   * 不自动补点：没有采样就是没有，补出来的距离是编的（与 data/sport.ts 的诚实边界一致）。
   * 用 document.visibilitychange 而不是 Taro 的 onHide：需要的是「页面是否可见」，
   * 而锁屏在 H5 上只触发 visibility，不触发 Taro 的页面生命周期。
   */
  const hiddenAtRef = useRef(0);
  useEffect(() => {
    if (!recording) return;
    if (typeof document === 'undefined') return;
    const onVisibleChange = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        return;
      }
      const awayMs = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
      hiddenAtRef.current = 0;
      if (awayMs >= 10_000) {
        Taro.showToast({ title: t('sport.backgroundWarn'), icon: 'none', duration: 2500 }).catch(
          () => undefined
        );
      }
    };
    document.addEventListener('visibilitychange', onVisibleChange);
    return () => document.removeEventListener('visibilitychange', onVisibleChange);
  }, [recording, t]);

  /**
   * 保存一条补录（跑步机 / 忘带手机 / 手表记录）。
   * 顺序：先校验（不合法就不打扰用户去点同意）→ 再过健康数据单独同意 → 落库 → 推送。
   * 补录的距离是**用户自报**，所以 source='manual'，会被排除在配速趋势之外。
   */
  const saveManual = useCallback(() => {
    const kmRaw = manualKm.trim();
    const stepsRaw = manualSteps.trim();
    const point = (lat: string, lng: string) =>
      lat.trim() !== '' && lng.trim() !== ''
        ? { lat: Number(lat.trim()), lng: Number(lng.trim()) }
        : null;
    const res = buildManualRun(
      `run_manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      {
        dateIso: manualDate,
        minutes: Number(manualMin),
        km: kmRaw === '' ? null : Number(kmRaw),
        type: manualType,
        steps: stepsRaw === '' ? null : Number(stepsRaw),
        start: manualTrackOpen ? point(manualStartLat, manualStartLng) : null,
        end: manualTrackOpen ? point(manualEndLat, manualEndLng) : null
      },
      Date.now()
    );
    if ('error' in res) {
      const key =
        res.error === 'tooShort'
          ? 'sport.manualErrTime'
          : res.error === 'badDistance'
            ? 'sport.manualErrKm'
            : res.error === 'badSteps'
              ? 'sport.manualErrSteps'
              : res.error === 'badPoint'
                ? 'sport.manualErrPoint'
                : res.error === 'tooLong'
                  ? 'sport.manualErrLong'
                  : res.error === 'future'
                    ? 'sport.manualErrFuture'
                    : 'sport.manualErrDate';
      Taro.showToast({ title: t(key), icon: 'none' }).catch(() => undefined);
      return;
    }
    void ensureHealthConsent().then((ok) => {
      setHealthOk(ok);
      if (!ok) {
        Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
        return;
      }
      setRuns(saveRun(res.record));
      // 与其他写入口一致：落库后显式推一次，否则换设备看不到这条补录
      void syncNow(['sportRuns']);
      setManualMin('');
      setManualKm('');
      setManualSteps('');
      setManualStartLat('');
      setManualStartLng('');
      setManualEndLat('');
      setManualEndLng('');
      setManualDate(isoToday()); // 日期也回今天：否则下一次补录会静默沿用上次选的日期
      setView('home');
      Taro.showToast({ title: t('sport.manualDone'), icon: 'success' }).catch(() => undefined);
    });
  }, [
    manualDate,
    manualEndLat,
    manualEndLng,
    manualKm,
    manualMin,
    manualStartLat,
    manualStartLng,
    manualSteps,
    manualTrackOpen,
    manualType,
    t
  ]);

  /**
   * GPX / TCX 导入 —— 不依赖浏览器定位的**实测轨迹**来源。
   *
   * 两个入口共用：
   *   · 详情页「补轨迹」：挂到指定记录上（保留原有距离/时长，只补点）；
   *   · 补录页「从文件导入」：文件里有时间就用文件的时间/时长，没有就用今天中午 + 手填时长。
   * H5 用隐藏 file input（createElement 而非 JSX：小程序端没有 DOM，也不能出现未知标签）。
   */
  const readTrackFile = useCallback(
    (onText: (text: string, fileName: string) => void) => {
      if (process.env.TARO_ENV !== 'h5') {
        Taro.showToast({ title: t('sport.importWeapp'), icon: 'none', duration: 2600 }).catch(
          () => undefined
        );
        return;
      }
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.gpx,.tcx,application/gpx+xml,application/xml,text/xml';
      input.style.display = 'none';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) return;
        file
          .text()
          .then((text) => onText(text, file.name))
          .catch(() => {
            Taro.showToast({ title: t('sport.importFailRead'), icon: 'none' }).catch(() => undefined);
          })
          .finally(() => {
            input.remove();
          });
      };
      document.body.appendChild(input);
      input.click();
    },
    [t]
  );

  const importFailureText = useCallback(
    (reason: TrackImportError): string => {
      const map: Record<TrackImportError, LangKey> = {
        empty: 'sport.importFailEmpty',
        'too-big': 'sport.importFailBig',
        'unknown-format': 'sport.importFailFormat',
        malformed: 'sport.importFailFormat',
        'no-points': 'sport.importFailNoPoints',
        'too-few-points': 'sport.importFailFew'
      };
      return t(map[reason]);
    },
    [t]
  );

  /** 详情页：把文件轨迹挂到当前这条记录上 */
  const importTrackIntoDetail = useCallback(() => {
    if (!detail) return;
    readTrackFile((text, name) => {
      const parsed = parseTrackFile(text, name);
      if (!parsed.ok) {
        Taro.showToast({ title: importFailureText(parsed.reason), icon: 'none', duration: 2600 }).catch(
          () => undefined
        );
        return;
      }
      const next = attachTrack(detail, parsed.track, 'import');
      setRuns(saveRun(next));
      void syncNow(['sportRuns']);
      Taro.showToast({ title: t('sport.importDone'), icon: 'success' }).catch(() => undefined);
    });
  }, [detail, importFailureText, readTrackFile, t]);

  /** 补录页：从文件新建一条记录 */
  const importAsRecord = useCallback(() => {
    readTrackFile((text, name) => {
      const parsed = parseTrackFile(text, name);
      if (!parsed.ok) {
        Taro.showToast({ title: importFailureText(parsed.reason), icon: 'none', duration: 2600 }).catch(
          () => undefined
        );
        return;
      }
      const t0 = parsed.track.startedAt || new Date().setHours(12, 0, 0, 0);
      const type = parsed.track.type || manualType;
      const base = buildManualRun(
        `run_import_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        {
          dateIso: isoToday(),
          minutes: parsed.track.durationSec ? parsed.track.durationSec / 60 : Number(manualMin) || 0,
          km: null,
          type
        },
        Date.now()
      );
      if ('error' in base) {
        Taro.showToast({ title: t('sport.importFailShort'), icon: 'none', duration: 2600 }).catch(
          () => undefined
        );
        return;
      }
      const rec = attachTrack({ ...base.record, startedAt: t0 }, parsed.track, 'import');
      void ensureHealthConsent().then((ok) => {
        setHealthOk(ok);
        if (!ok) {
          Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
          return;
        }
        setRuns(saveRun(rec));
        void syncNow(['sportRuns']);
        setDetailId(rec.id);
        setView('detail');
        Taro.showToast({ title: t('sport.importDone'), icon: 'success' }).catch(() => undefined);
      });
    });
  }, [importFailureText, manualMin, manualType, readTrackFile, t]);

  /** 生成/重试 AI 意见（会员能力）。只在用户点按后调用，不自动烧额度。 */
  const generateAi = useCallback(() => {
    if (!detail || aiCap.state !== 'allowed') return;
    setAiPhase('loading');
    setAiReason(null);
    requestSportReview(detail, runs, Date.now())
      .then((res) => {
        if (res.ok) {
          setAiText(res.text);
          setAiPhase('done');
        } else {
          setAiReason(res.reason);
          setAiPhase('failed');
        }
      })
      .catch(() => {
        setAiReason('unavailable');
        setAiPhase('failed');
      });
  }, [aiCap.state, detail, runs]);

  /** 切到别的记录时清掉上一条的 AI 结果（否则会把 A 的意见显示在 B 上） */
  useEffect(() => {
    setAiPhase('idle');
    setAiText('');
    setAiReason(null);
  }, [detailId]);

  const handleBack = useCallback(() => {
    if (view !== 'home') {
      if (view === 'recording') {
        discard();
        return;
      }
      setView('home');
      return;
    }
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, [discard, view]);

  const pickGoal = useCallback(() => {
    const options = [10, 15, 20, 25, 30, 40, 50, 60, 80, 100];
    Taro.showActionSheet({ itemList: options.map((n) => `${n} km`) })
      .then((res) => {
        const km = options[res.tapIndex];
        if (!km) return;
        writeGoalKm(km);
        setGoalKm(km);
      })
      .catch(() => undefined);
  }, []);

  /** 撤回健康数据单独同意：停止记录 + 退出同步 + 删云端副本（本机记录保留） */
  const toggleHealthConsent = useCallback(() => {
    if (!healthOk) {
      // 未同意时点这行 = 主动去授权（与点「开始」时的弹窗是同一个闸门）
      void ensureHealthConsent().then((ok) => {
        if (ok) setHealthOk(true);
      });
      return;
    }
    void confirmWithdrawHealthConsent().then((result) => {
      if (result === 'cancelled') return;
      setHealthOk(false);
      // 三种结果都要明确告知（尤其是删除失败，不能让用户以为云端副本已经没了）
      // 小程序端没有 KV 同步层：purge 恒返回 'no-session'，不能沿用“未登录”的说法
      const msg =
        process.env.TARO_ENV === 'weapp'
          ? t('health.withdrawnWeapp')
          : result === 'deleted'
            ? t('health.withdrawnCloudDeleted')
            : result === 'failed'
              ? t('health.withdrawnPurgeFailed')
              : t('health.withdrawnLocalOnly');
      Taro.showToast({ title: msg, icon: 'none' }).catch(() => undefined);
    });
  }, [healthOk, t]);

  const deleteDetail = useCallback(() => {
    if (!detail) return;
    Taro.showModal({
      title: t('sport.delete'),
      content: t('sport.deleteConfirm'),
      confirmText: t('common.delete'),
      cancelText: t('common.cancel'),
      success: (res) => {
        if (!res.confirm) return;
        setRuns(removeRun(detail.id));
        // 缺陷 B3（含健康轨迹）：删掉最后一条运动记录后显式推空，避免换设备复活
        void syncNow(['sportRuns']);
        setDetailId('');
        setView('home');
      }
    }).catch(() => undefined);
  }, [detail, t]);

  // 「近 8 周 · 共 N 次」的 N 必须真的是近 8 周；以前用的是全历史 runs.length。
  const eightWeeksAgo = Date.now() - 56 * 24 * 60 * 60 * 1000;
  const recentRuns = runs.filter((r) => {
    // 不能叫 t：外层是 useT() 的翻译函数，同名会被 no-shadow 判红
    const startedAtMs = new Date(r.startedAt).getTime();
    return Number.isFinite(startedAtMs) && startedAtMs >= eightWeeksAgo;
  });

  /* ---------------- 渲染 ---------------- */

  const headerTitle =
    view === 'records' ? t('sport.records') : view === 'detail' ? t('sport.detail') : t('sport.title');

  // 最近一次该怎么念：距离未知时只能报时长，不能报「0.00 公里」
  // （把「没测到」说成「跑了 0 公里」，与详情页的「距离未记录」自相矛盾）。
  const lastSummary = summarizeLastRun(lastRun);
  const lastWhen = lastRun ? t(`sport.period.${dayPeriod(lastRun.startedAt)}`) : '';

  const subtitle =
    view === 'records'
      ? t('sport.recordsSummary', {
          n: recentRuns.length,
          km: formatKm(recentRuns.reduce((s, r) => s + r.distanceM, 0))
        })
      : view === 'detail'
        ? ''
        : lastSummary.kind === 'distance'
          ? t('sport.subLatest', { km: formatKm(lastSummary.distanceM), when: lastWhen })
          : lastSummary.kind === 'unknown'
            ? t('sport.subLatestUnknown', { dur: formatDuration(lastSummary.durationSec), when: lastWhen })
            : t('sport.subEmpty');

  const maxBarKm = Math.max(1, ...buckets.map((b) => b.km));
  const last7Buckets = buckets.slice(-7);
  // 配速曲线是逐点拼字符串 + encodeURIComponent，属于纯函数重活；按记录做缓存
  const detailPaceUrl = useMemo(
    () => (detail ? metricCurveSvgUrl(detail.samples, detail.type === 'ride' ? 'speed' : 'pace') : null),
    [detail]
  );
  /** 每公里分段：没有采样点（补录/只有计时）时为空数组，界面明说算不出 */
  const detailSplits = useMemo(
    () => (detail ? runSplits(detail.samples, detail.distanceM) : []),
    [detail]
  );
  /** 详情页主指标：跑步/健走=配速，骑行=速度 */
  const detailMetric = useMemo(() => (detail ? metricOf(detail) : null), [detail]);
  /** 记录列表里的「最近一次」指标 */
  const lastMetric = useMemo(() => (lastRun ? metricOf(lastRun) : null), [lastRun]);

  /**
   * 趋势文案。**「全部」不跨类型比**：把健走配速和跑步配速放进同一条趋势，
   * 会得出「比上次快 376 秒」这种把两种运动混为一谈的结论（实测踩到）。
   */
  const trendText = useMemo(() => {
    if (filterType === 'all') return t('sport.trendPickType');
    if (filterType === 'ride') {
      if (rideDelta === null) return t('sport.trendNotEnough');
      if (rideDelta > 0) return t('sport.trendSpeedFaster', { v: Math.abs(rideDelta).toFixed(1) });
      if (rideDelta < 0) return t('sport.trendSpeedSlower', { v: Math.abs(rideDelta).toFixed(1) });
      return t('sport.trendSame');
    }
    const d = paceDeltaSec(runs, filterType);
    if (d === null) return t('sport.trendNotEnough');
    if (d > 0) return t('sport.trendFaster', { sec: Math.abs(d) });
    if (d < 0) return t('sport.trendSlower', { sec: Math.abs(d) });
    return t('sport.trendSame');
  }, [filterType, rideDelta, runs, t]);

  return (
    <View className={classnames(styles.page, themeModeClass(resolved))} style={brandVars(theme, resolved)}>
      {view !== 'recording' ? (
        <View className={styles.backRow} {...pressableProps(t('sport.backBriefing'))} onClick={handleBack}>
          <Text className={styles.backIcon}>‹</Text>
          <Text className={styles.backText}>
            {view === 'home' ? t('sport.backBriefing') : t('sport.backSport')}
          </Text>
        </View>
      ) : null}

      {/* ================= 首页（p43） ================= */}
      {view === 'home' ? (
        <View>
          <Text className={styles.title}>{headerTitle}</Text>
          <Text className={styles.subtitle}>{subtitle}</Text>

          {/* 类型三选一：同构但指标不同（跑步/健走看配速，骑行看速度）。
              用已有令牌上色，不新增色值。 */}
          <View className={styles.typeRow} role='radiogroup' aria-label={t('sport.typeTitle')}>
            {SPORT_TYPES.map((ty) => (
              <View
                key={ty}
                className={
                  trackType === ty
                    ? `${styles.typeChip} ${styles.typeChipOn} ${typeChipClass(styles, ty)}`
                    : styles.typeChip
                }
                {...pressableProps(t(`sport.type.${ty}`))}
                aria-checked={trackType === ty}
                onClick={() => setTrackType(ty)}
              >
                <Text className={styles.typeChipText}>{t(`sport.type.${ty}`)}</Text>
              </View>
            ))}
          </View>

          <View
            className={styles.primaryBtn}
            {...pressableProps(t('sport.startType', { type: t(`sport.type.${trackType}`) }))}
            onClick={start}
          >
            <Text className={styles.primaryBtnText}>{t('sport.startType', { type: t(`sport.type.${trackType}`) })}</Text>
          </View>

          {/* 敏感个人信息的单独同意：已同意时可在此撤回；未同意时只作告知，
              真正征询发生在点「开始」时（ensureHealthConsent） */}
          <Text
            className={healthOk ? `${styles.healthRow} ${styles.healthRowOn}` : styles.healthRow}
            {...pressableProps(healthOk ? t('health.statusGranted') : t('health.statusPrompt'))}
            onClick={toggleHealthConsent}
          >
            {healthOk ? t('health.statusGranted') : t('health.statusPrompt')}
          </Text>

          {/* 本周运动：合计一行 + 分类型三行。分与合都来自 weeklyByType 的同一份数据。 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.weekKm')}</Text>
              <Text className={styles.cardHint}>
                {week.total.count > 0
                  ? t('sport.weekTimes', { km: week.total.km.toFixed(1), n: week.total.count })
                  : t('sport.weekEmpty')}
              </Text>
            </View>
            <View className={styles.weekBars}>
              {last7Buckets.map((b, i) => (
                <View
                  key={b.start}
                  className={styles.weekBarWrap}
                  style={{ height: `${Math.max(8, (b.km / maxBarKm) * 100)}%` }}
                >
                  <View
                    className={i === last7Buckets.length - 1 ? styles.weekBarActive : styles.weekBar}
                  />
                </View>
              ))}
            </View>
            {week.total.count > 0 ? (
              <View className={styles.typeStats}>
                {SPORT_TYPES.map((ty) => (
                  <View key={ty} className={styles.typeStatRow}>
                    <Text className={styles.typeStatName}>{t(`sport.type.${ty}`)}</Text>
                    <Text className={styles.typeStatValue}>
                      {week.byType[ty].count > 0
                        ? t('sport.typeStat', {
                            km: week.byType[ty].km.toFixed(1),
                            n: week.byType[ty].count
                          })
                        : t('sport.typeStatEmpty')}
                    </Text>
                  </View>
                ))}
                <View className={styles.typeStatRow}>
                  <Text className={styles.typeStatName}>{t('sport.streak')}</Text>
                  <Text className={styles.typeStatValue}>{t('sport.streakDays', { n: streak })}</Text>
                </View>
              </View>
            ) : null}
          </View>

          {/* 周目标 */}
          <View className={styles.card} {...pressableProps(t('sport.goal', { km: goalKm }))} onClick={pickGoal}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.goal', { km: goalKm })}</Text>
              <Text className={styles.cardAccent}>
                {advice.remainKm > 0
                  ? t('sport.goalRemain', { km: advice.remainKm.toFixed(1) })
                  : t('sport.goalDone')}
              </Text>
            </View>
            <View className={styles.progressTrack}>
              <View className={styles.progressFill} style={{ width: `${Math.round(advice.done * 100)}%` }} />
            </View>
            {/* 完成百分比并进这张卡：原先另有一张「今日建议」卡把同一组数字（剩余 + 百分比）
                又说了一遍，同一屏两个结论。合并后只留一处。 */}
            <Text className={styles.cardFoot}>
              {`${Math.round(advice.done * 100)}% · `}
              {t('sport.goalTap')}
            </Text>
          </View>

          {/* 最近一次 */}
          <View
            className={styles.card}
            {...pressableProps(t('sport.viewDetail'))}
            onClick={() => {
              if (!lastRun) return;
              setDetailId(lastRun.id);
              setView('detail');
            }}
          >
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>
                {lastRun
                  ? t('sport.latestType', {
                      type: t(`sport.type.${lastRun.type}`),
                      when: `${new Date(lastRun.startedAt).getMonth() + 1}/${new Date(lastRun.startedAt).getDate()} · ${t(`sport.period.${dayPeriod(lastRun.startedAt)}`)}`
                    })
                  : t('sport.latestEmpty')}
              </Text>
              {lastRun ? <Text className={styles.cardAccent}>{t('sport.viewDetail')}</Text> : null}
            </View>
            {lastRun ? (
              <Text className={styles.bigValue}>
                {lastRun.distanceKnown
                  ? `${formatKm(lastRun.distanceM)} km · ${
                      lastRun.type === 'ride'
                        ? t('sport.speedShort', { speed: formatSpeed(lastMetric?.value ?? null) })
                        : t('sport.paceShort', { pace: formatPace(lastMetric?.value ?? null) })
                    }`
                  : `${formatDuration(lastRun.durationSec)} · ${t('sport.distanceUnknown')}`}
              </Text>
            ) : null}
          </View>

          <View className={styles.linkRow}>
            <View className={styles.textBtn} {...pressableProps(t('sport.manualEntry'))} onClick={() => setView('manual')}>
              <Text className={styles.textBtnLabel}>{t('sport.manualEntry')}</Text>
            </View>
            {runs.length > 0 ? (
              <View className={styles.textBtn} {...pressableProps(t('sport.viewAll'))} onClick={() => setView('records')}>
                <Text className={styles.textBtnLabel}>{t('sport.viewAll')}</Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* ================= 记录中（p44） ================= */}
      {view === 'recording' ? (
        <View>
          <View className={styles.recTopBar}>
            <View className={styles.backRowInline} {...pressableProps(t('sport.discard'))} onClick={discard}>
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t('sport.discard')}</Text>
            </View>
            <Text className={geo === 'ok' ? styles.geoOk : styles.geoWarn}>
              {geo === 'ok'
                ? t('sport.geoOk')
                : geo === 'waiting'
                  ? t('sport.geoWaiting')
                  : geo === 'failed'
                    ? t(geoFailKey(geoReason))
                    : ''}
            </Text>
          </View>

          <View className={styles.darkCard}>
            <View className={styles.distRow}>
              <Text className={styles.distBig}>{formatKm(distanceM)}</Text>
              <Text className={styles.distUnit}>{t('sport.km')}</Text>
            </View>
            <View className={styles.darkDivider} />
            <View className={styles.darkStats}>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValue}>
                  {trackType === 'ride'
                    ? formatSpeed(speedKmh(distanceM, elapsed))
                    : formatPace(paceSecPerKm(distanceM, elapsed))}
                </Text>
                <Text className={styles.darkStatLabel}>
                  {trackType === 'ride' ? t('sport.curSpeed') : t('sport.curPace')}
                </Text>
              </View>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValue}>{formatDuration(elapsed)}</Text>
                <Text className={styles.darkStatLabel}>{t('sport.time')}</Text>
              </View>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValueDim}>—</Text>
                <Text className={styles.darkStatLabel}>{t('sport.noHr')}</Text>
              </View>
            </View>
          </View>

          {/* 记录中唯一会让距离**静默**消失的情况：锁屏/切后台（H5 会停掉采样）。
              常驻提示放在数字卡下面 —— 用户会看数字，顺手能看到这句。 */}
          <Text className={styles.foregroundHint}>{t('sport.foregroundHint')}</Text>

          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.route')}</Text>
              <Text className={styles.cardAccent}>{distanceM > 0 ? `${formatKm(distanceM)} km` : '—'}</Text>
            </View>
            <SportMap samples={samples} type={trackType} recording />
          </View>

          <View className={styles.recActions}>
            <View className={styles.pauseBtn} {...pressableProps(paused ? t('sport.resume') : t('sport.pause'))} onClick={togglePause}>
              <Text className={styles.pauseBtnText}>{paused ? t('sport.resume') : t('sport.pause')}</Text>
            </View>
            <View className={styles.finishBtn} {...pressableProps(t('sport.finish'))} onClick={finish}>
              <Text className={styles.finishBtnText}>{t('sport.finish')}</Text>
            </View>
          </View>
        </View>
      ) : null}

      {/* ================= 单次详情（p45） ================= */}
      {view === 'detail' && detail ? (
        <View>
          <Text className={styles.title}>{t('sport.detail')}</Text>
          <Text className={styles.subtitle}>
            {`${t(`sport.type.${detail.type}`)} · ${new Date(detail.startedAt).getMonth() + 1}/${new Date(detail.startedAt).getDate()} · ${t(`sport.period.${dayPeriod(detail.startedAt)}`)}`}
          </Text>

          <View className={styles.darkCard}>
            <View className={styles.distRow}>
              {/* 距离未知时显示「—」而不是 0.00：0.00 是「测到了 0 公里」，
                  「—」才是「没测到」—— 两者含义不同，混起来就是编数据。 */}
              <Text className={styles.distBig}>
                {detail.distanceKnown ? formatKm(detail.distanceM) : '—'}
              </Text>
              <Text className={styles.distUnit}>{detail.distanceKnown ? t('sport.km') : ''}</Text>
            </View>
            <View className={styles.darkDivider} />
            <View className={styles.darkStats}>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValue}>
                  {detail.type === 'ride'
                    ? formatSpeed(detailMetric?.value ?? null)
                    : formatPace(detailMetric?.value ?? null)}
                </Text>
                <Text className={styles.darkStatLabel}>
                  {detail.type === 'ride' ? t('sport.avgSpeed') : t('sport.avgPace')}
                </Text>
              </View>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValue}>{formatDuration(detail.durationSec)}</Text>
                <Text className={styles.darkStatLabel}>{t('sport.time')}</Text>
              </View>
              <View className={styles.darkStat}>
                {/* 健走看步数：只有真的记录过才显示数字，否则明说未记录（不估） */}
                {detailMetric?.steps !== null && detailMetric?.steps !== undefined ? (
                  <Text className={styles.darkStatValue}>{detailMetric.steps}</Text>
                ) : (
                  <Text className={styles.darkStatValueDim}>—</Text>
                )}
                <Text className={styles.darkStatLabel}>
                  {detail.type === 'walk' ? t('sport.steps') : t('sport.noHr')}
                </Text>
              </View>
            </View>
            {/* 步频只对健走有意义；没有步数就不出现这一行 */}
            {detail.type === 'walk' && detailMetric?.cadence !== null && detailMetric?.cadence !== undefined ? (
              <Text className={styles.darkFoot}>
                {t('sport.cadenceLine', { n: detailMetric.cadence })}
              </Text>
            ) : null}
          </View>

          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.route')}</Text>
              <Text className={styles.cardAccent}>{detail.distanceKnown ? `${formatKm(detail.distanceM)} km` : '—'}</Text>
            </View>
            <SportMap samples={detail.samples} type={detail.type} />
            {/* 轨迹来源如实标注：文件导入不是本机采集，手动补点更是两点直线 */}
            {detail.trackSource === 'import' ? (
              <Text className={styles.trackNote}>{t('sport.trackImported')}</Text>
            ) : detail.trackSource === 'manual' ? (
              <Text className={styles.trackNote}>{t('sport.trackManual')}</Text>
            ) : null}
            {countTrackPoints(detail.samples) < 2 ? (
              <View className={styles.importRow}>
                <View
                  className={styles.textBtn}
                  {...pressableProps(t('sport.importTrack'))}
                  onClick={importTrackIntoDetail}
                >
                  <Text className={styles.textBtnLabel}>{t('sport.importTrack')}</Text>
                </View>
                <Text className={styles.trackNote}>{t('sport.importHint')}</Text>
              </View>
            ) : null}
          </View>

          <View className={styles.card}>
            <Text className={styles.cardLabel}>
              {detail.type === 'ride' ? t('sport.speedCurve') : t('sport.paceCurve')}
            </Text>
            {detailPaceUrl ? (
              <View className={styles.curveBox}>
                <Image className={styles.curveImg} src={detailPaceUrl} mode='aspectFit' />
              </View>
            ) : (
              <Text className={styles.emptyHint}>{t('sport.curveEmpty')}</Text>
            )}
          </View>

          {/* 每公里分段：跑步的人真正用来判断「前快后慢还是匀速」的东西。
              只有拿到 GPS 采样才算；补录/只有计时的记录显示「算不出」，不按总时长平均编。 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>
                {detail.type === 'ride' ? t('sport.splitsSpeed') : t('sport.splits')}
              </Text>
              {detailSplits.length > 0 ? (
                <Text className={styles.cardAccent}>
                  {t('sport.splitsCount', { n: detailSplits.length })}
                </Text>
              ) : null}
            </View>
            {detailSplits.length > 0 ? (
              detailSplits.map((sp, i) => (
                <View key={`${i}-${sp.distanceM}`} className={styles.splitRow}>
                  <Text className={styles.splitKm}>
                    {sp.distanceM >= 950
                      ? `${i + 1} km`
                      : `${(sp.distanceM / 1000).toFixed(2)} km`}
                  </Text>
                  <Text className={styles.splitPace}>
                    {detail.type === 'ride'
                      ? `${formatSpeed(speedKmh(sp.distanceM, sp.sec))} km/h`
                      : formatPace(paceSecPerKm(sp.distanceM, sp.sec))}
                  </Text>
                </View>
              ))
            ) : (
              <Text className={styles.emptyHint}>{t('sport.splitsEmpty')}</Text>
            )}
          </View>

          {/* ===== AI 意见（会员能力） =====
              判定只走 useCapability（services/capabilities）：未知态 fail-closed；
              非会员这一格只有一句话，详情其余内容一条不少、不遮挡。 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.aiTitle')}</Text>
              {aiCap.state === 'allowed' && aiPhase === 'done' ? (
                <Text className={styles.aiBadge}>{t('sport.aiBadge')}</Text>
              ) : null}
            </View>
            {aiCap.state === 'allowed' ? (
              <View>
                {aiPhase === 'done' ? (
                  <View>
                    <Text className={styles.aiText}>{aiText}</Text>
                    <Text className={styles.aiLabel}>{t('sport.aiDisclaimer')}</Text>
                    <View className={styles.aiActions}>
                      <View className={styles.textBtn} {...pressableProps(t('sport.aiRegenerate'))} onClick={generateAi}>
                        <Text className={styles.textBtnLabel}>{t('sport.aiRegenerate')}</Text>
                      </View>
                    </View>
                  </View>
                ) : aiPhase === 'loading' ? (
                  <Text className={styles.emptyHint}>{t('sport.aiLoading')}</Text>
                ) : aiPhase === 'failed' ? (
                  <View>
                    <Text className={styles.emptyHint}>{aiFailureText(aiReason, t)}</Text>
                    <View className={styles.aiActions}>
                      <View className={styles.textBtn} {...pressableProps(t('sport.aiRetry'))} onClick={generateAi}>
                        <Text className={styles.textBtnLabel}>{t('sport.aiRetry')}</Text>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View>
                    <Text className={styles.emptyHint}>{t('sport.aiIntro')}</Text>
                    <View className={styles.aiActions}>
                      <View className={styles.textBtn} {...pressableProps(t('sport.aiGenerate'))} onClick={generateAi}>
                        <Text className={styles.textBtnLabel}>{t('sport.aiGenerate')}</Text>
                      </View>
                    </View>
                  </View>
                )}
              </View>
            ) : aiCap.state === 'denied' ? (
              // 非会员：一句话说明，不做促销、不遮挡其他内容
              <Text className={styles.emptyHint}>{t('sport.aiMemberOnly')}</Text>
            ) : aiCap.state === 'unknown' ? (
              <View>
                <Text className={styles.emptyHint}>{t('sport.aiUnknown')}</Text>
                <View className={styles.aiActions}>
                  <View className={styles.textBtn} {...pressableProps(t('sport.aiRetry'))} onClick={aiCap.retry}>
                    <Text className={styles.textBtnLabel}>{t('sport.aiRetry')}</Text>
                  </View>
                </View>
              </View>
            ) : (
              <Text className={styles.emptyHint}>{t('sport.aiChecking')}</Text>
            )}
          </View>

          <View className={styles.textBtn} {...pressableProps(t('sport.delete'))} onClick={deleteDetail}>
            <Text className={styles.textBtnDanger}>{t('sport.delete')}</Text>
          </View>
        </View>
      ) : null}

      {/* ================= 补录（跑步机 / 忘带手机 / 手表记录 / 文件导入） ================= */}
      {view === 'manual' ? (
        <View>
          <Text className={styles.title}>{t('sport.manualTitle')}</Text>
          <Text className={styles.subtitle}>{t('sport.manualNote')}</Text>

          <View className={styles.card}>
            <View className={styles.fieldRow}>
              <Text className={styles.cardLabel}>{t('sport.manualType')}</Text>
            </View>
            <View className={styles.typeRow}>
              {SPORT_TYPES.map((ty) => (
                <View
                  key={ty}
                  className={manualType === ty ? `${styles.typeChip} ${styles.typeChipOn}` : styles.typeChip}
                  {...pressableProps(t(`sport.type.${ty}`))}
                  onClick={() => setManualType(ty)}
                >
                  <Text className={styles.typeChipText}>{t(`sport.type.${ty}`)}</Text>
                </View>
              ))}
            </View>

            <View className={styles.fieldRow}>
              <Text className={styles.cardLabel}>{t('sport.manualDate')}</Text>
              <Picker
                mode='date'
                value={manualDate}
                end={isoToday()}
                onChange={(e) => setManualDate(String(e.detail.value))}
              >
                <View className={styles.dateBox}>
                  <Text className={styles.dateValue}>{manualDate}</Text>
                </View>
              </Picker>
            </View>

            <View className={styles.fieldRow}>
              <Text className={styles.cardLabel}>{t('sport.manualMinutes')}</Text>
              <Input
                className={styles.numInput}
                type='number'
                value={manualMin}
                placeholder='30'
                onInput={(e) => setManualMin(e.detail.value)}
              />
            </View>

            <View className={styles.fieldRow}>
              <Text className={styles.cardLabel}>{t('sport.manualKm')}</Text>
              <Input
                className={styles.numInput}
                type='digit'
                value={manualKm}
                placeholder='5.0'
                onInput={(e) => setManualKm(e.detail.value)}
              />
            </View>

            {/* 步数：只有健走会看；用户不数就留空，别导出时现编一个 */}
            {manualType === 'walk' ? (
              <View className={styles.fieldRow}>
                <Text className={styles.cardLabel}>{t('sport.manualSteps')}</Text>
                <Input
                  className={styles.numInput}
                  type='number'
                  value={manualSteps}
                  placeholder={t('sport.manualStepsPh')}
                  onInput={(e) => setManualSteps(e.detail.value)}
                />
              </View>
            ) : null}
          </View>

          {/* 手动补点：不依赖定位的最后一条路。只画两点直线，并显式标注 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.manualTrack')}</Text>
              <View
                className={styles.textBtn}
                {...pressableProps(manualTrackOpen ? t('sport.manualTrackHide') : t('sport.manualTrackShow'))}
                onClick={() => setManualTrackOpen(!manualTrackOpen)}
              >
                <Text className={styles.textBtnLabel}>
                  {manualTrackOpen ? t('sport.manualTrackHide') : t('sport.manualTrackShow')}
                </Text>
              </View>
            </View>
            {manualTrackOpen ? (
              <View>
                <Text className={styles.trackNote}>{t('sport.manualTrackHint')}</Text>
                <View className={styles.fieldRow}>
                  <Text className={styles.cardLabel}>{t('sport.manualStart')}</Text>
                  <Input
                    className={styles.coordInput}
                    type='digit'
                    value={manualStartLat}
                    placeholder={t('sport.lat')}
                    onInput={(e) => setManualStartLat(e.detail.value)}
                  />
                  <Input
                    className={styles.coordInput}
                    type='digit'
                    value={manualStartLng}
                    placeholder={t('sport.lng')}
                    onInput={(e) => setManualStartLng(e.detail.value)}
                  />
                </View>
                <View className={styles.fieldRow}>
                  <Text className={styles.cardLabel}>{t('sport.manualEnd')}</Text>
                  <Input
                    className={styles.coordInput}
                    type='digit'
                    value={manualEndLat}
                    placeholder={t('sport.lat')}
                    onInput={(e) => setManualEndLat(e.detail.value)}
                  />
                  <Input
                    className={styles.coordInput}
                    type='digit'
                    value={manualEndLng}
                    placeholder={t('sport.lng')}
                    onInput={(e) => setManualEndLng(e.detail.value)}
                  />
                </View>
              </View>
            ) : null}
          </View>

          <View className={styles.primaryBtn} {...pressableProps(t('sport.manualSave'))} onClick={saveManual}>
            <Text className={styles.primaryBtnText}>{t('sport.manualSave')}</Text>
          </View>

          {/* 文件导入：不依赖浏览器定位的**实测**轨迹来源（手表/码表导出的 GPX/TCX） */}
          <View className={styles.importRow}>
            <View className={styles.textBtn} {...pressableProps(t('sport.importRecord'))} onClick={importAsRecord}>
              <Text className={styles.textBtnLabel}>{t('sport.importRecord')}</Text>
            </View>
            <Text className={styles.trackNote}>{t('sport.importRecordHint')}</Text>
          </View>
        </View>
      ) : null}

      {/* ================= 记录列表（p46） ================= */}
      {view === 'records' ? (
        <View>
          <Text className={styles.title}>{headerTitle}</Text>
          <Text className={styles.subtitle}>{subtitle}</Text>

          {/* 分类型看 / 合计看：同一份数据、同一套统计口径 */}
          <View className={styles.typeRow}>
            <View
              className={filterType === 'all' ? `${styles.typeChip} ${styles.typeChipOn}` : styles.typeChip}
              {...pressableProps(t('sport.typeAll'))}
              onClick={() => setFilterType('all')}
            >
              <Text className={styles.typeChipText}>{t('sport.typeAll')}</Text>
            </View>
            {SPORT_TYPES.map((ty) => (
              <View
                key={ty}
                className={filterType === ty ? `${styles.typeChip} ${styles.typeChipOn}` : styles.typeChip}
                {...pressableProps(t(`sport.type.${ty}`))}
                onClick={() => setFilterType(ty)}
              >
                <Text className={styles.typeChipText}>{t(`sport.type.${ty}`)}</Text>
              </View>
            ))}
          </View>

          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.weekKm')}</Text>
              <Text className={styles.cardAccent}>
                {/* 分母固定为「近 8 周」：卡片标题就是近 8 周，按有效周数做分母
                    （只有 2 周有记录时会被算成 8 km/周）等于把空白周从统计里抹掉，
                    数字看着漂亮但不真。 */}
                {t('sport.avgPerWeek', {
                  km: (buckets.reduce((s, b) => s + b.km, 0) / Math.max(1, buckets.length)).toFixed(1)
                })}
              </Text>
            </View>
            <View className={styles.weekBars}>
              {buckets.map((b, i) => (
                <View
                  key={b.start}
                  className={styles.weekBarWrap}
                  style={{ height: `${Math.max(8, (b.km / maxBarKm) * 100)}%` }}
                >
                  <View className={i === buckets.length - 1 ? styles.weekBarActive : styles.weekBar} />
                </View>
              ))}
            </View>
            <View className={styles.cardRow}>
              <Text className={styles.cardFoot}>{t('sport.weeksAgo')}</Text>
              <Text className={styles.cardFoot}>
                {t('sport.thisWeek', {
                  km: (filterType === 'all' ? week.total : week.byType[filterType]).km.toFixed(1)
                })}
              </Text>
            </View>
          </View>

          {/* 趋势：按当前过滤的类型算。骑行看速度，其余看配速；「全部」不下结论 */}
          <View className={styles.darkTip}>
            <Text className={styles.darkTipLabel}>{t('sport.trend')}</Text>
            <Text className={styles.darkTipText}>{trendText}</Text>
          </View>

          <View className={styles.card}>
            {filteredRuns.length === 0 ? (
              <Text className={styles.emptyHint}>{t('sport.noRecords')}</Text>
            ) : (
              filteredRuns.map((r) => (
                <View
                  key={r.id}
                  className={styles.listRow}
                  {...pressableProps(`${formatKm(r.distanceM)} km · ${t('sport.viewDetail')}`)}
                  onClick={() => {
                    setDetailId(r.id);
                    setView('detail');
                  }}
                >
                  <View className={styles.listMain}>
                    <Text className={styles.listMeta}>
                      {`${t(`sport.type.${r.type}`)} · ${new Date(r.startedAt).getMonth() + 1}月${new Date(r.startedAt).getDate()}日 · ${t(`sport.period.${dayPeriod(r.startedAt)}`)}`}
                    </Text>
                    <Text className={styles.listTitle}>
                      {r.distanceKnown
                        ? `${formatKm(r.distanceM)} 公里 · ${formatDuration(r.durationSec)}`
                        : `${formatDuration(r.durationSec)} · ${t('sport.distanceUnknown')}`}
                    </Text>
                  </View>
                  <Text className={styles.listPace}>
                    {r.distanceKnown
                      ? r.type === 'ride'
                        ? `${formatSpeed(speedKmh(r.distanceM, r.durationSec))} km/h`
                        : formatPace(paceSecPerKm(r.distanceM, r.durationSec))
                      : '—'}
                  </Text>
                </View>
              ))
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}
