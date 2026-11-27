// 入口：被 esbuild 编译成 iife 后在 vm 里求值（verify-ledger-import.mjs 的配套文件）。
// 本模块纯逻辑，不引 Taro/React。
// 变量名别叫 t；别用 export（vm 无 ESM 解析器）。
import {
  parseLedgerImport,
  normalizeLedgerDate,
  normalizeLedgerAmount,
  resolveLedgerCategoryId,
  detectLedgerImportFormat
} from '@/utils/ledgerImport';
import { buildLedgerCsv, buildLedgerExportJson } from '@/utils/ledgerExport';
import type { LedgerCategory, LedgerEntry } from '@/types';

const NOW = '2026-11-27T00:00:00.000Z';

const categories: LedgerCategory[] = [
  { id: 'cat_food', name: '餐饮', icon: '🍜', kind: 'expense' },
  { id: 'cat_salary', name: '工资', icon: '💰', kind: 'income' },
  { id: 'cat_other_exp', name: '其他支出', icon: '📦', kind: 'expense' },
  { id: 'cat_other_inc', name: '其他收入', icon: '📥', kind: 'income' }
];

const entries: LedgerEntry[] = [
  { id: 'a', amount: 12.5, kind: 'expense', categoryId: 'cat_food', note: '午饭', date: '2026-11-20', createdAt: NOW },
  { id: 'b', amount: 8000, kind: 'income', categoryId: 'cat_salary', date: '2026-11-21', createdAt: NOW }
];

/** 通用账单 CSV（支付宝/微信导出的典型表头） */
const BILL_CSV = [
  '交易时间,交易金额,收/支,交易分类,商品说明',
  '2026-11-20 12:30:00,12.50,支出,餐饮,午饭',
  '2026/11/21,8000.00,收入,工资,月薪',
  '2026年11月22日,45,支出,医疗,买药'
].join('\n');

const out = {
  // 1. 归一化
  dateSlash: normalizeLedgerDate('2026/1/5'),
  dateCn: normalizeLedgerDate('2026年1月5日'),
  dateBad: normalizeLedgerDate('2026-02-30'),
  dateGarbage: normalizeLedgerDate('昨天'),
  amountYuan: normalizeLedgerAmount('¥12.30'),
  amountComma: normalizeLedgerAmount('1,234.50'),
  amountNeg: normalizeLedgerAmount('-45'),
  amountBad: normalizeLedgerAmount('abc'),
  amountZero: normalizeLedgerAmount('0'),
  // 2. 分类解析：方向必须一致（工资是收入，不能匹配到支出方向）
  catMatched: resolveLedgerCategoryId('餐饮', 'expense', categories).id,
  catUnknown: resolveLedgerCategoryId('医疗', 'expense', categories).id,
  catWrongKind: resolveLedgerCategoryId('工资', 'expense', categories).id,
  catIncome: resolveLedgerCategoryId('工资', 'income', categories).id,
  // 3. 格式识别
  fmtJson: detectLedgerImportFormat(JSON.stringify({ app: 'x', entries: [] })),
  fmtAppCsv: detectLedgerImportFormat(buildLedgerCsv(entries, categories)),
  fmtBillCsv: detectLedgerImportFormat(BILL_CSV),
  fmtGarbage: detectLedgerImportFormat('这不是账单'),
  // 4. 往返：本机导出 JSON → 导入
  //   ⚠️ JSON 导出**保持原序**（只有 CSV 导出才按日期倒序）⇒ 断言按集合比，别假设第一条是谁。
  roundTripJson: (() => {
    const text = buildLedgerExportJson(entries, categories, { daily: 100 }, NOW);
    const r = parseLedgerImport(text, { categories, existing: [], now: NOW });
    return {
      count: r.entries.length,
      summary: r.entries
        .map((e) => `${e.date}|${e.kind}|${e.amount}|${e.categoryId}`)
        .sort()
        .join(';'),
      rejected: r.rejected.length
    };
  })(),
  // 5. 往返：本机导出 CSV → 导入（导出时按日期倒序，导入后应能对上）
  roundTripCsv: (() => {
    const text = buildLedgerCsv(entries, categories);
    const r = parseLedgerImport(text, { categories, existing: [], now: NOW });
    return {
      count: r.entries.length,
      rejected: r.rejected.length,
      amounts: r.entries.map((e) => e.amount).sort((a, b) => a - b).join(','),
      kinds: r.entries.map((e) => e.kind).sort().join(',')
    };
  })(),
  // 6. 通用账单 CSV
  bill: (() => {
    const r = parseLedgerImport(BILL_CSV, { categories, existing: [], now: NOW });
    return {
      count: r.entries.length,
      rejected: r.rejected.length,
      unknown: r.unknownCategories.join('|'),
      kinds: r.entries.map((e) => e.kind).join(','),
      cats: r.entries.map((e) => e.categoryId).join(','),
      dates: r.entries.map((e) => e.date).join(',')
    };
  })(),
  // 7. 去重：与本机已有重复 + 批内重复
  dedupe: (() => {
    const dup = [
      '交易时间,交易金额,收/支,交易分类,商品说明',
      '2026-11-20,12.50,支出,餐饮,午饭', // 与本机已有（a）重复
      '2026-11-22,45,支出,餐饮,买药',
      '2026-11-22,45,支出,餐饮,买药' // 批内重复
    ].join('\n');
    const r = parseLedgerImport(dup, { categories, existing: entries, now: NOW });
    return { count: r.entries.length, duplicates: r.duplicates };
  })(),
  // 8. 拒收分层
  rejectStructure: (() => {
    const bad = ['交易时间,交易金额,收/支,交易分类,商品说明', '2026-11-20,12.50,支出'].join('\n');
    const r = parseLedgerImport(bad, { categories, existing: [], now: NOW });
    return { count: r.rejected.length, reason: r.rejected[0] ? r.rejected[0].reason : '' };
  })(),
  rejectSemantic: (() => {
    const bad = ['交易时间,交易金额,收/支,交易分类,商品说明', '昨天,12.50,支出,餐饮,午饭'].join('\n');
    const r = parseLedgerImport(bad, { categories, existing: [], now: NOW });
    return { count: r.rejected.length, reason: r.rejected[0] ? r.rejected[0].reason : '' };
  })(),
  rejectBatch: (() => {
    const r = parseLedgerImport('随便一段文字', { categories, existing: [], now: NOW });
    return { count: r.rejected.length, reason: r.rejected[0] ? r.rejected[0].reason : '' };
  })()
};
console.log(JSON.stringify(out));
