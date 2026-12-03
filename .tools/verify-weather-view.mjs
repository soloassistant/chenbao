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
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src/utils/weatherView.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile: OUT,
    logLevel: 'silent'
  });
} catch (err) {
  console.error('编译 src/utils/weatherView.ts 失败:', err.message);
  process.exit(2);
}

let wv;
try {
  wv = require(OUT);
} catch (err) {
  console.error('加载编译产物失败:', err.message);
  process.exit(2);
}
const { weatherIcon, weatherLabel, formatWeatherLine, dressAdvice, weatherSpeech, hasWeatherFacts } = wv;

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

try {
  unlinkSync(OUT);
} catch {
  /* 临时产物清理失败不影响结论 */
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
