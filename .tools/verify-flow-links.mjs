/**
 * verify-flow-links.mjs —— 「主干流程」门禁（2026-11-27；2026-11-28 补参数语义）
 *
 * 守的事实（不是实现写法）：
 *   ① 流程图（src/utils/flowMap.ts）里的每个节点，都是 app.config.ts 里真实注册的路由；
 *   ② 每个节点（login 除外，它是入口）**至少一条入边**；出边要么真实存在，
 *     要么在 flowMap 的 `FLOW_LEAVES` 里**显式声明为终点页**并写理由
 *     （2026-12-10：assistant / membership 的「回上一页」边删掉后，它们就是终点页 ——
 *      「没有出边」和「忘了接出边」必须能区分，所以终点必须是可审计的声明）；
 *   ③ 每条边**跳得动**：起点页的源码里要么出现终点的路由字符串，
 *      要么渲染了 <FlowNextSteps from="起点" />（由流程图统一渲染出边）
 *      ⇒ 不许"图上画了、代码里跳不过去"；
 *   ④ tabBar 页必须标 tab（tab 页在小程序端只能用 switchTab，navigateTo 会失败）；
 *   ⑤ 节点 id / 路由不重复。
 *   ⑥（2026-11-28）**每条边该带的查询参数必须带到位**：
 *      目标页靠参数取数据（learnDetail 要 courseId、learnWords 要 lang、prefs 要 focus），
 *      缺了就进空态 —— 「跳过去了但目的地是空的」也算断。
 *   ⑦（2026-11-28）页面上写的 from="X" 必须是已知节点 id（拼错会静默不渲染）。
 *
 * 运行：node .tools/verify-flow-links.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(REPO, rel));

// ★ 引号无关 + 空白无关：页面里写 from="briefing" 还是 from='briefing'、
//   属性换不换行，都算数（上一版用字符串包含 ⇒ agent 换个引号就判红，是门禁自己的脆弱点）。
const flatSrc = (s) => s.replace(/\s+/g, ' ');
const flowTagRe = (id, extra) =>
  new RegExp("<FlowNextSteps from=[\'\\\"]" + id + "[\'\\\"]" + (extra ? "[^>]*" + extra : ''));

const cases = [];
const t = (name, ok, detail = '') => cases.push({ name, ok: !!ok, detail: String(detail || '') });

// ── 读流程图（从 TS 源码里静态解析，避免为门禁引入构建步骤）──
const flowSrc = read('src/utils/flowMap.ts');
// ⚠️ 解析前先去掉注释行：否则**被注释掉的边也会被当成真边**
//    （变异用例「删掉某条边」就是注释掉那行 ⇒ 门禁当时没抓住 ⇒ 说明门禁有洞）。
const flowCode = flowSrc
  .split(/\r?\n/)
  .filter((l) => !/^\s*\/\//.test(l))
  .join('\n');

// 节点：N('id', '/pages/x/index', 'stage', 'flow.node.x'[, true])
const nodeRe = /N\(\s*'([a-zA-Z]+)'\s*,\s*'([^']+)'\s*,\s*'([a-zA-Z]+)'\s*,\s*'([^']+)'\s*(,\s*true\s*)?\)/g;
const nodes = [];
let m;
while ((m = nodeRe.exec(flowCode))) {
  nodes.push({ id: m[1], route: m[2], stage: m[3], titleKey: m[4], tab: !!m[5] });
}

// 边：E('from', 'to') 或 E('from', 'to', { requires: [...], params: {...} })
// ⚠️ 第三个参数里**有嵌套花括号**（params 是对象）⇒ 不能用 `[^{}]*` 匹配，
//    否则带参的边会被整条漏掉（那等于把「参数语义」这半边门禁废掉）。
const edgeRe = /E\(\s*'([a-zA-Z]+)'\s*,\s*'([a-zA-Z]+)'\s*(?:,\s*([\s\S]*?))?\s*\)/g;
const edges = [];
while ((m = edgeRe.exec(flowCode))) {
  const opt = m[3] || '';
  const reqMatch = opt.match(/requires:\s*\[([^\]]*)\]/);
  const requires = reqMatch ? Array.from(reqMatch[1].matchAll(/'([^']+)'/g)).map((x) => x[1]) : [];
  const parMatch = opt.match(/params:\s*\{([^}]*)\}/);
  const params = {};
  if (parMatch) {
    for (const kv of parMatch[1].split(',')) {
      const kv2 = kv.match(/(\w+)\s*:\s*'([^']*)'/);
      if (kv2) params[kv2[1]] = kv2[2];
    }
  }
  edges.push({ from: m[1], to: m[2], requires, params });
}

// 目标页的必需入参：FLOW_NODE_REQUIRES = { learnDetail: ['courseId'], ... }
// ⚠️ 必须解析它 —— 否则「把边上的 requires 偷偷删掉」这种变异抓不住
//    （边不再声明参数 ⇒ 页面提供的参数用不上 ⇒ 目标页进空态，但门禁看不出来）。
const nodeRequires = {};
{
  const blk = flowCode.match(/FLOW_NODE_REQUIRES[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (blk) {
    for (const mm of blk[1].matchAll(/(\w+)\s*:\s*\[([^\]]*)\]/g)) {
      nodeRequires[mm[1]] = Array.from(mm[2].matchAll(/'([^']+)'/g)).map((x) => x[1]);
    }
  }
}

t('流程图解析出节点', nodes.length >= 24, `解析到 ${nodes.length} 个`);
t('流程图解析出边', edges.length >= 40, `解析到 ${edges.length} 条`);

// ── ① 节点路由必须真实注册 ──
const appCfg = read('src/app.config.ts');
const registered = [...appCfg.matchAll(/'(pages\/[a-zA-Z]+\/index)'/g)].map((x) => x[1]);
for (const n of nodes) {
  t(`节点 ${n.id} 的路由已注册：${n.route}`, registered.includes(n.route.replace(/^\//, '')), n.route);
}

// ── ⑤ 不重复 ──
const ids = nodes.map((n) => n.id);
const routes = nodes.map((n) => n.route);
t('节点 id 不重复', new Set(ids).size === ids.length, `共 ${ids.length} 个`);
t('节点路由不重复', new Set(routes).size === routes.length, `共 ${routes.length} 条`);

// ── ④ tab 标记与 app.config 的 tabBar 一致 ──
const tabPages = [...appCfg.matchAll(/pagePath:\s*'(pages\/[a-zA-Z]+\/index)'/g)].map((x) => `/${x[1]}`);
for (const n of nodes.filter((x) => x.tab)) {
  t(`tab 页标记正确：${n.id}`, tabPages.includes(n.route), `${n.route} 未在 tabBar 列表中`);
}
for (const n of nodes.filter((x) => !x.tab)) {
  t(`非 tab 页没被标成 tab：${n.id}`, !tabPages.includes(n.route), `${n.route} 在 tabBar 列表里`);
}

// ── 终点页声明（2026-12-10）：FLOW_LEAVES = { id: '理由' } ──
// ⚠️ 必须解析它 —— 否则「把某页的出边删光」会被当成合法终点（假绿）；
//    反之，声明成终点却又有出边的，也必须红（说明它是中间页，声明写错了）。
const leaves = {};
{
  const blk = flowCode.match(/FLOW_LEAVES[^=]*=\s*\{([\s\S]*?)\n\};/);
  if (blk) {
    for (const mm of blk[1].matchAll(/(\w+)\s*:\s*'([^']*)'/g)) leaves[mm[1]] = mm[2];
  }
}

// ── ② 每个节点至少一条入边；出边要么真实存在，要么是已声明的终点页 ──
for (const n of nodes) {
  if (n.id === 'login') continue; // 入口页
  const inDeg = edges.filter((e) => e.to === n.id).length;
  const outDeg = edges.filter((e) => e.from === n.id).length;
  t(`节点 ${n.id} 至少一条入边`, inDeg >= 1, `入边 ${inDeg} 条`);
  const reason = leaves[n.id];
  if (reason !== undefined) {
    t(`终点页 ${n.id} 没有出边（声明与实际一致）`, outDeg === 0, `实际有 ${outDeg} 条出边 ⇒ 它是中间页，不该声明为终点`);
    t(`终点页 ${n.id} 写了理由（≥8 字）`, reason.trim().length >= 8, 'FLOW_LEAVES 里必须写清「为什么这页到此为止」，空理由不算');
  } else {
    t(
      `节点 ${n.id} 至少一条出边（或声明为终点页）`,
      outDeg >= 1,
      `出边 ${outDeg} 条；若这是终点页，必须在 flowMap 的 FLOW_LEAVES 里声明并写理由`
    );
  }
}

// ── 边两端必须是已知节点 ──
const known = new Set(ids);
for (const e of edges) {
  t(`边的两端存在：${e.from} → ${e.to}`, known.has(e.from) && known.has(e.to), '');
}

// ── 终点声明必须是已知节点（拼错的 id 会让真实节点被误判成「漏出边」）──
for (const id of Object.keys(leaves)) {
  t(`终点页声明 ${id} 是已知节点`, known.has(id), 'FLOW_LEAVES 里有图上不存在的 id');
}

const pageFileOf = (route) => `src/pages/${route.replace(/^\/pages\//, '').replace(/\/index$/, '')}/index.tsx`;

// ── ③ 每条边跳得动 ──
for (const e of edges) {
  const fromNode = nodes.find((n) => n.id === e.from);
  const toNode = nodes.find((n) => n.id === e.to);
  if (!fromNode || !toNode) continue;
  const rel = pageFileOf(fromNode.route);
  if (!exists(rel)) {
    t(`边 ${e.from} → ${e.to} 的起点页存在`, false, rel);
    continue;
  }
  const src = read(rel);
  const viaRoute = src.includes(toNode.route);
  const viaComponent = flowTagRe(e.from).test(flatSrc(src));
  t(`边 ${e.from} → ${e.to} 跳得动`, viaRoute || viaComponent, viaComponent ? '（走 FlowNextSteps）' : (viaRoute ? '' : '起点页既没有该路由字符串，也没渲染 FlowNextSteps'));
}

// ── ⑥ 参数必须带到位（2026-11-28）──
// 页面传给 FlowNextSteps 的参数键（只认字面量对象：params={{ a: x, b: y }}）
const pageParamKeys = (src) => {
  const flat = flatSrc(src);
  const out = new Set();
  const re = /<FlowNextSteps[^>]*params=\{\{([^}]*)\}\}/g;
  let mm;
  while ((mm = re.exec(flat))) {
    for (const kv of mm[1].split(',')) {
      const kv2 = kv.match(/(\w+)\s*:/);
      if (kv2) out.add(kv2[1]);
    }
  }
  return out;
};

for (const e of edges) {
  if (!e.requires.length) continue;
  const fromNode = nodes.find((n) => n.id === e.from);
  if (!fromNode) continue;
  const rel = pageFileOf(fromNode.route);
  const src = exists(rel) ? read(rel) : '';
  const supplied = new Set([...pageParamKeys(src), ...Object.keys(e.params)]);
  // 页面自己实现跳转（没挂组件）时，参数必须写在其源码里
  if (!flowTagRe(e.from).test(flatSrc(src))) {
    for (const k of e.requires) {
      t(`边 ${e.from} → ${e.to} 的参数 ${k} 在起点页写明`, src.includes(k), '起点页没挂 FlowNextSteps ⇒ 必须自己带这个参数');
    }
    continue;
  }
  for (const k of e.requires) {
    t(`边 ${e.from} → ${e.to} 的参数 ${k} 供给到位`, supplied.has(k), '起点页没提供这个参数 ⇒ 目标页会进空态');
  }
}

// ── 目标页的必需入参必须被指向它的边声明（2026-11-28）──
// 这条是「边偷偷删掉 requires」的防线：光看页面提供了参数不够，
// 还要看**边有没有声明要带** —— 不声明就等于运行时不会拼进去。
for (const e of edges) {
  const toNode = nodes.find((n) => n.id === e.to);
  if (!toNode) continue;
  const need = nodeRequires[toNode.id] || [];
  if (!need.length) continue;
  const declared = new Set([...e.requires, ...Object.keys(e.params)]);
  for (const k of need) {
    t(`边 ${e.from} → ${e.to} 声明了 ${toNode.id} 必需的参数 ${k}`, declared.has(k), '目标页缺这个参数就会进空态 ⇒ 这条边必须声明要带它');
  }
}

// tab 边不能带参数（switchTab 不接受 query）
for (const e of edges) {
  const toNode = nodes.find((n) => n.id === e.to);
  if (toNode && toNode.tab && e.requires.length) {
    t(`tab 边不该带参数：${e.from} → ${e.to}`, false, 'switchTab 不接受 query，参数会丢');
  }
}

// ── 组件与页面接入面 ──
t('FlowNextSteps 组件存在', exists('src/components/FlowNextSteps/index.tsx'), '');
t('FlowNextSteps 有样式', exists('src/components/FlowNextSteps/index.module.scss'), '');
const compSrc = exists('src/components/FlowNextSteps/index.tsx') ? read('src/components/FlowNextSteps/index.tsx') : '';
t('FlowNextSteps 走流程图取下一步', compSrc.includes('flowNextSteps('), '');
t('FlowNextSteps 按 tab 属性选跳转方式', compSrc.includes('openFlowNode'), '');
t('FlowNextSteps 命中区 ≥44PX', exists('src/components/FlowNextSteps/index.module.scss') && read('src/components/FlowNextSteps/index.module.scss').includes('min-height: 44PX'), '');
// 堵「viaComponent 让所有出边无条件绿」的洞：组件的跳转必须用节点自己的 route
const flowSrcAll = read('src/utils/flowMap.ts');
t('跳转用的是节点自己的 route（不是写死的字符串）', /node\.route/.test(flowSrcAll) && /buildFlowUrl/.test(flowSrcAll), '');
t('组件把页面给的参数传给跳转', /openFlowNode\(\s*node\s*,\s*params\s*\)/.test(compSrc), '');

// ── ⑦ 页面上写的 from 必须是已知节点 ──
for (const n of nodes) {
  const rel = pageFileOf(n.route);
  if (!exists(rel)) continue;
  const src = read(rel);
  for (const mm of src.matchAll(/<FlowNextSteps\s+from=[\'\"]([A-Za-z0-9_]+)[\'\"]/g)) {
    t(`页面 ${n.id} 的 from 值 ${mm[1]} 是已知节点`, known.has(mm[1]), '拼错的 id 会让组件静默不渲染');
  }
}

// 接入面：有出边的节点，要么渲染 <FlowNextSteps>，要么**自己在页面里实现全部出边**。
//
// ★ 2026-12-10：这条断言以前只统计「渲染了组件的页面数」，阈值写死 `wired >= 14` ——
//   而它的标题写的是「**或自带跳转**」。实测 24 个有出边的节点里有 10 个
//   （mine / prefs / notify / sport / trade / learnDetail / learnWords / questionBank /
//   ledgerImport / login）一直是自实现跳转，从来没被算进来；阈值 14 正好等于当时的
//   组件接入数，**零余量**。
//   学习页 2026-12-10 删掉「接下来」块后改为自实现（6 条出边都有页内真实入口），
//   这条断言就从 14 掉到 13 变红 —— 红的不是链接断了，是统计口径与标题不符。
//   现在改成「渲染组件 **或** 源码含该节点**全部**出边的目标路由」，阈值收紧到
//   withOut.size：逐节点全覆盖，缺任何一条出边都会红。
//   口径与边级 ③ 一致（同样按源码字符串判定，不剥注释）。
const withOut = new Set(edges.map((e) => e.from));
const selfWired = (src, id) => {
  const outs = edges.filter((e) => e.from === id);
  if (!outs.length) return false;
  return outs.every((e) => {
    const to = nodes.find((n) => n.id === e.to);
    return !!to && src.includes(to.route);
  });
};
let wired = 0;
for (const id of withOut) {
  const n = nodes.find((x) => x.id === id);
  if (!n) continue;
  const rel = pageFileOf(n.route);
  if (!exists(rel)) continue;
  const src = flatSrc(read(rel));
  if (flowTagRe(id).test(src) || selfWired(src, id)) wired++;
}
t('有出边的节点都接上了 FlowNextSteps（或自带跳转）', wired >= withOut.size, `已接 ${wired} / ${withOut.size}`);

// ── 带固定 FAB 的页面必须避开 FAB（否则行的可点范围会横穿 FAB）──
const fabPages = ['ledger'];
for (const id of fabPages) {
  const n = nodes.find((x) => x.id === id);
  if (!n) continue;
  const rel = pageFileOf(n.route);
  const src = exists(rel) ? read(rel) : '';
  t(
    `带 FAB 的页面 ${id} 给「接下来」传了 avoidFab`,
    flowTagRe(id, 'avoidFab').test(flatSrc(src)),
    '右下角固定 FAB 会与「接下来」的行重叠（命中区门禁实测 320 档 45×35）'
  );
}
// ── i18n：节点标题键中英双语都要有 ──
const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');
for (const n of nodes) {
  t(`i18n 中有 ${n.titleKey}`, zh.includes(`'${n.titleKey}'`), '');
  t(`i18n 英文有 ${n.titleKey}`, en.includes(`'${n.titleKey}'`), '');
}
t('i18n 有 flow.nextTitle（中）', zh.includes("'flow.nextTitle'"), '');
t('i18n 有 flow.nextTitle（英）', en.includes("'flow.nextTitle'"), '');

// ── 六个断点必须真的接上了（回归防线）──
const BREAKPOINTS = [
  ['library', 'learn', '热点 → 学习'],
  ['calendar', 'learn', '日程 → 学习'],
  ['calendar', 'ledger', '日程 → 记账'],
  ['inbox', 'ledger', '收件箱 → 账本'],
  ['inbox', 'shopping', '收件箱 → 购物清单'],
  ['shopping', 'ledger', '购物清单 → 账本'],
  ['sxm', 'shopping', '省心买 → 购物清单'],
  ['ledger', 'report', '账本 → 报告'],
  ['learn', 'report', '学习 → 报告'],
  ['mockExam', 'report', '模考成绩 → 报告']
];
for (const [from, to, label] of BREAKPOINTS) {
  t(`断点已接上：${label}`, edges.some((e) => e.from === from && e.to === to), '');
}

// ── 小程序端页内回路（2026-11-28 独立复核发现：learnCommunity 只有 H5 能回学习）──
for (const id of ['learnCommunity']) {
  const n = nodes.find((x) => x.id === id);
  if (!n) continue;
  const rel = pageFileOf(n.route);
  const src = exists(rel) ? read(rel) : '';
  t(
    `${id} 挂了 FlowNextSteps（小程序端也要有页内回路）`,
    flowTagRe(id).test(flatSrc(src)),
    'SubPageHeader 只在 H5 渲染 ⇒ 小程序端这页会没有回到学习的入口'
  );
}

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
