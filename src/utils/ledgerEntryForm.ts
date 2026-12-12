/**
 * 记账录入表单 → 接口载荷 / 日期分组（纯函数，零 I/O）。
 * 日期与备注曾被提交载荷丢掉，导致补记/改日期/备注无效；抽出来便于回归断言。
 *
 * ⚠️ 2026-12-12（合并）：归一化口径**只有一份实现** —— 全部委托给 `utils/ledgerInput.ts`
 *   （分片线把「日期非法 / 金额非法」的原因码、kind 透传、note 无条件带都放在那里；
 *   数据层的「清空备注 / 改方向」修复要靠入口不吞字段才在产品路径上生效）。
 *   这里保留函数名是因为 `verify-ledger-entry-fields` 按这层验端到端读写闭环；
 *   两边各写一份归一化迟早分叉成「门禁绿、页面错」。
 */
import type { LedgerEntry, LedgerKind } from '../types';
import type { AddEntryPayload } from '../data/ledger';
import {
  buildLedgerEntryPatch,
  buildLedgerEntryPayload,
  LEDGER_NOTE_MAX,
  type LedgerEntryInput
} from './ledgerInput';

export { LEDGER_NOTE_MAX };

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
  const r = buildLedgerEntryPayload(form as LedgerEntryInput, form.date);
  // 构造失败（金额/日期非法）时不编造字段：原样交给数据层拒绝。
  // 假装成功会写进一条错账，而页面侧已有字段级提示。
  if (r.ok) return r.payload;
  return {
    amount: form.amount,
    kind: form.kind,
    categoryId: form.categoryId,
    date: form.date,
    ...(form.note ? { note: form.note } : {})
  };
}

/**
 * 编辑载荷：日期可改；备注传空串表示清除；**kind 必须带** ——
 * 否则编辑时切「支出/收入」，数据层只看到「另一个方向的分类」⇒ 判成方向不一致
 * ⇒ 只弹「保存失败」（用户不知道是方向不能改）。
 */
export function toUpdateEntryPatch(
  form: Pick<LedgerEntryForm, 'amount' | 'kind' | 'categoryId' | 'date' | 'note'>
): Partial<Pick<LedgerEntry, 'amount' | 'categoryId' | 'note' | 'date' | 'kind'>> {
  const r = buildLedgerEntryPatch(form as LedgerEntryInput, form.date);
  if (r.ok) return r.patch;
  return {
    amount: form.amount,
    kind: form.kind,
    categoryId: form.categoryId,
    date: form.date,
    note: form.note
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
