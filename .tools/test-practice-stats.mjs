#!/usr/bin/env node
/**
 * test-practice-stats.mjs —— 练习作答日志 / 分题型正确率的**口径**断言（2026-12-09）。
 *
 * 为什么要有这份脚本：正确率这种东西最容易"看起来对、其实分母错了"。
 * 这里用**造出来的数据**把口径钉死：
 *   · 分母 = 作答次数（同一题做三次错两次 = a3 / c1，不是 0/1，也不是按题数算）；
 *   · 样本 <10 次**不给数值**（rate 为 null），n 次作答的 100% 不许当结论；
 *   · 中途放弃（x）不算对、不算错、不进分母；
 *   · 旧格式（只有次数）不参与正确率 —— 不许把"没记录"当"全错"；
 *   · 日期按本地时区切天；坏数据一律降级不抛错；400 天裁剪。
 *
 * 退出码：0 全绿；1 有失败；2 harness 出错。
 * 跑法：node .tools/test-practice-stats.mjs
 */
import path from 'node:path';
import vm from 'node:vm';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
let pass = 0;
let fail = 0;
function assert(name, cond) {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${String(cond)}`);
  if (cond) pass += 1;
  else fail += 1;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`);
}

async function loadModule(entry) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    logLevel: 'silent'
  });
  const sandbox = { module: { exports: {} }, exports: {}, console, Date };
  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  return sandbox.module.exports;
}

const P = await loadModule('src/data/practiceLog.ts');
const Q = await loadModule('src/data/questionBankProgress.ts');
const {
  PRACTICE_LOG_KEY,
  MIN_SAMPLE,
  PRACTICE_TYPE_ORDER,
  appendAnswer,
  appendAbandon,
  heatmapCounts,
  normalizeLog,
  readPracticeLog,
  summarize,
  dayDetail
} = P;

const fakeStorage = (initial) => {
  const m = new Map(Object.entries(initial || {}));
  return {
    getStorageSync: (k) => (m.has(k) ? m.get(k) : ''),
    setStorageSync: (k, v) => m.set(k, v),
    raw: (k) => m.get(k),
    map: m
  };
};
/** 本地时间构造（不带 Z）：口径要求按用户本地时区切天 */
const at = (iso) => new Date(iso);
const TODAY = at('2026-12-09T12:00:00');

/** 指定日期重复作答 n 次，对的放前面（顺序不影响口径） */
function answerTimes(storage, type, dateIso, correctCount, wrongCount) {
  const d = at(dateIso);
  for (let i = 0; i < correctCount; i += 1) appendAnswer(storage, type, true, d);
  for (let i = 0; i < wrongCount; i += 1) appendAnswer(storage, type, false, d);
}

console.log('\n── 练习作答日志 · 口径 ──');

/* 1. 空数据 */
{
  const s = fakeStorage();
  const sum = summarize(readPracticeLog(s), TODAY);
  assert('空日志：整体作答数为 0', sum.total.a === 0);
  assert('空日志：整体正确率为 null（不是 0%）', sum.total.rate === null && sum.total.ratePct === null);
  assert('空日志：8 个题型槽位都在', sum.byType.length === PRACTICE_TYPE_ORDER.length);
  assert('空日志：没有任何题型达标', sum.byType.every((t) => !t.enough) && sum.lowest === null);
  assert('空日志：趋势未知', sum.trend.direction === 'unknown');
}

/* 2. 分母 = 作答次数：同一题做三次错两次 ⇒ a=3 / c=1（不是按题数 0/1） */
{
  const s = fakeStorage();
  answerTimes(s, 'single', '2026-12-09T09:00:00', 1, 2);
  const sum = summarize(readPracticeLog(s), TODAY);
  const single = sum.byType.find((t) => t.type === 'single');
  assert('同一题重做三次：作答次数 = 3（不是 1 题）', single.a === 3);
  assert('错两次对一次：答对 1 次（a=3 / c=1，不是 0/1）', single.c === 1 && single.c / single.a === 1 / 3);
  assert('样本不足 3 次：不给百分比（ratePct = null）', single.ratePct === null && single.enough === false);
  assert('整体同样按作答次数算：a=3', sum.total.a === 3);
}

/* 2b. 样本够时把 2/3 真正算出来（8 对 4 错 = 66.7% ⇒ 67%） */
{
  const s = fakeStorage();
  answerTimes(s, 'single', '2026-12-09T09:00:00', 8, 4);
  const single = summarize(readPracticeLog(s), TODAY).byType.find((t) => t.type === 'single');
  assert('12 次里对 8 次：2/3 ⇒ 67%（不是按题数的 1/1）', single.a === 12 && single.c === 8 && single.ratePct === 67);
}

/* 3. 样本门槛：<10 不给数值，>=10 才给 */
{
  const s = fakeStorage();
  answerTimes(s, 'multi', '2026-12-08T09:00:00', 5, 0);
  let sum = summarize(readPracticeLog(s), TODAY);
  let multi = sum.byType.find((t) => t.type === 'multi');
  assert('5 次全对：正确率仍是 null（不显示漂亮的 100%）', multi.rate === null && multi.ratePct === null);
  assert('5 次全对：标为样本不足', multi.enough === false && sum.thinTypes.some((t) => t.type === 'multi'));

  for (let i = 0; i < MIN_SAMPLE - 5; i += 1) appendAnswer(s, 'multi', true, at('2026-12-08T10:00:00'));
  sum = summarize(readPracticeLog(s), TODAY);
  multi = sum.byType.find((t) => t.type === 'multi');
  assert(`补到 ${MIN_SAMPLE} 次：开始给正确率 100%`, multi.enough === true && multi.ratePct === 100);
}

/* 4. 未完成：不进分母，单独计数 */
{
  const s = fakeStorage();
  answerTimes(s, 'fill', '2026-12-09T09:00:00', 1, 1);
  appendAbandon(s, 'fill', at('2026-12-09T09:30:00'));
  appendAbandon(s, 'fill', at('2026-12-09T09:40:00'));
  appendAbandon(s, 'fill', at('2026-12-09T09:50:00'));
  const sum = summarize(readPracticeLog(s), TODAY);
  const fill = sum.byType.find((t) => t.type === 'fill');
  assert('放弃 3 次后：作答次数仍为 2', fill.a === 2);
  assert('放弃不进分母：仍只有 2 次作答、1 次答对', fill.a === 2 && fill.c === 1);
  assert('放弃单独计为未完成 3 次', fill.x === 3);
  const day = dayDetail(readPracticeLog(s), '2026-12-09');
  assert('当天明细里也有未完成 3 次', day && day.x === 3 && day.a === 2);
  assert('热力图活跃度只算已提交作答（3 次放弃不染色）', heatmapCounts(readPracticeLog(s))['2026-12-09'] === 2);
}

/* 5. 旧格式（只有次数）不参与正确率 —— 不能把"没记录"当"全错" */
{
  const s = fakeStorage({ [PRACTICE_LOG_KEY]: { '2026-09-01': 12, '2026-09-02': 4 } });
  const log = readPracticeLog(s);
  const sum = summarize(log, TODAY);
  assert('旧格式被识别为 legacy', log['2026-09-01'].legacy === true && log['2026-09-01'].a === 12);
  assert('旧格式次数仍进热力图', heatmapCounts(log)['2026-09-01'] === 12);
  assert('旧格式不进正确率分母', sum.total.a === 0 && sum.total.rate === null);
  assert('旧格式的 16 次单独列出（legacyA）', sum.legacyA === 16);
  assert('旧格式不污染题型表', sum.byType.every((t) => t.a === 0));
}

/* 6. 趋势：近 7 天 vs 前 7 天，两个窗口都要够样本 */
{
  const s = fakeStorage();
  // 前 7 天（12-02 属于 prev7：today-13 ~ today-7 = 11-26 ~ 12-02）
  answerTimes(s, 'single', '2026-12-01T09:00:00', 4, 6); // 40%
  // 近 7 天（12-03 ~ 12-09）
  answerTimes(s, 'single', '2026-12-08T09:00:00', 8, 2); // 80%
  const sum = summarize(readPracticeLog(s), TODAY);
  assert('近 7 天窗口取到 10 次、80%', sum.last7.a === 10 && sum.last7.ratePct === 80);
  assert('前 7 天窗口取到 10 次、40%', sum.prev7.a === 10 && sum.prev7.ratePct === 40);
  assert('趋势：在变好 +40 个百分点', sum.trend.direction === 'up' && sum.trend.deltaPp === 40);
}

/* 7. 趋势样本不足时不许给方向 */
{
  const s = fakeStorage();
  answerTimes(s, 'single', '2026-12-01T09:00:00', 5, 0);
  answerTimes(s, 'single', '2026-12-08T09:00:00', 2, 0);
  const sum = summarize(readPracticeLog(s), TODAY);
  assert('两个窗口都不足 10 次：方向 unknown', sum.trend.direction === 'unknown' && sum.trend.deltaPp === null);
}

/* 8. 最低题型 + 与整体的差（结论区的两个数必须同源） */
{
  const s = fakeStorage();
  answerTimes(s, 'single', '2026-12-07T09:00:00', 9, 1); // 90%
  answerTimes(s, 'fill', '2026-12-08T09:00:00', 3, 7); // 30%
  answerTimes(s, 'judge', '2026-12-09T09:00:00', 6, 4); // 60%
  const sum = summarize(readPracticeLog(s), TODAY);
  const totalPct = Math.round((sum.total.c / sum.total.a) * 100);
  assert('最低题型 = 填空', sum.lowest && sum.lowest.type === 'fill');
  assert('最低题型正确率 30%（样本 10 次）', sum.lowest.ratePct === 30 && sum.lowest.a >= MIN_SAMPLE);
  assert('与整体的差 = 30 - 整体（整数百分点，和表格同源）', sum.gapPp === 30 - totalPct);
  assert('整体 60%（18/30）', totalPct === 60 && sum.total.a === 30);
}

/* 9. 词书题与题库题分属两条赛道，互不串味 */
{
  const s = fakeStorage();
  answerTimes(s, 'grammar', '2026-12-09T09:00:00', 2, 2);
  answerTimes(s, 'listen', '2026-12-09T10:00:00', 1, 1);
  const sum = summarize(readPracticeLog(s), TODAY);
  const grammar = sum.byType.find((t) => t.type === 'grammar');
  const listen = sum.byType.find((t) => t.type === 'listen');
  assert('选词填空记在 words 赛道', grammar.track === 'words' && grammar.a === 4);
  assert('听音选义记在 words 赛道', listen.track === 'words' && listen.a === 2);
  assert('题库题型不受影响（单选仍为 0）', sum.byType.find((t) => t.type === 'single').a === 0);
}

/* 10. 拼写 / 看词选图 / 看图选词：槽位存在、当前无写入点 ⇒ 如实 0，不编造 */
{
  const s = fakeStorage();
  answerTimes(s, 'single', '2026-12-09T09:00:00', 1, 0);
  const sum = summarize(readPracticeLog(s), TODAY);
  const spell = sum.byType.find((t) => t.type === 'spell');
  const wordToImage = sum.byType.find((t) => t.type === 'wordToImage');
  const imageToWord = sum.byType.find((t) => t.type === 'imageToWord');
  assert('拼写：槽位存在且为 0 次（不是 0%）', !!spell && spell.a === 0 && spell.rate === null);
  assert('看词选图：槽位存在且为 0 次', !!wordToImage && wordToImage.a === 0 && wordToImage.rate === null);
  assert('看图选词：独立槽位（与看词选图分开统计）', !!imageToWord && imageToWord.a === 0);
}

/* 11. 按本地时区切天：23:30 与次日 00:30 是两天 */
{
  const s = fakeStorage();
  appendAnswer(s, 'single', true, at('2026-12-09T23:30:00'));
  appendAnswer(s, 'single', false, at('2026-12-10T00:30:00'));
  const counts = heatmapCounts(readPracticeLog(s));
  assert('23:30 记在 12-09', counts['2026-12-09'] === 1);
  assert('次日 00:30 记在 12-10（不是同一天）', counts['2026-12-10'] === 1);
}

/* 12. 坏数据降级、不抛错 */
{
  assert('存储是字符串 ⇒ 空日志', Object.keys(readPracticeLog(fakeStorage({ [PRACTICE_LOG_KEY]: 'oops' }))).length === 0);
  assert('存储是数组 ⇒ 空日志', Object.keys(readPracticeLog(fakeStorage({ [PRACTICE_LOG_KEY]: [1, 2] }))).length === 0);
  const partial = normalizeLog({
    '2026-12-01': { a: 3, c: 2, x: -1, t: { single: { a: 3, c: 2 }, bogus: { a: 9 } } },
    'not-a-date': { a: 1 },
    '2026-12-02': { a: 'x' }
  });
  assert('非法题型被丢弃', !('bogus' in partial['2026-12-01'].t));
  assert('负数未完成被归零', partial['2026-12-01'].x === 0);
  assert('非法日期键被丢弃', !('not-a-date' in partial));
  const throwing = {
    getStorageSync: () => {
      throw new Error('boom');
    },
    setStorageSync: () => {}
  };
  assert('读存储抛错 ⇒ 空日志（页面不白屏）', Object.keys(readPracticeLog(throwing)).length === 0);
  const throwingWrite = {
    getStorageSync: () => '',
    setStorageSync: () => {
      throw new Error('quota exceeded');
    }
  };
  assert('写存储抛错 ⇒ 返回 false 但不抛（不能反过来打断答题）', appendAnswer(throwingWrite, 'single', true, TODAY) === false);
}

/* 13. 400 天裁剪 */
{
  const s = fakeStorage();
  for (let i = 0; i < 405; i += 1) {
    const d = new Date(2025, 0, 1 + i, 10, 0, 0);
    appendAnswer(s, 'single', true, d);
  }
  const log = readPracticeLog(s);
  const keys = Object.keys(log).sort();
  assert('只保留最近 400 天', keys.length === 400);
  assert('最老的 5 天被裁掉，第 6 天还在', !keys.includes('2025-01-01') && keys.includes('2025-01-06'));
}

/* 14. 题库链路（record）同时写进度与题型日志 */
{
  const s = fakeStorage();
  const progress = Q.createQuestionBankProgress(s, { now: () => '2026-12-09T10:00:00.000Z' });
  progress.record('qb_a', true, { type: 'single' });
  progress.record('qb_a', false, { type: 'single' });
  const sum = summarize(readPracticeLog(s), TODAY);
  const single = sum.byType.find((t) => t.type === 'single');
  assert('record 带题型 ⇒ 日志里有 2 次作答', single.a === 2 && single.c === 1);
  assert('进度本身仍按原来的累计语义（attempts=2 / correct=1）', progress.get('qb_a').attempts === 2 && progress.get('qb_a').correctCount === 1);
  const untyped = fakeStorage();
  const p2 = Q.createQuestionBankProgress(untyped, { now: () => '2026-12-09T10:00:00.000Z' });
  p2.record('qb_b', true);
  const sum2 = summarize(readPracticeLog(untyped), TODAY);
  assert('不传题型 ⇒ 只进当天总数，不塞进任何题型桶', sum2.total.a === 1 && sum2.byType.every((t) => t.a === 0));
}

/* 15. 造一组数据，把统计口径打印成人能核对的表（截图用的同一份数据） */
console.log('\n── 造数据样例（同一份数据用于页面截图）──');
{
  const s = fakeStorage();
  const rows = [
    ['2026-11-29', 'single', 3, 7],
    ['2026-12-01', 'fill', 2, 6],
    ['2026-12-02', 'judge', 3, 5],
    ['2026-12-03', 'single', 6, 4],
    ['2026-12-03', 'multi', 1, 1],
    ['2026-12-04', 'fill', 2, 6],
    ['2026-12-05', 'single', 5, 3],
    ['2026-12-05', 'judge', 4, 2],
    ['2026-12-06', 'grammar', 3, 3],
    ['2026-12-07', 'fill', 4, 6],
    ['2026-12-08', 'single', 7, 1],
    ['2026-12-08', 'multi', 2, 2],
    ['2026-12-09', 'judge', 3, 1],
    ['2026-12-09', 'listen', 2, 3]
  ];
  for (const [date, type, c, w] of rows) answerTimes(s, type, `${date}T10:00:00`, c, w);
  appendAbandon(s, 'fill', at('2026-12-04T11:00:00'));
  appendAbandon(s, 'single', at('2026-12-09T11:00:00'));
  const sum = summarize(readPracticeLog(s), TODAY);
  console.log(`  整体 ${sum.total.c}/${sum.total.a} = ${sum.total.ratePct}%   近7天 ${sum.last7.ratePct}%（${sum.last7.a} 次）  前7天 ${sum.prev7.ratePct}%（${sum.prev7.a} 次）`);
  for (const t of sum.byType) {
    if (t.a === 0) continue;
    console.log(
      `  ${t.type.padEnd(9)} a=${String(t.a).padStart(2)} c=${String(t.c).padStart(2)} x=${t.x}  ${t.ratePct === null ? '样本不足' : `${t.ratePct}%`}`
    );
  }
  console.log(`  最低：${sum.lowest ? sum.lowest.type : '—'}  差 ${sum.gapPp} 个百分点  趋势 ${sum.trend.direction} ${sum.trend.deltaPp}`);
  assert('样例：最低题型是填空', sum.lowest && sum.lowest.type === 'fill');
  assert('样例：整体样本足够，给数值', sum.total.enough === true && sum.total.ratePct !== null);
  assert('样例：近 7 天样本足够，趋势有方向', sum.trend.direction !== 'unknown');
}

console.log(`\n── 练习统计口径 ──\nPASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
