/**
 * 门禁：H5 访客态数据面（2026-11-30）
 * ---------------------------------------------------------------------------
 * 要守住的两件事：
 *   ① 「明确未登录的访客」不得拿到**编造内容**（src/data 里的假热点/假聊天兜底）；
 *   ② 通用 mock 兜底只允许「读本机真实数据」的那几个 action ——
 *      其余 src/data/<name>.ts 里是假订单/假 openid/假档案/假注销成功。
 *
 * 判据分两类：
 *   - **行为级**：esbuild 编译 src/utils/visitorGuard.ts 后真调用（纯函数，无网络）；
 *   - **接线级**：读 src/services/cloud.ts 源码，确认三处降级点真的接上了守卫。
 *
 * 写这扇门的原因：H5 的 mock 降级与登录态**无关**（RPC_ALLOWLIST 为空 ⇒
 * 所有调用都走 mock），所以「未登录不该拿到假内容」这件事**没有任何门禁在看**。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require_ = createRequire(import.meta.url)
let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS ${name}`)
  } else {
    fail++
    console.log(`  FAIL ${name}${extra ? '  —— ' + extra : ''}`)
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

/* ── 行为级：编译并真跑 visitorGuard ───────────────────────────────────── */
const guardSrc = read('src/utils/visitorGuard.ts')
const guard = await (async () => {
  const esbuild = require_('esbuild')
  const r = await esbuild.build({
    stdin: { contents: guardSrc, loader: 'ts', resolveDir: ROOT, sourcefile: 'visitorGuard.ts' },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    logLevel: 'silent',
  })
  const code = r.outputFiles[0].text
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', code)(mod, mod.exports, require_)
  return mod.exports
})()

console.log('\n── 行为级：访客判定 ──')
ok('A1 明确未登录（SDK 就绪 + 无会话）⇒ 访客态',
  guard.isVisitorState({ ready: true, hasSession: false }) === true)
ok('A2 已登录 ⇒ 不是访客态',
  guard.isVisitorState({ ready: true, hasSession: true }) === false)
ok('A3 后端不可达 / SDK 未就绪 ⇒ **不**判为访客（离线仍可用）',
  guard.isVisitorState({ ready: false, hasSession: false }) === false)
ok('A4 判定对多余字段免疫（只认 ready/hasSession）',
  guard.isVisitorState({ ready: true, hasSession: false, extra: 1 }) === true &&
  guard.isVisitorState({ ready: true, hasSession: 'yes' }) === false)

console.log('\n── 行为级：mock 兜底白名单 ──')
const REAL_LOCAL = ['getLibrary', 'shopping', 'confirmItem', 'getUsage']
ok('A5 读本机真实数据的 4 个 action 允许 mock 兜底',
  REAL_LOCAL.every((n) => guard.mockFallbackAllowed(n, REAL_LOCAL) === true))
ok('A6 4 枚地雷（假订单/假 openid/假档案/假注销）不再允许 mock 兜底',
  ['createOrder', 'updateSettings', 'login', 'deleteAccount']
    .every((n) => guard.mockFallbackAllowed(n, REAL_LOCAL) === false))
ok('A7 白名单为空 ⇒ 任何 action 都不放行',
  guard.mockFallbackAllowed('getLibrary', []) === false)
ok('A8 错误码常量可被 UI 区分',
  guard.MOCK_FALLBACK_DENIED === 'mock-not-allowed' &&
  guard.VISITOR_DATA_DENIED === 'visitor-data-denied' &&
  String(guard.mockFallbackDeniedError('x')).indexOf('mock-not-allowed') >= 0 &&
  String(guard.visitorDataDeniedError('x')).indexOf('visitor-data-denied') >= 0)

/* ── 接线级：cloud.ts 三处降级点 ─────────────────────────────────────── */
console.log('\n── 接线级：cloud.ts 的降级点 ──')
const cloudSrc = read('src/services/cloud.ts')

ok('A9 cloud.ts 用到访客守卫（isVisitorState）',
  cloudSrc.includes('isVisitorState'))
ok('A10 cloud.ts 用到 mock 白名单判定（mockFallbackAllowed）',
  cloudSrc.includes('mockFallbackAllowed'))
ok('A11 mock 兜底被拒时抛的是白名单拒绝错误（不是动态 import 假模块）',
  cloudSrc.includes('mockFallbackDeniedError'))
ok('A12 访客态请求被拒时抛的是访客拒绝错误',
  cloudSrc.includes('visitorDataDeniedError'))
ok('A13 通用兜底不再无脑 import `../data/${name}`（白名单后才 import）',
  /mockFallbackAllowed\([^)]*\)[\s\S]{0,400}import\(`\.\.\/data\/\$\{name\}`\)/.test(cloudSrc),
  '白名单判定必须出现在动态 import 之前')
ok('A14 热点降级路径有访客拦截（不再给 5 条写死假新闻）',
  /getHotspot[\s\S]{0,1600}isVisitor\(/.test(cloudSrc))
ok('A15 chat 降级路径有访客拦截（不再给写死的热点回复）',
  /name === 'chat'[\s\S]{0,300}isVisitor\(/.test(cloudSrc))
ok('A16 extract 的 mock 兜底**保留**（它已是诚实失败：空产出 + note）',
  !/name === 'extract'[\s\S]{0,300}isVisitor\(/.test(cloudSrc),
  'extract 不该被访客拦截')
const visitorHelper = (() => {
  const i = cloudSrc.indexOf('async function isVisitor()')
  return i >= 0 ? cloudSrc.slice(i, i + 900) : ''
})()
ok('A17 守卫只在 H5 生效（显式判 TARO_ENV 与 h5，不用 !isWeapp）',
  /process\.env\.TARO_ENV\s*!==\s*'h5'/.test(visitorHelper) && !visitorHelper.includes('isWeapp'),
  'isWeapp 判的是 weapp；alipay/tt/swan 也走 !isWeapp 分支')
ok('A18 cloudAuth 用动态 import（不打进所有端的首屏包体）',
  /await import\('\.\/cloudAuth'\)/.test(cloudSrc))
ok('A19 访客判定区分「后端不可达」（isCloudReady）',
  cloudSrc.includes('isCloudReady'))

/* ── 防回归：不得把「演示数据」语义与访客态混用 ─────────────────────── */
ok('A20 访客拦截在 markDegraded 之前（访客态不登记演示数据横幅）',
  /visitorDataDeniedError\('getHotspot'\)[\s\S]{0,300}markDegraded\('getHotspot'\)/.test(cloudSrc),
  '访客态不是「云端不可用」，不登记演示数据横幅')
ok('A21 chat 的访客拦截也在 markDegraded 之前',
  /visitorDataDeniedError\('chat'\)[\s\S]{0,300}markDegraded\(name\)/.test(cloudSrc))

console.log(`\n_RESULT pass=${pass} fail=${fail} total=${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
