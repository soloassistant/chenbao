#!/usr/bin/env node
/**
 * verify-quotes-parse.mjs —— 自选行情解析回归（2026-12-07，审计 S1）。
 *
 * 改前：腾讯响应以 `";\n` 分隔，`text.split(';')` 后第二段带前导换行，
 * 直接 `/^v_/` 匹配失败 ⇒ 自选里只有第一只有报价，其余永远「行情缺失」。
 * 修法：逐段 `trim()` 后再匹配（`parseQuoteResponse` 纯函数）。
 *
 * 用法：node .tools/verify-quotes-parse.mjs [--json]
 * 退出码：0 全绿；1 有断言失败。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const asJson = process.argv.includes('--json');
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

function quoteRow(code, name, price, prevClose) {
  const f = new Array(36).fill('0');
  f[1] = name;
  f[2] = code.slice(2);
  f[3] = String(price);
  f[4] = String(prevClose);
  f[30] = '20261207150000';
  f[31] = (price - prevClose).toFixed(2);
  f[32] = '1.25';
  f[33] = (price + 8).toFixed(2);
  f[34] = (prevClose - 8).toFixed(2);
  return `v_${code}="${f.join('~')}";`;
}

const text = quoteRow('sh600519', '贵州茅台', 1532.88, 1500) + '\n' + quoteRow('sz000001', '平安银行', 12.18, 12.0);

const source = readFileSync(path.join(ROOT, 'src/utils/quotes.ts'), 'utf8');
const built = await esbuild.build({
  stdin: {
    contents: source + '\nglobalThis.__m = { parseQuoteResponse };\n',
    resolveDir: path.join(ROOT, 'src/utils'),
    sourcefile: 'quotes.ts',
    loader: 'ts'
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['@tarojs/taro'],
  logLevel: 'silent'
});
const taroStub = {
  __esModule: true,
  default: {
    getStorageSync: () => null,
    setStorageSync: () => undefined,
    showToast: () => undefined
  }
};
const sandbox = { console, JSON, Date, Math, Number, String, Array, Object, RegExp, Set, Map, Error, Infinity, NaN, isFinite, isNaN, process: { env: { TARO_ENV: 'h5' } } };
sandbox.globalThis = sandbox;
sandbox.module = { exports: {} };
sandbox.exports = sandbox.module.exports;
sandbox.require = (id) => (id === '@tarojs/taro' ? taroStub : require(id));
vm.createContext(sandbox);
vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'quotes.bundle.cjs' });
const { parseQuoteResponse } = sandbox.__m || sandbox.module.exports;

out(`\n── 旧写法 vs 新解析（同一份响应） ──`);
// 旧实现逐字复刻：split(';') 后直接 /^v_/，不 trim
const oldHits = text.split(';').filter((line) => /^v_[^=]+="([^"]*)"/.test(line)).length;
check('Q0 旧写法（不 trim）只命中 1 条 —— 这就是「只有首只有价」', oldHits === 1, `命中 ${oldHits}`);
const quotes = parseQuoteResponse(text);
check('Q1 新解析命中 2 条', quotes.length === 2, `命中 ${quotes.length}`);
check('Q2 第一只（茅台）名称/价格正确', quotes[0] && quotes[0].code === 'sh600519' && quotes[0].name === '贵州茅台' && quotes[0].price === 1532.88,
  quotes[0] ? `${quotes[0].code} ${quotes[0].name} ${quotes[0].price}` : 'missing');
check('Q3 第二只（平安）不再丢失', quotes[1] && quotes[1].code === 'sz000001' && quotes[1].name === '平安银行' && quotes[1].price === 12.18,
  quotes[1] ? `${quotes[1].code} ${quotes[1].name} ${quotes[1].price}` : 'missing');
check('Q4 涨跌额/涨跌幅/最高/最低按字段索引解析',
  quotes[0] && quotes[0].change === 32.88 && quotes[0].changePct === 1.25 && quotes[0].high === 1540.88 && quotes[0].low === 1492,
  quotes[0] ? `${quotes[0].change}/${quotes[0].changePct}/${quotes[0].high}/${quotes[0].low}` : 'missing');

out(`\n── 边界：CRLF / 多余分隔 / 空段 ──`);
const messy = `\r\n${quoteRow('sh600519', '贵州茅台', 1532.88, 1500)};\r\n\r\n${quoteRow('hk00700', '腾讯控股', 400.2, 398)};;\n`;
const messyQuotes = parseQuoteResponse(messy);
check('Q5 CRLF + 空段仍解析 2 条', messyQuotes.length === 2, `命中 ${messyQuotes.length}`);
check('Q6 代码归一为小写前缀', messyQuotes.map((q) => q.code).join(',') === 'sh600519,hk00700', messyQuotes.map((q) => q.code).join(','));
check('Q7 空响应返回 []', parseQuoteResponse('').length === 0);
check('Q8 非行情文本返回 []', parseQuoteResponse('<html>oops</html>').length === 0);
check('Q9 价格非正的条目被丢弃', parseQuoteResponse(quoteRow('sz000002', '坏数据', 0, 1)).length === 0);

out(`\n── 源码：解析已收口到纯函数且逐段 trim ──`);
check('Q10 fetchQuotes 调用 parseQuoteResponse', /return\s+parseQuoteResponse\(text\)/.test(source));
check('Q11 解析函数内有 rawLine.trim()', /rawLine\.trim\(\)/.test(source));
check('Q12 不再直接对 split(\';\') 的行做 /^v_/ 匹配', !/for\s*\(const line of text\.split\(';'\)\)/.test(source));

out(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
