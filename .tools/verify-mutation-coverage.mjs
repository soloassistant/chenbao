// 门禁自身的「变异覆盖」审计。
//
// 为什么需要它：
//   2026-10-23/24 这两轮里，我写坏判据的次数比写坏代码的次数多 —— 四次同类错误
//   （indexOf 命中超串 / \b 在 - 前也成立 / '.x' 拼成 '../x' / 按整个文件判 openid）
//   全部发生在**我自己的检查器**里，而且当场都是"PASS"，是后来的变异测试才把它们揪出来。
//   结论：一条断言如果从来没有**变红过**，它等于没写。变异测试就是判据判别力的唯一证据。
//
// 所以这个门禁不检查产品，只检查「上面那 40 多个 verify 脚本，有哪些从没被变异碰过」。
//   · 被某个 mutations-*.mjs 的 cmd 指向 → COVERED
//   · 依赖 Chrome / dev server，变异框架无法离线驱动 → BROWSER（必须真实含浏览器依赖，否则算假豁免）
//   · 纯静态但暂时没配变异 → DEBT（登记在册，且**数量不许增长**）
//
// 新增一个 verify 脚本时：要么给它配一条变异，要么明确登记成 BROWSER/DEBT。漏登记就红。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// ⚠️ 不能用 new URL(import.meta.url).pathname：仓库路径含中文，得到的是 %E6%99%A8%E6%8A%A5
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = path.join(ROOT, '.tools');

let pass = 0, fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`); }
};

// ── 结构性豁免：需要浏览器/静态服务器，变异框架（只改源码 + 跑 node 脚本）无法驱动 ──
const BROWSER = new Map([
  ['verify-layout.mjs', 'cdp-probe 驱动真 Chrome 量布局'],
  ['verify-layout-pages.mjs', '同上，逐页量'],
  ['verify-visual-patrol.mjs', '起 http.server + CDP 抽色/截图'],
  ['verify-compress.mjs', '起本地静态服务 + cdp-probe 驱动真 Chrome 验 canvas 压缩（剪贴板/位图 API 变异框架驱动不了）'],
  ['verify-hotkeys-live.mjs', 'cdp-probe 驱动真 Chrome 在 dist 上 dispatch 合成 keydown（KeyboardEvent 在 Node 里造不出来）'],
  ['verify-site-live.mjs', 'cdp-probe 驱动真 Chrome 量计算样式（CSS 级联覆盖静态读源码看不出来）'],
  ['verify-inbox-extract.mjs', 'CDP 进内页做提取'],
  ['verify-search-back.mjs', 'CDP 测返回栈'],
  ['verify-ledger-briefing.mjs', 'CDP 渲染后断言'],
  ['verify-ledger-page.mjs', 'CDP 渲染后断言'],
  ['verify-ledger-category.mjs', 'CDP 真点击改名/换图标后断言落库'],
  ['verify-login-consent.mjs', 'CDP 走同意弹窗'],
  ['verify-remember-login.mjs', 'CDP 走登录开关'],
  // 2026-10-30 新增：发布后的**浏览器级**核验（`npm run publish:check`）。
  // 它断言的是「线上真浏览器里界面到底挂没挂上、骨架退没退」——
  // 这类事实**只有真浏览器能造出来**（Node 里没有 DOM、没有渲染、没有 elementFromPoint），
  // 变异框架改不动它依赖的浏览器行为 ⇒ 归浏览器类豁免，不是"承认缺口"。
  ['verify-publish-live.mjs', 'CDP 驱动真 Chrome 开线上入口，验 30s 内挂载 / 骨架退场 / 无横向溢出'],
  // 2026-10-30 新增：全路由渲染巡检（19 路由 × 3 档视口）。
  // ⚠️ 这里补的是一处**漏项**：同一扇门（浏览器门禁）要在**两张表**里各登记一次 ——
  //   `verify-all.mjs` 的 BROWSER 例外表（决定默认跑不跑）已经登记了它，
  //   `verify:parity` 的 CI_EXEMPT 也登记了它，
  //   但 `verify-mutation-coverage` 的这张 BROWSER 表**漏了** ⇒ B1 报「零变异且未登记」，
  //   于是全量门禁与 CI 一直红（2026-10-30 19:4x 实测 43/44，唯一红就是它）。
  //   判据本身是客观的：它用真 Chrome 渲染每个路由（Node 里没有渲染），变异框架驱动不了。
  ['verify-routes.mjs', '真 Chrome 渲染巡检 19 个路由 × 3 档视口（渲染/DOM 几何，Node 里造不出来）'],
  // 2026-11-10 新增：真实渲染对比度门禁（verify:contrast-render.mjs）。
  // 用 CDP 驱动真 Chrome 把页面渲染出来、量每个文字元素「计算样式 + alpha 合成背景」对比度；
  // 渲染后的计算样式与 DOM 几何只有真浏览器能造出来，变异框架改不动它依赖的浏览器行为 ⇒ 浏览器类豁免。
  ['verify-contrast-render.mjs', 'CDP 驱动真 Chrome 真实渲染后量每个文字元素对比度（渲染计算样式，Node 里造不出来）'],
  // 2026-11-24：输入框对齐巡检，同样靠真实渲染后的 DOM 几何（rect / 计算内边距），
  // Node 里造不出来 ⇒ 浏览器类豁免；变异场景在 verify-inputs 的 INPUT_MUTATION 自检里。
  ['verify-inputs.mjs', 'CDP 驱动真 Chrome 量输入框几何（rect/计算样式，Node 里造不出来）'],
  // 2026-11-25：文字重叠门禁 —— 需要真实布局（rect + overflow 裁剪），Node 里造不出来。
  ['verify-overlap.mjs', 'CDP 驱动真 Chrome 量文字可见矩形与两两重叠（渲染布局，Node 里造不出来）'],
  // 2026-11-28：命中区门禁原先登记在下面的 BROWSER 豁免表里（它整体要真 Chrome）。
//   现在它**有**变异覆盖了（.tools/mutations-touch-clip.mjs，只量 library@768 + learn@768
//   两个键，约 17 秒，不必跑完整 27 页 × 6 档）⇒ 按 C1 规则「已被变异覆盖的要从豁免表移出」，
//   这里把它从豁免表移出。完整跑仍需要 Chrome（.tools/cdp-probe.mjs）。
]);

// ── 承认的缺口：纯静态、可变异，但还没配。**上限锁死**，只许减不许增 ──
// （verify-interaction-fixes 已于 2026-10-25 配齐 mutations-interaction.mjs，从缺口表移出）
// 2026-12-05 密度批次：verify-page-density.mjs 已配 mutations-page-density.mjs（3 条，改 ia-target.json
// 数据夹具驱动），按 C1 规则从缺口表移出，DEBT_CAP 由临时的 15 恢复为 14。
// 2026-12-06：verify-watchlist-sync.mjs 已配 mutations-watchlist-sync.mjs（4 条），
// 按 C1 规则从缺口表移出，DEBT_CAP 由 14 收紧为 **13**（上限只许减不许增 ——
// 不收紧的话，下一个人再加一条缺口时，14 ≤ 14 仍然放行，锁死就名存实亡了）。
const DEBT_CAP = 13;
const DEBT = new Map([
  // 2026-10-29：verify-prelaunch-fixes.js 已配 mutations-prelaunch.mjs（4 条），
  //   从这里移出（豁免表里「已被覆盖却还留着」本身就是腐烂，见 C 组断言）。
  ['verify-trust-wiring.js', '22 条静态断言'],
  ['verify-todo-status.js', '19 条静态断言'],
  ['verify-auth-wiring.js', '静态接线断言'],
  ['verify-boards.js', '静态'],
  ['verify-cloudllm-timeout.mjs', '静态'],
  ['verify-external-link.js', '静态'],
  ['verify-extract-coerce.mjs', '静态'],
  ['verify-ledger-aggregate.mjs', '静态'],
  ['verify-login-bind-gate.mjs', '静态'],
  ['verify-sources.js', '静态'],
  ['verify-summary-quality.js', '静态'],
  ['verify-sxm-decision.mjs', '静态'],
  // 2026-10-29 新增：发布前预检读的是**真实 dist 产物 + git 历史**（指纹是否过期、入口引用的
  // 文件是否都在、SDK 是否被复制进产物）。变异框架只改源码再跑 node 脚本，造不出
  // 「产物过期」「半成品镜像」这两种它要抓的故障，所以登记为缺口。
  // 将来要补覆盖，走 fixture 目录（给 .tools/fixtures/ 造一个坏产物，变异改 fixture 的引用关系）。
  ['verify-deploy-fresh.mjs', '依赖真实产物与 git 历史，变异框架无法制造「产物过期/半成品」'],
  // 2026-11-03 新增的自选股删除同步专项（verify:watchlist-sync）：纯静态断言
  // （扫「删除最后一条时 forceEmptyKeys 是否被调用」「meta/confirm 是否按 owner 隔离」）。
  // ★ 2026-12-06：该门禁已补 .tools/mutations-watchlist-sync.mjs（4 条用例，覆盖它 4 条
  //   页面级断言：云端恢复后重读 / useDidShow 重读 / 删除按钮 className / 删除后退出管理态）
  //   ⇒ 按 C1 规则从缺口表移出，DEBT_CAP 由 14 收紧为 13（上限只许减不许增）。
]);

const BROWSER_SIG = /cdp-probe|chrome|http\.server|puppeteer|playwright|--remote-debugging/i;

// ── 判据抽成纯函数（2026-12-06）──────────────────────────────────────────────
// 为什么抽：下面 5 条是「门禁的门禁」（A1 形状 / B1 未登记 / B2 假豁免 / C1 腐烂 / C2 上限）。
// 它们一旦被改坏，**没有任何其它门禁会报红** —— 缺口上限可以被悄悄放开、假豁免可以被悄悄登记。
// 抽成函数后：① 主流程用同一批函数（不是两套逻辑）；② --self-test 能用合成输入逐条打它们；
//   ③ .tools/mutations-mutation-coverage.mjs 改坏任一函数 ⇒ self-test 必须判红。
export function checkCaseShape(c) {
  return (
    typeof c.label === 'string' && c.label.length > 0 &&
    typeof c.from === 'string' && c.from.length > 0 &&
    typeof c.to === 'string' &&
    typeof c.cmd === 'string' && c.cmd.length > 0 &&
    c.from !== c.to
  );
}

/** B1：既没被变异覆盖、又不在 BROWSER/DEBT 两张表里的门禁 ⇒ 漏登记。 */
export function findUnregistered(verifyFiles, cover, browser, debt) {
  return verifyFiles.filter(
    (f) => !(cover.get(f) > 0) && !browser.has(f) && !debt.has(f)
  );
}

/** B2：登记成 BROWSER 豁免、但源码里根本没有浏览器依赖 ⇒ 假豁免。 */
export function findFakeBrowser(files, browser, sig, readSource) {
  const fake = [];
  for (const f of files) {
    if (!browser.has(f)) continue;
    const src = readSource(f);
    if (!sig.test(src)) fake.push(f);
  }
  return fake;
}

/** C1：豁免表里指向已删除文件、或已被变异覆盖（应移出）的残留条目。 */
export function findStaleEntries(tableKeys, verifyFiles, cover) {
  const stale = [];
  for (const k of tableKeys) {
    if (!verifyFiles.includes(k)) stale.push(`${k}（文件已不存在）`);
    else if ((cover.get(k) || 0) > 0) stale.push(`${k}（已被变异覆盖，应从豁免表移出）`);
  }
  return stale;
}

/** C2：债务上限（只许减不许增）。返回空串 = 通过。 */
export function debtCapFailure(nDebt, cap) {
  return nDebt > cap ? `超了 ${nDebt - cap} 个` : '';
}

// ── --self-test：判据的真值表（合成输入，不读真文件）─────────────────────────
if (process.argv.includes('--self-test')) {
  let bad = 0;
  const t = (name, cond, detail = '') => {
    if (!cond) bad++;
    console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : '  → ' + detail}`);
  };
  const good = { label: 'L', from: 'A', to: 'B', cmd: 'node .tools/x.mjs' };

  t('A1 形状合法 ⇒ 通过', checkCaseShape(good));
  t('A1 label 为空 ⇒ 判红', !checkCaseShape({ ...good, label: '' }));
  t('A1 from === to ⇒ 判红', !checkCaseShape({ ...good, to: 'A' }));
  t('A1 cmd 为空 ⇒ 判红', !checkCaseShape({ ...good, cmd: '' }));

  const cover = new Map([['covered.mjs', 2]]);
  const browser = new Map([['b.mjs', '浏览器']]);
  const debt = new Map([['d.mjs', '静态']]);
  const files = ['covered.mjs', 'b.mjs', 'd.mjs', 'orphan.mjs'];
  t('B1 orphan（零变异且未登记）⇒ 被点名', findUnregistered(files, cover, browser, debt).join() === 'orphan.mjs',
    findUnregistered(files, cover, browser, debt).join());
  t('B1 已覆盖/已登记 ⇒ 不点名', !findUnregistered(files, cover, browser, debt).includes('covered.mjs'));

  const fake = findFakeBrowser(['b.mjs'], browser, BROWSER_SIG, () => 'console.log(1)');
  t('B2 假豁免（无浏览器依赖）⇒ 被点名', fake.join() === 'b.mjs', fake.join());
  const notFake = findFakeBrowser(['b.mjs'], browser, BROWSER_SIG, () => '// cdp-probe real chrome');
  t('B2 真含浏览器依赖 ⇒ 不点名', notFake.length === 0);

  const stale = findStaleEntries(['gone.mjs', 'covered.mjs', 'ok.mjs'], ['covered.mjs', 'ok.mjs'], cover);
  t('C1 文件已不存在 ⇒ 被点名', stale.some((s) => s.includes('gone.mjs')));
  t('C1 已被覆盖却还在表里 ⇒ 被点名', stale.some((s) => s.includes('covered.mjs')));
  t('C1 正常条目 ⇒ 不点名', !stale.some((s) => s.includes('ok.mjs')));

  t('C2 缺口超上限 ⇒ 判红', debtCapFailure(14, 13) !== '');
  t('C2 缺口等于上限 ⇒ 不判红', debtCapFailure(13, 13) === '');
  t('C2 缺口低于上限 ⇒ 不判红', debtCapFailure(12, 13) === '');

  const total = 13;
  console.log(`\nSELF-TEST ${total - bad}/${total}`);
  process.exit(bad === 0 ? 0 : 1);
}

console.log('\n── A. 变异文件本身是否合规 ──');

const mutFiles = fs.readdirSync(TOOLS).filter((f) => /^mutations-.*\.mjs$/.test(f)).sort();
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const mutCmd = pkg.scripts?.['verify:mutation'] || '';

const allCases = [];
const badCmd = [];
const badShape = [];
for (const f of mutFiles) {
  const mod = await import(pathToFileURL(path.join(TOOLS, f)).href);
  const cases = mod.default;
  if (!Array.isArray(cases) || cases.length === 0) continue;
  for (const c of cases) {
    allCases.push({ file: f, ...c });
    // ⚠️ to 允许是**空串**（表示删掉这一行），不能按 truthy 判。
    //    第一版写成 `!c.to` → 9 条合法的「删除型变异」被判成字段缺失，
    //    和 R 组那批「判据写松」是同一类错：拿 truthy 当"存在"。
    if (!checkCaseShape(c)) badShape.push(`${f}: ${c.label || '(无 label)'}`);
      // 2026-11-27：正则补上 cjs —— .cjs 也是真实的 harness（verify-intel-degraded-semantics.cjs
      //   就是 .cjs），旧正则只认 mjs|js ⇒ 指向 .cjs 的 cmd 会被误判成"harness 不存在"。
      const target = (String(c.cmd || '').match(/\.tools\/[\w.-]+\.(mjs|js|cjs)/) || [])[0];
    if (!target || !fs.existsSync(path.join(ROOT, target))) badCmd.push(`${f}: ${c.label} → ${c.cmd}`);
  }
}

ok(badShape.length === 0, `A1 每条变异都有 label/from/to/cmd 且 from !== to（${allCases.length} 条）`, badShape.join('; '));
ok(badCmd.length === 0, 'A2 每条变异的 cmd 都指向真实存在的 harness', badCmd.join('; '));

// A3：每个 mutations-*.mjs 都要真的进入 verify:mutation 的执行集合。
// 2026-11-05 起 verify:mutation 允许指向自动发现 runner（.tools/verify-mutation-all.mjs）：
// 这时用 runner 的 `--list` **实测**发现结果，再和磁盘文件集合逐项比对 ——
// 「写了 runner 但 glob 漏文件」照样红，不是放宽，而是从「字符串包含」升级为「实测集合相等」。
const AUTO_RUNNER = 'verify-mutation-all.mjs';
const usesAuto = mutCmd.includes(AUTO_RUNNER);
let a3ok = false;
let a3detail = '';
if (usesAuto) {
  const r = spawnSync(process.execPath, [path.join(TOOLS, AUTO_RUNNER), '--list'], { cwd: ROOT, encoding: 'utf8' });
  const disc = (r.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('.tools/'))
    .map((l) => l.replace('.tools/', ''));
  const missing = mutFiles.filter((f) => !disc.includes(f));
  const extra = disc.filter((f) => !mutFiles.includes(f));
  const sortedOk = disc.every((f, i) => i === 0 || disc[i - 1] <= f);
  a3ok = r.status === 0 && mutFiles.length === disc.length && missing.length === 0 && extra.length === 0 && sortedOk;
  a3detail = `runner 发现 ${disc.length} / 磁盘 ${mutFiles.length}` +
    (missing.length ? `；漏 ${missing.join(', ')}` : '') +
    (extra.length ? `；多 ${extra.join(', ')}` : '') +
    (sortedOk ? '' : '；发现结果未按文件名排序');
} else {
  const notInMutCmd = mutFiles.filter((f) => !mutCmd.includes(f));
  a3ok = notInMutCmd.length === 0;
  a3detail = notInMutCmd.join(', ');
}
ok(a3ok, `A3 每个 mutations-*.mjs 都被 verify:mutation 执行到（${usesAuto ? '自动发现实测' : '硬编码清单'}）`, a3detail);

// 覆盖表：harness 文件名 → 指向它的变异条数
const cover = new Map();
for (const c of allCases) {
  const target = (String(c.cmd || '').match(/\.tools\/([\w.-]+\.(mjs|js))/ ) || [])[1];
  if (target) cover.set(target, (cover.get(target) || 0) + 1);
}

console.log('\n── B. 每个 verify 脚本要么被变异覆盖，要么登记豁免 ──');

const verifyFiles = fs.readdirSync(TOOLS)
  .filter((f) => /^verify-.*\.(mjs|js)$/.test(f))
  // 检查器自己不算被检查对象（它没法检查自己是不是有判别力）
  .filter((f) => f !== 'verify-mutation-coverage.mjs')
  .sort();
const readTool = (f) => fs.readFileSync(path.join(TOOLS, f), 'utf8');
const unregistered = findUnregistered(verifyFiles, cover, BROWSER, DEBT);
const fakeBrowser = findFakeBrowser(verifyFiles, BROWSER, BROWSER_SIG, readTool);
let nBrowser = 0, nDebt = 0, nCovered = 0;

for (const f of verifyFiles) {
  if ((cover.get(f) || 0) > 0) { nCovered++; continue; }
  if (BROWSER.has(f)) { nBrowser++; continue; }
  if (DEBT.has(f)) { nDebt++; continue; }
}

ok(unregistered.length === 0, `B1 没有「零变异且未登记」的门禁脚本（共 ${verifyFiles.length} 个）`, unregistered.join(', '));
ok(fakeBrowser.length === 0, 'B2 BROWSER 豁免必须真的含浏览器依赖（防假豁免）', fakeBrowser.join(', '));

console.log('\n── C. 豁免表不许腐烂 ──');

const staleEntry = findStaleEntries([...BROWSER.keys(), ...DEBT.keys()], verifyFiles, cover);
ok(staleEntry.length === 0, 'C1 豁免表里没有「已删除」或「已被覆盖」的残留条目', staleEntry.join('; '));

const capDetail = debtCapFailure(nDebt, DEBT_CAP);
ok(
  capDetail === '',
  `C2 债务上限：零变异纯静态门禁 ${nDebt} 个 ≤ ${DEBT_CAP}（新增必须先补变异）`,
  capDetail
);

console.log('\n── D. 覆盖概况 ──');
console.log(`  被变异覆盖 ${nCovered} 个 / 浏览器类 ${nBrowser} 个 / 承认缺口 ${nDebt} 个 / 合计 ${verifyFiles.length} 个`);
console.log(`  变异用例 ${allCases.length} 条，分布在 ${mutFiles.length} 个文件里`);

console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
