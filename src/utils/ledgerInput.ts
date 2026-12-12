/**
 * 记账录入的输入归一化（纯函数，零 I/O）。
 *
 * 为什么要有这一层（2026-12-02，记账域第二轮）：
 *   记账的类型注释早就承诺「date 是**发生日**，支持补记昨天」，但录入区只有金额+分类
 *   ⇒ 用户**无法补记**、**无法加备注**、**无法改日期**；手记账的 date 永远等于今天
 *   ⇒ 历史月份的汇总天然失真。
 *   补上 UI 入口之前，先把「用户输入 → 落库载荷」这段口径抽成纯函数：
 *   页面负责收输入并提示，数据层负责最终把关，两者用**同一套判定**（isValidLedgerDate），
 *   免得出现「页面以为日期合法、数据层拒绝 ⇒ 用户只看到一句『保存失败』」。
 *
 * 口径：
 *   · 备注：trim 后最多 100 字（与 data/ledger.ts 的落库截断一致）
 *   · 日期：留空 = 今天（新增时）/ 保持原值（编辑时）；非空必须是真实存在的 'YYYY-MM-DD'
 *   · 金额：必须是 > 0 的有限数，落库前先四舍五入到分（与 data/ledger.ts 一致）
 */
import { isValidLedgerDate } from './ledgerDate';
import { roundMoney } from './money';

/** 备注最大长度（与 data/ledger.ts 落库时的截断一致） */
export const LEDGER_NOTE_MAX = 100;

export type LedgerKind = 'expense' | 'income';

/** 备注归一化：非字符串 ⇒ 空串；trim 后截到上限 */
export function normalizeLedgerNote(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, LEDGER_NOTE_MAX);
}

/** 日期归一化：留空 ⇒ fallback（新增=今天，编辑=原日期）；非空必须是真实日期 */
export function normalizeLedgerDateInput(
  raw: unknown,
  fallback: string
): { ok: true; date: string } | { ok: false; reason: 'invalid' } {
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (!v) return { ok: true, date: fallback };
  if (!isValidLedgerDate(v)) return { ok: false, reason: 'invalid' };
  return { ok: true, date: v };
}

export interface LedgerEntryInput {
  /** 金额（用户输入是字符串，这里也接受 number） */
  amount: string | number;
  kind: LedgerKind;
  categoryId: string;
  note?: string;
  /** 日期输入（留空 = 用 fallback） */
  date?: string;
}

/** 新增一条的载荷 */
export interface LedgerEntryPayload {
  amount: number;
  kind: LedgerKind;
  categoryId: string;
  note?: string;
  date: string;
}

export type LedgerInputResult =
  | { ok: true; payload: LedgerEntryPayload }
  | { ok: false; reason: 'amount' | 'date' };

/**
 * 新增一条的载荷构造。
 * 失败时给出**可区分的原因**（金额 / 日期）⇒ 页面能分别提示，而不是笼统的「保存失败」。
 */
export function buildLedgerEntryPayload(input: LedgerEntryInput, today: string): LedgerInputResult {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'amount' };
  const d = normalizeLedgerDateInput(input.date, today);
  if (!d.ok) return { ok: false, reason: 'date' };
  const note = normalizeLedgerNote(input.note);
  return {
    ok: true,
    payload: {
      // 2026-12-03：取整收口到 utils/money（Math.round(x*100)/100 把 1.005 读成 1.00）
      amount: roundMoney(amount),
      kind: input.kind,
      categoryId: input.categoryId,
      ...(note ? { note } : {}),
      date: d.date
    }
  };
}

/**
 * 编辑一条的载荷构造。
 * 与新增的差别只有一个：**日期留空 = 保持原日期**（不能因为清空输入框就把账目改到今天）。
 * 金额非法 / 日期非法同样拒绝。
 */
export function buildLedgerEntryPatch(
  input: LedgerEntryInput,
  prevDate: string
): {
  ok: true;
  patch: { amount: number; kind: LedgerKind; categoryId: string; note: string; date?: string };
} | { ok: false; reason: 'amount' | 'date' } {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'amount' };
  const raw = typeof input.date === 'string' ? input.date.trim() : '';
  const d = normalizeLedgerDateInput(raw, prevDate);
  if (!d.ok) return { ok: false, reason: 'date' };
  const note = normalizeLedgerNote(input.note);
  return {
    ok: true,
    patch: {
      amount: roundMoney(amount),
      // 2026-12-03：**必须**把 kind 带上 —— 否则编辑时切了「支出/收入」，
      // 数据层只看到「另一个方向的分类」，判定为方向不一致 ⇒ 返回 null
      // ⇒ 页面只弹「保存失败」（用户根本不知道是方向不能改）。
      kind: input.kind,
      categoryId: input.categoryId,
      /**
       * 2026-12-03：note **无条件**带上（空串也要带）。
       * 改前是 `...(note ? { note } : {})` —— 用户把备注删空时这个 key 直接消失，
       * 数据层收到 `patch.note === undefined` ⇒ 当成「没改备注」⇒ 旧备注原样保留。
       * 数据层那边的「清空备注」修复因此被入口吞掉（实测：清空后仍显示「午饭」）。
       */
      note,
      ...(raw ? { date: d.date } : {})
    }
  };
}
