#!/usr/bin/env node
/**
 * check-ia-drift.mjs —— 仓库侧 docs/ia-target.json 是唯一真源；工作区那份只是镜像。
 *
 * 用法：
 *   IA_MIRROR=/path/to/workspace/report/ia-target.json node .tools/check-ia-drift.mjs
 *   或 node .tools/check-ia-drift.mjs <mirror.json>
 *
 * 约定：发现不一致只报告并 exit 1，绝不自动覆盖镜像；没有提供镜像路径时 SKIP（不阻塞 CI）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 2026-12-06：默认路径由**脚本自身位置**推导，不依赖 cwd。
// 旧版用相对路径（'docs/ia-coverage.json'）⇒ 在错误 cwd 下跑会报
// 「DRIFT(覆盖): 覆盖基线不存在」—— 看起来像真源坏了，实际只是 cwd 不对。
// 误导性报错比没有报错更糟：它会把排查方向引到「真源被删了」上。
const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoPath = path.join(HERE, 'docs', 'ia-target.json');
const coveragePath = path.join(HERE, 'docs', 'ia-coverage.json');
const appConfigPath = path.join(HERE, 'src', 'app.config.ts');
const mirrorPath = process.env.IA_MIRROR || process.argv[2] || '';

// ── 覆盖口径（= app.config.ts 实际注册路由数）：与注册集合比对，独立于 26 页判定真源 ──
const covDiffs = [];
if (!fs.existsSync(coveragePath)) {
  covDiffs.push(`覆盖基线不存在: ${coveragePath}`);
} else {
  const cov = JSON.parse(fs.readFileSync(coveragePath, 'utf8'));
  const registered = [...new Set(
    [...fs.readFileSync(appConfigPath, 'utf8').matchAll(/'pages\/[^']+?\/index'/g)].map((m) => m[0].slice(1, -1))
  )];
  const declared = cov.routes || [];
  const miss = registered.filter((r) => !declared.includes(r));
  const extra = declared.filter((r) => !registered.includes(r));
  if (cov.routeCount !== declared.length) covDiffs.push(`routeCount=${cov.routeCount} ≠ routes.length=${declared.length}`);
  if (miss.length) covDiffs.push(`app.config.ts 有而覆盖基线缺: ${miss.join(', ')}`);
  if (extra.length) covDiffs.push(`覆盖基线有而 app.config.ts 无: ${extra.join(', ')}`);
}
if (covDiffs.length) {
  console.error(`DRIFT(覆盖): ${covDiffs.length} 处不一致（路由口径）`);
  for (const d of covDiffs) console.error('  - ' + d);
  process.exit(1);
}
console.log('OK(覆盖): 覆盖基线与 src/app.config.ts 的注册路由一致');

if (!mirrorPath) {
  console.log('SKIP: 未提供 IA_MIRROR（工作区镜像路径）；26 页判定镜像检查未执行');
  process.exit(0);
}
if (!fs.existsSync(repoPath)) {
  console.error(`DRIFT: 仓库真源不存在: ${repoPath}`);
  process.exit(1);
}
if (!fs.existsSync(mirrorPath)) {
  console.error(`DRIFT: 镜像不存在: ${mirrorPath}`);
  process.exit(1);
}

const repo = JSON.parse(fs.readFileSync(repoPath, 'utf8'));
const mirror = JSON.parse(fs.readFileSync(mirrorPath, 'utf8'));
const diffs = [];
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function cmp(label, a, b) {
  if (!eq(a, b)) diffs.push(`${label}: 仓库=${JSON.stringify(a)} 镜像=${JSON.stringify(b)}`);
}

cmp('budget.pageCount', repo.budget?.pageCount, mirror.budget?.pageCount);
cmp('budget.firstScreenChars', repo.budget?.firstScreenChars, mirror.budget?.firstScreenChars);
cmp('budget.firstScreenClickables', repo.budget?.firstScreenClickables, mirror.budget?.firstScreenClickables);
cmp('budget.minDepth1Pages', repo.budget?.minDepth1Pages, mirror.budget?.minDepth1Pages);
cmp('budget.maxDepth', repo.budget?.maxDepth, mirror.budget?.maxDepth);
cmp('budget.learnLine(min/max)',
  { min: repo.budget?.learnLine?.minPages, max: repo.budget?.learnLine?.maxPages },
  { min: mirror.budget?.learnLine?.minPages, max: mirror.budget?.learnLine?.maxPages });

const pageKey = (x) => `${x.route}|${x.status || 'existing'}|${x.parent ?? ''}`;
cmp('pages[]', (repo.pages || []).map(pageKey), (mirror.pages || []).map(pageKey));

const rv = repo.densityBaseline?.values || {};
const mv = mirror.densityBaseline?.values || {};
for (const route of Object.keys(rv)) {
  const a = rv[route], b = mv[route] || {};
  for (const k of ['chars390', 'clickables390', 'contentSelectors390', 'clickablesTotal390']) {
    cmp(`densityBaseline.values[${route}].${k}`, a?.[k], b?.[k]);
  }
}
for (const route of Object.keys(mv)) {
  if (!rv[route]) diffs.push(`densityBaseline.values[${route}]: 镜像多出该页（仓库无基线）`);
}

const exc = (x) => ({ route: x.route, firstScreenClickables: x.firstScreenClickables });
cmp('budget.exceptions', (repo.budget?.exceptions || []).map(exc), (mirror.budget?.exceptions || []).map(exc));
const nf = (x) => ({ route: x.route, chars: x.chars, clickables390: x.clickables390 });
cmp('notFixedByNewPages', (repo.notFixedByNewPages || []).map(nf), (mirror.notFixedByNewPages || []).map(nf));
cmp('firstScreenTargets', repo.firstScreenTargets, mirror.firstScreenTargets);
cmp('mergeAllowance.items[].host', (repo.mergeAllowance?.items || []).map((x) => x.host), (mirror.mergeAllowance?.items || []).map((x) => x.host));

if (diffs.length) {
  console.error(`DRIFT: 仓库与镜像有 ${diffs.length} 处不一致（只报告，不覆盖镜像）`);
  for (const d of diffs) console.error('  - ' + d);
  process.exit(1);
}
console.log('OK: 仓库真源与工作区镜像一致（pageCount=' + repo.budget?.pageCount + '）');
