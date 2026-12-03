#!/usr/bin/env node
/**
 * verify-calendar-day.js —— 日历「当日面板」四项修复的回归闸门（2026-12-03）
 *
 * 修的都是用户能看见的形态：
 *  1. 翻月后当日面板仍停在旧月份（标题「11月」，列表是 12 月 3 日的日程）；
 *  2. 当日日程按**落库序**渲染，先加的 17:00 排在后加的 09:00 前面
 *     （晨报页同一份数据是排过序的，两个 tab 顺序不一致）；
 *  3. 编辑允许结束时间 ≤ 开始时间 → 落成负时长事件，isOverlap 对负时长恒判「不冲突」；
 *  4. 快速添加不看 saved，H5 写盘失败（confirmItem 曾先计数后写、writePlan 吞异常）
 *     也会弹「已添加（N 条）」。
 *
 * 纯逻辑（sortEventsByStart / isValidEventRange）**真执行** —— TS 转译后 require，
 * 用真实 dayjs 跑；页面接线（翻月/选中/回读）用源码断言。
 * 不跑浏览器：本机并行会话在改别的模块，构建耗时不可控。
 *
 * 用法: node .tools/verify-calendar-day.js
 * 退出码: 0 全绿 / 1 断言失败 / 2 harness 异常
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;

function ok(name, cond) {
  if (cond === true) {
    pass += 1;
    console.log('  PASS  ' + name);
  } else {
    fail += 1;
    console.log('  FAIL  ' + name);
  }
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/* ================= 1. 真执行纯逻辑 ================= */
const ts = require('typescript');
const cacheDir = path.join(ROOT, '.tools', 'cache');
fs.mkdirSync(cacheDir, { recursive: true });
// 产物必须落在仓库内：dayjs 要能从 .tools/cache 向上解析到 node_modules，
// 放系统临时目录会 require 不到真实依赖（假红）。
const modFile = path.join(cacheDir, 'verify-calendar-day-schedule.js');
fs.writeFileSync(
  modFile,
  ts.transpileModule(read('src/utils/schedule.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true }
  }).outputText,
  'utf8'
);
const { sortEventsByStart, isValidEventRange, isOverlap } = require(modFile);

console.log('\n── 1. 当日日程排序 ──');
const raw = [
  { id: 'a', startTime: '2026-12-03 17:00' },
  { id: 'b', startTime: '2026-12-03 09:00' },
  { id: 'c', startTime: '2026-12-03 12:30' }
];
const sorted = sortEventsByStart(raw);
ok('按开始时间升序（09 → 12:30 → 17）', sorted.map((e) => e.startTime).join('|') === '2026-12-03 09:00|2026-12-03 12:30|2026-12-03 17:00');
ok('不改入参（briefing.events 仍是落库序）', raw.map((e) => e.id).join('') === 'abc');
ok('返回新数组', sorted !== raw);

const withBroken = [
  { id: 'x', startTime: '坏时间' },
  { id: 'y', startTime: '2026-12-03 08:00' }
];
ok('非法时间排到最后且不丢条目', sortEventsByStart(withBroken).map((e) => e.id).join('') === 'yx');
ok('空数组返回空数组', Array.isArray(sortEventsByStart([])) && sortEventsByStart([]).length === 0);
ok('非数组入参不抛错', Array.isArray(sortEventsByStart(null)) && sortEventsByStart(null).length === 0);
ok('缺 startTime 的条目排到最后', sortEventsByStart([{ id: 'n' }, { id: 'm', startTime: '2026-12-03 10:00' }]).map((e) => e.id).join('') === 'mn');

console.log('\n── 2. 编辑时段合法性 ──');
ok('09:00 → 10:00 合法', isValidEventRange('2026-12-03 09:00', '2026-12-03 10:00') === true);
ok('不填结束时间合法', isValidEventRange('2026-12-03 09:00', undefined) === true);
ok('结束=开始不合法（零时长）', isValidEventRange('2026-12-03 09:00', '2026-12-03 09:00') === false);
ok('结束早于开始不合法（负时长）', isValidEventRange('2026-12-03 10:00', '2026-12-03 09:00') === false);
ok('非法开始时间不合法', isValidEventRange('not-a-time', '2026-12-03 10:00') === false);
ok('非法结束时间不合法', isValidEventRange('2026-12-03 09:00', '不是时间') === false);
ok('跨天（23:00 → 次日 01:00）合法', isValidEventRange('2026-12-03 23:00', '2026-12-04 01:00') === true);

console.log('\n── 3. 负时长确实是冲突检测的盲区（修复理由可复现） ──');
ok(
  '负时长事件 isOverlap 恒判不冲突（所以必须在入口挡）',
  isOverlap('2026-12-03 10:00', '2026-12-03 09:00', '2026-12-03 09:30', '2026-12-03 10:30') === false
);

/* ================= 2. 页面接线（源码断言） ================= */
console.log('\n── 4. 日历页接线 ──');
const page = read('src/pages/calendar/index.tsx');
ok('当日日程经 sortEventsByStart 排序', /const dayEvents = sortEventsByStart\(/.test(page));
ok('翻月走 goMonth（不再只改 month）', /const goMonth = \(delta: number\)/.test(page) && /goMonth\(-1\)/.test(page) && /goMonth\(1\)/.test(page));
ok('连点翻月用函数式更新（不丢步）', /const goMonth = \(delta: number\) => setMonth\(\(m\) => m\.add\(delta, 'month'\)\)/.test(page));
ok(
  '翻月后把选中日收进可见月（否则面板停在别的月份）',
  /\}, \[month\]\)/.test(page) && /setSelected\(month\.isSame\(dayjs\(\), 'month'\)/.test(page)
);
ok('点日期格走 selectDate（跨月时月视图跟随）', /onClick=\{\(\) => selectDate\(key\)\}/.test(page));
ok('编辑保存同样经 selectDate 定位到新位置', /selectDate\(editDate\)/.test(page));
ok('编辑校验调用 isValidEventRange', /isValidEventRange\(startTime, endTime\)/.test(page));
ok(
  '日期按回写比对校验（dayjs 会把 2026-13-40 顺延成 2027-02-09，只靠 isValid 拦不住）',
  /dayjs\(editDate\)\.format\('YYYY-MM-DD'\) === editDate/.test(page)
);
ok('结束时间填了但格式非法也拦下（不再静默清空）', /\(endHm && !hmOk\(endHm\)\)/.test(page));
ok('快速添加按 saved 判定成败，0 条不报成功', /res\.saved <= 0/.test(page));
ok('失败时不清空输入（只有真落库才 setAddTitle）', /if \(!res \|\| res\.saved <= 0\)[\s\S]{0,220}?return;[\s\S]{0,160}?setAddTitle\(''\)/.test(page));

console.log('\n── 5. confirmItem 回读后才计数（假成功的根因） ──');
const confirm = read('src/data/confirmItem.ts');
ok('落库后回读 readPlan()', /const persisted = readPlan\(\);/.test(confirm));
ok('saved 只算回读得到的 id', /newIds\.filter\(\(id\) => persistedIds\.has\(id\)\)/.test(confirm));
ok('不再无条件 saved += 1', !/saved \+= 1;/.test(confirm));

console.log(`\n=== calendar-day: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
