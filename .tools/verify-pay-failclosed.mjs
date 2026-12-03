#!/usr/bin/env node
/**
 * verify-pay-failclosed —— 支付链路 fail-closed 门禁（2026-11-29 两个 P1）
 *
 * ## 守的是什么
 *
 * **P1-① pay-callback 微信分支 fail-open**（cloudfunctions/pay-callback/index.js）
 *
 *   改前两处判据都是「缺省即放行」：
 *     · `if (sig.present && !sig.valid)` —— 事件不带 Wechatpay 签名头（present=false）就直接放行；
 *     · `if (event.resultCode && event.resultCode !== 'SUCCESS')` —— 省略 resultCode 就跳过检查。
 *   而 pay-callback **必须**挂 HTTP 触发器（支付宝/抖音的异步通知经由它进来），
 *   控制台的 HTTP 触发器把 JSON body 合并进 event 顶层 ⇒ 构造
 *     {"payment":{"paySign":"x"},"outTradeNo":"ord_xxx","totalFee":690}
 *   就能命中微信分支 ⇒ resolveWechatAmountFen 直接采信 event.totalFee
 *   ⇒ 订单置 paid + 发放订阅（0 元订阅）。
 *   对照：支付宝（缺公钥 → 400）、抖音（缺公钥 → 400）都是 fail-closed，**只有微信是 fail-open**。
 *
 * **P1-② auth-alipay / auth-douyin 错误分支回传上游原始响应**
 *   改前 `return { ok:false, error:'...', raw: res }` —— 上游响应体里带
 *   access_token / refresh_token / session_key（见两个文件的接口契约注释），
 *   一旦上游「有 token 但缺 user_id」，这些 token 就被**原样下发到小程序端**。
 *   顺带：auth-alipay 改前 `console.log('[auth-alipay] ✅ buyerId=' + buyerId)` 明文打印 2088 账号。
 *
 * ## 本门禁钉住的不变量（每条都有对应变异用例证明「改坏就红」）
 *
 *   ① 微信分支不存在「present 为假就放行」的路径（源码里不再有 present 这个短路形状）；
 *   ② 平台投递判定是**单一布尔**（`if (!sig.ok)` ⇒ 拒绝），没有「判据不过也放行」的分支；
 *   ③ `resultCode` 的判定是**严格相等 'SUCCESS'**（缺省即拒，不入账）；
 *   ④ 来源必须**非空且可信**（source='' 的 HTTP 触发器上下文一律拒绝）；
 *   ⑤ HTTP 触发器信封字段（body/headers/httpMethod/…）⇒ 判定为非原生投递，拒绝；
 *   ⑥ auth-alipay / auth-douyin 的**任何返回路径**都不含 `raw` 字段；
 *   ⑦ 两个 auth 云函数的源码里**不出现** access_token / refresh_token / session_key 的透传赋值；
 *   ⑧ buyerId / openid 的日志一律走脱敏函数（不是裸拼）。
 *
 * ## 为什么一半是行为断言
 *
 * 微信分支的关键事实是「**这条通知到底有没有被放行到写库那一步**」——
 * 只看源码形状（`if (!sig.ok)`）不足以证明，因为同一个形状可以被别处的分支绕开。
 * 所以本门禁用**内存桩**（替掉 wx-server-sdk 与数据库）真的把云函数跑一遍：
 *   · 正常形态的原生回调（resultCode=SUCCESS、无 HTTP 信封、SOURCE=wx_paycallback）⇒ **必须被接受**；
 *   · HTTP 触发器构造的伪造通知 ⇒ **必须被拒绝且订单不置 paid**；
 *   · 缺 resultCode 的原生形态回调 ⇒ **不得入账**。
 * 桩只在进程内替身，不连真云、不发网络请求。
 *
 * ## 用法
 *
 *   node .tools/verify-pay-failclosed.mjs                  # 查仓库里的当前版本
 *   node .tools/verify-pay-failclosed.mjs --base <dir>      # 查另一份源码树（判别力自证用）
 *
 *   判别力自证（改动前版本必须 FAIL）：
 *     git show HEAD:cloudfunctions/pay-callback/index.js  > <base>/cloudfunctions/pay-callback/index.js
 *     git show HEAD:cloudfunctions/auth-alipay/index.js    > <base>/cloudfunctions/auth-alipay/index.js
 *     git show HEAD:cloudfunctions/auth-douyin/index.js    > <base>/cloudfunctions/auth-douyin/index.js
 *     node .tools/verify-pay-failclosed.mjs --base <base>
 *
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */

import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require_ = createRequire(import.meta.url);

function argOf(flag, dflt = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const BASE = path.resolve(argOf('--base', ROOT));

const PAY_FILE = path.join(BASE, 'cloudfunctions', 'pay-callback', 'index.js');
const ALIPAY_FILE = path.join(BASE, 'cloudfunctions', 'auth-alipay', 'index.js');
const DOUYIN_FILE = path.join(BASE, 'cloudfunctions', 'auth-douyin', 'index.js');

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond === true) {
    pass += 1;
    console.log('  PASS ' + name);
  } else {
    const d = detail == null ? '' : String(detail);
    failures.push(name + (d ? ' —— ' + d : ''));
    console.log('  FAIL ' + name + (d ? '  ::  ' + d : ''));
  }
}
function section(title) {
  console.log('\n' + title);
}

/* ------------------------------------------------------------------ *
 * 源码处理：把注释 / 字符串按等长掩码掉
 *   · 注释里的示例字面量不算「代码里有没有某串」（否则会被注释里的示例误判）；
 *   · 字符串字面量里的 token 名字不算「透传赋值」（真正的透传是代码里的标识符/键）。
 * 两个掩码长度与原文一致，同一套字符区间可以同时切到原文与掩码上。
 * ------------------------------------------------------------------ */
function maskComments(src) {
  const out = src.split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k += 1) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) break;
        j += 1;
      }
      i = Math.min(j + 1, src.length);
      continue;
    }
    i += 1;
  }
  return out.join('');
}

function maskStrings(src) {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) break;
        j += 1;
      }
      const stop = Math.min(j, src.length);
      for (let k = i + 1; k < stop; k += 1) {
        if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
      }
      i = stop + 1;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/** 切出某个函数的**函数体**（大括号内）字符区间 */
function bodyRange(masked, marker) {
  const mi = masked.indexOf(marker);
  if (mi < 0) return null;
  let i = mi + marker.length;
  let depth = 0;
  for (; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === '(' || c === '[') depth += 1;
    else if (c === ')' || c === ']') {
      if (depth === 0) break;
      depth -= 1;
      if (depth === 0) { i += 1; break; }
    }
  }
  for (; i < masked.length; i += 1) {
    if (masked[i] === '{') {
      let d = 0;
      for (let j = i; j < masked.length; j += 1) {
        if (masked[j] === '{') d += 1;
        else if (masked[j] === '}') {
          d -= 1;
          if (d === 0) return { start: i + 1, end: j };
        }
      }
      return null;
    }
    if (masked[i] === ';') return null;
  }
  return null;
}

function readSource(file) {
  if (!fs.existsSync(file)) return null;
  const src = fs.readFileSync(file, 'utf8');
  return {
    path: file,
    src,
    noComment: maskComments(src),
    code: maskStrings(maskComments(src))
  };
}

/* ------------------------------------------------------------------ *
 * 0. 扫描器自检（防「一条都没匹配到」的假绿）
 * ------------------------------------------------------------------ */
section('0. 扫描器自检');
{
  const sample = [
    'const a = 1; // access_token 在注释里',
    'const b = "session_key";',
    'const c = { raw: res };'
  ].join('\n');
  const code = maskStrings(maskComments(sample));
  ok('注释里的 token 名字不算代码', !/access_token/.test(code));
  ok('字符串字面量里的 token 名字不算代码', !/session_key/.test(code));
  ok('代码里的 raw 键能被认出来', /\braw\s*:/.test(code));
  const r = bodyRange(maskComments('exports.main = async (event) => { return { a: 1 }; };'), 'exports.main');
  ok('能切出 exports.main 的函数体', !!r);
}

const pay = readSource(PAY_FILE);
const alipay = readSource(ALIPAY_FILE);
const douyin = readSource(DOUYIN_FILE);

if (!pay || !alipay || !douyin) {
  console.error('FAIL 源码缺失：' + [PAY_FILE, ALIPAY_FILE, DOUYIN_FILE].filter((f) => !fs.existsSync(f)).join(', '));
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * 1. pay-callback 微信分支：静态形状
 * ------------------------------------------------------------------ */
section('1. pay-callback 微信分支（静态形状）');
{
  const CODE = pay.code;       // 注释 + 字符串都掩掉：只剩标识符/关键字
  const NOC = pay.noComment;   // 只掩注释：字符串字面量保留（判据里要认字面量）
  const SRC = pay.src;

  // ① 不再有「present 为假就放行」的短路形状
  ok('源码里不再有 present 这个字段（改前是 `sig.present && !sig.valid`）',
    !/\bpresent\b/.test(CODE),
    '残留：' + (CODE.match(/.{0,40}\bpresent\b.{0,40}/) || [''])[0]);
  ok('没有「sig.present &&」这种短路放行形状',
    !/sig\.present\s*&&/.test(CODE) && !/\.present\s*&&/.test(CODE));

  // ② 平台投递判定是单一布尔：先判 !ok 就拒绝
  ok('微信分支先判 `!sig.ok` 再拒绝（单一布尔判据）',
    /if\s*\(\s*!\s*sig\.ok\s*\)/.test(CODE),
    '必须有一处「判据不过 ⇒ 拒绝」');
  ok('判据不过时返回 code:-1（失败）而不是继续入账',
    /if\s*\(\s*!\s*sig\.ok\s*\)\s*\{[^}]*code\s*:\s*-1/.test(CODE),
    '拒绝分支必须显式失败');
  const wechatBlock = (() => {
    const a = NOC.indexOf('async function handleWeChat');
    const b = NOC.indexOf('function assertWechatPlatformInvocation');
    return a >= 0 && b > a ? NOC.slice(a, b) : '';
  })();
  ok('能切出微信分支的源码块（扫描器没失效）', wechatBlock.length > 0);
  ok('微信分支里不再出现 `sig.present`',
    wechatBlock.length > 0 && !/sig\.present/.test(wechatBlock));

  // ③ resultCode 严格相等 SUCCESS（缺省即拒）
  ok("resultCode 的判定是严格相等 'SUCCESS'",
    /event\.resultCode\s*!==\s*'SUCCESS'/.test(NOC),
    "必须写成 `event.resultCode !== 'SUCCESS'`");
  ok("resultCode 没有「缺省即跳过」的宽松判定（不得出现 event.resultCode &&）",
    !/event\.resultCode\s*&&/.test(NOC),
    '残留：' + (NOC.match(/event\.resultCode.{0,40}/) || [''])[0]);
  ok('微信分支里 resultCode 判定的返回值带 ignored（不入账）',
    /resultCode\s*!==\s*'SUCCESS'[\s\S]{0,400}?ignored/.test(NOC));

  // ④ 来源必须非空且可信（HTTP 触发器是 source=''、OPENID=''）
  ok('来源必须非空（source 为空一律拒绝）',
    /if\s*\(\s*!\s*parts\.length\s*\)/.test(CODE),
    '必须显式拒绝「无来源特征」的调用');
  ok("来源白名单含官方取值 'wx_paycallback'（微信支付回调）",
    /wx_paycallback/.test(NOC),
    '原生 cloudPay 回调的 SOURCE 在官方枚举里是 wx_paycallback');
  ok('来源白名单可由环境变量追加（线上实测值不用改代码发版）',
    /PAY_WX_TRUSTED_SOURCES/.test(NOC));

  // ⑤ HTTP 触发器信封字段 ⇒ 判为非原生投递
  ok('定义了 HTTP 触发器信封字段清单',
    /HTTP_TRIGGER_ENVELOPE_KEYS/.test(CODE));
  ok('信封字段清单里含 body / headers / httpMethod',
    /['"]body['"]/.test(NOC) && /['"]headers['"]/.test(NOC) && /['"]httpMethod['"]/.test(NOC));
  ok('信封检查真的被调用（hasHttpTriggerEnvelope）',
    /hasHttpTriggerEnvelope\s*\(/.test(CODE));

  // ⑥ 验签失败必须拒绝（公钥没配也拒）
  ok('未配置平台公钥时按「签名无效」拒绝（fail-closed）',
    /platform-key-not-configured/.test(NOC) && /signature invalid/.test(NOC));
}

/* ------------------------------------------------------------------ *
 * 2. pay-callback 微信分支：行为（内存桩，真的跑一遍）
 * ------------------------------------------------------------------ */
section('2. pay-callback 微信分支（行为：内存桩跑真代码）');

const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const state = { orders: [], users: [], updates: [] };
const wxCtx = { SOURCE: 'wx_paycallback', OPENID: '' };

const dbStub = (() => {
  const matches = (doc, q) =>
    Object.keys(q).every((k) => {
      const want = q[k];
      if (want && want.__op === 'exists') {
        return want.value
          ? Object.prototype.hasOwnProperty.call(doc, k)
          : !Object.prototype.hasOwnProperty.call(doc, k);
      }
      if (want && want.__op === 'in') return want.values.includes(doc[k]);
      return doc[k] === want;
    });
  const api = (name, query) => {
    let lim = null;
    const q = {
      limit(n) { lim = n; return q; },
      async get() {
        let out = state[name].filter((d) => matches(d, query));
        if (lim !== null) out = out.slice(0, lim);
        return { data: clone(out) };
      },
      async update({ data }) {
        let n = 0;
        for (const row of state[name]) {
          if (matches(row, query)) {
            Object.assign(row, clone(data));
            state.updates.push({ name, data: clone(data) });
            n += 1;
          }
        }
        return { stats: { updated: n } };
      }
    };
    return q;
  };
  return {
    command: {
      exists: (value) => ({ __op: 'exists', value }),
      in: (values) => ({ __op: 'in', values })
    },
    collection(name) {
      return {
        where(query) { return api(name, query); },
        doc(id) {
          return {
            async update({ data }) {
              const row = state[name].find((d) => d._id === id);
              if (row) {
                Object.assign(row, clone(data));
                state.updates.push({ name, data: clone(data) });
              }
              return { stats: { updated: row ? 1 : 0 } };
            }
          };
        }
      };
    }
  };
})();

const wxStub = {
  DYNAMIC_CURRENT_ENV: 'test',
  init() {},
  database: () => dbStub,
  getWXContext: () => ({ ...wxCtx }),
  cloudPay: {
    queryOrder: async () => ({ returnCode: 'SUCCESS', trade_state: 'SUCCESS', total_fee: 690 })
  }
};

const origLoad = Module._load;
Module._load = function (request) {
  if (request === 'wx-server-sdk') return wxStub;
  return origLoad.apply(this, arguments);
};
let payCallback = null;
try {
  payCallback = require_(PAY_FILE);
} catch (e) {
  console.error('FAIL 装不进 pay-callback 云函数（内存桩失败）：' + (e && e.message));
  process.exit(1);
}

function reset() {
  state.orders.length = 0;
  state.users.length = 0;
  state.updates.length = 0;
  wxCtx.SOURCE = 'wx_paycallback';
  wxCtx.OPENID = '';
}
function seedOrder(over) {
  state.orders.push({
    _id: 'order-doc-1',
    orderId: 'ORD-1',
    openid: 'buyer-openid',
    status: 'pending',
    channel: 'wechat',
    price: 690,
    months: 1,
    planId: 'earlybird_monthly',
    ...over
  });
}
function seedUser(over) {
  state.users.push({ _id: 'user-doc-1', openid: 'buyer-openid', subscribed: false, expiredAt: null, ...over });
}
const orderPaid = () => state.orders.length > 0 && state.orders[0].status === 'paid';
const entitlementGranted = () =>
  state.updates.some((u) => u.name === 'users' && u.data && u.data.subscribed === true);

/* --- 2.1 正常形态的原生 cloudPay 回调：**必须被接受**（不许被误伤） --- */  reset();
  seedOrder({ orderId: 'ORD-NATIVE' });
  seedUser();
  const native = await payCallback.main(
    {
      payment: { paySign: 'stub' },
      outTradeNo: 'ORD-NATIVE',
      transactionId: 'T-NATIVE',
      totalFee: 690,
      resultCode: 'SUCCESS',
      returnCode: 'SUCCESS'
    },
    {}
  );
  ok('正常形态的原生回调被接受（返回 paid=true）',
    !!native && native.code === 0 && !!native.data && native.data.paid === true,
    JSON.stringify(native));
  ok('正常形态的原生回调：订单置为 paid', orderPaid());
  ok('正常形态的原生回调：订阅权益已发放', entitlementGranted());

  /* --- 2.2 HTTP 触发器构造的伪造通知：**必须被拒绝**（P1-① 的核心） --- */
  reset();
  seedOrder({ orderId: 'ORD-FORGED' });
  seedUser();
  wxCtx.SOURCE = ''; // HTTP 触发器没有微信上下文：source=''、OPENID=''
  const forgedBody = JSON.stringify({
    payment: { paySign: 'x' },
    outTradeNo: 'ORD-FORGED',
    totalFee: 690,
    resultCode: 'SUCCESS'
  });
  const forged = await payCallback.main(
    {
      // 控制台的 HTTP 触发器把 JSON body 合并进 event 顶层，同时保留自己的信封
      payment: { paySign: 'x' },
      outTradeNo: 'ORD-FORGED',
      totalFee: 690,
      resultCode: 'SUCCESS',
      body: forgedBody,
      headers: { 'content-type': 'application/json' },
      httpMethod: 'POST',
      path: '/pay-callback',
      requestContext: { requestId: 'x' }
    },
    {}
  );
  ok('HTTP 触发器构造的伪造通知被拒绝（code=-1）',
    !!forged && forged.code === -1,
    JSON.stringify(forged));
  ok('伪造通知：订单未被置 paid', !orderPaid() && state.updates.length === 0);

  /* --- 2.3 source='' 且连信封都没有 ⇒ 仍然拒绝（来源不可信） --- */
  reset();
  seedOrder({ orderId: 'ORD-NOSOURCE' });
  seedUser();
  wxCtx.SOURCE = '';
  const noSource = await payCallback.main(
    { payment: { paySign: 'x' }, outTradeNo: 'ORD-NOSOURCE', totalFee: 690, resultCode: 'SUCCESS' },
    {}
  );
  ok('source=""（说不清是谁调的）⇒ 拒绝', !!noSource && noSource.code === -1, JSON.stringify(noSource));
  ok('source="" 的调用没有写库', !orderPaid() && state.updates.length === 0);

  /* --- 2.4 带 HTTP 信封但来源看起来可信 ⇒ 仍按「非原生投递」拒绝 --- */
  reset();
  seedOrder({ orderId: 'ORD-ENVELOPE' });
  seedUser();
  const enveloped = await payCallback.main(
    {
      payment: { paySign: 'x' },
      outTradeNo: 'ORD-ENVELOPE',
      totalFee: 690,
      resultCode: 'SUCCESS',
      body: '{}',
      headers: { 'content-type': 'application/json' },
      httpMethod: 'POST'
    },
    {}
  );
  ok('带 HTTP 触发器信封的回调按「非原生投递」拒绝',
    !!enveloped && enveloped.code === -1, JSON.stringify(enveloped));
  ok('带信封的回调没有写库', !orderPaid() && state.updates.length === 0);

  /* --- 2.5 缺 resultCode ⇒ 不入账（缺省即拒） --- */
  reset();
  seedOrder({ orderId: 'ORD-NORESULT' });
  seedUser();
  const noResult = await payCallback.main(
    { payment: { paySign: 'stub' }, outTradeNo: 'ORD-NORESULT', transactionId: 'T', totalFee: 690 },
    {}
  );
  ok('缺 resultCode 的回调不入账（订单未被置 paid）', !orderPaid() && state.updates.length === 0,
    JSON.stringify(noResult));

  /* --- 2.6 小程序客户端直调 ⇒ 拒绝 --- */
  reset();
  seedOrder({ orderId: 'ORD-CLIENT' });
  seedUser();
  wxCtx.SOURCE = 'wx_client';
  wxCtx.OPENID = 'buyer-openid';
  const client = await payCallback.main(
    { payment: { paySign: 'x' }, outTradeNo: 'ORD-CLIENT', totalFee: 690, resultCode: 'SUCCESS' },
    {}
  );
  ok('客户端直调被拒绝（code=-1）', !!client && client.code === -1, JSON.stringify(client));
  ok('客户端直调没有写库', !orderPaid() && state.updates.length === 0);

  /* --- 2.7 带签名头但没配平台公钥 ⇒ 拒绝（fail-closed） --- */
  reset();
  seedOrder({ orderId: 'ORD-SIGNED' });
  seedUser();
  const signed = await payCallback.main(
    {
      payment: { paySign: 'stub' },
      outTradeNo: 'ORD-SIGNED',
      transactionId: 'T',
      totalFee: 690,
      resultCode: 'SUCCESS',
      body: '{}',
      headers: {
        'Wechatpay-Signature': 'ZmFrZQ==',
        'Wechatpay-Timestamp': String(Math.floor(Date.now() / 1000)),
        'Wechatpay-Nonce': 'n1'
      }
    },
    {}
  );
  ok('带签名头但未配置平台公钥 ⇒ 拒绝（fail-closed）',
    !!signed && signed.code === -1 && /signature invalid/.test(String(signed.error)),
    JSON.stringify(signed));
  ok('签名校验失败的回调没有写库', !orderPaid() && state.updates.length === 0);

/* ------------------------------------------------------------------ *
 * 3. auth-alipay / auth-douyin：token 不下发 + 账号脱敏
 * ------------------------------------------------------------------ */
section('3. auth-alipay / auth-douyin（token 不下发 + 账号脱敏）');
{
  for (const [label, file] of [['auth-alipay', alipay], ['auth-douyin', douyin]]) {
    const mainRange = bodyRange(file.noComment, 'exports.main');
    ok(label + '：能切出 exports.main 的函数体', !!mainRange);
    const mainCode = mainRange ? file.code.slice(mainRange.start, mainRange.end) : '';

    // ⑥ 返回路径不含 raw
    ok(label + '：exports.main 的任何返回路径都不含 raw 字段',
      !/\braw\s*:/.test(mainCode),
      '残留：' + (mainCode.match(/.{0,60}\braw\s*:.{0,60}/) || [''])[0]);

    // ⑦ token 不透传
    const leaked = ['access_token', 'refresh_token', 'session_key'].filter((k) => new RegExp('\\b' + k + '\\b').test(mainCode));
    ok(label + '：exports.main 里不出现 access_token / refresh_token / session_key',
      leaked.length === 0,
      '残留：' + leaked.join(', '));
    const leakedAll = ['access_token', 'refresh_token', 'session_key'].filter((k) => new RegExp('\\b' + k + '\\b').test(file.code));
    ok(label + '：整个文件（去注释去字符串）里不出现 token 字段名',
      leakedAll.length === 0,
      '残留：' + leakedAll.join(', '));
  }

  // ⑧ 账号日志脱敏
  //
  // 判据怎么写才不会误判：
  //   · 「这行是不是 console 调用」看**代码**（字符串/注释都掩掉）——否则注释里写的
  //     旧代码（`console.log('... buyerId=' + buyerId)`）会被当成真日志行；
  //   · 「这行有没有裸传标识符」也看代码（字符串里的 'openid' 只是文案，不是标识符）；
  //   · 「这行有没有走脱敏函数」看**只掩注释**的版本（要能看见 maskId(...)）。
  const logCheck = (label, file, ids) => {
    const codeLines = file.code.split(/\r?\n/);
    const nocLines = file.noComment.split(/\r?\n/);
    const bad = [];
    let n = 0;
    for (let i = 0; i < codeLines.length; i += 1) {
      if (!/console\.(log|info|warn|error)/.test(codeLines[i])) continue;
      n += 1;
      const hitsId = ids.some((k) => new RegExp('\\b' + k + '\\b').test(codeLines[i]));
      if (!hitsId) continue;
      if (!/maskId\s*\(/.test(nocLines[i])) bad.push('L' + (i + 1) + ': ' + codeLines[i].trim());
    }
    ok(label + '：有 console 日志行可查（扫描器没失效）', n > 0);
    ok(label + '：打印账号标识的日志都走了脱敏函数（不是裸拼）',
      bad.length === 0,
      bad.join(' | '));
  };
  logCheck('auth-alipay', alipay, ['buyerId', 'openid']);
  ok('auth-alipay：源码里存在本地脱敏实现 maskId(',
    /function\s+maskId\s*\(/.test(alipay.code));
  logCheck('auth-douyin', douyin, ['openid', 'unionid']);
}

/* ------------------------------------------------------------------ *
 * 收尾
 * ------------------------------------------------------------------ */
console.log('\n' + '-'.repeat(60));
if (failures.length) {
  for (const f of failures) console.log('  FAIL ' + f);
  console.log(`\nPASS ${pass} / FAIL ${failures.length}`);
  console.log('支付链路 fail-closed 门禁：红');
  process.exit(1);
}
console.log(`PASS ${pass} / FAIL 0（共 ${pass} 条断言）`);
console.log('支付链路 fail-closed 门禁：全绿');
process.exit(0);
