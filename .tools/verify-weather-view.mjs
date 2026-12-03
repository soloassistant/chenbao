#!/usr/bin/env node
/**
 * verify-weather-view.mjs —— 天气展示层回归（2026-12-03 新增）。
 *
 * 为什么需要运行时断言：
 * 这次改的三件事（英文文案、图标随码、穿衣建议）都属于**编译期完全看不出来**的类型 ——
 * 英文模式下多一个中文逗号、图标恒定不变、体感温度取错字段，tsc 一律不管，
 * 单元测试也没有（项目里没有 jest/vitest）。所以按项目既有方式（esbuild 编译 src 源码
 * 再跑，见 verify-util-logic.mjs）加一条纯函数门禁。
 *
 * 覆盖：
 *  1. 英文文案零 CJK（城市名除外 —— 城市是用户数据，不翻译）
 *  2. 中文文案保留历史格式「今日 a~b°C」，避免老用户看到措辞突变
 *  3. 图标随天气码变化（晴/雪/雷暴必须不同，原实现写死 🌤）
 *  4. 穿衣建议按体感温度分段，边界值不错档
 *  5. 降水概率 ≥50 或天气码属降水类 → 带伞
 *  6. 昼夜温差 ≥10 → 提示增减衣物
 *  7. 旧数据（只有 text）回退原文，不拼假温度
 *  8. 数据不足（无温度）→ 穿衣建议返回空串（宁可不显示，不写"多穿点"废话）
 *
 * 用法: node .tools/verify-weather-view.mjs
 * 退出码: 0 = 全绿；1 = 有断言失败；2 = harness 自身出错
 */
import { readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '.tools', '.tmp-weather-view.cjs');
// 详情模块单独一个产物：它 import 了 weatherView，bundle 会一起打进去，
// 但入口不同 ⇒ 导出集合不同，两个都要 require 才能同时拿到。
const OUT_DETAIL = path.join(ROOT, '.tools', '.tmp-weather-detail.cjs');
const require = createRequire(import.meta.url);

let pass = 0;
let fail = 0;

/** 断言铁律：cond 必须是 boolean（防 `assert('...')` 假绿） */
function assert(name, cond, detail) {
  if (typeof cond !== 'boolean') throw new Error(`断言值不是 boolean: ${name}`);
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${detail ? `\n     ${detail}` : ''}`);
  }
}

const CJK = /[\u4e00-\u9fff]/;

try {
  for (const [entry, outfile] of [
    ['src/utils/weatherView.ts', OUT],
    ['src/utils/weatherDetail.ts', OUT_DETAIL]
  ]) {
    esbuild.buildSync({
      entryPoints: [path.join(ROOT, entry)],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      outfile,
      logLevel: 'silent'
    });
  }
} catch (err) {
  console.error('编译天气模块失败:', err.message);
  process.exit(2);
}

let wv;
let wd;
try {
  wv = require(OUT);
  wd = require(OUT_DETAIL);
} catch (err) {
  console.error('加载编译产物失败:', err.message);
  process.exit(2);
}
const { weatherIcon, weatherLabel, formatWeatherLine, dressAdvice, weatherSpeech, hasWeatherFacts } = wv;
const { mapDaily, rainyDays, detailSummary, dayLabelOf } = wd;

console.log('\n[1] 英文文案不残留中文（城市名除外）');
{
  const city = 'Beijing';
  const w = { city, code: 61, temp: 6, min: 2, max: 9, precip: 80, apparent: 4 };
  const line = formatWeatherLine(w, 'en');
  const dress = dressAdvice(w, 'en');
  const speech = weatherSpeech(w, 'en');
  assert('英文天气行无 CJK', !CJK.test(line), line);
  assert('英文穿衣建议无 CJK', !CJK.test(dress), dress);
  assert('英文播报稿无 CJK', !CJK.test(speech), speech);
  assert('英文天气行含城市/现象/温度', line.includes('Beijing') && line.includes('Light rain') && line.includes('6°C'), line);
  assert('英文降水用 % rain 表达', line.includes('80% rain'), line);
}

console.log('\n[2] 中文文案保持历史格式');
{
  const w = { city: '北京', code: 1, temp: 6, min: 2, max: 9, precip: 10, apparent: 4 };
  const line = formatWeatherLine(w, 'zh');
  assert('中文含「今日 2~9°C」', line.includes('今日 2~9°C'), line);
  assert('中文含「降水 10%」', line.includes('降水 10%'), line);
  assert('中文含城市与现象', line.includes('北京') && line.includes('多云'), line);
  assert('温度为整数（无小数）', line.includes('6°C'), line);
  // 0% 降水不展示：省宽度、无信息量（英文会因此把 rain 挤到第二行）
  const dryLine = formatWeatherLine({ city: '北京', code: 1, temp: 6, min: 2, max: 9, precip: 0 }, 'zh');
  assert('降水 0% 不显示', !dryLine.includes('降水'), dryLine);
  const dryEn = formatWeatherLine({ city: 'Beijing', code: 1, temp: 6, min: 2, max: 9, precip: 0 }, 'en');
  assert('英文 0% 也不显示 rain', !dryEn.includes('rain'), dryEn);
}

console.log('\n[3] 图标随天气码变化（原实现写死 🌤）');
{
  const icons = new Set([0, 3, 61, 71, 95].map((c) => weatherIcon(c)));
  assert('晴/阴/雨/雪/雷暴 图标互不相同', icons.size === 5, [...icons].join(' '));
  assert('晴天为 ☀️', weatherIcon(0) === '☀️');
  assert('雷暴为 ⛈️', weatherIcon(95) === '⛈️');
  assert('降雪为 🌨️', weatherIcon(71) === '🌨️');
  assert('无 code（旧数据）给中性图标', weatherIcon(undefined) === '🌤');
  assert('表外码不崩且给中性兜底', typeof weatherIcon(12345) === 'string' && weatherIcon(12345).length > 0);
}

console.log('\n[4] 穿衣建议按体感温度分段');
{
  const dress = (apparent) => dressAdvice({ code: 0, temp: apparent, apparent, min: apparent, max: apparent }, 'zh');
  assert('30°C → 短袖短裤', dress(30).includes('短袖短裤'), dress(30));
  assert('29°C → 短袖或薄长袖', dress(29).includes('短袖或薄长袖'), dress(29));
  assert('20°C → 长袖加长裤', dress(20).includes('长袖加长裤'), dress(20));
  assert('15°C → 薄外套', dress(15).includes('薄外套'), dress(15));
  assert('5°C → 厚外套或毛衣', dress(5).includes('厚外套或毛衣'), dress(5));
  assert('0°C → 棉服或羽绒服', dress(0).includes('棉服或羽绒服'), dress(0));
  assert('-5°C → 羽绒服加保暖内衣', dress(-5).includes('羽绒服加保暖内衣'), dress(-5));
  // 体感优先于气温：气温 20 但体感 5（大风天）→ 应按体感给厚外套
  const cold = dressAdvice({ code: 0, temp: 20, apparent: 5, min: 18, max: 22 }, 'zh');
  assert('体感优先于气温（20°C 气温/5°C 体感 → 厚外套）', cold.includes('厚外套') || cold.includes('毛衣'), cold);
}

console.log('\n[5] 降水/带伞与温差提示');
{
  const rain = dressAdvice({ code: 61, temp: 18, min: 15, max: 20, precip: 20 }, 'zh');
  assert('降水类天气码即使概率低也提示带伞', rain.includes('带伞'), rain);

  const dry = dressAdvice({ code: 0, temp: 18, min: 16, max: 20, precip: 10 }, 'zh');
  assert('晴天 + 低降水概率不提示带伞', !dry.includes('带伞'), dry);

  const prob = dressAdvice({ code: 3, temp: 18, min: 16, max: 20, precip: 60 }, 'zh');
  assert('阴天但降水概率 ≥50 提示带伞', prob.includes('带伞'), prob);

  const swing = dressAdvice({ code: 0, temp: 15, min: 8, max: 20 }, 'zh');
  assert('温差 12°C 提示增减衣物', swing.includes('温差 12°C'), swing);

  const stable = dressAdvice({ code: 0, temp: 15, min: 13, max: 18 }, 'zh');
  assert('温差 5°C 不提示温差', !stable.includes('温差'), stable);
}

console.log('\n[6] 旧数据与数据不足的降级');
{
  // 旧云函数/旧缓存：只有 text
  const legacy = { text: '北京 多云，当前 6°C，今日 2~9°C', updateTime: 'x' };
  assert('旧数据回退 text 原文', formatWeatherLine(legacy, 'zh') === legacy.text, formatWeatherLine(legacy, 'zh'));
  assert('旧数据英文模式也回退 text（不拼假温度）', formatWeatherLine(legacy, 'en') === legacy.text);
  assert('旧数据无结构化事实', hasWeatherFacts(legacy) === false);
  assert('数据不足时穿衣建议为空串', dressAdvice(legacy, 'zh') === '', `得到「${dressAdvice(legacy, 'zh')}」`);
  assert('完全空对象不崩且返回空串', formatWeatherLine({}, 'zh') === '' && dressAdvice({}, 'zh') === '');
}

console.log('\n[7] 播报稿');
{
  const zh = weatherSpeech({ city: '北京', code: 0, temp: 6, min: 2, max: 9, apparent: 4 }, 'zh');
  assert('中文播报含天气与穿衣建议', zh.includes('北京') && zh.includes('穿衣建议'), zh);
  assert('中文播报句末有句号', zh.endsWith('。'), zh);
  const en = weatherSpeech({ city: 'Beijing', code: 0, temp: 6, min: 2, max: 9, apparent: 4 }, 'en');
  assert('英文播报以英文句号结尾', en.endsWith('.'), en);
}

console.log('\n[8] 城市链路与 stale 透传（源码级，防回退）');
{
  const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

  // 小程序端：城市只存本机 storage，必须随请求带上，否则云端一律回落北京
  const api = read('src/services/api.ts');
  assert('api.ts 读取 user-city', /Taro\.getStorageSync\('user-city'\)/.test(api));
  assert('api.ts 把城市随 getBriefing 请求发送', /callFunction<Briefing>\('getBriefing', city \? \{ city \}/.test(api), api.match(/callFunction<Briefing>\('getBriefing'[^)]*\)/)?.[0]);

  const gb = read('cloudfunctions/getBriefing/index.js');
  assert('getBriefing 清洗客户端城市', /sanitizeCity\(event && event\.city\)/.test(gb));
  assert('getBriefing 把城市透传给 attachIntel', /attachIntel\(OPENID,[^;]*clientCity\)/.test(gb));
  assert('已有晨报会按城市变更刷天气', /refreshWeatherIfCityChanged\(OPENID, doc,/.test(gb));
  assert('刷天气只调 action=weather（不重跑 RSS/LLM）', /action: 'weather'/.test(gb));

  const ws = read('cloudfunctions/webSearch/index.js');
  assert('webSearch 提供 action=weather 分支', /action === 'weather'/.test(ws));
  assert('getWeather 按「行程 > 用户城市 > 北京」取值', /const target = trip \|\| home;/.test(ws));
  assert('城市查不到时返回 null（不回退北京冒充）', /weather geocode empty[\s\S]{0,200}return null;/.test(ws));

  // 陈旧天气必须自曝身份，不能和实时数据长得一样
  const cloud = read('src/services/cloud.ts');
  assert('cloud.ts 透传 stale 标记', /stale: p\.stale === true/.test(cloud));
  const page = read('src/pages/briefing/index.tsx');
  assert('渲染层消费 weather.stale', /weather\.stale \?/.test(page));
  const lang = read('src/store/language.ts') + read('src/store/language.en.ts');
  assert('过期提示中英各一份', /briefing\.weatherStale/.test(lang));
}

console.log('\n[9] 15 天详情：逐日映射与降水摘要');
{
  // 接口原始形状 → 渲染结构。缺温度的整天跳过（宁可少一天，不编 0°C）
  const daily = {
    time: ['2026-12-04', '2026-12-05', '2026-12-06'],
    temperature_2m_max: [9, null, 12],
    temperature_2m_min: [2, 1, 4],
    weather_code: [0, 3, 61],
    precipitation_probability_max: [0, 20, null],
    precipitation_sum: [0, 0.4, 3.6]
  };
  const list = mapDaily(daily);
  assert('缺温度的那天被跳过（3 天 → 2 天）', list.length === 2, JSON.stringify(list));
  assert('保留下来的日期与温度正确', list[0].date === '2026-12-04' && list[0].max === 9 && list[0].min === 2, JSON.stringify(list[0]));
  assert('降水概率 null 原样保留，不写成 0', list[1].precipProb === null, JSON.stringify(list[1]));
  assert('降水量保留一位小数', list[1].precipSum === 3.6, String(list[1].precipSum));
  assert('空 daily 返回空数组而不是抛错', mapDaily(undefined).length === 0);

  // 「哪几天要带伞」：概率 ≥50 或降水量 >0 都算
  const rainy = rainyDays([
    { date: 'd1', code: 0, max: 9, min: 2, precipProb: 10, precipSum: 0 },
    { date: 'd2', code: 61, max: 9, min: 2, precipProb: 60, precipSum: 0.2 },
    { date: 'd3', code: 3, max: 9, min: 2, precipProb: null, precipSum: 1.5 }
  ]);
  assert('降水判定：概率 ≥50 命中', rainy.some((d) => d.date === 'd2'));
  assert('降水判定：概率缺失但降水量 >0 也命中', rainy.some((d) => d.date === 'd3'));
  assert('降水判定：0 概率 0 降水不命中', !rainy.some((d) => d.date === 'd1'));

  const dry = [{ date: 'd1', code: 0, max: 9, min: 2, precipProb: 5, precipSum: 0 }];
  assert('全干时中文摘要明说「暂无降水」', detailSummary(dry, 'zh').includes('暂无降水'), detailSummary(dry, 'zh'));
  assert('全干时英文摘要不含中文', !CJK.test(detailSummary(dry, 'en')), detailSummary(dry, 'en'));
  const wet = [{ date: '2026-12-07', code: 61, max: 9, min: 2, precipProb: 80, precipSum: 2 }];
  assert('有雨时摘要带日期与概率', detailSummary(wet, 'zh').includes('2026-12-07') && detailSummary(wet, 'zh').includes('80'), detailSummary(wet, 'zh'));

  // 日期标签：前两行说今天/明天，其余说星期（2026-12-03 是周四）
  assert('第 0 行是「今天」', dayLabelOf('2026-12-03', 0, 'zh') === '今天');
  assert('第 1 行是「明天」', dayLabelOf('2026-12-04', 1, 'zh') === '明天');
  assert('第 2 行起按真实星期算（12-05 是周六）', dayLabelOf('2026-12-05', 2, 'zh') === '周六', dayLabelOf('2026-12-05', 2, 'zh'));
  assert('第 3 行跨到周日（12-06）', dayLabelOf('2026-12-06', 3, 'zh') === '周日', dayLabelOf('2026-12-06', 3, 'zh'));
  assert('英文标签：Today / Tomorrow / Sat', dayLabelOf('2026-12-03', 0, 'en') === 'Today' && dayLabelOf('2026-12-04', 1, 'en') === 'Tomorrow' && dayLabelOf('2026-12-05', 2, 'en') === 'Sat');
  assert('英文标签不含 CJK', !CJK.test(dayLabelOf('2026-12-05', 2, 'en')));
  assert('非法日期回退原字符串（不显示 NaN）', dayLabelOf('not-a-date', 5, 'zh') === 'not-a-date');
}

console.log('\n[10] 详情链路的接线（源码级，防回退）');
{
  const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
  const cloud = read('src/services/cloud.ts');
  assert('H5 直连 / 微信走云函数，两端都有实现', /fetchWeatherDetailDirect\(city\)/.test(cloud) && /'weatherDetail'/.test(cloud));
  const ws = read('cloudfunctions/webSearch/index.js');
  assert('云函数提供 action=weatherDetail', /action === 'weatherDetail'/.test(ws));
  assert('详情取数只取 5 个字段（不顺手拉整个预报）',
    /precipitation_probability_max,precipitation_sum/.test(ws) && /forecast_days=\$\{n\}/.test(ws));
  const page = read('src/pages/briefing/index.tsx');
  assert('天气行点击可打开详情', /onClick=\{openWeatherDetail\}/.test(page));
  assert('弹层只在打开时渲染', /\{detailOpen \? \(/.test(page));
  const lang = read('src/store/language.ts') + read('src/store/language.en.ts');
  assert('详情文案中英各一份', /briefing\.weatherDetail/.test(lang) && /briefing\.weatherSource/.test(lang));
  const legal = read('.tools/verify-legal.mjs');
  assert('verify:legal 登记了详情直连（否则披露对不上）', /src\/utils\/weatherDetail\.ts/.test(legal));
}

try {
  unlinkSync(OUT);
  unlinkSync(OUT_DETAIL);
} catch {
  /* 临时产物清理失败不影响结论 */
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
