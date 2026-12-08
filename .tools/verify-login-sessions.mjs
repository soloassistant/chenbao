#!/usr/bin/env node
/**
 * verify-login-sessions.mjs —— 「异地 / 新设备登录」的记录与告知门禁（2026-11-29）
 *
 * ## 它守什么
 *
 * 改前事实：全仓 grep「异地|新设备|上次登录|登录设备|会话记录」**只命中三条注释**，
 * 没有任何功能 ⇒ 「我的账号是不是在别的设备上被人登过」这件事**零处理**。
 * 本轮补上：登录写 `login_sessions` 集合 + 「我的」页展示 + 可清除。
 *
 * ## 三层断言
 *
 *   A. 静态（读源码）
 *      A1 云函数确实写 login_sessions，且记录含 时间/平台/设备描述/会话 id
 *      A2 记录里**没有** IP / 位置 / 纬度经度 / 城市这类字段
 *      A3 返回给客户端的身份标识是**脱敏**的（原文不出服务端）
 *      A4 客户端**不传**身份标识也能取到自己的记录（请求体里没有 openid）
 *      A5 记录条数有上限（超过会裁剪）
 *      A6 「清除记录」只删**自己的**（按服务端算出的归属键；不读客户端传入的身份）
 *      A7 失败时有**降级标记**（degraded），不谎报「只有这一台设备」
 *      A8 文案是**本地双语字典**（mine 页新增区块里没有硬编码中文界面文案）
 *      A9 集合的**运维动作**（控制台创建 + 权限）写在代码注释里
 *
 *   B. 行为（云函数，vm + .tools/lib/wx-server-sdk-mock.cjs，零网络）
 *      B1 登录落一条记录，字段齐全，且**不含**位置类字段
 *      B2 读取返回体里的身份标识已脱敏
 *      B3 客户端塞别人的身份参数也取不到别人的记录
 *      B4 清除只删自己的，别人的记录还在
 *      B5 超过上限时裁剪
 *      B6 集合没建好时登录**不失败**、读取**如实降级**
 *
 *   C. 行为（客户端取数层，esbuild 打包 + 桩，零网络）
 *      C1 请求体里没有身份标识
 *      C2 云函数抛错 ⇒ 空列表 + degraded
 *      C3 响应形状不对 ⇒ 同样降级（H5 的本地 mock 档案就落这一档）
 *      C4 成功 ⇒ 返回记录且不降级
 *      C5 中英两版文案键集一致
 *
 * ## 判别力自证
 *
 *   用 `git show HEAD:<file>` 取改动前的版本跑本脚本必须 FAIL。
 *   配套变异用例见 `.tools/mutations-login-sessions.mjs`（≥5 条）。
 *
 * 用法：
 *   node .tools/verify-login-sessions.mjs                  # 跑默认仓库根
 *   node .tools/verify-login-sessions.mjs --root=<dir>     # 跑另一份源码副本（变异验证用）
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import mockLib from './lib/wx-server-sdk-mock.cjs';

const { createMockCloud } = mockLib;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const rootArg = process.argv.find((a) => a.startsWith('--root='));
const ROOT = rootArg ? path.resolve(rootArg.slice('--root='.length)) : REPO;
const requireRepo = createRequire(path.join(REPO, 'package.json'));

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

let pass = 0;
const failures = [];
/** 自己的输出通道：后面会把 console.warn/error 静音（云函数/桩的日志会污染断言输出） */
const out = console.log.bind(console);
const realConsole = { log: console.log, warn: console.warn, error: console.error };
function silenceConsole() {
  // 只静音 warn/error：云函数与桩在「集合不存在」这类预期路径上会打 error，
  // 那是**被断言覆盖的行为**，不是本门禁的失败，混在输出里只会让人误读。
  console.warn = () => {};
  console.error = () => {};
}
function restoreConsole() {
  console.log = realConsole.log;
  console.warn = realConsole.warn;
  console.error = realConsole.error;
}
function ok(name, cond, detail) {
  if (cond === true) {
    pass += 1;
    out(`  PASS  ${name}`);
    return true;
  }
  failures.push(name);
  out(`  FAIL  ${name}${detail === undefined ? '' : ' —— ' + detail}`);
  return false;
}
const json = (v) => {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch {
    return String(v);
  }
};

/* ------------------------------------------------------------------ *
 * 读取被检查的三份源码
 * ------------------------------------------------------------------ */

const loginSrc = exists('cloudfunctions/login/index.js') ? read('cloudfunctions/login/index.js') : '';
const dataSrc = exists('src/data/loginSessions.ts') ? read('src/data/loginSessions.ts') : '';
const mineSrc = exists('src/pages/mine/index.tsx') ? read('src/pages/mine/index.tsx') : '';

if (!loginSrc || !dataSrc || !mineSrc) {
  console.error('[login-sessions] 找不到被检查的源码（cloudfunctions/login/index.js / src/data/loginSessions.ts / src/pages/mine/index.tsx）');
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * A. 静态断言
 * ------------------------------------------------------------------ */

console.log('\n── A. 静态断言（源码层） ──');

// 位置类字段白名单反面清单：这些键**一律不许**出现在会话记录里。
// 理由：「异地」不靠地理位置判定 —— 个人产品的数据量与合规都不该做地理画像，
// 唯一的判定口径是「是不是新的一台设备 / 新的一次会话」。
const FORBIDDEN_KEYS = [
  'ip', 'ipAddress', 'clientIp', 'remoteAddr', 'address', 'location', 'loc',
  'lat', 'latitude', 'lng', 'lon', 'longitude', 'geo', 'geoPoint', 'coordinates',
  'city', 'province', 'region', 'country', 'district', 'street', 'area', 'cityName'
];
const GEO_API = /(geoPoint|getLocation|latitude|longitude|\bgeo\b)/i;

const sessionDocMatch = loginSrc.match(/const\s+sessionDoc\s*=\s*\{([\s\S]*?)\n\s*\};/);
const sessionDocBody = sessionDocMatch ? sessionDocMatch[1] : '';

/** 取某个对象字面量里的键名 */
function literalKeys(body) {
  const keys = [];
  const re = /(?:^|[,{])\s*([A-Za-z_$][\w$]*)\s*:/gm;
  let m;
  while ((m = re.exec(body))) keys.push(m[1]);
  return keys;
}

ok('A1 login 云函数确实写 login_sessions 集合', /['"]login_sessions['"]/.test(loginSrc),
  '源码里找不到集合名 login_sessions');
ok('A1 写入走 collection(...).add({ data })', /\.collection\(SESSION_COLLECTION\)\s*\.add\(\{\s*data:/s.test(loginSrc),
  '没找到 .collection(SESSION_COLLECTION).add({ data: ... })');
{
  const keys = literalKeys(sessionDocBody);
  for (const k of ['openidHash', 'at', 'platform', 'deviceHint', 'sessionId']) {
    ok(`A1 记录含字段 ${k}`, keys.includes(k), `实际键：${json(keys)}`);
  }
}

{
  const keys = literalKeys(sessionDocBody);
  const bad = keys.filter((k) => FORBIDDEN_KEYS.includes(k));
  ok('A2 记录里没有 IP / 位置 / 纬度经度 / 城市 字段', bad.length === 0, `混入了：${json(bad)}`);
  const raw = loginSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const badKey = FORBIDDEN_KEYS.filter((k) => new RegExp(`(?:^|[{,]\\s*)${k}\\s*:`, 'm').test(raw));
  ok('A2 整个云函数里没有位置类字段名', badKey.length === 0, `混入了：${json(badKey)}`);
  ok('A2 没有调用任何地理位置接口', !GEO_API.test(raw), '源码里出现了 geo / getLocation / latitude / longitude');
}

ok('A3 身份标识有脱敏实现（maskId，与 maskId.js 同口径）', /function\s+maskId\s*\(/.test(loginSrc),
  '没找到 maskId 实现');
ok('A3 返回体里的身份标识取自脱敏值', /masked\s*=\s*maskId\(OPENID\)/.test(loginSrc) && /openid:\s*masked/.test(loginSrc),
  'listSessions 的返回体没有用 maskId(OPENID)');
ok('A3 落库的是身份标识的哈希而不是原文', /openidHash:\s*ownerKey\(OPENID\)/.test(loginSrc),
  '记录里没有 openidHash: ownerKey(OPENID)');

{
  // 客户端请求体里不许出现身份标识
  const payloads = [];
  const re = /callFunction<[^>]*>\(\s*LOGIN_FUNCTION\s*,\s*\{([\s\S]*?)\}\s*\)/g;
  let m;
  while ((m = re.exec(dataSrc))) payloads.push(m[1]);
  ok('A4 客户端调用被找到（至少一处 callFunction）', payloads.length >= 2, `找到 ${payloads.length} 处`);
  const bad = payloads.filter((p) => /openid/i.test(p));
  ok('A4 客户端请求体里没有身份标识', bad.length === 0, `混入了：${json(bad)}`);
  ok('A4 客户端请求体只有动作名', payloads.every((p) => /action/.test(p)), json(payloads));
  ok('A4 服务端不读客户端传入的身份标识', !/event\s*\.\s*openid/i.test(loginSrc),
    '云函数里出现了 event.openid');
}

ok('A5 有条数上限常量', /const\s+MAX_SESSIONS\s*=\s*\d+/.test(loginSrc), '找不到 MAX_SESSIONS');
{
  const m = loginSrc.match(/const\s+MAX_SESSIONS\s*=\s*(\d+)/);
  const cap = m ? Number(m[1]) : 0;
  ok('A5 上限是有限值（>0 且 ≤ 100）', cap > 0 && cap <= 100, `MAX_SESSIONS=${cap}`);
  ok('A5 有裁剪逻辑（超出上限删最旧的）', /\.slice\(MAX_SESSIONS\)/.test(loginSrc) && /\.remove\(\)/.test(loginSrc),
    '没找到 rows.slice(MAX_SESSIONS) + remove 的裁剪');
  {
    // 上限的**依据**必须写在注释里（仓库规矩：数字阈值不许拍脑袋）
    const at = loginSrc.indexOf('const MAX_SESSIONS');
    const before = at > 0 ? loginSrc.slice(Math.max(0, at - 900), at) : '';
    ok('A5 上限写进了注释（说明依据）', /\/\*[\s\S]*?\*\//.test(before), 'MAX_SESSIONS 上方没有注释说明依据');
  }
}

ok('A6 清除按服务端算出的归属键过滤', /clearSessions[\s\S]{0,1200}?where\(\{\s*openidHash:\s*ownerKey\(OPENID\)\s*\}\)/.test(loginSrc),
  'clearSessions 没有按 ownerKey(OPENID) 过滤');
ok('A6 读取同样按服务端算出的归属键过滤', /listSessions[\s\S]{0,1200}?where\(\{\s*openidHash:\s*ownerKey\(OPENID\)\s*\}\)/.test(loginSrc),
  'listSessions 没有按 ownerKey(OPENID) 过滤');

ok('A7 取数层有降级标记', /degraded/.test(dataSrc), 'src/data/loginSessions.ts 里没有 degraded');
ok('A7 降级时返回空列表 + degraded:true', /return\s*\{\s*sessions:\s*\[\],\s*degraded:\s*true/.test(dataSrc),
  '降级分支没有返回空列表 + degraded:true');
ok('A7 失败分支走降级构造器（不抛错、不谎报有数据）',
  /catch[\s\S]{0,400}?emptyResult\(/.test(dataSrc) && /catch[\s\S]{0,400}?degraded:\s*true/.test(dataSrc),
  '失败分支没有降级返回');

ok('A8 mine 页用了本地双语字典', /LOGIN_SESSION_TEXT/.test(mineSrc) && /from\s+'@\/data\/loginSessions'/.test(mineSrc),
  'mine 页没有从 @/data/loginSessions 引字典');
ok('A8 字典里有中英两版', /LOGIN_SESSION_TEXT:\s*Record<'zh'\s*\|\s*'en'/.test(dataSrc), '字典不是 zh|en 两版');
{
  // 取 mine 页里「最近登录」新增区块，剥掉注释后**不许出现任何中文字符**
  // （界面文案一律来自本地字典；出现中文 = 又把文案硬编码回页面了）
  const start = mineSrc.indexOf('LOGIN-SESSIONS-BLOCK-START');
  const end = mineSrc.indexOf('LOGIN-SESSIONS-BLOCK-END');
  if (start < 0 || end < 0 || end < start) {
    ok('A8 mine 页新增区块有可定位的标记', false, '找不到 LOGIN-SESSIONS-BLOCK-START/END 标记');
  } else {
    const region = mineSrc.slice(start, end);
    const code = region.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
    const cjk = code.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g);
    ok('A8 mine 页新增区块里没有硬编码中文界面文案', !cjk, `出现：${json(Array.from(new Set(cjk || [])).slice(0, 12))}`);
    ok('A8 新增区块的文案都来自字典', (code.match(/sessionCopy\./g) || []).length >= 5,
      `只找到 ${(code.match(/sessionCopy\./g) || []).length} 处 sessionCopy.`);
  }
}

ok('A9 集合的运维动作写在代码注释里（控制台创建）', /控制台/.test(loginSrc) && /login_sessions/.test(loginSrc),
  '注释里没有写「控制台创建」这条运维动作');

/* ── A10：页面层的降级分流（2026-11-30 审查发现的 P1） ──────────────────
 * P1 原文：数据层（loginSessions.ts）已把「策略拒绝」与「真故障」分开上报，
 * 但 mine 页的**清除**分支仍是无条件 console.error ⇒ 策略拒绝照样打出 error
 * ⇒ 违反 verify-routes 的 R2 判据（页面上不许有 console.error）。
 *
 * ⚠️ 为什么这里是**静态**断言（不是行为级）：mine 页是 tsx，import Taro 与一堆组件，
 *    离线 esbuild 打包跑不起来（浏览器类豁免同款理由）⇒ 只能读源码。
 *    静态断言必须锚在**结构**上（分支里必须出现 isChannelUnavailable 判定），
 *    否则「把分流挪到别处」也能骗过它 —— 所以额外要求 console.error 与
 *    isChannelUnavailable 判定**出现在同一个降级分支里**。 */
{
  // 定位清除分支：从 clearLoginSessions() 调用点到该 if 块的结尾
  const clearCallIdx = mineSrc.indexOf('await clearLoginSessions()');
  const clearBranchIdx = clearCallIdx >= 0 ? mineSrc.indexOf('if (res.degraded)', clearCallIdx) : -1;
  if (clearBranchIdx < 0) {
    ok('A10 mine 页清除分支可定位', false, '找不到 clearLoginSessions 调用点或它后面的 if (res.degraded)');
  } else {
    // 该 if 块的正文（到下一个同级 "    }" 为止）
    let braceEnd = mineSrc.indexOf('\n    }', clearBranchIdx);
    if (braceEnd < 0) braceEnd = clearBranchIdx + 600;
    const branch = mineSrc.slice(clearBranchIdx, braceEnd);
    ok('A10 mine 页清除分支按降级原因分流（策略拒绝不按故障上报）',
      /isChannelUnavailable\(\s*res\.reason\s*\)/.test(branch),
      '清除分支里没有按 res.reason 判定 ⇒ 策略拒绝仍会打出 console.error（P1）');
    ok('A10 清除分支仍对真故障留 console.error 痕迹',
      /console\.error\(/.test(branch),
      '清除分支里没有 console.error ⇒ 真故障不留痕（违反 AGENTS.md「不静默失败」）');
    ok('A10 mine 页从 @/data/loginSessions 引入了分流判据',
      /import\s*\{[^}]*isChannelUnavailable[^}]*\}\s*from\s*'@\/data\/loginSessions'/.test(mineSrc),
      "mine 页没有 import isChannelUnavailable");
  }
}
ok('A9 集合的运维动作写了权限口径（客户端不可直读）', /客户端/.test(loginSrc) && /权限/.test(loginSrc),
  '注释里没有写权限口径');

/* A11（2026-12-01）：降级时**不该**给「点不动的重试」。
 * 背景：H5 上「最近登录」这条通道**恒不可用**（login_sessions 集合在微信云开发里，
 * H5 走 WorkBuddy 云库，两套运行时）⇒ 改前只要降级就一律给「重试 ›」，点了必然再失败。
 * 仓库自己批评过这个模式（src/services/cloudOrders.ts：「页面还给了一个
 * **点多少次都不会成功的『重试』按钮**」），本模块一直没被一并修掉。
 * ⚠️ mine 页是 tsx ⇒ 只能静态断言；静态断言必须锚在**结构**上：
 *    「重试」必须在 shouldOfferRetry 的**真分支**，「本端不支持」必须在**假分支** ——
 *    只断言「出现了 shouldOfferRetry」的话，把两个分支写反照样绿。 */
{
  ok('A11 mine 页引入了 shouldOfferRetry（降级出口的判据）',
    /import\s*\{[^}]*shouldOfferRetry[^}]*\}\s*from\s*'@\/data\/loginSessions'/.test(mineSrc),
    'mine 页没有 import shouldOfferRetry');
  const degradedIdx = mineSrc.indexOf('sessionsDegraded ? (');
  // ⚠️ 必须**从降级分支之后**找下一个分支的锚点：`sessionsLoading && loginSessions.length === 0`
  //   在本文件更早处（加载态那套 UI）也出现过一次，用 indexOf 会切出空片段 ⇒ 断言恒红。
  const loadingIdx = mineSrc.indexOf('sessionsLoading && loginSessions.length === 0', degradedIdx);
  const branch = degradedIdx >= 0 && loadingIdx > degradedIdx ? mineSrc.slice(degradedIdx, loadingIdx) : '';
  ok('A11 降级分支按 shouldOfferRetry 分流，且「重试」与「本端不支持」分处两个分支',
    /shouldOfferRetry\(\s*sessionsReason\s*\)\s*\?\s*\([\s\S]{0,600}?sessionCopy\.retry[\s\S]{0,600}?\)\s*:\s*\([\s\S]{0,600}?sessionCopy\.unavailableHint/.test(branch),
    '降级分支里没有「shouldOfferRetry ? (重试) : (本端不支持)」这个结构 ⇒ ' +
    '本端结构性不可用时仍会给一个点多少次都不会成功的重试按钮');
}

/* ------------------------------------------------------------------ *
 * B. 行为断言（云函数）
 * ------------------------------------------------------------------ */

console.log('\n── B. 行为断言（云函数 · 内存库 · 零网络） ──');
silenceConsole();

const FN_FILE = path.join(ROOT, 'cloudfunctions', 'login', 'index.js');
const BUILDINS = new Set(Module.builtinModules);

function boot(seed, opts = {}) {
  const cloud = createMockCloud({
    context: Object.assign({ OPENID: '', APPID: 'wx-mock', UNIONID: '', ENV: 'mock' }, opts.context || {}),
    seed: seed || {},
    autoCreateOnAdd: opts.autoCreateOnAdd !== false
  });
  const realRequire = createRequire(FN_FILE);
  const fakeRequire = (id) => {
    if (id === 'wx-server-sdk') return cloud;
    if (id.startsWith('.') || path.isAbsolute(id) || BUILDINS.has(id) || id.startsWith('node:')) return realRequire(id);
    throw new Error('mock-unexpected-dependency: ' + id);
  };
  const mod = { exports: {} };
  const src = fs.readFileSync(FN_FILE, 'utf8');
  vm.runInThisContext(`(function (exports, require, module, __filename, __dirname) {${src}\n})`, { filename: FN_FILE })(
    mod.exports, fakeRequire, mod, FN_FILE, path.dirname(FN_FILE)
  );
  return { cloud, main: mod.exports.main };
}

const OWNER = 'openid-owner-A';
const OTHER = 'openid-other-B';
const CTX = { OPENID: OWNER, APPID: 'wx-mock', UNIONID: '', ENV: 'mock', SOURCE: 'wx_client,scf' };
const sha = (s) => requireRepo('crypto').createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
const OWNER_KEY = sha(OWNER);
const OTHER_KEY = sha(OTHER);

/* B1 + B2 + B3：登录写记录 / 读取脱敏 / 客户端塞身份参数无效 */
{
  const { cloud, main } = boot({ users: [] }, { context: CTX });
  let loginRes = null;
  try {
    loginRes = await main({});
  } catch (err) {
    ok('B1 登录本身不抛错', false, String(err && err.message));
  }
  ok('B1 登录本身不抛错', true);
  const docs = cloud.__docs('login_sessions');
  ok('B1 登录后写了 1 条会话记录', docs.length === 1, `实际 ${docs.length} 条`);
  const doc = docs[0] || {};
  ok('B1 记录含服务端时间', typeof doc.at === 'string' && !Number.isNaN(Date.parse(doc.at)), json(doc.at));
  ok('B1 记录含平台', typeof doc.platform === 'string' && doc.platform.length > 0, json(doc.platform));
  ok('B1 记录含设备描述', typeof doc.deviceHint === 'string' && doc.deviceHint.length > 0, json(doc.deviceHint));
  ok('B1 记录含随机会话 id', typeof doc.sessionId === 'string' && doc.sessionId.length >= 16, json(doc.sessionId));
  ok('B1 记录里没有位置类字段', !FORBIDDEN_KEYS.some((k) => k in doc), json(Object.keys(doc)));
  ok('B1 记录里没有身份标识原文', !Object.values(doc).some((v) => v === OWNER), json(doc));

  const res = await main({ action: 'sessions' });
  ok('B2 读取返回自己的记录', Array.isArray(res.sessions) && res.sessions.length === 1, json(res));
  const row = (res.sessions || [])[0] || {};
  ok('B2 返回体里的身份标识已脱敏', typeof row.openid === 'string' && row.openid !== OWNER && row.openid.includes('*'), json(row.openid));
  ok('B2 返回体不含身份标识原文', !json(res).includes(OWNER), json(res));
  ok('B2 读取没有降级', res.degraded === false, json(res.degraded));

  const res2 = await main({ action: 'sessions', openid: OTHER });
  ok('B3 客户端塞别人的身份参数也取不到别人的记录', Array.isArray(res2.sessions) && res2.sessions.length === 1, json(res2));
  ok('B3 别人的记录没出现在返回体里', !json(res2).includes(OTHER), json(res2));
}

/* B4：清除只删自己的 */
{
  const { cloud, main } = boot(
    {
      users: [],
      login_sessions: [
        { _id: 's-own', openidHash: OWNER_KEY, at: '2026-11-20T10:00:00.000Z', platform: 'weapp', deviceHint: 'weapp', sessionId: 'own-1' },
        { _id: 's-other', openidHash: OTHER_KEY, at: '2026-11-21T10:00:00.000Z', platform: 'weapp', deviceHint: 'weapp', sessionId: 'other-1' }
      ]
    },
    { context: CTX }
  );
  const res = await main({ action: 'clearSessions', openid: OTHER });
  ok('B4 清除只删自己那几条', Number(res && res.cleared) === 1, json(res));
  const left = cloud.__docs('login_sessions');
  ok('B4 自己的记录已被删掉', !left.some((d) => d.openidHash === OWNER_KEY), json(left.map((d) => d._id)));
  ok('B4 别人的记录还在', left.some((d) => d.openidHash === OTHER_KEY), json(left.map((d) => d._id)));
  ok('B4 清除没有降级', res.degraded === false, json(res.degraded));
}

/* B5：超过上限时裁剪 */
{
  const seeded = [];
  for (let i = 0; i < 25; i += 1) {
    seeded.push({
      _id: `seed-${i}`,
      openidHash: OWNER_KEY,
      at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
      platform: 'weapp',
      deviceHint: 'weapp',
      sessionId: `seed-${i}`
    });
  }
  const { cloud, main } = boot({ users: [], login_sessions: seeded }, { context: CTX });
  await main({});
  const docs = cloud.__docs('login_sessions');
  const max = Number((loginSrc.match(/const\s+MAX_SESSIONS\s*=\s*(\d+)/) || [])[1] || 20);
  ok('B5 超过上限时裁剪到上限条数', docs.length === max, `实际 ${docs.length} 条，上限 ${max}`);
  ok('B5 裁剪后仍留有最近的一条', docs.some((d) => d.sessionId && d.sessionId.length >= 16), json(docs.map((d) => d._id)));
  ok('B5 裁剪掉的是最旧的', !docs.some((d) => d._id === 'seed-0'), json(docs.map((d) => d._id)));
}

/* B6：集合没建好 ⇒ 登录不失败、读取如实降级 */
{
  const { cloud, main } = boot({ users: [] }, { context: CTX, autoCreateOnAdd: false });
  let loginRes = null;
  let threw = false;
  try {
    loginRes = await main({});
  } catch (err) {
    threw = true;
  }
  ok('B6 集合不存在时登录**不失败**', threw === false && !!loginRes && loginRes.openid === OWNER, json(loginRes));
  const res = await main({ action: 'sessions' });
  ok('B6 集合不存在时读取如实降级', res.degraded === true && Array.isArray(res.sessions) && res.sessions.length === 0, json(res));
  const clearRes = await main({ action: 'clearSessions' });
  ok('B6 集合不存在时清除如实降级（不谎报已清除）', clearRes.degraded === true && Number(clearRes.cleared) === 0, json(clearRes));
}

/* ------------------------------------------------------------------ *
 * C. 行为断言（客户端取数层）
 * ------------------------------------------------------------------ */

console.log('\n── C. 行为断言（客户端取数层 · esbuild + 桩 · 零网络） ──');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-sessions-'));
try {
  // 桩里的「策略拒绝」错误必须由**真实的** visitorGuard 造出来（不能用假 Error 顶替），
  // 否则本组断言验的是「我自己造的错被我自己的判定认出来」—— 那种断言没有判别力。
  // 2026-11-30：H5 的「最近登录」就是这条路径 ⇒ 它的上报等级错了会让路由门禁判红
  // （contrast-render 那次 CI 红：mine 页 × 3 视口全红）。
  const guardSrc = `
export * from '${path.relative(tmpDir, path.join(ROOT, 'src', 'utils', 'visitorGuard.ts')).split(path.sep).join('/')}';
`;
  const guardPath = path.join(tmpDir, 'guard-stub.js');
  fs.writeFileSync(guardPath, guardSrc, 'utf8');

  const stubSrc = `
import { mockFallbackDeniedError } from './guard-stub.js';
export const calls = [];
let mode = 'ok';
export function setMode(m) { mode = m; }
export async function callFunction(name, data) {
  calls.push({ name, data });
  if (mode === 'throw') throw new Error('cloud-function-unreachable');
  if (mode === 'denied') throw mockFallbackDeniedError('login');
  if (mode === 'bad') return { nickname: '晨友', openid: 'mock-openid' };
  return {
    degraded: false,
    count: 1,
    sessions: [
      { sessionId: 's-1', at: '2026-11-29T10:00:00.000Z', platform: 'weapp', deviceHint: 'weapp', openid: 'oAB****WXYZ' }
    ]
  };
}
`;
  const stubPath = path.join(tmpDir, 'cloud-stub.js');
  fs.writeFileSync(stubPath, stubSrc, 'utf8');
  const relStub = './cloud-stub.js';
  const relModule = path.relative(tmpDir, path.join(ROOT, 'src', 'data', 'loginSessions.ts')).split(path.sep).join('/');
  const entryPath = path.join(tmpDir, 'entry.ts');
  fs.writeFileSync(
    entryPath,
    `export * from '${relModule}';\nexport { calls, setMode } from '${relStub}';\n`,
    'utf8'
  );

  const esbuild = requireRepo('esbuild');
  const built = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    logLevel: 'silent',
    alias: { '@/services/cloud': stubPath }
  });
  const bundlePath = path.join(tmpDir, 'bundle.cjs');
  fs.writeFileSync(bundlePath, built.outputFiles[0].text, 'utf8');
  const mod = requireRepo(bundlePath);

  const res = await mod.fetchLoginSessions();
  ok('C1 取数调用发出去了', mod.calls.length >= 1, json(mod.calls));
  const firstPayload = (mod.calls[0] || {}).data || {};
  ok('C1 请求体里没有身份标识', !json(firstPayload).toLowerCase().includes('openid'), json(firstPayload));
  ok('C1 请求体里只有动作名', Object.keys(firstPayload).every((k) => k === 'action'), json(firstPayload));
  ok('C4 成功时返回记录且不降级', res.degraded === false && res.sessions.length === 1, json(res));
  ok('C4 返回的记录带脱敏后的身份标识', res.sessions[0].openid === 'oAB****WXYZ', json(res.sessions[0]));

  mod.setMode('throw');
  const res2 = await mod.fetchLoginSessions();
  ok('C2 云函数抛错 ⇒ 空列表 + degraded', res2.sessions.length === 0 && res2.degraded === true, json(res2));
  ok('C2 降级结果带原因', typeof res2.reason === 'string' && res2.reason.length > 0, json(res2.reason));

  mod.setMode('bad');
  const res3 = await mod.fetchLoginSessions();
  ok('C3 响应形状不对 ⇒ 同样降级（不谎报有数据）', res3.sessions.length === 0 && res3.degraded === true, json(res3));

  /* ── C6：上报等级分流（2026-11-30 CI 红的根因那一组） ──────────────────
   * 背景：H5 上「最近登录」这条通道**结构性不可用**（login_sessions 集合在微信云开发里，
   * H5 走 WorkBuddy 云库，两套运行时）⇒ cloud.ts 的通用兜底按白名单拒绝它 ⇒
   * 数据层 catch 到的是「被策略拒绝」，不是「坏了」。
   * 改前：该错误被 console.error 上报 ⇒ verify-routes 的 R2 判据（页面不许有 console.error）
   *       把「我的」页判红 ⇒ CI 的 contrast-render job 3/87 红（mine 页 × 3 档视口）。
   * 契约：**策略拒绝 ⇒ warn（生产构建会剔除，不污染线上错误统计）；真故障 ⇒ error（必须留痕）**。
   * ⚠️ 判据验的是「分流真的发生了」，不是「代码里出现了 isPolicyDenial」——
   *    后者把判定挪个位置照样绿。 */
  {
    // 计数用的 console 替身（生产构建里 console.warn 会被剔除 ⇒ 这里只关心「走了哪一等」）
    const origError = console.error;
    const origWarn = console.warn;
    const seen = { error: [], warn: [] };
    console.error = (...a) => { seen.error.push(a.map(String).join(' ')); };
    console.warn = (...a) => { seen.warn.push(a.map(String).join(' ')); };

    mod.setMode('denied');
    const resDenied = await mod.fetchLoginSessions();
    const deniedErrors = seen.error.length;
    const deniedWarns = seen.warn.length;

    seen.error.length = 0;
    seen.warn.length = 0;
    mod.setMode('throw');
    const resFault = await mod.fetchLoginSessions();
    const faultErrors = seen.error.length;
    const faultWarns = seen.warn.length;

    /* 清除路径必须**同样**分流（2026-11-30 审查发现 P1 的第二层）：
     * 只测取数路径会漏掉「清除也走同一个通道」这一半。 */
    seen.error.length = 0;
    seen.warn.length = 0;
    mod.setMode('denied');
    const clearDenied = await mod.clearLoginSessions();
    const clearDeniedErrors = seen.error.length;
    const clearDeniedWarns = seen.warn.length;

    seen.error.length = 0;
    seen.warn.length = 0;
    mod.setMode('throw');
    const clearFault = await mod.clearLoginSessions();
    const clearFaultErrors = seen.error.length;
    const clearFaultWarns = seen.warn.length;

    console.error = origError;
    console.warn = origWarn;

    ok('C6 策略拒绝 ⇒ 仍如实降级（空列表 + degraded）',
      resDenied.sessions.length === 0 && resDenied.degraded === true, json(resDenied));
    ok('C6 策略拒绝 ⇒ 走 console.warn，**不**走 console.error',
      deniedWarns >= 1 && deniedErrors === 0,
      `warn=${deniedWarns} error=${deniedErrors} —— 预期内降级被按故障上报（这就是 CI 红的成因）`);
    ok('C6 真故障 ⇒ 走 console.error（必须留痕，生产构建只保留 error）',
      faultErrors >= 1 && faultWarns === 0,
      `error=${faultErrors} warn=${faultWarns} —— 真故障必须留 error 痕迹`);
    ok('C6 真故障 ⇒ 同样如实降级（不谎报有数据）',
      resFault.sessions.length === 0 && resFault.degraded === true, json(resFault));
    ok('C6 降级结果带原因（可与真故障区分）',
      typeof resDenied.reason === 'string' && resDenied.reason.length > 0 &&
      typeof resFault.reason === 'string' && resFault.reason.length > 0 &&
      resDenied.reason !== resFault.reason,
      `denied=${json(resDenied.reason)} fault=${json(resFault.reason)}`);

    /* ── C6b：**清除**路径必须同样分流 ───────────────────────────────────
     * 2026-11-30 审查发现：P1 只修了「取数」这一半 —— 数据层的 clear 也写了分流，
     * 但**断言只覆盖了取数** ⇒ 改坏 clear 不会被任何门禁发现。 */
    ok('C6b 清除路径：策略拒绝 ⇒ 走 console.warn，不走 console.error',
      clearDeniedWarns >= 1 && clearDeniedErrors === 0,
      `warn=${clearDeniedWarns} error=${clearDeniedErrors} —— 清除路径的预期降级被按故障上报`);
    ok('C6b 清除路径：真故障 ⇒ 走 console.error（必须留痕）',
      clearFaultErrors >= 1 && clearFaultWarns === 0,
      `error=${clearFaultErrors} warn=${clearFaultWarns} —— 真故障必须留 error 痕迹`);
    ok('C6b 清除路径：两种失败都如实降级（不谎报「已清除」）',
      clearDenied.degraded === true && clearDenied.cleared === 0 &&
      clearFault.degraded === true && clearFault.cleared === 0,
      `denied=${json(clearDenied)} fault=${json(clearFault)}`);
    ok('C6b 清除路径：降级原因与取数路径**同一套口径**（页面层据此分流）',
      clearDenied.reason === resDenied.reason && clearFault.reason === resFault.reason,
      `clear=${json(clearDenied.reason)}/${json(clearFault.reason)} ` +
      `fetch=${json(resDenied.reason)}/${json(resFault.reason)} —— 两处口径不一致 ⇒ 页面层没法判`);

    /* ── C7：降级时**该不该**给「重试」（2026-12-01）──────────────────────
     * 契约：本端结构性不可用（H5 恒不可用）⇒ **不给重试**（点多少次都没用）；
     *      真故障（网络/服务端）⇒ 仍然给（那才是重试有意义的情况）。 */
    ok('C7 本端结构性不可用 ⇒ 不给重试入口',
      mod.shouldOfferRetry(mod.REASON_CHANNEL_UNAVAILABLE) === false,
      `shouldOfferRetry(${mod.REASON_CHANNEL_UNAVAILABLE}) 必须是 false`);
    ok('C7 真故障 ⇒ 仍然给重试',
      mod.shouldOfferRetry(mod.REASON_CALL_FAILED) === true,
      `shouldOfferRetry(${mod.REASON_CALL_FAILED}) 必须是 true`);
    ok('C7 没有原因 ⇒ 仍给重试（不能凭空判成不可用）',
      mod.shouldOfferRetry(undefined) === true,
      'shouldOfferRetry(undefined) 必须是 true');
    ok('C7 策略拒绝的取数结果 ⇒ 不该给重试（与降级原因口径一致）',
      mod.shouldOfferRetry(resDenied.reason) === false,
      `reason=${json(resDenied.reason)}`);
    ok('C7 真故障的取数结果 ⇒ 该给重试',
      mod.shouldOfferRetry(resFault.reason) === true,
      `reason=${json(resFault.reason)}`);
  }

  mod.setMode('ok');
  const clearRes = await mod.clearLoginSessions();
  const clearPayload = (mod.calls[mod.calls.length - 1] || {}).data || {};
  ok('C1 清除调用也不带身份标识', !json(clearPayload).toLowerCase().includes('openid'), json(clearPayload));
  ok('C4 清除成功不降级', clearRes.degraded === false, json(clearRes));

  const zh = mod.LOGIN_SESSION_TEXT.zh || {};
  const en = mod.LOGIN_SESSION_TEXT.en || {};
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  ok('C5 中英两版文案键集一致', json(zhKeys) === json(enKeys), `zh=${json(zhKeys)} en=${json(enKeys)}`);
  ok('C5 两版文案都没有空值', zhKeys.every((k) => typeof zh[k] === 'string' && zh[k].length > 0 && typeof en[k] === 'string' && en[k].length > 0),
    json(zhKeys.filter((k) => !zh[k] || !en[k])));
} catch (err) {
  ok('C 客户端取数层行为断言跑起来了', false, String((err && err.stack) || err));
} finally {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不影响结论 */
  }
}

/* ------------------------------------------------------------------ *
 * 结论
 * ------------------------------------------------------------------ */

console.log('\n' + '─'.repeat(58));
restoreConsole();
if (failures.length > 0) {
  console.error(`FAIL  ${failures.length} 项断言未通过（共 ${pass + failures.length} 条）`);
  for (const f of failures) console.error(`  - ${f}`);
  console.error('─'.repeat(58));
  process.exit(1);
}
console.log(`PASS  全部 ${pass} 条断言通过`);
console.log('─'.repeat(58));
process.exit(0);
