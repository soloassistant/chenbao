/**
 * 记账录入表单 → 接口载荷 / 日期分组（纯函数，零 I/O）。
 * 日期与备注曾被提交载荷丢掉，导致补记/改日期/备注无效；抽出来便于回归断言。
 */
import type { LedgerEntry, LedgerKind } from '../types';
import type { AddEntryPayload } from '../data/ledger';

/** 与 data/ledger.ts 的落库截断口径一致（100 字） */
export const LEDGER_NOTE_MAX = 100;

export interface LedgerEntryForm {
  amount: number;
  kind: LedgerKind;
  categoryId: string;
  /** 'YYYY-MM-DD'，页面默认今天，可回填修改做补记 */
  date: string;
  note: string;
}

/** 新增载荷：日期/备注必须一起提交，否则补记与备注在界面上永远无效 */
export function toAddEntryPayload(form: LedgerEntryForm): AddEntryPayload {
  const note = form.note.trim().slice(0, LEDGER_NOTE_MAX);
  return {
    amount: form.amount,
    kind: form.kind,
    categoryId: form.categoryId,
    date: form.date,
    ...(note ? { note } : {})
  };
}

/** 编辑载荷：日期可改；备注传空串表示清除 */
export function toUpdateEntryPatch(
  form: Pick<LedgerEntryForm, 'amount' | 'categoryId' | 'date' | 'note'>
): Partial<Pick<LedgerEntry, 'amount' | 'categoryId' | 'note' | 'date'>> {
  return {
    amount: form.amount,
    categoryId: form.categoryId,
    date: form.date,
    note: form.note.trim().slice(0, LEDGER_NOTE_MAX)
  };
}

/** 明细按记账日期倒序分组（与导出 CSV 行序一致） */
export function groupEntriesByDateDesc(entries: LedgerEntry[]): Array<[string, LedgerEntry[]]> {
  const map = new Map<string, LedgerEntry[]>();
  entries.forEach((e) => {
    const arr = map.get(e.date) || [];
    arr.push(e);
    map.set(e.date, arr);
  });
  return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
}
