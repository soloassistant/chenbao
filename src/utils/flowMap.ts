import Taro from '@tarojs/taro';

/**
 * 主干流程图（2026-11-27）——把「页面之间的流程」变成**代码**，而不是散落在各页的手工跳转。
 *
 * 为什么要它：此前全站 29 个路由虽然都有入链、没有孤岛，但**闭环是断的**：
 *   · 报告页只进不出（复盘完没有下一步）
 *   · 日历、收件箱、AI 助手、会员页没有任何出链
 *   · 热点看完一篇没有「去学习」的路
 *   · 购物清单记完一笔没有「去账本」的路
 *   · 省心买比完价只能回「我的」，回不到购物清单
 * ⇒ 这些断点散着补，下个版本又会长回来。
 * ⇒ 现在把流程写成一张图：**加一条流程 = 在这张图里加一行 + 在页面上放一个组件**，
 *    并且有门禁（.tools/verify-flow-links.mjs）盯着它不许烂掉。
 *
 * 口径纪律：
 *   · tabBar 页（briefing/inbox/library/calendar/mine）必须用 switchTab，
 *     navigateTo 到 tab 页在小程序端会失败 ⇒ tab 标记不能省。
 *   · 图里的边必须**在代码里真的能跳**（门禁逐条核对路由字符串）。
 */

export type FlowStage = 'today' | 'learn' | 'consume' | 'review';

export interface FlowNode {
  /** 节点 id（页面级唯一） */
  id: string;
  /** 页面路由（与 app.config.ts 一致） */
  route: string;
  /** 所属阶段：今日 / 学习 / 消费 / 复盘 */
  stage: FlowStage;
  /** 是否 tabBar 页（决定 switchTab / navigateTo） */
  tab?: boolean;
  /** 展示名（i18n key，语言字典里 flow.node.<id>） */
  titleKey: string;
}

export interface FlowEdge {
  /** 起点节点 id */
  from: string;
  /** 终点节点 id */
  to: string;
  /**
   * 该边**必须**携带的查询参数名。
   * 目标页按这些参数取数据（learnDetail 要 courseId、learnWords 要 lang、prefs 要 focus）
   * ⇒ 缺了就进空态/错态。门禁据此核对「起点页是否真的提供了」。
   */
  requires?: string[];
  /** 该边的静态查询参数（对所有起点都一样的，例如 library → prefs 的 focus=sources） */
  params?: Record<string, string>;
  /**
   * 这条边只属于哪条学习赛道（2026-12-03）。
   *
   * 为什么需要：学习页是**两条赛道**（语言 / 学科），但 flowNextSteps 只按 from 出处出边，
   * ⇒ 学科标签页底部会列出「课程详情 / 背单词」，语言标签页底部也会列出「题库 / 错题本」，
   * 与页面自己写的「两条赛道进度互不干扰」直接矛盾。
   * 不标 track = 两条赛道共用（社区、报告）。
   */
  track?: 'language' | 'subject';
}

/** 一条「下一步」：节点 + 这条边的参数语义 */
export interface FlowStep extends FlowNode {
  requires?: string[];
  params?: Record<string, string>;
  /** 这条边属于哪条学习赛道（见 FlowEdge.track） */
  track?: 'language' | 'subject';
}

const N = (
  id: string,
  route: string,
  stage: FlowStage,
  titleKey: string,
  tab = false
): FlowNode => ({ id, route, stage, titleKey, tab });

/** 全站 29 个路由都在图里（login 是入口，无上游） */
export const FLOW_NODES: FlowNode[] = [
  // ── 今日 ──
  N('briefing', '/pages/briefing/index', 'today', 'flow.node.briefing', true),
  N('inbox', '/pages/inbox/index', 'today', 'flow.node.inbox', true),
  N('library', '/pages/library/index', 'today', 'flow.node.library', true),
  N('calendar', '/pages/calendar/index', 'today', 'flow.node.calendar', true),
  N('mine', '/pages/mine/index', 'today', 'flow.node.mine', true),
  N('search', '/pages/search/index', 'today', 'flow.node.search'),
  N('assistant', '/pages/assistant/index', 'today', 'flow.node.assistant'),
  N('notify', '/pages/notify/index', 'today', 'flow.node.notify'),
  N('prefs', '/pages/prefs/index', 'today', 'flow.node.prefs'),
  N('membership', '/pages/membership/index', 'today', 'flow.node.membership'),
  N('sport', '/pages/sport/index', 'today', 'flow.node.sport'),
  N('trade', '/pages/trade/index', 'today', 'flow.node.trade'),
  N('login', '/pages/login/index', 'today', 'flow.node.login'),

  // ── 学习 ──
  N('learn', '/pages/learn/index', 'learn', 'flow.node.learn'),
  N('learnDetail', '/pages/learnDetail/index', 'learn', 'flow.node.learnDetail'),
  N('learnWords', '/pages/learnWords/index', 'learn', 'flow.node.learnWords'),
  N('learnCommunity', '/pages/learnCommunity/index', 'learn', 'flow.node.learnCommunity'),
  N('questionBank', '/pages/questionBank/index', 'learn', 'flow.node.questionBank'),
  N('questionBankAnswer', '/pages/questionBankAnswer/index', 'learn', 'flow.node.questionBankAnswer'),
  N('questionBankMistakes', '/pages/questionBankMistakes/index', 'learn', 'flow.node.questionBankMistakes'),
  N('questionBankImport', '/pages/questionBankImport/index', 'learn', 'flow.node.questionBankImport'),
  N('papers', '/pages/papers/index', 'learn', 'flow.node.papers'),
  N('mockExam', '/pages/mockExam/index', 'learn', 'flow.node.mockExam'),
  N('mockExamResult', '/pages/mockExamResult/index', 'learn', 'flow.node.mockExamResult'),

  // ── 消费 ──
  N('shopping', '/pages/shopping/index', 'consume', 'flow.node.shopping'),
  N('sxm', '/pages/sxm/index', 'consume', 'flow.node.sxm'),
  N('ledger', '/pages/ledger/index', 'consume', 'flow.node.ledger'),
  N('ledgerImport', '/pages/ledgerImport/index', 'consume', 'flow.node.ledgerImport'),

  // ── 复盘 ──
  N('report', '/pages/report/index', 'review', 'flow.node.report')
];

const E = (
  from: string,
  to: string,
  opts?: { requires?: string[]; params?: Record<string, string>; track?: 'language' | 'subject' }
): FlowEdge => ({ from, to, ...(opts || {}) });

/**
 * 主干边。原则：**每个节点至少一条入边、一条出边**（login 除外，它是入口）。
 * 凡是「用户在这个页面干完一件事之后，自然会想去哪儿」，就写一条边。
 */
export const FLOW_EDGES: FlowEdge[] = [
  // ── 今日层：晨报是总入口 ──
  E('briefing', 'library'),
  E('briefing', 'learn'),
  E('briefing', 'ledger'),
  E('briefing', 'shopping'),
  E('briefing', 'calendar'),
  E('briefing', 'inbox'),
  E('briefing', 'search'),
  E('briefing', 'sport'),
  E('briefing', 'trade'),
  E('briefing', 'notify'),

  // ── 今日层：热点 → 学习（断点①）──
  E('library', 'learn'),
  E('library', 'papers'),
  // 热点页自己的入口带 ?focus=sources（来源面板自动展开）⇒ 「接下来」这条也得带，
  // 否则用户点了「设置」却看不到来源面板，等于这条边没有意义。
  E('library', 'prefs', { requires: ['focus'], params: { focus: 'sources' } }),
  E('library', 'membership'),
  E('library', 'mine'),

  // ── 今日层：日历 / 收件箱 的出链（断点②③）──
  E('calendar', 'learn'),
  E('calendar', 'ledger'),
  E('calendar', 'briefing'),
  E('inbox', 'ledger'),
  E('inbox', 'shopping'),
  E('inbox', 'briefing'),

  // ── 今日层：其余页面的出链 ──
  E('search', 'library'),
  E('search', 'briefing'),
  E('assistant', 'briefing'),
  E('notify', 'briefing'),
  E('prefs', 'report'),
  E('membership', 'mine'),
  E('sport', 'briefing'),
  E('trade', 'briefing'),
  E('mine', 'learn'),
  E('mine', 'ledger'),
  E('mine', 'shopping'),
  E('mine', 'library'),
  E('mine', 'assistant'),
  E('mine', 'notify'),
  E('mine', 'sport'),
  // 注：「我的」页不放「接下来」区块 —— verify:layout-pages 有「我的页总高 ≤1.8 屏」的 IA 约束
  //（2026-10 的 IA 瘦身成果不许回潮）⇒ 「我的」是入口聚合页（九宫格），再加一层是重复。

  // ── 学习层：learn 是学习线的枢纽 ──
  // 这两条必须带参数，否则目标页进空态：
  //   learnDetail 按 ?courseId= 找课程（缺 ⇒ 「课程缺失」空页）
  //   learnWords 按 ?lang= 选语种（缺 ⇒ 强制落到英语）
  // 两条赛道（2026-12-03）：track 标了只属于该赛道，不标 = 共用（社区 / 报告）。
  E('learn', 'learnDetail', { requires: ['courseId'], track: 'language' }),
  E('learn', 'learnWords', { requires: ['lang'], track: 'language' }),
  E('learn', 'learnCommunity'),
  E('learn', 'questionBank', { track: 'subject' }),
  E('learn', 'questionBankMistakes', { track: 'subject' }),
  E('learn', 'papers', { track: 'subject' }),
  E('learn', 'mockExam', { track: 'subject' }),
  E('learn', 'report'),

  // ── 学习层：题库/模考/论文 的回路 ──
  E('learnDetail', 'learn'),
  E('learnWords', 'learn'),
  E('learnCommunity', 'learn'),
  E('questionBank', 'questionBankAnswer'),
  E('questionBank', 'questionBankMistakes'),
  E('questionBank', 'questionBankImport'),
  E('questionBankAnswer', 'questionBank'),
  E('questionBankMistakes', 'questionBankAnswer'),
  E('questionBankImport', 'questionBank'),
  E('papers', 'learn'),
  E('mockExam', 'mockExamResult'),
  E('mockExamResult', 'questionBank'),
  E('mockExamResult', 'report'),

  // ── 消费层：省钱 → 清单 → 账本 → 报告（断点④⑤⑥）──
  E('shopping', 'ledger'),
  E('shopping', 'sxm'),
  E('shopping', 'briefing'),
  E('sxm', 'shopping'),
  E('sxm', 'mine'),
  E('ledger', 'ledgerImport'),
  E('ledger', 'report'),
  E('ledger', 'briefing'),
  E('ledgerImport', 'ledger'),

  // ── 复盘层：报告要给出下一步，否则复盘完就断了 ──
  E('report', 'learn'),
  E('report', 'ledger'),
  E('report', 'library'),

  // ── 登录 ──
  E('login', 'briefing')
];

/**
 * 目标页**必须**带的入参（缺了就进空态）。
 *
 * 为什么单列一张表（而不是塞进节点定义）：
 *   · 节点定义要保持一行可读（29 个节点全在里面，塞参数会变成一堵墙）；
 *   · 这张表是**门禁能解析的**（.tools/verify-flow-links.mjs）——
 *     边可以偷偷把 requires 删掉，只有「目标页声明需要什么」才能反查出来。
 *
 * 判准：**缺了这个参数，目标页就只能显示空态**。
 *   learnDetail —— 没有 courseId 就 findCourse('') ⇒ 「课程缺失」空页
 *   learnWords  —— 没有 lang 就强制落英语（日/韩/中学习者拿错词表）
 * ⚠️ prefs 的 focus=sources 是**可选**（带了就自动展开来源面板，不带也能用）⇒ 不在这里。
 */
export const FLOW_NODE_REQUIRES: Record<string, string[]> = {
  learnDetail: ['courseId'],
  learnWords: ['lang']
};

const NODE_BY_ID = new Map(FLOW_NODES.map((n) => [n.id, n]));

export function flowNode(id: string): FlowNode | undefined {
  return NODE_BY_ID.get(id);
}

/** 某节点的下一步（出边）。返回带上这条边的参数语义（requires / params）。
 *
 *  `track`（2026-12-03）：学习页的两条赛道。传了就把**属于另一条赛道**的边滤掉；
 *  不传 = 返回全部（既有调用点与门禁脚本保持不变，向后兼容）。 */
export function flowNextSteps(from: string, track?: 'language' | 'subject'): FlowStep[] {
  const out: FlowStep[] = [];
  for (const e of FLOW_EDGES) {
    if (e.from !== from) continue;
    if (track && e.track && e.track !== track) continue;
    const n = NODE_BY_ID.get(e.to);
    if (!n) continue;
    out.push({
      ...n,
      ...(e.requires ? { requires: e.requires } : {}),
      ...(e.params ? { params: e.params } : {}),
      ...(e.track ? { track: e.track } : {})
    });
  }
  return out;
}

/** 某节点的上一步（入边） */
export function flowPrevSteps(to: string): FlowNode[] {
  return FLOW_EDGES.filter((e) => e.to === to)
    .map((e) => NODE_BY_ID.get(e.from))
    .filter((n): n is FlowNode => !!n);
}

/** 这条边会带哪些参数：requires（声明必须带的）∪ params（静态参数）∪ 目标页的必需入参 */
export function flowParamKeys(node: FlowStep): string[] {
  const keys = new Set<string>(node.requires || []);
  for (const k of Object.keys(node.params || {})) keys.add(k);
  // 目标页自己声明的必需入参也带上 —— 双保险：
  // 就算某条边忘了写 requires，运行时也不会把人送进空态（门禁另外会把这处漂移打红）。
  for (const k of FLOW_NODE_REQUIRES[node.id] || []) keys.add(k);
  return Array.from(keys);
}

/**
 * 拼目标页 URL：**只拼这条边声明需要的参数**。
 *
 * 为什么「只拼这条边需要的」：页面会把自己知道的一堆参数一起传进来
 * （学习页同时知道 courseId 与 lang），若无脑全拼，其它目标页会收到与自己无关的参数，
 * 还会掩盖「这条边其实缺参」这件事。
 *
 * 取值优先级：页面给的（extraParams）> 边上的静态参数（params）。
 * 缺参就不拼 —— 门禁负责保证不会缺（requires 的参数必须由起点页提供）。
 */
export function buildFlowUrl(node: FlowStep, extraParams?: Record<string, string>): string {
  const q: string[] = [];
  for (const k of flowParamKeys(node)) {
    const v = extraParams?.[k] ?? node.params?.[k];
    if (v === undefined || v === null || v === '') continue;
    q.push(`${k}=${encodeURIComponent(String(v))}`);
  }
  return q.length ? `${node.route}?${q.join('&')}` : node.route;
}

/**
 * 按流程图跳页：tabBar 页必须 switchTab（小程序端 navigateTo 到 tab 页会失败），
 * 其余 navigateTo。失败时如实提示，不静默吞掉。
 *
 * tabBar 页**不能带 query**（switchTab 不接受参数）⇒ 只用 route。
 *
 * 缺必需参数时**不跳**：目标页靠这个参数取数据（learnDetail 的 courseId、learnWords 的 lang），
 * 缺了就进「课程缺失」空页 —— 与其把人送进空页，不如如实说打不开。
 */
export function openFlowNode(node: FlowStep, extraParams?: Record<string, string>): void {
  if (node.tab) {
    Promise.resolve(Taro.switchTab({ url: node.route })).catch((err) => {
      console.warn('[flow] switchTab failed:', node.route, err);
      Taro.showToast({ title: '页面打开失败', icon: 'none' });
    });
    return;
  }
    const missing = flowParamKeys(node).filter((k) => {
      const v = extraParams?.[k] ?? node.params?.[k];
      return v === undefined || v === null || v === '';
    });
  if (missing.length) {
    console.warn('[flow] missing required params for', node.route, missing);
    Taro.showToast({ title: '页面打开失败', icon: 'none' });
    return;
  }
  const url = buildFlowUrl(node, extraParams);
  Promise.resolve(Taro.navigateTo({ url })).catch((err) => {
    console.warn('[flow] navigate failed:', url, err);
    Taro.showToast({ title: '页面打开失败', icon: 'none' });
  });
}
