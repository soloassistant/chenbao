/**
 * 7 天试用门禁（v10，2026-12-03）
 *
 * 守四件事，每条都能变红：
 *   A. 领取只能走服务端函数：零参数、SECURITY DEFINER、天数写死 7、只认 auth.uid()
 *   B. 防重复领取：唯一部分索引 + 「已领过」「有历史订单」两条业务分支都返回结构化 reason
 *   C. 权益回放：试用按天（plan_days=7），历史订单仍按 months×30 —— 两种口径不能互相污染
 *   D. 客户端诚实性：不传天数、不写本地权益、四种失败各有文案（不能一条 toast 走天下）
 *
 * 用法：node .tools/verify-trial.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/* ---------------- A. 服务端唯一入口 ---------------- */

const sql = read('.tools/sql/v10-trial-7d.sql');
const fn = /CREATE OR REPLACE FUNCTION public\.start_trial\(\)([\s\S]*?)\$\$;/.exec(sql);

ok('A1 v10 迁移存在，且明确可重复执行', sql.length > 1500 && /幂等/.test(sql));
ok(
  'A2 函数零参数（天数不可由客户端传入）',
  !!fn && /CREATE OR REPLACE FUNCTION public\.start_trial\(\)/.test(sql) && !/start_trial\(\s*p_/.test(sql)
);
ok(
  'A3 函数是 SECURITY DEFINER（否则写不进 orders）',
  !!fn && /SECURITY DEFINER/.test(fn[1])
);
ok(
  'A4 归属只认 auth.uid()，不接受客户端传 owner',
  !!fn && /v_uid\s+text\s*:=\s*auth\.uid\(\)::text/.test(fn[1]) && !/p_owner|owner_id\s*:=\s*p_/.test(fn[1])
);
ok(
  'A5 天数由服务端写死 7 天，且 INSERT 用的就是它',
  !!fn && /v_days\s+integer\s*:=\s*7/.test(fn[1]) && /VALUES \(v_uid, v_order_id, 'trial', 'trial', 0, 1, v_days, 'paid', now\(\)\)/.test(fn[1])
);
ok(
  'A6 未登录直接拒绝（不许匿名领试用）',
  !!fn && /IF v_uid IS NULL OR v_uid = '' THEN[\s\S]{0,80}RAISE EXCEPTION/.test(fn[1])
);
ok(
  'A7 权限收口：PUBLIC/anon 不得有 EXECUTE，只授 authenticated',
  /REVOKE ALL ON FUNCTION public\.start_trial\(\) FROM PUBLIC, anon, authenticated/.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.start_trial\(\) TO authenticated/.test(sql)
);

/* ---------------- B. 防重复领取 ---------------- */

ok(
  'B1 一个账号只能有一条试用订单（唯一部分索引兜底并发）',
  /CREATE UNIQUE INDEX IF NOT EXISTS orders_one_trial_per_owner\s*\n\s*ON public\.orders \(owner_id\) WHERE channel = 'trial'/.test(sql)
);
ok(
  'B2 已领过 → 返回 already（业务结果，不靠异常文案）',
  !!fn && /channel = 'trial'[\s\S]{0,120}'reason', 'already'/.test(fn[1])
);
ok(
  'B3 有历史订单（促销码/支付）→ 返回 not-eligible',
  !!fn && /WHERE owner_id = v_uid\) THEN[\s\S]{0,120}'reason', 'not-eligible'/.test(fn[1])
);
ok(
  'B4 并发冲突按 already 处理（不 500、不重复发权益）',
  !!fn && /EXCEPTION WHEN unique_violation THEN[\s\S]{0,160}'reason', 'already'/.test(fn[1])
);

/* ---------------- C. 权益回放口径 ---------------- */

const ordersSrc = read('src/services/cloudOrders.ts');
const subSrc = read('src/services/subscription.ts');

ok(
  'C1 订单查询包含 plan_days（不选就永远回放不出 7 天）',
  /ORDER_COLUMNS = '[^']*plan_days[^']*'/.test(ordersSrc)
);
ok(
  'C2 plan_days 解析为 null 安全（旧数据/缺列不得变成 0 天）',
  /planDays: Number\.isFinite\(planDays\) && planDays > 0 \? Math\.round\(planDays\) : null/.test(ordersSrc)
);
ok(
  'C3 回放优先按 planDays，缺省仍是 months×30（历史口径不变）',
  /const days = o\.planDays && o\.planDays > 0 \? o\.planDays : Math\.round\(o\.months\) \* 30/.test(subSrc) &&
    /expiry = addDays\(start, days\)/.test(subSrc)
);
ok(
  'C4 试用订单同样要过「已支付且未退款」过滤（退款试用不能继续算权益）',
  /function isPaidAndActive[\s\S]{0,200}refundStatus !== 'refunded'/.test(subSrc)
);

/* ---------------- D. 客户端诚实性 ---------------- */

ok(
  'D1 只能调无参 rpc：不传天数、不传金额',
  /db\.rpc\('start_trial', \{\}\)/.test(subSrc) && !/rpc\('start_trial',\s*\{[^}]/.test(subSrc)
);
ok(
  'D2 函数未部署/未授权识别为 unsigned（不谎报开通）',
  /'unsigned'/.test(subSrc) && /PGRST202/.test(subSrc) && /42501/.test(subSrc)
);
ok(
  'D3 业务结果区分 already / not-eligible（不能都当失败）',
  /return 'already'/.test(subSrc) && /return 'not-eligible'/.test(subSrc)
);
ok(
  'D4 客户端不写本地权益（没有 setStorage 授予试用）',
  !/setStorageSync\([^)]*trial/i.test(subSrc) && !/trial/i.test(read('src/utils/promo.ts'))
);

const page = read('src/pages/membership/index.tsx');
ok(
  'D5 试用入口只在「未订阅」时出现',
  /isH5 && !profile\?\.subscribed && !trialBlocked && !trialUsed/.test(page)
);
ok(
  'D6 领取成功后先刷服务端权益再重建档案（否则页面仍按免费档渲染）',
  /res === 'granted'[\s\S]{0,240}await refreshEntitlement\(\);[\s\S]{0,120}await init\(\);/.test(page)
);
ok(
  'D7 四种结果各有文案（unsigned / already / not-eligible / 网络失败）',
  /mine\.trialUnavailable/.test(page) &&
    /mine\.trialAlready/.test(page) &&
    /mine\.trialNotEligible/.test(page) &&
    /mine\.trialFailed/.test(page)
);
ok(
  'D8 订阅记录里试用显示「7 天 · 免费」，不冒充 ¥0 / 1 个月',
  /const isTrial = ch === 'trial'/.test(page) &&
    /mine\.orderPlanTrial/.test(page) &&
    /mine\.orderTrialSpan/.test(page) &&
    /isTrial\s*\?\s*t\('mine\.orderTrialSpan', \{ n: o\.planDays \|\| 7 \}\)/.test(page)
);

/* ---------------- E. 双语文案齐全 ---------------- */

const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');
const keys = [
  'mine.trialTitle',
  'mine.trialDesc',
  'mine.trialBtn',
  'mine.trialBusy',
  'mine.trialDone',
  'mine.trialAlready',
  'mine.trialNotEligible',
  'mine.trialUnavailable',
  'mine.trialNeedLogin',
  'mine.trialFailed',
  'mine.trialRefreshPending',
  'mine.orderChannelTrial',
  'mine.orderPlanTrial',
  'mine.orderTrialSpan'
];
const missingZh = keys.filter((k) => !zh.includes(`'${k}':`));
const missingEn = keys.filter((k) => !en.includes(`'${k}':`));
ok(`E1 中文文案 ${keys.length} 键齐全`, missingZh.length === 0, missingZh.join(','));
ok(`E2 英文文案 ${keys.length} 键齐全`, missingEn.length === 0, missingEn.join(','));

console.log(`\n[trial] PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
process.exit(fail > 0 ? 1 : 0);
