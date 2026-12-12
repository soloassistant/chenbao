-- =====================================================================
-- checks-01-before.sql —— 执行前自检（**只读**，不含任何 DDL/DML）
--
-- 用法：在执行 apply-v10-v24.sql **之前**，整段粘进控制台运行。
--      本文件只有 SELECT，不改任何东西；可以反复跑。
--
-- 四段结果怎么看：
--   段 A（8 行）  前置阻塞项。出现 FAIL ⇒ 停下来判断，不要往下走。
--   段 B（5 组）  对象现状快照。执行后再跑一次 checks-02 对比，就是「这包到底改了什么」。
--   段 C（9 行）  版本痕迹推断。**推断不是回执**：它只能说明目标对象在不在，
--                 不能证明当年是谁、什么时候、用什么方式执行的。
--   段 D（2 条）  行级前提。两条都要 PASS 才能让 §V10 的唯一索引、§V17 的 UNIQUE 建成。
--                 ⚠️ D2 需要 student_profiles 已存在；缺表就跳过（§V17 会建它）。
--
-- 说明：所有存在性判断走 to_regclass / to_regprocedure，权限判断走
--      has_table_privilege(role, oid, priv) —— 对象不存在时返回 NULL 而不是报错，
--      所以本文件在任何残缺库上都能跑完。
-- =====================================================================


-- =====================================================================
-- 段 A · 前置阻塞项（FAIL ⇒ 停）
-- =====================================================================
WITH c AS (
  SELECT 'A01' AS id, 'v24 前置：public.is_app_admin() 存在' AS item, 'true' AS expected,
         (to_regprocedure('public.is_app_admin()') IS NOT NULL)::text AS actual
  UNION ALL SELECT 'A02', 'v24 前置：public.admin_actions 存在（回复/改状态要写审计）', 'true',
         (to_regclass('public.admin_actions') IS NOT NULL)::text
  UNION ALL SELECT 'A03', 'orders 表存在（§V10/§V22 在它上面补 plan_days）', 'true',
         (to_regclass('public.orders') IS NOT NULL)::text
  UNION ALL SELECT 'A04', 'gen_random_uuid() 可用（PG13+ 内置，或已装 pgcrypto）', 'true',
         (to_regprocedure('gen_random_uuid()') IS NOT NULL)::text
  UNION ALL SELECT 'A05', 'feedback 表存在（§V18/§V20 收权限，§V24 读它）', 'true',
         (to_regclass('public.feedback') IS NOT NULL)::text
  UNION ALL SELECT 'A06', 'llm_events 表存在（§V18/§V20 收权限）', 'true',
         (to_regclass('public.llm_events') IS NOT NULL)::text
  UNION ALL SELECT 'A07', '三个客户端角色都在（anon / authenticated / service_role）', '3',
         (SELECT count(*)::text FROM pg_roles
           WHERE rolname IN ('anon','authenticated','service_role'))
  UNION ALL SELECT 'A08', '当前用户能在 public 建表（控制台须用建库角色）', 'true',
         has_schema_privilege(current_user, 'public', 'CREATE')::text
)
SELECT id, item, expected, actual,
       CASE WHEN actual IS NOT DISTINCT FROM expected THEN 'PASS' ELSE 'FAIL' END AS verdict
  FROM c
 ORDER BY id;


-- =====================================================================
-- 段 B · 对象现状快照（5 组；执行前后各跑一次，用于对照）
-- =====================================================================

-- B1 表（12 张；末尾三张是 v13 / v24 的）
WITH t(name) AS (VALUES
  ('orders'),('feedback'),('llm_events'),('user_kv'),('client_errors'),
  ('support_tickets'),('student_profiles'),('student_sessions'),('student_facts'),
  ('mock_rankings'),('support_agents'),('ticket_replies'),('admin_actions')
)
SELECT 'B1' AS block, '表' AS kind, 'public.' || t.name AS name,
       CASE WHEN to_regclass('public.' || t.name) IS NULL THEN '缺' ELSE '存在' END AS state
  FROM t
 ORDER BY name;

-- B2 列（本包只补这两列）
WITH t(tbl, col) AS (VALUES ('orders','plan_days'), ('feedback','replied_at'))
SELECT 'B2' AS block,
       '列' AS kind,
       'public.' || t.tbl || '.' || t.col AS name,
       CASE WHEN EXISTS (
         SELECT 1 FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.table_name = t.tbl AND c.column_name = t.col
       ) THEN '存在' ELSE '缺' END AS state
  FROM t
 ORDER BY name;

-- B3 索引（10 条：v10 一条 + v17 五条 + v19 一条 + v21 三条）
WITH t(name) AS (VALUES
  ('orders_one_trial_per_owner'),
  ('support_tickets_owner_created_idx'),('student_profiles_owner_idx'),
  ('student_sessions_owner_time_idx'),('student_facts_owner_seen_idx'),
  ('student_facts_owner_content_idx'),
  ('mock_rankings_bucket_idx'),
  ('client_errors_owner_created_idx'),('feedback_owner_created_idx'),('orders_owner_paid_idx')
)
SELECT 'B3' AS block,
       '索引' AS kind,
       'public.' || t.name AS name,
       CASE WHEN to_regclass('public.' || t.name) IS NULL THEN '缺' ELSE '存在' END AS state
  FROM t
 ORDER BY name;

-- B4 函数（17 个签名；空参写 ()，带参写具体类型）
WITH t(sig) AS (VALUES
  ('public.start_trial()'),
  ('public.purge_my_h5_data()'),
  ('public.purge_my_h5_data(text)'),
  ('public.purge_my_h5_data_v2()'),
  ('public.purge_my_h5_data_v2(text)'),
  ('public.mock_rank_percentile(text,text,integer)'),
  ('public.is_app_admin()'),
  ('public.is_support_agent()'),
  ('public.is_ticket_staff()'),
  ('public.support_ticket_list(text,text,integer)'),
  ('public.support_ticket_detail(text,text)'),
  ('public.support_ticket_reply(text,text,text)'),
  ('public.support_ticket_set_status(text,text,text)'),
  ('public.support_agent_list()'),
  ('public.support_agent_add(text,text)'),
  ('public.support_agent_remove(text)')
)
SELECT 'B4' AS block,
       '函数' AS kind,
       t.sig AS name,
       CASE WHEN to_regprocedure(t.sig) IS NULL THEN '缺' ELSE '存在' END AS state
  FROM t
 ORDER BY name;

-- B5 RLS 与策略数（7 张新口径表）
WITH t(name, want_policies) AS (VALUES
  ('support_tickets', 2),('student_profiles', 1),('student_sessions', 1),('student_facts', 1),
  ('mock_rankings', 1),('support_agents', 1),('ticket_replies', 2)
)
SELECT 'B5' AS block,
       t.name,
       coalesce((SELECT c.relrowsecurity FROM pg_class c
                  WHERE c.oid = to_regclass('public.' || t.name)), false) AS rls_enabled,
       (SELECT count(*) FROM pg_policies p
         WHERE p.schemaname = 'public' AND p.tablename = t.name) AS policies_now,
       t.want_policies AS policies_want
  FROM t
 ORDER BY t.name;


-- =====================================================================
-- 段 C · 版本痕迹推断（**推断，不是执行回执**）
-- =====================================================================
-- 「有痕迹」= 该版本的目标对象/权限已到位；「无痕迹」= 未见。
-- 两者都不能替代控制台回执：可能是别人用别的路径做的，也可能是手工改的。
-- v22 与 v10 都会加 orders.plan_days，列存在**无法区分**是谁加的。
WITH s AS (
  SELECT
    (to_regprocedure('public.start_trial()') IS NOT NULL) AS f_trial,
    EXISTS (SELECT 1 FROM information_schema.columns c
             WHERE c.table_schema = 'public' AND c.table_name = 'orders'
               AND c.column_name = 'plan_days') AS f_plan_days,
    (to_regclass('public.support_tickets') IS NOT NULL) AS t_tickets,
    (to_regclass('public.student_facts') IS NOT NULL) AS t_facts,
    coalesce(NOT has_table_privilege('anon', to_regclass('public.feedback'), 'SELECT'), false) AS v18,
    (to_regclass('public.mock_rankings') IS NOT NULL) AS v19,
    coalesce(NOT has_table_privilege('authenticated', to_regclass('public.llm_events'), 'UPDATE'), false) AS v20,
    (to_regprocedure('public.purge_my_h5_data_v2()') IS NOT NULL) AS v21,
    (to_regprocedure('public.purge_my_h5_data_v2(text)') IS NOT NULL) AS v23,
    (to_regclass('public.ticket_replies') IS NOT NULL
     AND to_regclass('public.support_agents') IS NOT NULL) AS v24
)
SELECT 'v10' AS version, '已执行过' AS repo_status,
       CASE WHEN f_trial AND f_plan_days THEN '有痕迹' ELSE '无痕迹' END AS db_trace,
       '2026-12-03 实测（文件头有回执）' AS note
  FROM s
UNION ALL SELECT 'v17', '已执行过',
       CASE WHEN t_tickets AND t_facts THEN '有痕迹' ELSE '无痕迹' END,
       '2026-12-08 上线；四表 + 五策略' FROM s
UNION ALL SELECT 'v18', '未知',
       CASE WHEN v18 THEN '有痕迹' ELSE '无痕迹' END,
       '看 anon 是否已不能读 feedback' FROM s
UNION ALL SELECT 'v19', '未知',
       CASE WHEN v19 THEN '有痕迹' ELSE '无痕迹' END,
       '看 mock_rankings 是否已存在' FROM s
UNION ALL SELECT 'v20', '未知',
       CASE WHEN v20 THEN '有痕迹' ELSE '无痕迹' END,
       '看 authenticated 是否已不能 UPDATE llm_events' FROM s
UNION ALL SELECT 'v21', '未知',
       CASE WHEN v21 THEN '有痕迹' ELSE '无痕迹' END,
       '看是否存在零参 purge_my_h5_data_v2()' FROM s
UNION ALL SELECT 'v22', '待执行',
       CASE WHEN f_plan_days THEN '有痕迹（与 v10 同形，无法区分）' ELSE '无痕迹' END,
       '列存在也可能是 v10 加的' FROM s
UNION ALL SELECT 'v23', '待执行',
       CASE WHEN v23 THEN '有痕迹' ELSE '无痕迹' END,
       '只有带参签名 purge_my_h5_data_v2(text) 才算' FROM s
UNION ALL SELECT 'v24', '待执行',
       CASE WHEN v24 THEN '有痕迹' ELSE '无痕迹' END,
       '看 ticket_replies 与 support_agents' FROM s;


-- =====================================================================
-- 段 D · 行级前提（两条都必须 PASS，否则唯一约束会在执行时报 duplicate key）
-- =====================================================================

-- D1 · 重复试用行：§V10 的 orders_one_trial_per_owner 要建在 (owner_id) WHERE channel='trial'
SELECT 'D1' AS id,
       '重复 trial 行（必须 0）' AS item,
       '0' AS expected,
       count(*)::text AS actual,
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS verdict
  FROM (SELECT owner_id FROM public.orders
         WHERE channel = 'trial'
         GROUP BY owner_id HAVING count(*) > 1) d;

-- D2 · 同一 owner 多行课堂画像：§V17 §2.8 要加 UNIQUE(owner_id)
--      ⚠️ 仅当 B1 显示 student_profiles 已存在时执行；缺表会直接报 42P01，跳过即可。
SELECT 'D2' AS id,
       'student_profiles 同一 owner 多行（必须 0）' AS item,
       '0' AS expected,
       count(*)::text AS actual,
       CASE WHEN count(*) = 0 THEN 'PASS' ELSE 'FAIL' END AS verdict
  FROM (SELECT owner_id FROM public.student_profiles
         GROUP BY owner_id HAVING count(*) > 1) d;


-- =====================================================================
-- 结果留档：把段 A 全表、段 B 五组、段 C 全表、段 D 两条贴回。
-- 段 A 有 FAIL 时**不要**执行 apply 包；先按 runbook「失败处置」判断。
-- =====================================================================
