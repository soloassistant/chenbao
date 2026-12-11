/**
 * 运动数据层（H5）—— 跑步记录 + 周目标，读写本地 storage。
 *
 * 为什么是本地而不是云：与记账同一套判断（见 data/ledger.ts 的说明）——这是用户自己的
 * 真实记录，H5 的 RPC 白名单里没有对应的写接口，落到本地 + cloudSync 队列即可。
 * 两个 key 分开存：`sportRuns`（写入频繁）与 `sport-goal-km`（设置项，很少改），
 * 否则在别的设备加一条记录会把另一端的周目标一起覆盖掉。
 *
 * ★ 诚实边界（这个模块最容易被"编数据"）：
 *   1. 心率：H5 拿不到心率。记录里**没有 hr 字段**，界面显示"未连接心率设备"，
 *      绝不填一个像模像样的 148。
 *   2. 步频：需要加速度计，同样没有。趋势文案只能基于**配速**，不能提步频。
 *   3. 距离：只有 GPS 采样算出来的距离才叫距离；定位被拒/不可用时记 `source: 'timer'`，
 *      距离未知就是未知，不按配速猜。
 *   4. 恢复度/睡眠/HRV 一概没有 —— 首页那张"恢复良好 82"改成**本周完成度**，
 *      用真实跑量算，不改名字硬凑。
 */
import Taro from '@tarojs/taro';

export const SPORT_KEYS = {
  runs: 'sportRuns',
  goalKm: 'sport-goal-km'
} as const;

/** 运动类型：跑步 / 骑行 / 健走。三者同构但看的指标不同（见 metricOf）。 */
export type SportType = 'run' | 'ride' | 'walk';

export const SPORT_TYPES: SportType[] = ['run', 'ride', 'walk'];

export function isSportType(v: unknown): v is SportType {
  return v === 'run' || v === 'ride' || v === 'walk';
}

/** 地图/轨迹采样点。d = 累计距离（米），t = 相对开始的秒数。 */
export interface RunSample {
  t: number;
  d: number;
  lat?: number;
  lng?: number;
  /**
   * 这个采样点的定位精度（米，系统 accuracy）。
   * 旧记录没有该字段 = 精度未知；**不要拿 0 或 1 补**——那是编精度。
   * 只增字段，不改 sportRuns 存储 key 与距离/周统计口径。
   */
  acc?: number;
}

/** 轨迹从哪来 —— 决定界面上要不要标「非实测」：
 *   gps    页面采集的定位点
 *   import GPX/TCX 文件（第三方设备记录，点是实测的，但不是本机采的）
 *   manual 用户手填的起终点（**两点直线，不是实测轨迹**，必须显式标注）
 *   没有这个字段 = 没有轨迹（只有计时或补录距离）。 */
export type TrackSource = 'gps' | 'import' | 'manual';

/**
 * 一次跑步记录。
 * `source` 决定这次记录能不能参与"配速"类统计：
 *   gps    —— 有定位，距离可信
 *   timer  —— 只有计时（定位被拒/不可用），距离为 0 且 `distanceKnown=false`
 *   manual —— 用户手动补录（跑步机/忘带手机/手表记录）。距离是**用户自报**，
 *             不是测出来的 ⇒ 计入周跑量，但**不参与配速趋势**（见 paceDeltaSec）。
 * 之所以用 source 而不是 distanceM > 0 判断：真实数据里确实存在"原地跑了 0 米"，
 * 拿距离当标志位会把两种情况混成一件事。
 */
export interface RunRecord {
  id: string;
  startedAt: number;
  durationSec: number;
  distanceM: number;
  distanceKnown: boolean;
  samples: RunSample[];
  source: 'gps' | 'timer' | 'manual';
  /** 运动类型。旧记录没有这个字段 → 一律按跑步（那时只有跑步）。 */
  type: SportType;
  /** 步数：只有真的拿到步数才存在（文件自带 / 用户手填）。H5 拿不到计步器，
   *  所以**不许**用距离或时长估一个出来（见 metricOf 的说明）。 */
  steps?: number;
  stepsSource?: 'file' | 'manual';
  /** 轨迹来源；没有轨迹点时为 undefined */
  trackSource?: TrackSource;
}

export const DEFAULT_GOAL_KM = 30;
/** 采样入库的间隔：太密会让 storage 膨胀，太疏配速曲线会呈折线。5 秒够画曲线。 */
const SAMPLE_MIN_GAP_SEC = 5;

function readRaw<T>(key: string, fallback: T): T {
  try {
    const v = Taro.getStorageSync(key);
    if (v === '' || v === null || v === undefined) return fallback;
    return v as T;
  } catch (err) {
    console.warn('[sport] read failed:', key, err);
    return fallback;
  }
}

function writeRaw(key: string, value: unknown): boolean {
  try {
    Taro.setStorageSync(key, value);
    return true;
  } catch (err) {
    console.warn('[sport] write failed:', key, err);
    return false;
  }
}

/** 记录校验：storage 里可能存着旧版本/半截数据，读出来必须逐条过一遍再交给 UI。
 *  宁可少一条，也不要把 `distanceM: '5'` 这种脏值算进统计里。 */
function normalizeRecord(raw: unknown): RunRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<RunRecord>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (!Number.isFinite(r.startedAt)) return null;
  const durationSec = Number(r.durationSec);
  const distanceM = Number(r.distanceM);
  if (!Number.isFinite(durationSec) || durationSec < 0) return null;
  const source: RunRecord['source'] =
    r.source === 'timer' ? 'timer' : r.source === 'manual' ? 'manual' : 'gps';
  const samples = Array.isArray(r.samples)
    ? r.samples.filter(
        (s): s is RunSample =>
          !!s && Number.isFinite((s as RunSample).t) && Number.isFinite((s as RunSample).d)
      )
    : [];
  return {
    id: r.id,
    startedAt: Number(r.startedAt),
    durationSec: Math.round(durationSec),
    distanceM: Number.isFinite(distanceM) && distanceM > 0 ? distanceM : 0,
    // 2026-11-03（L 隐患 1）：原来强制 `distanceKnown = source === 'gps'`，
    // 导入的 GPX/TCX（source 不是 gps）即使带距离也会被降级成「距离未知」。
    // 现在信任已校验的布尔值；缺失时才回落到「gps 才有距离」的旧规则。
    distanceKnown:
      typeof r.distanceKnown === 'boolean' ? r.distanceKnown : source === 'gps',
    samples,
    source,
    // 旧记录只有跑步：缺字段时按 run 读，不做「猜成骑行」这种会改写用户历史的推断
    type: isSportType(r.type) ? r.type : 'run',
    // 步数只认正整数且必须在合理区间：1 步/天与 20 万步都不是计数，是脏数据
    ...(Number.isFinite(r.steps) && Number(r.steps) > 0 && Number(r.steps) <= 200000
      ? {
          steps: Math.round(Number(r.steps)),
          stepsSource: r.stepsSource === 'file' ? ('file' as const) : ('manual' as const)
        }
      : {}),
    ...(samples.some((s) => typeof s.lat === 'number' && typeof s.lng === 'number')
      ? { trackSource: r.trackSource === 'import' ? ('import' as const) : r.trackSource === 'manual' ? ('manual' as const) : ('gps' as const) }
      : {})
  };
}

export function readRuns(): RunRecord[] {
  const raw = readRaw<unknown>(SPORT_KEYS.runs, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeRecord)
    .filter((r): r is RunRecord => !!r)
    .sort((a, b) => b.startedAt - a.startedAt);
}

/** SP-03：一次跑步至少 30 秒才值得落库（显式结束与离开页面同一门槛） */
export const MIN_SAVE_SEC = 30;

export function isRunWorthSaving(durationSec: number): boolean {
  return durationSec >= MIN_SAVE_SEC;
}

/**
 * 净活动时长（秒）：总经过时长 − 已暂停总时长 − **当前进行中的暂停**。
 * SP-01：暂停时 `pausedTotalMs` 尚未累加（恢复时才加），若公式不额外扣掉当前这段，
 * 计时表会继续走、结束那一刻也会把暂停时长写进 durationSec。
 * @param startedAt 开始时间戳（ms）
 * @param now       当前时间戳（ms）
 * @param pausedTotalMs 已结束的暂停累计（ms）
 * @param pausedAt  当前暂停开始的时刻（0 = 未暂停）
 */
export function activeElapsedSec(
  startedAt: number,
  now: number,
  pausedTotalMs: number,
  pausedAt: number
): number {
  const ongoingPauseMs = pausedAt ? Math.max(0, now - pausedAt) : 0;
  return Math.max(0, Math.floor((now - startedAt - pausedTotalMs - ongoingPauseMs) / 1000));
}

/**
 * 落库一条跑步记录的**唯一口径**（2026-12-02）。
 *
 * 为什么必须收敛到一处：页面有**两条**落库路径 ——
 *   ① 显式点「结束」；
 *   ② 没点结束就离开页面（返回 / 左栏切走 / 刷新）时的自动保存残段。
 * 以前两条各写一份构造，于是同一件事有两种结果：
 *   · 残段路径的时长**没扣掉当前进行中的那段暂停** ⇒ 暂停 5 分钟再离开，时长凭空多 5 分钟；
 *   · 两条路径判断「距离是否可信」的口径不同（一条看定位状态、一条看距离是否 > 0）
 *     ⇒ 同一条记录换个保存方式，source / distanceKnown 就不同，周跑量统计随保存方式而变。
 *
 * 口径（与本文件头部的「诚实边界」一致）：
 *   · 时长 = 净活动时长（扣掉已结束的暂停**和当前进行中的那段暂停**）—— 统一走 activeElapsedSec；
 *   · 距离可信 ⇔ 本次拿到过有效定位（geoOk）：有定位但原地没动，距离就是 0（**不是未知**）；
 *     没定位 ⇒ 距离未知 ⇒ distanceM 记 0、distanceKnown=false、source='timer'。
 */
export interface RunDraft {
  /** 开始时间戳（ms） */
  startedAt: number;
  /** 结束时间戳（ms） */
  endedAt: number;
  /** 已结束的暂停累计（ms） */
  pausedTotalMs: number;
  /** 当前进行中的暂停开始时刻（0 = 未暂停） */
  pausedAt: number;
  /** GPS 累计距离（米） */
  distanceM: number;
  /** 本次是否拿到过有效定位（哪怕距离为 0，也是「测到了 0」） */
  geoOk: boolean;
  samples: RunSample[];
  /** 运动类型；缺省跑步（旧调用点不用改） */
  type?: SportType;
}

/**
 * 收尾一条记录：算净时长、套保存门槛、构造记录。
 * @returns 记录对象；不足最低保存时长（30 秒）时返回 null —— 由调用方决定是提示还是静默丢弃。
 */
export function buildRunRecord(id: string, d: RunDraft): RunRecord | null {
  const durationSec = activeElapsedSec(d.startedAt, d.endedAt, d.pausedTotalMs, d.pausedAt);
  if (!isRunWorthSaving(durationSec)) return null;
  const distanceKnown = d.geoOk === true;
  const distanceM = distanceKnown && Number.isFinite(d.distanceM) && d.distanceM > 0 ? d.distanceM : 0;
  const hasTrack = (d.samples || []).some(
    (s) => typeof s.lat === 'number' && typeof s.lng === 'number'
  );
  return {
    id,
    startedAt: d.startedAt,
    durationSec,
    distanceM,
    distanceKnown,
    samples: d.samples,
    source: distanceKnown ? 'gps' : 'timer',
    type: isSportType(d.type) ? d.type : 'run',
    ...(hasTrack ? { trackSource: 'gps' as const } : {})
  };
}

/** 手动补录的入参（跑步机 / 忘带手机 / 手表记录）。 */
export interface ManualRunInput {
  /** 'YYYY-MM-DD'，Picker 直接产出这个格式 */
  dateIso: string;
  /** 时长（分钟） */
  minutes: number;
  /** 距离（公里）；**null = 没量过**，不是 0 */
  km: number | null;
  /** 运动类型；缺省跑步 */
  type?: SportType;
  /** 用户自己数的步数（健走常见）；null/缺省 = 没数过，不编 */
  steps?: number | null;
  /** 起始经纬度（可选）：只有用户自己填了才画一条两点直线，并标为「手动补点」 */
  start?: { lat: number; lng: number } | null;
  end?: { lat: number; lng: number } | null;
}

/** 补录被拒的原因：页面要能说清为什么，不能只弹「保存失败」。 */
export type ManualRunError = 'badDate' | 'future' | 'tooShort' | 'tooLong' | 'badDistance' | 'badSteps' | 'badPoint';

/**
 * 构造一条手动补录记录（唯一入口）。
 *
 * 诚实边界：
 *   · 距离留空 ⇒ `distanceM=0` + `distanceKnown=false`，界面继续显示「距离未记录」。
 *     不许把「没量」写成 0 公里，也不许按配速反推一个距离。
 *   · `source='manual'` ⇒ 计入周跑量，但**排除在配速趋势之外**（见 paceDeltaSec）。
 *   · 时间只精确到日（补录本来就没有精确时刻），统一记到当天 12:00，
 *     避免被时区/零点边界算进相邻的那一周。
 */
export function buildManualRun(
  id: string,
  input: ManualRunInput,
  now: number
): { record: RunRecord } | { error: ManualRunError } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(input.dateIso || '');
  if (!m) return { error: 'badDate' };
  const startedAt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0).getTime();
  if (!Number.isFinite(startedAt)) return { error: 'badDate' };
  // 允许 5 分钟时钟误差，超过就是未来
  // 未来判定只比「日期」，不比「时刻」：补录统一落在当天 12:00，
  // 若拿时刻比，早上 9 点补录**今天**会被误判成未来（2026-12-03 审计发现的阻断缺陷）。
  const today = new Date(now);
  const todayMark = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).getTime();
  if (startedAt > todayMark) return { error: 'future' };

  const durationSec = Math.round((Number(input.minutes) || 0) * 60);
  if (!Number.isFinite(durationSec) || durationSec < MIN_SAVE_SEC) return { error: 'tooShort' };
  // 上限 24 小时：手滑多打一个 0（30 → 300 分钟）还只是数据难看，3000 分钟就该拦住。
  // 跑步没有超过 24 小时的，这条不是限制，是防呆。
  if (durationSec > 24 * 3600) return { error: 'tooLong' };

  const km = input.km;
  if (km !== null && (!Number.isFinite(km) || km <= 0 || km > 200)) return { error: 'badDistance' };

  const steps =
    input.steps === null || input.steps === undefined ? undefined : Math.round(Number(input.steps));
  if (steps !== undefined && (!Number.isFinite(steps) || steps <= 0 || steps > 200000)) {
    return { error: 'badSteps' };
  }

  // 手动补点：两点都填了才画直线；只填一个 = 没填（不给「半条轨迹」）
  const hasStart = !!input.start && isFiniteCoord(input.start);
  const hasEnd = !!input.end && isFiniteCoord(input.end);
  if (!!input.start !== !!input.end) return { error: 'badPoint' };
  let samples: RunSample[] = [];
  if (hasStart && hasEnd && input.start && input.end) {
    // 累计距离按两点球面距离算；记录里的 distanceM 仍是用户自报值，**不覆盖**
    const d = Math.round(haversineM(input.start, input.end));
    samples = [
      { t: 0, d: 0, lat: input.start.lat, lng: input.start.lng },
      { t: durationSec, d, lat: input.end.lat, lng: input.end.lng }
    ];
  }

  return {
    record: {
      id,
      startedAt,
      durationSec,
      distanceM: km === null ? 0 : Math.round(km * 1000),
      distanceKnown: km !== null,
      samples,
      source: 'manual',
      type: isSportType(input.type) ? input.type : 'run',
      ...(steps !== undefined ? { steps, stepsSource: 'manual' as const } : {}),
      ...(samples.length ? { trackSource: 'manual' as const } : {})
    }
  };
}

/** 经纬度合法性：0,0 视为「没填」，避免把空表单当成几内亚湾 */
function isFiniteCoord(p: { lat: number; lng: number } | null | undefined): boolean {
  if (!p) return false;
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return false;
  if (Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) return false;
  return !(Math.abs(p.lat) < 1e-6 && Math.abs(p.lng) < 1e-6);
}

/** 最近一次跑步的展示口径：距离未知时**不能**显示成 0.00 公里。 */
export type LastRunSummary =
  | { kind: 'empty' }
  | { kind: 'distance'; distanceM: number }
  | { kind: 'unknown'; durationSec: number };

/**
 * 最近一次跑步该怎么念。
 * 距离未知的记录只能报时长 —— 报「0.00 公里」是把「没测到」说成「跑了 0 公里」，
 * 与详情页的「距离未记录」自相矛盾。
 */
export function summarizeLastRun(run: RunRecord | undefined): LastRunSummary {
  if (!run) return { kind: 'empty' };
  if (run.distanceKnown) return { kind: 'distance', distanceM: run.distanceM };
  return { kind: 'unknown', durationSec: run.durationSec };
}

export function saveRun(rec: RunRecord): RunRecord[] {
  const all = readRuns().filter((r) => r.id !== rec.id);
  all.push(rec);
  all.sort((a, b) => b.startedAt - a.startedAt);
  writeRaw(SPORT_KEYS.runs, all);
  return all;
}

export function removeRun(id: string): RunRecord[] {
  const all = readRuns().filter((r) => r.id !== id);
  writeRaw(SPORT_KEYS.runs, all);
  return all;
}

export function readGoalKm(): number {
  const v = readRaw<unknown>(SPORT_KEYS.goalKm, DEFAULT_GOAL_KM);
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 300 ? n : DEFAULT_GOAL_KM;
}

export function writeGoalKm(km: number): void {
  if (!Number.isFinite(km) || km <= 0 || km > 300) return;
  writeRaw(SPORT_KEYS.goalKm, Math.round(km));
}

/* ---------------- 纯函数（导出供门禁单测） ---------------- */

/** 两点球面距离（米）。GPS 采样算里程的标准做法，误差在跑步尺度上可接受。 */
export function haversineM(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const rad = (x: number) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

/** 是否该把这一点写进 samples（按时间间隔抽稀，保留首点） */
export function shouldSample(lastT: number | null, t: number): boolean {
  if (lastT === null) return true;
  return t - lastT >= SAMPLE_MIN_GAP_SEC;
}

/** 配速（秒/公里）。距离为 0 或未知返回 null —— 交给调用方显示"—"，不编 0'00"。 */
/** 分段配速的一段：`distanceM` 是这段的长度（整公里段恰为 1000，最后一段可能更短） */
export interface RunSplit {
  distanceM: number;
  sec: number;
}

/** 尾段门槛：不足 50 米的碎片不算一段 —— 0.02 公里的「配速」全是采样误差。 */
const MIN_TAIL_M = 50;

/**
 * 按累计距离切出每公里分段（跑步用户真正会看的东西）。
 *
 * 为什么需要插值：采样是 5 秒一次的，里程刻度几乎不会正好落在采样点上。
 * 拿两个相邻采样点线性插值求「跑到第 k 公里那一刻的秒数」，再用相邻刻度差算分段用时 ——
 * 这是 GPS 手表算 split 的标准做法，比自己另编一套好。
 *
 * 诚实边界：
 *   · 采样点少于 2 个 / 距离为 0 ⇒ 返回空数组，界面显示「算不出」，不给假分段。
 *   · 距离回退或时间不前进的坏点直接跳过；跳过可能导致总时长略短，但不制造虚假分段。
 *   · 尾段 <50 米丢弃；50 米以上单独成段并如实标注它的真实长度。
 *
 * @param totalDistanceM 记录里的总距离；缺省用最后一个采样点的累计距离
 */
export function runSplits(samples: RunSample[], totalDistanceM?: number): RunSplit[] {
  const pts = (samples || []).filter((s) => Number.isFinite(s.t) && Number.isFinite(s.d));
  if (pts.length < 2) return [];
  const lastD = pts[pts.length - 1].d;
  const end =
    typeof totalDistanceM === 'number' && totalDistanceM > 0
      ? Math.min(totalDistanceM, lastD)
      : lastD;
  if (!(end > 0)) return [];

  const tAt = (targetD: number, a: RunSample, b: RunSample): number =>
    a.t + ((targetD - a.d) / (b.d - a.d)) * (b.t - a.t);

  const out: RunSplit[] = [];
  let markD = pts[0].d;
  let markT = pts[0].t;
  let nextKm = 1000;

  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    // 跳点（距离回退）或时间不前进：跳过这一段，别用坏点切分
    if (b.d <= a.d || b.t <= a.t) continue;
    while (nextKm <= Math.min(b.d, end) + 1e-9) {
      const tMark = tAt(nextKm, a, b);
      out.push({ distanceM: nextKm - markD, sec: Math.max(0, tMark - markT) });
      markD = nextKm;
      markT = tMark;
      nextKm += 1000;
    }
  }

  const rest = end - markD;
  if (rest > MIN_TAIL_M) {
    // ★ 2026-12-03 审计修复：尾段的结束时刻必须按 `end` 插值求。
    //   原来直接取最后一个采样点的 t —— 采样跑到 3 km、而记录总距只有 2.5 km 时，
    //   最后 500 m 会被记成 500 秒（真实约 150 秒），等于凭空造了一个慢配速段。
    let tEnd = pts[pts.length - 1].t;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      if (b.d <= a.d) continue;
      if (end <= b.d) {
        tEnd = tAt(end, a, b);
        break;
      }
    }
    out.push({ distanceM: rest, sec: Math.max(0, tEnd - markT) });
  }
  return out;
}

export function paceSecPerKm(distanceM: number, durationSec: number): number | null {
  if (!(distanceM > 0) || !(durationSec > 0)) return null;
  const km = distanceM / 1000;
  const pace = durationSec / km;
  // 离谱值（>30 分/公里 或 <2 分/公里）说明定位跳点，不参与展示
  if (!Number.isFinite(pace) || pace > 1800 || pace < 120) return null;
  return Math.round(pace);
}

/** 配速格式：5'32"。入参是秒/公里；null → '—' */
export function formatPace(secPerKm: number | null): string {
  if (secPerKm === null || !Number.isFinite(secPerKm)) return '—';
  const m = Math.floor(secPerKm / 60);
  const s = Math.round(secPerKm % 60);
  // 60" 要进位成 1'，否则会出现 5'60"
  return s === 60 ? `${m + 1}'00"` : `${m}'${String(s).padStart(2, '0')}"`;
}

/** 距离格式：5.02（公里，两位小数）。不足 1 公里也按公里显示，避免「502 米」与「5.02 公里」两套单位混用。 */
export function formatKm(distanceM: number): string {
  return (Math.max(0, distanceM) / 1000).toFixed(2);
}

/**
 * 平均速度（km/h）—— 骑行看这个，跑步/健走看配速。
 * 与 paceSecPerKm 同一套合理性边界：<2 km/h 或 >80 km/h 不是人骑出来的，判为坏数据（返回 null）。
 */
export function speedKmh(distanceM: number, durationSec: number): number | null {
  if (!(distanceM > 0) || !(durationSec > 0)) return null;
  const v = (distanceM / 1000) / (durationSec / 3600);
  if (!Number.isFinite(v) || v < 2 || v > 80) return null;
  return v;
}

/** 速度格式：12.4（km/h，一位小数）；null → '—' */
export function formatSpeed(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  return v.toFixed(1);
}

/**
 * 步频（步/分钟）—— **只在有真实步数时**才算。
 * H5 没有计步器：没有 steps 就是 null，界面写「未记录步数」，不许按距离反推。
 */
export function cadencePerMin(steps: number | undefined, durationSec: number): number | null {
  if (!Number.isFinite(steps) || !steps || steps <= 0) return null;
  if (!(durationSec > 0)) return null;
  const v = (steps / durationSec) * 60;
  if (!Number.isFinite(v) || v < 20 || v > 240) return null;
  return Math.round(v);
}

/** 一条记录该看哪些指标 —— 三种类型同构、指标不同，页面只读这一个函数，不各写各的。 */
export interface RecordMetric {
  /** 主指标：跑步/健走是配速，骑行是速度 */
  kind: 'pace' | 'speed';
  /** 主指标数值（配速秒/公里 或 速度 km/h），不可信时为 null */
  value: number | null;
  /** 步数（只有真的有时才非空） */
  steps: number | null;
  /** 步频（由步数算；没有步数就是 null） */
  cadence: number | null;
}

export function metricOf(r: RunRecord): RecordMetric {
  const steps = Number.isFinite(r.steps) && r.steps && r.steps > 0 ? r.steps : null;
  const cadence = cadencePerMin(steps ?? undefined, r.durationSec);
  if (r.type === 'ride') {
    return { kind: 'speed', value: speedKmh(r.distanceM, r.durationSec), steps, cadence };
  }
  return { kind: 'pace', value: paceSecPerKm(r.distanceM, r.durationSec), steps, cadence };
}

/** 时长格式：27:48（超过 1 小时 → 1:02:33） */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  return `${m}:${String(ss).padStart(2, '0')}`;
}

/** 本周起点（周一 00:00）。中国习惯周一为一周开始，dayjs 的 day() 周日是 0，要换算。 */
export function startOfWeek(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  const dow = d.getDay();
  const back = dow === 0 ? 6 : dow - 1;
  d.setDate(d.getDate() - back);
  return d.getTime();
}

export interface WeekStat {
  start: number;
  km: number;
  count: number;
}

/** 本周统计（只统计距离已知的记录） */
/** 本周统计：`km` 只累计**距离已知**的记录，`count` 数**本周全部记录**。
 *
 * 为什么两者口径不同（2026-12-03 审计修正）：以前 count 也只在 distanceKnown 里数，
 * 于是「本周跑了 3 次，2 次没带手机只有计时」会显示成「本周 1 次」，
 * 用户看到的是「我的记录没了」。次数是行为计数，不该被"有没有测到距离"过滤；
 * 跑量是测量值，只算测到的部分 —— 两者分开才对。
 *
 * `type` 只是**过滤**，口径不变：分类型看与合计必须是同一份数据、同一套规则。
 */
export function weeklyStat(runs: RunRecord[], now: number, type?: SportType): WeekStat {
  const start = startOfWeek(now);
  const scope = type ? runs.filter((r) => r.type === type) : runs;
  const inWeek = scope.filter((r) => r.startedAt >= start);
  const measured = inWeek.filter((r) => r.distanceKnown);
  const meters = measured.reduce((sum, r) => sum + r.distanceM, 0);
  return { start, km: meters / 1000, count: inWeek.length };
}

/** 本周「分类型 + 合计」一次算完（页面只渲染这一份结果，避免分与合两套口径）。 */
export interface WeekByType {
  byType: Record<SportType, WeekStat>;
  total: WeekStat;
}

export function weeklyByType(runs: RunRecord[], now: number): WeekByType {
  const start = startOfWeek(now);
  const byType = {
    run: weeklyStat(runs, now, 'run'),
    ride: weeklyStat(runs, now, 'ride'),
    walk: weeklyStat(runs, now, 'walk')
  };
  // 合计必须由**同一批**本周记录直接算，而不是把三个 km 相加 ——
  // 相加在类型字段缺失/未来新增类型时会漏算；直接算才是「合」的真值。
  const total = weeklyStat(runs, now);
  return { byType, total: { ...total, start } };
}

/** 近 N 周的圆柱（旧 → 新）。最后一根是本周。可按类型过滤。 */
export function weekBuckets(runs: RunRecord[], now: number, weeks = 8, type?: SportType): WeekStat[] {
  const thisStart = startOfWeek(now);
  const scope = type ? runs.filter((r) => r.type === type) : runs;
  const out: WeekStat[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = thisStart - i * 7 * 24 * 3600 * 1000;
    const end = start + 7 * 24 * 3600 * 1000;
    const inWeek = scope.filter((r) => r.startedAt >= start && r.startedAt < end);
    const meters = inWeek.filter((r) => r.distanceKnown).reduce((sum, r) => sum + r.distanceM, 0);
    out.push({ start, km: meters / 1000, count: inWeek.length });
  }
  return out;
}

/**
 * 「连续天数」：从今天（或昨天，今天还没动时）往前数，每天至少一条记录。
 * 与周统计同一个作用域（可按类型过滤）。不用"最近一次"当起点 ——
 * 那会把「停了 3 天又跑了一次」算成连续 2 天。
 */
export function streakDays(runs: RunRecord[], now: number, type?: SportType): number {
  const scope = type ? runs.filter((r) => r.type === type) : runs;
  if (!scope.length) return 0;
  const dayKey = (ts: number) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  };
  const days = new Set(scope.map((r) => dayKey(r.startedAt)));
  const cursor = new Date(now);
  cursor.setHours(12, 0, 0, 0);
  // 今天还没记录：允许从昨天开始数（一天没动不该立刻把连续性清零）
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1);
  let n = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    n += 1;
    cursor.setDate(cursor.getDate() - 1);
    if (n > 3660) break;
  }
  return n;
}

/** 轨迹点里带经纬度的数量（地图能不能画，只看这个） */
export function countTrackPoints(samples: RunSample[]): number {
  return (samples || []).filter(
    (s) => typeof s.lat === 'number' && typeof s.lng === 'number' && Number.isFinite(s.lat) && Number.isFinite(s.lng)
  ).length;
}

/**
 * 把一条导入/补点的轨迹挂到记录上（唯一入口）。
 *   · 距离：记录里已有可信距离 → 保留原值；否则用轨迹累计距离（**测出来的**，不算未知）；
 *   · 类型/开始时间/时长：调用方决定是否采用文件里的值；
 *   · trackSource 标成 import，界面据此标注「来自文件，非本机采集」。
 */
export function attachTrack(
  rec: RunRecord,
  track: { samples: RunSample[]; distanceM: number; startedAt?: number; durationSec?: number; steps?: number },
  source: TrackSource
): RunRecord {
  const samples = track.samples;
  const measured = Math.round(track.distanceM);
  const useMeasured = !rec.distanceKnown && measured > 0;
  return {
    ...rec,
    ...(useMeasured ? { distanceM: measured, distanceKnown: true, source: 'gps' as const } : {}),
    ...(track.startedAt && track.startedAt > 0 ? { startedAt: track.startedAt } : {}),
    ...(track.durationSec && track.durationSec >= MIN_SAVE_SEC
      ? { durationSec: Math.round(track.durationSec) }
      : {}),
    samples,
    trackSource: source,
    ...(Number.isFinite(track.steps) && (track.steps as number) > 0
      ? { steps: Math.round(track.steps as number), stepsSource: 'file' as const }
      : {})
  };
}

/**
 * 配速趋势：最近一次 vs 上一次（两次都要有可信配速）。
 * 返回 null 表示"数据不够，别下结论" —— 只有 1 次记录时任何"快了/慢了"都是编的。
 *
 * ★ 手动补录（source='manual'）一律排除：距离是用户自报的，拿自报距离算配速趋势
 *   等于把"我大概跑了 5 公里"当成测量值，趋势会随填报习惯漂移。
 */
export function paceDeltaSec(runs: RunRecord[], type?: SportType): number | null {
  const withPace = runs
    // 类型不同不能比：把骑行速度换算成配速再和跑步比，等于拿两把尺子量同一件事
    .filter((r) => (!type || r.type === type) && r.type !== 'ride')
    .filter((r) => r.distanceKnown && r.source !== 'manual')
    .map((r) => paceSecPerKm(r.distanceM, r.durationSec))
    .filter((p): p is number => p !== null);
  if (withPace.length < 2) return null;
  // runs 已按时间倒序，[0] 是最新
  return withPace[1] - withPace[0];
}

/** 骑行趋势：最近一次 vs 上一次的平均速度（km/h，正数 = 更快）。数据不足返回 null。 */
export function speedDeltaKmh(runs: RunRecord[]): number | null {
  const speeds = runs
    .filter((r) => r.type === 'ride' && r.distanceKnown && r.source !== 'manual')
    .map((r) => speedKmh(r.distanceM, r.durationSec))
    .filter((v): v is number => v !== null);
  if (speeds.length < 2) return null;
  return speeds[0] - speeds[1];
}

/** 今日建议用的"本周节奏"：拿本周跑量对照周目标，给出可执行的下一步。
 *  ⚠️ 不提恢复度/睡眠/心率 —— 这三样 H5 都没有数据源。 */
export function weekAdvice(km: number, goalKm: number): { done: number; remainKm: number } {
  const done = goalKm > 0 ? Math.min(1, km / goalKm) : 0;
  return { done, remainKm: Math.max(0, goalKm - km) };
}

/**
 * 晨报「运动」区块的只读快照（F74d）。
 *
 * 为什么放在数据层而不是晨报页里现算：口径只有一份。晨报要的「本周跑量」必须与
 * 运动页的周统计一致（只统计 distanceKnown 的记录），否则同一周在两个页面显示两个数。
 *
 * 返回 null 只有一种情况：**一条记录都没有** ⇒ 调用方整块不渲染。
 * 不返回 `weekKm: 0` 的「有值」对象 —— 没有数据不等于跑了 0 公里。
 *
 * ⚠️ 健康数据同意不在这里判断：那是页面级闸门（services/healthConsent）。
 *    撤回同意后晨报**必须整块不出现**，由调用方先判 hasHealthConsent()。
 */
export interface SportBrief {
  weekKm: number;
  weekCount: number;
  goalKm: number;
  remainKm: number;
  /** 分类型本周小结（晨报卡片要说清「这些公里里有多少是骑车」） */
  byType: Record<SportType, { km: number; count: number }>;
  /** 连续天数（全部类型合计；没有记录时 0） */
  streak: number;
  /** 最近一次；distanceM 为 null ⇒ 距离未知，界面只能报时长 */
  last: { startedAt: number; durationSec: number; distanceM: number | null; type: SportType } | null;
}

export function buildSportBrief(runs: RunRecord[], goalKm: number, now: number): SportBrief | null {
  if (!Array.isArray(runs) || runs.length === 0) return null;
  const week = weeklyStat(runs, now);
  const { remainKm } = weekAdvice(week.km, goalKm);
  const typed = weeklyByType(runs, now);
  const latest = runs.reduce<RunRecord | null>(
    (acc, r) => (!acc || r.startedAt > acc.startedAt ? r : acc),
    null
  );
  return {
    weekKm: week.km,
    weekCount: week.count,
    goalKm,
    remainKm,
    byType: {
      run: { km: typed.byType.run.km, count: typed.byType.run.count },
      ride: { km: typed.byType.ride.km, count: typed.byType.ride.count },
      walk: { km: typed.byType.walk.km, count: typed.byType.walk.count }
    },
    streak: streakDays(runs, now),
    last: latest
      ? {
          startedAt: latest.startedAt,
          durationSec: latest.durationSec,
          distanceM: latest.distanceKnown ? latest.distanceM : null,
          type: latest.type
        }
      : null
  };
}

/** 记录里的"傍晚/早晨"时段标签（按开始时间） */
export function dayPeriod(ts: number): 'morning' | 'noon' | 'evening' | 'night' {
  const h = new Date(ts).getHours();
  if (h < 11) return 'morning';
  if (h < 14) return 'noon';
  if (h < 19) return 'evening';
  return 'night';
}
