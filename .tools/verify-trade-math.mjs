#!/usr/bin/env node
/**
 * verify-trade-math.mjs —— 行情换算与仓位风控的口径回归（2026-12-07）。
 *
 * 守的是 2026-12-07 功能检查里最严重的 P0：
 *   旧实现用 `def.symbol.startsWith('USD')` 猜「报价货币是不是 USD」，
 *   实际命中的是 USDJPY/USDCNH（USD 是基准）；XAUUSD/EURUSD/GBPUSD/AUDUSD
 *   这些「报价货币是 USD」的品种全走了「除以现价」分支 —— 黄金 500 点 1 手
 *   被算成 +1.33 USD（应 5,000），仓位建议 18,797.89 手（应 5 手）。
 *
 * 现在换算一律读 SymbolDef.baseCurrency / quoteCurrency：
 *   · 报价=USD → 系数 1；
 *   · 基准=USD → 1 / price；
 *   · 交叉盘   → 1 / rates[quote]（rates 口径 = 1 USD 可换多少报价货币，同 fxRatesOf）。
 *
 * 用法：
 *   node .tools/verify-trade-math.mjs
 *   node .tools/verify-trade-math.mjs --src <marketSim.ts>   # 变异/旧版对照
 * 退出码：0 全绿；1 有断言失败；2 harness 自身出错。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');
const srcIdx = process.argv.indexOf('--src');
const srcOverride = srcIdx > 0 ? path.resolve(process.argv[srcIdx + 1]) : path.join(ROOT, 'src/utils/marketSim.ts');

let pass = 0;
let fail = 0;
const out = (s) => process.stdout.write(s + '\n');

function check(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    if (!asJson) out(`  PASS  ${name}${detail ? '  ' + detail : ''}`);
  } else {
    fail += 1;
    out(`  FAIL  ${name}${detail ? '  ' + detail : ''}`);
  }
}

function approx(a, b, tol = 1e-6) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;
}

function fmt(v) {
  return Number.isFinite(v) ? Number(v.toFixed(6)).toString() : String(v);
}

const source = readFileSync(srcOverride, 'utf8');
const exportNames = [
  'SYMBOLS', 'pipValueUsd', 'notionalUsd', 'toUsd', 'quoteToUsdFactor', 'sizePosition',
  'createEngine', 'fxRatesOf', 'floatingPnlOf', 'openMarket', 'usedMarginOf'
];
// 旧版/变异版可能没有新函数：用 typeof 兜底，让断言自己报红，而不是 harness 直接抛错
const tail = `\nglobalThis.__m = { ${exportNames
  .map((n) => `${n}: (typeof ${n} !== 'undefined' ? ${n} : undefined)`)
  .join(', ')} };\n`;
const built = await esbuild.build({
  stdin: {
    contents: source + tail,
    resolveDir: path.dirname(srcOverride),
    sourcefile: path.basename(srcOverride),
    loader: 'ts'
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent'
});
const sandbox = { console, JSON, Date, Math, Number, String, Array, Object, RegExp, Set, Map, Infinity, NaN, isFinite, isNaN };
sandbox.globalThis = sandbox;
sandbox.module = { exports: {} };
sandbox.exports = sandbox.module.exports;
vm.createContext(sandbox);
vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'marketSim.bundle.cjs' });
const m = sandbox.__m || sandbox.module.exports;

const sizePosition = m.sizePosition || (() => null);
const bySym = Object.fromEntries(m.SYMBOLS.map((d) => [d.symbol, d]));
const product = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'AUDUSD', 'USDCNH'];

out(`\n── 品种定义：显式字段，不看字符串前缀 ──`);
check('T1 六个品种都在', product.every((s) => bySym[s]), product.join(' / '));
for (const sym of product) {
  const d = bySym[sym];
  check(
    `T2 ${sym} 有 base/quote/pip/contract`,
    !!d && typeof d.baseCurrency === 'string' && d.baseCurrency.length > 0 &&
      typeof d.quoteCurrency === 'string' && d.quoteCurrency.length > 0 &&
      d.pipSize > 0 && d.contractSize > 0,
    d ? `${d.baseCurrency}/${d.quoteCurrency} pip=${d.pipSize} contract=${d.contractSize}` : 'missing'
  );
}
check(
  'T3 源码不再用 startsWith(\'USD\') 猜货币对',
  !/symbol\.startsWith/.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
  '剔除注释后查 /symbol\\.startsWith/'
);
check('T4 六个品种币种结构符合预期',
  bySym.XAUUSD.baseCurrency === 'XAU' && bySym.XAUUSD.quoteCurrency === 'USD' &&
  bySym.EURUSD.baseCurrency === 'EUR' && bySym.EURUSD.quoteCurrency === 'USD' &&
  bySym.USDJPY.baseCurrency === 'USD' && bySym.USDJPY.quoteCurrency === 'JPY',
  'XAU/USD · EUR/USD · USD/JPY');

out(`\n── 产品内 6 个品种：每点价值 / 名义价值 / 500 点盈亏 ──`);
const table = [
  { sym: 'XAUUSD', pip: 10, notional: 412050, pnl500: 5000 },
  { sym: 'EURUSD', pip: 10, notional: 113384, pnl500: 5000 },
  { sym: 'GBPUSD', pip: 10, notional: 133915, pnl500: 5000 },
  { sym: 'USDJPY', pip: 6.36821, notional: 100000, pnl500: 3184.1 },
  { sym: 'AUDUSD', pip: 10, notional: 64750, pnl500: 5000 },
  { sym: 'USDCNH', pip: 1.410935, notional: 100000, pnl500: 705.47 }
];
for (const row of table) {
  const d = bySym[row.sym];
  const pip = m.pipValueUsd(d, d.basePrice);
  const notional = m.notionalUsd(d, 1, d.basePrice);
  // 500 点、1 手：价格变动 = 500 × pipSize；盈亏（报价货币）= diff × contract；
  // 再按 toUsd 折 USD（与 floatingPnlOf/closePosition 同一条路）
  const quotePnl = 500 * d.pipSize * 1 * d.contractSize;
  const pnl500 = m.toUsd(d, quotePnl, d.basePrice);
  check(`T5 ${row.sym} 每点价值 ${fmt(row.pip)} USD`, approx(pip, row.pip, 1e-6), `实际 ${fmt(pip)}`);
  check(`T6 ${row.sym} 1 手名义 ${row.notional} USD`, approx(notional, row.notional, 1e-6), `实际 ${fmt(notional)}`);
  check(`T7 ${row.sym} 500 点 1 手盈亏 ${row.pnl500} USD`, approx(pnl500, row.pnl500, 0.02), `实际 ${fmt(pnl500)}`);
}
// 行话对照：500「点」对黄金 = 50 美元价位；对 5 位外汇 = 0.05；对 JPY = 5.00
check('T8 黄金 500 点 = 50.00 美元价位',
  approx(500 * bySym.XAUUSD.pipSize, 50, 1e-12), fmt(500 * bySym.XAUUSD.pipSize));
check('T9 黄金 500 点盈亏 = 5,000.00 USD（任务硬指标）',
  approx(m.toUsd(bySym.XAUUSD, 500 * bySym.XAUUSD.pipSize * bySym.XAUUSD.contractSize, bySym.XAUUSD.basePrice), 5000, 1e-6),
  fmt(m.toUsd(bySym.XAUUSD, 500 * bySym.XAUUSD.pipSize * bySym.XAUUSD.contractSize, bySym.XAUUSD.basePrice)));

out(`\n── 交叉盘 / 未上架品种：用合成定义验证公式（不在 SYMBOLS 里加品种） ──`);
const synthetic = [
  // 产品没有美瑞/美加/欧美日；这里只测换算公式，不改上架清单
  { def: { symbol: 'USDCHF', baseCurrency: 'USD', quoteCurrency: 'CHF', contractSize: 100000, pipSize: 0.0001, digits: 5 }, price: 0.88, rates: { CHF: 0.88 }, pip: 11.363636, notional: 100000, pnl500: 5681.818182 },
  { def: { symbol: 'USDCAD', baseCurrency: 'USD', quoteCurrency: 'CAD', contractSize: 100000, pipSize: 0.0001, digits: 5 }, price: 1.36, rates: { CAD: 1.36 }, pip: 7.352941, notional: 100000, pnl500: 3676.470588 },
  { def: { symbol: 'EURJPY', baseCurrency: 'EUR', quoteCurrency: 'JPY', contractSize: 100000, pipSize: 0.01, digits: 3 }, price: 160, rates: { JPY: 157.03 }, pip: 6.36821, notional: 101891.358, pnl500: 3184.1 }
];
for (const row of synthetic) {
  const pip = m.pipValueUsd(row.def, row.price, row.rates);
  const notional = m.notionalUsd(row.def, 1, row.price, row.rates);
  const quotePnl = 500 * row.def.pipSize * row.def.contractSize;
  const pnl500 = m.toUsd(row.def, quotePnl, row.price, row.rates);
  check(`T10 ${row.def.symbol} 每点价值`, approx(pip, row.pip, 1e-5), `期望 ${fmt(row.pip)} 实际 ${fmt(pip)}`);
  check(`T11 ${row.def.symbol} 名义价值`, approx(notional, row.notional, 1e-3), `期望 ${fmt(row.notional)} 实际 ${fmt(notional)}`);
  check(`T12 ${row.def.symbol} 500 点盈亏`, approx(pnl500, row.pnl500, 0.02), `期望 ${fmt(row.pnl500)} 实际 ${fmt(pnl500)}`);
}
check('T13 交叉盘缺报价货币汇率 → NaN（不拿本对现价硬除）',
  Number.isNaN(m.pipValueUsd({ symbol: 'EURJPY', baseCurrency: 'EUR', quoteCurrency: 'JPY', contractSize: 100000, pipSize: 0.01, digits: 3 }, 160)),
  '无 rates 时');

out(`\n── 仓位风控：手数 × 每点价值 × 止损点 ≈ 可亏金额 ──`);
const goldPlan = sizePosition(bySym.XAUUSD, {
  equityUsd: 100000, riskPct: 1, stopPips: 20, price: bySym.XAUUSD.basePrice, leverage: 100
});
check('T14 黄金：10 万美元净值、1% 风险、20 点止损 → 5.00 手', !!goldPlan && approx(goldPlan.lots, 5, 1e-9), goldPlan ? `${goldPlan.lots} 手` : 'null');
check('T15 黄金：计划风险 = 5 × 10 × 20 = 1,000 USD',
  !!goldPlan && approx(goldPlan.plannedRiskUsd, 1000, 1e-6), goldPlan ? fmt(goldPlan.plannedRiskUsd) : 'null');
check('T16 黄金：名义价值 = 5 × 100 × 4120.5 = 2,060,250 USD',
  !!goldPlan && approx(goldPlan.notionalUsd, 2060250, 1e-6), goldPlan ? fmt(goldPlan.notionalUsd) : 'null');
check('T17 黄金：保证金 = 名义 / 100 = 20,602.5 USD',
  !!goldPlan && approx(goldPlan.marginUsd, 20602.5, 1e-6), goldPlan ? fmt(goldPlan.marginUsd) : 'null');
check('T18 黄金：手数 × 每点价值 × 点数 = 计划风险（自洽）',
  !!goldPlan && approx(goldPlan.lots * goldPlan.pipValueUsd * 20, goldPlan.plannedRiskUsd, 1e-9),
  goldPlan ? `${goldPlan.lots} × ${fmt(goldPlan.pipValueUsd)} × 20 = ${fmt(goldPlan.plannedRiskUsd)}` : 'null');
check('T19 黄金：风险不超预算，且取整残差 < 0.01 手对应的风险',
  !!goldPlan && goldPlan.plannedRiskUsd <= goldPlan.riskAmountUsd + 1e-6 &&
    goldPlan.riskAmountUsd - goldPlan.plannedRiskUsd < goldPlan.pipValueUsd * 20 * 0.01 + 1e-6,
  goldPlan ? `预算 ${fmt(goldPlan.riskAmountUsd)} / 计划 ${fmt(goldPlan.plannedRiskUsd)}` : 'null');

const jpyPlan = sizePosition(bySym.USDJPY, {
  equityUsd: 100000, riskPct: 1, stopPips: 20, price: bySym.USDJPY.basePrice, leverage: 100
});
check('T20 美日：同参数建议 7.85 手（≈1% 风险）',
  !!jpyPlan && approx(jpyPlan.lots, 7.85, 1e-9), jpyPlan ? `${jpyPlan.lots} 手` : 'null');
check('T21 美日：计划风险与预算差额 < 0.01 手对应风险',
  !!jpyPlan && jpyPlan.plannedRiskUsd <= jpyPlan.riskAmountUsd + 1e-6 &&
    jpyPlan.riskAmountUsd - jpyPlan.plannedRiskUsd < jpyPlan.pipValueUsd * 20 * 0.01 + 1e-6,
  jpyPlan ? `预算 ${fmt(jpyPlan.riskAmountUsd)} / 计划 ${fmt(jpyPlan.plannedRiskUsd)}` : 'null');

check('T22 非法输入返回 null（不编造手数）',
  sizePosition(bySym.XAUUSD, { equityUsd: 0, riskPct: 1, stopPips: 20, price: 4000 }) === null &&
  sizePosition(bySym.XAUUSD, { equityUsd: 100000, riskPct: 0, stopPips: 20, price: 4000 }) === null &&
  sizePosition(bySym.XAUUSD, { equityUsd: 100000, riskPct: 1, stopPips: 0, price: 4000 }) === null,
  'equity/risk/stop 任一为 0');

out(`\n── 与引擎同一条路：浮动盈亏 / 保证金 ──`);
const eng = m.createEngine({ nowMs: Date.UTC(2026, 11, 7), initialBalance: 100000, leverage: 100 });
const gold = eng.symbols.XAUUSD;
m.openMarket(eng, 'XAUUSD', 'buy', 1, Date.UTC(2026, 11, 7));
gold.spot = gold.def.basePrice + 50; // 开仓后走 500 点（50 美元价位）
const pos = eng.account.positions[0];
check('T23 引擎浮动盈亏：黄金 1 手 +50 美元价位 ≈ +5,000 USD',
  approx(m.floatingPnlOf(eng, pos), 5000, 1e-6), fmt(m.floatingPnlOf(eng, pos)));
check('T24 引擎占用保证金：黄金 1 手 / 100 倍 ≈ 4,120.5 USD',
  approx(m.usedMarginOf(eng), 4120.5, 1e-6), fmt(m.usedMarginOf(eng)));

out(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed  (src=${path.relative(ROOT, srcOverride) || srcOverride})`);
process.exit(fail === 0 ? 0 : 1);
