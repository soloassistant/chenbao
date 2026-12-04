-- v10-trial-7d.sql —— 新用户 7 天免费试用（2026-12-03）
--
-- ✅ 已于 2026-12-03 在生产库（wbapp_nT3qDLBM2NVl5IdCtfJOex）执行并实测：
--    首次 start_trial() → {ok:true, days:7}；二次 → {ok:false, reason:"already"}；
--    已有历史订单的账号 → {ok:false, reason:"not-eligible"}。探针订单已清理。
--    可重复执行（幂等）。
--
-- 【为什么试用也要服务端函数】
--   试用 = 直接发 7 天会员权益。若由客户端写 orders，任何人都能插一条
--   `status='paid', months=120` 然后回放成十年 PRO —— 这正是 v6 收紧掉的后门。
--   所以试用和促销码、H5 支付走同一个事实源：orders 表，写入只经 SECURITY DEFINER 函数。
--
-- 【为什么用 plan_days 而不是 months】
--   months 的语义是「整月 × 30 天」，表达不了 7 天。试用必须精确到天，否则：
--   写 months=1 就是 30 天（送多了），写 0 就是没权益（等于没做）。
--   plan_days 为 NULL 时回放仍按 months×30 —— 历史订单口径一字不变。
--
-- 【防重复领取的三道闸】
--   1. 函数内先查 channel='trial' 是否已存在 → 返回 already（并发下可能同时通过）；
--   2. 唯一部分索引 orders_one_trial_per_owner 兜底，并发插入必冲突 → 返回 already；
--   3. 任何历史订单（含 promo / wechat_h5）都不给试用 → not-eligible。
--      理由：试用是拉新手段，不是老用户的补偿通道；否则「先买 1 个月再退」能反复薅。
--
-- 【为什么返回 json 而不是抛异常】
--   「已领过」「老用户不给」是**业务结果**，不是故障。抛异常会让客户端只能靠
--   匹配错误文案来分辨（文案一改就误判），所以这里返回结构化 reason。

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) 精确到天的时长（只对试用这类「非整月」订单有意义；历史行为不变）
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS plan_days integer;

-- 2) 一个账号只能有一条试用订单（并发下由索引原子拦截）
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_trial_per_owner
  ON public.orders (owner_id) WHERE channel = 'trial';

-- 3) 唯一领取通道：无参数 —— 天数、套餐、金额全部由服务端决定
CREATE OR REPLACE FUNCTION public.start_trial()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid       text := auth.uid()::text;
  v_order_id  text;
  v_days      integer := 7;
BEGIN
  IF v_uid IS NULL OR v_uid = '' THEN
    RAISE EXCEPTION '未登录：不能领取试用';
  END IF;

  -- 已领过试用（哪怕那条订单后来退款，也算领过 —— 试用不是可循环资源）
  IF EXISTS (SELECT 1 FROM public.orders WHERE owner_id = v_uid AND channel = 'trial') THEN
    RETURN json_build_object('ok', false, 'reason', 'already');
  END IF;

  -- 有任何历史订单（促销码 / 真实支付）就不给试用
  IF EXISTS (SELECT 1 FROM public.orders WHERE owner_id = v_uid) THEN
    RETURN json_build_object('ok', false, 'reason', 'not-eligible');
  END IF;

  v_order_id := 'trial_' || replace(gen_random_uuid()::text, '-', '');
  BEGIN
    INSERT INTO public.orders (owner_id, order_id, plan_id, channel, amount_cents, months, plan_days, status, paid_at)
    VALUES (v_uid, v_order_id, 'trial', 'trial', 0, 1, v_days, 'paid', now());
  EXCEPTION WHEN unique_violation THEN
    -- 并发双击：另一条请求已经占坑，按「已领过」如实返回
    RETURN json_build_object('ok', false, 'reason', 'already');
  END;

  RETURN json_build_object('ok', true, 'days', v_days, 'order_id', v_order_id);
END;
$$;

-- 4) 权限收口：只有登录用户可调；anon / PUBLIC 一律拒绝
REVOKE ALL ON FUNCTION public.start_trial() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_trial() TO authenticated;

-- 执行后自检：
--   A) 函数存在且 SECURITY DEFINER、零参数：
--     SELECT proname, pronargs, prosecdef FROM pg_proc WHERE proname = 'start_trial';
--     期望：1 行，pronargs = 0，prosecdef = t
--   B) 唯一索引存在：
--     SELECT indexname, indexdef FROM pg_indexes
--      WHERE tablename='orders' AND indexname='orders_one_trial_per_owner';
--   C) 权限：只有 authenticated 有 EXECUTE：
--     SELECT grantee FROM information_schema.routine_privileges WHERE routine_name='start_trial';
--     期望：authenticated（没有 PUBLIC / anon）
--   D) 列已加：
--     SELECT column_name FROM information_schema.columns
--      WHERE table_name='orders' AND column_name='plan_days';
