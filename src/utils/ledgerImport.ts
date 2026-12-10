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
 *
 * ★ 2026-11-29 审计修订（记账域 P0/P1 批次），每条都写清了「改前是什么行为」：
 *  · **P0-A 方向兜底是恒等式**（`rawAmount < 0 ? 'expense' : 'expense'`）
 *    ⇒ 账单没有「收/支」列时**收入行被记成支出**。现在收口到 decideLedgerDirection：
 *    写明就用写明的 / 「不计收支」整行跳过 / 没写就按符号推（标 inferred）/ 认不出就拒收。
 *    方向白名单**补了单字「支」「收」「借」「贷」**（单字走**整值相等**匹配，
 *    否则「支持」「收藏」会被「包含」匹配误判成方向）。
 *  · **P0-B 重复导入全量再写一遍**：去重首选键是交易号，但 addEntry 不落 externalId
 *    ⇒ 首次导入后本机条目只剩「cmp:」键，再解析同一份文件仍是「ext:」键 ⇒ 键永不相等。
 *    现在写入侧落库 externalId、导出侧补 externalId 列、导入侧按交易号去重。
 *  · **P1-1 导入用导出里的分类**（换设备时用户自建分类下的条目原本整批被拒收）。
 *  · **P1-2 无交易号时不误删同额真实消费**（去重键补上备注）。
 *  · **P1-6 欧洲格式金额**（'1.234,50' 原本被读成 1.23，错 1000 倍）。
 *  · **P1-7 CSV 先按 categoryId 命中**（分类改名后重导不再静默落到「其他支出」）。
 */

import type { LedgerCategory, LedgerEntry, LedgerKind } from '../types';
import { parseCsv } from './questionBankCsv';
import { decodeLedgerBytes, looksLikeBrokenUtf8 } from './ledgerImport/decode';
import { excelSerialToDate, isZipContainer, parseXlsxRows } from './ledgerImport/xlsx';

/** 导入文件格式 */
export type LedgerImportFormat = 'app-json' | 'app-csv' | 'bill-csv' | 'bill-xlsx' | 'unknown';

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
  /** 「不计收支 / 转账」这类**不计入任何方向**的行（跳过：既不记收入也不记支出，也不算拒收） */
  skipped: LedgerImportSkip[];
  /** 与本机已有条目或批内重复而应跳过的条数 */
  duplicates: number;
  /** 本机没有的分类名（已归入兜底分类「其他支出 / 其他收入」） */
  unknownCategories: string[];
  /**
   * 导出文件里带回来、但本机还没有的分类（换设备/恢复备份时必须先在本机建出来，
   * 否则这些分类下的条目会被整批拒收 —— 2026-11-29 P1-1）。
   */
  missingCategories: LedgerCategory[];
  /**
   * 方向是**推断**得出（账单没写明「收/支」，只能按金额符号推）而不是账单明说的条目 id。
   * UI 要把这些行单独标出来让用户核对（2026-11-29 P1-5）。
   */
  inferredEntryIds: string[];
  /** 解析到的数据行总数（不含表头） */
  total: number;
}

/** 被跳过的行（不计收支 / 转账）：既不记入任何方向，也不算「拒收」 */
export interface LedgerImportSkip {
  /** 行号（1 基，含表头行计数） */
  row: number;
  detail: string;
}

/** 兜底分类：分类名对不上时按方向落到这两个（内置分类里本来就有） */
export const FALLBACK_CATEGORY = {
  expense: 'cat_other_exp',
  income: 'cat_other_inc'
} as const;

/**
 * 本机导出 CSV 的表头（与 utils/ledgerExport.ts 的 CSV_HEADER 一致；比较时统一转小写）。
 * ⚠ 这里列的是**必需列**（少一列就不认得是本机导出的文件 ⇒ 整批拒收）；
 *   2026-11-29 起导出还多了一列 externalId（可选列）：老版本导出的 CSV 没有它，
 *   仍然能被认出来（只是拿不到交易号 ⇒ 退回「同日同额+备注」去重）。
 */
const APP_CSV_HEADER = ['id', 'date', 'kind', 'categoryId', 'categoryName', 'amount', 'note', 'createdAt'];
const APP_CSV_HEADER_LOWER = APP_CSV_HEADER.map((h) => h.toLowerCase());

/**
 * 通用账单的表头别名：左边是本机认的字段，右边是可能的列名（按出现顺序取第一个命中的）。
 *
 * ★ 2026-12-10：补「银行流水」两件事（此前银行导出的 CSV 整份被拒收）：
 *   ① 日期列可能叫「交易日」（招商银行网银导出），而同一张表里还有一个只含时刻的
 *      「交易时间」列 ⇒ 「交易日」必须排在「交易时间」前面，否则会拿到 `09:31:00`
 *      这种没有年月日的值，整批行日期认不出。
 *   ② 银行流水常常**收入、支出分两列**（借方/贷方），没有单一「金额」列 ⇒
 *      单列找不到时，从 `amountIn` / `amountOut` 两列取（见 parseBillRows）。
 */
const BILL_ALIASES: Record<string, string[]> = {
  date: ['交易日期', '交易日', '记账日期', '交易时间', '日期', '时间'],
  amount: ['交易金额', '发生额', '收支金额', '金额'],
  /** 收入列（钱进来）：银行/部分平台把它和支出拆成两列 */
  amountIn: ['收入金额', '收入', '贷方金额', '贷方发生额', '贷方', '存入金额', '存入'],
  /** 支出列（钱出去） */
  amountOut: ['支出金额', '支出', '借方金额', '借方发生额', '借方', '取出金额', '取出'],
  category: ['分类', '类别', '交易分类'],
  note: ['商品说明', '商品名称', '商品', '摘要', '说明', '备注'],
  counterparty: ['交易对方', '对方户名', '商户名称', '对方', '收款方', '付款方'],
  /** 交易类型：只在「收/支」写成占位符（'/'、'-'）时用来判断这是不是转账类 */
  tradeType: ['交易类型', '交易说明', '业务类型', '交易种类'],
  // 2026-11-27：外部交易号 ⇒ 首选去重键（只靠"同日+同额"会误删同一天两笔同额消费）
  externalId: ['交易单号', '交易号', '订单号', '商户订单号', '交易订单号', '流水号', '交易流水号']
};

/**
 * 方向列的两档别名（2026-12-10）。
 *
 * 为什么要分档：`类型` 这个词太泛 —— 招商银行流水里也有「交易类型」列，值是
 * `快捷支付/消费/代发工资`。若按旧逻辑（含「类型」即命中），这一列会被当成方向列，
 * 于是「快捷支付」认不出 ⇒ 整行拒收、「消费」被当成支出 ⇒ 方向可能凭空翻转。
 *
 *  · **强档**：表头本身就写明是收支方向（收/支、收支、借贷标志…）⇒ 直接用（沿用旧行为，
 *    即使个别值认不出也只拒收那一行，这是 P0-A 的既定契约）；
 *  · **弱档**（类型/交易类型）：只有**没有分列金额**、且该列抽样里 ≥60% 的值确实是方向词时
 *    才采用（见 pickDirectionColumn）。
 */
const KIND_ALIASES_STRONG = ['收/支', '收支类型', '收支', '借贷标志', '借贷方向', '借/贷', '收付标志', '借贷'];
const KIND_ALIASES_WEAK = ['交易类型', '类型'];

/** 占位单元格：账单里用它们表示「不适用 / 空」（微信账单的 备注、收/支 都是 '/'） */
const PLACEHOLDER_CELLS = new Set(['/', '／', '-', '—', '--', 'n/a', 'N/A', '无', 'null', 'NULL']);

/** 这个单元格是不是占位符（空也算） */
function isPlaceholderCell(v: string): boolean {
  const s = String(v == null ? '' : v).trim();
  return !s || PLACEHOLDER_CELLS.has(s);
}

/**
 * 非数据行（2026-12-10）：支付宝账单末尾有一条 `------` 分隔线，部分导出还会带
 * `共 N 笔记录` / `已支出: 1 笔 …` 这类汇总行。它们**不是账单条目**，
 * 旧逻辑会把它们当数据行 → 报「列数与表头不一致」的结构拒收 ⇒ 用户以为账单有问题。
 * 现在单独归类为 skipped（**仍然逐行报出来**，不静默吞掉）。
 */
const NON_DATA_ROW_PATTERN =
  /^[-—=_·*#~]{3,}$|^(共\s*\d|合计|总计|累计|小计|收入[:：]|支出[:：]|已收入|已支出|总收入|总支出|中性交易)/;

function isNonDataRow(cells: string[]): boolean {
  const first = cells.map((c) => String(c || '').trim()).find((c) => c !== '') || '';
  return NON_DATA_ROW_PATTERN.test(first);
}

/** 转账/提现/充值这类**不计收支**的交易类型（只用于「收/支」是占位符时判断） */
const NEUTRAL_TRADE_TYPE_PATTERN = /提现|充值|还款|理财|零钱通|内部转账|互转|转入零钱|信用卡/;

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
  // Excel 日期序列号（xlsx 里的日期单元格就是它，如 45999.5）
  if (/^\d{4,6}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    const fromSerial = excelSerialToDate(serial);
    if (fromSerial) return fromSerial;
  }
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
 * 金额归一：去掉 ¥ ￥ 元 与空白；**返回带符号的数值**（负数=支出）。
 * 认不出返回 null。0 元不是一笔可记的账（addEntry 也拒 amount<=0）。
 *
 * ★ 2026-11-29（P1-6 欧洲格式）：改前只把 `,` 一律删掉 ⇒ 欧洲写法 `'1.234,50'`
 *   被读成 **1.23**（错 1000 倍）—— 账上一笔 1234.50 的消费变成 1.23，
 *   月度统计直接失真。现在按下述规则判定分隔符：
 *   ① 同时有 `.` 和 `,` ⇒ **靠右的那个是小数点**，另一个是千分位
 *      （'1.234,50' ⇒ 1234.50；'1,234.50' ⇒ 1234.50）；
 *   ② 只有 `,` ⇒ 小数点后**恰好两位/一位**按欧洲小数（'1,23' ⇒ 1.23），
 *      **恰好三位**按千分位（'1,234' ⇒ 1234），多个逗号按千分位（'1,234,567'）；
 *   ③ 只有 `.` ⇒ 一位/两位小数照旧（'12.30' ⇒ 12.3）；**恰好三位判不出来**
 *      （'1.234' 可能是欧式千分位 1234，也可能是三位小数 1.234）⇒ **拒收，不猜**。
 */
export function normalizeLedgerAmount(raw: unknown): number | null {
  let s = String(raw == null ? '' : raw).replace(/[¥￥元\s]/g, '').trim();
  if (!s) return null;
  let sign = 1;
  if (s.startsWith('-')) {
    sign = -1;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s)) return null;
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  let normalized: string;
  if (dots > 0 && commas > 0) {
    // 两种分隔符同时出现 ⇒ 靠右的是小数点
    normalized = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (commas > 0) {
    const parts = s.split(',');
    if (parts.length > 2) {
      // 多个逗号 ⇒ 千分位（1,234,567）；分组不是三位就是脏数据
      if (!parts.slice(1).every((p) => p.length === 3)) return null;
      normalized = parts.join('');
    } else {
      const frac = parts[1];
      if (frac.length === 3) normalized = parts.join(''); // 1,234 ⇒ 千分位
      else if (frac.length === 1 || frac.length === 2) normalized = `${parts[0]}.${frac}`; // 欧洲小数
      else return null;
    }
  } else if (dots > 0) {
    const parts = s.split('.');
    if (parts.length > 2) {
      if (!parts.slice(1).every((p) => p.length === 3)) return null;
      normalized = parts.join('');
    } else {
      const frac = parts[1];
      // 三位小数判不出是欧式千分位还是真小数 ⇒ 拒收（错 1000 倍比拒收更糟）
      if (frac.length !== 1 && frac.length !== 2) return null;
      normalized = s;
    }
  } else {
    normalized = s;
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const n = Number(normalized);
  if (!Number.isFinite(n) || n === 0) return null;
  return Math.round(sign * n * 100) / 100;
}

/* ------------------------------------------------------------------ *
 * 方向判定（2026-11-29 P0-A：导入把收入记成支出）
 * ------------------------------------------------------------------ */

/**
 * 单字/短词的**精确**白名单：整个值就等于这个词时才生效。
 *
 * ★ 2026-11-29（补漏）：审计要求白名单补「支」「收」。
 *   为什么这两个单字**不能**用「包含」匹配：「支」「收」「借」「贷」都是单字，
 *   「包含」匹配会把「支持」「收藏」「借用」「贷款说明」这类词误判成收支方向
 *   ⇒ 一笔账的方向**凭空翻转**（比拒收更糟：用户看到的账直接是反的，而且页面不报错）。
 *   所以单字走**整值相等**，多字词才走「包含」。
 *   英文键统一小写，查找时也先转小写（'Income' / 'income' 都认）。
 */
const KIND_EXACT: Record<string, LedgerKind> = {
  // 中文单字（银行流水常见写法：借/贷、支/收）
  支: 'expense',
  收: 'income',
  借: 'expense',
  贷: 'income',
  // 英文（大小写不敏感）
  expense: 'expense',
  income: 'income',
  debit: 'expense',
  credit: 'income',
  in: 'income',
  out: 'expense'
};

/**
 * 多字词的「包含」白名单（单字不在这里 —— 见 KIND_EXACT 的说明）。
 * 只认这些写法，认不出的一律**拒收该行**（宁可少收一行，也不把收入记成支出）。
 */
const KIND_EXPENSE_PATTERN = /支出|消费|付款|expense|debit/i;
const KIND_INCOME_PATTERN = /收入|收款|入账|income|credit/i;
/**
 * 「不计入收支」的值：整行**跳过**（既不记收入也不记支出）。
 * ⚠ 必须**先于**方向白名单判定：「不计收支」里含「收」字，
 *   若先跑白名单会被判成收入 ⇒ 凭空多一笔收入（与 P0-A 同类的静默错账）。
 *   「转账」同理：账户之间搬钱对总资产无影响，计进任何一边都会让月度收支失真。
 */
const KIND_NEUTRAL_PATTERN = /不计收支|不计|无关收支|转账|内部转账|互转|neutral|transfer/i;

/** 方向判定结果 */
export type LedgerDirectionDecision =
  /** 账单**写明了**方向（照写明的来） */
  | { outcome: 'explicit'; kind: LedgerKind }
  /** 账单没写方向 ⇒ 按金额符号推出来的（负=支出、正=收入）—— UI 要标出来让用户核对 */
  | { outcome: 'inferred'; kind: LedgerKind }
  /** 「不计收支 / 转账」⇒ 整行跳过，不记入任何方向 */
  | { outcome: 'neutral'; detail: string }
  /** 判不出来 ⇒ 拒收该行（不猜） */
  | { outcome: 'unknown'; detail: string };

/** 整值相等的精确匹配（大小写不敏感）；认不出返回 null */
function matchExactLedgerKind(s: string): LedgerKind | null {
  if (Object.prototype.hasOwnProperty.call(KIND_EXACT, s)) return KIND_EXACT[s];
  const lower = s.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KIND_EXACT, lower)) return KIND_EXACT[lower];
  return null;
}

/**
 * 方向判定（2026-11-29 P0-A 收口）。
 *
 * ★ 改前行为：方向兜底是**恒等式** ——
 *   `if (!kind) kind = rawAmount < 0 ? 'expense' : 'expense'` 两个分支都返回 expense，
 *   `normalizeLedgerKind` 里 `if (amount > 0) return 'expense'` 同理。
 *   ⇒ 账单**没有可识别的「收/支」列**（或该列值不在白名单）时，**收入行被记成支出**：
 *   实测 `noKindColumn` 两行都成了 expense（¥8000 工资变支出），
 *   「不计收支」行也变成一支幻影支出 ⇒ 月度收入显示 0、支出虚高、预算误报超支。
 *
 * 现在的四条规矩：
 *   ① 账单写明了方向 ⇒ 照写明的来（单字走**精确**匹配，多字词走「包含」）；
 *   ② 账单写的是「不计收支 / 转账」⇒ 整行**跳过**（不记进任何一边）；
 *   ③ 账单没写方向 ⇒ 按金额符号判：负=支出、正=收入（标成 inferred，UI 会提示核对）；
 *   ④ 方向列有值但认不出 ⇒ **拒收该行**（不猜）：猜错一次就是用户账目凭空多一笔/少一笔。
 */
export function decideLedgerDirection(rawKind: unknown, amount: number): LedgerDirectionDecision {
  const s = String(rawKind == null ? '' : rawKind).trim();
  if (s) {
    if (KIND_NEUTRAL_PATTERN.test(s)) {
      return { outcome: 'neutral', detail: `「${s}」不计入收支方向` };
    }
    // 单字（支/收/借/贷）必须**整值相等**才认，否则「支持」「收藏」会被误判成方向
    const exact = matchExactLedgerKind(s);
    if (exact) return { outcome: 'explicit', kind: exact };
    if (KIND_EXPENSE_PATTERN.test(s)) return { outcome: 'explicit', kind: 'expense' };
    if (KIND_INCOME_PATTERN.test(s)) return { outcome: 'explicit', kind: 'income' };
    return {
      outcome: 'unknown',
      detail: `方向值「${s}」认不出（只认 支出/收入/支/收/借/贷/不计收支/转账）`
    };
  }
  // 没有方向值（没有方向列，或该格是空的）⇒ 按金额符号：负=支出、正=收入
  if (amount < 0) return { outcome: 'inferred', kind: 'expense' };
  if (amount > 0) return { outcome: 'inferred', kind: 'income' };
  return { outcome: 'unknown', detail: '金额没有正负号，判不出收支方向' };
}

/**
 * 方向归一（兼容旧调用方）：认得出就用认得出的，认不出按符号推，都认不出返回 null。
 * ⚠ 「不计收支 / 转账」在这里返回 null（它不属于任何方向）——
 *   需要区分「跳过」与「拒收」的调用方请用 decideLedgerDirection。
 */
export function normalizeLedgerKind(raw: unknown, amount: number): LedgerKind | null {
  const d = decideLedgerDirection(raw, amount);
  return d.outcome === 'explicit' || d.outcome === 'inferred' ? d.kind : null;
}

/**
 * 分类解析：先按 **categoryId** 精确命中（id 是机器生成的、跨设备稳定），
 * 命中不了再按名字找**方向一致**的分类。
 * 找不到 → 落到该方向的兜底分类（其他支出 / 其他收入），并回报这个名字（UI 如实告诉用户）。
 *
 * ★ 2026-11-29（P1-7）：改前只用**名字**匹配 ⇒ 分类改名后重导，名字对不上就静默落到
 *   「其他支出」（实测 csvOnFreshDevice importedCats=cat_food,cat_other_exp）。
 */
export function resolveLedgerCategoryId(
  name: unknown,
  kind: LedgerKind,
  categories: LedgerCategory[],
  categoryId?: unknown
): { id: string; matched: boolean } {
  const wantId = String(categoryId == null ? '' : categoryId).trim();
  if (wantId) {
    const byId = categories.find((c) => c.id === wantId && c.kind === kind);
    if (byId) return { id: byId.id, matched: true };
  }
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
  const head0 = rows[0].map((h) => String(h || '').trim().toLowerCase());
  if (APP_CSV_HEADER_LOWER.every((h) => head0.includes(h))) return 'app-csv';
  /**
   * ★ 2026-12-10：账单表头**不在第一行**（支付宝账单前面有 4 行说明、微信 xlsx 有十几行）
   *   ⇒ 旧逻辑只看 rows[0]，于是支付宝账单被判成 'unknown'（虽然还能被后置的
   *   findHeaderRow 救回来，但 format 字段是错的，排查时会误导）。
   */
  const headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) return 'unknown';
  const head = rows[headerIdx].map((h) => String(h || '').trim().toLowerCase());
  if (APP_CSV_HEADER_LOWER.every((h) => head.includes(h))) return 'app-csv';
  const hasAmount = hasAlias(head, BILL_ALIASES.amount);
  const hasSplit = hasAlias(head, BILL_ALIASES.amountIn) || hasAlias(head, BILL_ALIASES.amountOut);
  if (hasAlias(head, BILL_ALIASES.date) && (hasAmount || hasSplit)) return 'bill-csv';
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

/** 这个值像不像一个收支方向（含转账/不计收支这类中性词） */
function looksLikeDirectionValue(raw: string): boolean {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || isPlaceholderCell(s)) return false;
  if (KIND_NEUTRAL_PATTERN.test(s)) return true;
  if (matchExactLedgerKind(s)) return true;
  return KIND_EXPENSE_PATTERN.test(s) || KIND_INCOME_PATTERN.test(s);
}

/**
 * 选「收/支」列（2026-12-10 分两档，见 KIND_ALIASES_STRONG 的注释）。
 * @param allowWeak 没有分列金额时才允许用「类型」这类泛表头 —— 银行流水里的
 *   「交易类型」是业务分类（消费/代发工资），拿它当方向会整行判错。
 */
function pickDirectionColumn(head: string[], body: string[][], allowWeak: boolean): number {
  const strong = pickColumn(head, KIND_ALIASES_STRONG);
  if (strong >= 0) return strong;
  if (!allowWeak) return -1;
  const weak = pickColumn(head, KIND_ALIASES_WEAK);
  if (weak < 0) return weak;
  // 抽样看这一列到底是不是方向词；不是就当作「没有方向列」，交给金额符号/分列判断
  const sample = body
    .slice(0, 40)
    .map((r) => String(r[weak] == null ? '' : r[weak]).trim())
    .filter((v) => v !== '');
  if (!sample.length) return -1;
  const hits = sample.filter(looksLikeDirectionValue).length;
  return hits / sample.length >= 0.6 ? weak : -1;
}

/** 统一的条目装配：id 用「导入」前缀 + 序号（不与本机 id 冲突），createdAt 用传入的 now */
function buildEntry(
  kind: LedgerKind,
  categoryId: string,
  date: string,
  amount: number,
  note: string,
  index: number,
  now: string,
  externalId?: string
): LedgerEntry {
  const entry: LedgerEntry = {
    id: `lg_imp_${index}_${Math.abs(hash32(`${date}|${kind}|${amount}|${note}${externalId ? '|' + externalId : ''}`)).toString(36)}`,
    amount: Math.abs(amount),
    kind,
    categoryId,
    ...(note ? { note } : {}),
    ...(externalId ? { externalId } : {}),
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
 * 读导出 JSON 里的分类数组（2026-11-29 P1-1）。
 * 只认结构完整的（id/name/kind 齐全且 kind 合法），脏数据一律丢掉 ——
 * 分类是**方向判定**的输入，带脏 kind 进来会让金额算到错的桶里。
 */
function readExportedCategories(raw: unknown): LedgerCategory[] {
  if (!Array.isArray(raw)) return [];
  const out: LedgerCategory[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    const id = typeof c.id === 'string' ? c.id.trim() : '';
    const name = typeof c.name === 'string' ? c.name.trim() : '';
    const kind = c.kind === 'expense' || c.kind === 'income' ? c.kind : null;
    if (!id || !name || !kind) continue;
    out.push({
      id,
      name,
      kind,
      icon: typeof c.icon === 'string' ? c.icon : ''
    });
  }
  return out;
}

/**
 * 解析导入文件。
 * @param text 文件全文
 * @param ctx categories 本机分类（用于分类解析）、existing 本机已有条目（用于去重）、now createdAt 基准
 */
export function parseLedgerImport(
  input: string | Uint8Array,
  ctx: { categories: LedgerCategory[]; existing?: LedgerEntry[]; now?: string }
): LedgerImportResult {
  const categories = ctx.categories || [];
  const existing = ctx.existing || [];
  const now = ctx.now || new Date().toISOString();
  const result: LedgerImportResult = {
    format: 'unknown',
    entries: [],
    rejected: [],
    skipped: [],
    duplicates: 0,
    unknownCategories: [],
    missingCategories: [],
    inferredEntryIds: [],
    total: 0
  };

  // ── 0. 字节输入：xlsx（微信账单）或 GBK/UTF-8 的 CSV（支付宝账单）──
  let text = typeof input === 'string' ? input : '';
  let rows: string[][] | null = null;
  if (typeof input !== 'string') {
      if (isZipContainer(input)) {
      try {
        rows = parseXlsxRows(input);
        result.format = 'bill-xlsx';
      } catch (err) {
        result.rejected.push({ row: 0, reason: 'batch', detail: `xlsx 读取失败：${(err as Error)?.message || '未知原因'}` });
        return result;
      }
    } else {
      const decoded = decodeLedgerBytes(input);
      if (!decoded.ok) {
        result.rejected.push({
          row: 0,
          reason: 'batch',
          detail: '这个环境解不了 GBK 编码（支付宝导出的账单是 GBK）⇒ 请改用「粘贴内容」把账单文本贴进来'
        });
        return result;
      }
      text = decoded.text;
      if (looksLikeBrokenUtf8(text)) {
        result.rejected.push({ row: 0, reason: 'batch', detail: '文件内容是乱码（编码认不出）⇒ 请改用「粘贴内容」' });
        return result;
      }
    }
  }

  if (rows) {
    // xlsx：先定位表头行（微信账单前面有十几行「导出说明」）
    const headerIdx = findHeaderRow(rows);
    if (headerIdx < 0) {
      result.rejected.push({ row: 0, reason: 'batch', detail: '这张表里找不到账单表头（需要同时有「日期/交易时间」与「金额」两列）' });
      return result;
    }
    result.format = 'bill-xlsx';
    parseBillRows(rows, headerIdx, result, categories, now);
    dedupeEntries(result, existing);
    return result;
  }

  const format = detectLedgerImportFormat(text);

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
    /**
     * ★ 2026-11-29（P1-1）：导出 JSON 里**带回了分类**（含用户自建分类）。
     *   改前行为：只用本机分类解析 categoryId ⇒ 换设备/恢复备份时，
     *   用户自建分类下的条目**整批被拒收**（实测 jsonOnFreshDevice imported=1 / rejected=1）。
     *   现在：先把导出里带回来的分类并进解析用的分类表，
     *   并把「本机确实没有、需要新建」的分类回报给页面（页面负责在本机建出来）。
     */
    const exportedCats = readExportedCategories(j.categories);
    const localById = new Map(categories.map((c) => [c.id, c]));
    const localByNameKind = new Map(categories.map((c) => [`${c.kind}|${c.name}`, c]));
    /** 导出 id → 本机 id：用户在新设备重建过同名分类时也能对上 */
    const idAlias = new Map<string, string>();
    for (const c of exportedCats) {
      const sameId = localById.get(c.id);
      if (sameId) {
        idAlias.set(c.id, sameId.id);
        continue;
      }
      const sameName = localByNameKind.get(`${c.kind}|${c.name}`);
      if (sameName) {
        idAlias.set(c.id, sameName.id);
        continue;
      }
      // 本机没有 ⇒ 需要新建（页面建出来后按 id 回填）
      idAlias.set(c.id, c.id);
      result.missingCategories.push(c);
    }
    /** 解析用的分类池 = 本机分类 + 导出里本机没有的（后者先占位，页面建好后回填 id） */
    const pool = [...categories, ...exportedCats.filter((c) => !localById.has(c.id))];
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
      const rawCatId = String(r.categoryId || '');
      const catId = idAlias.get(rawCatId) || rawCatId;
      const cat = pool.find((c) => c.id === catId && c.kind === kind);
      if (!cat) {
        result.rejected.push({ row: i + 1, reason: 'semantic', detail: '分类不存在或方向不一致' });
        return;
      }
      const note = typeof r.note === 'string' ? r.note.trim().slice(0, 100) : '';
      // 2026-11-29（P0-B）：**交易号要一起带过来** —— 它是去重的首选键，
      //   丢了它，导出→导入→再导入就会把同一笔账写两遍（收入/支出翻倍）。
      const externalId = typeof r.externalId === 'string' ? r.externalId.trim().slice(0, 64) : '';
      result.entries.push(buildEntry(kind, cat.id, date, Math.abs(amount), note, i, now, externalId));
    });
  } else {
    const csvRows = parseCsv(text);
    // 2026-11-27：表头行可能不在第 1 行（微信账单 xlsx 前面有十几行「导出说明」）
    const headerIdx = findHeaderRow(csvRows);
    if (headerIdx < 0) {
      result.rejected.push({ row: 0, reason: 'batch', detail: '这份文件里找不到账单表头（需要同时有「日期/交易时间」与「金额」两列）' });
      return result;
    }
    const head = (csvRows[headerIdx] || []).map((h) => String(h || '').trim().toLowerCase());
    /**
     * ★ 2026-12-10：账单 CSV 与 xlsx **共用同一条解析路径**（parseBillRows）。
     *   改前两份实现各写一遍列识别与方向判定 ⇒ 支付宝账单能导、微信 xlsx 能导，
     *   但两边的修法会漂移（例如微信的「商品」列从未被映射成备注）。
     *   本机导出的 CSV（app-csv）走另一条路：它带 categoryId / kind / externalId，语义不同。
     */
    const isApp = format === 'app-csv' || APP_CSV_HEADER_LOWER.every((h) => head.includes(h));
    if (!isApp) {
      // 2026-12-10：format 要如实写回来 —— 旧版账单 CSV 走完解析后 format 仍是 'unknown'，
      //   排查「这份文件到底被认成什么」时会误导。
      result.format = 'bill-csv';
      parseBillRows(csvRows, headerIdx, result, categories, now);
      dedupeEntries(result, existing);
      return result;
    }
    const body = csvRows.slice(headerIdx + 1).filter((r) => r.some((c) => String(c || '').trim() !== ''));
    result.total = body.length;
    const colDate = head.indexOf('date');
    const colAmount = head.indexOf('amount');
    const colKind = head.indexOf('kind');
    const colCat = head.indexOf('categoryid');
    const colCatName = head.indexOf('categoryname');
    const colNote = head.indexOf('note');
    // 2026-11-29（P0-B）：本机导出的 CSV 现在**带 externalId 列** ⇒ 导入时能拿到交易号（去重首选键）。
    //   ⚠ 只在**列存在**时取；老版本导出的 CSV 没有这一列 ⇒ colExtId = -1，退回「同日同额+备注」去重。
    const colExtId = head.indexOf('externalid');
    const cell = (row: string[], idx: number) => (idx >= 0 ? String(row[idx] == null ? '' : row[idx]).trim() : '');

    body.forEach((row, i) => {
      const rowNo = headerIdx + i + 2; // 1 基行号（表头所在行也算）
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
      /**
       * ★ 2026-11-29（P0-A）：方向判定收口到 decideLedgerDirection。
       *   改前行为：`if (!kind) kind = rawAmount < 0 ? 'expense' : 'expense'` —— **恒等式**，
       *   两个分支都返回 expense ⇒ 没有「收/支」列时**收入行被记成支出**（¥8000 工资变支出）。
       *   现在：写明了就用写明的；「不计收支/转账」整行跳过；没写就按符号推（标 inferred）；
       *   认不出 ⇒ 拒收该行（不猜）。
       */
      const decision = decideLedgerDirection(cell(row, colKind), rawAmount);
      if (decision.outcome === 'neutral') {
        result.skipped.push({ row: rowNo, detail: decision.detail });
        return;
      }
      if (decision.outcome === 'unknown') {
        result.rejected.push({ row: rowNo, reason: 'semantic', detail: decision.detail });
        return;
      }
      const kind = decision.kind;
      const amount = Math.abs(rawAmount);
      // 2026-11-29（P1-7）：本机导出的 CSV 同时带 categoryId 与 categoryName ⇒ 先按 id 精确命中，
      //   命中不了再按名字（分类改名后重导仍能对上）。
      const catIdCell = cell(row, colCat);
      const catName = cell(row, colCatName) || cell(row, colCat);
      const resolved = resolveLedgerCategoryId(catName, kind, categories, catIdCell);
      if (!resolved.matched && catName && !result.unknownCategories.includes(catName)) {
        result.unknownCategories.push(catName);
      }
      const note = cell(row, colNote).slice(0, 100);
      const externalId = cell(row, colExtId).slice(0, 64);
      const entry = buildEntry(kind, resolved.id, date, amount, note, i, now, externalId);
      if (decision.outcome === 'inferred') result.inferredEntryIds.push(entry.id);
      result.entries.push(entry);
    });
  }

  // 去重：优先用「外部交易号」（同一笔账在两台设备/两次导出里号是一样的）；
  // 没有交易号的才退回「同一天 + 同方向 + 同金额 + 同分类」。
  dedupeEntries(result, existing);
  return result;
}

/**
 * 去重键（无交易号时用）：日期 + 方向 + 金额 + 分类 + **备注**（金额按分取整，避免浮点误差）。
 *
 * ★ 2026-11-29（P1-2）：改前键里**没有备注** ⇒ 退化成「同日+同向+同额+同类」，
 *   于是「同一天两笔 ¥25.50 的午饭和晚饭」只剩一条（实测 sameAmountNoExtId count=1/duplicates=1）
 *   ⇒ 用户的真实消费被静默删掉一笔。
 *   现在把备注也纳入键：**只有逐字相同的一行**才算重复
 *   （同一份账单里两行完全一样 ⇒ 几乎必然是导出重复，删掉是对的）。
 */
function dupKey(
  date: string,
  kind: LedgerKind,
  amount: number,
  categoryId: string,
  note?: string
): string {
  return `${date}|${kind}|${Math.round(amount * 100)}|${categoryId}|${note || ''}`;
}


/* ------------------------------------------------------------------ *
 * 工具函数
 * ------------------------------------------------------------------ */

/** 表头里是否命中某个别名（**包含**语义）。
 *  为什么不是精确匹配：微信账单的金额列叫「金额(元)」，支付宝叫「交易金额(元)」
 *  —— 带单位后缀时精确匹配必然落空（参考 campus-ledger 的 normHeader：去掉「(元)」后再比）。 */
function hasAlias(head: string[], aliases: string[]): boolean {
  return aliases.some((a) => {
    const key = a.toLowerCase();
    return head.some((h) => h.includes(key));
  });
}

/**
 * 定位表头行（2026-11-27；2026-12-10 补银行流水）：微信账单的 xlsx 前面有十几行
 * 「导出说明 / 统计说明」，支付宝账单前面有 4 行说明 ⇒ 表头不在第 1 行。
 * 判据：同一行里同时命中「日期/交易日」与（「金额」**或** 收入/支出分列）三选一。
 * 找不到返回 -1（调用方据此整批拒收，**不猜**）。
 */
export function findHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 60);
  for (let i = 0; i < limit; i++) {
    const head = (rows[i] || []).map((h) => String(h || '').trim().toLowerCase());
    if (!head.length) continue;
    if (APP_CSV_HEADER_LOWER.every((h) => head.includes(h))) return i;
    if (!hasAlias(head, BILL_ALIASES.date)) continue;
    if (hasAlias(head, BILL_ALIASES.amount)) return i;
    // 银行流水：收入、支出分两列，没有单一「金额」列
    if (hasAlias(head, BILL_ALIASES.amountIn) || hasAlias(head, BILL_ALIASES.amountOut)) return i;
  }
  return -1;
}

/** 通用账单表格解析（xlsx 与 CSV 共用同一套列识别与判定） */
function parseBillRows(
  rows: string[][],
  headerIdx: number,
  result: LedgerImportResult,
  categories: LedgerCategory[],
  now: string
): void {
  const head = (rows[headerIdx] || []).map((h) => String(h || '').trim().toLowerCase());
  const body = rows.slice(headerIdx + 1).filter((r) => r.some((c) => String(c || '').trim() !== ''));
  result.total = body.length;
  const colDate = pickColumn(head, BILL_ALIASES.date);
  const colAmount = pickColumn(head, BILL_ALIASES.amount);
  const colIn = pickColumn(head, BILL_ALIASES.amountIn);
  const colOut = pickColumn(head, BILL_ALIASES.amountOut);
  /** 分列金额：没有单一「金额」列、但有收入/支出（借方/贷方）两列之一 ⇒ 走分列判定 */
  const useSplit = colAmount < 0 && (colIn >= 0 || colOut >= 0);
  const colKind = pickDirectionColumn(head, body, !useSplit);
  const colType = pickColumn(head, BILL_ALIASES.tradeType);
  const colCat = pickColumn(head, BILL_ALIASES.category);
  const colNote = pickColumn(head, BILL_ALIASES.note);
  const colParty = pickColumn(head, BILL_ALIASES.counterparty);
  const colExtId = pickColumn(head, BILL_ALIASES.externalId);
  const cell = (row: string[], idx: number) => (idx >= 0 ? String(row[idx] == null ? '' : row[idx]).trim() : '');

  body.forEach((raw, i) => {
    const rowNo = headerIdx + i + 2;
    // 全空行：CSV 末尾常见，既不是数据也不是错误（不计数、不报）
    if (!raw.some((c) => String(c == null ? '' : c).trim() !== '')) return;
    // 分隔线 / 汇总行（支付宝账单末尾的 `-----`、`共 N 笔记录`）⇒ 归入「非数据行」
    if (isNonDataRow(raw.map((c) => String(c == null ? '' : c).trim()))) {
      result.skipped.push({ row: rowNo, detail: '非数据行（分隔线 / 汇总行），已忽略' });
      return;
    }
    /**
     * 列数必须与表头一致 —— **不做「补齐/截断」**。
     *   少一列可能意味着数据整体左移（A 列的值被当成 B 列），多一列同理：
     *   最典型的是金额里带千分位逗号却没加引号（`1,299.00` 会被切成两格）。
     *   猜着对齐会把错值写进账本，所以一律拒收这一行，并把行号与列数报出来。
     */
    const row = raw.map((c) => String(c == null ? '' : c).trim());
    if (row.length !== head.length) {
      result.rejected.push({
        row: rowNo,
        reason: 'structure',
        detail: `列数与表头不一致（表头 ${head.length} 列，本行 ${row.length} 列）—— 常见原因：金额里的千分位逗号没加引号，或该行多/少了一个逗号`
      });
      return;
    }

    const dateRaw = cell(row, colDate);
    const date = normalizeLedgerDate(dateRaw);
    if (!date) {
      result.rejected.push({
        row: rowNo,
        reason: 'semantic',
        detail: dateRaw ? `日期「${dateRaw.slice(0, 24)}」认不出（需要年月日）` : '日期是空的'
      });
      return;
    }

    /* ---------------- 金额与方向 ---------------- */
    const kindRaw = cell(row, colKind);
    let amount = 0;
    let kind: LedgerKind | null = null;
    let inferred = false;

    if (useSplit) {
      // 银行流水：收入列有值 = 收入；支出列有值 = 支出
      const inRaw = cell(row, colIn);
      const outRaw = cell(row, colOut);
      const inAmt = inRaw ? normalizeLedgerAmount(inRaw) : null;
      const outAmt = outRaw ? normalizeLedgerAmount(outRaw) : null;
      const hasIn = inAmt != null && inAmt !== 0;
      const hasOut = outAmt != null && outAmt !== 0;
      if (hasIn && hasOut) {
        result.rejected.push({
          row: rowNo,
          reason: 'semantic',
          detail: `收入与支出两列同时有金额（收入 ${inRaw} / 支出 ${outRaw}），看不出方向`
        });
        return;
      }
      if (!hasIn && !hasOut) {
        result.rejected.push({
          row: rowNo,
          reason: 'semantic',
          detail: `收入与支出两列都没有金额（收入「${inRaw}」支出「${outRaw}」）`
        });
        return;
      }
      kind = hasIn ? 'income' : 'expense';
      amount = Math.abs((hasIn ? inAmt : outAmt) as number);
      // 表里另有明确的「收/支 / 借贷标志」列时，必须与金额列一致，否则不猜
      if (!isPlaceholderCell(kindRaw)) {
        const decided = decideLedgerDirection(kindRaw, kind === 'income' ? amount : -amount);
        if (decided.outcome === 'neutral') {
          result.skipped.push({ row: rowNo, detail: decided.detail });
          return;
        }
        if (decided.outcome === 'unknown') {
          result.rejected.push({ row: rowNo, reason: 'semantic', detail: decided.detail });
          return;
        }
        if (decided.kind !== kind) {
          result.rejected.push({
            row: rowNo,
            reason: 'semantic',
            detail: `方向列写「${kindRaw}」但金额落在「${kind === 'income' ? '收入' : '支出'}」列，两者矛盾`
          });
          return;
        }
      }
    } else {
      const amountRaw = cell(row, colAmount);
      const rawAmount = normalizeLedgerAmount(amountRaw);
      if (rawAmount == null) {
        result.rejected.push({
          row: rowNo,
          reason: 'semantic',
          detail: amountRaw ? `金额「${amountRaw.slice(0, 24)}」不是数字` : '金额是空的'
        });
        return;
      }
      /**
       * ★ 2026-12-10：微信账单里「收/支」是 `/`（零钱提现、充值这类的占位符）。
       *   旧逻辑把它当「认不出的方向值」⇒ 整行拒收并报错，用户只看到一句看不懂的提示。
       *   现在：先看「交易类型」是不是提现/充值/还款这类**不计收支**的交易 ⇒ 整行跳过；
       *   否则仍然拒收（宁可少收一行，也不把方向猜成收入）。
       */
      if (isPlaceholderCell(kindRaw) && kindRaw) {
        const typeRaw = cell(row, colType);
        if (typeRaw && NEUTRAL_TRADE_TYPE_PATTERN.test(typeRaw)) {
          result.skipped.push({ row: rowNo, detail: `「${typeRaw}」不计收支（方向列是「${kindRaw}」）` });
          return;
        }
        result.rejected.push({
          row: rowNo,
          reason: 'semantic',
          detail: `方向列是「${kindRaw}」，且交易类型「${typeRaw || '空'}」看不出是转账类，未导入`
        });
        return;
      }
      const decision = decideLedgerDirection(kindRaw, rawAmount);
      if (decision.outcome === 'neutral') {
        result.skipped.push({ row: rowNo, detail: decision.detail });
        return;
      }
      if (decision.outcome === 'unknown') {
        result.rejected.push({ row: rowNo, reason: 'semantic', detail: decision.detail });
        return;
      }
      kind = decision.kind;
      amount = Math.abs(rawAmount);
      inferred = decision.outcome === 'inferred';
    }

    /* ---------------- 分类与备注 ---------------- */
    const catName = cell(row, colCat);
    const resolved = resolveLedgerCategoryId(catName, kind, categories);
    if (!resolved.matched && catName && !result.unknownCategories.includes(catName)) {
      result.unknownCategories.push(catName);
    }
    /**
     * 备注（2026-12-10）：账单里最有信息量的是「交易对方 + 商品」。
     *   改前：微信账单的备注列是 `/` ⇒ 每条笔记的备注都是 "/"（商品列从未被读），
     *   而备注又要参与去重键 ⇒ 账目看得见但完全分不清是哪笔。
     *   现在：交易对方 · 商品/说明（去掉 `/`、`-` 这类占位符），没有对方就只用商品。
     */
    const noteCell = isPlaceholderCell(cell(row, colNote)) ? '' : cell(row, colNote);
    const partyCell =
      colParty >= 0 && colParty !== colNote && !isPlaceholderCell(cell(row, colParty)) ? cell(row, colParty) : '';
    const note = [partyCell, noteCell].filter(Boolean).join(' · ').slice(0, 100);
    const externalId = cell(row, colExtId).slice(0, 64);
    const entry = buildEntry(kind, resolved.id, date, amount, note, i, now, externalId);
    if (inferred) result.inferredEntryIds.push(entry.id);
    result.entries.push(entry);
  });
}

/**
 * 去重（2026-11-27 首发 / 2026-11-29 P0-B+P1-2 修订）：
 *   ① **首选外部交易号**（同一笔账在两台设备/两次导出里号是一样的）；
 *   ② 没有交易号的才退回「同一天 + 同方向 + 同金额 + 同分类 + **同备注**」。
 *
 * ★ 为什么 ② 要带备注（改前行为）：只按「同日+同额+同类」会把**同一天两笔同额的真实消费**
 *   （午饭 25.50 / 晚饭 25.50）误删一条 —— 用户的账凭空少一笔且页面不报错。
 *   带上备注后，只有「逐字相同」的行才算重复。
 *
 * ★ P0-B 的另一半在**写入侧**：`addEntry` 必须把 externalId **落库**，
 *   否则首次导入后本机条目只剩「cmp:」键，再解析同一份文件仍是「ext:」键 ⇒ 键永不相等
 *   ⇒ 同一份账单重复导入会把全部条目再写一遍（收入/支出翻倍，且没有撤销入口）。
 */
function dedupeEntries(result: LedgerImportResult, existing: LedgerEntry[]): void {
  const keyOf = (e: LedgerEntry) =>
    e.externalId ? `ext:${e.externalId}` : `cmp:${dupKey(e.date, e.kind, e.amount, e.categoryId, e.note)}`;
  const seen = new Set(existing.map(keyOf));
  const kept: LedgerEntry[] = [];
  for (const e of result.entries) {
    const key = keyOf(e);
    if (seen.has(key)) {
      result.duplicates += 1;
      continue;
    }
    seen.add(key);
    kept.push(e);
  }
  result.entries = kept;
}
