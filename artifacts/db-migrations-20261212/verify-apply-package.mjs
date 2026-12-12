#!/usr/bin/env node
/**
 * verify-apply-package.mjs —— 执行包与仓库迁移的静态一致性核对（零依赖、不连库）
 *
 * 它回答三个问题，每个都要能红：
 *   ① 包里的每一条可执行语句，是否与 a50f6b6 的迁移原文逐字一致（归一化后整条比较）？
 *      —— 少一条、多一条、改一个字符都要报出来。
 *   ② 每个版本的必要对象是否都在（防止「整段被删掉但仍然 100% 命中」）？
 *   ③ 包是否满足幂等与安全口径（IF NOT EXISTS / 先 DROP 再 CREATE POLICY /
 *      无 DROP TABLE / 无 TRUNCATE / DDL 之外不夹带 DELETE）？
 *
 * 与仓库门禁 verify-db-migrations.mjs 的分工：
 *   那道门禁守的是「仓库迁移文件本身」；本脚本守的是「交付包 = 仓库迁移」。
 *   两者都不连库，因此都不能证明线上状态。
 *
 * 用法：node artifacts/db-migrations-20261212/verify-apply-package.mjs
 * 退出码：0 全绿；1 有失败；2 harness 自身出错。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COMMIT = 'a50f6b6';
const HERE = import.meta.dirname;
const PKG = process.env.PKG_PATH
  ? path.resolve(process.env.PKG_PATH)
  : path.join(HERE, 'apply-v10-v24.sql');

const SECTIONS = [
  ['V10', 'v10-trial-7d.sql'],
  ['V17', 'v17-v12-missing-tables.sql'],
  ['V18', 'v18-anon-select-revoke.sql'],
  ['V19', 'v19-mock-rankings.sql'],
  ['V20', 'v20-auth-write-revoke.sql'],
  ['V21', 'v21-v12-remaining-gaps.sql'],
  ['V22', 'v22-orders-plan-days.sql'],
  ['V23', 'v23-purge-keep-ticket.sql'],
  ['V24', 'v24-support-tickets-console.sql'],
];

const rows = [];
let pass = 0;
let fail = 0;
const assert = (name, cond, detail = '') => {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean`);
  rows.push({ name, ok: cond, detail });
  cond ? pass++ : fail++;
};

/**
 * SQL 语句切分：只在「普通上下文」里遇 `;` 才切。
 * 需要正确跳过：行注释、块注释、单引号串（'' 转义）、美元引用（$$ / $fn$ / $do$ …）。
 * 不跳过的后果：函数体里的分号会把 CREATE FUNCTION 切成 5 段假语句，一致性核对全错。
 */
function splitStatements(sql) {
  const out = [];
  let cur = ''; // 原文
  let code = ''; // 去注释后的代码（字符串 / 美元引用原样保留）
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const nl = sql.indexOf('\n', i);
      const end = nl === -1 ? n : nl;
      cur += sql.slice(i, end);
      code += ' ';
      i = end;
      continue;
    }
    if (two === '/*') {
      const close = sql.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      cur += sql.slice(i, end);
      code += ' ';
      i = end;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (sql[j] === "'" && sql[j + 1] === "'") { j += 2; continue; }
        if (sql[j] === "'") { j += 1; break; }
        j += 1;
      }
      cur += sql.slice(i, j);
      code += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        const end = close === -1 ? n : close + tag.length;
        cur += sql.slice(i, end);
        code += sql.slice(i, end);
        i = end;
        continue;
      }
      // `$1` 之类的位置参数：按普通字符处理
    }
    if (c === ';') {
      out.push({ raw: cur + ';', code: code + ';' });
      cur = '';
      code = '';
      i += 1;
      continue;
    }
    cur += c;
    code += c;
    i += 1;
  }
  if (code.trim() !== '') out.push({ raw: cur, code });
  return out;
}

/** 归一化：只用于比较，不改 SQL（同 verify-db-migrations.mjs 的 normSql） */
const norm = (s) => s.replace(/\s+/g, ' ').trim().replace(/;$/, '').trim().toLowerCase();

const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

const pkgRaw = fs.readFileSync(PKG, 'utf8');
const pkgStmts = splitStatements(pkgRaw)
  .filter((s) => s.code.trim() !== '')
  .map((s) => ({ raw: s.raw, code: s.code.replace(/\s+/g, ' ').trim(), key: norm(s.code) }));

/* ── 0. 源文件：一份不漏 ───────────────────────────────────────── */
assert(
  `0-1 包内恰好 9 段（v10 + v17–v24），段落标记齐全`,
  SECTIONS.every(([v]) => pkgRaw.includes(`-- §${v}   `)),
  `找到 ${SECTIONS.filter(([v]) => pkgRaw.includes(`-- §${v}   `)).length}/9`
);

const srcByVersion = new Map();
let srcAllKeys = new Set();
let srcTotal = 0;
for (const [v, file] of SECTIONS) {
  const text = execFileSync('git', ['show', `${COMMIT}:.tools/sql/${file}`], { encoding: 'utf8' });
  const keys = splitStatements(text)
    .filter((s) => s.code.trim() !== '')
    .map((s) => norm(s.code));
  srcByVersion.set(v, keys);
  keys.forEach((k) => srcAllKeys.add(k));
  srcTotal += keys.length;
}

/* ── 1. 逐语句一致性 ──────────────────────────────────────────── */
const missingInPkg = [];
const extraInPkg = [];
const pkgKeys = new Set(pkgStmts.map((s) => s.key));
for (const [v, keys] of srcByVersion) {
  for (const k of keys) if (!pkgKeys.has(k)) missingInPkg.push(`${v}: ${k.slice(0, 90)}`);
}
for (const s of pkgStmts) if (!srcAllKeys.has(s.key)) extraInPkg.push(s.key.slice(0, 90));

assert(
  `1-1 仓库 ${SECTIONS.length} 个迁移文件共 ${srcTotal} 条语句，包内一条不少`,
  missingInPkg.length === 0,
  missingInPkg.length ? `缺 ${missingInPkg.length} 条：${missingInPkg.slice(0, 3).join(' ｜ ')}` : `${srcTotal}/${srcTotal}`
);
assert(
  `1-2 包内 ${pkgStmts.length} 条语句没有一条是仓库之外的（未夹带自创 SQL）`,
  extraInPkg.length === 0,
  extraInPkg.length ? `多 ${extraInPkg.length} 条：${extraInPkg.join(' ｜ ')}` : `0 条多余`
);
assert(
  `1-3 包内语句总数 = 仓库语句总数（无重复拼接、无遗漏）`,
  pkgStmts.length === srcTotal,
  `包 ${pkgStmts.length} / 源 ${srcTotal}`
);

/* ── 2. 每版本必要对象覆盖（防整段删除） ──────────────────────── */
const secOf = (v) => {
  const start = pkgRaw.indexOf(`-- §${v}   `);
  const idx = SECTIONS.findIndex(([x]) => x === v);
  const next = idx + 1 < SECTIONS.length ? pkgRaw.indexOf(`-- §${SECTIONS[idx + 1][0]}   `) : pkgRaw.length;
  return pkgRaw.slice(start, next);
};

const REQUIRED = {
  V10: [
    ['plan_days 补列', /ALTER\s+TABLE\s+public\.orders\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+plan_days/i],
    ['试用唯一部分索引', /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+orders_one_trial_per_owner/i],
    ['start_trial()', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.start_trial\(\)/i],
    ['函数 ACL 收口', /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.start_trial\(\)/i],
    ['只授 authenticated', /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.start_trial\(\)\s+TO\s+authenticated/i],
  ],
  V17: [
    ['support_tickets 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.support_tickets/i],
    ['student_profiles 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.student_profiles/i],
    ['student_sessions 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.student_sessions/i],
    ['student_facts 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.student_facts/i],
    ['四表 RLS', /ALTER\s+TABLE\s+public\.student_facts\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i],
    ['UNIQUE(owner_id) DO 块', /DO\s+\$do\$[\s\S]*?student_profiles_owner_id_key/i],
    ['三主体 REVOKE', /REVOKE\s+ALL\s+ON\s+TABLE\s+public\.support_tickets\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i],
  ],
  V18: [
    ['feedback 收 anon', /REVOKE\s+SELECT\s+ON\s+TABLE\s+public\.feedback\s+FROM\s+anon\s*,\s*PUBLIC/i],
    ['llm_events 收 anon', /REVOKE\s+SELECT\s+ON\s+TABLE\s+public\.llm_events\s+FROM\s+anon\s*,\s*PUBLIC/i],
    ['user_kv 收 anon', /REVOKE\s+SELECT\s+ON\s+TABLE\s+public\.user_kv\s+FROM\s+anon\s*,\s*PUBLIC/i],
  ],
  V19: [
    ['mock_rankings 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.mock_rankings/i],
    ['桶索引', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+mock_rankings_bucket_idx/i],
    ['只 INSERT 策略', /CREATE\s+POLICY\s+mock_rankings_insert\s+ON\s+public\.mock_rankings\s+FOR\s+INSERT/i],
    ['百分位函数', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.mock_rank_percentile/i],
  ],
  V20: [
    ['feedback 收 DELETE', /REVOKE\s+DELETE\s+ON\s+TABLE\s+public\.feedback\s+FROM\s+authenticated/i],
    ['llm_events 收 UPDATE/DELETE', /REVOKE\s+UPDATE\s*,\s*DELETE\s+ON\s+TABLE\s+public\.llm_events\s+FROM\s+authenticated/i],
  ],
  V21: [
    ['缺的三条索引', /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+orders_owner_paid_idx/i],
    ['purge v2', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data_v2\(\)/i],
    ['v1 委托', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data\(\)/i],
  ],
  V22: [
    ['plan_days 再登记', /ALTER\s+TABLE\s+public\.orders\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+plan_days/i],
    ['列注释', /COMMENT\s+ON\s+COLUMN\s+public\.orders\.plan_days/i],
    ['缺列即抛异常的 DO 块', /RAISE\s+EXCEPTION\s+'v22 自检失败/i],
  ],
  V23: [
    ['带参 purge v2', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data_v2\(p_keep_ticket\s+text/i],
    ['带参 v1 委托', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data\(p_keep_ticket\s+text/i],
    ['DROP 零参签名', /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.purge_my_h5_data_v2\(\)/i],
    ['保留本轮工单的判据', /ticket_no\s+IS\s+DISTINCT\s+FROM\s+v_keep/i],
  ],
  V24: [
    ['is_app_admin 前置门', /to_regprocedure\('public\.is_app_admin\(\)'\)\s+IS\s+NULL/i],
    ['feedback.replied_at 补列', /ALTER\s+TABLE\s+public\.feedback\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+replied_at/i],
    ['support_agents 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.support_agents/i],
    ['ticket_replies 建表', /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.ticket_replies/i],
    ['客服身份函数', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.is_ticket_staff\(\)/i],
    ['工单读模型', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.support_ticket_list/i],
    ['回复留存写入口', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.support_ticket_reply/i],
    ['改状态写入口', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.support_ticket_set_status/i],
    ['名单管理三函数', /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.support_agent_remove/i],
    ['末尾权限自检 DO 块', /DO\s+\$check\$[\s\S]*?自检失败/i],
  ],
};

for (const [v, items] of Object.entries(REQUIRED)) {
  const sec = secOf(v);
  const miss = items.filter(([, re]) => !re.test(sec)).map(([label]) => label);
  assert(
    `2-${v} §${v} 必要对象齐备（${items.length} 项）`,
    sec.length > 0 && miss.length === 0,
    miss.length ? `缺：${miss.join('、')}` : `${items.length}/${items.length}`
  );
}

/* ── 3. 幂等 ──────────────────────────────────────────────────── */
const ddl = pkgStmts.map((s) => s.code);
const pkgStripped = ddl.join('\n');

const badCreateTable = ddl.filter((s) => /^CREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i.test(s));
const badCreateIndex = ddl.filter((s) => /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS)/i.test(s));
const badAddColumn = ddl.filter((s) => /ALTER\s+TABLE\s+[^;]*ADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/i.test(s));
const badCreateFn = ddl.filter((s) => /^CREATE\s+FUNCTION/i.test(s));

assert('3-1 所有 CREATE TABLE 都带 IF NOT EXISTS', badCreateTable.length === 0, badCreateTable.join(' ｜ ') || `${ddl.filter((s) => /^CREATE\s+TABLE/i.test(s)).length} 条`);
assert('3-2 所有 CREATE INDEX 都带 IF NOT EXISTS', badCreateIndex.length === 0, badCreateIndex.join(' ｜ ') || `${ddl.filter((s) => /^CREATE\s+(?:UNIQUE\s+)?INDEX/i.test(s)).length} 条`);
assert('3-3 所有 ADD COLUMN 都带 IF NOT EXISTS', badAddColumn.length === 0, badAddColumn.join(' ｜ ') || `${ddl.filter((s) => /ADD\s+COLUMN/i.test(s)).length} 条`);
assert('3-4 所有 CREATE FUNCTION 都是 OR REPLACE（重跑不报「已存在」）', badCreateFn.length === 0, badCreateFn.join(' ｜ ') || '全部 OR REPLACE');

// 每条 CREATE POLICY 之前，同段必须有同名 DROP POLICY IF EXISTS
const policyIssues = [];
for (const m of pkgRaw.matchAll(/CREATE\s+POLICY\s+([A-Za-z_]\w*)\s+ON\s+(?:public\.)?([A-Za-z_]\w*)/gi)) {
  const name = m[1];
  const before = pkgRaw.slice(0, m.index);
  const drop = new RegExp(`DROP\\s+POLICY\\s+IF\\s+EXISTS\\s+${name}\\s+ON`, 'i');
  if (!drop.test(before)) policyIssues.push(name);
}
assert(
  '3-5 每条 CREATE POLICY 之前都有同名 DROP POLICY IF EXISTS（否则重跑炸在策略上）',
  policyIssues.length === 0,
  policyIssues.length ? `缺 DROP：${policyIssues.join('、')}` : `${(pkgRaw.match(/CREATE\s+POLICY/gi) || []).length} 条策略全部先 DROP`
);

/* ── 4. 安全：不得有破坏性 DDL/DML ────────────────────────────── */
const destructive = [];
for (const s of ddl) {
  const isFn = /^CREATE\s+OR\s+REPLACE\s+FUNCTION/i.test(s);
  if (/^DROP\s+TABLE/i.test(s)) destructive.push(`DROP TABLE: ${s.slice(0, 60)}`);
  if (/^TRUNCATE/i.test(s)) destructive.push(`TRUNCATE: ${s.slice(0, 60)}`);
  if (/ALTER\s+TABLE[^;]*DROP\s+COLUMN/i.test(s)) destructive.push(`DROP COLUMN: ${s.slice(0, 60)}`);
  if (!isFn && /^(?:DELETE\s+FROM|UPDATE\s+public\.)/i.test(s)) destructive.push(`裸 DML: ${s.slice(0, 60)}`);
  if (/COPY\s+[^;]*FROM\s+PROGRAM/i.test(s)) destructive.push(`COPY FROM PROGRAM`);
}
assert('4-1 包内没有 DROP TABLE / TRUNCATE / DROP COLUMN / 裸 DELETE/UPDATE', destructive.length === 0, destructive.join(' ｜ ') || '0 条破坏性语句');

const dropFns = [...ddl.join('\n').matchAll(/DROP\s+FUNCTION\s+IF\s+EXISTS\s+([^\s;]+)/gi)].map((m) => m[1]);
assert(
  '4-2 唯一的 DROP FUNCTION 是 v23 丢零参 overload（有意为之，且限定 IF EXISTS）',
  dropFns.length === 2 && dropFns.every((f) => /^public\.purge_my_h5_data(_v2)?\(\)$/.test(f)),
  `实际：${dropFns.join(', ') || '无'}`
);

assert(
  '4-3 包内没有连接串 / psql 元命令 / 事务控制（不替你决定提交边界）',
  !/(postgres(?:ql)?:\/\/)|(^|\n)\s*\\[a-z]|^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im.test(pkgStripped),
  '未发现'
);

/* ── 5. 顺序与诚实声明 ────────────────────────────────────────── */
const order = SECTIONS.map(([v]) => pkgRaw.indexOf(`-- §${v}   `));
const ordered = order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1]));
assert('5-1 段落顺序 = 版本升序（v10 → v24）', ordered, order.join(' < '));
assert(
  '5-2 §V21 在 §V23 之前（零参 purge 必须先建、后由带参版本替换并 DROP）',
  pkgRaw.indexOf('-- §V21   ') < pkgRaw.indexOf('-- §V23   '),
  `V21@${pkgRaw.indexOf('-- §V21   ')} V23@${pkgRaw.indexOf('-- §V23   ')}`
);
assert(
  '5-3 包内明写「未在生产库执行过」',
  /本包【未在生产库执行过】/.test(pkgRaw),
  '已声明'
);
const statusLines = SECTIONS.filter(([v]) => new RegExp(`-- §${v}   [\\s\\S]{0,400}?-- 状态：(已执行过|待执行|未知)`).test(pkgRaw));
assert(
  '5-4 每段都有「已执行过 / 待执行 / 未知」状态标注（不猜线上状态）',
  statusLines.length === SECTIONS.length,
  `${statusLines.length}/${SECTIONS.length}`
);

/* ── 输出 ─────────────────────────────────────────────────────── */
console.log(`包：${path.relative(process.cwd(), PKG) || PKG}`);
console.log(`字节：${fs.statSync(PKG).size}   语句：${pkgStmts.length}   源提交：${COMMIT}`);
console.log(
  `各段语句数：${[...srcByVersion.entries()].map(([v, k]) => `${v}=${k.length}`).join(' ')}`
);
console.log('');
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  —— ${r.detail}` : ''}`);
console.log('');
console.log(`合计 ${rows.length} 项：PASS ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
