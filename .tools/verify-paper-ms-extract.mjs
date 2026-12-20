#!/usr/bin/env node
/**
 * verify-paper-ms-extract.mjs —— 「已自托管 ms ⇒ 官方给分点」这条链路的门禁。
 *
 * ## 守什么
 *
 * 「站内可答题」的产品承诺由这条链路兑现：
 *   已自托管的 ms 原件 → 抽官方给分点 → 与官方封面总分对账 → 进可答题集合。
 *
 * 它的失败症状极安静：
 *   · 版式分派失效 ⇒ 本该可答题的卷被判成「抽不出」（覆盖率悄悄掉）；
 *   · 对账失效 ⇒ 分值对不上的卷也进了可答题集合（界面按错的总分给分）；
 *   · 计数与明细脱节 ⇒ 报告里的「可答题 N 份」与实际对不上。
 *
 * ## 判定逻辑只有一份（AGENTS.md 规则 18）
 *
 * · `extractLineMarkPoints()` / `checkPaperTotal()`：`.tools/lib/ms-line-marks.mjs`（共享纯函数）；
 * · 产物：`src/data/paperBulkMarkPoints.json` + `src/data/paperBulkMarkPointsGaps.json`
 *   （由 `.tools/extract-ms-mark-points-bulk.mjs` 派生，**数字不许手写**）。
 *
 * ## 用法
 *
 *   node .tools/verify-paper-ms-extract.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const OUT = path.join(ROOT, 'src', 'data', 'paperBulkMarkPoints.json');
const GAPS = path.join(ROOT, 'src', 'data', 'paperBulkMarkPointsGaps.json');

const {
  extractLineMarkPoints,
  checkPaperTotal,
  checkQuestionTotals,
  totalGranularity,
  summarizeExtraction,
  gapsMatchPapers,
  collectRegisteredMsKeys,
  LEGACY_HEADER_SPEC: LEGACY_LM_SPEC
} = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-line-marks.mjs')).href
);
const {
  extractMarkPoints,
  summarizeParts,
  alternativesMatchTotal,
  parseMarksColumn,
  isAlternativeHeading,
  LEGACY_HEADER_SPEC: LEGACY_MP_SPEC
} = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-mark-points.mjs')).href
);
const { detectMcqKeyLayout, extractMcqKeyAnswers, checkMcqKeyTotal } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-mcq-key.mjs')).href
);
const { resolveMsFile } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-file-roots.mjs')).href
);
const { selectExtraction, candidateReason } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-extract-select.mjs')).href
);
/* 2026-12-18：给分点**明细**的落盘形态（站内逐点自评要用） */
const { toPointsDetail, pickMarkBranch, pointTextOf, MAX_POINT_TEXT } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-points-detail.mjs')).href
);
const {
  detectOldLayout,
  extractOldStyleMarkPoints,
  checkOldPaperTotal,
  declaredTotalOf: declaredTotalOfOldStyle,
  mergePartTokens,
  splitPartTokens,
  splitPartTokensInColumn,
  glueParenWords,
  PAREN_CODE,
  commaBareMarks,
  tieredPoints,
  LEGACY_HEADER_SPEC: LEGACY_OLD_SPEC
} = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-old-style.mjs')).href);
/* 2026-12-18：行内方括号分值版式（2015 旧卷 `… ; [1]`） */
const { parseBracketInline, acceptPartChange, bracketMarksOf } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-bracket-inline.mjs')).href
);
/* 2026-12-19：共享表头层（列头别名 + 「整行都是列标签」判据） */
const { detectHeaderRepeated, detectHeaderStrict, isHeaderRow, headerWordsOf, headerFingerprint } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-header.mjs')).href
);
/* 2026-12-19：候选计划（legacy 旧判据优先、shared 共享表头层作新增候选 ⇒ 零回归） */
const { candidatePlan, firstIndexOf, STAGES, stageRange, stageOrderOk } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-header-plan.mjs')).href
);
/* 2026-12-19：候选构造（抽取器与门禁共用同一份实现） */
/* 2026-12-19：官方总分行版式（大题级 `Total: N` + 小问级官方总分双载体） */
const {
  extractOfficialTotals,
  checkOfficialTotals,
  officialTotalOfRow,
  bracketMarksOf: officialBracketMarksOf,
  numberInWord: officialNumberInWord,
  majorOf: officialMajorOf
} = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-official-totals.mjs')).href
);
const { collectCandidates, buildCandidate } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-candidates.mjs')).href
);
/* 2026-12-19：判据 Y —— Part 明写满分形态（`Part (a) – … (maximum 15 marks)`） */
const { extractPartTitles, checkPartTitleTotals } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-part-titles.mjs')).href
);
/* 2026-12-19：判据 Z —— Band 档表 + 官方每题满分明写（`Each piece of writing is marked out of 25 marks`） */
const { extractBandPerQuestion, checkBandPerQuestion } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-band-per-question.mjs')).href
);
/* 2026-12-20：判据 W —— 官方题级总分（`[Total: N]`） */
const { extractOfficialTotalRows, checkOfficialTotalRows } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-official-total-rows.mjs')).href
);
/* 2026-12-20：判据 V —— 行内方括号分值（v2 修正版：字母重置罗马段 / 多字母噪声 / 容器小问 / [Total: N] 不是小问分值） */
const { mergePartTokensV2, parseBracketInlineV2, checkBracketInlineV2 } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-bracket-inline-v2.mjs')).href
);
/* 2026-12-20：判据 O —— 行内方括号分值（v3 归属修正：行首裸数字必须跟括号） */
const { parseBracketInlineV3, checkBracketInlineV3 } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-bracket-inline-v3.mjs')).href
);
/* 2026-12-20：判据 U —— 官方 qp 交叉核对：选答组（二选一） */
const { parseQpChoice, checkQpChoice } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-qp-choice.mjs')).href
);
/* 2026-12-20：判据 T —— 官方 qp 交叉核对（按**大题号**归并的选答组二选一） */
const { majorOfNo, groupTotalsByMajor, checkQpChoiceMajor } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-qp-choice-major.mjs')).href
);
/* 2026-12-19：判据 X —— 等级档形态 + Marks 列裸数字 + 噪声精确化 */
const { isBandMarkToken, noiseRules } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-line-marks.mjs')).href
);
const {
  extractLevelBands,
  checkLevelBandTotals,
  questionLabelOf,
  bandUpper,
  bandLower
} = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-level-bands.mjs')).href);
/* 2026-12-20：判据 Q —— 老写作卷的 Band 档表（`Band N x–y`，无 `Marking criteria for` 块标题） */
const { extractBandOld, checkBandOldTotal } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-band-old.mjs')).href
);

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));

let pass = 0;
let fail = 0;
const failures = [];
function check(label, ok, detail) {
  if (ok) {
    pass += 1;
    console.log(`PASS ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    fail += 1;
    failures.push(label);
    console.log(`FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

/* ── A 组：构造输入断言共享纯函数的行为（与本机有没有语料无关） ──── */

/** 造一行：{ text, words:[{text,x0,x1}] }（x1 显式给了就照用 —— 列边界全靠它算）。 */
function line(spec) {
  const words = spec.words.map((w, i) => {
    const x0 = w.x0 !== undefined ? w.x0 : 60 + i * 40;
    const x1 = w.x1 !== undefined ? w.x1 : x0 + Math.max(6, w.text.length * 5);
    return { text: w.text, x0, x1 };
  });
  return { text: spec.text || words.map((w) => w.text).join(' '), words, page: spec.page || 1, top: 0, bottom: 0 };
}

/** 标准「每行分值」版式的表头 + 三行。 */
function lineMarkFixture() {
  return [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1(a)(i) carbon dioxide ; 1', words: [
      { text: '1(a)(i)', x0: 78, x1: 107 },
      { text: 'carbon', x0: 128, x1: 161 },
      { text: 'dioxide', x0: 164, x1: 199 },
      { text: ';', x0: 202, x1: 206 },
      { text: '1', x0: 462, x1: 468 }
    ] }),
    line({ text: '1(b) respiration ; 2', words: [
      { text: '1(b)', x0: 83, x1: 102 },
      { text: 'respiration', x0: 128, x1: 179 },
      { text: ';', x0: 182, x1: 186 },
      { text: '2', x0: 462, x1: 468 }
    ] }),
    line({ text: '2 photosynthesis ; 3', words: [
      { text: '2', x0: 83, x1: 90 },
      { text: 'photosynthesis', x0: 128, x1: 200 },
      { text: ';', x0: 202, x1: 206 },
      { text: '3', x0: 462, x1: 468 }
    ] })
  ];
}

{
  const r = extractLineMarkPoints(lineMarkFixture());
  const nos = r.parts.map((p) => p.no);
  const totals = r.parts.map((p) => p.totalMark);
  check(
    'A1 「每行分值」版式：按小问归属，且小问总分 = 该小问各行分值之和',
    nos.join(',') === '1(a)(i),1(b),2' && totals.join(',') === '1,2,3',
    `小问=${nos.join(',')} 总分=${totals.join(',')}`
  );
}
{
  /* 独占一行的裸数字（没有答案文字）**也算给分点**（answer 为空）：
   * 实测 9701/9702 化学/物理里 `1(a)(i) 1` 这种行，答案文字在后续行，
   * 把裸数字当「小问总分」会让该小问 0 个给分点（空点）⇒ 整卷对不上。 */
  const ls = lineMarkFixture();
  ls.splice(3, 0, line({ text: '1(b) 2', words: [
    { text: '1(b)', x0: 83, x1: 102 },
    { text: '2', x0: 462, x1: 468 }
  ] }));
  const r = extractLineMarkPoints(ls);
  const p1b = r.parts.find((p) => p.no === '1(b)');
  check(
    'A2 独占一行的裸数字也记为给分点（answer 为空），小问总分仍等于各行分值之和',
    !!p1b &&
      p1b.points.length === 2 &&
      p1b.totalMark === 4 &&
      p1b.points[1].answer === '' &&
      p1b.points[1].mark === 2,
    JSON.stringify({ points: p1b && p1b.points.length, total: p1b && p1b.totalMark })
  );
}
{
  const r = extractLineMarkPoints([line({ text: '没有任何表头的一行', words: [{ text: 'x', x0: 10, x1: 20 }] })]);
  check(
    'A3 没有表头 ⇒ 判红且不产出小问（不许瞎猜）',
    r.parts.length === 0 && r.problems.length > 0,
    JSON.stringify(r.problems[0] || '')
  );
}
{
  const r = extractLineMarkPoints(lineMarkFixture());
  const c = checkPaperTotal(r.parts, 6);
  const bad = checkPaperTotal(r.parts, 80);
  check(
    'A4 卷级对账：之和等于封面总分才算通过，对不上必须写出差多少',
    c.ok === true && c.sum === 6 && bad.ok === false && /80/.test(bad.problems.join()),
    `对=${c.problems.join('；')} 不对=${bad.problems.join('；')}`
  );
}
{
  /* 有分值但没有小问号（出现在任何小问之前）⇒ 必须报出来（版式切列失效） */
  const ls = lineMarkFixture();
  ls.splice(1, 0, line({ text: '无题号的分值行 5', words: [
    { text: '无题号的分值行', x0: 128, x1: 220 },
    { text: '5', x0: 462, x1: 468 }
  ] }));
  const r = extractLineMarkPoints(ls);
  check(
    'A5 分值行找不到所属小问 ⇒ 报出来',
    r.problems.some((p) => p.includes('所属小问')),
    JSON.stringify(r.problems.slice(0, 2))
  );
}
{
  /* 缺口台账核对必须**自己就有判别力**：
   * 真实数据此刻台账与失败明细恰好一致 ⇒ 只靠 B6 的话判据永远通过（变异打不红）。 */
  const papers = [
    { key: 'a', ok: true },
    { key: 'b', ok: false, reason: 'no-points-in-source' },
    { key: 'c', ok: false, reason: 'paper-total-mismatch' }
  ];
  const missingOne = gapsMatchPapers(papers, [{ key: 'b' }]);
  const extraOne = gapsMatchPapers(papers, [
    { key: 'b' },
    { key: 'c' },
    { key: 'a' }
  ]);
  check(
    'A6 漏登的失败份必须被报出来（不许静默丢弃）',
    missingOne.ok === false && missingOne.missing.join(',') === 'c',
    JSON.stringify(missingOne)
  );
  check(
    'A7 台账里「其实可答题」的条目必须被报出来',
    extraOne.ok === false && extraOne.extra.join(',') === 'a',
    JSON.stringify(extraOne)
  );
}
{
  /* 已登记 ms 的收集必须**自己就有判别力**：
   * 覆盖率判定（B8）在抓取未跑完时是 SKIP ⇒ 只靠 B8 的话判据此刻永远通过（变异打不红）。 */
  const keys = collectRegisteredMsKeys([
    {
      items: [
        { key: '0610_s24_qp_11', role: 'qp' },
        { key: '0610_s24_ms_12', role: 'ms' },
        { key: '0500_s24_ms_11', role: 'ms' }
      ]
    }
  ]);
  check(
    'A8 已登记 ms 的收集只收 ms（不收 qp）且一条不漏',
    keys.size === 2 && keys.has('0610_s24_ms_12') && keys.has('0500_s24_ms_11') && !keys.has('0610_s24_qp_11'),
    [...keys].join(',')
  );
}
{
  /* 罗马数字小问号（`3(i)` / `3(ii)` / `4(iii)`）必须被当成**独立小问**。
   * 2018 年数学卷就是这个写法（实测 9709/22 m18）：
   * 若 `3(ii)` 不被识别成新小问 ⇒ 它整段并入 `3(i)` ⇒ 总分裸数字变成「第二个总分」
   * ⇒ 总分对不上 ⇒ 整卷被误判不可答题。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 268, x1: 304 },
    { text: 'Marks', x0: 466, x1: 497 },
    { text: 'Guidance', x0: 625, x1: 670 }
  ] });
  const roman = [
    hdr,
    line({ text: '3(i) Use y-values B1', words: [
      { text: '3(i)', x0: 76, x1: 92 },
      { text: 'Use', x0: 122, x1: 139 },
      { text: 'y-values', x0: 141, x1: 178 },
      { text: 'B1', x0: 488, x1: 501 }
    ] }),
    line({ text: '3', words: [{ text: '3', x0: 495, x1: 501 }] }),
    line({ text: '3(ii) Recognise integrand B1', words: [
      { text: '3(ii)', x0: 75, x1: 94 },
      { text: 'Recognise', x0: 122, x1: 167 },
      { text: 'integrand', x0: 170, x1: 212 },
      { text: 'B1', x0: 488, x1: 501 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 495, x1: 501 }] })
  ];
  const r = extractMarkPoints(roman);
  check(
    'A9 罗马数字小问号（3(i)/3(ii)）必须被识别为独立小问',
    r.parts.map((p) => p.no).join(',') === '3(i),3(ii)' &&
      r.parts.map((p) => p.totalMark).join(',') === '3,2' &&
      r.problems.length === 0,
    `小问=${r.parts.map((p) => p.no).join(',')} 总分=${r.parts.map((p) => p.totalMark).join(',')} 问题=${r.problems.length}`
  );
}
{
  /* 每行分值版式（line-marks）同样要认多字母/多段小问号 */
  const ls = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '2(ii) respiration ; 1', words: [
      { text: '2(ii)', x0: 78, x1: 100 },
      { text: 'respiration', x0: 128, x1: 179 },
      { text: ';', x0: 182, x1: 186 },
      { text: '1', x0: 462, x1: 468 }
    ] }),
    line({ text: '2(iii) photosynthesis ; 2', words: [
      { text: '2(iii)', x0: 78, x1: 105 },
      { text: 'photosynthesis', x0: 128, x1: 200 },
      { text: ';', x0: 202, x1: 206 },
      { text: '2', x0: 462, x1: 468 }
    ] })
  ];
  const r = extractLineMarkPoints(ls);
  check(
    'A10 每行分值版式也认多字母小问号（2(ii)/2(iii)）',
    r.parts.map((p) => p.no).join(',') === '2(ii),2(iii)' &&
      r.parts.map((p) => p.totalMark).join(',') === '1,2',
    `小问=${r.parts.map((p) => p.no).join(',')} 总分=${r.parts.map((p) => p.totalMark).join(',')}`
  );
}

{
  /* 连写给分码（`M1A1`、`A1A1ft`）必须拆成多个码。
   * 实测 9709/12 m19：Marks 列里一个词就是两个码（值 2 分）——
   * 旧实现整词不匹配 ⇒ 丢掉 ⇒ 给分点合计少于官方小问总分 ⇒ 整卷被判不可答题。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '2 y = kx3 − x2 M1A1 Attempt integration', words: [
      { text: '2', x0: 82, x1: 87 },
      { text: 'y', x0: 124, x1: 129 },
      { text: 'M1A1', x0: 500, x1: 529 },
      { text: 'Attempt', x0: 540, x1: 576 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 523, x1: 529 }] }),
    line({ text: '7(a) θ = 54.7º A1A1ft Ft for other solution', words: [
      { text: '7(a)', x0: 76, x1: 93 },
      { text: 'θ', x0: 130, x1: 136 },
      { text: 'A1A1ft', x0: 495, x1: 529 },
      { text: 'Ft', x0: 540, x1: 549 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 523, x1: 529 }] })
  ];
  const r = extractMarkPoints(ls);
  const p1 = r.parts.find((p) => p.no === '2');
  const p2 = r.parts.find((p) => p.no === '7(a)');
  const codesOf = (p) => (p ? p.points.map((x) => x.code).join(',') : '');
  const ftOf = (p) => (p ? p.points.some((x) => x.ft) : false);
  check(
    'A11 连写给分码（M1A1 / A1A1ft）必须拆成多个码且 ft 大小写不敏感',
    codesOf(p1) === 'M1,A1' && codesOf(p2) === 'A1,A1' && ftOf(p2) === true,
    `part2=${codesOf(p1)} part7a=${codesOf(p2)} ft=${ftOf(p2)}`
  );
}

{
  /* 「Alternative method」出现在 **Guidance 列** 时**不是**分支标题（实测 9709/12 m19 10(ii)）：
   * 同一行主解法自己的 A1 码就在 Marks 列 ⇒ 按整行判会把这一行整行跳过、丢分。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '10(ii) dy/dx B1', words: [
      { text: '10(ii)', x0: 72, x1: 97 },
      { text: 'dy/dx', x0: 122, x1: 145 },
      { text: 'B1', x0: 516, x1: 529 }
    ] }),
    line({ text: '(4, 8) A1 Alternative method without calculus:', words: [
      { text: '(4,', x0: 122, x1: 134 },
      { text: '8)', x0: 136, x1: 146 },
      { text: 'A1', x0: 516, x1: 529 },
      { text: 'Alternative', x0: 540, x1: 589 },
      { text: 'method', x0: 592, x1: 625 },
      { text: 'without', x0: 628, x1: 661 },
      { text: 'calculus:', x0: 664, x1: 703 }
    ] }),
    line({ text: '3', words: [{ text: '3', x0: 523, x1: 529 }] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts[0];
  check(
    'A12 Guidance 列的「Alternative method」注释不丢主解法的分（A1 仍计入）',
    !!p && p.points.map((x) => x.code).join(',') === 'B1,A1' && p.totalMark === 3,
    `codes=${p ? p.points.map((x) => x.code).join(',') : ''} total=${p ? p.totalMark : ''}`
  );
}
{
  /* 反面：标题出现在 **Answer 列** 时才是真正的分支标题 ⇒ 之后那一支的码不计入总分。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '1(a) xxx B1', words: [
      { text: '1(a)', x0: 82, x1: 95 },
      { text: 'xxx', x0: 122, x1: 140 },
      { text: 'B1', x0: 516, x1: 529 }
    ] }),
    line({ text: 'Alternative method for Question 1(a)', words: [
      { text: 'Alternative', x0: 122, x1: 170 },
      { text: 'method', x0: 173, x1: 205 },
      { text: 'for', x0: 208, x1: 222 },
      { text: 'Question', x0: 225, x1: 265 },
      { text: '1(a)', x0: 268, x1: 280 }
    ] }),
    line({ text: 'yyy A1', words: [
      { text: 'yyy', x0: 122, x1: 140 },
      { text: 'A1', x0: 516, x1: 529 }
    ] }),
    line({ text: '1', words: [{ text: '1', x0: 523, x1: 529 }] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '1(a)');
  check(
    'A13 Answer 列的「Alternative method」标题后才不计分（分支码不进总分）',
    !!p && p.points.map((x) => x.code).join(',') === 'B1' && p.totalMark === 1,
    `codes=${p ? p.points.map((x) => x.code).join(',') : ''} total=${p ? p.totalMark : ''}`
  );
}

{
  /* 多套可选解法（EITHER / OR / OR1 / OR2）：每支各自等于官方总分 ⇒ 算对得上。
   * 直加会是官方分值的 2–3 倍（实测 9709/42 m18 第 2 小问 12/4）。 */
  const pts = [
    { code: 'M1', mark: 1, answer: 'EITHER: xxx' },
    { code: 'A1', mark: 1, answer: 'yyy' },
    { code: 'M1', mark: 1, answer: 'OR1: zzz' },
    { code: 'A1', mark: 1, answer: 'www' },
    { code: 'M1', mark: 1, answer: 'OR2: uuu' },
    { code: 'A1', mark: 1, answer: 'vvv' }
  ];
  const s = summarizeParts([{ no: '2', totalMark: 2, points: pts }])[0];
  check(
    'A14 EITHER/OR1/OR2 三支各自满分 ⇒ 判对得上（直加 6 分 ≠ 总分 2）',
    s.match === false && s.alternatives === true && alternativesMatchTotal(pts, 2) === true,
    JSON.stringify({ sum: s.sum, alternatives: s.alternatives })
  );
}
{
  /* 行尾 OR（`… V = 7.21 m s–1 OR`）⇒ 下一个点开新支 */
  const pts = [
    { code: 'M1', mark: 1, answer: 'tanθ = 1.5' },
    { code: 'A1', mark: 1, answer: 'θ = 56.3° OR' },
    { code: 'M1', mark: 1, answer: 'another way' },
    { code: 'A1', mark: 1, answer: 'result' }
  ];
  const s = summarizeParts([{ no: '3(ii)', totalMark: 2, points: pts }])[0];
  check(
    'A15 行尾 OR 也切分支（各支 2 分 ⇒ 对得上）',
    s.alternatives === true,
    JSON.stringify({ sum: s.sum, alternatives: s.alternatives })
  );
}
{
  /* 反面：只有一支或各支分不对 ⇒ 不许判对得上（不能拿这个当兜底） */
  const only = [
    { code: 'M1', mark: 1, answer: 'no markers here' },
    { code: 'A1', mark: 1, answer: 'also none' }
  ];
  const mismatch = [
    { code: 'M1', mark: 1, answer: 'EITHER: xxx' },
    { code: 'A1', mark: 1, answer: 'yyy' },
    { code: 'M1', mark: 1, answer: 'OR: zzz' }
  ];
  check(
    'A16 没有分支或某支分值对不上 ⇒ 不许判 alternatives',
    alternativesMatchTotal(only, 2) === false && alternativesMatchTotal(mismatch, 2) === false,
    JSON.stringify([alternativesMatchTotal(only, 2), alternativesMatchTotal(mismatch, 2)])
  );
}

{
  /* Method 2 / Method 3 也切分支（实测 9709/62 m19 1(ii)、4(ii)，每支 3 分） */
  const pts = [
    { mark: 1, answer: 'a' },
    { mark: 1, answer: 'b' },
    { mark: 1, answer: '17 = 0.362, 47 Method 2' },
    { mark: 1, answer: 'd' },
    { mark: 1, answer: 'e' },
    { mark: 1, answer: 'f' }
  ];
  const s = summarizeParts([{ no: '1(ii)', totalMark: 3, points: pts }])[0];
  check(
    'A17 Method N 也切分支（两支各 3 分 ⇒ 对得上）',
    s.alternatives === true && s.match === false,
    JSON.stringify({ sum: s.sum, alternatives: s.alternatives })
  );
}

{
  /* 独立一行的 `Method 3`（题号行上，实测 9709/62 m19 7(iii) 行 301）
   * ⇒ 下一个给分点要带「分支起点」标记（那句话不在给分点文本里）。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '7(iii) x y M1', words: [
      { text: '7(iii)', x0: 76, x1: 93 },
      { text: 'x', x0: 122, x1: 130 },
      { text: 'y', x0: 132, x1: 140 },
      { text: 'M1', x0: 516, x1: 529 }
    ] }),
    line({ text: '7(iii) Method 3', words: [
      { text: '7(iii)', x0: 76, x1: 93 },
      { text: 'Method', x0: 122, x1: 160 },
      { text: '3', x0: 162, x1: 170 }
    ] }),
    line({ text: 'z w A1', words: [
      { text: 'z', x0: 122, x1: 130 },
      { text: 'w', x0: 132, x1: 140 },
      { text: 'A1', x0: 516, x1: 529 }
    ] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '7(iii)');
  check(
    'A18 独立一行的 Method 3 ⇒ 下一个给分点带分支起点标记',
    !!p &&
      p.points.length === 2 &&
      p.points[0].branchStart === false &&
      p.points[1].branchStart === true,
    JSON.stringify(p ? p.points.map((x) => x.branchStart) : null)
  );
}
{
  /* branchStart 标记也要被分支切分认到（各支 1 分 ⇒ 对得上） */
  const pts = [
    { mark: 1, answer: 'a' },
    { mark: 1, answer: 'b', branchStart: true }
  ];
  check(
    'A19 branchStart 标记被分支切分识别',
    alternativesMatchTotal(pts, 1) === true,
    JSON.stringify(alternativesMatchTotal(pts, 1))
  );
}

{
  /* 单个小写 f 的 follow-through 后缀（官方主流写法 `A1f`，实测 9709/72 m19 第 3 小问）。
   * ⚠ 旧正则要求 f 后面还有 t（`([Ff][Tt])?`）⇒ `A1f` 整词匹配失败
   *   ⇒ 该行 Marks 列被丢 ⇒ 整行并进上一条答案文本 ⇒ **每份卷恰好少 1 分**
   *   ⇒ part-total-mismatch 的大头（实测第 3 小问 5≠6）。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '3 H : λ = 32 B1', words: [
      { text: '3', x0: 76, x1: 93 },
      { text: 'H', x0: 122, x1: 130 },
      { text: ':', x0: 131, x1: 134 },
      { text: 'λ', x0: 135, x1: 142 },
      { text: '=', x0: 143, x1: 150 },
      { text: '32', x0: 151, x1: 165 },
      { text: 'B1', x0: 516, x1: 529 }
    ] }),
    line({ text: 'No evidence that fewer accidents at B than at A A1f No contradictions', words: [
      { text: 'No', x0: 122, x1: 135 },
      { text: 'evidence', x0: 136, x1: 180 },
      { text: 'that', x0: 181, x1: 200 },
      { text: 'fewer', x0: 201, x1: 225 },
      { text: 'accidents', x0: 226, x1: 270 },
      { text: 'at', x0: 271, x1: 280 },
      { text: 'B', x0: 281, x1: 290 },
      { text: 'than', x0: 291, x1: 310 },
      { text: 'at', x0: 311, x1: 320 },
      { text: 'A', x0: 321, x1: 330 },
      { text: 'A1f', x0: 516, x1: 530 },
      { text: 'No', x0: 639, x1: 652 },
      { text: 'contradictions', x0: 653, x1: 720 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 495, x1: 502 }] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '3');
  const s = summarizeParts(p ? [p] : [])[0];
  check(
    'A20 Marks 列的单个小写 f 后缀（A1f）必须认成给分点',
    !!p &&
      p.points.length === 2 &&
      p.points[1].code === 'A1' &&
      p.points[1].ft === true &&
      p.totalMark === 2 &&
      s.match === true,
    JSON.stringify(p ? { points: p.points.map((x) => `${x.code}${x.ft ? '(ft)' : ''}`), total: p.totalMark, sum: s.sum } : null)
  );
}

{
  /* 连写给分码里的**单个 f**（`A1fM1`）也要拆成两个码（CODE_ATOM 路径）。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 63, x1: 105 },
    { text: 'Answer', x0: 282, x1: 318 },
    { text: 'Marks', x0: 494, x1: 525 },
    { text: 'Guidance', x0: 639, x1: 685 }
  ] });
  const ls = [
    hdr,
    line({ text: '1(a) x y A1fM1', words: [
      { text: '1(a)', x0: 76, x1: 96 },
      { text: 'x', x0: 122, x1: 130 },
      { text: 'y', x0: 132, x1: 140 },
      { text: 'A1fM1', x0: 495, x1: 529 }
    ] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '1(a)');
  check(
    'A21 连写给分码里的单个小写 f（A1fM1）也要拆成多个码',
    !!p &&
      p.points.length === 2 &&
      p.points[0].code === 'A1' &&
      p.points[0].ft === true &&
      p.points[1].code === 'M1',
    JSON.stringify(p ? p.points.map((x) => `${x.code}${x.ft ? '(ft)' : ''}`) : null)
  );
}

{
  /* 多根定位：官方原件在已发布目录、批量副本在暂存目录
   * ⇒ 只查一个根会把**在盘上的**文件误报成 `not-on-disk`（实测 13 条假缺口）。 */
  const roots = ['D:\\a', 'D:\\b'];
  const rel = 'papers/9709_m19_ms_72/ms.pdf';
  const hit = (p) => p === 'D:\\b\\papers\\9709_m19_ms_72\\ms.pdf';
  check(
    'A22 第一个根命中就返回（不往后找）',
    resolveMsFile(roots, rel, (p) => p === 'D:\\a\\papers\\9709_m19_ms_72\\ms.pdf') ===
      'D:\\a\\papers\\9709_m19_ms_72\\ms.pdf',
    String(resolveMsFile(roots, rel, (p) => p === 'D:\\a\\papers\\9709_m19_ms_72\\ms.pdf'))
  );
  check(
    'A23 第一个根没命中 ⇒ 落到第二个根',
    resolveMsFile(roots, rel, hit) === 'D:\\b\\papers\\9709_m19_ms_72\\ms.pdf',
    String(resolveMsFile(roots, rel, hit))
  );
  check(
    'A24 所有根都没命中 ⇒ null（⇒ not-on-disk）',
    resolveMsFile(roots, rel, () => false) === null,
    String(resolveMsFile(roots, rel, () => false))
  );
}

{
  /* 递降给分码 `B2, 1, 0`（全对 2 / 部分对 1 / 错 0）：
   * 官方在**文本层把它拆成三个词**（实测 9709/12 m20 第 1 题）⇒ 必须拼回一个码。 */
  const g = parseMarksColumn(['B2,', '1,', '0']);
  check(
    'A25 递降给分码（B2, 1, 0）要拼回一个码，分值取最高分',
    g.length === 1 && g[0].code === 'B2' && g[0].mark === 2,
    JSON.stringify(g.map((x) => ({ code: x.code, mark: x.mark })))
  );
  const mix = parseMarksColumn(['B1', 'B2,', '1,', '0']);
  check(
    'A26 递降码与普通码混排时都要认出来（B1 + B2,1,0）',
    mix.length === 2 &&
      mix[0].code === 'B1' &&
      mix[0].mark === 1 &&
      mix[1].code === 'B2' &&
      mix[1].mark === 2,
    JSON.stringify(mix.map((x) => ({ code: x.code, mark: x.mark })))
  );
  const plain = parseMarksColumn(['B1', 'M1', 'A1f']);
  check(
    'A27 普通码不受递降码拼接影响（B1 / M1 / A1f）',
    plain.length === 3 && plain.map((x) => x.code).join(',') === 'B1,M1,A1',
    JSON.stringify(plain.map((x) => ({ code: x.code, mark: x.mark, ft: x.ft })))
  );
}

{
  /* `Total: N` 行 = 该大题的官方总分 ⇒ 单独记账，**不算给分点**
   * （实测 9702/33 m17：Q1 Total 20 + Q2 Total 20 = 封面 40；
   *   当成给分点 ⇒ 各小问之和正好翻倍成 80 ⇒ 整卷被误判不可答）。 */
  const ls = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1(a) carbon dioxide ; 1', words: [
      { text: '1(a)', x0: 83, x1: 102 },
      { text: 'carbon', x0: 128, x1: 161 },
      { text: 'dioxide', x0: 164, x1: 199 },
      { text: ';', x0: 202, x1: 206 },
      { text: '1', x0: 462, x1: 468 }
    ] }),
    line({ text: 'Total: 1', words: [
      { text: 'Total:', x0: 380, x1: 410 },
      { text: '1', x0: 462, x1: 468 }
    ] })
  ];
  const r = extractLineMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '1(a)');
  check(
    'A28 `Total: N` 行记成大题官方总分，且不算给分点',
    r.questionTotals.length === 1 &&
      r.questionTotals[0].question === '1' &&
      r.questionTotals[0].total === 1 &&
      !!p &&
      p.points.length === 1 &&
      p.totalMark === 1,
    JSON.stringify({ qt: r.questionTotals, points: p ? p.points.length : null, total: p ? p.totalMark : null })
  );
}

{
  /* 大题级对账：两条判据都成立才算过 */
  const ok = checkQuestionTotals([{ no: '1(a)', points: [{ mark: 1 }, { mark: 2 }] }], [{ question: '1', total: 3 }], 3);
  check(
    'A29 大题级对账：Σ大题总分 == 封面总分 且 每个大题给分点合计 == 官方总分 ⇒ 通过',
    ok.ok === true,
    JSON.stringify(ok.problems)
  );
  const bad = checkQuestionTotals([{ no: '1(a)', points: [{ mark: 1 }] }], [{ question: '1', total: 3 }], 3);
  check(
    'A30 大题级对账：给分点合计对不上官方总分 ⇒ 不通过',
    bad.ok === false && bad.problems.length > 0,
    JSON.stringify(bad.problems)
  );
}

{
  /* Marks 列**左缘只留 −6**：答案列里的数字（如 `any 2 from:` 的 2）不能被当成给分点
   * （实测 9701/22 m17：左缘放宽到 −12 ⇒ 各小问之和多 7 分 ⇒ 67 ≠ 封面 60）。 */
  const ls = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1(a) any 2 1', words: [
      { text: '1(a)', x0: 83, x1: 102 },
      { text: 'any', x0: 380, x1: 400 },
      { text: '2', x0: 424, x1: 428 },
      { text: '1', x0: 462, x1: 468 }
    ] })
  ];
  const r = extractLineMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '1(a)');
  check(
    'A31 Marks 列左缘只留 −6 ⇒ 答案列里的数字不被当成给分点',
    !!p && p.points.length === 1 && p.totalMark === 1,
    JSON.stringify(p ? { points: p.points.map((x) => x.mark), total: p.totalMark } : null)
  );
}

{
  /* 老版式（2015–2017）：列头变体 `Question｜Answer｜Mark｜Total`（第四列叫 Total 不是 Guidance） */
  const hdrLine = line({ text: 'Question Answer Mark Total', words: [
    { text: 'Question', x0: 70, x1: 118 },
    { text: 'Answer', x0: 384, x1: 424 },
    { text: 'Mark', x0: 690, x1: 716 },
    { text: 'Total', x0: 744, x1: 771 }
  ] });
  const ls = [
    hdrLine,
    line({ text: '1 (a) (i) greater attractive force [1]', words: [
      { text: '1', x0: 62, x1: 68 },
      { text: '(a)', x0: 83, x1: 97 },
      { text: '(i)', x0: 105, x1: 116 },
      { text: 'greater', x0: 138, x1: 172 },
      { text: 'attractive', x0: 175, x1: 220 },
      { text: 'force', x0: 223, x1: 248 },
      { text: '[1]', x0: 697, x1: 709 }
    ] }),
    line({ text: '1 (a) (ii) two electrons same orbital [2]', words: [
      { text: '1', x0: 62, x1: 68 },
      { text: '(a)', x0: 83, x1: 97 },
      { text: '(ii)', x0: 102, x1: 116 },
      { text: 'two', x0: 138, x1: 160 },
      { text: 'electrons', x0: 162, x1: 215 },
      { text: 'same', x0: 217, x1: 245 },
      { text: 'orbital', x0: 247, x1: 285 },
      { text: '[2]', x0: 697, x1: 709 }
    ] })
  ];
  const layout = detectOldLayout(ls);
  check(
    'A32 老卷列头变体（Question|Answer|Mark|Total）要认出来，且**不是** Guidance 版式',
    layout.kind === 'header-bracket' &&
      layout.hasGuidance === false &&
      layout.hasHeader === true &&
      layout.marksLeft === 684 &&
      layout.marksRight === 728,
    JSON.stringify({ kind: layout.kind, hasGuidance: layout.hasGuidance, marks: [layout.marksLeft, layout.marksRight] })
  );
  const ex = extractOldStyleMarkPoints(ls, layout);
  const chk = checkOldPaperTotal(ex, 3);
  check(
    'A33 老版式判据：Σ给分点分值 == 封面总分 ⇒ 对账通过（方括号记法）',
    ex.notation === 'bracket' &&
      ex.sum === 3 &&
      chk.ok === true &&
      ex.parts.length === 2,
    JSON.stringify({ notation: ex.notation, sum: ex.sum, parts: ex.parts.length, problems: chk.problems })
  );
  const bad = checkOldPaperTotal(ex, 75);
  check(
    'A34 老版式判据：对不上封面总分 ⇒ 不通过',
    bad.ok === false && bad.problems.length > 0,
    JSON.stringify(bad.problems)
  );
}

{
  /* 没有列头 ⇒ 靠**给分码的 x 众数**反推 Marks 列（实测 9702/22 m16：给分码在 x≈532） */
  const ls = [
    line({ text: '1 (a) metre rule / tape measure B1', words: [
      { text: '1', x0: 49, x1: 68 },
      { text: '(a)', x0: 70, x1: 97 },
      { text: 'metre', x0: 92, x1: 122 },
      { text: 'rule', x0: 123, x1: 143 },
      { text: 'B1', x0: 532, x1: 545 }
    ] }),
    line({ text: '(b) (i) v = 21.1 A1', words: [
      { text: '(b)', x0: 70, x1: 90 },
      { text: '(i)', x0: 93, x1: 105 },
      { text: 'v', x0: 113, x1: 122 },
      { text: '=', x0: 122, x1: 131 },
      { text: '21.1', x0: 131, x1: 160 },
      { text: 'A1', x0: 531, x1: 545 }
    ] })
  ];
  const layout = detectOldLayout(ls);
  const ex = extractOldStyleMarkPoints(ls, layout);
  const chk = checkOldPaperTotal(ex, 2);
  check(
    'A35 没有列头时按给分码 x 众数反推 Marks 列 ⇒ Σ给分点 == 封面总分',
    layout.kind === 'no-header' &&
      layout.marksLeft === 520 &&
      layout.marksRight === 564 &&
      ex.sum === 2 &&
      chk.ok === true,
    JSON.stringify({
      kind: layout.kind,
      marks: [layout.marksLeft, layout.marksRight],
      sum: ex.sum,
      nos: ex.parts.map((p) => p.no)
    })
  );
}

{
  /* 行首小问号片段的拼装：`1` + `(a)` + `(i)` ⇒ `1(a)(i)`；裸数字重开新题 */
  check(
    'A36 行首小问号片段拼装（1 → 1(a) → 1(a)(i)；(b) 是兄弟替换、(ii) 是罗马替换）',
    mergePartTokens(null, ['1']) === '1' &&
      mergePartTokens('1', ['(a)']) === '1(a)' &&
      mergePartTokens('1(a)', ['(i)']) === '1(a)(i)' &&
      mergePartTokens('1(a)', ['(b)']) === '1(b)' &&
      mergePartTokens('1(b)', ['(i)']) === '1(b)(i)' &&
      mergePartTokens('1(a)(i)', ['(ii)']) === '1(a)(ii)' &&
      mergePartTokens('1(a)(i)', ['2']) === '2',
    JSON.stringify([
      mergePartTokens(null, ['1']),
      mergePartTokens('1', ['(a)']),
      mergePartTokens('1(a)', ['(i)']),
      mergePartTokens('1(a)', ['(b)']),
      mergePartTokens('1(b)', ['(i)']),
      mergePartTokens('1(a)(i)', ['(ii)']),
      mergePartTokens('1(a)(i)', ['2'])
    ])
  );
}

{
  /* 封面总分的两种写法：`Maximum Mark: 80` 与 `maximum raw mark 80`（**无冒号**） */
  check(
    'A37 封面总分两种写法都要认（Maximum Mark: N / maximum raw mark N）',
    declaredTotalOfOldStyle(['Maximum Mark: 80']) === 80 &&
      declaredTotalOfOldStyle(['maximum raw mark 60']) === 60 &&
      declaredTotalOfOldStyle(['9709/12 Paper 1, maximum raw mark 75']) === 75 &&
      declaredTotalOfOldStyle(['nothing here']) === null,
    JSON.stringify([
      declaredTotalOfOldStyle(['Maximum Mark: 80']),
      declaredTotalOfOldStyle(['maximum raw mark 60']),
      declaredTotalOfOldStyle(['9709/12 Paper 1, maximum raw mark 75'])
    ])
  );
}

{
  /* 现代四列表（Question｜Answer｜Marks｜Guidance）**不是**老版式
   * ⇒ 必须认出 Guidance 列，否则会把 0610/0620 那种「每行分值」卷抢过来。 */
  const ls = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] })
  ];
  const layout = detectOldLayout(ls);
  check(
    'A38 现代四列表（带 Guidance 列）要认出 Guidance ⇒ 不归老版式管',
    layout.hasGuidance === true && layout.hasHeader === true,
    JSON.stringify({ hasGuidance: layout.hasGuidance, kind: layout.kind })
  );
}

{
  /* 分支标题的三种官方写法（实测 2026-12-17）都要认：
   *   ① `Alternative method for Question 1(a)`（9709/72 m19）
   *   ② `Alternative scheme for question 7(a)`（9709/42 m22）—— 没有 method
   *   ③ `Alternative for question 4(b)`（9709/52 m20）—— 连 scheme/method 都没有
   * ⇒ 旧正则只认 ① ⇒ ②③ 的两套解法给分码被直加 ⇒ 小问分正好翻倍。 */
  check(
    'A39 分支标题三种官方写法都要认（method / scheme / 无修饰）',
    isAlternativeHeading('Alternative method for Question 1(a)', false) === true &&
      isAlternativeHeading('Alternative scheme for question 7(a)', false) === true &&
      isAlternativeHeading('Alternative for question 4(b)', false) === true,
    JSON.stringify([
      isAlternativeHeading('Alternative method for Question 1(a)', false),
      isAlternativeHeading('Alternative scheme for question 7(a)', false),
      isAlternativeHeading('Alternative for question 4(b)', false)
    ])
  );
}
{
  /* 排除条件（两条都必须挡住，否则会丢主解法的分）：
   *   ① 这一行**自己带给分码** ⇒ 不是标题行（是「主解法的码 + 注释」）；
   *   ② 标题必须**指明是给哪道题的**（`for question N`）——
   *      否则 `Alternative method without calculus:`（实测 9709/12 m19 10(ii)）
   *      这种「说明另有解法」的措辞会被当成标题 ⇒ 后面主解法的码全被吞掉；
   *   ③ 散文里的 "alternative"（`Allow alternative conventions…`）不是标题。 */
  check(
    'A40 分支标题排除条件：标题行自己带码 / 未指明题号 / 散文里的 alternative ⇒ 都不算标题',
    isAlternativeHeading('Alternative method without calculus:', true) === false &&
      isAlternativeHeading('Alternative scheme for question 7(a)', true) === false &&
      isAlternativeHeading('Alternative method without calculus:', false) === false &&
      isAlternativeHeading('Allow alternative conventions for notation', false) === false &&
      isAlternativeHeading('considered the acceptability of alternative answers.', false) === false &&
      isAlternativeHeading('', false) === false,
    JSON.stringify([
      isAlternativeHeading('Alternative method without calculus:', true),
      isAlternativeHeading('Alternative scheme for question 7(a)', true),
      isAlternativeHeading('Alternative method without calculus:', false),
      isAlternativeHeading('Allow alternative conventions for notation', false),
      isAlternativeHeading('considered the acceptability of alternative answers.', false),
      isAlternativeHeading('', false)
    ])
  );
}
{
  /* 端到端：`Alternative scheme for question 7(a)` 标题之后的码**不计入**该小问总分
   * ⇒ 两套解法直加会变成 12 分（官方 6）⇒ 修好后回到 6 分。 */
  const hdr = line({ text: 'Question Answer Marks Guidance', words: [
    { text: 'Question', x0: 72, x1: 114 },
    { text: 'Answer', x0: 291, x1: 327 },
    { text: 'Marks', x0: 502, x1: 534 },
    { text: 'Guidance', x0: 639, x1: 684 }
  ] });
  const ls = [
    hdr,
    line({ text: '7(a) first method M1', words: [
      { text: '7(a)', x0: 84, x1: 102 },
      { text: 'first', x0: 130, x1: 158 },
      { text: 'method', x0: 161, x1: 197 },
      { text: 'M1', x0: 522, x1: 537 }
    ] }),
    line({ text: '7(a) Alternative scheme for question 7(a)', words: [
      { text: '7(a)', x0: 84, x1: 102 },
      { text: 'Alternative', x0: 130, x1: 183 },
      { text: 'scheme', x0: 186, x1: 220 },
      { text: 'for', x0: 223, x1: 237 },
      { text: 'question', x0: 240, x1: 280 },
      { text: '7(a)', x0: 282, x1: 301 }
    ] }),
    line({ text: 'second method M1 A1', words: [
      { text: 'second', x0: 130, x1: 166 },
      { text: 'method', x0: 169, x1: 205 },
      { text: 'M1', x0: 522, x1: 537 },
      { text: 'A1', x0: 540, x1: 553 }
    ] }),
    line({ text: '1', words: [{ text: '1', x0: 523, x1: 529 }] })
  ];
  const r = extractMarkPoints(ls);
  const p = r.parts.find((x) => x.no === '7(a)');
  const s = summarizeParts([p]);
  check(
    'A41 端到端：分支标题之后的解法码不进该小问总分（直加会翻倍）',
    !!p && p.points.map((x) => x.code).join(',') === 'M1' && s[0].sum === 1 && s[0].match === true,
    JSON.stringify({ codes: p ? p.points.map((x) => x.code) : null, sum: s[0] ? s[0].sum : null, total: p ? p.totalMark : null })
  );
}

/* ── A42–A46：候选择优（共享纯函数 `selectExtraction`）────────────────
 * ⚠ 这些是**行为**断言：直接调用实现、用构造输入验行为（不是读源码正则）。
 * ⚠ 背景（实测 2026-12-17）：各版式都有「读得准 / 读不准」的样本，一刀切必然翻车：
 *   · old-style 误接管现代卷（38 份）且失败即 return ⇒ 把本可解出的卷判负；
 *   · line-marks 的 Marks 左缘收到 6 能挡住「答案里的数字被当给分点」，
 *     但同一把尺子让 9709_s17 族**一个分值都读不到**（22 个小问全空）。
 *   ⇒ 判据不变（官方总分对账），改的是「多个候选 + 对账择优」。 */
{
  /* A42：第一个通过对账的候选胜出（失败的候选不许抢占地毯）
   * ⚠ 必须构造**两个都 ok** 的候选 ⇒ 才能区分「取第一个」与「取最后一个」。 */
  const picked42 = selectExtraction([
    { mode: 'old-style', ok: false, sum: 95, declared: 104, parts: 52 },
    { mode: 'line-marks', ok: true, sum: 104, declared: 104, parts: 52 },
    { mode: 'line-marks-gap12', ok: true, sum: 104, declared: 104, parts: 52 }
  ]);
  check(
    'A42 候选择优：第一个通过对账的候选胜出（失败候选不许抢地毯；多个 ok 取先来者）',
    picked42 && picked42.mode === 'line-marks',
    JSON.stringify(picked42)
  );

  /* A43：全不过 ⇒ 取**最接近**的（|sum − declared| 最小） */
  const picked43 = selectExtraction([
    { mode: 'old-style', ok: false, sum: 95, declared: 104, parts: 52 },
    { mode: 'line-marks', ok: false, sum: 100, declared: 104, parts: 52 }
  ]);
  check(
    'A43 候选择优：全不过时取最接近官方总分的那份',
    picked43 && picked43.mode === 'line-marks',
    JSON.stringify(picked43)
  );

  /* A44：差值并列 ⇒ 小问数多者优先；再并列 ⇒ 顺序靠前者优先（结果确定） */
  const picked44a = selectExtraction([
    { mode: 'a', ok: false, sum: 100, declared: 104, parts: 10 },
    { mode: 'b', ok: false, sum: 100, declared: 104, parts: 30 }
  ]);
  const picked44b = selectExtraction([
    { mode: 'a', ok: false, sum: 100, declared: 104, parts: 10 },
    { mode: 'b', ok: false, sum: 100, declared: 104, parts: 10 }
  ]);
  check(
    'A44 候选择优：差值并列取小问数多的；再并列取顺序靠前的（确定性）',
    picked44a && picked44a.mode === 'b' && picked44b && picked44b.mode === 'a',
    JSON.stringify([picked44a, picked44b])
  );

  /* A45：失败原因分类（「读不到」与「对不上」必须分开） */
  check(
    'A45 失败原因分类：读不到 ≠ 对不上',
    candidateReason({ ok: false, sum: 10, declared: 10 }) === 'paper-total-mismatch' &&
      candidateReason({ ok: false, sum: null, declared: 10 }) === 'no-points-in-source' &&
      candidateReason({ ok: false, reason: 'part-without-marks' }) === 'part-without-marks' &&
      candidateReason({ ok: true }) === '',
    JSON.stringify([
      candidateReason({ ok: false, sum: 10, declared: 10 }),
      candidateReason({ ok: false, sum: null, declared: 10 }),
      candidateReason({ ok: false, reason: 'part-without-marks' }),
      candidateReason({ ok: true })
    ])
  );

  /* A47：读不到分值的候选（合计缺失）差值视为**无穷大** ⇒ 不得靠「刚好接近 0 分」抢名额
   * ⚠ 坑：`Number(null)` 是 **0**（不是 NaN）⇒ 若不先判空，缺失会被当成「读到 0 分」，
   *   差值算成 |0 − 104| = 104，比真读到 300 分的候选（差 196）更「近」⇒ 挑错候选。 */
  const picked47 = selectExtraction([
    { mode: 'missing', ok: false, sum: null, declared: 104, parts: 50 },
    { mode: 'skewed', ok: false, sum: 300, declared: 104, parts: 10 }
  ]);
  check(
    'A47 候选择优：合计读不到的候选差值视为无穷大（不得被当成 0 分抢走名额）',
    picked47 && picked47.mode === 'skewed',
    JSON.stringify(picked47)
  );

  /* A46：line-marks 的 Marks 左缘**可参数化** ⇒ 两个边界能给出不同结果
   * （分值词 x=490，表头 Marks x0=500 ⇒ 收到 6 读不到、放到 12 读得到）。 */
  const gapLs = [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 60, x1: 110 },
      { text: 'Answer', x0: 130, x1: 175 },
      { text: 'Marks', x0: 500, x1: 540 }
    ] }),
    line({ text: '1 5', words: [
      { text: '1', x0: 60, x1: 66 },
      { text: '5', x0: 490, x1: 496 }
    ] })
  ];
  const g6 = extractLineMarkPoints(gapLs, { marksLeftGap: 6 });
  const g12 = extractLineMarkPoints(gapLs, { marksLeftGap: 12 });
  check(
    'A46 line-marks 的 Marks 左缘可参数化（两个边界给出不同结果 ⇒ 候选策略不是死代码）',
    g6.parts.length === 1 && g6.parts[0].points.length === 0 &&
      g12.parts.length === 1 && g12.parts[0].points.length === 1,
    JSON.stringify({
      gap6: g6.parts.map((p) => p.points.length),
      gap12: g12.parts.map((p) => p.points.length)
    })
  );
}

/* ── A48–A51：`Total:` 的粒度（小问级 vs 大题级）—— 判错会**整族翻转** ── */
{
  const totalHeader = line({ text: 'Question Answer Marks', words: [
    { text: 'Question', x0: 60, x1: 110 },
    { text: 'Answer', x0: 130, x1: 175 },
    { text: 'Marks', x0: 500, x1: 540 }
  ] });
  /** 一行「小问号 + Total: 标签 + Marks 列数字」 */
  const totalRow = (no, value) => line({ text: `${no} Total: ${value}`, words: [
    { text: no, x0: 60, x1: 60 + String(no).length * 6 },
    { text: 'Total:', x0: 300, x1: 340 },
    { text: String(value), x0: 500, x1: 506 }
  ] });

  /* A48：粒度判定（同大题多 Total ⇒ 小问级；每大题一个 ⇒ 大题级） */
  check(
    'A48 `Total:` 粒度判定：同大题多 Total ⇒ 小问级；每大题一个 ⇒ 大题级',
    totalGranularity([{ question: '1', total: 1, part: '1(i)' }, { question: '1', total: 3, part: '1(ii)' }]) === 'part' &&
      totalGranularity([{ question: '1', total: 10, part: '1(b)(v)' }, { question: '2', total: 15, part: '2(c)(iii)' }]) === 'question' &&
      totalGranularity([]) === 'none',
    JSON.stringify([
      totalGranularity([{ question: '1', total: 1, part: '1(i)' }, { question: '1', total: 3, part: '1(ii)' }]),
      totalGranularity([{ question: '1', total: 10, part: '1(b)(v)' }, { question: '2', total: 15, part: '2(c)(iii)' }]),
      totalGranularity([])
    ])
  );

  /* A49：小问级（数学卷 9709/s17 形态）⇒ `Total:` 就是该小问的唯一给分点，逐小问对账通过 */
  {
    const ls = [totalHeader, totalRow('1(i)', 2), totalRow('1(ii)', 3)];
    const r = extractLineMarkPoints(ls);
    const chk = checkQuestionTotals(r.parts, r.questionTotals, 5);
    check(
      'A49 小问级 `Total:`（同大题多行）⇒ 每个小问的官方总分即其唯一给分点，逐小问对账通过',
      r.totalGranularity === 'part' &&
        r.parts.length === 2 &&
        r.parts.every((p) => p.points.length === 1) &&
        r.parts.map((p) => p.totalMark).join(',') === '2,3' &&
        chk.ok === true,
      JSON.stringify({
        granularity: r.totalGranularity,
        parts: r.parts.map((p) => ({ no: p.no, total: p.totalMark, pts: p.points.length })),
        chk: chk.ok,
        problems: chk.problems
      })
    );
  }

  /* A50：大题级（实操卷 9701/s17 形态）⇒ `Total:` **不**当给分点（否则各小问之和正好翻倍） */
  {
    const ls = [totalHeader, totalRow('1', 4), totalRow('2', 6)];
    const r = extractLineMarkPoints(ls);
    const chk = checkQuestionTotals(r.parts, r.questionTotals, 10);
    check(
      'A50 大题级 `Total:`（每大题一行）⇒ 不当给分点（防翻倍），且对账如实判负',
      r.totalGranularity === 'question' &&
        r.parts.every((p) => p.points.length === 0) &&
        r.questionTotals.length === 2 &&
        chk.ok === false &&
        chk.problems.some((x) => /给分点合计 0 ≠ 官方总分/.test(x)),
      JSON.stringify({
        granularity: r.totalGranularity,
        pts: r.parts.map((p) => p.points.length),
        chk: chk.ok,
        problems: chk.problems
      })
    );
  }

  /* A51：小问级下同一小问出现**冲突**的官方总分 ⇒ 如实判负（不许猜） */
  {
    const ls = [totalHeader, totalRow('1(i)', 2), totalRow('1(i)', 5)];
    const r = extractLineMarkPoints(ls);
    const chk = checkQuestionTotals(r.parts, r.questionTotals, 7);
    check(
      'A51 小问级 `Total:` 冲突（同一小问两个不同总分）⇒ 如实判负',
      r.totalGranularity === 'part' && chk.ok === false && chk.problems.some((x) => /冲突/.test(x)),
      JSON.stringify({ granularity: r.totalGranularity, ok: chk.ok, problems: chk.problems })
    );
  }
}

  /* A52：空壳小问（既无给分点、也无官方总分）⇒ 作为**候选变体**可丢弃；
   * ⚠ 丢弃**不是**无条件生效：只有丢弃后官方对账仍然通过才可采纳（否则照旧判负）。
   * 实测 9702/33 m26：papacambridge 水印行碎片 `2`@90 被当成题号 ⇒ 切出空壳小问。 */
  {
    const shellHeader = line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 60, x1: 110 },
      { text: 'Answer', x0: 130, x1: 175 },
      { text: 'Marks', x0: 500, x1: 540 }
    ] });
    const shellLs = [
      shellHeader,
      line({ text: '1(a) 2', words: [
        { text: '1(a)', x0: 60, x1: 82 },
        { text: '2', x0: 500, x1: 506 }
      ] }),
      /* 水印行：碎片 `2` 落在 Question 列右界内 ⇒ 被当成题号 ⇒ 切出空壳小问 */
      line({ text: 'P97a02p/3a3 CMaarkm 2', words: [
        { text: 'P97a02p/3a3', x0: 36, x1: 90 },
        { text: '2', x0: 90, x1: 96 },
        { text: 'CMaarkm', x0: 120, x1: 180 }
      ] })
    ];
    const keep = extractLineMarkPoints(shellLs);
    const drop = extractLineMarkPoints(shellLs, { dropShellParts: true });
    const keepShells = keep.parts.filter((p) => !p.points.length).length;
    const dropShells = drop.parts.filter((p) => !p.points.length).length;
    check(
      'A52 空壳小问（既无给分点也无官方总分）可作为候选变体丢弃；丢弃后对账仍通过才可采纳',
      keep.parts.length === 2 &&
        keepShells === 1 &&
        drop.parts.length === 1 &&
        dropShells === 0 &&
        drop.droppedShellParts === 1 &&
        checkPaperTotal(drop.parts, 2).ok === true,
      JSON.stringify({
        keep: keep.parts.map((p) => ({ no: p.no, pts: p.points.length })),
        drop: drop.parts.map((p) => ({ no: p.no, pts: p.points.length })),
        dropped: drop.droppedShellParts,
        chk: checkPaperTotal(drop.parts, 2).ok
      })
    );
  }

  /* ── A53–A57：客观题**答案键表**版式（`Question Number | Key`，每题 1 分） ──
   * ⚠ 2026-12-18 实测：0610/0620/0625/9700/9701/9702 的客观题卷 ms 只有一张答案键表，
   *   **没有 Marks 列** ⇒ 前三个版式都读不到任何给分点 ⇒ 整族落在 `no-points-in-source`。
   *   判据：题号连续覆盖 1..N 且 **N == 封面总分**（每题 1 分 ⇒ 官方对账）。
   *   判定走共享纯函数 `.tools/lib/ms-mcq-key.mjs`（AGENTS.md 规则 18）。 */
  {
    /* 夹具：表头**占三行**（Question / Key / Number），数据行是「题号 + 答案字母」，
     * 两组列并排（左 1~2，右 21~22）—— 与实测 0610/12 m15 版式同形。 */
    const mcqLines = [
      line({ text: 'Question Question', words: [
        { text: 'Question', x0: 148.1, x1: 192.1 },
        { text: 'Question', x0: 346.5, x1: 390.5 }
      ] }),
      line({ text: 'Key Key', words: [
        { text: 'Key', x0: 231.5, x1: 250.4 },
        { text: 'Key', x0: 429.9, x1: 448.9 }
      ] }),
      line({ text: 'Number Number', words: [
        { text: 'Number', x0: 150.5, x1: 189.6 },
        { text: 'Number', x0: 348.9, x1: 388.1 }
      ] }),
      line({ text: '1 B 21 A', words: [
        { text: '1', x0: 167.0, x1: 173.1 },
        { text: 'B', x0: 237.0, x1: 244.9 },
        { text: '21', x0: 362.4, x1: 374.6 },
        { text: 'A', x0: 435.4, x1: 443.3 }
      ] }),
      line({ text: '2 C 22 D', words: [
        { text: '2', x0: 167.0, x1: 173.1 },
        { text: 'C', x0: 237.0, x1: 244.9 },
        { text: '22', x0: 362.4, x1: 374.6 },
        { text: 'D', x0: 435.4, x1: 443.3 }
      ] })
    ];
    const layout = detectMcqKeyLayout(mcqLines);
    const ex = layout ? extractMcqKeyAnswers(mcqLines, layout) : { parts: [], count: 0, problems: ['没检出'] };

    /* A53：表头跨三行 + 两组列 ⇒ 都要认出来（漏一组 ⇒ 题数少一半 ⇒ 对不上） */
    check(
      'A53 答案键表：表头跨三行、两组列都能认出来',
      !!layout && layout.columns.length === 2,
      JSON.stringify({ columns: layout ? layout.columns.length : 0 })
    );

    /* A54：题号与答案配对正确（每题 1 分） */
    check(
      'A54 答案键表：题号 ↔ 答案字母配对正确（每题 1 分）',
      ex.parts.length === 4 &&
        ex.parts.map((p) => `${p.no}:${p.points[0].answer}`).join(',') === '1:B,2:C,21:A,22:D' &&
        ex.parts.every((p) => p.totalMark === 1 && p.points[0].mark === 1),
      JSON.stringify(ex.parts.map((p) => `${p.no}:${p.points[0] ? p.points[0].answer : '?'}`))
    );

    /* A55：卷级对账 —— 题数 == 封面总分（每题 1 分）才算通过。
     * ⚠ 用**连续题号**的夹具（真实卷是 1..N 连续；上面那组是并排两列 ⇒ 1,2,21,22 不连续）。 */
    const contHeader = [
      line({ text: 'Question', words: [{ text: 'Question', x0: 148.1, x1: 192.1 }] }),
      line({ text: 'Key', words: [{ text: 'Key', x0: 231.5, x1: 250.4 }] }),
      line({ text: 'Number', words: [{ text: 'Number', x0: 150.5, x1: 189.6 }] })
    ];
    const contRows = [1, 2, 3, 4].map((n, i) =>
      line({ text: `${n} ${'ABCD'[i]}`, words: [
        { text: String(n), x0: 167.0, x1: 173.1 },
        { text: 'ABCD'[i], x0: 237.0, x1: 244.9 }
      ] })
    );
    const contLayout = detectMcqKeyLayout([...contHeader, ...contRows]);
    const contEx = contLayout ? extractMcqKeyAnswers([...contHeader, ...contRows], contLayout) : { parts: [], count: 0 };
    const chk55 = checkMcqKeyTotal(contEx, 4);
    const chk55bad = checkMcqKeyTotal(contEx, 5);
    check(
      'A55 答案键表对账：题数 == 封面总分才算通过（对不上 ⇒ 如实判负）',
      contEx.parts.length === 4 && chk55.ok === true && chk55bad.ok === false && chk55bad.problems.some((x) => /≠ 封面总分/.test(x)),
      JSON.stringify({ count: contEx.count, ok: chk55.ok, bad: chk55bad.problems })
    );

    /* A56：缺题号必须被报出来（表没读全 ⇒ 不许静默通过） */
    const gapLines = [...contHeader, contRows[1], contRows[2], contRows[3]];
    const layoutGap = detectMcqKeyLayout(gapLines);
    const exGap = layoutGap ? extractMcqKeyAnswers(gapLines, layoutGap) : { parts: [], count: 0 };
    const chkGap = checkMcqKeyTotal(exGap, 4);
    check(
      'A56 答案键表缺题号 ⇒ 必须报出来（不许静默通过）',
      exGap.parts.length === 3 && chkGap.ok === false && chkGap.problems.some((x) => /缺题号/.test(x)),
      JSON.stringify({ count: exGap.count, problems: chkGap.problems })
    );

    /* A57：没有 `key` 表头的卷（现代四列表）不许被误当成答案键表 */
    const notMcq = detectMcqKeyLayout([
      line({ text: 'Question Answer Marks Guidance', words: [
        { text: 'Question', x0: 60, x1: 110 },
        { text: 'Answer', x0: 130, x1: 175 },
        { text: 'Marks', x0: 200, x1: 240 },
        { text: 'Guidance', x0: 260, x1: 320 }
      ] }),
      line({ text: '1(a) 42 1 A', words: [
        { text: '1(a)', x0: 60, x1: 95 },
        { text: '42', x0: 130, x1: 150 },
        { text: '1', x0: 200, x1: 206 },
        { text: 'A', x0: 260, x1: 266 }
      ] })
    ]);
    check('A57 没有 key 表头的卷不许被误当成答案键表', notMcq === null, JSON.stringify(notMcq));
  }

  /* ── B 组：真实产物 ──────────────────────────────────────────────── */
if (!fs.existsSync(OUT)) {
  check('B1 抽取产物存在', false, OUT);
} else {
  check('B1 抽取产物存在', true, path.relative(ROOT, OUT));
  const doc = readJson(OUT);
  const papers = Array.isArray(doc.papers) ? doc.papers : [];
  const okOnes = papers.filter((p) => p.ok);
  const badOnes = papers.filter((p) => !p.ok);

  check('B2 产物形状正确（version + papers 数组）', doc.version === 1 && Array.isArray(doc.papers), `papers=${papers.length}`);
  check('B3 产物非空（空产物 = 什么都没解析出来）', papers.length > 0, `papers=${papers.length}`);

  /* B4 计数必须由明细派生（判定走共享纯函数，变异打在那份纯函数上） */
  const c = doc.counts || {};
  const sum = summarizeExtraction(papers);
  check(
    'B4 产物里的计数与明细派生一致（数字不许手写）',
    c.total === sum.total &&
      c.answerable === sum.answerable &&
      c.failed === sum.failed &&
      JSON.stringify(c.byReason) === JSON.stringify(sum.byReason),
    `声明 ${JSON.stringify({ total: c.total, answerable: c.answerable, failed: c.failed })} / 派生 ${JSON.stringify({ total: sum.total, answerable: sum.answerable, failed: sum.failed })}`
  );

  /* B5 每条可答题都必须有官方总分声明，且明细对账通过 */
  const badOk = okOnes.filter(
    (p) => !Number.isFinite(Number(p.declaredTotal)) || Number(p.declaredTotal) <= 0 || Number(p.sumPartTotals) !== Number(p.declaredTotal)
  );
  check(
    'B5 每条可答题都过了官方总分对账（声明总分 == 明细合计）',
    badOk.length === 0,
    `不过 ${badOk.length} 条：${badOk.slice(0, 3).map((p) => p.key).join(',')}`
  );

  /* B6 缺口台账与失败明细一致（判定走共享纯函数） */
  if (!fs.existsSync(GAPS)) {
    check('B6 缺口台账存在', false, GAPS);
  } else {
    const gapDoc = readJson(GAPS);
    const gaps = Array.isArray(gapDoc.gaps) ? gapDoc.gaps : [];
    const m = gapsMatchPapers(papers, gaps);
    check(
      'B6 不可答的每一份都在缺口台账里（不许静默丢弃）',
      m.ok,
      `台账 ${m.gapCount} 条 / 失败 ${m.failedCount} 条｜漏登 ${m.missing.length} 条｜多登 ${m.extra.length} 条`
    );
  }

  /* B7 缺口原因必须在闭集内 */
  const REASONS = ['no-points-in-source', 'paper-total-mismatch', 'part-total-mismatch', 'part-without-marks', 'not-on-disk', 'pdf-parse-failed'];
  const badReason = badOnes.filter((p) => !REASONS.includes(p.reason));
  check('B7 缺口原因都在闭集内', badReason.length === 0, `越界 ${badReason.length} 条：${badReason.slice(0, 3).map((p) => p.reason).join(',')}`);

  /* B8 覆盖率：每份**已登记的 ms** 都必须有一条抽取记录
   * （漏抽的卷没人知道 ⇒ 「可答题 N 份」会静默少算）。
   * ⚠ 抓取**还没跑完**时登记仍在增长 ⇒ 覆盖率是暂态，不当缺陷判红（显式 SKIP）。
   *   抓取跑完后（manifest.complete === true）本条强制生效 ⇒ CI 里是 fail-closed。 */
  const manifestFile = path.join(DIST, 'papers', '.fetch-caie-bulk.manifest.json');
  /* 抓取跑完（manifest.complete === true）才强制判覆盖率。
   * manifest 缺失 ⇒ 抓取没跑过 ⇒ 本条暂不判定（SKIP）。
   * ⚠ CI 里这一条必须是**强制**的：CI 的抓取步骤就在本门禁前面，跑完必写 manifest；
   *   万一没跑成，批量门禁的盘上实体那几条会先判红（产物目录是空的）⇒ 不会「没跑也绿」。 */
  let fetchComplete = false;
  if (fs.existsSync(manifestFile)) {
    const mf = readJson(manifestFile);
    fetchComplete = mf.complete === true;
  }
  const registries = [
    readJson(path.join(ROOT, 'src', 'data', 'paperBuiltin.json')),
    readJson(path.join(ROOT, 'src', 'data', 'paperBuiltinBulk.json')),
    readJson(path.join(ROOT, 'src', 'data', 'paperBuiltinMulti.json'))
  ];
  const registered = collectRegisteredMsKeys(registries);
  const doneKeys = new Set(papers.map((p) => p.key));
  const notExtracted = [...registered].filter((k) => !doneKeys.has(k));
  if (!fetchComplete) {
    console.log(
      `SKIP B8 覆盖率判定 — 批量抓取尚未跑完（manifest.complete ≠ true）：已登记 ${registered.size} 份 / 已抽 ${doneKeys.size} 份`
    );
  } else {
    check(
      'B8 每份已登记的 ms 都有抽取记录（覆盖率不许静默漏算）',
      notExtracted.length === 0,
      `已登记 ${registered.size} 份 / 已抽 ${doneKeys.size} 份｜漏抽 ${notExtracted.length} 份：${notExtracted.slice(0, 3).join(',')}`
    );
  }
}

/* ── A58–A62：给分点**明细**的落盘形态（2026-12-18 接线用） ────────────────
 * ⚠ 为什么单独一组：接线要靠明细做「逐给分点勾选」；
 *   明细落错（编号丢 / 分值丢 / 说明被截断没标记 / 多套解法直加）
 *   ⇒ 站内会给出「看起来能逐点打分、其实分值翻倍或缺码」的分数。
 */
console.log('\n--- A58–A62：给分点明细落盘形态 ---');

const detail1 = toPointsDetail([
  {
    no: '1(a)',
    totalMark: 2,
    points: [
      { code: 'M1', mark: 1, answer: 'y = 3', guidance: '正确展开' },
      { code: 'A1', mark: 1, answer: 'x = 2' }
    ]
  }
]);
check('A58 明细归一：no / totalMark / code / mark / text', detail1.length === 1
  && detail1[0].no === '1(a)'
  && detail1[0].totalMark === 2
  && detail1[0].points.length === 2
  && detail1[0].points[0].code === 'M1'
  && detail1[0].points[0].mark === 1
  && detail1[0].points[0].text.includes('y = 3'),
  JSON.stringify(detail1));

check('A59 说明文字 = 官方答案要点 + 官方指导', detail1.length === 1
  && detail1[0].points[0].text.includes('正确展开'),
  detail1.length ? detail1[0].points[0].text : '(空)');

const detailTextFirst = toPointsDetail([
  { no: '1', totalMark: 1, points: [{ code: 'B1', mark: 1, text: '直接给的说明', answer: '不该出现' }] }
]);
check('A59b 解析器已给 text 时用它（不与 answer 混拼）',
  detailTextFirst[0].points[0].text === '直接给的说明',
  detailTextFirst[0].points[0].text);

const longText = 'x'.repeat(MAX_POINT_TEXT + 50);
const detailLong = toPointsDetail([{ no: '1', totalMark: 1, points: [{ code: 'B1', mark: 1, text: longText }] }]);
check('A60 超长说明被截断且**显式标记**（不许悄悄截断）',
  detailLong[0].points[0].text.length < longText.length
    && detailLong[0].points[0].text.includes('已截断'),
  `长度 ${detailLong[0].points[0].text.length}`);

const branchPoints = [
  { code: 'M1', mark: 6, answer: '方法一', branchStart: true },
  { code: 'M2', mark: 6, answer: '方法一续' },
  { code: 'M1', mark: 6, answer: '方法二', branchStart: true },
  { code: 'M2', mark: 6, answer: '方法二续' }
];
const picked = pickMarkBranch(branchPoints, 12);
check('A61 多套解法只留与官方分值对得上的一套（直加会翻倍）',
  picked.length === 2 && picked[0].answer === '方法一',
  `留下 ${picked.length} 个：${picked.map((p) => p.answer).join('/')}`);

const detailNoCode = toPointsDetail([
  { no: '1', totalMark: 1, points: [{ mark: 1, answer: '每行分值版式：没有官方编号' }] }
]);
check('A62 没有官方编号的给分点保留（code 留空，不许编编号）',
  detailNoCode[0].points.length === 1
    && detailNoCode[0].points[0].code === ''
    && detailNoCode[0].points[0].mark === 1,
  JSON.stringify(detailNoCode));

/* ── A63：连写小问号（1(a) / 1(b)(ii)）—— 9702/0625 等卷的三列表 ──
 * ⚠ 2026-12-18 实测：这族卷把小问号与答案同行印成连写形态（`1(a) scalars ... A1`）
 *   ⇒ 老版式切词只认独立成词的 `1` / `(a)` ⇒ 同族 467 份全落「认不出所属小问」。 */
{
  const sp = splitPartTokens([{ text: '1(b)(ii)' }, { text: 'mass' }]);
  const ls = [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 71, x1: 119 },
      { text: 'Answer', x0: 408, x1: 448 },
      { text: 'Marks', x0: 738, x1: 770 }
    ] }),
    line({ text: '1(a) scalars: kinetic energy A1', words: [
      { text: '1(a)', x0: 85, x1: 120 },
      { text: 'scalars:', x0: 136, x1: 200 },
      { text: 'kinetic', x0: 205, x1: 260 },
      { text: 'A1', x0: 763, x1: 777 }
    ] }),
    line({ text: '1(b)(i) mass = volume C1', words: [
      { text: '1(b)(i)', x0: 80, x1: 140 },
      { text: 'mass', x0: 150, x1: 190 },
      { text: 'C1', x0: 763, x1: 777 }
    ] })
  ];
  const layout = detectOldLayout(ls);
  const ex = extractOldStyleMarkPoints(ls, layout);
  const chk = checkOldPaperTotal(ex, 2);
  check('A63 连写小问号（1(a) / 1(b)(i)）要拆开认：三列表老版式 Σ给分点 == 封面总分',
    sp.tokens.length === 3 && sp.tokens[0] === '1' && sp.tokens[1] === '(b)' && sp.tokens[2] === '(ii)'
      && ex.parts.length === 2
      && ex.parts[0].no === '1(a)' && ex.parts[1].no === '1(b)(i)'
      && ex.sum === 2 && chk.ok === true,
    JSON.stringify({ tokens: sp.tokens, nos: ex.parts.map((p) => p.no), sum: ex.sum, layoutKind: layout.kind }));
}

/* ── A64：行内方括号分值版式（2015 旧卷 `… ; [1]`）──
 * ⚠ 这族卷（0610/9702/9700/9709 的 s15/w15/s16 等）分值写在行尾方括号里，
 *   且到处是 `1 mark if YES / NO column correct` 这种以数字开头的普通行
 *   ⇒ 小问号必须**顺序推进**才认（否则 [5] 会被算进假小问）。 */
{
  const ls = [
    line({ text: 'Question Answers Marks Guidance for examiners', words: [
      { text: 'Question', x0: 62, x1: 105 },
      { text: 'Answers', x0: 110, x1: 160 },
      { text: 'Marks', x0: 170, x1: 205 },
      { text: 'Guidance', x0: 210, x1: 265 }
    ] }),
    line({ text: '1 (a) backbone ; [1]', words: [
      { text: '1', x0: 62, x1: 70 },
      { text: '(a)', x0: 74, x1: 90 },
      { text: 'backbone', x0: 100, x1: 150 },
      { text: ';', x0: 152, x1: 156 },
      { text: '[1]', x0: 435, x1: 448 }
    ] }),
    line({ text: '1 mark if YES / NO column correct', words: [
      { text: '1', x0: 479, x1: 486 },
      { text: 'mark', x0: 488, x1: 510 },
      { text: 'if', x0: 512, x1: 520 },
      { text: 'YES', x0: 522, x1: 545 }
    ] }),
    line({ text: '(b) (i) fish ;', words: [
      { text: '(b)', x0: 84, x1: 100 },
      { text: '(i)', x0: 102, x1: 116 },
      { text: 'fish', x0: 120, x1: 145 },
      { text: ';', x0: 146, x1: 150 }
    ] }),
    line({ text: 'reptile ; [2]', words: [
      { text: 'reptile', x0: 134, x1: 190 },
      { text: ';', x0: 192, x1: 196 },
      { text: '[2]', x0: 435, x1: 448 }
    ] }),
    line({ text: '2 (a) next part ; [3]', words: [
      { text: '2', x0: 62, x1: 70 },
      { text: '(a)', x0: 74, x1: 90 },
      { text: 'next', x0: 100, x1: 130 },
      { text: 'part', x0: 132, x1: 160 },
      { text: ';', x0: 162, x1: 166 },
      { text: '[3]', x0: 435, x1: 448 }
    ] })
  ];
  const ex = parseBracketInline(ls);
  const marks = bracketMarksOf('[1] test [2] [Total: 4]');
  check('A64 行内方括号分值版式：… ; [1] 按小问归并 + 顺序约束挡住 1 mark / 裸数字噪声 + Σ 对账',
    marks.length === 2 && marks[0] === 1 && marks[1] === 2 &&
      acceptPartChange('1(a)', '1') === false &&
      acceptPartChange('1(a)', '1(b)') === true &&
      acceptPartChange('1', '2') === true &&
      acceptPartChange('2', '4') === false &&
      ex.parts.length === 3 &&
      ex.parts[0].no === '1(a)' && ex.parts[0].totalMark === 1 &&
      ex.parts[1].no === '1(b)(i)' && ex.parts[1].totalMark === 2 &&
      ex.parts[2].no === '2(a)' && ex.parts[2].totalMark === 3 &&
      ex.sum === 6 && ex.problems.length === 0,
    JSON.stringify({
      marks,
      nos: ex.parts.map((p) => p.no),
      totals: ex.parts.map((p) => p.totalMark),
      sum: ex.sum,
      problems: ex.problems
    }));
}

/* ── A65：line-marks 的 `codesAsMarks` 变体（0580 现代卷的 Marks 列混用裸数字 + 给分码）── */
{
  const ls = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1 Positive 1', words: [
      { text: '1', x0: 83, x1: 90 },
      { text: 'Positive', x0: 128, x1: 190 },
      { text: '1', x0: 462, x1: 468 }
    ] }),
    line({ text: '2 2q + p M1', words: [
      { text: '2', x0: 83, x1: 90 },
      { text: '2q', x0: 128, x1: 150 },
      { text: '+', x0: 152, x1: 158 },
      { text: 'p', x0: 160, x1: 170 },
      { text: 'M1', x0: 455, x1: 475 }
    ] }),
    line({ text: '3 12 B2 A1FT', words: [
      { text: '3', x0: 83, x1: 90 },
      { text: '12', x0: 128, x1: 150 },
      { text: 'B2', x0: 438, x1: 454 },
      { text: 'A1FT', x0: 456, x1: 478 }
    ] })
  ];
  const off = extractLineMarkPoints(ls);
  const on = extractLineMarkPoints(ls, { codesAsMarks: true });
  const sumOf = (r) => r.parts.reduce((a, p) => a + Number(p.totalMark || 0), 0);
  check('A65 line-marks 的 codesAsMarks 变体：Marks 列混用给分码也当分值（默认关，开后才读）',
    sumOf(off) === 1 &&
      off.parts.filter((p) => !p.points.length).length === 2 &&
      sumOf(on) === 5 &&
      on.parts.map((p) => p.totalMark).join(',') === '1,1,3',
    JSON.stringify({ off: sumOf(off), on: sumOf(on), totals: on.parts.map((p) => p.totalMark) }));
}

/* ── A66–A69：共享表头层（2026-12-19）───────────────────────────────
 * 背景：CAIE 的列头有多种变体，旧判据要求 `Question+Answer+Marks+Guidance`
 * **四个词全齐** ⇒ 0610（`Mark scheme` 代替 `Answer`）、0620（三列，无 `Guidance`）
 * 等卷**在第一步就放弃**（实测 264 份缺口卷卡在这里）。 */
{
  /* A66：`Mark scheme` 代替 `Answer`（0610 的真实表头）必须认，且**第一个 `Mark` 不算 Marks 列** */
  const ws0610 = [
    { text: 'Question', x0: 46, x1: 105 },
    { text: 'Mark', x0: 240, x1: 275 },
    { text: 'scheme', x0: 279, x1: 320 },
    { text: 'Mark', x0: 465, x1: 500 },
    { text: 'Guidance', x0: 634, x1: 690 }
  ];
  const f0610 = headerWordsOf(ws0610);
  check('A66 表头别名：`Mark scheme` 归**答案列**、第二个 `Mark` 才是 Marks 列（0610 真实表头）',
    f0610.answer && f0610.answer.text === 'mark scheme' &&
      f0610.marks && Math.round(f0610.marks.x0) === 465 &&
      f0610.question && Math.round(f0610.question.x0) === 46 &&
      f0610.guidance && Math.round(f0610.guidance.x0) === 634,
    JSON.stringify({ answer: f0610.answer && f0610.answer.text, marksX: f0610.marks && f0610.marks.x0, leftover: f0610.leftover }));

  /* A67：整行都是列标签才算表头；**散文行不算**（说明段落里到处是 mark scheme）
   * ⚠ 夹具必须是「**含 question + marks + 另一个列标签（answer/guidance），但整行不是标签**」那种行
   *   （实测 ms 说明段落：`Guidance Marks for the question should be awarded …`）
   *   ⇒ 这种行在**去掉 allLabels 判据后**会通过其余全部条件 ⇒ 只有「整行都是标签」能挡住它
   *     （否则散文被当成表头 ⇒ 列边界全错 ⇒ 满盘错账）。 */
  const proseWs = [
    { text: 'Guidance', x0: 60, x1: 115 },
    { text: 'Marks', x0: 120, x1: 160 },
    { text: 'for', x0: 165, x1: 185 },
    { text: 'the', x0: 190, x1: 210 },
    { text: 'question', x0: 215, x1: 270 },
    { text: 'should', x0: 275, x1: 315 },
    { text: 'be', x0: 320, x1: 340 },
    { text: 'awarded', x0: 345, x1: 395 }
  ];
  const prose = headerWordsOf(proseWs);
  const realHdrWs = [
    { text: 'Question', x0: 62, x1: 116 },
    { text: 'Expected', x0: 132, x1: 190 },
    { text: 'Answers', x0: 184, x1: 235 },
    { text: 'Marks', x0: 498, x1: 538 },
    { text: 'Additional', x0: 544, x1: 600 },
    { text: 'Guidance', x0: 601, x1: 660 }
  ];
  const realHdr = headerWordsOf(realHdrWs);
  check('A67 表头判据：整行都是列标签才算；含 question/marks/guidance 词的**散文行**不算表头候选',
    prose.allLabels === false && prose.leftover.length > 0 &&
      prose.question && prose.marks && prose.guidance &&
      isHeaderRow(proseWs) === false &&
      headerFingerprint(proseWs) === null &&
      realHdr.allLabels === true && realHdr.question && realHdr.marks && realHdr.guidance &&
      isHeaderRow(realHdrWs) === true &&
      typeof headerFingerprint(realHdrWs) === 'string',
    JSON.stringify({ proseLeftover: prose.leftover, proseHasAllThree: !!(prose.question && prose.marks && prose.guidance), proseIsHeader: isHeaderRow(proseWs), proseFp: headerFingerprint(proseWs), realIsHeader: isHeaderRow(realHdrWs) }));

  /* A68：三列版（`Question | Answer | Marks`，没有 Guidance）也要认；
   *      且**缺 Marks 列的行不许被当成表头**（否则切列全错）。 */
  const threeWs = [
    { text: 'Question', x0: 72, x1: 120 },
    { text: 'Answer', x0: 390, x1: 440 },
    { text: 'Marks', x0: 699, x1: 740 }
  ];
  const three = headerWordsOf(threeWs);
  /* 缺 Marks 列的表头样例（0610 的 `Question | Mark scheme | Guidance`） */
  const noMarksWs = [
    { text: 'Question', x0: 46, x1: 105 },
    { text: 'Mark', x0: 240, x1: 275 },
    { text: 'scheme', x0: 279, x1: 320 },
    { text: 'Guidance', x0: 634, x1: 690 }
  ];
  const noMarks = headerWordsOf(noMarksWs);
  check('A68 三列版式（Question|Answer|Marks，没有 Guidance）必须认成表头；但**缺 Marks 列**的行不许被认',
    three.allLabels === true && three.question && three.answer && three.marks && !three.guidance &&
      isHeaderRow(threeWs) === true &&
      noMarks.marks === null && isHeaderRow(noMarksWs) === false,
    JSON.stringify({ threeAllLabels: three.allLabels, threeIsHeader: isHeaderRow(threeWs), noMarksHasMarks: !!noMarks.marks, noMarksIsHeader: isHeaderRow(noMarksWs) }));

  /* A69：多个候选表头时取**重复次数最多**的；且列边界按 Marks 标签算 */
  const hdrLines = [
    /* ⚠ 只出现**一次**的表头候选，且**排在最前**（x 完全不同 ⇒ 另一个版式）
     *   ⇒ 「取最靠前的」与「取重复最多的」在这份输入上**结果不同**（断言才有判别力）。 */
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 200, x1: 240 }, { text: 'Answer', x0: 320, x1: 360 },
      { text: 'Marks', x0: 500, x1: 535 }
    ] }),
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 63, x1: 105 }, { text: 'Answer', x0: 268, x1: 304 },
      { text: 'Marks', x0: 435, x1: 467 }, { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 63, x1: 105 }, { text: 'Answer', x0: 268, x1: 304 },
      { text: 'Marks', x0: 435, x1: 467 }, { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: 'This mark scheme is published as an aid', words: [
      { text: 'This', x0: 60, x1: 90 }, { text: 'mark', x0: 95, x1: 120 },
      { text: 'scheme', x0: 125, x1: 165 }, { text: 'is', x0: 170, x1: 180 },
      { text: 'published', x0: 185, x1: 250 }
    ] }),
    line({ text: '1 Positive 1', words: [
      { text: '1', x0: 83, x1: 90 }, { text: 'Positive', x0: 128, x1: 190 }, { text: '1', x0: 462, x1: 468 }
    ] })
  ];
  const h = detectHeaderRepeated(hdrLines, { marksLeftGap: 6, marksRightGap: 12 });
  check('A69 表头定位：取**重复次数最多**的表头（不是最靠前的）；列边界按 Marks 标签算；散文行不影响',
    !!h && h.index === 1 && h.repeat === 2 &&
      h.marksLeft === 435 - 6 && h.marksRight === 467 + 12 &&
      h.questionRight === 105 + 2 && h.answerLeft === 107 + 2,
    JSON.stringify(h && { index: h.index, repeat: h.repeat, marksLeft: h.marksLeft, marksRight: h.marksRight, words: h.words }));
}

/* ── A70–A77：**零回归**改造（legacy 旧判据优先 + shared 作新增候选）──────
 * ⚠ 背景（2026-12-19 实测）：共享表头层**直接替换**旧判据时，全量重抽
 *   gained 50 / **regressed 19** —— 19 份原本可答题的卷变成不可答。
 *   ⇒ 正解：**旧判据保留为首选**，新判据只作**新增候选**，
 *     由「官方总分对账择优」决定谁胜出（`ms-extract-select.mjs`）。
 * ⚠ 这些断言全部**直接调用共享纯函数**（AGENTS.md 规则 18：不许用「读源码正则」守行为）。 */
{
  /* A70：legacy 表头口径**逐字还原**旧实现
   * ⚠ 判据直接取三个解析器**自己导出**的 spec（不许在门禁里抄一份 ⇒ 会与实现脱钩） */
  const legacySpec = LEGACY_MP_SPEC;
  const fourCol = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 63, x1: 105 },
      { text: 'Answer', x0: 268, x1: 304 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] })
  ];
  const legacyHdr = detectHeaderStrict(fourCol, legacySpec);
  /* 三列版（没有 Guidance）⇒ legacy 认不出（mark-points 当年要求四词全齐） */
  const threeColLegacy = detectHeaderStrict(
    [
      line({ text: 'Question Answer Marks', words: [
        { text: 'Question', x0: 72, x1: 120 },
        { text: 'Answer', x0: 390, x1: 440 },
        { text: 'Marks', x0: 699, x1: 740 }
      ] })
    ],
    legacySpec
  );
  check('A70 legacy 表头口径逐字还原旧实现：mark-points 四词全齐+不trim+m.x1+6；line-marks 三词+trim+m.x1+12；old-style 认 qu/mark',
    /* mark-points 当年：四词全齐 + 不 trim + m.x1+6 */
    !!legacySpec.guidanceRe &&
      legacySpec.guidanceRe.test('Guidance') &&
      !legacySpec.guidanceRe.test('Notes') &&
      legacySpec.marksRightGap === 6 &&
      legacySpec.marksLeftGap === 6 &&
      legacySpec.answerLeftOffset === 4 &&
      legacySpec.trim === false &&
      /* line-marks 当年：三词全齐 + trim + m.x1+12 */
      LEGACY_LM_SPEC.marksRightGap === 12 &&
      LEGACY_LM_SPEC.answerLeftOffset === 4 &&
      LEGACY_LM_SPEC.trim === true &&
      !LEGACY_LM_SPEC.guidanceRe &&
      /* old-style 当年：题号词认 `qu`、Marks 词认 `mark`（单数）+ trim + m.x1+12 */
      LEGACY_OLD_SPEC.questionRe.test('qu') &&
      LEGACY_OLD_SPEC.marksRe.test('Mark') &&
      LEGACY_OLD_SPEC.marksRe.test('Marks') &&
      LEGACY_OLD_SPEC.trim === true &&
      LEGACY_OLD_SPEC.marksRightGap === 12 &&
      LEGACY_OLD_SPEC.answerLeftOffset === 4 &&
      /* 列边界逐字还原 */
      !!legacyHdr &&
      legacyHdr.questionRight === 107 &&
      legacyHdr.answerLeft === 109 &&
      legacyHdr.marksLeft === 429 &&
      legacyHdr.marksRight === 473 &&
      legacyHdr.guidanceLeft === 475 &&
      threeColLegacy === null,
    JSON.stringify({ legacyHdr, threeColLegacy, mpSpec: legacySpec, lmSpec: LEGACY_LM_SPEC, oldSpec: LEGACY_OLD_SPEC }));

  /* A71：0610 的真实表头（`Mark scheme` 代替 `Answer`）⇒ legacy 认不出、shared 认得出 */
  const caie0610 = [
    line({ text: 'Question Mark scheme Mark Guidance', words: [
      { text: 'Question', x0: 46, x1: 105 },
      { text: 'Mark', x0: 240, x1: 275 },
      { text: 'scheme', x0: 279, x1: 320 },
      { text: 'Mark', x0: 465, x1: 500 },
      { text: 'Guidance', x0: 634, x1: 690 }
    ] })
  ];
  const legacy0610 = detectHeaderStrict(caie0610, legacySpec);
  const shared0610 = detectHeaderRepeated(caie0610, { marksLeftGap: 6, marksRightGap: 12 });
  check('A71 同一份表头：legacy 认不出（没有 Answer 词）、shared 认得出（Marks 列 = 第二个 Mark）',
    legacy0610 === null &&
      !!shared0610 &&
      shared0610.marksLeft === 465 - 6 &&
      shared0610.marksRight === 500 + 12,
    JSON.stringify({ legacy0610, shared0610 }));

  /* A72–A74：三个解析器的 `headerMode` 分派（legacy 放弃 / shared 读出） */
  const lmFixture = [
    caie0610[0],
    line({ text: '1 carbon dioxide ; 1', words: [
      { text: '1', x0: 46, x1: 55 },
      { text: 'carbon', x0: 120, x1: 170 },
      { text: 'dioxide', x0: 175, x1: 260 },
      { text: ';', x0: 262, x1: 266 },
      { text: '1', x0: 465, x1: 472 }
    ] })
  ];
  const lmLegacy = extractLineMarkPoints(lmFixture, { headerMode: 'legacy' });
  const lmShared = extractLineMarkPoints(lmFixture, { headerMode: 'shared' });
  check('A72 line-marks 的 headerMode 分派：legacy 找不到表头就放弃，shared 能读出小问与分值',
    lmLegacy.parts.length === 0 &&
      lmLegacy.problems.some((p) => String(p).includes('找不到表头行')) &&
      lmShared.parts.length === 1 &&
      lmShared.parts[0].no === '1' &&
      lmShared.parts[0].totalMark === 1 &&
      lmShared.parts[0].points.length === 1,
    JSON.stringify({
      legacyProblems: lmLegacy.problems,
      sharedParts: lmShared.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length }))
    }));

  const mpFixture = [
    caie0610[0],
    line({ text: '1 carbon dioxide B2', words: [
      { text: '1', x0: 46, x1: 55 },
      { text: 'carbon', x0: 120, x1: 170 },
      { text: 'dioxide', x0: 175, x1: 260 },
      { text: 'B2', x0: 465, x1: 480 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 465, x1: 472 }] })
  ];
  const mpLegacy = extractMarkPoints(mpFixture, { headerMode: 'legacy' });
  const mpShared = extractMarkPoints(mpFixture, { headerMode: 'shared' });
  check('A73 mark-points 的 headerMode 分派：legacy 找不到表头就放弃，shared 能读出给分点与官方总分',
    mpLegacy.parts.length === 0 &&
      mpLegacy.problems.some((p) => String(p).includes('找不到表头行')) &&
      mpShared.parts.length === 1 &&
      mpShared.parts[0].no === '1' &&
      mpShared.parts[0].totalMark === 2 &&
      mpShared.parts[0].points.length === 1,
    JSON.stringify({
      legacyProblems: mpLegacy.problems,
      sharedParts: mpShared.parts.map((p) => ({ no: p.no, totalMark: p.totalMark, points: p.points.length }))
    }));

  const oldLegacy = detectOldLayout(mpFixture, { headerMode: 'legacy' });
  const oldShared = detectOldLayout(mpFixture, { headerMode: 'shared' });
  check('A74 old-style 的 headerMode 分派：legacy 认不出 `Mark scheme` 表头（无 Answer 词），shared 认得出',
    oldLegacy.hasHeader === false &&
      oldShared.hasHeader === true &&
      oldShared.kind === 'header-code' &&
      oldShared.marksLeft === 465 - 6,
    JSON.stringify({ legacyKind: oldLegacy.kind, legacyHasHeader: oldLegacy.hasHeader, sharedKind: oldShared.kind, sharedMarksLeft: oldShared.marksLeft }));

  /* A75：候选计划 —— **判据代际严格递增**（零回归的结构性保证）
   * ⚠ 2026-12-19 口径**升级为「按代际（stage）核对」** ——
   *   计划里现在有四代：`legacy` → `shared` → `official-totals` → `level-bands`（判据 X）。
   *   每一代都**整体**排在上一代之后（`stageOrderOk()` 机器核对连续性），
   *   且**三个表头解析器的 legacy 全部排在 shared 之前**（原始那条性质仍然要守住）。
   *   ⇒ 旧代永远优先 ⇒ 结构上不可能回归。 */
  const plan = candidatePlan();
  const HEADER_PARSERS = ['mark-points', 'old-style', 'line-marks'];
  const legacyIdx = plan.map((s, i) => ({ s, i })).filter((x) => x.s.headerMode === 'legacy' && HEADER_PARSERS.includes(x.s.parser) && x.s.stage === 'legacy').map((x) => x.i);
  const sharedIdx = plan.map((s, i) => ({ s, i })).filter((x) => x.s.headerMode === 'shared' && HEADER_PARSERS.includes(x.s.parser) && x.s.stage === 'shared').map((x) => x.i);
  const maxLegacy = legacyIdx.length ? Math.max(...legacyIdx) : -1;
  const minShared = sharedIdx.length ? Math.min(...sharedIdx) : Infinity;
  const order = stageOrderOk(plan, STAGES);
  check('A75 候选计划：判据代际严格递增（legacy → shared → official-totals → level-bands），且表头三解析器的 legacy 全在 shared 之前',
    order.ok &&
      legacyIdx.length > 0 && sharedIdx.length > 0 && maxLegacy < minShared &&
      firstIndexOf(plan, 'mark-points', 'legacy') === 0 &&
      firstIndexOf(plan, 'mark-points', 'shared') > maxLegacy,
    JSON.stringify({ maxLegacy, minShared, total: plan.length, orderOk: order.ok, ranges: order.ranges }));

  /* A76：候选计划完整性 —— 三个表头解析器都有 legacy + shared 两套；line-marks 的 8 组余量/开关没丢
   * ⚠ 只数**原代际**（stage === 'legacy' / 'shared'）的 line-marks 变体：
   *   判据 X 那一代也用 line-marks，但它是**另一代**（A75 钉住顺序），不算进这 8 组。 */
  const headerParsers = ['mark-points', 'old-style', 'line-marks'];
  const bothModes = headerParsers.every(
    (p) => firstIndexOf(plan, p, 'legacy') >= 0 && firstIndexOf(plan, p, 'shared') >= 0
  );
  const lmLegacySteps = plan.filter((s) => s.parser === 'line-marks' && s.headerMode === 'legacy' && s.stage === 'legacy');
  const lmSharedSteps = plan.filter((s) => s.parser === 'line-marks' && s.headerMode === 'shared' && s.stage === 'shared');
  const lmShape = (list) =>
    list.length === 8 &&
      new Set(list.map((s) => s.gap)).size === 2 &&
      list.filter((s) => s.gap === 6).length === 4 &&
      list.filter((s) => s.gap === 12).length === 4 &&
      list.filter((s) => s.dropShell).length === 4 &&
      list.filter((s) => s.codesAsMarks).length === 4;
  check('A76 候选计划完整性：三个表头解析器都有 legacy+shared；line-marks 仍是 8 组（gap 6/12 × dropShell × codesAsMarks）',
    bothModes && lmShape(lmLegacySteps) && lmShape(lmSharedSteps),
    JSON.stringify({
      bothModes,
      legacyLm: lmLegacySteps.length,
      gaps: [...new Set(lmLegacySteps.map((s) => s.gap))],
      dropShell: lmLegacySteps.filter((s) => s.dropShell).length,
      codesAsMarks: lmLegacySteps.filter((s) => s.codesAsMarks).length
    }));
  /* A77：计划真的**驱动**候选（不是死代码）——
   * ① 旧表头（legacy 认得出）⇒ 走 legacy 候选并**直接短路**（shared 根本没被试）；
   * ② 新表头（legacy 认不出）⇒ 走 shared 候选并通过对账。 */
  const legacyFixture = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1(a)(i) carbon dioxide B2', words: [
      { text: '1(a)(i)', x0: 78, x1: 107 },
      { text: 'carbon', x0: 128, x1: 161 },
      { text: 'dioxide', x0: 164, x1: 199 },
      { text: 'B2', x0: 435, x1: 448 }
    ] }),
    line({ text: '2', words: [{ text: '2', x0: 435, x1: 441 }] })
  ];
  const pickedLegacy = collectCandidates(legacyFixture, 2);
  const pickedShared = collectCandidates(lmFixture, 1);
  const legacyFirst = pickedLegacy.candidates[0];
  const legacyHasShared = pickedLegacy.candidates.some((c) => String(c.variant || '').includes('shared-header'));
  const sharedHit = pickedShared.candidates.find((c) => c.ok === true);
  check('A77 候选计划真的驱动抽取：旧表头走 legacy 并短路（shared 根本没被试）；新表头走 shared 候选并通过对账',
    pickedLegacy.candidates.length === 1 &&
      legacyFirst &&
      legacyFirst.mode === 'mark-points' &&
      legacyFirst.ok === true &&
      !legacyFirst.variant &&
      legacyHasShared === false &&
      pickedShared.candidates.length > 1 &&
      !!sharedHit &&
      sharedHit.ok === true &&
      String(sharedHit.variant || '').includes('shared-header'),
    JSON.stringify({
      legacySteps: pickedLegacy.candidates.map((c) => `${c.mode}${c.variant ? `(${c.variant})` : ''}:${c.ok ? 'ok' : 'fail'}`),
      sharedSteps: pickedShared.candidates.map((c) => `${c.mode}${c.variant ? `(${c.variant})` : ''}:${c.ok ? 'ok' : 'fail'}`),
      sharedHit: sharedHit && { mode: sharedHit.mode, variant: sharedHit.variant, sum: sharedHit.sum }
    }));
}

  /* A78：Marks 列**左缘余量**必须真的按参数生效（候选计划把它当两个候选试：6 与 12）
   * ⚠ 夹具：分值词**左缘**落在 428（表头 `Marks` 标签 x0=435 左边 7pt）
   *   · 左缘余量 12 ⇒ marksLeft = 435-12 = 423 ⇒ 该词**读得到**
   *   · 左缘余量 6  ⇒ marksLeft = 435-6  = 429 ⇒ 该词**读不到**
   * ⇒ 断言两档余量的行为**不同** ⇒ 余量旋钮被钉死、坏掉即红。 */
  const gapFixture = [
    line({ text: 'Question Answer Marks Guidance', words: [
      { text: 'Question', x0: 69, x1: 116 },
      { text: 'Answer', x0: 255, x1: 295 },
      { text: 'Marks', x0: 435, x1: 467 },
      { text: 'Guidance', x0: 602, x1: 652 }
    ] }),
    line({ text: '1 carbon dioxide 1', words: [
      { text: '1', x0: 78, x1: 85 },
      { text: 'carbon', x0: 128, x1: 161 },
      { text: 'dioxide', x0: 164, x1: 199 },
      { text: '1', x0: 428, x1: 434 }
    ] })
  ];
  const gap12 = extractLineMarkPoints(gapFixture, { marksLeftGap: 12 });
  const gap6 = extractLineMarkPoints(gapFixture, { marksLeftGap: 6 });
  const ptsOf = (r) => r.parts.reduce((a, p) => a + p.points.length, 0);
  check('A78 Marks 列左缘余量真的按参数生效：余量 12 读得到落在 429 左边的分值词、余量 6 读不到（两个候选都必须有效）',
    ptsOf(gap12) === 1 && gap12.parts[0] && gap12.parts[0].totalMark === 1 &&
      ptsOf(gap6) === 0,
    JSON.stringify({
      gap12: { parts: gap12.parts.length, points: ptsOf(gap12), total: gap12.parts[0] && gap12.parts[0].totalMark },
      gap6: { parts: gap6.parts.length, points: ptsOf(gap6) }
    }));
/* ── A79–A84：官方总分行版式（2026-12-19 新增）─────────────────────────
 *
 * ⚠ 这一族解决的是**官方总分被漏读 / 被重复累加**：
 *   · 官方 ms 的大题级总分印在 `Total: N` 行里，旧解析器**没读它**
 *     ⇒ `Total:` 的数字落在 Marks 列内时被当成**普通给分点重复累加**
 *       （实测 0610/w16/s31：46 个小问全部读到分值，却因多算 80 分而整卷判负）。
 *   · `Total:` 的数字也可能落在 Marks 列**右侧越界**（实测 9709/m17/s12：越界 2.3pt）
 *     ⇒ 判据只能依赖「`Total:` 标签后紧邻的数字」，不能依赖 x 坐标。
 *
 * ⚠ 判据**只增不改**：新候选排在 legacy / shared **之后**（A82 钉住）⇒ 零回归。 */

{
  /* 夹具：**0610/w16/s31 的真实形态**（实测数据）——
   *   · Marks 列裸数字 = 小问级官方总分（1(a)=6、1(b)=3、1(c)=2、1(d)(i)=1、1(d)(ii)=1）；
   *   · `Total: 13` 行 = 大题级官方总分（标签与数字**都在 Marks 列内**：486-516 / 513-525）。
   *   · 小问 Σ = 6+3+2+1+1 = 13 == 大题官方 Total 13 == 封面 13。
   * ⚠ 若把 `Total:` 的数字当给分点 ⇒ 小问 Σ 会变成 13+13 = 26（翻倍）⇒ 对不上 ⇒ 整卷判负。 */
  const otFixture = [
    line({ text: 'Question Answer Mark Guidance', words: [
      { text: 'Question', x0: 68, x1: 100 },
      { text: 'Answer', x0: 117, x1: 160 },
      { text: 'Mark', x0: 489, x1: 514 },
      { text: 'Guidance', x0: 530, x1: 590 }
    ] }),
    line({ text: '1(a) arthropods; 6', words: [
      { text: '1(a)', x0: 68, x1: 88 },
      { text: 'arthropods;', x0: 117, x1: 172 },
      { text: '6', x0: 519, x1: 525 }
    ] }),
    line({ text: '1(b) observed size 3', words: [
      { text: '1(b)', x0: 68, x1: 88 },
      { text: 'observed', x0: 180, x1: 226 },
      { text: 'size', x0: 229, x1: 248 },
      { text: '3', x0: 519, x1: 525 }
    ] }),
    line({ text: '1(c) to avoid predators; 2', words: [
      { text: '1(c)', x0: 69, x1: 87 },
      { text: 'to', x0: 117, x1: 126 },
      { text: 'avoid', x0: 129, x1: 155 },
      { text: 'predators;', x0: 158, x1: 205 },
      { text: '2', x0: 519, x1: 525 }
    ] }),
    line({ text: '1(d) 1', words: [
      { text: '1(d)', x0: 69, x1: 88 },
      { text: '1', x0: 519, x1: 525 }
    ] }),
    line({ text: '1(e) 1', words: [
      { text: '1(e)', x0: 69, x1: 88 },
      { text: '1', x0: 519, x1: 525 }
    ] }),
    line({ text: 'Total: 13', words: [
      { text: 'Total:', x0: 486, x1: 516 },
      { text: '13', x0: 513, x1: 525 }
    ] })
  ];
  const ot = extractOfficialTotals(otFixture, { headerMode: 'legacy', partMarkSource: 'column' });
  const otChk = checkOfficialTotals(ot, 13);

  /* A79：`Total:` 行的数字**不能**被当成给分点（否则小问 Σ 翻倍 ⇒ 对不上） */
  check(
    'A79 官方总分行：Total: 13 的数字不计入给分点（小问 Σ = 13，不是 26）',
    ot.sumPoints === 13 && ot.parts.length === 5 && ot.sumQuestionTotals === 13,
    JSON.stringify({
      parts: ot.parts.map((p) => `${p.no}=${p.totalMark}`),
      sumPoints: ot.sumPoints,
      sumQuestionTotals: ot.sumQuestionTotals
    })
  );

  /* A80：大题级交叉核对 —— Σ(小问给分点) == 大题官方 Total == 封面总分 ⇒ 逐点可答 */
  check(
    'A80 官方总分行：Σ小问给分点 == 大题官方 Total == 封面总分 ⇒ 逐点可答（points）',
    otChk.ok === true && otChk.level === 'points' && otChk.sum === 13,
    JSON.stringify({ ok: otChk.ok, level: otChk.level, sum: otChk.sum, problems: otChk.problems })
  );

  /* A81：对不上封面总分 ⇒ 不可答（判据没有放松） */
  const otBad = checkOfficialTotals(ot, 80);
  check(
    'A81 官方总分行：对不上封面总分 ⇒ 判负（不许猜）',
    otBad.ok === false && otBad.level === 'none' && otBad.problems.length > 0,
    JSON.stringify({ ok: otBad.ok, level: otBad.level, problems: otBad.problems })
  );
}

{
  /* A82：候选计划里 official-totals 段**必须排在 legacy / shared 之后**
   * ⇒ 旧判据仍优先 ⇒ 结构上不可能引入回归。
   * ⚠ 且**恰好 4 个候选**（2 载体 × 2 表头模式）⇒ 多登记一个也算破结构。 */
  const plan = candidatePlan();
  const idxOt = firstIndexOf(plan, 'official-totals', 'legacy');
  const idxMpLegacy = firstIndexOf(plan, 'mark-points', 'legacy');
  const idxLmLegacy = firstIndexOf(plan, 'line-marks', 'legacy');
  const idxMpShared = firstIndexOf(plan, 'mark-points', 'shared');
  const otIdx = plan.map((s, i) => (s.parser === 'official-totals' ? i : -1)).filter((i) => i >= 0);
  /* ⚠ 2026-12-19：判据 X 那一代（stage `level-bands`）排在 official-totals **之后** ⇒
   *   「official-totals 之后不许有别的候选」这条旧口径不再成立；
   *   改成按**代际**核对：official-totals 段恰好 4 个、且整体排在 legacy/shared 两代之后、
   *   同时它自己排在判据 X 那一代之前（代际顺序由 A75 的 `stageOrderOk()` 钉住）。 */
  const otRange = stageRange(plan, 'official-totals');
  const lbRange = stageRange(plan, 'level-bands');
  const legacyRange = stageRange(plan, 'legacy');
  const sharedRange = stageRange(plan, 'shared');
  check(
    'A82 候选计划：official-totals 段恰好 4 个候选，且整体排在 legacy / shared 两代之后、判据 X 那一代之前（零回归的结构保证）',
    idxOt > idxMpLegacy && idxOt > idxLmLegacy && idxOt > idxMpShared &&
      otIdx.length === 4 && otRange.count === 4 &&
      otRange.first > legacyRange.last && otRange.first > sharedRange.last &&
      (lbRange.count === 0 || otRange.last < lbRange.first),
    JSON.stringify({
      idxOt, idxMpLegacy, idxLmLegacy, idxMpShared,
      otCount: otIdx.length, otIdx, otRange, legacyRange, sharedRange, lbRange
    })
  );
}

{
  /* A83：`Total:` 的数字**必须紧邻标签** ——
   * ⚠ 官方正文里到处是 `Total internal reflection at hypotenuse…`（实测 0625/m16/ms42）
   *   ⇒ 若往后找任意含数字的词，会把 `Total for question 5` 误当成官方总分 5
   *   ⇒ 判据只看**紧邻**的那一个词。 */
  const labelRow = line({ text: 'Total: 13', words: [
    { text: 'Total:', x0: 486, x1: 516 },
    { text: '13', x0: 519, x1: 525 }
  ] });
  const farRow = line({ text: 'Total for question 5', words: [
    { text: 'Total', x0: 486, x1: 510 },
    { text: 'for', x0: 515, x1: 528 },
    { text: 'question', x0: 532, x1: 570 },
    { text: '5', x0: 574, x1: 580 }
  ] });
  const closeRow = line({ text: 'Total internal reflection 5', words: [
    { text: 'Total', x0: 113, x1: 138 },
    { text: 'internal', x0: 141, x1: 177 },
    { text: 'reflection', x0: 180, x1: 225 },
    { text: '5', x0: 229, x1: 234 }
  ] });
  check(
    'A83 官方总分行：只认「Total: 标签后紧邻的数字」，正文里的 Total internal… / Total for question 5 不算',
    (officialTotalOfRow(labelRow.words) || {}).total === 13 &&
      officialTotalOfRow(farRow.words) === null &&
      officialTotalOfRow(closeRow.words) === null,
    JSON.stringify({
      label: officialTotalOfRow(labelRow.words),
      far: officialTotalOfRow(farRow.words),
      close: officialTotalOfRow(closeRow.words)
    })
  );
}

{
  /* A84：小问总分的**两个载体**必须各做候选（column 裸数字 / bracket 方括号），
   *   而不是合并成一个启发式（合并会把两种都读到的卷**重复累加**）。 */
  const plan = candidatePlan();
  const otSteps = plan.filter((s) => s.parser === 'official-totals');
  const sources = new Set(otSteps.map((s) => s.partMarkSource));
  check(
    'A84 官方总分行：小问总分的两个载体（column 裸数字 / bracket 方括号）各做候选',
    sources.has('column') && sources.has('bracket') && otSteps.length >= 2,
    JSON.stringify({ count: otSteps.length, sources: [...sources] })
  );
}

{
  /* A85：整题可答形态（`level: 'question'`）——
   *   官方只印了大题级总分、没印小问级 ⇒ 仍可进自评链路（整题给分）。 */
  const qFixture = [
    line({ text: 'Question Answer Mark Guidance', words: [
      { text: 'Question', x0: 68, x1: 100 },
      { text: 'Answer', x0: 117, x1: 160 },
      { text: 'Mark', x0: 489, x1: 514 },
      { text: 'Guidance', x0: 530, x1: 590 }
    ] }),
    line({ text: '1(a) arthropods;', words: [
      { text: '1(a)', x0: 68, x1: 88 },
      { text: 'arthropods;', x0: 117, x1: 172 }
    ] }),
    line({ text: 'Total: 13', words: [
      { text: 'Total:', x0: 486, x1: 516 },
      { text: '13', x0: 519, x1: 525 }
    ] })
  ];
  const qEx = extractOfficialTotals(qFixture, { headerMode: 'legacy', partMarkSource: 'column' });
  const qChk = checkOfficialTotals(qEx, 13);
  check(
    'A85 官方总分行：只有大题级官方总分（没印小问级）⇒ 整题可答（question）',
    qChk.ok === true && qChk.level === 'question' && qChk.sum === 13,
    JSON.stringify({ ok: qChk.ok, level: qChk.level, sum: qChk.sum, problems: qChk.problems })
  );
}

{
  /* A86：大题级交叉核对是**硬判负** ——
   *   夹具刻意让「卷级对账通过、但某个大题的小问合计与官方 Total 矛盾」：
   *     大题 1：小问 1(a)=6，官方 `Total: 7` ⇒ 矛盾（我们的小问切分错了）
   *     大题 2：小问 2(a)=6，官方 `Total: 6` ⇒ 对得上
   *     Σ小问 = 12 == 封面 12（卷级对账**通过**）；Σ大题官方 = 13 ≠ 12
   *   ⇒ 若没有大题级交叉核对，这卷会被当成「逐点可答」放进去（判据被放松）⇒ 必须红。 */
  const contraFixture = [
    line({ text: 'Question Answer Mark Guidance', words: [
      { text: 'Question', x0: 68, x1: 100 },
      { text: 'Answer', x0: 117, x1: 160 },
      { text: 'Mark', x0: 489, x1: 514 },
      { text: 'Guidance', x0: 530, x1: 590 }
    ] }),
    line({ text: '1(a) arthropods; 6', words: [
      { text: '1(a)', x0: 68, x1: 88 },
      { text: 'arthropods;', x0: 117, x1: 172 },
      { text: '6', x0: 519, x1: 525 }
    ] }),
    line({ text: 'Total: 7', words: [
      { text: 'Total:', x0: 486, x1: 516 },
      { text: '7', x0: 519, x1: 525 }
    ] }),
    line({ text: '2(a) insects; 6', words: [
      { text: '2(a)', x0: 68, x1: 88 },
      { text: 'insects;', x0: 117, x1: 172 },
      { text: '6', x0: 519, x1: 525 }
    ] }),
    line({ text: 'Total: 6', words: [
      { text: 'Total:', x0: 486, x1: 516 },
      { text: '6', x0: 519, x1: 525 }
    ] })
  ];
  const contraEx = extractOfficialTotals(contraFixture, { headerMode: 'legacy', partMarkSource: 'column' });
  const contraChk = checkOfficialTotals(contraEx, 12);
  check(
    'A86 官方总分行：大题级交叉核对是硬判负（卷级对账过、但某大题与官方 Total 矛盾 ⇒ 判负）',
    contraChk.ok === false && contraChk.level === 'none' &&
      contraChk.problems.some((p) => /大题/.test(p) && /≠/.test(p)),
    JSON.stringify({
      sumPoints: contraEx.sumPoints,
      sumQuestionTotals: contraEx.sumQuestionTotals,
      ok: contraChk.ok,
      level: contraChk.level,
      problems: contraChk.problems
    })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A87–A95：判据 X（2026-12-19 新增）
 *   · 等级档形态（官方 ms 只印等级档、不印逐点分值）；
 *   · Marks 列「裸数字」判据（档位分值写成 `5 marks` ⇒ 要排除）；
 *   · 噪声规则精确化（`/PUBLISHED/i` 会把正文里提到 published 的行整行丢掉）。
 * ══════════════════════════════════════════════════════════════════════ */

{
  /* A87：Marks 列里「后面紧跟 mark/marks 的裸数字」= **档位分值**，不是小问分值。
   * ⚠ 这是判据 X 的核心开关：`5 marks`（档表）必须被排除，裸 `10`（主表小问满分）必须保留。 */
  const bandRow = line({ text: '5 marks', words: [
    { text: '5', x0: 740, x1: 748 },
    { text: 'marks', x0: 752, x1: 780 }
  ] });
  const plainRow = line({ text: '10', words: [{ text: '10', x0: 765, x1: 777 }] });
  const rangeRow = line({ text: '17–20 marks', words: [
    { text: '17–20', x0: 740, x1: 772 },
    { text: 'marks', x0: 774, x1: 780 }
  ] });
  const markWordRow = line({ text: '5 marks', words: [
    { text: '5', x0: 740, x1: 748 },
    { text: 'marks', x0: 752, x1: 780 }
  ] });
  check(
    'A87 判据 X：Marks 列里后面紧跟 mark/marks 的裸数字是档位分值（要排除）；裸整数保留；区间不算',
    isBandMarkToken(bandRow.words, 0) === true &&
      isBandMarkToken(plainRow.words, 0) === false &&
      isBandMarkToken(rangeRow.words, 0) === false &&
      isBandMarkToken(markWordRow.words, 0) === true,
    JSON.stringify({
      band: isBandMarkToken(bandRow.words, 0),
      plain: isBandMarkToken(plainRow.words, 0),
      range: isBandMarkToken(rangeRow.words, 0),
      last: isBandMarkToken(markWordRow.words, 1)
    })
  );
}

{
  /* A88：噪声规则精确化 —— 默认版把**正文里提到 published 的行**也当噪声丢掉；
   *   精确版只丢**单独一行** `PUBLISHED` 的水印。
   * ⚠ 实测 9093/12 的 `1(a)` 行含 `published in The Sydney Morning` ⇒ 整题读不到。 */
  const loose = noiseRules(false);
  const exact = noiseRules(true);
  const publishedRe = (rules) => rules.find((re) => re.source.toLowerCase().includes('published'));
  const looseRe = publishedRe(loose);
  const exactRe = publishedRe(exact);
  const prose = '1(a) Read the following text, published in The Sydney Morning 10';
  const stamp = 'PUBLISHED';
  check(
    'A88 判据 X：噪声规则精确化 —— 默认版会丢掉正文里提到 published 的行；精确版只丢单独一行 PUBLISHED',
    !!looseRe && !!exactRe &&
      looseRe.test(prose) === true &&
      exactRe.test(prose) === false &&
      exactRe.test(stamp) === true &&
      looseRe.test(stamp) === true,
    JSON.stringify({
      looseProse: looseRe.test(prose),
      exactProse: exactRe.test(prose),
      exactStamp: exactRe.test(stamp),
      looseStamp: looseRe.test(stamp)
    })
  );
}

{
  /* A89：等级档表抽取 —— 档位行的分值上界 = 该档最高分；**档表满分 = 表内上界的最大值**；
   *   **跨页断开的同一张表要合并**（实测 0500/22：Table A 被切成 16 / 7 ⇒ 合并后 16）。 */
  const bandFixture = [
    line({ text: 'Marking criteria for Section A Question 1(a)', words: [
      { text: 'Marking', x0: 62, x1: 105 },
      { text: 'criteria', x0: 108, x1: 144 },
      { text: 'for', x0: 147, x1: 162 },
      { text: 'Section', x0: 165, x1: 205 },
      { text: 'A', x0: 208, x1: 216 },
      { text: 'Question', x0: 219, x1: 267 },
      { text: '1(a)', x0: 270, x1: 289 }
    ] }),
    line({ text: 'marks', words: [{ text: 'marks', x0: 742, x1: 774 }] }),
    line({ text: '5 • Sophisticated expression 13–15', words: [
      { text: '5', x0: 80, x1: 86 },
      { text: '•', x0: 108, x1: 113 },
      { text: 'Sophisticated', x0: 129, x1: 195 },
      { text: 'expression', x0: 198, x1: 255 },
      { text: '13–15', x0: 742, x1: 773 }
    ] }),
    line({ text: '4 • Effective expression 10–12', words: [
      { text: '4', x0: 80, x1: 86 },
      { text: '•', x0: 108, x1: 113 },
      { text: 'Effective', x0: 129, x1: 172 },
      { text: 'expression', x0: 175, x1: 231 },
      { text: '10–12', x0: 742, x1: 773 }
    ] }),
    /* ⚠ **跨页断开**：同一张表被页眉重复印切成两段（第二段只剩低档位） */
    line({ text: 'marks', words: [{ text: 'marks', x0: 742, x1: 774 }], page: 2 }),
    line({ text: '1 • Basic expression 1–3', words: [
      { text: '1', x0: 80, x1: 86 },
      { text: '•', x0: 108, x1: 113 },
      { text: 'Basic', x0: 129, x1: 166 },
      { text: 'expression', x0: 169, x1: 225 },
      { text: '1–3', x0: 742, x1: 773 }
    ], page: 2 }),
    line({ text: '0 • No creditable response 0', words: [
      { text: '0', x0: 80, x1: 86 },
      { text: '•', x0: 108, x1: 113 },
      { text: 'No', x0: 129, x1: 143 },
      { text: 'creditable', x0: 146, x1: 194 },
      { text: 'response', x0: 197, x1: 242 },
      { text: '0', x0: 755, x1: 761 }
    ], page: 2 })
  ];
  const lb = extractLevelBands(bandFixture);
  check(
    'A89 判据 X：等级档表抽取 —— 档表满分 = 档位上界最大值；跨页断开的同一张表要合并',
    lb.blocks.length === 1 &&
      lb.blocks[0].label === '1(a)' &&
      lb.blocks[0].max === 15 &&
      lb.tables.length === 1 &&
      lb.tables[0].rows.length === 4,
    JSON.stringify({
      blocks: lb.blocks.map((b) => ({ label: b.label, max: b.max })),
      tables: lb.tables.map((t) => ({ max: t.max, rows: t.rows.length }))
    })
  );
}

{
  /* A90：等级档卷的**卷级对账** —— Σ(各块满分) == 封面总分 ⇒ 通过；≠ ⇒ 判负（不许猜）。 */
  const lb = extractLevelBands([
    line({ text: 'Marking criteria for Section A Question 1', words: [
      { text: 'Marking', x0: 50, x1: 92 },
      { text: 'criteria', x0: 95, x1: 132 },
      { text: 'for', x0: 135, x1: 149 },
      { text: 'Section', x0: 152, x1: 192 },
      { text: 'A', x0: 195, x1: 203 },
      { text: 'Question', x0: 206, x1: 254 },
      { text: '1', x0: 257, x1: 263 }
    ] }),
    line({ text: 'Level Marks Description', words: [
      { text: 'Level', x0: 78, x1: 106 },
      { text: 'Marks', x0: 133, x1: 165 },
      { text: 'Description', x0: 338, x1: 399 }
    ] }),
    line({ text: '6 22–25 Highly effective style', words: [
      { text: '6', x0: 89, x1: 95 },
      { text: '22–25', x0: 134, x1: 164 },
      { text: 'Highly', x0: 183, x1: 220 }
    ] }),
    line({ text: '0 0 No creditable content.', words: [
      { text: '0', x0: 89, x1: 95 },
      { text: '0', x0: 111, x1: 117 },
      { text: 'No', x0: 133, x1: 147 }
    ] })
  ]);
  const okChk = checkLevelBandTotals(lb, 25);
  const badChk = checkLevelBandTotals(lb, 80);
  check(
    'A90 判据 X：等级档卷的卷级对账 —— Σ(各块满分) == 封面总分才放行；≠ 一律判负',
    okChk.ok === true && okChk.sum === 25 &&
      badChk.ok === false && badChk.problems.some((p) => /≠/.test(p)),
    JSON.stringify({ ok: okChk.ok, sum: okChk.sum, badOk: badChk.ok, badProblems: badChk.problems })
  );
}

{
  /* A91：块标题里的**题号**抽取 —— `1(a)` / `2,3,4`（多题共用一套档、任选一题）。 */
  check(
    'A91 判据 X：块标题里的题号抽取（1(a) / 多题 2,3,4）',
    questionLabelOf('Section A Question 1(a)') === '1(a)' &&
      questionLabelOf('Section B Question 2, Question 3 and Question 4') === '2,3,4' &&
      questionLabelOf('Section B') === '',
    JSON.stringify({
      a: questionLabelOf('Section A Question 1(a)'),
      b: questionLabelOf('Section B Question 2, Question 3 and Question 4'),
      c: questionLabelOf('Section B')
    })
  );
}

{
  /* A92：档位分值 token 的上下界 —— `13–15` ⇒ 上界 15；`0` ⇒ 0。 */
  check(
    'A92 判据 X：档位分值 token 的上下界（区间取上界）',
    bandUpper('13–15') === 15 && bandLower('13–15') === 13 &&
      bandUpper('0') === 0 && bandLower('0') === 0 &&
      bandUpper('5 marks') === 5,
    JSON.stringify({ hi: bandUpper('13–15'), lo: bandLower('13–15'), zero: bandUpper('0'), m: bandUpper('5 marks') })
  );
}

{
  /* A93：`bare-marks` 候选真的**排除档位分值** —— 主表小问满分 10 + 档表 `5 marks`
   *   ⇒ Σ 必须是 10（不是 15）。默认（不开开关）⇒ 15。 */
  const bareFixture = [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 68, x1: 115 },
      { text: 'Answer', x0: 408, x1: 448 },
      { text: 'Marks', x0: 742, x1: 773 }
    ] }),
    line({ text: '1(a) some answer 10', words: [
      { text: '1(a)', x0: 82, x1: 101 },
      { text: 'some', x0: 129, x1: 160 },
      { text: 'answer', x0: 163, x1: 200 },
      { text: '10', x0: 765, x1: 777 }
    ] }),
    line({ text: '5 marks', words: [
      { text: '5', x0: 738, x1: 746 },
      { text: 'marks', x0: 750, x1: 777 }
    ] })
  ];
  const withBand = extractLineMarkPoints(bareFixture, { headerMode: 'legacy', marksLeftGap: 6 });
  const withoutBand = extractLineMarkPoints(bareFixture, {
    headerMode: 'legacy',
    marksLeftGap: 6,
    excludeMarkWord: true
  });
  const sumOf = (ex) => ex.parts.reduce((a, p) => a + (p.totalMark || 0), 0);
  check(
    'A93 判据 X：bare-marks 开关真的排除档位分值（Σ 从 15 变 10）',
    sumOf(withBand) === 15 && sumOf(withoutBand) === 10,
    JSON.stringify({ withBand: sumOf(withBand), withoutBand: sumOf(withoutBand) })
  );
}

{
  /* A94：等级档候选真的能**产出 ok 的候选**（单元满分之和 == 封面总分），
   *   且自评形态是**整题给分**（官方只印到档位、没印逐点分值 ⇒ 不许编给分点）。 */
  const lbFixture = [
    line({ text: 'Marking criteria for Section A Question 1', words: [
      { text: 'Marking', x0: 50, x1: 92 },
      { text: 'criteria', x0: 95, x1: 132 },
      { text: 'for', x0: 135, x1: 149 },
      { text: 'Section', x0: 152, x1: 192 },
      { text: 'A', x0: 195, x1: 203 },
      { text: 'Question', x0: 206, x1: 254 },
      { text: '1', x0: 257, x1: 263 }
    ] }),
    line({ text: 'Level Marks Description', words: [
      { text: 'Level', x0: 78, x1: 106 },
      { text: 'Marks', x0: 133, x1: 165 },
      { text: 'Description', x0: 338, x1: 399 }
    ] }),
    line({ text: '6 22–25 Highly effective style', words: [
      { text: '6', x0: 89, x1: 95 },
      { text: '22–25', x0: 134, x1: 164 },
      { text: 'Highly', x0: 183, x1: 220 }
    ] }),
    line({ text: '0 0 No creditable content.', words: [
      { text: '0', x0: 89, x1: 95 },
      { text: '0', x0: 111, x1: 117 },
      { text: 'No', x0: 133, x1: 147 }
    ] })
  ];
  const lbCand = buildCandidate(
    { parser: 'level-bands', headerMode: null, variant: 'level-bands' },
    lbFixture,
    25
  );
  const c = lbCand.candidate;
  check(
    'A94 判据 X：等级档候选能产出 ok 的候选（整题给分形态，不编给分点）',
    !!c && c.ok === true && c.mode === 'level-bands' && c.sum === 25 &&
      c.parts === 1 && c.unitLevel === 'question' &&
      Array.isArray(c.detailParts) && c.detailParts.length === 1 &&
      c.detailParts[0].points.length === 0,
    JSON.stringify({
      ok: c && c.ok, mode: c && c.mode, sum: c && c.sum, parts: c && c.parts,
      unitLevel: c && c.unitLevel,
      detailPoints: c && c.detailParts ? c.detailParts[0].points.length : null
    })
  );
}

{
  /* A95：判据 X 那一代必须**整体排在 official-totals 之后**（零回归的结构保证）。
   * ⚠ 2026-12-19（判据 Y）：新增了更靠后的一代（part-titles）⇒
   *   「level-bands 必须是最后一代」这条**不再成立**
   *   ⇒ 断言改成盯**代际相对顺序**这个不变量（谁在前谁在后），而不是盯「谁是最后」。 */
  const plan = candidatePlan();
  const lbRange = stageRange(plan, 'level-bands');
  const otRange = stageRange(plan, 'official-totals');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A95 判据 X：判据 X 那一代整体排在 official-totals 之后（代际顺序不变量）',
    order.ok && lbRange.count > 0 && otRange.last < lbRange.first,
    JSON.stringify({ lbRange, otRange, total: plan.length, orderOk: order.ok })
  );
}

{
  /* A96：噪声精确化**真的接进抽取器**（不只是 `noiseRules()` 这个纯函数本身）——
   *   夹具的正文行里含 `published`（实测 9093/12 的 `1(a)` 行）：
   *   默认口径整行被丢 ⇒ 小问读不到；精确化后读得到。 */
  const pubFixture = [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 68, x1: 115 },
      { text: 'Answer', x0: 408, x1: 448 },
      { text: 'Marks', x0: 742, x1: 773 }
    ] }),
    line({ text: '1(a) an article published in The Sydney Morning 10', words: [
      { text: '1(a)', x0: 82, x1: 101 },
      { text: 'an', x0: 129, x1: 145 },
      { text: 'article', x0: 148, x1: 185 },
      { text: 'published', x0: 188, x1: 245 },
      { text: 'in', x0: 248, x1: 258 },
      { text: 'The', x0: 261, x1: 281 },
      { text: 'Sydney', x0: 284, x1: 323 },
      { text: 'Morning', x0: 326, x1: 370 },
      { text: '10', x0: 765, x1: 777 }
    ] })
  ];
  const looseEx = extractLineMarkPoints(pubFixture, { headerMode: 'legacy', marksLeftGap: 6 });
  const exactEx = extractLineMarkPoints(pubFixture, {
    headerMode: 'legacy',
    marksLeftGap: 6,
    noisePublishedExact: true
  });
  const sumOf = (ex) => ex.parts.reduce((a, p) => a + (p.totalMark || 0), 0);
  check(
    'A96 判据 X：噪声精确化真的接进抽取器（含 published 的正文行，默认丢 / 精确化后读得到）',
    sumOf(looseEx) === 0 && sumOf(exactEx) === 10,
    JSON.stringify({ loose: sumOf(looseEx), exact: sumOf(exactEx) })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A97–A104：判据 Y（2026-12-19 新增）—— **Part 明写满分**形态
 *   · 官方 ms 把每个 Part 的满分直接印在标题里（`Part (a) – Commentary (maximum 15 marks)`），
 *     既没有 `Question/Answer/Marks` 表头，也没有逐点分值
 *     ⇒ 前面所有解析器都读不到任何分值 ⇒ 整族落在缺口里。
 *   · 判据：每题满分 P = Σ(各 Part 满分)；题数 N = ms 明写的题数，或由**官方每题分值**反推；
 *     **对账**：P × N == 封面官方总分。
 * ══════════════════════════════════════════════════════════════════════ */

/** Part 明写满分形态的夹具（两栏交错也要能用 ⇒ 只看行文本）。 */
function partTitleFixture(extra = []) {
  return [
    line({ text: 'Each question is marked out of 25 using the following tables.', words: [{ text: 'Each' }] }),
    line({ text: 'Part (a) – Commentary (maximum 15 marks)', words: [{ text: 'Part' }] }),
    line({ text: 'Part (b) – Directed Writing (maximum 10 marks)', words: [{ text: 'Part' }] }),
    ...extra
  ];
}

{
  /* A97：Part 明细 + 每题满分 + **明写题数**。 */
  const fx = partTitleFixture([line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })]);
  const ex = extractPartTitles(fx);
  check(
    'A97 判据 Y：Part 明写满分读得到（每题满分 = Σ 各 Part；明写题数也读得到）',
    ex.parts.length === 2 && ex.perQuestion === 25 && ex.answerCount === 2 &&
      ex.parts[0].label === 'Part (a)' && ex.parts[0].max === 15 && ex.parts[1].max === 10,
    JSON.stringify({ parts: ex.parts, perQuestion: ex.perQuestion, answerCount: ex.answerCount })
  );
}

{
  /* A98：对账通过才放行（Σ == 封面总分）。 */
  const fx = partTitleFixture([line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })]);
  const chk = checkPartTitleTotals(extractPartTitles(fx), 50);
  check(
    'A98 判据 Y：每题满分 × 题数 == 封面总分 ⇒ 放行',
    chk.ok === true && chk.count === 2 && chk.sum === 50 && chk.problems.length === 0,
    JSON.stringify(chk)
  );
}

{
  /* A99：对不上封面总分 ⇒ **判负**（判据不能放松）。
   * ⚠ 夹具**刻意不含**「每题 25 分」那句 ⇒ 让**卷级对账**成为唯一拦截点
   *   （否则会被「明写题数 × 官方每题分值」的矛盾检查提前拦下 ⇒
   *   「对账失效」那条变异就打不红这条断言）。 */
  const fx = [
    line({ text: 'Part (a) – Commentary (maximum 15 marks)', words: [{ text: 'Part' }] }),
    line({ text: 'Part (b) – Directed Writing (maximum 10 marks)', words: [{ text: 'Part' }] }),
    line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })
  ];
  const chk = checkPartTitleTotals(extractPartTitles(fx), 40);
  check(
    'A99 判据 Y：与封面总分对不上 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A100：题数可由**官方每题分值**反推（没有明写题数时）。 */
  const fx = partTitleFixture([line({ text: 'Each answer is marked out of a total of 25.', words: [{ text: 'Each' }] })]);
  const ex = extractPartTitles(fx);
  const chk = checkPartTitleTotals(ex, 50);
  check(
    'A100 判据 Y：题数可由官方每题分值反推（封面 50 ÷ 每题 25 = 2 题）',
    ex.answerCount === null && ex.eachOut === 25 && chk.ok === true && chk.count === 2,
    JSON.stringify({ eachOut: ex.eachOut, answerCount: ex.answerCount, chk })
  );
}

{
  /* A101：明写题数与官方每题分值**互相矛盾** ⇒ 判负（不能挑一个信）。 */
  const fx = partTitleFixture([
    line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] }),
    line({ text: 'Each answer is marked out of a total of 20.', words: [{ text: 'Each' }] })
  ]);
  const chk = checkPartTitleTotals(extractPartTitles(fx), 50);
  check(
    'A101 判据 Y：明写题数与官方每题分值矛盾 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A102：没有 Part 明细 ⇒ 判负（不许拿别的形态凑）。 */
  const chk = checkPartTitleTotals(extractPartTitles([line({ text: 'nothing here', words: [{ text: 'nothing' }] })]), 50);
  check(
    'A102 判据 Y：读不到 Part 明细 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A103：候选 `part-titles` 真的能产出 ok 的候选（**整题给分**形态，不编给分点）。 */
  const fx = partTitleFixture([line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })]);
  const cand = buildCandidate({ parser: 'part-titles', headerMode: null, variant: 'part-titles' }, fx, 50).candidate;
  check(
    'A103 判据 Y：part-titles 候选能产出 ok 的候选（整题给分形态：单元 2 个、各 25 分、无给分点）',
    !!cand && cand.ok === true && cand.mode === 'part-titles' && cand.sum === 50 &&
      cand.parts === 2 && cand.unitLevel === 'question' &&
      Array.isArray(cand.detailParts) && cand.detailParts.length === 2 &&
      cand.detailParts.every((p) => p.points.length === 0) &&
      cand.detailParts[0].totalMark === 25 && cand.detailParts[1].totalMark === 25,
    JSON.stringify({
      ok: cand && cand.ok, mode: cand && cand.mode, sum: cand && cand.sum, parts: cand && cand.parts,
      unitLevel: cand && cand.unitLevel,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark, pts: p.points.length })) : null
    })
  );
}

{
  /* A104：判据 Y 那一代必须**整体排在 level-bands 之后**（代际相对顺序不变量）。
   * ⚠ 2026-12-19（判据 Z）：又新增了更靠后的一代（band-per-question）⇒
   *   「判别 Y 必须是最后一代」不再成立 ⇒ 断言改成盯**相对顺序**。 */
  const plan = candidatePlan();
  const yRange = stageRange(plan, 'part-titles');
  const lbRange = stageRange(plan, 'level-bands');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A104 判据 Y：判据 Y 那一代整体排在 level-bands 之后（代际顺序不变量）',
    order.ok && yRange.count > 0 && lbRange.last < yRange.first,
    JSON.stringify({ yRange, lbRange, total: plan.length, orderOk: order.ok })
  );
}


{
  /* A105：**反推路径**下也必须判负（题数由官方每题分值反推时，对账照样要拦住）。
   *   构造：官方明写「每题 30 分」、封面 60 ⇒ 反推 2 题；
   *   但 Part 明细求和是 25 ⇒ 每题满分 25 × 2 = 50 ≠ 封面 60 ⇒ 必须判负。
   *   （A99 守的是「明写题数」那条路径 ⇒ 两条路径都要守。） */
  const fx = [
    line({ text: 'Part (a) – Commentary (maximum 15 marks)', words: [{ text: 'Part' }] }),
    line({ text: 'Part (b) – Directed Writing (maximum 10 marks)', words: [{ text: 'Part' }] }),
    line({ text: 'Each answer is marked out of a total of 30.', words: [{ text: 'Each' }] })
  ];
  const ex = extractPartTitles(fx);
  const chk = checkPartTitleTotals(ex, 60);
  check(
    'A105 判据 Y：反推路径下每题满分 × 题数 ≠ 封面总分 ⇒ 判负',
    ex.answerCount === null && ex.eachOuts.length === 1 && ex.eachOuts[0] === 30 &&
      ex.perQuestion === 25 && chk.ok === false && chk.problems.length > 0,
    JSON.stringify({ answerCount: ex.answerCount, eachOuts: ex.eachOuts, perQuestion: ex.perQuestion, chk })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A106–A113：判据 Z（2026-12-19 新增）—— **Band 档表 + 官方每题满分明写**
 *   · 官方 ms 只有档位表（`Band 1 22–25` …）+ 一句 `Each piece of writing is marked out of 25 marks`
 *     （句子**跨行断开**），既没有 `Marking criteria for …` 块标题（判据 X 不认），
 *     也没有 Part 标题（判据 Y 不认）。
 *   · 判据：每题满分 P = 官方满分句；档表上界 == P；题数 = 明写或 封面 ÷ P；对账 P × N == 封面总分。
 * ══════════════════════════════════════════════════════════════════════ */

/** 判据 Z 的夹具：满分句**刻意跨两行断开**（与实测一致）。 */
function bandPerQuestionFixture(extra = []) {
  return [
    line({ text: 'Band 1 22–25 Band 1 22–25 Wide range of language', words: [{ text: 'Band' }, { text: '1' }, { text: '22–25' }] }),
    line({ text: 'Band 2 18–21', words: [{ text: 'Band' }, { text: '2' }, { text: '18–21' }] }),
    line({ text: 'Band 7 0–1', words: [{ text: 'Band' }, { text: '7' }, { text: '0–1' }] }),
    line({ text: 'Candidates answer two questions: one from Section A and one from Section B. Each piece of writing', words: [{ text: 'Candidates' }] }),
    line({ text: 'is marked out of 25 marks, in accordance with the general marking criteria.', words: [{ text: 'is' }] }),
    ...extra
  ];
}

{
  /* A106：跨行断开的官方满分句 / 明写题数要能读到；档表上界 = 25。 */
  const ex = extractBandPerQuestion(bandPerQuestionFixture());
  check(
    'A106 判据 Z：跨行断开的官方满分句与明写题数读得到（perQuestion 25 / answerCount 2 / bandMax 25）',
    ex.perQuestion === 25 && ex.answerCount === 2 && ex.bandMax === 25 && ex.bandRows === 3,
    JSON.stringify({ perQuestion: ex.perQuestion, answerCount: ex.answerCount, bandMax: ex.bandMax, bandRows: ex.bandRows })
  );
}

{
  /* A107：对账通过（25 × 2 == 50）⇒ 放行。 */
  const chk = checkBandPerQuestion(extractBandPerQuestion(bandPerQuestionFixture()), 50);
  check(
    'A107 判据 Z：每题满分 × 题数 == 封面总分 ⇒ 放行',
    chk.ok === true && chk.count === 2 && chk.sum === 50 && chk.problems.length === 0,
    JSON.stringify(chk)
  );
}

{
  /* A108：对不上封面总分 ⇒ 判负。 */
  const chk = checkBandPerQuestion(extractBandPerQuestion(bandPerQuestionFixture()), 40);
  check(
    'A108 判据 Z：与封面总分对不上 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A109：档表上界与官方每题满分矛盾 ⇒ 判负（不挑一个信）。 */
  const fx = [
    line({ text: 'Band 1 13–15', words: [{ text: 'Band' }] }),
    line({ text: 'Band 2 10–12', words: [{ text: 'Band' }] }),
    line({ text: 'Each piece of writing is marked out of 25 marks.', words: [{ text: 'Each' }] }),
    line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })
  ];
  const ex = extractBandPerQuestion(fx);
  const chk = checkBandPerQuestion(ex, 50);
  check(
    'A109 判据 Z：档表上界（15）与官方每题满分（25）矛盾 ⇒ 判负',
    ex.bandMax === 15 && ex.perQuestion === 25 && chk.ok === false && chk.problems.length > 0,
    JSON.stringify({ bandMax: ex.bandMax, perQuestion: ex.perQuestion, chk })
  );
}

{
  /* A110：没有官方满分句 ⇒ 判负。 */
  const fx = [
    line({ text: 'Band 1 22–25', words: [{ text: 'Band' }] }),
    line({ text: 'Candidates answer two questions.', words: [{ text: 'Candidates' }] })
  ];
  const ex = extractBandPerQuestion(fx);
  const chk = checkBandPerQuestion(ex, 50);
  check(
    'A110 判据 Z：读不到官方满分句 ⇒ 判负',
    ex.perQuestion === null && chk.ok === false && chk.problems.length > 0,
    JSON.stringify({ perQuestion: ex.perQuestion, chk })
  );
}

{
  /* A111：题数没有明写 ⇒ 由每题满分反推（封面 50 ÷ 25 = 2）。 */
  const fx = [
    line({ text: 'Band 1 22–25', words: [{ text: 'Band' }] }),
    line({ text: 'Band 7 0–1', words: [{ text: 'Band' }] }),
    line({ text: 'Each composition is marked out of 25 marks, in accordance with the following general marking', words: [{ text: 'Each' }] })
  ];
  const ex = extractBandPerQuestion(fx);
  const chk = checkBandPerQuestion(ex, 50);
  check(
    'A111 判据 Z：题数没有明写 ⇒ 由官方每题满分反推（50 ÷ 25 = 2）',
    ex.answerCount === null && ex.perQuestion === 25 && chk.ok === true && chk.count === 2,
    JSON.stringify({ answerCount: ex.answerCount, perQuestion: ex.perQuestion, chk })
  );
}

{
  /* A112：候选 `band-per-question` 真的能产出 ok 的候选（整题给分形态，不编给分点）。 */
  const cand = buildCandidate({ parser: 'band-per-question', headerMode: null, variant: 'band-per-question' }, bandPerQuestionFixture(), 50).candidate;
  check(
    'A112 判据 Z：band-per-question 候选产出 ok 的候选（整题给分：2 单元 × 25 分、无给分点）',
    !!cand && cand.ok === true && cand.mode === 'band-per-question' && cand.sum === 50 &&
      cand.parts === 2 && cand.unitLevel === 'question' &&
      Array.isArray(cand.detailParts) && cand.detailParts.length === 2 &&
      cand.detailParts.every((p) => p.points.length === 0 && p.totalMark === 25),
    JSON.stringify({
      ok: cand && cand.ok, mode: cand && cand.mode, sum: cand && cand.sum, parts: cand && cand.parts,
      unitLevel: cand && cand.unitLevel,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark, pts: p.points.length })) : null
    })
  );
}

{
  /* A113：判据 Z 那一代必须**整体排在 part-titles 之后**（代际相对顺序不变量）。
   * ⚠ 2026-12-20（判据 W）：又新增了更靠后的一代（official-total-rows）⇒
   *   「判据 Z 必须是最后一代」这条**不再成立**
   *   ⇒ 断言改成盯**代际相对顺序**这个不变量（谁在前谁在后），而不是盯「谁是最后」。 */
  const plan = candidatePlan();
  const zRange = stageRange(plan, 'band-per-question');
  const yRange = stageRange(plan, 'part-titles');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A113 判据 Z：判据 Z 那一代整体排在 part-titles 之后',
    order.ok && zRange.count > 0 && yRange.last < zRange.first,
    JSON.stringify({ zRange, yRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A114–A121：判据 W（2026-12-20 新增）—— **官方题级总分**（`[Total: N]`）
 *   · 官方 ms 把**每个大题的官方总分直接印成一行**（`[Total: 9]` / `[Total: 16]` …），
 *     而行内的 `[N]` 是**小问分值** ⇒ 前面所有解析器把两者混算
 *     ⇒ Σ 翻倍（实测 0610/s15/ms23：行内 Σ=160 = 2×80）或小问归属全错
 *     ⇒ 整族判负（实测 9700/42、0610/62、0625/32 等 42 份可由此放行）。
 *   · 判据：剔除等于**封面总分**的那一条（卷级总分）后，
 *     Σ(题级总分) == 封面官方总分，且题级总分至少 2 条（凑得出可评分单元集）。
 * ══════════════════════════════════════════════════════════════════════ */

/** 判据 W 的夹具：官方 ms 印 `[Total: N]` 题级总分，行内 `[N]` 是小问分值。 */
function officialTotalRowsFixture() {
  return [
    line({ text: '1 (a) (i) light intensity ; [1]', words: [{ text: '1' }, { text: '(a)' }] }),
    line({ text: '[Total: 9]', words: [{ text: '[Total:' }] }),
    line({ text: '2 (a) 1 ferrets feed on, prairie dogs', words: [{ text: '2' }] }),
    line({ text: '[Total: 16]', words: [{ text: '[Total:' }] })
  ];
}

{
  /* A114：`[Total: N]` 行读得到（条数、顺序、数字都对）。 */
  const ex = extractOfficialTotalRows(officialTotalRowsFixture());
  check(
    'A114 判据 W：官方题级总分行读得到（2 条：9 / 16，Σ=25）',
    ex.rows.length === 2 && ex.rows[0].totalMark === 9 && ex.rows[1].totalMark === 16 && ex.sum === 25,
    JSON.stringify({ rows: ex.rows, sum: ex.sum })
  );
}

{
  /* A115：Σ(题级总分) == 封面总分 ⇒ 放行；单元标签是**顺序号** `1`…`N`。 */
  const chk = checkOfficialTotalRows(extractOfficialTotalRows(officialTotalRowsFixture()), 25);
  check(
    'A115 判据 W：Σ(官方题级总分) == 封面总分 ⇒ 放行（单元标签 1…N）',
    chk.ok === true && chk.sum === 25 && chk.units.length === 2 &&
      chk.units[0].no === '1' && chk.units[1].no === '2' && chk.problems.length === 0,
    JSON.stringify(chk)
  );
}

{
  /* A116：等于**封面总分**的那一条是**卷级总分** ⇒ 剔除（实测 0610/s15/ms23 末尾的 `[Total: 80]`）。 */
  const fx = [...officialTotalRowsFixture(), line({ text: '[Total: 25]', words: [{ text: '[Total:' }] })];
  const chk = checkOfficialTotalRows(extractOfficialTotalRows(fx), 25);
  check(
    'A116 判据 W：等于封面总分的那条判为卷级总分并剔除（其余仍放行）',
    chk.ok === true && chk.droppedPaperTotals === 1 && chk.units.length === 2 && chk.sum === 25,
    JSON.stringify(chk)
  );
}

{
  /* A117：Σ 对不上封面总分 ⇒ 判负。 */
  const chk = checkOfficialTotalRows(extractOfficialTotalRows(officialTotalRowsFixture()), 40);
  check(
    'A117 判据 W：Σ(官方题级总分) ≠ 封面总分 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A118：唯一那条题级总分**等于封面总分** ⇒ 判为**卷级总分**剔除 ⇒ 没有可评分单元 ⇒ 判负。 */
  const fx = [line({ text: '[Total: 40]', words: [{ text: '[Total:' }] })];
  const chk = checkOfficialTotalRows(extractOfficialTotalRows(fx), 40);
  check(
    'A118 判据 W：唯一那条题级总分等于封面总分 ⇒ 判为卷级总分剔除 ⇒ 无可评分单元 ⇒ 判负',
    chk.ok === false && chk.units.length === 0 && chk.droppedPaperTotals === 1 && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A119：读不到任何 `[Total: N]` ⇒ 判负。 */
  const fx = [line({ text: 'no official totals in this mark scheme', words: [{ text: 'no' }] })];
  const chk = checkOfficialTotalRows(extractOfficialTotalRows(fx), 40);
  check(
    'A119 判据 W：读不到官方题级总分 ⇒ 判负',
    chk.ok === false && chk.units.length === 0 && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A120：候选 `official-total-rows` 真的能产出 ok 的候选（整题给分形态，不编给分点）。 */
  const cand = buildCandidate(
    { parser: 'official-total-rows', headerMode: null, variant: 'official-total-rows' },
    officialTotalRowsFixture(),
    25
  ).candidate;
  check(
    'A120 判据 W：official-total-rows 候选产出 ok 的候选（整题给分：2 单元、无给分点）',
    !!cand && cand.ok === true && cand.mode === 'official-total-rows' && cand.sum === 25 &&
      cand.parts === 2 && cand.unitLevel === 'question' &&
      Array.isArray(cand.detailParts) && cand.detailParts.length === 2 &&
      cand.detailParts.every((p) => p.points.length === 0 && p.totalMark > 0),
    JSON.stringify({
      ok: cand && cand.ok,
      mode: cand && cand.mode,
      sum: cand && cand.sum,
      parts: cand && cand.parts,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark, pts: p.points.length })) : null
    })
  );
}

{
  /* A121：判据 W 那一代必须**整体排在 band-per-question 之后**（代际相对顺序不变量）。
   * ⚠ 2026-12-20（判据 V）：又新增了更靠后的一代（bracket-inline-v2）⇒
   *   「判据 W 必须是最后一代」这条**不再成立**
   *   ⇒ 断言改成盯**代际相对顺序**这个不变量（谁在前谁在后），而不是盯「谁是最后」。 */
  const plan = candidatePlan();
  const wRange = stageRange(plan, 'official-total-rows');
  const zRange = stageRange(plan, 'band-per-question');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A121 判据 W：判据 W 那一代整体排在 band-per-question 之后',
    order.ok && wRange.count > 0 && zRange.last < wRange.first,
    JSON.stringify({ wRange, zRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A122–A130：判据 V（2026-12-20 新增）—— **行内方括号分值（v2 修正版）**
 *   bracket-inline 族的「小问没读到分值」多为**归属错**：分值读到了（卷级 Σ 已等于封面总分），
 *   却挂到了错的小问上。三处根因：
 *     ① 字母段没有重置罗马段（`(b)` 跟在 `1(a)(iii)` 之后 ⇒ 被拼成 `1(b)(iii)`）；
 *     ② 多字母括号组（官方笔误 `(so)`）是噪声 ⇒ 造出假小问并吃掉分值；
 *     ③ 题头行自己不带分值 ⇒ 它是**分组标题**（容器），不是独立给分单元；
 *     ④ `[Total: N]` 是题级总分，不是小问分值 ⇒ 累加会让 Σ 翻倍。
 * ══════════════════════════════════════════════════════════════════════ */

/** 判据 V 的夹具（按实测 0610/s15/ms62 的形态造）。 */
function bracketV2Fixture() {
  return [
    line({
      text: '1 (a) (i) table drawn ; [4]',
      words: [{ text: '1' }, { text: '(a)' }, { text: '(i)' }, { text: 'table' }, { text: 'drawn' }, { text: ';' }, { text: '[4]' }]
    }),
    line({
      text: '(ii) (mean 10mm) 72 (s) ; [1]',
      words: [{ text: '(ii)' }, { text: '(mean' }, { text: '10mm)' }, { text: '72' }, { text: '(s)' }, { text: ';' }, { text: '[1]' }]
    }),
    line({
      text: '(iii) larger leaf size is faster ; [1]',
      words: [{ text: '(iii)' }, { text: 'larger' }, { text: 'leaf' }, { text: 'is' }, { text: 'faster' }, { text: ';' }, { text: '[1]' }]
    }),
    line({
      text: '(b) oxygen is produced ; max [2]',
      words: [{ text: '(b)' }, { text: 'oxygen' }, { text: 'is' }, { text: 'produced' }, { text: ';' }, { text: 'max' }, { text: '[2]' }]
    }),
    line({
      text: '(c) either: quicker as there is more cut edge ;',
      words: [{ text: '(c)' }, { text: 'either:' }, { text: 'quicker' }, { text: ';' }]
    }),
    line({
      text: '(so) has more catalase exposed to peroxide ;',
      words: [{ text: '(so)' }, { text: 'has' }, { text: 'more' }, { text: 'catalase' }, { text: ';' }]
    }),
    line({
      text: 'max [2]',
      words: [{ text: 'max' }, { text: '[2]' }]
    }),
    line({
      text: '(d) (i) amount of hydrogen ; max [1]',
      words: [{ text: '(d)' }, { text: '(i)' }, { text: 'amount' }, { text: 'of' }, { text: 'hydrogen' }, { text: ';' }, { text: 'max' }, { text: '[1]' }]
    }),
    line({ text: '2', words: [{ text: '2' }] }),
    line({
      text: '2(a) any value ; [3]',
      words: [{ text: '2(a)' }, { text: 'any' }, { text: 'value' }, { text: ';' }, { text: '[3]' }]
    })
  ];
}

{
  /* A122：字母段**重置**罗马段 ⇒ `(b)` 跟在 `1(a)(iii)` 之后得到 `1(b)`（不是 `1(b)(iii)`）。 */
  const merged = mergePartTokensV2('1(a)(iii)', ['(b)']);
  check(
    'A122 判据 V：字母段重置罗马段（`(b)` 跟在 `1(a)(iii)` 之后 ⇒ `1(b)`）',
    merged === '1(b)',
    JSON.stringify({ merged })
  );
}

{
  /* A123：多字母且非罗马段的括号组（官方笔误 `(so)`）是**噪声** ⇒ 忽略（当前小问不变）。 */
  const merged = mergePartTokensV2('1(c)', ['(so)']);
  check(
    'A123 判据 V：多字母噪声 `(so)` 被忽略（当前小问不变）',
    merged === '1(c)',
    JSON.stringify({ merged })
  );
}

{
  /* A124：容器小问（自身无分值且是别的小问号的前缀）不算独立给分单元。 */
  const ex = parseBracketInlineV2(bracketV2Fixture());
  const nos = ex.parts.map((p) => p.no);
  check(
    'A124 判据 V：容器小问（无分值的题头行）被剔除，其余小问都在',
    ex.containers.length === 1 && ex.containers[0] === '2' && !nos.includes('2') &&
      nos.includes('2(a)') && nos.includes('1(b)'),
    JSON.stringify({ containers: ex.containers, nos })
  );
}

{
  /* A125：v2 解析出的分值归属正确 + Σ 对得上封面 ⇒ 判正。 */
  const ex = parseBracketInlineV2(bracketV2Fixture());
  const chk = checkBracketInlineV2(ex, 14);
  const byNo = new Map(ex.parts.map((p) => [p.no, p.totalMark]));
  check(
    'A125 判据 V：分值归属正确（`1(b)`=2、`1(c)`=2、`2(a)`=3）且 Σ == 封面 ⇒ 判正',
    chk.ok === true && chk.sum === 14 && ex.parts.length === 7 &&
      byNo.get('1(b)') === 2 && byNo.get('1(c)') === 2 && byNo.get('2(a)') === 3 &&
      !byNo.has('1(b)(iii)') && !byNo.has('1(so)(iii)'),
    JSON.stringify({ sum: chk.sum, parts: ex.parts.map((p) => ({ no: p.no, totalMark: p.totalMark })), chk })
  );
}

{
  /* A126：Σ 对不上封面总分 ⇒ 判负。 */
  const chk = checkBracketInlineV2(parseBracketInlineV2(bracketV2Fixture()), 20);
  check(
    'A126 判据 V：Σ ≠ 封面总分 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A127：有小问没读到分值 ⇒ 判负。 */
  const fx = bracketV2Fixture().filter((l) => !String(l.text).includes('[3]'));
  const chk = checkBracketInlineV2(parseBracketInlineV2(fx), 11);
  check(
    'A127 判据 V：有小问没读到分值 ⇒ 判负',
    chk.ok === false && chk.problems.length > 0,
    JSON.stringify(chk)
  );
}

{
  /* A128：`[Total: N]` 是**题级总分**，不是小问分值 ⇒ 不计入 Σ。
   * ⚠ 2026-12-20：保证来自**方括号分值模式本身**（`[` 后必须紧跟数字 ⇒ `[Total: 14]` 匹配不上），
   *   解析器里那条显式跳过分支已被证明是数学上冗余的 ⇒ 已删除（行为不变）。
   *   ⇒ 对应变异改成「方括号模式放宽到也认 `[Total: 14]`」⇒ 本断言必须红。 */
  const fx = [...bracketV2Fixture(), line({ text: '[Total: 14]', words: [{ text: '[Total:' }, { text: '14]' }] })];
  const ex = parseBracketInlineV2(fx);
  const chk = checkBracketInlineV2(ex, 14);
  check(
    'A128 判据 V：`[Total: N]` 行不计入小问分值（Σ 仍是 14，不是 28）',
    chk.sum === 14 && chk.ok === true,
    JSON.stringify({ sum: chk.sum, ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A129：候选 `bracket-inline-v2` 真的能产出 ok 的候选（逐行一个分值、code 为空）。 */
  const cand = buildCandidate(
    { parser: 'bracket-inline-v2', headerMode: null, variant: 'bracket-inline-v2' },
    bracketV2Fixture(),
    14
  ).candidate;
  check(
    'A129 判据 V：bracket-inline-v2 候选产出 ok 的候选（逐点给分：7 单元、Σ=14）',
    !!cand && cand.ok === true && cand.mode === 'bracket-inline-v2' && cand.sum === 14 &&
      cand.parts === 7 && cand.unitLevel === 'points' &&
      Array.isArray(cand.detailParts) && cand.detailParts.length === 7 &&
      cand.detailParts.every((p) => p.points.length >= 1 && p.totalMark > 0),
    JSON.stringify({
      ok: cand && cand.ok, mode: cand && cand.mode, sum: cand && cand.sum, parts: cand && cand.parts,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark, pts: p.points.length })) : null
    })
  );
}

{
  /* A130：判据 V 那一代必须**整体排在 official-total-rows 之后**（代际相对顺序不变量）。
   * ⚠ 2026-12-20（判据 U）：又新增了更靠后的一代（qp-choice）⇒
   *   「判据 V 必须是最后一代」这条**不再成立**
   *   ⇒ 断言改成盯**代际相对顺序**这个不变量（谁在前谁在后），而不是盯「谁是最后」。 */
  const plan = candidatePlan();
  const vRange = stageRange(plan, 'bracket-inline-v2');
  const wRange = stageRange(plan, 'official-total-rows');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A130 判据 V：判据 V 那一代整体排在 official-total-rows 之后（代际相对顺序）',
    order.ok && vRange.count > 0 && wRange.last < vRange.first,
    JSON.stringify({ vRange, wRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A131–A141：判据 U（2026-12-20 新增）—— **官方 qp 交叉核对：选答组（二选一）**
 *   9700/41–43 有一族官方 ms 印的题级总分之和 = 115，封面 = 100 ⇒ 判据 W 判负；
 *   但官方题面 qp 写明「Section A — Answer all questions」+「Section B — Answer one question」
 *   ⇒ 最后两题**二选一**（各 15 分）⇒ 85 + 15 = 100 ✔。
 *   判据：选答组 = qp 最后一条「Answer one question」之后的题号（≥ 2）；
 *         组内分值相等；Σ(必答) + Σ(每个选答组只算一个) == 封面官方总分。
 * ══════════════════════════════════════════════════════════════════════ */

/** 判据 U 的 qp 行（parseQpChoice 只读 text）。 */
function qpLine(text) {
  return { text, words: [{ text }] };
}

/** 判据 U 的 ms 夹具：10 条 `[Total: N]`，Σ = 115（与实测 9700/42 同形）。 */
function qpChoiceMsFixture(marks = [9, 16, 8, 14, 7, 8, 15, 8, 15, 15]) {
  return marks.map((m) =>
    line({ text: `[Total: ${m}]`, words: [{ text: '[Total:' }, { text: `${m}]` }] })
  );
}

/** 判据 U 的 qp 夹具：封面页先印一遍「Answer one question」（其后跟着题号 1）⇒ 必须认**最后**那条。 */
function qpChoiceQpFixture() {
  return [
    qpLine('Answer all questions. Section A'),
    qpLine('Answer one question.'),
    qpLine('Section A'),
    qpLine('Answer all the questions.'),
    qpLine('1 (a) Fig. 1.1 shows a leaf.'),
    qpLine('Section B'),
    qpLine('Answer one question.'),
    qpLine('9 (a) Describe how electrophoresis is used. [9]'),
    qpLine('10 (a) Explain how an enzyme can be immobilised. [9]')
  ];
}

{
  /* A131：只认**最后一条**「Answer one question」⇒ 选答组 = [9, 10]（不是封面页那条之后的 [1,9,10]）。 */
  const choice = parseQpChoice(qpChoiceQpFixture());
  check(
    'A131 判据 U：选答组 = qp **最后一条**「Answer one question」之后的题号（[9,10]，不是封面页那条）',
    choice.ok === true && choice.groups.length === 1 &&
      choice.groups[0].length === 2 && choice.groups[0][0] === 9 && choice.groups[0][1] === 10,
    JSON.stringify({ groups: choice.groups, instr: choice.instructionLine, all: choice.allQuestions })
  );
}

{
  /* A132：Σ(必答) + 选答组只算一个 == 封面 100 ⇒ 判正；单元数 9，选答组单元 no=9/10 满分 15。 */
  const tr = extractOfficialTotalRows(qpChoiceMsFixture());
  const base = checkOfficialTotalRows(tr, 100);
  const chk = checkQpChoice(base.units, 100, parseQpChoice(qpChoiceQpFixture()));
  const grp = chk.units.find((u) => u.no === '9/10');
  check(
    'A132 判据 U：Σ(必答) + 选答组之一 == 封面 100 ⇒ 判正（9 单元；选答组单元 9/10=15）',
    chk.ok === true && chk.sum === 100 && chk.units.length === 9 && !!grp && grp.totalMark === 15 &&
      chk.units.filter((u) => u.no === '9' || u.no === '10').length === 0,
    JSON.stringify({ sum: chk.sum, ok: chk.ok, units: chk.units, problems: chk.problems })
  );
}

{
  /* A133：Σ(必答) + 选答组之一 ≠ 封面总分 ⇒ 判负。 */
  const tr = extractOfficialTotalRows(qpChoiceMsFixture());
  const base = checkOfficialTotalRows(tr, 95);
  const chk = checkQpChoice(base.units, 95, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A133 判据 U：Σ(必答 + 选答组之一) ≠ 封面总分 ⇒ 判负',
    chk.ok === false && chk.problems.some((p) => p.includes('≠ 封面总分')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A134：选答组内分值不等（二选一的总分不唯一）⇒ 判负。 */
  const ms = qpChoiceMsFixture([9, 16, 8, 14, 7, 8, 15, 8, 15, 12]);
  const base = checkOfficialTotalRows(extractOfficialTotalRows(ms), 100);
  const chk = checkQpChoice(base.units, 100, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A134 判据 U：选答组内分值不等（15 vs 12）⇒ 判负（二选一的总分不唯一）',
    chk.ok === false && chk.problems.some((p) => p.includes('选答组内分值不等')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A135：选答题号越界（ms 只有 5 道题，选答组是 9/10）⇒ 判负。 */
  const ms = qpChoiceMsFixture([9, 16, 8, 14, 7]);
  const base = checkOfficialTotalRows(extractOfficialTotalRows(ms), 100);
  const chk = checkQpChoice(base.units, 100, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A135 判据 U：选答题号越界（ms 只有 5 题）⇒ 判负',
    chk.ok === false && chk.problems.some((p) => p.includes('越界')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A136：qp 里没有「Answer one question」选答说明 ⇒ 组为空 ⇒ 判负（不许猜）。 */
  const qp = [qpLine('Answer all questions.'), qpLine('1 (a) Show that …')];
  const choice = parseQpChoice(qp);
  const base = checkOfficialTotalRows(extractOfficialTotalRows(qpChoiceMsFixture()), 100);
  const chk = checkQpChoice(base.units, 100, choice);
  check(
    'A136 判据 U：qp 没有选答说明 ⇒ 判负（不猜选答组）',
    choice.ok === false && choice.groups.length === 0 && chk.ok === false &&
      chk.problems.some((p) => p.includes('选答组')),
    JSON.stringify({ choiceOk: choice.ok, groups: choice.groups, ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A137：候选 `qp-choice` 真的产出 ok 的候选（9 单元、Σ=100、选答组单元 9/10=15、无给分点）。 */
  const cand = buildCandidate(
    { parser: 'qp-choice', headerMode: null, variant: 'qp-choice' },
    qpChoiceMsFixture(),
    100,
    { qpLines: qpChoiceQpFixture() }
  ).candidate;
  const grp = cand && Array.isArray(cand.detailParts) ? cand.detailParts.find((p) => p.no === '9/10') : null;
  check(
    'A137 判据 U：qp-choice 候选产出 ok 的候选（9 单元、Σ=100、选答组 9/10=15）',
    !!cand && cand.ok === true && cand.mode === 'qp-choice' && cand.sum === 100 &&
      cand.parts === 9 && Array.isArray(cand.detailParts) && cand.detailParts.length === 9 &&
      !!grp && grp.totalMark === 15 && grp.points.length === 0,
    JSON.stringify({
      ok: cand && cand.ok, mode: cand && cand.mode, sum: cand && cand.sum, parts: cand && cand.parts,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark })) : null
    })
  );
}

{
  /* A138：没有 qp 版式 ⇒ 本候选不产生（不猜）。 */
  const res = buildCandidate(
    { parser: 'qp-choice', headerMode: null, variant: 'qp-choice' },
    qpChoiceMsFixture(),
    100
  );
  check(
    'A138 判据 U：没有 qp 版式 ⇒ 本候选不产生（不猜选答组）',
    res.candidate === null,
    JSON.stringify({ candidate: res.candidate, problems: res.problems })
  );
}

{
  /* A139：判据 U 那一代排在 bracket-inline-v2 之后、且在判据 T 之前（**代际相对顺序**）。
   * ⚠ 2026-12-20（判据 T）：又新增了更靠后的一代（qp-choice-major）
   *   ⇒ 「判据 U 必须是最后一代」这条**不再成立**
   *   ⇒ 断言改成盯**代际相对顺序**这个不变量（谁在前谁在后），而不是盯「谁是最后」。 */
  const plan = candidatePlan();
  const uRange = stageRange(plan, 'qp-choice');
  const vRange = stageRange(plan, 'bracket-inline-v2');
  const tRange = stageRange(plan, 'qp-choice-major');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A139 判据 U：判据 U 那一代排在 bracket-inline-v2 之后、判据 T 之前（代际相对顺序）',
    order.ok && uRange.count > 0 && vRange.last < uRange.first && uRange.last < tRange.first,
    JSON.stringify({ uRange, vRange, tRange, total: plan.length, orderOk: order.ok })
  );
}

{
  /* A140：候选计划真的驱动抽取（按计划跑 collectCandidates + opts.qpLines ⇒ 命中 qp-choice）。 */
  const got = collectCandidates(qpChoiceMsFixture(), 100, candidatePlan(), {
    qpLines: qpChoiceQpFixture()
  });
  const okOne = got.candidates.find((c) => c && c.ok === true);
  check(
    'A140 判据 U：按候选计划跑，qp-choice 真的能被选中（计划驱动抽取）',
    !!okOne && okOne.mode === 'qp-choice' && okOne.sum === 100,
    JSON.stringify({ okMode: okOne && okOne.mode, sum: okOne && okOne.sum, tried: got.candidates.map((c) => c.mode) })
  );
}

{
  /* A141：Σ 对不上时**候选**必须判负（ok=false）⇒ 不是「永远判正」。 */
  const cand = buildCandidate(
    { parser: 'qp-choice', headerMode: null, variant: 'qp-choice' },
    qpChoiceMsFixture(),
    95,
    { qpLines: qpChoiceQpFixture() }
  ).candidate;
  check(
    'A141 判据 U：Σ(必答 + 选答组之一) ≠ 封面时，qp-choice 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 100 && cand.parts === 9,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, problems: cand && cand.problems })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A142–A150：判据 T（2026-12-20 新增）—— **官方 qp 交叉核对（按大题号归并的选答组二选一）**
 *   9700/4x 有一族官方 ms 是**三列**（`Question | Answer | Marks`）、**没有 `[Total: N]` 行**
 *   ⇒ 判据 U 读到 0 行 ⇒ 对这族完全无效；这一族 Marks 列的**裸数字 = 各小问官方总分**
 *   ⇒ 按**大题号**归并即可得题级总分；这族 Σ 恒为 115、封面 100 ⇒ 差 15 分
 *   ⇒ 根因：Section B 的 9 与 10 **二选一**（qp 明写「Answer one question」）⇒ 85 + 15 = 100 ✔。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 T 的 ms 夹具：**三列**版式，Marks 列裸数字 = 各小问官方总分。
 * 大题 1..10，其中 9/10 各 15 分 ⇒ Σ(全部) = 115，二选一后 = 100。
 */
function qpMajorMsFixture() {
  /* Σ(全部) = 115；大题 1..8 = 85；9 与 10 各 15 ⇒ 二选一后 = 100 */
  const marks = [11, 9, 14, 7, 13, 10, 9, 12, 15, 15];
  const rows = [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 71, x1: 119 },
      { text: 'Answer', x0: 408, x1: 448 },
      { text: 'Marks', x0: 738, x1: 770 }
    ] })
  ];
  marks.forEach((m, i) => {
    const q = i + 1;
    /* 大题 1 拆成两个小问（6 + 5 = 11）⇒ 归并这一步必须真的按**大题号**做 */
    const subs = q === 1 ? [['(a)', 6], ['(b)', 5]] : [['(a)', m]];
    for (const [seg, mk] of subs) {
      const no = `${q}${seg}`;
      rows.push(line({
        text: `${no} answer ${mk}`,
        words: [
          { text: no, x0: 71, x1: 71 + no.length * 8 },
          { text: 'answer', x0: 200, x1: 260 },
          { text: String(mk), x0: 738, x1: 760 }
        ]
      }));
    }
  });
  return rows;
}

{
  /* A142：大题号归并：`1(a)` 与 `1(b)` 归到同一大题 1。 */
  const byMajor = groupTotalsByMajor([
    { no: '1(a)', totalMark: 6 },
    { no: '1(b)', totalMark: 5 },
    { no: '2(a)', totalMark: 9 }
  ]);
  check(
    'A142 判据 T：小问按**大题号**归并（1(a)+1(b) ⇒ 大题 1 = 11）',
    byMajor.get(1) === 11 && byMajor.get(2) === 9 && byMajor.size === 2,
    JSON.stringify([...byMajor.entries()])
  );
}

{
  /* A142b：大题号提取：只认开头的数字（`1(a)(i)` → 1；`4(so)` → 4）。 */
  check(
    'A142b 判据 T：大题号提取（`1(a)(i)`→1、`4(so)`→4、无数字→null）',
    majorOfNo('1(a)(i)') === 1 && majorOfNo('4(so)') === 4 && majorOfNo('(a)') === null,
    JSON.stringify({ a: majorOfNo('1(a)(i)'), b: majorOfNo('4(so)'), c: majorOfNo('(a)') })
  );
}

{
  /* A143：Σ(必答) + 选答组之一 == 封面 100 ⇒ 判正；9 单元；选答组单元 9/10=15。 */
  const ot = extractOfficialTotals(qpMajorMsFixture(), {
    headerMode: 'legacy',
    partMarkSource: 'column'
  });
  const byMajor = groupTotalsByMajor(ot.parts);
  const chk = checkQpChoiceMajor(byMajor, 100, parseQpChoice(qpChoiceQpFixture()));
  const grp = chk.units.find((u) => u.no === '9/10');
  check(
    'A143 判据 T：Σ(必答) + 选答组之一 == 封面 100 ⇒ 判正（9 单元；选答组单元 9/10=15）',
    chk.ok === true && chk.sum === 100 && chk.units.length === 9 && !!grp && grp.totalMark === 15 &&
      chk.units.filter((u) => u.no === '9' || u.no === '10').length === 0,
    JSON.stringify({ sum: chk.sum, ok: chk.ok, units: chk.units, problems: chk.problems })
  );
}

{
  /* A144：Σ ≠ 封面 ⇒ 判负。 */
  const ot = extractOfficialTotals(qpMajorMsFixture(), {
    headerMode: 'legacy',
    partMarkSource: 'column'
  });
  const chk = checkQpChoiceMajor(groupTotalsByMajor(ot.parts), 95, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A144 判据 T：Σ(必答 + 选答组之一) ≠ 封面总分 ⇒ 判负',
    chk.ok === false && chk.problems.some((p) => p.includes('≠ 封面总分')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A145：选答组内分值不等 ⇒ 判负。 */
  const ms = qpMajorMsFixture();
  /* 把大题 10 的 15 改成 12 ⇒ 组内 15 vs 12 */
  const last = ms[ms.length - 1];
  last.words[2] = { text: '12', x0: 738, x1: 760 };
  last.text = '10 answer 12';
  const ot = extractOfficialTotals(ms, { headerMode: 'legacy', partMarkSource: 'column' });
  const chk = checkQpChoiceMajor(groupTotalsByMajor(ot.parts), 100, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A145 判据 T：选答组内分值不等（15 vs 12）⇒ 判负（二选一的总分不唯一）',
    chk.ok === false && chk.problems.some((p) => p.includes('选答组内分值不等')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A146：选答题号越界（ms 只有大题 1..5）⇒ 判负。 */
  const ot = extractOfficialTotals(qpMajorMsFixture().slice(0, 6), {
    headerMode: 'legacy',
    partMarkSource: 'column'
  });
  const chk = checkQpChoiceMajor(groupTotalsByMajor(ot.parts), 100, parseQpChoice(qpChoiceQpFixture()));
  check(
    'A146 判据 T：选答题号越界（ms 只有大题 1..5）⇒ 判负',
    chk.ok === false && chk.problems.some((p) => p.includes('越界')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A147：qp 里没有选答说明 ⇒ 组为空 ⇒ 判负（不许猜）。 */
  const qp = [qpLine('Answer all questions.'), qpLine('1 (a) Show that …')];
  const ot = extractOfficialTotals(qpMajorMsFixture(), {
    headerMode: 'legacy',
    partMarkSource: 'column'
  });
  const chk = checkQpChoiceMajor(groupTotalsByMajor(ot.parts), 100, parseQpChoice(qp));
  check(
    'A147 判据 T：qp 里没有「Answer one question」⇒ 判负（不许猜选答组）',
    chk.ok === false && chk.problems.some((p) => p.includes('qp 没给出选答组')),
    JSON.stringify({ ok: chk.ok, problems: chk.problems })
  );
}

{
  /* A148：候选 `qp-choice-major` 真的产出 ok 的候选（9 单元、Σ=100、选答组 9/10=15）。 */
  const cand = buildCandidate(
    { parser: 'qp-choice-major', headerMode: 'legacy', variant: 'qp-choice-major,legacy' },
    qpMajorMsFixture(),
    100,
    { qpLines: qpChoiceQpFixture() }
  ).candidate;
  const grp = cand && Array.isArray(cand.detailParts) ? cand.detailParts.find((p) => p.no === '9/10') : null;
  check(
    'A148 判据 T：qp-choice-major 候选产出 ok 的候选（9 单元、Σ=100、选答组 9/10=15）',
    !!cand && cand.ok === true && cand.mode === 'qp-choice-major' && cand.sum === 100 &&
      cand.parts === 9 && Array.isArray(cand.detailParts) && cand.detailParts.length === 9 &&
      !!grp && grp.totalMark === 15 && grp.points.length === 0,
    JSON.stringify({
      ok: cand && cand.ok, mode: cand && cand.mode, sum: cand && cand.sum, parts: cand && cand.parts,
      detail: cand && cand.detailParts ? cand.detailParts.map((p) => ({ no: p.no, totalMark: p.totalMark, pts: p.points.length })) : null
    })
  );
}

{
  /* A149：没有 qp 版式 ⇒ 本候选不产生（不猜）。 */
  const res = buildCandidate(
    { parser: 'qp-choice-major', headerMode: 'legacy', variant: 'qp-choice-major,legacy' },
    qpMajorMsFixture(),
    100
  );
  check(
    'A149 判据 T：没有 qp 版式 ⇒ 本候选不产生（不猜选答组）',
    res.candidate === null,
    JSON.stringify({ candidate: res.candidate, problems: res.problems })
  );
}

{
  /* A150：判据 T 那一代在判据 U 之后、且在判据 S 之前（**代际相对顺序**）。
   * ⚠ 2026-12-20（判据 S）：又新增了更靠后的一代（old-style-v2）
   *   ⇒ 「判据 T 必须是最后一代」这条**不再成立** ⇒ 改成盯**相对顺序**不变量。 */
  const plan = candidatePlan();
  const tRange = stageRange(plan, 'qp-choice-major');
  const uRange = stageRange(plan, 'qp-choice');
  const sRange = stageRange(plan, 'old-style-v2');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A150 判据 T：判据 T 那一代排在判据 U 之后、判据 S 之前（代际相对顺序）',
    order.ok && tRange.count > 0 && uRange.last < tRange.first && tRange.last < sRange.first && sRange.count > 0,
    JSON.stringify({ tRange, uRange, sRange, total: plan.length, orderOk: order.ok })
  );
}

{
  /* A151：Σ 对不上时**候选**必须判负（ok=false）⇒ 不是「永远判正」。 */
  const cand = buildCandidate(
    { parser: 'qp-choice-major', headerMode: 'legacy', variant: 'qp-choice-major,legacy' },
    qpMajorMsFixture(),
    95,
    { qpLines: qpChoiceQpFixture() }
  ).candidate;
  check(
    'A151 判据 T：Σ(必答 + 选答组之一) ≠ 封面时，qp-choice-major 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 100 && cand.parts === 9,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, problems: cand && cand.problems })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A152–A159：判据 S（2026-12-20 新增）—— 老版式 · 官方记法 v2
 *   ① 题号片段必须落在**题号列**（答案续行行首的裸数字不再被当成新题号）；
 *   ② **圆括号给分码**（`(C1)` / `(A1)` / `(B1)` / `(M1)`）是**备选解法**（`OR` / `Method 2`）
 *      的给分码 ⇒ 不单独累加（两套解法直加 ⇒ Σ 虚高）；
 *   ③ 对账口径不变：Σ == 封面总分 **且** 每个小问都读到给分点。
 * ⚠ 旧判据 `old-style` 一个字都没改（开关默认关）⇒ 这是**新增候选**，排在候选计划最后。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 S 的 ms 夹具：老版式三列表（`Question | Answer | Marks`）。
 *   · 题号列右缘 = Question.x1 + 2 = **120**；Marks 列 = [684, 728]；
 *   · `1(a)` 的 `C1`（1 分）+ 备选路线 `or (C1)`（**圆括号码 ⇒ 不计分**）；
 *   · `1(b)` 的 `A1`（1 分）+ 答案续行（行首 `90` 在**答案列** x=125 ⇒ 不是题号）；
 *   · `2` 的 `B1`（1 分）⇒ Σ(非括号给分码) = **3** == 封面 3。
 *   ⚠ 旧判据（不开开关）在这份夹具上是 **4**（括号码被累加、`90` 还被当小问）⇒ 必须判负。
 */
function oldStyleV2Fixture() {
  return [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 70, x1: 118 },
      { text: 'Answer', x0: 380, x1: 420 },
      { text: 'Marks', x0: 690, x1: 716 }
    ] }),
    line({ text: '1(a) value C1', words: [
      { text: '1(a)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'C1', x0: 695, x1: 715 }
    ] }),
    line({ text: 'or (C1)', words: [
      { text: 'or', x0: 380, x1: 396 },
      { text: '(C1)', x0: 695, x1: 720 }
    ] }),
    line({ text: '1(b) value A1', words: [
      { text: '1(b)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'A1', x0: 695, x1: 715 }
    ] }),
    line({ text: '90 − 40', words: [
      { text: '90', x0: 125, x1: 140 },
      { text: '−', x0: 145, x1: 152 },
      { text: '40', x0: 155, x1: 172 }
    ] }),
    line({ text: '2 value B1', words: [
      { text: '2', x0: 70, x1: 78 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'B1', x0: 695, x1: 715 }
    ] })
  ];
}

{
  /* A152：列约束的切词：列外 90（x1=140 > 120）不认；列内 1 认；旧 splitPartTokens 仍认 90（不改旧判据）。 */
  const outside = [{ text: '90', x0: 125, x1: 140 }];
  const inside = [{ text: '1', x0: 70, x1: 76 }];
  const a = splitPartTokensInColumn(outside, 120);
  const b = splitPartTokensInColumn(inside, 120);
  const legacy = splitPartTokens(outside);
  check(
    'A152 判据 S：题号片段必须在**题号列**内（列外裸数字不认；旧 splitPartTokens 仍认 ⇒ 旧判据不动）',
    a.tokens.length === 0 && b.tokens.length === 1 && b.tokens[0] === '1' &&
      legacy.tokens.length === 1 && legacy.tokens[0] === '90',
    JSON.stringify({ out: a.tokens, in: b.tokens, legacy: legacy.tokens })
  );
}

{
  /* A153：圆括号给分码识别（(C1)/(A1)/(B1)/(M1) 是备选解法；无括号的 C1 不是）。 */
  check(
    'A153 判据 S：圆括号给分码识别（(C1)/(A1)/(B1)/(M1) 是备选解法；C1 不是）',
    PAREN_CODE.test('(C1)') && PAREN_CODE.test('(A1)') && PAREN_CODE.test('(B1)') && PAREN_CODE.test('(M1)') &&
      !PAREN_CODE.test('C1') && !PAREN_CODE.test('(C10)') && !PAREN_CODE.test('C1)'),
    JSON.stringify({
      c1: PAREN_CODE.test('(C1)'), a1: PAREN_CODE.test('(A1)'), b1: PAREN_CODE.test('(B1)'), m1: PAREN_CODE.test('(M1)'),
      bare: PAREN_CODE.test('C1'), two: PAREN_CODE.test('(C10)'), half: PAREN_CODE.test('C1)')
    })
  );
}

{
  /* A154：开关全关 ⇒ 旧判据逐字不动（Σ=4：括号码被累加、90 成假小问）；开开关 ⇒ Σ=3（括号不计、列外 90 不成小问）。 */
  const ls = oldStyleV2Fixture();
  const layout = detectOldLayout(ls);
  const oldEx = extractOldStyleMarkPoints(ls, layout);
  const v2Ex = extractOldStyleMarkPoints(ls, layout, { questionInColumn: true, skipParenCodes: true });
  check(
    'A154 判据 S：开关全关 ⇒ 旧判据逐字不动（Σ=4、4 小问）；开开关 ⇒ Σ=3、3 小问（括号不计、列外 90 不成小问）',
    oldEx.sum === 4 && oldEx.parts.length === 4 &&
      v2Ex.sum === 3 && v2Ex.parts.length === 3 &&
      v2Ex.parts.map((p) => p.no).join(',') === '1(a),1(b),2',
    JSON.stringify({
      old: { sum: oldEx.sum, parts: oldEx.parts.map((p) => p.no) },
      v2: { sum: v2Ex.sum, parts: v2Ex.parts.map((p) => p.no) }
    })
  );
}

{
  /* A155：候选 `old-style-v2` 在夹具（封面 3）上确实判正（sum=3、3 单元、逐点 1/1/1）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v2', headerMode: 'legacy', variant: 'old-style-v2,legacy' },
    oldStyleV2Fixture(),
    3
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A155 判据 S：old-style-v2 候选在夹具上判正（Σ=3、3 单元 1(a)=1 / 1(b)=1 / 2=1）',
    !!cand && cand.ok === true && cand.mode === 'old-style-v2' && cand.sum === 3 && cand.parts === 3 &&
      cand.matchedParts === 3 && totals === '1(a):1,1(b):1,2:1',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A156：同夹具、封面改 4（Σ=3 ≠ 4）⇒ 候选必须判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v2', headerMode: 'legacy', variant: 'old-style-v2,legacy' },
    oldStyleV2Fixture(),
    4
  ).candidate;
  check(
    'A156 判据 S：Σ ≠ 封面（封面 4、Σ=3）⇒ old-style-v2 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 3 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail, problems: cand && cand.problems })
  );
}

{
  /* A157：Σ 对得上但有一个小问没读到给分点（题号列里多一行 `3`）⇒ 候选必须判负（part-without-marks 检查还在）。 */
  const ls = oldStyleV2Fixture();
  ls.push(line({ text: '3 value', words: [
    { text: '3', x0: 70, x1: 78 },
    { text: 'value', x0: 380, x1: 430 }
  ] }));
  const cand = buildCandidate(
    { parser: 'old-style-v2', headerMode: 'legacy', variant: 'old-style-v2,legacy' },
    ls,
    3
  ).candidate;
  check(
    'A157 判据 S：Σ 对得上但有小问没读到给分点 ⇒ old-style-v2 候选判负（part-without-marks）',
    !!cand && cand.ok === false && cand.sum === 3 && cand.parts === 4 && cand.matchedParts === 3 &&
      cand.reason === 'part-without-marks',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, reason: cand && cand.reason, problems: cand && cand.problems })
  );
}

{
  /* A158：同一夹具上**旧候选 old-style 判负**（Σ=4 ≠ 3）⇒ 判据 S 是**新增**候选，不是替换旧判据。 */
  const cand = buildCandidate(
    { parser: 'old-style', headerMode: 'legacy', variant: '' },
    oldStyleV2Fixture(),
    3
  ).candidate;
  check(
    'A158 判据 S：同一夹具上旧候选 old-style 判负（Σ=4 ≠ 3）⇒ 判据 S 是新增候选、不是替换',
    !!cand && cand.ok === false && cand.sum === 4,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, problems: cand && cand.problems })
  );
}

{
  /* A159：判据 S 那一代在判据 T 之后、判据 R 之前（**代际相对顺序**）。
   * ⚠ 2026-12-20（判据 R）：又新增了更靠后的一代（old-style-v3）
   *   ⇒ 「判据 S 必须是最后一代」不再成立 ⇒ 改成盯相对顺序不变量。 */
  const plan = candidatePlan();
  const sRange = stageRange(plan, 'old-style-v2');
  const tRange = stageRange(plan, 'qp-choice-major');
  const rRange = stageRange(plan, 'old-style-v3');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A159 判据 S：判据 S 那一代整体排在 qp-choice-major 之后、判据 R 之前（代际相对顺序）',
    order.ok && sRange.count > 0 && tRange.last < sRange.first && sRange.last < rRange.first && rRange.count > 0,
    JSON.stringify({ sRange, tRange, rRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A160–A167：判据 R（2026-12-20 新增）—— 老版式 · 官方记法 v3
 *   ① 题号列右缘**容差 +2**（`(i)`@106 vs 右缘 104.6）；
 *   ② 认 **`1FT` / `1F`** 型裸数字分值（follow through）；
 *   ③ **`(b` + `)` 拼回 `(b)`**（PDF 词切开的括号片段）。
 *   在 v2 之上再放宽三处 ⇒ 0580 Δ+1 族 61 份。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 R 的 ms 夹具：老版式三列表（`Question | Answer | Marks`），题号列右缘 = 120。
 *   · `1(a)` `C1`（1 分）
 *   · `(i)`@x1=121（**> 120 但在容差 +2 内**）⇒ 带 slack 才被认成 `1(a)(i)`；`A1`（1 分）
 *   · `(b` + `)` 两个词 ⇒ 拼回 `(b)` ⇒ `1(a)(ii)`？不——从 `1(a)(i)` 出发、`(b)` 得 `1(a)(b)(i)`？
 *     所以放在一个新题号行：`2(b` + `)` ⇒ 拼回 `(b)` ⇒ `2(b)`；标分值 `2`（裸数字 2 分）
 *   · `3` 行带 `1FT`（follow through 1 分）⇒ 带开关才计分
 *   合计（全开）：1(a)=1 + 1(a)(i)=1 + 2(b)=2 + 3=1 = 5。
 */
function oldStyleV3Fixture() {
  return [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 70, x1: 118 },
      { text: 'Answer', x0: 380, x1: 420 },
      { text: 'Marks', x0: 690, x1: 716 }
    ] }),
    line({ text: '1(a) value C1', words: [
      { text: '1(a)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'C1', x0: 695, x1: 715 }
    ] }),
    line({ text: '(i) value A1', words: [
      { text: '(i)', x0: 105, x1: 121 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'A1', x0: 695, x1: 715 }
    ] }),
    line({ text: '2(b ) value 2', words: [
      { text: '2', x0: 70, x1: 78 },
      { text: '(b', x0: 82, x1: 94 },
      { text: ')', x0: 94, x1: 98 },
      { text: 'value', x0: 380, x1: 430 },
      { text: '2', x0: 695, x1: 701 }
    ] }),
    line({ text: '3 value 1FT', words: [
      { text: '3', x0: 70, x1: 78 },
      { text: 'value', x0: 380, x1: 430 },
      { text: '1FT', x0: 690, x1: 715 }
    ] })
  ];
}

{
  /* A160：`glueParenWords`：`(b` + `)` 拼回 `(b)`；其它词不动。 */
  const ws = [
    { text: '2', x0: 70, x1: 78 },
    { text: '(b', x0: 82, x1: 94 },
    { text: ')', x0: 94, x1: 98 },
    { text: 'value', x0: 380, x1: 430 }
  ];
  const g = glueParenWords(ws);
  check(
    'A160 判据 R：`(b` + `)` 拼回 `(b)`（其余词不动）',
    g.length === 3 && g[1].text === '(b)' && g[2].text === 'value' && ws.length === 4,
    JSON.stringify(g.map((w) => w.text))
  );
}

{
  /* A161：开 `followThroughMarks` ⇒ `1FT` 记 1 分；关 ⇒ 不记（旧判据不动）。 */
  const ls = oldStyleV3Fixture();
  const layout = detectOldLayout(ls);
  const on = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true, glueParenTokens: true
  });
  const off = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: false, glueParenTokens: true
  });
  check(
    'A161 判据 R：`1FT` 型给分码（开 followThroughMarks 计 1 分；关则不计）',
    on.sum === 5 && off.sum === 4 &&
      on.parts.map((p) => p.no).join(',') === '1(a),1(a)(i),2(b),3' &&
      on.parts.find((p) => p.no === '3').totalMark === 1,
    JSON.stringify({ on: on.sum, off: off.sum, parts: on.parts.map((p) => p.no) })
  );
}

{
  /* A162：`questionColumnSlack`：`(i)`@121 只有带 slack 2（限 122）才被认成题号片段。 */
  const ls = oldStyleV3Fixture();
  const layout = detectOldLayout(ls);
  const withSlack = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true, glueParenTokens: true
  });
  const noSlack = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 0, followThroughMarks: true, glueParenTokens: true
  });
  check(
    'A162 判据 R：题号列右缘容差 +2 ⇒ `(i)`@121 才算题号片段（无容差则漏）',
    withSlack.parts.map((p) => p.no).join(',') === '1(a),1(a)(i),2(b),3' &&
      noSlack.parts.map((p) => p.no).join(',') === '1(a),2(b),3',
    JSON.stringify({ slack2: withSlack.parts.map((p) => p.no), slack0: noSlack.parts.map((p) => p.no) })
  );
}

{
  /* A163：候选 `old-style-v3` 在夹具上判正（Σ=5、4 单元、逐点齐）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v3', headerMode: 'legacy', variant: 'old-style-v3,legacy' },
    oldStyleV3Fixture(),
    5
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A163 判据 R：old-style-v3 候选在夹具上判正（Σ=5、4 单元）',
    !!cand && cand.ok === true && cand.mode === 'old-style-v3' && cand.sum === 5 && cand.parts === 4 &&
      cand.matchedParts === 4 && totals === '1(a):1,1(a)(i):1,2(b):2,3:1',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A164：同夹具、封面 6（Σ=5 ≠ 6）⇒ 候选判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v3', headerMode: 'legacy', variant: 'old-style-v3,legacy' },
    oldStyleV3Fixture(),
    6
  ).candidate;
  check(
    'A164 判据 R：Σ ≠ 封面（封面 6、Σ=5）⇒ old-style-v3 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 5 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A165：同一夹具上 `old-style-v2` 判负（它不认 `1FT` ⇒ Σ=4 ≠ 5）⇒ 判据 R 是新增候选、不是替换。 */
  const cand = buildCandidate(
    { parser: 'old-style-v2', headerMode: 'legacy', variant: 'old-style-v2,legacy' },
    oldStyleV3Fixture(),
    5
  ).candidate;
  check(
    'A165 判据 R：同一夹具上 old-style-v2 判负（不认 1FT ⇒ Σ=4 ≠ 5）⇒ 判据 R 是新增候选',
    !!cand && cand.ok === false && cand.sum === 4,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A166：Σ 对得上但有一个小问没读到给分点 ⇒ 候选判负（part-without-marks 检查还在）。 */
  const ls = oldStyleV3Fixture();
  ls.push(line({ text: '4 value', words: [
    { text: '4', x0: 70, x1: 78 },
    { text: 'value', x0: 380, x1: 430 }
  ] }));
  const cand = buildCandidate(
    { parser: 'old-style-v3', headerMode: 'legacy', variant: 'old-style-v3,legacy' },
    ls,
    5
  ).candidate;
  check(
    'A166 判据 R：Σ 对得上但有小问没读到给分点 ⇒ old-style-v3 候选判负（part-without-marks）',
    !!cand && cand.ok === false && cand.sum === 5 && cand.parts === 5 && cand.matchedParts === 4 &&
      cand.reason === 'part-without-marks',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, reason: cand && cand.reason })
  );
}

{
  /* A167：判据 R 那一代在 old-style-v2 之后、判据 Q 之前（**代际相对顺序**）。
   * ⚠ 2026-12-20（判据 Q）：又新增了更靠后的一代（band-old）
   *   ⇒ 「判据 R 必须是最后一代」不再成立 ⇒ 改成盯相对顺序不变量。 */
  const plan = candidatePlan();
  const rRange = stageRange(plan, 'old-style-v3');
  const sRange = stageRange(plan, 'old-style-v2');
  const qRange = stageRange(plan, 'band-old');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A167 判据 R：判据 R 那一代整体排在 old-style-v2 之后、判据 Q 之前（代际相对顺序）',
    order.ok && rRange.count > 0 && sRange.last < rRange.first && rRange.last < qRange.first && qRange.count > 0,
    JSON.stringify({ rRange, sRange, qRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A168–A174：判据 Q（2026-12-20 新增）—— 老写作卷的 Band 档表
 *   `Band N x–y`（无 `Marking criteria for` 块标题）⇒ 判据 X 读不到（Δ+50 桶 24 份）。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 Q 的夹具：两种版式各一段 ——
 *   · Section A（版式 B）：`Band` 单独一行 + 下一行行首区间 `22–25 …`；
 *   · Section B（版式 A）：`Band 1 9–10 …` 同行带区间。
 *   ⇒ 块满分 Section A = 25、Section B = 10 ⇒ Σ = 35。
 */
function bandOldFixture() {
  return [
    line({ text: 'Section A: Narrative Writing', words: [{ text: 'Section', x0: 160, x1: 215 }, { text: 'A:', x0: 218, x1: 232 }, { text: 'Narrative', x0: 236, x1: 300 }, { text: 'Writing', x0: 304, x1: 360 }] }),
    line({ text: 'Band', words: [{ text: 'Band', x0: 58, x1: 88 }] }),
    line({ text: '22–25 top band', words: [{ text: '22–25', x0: 102, x1: 130 }, { text: 'top', x0: 134, x1: 160 }, { text: 'band', x0: 164, x1: 196 }] }),
    line({ text: '1', words: [{ text: '1', x0: 69, x1: 75 }] }),
    line({ text: 'Band', words: [{ text: 'Band', x0: 58, x1: 88 }] }),
    line({ text: '10–15 middle band', words: [{ text: '10–15', x0: 102, x1: 130 }, { text: 'middle', x0: 134, x1: 176 }] }),
    line({ text: 'Section B: Discursive Writing', words: [{ text: 'Section', x0: 160, x1: 215 }, { text: 'B:', x0: 218, x1: 232 }, { text: 'Discursive', x0: 236, x1: 300 }, { text: 'Writing', x0: 304, x1: 360 }] }),
    line({ text: 'Band 1 9–10 high', words: [{ text: 'Band', x0: 58, x1: 88 }, { text: '1', x0: 90, x1: 96 }, { text: '9–10', x0: 100, x1: 128 }, { text: 'high', x0: 132, x1: 160 }] }),
    line({ text: 'Band 2 0–5 low', words: [{ text: 'Band', x0: 58, x1: 88 }, { text: '2', x0: 90, x1: 96 }, { text: '0–5', x0: 100, x1: 122 }, { text: 'low', x0: 126, x1: 148 }] })
  ];
}

{
  /* A168：extractBandOld：两种版式都读到；块满分 25 / 10、Σ=35、标签 Section A / Section B。 */
  const ex = extractBandOld(bandOldFixture());
  const labels = ex.blocks.map((b) => b.label).join(',');
  const maxes = ex.blocks.map((b) => b.max).join(',');
  check(
    'A168 判据 Q：Band 档表两种版式都读到（块满分 25 / 10、Σ=35）',
    ex.blocks.length === 2 && maxes === '25,10' && ex.sum === 35 && labels === 'Section A,Section B',
    JSON.stringify({ blocks: ex.blocks, sum: ex.sum })
  );
}

{
  /* A169：候选 `band-old` 在夹具上判正（封面 35 ⇒ 2 单元 25/10）。 */
  const cand = buildCandidate(
    { parser: 'band-old', headerMode: null, variant: 'band-old' },
    bandOldFixture(),
    35
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A169 判据 Q：band-old 候选在夹具上判正（Σ=35、2 单元 Section A=25 / Section B=10）',
    !!cand && cand.ok === true && cand.mode === 'band-old' && cand.sum === 35 && cand.parts === 2 &&
      cand.unitLevel === 'question' && totals === 'Section A:25,Section B:10',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A170：同夹具、封面 50（Σ=35 ≠ 50）⇒ 候选判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'band-old', headerMode: null, variant: 'band-old' },
    bandOldFixture(),
    50
  ).candidate;
  check(
    'A170 判据 Q：Σ ≠ 封面（封面 50、Σ=35）⇒ band-old 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 35 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A171：标题重名要加后缀（官方偶有笔误把 (b) 印成 (a)）：两块都叫 "(a)" ⇒ 标签 (a) / (a)-2。 */
  const ls = [
    line({ text: '(a) Directed Writing', words: [{ text: '(a)', x0: 71, x1: 93 }, { text: 'Directed', x0: 97, x1: 150 }, { text: 'Writing', x0: 154, x1: 200 }] }),
    line({ text: 'Band 1 9–10 x', words: [{ text: 'Band', x0: 92, x1: 122 }, { text: '1', x0: 124, x1: 130 }, { text: '9–10', x0: 134, x1: 160 }] }),
    line({ text: '(a) Commentary', words: [{ text: '(a)', x0: 71, x1: 93 }, { text: 'Commentary', x0: 97, x1: 170 }] }),
    line({ text: 'Band 1 13–15 y', words: [{ text: 'Band', x0: 92, x1: 122 }, { text: '1', x0: 124, x1: 130 }, { text: '13–15', x0: 134, x1: 160 }] })
  ];
  const ex = extractBandOld(ls);
  check(
    'A171 判据 Q：标题重名加后缀（(a) / (a)-2；官方笔误把 (b) 印成 (a) 也不会撞标签）',
    ex.blocks.map((b) => b.label).join(',') === '(a),(a)-2' && ex.sum === 25,
    JSON.stringify({ labels: ex.blocks.map((b) => b.label), sum: ex.sum })
  );
}

{
  /* A172：没有任何 Band 行 ⇒ 候选不产生（不许瞎猜）。 */
  const ls = [
    line({ text: 'Section A: Narrative', words: [{ text: 'Section', x0: 160, x1: 215 }, { text: 'A:', x0: 218, x1: 232 }, { text: 'Narrative', x0: 236, x1: 300 }] }),
    line({ text: 'some body text', words: [{ text: 'some', x0: 100, x1: 130 }, { text: 'body', x0: 134, x1: 160 }, { text: 'text', x0: 164, x1: 190 }] })
  ];
  const res = buildCandidate({ parser: 'band-old', headerMode: null, variant: 'band-old' }, ls, 50);
  check(
    'A172 判据 Q：没有 Band 行 ⇒ 候选不产生（candidate === null）',
    res.candidate === null,
    JSON.stringify({ candidate: res.candidate, problems: res.problems })
  );
}

{
  /* A173：Band 行在**没有标题**时不计入任何块 ⇒ 块为空 ⇒ 候选不产生。 */
  const ls = [
    line({ text: 'Band 1 9–10 x', words: [{ text: 'Band', x0: 58, x1: 88 }, { text: '1', x0: 90, x1: 96 }, { text: '9–10', x0: 100, x1: 128 }] })
  ];
  const ex = extractBandOld(ls);
  const res = buildCandidate({ parser: 'band-old', headerMode: null, variant: 'band-old' }, ls, 10);
  check(
    'A173 判据 Q：Band 行没有标题 ⇒ 不归属任何块 ⇒ 候选不产生',
    ex.blocks.length === 0 && res.candidate === null,
    JSON.stringify({ blocks: ex.blocks, candidate: res.candidate })
  );
}

{
  /* A174：判据 Q 那一代整体排在 old-style-v3 之后（**代际相对顺序**不变量）。
   * ⚠ 2026-12-20（判据 P / O）：又新增了更靠后的两代（old-style-v4 / bracket-inline-v3）
   *   ⇒ 「判据 Q 必须是最后一代」不再成立 ⇒ 改成盯相对顺序不变量。 */
  const plan = candidatePlan();
  const qRange = stageRange(plan, 'band-old');
  const rRange = stageRange(plan, 'old-style-v3');
  const pRange = stageRange(plan, 'old-style-v4');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A174 判据 Q：判据 Q 那一代整体排在 old-style-v3 之后、old-style-v4 之前（代际相对顺序）',
    order.ok && qRange.count > 0 && rRange.last < qRange.first && qRange.last < pRange.first && pRange.count > 0,
    JSON.stringify({ qRange, rRange, pRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A175–A180：判据 P（2026-12-20 新增）—— 老版式 · 官方记法 v4
 *   Marks 列里的**逗号分隔分值**（`1,` / `1,1`）。
 *   官方一行印多个给分点时写成 `1, 1, 1` ⇒ PDF 切词成 `1,` `1,` `1`
 *   ⇒ 旧的裸数字正则认不出 `1,` ⇒ 每行少记 1 分 ⇒ 与封面总分对不上。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 P 的 ms 夹具：老版式三列表（`Question | Answer | Marks`），题号列右缘 = 120。
 *   · `1(a)` 的 `C1`（1 分）；
 *   · `2` 的 Marks 列是 `1,` + `1`（官方写成 `1, 1` ⇒ 切词成两个词）
 *     ⇒ 不开逗号开关只记 **1** 分；开了记 **2** 分。
 *   ⇒ v3（判据 R）Σ=2；v4（判据 P）Σ=3。
 */
function oldStyleV4Fixture() {
  return [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 70, x1: 118 },
      { text: 'Answer', x0: 380, x1: 420 },
      { text: 'Marks', x0: 690, x1: 716 }
    ] }),
    line({ text: '1(a) value C1', words: [
      { text: '1(a)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'C1', x0: 695, x1: 715 }
    ] }),
    line({ text: '2 value 1, 1', words: [
      { text: '2', x0: 70, x1: 78 },
      { text: 'value', x0: 380, x1: 430 },
      { text: '1,', x0: 690, x1: 700 },
      { text: '1', x0: 702, x1: 712 }
    ] })
  ];
}

{
  /* A175：`commaBareMarks`：按逗号切开，每个纯数字片段各记 1 分；非数字片段丢掉。 */
  check(
    'A175 判据 P：逗号分隔分值（`1,` ⇒ 1 分；`1,1` ⇒ 2 分；`M1,` ⇒ 不认）',
    commaBareMarks('1,').join(',') === '1' &&
      commaBareMarks('1,1').join(',') === '1,1' &&
      commaBareMarks('1, 2').join(',') === '1,2' &&
      commaBareMarks('1').length === 0 &&
      commaBareMarks('M1,').length === 0 &&
      commaBareMarks('').length === 0,
    JSON.stringify({
      one: commaBareMarks('1,'), two: commaBareMarks('1,1'), mixed: commaBareMarks('1, 2'),
      plain: commaBareMarks('1'), code: commaBareMarks('M1,'), empty: commaBareMarks('')
    })
  );
}

{
  /* A176：开关默认关 ⇒ 旧判据逐字不动（Σ=2）；开 `splitCommaMarks` ⇒ Σ=3。 */
  const ls = oldStyleV4Fixture();
  const layout = detectOldLayout(ls);
  const v3Ex = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true, glueParenTokens: true
  });
  const v4Ex = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true,
    glueParenTokens: true, splitCommaMarks: true
  });
  check(
    'A176 判据 P：开关默认关 ⇒ 旧判据逐字不动（Σ=2）；开逗号开关 ⇒ Σ=3',
    v3Ex.sum === 2 && v4Ex.sum === 3 && v4Ex.parts.length === 2 &&
      v4Ex.parts.map((p) => `${p.no}:${p.totalMark}`).join(',') === '1(a):1,2:2',
    JSON.stringify({
      v3: { sum: v3Ex.sum, parts: v3Ex.parts.map((p) => `${p.no}:${p.totalMark}`) },
      v4: { sum: v4Ex.sum, parts: v4Ex.parts.map((p) => `${p.no}:${p.totalMark}`) }
    })
  );
}

{
  /* A177：候选 `old-style-v4` 在夹具（封面 3）上判正（Σ=3、2 单元）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v4', headerMode: 'legacy', variant: 'old-style-v4,legacy' },
    oldStyleV4Fixture(),
    3
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A177 判据 P：old-style-v4 候选在夹具上判正（Σ=3、2 单元 1(a)=1 / 2=2）',
    !!cand && cand.ok === true && cand.mode === 'old-style-v4' && cand.sum === 3 && cand.parts === 2 &&
      cand.matchedParts === 2 && totals === '1(a):1,2:2',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A178：同夹具、封面 4（Σ=3 ≠ 4）⇒ 候选必须判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v4', headerMode: 'legacy', variant: 'old-style-v4,legacy' },
    oldStyleV4Fixture(),
    4
  ).candidate;
  check(
    'A178 判据 P：Σ ≠ 封面（封面 4、Σ=3）⇒ old-style-v4 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 3 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A179：同一夹具上**旧候选 old-style-v3 判负**（它不认 `1,` ⇒ Σ=2 ≠ 3）⇒ 判据 P 是新增候选、不是替换。 */
  const cand = buildCandidate(
    { parser: 'old-style-v3', headerMode: 'legacy', variant: 'old-style-v3,legacy' },
    oldStyleV4Fixture(),
    3
  ).candidate;
  check(
    'A179 判据 P：同一夹具上 old-style-v3 判负（不认 `1,` ⇒ Σ=2 ≠ 3）⇒ 判据 P 是新增候选',
    !!cand && cand.ok === false && cand.sum === 2,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A187：Σ 对得上但有一个小问没读到给分点 ⇒ 候选必须判负（part-without-marks 检查还在）。 */
  const ls = oldStyleV4Fixture();
  ls.push(line({ text: '3 value', words: [
    { text: '3', x0: 70, x1: 78 },
    { text: 'value', x0: 380, x1: 430 }
  ] }));
  const cand = buildCandidate(
    { parser: 'old-style-v4', headerMode: 'legacy', variant: 'old-style-v4,legacy' },
    ls,
    3
  ).candidate;
  check(
    'A187 判据 P：Σ 对得上但有小问没读到给分点 ⇒ old-style-v4 候选判负（part-without-marks）',
    !!cand && cand.ok === false && cand.reason === 'part-without-marks' && cand.sum === 3,
    JSON.stringify({ ok: cand && cand.ok, reason: cand && cand.reason, sum: cand && cand.sum, problems: cand && cand.problems })
  );
}

{
  /* A180：判据 P 那一代整体排在 band-old 之后、bracket-inline-v3 之前（**代际相对顺序**）。 */
  const plan = candidatePlan();
  const pRange = stageRange(plan, 'old-style-v4');
  const qRange = stageRange(plan, 'band-old');
  const oRange = stageRange(plan, 'bracket-inline-v3');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A180 判据 P：判据 P 那一代整体排在 band-old 之后、bracket-inline-v3 之前（代际相对顺序）',
    order.ok && pRange.count > 0 && qRange.last < pRange.first && pRange.last < oRange.first && oRange.count > 0,
    JSON.stringify({ pRange, qRange, oRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A181–A186：判据 O（2026-12-20 新增）—— 行内方括号分值 v3（归属修正）
 *   行首**裸数字**片段只有在**下一个词以 `(` 开头**时才算新小问。
 *   官方答案行常以裸数字开头（`2 correct (1)`）⇒ 被当成新题号 ⇒ 抢走 `[N]`。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 O 的 ms 夹具（实测 0620_m15_ms_52 的版式）：
 *   · `1 (e) …` ⇒ 小问 1(e)；
 *   · `2 correct (1)` ⇒ **评分行**（v1/v2 当成新小问 `2`；v3 不认）；
 *   · `smooth line graph (1) [5]` ⇒ `[5]` 是 1(e) 的官方小问总分
 *     （v1/v2 挂到假小问 `2` 上；v3 挂到 1(e) 上）。
 */
function bracketInlineV3Fixture() {
  return [
    line({ text: '1 (e) appropriate scale for y axis (1)', words: [
      { text: '1', x0: 50, x1: 56 },
      { text: '(e)', x0: 71, x1: 84 },
      { text: 'appropriate', x0: 92, x1: 148 },
      { text: 'scale', x0: 151, x1: 177 },
      { text: 'for', x0: 180, x1: 192 },
      { text: 'y', x0: 196, x1: 201 },
      { text: 'axis', x0: 204, x1: 224 },
      { text: '(1)', x0: 227, x1: 240 }
    ] }),
    line({ text: '2 correct (1)', words: [
      { text: '2', x0: 92, x1: 98 },
      { text: 'correct', x0: 101, x1: 135 },
      { text: '(1)', x0: 138, x1: 152 }
    ] }),
    line({ text: 'smooth line graph (1) [5]', words: [
      { text: 'smooth', x0: 92, x1: 128 },
      { text: 'line', x0: 131, x1: 148 },
      { text: 'graph', x0: 152, x1: 180 },
      { text: '(1)', x0: 183, x1: 196 },
      { text: '[5]', x0: 533, x1: 546 }
    ] })
  ];
}

{
  /* A181：v1/v2 会把评分行 `2 correct (1)` 当成新小问 `2` 并抢走 `[5]`；v3 不认 ⇒ `[5]` 归 1(e)。 */
  const ls = bracketInlineV3Fixture();
  const v2 = parseBracketInlineV2(ls);
  const v3 = parseBracketInlineV3(ls);
  check(
    'A181 判据 O：行首裸数字（下一个词不是 `(`）不当新小问 ⇒ `[5]` 归 1(e)（v2 会挂到假小问 2 上）',
    v2.parts.map((p) => p.no).join(',') === '1(e),2' && v2.sum === 5 && v2.parts[0].totalMark === null &&
      v3.parts.map((p) => p.no).join(',') === '1(e)' && v3.sum === 5 && v3.parts[0].totalMark === 5,
    JSON.stringify({
      v2: { nos: v2.parts.map((p) => p.no), totals: v2.parts.map((p) => p.totalMark), sum: v2.sum },
      v3: { nos: v3.parts.map((p) => p.no), totals: v3.parts.map((p) => p.totalMark), sum: v3.sum }
    })
  );
}

{
  /* A182：开关默认关 ⇒ v2 逐字不动（上面那份夹具上 v2 仍造出假小问 `2`）。 */
  const ls = bracketInlineV3Fixture();
  const v2Default = parseBracketInlineV2(ls);
  const v2On = parseBracketInlineV2(ls, { bareNumberNeedsParen: true });
  check(
    'A182 判据 O：开关默认关 ⇒ v2 逐字不动（仍有假小问 2）；开开关 ⇒ 与 v3 一致',
    v2Default.parts.map((p) => p.no).join(',') === '1(e),2' &&
      v2On.parts.map((p) => p.no).join(',') === '1(e)' &&
      v2On.sum === parseBracketInlineV3(ls).sum,
    JSON.stringify({
      off: v2Default.parts.map((p) => p.no),
      on: v2On.parts.map((p) => p.no),
      v3: parseBracketInlineV3(ls).parts.map((p) => p.no)
    })
  );
}

{
  /* A183：候选 `bracket-inline-v3` 在夹具（封面 5）上判正（Σ=5、1 单元 1(e)=5）。 */
  const cand = buildCandidate(
    { parser: 'bracket-inline-v3', headerMode: null, variant: 'bracket-inline-v3' },
    bracketInlineV3Fixture(),
    5
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A183 判据 O：bracket-inline-v3 候选在夹具上判正（Σ=5、1 单元 1(e)=5）',
    !!cand && cand.ok === true && cand.mode === 'bracket-inline-v3' && cand.sum === 5 && cand.parts === 1 &&
      totals === '1(e):5',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A184：同夹具、封面 6（Σ=5 ≠ 6）⇒ 候选必须判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'bracket-inline-v3', headerMode: null, variant: 'bracket-inline-v3' },
    bracketInlineV3Fixture(),
    6
  ).candidate;
  check(
    'A184 判据 O：Σ ≠ 封面（封面 6、Σ=5）⇒ bracket-inline-v3 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 5 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A185：同一夹具上**旧候选 bracket-inline-v2 判负**（它把 `[5]` 挂到假小问 2 上 ⇒ 1(e) 空）⇒ 判据 O 是新增候选。 */
  const cand = buildCandidate(
    { parser: 'bracket-inline-v2', headerMode: null, variant: 'bracket-inline-v2' },
    bracketInlineV3Fixture(),
    5
  ).candidate;
  check(
    'A185 判据 O：同一夹具上 bracket-inline-v2 判负（1(e) 读不到分值）⇒ 判据 O 是新增候选',
    !!cand && cand.ok === false && cand.sum === 5 && String(cand.detail || '').includes('没读到 [N] 分值'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A188：没有任何小问（ms 里读不到 `[N]`）⇒ 候选不产生（candidate === null，不许瞎猜）。 */
  const ls = [
    line({ text: 'some answer text without any bracket mark', words: [
      { text: 'some', x0: 92, x1: 128 },
      { text: 'answer', x0: 131, x1: 168 }
    ] })
  ];
  const res = buildCandidate({ parser: 'bracket-inline-v3', headerMode: null, variant: 'bracket-inline-v3' }, ls, 10);
  check(
    'A188 判据 O：没有小问 ⇒ 候选不产生（candidate === null）',
    res.candidate === null,
    JSON.stringify({ candidate: res.candidate, problems: res.problems })
  );
}

{
  /* A186：判据 O 那一代整体排在 old-style-v4 之后、old-style-v5 之前（**代际相对顺序**）。
   * ⚠ 2026-12-20（判据 M）：又新增了更靠后的一代（old-style-v5）
   *   ⇒ 「判据 O 必须是最后一代」不再成立 ⇒ 改成盯相对顺序不变量。 */
  const plan = candidatePlan();
  const oRange = stageRange(plan, 'bracket-inline-v3');
  const pRange = stageRange(plan, 'old-style-v4');
  const mRange = stageRange(plan, 'old-style-v5');
  const order = stageOrderOk(plan, STAGES);
  check(
    'A186 判据 O：判据 O 那一代整体排在 old-style-v4 之后、old-style-v5 之前（代际相对顺序）',
    order.ok && oRange.count > 0 && pRange.last < oRange.first && oRange.last < mRange.first && mRange.count > 0,
    JSON.stringify({ oRange, pRange, mRange, total: plan.length, orderOk: order.ok })
  );
}

/* ══════════════════════════════════════════════════════════════════════
 * A189–A196：判据 M（2026-12-20 新增）—— 老版式 · 官方记法 v5（分层给分码）
 *   多分码小问（`A2` / `A3` / `B4`）后面跟的 `C1` / `C2` 是**部分分备选**
 *   ⇒ 不能直加（实测 0625_s23_ms_41 三行直加 ⇒ Σ=98 ≠ 80）。
 *   判据：小问里只要有一个 mark ≥ 2 的给分点 ⇒ 只留**非 C 码**。
 * ══════════════════════════════════════════════════════════════════════ */

/**
 * 判据 M 的 ms 夹具：老版式三列表（`Question | Answer | Marks`），题号列右缘 = 120。
 *   · `1(a)`：`A2`（2 分，多分码）+ `C1`（部分分备选，不累加）⇒ 2 分；
 *   · `1(b)`：`B1` + `B1`（没有多分码 ⇒ 直加）⇒ 2 分；
 *   ⇒ 不开开关 Σ = 2+1+1+1 = 5；开 `tieredCodes` Σ = 2+2 = 4。
 */
function oldStyleV5Fixture() {
  return [
    line({ text: 'Question Answer Marks', words: [
      { text: 'Question', x0: 70, x1: 118 },
      { text: 'Answer', x0: 380, x1: 420 },
      { text: 'Marks', x0: 690, x1: 716 }
    ] }),
    line({ text: '1(a) value A2', words: [
      { text: '1(a)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'A2', x0: 695, x1: 715 }
    ] }),
    line({ text: 'working C1', words: [
      { text: 'working', x0: 380, x1: 440 },
      { text: 'C1', x0: 695, x1: 715 }
    ] }),
    line({ text: '1(b) value B1', words: [
      { text: '1(b)', x0: 70, x1: 100 },
      { text: 'value', x0: 380, x1: 430 },
      { text: 'B1', x0: 695, x1: 715 }
    ] }),
    line({ text: 'more B1', words: [
      { text: 'more', x0: 380, x1: 410 },
      { text: 'B1', x0: 695, x1: 715 }
    ] })
  ];
}

{
  /* A189：`tieredPoints`：多分码小问只留非 C 码；无多分码不动；全是 C 码时回退原样。 */
  const multi = tieredPoints([{ code: 'A2', mark: 2 }, { code: 'C1', mark: 1 }, { code: 'C1', mark: 1 }]);
  const plain = tieredPoints([{ code: 'B1', mark: 1 }, { code: 'C1', mark: 1 }]);
  const mc = tieredPoints([{ code: 'M1', mark: 1 }, { code: 'A2', mark: 2 }, { code: 'C1', mark: 1 }]);
  const onlyC = tieredPoints([{ code: 'C2', mark: 2 }]);
  check(
    'A189 判据 M：多分码小问只留非 C 码（A2/C1/C1 ⇒ A2）；无多分码不动；全是 C 码回退原样',
    multi.length === 1 && multi[0].code === 'A2' &&
      plain.length === 2 &&
      mc.map((x) => x.code).join(',') === 'M1,A2' &&
      onlyC.length === 1 && onlyC[0].code === 'C2',
    JSON.stringify({
      multi: multi.map((x) => x.code), plain: plain.map((x) => x.code),
      mc: mc.map((x) => x.code), onlyC: onlyC.map((x) => x.code)
    })
  );
}

{
  /* A190：开关默认关 ⇒ 旧判据逐字不动（v4 Σ=5）；开 `tieredCodes` ⇒ Σ=4。 */
  const ls = oldStyleV5Fixture();
  const layout = detectOldLayout(ls);
  const v4Ex = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true,
    glueParenTokens: true, splitCommaMarks: true
  });
  const v5Ex = extractOldStyleMarkPoints(ls, layout, {
    questionInColumn: true, skipParenCodes: true, questionColumnSlack: 2, followThroughMarks: true,
    glueParenTokens: true, splitCommaMarks: true, tieredCodes: true
  });
  check(
    'A190 判据 M：开关默认关 ⇒ 旧判据逐字不动（Σ=5）；开分层开关 ⇒ Σ=4',
    v4Ex.sum === 5 && v5Ex.sum === 4 &&
      v5Ex.parts.map((p) => `${p.no}:${p.totalMark}`).join(',') === '1(a):2,1(b):2',
    JSON.stringify({
      v4: { sum: v4Ex.sum, parts: v4Ex.parts.map((p) => `${p.no}:${p.totalMark}`) },
      v5: { sum: v5Ex.sum, parts: v5Ex.parts.map((p) => `${p.no}:${p.totalMark}`) }
    })
  );
}

{
  /* A191：候选 `old-style-v5` 在夹具（封面 4）上判正（Σ=4、2 单元 1(a)=2 / 1(b)=2）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v5', headerMode: 'legacy', variant: 'old-style-v5,legacy' },
    oldStyleV5Fixture(),
    4
  ).candidate;
  const totals = cand && Array.isArray(cand.detailParts) ? cand.detailParts.map((p) => `${p.no}:${p.totalMark}`).join(',') : '';
  check(
    'A191 判据 M：old-style-v5 候选在夹具上判正（Σ=4、2 单元 1(a)=2 / 1(b)=2）',
    !!cand && cand.ok === true && cand.mode === 'old-style-v5' && cand.sum === 4 && cand.parts === 2 &&
      cand.matchedParts === 2 && totals === '1(a):2,1(b):2',
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, parts: cand && cand.parts, totals, problems: cand && cand.problems })
  );
}

{
  /* A192：同夹具、封面 5（Σ=4 ≠ 5）⇒ 候选必须判负（不是「永远判正」）。 */
  const cand = buildCandidate(
    { parser: 'old-style-v5', headerMode: 'legacy', variant: 'old-style-v5,legacy' },
    oldStyleV5Fixture(),
    5
  ).candidate;
  check(
    'A192 判据 M：Σ ≠ 封面（封面 5、Σ=4）⇒ old-style-v5 候选判负（ok=false）',
    !!cand && cand.ok === false && cand.sum === 4 && String(cand.detail || '').includes('≠ 封面总分'),
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A193：同一夹具上**旧候选 old-style-v4 判负**（它直加 ⇒ Σ=5 ≠ 4）⇒ 判据 M 是新增候选、不是替换。 */
  const cand = buildCandidate(
    { parser: 'old-style-v4', headerMode: 'legacy', variant: 'old-style-v4,legacy' },
    oldStyleV5Fixture(),
    4
  ).candidate;
  check(
    'A193 判据 M：同一夹具上 old-style-v4 判负（直加 ⇒ Σ=5 ≠ 4）⇒ 判据 M 是新增候选',
    !!cand && cand.ok === false && cand.sum === 5,
    JSON.stringify({ ok: cand && cand.ok, sum: cand && cand.sum, detail: cand && cand.detail })
  );
}

{
  /* A194：Σ 对得上但有一个小问没读到给分点 ⇒ 候选必须判负（part-without-marks 检查还在）。 */
  const ls = oldStyleV5Fixture();
  ls.push(line({ text: '2 value', words: [
    { text: '2', x0: 70, x1: 78 },
    { text: 'value', x0: 380, x1: 430 }
  ] }));
  const cand = buildCandidate(
    { parser: 'old-style-v5', headerMode: 'legacy', variant: 'old-style-v5,legacy' },
    ls,
    4
  ).candidate;
  check(
    'A194 判据 M：Σ 对得上但有小问没读到给分点 ⇒ old-style-v5 候选判负（part-without-marks）',
    !!cand && cand.ok === false && cand.reason === 'part-without-marks' && cand.sum === 4,
    JSON.stringify({ ok: cand && cand.ok, reason: cand && cand.reason, sum: cand && cand.sum, problems: cand && cand.problems })
  );
}

{
  /* A195：判据 M 那一代整体排在 bracket-inline-v3 之后，且是当前最后一代（代际相对顺序）。 */
  const plan = candidatePlan();
  const mRange = stageRange(plan, 'old-style-v5');
  const oRange = stageRange(plan, 'bracket-inline-v3');
  const order = stageOrderOk(plan, STAGES);
  const allLast = plan.filter((s) => s.stage === STAGES[STAGES.length - 1]);
  check(
    'A195 判据 M：判据 M 那一代整体排在 bracket-inline-v3 之后，且是当前最后一代（代际相对顺序）',
    order.ok && mRange.count > 0 && oRange.last < mRange.first && mRange.last === plan.length - 1 &&
      allLast.length === mRange.count && STAGES[STAGES.length - 1] === 'old-style-v5',
    JSON.stringify({ mRange, oRange, total: plan.length, orderOk: order.ok })
  );
}

{
  /* A196：`tieredPoints` 不改原数组（纯函数纪律）。 */
  const src = [{ code: 'A2', mark: 2 }, { code: 'C1', mark: 1 }];
  const out = tieredPoints(src);
  check(
    'A196 判据 M：`tieredPoints` 不改原数组（纯函数）',
    src.length === 2 && out.length === 1 && src[1].code === 'C1',
    JSON.stringify({ srcLen: src.length, outLen: out.length })
  );
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
