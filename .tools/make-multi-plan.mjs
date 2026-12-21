// make-multi-plan.mjs —— 生成「多体系内置」计划（登记文件的来源）。
//
// ## 为什么要有「多体系」这一层
//
// 站内已有的 `src/data/paperBuiltin.json` 只覆盖 **CAIE**（97 份，考试局官方原件），
// key 形态是 `<code>_<season><yy>_<role>_<component>`（如 `0500_s24_qp_11`）。
// 而 Edexcel / AQA / AP / IB / 高考 的索引条目**没有 CAIE 科目码**，
// 硬套 CAIE 的 key 形态会造出「假卷号」⇒ 不能复用那套 key。
//
// ⇒ 本计划用**另一套 key 形态**，并在命名空间上隔离：
//     `<board>_<subjectId>_<unit>_<y><m>_<role>`   例：`edexcel_maths_D1_2606_qp`
//   · `board` 取索引里的板 id（edexcel / aqa / ap / ib / gaokao / cie）；
//   · `unit` 取原始单元号（可能是中文省份卷别，故**原样保留**，路径里另行转义）；
//   · `y<m>` 为考季（如 2606 / 2306）；
//   · `role` 为 qp / ms。
//
// ## 高考为什么单列
//
// 高考索引里的「卷」不是 PDF，而是一张**题面长图**（实测：eol.cn 的正文只挂 1 张
// `.../2023st/qgy/yuwen01.png`，612 794 B，PNG）⇒ 它的「原件」是图片，不是 PDF。
// ⇒ 高考条目的 `kind` 记 `image`，落盘路径是 `img/p-<n>.png`，不是 `qp.pdf`。
//
// ## 用法
//
//   node .tools/make-multi-plan.mjs --per-subject 1 --out src/data/paperBuiltinMultiPlan.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};

const PER_SUBJECT = Number(arg('per-subject', 1));
const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperBuiltinMultiPlan.json')));
const EXCLUDE = String(arg('exclude', 'cie')).split(',').filter(Boolean);

/**
 * 取样粒度按板区分（**不是**一刀切）：
 *
 *   · `unit`    —— 该板**每个单元**各取最近 N 个考季；
 *   · `subject` —— 该板**每个科目**跨单元去重，各取最近 N 个考季。
 *
 * 为什么必须区分（2026-12-13 实测）：
 *   · **edexcel 44 个单元 / aqa 15 个** —— 逐单元取会到 88 / 30 条（约 100 MB），
 *     首批不该一口吃这么大 ⇒ 按科目取，每个科目给一份代表卷；
 *   · **ap 11 个单元 / ib 8 个** —— 每个单元就是一门独立的考试（AP Calculus AB vs BC、
 *     IB Physics P1 vs P1A），按科目取会把 BC/STAT/CSA 整个漏掉 ⇒ 必须逐单元取；
 *   · **gaokao 176 个单元**（省份×卷别） —— 逐单元取会爆量 ⇒ 按科目取。
 */
const GRANULARITY = {
  edexcel: 'subject',
  aqa: 'subject',
  gaokao: 'subject',
  ap: 'unit',
  ib: 'unit',
};
const grainOf = (boardId) => GRANULARITY[boardId] || 'subject';

const INDEX = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'data', 'papers.json'), 'utf8').replace(/^\uFEFF/, ''));

/** 高考的索引 URL 是 HTML 页 ⇒ 题面是图片（实测）。其余板是 PDF。 */
function kindOf(boardId, url) {
  if (boardId === 'gaokao') return 'image';
  return 'pdf';
}

/**
 * IB 的索引 URL 也是 HTML 页（实测：pastpaperprep.com 的卷页内挂一个 PDF CDN 直链），
 * 但它的 PDF 直链**在页面里**、URL 每次都变 ⇒ 不能预先枚举，只能在抓取时解析。
 * ⇒ kind 记 `html-pdf`：抓取器先取页面，再从 `href` 里挑出唯一的 `.pdf` 直链。
 */
function kindOfBoard(boardId) {
  if (boardId === 'gaokao') return 'image';
  if (boardId === 'ib') return 'html-pdf';
  return 'pdf';
}

/**
 * 把单元号转成可安全进路径与 key 的片段。
 *
 * ⚠️ **不能留下划线**（2026-12-13 实测踩过）：key 的字段用 `_` 分隔，
 * 单元名里若也带 `_`（例如「新课标（文理综合）」把括号换成 `_` 后变成
 * `新课标_文理综合_`），key 的段数就变了 ⇒ 客户端的 key 解析与门禁的形态校验都会失败
 * （实测：`gaokao_理科综合_新课标_文理综合__2406_ms` 被判形态非法）。
 * ⇒ 一律转成 `-`（路径与 key 都安全，且不会与字段分隔符冲突）。
 */
function slugUnit(unit) {
  return String(unit)
    .replace(/[\\/:*?"<>|()（）]/g, '-')
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/** 该来源的原件**真实 URL**：高考是 HTML 页 ⇒ 需要先解析出图片直链；这里先留页面 URL，由抓取器解析。 */
function sourceUrlFor(boardId, url) {
  return url;
}

const items = [];
for (const b of INDEX.boards || []) {
  if (EXCLUDE.includes(b.id)) continue;
  const grain = grainOf(b.id);
  for (const s of b.subjects || []) {
    const all = [];
    for (const u of s.units || []) {
      for (const sess of u.sessions || []) {
        all.push({ y: sess.y, m: sess.m, unit: u.code, base: u.base, qp: sess.qp, ms: sess.ms, tag: sess.tag || null });
      }
    }
    all.sort((a, c) => (c.y - a.y) || (c.m - a.m));
    const picked = [];
    const seen = new Set();
    for (const r of all) {
      /* 去重键随粒度不同：
         · subject 粒度 ⇒ 同一年月只取一次（跨单元去重，取排序后第一个）；
         · unit 粒度    ⇒ 同年月**每个单元**各取一次（否则 BC/STAT 会被 AB 挤掉）。 */
      const k = grain === 'unit' ? `${r.unit}|${r.y}-${r.m}` : `${r.y}-${r.m}`;
      if (seen.has(k)) continue;
      seen.add(k);
      picked.push(r);
      /* unit 粒度下「N 个考季」是**每单元**的额度 ⇒ 不能在这里提前 break，
         要按单元分别计数（见下方 perUnitCount）。 */
      if (grain === 'subject' && picked.length >= PER_SUBJECT) break;
    }
    /* unit 粒度：按单元截断到 PER_SUBJECT 个 */
    let finalPicked = picked;
    if (grain === 'unit') {
      const perUnit = new Map();
      finalPicked = [];
      for (const r of picked) {
        const n = perUnit.get(r.unit) || 0;
        if (n >= PER_SUBJECT) continue;
        perUnit.set(r.unit, n + 1);
        finalPicked.push(r);
      }
    }
    for (const p of finalPicked) {
      for (const role of ['qp', 'ms']) {
        if (!p[role]) continue;
        const ym = `${String(p.y).slice(2)}${String(p.m).padStart(2, '0')}`;
        const key = `${b.id}_${s.id}_${slugUnit(p.unit)}_${ym}_${role}`;
        items.push({
          key,
          board: b.id,
          boardName: b.name,
          subjectId: s.id,
          subjectName: s.name,
          unit: p.unit,
          unitBase: p.base,
          year: p.y,
          month: p.m,
          tag: p.tag,
          role,
          kind: kindOfBoard(b.id),
          sourceUrl: sourceUrlFor(b.id, p[role]),
          sourceHost: (() => { try { return new URL(p[role]).host; } catch { return ''; } })(),
          path: `papers/${key}/${role}.${kindOfBoard(b.id) === 'image' ? 'png' : 'pdf'}`,
        });
      }
    }
  }
}

/* 唯一性断言：key 必须唯一（否则客户端寻址会张冠李戴）。 */
const seen = new Map();
for (const it of items) {
  if (seen.has(it.key)) {
    console.error(`✗ key 重复：${it.key}`);
    console.error(`   先前：${JSON.stringify(seen.get(it.key))}`);
    console.error(`   现在：${JSON.stringify(it)}`);
    process.exit(2);
  }
  seen.set(it.key, it);
}

const byBoard = {};
for (const it of items) {
  byBoard[it.board] = byBoard[it.board] || { files: 0, kinds: {} };
  byBoard[it.board].files += 1;
  byBoard[it.board].kinds[it.kind] = (byBoard[it.board].kinds[it.kind] || 0) + 1;
}

const plan = {
  version: 1,
  generatedAt: null,
  note:
    '多体系内置计划：Edexcel / AQA / AP / IB / 高考 的**自托管原件**清单。' +
    'key 形态 `<board>_<subjectId>_<unit>_<y><m>_<role>`（与 CAIE 的 `paperBuiltin.json` 命名空间隔离）。' +
    'sha256 与字节数由 `.tools/fetch-paper-builtin-multi.mjs --record` **实测写入**，**不手写**。' +
    '高考的原件是**题面长图**（kind=image），其余板是 PDF（kind=pdf）。',
  policy: {
    perSubject: PER_SUBJECT,
    exclude: EXCLUDE,
    allowedHosts: [
      'edemat.alevelclouds.com',
      'edephy.alevelclouds.com',
      'aqamat.alevelclouds.com',
      'aqaphy.alevelclouds.com',
      'apcentral.collegeboard.org',
      'pastpapers.cognitoedu.org',
      'pastpaperprep.com',
      'free.pastpaperprep.com',
      'gaokao.eol.cn',
      'img1.eol.cn',
      'img.eol.cn',
      'img3.eol.cn',
      'img5.eol.cn',
      'img6.eol.cn',
    ],
    licenseScan: '落盘前逐份扫 PDF 全文，确认无「禁止再托管 / 可追溯」声明（有 ⇒ 该份不落盘）。',
  },
  counts: { total: items.length, byBoard },
  items,
};

fs.writeFileSync(OUT, JSON.stringify(plan, null, 2) + '\n', 'utf8');
console.log(`写出 ${OUT}`);
console.log(`items=${items.length} byBoard=${JSON.stringify(byBoard)}`);
