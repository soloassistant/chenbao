/**
 * 模拟考组卷门禁（2026-11-11）
 *
 * 守两件事：
 *   A. **映射表不能腐化** —— 真题单元 → 题库考点的映射表是人工维护的（paperExamMap.ts），
 *      一旦题库的考点闭集变了、映射还指着旧考点，组卷就会静默抽不出题。
 *      这里逐条断言：学科在 SUBJECTS_BY_EXAM 里、考点在 SYLLABUS_TOPICS 闭集里、考点非空。
 *   B. **组卷行为** —— 只抽范围内的题、轮转覆盖多考点、题库不够时如实报缺口、
 *      及格线/时长算对、卷面写明「不是原卷真题」、同 seed 可复现、判分复用题库口径。
 *
 * 用 esbuild 就地编译 src 源码跑（不走 dist —— terser 会改名，断言会失焦）。
 */
import esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    fail++;
    console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`);
  }
};

const HARNESS = `
import { buildMockExam, gradeMockExam } from './data/mockExam';
import { PAPER_EXAM_BINDINGS, GAOKAO_SUBJECT_BINDINGS } from './data/paperExamMap';
import { SUBJECTS_BY_EXAM, SYLLABUS_TOPICS } from './types/questionBank';
globalThis.__t = { buildMockExam, gradeMockExam, PAPER_EXAM_BINDINGS, GAOKAO_SUBJECT_BINDINGS, SUBJECTS_BY_EXAM, SYLLABUS_TOPICS };
`;

const built = await esbuild
  .build({
    stdin: { contents: HARNESS, loader: 'ts', resolveDir: path.join(ROOT, 'src') },
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    write: false,
    minify: false,
    treeShaking: false
  })
  .catch((e) => {
    console.error('[FAIL] esbuild 编译失败：', e && e.message ? e.message : e);
    process.exit(2);
  });

const sandbox = { console, globalThis: undefined };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
try {
  vm.runInContext(built.outputFiles[0].text, sandbox);
} catch (e) {
  console.error('[FAIL] 求值失败：', e && e.message ? e.message : e);
  process.exit(2);
}
const T = sandbox.__t;
if (!T || typeof T.buildMockExam !== 'function') {
  console.error('[FAIL] 未取到 buildMockExam —— harness 没跑到被测逻辑（harness 问题，不是通过）');
  process.exit(2);
}

const mkQ = (id, over = {}) => ({
  id,
  stemHash: `h-${id}`,
  stem: `题干 ${id}`,
  options: [
    { key: 'A', text: '选项 A' },
    { key: 'B', text: '选项 B' },
    { key: 'C', text: '选项 C' },
    { key: 'D', text: '选项 D' }
  ],
  type: 'single',
  answerKey: 'A',
  explanation: '解析',
  examSystem: 'alevel',
  board: 'edexcel',
  subject: 'mathematics',
  level: 'a2',
  knowledgeTags: ['integration'],
  difficulty: 2,
  source: 'manual',
  langCode: 'zh',
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  ...over
});

console.log('\n── A. 映射表自身的合法性（不能腐化） ──');
const allBindings = [
  ...Object.entries(T.PAPER_EXAM_BINDINGS),
  ...Object.entries(T.GAOKAO_SUBJECT_BINDINGS)
];
ok(allBindings.length > 0, `映射表非空（${allBindings.length} 条）`);
let badSubject = [];
let badTag = [];
let emptyTag = [];
for (const [key, b] of allBindings) {
  const subjects = T.SUBJECTS_BY_EXAM[b.examSystem] || [];
  if (!subjects.includes(b.subject)) badSubject.push(`${key} → ${b.examSystem}:${b.subject}`);
  const closed = T.SYLLABUS_TOPICS[`${b.examSystem}:${b.subject}`] || [];
  if (!Array.isArray(b.tags) || b.tags.length === 0) emptyTag.push(key);
  for (const tag of b.tags || []) {
    if (!closed.includes(tag)) badTag.push(`${key} → ${tag}`);
  }
}
ok(badSubject.length === 0, '每条映射的学科都在 SUBJECTS_BY_EXAM 里', badSubject.join(', '));
ok(badTag.length === 0, '每条映射的考点都在 SYLLABUS_TOPICS 闭集里', badTag.join(', '));
ok(emptyTag.length === 0, '每条映射至少有一个考点', emptyTag.join(', '));

console.log('\n── B. 组卷行为 ──');
const allTags = ['integration', 'differentiation', 'kinematics'];
const bank = [
  mkQ('q1', { knowledgeTags: ['integration'] }),
  mkQ('q2', { knowledgeTags: ['differentiation'] }),
  mkQ('q3', { knowledgeTags: ['kinematics'] }),
  mkQ('q4', { knowledgeTags: ['integration', 'differentiation'] }),
  mkQ('other-subject', { subject: 'physics', knowledgeTags: ['integration'] }),
  mkQ('other-system', { examSystem: 'ap', subject: 'calculus', knowledgeTags: ['integration'] })
];

ok(T.buildMockExam([], { title: '空', examSystem: 'alevel', subject: 'mathematics', tags: allTags }) === null,
  '空题库 → 返回 null（组不了卷）');
ok(
  T.buildMockExam(bank, { title: 'x', examSystem: 'igcse', subject: 'mathematics', tags: allTags }) === null,
  '体系对不上 → 返回 null'
);

const plan = T.buildMockExam(bank, {
  title: '测试卷',
  examSystem: 'alevel',
  subject: 'mathematics',
  tags: allTags,
  seed: 42
});
ok(!!plan, '正常组卷成功');
const byId = new Map(bank.map((q) => [q.id, q]));
const picked = plan.questionIds.map((id) => byId.get(id)).filter(Boolean);
ok(picked.length === 4, `只抽范围内的题（抽到 ${picked.length} 题，范围外 2 题被排除）`);
ok(
  picked.every((q) => q.examSystem === 'alevel' && q.subject === 'mathematics' && q.knowledgeTags.some((t) => allTags.includes(t))),
  '每道抽中的题都在考范围内'
);
const covered = plan.coverage.filter((c) => c.count > 0).map((c) => c.tag);
ok(covered.length >= 3, `轮转抽题覆盖多个考点（${covered.join('、')}）`);
ok(plan.totalScore === plan.total * plan.scorePerQuestion, '总分 = 题数 × 每题分值');
ok(plan.passScore === Math.ceil(plan.totalScore * 0.6), '及格线 = 60%');
ok(plan.durationMin >= 10 && plan.durationMin <= 120, `时长在 10–120 分钟（${plan.durationMin}）`);
ok(plan.shortage === 16, `题库不够时如实报缺口（shortage=${plan.shortage}）`);
ok(/不是原卷真题/.test(plan.sourceNote), '卷面写明「不是原卷真题」（诚实性）');

const short = T.buildMockExam(bank, {
  title: '题少的卷',
  examSystem: 'alevel',
  subject: 'mathematics',
  tags: ['kinematics'],
  targetCount: 20
});
ok(short.total === 1, `题库不够时只抽有的（${short.total} 题）`);
ok(short.shortage === 19, `如实报缺口（shortage=${short.shortage}）`);

const planA = T.buildMockExam(bank, { title: 'r', examSystem: 'alevel', subject: 'mathematics', tags: allTags, seed: 7 });
const planB = T.buildMockExam(bank, { title: 'r', examSystem: 'alevel', subject: 'mathematics', tags: allTags, seed: 7 });
ok(JSON.stringify(planA.questionIds) === JSON.stringify(planB.questionIds), '同 seed → 同样的组卷顺序（可复现）');

const defOpts = { title: '默认题型', examSystem: 'alevel', subject: 'mathematics', tags: ['integration'] };
ok(!!T.buildMockExam([mkQ('m1', { type: 'multi', answerKey: ['A', 'B'] })], defOpts), '默认把多选纳入组卷');
ok(!!T.buildMockExam([mkQ('f1', { type: 'fill', answerKey: ['x=2'], options: [] })], defOpts), '默认把填空纳入组卷');

console.log('\n── C. 判分复用题库口径 ──');
const res = T.gradeMockExam([mkQ('g1'), mkQ('g2')], { g1: 'A', g2: 'B' });
ok(res.correctCount === 1, `判分正确（答对 ${res.correctCount}/2）`);
ok(res.score === 5 && res.totalScore === 10, '得分按每题 5 分');
ok(res.pass === false, '未达 60% → 不通过');
const res2 = T.gradeMockExam([mkQ('g1')], { g1: 'A' });
ok(res2.pass === true, '满分 → 通过');
ok(res2.details[0].correct === true && res2.details[0].question.id === 'g1', '明细里带上题目本身（结果页要显示解析）');

console.log('\n── D. 题库模式：多选 / 填空（jsdom 真渲染 + 真交互） ──');
/* 桩：只替换平台层，React 用真包；这样 onInput / 点击会真的驱动页面 state。 */
const TARO_STUB = `
const Taro = {
  getCurrentInstance: () => ({ router: { params: globalThis.__ROUTER__ || {} } }),
  redirectTo: (opt) => { globalThis.__REDIRECT__ = (opt && opt.url) || ''; return Promise.resolve(); },
  reLaunch: () => Promise.resolve(),
  navigateBack: () => Promise.resolve(),
  showToast: () => Promise.resolve(),
  getCurrentPages: () => []
};
export const useRouter = () => ({ params: globalThis.__ROUTER__ || {} });
export default Taro;
`;
const COMPONENTS_STUB = `
import React from 'react';
const h = React.createElement;
const box = (tag) => (p) => h(tag, { className: p.className, onClick: p.onClick, role: p.role, 'aria-label': p['aria-label'] }, p.children);
export const View = box('div');
export const Text = box('span');
const field = (tag) => (p) => h(tag, {
  className: p.className,
  value: p.value === undefined || p.value === null ? '' : p.value,
  placeholder: p.placeholder,
  onChange: (e) => { if (p.onInput) p.onInput({ detail: { value: e.target.value } }); }
});
export const Input = field('input');
export const Textarea = field('textarea');
/* 题面图（2026-12-13）：mockExam 页会 import Image。
   ⚠️ 这个导出必须留着：少了它，esbuild 打桩会报
   「No matching export in "pstub:@tarojs/components"」⇒ 页面构建不出来、整组断言形同虚设。 */
export const Image = (p) => h('img', {
  className: p.className,
  src: p.src,
  alt: p.alt || '',
  onError: p.onError
});
export default { View, Text, Input, Textarea, Image };
`;
const LANGUAGE_STUB = `
const t = (k, params) => {
  let s = String(k);
  if (params) Object.keys(params).forEach((key) => { s = s.split('{' + key + '}').join(String(params[key])); });
  return s;
};
export const useT = () => t;
`;
const THEME_STUB = `
export const brandVars = () => ({});
export const themeModeClass = () => '';
export const useThemeMode = () => ({ resolved: 'light' });
export const useThemeStore = () => ({ theme: 'light' });
`;
const BANK_STUB = `
export function loadQuestionBank() { return { status: 'ok', questions: globalThis.__QUESTIONS__ || [] }; }
`;
const REPO_STUB = `export function createQuestionBankRepo() { return { add() {} }; }`;
const PAPERGEN_STUB = `export async function generateQuestions() { return { ok: false, reason: 'ai-unavailable' }; }`;
const PAPER_EXAM_STUB = `
export const buildPaperQuestionViews = () => [];
export const getPaperDurationMin = () => 90;
export const getPaperStructure = () => null;
/* 自评区要「按题号取给分点」；桩给空数组 ⇒ 页面走「没有给分点就不自评」那条路。
   ⚠️ 这个导出必须留着：少了它，esbuild 打桩会直接报
   「No matching export in "pstub:@/services/paperExam"」，
   D 组（jsdom 真渲染）整组连页面都构建不出来 ⇒ 断言形同虚设。 */
export const getPaperMarkPoints = () => [];
export const gradePaperObjective = () => [];
export const loadPaperExamSession = () => ({ status: 'missing' });
export const resolvePaperTiming = () => ({ startedAt: Date.now(), left: 5400, phase: 'exam' });
export const savePaperExamSession = () => true;
`;
const PAPER_AI_STUB = `export async function gradeWrittenWithAi() { return { ok: false, reason: 'ai-unavailable' }; }`;
/* 成绩视图会静态引入错题讲解；这里只验「交卷后进入成绩视图」，不触发模型调用 */
const MOCK_REVIEW_STUB = `
export function loadStoredReview() { return null; }
export function reviewWrongAnswers() { return Promise.resolve({ ok: false, reason: 'ai-unavailable' }); }
export function saveStoredReview() {}
`;
const APP_STORAGE_STUB = `
const mem = (globalThis.__STORE__ = globalThis.__STORE__ || new Map());
const unwrap = (raw) => {
  try { const o = JSON.parse(raw); return o && typeof o === 'object' && !Array.isArray(o) && 'data' in o ? o.data : o; } catch (e) { return ''; }
};
export function appStorage() {
  return {
    getStorageSync(k) { return mem.has(k) ? unwrap(mem.get(k)) : ''; },
    setStorageSync(k, v) { mem.set(k, JSON.stringify({ data: v === undefined ? '' : v })); }
  };
}
`;
const A11Y_STUB = `export const pressableProps = (label) => ({ role: 'button', 'aria-label': label || '' });`;
const EXTERNAL_STUB = `export async function openExternalPage() { return 'failed'; }`;
const STYLE_STUB = `const s = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? k : undefined) }); export default s;`;
const PAGE_STUBS = {
  '@tarojs/taro': TARO_STUB, '@tarojs/components': COMPONENTS_STUB,
  '@/store/language': LANGUAGE_STUB, '@/store/theme': THEME_STUB,
  '@/data/questionBankQuery': BANK_STUB, '@/data/questionBankRepo': REPO_STUB,
  '@/services/paperGen': PAPERGEN_STUB, '@/services/paperExam': PAPER_EXAM_STUB,
  '@/services/paperAiGrading': PAPER_AI_STUB, '@/services/mockReview': MOCK_REVIEW_STUB,
  '@/utils/appStorage': APP_STORAGE_STUB,
  '@/utils/a11y': A11Y_STUB, '@/utils/externalLink': EXTERNAL_STUB
};
function pageStubPlugin() {
  return {
    name: 'page-stubs',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        if (PAGE_STUBS[args.path]) return { path: args.path, namespace: 'pstub' };
        if (args.path.endsWith('.scss')) return { path: 'style', namespace: 'pstub' };
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'pstub' }, (args) => ({
        contents: PAGE_STUBS[args.path] || STYLE_STUB,
        loader: 'js',
        resolveDir: ROOT
      }));
    }
  };
}
let pageOk = false;
let pageWhy = '';
try {
  const PAGE_HARNESS = `
import * as PageMod from '@/pages/mockExam/index';
import * as MockExam from '@/data/mockExam';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { loadMockExamSession } from '@/data/mockExam';
import { appStorage } from '@/utils/appStorage';
(globalThis as any).__API__ = {
  page: (PageMod as any).default,
  MockExam, React, createRoot, act: React.act,
  readSession: () => loadMockExamSession(appStorage())
};
`;
  const builtPage = await esbuild.build({
    stdin: { contents: PAGE_HARNESS, resolveDir: path.join(ROOT, 'src'), sourcefile: 'mockexam-page.ts', loader: 'ts' },
    bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' },
    alias: { '@': path.join(ROOT, 'src') }, nodePaths: [path.join(ROOT, 'node_modules')],
    plugins: [pageStubPlugin()]
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mockexam-page-'));
  const bundlePath = path.join(tmpDir, 'bundle.mjs');
  fs.writeFileSync(bundlePath, builtPage.outputFiles[0].text);
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' });
  const W = dom.window;
  for (const [k, v] of Object.entries({
    window: W, document: W.document, HTMLElement: W.HTMLElement, Node: W.Node,
    Event: W.Event, MouseEvent: W.MouseEvent, getComputedStyle: W.getComputedStyle, navigator: W.navigator
  })) {
    try { Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); }
    catch { globalThis[k] = v; }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const pageQ = (id, over) => mkQ(id, {
    stem: `stem ${id}`,
    knowledgeTags: ['integration'],
    options: [{ key: 'A', text: 'alpha' }, { key: 'B', text: 'beta' }, { key: 'C', text: 'gamma' }],
    ...over
  });
  globalThis.__QUESTIONS__ = [
    pageQ('multi1', { type: 'multi', answerKey: ['A', 'C'] }),
    pageQ('fill1', { type: 'fill', answerKey: ['x=2', 'y=3'], options: [] }),
    /* 2026-12-09 组卷页上线后，模考要够 5 题才能开考（开考前阻断的题量下限），
     * 补 3 道单选题，让 D 组仍然是真的「组卷 → 开考 → 作答 → 交卷」全流程。
     * 选项文字与多选/填空区分开：多选靠「alpha/gamma」识别，单选固定选错（three）。 */
    pageQ('single1', { type: 'single', answerKey: 'A', options: [{ key: 'A', text: 'one' }, { key: 'B', text: 'two' }, { key: 'C', text: 'three' }] }),
    pageQ('single2', { type: 'single', answerKey: 'A', options: [{ key: 'A', text: 'one' }, { key: 'B', text: 'two' }, { key: 'C', text: 'three' }] }),
    pageQ('single3', { type: 'single', answerKey: 'A', options: [{ key: 'A', text: 'one' }, { key: 'B', text: 'two' }, { key: 'C', text: 'three' }] })
  ];
  globalThis.__ROUTER__ = { examSystem: 'alevel', subject: 'mathematics', tags: 'integration' };
  await import(pathToFileURL(bundlePath).href);
  const api = globalThis.__API__;
  const container = W.document.getElementById('root');
  const click = async (el) => {
    if (!el) return false;
    await api.act(async () => { el.dispatchEvent(new W.MouseEvent('click', { bubbles: true })); });
    return true;
  };
  const clickText = (label) =>
    click([...container.querySelectorAll('*')].find((n) => n.children.length === 0 && n.textContent.trim() === label));
  const options = () => [...container.querySelectorAll('.option')];
  const clickOption = (frag) => click(options().find((el) => el.textContent.includes(frag)));
  const fills = () => [...container.querySelectorAll('input.fillInput')];
  const type = async (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype, 'value').set;
    await api.act(async () => {
      setter.call(el, value);
      el.dispatchEvent(new W.Event('input', { bubbles: true }));
    });
  };
  const mount = async () => {
    const root = api.createRoot(container);
    await api.act(async () => { root.render(api.React.createElement(api.page)); });
    return root;
  };
  const answerRound = async ({ multi, fill, total }) => {
    let multiActive = -1;
    let fillCount = -1;
    for (let i = 0; i < total; i++) {
      if (options().length) {
        /* 多选题用「含 alpha 的选项组」认出来（页面对多选/单选渲染同一套 .option） */
        if (options().some((el) => el.textContent.includes('alpha'))) {
          for (const frag of multi) if (!(await clickOption(frag))) return { ok: false, why: `找不到多选选项 ${frag}` };
          multiActive = options().filter((el) => el.className.includes('optionActive')).length;
        } else {
          await clickOption('three'); // 单选题固定选错，避免把多选/填空的判分断言掩盖掉
        }
      } else if (fills().length) {
        fillCount = fills().length;
        if (fillCount !== fill.length) return { ok: false, why: `填空输入框 ${fillCount} 个，期望 ${fill.length} 个` };
        for (let k = 0; k < fillCount; k++) await type(fills()[k], fill[k]);
      } else {
        return { ok: false, why: `第 ${i + 1} 题没有任何作答控件` };
      }
      if (i < total - 1 && !(await clickText('mock.next'))) return { ok: false, why: '找不到下一题按钮' };
    }
    return { ok: true, multiActive, fillCount };
  };
  const submit = async () => {
    const btn = container.querySelector('.primaryBtn');
    if (!btn) return false;
    await api.act(async () => { btn.dispatchEvent(new W.MouseEvent('click', { bubbles: true })); });
    return true;
  };
  /* 组卷页（2026-12-09）：进页面先是组卷，点「开始考试」才进卷面 —— 测试也跟着走这一步 */
  const startExam = async () => {
    if (!(await clickText('mock.setupStart'))) return false;
    return !!container.querySelector('.questionStem');
  };
  let root = await mount();
  ok(await startExam(), '组卷页可开考（点「开始考试」进入卷面）', '页面可能停在组卷页或「无法开考」');
  const good = await answerRound({ multi: ['alpha', 'gamma'], fill: [' X = 2 ', 'ｙ＝３'], total: 5 });
  ok(good.ok, '多选可多选、填空可输入', good.why || '');
  ok(good.multiActive === 2, `多选两项可同时选中（active=${good.multiActive}）`);
  ok(good.fillCount === 2, `填空按空位渲染输入框（${good.fillCount} 个）`);
  ok(await submit(), '交卷按钮可达');
  const redirect = String(globalThis.__REDIRECT__ || '');
  ok(/\/pages\/mockExam\/index\?view=result/.test(redirect), '交卷进入成绩视图（mockExam?view=result）');
  const s1 = api.readSession();
  ok(!!s1, '交卷后写入会话（可判分）');
  if (s1) {
    const r1 = api.MockExam.gradeMockExam(s1.questions, s1.responses, s1.plan.scorePerQuestion);
    ok(r1.correctCount === 2, `多选全对 + 填空归一化后都判对（${r1.correctCount}/2）`);
    ok(
      r1.details.filter((d) => d.question.id === 'multi1' || d.question.id === 'fill1').every((d) => d.correct),
      '逐题 correct 与单选口径一致（布尔）'
    );
  }
  /* 按交卷跳转的目标参数重新挂载：必须进入成绩视图（不是重新组卷开考） */
  const resultParams = Object.fromEntries(new URLSearchParams(redirect.split('?')[1] || ''));
  await api.act(async () => { root.unmount(); });
  globalThis.__ROUTER__ = resultParams;
  root = await mount();
  ok(
    container.textContent.includes('mock.resultTitle'),
    '交卷后进入成绩视图（成绩单已渲染）',
    container.textContent.slice(0, 80)
  );
  await api.act(async () => { root.unmount(); });
  globalThis.__ROUTER__ = { examSystem: 'alevel', subject: 'mathematics', tags: 'integration' };
  globalThis.__REDIRECT__ = '';
  root = await mount();
  ok(await startExam(), '第二场同样能组卷开考');
  const bad = await answerRound({ multi: ['alpha'], fill: ['x=2', 'y=4'], total: 5 });
  ok(bad.ok, '第二场同样能作答', bad.why || '');
  ok(await submit(), '第二场交卷按钮可达');
  const s2 = api.readSession();
  const r2 = s2 ? api.MockExam.gradeMockExam(s2.questions, s2.responses, s2.plan.scorePerQuestion) : null;
  ok(!!r2 && r2.correctCount === 0, `多选漏选不给分、填空错一空判错（${r2 ? r2.correctCount : '?'}/2）`);
  ok(!!r2 && r2.details.find((d) => d.question.id === 'multi1').correct === false, '多选按全对才得分（部分选中判错）');
  ok(!!r2 && r2.details.find((d) => d.question.id === 'fill1').correct === false, '填空按答案归一化规则比对（错值判错）');
  await api.act(async () => { root.unmount(); });
  pageOk = true;
} catch (err) {
  pageWhy = String(err && err.stack ? err.stack : err);
}
ok(pageOk, 'D 组页面对多用例完整跑通（无 harness 异常）', pageWhy);
console.log('\n──────────────────────────────────────────────────────────');
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
console.log('──────────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
