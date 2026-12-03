-- v13-admin-console.sql —— 运营后台：可重复执行的完整 SQL 包（2026-12-03）
--
-- 背景：v10 只把「管理员表 + 审计 + 人工开通 + 促销码」收进仓库，但后台实际依赖的
--   admin_user_list / admin_user_detail / admin_recon / admin_list_promo_codes
--   一直只存在于线上库（控制台手建），换环境/重建库就会静默失去能力。
--   本文件把它们连同新的 admin_dashboard_stats() 一起收口，幂等，可整包重跑。
--
-- 执行顺序：先 v9（paid_order_claims / orders）→ v10（管理员与审计）→ 本文件。
--   本文件也自带 app_admins / admin_actions / is_app_admin 的 IF NOT EXISTS 兜底，
--   空库按 v9 → v13 顺序执行即可；已有库重跑不会改动数据。
--
-- 安全边界：
--   · 所有函数 SECURITY DEFINER + `IF NOT is_app_admin() THEN RAISE`；
--   · PUBLIC / anon 一律无 EXECUTE，只有 authenticated 能调；
--   · 返回体含手机号/邮箱，只回给管理员；前端必须自行打码展示。
--
-- 执行后自检见文件末尾。

-- ---------------------------------------------------------------
-- 0) 前置：管理员名单 + 判定函数 + 审计表
-- ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_admins (
  uid      text PRIMARY KEY,
  note     text,
  added_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE public.app_admins FROM PUBLIC, anon, authenticated;

-- 已存在的管理员不会被覆盖；新环境按需替换 uid。
INSERT INTO public.app_admins (uid, note)
VALUES ('2108536518187421696',
        '主管理员（2026-11-12 由硬编码 uid 迁入）。加入本表 = 可读全部用户手机号/IP 与全部数据。')
ON CONFLICT (uid) DO NOTHING;

CREATE OR REPLACE FUNCTION public.is_app_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.app_admins WHERE uid = auth.uid()::text)
$$;
REVOKE ALL ON FUNCTION public.is_app_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_app_admin() TO authenticated;

CREATE TABLE IF NOT EXISTS public.admin_actions (
  id      bigserial PRIMARY KEY,
  actor   text NOT NULL,
  action  text NOT NULL,
  target  text,
  payload jsonb,
  at      timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE public.admin_actions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_actions TO authenticated;
DROP POLICY IF EXISTS admin_actions_admin_select ON public.admin_actions;
CREATE POLICY admin_actions_admin_select ON public.admin_actions
  FOR SELECT TO authenticated USING (public.is_app_admin());

-- ---------------------------------------------------------------
-- 1) 概览：一次查询给出后台首屏所有数字
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_dashboard_stats()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v json;
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT json_build_object(
    'users_total',      (SELECT count(*) FROM auth.users),
    'users_7d',         (SELECT count(*) FROM auth.users WHERE created_at >= now() - interval '7 days'),
    'active_7d',        (SELECT count(DISTINCT owner_id) FROM public.llm_events
                          WHERE created_at >= now() - interval '7 days'),
    'paid_orders',      (SELECT count(*) FROM public.orders
                          WHERE status = 'paid' AND coalesce(refund_status, 'none') = 'none'),
    'revenue_cents',    (SELECT coalesce(sum(amount_cents), 0) FROM public.orders
                          WHERE status = 'paid' AND coalesce(refund_status, 'none') = 'none'),
    'paid_30d',         (SELECT count(*) FROM public.orders
                          WHERE status = 'paid' AND coalesce(refund_status, 'none') = 'none'
                            AND paid_at >= now() - interval '30 days'),
    'revenue_30d_cents',(SELECT coalesce(sum(amount_cents), 0) FROM public.orders
                          WHERE status = 'paid' AND coalesce(refund_status, 'none') = 'none'
                            AND paid_at >= now() - interval '30 days'),
    'feedback_open',    (SELECT count(*) FROM public.feedback WHERE status = '待处理'),
    'feedback_total',   (SELECT count(*) FROM public.feedback),
    'errors_24h',       (SELECT count(*) FROM public.client_errors
                          WHERE created_at >= now() - interval '24 hours'),
    'ai_24h',           (SELECT count(*) FROM public.llm_events
                          WHERE created_at >= now() - interval '24 hours'),
    'kv_users',         (SELECT count(DISTINCT owner_id) FROM public.user_kv),
    'generated_at',     now()
  ) INTO v;
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_dashboard_stats() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_dashboard_stats() TO authenticated;

-- ---------------------------------------------------------------
-- 2) 用户列表：全部账号 + 付费单数 / AI 次数 / 同步键数 / 城市
--    ⚠️ 含 email / phone_number，属敏感个人信息；前端打码展示。
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_user_list()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN (SELECT coalesce(json_agg(x), '[]'::json) FROM (
    SELECT u.id::text AS uid, u.email, u.phone_number, u.created_at, u.last_login,
           u.email_verified,
           (SELECT count(*) FROM public.orders o
             WHERE o.owner_id = u.id::text AND o.status = 'paid') AS paid_orders,
           (SELECT count(*) FROM public.llm_events e
             WHERE e.owner_id = u.id::text) AS ai_calls,
           (SELECT count(*) FROM public.user_kv k
             WHERE k.owner_id = u.id::text) AS kv_keys,
           (SELECT max(k.updated_at) FROM public.user_kv k
             WHERE k.owner_id = u.id::text) AS last_sync,
           (SELECT kv.value #>> '{}' FROM public.user_kv kv
             WHERE kv.owner_id = u.id::text AND kv.key = 'user-city' LIMIT 1) AS city
      FROM auth.users u
     ORDER BY u.last_login DESC NULLS LAST, u.created_at DESC) x);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_user_list() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_user_list() TO authenticated;

-- ---------------------------------------------------------------
-- 3) 单人档案：user / kv / orders / ai_events（含注册 IP）
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_user_detail(p_uid text)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_uid IS NULL OR p_uid = '' THEN RAISE EXCEPTION '缺少用户 uid'; END IF;
  RETURN json_build_object(
    'user', (SELECT row_to_json(x) FROM (
        SELECT u.id::text AS uid, u.email, u.phone_number, u.email_verified,
               u.created_at, u.last_login,
               (u.register_info ->> 'ip') AS ip
          FROM auth.users u WHERE u.id::text = p_uid) x),
    'kv', (SELECT coalesce(json_agg(y), '[]'::json) FROM (
        SELECT k.key, k.value, k.updated_at
          FROM public.user_kv k WHERE k.owner_id = p_uid
         ORDER BY k.updated_at DESC) y),
    'orders', (SELECT coalesce(json_agg(z), '[]'::json) FROM (
        SELECT o.order_id, o.plan_id, o.channel, o.amount_cents, o.months,
               o.status, o.refund_status, o.paid_at
          FROM public.orders o WHERE o.owner_id = p_uid
         ORDER BY o.paid_at DESC NULLS LAST) z),
    'ai_events', (SELECT coalesce(json_agg(w), '[]'::json) FROM (
        SELECT kind, created_at FROM public.llm_events
         WHERE owner_id = p_uid ORDER BY created_at DESC LIMIT 50) w)
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_user_detail(text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_user_detail(text) TO authenticated;

-- ---------------------------------------------------------------
-- 4) 对账：付款无核销 / 核销无订单 / 按日流水 / 退款
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_recon()
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN json_build_object(
    'paid_no_claim', (SELECT coalesce(json_agg(x), '[]'::json) FROM (
        SELECT o.order_id, o.owner_id, o.channel, o.plan_id, o.amount_cents, o.paid_at
          FROM public.orders o
          LEFT JOIN public.paid_order_claims c ON c.order_id = o.order_id
         WHERE o.status = 'paid' AND c.order_id IS NULL
         ORDER BY o.paid_at DESC LIMIT 200) x),
    'claim_no_order', (SELECT coalesce(json_agg(x), '[]'::json) FROM (
        SELECT c.order_id, c.owner_id, c.plan_id, c.claimed_at
          FROM public.paid_order_claims c
          LEFT JOIN public.orders o ON o.order_id = c.order_id
         WHERE o.order_id IS NULL
         ORDER BY c.claimed_at DESC LIMIT 200) x),
    'daily', (SELECT coalesce(json_agg(x), '[]'::json) FROM (
        SELECT date_trunc('day', o.paid_at)::date AS day, o.channel, count(*) AS orders,
               sum(o.amount_cents) AS cents
          FROM public.orders o
         WHERE o.status = 'paid' AND coalesce(o.refund_status, 'none') = 'none'
         GROUP BY 1, 2 ORDER BY 1 DESC LIMIT 60) x),
    'refunded', (SELECT coalesce(json_agg(x), '[]'::json) FROM (
        SELECT order_id, owner_id, channel, amount_cents, refund_status, paid_at
          FROM public.orders
         WHERE coalesce(refund_status, 'none') <> 'none'
         ORDER BY paid_at DESC LIMIT 100) x),
    'generated_at', now()
  );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_recon() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_recon() TO authenticated;

-- ---------------------------------------------------------------
-- 5) 人工开通 / 促销码（v10 原有，收进包内便于重建）
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_grant_membership(
  p_order_id text, p_owner_id text, p_plan_id text,
  p_amount_cents integer, p_reason text
) RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_months integer; v_existing public.paid_order_claims%ROWTYPE;
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION '仅管理员可以人工开通'; END IF;
  IF p_owner_id IS NULL OR p_owner_id = '' THEN RAISE EXCEPTION '缺少目标账号'; END IF;
  IF p_order_id IS NULL OR length(trim(p_order_id)) < 8 THEN RAISE EXCEPTION '订单号无效'; END IF;
  IF p_reason IS NULL OR length(trim(p_reason)) < 4 THEN
    RAISE EXCEPTION '必须填写开通原因（便于对账与审计）';
  END IF;
  v_months := CASE p_plan_id
                WHEN 'earlybird_monthly' THEN 1 WHEN 'monthly' THEN 1
                WHEN 'yearly' THEN 12 ELSE NULL END;
  IF v_months IS NULL THEN RAISE EXCEPTION '未知套餐：%', coalesce(p_plan_id, '(null)'); END IF;

  SELECT * INTO v_existing FROM public.paid_order_claims WHERE order_id = p_order_id;
  IF FOUND THEN
    IF v_existing.owner_id <> p_owner_id THEN RAISE EXCEPTION '该订单号已绑定其他账号'; END IF;
    RETURN json_build_object('ok', true, 'already', true, 'months', v_existing.plan_id);
  END IF;

  INSERT INTO public.paid_order_claims (order_id, owner_id, plan_id, amount_cents, paid_at)
  VALUES (p_order_id, p_owner_id, p_plan_id, coalesce(p_amount_cents, 0), now());
  INSERT INTO public.orders (owner_id, order_id, plan_id, channel, amount_cents, months, status, paid_at)
  VALUES (p_owner_id, p_order_id, p_plan_id, 'admin_grant', coalesce(p_amount_cents, 0), v_months, 'paid', now());
  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (auth.uid()::text, 'grant_membership', p_owner_id,
          jsonb_build_object('order_id', p_order_id, 'plan_id', p_plan_id,
                             'amount_cents', coalesce(p_amount_cents, 0), 'reason', p_reason));
  RETURN json_build_object('ok', true, 'already', false, 'months', v_months);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_grant_membership(text, text, text, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_grant_membership(text, text, text, integer, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_create_promo_code(
  p_code text, p_days integer, p_good_until date
) RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_hash text; v_existed boolean;
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION '仅管理员'; END IF;
  IF p_code IS NULL OR length(trim(p_code)) < 8 THEN RAISE EXCEPTION '兑换码至少 8 位'; END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 366 THEN RAISE EXCEPTION '天数需在 1~366 之间'; END IF;
  IF p_good_until IS NULL OR p_good_until < CURRENT_DATE THEN RAISE EXCEPTION '有效期不能早于今天'; END IF;
  v_hash := encode(digest(upper(trim(p_code)), 'sha256'), 'hex');
  SELECT EXISTS(SELECT 1 FROM public.promo_codes WHERE code_hash = v_hash) INTO v_existed;
  INSERT INTO public.promo_codes (code_hash, plan_days, good_until, active)
  VALUES (v_hash, p_days, p_good_until, true)
  ON CONFLICT (code_hash) DO UPDATE
    SET plan_days = EXCLUDED.plan_days, good_until = EXCLUDED.good_until, active = true;
  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (auth.uid()::text, CASE WHEN v_existed THEN 'promo_upsert' ELSE 'promo_create' END, v_hash,
          jsonb_build_object('days', p_days, 'good_until', p_good_until));
  RETURN json_build_object('ok', true, 'code_hash', v_hash, 'updated', v_existed);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_create_promo_code(text, integer, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_promo_code(text, integer, date) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_set_promo_active(p_code_hash text, p_active boolean)
RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer;
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION '仅管理员'; END IF;
  UPDATE public.promo_codes SET active = p_active WHERE code_hash = p_code_hash;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION '未找到该兑换码'; END IF;
  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (auth.uid()::text, CASE WHEN p_active THEN 'promo_enable' ELSE 'promo_disable' END,
          p_code_hash, jsonb_build_object('active', p_active));
  RETURN json_build_object('ok', true, 'active', p_active);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_promo_active(text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_promo_active(text, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_list_promo_codes()
RETURNS TABLE(code_hash text, plan_days integer, good_until date, active boolean, redeemed bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT pc.code_hash, pc.plan_days, pc.good_until, pc.active,
           (SELECT count(*) FROM public.promo_redemptions pr WHERE pr.code_hash = pc.code_hash) AS redeemed
    FROM public.promo_codes pc ORDER BY pc.good_until DESC;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_list_promo_codes() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.admin_list_promo_codes() TO authenticated;

-- ---------------------------------------------------------------
-- 6) 反馈处理：改状态 + 可选回复，写审计
-- ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_set_feedback_status(
  p_id bigint, p_status text, p_reply text DEFAULT ''
) RETURNS json LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_n integer;
BEGIN
  IF NOT public.is_app_admin() THEN RAISE EXCEPTION '仅管理员'; END IF;
  IF p_status NOT IN ('待处理', '已处理', '已忽略') THEN RAISE EXCEPTION '非法状态：%', p_status; END IF;
  UPDATE public.feedback
     SET status = p_status,
         reply = coalesce(p_reply, reply),
         replied_at = CASE WHEN p_status = '待处理' THEN replied_at ELSE now() END
   WHERE id = p_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION '未找到反馈 %', p_id; END IF;
  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (auth.uid()::text, 'feedback_status', p_id::text,
          jsonb_build_object('status', p_status, 'reply', coalesce(p_reply, '')));
  RETURN json_build_object('ok', true, 'id', p_id, 'status', p_status);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_set_feedback_status(bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_feedback_status(bigint, text, text) TO authenticated;

-- ---------------------------------------------------------------
-- 执行后自检
-- ---------------------------------------------------------------
-- A) 函数齐全且 SECURITY DEFINER：
--   SELECT proname, prosecdef FROM pg_proc
--    WHERE pronamespace='public'::regnamespace
--      AND proname IN ('is_app_admin','admin_dashboard_stats','admin_user_list',
--                      'admin_user_detail','admin_recon','admin_grant_membership',
--                      'admin_create_promo_code','admin_set_promo_active','admin_list_promo_codes');
--   期望：9 行，prosecdef 全 t
--
-- B) 匿名不得调用（401 / 无 EXECUTE）：
--   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
--     -H "x-wb-webapp-access-key: <publishableKey>" -d '{}' \
--     "https://<endpoint>/.cloud/database/rest/rpc/admin_dashboard_stats"
--   期望：401
--
-- C) 管理员名单只有预期的人：
--   SELECT uid, note FROM public.app_admins;
--
-- D) 管理员登录后，后台首屏应能拿到 users_total / paid_orders / revenue_cents。
