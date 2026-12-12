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

  /* ---------- 2026-12-09 新增：读数的「比较基准」与三态带伞 ---------- */
  // 为什么这几条要进同一个门禁：它们和档位一样属于「编译期看不出来」——
  // 曲线把 y 轴画反了、带伞阈值挪了、极值来源换了，tsc 与单测都不会响。
  {
    const hourly = [
      { h: 0, t: 3, p: 40 },
      { h: 2, t: 2, p: 40 },
      { h: 4, t: 2, p: 30 },
      { h: 6, t: 5, p: 20 },
      { h: 8, t: 8, p: 20 },
      { h: 10, t: 10, p: 10 },
      { h: 12, t: 12, p: 0 },
      { h: 14, t: 14, p: 0 },
      { h: 16, t: 13, p: 0 },
      { h: 18, t: 10, p: 0 },
      { h: 20, t: 8, p: 0 },
      { h: 22, t: 6, p: 0 }
    ];

    const series = mod.hourlySeries({ temp: 12, code: 3, hourly });
    if (!series || series.length !== 12) fails.push('hourlySeries 应保留 12 个合法点');

    const curve = series ? mod.curveGeometry(series) : null;
    if (!curve || curve.segs.length !== 11) fails.push('curveGeometry 应有 11 段（12 点连成 11 段）');
    if (curve) {
      // y 轴向：最高温必须更靠上（y 更小）。画反了曲线会变成「温度越高越往下」，没人看不出来但没人对
      const first = curve.points[0];
      const peak = curve.points.find((p) => p.t === 14);
      if (!peak || !(peak.y < first.y)) fails.push('曲线 y 方向反了：最高温必须更靠上（y 更小）');
      if (curve.points[0].x !== 0) fails.push('曲线 x 起点应为 0');
      // x 按真实时钟取位：12 时必须在正中间，末点（22 时）落到 91.7% 而不是被拉满到 100
      const noon = curve.points.find((p) => p.h === 12);
      if (!noon || Math.abs(noon.x - 50) > 1e-6) fails.push(`12 时应落在 50%，实际 ${noon && noon.x}`);
      const last = curve.points[curve.points.length - 1];
      if (!(Math.abs(last.x - (22 / 24) * 100) < 1e-6)) fails.push(`末点 x 应按 24 小时制取位，实际 ${last.x}`);
      // 两端留白：最高点不能贴顶（贴顶会被容器裁掉）
      if (!(peak.y >= 10 && peak.y <= 90)) fails.push(`最高点 y=${peak.y} 落在留白区外`);
    }

    // 全天恒温：不撑开刻度的话所有点会挤在同一行、看起来像「坏了」
    const flat = mod.curveGeometry([
      { h: 0, t: 10, p: null },
      { h: 4, t: 10, p: null },
      { h: 8, t: 10, p: null },
      { h: 12, t: 10, p: null },
      { h: 16, t: 10, p: null },
      { h: 20, t: 10, p: null }
    ]);
    if (!flat || !(flat.points[0].y > 20 && flat.points[0].y < 80)) fails.push('全天恒温时曲线不该贴边');

    // 极值与曲线必须同源：有 hourly 就用 hourly 的（daily 的 2~14 与 hourly 的 2~14 相同，
    // 所以这里额外断言「时刻来自 hourly」，否则极值标签上的「几点」会是假的）
    const range = mod.todayRange({ min: 2, max: 14, hourly });
    if (!range || range.from !== 'hourly') fails.push(`todayRange 应优先用 hourly：${JSON.stringify(range)}`);
    else {
      if (range.lo !== 2 || range.hi !== 14) fails.push(`todayRange 数值不对：${range.lo}~${range.hi}`);
      if (range.loH === null || range.hiH === null) fails.push('hourly 来源的极值必须带时刻（否则「几点最高」是编的）');
    }
    const dailyOnly = mod.todayRange({ min: 2, max: 14 });
    if (!dailyOnly || dailyOnly.from !== 'daily' || dailyOnly.loH !== null) {
      fails.push('无 hourly 时必须退回 daily，且时刻为 null（不编时刻）');
    }
    if (mod.hourlySeries({ hourly: hourly.slice(0, 3) }) !== null) fails.push('少于 6 个点必须当作没有');

    // 带伞三态：沉默不算「不用带伞」，所以低概率要明确给 no
    if (mod.umbrellaVerdict({ code: 61, precip: 10 }) !== 'yes') fails.push('降水类天气码必须判「带伞」');
    if (mod.umbrellaVerdict({ code: 3, precip: 60 }) !== 'yes') fails.push('降水概率 ≥50 必须判「带伞」');
    if (mod.umbrellaVerdict({ code: 3, precip: 30 }) !== 'maybe') fails.push('20–49% 必须判「备把伞」');
    if (mod.umbrellaVerdict({ code: 0, precip: 10 }) !== 'no') fails.push('低概率必须明说「不用带伞」');
    if (mod.umbrellaVerdict({ code: 3 }) !== null) fails.push('既无概率又非降水码时应返回 null（不猜）');

    // 档位区间：写「10–14°」用户才能核对这档是按几度判的
    if (mod.dressBandRange({ temp: 12 }) !== '10–14°') fails.push(`12°C 档位区间不对：${mod.dressBandRange({ temp: 12 })}`);
    if (mod.dressBandRange({ temp: 32 }) !== '≥30°') fails.push(`32°C 档位区间不对：${mod.dressBandRange({ temp: 32 })}`);
    if (mod.dressBandRange({ temp: -5 }) !== '<0°') fails.push(`-5°C 档位区间不对：${mod.dressBandRange({ temp: -5 })}`);
    if (mod.dressBandRange({}) !== null) fails.push('无温度时档位区间必须为 null');

    // 因果链每一环都要能对上：气温/体感/风/温差
    const ex = mod.dressExplain({ code: 3, temp: 15, apparent: 13, min: 11, max: 18, wind: 12 });
    if (!ex || ex.feels !== 13 || ex.air !== 15 || ex.delta !== 2 || ex.wind !== 12) {
      fails.push(`dressExplain 拆解不对：${JSON.stringify(ex)}`);
    }
    if (ex && ex.range !== '10–14°') fails.push(`dressExplain 档位区间不对：${ex.range}`);
    if (ex && ex.swing !== null) fails.push('温差 7°C 不该出温差提示（阈值 10）');
    // 没有体感字段时必须自认没有（hasFeels=false）：否则界面会把气温抄一遍当「体感」显示
    const noFeels = mod.dressExplain({ code: 3, temp: 15, wind: 12 });
    if (!noFeels || noFeels.hasFeels !== false || noFeels.delta !== null) {
      fails.push(`无体感字段时 hasFeels 必须为 false 且 delta 为 null：${JSON.stringify(noFeels)}`);
    }
    if (!ex || ex.hasFeels !== true) fails.push('有体感字段时 hasFeels 必须为 true');
    const bigSwing = mod.dressExplain({ code: 0, temp: 15, apparent: 15, min: 3, max: 18 });
    if (!bigSwing || bigSwing.swing !== 15) fails.push(`温差 15°C 应被算出来：${bigSwing && bigSwing.swing}`);
    if (mod.dressExplain({}) !== null) fails.push('无温度时 dressExplain 必须为 null');

    // 分档句与完整建议分离：卡片里「带伞」是独立一行，档位句不能夹带，否则同一张卡说两遍
    const bandOnly = mod.dressBandText({ code: 61, temp: 12, precip: 80 }, 'zh');
    if (bandOnly.includes('带伞')) fails.push(`dressBandText 夹带了带伞：${bandOnly}`);
    if (!mod.dressAdvice({ code: 61, temp: 12, precip: 80 }, 'zh').includes('带伞')) {
      fails.push('完整建议（播报稿用）仍须带「带伞」');
    }
  }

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
   * 五个变异各锚一处真实判据：
   * ① 档位表首项错位（文字仍说短袖短裤，小人换成 tee）
   * ② 最高档阈值 30 → 35（32°C 的文案与档位一起掉到下一档）
   * ③ 体感优先级被去掉（apparent 不再生效）
   * ④ 曲线 y 轴画反（温度越高越往下）
   * ⑤ 带伞阈值 50 → 10（把「备把伞」也算成「带伞」）
   */
  const mutations = [
    {
      name: '档位表首项错位',
      from: "const DRESS_TIERS: DressTier[] = ['hot', 'tee',",
      to: "const DRESS_TIERS: DressTier[] = ['tee', 'tee',"
    },
    { name: '最高档阈值 30→35', from: "{ min: 30, zh: '短袖短裤", to: "{ min: 35, zh: '短袖短裤" },
    { name: '去掉体感优先', from: 'const apparent = round(w.apparent);', to: 'const apparent = null;' },
    {
      name: '曲线 y 轴反向',
      from: 'y: CURVE_PAD + (1 - (p.t - lo) / (hi - lo)) * usable,',
      to: 'y: CURVE_PAD + ((p.t - lo) / (hi - lo)) * usable,'
    },
    {
      name: '带伞阈值 50→10',
      from: "if (wet || (precip != null && precip >= 50)) return 'yes';",
      to: "if (wet || (precip != null && precip >= 10)) return 'yes';"
    }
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
