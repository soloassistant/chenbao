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
    from: '"pages/library/index": { "chars390": 411, "clickables390": 22',
    to: '"pages/library/index": { "chars390": 411, "clickables390": 42',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '把 trade 页字数基线改大（120 → 260）仍判达标',
    file: 'docs/ia-target.json',
    from: '"pages/trade/index": { "chars390": 160, "clickables390": 15',
    to: '"pages/trade/index": { "chars390": 260, "clickables390": 15',
    cmd: 'node .tools/verify-page-density.mjs'
  },
  {
    label: '删掉新页例外理由仍被放行',
    file: 'docs/ia-target.json',
    from: '"why": "「全部功能」是目录页：11 个条目 + 返回 1 = 12（固定底栏 5 项不计入首屏内容可点）。等于默认预算 12，显式登记以便 A22 将目录结构与例外绑定 —— 不登记则新页一律 ≤12。"',
    to: '"why": ""',
    cmd: 'node .tools/verify-page-density.mjs'
  }
];
