#!/usr/bin/env node
/** 变异自证：证明 verify-apply-package.mjs 的每条判据真的会红（临时脚本，跑完即删） */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const CHECKER = path.join(HERE, 'verify-apply-package.mjs');
const BASE = path.join(HERE, 'apply-v10-v24.sql');
const src = fs.readFileSync(BASE, 'utf8');

const MUTATIONS = [
  ['M1 删掉 v20 的一条 REVOKE', (s) => s.replace('REVOKE DELETE ON TABLE public.feedback FROM authenticated;', '')],
  ['M2 去掉一处 CREATE TABLE IF NOT EXISTS', (s) => s.replace('CREATE TABLE IF NOT EXISTS public.support_agents', 'CREATE TABLE public.support_agents')],
  ['M3 删掉一条 DROP POLICY IF EXISTS', (s) => s.replace('DROP POLICY IF EXISTS support_tickets_select_own ON public.support_tickets;', '')],
  ['M4 函数体改一个词（IS DISTINCT → IS NOT DISTINCT）', (s) => s.replace('ticket_no IS DISTINCT FROM v_keep', 'ticket_no IS NOT DISTINCT FROM v_keep')],
  ['M5 整段删除 §V20', (s) => s.replace(/-- §V20[\s\S]*?(?=-- §V21)/, '')],
];

let caught = 0;
for (const [label, mutate] of MUTATIONS) {
  const out = mutate(src);
  if (out === src) {
    console.log(`SKIP  ${label} —— 变异未生效（字符串没匹配到）`);
    continue;
  }
  const tmp = path.join(HERE, '.mutation.sql');
  fs.writeFileSync(tmp, out, 'utf8');
  let stdout = '';
  let code = 0;
  try {
    stdout = execFileSync(process.execPath, [CHECKER], {
      encoding: 'utf8',
      env: { ...process.env, PKG_PATH: tmp },
    });
  } catch (e) {
    stdout = String(e.stdout || '');
    code = e.status ?? 1;
  }
  const fails = stdout.split('\n').filter((l) => l.startsWith('FAIL')).map((l) => l.slice(6, 70).trim());
  const ok = code !== 0 && fails.length > 0;
  if (ok) caught++;
  console.log(`${ok ? 'CAUGHT' : 'MISSED'}  ${label}  (exit=${code}, FAIL ${fails.length} 条)`);
  for (const f of fails.slice(0, 3)) console.log(`          · ${f}`);
}
fs.rmSync(path.join(HERE, '.mutation.sql'), { force: true });
console.log(`\n${caught}/${MUTATIONS.length} CAUGHT`);
process.exit(caught === MUTATIONS.length ? 0 : 1);
