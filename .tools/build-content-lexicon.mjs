#!/usr/bin/env node
/**
 * build-content-lexicon.mjs —— 从上游词表生成运行时词表 + 课堂子应用的安全脚本。
 *
 * 为什么需要它：
 *   · 上游 1,918 词是“关键词集合”，直接裸匹配会把新闻/医学/教育/正常交易全判违规；
 *     运行时只启用 curation.json 里窄口径挑出的子集（筛选理由见 SOURCES.md §4）。
 *   · 课堂是独立 JS bundle，不能 import Taro；这里用 esbuild 把同一份
 *     `src/contentSafety/index.ts` 打成 `src/classroom/js/content-safety.js`，
 *     保证课堂与 H5 只有一套规则，不是复制两份。
 *
 * 用法：
 *   node .tools/build-content-lexicon.mjs            # 写入 lexicon.json 与课堂脚本
 *   node .tools/build-content-lexicon.mjs --check    # 只校验仓库内文件是否与上游同步
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 运行时只留 JSON 在 src/data（会进 Taro 的 `import('../data/${name}')` 上下文）；
// 上游原件/许可证/curation 放在仓库根 content-safety/，避免被 webpack 当模块解析。
const DATA = path.join(ROOT, 'src/data/contentSafety');
const AUDIT = path.join(ROOT, 'content-safety');
const LEXICON_OUT = path.join(DATA, 'lexicon.json');
const CLASSROOM_OUT = path.join(ROOT, 'src/classroom/js/content-safety.js');
const CLASSROOM_BANNER =
  '/*! 自动生成：node .tools/build-content-lexicon.mjs；规则源 src/contentSafety/index.ts，勿手改 */\n';

const FILES = [
  { file: 'konsheng-sexual.txt', upstream: 'Vocabulary/色情词库.txt', category: 'sexual', license: 'MIT' },
  { file: 'konsheng-weapons.txt', upstream: 'Vocabulary/涉枪涉爆.txt', category: 'illegal', license: 'MIT' },
  { file: 'konsheng-extremism.txt', upstream: 'Vocabulary/暴恐词库.txt', category: 'illegal', license: 'MIT' },
  { file: 'konsheng-ad.txt', upstream: 'Vocabulary/广告类型.txt', category: 'ad', license: 'MIT' },
  { file: 'ldnoobw-zh.txt', upstream: 'zh', category: 'abuse', license: 'CC-BY-4.0' },
  { file: 'ldnoobw-en.txt', upstream: 'en', category: 'abuse', license: 'CC-BY-4.0' }
];

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sortTerms = (list) => Array.from(new Set(list)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

function readTerms(file) {
  const raw = fs.readFileSync(path.join(AUDIT, 'upstream', file));
  const text = raw.toString('utf8').replace(/^\uFEFF/, '');
  const terms = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t) terms.push(t);
  }
  return { raw, terms };
}

function build() {
  const curation = JSON.parse(fs.readFileSync(path.join(AUDIT, 'curation.json'), 'utf8'));
  const dropSet = new Set((curation.dropTerms || []).map((t) => t.toLowerCase()));
  const dropFiles = new Set(curation.dropFiles || []);

  /** 上游唯一词按**区分大小写**计数（1,918）；运行时匹配键统一小写（1,916，
   *  `SM/sm`、`贱B/贱b` 两对仅大小写不同的词会合并）。两个数字都写进 lexicon.json。 */
  const sourceTerms = new Set();
  /** @type {Map<string, Set<string>>} 小写匹配键 -> 来源类别（只记录未整文件剔除的来源） */
  const global = new Map();
  const fileStats = [];
  for (const f of FILES) {
    const { raw, terms } = readTerms(f.file);
    fileStats.push({
      file: f.file,
      upstream: f.upstream,
      license: f.license,
      bytes: raw.length,
      lines: terms.length,
      sha256: sha256(raw)
    });
    for (const original of terms) {
      sourceTerms.add(original);
      const t = original.toLowerCase();
      if (!global.has(t)) global.set(t, new Set());
      if (!dropFiles.has(f.file)) global.get(t).add(f.category);
    }
  }
  const sourceUniqueCount = sourceTerms.size;
  const matchingKeyCount = global.size;

  const missing = [];
  const pick = (list) => {
    const out = [];
    for (const raw of list || []) {
      const t = String(raw).toLowerCase();
      if (!global.has(t)) {
        missing.push(t);
        continue;
      }
      if (dropSet.has(t)) continue;
      out.push(t);
    }
    return sortTerms(out);
  };

  const sexualExplicit = pick(curation.sexualExplicit);
  const explicitSet = new Set(sexualExplicit);
  const sexualContext = pick(curation.sexualContext).filter((t) => !explicitSet.has(t));
  const adTerms = pick(curation.adTerms);
  const adSet = new Set(adTerms);

  const illegalTerms = sortTerms(
    [...global.keys()].filter((t) => {
      if ([...t].length < 2) return false;
      if (dropSet.has(t)) return false;
      const sources = global.get(t);
      return sources && sources.has('illegal');
    })
  );
  const illegalSet = new Set(illegalTerms);

  const abuseMarkers = new RegExp(curation.abuseMarkers, 'i');
  const used = new Set([...sexualExplicit, ...sexualContext, ...illegalTerms, ...adTerms]);
  const abuseTerms = sortTerms(
    [...global.keys()].filter((t) => {
      if ([...t].length < 2) return false;
      if (dropSet.has(t)) return false;
      if (used.has(t)) return false;
      return abuseMarkers.test(t);
    })
  );

  if (missing.length) {
    throw new Error(
      'curation.json 里有词不在上游 1,918 词中（不允许手写捏造）：' + sortTerms(missing).join(' / ')
    );
  }
  if (sourceUniqueCount !== 1918) {
    throw new Error(`上游唯一词应为 1,918，实测 ${sourceUniqueCount}；先核对 upstream/ 的哈希与字节`);
  }

  const terms = {
    sexualExplicit: sortTerms(sexualExplicit),
    sexualContext: sortTerms(sexualContext),
    illegal: sortTerms(illegalTerms),
    abuse: sortTerms(abuseTerms),
    ad: sortTerms(adTerms)
  };
  const activeCount =
    terms.sexualExplicit.length +
    terms.sexualContext.length +
    terms.illegal.length +
    terms.abuse.length +
    terms.ad.length;

  const activeSet = new Set([
    ...terms.sexualExplicit,
    ...terms.sexualContext,
    ...terms.illegal,
    ...terms.abuse,
    ...terms.ad
  ]);
  const singleChar = [...global.keys()].filter((t) => [...t].length === 1).length;
  const droppedFileOnly = [...global.keys()].filter((t) => {
    if (activeSet.has(t) || dropSet.has(t)) return false;
    return !global.get(t) || global.get(t).size === 0;
  }).length;
  const curatedDrops = [...global.keys()].filter((t) => dropSet.has(t)).length;

  return {
    curation,
    fileStats,
    sourceUniqueCount,
    matchingKeyCount,
    activeCount,
    counts: {
      sexualExplicit: terms.sexualExplicit.length,
      sexualContext: terms.sexualContext.length,
      illegal: terms.illegal.length,
      abuse: terms.abuse.length,
      ad: terms.ad.length
    },
    excluded: {
      singleChar,
      droppedFileOnly,
      curatedDrops,
      notSelected: sourceUniqueCount - activeSet.size - singleChar - droppedFileOnly - curatedDrops
    },
    lexicon: {
      version: 1,
      generator: '.tools/build-content-lexicon.mjs',
      source: {
        konsheng: '68a595fb24d31bd9f882c081b4252443a69ac57b',
        ldnoobw: '5faf2ba42d7b1c0977169ec3611df25a3c08eb13',
        files: fileStats
      },
      sourceUniqueCount,
      matchingKeyCount,
      activeCount,
      counts: {
        sexualExplicit: terms.sexualExplicit.length,
        sexualContext: terms.sexualContext.length,
        illegal: terms.illegal.length,
        abuse: terms.abuse.length,
        ad: terms.ad.length
      },
      policy: {
        political: '不做自动判断；konsheng-extremism.txt 整文件不参与运行时匹配',
        privateSurfaces: '记事/日程/记账/购物不扫描',
        feedback: '只提示不硬拦；不写审计表'
      },
      terms
    }
  };
}

function serializeLexicon(lexicon) {
  return JSON.stringify(lexicon, null, 2) + '\n';
}

function buildClassroomBundle(outfile) {
  buildSync({
    entryPoints: [path.join(ROOT, 'src/contentSafety/classroomEntry.ts')],
    outfile,
    bundle: true,
    format: 'iife',
    globalName: 'ChenbaoContentSafety',
    platform: 'browser',
    target: ['es2017'],
    charset: 'utf8',
    legalComments: 'none',
    banner: { js: CLASSROOM_BANNER.trimEnd() }
  });
}

function main() {
  const check = process.argv.includes('--check');
  const result = build();
  const json = serializeLexicon(result.lexicon);

  if (check) {
    let bad = 0;
    const current = fs.existsSync(LEXICON_OUT) ? fs.readFileSync(LEXICON_OUT, 'utf8') : '';
    if (current !== json) {
      console.error('[content-lexicon] lexicon.json 与上游/curation 不一致，请运行 node .tools/build-content-lexicon.mjs');
      bad += 1;
    }
    const tmp = path.join(os.tmpdir(), `content-safety-classroom-${process.pid}.js`);
    try {
      buildClassroomBundle(tmp);
      const fresh = fs.readFileSync(tmp);
      const committed = fs.existsSync(CLASSROOM_OUT) ? fs.readFileSync(CLASSROOM_OUT) : Buffer.alloc(0);
      if (!fresh.equals(committed)) {
        console.error('[content-lexicon] 课堂 content-safety.js 与规则源不一致，请重新生成');
        bad += 1;
      }
    } finally {
      if (fs.existsSync(tmp)) fs.rmSync(tmp);
    }
    if (bad) process.exitCode = 1;
    else console.log('[content-lexicon] OK：lexicon.json 与课堂脚本均与规则源一致');
    return;
  }

  fs.writeFileSync(LEXICON_OUT, json, 'utf8');
  buildClassroomBundle(CLASSROOM_OUT);

  const classroomBytes = fs.statSync(CLASSROOM_OUT).size;
  console.log(
    `[content-lexicon] source unique=${result.sourceUniqueCount} active=${result.activeCount} ` +
      `[sexual.explicit=${result.counts.sexualExplicit} sexual.context=${result.counts.sexualContext} ` +
      `illegal=${result.counts.illegal} abuse=${result.counts.abuse} ad=${result.counts.ad}]`
  );
  console.log(
    `[content-lexicon] excluded: singleChar=${result.excluded.singleChar} ` +
      `droppedFileOnly=${result.excluded.droppedFileOnly} curatedDrops=${result.excluded.curatedDrops} ` +
      `notSelected=${result.excluded.notSelected}`
  );
  console.log(`[content-lexicon] lexicon.json ${Buffer.byteLength(json)} B; classroom/content-safety.js ${classroomBytes} B`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (err) {
    console.error('[content-lexicon] FAIL:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

export { build, serializeLexicon, FILES, LEXICON_OUT, CLASSROOM_OUT };
