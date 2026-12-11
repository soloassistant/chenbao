-- v19-mock-rankings.sql —— 把线上 mock_rankings 反推成迁移（2026-12-08，P1-7）
--
-- 【问题】
--   线上有 public.mock_rankings，但 .tools/sql 里**没有任何 DDL**。
--   src/services/mockRank.ts 依赖它做匿名模考排名；换环境重建时这张表会直接缺，
--   排名功能静默返回 null。这不是权限问题，是「线上对象没有代码来源」。
--
-- 【本文件做什么】
--   按 2026-12-08 线上结构反推：建表 + 索引 + RLS + INSERT 策略 + 授权 + 百分位函数。
--   设计意图（src/services/mockRank.ts:5-6）保持不变：
--     · 只允许 INSERT，没有 SELECT 策略；
--     · 百分位由 SECURITY DEFINER 函数在服务端算，只返回一个数字。
--
-- 【线上原结构（反推依据）】
--   id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY
--   exam_system text NOT NULL, subject text NOT NULL
--   score integer NOT NULL CHECK 0..1000
--   total integer NOT NULL CHECK 1..200
--   created_at timestamptz NOT NULL DEFAULT now()
--   CHECK: exam_system 1..32 / subject 1..64
--   INDEX: mock_rankings_bucket_idx (exam_system, subject, score)
--   POLICY: mock_rankings_insert FOR INSERT TO anon, authenticated WITH CHECK (true)
--   ACL 目标: anon/authenticated 仅 INSERT；service_role ALL；PUBLIC 无
--
-- 【注意：本文件同时收 ACL】
--   CREATE TABLE IF NOT EXISTS 在已有库上不重建表；后面的 REVOKE/GRANT 会把线上
--   当前多出来的 anon SELECT、authenticated TRUNCATE/REFERENCES/TRIGGER 收掉。
--   因此**执行前**先确认：没有任何调用方依赖 anon 读 mock_rankings。
--   代码里只有 insert 和 RPC，RPC 是 SECURITY DEFINER，不依赖客户端 SELECT。
--
-- 【幂等】
--   CREATE TABLE / INDEX IF NOT EXISTS；DROP POLICY IF EXISTS + CREATE POLICY；
--   REVOKE/GRANT 可重跑；函数 CREATE OR REPLACE。
--
-- 【执行后自检】
--   A) 表/索引/策略：
--      SELECT to_regclass('public.mock_rankings');
--      SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='mock_rankings';
--      期望：mock_rankings / mock_rankings_pkey + mock_rankings_bucket_idx
--   B) 策略只有 INSERT：
--      SELECT policyname, cmd, array_to_string(roles, ','), qual, with_check
--        FROM pg_policies WHERE schemaname='public' AND tablename='mock_rankings';
--      期望：mock_rankings_insert / INSERT / anon,authenticated / qual NULL / with_check true
--   C) 授权面：
--      SELECT grantee, string_agg(privilege_type, ',') FROM information_schema.role_table_grants
--       WHERE table_schema='public' AND table_name='mock_rankings'
--         AND grantee IN ('anon','authenticated','PUBLIC') GROUP BY grantee;
--      期望：anon=INSERT，authenticated=INSERT，PUBLIC 无。
--
-- 【回滚】
--   DROP FUNCTION IF EXISTS public.mock_rank_percentile(text,text,integer);
--   DROP TABLE IF EXISTS public.mock_rankings;
--   —— 会丢全部匿名排名样本，且排名功能回到「线上有表、仓库无来源」状态。

CREATE TABLE IF NOT EXISTS public.mock_rankings (
  id          bigint      GENERATED ALWAYS AS IDENTITY,
  exam_system text        NOT NULL,
  subject     text        NOT NULL,
  score       integer     NOT NULL,
  total       integer     NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mock_rankings_pkey PRIMARY KEY (id),
  CONSTRAINT mock_rankings_system_chk CHECK (char_length(exam_system) BETWEEN 1 AND 32),
  CONSTRAINT mock_rankings_subject_chk CHECK (char_length(subject) BETWEEN 1 AND 64),
  CONSTRAINT mock_rankings_score_chk CHECK (score BETWEEN 0 AND 1000),
  CONSTRAINT mock_rankings_total_chk CHECK (total BETWEEN 1 AND 200)
);

CREATE INDEX IF NOT EXISTS mock_rankings_bucket_idx
  ON public.mock_rankings (exam_system, subject, score);

ALTER TABLE public.mock_rankings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mock_rankings_insert ON public.mock_rankings;
CREATE POLICY mock_rankings_insert ON public.mock_rankings
  FOR INSERT TO anon, authenticated
  WITH CHECK (true);

-- 平台建表默认会给客户端 ALL；先全收，再只授 INSERT。
REVOKE ALL ON TABLE public.mock_rankings FROM PUBLIC, anon, authenticated;
GRANT INSERT ON TABLE public.mock_rankings TO anon, authenticated;
GRANT ALL ON TABLE public.mock_rankings TO service_role;

CREATE OR REPLACE FUNCTION public.mock_rank_percentile(
  p_system text,
  p_subject text,
  p_score integer
)
RETURNS TABLE(pct integer, sample integer)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
  select case
           when count(*) < 5 then null
           else round(100.0 * count(*) filter (where score <= p_score) / count(*))::int
         end as pct,
         count(*)::int as sample
    from public.mock_rankings
   where exam_system = p_system
     and subject = p_subject
$function$;

REVOKE ALL ON FUNCTION public.mock_rank_percentile(text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mock_rank_percentile(text, text, integer)
  TO anon, authenticated, service_role;
