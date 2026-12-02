#!/usr/bin/env node
/**
 * verify-learn-words-loop.mjs —— 语言学习线「词汇记忆闭环」门禁（2026-12-02）。
 *
 * 本轮修的用户可见缺陷，全部**行为级**断言（真渲染页面 + 真调工具层，
 * 不是「源码里出现过某个符号」）：
 *   L-P0-1  课程页点「还没记住」的词**真的进词汇页今日复习队列**
 *           （改前只写课程进度 forgotten，词汇页队列只认 SRS ⇒ 文案「已排进复习」是假的）。
 *   L-P0-2  巩固轮评分**不推进 SRS 阶段、不消耗当日新词/复习额度**
 *           （改前复用 gradeWord ⇒ 一下午就能把词刷成「已掌握」，且额度被吃掉）。
 *   L-P0-3  巩固轮评「忘了」仍把词排回复习队列（用户说没记住就得再见）。
 *   L-P1-1  今日队列为空时**如实说明**（「今天没有到期的词」），而不是假装「这轮学完啦 0/0」。
 *   L-P1-2  离开页面再回来**不重置本轮进度**（done 计数不归零）。
 *   L-P1-3  词汇卡有**发音**（真的调 TTS）；端不支持该语种时**不出按钮**。
 *
 * 运行：node .tools/verify-learn-words-loop.mjs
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

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: detail === undefined ? '' : String(detail) });

/* ───────────────────────── 桩模块 ───────────────────────── */

/** Taro 桩：内存 storage（复刻 Taro H5 的 {data:…} 信封） */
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
  showToast(o) { globalThis.__TOASTS__.push(o && o.title); return Promise.resolve(); },
  showModal() { return Promise.resolve({ confirm: false, cancel: true }); },
  navigateTo() { return Promise.resolve(); },
  navigateBack() { return Promise.resolve(); },
  redirectTo() { return Promise.resolve(); },
  reLaunch() { return Promise.resolve(); },
  switchTab() { return Promise.resolve(); },
  getCurrentPages() { return [{}, {}]; },
  vibrateShort() { return Promise.resolve(); },
  setClipboardData() { return Promise.resolve(); }
};
export default Taro;
export const useDidShow = (cb) => { globalThis.__DIDSHOW__.push(cb); };
export const useRouter = () => globalThis.__ROUTER__;
export const usePageScroll = () => {};
`;

/**
 * React 桩：**最小可用运行时**（useState 真的更新并触发重渲染）。
 * 为什么不用一行版 useState：门禁要「点按钮 → 看界面怎么变」，
 * 状态不变就验不了「再来一轮是不是空按钮」「进度会不会被清零」。
 */
const REACT_STUB = `
let hooks = [];
let idx = 0;
globalThis.__beginRender = () => { idx = 0; };
globalThis.__resetHooks = () => { hooks = []; idx = 0; };
export const useState = (v) => {
  const i = idx++;
  if (!(i in hooks)) hooks[i] = typeof v === 'function' ? v() : v;
  const set = (nv) => {
    const val = typeof nv === 'function' ? nv(hooks[i]) : nv;
    if (Object.is(val, hooks[i])) return;
    hooks[i] = val;
    if (globalThis.__RERENDER__) globalThis.__RERENDER__();
  };
  return [hooks[i], set];
};
export const useRef = (v) => {
  const i = idx++;
  if (!(i in hooks)) hooks[i] = { current: v };
  return hooks[i];
};
export const useMemo = (fn) => { idx++; return fn(); };
export const useCallback = (fn) => { idx++; return fn; };
export const useEffect = (fn) => { idx++; try { fn(); } catch (e) {} };
export default { useState, useRef, useMemo, useCallback, useEffect };
`;

/** JSX 运行时桩：记录渲染出来的 props（门禁据此认按钮/文案） */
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

/** Taro 组件桩：用字符串标签（children 会进 props，门禁能遍历） */
const COMPONENTS_STUB = `
export const View = 'View';
export const Text = 'Text';
export const Input = 'Input';
export const ScrollView = 'ScrollView';
export const Textarea = 'Textarea';
export const Button = 'Button';
export const Image = 'Image';
export default { View, Text, Input, ScrollView, Textarea, Button, Image };
`;

/** store 桩：useT 回显键名；useLanguageStore 返回运行时界面语言 */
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

/** 样式桩：类名回显成 key */
const STYLE_STUB = `
const s = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? k : undefined) });
export default s;
`;

/** 组件桩 */
const UI_STUB = `
const C = () => null;
export default C;
export const EmptyState = C;
export const SubPageHeader = C;
export const FlowNextSteps = C;
export const LearnSources = C;
export const PaperLibrary = C;
export const VoiceButton = C;
`;

/** TTS 桩：记录 startSpeak 调用（门禁据此验「发音按钮真的发声」） */
const TTS_STUB = `
export const isTtsLangSupported = (lang) => globalThis.__TTS_SUPPORTED__ !== false;
export const startSpeak = (chunks, cb, opts) => {
  globalThis.__SPOKEN__.push({ chunks, opts });
  if (cb && cb.onEnd) cb.onEnd();
};
export const stopSpeak = () => {};
export const TTS = { GAP_MS: 300, RATE_DEFAULT: 1, RATE_MIN: 0.9, RATE_MAX: 1.1 };
export const TTS_SCENE_PROFILE = {};
export const TTS_RATE_OPTIONS = [];
export const getTtsPrefs = () => ({ rate: 1, voiceMode: 'auto' });
export const saveTtsPrefs = () => ({ rate: 1, voiceMode: 'auto' });
export const resolveVoiceProfile = () => ({ rate: 1, pitch: 1, lang: 'zh-CN' });
export const sceneByHour = () => 'briefing';
export const splitTtsChunks = (s) => [s];
export const clampRate = (r) => r;
export const isSpeaking = () => false;
export const nextDueLabel = () => 0;
export default { startSpeak, stopSpeak, isTtsLangSupported };
`;

/** misc 桩 */
const MISC_STUB = `
export const pressableProps = (label) => ({ role: 'button', 'data-pressable': '1', 'aria-label': label || '' });
export const openClassroom = () => 'opened';
export const disabledAttr = (v) => v;
export const useSyncRefresh = () => {};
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
  tts: TTS_STUB,
  misc: MISC_STUB
};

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

/* ───────────────────────── 打包运行 ───────────────────────── */

let app = null;
try {
  const built = await esbuild.build({
    stdin: {
      contents: `
import * as WordsPage from '@/pages/learnWords/index';
import * as DetailPage from '@/pages/learnDetail/index';
import * as Learn from '@/utils/learn';
import * as LearnData from '@/data/learn';
globalThis.__WORDS_PAGE__ = WordsPage.default;
globalThis.__DETAIL_PAGE__ = DetailPage.default;
globalThis.__LEARN__ = Learn;
globalThis.__LEARN_DATA__ = LearnData;
`,
      resolveDir: SRC,
      sourcefile: 'verify-learn-words-loop-entry.ts',
      loader: 'ts'
    },
    bundle: true,
    format: 'iife',
    write: false,
    // 显式指定 automatic：否则 esbuild 会按被测目录最近的 tsconfig 决定 jsx 形态，
    // 换目录跑（判别力自证）时会退回 classic（React.createElement）⇒ 桩里没有 React ⇒ 崩。
    jsx: 'automatic',
    alias: { '@': SRC },
    plugins: [
      stubPlugin({
        '@tarojs/taro': 'taro',
        '@tarojs/components': 'components',
        react: 'react',
        'react/jsx-runtime': 'jsxruntime',
        '@/store/language': 'store',
        '@/store/theme': 'theme',
        '@/utils/tts': 'tts',
        '@/utils/a11y': 'misc',
        '@/components/EmptyState': 'ui',
        '@/components/SubPageHeader': 'ui',
        '@/components/VoiceButton': 'ui'
      })
    ],
    nodePaths: [path.join(REPO, 'node_modules')],
    logLevel: 'silent'
  });
  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
    process: { env: { TARO_ENV: 'h5' } },
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    Date,
    Math,
    JSON,
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  sandbox.__STORE__ = new Map();
  sandbox.__TREE__ = [];
  sandbox.__TOASTS__ = [];
  sandbox.__SPOKEN__ = [];
  sandbox.__DIDSHOW__ = [];
  sandbox.__ROUTER__ = { params: {} };
  sandbox.__UI_LANG__ = 'zh';
  sandbox.__UI_THEME__ = 'light';
  sandbox.__TTS_SUPPORTED__ = true;
  sandbox.__RERENDER__ = null;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  app = sandbox;
} catch (err) {
  t('编译语言学习词汇域（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

/* ───────────────────────── 断言 ───────────────────────── */

if (app) {
  const Learn = app.__LEARN__;
  const LearnData = app.__LEARN_DATA__;
  const WordsPage = app.__WORDS_PAGE__;
  const DetailPage = app.__DETAIL_PAGE__;

  const put = (k, v) => app.__STORE__.set(k, JSON.stringify({ data: v }));

  /** 渲染一个页面组件（支持重渲染），返回渲染树收集器 */
  const openPage = (Page, params) => {
    app.__ROUTER__ = { params: params || {} };
    app.__TREE__ = [];
    app.__DIDSHOW__ = [];
    app.__resetHooks();
    const render = () => {
      app.__TREE__ = [];
      app.__beginRender();
      Page({});
    };
    app.__RERENDER__ = () => render();
    render();
    // 首次的 useDidShow 回调（页面显示）
    const initial = app.__DIDSHOW__.slice();
    app.__DIDSHOW__ = [];
    for (const cb of initial) cb();

    const walk = (node, o) => {
      if (node === null || node === undefined) return;
      if (typeof node === 'string' || typeof node === 'number') { o.strings.push(String(node)); return; }
      if (Array.isArray(node)) { node.forEach((n) => walk(n, o)); return; }
      if (typeof node === 'object') {
        if (node.props) { walk(node.props, o); return; }
        for (const k of Object.keys(node)) {
          const v = node[k];
          if (k === 'children') walk(v, o);
          else if (k === 'className' && typeof v === 'string') o.classes.push(v);
          else if (typeof v === 'string' || typeof v === 'number') o.strings.push(String(v));
        }
      }
    };
    const collect = () => {
      const out = { strings: [], classes: [] };
      for (const props of app.__TREE__) walk(props, out);
      return out;
    };
    /**
     * 按 class **token** 精确匹配（不能用 includes 子串：
     * 'speakBtn' 会命中 'speakBtnText' ⇒ 拿到的是没有 onClick 的 Text 节点）。
     */
    const hasClass = (cls, needle) => String(cls || '').split(/\s+/).includes(needle);
    const findByClass = (needle) =>
      app.__TREE__.find((p) => hasClass(p.className, needle)) || null;
    /** 文本节点的拼接内容（JSX 里 `{done}/{total}` 是多个子节点，单个字符串匹配不到） */
    const textOf = (node) => {
      if (node === null || node === undefined) return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (typeof node === 'object') {
        if (node.props) return textOf(node.props.children);
        return '';
      }
      return '';
    };
    /** 进度文案（形如 1/12） */
    const progressText = () => {
      const n = findByClass('progressText');
      return n ? textOf(n.props ? n.props.children : n.children) : '';
    };
    return {
      collect,
      findByClass,
      progressText,
      /** 重新触发 useDidShow（模拟离开页面再回来） */
      showAgain: () => {
        const cbs = app.__DIDSHOW__.slice();
        app.__DIDSHOW__ = [];
        for (const cb of cbs) cb();
      }
    };
  };

  const enLang = LearnData.LEARN_LANGS.find((l) => l.id === 'en');
  // ★ 2026-12-02 教材维度：语种下有多本教材，取第一本（默认教材）
  const enCourse = enLang.textbooks[0].levels[0].courses[0];
  const COURSE_ID = enCourse.id;
  const WORD_IDS = enCourse.words.map((w) => w.id);

  const emptyStore = () => ({
    progress: {},
    streak: { days: [] },
    drill: {},
    words: {},
    xp: 0
  });

  /* ── L-P0-1：课程页「还没记住」⇒ 词真的进词汇页今日复习队列 ── */
  put('learnStore', emptyStore());
  const detail = openPage(DetailPage, { courseId: COURSE_ID });
  const notYet = detail.findByClass('btnGhost');
  t(
    'L-P0-1 课程页渲染出「还没记住」按钮',
    !!notYet && typeof notYet.onClick === 'function',
    notYet ? '按钮没有 onClick' : '没找到 btnGhost'
  );
  if (notYet && notYet.onClick) {
    notYet.onClick();
    const q = Learn.getDailyWordQueue('en');
    t(
      'L-P0-1 点「还没记住」后 该词**出现在词汇页今日复习队列**（改前只写 forgotten，队列里没有）',
      q.reviewWords.some((w) => w.id === WORD_IDS[0]),
      JSON.stringify({ review: q.reviewWords.map((w) => w.id).slice(0, 5), target: WORD_IDS[0] })
    );
    const st = Learn.getWordSrs(WORD_IDS[0]);
    t(
      'L-P0-1 该词的 SRS 状态被写成「忘了」（lastGrade=forgot）⇒ 今晚还会再遇到',
      !!st && st.lastGrade === 'forgot',
      JSON.stringify(st)
    );
    const progress = Learn.getCourseProgress(COURSE_ID);
    t(
      'L-P0-1 课程进度里也记为 forgotten（两处口径一致）',
      (progress.forgotten || []).includes(WORD_IDS[0]),
      JSON.stringify(progress)
    );
    t(
      'L-P0-1 掌握集**没有**被这个操作改动（单调口径不破）',
      progress.learned.length === 0,
      JSON.stringify(progress.learned)
    );
  }

  /* ── L-P1-3：词汇卡有发音按钮，且点击真的调 TTS ── */
  put('learnStore', emptyStore());
  app.__SPOKEN__ = [];
  const words = openPage(WordsPage, { lang: 'en' });
  const speakBtn = words.findByClass('speakBtn');
  t('L-P1-3 词汇卡渲染出发音按钮', !!speakBtn, JSON.stringify(words.collect().classes.slice(0, 20)));
  if (speakBtn && speakBtn.onClick) {
    speakBtn.onClick({ stopPropagation: () => {} });
    t(
      'L-P1-3 点发音按钮**真的调用了 TTS**（播的是当前单词）',
      app.__SPOKEN__.length === 1 && app.__SPOKEN__[0].chunks[0] === enCourse.words[0].term,
      JSON.stringify(app.__SPOKEN__)
    );
    t(
      'L-P1-3 TTS 语种按课程语种选（en → en-US）',
      app.__SPOKEN__.length === 1 && app.__SPOKEN__[0].opts.lang === 'en-US',
      JSON.stringify(app.__SPOKEN__[0] && app.__SPOKEN__[0].opts)
    );
  }
  // 端不支持该语种时**不出**按钮（weapp 端 ja/ko）
  put('learnStore', emptyStore());
  app.__TTS_SUPPORTED__ = false;
  const wordsNoTts = openPage(WordsPage, { lang: 'ja' });
  t(
    'L-P1-3 端不支持该语种发音时**不渲染发音按钮**（不给点了没声音的死按钮）',
    !wordsNoTts.findByClass('speakBtn'),
    JSON.stringify(wordsNoTts.collect().classes.slice(0, 20))
  );
  app.__TTS_SUPPORTED__ = true;

  /* ── L-P0-2 / L-P0-3：巩固轮语义 ── */
  put('learnStore', emptyStore());
  const hasConsolidation = typeof Learn.gradeConsolidation === 'function';
  t('L-P0-2 工具层提供巩固轮评分（gradeConsolidation）', hasConsolidation, 'gradeConsolidation 不可用');
  const q0 = Learn.getDailyWordQueue('en');
  const target = q0.newWords[0];
  Learn.gradeWord(target.id, 'good', q0.courseOf[target.id]);
  const stageBefore = (Learn.getWordSrs(target.id) || {}).stage;
  const newQuotaBefore = Learn.getDailyWordQueue('en').newQuotaLeft;
  const reviewQuotaBefore = Learn.getDailyWordQueue('en').reviewQuotaLeft;
  if (hasConsolidation) {
    Learn.gradeConsolidation(target.id, 'good', q0.courseOf[target.id]);
  }
  const stageAfter = (Learn.getWordSrs(target.id) || {}).stage;
  const newQuotaAfter = Learn.getDailyWordQueue('en').newQuotaLeft;
  const reviewQuotaAfter = Learn.getDailyWordQueue('en').reviewQuotaLeft;
  t(
    'L-P0-2 巩固轮评「记住了」**不推进 SRS 阶段**（同一天不该把词刷成已掌握）',
    hasConsolidation && stageBefore === stageAfter,
    JSON.stringify({ stageBefore, stageAfter })
  );
  t(
    'L-P0-2 巩固轮评「记住了」**不消耗当日新词额度**',
    hasConsolidation && newQuotaBefore === newQuotaAfter,
    JSON.stringify({ newQuotaBefore, newQuotaAfter })
  );
  t(
    'L-P0-2 巩固轮评「记住了」**不消耗当日复习额度**',
    hasConsolidation && reviewQuotaBefore === reviewQuotaAfter,
    JSON.stringify({ reviewQuotaBefore, reviewQuotaAfter })
  );
  if (hasConsolidation) {
    Learn.gradeConsolidation(target.id, 'forgot', q0.courseOf[target.id]);
  }
  const qAfter = Learn.getDailyWordQueue('en');
  t(
    'L-P0-3 巩固轮评「忘了」仍把词排回复习队列（用户说没记住就得再见）',
    qAfter.reviewWords.some((x) => x.id === target.id),
    JSON.stringify(qAfter.reviewWords.map((x) => x.id))
  );

  /* ── L-P1-1：今日队列为空 ⇒ 如实说明 ── */
  const store = emptyStore();
  const tomorrow = Date.now() + 3 * 24 * 3600 * 1000;
  const allWords = [];
  // ★ 2026-12-02 教材维度：跨**所有教材**取该语种的全部词
  for (const book of enLang.textbooks)
    for (const lv of book.levels) for (const c of lv.courses) for (const wd of c.words) allWords.push(wd.id);
  store.words = {};
  for (const id of allWords) {
    store.words[id] = { stage: 3, dueAt: tomorrow, lapses: 0, streak: 3, lastGrade: 'good', lastAt: Date.now() };
  }
  store.dailyNewDate = new Date().toISOString().slice(0, 10);
  store.dailyNewCount = 12;
  put('learnStore', store);
  const emptyPage = openPage(WordsPage, { lang: 'en' });
  const emptyStrings = emptyPage.collect().strings;
  t(
    'L-P1-1 今日队列为空时**如实说明「今天没有到期的词」**（不假装「这轮学完啦 0/0」）',
    emptyStrings.some((s) => /今天没有到期的词/.test(s)) &&
      !emptyStrings.some((s) => /learnWords\.finishTitle/.test(s)),
    JSON.stringify(emptyStrings.slice(0, 12))
  );
  t(
    'L-P1-1 队列为空时**不渲染「再来一轮」**（没有词可复习，按钮点了也没意义）',
    !emptyPage.findByClass('primaryBtn'),
    JSON.stringify(emptyPage.collect().classes.slice(0, 20))
  );

  /* ── L-P1-2：离开页面再回来不重置本轮进度 ── */
  put('learnStore', emptyStore());
  const p2 = openPage(WordsPage, { lang: 'en' });
  const card = p2.findByClass('cardWrap');
  t('L-P1-2 词汇页渲染出卡片', !!card, JSON.stringify(p2.collect().classes.slice(0, 20)));
  // 先翻面（评分按钮要翻面后才出现），再评一个词
  if (card && card.onClick) card.onClick({ stopPropagation: () => {} });
  const p2grade = p2.findByClass('gradeForgot');
  t('L-P1-2 翻面后渲染出四档评分按钮', !!p2grade, JSON.stringify(p2.collect().classes.slice(0, 20)));
  if (p2grade && p2grade.onClick) p2grade.onClick({ stopPropagation: () => {} });
  const prog1 = p2.progressText();
  t(
    'L-P1-2 评一个词后进度是 1/N（本轮计数在走）',
    /^1\/\d+$/.test(prog1),
    JSON.stringify(prog1)
  );
  p2.showAgain();
  const prog2 = p2.progressText();
  t(
    'L-P1-2 离开页面再回来**不重置本轮进度**（改前 useDidShow 每次重建队列并清零）',
    /^1\/\d+$/.test(prog2),
    JSON.stringify(prog2)
  );

  /* ── L-P0-4：完成页的「再来一轮」不是空按钮 ──
   * 改前是什么行为：按钮调 buildQueue() 重算当日队列，而当日新词额度已被本轮吃光、
   * 评「记住了」的词到期时间在未来 ⇒ 重建出来的队列**必为空** ⇒ 点了毫无反应。
   * 现在：走巩固轮（复用本轮词表），点了之后真的有词可学。 */
  put('learnStore', emptyStore());
  const p3 = openPage(WordsPage, { lang: 'en' });
  const totalWords = Learn.getDailyWordQueue('en').newWords.length;
  for (let i = 0; i < totalWords; i += 1) {
    const c = p3.findByClass('cardWrap');
    if (c && c.onClick) c.onClick({ stopPropagation: () => {} });
    const g = p3.findByClass('gradeGood');
    if (g && g.onClick) g.onClick({ stopPropagation: () => {} });
  }
  const finishStrings = p3.collect().strings;
  t(
    'L-P0-4 本轮学完后渲染出完成卡（有「再来一轮」按钮）',
    !!p3.findByClass('primaryBtn'),
    JSON.stringify(finishStrings.slice(0, 12))
  );
  const again = p3.findByClass('primaryBtn');
  if (again && again.onClick) {
    again.onClick({ stopPropagation: () => {} });
    const prog = p3.progressText();
    t(
      'L-P0-4 点「再来一轮」后**进入巩固轮且有词可学**（改前重建出来是空队列，点了没反应）',
      !!p3.findByClass('cardWrap') && /^0\/\d+$/.test(prog) && prog.endsWith(`/${totalWords}`),
      JSON.stringify({ prog, classes: p3.collect().classes.slice(0, 16) })
    );
    const qAfterAgain = Learn.getDailyWordQueue('en');
    t(
      'L-P0-4 巩固轮**不消耗当日新词额度**（点一次「再来一轮」就把额度吃掉 ⇒ 当天该学的新词被挤掉）',
      qAfterAgain.newQuotaLeft === 0 && qAfterAgain.newCount === 0,
      JSON.stringify({ newQuotaLeft: qAfterAgain.newQuotaLeft, newCount: qAfterAgain.newCount })
    );
  }
}

let failed = 0;
for (const c of cases) {
  if (!c.ok) failed += 1;
  console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.ok ? '' : ` → ${c.detail}`}`);
}
console.log('─'.repeat(60));
console.log(`PASS ${cases.length - failed} / FAIL ${failed}（共 ${cases.length} 条断言）`);
process.exit(failed > 0 ? 1 : 0);
