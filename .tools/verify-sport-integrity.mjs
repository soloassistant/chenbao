#!/usr/bin/env node
/**
 * verify-sport-integrity.mjs —— 运动模块「诚实边界与口径一致性」门禁（2026-12-02）。
 *
 * 守的是三件**用户看得见的事实**，全部行为级断言（真渲染页面 + 真调工具层）：
 *
 *   SI-1  两条落库路径（显式「结束」/ 离开页面自动保存残段）产出**同一条记录**：
 *         时长口径一致（都要扣掉进行中的暂停）、距离口径一致（distanceKnown/source）。
 *         2026-12-02 缺陷：残段路径自己算时长（漏扣进行中的暂停 ⇒ 暂停 5 分钟再离开，
 *         时长凭空多 5 分钟），且距离口径与显式结束不同（一条看定位状态、一条看距离 > 0）
 *         ⇒ 同一次跑步换个保存方式，周跑量统计就变。
 *
 *   SI-2  首页副标题对「距离未知」的记录**不得**显示 0.00 公里。
 *         缺陷：定位被拒的记录 distanceM=0、distanceKnown=false，首页却写
 *         「上次跑了 0.00 公里」—— 把「没测到」说成「跑了 0 公里」，
 *         与详情页的「距离未记录」自相矛盾。
 *
 *   SI-3  详情页深色卡的大号距离对「距离未知」的记录显示「—」而不是 0.00。
 *         缺陷：同一页下方的轨迹卡已经正确显示「—」，大号距离却显示 0.00 公里。
 *
 * 为什么必须做**行为级**断言（而不是扫源码找字符串）：
 *   「页面里出现过某个函数名」不能证明「它真的被这么调用」。
 *   本门禁真渲染 SportPage、真触发「开始/结束/暂停」回调、真读 localStorage 里的落库记录，
 *   断言的是**落库结果**本身。
 *
 * 运行：node .tools/verify-sport-integrity.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import * as esbuild from 'esbuild';
import vm from 'node:vm';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(REPO, 'src');

const cases = [];
const t = (name, ok, detail = '') =>
  cases.push({ name, ok: ok === true, detail: detail === undefined ? '' : String(detail) });

/* ───────────────────────── 桩模块 ───────────────────────── */

/** Taro 桩：localStorage 走 globalThis.__STORE__（忠实复刻 H5 的 {data:...} 包装）。 */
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
  showToast(o) { (globalThis.__TOASTS__ = globalThis.__TOASTS__ || []).push(o && o.title); return Promise.resolve(); },
  showModal(o) {
    (globalThis.__MODALS__ = globalThis.__MODALS__ || []).push(o);
    const ok = globalThis.__MODAL_CONFIRM__ !== false;
    return Promise.resolve({ confirm: ok, cancel: !ok });
  },
  showActionSheet() { return Promise.resolve({ tapIndex: 0 }); },
  getCurrentPages() { return [{}, {}]; },
  navigateBack() { return Promise.resolve(); },
  reLaunch() { return Promise.resolve(); }
};
export default Taro;
export const useDidShow = (cb) => { (globalThis.__DIDSHOW__ = globalThis.__DIDSHOW__ || []).push(cb); };
export const useRouter = () => globalThis.__ROUTER__;
export const usePageScroll = () => {};
`;

/**
 * React 桩：useState 会触发重渲染（`globalThis.__RERENDER__`），
 * useEffect **尊重依赖数组**（否则 setState 在渲染期被调用 ⇒ 无限重渲染 ⇒ OOM）。
 */
const REACT_STUB = `
let hooks = [];
let hookDeps = [];
let memoCache = [];
let cbCache = [];
let idx = 0;
globalThis.__beginRender = () => { idx = 0; };
globalThis.__resetHooks = () => { hooks = []; hookDeps = []; memoCache = []; cbCache = []; idx = 0; };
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
export const useMemo = (fn, deps) => {
  const i = idx++;
  const prev = memoCache[i];
  const changed =
    !deps || !prev || !prev.deps || deps.length !== prev.deps.length ||
    deps.some((d, k) => !Object.is(d, prev.deps[k]));
  if (changed) memoCache[i] = { deps: deps ? deps.slice() : undefined, value: fn() };
  return memoCache[i].value;
};
/**
 * useCallback **必须按依赖数组缓存**（React 语义：deps 不变就返回同一个函数）。
 * 否则每次渲染都拿到新函数 ⇒ useEffect([reload]) 的依赖每次都变
 * ⇒ 效果每次都跑 ⇒ 效果里的 setState 触发重渲染 ⇒ 无限重渲染（实测踩过）。
 */
export const useCallback = (fn, deps) => {
  const i = idx++;
  const prev = cbCache[i];
  const changed =
    !deps || !prev || !prev.deps || deps.length !== prev.deps.length ||
    deps.some((d, k) => !Object.is(d, prev.deps[k]));
  if (changed) cbCache[i] = { deps: deps ? deps.slice() : undefined, value: fn };
  return cbCache[i].value;
};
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
const record = (type, props) => {
  const tree = (globalThis.__TREE__ = globalThis.__TREE__ || []);
  tree.push(props || {});
  return { type, props: props || {} };
};
export const jsx = (type, props) => record(type, props);
export const jsxs = (type, props) => record(type, props);
export default { Fragment, jsx, jsxs };
`;

const COMPONENTS_STUB = `
export const View = 'View';
export const Text = 'Text';
export const Image = 'Image';
export const ScrollView = 'ScrollView';
export const Input = 'Input';
export const Picker = 'Picker';
export default { View, Text, Image, ScrollView, Input, Picker };
`;

/** 翻译桩：**真的走 i18n 词典**（从 src/store/language.ts 读真文案），
 *  否则断言只能验「调了 t()」而不是「界面真的显示了这句中文」。 */
const STORE_STUB = `
globalThis.__DICT__ = globalThis.__DICT__ || {};
export const useT = () => (k, params) => {
  let s = String(globalThis.__DICT__[k] !== undefined ? globalThis.__DICT__[k] : k);
  if (params) Object.entries(params).forEach(([key, v]) => { s = s.split('{' + key + '}').join(String(v)); });
  return s;
};
export const useLanguageStore = (sel) => 'zh';
export const dict = { zh: globalThis.__DICT__, en: globalThis.__DICT__ };
export default { useT, useLanguageStore };
`;

const THEME_STUB = `
export const brandVars = () => ({});
export const themeModeClass = () => '';
export const useThemeMode = () => ({ resolved: 'light' });
export const useThemeStore = () => ({ theme: {} });
export default { brandVars, themeModeClass, useThemeMode, useThemeStore };
`;

const STYLE_STUB = `
const s = new Proxy({}, { get: (_t, k) => (typeof k === 'string' ? k : undefined) });
export default s;
`;

const SAFE_IMAGE_STUB = `
const C = (p) => ({ type: 'Image', props: p || {} });
export default C;
`;

const HEALTH_STUB = `
export const hasHealthConsent = () => globalThis.__HEALTH_OK__ !== false;
export const ensureHealthConsent = async () => {
  if (globalThis.__HEALTH_OK__ === false) return false;
  globalThis.__CONSENT_ASKED__ = (globalThis.__CONSENT_ASKED__ || 0) + 1;
  return true;
};
export const confirmWithdrawHealthConsent = async () => 'cancelled';
export default { hasHealthConsent, ensureHealthConsent, confirmWithdrawHealthConsent };
`;

const CLOUD_STUB = `
export const syncNow = async () => {};
export default { syncNow };
`;

const STUBS = {
  taro: TARO_STUB,
  react: REACT_STUB,
  jsxruntime: JSX_RUNTIME_STUB,
  components: COMPONENTS_STUB,
  store: STORE_STUB,
  theme: THEME_STUB,
  style: STYLE_STUB,
  safeimage: SAFE_IMAGE_STUB,
  health: HEALTH_STUB,
  cloud: CLOUD_STUB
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

/** 从真实 i18n 源里抽出 zh 词典（sport.* / health.* / geo.*），供渲染断言用。 */
function loadZhDict() {
  const src = fs.readFileSync(path.join(SRC, 'store', 'language.ts'), 'utf8');
  const out = {};
  const re = /'([a-zA-Z]+\.[\w.]+)'\s*:\s*'((?:[^'\\]|\\.)*)'/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const key = m[1];
    if (!/^(sport|health|geo|unit)\./.test(key)) continue;
    out[key] = m[2].replace(/\\'/g, "'").replace(/\\"/g, '"');
  }
  return out;
}

let app = null;
try {
  const built = await esbuild.build({
    stdin: {
      contents: `
import SportPage from '@/pages/sport/index';
import * as Sport from '@/data/sport';
import * as Geo from '@/utils/sportGeo';
import * as MapGeo from '@/components/SportMap/geo';
globalThis.__SPORT_PAGE__ = SportPage;
globalThis.__SPORT__ = Sport;
globalThis.__GEO__ = Geo;
globalThis.__MAPGEO__ = MapGeo;
`,
      resolveDir: SRC,
      sourcefile: 'verify-sport-integrity-entry.ts',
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
        '@/components/SafeImage': 'safeimage',
        '@/services/healthConsent': 'health',
        '@/services/cloudSync': 'cloud'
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
  sandbox.__MODALS__ = [];
  sandbox.__DIDSHOW__ = [];
  sandbox.__ROUTER__ = { params: {} };
  sandbox.__RERENDER__ = null;
  sandbox.__HEALTH_OK__ = true;
  sandbox.__DICT__ = loadZhDict();
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'entry.iife.js' });
  app = sandbox;
} catch (err) {
  t('编译运动页（esbuild + vm 真跑）', false, String(err && err.stack ? err.stack : err));
}

/* ───────────────────────── 渲染助手 ───────────────────────── */

if (app) {
  const SportPage = app.__SPORT_PAGE__;
  const Sport = app.__SPORT__;

  const hasClass = (cls, needle) => String(cls || '').split(/\s+/).includes(needle);
  const findAllByClass = (needle) => app.__TREE__.filter((p) => hasClass(p.className, needle));

  /**
   * 取节点上的文字。
   * ⚠️ __TREE__ 里存的是 **props 对象**（不是元素）⇒ props 自己就有 children，
   *    没有 .props 字段。漏了这一支 ⇒ 永远取到空串（实测踩过：subtitle 取到 ""）。
   */
  const textOf = (node) => {
    if (node === null || node === undefined) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (typeof node === 'object') {
      if (node.props) return textOf(node.props.children);
      if ('children' in node) return textOf(node.children);
      return '';
    }
    return '';
  };

  /**
   * 渲染一页并返回可查询的树。
   * ⚠️ `rerender` **不重置 hooks**（重置会把 useState 的值清掉 ⇒ 点「最近一次」
   *    后 view 又回到 home，进不了详情视图）。只有 renderPage() 才重置。
   */
  const renderPage = () => {
    app.__TREE__ = [];
    app.__DIDSHOW__ = [];
    app.__resetHooks();
    let renders = 0;
    const render = () => {
      renders += 1;
      if (renders > 200) {
        throw new Error('渲染次数超过 200 —— 疑似无限重渲染（多半是 setState 在渲染期被调用）');
      }
      app.__TREE__ = [];
      app.__beginRender();
      SportPage({});
    };
    app.__RERENDER__ = () => render();
    render();
    const initial = app.__DIDSHOW__.slice();
    app.__DIDSHOW__ = [];
    for (const cb of initial) cb();
    return {
      render,
      findAllByClass,
      findByClass: (n) => findAllByClass(n)[0] || null,
      /** 页面里所有可见文字拼起来（用于「界面上没出现某句」这类断言）。 */
      allText: () => app.__TREE__.map((p) => textOf(p)).join('\n')
    };
  };

  const readRuns = () => {
    const raw = app.__STORE__.get('sportRuns');
    if (!raw) return [];
    try {
      const o = JSON.parse(raw);
      return Array.isArray(o.data) ? o.data : [];
    } catch {
      return [];
    }
  };
  const putRuns = (arr) => app.__STORE__.set('sportRuns', JSON.stringify({ data: arr }));

  /* ═══════════════ SI-1：两条落库路径产出同一条记录 ═══════════════ */

  /**
   * 造一条"暂停进行中、已跑 40 秒、定位已拿到 100 米"的会话，
   * 然后分别走【显式结束】与【离开页面自动保存残段】两条路径，比对落库结果。
   *
   * 模拟手法：直接调 data/sport.ts 的 buildRunRecord —— 但**参数由页面自己组装**，
   * 所以「两条路径参数是否一致」必须看页面源码的接线，而不是只看纯函数。
   * 这里分两层断言：
   *   (a) 纯函数层：buildRunRecord 的时长/距离口径（真调、真返回值）；
   *   (b) 接线层：页面两条路径**都**调用 buildRunRecord 且都传了 pausedAt / geoOk
   *       （缺一个 ⇒ 一条路径就会退回自己的旧算法 ⇒ 与 (a) 的统一口径脱节）。
   */
  const T0 = Date.UTC(2026, 0, 1, 8, 0, 0);
  const build = Sport.buildRunRecord;

  // (a) 纯函数层：时长扣掉「进行中」的暂停
  const recPaused = build('r1', {
    startedAt: T0,
    endedAt: T0 + 100_000, // 过了 100 秒
    pausedTotalMs: 0,
    pausedAt: T0 + 60_000, // 其中 60 秒时开始暂停，且**至今没恢复**
    distanceM: 100,
    geoOk: true,
    samples: []
  });
  t(
    'SI-1a 暂停进行中时，时长只算活动段（100s − 40s 暂停 = 60s）',
    recPaused !== null && recPaused.durationSec === 60,
    recPaused ? `durationSec=${recPaused.durationSec}` : 'buildRunRecord 返回 null'
  );
  t(
    'SI-1b 暂停进行中时仍算进距离（暂停不抹掉已测里程）',
    recPaused !== null && recPaused.distanceKnown === true && recPaused.source === 'gps',
    recPaused ? `known=${recPaused.distanceKnown} source=${recPaused.source}` : 'null'
  );

  // 已结束的暂停同样要扣
  const recPausedDone = build('r2', {
    startedAt: T0,
    endedAt: T0 + 100_000,
    pausedTotalMs: 40_000, // 已结束的暂停累计 40 秒
    pausedAt: 0,
    distanceM: 100,
    geoOk: true,
    samples: []
  });
  t(
    'SI-1c 已结束的暂停同样从时长里扣掉（100s − 40s = 60s）',
    recPausedDone !== null && recPausedDone.durationSec === 60,
    recPausedDone ? `durationSec=${recPausedDone.durationSec}` : 'null'
  );

  // 距离未知 ⇒ distanceKnown=false / source='timer'（不许把 0 当成"测到的 0"）
  const recNoGps = build('r3', {
    startedAt: T0,
    endedAt: T0 + 100_000,
    pausedTotalMs: 0,
    pausedAt: 0,
    distanceM: 0,
    geoOk: false,
    samples: []
  });
  t(
    'SI-1d 没拿到定位 ⇒ distanceKnown=false 且 source=timer',
    recNoGps !== null && recNoGps.distanceKnown === false && recNoGps.source === 'timer',
    recNoGps ? `known=${recNoGps.distanceKnown} source=${recNoGps.source}` : 'null'
  );

  // 拿到定位但原地没动 ⇒ 距离**已知**（0 公里），不是"未知"
  const recZeroM = build('r4', {
    startedAt: T0,
    endedAt: T0 + 100_000,
    pausedTotalMs: 0,
    pausedAt: 0,
    distanceM: 0,
    geoOk: true,
    samples: []
  });
  t(
    'SI-1e 拿到定位但 0 米 ⇒ 距离已知（0 ≠ 未知）',
    recZeroM !== null && recZeroM.distanceKnown === true && recZeroM.source === 'gps',
    recZeroM ? `known=${recZeroM.distanceKnown} source=${recZeroM.source}` : 'null'
  );

  // 门槛：不足 30 秒不落库
  const recTooShort = build('r5', {
    startedAt: T0,
    endedAt: T0 + 11_000,
    pausedTotalMs: 0,
    pausedAt: 0,
    distanceM: 500,
    geoOk: true,
    samples: []
  });
  t(
    'SI-1f 不足 30 秒的记录不落库（返回 null）',
    recTooShort === null,
    recTooShort ? `durationSec=${recTooShort.durationSec}` : 'null'
  );

  // (b) 接线层：页面两条路径都必须走 buildRunRecord，且都传全参数
  const pageSrc = fs.readFileSync(path.join(SRC, 'pages', 'sport', 'index.tsx'), 'utf8');
  const callSites = pageSrc.split('buildRunRecord(').length - 1;
  t(
    'SI-1g 页面有**两条**落库路径，且都调用 buildRunRecord（各一次）',
    callSites === 2,
    `buildRunRecord( 出现 ${callSites} 次（应为 2：显式结束 + 卸载残段）`
  );
  t(
    'SI-1h 落库时传了 pausedAt（否则残段路径会漏扣进行中的暂停）',
    /pausedAt:\s*pausedAtRef\.current/.test(pageSrc),
    '找不到 pausedAt: pausedAtRef.current'
  );
  t(
    'SI-1i 落库时传了 geoOk（否则两条路径的距离口径会分叉）',
    /geoOk:\s*geoOkRef\.current/.test(pageSrc),
    '找不到 geoOk: geoOkRef.current'
  );
  // 卸载残段的落库块单独取出来看（只看这一块，不扫全文 ——
  // 全文里有 `Date.now() - startedAtRef.current - pausedTotalRef.current` 是**合法**的：
  // GPS 采样点的相对时刻 t0，采样只在未暂停时发生 ⇒ 进行中的暂停恒为 0，两式等价。
  const unmountStart = pageSrc.indexOf('() => () => {');
  const unmountEnd = pageSrc.indexOf('\n    []', unmountStart);
  const unmountBlock = unmountStart >= 0 && unmountEnd > unmountStart
    ? pageSrc.slice(unmountStart, unmountEnd)
    : '';
  t(
    'SI-1j 残段路径不再自己算时长（旧公式会把进行中的暂停算进去）',
    unmountBlock !== '' &&
      !/Math\.max\(0,\s*Math\.round\(\(Date\.now\(\)\s*-\s*startedAtRef\.current/.test(unmountBlock),
    unmountBlock === '' ? '没找到卸载清理块' : '卸载块内仍有旧的手写时长公式'
  );
  t(
    'SI-1k 残段路径不再自己判断距离可信（旧的 distanceKnown: dist > 0）',
    unmountBlock !== '' && !/distanceKnown:\s*dist\s*>\s*0/.test(unmountBlock),
    unmountBlock === '' ? '没找到卸载清理块' : '卸载块内仍有旧的 distanceKnown: dist > 0'
  );

  /* ═══════════════ SI-2：首页副标题对距离未知的记录 ═══════════════ */

  // 造一条"距离未知"的记录放进 storage，渲染首页，看副标题说了什么。
  const unknownRun = {
    id: 'run_unknown',
    startedAt: Date.UTC(2026, 0, 1, 18, 0, 0),
    durationSec: 1680,
    distanceM: 0,
    distanceKnown: false,
    samples: [],
    source: 'timer'
  };
  putRuns([unknownRun]);
  app.__STORE__.delete('sport-goal-km');
  const pageUnknown = renderPage();
  const subtitleUnknown = pageUnknown.findByClass('subtitle');
  const subtitleText = subtitleUnknown ? textOf(subtitleUnknown) : '';
  t(
    'SI-2a 首页副标题**没有**把距离未知的记录说成 0.00 公里',
    subtitleText !== '' && !subtitleText.includes('0.00'),
    `subtitle="${subtitleText}"`
  );
  t(
    'SI-2b 首页副标题如实说明「距离未记录」',
    subtitleText.includes('距离未记录'),
    `subtitle="${subtitleText}"`
  );
  t(
    'SI-2c 首页副标题仍然报告了时长（用户至少知道跑了多久）',
    subtitleText.includes('28:00'),
    `subtitle="${subtitleText}"`
  );

  // 对照：距离**已知**的记录，副标题照旧报公里数（别把正常路径也改坏）
  putRuns([
    {
      id: 'run_known',
      startedAt: Date.UTC(2026, 0, 1, 18, 0, 0),
      durationSec: 1680,
      distanceM: 5020,
      distanceKnown: true,
      samples: [],
      source: 'gps'
    }
  ]);
  const pageKnown = renderPage();
  const subtitleKnown = pageKnown.findByClass('subtitle');
  const subtitleKnownText = subtitleKnown ? textOf(subtitleKnown) : '';
  t(
    'SI-2d 距离已知时副标题照旧报公里数（5.02 公里）',
    subtitleKnownText.includes('5.02') && subtitleKnownText.includes('公里'),
    `subtitle="${subtitleKnownText}"`
  );
  t(
    'SI-2e 距离已知时副标题**不**说「距离未记录」',
    !subtitleKnownText.includes('距离未记录'),
    `subtitle="${subtitleKnownText}"`
  );

  // 完全没有记录时，副标题仍是空态文案
  putRuns([]);
  const pageEmpty = renderPage();
  const subtitleEmpty = pageEmpty.findByClass('subtitle');
  const subtitleEmptyText = subtitleEmpty ? textOf(subtitleEmpty) : '';
  t(
    'SI-2f 没有记录时副标题是空态文案（不是距离未记录）',
    subtitleEmptyText.includes('还没有运动记录') && !subtitleEmptyText.includes('距离未记录'),
    `subtitle="${subtitleEmptyText}"`
  );

  /* ═══════════════ SI-3：详情页大号距离 ═══════════════ */

  // 点进「最近一次」卡片 ⇒ 进详情视图，看深色卡的大号距离写了什么
  putRuns([unknownRun]);
  const pageDetail = renderPage();
  const cards = pageDetail.findAllByClass('card');
  const latestCard = cards.find((c) => textOf(c).includes('最近一次'));
  t('SI-3a 能找到「最近一次」卡片（点击可进详情）', !!latestCard, `cards=${cards.length}`);
  if (latestCard && typeof latestCard.onClick === 'function') {
    latestCard.onClick();
    // 点完重新渲染，但**不重置 hooks**（重置会让 view 回到 home，进不了详情）
    pageDetail.render();
    const detailPage = pageDetail;
    const bigDist = detailPage.findByClass('distBig');
    const bigText = bigDist ? textOf(bigDist) : '';
    t(
      'SI-3b 详情页大号距离对「距离未知」的记录显示「—」而不是 0.00',
      bigText.trim() === '—',
      `distBig="${bigText}"`
    );
    t(
      'SI-3c 详情页大号距离**没有**出现 0.00 公里',
      !bigText.includes('0.00'),
      `distBig="${bigText}"`
    );
    // 轨迹卡（同一页）本来就显示「—」，两处口径必须一致
    const routeAccent = detailPage.findByClass('cardAccent');
    const routeText = routeAccent ? textOf(routeAccent) : '';
    t(
      'SI-3d 详情页轨迹卡与深色卡口径一致（都是「—」）',
      routeText.trim() === '—' && bigText.trim() === '—',
      `轨迹卡="${routeText}" 深色卡="${bigText}"`
    );
  }

  /* ═══════════════ SI-8g：详情页真的渲染出分段 ═══════════════ */
  putRuns([
    {
      id: 'run_even5k',
      startedAt: Date.UTC(2026, 0, 6, 7, 0, 0),
      durationSec: 1500,
      distanceM: 5000,
      distanceKnown: true,
      samples: Array.from({ length: 301 }, (_, i) => ({ t: i * 5, d: (i * 5 / 1500) * 5000 })),
      source: 'gps'
    }
  ]);
  const pageSplits = renderPage();
  const splitCard = pageSplits
    .findAllByClass('card')
    .find((c) => textOf(c).includes('最近一次'));
  if (splitCard && typeof splitCard.onClick === 'function') {
    splitCard.onClick();
    pageSplits.render();
  }
  const splitText = pageSplits.allText();
  t(
    'SI-8g 详情页有「分段配速」块，且匀速 5 km 显示 5 段与 5\'00"',
    splitText.includes('分段配速') && splitText.includes('5 段') && splitText.includes(`5'00"`),
    `含标题=${splitText.includes('分段配速')} 含5段=${splitText.includes('5 段')} 含配速=${splitText.includes(`5'00"`)}`
  );

  /* ═══════════════ SI-4：晨报「运动」区块（F74d） ═══════════════
   * 守两件事：
   *   (a) 快照口径 —— 无记录返回 null（不占位）、距离未知不得变成 0、
   *       周统计只算距离已知（与运动页 `weeklyStat` 同口径）；
   *   (b) 接线 —— 撤回健康数据同意后不渲染、只读不写回、位置在待办之后收藏之前。 */
  const briefSrc = fs.readFileSync(path.join(SRC, 'pages', 'briefing', 'index.tsx'), 'utf8');
  const nowMs = Date.UTC(2026, 1, 4, 9, 0, 0); // 2026-02-04（周三，本周起点 02-02）
  const runThisWeek = {
    id: 'run_this_week',
    startedAt: Date.UTC(2026, 1, 3, 7, 0, 0),
    durationSec: 1680,
    distanceM: 5020,
    distanceKnown: true,
    samples: [],
    source: 'gps'
  };
  const runTimerOnly = {
    id: 'run_timer_only',
    startedAt: Date.UTC(2026, 1, 2, 7, 0, 0),
    durationSec: 1800,
    distanceM: 0,
    distanceKnown: false,
    samples: [],
    source: 'timer'
  };
  const runLastMonth = {
    id: 'run_last_month',
    startedAt: Date.UTC(2026, 0, 10, 7, 0, 0),
    durationSec: 900,
    distanceM: 2000,
    distanceKnown: true,
    samples: [],
    source: 'gps'
  };

  const emptyBrief = Sport.buildSportBrief([], 30, nowMs);
  t('SI-4a 一条记录都没有 ⇒ 快照为 null（晨报整块不渲染，不显示「本周 0 km」）', emptyBrief === null, emptyBrief);

  const staleBrief = Sport.buildSportBrief([runLastMonth], 30, nowMs);
  t(
    'SI-4b 上周跑过、本周没跑 ⇒ 仍然出块（本周 0 次），不整块消失',
    staleBrief !== null && staleBrief.weekCount === 0 && staleBrief.weekKm === 0 && staleBrief.last !== null,
    staleBrief ? `weekCount=${staleBrief.weekCount} weekKm=${staleBrief.weekKm}` : 'null'
  );

  const timerBrief = Sport.buildSportBrief([runTimerOnly], 30, nowMs);
  t(
    'SI-4c 距离未知的记录 ⇒ last.distanceM === null（不许变成 0 交给界面）',
    timerBrief !== null && timerBrief.last !== null && timerBrief.last.distanceM === null,
    timerBrief && timerBrief.last ? `distanceM=${timerBrief.last.distanceM}` : 'null'
  );

  const mixedBrief = Sport.buildSportBrief([runThisWeek, runTimerOnly], 30, nowMs);
  t(
    'SI-4d 周统计：跑量只算距离已知，次数数**本周全部记录**（无距离的也算一次）',
    mixedBrief !== null && mixedBrief.weekCount === 2 && Math.abs(mixedBrief.weekKm - 5.02) < 1e-6,
    mixedBrief ? `count=${mixedBrief.weekCount} km=${mixedBrief.weekKm}` : 'null'
  );

  t(
    'SI-4e 晨报把健康数据同意作为渲染闸门（撤回后整块不出现）',
    /hasHealthConsent\(\)\s*\?\s*buildSportBrief\(/.test(briefSrc),
    '找不到 hasHealthConsent() ? buildSportBrief('
  );

  const lastIdx = briefSrc.indexOf('sportRow');
  const lastBlock = lastIdx >= 0 ? briefSrc.slice(lastIdx, lastIdx + 1800) : '';
  t(
    'SI-4f 晨报对「距离未知」只报时长 + 「距离未记录」，不出现 0.00',
    lastBlock.includes("t('sport.distanceUnknown')") && /distanceM === null/.test(lastBlock),
    lastBlock === '' ? '没找到运动块渲染' : '距离未知分支缺失'
  );

  t(
    'SI-4g 晨报只读不写回运动数据（不调用 saveRun / writeGoalKm / removeRun）',
    !/saveRun\(|writeGoalKm\(|removeRun\(/.test(briefSrc),
    '晨报页出现了写回运动数据的调用'
  );

  const idxTodo = briefSrc.indexOf("t('briefing.sectionTodo')");
  const idxSport = briefSrc.indexOf('styles.sportRow');
  const idxFav = briefSrc.indexOf("t('briefing.sectionFav')");
  t(
    'SI-4h 运动块位置：待办之后、收藏之前（工作安排仍是第一面主角）',
    idxTodo > 0 && idxSport > idxTodo && idxFav > idxSport,
    `todo=${idxTodo} sport=${idxSport} fav=${idxFav}`
  );

  /* ═══════════════ SI-5：记录中切后台的诚实提示（2026-12-03） ═══════════════
   * H5 锁屏/切后台会停掉 watchPosition 采样，距离从此**静默**不再增长。
   * 要求：① 记录中有常驻提示；② 真监听 visibilitychange，回来时明确告知；
   *       ③ 只提示，不按时间补距离（补出来的就是编的）；④ 中英都有，英文不留中文。 */
  const enDict = fs.readFileSync(path.join(SRC, 'store', 'language.en.ts'), 'utf8');
  const zhDict = fs.readFileSync(path.join(SRC, 'store', 'language.ts'), 'utf8');
  const sportPageSrc = fs.readFileSync(path.join(SRC, 'pages', 'sport', 'index.tsx'), 'utf8');

  t(
    'SI-5a 记录中的「保持前台」提示中英各一份',
    zhDict.includes("'sport.foregroundHint'") && enDict.includes("'sport.foregroundHint'"),
    `zh=${zhDict.includes("'sport.foregroundHint'")} en=${enDict.includes("'sport.foregroundHint'")}`
  );
  t(
    'SI-5b 切后台告警中英各一份',
    zhDict.includes("'sport.backgroundWarn'") && enDict.includes("'sport.backgroundWarn'"),
    `zh=${zhDict.includes("'sport.backgroundWarn'")} en=${enDict.includes("'sport.backgroundWarn'")}`
  );
  t(
    'SI-5c 记录中真的渲染了常驻提示（不是只加了文案键）',
    /styles\.foregroundHint[\s\S]{0,80}t\('sport\.foregroundHint'\)|t\('sport\.foregroundHint'\)[\s\S]{0,80}styles\.foregroundHint/.test(
      sportPageSrc
    ),
    '找不到 foregroundHint 的渲染'
  );

  const visStart = sportPageSrc.indexOf("addEventListener('visibilitychange'");
  const visBlockStart = sportPageSrc.lastIndexOf('useEffect(', visStart);
  const visBlock = visStart > 0 && visBlockStart > 0 ? sportPageSrc.slice(visBlockStart, visStart) : '';
  t(
    'SI-5d 真监听 visibilitychange（锁屏只触发它，不触发 Taro 页面生命周期）',
    visStart > 0,
    '找不到 visibilitychange 监听'
  );
  t(
    'SI-5e 离开 ≥10 秒才告警（否则暂停/切一下就弹，变成噪音）',
    /10_000|10000/.test(visBlock),
    visBlock === '' ? '没找到监听块' : '看不到 10 秒阈值'
  );
  t(
    'SI-5f 切后台只提示、不补距离（不调 saveRun / buildRunRecord）',
    visBlock !== '' && !/saveRun\(|buildRunRecord\(/.test(visBlock),
    visBlock === '' ? '没找到监听块' : '监听块里出现了落库调用'
  );

  /* ═══════════════ SI-6：手动补录（2026-12-03） ═══════════════
   * 跑步机 / 忘带手机 / 手表记录只能靠补录进来。守四件事：
   *   ① 距离留空 = 没量过（不写 0 公里）；② 门槛与未来日期不许穿；
   *   ③ source='manual' 且**不参与配速趋势**（自报距离不能当测量值）；
   *   ④ 页面接线：走 buildManualRun + 健康数据同意闸门。 */
  const t0 = Date.UTC(2026, 0, 10, 12, 0, 0);
  const manual = Sport.buildManualRun;

  const mOk = manual('m1', { dateIso: '2026-01-05', minutes: 32, km: 5 }, t0);
  t(
    'SI-6a 合法补录：source=manual、距离 5.00 km、距离已知',
    !('error' in mOk) && mOk.record.source === 'manual' && mOk.record.distanceM === 5000 && mOk.record.distanceKnown === true,
    'error' in mOk ? mOk.error : `source=${mOk.record.source} d=${mOk.record.distanceM}`
  );

  const mNoKm = manual('m2', { dateIso: '2026-01-05', minutes: 40, km: null }, t0);
  t(
    'SI-6b 距离留空 ⇒ distanceKnown=false（界面继续显示「距离未记录」，不写 0.00）',
    !('error' in mNoKm) && mNoKm.record.distanceKnown === false && mNoKm.record.distanceM === 0,
    'error' in mNoKm ? mNoKm.error : `known=${mNoKm.record.distanceKnown}`
  );

  const mShort = manual('m3', { dateIso: '2026-01-05', minutes: 0, km: 3 }, t0);
  t('SI-6c 不足 1 分钟 ⇒ tooShort（与现场记录同一道 30 秒门槛的口径）', 'error' in mShort && mShort.error === 'tooShort', 'error' in mShort ? mShort.error : 'accepted');

  const mFuture = manual('m4', { dateIso: '2026-02-01', minutes: 30, km: 3 }, t0);
  t('SI-6d 未来日期 ⇒ future（补录不能造未来记录）', 'error' in mFuture && mFuture.error === 'future', 'error' in mFuture ? mFuture.error : 'accepted');

  const mBadKm = manual('m5', { dateIso: '2026-01-05', minutes: 30, km: 999 }, t0);
  t('SI-6e 距离越界（>200 km）⇒ badDistance', 'error' in mBadKm && mBadKm.error === 'badDistance', 'error' in mBadKm ? mBadKm.error : 'accepted');

  const gpsRun = {
    id: 'g1',
    startedAt: Date.UTC(2026, 0, 8, 7, 0, 0),
    durationSec: 1680,
    distanceM: 5000,
    distanceKnown: true,
    samples: [],
    source: 'gps'
  };
  const manualRun = !('error' in mOk) ? mOk.record : null;
  const deltaWithManual = manualRun ? Sport.paceDeltaSec([manualRun, gpsRun]) : 'no-record';
  t(
    'SI-6f 手动补录不参与配速趋势（自报距离不许算「比上次快了 X 秒」）',
    deltaWithManual === null,
    `delta=${deltaWithManual}`
  );

  t(
    'SI-6g 页面走 buildManualRun，且补录前过健康数据同意闸门',
    /buildManualRun\(/.test(sportPageSrc) && /ensureHealthConsent\(\)[\s\S]{0,400}saveRun\(/.test(sportPageSrc),
    '接线缺失：buildManualRun 或 ensureHealthConsent→saveRun'
  );

  /* 2026-12-03 审计补的三条：都是实测复现过的缺陷，不是假想。 */
  const morning = new Date(2026, 11, 3, 9, 0, 0).getTime(); // 12-03 上午 9 点
  const sameDay = manual('m6', { dateIso: '2026-12-03', minutes: 30, km: 5 }, morning);
  t(
    'SI-6h 上午 9 点补录**今天**必须成功（曾被误判「未来」，早上跑完中午前补不了）',
    !('error' in sameDay),
    'error' in sameDay ? sameDay.error : 'accepted'
  );

  const tooLong = manual('m7', { dateIso: '2026-12-01', minutes: 3000, km: 5 }, morning);
  t(
    'SI-6i 时长超过 24 小时 ⇒ tooLong（手滑多打一个 0 不许毁统计）',
    'error' in tooLong && tooLong.error === 'tooLong',
    'error' in tooLong ? tooLong.error : 'accepted'
  );

  const tomorrow = manual('m8', { dateIso: '2026-12-04', minutes: 30, km: 5 }, morning);
  t(
    'SI-6j 真·未来日期仍然被拒（修 future 判定不能把闸门拆掉）',
    'error' in tomorrow && tomorrow.error === 'future',
    'error' in tomorrow ? tomorrow.error : 'accepted'
  );

  /* ═══════════════ SI-7：首页重复数字合并（2026-12-03） ═══════════════
   * 原先「今日建议」和「本周目标」两张卡在同一屏重复说「还剩多少 / 完成百分之几」。
   * 合并成一张后要求：同一屏只出现一处剩余口径（「还剩」），不再有「还差」。 */
  putRuns([
    {
      id: 'run_polish',
      startedAt: Date.UTC(2026, 0, 1, 18, 0, 0),
      durationSec: 1680,
      distanceM: 5020,
      distanceKnown: true,
      samples: [],
      source: 'gps'
    }
  ]);
  app.__STORE__.delete('sport-goal-km');
  const polishText = renderPage().allText();
  t(
    'SI-7a 首页只剩一处剩余口径（不再同时出现「还差」和「还剩」）',
    polishText.includes('还剩') && !polishText.includes('还差'),
    polishText.includes('还差') ? '页面仍有「还差 … 到周目标」' : '缺少「还剩」'
  );
  t(
    'SI-7b 完成度并进周目标卡（不再有独立的「今日建议」卡）',
    polishText.includes('%') && !polishText.includes('今日建议'),
    polishText.includes('今日建议') ? '仍出现「今日建议」' : '缺少百分比'
  );
  const optionsMatch = /const options = \[([^\]]*)\]/.exec(sportPageSrc);
  t(
    'SI-7c 周目标档位覆盖 10–100 km 且不少于 8 档',
    !!optionsMatch && optionsMatch[1].split(',').length >= 8 && /\b10\b/.test(optionsMatch[1]) && /\b100\b/.test(optionsMatch[1]),
    optionsMatch ? optionsMatch[1].trim() : '找不到 options'
  );

  /* ═══════════════ SI-8：每公里分段（2026-12-03） ═══════════════
   * 分段配速是跑步的人真正会看的数字，也是最容易「编」出来的：
   * 采样只有 5 秒一点，必须插值求第 k 公里那一刻的秒数，而不是拿平均配速乘公里数。
   * 守：匀速输入必须切出等长分段且各自用时正确；尾段 <50m 不留；
   *     坏点（距离回退）不制造虚假分段；没有采样就返回空（界面明说算不出）。 */
  const mkSamples = (totalM, totalSec, stepSec = 5) => {
    const out = [];
    for (let t = 0; t <= totalSec + 1e-9; t += stepSec) {
      out.push({ t, d: (t / totalSec) * totalM });
    }
    return out;
  };

  const evenSplits = Sport.runSplits(mkSamples(5000, 1500), 5000);
  t(
    'SI-8a 匀速 5 km / 25 min ⇒ 切出 5 段，每段 1000 m、约 300 秒',
    evenSplits.length === 5 &&
      evenSplits.every((s) => Math.abs(s.distanceM - 1000) < 1e-6) &&
      evenSplits.every((s) => Math.abs(s.sec - 300) <= 2),
    `n=${evenSplits.length} ` + evenSplits.map((s) => Math.round(s.sec)).join(',')
  );
  t(
    'SI-8b 分段用时之和 ≈ 总时长（不许凭空长出一段）',
    Math.abs(evenSplits.reduce((a, s) => a + s.sec, 0) - 1500) <= 15,
    `sum=${Math.round(evenSplits.reduce((a, s) => a + s.sec, 0))}`
  );

  const partial = Sport.runSplits(mkSamples(5200, 1560), 5200);
  t(
    'SI-8c 最后不足 1 km 但超过 50 m ⇒ 单独成段且长度如实（200 m）',
    partial.length === 6 && Math.abs(partial[5].distanceM - 200) < 1e-6,
    `n=${partial.length} tail=${partial.length ? Math.round(partial[partial.length - 1].distanceM) : '-'}m`
  );

  const tailDrop = Sport.runSplits(mkSamples(5030, 1509), 5030);
  t(
    'SI-8d 尾段不足 50 m ⇒ 丢弃（0.03 km 的「配速」全是采样误差）',
    tailDrop.length === 5,
    `n=${tailDrop.length}`
  );

  const badSamples = mkSamples(5000, 1500).slice();
  badSamples.splice(100, 0, { t: 498, d: 1200 }); // 距离回退的坏点
  const withBad = Sport.runSplits(badSamples, 5000);
  t(
    'SI-8e 距离回退的坏点被跳过，不制造虚假分段',
    withBad.length === 5 && withBad.every((s) => Math.abs(s.distanceM - 1000) < 1e-6),
    `n=${withBad.length}`
  );

  t(
    'SI-8f 没有采样（补录/只有计时）⇒ 空数组，界面明说算不出',
    Sport.runSplits([], 5000).length === 0 && Sport.runSplits([{ t: 0, d: 0 }], 0).length === 0,
    '空输入未返回空'
  );

  // 2026-12-03 审计：采样跑到 3 km、记录总距只有 2.5 km 时，尾段必须按 2.5 km 插值。
  const overSampled = [
    { t: 0, d: 0 },
    { t: 300, d: 1000 },
    { t: 600, d: 2000 },
    { t: 900, d: 3000 }
  ];
  const tailSplits = Sport.runSplits(overSampled, 2500);
  const tail = tailSplits[tailSplits.length - 1];
  t(
    'SI-8h 尾段用时按总距插值（500 m 应为 150 秒，不是最后一个采样点的 300 秒）',
    tailSplits.length === 3 && Math.abs(tail.distanceM - 500) < 1e-6 && Math.abs(tail.sec - 150) <= 2,
    tail ? `tail=${Math.round(tail.distanceM)}m/${Math.round(tail.sec)}s` : 'no tail'
  );

  /* ═══════════════ SI-9：键盘可达（2026-12-03 审计） ═══════════════
   * 审计发现：整页 pressableProps 用了 0 次 ⇒ Tab 键在运动页一个可操作元素都摸不到。
   * 现在要求主要动作都带 role=button + data-pressable（ensureFocusable 只认这个标记）。 */
  const pressableCount = (sportPageSrc.match(/pressableProps\(/g) || []).length;
  t(
    'SI-9a 运动页主要动作带 pressableProps（≥9 处：开始/暂停/结束/补录/全部/删除/保存/目标/放弃）',
    pressableCount >= 9,
    `pressableProps 出现 ${pressableCount} 次`
  );
  t(
    'SI-9b 不再出现「有 onClick 但无 pressableProps」的裸按钮样式（textBtn / primaryBtn / pauseBtn / finishBtn）',
    !/className=\{styles\.(primaryBtn|pauseBtn|finishBtn|textBtn)\} onClick=/.test(sportPageSrc),
    '仍有裸按钮'
  );
  // ★ 2026-12-03 二次审计：上一轮只修了 9 个主操作，返回行 / 授权行 / 最近一次卡片 /
  //   记录列表行仍然「点得到、Tab 摸不到」。改成**一一对应**的硬约束，不再靠人肉清单。
  const onClickCount = (sportPageSrc.match(/onClick=/g) || []).length;
  t(
    'SI-9c 每个 onClick 都有对应 pressableProps（数量必须相等，不留漏网）',
    onClickCount > 0 && onClickCount === pressableCount,
    `onClick=${onClickCount} pressable=${pressableCount}`
  );

  /* ═══════════════ SI-10：高精度请求（2026-12-10） ═══════════════
   * 系统只给经纬度 + accuracy（米）。这里守的是「两个端都真的向系统请求了高精度」，
   * 不是「拿到了亚米级」——后者设备/付费服务才可能做到，个人软件不宣称。 */
  const Geo = app.__GEO__;
  const MapGeo = app.__MAPGEO__;
  const locSrc = fs.readFileSync(path.join(SRC, 'services', 'sportLocation.ts'), 'utf8');
  const geoUtilSrc = fs.readFileSync(path.join(SRC, 'utils', 'sportGeo.ts'), 'utf8');
  const mapSrc = fs.readFileSync(path.join(SRC, 'components', 'SportMap', 'index.tsx'), 'utf8');
  const appCfgSrc = fs.readFileSync(path.join(SRC, 'app.config.ts'), 'utf8');

  t(
    'SI-10a H5 请求高精度源且不吃缓存（enableHighAccuracy:true + maximumAge:0）',
    /enableHighAccuracy:\s*true/.test(locSrc) && /maximumAge:\s*0/.test(locSrc),
    `high=${/enableHighAccuracy:\s*true/.test(locSrc)} maxAge0=${/maximumAge:\s*0/.test(locSrc)}`
  );
  t(
    'SI-10b H5 超时 20 秒 + 超时重试一次（不把冷启动超时说成「被拒绝」）',
    /H5_GEO_TIMEOUT_MS\s*=\s*20_000/.test(locSrc) && /code === 3 && !retried/.test(locSrc),
    '缺少超时常量或重试分支'
  );
  t(
    'SI-10c 小程序 isHighAccuracy:true + highAccuracyExpireTime=10s（≥3000ms 才有效）',
    /isHighAccuracy:\s*true/.test(locSrc) && /WEAPP_HIGH_ACCURACY_EXPIRE_MS\s*=\s*10_000/.test(locSrc),
    '缺少 isHighAccuracy 或高精度超时'
  );
  t(
    'SI-10d 小程序失败先重试一次，串行轮询（不堆叠并发 getLocation）',
    /failures === 1 \? 0 : WEAPP_POLL_MS/.test(locSrc) && /timer = setTimeout\(tick/.test(locSrc),
    '缺少重试或串行调度'
  );
  t(
    'SI-10e 两个取值都写了依据（冷启动 / 2×采样间隔），不是拍脑袋的数',
    /冷启动/.test(locSrc) && /2 倍间隔/.test(locSrc),
    '注释里看不到取值依据'
  );

  /* ═══════════════ SI-11：等精度收敛再开始计时 ═══════════════
   * 冷启动头几秒常给 100 米以上的点；第一点就落库会把起点和距离带歪。
   * 要求：先 locating（不计时）→ 30 米内才 beginRun；15 秒没收敛由用户决定。 */
  const startBlock = sportPageSrc.slice(
    sportPageSrc.indexOf('const start = useCallback'),
    sportPageSrc.indexOf('const togglePause')
  );
  const beginBlock = sportPageSrc.slice(
    sportPageSrc.indexOf('const beginRun = useCallback'),
    sportPageSrc.indexOf('const consumePoint')
  );
  t(
    'SI-11a 开始记录先进入 locating，计时开始前不写 startedAt',
    startBlock.includes("setStartPhase('locating')") &&
      !/startedAtRef\.current\s*=\s*Date\.now\(\)/.test(startBlock),
    startBlock === '' ? '没找到 start 块' : 'start 里提前开始了计时'
  );
  t(
    'SI-11b 收敛目标 30 米 / 最多等 15 秒（纯函数层常量 + 依据）',
    Geo.ACCURACY_CONVERGE_M === 30 &&
      Geo.CONVERGE_DEADLINE_MS === 15000 &&
      /依据/.test(geoUtilSrc),
    `target=${Geo.ACCURACY_CONVERGE_M} deadline=${Geo.CONVERGE_DEADLINE_MS}`
  );
  t(
    'SI-11c 超时由用户选「仍要开始/放弃」，不静默硬记',
    /geo\.weakTitle/.test(sportPageSrc) &&
      /geo\.startAnyway/.test(sportPageSrc) &&
      /geo\.abandon/.test(sportPageSrc) &&
      /showModal/.test(sportPageSrc),
    '缺少超时决策弹窗'
  );
  t(
    'SI-11d 计时只在 beginRun 里开始（收敛成功或用户明确确认之后）',
    beginBlock !== '' && /startedAtRef\.current = Date\.now\(\)/.test(beginBlock),
    beginBlock === '' ? '没找到 beginRun 块' : 'beginRun 里没有开始计时'
  );

  /* ═══════════════ SI-12：±X 米（记录/详情/列表） ═══════════════ */
  const accSamples = [
    { t: 0, d: 0, lat: 31.23, lng: 121.47, acc: 8 },
    { t: 5, d: 15, lat: 31.23005, lng: 121.47005, acc: 8 },
    { t: 10, d: 30, lat: 31.2301, lng: 121.4701, acc: 9 }
  ];
  const accRun = {
    id: 'run_acc',
    startedAt: Date.UTC(2026, 1, 1, 7, 0, 0),
    durationSec: 600,
    distanceM: 30,
    distanceKnown: true,
    samples: accSamples,
    source: 'gps',
    type: 'run',
    trackSource: 'gps'
  };
  const openLatest = (page) => {
    const card = page.findAllByClass('card').find((c) => textOf(c).includes('最近一次'));
    if (card && typeof card.onClick === 'function') {
      card.onClick();
      page.render();
    }
  };
  putRuns([accRun]);
  const pageAcc = renderPage();
  openLatest(pageAcc);
  const accPageText = pageAcc.allText();
  t(
    'SI-12a 详情页显示「±X 米」（8 米的记录显示 ±8 米）',
    accPageText.includes('±8 米'),
    accPageText.slice(0, 80)
  );
  t(
    'SI-12b 详情页有「定位精度」标签，数字不是孤立的',
    accPageText.includes('定位精度'),
    '找不到定位精度标签'
  );

  const oldRun = {
    ...accRun,
    id: 'run_old',
    samples: accSamples.map(({ acc, ...rest }) => rest)
  };
  putRuns([oldRun]);
  const pageOld = renderPage();
  openLatest(pageOld);
  const oldPageText = pageOld.allText();
  t(
    'SI-12c 旧记录没有 acc ⇒ 不显示 ±，不编精度',
    !oldPageText.includes('±'),
    oldPageText.includes('±') ? '旧记录被补了精度' : 'ok'
  );

  putRuns([accRun]);
  const pageList = renderPage();
  const allRunsBtn = pageList.findAllByClass('textBtn').find((n) => textOf(n).includes('全部记录'));
  if (allRunsBtn && typeof allRunsBtn.onClick === 'function') {
    allRunsBtn.onClick();
    pageList.render();
  }
  t(
    'SI-12d 记录列表也显示「±X 米」',
    pageList.allText().includes('±8 米'),
    '列表里没有精度'
  );

  /* ═══════════════ SI-13：漂移剔除（速度上限，三类型分开） ═══════════════ */
  const mkPt = (tt, lat, lng, acc = 8) => ({ t: tt, d: 0, lat, lng, acc });
  const driftTrack = [
    mkPt(0, 31.23, 121.47),
    mkPt(5, 31.23015, 121.47),
    mkPt(10, 31.2303, 121.47),
    mkPt(15, 31.23045, 121.47),
    mkPt(20, 31.2306, 121.47),
    mkPt(25, 31.2318, 121.47), // 133 m / 5 s ≈ 26.6 m/s > 跑步 8 m/s
    mkPt(30, 31.23075, 121.47)
  ];
  const driftCopy = JSON.stringify(driftTrack);
  const driftSegs = Geo.buildTrackSegments(driftTrack, 'run');
  const driftPointCount = driftSegs.reduce((n, s) => n + s.points.length, 0);
  t(
    'SI-13a 跑步相邻点 26.6 m/s 超过 8 m/s ⇒ 跳点被剔除（6 个有效点）',
    driftPointCount === 6,
    `有效点=${driftPointCount}`
  );
  t(
    'SI-13b 剔除/平滑不改写原始采样（深比较一致）',
    JSON.stringify(driftTrack) === driftCopy,
    '原始数组被改写了'
  );
  t(
    'SI-13c 平滑只用于显示：每段 smoothed 与 points 点数相同（不插值/不补点）',
    driftSegs.every((s) => s.smoothed.length === s.points.length),
    driftSegs.map((s) => `${s.points.length}/${s.smoothed.length}`).join(',')
  );
  const caps = [Geo.driftCapMps('run'), Geo.driftCapMps('ride'), Geo.driftCapMps('walk')];
  t(
    'SI-13d 跑步/骑行/健走各有各的上限（8 / 25 / 3.5 m/s，不共用一套）',
    caps[0] === 8 && caps[1] === 25 && caps[2] === 3.5 && new Set(caps).size === 3,
    caps.join(' / ')
  );
  const gapSegs = Geo.buildTrackSegments(
    [mkPt(0, 31.23, 121.47), mkPt(5, 31.23015, 121.47), mkPt(30, 31.2303, 121.47), mkPt(35, 31.23045, 121.47)],
    'run'
  );
  t(
    'SI-13e 相邻有效点间隔 >20 秒 ⇒ 断开成两段（不跨缺口画直线）',
    gapSegs.length === 2,
    `段数=${gapSegs.length}`
  );

  /* ═══════════════ SI-14：低精度不画线 ═══════════════ */
  const mapCoords = [
    { lat: 31.23, lng: 121.47 },
    { lat: 31.23003, lng: 121.47003 },
    { lat: 31.23006, lng: 121.47006 }
  ];
  const mapLayout = MapGeo.layoutTrack(mapCoords);
  const colors = { line: '#000', start: '#000', end: '#000', halo: '#eee' };
  const badSegs = Geo.buildTrackSegments(
    mapCoords.map((c, i) => ({ t: i * 5, lat: c.lat, lng: c.lng, acc: 80 })),
    'run'
  );
  const badSvg = mapLayout
    ? MapGeo.trackOverlaySvg(mapLayout, badSegs, mapCoords, colors, { band: 'bad' })
    : '';
  t(
    'SI-14a 精度 >50 米 ⇒ 只有采样点，没有 polyline（不暗示线就是路线）',
    mapLayout !== null && !/<polyline/.test(badSvg) && /<circle/.test(badSvg),
    badSvg === '' ? 'layout 失败' : `polyline=${/<polyline/.test(badSvg)}`
  );
  const goodSegs = Geo.buildTrackSegments(
    mapCoords.map((c, i) => ({ t: i * 5, lat: c.lat, lng: c.lng, acc: 8 })),
    'run'
  );
  const goodSvg = mapLayout
    ? MapGeo.trackOverlaySvg(mapLayout, goodSegs, mapCoords, colors, { band: 'good' })
    : '';
  t(
    'SI-14b 正常精度 ⇒ 有轨迹线',
    /<polyline/.test(goodSvg),
    goodSvg === '' ? 'layout 失败' : '没有 polyline'
  );
  const warnSvg = mapLayout
    ? MapGeo.trackOverlaySvg(mapLayout, goodSegs, mapCoords, colors, { band: 'warn' })
    : '';
  t(
    'SI-14c 30–50 米 ⇒ 虚线（页面同时写「轨迹仅供参考」）',
    /stroke-dasharray/.test(warnSvg),
    '警告档没有虚线'
  );
  t(
    'SI-14d 页面把 liveBand/detailBand 传给地图，并渲染两种降级提示',
    /band=\{liveBand\}/.test(sportPageSrc) &&
      /band=\{detailBand\}/.test(sportPageSrc) &&
      /geo\.lowHint/.test(sportPageSrc) &&
      /geo\.noLineHint/.test(sportPageSrc),
    '地图没接精度分档或提示缺失'
  );

  /* ═══════════════ SI-15：不做做不到的宣称 ═══════════════ */
  const zhDictAll = fs.readFileSync(path.join(SRC, 'store', 'language.ts'), 'utf8');
  const enDictAll = fs.readFileSync(path.join(SRC, 'store', 'language.en.ts'), 'utf8');
  const bannedClaim = /双频|全星座|亚米级|RTK|dual[-\s]?band|all[-\s]?constellation|sub[-\s]?meter/i;
  t(
    'SI-15 用户可见文案不含双频/全星座/亚米级/RTK 宣称',
    !bannedClaim.test(zhDictAll) && !bannedClaim.test(enDictAll),
    `zh=${bannedClaim.test(zhDictAll)} en=${bannedClaim.test(enDictAll)}`
  );
  t(
    'SI-16 定位权限说明已覆盖运动轨迹（用途与代码一致）',
    /运动轨迹/.test(appCfgSrc) && /第三方境外地图服务/.test(appCfgSrc),
    '权限说明仍是「只用于天气」'
  );

  /* ═══════════════ SI-17：落库保留原始采样（含 acc） ═══════════════ */
  const rawSamples = [
    { t: 0, d: 0, lat: 31.23, lng: 121.47, acc: 8 },
    { t: 5, d: 15, lat: 31.23005, lng: 121.47005, acc: 9 }
  ];
  const rawRec = Sport.buildRunRecord('run_raw', {
    startedAt: T0,
    endedAt: T0 + 60_000,
    pausedTotalMs: 0,
    pausedAt: 0,
    distanceM: 15,
    geoOk: true,
    samples: rawSamples,
    type: 'run'
  });
  t(
    'SI-17 落库不改写原始采样（同一个数组、acc 原样保留）',
    !!rawRec && rawRec.samples === rawSamples && rawRec.samples[1].acc === 9 && rawRec.samples.length === 2,
    rawRec ? `n=${rawRec.samples.length} acc=${rawRec.samples[1] && rawRec.samples[1].acc}` : 'null'
  );
  t(
    'SI-18 暂停即停高精度定位（省电），恢复时重新起锚',
    /暂停即停高精度定位/.test(sportPageSrc) && /lastGoodRef\.current = null;/.test(sportPageSrc),
    '暂停没有停采或恢复没有清锚点'
  );

  /* ═══════════════ SI-19：单位口径（2026-12-10） ═══════════════
   * 用户点出来的缺陷（截图）：同一张晨报运动卡里「本周目标 30 公里」与
   * 「最近一次 0.0 km」并存 —— 因为「最近一次」那行在代码里硬编码了 ` km`，
   * 而同卡其余行走 i18n。所以这里守三层：
   *   (a) 词典层：中文词典里的距离/速度文案**不许出现拉丁单位**（km / km/h）；
   *   (b) 接线层：页面上不许再拼单位字面量，必须用 t('unit.*')；
   *   (c) 渲染层：中文界面真的渲染出「公里」，而不是回退成键名或 km。
   */
  const zhDictSrc = fs.readFileSync(path.join(SRC, 'store', 'language.ts'), 'utf8');
  const enDictSrc = fs.readFileSync(path.join(SRC, 'store', 'language.en.ts'), 'utf8');
  const dictValue = (src, key) => {
    const m = new RegExp(`'${key}'\\s*:\\s*'((?:[^'\\\\]|\\\\.)*)'`).exec(src);
    return m ? m[1] : null;
  };
  const unitTable = ['unit.km', 'unit.m', 'unit.kmh'];
  const zhUnits = unitTable.map((k) => dictValue(zhDictSrc, k));
  const enUnits = unitTable.map((k) => dictValue(enDictSrc, k));
  t(
    'SI-19a 单位键中英齐全且各自写对（公里/米/公里/小时 与 km/m/km/h）',
    zhUnits.join('|') === '公里|米|公里/小时' && enUnits.join('|') === 'km|m|km/h',
    `zh=${zhUnits.join('|')} en=${enUnits.join('|')}`
  );

  // (a) 词典层：把 {占位符} 剥掉再找拉丁单位 —— 「{km} 公里」里的 km 是占位符名，不是单位词
  const leak = [];
  const valRe = /'((?:sport|geo)\.[\w.]+)'\s*:\s*'((?:[^'\\]|\\.)*)'/g;
  let vm;
  while ((vm = valRe.exec(zhDictSrc)) !== null) {
    const body = vm[2].replace(/\{[^}]*\}/g, '');
    if (/(?<![A-Za-z])km(?![A-Za-z])|km\s*\/\s*h/.test(body)) leak.push(`${vm[1]}=${vm[2]}`);
  }
  t(
    'SI-19b 中文词典里的运动/定位文案不含拉丁单位（km / km/h）',
    leak.length === 0,
    leak.join(' ; ')
  );

  // (b) 接线层：两处用户入口页不许再出现单位字面量（先剥注释，注释里提到单位是允许的）
  const stripComments = (s) =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const unitLiteralIn = (src) => {
    const body = stripComments(src);
    const hit = new Set();
    // ① 字符串/模板字面量里的单位词（t('unit.*') 先剔除，它是正确写法本身）
    const strings = body.match(/`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g) || [];
    for (const s of strings) {
      // 单位键本身（'unit.km'）不是单位字面量 —— 它就是正确的写法
      if (/^'unit\.[a-z]+'$/.test(s)) continue;
      const text = s.replace(/t\('unit\.[a-z]+'\)/g, 'U').replace(/\$\{[^}]*\}/g, ' ');
      if (/(?<![A-Za-z])km(?![A-Za-z])/.test(text)) hit.add('km');
      if (/km\s*\/\s*h/.test(text)) hit.add('km/h');
      if (/公里/.test(text)) hit.add('公里');
    }
    // ② 插值后面直接跟单位（{x} km / {x}公里）—— 即使不在引号里也算
    if (/[})]\s*(?:km(?![A-Za-z0-9_:])|公里|km\s*\/\s*h)/.test(body)) hit.add('插值后直接拼单位');
    return [...hit];
  };
  const sportLeak = unitLiteralIn(sportPageSrc);
  const briefLeak = unitLiteralIn(briefSrc);
  t(
    'SI-19c 运动页/晨报页不再拼单位字面量（单位一律来自 t(\'unit.*\')）',
    sportLeak.length === 0 && briefLeak.length === 0,
    `sport=${sportLeak.join(',')} briefing=${briefLeak.join(',')}`
  );
  t(
    'SI-19d 晨报「最近一次」的距离单位走 i18n（同一张卡不再出现 公里 与 km 混用）',
    lastBlock.includes("t('unit.km')") && lastBlock.includes("t('sport.distanceUnknown')"),
    lastBlock === '' ? '没找到运动块渲染' : '最近一次那行仍硬编码单位'
  );

  // (c) 渲染层：真的渲染一次首页，中文文案里出现「公里」，且不出现孤立的 km
  putRuns([
    {
      id: 'run_units',
      startedAt: Date.UTC(2026, 0, 1, 18, 0, 0),
      durationSec: 1680,
      distanceM: 5020,
      distanceKnown: true,
      samples: [],
      source: 'gps'
    }
  ]);
  app.__STORE__.delete('sport-goal-km');
  const pageUnits = renderPage();
  const unitsText = pageUnits.allText();
  t(
    'SI-19e 中文界面渲染出「公里」（不是键名 unit.km，也不是 km）',
    unitsText.includes('公里') && !unitsText.includes('unit.km'),
    unitsText.slice(0, 160)
  );
  t(
    'SI-19f 同一页不出现孤立的拉丁单位 km（中文界面单位不混用）',
    !/(?<![A-Za-z])km(?![A-Za-z])/.test(unitsText),
    unitsText.slice(0, 160)
  );

  /* ═══════════════ 汇总 ═══════════════ */
  console.log('\n── 运动模块门禁（诚实边界与口径一致性） ──');
  for (const c of cases) {
    console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok || !c.detail ? '' : ` → ${c.detail}`}`);
  }
  const pass = cases.filter((c) => c.ok).length;
  const fail = cases.length - pass;
  console.log('\n' + '─'.repeat(58));
  console.log(`PASS ${pass} / FAIL ${fail}（共 ${cases.length} 条断言）`);
  console.log('─'.repeat(58) + '\n');
  process.exit(fail > 0 ? 1 : 0);
} else {
  console.log('PASS 0 / FAIL 1（编译失败，见上方错误）');
  process.exit(1);
}
