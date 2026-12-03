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
 * ★ 2026-11-28：**「尺寸」与「相交」拆成两套框**（测量口径再修，热点页 chip 行触发）
 *   背景：热点页分类标签行 .chipScroll（src/pages/library/index.module.scss）
 *     从 overflow:hidden 改成 overflow-x:auto（2026-11-28 修「手势划不动」的真 bug），
 *     里面的 .chip **布局盒**比 scrollport 宽（实测 scrollWidth 1119 vs clientWidth 292）
 *     ⇒ chip 的布局盒伸到 scrollport 之外，而 scrollport 右边紧挨着容器**外面**的
 *     「来源 ⚙」按钮 ⇒ 门禁报出 8 对「chip × 来源」相交 ⇒ **假阳性**：
 *       · chip 在滚动容器里是**被绘制裁切**的（scrollport 之外的像素根本不画）；
 *       · 滚到最右（scrollLeft 827/575）时 0 对 —— chip 只会向左走，离「来源」更远；
 *       · 实测点「来源」按钮中心命中的确是 sourceEntry，不是 chip。
 *   改法：**两套框**（同一个元素量两次）
 *     ① 尺寸口径（<44）＝**完整布局盒** + 命中带
 *        可滚祖先**不**收缩尺寸：用户能把它滚进视口 ⇒ 它能完整显示。
 *        ★ 2026-11-27 修过的假阳性不许回退：首屏之下（.taro_page 纵向可滚）的控件
 *          不能因为 .taro-tabbar__panel{overflow:hidden} 被裁成 <44（learn@768 必须仍为 0）。
 *     ② 相交口径（点侧边会命中隔壁）＝**实际绘制区**
 *        可滚祖先在**它能滚的那条轴**上按 scrollport（client box）裁：
 *        scrollport 之外的像素永远不会被画出来 ⇒ 与 scrollport **之外**的元素不算相交。
 *        不可滚的 overflow:hidden/clip 照旧裁（那种情况被切出去的像素**确实点不到**）。
 *        ★ 为什么不会漏判真实相交（判据见 clipRects() 上方注释）：
 *          同一滚动容器里的两个元素**一起平移** ⇒ 相对位置与滚动位置无关
 *          ⇒ 它们的相交用**布局盒**判定（不会被 scrollport 裁没）；
 *          跨滚动容器的两个元素，被裁的那个**画不出 scrollport 之外** ⇒ 永远不可能撞上
 *          scrollport 外的邻居。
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
  // 祖先裁剪区：**两套口径**（2026-11-28 修测量口径）
  //   sz ＝**尺寸口径**：元素完整布局盒 + 命中带，只被「不可滚」的裁剪祖先收缩。
  //       可滚祖先不收缩尺寸：用户能把它滚进视口 ⇒ 它能完整显示
  //       （2026-11-27 修过的假阳性：首屏之下、.taro_page 纵向可滚的控件，
  //         曾经被 .taro-tabbar__panel{overflow:hidden} 裁成 31.9px ⇒ 假阳性）。
  //   pt ＝**绘制口径**（相交判定用）：额外被「可滚祖先的 scrollport（client box）」收缩
  //       —— scrollport 之外的像素**永远不会被画出来**
  //       （实测：热点页 chip 的布局盒伸出 scrollport 292px ⇒ 与容器外的「来源 ⚙」量出假相交；
  //         滚到最右时 chip 只会向左走、离「来源」更远 ⇒ 那 8 对是假阳性）。
  //   ★ 不可滚的 overflow:hidden/clip 仍然照裁（那种情况被切出去的像素**确实点不到**）：
  //     例：library 的 .chipScroll 以前是 overflow:hidden ⇒ 切出去的 chip 点不到 ⇒ 裁。
  //
  // ★ 为什么「相交」用绘制区不会漏判真实相交（判据）：
  //   ① **同一滚动容器**里的两个元素**一起平移** ⇒ 相对位置与 scrollLeft/scrollTop 无关
  //      ⇒ 它们的相交关系是**滚动不变**的 ⇒ 这一对用**布局盒**判定（见下面的 overlap 比较），
  //         不会被 scrollport 裁没 ⇒ 首屏之下（还没滚到）的控件之间的真实重叠照样抓得到。
  //   ② **跨滚动容器**的两个元素：被裁的那个**画不出 scrollport 之外**
  //      （scrollport ⊆ 容器盒 ⊆ 祖先盒）⇒ 它与 scrollport 外的邻居**永远不会**撞上
  //      ⇒ 用绘制区判定不会漏，只会去掉「根本不在同一片可见区域」的假相交。
  //   ③ 滚动只平移、不缩放 ⇒ scrollport 的边界在容器自身坐标系里是固定的
  //      ⇒ 「画得出来 / 画不出来」这件事与当前滚动位置无关（除了元素自身被移出视口）。
  const clipRects = (el) => {
    const sz = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };  // 尺寸口径
    const pt = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };  // 绘制口径
    let revealedY = false, revealedX = false;
    let ctx = null;   // 最近的「可滚祖先」＝ 这个元素跟谁一起平移
    let p = el.parentElement;
    while (p) {
      const cs = getComputedStyle(p);
      if (cs.overflowY !== 'visible' || cs.overflowX !== 'visible') {
        const pr = p.getBoundingClientRect();
        const scrollY = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
        const scrollX = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
        // 往上走到可滚祖先 ⇒ 这条轴上的内容**能被滚出来** ⇒ 更外层的裁剪不算
        if (scrollY) revealedY = true;
        if (scrollX) revealedX = true;
        if (!ctx && (scrollY || scrollX)) ctx = p;
        if (cs.overflowY !== 'visible') {
          if (scrollY) {
            // 可滚祖先：scrollport（client box）＝ 绘制区边界（**只影响相交口径**）
            const top = pr.top + p.clientTop;
            const bot = Math.min(pr.bottom, top + p.clientHeight);
            pt.t = Math.max(pt.t, top); pt.b = Math.min(pt.b, bot);
          } else if (!revealedY) {
            // 不可滚的裁剪（hidden/clip）⇒ 真被切掉了 ⇒ 两套口径都裁
            sz.t = Math.max(sz.t, pr.top); sz.b = Math.min(sz.b, pr.bottom);
            pt.t = Math.max(pt.t, pr.top); pt.b = Math.min(pt.b, pr.bottom);
          }
        }
        if (cs.overflowX !== 'visible') {
          if (scrollX) {
            const left = pr.left + p.clientLeft;
            const right = Math.min(pr.right, left + p.clientWidth);
            pt.l = Math.max(pt.l, left); pt.r = Math.min(pt.r, right);
          } else if (!revealedX) {
            sz.l = Math.max(sz.l, pr.left); sz.r = Math.min(sz.r, pr.right);
            pt.l = Math.max(pt.l, pr.left); pt.r = Math.min(pt.r, pr.right);
          }
        }
      }
      p = p.parentElement;
    }
    return { sz, pt, ctx };
  };
  // 命中带：hit-expand-min 的 ::before（top:50% + height:44PX + transform:translateY(-50%)）
  //   是**居中**的 ⇒ 必须把 transform 的平移量一起算进来（2026-11-27 修过的测量 bug：
  //   漏了 transform 会把带子算低 22px ⇒ 相交量被高估）。
  const hitBand = (el, r) => {
    const cs = getComputedStyle(el, '::before');
    if (!(cs && cs.content && cs.content !== 'none' && cs.content !== 'normal' && cs.position === 'absolute')) return null;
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
    if (top != null && h != null) { bt = r.top + top + ty; bb = bt + h; }
    else if (bottom != null && h != null) { bb = r.bottom - bottom - ty; bt = bb - h; }
    const left = len(cs.left, r.width), right = len(cs.right, r.width), w = len(cs.width, r.width);
    let bl = null, br = null;
    if (left != null && w != null) { bl = r.left + left; br = bl + w; }
    else if (right != null && w != null) { br = r.right - right; bl = br - w; }
    if (bt == null || bb == null || bl == null || br == null) return null;
    return { l: bl, t: bt, r: br, b: bb };
  };
  const rect = (l, t, r, b) => ({ l, t, r, b, w: Math.round((r - l) * 10) / 10, h: Math.round((b - t) * 10) / 10 });
  const effectiveBox = (el) => {
    const r = el.getBoundingClientRect();
    let l = r.left, t = r.top, rr = r.right, b = r.bottom;
    const band = hitBand(el, r);
    if (band) {
      l = Math.min(l, band.l); t = Math.min(t, band.t);
      rr = Math.max(rr, band.r); b = Math.max(b, band.b);
    }
    const { sz, pt, ctx } = clipRects(el);
    return {
      // 尺寸口径：完整布局盒（可滚祖先不收缩）
      size: rect(Math.max(l, sz.l), Math.max(t, sz.t), Math.min(rr, sz.r), Math.min(b, sz.b)),
      // 绘制口径：再被可滚祖先的 scrollport 裁（相交判定用）
      paint: rect(Math.max(l, pt.l), Math.max(t, pt.t), Math.min(rr, pt.r), Math.min(b, pt.b)),
      ctx,
    };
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
    if (bx.size.w <= 1 || bx.size.h <= 1) continue; // 被祖先裁掉 ⇒ 不可点
    const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : '';
    // ★ 尺寸判定用**尺寸口径**（完整布局盒 + 命中带）
    if (bx.size.w < 44 || bx.size.h < 44) {
      small.push({ cls: cls.slice(0, 50), text: (el.textContent || '').trim().slice(0, 16), w: bx.size.w, h: bx.size.h });
    }
    items.push({ el, size: bx.size, paint: bx.paint, ctx: bx.ctx, cls: cls.slice(0, 44), text: (el.textContent || '').trim().slice(0, 12) });
  }
  // 命中区相交：「点控件的侧边命中隔壁」就是这里出来的
  // ★ 2026-11-28：**按「两个元素是不是在同一个滚动容器里」选框**
  //   · 同一个滚动容器（ctx 相同）⇒ 两者**一起平移** ⇒ 相对位置与滚动位置无关
  //     ⇒ 用**布局盒**判定（不会被 scrollport 裁没 ⇒ 首屏之下的真实重叠照样抓得到）。
  //   · 跨滚动容器 ⇒ 用**绘制区**判定：被裁的那个画不出 scrollport 之外
  //     ⇒ 与 scrollport 外的邻居永远撞不上（热点页 chip × 「来源 ⚙」的 8 对假阳性由此消掉）。
  const overlaps = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = items[i], B = items[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      const sameCtx = A.ctx === B.ctx;
      const a = sameCtx ? A.size : A.paint;
      const b = sameCtx ? B.size : B.paint;
      const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l);
      const oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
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
const INIT_BASE = `${fs.readFileSync(path.join(ROOT, '.tools', 'cdp-probe-session.js'), 'utf8')}
try{localStorage.setItem('onboarded-v2', JSON.stringify({data:true}));
localStorage.setItem('privacy-consent', JSON.stringify({data:{agreed:true,version:${JSON.stringify(legalConsentVersion)},time:Date.now()}}));}catch(e){}`;

/**
 * 晨报页的**日程种子**（2026-12-03）。
 *
 * 为什么要种：这个门禁一直跑「空数据页」——晨报没有任何日程/待办时，「今日日程」区块
 * 整块不渲染 ⇒ 里面的「设为习惯」等控件**根本没被量过**。实测该控件 46×18px（远低于 44），
 * 门禁却始终报「新增 0」：不是它合规，是它不存在。
 *
 * 只对 briefing 注入：其他页（日历等）种子会改变版面，等于把同一份基线换成另一套输入，
 * 容易把「与本次改动无关的旧缺陷」算进来。
 */
const PLAN_SEED = `try{
  var d=new Date(),p=function(n){return(n<10?'0':'')+n};
  var today=d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate());
  var at=function(h,m){return today+'T'+p(h)+':'+p(m)+':00'};
  localStorage.setItem('dailyPlanStore', JSON.stringify({data:{events:[
    {id:'tt-evt-1',title:'项目晨会',startTime:at(9,0),endTime:at(9,30),location:'3F 会议室 A',status:'confirmed',source:'manual',createTime:d.toISOString()},
    {id:'tt-evt-2',title:'产品评审：日程块改版与冲突排班',startTime:at(14,0),endTime:at(15,30),location:'线上 · 腾讯会议',status:'confirmed',source:'manual',createTime:d.toISOString()},
    {id:'tt-evt-3',title:'客户电话',startTime:at(18,30),endTime:at(19,0),status:'confirmed',source:'manual',createTime:d.toISOString()}
  ],todos:[
    {id:'tt-todo-1',title:'交周报',dueDate:today,status:'confirmed',source:'AI 新增'},
    {id:'tt-todo-2',title:'整理发票',status:'confirmed',source:'AI 新增'}
  ]}}));
}catch(e){}`;

/** 按页生成注入脚本：briefing 额外带日程种子 */
function initFor(page) {
  const file = path.join(os.tmpdir(), `touch-init-${process.pid}-${page.replace(/[^a-z0-9]/gi, '_')}.js`);
  fs.writeFileSync(file, page.indexOf('briefing') >= 0 ? INIT_BASE + PLAN_SEED : INIT_BASE);
  return file;
}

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
      '--init-script', initFor(page), '--dismiss-splash', '--expr', EXPR, '--wait', '3000',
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
    // 应用没起来（chrome-error 页 / 页面空白）⇒ 重试（CI 上 768 档偶发空白，
    // 单次 1.5s 等待不够；重试 3 次、间隔递增）。仍不行才跳过这个键。
    for (let attempt = 1; attempt <= 3 && out && (out.error || out.booted === false); attempt++) {
      await new Promise((r) => setTimeout(r, 1500 * attempt));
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

// 清掉本次为各页生成的注入脚本（按页生成，逐个删；失败无所谓，都在 tmp 里）
for (const page of PAGES) {
  try { fs.rmSync(initFor(page), { force: true }); } catch { /* ignore */ }
}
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
// 所有目标键都因「应用没起来」被跳过 ⇒ 没有任何测量，必须 SKIP(2)，
// 否则在无 dist 的 CI 变异任务里会输出 PASS，让变异用例变成 NOT-CAUGHT。
if (next.total === 0 && skipped > 0) {
  console.log(`SKIP：${skipped} 个键全部未测量（应用没起来），本次不做判定`);
  process.exit(2);
}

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
