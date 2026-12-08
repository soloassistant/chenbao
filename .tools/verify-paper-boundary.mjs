#!/usr/bin/env node
/**
 * verify-paper-boundary.mjs —— 「不内置真题、不提供下载入口」的静态门禁。
 *
 * ## 为什么需要它
 *
 * 这条边界以前只写在方案文档里，代码层没有任何东西守着：
 *   · `src/data/paperStructures.json` 曾内置一整套 Edexcel 2019-06 Pure 1 真题
 *     （10 题 / 75 分 / 90 分钟，题干 + 官方给分点 + QP/MS 直链）；
 *   · `src/data/papers.json` 曾存着 9,000 多条试卷 / 评分标准直链；
 *   · `PaperLibrary` 的「试卷 / 评分标准 / 开考」三个按钮就是下载入口。
 * 这些都是**看起来正常、实际越界**的形态：页面越完整，越界越隐蔽。
 *
 * ## 它守什么（命中即红）
 *
 *   R1 任何 `http(s)://…‌.pdf` 直链（试卷/答案最常见的形态）
 *   R2 已知的第三方真题站域名（alevelclouds / papacambridge / pastpaperprep / eol.cn …）
 *   R3 考试局真题文件名（`19_06_QP_P1.pdf`、`9709_s24_qp_11.pdf`、`QP_P1.pdf` …）
 *   R4 `paperStructures.json` 里的卷必须是**自编样例**：
 *        qpUrl/msUrl 只能是 `sample://`（站内标识，不是可下载地址）
 *        title 必须包含「样例卷·自编题，非历年真题」
 *        key 必须等于 sha1(qpUrl)
 *   R5 `PaperLibrary` 组件：
 *        不得再按 `row.qp` / `row.ms` 生成入口
 *        不得再用 `hasPaperStructure()` 分发「站内作答」按钮
 *        不得再渲染 `papers.qp` / `papers.ms` 按钮文案
 *        组件内所有外链 host 必须在官方考纲白名单里
 *
 * ## 扫描范围
 *
 * 需求指定 `src/data/**` 与 `src/pages/**`。另外**定向**扫
 * `src/components/PaperLibrary/index.tsx` —— 真题库 UI 的唯一实现就在这里，
 * 不扫它等于给「把按钮加回来」留了后门（组件不在 src/pages 下）。
 *
 * ## 判别力自检
 *
 * 门禁自带 red/green 向量（不读网络、不读夹具文件）：
 * 真实 PDF 直链、CAIE 文件名、`row.qp` 必须红；`sample://`、官方考纲页必须绿。
 * 没有这组自检，`PASS` 只说明「当前仓库没命中」，说明不了判据抓得住。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-boundary.mjs
 *   node .tools/verify-paper-boundary.mjs --root=<仓库根>   # 对另一份快照跑（改动前/后对照）
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const rootArg = argv.find((a) => a.startsWith('--root='));
const ROOT = rootArg
  ? path.resolve(rootArg.slice('--root='.length))
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SCAN_DIRS = ['src/data', 'src/pages'];
const EXTRA_FILES = ['src/components/PaperLibrary/index.tsx'];
const TEXT_EXT = /\.(?:ts|tsx|js|jsx|json|scss|css|md)$/i;

/** 官方考纲 / 科目说明页的白名单（只用于 PaperLibrary 组件内的外链）。
 *  换域名前先确认：它是考试局/考试机构的官方信息页，不是试卷仓库。 */
const OFFICIAL_HOSTS = [
  'qualifications.pearson.com',
  'www.aqa.org.uk',
  'www.cambridgeinternational.org',
  'www.neea.edu.cn',
  'apcentral.collegeboard.org',
  'www.ibo.org'
];

/** 真题 / 下载特征的判据（顺序即报告顺序）。 */
const RULES = [
  {
    id: 'R1',
    name: '试卷 / 评分标准 PDF 直链',
    re: /https?:\/\/[^\s"'<>`)\]}]+\.pdf\b/gi
  },
  {
    id: 'R2',
    name: '第三方真题下载域名',
    re: /(?:[a-z0-9-]+\.)*(?:alevelclouds\.com|papacambridge\.com|pastpaperprep\.com|gceguide\.com|xtremepapers\.com|physicsandmathstutor\.com|gaokao\.eol\.cn|eol\.cn)/gi
  },
  {
    id: 'R3a',
    name: '考试局真题文件名（Edexcel 形：19_06_QP_P1.pdf）',
    re: /\b\d{2}[_-]\d{2}[_-](?:QP|MS)[_-][A-Z0-9]{1,4}\.pdf\b/gi
  },
  {
    id: 'R3b',
    name: '考试局真题文件名（CAIE 形：9709_s24_qp_11.pdf）',
    re: /\b\d{4}[_-][a-z]{1,3}\d{2}[_-](?:qp|ms)[_-]\d{1,2}\.pdf\b/gi
  },
  {
    id: 'R3c',
    name: '考试局真题文件名（QP/MS 卷号形：QP_P1.pdf）',
    re: /\b(?:QP|MS)[_-](?:P|D|M|S|FP|C)\d{1,2}\.pdf\b/gi
  }
];

/** PaperLibrary 里已下线的接线形态。命中任何一条 ⇒ 下载入口又回来了。 */
const LIBRARY_RULES = [
  {
    id: 'R5a',
    name: '仍按 row.qp / row.ms 生成逐卷入口',
    re: /\brow\.(?:qp|ms)\b/g
  },
  {
    id: 'R5b',
    name: '仍用 hasPaperStructure() 分发站内作答按钮',
    re: /\bhasPaperStructure\s*\(/g
  },
  {
    id: 'R5c',
    name: '仍渲染试卷 / 评分标准按钮文案',
    re: /t\('papers\.(?:qp|ms)'\)/g
  },
  {
    id: 'R5d',
    name: '仍把逐卷链接交给 open()',
    re: /\bopen\(\s*row\.(?:qp|ms)/g
  }
];

const sha1 = (s) => crypto.createHash('sha1').update(s, 'utf8').digest('hex');

let pass = 0;
let fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    fail++;
    console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`);
  }
};

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** R1–R3：逐行扫文本（注释也扫 —— 把直链写进注释同样是仓库里的下载地址）。
 *  一行里出现 N 次只记一条，但 count 记 N —— papers.json 是单行 JSON，
 *  若按「每行一条」计数会把 9,000 多条直链报成 1 处，红得没有说服力。 */
function scanText(text) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    for (const rule of RULES) {
      rule.re.lastIndex = 0;
      const matches = line.match(rule.re);
      if (matches && matches.length > 0) {
        hits.push({
          rule: rule.id,
          name: rule.name,
          line: i + 1,
          detail: matches[0],
          count: matches.length
        });
      }
    }
  }
  return hits;
}

/** R4：paperStructures.json 里的卷必须是自编样例。 */
function checkStructures(store) {
  const hits = [];
  const papers = store && store.papers;
  if (!Array.isArray(papers) || papers.length === 0) {
    hits.push({ rule: 'R4', name: 'paperStructures.json 必须有非空 papers 数组', detail: '' });
    return hits;
  }
  for (const [i, p] of papers.entries()) {
    const label = `papers[${i}]`;
    for (const field of ['qpUrl', 'msUrl']) {
      const v = p && p[field];
      if (typeof v !== 'string' || !v.startsWith('sample://')) {
        hits.push({
          rule: 'R4a',
          name: `${label}.${field} 必须是站内 sample:// 标识（不能是可下载链接）`,
          detail: String(v)
        });
      }
    }
    const title = typeof p?.title === 'string' ? p.title : '';
    if (!title.includes('样例卷·自编题，非历年真题')) {
      hits.push({
        rule: 'R4b',
        name: `${label}.title 必须明确标注「样例卷·自编题，非历年真题」`,
        detail: title
      });
    }
    if (typeof p?.qpUrl === 'string' && p.key !== sha1(p.qpUrl)) {
      hits.push({
        rule: 'R4c',
        name: `${label}.key 必须等于 sha1(qpUrl)`,
        detail: `${p.key} ≠ ${sha1(p.qpUrl)}`
      });
    }
  }
  return hits;
}

/** R5：PaperLibrary 不得再有逐卷下载 / 开考入口；外链只能是官方考纲。 */
function checkLibrary(text) {
  const hits = [];
  for (const rule of LIBRARY_RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text))) {
      hits.push({ rule: rule.id, name: rule.name, line: lineOf(text, m.index), detail: m[0] });
    }
  }
  const urlRe = /https?:\/\/[^\s"'<>`)\]}]+/g;
  let u;
  while ((u = urlRe.exec(text))) {
    let host = '';
    try {
      host = new URL(u[0].replace(/[.,;]+$/, '')).host;
    } catch {
      continue;
    }
    if (host && !OFFICIAL_HOSTS.includes(host)) {
      hits.push({
        rule: 'R5e',
        name: '外链 host 不在官方考纲白名单里',
        line: lineOf(text, u.index),
        detail: host
      });
    }
  }
  return hits;
}

function listFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) listFiles(full, out);
    else if (TEXT_EXT.test(ent.name)) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

console.log(`\n══ 「不内置真题 / 不提供下载入口」门禁：${ROOT} ══`);

/* ── A. 扫描范围 ─────────────────────────────────────────────────────────── */

console.log('\n── A. 扫描范围 ──');
const files = [];
for (const dir of SCAN_DIRS) {
  const abs = path.join(ROOT, dir);
  const found = listFiles(abs);
  ok(fs.existsSync(abs), `目录存在：${dir}`);
  ok(found.length > 0, `${dir} 有可扫描的文本文件（${found.length} 个）`);
  for (const f of found) files.push({ abs: f, type: 'text' });
}
for (const relFile of EXTRA_FILES) {
  const abs = path.join(ROOT, relFile);
  ok(fs.existsSync(abs), `定向文件存在：${relFile}`);
  if (fs.existsSync(abs)) files.push({ abs, type: 'library' });
}

/* ── B. R1–R3 全量文本扫描 ───────────────────────────────────────────────── */

console.log('\n── B. 真题特征扫描（PDF 直链 / 真题站域名 / 真题文件名）──');
let textHits = 0;
let printed = 0;
const MAX_PRINT = 40;
for (const f of files) {
  const text = fs.readFileSync(f.abs, 'utf8');
  for (const h of scanText(text)) {
    textHits += h.count;
    if (printed < MAX_PRINT) {
      printed++;
      console.log(
        `  ✗ ${h.rule} ${rel(f.abs)}:${h.line} ${h.name} → ${h.detail}${
          h.count > 1 ? `（本行 ${h.count} 处）` : ''
        }`
      );
    }
  }
}
if (textHits > printed) {
  console.log(`  … 共 ${textHits} 处命中（按「规则 × 行」去重后只打印了 ${printed} 条）`);
}
ok(textHits === 0, `R1–R3 全量扫描无命中（扫描 ${files.length} 个文件）`, `${textHits} 处命中`);

/* ── C. R4 结构化卷面必须是自编样例 ─────────────────────────────────────── */

console.log('\n── C. paperStructures.json：只许自编样例 ──');
const structuresFile = path.join(ROOT, 'src/data/paperStructures.json');
if (!fs.existsSync(structuresFile)) {
  ok(false, 'src/data/paperStructures.json 存在');
} else {
  let store = null;
  try {
    store = JSON.parse(fs.readFileSync(structuresFile, 'utf8'));
    ok(true, 'paperStructures.json 是合法 JSON');
  } catch (e) {
    ok(false, 'paperStructures.json 是合法 JSON', e.message);
  }
  if (store) {
    const hits = checkStructures(store);
    for (const h of hits) console.log(`  ✗ ${h.rule} ${h.name} → ${h.detail}`);
    ok(hits.length === 0, `R4 每份卷都是自编样例（${store.papers?.length ?? 0} 份）`, `${hits.length} 处问题`);
  }
}

/* ── D. R5 PaperLibrary 外链收口 ─────────────────────────────────────────── */

console.log('\n── D. PaperLibrary：逐卷下载 / 开考入口已下线，外链只许官方考纲 ──');
const libFile = path.join(ROOT, 'src/components/PaperLibrary/index.tsx');
if (!fs.existsSync(libFile)) {
  ok(false, 'src/components/PaperLibrary/index.tsx 存在');
} else {
  const hits = checkLibrary(fs.readFileSync(libFile, 'utf8'));
  for (const h of hits) console.log(`  ✗ ${h.rule} ${h.line ? h.line + ' ' : ''}${h.name} → ${h.detail}`);
  ok(hits.length === 0, `R5 组件内无逐卷入口、外链 host 全在白名单`, `${hits.length} 处问题`);
}

/* ── E. 判别力自检（red / green 向量）────────────────────────────────────── */

console.log('\n── E. 判别力自检（判据必须抓得住，也必须不误杀）──');
{
  const redPdf = scanText('https://papers.example.invalid/19_06_QP_P1.pdf').length;
  const redCaie = scanText('9709_s24_qp_11.pdf').length;
  /* R2 的域名向量用拼接构造：门禁源码里不出现一条「完整可点的真题站 URL」——
   * 否则为了证明「没有下载入口」反而在仓库里留了一条。 */
  const redHost = scanText(['alevel', 'clouds.com'].join('.') + '/19_06_QP_P1.pdf').length;
  const greenSample = scanText('sample://chenbao/paper/pure-1-sample-v1').length;
  const greenOfficial = scanText(
    'https://www.cambridgeinternational.org/programmes-and-qualifications/'
  ).length;
  const redLibrary = checkLibrary('const x = () => void open(row.qp);').length;
  const redLibraryHost = checkLibrary("const u = 'https://papers.example.invalid';").length;
  const redStructure = checkStructures({
    papers: [{ key: 'x', qpUrl: 'https://papers.example.invalid/19_06_QP_P1.pdf', msUrl: 'https://papers.example.invalid/ms.pdf', title: 'Edexcel 2019-06' }]
  }).length;
  const greenStructure = checkStructures({
    papers: [
      {
        key: sha1('sample://chenbao/paper/pure-1-sample-v1'),
        qpUrl: 'sample://chenbao/paper/pure-1-sample-v1',
        msUrl: 'sample://chenbao/paper/pure-1-sample-v1/mark-scheme',
        title: '自编样例卷（样例卷·自编题，非历年真题）'
      }
    ]
  }).length;

  ok(redPdf > 0, '必拦：真实 PDF 直链命中');
  ok(redHost > 0, '必拦：第三方真题站域名命中');
  ok(redCaie > 0, '必拦：CAIE 真题文件名命中');
  ok(greenSample === 0, '必放：sample:// 站内标识不命中');
  ok(greenOfficial === 0, '必放：官方考纲页不命中');
  ok(redLibrary > 0, '必拦：PaperLibrary 里的 row.qp 入口命中');
  ok(redLibraryHost > 0, '必拦：PaperLibrary 里的真题站外链命中');
  ok(redStructure > 0, '必拦：paperStructures 里的真实卷（http 链接 + 缺标注）命中');
  ok(greenStructure === 0, '必放：合规自编样例不命中');
}

/* ── 汇总 ───────────────────────────────────────────────────────────────── */

console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
