#!/usr/bin/env node
/**
 * verify-learn-textbook-modules.mjs —— 语言学习「教材 + 模块」门禁（2026-12-02）。
 *
 * 用户诉求：每个语言可以选择不同教材，并把学习内容分成语法 / 单词 / 写作 / 听力 / 口语。
 * 本门禁守的是**用户可见的事实**，全部行为级断言（真渲染页面 + 真调工具层）：
 *
 *   T-1  每个语种下**有多本教材**，且教材 id 全局唯一（选错教材不会串到别的语种）。
 *   T-2  教材选择**落盘**且**每语种各存一份**（英语用进阶、日语用基础，互不串台）。
 *   T-3  切换教材后：进度统计 / 推荐路径 / 关卡路径 / 词汇队列**都换成那本教材的**
 *        （改前它们算的是语种下所有教材的合计 ⇒ 换教材看起来"没生效"）。
 *   T-4  课程页的 Tab **就是教材声明的模块**（教材不开放写作 ⇒ 就没有写作 Tab）。
 *   T-5  学习页把选中的模块带进课程页（?module=），课程页据此打开对应练习。
 *   T-6  写作模块：提交后**真的按相似度给分**；写错比写得对低分；什么都没写 ⇒ 0 分。
 *   T-7  语法模块：教材有**显式语法题**时用显式的（真语法点 + 讲解），没有才回退派生题。
 *
 * 运行：node .tools/verify-learn-textbook-modules.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 *   T-17 每日新词量可调：设置落盘、队列按设置发、非法值不写脏、UI 有 chip + 档位。
 *   T-18 错词本：跨词书收集「最近评忘了」的词、评「记住了」就离开、可一次拉出来练。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = process.env.LEARN_SRC ? path.resolve(process.env.LEARN_SRC) : path.join(REPO, 'src');

const cases = [];
const t = (name, ok, detail) => cases.push({ name, ok: ok === true, detail: detail === undefined ? '' : String(detail) });

/* ───────────────────────── 桩模块 ───────────────────────── */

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
  navigateTo(o) { globalThis.__NAV__.push({ kind: 'navigateTo', url: o && o.url }); return Promise.resolve(); },
  navigateBack(o) {
    globalThis.__NAV__.push({ kind: 'navigateBack', url: (o && o.url) || '' });
    if (globalThis.__NAVBACK_FAIL__) return Promise.reject(new Error('no stack'));
    return Promise.resolve();
  },
  redirectTo(o) { globalThis.__NAV__.push({ kind: 'redirectTo', url: o && o.url }); return Promise.resolve(); },
  reLaunch(o) { globalThis.__NAV__.push({ kind: 'reLaunch', url: o && o.url }); return Promise.resolve(); },
  switchTab(o) { globalThis.__NAV__.push({ kind: 'switchTab', url: o && o.url }); return Promise.resolve(); },
  getCurrentPages() { return [{}, {}]; },
  vibrateShort() { return Promise.resolve(); },
  setClipboardData() { return Promise.resolve() }
};
export default Taro;
export const useDidShow = (cb) => { globalThis.__DIDSHOW__.push(cb); };
export const useRouter = () => globalThis.__ROUTER__;
export const usePageScroll = () => {};
`;

const REACT_STUB = `
let hooks = [];
let hookDeps = [];
let idx = 0;
globalThis.__beginRender = () => { idx = 0; };
globalThis.__resetHooks = () => { hooks = []; hookDeps = []; idx = 0; };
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
/**
 * ⚠️ useEffect **必须尊重依赖数组**。
 * 不尊重 ⇒ 页面里 useEffect(refresh, []) 会在每次重渲染都跑一遍，
 * 而 refresh 内部 setState ⇒ 无限重渲染 ⇒ 门禁进程 OOM（实测踩过）。
 */
export const useEffect = (fn, deps) => {
  const i = idx++;
  const prev = hookDeps[i];
  const changed =
    !deps || !prev || deps.length !== prev.length || deps.some((d, k) => !Object.is(d, prev[k]));
  if (changed) {
    hookDeps[i] = deps ? deps.slice() : undefined;
    try { fn(); } catch (e) {}
  }
};
export default { useState, useRef, useMemo, useCallback, useEffect };
`;

const JSX_RUNTIME_STUB = `
export const Fragment = 'fragment';
/**
 * 记录渲染出来的 props，**并把元素本身返回**（保留嵌套结构）。
 * ⚠️ 早前版本只记录不返回 ⇒ 父节点的 children 全是 null ⇒ 门禁拿不到
 * 「教材卡上写的是教材名」这类嵌套文字（自己的断言抓不到自己要抓的东西）。
 */
const record = (type, props) => {
  const tree = (globalThis.__TREE__ = globalThis.__TREE__ || []);
  const p = props || {};
  tree.push(p);
  return { type, props: p };
};
export const jsx = (type, props) => record(type, props);
export const jsxs = (type, props) => record(type, props);
export default { Fragment, jsx, jsxs };
`;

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

const THEME_STUB = `
export const brandVars = () => ({});
export const themeModeClass = () => '';
export const useThemeMode = () => ({ resolved: globalThis.__UI_THEME__ || 'light' });
export const useThemeStore = (sel) => (globalThis.__UI_THEME__ || 'light');
export default { brandVars, themeModeClass, useThemeMode, useThemeStore };
`;

const STYLE_STUB = `
const s = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? k : undefined) });
export default s;
`;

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

const TTS_STUB = `
export const isTtsLangSupported = () => true;
export const startSpeak = (chunks, cb, opts) => { globalThis.__SPOKEN__.push({ chunks, opts }); if (cb && cb.onEnd) cb.onEnd(); };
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
import * as LearnPage from '@/pages/learn/index';
import * as DetailPage from '@/pages/learnDetail/index';
import * as WordsPage from '@/pages/learnWords/index';
import * as Learn from '@/utils/learn';
import * as LearnData from '@/data/learn';
import * as Drills from '@/utils/learnDrills';
import WritingDrill from '@/pages/learnDetail/WritingDrill';
globalThis.__WRITING_DRILL__ = WritingDrill;
globalThis.__LEARN_PAGE__ = LearnPage.default;
globalThis.__DETAIL_PAGE__ = DetailPage.default;
globalThis.__WORDS_PAGE__ = WordsPage.default;
globalThis.__LEARN__ = Learn;
globalThis.__LEARN_DATA__ = LearnData;
globalThis.__DRILLS__ = Drills;
`,
      resolveDir: SRC,
      sourcefile: 'verify-learn-textbook-modules-entry.ts',
      loader: 'ts'
    },
    bundle: true,
    format: 'iife',
    write: false,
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
        '@/components/VoiceButton': 'ui',
        '@/components/LearnSources': 'ui',
        '@/components/FlowNextSteps': 'ui'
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
  sandbox.__NAV__ = [];
  sandbox.__NAVBACK_FAIL__ = false;
  sandbox.__ROUTER__ = { params: {} };
  sandbox.__UI_LANG__ = 'zh';
  sandbox.__UI_THEME__ = 'light';
  sandbox.__RERENDER__ = null;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  app = sandbox;
} catch (err) {
  t('编译教材/模块域（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

/* ───────────────────────── 断言 ───────────────────────── */

if (app) {
  const Learn = app.__LEARN__;
  const LearnData = app.__LEARN_DATA__;
  const Drills = app.__DRILLS__;
  const LearnPage = app.__LEARN_PAGE__;
  const DetailPage = app.__DETAIL_PAGE__;
  const WordsPage = app.__WORDS_PAGE__;

  const put = (k, v) => app.__STORE__.set(k, JSON.stringify({ data: v }));

  const openPage = (Page, params) => {
    app.__ROUTER__ = { params: params || {} };
    app.__TREE__ = [];
    app.__DIDSHOW__ = [];
    app.__NAV__ = [];
    app.__NAVBACK_FAIL__ = false;
    app.__resetHooks();
    let renders = 0;
    const render = () => {
      renders += 1;
      if (renders > 200) {
        throw new Error('渲染次数超过 200 —— 疑似无限重渲染（多半是 setState 在渲染期被调用）');
      }
      app.__TREE__ = [];
      app.__beginRender();
      Page({});
    };
    app.__RERENDER__ = () => render();
    render();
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
    const hasClass = (cls, needle) => String(cls || '').split(/\s+/).includes(needle);
    const findByClass = (needle) => app.__TREE__.find((p) => hasClass(p.className, needle)) || null;
    const findAllByClass = (needle) => app.__TREE__.filter((p) => hasClass(p.className, needle));
    const textOf = (node) => {
      if (node === null || node === undefined) return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(textOf).join('');
      if (typeof node === 'object') return node.props ? textOf(node.props.children) : '';
      return '';
    };
    return { collect, findByClass, findAllByClass, textOf };
  };

  const emptyStore = () => ({
    progress: {},
    streak: { days: [] },
    drill: {},
    words: {},
    xp: 0
  });

  /* ── T-1：每语种多本教材，id 全局唯一 ── */
  const allBooks = LearnData.LEARN_LANGS.flatMap((l) => l.textbooks);
  t(
    'T-1 每个语种都有**多本教材**（可切换）',
    LearnData.LEARN_LANGS.every((l) => l.textbooks.length >= 2),
    JSON.stringify(LearnData.LEARN_LANGS.map((l) => ({ lang: l.id, books: l.textbooks.map((b) => b.id) })))
  );
  t(
    'T-1 教材 id **全局唯一**（不会两本教材撞 id ⇒ 进度串台）',
    new Set(allBooks.map((b) => b.id)).size === allBooks.length,
    JSON.stringify(allBooks.map((b) => b.id))
  );
  t(
    'T-1 每本教材都声明了**五个模块**（语法/单词/写作/听力/口语）',
    allBooks.every((b) =>
      ['grammar', 'words', 'writing', 'listening', 'speaking'].every((m) => b.modules.includes(m))
    ),
    JSON.stringify(allBooks.map((b) => ({ id: b.id, modules: b.modules })))
  );
  t(
    'T-1 教材 id 带语种前缀（选教材不会串到别的语种）',
    allBooks.every((b) => b.id.startsWith(b.langId)),
    JSON.stringify(allBooks.map((b) => ({ id: b.id, langId: b.langId })))
  );

  /* ── T-2：教材选择落盘，每语种各存一份 ── */
  put('learnStore', emptyStore());
  const enBooks = LearnData.LEARN_LANGS.find((l) => l.id === 'en').textbooks;
  const jaBooks = LearnData.LEARN_LANGS.find((l) => l.id === 'ja').textbooks;
  const enConv = enBooks[1];
  const jaConv = jaBooks[1];
  Learn.setActiveTextbook('en', enConv.id);
  Learn.setActiveTextbook('ja', jaConv.id);
  t(
    'T-2 教材选择**落盘**（刷新后仍生效）',
    Learn.getActiveTextbookId('en') === enConv.id,
    `${Learn.getActiveTextbookId('en')} != ${enConv.id}`
  );
  t(
    'T-2 教材是**每语种各存一份**（英语选了进阶，不会把日语也改成进阶）',
    Learn.getActiveTextbookId('ja') === jaConv.id && Learn.getActiveTextbookId('en') === enConv.id,
    `en=${Learn.getActiveTextbookId('en')} ja=${Learn.getActiveTextbookId('ja')}`
  );
  t(
    'T-2 选不存在的教材**不写脏值**（落回默认教材）',
    Learn.setActiveTextbook('en', 'not-a-book') === false &&
      Learn.getActiveTextbookId('en') === enConv.id,
    `active=${Learn.getActiveTextbookId('en')}`
  );

  /* ── T-3：换教材 ⇒ 进度/路径/关卡/词汇队列都跟着换 ── */
  put('learnStore', emptyStore());
  const basicEn = enBooks[0];
  const statsBasic = Learn.getLangStats('en', basicEn.id);
  const statsConv = Learn.getLangStats('en', enConv.id);
  t(
    'T-3 进度统计**按教材分开**（两本教材的总词数不同）',
    statsBasic.total !== statsConv.total && statsConv.total > 0,
    JSON.stringify({ basic: statsBasic.total, conv: statsConv.total })
  );
  // 先把当前教材切到会话进阶，再断言「默认统计跟着当前教材走」
  Learn.setActiveTextbook('en', enConv.id);
  t(
    'T-3 统计默认跟随**当前选中教材**',
    Learn.getLangStats('en').total === statsConv.total,
    JSON.stringify({ def: Learn.getLangStats('en').total, conv: statsConv.total })
  );
  Learn.setActiveTextbook('en', basicEn.id);
  // 只在基础教材里学一个词 ⇒ 换教材后进度不该被算过去
  const basicCourse = basicEn.levels[0].courses[0];
  Learn.markWords(basicCourse.id, [basicCourse.words[0].id], true);
  t(
    'T-3 在基础教材学的词**不会**算进会话进阶教材的进度',
    Learn.getLangStats('en', enConv.id).learned === 0 && Learn.getLangStats('en', basicEn.id).learned === 1,
    JSON.stringify({
      conv: Learn.getLangStats('en', enConv.id).learned,
      basic: Learn.getLangStats('en', basicEn.id).learned
    })
  );
  const pathConv = Learn.getRecommendedPath('en', 'zh', enConv.id);
  const pathBasic = Learn.getRecommendedPath('en', 'zh', basicEn.id);
  t(
    'T-3 推荐路径**只在指定教材内**选课',
    pathConv.length > 0 && pathBasic.length > 0 && pathConv[0].courseId !== pathBasic[0].courseId,
    JSON.stringify({ conv: pathConv[0] && pathConv[0].courseId, basic: pathBasic[0] && pathBasic[0].courseId })
  );
  // 词汇队列：按**单词书**发（★ 2026-12-02 单词书维度：教材与单词书是两个维度，
  //   背词跟**词书**走 ⇒ 换教材不会换词表，换词书才换词表）
  const enWbBooks = Learn.getLangWordBooks('en');
  const coreBookOf = enWbBooks.find((b) => b.id.endsWith('-wb-core'));
  const convBookOf = enWbBooks.find((b) => b.id.endsWith('-wb-conv'));
  const coreIdsOf = new Set((coreBookOf ? coreBookOf.words : []).map((w) => w.id));
  const convIdsOf = new Set((convBookOf ? convBookOf.words : []).map((w) => w.id));
  t(
    'T-3 词汇队列**按单词书分开**（两本词书的词不重叠）',
    !!coreBookOf &&
      !!convBookOf &&
      coreBookOf.words.length > 0 &&
      convBookOf.words.length > 0 &&
      coreBookOf.words.every((w) => !convIdsOf.has(w.id)) &&
      convBookOf.words.every((w) => !coreIdsOf.has(w.id)),
    JSON.stringify({
      core: coreBookOf ? coreBookOf.words.length : 0,
      conv: convBookOf ? convBookOf.words.length : 0
    })
  );
  // 真正的隔离保证：**课程 id 全局唯一**（同一门课不可能出现在两本教材里 ⇒ 进度不会串）
  const allCourseIds = allBooks.flatMap((b) => b.levels.flatMap((lv) => lv.courses.map((c) => c.id)));
  t(
    'T-3 课程 id **全局唯一**（进度按教材分开的物理保证）',
    new Set(allCourseIds).size === allCourseIds.length,
    JSON.stringify(allCourseIds)
  );
  const allWordIds = allBooks.flatMap((b) =>
    b.levels.flatMap((lv) => lv.courses.flatMap((c) => c.words.map((w) => w.id)))
  );
  t(
    'T-3 词 id **全局唯一**（SRS 记忆状态不会跨教材串）',
    new Set(allWordIds).size === allWordIds.length,
    `共 ${allWordIds.length} 个词 id`
  );

  /* ── T-4：课程页 Tab = 教材声明的模块 ── */
  put('learnStore', emptyStore());
  const detailConv = openPage(DetailPage, { courseId: enConv.levels[0].courses[0].id });
  const detailClasses = detailConv.collect().classes;
  t(
    'T-4 课程页渲染出**写作 Tab**（教材声明了 writing ⇒ 有这个 Tab）',
    detailClasses.some((c) => c.split(/\s+/).includes('modeTab')) &&
      detailConv.collect().strings.some((s) => /写作/.test(s)),
    JSON.stringify(detailConv.collect().strings.slice(0, 16))
  );
  // Tab 计数：只数**modeBar 的直接子节点**（整棵树的 className 会把嵌套层也数进来 ⇒ 15 而不是 5）
  const modeBarNode = app.__TREE__.find(
    (p) => typeof p.className === 'string' && p.className.split(/\s+/).includes('modeBar')
  );
  // 子节点是元素（{type, props}）⇒ className 在 c.props.className 上
  const modeTabs = modeBarNode
    ? (Array.isArray(modeBarNode.children) ? modeBarNode.children : []).filter((c) => {
        const cls = c && c.props ? c.props.className : c && c.className;
        return typeof cls === 'string' && cls.split(/\s+/).includes('modeTab');
      }).length
    : 0;
  // ⚠️ 断言必须与**教材声明**对齐，不能只写死「5」：
  // 写死 5 的话，「Tab 渲染改成固定 5 个」这种变异就抓不住（碰巧与教材一样多）。
  const convModules = enConv.modules.length;
  t(
    'T-4 课程页 Tab 数量 = **教材声明的模块数**',
    modeTabs === convModules,
    `tabs=${modeTabs} modules=${convModules}`
  );

  /* ── T-5：学习页带模块进课程页 ── */
  put('learnStore', emptyStore());
  const page = openPage(LearnPage, {});
  const pageStrings = page.collect().strings;
  t(
    'T-5 学习页渲染出**教材选择器**（每本教材一张卡）',
    page.findAllByClass('textbookCard').length === enBooks.length,
    `cards=${page.findAllByClass('textbookCard').length}`
  );
  t(
    'T-5 学习页渲染出**五个模块 Tab**',
    page.findAllByClass('moduleTab').length === 5,
    `tabs=${page.findAllByClass('moduleTab').length}`
  );
  const convCard = page.findAllByClass('textbookCard').find((p) => {
    const txt = page.textOf(p.props ? p.props.children : p.children);
    return /会话进阶/.test(txt);
  });
  t('T-5 教材卡上写的是教材名（会话进阶）', !!convCard, '没找到「会话进阶」卡片');
  if (convCard && convCard.onClick) {
    convCard.onClick();
    t(
      'T-5 点教材卡后**真的切换**（落盘 + 当前教材变了）',
      Learn.getActiveTextbookId('en') === enConv.id,
      `active=${Learn.getActiveTextbookId('en')}`
    );
  }
  // 选模块后进课程页要带 ?module=
  const moduleTab = page.findAllByClass('moduleTab').find((p) => {
    const txt = page.textOf(p.props ? p.props.children : p.children);
    return /写作/.test(txt);
  });
  t('T-5 模块 Tab 上写的是模块名（写作）', !!moduleTab, '没找到「写作」模块 Tab');

  /* ── T-6：写作判分 ── */
  const convCourse = enConv.levels[0].courses[0];
  const tasks = Drills.buildWritingTasks(convCourse);
  t(
    'T-6 写作任务**来自教材内容**（显式写作题，不是派生）',
    tasks.length > 0 && convCourse.writing && tasks.length === convCourse.writing.length,
    JSON.stringify({ tasks: tasks.length, explicit: (convCourse.writing || []).length })
  );
  const task = tasks[0];
  const good = Drills.writingScore(task, task.reference);
  const partial = Drills.writingScore(task, task.keywords[0] || task.reference.split(' ')[0]);
  const empty = Drills.writingScore(task, '   ');
  t(
    'T-6 照着参考句写 ⇒ 相似度高（≥90）',
    good >= 90,
    `good=${good}`
  );
  t(
    'T-6 只写关键词 ⇒ 分数**低于**照抄参考句',
    partial < good,
    `partial=${partial} good=${good}`
  );
  // ⚠️ 关键词权重必须**单独**钉一条：
  // 「partial < good」这种相对断言在「只看相似度」的实现下**照样成立** ⇒ 抓不住权重被拿掉的变异。
  // 这里钉的是**下限**：命中全部关键词时不该判低分（句式糙但用词对 ⇒ 有底分）。
  const keywordsOnly = task.keywords.join(' ');
  const kwOnlyScore = Drills.writingScore(task, keywordsOnly);
  t(
    'T-6 命中全部关键词 ⇒ 得分**有下限**（不该判低分；权重被拿掉这条会红）',
    kwOnlyScore >= 40,
    `kwOnly=${kwOnlyScore} answer=${JSON.stringify(keywordsOnly)}`
  );
  t(
    'T-6 什么都没写 ⇒ 0 分（不因为"没写"而给分）',
    empty === 0,
    `empty=${empty}`
  );

  /* ── T-8：写作模块**真的能写、能提交、能看到分数** ──
   * ⚠️ 为什么直接调用组件而不是从页面上找：
   *   门禁的 JSX 桩只**记录**元素，不执行子组件函数（React 才做这件事）
   *   ⇒ 页面上只会看到 <WritingDrill .../> 这个元素，看不到它内部的输入框。
   *   所以这里按 React 的做法**直接调用组件**（等价于渲染它）。 */
  put('learnStore', emptyStore());
  const WritingDrill = app.__WRITING_DRILL__;
  app.__TREE__ = [];
  app.__resetHooks();
  // 重渲染要**真的重跑组件**（React 的行为）：状态变了界面才变，
  // 否则门禁看到的永远是首帧（提交后看不到分数）。
  const writeProps = {
    course: enConv.levels[0].courses[0],
    accent: '#2F6DB5',
    best: 0
  };
  app.__RERENDER__ = () => {
    app.__TREE__ = [];
    app.__beginRender();
    WritingDrill(writeProps);
  };
  WritingDrill(writeProps);
  const writePage = {
    collect: () => {
      const out = { strings: [], classes: [] };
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
      for (const props of app.__TREE__) walk(props, out);
      return out;
    },
    findByClass: (needle) => {
      const has = (cls) => String(cls || '').split(/\s+/).includes(needle);
      return app.__TREE__.find((p) => has(p.className)) || null;
    }
  };
  const writeInput = writePage.findByClass('writeInput');
  t(
    'T-8 写作练习渲染出**输入框**（用户能真的写）',
    !!writeInput,
    JSON.stringify(writePage.collect().classes.slice(0, 18))
  );
  const submitBtn = writePage.findByClass('btnPrimary');
  t('T-8 写作练习有「提交」按钮', !!submitBtn, '没找到提交按钮');
  if (writeInput && submitBtn) {
    // ⚠️ 每次交互后都要**重新取一次节点**：
    // 重新渲染后，旧的 onClick 闭包捕获的是**上一次渲染的 state**（旧 draft），
    // 拿旧节点去点 ⇒ 点到的是空句（门禁会误判成"写完不给分"）。
    const setVal = (v) => {
      const input = writePage.findByClass('writeInput');
      if (input && input.onInput) input.onInput({ detail: { value: v } });
    };
    const clickSubmit = () => {
      const btn = writePage.findByClass('btnPrimary');
      if (btn && btn.onClick) btn.onClick({});
    };
    setVal('');
    clickSubmit();
    t(
      'T-8 什么都没写就提交 ⇒ **不出现分数**（空句不给分）',
      !writePage.collect().strings.some((x) => /\d+%/.test(x)),
      JSON.stringify(writePage.collect().strings.slice(0, 10))
    );
    setVal(tasks[0].reference);
    clickSubmit();
    const after = writePage.collect().strings;
    t(
      'T-8 照着参考句提交 ⇒ **出现相似度分数**（写完真的判分了）',
      after.some((x) => /\d+%/.test(x)),
      JSON.stringify(after.slice(0, 14))
    );
  }

  /* ── T-9：模块 Tab **真正驱动界面**（不再只是"下次开哪个 Tab"） ── */
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  const modPage = openPage(LearnPage, {});
  const modTabs = modPage.findAllByClass('moduleTab');
  t(
    'T-9 每个模块 Tab 上带**该模块的进度徽标**（选了就能看到练到哪）',
    modTabs.length > 0 &&
      modTabs.every((p) => {
        const txt = modPage.textOf(p.props ? p.props.children : p.children);
        return /\d+\/\d+/.test(txt);
      }),
    JSON.stringify(modTabs.map((p) => modPage.textOf(p.props ? p.props.children : p.children)))
  );
  t(
    'T-9 学习页渲染出**模块进度面板**（选中模块的进度条 + 开始练入口）',
    !!modPage.findByClass('modulePanel') && !!modPage.findByClass('moduleStartBtn'),
    JSON.stringify(modPage.collect().classes.filter((c) => /module/i.test(c)).slice(0, 12))
  );

  // 点「写作」Tab ⇒ 界面必须变成写作口径（不是还停在单词口径）
  const writingTab = modTabs.find((p) => {
    const txt = modPage.textOf(p.props ? p.props.children : p.children);
    return /写作/.test(txt);
  });
  t('T-9 找到「写作」模块 Tab', !!writingTab, '没找到写作 Tab');
  if (writingTab && writingTab.onClick) {
    writingTab.onClick();
    const after = modPage.collect();
    t(
      'T-9 选中「写作」后，关卡路径显示**写作口径**（未练过 = 未开始，而不是词数）',
      after.strings.some((x) => /未开始/.test(x)) &&
        !after.strings.some((x) => /\d+\/\d+ 词/.test(x)),
      JSON.stringify(after.strings.filter((x) => /未开始|词/.test(x)).slice(0, 8))
    );
    // 「开始练写作」⇒ 真的带 ?module=writing 进课程页
    app.__NAV__ = [];
    const startBtn = modPage.findByClass('moduleStartBtn');
    if (startBtn && startBtn.onClick) startBtn.onClick();
    const nav = app.__NAV__.filter((n) => n.kind === 'navigateTo');
    t(
      'T-9 点「开始练写作」⇒ **带 ?module=writing** 进课程页',
      nav.some((n) => /learnDetail/.test(n.url) && /module=writing/.test(n.url)),
      JSON.stringify(nav)
    );
  }

  // 练过写作后 ⇒ 路径上显示**最佳分**（而不是"未开始"）
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  Learn.addDrillResult(basicEn.levels[0].courses[0].id, 'writing', 85);
  const scoredPage = openPage(LearnPage, {});
  const scoredWritingTab = scoredPage.findAllByClass('moduleTab').find((p) => {
    const txt = scoredPage.textOf(p.props ? p.props.children : p.children);
    return /写作/.test(txt);
  });
  if (scoredWritingTab && scoredWritingTab.onClick) scoredWritingTab.onClick();
  t(
    'T-9 写作练过之后，路径显示**最佳分 85%**（模块进度如实反映）',
    scoredPage.collect().strings.some((x) => /85%/.test(x)),
    JSON.stringify(scoredPage.collect().strings.filter((x) => /%/.test(x)).slice(0, 10))
  );

  /* ── T-10：模块级进度统计（工具层） ── */
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  const mp0 = Learn.getModuleProgress('en', basicEn.id);
  t(
    'T-10 每个模块都有**模块级进度**（五个模块都在）',
    ['grammar', 'words', 'writing', 'listening', 'speaking'].every((m) => mp0[m] && mp0[m].totalCourses > 0),
    JSON.stringify(Object.keys(mp0))
  );
  const firstCourseId = basicEn.levels[0].courses[0].id;
  Learn.addDrillResult(firstCourseId, 'writing', 60);
  const mp1 = Learn.getModuleProgress('en', basicEn.id);
  t(
    'T-10 练过一课后，**写作**模块进度 +1（其余模块不受影响）',
    mp1.writing.doneCourses === mp0.writing.doneCourses + 1 &&
      mp1.grammar.doneCourses === mp0.grammar.doneCourses,
    JSON.stringify({ before: mp0.writing.doneCourses, after: mp1.writing.doneCourses })
  );
  t(
    'T-10 「没练过」与「练了 0 分」**能区分**（0 分也算练过）',
    Learn.getModuleScoreOfCourse(firstCourseId, 'writing') === 60 &&
      Learn.getModuleScoreOfCourse(firstCourseId, 'grammar') === null,
    JSON.stringify({
      writing: Learn.getModuleScoreOfCourse(firstCourseId, 'writing'),
      grammar: Learn.getModuleScoreOfCourse(firstCourseId, 'grammar')
    })
  );

  // ① 「练了但 0 分」也算练过（练了但全错也是练了）
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  Learn.addDrillResult(firstCourseId, 'grammar', 0);
  t(
    'T-10 练了但得 0 分 ⇒ 仍算**练过**（不是"没练"）',
    Learn.getModuleScoreOfCourse(firstCourseId, 'grammar') === 0 &&
      Learn.getModuleProgress('en', basicEn.id).grammar.doneCourses === 1,
    JSON.stringify({
      score: Learn.getModuleScoreOfCourse(firstCourseId, 'grammar'),
      done: Learn.getModuleProgress('en', basicEn.id).grammar.doneCourses
    })
  );

  // ② 旧数据（无 drillDone、四个 kind 都是 0 占位）必须算**没练过**
  put('learnStore', {
    progress: {},
    streak: { days: [] },
    drill: { [firstCourseId]: { grammar: 0, writing: 0, listening: 0, speaking: 0 } },
    words: {},
    xp: 0
  });
  t(
    'T-10 旧数据里的 0 占位**不算练过**（否则模块进度虚高）',
    Learn.getModuleScoreOfCourse(firstCourseId, 'grammar') === null &&
      Learn.getModuleProgress('en', basicEn.id).grammar.doneCourses === 0,
    JSON.stringify({
      score: Learn.getModuleScoreOfCourse(firstCourseId, 'grammar'),
      done: Learn.getModuleProgress('en', basicEn.id).grammar.doneCourses
    })
  );

  /* ── T-13：路径进度条宽度按**选中模块** ── */
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  Learn.addDrillResult(basicEn.levels[0].courses[0].id, 'writing', 85);
  const barPage = openPage(LearnPage, {});
  const barWritingTab = barPage.findAllByClass('moduleTab').find((p) => {
    const txt = barPage.textOf(p.props ? p.props.children : p.children);
    return /写作/.test(txt);
  });
  if (barWritingTab && barWritingTab.onClick) barWritingTab.onClick();
  const barWidths = app.__TREE__
    .filter((x) => x && typeof x.className === 'string' && x.className.split(/\s+/).includes('pathBarFill'))
    .map((x) => (x.style && x.style.width) || '');
  t(
    'T-13 路径进度条宽度按**选中模块**（写作 85 分 ⇒ 85%，不是词数占比）',
    barWidths.includes('85%'),
    JSON.stringify(barWidths.slice(0, 8))
  );

  /* ── T-14：模块级进度的**百分比**按模块算 ── */
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  Learn.addDrillResult(basicEn.levels[0].courses[0].id, 'writing', 85);
  const pct = Learn.getModuleProgress('en', basicEn.id);
  t(
    'T-14 模块级进度的**百分比按模块算**（写作 > 0，没练的语法 = 0）',
    pct.writing.percent > 0 && pct.grammar.percent === 0,
    JSON.stringify({ writing: pct.writing.percent, grammar: pct.grammar.percent })
  );

  /* ── T-11：词汇页能切语种（不用退回重进） ── */
  put('learnStore', emptyStore());
  Learn.setActiveTextbook('en', basicEn.id);
  const wordsPage = openPage(WordsPage, { lang: 'en' });
  const langTabs = wordsPage.findAllByClass('langTab');
  t(
    'T-11 词汇页渲染出**语种切换**（每个语种一个 Tab）',
    langTabs.length === LearnData.LEARN_LANGS.length,
    'tabs=' + langTabs.length
  );
  const jaTab = langTabs.find((p) => {
    const txt = wordsPage.textOf(p.props ? p.props.children : p.children);
    return /日语/.test(txt);
  });
  t('T-11 语种 Tab 上写的是语种名（日语）', !!jaTab, '没找到日语 Tab');
  if (jaTab && jaTab.onClick) {
    jaTab.onClick();
    t(
      'T-11 点「日语」后**当前语种真的切了**（写盘 + 页面语种跟着变）',
      Learn.readLearnStore().activeLang === 'ja',
      'activeLang=' + Learn.readLearnStore().activeLang
    );
    const jaWords = Learn.getWordBookWords('ja');
    const term = jaWords.length ? jaWords[0].word.term : '';
    t(
      'T-11 切到日语后，词汇卡显示的是**日语词**（队列按新语种重建）',
      jaWords.length > 0 &&
        wordsPage.collect().strings.some((x) => x === term || (term && x.includes(term))),
      JSON.stringify({ term, sample: wordsPage.collect().strings.slice(0, 12) })
    );
  }

  /* ── T-12：返回兜底回「学习」页（不是「我的」） ── */
  put('learnStore', emptyStore());
  const backPage = openPage(WordsPage, { lang: 'en' });
  const backBtn = backPage.findByClass('backButton');
  t('T-12 词汇页有返回按钮', !!backBtn, '没找到返回按钮');
  if (backBtn && backBtn.onClick) {
    app.__NAVBACK_FAIL__ = true;
    app.__NAV__ = [];
    backBtn.onClick();
    // ⚠️ navigateBack 失败是**异步 reject** ⇒ .catch 兜底在微任务里跑
    // ⇒ 断言前必须让出事件循环，否则读到的是还没兜底的中间态（假红）。
    await new Promise((r) => setTimeout(r, 0));
    // navigateBack 失败 ⇒ 兜底必须 reLaunch 到学习页
    const rel = app.__NAV__.filter((n) => n.kind === 'reLaunch');
    t(
      'T-12 词汇页返回失败时**兜底回学习页**（不是晨报首页、不是「我的」）',
      rel.some((n) => /pages\/learn\/index/.test(n.url)) &&
        !rel.some((n) => /pages\/mine\/index/.test(n.url)) &&
        !rel.some((n) => /pages\/briefing\/index/.test(n.url)),
      JSON.stringify(app.__NAV__)
    );
  }
  // 课程页：返回兜底 URL 必须是学习页，且源码里不再回「我的」
  const detailSrc = fs.readFileSync(path.join(SRC, 'pages', 'learnDetail', 'index.tsx'), 'utf8');
  t(
    'T-12 课程页返回兜底**不再指向「我的」**',
    !/switchTab\(\{\s*url:\s*'\/pages\/mine\/index'/.test(detailSrc),
    '课程页仍有 switchTab 到 /pages/mine/index'
  );
  const detailPage = openPage(DetailPage, { courseId: firstCourseId });
  // ⚠️ SubPageHeader 是组件：JSX 桩**不执行组件函数** ⇒ 它不会出现在树里，
  //    但它的 props（fallbackUrl）会被记录 ⇒ 按 props 找。
  const hdrProp = app.__TREE__.find((x) => x && x.fallbackUrl !== undefined);
  t(
    'T-12 课程页的返回兜底目标是**学习页**',
    !!hdrProp && hdrProp.fallbackUrl === '/pages/learn/index',
    JSON.stringify(hdrProp)
  );

  /* ── T-7：显式语法题优先 ── */
  const grammar = Drills.buildGrammarQuestions(convCourse);
  t(
    'T-7 教材的**显式语法题**被采用（题数 = 教材里写的条数）',
    grammar.length === (convCourse.grammar || []).length && grammar.length > 0,
    JSON.stringify({ built: grammar.length, explicit: (convCourse.grammar || []).length })
  );
  t(
    'T-7 显式语法题带**语法点与讲解**（不是无脑挖词填空）',
    grammar.every((q) => !!q.point && !!q.explain),
    JSON.stringify(grammar.slice(0, 2).map((q) => ({ point: q.point, explain: !!q.explain })))
  );
  const basicCourse2 = basicEn.levels[0].courses[0];
  const grammarBasic = Drills.buildGrammarQuestions(basicCourse2);
  t(
    'T-7 没有显式语法题的教材**回退到派生题**（基础教材仍能练语法）',
    grammarBasic.length > 0 && grammarBasic.every((q) => !q.point),
    JSON.stringify(grammarBasic.length)
  );
  /* ── T-15：单词书维度（★ 2026-12-02：单词按单词书来背，可切换） ── */
  put('learnStore', emptyStore());
  const enWb = Learn.getLangWordBooks('en');
  const jaWb = Learn.getLangWordBooks('ja');
  t(
    'T-15 每个语种都有**多本单词书**（可切换）',
    enWb.length >= 2 && jaWb.length >= 2,
    JSON.stringify({ en: enWb.map((b) => b.id), ja: jaWb.map((b) => b.id) })
  );
  const allWb = LearnData.LEARN_LANGS.flatMap((l) => Learn.getLangWordBooks(l.id));
  t(
    'T-15 单词书 id **全局唯一**（不会两本词书撞 id ⇒ 进度串台）',
    new Set(allWb.map((b) => b.id)).size === allWb.length,
    JSON.stringify(allWb.map((b) => b.id))
  );
  t(
    'T-15 单词书 id 带语种前缀（选词书不会串到别的语种）',
    allWb.every((b) => b.id.startsWith(b.langId)),
    JSON.stringify(allWb.map((b) => ({ id: b.id, langId: b.langId })))
  );
  t(
    'T-15 每本单词书的**词表非空**',
    allWb.every((b) => b.words.length > 0),
    JSON.stringify(allWb.map((b) => ({ id: b.id, n: b.words.length })))
  );
  const allWbWordIds = allWb.flatMap((b) => b.words.map((w) => w.id));
  t(
    'T-15 词 id **全局唯一**（SRS 记忆状态不会跨词书串）',
    new Set(allWbWordIds).size === allWbWordIds.length,
    `共 ${allWbWordIds.length} 个词 id`
  );
  const coreBook = enWb.find((b) => b.id.endsWith('-wb-core'));
  const convBook = enWb.find((b) => b.id.endsWith('-wb-conv'));
  const freqBook = enWb.find((b) => b.id.endsWith('-wb-freq'));
  t(
    'T-15 核心词书 = 基础教材的词、场景词书 = 会话教材的词（**同一批词 id** ⇒ 记忆状态共享，不记两遍）',
    !!coreBook &&
      !!convBook &&
      coreBook.words.some((w) =>
        basicEn.levels.some((lv) => lv.courses.some((c) => c.words.some((cw) => cw.id === w.id)))
      ) &&
      convBook.words.some((w) =>
        enConv.levels.some((lv) => lv.courses.some((c) => c.words.some((cw) => cw.id === w.id)))
      ),
    JSON.stringify({
      core: coreBook ? coreBook.words.length : 0,
      conv: convBook ? convBook.words.length : 0
    })
  );
  t(
    'T-15 不同词书之间**词不重复**（同一本词书里不会有两个一样的词）',
    !!coreBook &&
      !!convBook &&
      !!freqBook &&
      coreBook.words.every((w) => !freqBook.words.some((x) => x.term === w.term)) &&
      convBook.words.every((w) => !freqBook.words.some((x) => x.term === w.term)),
    JSON.stringify({
      core: coreBook ? coreBook.words.length : 0,
      conv: convBook ? convBook.words.length : 0,
      freq: freqBook ? freqBook.words.length : 0
    })
  );
  // 单词书选择：落盘 / 每语种各存一份 / 拒绝非法 id
  const enFreqId = freqBook ? freqBook.id : '';
  const jaConvWbId = (jaWb.find((b) => b.id.endsWith('-wb-conv')) || {}).id || '';
  Learn.setActiveWordBook('en', enFreqId);
  Learn.setActiveWordBook('ja', jaConvWbId);
  t(
    'T-15 单词书选择**落盘**（刷新后仍生效）',
    Learn.getActiveWordBookId('en') === enFreqId,
    `${Learn.getActiveWordBookId('en')} != ${enFreqId}`
  );
  t(
    'T-15 单词书是**每语种各存一份**（英语选了高频常用，不会把日语也改掉）',
    Learn.getActiveWordBookId('ja') === jaConvWbId && Learn.getActiveWordBookId('en') === enFreqId,
    `en=${Learn.getActiveWordBookId('en')} ja=${Learn.getActiveWordBookId('ja')}`
  );
  t(
    'T-15 选不存在的单词书**不写脏值**（落回默认词书）',
    Learn.setActiveWordBook('en', 'not-a-book') === false &&
      Learn.getActiveWordBookId('en') === enFreqId,
    `active=${Learn.getActiveWordBookId('en')}`
  );
  // 队列 / 统计 / 模块进度都按**当前词书**
  const qWb = Learn.getDailyWordQueue('en');
  const freqIds = new Set((freqBook ? freqBook.words : []).map((w) => w.id));
  t(
    'T-15 每日队列的**新词**只来自当前单词书（换词书 ⇒ 换一批新词）',
    qWb.newWords.length > 0 && qWb.newWords.every((w) => freqIds.has(w.id)),
    JSON.stringify({ n: qWb.newWords.length, sample: qWb.newWords.slice(0, 3).map((w) => w.term) })
  );
  const stWb = Learn.getLangWordStats('en');
  t(
    'T-15 词汇统计**按当前单词书**（总数 = 那本词书的词数）',
    stWb.total === (freqBook ? freqBook.words.length : -1),
    JSON.stringify({ stats: stWb.total, book: freqBook ? freqBook.words.length : -1 })
  );
  const textbookWordTotal = basicEn.levels
    .flatMap((lv) => lv.courses)
    .reduce((a, c) => a + c.words.length, 0);
  const mpWb = Learn.getModuleProgress('en', basicEn.id);
  t(
    'T-15 单词模块进度**按当前单词书**（总词数 = 那本词书的词数，不是教材的）',
    mpWb.words.totalWords === (freqBook ? freqBook.words.length : -1) &&
      mpWb.words.totalWords !== textbookWordTotal,
    JSON.stringify({ module: mpWb.words.totalWords, book: freqBook ? freqBook.words.length : -1, textbook: textbookWordTotal })
  );
  const learnedBefore = Learn.getModuleProgress('en', basicEn.id).words.learnedWords;
  if (freqBook && freqBook.words.length) {
    Learn.gradeWord(freqBook.words[0].id, 'good', undefined, Date.now());
  }
  const learnedAfter = Learn.getModuleProgress('en', basicEn.id).words.learnedWords;
  t(
    'T-15 背过的词**计入单词书进度**（不是只记教材课程进度）',
    learnedAfter === learnedBefore + 1,
    `before=${learnedBefore} after=${learnedAfter}`
  );
  // 词汇页：渲染单词书 Tab，且**不再**按教材切换
  put('learnStore', emptyStore());
  Learn.setActiveWordBook('en', coreBook ? coreBook.id : '');
  const wbPage = openPage(WordsPage, { lang: 'en' });
  const wbTabs = wbPage.findAllByClass('wordBookTab');
  t(
    'T-15 词汇页渲染出**单词书切换**（每本词书一个 Tab）',
    wbTabs.length === enWb.length,
    'tabs=' + wbTabs.length
  );
  t(
    'T-15 词汇页**不再按教材切换**（词表跟词书走，不是跟教材走）',
    wbPage.findAllByClass('bookTab').length === 0,
    '还有教材 Tab：' + wbPage.findAllByClass('bookTab').length
  );
  const freqTab = wbTabs.find((p) =>
    /高频常用/.test(wbPage.textOf(p.props ? p.props.children : p.children))
  );
  t('T-15 单词书 Tab 上写的是书名（高频常用）', !!freqTab, '没找到高频常用 Tab');
  if (freqTab && freqTab.onClick) {
    freqTab.onClick();
    t(
      'T-15 点「高频常用」后**单词书真的切了**（写盘）',
      Learn.getActiveWordBookId('en') === enFreqId,
      'active=' + Learn.getActiveWordBookId('en')
    );
    const shown = wbPage.collect().strings;
    t(
      'T-15 切换后页面上是**高频常用**的词（不是核心词的词）',
      !!freqBook &&
        shown.some((x) => freqBook.words.some((w) => w.term === String(x).trim())),
      JSON.stringify({ sample: shown.slice(0, 10) })
    );
  }
  // 学习页：单词模块面板列出该语种的每一本单词书
  put('learnStore', emptyStore());
  Learn.setActiveWordBook('en', coreBook ? coreBook.id : '');
  const learnPageWb = openPage(LearnPage, {});
  const wbRows = learnPageWb.findAllByClass('wordBookRow');
  t(
    'T-15 学习页单词模块面板列出**该语种的每一本单词书**（可切换）',
    wbRows.length === enWb.length,
    'rows=' + wbRows.length
  );
  const wbRowText = wbRows.map((p) => learnPageWb.textOf(p.props ? p.props.children : p.children));
  t(
    'T-15 学习页的单词书行**写出书名与进度**（用户看得懂当前背哪本、背到哪）',
    wbRowText.some((x) => /核心基础/.test(x)) &&
      wbRowText.some((x) => /\d+\/\d+/.test(x)),
    JSON.stringify(wbRowText)
  );

  /* ── T-16：复习池**跨词书**（换词书不丢复习计划） ──
   * 改前队列只扫当前词书 ⇒ 换一本词书后，另一本里"到期该复习 / 刚标忘了"的词
   * 静默消失（界面表现为"今日待复习 0"，像是复习完了，实际没复习）。 */
  put('learnStore', emptyStore());
  const enWb16 = Learn.getLangWordBooks('en');
  const coreB16 = enWb16.find((b) => b.id.endsWith('-wb-core'));
  const freqB16 = enWb16.find((b) => b.id.endsWith('-wb-freq'));
  const freqIds16 = new Set(freqB16.words.map((w) => w.id));
  t(
    'T-16 取词书与词书 id 都存在（前置条件）',
    !!coreB16 && !!freqB16 && coreB16.words.length > 0,
    JSON.stringify({ core: !!coreB16, freq: !!freqB16 })
  );
  if (coreB16 && freqB16) {
    // ① 在「核心基础」里制造一个**已到期**的词（SRS 里 dueAt 在过去）
    const PAST = Date.now() - 60 * 60 * 1000;
    put('learnStore', {
      ...emptyStore(),
      words: {
        [coreB16.words[0].id]: {
          stage: 1,
          dueAt: PAST,
          lapses: 0,
          streak: 1,
          lastGrade: 'good',
          lastAt: PAST
        }
      }
    });
    Learn.setActiveWordBook('en', freqB16.id);
    const qCross = Learn.getDailyWordQueue('en');
    t(
      'T-16 到期复习词**跨词书**（在别的词书里学的，到期了照样要复习）',
      qCross.reviewWords.some((w) => w.id === coreB16.words[0].id),
      JSON.stringify({ reviews: qCross.reviewWords.map((w) => w.term) })
    );
    t(
      'T-16 该复习词确实**不在当前词书里**（否则这条断言是空转）',
      !freqIds16.has(coreB16.words[0].id),
      'inCurrent=' + freqIds16.has(coreB16.words[0].id)
    );
    t(
      'T-16 新词仍**只来自当前单词书**（换词书 ⇒ 换一批新词）',
      qCross.newWords.length > 0 && qCross.newWords.every((w) => freqIds16.has(w.id)),
      JSON.stringify({ n: qCross.newWords.length, sample: qCross.newWords.slice(0, 3).map((w) => w.term) })
    );
    const stCross = Learn.getLangWordStats('en');
    t(
      'T-16 「今日待复习」统计**跨词书**（不会界面显示 0、队列里却还有复习词）',
      stCross.due >= 1 && qCross.reviewWords.length >= 1,
      JSON.stringify({ due: stCross.due, reviews: qCross.reviewWords.length })
    );
    // ② 标「忘了」的词有 10 分钟重新学习窗口 ⇒ 换词书后也必须再遇到一次
    put('learnStore', emptyStore());
    Learn.gradeWord(coreB16.words[1].id, 'forgot', undefined, Date.now());
    Learn.setActiveWordBook('en', freqB16.id);
    const qForgot = Learn.getDailyWordQueue('en');
    t(
      'T-16 换词书后，刚标「忘了」的词**仍会再出现一次**（重新学习窗口跨词书）',
      qForgot.reviewWords.some((w) => w.id === coreB16.words[1].id),
      JSON.stringify({ reviews: qForgot.reviewWords.map((w) => w.term) })
    );
  }

  /* ── T-17：每日新词量可调（对标百词斩「自定义每日学习词数」） ── */
  put('learnStore', emptyStore());
  t(
    'T-17 默认每日新词量 = 12、复习 = 30（老用户行为零变化）',
    Learn.getDailyNewLimit() === 12 && Learn.getDailyReviewLimit() === 30,
    JSON.stringify({ new: Learn.getDailyNewLimit(), review: Learn.getDailyReviewLimit() })
  );
  t(
    'T-17 设置每日新词量**落盘**（20 ⇒ 复习上限推导为 50）',
    Learn.setDailyNewLimit(20) === true &&
      Learn.getDailyNewLimit() === 20 &&
      Learn.getDailyReviewLimit() === 50 &&
      Learn.readLearnStore().dailyNewLimit === 20,
    JSON.stringify(Learn.readLearnStore().dailyNewLimit)
  );
  t(
    'T-17 非法值**不写脏**（越界 / 非整数一律拒绝，落回原值）',
    Learn.setDailyNewLimit(2) === false &&
      Learn.setDailyNewLimit(100) === false &&
      Learn.setDailyNewLimit(12.5) === false &&
      Learn.getDailyNewLimit() === 20,
    'limit=' + Learn.getDailyNewLimit()
  );
  // 队列按新额度发新词
  put('learnStore', emptyStore());
  Learn.setDailyNewLimit(5);
  const q5 = Learn.getDailyWordQueue('en');
  t(
    'T-17 新词队列**按用户设置的额度**发（5 ⇒ 正好 5 个新词）',
    q5.newWords.length === 5,
    JSON.stringify({ n: q5.newWords.length, total: q5.newCount })
  );
  // UI：chip + 档位
  put('learnStore', emptyStore());
  Learn.setActiveWordBook('en', coreBook.id);
  const quotaPage = openPage(WordsPage, { lang: 'en' });
  const chip = quotaPage.findByClass('quotaChip');
  t(
    'T-17 词汇页渲染**每日词量 chip**（显示当前值 12）',
    !!chip && /每日 12 词/.test(quotaPage.textOf(chip.props ? chip.props.children : chip.children)),
    JSON.stringify(quotaPage.collect().strings.slice(0, 10))
  );
  if (chip && chip.onClick) {
    chip.onClick();
    const opts = quotaPage.findAllByClass('quotaOpt');
    const opt20 = opts.find((p) => quotaPage.textOf(p.props ? p.props.children : p.children) === '20');
    t(
      'T-17 点 chip 后展开**档位列表**（含 20）',
      opts.length >= 4 && !!opt20,
      JSON.stringify(opts.map((p) => quotaPage.textOf(p.props ? p.props.children : p.children)))
    );
    if (opt20 && opt20.onClick) {
      opt20.onClick();
      t(
        'T-17 点档位后**写盘并生效**（20）',
        Learn.getDailyNewLimit() === 20,
        'limit=' + Learn.getDailyNewLimit()
      );
    }
  }

  /* ── T-18：错词本（跨词书收集「最近评忘了」的词，可一次拉出来练） ── */
  const wbCore = Learn.getLangWordBooks('en').find((b) => b.id.endsWith('-wb-core'));
  const wbFreq = Learn.getLangWordBooks('en').find((b) => b.id.endsWith('-wb-freq'));
  const wCore = wbCore.words[0];
  const wFreq = wbFreq.words[0];
  const wGood = wbFreq.words[1];
  const T0 = Date.UTC(2026, 11, 2, 9, 0, 0);
  put('learnStore', {
    ...emptyStore(),
    words: {
      [wCore.id]: { stage: 0, dueAt: T0, lapses: 1, streak: 0, lastGrade: 'forgot', lastAt: T0 - 60000 },
      [wFreq.id]: { stage: 1, dueAt: T0, lapses: 2, streak: 1, lastGrade: 'forgot', lastAt: T0 },
      [wGood.id]: { stage: 2, dueAt: T0, lapses: 1, streak: 1, lastGrade: 'good', lastAt: T0 }
    }
  });
  const wrong = Learn.getWrongWords('en');
  t(
    'T-18 错词本**跨词书**收集（核心词书 + 高频词书里评「忘了」的都在）',
    wrong.length === 2 &&
      wrong.some((w) => w.id === wCore.id) &&
      wrong.some((w) => w.id === wFreq.id),
    JSON.stringify(wrong.map((w) => w.term))
  );
  t(
    'T-18 最近一次评「记住了」的词**不在**错词本里（评「记住了」就离开）',
    !wrong.some((w) => w.id === wGood.id),
    JSON.stringify(wrong.map((w) => w.id))
  );
  t(
    'T-18 排序：**最近忘的排前面**',
    !!wrong[0] && wrong[0].id === wFreq.id,
    JSON.stringify(wrong.map((w) => w.id))
  );
  // UI：入口 chip + 列表 + 开练
  const wrongPage = openPage(WordsPage, { lang: 'en' });
  const chips = wrongPage.findAllByClass('quotaChip');
  const wrongChip = chips.find((p) =>
    /错词本 2/.test(wrongPage.textOf(p.props ? p.props.children : p.children))
  );
  t(
    'T-18 词汇页渲染**错词本入口**（写清有几条）',
    !!wrongChip,
    JSON.stringify(chips.map((p) => wrongPage.textOf(p.props ? p.props.children : p.children)))
  );
  if (wrongChip && wrongChip.onClick) {
    wrongChip.onClick();
    const rows = wrongPage.findAllByClass('wrongRow');
    const pracBtn = wrongPage.findByClass('primaryBtn');
    t(
      'T-18 点错词本后**展开错词列表**（词 + 释义 + 练这 N 个）',
      rows.length === 2 && !!pracBtn,
      JSON.stringify(wrongPage.collect().strings.slice(0, 14))
    );
    if (pracBtn && pracBtn.onClick) {
      pracBtn.onClick();
      const afterWrong = wrongPage.collect().strings;
      t(
        'T-18 「练这 N 个」真的把错词**排进队列**（标题换成错词本、第一张卡是最近忘的词）',
        afterWrong.some((x) => String(x).trim() === '错词本') &&
          afterWrong.some((x) => String(x).trim() === wFreq.term),
        JSON.stringify(afterWrong.slice(0, 40))
      );
      // 翻面 → 评「记住了」⇒ 队列推进到下一个错词（不是重建当日队列），且离开错词本
      const cardWrap = wrongPage.findByClass('cardWrap');
      if (cardWrap && cardWrap.onClick) cardWrap.onClick();
      const goodBtn = wrongPage.findByClass('gradeGood');
      if (goodBtn && goodBtn.onClick) goodBtn.onClick();
      const afterGrade = wrongPage.collect().strings;
      t(
        'T-18 评完「记住了」队列**推进到下一个错词**（练错词用的是错词队列，不是重建当日队列）',
        afterGrade.some((x) => String(x).trim() === wCore.term),
        JSON.stringify(afterGrade.slice(0, 40))
      );
      t(
        'T-18 错词评「记住了」后**离开错词本**（练会一个少一个）',
        Learn.getWrongWords('en').length === 1,
        JSON.stringify(Learn.getWrongWords('en').map((w) => w.term))
      );
    }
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
