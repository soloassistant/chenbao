#!/usr/bin/env node
/**
 * verify-db-migrations.mjs —— 「云数据库迁移与 RLS」门禁（2026-11-29 新增）
 *
 * 它守的是一次审计（2026-11-29）查出来的**执行与仓库脱节**：
 *
 *   ① `.tools/sql/v2-db-anon-revoke.sql` 与 `v7-support-tickets.sql` **实测从未执行**
 *      （docs/执行说明-run-20261108-注销清理与权限收紧.md:124 白纸黑字写着），
 *      ⇒ anon 对 feedback / user_kv / llm_events 仍持 SELECT；
 *   ② **三张最关键的表在仓库里根本没有 CREATE**：orders / feedback / client_errors
 *      ⇒ 「线上到底开没开 RLS」无法从代码判定；
 *   ③ `llm_events` 缺 3 列（model / prompt_chars / completion_chars），
 *      而 src/services/cloudDb.ts:230-235 就在写这三列 ⇒ INSERT 报 42703
 *      ⇒ **云端用量一行不落** ⇒ aiQuota 降级到本地镜像 ⇒ 每日免费额度可被清 localStorage 绕过；
 *   ④ `feedback` 代码要读 status / reply，仓库口径里这两列不存在；
 *   ⑤ `app_secrets` 等 4 张表**没开 RLS**，而 app_secrets 里存的是**支付 HMAC 密钥明文**；
 *   ⑥ `student_profiles` 注释写「每账号一行」但**没有 UNIQUE(owner_id)**
 *      ⇒ 并发插两行 ⇒ maybeSingle() 报 PGRST116 ⇒ 课堂画像整页取不到；
 *   ⑦ `purge_my_h5_data` 只删 3 张表，**漏 support_tickets**（其 contact/user_ref 是 PII）；
 *   ⑧ `v1` 的 CREATE TABLE/INDEX 无 IF NOT EXISTS、`v7` 的 CREATE POLICY 无 DROP POLICY IF EXISTS
 *      ⇒ 重跑即炸 ⇒ 半执行。
 *
 * 2026-12-08 追加（⑨）：线上 v12 是**部分执行** —— §6 support_tickets 与 §8 三张课堂表
 *   在生产不存在（工单 42P01、课堂画像读不到）。补救只能新起 `.tools/sql/v17-v12-missing-tables.sql`，
 *   **v12 本身一个字节都不改**（它已部分执行，改了就与实际跑过的正文分叉）。
 *   本节（M26~M35）守的是：v17 覆盖恰好这四张表 + 定义与 v12 **逐字一致** + 幂等可重跑。
 *
 * 2026-12-08 追加（⑩）：平台**新建表默认把 `ALL` 授给 `authenticated`**，而「只 `GRANT` 子集」
 *   **不会移除** `TRUNCATE` / `REFERENCES` / `TRIGGER`（v17 执行时实测：support_tickets 还带
 *   DELETE/UPDATE）。正确口径是**先 `REVOKE ALL FROM PUBLIC, anon, authenticated`，再按需 `GRANT`**。
 *   本节（M36~M39）守的是这条口径本身，不是某一版的文本：
 *     · M36 对「v≥17 的文件新建的表」逐表检查 —— 必须有覆盖**三主体**的 `REVOKE ALL`，
 *       且**排在该表第一条 GRANT 之前**（只写 GRANT ⇒ 红）；
 *     · M37 用**累积模型**核算每张表的客户端残余权限（基线按最坏情况 = 平台默认 ALL，
 *       再按版本顺序施加全部 REVOKE/GRANT）—— 任何客户端角色都不许残留
 *       `TRUNCATE` / `REFERENCES` / `TRIGGER`，也不许出现 `GRANT ALL ... TO 客户端角色`；
 *     · M38/M39 把「预期授权面」写成**表 → 权限集**的对照表逐表比对（多一位即红），
 *       这样 support_tickets「只该 INSERT/SELECT」这类口径不会被下一次迁移悄悄放宽。
 *   仓库里能直接看到这条坑的两次前科：`v7-support-tickets.sql:22` 的 `REVOKE ALL ... FROM anon, PUBLIC`
 *   **漏了 authenticated**（于是 support_tickets 一直带着 ALL，直到 v12/v17 才补）；
 *   `v11-classroom-tables.sql:88-90` 对课堂三表**只 GRANT 没 REVOKE**。
 *
 *   ⚠️ 本节是**仓库口径**的静态断言，不是线上状态的证明：线上到底哪些表还带超额权限，
 *      只能连库查 `information_schema.role_table_grants`（见 docs/授权超额-全库扫描-2026-12-08.md）。
 *   ⚠️ `service_role` 不在本节判据内：它的授权来自平台默认与表属主，静态文件读不出真实面，
 *      必须连库核（同上文档「未能核实」一节）。
 *
 * 本门禁只做**静态**断言（不连数据库、不需要外网），全部读仓库文件。
 *
 * 用法：
 *   node .tools/verify-db-migrations.mjs
 *
 * 退出码：0 全绿；1 有断言失败；2 harness 自身出错。
 *
 * ⚠️ 纪律：**判据读的是代码，不是代码旁边的说明**——
 *   所有 SQL 判据都在**剥掉 `--` / `/* *\/` 注释之后**的正文上做
 *   （同族教训见 verify-db-contract.mjs:144-151）。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const rows = [];
let pass = 0;
let fail = 0;
function assert(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean（${typeof cond}）`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/* ═══════════════════ 0. 文件与正文 ═══════════════════ */
const V12_REL = '.tools/sql/v12-cloud-rls-and-ddl.sql';
const v12Exists = fs.existsSync(path.join(ROOT, V12_REL));
const v12Raw = v12Exists ? read(V12_REL) : '';

/** 剥掉 SQL 注释（行注释 + 块注释）——判据不能把注释当事实 */
const stripSqlComments = (s) =>
  s
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '');

const v12 = stripSqlComments(v12Raw);

/** .tools/sql 下全部版本化迁移（v*.sql）；run-*.sql 是一次性包装记录，不参与版本化幂等审计 */
const sqlDir = path.join(ROOT, '.tools/sql');
const versionedSqlFiles = fs.existsSync(sqlDir)
  ? fs.readdirSync(sqlDir).filter((f) => /^v\d+.*\.sql$/.test(f)).sort()
  : [];

assert(
  'M1 v12 迁移文件存在（v1~v11 是历史、不可改；补救只能新起 v12）',
  v12Exists && v12Raw.trim().length > 0,
  v12Exists ? `${V12_REL}（${v12Raw.length} 字节）` : `缺文件 ${V12_REL}`
);

/** 一组「必须存在」的文本断言（逐条判定，不用宽正则概括 —— 宽正则会被单点变异骗过） */
function needAll(code, label, items) {
  const missing = items.filter(([, re]) => !re.test(code)).map(([name]) => name);
  return assert(
    label,
    v12Exists && missing.length === 0,
    missing.length ? `缺：${missing.join('；')}` : `${items.length} 项齐备`
  );
}

/* ═══════════════════ 1. orders ═══════════════════ */
needAll(v12, 'M2 orders 表：建表 / 补列 / RLS / 只读策略 / ACL / 两个索引 齐备', [
  ['CREATE TABLE IF NOT EXISTS public.orders', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.orders\s*\(/i],
  ['ADD COLUMN IF NOT EXISTS（线上已有表时靠这段补列）', /ALTER\s+TABLE\s+public\.orders\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+owner_id/i],
  ['ENABLE ROW LEVEL SECURITY', /ALTER\s+TABLE\s+public\.orders\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i],
  ['SELECT 策略（只 TO authenticated）', /CREATE\s+POLICY\s+orders_own_select\s+ON\s+public\.orders\s+FOR\s+SELECT\s+TO\s+authenticated\s+USING\s*\(\s*owner_id\s*=\s*auth\.uid\(\)\s*\)/i],
  ['REVOKE ... FROM PUBLIC, anon', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.orders\s+FROM[^;]*\bPUBLIC\b[^;]*\banon\b/i],
  ['GRANT SELECT TO authenticated', /GRANT\s+SELECT\s+ON\s+TABLE\s+public\.orders\s+TO\s+authenticated/i],
  ['索引 (owner_id, created_at DESC)', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+orders_owner_created_idx\s+ON\s+public\.orders\s*\(\s*owner_id\s*,\s*created_at\s+DESC\s*\)/i],
  ['索引 (owner_id, paid_at)', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+orders_owner_paid_idx\s+ON\s+public\.orders\s*\(\s*owner_id\s*,\s*paid_at\s*\)/i]
]);
assert(
  'M3 orders 不得给客户端任何写策略（写入口只有服务端 SECURITY DEFINER 函数）',
  !/CREATE\s+POLICY\s+\w+\s+ON\s+public\.orders\s+FOR\s+(INSERT|UPDATE|DELETE)/i.test(v12),
  '出现 orders 的写策略 = 客户端可直插 status=paid 的订单'
);
assert(
  'M3b orders 对 authenticated 收回写权限（客户端无任何写入口；直插 status=paid 就能白嫖权益）',
  /REVOKE\s+INSERT\s*,\s*UPDATE\s*,\s*DELETE[\s\S]{0,80}?ON\s+TABLE\s+public\.orders\s+FROM\s+authenticated/i.test(v12),
  '缺 REVOKE ... FROM authenticated ⇒ 登录用户可直插已支付订单'
);
assert(
  'M4b feedback 对 authenticated 收回改删权限（客户端只插不改；status/reply 由后台 service_role 写）',
  /REVOKE\s+UPDATE\s*,\s*DELETE\s+ON\s+TABLE\s+public\.feedback\s+FROM\s+PUBLIC\s*,\s*authenticated/i.test(v12),
  '缺 REVOKE UPDATE, DELETE ⇒ 客户端能改自己的反馈（含后台答复）'
);

/* ═══════════════════ 2. feedback ═══════════════════ */
needAll(v12, 'M4 feedback 表：建表 / status+reply 列 / RLS / insert_own+select_own / ACL / 索引 齐备', [
  ['CREATE TABLE IF NOT EXISTS public.feedback', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.feedback\s*\(/i],
  ['ADD COLUMN IF NOT EXISTS status', /ALTER\s+TABLE\s+public\.feedback\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+status\b/i],
  ['ADD COLUMN IF NOT EXISTS reply', /ALTER\s+TABLE\s+public\.feedback\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+reply\b/i],
  ['ENABLE ROW LEVEL SECURITY', /ALTER\s+TABLE\s+public\.feedback\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i],
  ['insert_own 策略只 TO authenticated', /CREATE\s+POLICY\s+feedback_insert_own\s+ON\s+public\.feedback\s+FOR\s+INSERT\s+TO\s+authenticated\s+WITH\s+CHECK\s*\(\s*owner_id\s*=\s*auth\.uid\(\)\s*\)/i],
  ['select_own 策略只 TO authenticated', /CREATE\s+POLICY\s+feedback_select_own\s+ON\s+public\.feedback\s+FOR\s+SELECT\s+TO\s+authenticated\s+USING\s*\(\s*owner_id\s*=\s*auth\.uid\(\)\s*\)/i],
  ['REVOKE ... FROM PUBLIC, anon', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.feedback\s+FROM[^;]*\bPUBLIC\b[^;]*\banon\b/i],
  ['GRANT SELECT, INSERT TO authenticated', /GRANT\s+SELECT\s*,\s*INSERT\s+ON\s+TABLE\s+public\.feedback\s+TO\s+authenticated/i],
  ['索引 (owner_id, created_at DESC)', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+feedback_owner_created_idx\s+ON\s+public\.feedback\s*\(\s*owner_id\s*,\s*created_at\s+DESC\s*\)/i]
]);

/* ═══════════════════ 3. client_errors + log_client_error ═══════════════════ */
needAll(v12, 'M5 client_errors：建表 + RLS + 表权限全收 + log_client_error 函数（签名与代码一致）', [
  ['CREATE TABLE IF NOT EXISTS public.client_errors', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.client_errors\s*\(/i],
  ['ENABLE ROW LEVEL SECURITY', /ALTER\s+TABLE\s+public\.client_errors\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i],
  ['REVOKE ALL ... FROM PUBLIC, anon, authenticated', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.client_errors\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i],
  ['log_client_error 函数定义', /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.log_client_error\s*\(/i],
  ['参数 p_message', /p_message\s+text/i],
  ['参数 p_stack', /p_stack\s+text/i],
  ['参数 p_page', /p_page\s+text/i],
  ['参数 p_channel', /p_channel\s+text/i],
  ['参数 p_ua', /p_ua\s+text/i],
  ['SECURITY DEFINER', /SECURITY\s+DEFINER/i],
  ['SET search_path = public, pg_temp', /SET\s+search_path\s*=\s*public\s*,\s*pg_temp/i]
]);
assert(
  'M6 client_errors 不得有任何 RLS 策略（匿名共享 owner ⇒ 一开 SELECT 就能互读崩溃日志）',
  !/CREATE\s+POLICY\s+\w+\s+ON\s+public\.client_errors/i.test(v12),
  '出现 client_errors 的策略 = 匿名访客可互读崩溃日志（2026-10-23 实测踩过）'
);

/* ═══════════════════ 4. llm_events ═══════════════════ */
const llmAddCols = [
  ['model', /ALTER\s+TABLE\s+public\.llm_events\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+model\s+text\s+NOT\s+NULL\s+DEFAULT\s+''/i],
  ['prompt_chars', /ALTER\s+TABLE\s+public\.llm_events\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+prompt_chars\s+integer\s+NOT\s+NULL\s+DEFAULT\s+0/i],
  ['completion_chars', /ALTER\s+TABLE\s+public\.llm_events\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+completion_chars\s+integer\s+NOT\s+NULL\s+DEFAULT\s+0/i]
];
needAll(v12, 'M7 llm_events 补齐 model / prompt_chars / completion_chars 三列（缺列 ⇒ INSERT 42703 ⇒ 用量一行不落）', llmAddCols);
assert(
  'M8 llm_events 的三列补齐语句**恰好各出现一次**（重复补列说明迁移被手工改过）',
  (v12.match(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+(model|prompt_chars|completion_chars)/gi) || []).length === 3,
  `实际出现 ${(v12.match(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+(model|prompt_chars|completion_chars)/gi) || []).length} 次`
);
needAll(v12, 'M9 llm_events：RLS + 只读/只插策略 + 不授 UPDATE/DELETE（计数不可被清零）', [
  ['ENABLE ROW LEVEL SECURITY', /ALTER\s+TABLE\s+public\.llm_events\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i],
  ['own_select 策略', /CREATE\s+POLICY\s+llm_events_own_select\s+ON\s+public\.llm_events\s+FOR\s+SELECT\s+TO\s+authenticated/i],
  ['own_insert 策略', /CREATE\s+POLICY\s+llm_events_own_insert\s+ON\s+public\.llm_events\s+FOR\s+INSERT\s+TO\s+authenticated/i],
  ['REVOKE UPDATE, DELETE', /REVOKE\s+UPDATE\s*,\s*DELETE\s+ON\s+TABLE\s+public\.llm_events\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i]
]);

/* ═══════════════════ 5. 四张没开 RLS 的表 ═══════════════════ */
const NO_RLS_TABLES = ['app_secrets', 'paid_order_claims', 'promo_codes', 'promo_redemptions'];
const noRlsMissing = [];
for (const t of NO_RLS_TABLES) {
  const rls = new RegExp(`ALTER\\s+TABLE\\s+public\\.${t}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i');
  const rvk = new RegExp(`REVOKE\\s+ALL\\s+ON\\s+TABLE\\s+public\\.${t}\\s+FROM[^;]*\\bPUBLIC\\b[^;]*\\banon\\b`, 'i');
  if (!rls.test(v12)) noRlsMissing.push(`${t}: 缺 ENABLE ROW LEVEL SECURITY`);
  if (!rvk.test(v12)) noRlsMissing.push(`${t}: 缺 REVOKE ... FROM PUBLIC, anon`);
}
assert(
  'M10 app_secrets / paid_order_claims / promo_codes / promo_redemptions 四张表都开 RLS 且收回 PUBLIC+anon',
  v12Exists && noRlsMissing.length === 0,
  noRlsMissing.length ? noRlsMissing.join('；') : `${NO_RLS_TABLES.length} 张表齐备`
);
assert(
  'M11 app_secrets 额外禁 UPDATE/DELETE（表里是支付 HMAC 密钥明文）',
  /REVOKE\s+UPDATE\s*,\s*DELETE\s+ON\s+TABLE\s+public\.app_secrets\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i.test(v12),
  'app_secrets 的密钥可被改写/删除 ⇒ 已发放订单的验签凭据失效'
);

/* ═══════════════════ 6. student_* ═══════════════════ */
needAll(v12, 'M12 student_profiles 补 UNIQUE(owner_id)（幂等：先判存在再建）+ 三张表收回 PUBLIC/anon', [
  ['UNIQUE 判定块（DO $$ ... $$）', /DO\s+\$do\$\s*[\s\S]*?UNIQUE\s*\(\s*owner_id\s*\)\s*;/i],
  ['先查后建（判已有唯一索引）', /i\.indisunique[\s\S]{0,400}?a\.attname\s*=\s*'owner_id'/i],
  ['REVOKE student_profiles', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.student_profiles\s+FROM[^;]*\bPUBLIC\b[^;]*\banon\b/i],
  ['REVOKE student_sessions', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.student_sessions\s+FROM[^;]*\bPUBLIC\b[^;]*\banon\b/i],
  ['REVOKE student_facts', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.student_facts\s+FROM[^;]*\bPUBLIC\b[^;]*\banon\b/i]
]);

/* ═══════════════════ 7. purge_my_h5_data_v2 ═══════════════════ */
needAll(v12, 'M13 purge_my_h5_data_v2：函数体 / SECURITY DEFINER / search_path / 四张表 齐备', [
  ['CREATE OR REPLACE FUNCTION public.purge_my_h5_data_v2()', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data_v2\s*\(\s*\)/i],
  ['SECURITY DEFINER', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data_v2\s*\([\s\S]{0,400}?SECURITY\s+DEFINER/i],
  ['SET search_path = public, pg_temp', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data_v2\s*\([\s\S]{0,600}?SET\s+search_path\s*=\s*public\s*,\s*pg_temp/i],
  ['删 llm_events', /DELETE\s+FROM\s+public\.llm_events\s+WHERE\s+owner_id\s*=\s*auth\.uid\(\)/i],
  ['删 feedback', /DELETE\s+FROM\s+public\.feedback\s+WHERE\s+owner_id\s*=\s*auth\.uid\(\)/i],
  ['删 client_errors', /DELETE\s+FROM\s+public\.client_errors\s+WHERE\s+owner_id\s*=\s*auth\.uid\(\)/i],
  ['删 support_tickets（v7 的 PII，此前漏删）', /DELETE\s+FROM\s+public\.support_tickets\s+WHERE\s+owner_id\s*=\s*auth\.uid\(\)/i],
  ['缺表不算失败（undefined_table 被吃掉）', /EXCEPTION[\s\S]{0,400}?undefined_table/i]
]);

/** ACL 判据：三主体收回 + 只授 authenticated（多授主体即红） */
function checkFnAcl(code, fnName, label) {
  const re = new RegExp(
    `REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${fnName}\\s*\\(\\s*\\)\\s+FROM\\s+([^;]+);`,
    'i'
  );
  const m = code.match(re);
  const who = m ? m[1].split(',').map((s) => s.trim().toLowerCase()) : [];
  const grants = [
    ...code.matchAll(
      new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${fnName}\\s*\\(\\s*\\)\\s+TO\\s+([^;]+);`, 'gi')
    )
  ].flatMap((x) => x[1].split(',').map((s) => s.trim().toLowerCase()));
  const revokedOk = ['public', 'anon', 'authenticated'].every((x) => who.includes(x));
  const grantedOk = grants.length > 0 && grants.every((x) => x === 'authenticated');
  assert(
    label,
    revokedOk && grantedOk,
    `REVOKE主体=[${who.join(',') || '无'}] GRANT目标=[${grants.join(',') || '无'}]`
  );
}
checkFnAcl(v12, 'purge_my_h5_data_v2', 'M14 purge_my_h5_data_v2 的 ACL：REVOKE 三主体 + 只 GRANT authenticated');
checkFnAcl(v12, 'purge_my_h5_data', 'M15 原 purge_my_h5_data 的 ACL 同样收紧（客户端不换名也能受益）');

/* ═══════════════════ 8. 幂等性 ═══════════════════ */
const v12Tables = [...v12.matchAll(/CREATE\s+TABLE\s+((?:IF\s+NOT\s+EXISTS\s+)?[A-Za-z_][\w.]*)/gi)].map((m) =>
  m[1].replace(/\s+/g, ' ').trim()
);
const nonIdemTables = v12Tables.filter((t) => !/^IF\s+NOT\s+EXISTS\s/i.test(t));
assert(
  'M16 v12 的每条 CREATE TABLE 都带 IF NOT EXISTS（重跑即炸 ⇒ 半执行）',
  v12Exists && nonIdemTables.length === 0,
  nonIdemTables.length ? `缺 IF NOT EXISTS：${nonIdemTables.join('、')}` : `${v12Tables.length} 条 CREATE TABLE 全部幂等`
);
const v12Indexes = [...v12.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+((?:IF\s+NOT\s+EXISTS\s+)?[A-Za-z_][\w]*)/gi)].map((m) =>
  m[1].replace(/\s+/g, ' ').trim()
);
const nonIdemIdx = v12Indexes.filter((t) => !/^IF\s+NOT\s+EXISTS\s/i.test(t));
assert(
  'M17 v12 的每条 CREATE INDEX 都带 IF NOT EXISTS',
  v12Exists && nonIdemIdx.length === 0,
  nonIdemIdx.length ? `缺 IF NOT EXISTS：${nonIdemIdx.join('、')}` : `${v12Indexes.length} 条 CREATE INDEX 全部幂等`
);

/** 每条 CREATE POLICY 之前必须有同名 DROP POLICY IF EXISTS */
const policyDefs = [...v12.matchAll(/CREATE\s+POLICY\s+([A-Za-z_][\w]*)\s+ON\s+([A-Za-z_][\w.]*)/gi)].map((m) => ({
  name: m[1],
  table: m[2].replace(/\s+/g, ''),
  at: m.index
}));
const noDrop = policyDefs.filter((p) => {
  const before = v12.slice(0, p.at);
  const re = new RegExp(`DROP\\s+POLICY\\s+IF\\s+EXISTS\\s+${p.name}\\s+ON\\s+${p.table.replace('.', '\\.')}`, 'i');
  return !re.test(before);
});
assert(
  'M18 v12 的每条 CREATE POLICY 之前都有同名 DROP POLICY IF EXISTS（第二次跑炸在策略上 ⇒ 表建了策略没建）',
  v12Exists && noDrop.length === 0,
  noDrop.length ? `缺 DROP POLICY IF EXISTS：${noDrop.map((p) => `${p.name} ON ${p.table}`).join('、')}` : `${policyDefs.length} 条策略全部幂等`
);

/** v1 / v7 的非幂等缺口，必须在 v12 里有幂等补救（历史迁移不可改） */
const remediation = [
  ['v1 的 CREATE TABLE user_kv 缺 IF NOT EXISTS', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.user_kv\s*\(/i],
  ['v1 的 CREATE TABLE llm_events 缺 IF NOT EXISTS', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.llm_events\s*\(/i],
  ['v1 的 CREATE INDEX llm_events_owner_kind_time 缺 IF NOT EXISTS', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+llm_events_owner_kind_time/i],
  ['v7 的 CREATE POLICY support_tickets_insert_own 缺 DROP', /DROP\s+POLICY\s+IF\s+EXISTS\s+support_tickets_insert_own\s+ON\s+public\.support_tickets/i],
  ['v7 的 CREATE POLICY support_tickets_select_own 缺 DROP', /DROP\s+POLICY\s+IF\s+EXISTS\s+support_tickets_select_own\s+ON\s+public\.support_tickets/i],
  ['v7 的 CREATE TABLE support_tickets 的幂等副本', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.support_tickets\s*\(/i],
  ['v2 未执行 ⇒ feedback 的 insert_own 策略要在 v12 重做', /CREATE\s+POLICY\s+feedback_insert_own/i],
  ['v2 未执行 ⇒ feedback 的 select_own 策略要在 v12 重做', /CREATE\s+POLICY\s+feedback_select_own/i],
  ['v2 未执行 ⇒ user_kv 的 own_all 策略要在 v12 重做', /CREATE\s+POLICY\s+user_kv_own_all/i],
  ['v2 未执行 ⇒ llm_events 的两条策略要在 v12 重做', /CREATE\s+POLICY\s+llm_events_own_(select|insert)/i]
];
const missingRem = remediation.filter(([, re]) => !re.test(v12)).map(([n]) => n);
assert(
  'M19 v1/v2/v7 的幂等缺口已在 v12 补救（历史迁移不可改 ⇒ 补救必须落在 v12）',
  v12Exists && missingRem.length === 0,
  missingRem.length ? `未补救：${missingRem.join('；')}` : `${remediation.length} 项补救齐备`
);

/* ═══════════════════ 9. deleteAccount 的注销清单 ═══════════════════ */
const daSrc = fs.existsSync(path.join(ROOT, 'cloudfunctions/deleteAccount/index.js'))
  ? read('cloudfunctions/deleteAccount/index.js')
  : '';
const daCode = daSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const daArr = daCode.match(/const\s+collections\s*=\s*\[([\s\S]*?)\];/);
const daListed = daArr ? [...daArr[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
const daHasRefundBranch = /collection\('refund_attempts'\)[\s\S]{0,200}?where\(\s*\{\s*openid[\s\S]{0,200}?\.remove\(\)/.test(
  daCode
);
assert(
  'M20 deleteAccount 的注销清单覆盖 refund_attempts（存 openid 且 accepted 状态永久保留）',
  daListed.includes('refund_attempts') || daHasRefundBranch,
  daListed.includes('refund_attempts')
    ? '在 collections 清单里'
    : daHasRefundBranch
      ? '走独立的 openid 维度删除分支（等价覆盖）'
      : `清单=[${daListed.join(', ')}]，且没有 refund_attempts 的删除分支`
);
assert(
  'M21 deleteAccount 删 refund_attempts 时按 openid 过滤（不能误删别人的退款审计）',
  daHasRefundBranch || (daListed.includes('refund_attempts') && /where\(\s*\{\s*openid:\s*OPENID\s*\}\)/.test(daCode)),
  '必须 where({ openid: OPENID })；整表删会把别人的退款记录也删掉'
);
assert(
  'M22 deleteAccount 的 refund_attempts 删除失败必须计入 failed（不得静默成功）',
  /failed\.push\(\s*'refund_attempts'\s*\)/.test(daCode),
  '缺 failed.push ⇒ 删失败会被报成「已删除全部」'
);

/* ═══════════════════ 10. 列一致性：代码 ↔ SQL ═══════════════════ */
/** 解析所有 .tools/sql/*.sql 里定义出来的「表 → 列集合」 */
function collectSqlSchema() {
  const schema = new Map();
  const add = (table, cols) => {
    const t = table.toLowerCase();
    const set = schema.get(t) || new Set();
    for (const c of cols) set.add(String(c).toLowerCase());
    schema.set(t, set);
  };
  for (const f of fs.readdirSync(sqlDir).filter((x) => x.endsWith('.sql'))) {
    const code = stripSqlComments(fs.readFileSync(path.join(sqlDir, f), 'utf8'));
    // CREATE TABLE [IF NOT EXISTS] [public.]name ( ... )
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([A-Za-z_][\w]*)\s*\(/gi;
    let m;
    while ((m = re.exec(code))) {
      const table = m[1];
      let i = re.lastIndex;
      let depth = 1;
      while (i < code.length && depth > 0) {
        const ch = code[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
        i++;
      }
      const body = code.slice(re.lastIndex, i - 1);
      const cols = [];
      for (const line of body.split('\n')) {
        const t = line.trim();
        const cm = /^([A-Za-z_][A-Za-z0-9_]*)\s+[A-Za-z]/.exec(t);
        if (!cm) continue;
        const name = cm[1].toLowerCase();
        if (['primary', 'unique', 'constraint', 'check', 'foreign', 'exclude', 'like'].includes(name)) continue;
        cols.push(name);
      }
      add(table, cols);
      re.lastIndex = i;
    }
    // ALTER TABLE x ADD COLUMN [IF NOT EXISTS] col
    const re2 = /ALTER\s+TABLE\s+(?:ONLY\s+)?(?:public\.)?([A-Za-z_][\w]*)\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)/gi;
    while ((m = re2.exec(code))) add(m[1], [m[2]]);
  }
  return schema;
}

/** 取配对的花括号块 */
function balanced(text, start) {
  if (text[start] !== '{') return '';
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return '';
}

/** 解析对象字面量的顶层键名 */
function objectKeys(objText) {
  const inner = objText.replace(/^\{/, '').replace(/\}$/, '');
  const parts = [];
  let depth = 0;
  let cur = '';
  let inStr = null;
  for (const ch of inner) {
    if (inStr) {
      cur += ch;
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      cur += ch;
      continue;
    }
    if (ch === '{' || ch === '[' || ch === '(') depth++;
    if (ch === '}' || ch === ']' || ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const keys = [];
  for (const p of parts) {
    const m = /^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(p);
    if (m) keys.push(m[1]);
  }
  return keys;
}

/** 解析代码里 from('table').insert({...}) / .select('a,b') 用到的列 */
function collectCodeUsage(rel) {
  const src = read(rel);
  const usages = [];
  const re = /\.from\(\s*'([^']+)'\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const table = m[1];
    const next = src.indexOf('.from(', m.index + 1);
    const chunk = src.slice(m.index, next === -1 ? src.length : next);
    const sel = /\.select\(\s*([^)]*)\)/.exec(chunk);
    if (sel) {
      // select 的参数可能是字面量，也可能是**常量**（cloudOrders.ts 的 ORDER_COLUMNS）——
      // 常量必须回查它的定义，否则这条判据会「看不见」orders 的读列。
      let raw = sel[1].trim();
      if (!/^['"`]/.test(raw)) {
        const idm = /^([A-Za-z_$][\w$]*)$/.exec(raw);
        const decl = idm
          ? new RegExp(`const\\s+${idm[1]}\\s*=\\s*['"\`]([^'"\`]*)['"\`]`).exec(src)
          : null;
        raw = decl ? decl[1] : '';
      }
      const cols = raw
        .replace(/^['"`]/, '')
        .replace(/['"`]$/, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      usages.push({ file: rel, table, kind: 'select', cols });
    }
    const ins = /\.insert\(\s*\{/.exec(chunk);
    if (ins) {
      const braceAt = ins.index + ins[0].length - 1;
      const obj = balanced(chunk, braceAt);
      usages.push({ file: rel, table, kind: 'insert', cols: objectKeys(obj) });
    }
  }
  return usages;
}

const sqlSchema = collectSqlSchema();
const CODE_FILES = ['src/services/cloudDb.ts', 'src/services/cloudOrders.ts'];
const usages = CODE_FILES.flatMap(collectCodeUsage);
const schemaGaps = [];
for (const u of usages) {
  const cols = sqlSchema.get(u.table.toLowerCase());
  if (!cols) {
    schemaGaps.push(`${u.table}（${u.file} ${u.kind}）：SQL 迁移里没有这张表的 CREATE`);
    continue;
  }
  for (const c of u.cols) {
    if (!cols.has(c.toLowerCase())) {
      schemaGaps.push(`${u.table}.${c}（${u.file} ${u.kind}）：SQL 迁移里查不到这一列`);
    }
  }
}
assert(
  'M23 代码用到的表/列在 SQL 迁移里都能找到（缺一列 ⇒ PostgREST 整条 SELECT 400，页面读不到数据）',
  usages.length > 0 && schemaGaps.length === 0,
  schemaGaps.length
    ? schemaGaps.join('；')
    : `核对了 ${usages.length} 处读写（${usages.map((u) => `${u.table}[${u.kind}]`).join(', ')}）`
);
assert(
  'M24 代码确实在读写 feedback / llm_events / orders（判据本身不是瞎的）',
  ['feedback', 'llm_events', 'orders'].every((t) => usages.some((u) => u.table === t)),
  `实际用到：${[...new Set(usages.map((u) => u.table))].join(', ')}`
);

/* ═══════════════════ 11. RPC 签名 ↔ SQL 函数定义 ═══════════════════ */
function collectSqlFunctions() {
  const defs = new Map();
  for (const f of fs.readdirSync(sqlDir).filter((x) => x.endsWith('.sql'))) {
    const code = stripSqlComments(fs.readFileSync(path.join(sqlDir, f), 'utf8'));
    const re = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?([A-Za-z_][\w]*)\s*\(([^)]*)\)/gi;
    let m;
    while ((m = re.exec(code))) {
      const name = m[1];
      const params = m[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const pm = /^([A-Za-z_][\w]*)\s+[A-Za-z]/i.exec(s);
          return pm ? pm[1] : null;
        })
        .filter(Boolean)
        .sort();
      const list = defs.get(name) || [];
      list.push({ file: f, params });
      defs.set(name, list);
    }
  }
  return defs;
}
const sqlFns = collectSqlFunctions();
const rpcCalls = [];
for (const rel of CODE_FILES) {
  const src = read(rel);
  const re = /\.rpc(?:<[^>]*>)?\(\s*'([^']+)'\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    rpcCalls.push({ file: rel, name: m[1], params: objectKeys(`{${m[2]}}`).sort() });
  }
}
const rpcGaps = [];
for (const call of rpcCalls) {
  const defs = sqlFns.get(call.name);
  if (!defs || defs.length === 0) {
    rpcGaps.push(`${call.name}（${call.file}）：SQL 迁移里没有这个函数的定义`);
    continue;
  }
  const sets = new Set(defs.map((d) => d.params.join(',')));
  if (sets.size > 1) rpcGaps.push(`${call.name}：SQL 里有多个不同签名的定义（PostgREST 会歧义）`);
  const want = call.params.join(',');
  if (![...sets].includes(want)) {
    rpcGaps.push(`${call.name}：代码参数 [${want}] ≠ SQL 定义 [${[...sets].join(' | ')}]`);
  }
}
assert(
  'M25 客户端调用的 RPC 函数在 SQL 里存在且签名逐字一致（PostgREST 按参数名匹配，不一致即 PGRST202）',
  rpcCalls.length > 0 && rpcGaps.length === 0,
  rpcGaps.length ? rpcGaps.join('；') : `核对了 ${rpcCalls.length} 个 RPC：${rpcCalls.map((c) => c.name).join(', ')}`
);

/* ═══════════════════ 12. v17：只补 v12 漏建的四张表（2026-12-08） ═══════════════════ */
/**
 * 判据的强度取「归一化后逐语句文本比对」，不是关键词抽查：
 *   关键词判据挡不住「列类型被改、但 owner_id 还在」这种漂移，而这次的验收标准正是
 *   「定义与 v12 一致」。所以四张表的 CREATE TABLE / 5 条索引 / 5 条策略 /
 *   9 条 ACL / 1 个 UNIQUE DO 块，全部与 v12 原文比文本（去注释、折叠空白后）。
 */
const V17_REL = '.tools/sql/v17-v12-missing-tables.sql';
const v17Exists = fs.existsSync(path.join(ROOT, V17_REL));
const v17Raw = v17Exists ? read(V17_REL) : '';
const v17 = stripSqlComments(v17Raw);
const MISSING = ['support_tickets', 'student_profiles', 'student_sessions', 'student_facts'];

/** 归一化：折叠空白 + 去尾分号 + 小写（只用于比较，不改 SQL 语义） */
const normSql = (s) => s.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim().toLowerCase();

/** 取 `CREATE TABLE [IF NOT EXISTS] public.X (…)` 整条语句（按括号配平，不按分号切） */
function tableStmts(code) {
  const out = new Map();
  const re = /CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([A-Za-z_][\w]*)\s*\(/gi;
  let m;
  while ((m = re.exec(code))) {
    let i = re.lastIndex;
    let depth = 1;
    while (i < code.length && depth > 0) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') depth--;
      i++;
    }
    const end = code.indexOf(';', i);
    out.set(m[2].toLowerCase(), {
      stmt: normSql(code.slice(m.index, end === -1 ? code.length : end + 1)),
      idem: Boolean(m[1])
    });
    re.lastIndex = i;
  }
  return out;
}

/** `CREATE [UNIQUE] INDEX [IF NOT EXISTS] name ON table …;` */
function indexStmts(code) {
  const out = new Map();
  for (const m of code.matchAll(
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w]*)\s+ON\s+(?:public\.)?([A-Za-z_][\w]*)[^;]*;/gi
  )) {
    out.set(m[2].toLowerCase(), { stmt: normSql(m[0]), table: m[3].toLowerCase(), idem: Boolean(m[1]) });
  }
  return out;
}

/** `DROP POLICY IF EXISTS …` 与 `CREATE POLICY …`（键 = 策略名@表名） */
function policyStmts(code) {
  const drops = new Set();
  for (const m of code.matchAll(/DROP\s+POLICY\s+IF\s+EXISTS\s+([A-Za-z_][\w]*)\s+ON\s+(?:public\.)?([A-Za-z_][\w]*)/gi)) {
    drops.add(`${m[1].toLowerCase()}@${m[2].toLowerCase()}`);
  }
  const creates = new Map();
  for (const m of code.matchAll(/CREATE\s+POLICY\s+([A-Za-z_][\w]*)\s+ON\s+(?:public\.)?([A-Za-z_][\w]*)[^;]*;/gi)) {
    creates.set(`${m[1].toLowerCase()}@${m[2].toLowerCase()}`, normSql(m[0]));
  }
  return { drops, creates };
}

/** 只取这四张表上的 REVOKE/GRANT（v12 里其余表的 ACL 不属于本文件） */
const aclStmts = (code) =>
  [...code.matchAll(/(?:REVOKE|GRANT)[^;]*;/gi)]
    .map((m) => normSql(m[0]))
    .filter((s) => MISSING.some((t) => s.includes(`public.${t}`)))
    .sort();

const doStmts = (code) => [...code.matchAll(/DO\s+\$do\$[\s\S]*?\$do\$\s*;/gi)].map((m) => normSql(m[0]));

// —— M26 编号 / 顺序 / 命名 ——
const versionNums = versionedSqlFiles.map((f) => Number(/^v(\d+)/.exec(f)[1]));
const dupNums = [...new Set(versionNums.filter((n, i) => versionNums.indexOf(n) !== i))].sort((a, b) => a - b);
const namingBad = versionedSqlFiles.filter((f) => !/^v\d+-[a-z0-9][a-z0-9-]*\.sql$/.test(f));
const maxNum = versionNums.length ? Math.max(...versionNums) : 0;
assert(
  'M26 v17 存在、命名合规、编号 ≥17（允许 v18+ 继续递增）；历史重复号只允许 v10（两个文件均已执行）',
  v17Exists &&
    versionedSqlFiles.filter((f) => /^v17-/.test(f)).length === 1 &&
    namingBad.length === 0 &&
    maxNum >= 17 &&
    dupNums.every((n) => n === 10),
  `版本号=[${versionNums.join(',')}] 命名不合规=[${namingBad.join(',') || '无'}] 重复号=[${dupNums.join(',') || '无'}]`
);
assert(
  'M26b v17 文件头登记了顺序：v14/v15/v16 已在线上执行，本文件承接 v16（本地缺号是有意的）',
  v17Exists && /\bv14\b/.test(v17Raw) && /\bv15\b/.test(v17Raw) && /\bv16\b/.test(v17Raw),
  v17Exists ? '文件头含 v14 / v15 / v16 的顺序说明' : `缺文件 ${V17_REL}`
);

// —— M27 覆盖恰好四张表 ——
const v17Tables = tableStmts(v17);
const v17TableNames = [...v17Tables.keys()].sort();
const wantTableNames = [...MISSING].sort();
assert(
  'M27 v17 恰好创建这四张表（多一张 = 夹带 v12 其它对象；少一张 = 缺口没补）',
  v17Exists && v17TableNames.length === 4 && v17TableNames.every((t, i) => t === wantTableNames[i]),
  `实际=[${v17TableNames.join(',') || '无'}]`
);
assert(
  'M27b v17 的四条 CREATE TABLE 全部带 IF NOT EXISTS（重跑不能炸）',
  v17Exists && [...v17Tables.values()].every((t) => t.idem),
  v17Exists ? `带 IF NOT EXISTS ${[...v17Tables.values()].filter((t) => t.idem).length}/${v17Tables.size}` : '缺文件'
);

// —— M28 定义与 v12 逐字一致（整条语句文本比较） ——
const v12TableStmts = tableStmts(v12);
const tableDrift = MISSING.filter((t) => {
  const a = v12TableStmts.get(t);
  const b = v17Tables.get(t);
  return !a || !b || a.stmt !== b.stmt;
});
assert(
  'M28 v17 四张表的 CREATE TABLE 与 v12 逐字一致（列名/类型/默认值/CHECK/UNIQUE 全覆盖，归一化后整条比较）',
  v17Exists && tableDrift.length === 0,
  tableDrift.length ? `与 v12 不一致：${tableDrift.join('、')}` : `${MISSING.length} 张表逐字一致`
);

// —— M29 索引 ——
const WANT_IDX = {
  support_tickets: ['support_tickets_owner_created_idx'],
  student_profiles: ['student_profiles_owner_idx'],
  student_sessions: ['student_sessions_owner_time_idx'],
  student_facts: ['student_facts_owner_seen_idx', 'student_facts_owner_content_idx']
};
const WANT_IDX_ALL = Object.values(WANT_IDX).flat();
const v12Idx = indexStmts(v12);
const v17Idx = indexStmts(v17);
const idxDrift = [];
for (const [t, names] of Object.entries(WANT_IDX)) {
  for (const n of names) {
    const a = v12Idx.get(n);
    const b = v17Idx.get(n);
    if (!a || !b) idxDrift.push(`${n}（${!a ? 'v12 缺' : 'v17 缺'}）`);
    else if (a.stmt !== b.stmt) idxDrift.push(`${n}（语句与 v12 不一致）`);
    else if (b.table !== t) idxDrift.push(`${n}（挂在 ${b.table}，应为 ${t}）`);
  }
}
const idxExtra = [...v17Idx.keys()].filter((n) => !WANT_IDX_ALL.includes(n));
assert(
  'M29 v17 的 5 条索引与 v12 逐字一致（名称/所属表/列序），且没有多建',
  v17Exists && idxDrift.length === 0 && idxExtra.length === 0,
  [...idxDrift, ...(idxExtra.length ? [`多建：${idxExtra.join('、')}`] : [])].join('；') || `${WANT_IDX_ALL.length} 条一致`
);
assert(
  'M29b v17 的每条 CREATE INDEX 都带 IF NOT EXISTS',
  v17Exists && [...v17Idx.values()].length === 5 && [...v17Idx.values()].every((x) => x.idem),
  v17Exists ? `带 IF NOT EXISTS ${[...v17Idx.values()].filter((x) => x.idem).length}/${v17Idx.size}` : '缺文件'
);

// —— M30 RLS ——
const rlsMissing = MISSING.filter(
  (t) => !new RegExp(`ALTER\\s+TABLE\\s+public\\.${t}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`, 'i').test(v17)
);
assert(
  'M30 v17 对四张表都 ENABLE ROW LEVEL SECURITY（与 v12 同一条语句，不是"只建表"）',
  v17Exists && rlsMissing.length === 0,
  rlsMissing.length ? `缺：${rlsMissing.join('、')}` : '4 张表都开了 RLS'
);

// —— M31 策略（含"先 DROP 再 CREATE"的幂等） ——
const WANT_POL = [
  'support_tickets_insert_own@support_tickets',
  'support_tickets_select_own@support_tickets',
  'student_profiles_own_all@student_profiles',
  'student_sessions_own_all@student_sessions',
  'student_facts_own_all@student_facts'
];
const v12Pol = policyStmts(v12);
const v17Pol = policyStmts(v17);
const polProblems = [];
for (const k of WANT_POL) {
  if (!v17Pol.creates.has(k)) polProblems.push(`${k}：v17 缺 CREATE POLICY`);
  else if (!v17Pol.drops.has(k)) polProblems.push(`${k}：CREATE 前没有 DROP POLICY IF EXISTS`);
  else if (!v12Pol.creates.has(k) || v12Pol.creates.get(k) !== v17Pol.creates.get(k)) {
    polProblems.push(`${k}：策略正文与 v12 不一致`);
  }
}
const polExtra = [...v17Pol.creates.keys()].filter((k) => !WANT_POL.includes(k));
assert(
  'M31 v17 的 5 条策略与 v12 逐字一致，且每条 CREATE 之前都有同名 DROP POLICY IF EXISTS',
  v17Exists && polProblems.length === 0 && polExtra.length === 0,
  [...polProblems, ...(polExtra.length ? [`多建：${polExtra.join('、')}`] : [])].join('；') || '5 条策略一致且幂等'
);

// —— M32 表级权限 ——
const v12Acl = aclStmts(v12);
const v17Acl = aclStmts(v17);
const aclOnlyV12 = v12Acl.filter((s) => !v17Acl.includes(s));
const aclOnlyV17 = v17Acl.filter((s) => !v12Acl.includes(s));
assert(
  'M32 v17 的 REVOKE/GRANT 与 v12 完全一致（support_tickets 只授 INSERT,SELECT；课堂三表授四种 DML）',
  v17Exists && v12Acl.length === v17Acl.length && aclOnlyV12.length === 0 && aclOnlyV17.length === 0,
  aclOnlyV12.length || aclOnlyV17.length
    ? `v12 独有=${aclOnlyV12.length} 条 / v17 独有=${aclOnlyV17.length} 条：${[...aclOnlyV12, ...aclOnlyV17].join(' | ')}`
    : `${v17Acl.length} 条一致`
);

// —— M33 UNIQUE(owner_id) DO 块 ——
const v12Do = doStmts(v12);
const v17Do = doStmts(v17);
assert(
  'M33 student_profiles 的 UNIQUE(owner_id) DO 块与 v12 逐字一致（先查 pg_index 再 ADD CONSTRAINT）',
  v17Exists && v17Do.length === 1 && v12Do.length === 1 && v17Do[0] === v12Do[0],
  `v12 DO 块 ${v12Do.length} 个 / v17 DO 块 ${v17Do.length} 个` +
    (v17Do.length === 1 && v12Do.length === 1 && v17Do[0] !== v12Do[0] ? '：正文不一致' : '')
);

// —— M34 边界：不碰其它对象 ——
const touchedTables = [
  ...v17.matchAll(/\b(?:ALTER|DROP|CREATE)\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([A-Za-z_][\w]*)/gi)
].map((m) => m[1].toLowerCase());
const outsideTables = [...new Set(touchedTables.filter((t) => !MISSING.includes(t)))];
const forbiddenObj = /CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|TYPE|SEQUENCE|TRIGGER|EXTENSION|SCHEMA)\b/i.test(v17);
assert(
  'M34 v17 不碰其它对象：没有第五张表，没有 CREATE FUNCTION/TYPE/SEQUENCE/TRIGGER/EXTENSION',
  v17Exists && outsideTables.length === 0 && !forbiddenObj,
  `${outsideTables.length ? `越界表：${outsideTables.join('、')}` : ''}${forbiddenObj ? ' 出现禁止的 CREATE 对象' : ''}`.trim() ||
    `只涉及 ${MISSING.length} 张表`
);

// —— M35 自检与回滚说明（交付要求本身也要可判） ——
assert(
  'M35 v17 文件头含只读自检（0-A~0-G）与回滚说明（只 DROP 这四张表 + 明确"会丢数据"）',
  v17Exists &&
    /0-G/.test(v17Raw) &&
    /§4\. 回滚/.test(v17Raw) &&
    /DROP TABLE IF EXISTS public\.support_tickets/.test(v17Raw) &&
    /DROP TABLE IF EXISTS public\.student_profiles/.test(v17Raw) &&
    /(不可恢复|数据损失|丢数据)/.test(v17Raw),
  v17Exists ? '自检 0-A~0-G + 回滚段 + 丢数据提示 齐备' : '缺文件'
);

/* ═══════════════════ 13. 新建表授权面：先 REVOKE ALL 再按需 GRANT（2026-12-08） ═══════════════════ */
/**
 * 判据读取顺序 = **版本号顺序**（不是文件名字典序 —— 字典序会把 v10 排到 v2 前面，
 * 于是"先授后收"的语义会算反）。v10 有两个文件且都已执行，同号内按文件名排。
 */
const ACL_ALL = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const CLIENT_ROLES = ['public', 'anon', 'authenticated'];
const DANGEROUS_PRIVS = ['TRUNCATE', 'REFERENCES', 'TRIGGER'];

/** 表级 ACL：`REVOKE|GRANT <privs> ON TABLE [ONLY] [public.]t1[, public.t2 …] FROM|TO <roles>;` */
function parseTableAcl(code, meta) {
  const out = [];
  const re = /\b(REVOKE|GRANT)\s+([A-Za-z][A-Za-z,\s]*?)\s+ON\s+TABLE\s+((?:ONLY\s+)?[^;]+?)\s+(FROM|TO)\s+([^;]+);/gi;
  let m;
  while ((m = re.exec(code))) {
    const privs = m[2].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    out.push({
      ...meta,
      kind: m[1].toUpperCase(),
      bits: privs.includes('ALL') ? ACL_ALL : privs,
      tables: m[3]
        .split(',')
        .map((s) => s.trim().replace(/^ONLY\s+/i, '').replace(/^public\./i, '').toLowerCase())
        .filter(Boolean),
      roles: m[5].split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
      at: m.index
    });
  }
  return out;
}

const versionedFiles = versionedSqlFiles
  .map((f) => ({ f, n: Number(/^v(\d+)/.exec(f)[1]) }))
  .sort((a, b) => a.n - b.n || a.f.localeCompare(b.f));
const fileCode = new Map(versionedFiles.map((x) => [x.f, stripSqlComments(read(`.tools/sql/${x.f}`))]));
const tableAcl = versionedFiles.flatMap((x) => parseTableAcl(fileCode.get(x.f), { version: x.n, file: x.f }));

/**
 * 累积残余权限：基线取**最坏情况** = 平台默认把 ALL 授给每个客户端角色，
 * 再按版本顺序施加全部 REVOKE（减）/ GRANT（加）。service_role 不参与客户端判据。
 */
function residualFor(table) {
  const res = { public: new Set(ACL_ALL), anon: new Set(ACL_ALL), authenticated: new Set(ACL_ALL) };
  for (const st of tableAcl) {
    if (!st.tables.includes(table)) continue;
    for (const role of st.roles) {
      if (!CLIENT_ROLES.includes(role)) continue;
      for (const bit of st.bits) {
        if (st.kind === 'REVOKE') res[role].delete(bit);
        else res[role].add(bit);
      }
    }
  }
  return res;
}

// —— M36 逐表检查「先全收回、再按需授」 ——
/** 新口径从 v17 起算：v12 已部分执行且一个字节都不许改，回溯判它只会逼人改历史 */
const ACL_START_VERSION = 17;
const aclRuleProblems = [];
const aclRuleChecked = [];
for (const x of versionedFiles.filter((v) => v.n >= ACL_START_VERSION)) {
  for (const t of tableStmts(fileCode.get(x.f)).keys()) {
    const stmts = tableAcl.filter((s) => s.file === x.f && s.tables.includes(t));
    const fullRevoke = stmts.find(
      (s) => s.kind === 'REVOKE' && s.bits.length === ACL_ALL.length && CLIENT_ROLES.every((r) => s.roles.includes(r))
    );
    const firstGrant = stmts.find((s) => s.kind === 'GRANT');
    aclRuleChecked.push(`${x.f}:${t}`);
    if (!fullRevoke) {
      aclRuleProblems.push(`${x.f} 的 ${t}：没有一条 REVOKE ALL 同时覆盖 PUBLIC+anon+authenticated`);
    } else if (firstGrant && fullRevoke.at > firstGrant.at) {
      aclRuleProblems.push(`${x.f} 的 ${t}：REVOKE ALL 排在 GRANT 之后（先授再收 = 最终态依赖语句顺序）`);
    }
  }
}
assert(
  `M36 v≥${ACL_START_VERSION} 的新建表必须先 REVOKE ALL FROM PUBLIC, anon, authenticated 再按需 GRANT（只写 GRANT ⇒ 平台默认的 TRUNCATE/REFERENCES/TRIGGER 仍在）`,
  aclRuleChecked.length > 0 && aclRuleProblems.length === 0,
  aclRuleProblems.length ? aclRuleProblems.join('；') : `${aclRuleChecked.length} 张新建表都是「先全收回、再按需授」`
);

// —— M37 客户端残余权限不得含危险位 ——
const allAclTables = [...new Set(tableAcl.flatMap((s) => s.tables))].sort();
const grantAllToClient = tableAcl.filter(
  (s) => s.kind === 'GRANT' && s.bits.length === ACL_ALL.length && s.roles.some((r) => CLIENT_ROLES.includes(r))
);
const dangerousLeftover = [];
for (const t of allAclTables) {
  const res = residualFor(t);
  for (const role of CLIENT_ROLES) {
    const bad = [...res[role]].filter((b) => DANGEROUS_PRIVS.includes(b)).sort();
    if (bad.length) dangerousLeftover.push(`${t}@${role}=${bad.join('/')}`);
  }
}
assert(
  'M37 按全部迁移累积核算，任何客户端角色都不残留 TRUNCATE / REFERENCES / TRIGGER，且没有 GRANT ALL 给客户端角色（= 这条系统性坑的正面判据）',
  allAclTables.length > 0 && dangerousLeftover.length === 0 && grantAllToClient.length === 0,
  [
    ...dangerousLeftover,
    ...grantAllToClient.map((s) => `${s.file}:${s.kind} ALL → ${s.roles.join(',')}`)
  ].join('；') || `核了 ${allAclTables.length} 张表的残余权限，危险位为 0`
);

/** 授权面对照表：表 → authenticated 应有的权限（顺序无关，比对前排序） */
const EXPECTED_SURFACE = {
  support_tickets: ['INSERT', 'SELECT'],
  student_profiles: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  student_sessions: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  student_facts: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  orders: ['SELECT'],
  feedback: ['INSERT', 'SELECT'],
  llm_events: ['INSERT', 'SELECT'],
  user_kv: ['DELETE', 'INSERT', 'SELECT', 'UPDATE']
};
function surfaceProblems(tables) {
  const problems = [];
  for (const t of tables) {
    const want = EXPECTED_SURFACE[t];
    const res = residualFor(t);
    const got = [...res.authenticated].sort().join(',');
    const wantSorted = [...want].sort().join(',');
    if (got !== wantSorted) {
      problems.push(`${t}: authenticated=${[...res.authenticated].sort().join('+') || '∅'}（应为 ${[...want].sort().join('+') || '∅'}）`);
    }
    for (const role of ['anon', 'public']) {
      if (res[role].size) problems.push(`${t}: ${role}=${[...res[role]].sort().join('+')}（应为 ∅）`);
    }
  }
  return problems;
}
const ticketProblems = surfaceProblems(['support_tickets']);
assert(
  'M38 support_tickets 的授权面 = authenticated 仅 INSERT/SELECT，anon 与 PUBLIC 为空（工单带 contact/user_ref 两个 PII；多一位 UPDATE/DELETE 就能改别人的注销申请）',
  ticketProblems.length === 0,
  ticketProblems.join('；') ||
    `authenticated=INSERT+SELECT，anon=∅，PUBLIC=∅`
);
const classroomProblems = surfaceProblems([
  'student_profiles',
  'student_sessions',
  'student_facts',
  'orders',
  'feedback',
  'llm_events',
  'user_kv'
]);
assert(
  'M39 课堂三表 / orders / feedback / llm_events / user_kv 的授权面与口径一致（残余权限逐表比对，多一位即红）',
  classroomProblems.length === 0,
  classroomProblems.join('；') || `7 张表与对照表逐位一致`
);

/* ═══════════════════ 12. 客服工单台（v22，2026-12-09） ═══════════════════
 * 这一组守的是「第二个人不给全量个人信息权限」这件事本身：
 *   · 新对象是否真的先 REVOKE ALL 再按需 GRANT；
 *   · 回复表是否只有 SELECT（写只能走函数，否则客户端可以伪造「管理员回复」）；
 *   · 每个函数是否 SECURITY DEFINER + search_path + 只给 authenticated；
 *   · 写函数是否都带身份门禁、都落 admin_actions。
 * 判据读的是**剥掉注释后的 SQL 正文** —— 注释里写着「已 REVOKE」而正文没有，必须红。
 * 行为层另有一份执行级对照（交付物里的 pgsandbox.mjs）：在 WASM Postgres 上跑同一份
 * SQL，断言管理员 / 客服 / 普通用户 / 匿名四种身份的读写边界 31 条。本组管静态形状。
 */
const V22_REL = '.tools/sql/v24-support-tickets-console.sql';
const v22Raw = fs.existsSync(path.join(ROOT, V22_REL)) ? read(V22_REL) : '';
const v22 = stripSqlComments(v22Raw);

assert(
  'G1 v22 客服工单脚本存在且非空',
  v22.length > 500,
  v22 ? `${V22_REL}，正文 ${v22.length} 字符` : '缺文件'
);

const v22Tables = [...v22.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.(\w+)/gi)].map((m) => m[1]);
const missingRevoke = v22Tables.filter((t) => {
  const re = new RegExp(`REVOKE\\s+ALL\\s+ON\\s+TABLE\\s+public\\.${t}\\s+FROM\\s+PUBLIC\\s*,\\s*anon\\s*,\\s*authenticated`, 'i');
  return !re.test(v22);
});
assert(
  'G2 v22 里每张新表都显式 REVOKE ALL FROM PUBLIC, anon, authenticated（再按需 GRANT）',
  v22Tables.length >= 2 && missingRevoke.length === 0,
  missingRevoke.length ? `缺 REVOKE：${missingRevoke.join(', ')}` : `新表：${v22Tables.join(', ')}`
);

assert(
  'G3 ticket_replies 开了 RLS，且有「用户读自己」与「客服读全部」两条 SELECT 策略',
  /ALTER\s+TABLE\s+public\.ticket_replies\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(v22) &&
    /CREATE\s+POLICY\s+ticket_replies_select_own[\s\S]{0,200}?ticket_owner\s*=\s*auth\.uid\(\)/i.test(v22) &&
    /CREATE\s+POLICY\s+ticket_replies_select_staff[\s\S]{0,160}?is_ticket_staff\(\)/i.test(v22),
  'own 策略绑定 ticket_owner = auth.uid()，staff 策略绑定 is_ticket_staff()'
);

assert(
  'G4 匿名工单（owner_id = anon）的回复不对用户可见 —— 防「匿名访客互读」',
  /ticket_owner\s*<>\s*'anon'/i.test(v22) &&
    /visible_to_user/i.test(v22) &&
    /v_owner\s*<>\s*'anon'/i.test(v22),
  'own 策略与 reply 写入都排除 owner=anon，且落 visible_to_user'
);

/* ticket_replies 对 authenticated 只能 SELECT：写权限出现任何一个即红 */
const replyGrants = [...v22.matchAll(/GRANT\s+([A-Z, ]+)\s+ON\s+TABLE\s+public\.ticket_replies\s+TO\s+([\w, ]+)/gi)];
const badReplyGrant = replyGrants.some(([, privs, roles]) =>
  /\bauthenticated\b/i.test(roles) && /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(privs)
);
assert(
  'G5 authenticated 对 ticket_replies 只有 SELECT（回复不能由客户端直接 INSERT）',
  replyGrants.some(([, privs, roles]) => /\bauthenticated\b/i.test(roles) && /SELECT/i.test(privs)) && !badReplyGrant,
  badReplyGrant ? '出现了写权限 GRANT' : replyGrants.map((g) => g[0]).join('；')
);

/* 函数级：SECURITY DEFINER + search_path + REVOKE/GRANT EXECUTE */
const fnDefs = [...v22.matchAll(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.(\w+)\s*\(([\s\S]*?)\$\$;/gi)]
  .map((m) => ({ name: m[1], body: m[2] }));
const ticketFns = [
  'support_ticket_list', 'support_ticket_detail', 'support_ticket_reply',
  'support_ticket_set_status', 'support_agent_list', 'support_agent_add', 'support_agent_remove'
];
const fnProblems = [];
for (const name of ticketFns) {
  const def = fnDefs.find((d) => d.name === name);
  if (!def) { fnProblems.push(`${name}：没有定义`); continue; }
  if (!/SECURITY\s+DEFINER/i.test(def.body)) fnProblems.push(`${name}：缺 SECURITY DEFINER`);
  if (!/SET\s+search_path\s*=\s*public,\s*pg_temp/i.test(def.body)) fnProblems.push(`${name}：缺 search_path 收口`);
}
assert(
  'G6 所有工单函数都 SECURITY DEFINER + 固定 search_path（防 search_path 劫持）',
  fnProblems.length === 0,
  fnProblems.length ? fnProblems.join('；') : `核对了 ${ticketFns.length} 个函数`
);

const aclProblems = [];
for (const name of ticketFns) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${esc}\\s*\\([^)]*\\)\\s+FROM\\s+PUBLIC\\s*,\\s*anon`, 'i').test(v22)) {
    aclProblems.push(`${name}：缺 REVOKE EXECUTE ... FROM PUBLIC, anon`);
  }
  if (!new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${esc}\\s*\\([^)]*\\)\\s+TO\\s+authenticated`, 'i').test(v22)) {
    aclProblems.push(`${name}：缺 GRANT EXECUTE TO authenticated`);
  }
}
assert(
  'G7 工单函数一律先 REVOKE PUBLIC/anon，再只 GRANT 给 authenticated',
  aclProblems.length === 0,
  aclProblems.length ? aclProblems.join('；') : `核对了 ${ticketFns.length} 个函数`
);

/* 写函数必须带身份门 + 审计 */
const writers = ['support_ticket_reply', 'support_ticket_set_status', 'support_agent_add', 'support_agent_remove'];
const writerProblems = [];
for (const name of writers) {
  const def = fnDefs.find((d) => d.name === name);
  if (!def) { writerProblems.push(`${name}：没有定义`); continue; }
  if (!/IF\s+NOT\s+public\.is_(ticket_staff|app_admin)\(\)/i.test(def.body)) {
    writerProblems.push(`${name}：函数体内没有身份门禁`);
  }
  if (!/INSERT\s+INTO\s+public\.admin_actions/i.test(def.body)) {
    writerProblems.push(`${name}：没有写 admin_actions`);
  }
}
assert(
  'G8 每个写函数都「先判身份、再写审计」（没有审计的写动作不允许存在）',
  writerProblems.length === 0,
  writerProblems.length ? writerProblems.join('；') : `核对了 ${writers.length} 个写函数`
);

assert(
  'G9 v22 幂等补列 feedback.replied_at（线上可能没有这列，缺了整页 42703）',
  /ALTER\s+TABLE\s+public\.feedback\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+replied_at/i.test(v22),
  'feedback.replied_at 由本脚本幂等补列'
);

/* 客服角色不许拿到个人信息表：v22 里不该出现对这些表的任何 GRANT */
const newTablesGranted = [...v22.matchAll(/GRANT\s+([A-Z, ]+)\s+ON\s+TABLE\s+public\.(\w+)\s+TO\s+([\w, ]+)/gi)]
  .filter(([, , t]) => t === 'orders' || t === 'user_kv' || t === 'llm_events' || t === 'client_errors')
  .map(([, , t]) => t);
assert(
  'G10 v22 不得给任何角色新开 orders / user_kv / llm_events / client_errors 的权限',
  newTablesGranted.length === 0,
  newTablesGranted.length ? `出现了：${newTablesGranted.join(', ')}` : '未触碰个人信息表'
);

/* ═══════════════════ 输出 ═══════════════════ */
for (const r of rows) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? `  — ${r.detail}` : ''}`);
}
console.log(`PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
