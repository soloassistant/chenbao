#!/usr/bin/env node
/**
 * verify-h5-purge.mjs —— H5 注销清偿客户端契约回归（2026-11-01）。
 *
 * 背景（I3b 双半件的客户端半件，112bc02）：H5 注销 = kvClear（清 user_kv）+
 * purgeMyH5Data()（清 llm_events/feedback/client_errors 三表残留）。
 * purge_my_h5_data 是 SECURITY DEFINER 的 PG 函数（.tools/sql/v3-h5-purge.sql，
 * 由主理人在平台控制台执行后才存在）——客户端契约必须**先于 SQL 上线**就锁死：
 *   · 函数未部署（PGRST202）→ 返回 'not-deployed'，**静默跳过**（灰度零破坏：
 *     线上行为与未接线时逐字节一致，不能因为新代码让注销报错）
 *   · 真失败 → 'failed' 且 console.error 留痕（生产构建只留 error）
 *   · 无数据库 → 'no-db'（未登录态）
 *   · 成功 → 'ok'
 * 返回值是**状态不是布尔**——什么时候都不能把「没删成」说成「已清除」。
 *
 * 加载方式同 verify-vault-report：cloudDb.ts 传递依赖拉 Taro，
 * 切片抽 purgeMyH5Data 源码 + stub getCloudDatabase / unwrap 依赖。
 * 用法: node .tools/verify-h5-purge.mjs    # 0 全绿 / 1 有失败 / 2 自身出错
 */
import fs from 'node:fs';
import path from 'node:path';
import { transform } from 'esbuild';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'cloudDb.ts'), 'utf8');

function sliceFn(s, name) {
  const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}(?:<[^>]*>)?\\s*\\(`).exec(s);
  if (!m) throw new Error(`sliceFn: ${name} not found`);
  const start = m.index;
  let depth = 0, started = false, inStr = null;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) { if (ch === '\\') { i++; continue; } if (ch === inStr) inStr = null; continue; }
    if (ch === '"' || ch === "'") { inStr = ch; continue; }
    if (ch === '{') { depth++; started = true; }
    if (ch === '}') { depth--; if (started && depth === 0) return s.slice(start, i + 1); }
  }
  throw new Error(`sliceFn: ${name} unbalanced`);
}
// 错误码归一器（2026-12-09）：平台把码加 `DATABASE_` 前缀，purgeMyH5Data 依赖它分流。
// 切片必须把 pgCode 一起带上，否则沙箱里 ReferenceError；声明形态变了就红（别静默）。
const pgCodeDecl = /const pgCode = [^\n]*\r?\n/.exec(src);
if (!pgCodeDecl) throw new Error('verify-h5-purge: 找不到 const pgCode 声明（错误码归一器）');
const slice = pgCodeDecl[0] + sliceFn(src, 'purgeMyH5Data').replace(/^export /, '') +
  '\nglobalThis.__p = { purgeMyH5Data, pgCode };\n';

let passes = 0, failures = 0;
const out = (s) => console.log(s);
const check = (name, desc, cond) => {
  if (cond === true) { passes += 1; out(`  PASS  ${name}  ${desc}`); }
  else { failures += 1; out(`  FAIL  ${name}  ${desc}`); }
};

/** 造一个带 purgeMyH5Data 的沙箱：stub getCloudDatabase / unwrap 依赖 / console */
async function makeSandbox({ db, errors, session = { user: { id: 'u1' } } }) {
  const sandbox = {
    console: { warn: () => {}, error: (...a) => errors.push(a.join(' ')), info: () => {}, log: () => {} },
    JSON, Math, Date, Number, String, Array, Object, Promise, Error,
  };
  sandbox.globalThis = sandbox;
  // purgeMyH5Data 源码里引用 getCloudDatabase / PGRST202 判据走 res.error.code
  sandbox.getCloudDatabase = async () => db;
  // 42501 分流依赖「本次是否带有效会话」：session=null 模拟会话已过期的匿名请求
  sandbox.getSession = async () => session;
  // 切片是 TS 源码（含类型标注）——过 esbuild 再进 vm（否则 SyntaxError）
  const js = (await transform(slice, { loader: 'ts', format: 'cjs', logLevel: 'silent' })).code;
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: 'purge-slice.cjs' });
  return sandbox;
}

const PGRST202 = { code: 'PGRST202', message: 'Could not find the function public.purge_my_h5_data in the schema cache' };
/** 平台真实形态：错误码带 DATABASE_ 前缀（2026-12-09 实测 http-log） */
const DB_PGRST202 = { code: 'DATABASE_PGRST202', message: 'Could not find the function public.purge_my_h5_data(p_keep_ticket) in the schema cache' };
const DB_42501 = { code: 'DATABASE_42501', message: 'permission denied for function purge_my_h5_data' };

(async () => {
  // ── ① 函数未部署（灰度常态）：静默跳过，not-deployed ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: PGRST202 }) },
      errors,
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG1', '函数未部署（PGRST202）→ not-deployed 且零 error 留痕（灰度零破坏）',
      r === 'not-deployed' && errors.length === 0);
  }

  // ── ①b 平台真实错误码形态：DATABASE_ 前缀也要命中同一条灰度分支 ──
  // 为什么单列一条：用裸 'PGRST202' 比较时，线上一次都不会命中（实测返回
  // {"code":"DATABASE_PGRST202"}）—— 灰度静默会整条失效，真未部署时反而报 failed。
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: DB_PGRST202 }) },
      errors,
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG1b', 'DATABASE_PGRST202（平台真实形态）→ not-deployed，零 error',
      r === 'not-deployed' && errors.length === 0);
  }

  // ── ①c 带本轮单号调用 + v23 未执行：先 PGRST202，再退回零参（不许把注销卡死） ──
  {
    const errors = [];
    const calls = [];
    const sb = await makeSandbox({
      db: {
        rpc: async (_fn, args) => {
          calls.push(args || {});
          if (args && args.p_keep_ticket) return { data: null, error: DB_PGRST202 };
          return { data: { purged: true }, error: null };
        },
      },
      errors,
    });
    const r = await sb.__p.purgeMyH5Data('T20261209-ABC123');
    check('PG1c', '带号调用遇 DATABASE_PGRST202 时退回零参并成功（v23 未执行也不中断注销）',
      r === 'ok' && calls.length === 2 &&
        calls[0].p_keep_ticket === 'T20261209-ABC123' &&
        Object.keys(calls[1]).length === 0);
  }

  // ── ①d 归一器本身：两种形态同值（有人把 pgCode 删了/改坏时这里红） ──
  {
    const errors = [];
    const sb = await makeSandbox({ db: null, errors });
    check('PG1d', 'pgCode：DATABASE_42501 / 42501 / DATABASE_PGRST202 归一正确',
      sb.__p.pgCode('DATABASE_42501') === '42501' &&
        sb.__p.pgCode('42501') === '42501' &&
        sb.__p.pgCode('DATABASE_PGRST202') === 'PGRST202' &&
        sb.__p.pgCode(undefined) === '');
  }

  // ── ② 无数据库（未登录态）：no-db ──
  {
    const errors = [];
    const sb = await makeSandbox({ db: null, errors });
    const r = await sb.__p.purgeMyH5Data();
    check('PG2', '无数据库 → no-db', r === 'no-db');
  }

  // ── ③ 真失败：failed + console.error 留痕（生产构建只留 error，铁律） ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: { code: 'XX000', message: 'boom' } }) },
      errors,
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG3', '真失败 → failed 且 console.error 留痕（生产构建只留 error）',
      r === 'failed' && errors.some((e) => /purge_my_h5_data failed/.test(e)));
  }

  // ── ④a 42501 分流：无会话 → denied-anon（灰度，不写 error） ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }) },
      errors,
      session: null,
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG4a', '42501 + 无会话 → denied-anon（灰度态，不写 console.error）',
      r === 'denied-anon' && errors.length === 0);
  }

  // ── ④b 42501 分流：有有效会话仍被拒 → denied-authenticated（真故障，必须留 error） ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }) },
      errors,
      session: { user: { id: 'u1' } },
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG4b', '42501 + 有有效会话 → denied-authenticated 且 console.error 留痕（真故障不许静默）',
      r === 'denied-authenticated' && errors.length > 0);
  }

  // ── ④c 平台真实形态 DATABASE_42501：必须走同一条分流（否则线上全塌成 failed） ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: null, error: DB_42501 }) },
      errors,
      session: { user: { id: 'u1' } },
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG4c', 'DATABASE_42501 + 有会话 → denied-authenticated（平台真实码也分流）',
      r === 'denied-authenticated' && errors.length > 0);
  }

  // ── ⑤ 成功：ok ──
  {
    const errors = [];
    const sb = await makeSandbox({
      db: { rpc: async () => ({ data: { purged: true, llm_events: 3, feedback: 1, client_errors: 0 }, error: null }) },
      errors,
    });
    const r = await sb.__p.purgeMyH5Data();
    check('PG4', '成功 → ok', r === 'ok' && errors.length === 0);
  }

  // ── ⑤ 源码级：切片里必须含 PGRST202 判据（有人删灰度分支时这里红） ──
  check('PG5', '切片含 PGRST202 灰度分支（防回归：删了它会让 SQL 未上线时注销报错）',
    /PGRST202/.test(slice));

  // ── ⑥ SQL 资产：函数执行权必须显式收紧（三主体收回 → 只授回 authenticated） ──
  // 为什么放在这条门禁里：PG1 的「静默跳过」只说明客户端不因未部署而报错，**不**说明
  // 函数上线后别人调不到它。执行权不收紧，SECURITY DEFINER 就成了任何持 anon key 的
  // 访客都能按自己的 uid 删数据的通道。判据在**剥离 `--` 注释后的正文**上做：
  // 说明文字里也写着 REVOKE/GRANT，不剥注释会让顺序断言假绿。
  const sqlCode = fs.readFileSync(path.join(ROOT, '.tools', 'sql', 'v3-h5-purge.sql'), 'utf8')
    .replace(/--[^\n]*/g, '');
  const rvk = sqlCode.match(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.purge_my_h5_data\(\)\s+FROM\s+([^;]+);/i);
  const rvkWho = rvk ? rvk[1].split(',').map((s) => s.trim().toLowerCase()) : [];
  // ⚠️ 必须收集**全部** GRANT EXECUTE（matchAll）：只取第一条时，在正确语句后面追加
  //    一条 `GRANT EXECUTE ... TO anon` 仍能过门禁（假绿）。
  const grts = [...sqlCode.matchAll(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.purge_my_h5_data\(\)\s+TO\s+([^;]+);/gi)];
  const grtTargets = grts.flatMap((m) => m[1].split(',').map((s) => s.trim().toLowerCase()));
  const grt = grts[0];
  check('PG6', 'v3 SQL：REVOKE 三个主体齐全（PUBLIC / anon / authenticated）',
    Boolean(rvk) && ['public', 'anon', 'authenticated'].every((x) => rvkWho.includes(x)));
  check('PG7', 'v3 SQL：GRANT EXECUTE 目标集合恰为 {authenticated}（多授主体即红）',
    grtTargets.length > 0 && grtTargets.every((x) => x === 'authenticated') &&
      !grtTargets.some((x) => x === 'anon' || x === 'public'));
  check('PG8', 'v3 SQL：REVOKE 在第一条 GRANT 之前（先收回再授回）',
    Boolean(rvk && grt) && rvk.index < grt.index);

  // ── ⑦ 窄不变式：注销完成文案不得宣称云端记录已删除 ──
  // 为什么锚文案而不是流程：注销流程正在改成页内工单（「提交工单后 15 个工作日」），
  // 流程断言会被下一次改造打红；但「不能说谎」是跨改造的不变式。
  const langSrc = fs.readFileSync(path.join(ROOT, 'src', 'store', 'language.ts'), 'utf8') + fs.readFileSync(path.join(ROOT, 'src', 'store', 'language.en.ts'), 'utf8');
  const doneCopies = [...langSrc.matchAll(/['"]mine\.deleteDoneH5['"]\s*:\s*'([^']*)'/g)].map((m) => m[1]);
  const FORBID_CLAIM = /已删除全部数据|数据已删除|云端.*(已删|已清除)|all data (has been )?deleted|data has been deleted/i;
  check(
    'PG9',
    '注销完成文案 mine.deleteDoneH5 不宣称云端记录已删除（中英各一份，违规时指名键名）',
    doneCopies.length === 2 && doneCopies.every((s) => !FORBID_CLAIM.test(s))
  );
  if (doneCopies.some((s) => FORBID_CLAIM.test(s))) {
    out('  ↳ 违规键: mine.deleteDoneH5（文案谎报「已删除」，而 purge 可能 not-deployed/failed）');
  }

  // ── ⑦ 注销工单（support_tickets）：表/RLS/客户端/文案一处都不许松 ──
  {
    const sql = fs.readFileSync(path.join(ROOT, '.tools/sql/v7-support-tickets.sql'), 'utf8').replace(/--.*$/gm, '');
    const page = fs.readFileSync(path.join(ROOT, 'src/pages/mine/index.tsx'), 'utf8');
    const legal = fs.readFileSync(path.join(ROOT, 'src/data/legal.ts'), 'utf8');
    const doc = fs.readFileSync(path.join(ROOT, 'docs/legal/07-账号注销与数据删除指引.md'), 'utf8');
    check('ST1', '建表 + RLS + authenticated 只能插/读自己的行', /CREATE TABLE IF NOT EXISTS public\.support_tickets/.test(sql) && /ENABLE ROW LEVEL SECURITY/.test(sql) && /WITH CHECK \(owner_id = auth\.uid\(\)\)/.test(sql) && /USING \(owner_id = auth\.uid\(\)\)/.test(sql));
    check('ST2', 'authenticated 无 TRUNCATE/REFERENCES/TRIGGER 授权', !/GRANT[^;]*?(TRUNCATE|REFERENCES|TRIGGER)/.test(sql) && /GRANT INSERT, SELECT ON TABLE public\.support_tickets TO authenticated/.test(sql));
    check('ST3', '客户端插入 + 页面调用 + 失败可重试（不静默成功）', /supportTicketInsert/.test(src) && /supportTicketInsert\(/.test(page) && /ticketRetry/.test(page));
    check('ST4', '无邮件残留 + 三处同一口径 + 待签字占位 + 中英同步', !/mailto:|SUPPORT_EMAIL/.test(page + legal) && /mine\.ticketEta[^\n]*15 个工作日/.test(langSrc) && /mine\.ticketEta[^\n]*15 business days/.test(langSrc) && /提交注销工单/.test(legal) && /15 个工作日/.test(legal) && /提交注销工单/.test(doc) && /PENDING-SIGNATURE/.test(doc));

    // ── ⑧ 注销即自动提单（2026-11-05 栈叠 PR）──
    // 判据全部收窄到 **confirmDeleteAccount 函数体**（import / 类型 / 别处调用都不算），
    // 并先剥注释：说明性注释里写着「必须在 signOut 之前」不算实现。
    const clean = (s) => s.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const pageC = clean(page);
    const confirmFn = (/const confirmDeleteAccount = async[\s\S]*?\n  \};/.exec(pageC) || [''])[0];
    const autoFn = (/const autoClosureTicket = async[\s\S]*?\n\};/.exec(pageC) || [''])[0];

    // ST5：自动提单存在，且在 signOut 之前（会话销毁后插入必失败）
    check('ST5', '注销流程内自动提单，且提单调用在 signOut 之前',
      /await autoClosureTicket\(\s*closureNo\s*\)/.test(confirmFn) &&
        /await signOut\(\)/.test(confirmFn) &&
        confirmFn.indexOf('await autoClosureTicket(') < confirmFn.indexOf('await signOut()'));

    // ST6：插入失败不静默 —— 失败分支如实返回 ok:false，完成页按结果分流
    check('ST6', '提单失败分支返回 ok:false 且完成页渲染失败态（不静默成功）',
      (autoFn.match(/ok: false/g) || []).length >= 2 &&
        (autoFn.match(/ok: true/g) || []).length === 1 &&
        /closeDone\.ok \?/.test(pageC) &&
        /mine\.closureTicketFail/.test(pageC));

    // ST7：完成页文案 —— 成功给工单号 + 15 个工作日，失败如实说未提交（中英同步）
    check('ST7', '完成页中英文案：成功含工单号/15 个工作日，失败如实写未提交',
      /'mine\.closureTicketNo'/.test(langSrc) &&
        /'mine\.closureEta': '客服将在 15 个工作日内处理/.test(langSrc) &&
        /'mine\.closureEta': 'Support will process .*within 15 business days/.test(langSrc) &&
        /'mine\.closureTicketFail': '工单未提交成功/.test(langSrc) &&
        /'mine\.closureTicketFail': 'Request NOT submitted/.test(langSrc));

    // ── ⑨ P1 竞态修复（2026-12-09）：顺序 + 同号 + 排除 + 回读，缺一条就红 ──
    // 背景：purge 自己会删 support_tickets，工单却在 purge 之后才插；完成页照旧显示单号。
    // 判据全部锚在 confirmDeleteAccount / autoClosureTicket 的函数体上（注释已剥离）。

    // PN1：四步顺序不许换 —— 清表 → 清 kv → 提单 → 登出
    const iPurge = confirmFn.indexOf('await purgeMyH5Data(');
    const iKv = confirmFn.indexOf('await kvClear(');
    const iTicket = confirmFn.indexOf('await autoClosureTicket(');
    const iSignOut = confirmFn.indexOf('await signOut(');
    check('PN1', '注销四步顺序仍是：清表(purge) → 清kv → 提单 → 登出',
      iPurge > -1 && iKv > -1 && iTicket > -1 && iSignOut > -1 &&
        iPurge < iKv && iKv < iTicket && iTicket < iSignOut);

    // PN2：单号必须在 purge 之前生成，且 purge 与提单用的是同一个号 ——
    //      分两次 makeTicketNo 等于「排除一张、提交另一张」，排除白做。
    check('PN2', '本轮回执号在 purge 之前生成，且 purge 与提单用同一个号',
      /const closureNo = makeTicketNo\(\);/.test(confirmFn) &&
        confirmFn.indexOf('const closureNo = makeTicketNo();') < iPurge &&
        /purgeMyH5Data\(\s*closureNo\s*\)/.test(confirmFn) &&
        /autoClosureTicket\(\s*closureNo\s*\)/.test(confirmFn) &&
        !/autoClosureTicket\(\s*\)/.test(confirmFn));

    // PN3：重入锁 —— 双击/回车连按会起两轮流程，后一轮 purge 会删掉前一轮的回执
    check('PN3', '注销流程有重入锁（deleteBusyRef），且在建流程之前上锁',
      /const deleteBusyRef = useRef\(false\)/.test(pageC) &&
        /if \(deleteBusyRef\.current\) return;/.test(confirmFn) &&
        /deleteBusyRef\.current = true;/.test(confirmFn) &&
        confirmFn.indexOf('deleteBusyRef.current = true;') < iPurge);

    // PN4：完成页「显示单号」与「清干净了」必须分开说 ——
    //      单号只证明回执在库里；清表/清 kv 失败时不能只显示成功。
    check('PN4', '完成页 ok 才显示单号；cleared=false 时如实显示未清完（不谎报）',
      /closeDone\.ok \?/.test(pageC) &&
        /closeDone\.cleared \? null :/.test(pageC) &&
        /t\('mine\.deleteCloudWarn'\)/.test(pageC) &&
        /const cleared = status === 'ok' && kvN !== null;/.test(confirmFn));
  }

  // ── ⑩ cloudDb：purge 带排除号 + 提单后回读（2026-12-09）──
  {
    const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const db = stripComments(src);

    // PN5：purge 必须把本轮单号发给服务端，且 v23 未执行时能退回零参（不许因此卡住注销）
    //     判据用 pgCode(...) 归一：平台返回 DATABASE_PGRST202，裸比较一次都命中不了。
    check('PN5', 'cloudDb.purgeMyH5Data 带 p_keep_ticket，且 PGRST202 时回退零参调用',
      /export async function purgeMyH5Data\(\s*keepTicket\?: string\s*\)/.test(db) &&
        /call\(\{ p_keep_ticket: ticket \}\)/.test(db) &&
        /pgCode\(res\.error\?\.code\) === 'PGRST202'/.test(db) &&
        /res = await call\(\{\}\)/.test(db));

    // PN6：提单「写成功」不够 —— 回读不到这一行就必须返回 failed，
    //      否则完成页会把别人的号/不存在的号当成回执展示。
    const closureFn = (/export async function closureTicketInsert[\s\S]*?\n\}/.exec(db) || [''])[0];
    check('PN6', 'closureTicketInsert 写完回读 ticket_no，读不到即 failed（不把未核实的号当回执）',
      /\.select\('ticket_no'\)/.test(closureFn) &&
        /\.eq\('ticket_no', input\.ticketNo\)/.test(closureFn) &&
        /rows\.length !== 1/.test(closureFn) &&
        /return 'failed'/.test(closureFn) &&
        closureFn.indexOf(".select('ticket_no')") < closureFn.lastIndexOf("return 'failed'"));

    // PN7~PN11：v23 SQL 资产。判据在剥注释后的正文上做（说明里也写着这些词）。
    const v23Path = path.join(ROOT, '.tools', 'sql', 'v23-purge-keep-ticket.sql');
    const v23Exists = fs.existsSync(v23Path);
    const v23Raw = v23Exists ? fs.readFileSync(v23Path, 'utf8') : '';
    const v23 = v23Raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '');

    check('PN7', 'v23 存在，且 support_tickets 的删除仍生效、只是排除本轮 ticket_no',
      v23Exists &&
        /DELETE\s+FROM\s+public\.support_tickets\s+WHERE\s+owner_id\s*=\s*auth\.uid\(\)\s+AND\s*\(?\s*v_keep\s+IS\s+NULL\s+OR\s+ticket_no\s+IS\s+DISTINCT\s+FROM\s+v_keep/i.test(v23) &&
        /v_keep\s+text\s*:=\s*NULLIF\(btrim\(p_keep_ticket\),\s*''\)/i.test(v23));

    check('PN8', 'v23 两个函数都带 p_keep_ticket text DEFAULT NULL（零参调用继续可用）',
      (v23.match(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.purge_my_h5_data(_v2)?\s*\(\s*p_keep_ticket\s+text\s+DEFAULT\s+NULL\s*\)/gi) || []).length === 2);

    check('PN9', 'v23 丢掉旧的零参签名（同名重载并存会让 PostgREST 解析出两套语义）',
      /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.purge_my_h5_data_v2\(\)\s*;/i.test(v23) &&
        /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.purge_my_h5_data\(\)\s*;/i.test(v23));

    const revokes = [...v23.matchAll(/REVOKE\s+ALL\s+ON\s+FUNCTION\s+(public\.purge_my_h5_data(?:_v2)?)\(text\)\s+FROM\s+([^;]+);/gi)];
    const revokeOk = revokes.length === 2 && revokes.every((m) => {
      const who = m[2].split(',').map((s) => s.trim().toLowerCase());
      return ['public', 'anon', 'authenticated', 'service_role'].every((x) => who.includes(x));
    });
    const grants = [...v23.matchAll(/GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+(public\.purge_my_h5_data(?:_v2)?)\(text\)\s+TO\s+([^;]+);/gi)];
    const grantTargets = grants.flatMap((m) => m[2].split(',').map((s) => s.trim().toLowerCase()));
    check('PN10', 'v23 两个函数都先 REVOKE ALL（PUBLIC/anon/authenticated/service_role），再按需 GRANT',
      revokeOk && grants.length >= 1 && grantTargets.every((x) => x === 'authenticated'));

    check('PN11', 'v23 客户端唯一入口是 purge_my_h5_data；内部 v2 不对客户端授 EXECUTE',
      grants.some((m) => /public\.purge_my_h5_data$/i.test(m[1])) &&
        !grants.some((m) => /purge_my_h5_data_v2$/i.test(m[1])) &&
        revokeOk);

    check('PN12', 'v23 两个函数都是 SECURITY DEFINER + 固定 search_path（防 search_path 劫持）',
      (v23.match(/SECURITY\s+DEFINER/gi) || []).length === 2 &&
        (v23.match(/SET\s+search_path\s*=\s*public\s*,\s*pg_temp/gi) || []).length === 2);

    check('PN13', 'v23 文件头明确「需平台控制台执行」且说明未执行时的回退（不假装已上线）',
      /平台控制台执行/.test(v23Raw) && /PGRST202/.test(v23Raw));
  }

  console.log(`\nPASS ${passes} / FAIL ${failures}`);
  process.exit(failures === 0 ? 0 : 1);
})();
