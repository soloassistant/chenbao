-- =====================================================================
-- 只读授权扫描（2026-12-08）—— 全库表级 ACL 实况
--
-- 用途：回答「平台默认把 ALL 授给 authenticated/anon 这个坑到底存在多久、
--       有多少张表带着超额权限」。**本文件全部是 SELECT，不含任何 DDL/DCL**；
--       最坏情况是查到一堆行，不会改动任何对象的权限。
--
-- 执行位置：WorkBuddy「应用数据库」控制台，**用 service role 连接**
--   （本机没有 psql / 连接串 / service key，REST 也读不到 information_schema，
--     所以这一步只能由有控制台权限的人跑：见 docs/授权超额-全库扫描与门禁-2026-12-08.md）
-- 执行方式：逐块粘（0 → 6），把每块结果贴回来。不要整段粘 —— 分块结果才好对照。
--
-- 读法：
--   Q1 = 需求原文要的清单（information_schema.role_table_grants）
--   Q2 = 逐表权限矩阵（含 TRUNCATE / REFERENCES / TRIGGER，**重点看这一块**）
--   Q3 = service_role 单独一面（上一轮复验没覆盖的那块）
--   Q4 = relacl 原文（ACL 的 ground truth；Q1 可能因"grantor/grantee 不在当前启用角色里"少行）
--   Q5 = pg_default_acl（**根因证据**：平台是不是给新建对象设了默认授权）
-- =====================================================================


-- ---------------------------------------------------------------------
-- Q0. 身份与角色自检（先确认你真的是 service role，且三个客户端角色存在）
-- ---------------------------------------------------------------------
select current_user                         as current_user,
       session_user                         as session_user,
       (select rolsuper from pg_roles where rolname = current_user)     as is_superuser,
       (select rolbypassrls from pg_roles where rolname = current_user) as bypassrls;

select rolname, rolcanlogin, rolbypassrls, rolsuper
from pg_roles
where rolname in ('anon', 'authenticated', 'service_role', 'postgres', 'supabase_admin')
order by rolname;


-- ---------------------------------------------------------------------
-- Q1. 需求原文口径：public schema 下 grantee ∈ (authenticated, anon) 的表与权限
--     ⚠️ 这一视图只显示「grantor 或 grantee 是当前启用角色」的行，
--        所以 Q4 的 relacl 才是判 PUBLIC(0) 与其它 grantor 的 ground truth。
-- ---------------------------------------------------------------------
select table_schema, table_name, grantee, privilege_type, is_grantable
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('authenticated', 'anon')
order by table_name, grantee, privilege_type;


-- ---------------------------------------------------------------------
-- Q2. 逐表权限矩阵 + 判定（含 TRUNCATE / REFERENCES / TRIGGER）
--     has_table_privilege 对**表属主**恒为 true（属主天然有全部权限），
--     所以 service_role 若就是属主，它那一列全 true 属正常，不代表被 GRANT 过。
-- ---------------------------------------------------------------------
with t as (
  select c.oid, c.relname::text as table_name
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')          -- 普通表 + 分区表
),
m as (
  select table_name,
         has_table_privilege('authenticated', oid, 'SELECT')     as auth_select,
         has_table_privilege('authenticated', oid, 'INSERT')     as auth_insert,
         has_table_privilege('authenticated', oid, 'UPDATE')     as auth_update,
         has_table_privilege('authenticated', oid, 'DELETE')     as auth_delete,
         has_table_privilege('authenticated', oid, 'TRUNCATE')   as auth_trunc,
         has_table_privilege('authenticated', oid, 'REFERENCES') as auth_refs,
         has_table_privilege('authenticated', oid, 'TRIGGER')    as auth_trig,
         has_table_privilege('anon', oid, 'SELECT')              as anon_select,
         has_table_privilege('anon', oid, 'INSERT')              as anon_insert,
         has_table_privilege('anon', oid, 'UPDATE')              as anon_update,
         has_table_privilege('anon', oid, 'DELETE')              as anon_delete,
         has_table_privilege('anon', oid, 'TRUNCATE')            as anon_trunc,
         has_table_privilege('anon', oid, 'REFERENCES')          as anon_refs,
         has_table_privilege('anon', oid, 'TRIGGER')             as anon_trig,
         has_table_privilege('service_role', oid, 'SELECT')      as svc_select,
         has_table_privilege('service_role', oid, 'INSERT')      as svc_insert,
         has_table_privilege('service_role', oid, 'UPDATE')      as svc_update,
         has_table_privilege('service_role', oid, 'DELETE')      as svc_delete
  from t
)
select m.*,
       case
         when auth_trunc or auth_refs or auth_trig or anon_trunc or anon_refs or anon_trig
           then '① 带 TRUNCATE/REFERENCES/TRIGGER（超额）'
         when anon_update or anon_delete
           then '② 匿名可改删'
         when auth_update or auth_delete
           then '③ 登录可改删（核对业务是否需要）'
         else '④ 仅读或无客户端权限'
       end as verdict
from m
order by verdict, table_name;


-- ---------------------------------------------------------------------
-- Q2b. 汇总：有超额位的表数 / public 表总数
-- ---------------------------------------------------------------------
with t as (
  select c.oid
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p')
)
select count(*) as public_tables,
       count(*) filter (
         where has_table_privilege('authenticated', oid, 'TRUNCATE')
            or has_table_privilege('authenticated', oid, 'REFERENCES')
            or has_table_privilege('authenticated', oid, 'TRIGGER')
            or has_table_privilege('anon', oid, 'TRUNCATE')
            or has_table_privilege('anon', oid, 'REFERENCES')
            or has_table_privilege('anon', oid, 'TRIGGER')
       ) as tables_with_dangerous_bits,
       count(*) filter (where has_table_privilege('anon', oid, 'SELECT')) as anon_can_select,
       count(*) filter (where has_table_privilege('anon', oid, 'INSERT')) as anon_can_insert,
       count(*) filter (where has_table_privilege('anon', oid, 'UPDATE')) as anon_can_update,
       count(*) filter (where has_table_privilege('anon', oid, 'DELETE')) as anon_can_delete
from t;


-- ---------------------------------------------------------------------
-- Q3. service_role 的授权行（上一轮复验没覆盖的一面）
-- ---------------------------------------------------------------------
select table_schema, table_name, grantee, privilege_type, is_grantable
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee = 'service_role'
order by table_name, privilege_type;


-- ---------------------------------------------------------------------
-- Q4. relacl 原文（ground truth；PUBLIC 的授权在这里显示成 grantee=0）
--     aclitem 字母：r=SELECT w=UPDATE a=INSERT d=DELETE D=TRUNCATE x=REFERENCES t=TRIGGER
--     `=r/postgres` 这种**没有角色名**的条目就是 PUBLIC 的授权。
-- ---------------------------------------------------------------------
select c.relname::text as table_name,
       c.relacl::text   as relacl,
       pg_get_userbyid(c.relowner) as owner
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind in ('r', 'p')
order by c.relname;


-- ---------------------------------------------------------------------
-- Q5. pg_default_acl —— 平台是否对**新建对象**设了默认授权（根因证据）
--     defaclrole = 谁设的；defaclacl 里出现 authenticated=arwdDxt 就是「新建即 ALL」的来源。
-- ---------------------------------------------------------------------
select pg_get_userbyid(d.defaclrole) as set_by,
       n.nspname                     as schema_name,
       d.defaclobjtype               as objtype,   -- r=表 S=序列 f=函数 n=schema
       d.defaclacl::text             as default_acl
from pg_default_acl d
join pg_namespace n on n.oid = d.defaclnamespace
order by 1, 2, 3;
