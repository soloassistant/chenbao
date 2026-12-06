#!/usr/bin/env node
/**
 * 穿衣推荐（utils/dressing.ts）纯函数门禁。
 *
 * 为什么单独一个脚本：天气文本只有那一句（三个生产者同构），穿衣档位完全靠解析，
 * 解析错一个字（°C 全角、`?` 占位、负数、`目的地` 前缀）用户就会看到穿错的小人，
 * 而 UI 上没有任何报错。
 *
 * 判别力自证：`--mutate` 在**临时副本**上改源码再跑同一套断言，必须至少红一条。
 * 不改仓库文件，因此不依赖 git 工作区是否干净（本机 git 不可用）。
 */
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = join(root, 'src/utils/dressing.ts');

/** 编译一份源码文本并加载；返回 { mod, dir }，dir 由调用方清理 */
async function loadFrom(sourceText) {
  const dir = mkdtempSync(join(tmpdir(), 'dressing-'));
  const entry = join(dir, 'dressing.ts');
  const outfile = join(dir, 'dressing.cjs');
  writeFileSync(entry, sourceText, 'utf8');
  await build({
    entryPoints: [entry],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    outfile,
    logLevel: 'silent'
  });
  return { mod: require(outfile), dir };
}

/** 用例覆盖：正常、目的地前缀、负温、`?` 占位、只有日区间、雨/雪、全角波浪、无效文本 */
const CASES = [
  {
    name: '正常晴天（温差大）',
    text: '杭州 晴，当前 26°C，今日 18~30°C',
    expect: { tier: 'warm', temp: 26, min: 18, max: 30, rainy: false, snowy: false, swing: true }
  },
  {
    name: '目的地前缀 + 小雨',
    text: '目的地上海：上海 小雨，当前 12°C，今日 8~15°C',
    expect: { tier: 'cool', temp: 12, min: 8, max: 15, rainy: true, snowy: false, swing: false }
  },
  {
    name: '零下',
    text: '北京 多云，当前 -3°C，今日 -8~-1°C',
    expect: { tier: 'freezing', temp: -3, min: -8, max: -1, rainy: false, snowy: false, swing: false }
  },
  {
    name: '小雪',
    text: '长春 小雪，当前 0°C，今日 -3~2°C',
    expect: { tier: 'freezing', temp: 0, min: -3, max: 2, rainy: false, snowy: true, swing: false }
  },
  {
    name: '日区间为 ?（常见降级）',
    text: '杭州 多云，当前 19°C，今日 ?~?°C',
    expect: { tier: 'mild', temp: 19, min: null, max: null, rainy: false, snowy: false, swing: false }
  },
  {
    name: '只有日区间（用中值兜底）',
    text: '杭州 多云，今日 10~20°C',
    expect: { tier: 'cool', temp: 15, min: 10, max: 20, rainy: false, snowy: false, swing: true }
  },
  {
    name: '全角波浪号',
    text: '杭州 阴，当前 9°C，今日 2～11°C',
    expect: { tier: 'cold', temp: 9, min: 2, max: 11, rainy: false, snowy: false, swing: true }
  },
  {
    name: '雷阵雨 + 高温',
    text: '广州 雷阵雨，当前 30°C，今日 24~33°C',
    expect: { tier: 'hot', temp: 30, min: 24, max: 33, rainy: true, snowy: false, swing: true }
  },
  // 5 个档位边界：28 / 23 / 18 / 12 / 5 的取值归属
  { name: '边界 28 = hot', text: '当前 28°C', expect: { tier: 'hot', temp: 28, min: null, max: null } },
  { name: '边界 23 = warm', text: '当前 23°C', expect: { tier: 'warm', temp: 23, min: null, max: null } },
  { name: '边界 18 = mild', text: '当前 18°C', expect: { tier: 'mild', temp: 18, min: null, max: null } },
  { name: '边界 12 = cool', text: '当前 12°C', expect: { tier: 'cool', temp: 12, min: null, max: null } },
  { name: '边界 5 = cold', text: '当前 5°C', expect: { tier: 'cold', temp: 5, min: null, max: null } },
  { name: '边界 4 = freezing', text: '当前 4°C', expect: { tier: 'freezing', temp: 4, min: null, max: null } },
  // 温差 10：用来抓 SWING_DELTA 被改大的变异（12 的话这条会漏）
  { name: '温差 10 = swing', text: '当前 20°C，今日 12~22°C', expect: { swing: true } },
  // 无温度 → 不出小人
  { name: '无效文本', text: '天气数据加载失败', expect: null },
  { name: '空串', text: '', expect: null },
  { name: 'undefined', text: undefined, expect: null }
];

function check(advice, expect) {
  if (expect === null) {
    return advice === null ? null : `期望 null，实际 ${JSON.stringify(advice)}`;
  }
  if (!advice) return `期望有建议，实际 null`;
  for (const [key, want] of Object.entries(expect)) {
    if (advice[key] !== want) {
      return `${key}: 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(advice[key])}`;
    }
  }
  return null;
}

function runCases(mod) {
  const failures = [];
  for (const c of CASES) {
    const got = mod.resolveDressing(c.text);
    const err = check(got, c.expect);
    if (err) failures.push(`${c.name} — ${err}`);
  }
  return failures;
}

async function main() {
  const source = readFileSync(srcPath, 'utf8');
  const { mod, dir } = await loadFrom(source);
  const failures = [];
  try {
    failures.push(...runCases(mod));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`FAIL dressing ${failures.length}/${CASES.length}`);
    failures.forEach((f) => console.error('  ✗ ' + f));
    process.exit(1);
  }
  console.log(`PASS dressing ${CASES.length}/${CASES.length}`);

  if (!process.argv.includes('--mutate')) return;

  /**
   * 三个变异各锚一处真实判据：
   * ① 档位边界 28 → 30（应红 hot 边界）
   * ② 雨判定恒假（应红小雨/雷阵雨）
   * ③ 温差阈值 8 → 12（应红温差 10）
   */
  const mutations = [
    { name: '阈值 28→30', from: "{ from: 28, tier: 'hot' }", to: "{ from: 30, tier: 'hot' }" },
    { name: '雨判定恒假', from: 'rainy: /雨/.test(text)', to: 'rainy: false && /雨/.test(text)' },
    { name: '温差 8→12', from: 'const SWING_DELTA = 8;', to: 'const SWING_DELTA = 12;' }
  ];

  let caught = 0;
  for (const m of mutations) {
    const hits = source.split(m.from).length - 1;
    if (hits !== 1) {
      console.error(`✗ 变异锚点「${m.name}」出现 ${hits} 次（要求恰好 1 次）`);
      process.exit(1);
    }
    const mutated = source.replace(m.from, m.to);
    const loaded = await loadFrom(mutated);
    let red = [];
    try {
      red = runCases(loaded.mod);
    } finally {
      rmSync(loaded.dir, { recursive: true, force: true });
    }
    if (red.length === 0) {
      console.error(`✗ 变异「${m.name}」未被任何断言抓住 — 门禁没有判别力`);
      process.exit(1);
    }
    caught += 1;
    console.log(`  ✓ 变异「${m.name}」被抓到（${red.length} 条断言变红）`);
  }
  console.log(`MUTATION ${caught}/${mutations.length} CAUGHT`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
