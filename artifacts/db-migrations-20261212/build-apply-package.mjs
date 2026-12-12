#!/usr/bin/env node
/**
 * build-apply-package.mjs —— 从仓库迁移原文拼出单文件执行包（不手抄 SQL）
 *
 * 为什么用脚本拼：手抄 1,500 行会引入不可见的空格/引号差异，
 * 而执行包的价值就在于「与仓库迁移逐字一致」。
 *
 * 做法：对每个源文件 `git show <COMMIT>:<path>` 取原文，
 *   只剥掉**文件级头部注释**（开头连续的 `--` 行与空行），
 *   其余内容原样拼接 —— 语句、行内注释、/* … *\/ 自检块、DO $$ 块都不动。
 *
 * 用法：
 *   node artifacts/db-migrations-20261212/build-apply-package.mjs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COMMIT = 'a50f6b6'; // integration/20261212-batch6
const ROOT = path.resolve(import.meta.dirname);
const OUT = path.join(ROOT, 'apply-v10-v24.sql');

const gitShow = (rel) => execFileSync('git', ['show', `${COMMIT}:${rel}`], { encoding: 'utf8' });

/** 剥掉文件最前面的注释块（到第一条非注释、非空行为止） */
function stripLeadingBanner(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  let i = 0;
  while (i < lines.length && (lines[i].trim() === '' || lines[i].trimStart().startsWith('--'))) i++;
  return lines.slice(i).join('\n').replace(/^\n+/, '');
}

const SECTIONS = [
  {
    v: 'V10',
    file: 'v10-trial-7d.sql',
    status: '已执行过',
    why: '2026-12-03 在生产库实测（首次 {ok:true,days:7}；二次 already；老账号 not-eligible），见源文件头部。',
    idem: 'CREATE EXTENSION/INDEX/COLUMN IF NOT EXISTS；CREATE OR REPLACE FUNCTION；REVOKE→GRANT 可重跑。',
    note: 'orders.plan_days 与唯一部分索引 orders_one_trial_per_owner 的原始来源。',
  },
  {
    v: 'V17',
    file: 'v17-v12-missing-tables.sql',
    status: '已执行过',
    why: '2026-12-08 上线（四表 + RLS + 五策略）；docs/授权超额-全库扫描与门禁-2026-12-08.md:3 记「今天线上执行」，:94 的 anon 全 401 实测为此后回执。',
    idem: 'CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；UNIQUE 用 DO 块查 pg_index 再 ADD。',
    note: '§0 的自检块原样保留：整段在 /* */ 内，执行时不会跑；要单独复制到控制台时按块内说明用。',
  },
  {
    v: 'V18',
    file: 'v18-anon-select-revoke.sql',
    status: '未知',
    why: '源文件写的是问题现状（「线上实测 anon 仍能 SELECT feedback/llm_events/user_kv」），不是执行回执；docs 里只记「先起 v18，再由你决定是否执行」。',
    idem: '纯 REVOKE，重复执行无副作用。',
    note: '本段只收 anon/PUBLIC 的 SELECT，不碰任何调用方依赖。',
  },
  {
    v: 'V19',
    file: 'v19-mock-rankings.sql',
    status: '未知',
    why: '源文件说明「线上已有 public.mock_rankings，仓库无 DDL」——那是反推的依据，不是执行记录。',
    idem: 'CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；REVOKE→GRANT；CREATE OR REPLACE FUNCTION。',
    note: '本段会顺带把 mock_rankings 的 ACL 收成「anon/authenticated 只 INSERT」；执行前确认无调用方依赖 anon 读它。',
  },
  {
    v: 'V20',
    file: 'v20-auth-write-revoke.sql',
    status: '未知',
    why: '源文件只记录调用面核查结论（feedback UPDATE 必须保留），没有执行回执。',
    idem: '纯 REVOKE，重复执行无副作用。',
    note: '收 feedback.DELETE 与 llm_events.UPDATE/DELETE；**保留** feedback.UPDATE（后台标记/回复依赖它）。',
  },
  {
    v: 'V21',
    file: 'v21-v12-remaining-gaps.sql',
    status: '未知',
    why: '源文件写「2026-12-08 对 v12 逐对象核了线上」得到缺口清单——是勘察结果，不是执行回执。',
    idem: 'CREATE INDEX IF NOT EXISTS；CREATE OR REPLACE FUNCTION；REVOKE→GRANT。',
    note: '⚠️ 本段的 purge_my_h5_data_v2() 是零参版本，§V23 会用带参版本替换并 DROP 零参。两段必须按序、同批执行。',
  },
  {
    v: 'V22',
    file: 'v22-orders-plan-days.sql',
    status: '待执行',
    why: '源文件头部明写「本仓库没有迁移执行器，本机也没有连接串（未执行）」。',
    idem: 'ALTER TABLE … ADD COLUMN IF NOT EXISTS + COMMENT；末尾 DO 块缺列即抛异常。',
    note: '即使 v10 已加过该列，本段也是空操作；它存在的意义是「照 v12 重建 orders 的环境不缺列」。',
  },
  {
    v: 'V23',
    file: 'v23-purge-keep-ticket.sql',
    status: '待执行',
    why: '源文件写「需要在平台控制台执行（与 v3/v12/v21/v22 同一通道）」；事项上下文记 v23 已就绪待执行。',
    idem: 'CREATE OR REPLACE FUNCTION；DROP FUNCTION IF EXISTS 两个零参签名；REVOKE→GRANT。',
    note: '本段执行后 purge 带 p_keep_ticket 参数，本轮工单号不会被自己的清表删掉。',
  },
  {
    v: 'V24',
    file: 'v24-support-tickets-console.sql',
    status: '待执行',
    why: '本分支（a50f6b6）新增；工单台迁移原编号 v22 与 v22-orders-plan-days 撞号，已改号 v24（commit 713f2f7）。',
    idem: '前置 DO 门；CREATE TABLE/INDEX IF NOT EXISTS；DROP POLICY IF EXISTS→CREATE；CREATE OR REPLACE FUNCTION；末尾 DO 自检。',
    note: '依赖 public.is_app_admin()（v13-admin-console.sql 或 v10-admin-ops.sql 提供）与 admin_actions 表；缺则 §0 直接报错停下，本包不代建。',
  },
];

const HEADER = `-- =====================================================================
-- 晨报线上库迁移 · 单文件执行包 —— v10(trial 7d) + v17 … v24
--
-- 源提交：${COMMIT}   分支：integration/20261212-batch6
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
-- =====================================================================`;

const FOOTER = `-- =====================================================================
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
-- =====================================================================`;

const parts = [HEADER, ''];
for (const s of SECTIONS) {
  const body = stripLeadingBanner(gitShow(`.tools/sql/${s.file}`));
  parts.push(
    `-- =====================================================================`,
    `-- §${s.v}   ${s.file}`,
    `-- 状态：${s.status}`,
    `-- 依据：${s.why}`,
    `-- 幂等：${s.idem}`,
    `-- 说明：${s.note}`,
    `-- 原文：${COMMIT}:.tools/sql/${s.file}`,
    `-- =====================================================================`,
    '',
    body.trimEnd(),
    '',
    ''
  );
}
parts.push(FOOTER, '');

fs.writeFileSync(OUT, parts.join('\n'), 'utf8');
const bytes = fs.statSync(OUT).size;
console.log(`WROTE ${OUT}`);
console.log(`BYTES ${bytes}`);
console.log(`SECTIONS ${SECTIONS.length} [${SECTIONS.map((s) => s.v).join(',')}]`);
