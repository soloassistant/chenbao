-- =====================================================================
-- 晨报线上库迁移 · 单文件执行包 —— v10(trial 7d) + v17 … v24
--
-- 源提交：a50f6b6   分支：integration/20261212-batch6
-- 生成：2026-12-12   方式：git show 逐字抽取后按版本顺序拼接（未改任何语句）
--
-- ⚠️ 本包【未在生产库执行过】。它的可信度只到两步：
--      ① 每条语句与仓库迁移逐字一致（verify-apply-package.mjs 可复核）
--      ② 仓库迁移门禁 verify-db-migrations.mjs 全绿
--    不含任何一次真实执行的回执；线上到底哪些对象已在位，只能由你在控制台查。
--
-- 【执行顺序与分段】
--   1) 先跑 checks-01-before.sql（只读）。任何 FAIL 都先停下来判断，不要带着失败往下走。
--   2) 按 § 分段执行本文件：§V10 → §V17 → §V18 → §V19 → §V20 → §V21 → §V22 → §V23 → §V24。
--      一段一次。**不要整包一次性粘贴**：控制台按分号切语句，
--      DO $$ … $$ 与函数体内部的分号会被切断 ⇒ 半执行
--      （v17 源文件 3.4 节、v11 文件头都记着这个坑）。
--   3) 跑 checks-02-after.sql。末行总判定必须是 PASS。
--   4) 回贴：checks-01 的 B 段（执行前快照）、checks-02 全表、每段执行后的控制台输出。
--
-- 【幂等】
--   每段都可重跑；重跑不改已存在对象、不产生第二份对象。
--   唯一顺序约束：§V21 必须在 §V23 之前。v21 建的是零参 purge，
--   v23 用带参版本替换并 DROP 零参签名；若先 v23 再单独重跑 v21，
--   库里会多出一个零参重载 ⇒ PostgREST 调用解析歧义。
--   整包重复执行是安全的（v23 的 DROP 会把零参收掉）。
--
-- 【每段状态】已执行过 / 待执行 / 未知。依据写在段头，不猜线上状态。
--   「未知」= 仓库里没有回执，无法从代码判定；该段仍可安全重跑，执行后以自检为准。
--
-- 【本包刻意不含】
--   · v13-admin-console.sql —— v24 的前置（is_app_admin() / admin_actions）。
--     若线上缺它，§V24 的 §0 会报错停下；本包不代建，避免猜它是否已执行。
--   · v14 / v15 / v16 —— 不在本分支基线，v17 文件头登记为「已在线执行」
--     （v14 年付 7900 / v15 admin_actions+paid_order_claims RLS / v16 feedback.replied_at）。
--     v24 §1 会幂等补 replied_at，其余不代跑。
--   · v10-admin-ops.sql —— 与 v10-trial-7d 同号的历史文件，已执行，不属于本任务范围。
-- =====================================================================

-- =====================================================================
-- §V10   v10-trial-7d.sql
-- 状态：已执行过
-- 依据：2026-12-03 在生产库实测（首次 {ok:true,days:7}；二次 already；老账号 not-eligible），见源文件头部。
-- 幂等：CREATE EXTENSION/INDEX/COLUMN IF NOT EXISTS；CREATE OR REPLACE FUNCTION；REVOKE→GRANT 可重跑。
-- 说明：orders.plan_days 与唯一部分索引 orders_one_trial_per_owner 的原始来源。
-- 原文：a50f6b6:.tools/sql/v10-trial-7d.sql
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) 精确到天的时长（只对试用这类「非整月」订单有意义；历史行为不变）
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS plan_days integer;

-- 2) 一个账号只能有一条试用订单（并发下由索引原子拦截）
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_trial_per_owner
  ON public.orders (owner_id) WHERE channel = 'trial';

-- 3) 唯一领取通道：无参数 —— 天数、套餐、金额全部由服务端决定
CREATE OR REPLACE FUNCTION public.start_trial()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid       text := auth.uid()::text;
  v_order_id  text;
  v_days      integer := 7;
BEGIN
  IF v_uid IS NULL OR v_uid = '' THEN
    RAISE EXCEPTION '未登录：不能领取试用';
  END IF;

  -- 已领过试用（哪怕那条订单后来退款，也算领过 —— 试用不是可循环资源）
  IF EXISTS (SELECT 1 FROM public.orders WHERE owner_id = v_uid AND channel = 'trial') THEN
    RETURN json_build_object('ok', false, 'reason', 'already');
  END IF;

  -- 有任何历史订单（促销码 / 真实支付）就不给试用
  IF EXISTS (SELECT 1 FROM public.orders WHERE owner_id = v_uid) THEN
    RETURN json_build_object('ok', false, 'reason', 'not-eligible');
  END IF;

  v_order_id := 'trial_' || replace(gen_random_uuid()::text, '-', '');
  BEGIN
    INSERT INTO public.orders (owner_id, order_id, plan_id, channel, amount_cents, months, plan_days, status, paid_at)
    VALUES (v_uid, v_order_id, 'trial', 'trial', 0, 1, v_days, 'paid', now());
  EXCEPTION WHEN unique_violation THEN
    -- 并发双击：另一条请求已经占坑，按「已领过」如实返回
    RETURN json_build_object('ok', false, 'reason', 'already');
  END;

  RETURN json_build_object('ok', true, 'days', v_days, 'order_id', v_order_id);
END;
$$;

-- 4) 权限收口：只有登录用户可调；anon / PUBLIC 一律拒绝
REVOKE ALL ON FUNCTION public.start_trial() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_trial() TO authenticated;

-- 执行后自检：
--   A) 函数存在且 SECURITY DEFINER、零参数：
--     SELECT proname, pronargs, prosecdef FROM pg_proc WHERE proname = 'start_trial';
--     期望：1 行，pronargs = 0，prosecdef = t
--   B) 唯一索引存在：
--     SELECT indexname, indexdef FROM pg_indexes
--      WHERE tablename='orders' AND indexname='orders_one_trial_per_owner';
--   C) 权限：只有 authenticated 有 EXECUTE：
--     SELECT grantee FROM information_schema.routine_privileges WHERE routine_name='start_trial';
--     期望：authenticated（没有 PUBLIC / anon）
--   D) 列已加：
--     SELECT column_name FROM information_schema.columns
--      WHERE table_name='orders' AND column_name='plan_days';


-- =====================================================================
-- §V17   v17-v12-missing-tables.sql
-- 状态：已执行过
-- 依据：2026-12-08 上线（四表 + RLS + 五策略）；docs/授权超额-全库扫描与门禁-2026-12-08.md:3 记「今天线上执行」，:94 的 anon 全 401 实测为此后回执。
-- 幂等：CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；UNIQUE 用 DO 块查 pg_index 再 ADD。
-- 说明：§0 的自检块原样保留：整段在 /* */ 内，执行时不会跑；要单独复制到控制台时按块内说明用。
-- 原文：a50f6b6:.tools/sql/v17-v12-missing-tables.sql
-- =====================================================================

/*
-- ---------- 0-A 四张表是否存在 / 列数 / RLS 是否已开 ----------
-- 执行前期望：0 行（= 四表都不存在，本文件适用）
-- 执行后期望：4 行，col_count = support_tickets 12 / student_profiles 13 /
--            student_sessions 15 / student_facts 11，rls_enabled 全 true
SELECT c.relname              AS table_name,
       c.relrowsecurity       AS rls_enabled,
       (SELECT count(*)
          FROM information_schema.columns col
         WHERE col.table_schema = 'public'
           AND col.table_name   = c.relname) AS col_count
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relkind = 'r'
   AND c.relname IN ('support_tickets','student_profiles','student_sessions','student_facts')
 ORDER BY c.relname;

-- ---------- 0-B 逐列核对「列名 + 类型」 ----------
-- 期望：0 行（任何一行 = 该列缺失或类型与 v12 不一致）
WITH expected(tbl, col, typ) AS (VALUES
  ('support_tickets','id','uuid'),
  ('support_tickets','ticket_no','text'),
  ('support_tickets','owner_id','text'),
  ('support_tickets','request_type','text'),
  ('support_tickets','user_ref','text'),
  ('support_tickets','local_deleted_at','timestamp with time zone'),
  ('support_tickets','record_kinds','ARRAY'),
  ('support_tickets','note','text'),
  ('support_tickets','contact','text'),
  ('support_tickets','status','text'),
  ('support_tickets','created_at','timestamp with time zone'),
  ('support_tickets','updated_at','timestamp with time zone'),

  ('student_profiles','id','uuid'),
  ('student_profiles','owner_id','text'),
  ('student_profiles','grade','text'),
  ('student_profiles','system','text'),
  ('student_profiles','goal','text'),
  ('student_profiles','level','text'),
  ('student_profiles','teaching_style','text'),
  ('student_profiles','pace','text'),
  ('student_profiles','notes','text'),
  ('student_profiles','sessions_count','integer'),
  ('student_profiles','total_seconds','integer'),
  ('student_profiles','created_at','timestamp with time zone'),
  ('student_profiles','updated_at','timestamp with time zone'),

  ('student_sessions','id','uuid'),
  ('student_sessions','owner_id','text'),
  ('student_sessions','course_title','text'),
  ('student_sessions','subject','text'),
  ('student_sessions','grade','text'),
  ('student_sessions','duration_secs','integer'),
  ('student_sessions','mastered','jsonb'),
  ('student_sessions','weak_points','jsonb'),
  ('student_sessions','homework','jsonb'),
  ('student_sessions','cards','jsonb'),
  ('student_sessions','review_plan','jsonb'),
  ('student_sessions','comment','text'),
  ('student_sessions','transcript','text'),
  ('student_sessions','error_causes','jsonb'),
  ('student_sessions','created_at','timestamp with time zone'),

  ('student_facts','id','uuid'),
  ('student_facts','owner_id','text'),
  ('student_facts','kind','text'),
  ('student_facts','content','text'),
  ('student_facts','subject','text'),
  ('student_facts','topic','text'),
  ('student_facts','confidence','numeric'),
  ('student_facts','source','text'),
  ('student_facts','hits','integer'),
  ('student_facts','last_seen','timestamp with time zone'),
  ('student_facts','created_at','timestamp with time zone')
)
SELECT e.tbl, e.col, e.typ AS expected_type, c.data_type AS actual_type
  FROM expected e
  LEFT JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name   = e.tbl
   AND c.column_name  = e.col
 WHERE c.column_name IS NULL
    OR c.data_type <> e.typ
 ORDER BY e.tbl, e.col;

-- ---------- 0-C 默认值（owner_id / id / 时间列） ----------
-- 期望：id = gen_random_uuid()、owner_id = auth.uid()::text、created_at/updated_at = now()；
--       support_tickets.local_deleted_at 为 NULL（可空，无默认）
SELECT table_name, column_name, column_default, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND table_name IN ('support_tickets','student_profiles','student_sessions','student_facts')
   AND column_name IN ('id','owner_id','created_at','updated_at','local_deleted_at')
 ORDER BY table_name, column_name;

-- ---------- 0-D 索引（5 条业务索引，列序必须是这个顺序） ----------
-- 期望：5 行 ok = true；（同时探一条 gen_random_uuid 是否可用，避免建表时 42883）
WITH want(idx, tbl, frag) AS (VALUES
  ('support_tickets_owner_created_idx','support_tickets','(owner_id, created_at DESC)'),
  ('student_profiles_owner_idx','student_profiles','(owner_id)'),
  ('student_sessions_owner_time_idx','student_sessions','(owner_id, created_at DESC)'),
  ('student_facts_owner_seen_idx','student_facts','(owner_id, last_seen DESC)'),
  ('student_facts_owner_content_idx','student_facts','(owner_id, content)')
)
SELECT w.tbl, w.idx, coalesce(i.indexdef, '') ILIKE '%' || w.frag || '%' AS ok
  FROM want w
  LEFT JOIN pg_indexes i
    ON i.schemaname = 'public'
   AND i.tablename  = w.tbl
   AND i.indexname  = w.idx
 ORDER BY w.tbl, w.idx;

-- 期望：1 行 true（PG13+ 内置；若为 false 说明实例版本偏低，建表会 42883）
SELECT to_regprocedure('gen_random_uuid()') IS NOT NULL AS gen_random_uuid_available;

-- ---------- 0-E 约束：PK / ticket_no UNIQUE / student_profiles.owner_id UNIQUE ----------
-- 期望：4 行（每表一个 pkey）+ 1 行 ticket_no + 1 行 owner_id；owner_id 那行必须是 UNIQUE
SELECT c.relname AS table_name, k.conname, k.contype
  FROM pg_constraint k
  JOIN pg_class c ON c.oid = k.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public'
   AND c.relname IN ('support_tickets','student_profiles','student_sessions','student_facts')
   AND k.contype IN ('p','u')
 ORDER BY c.relname, k.contype DESC, k.conname;

-- owner_id 的唯一性单独判（与 v12 §8.5 的 DO 块同一个判据）
-- 期望：1
SELECT count(*) AS profiles_unique_owner
  FROM pg_index i
  JOIN pg_class c     ON c.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
 WHERE n.nspname = 'public'
   AND c.relname = 'student_profiles'
   AND i.indisunique
   AND i.indisvalid
   AND i.indnatts = 1
   AND a.attname = 'owner_id';

-- ---------- 0-F RLS 策略与表级权限 ----------
-- 期望 5 行：support_tickets 两条（INSERT / SELECT，只 TO authenticated），
--            student_* 各一条 own_all（ALL，TO authenticated，USING + WITH CHECK 都有 owner_id = auth.uid()::text）
SELECT tablename, policyname, cmd, array_to_string(roles, ',') AS roles, qual, with_check
  FROM pg_policies
 WHERE schemaname = 'public'
   AND tablename IN ('support_tickets','student_profiles','student_sessions','student_facts')
 ORDER BY tablename, policyname;

-- 期望：anon_select 全 false；auth_select 全 true；
--       auth_delete = support_tickets **false**（只授 INSERT/SELECT），student_* 三张 true
WITH t(name) AS (VALUES
  ('support_tickets'),('student_profiles'),('student_sessions'),('student_facts')
)
SELECT t.name,
       CASE WHEN to_regclass('public.' || t.name) IS NULL THEN NULL
            ELSE has_table_privilege('anon', 'public.' || t.name, 'SELECT') END          AS anon_select,
       CASE WHEN to_regclass('public.' || t.name) IS NULL THEN NULL
            ELSE has_table_privilege('authenticated', 'public.' || t.name, 'SELECT') END AS auth_select,
       CASE WHEN to_regclass('public.' || t.name) IS NULL THEN NULL
            ELSE has_table_privilege('authenticated', 'public.' || t.name, 'DELETE') END AS auth_delete
  FROM t
 ORDER BY t.name;

-- ---------- 0-G 总判定（跑完只看这一行：全 true 才算补成功） ----------
SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND c.relname IN ('support_tickets','student_profiles','student_sessions','student_facts')) = 4 AS tables_4,
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
      AND c.relname IN ('support_tickets','student_profiles','student_sessions','student_facts')) = 4 AS rls_4,
  (SELECT count(*) FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('support_tickets','student_profiles','student_sessions','student_facts')) = 5 AS policies_5,
  (SELECT count(*) FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename IN ('support_tickets','student_profiles','student_sessions','student_facts')
      AND indexname IN ('support_tickets_owner_created_idx','student_profiles_owner_idx',
                        'student_sessions_owner_time_idx','student_facts_owner_seen_idx',
                        'student_facts_owner_content_idx')) = 5 AS indexes_5,
  (SELECT count(*) FROM pg_index i
     JOIN pg_class c     ON c.oid = i.indrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
    WHERE n.nspname = 'public' AND c.relname = 'student_profiles'
      AND i.indisunique AND i.indisvalid AND i.indnatts = 1 AND a.attname = 'owner_id') = 1
    AS profiles_unique_owner;
*/


-- =====================================================================
-- §1. support_tickets —— 原样取自 v12 §6（v12:351-390）
--     用途：注销后「删除云端记录」的页内工单；contact / user_ref 是 PII。
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_no text NOT NULL UNIQUE,
  owner_id text NOT NULL DEFAULT auth.uid()::text,
  request_type text NOT NULL DEFAULT 'delete_cloud_records' CHECK (request_type IN ('delete_cloud_records')),
  user_ref text NOT NULL DEFAULT '',
  local_deleted_at timestamptz,
  record_kinds text[] NOT NULL DEFAULT '{}' CHECK (record_kinds <@ ARRAY['llm_events','feedback','client_errors']::text[]),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  contact text NOT NULL DEFAULT '' CHECK (char_length(contact) <= 80),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','processing','done','rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS support_tickets_insert_own ON public.support_tickets;
CREATE POLICY support_tickets_insert_own ON public.support_tickets
  FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid()::text);

DROP POLICY IF EXISTS support_tickets_select_own ON public.support_tickets;
CREATE POLICY support_tickets_select_own ON public.support_tickets
  FOR SELECT TO authenticated USING (owner_id = auth.uid()::text);

REVOKE ALL ON TABLE public.support_tickets FROM PUBLIC, anon, authenticated;
GRANT INSERT, SELECT ON TABLE public.support_tickets TO authenticated;
GRANT ALL ON TABLE public.support_tickets TO service_role;

CREATE INDEX IF NOT EXISTS support_tickets_owner_created_idx
  ON public.support_tickets (owner_id, created_at DESC);


-- =====================================================================
-- §2. student_profiles / student_sessions / student_facts —— 课堂三表
--     原样取自 v12 §8（v12:474-604）。
--     读法：db.from('student_profiles').select('*').maybeSingle() ⇒ 依赖 §2.8 的 UNIQUE(owner_id)；
--           student_facts 按 last_seen 倒序取 80 条、按 (owner_id, content) 去重插入。
-- =====================================================================

-- ---------- 2.1 ~ 2.3 建表（v12:486-531） ----------
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       TEXT        NOT NULL DEFAULT auth.uid()::text,
  grade          TEXT,
  system         TEXT,
  goal           TEXT,
  level          TEXT,
  teaching_style TEXT,
  pace           TEXT,
  notes          TEXT,
  sessions_count INTEGER     NOT NULL DEFAULT 0,
  total_seconds  INTEGER     NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.student_sessions (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      TEXT        NOT NULL DEFAULT auth.uid()::text,
  course_title  TEXT        NOT NULL DEFAULT '未命名课程',
  subject       TEXT,
  grade         TEXT,
  duration_secs INTEGER     NOT NULL DEFAULT 0,
  mastered      JSONB       NOT NULL DEFAULT '[]'::jsonb,
  weak_points   JSONB       NOT NULL DEFAULT '[]'::jsonb,
  homework      JSONB       NOT NULL DEFAULT '[]'::jsonb,
  cards         JSONB       NOT NULL DEFAULT '[]'::jsonb,
  review_plan   JSONB       NOT NULL DEFAULT '[]'::jsonb,
  comment       TEXT,
  transcript    TEXT,
  error_causes  JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.student_facts (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   TEXT        NOT NULL DEFAULT auth.uid()::text,
  kind       TEXT        NOT NULL DEFAULT 'context',
  content    TEXT        NOT NULL,
  subject    TEXT,
  topic      TEXT,
  confidence NUMERIC     NOT NULL DEFAULT 0.6,
  source     TEXT        NOT NULL DEFAULT 'class',
  hits       INTEGER     NOT NULL DEFAULT 0,
  last_seen  TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 2.4 索引（v12:533-541） ----------
CREATE INDEX IF NOT EXISTS student_profiles_owner_idx
  ON public.student_profiles (owner_id);
CREATE INDEX IF NOT EXISTS student_sessions_owner_time_idx
  ON public.student_sessions (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_seen_idx
  ON public.student_facts (owner_id, last_seen DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_content_idx
  ON public.student_facts (owner_id, content);

-- ---------- 2.5 RLS（v12:543-546） ----------
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_facts ENABLE ROW LEVEL SECURITY;

-- ---------- 2.6 策略（v12:548-564） ----------
DROP POLICY IF EXISTS student_profiles_own_all ON public.student_profiles;
CREATE POLICY student_profiles_own_all ON public.student_profiles
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()::text)
  WITH CHECK (owner_id = auth.uid()::text);

DROP POLICY IF EXISTS student_sessions_own_all ON public.student_sessions;
CREATE POLICY student_sessions_own_all ON public.student_sessions
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()::text)
  WITH CHECK (owner_id = auth.uid()::text);

DROP POLICY IF EXISTS student_facts_own_all ON public.student_facts;
CREATE POLICY student_facts_own_all ON public.student_facts
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()::text)
  WITH CHECK (owner_id = auth.uid()::text);

-- ---------- 2.7 表级权限（v12:566-573） ----------
REVOKE ALL ON TABLE public.student_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.student_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.student_facts FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_facts TO authenticated;

-- ---------- 2.8 student_profiles 补 UNIQUE(owner_id)（v12:575-604） ----------
-- 为什么幂等：PostgreSQL 没有 `ADD CONSTRAINT IF NOT EXISTS`，
--   所以先查「owner_id 上是否已有唯一索引」，没有才建。
-- ⚠️ 若线上已有重复行（同一 owner 多行），ADD CONSTRAINT 会失败
--   （duplicate key value violates unique constraint）⇒ 执行前先跑 §0-E 的第二条查询确认是 0/1。
DO $do$
BEGIN
  IF to_regclass('public.student_profiles') IS NULL THEN
    RAISE NOTICE 'student_profiles 尚不存在，跳过 UNIQUE(owner_id)';
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c     ON c.oid = i.indrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = i.indkey[0]
    WHERE c.relname = 'student_profiles'
      AND c.relnamespace = 'public'::regnamespace
      AND i.indisunique
      AND i.indisvalid
      AND i.indnatts = 1
      AND a.attname = 'owner_id'
  ) THEN
    RAISE NOTICE 'student_profiles 的 owner_id 已有唯一约束，跳过';
  ELSE
    ALTER TABLE public.student_profiles
      ADD CONSTRAINT student_profiles_owner_id_key UNIQUE (owner_id);
  END IF;
END
$do$;


-- =====================================================================
-- §3. 执行顺序、边界与已知限制（都写清楚，不留"看起来做了"）
--
-- 3.1 顺序：v17 **不依赖** v14/v15/v16 的任何对象，也不依赖 v12 的其它表。
--     单独执行本文件即可；若同一控制台批量粘贴，务必**逐条执行**（见 3.4）。
--
-- 3.2 部分已存在：某张表若已被手工建出来，`CREATE TABLE IF NOT EXISTS` 只发 NOTICE
--     **不会补列**（与 v12 §6/§8 同一口径；v12 只对 orders/feedback/llm_events 用
--     ADD COLUMN 补列）。所以执行前跑 §0-B：出 0 行才说明现有定义与 v12 一致。
--     若 0-B 有行 ⇒ 停下来人工比对，不要用本文件硬套。
--
-- 3.3 service_role：v12 §8 对三张课堂表**没有**显式 `GRANT ... TO service_role`
--     （v12 §6 对 support_tickets 有）。本文件照抄，不擅自加授 —— 平台的
--     service_role 依赖 default privileges 读表；若后台要用 service role 直读课堂表，
--     那是另一笔迁移（需先核实平台默认权限，别在本文件里猜）。
--
-- 3.4 逐条执行：WorkBuddy 控制台一条语句一次调用（v11 文件头记录的执行方式）。
--     本文件的 §0 自检块、DO 块、以及多条语句**不要一次性整段粘贴**——
--     DO 块内部的分号会被按语句切分，导致半执行。
--
-- 3.5 不建的东西（刻意的）：不重建 purge_my_h5_data_v2（已生效，正文里对
--     support_tickets 的 DELETE 有 undefined_table 兜底），不建触发器
--     （v12 对四张表没有 updated_at 自动更新，updated_at 只由写入方显式赋值），
--     不建外键（v11/v12 都没有），不建 pgcrypto（gen_random_uuid 是 PG13+ 内置）。
-- =====================================================================


-- =====================================================================
-- §4. 回滚（⚠️ 会丢数据；只在需要撤销本文件时执行）
--
-- 只 DROP 这四张表，别的对象一个都不碰：
--     DROP TABLE IF EXISTS public.student_facts;
--     DROP TABLE IF EXISTS public.student_sessions;
--     DROP TABLE IF EXISTS public.student_profiles;
--     DROP TABLE IF EXISTS public.support_tickets;
--
-- · 索引 / RLS 策略 / PK / UNIQUE 约束都随表自动删除，不需要单独 DROP。
-- · **不加 CASCADE**：若将来有别的表用外键引用它们，宁可让 DROP 失败，
--   也不要静默连带删掉别的表。
-- · 数据损失（不可恢复，本仓没有这四张表的备份通道）：
--     support_tickets —— 用户提交的注销工单正文；contact / user_ref 是 PII；
--     student_profiles / student_sessions / student_facts —— 课堂画像、逐节课小结与逐字记录、
--     老师的记忆事实（含 transcript 原文）。
-- · 回滚后线上表现 = 本文件执行前：工单提交 42P01 失败；课堂画像/记忆/小结读不到。
-- · 若只想撤销「策略/权限」而不删表，单独执行：
--     DROP POLICY IF EXISTS support_tickets_insert_own ON public.support_tickets;
--     DROP POLICY IF EXISTS support_tickets_select_own ON public.support_tickets;
--     DROP POLICY IF EXISTS student_profiles_own_all   ON public.student_profiles;
--     DROP POLICY IF EXISTS student_sessions_own_all   ON public.student_sessions;
--     DROP POLICY IF EXISTS student_facts_own_all      ON public.student_facts;
--   ⇒ 本文件的 ACL 是 REVOKE/GRANT，撤销 ACL 需按 v2 的口径反向 GRANT，别在这里顺手做。
-- =====================================================================


-- =====================================================================
-- §V18   v18-anon-select-revoke.sql
-- 状态：未知
-- 依据：源文件写的是问题现状（「线上实测 anon 仍能 SELECT feedback/llm_events/user_kv」），不是执行回执；docs 里只记「先起 v18，再由你决定是否执行」。
-- 幂等：纯 REVOKE，重复执行无副作用。
-- 说明：本段只收 anon/PUBLIC 的 SELECT，不碰任何调用方依赖。
-- 原文：a50f6b6:.tools/sql/v18-anon-select-revoke.sql
-- =====================================================================

REVOKE SELECT ON TABLE public.feedback   FROM anon, PUBLIC;
REVOKE SELECT ON TABLE public.llm_events FROM anon, PUBLIC;
REVOKE SELECT ON TABLE public.user_kv    FROM anon, PUBLIC;


-- =====================================================================
-- §V19   v19-mock-rankings.sql
-- 状态：未知
-- 依据：源文件说明「线上已有 public.mock_rankings，仓库无 DDL」——那是反推的依据，不是执行记录。
-- 幂等：CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；REVOKE→GRANT；CREATE OR REPLACE FUNCTION。
-- 说明：本段会顺带把 mock_rankings 的 ACL 收成「anon/authenticated 只 INSERT」；执行前确认无调用方依赖 anon 读它。
-- 原文：a50f6b6:.tools/sql/v19-mock-rankings.sql
-- =====================================================================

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


-- =====================================================================
-- §V20   v20-auth-write-revoke.sql
-- 状态：未知
-- 依据：源文件只记录调用面核查结论（feedback UPDATE 必须保留），没有执行回执。
-- 幂等：纯 REVOKE，重复执行无副作用。
-- 说明：收 feedback.DELETE 与 llm_events.UPDATE/DELETE；**保留** feedback.UPDATE（后台标记/回复依赖它）。
-- 原文：a50f6b6:.tools/sql/v20-auth-write-revoke.sql
-- =====================================================================

REVOKE DELETE ON TABLE public.feedback FROM authenticated;
REVOKE UPDATE, DELETE ON TABLE public.llm_events FROM authenticated;


-- =====================================================================
-- §V21   v21-v12-remaining-gaps.sql
-- 状态：未知
-- 依据：源文件写「2026-12-08 对 v12 逐对象核了线上」得到缺口清单——是勘察结果，不是执行回执。
-- 幂等：CREATE INDEX IF NOT EXISTS；CREATE OR REPLACE FUNCTION；REVOKE→GRANT。
-- 说明：⚠️ 本段的 purge_my_h5_data_v2() 是零参版本，§V23 会用带参版本替换并 DROP 零参。两段必须按序、同批执行。
-- 原文：a50f6b6:.tools/sql/v21-v12-remaining-gaps.sql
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


-- =====================================================================
-- §V22   v22-orders-plan-days.sql
-- 状态：待执行
-- 依据：源文件头部明写「本仓库没有迁移执行器，本机也没有连接串（未执行）」。
-- 幂等：ALTER TABLE … ADD COLUMN IF NOT EXISTS + COMMENT；末尾 DO 块缺列即抛异常。
-- 说明：即使 v10 已加过该列，本段也是空操作；它存在的意义是「照 v12 重建 orders 的环境不缺列」。
-- 原文：a50f6b6:.tools/sql/v22-orders-plan-days.sql
-- =====================================================================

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


-- =====================================================================
-- §V23   v23-purge-keep-ticket.sql
-- 状态：待执行
-- 依据：源文件写「需要在平台控制台执行（与 v3/v12/v21/v22 同一通道）」；事项上下文记 v23 已就绪待执行。
-- 幂等：CREATE OR REPLACE FUNCTION；DROP FUNCTION IF EXISTS 两个零参签名；REVOKE→GRANT。
-- 说明：本段执行后 purge 带 p_keep_ticket 参数，本轮工单号不会被自己的清表删掉。
-- 原文：a50f6b6:.tools/sql/v23-purge-keep-ticket.sql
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


-- =====================================================================
-- §V24   v24-support-tickets-console.sql
-- 状态：待执行
-- 依据：本分支（a50f6b6）新增；工单台迁移原编号 v22 与 v22-orders-plan-days 撞号，已改号 v24（commit 713f2f7）。
-- 幂等：前置 DO 门；CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；CREATE OR REPLACE FUNCTION；末尾 DO 自检。
-- 说明：依赖 public.is_app_admin()（v13-admin-console.sql 或 v10-admin-ops.sql 提供）与 admin_actions 表；缺则 §0 直接报错停下，本包不代建。
-- 原文：a50f6b6:.tools/sql/v24-support-tickets-console.sql
-- =====================================================================

DO $pre$
BEGIN
  IF to_regprocedure('public.is_app_admin()') IS NULL THEN
    RAISE EXCEPTION '前置缺失：public.is_app_admin() 不存在。请先执行 .tools/sql/v13-admin-console.sql（或 v10-admin-ops.sql）';
  END IF;
  IF to_regclass('public.feedback') IS NULL OR to_regclass('public.support_tickets') IS NULL THEN
    RAISE EXCEPTION '前置缺失：feedback / support_tickets 缺一张。support_tickets 见 .tools/sql/v7-support-tickets.sql';
  END IF;
END $pre$;

-- =====================================================================
-- §1. 既有表补列：feedback.replied_at
-- =====================================================================
-- 为什么必须补：后台的「已回复」判据、工单列表的「最近更新」都要这一列，
-- 而后台老代码（cloud.js fetchFeedback）读它时是「读不到就降级」——
-- 那说明线上可能是没有这列的。本文件不假设它存在，直接幂等补上，
-- 否则工单列表函数一调就 42703（整页读不到工单）。
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS replied_at timestamptz;
COMMENT ON COLUMN public.feedback.replied_at IS '最近一次客服回复时间（2026-12-09 由 v22 补列）';

-- =====================================================================
-- §2. support_agents —— 客服名单（它**不是**管理员，读不到任何个人信息表）
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.support_agents (
  uid      text PRIMARY KEY,
  note     text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),
  added_by text,
  added_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.support_agents IS
  '客服名单（最小权限角色）。只授予：工单读模型 + 回复/改状态。刻意不含 orders / user_kv / 用户手机号。';

ALTER TABLE public.support_agents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_agents FROM PUBLIC, anon, authenticated;
-- 名单只给管理员看（客服之间不需要互相看到）。客服本人是否能判定，走 is_support_agent()。
GRANT SELECT ON TABLE public.support_agents TO authenticated;
GRANT ALL ON TABLE public.support_agents TO service_role;

DROP POLICY IF EXISTS support_agents_admin_select ON public.support_agents;
CREATE POLICY support_agents_admin_select ON public.support_agents
  FOR SELECT TO authenticated USING (public.is_app_admin());

-- ---- 身份判定 -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_support_agent()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.support_agents WHERE uid = auth.uid()::text)
$$;
REVOKE ALL ON FUNCTION public.is_support_agent() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_support_agent() TO authenticated;

-- 客服台的唯一身份门：管理员或客服。两者都不是 ⇒ 一切读写函数都抛 forbidden。
CREATE OR REPLACE FUNCTION public.is_ticket_staff()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(public.is_app_admin(), false) OR coalesce(public.is_support_agent(), false)
$$;
REVOKE ALL ON FUNCTION public.is_ticket_staff() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_ticket_staff() TO authenticated;

-- =====================================================================
-- §2. ticket_replies —— 回复留存（一条工单多条回复，用户只读自己的）
-- =====================================================================
-- source + ticket_id 用「文本」而不是外键：feedback.id 是 bigint、support_tickets.id 是 uuid，
-- 一张表装两种来源只能用文本。ticket_owner 冗余存一份 —— 用户侧 RLS 判据不必回表联查，
-- 也避免「回复表能读但主表被删」时策略失效。
CREATE TABLE IF NOT EXISTS public.ticket_replies (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source         text        NOT NULL CHECK (source IN ('feedback', 'support')),
  ticket_id      text        NOT NULL,
  ticket_owner   text        NOT NULL,
  author_uid     text        NOT NULL,
  author_role    text        NOT NULL CHECK (author_role IN ('admin', 'support', 'system')),
  body           text        NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
  visible_to_user boolean    NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.ticket_replies IS
  '客服回复留存。写入只能走 support_ticket_reply()；authenticated 只有 SELECT。';

CREATE INDEX IF NOT EXISTS ticket_replies_ticket_idx
  ON public.ticket_replies (source, ticket_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ticket_replies_owner_idx
  ON public.ticket_replies (ticket_owner, created_at DESC);
CREATE INDEX IF NOT EXISTS ticket_replies_author_idx
  ON public.ticket_replies (author_uid, created_at DESC);

ALTER TABLE public.ticket_replies ENABLE ROW LEVEL SECURITY;
-- 铁律：先显式收掉 PUBLIC / anon / authenticated 的全部权限，再按需只给 SELECT。
REVOKE ALL ON TABLE public.ticket_replies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ticket_replies TO authenticated;
GRANT ALL ON TABLE public.ticket_replies TO service_role;

-- 用户读自己那条工单的回复。owner='anon' 一律不放行（匿名访客共用同一个 owner）。
DROP POLICY IF EXISTS ticket_replies_select_own ON public.ticket_replies;
CREATE POLICY ticket_replies_select_own ON public.ticket_replies
  FOR SELECT TO authenticated
  USING (ticket_owner = auth.uid() AND ticket_owner <> 'anon');

-- 客服 / 管理员读全部（含 anon 工单；那是他们干活的对象）。
DROP POLICY IF EXISTS ticket_replies_select_staff ON public.ticket_replies;
CREATE POLICY ticket_replies_select_staff ON public.ticket_replies
  FOR SELECT TO authenticated USING (public.is_ticket_staff());

-- =====================================================================
-- §3. 读模型：工单列表（两张表收成一个口径）
-- =====================================================================
-- 状态归一：support_tickets 本来就是 open/processing/done/rejected；
-- feedback.status 历史上被后台写过中文（待处理/处理中/已闭环），两种都认。
-- 返回体字段是白名单：不含 owner_id 全值（只给末 4 位便于区分）、不含手机号/邮箱/IP。
CREATE OR REPLACE FUNCTION public.support_ticket_list(
  p_source text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_limit  integer DEFAULT 200
) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_limit  integer := GREATEST(1, LEAST(coalesce(p_limit, 200), 500));
  v_source text := nullif(btrim(coalesce(p_source, '')), '');
  v_status text := nullif(btrim(coalesce(p_status, '')), '');
  v_out    json;
BEGIN
  IF NOT public.is_ticket_staff() THEN
    RAISE EXCEPTION 'forbidden：只有管理员或客服可以读工单' USING ERRCODE = '42501';
  END IF;
  IF v_source IS NOT NULL AND v_source NOT IN ('feedback', 'support') THEN
    RAISE EXCEPTION '非法来源 %（只允许 feedback / support）', v_source;
  END IF;
  IF v_status IS NOT NULL AND v_status NOT IN ('open', 'processing', 'done', 'rejected') THEN
    RAISE EXCEPTION '非法状态 %（只允许 open / processing / done / rejected）', v_status;
  END IF;

  WITH base AS (
    SELECT 'feedback'::text              AS source,
           f.id::text                    AS ticket_id,
           NULL::text                    AS ticket_no,
           coalesce(nullif(btrim(f.type), ''), '未分类') AS type,
           CASE lower(btrim(coalesce(f.status, '')))
             WHEN 'processing' THEN 'processing'
             WHEN '处理中'      THEN 'processing'
             WHEN 'done'        THEN 'done'
             WHEN '已闭环'      THEN 'done'
             WHEN 'closed'      THEN 'done'
             WHEN 'rejected'    THEN 'rejected'
             WHEN '已驳回'      THEN 'rejected'
             ELSE 'open'
           END                           AS status,
           left(coalesce(f.content, ''), 120) AS summary,
           f.owner_id                    AS owner_id,
           f.created_at                  AS created_at,
           coalesce(f.replied_at, f.created_at) AS updated_at,
           f.replied_at                  AS replied_at,
           '用户反馈'::text              AS kind_label
      FROM public.feedback f
    UNION ALL
    SELECT 'support'::text,
           t.id::text,
           t.ticket_no,
           coalesce(nullif(btrim(t.request_type), ''), 'delete_cloud_records'),
           CASE t.status
             WHEN 'processing' THEN 'processing'
             WHEN 'done'       THEN 'done'
             WHEN 'rejected'   THEN 'rejected'
             ELSE 'open'
           END,
           left(coalesce(t.note, ''), 120),
           t.owner_id,
           t.created_at,
           t.updated_at,
           NULL::timestamptz,
           '删除工单'::text
      FROM public.support_tickets t
  ),
  stat AS (
    SELECT r.source, r.ticket_id,
           count(*)         AS reply_count,
           max(r.created_at) AS last_reply_at
      FROM public.ticket_replies r
     GROUP BY 1, 2
  ),
  filtered AS (
    SELECT b.*,
           coalesce(s.reply_count, 0) AS reply_count,
           s.last_reply_at
      FROM base b
      LEFT JOIN stat s ON s.source = b.source AND s.ticket_id = b.ticket_id
     WHERE (v_source IS NULL OR b.source = v_source)
       AND (v_status IS NULL OR b.status = v_status)
     ORDER BY b.created_at DESC
     LIMIT v_limit
  )
  SELECT json_build_object(
           'rows', coalesce((
             SELECT json_agg(json_build_object(
                      'source',       x.source,
                      'ticket_id',    x.ticket_id,
                      'ticket_no',    x.ticket_no,
                      'type',         x.type,
                      'status',       x.status,
                      'summary',      x.summary,
                      'owner_hint',   right(x.owner_id, 4),
                      'kind_label',   x.kind_label,
                      'reply_count',  x.reply_count,
                      'created_at',   x.created_at,
                      'updated_at',   x.updated_at,
                      'replied_at',   x.replied_at,
                      'last_reply_at', x.last_reply_at
                    ) ORDER BY x.created_at DESC)
               FROM filtered x), '[]'::json),
           'counts', (
             SELECT json_build_object(
                      'all',        count(*),
                      'feedback',   count(*) FILTER (WHERE b.source = 'feedback'),
                      'support',    count(*) FILTER (WHERE b.source = 'support'),
                      'open',       count(*) FILTER (WHERE b.status = 'open'),
                      'processing', count(*) FILTER (WHERE b.status = 'processing'),
                      'done',       count(*) FILTER (WHERE b.status = 'done'),
                      'rejected',   count(*) FILTER (WHERE b.status = 'rejected')
                    )
               FROM base b
              WHERE (v_source IS NULL OR b.source = v_source)
           ),
           'limit',        v_limit,
           'generated_at', now()
         )
    INTO v_out;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION public.support_ticket_list(text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_ticket_list(text, text, integer) TO authenticated;

-- =====================================================================
-- §4. 读模型：工单详情（正文 + 回复串）
-- =====================================================================
CREATE OR REPLACE FUNCTION public.support_ticket_detail(
  p_source text,
  p_id     text
) RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_source  text := btrim(coalesce(p_source, ''));
  v_id      text := btrim(coalesce(p_id, ''));
  v         jsonb;
  v_replies jsonb;
BEGIN
  IF NOT public.is_ticket_staff() THEN
    RAISE EXCEPTION 'forbidden：只有管理员或客服可以读工单' USING ERRCODE = '42501';
  END IF;
  IF v_source NOT IN ('feedback', 'support') THEN
    RAISE EXCEPTION '非法来源 %（只允许 feedback / support）', v_source;
  END IF;
  IF v_id = '' THEN
    RAISE EXCEPTION '缺少工单 id';
  END IF;

  IF v_source = 'feedback' THEN
    SELECT jsonb_build_object(
             'source', 'feedback',
             'ticket_id', f.id::text,
             'ticket_no', NULL,
             'type', coalesce(nullif(btrim(f.type), ''), '未分类'),
             'status', (CASE lower(btrim(coalesce(f.status, '')))
                          WHEN 'processing' THEN 'processing'
                          WHEN '处理中' THEN 'processing'
                          WHEN 'done' THEN 'done'
                          WHEN '已闭环' THEN 'done'
                          WHEN 'closed' THEN 'done'
                          WHEN 'rejected' THEN 'rejected'
                          WHEN '已驳回' THEN 'rejected'
                          ELSE 'open' END),
             'content', f.content,
             'note', '',
             'contact', f.contact,
             'page', f.page,
             'record_kinds', '[]'::jsonb,
             'local_deleted_at', NULL,
             'user_ref', '',
             'owner_hint', right(f.owner_id, 4),
             'is_anonymous', (f.owner_id = 'anon'),
             'created_at', f.created_at,
             'updated_at', coalesce(f.replied_at, f.created_at),
             'replied_at', f.replied_at
           )
      INTO v
      FROM public.feedback f
     WHERE f.id::text = v_id;
  ELSE
    SELECT jsonb_build_object(
             'source', 'support',
             'ticket_id', t.id::text,
             'ticket_no', t.ticket_no,
             'type', t.request_type,
             'status', (CASE t.status
                          WHEN 'processing' THEN 'processing'
                          WHEN 'done' THEN 'done'
                          WHEN 'rejected' THEN 'rejected'
                          ELSE 'open' END),
             'content', t.note,
             'note', t.note,
             'contact', t.contact,
             'page', '',
             'record_kinds', to_jsonb(t.record_kinds),
             'local_deleted_at', t.local_deleted_at,
             'user_ref', (CASE WHEN coalesce(t.user_ref, '') = '' THEN ''
                               ELSE '…' || right(t.user_ref, 6) END),
             'owner_hint', right(t.owner_id, 4),
             'is_anonymous', (t.owner_id = 'anon'),
             'created_at', t.created_at,
             'updated_at', t.updated_at,
             'replied_at', NULL
           )
      INTO v
      FROM public.support_tickets t
     WHERE t.id::text = v_id;
  END IF;

  IF v IS NULL THEN
    RAISE EXCEPTION '工单不存在：%#%', v_source, v_id USING ERRCODE = 'P0002';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id,
           'body', r.body,
           'author_role', r.author_role,
           'author_hint', right(r.author_uid, 4),
           'visible_to_user', r.visible_to_user,
           'created_at', r.created_at
         ) ORDER BY r.created_at), '[]'::jsonb)
    INTO v_replies
    FROM public.ticket_replies r
   WHERE r.source = v_source AND r.ticket_id = v_id;

  RETURN jsonb_set(v, '{replies}', coalesce(v_replies, '[]'::jsonb))::json;
END $$;
REVOKE ALL ON FUNCTION public.support_ticket_detail(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_ticket_detail(text, text) TO authenticated;

-- =====================================================================
-- §5. 写：回复（留 ticket_replies + 镜像 feedback.reply + 写审计）
-- =====================================================================
-- 为什么镜像 feedback.reply：用户端「我的 - 我的反馈」读的是 feedback.reply
-- （feedback_select_own 策略早就存在）。回复表是**新增**的留存，不改老读法 ——
-- 老客户端即使不认识 ticket_replies，也能看到最后一次答复，不会因为上新而失联。
-- 回复不改状态：状态是操作员显式动作，藏在「回复」里改状态会让审计看不懂。
CREATE OR REPLACE FUNCTION public.support_ticket_reply(
  p_source text,
  p_id     text,
  p_body   text
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_source text := btrim(coalesce(p_source, ''));
  v_id     text := btrim(coalesce(p_id, ''));
  v_body   text := btrim(coalesce(p_body, ''));
  v_owner  text;
  v_role   text;
  v_reply  bigint;
  v_visible boolean;
  v_at     timestamptz := now();
BEGIN
  IF NOT public.is_ticket_staff() THEN
    RAISE EXCEPTION 'forbidden：只有管理员或客服可以回复工单' USING ERRCODE = '42501';
  END IF;
  IF v_source NOT IN ('feedback', 'support') THEN
    RAISE EXCEPTION '非法来源 %（只允许 feedback / support）', v_source;
  END IF;
  IF v_id = '' THEN
    RAISE EXCEPTION '缺少工单 id';
  END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 2000 THEN
    RAISE EXCEPTION '回复内容必须是 1~2000 字（当前 %）', char_length(v_body);
  END IF;

  IF v_source = 'feedback' THEN
    SELECT owner_id INTO v_owner FROM public.feedback WHERE id::text = v_id;
  ELSE
    SELECT owner_id INTO v_owner FROM public.support_tickets WHERE id::text = v_id;
  END IF;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION '工单不存在：%#%', v_source, v_id USING ERRCODE = 'P0002';
  END IF;

  v_role := CASE WHEN public.is_app_admin() THEN 'admin' ELSE 'support' END;
  -- 匿名工单（owner='anon'）的回复不进用户可见区：匿名访客共用一个 owner，
  -- 放行等于让所有匿名访客互读（2026-10-23 client_errors 的老坑）。
  v_visible := (v_owner <> 'anon');

  INSERT INTO public.ticket_replies (source, ticket_id, ticket_owner, author_uid, author_role, body, visible_to_user)
  VALUES (v_source, v_id, v_owner, coalesce(auth.uid()::text, 'system'), v_role, v_body, v_visible)
  RETURNING id INTO v_reply;

  IF v_source = 'feedback' THEN
    UPDATE public.feedback
       SET reply = v_body, replied_at = v_at
     WHERE id::text = v_id;
  ELSE
    UPDATE public.support_tickets
       SET updated_at = v_at
     WHERE id::text = v_id;
  END IF;

  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (coalesce(auth.uid()::text, 'system'),
          'ticket_reply',
          v_source || ':' || v_id,
          jsonb_build_object('reply_id', v_reply, 'chars', char_length(v_body),
                             'role', v_role, 'visible_to_user', v_visible));

  RETURN json_build_object('ok', true, 'reply_id', v_reply, 'replied_at', v_at,
                           'author_role', v_role, 'visible_to_user', v_visible);
END $$;
REVOKE ALL ON FUNCTION public.support_ticket_reply(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_ticket_reply(text, text, text) TO authenticated;

-- =====================================================================
-- §6. 写：改状态（写审计，不改正文）
-- =====================================================================
CREATE OR REPLACE FUNCTION public.support_ticket_set_status(
  p_source text,
  p_id     text,
  p_status text
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_source text := btrim(coalesce(p_source, ''));
  v_id     text := btrim(coalesce(p_id, ''));
  v_status text := lower(btrim(coalesce(p_status, '')));
  v_from   text;
BEGIN
  IF NOT public.is_ticket_staff() THEN
    RAISE EXCEPTION 'forbidden：只有管理员或客服可以改工单状态' USING ERRCODE = '42501';
  END IF;
  IF v_source NOT IN ('feedback', 'support') THEN
    RAISE EXCEPTION '非法来源 %（只允许 feedback / support）', v_source;
  END IF;
  IF v_status NOT IN ('open', 'processing', 'done', 'rejected') THEN
    RAISE EXCEPTION '非法状态 %（只允许 open / processing / done / rejected）', v_status;
  END IF;

  IF v_source = 'feedback' THEN
    SELECT (CASE lower(btrim(coalesce(f.status, '')))
              WHEN 'processing' THEN 'processing'
              WHEN '处理中' THEN 'processing'
              WHEN 'done' THEN 'done'
              WHEN '已闭环' THEN 'done'
              WHEN 'closed' THEN 'done'
              WHEN 'rejected' THEN 'rejected'
              WHEN '已驳回' THEN 'rejected'
              ELSE 'open' END)
      INTO v_from
      FROM public.feedback f
     WHERE f.id::text = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '工单不存在：%#%', v_source, v_id USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.feedback SET status = v_status WHERE id::text = v_id;
  ELSE
    SELECT t.status INTO v_from FROM public.support_tickets t WHERE t.id::text = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION '工单不存在：%#%', v_source, v_id USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.support_tickets
       SET status = v_status, updated_at = now()
     WHERE id::text = v_id;
  END IF;

  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (coalesce(auth.uid()::text, 'system'),
          'ticket_status',
          v_source || ':' || v_id,
          jsonb_build_object('from', v_from, 'to', v_status));

  RETURN json_build_object('ok', true, 'from', v_from, 'status', v_status);
END $$;
REVOKE ALL ON FUNCTION public.support_ticket_set_status(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_ticket_set_status(text, text, text) TO authenticated;

-- =====================================================================
-- §7. 客服名单管理（只有管理员能调，改动全部写审计）
-- =====================================================================
CREATE OR REPLACE FUNCTION public.support_agent_list()
RETURNS json
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v json;
BEGIN
  IF NOT public.is_app_admin() THEN
    RAISE EXCEPTION 'forbidden：只有管理员可以查看客服名单' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(json_agg(json_build_object(
           'uid', a.uid,
           'email', u.email,
           'note', a.note,
           'added_at', a.added_at,
           'reply_count', (SELECT count(*) FROM public.ticket_replies r WHERE r.author_uid = a.uid)
         ) ORDER BY a.added_at DESC), '[]'::json)
    INTO v
    FROM public.support_agents a
    LEFT JOIN auth.users u ON u.id::text = a.uid;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.support_agent_list() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agent_list() TO authenticated;

CREATE OR REPLACE FUNCTION public.support_agent_add(
  p_email text,
  p_note  text DEFAULT ''
) RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_note  text := btrim(coalesce(p_note, ''));
  v_uid   text;
BEGIN
  IF NOT public.is_app_admin() THEN
    RAISE EXCEPTION 'forbidden：只有管理员可以授予客服权限' USING ERRCODE = '42501';
  END IF;
  IF v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION '邮箱不合法：%', coalesce(p_email, '');
  END IF;
  IF char_length(v_note) > 200 THEN
    RAISE EXCEPTION '备注最多 200 字';
  END IF;

  -- 必须是**已经存在**的账号：先让对方用这个邮箱登录一次晨报，再授权。
  SELECT id::text INTO v_uid FROM auth.users WHERE lower(email) = v_email LIMIT 1;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION '库里没有这个邮箱的账号：%。先让对方用该邮箱登录一次晨报，再回来授权', v_email;
  END IF;
  IF EXISTS (SELECT 1 FROM public.app_admins WHERE uid = v_uid) THEN
    RAISE EXCEPTION '该账号已在 app_admins 里（全量权限），不需要也不应该再加客服角色';
  END IF;

  INSERT INTO public.support_agents (uid, note, added_by)
  VALUES (v_uid, v_note, coalesce(auth.uid()::text, 'system'))
  ON CONFLICT (uid) DO UPDATE SET note = EXCLUDED.note;

  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (coalesce(auth.uid()::text, 'system'), 'support_agent_add', v_uid,
          jsonb_build_object('email', v_email, 'note', v_note));

  RETURN json_build_object('ok', true, 'uid', v_uid, 'email', v_email);
END $$;
REVOKE ALL ON FUNCTION public.support_agent_add(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agent_add(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.support_agent_remove(p_uid text)
RETURNS json
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid text := btrim(coalesce(p_uid, ''));
BEGIN
  IF NOT public.is_app_admin() THEN
    RAISE EXCEPTION 'forbidden：只有管理员可以撤销客服权限' USING ERRCODE = '42501';
  END IF;
  IF v_uid = '' THEN
    RAISE EXCEPTION '缺少 uid';
  END IF;
  DELETE FROM public.support_agents WHERE uid = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION '该 uid 不在客服名单里：%', v_uid;
  END IF;

  INSERT INTO public.admin_actions (actor, action, target, payload)
  VALUES (coalesce(auth.uid()::text, 'system'), 'support_agent_remove', v_uid, '{}'::jsonb);

  RETURN json_build_object('ok', true, 'uid', v_uid);
END $$;
REVOKE ALL ON FUNCTION public.support_agent_remove(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.support_agent_remove(text) TO authenticated;

-- =====================================================================
-- §8. 自检：权限没收到位就整体报错（本段是事务里的最后一道门）
-- =====================================================================
-- 注意：控制台整包执行时，前面的语句已提交；本段报错不会回滚它们。
-- 所以每条 REVOKE/GRANT 都紧跟在自己的 CREATE 后面，本段只负责**把问题说出来**，
-- 让人按报错补，而不是把权限问题留到越权实测那天才发现。
DO $check$
DECLARE bad text[] := ARRAY[]::text[];
BEGIN
  -- 表级：anon 对新表不该有任何权限；authenticated 不该有写权限
  IF has_table_privilege('anon', 'public.support_agents', 'SELECT')
     OR has_table_privilege('anon', 'public.support_agents', 'INSERT')
     OR has_table_privilege('anon', 'public.support_agents', 'UPDATE')
     OR has_table_privilege('anon', 'public.support_agents', 'DELETE') THEN
    bad := bad || 'support_agents：anon 仍持权限'::text;
  END IF;
  IF has_table_privilege('anon', 'public.ticket_replies', 'SELECT')
     OR has_table_privilege('anon', 'public.ticket_replies', 'INSERT') THEN
    bad := bad || 'ticket_replies：anon 仍持权限'::text;
  END IF;
  IF has_table_privilege('authenticated', 'public.ticket_replies', 'INSERT')
     OR has_table_privilege('authenticated', 'public.ticket_replies', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.ticket_replies', 'DELETE') THEN
    bad := bad || 'ticket_replies：authenticated 仍有写权限（写应只走函数）'::text;
  END IF;
  IF NOT has_table_privilege('authenticated', 'public.ticket_replies', 'SELECT') THEN
    bad := bad || 'ticket_replies：authenticated 读不到（用户看不到回复）'::text;
  END IF;
  IF has_table_privilege('authenticated', 'public.support_agents', 'INSERT')
     OR has_table_privilege('authenticated', 'public.support_agents', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.support_agents', 'DELETE') THEN
    bad := bad || 'support_agents：authenticated 能改名单（应只走函数）'::text;
  END IF;

  -- 函数级：PUBLIC / anon 不得 EXECUTE；authenticated 必须能调
  IF has_function_privilege('anon', 'public.support_ticket_list(text,text,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_ticket_detail(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_ticket_reply(text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_ticket_set_status(text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_agent_list()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_agent_add(text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.support_agent_remove(text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.is_support_agent()', 'EXECUTE') THEN
    bad := bad || 'anon 仍可执行工单函数'::text;
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.support_ticket_list(text,text,integer)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.support_ticket_reply(text,text,text)', 'EXECUTE') THEN
    bad := bad || 'authenticated 调不动工单函数（GRANT 漏了）'::text;
  END IF;

  -- RLS 与策略
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ticket_replies'::regclass) THEN
    bad := bad || 'ticket_replies 没开 RLS'::text;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.support_agents'::regclass) THEN
    bad := bad || 'support_agents 没开 RLS'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ticket_replies'
                   AND policyname = 'ticket_replies_select_own') THEN
    bad := bad || '缺策略 ticket_replies_select_own（用户读自己的回复）'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ticket_replies'
                   AND policyname = 'ticket_replies_select_staff') THEN
    bad := bad || '缺策略 ticket_replies_select_staff（客服读全部）'::text;
  END IF;

  IF array_length(bad, 1) > 0 THEN
    RAISE EXCEPTION '自检失败（% 项）：%', array_length(bad, 1), array_to_string(bad, '；');
  END IF;
  RAISE NOTICE 'v22 自检通过：新对象权限已收口、RLS 与策略就位、工单函数仅 authenticated 可调';
END $check$;


-- =====================================================================
-- 包尾 · 回滚索引（都不自动执行；只在确需撤销时手工取用）
--
--   本包没有「一键回滚」：9 段里 6 段是 REVOKE/GRANT 与 CREATE OR REPLACE，
--   回滚它们等于把权限重新开大 / 把函数退回旧版本 —— 那本身就是一次风险动作。
--   逐段回滚语句在各源文件头部（.tools/sql/v*.sql），此处只给索引：
--
--   §V10 ｜ DROP FUNCTION public.start_trial(); 再 DROP COLUMN plan_days
--         ｜ 但前端固定读 plan_days ⇒ 必须同时回滚前端（v22 源文件 §4 有完整顺序）
--   §V17 ｜ DROP TABLE 四张（support_tickets / student_*）—— 会丢工单与课堂画像，不加 CASCADE
--   §V18 ｜ GRANT SELECT … TO anon（只在排障时；恢复即重新打开匿名读面）
--   §V19 ｜ DROP FUNCTION mock_rank_percentile / DROP TABLE mock_rankings —— 会丢全部排名样本
--   §V20 ｜ GRANT DELETE ON feedback / GRANT UPDATE,DELETE ON llm_events TO authenticated
--   §V21 ｜ DROP INDEX 三条；函数回滚不给自动脚本（会把已清数据"恢复"成残留）
--   §V22 ｜ 不单独回滚（只加列；回滚需连带 §V10 与前端）
--   §V23 ｜ 不提供回滚：回滚等于恢复「清表删掉本轮回执」的缺陷
--   §V24 ｜ 只 DROP 新增两表（support_agents / ticket_replies）与 7 个函数；
--         ｜ 会丢客服名单与全部回复留存
--
--   任何回滚都先跑 checks-02-after.sql 留一份「回滚前状态」，再动手。
-- =====================================================================
