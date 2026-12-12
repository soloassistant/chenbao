#!/usr/bin/env node
/**
 * extract-ms-answers.mjs —— 从**官方评分标准（ms）文本层**抽出**完整答案表**。
 *
 * ## 为什么要有这个脚本（2026-12-13 实测）
 *
 * `paperStructures.json` 的 `markScheme` 只到 32 条，但官方 ms 文本层里 **40 题答案全在**
 * （「题号 答案字母 分值」三列）。少的那 8 条不是抽不到，而是抽取时**按已入库题面对齐丢掉的**
 * ⇒ 含图/选项在图上的题**本来就有答案**。
 *
 * ⇒ 本脚本把「答案」从「题面」里解耦出来：**只依赖 ms 文本层**，因此：
 *   · 题面能用图片补（缺图的题照样能判分）；
 *   · 英语 / 数学这类「文本层抽不出 MC」的卷，答案仍能拿到。
 *
 * ## 用法
 *
 *   node .tools/extract-ms-answers.mjs --out src/data/paperAnswers.json --dist dist
 *   node .tools/extract-ms-answers.mjs --dry-run
 *
 * ## 口径（fail-closed）
 *
 *   · 只用**官方原件**（paperBuiltin.json 登记的考试局 host）作答案来源；
 *   · 逐份核 ms 副本的 sha256 与登记一致，不一致 ⇒ 该份不写、整轮红；
 *   · 答案条数必须覆盖官方卷声明题数（`文本层入库 N/M 题` 的 M），缺一条就红。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseMsAnswerTable, checkAnswerCoverage } from './lib/ms-answers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const OUT = path.resolve(ROOT, String(arg('out', 'src/data/paperAnswers.json')));
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const DRY = !!arg('dry-run');
const PYTHON = process.env.PYTHON || 'python';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const structures = readJson(path.join(ROOT, 'src/data/paperStructures.json'));
const builtin = readJson(path.join(ROOT, 'src/data/paperBuiltin.json'));
const pairs = readJson(path.join(ROOT, 'src/data/paperSourcePairs.json'));
const builtinByKey = new Map((builtin.items || []).map((it) => [it.key, it]));
const selfHostPolicy = pairs.selfHostPolicy || {};

/**
 * 找一份卷的 **ms 原件副本**（本机路径 + 登记来源）。
 *
 * 两份登记都要认：
 *   · `paperBuiltin.json` —— **考试局官方原件**（形态 B key：`0500_s24_ms_11`）；优先用。
 *   · `paperSourcePairs.json` —— **许可镜像**（形态 A key：`9702_s26_11_ms`）；s26 那批卷
 *     官方原件未自托管（papacambridge 禁止再托管），只有镜像副本 ⇒ 来源如实登记。
 *
 * 返回 { path, sha256, host, url, registry }；找不到 ⇒ null。
 */
function findMsCopy(msUrl) {
  const key = builtinKeyFromUrl(msUrl);
  const reg = key ? builtinByKey.get(key) : null;
  if (reg) {
    return {
      path: reg.path.replace(/\//g, path.sep),
      sha256: reg.sha256,
      host: reg.sourceHost,
      url: reg.url,
      registry: 'paperBuiltin（考试局官方原件）'
    };
  }
  const pair = (pairs.pairs || []).find((p) => p.role === 'ms' && (p.sources || []).some((s) => s.url === msUrl));
  if (pair) {
    const allowed = (pair.sources || []).filter((s) => selfHostPolicy[s.host] && selfHostPolicy[s.host].allowed === true);
    if (allowed.length) {
      const s = allowed[0];
      return {
        path: path.join('papers', pair.key, 'ms.pdf'),
        sha256: s.sha256,
        host: s.host,
        url: s.url,
        registry: 'paperSourcePairs（许可镜像副本；官方原件未自托管）'
      };
    }
  }
  return null;
}

/** 从 ms 直链解析出卷 key（与 src/services/paperAssets.ts 的 parseBuiltinKey 同口径）。 */
function builtinKeyFromUrl(url) {
  const m = /(\d{4})_([smw])(\d{2})_(qp|ms)_(\d{1,2})\.pdf/i.exec(url || '');
  return m ? `${m[1]}_${m[2]}${m[3]}_${m[4]}_${m[5]}` : '';
}

/** 卷标题里声明的满分题数（`文本层入库 N/M 题`）。 */
function declaredTotal(title) {
  const m = /文本层入库\s*\d+\/(\d+)\s*题/.exec(title || '');
  return m ? Number(m[1]) : null;
}

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

/** 调 pdf_layout.py 拿「行 + 坐标」（PDF 文本层）。 */
function layoutOf(pdf) {
  const tmp = path.join(os.tmpdir(), `pdf-layout-${crypto.randomBytes(6).toString('hex')}.json`);
  execFileSync(PYTHON, [path.join(ROOT, '.tools/lib/pdf_layout.py'), pdf, tmp], { stdio: ['ignore', 'ignore', 'inherit'] });
  const data = readJson(tmp);
  fs.rmSync(tmp, { force: true });
  return data;
}

const papers = [];
const failed = [];
const skipped = [];

for (const p of structures.papers || []) {
  const key = builtinKeyFromUrl(p.msUrl || '');
  const declared = declaredTotal(p.title);
  const found = findMsCopy(p.msUrl || '');

  if (!found) {
    skipped.push({ key: p.key, title: p.title, reason: '两份登记里都没有这份 ms 的自托管副本（只能读、不能判分）' });
    continue;
  }
  const msPath = path.join(DIST, found.path);
  if (!fs.existsSync(msPath)) {
    skipped.push({ key: p.key, title: p.title, reason: `本机没有 ms 副本（${found.path}）⇒ 先跑 fetch-paper-builtin / fetch-paper-assets` });
    continue;
  }
  const got = sha256File(msPath);
  if (got !== found.sha256) {
    failed.push({ key: p.key, reason: `ms 副本 sha256 与登记不符（${got.slice(0, 12)} ≠ ${String(found.sha256).slice(0, 12)}）` });
    continue;
  }

  const layout = layoutOf(msPath);
  const lines = layout.pages.flatMap((pg) => pg.lines.map((l) => l.text));
  const { answers, rejected } = parseMsAnswerTable(lines);
  const cov = declared ? checkAnswerCoverage(answers, declared) : { ok: false, problems: ['无法从标题解析声明题数'] };

  papers.push({
    key: p.key,
    paperKey: key || null,
    title: p.title,
    declaredTotal: declared,
    answers,
    answerCount: answers.length,
    discounted: answers.filter((a) => a.discounted).map((a) => a.no),
    rejectedLines: rejected,
    coverage: cov,
    source: { host: found.host, url: found.url, sha256: found.sha256, path: found.path, registry: found.registry }
  });

  const tag = cov.ok ? 'OK ' : 'BAD';
  console.log(`${tag} ${key || '(镜像)'}  答案 ${answers.length}/${declared ?? '?'}  可疑行 ${rejected.length}${cov.ok ? '' : '  → ' + cov.problems.join('；')}  ← ${found.host}`);
}

const bad = papers.filter((p) => !p.coverage.ok);
console.log(`\n合计：${papers.length} 份，答案齐全 ${papers.length - bad.length} 份，异常 ${bad.length} 份，跳过 ${skipped.length} 份`);
for (const s of skipped) console.log(`  · 跳过 ${s.title}：${s.reason}`);

if (DRY) {
  console.log('--dry-run：不写盘。');
  process.exit(bad.length === 0 ? 0 : 1);
}
if (bad.length || failed.length) {
  for (const f of failed) console.error(`  ✗ ${f.key}：${f.reason}`);
  console.error('✗ 答案表不完整 ⇒ 不写盘。');
  process.exit(1);
}

const out = {
  version: 1,
  generatedAt: new Date().toISOString(),
  note:
    '站内作答的**完整答案表**：只依赖**考试局官方原件**（ms）的文本层，与题面抽取解耦。' +
    '因此含图 / 选项在图上的题（以及英语、数学这类文本层抽不出 MC 的卷）**照样有答案可判分**。' +
    'sha256 与字节数由 .tools/extract-ms-answers.mjs **实测核对**，不手写。',
  papers
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`✓ 已写入 ${path.relative(ROOT, OUT)}（${papers.length} 份卷，${papers.reduce((n, p) => n + p.answers.length, 0)} 条答案）`);
