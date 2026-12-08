#!/usr/bin/env node
/**
 * verify-getbriefing-trigger —— 静态门禁：getBriefing 的「定时推送入口」必须可信、去重、不外泄。
 *
 * ## 守的是什么（2026-11-29 的 P0）
 *
 * 改前 cloudfunctions/getBriefing/index.js 的 exports.main 第一行是：
 *
 *     if (event.Type === 'Timer' || event.TriggerName) return runScheduled(event);
 *
 * 判定**完全由调用方入参决定**，且发生在 getWXContext() **之前** ⇒ 任何小程序用户都能
 *
 *     wx.cloud.callFunction({ name: 'getBriefing', data: { TriggerName: 'brief07' } })
 *
 * 进入定时路径，连锁四件事：
 *   ① 读全量 users（limit 1000）—— 任意频率可触发；
 *   ② 按 triggerHour 逐桶命中**全部**用户（brief05~brief09 覆盖全部时段）；
 *   ③ 给每个 subscribeAccepted 用户下发订阅消息，**无去重** ⇒ 当天已收过的人再收一条
 *      ⇒ 一次性订阅次数耗尽，微信回 43101；
 *   ④ 43101 分支把 subscribeAccepted 写成 false ⇒ 受害者的晨报推送被**静默永久关闭**；
 *   ⑤ 最后把 { scanned, total, ... } 规模信息回给调用方 ⇒ 用户规模与活跃分布可被枚举。
 *
 * ## 本门禁钉住的不变量（每条都有对应变异用例证明「改坏就红」）
 *
 *   ① exports.main 里不得再有**由入参决定**的定时判定；
 *   ② 定时分支的准入必须依赖**服务端可信来源**（getWXContext 的 SOURCE / OPENID），
 *      且判定必须发生在 getWXContext() **之后**；
 *   ③ 必须有「当天已推送过就跳过该用户」的去重（briefings.pushedAt 被读取并用于跳过）；
 *   ④ 43101 分支不得写 subscribeAccepted: false（也不得写 users 集合）；
 *   ⑤ 定时路径的对外返回体不得含 scanned / total 等规模字段；
 *   ⑥ 触发器 handler 名必须是 scheduled，且注释写明控制台要同步改。
 *
 * ## 为什么是静态检查
 *
 * 这条链路的可观测点全在「谁能把定时路径叫起来」，而那取决于**平台的 SOURCE/OPENID**，
 * 离线环境模拟不出来（mock 不校验权限、也不产生真实 SOURCE）。退一步守**写法**：
 * 只要「入参决定走哪条路」或「43101 改授权位」这两件事回来，门禁立刻红。
 *
 * ## 用法
 *
 *   node .tools/verify-getbriefing-trigger.mjs                 # 查仓库里的当前版本
 *   node .tools/verify-getbriefing-trigger.mjs --file <path>    # 查指定文件（判别力自证用）
 *   node .tools/verify-getbriefing-trigger.mjs --config <path>  # 指定 config.json
 *
 * 退出码：0 = 全 PASS；1 = 有 FAIL。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_FILE = path.join(ROOT, 'cloudfunctions', 'getBriefing', 'index.js');
const DEFAULT_CONFIG = path.join(ROOT, 'cloudfunctions', 'getBriefing', 'config.json');

function argOf(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
const FILE = path.resolve(argOf('--file') || DEFAULT_FILE);
const CONFIG = path.resolve(argOf('--config') || DEFAULT_CONFIG);

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond === true) {
    pass += 1;
    console.log('  PASS ' + name);
  } else {
    const d = detail == null ? '' : String(detail);
    failures.push(name + (d ? ' —— ' + d : ''));
    console.log('  FAIL ' + name + (d ? '  ::  ' + d : ''));
  }
}

/* ------------------------------------------------------------------ *
 * 源码处理：把注释/字符串按等长掩码掉，这样
 *   · 括号配平不会被字符串里的花括号带偏；
 *   · 「代码里有没有某串」不会被注释里的示例字面量误判。
 * 两个掩码长度都与原文一致，所以同一套字符区间可以同时切到原文与两个掩码上。
 * ------------------------------------------------------------------ */

/** 只把注释替换成等长空格（字符串保留） */
function maskComments(src) {
  const out = src.split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k += 1) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const c2 = src[i + 1];
    if (c === '/' && c2 === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && c2 === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) break;
        j += 1;
      }
      i = Math.min(j + 1, src.length);
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/** 再把字符串字面量替换成等长空格（引号保留） */
function maskStrings(src) {
  const out = src.split('');
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') { j += 2; continue; }
        if (src[j] === q) break;
        j += 1;
      }
      const stop = Math.min(j, src.length);
      for (let k = i + 1; k < stop; k += 1) {
        if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
      }
      i = stop + 1;
      continue;
    }
    i += 1;
  }
  return out.join('');
}

/**
 * 切出某个函数/箭头函数的**函数体**（大括号内）字符区间。
 * 先跳过参数列表（函数声明与箭头函数都有），再从第一个 '{' 起做括号配平。
 * 返回 { start, end }（end 不含），找不到返回 null。
 */
function bodyRange(masked, marker) {
  const mi = masked.indexOf(marker);
  if (mi < 0) return null;
  let i = mi + marker.length;
  let depth = 0;
  // 跳过参数列表：括号配平到 0 的那个 ')' 之后才是函数体
  for (; i < masked.length; i += 1) {
    const c = masked[i];
    if (c === '(' || c === '[') {
      depth += 1;
    } else if (c === ')' || c === ']') {
      if (depth === 0) break; // 没有参数列表（如 marker 后面直接是 '{'）
      depth -= 1;
      if (depth === 0) {
        i += 1;
        break;
      }
    }
  }
  for (; i < masked.length; i += 1) {
    if (masked[i] === '{') {
      let d = 0;
      for (let j = i; j < masked.length; j += 1) {
        if (masked[j] === '{') d += 1;
        else if (masked[j] === '}') {
          d -= 1;
          if (d === 0) return { start: i + 1, end: j };
        }
      }
      return null;
    }
    if (masked[i] === ';') return null; // 表达式体，没有大括号块
  }
  return null;
}

if (!fs.existsSync(FILE)) {
  console.error('FAIL 找不到被检查的源码文件: ' + FILE);
  process.exit(1);
}
const SRC = fs.readFileSync(FILE, 'utf8');
const CODE = maskStrings(maskComments(SRC)); // 只剩真代码（标识符/关键字）
const CODE_STR = maskComments(SRC); // 代码 + 字符串字面量（注释已掩码）

console.log('verify-getbriefing-trigger：' + path.relative(ROOT, FILE));

/* ================================================================== *
 * 1. 定时分支的准入：必须来自服务端可信上下文，不能由入参决定
 * ================================================================== */
console.log('\n1. 定时分支的准入（服务端可信来源）');
{
  const mainRange = bodyRange(CODE, 'exports.main');
  ok('exports.main 存在且能切出函数体', !!mainRange);
  const mainCode = mainRange ? CODE.slice(mainRange.start, mainRange.end) : '';
  const mainStr = mainRange ? CODE_STR.slice(mainRange.start, mainRange.end) : '';

  // ① 由入参决定的定时判定：exports.main 里不得再出现
  ok(
    "exports.main 内不得出现 event.Type === 'Timer' 这类入参判定",
    !/event\.Type\s*===\s*'Timer'/.test(mainStr),
    '定时分支的准入条件不得由调用方入参决定'
  );
  ok(
    'exports.main 内不得出现 event.TriggerName 这类入参判定',
    !/event\.TriggerName/.test(mainCode),
    '「推几点那一桶」的入参只能在 runScheduled 内部解析'
  );

  // ② 判定必须发生在 getWXContext() 之后
  const ctxAt = mainCode.indexOf('getWXContext');
  const runAt = mainCode.indexOf('runScheduled');
  ok('exports.main 先取服务端上下文，再决定走哪条路', ctxAt >= 0 && runAt > ctxAt,
    'getWXContext 位置=' + ctxAt + '，定时分支位置=' + runAt);

  // ③ 可信来源校验函数：函数体里拒绝 wx_client 与带 OPENID 的调用
  let guardName = null;
  let guardCode = '';
  let guardStr = '';
  for (const m of SRC.matchAll(/function\s+(\w+)\s*\(/g)) {
    const r = bodyRange(CODE, 'function ' + m[1]);
    if (!r) continue;
    const bodyStr = CODE_STR.slice(r.start, r.end);
    if (bodyStr.includes('wx_client')) {
      guardName = m[1];
      guardCode = CODE.slice(r.start, r.end);
      guardStr = bodyStr;
      break;
    }
  }
  ok('存在「可信来源校验」函数（其函数体拒绝 wx_client 客户端来源）', !!guardName,
    '没找到任何函数体内出现 wx_client 的校验函数');
  ok('可信来源校验读的是服务端 SOURCE', guardCode.includes('SOURCE'),
    '判定必须依赖 getWXContext().SOURCE，而不是调用方入参');
  ok('可信来源校验拒绝带 OPENID 的调用', /OPENID/.test(guardCode),
    '带终端用户身份的调用一律不得触发定时路径');
  ok('exports.main 的定时分支调用了可信来源校验',
    !!guardName && new RegExp(guardName + '\\s*\\(').test(mainCode),
    '定时分支必须同时满足「像定时事件」与「来源可信」');

  // ④ 用户路径的老守卫不能被顺手删掉
  ok("用户路径仍守 openid 守卫（缺 OPENID 直接拒绝）",
    /if\s*\(!OPENID\)\s*throw new Error\(\s*'no openid'\s*\)/.test(mainStr),
    "缺 OPENID 必须拒绝，否则 where({openid:undefined}) 会退化成无归属查询");
}

/* ================================================================== *
 * 2. 推送去重：当天已推送过 ⇒ 跳过该用户
 * ================================================================== */
console.log('\n2. 推送去重（当天已推送则跳过）');
{
  const runRange = bodyRange(CODE, 'async function runScheduled');
  ok('runScheduled 存在且能切出函数体', !!runRange);
  const runCode = runRange ? CODE.slice(runRange.start, runRange.end) : '';

  ok('briefings 文档上有推送标记 pushedAt', /pushedAt/.test(CODE),
    '没有推送标记就无法判断「当天是否已推送」');
  ok('pushedAt 被读取并用于判断「当天已推送」', /isPushedToday\s*\(/.test(runCode),
    '必须有一个读取 pushedAt 的判断，而不是只写不读');
  ok('命中去重时真的跳过该用户（不再下发）',
    /if\s*\(\s*isPushedToday\([^)]*\)\s*\)\s*\{[^}]*\breturn\b/.test(runCode),
    '去重命中后必须 return，不能继续走下发');
  const sendAt = runCode.indexOf('subscribeMessage.send');
  const markAt = runCode.indexOf('markPushed(');
  ok('推送成功之后才记 pushedAt（失败的用户还能补推）',
    sendAt >= 0 && markAt > sendAt,
    'markPushed 必须在 send 之后；send 位置=' + sendAt + '，markPushed 位置=' + markAt);
}

/* ================================================================== *
 * 3. 43101 不得改写 subscribeAccepted
 * ================================================================== */
console.log('\n3. 43101 不得改写 subscribeAccepted');
{
  ok('全文件不得出现 subscribeAccepted: false 的写入',
    !/subscribeAccepted\s*:\s*false/.test(CODE),
    '43101 时把授权位写成 false ⇒ 用户的晨报推送被静默永久关闭');
  const at = CODE.indexOf('isUserUnsubscribedErr(sendErr)');
  ok('43101 处理分支存在（能被定位）', at >= 0);
  if (at >= 0) {
    const win = CODE_STR.slice(at, at + 500);
    ok('43101 分支不改写用户的 subscribeAccepted',
      !/subscribeAccepted\s*:/.test(win),
      '该分支里不允许写任何 subscribeAccepted 字段');
    ok('43101 分支不写 users 集合', !/collection\(\s*'users'\s*\)/.test(win),
      '43101 分支不得改用户档案');
  }
  const runRange = bodyRange(CODE, 'async function runScheduled');
  const runStr = runRange ? CODE_STR.slice(runRange.start, runRange.end) : '';
  const usersWrites = (runStr.match(/collection\(\s*'users'\s*\)/g) || []).length;
  ok('定时路径对 users 集合只有一次访问（只读不写）', usersWrites === 1,
    '实际访问次数=' + usersWrites + '（只允许开头那一次全量读取；多出来的就是写用户档案）');
}

/* ================================================================== *
 * 4. 定时路径的返回体不得外泄规模信息
 * ================================================================== */
console.log('\n4. 返回体不外泄（scanned / total）');
{
  const runRange = bodyRange(CODE, 'async function runScheduled');
  const runCode = runRange ? CODE.slice(runRange.start, runRange.end) : '';
  const m = /const\s+summary\s*=\s*\{([\s\S]*?)\}/.exec(runCode);
  ok('定时路径有 summary 返回体', !!m);
  ok('summary 返回体不含 scanned / total',
    !!m && !/\bscanned\b/.test(m[1]) && !/\btotal\b/.test(m[1]),
    m ? '返回体字段：' + m[1].trim() : '没找到 summary 字面量');
  // ★ 2026-12-03（推送审计 S1）：ok 只代表「处理完」，送达 0 条必须单独可观测。
  ok('summary 单独记 delivered / noTemplate / notAccepted（零送达不再伪装成 ok）',
    !!m && /\bdelivered\b/.test(m[1]) && /\bnoTemplate\b/.test(m[1]) && /\bnotAccepted\b/.test(m[1]));
  ok('汇总行打印 delivered= 且含 noTemplate/notAccepted',
    /delivered=\$\{delivered\}/.test(CODE_STR) && /noTemplate=\$\{noTemplate\}/.test(CODE_STR));
  ok('有用户但 delivered=0 时走 console.error（zero-delivery）',
    /delivered === 0/.test(CODE_STR) && /zero-delivery/.test(CODE_STR));
  ok('窗口内 total=0 时单独 warn（no-users-in-window）',
    /total === 0/.test(CODE_STR) && /no-users-in-window/.test(CODE_STR));
  const scheduledDef = /exports\.scheduled\s*=[^\n]*/.exec(SRC);
  ok('exports.scheduled（规范入口）存在', !!scheduledDef);
  ok('exports.scheduled 不打开规模开关（返回体里没有 scanned / total）',
    !!scheduledDef && !/includeScale/.test(scheduledDef[0]),
    scheduledDef ? scheduledDef[0].trim() : '没有 exports.scheduled');
  const mainRange = bodyRange(CODE, 'exports.main');
  const mainCode = mainRange ? CODE.slice(mainRange.start, mainRange.end) : '';
  ok('exports.main 函数体里不出现规模字段名',
    !/\bscanned\b/.test(mainCode) && !/\btotal\b/.test(mainCode),
    '用户路径不得把规模数字带给调用方');
}

/* ================================================================== *
 * 5. 触发器 handler 与运维动作
 * ================================================================== */
console.log('\n5. 触发器 handler 与运维动作');
{
  ok('源码注释写明「控制台触发器 handler 要改成 scheduled」',
    /handler/.test(SRC) && /scheduled/.test(SRC) &&
    /handler[^\n]*scheduled|scheduled[^\n]*handler/.test(SRC),
    '注释里必须写明这是运维动作（控制台改 handler），否则运维不知道要改哪');
  if (fs.existsSync(CONFIG)) {
    let cfg = null;
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    } catch (e) {
      cfg = null;
    }
    ok('config.json 能被解析', !!cfg);
    const triggers = (cfg && cfg.triggers) || [];
    ok('config.json 仍有 5 条定时触发器', triggers.length === 5,
      '实际 ' + triggers.length + ' 条');
    const badCron = triggers.filter((t) => {
      const fields = String((t && t.config) || '').trim().split(/\s+/).filter(Boolean);
      return !t || t.type !== 'timer' || fields.length !== 7;
    });
    ok('每条触发器都是 timer + 7 段 cron（改 handler 不改 cron）', badCron.length === 0,
      badCron.length ? JSON.stringify(badCron) : '');
  } else {
    ok('config.json 存在', false, CONFIG);
  }
}

/* ------------------------------------------------------------------ *
 * 收尾
 * ------------------------------------------------------------------ */
console.log('\n' + '-'.repeat(60));
if (failures.length) {
  for (const f of failures) console.log('  FAIL ' + f);
  console.log('\nPASS ' + pass + ' / FAIL ' + failures.length);
  console.log('getBriefing 定时触发入口门禁：红');
  process.exit(1);
}
console.log('PASS ' + pass + ' / FAIL 0（共 ' + pass + ' 条断言）');
console.log('getBriefing 定时触发入口门禁：全绿');
