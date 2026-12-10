/**
 * 练习作答日志（2026-12-09）—— 按「天 × 题型」记录作答次数与对错。
 *
 * 为什么需要：热力图只回答了「哪天练了、练了多少」（活跃度），回答不了「哪种题型在拖后腿」
 * （质量）。而原来的 `questionBankDaily` 只存了 `{ 'YYYY-MM-DD': 次数 }`，
 * `questionBankProgress` 的每条记录也只有 questionId + 累计对错 —— **题型从来没有落库**，
 * 只能靠 questionId 反查题库；题库一删题/改导入，反查就断。所以题型必须在作答那一刻记下来。
 *
 * 存储：**复用** `questionBankDaily` 这个键（历史次数继续有效，不做迁移、不换 key）。
 *   · 旧格式（升级前）：`{ '2026-12-01': 3 }` —— 只有次数，没有对错、没有题型。
 *   · 新格式（升级后）：`{ '2026-12-09': { a, c, x, t: { single: { a, c, x } } } }`
 *   读的时候按值类型判断，两种混存都能读；旧值的 `c` 记为 0 并打 `legacy` 标记，
 *   **不参与正确率**（否则会把「没记录」当成「全错」，把正确率拉成假的低值）。
 *
 * 口径（写死在这里，页面只许照抄，不许另算一套）：
 *   · a = 已提交作答次数：**每提交一次算一次**，同一题重做三次就是 3 次（分母是作答次数，不是题目数）；
 *   · c = 其中答对次数；
 *   · x = 未完成次数：打开题但没提交就离开。**不进 a、也不进 c** —— 放弃的那次不算对也不算错；
 *   · 正确率 = c / a，样本不足（a < MIN_SAMPLE）时**不返回数值**（返回 null），页面必须显示「样本不足」，
 *     不许拿 1 次作答算出 100% 给人看；
 *   · 日期按**用户本地时区**切天（不能切 ISO 前 10 位，那是 UTC；UTC+8 早上会被记到昨天）。
 *
 * 纯计算与存储分离：本文件不 import Taro，存储靠注入 ⇒ .tools/test-practice-stats.mjs 可直接跑断言。
 */
export type PracticeType =
  | 'single'
  | 'multi'
  | 'fill'
  | 'judge'
  | 'listen'
  | 'grammar'
  | 'spell'
  | 'wordToImage'
  | 'imageToWord';

/** 题型所属赛道：bank = 题库作答，words = 词书练习（记录口径不同，页面分组展示） */
export type PracticeTrack = 'bank' | 'words';

/** 键名沿用 `questionBankDaily`：热力图的历史次数就在这里，换 key 等于把老用户的历史丢掉 */
export const PRACTICE_LOG_KEY = 'questionBankDaily';

/**
 * 样本门槛：少于这么多次作答，正确率**不给数值**。
 * 10 次的理由：1~2 次作答的正确率只有 0/50/100 三档，看起来像"结论"，其实全是噪声。
 */
export const MIN_SAMPLE = 10;

/** 展示顺序 = 题库四类（与 QUESTION_TYPES 同序）+ 词书五类 */
export const PRACTICE_TYPE_ORDER: readonly PracticeType[] = [
  'single',
  'multi',
  'fill',
  'judge',
  'listen',
  'grammar',
  'spell',
  'wordToImage',
  'imageToWord'
];

export const PRACTICE_TYPE_TRACK: Record<PracticeType, PracticeTrack> = {
  single: 'bank',
  multi: 'bank',
  fill: 'bank',
  judge: 'bank',
  listen: 'words',
  grammar: 'words',
  spell: 'words',
  /* 看词选图 / 看图选词**分开**记：方向不同，错的方向也不同（认词 vs 认图），
     合成一类就看不出"到底是认不出图还是记不住词"。 */
  wordToImage: 'words',
  imageToWord: 'words'
};

/** 只保留最近 400 天（热力图最多看 16 周，留足余量） */
export const PRACTICE_LOG_KEEP_DAYS = 400;

export interface PracticeBucket {
  /** 已提交作答次数 */
  a: number;
  /** 答对次数 */
  c: number;
  /** 未完成次数（放弃，不进 a） */
  x: number;
}

export interface PracticeDay extends PracticeBucket {
  t: Partial<Record<PracticeType, PracticeBucket>>;
  /** 旧格式（升级前只有次数）：a 有效，c 不可信、必须排除在正确率之外 */
  legacy?: true;
}

export type PracticeLog = Record<string, PracticeDay>;

export interface PracticeStorage {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
}

export function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dayKeyOffset(base: Date, deltaDays: number): string {
  return localDateKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays));
}

export function emptyBucket(): PracticeBucket {
  return { a: 0, c: 0, x: 0 };
}

function emptyDay(): PracticeDay {
  return { a: 0, c: 0, x: 0, t: {} };
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function normalizeBucket(raw: unknown): PracticeBucket {
  const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  return { a: num(o.a), c: num(o.c), x: num(o.x) };
}

/**
 * 把存储里的原始值归一成 PracticeLog。坏数据一律降级成空/丢弃单个日期，
 * **绝不抛错** —— 一张统计图不该让整个学习页白屏（与 safeQuestionBankStats 同一条纪律）。
 */
export function normalizeLog(raw: unknown): PracticeLog {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: PracticeLog = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    if (typeof value === 'number') {
      const a = num(value);
      if (a > 0) out[key] = { a, c: 0, x: 0, t: {}, legacy: true };
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const src = value as Record<string, unknown>;
    const day: PracticeDay = { ...normalizeBucket(src), t: {} };
    if (!src.t || typeof src.t !== 'object' || Array.isArray(src.t)) {
      // 没有题型分桶：只有总数可用
      if (day.a > 0 || day.x > 0) out[key] = day;
      continue;
    }
    for (const [type, bucket] of Object.entries(src.t as Record<string, unknown>)) {
      if (!(PRACTICE_TYPE_ORDER as readonly string[]).includes(type)) continue;
      const b = normalizeBucket(bucket);
      if (b.a > 0 || b.x > 0) day.t[type as PracticeType] = b;
    }
    if (day.a > 0 || day.x > 0 || Object.keys(day.t).length > 0) out[key] = day;
  }
  return out;
}

export function readPracticeLog(storage: PracticeStorage): PracticeLog {
  try {
    return normalizeLog(storage.getStorageSync(PRACTICE_LOG_KEY));
  } catch {
    return {};
  }
}

function trim(log: PracticeLog): PracticeLog {
  const keys = Object.keys(log).sort();
  if (keys.length <= PRACTICE_LOG_KEEP_DAYS) return log;
  const out: PracticeLog = {};
  for (const k of keys.slice(keys.length - PRACTICE_LOG_KEEP_DAYS)) out[k] = log[k];
  return out;
}

function writeLog(storage: PracticeStorage, log: PracticeLog): void {
  storage.setStorageSync(PRACTICE_LOG_KEY, trim(log));
}

function bucketOf(day: PracticeDay, type: PracticeType): PracticeBucket {
  const b = day.t[type];
  if (b) return b;
  const created = emptyBucket();
  day.t[type] = created;
  return created;
}

/** 记一次**已提交**作答（对或错）。返回是否写成功；失败只留痕，绝不打断答题。
 *  @param type 题型；传 null 表示这次作答只进当天总数、不进任何题型桶（旧调用方的兜底，
 *              宁可少归一类，也不许把没标的作答硬塞进「单选」把某类题型算歪）。 */
export function appendAnswer(
  storage: PracticeStorage,
  type: PracticeType | null,
  correct: boolean,
  at: Date = new Date()
): boolean {
  try {
    const key = localDateKey(Number.isFinite(at.getTime()) ? at : new Date());
    const log = readPracticeLog(storage);
    const day = log[key] ?? emptyDay();
    day.a += 1;
    if (correct) day.c += 1;
    if (type) {
      const b = bucketOf(day, type);
      b.a += 1;
      if (correct) b.c += 1;
    }
    log[key] = day;
    writeLog(storage, log);
    return true;
  } catch (err) {
    console.warn('[practiceLog] answer write failed:', err);
    return false;
  }
}

/**
 * 记一次**未完成**（打开题但没提交就离开）。
 * 单独计数：它既不是对也不是错，绝不能混进分母 —— 否则"答了一半就跑"会被算成错题。
 */
export function appendAbandon(storage: PracticeStorage, type: PracticeType, at: Date = new Date()): boolean {
  try {
    const key = localDateKey(Number.isFinite(at.getTime()) ? at : new Date());
    const log = readPracticeLog(storage);
    const day = log[key] ?? emptyDay();
    day.x += 1;
    bucketOf(day, type).x += 1;
    log[key] = day;
    writeLog(storage, log);
    return true;
  } catch (err) {
    console.warn('[practiceLog] abandon write failed:', err);
    return false;
  }
}

/** 热力图要的次数：当天已提交作答次数（旧格式直接用次数；未完成不算活跃度） */
export function heatmapCounts(log: PracticeLog): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, day] of Object.entries(log)) {
    if (day.a > 0) out[key] = day.a;
  }
  return out;
}

export interface TypeStat extends PracticeBucket {
  type: PracticeType;
  track: PracticeTrack;
  /** 正确率（0~1）；样本不足 / 没有作答 ⇒ null，页面不许自己拿 c/a 硬算 */
  rate: number | null;
  /** 正确率取整后的百分数（含样本门槛）：与结论句里的数字**同源**，避免"显示 62% 但差值是 11" */
  ratePct: number | null;
  enough: boolean;
}

export interface WindowStat extends PracticeBucket {
  from: string;
  to: string;
  days: number;
  rate: number | null;
  ratePct: number | null;
  enough: boolean;
}

export interface PracticeSummary {
  /** 全部记录里「有作答/未完成」的天数 */
  activeDays: number;
  firstKey: string | null;
  lastKey: string | null;
  /** 新格式（记了题型与对错）的合计 —— 正确率只用它 */
  total: PracticeBucket & { rate: number | null; ratePct: number | null; enough: boolean };
  /** 旧格式只有次数的合计：只用于说明「有多少次没进正确率」，不进任何分母 */
  legacyA: number;
  byType: TypeStat[];
  /** 最近 7 天（含今天） */
  last7: WindowStat;
  /** 前 7 天（today-13 ~ today-7），趋势的对照窗口 */
  prev7: WindowStat;
  trend: {
    /** 两个窗口都够样本才给方向 */
    direction: 'up' | 'down' | 'flat' | 'unknown';
    /** 变化量（百分点，整数）；unknown 时为 null */
    deltaPp: number | null;
  };
  /** 样本量达标且正确率最低的题型；没有任何题型达标时为 null */
  lowest: TypeStat | null;
  /** 最低题型与整体正确率的差（百分点，负数=更低）；任一条件不满足为 null */
  gapPp: number | null;
  /** 样本不足（0 < a < MIN_SAMPLE）的题型，供页面显式提示 */
  thinTypes: TypeStat[];
}

function windowStat(log: PracticeLog, from: string, to: string): WindowStat {
  const acc = { a: 0, c: 0, x: 0, days: 0 };
  for (const [key, day] of Object.entries(log)) {
    if (key < from || key > to) continue;
    if (day.a > 0 || day.x > 0) acc.days += 1;
    // 旧格式只有次数、没有对错 ⇒ 不进正确率的分子分母
    if (day.legacy) continue;
    acc.a += day.a;
    acc.c += day.c;
    acc.x += day.x;
  }
  const enough = acc.a >= MIN_SAMPLE;
  const rate = enough ? acc.c / acc.a : null;
  return {
    ...acc,
    from,
    to,
    rate,
    ratePct: rate === null ? null : Math.round(rate * 100),
    enough
  };
}

/**
 * 汇总（全部记录 + 最近/前 7 天 + 结论所需的最低题型）。
 * @param today 注入「今天」便于断言/截图（默认真实今天）
 */
export function summarize(log: PracticeLog, today: Date = new Date()): PracticeSummary {
  const keys = Object.keys(log).sort();
  const byType: TypeStat[] = [];
  const total = { a: 0, c: 0, x: 0, legacyA: 0 };

  for (const type of PRACTICE_TYPE_ORDER) {
    const acc = { a: 0, c: 0, x: 0 };
    for (const day of Object.values(log)) {
      if (day.legacy) continue;
      const b = day.t[type];
      if (!b) continue;
      acc.a += b.a;
      acc.c += b.c;
      acc.x += b.x;
    }
    const enough = acc.a >= MIN_SAMPLE;
    const rate = enough ? acc.c / acc.a : null;
    byType.push({
      ...acc,
      type,
      track: PRACTICE_TYPE_TRACK[type],
      rate,
      ratePct: rate === null ? null : Math.round(rate * 100),
      enough
    });
  }

  let activeDays = 0;
  for (const day of Object.values(log)) {
    if (day.a > 0 || day.x > 0) activeDays += 1;
    if (day.legacy) {
      total.legacyA += day.a;
      continue;
    }
    total.a += day.a;
    total.c += day.c;
    total.x += day.x;
  }

  const enough = total.a >= MIN_SAMPLE;
  const totalRate = enough ? total.c / total.a : null;
  const { legacyA, ...typedTotal } = total;

  const last7 = windowStat(log, dayKeyOffset(today, -6), localDateKey(today));
  const prev7 = windowStat(log, dayKeyOffset(today, -13), dayKeyOffset(today, -7));

  let direction: 'up' | 'down' | 'flat' | 'unknown' = 'unknown';
  let deltaPp: number | null = null;
  if (last7.ratePct !== null && prev7.ratePct !== null) {
    deltaPp = last7.ratePct - prev7.ratePct;
    direction = deltaPp > 0 ? 'up' : deltaPp < 0 ? 'down' : 'flat';
  }

  const ranked = byType
    .filter((s) => s.enough && s.rate !== null && s.a > 0)
    .sort((x, y) => (x.rate! - y.rate!) || (y.a - x.a));
  const lowest = ranked.length ? ranked[0] : null;
  const totalPct = totalRate === null ? null : Math.round(totalRate * 100);
  const gapPp = lowest && lowest.ratePct !== null && totalPct !== null ? lowest.ratePct - totalPct : null;

  return {
    activeDays,
    firstKey: keys[0] ?? null,
    lastKey: keys[keys.length - 1] ?? null,
    total: {
      ...typedTotal,
      rate: totalRate,
      ratePct: totalPct,
      enough
    },
    legacyA,
    byType,
    last7,
    prev7,
    trend: { direction, deltaPp },
    lowest,
    gapPp,
    thinTypes: byType.filter((s) => s.a > 0 && !s.enough)
  };
}

/** 某一天的明细（没有记录返回 null；旧格式的 c 不可信，用 legacy 标出） */
export function dayDetail(log: PracticeLog, key: string): PracticeDay | null {
  return log[key] ?? null;
}
