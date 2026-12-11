-- v22-orders-plan-days.sql —— 把 orders.plan_days 重新登记进迁移链（2026-12-11）
--
-- 【为什么要这个文件，而不是改 v12】
--   `src/services/cloudOrders.ts:55` 的 ORDER_COLUMNS 里有 plan_days，缺列时
--   PostgREST 会整条 SELECT 报 400（column does not exist）⇒ 会员页订单列表与
--   订阅回放一起变 db-error（`cloudOrders.ts:114-117` 把它折成 'db-error'）。
--   但 v12 的建表与「补齐代码要用的列」清单里**没有** plan_days —— 它只在 v10 里。
--   于是「只跑 v12」或「照 v12 的 CREATE 重建 orders」的环境，表就是缺列。
--
--   仓库既有纪律：**已部分执行过的迁移一个字节都不改**（见 verify-db-migrations.mjs
--   头部的 v17 追述）。所以这里新起 v22 追加，不动 v10 / v12。
--
-- 【幂等】每条都带 IF NOT EXISTS，可重复执行；表里已有该列时是空操作。
-- 【谁执行】需要 service role 的建库权限 —— 应用数据库控制台 SQL 编辑器或 psql。
--          本仓库没有迁移执行器，本机也没有连接串（未执行）。
--
-- 执行顺序：v10 → v12 → … → v22（按版本号从小到大）。单独跑本文件也安全。

-- 0) 执行前回读：这一列到底在不在？
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'plan_days';
--   0 行 = 缺列（下面的 ALTER 会补上）；1 行 = 已在位（后续语句是空操作）

-- 1) 补列（历史订单保持 NULL ⇒ 回放仍按 months×30，口径一字不变）
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS plan_days integer;

COMMENT ON COLUMN public.orders.plan_days IS
  '精确到天的时长（试用/按天套餐）。NULL = 按 months×30 回放，历史订单语义不变。';

-- 2) 执行后自检：缺列就直接抛异常，不让「看起来跑完了」蒙混过去
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'plan_days'
  ) THEN
    RAISE EXCEPTION 'v22 自检失败：orders.plan_days 仍不存在（ALTER 没生效？权限不对？）';
  END IF;
  RAISE NOTICE 'v22 自检通过：orders.plan_days 已存在';
END
$$;

-- 3) 执行后回读（手工抄一份结果留档）
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name='orders' AND column_name='plan_days';          -- 期望 1 行
--   SELECT count(*) FROM public.orders WHERE plan_days IS NOT NULL;  -- 期望 0（老数据不补）
--   功能侧回读：登录后打开会员页 → 订单列表应逐条出现（不再整块空白/「加载失败」）。
--   代码侧对应：GET /database/rest/orders?select=plan_days 不再回 400。
--
-- 4) 回退（只在「补列导致故障」时做；先确认 start_trial 的依赖）
--   v10 的 start_trial() 会写 plan_days，直接 DROP COLUMN 会让该函数运行期报错。
--   完整回退顺序：
--     DROP FUNCTION IF EXISTS public.start_trial();
--     ALTER TABLE public.orders DROP COLUMN IF EXISTS plan_days;
--   回退后必须同时回滚前端（否则 cloudOrders 的 SELECT 又缺列）——
--   所以正常情况下**不要回退**：这条 DDL 只加列，不改既有列，风险是零。
