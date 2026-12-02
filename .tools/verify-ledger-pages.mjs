#!/usr/bin/env node
/**
 * verify-ledger-pages.mjs —— 记账域「页面接线」回归（接线级断言）。
 *
 * 守的是两条**约定**，它们一旦破掉，行为级门禁（verify-ledger-invariants）根本看不见：
 *   ① 页面**不许绕过统一读侧**直读 storage 取记账数据 ——
 *      直读会拿到墓碑（删除标记 {id, deletedAt}）与未校验的脏数据；
 *      眼下只是「恰好没算错」，口径一变就会算错（report 页曾如此）。
 *   ② 页面**不许给内置分类渲染删除入口** —— 内置分类不可删除（data/ledger.ts），
 *      渲染出来就是给用户一个点了必然失败的按钮。
 *
 * 为什么是静态断言：这两条是「调用方式」的约定，页面层真跑要拖 React 运行时，
 * 代价远大于收益；判别力由 .tools/mutations-ledger-pages.mjs 的变异用例保证。
 *
 * 运行：node .tools/verify-ledger-pages.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEDGER_SRC ? path.resolve(process.env.LEDGER_SRC) : path.join(REPO, 'src');
const readSrc = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
/**
 * 先剥掉注释再查源码 —— 注释里提一句旧写法不算「还在用」
 * （与 .tools/verify-ledger-import-p0.mjs 同一实现；不加这层会把
 *  「改前是 `${month}-31`」这类说明注释判成缺陷）。
 */
const stripComments = (src) =>
  String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const reportPage = stripComments(readSrc('pages/report/index.tsx'));
const ledgerPage = stripComments(readSrc('pages/ledger/index.tsx'));
const apiFile = stripComments(readSrc('services/api.ts'));
const importPage = stripComments(readSrc('pages/ledgerImport/index.tsx'));
const inboxPage = stripComments(readSrc('pages/inbox/index.tsx'));
const conflictHint = stripComments(readSrc('components/SyncConflictHint/index.tsx'));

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

t('报告页不再直读 storage 取记账（改走统一读侧）', () => {
  const direct = /getStorageSync\(\s*['"]ledgerEntries['"]/.test(reportPage);
  return direct === false || '报告页仍在直读 storage';
});
t('报告页改用 apiLedgerEntries', () => reportPage.includes('apiLedgerEntries') || '没看到 apiLedgerEntries');
t('api 门面导出 apiLedgerIsBuiltinCategory', () => {
  return /export function apiLedgerIsBuiltinCategory/.test(apiFile) || '门面没导出这个函数';
});
t('api 门面的内置判定转发到数据层（不是自己写死）', () => {
  const m = apiFile.match(/export function apiLedgerIsBuiltinCategory\(id: string\): boolean \{([^}]*)\}/);
  if (!m) return '找不到 apiLedgerIsBuiltinCategory 的实现';
  return /ledgerIsBuiltinCategory\(id\)/.test(m[1]) || `实现里没调用数据层: ${m[1].trim()}`;
});
t('记账页在渲染处用 apiLedgerIsBuiltinCategory 决定是否渲染删除入口', () => {
  // ⚠️ 只查「页面里出现过这个函数名」不够：那可能只是 import 还在（变异把调用换掉也照样通过）。
  // 判据必须落在**渲染处**：内置分类 → 不渲染删除入口。
  const guarded = /apiLedgerIsBuiltinCategory\(\s*c\.id\s*\)\s*\?/.test(ledgerPage);
  return guarded === true || '删除入口的渲染处没有用 apiLedgerIsBuiltinCategory 判断';
});

/* 补记 / 备注入口（2026-12-02 第二轮） */
t('记账页渲染了备注输入与日期输入', () => {
  // ⚠️ 用正则而不是 includes：includes('styles.entryNoteInput') 会被
  // 'styles.entryNoteInputMUT' 这类改名字骗过。
  const note = /className=\{styles\.entryNoteInput\}/.test(ledgerPage);
  const date = /className=\{styles\.entryDateInput\}/.test(ledgerPage);
  return (note && date) || `note=${note} date=${date}`;
});
t('备注与日期输入用的是 i18n 文案（不是硬编码中文）', () => {
  return (
    ledgerPage.includes("t('ledger.notePlaceholder')") &&
    ledgerPage.includes("t('ledger.datePlaceholder')")
  ) || 'placeholder 没走 i18n';
});
t('录入载荷走纯函数 buildLedgerEntryPayload / buildLedgerEntryPatch', () => {
  // ⚠️ 查**调用点**（带括号），不是查 import 里出现过名字 ——
  // 否则「把调用换成自己拼载荷」这种变异骗得过 includes。
  const a = /buildLedgerEntryPayload\(/.test(ledgerPage);
  const b = /buildLedgerEntryPatch\(/.test(ledgerPage);
  return (a && b) || `payload=${a} patch=${b}`;
});
t('编辑既有账目时回填备注与日期', () => {
  const hasNote = /setNote\(\s*e\.note\s*\?\?\s*''\s*\)/.test(ledgerPage);
  const hasDate = /setDate\(\s*e\.date\s*\)/.test(ledgerPage);
  return (hasNote && hasDate) || `note回填=${hasNote} date回填=${hasDate}`;
});
t('编辑态强制展开备注/日期行（否则用户看不到原值，一保存就被清空）', () => {
  // ⚠️ 判据要落在**渲染条件**上：`{moreOpen || editingId ? (` 这一处。
  // 只查「moreOpen || editingId 出现过」会被折叠按钮上的同款表达式骗过。
  return /\{moreOpen \|\| editingId \? \(/.test(ledgerPage) || '渲染条件上没有强制展开';
});
t('备注/日期输入的热区 ≥44px（SCSS 里用 44PX 实尺寸）', () => {
  const scss = fs.readFileSync(path.join(SRC, 'pages/ledger/index.module.scss'), 'utf8');
  const block = (name) => {
    const m = new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(scss);
    return m ? m[1] : '';
  };
  const note = block('entryNoteInput');
  const date = block('entryDateInput');
  const ok = /44PX/.test(note) && /44PX/.test(date);
  return ok || `note=${/44PX/.test(note)} date=${/44PX/.test(date)}`;
});

/* 「本月」口径统一（2026-12-02 第三轮）：记账页与 AI 月度点评必须是同一个「本月」 */
t('记账页的「本月」走 monthEntries（与 MonthReview 同一实现、同一上限=今天）', () => {
  const usesMonthEntries = /monthEntries\(entries\)/.test(ledgerPage);
  const noManualRange = !/\$\{month\}-31/.test(ledgerPage);
  return usesMonthEntries && noManualRange || `monthEntries=${usesMonthEntries} 手动拼区间=${!noManualRange}`;
});

/* 冲突提示挂载点（2026-12-02 第三轮）：此前只挂「我的」页 */
t('记账页挂了 SyncConflictHint', () => {
  return /<SyncConflictHint/.test(ledgerPage) || '记账页没挂冲突提示';
});
t('记账页的冲突提示只显示记账相关冲突（only=[\'ledger\']）', () => {
  return /<SyncConflictHint\s+only=\{\['ledger'\]\}/.test(ledgerPage) || '没按 ledger 过滤';
});
t('SyncConflictHint 支持 only 过滤，且不传时仍是全部（「我的」页行为不变）', () => {
  const hasProp = /only\?:\s*string\[\]/.test(conflictHint);
  const filters = /scoped\s*=\s*only\s*&&\s*only\.length\s*>\s*0/.test(conflictHint);
  const groupedUsesScoped = /grouped\s*=\s*scoped\.reduce/.test(conflictHint);
  return hasProp && filters && groupedUsesScoped || `prop=${hasProp} filter=${filters} group=${groupedUsesScoped}`;
});

/* 硬编码中文（2026-12-02 第三轮）：英文界面不能露中文 */
t('ledgerImport 页不再硬编码那几处中文', () => {
  const hard = ['不计收支/转账，已跳过', '将新建 ', '将写入的条目', '方向由推断得出'];
  const left = hard.filter((s) => importPage.includes(s));
  return left.length === 0 || `还硬编码着: ${left.join(' | ')}`;
});
t('ledgerImport 页那几处改走 t()', () => {
  const keys = [
    "t('ledgerImport.skippedRows'",
    "t('ledgerImport.newCategories'",
    "t('ledgerImport.willWrite'",
    "t('ledgerImport.inferredDirection'"
  ];
  const missing = keys.filter((k) => !importPage.includes(k));
  return missing.length === 0 || `没走 t(): ${missing.join(' | ')}`;
});
t('inbox 页的「已记 N 笔」走 t()', () => {
  const hard = importPage === null;
  const usesT = inboxPage.includes("t('inbox.ledgerSavedSome'") && inboxPage.includes("t('inbox.ledgerSavedAll'");
  const noHard = !inboxPage.includes('已记 ');
  return usesT && noHard && !hard || `t()=${usesT} 还硬编码=${!noHard}`;
});

/* 分类改名 / 换图标入口（2026-12-02 第四轮） */
t('记账页有分类改名入口（渲染处调 openRename）', () => {
  // ⚠️ 判据落在**渲染处**的调用上：只查「页面里出现过 openRename」会被
  // 「把 onClick 换成空函数」骗过（函数定义还在页面里）。
  return /onClick=\{\(\) => openRename\(c\)\}/.test(ledgerPage) || '没有改名入口（渲染处没调用 openRename）';
});
t('记账页有分类图标选择（渲染处调 setIconTarget + CATEGORY_ICONS）', () => {
  const call = /onClick=\{\(\) => setIconTarget\(c\.id\)\}/.test(ledgerPage);
  const list = ledgerPage.includes('CATEGORY_ICONS');
  return call && list || `call=${call} list=${list}`;
});
t('改名/换图标走 apiLedgerUpdateCategory', () => {
  return ledgerPage.includes('apiLedgerUpdateCategory') || '页面没调用更新分类的 api';
});
t('改名/换图标入口只对非内置分类渲染（内置分类名是冲突摘要的事实源）', () => {
  const guard = ledgerPage.indexOf('apiLedgerIsBuiltinCategory(c.id) ? null :');
  const actions = ledgerPage.indexOf('styles.manageActions');
  return guard >= 0 && actions > guard || `guard=${guard} actions=${actions}`;
});
t('分类改名/图标相关的 i18n 键中英都有且非空', () => {
  const zh = readSrc('store/language.ts');
  const en = readSrc('store/language.en.ts');
  const keys = [
    'ledger.renameCat',
    'ledger.renameCatTitle',
    'ledger.renameCatDesc',
    'ledger.catIcon',
    'ledger.catIconTitle',
    'ledger.catNameDuplicate',
    'ledger.catUpdateFailed'
  ];
  const missing = [];
  for (const k of keys) {
    const z = new RegExp(`'${k.replace('.', '\\.')}':\\s*'([^']*)'`).exec(zh);
    const e = new RegExp(`'${k.replace('.', '\\.')}':\\s*'([^']*)'`).exec(en);
    if (!z || !e || !z[1].trim() || !e[1].trim()) missing.push(k);
  }
  return missing.length === 0 || `缺/空: ${missing.join(', ')}`;
});

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok ? '' : `  —— ${c.detail}`}`);
console.log(`\n${cases.length - failed.length}/${cases.length} 通过`);
process.exit(failed.length > 0 ? 1 : 0);
