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

/** 已并入的旧路由 → 宿主页 + 首屏段参数 + 学习 Tab 是否有直链入口（§6.3 M-1/M-2/M-4、§6.4） */
const MERGED_SHELLS = {
  'pages/papers/index': { host: 'pages/questionBank/index', view: 'papers', learnEntry: true },
  'pages/questionBankMistakes/index': { host: 'pages/questionBank/index', view: 'mistakes', learnEntry: true },
  'pages/questionBankImport/index': { host: 'pages/questionBank/index', view: 'import', learnEntry: false },
  'pages/questionBankAnswer/index': { host: 'pages/questionBank/index', view: 'answer', learnEntry: false },
  'pages/mockExamResult/index': { host: 'pages/mockExam/index', view: 'result', learnEntry: false }
};

/** 基线 317c4fc 上学习线的 11 个注册路由（规格写 12，差的是本基线不存在的 learnPlacement） */
const LEARN_ROUTES = [
  'pages/learn/index', 'pages/learnDetail/index', 'pages/learnWords/index',
  'pages/learnCommunity/index', 'pages/questionBank/index', 'pages/questionBankAnswer/index',
  'pages/questionBankMistakes/index', 'pages/questionBankImport/index', 'pages/papers/index',
  'pages/mockExam/index', 'pages/mockExamResult/index'
];
const EXPECTED_NAV_PAGES = 6; // 11 − 5（papers / mistakes / import / answer / mockExamResult 降为转发壳）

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

// 流程图节点 / 边 / 深度（注释先剥掉，避免被注释掉的边被当真）
const flowCode = read('src/utils/flowMap.ts')
  .split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
const nodes = [];
const edges = [];
{
  const nodeRe = /N\(\s*'([a-zA-Z]+)'\s*,\s*'([^']+)'\s*,\s*'[a-zA-Z]+'/g;
  let m;
  while ((m = nodeRe.exec(flowCode))) nodes.push({ id: m[1], route: m[2].replace(/^\//, '') });
  const edgeRe = /E\(\s*'([a-zA-Z]+)'\s*,\s*'([a-zA-Z]+)'/g;
  while ((m = edgeRe.exec(flowCode))) edges.push({ from: m[1], to: m[2] });
}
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

// ① 学习线路由都在 app.config.ts
const missing = LEARN_ROUTES.filter((r) => !registered.has(r));
t('学习线 11 个路由都在 app.config.ts 注册', missing.length === 0, missing.join(', '));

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
const nav = LEARN_ROUTES.filter((r) => !activeShells.includes(r));
const countOk = nav.length === EXPECTED_NAV_PAGES;
t('学习域导航页数 = 目标值', countOk, `实有 ${nav.length}，目标 ${EXPECTED_NAV_PAGES}（已合并壳 ${activeShells.length}）`);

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

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log('');
console.log(`${countOk ? 'PASS' : 'FAIL'} 学习域导航页数 = ${nav.length}（目标 ${EXPECTED_NAV_PAGES}）`);
console.log(`${depthOk ? 'PASS' : 'FAIL'} 深度分布不变（max=${maxDepth}, profile=${profileText}）`);
console.log(`${linkOk ? 'PASS' : 'FAIL'} 无指向已合并页的死链（residual=${residual.length}, broken=${broken.length}）`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
