// 入口：被 esbuild 编译成 iife 后在 vm 里求值（verify-ledger-import.mjs 的配套文件）。
// 本模块纯逻辑，不引 Taro/React。
// 变量名别叫 t；别用 export（vm 无 ESM 解析器）。
import {
  parseLedgerImport,
  normalizeLedgerDate,
  normalizeLedgerAmount,
  resolveLedgerCategoryId,
  detectLedgerImportFormat,
  findHeaderRow
} from '@/utils/ledgerImport';
import { decodeLedgerBytes, looksLikeBrokenUtf8 } from '@/utils/ledgerImport/decode';
import { excelSerialToDate, parseXlsxRows, isZipContainer } from '@/utils/ledgerImport/xlsx';
import { buildLedgerCsv, buildLedgerExportJson } from '@/utils/ledgerExport';
import { zipSync, strToU8 } from 'fflate';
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
  })(),
  // 7. 编码判定（2026-11-27：支付宝导出的账单是 GBK，按 UTF-8 硬读会整批拒收）
  gbk: (() => {
    // 假解码器：utf-8 严格模式抛错（模拟非法 UTF-8 字节），gbk 返回可读文本
    const calls: string[] = [];
    const factory = (label: string) => {
      calls.push(label);
      if (label === 'utf-8') {
        return {
          decode: () => {
            throw new Error('invalid utf-8');
          }
        };
      }
      return { decode: () => '交易时间,交易金额\n2026-11-20,12.50' };
    };
    const bytes = new Uint8Array([0xd6, 0xd0, 0xcc, 0xec, 0xca, 0xd0, 0xb5]);
    const r = decodeLedgerBytes(bytes, { factory });
    return { encoding: r.encoding, ok: r.ok, tried: calls.join('>') };
  })(),
  gbkUnsupported: (() => {
    // 环境不支持 GBK（如微信小程序基础库没有 TextDecoder）：必须**如实说解不了**，不能给乱码
    const factory = (label: string) => {
      if (label === 'utf-8') return { decode: () => { throw new Error('invalid utf-8'); } };
      throw new Error('unsupported label');
    };
    const r = decodeLedgerBytes(new Uint8Array([0xd6, 0xd0]), { factory });
    return { encoding: r.encoding, ok: r.ok, text: r.text };
  })(),
  mojibake: looksLikeBrokenUtf8('交易时间 ä½ å¥½ çš„è´¢'),
  // 8. xlsx（微信账单）：zip 容器 + 表头行不在第 1 行
  xlsx: (() => {
    const sheet = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<worksheet><sheetData>',
      '<row r="1"><c r="A1" t="inlineStr"><is><t>微信支付账单明细</t></is></c></row>',
      '<row r="2"><c r="A2" t="inlineStr"><is><t>导出说明：仅供个人对账使用</t></is></c></row>',
      '<row r="3"><c r="A3" t="inlineStr"><is><t>统计说明</t></is></c></row>',
      '<row r="4"><c r="A4" t="inlineStr"><is><t>常见问题</t></is></c></row>',
      '<row r="5"><c r="A5" t="inlineStr"><is><t>交易时间</t></is></c><c r="B5" t="inlineStr"><is><t>交易类型</t></is></c><c r="C5" t="inlineStr"><is><t>交易对方</t></is></c><c r="D5" t="inlineStr"><is><t>商品</t></is></c><c r="E5" t="inlineStr"><is><t>收/支</t></is></c><c r="F5" t="inlineStr"><is><t>金额(元)</t></is></c><c r="G5" t="inlineStr"><is><t>交易单号</t></is></c></row>',
      '<row r="6"><c r="A6" t="inlineStr"><is><t>2026-11-20 12:30:00</t></is></c><c r="B6" t="inlineStr"><is><t>商户消费</t></is></c><c r="C6" t="inlineStr"><is><t>楼下便利店</t></is></c><c r="D6" t="inlineStr"><is><t>午饭</t></is></c><c r="E6" t="inlineStr"><is><t>支出</t></is></c><c r="F6"><v>12.5</v></c><c r="G6" t="inlineStr"><is><t>4200001234567890</t></is></c></row>',
      '<row r="7"><c r="A7" t="inlineStr"><is><t>2026-11-21 09:00:00</t></is></c><c r="B7" t="inlineStr"><is><t>转账</t></is></c><c r="C7" t="inlineStr"><is><t>工资</t></is></c><c r="D7" t="inlineStr"><is><t>月薪</t></is></c><c r="E7" t="inlineStr"><is><t>收入</t></is></c><c r="F7"><v>8000</v></c><c r="G7" t="inlineStr"><is><t>4200009999999999</t></is></c></row>',
      '</sheetData></worksheet>'
    ].join('');
    const bytes = zipSync({
      'xl/worksheets/sheet1.xml': strToU8(sheet),
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types/>')
    });
    const rows = parseXlsxRows(bytes);
    const headerIdx = findHeaderRow(rows);
    const parsed = parseLedgerImport(bytes, { categories, existing: [], now: NOW });
    return {
      isZip: isZipContainer(bytes),
      rowCount: rows.length,
      headerIdx,
      format: parsed.format,
      count: parsed.entries.length,
      rejected: parsed.rejected.length,
      firstAmount: parsed.entries[0] ? parsed.entries[0].amount : null,
      firstKind: parsed.entries[0] ? parsed.entries[0].kind : null,
      firstExternalId: parsed.entries[0] ? parsed.entries[0].externalId || '' : null,
      secondKind: parsed.entries[1] ? parsed.entries[1].kind : null
    };
  })(),
  // 9. 交易单号作为**首选去重键**：同一天两笔同额但号不同 ⇒ 两条都要留
  extIdDedupe: (() => {
    const csv = [
      '交易时间,交易金额,收/支,交易分类,商品说明,交易单号',
      '2026-11-20,12.50,支出,餐饮,午饭,A1',
      '2026-11-20,12.50,支出,餐饮,午饭,B2'
    ].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return { count: r.entries.length, duplicates: r.duplicates, ids: r.entries.map((e) => e.externalId || '').join('|') };
  })(),
  extIdSame: (() => {
    const csv = [
      '交易时间,交易金额,收/支,交易分类,商品说明,交易单号',
      '2026-11-20,12.50,支出,餐饮,午饭,A1',
      '2026-11-20,12.50,支出,餐饮,午饭（重复导出）,A1'
    ].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return { count: r.entries.length, duplicates: r.duplicates };
  })(),
  excelSerial: excelSerialToDate(45999),
  /* ---------------- 2026-12-10：真实账单形状（银行分列 / 微信占位符 / 支付宝前置说明） ---------------- */
  // 银行流水：交易日 + 只含时刻的「交易时间」，收入、支出**分两列**
  bankSplit: (() => {
    const csv = [
      '交易日,交易时间,收入,支出,余额,交易类型,交易备注',
      '2026-11-02,09:31:00,,12.50,1234.50,快捷支付,早餐',
      '2026-11-10,10:15:00,8000.00,,8966.50,代发工资,11月工资',
      '2026-11-12,08:00:00,,1500.00,7466.50,转账汇款,房租'
    ].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return {
      count: r.entries.length,
      rejected: r.rejected.length,
      skipped: r.skipped.length,
      dates: r.entries.map((e) => e.date).join('|'),
      kinds: r.entries.map((e) => e.kind).join('|'),
      amounts: r.entries.map((e) => e.amount).join('|'),
      notes: r.entries.map((e) => e.note || '').join('|'),
      inferred: r.inferredEntryIds.length
    };
  })(),
  // 分列金额与「收/支」列互相矛盾 ⇒ 拒收（不猜哪边对）
  bankContradiction: (() => {
    const csv = ['交易日,收入,支出,收/支,交易备注', '2026-11-10,8000.00,,支出,工资'].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return { count: r.entries.length, rejected: r.rejected.length, detail: r.rejected[0] ? r.rejected[0].detail : '' };
  })(),
  // 微信账单：收/支 是「/」+ 交易类型是零钱提现 ⇒ 跳过（不计收支），不是拒收
  wechatPlaceholder: (() => {
    const csv = [
      '交易时间,交易类型,交易对方,商品,收/支,金额(元),备注,交易单号',
      '2026-11-06 10:00:00,零钱提现,招商银行(1234),/,/,¥500.00,/,4200000000202611060003',
      '2026-11-01 08:20:11,商户消费,全家便利店,早餐,支出,¥9.50,/,4200000000202611010001'
    ].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return {
      count: r.entries.length,
      rejected: r.rejected.length,
      skipped: r.skipped.length,
      note: r.entries[0] ? r.entries[0].note || '' : '',
      amount: r.entries[0] ? r.entries[0].amount : null
    };
  })(),
  // 「/」但交易类型看不出是转账类 ⇒ 拒收，并说清原因（不许静默丢掉）
  wechatSlashUnknown: (() => {
    const csv = ['交易时间,交易类型,交易对方,商品,收/支,金额(元)', '2026-11-01 08:20:11,商户消费,全家便利店,早餐,/,¥9.50'].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return { count: r.entries.length, rejected: r.rejected.length, detail: r.rejected[0] ? r.rejected[0].detail : '' };
  })(),
  // 支付宝账单：前置 4 行说明 + 末尾分隔线
  alipayShape: (() => {
    const csv = [
      '支付宝交易记录明细查询',
      '账号:[138****8888]',
      '起始日期:[2026-11-01 00:00:00]    终止日期:[2026-11-30 23:59:59]',
      '---------------------------------交易记录明细列表------------------------------------',
      '交易号,商家订单号,交易创建时间,付款时间,最近修改时间,交易来源地,类型,交易对方,商品名称,金额（元）,收/支,交易状态,服务费（元）,成功退款（元）,备注,资金状态',
      '2026110110000000000001,T1,2026-11-01 08:12:33,2026-11-01 08:12:40,2026-11-01 08:12:40,其他,即时到账交易,老王早餐铺,豆浆油条,12.50,支出,交易成功,0.00,0.00,,已支出',
      '2026110510000000000003,,2026-11-05 09:00:00,2026-11-05 09:00:00,2026-11-05 09:00:00,其他,余额宝,余额宝,转入,500.00,不计收支,交易成功,0.00,0.00,,其他',
      '------------------------------------------------------------------------------------'
    ].join('\n');
    const r = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    return {
      format: r.format,
      count: r.entries.length,
      rejected: r.rejected.length,
      skipped: r.skipped.length,
      note: r.entries[0] ? r.entries[0].note || '' : '',
      extId: r.entries[0] ? r.entries[0].externalId || '' : '',
      skippedDetail: r.skipped.map((s) => s.detail).join('|')
    };
  })(),
  // 重复导入（银行流水没有交易号）：靠「日期+方向+金额+分类+备注」去重
  bankReimport: (() => {
    const csv = ['交易日,收入,支出,交易备注', '2026-11-02,,-12.50,早餐', '2026-11-02,,12.50,晚餐'].join('\n');
    const first = parseLedgerImport(csv, { categories, existing: [], now: NOW });
    const again = parseLedgerImport(csv, { categories, existing: first.entries, now: NOW });
    return { first: first.entries.length, again: again.entries.length, duplicates: again.duplicates };
  })()
};
console.log(JSON.stringify(out));
