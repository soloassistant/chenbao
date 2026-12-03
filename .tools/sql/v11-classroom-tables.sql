-- =====================================================================
-- 晨报课堂 · 数据表（2026-11-27）
--
-- 背景：学习页的「课堂」原先是跳到外部产品（灵犀课堂）。现在把它的代码复制进本仓
--   （src/classroom/），云环境改接**晨报自己的**（endpoint + publishableKey）⇒
--   课堂用的就是晨报账号、晨报云环境的 LLM、晨报账号空间的数据 ⇒ 这才是"只属于晨报的课堂"。
--
-- 这三张表就是课堂用到的全部持久化对象（从课堂代码里逐条核出来的列）：
--   student_profiles — 学生画像（学段/体系/目标/水平/教学风格/节奏 + 累计课时）
--   student_sessions — 每节课的小结与逐字记录（含随堂练、错因、复习计划）
--   student_facts    — 老师记住的每条具体事实（偏好/误区/进度）
--
-- ⚠️ 执行状态：**☁️ 待平台执行**（本机无数据库凭据）。
--   执行方式：workbuddy_cloudservice_db_exec_sql，一条语句一次调用（见文件末尾清单）。
--   未执行前的表现：课堂**能打开、能讲课**（LLM 走云环境不需要表），
--   但「跨课程记忆」相关功能会拿不到数据 —— 界面会明确提示，不会假装记得。
--
-- 函数体内注释一律英文 ASCII（中文进 base64 是高风险字符区）。
-- =====================================================================

-- ---------- 1. student_profiles：学生画像（每账号一行） ----------
CREATE TABLE IF NOT EXISTS public.student_profiles (
  id             UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       TEXT        NOT NULL DEFAULT auth.uid(),
  grade          TEXT,
  system         TEXT,
  goal           TEXT,
  level          TEXT,
  teaching_style TEXT,
  pace           TEXT,
  sessions_count INTEGER     NOT NULL DEFAULT 0,
  total_seconds  INTEGER     NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 2. student_sessions：每节课的小结与逐字记录 ----------
CREATE TABLE IF NOT EXISTS public.student_sessions (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id      TEXT        NOT NULL DEFAULT auth.uid(),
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
  -- 错因列是**增强项**：课堂代码里对"该列不存在"有降级路径（退回不带错因写入）。
  -- 这里一并建，省一次线上变更。
  error_causes  JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------- 3. student_facts：老师记住的每条具体事实 ----------
CREATE TABLE IF NOT EXISTS public.student_facts (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   TEXT        NOT NULL DEFAULT auth.uid(),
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

-- ---------- 4. 索引：按 owner 取"最近/最多命中"的行，是课堂的主查询路径 ----------
CREATE INDEX IF NOT EXISTS student_profiles_owner_idx
  ON public.student_profiles (owner_id);
CREATE INDEX IF NOT EXISTS student_sessions_owner_time_idx
  ON public.student_sessions (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_seen_idx
  ON public.student_facts (owner_id, last_seen DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_content_idx
  ON public.student_facts (owner_id, content);

-- ---------- 5. RLS：与本仓 user_kv 同一口径（仅本人可读写） ----------
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_facts ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_facts TO authenticated;

DROP POLICY IF EXISTS student_profiles_own_all ON public.student_profiles;
CREATE POLICY student_profiles_own_all ON public.student_profiles
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS student_sessions_own_all ON public.student_sessions;
CREATE POLICY student_sessions_own_all ON public.student_sessions
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS student_facts_own_all ON public.student_facts;
CREATE POLICY student_facts_own_all ON public.student_facts
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

-- =====================================================================
-- 执行清单（每条一次调用）
--   1) CREATE TABLE public.student_profiles (...)
--   2) CREATE TABLE public.student_sessions (...)
--   3) CREATE TABLE public.student_facts (...)
--   4) CREATE INDEX × 4
--   5) ALTER TABLE ... ENABLE ROW LEVEL SECURITY × 3
--   6) GRANT × 3
--   7) CREATE POLICY × 3
-- =====================================================================
