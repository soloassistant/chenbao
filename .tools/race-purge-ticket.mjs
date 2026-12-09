#!/usr/bin/env node
/**
 * race-purge-ticket.mjs —— 「注销工单被本轮 purge 删掉」的竞态复跑器（2026-12-09）
 *
 * 背景（权限与并发审计 2026-12-09 §3.2 P1-1）：
 *   H5 注销顺序是「清表（purge 8 张表）→ 清 kv → 提单 → 登出」，而 purge 自己会
 *   `DELETE FROM support_tickets WHERE owner_id = auth.uid()`。工单在 purge 之后才插，
 *   两条写一旦重叠，刚落的回执就被自己那次清除删掉 —— 完成页照旧显示单号，
 *   客服侧没有这张单。审计实测 1/20 与 1/7 两组复现。
 *
 * 这个脚本把「修复前」与「修复后」放在同一条时间轴上跑，输出可对照的次数：
 *
 *   --mode legacy    修复前的客户端形状（void purge 不 await → 固定/随机延迟后插单）
 *                    ⇒ 复现「单号在库里不存在」。期望 lost > 0。
 *   --mode current   修复后的真实代码（直接切片 src/services/cloudDb.ts 的
 *                    purgeMyH5Data / kvClear / closureTicketInsert，不是重写一份）：
 *                    单号先定 → await purge（带 p_keep_ticket）→ await kvClear →
 *                    insert + 回读 → 登出。期望 lost = 0。
 *
 * 为什么用切片而不是「照抄一遍请求」：重写的请求序列会跟产品代码漂移，
 * 改了代码仍可能「脚本绿」。这里跑的就是要发布的那几个函数（esbuild 转译后进 vm）。
 *
 * 用法（凭据只从环境变量读，绝不写进仓库）：
 *   $env:WB_BASE='https://<host>'; $env:WB_KEY='wbpk_...'; `
 *   $env:WB_EMAIL='<测试账号>'; $env:WB_PASSWORD='<口令>'
 *   node .tools/race-purge-ticket.mjs --mode legacy  --rounds 20 --seed-rows 200 --out before.json
 *   node .tools/race-purge-ticket.mjs --mode current --rounds 20 --seed-rows 200 --out after.json
 *
 * ⚠️ 只用测试账号。脚本会真的删掉该账号的云端数据（user_kv / llm_events / 工单），
 *    这就是注销本身；不要拿真实用户账号跑。
 *
 * 退出码：0 = 符合预期（legacy 跑出过丢单 / current 0 丢单）；1 = 不符合；2 = 环境或自身出错。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { transform } from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE = (process.env.WB_BASE || '').replace(/\/$/, '');
const KEY = process.env.WB_KEY || '';
const EMAIL = process.env.WB_EMAIL || '';
const PASSWORD = process.env.WB_PASSWORD || '';
const REST = '/.cloud/database/rest';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const MODE = arg('mode', 'current');
const ROUNDS = Number(arg('rounds', '20'));
const SEED_ROWS = Number(arg('seed-rows', '200'));
const MIN_DELAY = Number(arg('min-delay', '0'));
const MAX_DELAY = Number(arg('max-delay', '260'));
const DELAY_STEP = Number(arg('delay-step', '0'));
const OUT = arg('out', '');
if (!['legacy', 'current'].includes(MODE)) throw new Error(`--mode 只支持 legacy / current，拿到 ${MODE}`);
if (!BASE || !KEY || !EMAIL || !PASSWORD) {
  console.error('缺环境变量：WB_BASE / WB_KEY / WB_EMAIL / WB_PASSWORD（测试账号）');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tag = `RACE-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
let TOKEN = '';
let uid = '';
const notes = [];

/** 真实 HTTP；token 只放内存，不落任何输出 */
async function req(method, urlPath, body, headers = {}) {
  const h = { 'x-wb-webapp-access-key': KEY, Origin: BASE, ...headers };
  if (TOKEN) h.Authorization = `Bearer ${TOKEN}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(BASE + urlPath, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    return { status: 0, body: null, ms: Date.now() - t0, error: q(e.message) };
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, body: json, ms: Date.now() - t0, raw: q(text).slice(0, 300) };
}
/** 输出里不留邮箱/口令/token 痕迹 */
function q(s) {
  return String(s)
    .split(EMAIL).join('<email>')
    .split(PASSWORD).join('<pwd>')
    .split(TOKEN).join('<jwt>');
}

async function signin() {
  const r = await req('POST', '/.cloud/auth/v1/signin', { username: EMAIL, password: PASSWORD });
  if (r.status !== 200 || !r.body?.access_token) throw new Error(`signin 失败：${r.status} ${r.raw || ''}`);
  TOKEN = r.body.access_token;
  uid = r.body.sub || '';
  if (!uid) throw new Error('signin 未返回 sub（uid）');
}

/* ── SDK 形状的最小客户端：只为让切片后的产品代码原样跑起来 ───────────── */
function makeDb() {
  const build = (state) => ({
    select: (columns) => build({ ...state, columns }),
    insert: (rows) => build({ ...state, rows }),
    eq: (col, val) => build({ ...state, filters: [...(state.filters || []), `${encodeURIComponent(col)}=eq.${encodeURIComponent(String(val))}`] }),
    limit: (n) => build({ ...state, limit: n }),
    then: (resolve, reject) => run(state).then(resolve, reject)
  });

  async function run(s) {
    if (s.kind === 'rpc') {
      const r = await req('POST', `${REST}/rpc/${s.fn}`, s.params || {});
      if (r.status >= 400) return { data: null, error: { code: r.body?.code || String(r.status), message: r.body?.message || r.raw || '' } };
      return { data: r.body, error: null };
    }
    if (s.rows !== undefined) {
      const r = await req('POST', `${REST}/${s.table}`, s.rows, { Prefer: 'return=representation' });
      if (r.status >= 400) return { data: null, error: { code: r.body?.code || String(r.status), message: r.body?.message || r.raw || '' } };
      return { data: r.body, error: null };
    }
    const params = new URLSearchParams();
    params.set('select', s.columns || '*');
    for (const f of s.filters || []) {
      const [k, v] = f.split('=');
      params.append(k, v);
    }
    if (s.limit) params.set('limit', String(s.limit));
    const r = await req('GET', `${REST}/${s.table}?${params.toString()}`);
    if (r.status >= 400) return { data: null, error: { code: r.body?.code || String(r.status), message: r.body?.message || r.raw || '' } };
    return { data: Array.isArray(r.body) ? r.body : [], error: null };
  }

  return {
    rpc: (fn, params) => build({ kind: 'rpc', fn, params }),
    from: (table) => build({ kind: 'table', table })
  };
}

/* ── 从产品代码里切出被测函数（与 verify-h5-purge 同一手法） ──────────── */
/**
 * 切片器：先跳过参数表（它可能含对象类型 `{ ticketNo: string }`，直接数花括号会在
 * 类型字面量处提前收尾），再从函数体第一个 `{` 做配对。字符串/转义照常跳过。
 */
function sliceFn(s, name) {
  const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function ${name}(?:<[^>]*>)?\\s*\\(`).exec(s);
  if (!m) throw new Error(`sliceFn: ${name} not found`);
  let i = m.index + m[0].length - 1;
  let paren = 0;
  let inStr = null;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '(') paren++;
    if (ch === ')') {
      paren--;
      if (paren === 0) break;
    }
  }
  let depth = 0;
  let started = false;
  for (; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inStr = ch;
      continue;
    }
    if (ch === '{') {
      depth++;
      started = true;
    }
    if (ch === '}') {
      depth--;
      if (started && depth === 0) return s.slice(m.index, i + 1);
    }
  }
  throw new Error(`sliceFn: ${name} unbalanced`);
}

async function loadProductCode() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'services', 'cloudDb.ts'), 'utf8');
  // 错误码归一器也要带上：purgeMyH5Data 用它分流 DATABASE_PGRST202 / DATABASE_42501
  const pgCodeDecl = /const pgCode = [^\n]*\r?\n/.exec(src);
  if (!pgCodeDecl) throw new Error('找不到 const pgCode 声明（错误码归一器）');
  const parts = ['unwrap', 'purgeMyH5Data', 'kvClear', 'closureTicketInsert'].map((n) =>
    sliceFn(src, n).replace(/^export /, '')
  );
  const code = `${pgCodeDecl[0]}\n${parts.join('\n')}\nglobalThis.__p = { purgeMyH5Data, kvClear, closureTicketInsert };\n`;
  const js = (await transform(code, { loader: 'ts', format: 'cjs', logLevel: 'silent' })).code;
  const info = [];
  const sandbox = {
    console: {
      info: (...a) => info.push(a.join(' ')),
      error: (...a) => info.push('ERROR ' + a.join(' ')),
      warn: () => {},
      log: () => {}
    },
    JSON,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Promise,
    Error,
    Boolean,
    encodeURIComponent
  };
  sandbox.globalThis = sandbox;
  sandbox.getCloudDatabase = async () => makeDb();
  sandbox.getSession = async () => ({ user: { id: uid } });
  vm.createContext(sandbox);
  vm.runInContext(js, sandbox, { filename: 'cloudDb-slice.cjs' });
  return { api: sandbox.__p, info };
}

/* ── 数据准备：把 purge 的删除窗口拉宽（大账号的真实形态） ─────────────── */
async function seed() {
  if (SEED_ROWS <= 0) return;
  const kv = Array.from({ length: SEED_ROWS }, (_, i) => ({
    key: `${tag}-kv-${i}-${Math.random().toString(36).slice(2, 7)}`,
    value: { pad: 'x'.repeat(64) },
    ts: Date.now()
  }));
  await req('POST', `${REST}/rpc/kv_set_many`, { p_items: kv });
  const events = Array.from({ length: SEED_ROWS }, (_, i) => ({ kind: 'chat', model: `${tag}-seed-${i}` }));
  for (let i = 0; i < events.length; i += 100) {
    await req('POST', `${REST}/llm_events`, events.slice(i, i + 100));
  }
}

async function ticketExists(no) {
  const r = await req('GET', `${REST}/support_tickets?select=ticket_no,request_type,created_at&ticket_no=eq.${encodeURIComponent(no)}`);
  const rows = Array.isArray(r.body) ? r.body : [];
  return { exists: rows.length === 1, row: rows[0] || null, status: r.status };
}

async function insertTicket(no) {
  return req('POST', `${REST}/support_tickets`, { ticket_no: no, request_type: 'delete_cloud_records' }, { Prefer: 'return=representation' });
}

/* ── 两种模式 ─────────────────────────────────────────────────────────── */
async function runLegacy(i) {
  const no = `${tag}-L${i}`;
  await seed();
  // 确定性扫描（--delay-step）比随机抽样更容易复现：竞态窗口只有几十毫秒，
  // 20 次均匀随机落在窗口里的概率很低，审计当年就是「20 次里只中 1 次」。
  const delay = DELAY_STEP > 0 ? MIN_DELAY + i * DELAY_STEP : MIN_DELAY + Math.floor(Math.random() * Math.max(1, MAX_DELAY - MIN_DELAY + 1));
  const purgeP = req('POST', `${REST}/rpc/purge_my_h5_data`, {}); // 修复前的形状：不 await
  await sleep(delay);
  const ins = await insertTicket(no);
  const purge = await purgeP;
  await sleep(400);
  const chk = await ticketExists(no);
  return {
    i,
    delayMs: delay,
    insertStatus: ins.status,
    purgeStatus: purge.status,
    purgeMs: purge.ms,
    purgeDeletedTickets: purge.body?.support_tickets,
    survived: chk.exists,
    row: chk.row
  };
}

async function runCurrent(i, product) {
  const no = `${tag}-C${i}`;
  await seed();
  const t0 = Date.now();
  const purgeStatus = await product.api.purgeMyH5Data(no);
  const purgeDoneAt = Date.now() - t0;
  const kvN = await product.api.kvClear();
  const insertAt = Date.now() - t0;
  const ins = await product.api.closureTicketInsert({ ticketNo: no });
  const chk = await ticketExists(no);
  return {
    i,
    purgeStatus,
    purgeDoneAt,
    kvN,
    insertAt,
    insertResult: ins,
    survived: chk.exists,
    row: chk.row,
    // 完成页的判据：ins === 'ok' && 回读得到这一行
    completionWouldShowNo: ins === 'ok' && chk.exists
  };
}

/* ── 主流程 ───────────────────────────────────────────────────────────── */
(async () => {
  await signin();
  const product = MODE === 'current' ? await loadProductCode() : null;
  const trials = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t = MODE === 'legacy' ? await runLegacy(i) : await runCurrent(i, product);
    trials.push(t);
    if (MODE === 'legacy') {
      console.log(
        `#${String(i).padStart(2)} delay=${String(t.delayMs).padStart(3)}ms insert=${t.insertStatus} purge=${t.purgeStatus}(${t.purgeMs}ms)` +
          ` purge删单=${t.purgeDeletedTickets ?? '-'} → 存活=${t.survived}`
      );
    } else {
      console.log(
        `#${String(i).padStart(2)} purge=${t.purgeStatus}(${t.purgeDoneAt}ms) kv=${t.kvN} insert=${t.insertResult}` +
          ` → 存活=${t.survived} 完成页可显示单号=${t.completionWouldShowNo}`
      );
    }
  }

  const lost = trials.filter((t) => !t.survived);
  const result = {
    mode: MODE,
    rounds: trials.length,
    lost: lost.length,
    lostRate: `${lost.length}/${trials.length}`,
    lostRounds: lost.map((t) => t.i),
    seedRows: SEED_ROWS,
    keepParamNotes: product ? product.info.filter((s) => /p_keep_ticket/.test(s)) : [],
    falseSuccess: MODE === 'current' ? trials.filter((t) => t.completionWouldShowNo && !t.survived).length : null,
    trials,
    at: new Date().toISOString()
  };

  console.log(JSON.stringify({ mode: MODE, rounds: trials.length, lost: lost.length, lostRate: result.lostRate, falseSuccess: result.falseSuccess }, null, 2));
  if (OUT) {
    fs.writeFileSync(path.resolve(OUT), JSON.stringify(result, null, 2));
    console.log(`evidence → ${path.resolve(OUT)}`);
  }

  // 收尾：清掉本轮留下的回执与种子（测试账号自净；不碰真实用户）
  await req('POST', `${REST}/rpc/purge_my_h5_data`, {});
  await req('POST', `${REST}/rpc/kv_clear`, {});

  // 判定：legacy 期望复现（lost>0）；current 期望 0 丢单且没有一次「假成功」
  if (MODE === 'legacy') process.exit(lost.length > 0 ? 0 : 1);
  process.exit(lost.length === 0 && result.falseSuccess === 0 ? 0 : 1);
})().catch((e) => {
  console.error('harness error:', q(e?.stack || e?.message || e));
  process.exit(2);
});
