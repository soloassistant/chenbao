/**
 * 手写卷面「作答 → 自评」数据层单测（2026-12-13）。
 *
 * 守的是 `src/services/paperAnswer.ts` 的五类行为：
 *   A. 锚点命中 / 不命中（含笔宽外扩、非法锚点）
 *   B. 跨题笔迹不串（且**不复制、不改写**原始笔迹）
 *   C. 给分点求和与满分上限（含 mark-mismatch 守卫、手工给分守卫）
 *   D. 选择题提交前不泄露答案，提交后才统一给答案
 *   E. 空作答不产生假数据（空页、未勾分、未评不等于 0 分、坏快照不串卷）
 *
 * 用 esbuild 就地编译 src 源码跑（与 `.tools/test-mock-exam.mjs` 同一套脚手架），
 * 不走 dist —— 构建产物会被压缩改名，断言会失焦。
 */
import esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) {
    pass += 1;
    console.log(`  \u2713 ${msg}`);
  } else {
    fail += 1;
    console.log(`  \u2717 ${msg}${detail ? '  \u2192 ' + detail : ''}`);
  }
};

const HARNESS = `
import {
  ANSWER_BOOK_KEY_PREFIX,
  answerBookKey,
  createAnswerBook,
  restoreAnswerBook,
  extractQuestionInk,
  hitStrokeIndexes,
  clipStrokesToAnchor,
  toStrokeRanges,
  toPageInkRef,
  evaluateSelfAssess
} from './services/paperAnswer';
globalThis.__t = {
  ANSWER_BOOK_KEY_PREFIX, answerBookKey, createAnswerBook, restoreAnswerBook,
  extractQuestionInk, hitStrokeIndexes, clipStrokesToAnchor, toStrokeRanges, toPageInkRef,
  evaluateSelfAssess
};
`;

const built = await esbuild
  .build({
    stdin: { contents: HARNESS, loader: 'ts', resolveDir: path.join(ROOT, 'src') },
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    write: false,
    minify: false,
    treeShaking: false,
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') },
    nodePaths: [path.join(ROOT, 'node_modules')]
  })
  .catch((e) => {
    console.error('[FAIL] esbuild 编译失败：', e && e.message ? e.message : e);
    process.exit(2);
  });

const sandbox = { console, globalThis: undefined };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(built.outputFiles[0].text, sandbox);
} catch (e) {
  console.error('[FAIL] 运行失败：', e && e.message ? e.message : e);
  process.exit(2);
}

const T = sandbox.__t;

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

const PAGE = { w: 1000, h: 1415 };

/** 左半 / 右半两个相邻锚点（共用 x=5000 这条边） */
const Q_LEFT = { page: 1, no: '1', x: 500, y: 500, w: 4500, h: 4000, qpHash: 'h1' };
const Q_RIGHT = { page: 1, no: '2', x: 5000, y: 500, w: 4500, h: 4000, qpHash: 'h1' };

const stroke = (width, ...quads) => ({ tool: 'pen', color: '#1b2432', width, points: quads.flat() });
const page = (strokes) => ({ version: 1, strokes, anchorsVersion: 1, updatedAt: 0 });

function mkStructure() {
  return {
    title: '单测卷',
    totalMarks: 14,
    durationMin: 90,
    questions: [
      {
        no: '1',
        mark: 5,
        kind: 'written',
        stem: '证明题',
        options: [],
        answer: [],
        command: '',
        pageIndex: 1
      },
      {
        no: '2',
        mark: 2,
        kind: 'mc',
        stem: '选一个',
        options: ['x = 1', 'x = 2'],
        answer: ['x = 2'],
        command: '',
        pageIndex: 1
      },
      {
        no: '3',
        mark: 2,
        kind: 'numeric',
        stem: '填数',
        options: [],
        answer: ['4'],
        command: '',
        pageIndex: 1
      },
      {
        no: '4',
        mark: 5,
        kind: 'written',
        stem: '英语开放题（无给分点）',
        options: [],
        answer: [],
        command: '',
        pageIndex: 1
      }
    ],
    markScheme: [{ no: '1', totalMark: 5, points: [
      { code: 'M1', mark: 1, text: '第一步' },
      { code: 'M1', mark: 1, text: '第二步' },
      { code: 'A1', mark: 1, text: '结果' },
      { code: 'A1', mark: 1, text: '化简' },
      { code: 'B1', mark: 1, text: '结论' }
    ] }]
  };
}

/** 给分点合计 11 ≠ 标称 5：官方数据没解析全时不许给分 */
function mkMismatchStructure() {
  const s = mkStructure();
  s.markScheme[0].points = [
    { code: 'M1', mark: 5, text: 'a' },
    { code: 'A1', mark: 6, text: 'b' }
  ];
  return s;
}

function mkBook(over = {}) {
  return T.createAnswerBook({ paperId: '9709_s24_qp_11', qpHash: 'h1', structure: mkStructure(), ...over });
}

const INK = [
  // 0：落在左半锚点里
  stroke(4, [1000, 1000, 255, 0], [1500, 1500, 255, 40]),
  // 1：落在右半锚点里
  stroke(4, [7000, 1000, 255, 0], [7500, 1500, 255, 40]),
  // 2：横穿整页（两个框都穿）
  stroke(4, [0, 2000, 255, 0], [8000, 2000, 255, 100])
];

/* ------------------------------------------------------------------ *
 * A. 锚点命中 / 不命中
 * ------------------------------------------------------------------ */
console.log('\nA. 锚点命中 / 不命中');
{
  const doc = page([INK[0], INK[1]]);
  ok(T.hitStrokeIndexes(doc, Q_LEFT, PAGE).join(',') === '0', '左半锚点只命中 0 号笔迹');
  ok(T.hitStrokeIndexes(doc, Q_RIGHT, PAGE).join(',') === '1', '右半锚点只命中 1 号笔迹');

  const far = { page: 1, no: '9', x: 9000, y: 9000, w: 500, h: 500 };
  ok(T.hitStrokeIndexes(doc, far, PAGE).length === 0, '空白区域锚点：不命中');

  const got = T.extractQuestionInk(doc, Q_LEFT, PAGE);
  ok(got.touched === true && got.strokeIndexes.join(',') === '0', '提取命中：touched=true 且下标 [0]');
  ok(got.strokes.length === 1 && got.strokes[0] === doc.strokes[0], '提取到的是原始笔迹对象本身（同一引用，不是副本）');
  ok(got.ranges.length === 1 && got.ranges[0].from === 0 && got.ranges[0].to === 0, '区间形式与下标等价');

  const miss = T.extractQuestionInk(doc, far, PAGE);
  ok(miss.touched === false && miss.strokes.length === 0 && miss.strokeIndexes.length === 0, '不命中：空结果，不补假笔迹');
  ok(miss.page === 1 && miss.anchorNo === '9', '不命中仍回填页号与题号（便于 UI 说「这题没写」）');

  const empty = T.extractQuestionInk(page([]), Q_LEFT, PAGE);
  ok(empty.touched === false && empty.strokes.length === 0, '空页：touched=false，不抛错');

  // 笔宽外扩：笔迹贴着框外，但笔迹很粗 ⇒ 视觉上已经压进框里 ⇒ 算命中
  const wide = page([stroke(200, [1000, 4700, 255, 0], [2000, 4700, 255, 40])]);
  ok(T.hitStrokeIndexes(wide, Q_LEFT, PAGE).length === 1, '笔宽外扩后压到锚点框：算命中（按底图尺寸换算）');
  const thin = page([stroke(2, [1000, 4700, 255, 0], [2000, 4700, 255, 40])]);
  ok(T.hitStrokeIndexes(thin, Q_LEFT, PAGE).length === 0, '同一位置细笔不算命中（对照组）');

  ok(T.hitStrokeIndexes(page([INK[0]]), { ...Q_LEFT, w: 0 }, PAGE).length === 0, '非法锚点（w=0）：不命中且不抛错');
  ok(T.hitStrokeIndexes(null, Q_LEFT, PAGE).length === 0, '文档为 null：不命中且不抛错');
}

/* ------------------------------------------------------------------ *
 * B. 跨题笔迹不串（不复制、不改写）
 * ------------------------------------------------------------------ */
console.log('\nB. 跨题笔迹不串 / 只取不改');
{
  const doc = page([INK[0], INK[1]]);
  const before = JSON.stringify(doc);
  const left = T.extractQuestionInk(doc, Q_LEFT, PAGE);
  const right = T.extractQuestionInk(doc, Q_RIGHT, PAGE);
  ok(!left.strokeIndexes.some((i) => right.strokeIndexes.includes(i)), '左右两题取到的下标集合不相交');
  ok(left.strokes.every((s) => s !== doc.strokes[1]), '左题结果里没有右题的笔迹对象');
  ok(right.strokes.every((s) => s !== doc.strokes[0]), '右题结果里没有左题的笔迹对象');
  ok(JSON.stringify(doc) === before, '取笔迹前后原始文档逐字节不变（不改写）');

  // 横穿两题的那一笔：两题都会命中（它确实穿过了两个框），但只是引用同一对象
  const span = page([INK[2]]);
  const spanBefore = JSON.stringify(span);
  const l2 = T.extractQuestionInk(span, Q_LEFT, PAGE);
  const r2 = T.extractQuestionInk(span, Q_RIGHT, PAGE);
  ok(l2.touched && r2.touched && l2.strokes[0] === r2.strokes[0], '横穿题只是同一笔被两题同时引用（不是复制成两份）');
  ok(JSON.stringify(span) === spanBefore, '横穿题取用后原始笔迹仍不变');

  // 裁剪视图：派生数据，回写不了原始笔迹
  const clipped = T.clipStrokesToAnchor(page([INK[2]]), Q_LEFT, PAGE);
  ok(clipped.length === 1 && clipped[0].derived === true, '裁剪返回派生视图（derived=true）');
  const pts = clipped[0].points;
  ok(pts[0] === Q_LEFT.x && pts[4] === Q_LEFT.x + Q_LEFT.w, '裁剪把线段切断在锚点框左右边界（500 → 4500）', `实际 ${pts[0]} → ${pts[4]}`);
  ok(pts[1] === 2000 && pts[5] === 2000, '裁剪保留原线段的 y');
  ok(INK[2].points[0] === 0 && INK[2].points[4] === 8000, '裁剪**没有**改动入参笔迹的坐标');
  const outside = T.clipStrokesToAnchor(page([stroke(4, [9000, 9000, 255, 0], [9500, 9500, 255, 9])]), Q_LEFT, PAGE);
  ok(outside.length === 0, '完全在框外的笔迹裁剪后为空（不伪造一段线）');

  ok(T.toStrokeRanges([3, 4, 5, 9]).map((r) => `${r.from}-${r.to}`).join(',') === '3-5,9-9', '下标压成连续区间');
}

/* ------------------------------------------------------------------ *
 * C. 给分点求和与满分上限
 * ------------------------------------------------------------------ */
console.log('\nC. 给分点求和与满分上限');
{
  const book = mkBook();
  book.setSelfAssessTicks('1', ['p0', 'p2']);
  const r = book.selfAssess('1');
  ok(r && r.mode === 'points' && r.usable === true, '给分点合计 = 标称分值 ⇒ 可自评');
  ok(r.awarded === 2 && r.max === 5, '勾 p0+p2 ⇒ 2 分 / 满分 5', `实际 ${r.awarded}/${r.max}`);
  ok(r.points.length === 5 && r.points[0].hit === true && r.points[1].hit === false, '逐点命中状态正确');
  ok(r.points[0].awarded === 1 && r.points[1].awarded === 0, '逐点得分：命中给分点分值，未命中 0');
  ok(r.missed.join(',') === 'p1,p3,p4', '未勾的给分点列在 missed 里');
  ok(r.points.map((p) => p.key).join(',') === 'p0,p1,p2,p3,p4', '条目键是 p0/p1…（与 PR #242 buildSelfAssessItems 同格式）');
  ok(r.points[0].code === 'M1' && r.points[1].code === 'M1', '重复的给分点编号各自独立成项（M1 两次都能勾）');

  book.setSelfAssessTicks('1', ['p0', 'p1', 'p2', 'p3', 'p4']);
  const full = book.selfAssess('1');
  ok(full.awarded === 5 && full.awarded === full.max, '全勾 ⇒ 满分且不超过满分上限');
  ok(full.missed.length === 0, '全勾 ⇒ missed 为空');

  book.setSelfAssessTicks('1', ['p0', 'p0', 'p2', 'zz']);
  const dup = book.selfAssess('1');
  ok(dup.awarded === 2, '重复勾同一给分点只算一次');
  ok(dup.unknown.join(',') === 'zz', '勾到对不上的键 ⇒ 进 unknown，不加分也不静默吞掉');

  book.setSelfAssessTicks('1', []);
  const none = book.selfAssess('1');
  ok(none.awarded === 0 && none.max === 5 && none.evaluated === false, '一个点都没勾：0 分但 evaluated=false（不是「评了 0 分」）');

  const bad = T.createAnswerBook({ paperId: 'p', qpHash: 'h', structure: mkMismatchStructure() });
  bad.setSelfAssessTicks('1', ['p0']);
  const b = bad.selfAssess('1');
  ok(b.usable === false && b.reason === 'mark-mismatch', '给分点合计 ≠ 标称分值 ⇒ 不可自评（mark-mismatch）');
  ok(b.awarded === 0 && b.evaluated === false, '不可自评时不产生分数');

  // 手工给分（英语类：没有给分点）
  const manual = mkBook();
  ok(manual.selfAssess('4').mode === 'manual', '没有给分点 ⇒ 手工给分模式');
  manual.setManualScore('4', 6);
  const over = manual.selfAssess('4');
  ok(over.ok === false && over.reason === 'out-of-range' && over.awarded === 0, '手工给分超过满分 ⇒ 拒绝，不给分');
  manual.setManualScore('4', 2.5);
  ok(manual.selfAssess('4').ok === false && manual.selfAssess('4').reason === 'not-integer', '手工给分必须是整数');
  manual.setManualScore('4', 3);
  const scored = manual.selfAssess('4');
  ok(scored.ok === true && scored.awarded === 3 && scored.max === 5 && scored.evaluated === true, '手工给分 3/5 生效');
  manual.setManualScore('4', '');
  ok(manual.selfAssess('4').evaluated === false, '清空手工分 ⇒ evaluated=false');

  const summary = mkBook();
  summary.setSelfAssessTicks('1', ['p0', 'p1']);
  summary.setManualScore('4', 2);
  const s = summary.summary();
  ok(s.selfAssess.evaluated === 2 && s.selfAssess.awarded === 4 && s.selfAssess.max === 10, '整卷自评合计只加已评的题（2+2 / 5+5）', JSON.stringify(s.selfAssess));
  ok(s.selfAssess.pending.length === 0, '已评题不出现在 pending');
  const zero = mkBook();
  zero.setSelfAssessTicks('1', []);
  ok(zero.summary().selfAssess.evaluated === 0 && zero.summary().selfAssess.pending.join(',') === '1,4', '空勾分不进合计，列在 pending');
  const unusable = T.createAnswerBook({ paperId: 'p', qpHash: 'h', structure: mkMismatchStructure() });
  const u = unusable.summary();
  ok(u.selfAssess.unusable.length === 1 && u.selfAssess.unusable[0].no === '1' && u.selfAssess.max === 0, '不可自评的题登记在 unusable，且不计满分');
}

/* ------------------------------------------------------------------ *
 * D. 选择题：提交前不泄露答案
 * ------------------------------------------------------------------ */
console.log('\nD. 选择题提交前不泄露答案');
{
  const book = mkBook();
  ok(book.phase === 'exam', '初始阶段是 exam');
  ok(book.pickChoice('2', 'x = 1') === true, '单选题可以选（这里故意选错项）');
  ok(book.pickChoice('3', ' 4 ') === true, '数值题可以填');
  ok(book.pickChoice('1', '乱写') === false, '解答题不接受选择（拒绝，不静默写入）');

  ok(book.reviewChoices() === null, '提交前 reviewChoices() = null（没有对错可给）');
  ok(JSON.stringify(book.choices()) === JSON.stringify({ 2: 'x = 1', 3: '4' }), '提交前只给「选了什么」');

  const preRows = book.summary().rows.filter((r) => r.choice);
  ok(preRows.length === 2, '两道理科客观题各占一行');
  ok(preRows.every((r) => r.choice.correct === null && r.choice.awarded === null && r.choice.graded === false), '提交前 correct/awarded 是 null（不知道 ≠ 错）');
  const pre = book.summary();
  ok(pre.objective.graded === false && pre.objective.awarded === 0, '提交前客观题不计分');
  ok(pre.objective.max === 4, '提交前可以给印刷满分（4 分），但这不是得分');
  ok(pre.objective.picked === 2, '提交前能知道「答了几题」');

  ok(book.questions().every((q) => !('answer' in q)), '题目视图不带官方答案字段');
  const snapText = JSON.stringify(book.snapshot());
  ok(snapText.indexOf('"answer"') === -1 && snapText.indexOf('markScheme') === -1, '快照里没有答案/评分标准');
  ok(book.snapshot().entries.every((e) => !('answer' in e)), '快照条目里没有答案字段');

  const res = book.submitChoices(1700000000000);
  ok(res.ok === true && book.phase === 'graded', '交卷后进入 graded');
  const review = book.reviewChoices();
  ok(review !== null && review.total.awarded === 2 && review.total.max === 4, '提交后统一判分：错 1 题、对 1 题 ⇒ 2/4', JSON.stringify(review && review.total));
  ok(review.graded.find((g) => g.no === '2').correct === false, '选错的题判错');
  ok(review.graded.find((g) => g.no === '3').correct === true, '数值题按容差判对');
  ok(JSON.stringify(review.key) === JSON.stringify({ 2: ['x = 2'], 3: ['4'] }), '提交后才给官方答案');
  ok(JSON.stringify(book.choices()) === JSON.stringify({ 2: 'x = 1', 3: '4' }), '交卷不改写用户选项');
  const after = book.summary();
  ok(after.rows.find((r) => r.no === '2').choice.correct === false && after.rows.find((r) => r.no === '2').choice.awarded === 0, '提交后行内带对错');
  ok(book.submitChoices(1800000000000).ok === true && book.reviewChoices().submittedAt === 1700000000000, '重复交卷幂等（保留首次交卷时刻）');

  const blank = mkBook();
  blank.submitChoices(1);
  const blankReview = blank.reviewChoices();
  ok(blankReview.total.awarded === 0 && blankReview.graded.every((g) => g.correct === false), '整卷空白交卷 ⇒ 0 分，不抛错');
}

/* ------------------------------------------------------------------ *
 * E. 空作答不产生假数据
 * ------------------------------------------------------------------ */
console.log('\nE. 空作答不产生假数据');
{
  const book = mkBook();
  ok(book.entry('1') === null, '没动过的题没有条目（不预先建一条空记录）');
  ok(book.entries().length === 0, '空卷的 entries 为空');
  ok(book.snapshot().entries.length === 0, '空卷快照没有幽灵行');

  const s = book.summary();
  ok(s.selfAssess.evaluated === 0 && s.selfAssess.awarded === 0 && s.selfAssess.max === 0, '空卷自评合计是 0/0（不是「0 分 / 满分 10」）');
  ok(s.selfAssess.pending.join(',') === '1,4', '未评的主观题列在 pending');
  ok(s.rows.find((r) => r.no === '1').self.evaluated === false, '行内 self.evaluated=false');

  ok(T.toPageInkRef(T.extractQuestionInk(page([]), Q_LEFT, PAGE)) === null, '空页取引用 ⇒ null');
  book.setInk('1', { page: 1, strokeIndexes: [], ranges: [] });
  ok(book.entry('1').ink === null && book.entry('1').answered === false, '写入空下标 ⇒ 笔迹引用为 null、不算已作答');
  ok(book.entry('1').done === false, '没作答的题 done=false');

  book.setInk('1', { page: 1, strokeIndexes: [5, 2, 2], ranges: [] });
  const e = book.entry('1');
  ok(e.ink.strokeIndexes.join(',') === '2,5', '写笔迹引用会去重并排序（下标即 id）');
  ok(e.ink.ranges.map((r) => `${r.from}-${r.to}`).join(',') === '2-2,5-5', '区间由下标推导，不信调用方传的 ranges');
  ok(e.answered === true && e.done === true, '有笔迹 ⇒ answered / done 由痕迹推导');

  book.setDone('1', false);
  ok(book.entry('1').done === false, '显式 setDone(false) 覆盖推导值');
  book.setDone('1', null);
  ok(book.entry('1').done === true, 'setDone(null) 交回推导');

  ok(T.answerBookKey('p', 'h1') !== T.answerBookKey('p', 'h2'), '锚点版本不同 ⇒ 身份键不同（分卷）');
  ok(T.answerBookKey('p', 'h1') === 'paperAnswer:p:h1' && T.ANSWER_BOOK_KEY_PREFIX === 'paperAnswer:', '身份键格式固定');
  ok(T.answerBookKey('p', '') === T.answerBookKey('p', null), '没带 qpHash ⇒ 退化为按 paperId 分卷');
  let threw = false;
  try {
    T.createAnswerBook({ paperId: '  ', qpHash: 'h', structure: mkStructure() });
  } catch {
    threw = true;
  }
  ok(threw === true, 'paperId 为空 ⇒ 直接抛错（不把不同卷的作答混到一个键上）');

  const full = mkBook();
  full.setInk('1', { page: 1, strokeIndexes: [0, 1], ranges: [] });
  full.setSelfAssessTicks('1', ['p0']);
  full.setManualScore('4', 2);
  full.pickChoice('2', 'x = 2');
  full.submitChoices(1660000000000);
  const snap = full.snapshot();
  const back = T.restoreAnswerBook({ paperId: '9709_s24_qp_11', qpHash: 'h1', structure: mkStructure() }, snap);
  ok(back.key === full.key, '快照恢复：身份键一致');
  ok(back.entry('1').ink.strokeIndexes.join(',') === '0,1' && back.entry('1').ticks.join(',') === 'p0', '快照恢复：笔迹引用与勾分都在');
  ok(back.selfAssess('1').awarded === 1, '快照恢复后自评分能重算');
  ok(back.phase === 'graded' && back.reviewChoices() !== null && back.reviewChoices().submittedAt === 1660000000000, '快照恢复：交卷状态与时刻都在');

  const wrong = T.createAnswerBook({ paperId: '9709_s24_qp_11', qpHash: 'h2', structure: mkStructure() });
  const ghost = T.restoreAnswerBook(
    { paperId: '9709_s24_qp_11', qpHash: 'h2', structure: mkStructure() },
    snap
  );
  ok(ghost.key === wrong.key && ghost.entry('1') === null && ghost.entries().length === 0, '快照与当前锚点版本不符 ⇒ 整份丢弃（不串卷）');
  ok(T.restoreAnswerBook({ paperId: 'x', qpHash: 'h', structure: mkStructure() }, null).entries().length === 0, '空快照 ⇒ 空卷，不抛错');

  const direct = T.evaluateSelfAssess(
    { no: '1', mark: 2, kind: 'mc', stem: '', options: ['a', 'b'], answer: ['a'], command: '', pageIndex: 0 },
    [{ code: 'M1', mark: 2, text: 'x' }],
    ['p0'],
    null
  );
  ok(direct === null, '客观题不进自评（返回 null，不给一个假的主观分）');
}

/* ------------------------------------------------------------------ *
 * 结果
 * ------------------------------------------------------------------ */
console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'}  ${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exit(1);
