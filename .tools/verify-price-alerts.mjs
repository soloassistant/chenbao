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
 * 汇总
 * ================================================================== */
console.log('');
if (failures.length > 0) {
  console.log(`FAILED ${failures.length} / ${pass + failures.length}`);
  failures.forEach((f) => console.log(`  · ${f}`));
  process.exit(1);
}
console.log(`PASS ${pass} / ${pass} —— 降价提醒（比价 P-01）行为级断言全绿`);
