-- v21-v12-remaining-gaps.sql —— 把 v12 半执行剩下的对象一次补齐（2026-12-09）
--
-- 【为什么有这条】
--   2026-12-08 对 v12 全文逐对象核了线上：13 张表已齐（v17 补了四张），
--   但 10 个索引里缺 3 个、3 个函数里缺 purge_my_h5_data_v2()。
--   这不是新需求，是 v12 半执行的剩余面；按对象一次补，避免下一次再从别的
--   入口撞见第 8 个缺口。
--
-- 【线上实测缺口】
--   索引：
--     client_errors_owner_created_idx
--     feedback_owner_created_idx
--     orders_owner_paid_idx
--   函数：
--     purge_my_h5_data_v2() 不存在 ⇒ 线上 purge_my_h5_data() 仍是 v3 的三表版本：
--       DELETE llm_events / feedback / client_errors
--     完全不认识 support_tickets / student_profiles / student_sessions / student_facts；
--     user_kv 虽由客户端 kvClear() 单独清，但不进 v2 就没有原子性（kvClear 失败即残留）。
--     客户端 src/services/cloudDb.ts:190 调的是 purge_my_h5_data，所以注销后
--     工单和课堂画像会留在库里——这是现在就在发生的隐私缺口，不是未来风险。
--
-- 【本文件做什么】
--   1) 补 3 个索引（v12 原文定义）。
--   2) 新建 purge_my_h5_data_v2()，在 v12 的 4 张表基础上加 3 张课堂表 + user_kv，共 8 张。
--      user_kv 与客户端 kvClear() 重复，但注销是安全动作，冗余比「少一张」便宜。
--   3) 把 purge_my_h5_data() 改成一行委托 v2，客户端不用改。
--   4) 函数 ACL 与 v3/v12 同口径：PUBLIC/anon/service_role 无 EXECUTE，
--      只授 authenticated。
--
-- 【为什么不直接执行 v12】
--   v12 是整包 DDL（含已存在对象），范围过大；本文件只补实测缺的对象，
--   可逐项核对、可回滚。v12 原文不改——它记录的是当初实际跑过的版本，
--   改它等于伪造历史。
--
-- 【幂等】
--   CREATE INDEX IF NOT EXISTS；CREATE OR REPLACE FUNCTION；
--   REVOKE/GRANT 可重跑。
--
-- 【执行后自检】
--   A) 三个索引都在：
--      SELECT indexname FROM pg_indexes WHERE schemaname='public'
--       AND indexname IN ('client_errors_owner_created_idx','feedback_owner_created_idx','orders_owner_paid_idx');
--      期望：3 行。
--   B) v2 存在且 v1 委托：
--      SELECT pg_get_functiondef('public.purge_my_h5_data_v2()'::regprocedure);
--      SELECT pg_get_functiondef('public.purge_my_h5_data()'::regprocedure);
--      期望：v2 含 8 张表 DELETE（含 user_kv）；v1 正文只有 RETURN public.purge_my_h5_data_v2();
--   C) ACL：
--      SELECT p.proname, p.prosecdef,
--             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
--             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
--        FROM pg_proc p WHERE p.oid IN (to_regprocedure('public.purge_my_h5_data()'),
--                                       to_regprocedure('public.purge_my_h5_data_v2()'));
--      期望：两行 prosecdef=t / anon_exec=false / auth_exec=true。
--
-- 【回滚】
--   DROP INDEX IF EXISTS public.client_errors_owner_created_idx;
--   DROP INDEX IF EXISTS public.feedback_owner_created_idx;
--   DROP INDEX IF EXISTS public.orders_owner_paid_idx;
--   —— 函数回滚需要恢复 v3 的三表版本；本文件不提供自动回滚，避免把
--      已经清掉的数据“恢复”成残留。函数回滚只应在排障时手工做。

-- =====================================================================
-- §1. v12 缺失索引
-- =====================================================================
CREATE INDEX IF NOT EXISTS client_errors_owner_created_idx
  ON public.client_errors (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS feedback_owner_created_idx
  ON public.feedback (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS orders_owner_paid_idx
  ON public.orders (owner_id, paid_at);

-- =====================================================================
-- §2. purge v2：8 张表
--
-- 顺序：先旧三表，再 support_tickets，再课堂三表，最后 user_kv。
-- 每张表单独 EXCEPTION：某张表在别的环境不存在时记 0，不让整次注销失败
-- （v12 §9 的「集合不存在 ≠ 失败」口径）。
-- =====================================================================
CREATE OR REPLACE FUNCTION public.purge_my_h5_data_v2()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  removed_events    bigint := 0;
  removed_feedback  bigint := 0;
  removed_errors    bigint := 0;
  removed_tickets   bigint := 0;
  removed_profiles  bigint := 0;
  removed_sessions  bigint := 0;
  removed_facts     bigint := 0;
  removed_kv        bigint := 0;
BEGIN
  BEGIN
    DELETE FROM public.llm_events WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_events = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_events := 0;
    WHEN undefined_column THEN removed_events := 0;
  END;

  BEGIN
    DELETE FROM public.feedback WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_feedback = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_feedback := 0;
    WHEN undefined_column THEN removed_feedback := 0;
  END;

  BEGIN
    DELETE FROM public.client_errors WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_errors = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_errors := 0;
    WHEN undefined_column THEN removed_errors := 0;
  END;

  BEGIN
    DELETE FROM public.support_tickets WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_tickets = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_tickets := 0;
    WHEN undefined_column THEN removed_tickets := 0;
  END;

  BEGIN
    DELETE FROM public.student_profiles WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_profiles = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_profiles := 0;
    WHEN undefined_column THEN removed_profiles := 0;
  END;

  BEGIN
    DELETE FROM public.student_sessions WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_sessions = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_sessions := 0;
    WHEN undefined_column THEN removed_sessions := 0;
  END;

  BEGIN
    DELETE FROM public.student_facts WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_facts = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_facts := 0;
    WHEN undefined_column THEN removed_facts := 0;
  END;


  BEGIN
    DELETE FROM public.user_kv WHERE owner_id = auth.uid();
    GET DIAGNOSTICS removed_kv = ROW_COUNT;
  EXCEPTION
    WHEN undefined_table THEN removed_kv := 0;
    WHEN undefined_column THEN removed_kv := 0;
  END;

  RETURN json_build_object(
    'purged', true,
    'llm_events', removed_events,
    'feedback', removed_feedback,
    'client_errors', removed_errors,
    'support_tickets', removed_tickets,
    'student_profiles', removed_profiles,
    'student_sessions', removed_sessions,
    'student_facts', removed_facts,
    'user_kv', removed_kv
  );
END;
$fn$;

-- =====================================================================
-- §3. v1 改为委托（客户端仍调 purge_my_h5_data，不用改前端）
-- =====================================================================
CREATE OR REPLACE FUNCTION public.purge_my_h5_data()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN public.purge_my_h5_data_v2();
END;
$fn$;

-- =====================================================================
-- §4. 函数 ACL：只让登录用户执行
-- =====================================================================
REVOKE ALL ON FUNCTION public.purge_my_h5_data_v2() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.purge_my_h5_data_v2() TO authenticated;

REVOKE ALL ON FUNCTION public.purge_my_h5_data() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.purge_my_h5_data() TO authenticated;
