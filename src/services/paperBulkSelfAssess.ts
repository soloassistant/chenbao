/**
 * services/paperBulkSelfAssess —— **批量自托管 ms** 的「看题 + 自评」数据源（接线层）。
 *
 * ## 为什么要有这一层（2026-12-18 实测出来的真瓶颈）
 *
 * 之前的链路断在这里：
 *
 *   · `.tools/extract-ms-mark-points-bulk.mjs` 批量抽出 **2463 份**卷的官方给分点，
 *     产物落盘在 `src/data/paperBulkMarkPoints.json`；
 *   · 但 `src/` 全仓**没有任何消费者**读它 ⇒ 抽出来的东西站内**一份都用不上**；
 *   · 站内真正能逐点自评的只有 `paperSubjectivePapers.json` 的 22 份 +
 *     `paperMarkSchemes.json`（多体系）那份 ⇒ **33 份**。
 *
 * ⇒ 「抽取覆盖率」和「站内能答」是两件事。接线的活儿就是**把前者变成后者**。
 *
 * ## 这一层做什么
 *
 * 把批量抽取产物翻译成自评页认识的 `SubjectivePaper` 形状（与 `paperMultiSelfAssess`
 * 同一套模型），并按下面三条硬纪律过滤：
 *
 *   1. **官方总分对账通过**才进（`ok === true` 且 Σ小问官方总分 == 封面声明总分）；
 *   2. **站内有题面副本**才进（`paperBuiltinBulk.json` 里必须有对应的 `qp` 条目）——
 *      否则用户点进来啥也看不到；
 *   3. **逐点给分点**存在时按点勾选；不存在时**整题给分**并**写明原因**
 *      （不给「官方没给分点」这种假话：官方给了，是我们还没抽到）。
 *
 * ## key 命名（必须与 `subjectiveKeyFromUrl` 的正则对齐）
 *
 * 批量抽取产物的 key 是 **ms 的** key：`0500_m23_ms_12`
 * ⇒ 自评卷 key 是 **qp 的** key：`0500_m23_qp_12`
 *
 * 而真题索引（`src/data/papers.json` 的 `cie` 板）里的 qp 直链形如
 * `https://pastpapers.papacambridge.com/.../0500_m23_qp_12.pdf`
 * ⇒ `subjectiveKeyFromUrl` 的正则 `(\d{4}_[smw]\d{2}_qp_\d{1,2})\.pdf` 正好解析出同一个 key
 * ⇒ 列表页入口（`PaperLibrary` 的 `hasSubjectivePaperUrl(row.qp)`）**自动出现**，
 *    不需要改动被并行会话占用的列表页组件。
 *
 * ## 判定逻辑是纯函数
 *
 * 判定（能不能进链路 / key 怎么映射 / 大题怎么分组）都在下面的纯函数里，
 * 门禁 `.tools/verify-paper-bulk-selfassess.mjs` 用 esbuild 打包后**直接调用**它们，
 * 变异则打在这些函数上（AGENTS.md 规则 18）。
 */

import rawPoints from '@/data/paperBulkMarkPoints.json';
import rawRegistry from '@/data/paperBuiltinBulk.json';
import rawBuiltin from '@/data/paperBuiltin.json';
import type {
  SubjectiveGroup,
  SubjectivePaper,
  SubjectiveUnit
} from '@/services/paperSubjective';

/* ------------------------------------------------------------------ *
 * 批量抽取产物（我们只取需要的字段）
 * ------------------------------------------------------------------ */

interface BulkPoint {
  code: string;
  mark: number;
  text?: string;
}

interface BulkPart {
  no: string;
  totalMark: number;
  points: BulkPoint[];
}

interface BulkRecord {
  key: string;
  ok?: boolean;
  mode?: string;
  reason?: string;
  detail?: string;
  declaredTotal?: number;
  sumPartTotals?: number;
  matchedParts?: number;
  /** 每小问的官方总分 + 给分点数量（抽取产物的既有字段） */
  partTotals?: { no: string; totalMark: number; points: number }[];
  /** 每小问的给分点**明细**（2026-12-18 起落盘；缺这份 ⇒ 只能整题给分） */
  pointsDetail?: BulkPart[];
  source?: { url?: string; path?: string; host?: string };
}

interface BulkRegistryItem {
  key: string;
  role?: string;
  url?: string;
  path?: string;
  bytes?: number;
  sha256?: string;
  sourceHost?: string;
}

const RECORDS = ((rawPoints as unknown as { papers?: BulkRecord[] }).papers || []) as BulkRecord[];
/**
 * 站内副本登记 = **批量自托管**（`paperBuiltinBulk.json`）+ **CAIE 官方原件**（`paperBuiltin.json`）。
 *
 * ⚠ 两份都要读（2026-12-18 实测踩过）：只读 bulk 会漏掉官方原件那批卷
 * （实测 37 份抽取成功、28 份站内有 qp 副本，却因没登记而不进链路）。
 */
const REGISTRY = [
  ...(((rawRegistry as unknown as { items?: BulkRegistryItem[] }).items || []) as BulkRegistryItem[]),
  ...(((rawBuiltin as unknown as { items?: BulkRegistryItem[] }).items || []) as BulkRegistryItem[])
];

/** 站内副本登记 → key → 条目（题面副本与评分标准副本各一份索引）。 */
const QP_ITEMS = new Map<string, BulkRegistryItem>();
const MS_ITEMS = new Map<string, BulkRegistryItem>();
for (const it of REGISTRY) {
  if (!it || !it.key) continue;
  if (it.role === 'qp') QP_ITEMS.set(it.key, it);
  if (it.role === 'ms') MS_ITEMS.set(it.key, it);
}

/* ------------------------------------------------------------------ *
 * 科目 / 学段映射（只写**已核实**的；核实不到的一律写科目号本身）
 * ------------------------------------------------------------------ */

/**
 * CAIE 科目号 → 中文科目名 + 学段。
 *
 * ⚠ 只列**已核实**的（来源：`src/data/paperBuiltin.json` 里 CAIE 官方原件登记的
 * `code` / `subjectName` / `level` 字段，共 10 个科目号）。
 * ⚠ **8693 不在已核实表里** ⇒ 科目名**未能核实** ⇒ 界面上写科目号本身，不编名字。
 */
const CAIE_SUBJECTS: Record<string, { name: string; level: string }> = {
  '0500': { name: '英语', level: 'IGCSE' },
  '0580': { name: '数学', level: 'IGCSE' },
  '0610': { name: '生物', level: 'IGCSE' },
  '0620': { name: '化学', level: 'IGCSE' },
  '0625': { name: '物理', level: 'IGCSE' },
  '9093': { name: '英语', level: 'A Level' },
  '9700': { name: '生物', level: 'A Level' },
  '9701': { name: '化学', level: 'A Level' },
  '9702': { name: '物理', level: 'A Level' },
  '9709': { name: '数学', level: 'A Level' }
};

/** 考季 → 月份措辞（`m` = 3 月考季 / `s` = 5、6 月考季 / `w` = 10、11 月考季）。 */
const SEASON_MONTHS: Record<string, string> = {
  m: '3 月',
  s: '5/6 月',
  w: '10/11 月'
};

/**
 * 自评卷的 key 形态：`0500_m23_qp_12`
 * ⇒ 科目号 `0500`、季 `m23`、组件 `12`。
 */
export interface BulkKeyParts {
  code: string;
  season: string;
  component: string;
  year: number;
}

export function parseBulkKey(key: string): BulkKeyParts | null {
  const m = /^(\d{4})_([smw])(\d{2})_qp_(\d{1,2})$/.exec(String(key || '').trim());
  if (!m) return null;
  return {
    code: m[1],
    season: `${m[2]}${m[3]}`,
    component: m[4],
    year: 2000 + Number(m[3])
  };
}

/* ------------------------------------------------------------------ *
 * 判定纯函数（门禁直接调用；变异打在这里）
 * ------------------------------------------------------------------ */

/**
 * ms 的 key → qp 的 key。
 *
 * 纯函数：给分点产物按 ms key 登记，站内副本按 qp key 登记，
 * 两者只差一个角色段（`_ms_` / `_qp_`）。
 */
export function bulkQpKey(msKey: string): string {
  const raw = String(msKey || '').trim();
  if (!raw) return '';
  if (raw.includes('_ms_')) return raw.replace('_ms_', '_qp_');
  return raw;
}

/**
 * 一份卷能不能进自评链路（第一道：官方总分对账）。
 *
 * 纯函数。判据：
 *   ① 抽取产物自己标了 `ok === true`；
 *   ② 封面声明的总分 > 0；
 *   ③ Σ各小问官方总分 == 封面声明的总分（**独立重算一遍**，不信产物自报的 sum）。
 *
 * ⚠ 为什么要重算：产物里的 `sumPartTotals` 是抽取器自己写的，
 *   万一抽取器算错，这里就跟着错 ⇒ 站内会给出「看起来能打分、其实不准」的分数。
 */
export function bulkPaperUsable(record: BulkRecord | null | undefined): boolean {
  if (!record || record.ok !== true) return false;
  const declared = Number(record.declaredTotal);
  if (!Number.isFinite(declared) || declared <= 0) return false;
  const parts = Array.isArray(record.partTotals) ? record.partTotals : [];
  if (!parts.length) return false;
  const sum = parts.reduce((a, p) => a + (Number(p?.totalMark) || 0), 0);
  return sum === declared;
}

/**
 * 抽取产物里某个小问的**给分点明细**（2026-12-18 起才有；早先的产物没有这个字段）。
 *
 * 纯函数。返回空数组 = 没抽到明细（⇒ 该小问只能整题给分）。
 */
export function bulkPartPoints(record: BulkRecord | null | undefined, no: string): BulkPoint[] {
  const detail = Array.isArray(record?.pointsDetail) ? (record!.pointsDetail as BulkPart[]) : [];
  const hit = detail.find((p) => p && String(p.no) === String(no));
  if (!hit || !Array.isArray(hit.points)) return [];
  return hit.points
    .filter((p) => p && typeof p.code === 'string' && p.code.trim())
    .map((p) => ({ code: p.code.trim(), mark: Number(p.mark) || 0, text: String(p.text || '') }));
}

/**
 * 大题号 = 小问号里的**数字前缀**（`1(a)(i)` → `1`；`3` → `3`）。
 *
 * 纯函数。没有数字前缀的小问（官方偶尔有 `Total` 之类）⇒ 归到它自己。
 */
export function bulkGroupOf(no: string): string {
  const raw = String(no || '').trim();
  const m = /^(\d+)/.exec(raw);
  return m ? m[1] : raw;
}

/**
 * 自评单元：一个小问 = 一个单元。
 *
 * 纯函数。官方给了逐点分值 ⇒ `pointKind: 'code'`（页面逐点勾选）；
 * 没给（我们没抽到）⇒ `pointKind: 'single'`（页面整题给分）并**写明原因**。
 */
export function bulkUnitOf(record: BulkRecord, no: string, totalMark: number): SubjectiveUnit | null {
  const mark = Number(totalMark) || 0;
  if (mark <= 0) return null;
  const points = bulkPartPoints(record, no);
  const hasPoints = points.length > 0;
  return {
    no: String(no),
    group: bulkGroupOf(no),
    mark,
    cap: mark,
    pointKind: hasPoints ? 'code' : 'single',
    pointReason: hasPoints
      ? ''
      : '本站自动抽取只拿到了这一小问的官方总分，**没拿到逐点给分点** ⇒ 只能整题给分（官方是给了逐点分的）。',
    pointGroups: [{ id: 'g0', cap: mark }],
    points: points.map((p) => ({
      code: p.code,
      mark: p.mark,
      text: String(p.text || ''),
      group: 'g0'
    })),
    text: '',
    criteria: ''
  };
}

/**
 * 批量抽取产物 → 自评卷列表。
 *
 * 纯函数（门禁用构造输入直接调用）。三道过滤：
 *   ① 官方总分对账通过（`bulkPaperUsable`）；
 *   ② 站内**有题面副本**（`paperBuiltinBulk.json` 里有同 key 的 `qp` 条目）；
 *   ③ 能解析出 key（科目号/季/组件）。
 */
export function buildBulkSelfAssessPapers(
  records: BulkRecord[],
  registry: BulkRegistryItem[]
): SubjectivePaper[] {
  const qpItems = new Map<string, BulkRegistryItem>();
  const msItems = new Map<string, BulkRegistryItem>();
  for (const it of registry || []) {
    if (!it || !it.key) continue;
    if (it.role === 'qp') qpItems.set(it.key, it);
    if (it.role === 'ms') msItems.set(it.key, it);
  }
  const out: SubjectivePaper[] = [];
  for (const rec of records || []) {
    if (!bulkPaperUsable(rec)) continue;
    const qpKey = bulkQpKey(rec.key);
    if (!qpKey) continue;
    const parts = parseBulkKey(qpKey);
    if (!parts) continue;
    const qp = qpItems.get(qpKey);
    /* 站内没有题面副本 ⇒ 用户点进来啥也看不到 ⇒ 不进链路 */
    if (!qp) continue;

    const units: SubjectiveUnit[] = [];
    for (const p of rec.partTotals || []) {
      const unit = bulkUnitOf(rec, p.no, p.totalMark);
      if (unit) units.push(unit);
    }
    if (!units.length) continue;

    /* 大题 = 小问号数字前缀聚合 */
    const groupMap = new Map<string, SubjectiveGroup>();
    for (const u of units) {
      const g = u.group || u.no;
      const cur = groupMap.get(g);
      if (cur) cur.mark += u.mark;
      else groupMap.set(g, { no: g, mark: u.mark });
    }

    const subject = CAIE_SUBJECTS[parts.code];
    const subjectName = subject ? subject.name : parts.code;
    const level = subject ? subject.level : '';
    const months = SEASON_MONTHS[parts.season.charAt(0)] || '';
    /* 评分标准原件的直链：优先站内副本登记（更权威），退回抽取产物自带的来源 URL。 */
    const msItem = msItems.get(rec.key);
    const msUrl = String((msItem && msItem.url) || rec.source?.url || '');

    out.push({
      key: qpKey,
      layout: 'text',
      title: `${subjectName} ${parts.code}/${parts.component}（${parts.year} 年 ${months}）`,
      subjectCode: parts.code,
      subjectName,
      level,
      season: parts.season,
      component: parts.component,
      qpUrl: String(qp.url || ''),
      msUrl,
      maxMark: Number(rec.declaredTotal) || 0,
      /* 时长：多体系卷的官方时长**未能核实** ⇒ 不显示（显示「0 分钟」是假信息）。 */
      durationMin: 0,
      groups: [...groupMap.values()],
      questions: units
    });
  }
  return out;
}

/** 构建一次就够（模块级常量，避免每次渲染重建）。 */
const BULK_PAPERS = buildBulkSelfAssessPapers(RECORDS, REGISTRY);

/** 批量自托管卷的自评列表。 */
export function listBulkSelfAssessPapers(): SubjectivePaper[] {
  return BULK_PAPERS;
}

/** 按 key 取一份批量自托管卷（取不到 ⇒ null）。 */
export function getBulkSelfAssessPaper(key: string | null | undefined): SubjectivePaper | null {
  const k = String(key || '').trim();
  if (!k) return null;
  return BULK_PAPERS.find((p) => p.key === k) || null;
}

/** 批量自托管卷是否在自评链路里。 */
export function hasBulkSelfAssessPaper(key: string | null | undefined): boolean {
  return getBulkSelfAssessPaper(key) !== null;
}
