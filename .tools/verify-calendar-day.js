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

/* ================= 3. 删除日程（真执行 dailyPlan.deleteEvent） ================= */
console.log('\n── 6. 删除日程：真删 + 墓碑 + 失败不谎报 ──');
const os = require('node:os');
const Module = require('node:module');
const mem = { raw: '{"events":[],"todos":[]}' };
let failWrites = false;
global.__TARO_STUB__ = {
  getStorageSync: () => JSON.parse(mem.raw),
  setStorageSync: (_key, value) => {
    if (failWrites) return; // 静默失败：不抛错也不写盘
    mem.raw = JSON.stringify(value);
  }
};
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'caldel-stub-'));
const stubFile = path.join(stubDir, 'taro-stub.js');
fs.writeFileSync(stubFile, 'module.exports = { __esModule: true, default: global.__TARO_STUB__ };\n', 'utf8');
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === '@tarojs/taro') return stubFile;
  return origResolve.call(this, request, ...rest);
};
const dpFile = path.join(cacheDir, 'verify-calendar-day-dailyplan.js');
fs.writeFileSync(
  dpFile,
  ts.transpileModule(read('src/data/dailyPlan.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true }
  }).outputText,
  'utf8'
);
const { deleteEvent, readPlan } = require(dpFile);

mem.raw = JSON.stringify({
  events: [
    { id: 'e1', title: '产品评审会', startTime: '2026-12-03 09:00', status: 'confirmed' },
    { id: 'e2', title: '客户回访', startTime: '2026-12-03 15:00', status: 'confirmed' }
  ],
  todos: []
});
const del = deleteEvent('e1');
ok('删除存在的日程返回 ok', del.ok === true);
ok('readPlan 看不到被删的日程', !readPlan().events.some((e) => e.id === 'e1'));
ok('同一天另一条不受影响', readPlan().events.some((e) => e.id === 'e2'));
const rawAfter = JSON.parse(mem.raw);
ok('墓碑留在原始数组（删除事实能跨端同步）', rawAfter.events.some((e) => e.id === 'e1' && typeof e.deletedAt === 'number'));
ok('墓碑不保留原内容（只留 id + deletedAt）', rawAfter.events.filter((e) => e.id === 'e1').every((e) => e.title === undefined && e.startTime === undefined));
ok('删不存在的 id → not_found', deleteEvent('nope').reason === 'not_found');

failWrites = true;
const lost = deleteEvent('e2');
failWrites = false;
ok('storage 写失败 → not_persisted，不谎报删除成功', lost.ok === false && lost.reason === 'not_persisted');
ok('写失败后条目仍在（界面不会假装消失）', readPlan().events.some((e) => e.id === 'e2'));

console.log('\n── 7. 删除入口接线 ──');
const apiSrc = read('src/services/api.ts');
const cloudChat = read('cloudfunctions/chat/index.js');
const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');
const scss = read('src/pages/calendar/index.module.scss');
ok('页面有删除入口 button', /styles\.editDelete/.test(page) && /calendar\.eventDelete/.test(page));
ok('删除前二次确认（showModal）', /Taro\.showModal\(/.test(page) && /calendar\.deleteConfirmBody/.test(page));
ok('删除失败不把行抹掉、按 reason 提示', /apiDeleteEvent\(target\.id\)/.test(page) && /calendar\.deleteNotFound/.test(page));
ok('删除后清掉重排提案（提案可能还引用它）', /setRescheduleProposal\(null\)/.test(page));
ok('H5 走 dailyPlan.deleteEvent（本地墓碑）', /if \(!isWeapp\) return deleteEvent\(id\)/.test(apiSrc));
ok('小程序走 chat.applyPlan + deleted:true', /deleted: true/.test(apiSrc) && /action: 'applyPlan'/.test(apiSrc));
ok('云函数校验归属后按 _id 删除', /item\.deleted/.test(cloudChat) && /doc\.data\.openid !== openid\) continue/.test(cloudChat) && /doc\(item\.eventId\)\.remove\(\)/.test(cloudChat));
ok('删除项不再被 TIME_RE 过滤掉', /e\.deleted \? !!e\.eventId/.test(cloudChat));
ok('中英文案齐全', zh.includes("'calendar.deleteDone'") && en.includes("'calendar.deleteDone'") && zh.includes("'calendar.eventDelete'") && en.includes("'calendar.eventDelete'"));
ok('删除按钮有独立样式（靠左 + 危险色）', /\.editDelete \{[\s\S]{0,220}?margin-right: auto;/.test(scss));

/* ================= 4. 落库前的冲突提示（2026-12-10 走查） ================= */
console.log('\n── 8. 冲突明细（真执行 findDayConflicts） ──');
const { findDayConflicts } = require(modFile);
const pairA = findDayConflicts([
  { id: 'a', title: '季度汇报', startTime: '2026-12-11 09:00', endTime: '2026-12-11 10:00' },
  { id: 'b', title: '电话会', startTime: '2026-12-11 09:00' }
]);
ok('两条重叠 → 1 处，且点名双方', pairA.length === 1 && pairA[0].aTitle === '季度汇报' && pairA[0].bTitle === '电话会');
ok(
  '缺 endTime 的条目按 90 分钟推算（09:00 电话会 ↔ 10:00 开始的那条不算撞车）',
  findDayConflicts([
    { id: 'a', title: '电话会', startTime: '2026-12-11 09:00' },
    { id: 'b', title: '复盘', startTime: '2026-12-11 10:30' }
  ]).length === 0
);
ok(
  '重叠区间文案是 HH:mm–HH:mm（不是机器时间戳）',
  /^\d\d:\d\d–\d\d:\d\d$/.test(pairA[0].aRange) && pairA[0].aRange === '09:00–10:00'
);
ok('三条连撞算两处（不做传递合并，与计数口径一致）', (() => {
  const three = findDayConflicts([
    { id: 'a', title: 'A', startTime: '2026-12-11 09:00', endTime: '2026-12-11 11:00' },
    { id: 'b', title: 'B', startTime: '2026-12-11 10:00', endTime: '2026-12-11 12:00' },
    { id: 'c', title: 'C', startTime: '2026-12-11 10:30', endTime: '2026-12-11 11:30' }
  ]);
  return three.length === 3;
})());

console.log('\n── 9. 新建/编辑的冲突预检接线 ──');
ok('快速添加不再把非法时间静默改成 09:00', !/\? addTime\.trim\(\) : '09:00'/.test(page));
ok('时间非法要拦下并提示（timeInvalid）', /if \(!hm\) \{[\s\S]{0,160}?calendar\.timeInvalid/.test(page));
ok('落库前查重叠（isOverlap(startTime, undefined, evt.startTime …)）', /isOverlap\(startTime, undefined, evt\.startTime, evt\.endTime\)/.test(page));
ok('提示里点名冲突日程与时段（clashWith + clashRange）', /calendar\.clashWith/.test(page) && /clashRange:/.test(page));
ok('给出「改到建议时段」的出口（clashMove）', /calendar\.clashMove/.test(page) && /suggestSlotCandidates\(startTime, undefined, dayEvents/.test(page));
ok('「仍然添加」走原时间落库', /const handleClashKeep = async/.test(page) && /saveQuickAdd\(title, hm\)/.test(page));
ok('编辑保存同样先查重叠', /const handleSaveEdit = async \(force = false\)/.test(page) && /setEditClash\(/.test(page));
ok('保存按钮包一层箭头函数（否则事件对象会被当成 force 传进去，永远跳过检查）', /onClick=\{\(\) => void handleSaveEdit\(\)\}/.test(page));
ok('冲突条点名（conflictPairs + conflictDetail）', /conflictPairs/.test(page) && /calendar\.conflictDetail/.test(page));
ok('计数变量名保留（不许把 conflictCount 换成内联长度）', /const conflictCount = conflictPairs\.length;/.test(page));
ok('日期说明与时间标签齐全', /calendar\.addingTo/.test(page) && /calendar\.timeLabel/.test(page));

console.log('\n── 10. 一键重排可撤回 ──');
const undo = read('src/utils/planUndo.ts');
ok('撤销实现存在且按 eventId 分支', /apiUpdateEvent/.test(undo) && /apiDeleteEvent/.test(undo));
ok('新建条目按「标题 + 开始时间 + 不在快照里」找回', /!beforeIds\.has\(e\.id\) && e\.title === ev\.title && e\.startTime === ev\.startTime/.test(undo));
ok('部分失败如实返回条数（不把失败吞成成功）', /result\.failed \+= 1/.test(undo));
ok('日历批准后留快照并渲染 UndoBar', /setAppliedPlan\(\{ events, before \}\)/.test(page) && /UndoBar/.test(page));
ok('撤销失败不宣称成功（undoFailed / undoPartial）', /calendar\.rescheduleFailed/.test(page) && /plan\.undoPartial/.test(page));

console.log(`\n=== calendar-day: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail === 0 ? 0 : 1);
