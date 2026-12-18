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

const { extractLineMarkPoints, checkPaperTotal, checkQuestionTotals, totalGranularity, summarizeExtraction, gapsMatchPapers, collectRegisteredMsKeys } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-line-marks.mjs')).href
);
const { extractMarkPoints, summarizeParts, alternativesMatchTotal, parseMarksColumn, isAlternativeHeading } = await import(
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
  splitPartTokens
} = await import(pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-old-style.mjs')).href);
/* 2026-12-18：行内方括号分值版式（2015 旧卷 `… ; [1]`） */
const { parseBracketInline, acceptPartChange, bracketMarksOf } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-bracket-inline.mjs')).href
);
/* 2026-12-19：共享表头层（列头别名 + 「整行都是列标签」判据） */
const { detectHeaderRepeated, isHeaderRow, headerWordsOf, headerFingerprint } = await import(
  pathToFileURL(path.join(ROOT, '.tools', 'lib', 'ms-header.mjs')).href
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

  /* A67：整行都是列标签才算表头；**散文行不算**（说明段落里到处是 mark scheme） */
  const prose = headerWordsOf([
    { text: 'This', x0: 60, x1: 90 },
    { text: 'mark', x0: 95, x1: 120 },
    { text: 'scheme', x0: 125, x1: 165 },
    { text: 'is', x0: 170, x1: 180 },
    { text: 'published', x0: 185, x1: 250 }
  ]);
  const realHdr = headerWordsOf([
    { text: 'Question', x0: 62, x1: 116 },
    { text: 'Expected', x0: 132, x1: 190 },
    { text: 'Answers', x0: 184, x1: 235 },
    { text: 'Marks', x0: 498, x1: 538 },
    { text: 'Additional', x0: 544, x1: 600 },
    { text: 'Guidance', x0: 601, x1: 660 }
  ]);
  check('A67 表头判据：整行都是列标签才算；散文行（This mark scheme is published…）不算',
    prose.allLabels === false && prose.leftover.length > 0 &&
      realHdr.allLabels === true && realHdr.question && realHdr.marks && realHdr.guidance,
    JSON.stringify({ proseLeftover: prose.leftover, realAllLabels: realHdr.allLabels }));

  /* A68：三列版（`Question | Answer | Marks`，没有 Guidance）也要认 */
  const three = headerWordsOf([
    { text: 'Question', x0: 72, x1: 120 },
    { text: 'Answer', x0: 390, x1: 440 },
    { text: 'Marks', x0: 699, x1: 740 }
  ]);
  check('A68 三列版式（Question|Answer|Marks，没有 Guidance）必须认成表头',
    three.allLabels === true && three.question && three.answer && three.marks && !three.guidance &&
      isHeaderRow([
        { text: 'Question', x0: 72, x1: 120 },
        { text: 'Answer', x0: 390, x1: 440 },
        { text: 'Marks', x0: 699, x1: 740 }
      ]),
    JSON.stringify({ allLabels: three.allLabels, hasGuidance: !!three.guidance }));

  /* A69：多个候选表头时取**重复次数最多**的；且列边界按 Marks 标签算 */
  const hdrLines = [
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
  check('A69 表头定位：取重复次数最多的表头；列边界按 Marks 标签算；散文行不影响',
    !!h && h.index === 0 && h.repeat === 2 &&
      h.marksLeft === 435 - 6 && h.marksRight === 467 + 12 &&
      h.questionRight === 105 + 2 && h.answerLeft === 107 + 2,
    JSON.stringify(h && { index: h.index, repeat: h.repeat, marksLeft: h.marksLeft, marksRight: h.marksRight, words: h.words }));
}

console.log(`\nPASS ${pass} / FAIL ${fail}`);
if (fail) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
