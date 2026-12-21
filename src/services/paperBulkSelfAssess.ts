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
 * 把「接线专用精简产物」（`paperBulkSelfAssess.json`）翻译成自评页认识的 `SubjectivePaper`
 * 形状（与 `paperMultiSelfAssess` 同一套模型）。
 *
 * ⚠ **为什么读的是精简产物，而不是完整抽取产物**：
 *   完整产物 `paperBulkMarkPoints.json` 已 12.75 MB（加给分点明细后更大），
 *   里面大部分是审计字段（problems / triedModes / source 明细 …）。
 *   ⚠ 客户端一旦 `import` 它，**整份 JSON 会打进 H5 bundle** ⇒ 每个用户首屏都背十几 MB。
 *   ⇒ 派生脚本 `.tools/derive-paper-bulk-selfassess.mjs` 裁出接线用的字段；
 *   未被 import 的完整产物**不进 bundle**（这正是之前它放在 src/data 却没拖慢包体的原因）。
 *
 * ## 判定只有一份（AGENTS.md 规则 18）
 *
 * 「能不能进自评链路」（官方总分对账 / 站内有题面副本 / key 形态合法）判在
 * `.tools/lib/paper-bulk-selfassess.mjs`，**派生时**执行 ⇒ 客户端拿到的已经是筛过的集合。
 * ⇒ 本模块**只做查表与展示层构造**，不重复实现一遍判据（两套口径迟早分叉）。
 *
 * ## key 命名（必须与 `subjectiveKeyFromUrl` 的正则对齐）
 *
 * 批量抽取产物按 **ms key** 登记（`0500_m23_ms_12`）⇒ 自评卷按 **qp key** 登记
 * （`0500_m23_qp_12`）。而真题索引（`src/data/papers.json` 的 `cie` 板）里的 qp 直链形如
 * `https://pastpapers.papacambridge.com/.../0500_m23_qp_12.pdf`
 * ⇒ `subjectiveKeyFromUrl` 的正则 `(\d{4}_[smw]\d{2}_qp_\d{1,2})\.pdf` 正好解析出同一个 key
 * ⇒ 列表页入口（`PaperLibrary` 的 `hasSubjectivePaperUrl(row.qp)`）**自动出现**，
 *    不需要改动被并行会话占用的列表页组件。
 */

import rawSelfAssess from '@/data/paperBulkSelfAssess.json';
import type {
  SubjectiveGroup,
  SubjectivePaper,
  SubjectiveUnit
} from '@/services/paperSubjective';

/* ------------------------------------------------------------------ *
 * 精简产物（我们只取需要的字段）
 * ------------------------------------------------------------------ */

/**
 * 接线产物里的**给分点**（wire 形态）：固定三元组 `[官方码, 分值, 说明]`。
 *
 * ⚠ 2026-12-21 瘦身（实测）：全量 93534 个给分点写成对象 `{code,mark,text}`
 *   时，键名本身要 1.31 MB（产物 7.897 → 6.587 MB）⇒ 改紧凑三元组。
 *   官方码为空时写空串（不再省略字段）—— 三元组里省不下 10 字节，但形状统一好解码。
 */
type WirePointTuple = [string, number, string];

/** 解码后的给分点（客户端内部形状）。 */
interface WirePoint {
  /** 官方给分点编号（M1/A1/B2…）；「每行一个分值」型官方没有编号 ⇒ 空串 */
  code?: string;
  mark: number;
  text?: string;
}

interface WirePart {
  no: string;
  /**
   * 该小问的官方总分。
   * ⚠ 有给分点明细（`points.length > 0`）时接线产物会**省略**它（== Σ各给分点分值；
   *   瘦身 ~0.9 MB bundle）⇒ 缺省时由 `bulkPartTotals()` 从 `points` 求和。
   */
  totalMark?: number;
  points: WirePointTuple[];
}

interface WireRecord {
  key: string;
  declaredTotal?: number;
  /** 每小问的官方总分 */
  partTotals?: { no: string; totalMark: number }[];
  /** 每小问的给分点**明细**（没有 ⇒ 该小问只能整题给分） */
  pointsDetail?: WirePart[];
  /**
   * 整卷的「整题给分形态」（官方 ms **本身**只印到某一级 ⇒ 按它分说法；缺省 ⇒ 是我们没抽到逐点）：
   *   `question` 只印到题级｜`part` 只印到 Part 级｜`band` 只印到档级（等级档）｜`answer-table` 官方答案表。
   */
  wholeForm?: 'question' | 'part' | 'band' | 'answer-table';
  qpUrl?: string;
  /**
   * 评分标准直链。
   * ⚠ 2026-12-21 瘦身：能由 `qpUrl` **无歧义派生**（`_qp_` → `_ms_`）时产物**省略**这个字段
   *   （实测 3456/3502 份，省 0.35 MB）⇒ 客户端由 `bulkMsUrl()` 派生。
   * ⚠ 字段**存在但为空串** = 「这份卷没有 ms 直链」⇒ 不许派生（派生出来的地址没登记过）。
   */
  msUrl?: string;
}

const RECORDS = ((rawSelfAssess as unknown as { papers?: WireRecord[] }).papers || []) as WireRecord[];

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

/* ------------------------------------------------------------------ *
 * 判定纯函数（门禁直接调用；变异打在这里）
 * ------------------------------------------------------------------ */

/**
 * 一份卷能不能进自评链路（**官方总分对账**）。
 *
 * 纯函数。判据：
 *   ① 封面声明的总分 > 0；
 *   ② **独立重算** Σ各小问官方总分 == 封面声明的总分。
 *
 * ⚠ 为什么要重算：产物里的 `sumPartTotals` 是抽取器自己写的，
 *   万一抽取器算错，这里就跟着错 ⇒ 站内会给出「看起来能打分、其实不准」的分数。
 */
/**
 * 每小问官方总分的投影（纯函数）。
 *
 * ⚠ 接线产物在**有给分点明细**时不再重复写 `partTotals`
 *   （它与 `pointsDetail` 的 no/totalMark 完全一致，实测 0 冲突；省 ~1.8 MB bundle 体积）
 *   ⇒ 缺省时从 `pointsDetail` 取。
 * ⚠ 有给分点明细的单元**省略** `totalMark`（它就是各给分点分值之和，实测全部相等）
 *   ⇒ 缺省时从 `points` 求和（省 ~0.9 MB bundle 体积）。
 */
export function bulkPartTotals(record: WireRecord | null | undefined): { no: string; totalMark: number }[] {
  if (!record) return [];
  if (Array.isArray(record.partTotals) && record.partTotals.length) return record.partTotals;
  const detail = Array.isArray(record.pointsDetail) ? record.pointsDetail : [];
  return detail.map((p) => ({
    no: String(p.no),
    totalMark: Number.isFinite(Number(p.totalMark))
      ? Number(p.totalMark)
      : (p.points || []).reduce((a, x) => a + (Number(x[1]) || 0), 0)
  }));
}

/**
 * 评分标准（ms）直链（纯函数；门禁直接调用）。
 *
 * ⚠ 产物里的 `msUrl` **可能缺省**（能由 `qpUrl` 无歧义派生时省略，省 bundle 体积）
 *   ⇒ 缺省时按 `qpUrl.replace('_qp_','_ms_')` 派生。
 * ⚠ 产物里 `msUrl` **存在但为空串** = 这份卷没有登记 ms 直链 ⇒ **不许派生**（派生出来的地址没登记过）。
 */
export function bulkMsUrl(record: WireRecord | null | undefined): string {
  if (!record) return '';
  if (typeof record.msUrl === 'string') return record.msUrl;
  const qp = String(record.qpUrl || '');
  return qp ? qp.replace('_qp_', '_ms_') : '';
}

export function bulkPaperUsable(record: WireRecord | null | undefined): boolean {
  if (!record) return false;
  const declared = Number(record.declaredTotal);
  if (!Number.isFinite(declared) || declared <= 0) return false;
  const parts = bulkPartTotals(record);
  if (!parts.length) return false;
  const sum = parts.reduce((a, p) => a + (Number(p && p.totalMark) || 0), 0);
  return sum === declared;
}

/* ------------------------------------------------------------------ *
 * 展示层纯函数（门禁直接调用；变异打在这里）
 * ------------------------------------------------------------------ */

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
 * 抽取产物里某个小问的**给分点明细**。
 *
 * ⚠ **不能按「有没有官方编号」过滤**（2026-12-18 实测踩过）：
 *   官方 ms 有两大类逐点给分形态 ——
 *   ① 「给分码」型（\`Question|Answer|Marks|Guidance\`，Marks 列是 \`M1\`/\`A1\`/\`B2\`，172 份）；
 *   ② 「每行分值」型（同四列，但 Marks 列是**这一行答案值几分**的裸数字，1524 份）。
 *   ② 官方**同样是逐点给分**，只是**没有给分点编号** ⇒ 按编号过滤会把它们全丢掉
 *   ⇒ 卷子明明能逐点自评，却退化成「整题给分」（用户看到的就变成「官方没逐点给分」）。
 *   ⇒ 只丢**既无分值又无说明**的空点。
 */
export function bulkPartPoints(record: WireRecord | null | undefined, no: string): WirePoint[] {
  const detail = Array.isArray(record?.pointsDetail) ? (record!.pointsDetail as WirePart[]) : [];
  const hit = detail.find((p) => p && String(p.no) === String(no));
  if (!hit || !Array.isArray(hit.points)) return [];
  return (hit.points as WirePointTuple[])
    /* 只留**有官方分值**的点：
     *   ① 分值 0 的点是**噪声**（实测 9093/12 m24 的表头行 `marks 0 marks` 被当成给分点）
     *      ⇒ 勾了也不得分，留着只会让用户以为漏了点；
     *   ② 分值 > 0 但没有官方编号 ⇒ 官方「每行一个分值」型，**必须保留**（见上方注释）。 */
    .filter((p) => Array.isArray(p) && Number(p[1]) > 0)
    .map((p) => ({ code: String(p[0] || '').trim(), mark: Number(p[1]) || 0, text: String(p[2] || '') }));
}

/**
 * 整题给分的**原因文案**（纯函数；门禁直接调用）。
 *
 * ⚠ 不是所有整题给分都因为「我们没抽到逐点」：
 *   · 官方 ms **本来就只印到** 题级（`[Total: N]` / qp 选答组）/ Part 级 / 档级（等级档）
 *   · 或官方是**答案表**（客观题）
 * ⇒ 按 `record.wholeForm` 分说法；没有该字段才说「还没拿到逐点分值」。
 * ⚠ 不许说「官方没给逐点分值」（门禁 E4 钉住）。
 */
export function bulkWholeReason(record: WireRecord | null | undefined): string {
  const form = record ? record.wholeForm : undefined;
  if (form === 'question') return '这份卷的官方 ms 只印到**题级**总分 ⇒ 只能整题给分。';
  if (form === 'part') return '这份卷的官方 ms 只印到 **Part 级**满分 ⇒ 只能整题给分。';
  if (form === 'band') return '这份卷的官方 ms 只印到**档级**（等级档）⇒ 只能整题给分。';
  if (form === 'answer-table') return '这份卷的官方 ms 是**答案表**（客观题）⇒ 整题给分。';
  return '本站自动抽取还没拿到这一小问的**逐点分值** ⇒ 只能整题给分（官方 ms 是逐点给分的）。';
}

/**
 * 自评单元：一个小问 = 一个单元。
 *
 * 纯函数。官方给了逐点分值 ⇒ `pointKind: 'code'`（页面逐点勾选）；
 * 没给（我们没抽到 / 官方只印到某一级）⇒ `pointKind: 'single'`（页面整题给分）并**写明原因**。
 */
export function bulkUnitOf(record: WireRecord, no: string, totalMark: number): SubjectiveUnit | null {
  const mark = Number(totalMark) || 0;
  if (mark <= 0) return null;
  const points = bulkPartPoints(record, no);
  const hasPoints = points.length > 0;
  /** 官方 ms 有没有给分点编号（M1/A1…）；「每行一个分值」型的官方**没有**编号 */
  const coded = points.some((p) => p.code);
  return {
    no: String(no),
    group: bulkGroupOf(no),
    mark,
    cap: mark,
    pointKind: hasPoints ? 'code' : 'single',
    pointReason: hasPoints ? '' : bulkWholeReason(record),
    pointGroups: [{ id: 'g0', cap: mark }],
    points: points.map((p) => ({
      code: p.code || '',
      mark: p.mark,
      text: String(p.text || ''),
      group: 'g0'
    })),
    text: '',
    criteria:
      hasPoints && !coded
        ? '这一卷的官方 ms 是「每行一个分值」型：官方**逐点给分**，但没有给分点编号 ⇒ 下面每一行就是官方的一个给分点。'
        : ''
  };
}

/**
 * 自评卷 key 的形态：`0500_m23_qp_12` ⇒ 科目号 / 季 / 组件 / 年。
 *
 * 纯函数（展示层）。
 */
export function parseBulkKey(key: string): { code: string; season: string; component: string; year: number } | null {
  const m = /^(\d{4})_([smw])(\d{2})_qp_(\d{1,2})$/.exec(String(key || '').trim());
  if (!m) return null;
  return {
    code: m[1],
    season: `${m[2]}${m[3]}`,
    component: m[4],
    year: 2000 + Number(m[3])
  };
}

/**
 * 接线精简产物 → 自评卷列表。
 *
 * 纯函数（门禁用构造输入直接调用）。这里**只做查表与展示层构造**：
 * 「能不能进链路」的判定在 `.tools/lib/paper-bulk-selfassess.mjs`（派生时已判）。
 */
export function buildBulkSelfAssessPapers(records: WireRecord[]): SubjectivePaper[] {
  const out: SubjectivePaper[] = [];
  for (const rec of records || []) {
    if (!rec || !rec.key) continue;
    /* ① 官方总分对账通过才进（判定唯一一份：就在这里） */
    if (!bulkPaperUsable(rec)) continue;
    const parts = parseBulkKey(rec.key);
    if (!parts) continue;
    /* ② 没有题面副本 ⇒ 用户点进来啥也看不到 ⇒ 不进链路 */
    if (!rec.qpUrl) continue;

    const units: SubjectiveUnit[] = [];
    for (const p of bulkPartTotals(rec)) {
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

    out.push({
      key: rec.key,
      layout: 'text',
      title: `${subjectName} ${parts.code}/${parts.component}（${parts.year} 年 ${months}）`,
      subjectCode: parts.code,
      subjectName,
      level,
      season: parts.season,
      component: parts.component,
      qpUrl: String(rec.qpUrl || ''),
      msUrl: bulkMsUrl(rec),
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
const BULK_PAPERS = buildBulkSelfAssessPapers(RECORDS);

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
