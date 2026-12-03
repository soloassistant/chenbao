#!/usr/bin/env node
/**
 * verify-learn-domain.mjs —— 学习与题库域门禁（2026-11-29 第二轮审计，任务 A）。
 *
 * 覆盖本轮修的 1 个 P0 + 8 个 P1（全部**行为级**断言，不是「文件里出现过某符号」）：
 *   A-P0  学习页渲染期崩溃（整页白屏）：题库进度损坏/版本不符 ⇒ 学习页**不抛异常**、
 *         并渲染失败态（esbuild 编译 + vm 真跑组件渲染）。
 *   A-P1-1 评「忘了 / 有点难」**不减少**课程 learned（掌握集单调）⇒ 已通关课程不倒退、
 *         下一关不重新上锁。
 *   A-P1-2 每日队列按**日历日**配额：同一天连续取队列**不重复发**同一批新词；
 *         复习另设限额（与新词分开）。
 *   A-P1-3 评「忘了」的词**本轮队列里还会再出现**（就地重新入队 + 重新学习窗口）。
 *   A-P1-4 模拟考入口带的 query **能组出卷**（buildMockExam 不返 null）。
 *   A-P1-5 模考结果页**第二次进入不重复 record**；未作答的题**不计入错题**。
 *   A-P1-6 题库进度跨端合并后 **`correct + wrong === attempts`**。
 *   A-P1-7 英文界面下学习路径 / 课程详情 / 徽章**不出现中文**。
 *   A-P1-8 题目录错了**改得掉**（同题干不同内容 ⇒ 就地更新）与**删得掉**（UI 调用点）。
 *
 * 判别力自证：用 `git show HEAD:<file>` 取**改动前**版本跑本门禁 ⇒ **必须 FAIL**。
 *   用法：LEARN_SRC=<改动前的 src 目录> node .tools/verify-learn-domain.mjs
 *   （默认 LEARN_SRC=<仓库>/src；不设就是跑当前工作区）
 *
 * 运行：node .tools/verify-learn-domain.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/**
 * 被测源码根目录（src 目录）。
 * ⚠ 可用环境变量 LEARN_SRC 指向别处 —— 判别力自证时要拿**改动前**的版本跑一遍，
 *   不改这个脚本本体（复制一份 src 出来即可）。
 */
const SRC = process.env.LEARN_SRC ? path.resolve(process.env.LEARN_SRC) : path.join(REPO, 'src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const readOpt = (rel) => {
  try {
    return read(rel);
  } catch {
    return '';
  }
};

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: detail === undefined ? '' : String(detail) });
/** 去掉注释再匹配（否则「注释里提到 xxx」会被当成真的还在用） */
const stripComments = (src) =>
  String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

/** 中日韩字符（含全角标点）—— 英文界面里出现即视为「漏中文」 */
const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const hasCjk = (s) => CJK.test(String(s || ''));

/* ───────────────────────── 0. 桩模块 ───────────────────────── */

/** Taro 桩：内存 storage（复刻 Taro H5 的 {data:…} 信封），供 learn/achievements 读写 */
const TARO_STUB = `
const mem = (globalThis.__STORE__ = globalThis.__STORE__ || new Map());
function unwrap(raw) {
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === 'object' && !Array.isArray(o) && 'data' in o) return o.data;
    return o;
  } catch (e) { return ''; }
}
const Taro = {
  getStorageSync(k) { return mem.has(k) ? unwrap(mem.get(k)) : ''; },
  setStorageSync(k, v) { mem.set(k, JSON.stringify({ data: v === undefined ? '' : v })); },
  removeStorageSync(k) { mem.delete(k); },
  clearStorageSync() { mem.clear(); },
  showToast() { return Promise.resolve(); },
  showModal() { return Promise.resolve({ confirm: false, cancel: true }); },
  navigateTo() { return Promise.resolve(); },
  navigateBack() { return Promise.resolve(); },
  redirectTo() { return Promise.resolve(); },
  reLaunch() { return Promise.resolve(); },
  switchTab() { return Promise.resolve(); },
  getCurrentPages() { return []; },
  setClipboardData() { return Promise.resolve(); }
};
export default Taro;
export const useDidShow = () => {};
export const useRouter = () => ({ params: {} });
export const usePageScroll = () => {};
`;

/** React 桩：useMemo 真的执行工厂函数（这样组件体里的每段逻辑都会真跑一遍） */
const REACT_STUB = `
export const useState = (v) => [typeof v === 'function' ? v() : v, () => {}];
export const useEffect = () => {};
export const useMemo = (fn) => fn();
export const useCallback = (fn) => fn;
export const useRef = (v) => ({ current: v });
export default { useState, useEffect, useMemo, useCallback, useRef };
`;

/**
 * JSX 运行时桩：**记录渲染出来的 props** ⇒ 门禁能检查「失败态 / 已通关 / 锁定」这些
 * 用户看得见的结果，而不是只能看源码。
 */
const JSX_RUNTIME_STUB = `
export const Fragment = 'fragment';
const record = (props) => {
  const tree = (globalThis.__TREE__ = globalThis.__TREE__ || []);
  tree.push(props || {});
  return null;
};
export const jsx = (type, props) => record(props);
export const jsxs = (type, props) => record(props);
export default { Fragment, jsx, jsxs };
`;

/** Taro 组件桩 */
const COMPONENTS_STUB = `
const C = () => null;
export const View = C; export const Text = C; export const Input = C; export const ScrollView = C;
export const Textarea = C; export const Button = C; export const Image = C;
export default { View, Text, Input, ScrollView, Textarea, Button, Image };
`;

/** store 桩：useT 回显键名（方便门禁认文案），useLanguageStore 读运行时界面语言 */
const STORE_STUB = `
export const useT = () => (k, params) => {
  let s = String(k);
  if (params) Object.entries(params).forEach(([key, v]) => { s = s.split('{' + key + '}').join(String(v)); });
  return s;
};
export const useLanguageStore = (sel) => (globalThis.__UI_LANG__ || 'zh');
export const dict = { zh: {}, en: {} };
export default { useT, useLanguageStore };
`;

/** theme 桩 */
const THEME_STUB = `
export const brandVars = () => ({});
export const themeModeClass = () => '';
export const useThemeMode = () => ({ resolved: globalThis.__UI_THEME__ || 'light' });
export const useThemeStore = (sel) => (globalThis.__UI_THEME__ || 'light');
export default { brandVars, themeModeClass, useThemeMode, useThemeStore };
`;

/** 样式桩：把类名回显成 key（门禁据此认出 pathNodeDone / pathNodeLocked 等） */
const STYLE_STUB = `
const s = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? k : undefined) });
export default s;
`;

/** 组件桩（LearnSources / FlowNextSteps 等） */
const UI_STUB = `
const C = () => null;
export default C;
export const EmptyState = C;
export const SubPageHeader = C;
export const FlowNextSteps = C;
export const LearnSources = C;
export const PaperLibrary = C;
`;

/** appStorage 桩：与 TARO_STUB 共用 __STORE__（同一份数据） */
const APP_STORAGE_STUB = `
export function appStorage() {
  const mem = (globalThis.__STORE__ = globalThis.__STORE__ || new Map());
  return {
    getStorageSync(k) {
      if (!mem.has(k)) return '';
      const raw = mem.get(k);
      try {
        const o = JSON.parse(raw);
        if (o && typeof o === 'object' && !Array.isArray(o) && 'data' in o) return o.data;
        return o;
      } catch (e) { return ''; }
    },
    setStorageSync(k, v) { mem.set(k, JSON.stringify({ data: v === undefined ? '' : v })); }
  };
}
export default { appStorage };
`;

/** misc 桩 */
const MISC_STUB = `
export const pressableProps = (label) => ({ role: 'button', 'data-pressable': '1', 'aria-label': label || '' });
export const openClassroom = () => 'opened';
export const disabledAttr = (v) => v;
export const useSyncRefresh = () => {};
export const loadStoredReview = () => null;
export const reviewWrongAnswers = async () => ({ ok: false, reason: 'ai-unavailable' });
export const saveStoredReview = () => {};
export default {};
`;

const STUBS = {
  taro: TARO_STUB,
  react: REACT_STUB,
  jsxruntime: JSX_RUNTIME_STUB,
  components: COMPONENTS_STUB,
  store: STORE_STUB,
  theme: THEME_STUB,
  style: STYLE_STUB,
  ui: UI_STUB,
  appstorage: APP_STORAGE_STUB,
  misc: MISC_STUB
};

/**
 * 桩模块插件：只拦「打桩名单」里的 import，其余交给 esbuild 正常解析。
 * ⚠ 名单与 alias 不能重叠（用户插件的 onResolve 先于 alias 生效）。
 */
function stubPlugin(stubMap) {
  return {
    name: 'stub',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const p = args.path;
        if (stubMap[p]) return { path: stubMap[p], namespace: 'stub' };
        if (p.endsWith('.scss')) return { path: 'style', namespace: 'stub' };
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
        contents: STUBS[args.path] || 'export default {};',
        loader: 'js'
      }));
    }
  };
}

/** 在 vm 里跑一个 bundle，返回 sandbox（门禁通过 globalThis 与页面交互） */
async function runBundle({ entry, alias, plugins }) {
  const built = await esbuild.build({
    stdin: { contents: entry, resolveDir: SRC, sourcefile: 'verify-learn-domain-entry.ts', loader: 'ts' },
    bundle: true,
    format: 'iife',
    write: false,
    alias: alias || {},
    plugins: plugins || [],
    nodePaths: [path.join(REPO, 'node_modules')],
    logLevel: 'silent'
  });
  const logs = [];
  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')), warn: () => {}, error: () => {}, info: () => {} },
    process: { env: {} },
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Date,
    Math,
    JSON
  };
  sandbox.globalThis = sandbox;
  sandbox.__STORE__ = new Map();
  sandbox.__TREE__ = [];
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  if (sandbox.__p) await sandbox.__p;
  return { sandbox, logs };
}

/* ───────────────────────── 1. 学习域（页面渲染 + 数据层） ───────────────────────── */

/** 走一遍渲染树，收集所有文本与 className */
const WALK_HELPER = `
const walk = (node, out) => {
  if (node === null || node === undefined) return;
  if (typeof node === 'string' || typeof node === 'number') { out.strings.push(String(node)); return; }
  if (Array.isArray(node)) { for (const n of node) walk(n, out); return; }
  if (typeof node === 'object') {
    if (node.props) { walk(node.props, out); return; }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (k === 'children') walk(v, out);
      else if (k === 'className' && typeof v === 'string') out.classes.push(v);
      else if (typeof v === 'string' || typeof v === 'number') out.strings.push(String(v));
    }
  }
};
const collect = () => {
  const out = { strings: [], classes: [] };
  const tree = (globalThis.__TREE__ || []);
  for (const props of tree) walk(props, out);
  return out;
};
`;

let domain = null;
try {
  domain = await runBundle({
    entry: `
${WALK_HELPER}
import * as PageMod from '@/pages/learn/index';
import * as Learn from '@/utils/learn';
import * as LearnData from '@/data/learn';
import * as MockExam from '@/data/mockExam';
import * as Achievements from '@/utils/achievements';
import * as LangRuntime from '@/utils/langRuntime';

const page = (PageMod as any).default;
const mem = globalThis.__STORE__;

/** 写 store（信封格式，与 Taro H5 一致） */
const put = (k, v) => mem.set(k, JSON.stringify({ data: v }));

/** 渲染一次学习页；抛异常就如实返回（这就是「整页白屏」的现场） */
const render = () => {
  globalThis.__TREE__.length = 0;
  try {
    page({});
    return { ok: true, error: '' };
  } catch (e) {
    return { ok: false, error: String((e && e.stack) || e) };
  }
};

globalThis.__API__ = { put, render, collect };
globalThis.__LEARN__ = Learn;
globalThis.__LEARN_DATA__ = LearnData;
globalThis.__MOCK_EXAM__ = MockExam;
globalThis.__ACHIEVEMENTS__ = Achievements;
globalThis.__LANG_RUNTIME__ = LangRuntime;
`,
    alias: { '@': SRC },
    plugins: [
      stubPlugin({
        '@tarojs/taro': 'taro',
        '@tarojs/components': 'components',
        react: 'react',
        'react/jsx-runtime': 'jsxruntime',
        '@/store/language': 'store',
        '@/store/theme': 'theme',
        '@/utils/appStorage': 'appstorage',
        '@/hooks/useSyncRefresh': 'misc',
        '@/components/LearnSources': 'ui',
        '@/components/FlowNextSteps': 'ui'
      })
    ]
  });
} catch (err) {
  t('编译学习域（学习页 + utils，esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

if (domain) {
  const { sandbox } = domain;
  const { put, render, collect } = sandbox.__API__;
  const Learn = sandbox.__LEARN__;
  const LearnData = sandbox.__LEARN_DATA__;
  const MockExam = sandbox.__MOCK_EXAM__;
  const Achievements = sandbox.__ACHIEVEMENTS__;
  const LangRuntime = sandbox.__LANG_RUNTIME__;
  const DAY = 24 * 3600 * 1000;
  const T1 = Date.UTC(2026, 10, 29, 9, 0, 0);

  // 真实课程里的词 id（不造假数据）
  const enLang = LearnData.LEARN_LANGS.find((l) => l.id === 'en');
  // ★ 2026-12-02 教材维度：语种下有**多本教材**，测试取第一本（默认教材）
  const enWords = enLang.textbooks[0].levels.flatMap((lv) =>
    lv.courses.flatMap((c) => c.words.map((w) => ({ id: w.id, courseId: c.id })))
  );
  const COURSE_ID = enWords[0].courseId;
  const COURSE_WORD_IDS = enWords.filter((w) => w.courseId === COURSE_ID).map((w) => w.id);

  const storeWithCourse = (learnedIds, extra) => ({
    progress: { [COURSE_ID]: { learned: learnedIds, forgotten: [], lastAt: new Date().toISOString() } },
    streak: { days: [] },
    drill: {},
    words: {},
    xp: 0,
    ...(extra || {})
  });
  /* ── A-P0：题库进度损坏 ⇒ 学习页不抛异常、渲染失败态 ── */
  const CORRUPT_TEXT = /题库练习进度读取失败|Question-bank progress could not be read/;
  const BROKEN_TEXT = CORRUPT_TEXT;

  // 直接调安全读取：读失败必须**返回失败态**，不能把异常抛给调用方
  let sb = null;
  let sbErr = '';
  try {
    sb = Learn.safeQuestionBankStats
      ? Learn.safeQuestionBankStats({
          getStorageSync: () => ({ version: 99, entries: [] }),
          setStorageSync: () => {}
        })
      : null;
  } catch (e) {
    sbErr = String(e);
  }
  t(
    'A-P0 safeQuestionBankStats 读失败时**返回失败态**而不是抛异常',
    !!sb && sb.error !== null && sb.error !== '' && sb.stats.answeredQuestions === 0,
    sbErr || JSON.stringify(sb)
  );
  t(
    'A-P0 safeQuestionBankStats 存在（学习页有可用的安全读取口径）',
    typeof Learn.safeQuestionBankStats === 'function',
    'safeQuestionBankStats 不可用'
  );

  put('learnStore', storeWithCourse([], { track: 'subject' }));
  put('questionBankProgress', { version: 99, entries: [] });
  const r1 = render();
  t('A-P0 题库进度版本不符 ⇒ 学习页渲染**不抛异常**（改前会整页白屏）', r1.ok === true, r1.error);
  const c1 = collect();
  t(
    'A-P0 题库进度版本不符 ⇒ 渲染出**失败态**（不是假装 0 题）',
    c1.strings.some((s) => BROKEN_TEXT.test(s)),
    JSON.stringify(c1.strings.slice(0, 12))
  );

  put('questionBankProgress', 'not-an-object');
  const r2 = render();
  t('A-P0 题库进度是脏数据（非对象）⇒ 学习页渲染**不抛异常**', r2.ok === true, r2.error);

  put('questionBankProgress', {
    version: 1,
    entries: [
      {
        questionId: 'q1',
        attempts: 2,
        correctCount: 1,
        wrongCount: 1,
        lastCorrect: false,
        lastAnsweredAt: '2026-11-29T00:00:00.000Z'
      }
    ]
  });
  const r3 = render();
  const c3 = collect();
  t('A-P0 进度正常 ⇒ 学习页渲染不抛异常', r3.ok === true, r3.error);
  t(
    'A-P0 进度正常 ⇒ **不**渲染失败态（失败态不能常驻）',
    !c3.strings.some((s) => BROKEN_TEXT.test(s)),
    JSON.stringify(c3.strings.slice(0, 12))
  );

  /* ── A-P1-1：掌握集单调 ⇒ 已通关课程不倒退、下一关不重新上锁 ── */
  const pathNodesOf = () => collect().classes.filter((c) => /^pathNode pathNode/.test(c));
  put('learnStore', storeWithCourse(COURSE_WORD_IDS, { track: 'language' }));
  const renderLang = render();
  const before = pathNodesOf();
  t(
    'A-P1-1 学习路径：本课已通关 ⇒ 节点是 done、下一课是 current（不锁）',
    before.length >= 2 && /pathNodeDone/.test(before[0]) && /pathNodeCurrent/.test(before[1]) && !/pathNodeLocked/.test(before[1]),
    JSON.stringify({ nodes: before.slice(0, 4), render: renderLang.ok ? 'ok' : renderLang.error })
  );
  if (Learn && typeof Learn.gradeWord === 'function') {
    Learn.gradeWord(COURSE_WORD_IDS[0], 'forgot', COURSE_ID);
    render(); // 重新渲染（否则拿到的是评分前的旧树）
    const after = pathNodesOf();
    t(
      'A-P1-1 评「忘了」后：已通关课程仍是 done、下一课仍不锁（路径不倒退）',
      after.length >= 2 && /pathNodeDone/.test(after[0]) && /pathNodeCurrent/.test(after[1]) && !/pathNodeLocked/.test(after[1]),
      JSON.stringify(after.slice(0, 4))
    );
    t(
      'A-P1-1 评「忘了」不减少课程 learned（掌握集单调）',
      Learn.getCourseProgress(COURSE_ID).learned.length === COURSE_WORD_IDS.length,
      JSON.stringify(Learn.getCourseProgress(COURSE_ID).learned)
    );
    Learn.gradeWord(COURSE_WORD_IDS[0], 'hard', COURSE_ID);
    t(
      'A-P1-1 评「有点难」同样不减少 learned',
      Learn.getCourseProgress(COURSE_ID).learned.length === COURSE_WORD_IDS.length,
      JSON.stringify(Learn.getCourseProgress(COURSE_ID).learned)
    );
    t(
      'A-P1-1 遗忘另记在 forgotten（掌握集不受影响）',
      typeof Learn.getForgottenWords === 'function' && Learn.getForgottenWords(COURSE_ID).length >= 1,
      typeof Learn.getForgottenWords === 'function' ? JSON.stringify(Learn.getForgottenWords(COURSE_ID)) : 'getForgottenWords 不可用'
    );
    t(
      'A-P1-1 已通关课程不倒退（getLangStats 的 coursesDone 仍为 1）',
      Learn.getLangStats('en').coursesDone >= 1,
      JSON.stringify(Learn.getLangStats('en'))
    );
  } else {
    t('A-P1-1 learn.ts 导出 gradeWord（改动前没有这套掌握集口径）', false, 'gradeWord 不可用');
  }

  /* ── A-P1-2：每日配额（按日历日） ── */
  const emptyStore = () => ({ progress: {}, streak: { days: [] }, drill: {}, words: {}, xp: 0 });
  put('learnStore', emptyStore());
  const q1 = Learn.getDailyWordQueue('en', T1);
  t('A-P1-2 每日新词上限仍是 12（配额本身没被放宽）', Learn.DAILY_NEW_LIMIT === 12, String(Learn.DAILY_NEW_LIMIT));
  t('A-P1-2 首次取队列给满当日新词配额', q1.newCount === 12, JSON.stringify({ newCount: q1.newCount }));
  for (const w of q1.newWords) Learn.gradeWord(w.id, 'good', q1.courseOf[w.id], T1);
  const q2 = Learn.getDailyWordQueue('en', T1);
  t(
    'A-P1-2 学完当日新词后再取队列：**不再发**同一批新词（改前又是 12 个）',
    q2.newCount === 0 && !q1.newWords.some((w) => q2.newWords.some((x) => x.id === w.id)),
    JSON.stringify({ newCount: q2.newCount, ids: q2.newWords.map((w) => w.id) })
  );
  t('A-P1-2 当日新词配额用完后「剩余额度」为 0', q2.newQuotaLeft === 0, String(q2.newQuotaLeft));
  const q3 = Learn.getDailyWordQueue('en', T1 + DAY);
  t('A-P1-2 换一天：新配额恢复（新词又出现）', q3.newCount > 0, JSON.stringify({ newCount: q3.newCount }));

  /* ── A-P1-2：复习单独限额 ── */
  put('learnStore', emptyStore());
  for (let d = 0; d < 3; d += 1) {
    const day = T1 + d * DAY;
    const q = Learn.getDailyWordQueue('en', day);
    for (const w of q.newWords) Learn.gradeWord(w.id, 'good', q.courseOf[w.id], day);
  }
  const qReview = Learn.getDailyWordQueue('en', T1 + 3 * DAY);
  t(
    'A-P1-2 复习词另有上限（与新词分开限额，不是无上限）',
    typeof Learn.DAILY_REVIEW_LIMIT === 'number' &&
      Learn.DAILY_REVIEW_LIMIT > 0 &&
      qReview.reviewWords.length <= Learn.DAILY_REVIEW_LIMIT &&
      qReview.reviewWords.length > 0,
    JSON.stringify({ limit: Learn.DAILY_REVIEW_LIMIT, got: qReview.reviewWords.length })
  );

  /* ── A-P1-3：评「忘了」的词本轮再出现 ── */
  put('learnStore', emptyStore());
  const qf = Learn.getDailyWordQueue('en', T1);
  const target = qf.newWords[0];
  Learn.gradeWord(target.id, 'good', qf.courseOf[target.id], T1);
  Learn.gradeWord(target.id, 'forgot', qf.courseOf[target.id], T1 + 1000);
  const qRelearn = Learn.getDailyWordQueue('en', T1 + 2000);
  t(
    'A-P1-3 评「忘了」的词**重建队列后仍在**（重新学习窗口内）',
    qRelearn.reviewWords.some((w) => w.id === target.id),
    JSON.stringify(qRelearn.reviewWords.map((w) => w.id))
  );
  const adv = Learn.nextQueueAfterGrade ? Learn.nextQueueAfterGrade([target, qf.newWords[1]], 0, target, 'forgot') : null;
  t(
    'A-P1-3 评「忘了」的词被**就地重新入队**（本轮还会遇到它）',
    !!adv && adv.queue.length === 3 && adv.queue[1].id === target.id && adv.index === 1,
    JSON.stringify(adv ? { len: adv.queue.length, idx: adv.index, ids: adv.queue.map((w) => w.id) } : null)
  );
  const advLast = Learn.nextQueueAfterGrade ? Learn.nextQueueAfterGrade([target], 0, target, 'forgot') : null;
  t(
    'A-P1-3 最后一个词评「忘了」也不会直接结束本轮（队列变长、还能继续）',
    !!advLast && advLast.queue.length === 2 && advLast.index < advLast.queue.length,
    JSON.stringify(advLast ? { len: advLast.queue.length, idx: advLast.index } : null)
  );

  /* ── A-P1-4：模拟考入口的 query 能组出卷 ── */
  const qFixture = {
    id: 'qb_fixture00001',
    stemHash: 'fixture-hash',
    stem: 'What is the derivative of x squared with respect to x?',
    options: [
      { key: 'A', text: '2x' },
      { key: 'B', text: 'x' }
    ],
    type: 'single',
    answerKey: 'A',
    examSystem: 'alevel',
    board: 'other',
    subject: 'mathematics',
    level: 'na',
    knowledgeTags: ['algebra and functions'],
    difficulty: 3,
    source: 'manual',
    langCode: 'en',
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z'
  };
  const entry = Learn.buildMockExamEntry ? Learn.buildMockExamEntry([qFixture]) : null;
  t(
    'A-P1-4 模拟考入口能推出带 query 的 URL（体系/学科/考点）',
    !!entry && entry.url.includes('/pages/mockExam/index?'),
    entry ? entry.url : 'buildMockExamEntry 不可用'
  );
  let builtPlan = null;
  if (entry) {
    const qs = new URLSearchParams(entry.url.split('?')[1] || '');
    builtPlan = MockExam.buildMockExam([qFixture], {
      title: 'fixture',
      examSystem: qs.get('examSystem') || '',
      subject: qs.get('subject') || '',
      tags: (qs.get('tags') || '').split('|').filter(Boolean)
    });
  }
  t(
    'A-P1-4 入口带的 query **能组出卷**（buildMockExam 不返 null；改前入口不带 query ⇒ 必返 null）',
    !!builtPlan && builtPlan.total > 0,
    JSON.stringify(builtPlan ? { total: builtPlan.total } : null)
  );
  const emptyEntry = Learn.buildMockExamEntry ? Learn.buildMockExamEntry([]) : undefined;
  t(
    'A-P1-4 本地题库一道客观题都没有时返回 null（如实说「组不出卷」）',
    emptyEntry === null,
    JSON.stringify(emptyEntry)
  );

  /* ── A-P1-7：英文界面不出现中文 ── */
  const pathEn = Learn.getRecommendedPath ? Learn.getRecommendedPath('en', 'en') : [];
  t(
    'A-P1-7 英文推荐路径：标题与理由**都不含中文**',
    Array.isArray(pathEn) && pathEn.length > 0 && pathEn.every((s) => !hasCjk(s.title) && !hasCjk(s.reason)),
    JSON.stringify(pathEn)
  );
  // ★ 2026-12-02 教材维度：默认教材（第一本）的第一门课
  const courseEn = enLang.textbooks[0].levels[0].courses[0];
  t(
    'A-P1-7 英文课程名不含中文（learnCourseTitle 走 titleEn）',
    !hasCjk(LearnData.learnCourseTitle(courseEn, 'en')) && hasCjk(courseEn.title),
    LearnData.learnCourseTitle(courseEn, 'en')
  );
  const achEn = Achievements.getAchievements ? Achievements.getAchievements('en') : [];
  t(
    'A-P1-7 英文徽章：8 枚的 name / desc **都不含中文**',
    Array.isArray(achEn) && achEn.length === 8 && achEn.every((a) => !hasCjk(a.name) && !hasCjk(a.desc)),
    JSON.stringify(achEn.map((a) => [a.name, a.desc]))
  );
  if (LangRuntime && typeof LangRuntime.setRuntimeLang === 'function') {
    LangRuntime.setRuntimeLang('en');
    const achAuto = Achievements.getAchievements ? Achievements.getAchievements() : [];
    t(
      'A-P1-7 徽章语言**自动跟随界面语言**（调用方页面不在本轮可改范围）',
      Array.isArray(achAuto) && achAuto.length === 8 && achAuto.every((a) => !hasCjk(a.name) && !hasCjk(a.desc)),
      JSON.stringify(achAuto.map((a) => a.name))
    );
    LangRuntime.setRuntimeLang('zh');
  }
}

/* ───────────────────────── 2. 模考结果页（A-P1-5） ───────────────────────── */

let resultSandbox = null;
try {
  resultSandbox = await runBundle({
    entry: `
import * as PageMod from '@/pages/mockExamResult/index';
import * as MockExam from '@/data/mockExam';
globalThis.__RESULT_PAGE__ = PageMod;
globalThis.__MOCK_EXAM2__ = MockExam;
`,
    alias: { '@': SRC },
    plugins: [
      stubPlugin({
        '@tarojs/taro': 'taro',
        '@tarojs/components': 'components',
        react: 'react',
        'react/jsx-runtime': 'jsxruntime',
        '@/store/language': 'store',
        '@/store/theme': 'theme',
        '@/services/mockReview': 'misc',
        '@/utils/openClassroom': 'misc',
        '@/utils/a11y': 'misc',
        '@/components/FlowNextSteps': 'ui'
      })
    ]
  });
} catch (err) {
  t('编译模考结果页（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

if (resultSandbox) {
  const PageMod = resultSandbox.sandbox.__RESULT_PAGE__;
  const MockExam = resultSandbox.sandbox.__MOCK_EXAM2__;
  const record = PageMod.recordMockExamProgress;

  const qA = {
    id: 'qb_a',
    stemHash: 'a',
    stem: 'Question A about algebra and functions?',
    options: [
      { key: 'A', text: '2x' },
      { key: 'B', text: 'x' }
    ],
    type: 'single',
    answerKey: 'A',
    examSystem: 'alevel',
    board: 'other',
    subject: 'mathematics',
    level: 'na',
    knowledgeTags: ['algebra and functions'],
    difficulty: 3,
    source: 'manual',
    langCode: 'en',
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z'
  };
  const qB = { ...qA, id: 'qb_b', stemHash: 'b', stem: 'Question B about algebra and functions?' };
  const makeStorage = () => {
    const m = new Map();
    return {
      getStorageSync: (k) => (m.has(k) ? m.get(k) : ''),
      setStorageSync: (k, v) => m.set(k, JSON.parse(JSON.stringify(v))),
      raw: (k) => m.get(k)
    };
  };
  const session = {
    id: 'mock-fixture-1',
    title: 'fixture',
    subtitle: '',
    plan: {
      id: 'mock-fixture-1',
      title: 'fixture',
      subtitle: '',
      questionIds: ['qb_a', 'qb_b'],
      total: 2,
      scorePerQuestion: 5,
      totalScore: 10,
      passScore: 6,
      durationMin: 10,
      coverage: [],
      targetCount: 2,
      shortage: 0,
      sourceNote: 'fixture'
    },
    questions: [qA, qB],
    responses: { qb_a: 'A' },
    startedAt: Date.now() - 1000,
    finishedAt: Date.now()
  };
  const details = MockExam.gradeMockExam(session.questions, session.responses, 5).details;
  const storage = makeStorage();
  if (typeof record === 'function') {
    const first = record(storage, session, details);
    t(
      'A-P1-5 第一次进入：只记**已作答**的题',
      first.recorded === true && first.recordedIds.join(',') === 'qb_a',
      JSON.stringify(first)
    );
    t('A-P1-5 未作答的题**单列**、不计入错题', first.unansweredIds.join(',') === 'qb_b', JSON.stringify(first.unansweredIds));
    const storedSession = MockExam.loadMockExamSession(storage);
    t(
      'A-P1-5 判分后会话被标记 graded（幂等键）',
      !!storedSession && storedSession.graded === true,
      JSON.stringify(storedSession ? { graded: storedSession.graded } : null)
    );
    const second = record(storage, storedSession || session, details);
    t(
      'A-P1-5 第二次进入**不重复 record**',
      second.recorded === false && second.recordedIds.length === 0,
      JSON.stringify(second)
    );
    const doc = storage.raw('questionBankProgress');
    const entryA = doc && doc.entries ? doc.entries.find((e) => e.questionId === 'qb_a') : null;
    const entryB = doc && doc.entries ? doc.entries.find((e) => e.questionId === 'qb_b') : null;
    t(
      'A-P1-5 二次进入后 attempts 仍是 1（改前会被写成 2 ⇒ 正确率被稀释）',
      !!entryA && entryA.attempts === 1,
      JSON.stringify(entryA)
    );
    t('A-P1-5 未作答的题**没有**进错题本', !entryB, JSON.stringify(entryB));
  } else {
    t(
      'A-P1-5 模考结果页导出了可测的记账函数 recordMockExamProgress',
      false,
      'recordMockExamProgress 不可用（改动前没有这个函数）'
    );
  }
}

/* ───────────────────────── 3. 题库进度跨端合并（A-P1-6） ───────────────────────── */

let mergeSandbox = null;
try {
  mergeSandbox = await runBundle({
    entry: `
import * as Merge from '@/utils/mergeItems';
globalThis.__MERGE__ = Merge;
`,
    alias: { '@': SRC },
    plugins: [stubPlugin({ '@tarojs/taro': 'taro' })]
  });
} catch (err) {
  t('编译 mergeItems.ts（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

if (mergeSandbox) {
  const Merge = mergeSandbox.sandbox.__MERGE__;
  const spec = Merge.SYNC_MERGE_SPECS.questionBankProgress;
  const localDoc = {
    version: 1,
    entries: [
      {
        questionId: 'q1',
        attempts: 3,
        correctCount: 3,
        wrongCount: 0,
        lastCorrect: true,
        lastAnsweredAt: '2026-11-29T01:00:00.000Z'
      }
    ]
  };
  const remoteDoc = {
    version: 1,
    entries: [
      {
        questionId: 'q1',
        attempts: 2,
        correctCount: 0,
        wrongCount: 2,
        lastCorrect: false,
        lastAnsweredAt: '2026-11-29T02:00:00.000Z'
      }
    ]
  };
  const merged = Merge.mergeBySpec(localDoc, remoteDoc, spec);
  const e = merged.merged && merged.merged.entries ? merged.merged.entries[0] : null;
  t(
    'A-P1-6 题库进度跨端合并后 **correct + wrong === attempts**（改前取 max ⇒ 5 > 3）',
    !!e && e.correctCount + e.wrongCount === e.attempts,
    JSON.stringify(e)
  );
  t(
    'A-P1-6 两端各有贡献时计数**相加**（3+2=5，不是取大 3）',
    !!e && e.attempts === 5 && e.correctCount === 3 && e.wrongCount === 2,
    JSON.stringify(e)
  );
  const localAhead = {
    version: 1,
    entries: [
      {
        questionId: 'q1',
        attempts: 6,
        correctCount: 4,
        wrongCount: 2,
        lastCorrect: true,
        lastAnsweredAt: '2026-11-29T03:00:00.000Z'
      }
    ]
  };
  const remoteBehind = {
    version: 1,
    entries: [
      {
        questionId: 'q1',
        attempts: 5,
        correctCount: 3,
        wrongCount: 2,
        lastCorrect: false,
        lastAnsweredAt: '2026-11-29T02:00:00.000Z'
      }
    ]
  };
  const m2 = Merge.mergeBySpec(localAhead, remoteBehind, spec);
  const e2 = m2.merged && m2.merged.entries ? m2.merged.entries[0] : null;
  t(
    'A-P1-6 一端是另一端的子集（同一台设备的历史）⇒ 取超集，**不相加**',
    !!e2 && e2.attempts === 6 && e2.correctCount === 4,
    JSON.stringify(e2)
  );
  t(
    'A-P1-6 合并后仍然满足 correct + wrong === attempts',
    !!e2 && e2.correctCount + e2.wrongCount === e2.attempts,
    JSON.stringify(e2)
  );
}

/* ───────────────────────── 4. 题库导入：A-P1-8（改得掉） ───────────────────────── */

let importSandbox = null;
try {
  importSandbox = await runBundle({
    entry: `
import * as ImportMod from '@/data/questionBankImport';
import * as RepoMod from '@/data/questionBankRepo';
globalThis.__IMPORT__ = ImportMod;
globalThis.__REPO__ = RepoMod;
`,
    alias: { '@': SRC },
    plugins: [stubPlugin({ '@tarojs/taro': 'taro' })]
  });
} catch (err) {
  t('编译题库导入层（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

if (importSandbox) {
  const ImportMod = importSandbox.sandbox.__IMPORT__;
  const RepoMod = importSandbox.sandbox.__REPO__;
  const makeStorage = () => {
    const m = new Map();
    return {
      getStorageSync: (k) => (m.has(k) ? m.get(k) : ''),
      setStorageSync: (k, v) => m.set(k, JSON.parse(JSON.stringify(v)))
    };
  };
  const row = (patch) => ({
    stem: '计算 $2+3$ 的值是多少？',
    options: [
      { key: 'A', text: '4' },
      { key: 'B', text: '5' }
    ],
    type: 'single',
    answerKey: 'B',
    examSystem: 'gaokao',
    board: 'china_moe',
    subject: '数学',
    level: 'na',
    knowledgeTags: ['集合与常用逻辑'],
    difficulty: 1,
    source: 'import',
    langCode: 'zh',
    ...patch
  });
  const storage = makeStorage();
  const repo = RepoMod.createQuestionBankRepo(storage, { now: () => '2026-11-29T00:00:00.000Z' });
  ImportMod.importQuestionBank(repo, JSON.stringify([row({ id: 'qb_fix00000001' })]), {
    now: () => '2026-11-29T00:00:00.000Z'
  });
  const before = repo.list();
  const res2 = ImportMod.importQuestionBank(repo, JSON.stringify([row({ id: 'qb_fix00000002', answerKey: 'A' })]), {
    now: () => '2026-11-29T01:00:00.000Z'
  });
  const after = repo.list();
  const kept = after.find((q) => q.id === 'qb_fix00000001');
  t(
    'A-P1-8 改了答案重导 ⇒ **就地更新**既有那道题（改前被判 existing 丢弃，题永远改不掉）',
    res2.updated === 1 && res2.updatedIds.join(',') === 'qb_fix00000001',
    JSON.stringify({ updated: res2.updated, ids: res2.updatedIds, dups: res2.duplicates })
  );
  t(
    'A-P1-8 就地更新后答案确实是新的（A），且题库条数不变（不产生重复题）',
    !!kept && kept.answerKey === 'A' && after.length === before.length,
    JSON.stringify({ kept: kept ? kept.answerKey : null, len: after.length })
  );
  t(
    'A-P1-8 判重指纹**纳入选项与答案**（内容指纹不是只含题干）',
    typeof RepoMod.contentFingerprint === 'function' &&
      RepoMod.contentFingerprint({ langCode: 'zh', stem: 'x', options: [{ key: 'A', text: '1' }], answerKey: 'A' }) !==
        RepoMod.contentFingerprint({ langCode: 'zh', stem: 'x', options: [{ key: 'A', text: '1' }], answerKey: 'B' }),
    'contentFingerprint 不可用'
  );
}

/* ───────────────────────── 5. 接线（静态，读的是 LEARN_SRC 里的源码） ───────────────────────── */

const learnPageSrc = stripComments(readOpt('pages/learn/index.tsx'));
const learnWordsSrc = stripComments(readOpt('pages/learnWords/index.tsx'));
const learnDetailSrc = stripComments(readOpt('pages/learnDetail/index.tsx'));
const resultPageSrc = stripComments(readOpt('pages/mockExamResult/index.tsx'));
const bankPageSrc = stripComments(readOpt('pages/questionBank/index.tsx'));
const learnUtilSrc = stripComments(readOpt('utils/learn.ts'));

t(
  'A-P0 学习页用 safeQuestionBankStats 读题库进度（不再裸调 stats()）',
  /safeQuestionBankStats\(/.test(learnPageSrc) && !/createQuestionBankProgress\(appStorage\(\)\)\.stats\(\)/.test(learnPageSrc),
  '学习页仍在裸调 stats()'
);
t('A-P0 学习页对题库进度失败态有渲染分支（不是白屏）', /qbError/.test(learnPageSrc), '未找到 qbError 分支');
t(
  'A-P1-1 掌握集单调：markWords 的 learned=false 分支**不再删除**掌握集',
  /forgot\.add\(id\)/.test(learnUtilSrc) && !/set\.delete\(id\)/.test(learnUtilSrc),
  'markWords 仍在删除掌握集'
);
t(
  'A-P1-2 每日配额写进 store（dailyNewDate / dailyNewCount）',
  /dailyNewDate/.test(learnUtilSrc) && /dailyNewCount/.test(learnUtilSrc),
  '缺少每日配额字段'
);
t(
  'A-P1-3 背单词页用 nextQueueAfterGrade（评「忘了」就地重新入队）',
  /nextQueueAfterGrade\(/.test(learnWordsSrc),
  'learnWords 未接 nextQueueAfterGrade'
);
t(
  'A-P1-4 学习页的模拟考入口走 openMockExam（带真实参数）',
  /onClick=\{openMockExam\}/.test(learnPageSrc) && /buildMockExamEntry\(/.test(learnPageSrc),
  '模拟考入口未接 buildMockExamEntry'
);
t(
  'A-P1-4 学习页不再直接跳「不带 query」的模拟考页',
  !/openPage\('\/pages\/mockExam\/index'\)/.test(learnPageSrc),
  '仍有裸跳 /pages/mockExam/index'
);
t(
  'A-P1-5 模考结果页按 URL 的 id 校验会话',
  /routeId/.test(resultPageSrc) && /s\.id !== routeId/.test(resultPageSrc),
  '未按 id 校验'
);
t(
  'A-P1-7 课程详情页的课程名按界面语言取（learnCourseTitle）',
  /learnCourseTitle\(course, uiLang\)/.test(learnDetailSrc),
  'learnDetail 仍用中文课程名'
);
t('A-P1-8 题库页有删除入口（repo.remove 的 UI 调用点）', /repo\.remove\(/.test(bankPageSrc), '题库页没有删除入口');

/* ───────────────────────── 输出 ───────────────────────── */

const failed = cases.filter((c) => !c.ok);
for (const c of cases) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.ok || !c.detail ? '' : '  |  ' + c.detail}`);
console.log(`\n_RESULT pass=${cases.length - failed.length} fail=${failed.length}`);
process.exit(failed.length ? 1 : 0);
