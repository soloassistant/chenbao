-- v18-anon-select-revoke.sql —— 收回三张表的 anon SELECT（2026-12-08，P1-7）
--
-- 【问题】
--   线上实测 anon 仍能 SELECT：feedback / llm_events / user_kv。
--   三张表都没有 anon 策略，RLS 会把行过滤成 0，所以没有数据泄露；
--   但授权面不该开——anon 本来就不该有这张表的读权限。
--
-- 【为什么现在只做这一批】
--   feedback / llm_events 的 authenticated UPDATE / DELETE 牵涉后台直接写 feedback
--   （chenbao-admin/assets/cloud.js:311 / 469），不能盲收；先只收 anon SELECT，
--   这三条没有任何调用方依赖。
--
-- 【幂等】
--   REVOKE 重复执行无副作用；对不存在的角色/权限也不报错（角色必须存在）。
--
-- 【执行后自检】
--   SELECT c.relname, has_table_privilege('anon', c.oid, 'SELECT') AS anon_select
--     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
--    WHERE n.nspname='public' AND c.relname IN ('feedback','llm_events','user_kv');
--   期望：三行 anon_select = false。
--
-- 【回滚】
--   GRANT SELECT ON TABLE public.feedback, public.llm_events, public.user_kv TO anon;
--   —— 只应作为排障手段，恢复即重新打开匿名读面。

REVOKE SELECT ON TABLE public.feedback   FROM anon, PUBLIC;
REVOKE SELECT ON TABLE public.llm_events FROM anon, PUBLIC;
REVOKE SELECT ON TABLE public.user_kv    FROM anon, PUBLIC;
