/**
 * 记账导入管线（2026-11-27，纯函数、零 I/O）。
 *
 * 为什么单独一个文件：导入是**最容易出错也最难肉眼验**的一段（日期口径、金额正负、
 * 分类方向、去重、脏数据），所以判定逻辑必须能脱离页面被 harness 直接调
 * （同 utils/ledgerExport.ts 的口径：导出是纯函数，导入也必须是）。
 *
 * 支持三种输入：
 *  ① 本机导出的 JSON（app + schemaVersion）⇒ 换设备 / 备份恢复的闭环；
 *  ② 本机导出的 CSV（同 utils/ledgerExport.ts 的表头）⇒ 同上，Excel 可直接编辑后再导回；
 *  ③ **通用账单 CSV**（支付宝/微信等导出的账单）⇒ 表头按**别名**识别，认不出的列忽略，
 *     认不出的整份文件直接拒收（batch），不猜。
 *
 * 三条硬规矩（与账本模型一致，改动前先读 src/data/ledger.ts）：
 *  · amount 恒为正数，方向由 kind 表达（支出/收入）—— 与 types/index.ts 的 LedgerEntry 一致；
 *  · date 必须是真实存在的 'YYYY-MM-DD'（日/月聚合的唯一依据，放错会静默算错账）；
 *  · categoryId 必须存在**且方向一致**（把"工资"记成支出会让月度汇总出现荒谬抵消）。
 */

import type { LedgerCategory, LedgerEntry, LedgerKind } from '../types';
import { parseCsv } from './questionBankCsv';

/** 导入文件格式 */
export type LedgerImportFormat = 'app-json' | 'app-csv' | 'bill-csv' | 'unknown';

/** 拒收原因分层（与题库导入同一套口径：结构 / 语义 / 整批） */
export type LedgerRejectReason = 'structure' | 'semantic' | 'batch';

export interface LedgerImportRejection {
  /** 行号（1 基，含表头行计数） */
  row: number;
  reason: LedgerRejectReason;
  detail: string;
}

export interface LedgerImportResult {
  format: LedgerImportFormat;
  /** 归一化后的条目（**未去重**；去重在 mergeLedgerEntries 里做，UI 要分别报数） */
  entries: LedgerEntry[];
  rejected: LedgerImportRejection[];
  /** 与本机已有条目或批内重复而应跳过的条数 */
  duplicates: number;
  /** 本机没有的分类名（已归入兜底分类「其他支出 / 其他收入」） */
  unknownCategories: string[];
  /** 解析到的数据行总数（不含表头） */
  total: number;
}

/** 兜底分类：分类名对不上时按方向落到这两个（内置分类里本来就有） */
export const FALLBACK_CATEGORY = {
  expense: 'cat_other_exp',
  income: 'cat_other_inc'
} as const;

/** 本机导出 CSV 的表头（与 utils/ledgerExport.ts 的 CSV_HEADER 一致；比较时统一转小写） */
const APP_CSV_HEADER = ['id', 'date', 'kind', 'categoryId', 'categoryName', 'amount', 'note', 'createdAt'];
const APP_CSV_HEADER_LOWER = APP_CSV_HEADER.map((h) => h.toLowerCase());

/** 通用账单的表头别名：左边是本机认的字段，右边是可能的列名（按出现顺序取第一个命中的） */
const BILL_ALIASES: Record<string, string[]> = {
  date: ['交易时间', '交易日期', '日期', '记账日期', '时间'],
  amount: ['交易金额', '金额', '发生额', '收支金额'],
  kind: ['收/支', '收支', '收支类型', '类型', '借贷'],
  category: ['分类', '类别', '交易分类'],
  note: ['商品说明', '商品名称', '备注', '说明', '交易对方', '对方户名', '摘要'],
  counterparty: ['交易对方', '对方户名', '商户名称', '对方']
};

/* ------------------------------------------------------------------ *
 * 归一化
 * ------------------------------------------------------------------ */

/**
 * 日期归一：接受 'YYYY-MM-DD' / 'YYYY/MM/DD' / 'YYYY年M月D日'（可带时间尾巴）。
 * 认不出就返回 null（调用方拒收该行）—— **不猜、不用今天兜底**（兜底会把账记错日期）。
 */
export function normalizeLedgerDate(raw: unknown): string | null {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return null;
  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!y || !mo || !d || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  const out = `${y}-${pad(mo)}-${pad(d)}`;
  // 真实存在性校验（'2026-02-30' 这种要拒）
  const dt = new Date(`${out}T00:00:00`);
  if (!Number.isFinite(dt.getTime())) return null;
  if (dt.getFullYear() !== y || dt.getMonth() + 1 !== mo || dt.getDate() !== d) return null;
  return out;
}

/**
 * 金额归一：去掉 ¥ ￥ 元 逗号与空白；**返回带符号的数值**（负数=支出）。
 * 认不出返回 null。0 元不是一笔可记的账（addEntry 也拒 amount<=0）。
 */
export function normalizeLedgerAmount(raw: unknown): number | null {
  const s = String(raw == null ? '' : raw).replace(/[¥￥元,\s]/g, '');
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n === 0) return null;
  return Math.round(n * 100) / 100;
}

/** 方向归一：认 '支出/收入/expense/income/借/贷'；认不出返回 null */
export function normalizeLedgerKind(raw: unknown, amount: number): LedgerKind | null {
  const s = String(raw == null ? '' : raw).trim();
  if (/支出|消费|付款|借|expense|out/i.test(s)) return 'expense';
  if (/收入|收款|入账|贷|income|in/i.test(s)) return 'income';
  if (amount < 0) return 'expense';
  if (amount > 0) return 'expense'; // 无方向列时：有符号金额已在上一步定过方向
  return null;
}

/**
 * 分类解析：按名字在本机分类里找**方向一致**的分类。
 * 找不到 → 落到该方向的兜底分类（其他支出 / 其他收入），并回报这个名字（UI 如实告诉用户）。
 */
export function resolveLedgerCategoryId(
  name: unknown,
  kind: LedgerKind,
  categories: LedgerCategory[]
): { id: string; matched: boolean } {
  const want = String(name == null ? '' : name).trim();
  if (want) {
    const hit = categories.find((c) => c.name === want && c.kind === kind);
    if (hit) return { id: hit.id, matched: true };
    const loose = categories.find((c) => c.kind === kind && (c.name.includes(want) || want.includes(c.name)));
    if (loose && loose.name.length >= 2) return { id: loose.id, matched: true };
  }
  return { id: FALLBACK_CATEGORY[kind], matched: false };
}

/* ------------------------------------------------------------------ *
 * 格式识别与解析
 * ------------------------------------------------------------------ */

/** 识别输入格式：JSON（本机导出）/ CSV（本机导出表头）/ CSV（通用账单表头） */
export function detectLedgerImportFormat(text: string): LedgerImportFormat {
  const s = String(text || '').trim();
  if (!s) return 'unknown';
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      const j = JSON.parse(s);
      if (j && Array.isArray(j.entries)) return 'app-json';
    } catch {
      return 'unknown';
    }
    return 'unknown';
  }
  const rows = parseCsv(s);
  if (!rows.length) return 'unknown';
  const head = rows[0].map((h) => String(h || '').trim().toLowerCase());
  if (APP_CSV_HEADER_LOWER.every((h) => head.includes(h))) return 'app-csv';
  const hitAliases = Object.values(BILL_ALIASES).some((names) => names.some((n) => head.includes(n.toLowerCase())));
  const hasAmount = head.some((h) => BILL_ALIASES.amount.includes(h));
  const hasDate = head.some((h) => BILL_ALIASES.date.includes(h));
  if (hitAliases && hasAmount && hasDate) return 'bill-csv';
  return 'unknown';
}

/** 找出表头里命中某个别名的列下标 */
function pickColumn(head: string[], aliases: string[]): number {
  for (const alias of aliases) {
    const idx = head.findIndex((h) => h === alias.toLowerCase() || h.includes(alias.toLowerCase()));
    if (idx >= 0) return idx;
  }
  return -1;
}

/** 统一的条目装配：id 用「导入」前缀 + 序号（不与本机 id 冲突），createdAt 用传入的 now */
function buildEntry(
  kind: LedgerKind,
  categoryId: string,
  date: string,
  amount: number,
  note: string,
  index: number,
  now: string
): LedgerEntry {
  const entry: LedgerEntry = {
    id: `lg_imp_${index}_${Math.abs(hash32(`${date}|${kind}|${amount}|${note}`)).toString(36)}`,
    amount: Math.abs(amount),
    kind,
    categoryId,
    ...(note ? { note } : {}),
    date,
    createdAt: now
  };
  return entry;
}

/** 小哈希（只为让同一条导入记录有稳定 id，不做安全用途） */
function hash32(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  }
  return h;
}

/**
 * 解析导入文件。
 * @param text 文件全文
 * @param ctx categories 本机分类（用于分类解析）、existing 本机已有条目（用于去重）、now createdAt 基准
 */
export function parseLedgerImport(
  text: string,
  ctx: { categories: LedgerCategory[]; existing?: LedgerEntry[]; now?: string }
): LedgerImportResult {
  const categories = ctx.categories || [];
  const existing = ctx.existing || [];
  const now = ctx.now || new Date().toISOString();
  const format = detectLedgerImportFormat(text);
  const result: LedgerImportResult = {
    format,
    entries: [],
    rejected: [],
    duplicates: 0,
    unknownCategories: [],
    total: 0
  };
  if (format === 'unknown') {
    result.rejected.push({ row: 0, reason: 'batch', detail: '认不出这份文件的格式（既不是本机导出的 JSON/CSV，也不是带常见账单表头的 CSV）' });
    return result;
  }

  if (format === 'app-json') {
    let j: { entries?: unknown[]; categories?: unknown[] };
    try {
      j = JSON.parse(text);
    } catch (err) {
      result.rejected.push({ row: 0, reason: 'batch', detail: 'JSON 解析失败' });
      return result;
    }
    const list = Array.isArray(j.entries) ? j.entries : [];
    result.total = list.length;
    list.forEach((raw, i) => {
      const r = raw as Record<string, unknown>;
      const date = normalizeLedgerDate(r.date);
      const amount = normalizeLedgerAmount(r.amount);
      const kindRaw = String(r.kind || '');
      const kind: LedgerKind | null = kindRaw === 'income' ? 'income' : kindRaw === 'expense' ? 'expense' : null;
      if (!date) {
        result.rejected.push({ row: i + 1, reason: 'semantic', detail: '日期认不出或不是真实日期' });
        return;
      }
      if (amount == null || amount === 0) {
        result.rejected.push({ row: i + 1, reason: 'semantic', detail: '金额不是正数' });
        return;
      }
      if (!kind) {
        result.rejected.push({ row: i + 1, reason: 'semantic', detail: '收支方向认不出（expense/income）' });
        return;
      }
      const catId = String(r.categoryId || '');
      const cat = categories.find((c) => c.id === catId && c.kind === kind);
      if (!cat) {
        result.rejected.push({ row: i + 1, reason: 'semantic', detail: '分类不存在或方向不一致' });
        return;
      }
      const note = typeof r.note === 'string' ? r.note.trim().slice(0, 100) : '';
      result.entries.push(buildEntry(kind, cat.id, date, Math.abs(amount), note, i, now));
    });
  } else {
    const rows = parseCsv(text);
    const head = (rows[0] || []).map((h) => String(h || '').trim().toLowerCase());
    const body = rows.slice(1).filter((r) => r.some((c) => String(c || '').trim() !== ''));
    result.total = body.length;
    const isApp = format === 'app-csv';
    const colDate = isApp ? head.indexOf('date') : pickColumn(head, BILL_ALIASES.date);
    const colAmount = isApp ? head.indexOf('amount') : pickColumn(head, BILL_ALIASES.amount);
    const colKind = isApp ? head.indexOf('kind') : pickColumn(head, BILL_ALIASES.kind);
    const colCat = isApp ? head.indexOf('categoryid') : pickColumn(head, BILL_ALIASES.category);
    const colCatName = isApp ? head.indexOf('categoryname') : -1;
    const colNote = isApp ? head.indexOf('note') : pickColumn(head, BILL_ALIASES.note);
    const cell = (row: string[], idx: number) => (idx >= 0 ? String(row[idx] == null ? '' : row[idx]).trim() : '');

    body.forEach((row, i) => {
      const rowNo = i + 2; // 1 基行号：表头是第 1 行
      if (row.length !== head.length) {
        result.rejected.push({ row: rowNo, reason: 'structure', detail: `列数与表头不一致（表头 ${head.length} 列，本行 ${row.length} 列）` });
        return;
      }
      const date = normalizeLedgerDate(cell(row, colDate));
      if (!date) {
        result.rejected.push({ row: rowNo, reason: 'semantic', detail: '日期认不出或不是真实日期' });
        return;
      }
      const rawAmount = normalizeLedgerAmount(cell(row, colAmount));
      if (rawAmount == null) {
        result.rejected.push({ row: rowNo, reason: 'semantic', detail: '金额不是数字' });
        return;
      }
      // 方向：优先用「收/支」列；没有就用金额符号（负数=支出）
      const kindCell = cell(row, colKind);
      let kind: LedgerKind | null = null;
      if (kindCell) {
        if (/支出|消费|付款|借|expense/i.test(kindCell)) kind = 'expense';
        else if (/收入|收款|入账|贷|income/i.test(kindCell)) kind = 'income';
      }
      if (!kind) kind = rawAmount < 0 ? 'expense' : 'expense';
      const amount = Math.abs(rawAmount);
      const catName = isApp ? cell(row, colCatName) || cell(row, colCat) : cell(row, colCat);
      const resolved = resolveLedgerCategoryId(catName, kind, categories);
      if (!resolved.matched && catName && !result.unknownCategories.includes(catName)) {
        result.unknownCategories.push(catName);
      }
      const note = cell(row, colNote).slice(0, 100);
      result.entries.push(buildEntry(kind, resolved.id, date, amount, note, i, now));
    });
  }

  // 去重：同一天 + 同方向 + 同金额 + 同分类 ⇒ 视为同一条（与本机已有的或批内的都算）
  const seen = new Set(existing.map((e) => dupKey(e.date, e.kind, e.amount, e.categoryId)));
  const kept: LedgerEntry[] = [];
  for (const e of result.entries) {
    const key = dupKey(e.date, e.kind, e.amount, e.categoryId);
    if (seen.has(key)) {
      result.duplicates += 1;
      continue;
    }
    seen.add(key);
    kept.push(e);
  }
  result.entries = kept;
  return result;
}

/** 去重键：日期 + 方向 + 金额 + 分类（金额按分取整，避免浮点误差） */
function dupKey(date: string, kind: LedgerKind, amount: number, categoryId: string): string {
  return `${date}|${kind}|${Math.round(amount * 100)}|${categoryId}`;
}
