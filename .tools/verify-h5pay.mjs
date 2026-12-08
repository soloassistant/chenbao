/**
 * H5 支付门禁
 *
 * 守四件事（每一条都能变红）：
 *   A. 签名算法与「篡改必拒」—— 金额/订单号改一个字符，hash 必须不匹配
 *   B. 未配置商户参数时 `/order/create` 必须 503 unconfigured，**绝不返回假 payUrl**
 *   C. 金额只认服务端价格表，且与服务端 PLANS、前端价目表三方一致（1 分钱买年付是红线）
 *   D. 前端不得出现商户密钥；失败路径不得把「查不到」说成「已失败/已成功」
 *
 * 用法：node .tools/verify-h5pay.mjs
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ★ 2026-11-27 修：`new URL(import.meta.url).pathname` **不解码**百分号编码，
//   而本仓路径含中文（`D:/Agent/晨报`）⇒ pathname 里是 `/D:/Agent/%E6%99%A8%E6%8A%A5/...`
//   ⇒ ROOT 落在一个不存在的目录 ⇒ 之后每个 read() 都 ENOENT ⇒ 这条门禁**必红**
//   （2026-11-27 复验发现：它从来没绿过）。
//   fileURLToPath 会正确解码，且是本仓其它脚本的写法（如 verify-interaction-fixes.mjs）。
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
const ok = (name, cond, detail) => {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}${detail ? ' → ' + detail : ''}`);
  }
};

/* ---------------- A. 签名与篡改检测 ---------------- */

// 从网关源码里取真实实现（不复制一份来测，否则改了实现门禁还绿）
const gw = read('server/pay-gateway/index.mjs');
const signSrc = /export function signOf\(params, secret\) \{[\s\S]*?\n\}/.exec(gw);
ok('A1 网关导出 signOf 实现（门禁有真实靶子）', !!signSrc);

// 用独立实现算一遍基准值：按 key 排序拼 k=v&… 再拼 secret 做 md5
const SECRET = 'test-secret-do-not-use';
const params = { appid: 'app-001', trade_order_id: 'h5p_1', total_fee: '6.90', title: '测试', nonce_str: 'abc', time: '1700000000' };
const expected = createHash('md5')
  .update(
    Object.keys(params)
      .sort()
      .map((k) => `${k}=${params[k]}`)
      .join('&') + SECRET,
    'utf8'
  )
  .digest('hex');

// 用签名函数本身算（直接 import 会启动服务器，改用 vm 抽取函数体求值）
const { runInNewContext } = await import('node:vm');
function loadSign(gatewaySrc) {
  const m = /export function signOf\(params, secret\) \{([\s\S]*?)\n\}/.exec(gatewaySrc);
  if (!m) return null;
  const body = m[1];
  return (p, s) => {
    const ctx = { createHash };
    return runInNewContext(`(function(params, secret){${body}})`, ctx)(p, s);
  };
}
const sign = loadSign(gw);
ok('A2 签名函数可独立求值', typeof sign === 'function');
if (sign) {
  ok('A3 签名口径正确（与独立实现逐字符相同）', sign({ ...params }, SECRET) === expected, `${sign({ ...params }, SECRET)} vs ${expected}`);
  // 篡改金额
  ok('A4 改金额后签名不匹配（套利者改 total_fee 必被拒）', sign({ ...params, total_fee: '0.01' }, SECRET) !== expected);
  // 篡改订单号
  ok('A5 改订单号后签名不匹配（重放别的订单必被拒）', sign({ ...params, trade_order_id: 'h5p_2' }, SECRET) !== expected);
  // 密钥不对
  ok('A6 换密钥后签名不匹配', sign({ ...params }, 'other-secret') !== expected);
  // 空值不参与签名（否则服务商与本地算法会因 `k=` 分歧）
  ok('A7 空值/null 不参与签名（避免与服务商口径分歧）', sign({ ...params, extra: '' }, SECRET) === expected);
  // hash 字段自身不参与
  ok('A8 hash 字段自身不参与签名（否则无法自洽）', sign({ ...params, hash: 'deadbeef' }, SECRET) === expected);
}

/* ---------------- B. 未配置必须如实拒绝 ---------------- */

ok(
  'B1 未配置时 /order/create 返回 503 + unconfigured（不伪造 payUrl）',
  /if \(!isConfigured\(\)\) \{\s*\n\s*return send\(res, 503, \{ error: 'unconfigured'/.test(gw)
);
ok(
  'B2 未配置时回调一律拒绝（fail-closed，不因"像成功"就标记已付）',
  /if \(!isConfigured\(\)\) return send\(res, 503, 'unconfigured'\)/.test(gw)
);
ok(
  'B3 未配置时查单也拒绝（不返回一个编出来的状态）',
  /if \(!isConfigured\(\)\) return send\(res, 503, \{ error: 'unconfigured' \}\)/.test(gw)
);
ok(
  'B4 上游下单失败会删除本地订单（不留"幽灵订单"）',
  /if \(!remote\.ok\) \{\s*\n\s*orders\.delete\(order\.orderId\);/.test(gw)
);

/* ---------------- C. 金额只认服务端 ---------------- */

ok(
  'C1 前端传的金额一律忽略（只按 planId 查服务端价格表）',
  /const plan = PLANS\[body\.planId\];/.test(gw) && !/body\.price/.test(gw)
);
ok(
  'C2 非法 planId 直接 400（不给"默认套餐"兜底）',
  /if \(!plan\) return send\(res, 400, \{ error: 'invalid-plan' \}\)/.test(gw)
);

// 三方价格一致：服务端 PLANS ↔ 前端 EARLYBIRD_PRICE（单位换算 元 ↔ 分）
const sub = read('src/utils/subscription.ts');
const frontPrice = {};
for (const m of sub.matchAll(/^\s{2}(earlybird_monthly|monthly|yearly):\s*([\d.]+)/gm)) {
  frontPrice[m[1]] = Number(m[2]);
}
const serverPrice = {};
for (const m of gw.matchAll(/^\s{2}(earlybird_monthly|monthly|yearly):\s*\{ priceFen: (\d+)/gm)) {
  serverPrice[m[1]] = Number(m[2]) / 100;
}
const mismatch = Object.keys(frontPrice).filter((k) => Math.abs((serverPrice[k] ?? -1) - frontPrice[k]) > 1e-9);
ok(
  `C3 两方价格一致（网关 PLANS = 前端价目表，共 ${Object.keys(frontPrice).length} 档；SQL 白名单见 C3S）`,
  Object.keys(frontPrice).length > 0 && mismatch.length === 0 && Object.keys(serverPrice).length === Object.keys(frontPrice).length,
  `前端 ${JSON.stringify(frontPrice)} / 服务端 ${JSON.stringify(serverPrice)}`
);

/* ★ 2026-12-08 补（P1-1）：金额有**三个**真源，C3 只比了两个。
 *
 * 漏掉的那个是 SQL 里的核销白名单：`redeem_paid_order` 的 `v_expect_cents`。
 * 当时 v9 把 yearly 写成 8800，而前端 ¥79、网关 PLANS 7900、createOrder 7900 都一致
 * ⇒ 用户付 ¥79 → 网关签 7900 分凭证 → SQL 要求 8800 → 核销必抛「金额与套餐不符」
 * ⇒ **钱收了、权益开不了**（只能人工补开）。
 *
 * 判据取「**所有**对 redeem_paid_order 的重新定义」而不是只看 v9：
 * v9 已在生产执行过，光改 v9 对线上无效 —— 必须另有一条迁移把函数体换掉。
 * 少一条迁移（只剩 v9）也会红，防「改了源文件就以为修好了」。
 */
const stripSql = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');
const sqlDir = path.join(ROOT, '.tools/sql');
const paidOrderDefs = fs
  .readdirSync(sqlDir)
  .filter((f) => /^v\d+.*\.sql$/.test(f))
  .map((f) => ({ file: f, code: stripSql(fs.readFileSync(path.join(sqlDir, f), 'utf8')) }))
  .filter((x) => /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.redeem_paid_order/i.test(x.code));

const sqlWhitelists = paidOrderDefs.map(({ file, code }) => {
  const block = /v_expect_cents\s*:=\s*CASE\s+p_plan_id([\s\S]*?)\bEND\b/.exec(code);
  const prices = {};
  if (block) {
    for (const m of block[1].matchAll(/WHEN\s+'(earlybird_monthly|monthly|yearly)'\s+THEN\s+(\d+)/g)) {
      prices[m[1]] = Number(m[2]);
    }
  }
  return { file, prices };
});
const plans = Object.keys(frontPrice);
const sqlDrift = [];
for (const { file, prices } of sqlWhitelists) {
  for (const k of plans) {
    const expectCents = Math.round((serverPrice[k] ?? NaN) * 100);
    if (prices[k] !== expectCents) sqlDrift.push(`${file}:${k}=${prices[k] ?? '缺'}（应为 ${expectCents}）`);
  }
}
ok(
  'C3S 三方金额一致（SQL 白名单 = 网关 PLANS = 前端价目表），单位：分',
  // ≥2 份定义 = 「v9 历史定义」+「对已有库生效的重新定义」；只剩 v9 说明还没写迁移
  plans.length === 3 && sqlWhitelists.length >= 2 && sqlDrift.length === 0,
  sqlDrift.length
    ? sqlDrift.join('；')
    : sqlWhitelists.length < 2
      ? `只有 ${sqlWhitelists.length} 份定义（需要 v9 + 至少一条「对已有库生效」的迁移；只改 v9 对线上无效）`
      : `${sqlWhitelists.map((x) => x.file).join(' + ')}（共 ${sqlWhitelists.length} 份定义），${plans.length} 档全一致`
);

/* ---------------- D. 前端诚实性 ---------------- */

const h5pay = read('src/services/h5Pay.ts');
ok(
  'D1 前端不含商户密钥（appsecret 只能在服务端）',
  !/APPSECRET|appsecret|XUNHUPAY_APPSECRET/i.test(h5pay)
);
ok(
  'D2 未配置时前端返回 unconfigured 而非抛错/伪造成功',
  /if \(!isH5PayConfigured\(\)\) return \{ state: 'unconfigured' \}/.test(h5pay)
);
ok(
  'D3 查单失败回落 unknown（不能把"查不到"说成已失败或已成功）',
  /catch \(err\) \{\s*\n\s*return \{ state: 'gateway-error', status: 'unknown'/.test(h5pay)
);
ok(
  'D4 跳转只允许 https（防伪协议劫持）',
  // 源码里是正则字面量 `/^https:\/\//i.test(payUrl)`，用字符串包含判断即可
  h5pay.includes('/^https:\\/\\//i.test(payUrl)')
);
ok(
  'D5 前端不自己算金额/不传金额给网关（价格只认服务端）',
  !/total_fee|totalFee/.test(h5pay)
);
// 2026-12-08（P2-3）：503 曾在下单侧被压成 gateway-error ⇒ 用户看到「支付服务暂时不可用」，
// 而不是「在线支付还没开通」。claim 侧一直是 unconfigured，现在两侧一致。
ok(
  'D6 503 归为 unconfigured（下单 + 取凭证两处），不再压成 gateway-error',
  (h5pay.match(/res\.status === 503\) return \{ state: 'unconfigured'/g) || []).length >= 2
);
ok(
  'D7 409 区分 not-paid 与 legacy-order（老订单用户不再只看到「拿不到付款凭证」）',
  /res\.status === 409/.test(h5pay) && /code === 'legacy-order' \? \{ state: 'legacy-order' \}/.test(h5pay)
);

/* ---------------- E. 权益闭环（支付 → 权益）---------------- */

const sql = read('.tools/sql/v9-h5-paid-orders.sql');
const subSrc = read('src/services/subscription.ts');

ok('E1 v9 迁移存在且声明可重复执行', sql.length > 2000 && /幂等/.test(sql));
ok(
  'E2 入账函数是 SECURITY DEFINER（否则写不进 orders）',
  /CREATE OR REPLACE FUNCTION public\.redeem_paid_order[\s\S]{0,400}SECURITY DEFINER/.test(sql)
);
ok(
  'E3 函数只用 auth.uid() 定归属，不接受客户端传 owner',
  /v_uid\s+text\s*:=\s*auth\.uid\(\)::text/.test(sql) && /p_owner_id\s*<>\s*v_uid/.test(sql)
);
// ⚠️ 判据必须看**条件本身**，不能只看错误文案：把 `IF <比对> THEN` 改成 `IF false THEN`
// 时文案还在、门禁却仍绿 —— 这条漏洞是被变异测试（「1 分钱买年付」）抓出来的。
ok(
  'E4 天数与金额由服务端白名单决定，客户端传入只用于比对',
  /v_months := CASE p_plan_id/.test(sql) &&
    /v_expect_cents := CASE p_plan_id/.test(sql) &&
    /IF p_amount_cents IS DISTINCT FROM v_expect_cents THEN/.test(sql) &&
    /金额与套餐不符/.test(sql)
);
ok(
  'E5 验签失败必须抛错（不许「没配密钥就放行」）',
  /v_secret IS NULL OR length\(v_secret\) < 32[\s\S]{0,80}RAISE EXCEPTION/.test(sql) &&
    // 条件必须真的在比 sig，而不是只留一句「验签失败」的文案
    /IF v_expect IS DISTINCT FROM lower\(coalesce\(p_sig, ''\)\) THEN/.test(sql) &&
    /支付凭证验签失败/.test(sql)
);
ok(
  'E6 一单一发：核销表以 order_id 为主键且 ON CONFLICT 幂等',
  /CREATE TABLE IF NOT EXISTS public\.paid_order_claims[\s\S]{0,200}order_id\s+text\s+PRIMARY KEY/.test(sql) &&
    /ON CONFLICT \(order_id\) DO NOTHING/.test(sql)
);
ok(
  'E7 权限收口：PUBLIC/anon 不得有 EXECUTE，两张新表不得给客户端授权',
  /REVOKE ALL ON FUNCTION public\.redeem_paid_order[\s\S]{0,120}FROM PUBLIC, anon, authenticated/.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.redeem_paid_order[\s\S]{0,80}TO authenticated/.test(sql) &&
    /REVOKE ALL ON TABLE public\.app_secrets[\s\S]{0,80}FROM PUBLIC, anon, authenticated/.test(sql) &&
    /REVOKE ALL ON TABLE public\.paid_order_claims[\s\S]{0,80}FROM PUBLIC, anon, authenticated/.test(sql)
);
// 只看**真实调用参数块**：`p_days` 在文件里出现过（那是讲历史后门的注释），
// 全文件 grep 会误报 —— 这是「判据打错靶」，不是放宽。
const redeemCall = /db\.rpc\('redeem_paid_order',\s*\{([\s\S]*?)\}\)/.exec(subSrc);
ok(
  'E8 客户端核销只转交凭证（不传 months / 不自己判天数）',
  !!redeemCall &&
    !/p_months|p_days|plan_days|months:/.test(redeemCall[1]) &&
    /p_order_id/.test(redeemCall[1]) &&
    /p_sig/.test(redeemCall[1])
);
ok(
  'E9 核销结果区分「函数未部署」与「服务端拒绝」（不能都算失败也不能都算成功）',
  /'unsigned'/.test(subSrc) && /'rejected'/.test(subSrc) && /PGRST202/.test(subSrc)
);
ok(
  'E10 客户端拿不到 secret（权益不能靠前端自证）',
  !/PAY_GATEWAY_HMAC_SECRET/.test(read('src/services/h5Pay.ts')) &&
    !/PAY_GATEWAY_HMAC_SECRET/.test(subSrc)
);

// 网关侧：凭证口径必须与 SQL 逐字符一致（错一个分隔符就全部验签失败）
ok(
  'E11 网关签发口径与 SQL 拼串一致（order|plan|amount|paid_at|owner）',
  /`\$\{order\.orderId\}\|\$\{order\.planId\}\|\$\{order\.priceFen\}\|\$\{paidAt\}\|\$\{order\.ownerId\}`/.test(gw) &&
    /p_order_id \|\| '\|' \|\| p_plan_id \|\| '\|' \|\| p_amount_cents::text \|\| '\|' \|\| p_paid_at::text \|\| '\|' \|\| p_owner_id/.test(sql)
);
ok(
  'E12 网关只对已付订单签凭证（未付 409，不签「预支」凭证）',
  /if \(order\.status !== 'paid'\)[\s\S]{0,160}not-paid/.test(gw)
);
ok(
  'E13 缺 HMAC 密钥时不签发（不是「没配就放行」）',
  /unconfigured-claim/.test(gw)
);
ok(
  'E14 下单必须带 ownerId（凭证要能证明归属）',
  /missing-owner/.test(gw) && /ownerId,/.test(gw)
);

/* ---------------- C. 账本可恢复 + 请求错误边界（2026-11-26） ---------------- */
ok('C1 账本缺省路径非空（不再内存态）', /PAY_LEDGER_FILE \|\| join\(process\.cwd\(\), 'pay-orders\.json'\)/.test(gw));
ok('C2 落盘为原子写（tmp + rename）', gw.includes('renameSync(tmp, LEDGER_FILE)'));
ok('C3 落盘失败会抛出并标记不可用', /catch \(err\) \{[\s\S]{0,200}ledgerBroken =[\s\S]{0,200}throw err;/.test(gw));
const createSeg = gw.slice(gw.indexOf("url.pathname === '/order/create'"), gw.indexOf("url.pathname === '/order/claim'"));
ok('C4 下单前先落账，失败即 503',
  createSeg.includes("error: 'ledger-unavailable'") &&
  createSeg.indexOf('persistLedger();') !== -1 &&
  createSeg.indexOf('persistLedger();') < createSeg.indexOf('createRemoteOrder(order)'));
ok('C5 notify / claim 都检查账本可用性', (gw.match(/ledgerReady\(\)\) return send\(res, 503/g) || []).length >= 2);
ok('C6 请求处理有统一错误边界', gw.includes('handleRequest(req, res).catch'));
ok('C7 读流过限不再立刻 destroy（能回 413）', !/reject\(new Error\('body too large'\)\);\s*req\.destroy\(\)/.test(gw));

console.log(`\n[h5pay] PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
process.exit(fail > 0 ? 1 : 0);
