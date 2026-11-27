#!/usr/bin/env node
/**
 * verify-touch-target.mjs —— 有效命中区门禁（2026-11-26）
 *
 * 口径（项目既有定义，variables.scss:154）：有效命中区 = 元素矩形 + ::before 四边外扩。
 * 第 11 轮审查只量 border-box，把 hit-expand 修过的控件也判成缺陷，高估 51 处。
 * 这里把口径固化成脚本：按 320/375/390 三档真渲染，量 role=button / button /
 * [data-pressable] 的有效宽高，<44 记违规。
 *
 * 基线：`.tools/touch-target-baseline.json`。门禁只拦「比基线更差」——
 * 既有 30 个去重缺陷已登记，修完一个就把基线调低，不许反弹。
 *
 * ★ 2026-11-27：两处补强（复验实测驱动）
 *   ① **宽度补上电脑版**：原来只跑 320/375/390 ⇒ 桌面布局（≥768）的命中区问题
 *      **从没有门禁覆盖过**（实测桌面 <44 的处数是移动的 2–3 倍）。
 *   ② **新增「命中区相交」判据**：原来只量「<44px」，**不量两个控件的有效命中区是否重叠**
 *      ⇒ 「点控件的侧边命中隔壁」这种绕行完全抓不到（实测：papers 页桌面 21 对、
 *      library 页 2 对，移动端反而更少 —— 桌面没人看，所以没人报）。
 *      口径：有效命中区 = 元素矩形 + ::before 外扩（与 hit-expand-min 一致），
 *      两两重叠 >2px（双向）且非祖先/后代关系 ⇒ 记为一次相交。
 *
 * 用法: node .tools/verify-touch-target.mjs [--update-baseline]
 * 退出码: 0 通过 / 1 有新增违规 / 2 harness 失败
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PROBE = path.join(ROOT, '.tools', 'cdp-probe.mjs');
const PORT = 8142;
// 基线放 .tools/fixtures/ 而不是 .tools/ 根下：
//   `.tools/*` 是默认忽略 + 白名单放行，白名单里**没有 *.json** ⇒ 放根下会静默不进仓
//   ⇒ CI 拉不到基线 ⇒ 每个 key 都以当前值为基线 ⇒ **门禁恒绿、等于没有牙**
//   （先例：.tools/dedupe-golden.json、.tools/fixtures/pref-pool.json 都是被跟踪的 json）
const BASELINE_FILE = path.join(ROOT, '.tools', 'fixtures', 'touch-target-baseline.json');
const UPDATE = process.argv.includes('--update-baseline');

/**
 * 固定输入：测量期间用仓库内的**冻结夹具**当热点数据。
 * 为什么（实测）：晨报页 / 热点页渲染的是**当前热点快照**，条目数与文字长度随数据变化
 *   ⇒ 同一份代码在不同构建产物下量出的「<44 处数」会漂（实测 briefing@1280：6 → 10）
 *   ⇒ 门禁会"因为数据变了"而飘红 —— 一个会飘的门禁比没有门禁更坏。
 * 先例：`.tools/analyze-intel.js` 在 CI 里同样改用 `.tools/fixtures/hotspot-sample.json`。
 *
 * ⚠️ 2026-11-27：**不碰 dist**。
 *   原实现把夹具拷进 dist/api/hotspot.json、测完再还原 ⇒ 与**并行跑的其他门禁**抢同一份产物：
 *   实测把 verify:a11y-keyboard 的「卡片配图」判据打红过（夹具整份无图）。
 *   现在由静态服务按环境变量只对本进程提供夹具（见 .tools/static-server.js 的 HOTSPOT_FIXTURE），
 *   dist 一个字节都不动 ⇒ 与谁并行都不会互相干扰。
 */
const HOTSPOT_FIXTURE = path.join(ROOT, '.tools', 'fixtures', 'hotspot-sample.json');

// 默认门禁集：主导航 9 页 + 4 个「相交重灾页」（papers / questionBank / questionBankImport / trade）
//   —— 默认 13 页 × 4 档 ≈ 50 次探针（CI 里 browser job 的耗时可控）。
//   全量 26 页 × 6 档走 `npm run verify:touch-target:all`（TOUCH_PAGES=all）。
const ALL_PAGES = [
  'pages/assistant/index', 'pages/briefing/index', 'pages/calendar/index', 'pages/inbox/index',
  'pages/learn/index', 'pages/learnWords/index', 'pages/learnCommunity/index',
  'pages/learnDetail/index', 'pages/ledger/index',
  'pages/library/index', 'pages/membership/index', 'pages/mine/index', 'pages/mockExam/index',
  'pages/mockExamResult/index', 'pages/notify/index', 'pages/papers/index', 'pages/prefs/index',
  'pages/questionBank/index', 'pages/questionBankAnswer/index', 'pages/questionBankImport/index',
  'pages/questionBankMistakes/index', 'pages/report/index', 'pages/search/index', 'pages/shopping/index',
  'pages/sport/index', 'pages/sxm/index', 'pages/trade/index',
];
// `--all`：全量 26 页 × 6 档（320/375/390/768/1280/1440），用于一次扫完所有页面的桌面/移动命中区
const ALL = process.argv.includes('--all');
const PAGES = (ALL ? ALL_PAGES.join(',') : (process.env.TOUCH_PAGES ||
  'pages/briefing/index,pages/inbox/index,pages/library/index,pages/calendar/index,pages/mine/index,pages/assistant/index,pages/ledger/index,pages/membership/index,pages/prefs/index,pages/papers/index,pages/questionBank/index,pages/questionBankImport/index,pages/trade/index,pages/learn/index,pages/learnWords/index'
)).split(',').filter(Boolean);
// 宽度档：移动 320/375/390 + 电脑版 1280（桌面默认档）；
//   768 / 1440 留给全量扫描（--all）。
const WIDTHS = (process.env.TOUCH_WIDTHS || (ALL ? '320,375,390,768,1280,1440' : '320,375,390,1280'))
  .split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isFinite(x));

const EXPR = `(async ()=>{
  // ★ 2026-11-27：量之前先**等页面就绪**。
  //   实测：晨报页的计数在 4 与 14 之间跳 —— 差别在于**测的时候页面画完了没有**：
  //   骨架屏阶段按钮还没渲染（4 处），画完之后是 14 处；冷启动那次反而更准（因为慢）。
  //   只靠「DOM 签名稳定 500ms」不够：骨架屏本身就很稳定 ⇒ 会提前放行。
  //   判据改为两条同时满足：
  //     ① 应用自己的就绪标记 —— #boot-skeleton 被移除（src/utils/bootSkeleton.ts：
  //        首帧画出后才淡出并从 DOM 删掉）
  //     ② DOM 签名（元素数 / 正文长度 / 图片数）连续两次（间隔 500ms）相同
  //   最多等 24 次（12s）。探针的 --expr 带 awaitPromise ⇒ 这里可以 await。
  const skeletonGone = () => {
    const s = document.getElementById('boot-skeleton');
    if (!s) return true;
    const cs = getComputedStyle(s);
    return cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0;
  };
  const sig = () => {
    const els = document.querySelectorAll('*').length;
    const txt = (document.body && document.body.innerText ? document.body.innerText.length : 0);
    const imgs = document.querySelectorAll('img').length;
    return els + '|' + txt + '|' + imgs;
  };
  let last = sig();
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const now = sig();
    const stable = now === last;
    last = now;
    if (stable && skeletonGone()) break;
  }
  // ★ 2026-11-27：先判"应用有没有起来"。
  //   静态服务瞬时不可用时，Chrome 会停在 chrome-error 页（body 里有 Chrome 自己的
  //   「重新加载」「详情」按钮）⇒ 量到的是**浏览器错误页**，不是产品页面。
  //   没有这道判据时，偶发的 2 处 <44（基线 0）会把门禁打红，看着像产品坏了。
  const appRoot = document.getElementById('app');
  const booted = !!(appRoot && appRoot.children.length > 0);
  // 祖先 overflow 裁剪区：被裁掉的部分**点不到** ⇒ 命中区必须与它求交
  // （例：library 的分类 chip 排在 .chipScroll{overflow:hidden} 里，超出部分不可点；
  //   不裁剪就会和右侧「来源 ⚙」入口量出假的相交）
  //
  // ★ 2026-11-27 修（裁剪口径）：**按轴判定能不能被滚出来**。
  //   往上走时一旦遇到某轴上**可滚动**的祖先（overflow-y/x: auto|scroll），
  //   说明用户能滚到它 ⇒ 那条轴上、更外层的裁剪就不算（.taro_page 是滚动容器，
  //   .taro-tabbar__panel / .taro-tabbar__container / body 的 overflow:hidden
  //   并不真的裁掉内容）。
  //   实测此前把 .taro-tabbar__panel 当裁剪区 ⇒ 学习页路径卡真实 93px 被裁成
  //   31.9px ⇒ 假阳性（learn@768 报「1 处 <44（基线 0）」）。
  //   横向独立判定：library 的 chip 排确实是 overflow:hidden（不可滚）⇒ 横向照裁。
  const clipRect = (el) => {
    let l = -Infinity, t = -Infinity, r = Infinity, b = Infinity;
    let revealedY = false, revealedX = false;
    let p = el.parentElement;
    while (p) {
      const cs = getComputedStyle(p);
      if (cs.overflowY !== 'visible' || cs.overflowX !== 'visible') {
        const pr = p.getBoundingClientRect();
        const scrollY = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
        const scrollX = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
        if (scrollY) revealedY = true;
        if (scrollX) revealedX = true;
        if (cs.overflowY !== 'visible' && !scrollY && !revealedY) { t = Math.max(t, pr.top); b = Math.min(b, pr.bottom); }
        if (cs.overflowX !== 'visible' && !scrollX && !revealedX) { l = Math.max(l, pr.left); r = Math.min(r, pr.right); }
      }
      p = p.parentElement;
    }
    return l === -Infinity ? null : { l, t, r, b };
  };
  const effectiveBox = (el) => {
    const r = el.getBoundingClientRect();
    let l = r.left, t = r.top, rr = r.right, b = r.bottom;
    const cs = getComputedStyle(el, '::before');
    if (cs && cs.content && cs.content !== 'none' && cs.content !== 'normal' && cs.position === 'absolute') {
      // ★ 2026-11-27 修（测量口径 bug）：hit-expand-min 的 ::before 是
      //   「top:50% + height:44PX + transform:translateY(-50%)」⇒ 命中带是**居中**的。
      //   原实现只读 computed 的 top/bottom、**漏了 transform** ⇒ 把带子算低了 22px
      //   ⇒ 相交量被高估（papers 桌面报 21 对、真实只有 3px 级）。
      // 现在把 translateY 解析出来一起算。
      let ty = 0;
      const mm = /matrix\(([^)]+)\)/.exec(cs.transform || '');
      if (mm) {
        const p = mm[1].split(',').map((x) => parseFloat(x));
        if (p.length >= 6 && Number.isFinite(p[5])) ty = p[5];
      }
      const len = (v, base) => {
        if (!v || v === 'auto') return null;
        const pm = /^(-?[\d.]+)%$/.exec(String(v).trim());
        if (pm) return parseFloat(pm[1]) / 100 * base;
        const n = parseFloat(v);
        return Number.isFinite(n) ? n : null;
      };
      const top = len(cs.top, r.height), bottom = len(cs.bottom, r.height), h = len(cs.height, r.height);
      let bt = null, bb = null;
      if (top != null && h != null) { bt = t + top + ty; bb = bt + h; }
      else if (bottom != null && h != null) { bb = b - bottom - ty; bt = bb - h; }
      const left = len(cs.left, r.width), right = len(cs.right, r.width), w = len(cs.width, r.width);
      let bl = null, br = null;
      if (left != null && w != null) { bl = l + left; br = bl + w; }
      else if (right != null && w != null) { br = r - right; bl = br - w; }
      if (bt != null && bb != null && bl != null && br != null) {
        l = Math.min(l, bl); t = Math.min(t, bt); rr = Math.max(rr, br); b = Math.max(b, bb);
      }
    }
    // 与祖先裁剪区求交：不可见的部分点不到
    const clip = clipRect(el);
    if (clip) {
      l = Math.max(l, clip.l); t = Math.max(t, clip.t);
      rr = Math.min(rr, clip.r); b = Math.min(b, clip.b);
    }
    return { l, t, r: rr, b, w: Math.round((rr - l) * 10) / 10, h: Math.round((b - t) * 10) / 10 };
  };
  const visible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || +cs.opacity === 0 || cs.display === 'none') return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    if (!el.offsetParent && cs.position !== 'fixed') return false;
    return true;
  };
  const isInteractive = (el) =>
    /^(BUTTON|TARO-BUTTON-CORE)$/.test(el.tagName) ||
    el.getAttribute('role') === 'button' ||
    el.hasAttribute('data-pressable') ||
    el.hasAttribute('tabindex') && el.getAttribute('tabindex') === '0';
  const small = [];
  const items = [];
  for (const el of document.querySelectorAll('*')) {
    if (!isInteractive(el) || !visible(el)) continue;
    if (el.closest('[disabled], [aria-disabled="true"]')) continue;
    const bx = effectiveBox(el);
    if (bx.w <= 1 || bx.h <= 1) continue; // 被祖先裁掉 ⇒ 不可点
    const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : '';
    if (bx.w < 44 || bx.h < 44) {
      small.push({ cls: cls.slice(0, 50), text: (el.textContent || '').trim().slice(0, 16), w: bx.w, h: bx.h });
    }
    items.push({ el, bx, cls: cls.slice(0, 44), text: (el.textContent || '').trim().slice(0, 12) });
  }
  // 命中区相交：「点控件的侧边命中隔壁」就是这里出来的
  const overlaps = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = items[i], B = items[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      const ox = Math.min(A.bx.r, B.bx.r) - Math.max(A.bx.l, B.bx.l);
      const oy = Math.min(A.bx.b, B.bx.b) - Math.max(A.bx.t, B.bx.t);
      if (ox > 2 && oy > 2) {
        overlaps.push({ a: A.text + ' .' + A.cls, b: B.text + ' .' + B.cls, ox: Math.round(ox), oy: Math.round(oy) });
      }
    }
  }
    return JSON.stringify({ booted, small, overlaps });
})()`;

// 测试态注入：伪造「已登录」会话 + **已同意隐私**。
// ⚠️ 2026-11-27 修：原来种的是 `privacy-consent = {data:true}` —— 形状不对
//   （`hasAgreedConsent()` 要的是 `{data:{agreed:true,version:LEGAL_CONSENT_VERSION}}`）
//   ⇒ 每次量命中区，**合规同意层都盖在页面上**（遮罩的两个按钮也被量进去）
//   ⇒ 量到的数字是「遮罩 + 页面」的混合值，与真实页面无关。
const legalSrc = fs.readFileSync(path.join(ROOT, 'src', 'data', 'legal-consent.ts'), 'utf8');
const legalConsentVersion = (legalSrc.match(/LEGAL_CONSENT_VERSION\s*=\s*'([^']+)'/) || [])[1] || '';
const INIT = path.join(os.tmpdir(), `touch-init-${process.pid}.js`);
fs.writeFileSync(INIT, `${fs.readFileSync(path.join(ROOT, '.tools', 'cdp-probe-session.js'), 'utf8')}
try{localStorage.setItem('onboarded-v2', JSON.stringify({data:true}));
localStorage.setItem('privacy-consent', JSON.stringify({data:{agreed:true,version:${JSON.stringify(legalConsentVersion)},time:Date.now()}}));}catch(e){}`);

function waitServer(tries = 40) {
  return new Promise((resolve) => {
    const tick = (n) => {
      const req = http.get(`http://127.0.0.1:${PORT}/index.html`, (res) => { res.resume(); resolve(true); });
      req.on('error', () => (n <= 0 ? resolve(false) : setTimeout(() => tick(n - 1), 250)));
    };
    tick(tries);
  });
}

const server = spawn(process.execPath, [path.join(ROOT, '.tools', 'static-server.js')], {
  cwd: ROOT,
  env: { ...process.env, STATIC_PORT: String(PORT), HOTSPOT_FIXTURE: HOTSPOT_FIXTURE },
  stdio: 'ignore'
});
if (!(await waitServer())) { console.log('SKIP：静态服务没起来'); server.kill(); process.exit(2); }

  // ── 固定输入：见文件头 HOTSPOT_FIXTURE 的说明（只对本进程的静态服务生效，不改 dist）──
  if (fs.existsSync(HOTSPOT_FIXTURE)) {
    console.log(`已固定输入：热点数据用冻结夹具（${path.relative(ROOT, HOTSPOT_FIXTURE)}，只对本进程的静态服务生效）`);
  }


const probe = (page, width) => new Promise((resolve) => {
  const child = spawn(process.execPath, [
    PROBE, `http://127.0.0.1:${PORT}/#/${page}`, String(width), '844',
      '--init-script', INIT, '--dismiss-splash', '--expr', EXPR, '--wait', '3000',
      // ★ 2026-11-27：等**网络静默**再量 —— 页面"画完"不等于"数据到齐"：
      //   异步数据到达前后同一页量到的元素数能差一倍以上（晨报页 4 vs 14）。
      // 外部源（天气/行情/图片）也一并屏蔽：它们落地与否会改变版式 ⇒ 同样是噪声。
      '--idle-wait', '1500',
      '--block-url', '*open-meteo.com*', '*bigdatacloud.net*', '*gtimg.cn*', '*hdslb.com*',
      '*soloassistant.github.io*', '*mchost.guru*'
  ], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let buf = '';
  child.stdout.on('data', (d) => (buf += d));
    child.on('close', () => {
      try {
        const parsed = JSON.parse(buf);
        if (parsed.error) return resolve({ error: parsed.error });
        // 探针已识别 chrome-error 页 / body 缺失 ⇒ 直接判失败，别拿错误页当产品量
        if (parsed.navigationError || parsed.bodyOk === false) {
          return resolve({ error: parsed.navigationError || 'body 不存在（页面没起来）' });
        }
        const v = parsed.value;
        resolve(typeof v === 'string' ? JSON.parse(v) : v);
      } catch { resolve({ error: buf.slice(0, 160) }); }
    });
});

const baseline = fs.existsSync(BASELINE_FILE)
  ? JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'))
  : { counts: {}, overlaps: {}, total: 0 };
const next = { counts: {}, overlaps: {}, samples: {}, total: 0 };
let regressions = 0;
let skipped = 0;

for (const page of PAGES) {
  for (const w of WIDTHS) {
    const key = `${page}@${w}`;
    let out = await probe(page, w);
    // 应用没起来（chrome-error 页 / 页面空白）⇒ 重试一次；仍不行就**跳过**这个键，
    // 绝不能把浏览器错误页当成产品页面来量、更不能因此把门禁打红。
    if (out && (out.error || out.booted === false)) {
      await new Promise((r) => setTimeout(r, 1500));
      out = await probe(page, w);
    }
    if (out && (out.error || out.booted === false)) {
      skipped++;
      console.log(`SKIP ${key}：应用没起来（${out.error || '页面空白'}）—— 本次不计入`);
      continue;
    }
    const small = Array.isArray(out) ? out : (out && Array.isArray(out.small) ? out.small : null);
    const overlaps = (out && Array.isArray(out.overlaps)) ? out.overlaps : [];
    if (!small) { console.log(`FAIL ${key}：探针失败 ${out && out.error}`); regressions++; continue; }
    next.counts[key] = small.length;
    next.overlaps[key] = overlaps.length;
    next.samples[key] = overlaps.slice(0, 3);
    const base = baseline.counts[key] ?? small.length; // 新页面默认以当前为基线
    if (small.length > base) {
      regressions++;
      console.log(`FAIL ${key}：${small.length} 处 <44（基线 ${base}）`);
      for (const x of small.slice(0, 5)) console.log(`  "${x.text}" ${x.w}×${x.h} .${x.cls}`);
    }
    const baseOv = (baseline.overlaps && baseline.overlaps[key] != null) ? baseline.overlaps[key] : overlaps.length;
    if (overlaps.length > baseOv) {
      regressions++;
      console.log(`FAIL ${key}：命中区相交 ${overlaps.length} 对（基线 ${baseOv}）—— 点侧边会命中隔壁`);
      for (const x of overlaps.slice(0, 5)) console.log(`  "${x.a}" × "${x.b}" 重叠 ${x.ox}×${x.oy}`);
    }
  }
}

try { fs.rmSync(INIT, { force: true }); } catch { /* ignore */ }
server.kill();

next.total = Object.values(next.counts).reduce((a, b) => a + b, 0);
if (UPDATE) {
  // 被跳过的键**保留旧基线**（不能因为这次没量到就把它的守卫弄丢）
  const merged = {
    counts: { ...(baseline.counts || {}) },
    overlaps: { ...(baseline.overlaps || {}) },
    samples: { ...(baseline.samples || {}) },
    total: 0,
  };
  for (const k of Object.keys(next.counts)) {
    merged.counts[k] = next.counts[k];
    merged.overlaps[k] = next.overlaps[k];
    merged.samples[k] = next.samples[k];
  }
  merged.total = Object.values(merged.counts).reduce((a, b) => a + b, 0);
  fs.writeFileSync(BASELINE_FILE, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`基线已更新：${merged.total} 处 <44（${PAGES.length} 页 × ${WIDTHS.length} 档，本次跳过 ${skipped} 个键），命中区相交 ${Object.values(merged.overlaps).reduce((a, b) => a + b, 0)} 对`);
  process.exit(0);
}

const ovTotal = Object.values(next.overlaps).reduce((a, b) => a + b, 0);
console.log(`\n有效命中区 <44：本次 ${next.total} / 基线 ${baseline.total}；命中区相交 ${ovTotal} 对 / 基线 ${Object.values(baseline.overlaps || {}).reduce((a, b) => a + b, 0)} 对；新增超标 ${regressions} 组${skipped ? `；本次跳过 ${skipped} 个键（应用没起来）` : ''}`);
// 仍然存在的相交要能一眼看见（不只在 FAIL 时）⇒ 门禁要能回答"还剩什么"
const leftovers = Object.keys(next.overlaps).filter((k) => next.overlaps[k] > 0);
if (leftovers.length) {
  console.log(`仍存在的命中区相交 ${leftovers.length} 个键（合计 ${ovTotal} 对）：`);
  for (const k of leftovers) {
    console.log(`  ${k}：${next.overlaps[k]} 对`);
    for (const x of next.samples[k] || []) console.log(`    "${x.a}" × "${x.b}" 重叠 ${x.ox}×${x.oy}`);
  }
}
console.log(regressions === 0 ? 'PASS（无新增）' : `FAIL ${regressions} 组`);
process.exit(regressions === 0 ? 0 : 1);
