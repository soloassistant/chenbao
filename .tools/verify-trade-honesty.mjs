#!/usr/bin/env node
/**
 * verify-trade-honesty.mjs —— 交易页「名实对齐」回归闸门。
 *
 * 事实：pages/trade 只有只读行情 + 三个纯测算工具（盈亏 / 风控 / 换算），
 * 没有下单、持仓、成交记录。页面文件头、内部注释与用户可见文案不得再出现
 * 承诺这些能力的词：下单 / 持仓 / 成交 / 买入 / 卖出。
 *
 * 判据：扫描交易页自身文件（含注释）+ trade.* 用户可见文案 + 交易入口文案，
 * 命中即 FAIL。断言一律要求 cond === true（失败分支返回字符串会被 truthy 判成 PASS）。
 *
 * 用法: node .tools/verify-trade-honesty.mjs
 * 退出码: 0 = 全 PASS；1 = 有 FAIL
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BANNED = ['下单', '持仓', '成交', '买入', '卖出'];

let pass = 0;
let fail = 0;

function ok(name, cond, detail = '') {
  if (cond === true) {
    pass++;
    console.log('PASS  ' + name);
  } else {
    fail++;
    console.log('FAIL  ' + name);
    if (detail) console.log(detail.split('\n').map((l) => '      ' + l).join('\n'));
  }
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** 命中禁止词的行（含注释） */
function scan(rel, keep = () => true) {
  const out = [];
  read(rel).split(/\r?\n/).forEach((line, i) => {
    if (!keep(line)) return;
    for (const w of BANNED) {
      if (line.includes(w)) out.push(`${rel}:${i + 1} [${w}] ${line.trim()}`);
    }
  });
  return out;
}

/* ============ T1 交易页自身文件（代码 + 注释） ============ */
const PAGE_FILES = [
  'src/pages/trade/index.tsx',
  'src/pages/trade/index.module.scss',
  'src/pages/trade/index.config.ts'
];
const pageHits = PAGE_FILES.flatMap((rel) => scan(rel));
ok(
  'T1 交易页文件（含注释）不再出现 下单/持仓/成交/买入/卖出',
  pageHits.length === 0,
  pageHits.join('\n')
);

/* ============ T2 用户可见文案（trade.* / 交易入口） ============ */
const LANG_FILES = ['src/store/language.ts', 'src/store/language.en.ts'];
const langKeep = (line) => /trade\.|navTrade|flow\.node\.trade|pages\/trade/.test(line);
const langHits = LANG_FILES.flatMap((rel) => scan(rel, langKeep));
ok(
  'T2 交易相关用户可见文案不再出现 下单/持仓/成交/买入/卖出',
  langHits.length === 0,
  langHits.join('\n')
);

/* ============ T3 正向：名称与占位文案如实描述 ============ */
const cfg = read('src/pages/trade/index.config.ts');
ok(
  'T3 页面标题为「行情与测算」',
  /navigationBarTitleText:\s*'行情与测算'/.test(cfg)
);
const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');
ok(
  'T4 小程序占位文案为「行情与测算仅网页版可用」',
  zh.includes("'trade.desktopOnly': '行情与测算仅网页版可用'")
);
ok(
  'T5 页面渲染用户可见只读边界「仅行情与测算 · 不提供交易执行」',
  read('src/pages/trade/index.tsx').includes("t('trade.readonlyNote')") &&
    zh.includes("'trade.readonlyNote': '仅行情与测算 · 不提供交易执行'") &&
    en.includes("'trade.readonlyNote': 'Markets & calculators only · no trade execution'")
);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail > 0) process.exit(1);
