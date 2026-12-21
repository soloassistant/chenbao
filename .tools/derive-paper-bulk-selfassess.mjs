#!/usr/bin/env node
/**
 * derive-paper-bulk-selfassess.mjs —— 从**完整抽取产物**派生「**接线专用精简产物**」。
 *
 * ## 为什么要有这个派生层（2026-12-18 实测）
 *
 * 完整产物 `paperBulkMarkPoints.json`（已 12.75 MB，加明细后更大）里大部分字段是**审计用**的：
 * `problems` / `triedModes` / `source` 明细 / `extractedAt` / `runId` / `partTotals` ……
 *
 * ⚠ 但客户端一旦 `import` 它，**整份 JSON 会被打进 H5 bundle**（12 MB ⇒ 每个用户首屏都背）。
 *   ⇒ 接线侧只 import 一份**只保留接线所需字段**的精简产物。
 *   （未被 import 的 JSON **不进 bundle** —— 这也是之前 12 MB 产物放在 src/data 却没拖慢包体的原因。）
 *
 * ## 判定只有一份
 *
 * 「能不能进自评链路」的三道过滤在这里判（对账通过 / 站内有题面副本 / key 形态合法），
 * 与客户端 service 用的是**同一套口径**（`.tools/lib/paper-bulk-selfassess.mjs` 的纯函数），
 * 门禁两侧都直接调用它。
 *
 * ## 用法
 *
 *   node .tools/derive-paper-bulk-selfassess.mjs [--out src/data/paperBulkSelfAssess.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const OUT = path.resolve(ROOT, String(argOf('out', 'src/data/paperBulkSelfAssess.json')));
const MAX_TEXT = Number(argOf('max-text', 60)) || 60;

/**
 * 整卷「整题给分形态」：官方 ms **本身只印到某一级**（不是我们没抽到）按它分说法。
 * ⚠ 只认**已核实**的模式（与报告里 WHOLE_NON_POINT_MODES 同口径）：
 *   `question` 只印到题级｜`part` 只印到 Part 级｜`band` 只印到档级｜`answer-table` 官方答案表。
 */
const WHOLE_FORM_BY_MODE = {
  'official-totals': 'question',
  'official-total-rows': 'question',
  'qp-choice': 'question',
  'qp-choice-major': 'question',
  'part-titles': 'part',
  'level-bands': 'band',
  'band-per-question': 'band',
  'answer-table': 'answer-table'
};

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

const { bulkQpKey } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'paper-bulk-selfassess.mjs')).href
);

const products = readJson(path.join(ROOT, 'src/data/paperBulkMarkPoints.json'));
const registry = [
  ...readJson(path.join(ROOT, 'src/data/paperBuiltinBulk.json')).items || [],
  ...readJson(path.join(ROOT, 'src/data/paperBuiltin.json')).items || []
];
const qpByKey = new Map();
const msByKey = new Map();
for (const it of registry) {
  if (!it || !it.key) continue;
  if (it.role === 'qp') qpByKey.set(it.key, it);
  if (it.role === 'ms') msByKey.set(it.key, it);
}

/** 说明文字截断（精简产物的体积大头就是它）。 */
function clip(text) {
  const s = String(text || '');
  if (s.length <= MAX_TEXT) return s;
  return `${s.slice(0, MAX_TEXT)}…`;
}

/**
 * ⚠ 本脚本**只做裁字段，不做判定**。
 *   「能不能进自评链路」（官方总分对账 / 有题面副本 / key 合法）的判定住在客户端
 *   （`src/services/paperBulkSelfAssess.ts` 的 `bulkPaperUsable` 等）——
 *   客户端才是真正用它判卷的地方；这里再判一遍就是**两套口径**（迟早分叉）。
 *   ⇒ 本脚本只负责：① ms key → qp key 的映射（`.tools/lib/paper-bulk-selfassess.mjs`）；
 *   ② 从副本登记里**搬运**题面/评分标准直链；③ 裁掉审计字段、把说明文字截短。
 */
const papers = [];
const dropped = { notOk: 0, noQp: 0 };
for (const rec of products.papers || []) {
  /* 信任抽取器的 ok 标志（它是权威事实）；真正的对账判定在客户端做 */
  if (!rec || rec.ok !== true) {
    dropped.notOk += 1;
    continue;
  }
  const qpKey = bulkQpKey(rec.key);
  const qp = qpByKey.get(qpKey);
  if (!qp) {
    /* 站内没有题面副本 ⇒ 客户端会挡掉；这里记一笔，便于报告如实登记 */
    dropped.noQp += 1;
    continue;
  }
  const ms = msByKey.get(rec.key);
  const detail = Array.isArray(rec.pointsDetail) ? rec.pointsDetail : [];
  const pointsDetail = detail.map((d) => {
    /* ⚠ 2026-12-21 瘦身：给分点写成**固定三元组** `[官方码, 分值, 说明]`。
     *   对象形态 `{code,mark,text}` 的键名在全量 93534 个点上要 1.31 MB（实测产物 7.897 → 6.587 MB）。
     *   官方码为空时写空串（客户端 `p[0] || ''` 同口径）。 */
    const pts = (d.points || []).map((x) => [
      String(x.code || ''),
      Number(x.mark) || 0,
      clip(x.text)
    ]);
    const tm = Number(d.totalMark) || 0;
    const sum = pts.reduce((a, x) => a + (Number(x[1]) || 0), 0);
    /* ⚠ 有给分点明细的单元：`totalMark` **省略**（== Σ各给分点分值，实测 66159/66159 相等）
     *   ⇒ 客户端 `bulkPartTotals()` 缺省时从 `points` 求和（省 ~0.9 MB bundle 体积）。
     *   ⚠ 只有 Σ == totalMark 时才省（不等就照写，不许改口径）。 */
    return {
      no: String(d.no),
      ...(pts.length && sum === tm ? {} : { totalMark: tm }),
      points: pts
    };
  });
  const partTotals = (rec.partTotals || []).map((t) => ({
    no: String(t.no),
    totalMark: Number(t.totalMark) || 0
  }));
  /* 整题给分形态：整卷一个给分点都没有、且官方 ms 只印到某一级（或答案表）时才写 */
  const wholeForm = !pointsDetail.some((d) => (d.points || []).length) && WHOLE_FORM_BY_MODE[rec.mode] ? WHOLE_FORM_BY_MODE[rec.mode] : null;
  /* ⚠ 2026-12-21 瘦身：`msUrl` 能由 `qpUrl` **无歧义派生**时省略（实测 3456/3502 份，省 0.35 MB）
   *   ⇒ 客户端 `bulkMsUrl()` 派生。
   * ⚠ 「没有登记 ms 直链」（msUrl 为空串）时**必须显式写空串**，不许省略 ——
   *   省略会被客户端当成「可派生」⇒ 派生出没登记过的地址。 */
  const qpUrl = String(qp.url || '');
  const msUrl = String((ms && ms.url) || rec.source?.url || '');
  const derivedMsUrl = qpUrl ? qpUrl.replace('_qp_', '_ms_') : '';
  const omitMsUrl = !!msUrl && !!derivedMsUrl && derivedMsUrl === msUrl;
  papers.push({
    key: qpKey,
    declaredTotal: Number(rec.declaredTotal) || 0,
    /* ⚠ 有给分点明细时 `partTotals` 是 `pointsDetail` 的逐项投影（no/totalMark 完全一致，实测 0 冲突）
     *   ⇒ 不再重复写一份（实测省 1.8 MB）；客户端 `bulkPartTotals()` 缺省时从 `pointsDetail` 取。 */
    ...(pointsDetail.length || !partTotals.length ? {} : { partTotals }),
    ...(wholeForm ? { wholeForm } : {}),
    pointsDetail,
    qpUrl,
    ...(omitMsUrl ? {} : { msUrl })
  });
}

papers.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

const withPoints = papers.filter((p) => p.pointsDetail.some((d) => (d.points || []).length));
const doc = {
  version: 3,
  generatedAt: new Date().toISOString(),
  note:
    '**接线专用精简产物**（由 .tools/derive-paper-bulk-selfassess.mjs 从完整抽取产物派生）。' +
    '只保留客户端自评链路需要的字段：卷 key、每小问官方总分、给分点明细、题面/评分标准直链。' +
    '审计字段（problems / triedModes / source 明细 / 抽取时间）留在完整产物 paperBulkMarkPoints.json 里，' +
    '**不 import 客户端** ⇒ 不进 H5 bundle。' +
    '⚠ 本产物**不做判定**（判定在客户端 service 与门禁里），只裁字段。' +
    '⚠ wire 形态 v3（2026-12-21 瘦身）：给分点是固定三元组 `[官方码, 分值, 说明]`；' +
    '`msUrl` 能由 `qpUrl` 无歧义派生时省略（客户端 `bulkMsUrl()` 派生）。',
  source: {
    products: 'src/data/paperBulkMarkPoints.json',
    registry: ['src/data/paperBuiltinBulk.json', 'src/data/paperBuiltin.json'],
    maxText: MAX_TEXT
  },
  counts: {
    total: papers.length,
    withPoints: withPoints.length,
    wholePaperOnly: papers.length - withPoints.length
  },
  dropped,
  papers
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(doc) + '\n', 'utf8');
const bytes = fs.statSync(OUT).size;
console.log(
  `✔ 已写出 ${path.relative(ROOT, OUT)}：${papers.length} 份（其中有逐点给分点 ${withPoints.length} 份）｜` +
    `${(bytes / 1024 / 1024).toFixed(2)} MB｜` +
    `未进产物：抽取失败 ${dropped.notOk}、站内无题面副本 ${dropped.noQp}`
);
