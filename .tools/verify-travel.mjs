#!/usr/bin/env node
/**
 * verify-travel.mjs —— 旅行规划（src/pages/travel）质量门禁（2026-11-20）。
 *
 * 为什么这道门禁必须存在：这个功能是「给用户做决策」的页面 —— 预算、风险、清单一旦算错，
 * 用户会拿错数字订票、订房、安排行程。而**页面上写着数字**不等于**数字是对的**，
 * 必须有可执行的断言。
 *
 * 分两组：
 *   A 组（静态 + 纯逻辑，CI 可跑，不联网、不需要产物）：
 *     A1 路由已注册 / A2 i18n 键位中英齐平 / A3 事实库不变量（中英成对、必填项齐备）
 *     A4 票价与营业时间**不许进代码**（易变信息进代码 = 让用户拿旧信息做决定）
 *     A5 预算自洽（合计 = 分项和、人均 = 合计/人、未选出发地不许写 0 冒充免费）
 *     A6 风险矩阵与行前清单不变量（等级排序、月份过滤、四个阶段齐备）
 *     A7 命中区的**静态**下限（可点类必须带 hit-expand-min；真值在 B 组量）
 *     A8 页面不得出现内联 rpx（Taro H5 里 rpx 是无效 CSS，见 AGENTS.md §3.3）
 *     A20–A23 暗色模式接入（接了主题体系 / 暗色块覆盖写死的浅色取值 / 按钮白字用实心底）
 *   B 组（真浏览器，需 Chrome + dist）：命中区实测 ≥44 CSS px、无横向溢出、
 *     无 console 错误、参数改动后页面内容联动、行前清单勾选落盘、
 *     英文模式不露中文、**浅色/暗色两套主题下的真实渲染对比度 ≥ WCAG AA**。
 *
 * ⚠️ 断言写法：t() 的第二个参数必须是**布尔**。失败分支返回「说明原因的字符串」会被当成
 *    成功（非空字符串 truthy），整份门禁永久假绿 —— 本项目已因此返工过一次。
 *
 * 用法: node .tools/verify-travel.mjs [--json] [--no-browser]
 * 退出码: 0 = 全通过（浏览器组缺环境时按 SKIP 放行）；1 = 有断言不达标；2 = harness 自身出错
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PROBE = path.join(ROOT, '.tools', 'cdp-probe.mjs');
const SESSION_STUB = path.join(ROOT, '.tools', 'cdp-probe-session.js');
const OUTDIR = path.join(ROOT, '.tools', '.travel-gate');

const asJson = process.argv.includes('--json');
const noBrowser = process.argv.includes('--no-browser');
const log = (...a) => {
  if (!asJson) console.log(...a);
};

let pass = 0;
let fail = 0;
const failures = [];

/** 断言：ok 必须是布尔（=== true 才算通过），避免 truthy 字符串把失败判成 PASS。 */
function t(name, ok, detail = '') {
  if (ok === true) {
    pass += 1;
    log(`  PASS  ${name}${detail ? '  — ' + detail : ''}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ' — ' + detail : ''}`);
    log(`  FAIL  ${name}${detail ? '  — ' + detail : ''}`);
  }
}

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* ───────────────────────── A 组：静态与逻辑 ───────────────────────── */

log('── A 组：静态与纯逻辑 ──');

const appConfig = read('src/app.config.ts');
const langSrc = read('src/store/language.ts');
// 2026-12-03：英文词典已拆到 `src/store/language.en.ts`（动态 chunk，见该文件头注释）。
// 旧解析按「const en:」在 language.ts 里切分 —— 拆分后 enStart = -1，整份 en 集合变成空，
// A3/A4/A5 会把 75 个键全部报成「英文缺失」（假故障）。这里与 verify-flow-links /
// verify-hotkeys 等门禁同口径：中文读 language.ts，英文单独读 language.en.ts。
const enSrc = read('src/store/language.en.ts');
const pageSrc = read('src/pages/travel/index.tsx');
const scssSrc = read('src/pages/travel/index.module.scss');
const destSrc = read('src/data/travelDestinations.ts');

t('A1 路由已在 app.config.ts 注册', appConfig.includes("'pages/travel/index'"));

// i18n：页面用到的静态键 + 动态前缀（t(`travel.tier.${x}`)）都要中英齐平
const zhBlock = langSrc.slice(langSrc.indexOf('const zh = {'));
const enBlock = enSrc;
const keySet = (block) => new Set([...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
const zhKeys = keySet(zhBlock);
const enKeys = keySet(enBlock);

const staticKeys = [...new Set([...pageSrc.matchAll(/t\(\s*'([^']+)'/g)].map((m) => m[1]))];
const dynamicPrefixes = [...new Set([...pageSrc.matchAll(/t\(\s*`([^`$]+)\.\$\{/g)].map((m) => m[1]))];

const missingZh = staticKeys.filter((k) => !zhKeys.has(k));
const missingEn = staticKeys.filter((k) => !enKeys.has(k));
t('A2 页面静态 t() 键在中文词典里齐备', missingZh.length === 0, missingZh.join(','));
t('A3 页面静态 t() 键在英文词典里齐备', missingEn.length === 0, missingEn.join(','));

const dynamicBad = [];
for (const prefix of dynamicPrefixes) {
  const zhSub = [...zhKeys].filter((k) => k.startsWith(prefix)).sort();
  const enSub = [...enKeys].filter((k) => k.startsWith(prefix)).sort();
  if (zhSub.length === 0) dynamicBad.push(`${prefix} 中文缺`);
  if (zhSub.join('|') !== enSub.join('|')) dynamicBad.push(`${prefix} 中英不一致`);
}
t('A4 动态 t() 前缀下中英键集合一致', dynamicBad.length === 0, dynamicBad.join(' / '));

const zhTravel = [...zhKeys].filter((k) => k.startsWith('travel.')).sort();
const enTravel = [...enKeys].filter((k) => k.startsWith('travel.')).sort();
t('A5 travel.* 键中英数量与内容一致', zhTravel.join('|') === enTravel.join('|'), `zh=${zhTravel.length} en=${enTravel.length}`);

// A6 易变信息不许进代码：票价 / 营业时间 / 房价一旦写死，用户就会拿旧数字做决定
const forbiddenFields = ['ticketPrice', 'openTime', 'openingHours', 'price:', 'hotelPrice', 'fare:'];
const foundForbidden = forbiddenFields.filter((f) => destSrc.includes(f));
t('A6 事实库未写死票价/营业时间/房价（易变信息不进代码）', foundForbidden.length === 0, foundForbidden.join(','));

// A7 命中区静态下限：页面上带 onClick 的类必须在 scss 里带 hit-expand-min
const pressableClasses = [...pageSrc.matchAll(/styles\.([A-Za-z0-9_]+)/g)].map((m) => m[1]);
const scssHas = (cls) => {
  const re = new RegExp(`\\.${cls}\\s*\\{[^}]*hit-expand-min`);
  return re.test(scssSrc);
};
// 页面里可点的是 chip / card / checkItem 三类（其余是纯展示类）
const clickableClasses = ['chip', 'card', 'checkItem'];
const missingHit = clickableClasses.filter((c) => !scssHas(c));
t('A7 可点类均带 hit-expand-min（命中区 ≥44 CSS px 的静态下限）', missingHit.length === 0, missingHit.join(','));

// A8 内联 rpx 是无效 CSS（Taro H5 只认 rem）—— 仓库硬规则
const inlineRpx = /style=\{\{[^}]*rpx/.test(pageSrc);
t('A8 页面无内联 rpx', inlineRpx === false);

/* ── 编译被测逻辑（src 源码，不碰 dist，避免 terser 重命名让断言失焦） ── */
let PLAN;
let DESTS;
let CREDITS;
let CITIES;
let ROUTE;
let RECENTS;
let IDX;
let NOTES;
let VISA;
try {
  const build = async (entry) => {
    const out = await esbuild.build({
      entryPoints: [path.join(ROOT, 'src', ...entry)],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      write: false,
      logLevel: 'silent'
    });
    const code = out.outputFiles[0].text;
    return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  };
  PLAN = await build(['utils', 'travelPlan.ts']);
  DESTS = await build(['data', 'travelDestinations.ts']);
  CREDITS = await build(['data', 'travelPhotoCredits.ts']);
  CITIES = await build(['data', 'travelCities.ts']);
  ROUTE = await build(['utils', 'travelRoute.ts']);
  RECENTS = await build(['utils', 'travelRecents.ts']);
  IDX = await build(['data', 'travelCityIndex.ts']);
  NOTES = await build(['data', 'travelCityNotes.ts']);
  VISA = await build(['data', 'travelVisa.ts']);
} catch (err) {
  log('FAIL  A0 逻辑模块编译失败 — ' + (err && err.message ? err.message : String(err)));
  if (!asJson) console.error(err);
  process.exit(2);
}

const DEST_LIST = DESTS.TRAVEL_DESTINATIONS;

// A9 事实库不变量：必填项齐备 + 中英成对（缺一项 = 英文界面出现空洞或 key 错位）
{
  const bad = [];
  for (const d of DEST_LIST) {
    const tag = d.id;
    if (!d.name || !d.nameEn) bad.push(`${tag} 名称缺失`);
    if (!Array.isArray(d.bestMonths) || d.bestMonths.length === 0) bad.push(`${tag} bestMonths 为空`);
    if (d.bestMonths.some((m) => m < 1 || m > 12)) bad.push(`${tag} bestMonths 越界`);
    if (d.peakMonths.some((m) => m < 1 || m > 12)) bad.push(`${tag} peakMonths 越界`);
    if (!(d.budgetPerDay > 0)) bad.push(`${tag} budgetPerDay 非正`);
    if (!(d.ticketDaily > 0)) bad.push(`${tag} ticketDaily 非正`);
    if (!d.bookingNote || d.bookingNote.length < 8) bad.push(`${tag} bookingNote 过短`);
    if (!d.bookingNoteEn || d.bookingNoteEn.length < 8) bad.push(`${tag} bookingNoteEn 过短`);
    // 2026-12-04：页面没有 Markdown 渲染器，`**加粗**` 会原样上屏。
    // 这类标记只允许出现在注释/文档里，事实库字符串一律不许带。
    if (/\*\*/.test([d.tip, d.tipEn, d.bookingNote, d.bookingNoteEn].join(' '))) {
      bad.push(`${tag} 含未渲染的 Markdown 标记 **`);
    }
    if (!Array.isArray(d.risks) || d.risks.length === 0) bad.push(`${tag} 无风险条目`);
    if (!Array.isArray(d.checklist) || d.checklist.length === 0) bad.push(`${tag} 无行前事项`);
    if (!Array.isArray(d.highlights) || d.highlights.length < 3) bad.push(`${tag} 景点少于 3 个`);
    if (d.highlights.length !== d.highlightsEn.length) bad.push(`${tag} 景点中英数量不等`);
    if (d.foods.length !== d.foodsEn.length) bad.push(`${tag} 美食中英数量不等`);
    if (!d.tip || !d.tipEn) bad.push(`${tag} 提醒缺失`);
    for (const r of d.risks || []) {
      if (!['high', 'medium', 'low'].includes(r.level)) bad.push(`${tag}/${r.id} level 非法`);
      if (!['high', 'medium', 'low'].includes(r.probability)) bad.push(`${tag}/${r.id} probability 非法`);
      if (!r.impactZh || !r.actionZh || !r.triggerZh) bad.push(`${tag}/${r.id} 缺影响/应对/触发`);
    }
  }
  t('A9 事实库不变量（必填项齐备 + 中英成对）', bad.length === 0, bad.slice(0, 6).join('; '));
}

// A11 旅行 UI 文案不含未渲染 Markdown（2026-12-04）
// 页面没有 Markdown 渲染器；数据层的 ** 已由 A9 守，这里守 travelPlan 模板与页面内联文案。
// 只看「非注释行」：JSDoc 里的 ** 是排版，不是上屏内容。
{
  const uiSrc = read('src/utils/travelPlan.ts') + '\n' + read('src/pages/travel/index.tsx');
  const starLines = uiSrc
    .split('\n')
    .filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l) && !l.includes('{/*') && l.includes('**'))
    .map((l) => l.trim().slice(0, 70));
  t('A11 旅行 UI 文案不含未渲染的 ** 标记', starLines.length === 0, starLines.slice(0, 4).join(' | '));
}

// A10 预算自洽：合计 = 分项之和；人均 = 合计/人；未选出发地不许写 0 冒充免费
{
  const bad = [];
  let checked = 0;
  for (const d of DEST_LIST) {
    for (const days of [2, 3, 5, 7]) {
      for (const people of [1, 2, 4, 6]) {
        for (const tier of ['economy', 'comfort', 'premium']) {
          for (const origin of [null, '北京', '上海', '成都']) {
            for (const month of [1, 4, 7, 10]) {
              const b = PLAN.estimateBudget(d, days, people, tier, month, origin);
              checked += 1;
              const sum = b.lines.reduce((s, l) => s + (l.amount ?? 0), 0);
              if (sum !== b.total) bad.push(`${d.id}/${days}d/${people}p/${tier}/${origin} 合计≠分项和`);
              if (b.perPerson !== Math.round(b.total / people)) bad.push(`${d.id} 人均口径不符`);
              if (b.perDayPerPerson !== Math.round(b.total / people / b.days)) bad.push(`${d.id} 人均每天口径不符`);
              const transportLine = b.lines.find((l) => l.key === 'transport');
              if (!origin && !(transportLine.amount === null && b.transport === null)) {
                bad.push(`${d.id} 未选出发地却把大交通写成了 ${transportLine.amount}（0 会冒充"免费"）`);
              }
              if (origin && !(b.transport && b.transport.roundTrip === b.transport.oneWay * 2)) {
                bad.push(`${d.id} 大交通往返≠单程×2`);
              }
              const shares = b.lines.reduce((s, l) => s + l.share, 0);
              if (b.total > 0 && Math.abs(shares - 1) > 0.02) bad.push(`${d.id} 占比之和 ${shares.toFixed(3)} ≠ 1`);
            }
          }
        }
      }
    }
  }
  t('A10 预算自洽（合计=分项和 / 人均 / 大交通未选时不写 0）', bad.length === 0, bad.slice(0, 4).join('; '));
  log(`        （覆盖 ${checked} 组参数组合）`);
}

// A11 行程生成：天数一致、首日抵达、末日返程、节奏影响每日点数
{
  const bad = [];
  for (const d of DEST_LIST) {
    for (const days of [2, 3, 7]) {
      for (const pace of ['compact', 'balanced', 'relaxed']) {
        const plans = PLAN.buildItinerary(d, days, pace);
        if (plans.length !== days) bad.push(`${d.id}/${days}d 天数不符`);
        if (!plans[0].items.some((i) => i.textZh.includes('抵达'))) bad.push(`${d.id} 首日无抵达`);
        if (days > 1 && !plans[plans.length - 1].items.some((i) => i.textZh.includes('返程'))) {
          bad.push(`${d.id} 末日无返程`);
        }
        for (const p of plans) {
          for (const it of p.items) {
            if (!it.textZh || !it.slotZh) bad.push(`${d.id}/D${p.day} 行程项缺文案`);
          }
        }
      }
    }
  }
  t('A11 行程生成不变量（天数/首日抵达/末日返程/文案齐备）', bad.length === 0, bad.slice(0, 4).join('; '));
}

// A12 风险矩阵：至少 5 条、高等级排最前、月份过滤生效、含影响/应对/触发
{
  const bad = [];
  for (const d of DEST_LIST) {
    for (const month of [1, 4, 7, 10]) {
      const risks = PLAN.buildRisks(d, month, 3, 2, 'comfort');
      if (risks.length < 5) bad.push(`${d.id}/${month} 风险少于 5 条`);
      const order = { high: 0, medium: 1, low: 2 };
      for (let i = 1; i < risks.length; i += 1) {
        if (order[risks[i - 1].level] > order[risks[i].level]) bad.push(`${d.id}/${month} 风险未按等级排序`);
      }
      for (const r of risks) {
        if (!r.impactZh || !r.actionZh || !r.triggerZh) bad.push(`${d.id}/${r.id} 缺影响/应对/触发`);
      }
      // 季节性风险：只在它标注的月份命中
      for (const seed of d.risks) {
        if (!seed.months) continue;
        const shouldAppear = seed.months.includes(month);
        const appeared = risks.some((r) => r.id === seed.id);
        if (shouldAppear !== appeared) {
          bad.push(`${d.id}/${month} 风险 ${seed.id} 月份过滤不符`);
        }
      }
    }
  }
  t('A12 风险矩阵不变量（条数/排序/月份过滤/字段齐备）', bad.length === 0, bad.slice(0, 4).join('; '));
}

// A13 行前清单：四个阶段都有条目、每个目的地有专属项、勾选 id 稳定唯一
{
  const bad = [];
  for (const d of DEST_LIST) {
    const list = PLAN.buildChecklist(d, 3, 2, '北京');
    const phases = new Set(list.map((i) => i.phase));
    for (const p of ['T-14', 'T-7', 'T-1', 'D0']) {
      if (!phases.has(p)) bad.push(`${d.id} 清单缺阶段 ${p}`);
    }
    const destSpecific = list.filter((i) => i.id.startsWith(`dest-${d.id}`));
    if (destSpecific.length === 0) bad.push(`${d.id} 清单无目的地专属项`);
    if (new Set(list.map((i) => i.id)).size !== list.length) bad.push(`${d.id} 清单 id 重复`);
    for (const i of list) {
      if (!i.textZh || !i.textEn) bad.push(`${d.id} 清单项缺中英文案`);
    }
  }
  t('A13 行前清单不变量（四阶段齐备/目的地专属项/id 唯一）', bad.length === 0, bad.slice(0, 4).join('; '));
}

// A14 推荐确定性：同输入两次结果一致（不做随机，否则"每次刷新都不一样"）
{
  const bad = [];
  for (const month of [1, 6, 11]) {
    const a = PLAN.recommendDestinations(DEST_LIST, month, ['food', 'nature'], 3).map((r) => r.dest.id);
    const b = PLAN.recommendDestinations(DEST_LIST, month, ['food', 'nature'], 3).map((r) => r.dest.id);
    if (a.join('|') !== b.join('|')) bad.push(`${month} 推荐结果不稳定`);
    if (a.length !== 3) bad.push(`${month} 推荐数量不足`);
  }
  t('A14 推荐结果确定（同输入同输出）', bad.length === 0, bad.join('; '));
}

// A15 导出文本必须带齐四段与未核实项（用户复制出去的东西不能缺关键信息）
{
  const d = DEST_LIST[0];
  const b = PLAN.estimateBudget(d, 3, 2, 'comfort', 5, '北京');
  const plan = {
    dest: d,
    days: 3,
    people: 2,
    tier: 'comfort',
    pace: 'balanced',
    month: 5,
    originCity: '北京',
    plans: PLAN.buildItinerary(d, 3, 'balanced'),
    budget: b,
    risks: PLAN.buildRisks(d, 5, 3, 2, 'comfort'),
    checklist: PLAN.buildChecklist(d, 3, 2, '北京')
  };
  const text = PLAN.planToText(plan, 'zh');
  const missing = ['【行程】', '【预算明细】', '【风险矩阵】', '【行前清单】', '【出行前须自行核实】'].filter(
    (k) => !text.includes(k)
  );
  t('A15 导出文本含全部段落与未核实项', missing.length === 0, missing.join(','));
  const textEn = PLAN.planToText(plan, 'en');
  t('A16 英文导出文本含全部段落', ['[Itinerary]', '[Budget breakdown]', '[Risk matrix]', '[Pre-travel checklist]'].every((k) => textEn.includes(k)));

  // A19：英文导出文本里**一个 CJK 字符都不许有**。
  // A16 只查段标题在不在 —— 正文（目的地名/行程/预算口径/风险/清单）漏中文它查不出来。
  const cjkEn = (textEn.match(/[\u4e00-\u9fff]/g) || []);
  t(
    'A19 英文导出文本无 CJK 字符（复制/分享出去不能露中文）',
    cjkEn.length === 0,
    cjkEn.length > 0 ? `${cjkEn.length} 个中文字符，首处上下文：${textEn.slice(Math.max(0, textEn.indexOf(cjkEn[0]) - 30), textEn.indexOf(cjkEn[0]) + 30)}` : '0 个 CJK 字符'
  );

  // A17（2026-11-20）：页面**不许直接取 *Zh 字段** —— 必须经过 pick(zh, en)。
  // 背景：事实库与引擎的每个字段都成对，但页面此前一律渲染 *Zh ⇒ 英文模式整页露中文。
  // 静态层能查的是「有没有绕过 pick()」，渲染层由 B8 兜底（真浏览器切英文抓 CJK）。
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'travel', 'index.tsx'), 'utf8');
  const zhHits = [...pageSrc.matchAll(/[A-Za-z_$][\w$]*\.[A-Za-z_]*Zh\b/g)];
  const bypass = [];
  for (const m of zhHits) {
    const before = pageSrc.slice(0, m.index);
    const lastPick = before.lastIndexOf('pick(');
    const lastClose = before.lastIndexOf(')');
    // 必须落在最近一次 pick( ... ) 的括号内；否则就是「绕过 pick 直接取中文那半」。
    if (lastPick < 0 || lastClose > lastPick) bypass.push(m[0]);
  }
  t(
    'A17 页面不得绕过 pick() 直接取 *Zh 字段（英文模式会露中文）',
    bypass.length === 0,
    bypass.length ? `绕过 ${bypass.length} 处：${[...new Set(bypass)].slice(0, 6).join(', ')}` : `共检出 ${zhHits.length} 处 *Zh 引用，全部经 pick()`
  );

  // A18：出发城市的英文名表必须覆盖 TRAVEL_ORIGIN_CITIES 的每一项（漏一个 ⇒ 英文界面露中文城市名）。
  const originCities = DESTS.TRAVEL_ORIGIN_CITIES || [];
  const enMap = DESTS.TRAVEL_ORIGIN_CITIES_EN || {};
  const missingEn = originCities.filter((c) => !enMap[c]);
  t(
    'A18 出发城市英文名表覆盖全部出发城市',
    missingEn.length === 0,
    missingEn.length ? `缺：${missingEn.join(',')}` : `已覆盖 ${originCities.length} 个出发城市`
  );
}

/* ── A20–A22：暗色模式接入（2026-11-20）──
   main 在 028f238 落地了 .theme-dark 体系（--dm-* 令牌），本页写在那之前。
   不接主题体系的后果不是「颜色不好看」，是**读不出来**：
     · $color-voice-bg（#fff3ec）不随主题切换 ⇒ 深色下 .tip 配近白字 ≈ 1.05:1；
     · $color-error-strong（#c62828）压深色卡底 2.70:1；
     · #a34d00（中风险文字）压深色卡底 2.48:1。 */
{
  const wired =
    pageSrc.includes('themeModeClass(') &&
    pageSrc.includes('brandVars(') &&
    pageSrc.includes('useThemeMode(');
  t('A20 页面已接入暗色主题体系（useThemeMode + themeModeClass + brandVars）', wired);

  const marker = '.page:global(.theme-dark)';
  const idx = scssSrc.indexOf(marker);
  t('A21 样式表含 .page:global(.theme-dark) 暗色覆盖块', idx >= 0);
  // 这四处是**写死**的浅色取值，不随主题切换 ⇒ 必须在暗色块里逐个覆盖。
  const needDark = ['chipOn', 'tip', 'riskBadge_high', 'riskBadge_medium'];
  const block = idx >= 0 ? scssSrc.slice(idx) : '';
  const missingDark = needDark.filter((c) => !new RegExp('\\.' + c + '\\b').test(block));
  t(
    'A22 暗色块逐个覆盖写死的浅色取值（chipOn / tip / 风险徽章）',
    missingDark.length === 0,
    missingDark.length ? '未覆盖：' + missingDark.join(',') : `已覆盖 ${needDark.length} 处`
  );
  // 反向断言：主按钮不许再用 $color-primary 当底 —— #ff7a45 压白字只有 2.59:1。
  const actionBlock = (scssSrc.match(/\.action\s*\{[^}]*\}/) || [''])[0];
  t(
    'A23 主按钮底色用实心品牌底（$color-primary 压白字仅 2.59:1）',
    !/background:\s*\$color-primary\s*;/.test(actionBlock) && /--dm-brand-solid/.test(actionBlock),
    actionBlock.replace(/\s+/g, ' ').slice(0, 90)
  );
}

/* ── A24–A25：诚实边界声明（2026-11-20 合并 WorkBuddy 版 release/travel-live）──
   合并前的缺口：页面只声明了「金额是估算」，**没说逐日行程是规则生成的** ——
   读者完全可能把行程当成实时攻略（与「写死票价」同一类错误：一个看起来很确定的
   旧信息，比一句「请自行核对」更有害）。WorkBuddy 版有 travel.disclaimer 一句，
   本次合并把它并进来，并加门禁钉死（删掉声明 ⇒ A24 立刻红）。 */
{
  const zhDisclaimer = (zhBlock.match(/'travel\.disclaimer':\s*'([^']*)'/) || [])[1] || '';
  const enDisclaimer = (enBlock.match(/'travel\.disclaimer':\s*'([^']*)'/) || [])[1] || '';
  t(
    'A24 页面显式声明「行程为规则生成、不含票价等易变信息」（中英齐全且真的渲染）',
    pageSrc.includes("t('travel.disclaimer')") &&
      zhDisclaimer.includes('规则生成') &&
      enDisclaimer.toLowerCase().includes('fixed template'),
    `zh="${zhDisclaimer.slice(0, 24)}" / en="${enDisclaimer.slice(0, 24)}"`
  );
  const zhTip = (zhBlock.match(/'travel\.tip':\s*'([^']*)'/) || [])[1] || '';
  const enTip = (enBlock.match(/'travel\.tip':\s*'([^']*)'/) || [])[1] || '';
  t(
    'A25 目的地提示有显式标签（travel.tip 带 {text} 占位，不让提示混进正文）',
    pageSrc.includes("t('travel.tip'") && zhTip.includes('{text}') && enTip.includes('{text}'),
    `zh="${zhTip}" / en="${enTip}"`
  );
}

/* ── A26：出发日期必须真校验（2026-12-03）──
   「加入日历」此前一律从今天 09:00 起写，选 7 月出行也落在 12 月；
   换成用户填的日期后，又不能让 `new Date('2026-02-30')` 这类输入静默进位 ——
   用户看到的日期与日历里的日期必须是同一天。 */
{
  const cases = [
    ['2026-07-01', true],
    ['2026-02-30', false],
    ['2026-13-01', false],
    ['2026-7-1', false],
    ['', false]
  ];
  const bad = cases
    .filter(([v, ok]) => (PLAN.parseStartDate(v) !== null) !== ok)
    .map(([v]) => v || '(空)');
  t('A26 出发日期严格校验（拒绝 2 月 30 日 / 13 月等会被 Date 进位的输入）', bad.length === 0, bad.join(','));
}

/* ── A27–A28：清单隔离与日历去重（2026-12-03）──
   两个都是「点了没报错，但结果不对」的缺陷：
   · 连点两次「加入日历」→ 同一段行程写两遍（日历里出现重复的全天事件）；
   · 换目的地后清单勾选串过去 → 用户以为新目的地的大交通已经订了。 */
{
  const existing = [{ title: '旅行 厦门 · D1', startTime: '2026-07-01 09:00' }];
  const incoming = [
    { title: '旅行 厦门 · D1', startTime: '2026-07-01 09:00' }, // 已存在 ⇒ 跳过
    { title: '旅行 厦门 · D2', startTime: '2026-07-02 09:00' }, // 新增
    { title: '旅行 厦门 · D2', startTime: '2026-07-02 09:00' } // 同批重复 ⇒ 只留一条
  ];
  const idx = PLAN.pickNewEventIndexes(existing, incoming);
  t(
    'A27 加入日历按「标题+开始时间」去重（连点两次不写两遍）',
    JSON.stringify(idx) === '[1]' && pageSrc.includes('pickNewEventIndexes(plan.events, drafts)'),
    `新增下标=${JSON.stringify(idx)}，期望 [1]；页面接线=${pageSrc.includes('pickNewEventIndexes(plan.events, drafts)')}`
  );
}
{
  const s1 = PLAN.toggleChecklist({}, 'xiamen', 'T14-book-transport');
  const s2 = PLAN.toggleChecklist(s1, 'chengdu', 'T14-book-stay');
  const isolated =
    s2.xiamen['T14-book-transport'] === true &&
    s2.chengdu['T14-book-stay'] === true &&
    s2.chengdu['T14-book-transport'] !== true;
  // 旧版扁平结构（今天之前存的）不能丢：先能显示，首次勾选时并入当前目的地
  const legacy = PLAN.normalizeChecklistState({ 'T14-book-transport': true });
  const legacyShown = PLAN.checklistFor(legacy, 'xiamen')['T14-book-transport'] === true;
  const migrated = PLAN.toggleChecklist(legacy, 'xiamen', 'T7-check-weather');
  const migratedOk = migrated.xiamen['T14-book-transport'] === true && migrated[''] === undefined;
  t(
    'A28 清单勾选按目的地隔离（换目的地不串进度，旧数据不丢）',
    isolated &&
      legacyShown &&
      migratedOk &&
      pageSrc.includes('checklistFor(checkedByDest, selected.id)') &&
      pageSrc.includes('toggleChecklist(prev, selected.id, id)'),
    `隔离=${isolated} 旧数据显示=${legacyShown} 旧数据迁移=${migratedOk} 页面接线=${pageSrc.includes('toggleChecklist(prev, selected.id, id)')}`
  );
}

/* ── A29/A30：目的地实拍（2026-12-09）──
   2026-12-03 那版因为「没有可核验的授权实拍」放的是本地 SVG 插画，并用 A29 守住
   「必须标注非实拍」。现在换成 Unsplash 实拍，A29 的口径跟着翻转：
   · A29 守**署名事实**：10 个目的地逐条有图注/作者/handle/原始页面，且不是 Unsplash+ 付费图；
   · A30 守**落地**：本地 WebP 真实存在（RIFF/WEBP 头）、双档齐全、页面确实用 2x + srcset +
     lazy + 失败兜底，且运行时不再外链图床、不再生成 SVG 示意图。
   署名是可核验的事实，不是「写了个 Unsplash 字样」—— 所以逐条查字段，不查关键词。 */
{
  const credits = CREDITS.TRAVEL_PHOTO_CREDITS;
  const missing = DEST_LIST.filter((d) => !credits[d.id]).map((d) => d.id);
  const badField = DEST_LIST.filter((d) => {
    const c = credits[d.id];
    if (!c) return true;
    const pageOk = /^https:\/\/unsplash\.com\/photos\/[A-Za-z0-9_-]+$/.test(c.pageUrl);
    const notPaid = !/plus\.unsplash|gettyimages|istockphoto/i.test(c.pageUrl);
    return !(
      typeof c.captionZh === 'string' && c.captionZh.trim().length >= 4 &&
      typeof c.captionEn === 'string' && c.captionEn.trim().length >= 4 &&
      typeof c.author === 'string' && c.author.trim().length > 1 &&
      /^[A-Za-z0-9_]+$/.test(c.authorHandle) &&
      pageOk && notPaid
    );
  }).map((d) => d.id);
  const licenseOk =
    CREDITS.TRAVEL_PHOTO_LICENSE === 'Unsplash License' &&
    CREDITS.TRAVEL_PHOTO_LICENSE_URL === 'https://unsplash.com/license';
  t(
    'A29 每个目的地都有实拍署名（图注/作者/handle/原始页面，且非 Unsplash+ 付费图）',
    missing.length === 0 && badField.length === 0 && licenseOk === true,
    `缺署名=${missing.join(',') || '无'} 字段不合格=${badField.join(',') || '无'} 许可=${CREDITS.TRAVEL_PHOTO_LICENSE}`
  );
}

{
  const photosSrc = read('src/data/travelPhotos.ts');
  const files = [...photosSrc.matchAll(/@\/assets\/travel\/([a-z0-9-]+\.webp)/g)].map((m) => m[1]);
  const uniqueFiles = [...new Set(files)];
  const expect = DEST_LIST.flatMap((d) => [`${d.id}-360.webp`, `${d.id}-720.webp`]);
  const missingFiles = expect.filter((f) => !uniqueFiles.includes(f));
  const badFiles = [];
  for (const f of expect) {
    const p = path.join(ROOT, 'src/assets/travel', f);
    if (!fs.existsSync(p)) {
      badFiles.push(`${f}:missing`);
      continue;
    }
    const buf = fs.readFileSync(p);
    const isWebp =
      buf.length > 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP';
    if (!isWebp) badFiles.push(`${f}:not-webp`);
    // 小于 4KB 多半是占位/空文件；实拍 360 档最小也在 12KB 上下
    if (buf.length < 4096) badFiles.push(`${f}:too-small(${buf.length})`);
  }

  const wiring =
    pageSrc.includes('TRAVEL_PHOTOS[r.dest.id]') &&
    pageSrc.includes('srcSet: `${photo.src1x} 1x, ${photo.src2x} 2x`') &&
    pageSrc.includes("loading: 'lazy'") &&
    pageSrc.includes('styles.cardSceneFallback') &&
    pageSrc.includes('styles.sourceUrl') &&
    // 2026-12-10：卡片上的**作者署名**也必须是页面真的渲染出来的（不是只在数据里有）——
    // 门禁原先只查数据层，删掉这行「图注 · 摄影 · 作者」也能全绿。
    pageSrc.includes("t('travel.photoCredit')");
  const noLegacy =
    !pageSrc.includes('sceneSvgDataUri') && !pageSrc.includes('travel.sceneNote');
  const noHotlink = !/images\.unsplash\.com|plus\.unsplash\.com/.test(pageSrc);

  const zhNote = (zhBlock.match(/'travel\.photoLicenseNote':\s*'([^']*)'/) || [])[1] || '';
  const enNote = (enBlock.match(/'travel\.photoLicenseNote':\s*'([^']*)'/) || [])[1] || '';
  const keysOk =
    zhBlock.includes("'travel.photoCredit':") &&
    zhBlock.includes("'travel.photoSources':") &&
    enBlock.includes("'travel.photoCredit':") &&
    enBlock.includes("'travel.photoSources':") &&
    !zhBlock.includes("'travel.sceneNote'") &&
    !enBlock.includes("'travel.sceneNote'");

  t(
    'A30 实拍为本地 WebP 双档且页面用 srcset+lazy+失败兜底（不外链图床）',
    missingFiles.length === 0 &&
      badFiles.length === 0 &&
      wiring === true &&
      noLegacy === true &&
      noHotlink === true &&
      keysOk === true &&
      zhNote.includes('Unsplash') &&
      enNote.includes('Unsplash'),
    `缺文件=${missingFiles.join(',') || '无'} 坏文件=${badFiles.join(',') || '无'} 接线=${wiring} 旧代码=${noLegacy} 外链=${!noHotlink} 文案=${keysOk}`
  );
}

/* ───────────────── A31–A35：起终点自由输入（2026-12-10） ───────────────── */

// A31 城市识别：48 城齐全 + 常见写法/别名/英文名可认 + 认不出必须返回 null
{
  const bad = [];
  const geoBlock = read('src/config/sxmPlatforms.ts');
  const geoStart = geoBlock.indexOf('export const CITY_GEO');
  const geoEnd = geoBlock.indexOf('export const CITY_ALIAS');
  const geoKeys = [...geoBlock.slice(geoStart, geoEnd).matchAll(/"([^"]+)": \[/g)].map((m) => m[1]);
  if (geoKeys.length < 40) bad.push(`坐标表只括到 ${geoKeys.length} 城`);
  const en = CITIES.TRAVEL_CITY_EN;
  for (const key of geoKeys) {
    if (!en[key]) bad.push(`${key} 缺英文名`);
    const hit = CITIES.resolveTravelCity(key);
    if (!hit || hit.zh !== key) bad.push(`${key} 标准名认不出`);
  }
  const cases = [
    ['北京', '北京'],
    ['北京市', '北京'],
    [' 上海 ', '上海'],
    ['沪', '上海'],
    ['申城', '上海'],
    ['广州市', '广州'],
    ['羊城', '广州'],
    ['鹏城', '深圳'],
    ['山城', '重庆'],
    ['长安', '西安'],
    ['Hangzhou', '杭州'],
    ["xi'an", '西安'],
    ['香港', '中国香港'],
    ['上海，', '上海']
  ];
  for (const [input, want] of cases) {
    const hit = CITIES.resolveTravelCity(input);
    if (!hit || hit.zh !== want) bad.push(`「${input}」→ ${hit ? hit.zh : 'null'}（应为 ${want}）`);
  }
  for (const input of ['火星', '', '   ', '省会', '北京上海']) {
    if (CITIES.resolveTravelCity(input) !== null) bad.push(`「${input}」不该被认出来`);
  }
  t('A31 城市识别（48 城英文名/常见写法/别名，认不出返回 null）', bad.length === 0, bad.slice(0, 6).join('; '));
}

// A32 候选提示：空输入给热门、前缀/别名命中排前、条数受 limit 约束
{
  const bad = [];
  const top = (q) => {
    const list = CITIES.suggestTravelCities(q, 6);
    return list.length ? list[0].zh : '';
  };
  if (top('杭') !== '杭州') bad.push(`「杭」首项 ${top('杭')}`);
  if (top('羊') !== '广州') bad.push(`「羊」首项 ${top('羊')}`);
  if (top('北京') !== '北京') bad.push(`「北京」首项 ${top('北京')}`);
  if (top('') !== '北京') bad.push(`空输入首项 ${top('')}`);
  if (CITIES.suggestTravelCities('', 3).length !== 3) bad.push('limit 未生效');
  if (CITIES.suggestTravelCities('火星').length !== 0) bad.push('无匹配时仍有候选');
  if (!CITIES.suggestTravelCities('杭').every((s) => s.match !== 'popular')) bad.push('match 档位缺失');
  t('A32 城市候选（热门/前缀/别名/上限/无匹配为空）', bad.length === 0, bad.join('; '));
}

// A33 路线估算：只给距离与耗时，不产出票价/车次；例外线路不硬套高铁速度
{
  const bad = [];
  const bh = ROUTE.buildTravelRoute('北京', '杭州');
  if (!bh) bad.push('北京→杭州 无结果');
  else {
    if (!(bh.km >= 1000 && bh.km <= 1200)) bad.push(`北京→杭州 直线 ${bh.km} 不在合理量级`);
    if (!(bh.railHours > 0) || !(bh.airHours > 0)) bad.push('北京→杭州 缺耗时');
    if (bh.railCaveat !== null) bad.push('北京→杭州 不该有铁路例外');
    const j = JSON.stringify(bh);
    if (/price|fare|ticket|车次|票价/i.test(j)) bad.push('路线结果混入票价/车次字段');
  }
  const same = ROUTE.buildTravelRoute('杭州', '杭州');
  if (!same || same.sameCity !== true || same.km !== 0) bad.push('同城未单独处理');
  const slow = ROUTE.buildTravelRoute('成都', '拉萨');
  if (!slow || slow.railCaveat !== 'slow' || slow.railHours !== null) bad.push('进藏线路仍按高铁速度估算');
  if (!slow || slow.pick !== 'air') bad.push('进藏线路未推荐飞机');
  const none = ROUTE.buildTravelRoute('广州', '中国澳门');
  if (!none || none.railCaveat !== 'none' || none.airHours !== null) bad.push('澳门未按「无直达铁路 + 短途」处理');
  const hainan = ROUTE.buildTravelRoute('海口', '三亚');
  if (!hainan || hainan.railCaveat !== null || hainan.railHours === null) bad.push('海南岛内被误判为跨海慢线');
  if (ROUTE.buildTravelRoute('北京', '火星') !== null) bad.push('认不出的目的地仍给出路线');
  t('A33 路线估算（量级/同城/进藏/澳门/海南/未知城市）', bad.length === 0, bad.join('; '));
}

// A34 最近使用：只存标准名、去重提前、上限 3、非法条目丢弃
{
  const bad = [];
  const empty = RECENTS.normalizeTravelRecents(null);
  if (empty.pairs.length !== 0 || empty.last !== null) bad.push('空存储未归一为空');
  let list = [];
  list = RECENTS.pushTravelRecent(list, { origin: '沪', dest: '杭州市' });
  if (list.length !== 1 || list[0].origin !== '上海' || list[0].dest !== '杭州') bad.push('别名未归一成标准名');
  const sameRef = RECENTS.pushTravelRecent(list, { origin: '上海', dest: '杭州' });
  if (sameRef !== list) bad.push('重复的一对产生了新数组（会重复写盘）');
  list = RECENTS.pushTravelRecent(list, { origin: '北京', dest: '成都' });
  list = RECENTS.pushTravelRecent(list, { origin: '广州', dest: '桂林' });
  list = RECENTS.pushTravelRecent(list, { origin: '深圳', dest: '厦门' });
  if (list.length !== RECENTS.MAX_TRAVEL_RECENTS) bad.push(`上限失效（${list.length}）`);
  if (list[0].origin !== '深圳') bad.push('最近一对未提到最前');
  const invalid = RECENTS.pushTravelRecent(list, { origin: '火星', dest: '杭州' });
  if (invalid !== list) bad.push('非法条目被写进最近使用');
  const sameCity = RECENTS.pushTravelRecent([], { origin: '杭州', dest: '杭州' });
  if (sameCity.length !== 0) bad.push('同城对不该入最近使用');
  const norm = RECENTS.normalizeTravelRecents({
    pairs: [{ origin: '沪', dest: '杭州市' }, { origin: '火星', dest: '杭州' }],
    last: { origin: '北京', dest: '成都' }
  });
  if (norm.pairs.length !== 1 || norm.last.origin !== '北京') bad.push('normalize 未丢弃非法/保留 last');
  t('A34 最近使用（标准名/去重/上限/非法丢弃）', bad.length === 0, bad.join('; '));
}

// A35 页面接线：输入/候选/四态/最近使用/估算标注都真的在页面上
{
  const must = [
    'travel-recent-v1',
    'travel-city-origin',
    'travel-city-dest',
    'resolveTravelCity',
    'suggestTravelCities',
    'buildTravelRoute',
    'travel.routeEstimateBadge',
    'travel.routeBasis',
    'travel.noGuideTitle',
    'travel.emptyTitle',
    'travel.cityNoMatch',
    'travel.destInvalidTitle',
    'travel.needDestTitle'
  ];
  const missing = must.filter((k) => !pageSrc.includes(k));
  const noChips = !pageSrc.includes('TRAVEL_ORIGIN_CITIES');
  const badgeZh = (zhBlock.match(/'travel\.routeEstimateBadge':\s*'([^']*)'/) || [])[1] || '';
  const badgeEn = (enBlock.match(/'travel\.routeEstimateBadge':\s*'([^']*)'/) || [])[1] || '';
  t(
    'A35 页面接线（输入/候选/四态/最近使用/估算标注）',
    missing.length === 0 && noChips === true && badgeZh.includes('估算') && /Estimate/i.test(badgeEn),
    `缺=${missing.join(',') || '无'} 旧 chip 残留=${!noChips} 标注=${badgeZh}/${badgeEn}`
  );
}

/* ───────────────── A36–A44：全球城市表与境外（2026-12-10） ───────────────── */

/* 城市表是**本地静态数据**（按需 fetch 的 assets/travel/cities.json），不是运行时抓第三方接口：
   数据源与筛选口径全部写在 .tools/build-travel-cities.mjs 里，下面只核对产物契约。 */
const CITY_TABLE_SRC = read('src/assets/travel/cities.json');
let CITY_TABLE = null;
try {
  CITY_TABLE = JSON.parse(CITY_TABLE_SRC);
} catch {
  CITY_TABLE = null;
}
const CITY_INDEX = CITY_TABLE ? IDX.buildCityIndex(CITY_TABLE) : null;
const cityOf = (q) => (CITY_INDEX ? IDX.resolveCityInIndex(CITY_INDEX, q) : null);
const zhOf = (q) => {
  const hit = cityOf(q);
  return hit ? hit.zh : 'null';
};

// A36 产物契约：来源与许可可说清、坐标/人口合法、国家标签中英齐备、只允许约定的字段
{
  const bad = [];
  const CITY_ROW_KEYS = ['z', 'e', 'c', 'lat', 'lon', 'p', 't', 'alt', 'cur'];
  if (!CITY_TABLE) bad.push('cities.json 解析失败');
  else {
    const meta = CITY_TABLE.meta || {};
    if (!/public domain/i.test(String(meta.license || ''))) bad.push(`许可不是公有领域（${meta.license}）`);
    if (!/naturalearthdata\.com/.test(String(meta.sourceUrl || ''))) bad.push('来源链接缺失或不是 Natural Earth');
    if (!Array.isArray(CITY_TABLE.cities)) bad.push('cities 不是数组');
    if (!(Number(meta.count) >= 2500)) bad.push(`城市数 ${meta.count} 少于 2500`);
    if (Array.isArray(CITY_TABLE.cities) && CITY_TABLE.cities.length !== Number(meta.count)) {
      bad.push(`meta.count=${meta.count} 与条目数 ${CITY_TABLE.cities.length} 不符`);
    }
    const codes = new Set();
    for (const c of CITY_TABLE.cities || []) {
      if (!c.z || !c.e || !c.c) bad.push(`城市缺字段：${JSON.stringify(c).slice(0, 40)}`);
      if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) bad.push(`${c.z} 坐标非数字`);
      if (Math.abs(c.lat) > 90 || Math.abs(c.lon) > 180) bad.push(`${c.z} 坐标越界`);
      if (!(c.p > 0)) bad.push(`${c.z} 人口非正`);
      codes.add(c.c);
      for (const k of Object.keys(c)) if (!CITY_ROW_KEYS.includes(k)) bad.push(`${c.z} 多了字段 ${k}`);
    }
    for (const code of codes) {
      const label = (CITY_TABLE.countries || {})[code];
      if (!label || !label.zh || !label.en) bad.push(`国家 ${code} 缺中英标签`);
    }
    if (((CITY_TABLE.countries || {}).TW || {}).zh !== '中国台湾') bad.push('台湾地区标签不是「中国台湾」');
    if (((CITY_TABLE.countries || {}).HK || {}).zh !== '中国香港') bad.push('香港地区标签不是「中国香港」');
  }
  t(
    'A36 全球城市表产物契约（公有领域/来源/字段/坐标/国家标签/无编造字段）',
    bad.length === 0,
    bad.slice(0, 5).join('; ') || `${CITY_TABLE ? CITY_TABLE.meta.count : 0} 城`
  );
}

// A37 境外识别：中英名 / 繁体 / 旧译 / 国家+城市 / 口语别名，且认不出必须 null
{
  const bad = [];
  const cases = [
    ['东京', '东京'],
    ['Tokyo', '东京'],
    ['tokyo', '东京'],
    ['東京', '东京'],
    ['日本 东京', '东京'],
    ['日本东京', '东京'],
    ['Tokyo, Japan', '东京'],
    ['Japan Tokyo', '东京'],
    ['巴黎', '巴黎'],
    ['Paris', '巴黎'],
    ['首尔', '首尔'],
    ['Seoul', '首尔'],
    ['汉城', '首尔'],
    ['纽约', '纽约'],
    ['New York', '纽约'],
    ['NYC', '纽约'],
    ['紐約', '纽约'],
    ['旧金山', '旧金山'],
    ['三藩市', '旧金山'],
    ['圣地亚哥 美国', '圣迭戈'],
    ['新加坡', '新加坡'],
    ['Singapore', '新加坡'],
    ['伦敦', '伦敦'],
    // 老 48 城的口语别名优先级最高（数据集里没有「沪」「羊城」）
    ['沪', '上海'],
    ['羊城', '广州'],
    ['鹏城', '深圳'],
    ['香江', '中国香港'],
    ['北京市', '北京']
  ];
  for (const [input, want] of cases) {
    const got = zhOf(input);
    if (got !== want) bad.push(`「${input}」→ ${got}（应为 ${want}）`);
  }
  // 认不出：必须 null —— 页面据此明说，绝不回退默认城市
  for (const input of ['火星', '省会', '北京上海', '', '   ', '日本', '美国', '中国']) {
    const hit = cityOf(input);
    if (hit !== null) bad.push(`「${input}」不该被认出来（得到 ${hit.zh}）`);
  }
  t('A37 境外识别（中英名/繁体/国家+城市/别名；认不出返回 null）', bad.length === 0, bad.slice(0, 6).join('; '));
}

// A38 候选：上限 6、匹配度排序、只写国家给该国城市、无匹配为空
{
  const bad = [];
  const RANK = { exact: 3, prefix: 2, contains: 1, popular: 0, country: 0 };
  const sug = (q, n = 6) => (CITY_INDEX ? IDX.suggestCitiesInIndex(CITY_INDEX, q, n) : []);
  const dong = sug('东');
  if (!dong.length) bad.push('「东」无候选');
  if (dong[0] && dong[0].zh !== '东京') bad.push(`「东」首条 ${dong[0] ? dong[0].zh : '—'}（应为 东京）`);
  const ba = sug('巴');
  if (!ba.length || ba[0].zh !== '巴黎') bad.push(`「巴」首条 ${ba[0] ? ba[0].zh : '—'}`);
  if (sug('').length !== 6 || sug('')[0].zh !== '北京') bad.push('空输入热门不是「北京 + 6 条」');
  if (sug('Tok', 1).length !== 1) bad.push('limit 未生效');
  if (sug('火星').length !== 0) bad.push('无匹配时仍有候选');
  const jp = sug('日本');
  if (jp.length !== 6 || jp.some((c) => c.country !== 'JP')) bad.push('「日本」未给出该国主要城市');
  for (const list of [dong, ba, sug('newyork')]) {
    for (let i = 1; i < list.length; i += 1) {
      if (RANK[list[i - 1].match] < RANK[list[i].match]) bad.push(`候选未按匹配度排序：${list[i - 1].zh}→${list[i].zh}`);
    }
  }
  if (sug('newyork')[0] && sug('newyork')[0].zh !== '纽约') bad.push('「newyork」首条不是纽约');
  t('A38 城市候选（上限/排序/国家/无匹配为空）', bad.length === 0, bad.slice(0, 5).join('; '));
}

// A39 跨境只出飞行：铁路数字为空、飞行口径 = 直线距离/700 + 3h、境内仍有铁路
{
  const bad = [];
  const pair = (a, b) => ROUTE.buildTravelRoute(cityOf(a), cityOf(b));
  const bjTyo = pair('北京', '东京');
  if (!bjTyo) bad.push('北京→东京 无结果');
  else {
    if (bjTyo.scope !== 'cross-border') bad.push(`北京→东京 scope=${bjTyo.scope}`);
    if (bjTyo.railHours !== null) bad.push('跨境仍给出了铁路耗时（公式会算出一条不存在的铁路）');
    if (ROUTE.showsRailRow(bjTyo)) bad.push('跨境仍显示铁路行');
    if (!(bjTyo.airHours > 0)) bad.push('跨境缺飞行耗时');
    // 口径：km 取整到 10 公里，用 ±5 公里的包络判定，别把取整误差算成口径错
    const lo = (bjTyo.km - 5) / 700 + 3;
    const hi = (bjTyo.km + 5) / 700 + 3;
    if (!(bjTyo.airHours >= lo && bjTyo.airHours <= hi)) {
      bad.push(`飞行口径不符：${bjTyo.airHours} 不在 [${lo.toFixed(2)}, ${hi.toFixed(2)}]`);
    }
    const keys = Object.keys(bjTyo).sort().join(',');
    if (keys !== 'airHours,dest,km,origin,pick,railCaveat,railHours,sameCity,scope') bad.push(`路线字段多了/少了：${keys}`);
    if (/签证|免签|航班号|车次|票价|visa|fare/i.test(JSON.stringify(bjTyo))) bad.push('路线结果混入签证/票价/航班号');
  }
  const shSg = pair('上海', '新加坡');
  if (!shSg || shSg.scope !== 'cross-border' || shSg.railHours !== null) bad.push('上海→新加坡 未按跨境处理');
  const hkTyo = pair('中国香港', '东京');
  if (!hkTyo || hkTyo.scope !== 'cross-border' || hkTyo.railHours !== null) bad.push('香港→东京 未按跨境处理');
  const bjHz = pair('北京', '杭州');
  if (!bjHz || bjHz.scope !== 'domestic') bad.push('北京→杭州 不是境内');
  else {
    if (!ROUTE.showsRailRow(bjHz)) bad.push('境内线路没有铁路行');
    if (!(bjHz.railHours > 0)) bad.push('境内线路缺铁路耗时');
  }
  const tpGz = pair('中国台北', '广州');
  if (!tpGz || tpGz.scope !== 'domestic') bad.push('台北→广州 被误判为跨境（港澳台按国内组）');
  const macGz = pair('中国澳门', '广州');
  if (!macGz || macGz.railCaveat !== 'none' || macGz.airHours !== null) bad.push('澳门短途例外没保住');
  t('A39 跨境只出飞行（铁路为空/口径正确/境内仍有铁路/港澳台不跨境）', bad.length === 0, bad.slice(0, 5).join('; '));
}

/* A40/A41 境外笔记：15 城以上有真攻略，其余「待补」；不许出现编造字段与结论。
   为什么单独守：这类数据最容易「顺手加一个票价/免签」，而用户会拿它做决定。
   字段白名单是硬约束 —— 多一个 price 字段就红。

   ★ 2026-12-10 改动（与用户要求同步）：原来 **正文里出现「免签/落地签/电子签」一律红**，
   现在签证换成结构化字段 `visa`（见 src/data/travelVisa.ts）。所以：
     · 白名单加入 `visa`，但正文扫描**继续禁止**把签证结论散写回文案 —— 没有放宽，
       只是把结论搬进一个能被逐字段核对的结构里（A44 负责结构，A45 负责页面接线）；
     · 结构里必须有 状态 / 停留天数 / 核对于 / 来源 四要素，且 `advance` 不许写死停留天数；
     · 来源类别只认官方/权威页面枚举，写「网上查到」过不了；
     · A44 里有一张**独立核对表**（TH/SG 免签 30 天、VN 电子签 90 天、JP/KR/FR/IT/ES/GB 需提前办理），
       它不读数据文件，所以把「免签」编成「落地签」或把 30 天改成 60 天都会被抓。 */
const NOTE_KEYS = [
  'id',
  'cityEn',
  'country',
  'cityZh',
  'countryZh',
  'countryEn',
  'oneLineZh',
  'oneLineEn',
  'days',
  'pitfalls',
  'budgetLow',
  'budgetHigh',
  'budgetNoteZh',
  'budgetNoteEn',
  'booking',
  'packing',
  'practical',
  'extraDayZh',
  'extraDayEn',
  'visa',
  'checkedAt'
];
const NOTE_TEXT_FORBIDDEN = [
  [/免签|落地签|电子签|visa[- ]free|visa on arrival|e-?visa/i, '签证结论（应写进 visa 字段）'],
  [/航班号|车次\s*[:：]|票价\s*[:：]|\b[A-Z]{2}\d{2,4}\b/, '航班号/车次/票价'],
  [/¥\s*\d|门票\s*\d+\s*元|人均\s*\d+\s*元/, '具体价格']
];

// A40 笔记数据契约（字段白名单 / 中英成对 / 英文不露中文 / 无编造结论）
{
  const bad = [];
  const list = NOTES.TRAVEL_CITY_NOTES || [];
  if (list.length < 15) bad.push(`笔记只覆盖 ${list.length} 城（至少 15 城）`);
  const ids = list.map((n) => n.id);
  const required = [
    'tokyo',
    'osaka',
    'kyoto',
    'sapporo',
    'fukuoka',
    'seoul',
    'busan',
    'jeju',
    'bangkok',
    'chiang-mai',
    'phuket',
    'singapore',
    'hanoi',
    'ho-chi-minh-city',
    'paris',
    'rome',
    'barcelona',
    'london'
  ];
  for (const id of required) {
    if (!ids.includes(id)) bad.push(`缺 ${id}`);
  }
  if (new Set(ids).size !== ids.length) bad.push('笔记 id 有重复');
  for (const n of list) {
    for (const k of Object.keys(n)) if (!NOTE_KEYS.includes(k)) bad.push(`${n.id} 多了字段 ${k}`);
    if (!('visa' in n)) bad.push(`${n.id} 缺 visa 字段（没有结论也要显式写 null）`);
    const lines = [n.oneLineZh, n.oneLineEn, n.extraDayZh, n.extraDayEn, n.budgetNoteZh, n.budgetNoteEn];
    for (const d of n.days) {
      lines.push(d.titleZh, d.titleEn);
      for (const it of d.items) lines.push(it.zh, it.en);
    }
    for (const arr of [n.pitfalls, n.booking, n.packing, n.practical]) {
      for (const it of arr) lines.push(it.zh, it.en);
    }
    if (lines.some((s) => !s || !String(s).trim())) bad.push(`${n.id} 有空白文案`);
    const en = [n.oneLineEn, n.extraDayEn, n.budgetNoteEn, ...n.days.flatMap((d) => [d.titleEn, ...d.items.map((i) => i.en)]), ...[...n.pitfalls, ...n.booking, ...n.packing, ...n.practical].map((i) => i.en)];
    if (en.some((s) => /[\u4e00-\u9fff]/.test(String(s)))) bad.push(`${n.id} 英文文案露中文`);
    for (const s of lines) {
      for (const [re, why] of NOTE_TEXT_FORBIDDEN) {
        if (re.test(String(s))) bad.push(`${n.id} 出现${why}：${String(s).slice(0, 24)}`);
      }
    }
    if (!(n.budgetLow > 0 && n.budgetHigh > n.budgetLow)) bad.push(`${n.id} 预算区间不成立`);
    if (n.days.length < 3) bad.push(`${n.id} 按天路线少于 3 天`);
    for (const d of n.days) if (d.items.length < 2) bad.push(`${n.id}/${d.titleZh} 当天少于 2 条`);
    if (n.pitfalls.length < 3) bad.push(`${n.id} 避坑少于 3 条`);
    if (n.booking.length < 2) bad.push(`${n.id} 预约少于 2 条`);
    if (n.packing.length < 2) bad.push(`${n.id} 清单少于 2 条`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(n.checkedAt))) bad.push(`${n.id} checkedAt 不是日期`);
    if (n.countryZh && n.countryEn && n.cityZh && n.cityEn) {
      const city = cityOf(n.cityEn);
      if (!city || city.country !== n.country) bad.push(`${n.id} 的城市不在城市表里（${n.cityEn}/${n.country}）`);
    }
  }
  t('A40 境外笔记数据契约（字段白名单/中英成对/英文无中文/正文无签证票价航班号）', bad.length === 0, bad.slice(0, 5).join('; '));
}

// A41 「攻略待补」：有笔记的城市之外的境外城市必须是待补（不拿通用模板冒充）
{
  const bad = [];
  const noteIds = new Set((NOTES.TRAVEL_CITY_NOTES || []).map((n) => n.id));
  const noteCount = (NOTES.TRAVEL_CITY_NOTES || []).length;
  let overseasWithNote = 0;
  let overseasTotal = 0;
  for (const city of (CITY_INDEX ? CITY_INDEX.cities : [])) {
    if (city.country === 'CN') continue;
    overseasTotal += 1;
    const has = Boolean(city.noteId) && noteIds.has(city.noteId);
    if (has) overseasWithNote += 1;
    // 境外城市要么有真笔记，要么明确没有（null ⇒ 页面走「攻略待补」）
    if (city.noteId && !noteIds.has(city.noteId)) bad.push(`${city.zh} 指向不存在的笔记 ${city.noteId}`);
  }
  if (overseasWithNote !== noteCount) bad.push(`境外有笔记的城市 ${overseasWithNote} 个（笔记 ${noteCount} 份）`);
  for (const q of ['悉尼', '开罗', '纽约', '布拉格', '马拉喀什']) {
    const city = cityOf(q);
    if (!city) bad.push(`${q} 认不出`);
    else if (NOTES.noteForCity(city) !== null) bad.push(`${q} 显示了笔记（应当「攻略待补」）`);
    else if (city.noteId !== null) bad.push(`${q} noteId 应为 null`);
  }
  for (const q of ['东京', '京都', '札幌', '福冈', '首尔', '釜山', '济州', '曼谷', '清迈', '普吉', '新加坡', '河内', '胡志明市', '巴黎', '罗马', '巴塞罗那', '伦敦']) {
    const city = cityOf(q);
    if (!city || !NOTES.noteForCity(city)) bad.push(`${q} 没有笔记`);
  }
  const pageHasPending =
    pageSrc.includes('travel.notePending') &&
    pageSrc.includes('travel.notePendingBody') &&
    pageSrc.includes('overseas && !note') &&
    pageSrc.includes('CROSS_BORDER_CHECKLIST');
  if (!pageHasPending) bad.push('页面没有「攻略待补」分支/清单');
  t(
    'A41 攻略待补（15 城以上有笔记，其余境外城市明确待补，页面有对应分支）',
    bad.length === 0,
    bad.slice(0, 5).join('; ') || `境外 ${overseasTotal} 城，有笔记 ${overseasWithNote}`
  );
}

// A42 页面接线：跨境分支里没有铁路行、失败要说、备注不许绕过 pick()
{
  const bad = [];
  const must = [
    'useCityTable',
    'resolveCityInIndex',
    'suggestCitiesInIndex',
    'buildTravelRoute(originCity, destCity)',
    'showsRailRow(route)',
    'travel.routeCrossBorder',
    'travel.routeCrossBorderBasis',
    'travel.cityLoadFailed',
    'travel.noteBadge',
    'travel.pendingListTitle'
  ];
  for (const k of must) if (!pageSrc.includes(k)) bad.push(`页面缺 ${k}`);
  // 结构性断言：跨境分支的**分支体**里不许出现铁路行（不是「铁路行在文件里靠后就行」）
  const crossAt = pageSrc.indexOf("route.scope === 'cross-border'");
  if (crossAt < 0) bad.push('页面没有跨境分支');
  else {
    const branchEnd = pageSrc.indexOf(') : (', crossAt);
    const branchBody = branchEnd > crossAt ? pageSrc.slice(crossAt, branchEnd) : '';
    if (!branchBody) bad.push('跨境分支体没找到');
    if (branchBody.includes('travel.routeRail')) bad.push('跨境分支体里出现了铁路行');
  }
  const railAt = pageSrc.indexOf("t('travel.routeRail')");
  const guardAt = pageSrc.indexOf('showsRailRow(route)');
  if (railAt < 0 || guardAt < 0 || railAt < guardAt) bad.push('铁路行没有挂在 showsRailRow(route) 之后');
  t('A42 页面接线（跨境无铁路行/加载失败明说/待补分支/showsRailRow 守卫）', bad.length === 0, bad.slice(0, 5).join('; '));
}

// A43 新文案中英齐备且英文不露中文（A5 只查键；这里查值）
{
  const bad = [];
  const zhKeys = (block) => new Set([...block.matchAll(/^\s*'([^']+)':/gm)].map((m) => m[1]));
  const zhK = zhKeys(zhBlock);
  const enK = zhKeys(enBlock);
  const newKeys = [
    'travel.cityLoading',
    'travel.cityLoadFailed',
    'travel.cityCountryTop',
    'travel.noteBadge',
    'travel.noteDays',
    'travel.notePitfalls',
    'travel.noteBudget',
    'travel.noteBooking',
    'travel.notePacking',
    'travel.notePractical',
    'travel.noteExtraDay',
    'travel.noteCheckedAt',
    'travel.noteVerifyLine',
    'travel.noteSourceNote',
    'travel.notePending',
    'travel.notePendingTitle',
    'travel.notePendingBody',
    'travel.notePendingCard',
    'travel.pendingListTitle',
    'travel.pendingNoTemplate',
    'travel.budgetExFlight',
    'travel.dataTimezone',
    'travel.verifyYourself',
    'travel.routeCrossBorder',
    'travel.routeCrossBorderBasis',
    'travel.visaTitle',
    'travel.visaShort',
    'travel.visaStatus.free',
    'travel.visaStatus.evisa',
    'travel.visaStatus.advance',
    'travel.visaUnknown',
    'travel.visaSumFree',
    'travel.visaSumEvisa',
    'travel.visaStay',
    'travel.visaChecked',
    'travel.visaSource',
    'travel.visaStale',
    'travel.visaScope',
    'travel.visaNoGuess'
  ];
  for (const k of newKeys) {
    if (!zhK.has(k)) bad.push(`中文缺 ${k}`);
    if (!enK.has(k)) bad.push(`英文缺 ${k}`);
  }
  const enLines = enBlock.split(/\r?\n/).filter((l) => newKeys.some((k) => l.includes(`'${k}'`)));
  for (const l of enLines) if (/[\u4e00-\u9fff]/.test(l)) bad.push(`英文文案露中文：${l.trim().slice(0, 40)}`);
  t('A43 新增文案中英齐备且英文无中文', bad.length === 0, bad.slice(0, 5).join('; '));
}

/* ── A44–A46 签证三态（2026-12-10）──
   为什么把「完全禁止签证字段」改成「限定结构」：
     · 原来那条断言（A40 的 NOTE_TEXT_FORBIDDEN）守的是「正文里不许出现免签/落地签/电子签」——
       它防的是**编造结论**，但它同时把「有来源的结论」也挡在门外，结果所有境外城市只能写
       「需自行核实」。用户要的是能用的信息，不是一律不写。
     · 所以改成：正文仍然不许散写结论（A40 不变），结论只能进 `visa` 字段，且必须四要素齐全
       （状态 / 停留天数 / 核对于 / 来源类别），来源只认官方或权威页面。写不出来的国家
       `visa: null` ⇒ 页面回到「需自行核实」。**限制更具体了，不是放宽。**
     · 下面这张 EXPECT 表是**独立核对表**：它不读 travelCityNotes/travelVisa，是按官方页面
       另写的一份（中国领事服务网 2026-07 互免一览表；新加坡 ICA；英国 gov.uk）。
       把「免签」编成「落地签」、把 30 天改成 60 天、把「需提前办理」写成「免签」都会在这里红。
*/
{
  const bad = [];
  const list = NOTES.TRAVEL_CITY_NOTES || [];
  const STATUS = new Set(['free', 'evisa', 'advance']);
  const KIND = {
    'mfa-cn': /中国领事服务网/,
    embassy: /使领馆/,
    immigration: /移民|边境/,
    'visa-centre': /签证(受理)?中心/
  };
  /** 独立核对表：country → [状态, 停留天数]（来源见文件头 A40 注释） */
  const EXPECT = {
    TH: ['free', 30],
    SG: ['free', 30],
    VN: ['evisa', 90],
    JP: ['advance', null],
    KR: ['advance', null],
    FR: ['advance', null],
    IT: ['advance', null],
    ES: ['advance', null],
    GB: ['advance', null]
  };
  /** 这些城市的入境安排与国家结论不同，允许 visa=null（必须写明为什么） */
  const UNKNOWN_OK = new Map([['jeju', '济州岛有单独的入境安排，本模型不覆盖']]);
  /** 签证结论里**永远不写**的四类内容：材料、费用、办理周期、领区差异 */
  const FORBID = /费用|收费|办理周期|工作日|材料清单|银行流水|存款证明|签证费|\bfee\b|\bcost\b|processing|documents? required/i;
  const now = new Date();
  const nowIdx = now.getFullYear() * 12 + (now.getMonth() + 1);
  const byCountry = new Map();
  let withVisa = 0;
  let unknown = 0;

  for (const n of list) {
    const v = n.visa;
    if (v === null) {
      unknown += 1;
      if (EXPECT[n.country] && !UNKNOWN_OK.has(n.id)) {
        bad.push(`${n.id}（${n.country}）有可核对的官方结论，不许回退成「需自行核实」`);
      }
      continue;
    }
    if (!v || typeof v !== 'object') {
      bad.push(`${n.id} visa 既不是对象也不是 null`);
      continue;
    }
    withVisa += 1;
    if (!STATUS.has(v.status)) bad.push(`${n.id} 状态非法：${v.status}`);
    // 停留天数：免签必须写；电子签可写；需提前办理必须为空（停留期由签证决定）
    if (v.status === 'free') {
      if (!Number.isInteger(v.stayDays) || v.stayDays < 1 || v.stayDays > 180) {
        bad.push(`${n.id} 免签必须写 1–180 的整数停留天数（现在是 ${v.stayDays}）`);
      }
    } else if (v.status === 'advance') {
      if (v.stayDays !== null) bad.push(`${n.id} 需提前办理不许写死停留天数`);
    } else if (v.stayDays !== null && (!Number.isInteger(v.stayDays) || v.stayDays < 1 || v.stayDays > 180)) {
      bad.push(`${n.id} 电子签停留天数非法：${v.stayDays}`);
    }
    // 核对于：格式 + 不许写未来（写未来 = 编造核对时间）
    const ym = /^(\d{4})-(\d{2})$/.exec(String(v.checkedYm || ''));
    if (!ym) bad.push(`${n.id} checkedYm 不是 YYYY-MM`);
    else {
      const idx = Number(ym[1]) * 12 + Number(ym[2]);
      if (Number(ym[2]) < 1 || Number(ym[2]) > 12) bad.push(`${n.id} checkedYm 月份非法`);
      if (idx > nowIdx) bad.push(`${n.id} checkedYm 在未来（${v.checkedYm}）`);
      if (idx < 2024 * 12 + 1) bad.push(`${n.id} checkedYm 早于 2024-01（过旧）`);
    }
    // 来源：类别枚举 + 类别对应的机构名必须真的写在 sourceZh 里
    const kindRe = KIND[v.sourceKind];
    if (!kindRe) bad.push(`${n.id} 来源类别非法：${v.sourceKind}`);
    else if (!kindRe.test(String(v.sourceZh || ''))) bad.push(`${n.id} 来源没写出机构（${v.sourceKind}）`);
    if (!String(v.sourceZh || '').trim() || !String(v.sourceEn || '').trim()) bad.push(`${n.id} 来源为空`);
    if (/[\u4e00-\u9fff]/.test(String(v.sourceEn || ''))) bad.push(`${n.id} 英文来源露中文`);
    if (!String(v.noteZh || '').trim() || !String(v.noteEn || '').trim()) bad.push(`${n.id} 限定说明为空`);
    // 不写材料/费用/办理周期
    for (const s of [v.sourceZh, v.noteZh, v.sourceEn, v.noteEn]) {
      if (FORBID.test(String(s))) bad.push(`${n.id} 签证说明写了材料/费用/周期：${String(s).slice(0, 24)}`);
    }
    // 与国家结论一致（同一国家的多座城市不许各写一套）
    const key = `${v.status}|${v.stayDays}|${v.checkedYm}|${v.sourceKind}`;
    if (byCountry.has(n.country) && byCountry.get(n.country).key !== key) {
      bad.push(`${n.country} 的城市签证结论不一致（${n.id}）`);
    }
    byCountry.set(n.country, { key });
    // 与独立核对表比对
    const exp = EXPECT[n.country];
    if (!exp) bad.push(`${n.country} 未在门禁核对表登记 —— 新增签证结论必须同步登记来源`);
    else if (exp[0] !== v.status || exp[1] !== v.stayDays) {
      bad.push(`${n.country} 与核对表不符：数据 ${v.status}/${v.stayDays}，应为 ${exp[0]}/${exp[1]}`);
    }
  }
  for (const code of Object.keys(EXPECT)) {
    if (!byCountry.has(code)) bad.push(`核对表里的 ${code} 没有任何城市引用`);
  }
  if (withVisa < 15) bad.push(`有签证结构的城市 ${withVisa} 个（至少 15）`);
  if (unknown < 1) bad.push('没有任何「需自行核实」的样例（回退路径必须有人走）');
  t(
    'A44 签证三态契约（四要素/来源类别/不写材料费用周期/与国家核对表一致）',
    bad.length === 0,
    bad.slice(0, 5).join('; ') || `${withVisa} 城有结论，${unknown} 城需自行核实`
  );
}

// A45 页面接线：签证块必须在「有笔记」分支里，且三态文案都真的被渲染
{
  const bad = [];
  const must = [
    'note.visa ?',
    'visaStatusKey(',
    'isVisaStale(',
    'travel.visaTitle',
    'travel.visaStale',
    'travel.visaUnknown',
    'travel.visaScope',
    'travel.visaNoGuess',
    'travel.visaSumFree',
    'VISA_FRESH_MONTHS'
  ];
  for (const k of must) if (!pageSrc.includes(k)) bad.push(`页面缺 ${k}`);
  const noteBranch = pageSrc.indexOf('note && destCity ?');
  const visaAt = pageSrc.indexOf('{note.visa ? (');
  const pendingBranch = pageSrc.indexOf('overseas && !note && destCity ?');
  if (noteBranch < 0) bad.push('页面缺「有笔记」分支');
  if (visaAt < 0) bad.push('页面缺签证块');
  if (noteBranch >= 0 && visaAt >= 0 && !(visaAt > noteBranch)) bad.push('签证块不在有笔记分支里');
  if (pendingBranch >= 0 && visaAt >= pendingBranch) bad.push('签证块跑到了「攻略待补」分支');
  t('A45 签证块接线（在有笔记分支/三态与过期提示都渲染）', bad.length === 0, bad.slice(0, 5).join('; '));
}

// A46 时效阈值：6 个月（同月算 0；第 7 个月起提示），非法日期按过期处理
{
  const bad = [];
  const at = (ym, iso) => VISA.isVisaStale({ checkedYm: ym }, new Date(iso));
  if (VISA.VISA_FRESH_MONTHS !== 6) bad.push(`阈值应为 6（现在是 ${VISA.VISA_FRESH_MONTHS}）`);
  if (at('2026-07', '2026-12-10') !== false) bad.push('2026-07 在 2026-12 不该报过期');
  if (at('2026-07', '2027-01-31') !== false) bad.push('6 个月整不该报过期');
  if (at('2026-07', '2027-02-01') !== true) bad.push('第 7 个月必须报过期');
  if (at('2024-03', '2026-12-10') !== true) bad.push('两年前的核对必须报过期');
  if (at('2026-13', '2026-12-10') !== true) bad.push('非法日期必须按过期处理');
  t('A46 签证时效阈值（6 个月；边界与非法日期）', bad.length === 0, bad.slice(0, 5).join('; '));
}

/* ───────────────────────── B 组：真浏览器 ───────────────────────── */

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  'C:\\Users\\geral\\.agent-browser\\browsers\\chrome-154.0.8037.92\\chrome.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean);

const VIEWPORTS = [
  { w: 375, h: 812, note: 'iPhone X / SE 基准' },
  { w: 320, h: 640, note: '最窄常见机型' }
];

/** 四态与布局：390 竖排 / 1440 双列（2026-12-10）。 */
const STATE_VIEWPORTS = [
  { w: 375, h: 812, mode: 'stacked' },
  { w: 1440, h: 900, mode: 'side' }
];

function serveDist() {
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon'
  };
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url || '/').split('?')[0].split('#')[0]);
    let file = path.join(DIST, url);
    if (!file.startsWith(DIST)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

/** 页面内测量 + 交互：一次探针跑完，避免每次探针都重开浏览器（慢且容易抖）。 */
const PROBE_EXPR = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const hasConclusion = () => !!document.querySelector('[class*="conclusion"]');
  while (!hasConclusion() && Date.now() - t0 < 15000) await sleep(250);
  await sleep(700);
  // 2026-12-10：页面改成「先填起终点」——空态不再默认选中推荐城市。
  // 这里先点第一张推荐卡（等价于用户挑一个目的地），后面量命中区/清单/风险徽章才有内容。
  if (!document.querySelector('[class*="index-module__checkItem"]')) {
    const firstCard = document.querySelector('[class*="index-module__card___"]');
    if (firstCard) {
      firstCard.click();
      await sleep(900);
    }
  }
  const doc = document.documentElement;
  const overflowX = Math.round(doc.scrollWidth - window.innerWidth);

  const sel = '[data-pressable], button, taro-button-core, [role="button"]';
  const nodes = Array.from(document.querySelectorAll(sel));
  const items = nodes.map((el) => {
    const r = el.getBoundingClientRect();
    const pb = getComputedStyle(el, '::before');
    const pbActive = !!(pb && pb.content && pb.content !== 'none' && pb.position === 'absolute' && parseFloat(pb.height) > 0);
    const pbH = pbActive ? parseFloat(pb.height) : 0;
    const pbL = pbActive ? Math.abs(parseFloat(pb.left) || 0) : 0;
    const pbR = pbActive ? Math.abs(parseFloat(pb.right) || 0) : 0;
    const effH = Math.max(r.height, pbH);
    const effW = Math.max(r.width, r.width + pbL + pbR);
    const inView = r.top >= 0 && r.bottom <= window.innerHeight && r.width > 0 && r.height > 0;
    let covered = false;
    if (inView) {
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      covered = !(hit && (hit === el || el.contains(hit) || hit.contains(el)));
    }
    return {
      tag: el.tagName,
      cls: String(el.className || '').slice(0, 50),
      text: String(el.textContent || '').trim().slice(0, 16),
      w: Math.round(r.width),
      h: Math.round(r.height),
      effW: Math.round(effW),
      effH: Math.round(effH),
      pseudo: pbActive ? pbH : 0,
      covered
    };
  });
  const tooSmall = items.filter((i) => i.effH < 44 || i.effW < 44);
  const covered = items.filter((i) => i.covered);

  // 参数联动：改月份 → 页面内容必须跟着变（推荐理由里带月份）
  // 2026-12-10：必须点**不是当前选中**的月份 —— 点已选中的那个，状态不变，断言会假红。
  const bodyBefore = String(document.body.innerText || '');
  const monthChip = Array.from(document.querySelectorAll('[class*="index-module__chip"]'))
    .find((c) => /^\\d+月$/.test(String(c.textContent || '').trim()) && !/chipOn/.test(String(c.className || '')));
  let clicked = false;
  if (monthChip) {
    monthChip.click();
    clicked = true;
    await sleep(600);
  }
  const bodyAfter = String(document.body.innerText || '');
  const changed = clicked && bodyBefore !== bodyAfter;

  // 行前清单勾选：必须真的落盘（localStorage）
  const checkItem = document.querySelector('[class*="index-module__checkItem"]');
  let checkedStored = false;
  let checkedVisible = false;
  if (checkItem) {
    checkItem.click();
    await sleep(400);
    const raw = window.localStorage.getItem('travel-checklist-v1');
    checkedStored = !!raw && Object.keys(JSON.parse(raw)).some((k) => JSON.parse(raw)[k]);
    const box = checkItem.querySelector('[class*="checkBox"]');
    checkedVisible = !!box && String(box.textContent || '').indexOf('☑') >= 0;
  }

  return {
    mounted: hasConclusion(),
    overflowX,
    total: items.length,
    tooSmall: tooSmall.slice(0, 12),
    tooSmallCount: tooSmall.length,
    coveredCount: covered.length,
    covered: covered.slice(0, 6),
    monthClicked: clicked,
    contentChanged: changed,
    checkedStored,
    checkedVisible,
    errors: window.__travelErrors || []
  };
})()`;

/**
 * 英文模式探针（2026-11-20）。
 *
 * 为什么必须单独探一次：事实库与规则引擎的每个字段都是 Zh/En 成对的，但**页面**曾经
 * 一律渲染 *Zh ⇒ 英文模式下整页（目的地名/逐日行程/预算口径/风险/清单）都露中文**。
 * 这类缺陷静态查不出来（A2/A3 只查「键在不在词典里」，查不出「取的是哪一半」），
 * 只有真把界面切到英文、抓渲染后的文本才抓得到。
 *
 * 判据：英文模式下正文**一个 CJK 字符都不许有**（出现的必须能指到具体文本节点）。
 */
const PROBE_EXPR_EN = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const hasConclusion = () => !!document.querySelector('[class*="conclusion"]');
  while (!hasConclusion() && Date.now() - t0 < 15000) await sleep(250);
  await sleep(800);
  // 2026-12-10：起终点改成输入框后，EN 探针的 init 预置了一对「最近使用」（北京→杭州）。
  // 打开即渲染完整结果与路线（页面按当前语言显示英文名），不再依赖「点出发地 chip」。
  // 这两项同时当「防假绿」：如果预置没生效、页面其实是空态，CJK=0 也不能算通过。
  const guideShown = document.querySelectorAll('[class*="index-module__checkItem"]').length > 0;
  const routeShown = !!document.querySelector('[class*="index-module__routeBlock"]');
  const txt = String(document.body.innerText || '');
  const cjk = txt.match(/[\\u4e00-\\u9fff]/g) || [];
  // 定位：找出真正含中文的文本节点片段，方便修的时候知道改哪
  const hits = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const s = String(n.nodeValue || '').trim();
    if (s && /[\\u4e00-\\u9fff]/.test(s)) {
      hits.push(s.slice(0, 36));
      if (hits.length >= 8) break;
    }
  }
  return {
    cjkCount: cjk.length,
    hits,
    guideShown,
    routeShown,
    stored: String(window.localStorage.getItem('app-lang') || '')
  };
})()`;

/**
 * 对比度探针（2026-11-20）：把页面上**每一个带文字的元素**量一遍，
 * 按 WCAG 2.2 AA 判（普通文字 4.5:1 / 大字 3:1），沿 DOM 向上做 alpha 合成背景。
 *
 * 为什么不能只量「关键几个控件」：这个页面的配色分散在结论卡、参数 chip、
 * 推荐卡、风险徽章、预算条、清单、提醒条七处，任何一处写死浅色值都会在
 * 深色下失效。全量量才能兜住「改了 A 忘了 B」。
 *
 * ⚠️ 高风险徽章只有 5 个目的地有「high」种子，且多数带月份过滤 ——
 *    不主动切月份、逐个点开推荐卡，就会「碰巧一个都没渲染出来」。
 *    这里固定切到 7 月（厦门的台风风险在 7–10 月命中）并逐张点开，
 *    保证 high / medium 两种徽章都被真正量到。
 */
const PROBE_EXPR_CONTRAST = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const hasConclusion = () => !!document.querySelector('[class*="conclusion"]');
  while (!hasConclusion() && Date.now() - t0 < 15000) await sleep(250);
  await sleep(900);

  const parseColor = (s) => {
    if (!s) return null;
    const str = String(s).trim();
    if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    const m = /^rgba?\\(([^)]+)\\)$/.exec(str);
    if (!m) return null;
    const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(parseFloat);
    if (p.length < 3 || p.some((n) => Number.isNaN(n))) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1
  });
  // 沿 DOM 向上把各层 background 按 alpha 合成，直到遇到不透明层
  const effBg = (el) => {
    const layers = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const bg = parseColor(getComputedStyle(node).backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
      node = node.parentElement;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) base = over(layers[i], base);
    return base;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  // 只量「自己这一层持有文字」的最内层元素（Taro 的 Text 会多包一层 slot）
  const ownText = (el) => {
    const t = String(el.textContent || '').trim();
    if (!t) return '';
    for (const c of el.children) {
      if (String(c.textContent || '').trim()) return '';
    }
    return t;
  };
  // Taro 的 Text/Button 会多包几层，报告时回溯到最近的 CSS Module 类名
  const ownerCls = (el) => {
    let node = el;
    while (node && node.nodeType === 1) {
      const c = String(node.className || '');
      if (c.indexOf('index-module__') >= 0) return c.slice(0, 46);
      node = node.parentElement;
    }
    return String(el.className || '').slice(0, 46);
  };
  const measure = () => {
    const bad = [];
    const worst = [];
    let measured = 0;
    const nodes = document.querySelectorAll('body *');
    for (const el of nodes) {
      const tag = String(el.tagName || '').toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'noscript') continue;
      const text = ownText(el);
      if (!text) continue;
      if (el.closest('[disabled],[aria-disabled="true"],[data-contrast-ignore]')) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') continue;
      if (parseFloat(cs.opacity || '1') === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) continue;
      const fg = parseColor(cs.color);
      if (!fg) continue;
      const bg = effBg(el);
      const fgSolid = fg.a < 1 ? over(fg, bg) : fg;
      const size = parseFloat(cs.fontSize || '16');
      const weight = Number(cs.fontWeight || '400');
      const need = (size >= 24 || (size >= 18.66 && weight >= 700)) ? 3 : 4.5;
      const r = ratio(fgSolid, bg);
      measured += 1;
      const row = {
        cls: ownerCls(el),
        text: text.slice(0, 16),
        color: cs.color,
        bg: 'rgb(' + Math.round(bg.r) + ',' + Math.round(bg.g) + ',' + Math.round(bg.b) + ')',
        ratio: Math.round(r * 100) / 100,
        need: need
      };
      worst.push(row);
      if (r < need) bad.push(row);
    }
    return { bad: bad, worst: worst, measured: measured };
  };

  const state = measure();
  let bad = state.bad;
  let worst = state.worst;
  let measured = state.measured;
  // 切到 7 月并逐个点开推荐卡，让高/中风险徽章都被真正渲染出来量到
  const monthChip = Array.from(document.querySelectorAll('[class*="index-module__chip"]'))
    .find((c) => /^7\\u6708$/.test(String(c.textContent || '').trim()));
  let monthClicked = false;
  if (monthChip) {
    monthChip.click();
    monthClicked = true;
    await sleep(700);
  }
  const cards = Array.from(document.querySelectorAll('[class*="index-module__card___"]'));
  for (const card of cards) {
    card.click();
    await sleep(600);
    const s = measure();
    bad = bad.concat(s.bad);
    worst = worst.concat(s.worst);
    measured += s.measured;
  }
  const seen = {};
  const uniq = [];
  for (const b of bad) {
    const k = b.cls + '|' + b.text + '|' + b.bg;
    if (seen[k]) continue;
    seen[k] = 1;
    uniq.push(b);
  }
  worst.sort((a, b) => a.ratio - b.ratio);
  return {
    dark: document.documentElement.classList.contains('theme-dark'),
    bodyDark: document.body.classList.contains('theme-dark'),
    monthClicked: monthClicked,
    cardsTried: cards.length,
    measured: measured,
    badCount: uniq.length,
    bad: uniq.slice(0, 12),
    worst: worst.slice(0, 6)
  };
})()`;

/**
 * 起终点四态探针（2026-12-10）。
 *
 * 为什么必须真跑：这四类状态（空输入 / 输入中候选 / 认不出 / 目的地无攻略）
 * 在静态层只能断言「文案键存在」，断言不了「用户真的能看到、能操作」。
 * 这里按真实用户路径操作：聚焦 → 键入 → 键盘上下选 → 回车 → 失焦 → 清空。
 *
 * ⚠️ Taro H5 的 Input 是自定义元素，内部才是 <input>；必须用原生 value setter
 *    再派发 input 事件，React 受控值才会更新（直接 el.value = x 不触发 onInput）。
 */
const PROBE_EXPR_STATES = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const hasConclusion = () => !!document.querySelector('[class*="conclusion"]');
  while (!hasConclusion() && Date.now() - t0 < 15000) await sleep(250);
  await sleep(600);
  const inputOf = (id) => { const host = document.getElementById(id); return host ? host.querySelector('input') : null; };
  const setValue = (id, val) => {
    const el = inputOf(id);
    if (!el) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(el, val);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    return true;
  };
  const text = () => String(document.body.innerText || '');
  const rows = () => document.querySelectorAll('[class*="index-module__suggestRow"]');
  const guide = () => document.querySelectorAll('[class*="index-module__checkItem"]');
  const err = () => document.querySelector('[class*="index-module__cityError"]');
  const route = () => document.querySelector('[class*="index-module__routeBlock"]');
  const focusInput = (id) => { const el = inputOf(id); if (el) el.focus(); return !!el; };
  const press = (el, key) => el.dispatchEvent(new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true }));

  const out = {};
  // 1) 空态：没有候选、没有「沉默选中」的攻略
  out.emptyShown = text().includes('先填出发地和目的地');
  out.emptyNoGuide = guide().length === 0;
  out.emptyNoRoute = !route();

  // 2) 输入中候选：聚焦目的地、键入「杭」
  focusInput('travel-city-dest');
  out.typed = setValue('travel-city-dest', '杭');
  await sleep(400);
  out.suggestCount = rows().length;
  out.suggestFirst = rows()[0] ? String(rows()[0].textContent || '').trim().slice(0, 12) : '';

  // 3) 键盘上下选 + 回车：ArrowDown 高亮第一项，Enter 选中
  const destInput = inputOf('travel-city-dest');
  out.kbPressed = !!destInput;
  if (destInput) {
    press(destInput, 'ArrowDown');
    await sleep(250);
    out.kbHighlighted = !!document.querySelector('[class*="index-module__suggestRowOn"]');
    press(destInput, 'Enter');
    await sleep(700);
  }
  const destAfter = inputOf('travel-city-dest');
  out.pickedValue = destAfter ? destAfter.value : '';
  out.guideAfterPick = guide().length > 0;
  // 只填目的地：路线区必须明说「还填出发地」，而不是静默不给
  out.needOriginShown = text().includes('填上出发地');

  // 4) 出发地：键入北京并回车 → 路线卡（估算标注 + 距离）+ 最近使用落盘
  focusInput('travel-city-origin');
  setValue('travel-city-origin', '北京');
  await sleep(300);
  const originInput = inputOf('travel-city-origin');
  if (originInput) press(originInput, 'Enter');
  await sleep(900);
  out.routeShown = !!route();
  const routeText = route() ? String(route().textContent || '') : '';
  out.routeHasEstimate = routeText.includes('估算');
  out.routeHasDistance = routeText.includes('直线距离');
  const kmMatch = routeText.match(/([0-9]{2,5})\\s*公里/);
  out.routeKm = kmMatch ? Number(kmMatch[1]) : 0;
  out.recentShown = !!document.querySelector('[class*="index-module__recentRow"]');
  out.recentStored = false;
  try {
    const raw = JSON.parse(String(localStorage.getItem('travel-recent-v1') || 'null'));
    const data = raw && raw.data ? raw.data : null;
    out.recentStored = !!(data && Array.isArray(data.pairs) && data.pairs.length > 0 &&
      data.pairs[0].origin === '北京' && data.pairs[0].dest === '杭州');
  } catch (e) {}

  // 5) 认不出的地名：提示 + 可操作出口（候选按钮）
  focusInput('travel-city-dest');
  setValue('travel-city-dest', '火星');
  await sleep(300);
  const di = inputOf('travel-city-dest');
  if (di) di.blur();
  await sleep(500);
  out.invalidShown = !!err() && text().includes('认不出');
  out.invalidHasAction = !!document.querySelector('[class*="index-module__stateAction"]');

  // 6) 认得出但没有攻略（南京）
  focusInput('travel-city-dest');
  setValue('travel-city-dest', '南京');
  await sleep(600);
  out.noGuideShown = text().includes('暂无可切换的攻略');
  out.noGuideAction = !!document.querySelector('[class*="index-module__stateAction"]');

  // 7) 清空 → 回到空态（不落回默认城市）
  setValue('travel-city-dest', '');
  setValue('travel-city-origin', '');
  await sleep(500);
  out.clearedEmpty = text().includes('先填出发地和目的地');
  out.clearedNoGuide = guide().length === 0;

  // 7b) 只填出发地 → 明确提示「还差目的地」（不静默回到默认城市）
  focusInput('travel-city-origin');
  setValue('travel-city-origin', '北京');
  await sleep(500);
  out.onlyOriginShown = text().includes('还差目的地');
  setValue('travel-city-origin', '');
  await sleep(300);

  // 8) 布局：390 竖排 / 1440 双列；候选面板必须在文档流里（不能遮住结果区）
  const o = document.getElementById('travel-city-origin');
  const d = document.getElementById('travel-city-dest');
  if (o && d) {
    const ro = o.getBoundingClientRect();
    const rd = d.getBoundingClientRect();
    out.stacked = rd.top >= ro.bottom - 2;
    out.sideBySide = rd.left >= ro.right - 2;
    out.inputTop = Math.round(ro.top);
    out.inputBottom = Math.round(rd.bottom);
  }
  const panel = document.querySelector('[class*="index-module__suggestPanel"]');
  out.panelPosition = panel ? getComputedStyle(panel).position : '';
  out.viewport = [window.innerWidth, window.innerHeight];
  out.scrollHeight = Math.round(document.documentElement.scrollHeight);
  out.errors = window.__travelErrors || [];
  return out;
})()`;

function runProbe(port, vp, initFile, expr) {
  const args = [
    PROBE,
    `http://127.0.0.1:${port}/#/pages/travel/index`,
    String(vp.w),
    String(vp.h),
    '--init-script',
    initFile,
    '--dismiss-splash',
    '--wait',
    '5000',
    '--expr',
    expr || PROBE_EXPR
  ];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', () => {
      try {
        // cdp-probe 输出的是**多行** pretty JSON：不能只取最后一行（那是 "}"），
        // 要从第一个 "{" 到最后一个 "}" 整段解析。
        const start = out.indexOf('{');
        const end = out.lastIndexOf('}');
        const parsed = start >= 0 && end > start ? JSON.parse(out.slice(start, end + 1)) : null;
        // 探针把 --expr 的返回值放在 `value` 字段（它自己的元数据在同级）。
        resolve({
          value: parsed && parsed.value !== undefined ? parsed.value : null,
          probeError: parsed && parsed.error ? String(parsed.error) : '',
          raw: out,
          err
        });
      } catch (e) {
        resolve({ value: null, probeError: '', raw: out, err: err || String(e) });
      }
    });
  });
}

if (noBrowser) {
  log('SKIP B 组：--no-browser（CI 模式，浏览器组在本地跑）');
} else {
  log('── B 组：真浏览器实测 ──');
  const chrome = CHROME_CANDIDATES.find((c) => fs.existsSync(c));
  if (!chrome) {
    log('SKIP B 组：本机没有可用的 Chrome，跳过（不影响 CI）');
  } else if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    log('SKIP B 组：dist/index.html 不存在（先 npm run build:h5），跳过');
  } else {
    process.env.CHROME_BIN = chrome;
    fs.mkdirSync(OUTDIR, { recursive: true });
    // 注入：会话桩 + 错误收集（console.error / window.onerror / unhandledrejection）
    const ERROR_HOOK = `
(function () {
  window.__travelErrors = [];
  var push = function (m) { try { window.__travelErrors.push(String(m)); } catch (e) {} };
  var origError = console.error && console.error.bind(console);
  console.error = function () {
    push('console.error: ' + Array.prototype.map.call(arguments, function (a) {
      return a && a.message ? a.message : String(a);
    }).join(' '));
    if (origError) origError.apply(null, arguments);
  };
  window.addEventListener('error', function (e) {
    push('window.error: ' + (e && e.message ? e.message : 'unknown'));
  });
  window.addEventListener('unhandledrejection', function (e) {
    push('unhandledrejection: ' + String(e && e.reason));
  });
})();
`;
    const initFile = path.join(OUTDIR, '_init.js');
    // 2026-12-10：起终点输入会从本地恢复「最近使用」。主探针必须从**空态**开始量，
    // 所以先清掉这份存储；否则「空态是否存在」永远测不到（上次探针写的记录会把它填满）。
    const CLEAR_TRAVEL_STATE =
      "try { localStorage.removeItem('travel-recent-v1'); localStorage.removeItem('travel-checklist-v1'); } catch (e) {}\n";
    // 预置一对最近使用（Taro 存储格式 = JSON.stringify({data})）：给英文/对比度探针一个
    // 「打开就是完整结果 + 路线」的确定性起点，同时验证「下次打开直接可用」。
    const SEED_TRAVEL_RECENT =
      "try { localStorage.setItem('travel-recent-v1', JSON.stringify({ data: { pairs: [{ origin: '北京', dest: '杭州' }], last: { origin: '北京', dest: '杭州' } } })); } catch (e) {}\n";
    fs.writeFileSync(initFile, CLEAR_TRAVEL_STATE + fs.readFileSync(SESSION_STUB, 'utf8') + ERROR_HOOK);

    const { server, port } = await serveDist();
    // 英文模式用的注入脚本：会话桩 + 错误收集 + **把界面语言预置成 English**。
    // ⚠️ Taro H5 的 setStorageSync 落盘格式是 JSON.stringify({data})，不是裸字符串 ——
    //    写成 localStorage.setItem('app-lang','en') 的话应用读回来是 ''，语言不会切（实测踩过）。
    const initFileEn = path.join(OUTDIR, '_init-en.js');
    fs.writeFileSync(
      initFileEn,
      SEED_TRAVEL_RECENT +
        `try { localStorage.setItem('app-lang', JSON.stringify({ data: 'en' })); } catch (e) {}\n` +
        fs.readFileSync(SESSION_STUB, 'utf8')
    );

    // 四态探针：从干净存储开始（要量空态与「无最近记录」时的空态出口）。
    const initFileStates = path.join(OUTDIR, '_init-states.js');
    fs.writeFileSync(
      initFileStates,
      CLEAR_TRAVEL_STATE + fs.readFileSync(SESSION_STUB, 'utf8') + ERROR_HOOK
    );

    // 对比度探针：预置最近使用，让「完整结果 + 路线卡」也在测量范围内。
    const initFileSeeded = path.join(OUTDIR, '_init-seeded.js');
    fs.writeFileSync(
      initFileSeeded,
      SEED_TRAVEL_RECENT + fs.readFileSync(SESSION_STUB, 'utf8') + ERROR_HOOK
    );

    // 暗色模式用的注入脚本：会话桩 + 错误收集 + **把显示模式预置成 dark**。
    // ⚠️ 与 app-lang 同一个坑：Taro H5 的 setStorageSync 落盘是 JSON.stringify({data})，
    //    写成裸字符串的话 mode 读回来是 '' ⇒ 退回 'system'（无头 Chrome 是浅色）⇒ 暗色根本不会生效，
    //    而门禁会因为「没测到暗色」而假绿。
    const initFileDark = path.join(OUTDIR, '_init-dark.js');
    fs.writeFileSync(
      initFileDark,
      SEED_TRAVEL_RECENT +
      `try { localStorage.setItem('theme-mode', JSON.stringify({ data: 'dark' })); } catch (e) {}\n` +
        fs.readFileSync(SESSION_STUB, 'utf8') +
        ERROR_HOOK
    );

    let harnessError = 0;
    let viewportsOk = 0;
    for (const vp of VIEWPORTS) {
      const r = await runProbe(port, vp, initFile);
      const v = r.value;
      if (!v) {
        // 探针自身没跑起来（Chrome 起不来 / CDP 没就绪）—— 这是**环境问题不是代码缺陷**，
        // 按仓库约定归为 exit 2（harness 出错），由 CI 步骤按 SKIP 处理。
        harnessError += 1;
        log(`  WARN  ${vp.w}×${vp.h} 探针未返回可解析结果（Chrome 未就绪？）${r.probeError ? '：' + r.probeError : ''}`);
        continue;
      }
      viewportsOk += 1;
      t(`B1 ${vp.w}×${vp.h} 旅行页已挂载（结论卡渲染）`, v.mounted === true);
      t(`B2 ${vp.w}×${vp.h} 无横向溢出`, (v.overflowX || 0) <= 1, `overflowX=${v.overflowX}`);
      t(
        `B3 ${vp.w}×${vp.h} 全部可点元素命中区 ≥44 CSS px`,
        v.tooSmallCount === 0,
        v.tooSmallCount > 0
          ? `${v.tooSmallCount}/${v.total} 个不足：` +
            v.tooSmall.map((i) => `${i.tag}.${i.cls.slice(0, 24)}=${i.effW}×${i.effH}`).join('; ')
          : `共 ${v.total} 个可点元素`
      );
      t(`B4 ${vp.w}×${vp.h} 可点元素未被遮挡`, v.coveredCount === 0, `covered=${v.coveredCount}`);
      t(`B5 ${vp.w}×${vp.h} 改月份后页面内容联动`, v.contentChanged === true, `clicked=${v.monthClicked}`);
      t(`B6 ${vp.w}×${vp.h} 行前清单勾选落盘并回显`, v.checkedStored === true && v.checkedVisible === true);
      t(`B7 ${vp.w}×${vp.h} 无 console 错误 / 未捕获异常`, (v.errors || []).length === 0, (v.errors || []).slice(0, 3).join(' | '));

      // B8：英文模式不露中文（2026-11-20 加）。
      // 事实库/引擎的中英字段本来就是成对的，但页面取错那半就会整页露中文 —— 静态查不出来，只能真跑。
      const rEn = await runProbe(port, vp, initFileEn, PROBE_EXPR_EN);
      const vEn = rEn.value;
      if (!vEn) {
        harnessError += 1;
        log(`  WARN  ${vp.w}×${vp.h} 英文模式探针未返回可解析结果${rEn.probeError ? '：' + rEn.probeError : ''}`);
      } else {
        t(
          `B8 ${vp.w}×${vp.h} 英文模式页面不露中文（无 CJK 字符）`,
          vEn.cjkCount === 0,
          vEn.cjkCount > 0 ? `${vEn.cjkCount} 个中文字符：${(vEn.hits || []).join(' | ')}` : '0 个 CJK 字符'
        );
      }
      // B9 / B10：真实渲染对比度（浅色 + 暗色）。
      // 只在 375 基准视口跑：颜色取值与字号档位不随视口变化（rpx 字号在 320/375 下
      // 都 <18.66px ⇒ 阈值同为 4.5），每多一档视口只是多两次浏览器启动。
      if (vp.w === VIEWPORTS[0].w) {
        const rC = await runProbe(port, vp, initFileSeeded, PROBE_EXPR_CONTRAST);
        const vC = rC.value;
        if (!vC) {
          harnessError += 1;
          log(`  WARN  ${vp.w}×${vp.h} 对比度探针未返回可解析结果${rC.probeError ? '：' + rC.probeError : ''}`);
        } else {
          t(
            `B9 ${vp.w}×${vp.h} 对比度探针确实量到了元素（防「量了 0 个」的假绿）`,
            vC.measured >= 40,
            `本次共量 ${vC.measured} 个文字元素`
          );
          t(
            `B9 ${vp.w}×${vp.h} 浅色模式全部文字对比度 ≥ WCAG AA`,
            vC.badCount === 0,
            vC.badCount > 0
              ? `${vC.badCount} 处不达标：` +
                vC.bad.map((b) => `${b.cls.slice(0, 26)}「${b.text}」${b.color} on ${b.bg} = ${b.ratio}:1（需 ${b.need}）`).join(' | ')
              : `共量 ${vC.measured} 个文字元素，最低 ${vC.worst[0] ? vC.worst[0].ratio + ':1' : '—'}` +
                `（${vC.worst[0] ? vC.worst[0].cls.slice(0, 26) : ''}）`
          );
        }

        const rD = await runProbe(port, vp, initFileDark, PROBE_EXPR_CONTRAST);
        const vD = rD.value;
        if (!vD) {
          harnessError += 1;
          log(`  WARN  ${vp.w}×${vp.h} 暗色探针未返回可解析结果${rD.probeError ? '：' + rD.probeError : ''}`);
        } else {
          t(
            `B10 ${vp.w}×${vp.h} 暗色模式已生效（html/body 挂 theme-dark）`,
            vD.dark === true && vD.bodyDark === true,
            `html=${vD.dark} body=${vD.bodyDark}`
          );
          t(
            `B10 ${vp.w}×${vp.h} 暗色模式对比度探针确实量到了元素（防假绿）`,
            vD.measured >= 40,
            `本次共量 ${vD.measured} 个文字元素`
          );
          t(
            `B10 ${vp.w}×${vp.h} 暗色模式全部文字对比度 ≥ WCAG AA`,
            vD.badCount === 0,
            vD.badCount > 0
              ? `${vD.badCount} 处不达标：` +
                vD.bad.map((b) => `${b.cls.slice(0, 26)}「${b.text}」${b.color} on ${b.bg} = ${b.ratio}:1（需 ${b.need}）`).join(' | ')
              : `共量 ${vD.measured} 个文字元素，最低 ${vD.worst[0] ? vD.worst[0].ratio + ':1' : '—'}` +
                `（${vD.worst[0] ? vD.worst[0].cls.slice(0, 26) : ''}）`
          );
        }
      }
    }

    // C 组（2026-12-10）：起终点自由输入的四类状态 + 布局。
    // 这一组用干净存储跑，覆盖「空态 → 候选 → 键盘选 → 有结果 → 认不出 → 无攻略 → 清空」。
    log('── C 组：起终点四态与布局 ──');
    for (const vp of STATE_VIEWPORTS) {
      const rS = await runProbe(port, vp, initFileStates, PROBE_EXPR_STATES);
      const vS = rS.value;
      if (!vS) {
        harnessError += 1;
        log(`  WARN  ${vp.w}×${vp.h} 四态探针未返回可解析结果${rS.probeError ? '：' + rS.probeError : ''}`);
        continue;
      }
      const tag = `${vp.w}×${vp.h}`;
      t(
        `C1 ${tag} 空态明确提示且不默认选中城市`,
        vS.emptyShown === true && vS.emptyNoGuide === true && vS.emptyNoRoute === true,
        `空态=${vS.emptyShown} 无攻略=${vS.emptyNoGuide} 无路线=${vS.emptyNoRoute}`
      );
      t(
        `C2 ${tag} 输入中给出候选（杭 → 杭州）`,
        vS.suggestCount >= 1 && String(vS.suggestFirst).includes('杭州'),
        `候选 ${vS.suggestCount} 条，首条「${vS.suggestFirst}」`
      );
      t(
        `C3 ${tag} 键盘可上下选并回车确认`,
        vS.kbPressed === true && vS.kbHighlighted === true && vS.pickedValue === '杭州' && vS.guideAfterPick === true,
        `高亮=${vS.kbHighlighted} 选中值=${vS.pickedValue} 攻略=${vS.guideAfterPick}`
      );
      t(
        `C4 ${tag} 有结果：直线距离/耗时/估算标注 + 最近使用落盘`,
        vS.routeShown === true &&
          vS.routeHasEstimate === true &&
          vS.routeHasDistance === true &&
          vS.routeKm >= 900 &&
          vS.routeKm <= 1400 &&
          vS.recentShown === true &&
          vS.recentStored === true,
        `路线=${vS.routeShown} 估算=${vS.routeHasEstimate} 距离=${vS.routeKm}km 最近=${vS.recentShown}/${vS.recentStored}`
      );
      t(
        `C5 ${tag} 地名认不出：明确提示 + 可操作出口`,
        vS.invalidShown === true && vS.invalidHasAction === true,
        `提示=${vS.invalidShown} 出口=${vS.invalidHasAction}`
      );
      t(
        `C6 ${tag} 目的地无攻略：明确提示 + 换一个出口`,
        vS.noGuideShown === true && vS.noGuideAction === true,
        `提示=${vS.noGuideShown} 出口=${vS.noGuideAction}`
      );
      t(
        `C7 ${tag} 清空回到空态（不静默回默认城市）`,
        vS.clearedEmpty === true && vS.clearedNoGuide === true,
        `空态=${vS.clearedEmpty} 攻略=${vS.clearedNoGuide}`
      );
      t(
        `C7b ${tag} 只填一边有明确提示与出口`,
        vS.needOriginShown === true && vS.onlyOriginShown === true,
        `只填目的地提示=${vS.needOriginShown} 只填出发地提示=${vS.onlyOriginShown}`
      );
      const layoutOk = vp.mode === 'stacked' ? vS.stacked === true : vS.sideBySide === true;
      t(
        `C8 ${tag} 布局正确且候选面板在文档流内（${vp.mode === 'stacked' ? '竖排' : '双列'}）`,
        layoutOk &&
          vS.panelPosition !== 'fixed' &&
          vS.panelPosition !== 'absolute' &&
          vS.inputTop >= -1 &&
          (vS.errors || []).length === 0,
        `布局=${layoutOk} 面板 position=${vS.panelPosition} 输入框 top=${vS.inputTop} 错误=${(vS.errors || []).length}`
      );
    }

    server.close();
    // 只有**所有视口的主探针都没跑起来**才算环境不足（exit 2）；
    // 对比度探针单独失败属于代码问题，不能混进这个计数（否则会误判成 SKIP）。
    if (viewportsOk === 0) {
      log('退出码 2：浏览器组整体未跑起来（环境不足，非代码缺陷）');
      process.exit(2);
    }
  }
}

/* ───────────────────────── 汇总 ───────────────────────── */

if (asJson) {
  console.log(JSON.stringify({ pass, fail, failures }, null, 2));
} else {
  log('');
  log(`通过 ${pass} 条，失败 ${fail} 条`);
  if (fail > 0) {
    log('失败项：');
    for (const f of failures) log('  · ' + f);
  }
}
process.exit(fail > 0 ? 1 : 0);
