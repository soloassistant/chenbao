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

/* ============ T6-T12 测算口径（2026-12-08 五项核查 ①）============
 * 为什么把数学断言放进这条门禁：交易页只有三个纯测算工具，它们是**唯一用户可见的数值**。
 * 改前 pipValueUsd / toUsd 用 `symbol.startsWith('USD')` 判「报价货币是 USD」，
 * 方向正好反了 —— XAUUSD 1 手 100 点算出 +0.24 USD（应 1000）、仓位建议算出 ~4100 手（应 1.00）。
 * 这类错**页面不报错**，只能靠行为断言 + 变异来守。 */
const esbuild = await import('esbuild');
const vm = await import('node:vm');

async function loadMarketSim() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/marketSim.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent'
  });
  const mod = { exports: {} };
  vm.runInNewContext(built.outputFiles[0].text, {
    module: mod,
    exports: mod.exports,
    console,
    process,
    require: () => ({})
  });
  return mod.exports;
}

const MS = await loadMarketSim();
const DEF = Object.fromEntries(MS.SYMBOLS.map((d) => [d.symbol, d]));
const near = (a, b, eps = 1e-9) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
const msimSrc = read('src/utils/marketSim.ts');
/** 只看可执行代码：注释里会引用旧写法做说明，不能被当成「还在用」 */
const msimCode = msimSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

ok(
  'T6 每点价值按**报价货币**判：*USD 直接 perLot（XAUUSD 1 手 = 10 USD/点）',
  near(MS.pipValueUsd(DEF.XAUUSD, 4120.5), 10) &&
    near(MS.pipValueUsd(DEF.EURUSD, 1.13384), 10) &&
    near(MS.pipValueUsd(DEF.GBPUSD, 1.33915), 10) &&
    near(MS.pipValueUsd(DEF.AUDUSD, 0.6475), 10),
  JSON.stringify({
    XAU: MS.pipValueUsd(DEF.XAUUSD, 4120.5),
    EUR: MS.pipValueUsd(DEF.EURUSD, 1.13384)
  })
);
ok(
  'T6b USD 为基准（USDJPY/USDCNH）仍按现货折算',
  near(MS.pipValueUsd(DEF.USDJPY, 157.03), 1000 / 157.03) &&
    near(MS.pipValueUsd(DEF.USDCNH, 7.0875), 10 / 7.0875)
);
ok(
  'T7 toUsd 与 pipValueUsd 同口径（*USD 原样；USD 基准除以现货）',
  near(MS.toUsd(DEF.XAUUSD, 123.45, 4120.5), 123.45) &&
    near(MS.toUsd(DEF.USDJPY, 1000, 157.03), 1000 / 157.03)
);
ok(
  'T8 浮动盈亏：XAUUSD 1 手 +10 点 = +1000 USD；USDJPY 1 手 +1 点按现货折 USD',
  near(
    MS.floatingPnlOf(
      { symbols: { XAUUSD: { def: DEF.XAUUSD, spot: 4110 } }, account: { positions: [] } },
      { id: 'p', symbol: 'XAUUSD', side: 'buy', lots: 1, openPrice: 4100, sl: null, tp: null, openTime: 0 }
    ),
    1000
  ) &&
    near(
      MS.floatingPnlOf(
        { symbols: { USDJPY: { def: DEF.USDJPY, spot: 157.03 } }, account: { positions: [] } },
        { id: 'p2', symbol: 'USDJPY', side: 'buy', lots: 1, openPrice: 156.03, sl: null, tp: null, openTime: 0 }
      ),
      100000 / 157.03
    )
);
ok(
  'T9 每个品种都显式声明 base/quote，且必有一条 USD 腿（折算公式的前提）',
  MS.SYMBOLS.every(
    (d) =>
      typeof d.baseCurrency === 'string' &&
      typeof d.quoteCurrency === 'string' &&
      d.baseCurrency !== d.quoteCurrency &&
      (d.baseCurrency === 'USD' || d.quoteCurrency === 'USD')
  ),
  JSON.stringify(MS.SYMBOLS.map((d) => [d.symbol, d.baseCurrency, d.quoteCurrency]))
);
ok(
  'T10 风险回报比各原因分开：正常 / 止损=开仓 / 缺目标 / 缺开仓 / 非法价格',
  (() => {
    const a = MS.riskRewardOf(4100, 4130, 4080);
    const b = MS.riskRewardOf(4100, 4130, 4100);
    const c = MS.riskRewardOf(4100, Number.NaN, 4080);
    const d = MS.riskRewardOf(Number.NaN, 4130, 4080);
    const e = MS.riskRewardOf(0, 4130, 4080);
    return (
      near(a.rr, 1.5) &&
      a.issue === null &&
      b.rr === null &&
      b.issue === 'sl-equals-entry' &&
      c.issue === 'need-target' &&
      d.issue === 'need-entry' &&
      e.issue === 'invalid-price'
    );
  })()
);
ok(
  'T11 计算器盈亏：XAUUSD 1 手 +100 点 = +1000（反向 -1000），非法价格返回 null',
  near(MS.calcPnlUsd(DEF.XAUUSD, 'buy', 4100, 4110, 1, 4120.5), 1000) &&
    near(MS.calcPnlUsd(DEF.XAUUSD, 'sell', 4100, 4110, 1, 4120.5), -1000) &&
    MS.calcPnlUsd(DEF.XAUUSD, 'buy', 0, 4110, 1, 4120.5) === null &&
    MS.calcPnlUsd(DEF.XAUUSD, 'buy', -4100, 4110, 1, 4120.5) === null
);
ok(
  'T12 页面已改用统一判定（riskRewardOf / calcPnlUsd / hasInvalidPrice），且不再用 symbol 前缀猜货币',
  read('src/pages/trade/index.tsx').includes('riskRewardOf(') &&
    read('src/pages/trade/index.tsx').includes('calcPnlUsd(') &&
    read('src/pages/trade/index.tsx').includes('hasInvalidPrice(') &&
    !msimCode.includes("startsWith('USD')")
);

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail > 0) process.exit(1);
