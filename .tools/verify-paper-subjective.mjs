#!/usr/bin/env node
/**
 * verify-paper-subjective.mjs —— 「**看题 + 自评**」链路的行为门禁。
 *
 * ## 它守什么
 *
 * 这条链路的分数是**用户自己评的**，但**给分点与官方标准必须是真的**：
 * 一旦抽取逻辑悄悄失准，用户会拿到一个「看起来很确定」的错分数。
 * 所以门禁守四件事：
 *
 *   A. 共享实现可加载（导出齐全）
 *   B. 行为断言（**构造输入**，不是读源码找符号）：
 *      B1 数学 ms 给分点抽取（星号码 `*M1`、FT 后缀 `B1FT`、Alternative 块排除、
 *         同题号跨页合并、给分点合计 == 官方印刷总分）
 *      B2 英语 ms 抽取（概览表分值、Answer 列切列、题面复述剥离、等级档位）
 *      B3 英语 qp 抽取（`(b)` 是 `(b)(i)` 的前缀而非独立题、分值读取、答题线剔除）
 *      B4 PDF 文本层清洗（`(cid:3)` → `’`、私用区符号 → `•`）
 *      B5 站内服务层（守卫：合计对不上 ⇒ 不自评；手工分越界 ⇒ 不计入；不可自评的题不混进总分）
 *   C. 真实数据一致性（`paperSubjectivePapers.json`）：
 *      分值合计 == 官方 Maximum Mark、qp 标称分值 == ms 分值、
 *      每个给分点合计 == 该小问的官方印刷总分
 *   D. 产物核对（`--dist`）：题面图 / 评分标准图 / 阅读文本页图**真的在发布目录里**
 *
 * 配套变异用例：`.tools/mutations-paper-subjective.mjs`（打在被测模块上）。
 *
 * 末行打印 `PASS n / FAIL m`（verify-all 按这个正则读计数）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { extractMarkPoints, sumPointMarks } from './lib/ms-mark-points.mjs';
import { extractEnglishMs, markFromToken, isMarkCode } from './lib/en-ms-items.mjs';
import { extractEnglishQpItems } from './lib/en-qp-items.mjs';
import { cleanPdfText, splitCriteria } from './lib/paper-text.mjs';
import {
  isBulletWord,
  awardCodeFromToken,
  awardInlineCodes,
  awardCandidates,
  awardPointsOfUnit,
  parseAwardUnits,
  sumAwardMarks,
  awardUnitMax,
  checkAwardUnit,
  englishAwardPoints,
  hasBandedWording,
  readAnyFromHint
} from './lib/award-points.mjs';
import { extractQpPartMarks } from './lib/qp-part-marks.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const argOf = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? null : argv[i + 1];
};
const DIST = argOf('dist');

let pass = 0;
let fail = 0;
const failures = [];

function ok(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}
function section(title) {
  console.log(`\n── ${title} ──`);
}
function readJson(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/* ── A. 共享实现 ─────────────────────────────────────────────────── */
section('A. 共享实现可加载');

const esbuild = (await import('esbuild')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-subjective-'));
const built = await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/paperSubjective.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
  alias: { '@': path.join(ROOT, 'src') }
});
const implPath = path.join(tmp, 'impl.cjs');
fs.writeFileSync(implPath, built.outputFiles[0].text, 'utf8');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const impl = requireRepo(implPath);

for (const fn of [
  'getSubjectivePaper',
  'listSubjectivePapers',
  'hasSubjectivePaper',
  'subjectiveKeyFromUrl',
  'hasSubjectivePaperUrl',
  'planSubjectivePoints',
  'gradeSubjectivePoints',
  'scoreManual',
  'sumSubjective'
]) {
  ok(`A ${fn} 导出存在且是函数`, typeof impl[fn] === 'function');
}

/* ── 构造行的小工具 ──────────────────────────────────────────────── */
/** 用「词 + x 区间」造一行（模拟 pdfplumber 的词级坐标）。 */
function line(words) {
  return {
    text: words.map((w) => w.text).join(' '),
    words: words.map((w) => ({ text: w.text, x0: w.x0, x1: w.x1, top: w.top ?? 0, bottom: w.bottom ?? 10 })),
    top: words[0]?.top ?? 0,
    bottom: words[words.length - 1]?.bottom ?? 10
  };
}

/* ── B1. 数学 ms 给分点抽取 ─────────────────────────────────────── */
section('B1. 数学 ms 给分点抽取（构造输入）');

/* 表头（照 9709/11 实测坐标） */
const MS_HEADER = line([
  { text: 'Question', x0: 71.3, x1: 113.4 },
  { text: 'Answer', x0: 274.2, x1: 310.2 },
  { text: 'Marks', x0: 470.8, x1: 501.9 },
  { text: 'Guidance', x0: 622.5, x1: 667.7 }
]);

const msLines = [
  MS_HEADER,
  /* 1(a)：两个 B1 */
  line([
    { text: '1(a)', x0: 83.5, x1: 101.2 },
    { text: '3x2', x0: 129, x1: 160 },
    { text: 'B1', x0: 476.6, x1: 489.5 },
    { text: 'B1', x0: 492.2, x1: 505.1 }
  ]),
  /* 1(a) 的官方印刷总分（独占一行） */
  line([{ text: '2', x0: 499.5, x1: 505 }]),
  /* 1(b)：M1 + *A1 */
  line([
    { text: '1(b)', x0: 83.2, x1: 101.6 },
    { text: 'y=3', x0: 129, x1: 165 },
    { text: 'M1', x0: 489.2, x1: 505.1 }
  ]),
  line([
    { text: 'z=1', x0: 129, x1: 165 },
    { text: '*A1', x0: 491.6, x1: 505.1 }
  ]),
  /* Alternative 块（给分码不能计入） */
  line([
    { text: 'Alternative', x0: 127.6, x1: 180.7 },
    { text: 'method', x0: 183.5, x1: 220.1 },
    { text: 'for', x0: 222.9, x1: 236.9 },
    { text: 'Question', x0: 239.7, x1: 281.9 },
    { text: '1(b)', x0: 283.4, x1: 302.3 }
  ]),
  line([
    { text: 'alt', x0: 129, x1: 160 },
    { text: 'M1', x0: 489.2, x1: 505.1 }
  ]),
  /* 1(b) 跨页续表：同一题号再次出现 ⇒ 合并，不新开小问；B1FT 是 FT 后缀码 */
  line([
    { text: '1(b)', x0: 86.9, x1: 97.9 },
    { text: 'w=2', x0: 129, x1: 165 },
    { text: 'B1FT', x0: 492.2, x1: 505.1 }
  ]),
  /* 1(b) 的官方印刷总分 */
  line([{ text: '3', x0: 499.5, x1: 505 }])
];

const mp = extractMarkPoints(msLines);
ok('B1 小问数 = 2（跨页续表不新开小问）', mp.parts.length === 2, `实际 ${mp.parts.length}`);
ok('B1 小问号 = 1(a) / 1(b)', mp.parts.map((p) => p.no).join(',') === '1(a),1(b)', mp.parts.map((p) => p.no).join(','));
const p1a = mp.parts.find((p) => p.no === '1(a)');
const p1b = mp.parts.find((p) => p.no === '1(b)');
ok('B1 1(a) 官方印刷总分 = 2', p1a?.totalMark === 2, String(p1a?.totalMark));
ok('B1 1(a) 给分点 = 2 条 B1', (p1a?.points || []).filter((x) => x.code === 'B1').length === 2);
ok('B1 1(a) 给分点合计 = 2（与印刷总分一致）', sumPointMarks(p1a?.points) === 2);
ok('B1 1(b) 官方印刷总分 = 3', p1b?.totalMark === 3, String(p1b?.totalMark));
ok('B1 1(b) 给分点 = 3 条（M1 / *A1 / B1FT）', (p1b?.points || []).length === 3, `实际 ${(p1b?.points || []).length}`);
ok('B1 1(b) 星号码被识别（*A1）', (p1b?.points || []).some((x) => x.code === 'A1' && x.starred === true));
ok('B1 1(b) FT 后缀码被识别（B1FT）', (p1b?.points || []).some((x) => x.code === 'B1' && x.ft === true));
ok(
  'B1 Alternative 块的给分码被排除（1(b) 只有 3 条，不是 4 条）',
  (p1b?.points || []).length === 3 && !((p1b?.points || []).some((x) => x.raw === 'M1' && x.guidance === '' && (p1b?.points || []).filter((y) => y.raw === 'M1').length > 1))
);
ok('B1 1(b) 给分点合计 = 3（与印刷总分一致）', sumPointMarks(p1b?.points) === 3, String(sumPointMarks(p1b?.points)));
ok('B1 没有遗留问题', mp.problems.length === 0, mp.problems.join('；'));

/* ── B2. 英语 ms 抽取 ───────────────────────────────────────────── */
section('B2. 英语 ms 抽取（构造输入）');

const enMsLines = [
  /* 「Overview of items for Question 1」表 */
  line([{ text: 'Overview', x0: 49.6, x1: 98.5 }, { text: 'of', x0: 101.6, x1: 112 }, { text: 'items', x0: 115.1, x1: 143.8 }, { text: 'for', x0: 146.8, x1: 161.5 }, { text: 'Question', x0: 164.6, x1: 212.2 }, { text: '1', x0: 215.3, x1: 221.4 }]),
  line([
    { text: 'Item', x0: 55.3, x1: 77.9 },
    { text: 'Assessment', x0: 106.3, x1: 171 },
    { text: 'objectives', x0: 174.1, x1: 227.9 },
    { text: 'tested', x0: 231, x1: 263.4 },
    { text: 'Marks', x0: 281.8, x1: 313.6 },
    { text: 'for', x0: 316.7, x1: 331.3 },
    { text: 'assessment', x0: 334.4, x1: 397.3 },
    { text: 'objectives', x0: 400.4, x1: 454.2 }
  ]),
  line([
    { text: '1(a)', x0: 55.3, x1: 74.8 },
    { text: 'R5', x0: 106.3, x1: 120.3 },
    { text: '1', x0: 281.8, x1: 287.9 }
  ]),
  line([
    { text: '1(f)', x0: 55.3, x1: 72.3 },
    { text: 'R1,', x0: 106.3, x1: 123.4 },
    { text: '10', x0: 281.8, x1: 294 }
  ]),
  line([
    { text: 'W2', x0: 106.3, x1: 123.4 },
    { text: 'and', x0: 126.4, x1: 140.5 },
    { text: '5', x0: 281.8, x1: 287.9 }
  ]),
  /* 「Question | Answer | Marks」表 */
  line([
    { text: 'Question', x0: 45, x1: 92.6 },
    { text: 'Answer', x0: 282.7, x1: 322.4 },
    { text: 'Marks', x0: 515.5, x1: 547.3 }
  ]),
  line([
    { text: '1(a)', x0: 59, x1: 78.6 },
    { text: 'Give', x0: 104, x1: 127.8 },
    { text: 'the', x0: 130.9, x1: 147.4 },
    { text: 'three', x0: 150.4, x1: 177.3 },
    { text: 'ways', x0: 180.4, x1: 207.3 },
    { text: 'to', x0: 210.3, x1: 220.7 },
    { text: 'travel', x0: 223.8, x1: 253.1 },
    { text: '1', x0: 544.7, x1: 550.8 }
  ]),
  line([
    { text: 'Award', x0: 104, x1: 135.1 },
    { text: '1', x0: 138.2, x1: 144.3 },
    { text: 'mark', x0: 147.4, x1: 171.8 },
    { text: 'for', x0: 174.9, x1: 187.7 },
    { text: 'any', x0: 190.8, x1: 208.5 },
    { text: 'combination', x0: 211.6, x1: 270.9 },
    { text: 'of', x0: 274, x1: 283.1 },
    { text: 'three', x0: 286.2, x1: 313.1 }
  ]),
  /* 开放题的分档表 */
  line([{ text: 'Marking', x0: 49.6, x1: 95.5 }, { text: 'criteria', x0: 98.5, x1: 138 }, { text: 'for', x0: 141, x1: 158 }, { text: 'Question', x0: 161, x1: 210 }, { text: '1(f)', x0: 213, x1: 235 }]),
  line([
    { text: 'Level', x0: 55.3, x1: 83.4 },
    { text: 'Marks', x0: 94.9, x1: 126.7 },
    { text: 'Description', x0: 140.2, x1: 200.7 }
  ]),
  line([
    { text: '5', x0: 55.3, x1: 61.4 },
    { text: '9–10', x0: 94.9, x1: 119.4 },
    { text: 'A', x0: 161.5, x1: 168.8 },
    { text: 'very', x0: 171.9, x1: 192.7 },
    { text: 'effective', x0: 195.8, x1: 236.7 },
    { text: 'response', x0: 239.8, x1: 285 }
  ])
];

const enMs = extractEnglishMs(enMsLines);
const en1a = enMs.items.find((i) => i.no === '1(a)');
const en1f = enMs.items.find((i) => i.no === '1(f)');
ok('B2 抽到 2 道小题', enMs.items.length === 2, `实际 ${enMs.items.length}`);
ok('B2 1(a) 分值 = 1（概览表与 Q|A|Marks 表一致）', en1a?.mark === 1, String(en1a?.mark));
ok('B2 1(f) 分值 = 10 + 5 = 15（概览表两行相加）', en1f?.mark === 15, String(en1f?.mark));
ok(
  'B2 1(a) 的给分说明从题面复述里切出来了',
  (en1a?.criteria || '').startsWith('Award 1 mark for any combination'),
  en1a?.criteria
);
ok('B2 1(a) 的题面复述被单独留档', (en1a?.restated || '').startsWith('Give the three ways'), en1a?.restated);
ok('B2 1(f) 的等级档位 = 1 条', (en1f?.bands || []).length === 1, String((en1f?.bands || []).length));
ok('B2 1(f) 的档位分值区间 = 9–10', en1f?.bands?.[0]?.marks === '9–10', en1f?.bands?.[0]?.marks);

/* ── B3. 英语 qp 抽取 ───────────────────────────────────────────── */
section('B3. 英语 qp 抽取（构造输入）');

const enQpLines = [
  line([{ text: 'Question', x0: 49.6, x1: 97.3 }, { text: '1', x0: 100.3, x1: 106.4 }]),
  line([{ text: '(a)', x0: 49.6, x1: 60 }, { text: 'Give', x0: 64, x1: 90 }, { text: 'the', x0: 94, x1: 110 }, { text: 'three', x0: 114, x1: 140 }, { text: 'ways.', x0: 144, x1: 175 }]),
  line([{ text: '[1]', x0: 500, x1: 512 }]),
  line([{ text: '(b)', x0: 49.6, x1: 60 }, { text: 'Using', x0: 64, x1: 100 }, { text: 'your', x0: 104, x1: 130 }, { text: 'own', x0: 134, x1: 155 }, { text: 'words,', x0: 159, x1: 200 }, { text: 'explain:', x0: 204, x1: 250 }]),
  line([
    { text: '(i)', x0: 49.6, x1: 58 },
    { text: '‘unusual', x0: 62, x1: 110 },
    { text: 'types’', x0: 114, x1: 150 },
    { text: '(line', x0: 154, x1: 185 },
    { text: '3)', x0: 189, x1: 200 },
    { text: '..........', x0: 205, x1: 245 },
    { text: '[2]', x0: 480, x1: 492 }
  ]),
  line([
    { text: '(ii)', x0: 49.6, x1: 60 },
    { text: '‘unforgettable', x0: 64, x1: 140 },
    { text: 'experience’', x0: 144, x1: 205 },
    { text: '..........', x0: 210, x1: 250 },
    { text: '[2]', x0: 480, x1: 492 }
  ])
];

const enQp = extractEnglishQpItems(enQpLines);
const qa = enQp.items.find((i) => i.no === '1(a)');
const qbi = enQp.items.find((i) => i.no === '1(b)(i)');
const qbii = enQp.items.find((i) => i.no === '1(b)(ii)');
ok('B3 抽到 3 道小题（(b) 只是引子，不是题）', enQp.items.length === 3, `实际 ${enQp.items.length}`);
ok('B3 小问号 = 1(a) / 1(b)(i) / 1(b)(ii)', enQp.items.map((i) => i.no).join(',') === '1(a),1(b)(i),1(b)(ii)', enQp.items.map((i) => i.no).join(','));
ok('B3 1(a) 分值 = 1', qa?.mark === 1, String(qa?.mark));
ok('B3 1(b)(i) 分值 = 2', qbi?.mark === 2, String(qbi?.mark));
ok('B3 1(b)(ii) 分值 = 2', qbii?.mark === 2, String(qbii?.mark));
ok('B3 1(a) 题干 = 题目本身', (qa?.text || '').startsWith('Give the three ways'), qa?.text);
ok('B3 1(b)(i) 题干补上了引子', (qbi?.text || '').startsWith('Using your own words, explain:'), qbi?.text);
ok('B3 1(b)(i) 题干里的答题线被剔除', !(qbi?.text || '').includes('..........'), qbi?.text);
ok('B3 1(b)(i) 题干里的分值标记被剔除', !(qbi?.text || '').includes('[2]'), qbi?.text);

/* ── B6. Marks 列的给分码解析（构造输入） ───────────────────────────
 *
 * 为什么单独守：物理/化学的 structured 卷 Marks 列写的是 `B1` / `A3` 这类给分码，
 * 不是数字。`Number('B1')` 是 NaN ⇒ 那批卷的小题分值全 null、合计 0 ⇒ 整卷被拒收
 * （实测 0625/31、9702/21 等）。这两个纯函数就是那批卷能不能用的关口。
 */
section('B6. Marks 列给分码解析（构造输入）');
ok('B6 B1 → 1', markFromToken('B1') === 1, String(markFromToken('B1')));
ok('B6 A3 → 3', markFromToken('A3') === 3, String(markFromToken('A3')));
ok('B6 M2 → 2', markFromToken('M2') === 2, String(markFromToken('M2')));
ok('B6 B2FT（follow through）→ 2', markFromToken('B2FT') === 2, String(markFromToken('B2FT')));
ok('B6 *M1（星号等价方法）→ 1', markFromToken('*M1') === 1, String(markFromToken('*M1')));
ok('B6 纯数字 7 → 7', markFromToken('7') === 7, String(markFromToken('7')));
/* ⚠️ `(C2)` 是 communication mark 的**说明**，已含在主码里；算成独立分值会把卷面总分抬高
 *  （实测 0625/31：不排除时 106 分，排除后 80）。 */
ok('B6 (C2) 不当独立分值（→ null）', markFromToken('(C2)') === null, String(markFromToken('(C2)')));
ok('B6 空串 → null', markFromToken('') === null);
ok('B6 认不出的 → null（不猜）', markFromToken('N/A') === null, String(markFromToken('N/A')));
/* `isMarkCode` 决定续行要不要累加：给分码多行 = 多个得分点（要累加）；
 * 纯数字多行 = 跨页重复（累加会把卷面总分抬高，实测 0500/11 从 80 涨到 110）。 */
ok('B6 isMarkCode(B1) = true', isMarkCode('B1') === true);
ok('B6 isMarkCode(7) = false（纯数字不累加）', isMarkCode('7') === false);
ok('B6 isMarkCode(空) = false', isMarkCode('') === false);

/* ── B4. PDF 文本层清洗 ─────────────────────────────────────────── */
section('B4. PDF 文本层清洗（构造输入）');
ok('B4 (cid:3) → 右单引号', cleanPdfText('‘Coco Taxi (cid:3) tourists.’') === '‘Coco Taxi ’ tourists.’', cleanPdfText('‘Coco Taxi (cid:3) tourists.’'));
ok('B4 未知 cid 不猜（原样保留）', cleanPdfText('x (cid:99) y') === 'x (cid:99) y', cleanPdfText('x (cid:99) y'));
ok('B4 私用区符号 → 项目符号', cleanPdfText('Award 1 mark  bamboo') === 'Award 1 mark • bamboo', cleanPdfText('Award 1 mark  bamboo'));
ok(
  'B4 给分说明切分：找不到锚点时整段保留',
  splitCriteria('You must use continuous writing.').criteria === 'You must use continuous writing.'
);

/* ── B5. 站内服务层（守卫） ─────────────────────────────────────── */
section('B5. 站内服务层的守卫行为（构造输入）');

/** 码型单元：官方给分码，每个码就是一分。 */
const fakePointsUnit = {
  no: 'X1(a)',
  group: 'X1',
  mark: 3,
  cap: 3,
  pointKind: 'code',
  pointReason: '',
  pointGroups: [{ id: 'g0', cap: 3 }],
  points: [
    { code: 'M1', mark: 1, text: 'g1', group: 'g0' },
    { code: 'A1', mark: 2, text: 'g2', group: 'g0' }
  ]
};
const plan = impl.planSubjectivePoints(fakePointsUnit);
ok('B5 给分点合计 == 官方分值 ⇒ 可自评', plan.usable === true, plan.reason);
ok('B5 可自评时给分点条目数 = 2', plan.items.length === 2);
const g = impl.gradeSubjectivePoints(fakePointsUnit, [plan.items[0].key]);
ok('B5 勾 1 个给分点 = 1 分', g.awarded === 1 && g.max === 3, JSON.stringify(g));

/** 分值对不上 ⇒ 不自评（不给一个看起来很确定的错分数）。 */
const badUnit = {
  no: 'X2(a)',
  group: 'X2',
  mark: 5,
  cap: 5,
  pointKind: 'code',
  pointReason: '',
  pointGroups: [{ id: 'g0', cap: 5 }],
  points: [
    { code: 'M1', mark: 1, text: '', group: 'g0' },
    { code: 'A1', mark: 2, text: '', group: 'g0' }
  ]
};
const badPlan = impl.planSubjectivePoints(badUnit);
ok('B5 给分点合计 ≠ 官方分值 ⇒ 不可自评', badPlan.usable === false);
ok('B5 不可自评时给出原因', typeof badPlan.reason === 'string' && badPlan.reason.length > 0);
const badGrade = impl.gradeSubjectivePoints(badUnit, ['p0']);
ok('B5 不可自评时不产生分数', badGrade.awarded === 0, JSON.stringify(badGrade));

/** 清单型 + 官方分组：`1 分基础分` + `从这 3 条里再选 1 个（最多 1 分）`。 */
const groupedUnit = {
  no: 'X3',
  group: 'X3',
  mark: 2,
  cap: 2,
  pointKind: 'list',
  pointReason: '',
  pointGroups: [
    { id: 'g0', cap: 1 },
    { id: 'g1', cap: 1 }
  ],
  points: [
    { code: '', mark: 1, text: '基础要点', group: 'g0' },
    { code: '', mark: 1, text: '备选 a', group: 'g1' },
    { code: '', mark: 1, text: '备选 b', group: 'g1' }
  ]
};
const groupedPlan = impl.planSubjectivePoints(groupedUnit);
ok('B5 分组封顶后仍能对上官方分值 ⇒ 可自评', groupedPlan.usable === true, groupedPlan.reason);
const groupedAll = impl.gradeSubjectivePoints(
  groupedUnit,
  groupedPlan.items.map((i) => i.key)
);
ok('B5 互斥选项勾满也不超封顶（3 个给分点仍只值 2 分）', groupedAll.awarded === 2 && groupedAll.max === 2, JSON.stringify(groupedAll));
const groupedOnlyAlt = impl.gradeSubjectivePoints(groupedUnit, [groupedPlan.items[1].key, groupedPlan.items[2].key]);
ok('B5 没勾基础分 ⇒ 只拿到备选那 1 分', groupedOnlyAlt.awarded === 1, JSON.stringify(groupedOnlyAlt));
const groupedBase = impl.gradeSubjectivePoints(groupedUnit, [groupedPlan.items[0].key]);
ok('B5 只勾基础分 = 1 分', groupedBase.awarded === 1, JSON.stringify(groupedBase));

/** 官方没逐点分值 ⇒ 整题给分（不是点式单元）。 */
const singleUnit = {
  no: 'X4',
  group: 'X4',
  mark: 5,
  cap: 5,
  pointKind: 'single',
  pointReason: '官方评分标准没逐点给分 ⇒ 整小问一个给分点',
  pointGroups: [{ id: 'g0', cap: 5 }],
  points: [{ code: '', mark: 5, text: '', group: 'g0' }]
};
ok('B5 官方没逐点分值的单元不是点式单元', impl.isPointUnit(singleUnit) === false);
{
  /* 整题给分的单元：分数只能走整题通道（勾给分点的键数组在那里是**非法分数**） */
  const singlePaper = {
    key: 'TEST3',
    layout: 'image',
    maxMark: 5,
    groups: [{ no: 'X4', mark: 5 }],
    questions: [singleUnit]
  };
  const singleSum = impl.sumSubjective(singlePaper, { X4: ['p0'] });
  ok('B5 整题给分的单元不能靠勾给分点拿分（数组分数不合法 ⇒ 不计入）', singleSum.awarded === 0 && singleSum.max === 0, JSON.stringify(singleSum));
  const singleSum2 = impl.sumSubjective(singlePaper, { X4: '3' });
  ok('B5 整题给分的单元走整题通道（3 分计入）', singleSum2.awarded === 3 && singleSum2.max === 5, JSON.stringify(singleSum2));
}

ok('B5 手工分：空 = 0 分（未作答，不是错）', impl.scoreManual({ mark: 5 }, '').awarded === 0);
ok('B5 手工分：合法值原样计入', impl.scoreManual({ mark: 5 }, 3).awarded === 3);
ok('B5 手工分：越界 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 6).ok === false);
ok('B5 手工分：负数 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, -1).ok === false);
ok('B5 手工分：小数 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 2.5).ok === false);
ok('B5 手工分：非数字 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 'abc').ok === false);

const mixedPaper = {
  key: 'TEST',
  layout: 'image',
  maxMark: 8,
  groups: [
    { no: 'A', mark: 3 },
    { no: 'B', mark: 5 }
  ],
  questions: [
    { ...singleUnit, no: 'A', group: 'A', mark: 3, cap: 3, pointGroups: [{ id: 'g0', cap: 3 }], points: [{ code: '', mark: 3, text: '', group: 'g0' }] },
    { ...singleUnit, no: 'B', group: 'B', mark: 5, cap: 5 }
  ]
};
const mixed = impl.sumSubjective(mixedPaper, { A: '2', B: '99' });
ok('B5 越界的题不计入总分', mixed.awarded === 2, JSON.stringify(mixed));
ok('B5 越界的题不计入满分（它不是 0 分，是没有结论）', mixed.max === 3, JSON.stringify(mixed));
ok('B5 越界的题在明细里被标成不可自评', mixed.rows[1]?.usable === false && mixed.rows[1].reason.length > 0);

const ptsPaper = {
  key: 'TEST2',
  layout: 'image',
  maxMark: 5,
  groups: [{ no: 'X1', mark: 3 }, { no: 'X2', mark: 5 }],
  questions: [fakePointsUnit, badUnit]
};
const ptsSum = impl.sumSubjective(ptsPaper, { 'X1(a)': [plan.items[0].key] });
ok('B5 不可自评的题不混进总分', ptsSum.awarded === 1, JSON.stringify(ptsSum));
ok('B5 不可自评的题不混进满分', ptsSum.max === 3, JSON.stringify(ptsSum));

ok(
  'B5 直链 → key（9709_s24_qp_11）',
  impl.subjectiveKeyFromUrl('https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s24_qp_11.pdf') === '9709_s24_qp_11'
);
ok('B5 非真题直链 → 空 key', impl.subjectiveKeyFromUrl('https://example.com/a.pdf') === '');

/* ── B7. 给分点抽取（award-points：五族载体 + 分组封顶） ─────────────
 *
 * ⚠️ 这里**直接调用共享纯函数**（不是读源码找符号）——
 *   判定逻辑只写一份，构建脚本与门禁共用；行为变了这里必红。
 */
section('B7. 给分点抽取（构造输入：五族载体 + 分组封顶）');

/* ms 表的几何（实测 0500/11：Question@45-93、Answer@283-322、Marks@516-547） */
const AW_HEADER = line([
  { text: 'Question', x0: 45, x1: 92.6 },
  { text: 'Answer', x0: 282.7, x1: 322.4 },
  { text: 'Marks', x0: 515.5, x1: 547.3 }
]);
/** 造一行：no 在题号列、answer 在答案列、marks 在分值列 */
function msRow(no, answer, marks) {
  const words = [];
  if (no) words.push({ text: no, x0: 45, x1: 92 });
  if (answer) words.push({ text: answer, x0: 104, x1: 104 + Math.max(12, answer.length * 4) });
  for (const m of marks || []) words.push({ text: m, x0: 544, x1: 552 });
  return line(words);
}
/** 取某个小问的抽取结果（ctx 里给题面标称分值 = 官方分值的独立外部锚） */
function unitOf(lines, no, qpMark) {
  const parsed = parseAwardUnits(lines);
  const u = parsed.units.find((x) => x.no === no);
  const ctx = qpMark == null ? {} : { qpMarks: new Map([[no, qpMark]]) };
  return u ? awardPointsOfUnit(u, ctx) : null;
}

{
  /* ① 码型：每个给分码一点，码里的数字 = 分值；**括注码不计分** */
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(a)', 'one arrow vertically downward', ['B1']),
      msRow(null, 'one arrow vertically upwards', ['B1']),
      msRow(null, 'other methods possible', ['(C1)'])
    ],
    '1(a)',
    2
  );
  ok('B7 码型：识别为 code', u?.kind === 'code', u?.kind);
  ok('B7 码型：2 个给分点（括注码 (C1) 不计分）', u?.points.length === 2, JSON.stringify(u?.points));
  ok('B7 码型：给分点分值合计 == 官方分值', sumAwardMarks(u?.points) === Number(u?.mark), `${sumAwardMarks(u?.points)} vs ${u?.mark}`);
  ok('B7 码型：题面标称分值与给分点合计一致 ⇒ 可自评', checkAwardUnit(u).ok === true, JSON.stringify(checkAwardUnit(u)));
}

{
  /* ①b 读不到官方分值（题面没有标称、ms 也没有裸数字）⇒ 不自评（不猜） */
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(a)', 'one arrow vertically downward', ['B1'])
    ],
    '1(a)'
  );
  ok('B7 读不到官方分值 ⇒ 封顶为空（不给一个猜出来的分值）', u?.cap === null, String(u?.cap));
  ok('B7 读不到官方分值 ⇒ checkAwardUnit 拒绝', checkAwardUnit(u).ok === false, JSON.stringify(checkAwardUnit(u)));
}

{
  /* ② 内嵌码：只认**行首**的 M + 数字（FA7 / R1 不是给分码） */
  ok('B7 内嵌码：行首 M1 被认出来', awardInlineCodes('M1 adds Mg to FA7').length === 1);
  ok('B7 内嵌码：行首 FA7 不算给分码', awardInlineCodes('FA7 records dark grey').length === 0);
  ok('B7 内嵌码：行首 R1 不算给分码', awardInlineCodes('R1 reversibility').length === 0);
  const u = unitOf(
    [
      AW_HEADER,
      msRow('3(a)(i)', 'M1 adds Mg to FA7', ['5']),
      msRow(null, 'M2 adds Mg to FA8 and FA9', []),
      msRow(null, 'M3 clear indication', []),
      msRow(null, 'M4 Any one of the following', []),
      msRow(null, 'M5 all three identities correct', [])
    ],
    '3(a)(i)'
  );
  ok('B7 内嵌码型：识别为 inline', u?.kind === 'inline', u?.kind);
  ok('B7 内嵌码型：5 个给分点，各 1 分', u?.points.length === 5 && sumAwardMarks(u?.points) === 5, JSON.stringify(u?.points));
  ok('B7 内嵌码型：给分点分值合计 == 官方分值', sumAwardMarks(u?.points) === Number(u?.mark));
}

{
  /* ③ 括注型：答案要点末尾的 (1) = 1 分 */
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(b)', 'bonding pair of electrons between each H and O (1)', ['2']),
      msRow(null, 'no extra electrons on the H atom(s) (1)', [])
    ],
    '1(b)'
  );
  ok('B7 括注型：识别为 paren', u?.kind === 'paren', u?.kind);
  ok('B7 括注型：2 个 (1) = 2 分', u?.points.length === 2 && sumAwardMarks(u?.points) === 2, JSON.stringify(u?.points));
}

{
  /* ④ 清单型：候选要点各 1 分，封顶 = 官方分值 */
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(c)', 'make complex molecules ticked ;', ['2']),
      msRow(null, 'rapid reproduction rate ticked ;', [])
    ],
    '1(c)'
  );
  ok('B7 清单型：识别为 list', u?.kind === 'list', u?.kind);
  ok('B7 清单型：2 个要点各 1 分', u?.points.length === 2 && sumAwardMarks(u?.points) === 2, JSON.stringify(u?.points));
  ok('B7 清单型：可自评（封顶后 == 官方分值）', checkAwardUnit(u).ok === true, JSON.stringify(checkAwardUnit(u)));
}

{
  /* ⑤ 候选要点数 < 官方分值 ⇒ 不拆点（拆了会给出比官方更细的假分值） */
  const u = unitOf(
    [
      AW_HEADER,
      msRow('4(d)', 'transmissible', ['2']),
      msRow(null, 'non-transmissible', [])
    ],
    '4(d)'
  );
  ok('B7 要点不够 ⇒ 整题一个给分点', u?.kind === 'single', u?.kind);
  ok('B7 要点不够 ⇒ 写明原因（要能直接给用户看）', String(u?.reason || '').length > 0, u?.reason);
  ok('B7 要点不够 ⇒ 整题一个点仍与官方分值对得上', sumAwardMarks(u?.points) === Number(u?.mark));
}

{
  /* ⑥ 分档措辞 ⇒ 官方没给逐点分值 ⇒ 整题一个点 */
  ok('B7 分档措辞被认出来', hasBandedWording([{ text: '3 marks if all four letters are correct' }]) === true);
  /* ⚠️ 这一条必须只有「N marks if」一种写法能命中 —— 否则那条正则被删掉也照样绿 */
  ok(
    'B7 分档措辞：`2 marks if three letters are correct` 也算（不靠 all/any 兜底）',
    hasBandedWording([{ text: '2 marks if three letters are correct' }]) === true
  );
  ok('B7 普通措辞不算分档', hasBandedWording([{ text: 'carbon dioxide ;' }]) === false);
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(a)', 'glycolysis B', ['3']),
      msRow(null, '3 marks if all four letters are correct', []),
      msRow(null, '1 mark if one or two letters are correct', [])
    ],
    '1(a)'
  );
  ok('B7 分档型 ⇒ 整题一个给分点', u?.kind === 'single', u?.kind);
}

{
  /* ⑦ 官方分组：1 分基础分 + 「从这些里再选 1 个」（互斥选项） */
  ok('B7 读得出「any one from」里的 1', readAnyFromHint([{ text: 'plus any one from:' }]) === 1);
  ok('B7 读不出就没有（不猜）', readAnyFromHint([{ text: 'carbon dioxide ;' }]) === null);
  const u = unitOf(
    [
      AW_HEADER,
      msRow('1(b)(ii)', 'Golgi body / dictyosome ;', ['2']),
      msRow(null, 'plus any one from:', []),
      msRow(null, 'modifies / processes, protein(s) ;', []),
      msRow(null, 'packaging of proteins into (Golgi) vesicles ;', []),
      msRow(null, 'AVP ;', [])
    ],
    '1(b)(ii)'
  );
  ok('B7 分组型：识别为 list', u?.kind === 'list', u?.kind);
  ok('B7 分组型：两组（基础 1 分 / 备选 1 分）', (u?.groups || []).length === 2, JSON.stringify(u?.groups));
  ok('B7 分组型：互斥选项不多算（封顶后 == 官方分值 2）', awardUnitMax(u) === 2, String(awardUnitMax(u)));
  ok('B7 分组型：4 个给分点但只得 2 分', u?.points.length === 4 && sumAwardMarks(u?.points) === 4, JSON.stringify(u?.points));
  ok('B7 分组型：可自评', checkAwardUnit(u).ok === true, JSON.stringify(checkAwardUnit(u)));
}

{
  /* ⑧ 官方说明行（不以 `;` 收尾）不是给分点 */
  const { candidates } = awardCandidates([
    { text: 'both units must be used at least once', bullet: false },
    { text: 'no transpiration when LVPD is 0 kPa ;', bullet: false }
  ]);
  ok('B7 说明行不算给分点', candidates.length === 2 && candidates[0].point === false && candidates[1].point === true, JSON.stringify(candidates.map((c) => c.point)));
}

{
  /* ⑨ 英语措辞型：官方措辞决定给分点 */
  const eachIdea = englishAwardPoints({
    mark: 2,
    criteria: 'Award 1 mark for each idea, up to a maximum of 2.',
    bulletGroups: ['idea one', 'idea two', 'idea three']
  });
  ok('B7 英语 each idea ⇒ 清单型（封顶 2）', eachIdea.kind === 'list' && eachIdea.points.length === 3, JSON.stringify(eachIdea));
  ok('B7 英语 each idea ⇒ 封顶 2 分', awardUnitMax({ points: eachIdea.points, groups: eachIdea.groups, cap: 2 }) === 2);

  /* ⚠️ 「上限 N」这条规则只有在**要点数不足**时才与兜底分支分得开 ⇒ 必须单独守一次 */
  const eachIdeaShort = englishAwardPoints({
    mark: 2,
    criteria: 'Award 1 mark for each idea, up to a maximum of 2.',
    bulletGroups: ['idea one']
  });
  ok(
    'B7 英语 each idea：要点不够时按「上限 N」这条规则判（不是走兜底）',
    eachIdeaShort.kind === 'single' && eachIdeaShort.reason.indexOf('每个要点 1 分') >= 0,
    JSON.stringify(eachIdeaShort.reason)
  );

  const strands = englishAwardPoints({
    mark: 2,
    criteria: 'Award 2 marks for full explanation (both strands). Award 1 mark for partial explanation.',
    bulletGroups: ['strange / curious', 'forms / kinds']
  });
  ok('B7 英语 both strands ⇒ 要素型（2 个要素）', strands.kind === 'strand' && strands.points.length === 2, JSON.stringify(strands));

  const anyFrom = englishAwardPoints({
    mark: 1,
    criteria: 'Award 1 mark for any combination of three from:',
    bulletGroups: ['bamboo train(s)', 'dog sled(s)']
  });
  ok('B7 英语 any … from ⇒ 整题一个点（备选项不是逐点分值）', anyFrom.kind === 'single' && anyFrom.points.length === 1, JSON.stringify(anyFrom));

  const banded = englishAwardPoints({
    mark: 15,
    criteria: 'Up to 10 marks are available for the content of your answer and up to 5 marks for the quality of your writing.',
    bulletGroups: []
  });
  ok(
    'B7 英语 分档/开放题 ⇒ 整题一个点',
    banded.kind === 'single' && banded.points[0].mark === 15,
    JSON.stringify(banded)
  );
}

{
  /* ⑪ 项目符号：符号字体的字形落在**私用区**（实测 U+F0B7），
   *   文本层里看着像一个空词 ⇒ 必须靠码位判定，不能靠「文本为空」。 */
  ok('B7 项目符号词被判出来（私用区码位 U+F0B7）', isBulletWord({ text: '\uF0B7' }) === true);
  ok('B7 普通词不算项目符号', isBulletWord({ text: 'bamboo' }) === false);

  /* 走**真实消费者**（ms 表的 Answer 列）：行首是项目符号 ⇒ 那一行是一个要点 */
  const bulletLines = [
    AW_HEADER,
    line([
      { text: '1(a)', x0: 45, x1: 92 },
      { text: '\uF0B7', x0: 104, x1: 109 },
      { text: 'bamboo', x0: 125.2, x1: 164.9 },
      { text: '1', x0: 544, x1: 552 }
    ])
  ];
  const parsedBullet = parseAwardUnits(bulletLines);
  ok(
    'B7 项目符号行被标成要点（Answer 列首词是私用区字形）',
    parsedBullet.units[0]?.rows[0]?.bullet === true,
    JSON.stringify(parsedBullet.units[0]?.rows)
  );

  /* 英语 ms 的要领分组也依赖它 ⇒ 再守一次真实入口 */
  const enBulletLines = [
    line([
      { text: 'Question', x0: 45, x1: 92.6 },
      { text: 'Answer', x0: 282.7, x1: 322.4 },
      { text: 'Marks', x0: 515.5, x1: 547.3 }
    ]),
    line([
      { text: '1(a)', x0: 45, x1: 92 },
      { text: 'Award', x0: 104, x1: 135 },
      { text: '1', x0: 138, x1: 144 },
      { text: 'mark', x0: 147, x1: 171 },
      { text: 'for', x0: 174, x1: 187 },
      { text: 'each', x0: 190, x1: 208 },
      { text: 'idea,', x0: 211, x1: 240 },
      { text: 'up', x0: 243, x1: 258 },
      { text: 'to', x0: 261, x1: 274 },
      { text: 'a', x0: 277, x1: 285 },
      { text: 'maximum', x0: 288, x1: 340 },
      { text: 'of', x0: 343, x1: 355 },
      { text: '2.', x0: 358, x1: 370 },
      { text: '2', x0: 544, x1: 552 }
    ]),
    line([
      { text: '\uF0B7', x0: 104, x1: 109 },
      { text: 'bamboo', x0: 125.2, x1: 164.9 }
    ]),
    line([
      { text: '\uF0B7', x0: 104, x1: 109 },
      { text: 'dog', x0: 125.2, x1: 143.6 }
    ])
  ];
  const enBullet = extractEnglishMs(enBulletLines, { officialTotal: 2 });
  ok(
    'B7 英语 ms：项目符号要点被分成 2 组（分组丢了 ⇒ 要素/清单判据全歪）',
    (enBullet.items[0]?.groups || []).length === 2,
    JSON.stringify((enBullet.items[0]?.groups || []).map((g) => g.text))
  );
}

{
  /* ⑩ Marks 列的给分码解析（括注码不计分） */
  ok('B7 B1 → 1 分', awardCodeFromToken('B1')?.mark === 1);
  ok('B7 A3 → 3 分', awardCodeFromToken('A3')?.mark === 3);
  ok('B7 B2FT → 2 分', awardCodeFromToken('B2FT')?.mark === 2);
  ok('B7 (C1) 括注码不计分', awardCodeFromToken('(C1)') === null);
  ok('B7 认不出的 → null（不猜）', awardCodeFromToken('N/A') === null);
}

/* ── B8. 题面（qp）的小问级标称分值 ─────────────────────────────── */
section('B8. 题面小问级标称分值（qp `[N]`）');
{
  /* 版式：大题号 x<60、字母小问 60–85、罗马小问 85–120、分值标记 x≈533 */
  const qpLines = [
    line([{ text: '1', x0: 50, x1: 55 }, { text: 'Fig.', x0: 72, x1: 90 }]),
    line([{ text: '(a)', x0: 72, x1: 80 }, { text: '(i)', x0: 96, x1: 101 }, { text: 'For', x0: 118, x1: 140 }]),
    line([{ text: '[2]', x0: 533, x1: 545 }]),
    line([{ text: '(ii)', x0: 93, x1: 99 }, { text: 'Determine', x0: 118, x1: 160 }]),
    line([{ text: '[1]', x0: 534, x1: 546 }]),
    line([{ text: '(b)', x0: 72, x1: 80 }, { text: 'Define', x0: 95, x1: 120 }]),
    line([{ text: '[1]', x0: 533, x1: 545 }])
  ];
  const res = extractQpPartMarks(qpLines);
  const map = new Map(res.parts.map((p) => [p.no, p.mark]));
  ok('B8 同一行的字母 + 罗马小问要合成 1(a)(i)', map.get('1(a)(i)') === 2, JSON.stringify([...map]));
  ok('B8 只有罗马小问时用 1(a)(ii)', map.get('1(a)(ii)') === 1, JSON.stringify([...map]));
  ok('B8 新的字母小问把罗马层清掉', map.get('1(b)') === 1, JSON.stringify([...map]));
}


section('C. 真实数据一致性（src/data/paperSubjectivePapers.json）');

const store = readJson('src/data/paperSubjectivePapers.json');
ok('C 登记表可读', !!store && Array.isArray(store.papers));
const papers = (store?.papers || []).filter((p) => p && p.key);
/* 卷数必须与**卷源登记**一致：登记了几份，生成物就得有几份（少一份 = 构建静默跳过）。
   ⚠️ 不能写死数字 —— 2026-12-13 从 2 份扩到 18 份时这条写死的断言直接红了。 */
const sourcesReg = readJson('src/data/paperSubjectiveSources.json');
const registered = (sourcesReg?.papers || []).filter((p) => p && p.qpKey).length;
ok(
  'C 卷数 == paperSubjectiveSources 登记数',
  papers.length === registered,
  `生成 ${papers.length} / 登记 ${registered}`
);

/* ── C1. 统一模型的不变量（22 份卷全部适用） ─────────────────────── */
section(`C1. 统一模型的不变量（${papers.length} 份卷）`);

const KINDS = ['code', 'inline', 'paren', 'list', 'strand', 'single'];
const badKind = [];
const badEmpty = [];
const badMark = [];
const badGroupRef = [];
const badUnitPlan = [];
const badSum = [];
const badGroupReg = [];
const badSingleReason = [];
let unitCount = 0;
let pointCount = 0;
const kindCount = {};

for (const p of papers) {
  const groups = Array.isArray(p.groups) ? p.groups : [];
  const groupNos = new Set(groups.map((g) => String(g.no)));
  const sum = (p.questions || []).reduce((s, q) => s + (Number(q.mark) || 0), 0);
  if (sum !== p.maxMark) badSum.push(`${p.key}: ${sum}≠${p.maxMark}`);

  for (const q of p.questions || []) {
    unitCount += 1;
    if (!KINDS.includes(String(q.pointKind))) badKind.push(`${p.key}/${q.no}=${q.pointKind}`);
    kindCount[q.pointKind] = (kindCount[q.pointKind] || 0) + 1;
    if (!Array.isArray(q.points) || !q.points.length) badEmpty.push(`${p.key}/${q.no}`);
    if (!Number.isFinite(Number(q.mark)) || Number(q.mark) <= 0) badMark.push(`${p.key}/${q.no}`);
    /* 每个给分点的 group 必须能在 pointGroups 里找到 */
    const gids = new Set((q.pointGroups || []).map((g) => String(g.id)));
    for (const pt of q.points || []) {
      pointCount += 1;
      if (!gids.has(String(pt.group || 'g0'))) badGroupRef.push(`${p.key}/${q.no}/${pt.code}`);
    }
    /* 单元必须挂在某个已登记的大题上 */
    if (!groupNos.has(String(q.group || q.no))) badGroupReg.push(`${p.key}/${q.no}`);
    /* 服务层必须判它「可自评」（给分点合计与官方分值对得上） */
    const pl = impl.planSubjectivePoints(q);
    if (!pl.usable) badUnitPlan.push(`${p.key}/${q.no}: ${pl.reason}`);
    /* 官方没逐点给分的单元，必须写明原因（不能让人一头雾水） */
    if (q.pointKind === 'single' && !String(q.pointReason || '').trim()) {
      badSingleReason.push(`${p.key}/${q.no}`);
    }
  }
}

ok('C1 每份卷：自评单元分值合计 == 官方 maxMark', badSum.length === 0, badSum.slice(0, 3).join('; '));
ok('C1 每个单元的 pointKind 都在已知集合里', badKind.length === 0, badKind.slice(0, 3).join('; '));
ok('C1 每个单元都有给分点（没有给分点就没法按给分点自评）', badEmpty.length === 0, badEmpty.slice(0, 3).join('; '));
ok('C1 每个单元都有正的官方分值', badMark.length === 0, badMark.slice(0, 3).join('; '));
ok('C1 每个给分点都挂在已登记的分组上', badGroupRef.length === 0, badGroupRef.slice(0, 3).join('; '));
ok('C1 每个单元都挂在已登记的大题上', badGroupReg.length === 0, badGroupReg.slice(0, 3).join('; '));
ok('C1 每个单元都能自评（给分点合计与官方分值对得上）', badUnitPlan.length === 0, badUnitPlan.slice(0, 3).join('; '));
ok('C1 官方没逐点给分的单元必须写明原因', badSingleReason.length === 0, badSingleReason.slice(0, 3).join('; '));
console.log(`  ℹ 自评单元 ${unitCount} 个 / 给分点 ${pointCount} 个 / 形态分布 ${JSON.stringify(kindCount)}`);

/* ── C1b. 页面契约：勾选索引对得上、全勾 = 官方分值 ─────────────────
 *
 * 页面按 `plan.items[i]` 与 `q.points[i]` **同一顺序**渲染（点第 i 个给分点 = 勾第 i 个键）。
 * 一旦服务层把 items 过滤/重排，页面就会「点 A 得 B 的分」——这种错**不会报错**，
 * 只会安静地把分算到别人头上。所以逐单元断言两件事：
 *   ① items 与 points 一一对应（长度、顺序、文本都一致）
 *   ② 全勾 ⇒ 自评得分**恰好等于**官方分值（按组封顶后仍等于）
 *   ③ 整题给分的单元：给满分 ⇒ 恰好等于官方分值
 */
const badItemsAlign = [];
const badFullTick = [];
const badManualFull = [];
let pointUnits = 0;
let manualUnits = 0;
for (const p of papers) {
  for (const q of p.questions || []) {
    if (impl.isPointUnit(q)) {
      pointUnits += 1;
      const pl = impl.planSubjectivePoints(q);
      const pts = q.points || [];
      const align =
        pl.items.length === pts.length &&
        pts.every((pt, i) => String(pl.items[i]?.text ?? '') === String(pt.text ?? '') && Number(pl.items[i]?.mark) === Number(pt.mark));
      if (!align) badItemsAlign.push(`${p.key}/${q.no}: items ${pl.items.length} vs points ${pts.length}`);
      const g = impl.gradeSubjectivePoints(
        q,
        pl.items.map((i) => i.key)
      );
      if (g.awarded !== Number(q.mark) || g.max !== Number(q.mark)) {
        badFullTick.push(`${p.key}/${q.no}: 全勾 ${g.awarded}/${g.max} ≠ 官方 ${q.mark}`);
      }
    } else {
      manualUnits += 1;
      const r = impl.scoreManual(q, q.mark);
      if (!r.ok || r.awarded !== Number(q.mark) || r.max !== Number(q.mark)) {
        badManualFull.push(`${p.key}/${q.no}: 给满分 ${r.awarded}/${r.max} ≠ 官方 ${q.mark}`);
      }
    }
  }
}
ok('C1b 点式单元：给分点条目与官方给分点一一对应（页面按同一下标渲染）', badItemsAlign.length === 0, badItemsAlign.slice(0, 3).join('; '));
ok('C1b 点式单元：全勾 ⇒ 自评得分恰好等于官方分值', badFullTick.length === 0, badFullTick.slice(0, 3).join('; '));
ok('C1b 整题给分单元：给满分 ⇒ 恰好等于官方分值', badManualFull.length === 0, badManualFull.slice(0, 3).join('; '));
console.log(`  ℹ 点式单元 ${pointUnits} 个（逐点勾选）/ 整题给分单元 ${manualUnits} 个（官方没逐点分值）`);

/* ── C2. 题面图：挂在大题上，只渲一次 ──────────────────────────── */
section('C2. 题面图（挂大题、只渲一次）');

const badGroupImg = [];
const badGroupCount = [];
const badUnitImg = [];
for (const p of papers) {
  const groups = Array.isArray(p.groups) ? p.groups : [];
  if (p.layout === 'image') {
    for (const g of groups) {
      if (!g.image) badGroupImg.push(`${p.key}: 第 ${g.no} 题无题面图`);
      else if (!g.image.endsWith(`q-${g.no}.png`)) badUnitImg.push(`${p.key}: ${g.image}`);
    }
  }
  /* 大题数必须等于单元里出现的大题数（多一个空大题 = 图渲了没人用） */
  const used = new Set((p.questions || []).map((q) => String(q.group || q.no)));
  if (used.size !== groups.length) badGroupCount.push(`${p.key}: 大题 ${groups.length} ≠ 用到 ${used.size}`);
}
ok('C2 每道大题都有题面图', badGroupImg.length === 0, badGroupImg.slice(0, 3).join('; '));
ok('C2 题面图的文件名对得上大题号', badUnitImg.length === 0, badUnitImg.slice(0, 3).join('; '));
ok('C2 大题数 == 单元用到的大题数（没有空大题）', badGroupCount.length === 0, badGroupCount.slice(0, 3).join('; '));

/* ── C3. 英语卷（文本题面） ─────────────────────────────────────── */
const engPaper = papers.find((p) => p.layout === 'text');
ok('C3 英语卷在（layout=text）', !!engPaper);

if (engPaper) {
  const total = engPaper.questions.reduce((s, q) => s + (q.mark || 0), 0);
  ok('C3 英语：各小题分值合计 == maxMark', total === engPaper.maxMark, `${total} vs ${engPaper.maxMark}`);
  ok('C3 英语：maxMark == 80（官方 Maximum Mark）', engPaper.maxMark === 80, String(engPaper.maxMark));
  ok('C3 英语：小题数 = 18', engPaper.questions.length === 18, String(engPaper.questions.length));
  const noCriteria = engPaper.questions.filter((q) => !q.criteria && !(q.bands || []).length);
  ok('C3 英语：每道小题都有官方给分说明或等级档位', noCriteria.length === 0, noCriteria.map((q) => q.no).join(','));
  const noText = engPaper.questions.filter((q) => !q.text || !q.text.trim());
  ok('C3 英语：每道小题都有题干文本', noText.length === 0, noText.map((q) => q.no).join(','));
  ok('C3 英语：阅读文本（insert）页已登记', !!(engPaper.reading && engPaper.reading.pages.length >= 1));
  const badStrand = engPaper.questions.filter((q) => q.pointKind === 'strand' && q.points.length !== Number(q.mark));
  ok('C3 英语：要素型单元的要素数 == 官方分值', badStrand.length === 0, badStrand.map((q) => q.no).join(','));
}

/* ── D. 产物核对（--dist） ───────────────────────────────────────── */
if (DIST) {
  section(`D. 产物核对（--dist ${DIST}）`);
  const distRoot = path.resolve(ROOT, DIST);
  let missing = 0;
  let checked = 0;
  for (const p of papers) {
    const imgs = [];
    for (const g of p.groups || []) {
      if (g.image) imgs.push(g.image);
      for (const m of g.msImages || []) imgs.push(m.image);
    }
    for (const pg of p.reading?.pages || []) imgs.push(pg.image);
    for (const rel of imgs) {
      checked += 1;
      if (!fs.existsSync(path.join(distRoot, rel.replace(/\//g, path.sep)))) {
        missing += 1;
        if (missing <= 5) console.log(`    ! 缺图 ${rel}`);
      }
    }
  }
  ok(`D 发布目录里图片齐全（核对 ${checked} 张）`, missing === 0, `缺 ${missing} 张`);
}

/* ── 汇总 ───────────────────────────────────────────────────────── */
console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  console.log('\n失败项：');
  for (const f of failures) console.log('  · ' + f);
}
process.exit(fail ? 1 : 0);
