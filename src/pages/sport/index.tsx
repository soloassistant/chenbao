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
import { View, Text, Input, Picker } from '@tarojs/components';
import Taro, { useDidShow } from '@tarojs/taro';
import { useT } from '@/store/language';
import SafeImage from '@/components/SafeImage';
import { pressableProps } from '@/utils/a11y';
import { brandVars, useThemeStore, useThemeMode, themeModeClass } from '@/store/theme';
import {
  DEFAULT_GOAL_KM,
  buildManualRun,
  buildRunRecord,
  dayPeriod,
  formatDuration,
  formatKm,
  formatPace,
  haversineM,
  activeElapsedSec,
  paceDeltaSec,
  paceSecPerKm,
  readActiveRun,
  readGoalKm,
  readRuns,
  clearActiveRun,
  runSplits,
  removeRun,
  saveRun,
  shouldSample,
  summarizeLastRun,
  weekAdvice,
  weekBuckets,
  weeklyStat,
  writeActiveRun,
  writeGoalKm
} from '@/data/sport';
import type { ActiveRun, RunRecord, RunSample } from '@/data/sport';
import { syncNow } from '@/services/cloudSync';
import {
  confirmWithdrawHealthConsent,
  ensureHealthConsent,
  hasHealthConsent
} from '@/services/healthConsent';
import styles from './index.module.scss';

type ViewName = 'home' | 'recording' | 'detail' | 'records' | 'manual';

/**
 * 2026-12-07 A2：保存提示必须跨页面存活。
 * Taro 的 toast 挂在当前页 React 树上，浏览器返回到上一页时会被一起卸载 ——
 * 用户明明保存了，却什么提示都没看到。H5 用挂在 body 上的轻量提示（不随路由卸载），
 * 小程序端没有 DOM，仍走 Taro.showToast。
 */
function showSaveNotice(message: string): void {
  if (process.env.TARO_ENV === 'h5' && typeof document !== 'undefined') {
    const el = document.createElement('div');
    el.textContent = message;
    el.setAttribute('role', 'status');
    el.style.cssText =
      'position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:99999;' +
      'background:rgba(17,17,17,.82);color:#fff;padding:10px 16px;border-radius:8px;' +
      'font-size:14px;line-height:1.4;max-width:80vw;text-align:center;pointer-events:none;';
    document.body.appendChild(el);
    setTimeout(() => {
      try {
        el.remove();
      } catch {
        /* 已移除 */
      }
    }, 2800);
    return;
  }
  Taro.showToast({ title: message, icon: 'success' }).catch(() => undefined);
}

/** 今天（本地时区）的 'YYYY-MM-DD'：Picker mode='date' 只认这个格式 */
function isoToday(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}
type GeoState = 'idle' | 'waiting' | 'ok' | 'denied' | 'unsupported';

/** 坐标采样点 → 地图轨迹 SVG（用 data-url 贴进 Image：小程序端也认，不用 canvas）。
 *  归一化时留 12% 内边距，避免线贴边被裁。 */
function routeSvgUrl(samples: RunSample[]): string | null {
  const pts = samples.filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number');
  if (pts.length < 2) return null;
  const lats = pts.map((s) => s.lat as number);
  const lngs = pts.map((s) => s.lng as number);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  const spanLat = maxLat - minLat || 1e-6;
  const spanLng = maxLng - minLng || 1e-6;
  // 保持长宽比例，避免把一条直线拉成方块
  const W = 320, H = 160, PAD = 20;
  const scale = Math.min((W - PAD * 2) / spanLng, (H - PAD * 2) / spanLat);
  const cx = (W - spanLng * scale) / 2;
  const cy = (H - spanLat * scale) / 2;
  const xy = pts.map((s) => {
    const x = cx + ((s.lng as number) - minLng) * scale;
    const y = H - (cy + ((s.lat as number) - minLat) * scale);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const first = xy[0].split(',');
  const last = xy[xy.length - 1].split(',');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="none"/>
<polyline points="${xy.join(' ')}" fill="none" stroke="#ff7a45" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<circle cx="${first[0]}" cy="${first[1]}" r="4" fill="#ff7a45"/>
<circle cx="${last[0]}" cy="${last[1]}" r="5" fill="#fff" stroke="#ff7a45" stroke-width="3"/>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** 配速曲线：按样本点算分段配速（不画没数据的部分）。样本不足 3 个返回 null。 */
function paceCurveSvgUrl(samples: RunSample[]): string | null {
  if (samples.length < 3) return null;
  const paces: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const dd = samples[i].d - samples[i - 1].d;
    const dt = samples[i].t - samples[i - 1].t;
    if (dd <= 0 || dt <= 0) continue;
    const p = paceSecPerKm(dd, dt);
    if (p !== null) paces.push(p);
  }
  if (paces.length < 3) return null;
  // 配速是"越小越快"，画图时把快的放上面 → y 与配速反比
  const min = Math.min(...paces), max = Math.max(...paces);
  const span = max - min || 1;
  const W = 320, H = 120, PAD = 12;
  const step = (W - PAD * 2) / (paces.length - 1);
  const pts = paces.map((p, i) => {
    const x = PAD + i * step;
    const y = PAD + ((p - min) / span) * (H - PAD * 2);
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

  // 记录中的状态（不写进 state 的部分放 ref：watchPosition 回调里要读到最新值，
  // 而 setState 是异步的 —— 用 state 会把同一秒内的两个点都算成"起点"）
  const [recording, setRecording] = useState(false);
  const [paused, setPaused] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [distanceM, setDistanceM] = useState(0);
  const [geo, setGeo] = useState<GeoState>('idle');
  const [samples, setSamples] = useState<RunSample[]>([]);

  const startedAtRef = useRef(0);
  const pausedAtRef = useRef(0);
  const pausedTotalRef = useRef(0);
  const lastPosRef = useRef<{ lat: number; lng: number } | null>(null);
  const distRef = useRef(0);
  const samplesRef = useRef<RunSample[]>([]);
  const watchIdRef = useRef<number | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 是否曾经拿到过一个**有效**定位点（accuracy ≤ 50 米）。
   *  为什么不看 `geo` state：定位中途出错时 error 回调会把 geo 改成 'denied'，
   *  但此前已经采到的点是真的 —— 距离可信度不能因为一次报错就翻脸。
   *  用 ref 而不是 state：卸载清理里读不到新 state。 */
  const geoOkRef = useRef(false);
  /** 是否处于"记录中且尚未收尾"的状态。用 ref 而不是 state：卸载清理里读不到新 state。
   *  作用：用户按浏览器返回/左栏切走时，把已经跑出来的这段**存下来**而不是静默丢弃。 */
  const activeRef = useRef(false);
  /** 2026-12-07 A2：进行中的记录草稿（刷新后恢复 / 首页常驻提示） */
  const [activeDraft, setActiveDraft] = useState<ActiveRun | null>(null);
  const [activeSaving, setActiveSaving] = useState(false);
  const activeSavingRef = useRef(false);
  const storageWarnedRef = useRef(false);
  /** 最新收尾函数的 ref：卸载清理读不到本次渲染的 useCallback */
  const finalizeRef = useRef<() => RunRecord | null>(() => null);
  const persistRef = useRef<() => boolean>(() => false);
  const commitRef = useRef<(notify: boolean) => 'saved' | 'tooShort' | 'failed' | 'busy' | 'noConsent'>(
    () => 'busy'
  );
  /** 卸载残段保存成功时也要提示（浏览器返回可能不触发 popstate，只在卸载里保存） */
  const notifySavedRef = useRef<(durationSec: number) => void>(() => undefined);
  notifySavedRef.current = (durationSec: number) => {
    showSaveNotice(t('sport.savedToast', { dur: formatDuration(durationSec) }));
  };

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
      if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      // 没点「结束」就离开页面（浏览器返回、左栏切走、刷新前）：
      // 与显式结束走**同一个** finalizeRef（buildRunRecord 的唯一调用点），
      // 保存成功才清掉进行中草稿；写盘失败则把草稿留在本机，下次进来还能恢复。
      if (activeRef.current) {
        const rec = finalizeRef.current();
        if (!rec) {
          // 不足 30 秒不落正式记录，但**保留进行中草稿**供下次恢复；
          // 这里清掉就等于用户刷新一下短跑记录就没了。
          persistRef.current();
          return;
        }
        if (!hasHealthConsent()) {
          activeRef.current = false;
          return;
        }
        const saved = saveRun(rec);
        if (saved.ok) {
          clearActiveRun();
          activeRef.current = false;
          // 浏览器返回可能绕过 popstate，只在卸载清理里落库；这里同样给「已保存」提示
          notifySavedRef.current(rec.durationSec);
        } else {
          persistRef.current();
        }
      }
    },
    []
  );

  const week = useMemo(() => weeklyStat(runs, now), [runs, now]);
  const advice = useMemo(() => weekAdvice(week.km, goalKm), [week.km, goalKm]);
  const buckets = useMemo(() => weekBuckets(runs, now, 8), [runs, now]);
  const delta = useMemo(() => paceDeltaSec(runs), [runs]);
  const lastRun = runs[0];
  const detail = runs.find((r) => r.id === detailId) || null;

  /* ---------------- 记录控制 ---------------- */

  const stopWatch = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
  }, []);

  const stopTick = useCallback(() => {
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }, []);

  /** 把「进行中草稿」落盘。失败只在第一次提示，避免每 5 秒弹一次。
   *  会员接入点（待《晨报功能与会员关联核查》结论）：若「未结束记录恢复」归入会员能力，
   *  在这里调用统一判定入口并按规范拦下+提示；本轮不假定、不自行造判定层。 */
  const persistActive = useCallback((): boolean => {
    if (!activeRef.current) return true;
    const ok = writeActiveRun({
      startedAt: startedAtRef.current,
      pausedAt: pausedAtRef.current,
      pausedTotalMs: pausedTotalRef.current,
      distanceM: distRef.current,
      geoOk: geoOkRef.current,
      samples: samplesRef.current,
      updatedAt: Date.now()
    });
    if (!ok && !storageWarnedRef.current) {
      storageWarnedRef.current = true;
      Taro.showToast({ title: t('sport.storageFailed'), icon: 'none', duration: 3000 }).catch(
        () => undefined
      );
    }
    return ok;
  }, [t]);
  persistRef.current = persistActive;

  const startWatch = useCallback(() => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeo('unsupported');
      return;
    }
    setGeo('waiting');
    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        if (pausedAtRef.current !== 0) return; // 暂停期间的点不计入
        const cur = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        // 精度差于 50 米直接丢弃：城市里这种点会让里程凭空多出几百米
        if (typeof pos.coords.accuracy === 'number' && pos.coords.accuracy > 50) return;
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
      () => setGeo('denied'),
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 }
    );
  }, []);

  const runTick = useCallback(() => {
    stopTick();
    tickRef.current = setInterval(() => {
      // SP-01：暂停期间计时表必须停走（把「当前这段暂停」也扣掉）
      setElapsed(activeElapsedSec(startedAtRef.current, Date.now(), pausedTotalRef.current, pausedAtRef.current));
    }, 500);
  }, [stopTick]);

  /** 从一份进行中草稿恢复：继续计时 + 采样，界面回到「记录中」。 */
  const beginRecording = useCallback(
    (draft: ActiveRun) => {
      // 撤回同意后不得恢复采集（草稿仍在，但继续跑就是不合法采集）
      if (!hasHealthConsent()) {
        setHealthOk(false);
        Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
        return;
      }
      stopTick();
      stopWatch();
      startedAtRef.current = draft.startedAt;
      pausedAtRef.current = draft.pausedAt;
      pausedTotalRef.current = draft.pausedTotalMs;
      distRef.current = draft.distanceM;
      geoOkRef.current = draft.geoOk;
      samplesRef.current = draft.samples;
      const last = draft.samples[draft.samples.length - 1];
      lastPosRef.current =
        last && typeof last.lat === 'number' && typeof last.lng === 'number'
          ? { lat: last.lat, lng: last.lng }
          : null;
      activeRef.current = true;
      setSamples(draft.samples);
      setDistanceM(draft.distanceM);
      setPaused(draft.pausedAt !== 0);
      setElapsed(activeElapsedSec(draft.startedAt, Date.now(), draft.pausedTotalMs, draft.pausedAt));
      setRecording(true);
      setActiveDraft(null);
      setView('recording');
      runTick();
      startWatch();
      persistActive();
    },
    [persistActive, runTick, startWatch, stopTick, stopWatch, t]
  );

  const start = useCallback(async () => {
    // 敏感个人信息的单独同意闸门：未同意不开始（不能先采集后补同意）
    const consented = await ensureHealthConsent();
    setHealthOk(consented);
    if (!consented) {
      Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
      return;
    }
    const startedAt = Date.now();
    startedAtRef.current = startedAt;
    pausedTotalRef.current = 0;
    pausedAtRef.current = 0;
    lastPosRef.current = null;
    distRef.current = 0;
    samplesRef.current = [];
    geoOkRef.current = false;
    setSamples([]);
    setElapsed(0);
    setDistanceM(0);
    setPaused(false);
    setActiveDraft(null);
    beginRecording({
      startedAt,
      pausedAt: 0,
      pausedTotalMs: 0,
      distanceM: 0,
      geoOk: false,
      samples: [],
      updatedAt: Date.now()
    });
  }, [beginRecording, t]);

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
    // 暂停状态立刻落盘：刷新后要恢复成「暂停中」而不是继续计时
    persistActive();
  }, [paused, persistActive, recording]);

  /** buildRunRecord 的唯一调用点：显式结束、返回、卸载残段、恢复后保存全走这里。 */
  const buildRecordFrom = useCallback(
    (draft: ActiveRun, endedAt: number): RunRecord | null =>
      buildRunRecord(`run_${draft.startedAt}_${Math.random().toString(36).slice(2, 8)}`, {
        startedAt: draft.startedAt,
        endedAt,
        pausedTotalMs: draft.pausedTotalMs,
        pausedAt: draft.pausedAt,
        distanceM: draft.distanceM,
        geoOk: draft.geoOk,
        samples: draft.samples
      }),
    []
  );

  const finalizeRecord = useCallback((): RunRecord | null => {
    if (!activeRef.current) return null;
    return buildRecordFrom(
      {
        startedAt: startedAtRef.current,
        pausedAt: pausedAtRef.current,
        pausedTotalMs: pausedTotalRef.current,
        distanceM: distRef.current,
        geoOk: geoOkRef.current,
        samples: samplesRef.current,
        updatedAt: Date.now()
      },
      Date.now()
    );
  }, [buildRecordFrom]);
  finalizeRef.current = finalizeRecord;

  const stopRecordingState = useCallback(() => {
    stopTick();
    stopWatch();
    activeRef.current = false;
    setRecording(false);
    setPaused(false);
    pausedAtRef.current = 0;
  }, [stopTick, stopWatch]);

  /**
   * 收尾并落库。返回结果让调用方决定「是否真的离开」：
   *   saved / tooShort / noConsent ⇒ 可以走；failed ⇒ 必须留在本页重试。
   * 保存失败时**不清进行中草稿**，并保留当前 state —— 用户还有机会重试。
   */
  const commitActive = useCallback(
    (notify: boolean): 'saved' | 'tooShort' | 'failed' | 'busy' | 'noConsent' => {
      if (activeSavingRef.current) return 'busy';
      activeSavingRef.current = true;
      setActiveSaving(true);
      try {
        const rec = finalizeRecord();
        if (!rec) {
          clearActiveRun();
          stopRecordingState();
          setView('home');
          if (notify) Taro.showToast({ title: t('sport.tooShort'), icon: 'none' }).catch(() => undefined);
          return 'tooShort';
        }
        if (!hasHealthConsent()) {
          setHealthOk(false);
          stopRecordingState();
          setView('home');
          if (notify) Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
          return 'noConsent';
        }
        const saved = saveRun(rec);
        if (!saved.ok) {
          // 写盘失败：先保证进行中草稿是最新的，别让用户以为存上了
          persistActive();
          if (notify) {
            Taro.showToast({ title: t('sport.saveFailedKeep'), icon: 'none', duration: 3500 }).catch(
              () => undefined
            );
          }
          return 'failed';
        }
        clearActiveRun();
        stopRecordingState();
        setRuns(saved.runs);
        setDetailId(rec.id);
        setActiveDraft(null);
        setView('detail');
        if (notify) {
          showSaveNotice(t('sport.savedToast', { dur: formatDuration(rec.durationSec) }));
        }
        return 'saved';
      } finally {
        activeSavingRef.current = false;
        setActiveSaving(false);
      }
    },
    [finalizeRecord, persistActive, stopRecordingState, t]
  );
  commitRef.current = commitActive;

  const finish = useCallback(() => {
    const result = commitActive(true);
    if (result === 'tooShort' || result === 'noConsent') setView('home');
    // failed：留在记录中页，按钮可再点一次重试
  }, [commitActive]);

  const discard = useCallback(() => {
    Taro.showModal({
      title: t('sport.discard'),
      content: t('sport.discardConfirm'),
      confirmText: t('sport.discard'),
      cancelText: t('common.cancel'),
      success: (res) => {
        if (!res.confirm) return;
        clearActiveRun();
        activeRef.current = false;
        stopTick();
        stopWatch();
        setRecording(false);
        setPaused(false);
        pausedAtRef.current = 0;
        setActiveDraft(null);
        setView('home');
      }
    }).catch(() => undefined);
  }, [stopTick, stopWatch, t]);

  /** 保存「上次没结束」的那条草稿（此时并不在 recording 状态，refs 不可用） */
  const saveFoundActive = useCallback(
    (draft: ActiveRun) => {
      const rec = buildRecordFrom(draft, Date.now());
      if (!rec) {
        clearActiveRun();
        setActiveDraft(null);
        Taro.showToast({ title: t('sport.tooShort'), icon: 'none' }).catch(() => undefined);
        return;
      }
      if (!hasHealthConsent()) {
        setActiveDraft(null);
        Taro.showToast({ title: t('health.consentDenied'), icon: 'none' }).catch(() => undefined);
        return;
      }
      const saved = saveRun(rec);
      if (!saved.ok) {
        Taro.showToast({ title: t('sport.saveFailedKeep'), icon: 'none', duration: 3500 }).catch(
          () => undefined
        );
        return;
      }
      clearActiveRun();
      setRuns(saved.runs);
      setActiveDraft(null);
      setDetailId(rec.id);
      setView('detail');
      showSaveNotice(t('sport.savedToast', { dur: formatDuration(rec.durationSec) }));
    },
    [buildRecordFrom, t]
  );

  const discardFoundActive = useCallback(
    (draft: ActiveRun) => {
      Taro.showModal({
        title: t('sport.discardLast'),
        content: t('sport.discardConfirm'),
        confirmText: t('sport.discard'),
        cancelText: t('common.cancel'),
        success: (res) => {
          if (!res.confirm) return;
          // 只删进行中草稿；已经落库的正式记录一条不动
          if (activeDraft && activeDraft.startedAt === draft.startedAt) clearActiveRun();
          setActiveDraft(null);
        }
      }).catch(() => undefined);
    },
    [activeDraft, t]
  );

  /** 进页面发现未结束记录：继续 / 保存 / 丢弃，取消则保留在首页横幅，不替用户决定 */
  const promptFoundActive = useCallback(
    (draft: ActiveRun) => {
      Taro.showActionSheet({
        itemList: [t('sport.continueLast'), t('sport.saveAndFinish'), t('sport.discardLast')]
      })
        .then((res) => {
          if (res.tapIndex === 0) beginRecording(draft);
          else if (res.tapIndex === 1) saveFoundActive(draft);
          else if (res.tapIndex === 2) discardFoundActive(draft);
        })
        .catch(() => {
          /* 用户取消：草稿继续留在本机，首页横幅可再次选择 */
        });
    },
    [beginRecording, discardFoundActive, saveFoundActive, t]
  );

  const leavePage = useCallback(() => {
    const pages = Taro.getCurrentPages();
    if (pages.length > 1) {
      Taro.navigateBack().catch(() => Taro.reLaunch({ url: '/pages/briefing/index' }));
      return;
    }
    Taro.reLaunch({ url: '/pages/briefing/index' });
  }, []);

  /** 站内返回：与浏览器 popstate 走同一分支 —— 能存就存，存不下就不走。 */
  const saveAndLeave = useCallback(() => {
    const result = commitActive(true);
    if (result === 'saved' || result === 'tooShort' || result === 'noConsent') leavePage();
  }, [commitActive, leavePage]);

  /** 进页面：读进行中草稿；有就让用户选继续 / 保存 / 丢弃（取消则保留横幅）
   *  会员接入点（待核查结论）：若恢复能力需会员，在 promptFoundActive 前走统一判定入口。 */
  const promptedActiveRef = useRef(false);
  useEffect(() => {
    const draft = readActiveRun();
    if (!draft) return;
    setActiveDraft(draft);
    if (!promptedActiveRef.current) {
      promptedActiveRef.current = true;
      promptFoundActive(draft);
    }
    // 只在挂载时读一次：后续进入 recording 由 beginRecording 接管
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 记录中每 5 秒落一次盘；切后台/关页面前再补一次（浏览器会节流定时器） */
  useEffect(() => {
    if (!recording) return undefined;
    const timer = setInterval(() => persistActive(), 5000);
    const flush = () => {
      if (typeof document !== 'undefined' && document.hidden) persistActive();
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', flush);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', flush);
    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', flush);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', flush);
    };
  }, [persistActive, recording]);

  /**
   * 浏览器返回 = 保存并提示（与站内返回同一分支）。
   * H5 的 popstate 无法取消，所以这里同步落盘；失败时草稿仍在，下次进入会提示恢复。
   */
  useEffect(() => {
    if (!recording || typeof window === 'undefined') return undefined;
    const onPopState = () => {
      if (!activeRef.current) return;
      commitRef.current(true);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [recording]);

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
    const res = buildManualRun(
      `run_manual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      {
        dateIso: manualDate,
        minutes: Number(manualMin),
        km: kmRaw === '' ? null : Number(kmRaw)
      },
      Date.now()
    );
    if ('error' in res) {
      const key =
        res.error === 'tooShort'
          ? 'sport.manualErrTime'
          : res.error === 'badDistance'
            ? 'sport.manualErrKm'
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
      const saved = saveRun(res.record);
      if (!saved.ok) {
        Taro.showToast({ title: t('sport.saveFailedKeep'), icon: 'none', duration: 3500 }).catch(
          () => undefined
        );
        return;
      }
      setRuns(saved.runs);
      // 与其他写入口一致：落库后显式推一次，否则换设备看不到这条补录
      void syncNow(['sportRuns']);
      setManualMin('');
      setManualKm('');
      setManualDate(isoToday()); // 日期也回今天：否则下一次补录会静默沿用上次选的日期
      setView('home');
      Taro.showToast({ title: t('sport.manualDone'), icon: 'success' }).catch(() => undefined);
    });
  }, [manualDate, manualKm, manualMin, t]);

  const handleBack = useCallback(() => {
    if (view !== 'home') {
      if (view === 'recording') {
        // 2026-12-07 A2：站内返回与浏览器返回同一语义 —— 先保存，存不下就不走。
        saveAndLeave();
        return;
      }
      setView('home');
      return;
    }
    leavePage();
  }, [leavePage, saveAndLeave, view]);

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
  // 轨迹/配速 SVG 逐点拼字符串 + 整串 encodeURIComponent，属于纯函数的重活。
  // 记录中每 500ms 定时器重渲染一次；不起缓存的话每次渲染都会重算两遍。
  const recordingRouteUrl = useMemo(() => routeSvgUrl(samples), [samples]);
  const detailRouteUrl = useMemo(() => (detail ? routeSvgUrl(detail.samples) : null), [detail]);
  const detailPaceUrl = useMemo(() => (detail ? paceCurveSvgUrl(detail.samples) : null), [detail]);
  /** 每公里分段：没有采样点（补录/只有计时）时为空数组，界面明说算不出 */
  const detailSplits = useMemo(
    () => (detail ? runSplits(detail.samples, detail.distanceM) : []),
    [detail]
  );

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

          <View className={styles.primaryBtn} {...pressableProps(t('sport.start'))} onClick={start}>
            <Text className={styles.primaryBtnText}>{t('sport.start')}</Text>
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

          {/* 2026-12-07 A2：首页常驻「未结束记录」入口；取消行动面板后仍能从这里继续/保存/丢弃 */}
          {activeDraft ? (
            <View className={styles.card}>
              <View className={styles.cardRow}>
                <Text className={styles.cardLabel}>
                  {t('sport.activeBanner', {
                    dur: formatDuration(
                      activeElapsedSec(activeDraft.startedAt, Date.now(), activeDraft.pausedTotalMs, activeDraft.pausedAt)
                    )
                  })}
                </Text>
              </View>
              <View className={styles.linkRow}>
                <View
                  className={styles.textBtn}
                  {...pressableProps(t('sport.continueLast'))}
                  onClick={() => beginRecording(readActiveRun() || activeDraft)}
                >
                  <Text className={styles.textBtnLabel}>{t('sport.continueLast')}</Text>
                </View>
                <View
                  className={styles.textBtn}
                  {...pressableProps(t('sport.saveAndFinish'))}
                  onClick={() => saveFoundActive(activeDraft)}
                >
                  <Text className={styles.textBtnLabel}>{t('sport.saveAndFinish')}</Text>
                </View>
                <View
                  className={styles.textBtn}
                  {...pressableProps(t('sport.discardLast'))}
                  onClick={() => discardFoundActive(activeDraft)}
                >
                  <Text className={styles.textBtnLabel}>{t('sport.discardLast')}</Text>
                </View>
              </View>
            </View>
          ) : null}

          {/* 本周跑量 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.weekKm')}</Text>
              <Text className={styles.cardHint}>
                {week.count > 0 ? t('sport.weekTimes', { km: week.km.toFixed(1), n: week.count }) : t('sport.weekEmpty')}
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
                  ? t('sport.latest', { when: `${new Date(lastRun.startedAt).getMonth() + 1}/${new Date(lastRun.startedAt).getDate()} · ${t(`sport.period.${dayPeriod(lastRun.startedAt)}`)}` })
                  : t('sport.latestEmpty')}
              </Text>
              {lastRun ? <Text className={styles.cardAccent}>{t('sport.viewDetail')}</Text> : null}
            </View>
            {lastRun ? (
              <Text className={styles.bigValue}>
                {lastRun.distanceKnown
                  ? `${formatKm(lastRun.distanceM)} km · ${t('sport.paceShort', { pace: formatPace(paceSecPerKm(lastRun.distanceM, lastRun.durationSec)) })}`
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
            <View
              className={styles.backRowInline}
              {...pressableProps(t('sport.saveAndBack'))}
              onClick={saveAndLeave}
            >
              <Text className={styles.backIcon}>‹</Text>
              <Text className={styles.backText}>{t('sport.saveAndBack')}</Text>
            </View>
            <Text className={geo === 'ok' ? styles.geoOk : styles.geoWarn}>
              {geo === 'ok'
                ? t('sport.geoOk')
                : geo === 'waiting'
                  ? t('sport.geoWaiting')
                  : geo === 'denied'
                    ? t('sport.geoDenied')
                    : geo === 'unsupported'
                      ? t('sport.geoUnsupported')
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
                <Text className={styles.darkStatValue}>{formatPace(paceSecPerKm(distanceM, elapsed))}</Text>
                <Text className={styles.darkStatLabel}>{t('sport.curPace')}</Text>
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
            {recordingRouteUrl ? (
              <View className={styles.mapBox}>
                {/* ★ 2026-11-29：裸 `<Image>` → SafeImage（自带 onError→同尺寸占位 / alt / decoding）。
                    改前加载失败是浏览器破图图标，路线图区直接空一块。 */}
                <SafeImage
                  className={styles.mapImg}
                  src={recordingRouteUrl}
                  mode='aspectFit'
                  alt={t('sport.route')}
                />
              </View>
            ) : (
              <Text className={styles.emptyHint}>{t('sport.routeEmpty')}</Text>
            )}
          </View>

          <View className={styles.recActions}>
            <View className={styles.pauseBtn} {...pressableProps(paused ? t('sport.resume') : t('sport.pause'))} onClick={togglePause}>
              <Text className={styles.pauseBtnText}>{paused ? t('sport.resume') : t('sport.pause')}</Text>
            </View>
            <View
              className={styles.finishBtn}
              style={activeSaving ? { opacity: 0.6 } : undefined}
              {...pressableProps(activeSaving ? t('common.saving') : t('sport.finish'))}
              onClick={activeSaving ? undefined : finish}
            >
              <Text className={styles.finishBtnText}>{activeSaving ? t('common.saving') : t('sport.finish')}</Text>
            </View>
          </View>
          {/* 丢弃必须与「保存并返回」分开，不能把返回做成破坏性动作 */}
          <View className={styles.textBtn} {...pressableProps(t('sport.discardCurrent'))} onClick={discard}>
            <Text className={styles.textBtnDanger}>{t('sport.discardCurrent')}</Text>
          </View>
        </View>
      ) : null}

      {/* ================= 单次详情（p45） ================= */}
      {view === 'detail' && detail ? (
        <View>
          <Text className={styles.title}>{t('sport.detail')}</Text>
          <Text className={styles.subtitle}>
            {`${new Date(detail.startedAt).getMonth() + 1}/${new Date(detail.startedAt).getDate()} · ${t(`sport.period.${dayPeriod(detail.startedAt)}`)}`}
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
                  {formatPace(paceSecPerKm(detail.distanceM, detail.durationSec))}
                </Text>
                <Text className={styles.darkStatLabel}>{t('sport.avgPace')}</Text>
              </View>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValue}>{formatDuration(detail.durationSec)}</Text>
                <Text className={styles.darkStatLabel}>{t('sport.time')}</Text>
              </View>
              <View className={styles.darkStat}>
                <Text className={styles.darkStatValueDim}>—</Text>
                <Text className={styles.darkStatLabel}>{t('sport.noHr')}</Text>
              </View>
            </View>
          </View>

          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.route')}</Text>
              <Text className={styles.cardAccent}>{detail.distanceKnown ? `${formatKm(detail.distanceM)} km` : '—'}</Text>
            </View>
            {detailRouteUrl ? (
              <View className={styles.mapBox}>
                {/* ★ 2026-11-29：裸 `<Image>` → SafeImage（失败时给同尺寸占位而不是破图） */}
                <SafeImage
                  className={styles.mapImg}
                  src={detailRouteUrl}
                  mode='aspectFit'
                  alt={t('sport.route')}
                />
              </View>
            ) : (
              <Text className={styles.emptyHint}>{t('sport.routeEmpty')}</Text>
            )}
          </View>

          <View className={styles.card}>
            <Text className={styles.cardLabel}>{t('sport.paceCurve')}</Text>
            {detailPaceUrl ? (
              <View className={styles.curveBox}>
                {/* ★ 2026-11-29：裸 `<Image>` → SafeImage（失败时给同尺寸占位而不是破图） */}
                <SafeImage
                  className={styles.curveImg}
                  src={detailPaceUrl}
                  mode='aspectFit'
                  alt={t('sport.paceCurve')}
                />
              </View>
            ) : (
              <Text className={styles.emptyHint}>{t('sport.curveEmpty')}</Text>
            )}
          </View>

          {/* 每公里分段：跑步的人真正用来判断「前快后慢还是匀速」的东西。
              只有拿到 GPS 采样才算；补录/只有计时的记录显示「算不出」，不按总时长平均编。 */}
          <View className={styles.card}>
            <View className={styles.cardRow}>
              <Text className={styles.cardLabel}>{t('sport.splits')}</Text>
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
                    {formatPace(paceSecPerKm(sp.distanceM, sp.sec))}
                  </Text>
                </View>
              ))
            ) : (
              <Text className={styles.emptyHint}>{t('sport.splitsEmpty')}</Text>
            )}
          </View>

          <View className={styles.textBtn} {...pressableProps(t('sport.delete'))} onClick={deleteDetail}>
            <Text className={styles.textBtnDanger}>{t('sport.delete')}</Text>
          </View>
        </View>
      ) : null}

      {/* ================= 补录（跑步机 / 忘带手机 / 手表记录） ================= */}
      {view === 'manual' ? (
        <View>
          <Text className={styles.title}>{t('sport.manualTitle')}</Text>
          <Text className={styles.subtitle}>{t('sport.manualNote')}</Text>

          <View className={styles.card}>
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
          </View>

          <View className={styles.primaryBtn} {...pressableProps(t('sport.manualSave'))} onClick={saveManual}>
            <Text className={styles.primaryBtnText}>{t('sport.manualSave')}</Text>
          </View>
        </View>
      ) : null}

      {/* ================= 记录列表（p46） ================= */}
      {view === 'records' ? (
        <View>
          <Text className={styles.title}>{headerTitle}</Text>
          <Text className={styles.subtitle}>{subtitle}</Text>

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
              <Text className={styles.cardFoot}>{t('sport.thisWeek', { km: week.km.toFixed(1) })}</Text>
            </View>
          </View>

          {/* 趋势：只有 ≥2 次带配速的记录才下结论 */}
          <View className={styles.darkTip}>
            <Text className={styles.darkTipLabel}>{t('sport.trend')}</Text>
            <Text className={styles.darkTipText}>
              {delta === null
                ? t('sport.trendNotEnough')
                : delta > 0
                  ? t('sport.trendFaster', { sec: Math.abs(delta) })
                  : delta < 0
                    ? t('sport.trendSlower', { sec: Math.abs(delta) })
                    : t('sport.trendSame')}
            </Text>
          </View>

          <View className={styles.card}>
            {runs.length === 0 ? (
              <Text className={styles.emptyHint}>{t('sport.noRecords')}</Text>
            ) : (
              runs.map((r) => (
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
                      {`${new Date(r.startedAt).getMonth() + 1}月${new Date(r.startedAt).getDate()}日 · ${t(`sport.period.${dayPeriod(r.startedAt)}`)}`}
                    </Text>
                    <Text className={styles.listTitle}>
                      {r.distanceKnown
                        ? `${formatKm(r.distanceM)} 公里 · ${formatDuration(r.durationSec)}`
                        : `${formatDuration(r.durationSec)} · ${t('sport.distanceUnknown')}`}
                    </Text>
                  </View>
                  <Text className={styles.listPace}>
                    {r.distanceKnown ? formatPace(paceSecPerKm(r.distanceM, r.durationSec)) : '—'}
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
