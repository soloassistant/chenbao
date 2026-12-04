/**
 * verify-briefing-density.mjs —— 晨报首屏只回答「今天做什么」（A-01）。
 *
 * 背景：2026-12-04 对标审核实测，晨报首屏承载 8 个功能域、13 个可点元素，
 * 只有 3 行是内容。A-01 把账本/行情/视频/冷知识/订阅提醒下沉二级页，
 * 页尾目录从 10 行砍到 4 个上下文出口。
 *
 * 这个门禁守的是「减法不许回潮」：
 *   A1 非今日板块不许重新渲染（账本/追踪/视频/冷知识/订阅提醒）
 *   A2 页尾目录出边 ≤4（收件箱/日历/热点/交易）
 *   A3 移动端重复快捷卡与 PRO 角标不许回来
 *   A4 「今天 N 条」必须走同一个 todayTotalCount（两处调用，0 处各算各的）
 *   A5 页尾仍是 compact chips，不是 10 行目录块
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const brief = stripComments(read('src/pages/briefing/index.tsx'));
const flow = stripComments(read('src/utils/flowMap.ts'));

let pass = 0;
let fail = 0;
function ok(cond, msg, detail = '') {
  if (cond === true) {
    pass++;
    console.log(`PASS ${msg}`);
  } else {
    fail++;
    console.log(`FAIL ${msg}${detail ? ` — ${detail}` : ''}`);
  }
}

/* A1 非今日板块不许重新渲染 */
const banned = [
  ['briefing.sectionLedger', '账本卡'],
  ['briefing.watchTitle', '追踪命中'],
  ['briefing.videoSection', '视频新闻'],
  ['briefing.triviaTitle', '冷知识'],
  ['briefing.subscribeHint', '订阅提醒卡']
];
const revived = banned.filter(([key]) => brief.includes(`t('${key}')`) || brief.includes(`t("${key}")`));
ok(revived.length === 0, 'A1 非今日板块不从晨报渲染', revived.map(([, n]) => n).join(' / '));

/* A2 页尾目录出边 ≤4 */
const briefingEdges = [...flow.matchAll(/E\('briefing', '([a-z]+)'\)/g)].map((m) => m[1]);
ok(briefingEdges.length <= 4, `A2 晨报页尾目录出边 ≤4（实际 ${briefingEdges.length}）`, briefingEdges.join(', '));
const allowed = new Set(['library', 'calendar', 'inbox', 'trade']);
const extra = briefingEdges.filter((n) => !allowed.has(n));
ok(extra.length === 0, 'A2b 晨报出边只允许 热点/日历/收件箱/交易', extra.join(', '));

/* A3 重复快捷卡 / PRO 角标 */
ok(!brief.includes('styles.mobileTools'), 'A3 移动端重复快捷卡已删除');
ok(!brief.includes("t('briefing.upgradePro')"), 'A3b 头像旁 PRO 角标已删除');

/* A4 今天条数单一口径 */
const canonicalCalls = (brief.match(/\{ n: todayTotalCount \}/g) || []).length;
ok(/const todayTotalCount =/.test(brief), 'A4 存在 todayTotalCount 唯一定义');
ok(canonicalCalls === 2, `A4b 头行与概览都走 todayTotalCount（实际 ${canonicalCalls} 处）`);
ok(!brief.includes('{ n: todaySchedule.length }'), 'A4c 不再用「只有日程」的旧口径');

/* A5 页尾仍是 compact chips */
ok(/<FlowNextSteps from='briefing' compact \/>/.test(brief), 'A5 页尾仍是 FlowNextSteps compact');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
