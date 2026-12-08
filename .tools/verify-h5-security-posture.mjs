#!/usr/bin/env node
/**
 * verify-h5-security-posture.mjs —— H5 安全姿态（P2-4 / P2-5 / P2-12，2026-12-08）
 *
 * 这条门禁只守**本仓库能改的那一半**，并且把「改不了的那一半」也登记成断言，
 * 防止以后有人把「平台架构」当成「已经解决」：
 *
 *   P2-4 凭据存放：
 *     · 产物 index.html 不得加载任何**第三方**脚本（只允许同源 js/* 与 ./assets/wb-sdk.js）；
 *     · 必须有 CSP meta，且 script-src 不得放通配/外部站点（turing 验证码域名是唯一例外）；
 *     · object-src 'none' + base-uri 'self'（防插件与 <base> 劫持）；
 *     · 源码不得出现 dangerouslySetInnerHTML / eval( 这类注入面；
 *     · **诚实项**：CSP 必须保留 'unsafe-inline'（Taro 行内启动脚本删不掉）——
 *       所以 token 在 localStorage 的架构性风险仍在，报告里必须写「未改，属平台架构」。
 *
 *   P2-5 发码限流：
 *     · 验证码配置位存在、当前为空（启用需要 AppID，平台未提供）；
 *     · 登录页的发码冷却必须**落本地**（刷新不清零），且 429 有指数退避；
 *     · 服务端配额不在本仓库 —— 这条也写成断言（cloudAuth 只映射 429，没有服务端实现）。
 *
 *   P2-12 换绑/解绑：
 *     · 账号页必须有「不可自助解绑」的可见说明；
 *     · 隐私政策不得再写「至解绑」（由 verify:legal 的 B5b 兜底，这里只查 UI）。
 *
 * 用法: node .tools/verify-h5-security-posture.mjs [--json]
 * 退出码: 0 = 全通过；1 = 失败；2 = 环境缺失（dist 未构建）
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const asJson = process.argv.includes('--json');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const rows = [];
const ok = (name, cond, detail = '') => rows.push({ name, ok: !!cond, detail });
const need = (cond, msg) => {
  if (!cond) {
    console.log(`  SKIP ${msg}`);
    process.exit(2);
  }
};

const distHtmlPath = path.join(ROOT, 'dist', 'index.html');
need(fs.existsSync(distHtmlPath), 'dist/index.html 不存在，先构建 H5（本门禁查的是产物，不是源码）');
const html = fs.readFileSync(distHtmlPath, 'utf8');
const src = {
  login: read('src/pages/login/index.tsx'),
  mine: read('src/pages/mine/index.tsx'),
  captcha: read('src/utils/captcha.ts'),
  auth: read('src/services/cloudAuth.ts'),
  html: read('src/index.html'),
  lang: read('src/store/language.ts') + read('src/store/language.en.ts'),
  privacy: read('docs/legal/02-隐私政策.md')
};

/* ── P2-4：第三方脚本 ── */
const scriptTags = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)].map((m) => m[1]);
const thirdParty = scriptTags.filter((s) => /^(https?:)?\/\//i.test(s) && !s.startsWith('//127.0.0.1'));
ok(
  'P2-4 产物只加载同源脚本（无第三方 <script src>）',
  thirdParty.length === 0,
  thirdParty.join(', ') || `scripts=${scriptTags.join(', ') || '(none)'}`
);
ok(
  'P2-4 SDK 仍走本地托管（./assets/wb-sdk.js）',
  scriptTags.some((s) => /(^|\/)assets\/wb-sdk\.js$/.test(s)),
  scriptTags.join(', ')
);

/* ── P2-4：CSP ── */
// 产物里的属性顺序会被 html-webpack-plugin 重排（实测 content 在前、http-equiv 在后），
// 因此先定位含 CSP 的 <meta ...> 整段，再从中取 content。
const metaTags = [...html.matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
const cspTag = metaTags.find((t) => /http-equiv=["']Content-Security-Policy["']/i.test(t));
// ⚠️ CSP 内容里本身就有单引号（'self' / 'unsafe-inline'），不能用一个「排除两种引号」的字符类，
//    否则会在第一个 ' 处截断（实测：截成 "default-src " ⇒ 后面三条断言全假红）。
const cspMatch = cspTag
  ? (/\bcontent\s*=\s*"([^"]*)"/i.exec(cspTag) || /\bcontent\s*=\s*'([^']*)'/i.exec(cspTag))
  : null;
ok('P2-4 产物带 CSP meta', !!cspMatch, cspTag || '');
if (cspMatch) {
  const csp = cspMatch[1];
  const scriptSrc = (/script-src([^;]*)/.exec(csp) || [])[1] || '';
  ok("P2-4 CSP script-src 不含通配/外域（只允许 'self' 与验证码域）", !/\*|https?:\/\/(?!turing\.captcha\.qcloud\.com)/.test(scriptSrc), scriptSrc.trim());
  ok("P2-4 CSP 有 object-src 'none'", /object-src 'none'/.test(csp));
  ok("P2-4 CSP 有 base-uri 'self'", /base-uri 'self'/.test(csp));
  // 诚实项：必须承认 'unsafe-inline' 仍在（否则说明有人把行内脚本搬走了 —— 那是好事，但也该改注释）
  ok("P2-4 CSP 仍含 'unsafe-inline'（Taro 行内启动脚本，报告里必须写明这是部分缓解）", /'unsafe-inline'/.test(scriptSrc), scriptSrc.trim());
}

/* 源模板与产物必须用**同一份** CSP：只改产物或只改源都会让下一次构建把防线悄悄退回去。
   （变异测试 mutations-h5-security.mjs 就靠这条抓住「删掉 object-src / base-uri」） */
const srcMeta = [...src.html.matchAll(/<meta\b[\s\S]*?>/gi)].map((m) => m[0]).find((t) => /Content-Security-Policy/i.test(t));
const srcCsp = srcMeta ? (/\bcontent\s*=\s*"([^"]*)"/i.exec(srcMeta) || [])[1] : null;
ok(
  'P2-4 源模板（src/index.html）与产物使用同一份 CSP',
  !!srcCsp && !!cspMatch && srcCsp === cspMatch[1],
  `src=${srcCsp ? srcCsp.slice(0, 60) + '…' : '(无)'}`
);

/* ── P2-4：注入面 ── */
/** 去掉注释再匹配：a11y.ts / intelGroups.ts 里都有「不使用 dangerouslySetInnerHTML」的说明文字，
 *  直接 grep 会把这两条注释当成真实调用（实测假红 2 条）。 */
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
const tsFiles = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (/\.(ts|tsx)$/.test(e.name)) tsFiles.push(full);
  }
})(path.join(ROOT, 'src'));
const hits = [];
for (const f of tsFiles) {
  const t = stripComments(fs.readFileSync(f, 'utf8'));
  if (/dangerouslySetInnerHTML\s*[:=]\s*\{/.test(t)) hits.push(`${path.relative(ROOT, f)}: dangerouslySetInnerHTML`);
  if (/(?<![\w.$])eval\s*\(/.test(t)) hits.push(`${path.relative(ROOT, f)}: eval(`);
  if (/new\s+Function\s*\(/.test(t)) hits.push(`${path.relative(ROOT, f)}: new Function(`);
}
ok('P2-4 源码无 dangerouslySetInnerHTML / eval / new Function（注释除外）', hits.length === 0, hits.join('; '));

/* ── P2-5：验证码与冷却 ── */
ok(
  'P2-5 人机验证配置位存在且当前关闭（无 AppID）',
  /CAPTCHA_APPID\s*=\s*''/.test(src.captcha) && /export function captchaEnabled/.test(src.captcha),
  ''
);
ok(
  'P2-5 登录页发码前过人机验证闸门',
  /await ensureCaptchaPassed\(\)/.test(src.login),
  ''
);
ok(
  'P2-5 发码冷却落本地（刷新页面不清零；主表单与切换弹窗两条发送路径都检查/写入）',
  /OTP_COOLDOWN_KEY/.test(src.login) &&
    (src.login.match(/readOtpCooldown\(id\)/g) || []).length >= 2 &&
    (src.login.match(/writeOtpCooldown\(/g) || []).length >= 2,
  ''
);
ok(
  'P2-5 429 走指数退避（60s 起、封顶 15 分钟）',
  /function rateLimitBackoffMs/.test(src.login) && /OTP_MAX_MS = 15 \* 60_000/.test(src.login),
  ''
);
ok(
  'P2-5 服务端限流不在本仓库（cloudAuth 只做 429 映射，没有配额实现）—— 报告须写明需平台配置',
  /res\.status === 429 \? 'rate-limited'/.test(src.auth) && !/sendOtp[\s\S]{0,200}(rateLimitStore|quota|attempts)/.test(src.auth),
  ''
);

/* ── P2-12：换绑/解绑口径 ── */
ok(
  'P2-12 账号页有可见的「不可自助解绑」说明',
  /mine\.phoneBinding/.test(src.mine) && /mine\.phoneBindingHint/.test(src.mine) &&
    /不可自助解绑/.test(src.lang) && /No self-service unlink/.test(src.lang),
  ''
);
ok('P2-12 隐私政策不再承诺「至解绑」', !src.privacy.includes('至解绑'), '');

/* ── P2-8：完成页必须明说「账号本体没删」 ── */
ok(
  'P2-8 完成页有「账号本体不会被删除」的明确说明（中英）',
  /'mine\.closureAccountNote': '注意：账号本体（手机号\/邮箱及认证记录）不会被删除/.test(src.lang) &&
    /'mine\.closureAccountNote': 'Note: the account itself \(phone\/email and authentication records\) is NOT deleted/.test(src.lang),
  ''
);
ok(
  'P2-8 入口与标题改为「删除业务数据」，不再写「注销账号」',
  /'mine\.deleteAccount': '删除业务数据'/.test(src.lang) &&
    /'mine\.deleteTitle': '删除业务数据'/.test(src.lang) &&
    !/'mine\.deleteAccount': '注销账号'/.test(src.lang),
  ''
);

const failed = rows.filter((r) => !r.ok);
if (asJson) {
  console.log(JSON.stringify({ status: failed.length ? 'FAIL' : 'PASS', rows }, null, 2));
} else {
  console.log('\nH5 安全姿态（P2-4 / P2-5 / P2-12）');
  for (const r of rows) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`);
  console.log(`\n${failed.length ? `FAIL ${failed.length}` : 'ALL PASS'}（共 ${rows.length} 条）`);
}
process.exit(failed.length ? 1 : 0);
