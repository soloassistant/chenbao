#!/usr/bin/env node
/**
 * verify-orders-schema.mjs —— 订单表缺 plan_days 时的降级容错（2026-12-08 五项核查 ③）
 *
 * 事实（外部审计点 1）：`cloudOrders.ORDER_COLUMNS` 固定含 `plan_days`；PostgREST 对不存在的列
 * 是**整条 SELECT 报错** ⇒ listOwn 返回 db-error ⇒ entitlement 拿不到订单 ⇒
 * **所有 H5 付费/试用用户被显示成未订阅**。
 *
 * 本门禁守四件事（全部真跑，不 grep）：
 *   A. 缺列错误（42703 / PGRST204 / "column … does not exist"）会用**旧列集重查一次**；
 *   B. 重查成功 ⇒ ok + degraded=true，且 console.error 留痕（不得静默降级）；
 *   C. 降级口径：trial 行缺 plan_days 按 **7 天**推定并标 planDaysInferred；非 trial 仍为 null（走 months×30）；
 *   D. 非结构错误**不重试**（网络故障不该多打一次请求）；两次都缺列 ⇒ reason='schema-error'（与网络失败分开）。
 *
 * 用法：node .tools/verify-orders-schema.mjs
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond === true) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL  ${name}${detail ? ' → ' + detail : ''}`);
  }
};

const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/cloudOrders.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  logLevel: 'silent',
  external: ['./cloudAuth']
});
const CODE = built.outputFiles[0].text;

/** 用假 cloudAuth 加载被测模块（不联网、不碰 Taro） */
function load({ db, session = true, logs = [] }) {
  const mod = { exports: {} };
  const sandboxConsole = { log: () => {}, warn: () => {}, error: (...a) => logs.push(a.join(' ')) };
  vm.runInNewContext(CODE, {
    module: mod,
    exports: mod.exports,
    console: sandboxConsole,
    process,
    require: (id) =>
      id === './cloudAuth'
        ? {
            getSession: async () => (session ? { user: { id: 'probe-user' } } : null),
            getCloudDatabase: async () => db
          }
        : {},
    AbortController,
    setTimeout,
    clearTimeout,
    Promise
  });
  return mod.exports;
}

/** 记录 select 列集的假 db；按调用次序返回 plan 里的信封 */
function makeDb(plan) {
  const calls = [];
  return {
    calls,
    from(table) {
      let cols = '';
      const api = {
        select(c) {
          cols = String(c || '');
          return api;
        },
        order() {
          return api;
        },
        limit() {
          return api;
        },
        abortSignal() {
          calls.push({ table, cols });
          const step = plan[calls.length - 1] ?? plan[plan.length - 1];
          return Promise.resolve(step);
        }
      };
      return api;
    }
  };
}

const ISO = '2026-12-08T00:00:00.000Z';
const trialRowNoDays = {
  order_id: 't-1',
  channel: 'trial',
  plan_id: 'trial',
  amount_cents: 0,
  months: 1,
  status: 'paid',
  refund_status: 'none',
  created_at: ISO,
  paid_at: ISO
};
const trialRowWithDays = { ...trialRowNoDays, plan_days: 7 };
const promoRowNoDays = { ...trialRowNoDays, order_id: 'p-1', channel: 'promo', plan_id: 'promo' };
const err42703 = { data: null, error: { code: '42703', message: 'column orders.plan_days does not exist' }, count: 0 };
const OK_EMPTY = { data: [], error: null, count: 0 };

/* ---------------- A/B 降级重查 + 留痕 ---------------- */
{
  const logs = [];
  const db = makeDb([err42703, { data: [trialRowNoDays], error: null, count: 1 }]);
  const MS = load({ db, logs });
  const res = await MS.ordersListOwn(20);
  ok(
    'A1 缺列（42703）会用旧列集重查一次：第一次含 plan_days，第二次不含',
    res.ok === true &&
      db.calls.length === 2 &&
      db.calls[0].cols.includes('plan_days') &&
      !db.calls[1].cols.includes('plan_days'),
    JSON.stringify(db.calls)
  );
  ok(
    'A2 重查成功 ⇒ degraded=true，订单行可用',
    res.ok === true && res.degraded === true && res.orders.length === 1 && res.orders[0].orderId === 't-1'
  );
  ok(
    'A3 降级必须留痕（console.error 提到 plan_days / 降级）',
    logs.some((l) => /plan_days/.test(l) && /降级/.test(l)),
    logs.join(' | ')
  );
}

/* ---------------- C 降级口径：trial=7 天，非 trial 仍 null ---------------- */
{
  const MS = load({ db: makeDb([err42703, { data: [trialRowNoDays], error: null, count: 1 }]) });
  const res = await MS.ordersListOwn(20);
  const o = res.ok ? res.orders[0] : null;
  ok(
    'C1 trial 行缺 plan_days ⇒ planDays=7 且 planDaysInferred=true',
    !!o && o.planDays === 7 && o.planDaysInferred === true,
    JSON.stringify(o)
  );
}
{
  const MS = load({ db: makeDb([err42703, { data: [promoRowNoDays], error: null, count: 1 }]) });
  const res = await MS.ordersListOwn(20);
  const o = res.ok ? res.orders[0] : null;
  ok(
    'C2 非 trial 行缺 plan_days ⇒ 仍为 null（回放走 months×30），不标推定',
    !!o && o.planDays === null && o.planDaysInferred === false,
    JSON.stringify(o)
  );
}
{
  const MS = load({ db: makeDb([{ data: [trialRowWithDays], error: null, count: 1 }]) });
  const res = await MS.ordersListOwn(20);
  const o = res.ok ? res.orders[0] : null;
  ok(
    'C3 列存在且值为 7 ⇒ 原样 7，不标推定（不把明说的天数也说成估算）',
    !!o && o.planDays === 7 && o.planDaysInferred === false,
    JSON.stringify(o)
  );
}
{
  const MS = load({ db: makeDb([OK_EMPTY]) });
  const o = MS.toCloudOrder({ channel: 'trial', months: 1 });
  ok('C4 toCloudOrder 兜底：手写 trial 行（无 plan_days 键）同样按 7 天推定', o.planDays === 7 && o.planDaysInferred === true);
}

/* ---------------- D 非结构错误不重试；两次都缺列 = schema-error ---------------- */
{
  const db = makeDb([{ data: null, error: { code: '08006', message: 'connection failure' }, count: 0 }]);
  const MS = load({ db });
  const res = await MS.ordersListOwn(20);
  ok(
    'D1 网络类错误不重试（只打一次请求），reason=db-error',
    res.ok === false && res.reason === 'db-error' && db.calls.length === 1,
    JSON.stringify({ calls: db.calls.length, reason: res.ok === false ? res.reason : 'ok' })
  );
}
{
  const db = makeDb([err42703, err42703]);
  const MS = load({ db });
  const res = await MS.ordersListOwn(20);
  ok(
    'D2 重查仍缺列 ⇒ reason=schema-error（与网络失败分开），且只重试一次',
    res.ok === false && res.reason === 'schema-error' && db.calls.length === 2,
    JSON.stringify({ calls: db.calls.length, reason: res.ok === false ? res.reason : 'ok' })
  );
}
{
  const MS = load({ db: makeDb([OK_EMPTY]) });
  const empty = await MS.ordersListOwn(20);
  ok('D3 真没有订单：ok + 空数组 + degraded=false（不假装开通）', empty.ok === true && empty.orders.length === 0 && empty.degraded === false);
}
{
  const MS = load({ db: makeDb([err42703, { data: [], error: null, count: 0 }]) });
  const emptyDegraded = await MS.ordersListOwn(20);
  ok('D4 降级查询确实为空：ok + 空数组 + degraded=true（由界面说明原因）', emptyDegraded.ok === true && emptyDegraded.orders.length === 0 && emptyDegraded.degraded === true);
}

/* ---------------- E 静态接线与文案 ---------------- */
{
  const src = read('src/services/cloudOrders.ts');
  const legacy = /const ORDER_COLUMNS_LEGACY\s*=\s*'([^']+)'/.exec(src);
  ok(
    'E1 旧列集存在且不含 plan_days',
    !!legacy && !legacy[1].includes('plan_days') && /order_id/.test(legacy[1]),
    legacy ? legacy[1] : 'missing'
  );
  const page = read('src/pages/membership/index.tsx');
  ok(
    'E2 页面消费 degraded 并渲染降级说明',
    page.includes('res.degraded') && page.includes("t('mine.ordersDegraded')")
  );
  ok(
    'E3 页面把 schema-error 与普通错误分开渲染',
    page.includes("res.reason === 'schema-error'") && page.includes("t('mine.ordersSchemaError')")
  );
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  ok(
    'E4 ordersError 不再断言「多半是网络断了」，且中英降级/结构错误文案齐全',
    !zh.includes('多半是网络断了') &&
      zh.includes("'mine.ordersDegraded'") &&
      zh.includes("'mine.ordersSchemaError'") &&
      en.includes("'mine.ordersDegraded'") &&
      en.includes("'mine.ordersSchemaError'")
  );
  ok(
    'E5 订单行状态渲染翻译而不是 i18n key（基线把 mine.orderStatusPaid 直接印在页面上）',
    page.includes('t(statusLabel)') && !/\{statusLabel\}<\/Text>/.test(page)
  );
  ok(
    'E6 渠道标签按语言表查键（基线 `channelKey in dict` 恒 false ⇒ 所有渠道显示「其他」）',
    page.includes('channelKey in dict.zh')
  );
}

console.log(`\n_RESULT pass=${pass} fail=${fail}`);
process.exit(fail > 0 ? 1 : 0);
