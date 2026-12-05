#!/usr/bin/env node
/**
 * 穿衣建议门禁（utils/weatherView.ts）。
 *
 * 守的是「文案与小人各说一套」：`dressAdvice`（文字）与 `dressTier`（换装）必须
 * 命中**同一张 DRESS_BANDS**、用**同一个体感温度**。改分段阈值、改档位顺序、
 * 把体感优先级挪走 —— 任何一处都会让用户看到「文字说夹克、小人穿羽绒服」，
 * 而界面上没有任何报错。
 *
 * 判别力自证：`--mutate` 在**临时副本**上改源码再跑同一套断言，必须至少红一条。
 * 不改仓库文件，因此不依赖 git 工作区是否干净。
 */
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const srcPath = join(root, 'src/utils/weatherView.ts');

async function loadFrom(sourceText) {
  const dir = mkdtempSync(join(tmpdir(), 'dressing-'));
  const entry = join(dir, 'weatherView.ts');
  const outfile = join(dir, 'weatherView.cjs');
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

/**
 * 8 档各取一个区间中值，同时钉住「档位 → 文案前缀」的对应关系。
 * 文案前缀取 DRESS_BANDS 的首句，两处一旦错位就红。
 */
const BANDS = [
  { t: 32, tier: 'hot', zh: '短袖短裤' },
  { t: 27, tier: 'tee', zh: '短袖或薄长袖' },
  { t: 22, tier: 'lightLayer', zh: '长袖加长裤' },
  { t: 17, tier: 'jacket', zh: '薄外套或针织衫' },
  { t: 12, tier: 'trench', zh: '夹克或风衣' },
  { t: 7, tier: 'warmCoat', zh: '厚外套或毛衣' },
  { t: 2, tier: 'down', zh: '棉服或羽绒服' },
  { t: -5, tier: 'heavyDown', zh: '羽绒服加保暖内衣' }
];

/** 边界：每一档的下界必须落在本档（照着 DRESS_BANDS 的 min 写，改阈值会红） */
const EDGES = [
  { t: 30, tier: 'hot' },
  { t: 25, tier: 'tee' },
  { t: 20, tier: 'lightLayer' },
  { t: 15, tier: 'jacket' },
  { t: 10, tier: 'trench' },
  { t: 5, tier: 'warmCoat' },
  { t: 0, tier: 'down' },
  { t: -99, tier: 'heavyDown' }
];

function checkCases(mod) {
  const fails = [];

  for (const c of BANDS) {
    const w = { temp: c.t, code: 0 };
    const tier = mod.dressTier(w);
    const advice = mod.dressAdvice(w, 'zh');
    if (tier !== c.tier) fails.push(`${c.t}°C 档位：期望 ${c.tier}，实际 ${tier}`);
    if (!advice.startsWith(c.zh)) fails.push(`${c.t}°C 文案：期望以「${c.zh}」开头，实际「${advice}」`);
  }

  for (const c of EDGES) {
    const tier = mod.dressTier({ temp: c.t, code: 0 });
    if (tier !== c.tier) fails.push(`下界 ${c.t}°C：期望 ${c.tier}，实际 ${tier}`);
  }

  // 体感优先：温度 20（lightLayer）但体感 32（hot）—— 去掉 apparent 优先后这条红
  const feels = mod.dressTier({ temp: 20, apparent: 32, code: 0 });
  if (feels !== 'hot') fails.push(`体感优先：temp=20/apparent=32 期望 hot，实际 ${feels}`);

  // 无 temp 时用今日均温兜底（8~12 → 10 → trench）
  const avg = mod.dressTier({ min: 8, max: 12, code: 0 });
  if (avg !== 'trench') fails.push(`均温兜底：min=8/max=12 期望 trench，实际 ${avg}`);

  // 数据不足：不出档位也不出文案（不写「多穿点」这种废话）
  if (mod.dressTier({}) !== null) fails.push('无数据时 dressTier 必须为 null');
  if (mod.dressAdvice({}, 'zh') !== '') fails.push('无数据时 dressAdvice 必须为空串');

  // 两条现实约束仍要挂在文案上（小人不受影响，但同一次改动容易碰坏）
  const rain = mod.dressAdvice({ temp: 12, code: 61 }, 'zh');
  if (!rain.includes('带伞')) fails.push(`雨天文案缺少「带伞」：${rain}`);
  const swing = mod.dressAdvice({ temp: 12, min: 0, max: 14 }, 'zh');
  if (!swing.includes('昼夜温差')) fails.push(`温差 14°C 文案缺少提示：${swing}`);

  // 英文档位与中文同源：同一温度必须同一 tier、且不残留中文
  const en = mod.dressAdvice({ temp: 2, code: 0 }, 'en');
  if (!en.startsWith('Padded or down jacket')) fails.push(`英文 2°C 文案不对：${en}`);
  if (/[\u4e00-\u9fa5]/.test(en)) fails.push(`英文文案残留中文：${en}`);

  return fails;
}

async function main() {
  const source = readFileSync(srcPath, 'utf8');
  const { mod, dir } = await loadFrom(source);
  let failures = [];
  try {
    failures = checkCases(mod);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`FAIL dressing ${failures.length} 条`);
    failures.forEach((f) => console.error('  ✗ ' + f));
    process.exit(1);
  }
  console.log(`PASS dressing（8 档 + 8 边界 + 体感/均温/降级/带伞/温差/英文）`);

  if (!process.argv.includes('--mutate')) return;

  /**
   * 三个变异各锚一处真实判据：
   * ① 档位表首项错位（文字仍说短袖短裤，小人换成 tee）
   * ② 最高档阈值 30 → 35（32°C 的文案与档位一起掉到下一档）
   * ③ 体感优先级被去掉（apparent 不再生效）
   */
  const mutations = [
    {
      name: '档位表首项错位',
      from: "const DRESS_TIERS: DressTier[] = ['hot', 'tee',",
      to: "const DRESS_TIERS: DressTier[] = ['tee', 'tee',"
    },
    { name: '最高档阈值 30→35', from: "{ min: 30, zh: '短袖短裤", to: "{ min: 35, zh: '短袖短裤" },
    { name: '去掉体感优先', from: 'const apparent = round(w.apparent);', to: 'const apparent = null;' }
  ];

  let caught = 0;
  for (const m of mutations) {
    const hits = source.split(m.from).length - 1;
    if (hits !== 1) {
      console.error(`✗ 变异锚点「${m.name}」出现 ${hits} 次（要求恰好 1 次）`);
      process.exit(1);
    }
    const loaded = await loadFrom(source.replace(m.from, m.to));
    let red = [];
    try {
      red = checkCases(loaded.mod);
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
