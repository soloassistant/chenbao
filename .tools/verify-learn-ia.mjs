#!/usr/bin/env node
/**
 * verify-learn-ia.mjs —— 学习线 IA 收敛门禁（v4：papers / mistakes / import / answer / mockExamResult 并入宿主页）
 *
 * 守的事实：① 学习域导航页数 = 当前累计目标；② 保留页步数与基线一致、最深仍 ≤2；
 * ③ 无指向已合并页的残留入口/死链；④ 旧路由以 redirectTo 转发壳保留、不计导航页。
 *
 * 口径：规格按 12 页写（含 learnPlacement），但基线 317c4fc 没有该路由 ⇒ 实际 11 页。
 * 已合并 5 页 ⇒ 本片目标 11 − 5 = 6；A23 的 [7, 8] 已作废，practice 不建。
 *
 * 运行：node .tools/verify-learn-ia.mjs（退出码 0 = 全 PASS）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const pageFile = (r) => `src/pages/${r.replace(/^pages\//, '').replace(/\/index$/, '')}/index.tsx`;

/** 已并入的旧路由 → 宿主页 + 首屏段参数 + 学习 Tab 是否有独立直链入口（§6.3 M-1/M-2/M-4、§6.4）
 *
 * 2026-12-10：papers 的 learnEntry 由 true 改为 false —— 题库与真题卷合并成**一个**入口
 * （学习页「题库」卡 → 宿主页，页内「练习 / 真题卷」切换）。这不是把可达性降级：
 * 学习页到真题卷仍是 1 步 + 页内 1 次切换，且下面新增了两条断言把这件事钉住
 * （学习页只能有宿主页入口；宿主页必须真的提供切到 papers 的操作）。
 */
const MERGED_SHELLS = {
  'pages/papers/index': { host: 'pages/questionBank/index', view: 'papers', learnEntry: false },
  'pages/questionBankMistakes/index': { host: 'pages/questionBank/index', view: 'mistakes', learnEntry: true },
  'pages/questionBankImport/index': { host: 'pages/questionBank/index', view: 'import', learnEntry: false },
  'pages/questionBankAnswer/index': { host: 'pages/questionBank/index', view: 'answer', learnEntry: false },
  'pages/mockExamResult/index': { host: 'pages/mockExam/index', view: 'result', learnEntry: false }
};

/**
 * 学习线路由不再手抄：从 app.config.ts 的注册页派生（含已并入的转发壳）。
 * 规格写 12 页，基线 317c4fc 缺少 learnPlacement ⇒ 实际 11 页。
 */
const LEARN_ROUTE_RE = /^pages\/(?:learn[A-Za-z]*|questionBank[A-Za-z]*|papers|mockExam[A-Za-z]*)\/index$/;

/** 合并前的步数基线（距学习 Tab，按 flowMap 实测）；合并后每个保留页必须仍在这个深度 */
const DEPTH_BASELINE = {
  'pages/learn/index': 0, 'pages/learnDetail/index': 1, 'pages/learnWords/index': 1,
  'pages/learnCommunity/index': 1, 'pages/questionBank/index': 1, 'pages/questionBankAnswer/index': 2,
  'pages/questionBankMistakes/index': 1, 'pages/questionBankImport/index': 2, 'pages/papers/index': 1,
  'pages/mockExam/index': 1, 'pages/mockExamResult/index': 2
};

const cases = [];
const t = (name, ok, detail = '') => cases.push({ name, ok: !!ok, detail: String(detail || '') });

// 注册路由
const appCfg = read('src/app.config.ts');
const registered = new Set([...appCfg.matchAll(/'(pages\/[A-Za-z0-9_]+\/index)'/g)].map((m) => m[1]));
// 学习域路由从 app.config.ts 派生（不再手抄 11 条）
const LEARN_ROUTES = [...registered].filter((r) => LEARN_ROUTE_RE.test(r));

// 流程图节点 / 边 / 深度（注释先剥掉，避免被注释掉的边被当真）
const flowCode = read('src/utils/flowMap.ts')
  .split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
const nodes = [];
const edges = [];
{
  const nodeRe = /N\(\s*'([a-zA-Z]+)'\s*,\s*'([^']+)'\s*,\s*'([a-zA-Z]+)'\s*,\s*'([^']+)'\s*(?:,\s*(true|false)\s*)?\)/g;
  let m;
  while ((m = nodeRe.exec(flowCode))) {
    nodes.push({ id: m[1], route: m[2].replace(/^\//, ''), stage: m[3], titleKey: m[4], tab: m[5] === 'true' });
  }
  const edgeRe = /E\(\s*'([a-zA-Z]+)'\s*,\s*'([a-zA-Z]+)'/g;
  while ((m = edgeRe.exec(flowCode))) edges.push({ from: m[1], to: m[2] });
}
// 导航页目标值从 flowMap 的学习节点派生（合并壳不计导航页）
const LEARN_FLOW_ROUTES = nodes.filter((n) => n.stage === 'learn').map((n) => n.route);
const EXPECTED_NAV_PAGES = LEARN_FLOW_ROUTES.length;
const routeToId = new Map(nodes.map((n) => [n.route, n.id]));
const adj = new Map(nodes.map((n) => [n.id, []]));
for (const e of edges) if (adj.has(e.from)) adj.get(e.from).push(e.to);

function depthOf(id) {
  if (!id) return null;
  if (id === 'learn') return 0;
  const seen = new Set(['learn']);
  let frontier = ['learn'];
  for (let d = 1; frontier.length; d++) {
    const next = [];
    for (const cur of frontier) {
      for (const to of adj.get(cur) || []) {
        if (seen.has(to)) continue;
        if (to === id) return d;
        seen.add(to);
        next.push(to);
      }
    }
    frontier = next;
  }
  return null;
}

// ① 学习域路由从 app.config.ts 派生（不再手抄固定 11 条）
t('学习域路由可从 app.config.ts 派生', LEARN_ROUTES.length >= 11, `解析到 ${LEARN_ROUTES.length} 条`);
t('学习域路由都在 app.config.ts 注册', LEARN_ROUTES.every((r) => registered.has(r)));

// ④ 合并壳：仍注册、redirectTo 到宿主页 + view 段（A25）
for (const [route, spec] of Object.entries(MERGED_SHELLS)) {
  const rel = pageFile(route);
  const shellSrc = exists(rel) ? read(rel) : '';
  t(`合并壳 ${route} 仍注册在 app.config.ts`, registered.has(route));
  t(`合并壳 ${route} 用 redirectTo 跳到宿主页 ${spec.host}`,
    exists(rel) && /redirectTo\s*\(/.test(shellSrc) && shellSrc.includes(`/${spec.host}?view=${spec.view}`),
    exists(rel) ? '页面没有 redirectTo 到宿主页 + view 段' : `缺页面 ${rel}`);
  t(`合并宿主的 view 段 ${spec.view} 已被读取`, read(pageFile(spec.host)).includes(`view === '${spec.view}'`));
}

// 只有源码里真的重定向了的壳才算已合并，避免常量一改就假绿
const activeShells = Object.keys(MERGED_SHELLS).filter((route) => {
  const rel = pageFile(route);
  if (!exists(rel)) return false;
  const src = read(rel);
  return /redirectTo\s*\(/.test(src) && src.includes(`/${MERGED_SHELLS[route].host}?view=${MERGED_SHELLS[route].view}`);
});

// ① 导航页数 = 目标值
// learnPlacement 是学习域路由，但**不在 flowMap 导航图**里（不是导航入口）；它属于「域内路由 ≠ 导航页」。
// 显式登记，避免把「计数对了」当成「多出来的那页没问题」。
const NON_NAV_LEARN = new Set(['pages/learnPlacement/index']);
const nav = LEARN_ROUTES.filter((r) => !activeShells.includes(r) && !NON_NAV_LEARN.has(r));
const omittedLearn = LEARN_ROUTES.filter((r) => !LEARN_FLOW_ROUTES.includes(r) && !activeShells.includes(r));
const countOk = nav.length === EXPECTED_NAV_PAGES;
t('学习域导航页数 = 目标值', countOk, `实有 ${nav.length}，目标 ${EXPECTED_NAV_PAGES}（已合并壳 ${activeShells.length}，域内非导航 ${omittedLearn.length}）`);
t('学习域非导航路由已显式登记（learnPlacement）',
  omittedLearn.every((r) => NON_NAV_LEARN.has(r)) && [...NON_NAV_LEARN].every((r) => LEARN_ROUTES.includes(r)),
  `域内非导航=${omittedLearn.join(',')} | 登记=${[...NON_NAV_LEARN].join(',')}`);
t('学习域导航页与 flowMap 学习节点一致（都从真值派生）',
  nav.slice().sort().join(',') === LEARN_FLOW_ROUTES.slice().sort().join(','),
  `app.config=${nav.join(',')} | flowMap=${LEARN_FLOW_ROUTES.join(',')}`);

// ② 深度分布不变
const depthProblems = [];
for (const route of nav) {
  const d = depthOf(routeToId.get(route));
  const baseline = DEPTH_BASELINE[route];
  if (baseline == null) depthProblems.push(`${route} 不在深度基线里`);
  else if (d !== baseline) depthProblems.push(`${route} 深度 ${d} ≠ 基线 ${baseline}`);
}
const depthOk = depthProblems.length === 0;
const maxDepth = Math.max(...nav.map((r) => depthOf(routeToId.get(r)) || 0));
const profile = nav.map((r) => depthOf(routeToId.get(r))).filter((d) => d != null)
  .reduce((acc, d) => ((acc[d] = (acc[d] || 0) + 1), acc), {});
const profileText = Object.keys(profile).sort().map((k) => `${k}:${profile[k]}`).join(',');
t('深度分布不变（每个保留页的步数与基线一致）', depthOk, depthProblems.join(' | '));
t('学习线最深不超过 2 步（3 步页为 0）', maxDepth <= 2, `max=${maxDepth}`);
t('合并宿主 pages/questionBank/index 仍是 1 步', depthOf('questionBank') === 1, `depth=${depthOf('questionBank')}`);

// ③ 死链 / 残留入口（先剥注释：注释里的示例路由不是死链）
const srcFiles = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(name)) srcFiles.push(p);
  }
})(path.join(ROOT, 'src'));
const routeRe = /\/pages\/([A-Za-z0-9_]+)\/index(?=["'`?#)\s]|$)/g;
const broken = [];
const residual = [];
for (const file of srcFiles) {
  const rel = path.relative(ROOT, file).split(path.sep).join('/');
  const src = read(rel).replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const m of src.matchAll(routeRe)) {
    const route = `pages/${m[1]}/index`;
    if (!registered.has(route)) broken.push(`${rel} → /${route}`);
    if (activeShells.includes(route) && rel !== 'src/app.config.ts' && rel !== pageFile(route)) {
      residual.push(`${rel} → /${route}`);
    }
  }
}
const linkOk = broken.length === 0 && residual.length === 0;
t('无指向未注册路由的死链', broken.length === 0, broken.slice(0, 5).join(' | '));
t('无指向已合并页的残留入口', residual.length === 0, residual.slice(0, 5).join(' | '));

// 入口本身：学习 Tab 直链，或宿主页内的段入口（import 没有学习页直链卡片）
const learnSrc = read(pageFile('pages/learn/index'));
for (const [route, spec] of Object.entries(MERGED_SHELLS)) {
  const target = `/${spec.host}?view=${spec.view}`;
  if (spec.learnEntry) {
    t(`学习 Tab 的入口直接指向宿主页 ${spec.host}?view=${spec.view}`,
      learnSrc.includes(target), `不要再指向旧路由 /${route}`);
  } else {
    t(`宿主页可按 view=${spec.view} 进入该段`,
      read(pageFile(spec.host)).includes(`view === '${spec.view}'`), '宿主页没有读取该 view 段');
  }
}

// ── 2026-12-10 题库 / 真题卷合并：入口只剩一个，但「可达」必须仍有代码依据 ──
// ① 学习页只有一张「题库」卡，指向宿主页本身（不带 view）—— 不再有并行的真题入口；
// ② 宿主页必须真的提供「切到真题卷」的操作（点击把 tab 置成 papers），而不是只在文案里提一句。
// 这两条一起守「入口变少 ≠ 内容变得进不去」：删掉入口却不给页内切换，第一条绿、第二条红。
{
  const bankSrc = read(pageFile('pages/questionBank/index'));
  t('学习页的题库入口指向宿主页（单入口，页内切换主视图）',
    learnSrc.includes("openPage('/pages/questionBank/index')"),
    '学习页既没有宿主页入口，入口可能还挂在旧路由上');
  t('学习页不再有并行的真题入口（真题卷只能从宿主页内切换到达）',
    !learnSrc.includes('?view=papers'), '学习页仍有 ?view=papers 直连卡 ⇒ 又变成两个并列入口');
  t('题库页有「真题卷」主视图：点击真的把视图切到 papers',
    /onClick=\{\(\) => setTab\('papers'\)\}/.test(bankSrc),
    '宿主页没有 setTab(\'papers\') ⇒ 旧 ?view=papers 能进，但用户从页内点不过去');
  t('题库页两个主视图的文案键中英都有',
    read('src/store/language.ts').includes("'qb.tabPractice':") &&
      read('src/store/language.ts').includes("'qb.tabPapers':") &&
      read('src/store/language.en.ts').includes("'qb.tabPractice':") &&
      read('src/store/language.en.ts').includes("'qb.tabPapers':"));
}

// S4 补的 questionBank → briefing 边：必须有真实交互支撑，不接受只在 flowMap 里声明
{
  const qbSrc = read(pageFile('pages/questionBank/index'));
  const at = qbSrc.indexOf('const handleBack');
  const handleBlock = at >= 0 ? qbSrc.slice(at, at + 900) : '';
  t('questionBank → briefing 有真实交互支撑（页头返回绑定 handleBack + reLaunch 兜底）',
    /E\('questionBank',\s*'briefing'\)/.test(read('src/utils/flowMap.ts')) &&
      /onClick=\{handleBack\}/.test(qbSrc) &&
      handleBlock.includes("reLaunch({ url: '/pages/briefing/index' })"),
    '缺交互绑定或 reLaunch 兜底');
}

// ── 底栏 IA（2026-12-05 v4）：移动端 / 桌面端 / flowMap 三处必须同口径 ──
const EXPECTED_TABS = [
  { path: 'pages/briefing/index', text: '晨报', key: 'tab.briefing' },
  { path: 'pages/learn/index', text: '学习', key: 'tab.learn' },
  { path: 'pages/library/index', text: '热点', key: 'tab.hotspot' },
  { path: 'pages/calendar/index', text: '日程', key: 'tab.calendar' },
  { path: 'pages/mine/index', text: '我的', key: 'tab.mine' }
];
const tabBarEntries = [...appCfg.matchAll(/pagePath:\s*'(pages\/[^']+)'[^}]*?text:\s*'([^']+)'/g)]
  .map((m) => ({ path: m[1], text: m[2] }));
t('底栏五项数量与顺序（移动端 app.config）',
  tabBarEntries.map((x) => x.path).join(',') === EXPECTED_TABS.map((x) => x.path).join(','),
  tabBarEntries.map((x) => x.path).join(','));
t('底栏五项文案（移动端 app.config）',
  tabBarEntries.map((x) => x.text).join('/') === EXPECTED_TABS.map((x) => x.text).join('/'),
  tabBarEntries.map((x) => x.text).join('/'));

const desktopSrc = read('src/components/DesktopNav/index.tsx');
const desktopItems = [...desktopSrc.matchAll(
  /\{\s*key:\s*'([^']+)'[^}]*labelKey:\s*'([^']+)'[^}]*url:\s*'([^']+)'[^}]*tab:\s*(true|false)[^}]*\}/g
)].map((m) => ({ key: m[1], labelKey: m[2], url: m[3], tab: m[4] === 'true' }));
const desktopTabs = desktopItems.filter((it) => it.tab);
t('桌面端 tab 项数量与顺序（与移动端一致）',
  desktopTabs.length === EXPECTED_TABS.length && desktopTabs.every((it, i) => it.url === `/${EXPECTED_TABS[i].path}`),
  desktopTabs.map((it) => it.url).join(','));

const dictValue = (src, key) => {
  const m = src.match(new RegExp("'" + key.replace(/\./g, '\\.') + "':\\s*'([^']*)'"));
  return m ? m[1] : null;
};
const zhDict = read('src/store/language.ts');
const enDict = read('src/store/language.en.ts');
const zhTabLabels = EXPECTED_TABS.map((x) => dictValue(zhDict, x.key));
const enTabLabels = EXPECTED_TABS.map((x) => dictValue(enDict, x.key));
t('底栏五键中英文案都存在（键位一致）',
  zhTabLabels.every((v) => typeof v === 'string' && v) && enTabLabels.every((v) => typeof v === 'string' && v),
  `zh=${zhTabLabels.join('/')} | en=${enTabLabels.join('/')}`);
t('桌面端 tab 文案与移动端一致（中文）',
  desktopTabs.map((it) => dictValue(zhDict, it.labelKey)).join('/') === EXPECTED_TABS.map((x) => x.text).join('/'),
  desktopTabs.map((it) => dictValue(zhDict, it.labelKey)).join('/'));
t('底栏英文文案不含中文（en 词典已同步）',
  enTabLabels.every((v) => typeof v === 'string' && !/[\u4e00-\u9fa5]/.test(v)),
  enTabLabels.join('/'));

const appSrc = read('src/app.tsx');
const tabKeysLine = appSrc.match(/const TAB_KEYS = \[([^\]]+)\]/);
const appTabKeys = tabKeysLine ? [...tabKeysLine[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
t('app.tsx 的 TabBar 文案键与移动端顺序一致',
  appTabKeys.join(',') === EXPECTED_TABS.map((x) => x.key).join(','),
  appTabKeys.join(','));

const learnNode = nodes.find((n) => n.id === 'learn');
const inboxNode = nodes.find((n) => n.id === 'inbox');
t('学习页从底栏一步可达（移动端第 2 项 = 学习）',
  tabBarEntries[1]?.path === 'pages/learn/index' && learnNode?.tab === true);
t('桌面端学习项是 tab', desktopItems.find((it) => it.url === '/pages/learn/index')?.tab === true);
t('收件箱不在任何 tabBar 配置里',
  !tabBarEntries.some((x) => x.path === 'pages/inbox/index') &&
    !desktopTabs.some((it) => it.url === '/pages/inbox/index') &&
    inboxNode?.tab !== true);

const hasEdge = (from, to) => edges.some((e) => e.from === from && e.to === to);
const briefSrc = read(pageFile('pages/briefing/index'));
const mineSrc = read(pageFile('pages/mine/index'));
t('收件箱有真实入边：晨报 → 收件箱', hasEdge('briefing', 'inbox'));
t('收件箱有真实入边：我的 → 收件箱', hasEdge('mine', 'inbox'));
t('晨报首屏卡有收件箱入口（navigateTo，非 switchTab）',
  briefSrc.includes("navigateTo({ url: '/pages/inbox/index' })"));
t('「我的」宫格有收件箱入口（navigateTo）',
  mineSrc.includes("url: '/pages/inbox/index'") && mineSrc.includes('navigateTo'));

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log('');
console.log(`${countOk ? 'PASS' : 'FAIL'} 学习域导航页数 = ${nav.length}（目标 ${EXPECTED_NAV_PAGES}）`);
console.log(`${depthOk ? 'PASS' : 'FAIL'} 深度分布不变（max=${maxDepth}, profile=${profileText}）`);
console.log(`${linkOk ? 'PASS' : 'FAIL'} 无指向已合并页的死链（residual=${residual.length}, broken=${broken.length}）`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
