#!/usr/bin/env node
/**
 * test-page-density.mjs —— 门禁自身的黑盒回归测试（G-density 的自测）。
 * 退出码：0 全绿；1 有失败；2 harness 出错。
 *
 * 为什么需要它（2026-12-05 复验发现）：
 *   verify-page-density.mjs 是「判定门禁」。它的失败模式**不是**「判红」，而是**假绿**：
 *     N-1 入参不校验 ⇒ 传任意 JSON 都「页数 0 / 失败 0 / exit 0」；
 *     N-2 只认 `--k=v` ⇒ `--k v` 被静默忽略 ⇒ 快照比对不跑也不报错。
 *   这两条都不会让门禁自己变红，只会让它**假装通过** ⇒ 必须由外部用例盯住。
 *   所以本文件按「退出码」判定：非法输入、缺值、漂移都必须**非零退出**。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, '.tools', 'verify-page-density.mjs');

let pass = 0;
let fail = 0;
function assert(name, cond, extra) {
  if (cond) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.log(`  FAIL  ${name}${extra ? ' —— ' + extra : ''}`); }
}

/** 跑一次门禁，返回退出码与合并输出。 */
function runGate(args) {
  const r = spawnSync(process.execPath, [GATE, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  if (r.error) throw r.error;
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
}

// ── 临时素材 ───────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'page-density-'));
const w = (name, obj) => {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  return p;
};

/** 最小合法 ia-target：四页、全部达标 ⇒ 门禁应 exit 0。
 *  路由要覆盖门禁自带 --self-test 的三个用例（library/trade/allFeatures），
 *  否则 --self-test 自己会 TypeError —— 那说明 fixture 不够，不是门禁的问题。
 */
const iaValid = w('ia-valid.json', {
  budget: {
    firstScreenChars: 200,
    firstScreenClickables: 12,
    exceptions: [
      {
        route: 'pages/allFeatures/index',
        why: '新页首屏按功能宫格铺开，属于入口型页面，另行登记额度',
        firstScreenClickables: 3
      }
    ]
  },
  tabBarDelta: { current: [] },
  densityBaseline: {
    values: {
      'pages/demo/index': { chars390: 100, clickables390: 5, clickablesTotal390: 5 },
      'pages/library/index': { chars390: 100, clickables390: 5, clickablesTotal390: 5 },
      'pages/trade/index': { chars390: 100, clickables390: 12, clickablesTotal390: 12 }
    }
  },
  pages: [
    { route: 'pages/demo/index', status: 'existing' },
    { route: 'pages/library/index', status: 'existing' },
    { route: 'pages/trade/index', status: 'existing' },
    { route: 'pages/allFeatures/index', status: 'new' }
  ],
  notFixedByNewPages: [],
  mergeAllowance: { items: [] }
});

/** 非法入参 ①：根本不是 IA 声明（只是个普通对象） */
const iaBad = w('ia-bad.json', { foo: 1 });

/** 非法入参 ②：把「采集产物」当 ia-target 传（数组形状） */
const iaCaptureLike = w('ia-capture-like.json', [{ page: 'demo', metrics: { firstScreen: { clickables: 1 } } }]);

/** 合成采集产物：buildSnapshot 要的是「每页含 metrics.firstScreen 与 metrics.clickables」的数组 */
const capture = [
  {
    page: 'demo',
    metrics: {
      firstScreen: { clickables: 2 },
      clickables: [
        { first: true, y: 0, h: 40, sel: 'index-module__a___hash' },
        { first: true, y: 40, h: 30, sel: 'index-module__b___hash' }
      ]
    }
  }
];
const capPath = w('cap.json', capture);
/** 与采集一致的快照（键序必须与 buildSnapshot 产出完全一致，否则 diff 恒红） */
const snapGood = w('snap-good.json', {
  viewport: '390x844',
  pages: {
    demo: {
      firstScreenClickables: 2,
      blocks: [
        { order: 0, name: 'a', height: 40, clickables: 1 },
        { order: 1, name: 'b', height: 30, clickables: 1 }
      ]
    }
  }
});
/** 故意漂移一个像素 ⇒ 快照比对必须失败 */
const snapBad = w('snap-bad.json', {
  viewport: '390x844',
  pages: {
    demo: {
      firstScreenClickables: 2,
      blocks: [
        { order: 0, name: 'a', height: 41, clickables: 1 },
        { order: 1, name: 'b', height: 30, clickables: 1 }
      ]
    }
  }
});
const snapMissing = path.join(tmp, 'snap-not-exist.json');

// ── 1. 正常路径：合法 ia-target ⇒ exit 0 ─────────────────────────────────
{
  const r = runGate([iaValid]);
  assert('合法 ia-target ⇒ 退出码 0', r.code === 0, `实际 ${r.code}：${r.out.slice(0, 200)}`);
}

// ── 2. N-1 守护：非法输入必须非零退出 ────────────────────────────────────
{
  const r = runGate([iaBad]);
  assert('非法 ia-target（普通对象）⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('非法 ia-target ⇒ 报「形状不对」', /形状不对/.test(r.out), r.out.slice(0, 200));
  assert('非法 ia-target ⇒ 优雅报错（不是崩溃）', !/TypeError|Cannot read|is not a function/.test(r.out), r.out.slice(0, 200));
}
{
  const r = runGate([iaCaptureLike]);
  assert('把采集产物当 ia-target ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('把采集产物当 ia-target ⇒ 不是「页数 0 全绿」', !/页数 0；/.test(r.out), r.out.slice(0, 200));
  assert('把采集产物当 ia-target ⇒ 优雅报错（不是崩溃）', !/TypeError|Cannot read|is not a function/.test(r.out), r.out.slice(0, 200));
}
{
  const r = runGate(['--self-test', iaBad]);
  assert('--self-test 喂非法 ia-target ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  // 只看退出码不够：崩在 TypeError 上也是非零 ⇒ 必须同时要求「说清形状不对」。
  assert('--self-test 喂非法 ia-target ⇒ 报「形状不对」', /形状不对/.test(r.out), r.out.slice(0, 200));
  assert('--self-test 喂非法 ia-target ⇒ 优雅报错（不是崩溃）', !/TypeError|Cannot read|is not a function/.test(r.out), r.out.slice(0, 200));
}

// ── 3. N-2 守护：空格写法与等号写法都要生效 ─────────────────────────────
{
  const r = runGate([`--capture=${capPath}`, `--snapshot=${snapGood}`, iaValid]);
  assert('--capture=<path> 等号写法 ⇒ 退出码 0', r.code === 0, `实际 ${r.code}：${r.out.slice(0, 200)}`);
  assert('--capture=<path> ⇒ 真的跑了快照比对', /快照一致/.test(r.out), r.out.slice(0, 200));
}
{
  const r = runGate(['--capture', capPath, `--snapshot=${snapGood}`, iaValid]);
  assert('--capture <path> 空格写法 ⇒ 退出码 0', r.code === 0, `实际 ${r.code}：${r.out.slice(0, 200)}`);
  assert('--capture <path> 空格写法 ⇒ 真的跑了快照比对', /快照一致/.test(r.out), r.out.slice(0, 200));
}
{
  const r = runGate(['--capture', capPath, `--snapshot=${snapBad}`, iaValid]);
  assert('--capture <path> 空格写法 + 漂移快照 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
}

// ── 4. 缺值 / 缺文件 ⇒ 必须非零退出，不能静默跳过 ───────────────────────
{
  const r = runGate(['--capture', `--snapshot=${snapGood}`, iaValid]);
  assert('--capture 缺取值 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('--capture 缺取值 ⇒ 说清「缺少取值」', /缺少取值/.test(r.out), r.out.slice(0, 200));
}
{
  const r = runGate([`--capture=${capPath}`, `--snapshot=${snapMissing}`, iaValid]);
  assert('快照文件不存在 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('快照文件不存在 ⇒ 说清「缺快照」', /缺快照/.test(r.out), r.out.slice(0, 200));
}

// ── 5. --self-test 正常路径 ──────────────────────────────────────────────
{
  const r = runGate(['--self-test', iaValid]);
  assert('--self-test + 合法 ia-target ⇒ 退出码 0', r.code === 0, `实际 ${r.code}：${r.out.slice(0, 300)}`);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条）`);
process.exit(fail ? 1 : 0);
