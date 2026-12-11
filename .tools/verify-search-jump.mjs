#!/usr/bin/env node
// 搜索结果点击定位回归（P1）：离开搜索页 + URL query 定位参数；目标页滚动/高亮/空态；返回恢复 q+scroll。
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p) => {
  const file = path.join(ROOT, p);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
};
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
let pass = 0;
let fail = 0;
const ok = (name, cond) => {
  if (cond === true) pass += 1;
  else fail += 1;
  console.log(`  ${cond === true ? 'PASS' : 'FAIL'}  ${name}`);
};

const search = strip(read('src/pages/search/index.tsx'));
const util = strip(read('src/utils/searchFocus.ts'));
const bar = strip(read('src/components/SearchJumpBar/index.tsx'));
const brief = strip(read('src/pages/briefing/index.tsx'));
const cal = strip(read('src/pages/calendar/index.tsx'));
const lib = strip(read('src/pages/library/index.tsx'));
const hook = strip(read('src/hooks/useSearchFocusLocate.ts'));
const openFn = /const openResult = useCallback\(([\s\S]*?)\n\s*\},\s*\[/.exec(search);
const openBody = openFn ? openFn[1] : '';
ok('A1 搜索页有集中跳转函数 openResult', openBody.length > 0);
ok('A2 目标 URL 由 buildSearchFocusUrl 生成（URL query 传参）', /buildSearchFocusUrl\(/.test(openBody));
ok('A3 点击后真正离开搜索页（Taro.navigateTo）', /Taro\.navigateTo\(/.test(openBody));
ok('A4 navigateTo 失败有 reLaunch 兜底（目标为 tabBar 页）', /Taro\.reLaunch\(/.test(openBody));
ok('A5 点击处理器不再停在原页（无 handleBack 调用）', openBody.length > 0 && !/handleBack\(/.test(openBody));
ok('A6 点击处理器不再只弹 toast', openBody.length > 0 && !/showToast/.test(openBody));
ok('A7 日程结果跳日历并带 focusDate', /openResult\(\s*'\/pages\/calendar\/index'\s*,\s*evt\.id\s*,\s*\{[^}]*focusDate/.test(search));
ok('A8 待办结果跳晨报', /openResult\(\s*'\/pages\/briefing\/index'\s*,\s*todo\.id/.test(search));
ok('A9 收藏结果跳收藏页', /openResult\(\s*'\/pages\/library\/index'\s*,\s*item\.id/.test(search));
ok('B1 定位参数 focus= 进入 URL', /focus=\$\{encodeURIComponent\(focusId\)\}/.test(util));
ok('B2 返回搜索携带关键词 q=', /q=\$\{encodeURIComponent\(kw\)\}/.test(util));
ok('B3 返回搜索携带滚动位置 scroll=', /scroll=\$\{Math\.round\(scrollTop\)\}/.test(util));
ok('C1 晨报页读取 focus 参数', /useSearchFocusLocate\(router\.params/.test(brief));
ok('C2 定位后滚动到目标待办', /scrollToFocus\(focus\.id\)/.test(hook));
ok('C3 晨报页待办行挂定位 id', /id=\{focusDomId\(todo\.id\)\}/.test(brief));
ok('C4 晨报页待办行短暂高亮', /highlightId === todo\.id/.test(brief));
ok('C5 日历页读取 focus 参数', /useSearchFocusLocate\(router\.params/.test(cal));
ok('C6 日历页按事件日期切到对应天', /routerFocus\.date/.test(cal));
ok('C7 日历页滚动到目标日程', /scrollToFocus\(focus\.id\)/.test(hook));
ok('C8 日历页日程行挂定位 id', /id=\{focusDomId\(evt\.id\)\}/.test(cal));
ok('C9 收藏页读取 focus 参数', /useSearchFocusLocate\(router\.params/.test(lib));
ok('C10 收藏页滚动到目标收藏', /scrollToFocus\(focus\.id\)/.test(hook));
ok('C11 收藏页卡片挂定位 id', /id=\{focusDomId\(item\.id\)\}/.test(lib));
ok('D1 定位失败有明确空态文案', /search\.focusMissing/.test(bar));
ok('D2 目标页有返回搜索结果入口', /search\.backToResults/.test(bar) && /backToSearch\(focus\)/.test(bar));
ok('D3 搜索页从参数恢复关键词与滚动位置', /readSearchFocus\(router\.params\)/.test(search) && /scrollTop=\{/.test(search));

console.log(`\n搜索结果定位 —— ${fail === 0 ? 'PASS' : 'FAIL'}（${pass}/${pass + fail}）`);
process.exit(fail === 0 ? 0 : 1);
