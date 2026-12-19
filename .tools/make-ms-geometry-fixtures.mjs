/**
 * make-ms-geometry-fixtures.mjs —— 从真实 ms PDF 抽取「文字几何」并存成**门禁夹具**。
 *
 * ## 为什么要有夹具
 *
 * 三个解析器（Edexcel 三列 / AQA 四列 / AP Point N）都吃 `GeometryDoc`。
 * 如果门禁只在 CI 里临时调 python 抽几何 ⇒ 慢且依赖环境；
 * 如果门禁只读「已经解析好的 JSON」⇒ 解析逻辑改了 JSON 不会变 ⇒ **断言没有判别力**。
 * ⇒ 把**一份真实 ms 的几何**存成夹具，门禁直接喂给共享纯函数 ⇒ 解析逻辑被改坏时门禁立刻红。
 *
 * 用法：node .tools/make-ms-geometry-fixtures.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(os.tmpdir(), 'msgeom-cache');
const OUT_DIR = path.join(ROOT, '.tools/fixtures/mark-scheme');
const PYTHON = process.env.PYTHON || 'python';

/** 每种格式各留一份（覆盖三种版式） */
const TARGETS = [
  { key: 'ap_math-cs_AB_2505', expect: 'ap' },
  { key: 'aqa_maths_M2_2601', expect: 'aqa' },
  { key: 'edexcel_maths_D1_2606', expect: 'edexcel' }
];

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const r1 = (n) => Math.round(n * 10) / 10;

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const t of TARGETS) {
  const cacheFile = path.join(CACHE, `${t.key}-ms.json`);
  if (!fs.existsSync(cacheFile)) {
    console.error(`缺缓存 ${cacheFile} ⇒ 先跑 parse-paper-mark-schemes.mjs`);
    process.exit(2);
  }
  const doc = readJson(cacheFile);
  const slim = {
    note: `来自 ${t.key} 的 ms.pdf（文字几何）。由 .tools/make-ms-geometry-fixtures.mjs 生成，勿手改。`,
    expectFormat: t.expect,
    pages: (doc.pages || []).map((p) => ({
      page: p.page,
      width: r1(p.width),
      height: r1(p.height),
      words: (p.words || []).map((w) => ({
        t: w.t,
        x0: r1(w.x0),
        x1: r1(w.x1),
        top: r1(w.top),
        bottom: r1(w.bottom)
      })),
      /* ⚠️ `tables` 必须一起留：表头定位（Scheme/Marks、Answer/Marks/Comments）
       * 依赖**表格单元格的几何**，只留 words 会让解析器「找不到表头」⇒ 整页不解析。
       * （实测：去掉 tables 后 AQA/Edexcel 夹具的给分点数从 78/69 掉到 0。）
       * ⚠️ tables 的结构是 `{bbox, cols, row0}`（不是 `rows`）⇒ 原样保留，不做结构改写。 */
      tables: p.tables || []
    }))
  };
  const out = path.join(OUT_DIR, `${t.key}-ms.json`);
  fs.writeFileSync(out, JSON.stringify(slim), 'utf8');
  console.log(`${out}\t${(fs.statSync(out).size / 1024).toFixed(0)}KB`);
}
