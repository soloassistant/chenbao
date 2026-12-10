/**
 * 截图用「造数据」——样本不足的例子。
 * 所有题型都 < 10 次作答：页面必须显示「样本不足」而不是 100% / 0% 这种漂亮数字，
 * 结论区也不许给"哪种最差"的结论。用法见 docs/学习统计-分题型正确率-2026-12-10.md §5.4。
 */
(function seedThinLog() {
  var log = {
    '2026-12-06': { a: 1, c: 1, x: 0, t: { judge: { a: 1, c: 1, x: 0 } } },
    '2026-12-07': { a: 2, c: 1, x: 0, t: { grammar: { a: 2, c: 1, x: 0 } } },
    '2026-12-08': { a: 1, c: 0, x: 0, t: { fill: { a: 1, c: 0, x: 0 } } },
    '2026-12-09': { a: 3, c: 2, x: 1, t: { single: { a: 3, c: 2, x: 1 } } }
  };
  localStorage.setItem('questionBankDaily', JSON.stringify({ data: log }));
  // 上方三个数字：合计 attempts 7 / correct 4（与日志一致）
  localStorage.setItem(
    'questionBankProgress',
    JSON.stringify({
      data: {
        version: 1,
        entries: [
          { questionId: 'qb_a', attempts: 1, correctCount: 1, wrongCount: 0, lastCorrect: true, lastAnsweredAt: '2026-12-06T10:00:00.000Z' },
          { questionId: 'qb_b', attempts: 2, correctCount: 1, wrongCount: 1, lastCorrect: false, lastAnsweredAt: '2026-12-07T10:00:00.000Z' },
          { questionId: 'qb_c', attempts: 1, correctCount: 0, wrongCount: 1, lastCorrect: false, lastAnsweredAt: '2026-12-08T10:00:00.000Z' },
          { questionId: 'qb_d', attempts: 3, correctCount: 2, wrongCount: 1, lastCorrect: true, lastAnsweredAt: '2026-12-09T10:00:00.000Z' }
        ]
      }
    })
  );
  localStorage.setItem('learnStore', JSON.stringify({ data: { track: 'subject' } }));
})();
