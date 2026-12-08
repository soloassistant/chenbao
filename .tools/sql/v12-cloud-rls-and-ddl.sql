-- =====================================================================
-- v12-cloud-rls-and-ddl.sql —— 云数据库 DDL / RLS 缺口的一次性补救（2026-11-29）
--
-- 【为什么用 v12 补救，而不直接改 v1 / v7】
--   本仓的纪律是**历史迁移不可改**：v1~v11 是已经发生过（或已经宣称发生过）的操作记录，
--   改写它们等于伪造历史；而且 v2-db-anon-revoke.sql 与 v7-support-tickets.sql
--   **实测从未执行**（docs/执行说明-run-20261108-注销清理与权限收紧.md:124 白纸黑字写着
--   「v2 / v7 未执行」），它们的建表 / 策略语句此刻仍是「待执行资产」。
--   更麻烦的是两个幂等缺口：
--     · v1 的 `CREATE TABLE` / `CREATE INDEX` 没有 IF NOT EXISTS ⇒ 重跑即炸
--       （relation "user_kv" already exists）；
--     · v7 的 `CREATE POLICY` 没有 DROP POLICY IF EXISTS ⇒ 第二次跑炸在策略上
--       ⇒ 出现「表建了、策略没建」的半执行状态。
--   ⇒ 改法不是「把 v1/v7 修好」，而是**新起一份幂等的 v12**，把该有的状态一次性做齐：
--     ① 以幂等形式重做 v1/v7 缺 IF NOT EXISTS 的语句（CREATE TABLE IF NOT EXISTS 副本 /
--        DROP POLICY IF EXISTS 后重建）；
--     ② 补齐仓库里**根本没有 CREATE** 的三张关键表（orders / feedback / client_errors）；
--     ③ 补 llm_events 缺的 3 列（model / prompt_chars / completion_chars）；
--     ④ 给「从没开过 RLS」的表补 RLS 与 ACL；
--     ⑤ 把注销清偿函数扩到 support_tickets。
--   本文件**每一条语句都可重复执行**，整体幂等。
--
-- 【执行方式】
--   workbuddy_cloudservice_db_exec_sql：一条语句一次调用（清单见文件末尾）。
--   函数体内注释一律英文 ASCII（中文进 base64 是高风险字符区，且原样存入 prosrc）。
--
-- 【上线前必须人工核对的两件事（本机无法判定，别当成已完成）】
--   ① 线上 orders / feedback / client_errors 是否已存在、列是否与本文件一致：
--      本文件的 `CREATE TABLE IF NOT EXISTS` **不会修改已存在的表**，只保证「表在」。
--      已存在的表靠紧随其后的 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` 补列。
--   ② 线上 log_client_error 的签名 / 返回类型是否与本文件一致：
--      `CREATE OR REPLACE` 只在**签名完全相同**时替换；签名不同会**新建一个重载**，
--      旧函数（可能仍带 PUBLIC EXECUTE）会留在库里 ⇒ 需人工 DROP 旧签名。
-- =====================================================================


-- =====================================================================
-- §1. orders —— H5 订阅订单表
--
-- 改前行为：**仓库里根本没有这张表的 CREATE**。
--   v6-promo-server-codes.sql 只对它做 REVOKE/GRANT（假定它已存在），
--   v9-h5-paid-orders.sql 的 redeem_paid_order 往里 INSERT。
--   ⇒ 「线上到底开没开 RLS / 到底有哪些列」无法从仓库判定；
--   ⇒ 客户端读列（src/services/cloudOrders.ts 的 ORDER_COLUMNS =
--     order_id, channel, plan_id, amount_cents, months, status,
--     refund_status, created_at, paid_at）一旦缺列，PostgREST 会整条 SELECT 报 400
--     （column does not exist），订阅记录页直接空白 —— 且**不会**报「无权限」，
--     很容易被误判成「没登录/没数据」。
-- =====================================================================

-- ---------- 1.1 建表（已存在时是空操作，只保证「表在」） ----------
CREATE TABLE IF NOT EXISTS public.orders (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id      text        NOT NULL DEFAULT auth.uid(),
  order_id      text        NOT NULL DEFAULT '',
  plan_id       text        NOT NULL DEFAULT '',
  channel       text        NOT NULL DEFAULT 'wechat_h5',
  amount_cents  integer     NOT NULL DEFAULT 0,
  months        integer     NOT NULL DEFAULT 0,
  status        text        NOT NULL DEFAULT 'created',
  refund_status text        NOT NULL DEFAULT 'none',
  paid_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- 1.2 线上已有同名的表时，靠这一段补齐代码要用的列 ----------
-- （每条都带 IF NOT EXISTS ⇒ 可重跑；已存在的列不会被改动）
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS owner_id      text        NOT NULL DEFAULT auth.uid();
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS order_id      text        NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS plan_id       text        NOT NULL DEFAULT '';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS channel       text        NOT NULL DEFAULT 'wechat_h5';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS amount_cents  integer     NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS months        integer     NOT NULL DEFAULT 0;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS status        text        NOT NULL DEFAULT 'created';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS refund_status text        NOT NULL DEFAULT 'none';
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS paid_at       timestamptz;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS created_at    timestamptz NOT NULL DEFAULT now();

-- ---------- 1.3 RLS：只有本人能读自己的订单 ----------
-- 改前行为：仓库里没有这条 ⇒ 线上是否开 RLS **无法从代码判定**。
--   客户端**只有读**（cloudOrders.ts 明确不提供 orderInsert），所以只给 SELECT 策略；
--   写入口是服务端函数 redeem_promo_order / redeem_paid_order（SECURITY DEFINER）。
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- 遗留策略名先清掉：v6 里只 DROP 掉 orders_own_insert、没重建，
-- 若线上残留了同名的写策略，「客户端只读」这条口径就失守了。
DROP POLICY IF EXISTS orders_own_insert ON public.orders;
DROP POLICY IF EXISTS orders_own_select ON public.orders;

CREATE POLICY orders_own_select ON public.orders
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

-- ---------- 1.4 表级权限：只读、只给已登录用户 ----------
-- anon 必须一起收（PUBLIC 是默认授权来源，只 revoke 具体角色**不会**移除从 PUBLIC
-- 继承来的权限 —— 这是仓库 v2-db-anon-revoke.sql:76-79 踩过的坑）。
REVOKE ALL ON TABLE public.orders FROM PUBLIC, anon;
-- 写权限也要收回：客户端**没有任何写入口**（src/services/cloudOrders.ts:139-143 明写
--   「不要在本模块里重新加回 from('orders').insert(...)」）；留着 INSERT 等于任何登录用户
--   直插一行 status='paid' 的订单就能白嫖权益（A-1 的原始漏洞形态）。
--   唯一写入口是服务端 SECURITY DEFINER 函数 redeem_promo_order / redeem_paid_order ——
--   函数属主是表属主，不受表级 REVOKE 影响。
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.orders FROM authenticated;
GRANT SELECT ON TABLE public.orders TO authenticated;
GRANT ALL ON TABLE public.orders TO service_role;

-- ---------- 1.5 索引：列表按 created_at 降序、订阅回放按 paid_at 升序 ----------
-- 改前行为：这两个索引在仓库里**不存在** ⇒ 全表扫。
CREATE INDEX IF NOT EXISTS orders_owner_created_idx
  ON public.orders (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_owner_paid_idx
  ON public.orders (owner_id, paid_at);


-- =====================================================================
-- §2. feedback —— 用户反馈表（含后台答复列）
--
-- 改前行为：仓库里**没有 CREATE TABLE**（只有 v2 的 RLS/ACL 收口），
--   而实测线上表是 (id,owner_id,type,content,contact,page,created_at) 七列；
--   代码要写 5 列、读 7 列：
--     写（cloudDb.ts:263-268）：type / content / contact / page（owner_id 由 DEFAULT 填）
--     读（cloudDb.ts:295）      ：id, type, content, status, reply, created_at
--   ⇒ **status / reply 两列在线上不存在** ⇒ 「我的反馈」列表一 SELECT 就 400，
--   前端把它渲染成「读失败」，用户看到的是「反馈丢了」。
--   contact 是 PII：客户端不读它（见 verify-db-contract.mjs 的 S6），但表里照存。
--
--   2026-12-08 补 replied_at（P1-3）：v13 的 admin_set_feedback_status 要写这一列
--   （v13:304），而 v12 初版的列里没有它 ⇒ 运营后台「标记已处理」每次都 42703。
--   ⚠️ 若 v12 已在某个库执行过，改本文件**不会**给那个库补列 ——
--      已有库要另外执行 v16-feedback-replied-at.sql。本文件同步补是为了重建一致。
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.feedback (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   text        NOT NULL DEFAULT auth.uid(),
  type       text        NOT NULL DEFAULT 'other',
  content    text        NOT NULL DEFAULT '',
  contact    text        NOT NULL DEFAULT '',
  page       text        NOT NULL DEFAULT '',
  status     text        NOT NULL DEFAULT 'open',
  reply      text        NOT NULL DEFAULT '',
  -- 运营后台「标记已处理」写这一列（v13:304）。2026-12-08 补：v12 初版漏了它，
  -- 而 v13 的 UPDATE 在**解析期**就要解析该列 ⇒ 每次调用 42703（P1-3）。
  -- 可空、无默认值：历史行 = 处理时间未知，不编一个 now() 出来。
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 线上已有表时靠这一段补列（status / reply 是代码要读、线上又没有的两列）
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS owner_id   text        NOT NULL DEFAULT auth.uid();
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS type       text        NOT NULL DEFAULT 'other';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS content    text        NOT NULL DEFAULT '';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS contact    text        NOT NULL DEFAULT '';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS page       text        NOT NULL DEFAULT '';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS status     text        NOT NULL DEFAULT 'open';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS reply      text        NOT NULL DEFAULT '';
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS replied_at timestamptz;
ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS feedback_insert_own ON public.feedback;
CREATE POLICY feedback_insert_own ON public.feedback
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS feedback_select_own ON public.feedback;
CREATE POLICY feedback_select_own ON public.feedback
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

REVOKE ALL ON TABLE public.feedback FROM PUBLIC, anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.feedback FROM PUBLIC, authenticated;
-- feedback 对客户端是**只插不改不删**（v2 的口径：GRANT SELECT, INSERT）：
-- 后台改 status / reply 走 service_role（v2 第 8 步显式 GRANT ALL）。
REVOKE UPDATE, DELETE ON TABLE public.feedback FROM PUBLIC, authenticated;
GRANT SELECT, INSERT ON TABLE public.feedback TO authenticated;
GRANT ALL ON TABLE public.feedback TO service_role;

CREATE INDEX IF NOT EXISTS feedback_owner_created_idx
  ON public.feedback (owner_id, created_at DESC);


-- =====================================================================
-- §3. client_errors + log_client_error —— 崩溃日志（只写不读）
--
-- 改前行为：仓库里**没有这张表的 CREATE，也没有 log_client_error 的函数定义**
--   ⇒ 它们只存在于线上（谁建过、建成什么样，仓库里查不到）。
--   客户端走 db.rpc('log_client_error', {...})（src/services/cloudDb.ts:358），
--   参数名必须逐字对上，否则 PostgREST 返回 PGRST202。
--
-- 为什么这张表**不能**给客户端任何 RLS 策略：
--   匿名会话的 auth.uid() 返回字面量 'anon'，所有匿名访客共用同一个 owner；
--   一旦给 SELECT 策略开一条，匿名访客就能互相读到对方的崩溃日志
--   （2026-10-23 实测确实读到了全部匿名用户的崩溃日志，
--     src/services/cloudDb.ts:341-352 记着这件事）。所以：表权限全收、无策略、
--   只留一个只写不读、返回 void 的 SECURITY DEFINER 函数。
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.client_errors (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id   text        NOT NULL DEFAULT auth.uid(),
  message    text        NOT NULL DEFAULT '',
  stack      text        NOT NULL DEFAULT '',
  page       text        NOT NULL DEFAULT '',
  channel    text        NOT NULL DEFAULT '',
  ua         text        NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS owner_id   text        NOT NULL DEFAULT auth.uid();
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS message    text        NOT NULL DEFAULT '';
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS stack      text        NOT NULL DEFAULT '';
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS page       text        NOT NULL DEFAULT '';
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS channel    text        NOT NULL DEFAULT '';
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS ua         text        NOT NULL DEFAULT '';
ALTER TABLE public.client_errors ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.client_errors ENABLE ROW LEVEL SECURITY;

-- 无策略：客户端不能直接读/写这张表（读只给管理端）。
REVOKE ALL ON TABLE public.client_errors FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS client_errors_owner_created_idx
  ON public.client_errors (owner_id, created_at DESC);

-- log_client_error：只写不读、返回 void 的 SECURITY DEFINER 函数。
-- 参数名必须与 src/services/cloudDb.ts:358 的调用逐字一致（PostgREST 按参数名匹配签名）。
-- ⚠️ 这里用 DROP + CREATE 而不是 CREATE OR REPLACE：
--   CREATE OR REPLACE **不允许改返回类型**（cannot change return type of existing function）。
--   线上这个函数是「谁建过、建成什么样」都不可知的（仓库里没有它的定义），
--   若它的返回类型不是 void，CREATE OR REPLACE 会直接报错 ⇒ 这一步就废了。
--   DROP IF EXISTS + CREATE 则是「无论线上原来长什么样，这一对语句之后它就是本文件定义的形状」。
--   ⚠️ 若线上那个函数的**签名**与这里不同（参数个数/类型不一致），DROP 匹配不到它、
--     旧函数会留在库里继续带 PUBLIC EXECUTE ⇒ 需要人工 DROP 旧签名（见文件头「上线前必须核对」）。
DROP FUNCTION IF EXISTS public.log_client_error(text, text, text, text, text);

CREATE FUNCTION public.log_client_error(
  p_message text,
  p_stack   text,
  p_page    text,
  p_channel text,
  p_ua      text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  INSERT INTO public.client_errors (owner_id, message, stack, page, channel, ua)
  VALUES (
    auth.uid()::text,
    coalesce(p_message, ''),
    coalesce(p_stack, ''),
    coalesce(p_page, ''),
    coalesce(p_channel, ''),
    coalesce(p_ua, '')
  );
END;
$fn$;

-- 收回 PUBLIC 的默认 EXECUTE（新建函数默认 PUBLIC 可执行 ⇒ 那是漏洞不是设计）。
-- ⚠️ 为什么 anon 也授 EXECUTE：H5 的崩溃上报（src/app.tsx:66 的 window.onerror /
--   unhandledrejection）**没有登录门槛**，匿名用户的崩溃也走这个函数。
--   函数体不接受 owner 参数、只写不读、返回 void ⇒ 授 anon 不会造成跨用户读取。
--   （若产品决定改为「必须登录才上报」，把下面的 anon 从 GRANT 列表里去掉即可。）
REVOKE ALL ON FUNCTION public.log_client_error(text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_client_error(text, text, text, text, text)
  TO authenticated, anon;


-- =====================================================================
-- §4. llm_events —— 补 3 列 + v1 / v2 的幂等补救
--
-- 改前行为：v1 只建了 (id, kind, owner_id, created_at) 四列，
--   而 src/services/cloudDb.ts:230-235 的 llmEventInsert 要写 5 列：
--     kind / model / prompt_chars / completion_chars
--   ⇒ 线上执行时 INSERT 直接报 42703（column does not exist）
--   ⇒ **云端用量一行不落** ⇒ aiQuota 的云端计数恒为 0
--   ⇒ 每日免费额度可被「清 localStorage」绕过（配额只按本地镜像算）。
-- 补列后写入即成功；历史行按 DEFAULT 补 0 / 空串，不影响已有计数。
--
-- 顺带把 v1 / v2 从未执行（或半执行）的那部分幂等补齐：
--   · v1 的 CREATE TABLE / CREATE INDEX 没有 IF NOT EXISTS ⇒ 这里给副本；
--   · v2 从未执行 ⇒ anon 对这三张表仍有 SELECT，这里补 RLS + ACL。
-- =====================================================================

-- ---------- 4.1 建表（v1 的幂等副本；列比 v1 多 3 列） ----------
CREATE TABLE IF NOT EXISTS public.llm_events (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind             text        NOT NULL,
  owner_id         text        NOT NULL DEFAULT auth.uid(),
  model            text        NOT NULL DEFAULT '',
  prompt_chars     integer     NOT NULL DEFAULT 0,
  completion_chars integer     NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- ---------- 4.2 补 3 列（线上已有表时靠这三句；每句都可重跑） ----------
ALTER TABLE public.llm_events ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';
ALTER TABLE public.llm_events ADD COLUMN IF NOT EXISTS prompt_chars integer NOT NULL DEFAULT 0;
ALTER TABLE public.llm_events ADD COLUMN IF NOT EXISTS completion_chars integer NOT NULL DEFAULT 0;

-- ---------- 4.3 v1 的索引（v1 里没有 IF NOT EXISTS ⇒ 重跑即炸，这里给幂等副本） ----------
CREATE INDEX IF NOT EXISTS llm_events_owner_kind_time
  ON public.llm_events (owner_id, kind, created_at DESC);

-- ---------- 4.4 RLS + ACL（v2 从未执行 ⇒ 这里补做） ----------
ALTER TABLE public.llm_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS llm_events_own_select ON public.llm_events;
CREATE POLICY llm_events_own_select ON public.llm_events
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

DROP POLICY IF EXISTS llm_events_own_insert ON public.llm_events;
CREATE POLICY llm_events_own_insert ON public.llm_events
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

REVOKE ALL ON TABLE public.llm_events FROM PUBLIC, anon;
-- 只增不改：不授 UPDATE / DELETE（用量计数不可被改、不可被清零 —— 配额防伪造）
REVOKE UPDATE, DELETE ON TABLE public.llm_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.llm_events TO authenticated;
GRANT ALL ON TABLE public.llm_events TO service_role;


-- =====================================================================
-- §5. user_kv —— 同步键表（v1 的幂等副本 + v2 的 ACL 收口）
--
-- 改前行为：v1 的 CREATE TABLE 没有 IF NOT EXISTS ⇒ 重跑炸；
--   v2（REVOKE anon / PUBLIC）从未执行 ⇒ anon 对这张表仍有 SELECT，
--   而 value 里装的是**用户全部同步数据**（AI 记忆、聊天记录、购物清单、日程…）。
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.user_kv (
  key        text        NOT NULL,
  value      jsonb       NOT NULL,
  owner_id   text        NOT NULL DEFAULT auth.uid(),
  client_ts  bigint      NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, key)
);

ALTER TABLE public.user_kv ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_kv_own_all ON public.user_kv;
CREATE POLICY user_kv_own_all ON public.user_kv
  FOR ALL TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

REVOKE ALL ON TABLE public.user_kv FROM PUBLIC, anon;
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.user_kv FROM PUBLIC, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_kv TO authenticated;
GRANT ALL ON TABLE public.user_kv TO service_role;


-- =====================================================================
-- §6. support_tickets —— 注销工单（v7 从未执行 ⇒ 整份幂等补救）
--
-- 改前行为：v7-support-tickets.sql **实测从未执行**（docs/执行说明…:124），
--   而它的 CREATE POLICY 没有 DROP POLICY IF EXISTS ⇒ 直接重跑会炸在策略上，
--   出现「表建了、策略没建」的半执行状态。
--   它的 contact / user_ref 是 PII，也是 §9 清偿函数要删的第四张表。
-- =====================================================================

CREATE TABLE IF NOT EXISTS public.support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_no text NOT NULL UNIQUE,
  owner_id text NOT NULL DEFAULT auth.uid(),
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
  FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS support_tickets_select_own ON public.support_tickets;
CREATE POLICY support_tickets_select_own ON public.support_tickets
  FOR SELECT TO authenticated USING (owner_id = auth.uid());

REVOKE ALL ON TABLE public.support_tickets FROM PUBLIC, anon;
GRANT INSERT, SELECT ON TABLE public.support_tickets TO authenticated;
GRANT ALL ON TABLE public.support_tickets TO service_role;

CREATE INDEX IF NOT EXISTS support_tickets_owner_created_idx
  ON public.support_tickets (owner_id, created_at DESC);


-- =====================================================================
-- §7. app_secrets / paid_order_claims / promo_codes / promo_redemptions
--
-- 改前行为：这 4 张表**都没开 RLS**。
--   app_secrets 里存的是**支付 HMAC 密钥明文**（v9 的 pay_gateway_hmac），
--   一旦 anon 能读 ⇒ 任何人都能自己签出一条「已支付凭证」，
--   redeem_paid_order 的验签形同虚设 ⇒ 白嫖任意套餐。
--   写入口 redeem_paid_order / redeem_promo_order 是 SECURITY DEFINER，
--   函数属主是表属主 ⇒ 不受 RLS 与表级 REVOKE 影响（表属主始终持有表权限）。
-- =====================================================================

-- ---------- 7.1 app_secrets：支付验签密钥 ----------
-- ⚠️ **执行前必须先跑这一条只读核对**（下面 §7.1 的 REVOKE 之后才有效）：
--   SECURITY DEFINER 函数以**函数属主**的身份执行，表级 REVOKE 只影响 PUBLIC/anon/authenticated，
--   不影响表属主。所以只要「函数属主 == 表属主」，REVOKE 就不影响 redeem_paid_order 的验签读取。
--   若两者**不是同一个角色**（平台用两个角色分别建表与建函数），这次 REVOKE 会让验签读不到密钥
--   ⇒ redeem_paid_order 直接抛「服务端未配置支付验签密钥」⇒ 支付核销全线失败。
--   ⇒ 若核对结果不一致：**先不要执行 §7.1 的 REVOKE**，改为把密钥读取改成 SECURITY DEFINER 的
--     内部函数，或把表属主改回函数属主。
SELECT p.proname,
       pg_get_userbyid(p.proowner) AS fn_owner,
       c.relname,
       pg_get_userbyid(c.relowner) AS tbl_owner,
       (p.proowner = c.relowner) AS same_owner
  FROM pg_proc p
  CROSS JOIN pg_class c
 WHERE p.proname IN ('redeem_paid_order', 'redeem_promo_order')
   AND c.relname IN ('app_secrets', 'paid_order_claims', 'promo_codes', 'promo_redemptions')
   AND c.relnamespace = 'public'::regnamespace;
-- 期望：same_owner 全部为 t

CREATE TABLE IF NOT EXISTS public.app_secrets (
  name  text PRIMARY KEY,
  value text NOT NULL
);

ALTER TABLE public.app_secrets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.app_secrets FROM PUBLIC, anon, authenticated;
-- 额外禁改禁删：密钥一旦被改写/删除，已发放订单的验签凭据全部失效
REVOKE UPDATE, DELETE ON TABLE public.app_secrets FROM PUBLIC, anon, authenticated;

-- ---------- 7.2 paid_order_claims：核销记录（同一订单只发一次权益） ----------
CREATE TABLE IF NOT EXISTS public.paid_order_claims (
  order_id     text        PRIMARY KEY,
  owner_id     text        NOT NULL,
  plan_id      text        NOT NULL,
  amount_cents integer     NOT NULL,
  paid_at      timestamptz NOT NULL,
  claimed_at   timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.paid_order_claims ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.paid_order_claims FROM PUBLIC, anon, authenticated;

-- ---------- 7.3 promo_codes：促销码（只存哈希，明文永不入库） ----------
CREATE TABLE IF NOT EXISTS public.promo_codes (
  code_hash  text    PRIMARY KEY,
  plan_days  integer NOT NULL CHECK (plan_days BETWEEN 1 AND 366),
  good_until date    NOT NULL,
  active     boolean NOT NULL DEFAULT true
);

ALTER TABLE public.promo_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.promo_codes FROM PUBLIC, anon, authenticated;

-- ---------- 7.4 promo_redemptions：兑换记录（一码一人一次） ----------
CREATE TABLE IF NOT EXISTS public.promo_redemptions (
  owner_id    text        NOT NULL,
  code_hash   text        NOT NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, code_hash)
);

ALTER TABLE public.promo_redemptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.promo_redemptions FROM PUBLIC, anon, authenticated;


-- =====================================================================
-- §8. student_profiles / student_sessions / student_facts —— 课堂三表
--
-- 改前行为：
--   · v11 标注「☁️ 待平台执行」⇒ 三张表在线上可能根本不存在；
--   · student_profiles 的注释写着「每账号一行」，但**没有 UNIQUE(owner_id)**
--     ⇒ 并发插两行 ⇒ 课堂读画像用 maybeSingle() 会报 PGRST116（多行）
--     ⇒ 课堂画像整页取不到。
--   · 三张表也没 REVOKE PUBLIC / anon。
-- =====================================================================

-- ---------- 8.1 建表（v11 的幂等副本） ----------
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
  error_causes  JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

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

-- ---------- 8.2 索引 ----------
CREATE INDEX IF NOT EXISTS student_profiles_owner_idx
  ON public.student_profiles (owner_id);
CREATE INDEX IF NOT EXISTS student_sessions_owner_time_idx
  ON public.student_sessions (owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_seen_idx
  ON public.student_facts (owner_id, last_seen DESC);
CREATE INDEX IF NOT EXISTS student_facts_owner_content_idx
  ON public.student_facts (owner_id, content);

-- ---------- 8.3 RLS ----------
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_facts ENABLE ROW LEVEL SECURITY;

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

-- ---------- 8.4 表级权限：收回 PUBLIC / anon，功能权限只给已登录用户 ----------
REVOKE ALL ON TABLE public.student_profiles FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.student_sessions FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.student_facts FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_facts TO authenticated;

-- ---------- 8.5 student_profiles 补 UNIQUE(owner_id) —— 幂等 ----------
-- 为什么幂等：PostgreSQL 没有 `ADD CONSTRAINT IF NOT EXISTS`，
--   所以先查「owner_id 上是否已有唯一索引」，没有才建。
-- ⚠️ 若线上已有重复行（同一 owner 多行），ADD CONSTRAINT 会失败
--   （duplicate key value violates unique constraint）⇒ 执行前先跑 §10 的重复行检查。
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
-- §9. purge_my_h5_data_v2 —— 注销清偿扩到 4 张表
--
-- 改前行为：purge_my_h5_data（.tools/sql/v3-h5-purge.sql，已于 2026-11-08 执行）
--   只删 llm_events / feedback / client_errors 三张表，
--   **漏了 support_tickets** —— 而 support_tickets 的 contact / user_ref 是 PII，
--   与《账号注销与数据删除指引》（docs/legal/07）承诺的「删除全部云端记录」不符。
--
-- 为什么新建 v2 而不是直接改原函数：
--   原函数是**已经执行过的线上对象**，它的正文被逐字抄进了
--   docs/执行说明-run-20261108-注销清理与权限收紧.md 与
--   .tools/sql/run-20261108-purge-and-privileges.sql（已执行包装文件）。
--   改原函数会让「仓库里的函数正文」与「已执行的包装文件」分叉 ⇒ 复核时对不上。
--   所以：**v2 是函数正文的唯一来源**，原函数改为一行委托（语义等价、行为同步），
--   客户端（src/services/cloudDb.ts:190 的 db.rpc('purge_my_h5_data')）**不用改**。
--
-- 「集合不存在 ≠ 失败」的口径必须保留：
--   support_tickets 是 v7 的表，而 v7 **实测从未执行** ⇒ 表可能压根不存在；
--   若 DELETE 直接抛 undefined_table，整个函数会失败 ⇒ 客户端拿到 'failed'，
--   前面三张表的清偿结果也一起丢。所以每张表各自包一层
--   EXCEPTION（undefined_table / undefined_column）⇒ 缺表 = 0 行，不是失败。
-- =====================================================================

CREATE OR REPLACE FUNCTION public.purge_my_h5_data_v2()
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  removed_events   bigint := 0;
  removed_feedback bigint := 0;
  removed_errors   bigint := 0;
  removed_tickets  bigint := 0;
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

  RETURN json_build_object(
    'purged', true,
    'llm_events', removed_events,
    'feedback', removed_feedback,
    'client_errors', removed_errors,
    'support_tickets', removed_tickets
  );
END;
$fn$;

-- 执行权收口：与原函数同一口径（先 REVOKE 三主体，再只授回 authenticated）。
--   · CREATE OR REPLACE FUNCTION 会**保留旧 ACL**；新建函数默认带 PUBLIC EXECUTE，
--     anon 又从 PUBLIC 继承 ⇒ 不显式收回就是「任何持 anon key 的人都能删数据」。
REVOKE ALL ON FUNCTION public.purge_my_h5_data_v2() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_my_h5_data_v2() TO authenticated;

-- 原函数改为一行委托（客户端不用改，行为同步到 4 张表）
-- ⚠️ 语言保持 plpgsql（与 v3 / run-20261108 的原函数一致）：
--   CREATE OR REPLACE 只允许改「函数体」，返回类型必须仍是 json；
--   语言一并保持原样 ⇒ 这一句在任何线上状态下都能替换成功。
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

REVOKE ALL ON FUNCTION public.purge_my_h5_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_my_h5_data() TO authenticated;


-- =====================================================================
-- §10. 执行后自检（只读；不改任何权限、不删任何行）
-- =====================================================================

-- 10.1 三张关键表是否都有 RLS 且策略齐备
SELECT c.relname,
       c.relrowsecurity AS rls_enabled,
       (SELECT count(*) FROM pg_policies p
         WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policy_count
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('orders','feedback','client_errors','llm_events','user_kv',
                      'support_tickets','app_secrets','paid_order_claims',
                      'promo_codes','promo_redemptions',
                      'student_profiles','student_sessions','student_facts')
 ORDER BY c.relname;
-- 期望：13 行全部 rls_enabled = t；
--       client_errors 的 policy_count = 0（刻意不给策略：只写不读）

-- 10.2 llm_events 的 3 列是否真的补上了（42703 就是缺它们）
SELECT column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'llm_events'
   AND column_name IN ('model','prompt_chars','completion_chars');
-- 期望：3 行（model / prompt_chars / completion_chars）

-- 10.3 feedback 的 status / reply / replied_at 是否补上了
SELECT column_name, data_type, is_nullable
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'feedback'
   AND column_name IN ('status','reply','replied_at');
-- 期望：3 行（replied_at 为 timestamptz / YES）

-- 10.4 student_profiles 的 owner_id 唯一约束
SELECT conname, contype, pg_get_constraintdef(oid) AS def
  FROM pg_constraint
 WHERE conrelid = 'public.student_profiles'::regclass
   AND contype = 'u';
-- 期望：1 行（student_profiles_owner_id_key / UNIQUE (owner_id)）

-- 10.5 purge v2 的 ACL（PUBLIC 不得可执行）
SELECT p.proname,
       p.prosecdef,
       p.proconfig,
       (SELECT count(*) FROM pg_proc, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
  FROM pg_proc p
 WHERE p.oid IN (to_regprocedure('public.purge_my_h5_data_v2()'),
                 to_regprocedure('public.purge_my_h5_data()'));
-- 期望：2 行，prosecdef = t，public_execute = 0

-- 10.6 客户端用到的列是否都在（缺一列 ⇒ PostgREST 整条 SELECT 400）
SELECT table_name, column_name
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND (table_name, column_name) IN (
     ('orders','order_id'),('orders','channel'),('orders','plan_id'),
     ('orders','amount_cents'),('orders','months'),('orders','status'),
     ('orders','refund_status'),('orders','created_at'),('orders','paid_at'),
     ('feedback','id'),('feedback','type'),('feedback','content'),
     ('feedback','status'),('feedback','reply'),('feedback','replied_at'),
     ('feedback','created_at'),
     ('llm_events','kind'),('llm_events','model'),
     ('llm_events','prompt_chars'),('llm_events','completion_chars'),
     ('user_kv','key'),('user_kv','value'),('user_kv','client_ts'),('user_kv','updated_at'),
     ('support_tickets','ticket_no'),('support_tickets','request_type'),
     ('support_tickets','user_ref'),('support_tickets','local_deleted_at'),
     ('support_tickets','record_kinds'),('support_tickets','note'),('support_tickets','contact')
   )
 ORDER BY table_name, column_name;
-- 期望：31 行（缺哪一行，就说明哪一列还得补）
--   2026-12-08 现数：清单共 31 个 (table,column) 条目（补 replied_at 前是 30）。
--   旧注释写「32 行」与清单实际条目数不符，属陈旧数字，已按现数改正。

-- 10.7 执行 UNIQUE 前的重复行检查（**先跑这一条**）
SELECT owner_id, count(*) FROM public.student_profiles GROUP BY owner_id HAVING count(*) > 1;
-- 期望：0 行；有行 ⇒ 先人工清理再执行 §8.5


-- =====================================================================
-- §11. 执行清单（每条一次调用；按 §1 → §11 的顺序，整体幂等可重跑）
--
--   ①  §1 orders：CREATE TABLE IF NOT EXISTS ×1 / ADD COLUMN ×10 /
--                ENABLE RLS ×1 / DROP POLICY ×2 / CREATE POLICY ×1 /
--                REVOKE ×2 / GRANT ×2 / CREATE INDEX ×2
--   ②  §2 feedback：CREATE TABLE ×1 / ADD COLUMN ×8 / ENABLE RLS ×1 /
--                 DROP POLICY ×2 / CREATE POLICY ×2 / REVOKE ×2 / GRANT ×2 / CREATE INDEX ×1
--   ③  §3 client_errors：CREATE TABLE ×1 / ADD COLUMN ×7 / ENABLE RLS ×1 / REVOKE ×1 /
--                    CREATE INDEX ×1 / DROP FUNCTION ×1 / CREATE FUNCTION ×1 / REVOKE ×1 / GRANT ×1
--   ④  §4 llm_events：CREATE TABLE ×1 / ADD COLUMN ×3 / CREATE INDEX ×1 /
--                   ENABLE RLS ×1 / DROP POLICY ×2 / CREATE POLICY ×2 / REVOKE ×2 / GRANT ×2
--   ⑤  §5 user_kv：CREATE TABLE ×1 / ENABLE RLS ×1 / DROP POLICY ×1 / CREATE POLICY ×1 /
--                 REVOKE ×2 / GRANT ×2
--   ⑥  §6 support_tickets：CREATE TABLE ×1 / ENABLE RLS ×1 / DROP POLICY ×2 /
--                     CREATE POLICY ×2 / REVOKE ×1 / GRANT ×2 / CREATE INDEX ×1
--   ⑦  §7 四张表：**执行前核对 SELECT ×1** / CREATE TABLE ×4 / ENABLE RLS ×4 / REVOKE ×5
--   ⑧  §8 课堂三表：CREATE TABLE ×3 / CREATE INDEX ×4 / ENABLE RLS ×3 /
--                 DROP POLICY ×3 / CREATE POLICY ×3 / REVOKE ×3 / GRANT ×3 / DO 块 ×1
--   ⑨  §9 purge：CREATE OR REPLACE FUNCTION ×2 / REVOKE ×2 / GRANT ×2
--   ⑩  §10 自检（只读）
--
-- ⚠️ 顺序要求：§8.5 的 UNIQUE 之前先跑 §10.7 的重复行检查。
-- ⚠️ 本文件**不删除**任何数据；只有 purge_my_h5_data(_v2) 会删，且只删 auth.uid() 自己的行。
-- =====================================================================
