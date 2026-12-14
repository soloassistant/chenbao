/**
 * 外链自托管台账（2026-12-14）。
 *
 * ## 要保证的一件事
 *
 * 产品里**每一条指向站外的真题链接**，都必须落到下面两种状态之一：
 *
 *   ① 已自托管（hosted）：站内有一份副本，登记里写明本地路径 + 字节 + sha256；
 *   ② 已登记缺口（gap）：**写明为什么做不到**（原因 + 证据 + 复核到期日）。
 *
 * **没有第三种状态** —— 既没副本、也没登记，就是缺陷（门禁判红）。
 * 这条是本仓「外链要内置，做不到要如实登记」纪律的**机器化**：靠人记台账必然漏。
 *
 * ## 为什么按「槽位（slot）」而不是按「链接」记账
 *
 * 一条 session 有两个槽位：`qp`（题面）与 `ms`（评分标准）。
 * 实测存在三种**没有 URL** 的槽位，必须单独记账，否则它们会从统计里蒸发：
 *
 *   · IB 全部 53 条 session 的 `ms` 是空串 —— 源站就没有评分标准；
 *   · CAIE 27 条、��考 12 条的 `ms` 同理；
 *   · 高考有 21 组 session 的 `qp` 与 `ms` 指向**同一个 URL**（登记内容相同，
 *     不是两份材料 ⇒ 不该按两份缺口算）。
 *
 * ⇒ 记账单位 = **槽位**（board + 学科 + 单元 + 年月 + 标记 + 角色）。
 *
 * ## 为什么判定逻辑放共享纯函数
 *
 * 门禁（`.tools/verify-paper-selfhost.mjs`）与产品侧（纸库页要显示「站内没有副本 + 原因」）
 * 必须用**同一份**判定，否则会出现「门禁说绿、产品说缺」的分裂。
 * 本文件零 I/O、零副作用，可被 esbuild 直接打包给门禁调用。
 */
import type { ExamSystem } from '@/types/questionBank';

/** 槽位的角色 */
export type PaperRole = 'qp' | 'ms';

/** 缺口原因闭集（新增要在这里登记，并写清处置方向） */
export type PaperGapReason =
  /** 索引里这个槽位根本没有链接（如 IB 的 session 没有 ms 字段） */
  | 'no-source-url'
  /** qp 与 ms 指向同一个 URL（登记内容重复，不是两份材料） */
  | 'same-url-as-qp'
  /** 源站明文禁止再托管（副本里写着「禁止镜像/再托管」且可追溯）⇒ 内置本身不合规 */
  | 'license-forbids-rehosting'
  /** 体量超出发布预算（整板/整角色的量级问题，不是逐条抓取失败） */
  | 'volume-over-budget'
  /** 抓取失败：源站拒绝 / 超时 / 返回非 PDF */
  | 'fetch-failed'
  /** 源站没有给出该文件（404 级别的确定不存在） */
  | 'source-not-found';

/** 缺口原因闭集（供门禁核对，禁止出现闭集外的值） */
export const PAPER_GAP_REASONS: readonly PaperGapReason[] = [
  'no-source-url',
  'same-url-as-qp',
  'license-forbids-rehosting',
  'volume-over-budget',
  'fetch-failed',
  'source-not-found'
];

/**
 * 槽位身份（**槽位**与**逐条缺口登记**共有的字段）。
 *
 * 为什么单独抽一个类型：缺口登记条目不需要 `url`（它登记的是「这个槽位没链接」这件事本身），
 * 但两者的**连接键**必须完全一致 ⇒ 键的入参用这个窄类型，两边都能传。
 */
export interface PaperSlotIdentity {
  board: string;
  subjectId: string;
  unit: string;
  unitBase: string;
  year: number;
  month: number;
  tag: string | null;
  role: PaperRole;
}

/** 一个槽位（一条 session 的一个角色） */
export interface PaperSlot extends PaperSlotIdentity {
  /** 索引里的外链；`null` = 索引里就没有这个角色的链接 */
  url: string | null;
}

/** 站内副本登记里的一条 */
export interface HostedCopy {
  /** 索引里的外链（判定的连接键） */
  url: string;
  /** 站内副本的本地路径（相对发布目录）；图片型是页清单的目录前缀 */
  path: string;
  /** 副本字节数（图片型 = 全部页之和） */
  bytes: number;
  /** 副本内容指纹（用于复核副本没被换掉） */
  sha256: string;
  /** 该副本对应的板（用于统计） */
  board?: string;
  /** 原件形态：pdf 单文件 / image 多张图 / html-pdf（HTML 页转 PDF） */
  kind?: 'pdf' | 'image' | 'html-pdf';
  /** 副本登记里的 key（可审计） */
  key?: string;
}

/** 逐条登记的缺口 */
export interface PaperGapEntry extends PaperSlotIdentity {
  reason: PaperGapReason;
  /** 人读的说明（缺口为什么存在） */
  detail: string;
  /** 复核到期日（YYYY-MM-DD）：到期后必须重判，不许默认继续欠着 */
  until: string;
}

/** 整板/整角色的系统性缺口规则（量级问题，逐条登记反而淹没台账） */
export interface PaperGapRule {
  board: string;
  /**
   * 精确到 host 时按「索引 URL 的 host」匹配（比整板更细）。
   * 空 = 按 board + roles 匹配。
   */
  host?: string;
  /** 空数组 = 该板/该 host 的全部角色 */
  roles: PaperRole[];
  reason: PaperGapReason;
  detail: string;
  until: string;
}

/** 本轮抓取探测证据（每个 host 一条）：缺口登记必须挂在实测证据上 */
export interface PaperFetchProbe {
  host: string;
  /** 探测日期（YYYY-MM-DD） */
  probedAt: string;
  /** 抽样条数 */
  sampleSize: number;
  /** 抽样里成功的条数 */
  ok: number;
  /** 抽样里失败的条数 */
  failed: number;
  /** 实测结论（人读） */
  note: string;
  /** 复核到期日 */
  until: string;
}

export interface PaperSelfhostLedger {
  /** 已自托管的副本（按索引 URL 索引） */
  hosted: HostedCopy[];
  /** 逐条登记的缺口 */
  gaps: PaperGapEntry[];
  /** 整板规则 */
  rules: PaperGapRule[];
  /** 本轮抓取探测证据（每个 host 一条） */
  probes?: PaperFetchProbe[];
}

export type PaperSlotState = 'hosted' | 'gap' | 'unaccounted';

export interface PaperSlotVerdict {
  slot: PaperSlot;
  state: PaperSlotState;
  reason?: PaperGapReason;
  detail?: string;
  until?: string;
  /** 已内置时给出副本路径 */
  path?: string;
  /** 该槽位与同 session 的另一个槽位共用同一 URL（qp/ms 同址） */
  sharesUrlWith?: PaperRole;
}

export interface PaperBoardStat {
  total: number;
  hosted: number;
  gap: number;
  unaccounted: number;
}

export interface PaperSelfhostReport {
  /** 槽位总数（= session 数 × 2） */
  total: number;
  hosted: number;
  gap: number;
  unaccounted: number;
  /** 已内置却仍登记为缺口（台账腐烂） */
  staleGaps: number;
  /** 缺口原因分布 */
  byReason: Record<string, number>;
  /** 按板统计 */
  byBoard: Record<string, PaperBoardStat>;
  /** 未处理（既没副本也没登记）的明细 */
  unaccountedSlots: PaperSlotVerdict[];
  /** 已内置却被登记为缺口的明细 */
  staleGapSlots: PaperSlotVerdict[];
}

/** 同一场 session 的连接键（不含角色） */
export function sessionKeyOf(slot: PaperSlotIdentity): string {
  return `${slot.board}|${slot.subjectId}|${slot.unit}|${slot.unitBase}|${slot.year}|${slot.month}|${slot.tag ?? ''}`;
}

/** 槽位的连接键（含角色） */
export function slotKeyOf(slot: PaperSlotIdentity): string {
  return `${sessionKeyOf(slot)}|${slot.role}`;
}

/** 逐条缺口的连接键（入参可以是缺口条目本身） */
export function gapKeyOf(entry: PaperSlotIdentity): string {
  return slotKeyOf(entry);
}

/** 取 URL 的 host（取不到返回空串；不抛） */
export function hostOf(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * 一条整板/整 host 规则是否命中某个槽位。
 *
 * 规则优先按 `host` 精确匹配（比整板细），没写 host 才按 board 匹配；
 * `roles` 为空 = 该范围的全部角色。
 */
export function ruleMatchesSlot(rule: PaperGapRule, slot: PaperSlot): boolean {
  if (rule.host) {
    if (hostOf(slot.url) !== rule.host) return false;
  } else if (rule.board !== slot.board) {
    return false;
  }
  return rule.roles.length === 0 || rule.roles.indexOf(slot.role) >= 0;
}

/**
 * 从索引（papers.json）抽出全部**槽位**。
 *
 * 只认 qp / ms 两个角色；索引里没有该角色的链接时，槽位照样产出（`url = null`）
 * —— 那种缺口必须被登记，不能从统计里蒸发。
 */
export function extractPaperSlots(
  boards: {
    id: string;
    subjects?: {
      id: string;
      units?: {
        code?: string;
        base?: string;
        sessions?: { y?: number; m?: number; qp?: string; ms?: string; tag?: string }[];
      }[];
    }[];
  }[]
): PaperSlot[] {
  const out: PaperSlot[] = [];
  for (const b of boards || []) {
    for (const s of b.subjects || []) {
      for (const u of s.units || []) {
        for (const se of u.sessions || []) {
          for (const role of ['qp', 'ms'] as const) {
            const url = se[role];
            out.push({
              board: b.id,
              subjectId: s.id,
              unit: u.code || '',
              unitBase: u.base || u.code || '',
              year: Number(se.y) || 0,
              month: Number(se.m) || 0,
              tag: se.tag ?? null,
              role,
              url: url && String(url).trim() ? String(url) : null
            });
          }
        }
      }
    }
  }
  return out;
}

/**
 * 判定一批槽位的归属。
 *
 * 规则（顺序固定）：
 *   1. 索引 URL 在已自托管登记里 ⇒ hosted；
 *   2. 逐条缺口登记命中（槽位键）⇒ gap；
 *   3. 同 session 的 qp 与 ms 指向同一 URL 且该 URL 未被内置 ⇒ gap（`same-url-as-qp`）；
 *   4. 整板规则命中（board + role）⇒ gap；
 *   5. 都不命中 ⇒ unaccounted（**判红**）。
 *
 * 另有一条反向检查：已内置的槽位若仍被登记为缺口 ⇒ staleGaps（台账腐烂，判红）。
 */
export function classifyPaperSlots(
  slots: PaperSlot[],
  ledger: PaperSelfhostLedger
): PaperSelfhostReport {
  const hostedByUrl = new Map<string, HostedCopy>();
  for (const h of ledger.hosted || []) {
    if (!hostedByUrl.has(h.url)) hostedByUrl.set(h.url, h);
  }
  const gapByKey = new Map<string, PaperGapEntry>();
  for (const g of ledger.gaps || []) {
    if (!gapByKey.has(slotKeyOf(g))) gapByKey.set(slotKeyOf(g), g);
  }

  /* 同 session 的槽位对照（判 qp/ms 同址） */
  const siblingUrl = new Map<string, string | null>();
  for (const s of slots) {
    const sk = sessionKeyOf(s);
    if (!siblingUrl.has(sk)) siblingUrl.set(sk, null);
  }
  for (const s of slots) {
    if (s.role !== 'qp') continue;
    siblingUrl.set(sessionKeyOf(s), s.url);
  }

  const byReason: Record<string, number> = {};
  const byBoard: Record<string, PaperBoardStat> = {};
  const unaccountedSlots: PaperSlotVerdict[] = [];
  const staleGapSlots: PaperSlotVerdict[] = [];
  const seenStale = new Set<string>();

  let hosted = 0;
  let gap = 0;
  let unaccounted = 0;

  for (const slot of slots) {
    const stat = byBoard[slot.board] || (byBoard[slot.board] = { total: 0, hosted: 0, gap: 0, unaccounted: 0 });
    stat.total += 1;

    /* 1. 已自托管 */
    const copy = slot.url ? hostedByUrl.get(slot.url) : undefined;
    if (copy) {
      hosted += 1;
      stat.hosted += 1;
      const g = gapByKey.get(slotKeyOf(slot));
      if (g && !seenStale.has(slotKeyOf(slot))) {
        seenStale.add(slotKeyOf(slot));
        staleGapSlots.push({
          slot,
          state: 'gap',
          reason: g.reason,
          detail: g.detail,
          until: g.until,
          path: copy.path
        });
      }
      continue;
    }

    /* 2. 逐条缺口登记 */
    const g = gapByKey.get(slotKeyOf(slot));
    if (g) {
      gap += 1;
      stat.gap += 1;
      byReason[g.reason] = (byReason[g.reason] || 0) + 1;
      continue;
    }

    /* 3. qp 与 ms 同址（且该地址未被内置）⇒ 不重复计一份缺口 */
    if (slot.role === 'ms') {
      const qpUrl = siblingUrl.get(sessionKeyOf(slot));
      if (qpUrl && slot.url && qpUrl === slot.url) {
        gap += 1;
        stat.gap += 1;
        byReason['same-url-as-qp'] = (byReason['same-url-as-qp'] || 0) + 1;
        continue;
      }
    }

    /* 4. 整板/整 host 规则 */
    const rule = (ledger.rules || []).find((r) => ruleMatchesSlot(r, slot));
    if (rule) {
      gap += 1;
      stat.gap += 1;
      byReason[rule.reason] = (byReason[rule.reason] || 0) + 1;
      continue;
    }

    /* 5. 未处理 */
    unaccounted += 1;
    stat.unaccounted += 1;
    unaccountedSlots.push({ slot, state: 'unaccounted' });
  }

  return {
    total: slots.length,
    hosted,
    gap,
    unaccounted,
    staleGaps: staleGapSlots.length,
    byReason,
    byBoard,
    unaccountedSlots: unaccountedSlots.slice(0, 50),
    staleGapSlots: staleGapSlots.slice(0, 50)
  };
}

/** 站内副本可读性（产品侧用：能不能在站内读） */
export function canReadOnSite(
  slot: PaperSlot,
  ledger: PaperSelfhostLedger
): { ok: boolean; path?: string; reason?: PaperGapReason; detail?: string; until?: string } {
  const hostedByUrl = new Map<string, HostedCopy>();
  for (const h of ledger.hosted || []) {
    if (!hostedByUrl.has(h.url)) hostedByUrl.set(h.url, h);
  }
  if (slot.url) {
    const copy = hostedByUrl.get(slot.url);
    if (copy) return { ok: true, path: copy.path };
  }
  const g = (ledger.gaps || []).find((x) => slotKeyOf(x) === slotKeyOf(slot));
  if (g) return { ok: false, reason: g.reason, detail: g.detail, until: g.until };
  const rule = (ledger.rules || []).find((r) => ruleMatchesSlot(r, slot));
  if (rule) return { ok: false, reason: rule.reason, detail: rule.detail, until: rule.until };
  return { ok: false, reason: 'fetch-failed', detail: '未登记（台账缺一条）' };
}

/** 体系名（用于界面文案） */
export function boardLabel(board: string): string {
  const map: Record<string, string> = {
    cie: 'CAIE',
    edexcel: 'Edexcel',
    aqa: 'AQA',
    ap: 'AP',
    ib: 'IB',
    gaokao: '高考'
  };
  return map[board] || board;
}

/** 供产品侧把 board 字符串映射到站内体系（展示用） */
export function boardToExamSystem(board: string): ExamSystem | null {
  const map: Record<string, ExamSystem> = {
    gaokao: 'gaokao',
    zhongkao: 'zhongkao',
    igcse: 'igcse',
    alevel: 'alevel',
    ap: 'ap',
    ib: 'ib',
    other: 'other'
  };
  return map[board] || null;
}
