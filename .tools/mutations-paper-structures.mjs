/**
 * mutations-paper-structures.mjs —— `verify:paper-structures` 的变异用例。
 *
 * 为什么必须有它：本仓的 `verify:mutation-coverage` 门禁规定 ——
 * 「新增一个 verify 脚本时：要么给它配一条变异，要么明确登记成 BROWSER/DEBT。
 *   漏登记就红。」而 DEBT 债务上限已锁死 14（现有 14 条），不许再加 ⇒ 只能配变异。
 *
 * 打靶对象：`src/data/paperStructures.json`（门禁真正守的那份数据）。
 * 2026-12-08 起该文件只许放**自编样例卷**：qpUrl/msUrl 必须是 `sample://`，
 * title 必须带「样例卷·自编题，非历年真题」，key 必须等于 sha1(qpUrl)。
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
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '把第 3 题的分值改小（question.mark ≠ markScheme.totalMark）',
    file: 'src/data/paperStructures.json',
    from: '"no": "3",\n          "mark": 8,',
    to: '"no": "3",\n          "mark": 7,',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '把第 2 题从 numeric 改成 mc（options 为空 / answer 不在 options 里）',
    file: 'src/data/paperStructures.json',
    from: '"kind": "numeric",\n          "stem": "An arithmetic sequence',
    to: '"kind": "mc",\n          "stem": "An arithmetic sequence',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '把一个给分点的 code 清空（必填字段缺失）',
    file: 'src/data/paperStructures.json',
    from: '{ "code": "B1", "mark": 1, "text": "Domain x ≥ 3." }',
    to: '{ "code": "", "mark": 1, "text": "Domain x ≥ 3." }',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '把样例标题的「样例卷·自编题，非历年真题」删掉（用户无法分辨真假卷）',
    file: 'src/data/paperStructures.json',
    from: '"title": "自编样例卷 · 纯数基础（样例卷·自编题，非历年真题）",',
    to: '"title": "自编样例卷 · 纯数基础",',
    cmd: 'node .tools/verify-paper-structures.mjs'
  },
  {
    label: '把 qpUrl 换成外部 PDF 链接（内置样例又变成可下载的真题）',
    file: 'src/data/paperStructures.json',
    from: '"qpUrl": "sample://chenbao/paper/pure-1-sample-v1",',
    to: '"qpUrl": "https://example.invalid/paper.pdf",',
    cmd: 'node .tools/verify-paper-structures.mjs'
  }
];
