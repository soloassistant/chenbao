/**
 * 验证「晨报课堂」是**本仓自有**的一份，而不是外部产品的跳转（2026-11-27）。
 *
 * 背景：学习页原先的「灵犀课堂」是跳到外部站点（要用它的账号、它的云环境、它的数据）。
 * 现在把它的代码复制进本仓（src/classroom/），去掉外部品牌，云环境改接晨报自己的
 * ⇒ 课堂用的是**晨报账号 + 晨报云环境的 LLM + 晨报账号空间的数据**。
 *
 * 这条门禁守的事实（不是实现写法）：
 *   ① 副本齐全，且里面**没有**「灵犀」字样（不许半个外部品牌漏在仓里）；
 *   ② 副本的云环境指向**晨报自己的** endpoint + key，且不再指向外部课堂环境；
 *   ③ 入口（学习页 / 题库页 / 答题页 / 模考结果页）**走本地副本**，不走外部域；
 *   ④ 课堂要用到的三张表**有 DDL 交付**（执行是平台侧的事，门禁只管"脚本已交付"）。
 *
 * 运行：node .tools/verify-classroom-copy.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(REPO, rel));

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail });

/* ---- A. 副本存在且完整 ---- */
const FILES = [
  'src/classroom/index.html',
  'src/classroom/css/style.css',
  'src/classroom/js/app.js',
  'src/classroom/assets/teacher-avatar.jpg',
  'src/classroom/assets/teacher-thumb.jpg'
];
for (const f of FILES) {
  t(`副本文件在位：${f}`, exists(f), f);
}

/* ---- B. 去灵犀化：中文与 ASCII 标识符都不能残留 ---- */
for (const f of ['src/classroom/index.html', 'src/classroom/js/app.js', 'src/classroom/css/style.css']) {
  if (!exists(f)) continue;
  const n = (read(f).match(/灵犀/g) || []).length;
  t(`副本里没有「灵犀」字样：${f}`, n === 0, `${n} 处`);
  // ⚠️ 上一轮只查了中文，漏了 ASCII 标识符：它自己的 localStorage 键
  //    （lingxi_courses_v1 / lingxi_consent_v1 / lingxi_model_v1 …）与下载文件名
  //    ⇒ 那些键在外部产品域名下是它自己的数据；留着就等于"抄进来还挂着它的痕迹"。
  const a = (read(f).match(/lingxi/gi) || []).length;
  t(`副本里没有 ASCII「lingxi」标识符：${f}`, a === 0, `${a} 处`);
}
// 晨报自己的源码也不该再挂着外部产品的键名/类名
{
  const stack = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx|scss|js|html)$/.test(e.name)) stack.push(p);
    }
  })(path.join(REPO, 'src'));
  let hits = 0;
  for (const f of stack) {
    const s = fs.readFileSync(f, 'utf8');
    if (/lingxi/i.test(s)) { hits += 1; t(`源码里没有 lingxi 标识符：${path.relative(REPO, f)}`, false, ''); }
  }
  t('晨报源码里没有 lingxi 标识符（i18n 键名 / CSS 类名都已改口径）', hits === 0, `${hits} 个文件`);
}
// 外部课堂环境的域名也不许留在副本里
const classroomJs = exists('src/classroom/js/app.js') ? read('src/classroom/js/app.js') : '';
t('副本不再指向外部课堂云环境（ai-tutor-live）', !classroomJs.includes('ai-tutor-live'), '');
t('副本指向晨报自己的云环境（endpoint + publishableKey）',
  classroomJs.includes('48f86dcd48e3462dbe897b5fce534551.app.workbuddy.host') &&
  classroomJs.includes('wbpk_nT3qDLBM2NVl5IdCtfJOex_V995lF7ChHLBFND6zV3jJqBl4mRYQ3pY'), '');

/* ---- C. 入口走本地副本，不走外部域 ---- */
const partners = read('src/config/partners.ts');
t('配置里没有外部课堂地址常量（LINGXI_URL 已移除）', !/LINGXI_URL\s*=/.test(partners), '');
t('配置里有本地课堂子页路径（/classroom/index.html）', partners.includes("'/classroom/index.html'"), '');
t('小程序端没有耐久地址（诚实标不可用，不给失效链接）',
  /CLASSROOM_DURABLE_URL\s*=\s*''/.test(partners), '');
t('全仓源码不再引用外部课堂域名',
  !exists('src') || !fs.readdirSync(path.join(REPO, 'src'), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && /\.(ts|tsx)$/.test(d.name))
    .some((d) => {
      const f = path.join(REPO, 'src', d.parentPath ? path.join(d.parentPath, d.name) : d.name);
      try {
        const s = fs.readFileSync(f, 'utf8');
        return s.includes('bb6ae4d03fbd4b109cbbe6dbbc84502d.app.workbuddy.host') || s.includes('lingxi-class.app.workbuddy.host');
      } catch {
        return false;
      }
    }), '');

// 四个 CTA 都必须走同一个助手（openClassroom）⇒ 只有一处实现，改一处不会漏三处
const openClassroomSrc = read('src/utils/openClassroom.ts');
t('课堂入口有唯一实现（utils/openClassroom.ts）',
  openClassroomSrc.includes('export function openClassroom') && openClassroomSrc.includes('CLASSROOM_ENTRY_URL'), '');
for (const rel of [
  'src/components/LearnSources/index.tsx',
  'src/pages/questionBank/index.tsx',
  'src/pages/questionBankAnswer/index.tsx',
  'src/pages/mockExamResult/index.tsx'
]) {
  const s = read(rel);
  t(`入口走本地课堂：${rel}`, s.includes('openClassroom') && !s.includes('LINGXI_ENTRY_URL'), '');
}
t('小程序端有如实提示文案',
  read('src/store/language.ts').includes('partner.classroomUnsupported') &&
  read('src/store/language.en.ts').includes('partner.classroomUnsupported'), '');

/* ---- D. 构建期把副本带进 dist（copy-assets 的白名单，与省心买子页同一套机制） ---- */
const copyAssets = read('.tools/copy-assets.js');
t('copy-assets 里有课堂的白名单复制（src/classroom → dist/classroom）',
  copyAssets.includes("const CLASSROOM_SRC = path.resolve(root, 'src/classroom')") &&
  copyAssets.includes("'css/style.css'") &&
  copyAssets.includes("'js/app.js'") &&
  copyAssets.includes('copyClassroom();'), '');
t('课堂白名单里的文件都真实存在',
  ['index.html', 'css/style.css', 'js/app.js', 'assets/teacher-avatar.jpg', 'assets/teacher-thumb.jpg']
    .every((f) => exists(path.join('src/classroom', f))), '');

/* ---- E. 课堂所需的三张表有 DDL 交付（执行是平台侧的事） ---- */
const sqlPath = '.tools/sql/v11-classroom-tables.sql';
if (!exists(sqlPath)) {
  t('课堂三张表的 DDL 已交付', false, sqlPath);
} else {
  const sql = read(sqlPath);
  for (const table of ['student_profiles', 'student_sessions', 'student_facts']) {
    t(`DDL 含表 ${table}`, sql.includes(`public.${table}`), table);
  }
  t('DDL 开了 RLS（与本仓 user_kv 同口径）', sql.includes('ENABLE ROW LEVEL SECURITY'), '');
  t('DDL 标注了「待平台执行」', sql.includes('待平台执行'), '');
}

/* ---- F. 别让「忽略规则」把正本静默吞掉 ----
   上一轮踩过：.gitignore 里加的 `classroom/`（**没锚定根目录**）会同时匹配
   `src/classroom/` ⇒ 副本里新增的**未跟踪**文件会被 git 静默忽略（提交时才发现"没进去"）。
   ⇒ 断言：忽略规则必须是 `/classroom/`（只管根目录那个陈旧副本）。 */
const gitignore = read('.gitignore');
const bareRule = gitignore.split('\n').some((l) => l.trim() === 'classroom/');
t('忽略规则锚定到根目录（/classroom/），不会误伤 src/classroom/ 的新文件', !bareRule, '');
t('根目录那个陈旧副本仍被忽略', /^\/classroom\/$/m.test(gitignore), '');

/* ---- G. 外壳：返回晨报 / 不留外部 CDN / 不用外部产品配色（2026-12-10） ----
   这一组守的是「课堂像晨报的一部分」这条**用户可见事实**：
   ① 进去之后有路回晨报（不能只能靠浏览器后退）；
   ② 页面不再从外部 CDN 拉脚本（CSP 的 script-src 才能收回 'self'）；
   ③ 配色是晨报的暖纸底 + 深橙，不再保留外部产品的靛紫/冷蓝白。 */
const classroomHtml = read('src/classroom/index.html');
const classroomCss = read('src/classroom/css/style.css');
t('课堂有明确的「返回晨报」入口（不只能靠浏览器后退）',
  classroomHtml.includes('id="btn-back-chenbao"') &&
  classroomHtml.includes('../index.html#/pages/learn/index'), '');
t('课堂不再加载外部 CDN 脚本', !/https?:\/\/cdn\.jsdelivr\.net/.test(classroomHtml), '');
t('CSP 不再放行外部课堂域名（ai-tutor-live）', !classroomHtml.includes('ai-tutor-live'), '');
t('pptxgenjs 已本地化到副本（vendor/pptxgen.bundle.js）且页面引用它',
  exists('src/classroom/vendor/pptxgen.bundle.js') &&
  classroomHtml.includes('src="vendor/pptxgen.bundle.js"'), '');
t('pptxgenjs 已进 copy-assets 白名单（否则构建后 404）',
  copyAssets.includes("'vendor/pptxgen.bundle.js'"), '');
t('课堂外壳用晨报暖色底（--bg: #faf6f0）', /--bg:\s*#faf6f0/i.test(classroomCss), '');
t('课堂 CSS 不再保留外部产品的品牌紫',
  !/#6366F1|#5B5CE6|#8B5CF6|#4F46E5/i.test(classroomCss), '');
t('课堂 CSS 不再保留外部产品的冷蓝白底',
  !/#F6F7FB|#FBFBFE|#F0F1F8/i.test(classroomCss), '');
t('课堂用 24px / 1.5 描边的线稿图标基类',
  /\.ico\s*\{[^}]*stroke-width:\s*1\.5/s.test(classroomCss), '');

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
