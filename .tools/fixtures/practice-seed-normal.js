/**
 * 截图用「造数据」——正常例子（每类样本基本够，有明显拖后腿的题型）。
 * 配合 cdp-probe 的 --init-script 注入；命令行见
 * docs/学习统计-分题型正确率-2026-12-10.md §5.4。
 *
 * 口径：整体 49%（98 次）、填空最低 31%（26 次）、差 18 个百分点、
 * 最近 7 天 55%（60 次）比前 7 天高 16 个百分点。
 *
 * 注意：Taro H5 的 getStorageSync 只认 { data: ... } 包装（见 MEMORY.md），
 * 所以这里写的是 JSON.stringify({ data: log })，不是裸值。
 */
(function seedPracticeLog() {
  var log = {
    // 升级前的旧格式：只有次数，没有题型与对错 ⇒ 页面应显示"未计入正确率"
    '2026-11-20': 7,
    '2026-11-29': { a: 10, c: 3, x: 0, t: { single: { a: 10, c: 3, x: 0 } } },
    '2026-12-01': { a: 8, c: 2, x: 0, t: { fill: { a: 8, c: 2, x: 0 } } },
    '2026-12-02': { a: 8, c: 3, x: 0, t: { judge: { a: 8, c: 3, x: 0 } } },
    '2026-12-03': {
      a: 12,
      c: 7,
      x: 0,
      t: {
        single: { a: 10, c: 6, x: 0 },
        multi: { a: 2, c: 1, x: 0 }
      }
    },
    '2026-12-04': { a: 8, c: 2, x: 1, t: { fill: { a: 8, c: 2, x: 1 } } },
    '2026-12-05': {
      a: 14,
      c: 9,
      x: 0,
      t: {
        single: { a: 8, c: 5, x: 0 },
        judge: { a: 6, c: 4, x: 0 }
      }
    },
    '2026-12-06': { a: 6, c: 3, x: 0, t: { grammar: { a: 6, c: 3, x: 0 } } },
    '2026-12-07': { a: 10, c: 4, x: 0, t: { fill: { a: 10, c: 4, x: 0 } } },
    '2026-12-08': {
      a: 12,
      c: 9,
      x: 0,
      t: {
        single: { a: 8, c: 7, x: 0 },
        multi: { a: 4, c: 2, x: 0 }
      }
    },
    '2026-12-09': {
      a: 10,
      c: 6,
      x: 1,
      t: {
        judge: { a: 5, c: 4, x: 0 },
        listen: { a: 5, c: 2, x: 1 }
      }
    }
  };
  localStorage.setItem('questionBankDaily', JSON.stringify({ data: log }));
  // 上方三个数字读的是 questionBankProgress（每题一条），这里补一份与日志口径一致的：
  // 合计 attempts 88 / correct 42 ⇒ 48%（页面按逐题累计算），截图不会出现"上面 0%、下面 48%"。
  var entries = [
    ['qb_single_1', 12, 8],
    ['qb_single_2', 14, 7],
    ['qb_fill_1', 10, 3],
    ['qb_fill_2', 9, 3],
    ['qb_fill_3', 7, 2],
    ['qb_judge_1', 11, 7],
    ['qb_judge_2', 8, 4],
    ['qb_multi_1', 6, 3],
    ['qb_grammar_1', 6, 3],
    ['qb_listen_1', 5, 2]
  ];
  localStorage.setItem(
    'questionBankProgress',
    JSON.stringify({
      data: {
        version: 1,
        entries: entries.map(function (e) {
          return {
            questionId: e[0],
            attempts: e[1],
            correctCount: e[2],
            wrongCount: e[1] - e[2],
            lastCorrect: e[2] > 0,
            lastAnsweredAt: '2026-12-09T10:00:00.000Z'
          };
        })
      }
    })
  );
  // 直接落在「学科学习」这条赛道，省掉点击
  localStorage.setItem('learnStore', JSON.stringify({ data: { track: 'subject' } }));
})();
