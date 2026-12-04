#!/usr/bin/env node
/**
 * verify-price-compare —— 「AI 结构化比价」（P-01 比价数据源，免 key）的行为级回归。
 *
 * ## 背景（2026-12-03）
 *
 * 京东/淘宝/拼多多都不给个人主体发 API key；慢慢买等第三方比价站的历史价接口带反爬
 * （BasicAuth + 动态 token + Cookie），抓它 = 违反 ToS + 接口随改版即失效 + 它是直接竞品。
 * 仓库 PRD 也明确「不做自动比价（无抓价基建）」「历史价打不过专业比价站，不正面竞争」。
 *
 * ⇒ 本条链路只做两件合规的事：
 *   ① 结构化**当前价**：chat 云函数 action='compare' 走通义联网检索（读公开商品页），
 *      产出 { title, rows:[{platform,price,note,source}], reply }，前端渲染成比价卡；
 *   ② 历史价**跳转**：把用户粘贴的商品链接跳到慢慢买 HistoryLowest.aspx?url=，不抓数据。
 *
 * ## 守的不变量
 *
 *   · 拿不到可靠价格 ⇒ rows 为空 + 如实说明，**绝不编造价格**（解析失败/LLM 抛错同此）。
 *   · 非法行（空平台 / 0 或负价 / 非数字价）必须丢弃，不能画进比价卡。
 *   · source 只接受 http(s)；javascript:/data: 一律丢弃（前端会把它交给外链打开）。
 *   · 单次最多 8 行（防 LLM dump 几十行）。
 *   · 历史价只认**绝对 http(s) 商品链接**；纯商品名查不了，返回 null，前端据此禁用并提示。
 *   · H5 端 chat 不在 RPC 白名单 ⇒ 面板必须换成诚实说明，不能假装能比价。
 *   · 日限 20 次/天是**真闸**：用尽后不调 LLM；跨天归零；检索失败不扣次数。
 *
 * 用法：node .tools/verify-price-compare.mjs
 * 退出码：0 = 全绿；1 = 有 FAIL；2 = harness 自身出错。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import mockLib from './lib/wx-server-sdk-mock.cjs';

const { createMockCloud } = mockLib;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FN_DIR = path.join(ROOT, 'cloudfunctions');
const TARO_STUB = path.join(ROOT, '.tools', 'stubs', 'stub-taro-storage.cjs');
const require = createRequire(import.meta.url);

let pass = 0;
const failures = [];
let currentCase = '(未开始)';

function ok(name, cond, detail) {
  if (cond === true) {
    pass += 1;
    console.log(`  PASS  ${name}`);
    return;
  }
  const d = detail === undefined ? '' : String(detail);
  failures.push(`[${currentCase}] ${name}${d ? ' —— ' + d : ''}`);
  console.log(`  FAIL  ${name}${d ? '  ::  ' + d : ''}`);
}

function section(title) {
  currentCase = title;
  console.log(`\n── ${title} ──`);
}

const json = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch (e) {
    return `<unserializable: ${e.message}>`;
  }
};

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ================================================================== *
 * A. 云函数 chat：action='compare'（LLM 用桩，不联网）
 * ================================================================== */

/**
 * 加载 chat 云函数，把 './llm' 换成桩 —— 真实 llm.js 会读环境变量并发 HTTPS，
 * 门禁必须离线可跑且结果确定。
 */
function bootChatRaw(llmWebSearch, seed = {}) {
  const cloud = createMockCloud({
    context: { OPENID: 'openid-owner-A', APPID: 'wx-mock', UNIONID: '', ENV: 'mock-env' },
    // usage 集合必须存在（getUsage 查询/建文档都依赖它）；不传就建个空的
    seed: Object.assign({ usage: [] }, seed),
    resolveFunction: (name) => {
      throw new Error(`[harness] compare 不应调用云函数 ${name}`);
    }
  });
  const state = { llmCalls: 0 };
  const file = path.join(FN_DIR, 'chat', 'index.js');
  const src = fs.readFileSync(file, 'utf8');
  const mod = { exports: {} };
  const realRequire = createRequire(file);
  const builtins = new Set(require('node:module').builtinModules);
  const fakeRequire = (id) => {
    if (id === 'wx-server-sdk') return cloud;
    if (id === './llm') {
      return {
        callLLM: async () => '',
        callLLMWebSearch: (...args) => {
          state.llmCalls += 1;
          return llmWebSearch(...args);
        }
      };
    }
    if (typeof id === 'string' && id.startsWith('.')) return realRequire(id);
    if (typeof id === 'string' && (id.startsWith('node:') || builtins.has(id))) return realRequire(id);
    throw new Error(`mock-unexpected-dependency: ${id}`);
  };
  const wrapper = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {${src}\n})`,
    { filename: file }
  );
  wrapper(mod.exports, fakeRequire, mod, file, path.dirname(file));
  return { main: mod.exports.main, cloud, state };
}

function bootChat(llmWebSearch) {
  return bootChatRaw(llmWebSearch).main;
}

section('A. 云函数 chat：结构化比价解析与诚实降级');

{
  const main = bootChat(async () => '```json\n{"title":"蓝牙耳机","rows":[{"platform":"京东","price":2599,"note":"自营","source":"https://item.jd.com/1.html"},{"platform":"淘宝","price":2499}],"reply":"淘宝最低"}\n```');
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  ok('action=compare 不需要 message 也能进（early-return 在 message 校验之前）', r && r.code === 0, json(r));
  const data = r && r.data;
  ok('带 markdown 代码块的 JSON 能解析', data && data.title === '蓝牙耳机', json(data));
  ok('两行价格原样保留', data && data.rows.length === 2 && data.rows[0].price === 2599 && data.rows[1].price === 2499, json(data && data.rows));
  ok('保留 note（关键点）', data && data.rows[0].note === '自营', json(data && data.rows[0]));
  ok('保留 http(s) source', data && data.rows[0].source === 'https://item.jd.com/1.html', json(data && data.rows[0]));
  ok('缺失 source 不补默认值（不编造链接）', data && data.rows[1].source === undefined, json(data && data.rows[1]));
  ok('sourceCount = 带来源的行数', data && data.sourceCount === 1, json(data && data.sourceCount));
  ok('reply 带出结论', data && data.reply === '淘宝最低', json(data && data.reply));
}

{
  const main = bootChat(async () => JSON.stringify({
    title: '混合行',
    rows: [
      { platform: '', price: 100 },
      { platform: '京东', price: 0 },
      { platform: '淘宝', price: -5 },
      { platform: '拼多多', price: 'abc' },
      { platform: '抖音商城', price: '1999', note: 'x'.repeat(50), source: 'javascript:alert(1)' },
      { platform: '唯品会', price: 299, source: 'data:text/html,hi' },
      { platform: '苏宁', price: 399, source: 'https://item.suning.com/2.html' }
    ],
    reply: '苏宁最低'
  }));
  const r = await main({ action: 'compare', query: 'x' });
  const rows = r.data.rows;
  ok('空平台 / 0 / 负数 / 非数字价 → 整行丢弃（只剩 3 行合法）', rows.length === 3, json(rows));
  ok('字符串数字 "1999" 被接受为价格', rows.some((x) => x.platform === '抖音商城' && x.price === 1999), json(rows));
  ok('note 超长被截到 30 字内', rows.every((x) => !x.note || x.note.length <= 30), json(rows.map((x) => x.note)));
  ok('javascript: source 被丢弃', rows.every((x) => x.source !== 'javascript:alert(1)'), json(rows));
  ok('data: source 被丢弃', rows.every((x) => x.source !== 'data:text/html,hi'), json(rows));
  ok('合法 https source 保留', rows.some((x) => x.source === 'https://item.suning.com/2.html'), json(rows));
}

{
  const many = { title: 'x', rows: Array.from({ length: 20 }, (_, i) => ({ platform: `P${i}`, price: 100 + i })), reply: '' };
  const main = bootChat(async () => JSON.stringify(many));
  const r = await main({ action: 'compare', query: 'x' });
  ok('超过 8 行被截断（防 LLM dump）', r.data.rows.length === 8, json(r.data.rows.length));
}

{
  const main = bootChat(async () => {
    throw new Error('LLM_WEB_API_KEY 未配置');
  });
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  ok('联网检索抛错 → 仍返回 code 0（前端好处理）', r && r.code === 0, json(r));
  ok('rows 为空（不编造价格）', r.data.rows.length === 0, json(r.data.rows));
  ok('reply 如实说明拿不到实时价', /未能获取实时价格/.test(r.data.reply), json(r.data.reply));
}

{
  const main = bootChat(async () => '抱歉，我无法联网。');
  const r = await main({ action: 'compare', query: 'x' });
  ok('返回非 JSON → 解析失败走同一诚实降级', r.data.rows.length === 0 && /未能获取实时价格/.test(r.data.reply), json(r.data));
}

{
  const main = bootChat(async () => JSON.stringify({ title: 't', rows: [{ platform: '京东', price: 1 }], reply: '已为你下单，坐等收货' }));
  const r = await main({ action: 'compare', query: 'x' });
  ok('reply 命中「已为你下单」⇒ 被购物文案纪律替换（绝不假装下单）', r.data.reply !== '已为你下单，坐等收货', json(r.data.reply));
}

{
  const main = bootChat(async () => JSON.stringify({ rows: [] }));
  const r = await main({ action: 'compare', query: '   ' });
  ok('空 query 被拒（code -1，不白调 LLM）', r && r.code === -1, json(r));
}

{
  const { main, cloud, state } = bootChatRaw(async () => JSON.stringify({ rows: [{ platform: '京东', price: 1 }], reply: 'x' }));
  cloud.openapi.security.msgSecCheck = async () => ({ result: { suggest: 'risky', label: 20001 } });
  const r = await main({ action: 'compare', query: '违规内容' });
  ok('违规 query 被内容安全拦下（rows 空 + 拒绝话术）', r.data.rows.length === 0 && /不能处理/.test(r.data.reply), json(r.data));
  ok('被拦下时不调 LLM（违规内容不外送）', state.llmCalls === 0, json(state.llmCalls));
}

{
  const { main, cloud, state } = bootChatRaw(async () => '{}');
  cloud.openapi.security.msgSecCheck = async () => {
    const err = new Error('mock msgSecCheck down');
    err.errCode = -1;
    throw err;
  };
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  ok('内容安全不可用 ⇒ fail-closed（提示稍后再试）', r.data.rows.length === 0 && /稍后再试/.test(r.data.reply), json(r.data));
  ok('内容安全不可用时也不调 LLM', state.llmCalls === 0, json(state.llmCalls));
}

/* ================================================================== *
 * A2. 日限（成本闸）：20 次/天，跨天归零，故障不扣次数
 * ================================================================== */

section('A2. 比价日限：挡住刷量，跨天重置，检索失败不扣次数');

const now = new Date();
const MONTH = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
const TODAY = now.toLocaleDateString('sv-SE');
const YESTERDAY = new Date(now.getTime() - 86400000).toLocaleDateString('sv-SE');
const usageSeed = (over) => ({
  usage: [{ _id: 'u1', openid: 'openid-owner-A', month: MONTH, voiceUsed: 0, updatedAt: new Date().toISOString(), ...over }]
});

{
  const { main, state } = bootChatRaw(
    async () => JSON.stringify({ title: '耳机', rows: [{ platform: '京东', price: 1 }], reply: 'x' }),
    usageSeed({ compareDay: TODAY, compareUsed: 20 })
  );
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  ok('当天第 21 次被日限拦住（rows 空）', r.data.rows.length === 0, json(r.data));
  ok('拦住时给出替代路径（次数用完 + 手动记价）', /次数用完/.test(r.data.reply) && /手动记价/.test(r.data.reply), json(r.data.reply));
  ok('拦住时不调 LLM（限制才真的省钱）', state.llmCalls === 0, json(state.llmCalls));
}

{
  const { main, cloud } = bootChatRaw(
    async () => JSON.stringify({ title: '耳机', rows: [{ platform: '京东', price: 1 }], reply: 'x' }),
    usageSeed({ compareDay: TODAY, compareUsed: 19 })
  );
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  const doc = cloud.__docs('usage').find((d) => d._id === 'u1');
  ok('第 20 次仍可正常比价', r.data.rows.length === 1, json(r.data.rows));
  ok('调用成功后 compareUsed 记到 20', doc && doc.compareUsed === 20, json(doc));
}

{
  const { main, cloud } = bootChatRaw(
    async () => JSON.stringify({ title: '耳机', rows: [{ platform: '京东', price: 1 }], reply: 'x' }),
    usageSeed({ compareDay: YESTERDAY, compareUsed: 20 })
  );
  const r = await main({ action: 'compare', query: '蓝牙耳机' });
  const doc = cloud.__docs('usage').find((d) => d._id === 'u1');
  ok('跨天自动归零（昨天用满，今天照样能比）', r.data.rows.length === 1, json(r.data.reply));
  ok('归零后从 1 重新计', doc && doc.compareUsed === 1 && doc.compareDay === TODAY, json(doc));
}

{
  const { main, cloud, state } = bootChatRaw(async () => {
    throw new Error('LLM down');
  }, usageSeed({ compareDay: TODAY, compareUsed: 5 }));
  await main({ action: 'compare', query: '蓝牙耳机' });
  const doc = cloud.__docs('usage').find((d) => d._id === 'u1');
  ok('检索失败不扣用户次数（故障不该让用户买单）', doc && doc.compareUsed === 5, json(doc));
  ok('失败仍确实尝试过 LLM（不是没调就报错）', state.llmCalls === 1, json(state.llmCalls));
}

/**
 * 加载 extract 云函数，LLM 用桩（截图比价：视觉调用不联网）。
 */
function bootExtract(llmCall, seed = {}) {
  const cloud = createMockCloud({
    context: { OPENID: 'openid-owner-A', APPID: 'wx-mock', UNIONID: '', ENV: 'mock-env' },
    seed: Object.assign({ users: [], usage: [] }, seed),
    resolveFunction: () => {
      throw new Error('[harness] price scan 不应调用云函数');
    }
  });
  const file = path.join(FN_DIR, 'extract', 'index.js');
  const src = fs.readFileSync(file, 'utf8');
  const mod = { exports: {} };
  const realRequire = createRequire(file);
  const builtins = new Set(require('node:module').builtinModules);
  const fakeRequire = (id) => {
    if (id === 'wx-server-sdk') return cloud;
    if (id === './llm') return { callLLM: llmCall };
    if (typeof id === 'string' && (id.startsWith('node:') || builtins.has(id))) return realRequire(id);
    if (typeof id === 'string' && id.startsWith('.')) return realRequire(id);
    throw new Error(`mock-unexpected-dependency: ${id}`);
  };
  const wrapper = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {${src}\n})`,
    { filename: file }
  );
  wrapper(mod.exports, fakeRequire, mod, file, path.dirname(file));
  return { main: mod.exports.main, cloud };
}

section('A4. 截图比价：只读截图里真实可见的价格');

{
  const { main, cloud } = bootExtract(async () =>
    JSON.stringify({
      title: '蓝牙耳机',
      rows: [
        { platform: '京东', price: 2599, note: '券后价' },
        { platform: '淘宝', price: 0 },
        { platform: '', price: 100 },
        { platform: '拼多多', price: 'abc' }
      ],
      reply: '京东最低'
    })
  );
  const r = await main({ purpose: 'price', images: ['A'.repeat(200)] });
  ok('截图比价走独立返回结构（price）', r && r.price && r.price.title === '蓝牙耳机', json(r && r.price));
  ok('只保留平台非空且价格为正的行', r.price.rows.length === 1 && r.price.rows[0].price === 2599, json(r.price.rows));
  ok('保留关键点（券后价）', r.price.rows[0].note === '券后价', json(r.price.rows[0]));
  ok('不带任何链接（截图给不出来源，不编造）', r.price.rows[0].source === undefined, json(r.price.rows[0]));
  const usage = cloud.__docs('usage')[0];
  ok('截图比价单独计数（不抢收件箱视觉额度）', usage && usage.priceVisionUsed === 1 && usage.extractVisionUsed === undefined, json(usage));
}

{
  const many = { title: 'x', rows: Array.from({ length: 12 }, (_, i) => ({ platform: `P${i}`, price: 100 + i })), reply: '' };
  const { main } = bootExtract(async () => JSON.stringify(many));
  const r = await main({ purpose: 'price', images: ['A'.repeat(200)] });
  ok('最多 8 行', r.price.rows.length === 8, json(r.price.rows.length));
}

{
  const { main } = bootExtract(async () => JSON.stringify({ title: '看不清', rows: [], reply: '' }));
  const r = await main({ purpose: 'price', images: ['A'.repeat(200)] });
  ok('一行都没读到 ⇒ 如实兜底（不假装识别成功）', r.price.rows.length === 0 && /没读到明确价格/.test(r.price.reply), json(r.price));
}

{
  const { main } = bootExtract(async () => JSON.stringify({ rows: [] }));
  let threw = false;
  try {
    await main({ purpose: 'price' });
  } catch (err) {
    threw = true;
  }
  ok('截图比价没有图片 ⇒ 直接拒绝（不白调视觉模型）', threw === true);
}

const extractSrc = stripComments(read('cloudfunctions/extract/index.js'));
{
  ok('extract 有 purpose=price 分支', /purpose === 'price'/.test(extractSrc) && /PRICE_SYSTEM_PROMPT/.test(extractSrc));
  ok('截图比价有独立额度档（priceVision）', /priceVision:\s*\{ field: 'priceVisionUsed'/.test(extractSrc));
  ok('提示词明确禁止推测/编造', /不要推测原价|不要推测、不要补全、不要编造/.test(extractSrc));
}

const apiSrcShot = stripComments(read('src/services/api.ts'));
{
  ok('apiPriceScan 走 extract 且 purpose=price', /apiPriceScan[\s\S]{0,200}callFunction<\{ price\?: PriceScanResult \} \| null>\('extract', \{ purpose: 'price', images \}\)/.test(apiSrcShot));
}

const pageShot = stripComments(read('src/pages/shopping/index.tsx'));
{
  ok('购物页有截图比价入口（chooseMedia + apiPriceScan）', /runPriceScan/.test(pageShot) && /Taro\.chooseMedia\(/.test(pageShot) && /apiPriceScan\(images\)/.test(pageShot));
  ok('读图失败不静默（提示 compareShotFail）', /shopping\.compareShotFail/.test(pageShot));
  ok('截图结果复用同一张比价卡（setCompareResult）', /setCompareResult\(\{ title: price\.title, rows: price\.rows/.test(pageShot));
  ok('截图没有链接 ⇒ 清空历史价锚点', /setComparedLink\(''\)/.test(pageShot));
}

{
  const zhShot = read('src/store/language.ts');
  const enShot = read('src/store/language.en.ts');
  const shotKeys = ['shopping.compareShotBtn', 'shopping.compareShotLoading', 'shopping.compareShotFail'];
  ok('截图比价中文文案齐全', shotKeys.every((k) => zhShot.includes(`'${k}'`)), shotKeys.filter((k) => !zhShot.includes(`'${k}'`)).join(','));
  ok('截图比价英文文案同步', shotKeys.every((k) => enShot.includes(`'${k}'`)), shotKeys.filter((k) => !enShot.includes(`'${k}'`)).join(','));
}

/* ================================================================== *
 * B. 纯逻辑：src/utils/priceHistory.ts（历史价跳转）
 * ================================================================== */

async function loadModule(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    alias: { '@tarojs/taro': TARO_STUB, '@': path.join(ROOT, 'src') },
    define: { 'process.env.TARO_ENV': JSON.stringify('h5') },
    logLevel: 'silent'
  });
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require,
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
    process,
    setTimeout,
    clearTimeout,
    Date,
    Promise,
    JSON,
    Math,
    URL,
    URLSearchParams
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: relPath });
  return sandbox.module.exports;
}

section('B. 历史价跳转：只锚定绝对 http(s) 商品链接');

const history = await loadModule('src/utils/priceHistory.ts');

{
  const url = history.manmanbuyHistoryUrl('https://item.jd.com/100.html?a=1&b=2');
  ok('https 商品链接 → 慢慢买 HistoryLowest 查询页', url === 'https://tool.manmanbuy.com/HistoryLowest.aspx?url=' + encodeURIComponent('https://item.jd.com/100.html?a=1&b=2'), json(url));
}
{
  ok('http 链接也接受', history.manmanbuyHistoryUrl('http://item.jd.com/1.html') !== null);
  ok('javascript: 伪协议 → null', history.manmanbuyHistoryUrl('javascript:alert(1)') === null);
  ok('纯商品名（没有商品页链接）→ null（查不了就明说）', history.manmanbuyHistoryUrl('蓝牙耳机') === null);
  ok('站内绝对路径 → null（历史价必须锚定站外具体商品页）', history.manmanbuyHistoryUrl('/pages/shopping/index') === null);
  ok('空串 → null', history.manmanbuyHistoryUrl('') === null);
}

/* ================================================================== *
 * C. 接线：路由 / API / 页面渲染 / 文案
 * ================================================================== */

section('C. 接线：从云函数到购物页');

const chatSrc = stripComments(read('cloudfunctions/chat/index.js'));
{
  const routeAt = chatSrc.indexOf("action === 'compare'");
  const msgAt = chatSrc.indexOf('if (!message) throw new Error');
  ok('chat 有 action=compare 分流', routeAt > 0);
  ok('分流在 message 校验之前（compare 不需要 message）', routeAt > 0 && msgAt > 0 && routeAt < msgAt, `route=${routeAt} msg=${msgAt}`);
  ok('分流直接 return handlePriceCompare(event)', /if \(action === 'compare'\) \{\s*return handlePriceCompare\(event/.test(chatSrc));
  const fnAt = chatSrc.indexOf('async function handlePriceCompare');
  const secAt = chatSrc.indexOf('securityCheck(query, openid', fnAt);
  const llmAt = chatSrc.indexOf('callLLMWebSearch(', fnAt);
  ok('handlePriceCompare 内先过内容安全（early-return 不是绕过 msgSecCheck 的后门）', fnAt > 0 && secAt > fnAt && llmAt > secAt, `fn=${fnAt} sec=${secAt} llm=${llmAt}`);
}

const apiSrc = stripComments(read('src/services/api.ts'));
{
  ok('apiPriceCompare 走 chat 云函数', /apiPriceCompare[\s\S]{0,200}callFunction<PriceCompareResult \| null>\('chat', \{ action: 'compare', query \}\)/.test(apiSrc));
}

const pageSrc = stripComments(read('src/pages/shopping/index.tsx'));
{
  ok('购物页渲染比价行（平台 + 价格）', /compareResult\.rows\.map\(/.test(pageSrc) && /comparePlatform/.test(pageSrc) && /comparePrice/.test(pageSrc));
  ok('比价行带来源入口（P-02 标注来源）', /compareSource/.test(pageSrc) && /library\.blockSource/.test(pageSrc));
  ok('「加入清单」把平台价写入购物清单', /addCompareToList/.test(pageSrc) && /apiShoppingAddPrice\(itemId, row\.platform, row\.price\)/.test(pageSrc));
  ok('rows 为空时只显示诚实说明，不渲染空表', /rows\.length > 0 \?/.test(pageSrc) && /compareResult\.reply/.test(pageSrc));
  ok('H5 分支是诚实说明（不渲染输入框）', /isH5 \? \(\s*<Text className=\{styles\.compareNoteText\}>\{t\('shopping\.compareH5'\)\}/.test(pageSrc));
  ok('历史价入口调用 manmanbuyHistoryUrl（不自己拼 URL）', /manmanbuyHistoryUrl\(comparedLink\)/.test(pageSrc));
  ok('比价卡写明「检索价可能滞后」（key 走不通，不能装作官方实时价）', /styles\.compareSourceNote[\s\S]{0,80}shopping\.compareSourceNote/.test(pageSrc));
  ok('没有商品链接时提示原因，不静默', /shopping\.compareHistoryNeedLink/.test(pageSrc));
}

const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');
{
  const keys = ['shopping.compareTitle', 'shopping.compareAdd', 'shopping.compareFail', 'shopping.compareH5', 'shopping.compareSourceNote'];
  ok('中文文案键齐全', keys.every((k) => zh.includes(`'${k}'`)), keys.filter((k) => !zh.includes(`'${k}'`)).join(','));
  ok('英文文案键同步（双语门禁）', keys.every((k) => en.includes(`'${k}'`)), keys.filter((k) => !en.includes(`'${k}'`)).join(','));
}

/* ================================================================== */

console.log(`\n${failures.length === 0 ? 'PASS' : 'FAIL'} ${pass} / ${pass + failures.length} —— 结构化比价（P-01 · 免 key）${failures.length === 0 ? '全绿' : '有断言未通过'}`);
if (failures.length > 0) {
  console.log('\n未通过：');
  failures.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
