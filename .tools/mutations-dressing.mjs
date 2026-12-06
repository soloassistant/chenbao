// 变异用例：穿衣推荐解析（harness: .tools/verify-dressing.mjs）
//
// 运行方式：
//   node .tools/mutation-verify.mjs .tools/mutations-dressing.mjs
//
// 与 verify-dressing.mjs 自带的 `--mutate` 是两条互补的证据：
//   · `--mutate` 在**临时副本**上改源码跑同一套断言，不依赖工作区干净（本机 git 不可用也能跑）；
//   · 本文件走仓库统一的 mutation-verify（真实改文件 → 跑 harness → 逐字节恢复），进 CI 元验证。
// 三条锚点与 `--mutate` 里的三条一致，确保两边不会各守各的。
//
// ⚠️ 锚点不带换行（仓库 CRLF/LF 混存，带 \n 会命中 0 次被框架判 ERROR）。
export default [
  {
    // 守「28℃ 被算成热」：阈值抬高后 28℃ 会落到 warm，短袖变长袖
    label: '档位阈值 28→30（28℃ 穿错成薄长袖）',
    file: 'src/utils/dressing.ts',
    from: "{ from: 28, tier: 'hot' }",
    to: "{ from: 30, tier: 'hot' }",
    cmd: 'node .tools/verify-dressing.mjs'
  },
  {
    // 守「雨天照常出门」：雨判定恒假后 4℃ 毛毛雨不再提示带伞
    label: '雨判定恒假（毛毛雨不再提示带伞）',
    file: 'src/utils/dressing.ts',
    from: 'rainy: /雨/.test(text)',
    to: 'rainy: false && /雨/.test(text)',
    cmd: 'node .tools/verify-dressing.mjs'
  },
  {
    // 守「早晚温差提示」：阈值改大后 10℃ 温差不再提示「早晚温差大」
    label: '温差阈值 8→12（10℃ 温差不再提醒添衣）',
    file: 'src/utils/dressing.ts',
    from: 'const SWING_DELTA = 8;',
    to: 'const SWING_DELTA = 12;',
    cmd: 'node .tools/verify-dressing.mjs'
  }
];
