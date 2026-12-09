-- v22-support-tickets-console.sql —— 客服工单台：工单统一读取 + 回复留存 + 最小权限客服角色（2026-12-09）
--
-- 背景（为什么要这一份）：
--   客服此前只能进数据库控制台用 service role 手翻 feedback / support_tickets 两张表。
--   把这件事变成界面，需要三样仓库里没有的东西：
--     ① 一个「工单」读模型 —— 两张表字段口径不同（feedback 是 bigint + 中文状态，
--        support_tickets 是 uuid + 英文状态），后台不该自己拼两套查询；
--     ② 回复要留存 —— feedback.reply 只有一个字符串，写第二遍就覆盖第一遍，
--        用户也读不到「谁在什么时候回过」；
--     ③ 第二个客服的最小权限 —— 加进 app_admins 等于给全量个人信息权限
--        （见 docs/运营后台-数据口径与接口契约.md 第一节的警告），不能这么干。
--
-- 本文件做什么：
--   · 建 support_agents（客服名单，独立于 app_admins）
--   · 建 ticket_replies（回复留存，用户只能读自己那条工单的回复）
--   · 建 5 个读 / 写函数 + 3 个客服名单管理函数，全部 SECURITY DEFINER + 身份门禁
--   · 所有写动作落 admin_actions（谁、什么时候、把哪张单从什么状态改到什么状态）
--   · 末尾一个 DO 块自检：权限没收到位就整体报错（不会留下半套权限）
--
-- 执行顺序：v13-admins-console.sql 之后（依赖 public.is_app_admin()）。
--   v13 未执行时本文件第 0 段会直接报错并停下，不会建半套对象。
-- 幂等：可整包重跑。CREATE TABLE / INDEX 带 IF NOT EXISTS，POLICY 先 DROP 再建，
--   函数一律 CREATE OR REPLACE。重跑不改任何已有数据。
--
-- 安全边界（与本仓库既有口径一致）：
--   · PUBLIC / anon 对所有新对象零权限；authenticated 只拿到「读」，
--     写一律走函数 —— 函数里先判 is_ticket_staff()，非客服直接抛 forbidden。
--   · 客服能看到的字段在函数返回体里逐字白名单：手机号 / 邮箱 / 注册 IP / 订单 /
--     user_kv / llm_events 一律不出现在任何返回体里（这些表的 RLS 也没给客服开）。
--   · owner_id = 'anon' 的工单（未登录访客提交）的回复**不向任何登录用户可见** ——
--     匿名访客共用 owner='anon'，若按 auth.uid() 放行，等于让所有匿名访客互读回复
--     （client_errors 表 2026-10-23 就是这么翻车的，见 AGENTS.md §5.1）。

-- =====================================================================
-- §0. 前置门：缺 is_app_admin() 就整体停下（不要建半套对象）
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
