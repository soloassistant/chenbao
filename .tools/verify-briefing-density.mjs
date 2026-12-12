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
 *   A6 天气卡首屏只留四项结论，曲线/因果链降到折叠第二层（2026-12-10 用户反馈：
 *      「天气不需要在首屏铺这么长，上面给温度体感降水加穿衣就够」）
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

/* A6 天气卡分层（2026-12-10）：首屏只留四项结论，过程降到第二层。
 *
 * 判据按**源码顺序**（stripComments 之后，故只能用代码标记，不能用 JSX 注释）：
 *   四项结论（温度/体感/降水/穿衣）必须出现在折叠线之前；
 *   曲线与因果链必须出现在 `weatherOpen ? (` 之后，**且仍然存在**（不是删掉）。
 * 不量渲染高度：高度由 verify-layout 与截图实测负责，这里只守结构不许回潮。
 */
const wAt = (needle) => brief.indexOf(needle);
const foldAt = wAt('className={styles.weatherFold}');
const gateAt = wAt('{weatherOpen ? (');
const curveAt = wAt('styles.curveBox');
const chainAt = wAt('styles.dressChain');
const trendAt = wAt("t('briefing.weatherTrend')");

ok(foldAt > 0, 'A6a 有可见的展开控件（weatherFold）');
ok(gateAt > foldAt, 'A6b 第二层由 weatherOpen 门控，且折叠线在分支之前');
ok(wAt('styles.weatherTemp') > 0 && wAt('styles.weatherTemp') < foldAt, 'A6c 当前温度在折叠线之上');
ok(wAt('styles.weatherFeels') > 0 && wAt('styles.weatherFeels') < foldAt, 'A6d 体感在折叠线之上');
ok(
  wAt('styles.umbrellaRow') > 0 && wAt('styles.umbrellaRow') < foldAt,
  'A6e 降水/带伞在折叠线之上'
);
ok(
  wAt('<DressingBuddy') > 0 && wAt('<DressingBuddy') < foldAt,
  'A6f 穿衣结论在折叠线之上'
);
ok(curveAt > gateAt, 'A6g 逐小时曲线在展开分支内（存在，但不占首屏）');
ok(chainAt > gateAt, 'A6h 穿衣因果链在展开分支内（存在，但不占首屏）');
ok(trendAt > gateAt, 'A6i 「今天怎么变」标题也在展开分支内');
ok(
  /readWeatherFold\(\)/.test(brief) && /writeWeatherFold\(next\)/.test(brief),
  'A6j 展开态走 weatherFold 记忆（会话级，默认收起）'
);
ok(/const wHasMore =/.test(brief), 'A6k 无可展开内容时不渲染死控件（wHasMore 守卫）');

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
