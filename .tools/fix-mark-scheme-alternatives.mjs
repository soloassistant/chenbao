#!/usr/bin/env node
/**
 * fix-mark-scheme-alternatives.mjs —— 把评分标准里混入的**替代解法给分点**与主路线分开。
 *
 * ## 为什么需要它（实测，2026-12-08）
 *
 * 站内那份 Edexcel 卷（纯数 1 · 2019-06）的评分标准是转写来的，转写时把
 * 「Alternative …」的替代解法路线也当成了给分点 ⇒ 给分点合计比题面标称分值多
 * （第 2 题 11 ≠ 5、第 6 题 11 ≠ 7、第 7 题 19 ≠ 10、第 8 题 11 ≠ 9、第 10 题 17 ≠ 10）。
 * 自评守卫（`src/services/paperSelfAssess.ts`）因此把这 6 道题全部判为不可自评。
 *
 * ## 怎么修（可机器判定，不是拍脑袋）
 *
 * 判定逻辑只有一份：`src/data/paperMarkScheme.ts` 的 `splitMarkScheme()`。
 *   · 给分点合计 == 题面标称分值 ⇒ 原样（`consistent`）；
 *   · 存在**第一个**分值前缀和 == 题面标称分值的前缀 ⇒ 主路线 = 该前缀，
 *     其余是**替代解法**（`alternative-tail`）⇒ 主路线入库，
 *     **替代解法原样保留**在 `alternativePoints` 里（不丢数据）；
 *   · 都不成立 ⇒ `mismatch` ⇒ **未能核实**，显式登记 `unresolved`，
 *     保持「不自评」（实测：第 9 题合计 6 分 < 标称 7 分，疑似有 2 分点，无原始 PDF 可查）。
 *
 * ## 为什么要写「溯源字段」（sourcePointCount / sourcePointTotal / structureStatus）
 *
 * 分离完之后，`points` 的合计就等于标称分值了 —— 这意味着门禁**没法**再从数据本身
 * 看出「替代解法有没有被悄悄删掉」。所以分离时必须把**分离前**的事实记下来：
 *
 *   · `sourcePointCount` —— 分离前的给分点**条数**（守恒：points + alternativePoints 必须等于它）
 *   · `sourcePointTotal` —— 分离前的给分点**合计分值**
 *   · `structureStatus`  —— 分离前判定出来的三态结论
 *
 * 有了这三个字段，门禁就能做一条**有判别力**的守恒校验：
 * 把 `points` 与 `alternativePoints` 拼回原始序列，重新跑同一条 `splitMarkScheme()`，
 * 结果必须与 `structureStatus` 一致 ⇒ 少一条、多一条、串位都会红。
 *
 * ⚠️ **幂等**：已写过溯源字段的条目不再重算（否则第二次运行会把「原条数」覆盖成
 *    主路线条数，溯源就废了）。已处理过的条目只做**守恒校验**，不通过即退出不写盘。
 *
 * ## 用法
 *
 *   node .tools/fix-mark-scheme-alternatives.mjs [--dry-run]
 *
 * ⚠️ 写盘前做「原样往返自检」（indent 2 + CRLF）：序列化回去必须与原文逐字相同，
 *    否则不写（避免把整份 store 重排成巨大 diff）。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STORE = path.join(ROOT, 'src', 'data', 'paperStructures.json');
const DRY_RUN = process.argv.includes('--dry-run');

/* ── 加载共享实现（与门禁同一条判定路径）──────────────────────────── */

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fix-mark-scheme-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/data/paperMarkScheme.ts')],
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

/* ── 读 store ──────────────────────────────────────────────────────── */

const storeRaw = fs.readFileSync(STORE, 'utf8');
const store = JSON.parse(storeRaw.replace(/^\uFEFF/, ''));
if (!Array.isArray(store.papers)) {
  console.error('✗ store.papers 不是数组 ⇒ 不写盘。');
  process.exit(3);
}

const changes = [];
const annotated = [];
/** 改之前先自检序列化风格（拿**未改动**的 store 比：改了再比当然不相等） */
const EOL = storeRaw.includes('\r\n') ? '\r\n' : '\n';
const serialize = (obj) => JSON.stringify(obj, null, 2).replace(/\n/g, EOL) + EOL;
if (serialize(store) !== storeRaw.replace(/^\uFEFF/, '')) {
  console.error('✗ store 的序列化风格与原文件不一致（往返自检失败）⇒ 不写盘（避免整份文件被重排）。');
  process.exit(3);
}

for (const p of store.papers) {
  const qMap = new Map((p.questions || []).map((q) => [String(q.no), q]));
  for (const m of p.markScheme || []) {
    const q = qMap.get(String(m.no));
    if (!q) continue;
    /* 只处理**主观题**（MC 卷的 ms 条目就是一行答案，不涉及给分点结构） */
    if (q.kind !== 'written') continue;

    const points = Array.isArray(m.points) ? m.points : [];
    const alt = Array.isArray(m.alternativePoints) ? m.alternativePoints : [];

    /* 已处理过 ⇒ 只做守恒校验，不重算溯源（重算会把「原条数」覆盖成主路线条数） */
    if (Number.isFinite(m.sourcePointCount)) {
      const kept = points.length + alt.length;
      if (kept !== m.sourcePointCount) {
        console.error(
          `✗ ${p.title} 第 ${m.no} 题：给分点条数守恒校验失败 —— ` +
            `points ${points.length} + alternativePoints ${alt.length} = ${kept} ` +
            `≠ sourcePointCount ${m.sourcePointCount} ⇒ 不写盘（数据已漂移，需人工核对）。`
        );
        process.exit(4);
      }
      continue;
    }

    const split = impl.splitMarkScheme(points, q.mark);

    /* 溯源：先记下「分离前」的事实，再改数据 */
    m.sourcePointCount = points.length;
    m.sourcePointTotal = impl.markPointSum(points);
    m.structureStatus = split.status;

    if (split.status === 'alternative-tail') {
      changes.push({
        paper: p.title,
        no: String(m.no),
        kind: 'separated',
        before: points.length,
        after: split.main.length,
        dropped: split.alternatives.length,
        reason: split.reason
      });
      m.points = split.main;
      m.alternativePoints = split.alternatives;
      delete m.unresolved;
      delete m.unresolvedReason;
    } else if (split.status === 'mismatch') {
      changes.push({
        paper: p.title,
        no: String(m.no),
        kind: 'unresolved',
        before: points.length,
        after: points.length,
        dropped: 0,
        reason: split.reason
      });
      m.unresolved = true;
      m.unresolvedReason = split.reason;
    } else {
      delete m.unresolved;
      delete m.unresolvedReason;
      if (m.alternativePoints) delete m.alternativePoints;
      annotated.push({ paper: p.title, no: String(m.no), points: points.length, total: m.sourcePointTotal });
    }
  }
}

/* ── 汇总（数字全部派生，不手写）───────────────────────────────────── */

const separated = changes.filter((c) => c.kind === 'separated');
const unresolved = changes.filter((c) => c.kind === 'unresolved');
const droppedTotal = separated.reduce((s, c) => s + c.dropped, 0);
console.log(
  `给分点结构复核：分离替代解法 ${separated.length} 题（剔除 ${droppedTotal} 条替代解法给分点）；` +
    `仍未能核实 ${unresolved.length} 题；标注溯源 ${annotated.length} 题`
);
for (const c of changes) {
  console.log(`  · [${c.kind}] ${c.paper} 第 ${c.no} 题：${c.reason}`);
}

/* ── 写盘（原样往返自检在改动**之前**已做过）────────────────────────── */

if (DRY_RUN) {
  console.log('\n--dry-run：不写盘。');
  process.exit(0);
}
if (!changes.length && !annotated.length) {
  console.log('\n✓ 无需修改（所有给分点结构已自洽且已标注溯源）。');
  process.exit(0);
}
fs.writeFileSync(STORE, serialize(store), 'utf8');
console.log(`\n✓ 已写入 ${STORE}`);
fs.rmSync(tmp, { recursive: true, force: true });
