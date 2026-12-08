#!/usr/bin/env node
/**
 * mutations-db-migrations.mjs —— 「云数据库迁移与 RLS」门禁的变异用例（2026-11-29 新增）
 *
 * 下面每一条变异都必须被 `.tools/verify-db-migrations.mjs` **打红**。
 * 一条 NOT-CAUGHT = 对应判据没有判别力 = 覆盖率缺口（不是噪音）。
 *
 * ⚠️ 锚点纪律：`from` 必须**在当前源码里恰好出现 1 次**。
 *   锚点漂移（出现 0 次或多次）= 这条变异**根本没跑** = 静默失去覆盖。
 *   （.tools/mutation-verify.mjs 会把这类 case 判成 ERROR，不会假装通过。）
 *
 * ⚠️ 变异范围纪律：只改 **v12 / v17 新迁移** 与 **deleteAccount**。
 *   v1~v11 是历史迁移，不可改（改了等于伪造已执行的历史）；
 *   它们的幂等缺口由 v12 补救，对应判据在 verify-db-migrations.mjs 的 M16~M19。
 *   v17 是 2026-12-08 新增的「只补 v12 漏建的四张表」，对应判据 M26~M35。
 */
export default [
  {
    label: '删掉 orders 的 SELECT 策略（客户端读不到自己的订单；且 anon 若有 GRANT 就能读全表）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: 'CREATE POLICY orders_own_select ON public.orders\n  FOR SELECT TO authenticated\n  USING (owner_id = auth.uid());',
    to: '-- CREATE POLICY orders_own_select ON public.orders\n--   FOR SELECT TO authenticated\n--   USING (owner_id = auth.uid());',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: '删掉 llm_events 的 model 列补齐（⇒ INSERT 报 42703 ⇒ 云端用量一行不落 ⇒ 每日额度可被清 localStorage 绕过）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: "ALTER TABLE public.llm_events ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';",
    to: "-- ALTER TABLE public.llm_events ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT '';",
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: '删掉 feedback 的 status / reply 两列补齐（⇒ 「我的反馈」列表 SELECT 400，页面渲染成「反馈丢了」）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from:
      "ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS status     text        NOT NULL DEFAULT 'open';\n" +
      "ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS reply      text        NOT NULL DEFAULT '';",
    to:
      "-- ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS status     text        NOT NULL DEFAULT 'open';\n" +
      "-- ALTER TABLE public.feedback ADD COLUMN IF NOT EXISTS reply      text        NOT NULL DEFAULT '';",
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'purge v2 里去掉 support_tickets 的删除（⇒ 注销工单里的 contact / user_ref 这两个 PII 永久留在云端）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from:
      '  BEGIN\n' +
      '    DELETE FROM public.support_tickets WHERE owner_id = auth.uid();\n' +
      '    GET DIAGNOSTICS removed_tickets = ROW_COUNT;\n' +
      '  EXCEPTION\n' +
      '    WHEN undefined_table THEN removed_tickets := 0;\n' +
      '    WHEN undefined_column THEN removed_tickets := 0;\n' +
      '  END;',
    to:
      '  BEGIN\n' +
      '    GET DIAGNOSTICS removed_tickets = ROW_COUNT;\n' +
      '  EXCEPTION\n' +
      '    WHEN undefined_table THEN removed_tickets := 0;\n' +
      '    WHEN undefined_column THEN removed_tickets := 0;\n' +
      '  END;',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: '去掉 app_secrets 的 REVOKE（⇒ 支付 HMAC 密钥明文对 PUBLIC / anon 可读 ⇒ 任何人都能自签「已支付凭证」白嫖套餐）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: 'REVOKE ALL ON TABLE public.app_secrets FROM PUBLIC, anon, authenticated;',
    to: '-- REVOKE ALL ON TABLE public.app_secrets FROM PUBLIC, anon, authenticated;',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'orders 的 CREATE TABLE 去掉 IF NOT EXISTS（幂等回归 ⇒ 重跑即炸 ⇒ 半执行）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: 'CREATE TABLE IF NOT EXISTS public.orders (',
    to: 'CREATE TABLE public.orders (',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'support_tickets 的策略前去掉 DROP POLICY IF EXISTS（v7 的幂等缺口照抄回来 ⇒ 第二次跑炸在策略上 ⇒ 表建了策略没建）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: 'DROP POLICY IF EXISTS support_tickets_insert_own ON public.support_tickets;',
    to: '-- DROP POLICY IF EXISTS support_tickets_insert_own ON public.support_tickets;',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: '去掉 student_profiles 的 UNIQUE(owner_id)（⇒ 并发插两行 ⇒ maybeSingle() 报 PGRST116 ⇒ 课堂画像整页取不到）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from:
      '    ALTER TABLE public.student_profiles\n' +
      '      ADD CONSTRAINT student_profiles_owner_id_key UNIQUE (owner_id);',
    to:
      '    -- ALTER TABLE public.student_profiles\n' +
      '      -- ADD CONSTRAINT student_profiles_owner_id_key UNIQUE (owner_id);',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'feedback 的 select_own 策略改成授予 anon（⇒ 匿名访客互读 feedback.contact 这个 PII）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from:
      'CREATE POLICY feedback_select_own ON public.feedback\n' +
      '  FOR SELECT TO authenticated\n' +
      '  USING (owner_id = auth.uid());',
    to:
      'CREATE POLICY feedback_select_own ON public.feedback\n' +
      '  FOR SELECT TO anon\n' +
      '  USING (owner_id = auth.uid());',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'deleteAccount 里摘掉 refund_attempts 的删除动作（⇒ 注销后 openid 永久留在退款审计文档）',
    file: 'cloudfunctions/deleteAccount/index.js',
    // 锚点用**当前真实缩进**（8 空格）：上一轮给 deleteAccount 加「按 openidHash
    // 删除 login_sessions」分支时重排过这段，缩进变了 ⇒ 锚点出现 0 次，
    // 变异在 CI 上报 ERROR（exit 2 ⇒ checks job 失败）。改 case 别猜。
    from:
      "        .collection('refund_attempts')\n" +
      '        .where({ openid: OPENID })\n' +
      '        .remove();',
    to:
      "        .collection('refund_attempts')\n" +
      '        .where({ openid: OPENID });',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'orders 不再对 authenticated 收回写权限（⇒ 任何登录用户直插 status=paid 的订单就能白嫖权益）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from:
      'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.orders FROM authenticated;',
    to: '-- REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.orders FROM authenticated;',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'feedback 不再对 authenticated 收回改删权限（⇒ 客户端能改自己的反馈，含后台答复）',
    file: '.tools/sql/v12-cloud-rls-and-ddl.sql',
    from: 'REVOKE UPDATE, DELETE ON TABLE public.feedback FROM PUBLIC, authenticated;',
    to: '-- REVOKE UPDATE, DELETE ON TABLE public.feedback FROM PUBLIC, authenticated;',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'v17 的 student_sessions 建表去掉 IF NOT EXISTS（⇒ 第二次跑 42P07 ⇒ 半执行；M27b 必须红）',
    file: '.tools/sql/v17-v12-missing-tables.sql',
    from: 'CREATE TABLE IF NOT EXISTS public.student_sessions (',
    to: 'CREATE TABLE public.student_sessions (',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'v17 的 student_sessions 策略改成授予 anon（⇒ 与 v12 的 authenticated 口径分叉，匿名可互读课堂记录；M31 必须红）',
    file: '.tools/sql/v17-v12-missing-tables.sql',
    from:
      'CREATE POLICY student_sessions_own_all ON public.student_sessions\n' +
      '  FOR ALL TO authenticated',
    to:
      'CREATE POLICY student_sessions_own_all ON public.student_sessions\n' +
      '  FOR ALL TO anon',
    cmd: 'node .tools/verify-db-migrations.mjs'
  },
  {
    label: 'v17 的 student_facts 索引列序写反（⇒ (last_seen DESC, owner_id) 用不上"按 owner 取最近"这条主查询；M29 必须红）',
    file: '.tools/sql/v17-v12-missing-tables.sql',
    from:
      'CREATE INDEX IF NOT EXISTS student_facts_owner_seen_idx\n' +
      '  ON public.student_facts (owner_id, last_seen DESC);',
    to:
      'CREATE INDEX IF NOT EXISTS student_facts_owner_seen_idx\n' +
      '  ON public.student_facts (last_seen DESC, owner_id);',
    cmd: 'node .tools/verify-db-migrations.mjs'
  }
];
