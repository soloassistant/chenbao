#!/usr/bin/env node
/**
 * verify-ledger-export-hint.mjs —— 导出列提示与实际 CSV 表头**逐列对齐**。
 *
 * 为什么单独一门禁：改前提示写的是「CSV 包含：日期、收支类型、分类、金额、备注
 * （另含 id 与创建时间两列）」，而实际 CSV 是 **9 列**
 * （id,date,kind,categoryId,categoryName,amount,note,createdAt,externalId）
 * ⇒ 用户按提示在 Excel 里找「分类 id」「交易号」根本找不到；反过来 CSV 加列时
 * 提示也不会自己跟着变 —— 这类「文案与数据各说各话」的坏，靠人眼看不出来。
 *
 * 判据：把提示文案里列出的列名经**显式映射**后，与 src/utils/ledgerExport.ts 的
 * CSV_HEADER 做**双向集合比对**（不多、不少、不改名）。
 * 中英各查一遍（英文界面同样要准）。
 *
 * 运行：node .tools/verify-ledger-export-hint.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEDGER_SRC ? path.resolve(process.env.LEDGER_SRC) : path.join(REPO, 'src');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const cases = [];
/** ⚠️ 只认 `=== true`：失败分支返回的是原因字符串，非空字符串 truthy 会被判成 PASS。 */
function t(name, fn) {
  try {
    const ok = fn();
    cases.push({ name, ok: ok === true, detail: ok === true ? '' : String(ok) });
  } catch (e) {
    cases.push({ name, ok: false, detail: `threw: ${e && e.message ? e.message : e}` });
  }
}

/** 实际 CSV 表头（事实源：src/utils/ledgerExport.ts 的 CSV_HEADER） */
const exportSrc = readSrc('utils/ledgerExport.ts');
const headerMatch = /const CSV_HEADER = '([^']+)'/.exec(exportSrc);
if (!headerMatch) {
  console.error('[FAIL] 找不到 CSV_HEADER —— harness 没读到事实源（harness 问题，不是通过）。');
  process.exit(2);
}
const CSV_COLUMNS = headerMatch[1].split(',').map((s) => s.trim()).filter(Boolean);

/** 提示文案里的列名 → CSV 列名（显式映射：文案是人话，CSV 是字段名）
 *
 *  ⚠️ 2026-12-12：同时接受**人话**与**字段名**两种写法。
 *  成因：verify-interaction-fixes 的 M71e/M71f 要求文案里出现 `categoryId` /
 *  `categoryName` / `externalId` 等**字面字段名**（用户照着去 Excel 里找列），
 *  而本门禁原先只认人话。两门禁对同一句话的约束互相矛盾 ⇒ 合并后必有一门假红。
 *  取舍：**放宽的是词汇，不是对应关系** —— 仍然要求列与 CSV_HEADER 双向一一对应
 *  （不多、不少、不改名），所以「文案漏列/多列/改名」照样红
 *  （见 mutations-ledger-export-hint.mjs 三条变异）。
 */
const MAP_ZH = {
  '条目 id': 'id',
  'id': 'id',
  '日期': 'date',
  '收支类型': 'kind',
  '分类 id': 'categoryId',
  'categoryId': 'categoryId',
  '分类': 'categoryName',
  'categoryName': 'categoryName',
  '金额': 'amount',
  '备注': 'note',
  '创建时间': 'createdAt',
  'createdAt': 'createdAt',
  '交易号': 'externalId',
  'externalId': 'externalId'
};
const MAP_EN = {
  'id': 'id',
  'date': 'date',
  'type': 'kind',
  'kind': 'kind',
  'category id': 'categoryId',
  'categoryId': 'categoryId',
  'category': 'categoryName',
  'categoryName': 'categoryName',
  'amount': 'amount',
  'note': 'note',
  'created at': 'createdAt',
  'createdAt': 'createdAt',
  'external id': 'externalId',
  'externalId': 'externalId'
};

function hintOf(src) {
  const m = /'ledger\.exportColumnsHint':\s*'([^']*)'/.exec(src);
  return m ? m[1] : null;
}

/**
 * 去掉列名后的括注再比对：`分类 id（categoryId）` 与 `分类 id` 是同一列。
 * 括注里是给人看的字段名，不改变「列出了哪一列」这个事实。
 */
function normalizePart(part) {
  return part.replace(/（[^）]*）\s*$/, '').replace(/\([^)]*\)\s*$/, '').trim();
}

/** 从提示文案里解析出列名列表（中文按「、」切；英文按 ', ' 切） */
function parseHint(hint, map) {
  // 中文样式：「CSV 共 9 列：a、b、c」；英文样式：「CSV has 9 columns: a, b, c」
  const body = hint.includes('：') ? hint.split('：').slice(1).join('：') : hint.split(':').slice(1).join(':');
  const parts = body
    .split(/、|,/)
    .map((s) => normalizePart(s))
    .filter(Boolean);
  return parts.map((p) => map[p] ?? null);
}

const zhHint = hintOf(readSrc('store/language.ts'));
const enHint = hintOf(readSrc('store/language.en.ts'));

t('中文提示文案存在', () => !!zhHint || '找不到 ledger.exportColumnsHint（zh）');
t('英文提示文案存在', () => !!enHint || '找不到 ledger.exportColumnsHint（en）');
t('中文提示列出的列与 CSV 表头一一对应（不多不少）', () => {
  if (!zhHint) return 'zh 文案缺失';
  const mapped = parseHint(zhHint, MAP_ZH);
  const unknown = mapped.filter((x) => x === null);
  if (unknown.length) return `文案里有未知的列名: ${unknown.join(',')}`;
  const got = mapped.slice().sort();
  const want = CSV_COLUMNS.slice().sort();
  return JSON.stringify(got) === JSON.stringify(want) || `got=${got.join(',')} want=${want.join(',')}`;
});
t('英文提示列出的列与 CSV 表头一一对应（不多不少）', () => {
  if (!enHint) return 'en 文案缺失';
  const mapped = parseHint(enHint, MAP_EN);
  const unknown = mapped.filter((x) => x === null);
  if (unknown.length) return `文案里有未知的列名: ${unknown.join(',')}`;
  const got = mapped.slice().sort();
  const want = CSV_COLUMNS.slice().sort();
  return JSON.stringify(got) === JSON.stringify(want) || `got=${got.join(',')} want=${want.join(',')}`;
});
t('提示里的列数与实际列数一致（文案自称 9 列就得是 9 列）', () => {
  if (!zhHint) return 'zh 文案缺失';
  const m = /共\s*(\d+)\s*列/.exec(zhHint);
  if (!m) return '中文文案没有声明列数';
  return Number(m[1]) === CSV_COLUMNS.length || `文案说 ${m[1]} 列，实际 ${CSV_COLUMNS.length}`;
});

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  —— ${c.detail}`}`);
console.log(`\n${cases.length - failed.length}/${cases.length} 通过`);
process.exit(failed.length > 0 ? 1 : 0);
