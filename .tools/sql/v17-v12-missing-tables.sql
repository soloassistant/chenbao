-- =====================================================================
-- v17-v12-missing-tables.sql —— 只补 v12 漏建的四张表（2026-12-08）
--
-- 背景（一句话）：线上 v12 是**部分执行** —— §6 support_tickets 与 §8
--   student_profiles / student_sessions / student_facts 四张表在生产**不存在**，
--   v12 的其余对象（orders / feedback / client_errors / llm_events / user_kv /
--   app_secrets / paid_order_claims / promo_codes / promo_redemptions /
--   log_client_error / purge_my_h5_data_v2）已生效。
--   ⇒ 工单提交 `db.from('support_tickets').insert(...)` 直接 42P01（relation does not exist）；
--   ⇒ 课堂画像 `db.from('student_profiles').select('*').maybeSingle()` 整页取不到
--     （src/classroom/js/app.js:470），记忆/课程小结同理。
--
-- 本文件**只做一件事**：把 v12 里这四张表的定义原样补建出来。
--   不重建 v12 的其它对象、不改 v14/v15/v16、不写数据回填、不建函数/类型/序列/触发器。
--
-- 【证据边界】「四张表在生产不存在」来自 2026-12-08 的任务背景与 v12 执行记录，
--   **本次没有连生产库核对**（本机无数据库凭据，且约束要求不执行任何线上语句）。
--   ⇒ 执行前请先跑 §0-A：**0 行**（四表全缺）才是本文件的适用前提；
--     若表已存在，`CREATE TABLE IF NOT EXISTS` 只发 NOTICE 跳过，**不会改它**（见 §3）。
--
-- 顺序与编号（对齐线上已执行的序列）：
--   · 本分支基线 263abe8 的 .tools/sql 只到 v13；v14-paid-yearly-amount-7900 /
--     v15-admin-actions-rls / v16-feedback-replied-at 在分支 fix/backend-p1-20261208
--     （3e62993）且**已在线执行**（v14 年付 7900；v15 admin_actions / paid_order_claims RLS；
--     v16 feedback.replied_at）。
--   · 所以本文件编号取 **v17**（承接线上 v16），不是 v14。本地文件编号出现 v14~v16 空档
--     是**有意的**：它们不在本基线里，也**不由本文件代跑**。
--   · 命名规则：v<NN>-<slug>.sql，NN 单调递增；v10 历史上是两个文件
--     （v10-admin-ops / v10-trial-7d，均已执行），此后一号一文件。
--
-- 幂等性（可重跑，第二次跑不应报错、不应改动已有对象）：
--   · CREATE TABLE IF NOT EXISTS ×4；CREATE INDEX IF NOT EXISTS ×5；
--   · 策略一律 `DROP POLICY IF EXISTS` → `CREATE POLICY`（v7 的教训：没有 DROP 会炸在策略上）；
--   · ACL 是 REVOKE → GRANT，天然可重跑；
--   · UNIQUE(owner_id) 用 DO 块先查 pg_index 再 ADD CONSTRAINT（PostgreSQL 没有
--     `ADD CONSTRAINT IF NOT EXISTS`）。
--
-- 来源（逐段可追到 v12 的行号；v12 原文**一个字都没改**）：
--   §1 support_tickets ........... v12-cloud-rls-and-ddl.sql:351-390（§6）
--   §2.1 student_profiles ........ v12:486-499
--   §2.2 student_sessions ........ v12:501-517
--   §2.3 student_facts ........... v12:519-531
--   §2.4 索引 .................... v12:533-541
--   §2.5 RLS ..................... v12:543-546
--   §2.6 策略 .................... v12:548-564
--   §2.7 表级权限 ................ v12:566-573
--   §2.8 UNIQUE(owner_id) DO 块 .. v12:575-604
--   v12 对这四张表**没有**触发器、没有外键、没有自定义类型/序列/函数 ⇒ 本文件也不建。
--   唯一的隐式依赖是平台内置的 `auth.uid()` 与 PG13+ 内置的 `gen_random_uuid()`
--   （v1~v13 全程没有 CREATE EXTENSION pgcrypto ⇒ 线上必须已是 PG13+；§0-D 有一条只读探针）。
-- =====================================================================


-- =====================================================================
-- §0. 只读自检（整段包在 /* */ 里 ⇒ 本文件执行时**不会跑它**）
--     用法：把 /* 与 */ 之间的语句逐条复制到控制台单独跑（都是 SELECT，不写任何东西）。
--     判据：执行前 0-A 出 0 行；执行后 0-A~0-F 符合期望、0-B 出 0 行、0-G 全 true。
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
