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

/** 最小合法 ia-target：直接用仓库里的样本文件（与 mutations 用的是同一份 ⇒ 不会两处漂移）。
 *  路由要覆盖门禁自带 --self-test 的三个用例（library/trade/allFeatures），
 *  否则 --self-test 自己会 TypeError —— 那说明样本不够，不是门禁的问题。
 */
const iaValid = path.join(ROOT, '.tools', 'fixtures', 'ia-target-minimal.json');

/** 非法入参 ①：根本不是 IA 声明（只是个普通对象） */
const iaBad = w('ia-bad.json', { foo: 1 });

/** 非法入参 ②：把「采集产物」当 ia-target 传（数组形状） */
const iaCaptureLike = w('ia-capture-like.json', [{ page: 'demo', metrics: { firstScreen: { clickables: 1 } } }]);

/** 合成采集产物：buildSnapshot 要的是「每页含 metrics.firstScreen 与 metrics.clickables」。
 *  2026-12-06 起采集文件必须是 {_meta, pages}：_meta 要写来源 / 采集时间 / 构建指纹 / 真实页。 */
const captureMeta = {
  source: 'real-capture',
  capturedAt: '2026-12-06T09:35:53.499Z',
  build: {
    head: '7073e6ba2dc255f93deca4b61fa279d26dfca965',
    inputsHash: '2b1f495e86bd18fb08b31d1f315c57c3b304d4f67a2669d5c76582093c2375b9',
    srcHash: '45af40d9669596775db4e5a88e75cd8e7cf5b152f1f38ba134c22d5ebfd8dde2',
    builtAt: '2026-12-06T08:21:25.410Z'
  },
  realPages: ['demo']
};
const demoPage = {
  page: 'demo',
  source: 'real-capture',
  metrics: {
    firstScreen: { clickables: 2 },
    clickables: [
      { first: true, y: 0, h: 40, sel: 'index-module__a___hash' },
      { first: true, y: 40, h: 30, sel: 'index-module__b___hash' }
    ]
  }
};
const capture = { _meta: captureMeta, pages: [demoPage] };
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
  assert('非法 ia-target ⇒ 报「内容不合法」', /内容不合法/.test(r.out), r.out.slice(0, 200));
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
  assert('--self-test 喂非法 ia-target ⇒ 报「内容不合法」', /内容不合法/.test(r.out), r.out.slice(0, 200));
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

// ── 4b. 采集来源守护：缺 _meta / 声明反推 / 缺构建指纹 ⇒ 必须非零退出 ──────
{
  const noMeta = w('cap-no-meta.json', [demoPage]);
  const r = runGate([`--capture=${noMeta}`, `--snapshot=${snapGood}`, iaValid]);
  assert('采集文件缺 _meta（裸数组）⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('采集文件缺 _meta ⇒ 说清「缺少 _meta」', /缺少 _meta/.test(r.out), r.out.slice(0, 300));
}
{
  const reverse = w('cap-reverse.json', { ...capture, _meta: { ...captureMeta, source: '由快照反推重建' } });
  const r = runGate([`--capture=${reverse}`, `--snapshot=${snapGood}`, iaValid]);
  assert('_meta.source=「由快照反推」⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('_meta.source=「由快照反推」⇒ 说清「反推/派生」', /反推|派生/.test(r.out), r.out.slice(0, 300));
}
{
  const noBuild = w('cap-no-build.json', { ...capture, _meta: { ...captureMeta, build: {} } });
  const r = runGate([`--capture=${noBuild}`, `--snapshot=${snapGood}`, iaValid]);
  assert('_meta 缺构建指纹 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('_meta 缺构建指纹 ⇒ 说清 head / inputsHash', /head/.test(r.out) && /inputsHash/.test(r.out), r.out.slice(0, 300));
}
{
  const noReal = w('cap-no-real.json', { ...capture, _meta: { ...captureMeta, realPages: [] } });
  const r = runGate([`--capture=${noReal}`, `--snapshot=${snapGood}`, iaValid]);
  assert('_meta.realPages 为空 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('_meta.realPages 为空 ⇒ 说清 realPages', /realPages/.test(r.out), r.out.slice(0, 300));
}
{
  const badTime = w('cap-bad-time.json', { ...capture, _meta: { ...captureMeta, capturedAt: 'not-a-date' } });
  const r = runGate([`--capture=${badTime}`, `--snapshot=${snapGood}`, iaValid]);
  assert('_meta.capturedAt 非法 ⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('_meta.capturedAt 非法 ⇒ 说清 capturedAt', /capturedAt/.test(r.out), r.out.slice(0, 300));
}
{
  const fixtureNoNote = w('cap-fixture-no-note.json', {
    _meta: { ...captureMeta, realPages: ['demo'] },
    pages: [{ page: 'demo', source: 'fixture/demo', metrics: demoPage.metrics }]
  });
  const r = runGate([`--capture=${fixtureNoNote}`, `--snapshot=${snapGood}`, iaValid]);
  assert('页级 fixture/demo 未写「尚未真实采集」⇒ 非零退出', r.code !== 0, `实际 ${r.code}`);
  assert('页级 fixture/demo 缺说明 ⇒ 说清「尚未真实采集」', /尚未真实采集/.test(r.out), r.out.slice(0, 300));
}

// ── 5. --self-test 正常路径 ──────────────────────────────────────────────
{
  const r = runGate(['--self-test', iaValid]);
  assert('--self-test + 合法 ia-target ⇒ 退出码 0', r.code === 0, `实际 ${r.code}：${r.out.slice(0, 300)}`);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\nPASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条）`);
process.exit(fail ? 1 : 0);
