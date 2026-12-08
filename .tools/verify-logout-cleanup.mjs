#!/usr/bin/env node
/**
 * verify-logout-cleanup.mjs —— 退出登录的本地清理（P2-11，2026-12-08）
 *
 * 守的事实（改前都不成立）：
 *   ① SDK **不可用 / 创建即抛 / signOut 抛错**时，`signOut()` 仍然删掉本地会话键
 *      （改前：`if (!c) return`，界面回到登录页但 token 还躺在 localStorage）；
 *   ② 退出时清掉设备级标记：隐私同意、发码冷却（含手机号）、本 uid 的切换/跳过标记；
 *   ③ **不再**删 `sxm-remember-login`（用户明确设过的「不记住」被一次退出重置回 true 是错的）；
 *   ④ 退出**不**清业务数据（那是「删除业务数据」的语义，不是「退出登录」）。
 *
 * 做法：esbuild 编译真实 `cloudAuth.ts`（TARO_ENV=h5），在 Node 里塞一个假 window/storage，
 * 分别让 SDK「创建即抛」和「signOut 抛错」，断言本地键照样被清。
 * 页面侧（mine）用源码形状断言 —— 它依赖 Taro.showModal，Node 里跑不了。
 *
 * 用法: node .tools/verify-logout-cleanup.mjs [--json]
 * 退出码：0 = 全通过 / 1 = 失败 / 2 = harness 出错
 */
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');
const rows = [];
const ok = (name, cond, detail = '') => rows.push({ name, ok: !!cond, detail });

const keysSrc = fs.readFileSync(path.join(ROOT, 'src/services/cloudKeys.ts'), 'utf8');
const pub = /CLOUD_PUBLISHABLE_KEY = '([^']+)'/.exec(keysSrc);
if (!pub) {
  console.error('[FAIL] 读不到 CLOUD_PUBLISHABLE_KEY');
  process.exit(2);
}
const SESSION_KEY = `workbuddy-cloud.session.${pub[1]}`;

/** 最小 Storage 实现（localStorage / sessionStorage 各一份） */
class MemStorage {
  constructor() { this.map = new Map(); }
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null; }
  setItem(k, v) { this.map.set(String(k), String(v)); }
  removeItem(k) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

const local = new MemStorage();
const session = new MemStorage();
globalThis.window = { localStorage: local, sessionStorage: session };
globalThis.BroadcastChannel = undefined; // 走 storage 事件兜底分支

const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/cloudAuth.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'neutral',
  target: 'node18',
  define: { 'process.env.TARO_ENV': JSON.stringify('h5') },
  write: false,
  minify: false,
  treeShaking: false
}).catch((e) => {
  console.error('[FAIL] esbuild 编译失败：', e && e.message ? e.message : e);
  process.exit(2);
});

function loadModule() {
  const code = built.outputFiles[0].text;
  const mod = { exports: {} };
  const requireStub = (id) => { throw new Error(`cloudAuth 不该有外部依赖：${id}`); };
  new Function('module', 'exports', 'require', 'window', code)(mod, mod.exports, requireStub, globalThis.window);
  return mod.exports;
}

const api = loadModule();
if (typeof api.signOut !== 'function') {
  console.error('[FAIL] 编译产物里没有 signOut');
  process.exit(2);
}

const seed = () => {
  local.setItem(SESSION_KEY, JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600e3 }));
  local.setItem('sxm-ephemeral-session', JSON.stringify({ uid: 'u1', at: Date.now() }));
  session.setItem('sxm-ephemeral-tab', '1');
};

/* ── 场景 A：SDK 创建即抛 ── */
seed();
globalThis.window.WorkBuddyCloud = {
  createWorkBuddyCloud: () => { throw new Error('sdk half-loaded'); }
};
let aErr = null;
try {
  await api.signOut();
} catch (e) {
  aErr = e;
}
ok('A1 SDK 创建即抛时 signOut 不 reject', aErr === null, aErr ? String(aErr.message) : '');
ok('A2 SDK 创建即抛时本地会话键仍被删除', local.getItem(SESSION_KEY) === null, String(local.getItem(SESSION_KEY)));
ok('A3 临时会话记录被清除（sxm-ephemeral-session / 本标签标记）',
  local.getItem('sxm-ephemeral-session') === null && session.getItem('sxm-ephemeral-tab') === null);

/* ── 场景 B：SDK 可用但 signOut 抛错 ── */
seed();
globalThis.window.WorkBuddyCloud = {
  createWorkBuddyCloud: () => ({
    auth: {
      signOut: () => { throw new Error('network down'); },
      getSession: () => Promise.resolve({ data: null, error: null }),
      onAuthStateChange: () => () => {}
    },
    database: { from: () => ({}), rpc: () => Promise.resolve({ data: null, error: null }) }
  })
};
let bErr = null;
try {
  await api.signOut();
} catch (e) {
  bErr = e;
}
ok('B1 服务端 signOut 抛错时调用方不 reject', bErr === null, bErr ? String(bErr.message) : '');
ok('B2 服务端 signOut 抛错时本地会话键仍被删除', local.getItem(SESSION_KEY) === null, String(local.getItem(SESSION_KEY)));

/* ── 场景 C：SDK 完全不存在 ──（不能真等 8s：用 getCloudClient 已缓存的反面 —— 换一个空全局再跑）
 * 这里只断言「无 SDK 也会清」的实现形状 + 已缓存的 client 分支；实际不可用路径由 A 覆盖。 */
const authSrc = fs.readFileSync(path.join(ROOT, 'src/services/cloudAuth.ts'), 'utf8');
ok('C1 signOut 的 getCloudClient 调用被 try 包住（创建抛错不阻断清理）',
  /let c: CloudClient \| null = null;[\s\S]{0,120}try\s*\{\s*c = await getCloudClient\(\);/.test(authSrc) ||
    /try\s*\{[\s\S]{0,200}getCloudClient\(\)/.test(authSrc));
// 2026-12-08 复审：要求「**先**删本地会话键，再调 SDK」——
// 反了的话，SDK 卡 8s（waitForSdk 上限）期间 token 还留在本地，与「退出即失效」相悖。
const soStart = authSrc.indexOf('export async function signOut');
const soEnd = authSrc.indexOf('export function onAuthStateChange', soStart);
const soBody = soStart >= 0 ? authSrc.slice(soStart, soEnd > soStart ? soEnd : soStart + 2400) : '';
ok('C2 signOut 先删本地会话键，再调 SDK（不能反过来）',
  soBody.indexOf('clearPersistedSession()') >= 0 &&
    soBody.indexOf('clearPersistedSession()') < soBody.indexOf('getCloudClient()'));
ok('C3 SDK 阶段有限时兜底（2.5s），不会让界面卡在 waitForSdk 的 8s',
  /setTimeout\(resolve,\s*2500\)/.test(soBody));

/* ── 页面侧：退出登录的清理清单 ── */
const mine = fs.readFileSync(path.join(ROOT, 'src/pages/mine/index.tsx'), 'utf8');
const signOutBody = (() => {
  const i = mine.indexOf('const handleSignOut = () =>');
  if (i < 0) return '';
  // 花括号配对
  const start = mine.indexOf('{', i);
  let depth = 0;
  for (let p = start; p < mine.length; p += 1) {
    if (mine[p] === '{') depth += 1;
    else if (mine[p] === '}') {
      depth -= 1;
      if (depth === 0) return mine.slice(start, p + 1);
    }
  }
  return '';
})();
ok('D0 能取到 handleSignOut 函数体', signOutBody.length > 0);
ok('D1 退出时调用 clearDeviceLoginMarks(uid)', /clearDeviceLoginMarks\(uid\)/.test(signOutBody));
ok('D2 退出时按 uid 取证（signOut 之后会话就没了）', /const uid = \(await getSession\(\)/.test(signOutBody));
ok('D3 退出不再删 sxm-remember-login（用户偏好不该被一次退出改写）',
  !/removeStorageSync\('sxm-remember-login'\)/.test(signOutBody));
ok('D4 退出不清业务数据（没有 clearStorageSync）', !/clearStorageSync/.test(signOutBody));
const clearFn = (() => {
  const i = mine.indexOf('const clearDeviceLoginMarks = (uid: string) =>');
  if (i < 0) return '';
  const start = mine.indexOf('{', i);
  let depth = 0;
  for (let p = start; p < mine.length; p += 1) {
    if (mine[p] === '{') depth += 1;
    else if (mine[p] === '}') {
      depth -= 1;
      if (depth === 0) return mine.slice(start, p + 1);
    }
  }
  return '';
})();
ok('D5 清理清单含隐私同意 / 发码冷却 / 旧设备级残留',
  /sxm-privacy-consent/.test(clearFn) && /sxm-otp-cooldown/.test(clearFn) && /LEGACY_SWITCH_DONE_KEY/.test(clearFn));
ok('D6 清理清单按 uid 清切换/跳过标记', /switchDoneKey\(uid\)/.test(clearFn) && /switchDismissKey\(uid\)/.test(clearFn));

const failed = rows.filter((r) => !r.ok);
if (asJson) {
  console.log(JSON.stringify({ status: failed.length ? 'FAIL' : 'PASS', rows }, null, 2));
} else {
  console.log('\n退出登录本地清理（P2-11）');
  for (const r of rows) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`);
  console.log(`\n${failed.length ? `FAIL ${failed.length}` : 'ALL PASS'}（共 ${rows.length} 条）`);
}
process.exit(failed.length ? 1 : 0);
