#!/usr/bin/env node
/**
 * verify-cf-hardening.mjs —— 云函数「入参上限 / 调用来源鉴权 / 幂等 / 确定性主键 / 降级标记」门禁
 *
 * 为什么单独一条门禁（而不是塞进 verify-cloudfunctions-flow.mjs）：
 *   flow 门禁守的是**业务语义**（收藏配额超了要报错、订单要能查回来…），
 *   它守不到**攻击面**：一次调用能塞 10^4 条、客户端能直调定时任务、
 *   重复调用能扣两次款、并发首登能建出两条档案 —— 这些在业务断言里全都「正常」。
 *   本门禁专攻这四类「看起来正常、实则是缺陷」的行为。
 *
 * 判据分两层（**行为为主、静态为辅**）：
 *   · 行为层：用 .tools/lib/wx-server-sdk-mock.cjs 真跑云函数，断言**结果**；
 *     注释里写「有上限」不算数，只有真的限住了才算。
 *   · 静态层：源码（**去注释后**）里必须存在对应机制 —— 用来守「函数被换写」
 *     这类行为层看不出来的情况。
 *
 * 覆盖的六处（每处都配了变异用例，见 .tools/mutations-cf-hardening.mjs）：
 *   1. confirmItem：events / todos 有长度上限，且**批量写**（不是逐条串行）
 *   2. confirmItem：收藏配额**区分订阅档**（订阅 = 不限次，与 getUsage 同口径）
 *   3. purgeRefundAttempts / reconcileEntitlementRollbacks：**可信调用校验**
 *      （拒绝 wx_client 来源、拒绝带终端用户 OPENID 的调用）
 *   4. createOrder：**幂等键**（重复请求落回同一笔订单）
 *   5. createOrder：**付款身份与已认证调用方绑定**（buyerId / 抖音 openid）
 *   6. login：**确定性 _id**（并发首登只会有一条档案）
 *   7. getUsage：失败路径**带降级标记**（不能把失败伪装成 0 用量）
 *
 * 用法：
 *   node .tools/verify-cf-hardening.mjs                # 验当前工作区
 *   node .tools/verify-cf-hardening.mjs --root=<dir>   # 验别的目录（判别力自证：喂改动前的版本）
 *
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import mockLib from './lib/wx-server-sdk-mock.cjs';

const { createMockCloud } = mockLib;
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 被验的源码根目录：默认当前仓库；--root=<dir> 指向别的目录（判别力自证用）。
// ⚠️ mock 桩始终用**本仓库**这一份（它是测试资产，不是被验对象）。
const TARGET_ROOT = (() => {
  const arg = process.argv.find((a) => a.startsWith('--root='));
  return arg ? path.resolve(arg.slice('--root='.length)) : REPO;
})();

const OWNER = 'openid-owner-A';
const OTHER = 'openid-other-B';
const BUILTINS = new Set(Module.builtinModules);

/* ------------------------------------------------------------------ *
 * 输出（把被测云函数的 console 静音，结论行才看得清）
 * ------------------------------------------------------------------ */
const realLog = console.log.bind(console);
const out = (...a) => realLog(...a);
console.log = () => {};
console.warn = () => {};
console.error = () => {};

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond === true) { pass += 1; return true; }
  failures.push(name);
  out(`  ✗ ${name}${detail === undefined ? '' : ' —— ' + detail}`);
  return false;
}
const json = (v) => { try { return JSON.stringify(v); } catch { return String(v); } };

/* ------------------------------------------------------------------ *
 * 加载被测云函数
 * ------------------------------------------------------------------ */
function fnFile(name) {
  return path.join(TARGET_ROOT, 'cloudfunctions', name, 'index.js');
}
function srcOf(name) {
  return fs.readFileSync(fnFile(name), 'utf8');
}
/** 去注释：注释里写「已有限制」不能算数 —— 判据不能把注释当事实 */
function stripComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}
function loadFn(name, cloud) {
  const file = fnFile(name);
  const realRequire = createRequire(file);
  const fakeRequire = (id) => {
    if (id === 'wx-server-sdk') return cloud;
    if (typeof id === 'string' && (id.startsWith('.') || path.isAbsolute(id) || BUILTINS.has(id) || id.startsWith('node:'))) {
      return realRequire(id);
    }
    throw new Error('mock-unexpected-dependency: ' + id);
  };
  const mod = { exports: {} };
  vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {${fs.readFileSync(file, 'utf8')}\n})`,
    { filename: file }
  )(mod.exports, fakeRequire, mod, file, path.dirname(file));
  return mod.exports.main;
}
function boot(name, config = {}) {
  const cloud = createMockCloud({
    context: Object.assign({ OPENID: OWNER, APPID: 'wx-mock-appid', UNIONID: '', ENV: 'mock-env' }, config.context || {}),
    seed: config.seed || {},
    functionOverrides: config.functionOverrides || {}
  });
  return { cloud, main: loadFn(name, cloud) };
}
async function capture(fn) {
  try {
    return { threw: false, value: await fn() };
  } catch (err) {
    return { threw: true, err };
  }
}
const errMsg = (r) => (r && r.err ? String(r.err.message || r.err.errMsg || r.err) : '');

/* ================================================================== *
 * 1. confirmItem：events / todos 长度上限 + 批量写
 * ================================================================== */
async function caseConfirmItemLimits() {
  out('\n[1] confirmItem 入参上限与批量写');
  const events = Array.from({ length: 200 }, (_, i) => ({
    title: '会议' + i,
    startTime: '2026-11-01 10:00',
    location: 'L'.repeat(500),
    source: 'S'.repeat(300),
    url: 'https://example.com/' + 'u'.repeat(900)
  }));
  const todos = Array.from({ length: 200 }, (_, i) => ({ title: '待办' + i, source: 'S'.repeat(300) }));

  const { cloud, main } = boot('confirmItem', { seed: { events: [], todos: [], items: [], users: [] } });
  const r = await capture(() => main({ events, todos }));
  ok('传 200 条 events / todos 不抛错', !r.threw, errMsg(r));

  const evDocs = cloud.__docs('events');
  const tdDocs = cloud.__docs('todos');
  ok('events 单次最多落 20 条（有长度上限）', evDocs.length === 20, `实际落库 ${evDocs.length} 条`);
  ok('todos 单次最多落 20 条（有长度上限）', tdDocs.length === 20, `实际落库 ${tdDocs.length} 条`);

  // 批量写：一次 add 调用带多行，而不是每行一次调用
  const addCalls = cloud.__called('db.add');
  const eventAdds = addCalls.filter((c) => c.collection === 'events');
  const todoAdds = addCalls.filter((c) => c.collection === 'todos');
  ok('events 用批量写（一次调用带多行）',
    eventAdds.length === 1 && Array.isArray(eventAdds[0].rows) && eventAdds[0].rows.length === 20,
    `events 的 add 调用 ${eventAdds.length} 次`);
  ok('todos 用批量写（一次调用带多行）',
    todoAdds.length === 1 && Array.isArray(todoAdds[0].rows) && todoAdds[0].rows.length === 20,
    `todos 的 add 调用 ${todoAdds.length} 次`);
  ok('总写库调用次数远小于条数（不再逐条串行）', addCalls.length <= 2, `add 调用 ${addCalls.length} 次`);

  // location / source / url 也要有长度上限（原先只有 title / summary 有）
  ok('location 有长度上限', typeof evDocs[0].location === 'string' && evDocs[0].location.length <= 100,
    `length=${evDocs[0] && evDocs[0].location && evDocs[0].location.length}`);
  ok('event.source 有长度上限', typeof evDocs[0].source === 'string' && evDocs[0].source.length <= 50,
    `length=${evDocs[0] && evDocs[0].source && evDocs[0].source.length}`);
  ok('todo.source 有长度上限', typeof tdDocs[0].source === 'string' && tdDocs[0].source.length <= 50,
    `length=${tdDocs[0] && tdDocs[0].source && tdDocs[0].source.length}`);

  // 静态层：上限常量与 slice 必须真的在代码里（行为层已覆盖，这里防「换写法绕过」）
  const code = stripComments(srcOf('confirmItem'));
  ok('静态：confirmItem 声明了 events / todos 的长度上限常量',
    /MAX_EVENTS\s*=/.test(code) && /MAX_TODOS\s*=/.test(code), '未找到 MAX_EVENTS / MAX_TODOS');
  ok('静态：confirmItem 真的按上限截断了 events 与 todos',
    /slice\(0,\s*MAX_EVENTS\)/.test(code) && /slice\(0,\s*MAX_TODOS\)/.test(code),
    '未找到 slice(0, MAX_EVENTS) / slice(0, MAX_TODOS)');
  ok('静态：events / todos 的写入是「数组变量」批量写（data: {...} 字面量 = 逐条串行）',
    /collection\('events'\)\.add\(\{\s*data:\s*[A-Za-z_$]/.test(code) &&
    /collection\('todos'\)\.add\(\{\s*data:\s*[A-Za-z_$]/.test(code),
    'add 的 data 仍是内联对象');
}

/* ================================================================== *
 * 2. confirmItem：收藏配额区分订阅档
 * ================================================================== */
async function caseConfirmItemQuota() {
  out('\n[2] confirmItem 收藏配额区分订阅档');
  const seedItems = Array.from({ length: 50 }, (_, i) => ({ _id: 'i' + i, openid: OWNER, title: 't' + i }));
  const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  // 免费档：满 50 条仍然拒绝
  const free = boot('confirmItem', { seed: { events: [], todos: [], items: seedItems, users: [] } });
  const r1 = await capture(() => free.main({ collection: { title: '新收藏', summary: '摘要' } }));
  ok('免费档满 50 条仍然被拒', r1.threw && /quota exceeded/.test(errMsg(r1)), errMsg(r1) || '没有抛错');
  ok('被拒时一条都不写', free.cloud.__docs('items').length === 50, `items=${free.cloud.__docs('items').length}`);

  // 订阅档：不限次（与 getUsage 的 collectionQuota = -1 同口径）
  const sub = boot('confirmItem', {
    seed: {
      events: [], todos: [], items: seedItems,
      users: [{ _id: 'u1', openid: OWNER, subscribed: true, expiredAt: future }]
    }
  });
  const r2 = await capture(() => sub.main({ collection: { title: '新收藏', summary: '摘要' } }));
  ok('订阅档收藏不限次（不再卡在 50 条）', !r2.threw, errMsg(r2));
  ok('订阅档的收藏确实写进去了', sub.cloud.__docs('items').length === 51, `items=${sub.cloud.__docs('items').length}`);

  // 过期订阅 = 免费档（不能靠过期身份白嫖无限额度）
  const expired = boot('confirmItem', {
    seed: {
      events: [], todos: [], items: seedItems,
      users: [{ _id: 'u1', openid: OWNER, subscribed: true, expiredAt: new Date(Date.now() - 1000).toISOString() }]
    }
  });
  const r3 = await capture(() => expired.main({ collection: { title: '新收藏', summary: '摘要' } }));
  ok('订阅已过期 ⇒ 仍按免费档限额', r3.threw && /quota exceeded/.test(errMsg(r3)), errMsg(r3) || '没有抛错');

  // 静态层：配额判定必须与订阅态挂钩
  const code = stripComments(srcOf('confirmItem'));
  ok('静态：confirmItem 的配额判定挂在订阅态上（代码里出现订阅判定）',
    /isSubscribed|subscriber|subscribe/i.test(code) && /FREE_COLLECTION_QUOTA/.test(code),
    '未找到订阅态与配额的关联');
}

/* ================================================================== *
 * 3. 管理类云函数的可信调用校验
 * ================================================================== */
const ADMIN_FNS = [
  { name: 'purgeRefundAttempts', seed: { refund_attempts: [] } },
  { name: 'reconcileEntitlementRollbacks', seed: { orders: [], users: [] } }
];

async function caseAdminGuard() {
  out('\n[3] 管理类云函数的可信调用校验');
  for (const fn of ADMIN_FNS) {
    // ① 客户端来源（SOURCE = wx_client）必须拒绝
    const client = boot(fn.name, { context: { OPENID: OWNER, SOURCE: 'wx_client' }, seed: fn.seed });
    const r1 = await capture(() => client.main({}));
    ok(`${fn.name} 拒绝 wx_client 来源的调用`, r1.threw, '没有抛错（客户端可以直接驱动它）');

    // ② 带终端用户身份的调用必须拒绝
    const withOpenid = boot(fn.name, { context: { OPENID: OWNER }, seed: fn.seed });
    const r2 = await capture(() => withOpenid.main({}));
    ok(`${fn.name} 拒绝带终端用户 OPENID 的调用`, r2.threw, '没有抛错');

    // ③ 定时器 / 内部调用（无终端用户身份、无客户端来源）必须放行
    const timer = boot(fn.name, { context: { OPENID: '' }, seed: fn.seed });
    const r3 = await capture(() => timer.main({}));
    ok(`${fn.name} 放行定时器 / 内部调用`, !r3.threw, errMsg(r3));

    // 静态层：准入判断必须在源码里，且读的是服务端上下文
    const code = stripComments(srcOf(fn.name));
    ok(`静态：${fn.name} 入口读服务端上下文并含 wx_client 拒绝判断`,
      /getWXContext/.test(code) && /wx_client/.test(code), '未找到 getWXContext / wx_client 判断');
    ok(`静态：${fn.name} 入口含「带 OPENID 的调用」拒绝判断`,
      /OPENID/.test(code), '未找到 OPENID 判断');
  }
}

/* ================================================================== *
 * 4. createOrder：幂等键
 * ================================================================== */
const PAY_WECHAT_STUB = (data) => ({
  ok: true,
  channel: 'wechat',
  orderId: data.orderId,
  payment: { timeStamp: '1', nonceStr: 'n', package: 'prepay_id=x', signType: 'RSA', paySign: 'sig' }
});

async function caseCreateOrderIdempotency() {
  out('\n[4] createOrder 幂等键');
  // ① 客户端给了 requestId：重复请求必须落回同一笔订单
  const a = boot('createOrder', { seed: { orders: [], users: [] }, functionOverrides: { 'pay-wechat': PAY_WECHAT_STUB } });
  const r1 = await capture(() => a.main({ planId: 'monthly', channel: 'wechat', requestId: 'idem-key-000001' }));
  const r2 = await capture(() => a.main({ planId: 'monthly', channel: 'wechat', requestId: 'idem-key-000001' }));
  ok('重复请求（同一 requestId）不抛错', !r1.threw && !r2.threw, errMsg(r1) || errMsg(r2));
  ok('重复请求返回**同一笔**订单（orderId 相同）',
    !r1.threw && !r2.threw && r1.value.orderId === r2.value.orderId,
    `${r1.value && r1.value.orderId} vs ${r2.value && r2.value.orderId}`);
  ok('重复请求只建一笔订单（不多扣一次钱）', a.cloud.__docs('orders').length === 1,
    `orders=${a.cloud.__docs('orders').length}`);
  ok('第二次调用被标记为幂等命中', !r2.threw && r2.value.idempotent === true, json(r2.value));
  ok('幂等命中时返回的还是同一份支付参数',
    !r2.threw && r2.value.payment && r2.value.payment.wechatPay && r2.value.payment.wechatPay.paySign === 'sig',
    json(r2.value && r2.value.payment));

  // ② 没给 requestId：同一人 + 同方案 + 同通道 + 同一天 ⇒ 也只能建一笔
  const b = boot('createOrder', { seed: { orders: [], users: [] }, functionOverrides: { 'pay-wechat': PAY_WECHAT_STUB } });
  const s1 = await capture(() => b.main({ planId: 'monthly', channel: 'wechat' }));
  const s2 = await capture(() => b.main({ planId: 'monthly', channel: 'wechat' }));
  ok('未带 requestId 的同日重复请求也只建一笔订单', b.cloud.__docs('orders').length === 1,
    `orders=${b.cloud.__docs('orders').length}`);
  ok('未带 requestId 的同日重复请求返回同一 orderId',
    !s1.threw && !s2.threw && s1.value.orderId === s2.value.orderId,
    `${s1.value && s1.value.orderId} vs ${s2.value && s2.value.orderId}`);

  // ③ 不同 requestId ⇒ 两笔订单（幂等不能把正常的新购买也合并掉）
  const c = boot('createOrder', { seed: { orders: [], users: [] }, functionOverrides: { 'pay-wechat': PAY_WECHAT_STUB } });
  await capture(() => c.main({ planId: 'monthly', channel: 'wechat', requestId: 'idem-key-000002' }));
  await capture(() => c.main({ planId: 'monthly', channel: 'wechat', requestId: 'idem-key-000003' }));
  ok('不同 requestId 建两笔订单（幂等不误伤正常购买）', c.cloud.__docs('orders').length === 2,
    `orders=${c.cloud.__docs('orders').length}`);

  // 静态层：幂等键必须落库 + 必须有查重
  const code = stripComments(srcOf('createOrder'));
  ok('静态：createOrder 引入幂等键字段', /idempotencyKey/.test(code), '未找到 idempotencyKey');
  ok('静态：createOrder 有按幂等键查重的查询',
    /where\(\{[^}]*idempotencyKey[^}]*\}\)/.test(code), '未找到按 idempotencyKey 的 where 查询');
  ok('静态：createOrder 接受客户端的 requestId / clientToken',
    /requestId/.test(code) && /clientToken/.test(code), '未找到 requestId / clientToken');
}

/* ================================================================== *
 * 5. createOrder：付款身份与已认证调用方绑定
 * ================================================================== */
const PAY_ALIPAY_STUB = (data) => ({ ok: true, channel: 'alipay', orderId: data.orderId, tradeNo: 'TN-1' });
const BUYER_A = '2088123456789012';   // 2088 + 12 位数字
const BUYER_B = '2088999999999999';

async function caseCreateOrderIdentityBinding() {
  out('\n[5] createOrder 付款身份与调用方绑定');
  const overrides = { 'pay-alipay': PAY_ALIPAY_STUB };

  // ① 身份已被别的 openid 用过 ⇒ 拒绝
  const a = boot('createOrder', {
    seed: { orders: [{ _id: 'o1', openid: OTHER, buyerId: BUYER_A, planId: 'monthly', status: 'created' }], users: [] },
    functionOverrides: overrides
  });
  const r1 = await capture(() => a.main({ planId: 'monthly', channel: 'alipay', buyerId: BUYER_A }));
  ok('付款身份已属于别的账号 ⇒ 拒绝下单', r1.threw, '没有抛错');
  ok('被拒时不产生新订单', a.cloud.__docs('orders').length === 1, `orders=${a.cloud.__docs('orders').length}`);

  // ② 调用方档案已绑了另一个身份 ⇒ 拒绝（不能换绑）
  const b = boot('createOrder', {
    seed: { orders: [], users: [{ _id: 'u1', openid: OWNER, alipayBuyerId: BUYER_B }] },
    functionOverrides: overrides
  });
  const r2 = await capture(() => b.main({ planId: 'monthly', channel: 'alipay', buyerId: BUYER_A }));
  ok('与账号已绑定的支付身份不一致 ⇒ 拒绝下单', r2.threw, '没有抛错');

  // ③ 首次使用 ⇒ 放行并把身份绑定到账号档案
  const c = boot('createOrder', {
    seed: { orders: [], users: [{ _id: 'u1', openid: OWNER }] },
    functionOverrides: overrides
  });
  const r3 = await capture(() => c.main({ planId: 'monthly', channel: 'alipay', buyerId: BUYER_A }));
  ok('首次绑定放行', !r3.threw, errMsg(r3));
  ok('首次绑定把支付身份写进账号档案',
    c.cloud.__docs('users').length === 1 && c.cloud.__docs('users')[0].alipayBuyerId === BUYER_A,
    json(c.cloud.__docs('users')));

  // ④ 已绑定且一致 ⇒ 放行
  const d = boot('createOrder', {
    seed: { orders: [], users: [{ _id: 'u1', openid: OWNER, alipayBuyerId: BUYER_A }] },
    functionOverrides: overrides
  });
  const r4 = await capture(() => d.main({ planId: 'monthly', channel: 'alipay', buyerId: BUYER_A }));
  ok('已绑定且一致 ⇒ 放行', !r4.threw, errMsg(r4));

  // 静态层：绑定必须落到 users 档案上
  const code = stripComments(srcOf('createOrder'));
  ok('静态：createOrder 写 users 档案（身份绑定落库）',
    /collection\('users'\)[\s\S]{0,400}?update\(/.test(code), '未找到 users 档案的绑定写入');
}

/* ================================================================== *
 * 6. login：确定性 _id（并发首登只建一条档案）
 * ================================================================== */
async function caseLoginDeterministicId() {
  out('\n[6] login 确定性主键');
  const a = boot('login', { seed: { users: [] } });
  const r1 = await capture(() => a.main({}));
  ok('首次登录不抛错', !r1.threw, errMsg(r1));
  const id = r1.value && r1.value._id;
  const hashForm = 'user_' + crypto.createHash('sha256').update(OWNER).digest('hex').slice(0, 32);
  ok('_id 是 openid 的确定性派生（含 openid 或其稳定哈希）',
    typeof id === 'string' && (id === hashForm || id.includes(OWNER)), `实际 _id=${id}`);

  // 同一 openid ⇒ 同一个 _id（再登一次拿到同一条）
  const again = await capture(() => a.main({}));
  ok('同一 openid 再次登录拿到同一个 _id', again.value && again.value._id === id,
    `${id} vs ${again.value && again.value._id}`);

  // 不同 openid ⇒ 不同 _id
  const b = boot('login', { context: { OPENID: OTHER }, seed: { users: [] } });
  const rb = await capture(() => b.main({}));
  ok('不同 openid 拿到不同 _id', rb.value && rb.value._id !== id, `${id} vs ${rb.value && rb.value._id}`);

  // 并发首登 ⇒ 只建一条档案
  const c = boot('login', { seed: { users: [] } });
  const [x, y] = await Promise.all([capture(() => c.main({})), capture(() => c.main({}))]);
  ok('并发首登只建一条 users 档案', c.cloud.__docs('users').length === 1,
    `users=${c.cloud.__docs('users').length}`);
  ok('并发首登两次拿到同一个 _id', !x.threw && !y.threw && x.value._id === y.value._id,
    `${x.value && x.value._id} vs ${y.value && y.value._id}`);

  // 静态层：主键必须是 openid 的纯函数（哈希 / 拼接），不能是随机 id
  const code = stripComments(srcOf('login'));
  ok('静态：login 的主键由 openid 派生（哈希或拼接）',
    /createHash\(/.test(code) || /\$\{OPENID\}/.test(code) || /OPENID\s*\+/.test(code),
    '未找到由 openid 派生的主键');
}

/* ================================================================== *
 * 7. getUsage：失败路径带降级标记
 * ================================================================== */
async function caseGetUsageDegraded() {
  out('\n[7] getUsage 失败降级标记');
  // 只 seed users：usage / items 集合不存在 ⇒ 查询抛错 ⇒ 走 catch 分支
  const a = boot('getUsage', { seed: { users: [{ _id: 'u1', openid: OWNER, subscribed: false, expiredAt: null }] } });
  const r = await capture(() => a.main({}));
  ok('DB 查询失败时不抛错（页面不白屏）', !r.threw, errMsg(r));
  ok('失败路径带降级标记 degraded:true', !r.threw && r.value && r.value.degraded === true, json(r.value));
  // 2026-12-08（P1-5）：裸业务体的失败**必须带 code**。
  //   前端解包器（src/services/cloud.ts:761-768）只认 code：缺 code 的失败体会被
  //   原样当成成功 ⇒ 页面把 DB 故障渲染成「本月 0/20」，与「一次没用」无法区分。
  ok('失败路径带 code:-1（前端据此判失败，不再当成功）',
    !r.threw && r.value && r.value.code === -1, json(r.value));
  ok('失败路径仍保留免费额度兜底（在 data 里，供审计/直连读者）',
    !r.threw && r.value && r.value.data && r.value.data.voiceQuota === 20 && r.value.data.collectionQuota === 50,
    json(r.value));

  // 成功路径保持原形（不新增字段，不破坏既有调用方）
  const b = boot('getUsage', {
    seed: {
      users: [{ _id: 'u1', openid: OWNER, subscribed: false, expiredAt: null }],
      usage: [],
      items: []
    }
  });
  const s = await capture(() => b.main({}));
  ok('成功路径不抛错', !s.threw, errMsg(s));
  ok('成功路径保持原形（不带 degraded / ok 字段）',
    !s.threw && s.value && s.value.degraded === undefined && s.value.ok === undefined, json(s.value));
  ok('成功路径照常返回用量数据', !s.threw && s.value && s.value.voiceUsed === 0 && s.value.collectionCount === 0,
    json(s.value));

  // 静态层：失败分支必须带明确标记
  const code = stripComments(srcOf('getUsage'));
  ok('静态：getUsage 的失败分支带降级标记字段', /degraded/.test(code), '未找到 degraded 标记');
  ok('静态：失败分支返回带 code:-1 的失败体（不是裸业务体）',
    /return \{ code: -1, message: 'getUsage failed'/.test(code), '未找到 code:-1 失败体');
}

/* ================================================================== *
 * 跑一遍
 * ================================================================== */
await caseConfirmItemLimits();
await caseConfirmItemQuota();
await caseAdminGuard();
await caseCreateOrderIdempotency();
await caseCreateOrderIdentityBinding();
await caseLoginDeterministicId();
await caseGetUsageDegraded();

out(`\nPASS ${pass} / FAIL ${failures.length}`);
if (failures.length) {
  out('失败项：\n  - ' + failures.join('\n  - '));
  process.exit(1);
}
out('云函数加固门禁：全绿');
