/**
 * mutations-paper-structures.mjs —— `verify:paper-structures` 的变异用例。
 *
 * 为什么必须有它：本仓的 `verify:mutation-coverage` 门禁规定 ——
 * 「新增一个 verify 脚本时：要么给它配一条变异，要么明确登记成 BROWSER/DEBT。
 *   漏登记就红。」而 DEBT 债务上限已锁死 14（现有 14 条），不许再加 ⇒ 只能配变异。
 *
 * 打靶对象：`src/data/paperStructures.json`（门禁真正守的那份数据）。
 * 每条变异都必须让门禁**变红**，否则说明这条断言没有判别力（恒真 = 没写）。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言），
 * 所以这里用「字段名 + 换行 + 相邻字段」的组合，不用裸值。
 */
export default [
  {
    label: '把 totalMarks 改小（总额与各题之和对不上）',
    file: 'src/data/paperStructures.json',
    from: '"totalMarks": 75,',
    to: '"totalMarks": 74,',
    cmd: 'node .tools/verify-paper-structures.mjs',
  },
  {
    label: '把第 3 题的分值改小（question.mark ≠ markScheme.totalMark）',
    file: 'src/data/paperStructures.json',
    from: '"no": "3",\n          "mark": 9,',
    to: '"no": "3",\n          "mark": 8,',
    cmd: 'node .tools/verify-paper-structures.mjs',
  },
  {
    label: '把第 2 题从 written 改成 mc（options 只有 1 项 / answer 空）',
    file: 'src/data/paperStructures.json',
    from: '"kind": "written",\n          "stem": "(a) Simplify',
    to: '"kind": "mc",\n          "stem": "(a) Simplify',
    cmd: 'node .tools/verify-paper-structures.mjs',
  },
  {
    label: '把一个给分点的 code 清空（必填字段缺失）',
    file: 'src/data/paperStructures.json',
    from: '"code": "A1*",',
    to: '"code": "",',
    cmd: 'node .tools/verify-paper-structures.mjs',
  },
  {
    label: '把 note 的未入库题数改大（与「声明 − 入库」对不上）',
    file: 'src/data/paperStructures.json',
    from: '39/39 题一致；两份 ms 的答案表逐题一致（40 题，差异 0 条）。另有 1 道题',
    to: '39/39 题一致；两份 ms 的答案表逐题一致（40 题，差异 0 条）。另有 2 道题',
    cmd: 'node .tools/verify-paper-structures.mjs',
  },
];
