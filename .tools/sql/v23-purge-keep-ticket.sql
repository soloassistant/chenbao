-- v23-purge-keep-ticket.sql —— 注销「清表」排除本轮回执单号（2026-12-09）
--
-- 【为什么有这条】
--   P1 竞态（权限与并发审计 2026-12-09 §3.2 / §4）：H5 注销的既定顺序是
--   「清表（purge 8 张表）→ 清 kv → 提单 → 登出」，而 purge 自己会
--   `DELETE FROM support_tickets WHERE owner_id = auth.uid()`。
--   工单必然在 purge 之后才插入 ⇒ 只要这两件事有任何重叠，刚落的回执就被自己那次
--   清除删掉；完成页仍显示单号，客服侧没有这张单。审计实测 1/20 与 1/7 两组复现。
--
--   客户端已经改成 `await purge` 之后再提单（22c70d2），能挡住「正常返回」的情况；
--   但**挡不住请求在客户端超时/断网、服务端仍在执行**：那时 insert 仍会落进
--   purge 的删除窗口。服务端必须自己知道「这一张不许删」。
--
-- 【本文件做什么】
--   1) `purge_my_h5_data_v2(p_keep_ticket text DEFAULT NULL)`：仍是 v21 的 8 张表，
--      只在 support_tickets 上多一条排除：`ticket_no IS DISTINCT FROM p_keep_ticket`。
--      参数为空（老客户端 / 其它调用方）时行为与 v21 逐字一致。
--   2) `purge_my_h5_data(p_keep_ticket text DEFAULT NULL)`：一行委托 v2。
--      客户端仍调这个名字，不用换名；零参调用继续可用（DEFAULT NULL）。
--   3) 丢掉旧的零参签名：否则同名重载并存，PostgREST 按参数集解析时出现歧义。
--   4) ACL 按「先全收回、再按需授」：客户端只调 purge_my_h5_data，只给它授
--      authenticated；v2 是内部实现（被 SECURITY DEFINER 的 v1 以属主身份调用），
--      客户端角色一律无 EXECUTE。
--
-- 【为什么不合成「清表 + 生成单号 + 返回单号」一个函数（审计的首选方案）】
--   那样客户端只剩一次调用，「清表成功没有 / 清 kv 成功没有 / 单号落库没有」
--   就只剩一个结果，无法逐步如实汇报（哪一步失败、要不要提示人工核查都失去依据），
--   与既定口径「清表 → 清 kv → 提单 → 登出」冲突。本文件保留四步，用服务端排除
--   补齐「服务端还在跑」这个客户端 await 管不到的窗口。
--
-- 【部署顺序（重要）】
--   先发客户端、再执行本文件也安全：
--   · 本文件未执行时，客户端带 p_keep_ticket 调用会得到 PGRST202（「找不到带该参数的
--     函数」），cloudDb 自动退回零参调用，行为与迁移前逐字一致，不会让注销卡住；
--   · 本文件执行后，同一个客户端自动获得排除能力，不需要再发版。
--   ⚠️ 本文件需要在平台控制台执行（与 v3 / v12 / v21 / v22 同一通道）。
--      执行后若客户端仍报 PGRST202，是 PostgREST schema cache 未刷新，稍等或重连即可。
--
-- 【幂等 / 可整包重跑】
--   CREATE OR REPLACE FUNCTION；DROP FUNCTION IF EXISTS（旧零参签名）；
--   REVOKE/GRANT 可重复执行。整包重跑不会产生第二份对象。
--
-- 【执行后自检】
--   A) 签名只剩带参的两个（旧零参已消失）：
--      SELECT p.oid::regprocedure::text AS sig,
--             pg_get_function_arguments(p.oid) AS args
--        FROM pg_proc p
--       WHERE p.pronamespace = 'public'::regnamespace
--         AND p.proname IN ('purge_my_h5_data', 'purge_my_h5_data_v2');
--      期望：恰好 2 行
--        public.purge_my_h5_data(text)     p_keep_ticket text DEFAULT NULL::text
--        public.purge_my_h5_data_v2(text)  p_keep_ticket text DEFAULT NULL::text
--
--   B) ACL（客户端只该有 v1 的执行权）：
--      SELECT p.proname,
--             p.prosecdef,
--             has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon_exec,
--             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec
--        FROM pg_proc p
--       WHERE p.pronamespace = 'public'::regnamespace
--         AND p.proname IN ('purge_my_h5_data', 'purge_my_h5_data_v2')
--       ORDER BY p.proname;
--      期望：purge_my_h5_data  → prosecdef=t / anon_exec=f / auth_exec=t
--            purge_my_h5_data_v2 → prosecdef=t / anon_exec=f / auth_exec=f
--
--   C) 行为（测试账号，先造两张单再清）：
--      -- 以测试账号身份插两张 support_tickets：KEEP-<ts> 与 OTHER-<ts>
--      SELECT public.purge_my_h5_data('KEEP-<ts>');
--      SELECT ticket_no FROM public.support_tickets
--       WHERE owner_id = auth.uid() ORDER BY ticket_no;
--      期望：只剩 KEEP-<ts>；返回体 support_tickets 计数 = 1（只删了 OTHER）。
--
--   D) 零参兼容（老客户端路径）：
--      SELECT public.purge_my_h5_data();
--      期望：不报「函数不存在」，正常返回 json（此时不排除任何单，与 v21 一致）。
--
-- 【回滚】
--   本文件不提供自动回滚：回滚等于恢复「清表会删掉本轮回执」的缺陷。
--   排障时若确需恢复 v21 形态：
--     DROP FUNCTION IF EXISTS public.purge_my_h5_data(text);
--     DROP FUNCTION IF EXISTS public.purge_my_h5_data_v2(text);
--   然后重跑 v21 的 §2 / §3（重建零参版本）。⚠️ 两步之间注销会因函数不存在而
--   走 'not-deployed' 分支（数据不清、客户端仍不报错），必须在维护窗口内完成。

-- =====================================================================
-- §1. purge v2：8 张表 + 排除本轮工单号
--
-- 删除顺序与 v21 一致：旧三表 → support_tickets → 课堂三表 → user_kv。
-- 每张表单独 EXCEPTION：某张表在别的环境不存在时记 0，不让整次注销失败
-- （v12 §9 的「集合不存在 ≠ 失败」口径）。
-- =====================================================================
CREATE OR REPLACE FUNCTION public.purge_my_h5_data_v2(p_keep_ticket text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- 本轮回执单号；空串按「没有」处理（客户端可能传空）
  v_keep            text := NULLIF(btrim(p_keep_ticket), '');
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
    -- ⚠️ 唯一与 v21 不同的地方：本轮回执不删。
    -- 判据只看 ticket_no（本轮客户端刚生成、尚未插入的那一个）；owner_id 仍是
    -- auth.uid()，所以传别人的单号也删不到别人的行、也保不住别人的行。
    DELETE FROM public.support_tickets
     WHERE owner_id = auth.uid()
       AND (v_keep IS NULL OR ticket_no IS DISTINCT FROM v_keep);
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
    'user_kv', removed_kv,
    'kept_ticket', v_keep
  );
END;
$fn$;

-- =====================================================================
-- §2. v1 改为带参委托（客户端仍调 purge_my_h5_data，名字不变）
-- =====================================================================
CREATE OR REPLACE FUNCTION public.purge_my_h5_data(p_keep_ticket text DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  RETURN public.purge_my_h5_data_v2(p_keep_ticket);
END;
$fn$;

-- =====================================================================
-- §3. 丢掉旧的零参签名
--
-- CREATE OR REPLACE 改不了参数列表：上面两句会**新增**带参重载，旧的零参版本仍在。
-- 同名重载并存时，`{}` 调用解析到零参版本（旧行为），带参调用解析到新版本 ——
-- 两套语义并存迟早出岔子，所以把旧签名删掉；零参调用由 DEFAULT NULL 继续支持。
-- 顺序放在最后：先让新签名可用，再删旧签名，中间不留「函数不存在」的窗口。
-- =====================================================================
DROP FUNCTION IF EXISTS public.purge_my_h5_data_v2();
DROP FUNCTION IF EXISTS public.purge_my_h5_data();

-- =====================================================================
-- §4. 函数 ACL：先全收回，再按需授
--
-- 回收主体含 service_role：与 v21 / v22 同口径（这两条函数只服务已登录用户，
-- 后台不需要经 PostgREST 调它们）。
-- =====================================================================
REVOKE ALL ON FUNCTION public.purge_my_h5_data_v2(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.purge_my_h5_data(text) FROM PUBLIC, anon, authenticated, service_role;

-- 客户端唯一入口
GRANT EXECUTE ON FUNCTION public.purge_my_h5_data(text) TO authenticated;

-- ⚠️ 故意不授 purge_my_h5_data_v2：它是内部实现，只被 SECURITY DEFINER 的 v1
--    以属主身份调用。客户端直调它会在数据库侧被拒（42501），而不是绕过 v1 的语义。
