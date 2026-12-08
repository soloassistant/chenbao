-- v14-paid-yearly-amount-7900.sql —— 年付金额白名单 8800 → 7900（2026-12-08，P1-1）
--
-- 【为什么必须有这个文件】
--   `redeem_paid_order` 的金额白名单在 v9 里把 yearly 写成 **8800** 分，
--   而另外三处都是 7900 分（¥79）：
--     · 前端价目表   src/utils/subscription.ts:39      （79 元）
--     · 支付网关     server/pay-gateway/index.mjs:53    （priceFen: 7900）
--     · 小程序下单   cloudfunctions/createOrder/index.js:24（price: 7900）
--   后果链：用户在 H5 付 ¥79 → 网关签发 amountCents=7900 的 HMAC 凭证
--   → 本函数 `IF p_amount_cents IS DISTINCT FROM v_expect_cents`（8800）判不等
--   → 抛「金额与套餐不符」→ 页面「凭证未能通过校验，请联系客服」
--   → **钱已收、权益未开**（只能靠 admin_grant_membership 人工补开）。
--   当前被「网关未配置」掩盖；一旦接上商户参数即触发。
--
-- 【为什么只改 v9 源文件不够】
--   v9 **已在生产库执行过**（见 v9 文件头 2026-12-03 核实记录：函数 6 参数存在、
--   prosecdef=t）。仓库里的 .sql 只是「当初执行过什么」的记录，改它不会回写线上。
--   要改已有库里的函数体，唯一手段是 `CREATE OR REPLACE FUNCTION`。
--   ⇒ v9 同步改成 7900（保证以后重建空库口径一致），
--     **并且本文件在已有库执行一次即生效**。
--
-- 【幂等 / 兼容】
--   · CREATE OR REPLACE 可重复执行，重复执行结果相同。
--   · 函数签名（6 个参数，同名同序同类型）与 v9 逐字一致 —— 否则会留下两个重载，
--     PostgREST 按参数名调用时报 PGRST203（歧义）。verify-db-migrations 的 M25 会抓。
--   · 除 `v_expect_cents` 的 yearly 一行外，函数体与 v9 完全相同：
--     验签、owner 绑定、7 天时间窗、paid_order_claims 幂等、写 orders 的逻辑都不动。
--   · 末尾重新声明 EXECUTE 权限（CREATE OR REPLACE 本会保留原 ACL，这里显式写一遍
--     是为了「在权限被手工改过的库上执行本文件后也回到同一状态」）。
--
-- 【前置 / 顺序】
--   需要 v9 已执行（app_secrets / paid_order_claims / orders 三张表与函数已存在）。
--   本文件与 v15（admin_actions RLS）、v16（feedback.replied_at）互不依赖，可任意先后。
--
-- 【执行后自检（把结果贴进发布记录）】
--   A) 白名单已是 7900（不要再去找 8800）：
--      SELECT (pg_get_functiondef('public.redeem_paid_order(text,text,integer,bigint,text,text)'::regprocedure)
--              LIKE '%THEN 7900%') AS yearly_is_7900;
--      期望：t
--   B) 没有第二个重载：
--      SELECT proname, pronargs FROM pg_proc WHERE proname = 'redeem_paid_order';
--      期望：1 行 / 6
--   C) 权限没变：
--      SELECT grantee, privilege_type FROM information_schema.routine_privileges
--       WHERE routine_name = 'redeem_paid_order';
--      期望：authenticated / EXECUTE（无 PUBLIC、anon）
--
-- 【回滚】
--   重新执行 v9 的函数定义即可（会把 8800 写回去 —— 那等于恢复故障，只在应急时用）。
--   **不要删 orders / paid_order_claims**：那是对账凭据，删掉等于抹账。

CREATE OR REPLACE FUNCTION public.redeem_paid_order(
  p_order_id     text,
  p_plan_id      text,
  p_amount_cents integer,
  p_paid_at      bigint,   -- Unix 秒（避免时区/格式歧义，签名字节稳定）
  p_owner_id     text,     -- 下单时绑定的账号；必须等于 auth.uid()
  p_sig          text
)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid       text := auth.uid()::text;
  v_secret    text;
  v_months    integer;
  v_expect_cents integer;
  v_payload   text;
  v_expect    text;
  v_inserted  integer;
  v_row       public.paid_order_claims%ROWTYPE;
BEGIN
  -- 0. 登录
  IF v_uid IS NULL OR v_uid = '' THEN
    RAISE EXCEPTION '未登录：不能登记订单';
  END IF;
  IF p_order_id IS NULL OR length(trim(p_order_id)) < 8 THEN
    RAISE EXCEPTION '订单号无效';
  END IF;

  -- 1. 套餐白名单（时长与金额都由服务端定，客户端传只用于比对）
  v_months := CASE p_plan_id
                WHEN 'earlybird_monthly' THEN 1
                WHEN 'monthly'           THEN 1
                WHEN 'yearly'            THEN 12
                ELSE NULL
              END;
  -- ★ 2026-12-08：yearly 由 8800 改为 7900（与网关 / createOrder / 前端一致）
  v_expect_cents := CASE p_plan_id
                      WHEN 'earlybird_monthly' THEN 690
                      WHEN 'monthly'           THEN 990
                      WHEN 'yearly'            THEN 7900
                      ELSE NULL
                    END;
  IF v_months IS NULL THEN
    RAISE EXCEPTION '未知套餐：%', coalesce(p_plan_id, '(null)');
  END IF;
  IF p_amount_cents IS DISTINCT FROM v_expect_cents THEN
    RAISE EXCEPTION '金额与套餐不符：% 应为 % 分', coalesce(p_amount_cents::text, '(null)'), v_expect_cents;
  END IF;

  -- 2. 验签（缺密钥就拒绝，不允许「没配密钥所以放行」）
  SELECT value INTO v_secret FROM public.app_secrets WHERE name = 'pay_gateway_hmac';
  IF v_secret IS NULL OR length(v_secret) < 32 THEN
    RAISE EXCEPTION '服务端未配置支付验签密钥';
  END IF;
  -- 归属校验（关键）：凭证里的 owner 必须是**当前登录用户**。
  --   否则任何人拿到别人已付订单号，就能用自己账号核销、白拿权益。
  --   网关只按「下单时记录的 owner」签发，不接受调用方指定 owner。
  IF p_owner_id IS NULL OR p_owner_id <> v_uid THEN
    RAISE EXCEPTION '该支付凭证不属于当前账号';
  END IF;
  v_payload := p_order_id || '|' || p_plan_id || '|' || p_amount_cents::text || '|' || p_paid_at::text || '|' || p_owner_id;
  v_expect  := encode(hmac(v_payload, v_secret, 'sha256'), 'hex');
  -- 用 SQL 侧的定长比较，避免在 plpgsql 里写成逐字符提前返回
  IF v_expect IS DISTINCT FROM lower(coalesce(p_sig, '')) THEN
    RAISE EXCEPTION '支付凭证验签失败';
  END IF;

  -- 3. 时间窗：凭证 7 天内有效
  IF abs(extract(epoch FROM now())::bigint - p_paid_at) > 604800 THEN
    RAISE EXCEPTION '支付凭证已过期（超过 7 天），请联系客服凭订单号人工开通';
  END IF;

  -- 4. 幂等 + 归属绑定（并发下靠主键原子占坑）
  INSERT INTO public.paid_order_claims (order_id, owner_id, plan_id, amount_cents, paid_at)
  VALUES (p_order_id, v_uid, p_plan_id, p_amount_cents, to_timestamp(p_paid_at))
  ON CONFLICT (order_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted = 0 THEN
    SELECT * INTO v_row FROM public.paid_order_claims WHERE order_id = p_order_id;
    IF v_row.owner_id <> v_uid THEN
      RAISE EXCEPTION '该订单已绑定其他账号';
    END IF;
    -- 同一用户重复核销：成功但不再发权益（页面按 already 显示「已开通」）
    RETURN json_build_object('ok', true, 'already', true, 'months', v_row.plan_id);
  END IF;

  -- 5. 落订单（订单列表 / 权益回放都读这张表；channel 用 wechat_h5 便于对账区分）
  INSERT INTO public.orders (owner_id, order_id, plan_id, channel, amount_cents, months, status, paid_at)
  VALUES (v_uid, p_order_id, p_plan_id, 'wechat_h5', p_amount_cents, v_months, 'paid', to_timestamp(p_paid_at));

  RETURN json_build_object('ok', true, 'already', false, 'months', v_months);
END;
$$;

-- 权限：与 v9 收口一致（只有登录用户可调；anon / PUBLIC 一律拒绝）
REVOKE ALL ON FUNCTION public.redeem_paid_order(text, text, integer, bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_paid_order(text, text, integer, bigint, text, text) TO authenticated;
