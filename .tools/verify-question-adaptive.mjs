#!/usr/bin/env node
/**
 * verify-question-adaptive.mjs —— 自适应练习规划器门禁（2026-12-14）
 *
 * ## 为什么要有这个门禁
 *
 * 「点一个科目就开始做题、下一题按错题和连对数自动排」这条链路，
 * 判定逻辑**只有一份**：`src/utils/questionBankAdaptive.ts`。
 * 本门禁**直接调用那个纯函数**、用构造输入断言行为 ——
 * **不读源码正则守行为**（读源码只能证明「代码长这样」，证明不了「跑起来是这样」）。
 *
 * ## 覆盖的判定（每条都有对应的变异用例，见 .tools/mutations-question-adaptive.mjs）
 *
 *   A. 出题顺序：错题优先 / 连对换型 / 连对升难 / 答错补练 / 新题 / 兜底 / 池子出完
 *   B. 诚实降级：换不了型、升不了难度、没有同知识点 —— 都必须**如实登记**，不许假装做到
 *   C. 会话推进：连对计数、已出过的题不重复出、状态推进
 *   D. 科目入口：题数/错题数/题型集合全部派生
 *   E. 接线：题库页与答题视图把「对错」如实交回规划器（不许写死 true）
 *
 * 用法：node .tools/verify-question-adaptive.mjs
 * 退出码：0 = 全绿；1 = 有断言不成立。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTsImpl } from './lib/ts-shared.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`); }
};

/* ── 共享实现（判定逻辑的唯一真源）──────────────────────────────────────── */
const impl = await loadTsImpl('src/utils/questionBankAdaptive.ts');
const {
  planNextQuestion,
  applyAnswer,
  createAdaptiveSession,
  subjectOptions,
  singleTypeSubjectCount,
  isDueForReview,
  correctRateOf,
  ADAPTIVE_TYPE_SWITCH_STREAK,
  ADAPTIVE_DIFFICULTY_UP_STREAK,
  ADAPTIVE_REVIEW_CORRECT_RATE
} = impl;

for (const fn of ['planNextQuestion', 'applyAnswer', 'createAdaptiveSession', 'subjectOptions']) {
  if (typeof impl[fn] !== 'function') {
    console.error(`✗ 共享实现缺少导出函数 ${fn}（src/utils/questionBankAdaptive.ts）`);
    process.exit(1);
  }
}

/* ── 夹具 ────────────────────────────────────────────────────────────────── */
function makeQ(id, over = {}) {
  return {
    id,
    stemHash: `h_${id}`,
    stem: `stem ${id}`,
    options: [{ key: 'A', text: 'a' }, { key: 'B', text: 'b' }],
    type: 'single',
    answerKey: 'A',
    examSystem: 'alevel',
    board: 'cie',
    subject: 'mathematics',
    level: 'as',
    knowledgeTags: ['algebra and functions'],
    difficulty: 2,
    source: 'manual',
    langCode: 'en',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over
  };
}

function makeEntry(questionId, over = {}) {
  return {
    questionId,
    attempts: 1,
    correctCount: 0,
    wrongCount: 1,
    lastCorrect: false,
    lastAnsweredAt: '2026-01-02T00:00:00.000Z',
    ...over
  };
}

function sess(over = {}) {
  return {
    examSystem: 'alevel',
    subject: 'mathematics',
    served: [],
    streak: 0,
    lastQuestionId: null,
    lastType: null,
    lastDifficulty: null,
    lastCorrect: null,
    ...over
  };
}

const plan = (session, questions, entries = []) => planNextQuestion({ session, questions, questions, entries });

/* ── A. 出题顺序 ─────────────────────────────────────────────────────────── */
console.log('\n── A. 出题顺序：错题优先 / 连对换型 / 升难度 / 答错补练 ──');

{
  // 刚答错 q1（难度 3）⇒ 同知识点、难度不高于 3 的 q2
  const questions = [
    makeQ('q1', { difficulty: 3 }),
    makeQ('q2', { difficulty: 2 }),
    makeQ('q3', { knowledgeTags: ['coordinate geometry'], difficulty: 1 })
  ];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: false, lastDifficulty: 3, lastType: 'single' });
  const p = plan(s, questions);
  ok(p.question && p.question.id === 'q2', 'A1 答错后挑同知识点且更简单的题', p.question ? p.question.id : 'null');
  ok(p.reason === 'wrong-followup', 'A1b 出题理由标成「补练」', p.reason);
}

{
  // 同知识点只剩更难的 ⇒ 降级必须登记
  const questions = [makeQ('q1', { difficulty: 1 }), makeQ('q2', { difficulty: 4 })];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: false, lastDifficulty: 1, lastType: 'single' });
  const p = plan(s, questions);
  ok(p.downgrades.includes('no-lower-difficulty'), 'A2 同知识点没有更简单的题 ⇒ 如实登记降级', JSON.stringify(p.downgrades));
  ok(p.question && p.question.id === 'q2', 'A2b 仍然给出同知识点的题', p.question ? p.question.id : 'null');
}

{
  // 没有同知识点 ⇒ 降级登记 + 退回「错题优先」
  const questions = [makeQ('q1', { knowledgeTags: ['t1'] }), makeQ('q2', { knowledgeTags: ['t2'] })];
  const entries = [makeEntry('q2')];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: false, lastDifficulty: 2, lastType: 'single' });
  const p = plan(s, questions, entries);
  ok(p.downgrades.includes('no-related-question'), 'A3 没有同知识点的题 ⇒ 如实登记降级', JSON.stringify(p.downgrades));
  ok(p.reason === 'weak-point' && p.question && p.question.id === 'q2',
    'A3b 降级后按错题优先给出下一题', `${p.reason}/${p.question ? p.question.id : 'null'}`);
}

{
  // 错题优先：曾答错且未纠正的题先出
  const questions = [makeQ('q1', { difficulty: 1 }), makeQ('q2', { difficulty: 2 })];
  const entries = [makeEntry('q2', { wrongCount: 3, attempts: 3, correctCount: 0 })];
  const p = plan(sess(), questions, entries);
  ok(p.reason === 'weak-point' && p.question && p.question.id === 'q2',
    'A4 有错题时先清错题（而不是先出没做过的）', `${p.reason}/${p.question ? p.question.id : 'null'}`);
}

{
  // 曾答错但已纠正（正确率 ≥ 阈值）⇒ 不算欠账
  const questions = [makeQ('q1', { difficulty: 1 }), makeQ('q2', { difficulty: 2 })];
  const entries = [
    makeEntry('q2', { attempts: 10, correctCount: 9, wrongCount: 1, lastCorrect: true })
  ];
  const p = plan(sess(), questions, entries);
  ok(p.reason === 'unseen' && p.question && p.question.id === 'q1',
    'A5 纠正过的旧错题不再顶上来', `${p.reason}/${p.question ? p.question.id : 'null'}`);
  ok(isDueForReview(entries[0]) === false, 'A5b 纠正过的题不欠账（口径一致）');
  ok(isDueForReview(makeEntry('x')) === true, 'A5c 最近一次仍答错的题算欠账');
}

{
  // 连对到阈值 ⇒ 换题型
  const questions = [makeQ('q1', { type: 'single' }), makeQ('q2', { type: 'multi', answerKey: ['A'] })];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 2, lastDifficulty: 2 });
  const p = plan(s, questions);
  ok(p.reason === 'type-switch' && p.question && p.question.id === 'q2',
    'A6 连对达阈值后换题型', `${p.reason}/${p.question ? p.question.id : 'null'}`);
}

{
  // 只有单一题型 ⇒ 换不了，必须如实降级（不假装换型）
  const questions = [
    makeQ('q1', { type: 'single', difficulty: 2 }),
    makeQ('q2', { type: 'single', difficulty: 3 }),
    makeQ('q3', { type: 'single', difficulty: 1 })
  ];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 2, lastDifficulty: 2 });
  const p = plan(s, questions);
  ok(p.downgrades.includes('no-other-type'), 'A7 该科目只有一种题型 ⇒ 登记「换不了型」', JSON.stringify(p.downgrades));
  ok(p.reason !== 'type-switch', 'A7b 不谎称换过题型', p.reason);
}

{
  // 连对更多 ⇒ 升难度
  const questions = [
    makeQ('q1', { type: 'single', difficulty: 2 }),
    makeQ('q2', { type: 'single', difficulty: 3 }),
    makeQ('q3', { type: 'single', difficulty: 5 })
  ];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 3, lastDifficulty: 2 });
  const p = plan(s, questions);
  ok(p.reason === 'difficulty-up' && p.question && p.question.id === 'q2',
    'A8 连对更多后升难度（取最接近的一档）', `${p.reason}/${p.question ? p.question.id : 'null'}`);
  ok(p.question && p.question.difficulty > 2, 'A8b 难度确实变高了', p.question ? String(p.question.difficulty) : 'null');
}

{
  // 都做过了 ⇒ 兜底按掌握度最低（正确率最低）
  const questions = [makeQ('q1'), makeQ('q2')];
  const entries = [
    makeEntry('q1', { attempts: 2, correctCount: 2, wrongCount: 0, lastCorrect: true }),
    makeEntry('q2', { attempts: 4, correctCount: 3, wrongCount: 1, lastCorrect: true })
  ];
  const p = plan(sess(), questions, entries);
  ok(p.reason === 'spaced' && p.question && p.question.id === 'q2',
    'A9 全做过时先练掌握度最低的', `${p.reason}/${p.question ? p.question.id : 'null'}`);
}

{
  // 池子出完
  const questions = [makeQ('q1'), makeQ('q2')];
  const s = sess({ served: ['q1', 'q2'] });
  const p = plan(s, questions);
  ok(p.question === null && p.reason === 'pool-exhausted', 'A10 该科目的题都出过了 ⇒ 明确回报', `${p.reason}`);
  ok(p.remaining === 0, 'A10b 剩余数为 0', String(p.remaining));
}

{
  // 绝不重复出已出过的题
  const questions = [makeQ('q1'), makeQ('q2'), makeQ('q3')];
  const s = sess({ served: ['q1', 'q2'] });
  const p = plan(s, questions);
  ok(p.question && !['q1', 'q2'].includes(p.question.id), 'A11 不重复出已经出过的题', p.question ? p.question.id : 'null');
}

{
  // 确定性：同输入两次结果一致（没有随机）
  const questions = [makeQ('q1'), makeQ('q2'), makeQ('q3')];
  const entries = [makeEntry('q3')];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 2, lastDifficulty: 2 });
  const a = plan(s, questions, entries);
  const b = plan(s, questions, entries);
  ok(a.question && b.question && a.question.id === b.question.id && a.reason === b.reason,
    'A12 同一输入永远给同一结果（无随机）', `${a.question ? a.question.id : 'null'}/${b.question ? b.question.id : 'null'}`);
}

/* ── B. 诚实降级 ─────────────────────────────────────────────────────────── */
console.log('\n── B. 诚实降级：做不到的事必须登记，不许假装 ──');

{
  const questions = [
    makeQ('q1', { type: 'single', difficulty: 2 }),
    makeQ('q2', { type: 'single', difficulty: 2 })
  ];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 3, lastDifficulty: 2 });
  const p = plan(s, questions);
  ok(p.downgrades.includes('no-other-type'), 'B1 单一题型 ⇒ 登记 no-other-type', JSON.stringify(p.downgrades));
  ok(p.downgrades.includes('no-higher-difficulty'), 'B2 没有更难的题 ⇒ 登记 no-higher-difficulty', JSON.stringify(p.downgrades));
  ok(p.question !== null, 'B3 降级后仍然给出下一题（不能因为降级就断链）', p.question ? p.question.id : 'null');
}

{
  // 降级数组必须非空时才允许出现在界面上：构造一个「什么都能做」的场景
  const questions = [makeQ('q1', { type: 'single', difficulty: 1 }), makeQ('q2', { type: 'multi', answerKey: ['A'], difficulty: 2 })];
  const s = sess({ served: ['q1'], lastQuestionId: 'q1', lastCorrect: true, lastType: 'single', streak: 2, lastDifficulty: 1 });
  const p = plan(s, questions);
  ok(p.downgrades.length === 0, 'B4 升级成功时不该有降级说明', JSON.stringify(p.downgrades));
}

/* ── C. 会话推进 ─────────────────────────────────────────────────────────── */
console.log('\n── C. 会话推进：连对计数 / 已出过的题 / 状态 ──');

{
  const q = makeQ('q1', { type: 'multi', answerKey: ['A'], difficulty: 3 });
  const s = createAdaptiveSession('alevel', 'mathematics');
  ok(s.streak === 0 && s.served.length === 0 && s.lastQuestionId === null,
    'C1 新会话是干净的', JSON.stringify(s));
  const after = applyAnswer(s, q, true);
  ok(after.streak === 1, 'C2 答对 ⇒ 连对 +1', String(after.streak));
  ok(after.served.length === 1 && after.served[0] === 'q1', 'C3 答过的题记入 served', JSON.stringify(after.served));
  ok(after.lastType === 'multi' && after.lastDifficulty === 3 && after.lastCorrect === true,
    'C4 记下上一题的题型/难度/对错', JSON.stringify([after.lastType, after.lastDifficulty, after.lastCorrect]));
  const again = applyAnswer(after, q, true);
  ok(again.served.length === 1, 'C5 同一题重复计入不会把 served 撑大', JSON.stringify(again.served));
  const wrong = applyAnswer(after, q, false);
  ok(wrong.streak === 0, 'C6 答错 ⇒ 连对清零', String(wrong.streak));
  ok(wrong.lastCorrect === false, 'C6b 记住这次答错（下一题会走补练）', String(wrong.lastCorrect));
}

/* ── D. 科目入口 ─────────────────────────────────────────────────────────── */
console.log('\n── D. 科目入口：题数/错题数/题型集合全部派生 ──');

{
  const questions = [
    makeQ('a1', { examSystem: 'alevel', subject: 'mathematics', type: 'single', difficulty: 1 }),
    makeQ('a2', { examSystem: 'alevel', subject: 'mathematics', type: 'single', difficulty: 2 }),
    makeQ('a3', { examSystem: 'alevel', subject: 'physics', type: 'multi', answerKey: ['A'] }),
    makeQ('a4', { examSystem: 'alevel', subject: 'physics', type: 'single' }),
    makeQ('g1', { examSystem: 'gaokao', subject: '数学', type: 'single' })
  ];
  const entries = [
    makeEntry('a1'),
    makeEntry('a2', { attempts: 5, correctCount: 5, wrongCount: 0, lastCorrect: true })
  ];
  const opts = subjectOptions(questions, entries);
  const math = opts.find((o) => o.subject === 'mathematics');
  const physics = opts.find((o) => o.subject === 'physics');
  ok(opts.length === 3, 'D1 科目数派生正确', String(opts.length));
  ok(math && math.total === 2, 'D2 题数派生正确', math ? String(math.total) : 'null');
  ok(math && math.due === 1, 'D3 待复习错题数派生正确', math ? String(math.due) : 'null');
  ok(math && math.answered === 2, 'D4 答过的题数派生正确', math ? String(math.answered) : 'null');
  ok(math && math.types.length === 1 && math.singleType === true, 'D5 题型集合派生正确', JSON.stringify(math && math.types));
  ok(physics && physics.singleType === false && physics.types.length === 2,
    'D6 两种题型的科目 singleType 为 false', JSON.stringify(physics && physics.types));
  ok(singleTypeSubjectCount(opts) === 2, 'D7 单一题型科目数派生正确', String(singleTypeSubjectCount(opts)));
  ok(opts[0].examSystem === 'gaokao', 'D8 体系按既定顺序排（gaokao 在 alevel 前）', opts[0].examSystem);
  ok(opts[1].subject === 'mathematics' && opts[2].subject === 'physics',
    'D9 同体系内题多的排前面', opts.map((o) => o.subject).join(','));
}

{
  ok(correctRateOf(undefined) === 0, 'D10 没答过的题正确率算 0', String(correctRateOf(undefined)));
  ok(correctRateOf(makeEntry('x', { attempts: 4, correctCount: 2 })) === 0.5, 'D11 正确率按累计算', String(correctRateOf(makeEntry('x', { attempts: 4, correctCount: 2 }))));
}

/* ── E. 阈值口径 ─────────────────────────────────────────────────────────── */
console.log('\n── E. 升级阈值（写死在这，别在别处各编一套）───');
ok(ADAPTIVE_TYPE_SWITCH_STREAK === 2, 'E1 连对 2 题换题型', String(ADAPTIVE_TYPE_SWITCH_STREAK));
ok(ADAPTIVE_DIFFICULTY_UP_STREAK === 3, 'E2 连对 3 题升难度', String(ADAPTIVE_DIFFICULTY_UP_STREAK));
ok(ADAPTIVE_REVIEW_CORRECT_RATE === 0.7, 'E3 错题纠正线 0.7', String(ADAPTIVE_REVIEW_CORRECT_RATE));

/* ── F. 接线（页面把「对错」如实交回规划器）───────────────────────────────── */
console.log('\n── F. 接线：题库页 / 答题视图 ──');

const readSrc = (rel) => {
  const abs = path.join(ROOT, rel);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
};
const bankSrc = readSrc('src/pages/questionBank/index.tsx');
const answerSrc = readSrc('src/pages/questionBankAnswer/index.tsx');

ok(bankSrc.includes("from '@/utils/questionBankAdaptive'"), 'F1 题库页引用共享规划器（不自己写一套）');
ok(/planNextQuestion\(\{/.test(bankSrc), 'F2 题库页调用 planNextQuestion 排下一题');
ok(/applyAnswer\(\s*adaptive\s*,\s*answered\s*,\s*info\.correct\s*\)/.test(bankSrc),
  'F3 对错原样传给 applyAnswer（不许写死 true）');
ok(/subjectOptions\(/.test(bankSrc), 'F4 科目入口清单由 subjectOptions 派生');
ok(/onClick=\{\(\) => startAdaptive\(opt\)\}/.test(bankSrc), 'F5 科目 chip 点一下就开练（startAdaptive）');
ok(/<QuestionBankAnswerView[\s\S]*?onBack=\{backFromAnswer\}/.test(bankSrc), 'F6 答题视图仍接 backFromAnswer');
ok(/onNext=\{adaptive \? advanceAdaptive : undefined\}/.test(bankSrc), 'F7 只有在自适应练习里才接下一题出口');
ok(/onNext\(\{ questionId: question\.id, correct: result \}\)/.test(answerSrc),
  'F8 答题视图把 { questionId, correct } 如实交回宿主页');
ok(/className=\{styles\.primaryBtn\} onClick=\{onBack\}/.test(answerSrc),
  'F9 不传 onNext 时主按钮仍是「返回列表」（改前行为不变）');

/* ── 收尾 ───────────────────────────────────────────────────────────────── */
console.log('\n' + '─'.repeat(58));
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('─'.repeat(58) + '\n');
process.exit(fail > 0 ? 1 : 0);
