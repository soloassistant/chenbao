// 文档门禁：检查 AGENTS.md / MEMORY.md 里写的事**在仓库里还成立**。
//
// 为什么需要它（这不是假想问题，是 2026-10-24 一次实测）：
//   两份文档里有 7 处与仓库现状不符，其中 3 处是**两份文档互相矛盾**：
//     · AGENTS 写项目根 `D:\Agent`，MEMORY 写 `D:/Agent/晨报`（后者才对）
//     · MEMORY 写「H5 线上 = GitHub Pages」，AGENTS 写「gh-pages 云端全废、不是产品入口」
//     · MEMORY 写「H5 是 mock 数据」，而 H5 早已接 WorkBuddy 云库
//   还有：云函数写 24 个（实际 25）、变异写「10/10 CAUGHT」（实际 116 条）、
//   产物指纹 `app.a8cbdfbb.js / 1,864,973 B`（早就换成别的名字）、
//   `.tools` 写「新增需 git add -f」（实际白名单已放行）。
//
// 腐烂是必然的 —— 文档是手写的，仓库是自动变化的。所以只有门禁能防：
//   A 组 引用真实性：文档提到的每个脚本 / npm script 必须现查真在
//   B 组 已知错误口径回归：踩过的错话不许再出现（每条对应一次真实事故）
//   C 组 数量一致性：文档若写了"N 个函数"，必须等于 `ls cloudfunctions/*/` 的实际数
//
// 断言规约同其它 harness：失败分支返回原因字符串，成功严格判 ok === true。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`); }
};

const DOCS = ['AGENTS.md', 'MEMORY.md', 'README.md', 'PRD.md'].filter((f) => fs.existsSync(path.join(ROOT, f)));
const text = Object.fromEntries(DOCS.map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]));
const all = DOCS.map((f) => text[f]).join('\n');

// 产物目录 / 临时目录 / 依赖：不在「必须存在」的范围（构建后才有，或随时被清）
const SKIP_PREFIX = /^(dist\/|dist-|node_modules\/|\.tmp-|\.workbuddy\/|归档\/)|^<|^\.\.\.$/;

/** 展开 `a/*.mjs` 这类通配，返回命中的真实文件（用于判断"至少有一个"）。 */
function globExist(rel) {
  if (!rel.includes('*')) return fs.existsSync(path.join(ROOT, rel));
  const dir = path.dirname(rel);
  const base = path.basename(rel);
  const re = new RegExp('^' + base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$');
  if (!fs.existsSync(path.join(ROOT, dir))) return false;
  return fs.readdirSync(path.join(ROOT, dir)).some((f) => re.test(f));
}

console.log('\n── A. 文档里提到的文件 / 命令必须真的存在 ──');

// A1：只看**带明确根前缀的完整相对路径**。
//     ⚠️ 第一版判据写宽了：把裸文件名（`app.scss`）、举例（`js/app.X.js`）、
//     反例（`deploy-gh-pages.ps1` 文档里明说"从来不存在"）、产物（`api/hotspot.json`）
//     全当成"必须存在"→ 一次误报 16 条。判据宽 = 噪声多 = 没人看的门禁。
const pathTokens = new Set();
// 本地专用文件：AGENTS.md 里写明「**.tools/COORDINATION.md 是本地文件、已被 .gitignore 忽略**」。
// 门禁不能要求它在干净 clone / CI 里存在 —— 那会把「文档说了实话」判成文档腐烂。
// 白名单只登记这一类**文档自己声明过不入库**的文件，不放宽其余任何路径。
const LOCAL_ONLY_PATHS = new Set(['.tools/COORDINATION.md']);
for (const m of all.matchAll(/`([^`\n]+)`/g)) {
  const first = m[1].trim().split(/\s+/)[0].replace(/[,;:)]+$/, '');
  if (!/^(\.tools|\.github|docs|src|cloudfunctions|config)\/[\w./-]+\.(js|mjs|cjs|ts|tsx|json|md|scss|yml|yaml)$/.test(first)) continue;
  if (/[X*]/.test(path.basename(first))) continue;   // 占位/通配示例
  pathTokens.add(first);
}
const missingPaths = [...pathTokens].filter((p) => !LOCAL_ONLY_PATHS.has(p) && !globExist(p));
ok(
  missingPaths.length === 0,
  `A1 文档引用的仓库路径全部存在（检查 ${pathTokens.size} 个带根前缀的完整路径，其中 ${
    [...pathTokens].filter((p) => LOCAL_ONLY_PATHS.has(p)).length
  } 个是文档声明为本地专用的）`,
  missingPaths.join(', ')
);

// A2：`npm run xxx` 必须在 package.json
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const scripts = pkg.scripts || {};
const npmRefs = new Set([...all.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]));
const missingScripts = [...npmRefs].filter((s) => !scripts[s]);
ok(
  missingScripts.length === 0,
  `A2 文档提到的 npm script 全部存在（检查 ${npmRefs.size} 个）`,
  missingScripts.join(', ')
);

// A3：`node .tools/xxx` 直接调用的脚本
const nodeRefs = new Set([...all.matchAll(/node (\.tools\/[\w.-]+\.(?:js|mjs|cjs))/g)].map((m) => m[1]));
const missingNode = [...nodeRefs].filter((p) => !fs.existsSync(path.join(ROOT, p)));
ok(missingNode.length === 0, `A3 文档里 node 直调的脚本全部存在（检查 ${nodeRefs.size} 个）`, missingNode.join(', '));

console.log('\n── B. 已知错误口径不许回归（每条对应一次真实事故）──');

// B1：项目根必须**等于**实际仓库根。
//     ⚠️ 原写法是反向禁词（"不许出现裸 `D:\Agent`"）—— 那既挡不住别的写法，也测不出漏。
//     改成正向断言：把文档里声明的值取出来，和实际仓库根比。
//     ⚠️ 实际根的取法**不能用 `git rev-parse`**：本机 git 不在 PATH 上时 execFileSync 抛
//     ENOENT 被 catch 吞掉 → realRoot 为空 → 整条断言被 `if (realRoot)` 静默跳过 ——
//     mutations-docs 的「项目根写回裸 D:/Agent」因此 NOT-CAUGHT（2026-10-25 实录，
//     CI 有 git 所以是绿的，本地永远空跑 = 环境相关假绿）。改为纯 fs 向上找 `.git`：
//     无外部进程、无 PATH 依赖，正常 checkout 下与 rev-parse --show-toplevel 等价。
let realRoot = '';
{
  let dir = ROOT;
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) { realRoot = dir; break; }
    const parent = path.dirname(dir);
    if (parent === dir) break;   // 到了盘符根还没找到：不是 git checkout
    dir = parent;
  }
}
const claimRoot = all.match(/项目根\*\*：`([^`]+)`/);
const claimedRoot = claimRoot ? claimRoot[1] : '';
const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
// B1：这条查的是「文档写的项目根是否还指向本仓库」，不是「机器路径字符串相等」。
//   ⚠️ 2026-10-29 修：原判据直接比绝对路径，于是**在任何 clone / CI 里必然红**
//      （checkout 目录是 `.../9-8`，文档写 `D:/Agent/晨报`）—— 常年红等于没人看。
//   现在分两种环境：
//     · 作者机器：声明路径存在 → 必须**就是**当前仓库根（严格，抓文档写错/仓库搬家）；
//     · clone/CI：声明路径本机不存在 → 断言它是绝对路径，且当前目录确实是同一项目
//       （有 src/app.scss，git remote 指向本仓），输出里写明是降级口径，不静默通过。
const claimIsAbsolute = /^([a-zA-Z]:[\\/]|\/)/.test(claimedRoot);
const claimExistsHere = claimRoot !== null && fs.existsSync(claimedRoot);
// 「当前目录确实是本项目」的判据：有 src/app.scss 且 package.json 是 morning-brief。
// 不用 git remote 认身份：本机 clone 的 origin 可能是本地路径（我实测过），CI 里才是 https。
const hasProjectTree =
  fs.existsSync(path.join(realRoot, 'src', 'app.scss')) &&
  fs.existsSync(path.join(realRoot, 'package.json')) &&
  /"name"\s*:\s*"morning-brief"/.test(fs.readFileSync(path.join(realRoot, 'package.json'), 'utf8'));
// 声明路径在本机存在时，它还必须是**本项目的另一个 checkout**（有 src/app.scss），
// 否则就是文档写到了别的目录 —— 这条在作者机器上仍然生效。
const b1ClaimIsCheckout = claimExistsHere && fs.existsSync(path.join(claimedRoot, 'src', 'app.scss'));
const b1SamePath = claimRoot !== null && norm(claimedRoot) === norm(realRoot);
// ⚠️ 2026-10-29 二次修：上一版 clone 口径写成「绝对路径 + 项目树」就放行，
//   于是变异「把项目根改回 D:/Agent」在 CI 里**活下来了**（本地因为路径存在才被抓）。
//   补一条跨环境都能判的条件：声明路径的最后一段必须是**产品名的一部分**
//   （产品名取 src/store/language.ts 的 app.title =「私人晨报助理」，晨报 ⊂ 它）。
//   这样 `D:/Agent`（Agent ⊄ 私人晨报助理）在 clone 里也一样会被抓住。
const appTitle = (() => {
  try {
    const src = fs.readFileSync(path.join(ROOT, 'src', 'store', 'language.ts'), 'utf8');
    return (src.match(/'app\.title':\s*'([^']+)'/) || [])[1] || '';
  } catch { return ''; }
})();
const claimBase = claimedRoot.split(/[\\/]/).filter(Boolean).pop() || '';
const claimNameMatchesProduct = !!appTitle && !!claimBase && appTitle.includes(claimBase);
const b1CloneMode = claimIsAbsolute && hasProjectTree && claimNameMatchesProduct;
const b1 = b1SamePath || b1ClaimIsCheckout || b1CloneMode;
ok(
  realRoot !== '' && claimRoot !== null && b1,
  'B1 文档声明的项目根指向本仓库（文档写 ' + claimedRoot + '，实际 ' + realRoot
    + (b1CloneMode ? '，clone/CI 口径：绝对路径 + 项目树识别通过' : '') + '）',
  realRoot === '' ? '找不到 .git（不是 git checkout？）—— 拒绝静默跳过'
    : claimRoot ? '' : '文档里找不到项目根声明'
);

// B2：不许再声称 H5 线上是 gh-pages（2026-10-23 已实测云端能力在 gh-pages 全废）
ok(
  !/H5 线上\s*=\s*GitHub Pages|H5 线上：https:\/\/soloassistant\.github\.io/.test(all),
  'B2 没有把 gh-pages 写成 H5 产品入口（它只是静态镜像）',
  'MEMORY.md 旧版曾这么写'
);

// B3：不许再说 H5 是 mock 数据
//     ⚠️ 必须排除**解释性引用**：修完这条时我在文档里写了「旧版写"H5 是 mock 数据"，已过期」，
//     第一版判据直接匹配到这句自己 → 把自己判死。这与「用 includes('navigateTo') 判"不再用
//     navigateTo"会被自己的注释误杀」是同一类错。判据要带上否定语境。
const NEGATED_BEFORE = /旧版|已过期|曾这么写|曾写|原来|历史|不要写|别写/;
function saysWrong(text, phrase) {
  for (const m of text.matchAll(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (!NEGATED_BEFORE.test(before)) return true;
  }
  return false;
}
ok(
  !saysWrong(all, 'H5 是 mock 数据'),
  'B3 没有声称「H5 是 mock 数据」（H5 已接 WorkBuddy 云库；解释性引用已排除）',
  'MEMORY.md 旧版曾这么写'
);

// B4：产物指纹不许写死（bundle 名每次构建都变）
ok(
  !/app\.[0-9a-f]{8}\.js`（[\d,]+ B/.test(all),
  'B4 没有把「bundle 名 + 字节数」写死进文档（必然腐烂，改成命令现查）',
  'AGENTS.md 旧版曾写 app.a8cbdfbb.js（1,864,973 B）'
);

// B5：`.tools` 新增脚本不需要 -f（白名单已放行）
ok(
  !/新增文件需 `git add -f`/.test(all),
  'B5 没有声称「.tools 新增文件需 git add -f」（白名单已放行，只有新建子目录才要补白名单）'
);

console.log('\n── C. 文档里的数字必须等于现查结果 ──');

const realFnCount = fs.readdirSync(path.join(ROOT, 'cloudfunctions'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).length;
// ⚠️ 2026-11-03：README 曾写「24 个云函数」而实际 26 个（门禁当时只扫 AGENTS/MEMORY，
//    于是只要 README 不进 DOCS 就永远发现不了）。现在 README 也纳入，且判据改成
//    全文档所有「N 个云函数」声明都必须等于现查值 —— 不再依赖某一种固定句式。
const fnClaims = [
  ...[...all.matchAll(/(\d+) 个云函数/g)].map((m) => Number(m[1])),
  ...[...all.matchAll(/云函数（(\d+) 个）/g)].map((m) => Number(m[1]))
];
ok(
  fnClaims.every((n) => n === realFnCount),
  `C1 文档若声明云函数个数，必须等于实际值（实际 ${realFnCount}）`,
  fnClaims.filter((n) => n !== realFnCount).map((n) => `文档写 ${n} 个`).join(', ')
);

// C1b：页面个数同理。此前 README 写「13 个」，实际 20 个。
const realPageCount = fs.readdirSync(path.join(ROOT, 'src', 'pages'), { withFileTypes: true })
  .filter((d) => d.isDirectory()).length;
// ⚠️ 不能用贪婪的 `[^\n]{0,20}`：它会把「20 个」里的 2 一起吃进去，捕获到 0（实测踩过）。
//    限定中间不能出现数字，捕获组才是真正的页面个数。
const pageClaims = [...all.matchAll(/页面[^\d\n]{0,20}(\d+) 个/g)].map((m) => Number(m[1]));
ok(
  pageClaims.every((n) => n === realPageCount),
  `C1b 文档若声明页面个数，必须等于实际值（实际 ${realPageCount}）`,
  pageClaims.filter((n) => n !== realPageCount).map((n) => `文档写 ${n} 个`).join(', ')
);

// C1c：verify 脚本 / 变异文件的数量声明必须等于磁盘实际值。
// 2026-12-04：PRD 写「88 个 verify / 58 个变异」而实际 101 / 92，门禁没扫 PRD ⇒ 长期假绿。
const realVerifyFiles = fs.readdirSync(path.join(ROOT, '.tools')).filter((f) => /^verify-.*\.(mjs|js)$/.test(f)).length;
const realMutFiles = fs.readdirSync(path.join(ROOT, '.tools')).filter((f) => /^mutations-.*\.mjs$/.test(f)).length;
const verifyClaims = [...all.matchAll(/(\d+) 个 verify(?![a-z])/gi)].map((m) => Number(m[1]));
const mutClaims = [...all.matchAll(/(\d+) 个变异用例/g)].map((m) => Number(m[1]));
ok(
  verifyClaims.every((n) => n === realVerifyFiles),
  `C1c 文档若声明 verify 脚本个数，必须等于实际值（实际 ${realVerifyFiles}）`,
  verifyClaims.filter((n) => n !== realVerifyFiles).map((n) => `文档写 ${n} 个`).join(', ')
);
ok(
  mutClaims.every((n) => n === realMutFiles),
  `C1d 文档若声明变异用例文件个数，必须等于实际值（实际 ${realMutFiles}）`,
  mutClaims.filter((n) => n !== realMutFiles).map((n) => `文档写 ${n} 个`).join(', ')
);

// ⚠️ 这里原本写了 `mutClaim === null || true` —— 永远为真的断言就是假绿，删掉。
//     改成"变异资产必须存在且被 verify:mutation 收录"，这才是真判据。
const mutCmd = scripts['verify:mutation'] || '';
const mutFilesOnDisk = fs.readdirSync(path.join(ROOT, '.tools')).filter((f) => /^mutations-.*\.mjs$/.test(f));
// 2026-11-05：verify:mutation 可以是自动发现 runner（.tools/verify-mutation-all.mjs）。
// 这时不能拿「文件名字符串是否出现在那一行」判 —— 跑 runner 的 `--list` **实测**发现集合，
// 再和磁盘集合逐项比对（漏一个/多一个照样红）。
let c2ok = mutFilesOnDisk.length > 0;
let c2detail = '';
if (mutCmd.includes('verify-mutation-all.mjs')) {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [path.join(ROOT, '.tools', 'verify-mutation-all.mjs'), '--list'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  const disc = (r.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('.tools/'))
    .map((l) => l.replace('.tools/', ''));
  const missing = mutFilesOnDisk.filter((f) => !disc.includes(f));
  const extra = disc.filter((f) => !mutFilesOnDisk.includes(f));
  c2ok = r.status === 0 && missing.length === 0 && extra.length === 0 && mutFilesOnDisk.length === disc.length;
  c2detail = `runner 发现 ${disc.length} / 磁盘 ${mutFilesOnDisk.length}` +
    (missing.length ? `；漏 ${missing.join(', ')}` : '') +
    (extra.length ? `；多 ${extra.join(', ')}` : '');
} else {
  const mutNotWired = mutFilesOnDisk.filter((f) => !mutCmd.includes(f));
  c2ok = c2ok && mutNotWired.length === 0;
  c2detail = mutNotWired.join(', ');
}
ok(
  c2ok,
  `C2 变异资产存在且全部接进 verify:mutation（${realMutFiles} 个文件${mutCmd.includes('verify-mutation-all.mjs') ? '，自动发现实测' : ''}）`,
  c2detail
);

console.log('\n── D. 两份文档的硬事实不许互相矛盾 ──');
// D1：H5 数据链路（一问只能有一个答案）
// ⚠️ 2026-10-29 修：原判据只认「H5 走 WorkBuddy 云库」这一种字面写法，而 AGENTS.md 写的是
//   「H5 不走微信云开发，走 WorkBuddy 云库（3 张表）」→ 只靠 MEMORY.md 兜底，
//   而 MEMORY.md 被 gitignore，于是 clone / CI 里这条必然红（已实测 3 条红之一）。
//   改成认「走 WorkBuddy 云库」这个**事实句**，仍然要求至少一份现存文档写着它 ——
//   口径没放宽：两份都不写照样红。
const saysCloud =
  /走 WorkBuddy 云库|H5 的数据链路是真实的/.test(text['AGENTS.md'] || '') ||
  /走 WorkBuddy 云库/.test(text['MEMORY.md'] || '');
ok(saysCloud === true, 'D1 文档说明 H5 走 WorkBuddy 云库（真实云库，非 mock）');

// D2：§4 是 gh-pages 口径的单一事实来源，那段结论句不许被删（删了两份文档就都没答案了）
ok(
  /gh-pages 现在只适合当\*\*静态外壳 \+ 热点数据镜像\*\*，不是产品入口/.test(text['AGENTS.md'] || ''),
  'D2 AGENTS.md §4 仍保有「gh-pages 不是产品入口」的结论句（单一事实来源）'
);

/* B2（2026-11-21）：仓库改名后，.tools 里任何「可执行」的旧名都必须清掉。
 * ①②（deploy 自救地址 / verify-docs 死变量）都是同一类残留；只查注释不算，
 * 只盯两种会真发请求/真推仓库的写法。 */
  {
    const offenders = [];
    // ★ 2026-11-27 修：无环检测的递归 walk 会被 **Junction** 打死 ——
    //   本机 `.tools/DailyHotApi/node_modules/morning-brief` 是一个指向 `D:\Agent`
    //   的 junction ⇒ walk 进去 → 又是 .tools → 又进 junction ⇒ 无限递归 ⇒
    //   这条门禁在本机**永远跑不完**（verify-all 300s 超时，单跑 >600s 仍在跑）。
    //   两道防护：① lstat 见到符号链接/Junction 直接跳过（不进）；② 按 realpath 去重（防其它环）。
    //
    // ★ 2026-11-29 补：加**明确的剪枝**（实测依据见下）。
    //   实测（本机）：不剪枝时 walk 要进 24,262 个目录、整份读进 47,847 个
    //   .js/.mjs/.py/.cjs（共 416MB）—— 热缓存 50s、冷缓存 127s；
    //   而这条门禁的其余部分加起来不到 1s ⇒ **walk 就是这条门禁的全部耗时**。
    //   机器一忙（内存被占满、开始换页）就顶破 verify-all 的 300s 超时（退出码 -1）。
    //   剪枝依据（**判据强度不变**）：这条断言查的是「**本仓库自己写的脚本**里
    //   有没有写死旧仓库名」—— 第三方依赖（node_modules）、包管理器下载缓存
    //   （npm/yarn cache）、随包带进来的运行时与 CLI（node / vercel-cli）、
    //   构建缓存（.cache）**都不是仓库脚本**，它们写死什么都不归这条门禁管，
    //   扫它们只是白扫 416MB。
    //   ⚠️ 剪枝**只剪目录**：仓库自己写的脚本一个都不少扫 ——
    //   .tools 根下 316 个脚本（含 .tools/lib、.tools/stubs、.tools/fixtures、.tools/sql
    //   等全部子目录）仍然逐个读完 ⇒ 判据覆盖面不变，只是把 47,847 个文件缩到 316 个。
    const VENDOR_DIRS = new Set([
      'node_modules',     // 第三方依赖
      '.cache',           // 构建缓存（esbuild 等）
      'npm-cache-fresh',  // npm 下载缓存（_cacache 里是展开后的包）
      'yarn-cache',       // yarn 下载缓存
      'node',             // 随包带进来的 Node 运行时（node.exe / npm / corepack）
      'vercel-cli'        // 随包带进来的 vercel-cli（自带 node_modules）
    ]);
    const visited = new Set();
    let scannedFiles = 0;
    const walk = (dir) => {
      let real;
      try {
        real = fs.realpathSync(dir);
      } catch {
        return;
      }
      if (visited.has(real)) return;
      visited.add(real);
      let names = [];
      try {
        names = fs.readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        const full = path.join(dir, name);
        let st;
        try {
          st = fs.lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue; // Junction / 符号链接：不进（会成环）
        if (st.isDirectory()) {
          if (VENDOR_DIRS.has(name)) continue; // 第三方 / 缓存 / 随包运行时：不是仓库脚本
          walk(full);
          continue;
        }
        if (!/\.(mjs|js|py|cjs)$/.test(name)) continue;
        scannedFiles += 1;
        const src = fs.readFileSync(full, 'utf8');
        if (/REPO\s*=\s*["']9-8["']/.test(src) || /github\.io\/9-8/.test(src)) {
          offenders.push(path.relative(ROOT, full));
        }
      }
    };
    walk(path.join(ROOT, '.tools'));
    ok(offenders.length === 0, 'B4 .tools 里没有会真发请求的旧仓库名（9-8）', offenders.join(', '));
    // 剪枝的**自证**：扫描的文件数必须是「仓库脚本」的量级 —— 剪得太狠会把判据剪没了。
    ok(scannedFiles >= 100, 'B4 扫描覆盖了 .tools 下的仓库脚本（剪枝没有把判据剪没）', `实际扫描 ${scannedFiles} 个脚本文件`);
  }

/* B5（2026-11-21）：文档里的同步键数量必须等于代码实际值。
 * 漂移过两次（18 / 45 都写过），靠人眼对不齐，直接比数组长度。 */
{
  const claim = (text['AGENTS.md'] || '').match(/(\d+) 个 `SYNC_KEYS`/);
  const src = fs.readFileSync(path.join(ROOT, 'src/services/cloudSync.ts'), 'utf8');
  const start = src.indexOf('export const SYNC_KEYS = [');
  let depth = 0;
  let end = -1;
  for (let i = src.indexOf('[', start); i < src.length; i += 1) {
    if (src[i] === '[') depth += 1;
    else if (src[i] === ']') {
      depth -= 1;
      if (depth === 0) { end = i; break; }
    }
  }
  const keys = src
    .slice(src.indexOf('[', start) + 1, end)
    .split('\n')
    .map((line) => line.split('//')[0].trim())
    .filter((line) => /^'[^']+',?$/.test(line)).length;
  ok(
    claim !== null && Number(claim[1]) === keys,
    `B6 AGENTS.md 的 SYNC_KEYS 数量等于实际数组长度（实际 ${keys}）`,
    claim ? `文档写 ${claim[1]}` : '文档未声明'
  );
}

console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
