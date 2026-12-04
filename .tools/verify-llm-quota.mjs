#!/usr/bin/env node
/**
 * verify-llm-quota.mjs —— LLM 调用额度闸门（2026-11-29）
 *
 * 背景（本次要修的三处「没有额度限制的 LLM 调用」）：
 *
 *   ① cloudfunctions/extract/index.js —— 全文**无** usage 集合读写、**无** quota 判定，
 *      :152 直接 callLLM(...)（带图时走更贵的 GLM-4V-Flash）。
 *      同族的 chat/index.js 有 FREE_VOICE_QUOTA = 20、webSearch/index.js 有
 *      INTEL_DAILY_LIMIT = 10 —— **只有 extract 是裸奔的** ⇒ 改包客户端可无限刷 LLM。
 *
 *   ② cloudfunctions/webSearch/index.js 的 aiFilter —— 注释自称「不涉及任何用户数据，
 *      故不需要 openid」，直接取 LLM_API_KEY、max_tokens 2600、候选上限 110，**无任何配额**。
 *
 *   ③ cloudfunctions/webSearch/index.js 的 searchNews —— Bing RSS 失败即回落
 *      searchNewsByLLM(kw)（带 Authorization 打外部 LLM），**无缓存、无额度**，
 *      且关键词由用户控制地送进外部 LLM。
 *
 *   ④ 顺带：webSearch 的 consumeIntelQuota 是**读-改-写**（usage.intelUsed + 1），
 *      并发会丢计数 ⇒ 限额可被绕过（chat/index.js:717 用 _.inc(1) 才是原子）。
 *
 * 本门禁是**静态接线判据**（不联网、不连数据库）：断言这些闸门真的写在源码里，
 * 且写在了「调 LLM 之前」。为什么静态就够：额度闸门防的是「改包客户端直接调云函数」，
 * 那条路径上唯一能信任的就是服务端代码本身。
 *
 * 判别力自证（--baseline）：
 *   用 `git show HEAD:<file>` 取**改动前**的版本跑同一套断言，必须 FAIL ——
 *   否则这门禁就是「永远绿」的假门禁。
 *
 * 用法：
 *   node .tools/verify-llm-quota.mjs                    # 跑当前工作区
 *   node .tools/verify-llm-quota.mjs --baseline         # 工作区须 PASS + HEAD 版本须 FAIL
 *   node .tools/verify-llm-quota.mjs --src-dir <dir>    # 对另一份源码树跑（变异演练用）
 *
 * 退出码：0 = 全绿；1 = 有断言失败；2 = harness 自身出错（文件缺失/git 不可用等）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
// git 可执行文件解析器（与 .tools 下其它脚本共用）：PATH 里没有 git 的机器上也能找到
const { resolveGit, describeGitCandidates } = require('./lib/git.cjs');

/* ------------------------------------------------------------------ *
 * 断言框架
 * ------------------------------------------------------------------ */
let pass = 0;
let fail = 0;
let total = 0;
const rows = [];
function ok(name, cond, detail = '') {
  total += 1;
  if (cond === true) {
    pass += 1;
    console.log('  PASS  ' + name);
  } else {
    fail += 1;
    console.log('  FAIL  ' + name + (detail ? '  → ' + detail : ''));
    rows.push(name);
  }
}

/**
 * 剥注释后再匹配。
 *
 * ⚠️ 判据纪律：第一版把 `usage.xxxUsed + 1` 这种**禁用写法**写进注释里，
 *   注释一剥就看不见判据了（或者反过来：判据只认注释里的字样）——
 *   所以这里统一用「剥注释后的代码」做匹配，与 verify-ai-quota.mjs / verify-prelaunch-fixes.js 同口径。
 *
 * ⚠️ 换行必须先归一：仓库里 CRLF 与 LF 混存（cloudfunctions/extract 与 webSearch 都是 CRLF），
 *   按 `\n}\n` 找函数结尾时，CRLF 下永远匹配不上 ⇒ 取到的「函数体」会一路滑到文件末尾
 *   ⇒ 判据会拿别的函数的代码来判（2026-11-29 实测踩到：A13 因此在正确代码上报红）。
 */
const normalize = (s) => String(s || '').replace(/\r\n/g, '\n');
const stripComments = (s) =>
  normalize(s)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

/** 取 `const <name> = { ... };` 这段对象字面量的源码（与 verify-cloudfunctions-flow.mjs 同款） */
function objLiteral(src, name) {
  const i = src.search(new RegExp(`const\\s+${name}\\s*=\\s*\\{`));
  if (i < 0) return '';
  const rest = src.slice(i);
  const close = /\n\};/.exec(rest);
  return close ? rest.slice(0, close.index + close[0].length) : rest;
}

/** 取 `if (action === 'x') { ... }` 这个分支的源码（到下一个 action 分支为止） */
function branchOf(src, action) {
  const start = src.indexOf(`action === '${action}'`);
  if (start < 0) return '';
  const next = src.indexOf("action === '", start + 12);
  return src.slice(start, next < 0 ? src.length : next);
}

/** 取某个具名函数的源码（到函数结尾的 `}` 为止） */
function fnOf(src, name) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) return '';
  const j = src.indexOf('\n}\n', i);
  return src.slice(i, j < 0 ? src.length : j);
}

/** 读-改-写式的额度自增：`xxxUsed = ... + 1` / `xxxUsed: ... + 1`（原子写法 _.inc(1) 不会命中） */
const RMW_INC = /\w*Used\s*[:=][^;\n]*\+\s*1\b/;

/* ------------------------------------------------------------------ *
 * A. extract 云函数：额度判定 + 原子计数 + 分档
 * ------------------------------------------------------------------ */
function checkExtract(raw) {
  console.log('\n── A. extract 云函数（调 LLM 之前必须过额度闸门）──');
  const src = stripComments(raw);

  const llmIdx = src.indexOf('callLLM(');
  // ⚠️ 必须找**调用点**（await checkExtractQuota(...)），不能只找函数定义 ——
  //   定义还在、调用被删掉时，只认定义的判据会假绿（变异实测）。
  const quotaIdx = src.indexOf('await checkExtractQuota(');
  const consumeIdx = src.indexOf('await consumeExtractQuota(');
  const tierIdx = src.indexOf('const tier = ');

  ok('A1 extract 调 LLM 的地方存在（判据锚点本身有效）', llmIdx > 0, `idx=${llmIdx}`);

  ok(
    'A2 extract 在调 LLM **之前**有额度判定',
    quotaIdx > 0 && llmIdx > 0 && quotaIdx < llmIdx,
    `quota=${quotaIdx} llm=${llmIdx}`
  );

  ok(
    'A3 extract 只有一处 LLM 调用（视觉/文本共用它 ⇒ 不存在绕过额度的第二条路径）',
    (src.match(/callLLM\(/g) || []).length === 1,
    `callLLM 出现 ${(src.match(/callLLM\(/g) || []).length} 次`
  );

  ok(
    'A4 extract 的额度计数是**原子写**（_.inc），不是读-改-写',
    /_\.inc\(/.test(src),
    '源码里没有 _.inc('
  );

  ok(
    'A5 extract 里没有读-改-写的额度自增（usage.xxxUsed + 1 这类写法）',
    !RMW_INC.test(src),
    RMW_INC.test(src) ? '命中：' + (src.match(RMW_INC) || [])[0] : ''
  );

  ok(
    'A6 extract 的额度计数落在 usage 集合上（与 chat / webSearch 同一账本）',
    /collection\('usage'\)/.test(src),
    '没找到 collection(\'usage\')'
  );

  // 额度判定必须对本月**所有** usage 文档求和：并发首访会建出第二条文档，
  // 只看其中一条 ⇒ 用量被藏起来 ⇒ 额度翻倍（限额被绕过的一种形态）。
  const exUsageFn = fnOf(src, 'getUsageDoc');
  const exQuotaFn = fnOf(src, 'checkExtractQuota');
  ok(
    'A13 extract 的额度判定对本月**所有** usage 文档求和（并发建出的第二条不能藏用量）',
    /where\(\{\s*openid\s*,\s*month\s*\}\)\s*\.get\(\)/.test(exUsageFn) &&
      !/limit\(1\)/.test(exUsageFn) &&
      /\.reduce\(/.test(exQuotaFn),
    'usage 读取用了 limit(1) 或额度判定没有求和'
  );

  ok(
    'A7 extract 在调 LLM 之前就**消耗**额度（计数不能放在 LLM 之后）',
    consumeIdx > 0 && llmIdx > 0 && consumeIdx < llmIdx,
    `consume=${consumeIdx} llm=${llmIdx}`
  );

  // ---- 分档（vision 更贵） ----
  const tiers = objLiteral(src, 'EXTRACT_TIERS');
  const textLimit = /const EXTRACT_MONTHLY_LIMIT\s*=\s*(\d+)/.exec(src);
  const visionLimit = /const EXTRACT_VISION_MONTHLY_LIMIT\s*=\s*(\d+)/.exec(src);

  ok(
    'A8 extract 有额度**分档**表（text / vision 两档，各有独立计数器与上限）',
    /text:\s*\{/.test(tiers) &&
      /vision:\s*\{/.test(tiers) &&
      (tiers.match(/field:\s*'[^']+'/g) || []).length >= 2 &&
      (tiers.match(/limit:\s*[A-Z_]+/g) || []).length >= 2,
    tiers.slice(0, 160)
  );

  ok(
    'A9 vision 档的上限**更严**于 text 档（视觉模型单价更高 ⇒ 额度更少）',
    !!textLimit && !!visionLimit && Number(visionLimit[1]) > 0 && Number(visionLimit[1]) < Number(textLimit[1]),
    `text=${textLimit && textLimit[1]} vision=${visionLimit && visionLimit[1]}`
  );

  ok(
    "A10 档位由**用途 / 是否带截图**决定（截图比价 ⇒ priceVision；带图 ⇒ vision）",
    /purpose === 'price' \? 'priceVision' :/.test(src) && /images\.length > 0 \? 'vision' : 'text'/.test(src),
    "没找到 `purpose === 'price' ? 'priceVision' : images.length > 0 ? 'vision' : 'text'`"
  );

  ok(
    'A10b 截图比价有独立的计数器（不与收件箱视觉额度共享字段）',
    /priceVision:/.test(src) && src.includes("'priceVisionUsed'"),
    'priceVision 档没有独立 field'
  );

  ok(
    'A11 额度判定用的是当前档位（await checkExtractQuota(OPENID, tier)）',
    /await checkExtractQuota\(\s*OPENID\s*,\s*tier\s*\)/.test(src),
    '额度判定没有传 tier'
  );

  // ---- vision 分支不能绕过额度 ----
  const win = tierIdx > 0 && llmIdx > tierIdx ? src.slice(tierIdx, llmIdx) : '';
  const bypass =
    /tier\s*!==/.test(win) ||
    /tier\s*===\s*'text'/.test(win) ||
    /images\.length\s*===\s*0/.test(win) ||
    /images\.length\s*>\s*0\s*\?\s*'text'/.test(win);
  ok(
    'A12 vision 分支不能绕过额度（选档 → 调 LLM 之间不得出现按档位跳过计数的条件）',
    win !== '' && !bypass,
    bypass ? '选档到调 LLM 之间出现了按档位跳过的条件：' + win.slice(0, 200) : win === '' ? '取不到选档到调 LLM 的窗口' : ''
  );
}

/* ------------------------------------------------------------------ *
 * B. webSearch：aiFilter / searchNews / 原子计数
 * ------------------------------------------------------------------ */
function checkWebSearch(raw) {
  console.log('\n── B. webSearch 云函数（aiFilter / searchNews / 原子计数）──');
  const src = stripComments(raw);

  ok(
    'B1 webSearch 拿到了 db.command（原子计数的前提）',
    /const _ = db\.command;/.test(src),
    '没找到 const _ = db.command;'
  );

  ok(
    'B2 webSearch 的额度计数是**原子写**（_.inc），不是读-改-写',
    /_\.inc\(/.test(src),
    '源码里没有 _.inc('
  );

  ok(
    'B3 webSearch 里没有读-改-写的额度自增（usage.intelUsed + 1 这类写法）',
    !RMW_INC.test(src),
    RMW_INC.test(src) ? '命中：' + (src.match(RMW_INC) || [])[0] : ''
  );

  ok(
    'B4 webSearch 的日额度口径与 INTEL_DAILY_LIMIT 对齐（同一计数器 intelUsed / intelDate）',
    /const INTEL_DAILY_LIMIT = \d+;/.test(src) &&
      /intelUsed/.test(src) &&
      /intelDate/.test(src) &&
      /used < INTEL_DAILY_LIMIT/.test(src),
    '日额度计数器或上限口径对不上'
  );

  /* ---- aiFilter ---- */
  const ai = branchOf(src, 'aiFilter');
  ok('B5 找得到 aiFilter 分支（判据锚点本身有效）', ai !== '', '没找到 action === \'aiFilter\'');
  ok(
    'B6 aiFilter 有 **openid 门槛**（解析不到身份就明确拒绝）',
    /no openid/.test(ai) && /(callerOpenid|resolveCallerOpenid)/.test(ai),
    'aiFilter 分支里没有身份门槛'
  );
  ok(
    'B7 aiFilter 不认客户端自传的 openid（身份只能来自微信上下文或内部令牌）',
    !/event\s*&&\s*event\.openid/.test(ai) && !/event\.openid/.test(ai),
    'aiFilter 分支里出现了 event.openid'
  );
  const aiQuotaIdx = ai.indexOf('await checkIntelQuota(');
  const aiConsumeIdx = ai.indexOf('await consumeIntelQuota(');
  const aiLlmIdx = ai.indexOf('https.request(');
  ok(
    'B8 aiFilter 有额度判定，且判定在**打 LLM 之前**',
    aiQuotaIdx > 0 && aiLlmIdx > 0 && aiQuotaIdx < aiLlmIdx,
    `quota=${aiQuotaIdx} llm=${aiLlmIdx}`
  );
  ok(
    'B9 aiFilter 在打 LLM 之前消耗额度（计数不能放在请求之后）',
    aiConsumeIdx > 0 && aiLlmIdx > 0 && aiConsumeIdx < aiLlmIdx,
    `consume=${aiConsumeIdx} llm=${aiLlmIdx}`
  );

  /* ---- searchNews ---- */
  const sn = branchOf(src, 'searchNews');
  const snFn = fnOf(src, 'searchNewsOnline');
  ok('B10 找得到 searchNews 分支与检索函数（判据锚点本身有效）', sn !== '' && snFn !== '', 'searchNews 分支或 searchNewsOnline 找不到');
  ok(
    'B11 searchNews 有 **openid 门槛**（额度要按人记 ⇒ 必须有身份）',
    /no openid/.test(sn) && /(callerOpenid|resolveCallerOpenid)/.test(sn),
    'searchNews 分支里没有身份门槛'
  );
  ok(
    'B12 searchNews 的关键词由**服务端**校验（长度 + 字符集）',
    /normalizeSearchKeyword\(/.test(sn) &&
      /const SEARCH_KEYWORD_MAX = \d+;/.test(src) &&
      /SEARCH_KEYWORD_RE/.test(src),
    '关键词校验缺失'
  );
  const kwFn = fnOf(src, 'normalizeSearchKeyword');
  ok(
    'B13 关键词校验真的查了长度上限与字符集白名单',
    /SEARCH_KEYWORD_MAX/.test(kwFn) && /SEARCH_KEYWORD_RE\.test/.test(kwFn),
    kwFn.slice(0, 200)
  );
  ok(
    'B14 searchNews 有**短期结果缓存**（缓存键 + 命中判断 + TTL）',
    /readSearchCache\(/.test(snFn) &&
      /writeSearchCache\(/.test(snFn) &&
      /const SEARCH_CACHE_MS = \d+/.test(src) &&
      /shortHash\(/.test(snFn),
    snFn.slice(0, 200)
  );
  const cacheFn = fnOf(src, 'readSearchCache');
  ok(
    'B15 缓存有**命中判断**（过期即视为未命中）',
    /SEARCH_CACHE_MS/.test(cacheFn) && /return null;/.test(cacheFn),
    cacheFn.slice(0, 200)
  );
  const snQuotaIdx = snFn.indexOf('await checkIntelQuota(');
  const snLlmIdx = snFn.indexOf('searchNewsByLLM(');
  ok(
    'B16 searchNews 的 LLM 兜底有额度判定，且判定在**打 LLM 之前**',
    snQuotaIdx > 0 && snLlmIdx > 0 && snQuotaIdx < snLlmIdx,
    `quota=${snQuotaIdx} llm=${snLlmIdx}`
  );
  ok(
    'B17 searchNews 的缓存命中在检索之前（命中就不打 LLM）',
    snFn.indexOf('readSearchCache(') > 0 && snFn.indexOf('readSearchCache(') < snLlmIdx,
    '缓存读不在 LLM 兜底之前'
  );

  // 同 A13：日额度判定必须对本月**所有** usage 文档求和
  const wsUsageFn = fnOf(src, 'getUsageDoc');
  const wsQuotaFn = fnOf(src, 'checkIntelQuota');
  ok(
    'B18 webSearch 的日额度判定对本月**所有** usage 文档求和（并发建出的第二条不能藏用量）',
    /where\(\{\s*openid\s*,\s*month\s*\}\)\s*\.get\(\)/.test(wsUsageFn) &&
      !/limit\(1\)/.test(wsUsageFn) &&
      /\.reduce\(/.test(wsQuotaFn),
    'usage 读取用了 limit(1) 或额度判定没有求和'
  );
}

/* ------------------------------------------------------------------ *
 * 跑一遍
 * ------------------------------------------------------------------ */
function readFileOrThrow(file) {
  if (!fs.existsSync(file)) throw new Error(`文件不存在: ${file}`);
  return fs.readFileSync(file, 'utf8');
}

function collect(srcRoot) {
  return {
    extract: readFileOrThrow(path.join(srcRoot, 'cloudfunctions', 'extract', 'index.js')),
    webSearch: readFileOrThrow(path.join(srcRoot, 'cloudfunctions', 'webSearch', 'index.js'))
  };
}

function runAll(srcRoot, title) {
  if (title) console.log(`\n===== ${title} =====`);
  const files = collect(srcRoot);
  checkExtract(files.extract);
  checkWebSearch(files.webSearch);
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */
const argv = process.argv.slice(2);
const srcDirArg = argv.find((a) => a.startsWith('--src-dir=')) || (argv.includes('--src-dir') ? argv[argv.indexOf('--src-dir') + 1] : '');
const BASELINE = argv.includes('--baseline');

try {
  if (srcDirArg) {
    runAll(path.resolve(ROOT, srcDirArg), `源码树 ${path.resolve(ROOT, srcDirArg)}`);
  } else {
    runAll(ROOT, '当前工作区');
  }
} catch (err) {
  console.error('harness 出错：' + (err && err.message ? err.message : err));
  process.exit(2);
}

if (BASELINE) {
  /* ---------- 判别力自证：改动前的版本必须 FAIL ---------- */
  console.log('\n===== 判别力自证：git show HEAD:<file> 的改动前版本 =====');
  const GIT = resolveGit();
  if (!GIT) {
    console.error(
      `找不到可用的 git 可执行文件（已尝试: ${describeGitCandidates()}）。\n` +
        '把 git 加进 PATH，或设 GIT_BIN=/path/to/git 后重跑。'
    );
    process.exit(2);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-quota-baseline-'));
  const show = (rel) => {
    const r = spawnSync(GIT, ['show', `HEAD:${rel}`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout) {
      throw new Error(`git show HEAD:${rel} 失败（exit=${r.status}）：${(r.stderr || '').trim()}`);
    }
    return r.stdout;
  };
  let baseFail = 0;
  let baseTotal = 0;
  try {
    fs.mkdirSync(path.join(tmp, 'cloudfunctions', 'extract'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'cloudfunctions', 'webSearch'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'cloudfunctions', 'extract', 'index.js'), show('cloudfunctions/extract/index.js'));
    fs.writeFileSync(path.join(tmp, 'cloudfunctions', 'webSearch', 'index.js'), show('cloudfunctions/webSearch/index.js'));
    // 单独跑一遍统计 FAIL 条数（先存住当前工作区的计数，跑完原样还原）
    const savedPass = pass;
    const savedFail = fail;
    const savedTotal = total;
    const savedRows = rows.slice();
    pass = 0;
    fail = 0;
    total = 0;
    rows.length = 0;
    runAll(tmp, '改动前版本（HEAD）');
    baseFail = fail;
    baseTotal = total;
    pass = savedPass;
    fail = savedFail;
    total = savedTotal;
    rows.length = 0;
    rows.push(...savedRows);
  } catch (err) {
    console.error('取 HEAD 版本失败：' + (err && err.message ? err.message : err));
    process.exit(2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const baseOk = baseFail > 0;
  console.log(
    `\n改动前版本（HEAD）：${baseOk ? 'FAIL ' + baseFail + ' / PASS ' + (baseTotal - baseFail) + `（共 ${baseTotal} 条）` : '全 PASS（！）'}`
  );
  console.log('  → 改动前版本必须 FAIL，否则这门禁没有判别力。');
  const workOk = fail === 0;
  console.log(
    `\n${workOk && baseOk ? 'PASS' : 'FAIL'}  当前工作区 ${workOk ? 'PASS' : 'FAIL ' + fail} / 改动前版本 ${baseOk ? 'FAIL（符合预期）' : 'PASS（不符合预期）'}`
  );
  process.exit(workOk && baseOk ? 0 : 1);
}

console.log(`\n${fail === 0 ? `PASS ${pass} / FAIL 0（共 ${total} 条断言）` : `PASS ${pass} / FAIL ${fail}（共 ${total} 条断言）`}`);
process.exit(fail === 0 ? 0 : 1);
