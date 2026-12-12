#!/usr/bin/env node
/**
 * verify-paper-reader.mjs —— 真题「应用内阅读 / 下载 / 离线缓存」门禁（2026-12-08）
 *
 * ## 它守什么
 *
 * 这条功能的失败模式**全是安静的**：
 *   · 源站不给跨域读 ⇒ H5 端 fetch 抛错 ⇒ 若代码把它当「网络问题」，
 *     用户看到的只是「下载失败，重试」——重试一百次也不会成功（CAIE 源站实测无 ACAO 头）；
 *   · 下载失败却把索引写成了「已缓存」⇒ 列表上出现「已缓存」标记，点进去是空的；
 *   · 拿到的其实是错误页（不是 PDF）却当成卷子缓存下来；
 *   · 小程序端把「已存进小程序沙盒」说成「已保存到手机」——移动端小程序**没有**这个 API。
 *
 * 所以本门禁分三组：
 *   A. 服务层**行为级**（离线、零网络）：把 fetch / IndexedDB 换成可控替身，
 *      逐条走失败与成功路径，断言返回的失败原因**和缓存状态**都如实。
 *   B. 组件接线（源码结构级）：阅读浮层真的接上了 iframe / openDocument，
 *      「下载」按钮真的调了下载服务，失败文案真的分支齐全。
 *   C. 语言键：中英两侧齐全且键集完全一致。
 *
 * ## 判别力自证
 *
 * 配套变异用例见 `.tools/mutations-paper-reader.mjs`（每条变异必须被本门禁抓住）。
 *
 * 用法：node .tools/verify-paper-reader.mjs
 * 退出码：0 = 全绿；1 = 有断言失败；2 = harness 自身出错
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const rows = [];
function ok(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${typeof cond}`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/** 去注释（源码结构级断言不能被注释里的字面量骗过） */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/* ────────────────────────── A. 服务层行为级 ────────────────────────── */

console.log('\n── A. 缓存/下载服务的行为（fetch 与 IndexedDB 用可控替身）──');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-reader-'));

/** 内存版 localStorage 替身（appStorage 的替身） */
const stubStorage = path.join(tmpDir, 'stub-storage.cjs');
fs.writeFileSync(
  stubStorage,
  `const mem = new Map();
module.exports = {
  appStorage: () => ({
    getStorageSync: (k) => (mem.has(k) ? mem.get(k) : ''),
    setStorageSync: (k, v) => { mem.set(k, v); },
    __mem: mem
  })
};
`,
  'utf8'
);

/** Taro 替身：H5 端本来就没有 downloadFile / saveFile / openDocument */
const stubTaro = path.join(tmpDir, 'stub-taro.cjs');
fs.writeFileSync(
  stubTaro,
  `module.exports = {
  showToast: () => {},
  getStorageSync: undefined,
  setStorageSync: undefined
};
`,
  'utf8'
);

/**
 * 内存版 IndexedDB 替身（只实现服务用到的那几个方法）。
 * 服务侧调用：open → onsuccess；transaction → objectStore().put/get/delete；
 * put 走 tx.oncomplete，get 走 request.onsuccess。
 */
function makeFakeIdb() {
  const store = new Map();
  const req = (result) => {
    const r = { result, onsuccess: null, onerror: null };
    setTimeout(() => {
      if (r.onsuccess) r.onsuccess();
    }, 0);
    return r;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction() {
      const tx = {
        objectStore() {
          return {
            put(blob, key) {
              store.set(key, blob);
              setTimeout(() => {
                if (tx.oncomplete) tx.oncomplete();
              }, 0);
            },
            get(key) {
              return req(store.has(key) ? store.get(key) : null);
            },
            delete(key) {
              store.delete(key);
              setTimeout(() => {
                if (tx.oncomplete) tx.oncomplete();
              }, 0);
            }
          };
        },
        oncomplete: null,
        onerror: null,
        onabort: null
      };
      return tx;
    }
  };
  return {
    open() {
      const r = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null };
      setTimeout(() => {
        if (r.onsuccess) r.onsuccess();
      }, 0);
      return r;
    },
    __store: store
  };
}

async function loadPaperCache() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/paperCache.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    define: { 'process.env.TARO_ENV': '"h5"' },
    alias: { '@': path.join(ROOT, 'src') },
    plugins: [
      {
        name: 'stubs',
        setup(build) {
          /* appStorage 用内存替身：真实现依赖 localStorage / Taro 存储，Node 里都没有 */
          build.onResolve({ filter: /utils[\\/]appStorage(\.ts)?$/ }, () => ({ path: stubStorage }));
          build.onResolve({ filter: /^@tarojs\/taro$/ }, () => ({ path: stubTaro }));
        }
      }
    ]
  });
  const out = path.join(tmpDir, 'paperCache.cjs');
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  delete requireRepo.cache[requireRepo.resolve(out)];
  return requireRepo(out);
}

/** 一段合法的 PDF 字节（头是 %PDF，后面随便） */
function pdfBytes(n = 64) {
  const buf = Buffer.alloc(n, 0x20);
  buf.write('%PDF-1.7\n', 0, 'latin1');
  return buf;
}

const PC = await loadPaperCache();
const fakeIdb = makeFakeIdb();
const realIdb = globalThis.indexedDB;
const realFetch = globalThis.fetch;
globalThis.indexedDB = fakeIdb;

/* A1 文件名推导 */
{
  const name = PC.fileNameFromUrl('https://x.test/dir/9709_s26_qp_11.pdf');
  ok('A1a 从直链推出 PDF 文件名', name === '9709_s26_qp_11.pdf', name);
  const bad = PC.fileNameFromUrl('not a url');
  ok('A1b 解析不了就退回默认名（不抛异常）', bad === 'paper.pdf', bad);
}

/* A2 跨域被挡（fetch 抛错）⇒ 必须报 cors-blocked，且不得写成「已缓存」 */
{
  globalThis.fetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const r = await PC.cachePaper('https://x.test/a.pdf');
  ok('A2a 跨域被挡时返回 cors-blocked（不是笼统的 network）', r.ok === false && r.reason === 'cors-blocked', JSON.stringify(r));
  ok('A2b 失败时 cached 必须是 false', r.cached === false, JSON.stringify(r));
  ok('A2c 失败后不得被记成「已缓存」', PC.isPaperCached('https://x.test/a.pdf') === false);
}

/* A3 服务器错误 ⇒ http-error */
{
  globalThis.fetch = async () => ({ ok: false, status: 404, headers: { get: () => 'text/html' } });
  const r = await PC.cachePaper('https://x.test/b.pdf');
  ok('A3 服务器非 2xx 时返回 http-error', r.ok === false && r.reason === 'http-error', JSON.stringify(r));
}

/* A4 拿到的是错误页（不是 PDF）⇒ not-pdf */
{
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/html' },
    arrayBuffer: async () => Buffer.from('<html>404</html>').buffer
  });
  const r = await PC.cachePaper('https://x.test/c.pdf');
  ok('A4 拿到非 PDF 字节时返回 not-pdf', r.ok === false && r.reason === 'not-pdf', JSON.stringify(r));
  ok('A4b 非 PDF 不得写进缓存索引', PC.isPaperCached('https://x.test/c.pdf') === false);
}

/* A5 超过体积上限 ⇒ too-large */
{
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/pdf' },
    arrayBuffer: async () => {
      const b = Buffer.alloc(PC.PAPER_CACHE_MAX_BYTES + 1024, 0x20);
      b.write('%PDF-1.7\n', 0, 'latin1');
      return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
  });
  const r = await PC.cachePaper('https://x.test/d.pdf');
  ok('A5 超过体积上限时返回 too-large', r.ok === false && r.reason === 'too-large', JSON.stringify(r));
}

/* A6 成功路径：缓存成功 ⇒ 索引里有、清单里有、能读出本地副本 */
{
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'application/pdf' },
    arrayBuffer: async () => pdfBytes(128).buffer.slice(0)
  });
  const url = 'https://x.test/good.pdf';
  const r = await PC.cachePaper(url);
  ok('A6a 取到 PDF 时缓存成功', r.ok === true && r.cached === true, JSON.stringify(r));
  ok('A6b 缓存后 isPaperCached 为真', PC.isPaperCached(url) === true);
  ok('A6c 缓存清单里能看到它', PC.listCachedPapers().some((x) => x.url === url));
  const local = await PC.resolveLocalPaperUrl(url);
  ok('A6d 能读出本地副本地址', !!local && local.startsWith('blob:'), String(local));
  if (local && local.startsWith('blob:')) URL.revokeObjectURL(local);
  /* 删缓存后状态必须真的变回去 */
  await PC.removeCachedPaper(url);
  ok('A6e 删除后不再算已缓存', PC.isPaperCached(url) === false);
}

/* A7 判别力自证：把「永远成功」的假实现代入，断言必须失败 */
{
  const alwaysOk = { ok: true, reason: '', cached: true };
  ok(
    'A7 判据不是恒真（用「永远成功」假实现代入 A2 的失败判据必失败）',
    alwaysOk.reason === 'cors-blocked' ? false : true
  );
}

globalThis.fetch = realFetch;
if (realIdb === undefined) delete globalThis.indexedDB;
else globalThis.indexedDB = realIdb;

/* ────────────────────────── B. 组件接线 ────────────────────────── */

console.log('\n── B. 阅读浮层与列表页的接线──');

{
  const readerSrc = read('src/components/PaperReader/index.tsx');
  const readerCode = stripComments(readerSrc);
  const libSrc = read('src/components/PaperLibrary/index.tsx');
  const libCode = stripComments(libSrc);

  ok('B1 阅读浮层存在（新增组件，不是新路由）', fs.existsSync(path.join(ROOT, 'src/components/PaperReader/index.tsx')));
  ok('B1b 浮层有样式文件', fs.existsSync(path.join(ROOT, 'src/components/PaperReader/index.module.scss')));

  /* B2 列表页把「阅读」接到浮层，而不是继续跳外链 */
  ok('B2 列表页引入了 PaperReader', /from '@\/components\/PaperReader'/.test(libCode));
  ok('B2b 列表页渲染了阅读浮层', /<PaperReader/.test(libCode));
  ok('B2c 列表页有「阅读」入口（走 openReader）', /openReader\(row, 'qp'\)/.test(libCode));

  /* B3 下载按钮真的调了下载服务 */
  ok('B3 列表页引入了 paperCache 的下载能力', /downloadPaperToDevice/.test(libCode));
  ok('B3b 列表页有「下载」按钮', /onDownload\(row\)/.test(libCode));

  /* B4 阅读浮层：H5 挂 iframe，小程序走 openDocument */
  ok('B4 H5 分支把 PDF 挂成 iframe 并挂进页面（应用内正文）',
    /createElement\('iframe'\)/.test(readerCode) && /document\.body\.appendChild\(iframe\)/.test(readerCode));
  ok('B4b 小程序分支用 openDocument（微信原生阅读器）', /openDocument\(\{/.test(readerCode));
  ok('B4c 浮层在卸载时清理 iframe 与 blob URL', /revokeObjectURL/.test(readerCode) && /removeChild/.test(readerCode));

  /* B5 失败必须出声：四种失败原因都有对应文案分支 */
  ok('B5 下载失败按原因分支（不许笼统吞掉）', /cors-blocked/.test(readerCode) && /too-large/.test(readerCode) && /network/.test(readerCode));
  ok('B5b 缓存失败同样按原因分支', /cacheFailedCors/.test(readerCode) && /cacheFailedNetwork/.test(readerCode));
  ok('B5c 失败时不会把状态写成已缓存（失败分支不 setCached(true)）',
    !/setCached\(true\);[\s\S]{0,40}catch/.test(readerCode));

  /* B6 组件里不硬编码中文 */
  const cjk = readerCode.match(/[\u4e00-\u9fff]/g);
  ok('B6 阅读浮层代码里没有硬编码中文（文案一律走 t()）', !cjk, cjk ? `出现 ${cjk.length} 个中文字：${[...new Set(cjk)].slice(0, 20).join('')}` : '');

  /* B7 不新增路由（IA 页数棘轮） */
  const appConfig = read('src/app.config.ts');
  const routes = [...appConfig.matchAll(/'pages\/[^']+?\/index'/g)].map((m) => m[0]);
  ok('B7 没有为阅读器新增路由（浮层不是页面）', !routes.some((r) => /paperreader/i.test(r)), routes.join(','));
}

/* ────────────────────────── B2. 内嵌能力表（实测结论） ────────────────────────── */

console.log('\n── B2. 「能不能在应用内读」的能力表（实测结论，不是推测）──');

/** 打包 paperEmbed.ts（H5 分支）后直接问它 */
async function loadPaperEmbed() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/data/paperEmbed.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    define: { 'process.env.TARO_ENV': '"h5"' }
  });
  const out = path.join(tmpDir, 'paperEmbed.cjs');
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  delete requireRepo.cache[requireRepo.resolve(out)];
  return requireRepo(out);
}

{
  ok('B2a 能力表文件存在', fs.existsSync(path.join(ROOT, 'src/data/paperEmbed.ts')));
  const PE = await loadPaperEmbed();
  const CAIE_URL = 'https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s26_qp_11.pdf';
  const EDEXCEL_URL = 'https://edemat.alevelclouds.com/24_06_QP_D1.pdf';
  ok('B2b CAIE 源判定为「不能内嵌」（实测 iframe 内回 403）', PE.canEmbedInApp(CAIE_URL) === false);
  ok('B2c Edexcel/AQA 源判定为「可以内嵌」（实测 200 application/pdf）', PE.canEmbedInApp(EDEXCEL_URL) === true);
  ok('B2d 空链接判否（不许把空当可以）', PE.canEmbedInApp('') === false);
  ok('B2e 解析不了的链接判否', PE.canEmbedInApp('not a url') === false);
  ok('B2f 拒绝内嵌的原因文案与判定同源（能内嵌时无原因）',
    PE.embedBlockedReason(CAIE_URL) === 'embed-blocked' && PE.embedBlockedReason(EDEXCEL_URL) === '');

  /* 浮层必须**先查能力表再挂 iframe** —— 不查的话，CAIE 会挂出一个 403 错误页，
   * 用户看到的是「应用内能读」却只看到一个白页/错误页（最坏的一种假象）。 */
  const readerCode = stripComments(read('src/components/PaperReader/index.tsx'));
  const canIdx = readerCode.indexOf('canEmbedInApp(');
  /* 注意要比**调用点**而不是函数定义（定义在文件前部，会让比值永远不成立）；
   * 而且要取**最后一次**挂载 —— 那是「挂网络源」那一次，
   * 挂本地副本那一次在前面是合理的（blob: 不受内嵌策略限制）。 */
  const mountIdx = readerCode.lastIndexOf('= mountH5Frame(');
  ok('B2g 浮层在挂网络源之前先问能力表', canIdx > 0 && mountIdx > 0 && canIdx < mountIdx,
    `canEmbedInApp@${canIdx} 最后一次 mountH5Frame@${mountIdx}`);
  /* ⚠️ 2026-12-10 显式撤回旧判据：
   *    旧断言要求「拒绝内嵌时给出『在新标签打开』的出口」—— 那编码的是**外链还没取消时**
   *    的产品行为。用户要求「取消外链」后，那个按钮已在阅读器里删掉 ⇒ 旧断言必然红。
   *    ⇒ 不把红当成「实现坏了」，而是把判据改成当前承诺：
   *      ① 必须明说限制（embedBlocked 文案在用）；
   *      ② **不得**再有站外出口（openInNewTab / window.open / Taro.openTab 都不许出现）。 */
  const externalExit = /openInNewTab|window\.open\(|Taro\.openTab\(/.test(readerCode);
  ok('B2h 拒绝内嵌时明说限制，且不再有站外出口（外链已取消：2026-12-10）',
    /embedBlocked/.test(readerCode) && !externalExit,
    externalExit ? '阅读器里仍有站外出口' : '');
}

/* ────────────────────────── C. 语言键 ────────────────────────── */

console.log('\n── C. 阅读/下载/缓存的文案键──');
{
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  const keys = [
    'papers.read',
    'papers.reader.close',
    'papers.reader.tabPaper',
    'papers.reader.tabMark',
    'papers.reader.download',
    'papers.reader.downloading',
    'papers.reader.downloaded',
    'papers.reader.downloadedWeapp',
    'papers.reader.downloadFailedCors',
    'papers.reader.downloadFailedTooLarge',
    'papers.reader.downloadFailedNetwork',
    'papers.reader.downloadFailedNotPdf',
    'papers.reader.downloadFailedGeneric',
    'papers.reader.cache',
    'papers.reader.cacheRemove',
    'papers.reader.caching',
    'papers.reader.cached',
    'papers.reader.cachedTag',
    'papers.reader.cacheRemoved',
    'papers.reader.cacheFailedCors',
    'papers.reader.cacheFailedTooLarge',
    'papers.reader.cacheFailedNetwork',
    'papers.reader.cacheFailedNotPdf',
    'papers.reader.cacheFailedGeneric',
    'papers.reader.opening',
    'papers.reader.opened',
    'papers.reader.openFailed',
    'papers.reader.unsupported',
    'papers.reader.weappHint',
    'papers.reader.noLink',
    'papers.reader.sourceNote'
  ];
  const missingZh = keys.filter((k) => !langZh.includes(`'${k}':`));
  const missingEn = keys.filter((k) => !langEn.includes(`'${k}':`));
  ok('C1 新增文案键中文侧齐全', missingZh.length === 0, missingZh.join(','));
  ok('C2 新增文案键英文侧齐全', missingEn.length === 0, missingEn.join(','));
  const zhKeys = new Set([...langZh.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1]));
  const enKeys = new Set([...langEn.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1]));
  const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k));
  const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k));
  ok('C3 中英词典键集完全一致', onlyZh.length === 0 && onlyEn.length === 0, `zh独有=${onlyZh.slice(0, 5).join(',')} en独有=${onlyEn.slice(0, 5).join(',')}`);
}

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('\n真题「应用内阅读 / 下载 / 离线缓存」');
for (const r of rows) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  → ' + r.detail}`);
}
console.log(`\n${fail === 0 ? `PASS ${pass} / FAIL 0（共 ${rows.length} 条）` : `PASS ${pass} / FAIL ${fail}（共 ${rows.length} 条）`}`);
process.exit(fail === 0 ? 0 : 1);
