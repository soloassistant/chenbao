-- audit-v12-objects.sql —— v12 对象存在性只读对账（2026-12-09）
--
-- 用途：静态门禁只能证明「SQL 里写了」，不能证明「线上执行了」。
--   本文件按 v12 全文的 CREATE TABLE / CREATE INDEX / CREATE FUNCTION 清单，
--   逐对象查 catalog；0 行 = v12 的对象面已齐。
--
-- 执行：应用数据库控制台 / 只读会话，全部 SELECT，不改任何权限。
-- 注意：本文件只覆盖 v12 的对象，不覆盖 v12 之后新增的 v17~v21 对象。

WITH want_table(name) AS (VALUES
  ('app_secrets'),('client_errors'),('feedback'),('llm_events'),('orders'),
  ('paid_order_claims'),('promo_codes'),('promo_redemptions'),('student_facts'),
  ('student_profiles'),('student_sessions'),('support_tickets'),('user_kv')
),
want_index(name) AS (VALUES
  ('client_errors_owner_created_idx'),('feedback_owner_created_idx'),
  ('llm_events_owner_kind_time'),('orders_owner_created_idx'),
  ('orders_owner_paid_idx'),('student_facts_owner_content_idx'),
  ('student_facts_owner_seen_idx'),('student_profiles_owner_idx'),
  ('student_sessions_owner_time_idx'),('support_tickets_owner_created_idx')
),
want_fn(name, args) AS (VALUES
  ('log_client_error', 'text,text,text,text,text'),
  ('purge_my_h5_data', ''),
  ('purge_my_h5_data_v2', '')
),
missing AS (
  SELECT 'table' AS kind, w.name, NULL::text AS detail
    FROM want_table w
   WHERE to_regclass('public.' || w.name) IS NULL
  UNION ALL
  SELECT 'index', w.name, NULL
    FROM want_index w
   WHERE to_regclass('public.' || w.name) IS NULL
  UNION ALL
  SELECT 'function', w.name, w.args
    FROM want_fn w
   WHERE to_regprocedure('public.' || w.name || '(' || w.args || ')') IS NULL
)
SELECT kind, name, detail
  FROM missing
 ORDER BY kind, name;
