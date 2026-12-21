#!/usr/bin/env node
/**
 * selfcheck-multi-gap.mjs —— **一次性自检**：多体系缺口文件 / 进度账本 / runId 一致性 / 发布预检可见性。
 *
 * ## 它验什么（2026-12-14）
 *
 *   ① 抓取器真的写出 `dist/papers/multi-missing.json`，字段齐全，失败条目带 `stage`；
 *   ② 抓取器真的写出 `dist/papers/multi-progress.json`（增量落盘的进度账本）；
 *   ③ `manifest-multi.json` / `multi-missing.json` / `multi-progress.json` 里的 **runId 是同一个**；
 *   ④ 失败**不落盘**（没有半成品原件、没有残留的扫描临时件）；
 *   ⑤ 发布预检（`deploy-gh-pages.mjs`）看得见多体系的缺口 ⇒ 有缺口就拒绝发布。
 *
 * ## 为什么不用真实源站做样本
 *
 * 源站在本机**不稳定**（papacambridge / edemat 实测不可达）⇒ 用真实源站当样本 =
 * 自检结果随网络漂移 ⇒ 自检就不可信了。
 * ⇒ 这里的两个场景都是**确定性**的：
 *   · 场景 A（网络类）：`--http-timeout-ms 1` ⇒ 任何请求都必然超时 ⇒ stage=http；
 *   · 场景 B（数据类）：本地起一个 HTTP 服务返回 HTML（不是 PDF）⇒ stage=magic。
 *
 * ## 副作用控制
 *
 * 所有产物都写在**系统临时目录**里（不进仓库、不碰 `dist/`），跑完即删。
 * 抓取器全程用 `--out <临时目录>` ⇒ 仓库里的 `dist/papers` 一个字节都不会动。
 *
 * 用法：
 *   node .tools/selfcheck-multi-gap.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { writeStamp } = require('./lib/build-inputs.js');
const { resolveGit } = require('./lib/git.cjs');

const ROOT = path.resolve(import.meta.dirname, '..');
const TOOLS = path.join(ROOT, '.tools');
const FETCHER = path.join(TOOLS, 'fetch-paper-builtin-multi.mjs');
const DEPLOY = path.join(TOOLS, 'deploy-gh-pages.mjs');
const NODE = process.execPath;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-gap-selfcheck-'));
let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}
function section(t) {
  console.log(`\n── ${t} ──`);
}
function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}
function run(args, cwd) {
  const r = spawnSync(NODE, args, { cwd, encoding: 'utf8', timeout: 120000 });
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}
/**
 * 异步跑子进程。
 * ⚠️ 场景 B 里的本地 HTTP 服务就在**本进程**里 ⇒ 必须用异步版本：
 *   `spawnSync` 会阻塞父进程的事件循环 ⇒ 父进程没法应答子进程的请求 ⇒ 死锁（实测挂住 >2 分钟）。
 */
function runAsync(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(NODE, args, { cwd });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, 120000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: String(out).trim(), err: String(err).trim() });
    });
  });
}
function cleanup() {
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* Windows 上偶发占用，不阻塞结论 */
  }
}

/** 已知 stage 取值（与抓取器里的定义一致） */
const STAGES = new Set(['http', 'parse', 'magic', 'size', 'license-scan', 'hash', 'write']);

/* ══════════════ 场景 A：网络类失败（确定性超时）══════════════ */
section('场景 A：网络类失败（--http-timeout-ms 1 ⇒ 必然超时）');
{
  const out = path.join(TMP, 'a');
  const r = run(
    [FETCHER, '--out', out, '--only', 'edexcel_maths_D1_2606_qp', '--http-timeout-ms', '1'],
    ROOT
  );
  const papers = path.join(out, 'papers');
  const gapFile = path.join(papers, 'multi-missing.json');
  const progFile = path.join(papers, 'multi-progress.json');
  const manFile = path.join(papers, 'manifest-multi.json');

  check('抓取器因有失败而 exit 1', r.code === 1, `exit=${r.code} ${r.err.slice(0, 200)}`);
  check('multi-missing.json 已写出', fs.existsSync(gapFile), gapFile);
  check('multi-progress.json 已写出', fs.existsSync(progFile), progFile);
  check('manifest-multi.json 已写出', fs.existsSync(manFile), manFile);

  if (fs.existsSync(gapFile)) {
    const gap = readJson(gapFile);
    check('缺口清单有 runId', typeof gap.runId === 'string' && gap.runId.length > 0, String(gap.runId));
    check('缺口清单有 startedAt / finishedAt', !!gap.startedAt && !!gap.finishedAt);
    check('缺口清单有 plan / ok / skipped', Number.isFinite(gap.plan) && Number.isFinite(gap.ok) && Number.isFinite(gap.skipped));
    check('缺口清单有 network / data 两类计数', Number.isFinite(gap.network) && Number.isFinite(gap.data));
    check('缺口清单的 failed 是数组且非空', Array.isArray(gap.failed) && gap.failed.length > 0, `failed=${(gap.failed || []).length}`);
    const f0 = (gap.failed || [])[0] || {};
    check(
      '失败条目含 key / role / board / sourceUrl / stage / error',
      ['key', 'role', 'board', 'sourceUrl', 'stage', 'error'].every((k) => f0[k] !== undefined && f0[k] !== ''),
      JSON.stringify(f0)
    );
    check('stage 取值合法', STAGES.has(f0.stage), String(f0.stage));
    check('本例是网络类（stage=http）', f0.stage === 'http', String(f0.stage));
    check('network + data === failed 条数', gap.network + gap.data === gap.failed.length, `network=${gap.network} data=${gap.data} failed=${gap.failed.length}`);
    check('network === stage=http 的条数', gap.network === gap.failed.filter((x) => x.stage === 'http').length);
  }
  if (fs.existsSync(progFile)) {
    const p = readJson(progFile);
    check('进度账本含 runId / startedAt / done / ok / skipped / failed / keys',
      ['runId', 'startedAt', 'done', 'ok', 'skipped', 'failed', 'keys'].every((k) => p[k] !== undefined));
    check('进度账本是数组 keys 且长度 === done', Array.isArray(p.keys) && p.keys.length === p.done, `keys=${(p.keys || []).length} done=${p.done}`);
    check('进度账本记到了本轮处理过的 key', (p.keys || []).includes('edexcel_maths_D1_2606_qp'), JSON.stringify(p.keys));
    check('进度账本状态是 finished', p.status === 'finished', String(p.status));
  }
  if (fs.existsSync(gapFile) && fs.existsSync(manFile) && fs.existsSync(progFile)) {
    const gap = readJson(gapFile);
    const man = readJson(manFile);
    const prog = readJson(progFile);
    check('runId：manifest-multi.json === multi-missing.json', man.runId === gap.runId, `${man.runId} vs ${gap.runId}`);
    check('runId：multi-progress.json === multi-missing.json', prog.runId === gap.runId, `${prog.runId} vs ${gap.runId}`);
  }
  /* 失败不落盘 */
  check('失败没有留下原件（qp.pdf 不存在）', !fs.existsSync(path.join(papers, 'edexcel_maths_D1_2606_qp', 'qp.pdf')));
  check('失败没有留下许可扫描临时件', !fs.existsSync(path.join(papers, '.scan-edexcel_maths_D1_2606_qp.pdf')));
  check('锁文件已释放', !fs.existsSync(path.join(papers, '.fetch-builtin-multi.lock')));
}

/* ══════════════ 场景 B：数据类失败（魔数不对）+ 自定义计划 ═══════════════ */
section('场景 B：数据类失败（本地 HTTP 返回 HTML ⇒ stage=magic）');
{
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><body>this is not a pdf</body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const out = path.join(TMP, 'b');
  const planFile = path.join(TMP, 'plan-b.json');
  fs.writeFileSync(
    planFile,
    JSON.stringify(
      {
        policy: { allowedHosts: [`127.0.0.1:${port}`], licenseScan: '自检用' },
        items: [
          {
            key: 'local_magic_1',
            board: 'local',
            subjectId: 'selftest',
            role: 'qp',
            kind: 'pdf',
            sourceUrl: `http://127.0.0.1:${port}/not-a-paper.pdf`,
            sourceHost: `127.0.0.1:${port}`,
            path: 'papers/local_magic_1/qp.pdf'
          }
        ]
      },
      null,
      2
    ) + '\n',
    'utf8'
  );

  const r = await runAsync([FETCHER, '--out', out, '--plan', planFile], ROOT);
  /* ⚠️ 必须先 closeAllConnections()：fetch 走 keep-alive，光 close() 会一直等连接归零（挂住）。 */
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));

  const papers = path.join(out, 'papers');
  const gapFile = path.join(papers, 'multi-missing.json');
  check('抓取器因有失败而 exit 1', r.code === 1, `exit=${r.code} ${r.err.slice(0, 200)}`);
  check('multi-missing.json 已写出', fs.existsSync(gapFile), gapFile);
  if (fs.existsSync(gapFile)) {
    const gap = readJson(gapFile);
    const f0 = (gap.failed || [])[0] || {};
    check('本例是数据类（stage=magic）', f0.stage === 'magic', String(f0.stage));
    check('数据类计入 data 而不计入 network', gap.data === 1 && gap.network === 0, `network=${gap.network} data=${gap.data}`);
    check('失败条目带 board / role / key', f0.key === 'local_magic_1' && f0.board === 'local' && f0.role === 'qp', JSON.stringify(f0));
  }
  check('失败没有留下原件', !fs.existsSync(path.join(papers, 'local_magic_1', 'qp.pdf')));
  check('失败没有留下暂存目录', !fs.existsSync(path.join(papers, 'local_magic_1', '.staging')));
}

/* ══════════════ 场景 C：发布预检看得见多体系缺口 ═══════════════ */
section('场景 C：deploy-gh-pages.mjs 的 GAP_FILES 看得见多体系缺口');
{
  /** 造一个最小可发布的项目（真脚本 + 它 require 的两个 lib + 最小源码树） */
  function makeFixture(label, withGap) {
    const base = path.join(TMP, `c-${label}`);
    const proj = path.join(base, 'proj');
    fs.mkdirSync(path.join(proj, '.tools', 'lib'), { recursive: true });
    for (const f of ['git.cjs', 'build-inputs.js']) {
      fs.copyFileSync(path.join(TOOLS, 'lib', f), path.join(proj, '.tools', 'lib', f));
    }
    fs.copyFileSync(DEPLOY, path.join(proj, '.tools', 'deploy-gh-pages.mjs'));
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'gap-fixture', version: '0.0.0', private: true }) + '\n');
    fs.mkdirSync(path.join(proj, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'src', 'index.ts'), 'export default 1;\n');
    /* 判「本版源码有站内副本功能」的登记文件 */
    fs.writeFileSync(path.join(proj, 'src', 'data', 'paperSourcePairs.json'), JSON.stringify({ version: 1, pairs: [] }));

    const dist = path.join(proj, 'dist');
    fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><html><body><div id="app"></div><script src="js/app.abc123.js"></script></body></html>\n');
    fs.writeFileSync(path.join(dist, 'js', 'app.abc123.js'), 'console.log("fixture");\n');
    fs.mkdirSync(path.join(dist, 'api'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'api', 'hotspot.json'), JSON.stringify({ updatedAt: new Date().toISOString(), items: [] }));
    fs.mkdirSync(path.join(dist, 'papers', 'x'), { recursive: true });
    fs.writeFileSync(path.join(dist, 'papers', 'manifest.json'), JSON.stringify({ version: 1, runId: 'fixture-run', assets: {} }, null, 2) + '\n');
    fs.writeFileSync(path.join(dist, 'papers', 'x', 'qp.pdf'), '%PDF-fixture');
    if (withGap) {
      fs.writeFileSync(
        path.join(dist, 'papers', 'multi-missing.json'),
        JSON.stringify(
          {
            version: 1,
            runId: 'fixture-gap-run',
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
            plan: 1,
            ok: 0,
            skipped: 0,
            network: 1,
            data: 0,
            failed: [{ key: 'x_y_1_2606_qp', role: 'qp', board: 'edexcel', sourceUrl: 'https://example.com/a.pdf', stage: 'http', error: '读取超时' }]
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
    }
    /* 发布预检的「发布树预演」要真的跑 git（read-tree）⇒ fixture 必须是个 git 仓库 */
    const git = resolveGit();
    if (!git) throw new Error('找不到 git（设 GIT_BIN 或修 PATH）');
    const g = (args) => {
      const r = spawnSync(git, args, { cwd: proj, encoding: 'utf8' });
      if (r.status !== 0) {
        throw new Error(`git ${args.join(' ')} 失败：${(r.stderr || r.stdout || '').trim()}`);
      }
    };
    g(['init', '-q']);
    writeStamp(dist, proj);
    g(['add', '-A']);
    g([
      '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture'
    ]);
    return proj;
  }

  const withGap = makeFixture('gap', true);
  const r1 = run([path.join(withGap, '.tools', 'deploy-gh-pages.mjs'), '--check-only'], withGap);
  check('有 multi-missing.json 时拒绝发布（exit 1）', r1.code === 1, `exit=${r1.code} ${r1.out.slice(0, 300)}`);
  check('错误信息点名 multi-missing.json', r1.err.includes('multi-missing.json'), r1.err.slice(0, 400));
  check('错误信息说明产物不完整', r1.err.includes('不完整'), r1.err.slice(0, 400));
  check('错误信息打印出结构化明细（不是 [object Object]）',
    r1.err.includes('x_y_1_2606_qp') && !r1.err.includes('[object Object]'), r1.err.slice(0, 400));

  const noGap = makeFixture('nogap', false);
  const r2 = run([path.join(noGap, '.tools', 'deploy-gh-pages.mjs'), '--check-only'], noGap);
  check('没有 multi-missing.json 时预检通过（对照：拦截确实来自缺口文件）', r2.code === 0, `exit=${r2.code} ${r2.err.slice(0, 400)}`);
}

/* ── 收尾 ── */
console.log(`\n自检：PASS ${pass} / FAIL ${fail}`);
for (const f of failures) console.log(`  ✗ ${f}`);
cleanup();
process.exit(fail === 0 ? 0 : 1);
