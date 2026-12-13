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

const fakePointsQuestion = {
  no: 'X1',
  mark: 3,
  parts: [
    {
      no: 'X1(a)',
      totalMark: 3,
      pointSum: 3,
      points: [
        { code: 'M1', mark: 1, guidance: 'g1', answer: 'a1' },
        { code: 'A1', mark: 2, guidance: 'g2', answer: 'a2' }
      ]
    }
  ]
};
const plan = impl.planSubjectivePoints(fakePointsQuestion);
ok('B5 给分点合计 == 官方分值 ⇒ 可自评', plan.usable === true, plan.reason);
ok('B5 可自评时给分点条目数 = 2', plan.items.length === 2);
const g = impl.gradeSubjectivePoints(fakePointsQuestion, [plan.items[0].key]);
ok('B5 勾 1 个给分点 = 1 分', g.awarded === 1 && g.max === 3, JSON.stringify(g));

const badQuestion = {
  no: 'X2',
  mark: 5,
  parts: [
    {
      no: 'X2(a)',
      totalMark: 5,
      pointSum: 3,
      points: [
        { code: 'M1', mark: 1, guidance: '', answer: '' },
        { code: 'A1', mark: 2, guidance: '', answer: '' }
      ]
    }
  ]
};
const badPlan = impl.planSubjectivePoints(badQuestion);
ok('B5 给分点合计 ≠ 官方分值 ⇒ 不可自评', badPlan.usable === false);
ok('B5 不可自评时给出原因', typeof badPlan.reason === 'string' && badPlan.reason.length > 0);
const badGrade = impl.gradeSubjectivePoints(badQuestion, ['p0']);
ok('B5 不可自评时不产生分数', badGrade.awarded === 0, JSON.stringify(badGrade));

ok('B5 手工分：空 = 0 分（未作答，不是错）', impl.scoreManual({ mark: 5 }, '').awarded === 0);
ok('B5 手工分：合法值原样计入', impl.scoreManual({ mark: 5 }, 3).awarded === 3);
ok('B5 手工分：越界 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 6).ok === false);
ok('B5 手工分：负数 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, -1).ok === false);
ok('B5 手工分：小数 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 2.5).ok === false);
ok('B5 手工分：非数字 ⇒ 拒绝', impl.scoreManual({ mark: 5 }, 'abc').ok === false);

const mixedPaper = {
  key: 'TEST',
  mode: 'manual',
  maxMark: 8,
  questions: [
    { no: 'A', mark: 3 },
    { no: 'B', mark: 5 }
  ]
};
const mixed = impl.sumSubjective(mixedPaper, { A: '2', B: '99' });
ok('B5 越界的题不计入总分', mixed.awarded === 2, JSON.stringify(mixed));
ok('B5 越界的题不计入满分（它不是 0 分，是没有结论）', mixed.max === 3, JSON.stringify(mixed));
ok('B5 越界的题在明细里被标成不可自评', mixed.rows[1]?.usable === false && mixed.rows[1].reason.length > 0);

const ptsPaper = {
  key: 'TEST2',
  mode: 'points',
  maxMark: 5,
  questions: [fakePointsQuestion, badQuestion]
};
const ptsSum = impl.sumSubjective(ptsPaper, { X1: [plan.items[0].key] });
ok('B5 不可自评的题不混进总分', ptsSum.awarded === 1, JSON.stringify(ptsSum));
ok('B5 不可自评的题不混进满分', ptsSum.max === 3, JSON.stringify(ptsSum));

ok(
  'B5 直链 → key（9709_s24_qp_11）',
  impl.subjectiveKeyFromUrl('https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s24_qp_11.pdf') === '9709_s24_qp_11'
);
ok('B5 非真题直链 → 空 key', impl.subjectiveKeyFromUrl('https://example.com/a.pdf') === '');

/* ── C. 真实数据一致性 ───────────────────────────────────────────── */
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

const mathPaper = papers.find((p) => p.mode === 'points');
const engPaper = papers.find((p) => p.mode === 'manual');
ok('C 数学卷在（mode=points）', !!mathPaper);
ok('C 英语卷在（mode=manual）', !!engPaper);

if (mathPaper) {
  const total = mathPaper.questions.reduce((s, q) => s + (q.mark || 0), 0);
  ok('C 数学：各题分值合计 == maxMark', total === mathPaper.maxMark, `${total} vs ${mathPaper.maxMark}`);
  ok('C 数学：maxMark == 75（官方 Maximum Mark）', mathPaper.maxMark === 75, String(mathPaper.maxMark));
  let badPart = 0;
  let badPoint = 0;
  let missingImg = 0;
  for (const q of mathPaper.questions) {
    if (!q.image || !Array.isArray(q.msImages) || !q.msImages.length) missingImg += 1;
    if (q.pointSum !== q.mark) badPart += 1;
    for (const part of q.parts || []) {
      const sum = (part.points || []).reduce((s, p) => s + (Number(p.mark) || 0), 0);
      if (sum !== part.totalMark) badPoint += 1;
    }
  }
  ok('C 数学：每题 pointSum == mark', badPart === 0, `${badPart} 题对不上`);
  ok('C 数学：每个小问的给分点合计 == 官方印刷总分', badPoint === 0, `${badPoint} 个小问对不上`);
  ok('C 数学：每题都有题面图与评分标准图', missingImg === 0, `${missingImg} 题缺图`);
  const badCode = mathPaper.questions.some((q) =>
    (q.parts || []).some((part) =>
      (part.points || []).some((p) => !p.code || !Number.isFinite(p.mark) || p.mark < 0)
    )
  );
  ok('C 数学：给分点的 code/mark 都合法', !badCode);
  const partCount = mathPaper.questions.reduce((s, q) => s + (q.parts || []).length, 0);
  ok('C 数学：小问数 = 23（官方 ms 的小问数）', partCount === 23, String(partCount));
}

if (engPaper) {
  const total = engPaper.questions.reduce((s, q) => s + (q.mark || 0), 0);
  ok('C 英语：各小题分值合计 == maxMark', total === engPaper.maxMark, `${total} vs ${engPaper.maxMark}`);
  ok('C 英语：maxMark == 80（官方 Maximum Mark）', engPaper.maxMark === 80, String(engPaper.maxMark));
  ok('C 英语：小题数 = 18', engPaper.questions.length === 18, String(engPaper.questions.length));
  const badMark = engPaper.questions.filter((q) => q.qpMark != null && q.qpMark !== q.mark);
  ok('C 英语：题面标称分值 == ms 分值（逐题）', badMark.length === 0, badMark.map((q) => q.no).join(','));
  const noCriteria = engPaper.questions.filter((q) => !q.criteria && !(q.bands || []).length);
  ok('C 英语：每道小题都有官方给分说明或等级档位', noCriteria.length === 0, noCriteria.map((q) => q.no).join(','));
  const noText = engPaper.questions.filter((q) => !q.text || !q.text.trim());
  ok('C 英语：每道小题都有题干文本', noText.length === 0, noText.map((q) => q.no).join(','));
  ok('C 英语：阅读文本（insert）页已登记', !!(engPaper.reading && engPaper.reading.pages.length >= 1));
}

/* ── C2. 结构题卷（partLevel）：题面按大题挂图、逐小问给分 ──────────
 *
 * 为什么单独守：这类卷的小问级文本层抽不准（题号与题干同行、页脚页码混入），
 * 所以题面只能按**大题**渲染区域图。三条不变量：
 *   ① 小问分值合计 == 官方 maxMark（少一分就是抽取漏了）
 *   ② 每个小问都挂着它**所属大题**的图（不许空图、不许挂别题的图）
 *   ③ 图数量 == 大题数（**不是**小问数 —— 41 个小问答一份卷只该有 7 张图）
 */
const partPapers = papers.filter((p) => p.partLevel);
if (partPapers.length) {
  section(`C2. 结构题卷（partLevel × ${partPapers.length}）`);

  const badSum = [];
  const badMark = [];
  const badImg = [];
  const badCount = [];
  for (const p of partPapers) {
    const qs = p.questions || [];
    const sum = qs.reduce((s, q) => s + (Number(q.mark) || 0), 0);
    if (sum !== p.maxMark) badSum.push(`${p.key}: ${sum}≠${p.maxMark}`);
    const zero = qs.filter((q) => !Number.isFinite(Number(q.mark)) || Number(q.mark) <= 0);
    if (zero.length) badMark.push(`${p.key}: ${zero.slice(0, 3).map((q) => q.no).join(',')}`);

    /* 每个小问必须有图，且图必须是**它所属大题**的那一张 */
    const wrong = [];
    for (const q of qs) {
      const big = String(q.question || q.no).trim();
      if (!q.image) { wrong.push(`${q.no}=无图`); continue; }
      if (!q.image.endsWith(`q-${big}.png`)) wrong.push(`${q.no}→${q.image}`);
    }
    if (wrong.length) badImg.push(`${p.key}: ${wrong.slice(0, 3).join(' ')}`);

    /* 去重后的图数必须等于大题数 */
    const bigs = new Set(qs.map((q) => String(q.question || q.no).trim()));
    const imgs = new Set(qs.map((q) => q.image).filter(Boolean));
    if (imgs.size !== bigs.size) badCount.push(`${p.key}: 图 ${imgs.size} ≠ 大题 ${bigs.size}`);
  }

  ok('C2 每份结构题卷：小问分值合计 == 官方 maxMark', badSum.length === 0, badSum.join('; '));
  ok('C2 每份结构题卷：每个小问都有正的官方分值', badMark.length === 0, badMark.join('; '));
  ok('C2 每个小问都挂着所属大题的题面图', badImg.length === 0, badImg.join('; '));
  ok('C2 图数量 == 大题数（没有按小问重复渲图）', badCount.length === 0, badCount.join('; '));
}

/* ── D. 产物核对（--dist） ───────────────────────────────────────── */
if (DIST) {
  section(`D. 产物核对（--dist ${DIST}）`);
  const distRoot = path.resolve(ROOT, DIST);
  let missing = 0;
  let checked = 0;
  for (const p of papers) {
    const imgs = [];
    for (const q of p.questions || []) {
      if (q.image) imgs.push(q.image);
      for (const m of q.msImages || []) imgs.push(m.image);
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
