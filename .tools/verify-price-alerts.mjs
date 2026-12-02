#!/usr/bin/env node
/**
 * verify-price-alerts —— 「比价 / 降价提醒」（PRD P-01）的行为级回归。
 *
 * ## 守的是什么
 *
 * P-01 的验收标准是：「当 最新记录价 ≤ 心理价位 时触发一次提醒：**晨报内出现一条**
 * 「💰 降价提醒：<商品名> 已到 ¥X（你的心理价位 ¥Y）」」，且**同一商品同一价位不重复提醒**。
 *
 * 2026-12-01 审计发现这条需求**只落地了一半**：
 *   ① 时机②（晨报生成时）的数据算出来了（云端 aggregate.priceAlerts / H5 mock priceAlerts），
 *      但**晨报页从头到尾没有渲染它** —— 全仓 grep「priceAlerts」在 src/pages 下零命中。
 *      ⇒ 用户设了心理价位、记了价格，晨报里一条提醒都没有，订阅消息模板还没配 ⇒ 完全无感知。
 *   ② 时机①（手动记价）命中后只写**客户端本地 storage**，没回写服务端清单的 lastNotifiedPrice
 *      ⇒ 次日晨报的 collectPriceAlerts 读到空值，对**同一价位**再提醒一次（重复打扰）。
 *   ③ H5 mock 侧既不回写、也不缓存当日结果 ⇒ 同一价位天天提醒，且刷新一次提醒就消失
 *      （与云端「当日晨报落库、当天一直可见」的语义不一致）。
 *
 * ## 分层断言（行为级，不是「符号出现过」）
 *
 *   A. 纯逻辑（src/utils/price.ts，esbuild 编译真源码后运行）：
 *      命中条件、去重规则、非法价忽略。
 *   B. 云函数（cloudfunctions/{shopping,getBriefing}，用 wx-server-sdk 内存实现真跑）：
 *      markNotified 真写库、越权拒写、晨报里真的有 priceAlerts 且同价位不重复提醒。
 *   C. 接线（收窄到具体调用点，避免「import 也算」造成的假绿）：
 *      晨报页渲染 priceAlerts、hasContent 计入它、手动提醒回写服务端、H5 mock 不分叉。
 *
 * ## 纪律
 *   · cond 必须是 boolean，非 boolean 直接抛错（禁止字符串当条件）。
 *   · 先剥注释再断言。
 *
 * 用法：node .tools/verify-price-alerts.mjs
 * 退出码：0 = 全绿；1 = 有 FAIL；2 = harness 自身出错。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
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
 * A. 纯逻辑：src/utils/price.ts
 * ================================================================== */

/** 编译单个 src 模块并在隔离 vm 里求值（Taro 用 .tools/stubs 的忠实复刻） */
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
    Math
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: relPath });
  return sandbox.module.exports;
}

section('A. utils/price：命中条件与去重规则');

const price = await loadModule('src/utils/price.ts');

const item = (over) => Object.assign(
  { id: 'i1', name: '耳机', targetPrice: 2600, prices: [{ platform: '京东', price: 2599 }] },
  over
);

{
  const alerts = price.evaluatePriceAlerts([item({})]);
  ok('记录价 ≤ 心理价位 ⇒ 命中降价提醒', Array.isArray(alerts) && alerts.length === 1, json(alerts));
  ok('命中项带商品名与价格', alerts[0] && alerts[0].name === '耳机' && alerts[0].price === 2599, json(alerts[0]));
  ok('命中项带平台（最低价那家）', alerts[0] && alerts[0].platform === '京东', json(alerts[0]));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 2599 }], lastNotifiedPrice: 2599 })]);
  ok('同一价位已提醒过 ⇒ 不再重复提醒', Array.isArray(alerts) && alerts.length === 0, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 2499 }], lastNotifiedPrice: 2599 })]);
  ok('价格更低了 ⇒ 再次提醒（价位变了就是新消息）', Array.isArray(alerts) && alerts.length === 1, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 2600 }] })]);
  ok('价格**等于**心理价位也算命中（PRD：最新记录价 ≤ 心理价位）', Array.isArray(alerts) && alerts.length === 1, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 2700 }] })]);
  ok('高于心理价位 ⇒ 不提醒', Array.isArray(alerts) && alerts.length === 0, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ targetPrice: 0, prices: [{ platform: '京东', price: 100 }] })]);
  ok('没有心理价位（targetPrice ≤ 0）⇒ 不提醒', Array.isArray(alerts) && alerts.length === 0, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 0 }, { platform: '淘宝', price: -5 }] })]);
  ok('非法价（0 / 负数）被忽略，不当作命中价', Array.isArray(alerts) && alerts.length === 0, json(alerts));
}
{
  const alerts = price.evaluatePriceAlerts([item({ prices: [{ platform: '京东', price: 2599 }, { platform: '淘宝', price: 2550 }] })]);
  ok('多平台取最低价那家作为命中价', alerts[0] && alerts[0].price === 2550 && alerts[0].platform === '淘宝', json(alerts[0]));
}

/* ================================================================== *
 * B. 云函数：shopping.markNotified 与 getBriefing.priceAlerts
 * ================================================================== */

const BUILTINS = new Set(Module.builtinModules);

function makeFakeRequire(fnName, cloud) {
  const realRequire = createRequire(path.join(FN_DIR, fnName, 'index.js'));
  return function fakeRequire(id) {
    if (id === 'wx-server-sdk') return cloud;
    if (typeof id !== 'string' || !id) throw new Error(`[harness] require 参数非法: ${json(id)}`);
    if (id.startsWith('node:')) return realRequire(id);
    if (id.startsWith('.') || path.isAbsolute(id)) return realRequire(id);
    if (BUILTINS.has(id)) return realRequire(id);
    throw new Error(`mock-unexpected-dependency: ${id}（${fnName} 依赖了 mock 未提供的裸包）`);
  };
}

function loadCloudFunction(name, cloud) {
  const file = path.join(FN_DIR, name, 'index.js');
  if (!fs.existsSync(file)) throw new Error(`[harness] 云函数不存在: ${name}`);
  const src = fs.readFileSync(file, 'utf8');
  const mod = { exports: {} };
  const wrapper = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {${src}\n})`,
    { filename: file }
  );
  wrapper(mod.exports, makeFakeRequire(name, cloud), mod, file, path.dirname(file));
  return mod.exports;
}

function boot(fnName, config = {}) {
  const holder = { cloud: null };
  const cloud = createMockCloud({
    context: Object.assign({ OPENID: 'openid-owner-A', APPID: 'wx-mock', UNIONID: '', ENV: 'mock-env' }, config.context || {}),
    seed: config.seed || {},
    functionOverrides: config.functionOverrides || {},
    resolveFunction: (name) => loadCloudFunction(name, holder.cloud)
  });
  holder.cloud = cloud;
  const mod = loadCloudFunction(fnName, cloud);
  return { cloud, mod, main: mod.exports ? mod.exports.main : mod.main };
}

section('B. 云函数 shopping：手动提醒回写服务端清单');

{
  const seed = {
    shopping: [
      { _id: 's1', openid: 'openid-owner-A', name: '耳机', targetPrice: 2600, prices: [{ platform: '京东', price: 2599 }], bought: false },
      { _id: 's2', openid: 'openid-other-B', name: '别人的耳机', targetPrice: 2600, prices: [{ platform: '京东', price: 2599 }], bought: false }
    ]
  };
  const { cloud, main } = boot('shopping', { seed });
  const r = await main({ action: 'markNotified', id: 's1', price: 2599 });
  ok('markNotified 返回成功', r && r.code === 0, json(r));
  const doc = cloud.__docs('shopping').find((d) => d._id === 's1');
  ok('lastNotifiedPrice 真写进了云端清单（跨天/跨设备去重的落点）', doc && doc.lastNotifiedPrice === 2599, json(doc));
  const other = cloud.__docs('shopping').find((d) => d._id === 's2');
  ok('别人的条目没被改动', !other || other.lastNotifiedPrice === undefined, json(other));

  const r2 = await main({ action: 'markNotified', id: 's2', price: 2599 });
  ok('越权标记别人的条目被拒（code -1）', r2 && r2.code === -1, json(r2));
  const other2 = cloud.__docs('shopping').find((d) => d._id === 's2');
  ok('越权调用没有写进库', !other2 || other2.lastNotifiedPrice === undefined, json(other2));

  const r3 = await main({ action: 'markNotified', id: 's1', price: 0 });
  ok('非法价格被拒（不写 0 进去当「已提醒价」）', r3 && r3.code === -1, json(r3));
}

section('C. 云函数 getBriefing：晨报里真的有降价提醒，且同价位不重复');

{
  const today = new Date().toLocaleDateString('sv-SE');
  const seed = {
    users: [{ _id: 'u-a', openid: 'openid-owner-A', briefingTime: '07:30' }],
    events: [],
    todos: [],
    items: [],
    usage: [],
    briefings: [],
    shopping: [
      { _id: 's1', openid: 'openid-owner-A', name: '耳机', targetPrice: 2600, prices: [{ platform: '京东', price: 2599 }], bought: false },
      { _id: 's2', openid: 'openid-owner-A', name: '键盘', targetPrice: 100, prices: [{ platform: '淘宝', price: 200 }], bought: false }
    ]
  };
  const { cloud, main } = boot('getBriefing', { seed });
  const b = await main({});
  ok('晨报返回体带 priceAlerts 字段', Array.isArray(b.priceAlerts), json(b.priceAlerts));
  ok('命中一条（耳机 2599 ≤ 2600）', b.priceAlerts.length === 1, json(b.priceAlerts));
  ok('命中的是耳机', b.priceAlerts[0] && b.priceAlerts[0].name === '耳机', json(b.priceAlerts[0]));
  ok('高于心理价位的键盘不命中', !b.priceAlerts.some((a) => a.name === '键盘'), json(b.priceAlerts));
  const doc = cloud.__docs('shopping').find((d) => d._id === 's1');
  ok('命中后 lastNotifiedPrice 回写云端（次日不再重复提醒同一价位）', doc && doc.lastNotifiedPrice === 2599, json(doc));

  // 模拟次日：删掉当日晨报（清单状态保留）⇒ 同一价位不应再提醒
  // ⚠️ cloud.__docs() 返回的是**深拷贝**，改它的 length 不会影响库内集合 ⇒ 必须走真的 remove。
  const db = cloud.database();
  const storedBriefings = db.collection('briefings');
  for (const row of cloud.__docs('briefings')) {
    await storedBriefings.doc(row._id).remove();
  }
  const b2 = await main({});
  ok('次日同价位不再重复提醒', Array.isArray(b2.priceAlerts) && b2.priceAlerts.length === 0, json(b2.priceAlerts));
}

/* ================================================================== *
 * D. 接线：晨报页真的渲染、H5 mock 不分叉
 * ================================================================== */

section('D. 接线：晨报页渲染 / H5 mock 与云端同口径');

{
  const page = stripComments(read('src/pages/briefing/index.tsx'));

  // ⚠️ 这里必须验「**真的被用上**」，不能只验「符号出现过」——
  //   否则把渲染门禁改成 `{false ? (`，或把 hasPriceAlerts 从 hasContent 里摘掉，
  //   断言照样全绿（变异实测过：这两条最初就是 NOT-CAUGHT）。
  // 做法：① 抓 JSX 里那段「以 priceAlerts 长度为条件」的渲染门禁；
  //      ② 抓它**后面紧跟**的 map 渲染（说明不是算完就扔）；
  //      ③ 抓 hasContent 表达式里真的出现了 hasPriceAlerts 这个操作数。
  const gateRe = /\{\(\s*briefing\??\.priceAlerts\??\.length\s*\?\?\s*0\s*\)\s*>\s*0\s*\?\s*\(/;
  const gate = gateRe.exec(page);
  ok('晨报页存在「priceAlerts 长度 > 0 才渲染」的门禁', !!gate, '');
  if (gate) {
    const after = page.slice(gate.index, gate.index + 900);
    ok('该门禁后面紧跟 map 渲染（提醒被画出来，不是算完就扔）', /\.map\(\s*\(alert\)/.test(after), '');
    ok('渲染的文案走 i18n 的 shopping.alertToast（不硬编码中文）', /shopping\.alertToast/.test(after), '');
    ok('提醒条目可点（pressableProps 语义 + onClick）', /pressableProps\(/.test(after) && /onClick=/.test(after), '');
  }

  // hasContent：必须**在表达式里**用到 hasPriceAlerts（不是定义了就完事）
  const hasContentRe = /const hasContent\s*=\s*([\s\S]{0,400}?);/;
  const hasContentBody = hasContentRe.exec(page);
  ok('找得到 hasContent 的定义', !!hasContentBody, '');
  ok(
    'hasContent 表达式里真的用到了 hasPriceAlerts（有提醒不算空页）',
    !!hasContentBody && /\|\|\s*hasPriceAlerts\s*\)/.test(hasContentBody[1]),
    hasContentBody ? hasContentBody[1] : ''
  );
  ok(
    'hasPriceAlerts 的定义读的是 briefing.priceAlerts 的长度',
    /hasPriceAlerts\s*=\s*\(briefing\??\.priceAlerts\??\.length\s*\?\?\s*0\)\s*>\s*0/.test(page),
    ''
  );

  const shoppingPage = stripComments(read('src/pages/shopping/index.tsx'));
  ok('手动记价命中后回写服务端已提醒价', /apiShoppingMarkNotified\(/.test(shoppingPage), '');

  const api = stripComments(read('src/services/api.ts'));
  ok('api 层有 markNotified 通道', /action:\s*'markNotified'/.test(api), '');

  const mock = stripComments(read('src/data/shopping.ts'));
  ok('H5 mock 也有 markNotified 通道（两端同口径）', /action === 'markNotified'/.test(mock), '');

  const mockBrief = stripComments(read('src/data/getBriefing.ts'));
  ok('H5 晨报命中后回写已提醒价（不天天重复提醒）', /markNotified/.test(mockBrief), '');
  ok('H5 晨报对当日提醒做了缓存（当天一直可见，与云端落库同语义）', /mb_price_alerts_/.test(mockBrief), '');

  const cloudSvc = stripComments(read('src/services/cloud.ts'));
  ok('services/cloud.ts 不再自己算一份降价提醒（避免分叉）', !/evaluatePriceAlerts/.test(cloudSvc), '');
  ok('services/cloud.ts 复用 data/getBriefing 的同一个实现', /collectMockPriceAlerts/.test(cloudSvc), '');

  const cfShopping = stripComments(read('cloudfunctions/shopping/index.js'));
  ok('云函数 shopping 有 markNotified 分支', /action === 'markNotified'/.test(cfShopping), '');
  ok('云函数 shopping 回写 lastNotifiedPrice', /lastNotifiedPrice:\s*price/.test(cfShopping), '');
}

/* ================================================================== *
 * E. 订阅消息推送（时机①的另一半：PRD P-01「并推送一次订阅消息」）
 * ================================================================== *
 *
 * ⚠️ 2026-12-02 审计发现：pushPriceAlert（getBriefing）**零覆盖** ——
 *   全仓只有「未配置模板 ID 时不调用 openapi」这一条**别的模板**的断言，
 *   降价提醒模板的推送路径本身没有任何行为级断言。后果：
 *   ① 模板 ID 一旦配置上（本来就在待办清单里），没人能发现它坏了；
 *   ② 「配了模板 ID 就会真的发」这件事从没被验证过 —— 它只写在注释里；
 *   ③ 43101 拒收后应「停发」这条分支（break 而非 continue）也没人守。
 *
 * 这里用**注入桩**把 mock 的 openapi.subscribeMessage 换成可记录、可注入错误的实现，
 * 从而真跑云函数的推送分支。
 */

section('E. 订阅消息推送：配了模板 ID 真的会发 / 43101 停发 / 异常不阻断晨报');

/**
 * 给 mock 的 openapi 注入一个可观测的 subscribeMessage.send。
 * @returns 记录到的调用数组（每次 send 的 payload）
 */
function injectSubscribeStub(cloud, behavior) {
  const calls = [];
  const stub = {
    send: async (payload) => {
      calls.push(payload);
      if (typeof behavior === 'function') return behavior(payload, calls.length);
      return { errCode: 0, errMsg: 'ok' };
    }
  };
  // mock 的 openapi 是 Proxy（get 陷阱），必须 defineProperty 到**目标对象**上，
  // 否则 get 陷阱会永远返回 unsupported 桩（抛 mock-unsupported），桩装不进去。
  Object.defineProperty(cloud.openapi, 'subscribeMessage', {
    value: stub,
    configurable: true,
    writable: true
  });
  return calls;
}

/**
 * 构造一份「有降价提醒命中」的购物清单种子。
 * @param authorized 是否已授权降价提醒模板（users.priceAlertAccepted）
 */
function priceAlertSeed(authorized = true) {
  return {
    users: [{
      _id: 'u-a',
      openid: 'openid-owner-A',
      briefingTime: '07:30',
      // 降价提醒模板的授权标记（与晨报模板的 subscribeAccepted 是两个字段）
      ...(authorized ? { priceAlertAccepted: true } : {})
    }],
    events: [],
    todos: [],
    items: [],
    usage: [],
    briefings: [],
    shopping: [
      { _id: 's1', openid: 'openid-owner-A', name: '耳机', targetPrice: 2600, prices: [{ platform: '京东', price: 2599 }], bought: false }
    ]
  };
}

{
  // ① 未配置模板 ID ⇒ 完全不调用 openapi（不假装推送）
  const prev = process.env.PRICE_ALERT_TEMPLATE_ID;
  delete process.env.PRICE_ALERT_TEMPLATE_ID;
  try {
    const { cloud, main } = boot('getBriefing', { seed: priceAlertSeed() });
    const calls = injectSubscribeStub(cloud);
    const b = await main({});
    ok('未配置 PRICE_ALERT_TEMPLATE_ID ⇒ 一次都不调用 subscribeMessage.send', calls.length === 0, json(calls));
    ok('未配置模板时晨报内仍然有降价提醒（降级为「只在晨报内展示」）', Array.isArray(b.priceAlerts) && b.priceAlerts.length === 1, json(b.priceAlerts));
  } finally {
    if (prev !== undefined) process.env.PRICE_ALERT_TEMPLATE_ID = prev;
  }
}

{
  // ①-2 配了模板但用户**没授权**降价提醒模板 ⇒ 也不推。
  // 微信一次性订阅逐模板授权：晨报模板的授权不能用于降价提醒模板；
  // 没授权就推 ⇒ 必然 43101，且白白消耗掉用户仅有的那次下发机会。
  const prev = process.env.PRICE_ALERT_TEMPLATE_ID;
  process.env.PRICE_ALERT_TEMPLATE_ID = 'tpl-price-alert-test';
  try {
    const { cloud, main } = boot('getBriefing', { seed: priceAlertSeed(false) });
    const calls = injectSubscribeStub(cloud);
    const b = await main({});
    ok('用户未授权降价提醒模板 ⇒ 不推送（不浪费下发机会）', calls.length === 0, json(calls));
    ok('未授权时晨报内仍有降价提醒（提醒本身不丢，只是不推送）', Array.isArray(b.priceAlerts) && b.priceAlerts.length === 1, json(b.priceAlerts));
  } finally {
    if (prev !== undefined) process.env.PRICE_ALERT_TEMPLATE_ID = prev;
    else delete process.env.PRICE_ALERT_TEMPLATE_ID;
  }
}

{
  // ② 配了模板 ID ⇒ 真的发，且 payload 正确（收件人 / 模板 id / 跳转页 / 三个字段）
  const prev = process.env.PRICE_ALERT_TEMPLATE_ID;
  process.env.PRICE_ALERT_TEMPLATE_ID = 'tpl-price-alert-test';
  try {
    const { cloud, main } = boot('getBriefing', { seed: priceAlertSeed() });
    const calls = injectSubscribeStub(cloud);
    const b = await main({});
    ok('配了模板 ID ⇒ 真的调用了 subscribeMessage.send', calls.length === 1, json(calls));
    const p = calls[0] || {};
    ok('推送收件人是当前用户 openid', p.touser === 'openid-owner-A', json(p.touser));
    ok('推送用的是降价提醒模板（不是晨报模板）', p.templateId === 'tpl-price-alert-test', json(p.templateId));
    ok('推送点击后跳到购物清单页', p.page === 'pages/shopping/index', json(p.page));
    ok('推送带商品名', p.data && p.data.thing1 && p.data.thing1.value === '耳机', json(p.data && p.data.thing1));
    ok('推送带当前价', p.data && p.data.amount2 && p.data.amount2.value === '2599', json(p.data && p.data.amount2));
    ok('推送带心理价位', p.data && p.data.thing3 && p.data.thing3.value === '2600', json(p.data && p.data.thing3));
    ok('推送成功不影响晨报本身（晨报照常返回）', Array.isArray(b.priceAlerts) && b.priceAlerts.length === 1, json(b.priceAlerts));
  } finally {
    if (prev !== undefined) process.env.PRICE_ALERT_TEMPLATE_ID = prev;
    else delete process.env.PRICE_ALERT_TEMPLATE_ID;
  }
}

{
  // ③ 43101（用户已拒收/次数耗尽）⇒ 停发后续告警，且不抛错、不阻断晨报
  const prev = process.env.PRICE_ALERT_TEMPLATE_ID;
  process.env.PRICE_ALERT_TEMPLATE_ID = 'tpl-price-alert-test';
  try {
    const seed = priceAlertSeed();
    // 两条都命中，用来验证「停发」而不是「只发一条」
    seed.shopping.push({ _id: 's2', openid: 'openid-owner-A', name: '键盘', targetPrice: 100, prices: [{ platform: '淘宝', price: 90 }], bought: false });
    const { cloud, main } = boot('getBriefing', { seed });
    const calls = injectSubscribeStub(cloud, () => {
      const err = new Error('用户拒绝接受消息');
      err.errCode = 43101;
      err.errMsg = 'requestSubscribeMessage:fail user refuse to accept the msg';
      throw err;
    });
    const b = await main({});
    ok('43101 后停止发送后续告警（break，不是继续发）', calls.length === 1, json(calls.map((c) => c.data && c.data.thing1 && c.data.thing1.value)));
    ok('43101 不抛错，阻断不了晨报（降级为只在晨报内展示）', Array.isArray(b.priceAlerts) && b.priceAlerts.length === 2, json(b.priceAlerts));
  } finally {
    if (prev !== undefined) process.env.PRICE_ALERT_TEMPLATE_ID = prev;
    else delete process.env.PRICE_ALERT_TEMPLATE_ID;
  }
}

{
  // ④ 非 43101 的真故障（网络/服务异常）⇒ 不阻断晨报，也不把整个循环打断
  const prev = process.env.PRICE_ALERT_TEMPLATE_ID;
  process.env.PRICE_ALERT_TEMPLATE_ID = 'tpl-price-alert-test';
  try {
    const seed = priceAlertSeed();
    seed.shopping.push({ _id: 's2', openid: 'openid-owner-A', name: '键盘', targetPrice: 100, prices: [{ platform: '淘宝', price: 90 }], bought: false });
    const { cloud, main } = boot('getBriefing', { seed });
    const calls = injectSubscribeStub(cloud, () => {
      throw new Error('network down');
    });
    const b = await main({});
    ok('非 43101 故障时继续尝试后续告警（只跳过当前这条）', calls.length === 2, json(calls.length));
    ok('推送全失败也不阻断晨报生成', Array.isArray(b.priceAlerts) && b.priceAlerts.length === 2, json(b.priceAlerts));
  } finally {
    if (prev !== undefined) process.env.PRICE_ALERT_TEMPLATE_ID = prev;
    else delete process.env.PRICE_ALERT_TEMPLATE_ID;
  }
}

/* ================================================================== *
 * F. 客户端授权链路：为降价提醒模板**单独**申请订阅授权
 * ================================================================== *
 *
 * ⚠️ 2026-12-02 审计发现：微信一次性订阅**逐模板**授权 —— 晨报模板的「允许」
 *   只给晨报模板一次下发机会，对降价提醒模板**无效**。
 *   改前客户端只在晨报页申请过晨报模板的授权 ⇒ 云端 pushPriceAlert 必然 43101，
 *   提醒只会出现在晨报里，订阅推送形同虚设（模板 ID 配了也没用）。
 *
 * 这里守三件事：
 *   ① 降价提醒模板 id 独立配置（不是复用晨报模板 id）；
 *   ② 用户设心理价位时**会**为降价提醒模板申请授权；
 *   ③ 两套授权的记账**互相独立**（拒绝降价提醒不能把晨报推送一起关掉，
 *      降价提醒的授权也不能去开晨报推送 = 越权触达）。
 */

section('F. 客户端：降价提醒模板的独立授权链路');

{
  const cfg = stripComments(read('src/config/subscribe.ts'));
  ok('降价提醒模板 id 是独立配置项（不是复用晨报模板 id）',
    /PRICE_ALERT_TEMPLATE_ID\s*=/.test(cfg) && /TARO_APP_PRICE_ALERT_TEMPLATE_ID/.test(cfg), '');
  ok('降价提醒模板有自己的「是否已配置」判定',
    /PRICE_ALERT_CONFIGURED\s*=/.test(cfg), '');

  const build = stripComments(read('config/index.ts'));
  ok('构建期注入了降价提醒模板 id 的环境变量',
    /TARO_APP_PRICE_ALERT_TEMPLATE_ID/.test(build), '');

  const sub = stripComments(read('src/utils/subscribe.ts'));
  ok('subscribe 模块为降价提醒模板提供了独立入口',
    /promptPriceAlertSubscribe/.test(sub), '');
  ok('降价提醒授权走独立的 scope（priceAlert）',
    /SubscribeScope\s*=\s*'briefing'\s*\|\s*'priceAlert'/.test(sub) && /'priceAlert'/.test(sub), '');
  ok('降价提醒的记账键与晨报模板分开（拒绝降价提醒不会关掉晨报弹窗）',
    /subscribePriceAlertDeny/.test(sub) && /subscribePriceAlertStat/.test(sub), '');
  ok('降价提醒授权不回写 subscribeAccepted（不越权打开晨报推送）',
    /priceAlertAccepted:\s*true/.test(sub), '');

  const shop = stripComments(read('src/pages/shopping/index.tsx'));
  ok('购物页在设置心理价位时申请降价提醒授权',
    /promptPriceAlertSubscribe/.test(shop) && /apiShoppingSetTargetPrice/.test(shop), '');
  ok('购物页用 priceAlert scope 判断是否可自动弹窗',
    /canPromptSubscribe\('priceAlert'\)/.test(shop), '');

  // ⚠️ 上面两条是**符号级**断言：把购物页里的授权调用删掉（函数定义还在）照样全绿。
  //   变异实测过这条 NOT-CAUGHT ⇒ 这里补**产物级**断言：编译购物页，
  //   数「requestPriceAlertAuth 的出现次数」——定义 1 次 + 调用 1 次 = 2。
  //   删掉调用点 ⇒ 降到 1 次 ⇒ 判红。
  const shopBuild = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/pages/shopping/index.tsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    loader: { '.scss': 'empty', '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl' },
    alias: {
      '@tarojs/taro': path.join(ROOT, '.tools', 'stubs', 'stub-taro-subscribe.cjs'),
      '@/config/subscribe': path.join(ROOT, '.tools', 'stubs', 'stub-price-alert-config.cjs'),
      '@': path.join(ROOT, 'src')
    },
    define: { 'process.env.TARO_ENV': JSON.stringify('weapp') },
    logLevel: 'silent'
  });
  const shopOut = shopBuild.outputFiles[0].text;
  const authRefs = (shopOut.match(/requestPriceAlertAuth/g) || []).length;
  ok('购物页里授权调用**真的被调用**（不是只定义不调用）',
    authRefs >= 2, `requestPriceAlertAuth 出现 ${authRefs} 次（应 ≥2：定义 + 调用）`);
  ok('购物页里降价提醒授权用的是 priceAlert scope（产物级）',
    /canPromptSubscribe\("priceAlert"\)/.test(shopOut), '');

  const upd = stripComments(read('cloudfunctions/updateSettings/index.js'));
  ok('服务端接受降价提醒授权标记（独立字段）',
    /payload\.priceAlertAccepted === true/.test(upd) && /update\.priceAlertAccepted = true/.test(upd), '');
  ok('服务端不会因为降价提醒授权而改写晨报的 subscribeAccepted',
    !/priceAlertAccepted[^\n]*subscribeAccepted\s*=/.test(upd), '');

  const cf = stripComments(read('cloudfunctions/getBriefing/index.js'));
  ok('云端只推给授权过降价提醒模板的用户',
    /pushPriceAlert\([^)]*priceAlertAccepted === true/.test(cf), '');
  ok('未授权时服务端跳过推送（不浪费一次性下发机会）',
    /authorized\s*!==\s*true\s*\)\s*return 0/.test(cf), '');
}

/* ================================================================== *
 * G. 客户端授权的**行为级**断言（真跑 subscribe 模块，不看符号）
 * ================================================================== *
 *
 * ⚠️ F 段是接线断言（符号出现过）。本段是**行为**断言：真把 subscribe.ts
 *   编译出来在隔离 vm 里跑，验证两条隔离语义真的成立。
 *   变异实测过：F 段那两条在变异下是 NOT-CAUGHT（把 denyKeyOf 改成恒返回
 *   DENY_KEY、把购物页的授权调用删掉，F 段照样全绿）——「符号出现过」不等于
 *   「真被用上」，所以必须行为级。
 */

section('G. 客户端授权隔离：真跑 subscribe 模块');

/**
 * 编译并在隔离 vm 里跑 src/utils/subscribe.ts。
 * 桩：可记录 requestSubscribeMessage 的模板 id；可记录 cloud.callFunction 的写入。
 */
async function loadSubscribeModule(stub) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/subscribe.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
alias: {
      '@tarojs/taro': path.join(ROOT, '.tools', 'stubs', 'stub-taro-subscribe.cjs'),
      '@/config/subscribe': path.join(ROOT, '.tools', 'stubs', 'stub-price-alert-config.cjs')
    },
    define: { 'process.env.TARO_ENV': JSON.stringify('weapp') },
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
    Math
  };
  // 桩：以 globalThis.__TARO_STUB__ 注入 requestSubscribeMessage / callFunction。
  // ⚠️ 不要手动赋值 sandbox.globalThis —— 那样会把 vm 的 contextified 对象换掉，
  //   vm.createContext 的产物失效（ERR_INVALID_ARG_TYPE）。
  //   vm 里 globalThis 本来就指向沙箱自身，直接挂属性即可。
  sandbox.__TARO_STUB__ = stub;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/subscribe.ts' });
  return sandbox.module.exports;
}

{
  // ① 拒绝降价提醒 ⇒ 晨报的自动弹窗**仍应允许**（两套记账必须独立）
  const calls = [];
  const sub = await loadSubscribeModule({
    requestSubscribeMessage: async ({ tmplIds }) => {
      calls.push(tmplIds);
      // 用户拒绝降价提醒模板
      const out = {};
      for (const id of tmplIds) out[id] = id === 'tpl-price-alert' ? 'reject' : 'accept';
      return out;
    },
    callFunction: async () => ({ result: {} })
  });

// ⚠️ 必须 await：promptSubscribe 是异步的，拒绝标记是在微任务里写进 storage 的，
  //   不 await 就会在写入发生前就去断言 canPromptSubscribe（读到的还是旧值）。
  await sub.promptSubscribe('tpl-price-alert', false, 'priceAlert');
  ok('拒绝降价提醒后，晨报模板的自动弹窗仍允许（记账未串台）',
    sub.canPromptSubscribe('briefing') === true, json({ briefing: sub.canPromptSubscribe('briefing') }));
  ok('拒绝降价提醒后，降价提醒自己的自动弹窗被关闭（不反复打扰）',
    sub.canPromptSubscribe('priceAlert') === false, json({ priceAlert: sub.canPromptSubscribe('priceAlert') }));
  ok('降价提醒授权弹的是降价提醒模板（不是晨报模板）',
    calls.length === 1 && calls[0].length === 1 && calls[0][0] === 'tpl-price-alert', json(calls));
}

{
  // ② 接受降价提醒 ⇒ 写回云端的必须是 priceAlertAccepted，**不能**是 subscribeAccepted
  const writes = [];
  const sub = await loadSubscribeModule({
    requestSubscribeMessage: async ({ tmplIds }) => {
      const out = {};
      for (const id of tmplIds) out[id] = 'accept';
      return out;
    },
    callFunction: async ({ name, data }) => {
      writes.push({ name, data });
      return { result: {} };
    }
  });

  const status = await sub.promptSubscribe('tpl-price-alert', false, 'priceAlert');
  ok('接受降价提醒授权返回 accept', status === 'accept', status);
  const w = writes.find((x) => x.name === 'updateSettings');
  ok('接受降价提醒后写回云端 priceAlertAccepted', !!w && w.data && w.data.priceAlertAccepted === true, json(writes));
  ok('接受降价提醒**不**写 subscribeAccepted（不越权打开晨报推送）',
    !w || !w.data || w.data.subscribeAccepted === undefined, json(w && w.data));
}

{
  // ③ 接受晨报模板 ⇒ 仍然只写 subscribeAccepted（既有语义不受影响）
  const writes = [];
  const sub = await loadSubscribeModule({
    requestSubscribeMessage: async ({ tmplIds }) => {
      const out = {};
      for (const id of tmplIds) out[id] = 'accept';
      return out;
    },
    callFunction: async ({ name, data }) => {
      writes.push({ name, data });
      return { result: {} };
    }
  });

  await sub.promptSubscribe('tpl-briefing', false, 'briefing');
  const w = writes.find((x) => x.name === 'updateSettings');
  ok('接受晨报模板授权仍写回 subscribeAccepted（既有语义不变）',
    !!w && w.data && w.data.subscribeAccepted === true, json(writes));
  ok('接受晨报模板不写 priceAlertAccepted',
    !w || !w.data || w.data.priceAlertAccepted === undefined, json(w && w.data));
}

/* ================================================================== *
 * 汇总
 * ================================================================== */
console.log('');
if (failures.length > 0) {
  console.log(`FAILED ${failures.length} / ${pass + failures.length}`);
  failures.forEach((f) => console.log(`  · ${f}`));
  process.exit(1);
}
console.log(`PASS ${pass} / ${pass} —— 降价提醒（比价 P-01）行为级断言全绿`);
