/**
 * mutations-page-density.mjs —— 证明 verify-page-density.mjs 的判定有判别力。
 *
 * 密度门禁读的是数据夹具 docs/ia-target.json（纯静态口径判定），所以变异点在夹具本身：
 * 这里改坏数据，门禁必须变红；改不红就说明判据是摆设。三条分别对应真实可能犯的错：
 *   1. 某页首屏被塞爆（可点暴涨）却仍判「达标」；
 *   2. 把某页字数基线改大（记录值被放宽）却没人发现；
 *   3. 新页例外删掉理由（例外失去可核查性）却照样放行。
 *
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    label: '塞爆 library 首屏可点（+20）仍判达标',
    file: 'docs/ia-target.json',
    from: '"pages/library/index": { "chars390": 150, "clickables390": 9, "contentSelectors390": 0 }',
    to: '"pages/library/index": { "chars390": 150, "clickables390": 29, "contentSelectors390": 0 }',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '把 trade 页字数基线改大（120 → 260）仍判达标',
    file: 'docs/ia-target.json',
    from: '"pages/trade/index": { "chars390": 120, "clickables390": 8, "contentSelectors390": 0 }',
    to: '"pages/trade/index": { "chars390": 260, "clickables390": 8, "contentSelectors390": 0 }',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '删掉新页例外理由仍被放行',
    file: 'docs/ia-target.json',
    from: '"why": "全部功能聚合页，入口天然多，按功能分组展示无法再收窄"',
    to: '"why": ""',
    cmd: 'node .tools/verify-page-density.mjs'
  }
];
