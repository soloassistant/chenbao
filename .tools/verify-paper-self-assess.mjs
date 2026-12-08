#!/usr/bin/env node
/**
 * verify-paper-self-assess.mjs —— 主观题「参考答案 + 自评勾分」的行为门禁。
 *
 * ## 它守什么
 *
 * 解答题我们**不自动判**（过程分自动判必然误判），只做两件事：
 * 摊开官方评分标准 + 让用户自己勾给分点求和。
 * 这条门禁守的是那条**求和逻辑**：
 *
 *   A. 共享实现可加载（导出齐全）
 *   B. 行为断言（构造输入）：给分点 → 条目 → 勾选 → 求和；
 *      B2 组：给分点**结构判定**（主路线 vs 替代解法 vs 未能核实）
 *   C. 真实数据一致性：`paperStructures.json` 里每道题的给分点分值之和
 *      必须等于该题标称分值（对不上 ⇒ 页面会把满分显示错）；
 *      C5–C8 组：给分点结构的**溯源与守恒** ——
 *      分离替代解法后 `points` 的合计就等于标称分值了，光看 `points`
 *      **看不出**替代解法有没有被悄悄删掉，所以 store 里记了
 *      `structureStatus` / `sourcePointCount` / `sourcePointTotal`，
 *      C6 把 `points` 与 `alternativePoints` **拼回原始序列**重算同一条
 *      `splitMarkScheme()`，结论必须一致 ⇒ 少一条/多一条/串位/状态写错都会红。
 *
 * 配套变异用例：`.tools/mutations-paper-self-assess.mjs`（打在被测模块上）。
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n── ${title} ──`);
}

function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/* ── A. 加载共享实现 ───────────────────────────────────────────────── */
section('A. 共享实现（src/services/paperSelfAssess.ts）');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '.', 'verify-paper-self-assess-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/paperSelfAssess.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent'
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const { createRequire } = await import('node:module');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const impl = requireRepo(implPath);

/* 评分标准**结构判定**是另一份共享实现（主路线 vs 替代解法） */
const builtMs = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/data/paperMarkScheme.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent'
});
const implMsPath = path.join(tmp, 'impl-ms.cjs');
fs.writeFileSync(implMsPath, builtMs.outputFiles[0].text, 'utf8');
const implMs = requireRepo(implMsPath);

for (const fn of ['buildSelfAssessItems', 'gradeSelfAssess', 'toggleSelfAssessTick']) {
  ok(`A ${fn} 导出存在且是函数`, typeof impl[fn] === 'function');
}
for (const fn of ['splitMarkScheme', 'markPointSum']) {
  ok(`A ${fn} 导出存在且是函数（src/data/paperMarkScheme.ts）`, typeof implMs[fn] === 'function');
}

/* ── B. 行为断言 ───────────────────────────────────────────────────── */
section('B. 自评求和的行为（构造输入）');

const pts = [
  { code: 'M1', mark: 3, text: 'Method mark: correct method' },
  { code: 'A1', mark: 2, text: 'Answer 1' },
  { code: 'B2', mark: 1, text: 'Answer 2' }
];

{
  const items = impl.buildSelfAssessItems(pts);
  ok('B1 给分点转成可勾选条目（数量一致）', items.length === 3, `len=${items.length}`);
  ok('B2 键按下标生成且互不相同', new Set(items.map((i) => i.key)).size === 3 && items[0].key === 'p0');
  ok('B3 分值原样保留', items[1].mark === 2 && items[1].code === 'A1');
}
{
  const items = impl.buildSelfAssessItems([
    { code: 'M1', mark: 2, text: 'a' },
    { code: 'M1', mark: 1, text: 'b' }
  ]);
  ok('B4 同编号给分点也能各自勾选（键不撞）', items[0].key !== items[1].key, items.map((i) => i.key).join(','));
  const r = impl.gradeSelfAssess(items, [items[0].key]);
  ok('B4b 勾第一个 M1 只加它自己的分', r.awarded === 2, `awarded=${r.awarded}`);
}
{
  const items = impl.buildSelfAssessItems([
    { code: 'X', mark: 'abc', text: '坏分值' },
    { code: 'Y', mark: -3, text: '负分值' }
  ]);
  ok('B5 非数/负数分值按 0 处理', items.every((i) => i.mark === 0), JSON.stringify(items.map((i) => i.mark)));
}
{
  const items = impl.buildSelfAssessItems(pts);
  const r = impl.gradeSelfAssess(items, ['p0', 'p1', 'p2']);
  ok('B6 全勾 ⇒ 自评满分', r.awarded === 6 && r.max === 6, `awarded=${r.awarded} max=${r.max}`);
  ok('B6b 全勾时没有漏的给分点', r.missed.length === 0);
}
{
  const items = impl.buildSelfAssessItems(pts);
  const r = impl.gradeSelfAssess(items, ['p1']);
  ok('B7 只勾中���的 ⇒ 只加它的分', r.awarded === 2 && r.max === 6, `awarded=${r.awarded}`);
  ok('B7b 没勾的进 missed', r.missed.length === 2 && r.hit.length === 1);
}
{
  const items = impl.buildSelfAssessItems(pts);
  const r = impl.gradeSelfAssess(items, []);
  ok('B8 一个不勾 ⇒ 0 分', r.awarded === 0 && r.missed.length === 3);
}
{
  const items = impl.buildSelfAssessItems(pts);
  const r = impl.gradeSelfAssess(items, ['p0', 'p0', 'zzz']);
  ok('B9 重复键只算一次', r.awarded === 3, `awarded=${r.awarded}`);
  ok('B9b 对不上的键进 unknown（不静默吞掉）', r.unknown.length === 1 && r.unknown[0] === 'zzz', JSON.stringify(r.unknown));
}
{
  const t1 = impl.toggleSelfAssessTick([], 'p0');
  const t2 = impl.toggleSelfAssessTick(t1, 'p1');
  const t3 = impl.toggleSelfAssessTick(t2, 'p0');
  ok('B10 勾选/取消勾选正确', t1.length === 1 && t2.length === 2 && t3.length === 1 && t3[0] === 'p1', JSON.stringify([t1, t2, t3]));
  const src = ['p0'];
  impl.toggleSelfAssessTick(src, 'p1');
  ok('B10b 不改入参（纯函数）', src.length === 1, JSON.stringify(src));
}
{
  const p0 = impl.planSelfAssess(pts, 6);
  ok('B11 给分点合计 == 题面分值 ⇒ 可自评', p0.usable === true && p0.schemeMax === 6, `usable=${p0.usable}`);
  const p1 = impl.planSelfAssess(pts, 5);
  ok('B12 给分点合计 != 题面分值 ⇒ **不自评**（不给一个看起来确定的错分数）', p1.usable === false && p1.reason === 'mark-mismatch', `usable=${p1.usable} reason=${p1.reason}`);
  const p2 = impl.planSelfAssess([], 5);
  ok('B13 没有评分标准 ⇒ 不自评，原因=no-scheme', p2.usable === false && p2.reason === 'no-scheme', `usable=${p2.usable} reason=${p2.reason}`);
  const p3 = impl.planSelfAssess(pts, 6);
  const r3 = impl.gradeSelfAssess(p3.items, p3.items.map((i) => i.key));
  ok('B14 可自评的题：全勾的自评得分 == 题面分值（自评上限不会超过满分）', r3.awarded === 6, `awarded=${r3.awarded}`);
}

/* ── B2. 评分标准结构判定：主路线 vs 替代解法 ───────────────────────── */
section('B2. 给分点结构判定（构造输入，主路线/替代解法分离）');

{
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ code: `M${i + 1}`, mark: 1, text: `point ${i + 1}` }));
  const s1 = implMs.splitMarkScheme(mk(5), 5);
  ok('B15 合计 == 标称分值 ⇒ consistent（全部是主路线）',
    s1.status === 'consistent' && s1.main.length === 5 && s1.alternatives.length === 0 && s1.mainMark === 5,
    JSON.stringify({ status: s1.status, main: s1.main.length }));

  const s2 = implMs.splitMarkScheme(mk(11), 5);
  ok('B16 合计 > 标称分值但存在等于标称的前缀 ⇒ alternative-tail（前缀=主路线，其余=替代解法）',
    s2.status === 'alternative-tail' && s2.main.length === 5 && s2.alternatives.length === 6 && s2.mainMark === 5,
    JSON.stringify({ status: s2.status, main: s2.main.length, alt: s2.alternatives.length }));

  const s3 = implMs.splitMarkScheme(mk(6), 7);
  ok('B17 既不等于标称、又找不到等于标称的前缀 ⇒ mismatch（未能核实，不猜）',
    s3.status === 'mismatch' && s3.main.length === 6 && s3.alternatives.length === 0,
    JSON.stringify({ status: s3.status }));

  const s4 = implMs.splitMarkScheme([], 5);
  ok('B18 没有给分点 ⇒ mismatch',
    s4.status === 'mismatch' && s4.main.length === 0, JSON.stringify({ status: s4.status }));

  /* 有两个前缀都能命中（0 分点让前缀和持平）⇒ 必须取**第一个** */
  const s5 = implMs.splitMarkScheme(
    [{ code: 'M1', mark: 1, text: 'a' }, { code: 'A1', mark: 2, text: 'b' }, { code: 'X0', mark: 0, text: 'c' }, { code: 'M2', mark: 1, text: 'd' }],
    3
  );
  ok('B19 取**第一个**命中的前缀（不是最后一个）',
    s5.status === 'alternative-tail' && s5.main.length === 2 && s5.alternatives.length === 2,
    JSON.stringify({ status: s5.status, main: s5.main.length, alt: s5.alternatives.length }));

  ok('B20 负数/非数分值按 0 计（合计与前缀和都不被污染）',
    implMs.markPointSum([{ code: 'A', mark: 'x', text: '' }, { code: 'B', mark: -5, text: '' }, { code: 'C', mark: 3, text: '' }]) === 3,
    String(implMs.markPointSum([{ code: 'A', mark: 'x', text: '' }, { code: 'B', mark: -5, text: '' }, { code: 'C', mark: 3, text: '' }])));

  ok('B21 每个结论都要有可展示的原因（不能空着）',
    [s1, s2, s3, s4, s5].every((s) => typeof s.reason === 'string' && s.reason.length > 0));
}

/* ── C. 真实数据一致性 ────────────────────────────────────────────── */
section('C. 真实数据（paperStructures.json 的给分点）');

const structures = readJson('src/data/paperStructures.json');
if (!structures || !Array.isArray(structures.papers)) {
  ok('C1 paperStructures.json 可解析且 papers 是数组', false);
} else {
  let checked = 0;
  let usable = 0;
  const reasons = {};
  const bad = [];
  const noScheme = [];
  const structureBad = [];
  const conservationBad = [];
  const unresolvedNoReason = [];
  const unresolvedStillUsable = [];
  for (const p of structures.papers) {
    for (const q of p.questions || []) {
      if (q.kind !== 'written') continue;
      const item = (p.markScheme || []).find((m) => String(m.no) === String(q.no));
      if (!item) {
        noScheme.push(`${p.title} / 第 ${q.no} 题`);
        continue;
      }
      const plan = impl.planSelfAssess(item.points || [], q.mark);
      checked += 1;
      if (plan.usable) {
        usable += 1;
        const r = impl.gradeSelfAssess(plan.items, plan.items.map((i) => i.key));
        if (r.awarded !== Number(q.mark)) bad.push(`${p.title} / 第 ${q.no} 题：自评满分 ${r.awarded} ≠ 标称 ${q.mark}`);
      } else {
        reasons[plan.reason] = (reasons[plan.reason] || 0) + 1;
      }

      /* ── 给分点结构：三条溯源事实 + 守恒校验 ──────────────────────────
       * 分离替代解法之后，`points` 的合计就等于标称分值了 ⇒ 光看 `points`
       * **看不出**替代解法有没有被悄悄删掉。所以 store 里必须记下「分离前」的事实：
       *   sourcePointCount / sourcePointTotal / structureStatus
       * 守恒校验 = 把 points 与 alternativePoints **拼回原始序列**，
       * 用**同一条** splitMarkScheme() 重算，结果必须与 structureStatus 一致。
       * 少一条、多一条、串位、状态写错 ⇒ 都会红。 */
      const points = Array.isArray(item.points) ? item.points : [];
      const alt = Array.isArray(item.alternativePoints) ? item.alternativePoints : [];
      const declared = String(item.structureStatus || '');
      const srcCount = Number(item.sourcePointCount);
      const srcTotal = Number(item.sourcePointTotal);
      const tag = `${p.title} / 第 ${q.no} 题`;

      if (!['consistent', 'alternative-tail', 'mismatch'].includes(declared)) {
        structureBad.push(`${tag}：没登记 structureStatus（当前值 ${JSON.stringify(item.structureStatus)}）`);
      }
      if (!Number.isFinite(srcCount)) {
        structureBad.push(`${tag}：没登记 sourcePointCount（分离前的给分点条数）`);
      }
      if (!Number.isFinite(srcTotal)) {
        structureBad.push(`${tag}：没登记 sourcePointTotal（分离前的合计分值）`);
      }

      /* 守恒 ①：条数 */
      if (Number.isFinite(srcCount) && points.length + alt.length !== srcCount) {
        conservationBad.push(`${tag}：给分点条数不守恒（points ${points.length} + alternativePoints ${alt.length} ≠ 原 ${srcCount}）`);
      }
      /* 守恒 ②：合计分值 */
      if (Number.isFinite(srcTotal)) {
        const sumNow = implMs.markPointSum(points) + implMs.markPointSum(alt);
        if (sumNow !== srcTotal) {
          structureBad.push(`${tag}：给分点合计分值不守恒（现 ${sumNow} ≠ 原 ${srcTotal}）`);
        }
      }
      /* 守恒 ③：每条给分点都要有可展示的说明与非负分值（空 text / 坏分值 = 数据损坏）。
       * ⚠️ **不要**断言「主路线与替代解法的 text 不重叠」—— 实测第 10 题的官方评分标准
       *    里，替代路线会把同一个 award（B1「For one of -1/2, (+)4」）再写一遍
       *    （两条路线都能拿这个分），这是官方版式的正常结构，不是重复计分。 */
      const allPts = [...points, ...alt];
      const blankText = allPts.filter((x) => !String(x?.text || '').trim());
      if (blankText.length) {
        conservationBad.push(`${tag}：有 ${blankText.length} 条给分点没有说明文字`);
      }
      const badMark = allPts.filter((x) => !Number.isFinite(Number(x?.mark)) || Number(x?.mark) < 0);
      if (badMark.length) {
        conservationBad.push(`${tag}：有 ${badMark.length} 条给分点的分值非法`);
      }

      /* 守恒 ④：拼回原始序列重算，结论必须与 structureStatus 一致 */
      const recon = implMs.splitMarkScheme([...points, ...alt], q.mark);
      if (declared && recon.status !== declared) {
        structureBad.push(`${tag}：拼回原始序列重算得 ${recon.status}，与登记的 ${declared} 不一致`);
      }
      if (declared === 'alternative-tail' && recon.main.length !== points.length) {
        structureBad.push(`${tag}：主路线 ${points.length} 条，重算得 ${recon.main.length} 条`);
      }

      if (declared === 'mismatch') {
        if (item.unresolved !== true) {
          structureBad.push(`${tag}：给分点对不上标称分值，却未登记 unresolved`);
        } else if (!String(item.unresolvedReason || '').trim()) {
          unresolvedNoReason.push(`${tag}：标了 unresolved 但没写原因`);
        } else if (plan.usable) {
          unresolvedStillUsable.push(`${tag}：标了 unresolved 却仍判可自评`);
        }
      } else if (declared && !plan.usable) {
        structureBad.push(`${tag}：结构已判定为 ${declared}，却仍判不可自评（原因 ${plan.reason}）`);
      }
    }
  }
  ok(`C2 可自评的题：自评满分 == 题面标称分值（检查 ${checked} 道，其中可自评 ${usable} 道）`, bad.length === 0, bad.slice(0, 3).join(' | '));
  ok('C3 每道解答题都有评分标准条目（没有就自评不了）', noScheme.length === 0, noScheme.slice(0, 5).join(' | '));
  ok('C4 不可自评的题必须给出可展示的原因', Object.keys(reasons).every((r) => r === 'mark-mismatch' || r === 'no-scheme'), JSON.stringify(reasons));
  ok('C5 给分点结构：必须登记 structureStatus / sourcePointCount / sourcePointTotal 三件套（不能悄悄坏着）', structureBad.length === 0, structureBad.slice(0, 3).join(' | '));
  ok('C6 分离守恒：条数/合计分值/说明完整/拼回重算一致（替代解法一条不少也不许多）', conservationBad.length === 0, conservationBad.slice(0, 3).join(' | '));
  ok('C7 unresolved 的题必须写明原因', unresolvedNoReason.length === 0, unresolvedNoReason.slice(0, 3).join(' | '));
  ok('C8 unresolved 的题仍然不许自评', unresolvedStillUsable.length === 0, unresolvedStillUsable.slice(0, 3).join(' | '));
  console.log(`  ℹ 解答题总数 ${checked}；可自评 ${usable} 道；不可自评 ${checked - usable} 道（原因：${JSON.stringify(reasons)}）`);
  if (reasons['mark-mismatch']) {
    console.log('  ℹ ⚠ 数据事实：这些题的给分点分值合计与题面标称分值对不上 ⇒ **不自评**（已登记为 unresolved）');
  }
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail > 0) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`  · ${f}`);
}
process.exit(fail === 0 ? 0 : 1);
