// 变异用例：穿衣建议档位（harness: .tools/verify-dressing.mjs）
//
// 运行方式：
//   node .tools/mutation-verify.mjs .tools/mutations-dressing.mjs
//
// 与 `verify-dressing.mjs --mutate` 是两条互补的证据：
//   · `--mutate` 在**临时副本**上改源码跑同一套断言，不依赖工作区干净（本地无 git 时也能跑）；
//   · 本文件走仓库统一的 mutation-verify（真实改文件 → 跑 harness → 逐字节恢复），进 CI 元验证。
// 三条锚点与 `--mutate` 一致，确保两边不会各守各的。
//
// ⚠️ 锚点不带换行（仓库 CRLF/LF 混存，带 \n 会命中 0 次被框架判 ERROR）。
export default [
  {
    // 守「档位表与文案表错位」：文字仍说短袖短裤，小人换成 tee
    label: '档位表首项错位（文案说短袖短裤、小人穿长袖）',
    file: 'src/utils/weatherView.ts',
    from: "const DRESS_TIERS: DressTier[] = ['hot', 'tee',",
    to: "const DRESS_TIERS: DressTier[] = ['tee', 'tee',",
    cmd: 'node .tools/verify-dressing.mjs'
  },
  {
    // 守「30°C 落到下一档」：阈值抬高后 32°C 的文案与形象一起掉档
    label: '最高档阈值 30→35（32°C 掉到薄长袖）',
    file: 'src/utils/weatherView.ts',
    from: "{ min: 30, zh: '短袖短裤",
    to: "{ min: 35, zh: '短袖短裤",
    cmd: 'node .tools/verify-dressing.mjs'
  },
  {
    // 守「体感优先」：去掉 apparent 后，20°C 但体感 32°C 的人会被建议穿薄外套
    label: '去掉体感优先（体感 32°C 仍按气温 20°C 穿衣）',
    file: 'src/utils/weatherView.ts',
    from: 'const apparent = round(w.apparent);',
    to: 'const apparent = null;',
    cmd: 'node .tools/verify-dressing.mjs'
  }
];
