-- =====================================================================
-- checks-02-after.sql —— 执行后自检（**只读**）
--
-- 用法：apply-v10-v24.sql 全部 9 段跑完后，整段粘进控制台运行。
--      末行 ZZ 是总判定：只有 FAIL=0 才是 PASS。
--
-- 三种判定：
--   PASS  实际值与期望一致
--   FAIL  不一致 —— 按 runbook「失败处置」处理，别当已完成
--   INFO  无法用单一期望值判定（历史上两种口径都出现过），只记录不判负
--         —— 本文件只有 1 条：C28 feedback 的 authenticated UPDATE
--
-- ⚠️ 本脚本引用了 public.orders / public.student_profiles 等表做行级统计。
--    若 §V10 / §V17 没跑成功，缺表会让脚本直接报错（42P01）—— 这是**有意的硬失败**：
--    缺表说明包没执行完，不该看到一张"部分 PASS"的表。
--
-- ⚠️ 本文件从未在任何数据库执行过：它只经过静态审阅。
--    第一次跑时若有语法错误，把报错整行贴回，不要自己改判据。
-- =====================================================================

WITH c AS (
  -- ── §V10 / §V22 plan_days 与试用 ───────────────────────────────
  SELECT 'C01' AS id, 'orders.plan_days 存在且类型为 integer' AS item, 'integer' AS expected,
         coalesce((SELECT data_type FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'orders'
                      AND column_name = 'plan_days'), 'missing') AS actual
  UNION ALL SELECT 'C02', 'orders.plan_days 无默认值（历史订单保持 NULL）', '<none>',
         coalesce((SELECT column_default FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'orders'
                      AND column_name = 'plan_days'), '<none>')
  UNION ALL SELECT 'C03', '唯一部分索引 orders_one_trial_per_owner 存在', 'true',
         (to_regclass('public.orders_one_trial_per_owner') IS NOT NULL)::text
  UNION ALL SELECT 'C04', '该索引是 UNIQUE 且谓词为 channel = ''trial''', 'true',
         coalesce((SELECT (i.indexdef ILIKE '%unique%'
                       AND i.indexdef ILIKE '%channel = ''trial''%')::text
                     FROM pg_indexes i
                    WHERE i.schemaname = 'public'
                      AND i.indexname = 'orders_one_trial_per_owner'), 'missing')
  UNION ALL SELECT 'C05', 'start_trial() 存在', 'true',
         (to_regprocedure('public.start_trial()') IS NOT NULL)::text
  UNION ALL SELECT 'C06', 'start_trial 是 SECURITY DEFINER', 'true',
         coalesce((SELECT p.prosecdef::text FROM pg_proc p
                    WHERE p.oid = to_regprocedure('public.start_trial()')), 'missing')
  UNION ALL SELECT 'C07', 'start_trial 零参数（天数/套餐全由服务端定）', '0',
         coalesce((SELECT p.pronargs::text FROM pg_proc p
                    WHERE p.oid = to_regprocedure('public.start_trial()')), 'missing')
  UNION ALL SELECT 'C08', 'start_trial 体写 plan_days 且落 status=''paid''', '1',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.oid = to_regprocedure('public.start_trial()')
             AND pg_get_functiondef(p.oid) ILIKE '%plan_days%'
             AND pg_get_functiondef(p.oid) ILIKE '%''paid''%')
  UNION ALL SELECT 'C09', 'start_trial：authenticated 可执行', 'true',
         coalesce((SELECT has_function_privilege('authenticated',
                    to_regprocedure('public.start_trial()'), 'EXECUTE')::text), 'missing')
  UNION ALL SELECT 'C10', 'start_trial：anon 不可执行', 'false',
         coalesce((SELECT has_function_privilege('anon',
                    to_regprocedure('public.start_trial()'), 'EXECUTE')::text), 'missing')
  UNION ALL SELECT 'C11', 'trial 订单里 status <> ''paid'' 的行数（前端只认 paid）', '0',
         (SELECT count(*)::text FROM public.orders
           WHERE channel = 'trial' AND status <> 'paid')
  UNION ALL SELECT 'C12', '同一 owner 重复 trial 行数（唯一索引的前提）', '0',
         (SELECT count(*)::text FROM (SELECT owner_id FROM public.orders
                                       WHERE channel = 'trial'
                                       GROUP BY owner_id HAVING count(*) > 1) d)

  -- ── §V17 四张表 ────────────────────────────────────────────────
  UNION ALL SELECT 'C13', '四张表都存在（support_tickets / student_*）', '4',
         (SELECT count(*)::text FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r'
             AND c.relname IN ('support_tickets','student_profiles',
                               'student_sessions','student_facts'))
  UNION ALL SELECT 'C14', '四张表全部开启 RLS', '4',
         (SELECT count(*)::text FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
             AND c.relname IN ('support_tickets','student_profiles',
                               'student_sessions','student_facts'))
  UNION ALL SELECT 'C15', 'support_tickets 策略数（insert_own + select_own）', '2',
         coalesce((SELECT count(*)::text FROM pg_policies
                    WHERE schemaname = 'public' AND tablename = 'support_tickets'), 'missing')
  UNION ALL SELECT 'C16', 'support_tickets：authenticated 可 SELECT', 'true',
         coalesce(has_table_privilege('authenticated',
                  to_regclass('public.support_tickets'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C17', 'support_tickets：authenticated 不可 DELETE（只插只读）', 'false',
         coalesce(has_table_privilege('authenticated',
                  to_regclass('public.support_tickets'), 'DELETE')::text, 'missing')
  UNION ALL SELECT 'C18', 'support_tickets：anon 无 SELECT', 'false',
         coalesce(has_table_privilege('anon',
                  to_regclass('public.support_tickets'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C19', 'v17 五条业务索引都在', '5',
         (SELECT count(*)::text FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname IN ('support_tickets_owner_created_idx','student_profiles_owner_idx',
                               'student_sessions_owner_time_idx','student_facts_owner_seen_idx',
                               'student_facts_owner_content_idx'))
  UNION ALL SELECT 'C20', '课堂三表策略数（各一条 own_all）', '3',
         (SELECT count(*)::text FROM pg_policies
           WHERE schemaname = 'public'
             AND tablename IN ('student_profiles','student_sessions','student_facts'))
  UNION ALL SELECT 'C21', 'student_profiles 有 UNIQUE(owner_id)（maybeSingle 的前提）', '1',
         (SELECT count(*)::text FROM pg_index i
            JOIN pg_class c ON c.oid = i.indrelid
            JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
           WHERE c.relnamespace = 'public'::regnamespace
             AND c.relname = 'student_profiles'
             AND i.indisunique AND i.indisvalid AND i.indnatts = 1
             AND a.attname = 'owner_id')

  -- ── §V18 / §V20 权限收口 ───────────────────────────────────────
  UNION ALL SELECT 'C22', 'feedback：anon 无 SELECT', 'false',
         coalesce(has_table_privilege('anon', to_regclass('public.feedback'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C23', 'llm_events：anon 无 SELECT', 'false',
         coalesce(has_table_privilege('anon', to_regclass('public.llm_events'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C24', 'user_kv：anon 无 SELECT', 'false',
         coalesce(has_table_privilege('anon', to_regclass('public.user_kv'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C25', 'feedback：authenticated 无 DELETE', 'false',
         coalesce(has_table_privilege('authenticated', to_regclass('public.feedback'), 'DELETE')::text, 'missing')
  UNION ALL SELECT 'C26', 'llm_events：authenticated 无 UPDATE（计数不可改）', 'false',
         coalesce(has_table_privilege('authenticated', to_regclass('public.llm_events'), 'UPDATE')::text, 'missing')
  UNION ALL SELECT 'C27', 'llm_events：authenticated 无 DELETE', 'false',
         coalesce(has_table_privilege('authenticated', to_regclass('public.llm_events'), 'DELETE')::text, 'missing')
  UNION ALL SELECT 'C28', 'feedback：authenticated 的 UPDATE（口径冲突，仅记录）', '(仅记录)',
         coalesce(has_table_privilege('authenticated', to_regclass('public.feedback'), 'UPDATE')::text, 'missing')

  -- ── §V19 mock_rankings ────────────────────────────────────────
  UNION ALL SELECT 'C29', 'mock_rankings 表存在（仓库第一次有它的 DDL）', 'true',
         (to_regclass('public.mock_rankings') IS NOT NULL)::text
  UNION ALL SELECT 'C30', 'mock_rankings 开启 RLS', 'true',
         coalesce((SELECT c.relrowsecurity FROM pg_class c
                    WHERE c.oid = to_regclass('public.mock_rankings'))::text, 'missing')
  UNION ALL SELECT 'C31', 'mock_rankings 只有一条策略（没有 SELECT 策略）', '1',
         coalesce((SELECT count(*)::text FROM pg_policies
                    WHERE schemaname = 'public' AND tablename = 'mock_rankings'), 'missing')
  UNION ALL SELECT 'C32', '该策略是 INSERT', 'INSERT',
         coalesce((SELECT cmd FROM pg_policies
                    WHERE schemaname = 'public' AND tablename = 'mock_rankings'
                      AND policyname = 'mock_rankings_insert'), 'missing')
  UNION ALL SELECT 'C33', 'mock_rankings：anon 可 INSERT', 'true',
         coalesce(has_table_privilege('anon', to_regclass('public.mock_rankings'), 'INSERT')::text, 'missing')
  UNION ALL SELECT 'C34', 'mock_rankings：anon 不可 SELECT', 'false',
         coalesce(has_table_privilege('anon', to_regclass('public.mock_rankings'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C35', 'mock_rank_percentile(text,text,integer) 存在', 'true',
         (to_regprocedure('public.mock_rank_percentile(text,text,integer)') IS NOT NULL)::text
  UNION ALL SELECT 'C36', 'mock_rank_percentile 是 SECURITY DEFINER', 'true',
         coalesce((SELECT p.prosecdef::text FROM pg_proc p
                    WHERE p.oid = to_regprocedure('public.mock_rank_percentile(text,text,integer)')), 'missing')
  UNION ALL SELECT 'C37', 'mock_rank_percentile：anon 可执行（匿名模考排名）', 'true',
         coalesce(has_function_privilege('anon',
                  to_regprocedure('public.mock_rank_percentile(text,text,integer)'), 'EXECUTE')::text, 'missing')

  -- ── §V21 / §V23 purge ─────────────────────────────────────────
  UNION ALL SELECT 'C38', 'v21 三条索引都在', '3',
         (SELECT count(*)::text FROM pg_indexes
           WHERE schemaname = 'public'
             AND indexname IN ('client_errors_owner_created_idx',
                               'feedback_owner_created_idx','orders_owner_paid_idx'))
  UNION ALL SELECT 'C39', 'purge_my_h5_data(text) 存在（客户端调的就是它）', 'true',
         (to_regprocedure('public.purge_my_h5_data(text)') IS NOT NULL)::text
  UNION ALL SELECT 'C40', 'purge_my_h5_data_v2(text) 存在', 'true',
         (to_regprocedure('public.purge_my_h5_data_v2(text)') IS NOT NULL)::text
  UNION ALL SELECT 'C41', '零参 purge 签名已消失（否则 PostgREST 解析歧义）', '0',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('purge_my_h5_data','purge_my_h5_data_v2')
             AND p.pronargs = 0)
  UNION ALL SELECT 'C42', 'purge v2 体含 support_tickets（v21 补的表）', '1',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.oid = to_regprocedure('public.purge_my_h5_data_v2(text)')
             AND pg_get_functiondef(p.oid) ILIKE '%support_tickets%')
  UNION ALL SELECT 'C43', 'purge v2 体含 user_kv（原子清除）', '1',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.oid = to_regprocedure('public.purge_my_h5_data_v2(text)')
             AND pg_get_functiondef(p.oid) ILIKE '%user_kv%')
  UNION ALL SELECT 'C44', 'purge v2 体含「本轮工单不删」判据（v23）', '1',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.oid = to_regprocedure('public.purge_my_h5_data_v2(text)')
             AND pg_get_functiondef(p.oid) ILIKE '%ticket_no IS DISTINCT FROM%')
  UNION ALL SELECT 'C45', '两个 purge 都是 SECURITY DEFINER', '2',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('purge_my_h5_data','purge_my_h5_data_v2')
             AND p.prosecdef)
  UNION ALL SELECT 'C46', 'purge_my_h5_data：authenticated 可执行', 'true',
         coalesce(has_function_privilege('authenticated',
                  to_regprocedure('public.purge_my_h5_data(text)'), 'EXECUTE')::text, 'missing')
  UNION ALL SELECT 'C47', 'purge_my_h5_data_v2：authenticated 不可执行（内部实现）', 'false',
         coalesce(has_function_privilege('authenticated',
                  to_regprocedure('public.purge_my_h5_data_v2(text)'), 'EXECUTE')::text, 'missing')
  UNION ALL SELECT 'C48', 'purge_my_h5_data：anon 不可执行', 'false',
         coalesce(has_function_privilege('anon',
                  to_regprocedure('public.purge_my_h5_data(text)'), 'EXECUTE')::text, 'missing')

  -- ── §V24 工单台 ───────────────────────────────────────────────
  UNION ALL SELECT 'C49', 'support_agents 表存在', 'true',
         (to_regclass('public.support_agents') IS NOT NULL)::text
  UNION ALL SELECT 'C50', 'support_agents 开启 RLS', 'true',
         coalesce((SELECT c.relrowsecurity FROM pg_class c
                    WHERE c.oid = to_regclass('public.support_agents'))::text, 'missing')
  UNION ALL SELECT 'C51', 'support_agents：anon 无 SELECT', 'false',
         coalesce(has_table_privilege('anon', to_regclass('public.support_agents'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C52', 'support_agents：authenticated 不能改名单（只走函数）', 'false',
         coalesce(has_table_privilege('authenticated', to_regclass('public.support_agents'), 'INSERT')::text, 'missing')
  UNION ALL SELECT 'C53', 'ticket_replies 表存在', 'true',
         (to_regclass('public.ticket_replies') IS NOT NULL)::text
  UNION ALL SELECT 'C54', 'ticket_replies 开启 RLS', 'true',
         coalesce((SELECT c.relrowsecurity FROM pg_class c
                    WHERE c.oid = to_regclass('public.ticket_replies'))::text, 'missing')
  UNION ALL SELECT 'C55', 'ticket_replies：authenticated 可 SELECT（用户看自己的回复）', 'true',
         coalesce(has_table_privilege('authenticated', to_regclass('public.ticket_replies'), 'SELECT')::text, 'missing')
  UNION ALL SELECT 'C56', 'ticket_replies：authenticated 不可 INSERT（写只走函数）', 'false',
         coalesce(has_table_privilege('authenticated', to_regclass('public.ticket_replies'), 'INSERT')::text, 'missing')
  UNION ALL SELECT 'C57', 'ticket_replies 策略数（用户读自己 + 客服读全部）', '2',
         coalesce((SELECT count(*)::text FROM pg_policies
                    WHERE schemaname = 'public' AND tablename = 'ticket_replies'), 'missing')
  UNION ALL SELECT 'C58', 'feedback.replied_at 存在且类型正确（工单列表要用）', 'timestamp with time zone',
         coalesce((SELECT data_type FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'feedback'
                      AND column_name = 'replied_at'), 'missing')
  UNION ALL SELECT 'C59', 'v24 九个函数都在', '9',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('is_support_agent','is_ticket_staff','support_ticket_list',
                               'support_ticket_detail','support_ticket_reply',
                               'support_ticket_set_status','support_agent_list',
                               'support_agent_add','support_agent_remove'))
  UNION ALL SELECT 'C60', '这九个函数：anon 一个都不可执行', '0',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('is_support_agent','is_ticket_staff','support_ticket_list',
                               'support_ticket_detail','support_ticket_reply',
                               'support_ticket_set_status','support_agent_list',
                               'support_agent_add','support_agent_remove')
             AND has_function_privilege('anon', p.oid, 'EXECUTE'))
  UNION ALL SELECT 'C61', '这九个函数：authenticated 缺一个都不行', '0',
         (SELECT count(*)::text FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('is_support_agent','is_ticket_staff','support_ticket_list',
                               'support_ticket_detail','support_ticket_reply',
                               'support_ticket_set_status','support_agent_list',
                               'support_agent_add','support_agent_remove')
             AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))
),
v AS (
  SELECT id, item, expected, actual,
         CASE WHEN expected = '(仅记录)' THEN 'INFO'
              WHEN actual IS NOT DISTINCT FROM expected THEN 'PASS'
              ELSE 'FAIL' END AS verdict
    FROM c
)
SELECT id, item, expected, actual, verdict FROM v
UNION ALL
SELECT 'ZZ', '总判定（FAIL = 0 才 PASS）', 'PASS',
       (SELECT count(*)::text FROM v WHERE verdict = 'FAIL') || ' FAIL / '
         || (SELECT count(*)::text FROM v WHERE verdict = 'INFO') || ' INFO / '
         || (SELECT count(*)::text FROM v WHERE verdict = 'PASS') || ' PASS',
       CASE WHEN (SELECT count(*) FROM v WHERE verdict = 'FAIL') = 0 THEN 'PASS' ELSE 'FAIL' END
 ORDER BY id;
