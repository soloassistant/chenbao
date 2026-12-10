#!/usr/bin/env node
/**
 * probe-hotspot-decouple.mjs —— 「资讯流失败不得连坐热榜」的可复现造法（2026-12-10）
 *
 * 为什么要这个探针：热点页的热榜卡能不能出现，原先取决于资讯流成不成功 ——
 * 两者在 `src/services/cloud.ts` 的 weapp 分支被一个 Promise.all 绑死：
 *   · `hotspot` 失败 → 整体进 catch → hotspotBoardsCache 被置 null → **已取到的榜单跟着消失**；
 *   · `hotBoards` 失败 → 只有 console.warn → 页面上没有任何提示。
 * 真机上这是常态而不是边角：hotspot 要抓 43 个 RSS（本机实测 10.6s），比热榜（6.3s）慢，
 * 云函数默认 3s 超时下它几乎必挂 ⇒「热榜能不能看见」成了资讯流的副产品。
 *
 * 造法（不碰业务代码，只替换平台传输层）：
 *   把**真实的** src/services/cloud.ts 用 esbuild 打成 CJS，@tarojs/taro 换成只实现
 *   `cloud.callFunction` 的桩；桩的行为由场景决定：
 *     · 场景 A：`{action:'hotspot'}` 抛错（模拟云函数 3s 超时），`{action:'hotBoards'}` 正常返回；
 *     · 场景 B：反过来，`hotBoards` 抛错；
 *     · 场景 C：先成功一次、再让 `hotBoards` 失败（验证「上次成功数据」不被抹掉）；
 *     · 场景 D：两个并发 getHotspot（验证同一 action 只发一次请求）。
 *   然后断言 cloud.ts 真正交出来的状态：getHotspotBoards() / getHotspotBoardsError() /
 *   返回的资讯列表 / 云函数被调用了几次。
 *
 * 判别力（前后对照）：同一个场景 A 再跑一遍**基点提交 a90d977 的 cloud.ts**（临时落一份同名
 * 副本，跑完删除）—— 旧代码那一次 getHotspotBoards() 必为 null（热榜卡消失），新代码必非 null。
 * 只验新代码「是绿的」说明不了修补有意义。
 *
 * 边界说明（别把它当成真机验收）：本探针跑的是**取数层**，不含页面渲染与微信云环境出网。
 * 页面侧只做源码断言（降级提示的渲染条件与文案键存在），真正的视觉验收要真机。
 *
 * 用法：node .tools/probe-hotspot-decouple.mjs
 * 退出码：0 = 全部符合预期；1 = 有断言失败
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const BASE_SHA = 'a90d977';

const rows = [];
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  rows.push({ name, ok: !!ok, detail });
  if (ok) pass++;
  else fail++;
};

/* ── 平台桩：只实现被测代码真正用到的面（cloud.callFunction）──────────────── */
const TARO_STUB = `
const Taro = {
  ENV: 'weapp',
  getStorageSync: () => '',
  setStorageSync() {},
  removeStorageSync() {},
  // 动态取：每次场景换 transport，桩本身不缓存
  cloud: { callFunction: (opts) => globalThis.__PROBE_TRANSPORT__(opts) }
};
export default Taro;
`;

/** 把一份 cloud.ts 打成 CJS（默认 TARO_ENV=weapp），返回可反复实例化的加载器。 */
async function buildCloud(srcRel, env = 'weapp') {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, srcRel)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    absWorkingDir: ROOT,
    define: { 'process.env.TARO_ENV': JSON.stringify(env) },
    // 图片按 dataurl 内联：本探针只测 cloud.ts 的降级逻辑，不关心图源；
    // 但它 bundle 的是**真实模块图**，而旅行实拍（d3984b6）之后 cloud.ts 会经过
    // travelPhotos.ts 的 `.webp` 导入 —— 不给 loader 时 esbuild 直接 20 个错误退出。
    loader: { '.webp': 'dataurl', '.png': 'dataurl' },
    logLevel: 'silent',
    plugins: [
      {
        name: 'taro-stub',
        setup(b) {
          b.onResolve({ filter: /^@tarojs\/taro$/ }, () => ({ path: 'taro', namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: TARO_STUB, loader: 'js' }));
        }
      }
    ]
  });
  const code = built.outputFiles[0].text;
  /** 每个场景都要**全新的模块实例**（缓存/失败标记都是模块级状态），故重新求值一次。 */
  return (transport) => {
    globalThis.__PROBE_TRANSPORT__ = transport;
    const mod = { exports: {} };
    // 被测代码的 console.warn 是它自己的事实陈述，收进 warns 供结尾汇总，避免刷屏淹没断言
    const warns = [];
    const quiet = {
      log: () => {},
      info: () => {},
      debug: () => {},
      warn: (...a) => warns.push(a.map((x) => (x && x.message) || String(x)).join(' ')),
      error: (...a) => warns.push(a.map((x) => (x && x.message) || String(x)).join(' '))
    };
    const fn = new Function('module', 'exports', 'require', 'process', 'globalThis', 'console', code);
    fn(mod, mod.exports, () => ({}), process, globalThis, quiet);
    return Object.assign(mod.exports, { __warns: warns });
  };
}

/* ── 夹具：一份形状与云函数 data 完全一致的榜单 ─────────────────────────────── */
const BOARDS = {
  at: '2026-12-10T07:20:00.000Z',
  boards: [
    {
      id: 'baidu',
      label: '百度热搜',
      ok: true,
      reason: '',
      stale: false,
      fetchedAt: '2026-12-10T07:18:00.000Z',
      failStreak: 0,
      nextRetryAt: null,
      items: [
        { rank: 1, title: '一', hot: '1000000' },
        { rank: 2, title: '二', hot: '900000' }
      ]
    },
    {
      id: 'zhihu',
      label: '知乎热榜',
      ok: true,
      reason: '',
      stale: false,
      fetchedAt: '2026-12-10T07:16:00.000Z',
      failStreak: 0,
      nextRetryAt: null,
      items: [{ rank: 1, title: '三', hot: '500000' }]
    }
  ]
};

const NEWS = [
  { id: 'n1', title: '真实资讯一', source: 'RSS', url: 'https://example.com/1', tags: ['科学'] },
  { id: 'n2', title: '真实资讯二', source: 'RSS', url: 'https://example.com/2', tags: ['文化'] }
];

const okResult = (data) => ({ result: { code: 0, message: 'ok', data } });
const failResult = (msg) => {
  throw new Error(msg);
};

/** 记一次调用：返回 { calls, transport } */
function makeTransport(rules) {
  const calls = [];
  const transport = async (opts) => {
    const action = opts && opts.data && opts.data.action;
    calls.push(action);
    const rule = rules[action];
    if (!rule) throw new Error('probe: unexpected action ' + action);
    return rule(calls.filter((c) => c === action).length);
  };
  return { calls, transport };
}

/** 页面侧的真实判据：有条目的板块才占位（src/pages/library/index.tsx 的 rankBoards）。 */
const renderableBoards = (hb) => (hb ? hb.boards.filter((b) => b.items.length > 0) : []);

/* ─────────────── 场景 A：资讯流失败 + 热榜成功（本次要修的那个） ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts');
  const { calls, transport } = makeTransport({
    hotspot: () => failResult('cloud function timeout (3000ms)'),
    hotBoards: () => okResult(BOARDS)
  });
  const mod = load(transport);
  const news = await mod.callFunction('getHotspot');
  check('A1 资讯流失败仍按原样降级（不抛错、有内容可显示）', Array.isArray(news) && news.length > 0, `返回 ${Array.isArray(news) ? news.length : '非数组'} 条`);
  check('A2 资讯流降级被如实登记（页级提示要亮）', mod.getDegradedActions().includes('getHotspot'), JSON.stringify(mod.getDegradedActions()));
  const boards = mod.getHotspotBoards();
  check('A3 ★ 热榜成功取到（不再被资讯流连坐抹掉）', !!boards && boards.boards.length === 2, boards ? `${boards.boards.length} 个板块` : 'null');
  check('A4 ★ 热榜卡渲染条件成立（有条目的板块 ≥1）', renderableBoards(boards).length > 0, `${renderableBoards(boards).length} 个可渲染板块`);
  check('A5 热榜本身没有失败标记（不该给用户假降级）', mod.getHotspotBoardsError() === null, String(mod.getHotspotBoardsError()));
  const counts = calls.reduce((m, c) => ((m[c] = (m[c] || 0) + 1), m), {});
  check('A6 两个 action 各只请求一次（拆开没有造成重复请求）', counts.hotspot === 1 && counts.hotBoards === 1, JSON.stringify(counts));
}

/* ─────────────── 场景 B：热榜失败 + 资讯流成功（要「看得见」的那条） ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts');
  const { transport } = makeTransport({
    hotspot: () => okResult(NEWS),
    hotBoards: () => failResult('cloud function not deployed')
  });
  const mod = load(transport);
  const news = await mod.callFunction('getHotspot');
  check('B1 资讯流成功时不被热榜失败拖累', Array.isArray(news) && news.length === NEWS.length, `返回 ${news.length} 条`);
  check('B2 没有上次成功的数据时热榜为空（不是假造榜单）', mod.getHotspotBoards() === null, String(mod.getHotspotBoards()));
  check('B3 ★ 热榜失败被登记成可读状态（页面据此给提示，不再只有 console）', !!mod.getHotspotBoardsError(), String(mod.getHotspotBoardsError()));
  check('B4 资讯流未被误标降级（真实资讯不能说成演示数据）', !mod.getDegradedActions().includes('getHotspot'), JSON.stringify(mod.getDegradedActions()));
}

/* ─────────────── 场景 C：先成功后失败 —— 上次成功的数据要留住 ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts');
  const { transport } = makeTransport({
    hotspot: () => okResult(NEWS),
    hotBoards: (n) => (n === 1 ? okResult(BOARDS) : failResult('cloud function timeout (3000ms)'))
  });
  const mod = load(transport);
  await mod.callFunction('getHotspot');
  const first = mod.getHotspotBoards();
  await mod.callFunction('getHotspot');
  const second = mod.getHotspotBoards();
  check('C1 上一次成功取到的榜单在失败后仍在（不被清空）', !!second && second.boards.length === (first ? first.boards.length : -1), second ? `${second.boards.length} 个板块` : 'null');
  check('C2 第二次失败被登记（页面标「以上为上次成功抓取」）', !!mod.getHotspotBoardsError(), String(mod.getHotspotBoardsError()));
  check('C3 保留的是同一批数据（没有拿资讯流冒充榜单）', !!second && second.boards[0].items.length === BOARDS.boards[0].items.length, second ? String(second.boards[0].items.length) : 'null');
}

/* ─────────────── 场景 D：并发 getHotspot —— 同一 action 只发一次 ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts');
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const { calls, transport } = makeTransport({
    hotspot: async () => {
      await delay(40);
      return okResult(NEWS);
    },
    hotBoards: async () => {
      await delay(10);
      return okResult(BOARDS);
    }
  });
  const mod = load(transport);
  const [a, b] = await Promise.all([mod.callFunction('getHotspot'), mod.callFunction('getHotspot')]);
  const counts = calls.reduce((m, c) => ((m[c] = (m[c] || 0) + 1), m), {});
  check('D1 并发两轮 getHotspot：资讯流只发一次', counts.hotspot === 1, JSON.stringify(counts));
  check('D2 并发两轮 getHotspot：热榜只发一次', counts.hotBoards === 1, JSON.stringify(counts));
  check('D3 两轮拿到的是同一份结果（合并没有把谁饿死）', a === b || (a.length === b.length && a[0].id === b[0].id), `${a.length}/${b.length}`);
}

/* ─────────────── 场景 E：云函数回来了但结构不可用 —— 同样算失败，不许静默 ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts');
  const { transport } = makeTransport({
    hotspot: () => okResult(NEWS),
    hotBoards: (n) => (n === 1 ? okResult(BOARDS) : okResult(null))
  });
  const mod = load(transport);
  await mod.callFunction('getHotspot');
  await mod.callFunction('getHotspot');
  check('E1 结构不可用的载荷不抹掉上次成功的榜单', !!mod.getHotspotBoards() && mod.getHotspotBoards().boards.length === 2, mod.getHotspotBoards() ? `${mod.getHotspotBoards().boards.length} 个板块` : 'null');
  check('E2 结构不可用也算失败（页面必须提示）', !!mod.getHotspotBoardsError(), String(mod.getHotspotBoardsError()));
}

/* ─────────────── 场景 F：H5 兜底分支的同一类连坐（快照取不到 ≠ 上次的榜作废） ─────────────── */
{
  const load = await buildCloud('src/services/cloud.ts', 'h5');
  let mode = 'fail';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    if (mode === 'fail') throw new Error('network down');
    return {
      ok: true,
      json: async () => ({
        items: NEWS,
        videos: [],
        updatedAt: new Date().toISOString(),
        stale: false,
        sources: [],
        // 旧格式快照：根本没有 hotBoards 字段
        ...(mode === 'withBoards' ? { hotBoards: BOARDS } : {})
      })
    };
  };
  try {
    const mod = load(() => {
      throw new Error('probe: H5 分支不该走 Taro.cloud');
    });
    // 1) 快照拿不到 → 降级成本地演示数据
    await mod.callFunction('getHotspot');
    check('F1 H5：快照取不到时登记失败状态（页面据此提示，而不是整块消失）', !!mod.getHotspotBoardsError(), String(mod.getHotspotBoardsError()));
    // 2) 随后一次成功、但仍是旧格式（无 hotBoards）→ 失败状态必须清掉（那是格式问题，不是这次没取到）
    mode = 'old';
    await mod.callFunction('getHotspot');
    check('F2 H5：拿到载荷后失败状态被清掉（旧格式快照不等于取数失败）', mod.getHotspotBoardsError() === null, String(mod.getHotspotBoardsError()));
    check('F3 H5：旧格式没有榜单时缓存为空（不拿资讯流冒充榜单）', mod.getHotspotBoards() === null, String(mod.getHotspotBoards()));
  } finally {
    globalThis.fetch = realFetch;
  }
}

/* ─────────────── 场景 A（旧代码）：同输入下热榜卡必然消失 ─────────────── */
let baseTmp = '';
try {
  baseTmp = path.join('src', 'services', '__cloud_base_probe.ts');
  const baseSrc = execFileSync('git', ['show', `${BASE_SHA}:src/services/cloud.ts`], { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 << 20 });
  fs.writeFileSync(path.join(ROOT, baseTmp), baseSrc, 'utf8');
  const loadBase = await buildCloud(baseTmp);
  const { transport } = makeTransport({
    hotspot: () => failResult('cloud function timeout (3000ms)'),
    hotBoards: () => okResult(BOARDS)
  });
  const mod = loadBase(transport);
  await mod.callFunction('getHotspot');
  const boards = mod.getHotspotBoards();
  check(
    `A0 ★ 判别力：基点 ${BASE_SHA} 的旧代码在同一场景下热榜为 null（卡片必然消失）`,
    boards === null,
    boards ? `意外拿到 ${boards.boards.length} 个板块` : 'null（正是要修的表现）'
  );
} catch (err) {
  check('A0 ★ 判别力：旧代码对照跑通', false, String((err && err.message) || err));
} finally {
  if (baseTmp) {
    try {
      fs.unlinkSync(path.join(ROOT, baseTmp));
    } catch {
      /* 已删或从未写成 */
    }
  }
}

/* ─────────────── 页面侧源码断言：提示真的接上了 ─────────────── */
{
  const page = fs.readFileSync(path.join(ROOT, 'src/pages/library/index.tsx'), 'utf8');
  const zh = fs.readFileSync(path.join(ROOT, 'src/store/language.ts'), 'utf8');
  const en = fs.readFileSync(path.join(ROOT, 'src/store/language.en.ts'), 'utf8');
  check('P1 页面读入热榜失败状态', /getHotspotBoardsError/.test(page) && /setBoardsFailed\(!!getHotspotBoardsError\(\)\)/.test(page));
  check('P2 卡片渲染条件包含「取数失败」分支（不再只在 console 里说）', /!searchMode && \(activeBoard \|\| boardsDegraded\)/.test(page));
  check('P3 无数据时用专属文案（有数据时沿用既有的「上次成功抓取」）', /library\.rankUnavailable/.test(page) && /library\.rankStale/.test(page));
  check('P4 中英文案都登记（两端一致）', /'library\.rankUnavailable'/.test(zh) && /'library\.rankUnavailable'/.test(en));
}

/* ─────────────── 不该动的文件：确认没动 ─────────────── */
{
  let unchanged = false;
  let detail = '';
  try {
    const diff = execFileSync('git', ['diff', '--name-only', BASE_SHA, '--', 'cloudfunctions/webSearch/hot-boards.js'], { cwd: ROOT, encoding: 'utf8' });
    unchanged = diff.trim() === '';
    detail = unchanged ? '与基点逐字节一致' : `被改动：${diff.trim()}`;
  } catch (err) {
    detail = String((err && err.message) || err);
  }
  check('H1 hot-boards.js 未被改动（H5 与小程序共用的唯一实现）', unchanged, detail);
}

/* ─────────────── 输出 ─────────────── */
for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.detail ? ` — ${r.detail}` : ''}`);
console.log(`PASS ${pass} / FAIL ${fail}`);
process.exit(fail > 0 ? 1 : 0);
