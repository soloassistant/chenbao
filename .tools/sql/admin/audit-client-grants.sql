-- audit-client-grants.sql —— 线上客户端 ACL 只读对账（2026-12-08）
--
-- 用途：与 .tools/verify-db-migrations.mjs 的静态门禁配对。
--   静态门禁管「仓库里的 SQL 怎么写」；本文件管「线上实际授成了什么样」。
--   两者不能互相替代：v12 的 REVOKE 写在文件里、线上没执行，静态门禁仍然绿。
--
-- 执行位置：应用数据库控制台 / 任何能连库的只读会话（service role 或 admin）。
-- 全部是 SELECT，不含 DDL/DCL；不会改任何权限。
--
-- 输出：0 行 = 当前没有已知的超额授权；每行 = 一条需要处理的表/权限。
-- 本文件只覆盖已经确认过的危险面，不做「所有表的所有权限」的全量快照；
-- 全量快照见 scan-grants-2026-12-08.sql。

WITH t AS (
  SELECT c.oid, c.relname::text AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
     AND c.relkind IN ('r', 'p')
),
p AS (
  SELECT table_name,
         has_table_privilege('anon', oid, 'SELECT')     AS anon_select,
         has_table_privilege('anon', oid, 'INSERT')     AS anon_insert,
         has_table_privilege('anon', oid, 'UPDATE')     AS anon_update,
         has_table_privilege('anon', oid, 'DELETE')     AS anon_delete,
         has_table_privilege('authenticated', oid, 'UPDATE')   AS auth_update,
         has_table_privilege('authenticated', oid, 'DELETE')   AS auth_delete,
         has_table_privilege('authenticated', oid, 'TRUNCATE') AS auth_truncate,
         has_table_privilege('authenticated', oid, 'REFERENCES') AS auth_references,
         has_table_privilege('authenticated', oid, 'TRIGGER')  AS auth_trigger
    FROM t
),
v AS (
  SELECT table_name, 'anon SELECT' AS violation
    FROM p
   WHERE (table_name = 'mock_rankings' AND anon_select)
      OR (table_name <> 'mock_rankings' AND anon_select)
  UNION ALL
  SELECT table_name, 'anon INSERT'
    FROM p
   WHERE table_name <> 'mock_rankings' AND anon_insert
  UNION ALL
  SELECT table_name, 'anon UPDATE'
    FROM p
   WHERE anon_update
  UNION ALL
  SELECT table_name, 'anon DELETE'
    FROM p
   WHERE anon_delete
  UNION ALL
  SELECT table_name, 'authenticated TRUNCATE'
    FROM p
   WHERE auth_truncate
  UNION ALL
  SELECT table_name, 'authenticated REFERENCES'
    FROM p
   WHERE auth_references
  UNION ALL
  SELECT table_name, 'authenticated TRIGGER'
    FROM p
   WHERE auth_trigger
  UNION ALL
  SELECT table_name, 'authenticated UPDATE（llm_events 只该 INSERT/SELECT）'
    FROM p
   WHERE table_name = 'llm_events' AND auth_update
  UNION ALL
  SELECT table_name, 'authenticated DELETE（llm_events 只该 INSERT/SELECT）'
    FROM p
   WHERE table_name = 'llm_events' AND auth_delete
  UNION ALL
  SELECT table_name, 'authenticated DELETE（feedback 只该 INSERT/SELECT/管理员 UPDATE）'
    FROM p
   WHERE table_name = 'feedback' AND auth_delete
)
SELECT table_name, violation
  FROM v
 ORDER BY table_name, violation;
