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

const E = (from: string, to: string): FlowEdge => ({ from, to });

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
  E('library', 'prefs'),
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
  E('learn', 'learnDetail'),
  E('learn', 'learnWords'),
  E('learn', 'learnCommunity'),
  E('learn', 'questionBank'),
  E('learn', 'questionBankMistakes'),
  E('learn', 'papers'),
  E('learn', 'mockExam'),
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

const NODE_BY_ID = new Map(FLOW_NODES.map((n) => [n.id, n]));

export function flowNode(id: string): FlowNode | undefined {
  return NODE_BY_ID.get(id);
}

/** 某节点的下一步（出边） */
export function flowNextSteps(from: string): FlowNode[] {
  return FLOW_EDGES.filter((e) => e.from === from)
    .map((e) => NODE_BY_ID.get(e.to))
    .filter((n): n is FlowNode => !!n);
}

/** 某节点的上一步（入边） */
export function flowPrevSteps(to: string): FlowNode[] {
  return FLOW_EDGES.filter((e) => e.to === to)
    .map((e) => NODE_BY_ID.get(e.from))
    .filter((n): n is FlowNode => !!n);
}

/**
 * 按流程图跳页：tabBar 页必须 switchTab（小程序端 navigateTo 到 tab 页会失败），
 * 其余 navigateTo。失败时如实提示，不静默吞掉。
 */
export function openFlowNode(node: FlowNode): void {
  const go = node.tab
    ? Taro.switchTab({ url: node.route })
    : Taro.navigateTo({ url: node.route });
  Promise.resolve(go).catch((err) => {
    console.warn('[flow] navigate failed:', node.route, err);
    Taro.showToast({ title: '页面打开失败', icon: 'none' });
  });
}
