#!/usr/bin/env node
/**
 * deploy-gh-pages.mjs —— 把 `dist/` 发布到 gh-pages 分支（本项目 H5 的唯一上线通道）。
 *
 * 为什么需要它（2026-10-23）：
 *   1. 仓库里**根本没有** `deploy-gh-pages.ps1`（只有 SFTP 的 `deploy.ps1`，那不是上线通道），
 *      部署一直是手敲一段 Git Bash 命令，纯靠人记。漏一步就把旧产物推上线。
 *   2. 更要命的是**没有新鲜度校验**：只要 `dist/index.html` 存在就能推，
 *      于是「源码改了、没重新构建、直接部署」会把**旧 bundle** 送上线，且没有任何报错。
 *      这正是本轮发现的「三档漂移」（origin/main 13:32 / 本地 dist 11:35 / 线上 10:17）的成因。
 *   3. `refresh-data.yml` 每 30 分钟往 gh-pages 推 `api/hotspot.json`。本脚本若整树覆盖，
 *      会把刚刷新的热点数据**回退**成构建时的旧快照 —— 所以发布前要做「不降级合并」。
 *
 * 用法：
 *   node .tools/deploy-gh-pages.mjs                # 校验 + 发布
 *   node .tools/deploy-gh-pages.mjs --check-only   # 只跑校验（新鲜度/资源/热点/发布树/副本），不推送
 *   node .tools/deploy-gh-pages.mjs --allow-stale   # 跳过新鲜度闸（慎用，只在明确知道原因时）
 *
 * 退出码：0 成功；1 校验失败（不推送）；2 git/网络失败。
 *
 * 设计取舍（都是踩过坑之后的决定）：
 *   · **非 force 推送**：commit 的父提交取当前 gh-pages 尖端，于是正常情况是快进。
 *     force 会静默覆盖 refresh-data 的提交；非 force 遇到竞态只会被拒 → 重试时重新取父提交。
 *   · **整树以 dist 为真相，但 papers/ 与 library/ 是「只增不删」**（2026-12-13 事故后改）。
 *     此前 `read-tree --empty` + `add -A` 会把 dist 里没有的一律删掉：12-12 发布到
 *     gh-pages `papers/` 的 120 份真题 PDF，在 12-13 的自动部署里被整批删除（线上 404）。
 *     现在：远端已有、本地 dist 缺失的 `papers/**`、`library/**` 文件逐份带进发布树
 *     （见 buildTree），并且发布树必须过「副本硬闸」（见 assertTreeHasAssets）；
 *     要删远端副本必须显式操作 gh-pages，脚本不会替你删。
 *   · hotspot.json 仍走「不降级合并」（见 mergeHotspot）—— 它是 30 分钟一刷的活数据，
 *     语义与副本不同：副本是构建产物，热点是外部刷新。
 *   · 产物引用校验只认 `index.html` 里真实声明的 script/link —— 少一个文件线上就是白屏，
 *     而 SPA fallback 会把 index.html 当 JS 返回，报的是 `Unexpected token '<'`，极难现场定位。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

// build-inputs 是 CommonJS（copy-assets.js 也要用），ESM 里用 createRequire 引
const require = createRequire(import.meta.url);
// git 解析同属"跨脚本共用"的 CommonJS 工具，同样用 require 引
const { resolveGit, describeGitCandidates } = require('./lib/git.cjs');

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const INDEX = path.join(DIST, 'index.html');
const HOTSPOT = path.join(DIST, 'api', 'hotspot.json');
const BRANCH = 'gh-pages';

/**
 * 这两棵子树是「已发布的自托管副本」，**不允许被整树重建悄悄删掉**。
 * top 是 dist 与 gh-pages 里的同一路径；feature 用来判「本版源码到底有没有这个功能」——
 * main 上还没有真题站内副本/图书库（没有取数脚本、没有 registry），用功能存在性
 * 决定「强制要求」还是「只保留远端」，避免没有该功能的分支被硬闸堵死。
 */
const PRESERVE_TOPS = [
  { top: 'papers', label: '真题副本', feature: ['src/data/paperSourcePairs.json', 'src/data/paperBuiltin.json'] },
  { top: 'library', label: '图书库', feature: ['src/data/resourceLibrary.json'] }
];
/**
 * 取数脚本在缺口（网络失败）时写的清单；与最新 manifest 同属一轮就说明产物不完整。
 *
 * ⚠️ 语义是「**文件存在即拒绝发布**」（不比较 runId）——
 *   所以把多体系的 `multi-missing.json` 加进来 ⇒ **多体系有缺口时同样不许发布**。
 *   这是刻意的：多体系副本此前**完全不在预检里**（抓不到的东西在盘上没有任何痕迹），
 *   等于「部分缺件」的产物可以门禁全绿地发上线。
 *   与 CAIE 那两份同理：宁可多拦一次（重跑取数即可），不放过缺件。
 */
const GAP_FILES = { papers: ['missing.json', 'builtin-missing.json', 'multi-missing.json'], library: ['missing.json'] };

const argv = process.argv.slice(2);
const CHECK_ONLY = argv.includes('--check-only');
const ALLOW_STALE = argv.includes('--allow-stale');

/** CI 里 git 凭据由 actions/checkout 注入；本机要走 Windows 凭据管理器（wincred） */
const IS_CI = process.env.GITHUB_ACTIONS === 'true' || process.env.CI === 'true';

const log = (...a) => console.log('[deploy]', ...a);

function die(msg, code = 1) {
  console.error('[deploy] ✗ ' + msg);
  process.exit(code);
}

function git(args, opts = {}) {
  // 裸调 'git' 在 PATH 没有 git 的机器上会 ENOENT，且 status 为 null、
  // stderr/stdout 皆空 —— 上层只会看到一句无信息的失败。这里先解析并显式报错。
  const bin = resolveGit();
  if (!bin) {
    return { code: null, out: '', err: `找不到 git（已尝试: ${describeGitCandidates()}）；设 GIT_BIN 或修 PATH` };
  }
  const r = spawnSync(bin, args, {
    cwd: opts.cwd || ROOT,
    encoding: 'utf8',
    input: opts.input,
    env: { ...process.env, ...(opts.env || {}) }
  });
  if (r.error) {
    return { code: null, out: '', err: `执行 git 失败（${bin}）: ${r.error.message}` };
  }
  return { code: r.status, out: (r.stdout || '').trim(), err: (r.stderr || '').trim() };
}

/**
 * 真实 git 目录。**不能直接拼 `ROOT/.git`**：工作树（`git worktree add`）里 `.git`
 * 是一个指向 `<repo>/.git/worktrees/<name>` 的**文件**，拼出来的路径既不是目录，
 * 也会让 GIT_DIR 指向一个普通文件 ⇒ `read-tree` 直接失败。
 */
let GIT_DIR_CACHE = null;
function gitDir() {
  if (GIT_DIR_CACHE) return GIT_DIR_CACHE;
  const r = git(['rev-parse', '--absolute-git-dir']);
  GIT_DIR_CACHE = r.code === 0 && r.out ? r.out : path.join(ROOT, '.git');
  return GIT_DIR_CACHE;
}

/**
 * 推送/拉取时的凭据参数。
 * CI：不动 helper（checkout 已把 token 写进 http.extraheader）。
 * 本机：**必须** `-c credential.helper=` 清空继承的 helper，再显式用 wincred ——
 *       只写后者会因继承的 helper 先响应而拿不到凭据（本项目踩过，表现为长时间无输出）。
 */
function credArgs() {
  return IS_CI ? [] : ['-c', 'credential.helper=', '-c', 'credential.helper=wincred'];
}

/* ============================ 1. 前置校验 ============================ */

function preflight() {
  if (!fs.existsSync(INDEX)) {
    die('dist/index.html 不存在。先跑两步构建：\n' +
      '  node node_modules/@tarojs/cli/bin/taro build --type h5\n' +
      '  node .tools/copy-assets.js dist');
  }

  // ---- 新鲜度闸：dist 必须是「当前源码」构建出来的 ----
  // 主判据 = 构建指纹（dist/build-stamp.json 里的输入内容哈希）。
  // 不用 mtime：读文件就会更新 mtime，内容未变也会误报（实测踩到 src/pages/mine/index.tsx）。
  // 没有指纹（老产物 / 指纹写入失败）时退化为 mtime 判据并明确告警。
  const { diffAgainstStamp } = require('./lib/build-inputs');
  const diff = diffAgainstStamp(DIST, ROOT);

  if (diff.reason === 'no-stamp') {
    log('⚠ dist 里没有 build-stamp.json（旧产物？），退化为 mtime 判据');
    const distMtime = fs.statSync(INDEX).mtimeMs;
    let newest = { file: '(none)', mtime: 0 };
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
          walk(p);
          continue;
        }
        const m = fs.statSync(p).mtimeMs;
        if (m > newest.mtime) newest = { file: path.relative(ROOT, p), mtime: m };
      }
    };
    for (const d of ['src', 'config']) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));
    if (newest.mtime > distMtime) {
      const msg =
        `dist 比源码旧（差 ${Math.round((newest.mtime - distMtime) / 1000)}s），拒绝发布。\n` +
        `  源码 ${newest.file} 更新于 ${new Date(newest.mtime).toLocaleString()}\n` +
        `  dist 构建于        ${new Date(distMtime).toLocaleString()}\n` +
        `请先重新构建：npm run build:h5`;
      if (ALLOW_STALE) log('⚠ --allow-stale：' + msg);
      else die(msg);
    } else {
      log('✓ mtime 判据通过（但无法证明 dist 对应当前源码，建议重新构建以生成指纹）');
    }
  } else if (!diff.ok) {
    const msg =
      `dist 不是当前源码构建出来的，拒绝发布。以下构建输入在构建后被改过：\n` +
      diff.changed.map((f) => '  · ' + f).join('\n') +
      `\n指纹：构建时 ${String(diff.stamp.inputsHash).slice(0, 12)}… / 现在 ${String(diff.now.hash).slice(0, 12)}…` +
      `\n构建于 ${diff.stamp.builtAt}${diff.stamp.head ? `，对应 commit ${String(diff.stamp.head).slice(0, 7)}` : ''}` +
      `\n请先重新构建：npm run build:h5`;
    if (ALLOW_STALE) log('⚠ --allow-stale：' + msg);
    else die(msg);
  } else {
    log(`✓ 新鲜度闸通过（指纹 ${diff.stamp.inputsHash.slice(0, 12)}…，${diff.stamp.inputCount} 个输入与构建时一致）`);
  }

  // ---- 依赖变更告警（不阻断）：package.json / yarn.lock 有未提交改动时，
  // 发布出去的产物无法由任何一个 commit 复现。CI 上永远是干净的，所以只在本机出现。----
  const depDirty = git(['status', '--porcelain', '--', 'package.json', 'yarn.lock']);
  if (depDirty.code === 0 && depDirty.out) {
    log('⚠ 依赖文件有未提交改动（发布产物无法由 commit 复现）：\n    ' + depDirty.out.replace(/\n/g, '\n    '));
  }

  // ---- 产物引用校验：index.html 声明的每个资源都必须真实存在 ----
  const html = fs.readFileSync(INDEX, 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((u) => !/^(https?:)?\/\//.test(u) && !u.startsWith('data:'));
  const missing = [];
  for (const ref of refs) {
    const rel = ref.replace(/^\.?\//, '').split('?')[0];
    if (!fs.existsSync(path.join(DIST, rel))) missing.push(ref);
  }
  if (missing.length) {
    die('index.html 引用的资源缺失（线上会白屏 / 报 Unexpected token \'<\'）：\n  ' + missing.join('\n  ') +
      '\n最常见原因：只跑了 taro build，漏了 `node .tools/copy-assets.js dist`（它负责拷 assets/wb-sdk.js）');
  }
  log(`✓ 产物引用校验通过（${refs.length} 个本地资源全部存在）`);

  const jsMatch = html.match(/js\/(app\.[a-z0-9]+\.js)/);
  log(`本次将发布的 bundle：${jsMatch ? jsMatch[1] : '(未识别)'}`);
}

/* ==================== 1.5 静态副本：完整性闸 + 远端保留 ==================== */

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/** 递归列出目录下所有文件（相对 dir 的 posix 路径） */
function walkFiles(dir, base = dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, base, out);
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

/**
 * 缺口明细的一行说明。
 * ⚠️ 两代格式都要认：
 *   · CAIE 那两份（`missing.json` / `builtin-missing.json`）的 `failed[]` 是**字符串**；
 *   · 多体系的 `multi-missing.json` 的 `failed[]` 是**结构化对象**
 *     （`{key, role, board, sourceUrl, stage, error}`）⇒ 少了这一步会打印成 `[object Object]`。
 */
function describeGapEntry(f) {
  if (typeof f === 'string') return f;
  if (f && typeof f === 'object') {
    const key = f.key ?? '?';
    const stage = f.stage ? `（${f.stage}）` : '';
    return `${key}${stage}: ${f.error ?? ''}`;
  }
  return String(f);
}

/** 本版源码是否包含某个功能（用 registry 文件当判据，避免把 main 也卡死） */
function hasFeature(top) {
  const spec = PRESERVE_TOPS.find((t) => t.top === top);
  return !!spec && spec.feature.some((rel) => fs.existsSync(path.join(ROOT, rel)));
}

/**
 * 本地 dist 里的副本必须是「取齐了的」，否则不许发布。
 *
 * 为什么不能只看 exit code（2026-12-13 审计）：`npm run build:h5` 的取数步骤带
 * `--allow-missing`，源站抖动时**构建仍然 exit 0**，缺口只写进 `papers/missing.json`。
 * 此时发布，整树重建会把远端那份删掉，而构建日志里没有任何"红"。
 *
 * 判据：
 *   · 有文件就必须有可解析的 `manifest.json`（取数跑到一半的产物）
 *   · 有 manifest 就必须至少有一份 PDF
 *   · **只要 `missing.json` / `builtin-missing.json` / `multi-missing.json` 在 dist 里就拒绝**（不比较 runId）：
 *     它们只在"本轮取数有缺口"时写；dist 每次 `taro build` 都会被清空，
 *     所以能留在盘上的缺口清单一定来自最近一次构建。比较 runId 会漏判 ——
 *     `fetch-paper-assets` 与 `fetch-paper-builtin` 共用一份 manifest 的 runId，
 *     后跑的那个会把先跑那个的缺口"洗掉"。宁可多拦一次（重跑构建即可），不放过缺件。
 *     ⚠️ `multi-missing.json`（多体系）例外：多体系取数**不在** `build:h5` 流程里，
 *       dist 不会被清空 ⇒ 它的清单靠抓取器自己在「本轮无缺口」时删除。
 */
function assertLocalAssetIntegrity() {
  const problems = [];
  for (const { top, label } of PRESERVE_TOPS) {
    const dir = path.join(DIST, top);
    if (!fs.existsSync(dir)) continue; // 本地没取过：交给 buildTree 保留远端
    const files = walkFiles(dir).filter((f) => !GAP_FILES[top].includes(f) && f !== '.fetch.lock');
    if (!files.length) continue;

    const manifest = readJsonSafe(path.join(dir, 'manifest.json'));
    if (!manifest) {
      problems.push(
        `dist/${top}/ 有 ${files.length} 个文件但没有可解析的 manifest.json —— ` +
          `${label}取数是半成品（进程被杀/网络中断），拒绝发布`
      );
      continue;
    }
    if (top === 'papers' && !files.some((f) => /\.pdf$/i.test(f))) {
      problems.push('dist/papers/manifest.json 存在，但盘上一份 PDF 都没有');
    }
    for (const gapName of GAP_FILES[top]) {
      const gap = readJsonSafe(path.join(dir, gapName));
      if (!gap) continue;
      const list = Array.isArray(gap.failed) ? gap.failed : [];
      problems.push(
        `dist/${top}/${gapName} 存在：最近一次取数缺 ${list.length} 份` +
          `（网络 ${gap.network ?? '?'} / 数据 ${gap.data ?? '?'}，runId=${gap.runId || '?'}）。` +
          `例：${list.slice(0, 3).map(describeGapEntry).join('；') || '(无明细)'}`
      );
    }
  }

  if (problems.length) {
    die(
      '静态副本（papers/library）不完整，拒绝发布：\n  · ' + problems.join('\n  · ') +
        '\n发布树里缺的副本不会被凭空补上，线上就是 404 / 「站内暂无副本」。' +
        '\n  重新取齐：npm run fetch:paper-assets && npm run fetch:paper-builtin && npm run fetch:library-assets' +
        '\n  缺口清单只在"这次取数没取齐"时出现；取齐后重新构建（taro build 会清空 dist）即可清掉。' +
        '\n  只看会发布什么：npm run deploy:pages:check'
    );
  }
  const papersDir = path.join(DIST, 'papers');
  if (fs.existsSync(papersDir)) {
    const n = walkFiles(papersDir).filter((f) => /\.pdf$/i.test(f)).length;
    if (n) log(`✓ 本地真题副本 ${n} 份 PDF（manifest 就位）`);
  }
}

/* ==================== 2. 热点数据「不降级」合并 ==================== */

function repoSlug() {
  const r = git(['remote', 'get-url', 'origin']);
  if (r.code !== 0) return null;
  const m = r.out.match(/github\.com[:/]([^/]+)\/([^/.]+)(?:\.git)?$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

function readUpdatedAt(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const t = j && j.updatedAt ? Date.parse(j.updatedAt) : NaN;
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

/**
 * gh-pages 上的 hotspot.json 由 refresh-data.yml 每 30 分钟刷新一次。
 * 若我们直接把构建时的 dist 推上去，会把**更新的线上数据回退**成旧快照。
 * 所以：拉远端那份，只要它比本地新，就把它写回 dist 再发布。
 * 拉取失败不阻断发布（fail-open），但会明确告警 —— 宁可发旧数据，也不要发不出去。
 */
async function mergeHotspot() {
  const localTs = readUpdatedAt(HOTSPOT);
  const slug = repoSlug();
  if (!slug) {
    log('⚠ 无法从 origin 解析出 GitHub owner/repo，跳过热点合并');
    return;
  }
  const url = `https://raw.githubusercontent.com/${slug.owner}/${slug.repo}/${BRANCH}/api/hotspot.json`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      log(`⚠ 热点合并跳过：远端返回 HTTP ${res.status}`);
      return;
    }
    const text = await res.text();
    const remoteTs = (() => {
      try {
        return Date.parse(JSON.parse(text).updatedAt) || null;
      } catch {
        return null;
      }
    })();
    if (!remoteTs) {
      log('⚠ 热点合并跳过：远端文件无法解析');
      return;
    }
    if (localTs === null) {
      fs.writeFileSync(HOTSPOT, text, 'utf8');
      log(`✓ 本地热点缺失，已采用远端（${new Date(remoteTs).toISOString()}）`);
      return;
    }
    if (remoteTs > localTs) {
      fs.writeFileSync(HOTSPOT, text, 'utf8');
      log(`✓ 远端热点更新，已并入（${new Date(localTs).toISOString()} → ${new Date(remoteTs).toISOString()}）`);
    } else {
      log(`✓ 本地热点不旧于远端（本地 ${new Date(localTs).toISOString()}），保持不变`);
    }
  } catch (e) {
    log(`⚠ 热点合并跳过（${String(e.message || e)}）—— 发布继续，但热点可能是构建时快照`);
  }
}

/* ============================ 3. 发布 ============================ */

function currentRemoteTip() {
  const f = git([...credArgs(), 'fetch', 'origin', BRANCH, '--quiet']);
  if (f.code !== 0) {
    // 分支可能还不存在（首次发布）：用空父提交
    log('⚠ 拉取 origin/' + BRANCH + ' 失败（首次发布？），将创建无父提交');
    return null;
  }
  const r = git(['rev-parse', 'origin/' + BRANCH]);
  return r.code === 0 ? r.out : null;
}

/** 临时索引里的文件清单（posix 路径） */
function listIndexFiles(env) {
  const r = git(['ls-files', '-z'], { env });
  if (r.code !== 0) die('git ls-files 失败: ' + r.err, 2);
  return r.out ? r.out.split('\0').filter(Boolean) : [];
}

/**
 * 用 dist/ 的内容造一棵 git 树，并把**远端已有、本地没有**的 papers/library 文件带过来。
 *
 * 2026-12-13 事故：原实现 `read-tree --empty` + `add -A` 以 dist 为唯一真相，
 * 而部署工作流不跑取数 ⇒ dist 没有 papers/ ⇒ 线上 120 份真题 PDF 被整批删除。
 * 现在这两棵子树是「只增不删」：逐文件比对远端树与本地索引，远端独有的一律补进索引。
 * 注意补的是 **blob 级内容**（`update-index --index-info`），不是整棵子树替换 ——
 * 否则本地「新 manifest + 少几份 PDF」会把远端那几份一起吞掉。
 */
function buildTree(parentCommit) {
  const idx = path.join(gitDir(), `gh-pages-index-${process.pid}`);
  const env = {
    GIT_DIR: gitDir(),
    GIT_WORK_TREE: DIST,
    GIT_INDEX_FILE: idx
  };
  const carried = [];
  try {
    let r = git(['read-tree', '--empty'], { env });
    if (r.code !== 0) die('git read-tree 失败: ' + r.err, 2);
    r = git(['add', '-f', '-A'], { env });
    if (r.code !== 0) die('git add 失败: ' + r.err, 2);

    if (parentCommit) {
      const localFiles = new Set(listIndexFiles(env));
      for (const { top, label } of PRESERVE_TOPS) {
        // ⚠ 必须对 **commit** 跑 ls-tree（不是 `<commit>:papers` 那棵子树）：
        //   对子树跑时输出的是相对子树的路径（`0500/qp.pdf`），少了 `papers/` 前缀，
        //   补进索引会落到仓库根目录 —— 既保不住副本，还会把无关文件发上线。
        //   对 commit + pathspec 跑，路径就是完整路径。
        const listed = git(['ls-tree', '-r', '-z', parentCommit, '--', top]);
        if (listed.code !== 0) die(`读取远端 ${top}/ 失败：` + listed.err, 2);
        const keep = [];
        for (const rec of listed.out.split('\0')) {
          const m = rec.match(/^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/);
          if (!m) continue;
          if (!m[4].startsWith(top + '/')) continue;
          if (!localFiles.has(m[4])) keep.push({ mode: m[1], sha: m[3], file: m[4] });
        }
        if (!keep.length) continue;
        const info = keep.map((e) => `${e.mode} ${e.sha}\t${e.file}`).join('\0') + '\0';
        r = git(['update-index', '-z', '--add', '--index-info'], { env, input: info });
        if (r.code !== 0) die(`保留远端 ${top}/ 失败：` + r.err, 2);
        carried.push({ top, label, count: keep.length, sample: keep.slice(0, 3).map((e) => e.file) });
      }
    }

    const t = git(['write-tree'], { env });
    if (t.code !== 0) die('git write-tree 失败: ' + t.err, 2);
    return { tree: t.out, carried };
  } finally {
    try {
      fs.rmSync(idx, { force: true });
    } catch {
      /* 清理失败不影响发布 */
    }
  }
}

/** 发布树（或远端树）里 papers/ library/ 的文件清单 */
function inspectTree(treeish) {
  const papers = new Set();
  const library = new Set();
  const r = git(['ls-tree', '-r', '--name-only', treeish, '--', 'papers', 'library']);
  if (r.code !== 0) return { papers, library };
  for (const line of r.out.split('\n')) {
    if (line.startsWith('papers/')) papers.add(line);
    else if (line.startsWith('library/')) library.add(line);
  }
  return { papers, library };
}

/**
 * 发布树硬闸（推之前判，不是推完才知道）：
 *   · 本版源码含站内副本功能时：`papers/manifest.json` 必须在，且至少一份 PDF；
 *     图书库同理要求 manifest + 至少一个文件。没有该功能的分支（如 main）不强制，
 *     但远端已有的仍会被保留 —— 不允许「部署一次就把它删掉」。
 *   · 任何分支都守「不减少」：远端原有 X 个文件，发布树不能是 0。
 */
function assertTreeHasAssets(tree, parentCommit) {
  const now = inspectTree(tree);
  const prevLib = parentCommit ? inspectTree(parentCommit).library.size : 0;
  const pdfs = [...now.papers].filter((p) => /\.pdf$/i.test(p));
  const problems = [];

  if (hasFeature('papers')) {
    if (!now.papers.has('papers/manifest.json')) {
      problems.push('papers/manifest.json 不在发布树里（真题副本清单缺失 ⇒ 站内阅读/下载全部 404）');
    }
    if (!pdfs.length) problems.push('papers/ 下没有任何 PDF（站内副本为空）');
  } else {
    log('· 本版源码不含站内真题副本（无 src/data/paperSourcePairs.json）⇒ 不强制 papers/，远端已有的仍保留');
  }
  if (hasFeature('library')) {
    if (!now.library.has('library/manifest.json')) problems.push('library/manifest.json 不在发布树里（图书库清单缺失）');
    // 只认真正的原件：清单本身与遗留锁文件（.fetch.lock）不算
    const originals = [...now.library].filter((f) => !/\.json$/i.test(f) && !f.endsWith('.fetch.lock'));
    if (!originals.length) problems.push('library/ 下没有任何原件（图书库为空）');
  }
  if (prevLib > 0 && now.library.size === 0) {
    problems.push(`library/ 被清空（远端原有 ${prevLib} 个文件，发布树里 0 个）`);
  }

  if (problems.length) {
    die(
      '发布树校验失败，拒绝发布：\n  · ' + problems.join('\n  · ') +
        '\n副本缺件不会被"自动补上"：本地没有、远端也没有，线上就是 404。' +
        '\n  先在本地取齐：npm run fetch:paper-assets && npm run fetch:paper-builtin && npm run fetch:library-assets' +
        '\n  CI 由 .github/workflows/deploy.yml 在 taro build 之后跑这三步（不带 --allow-missing，缺件即失败）。'
    );
  }
  return { pdfs: pdfs.length, papersFiles: now.papers.size, libraryFiles: now.library.size, prevLib };
}

function commitTree(tree, parent, message) {
  const args = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit-tree', tree];
  if (parent) args.push('-p', parent);
  args.push('-m', message);
  const r = git(args);
  if (r.code !== 0) die('git commit-tree 失败: ' + r.err, 2);
  return r.out;
}

async function deploy() {
  const sha = git(['rev-parse', '--short', 'HEAD']).out || 'unknown';
  const message = `deploy: H5 ${sha} (${new Date().toISOString()})`;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const parent = currentRemoteTip();
    const { tree, carried } = buildTree(parent);
    const stats = assertTreeHasAssets(tree, parent);
    for (const c of carried) {
      log(`✓ 保留远端 ${c.top}/ 的 ${c.count} 个文件（本地 dist 里没有）例：${c.sample.join('、')}`);
    }
    log(
      `✓ 发布树校验通过：papers ${stats.pdfs} 份 PDF / manifest，library ${stats.libraryFiles} 个文件` +
        `（远端原有 library ${stats.prevLib} 个）`
    );
    const commit = commitTree(tree, parent, message);
    log(`第 ${attempt} 次推送：commit=${commit.slice(0, 10)} parent=${parent ? parent.slice(0, 10) : '(none)'}`);

    const push = git([...credArgs(), 'push', 'origin', `${commit}:refs/heads/${BRANCH}`]);
    if (push.code === 0) {
      log('✓ 已发布到 ' + BRANCH);
      return { commit, tree };
    }
    // 非快进（refresh-data 刚好推了新的）→ 重新取父提交重试；其它错误直接失败
    if (/non-fast-forward|fetch first|rejected/i.test(push.err)) {
      log(`⚠ 远端在发布期间被更新（多半是 refresh-data），重试 ${attempt}/3`);
      continue;
    }
    die('推送失败：' + push.err, 2);
  }
  die('连续 3 次推送被拒（远端持续变动），已放弃', 2);
}

/** 发布后复核：远端树里的 bundle 名与本地一致；副本没有被删、热点没有回退 */
function verifyRemote(expectedCommit, expectedTree) {
  const f = git([...credArgs(), 'fetch', 'origin', BRANCH, '--quiet']);
  if (f.code !== 0) {
    log('⚠ 发布后复核跳过（fetch 失败）');
    return false;
  }
  const tip = git(['rev-parse', 'origin/' + BRANCH]).out;
  const html = git(['show', `origin/${BRANCH}:index.html`]).out;
  const remoteBundle = (html.match(/js\/(app\.[a-z0-9]+\.js)/) || [])[1];
  const localBundle = (fs.readFileSync(INDEX, 'utf8').match(/js\/(app\.[a-z0-9]+\.js)/) || [])[1];
  const okBundle = !!remoteBundle && remoteBundle === localBundle;

  // 远端热点不能比本地旧（否则说明合并没生效）
  const remoteHot = git(['show', `origin/${BRANCH}:api/hotspot.json`]).out;
  let remoteTs = null;
  try {
    remoteTs = Date.parse(JSON.parse(remoteHot).updatedAt) || null;
  } catch {
    remoteTs = null;
  }
  const localTs = readUpdatedAt(HOTSPOT);
  const okHot = remoteTs !== null && localTs !== null && remoteTs >= localTs;

  // 副本复核：发布树里每一份 papers/library 文件都必须真的在远端 tip 上
  // （refresh-data 之后可能又推了提交，所以判「超集」而不是「完全相等」）
  const want = inspectTree(expectedTree);
  const got = inspectTree(`origin/${BRANCH}`);
  const lost = [...want.papers].filter((p) => !got.papers.has(p)).concat([...want.library].filter((p) => !got.library.has(p)));
  // 只要求「发出去的没丢」：本版根本没有 papers（如 main）时不强制远端一定有
  const okAssets = lost.length === 0 && (!want.papers.size || (got.papers.has('papers/manifest.json') && got.papers.size > 1));

  log(`复核：远端 tip=${(tip || '').slice(0, 10)}（期望 ${String(expectedCommit).slice(0, 10)}）`);
  log(`复核：远端 bundle=${remoteBundle} / 本地=${localBundle} → ${okBundle ? '✓' : '✗'}`);
  log(`复核：远端热点=${remoteTs ? new Date(remoteTs).toISOString() : '(不可解析)'} → ${okHot ? '✓' : '✗'}`);
  log(`复核：远端 papers=${got.papers.size} / library=${got.library.size}（期望 ≥ ${want.papers.size} / ${want.library.size}）→ ${okAssets ? '✓' : '✗'}`);
  if (lost.length) log(`  远端缺失：${lost.slice(0, 5).join('、')}${lost.length > 5 ? ` 等 ${lost.length} 个` : ''}`);
  return okBundle && okHot && okAssets;
}

/* ============================ main ============================ */

(async () => {
  log(`仓库 ${ROOT}`);
  log(`模式 ${CHECK_ONLY ? '仅校验' : '校验 + 发布'}${IS_CI ? '（CI）' : '（本机）'}`);
  preflight();
  assertLocalAssetIntegrity();
  await mergeHotspot();

  // ---- 热点数据必须存在且可解析（发布前硬闸）----
  // 2026-10-23 实测：`taro build` 会清空 dist，随后 copy-assets 的线上兜底拉取**超时**，
  // 结果 dist/api/hotspot.json 直接是缺的。若此时发布，整树重建会把线上那份删掉，
  // 前端兜底链第 3 跳断掉、情报区直接退化 —— 而且部署脚本本身不会报错。
  if (!fs.existsSync(HOTSPOT)) {
    die(
      'dist/api/hotspot.json 缺失，拒绝发布（发布后前端情报兜底链会断）。\n' +
        '  补一份再发：curl.exe -sS https://soloassistant.github.io/chenbao/api/hotspot.json -o "dist/api/hotspot.json"\n' +
        '  或先跑：node .tools/fetch-data.js --out dist/api/hotspot.json'
    );
  }
  const hot = readUpdatedAt(HOTSPOT);
  if (hot === null) die('dist/api/hotspot.json 无法解析出 updatedAt，拒绝发布');
  log(`✓ 热点数据就位（${new Date(hot).toISOString()}，${fs.statSync(HOTSPOT).size} B）`);

  if (CHECK_ONLY) {
    // 仅校验模式也真的造一遍发布树：这样「本地产物缺副本 / 推上去会删远端」能在发布前看到，
    // 而不是等推完再回头查（2026-12-13 事故就是这么发现的）。
    const parent = currentRemoteTip();
    const { tree, carried } = buildTree(parent);
    const stats = assertTreeHasAssets(tree, parent);
    const carriedCount = carried.reduce((n, c) => n + c.count, 0);
    for (const c of carried) {
      log(`✓ 保留远端 ${c.top}/ 的 ${c.count} 个文件（本地 dist 里没有）例：${c.sample.join('、')}`);
    }
    log(
      `✓ 发布树预演：papers ${stats.pdfs} 份 PDF / manifest，library ${stats.libraryFiles} 个文件` +
        `（保留远端 ${carriedCount} 个，tree=${tree.slice(0, 10)}）`
    );
    log('✓ 仅校验模式：全部通过，未推送');
    return;
  }
  const { commit, tree } = await deploy();
  if (!verifyRemote(commit, tree)) die('发布后复核未通过：远端产物与本地不一致', 2);
  log('✓ 全部完成');
})().catch((e) => die(String((e && e.stack) || e), 2));
