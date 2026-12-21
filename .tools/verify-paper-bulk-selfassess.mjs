#!/usr/bin/env node
/**
 * verify-paper-bulk-selfassess —— 「**批量抽取产物 → 站内自评链路**」的接线门禁（2026-12-18）。
 *
 * ## 为什么要有这道门禁
 *
 * 2026-12-18 实测出的真瓶颈不是「抽取覆盖率」，而是**接线**：
 * `.tools/extract-ms-mark-points-bulk.mjs` 抽出的 **2463 份**官方给分点产物
 * 落在 `src/data/paperBulkMarkPoints.json` 里，但 `src/` 全仓**零消费者**
 * ⇒ 站内真正能逐点自评的只有 33 份（22 份人工转写 + 多体系）。
 *
 * ⇒ 接线做完了，但**接线本身也要有门禁**，否则下次改抽取器/改 key 命名时
 * 会出现「产物还在、链路断了」的静默回归。
 *
 * ## 门禁做什么（判定逻辑**直接调用**共享纯函数，不读源码正则 —— AGENTS.md 规则 18）
 *
 *   A. 共享实现可加载（esbuild 打包 `src/services/paperBulkSelfAssess.ts` 后 require）
 *   B. `bulkQpKey`：ms key → qp key 的映射（构造输入）
 *   C. `bulkPaperUsable`：官方总分对账判据（构造输入）
 *   D. `bulkGroupOf`：大题号 = 小问号数字前缀（构造输入）
 *   E. `bulkUnitOf`：自评单元的 pointKind / pointReason（构造输入）
 *   F. `buildBulkSelfAssessPapers`：三道过滤（对账 / 有题面副本 / key 合法）
 *   G. **真实数据一致性**：产物里的 ok 记录 ⇄ 站内能取到的卷（逐份核对，不许静默少算）
 *   H. **入口链路**：索引里的 qp 直链 ⇒ 能解析出 key ⇒ 能出「看题 + 自评」入口
 *   I. **口径不��叉**：产物自报的 counts 与明细派生出来的数必须一致
 *
 * ## 退出码
 *
 *   0 = 全过；1 = 有断言红；2 = 环境不足（SKIP，整组不算判别力）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log(`  PASS  ${name}`);
    return true;
  }
  fail += 1;
  failures.push(name);
  console.log(`  FAIL  ${name}${extra ? ` —— ${extra}` : ''}`);
  return false;
}

function section(title) {
  console.log(`\n── ${title} ──`);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
}

/* ── A. 共享实现可加载 ───────────────────────────────────────────── */
section('A. 共享实现可加载');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-bulk-selfassess-'));

async function loadImpl(entry) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') }
  });
  const out = path.join(tmp, `${entry.replace(/[\\/]/g, '_')}.cjs`);
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  return requireRepo(out);
}

let bulk = null;
let subject = null;
try {
  bulk = await loadImpl('src/services/paperBulkSelfAssess.ts');
  subject = await loadImpl('src/services/paperSubjective.ts');
  ok('A1 paperBulkSelfAssess 打包并加载成功', !!bulk);
  ok('A2 paperSubjective 打包并加载成功', !!subject);
} catch (err) {
  ok('A1 共享实现加载', false, String((err && err.message) || err));
}

if (!bulk || !subject) {
  console.log('\n_RESULT pass=0 fail=1（共享实现加载失败，后续断言无法进行）');
  process.exit(1);
}

for (const fn of [
  'bulkPaperUsable',
  'bulkGroupOf',
  'bulkUnitOf',
  'bulkPartPoints',
  'bulkPartTotals',
  'bulkMsUrl',
  'buildBulkSelfAssessPapers',
  'listBulkSelfAssessPapers',
  'getBulkSelfAssessPaper',
  'hasBulkSelfAssessPaper',
  'parseBulkKey'
]) {
  ok(`A3 导出 ${fn} 存在且是函数`, typeof bulk[fn] === 'function');
}

/* key 映射住共享纯函数（.mjs）—— 派生脚本与客户端的产物口径靠它对齐 */
const keyMap = await import(pathToFileURL(path.join(ROOT, '.tools/lib/paper-bulk-selfassess.mjs')).href);
for (const fn of ['bulkQpKey', 'parseBulkKey']) {
  ok(`A4 共享纯函数导出 ${fn} 存在且是函数`, typeof keyMap[fn] === 'function');
}

/* ── B. ms key → qp key ─────────────────────────────────────────── */
section('B. bulkQpKey：ms key → qp key（构造输入）');
ok('B1 ms key 的角色段换成 qp', keyMap.bulkQpKey('0500_m23_ms_12') === '0500_m23_qp_12');
ok('B2 空串返回空串', keyMap.bulkQpKey('') === '');
ok('B3 不含 _ms_ 的原样返回', keyMap.bulkQpKey('9709_s24_qp_11') === '9709_s24_qp_11');
ok('B4 只换第一处角色段', keyMap.bulkQpKey('a_ms_b_ms_c') === 'a_qp_b_ms_c');

/* ── C. 官方总分对账判据 ────────────────────────────────────────── */
section('C. bulkPaperUsable：官方总分对账（构造输入）');
ok(
  'C1 对账通过 ⇒ 可用',
  bulk.bulkPaperUsable({ key: 'k', ok: true, declaredTotal: 6, partTotals: [
    { no: '1', totalMark: 2, points: 1 },
    { no: '2', totalMark: 4, points: 2 }
  ] }) === true
);
ok(
  'C2 封面总分读不到（缺失）⇒ 不可用',
  bulk.bulkPaperUsable({ key: 'k', partTotals: [{ no: '1', totalMark: 6, points: 1 }] }) === false
);
ok(
  'C3 各小问之和 ≠ 封面总分 ⇒ 不可用',
  bulk.bulkPaperUsable({ key: 'k', ok: true, declaredTotal: 6, partTotals: [
    { no: '1', totalMark: 2, points: 1 },
    { no: '2', totalMark: 2, points: 2 }
  ] }) === false
);
ok(
  'C4 封面总分读不到（0）⇒ 不可用',
  bulk.bulkPaperUsable({ key: 'k', ok: true, declaredTotal: 0, partTotals: [{ no: '1', totalMark: 0, points: 1 }] }) === false
);
ok(
  'C5 没有小问级总分 ⇒ 不可用',
  bulk.bulkPaperUsable({ key: 'k', ok: true, declaredTotal: 6, partTotals: [] }) === false
);
ok(
  'C6 各小问之和 > 封面总分 ⇒ 不可用（不许拿「≥」当对账）',
  bulk.bulkPaperUsable({ key: 'k', ok: true, declaredTotal: 6, partTotals: [
    { no: '1', totalMark: 4, points: 1 },
    { no: '2', totalMark: 4, points: 2 }
  ] }) === false
);

/* ── D. 大题号 ──────────────────────────────────────────────────── */
section('D. bulkGroupOf：大题号 = 小问号的数字前缀（构造输入）');
ok('D1 1(a)(i) → 1', bulk.bulkGroupOf('1(a)(i)') === '1');
ok('D2 3 → 3', bulk.bulkGroupOf('3') === '3');
ok('D3 12(b) → 12', bulk.bulkGroupOf('12(b)') === '12');
ok('D4 没有数字前缀 ⇒ 原样', bulk.bulkGroupOf('Total') === 'Total');

/* ── E. 自评单元 ───────────────────────────────────────────────── */
section('E. bulkUnitOf：pointKind / pointReason（构造输入）');
const recWithDetail = {
  key: '0500_m23_ms_12',
  ok: true,
  declaredTotal: 3,
  partTotals: [{ no: '1(a)', totalMark: 3, points: 2 }],
  /* ⚠ wire 形态 v3：给分点是固定三元组 `[官方码, 分值, 说明]`（2026-12-21 瘦身）。 */
  pointsDetail: [
    { no: '1(a)', totalMark: 3, points: [['M1', 2, '正确展开']] }
  ]
};
const recNoDetail = {
  key: '0500_m23_ms_13',
  ok: true,
  declaredTotal: 3,
  partTotals: [{ no: '1(a)', totalMark: 3, points: 1 }]
};
const uWith = bulk.bulkUnitOf(recWithDetail, '1(a)', 3);
const uWithout = bulk.bulkUnitOf(recNoDetail, '1(a)', 3);
ok('E1 有明细 ⇒ pointKind=code', !!uWith && uWith.pointKind === 'code');
ok('E2 有明细 ⇒ 给分点带官方码与分值', !!uWith && uWith.points.length === 1 && uWith.points[0].code === 'M1' && uWith.points[0].mark === 2);
ok('E3 无明细 ⇒ pointKind=single', !!uWithout && uWithout.pointKind === 'single');
ok(
  'E4 无明细 ⇒ 必须写明「还没拿到逐点分值」（不许说官方没逐点给分）',
  !!uWithout && /逐点分值/.test(uWithout.pointReason || '') && /官方 ms 是逐点给分的/.test(uWithout.pointReason || '')
);
/* ⚠ 2026-12-20 文案修正：整题给分的**原因**要按官方形态分说法 ——
 *   官方 ms **本来就只印到** 题级 / Part 级 / 档级（或答案表）时，不许说「官方 ms 是逐点给分的」
 *   （实测 334 份整题形态不准确）；门禁 E4b–E4d 钉住。 */
const reasonWith = (wholeForm) =>
  String((bulk.bulkUnitOf({ ...recNoDetail, wholeForm }, '1(a)', 3) || {}).pointReason || '');
const rQuestion = reasonWith('question');
const rPart = reasonWith('part');
const rBand = reasonWith('band');
const rAnswer = reasonWith('answer-table');
ok(
  'E4b wholeForm=question ⇒ 说「只印到题级」、不许说逐点给分',
  /题级/.test(rQuestion) && !/官方 ms 是逐点给分的/.test(rQuestion) && !/没拿到/.test(rQuestion),
  rQuestion
);
ok(
  'E4c wholeForm=part ⇒ 说「Part 级」；band ⇒ 说「档级」；都不许说逐点给分',
  /Part 级/.test(rPart) && !/逐点给分/.test(rPart) && /档级/.test(rBand) && !/逐点给分/.test(rBand),
  JSON.stringify([rPart, rBand])
);
ok(
  'E4d wholeForm=answer-table ⇒ 说「答案表（客观题）」；四种形态文案互不相同',
  /答案表/.test(rAnswer) && new Set([rQuestion, rPart, rBand, rAnswer]).size === 4,
  rAnswer
);
ok('E5 官方分值 ≤ 0 ⇒ 不出单元', bulk.bulkUnitOf(recNoDetail, '1(a)', 0) === null);
ok('E6 cap = 官方分值', !!uWith && uWith.cap === 3 && uWith.mark === 3);
ok('E7 大题号取自小问号', !!uWith && uWith.group === '1');

/* ⚠ 官方 ms 的第二类逐点形态：「每行一个分值」（Marks 列是裸数字，**没有给分点编号**）。
 *   官方同样是逐点给分 ⇒ 这些点必须保留（按编号过滤会把 1524 份卷退化成整题给分）。 */
const recNoCode = {
  key: '0500_m23_ms_13',
  ok: true,
  declaredTotal: 2,
  partTotals: [{ no: '1(a)', totalMark: 2, points: 2 }],
  pointsDetail: [
    { no: '1(a)', totalMark: 2, points: [['', 1, 'x = 2'], ['', 1, 'y = 3']] }
  ]
};
const uNoCode = bulk.bulkUnitOf(recNoCode, '1(a)', 2);
ok(
  'E8 官方没给编号但逐点给了分值 ⇒ 给分点必须保留（不许按编号过滤掉）',
  !!uNoCode && uNoCode.points.length === 2 && uNoCode.pointKind === 'code',
  JSON.stringify(uNoCode && uNoCode.points)
);
ok(
  'E9 官方没给编号 ⇒ 界面上要说明「官方逐点给分，只是没有编号」',
  !!uNoCode && /逐点给分/.test(uNoCode.criteria || '') && /没有给分点编号/.test(uNoCode.criteria || ''),
  uNoCode ? uNoCode.criteria : '(空)'
);
ok(
  'E10 官方给了编号 ⇒ 不加「没有编号」的说明',
  !!uWith && !/没有给分点编号/.test(uWith.criteria || '')
);

/* ── E11–E16：wire 形态 v3（三元组 + msUrl 派生）───────────────────── */
section('E11–E16. wire 形态 v3：给分点三元组 / msUrl 派生（构造输入）');
{
  /* 三元组 `[官方码, 分值, 说明]` ⇒ 逐位解码，位置不许错。 */
  const pts = bulk.bulkPartPoints(
    { key: 'k', pointsDetail: [{ no: '1(a)', points: [['M1', 2, '正确展开'], ['A1', 1, '']] }] },
    '1(a)'
  );
  ok(
    'E11 三元组解码：code/mark/text 逐位对应',
    pts.length === 2 &&
      pts[0].code === 'M1' && pts[0].mark === 2 && pts[0].text === '正确展开' &&
      pts[1].code === 'A1' && pts[1].mark === 1 && pts[1].text === '',
    JSON.stringify(pts)
  );
  /* 分值 0 的点（表头噪声）⇒ 过滤掉 */
  const zero = bulk.bulkPartPoints(
    { key: 'k', pointsDetail: [{ no: '1(a)', points: [['M1', 0, '表头噪声'], ['A1', 1, 'x']] }] },
    '1(a)'
  );
  ok('E12 三元组分值为 0 ⇒ 过滤掉（表头噪声不进勾选清单）', zero.length === 1 && zero[0].code === 'A1', JSON.stringify(zero));
  /* 官方码是空串 ⇒ 点仍要保留（官方「每行一个分值」型） */
  const noCodeTuple = bulk.bulkPartPoints(
    { key: 'k', pointsDetail: [{ no: '1(a)', points: [['', 1, 'x = 2']] }] },
    '1(a)'
  );
  ok(
    'E13 三元组官方码为空串 ⇒ 点必须保留（不许按编号过滤）',
    noCodeTuple.length === 1 && noCodeTuple[0].code === '' && noCodeTuple[0].mark === 1,
    JSON.stringify(noCodeTuple)
  );
  /* 小问总分缺省时从三元组求和 */
  const totals = bulk.bulkPartTotals({
    key: 'k',
    pointsDetail: [{ no: '1(a)', points: [['M1', 2, ''], ['A1', 1, '']] }]
  });
  ok('E14 小问总分缺省 ⇒ 从三元组分值求和（不是 0）', totals.length === 1 && totals[0].totalMark === 3, JSON.stringify(totals));
}
{
  /* msUrl 派生：产物能省字段时省，客户端照样拿得到同一个地址 */
  const explicit = bulk.bulkMsUrl({ key: 'k', qpUrl: 'https://x/0500_m23_qp_12.pdf', msUrl: 'https://x/0500_m23_ms_12.pdf' });
  ok('E15 msUrl 显式写了 ⇒ 优先用它', explicit === 'https://x/0500_m23_ms_12.pdf', explicit);
  const derived = bulk.bulkMsUrl({ key: 'k', qpUrl: 'https://x/0500_m23_qp_12.pdf' });
  ok('E16 msUrl 省略 ⇒ 由 qpUrl 派生（_qp_ → _ms_）', derived === 'https://x/0500_m23_ms_12.pdf', derived);
  const empty = bulk.bulkMsUrl({ key: 'k', qpUrl: 'https://x/0500_m23_qp_12.pdf', msUrl: '' });
  ok('E17 msUrl 显式空串 ⇒ 保持空（没有登记 ms 直链，不许派生出没登记的地址）', empty === '', empty);
}

/* ── F. 三道过滤 ───────────────────────────────────────────────── */
section('F. buildBulkSelfAssessPapers：三道过滤（构造输入）');
const REC = [
  {
    key: '0500_m23_qp_12',
    declaredTotal: 3,
    partTotals: [{ no: '1(a)', totalMark: 3 }],
    qpUrl: 'https://x/0500_m23_qp_12.pdf',
    msUrl: 'https://x/0500_m23_ms_12.pdf'
  }
];
const built = bulk.buildBulkSelfAssessPapers(REC);
ok('F1 对账通过 + 有题面副本 ⇒ 进得来', built.length === 1);
ok('F2 卷 key = qp key', built.length === 1 && built[0].key === '0500_m23_qp_12');
ok('F3 题面 URL 取自接线产物', built.length === 1 && built[0].qpUrl === 'https://x/0500_m23_qp_12.pdf');
ok('F4 评分标准 URL 取自接线产物', built.length === 1 && built[0].msUrl === 'https://x/0500_m23_ms_12.pdf');
ok(
  'F5 没有题面副本 ⇒ 不进（用户点进来啥也看不到）',
  bulk.buildBulkSelfAssessPapers([{ ...REC[0], qpUrl: '' }]).length === 0
);
ok(
  'F6 对账不过 ⇒ 不进',
  bulk.buildBulkSelfAssessPapers([
    { ...REC[0], declaredTotal: 9 }
  ]).length === 0
);
ok(
  'F7 key 形态非法 ⇒ 不进',
  bulk.buildBulkSelfAssessPapers([
    { ...REC[0], key: 'weird_qp_x' }
  ]).length === 0
);
ok(
  'F8 大题按小问号数字前缀聚合（不是每个小问一个大题）',
  built.length === 1 &&
    built[0].groups.length === 1 &&
    built[0].groups[0].no === '1' &&
    built[0].groups[0].mark === 3
);
ok('F9 时长未核实 ⇒ 0（页面不显示时长）', built.length === 1 && built[0].durationMin === 0);
ok(
  'F10 科目名已核实 ⇒ 用中文名；未核实 ⇒ 用科目号',
  built.length === 1 && built[0].subjectCode === '0500' && built[0].subjectName === '英语'
);

/* ── G. 真实数据一致性 ─────────────────────────────────────────── */
section('G. 真实数据一致性（逐份核对，不许静默少算）');
const wirePath = path.join(ROOT, 'src/data/paperBulkSelfAssess.json');
const wireDoc = readJson(wirePath);
const pointsDoc = readJson(path.join(ROOT, 'src/data/paperBulkMarkPoints.json'));
const registryDoc = readJson(path.join(ROOT, 'src/data/paperBuiltinBulk.json'));
const builtinDoc = readJson(path.join(ROOT, 'src/data/paperBuiltin.json'));
const realWire = wireDoc.papers || [];
const realRecords = pointsDoc.papers || [];
const realRegistry = [
  ...(registryDoc.items || []),
  ...(builtinDoc.items || [])
];
const realPapers = bulk.listBulkSelfAssessPapers();

/* 客户端能取到的卷数 ⇄ 接线产物里「对账通过 + 有题面副本」的份数 */
const qpKeys = new Set(realRegistry.filter((i) => i.role === 'qp').map((i) => i.key));
const expected = realRecords.filter((r) => {
  if (r.ok !== true) return false;
  if (!qpKeys.has(keyMap.bulkQpKey(r.key))) return false;
  return bulk.bulkPaperUsable({ declaredTotal: r.declaredTotal, partTotals: r.partTotals });
}).length;
ok(
  `G1 客户端能取到的卷数 == 接线产物里符合条件的份数（${realPapers.length} / ${expected}）`,
  realPapers.length === expected,
  `实际 ${realPapers.length}，期望 ${expected}`
);
ok('G2 接线的卷数 > 0（接线没断）', realPapers.length > 0, `实际 ${realPapers.length}`);

/* ⚠ 接线产物是**精简**的：审计字段不许混进来（混进来 = 完整产物进 bundle = 首屏背十几 MB） */
const ALLOWED_WIRE_FIELDS = new Set([
  'key', 'declaredTotal', 'partTotals', 'pointsDetail', 'wholeForm', 'qpUrl', 'msUrl'
]);
let strayField = 0;
let strayExample = '';
for (const rec of realWire) {
  for (const k of Object.keys(rec || {})) {
    if (ALLOWED_WIRE_FIELDS.has(k)) continue;
    strayField += 1;
    if (!strayExample) strayExample = `${rec.key}.${k}`;
  }
}
ok('G3 接线产物只含白名单字段（审计字段不许混进来）', strayField === 0, `${strayField} 个多余字段（例：${strayExample}）`);

/* ⚠ 接线产物要进 H5 bundle ⇒ 体积必须有上限（否则首屏背十几 MB） */
const wireBytes = fs.statSync(wirePath).size;
const WIRE_MAX_BYTES = 8 * 1024 * 1024;
ok(
  `G4 接线产物体积 ≤ 8 MB（进 bundle 的量；实测 ${(wireBytes / 1024 / 1024).toFixed(2)} MB）`,
  wireBytes <= WIRE_MAX_BYTES,
  `实测 ${(wireBytes / 1024 / 1024).toFixed(2)} MB`
);

/* 逐份核对：每份卷的各小问官方分值之和 == 封面声明总分 */
let badSum = 0;
let badExample = '';
for (const p of realPapers) {
  const sum = p.questions.reduce((a, q) => a + (Number(q.mark) || 0), 0);
  if (sum !== p.maxMark) {
    badSum += 1;
    if (!badExample) badExample = `${p.key}: Σ${sum} ≠ ${p.maxMark}`;
  }
}
ok('G5 每份卷的小问分值之和 == 封面总分', badSum === 0, `${badSum} 份对不上（例：${badExample}）`);

/* 每份卷都要有题面 URL（站内副本登记里的原始直链） */
const noQpUrl = realPapers.filter((p) => !p.qpUrl).length;
ok('G6 每份卷都有题面 URL', noQpUrl === 0, `${noQpUrl} 份缺`);

/* key 唯一 */
const keyList = realPapers.map((p) => p.key);
ok('G7 卷 key 不重复', new Set(keyList).size === keyList.length);

/* ── G8–G12：给分点**明细**与产物的自报口径必须一致 ─────────────────── */
const withDetail = realPapers.filter((p) => (p.questions || []).some((q) => q.pointKind === 'code'));
ok(
  `G8 有逐点给分点明细的卷，其自评单元必须是 pointKind='code'（${withDetail.length} 份）`,
  withDetail.every((p) => (p.questions || []).filter((q) => q.pointKind === 'code').length > 0)
);
const wholeOnly = realPapers.filter((p) => !(p.questions || []).some((q) => q.pointKind === 'code'));
ok(
  `G9 没有明细的卷必须是 pointKind='single' 且写明原因（${wholeOnly.length} 份）`,
  wholeOnly.every((p) =>
    (p.questions || []).every((q) => q.pointKind === 'single' && String(q.pointReason || '').length > 0)
  )
);
/* 明细里每个小问的官方总分，必须与接线产物的 partTotals 一致（两处口径不许分叉） */
const wireByKey = new Map(realWire.map((r) => [r.key, r]));
let conflict = 0;
let conflictExample = '';
for (const p of realPapers) {
  const rec = wireByKey.get(p.key);
  if (!rec) continue;
  const recParts = bulk.bulkPartTotals(rec);
  if (!recParts.length) continue;
  const byNo = new Map(recParts.map((t) => [String(t.no), Number(t.totalMark) || 0]));
  for (const q of p.questions || []) {
    const t = byNo.get(String(q.no));
    if (t === undefined) continue;
    if (t !== Number(q.mark)) {
      conflict += 1;
      if (!conflictExample) conflictExample = `${p.key} ${q.no}: 产物 ${t} vs 明细 ${q.mark}`;
    }
  }
}
ok('G10 明细的小问官方总分与产物 partTotals 逐条一致', conflict === 0, `${conflict} 条冲突（例：${conflictExample}）`);

/* 明细里每个小问的给分点分值之和，必须等于该小问的官方总分（对账落到明细层） */
let badPointSum = 0;
let badPointExample = '';
for (const p of realPapers) {
  for (const q of p.questions || []) {
    if (q.pointKind !== 'code') continue;
    const sum = (q.points || []).reduce((a, x) => a + (Number(x.mark) || 0), 0);
    if (sum !== Number(q.mark)) {
      badPointSum += 1;
      if (!badPointExample) badPointExample = `${p.key} ${q.no}: Σ${sum} ≠ ${q.mark}`;
    }
  }
}
ok(
  'G11 明细的给分点分值之和 == 该小问官方总分（逐点自评的分才对得上）',
  badPointSum === 0,
  `${badPointSum} 条对不上（例：${badPointExample}）`
);
/* 给分点必须带官方分值：没有分值的点勾了也不得分 ⇒ 不该出现在清单里
 * ⚠ 判据不是「必须有编号」—— 官方「每行一个分值」型**没有编号**（见 E8）。 */
let zeroPoint = 0;
for (const p of withDetail) {
  for (const q of p.questions || []) {
    if (q.pointKind !== 'code') continue;
    for (const pt of q.points || []) {
      if (!(Number(pt.mark) > 0)) zeroPoint += 1;
    }
  }
}
ok('G12 每个给分点都有官方分值（分值为 0 的点不许出现在清单里）', zeroPoint === 0, `${zeroPoint} 个零分给分点`);

/* ── G13–G14：接线产物瘦身 —— 有给分点的单元**省略 `totalMark`**（== Σ各给分点分值）── */
{
  /* 构造输入：详情里没写 totalMark ⇒ 必须从 points 求和（不是 0、不是猜）。 */
  const noTm = {
    key: 'k',
    declaredTotal: 3,
    pointsDetail: [{ no: '1(a)', points: [['M1', 2, ''], ['A1', 1, '']] }]
  };
  const totals = bulk.bulkPartTotals(noTm);
  ok(
    'G13 有给分点明细时省略 totalMark ⇒ 客户端从给分点求和（3 分 → 可进链路）',
    totals.length === 1 && totals[0].totalMark === 3 && bulk.bulkPaperUsable(noTm) === true,
    JSON.stringify(totals)
  );
}
{
  /* 真实产物：有给分点的单元必须都省略了 totalMark（就是各给分点之和 ⇒ 省 ~0.9 MB bundle）。 */
  let stillWrites = 0;
  for (const rec of realWire) {
    for (const d of rec.pointsDetail || []) {
      if ((d.points || []).length > 0 && d.totalMark !== undefined) stillWrites += 1;
    }
  }
  ok(
    'G14 接线产物：有给分点的单元省略 totalMark（不重复写「各给分点之和」）',
    stillWrites === 0,
    `${stillWrites} 个单元仍重复写 totalMark`
  );
}
{
  /* 真实产物：官方只印到某一级的卷必须带 wholeForm（整题给分文案按它分说法）；
   *   有逐点给分的卷不得带 wholeForm（不许把「我们抽到了」标成「官方只印到题级」）。 */
  const WF = ['question', 'part', 'band', 'answer-table'];
  const withForm = realWire.filter((r) => r.wholeForm);
  const badForm = withForm.filter(
    (r) => !WF.includes(r.wholeForm) || (r.pointsDetail || []).some((d) => (d.points || []).length > 0)
  );
  ok(
    'G15 整题形态的卷带 wholeForm（官方只印到某一级 ⇒ 文案分说法）；有逐点给分的卷不得带 wholeForm',
    withForm.length > 0 && badForm.length === 0,
    `${withForm.length} 份带 wholeForm，形状不对 ${badForm.length} 份`
  );
}

/* ── G16–G18：wire 形态 v3（真实产物：三元组 + msUrl 派生）────────────── */
{
  /* 真实产物：给分点必须全是三元组 `[官方码, 分值, 说明]` */
  let objForm = 0;
  let badTuple = 0;
  let nTuple = 0;
  for (const rec of realWire) {
    for (const d of rec.pointsDetail || []) {
      for (const p of d.points || []) {
        nTuple += 1;
        if (!Array.isArray(p)) {
          objForm += 1;
          continue;
        }
        if (p.length !== 3 || typeof p[0] !== 'string' || typeof p[1] !== 'number' || typeof p[2] !== 'string') {
          badTuple += 1;
        }
      }
    }
  }
  ok(
    `G16 真实产物的给分点全是三元组 [码,分值,说明]（${nTuple} 个）`,
    nTuple > 0 && objForm === 0 && badTuple === 0,
    `对象形态 ${objForm} 个，形状不对 ${badTuple} 个`
  );
}
{
  /* msUrl：① 省略的份数必须都能**无歧义**派生；② 客户端算出来的地址必须与登记册逐份一致 */
  const msByKey = new Map(realRegistry.filter((i) => i.role === 'ms').map((i) => [i.key, i]));
  let omitted = 0;
  let notDerivable = 0;
  let mismatch = 0;
  let mismatchExample = '';
  for (const rec of realWire) {
    const ms = msByKey.get(String(rec.key).replace('_qp_', '_ms_'));
    const registryUrl = ms ? String(ms.url || '') : '';
    if (rec.msUrl === undefined) {
      omitted += 1;
      const derived = String(rec.qpUrl || '').replace('_qp_', '_ms_');
      if (!derived || derived !== registryUrl) notDerivable += 1;
    }
    const clientUrl = bulk.bulkMsUrl(rec);
    if (clientUrl !== registryUrl) {
      mismatch += 1;
      if (!mismatchExample) mismatchExample = `${rec.key}: 客户端 ${clientUrl} vs 登记册 ${registryUrl}`;
    }
  }
  ok(
    `G17 省略 msUrl 的份数都能无歧义派生（省略 ${omitted} 份，派生不出来 ${notDerivable} 份）`,
    notDerivable === 0,
    `${notDerivable} 份派生不出来`
  );
  ok(
    'G18 客户端算出的 msUrl 与登记册的 ms 直链逐份一致',
    mismatch === 0,
    `${mismatch} 份不一致（例：${mismatchExample}）`
  );
}

/* ── H. 入口链路 ───────────────────────────────────────────────── */
section('H. 入口链路：索引里的 qp 直链 ⇒ 能出「看题 + 自评」入口');
const papersDoc = readJson(path.join(ROOT, 'src/data/papers.json'));
const cie = (papersDoc.boards || []).find((b) => b.id === 'cie');
ok('H1 索引里有 CAIE 板', !!cie);
let cieUrls = [];
if (cie) {
  for (const s of cie.subjects || []) {
    for (const u of s.units || []) {
      for (const sess of u.sessions || []) {
        if (sess.qp) cieUrls.push(sess.qp);
      }
    }
  }
}
ok('H2 CAIE 索引里有 qp 直链', cieUrls.length > 0, `${cieUrls.length} 条`);
const sample = realPapers[0];
if (sample) {
  const url = `https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/${sample.key}.pdf`;
  ok('H3 直链能解析出自评卷 key', subject.subjectiveKeyFromUrl(url) === sample.key);
  ok('H4 直链能出「看题 + 自评」入口', subject.hasSubjectivePaperUrl(url) === true);
  ok('H5 按 key 能取到卷', subject.getSubjectivePaper(sample.key) !== null);
}
const entryHits = cieUrls.filter((u) => subject.hasSubjectivePaperUrl(u)).length;
ok(
  `H6 CAIE 索引里能出入口的直链数 > 0（${entryHits} / ${cieUrls.length}）`,
  entryHits > 0
);
/* bulk 的 key 必须都能由索引直链反查得到（不然接了线也点不到） */
const bulkKeySet = new Set(realPapers.map((p) => p.key));
const reachable = [...bulkKeySet].filter((k) => subject.hasSubjectivePaperUrl(`https://x/${k}.pdf`)).length;
ok(
  `H7 bulk 卷 key 全部能由直链反查（${reachable} / ${bulkKeySet.size}）`,
  reachable === bulkKeySet.size
);

/* ── I. 口径不分叉 ─────────────────────────────────────────────── */
section('I. 口径不分叉');
const counts = pointsDoc.counts || {};
ok(
  `I1 产物自报的 answerable 与明细派生一致（${counts.answerable} / ${realRecords.filter((r) => r.ok).length}）`,
  Number(counts.answerable) === realRecords.filter((r) => r.ok).length
);
const listPapers = subject.listSubjectivePapers();
const listKeys = listPapers.map((p) => p.key);
ok('I2 自评卷列表按 key 去重（同一卷不许出现两次）', new Set(listKeys).size === listKeys.length);
ok(
  'I3 自评卷列表包含 bulk 卷',
  realPapers.every((p) => listPapers.some((x) => x.key === p.key))
);
ok(
  'I4 站内能逐点自评的卷数 = 人工 + 多体系 + bulk（口径写进产物说明）',
  listPapers.length >= realPapers.length,
  `列表 ${listPapers.length} / bulk ${realPapers.length}`
);

/* ── K. 多套解法（EITHER / OR）只留与官方分值对得上的一套 ────────────
 * ⚠ 2026-12-18 实测：官方给了两套解法时，两套的给分点**直加**就是官方分值的若干倍
 *   （9709/22 m18 1(a)：Σ=8 vs 官方 4）⇒ 站内逐点勾选会算出翻倍的假分。
 */
section('K. 多套解法：明细不得把两套解法直加');
const detailLib = await import(pathToFileURL(path.join(ROOT, '.tools/lib/ms-points-detail.mjs')).href);
ok('K0 明细纯函数可加载', typeof detailLib.toPointsDetail === 'function');
const altDetail = detailLib.toPointsDetail([
  {
    no: '1(a)',
    totalMark: 4,
    /* ⚠ 形状照**真实** ms（实测 9709/22 m18 1(a)）：只有**分支首行**的答案是
     *   `EITHER:` / `OR:` 开头，后续行是普通说明 ⇒ 分支起点只有两个。 */
    points: [
      { code: 'B1', mark: 1, answer: 'EITHER: State or imply non-modular inequality' },
      { code: 'M1', mark: 1, answer: 'Attempt solution of 3-term quadratic equation' },
      { code: 'A1', mark: 1, answer: 'Obtain critical values and no others' },
      { code: 'A1', mark: 1, answer: 'State answer' },
      { code: 'B1', mark: 1, answer: 'OR: Obtain critical value from graph' },
      { code: 'B2', mark: 2, answer: 'Obtain critical value similarly' },
      { code: 'B1', mark: 1, answer: 'State answer' }
    ]
  }
]);
const altSum = altDetail[0].points.reduce((a, x) => a + (Number(x.mark) || 0), 0);
ok(
  `K1 两套解法只留一套（直加会翻倍；本例直加=8，官方=4，实测留=${altSum}）`,
  altSum === 4,
  `留 ${altSum}`
);
/* 行尾 `… OR` 写法（实测 9709/52 m19 3(ii)）也要切 */
const altDetail2 = detailLib.toPointsDetail([
  {
    no: '3(ii)',
    totalMark: 3,
    points: [
      { code: 'B1', mark: 3, answer: 'Obtain 7.21 m s-1 OR' },
      { code: 'B1', mark: 3, answer: 'Obtain 7.2 m s-1' }
    ]
  }
]);
const altSum2 = altDetail2[0].points.reduce((a, x) => a + (Number(x.mark) || 0), 0);
ok(`K2 行尾 OR 写法也要切分支（留=${altSum2}，官方=3）`, altSum2 === 3, `留 ${altSum2}`);

/* ── 汇总 ──────────────────────────────────────────────────────── */
console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  console.log('失败断言：');
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
process.exit(0);
