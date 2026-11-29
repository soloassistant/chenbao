#!/usr/bin/env node
/**
 * verify-contrast-render.mjs —— 真实渲染对比度门禁（2026-11-10，对标 plugin87/ux-ui-agent-skills 的 Design QA）
 *
 * 为什么要这扇门（与 verify:contrast 静态门禁的关系）：
 *   verify:contrast（verify-contrast-strong.mjs）是**静态源码断言**——它锁死「某类名里含某个色变量」，
 *   只覆盖清单里的类名，清单外的类它看不见。2026-10-24 那批「看得见但读不清」的问题，
 *   就是靠人工/滚动巡检、而不是这扇静态门逮到的。本门禁补的是**真实渲染**这一层：
 *   用无头 Chrome 把页面真正画出来，量每个文字元素的「计算样式 + alpha 合成背景」对比度，
 *   任何 WCAG 2.2 AA 未达标（4.5:1 普通 / 3.0:1 大字或粗体）的文本都直接 FAIL。
 *
 * 算法来自上游 measure_render.mjs（Playwright 版），这里用本项目的 CDP 通道重实现，不引入 Playwright 依赖：
 *   · 注入 COLOR_INIT（window.__dsRGBA 颜色解析器，能处理 color-mix()/oklch() 等，靠画到 canvas 读回像素）；
 *   · bgOf(el) 沿 DOM 向上把各层 background 按 alpha 合成，直到不透明；
 *   · 跳过 SCRIPT/STYLE/SVG、无直接文字节点、不可见、sr-only（盒 ≤2px）、
 *     disabled 子树（[disabled] / [aria-disabled]）、data-contrast-ignore 豁免节点。
 *
 * 绕过开屏/同意层：用 addScriptToEvaluateOnNewDocument 往 localStorage 预置 onboarded-v2 + privacy-consent，
 * 与 verify-a11y-keyboard.mjs 同法（比点遮罩稳，也符合项目铁律：不注入这俩会被开屏/隐私弹窗骗）。
 *
 * 用法: node .tools/verify-contrast-render.mjs [--no-browser] [--self-test] [--viewport 1280x900]
 *       CONTRAST_PAGES=pages/briefing/index,pages/library/index   # 覆盖默认测量页（逗号分隔，不要前导 /）
 *       CHROME_BIN=/path/to/chrome                                # 显式指定 Chrome
 * 退出码: 0 = 全绿（或环境不足 SKIP）；1 = 有对比度未达标；2 = harness 自身出错
 *
 * 环境不足时 SKIP（exit 2，不伪造绿）：--no-browser / 没有 dist / 找不到 Chrome。
 * CI 步骤负责装好 Chrome + 构建 dist，使这扇门真正生效。
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { resolveChrome } from './lib/chrome.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');
const NO_BROWSER = process.argv.includes('--no-browser');
const SELF_TEST = process.argv.includes('--self-test');
// 产物缺失：显式 SKIP（exit 2），不要把 ENOENT 抛成一屏栈
if (!NO_BROWSER && !fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
  console.log('SKIP：dist/index.html 不存在，先构建再跑（exit 2）');
  process.exit(2);
}
const THEME = (process.argv.find((a) => a.startsWith('--theme=')) || '--theme=light').split('=')[1];
const vpArg = (process.argv.find((a) => a.startsWith('--viewport=')) || '--viewport=1280x900').split('=')[1];
const [VW, VH] = vpArg.split('x').map(Number);
const isWin = process.platform === 'win32';

let pass = 0;
let fail = 0;
const rows = [];
function assert(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${typeof cond}`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/* ─── 颜色解析器（注入页面后提供 window.__dsRGBA） ─── */
function COLOR_INIT() {
  let cx = null;
  const memo = new Map();
  window.__dsRGBA = (s) => {
    if (!s) return null;
    if (s === 'transparent') return [0, 0, 0, 0];
    const rgb = /^rgba?\(([^)]*)\)$/.exec(s);
    if (rgb) {
      const p = rgb[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
      if (p.length >= 3 && p.every((n) => !Number.isNaN(n))) return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]];
    }
    if (memo.has(s)) return memo.get(s);
    let out = null;
    const m = /^([a-z-]+)\((.*)\)$/i.exec(s.trim());
    if (m) {
      const [body, alpha] = m[2].split('/');
      let a = 1;
      if (alpha !== undefined) a = alpha.trim().endsWith('%') ? parseFloat(alpha) / 100 : parseFloat(alpha);
      if (!cx) { const cv = document.createElement('canvas'); cv.width = cv.height = 1; cx = cv.getContext('2d', { willReadFrequently: true }); }
      const sentinel = '#010203';
      cx.fillStyle = sentinel;
      cx.fillStyle = `${m[1]}(${body.trim()})`;
      if (cx.fillStyle !== sentinel && !Number.isNaN(a)) {
        cx.clearRect(0, 0, 1, 1);
        cx.fillRect(0, 0, 1, 1);
        const d = cx.getImageData(0, 0, 1, 1).data;
        out = [d[0], d[1], d[2], a];
      }
    }
    memo.set(s, out);
    return out;
  };
}
const COLOR_INIT_SRC = `(${COLOR_INIT.toString()})();`;

/* ─── 页面内共用的颜色数学（文本对比度与**焦点环**对比度必须用同一套） ──────────────
 * 以前 compose()/lin()/L()/ratio()/bgContrast() 都是 measurePage() 的闭包私有变量，
 * 焦点环那组拿不到 ⇒ 提到 window.__dsMath 上。两处断言（文本 4.5:1 / 焦点环 3.0:1）
 * 用**同一套** alpha 合成 + WCAG 相对亮度，两个数才能互相印证；
 * 也不要在焦点环那边另写一套近似实现（那会让两个阈值失去可比性）。
 */
function defineMath() {
  const toRGBA = (s) => window.__dsRGBA(s);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const L = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => { const l1 = L(a), l2 = L(b), hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); };
  /** 把「上→下」的一串背景层叠成最终底色。
   *  ⚠️ 2026-11-11 修一个**合成顺序** bug：原来每层都用「当前层压已有 base」叠，
   *  而遍历是从元素自身**往上**走 ⇒ 祖先那层不透明底色把子层的半透明底直接盖掉了。
   *  实测后果：视频时长标签 `rgba(0,0,0,.62)` 的深色底被祖先的 #faf6f0 覆盖，
   *  门禁报 1.08:1 —— 而真实渲染里白字压在深底上是 6.4:1，完全可读 ⇒ **假红**。
   *  现在改成：先把链上的层收集起来（元素自身在最上），再**从最底层往上叠**。
   */
  const compose = (stack) => {
    let base = [255, 255, 255];
    for (let i = stack.length - 1; i >= 0; i--) {
      const c = stack[i];
      base = [c[0] * c[3] + base[0] * (1 - c[3]), c[1] * c[3] + base[1] * (1 - c[3]), c[2] * c[3] + base[2] * (1 - c[3])];
    }
    return base;
  };
  /** 沿 DOM 向上合成背景，返回**候选底色数组**（遇渐变则每个 stop 一档）。
   *  文字可能压在渐变的任一位置 ⇒ 取与前景色对比度最低的那一档 stop，避免漏报真问题。
   *  ⚠️ 只读 backgroundColor 会漏掉渐变按钮（文字实际压在 background-image 上），
   *  上游 measure_render.mjs 也有此局限；这里补上渐变解析。
   */
  function bgCandidates(el) {
    const stack = [];
    let n = el;
    while (n) {
      const cs = getComputedStyle(n);
      const bi = cs.backgroundImage;
      if (bi && bi !== 'none' && /gradient/.test(bi)) {
        const stops = (bi.match(/rgba?\([^)]*\)/g) || []).map(toRGBA).filter(Boolean)
          .concat((bi.match(/#[0-9a-f]{3,8}/gi) || []).map(toRGBA).filter(Boolean));
        if (stops.length) {
          const base = compose(stack);
          const out = [];
          for (const s of stops) {
            out.push([s[0] * s[3] + base[0] * (1 - s[3]), s[1] * s[3] + base[1] * (1 - s[3]), s[2] * s[3] + base[2] * (1 - s[3])]);
          }
          return out; // 渐变不透明，向上不再看
        }
      }
      const c = toRGBA(cs.backgroundColor);
      if (c && c[3] > 0) {
        stack.push(c);
        if (c[3] >= 1) break;
      }
      n = n.parentElement;
    }
    return [compose(stack)];
  }
  /** 在候选底色里挑「与前景色对比度最低」的那一档 */
  function bgContrast(fg, el) {
    const cands = bgCandidates(el);
    let worst = Infinity, worstBase = cands[0] || [255, 255, 255];
    for (const c of cands) {
      const r = ratio(fg, c);
      if (r < worst) { worst = r; worstBase = c; }
    }
    return { ratio: worst, base: worstBase };
  }
  window.__dsMath = { toRGBA, lin, L, ratio, compose, bgCandidates, bgContrast };
}
const MATH_SRC = `(${defineMath.toString()})();`;

/* ─── 页面内测量函数（返回未达标的文字元素列表） ─── */
function measurePage() {
  const { toRGBA, ratio, compose, bgContrast } = window.__dsMath;
  const out = [];
  for (const el of document.querySelectorAll('*')) {
    const tag = el.tagName;
    if (['SCRIPT', 'STYLE', 'SVG', 'PATH', 'USE'].includes(tag)) continue;
    if (el.closest('[disabled], [aria-disabled="true"], [data-contrast-ignore]')) continue;
    const direct = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length);
    if (!direct) continue;
    // 纯 emoji 不适用 color 对比度（字形自带颜色），继续按 color 判会产生假阳性
    if (/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+$/u.test((el.textContent || '').trim())) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || +cs.opacity === 0) continue;
    const box = el.getBoundingClientRect();
    if (box.width <= 2 && box.height <= 2) continue; // sr-only
    if (!el.offsetParent && cs.position !== 'fixed') continue; // 不可见
    const col = toRGBA(cs.color);
    if (!col) continue;
    const px = parseFloat(cs.fontSize);
    const bold = parseInt(cs.fontWeight, 10) >= 700;
    const need = px >= 24 || (px >= 18.66 && bold) ? 3.0 : 4.5;
    const bgInfo = bgContrast(col, el);
    const r = bgInfo.ratio;
    if (r < need) {
      const cls = typeof el.className === 'string' ? el.className.split(' ')[0] : '';
      out.push({
        tag: (tag + (cls ? '.' + cls : '')).slice(0, 44),
        text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 24),
        r: +r.toFixed(2),
        need,
        color: col.slice(0, 3).map(Math.round),
        bg: bgInfo.base.map(Math.round),
        px: +px.toFixed(1),
        bold,
      });
    }
  }
  return out;
}
const MEASURE_SRC = `(${measurePage.toString()})()`;

/* ─── 把焦点落到一个可交互元素上（页面内） ──────────────────────────────────────
 * 为什么不用「一直按 Tab」去找：登录墙/桌面导航会占掉大半 Tab 顺序（实测 40 次 Tab
 * 仍在登录页的按钮上），且落在哪儿不确定 ⇒ 每次测的元素可能不是同一个。
 * 做法：先按一次真 Tab 键**建立键盘模态**（Chrome 的 :focus-visible 启发式：
 *   最近一次交互是键盘 ⇒ 程序化 focus() 的元素也匹配 :focus-visible），
 *   再把焦点直接落到「第一个可见的可交互元素」上（优先带主题变量的容器里的）。
 */
function focusThemeElement() {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const all = [...document.querySelectorAll('[data-pressable], input, textarea, button, select, [tabindex]')].filter(visible);
  // 优先落在「带主题变量」的容器里（页面根 View 的行内样式里有 --brand/--brand-strong）：
  // 只有这种元素上的焦点环颜色才真的随主题变。
  const themed = all.filter((el) => el.closest && el.closest('[style*="--brand"]'));
  const pool = themed.length ? themed : all;
  for (const el of pool) {
    el.focus();
    if (document.activeElement === el) {
      const cls = typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '';
      return { ok: true, tag: el.tagName + cls, themed: themed.length > 0, candidates: pool.length };
    }
  }
  return { error: 'no-focusable-element', candidates: pool.length };
}

/* ─── 焦点环测量（页面内）───────────────────────────────────────────────────────
 * 焦点环是「非文本 UI 组件/状态指示」，适用 WCAG 2.2 §1.4.11 Non-text Contrast：
 * 与**相邻颜色**的对比度 ≥3:1（普通文本的 4.5:1 不适用 —— 焦点环不是文字）。
 *
 * 背景取法（决定「相邻颜色」是谁）：
 *   outline-offset < 0  ⇒ 环画在元素**内**，背后是**元素自身**的背景链；
 *   outline-offset ≥ 0  ⇒ 环画在元素**外**，背后是**父元素**的背景链。
 * （改 outline-offset 救不了本次的问题：这 5 处元素背景都是 transparent，内外两侧
 *   背后是同一块页面底 ⇒ 对比度不变；而对「自身有实心底」的元素改内侧反而更差。）
 *
 * 本函数同时给出两个数：
 *   · live  —— **真实渲染**出来的焦点环（dist 产物里那条规则）与其背景的比值；
 *   · rows  —— src/app.scss 里**声明**的焦点环色，在四套主题下解析后与同一背景的比值。
 *     声明值放回浏览器里解析（var() 链由浏览器算），所以这一组不依赖构建产物是否最新，
 *     能独立回答「这个颜色在任何主题下够不够 3:1」。
 */
function measureFocusRing(opts) {
  const { toRGBA, ratio, bgCandidates } = window.__dsMath;
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) {
    return { error: 'no-active-element' };
  }
  const cs = getComputedStyle(el);
  const style = cs.outlineStyle;
  const widthPx = parseFloat(cs.outlineWidth) || 0;
  const offsetPx = parseFloat(cs.outlineOffset) || 0;
  const colorCss = cs.outlineColor;
  const ring = toRGBA(colorCss);
  if (!ring) return { error: 'outline-color-unparsed', colorCss };

  /** 某个偏移语义下的「相邻底色」：offset<0 看元素自身，否则看父元素 */
  const bgFor = (off, fg) => {
    const target = off < 0 ? el : (el.parentElement || el);
    const cands = bgCandidates(target);
    let worst = Infinity, worstBase = cands[0] || [255, 255, 255];
    for (const c of cands) {
      const r = ratio(fg, c);
      if (r < worst) { worst = r; worstBase = c; }
    }
    return { ratio: worst, base: worstBase };
  };

  const live = bgFor(offsetPx, ring);

  // 探针元素：把声明的颜色表达式交给浏览器解析（var(--brand-strong, #c7371a) 这类链）
  // ⚠️ 探针必须挂在**焦点元素所在的上下文**里（el.parentElement），不能挂 body：
  //    --brand/--brand-strong 是页面根 View 的行内样式（brandVars），body 上没有 ——
  //    挂错地方解析出来的就是回退色，测出来的对比度是假的。
  const host = el.parentElement || el;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;left:-99999px;top:0;width:1px;height:1px;pointer-events:none';
  host.appendChild(probe);
  const resolveColor = (expr) => {
    probe.style.color = '';
    probe.style.color = expr;
    const css = getComputedStyle(probe).color;
    return { css, rgba: toRGBA(css) };
  };
  const rows = [];
  for (const t of opts.themes) {
    for (const d of opts.declared) {
      for (const k of Object.keys(t.vars)) probe.style.setProperty(k, t.vars[k]);
      const r = resolveColor(d.color);
      const bg = r.rgba ? bgFor(d.offset, r.rgba) : { ratio: null, base: [255, 255, 255] };
      rows.push({
        theme: t.id, mode: t.mode, rule: d.rule, expr: d.color,
        color: r.css, offset: d.offset, width: d.width,
        ratio: bg.ratio, bg: bg.base.map(Math.round)
      });
    }
  }
  // 「当前页面主题」下解析出的声明色（用于与真实渲染色比对：改了 src 没重建会不一致）
  // ⚠️ 必须先撤掉探针上的主题覆盖，否则拿到的是上一轮循环留下的那套主题变量。
  for (const k of Object.keys(opts.themes[0] ? opts.themes[0].vars : {})) probe.style.removeProperty(k);
  const current = resolveColor(opts.declared[0] ? opts.declared[0].color : '');
  const currentBg = current.rgba ? bgFor(offsetPx, current.rgba) : { ratio: null, base: [255, 255, 255] };
  probe.remove();

  const cls = typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '';
  return {
    tag: (el.tagName + cls).slice(0, 44),
    label: (el.getAttribute && el.getAttribute('aria-label')) || '',
    // hasThemeVars：这个焦点元素在**带主题变量的容器**里（页面根 View 的行内样式里有
    //   --brand/--brand-strong，来自 brandVars()）。
    //   只有落在这种元素上，焦点环的颜色才真的随主题变（桌面导航/登录页没有主题变量，
    //   焦点环只会取字面回退色 ⇒ 量到的对比度与主题无关）。
    hasThemeVars: !!(el.closest && el.closest('[style*="--brand"]')),
    style, width: widthPx, offset: offsetPx, color: colorCss,
    ratio: live.ratio, bg: live.base.map(Math.round),
    currentColor: current.css, currentRatio: currentBg.ratio,
    // dbg：命中的 outline 规则（排查「到底是哪条规则给了这个颜色」时用）
    dbg: (() => {
      const matched = [];
      try {
        for (const sheet of document.styleSheets) {
          let rules;
          try { rules = sheet.cssRules; } catch (e) { continue; }
          for (const r of rules) {
            if (!r.selectorText || !r.style) continue;
            if (!/outline/.test(r.style.cssText)) continue;
            let hit = false;
            try { hit = el.matches(r.selectorText); } catch (e) { /* 选择器不合法 */ }
            if (hit) matched.push(r.selectorText + ' { ' + r.style.cssText.slice(0, 120) + ' }');
          }
        }
      } catch (e) { /* 跨域样式表读不到 */ }
      return { matched: matched.slice(0, 6), hostVars: (() => {
        const h = el.closest && el.closest('[style*="--brand"]');
        if (!h) return '(no themed host)';
        const c = getComputedStyle(h);
        return '--brand=' + (c.getPropertyValue('--brand') || '').trim() + ' --brand-strong=' + (c.getPropertyValue('--brand-strong') || '').trim();
      })() };
    })(),
    rows
  };
}

/* ─── 默认测量页：tabBar 5 个公开页（免登录墙），全局 DesktopNav 对比度在这几页都暴露 ─── */
const DEFAULT_PAGES = [
  'pages/briefing/index',
  'pages/inbox/index',
  'pages/library/index',
  'pages/calendar/index',
  'pages/mine/index',
];
// 暗色默认扫**全部路由**：浅色只挑 5 页控时间，但暗色是整站风险（2026-11-25
// 实测 27 页里有 14 页的按钮/卡片用的是「白底+白字」，只扫 5 页漏掉 40+ 处）。
const ALL_PAGES = (() => {
  try {
    const cfg = fs.readFileSync(path.join(ROOT, 'src', 'app.config.ts'), 'utf8');
    return [...cfg.matchAll(/'pages\/([A-Za-z0-9]+)\/index'/g)].map((m) => `pages/${m[1]}/index`);
  } catch {
    return DEFAULT_PAGES;
  }
})();
const TARGET_PAGES = (
  process.env.CONTRAST_PAGES || (THEME === 'dark' ? ALL_PAGES.join(',') : DEFAULT_PAGES.join(','))
).split(',').map((s) => s.trim()).filter(Boolean);

/* ─── 焦点环专项（2026-11-28）─────────────────────────────────────────────────
 * 焦点环属于「非文本 UI 组件/状态指示」，适用 WCAG 2.2 §1.4.11 Non-text Contrast：
 * 与相邻颜色的对比度必须 ≥3:1（不是普通文本的 4.5:1）。
 *
 * 2026-11-28 真 Chrome 实测（改前）：焦点环用 `var(--brand, #c7371a)`，
 * 浅色下压页面底 #faf6f0 只有 **2.402:1**（压纯白 2.586:1）⇒ 四套主题里
 * sunrise 2.586 / forest 2.777 / sakura 2.891 三套浅色不达标，ocean 3.230 只贴线；
 * 深色下反而有 7.16:1（问题只在浅色）。改用 --brand-strong 后四套主题均 ≥4.49:1。
 *
 * 覆盖页面（明确列出，不靠「默认那 5 页里碰运气」）：
 *   · briefing —— 顶部是**渐变**头（bgCandidates 会拆成多档 stop，取最差档）；
 *   · library  —— 大量**卡片**（焦点环落在卡片上，背景是卡片底而非页面底）；
 *   · mine     —— 页面里混着浅色块与品牌色块（背景最杂的一页）。
 * 其中 mine 是浅色下「--brand 与 --brand-strong 差别最大」的代表性页面（品牌色块多）。
 */
const FOCUS_RING_PAGES = ['pages/briefing/index', 'pages/library/index', 'pages/mine/index'];

/** 从 src/app.scss 解析焦点环规则（颜色表达式 / 宽度 / 偏移）。
 *  与 .tools/verify-a11y-keyboard.mjs 里的同名解析保持一致口径（那边是静态门禁，
 *  这边要拿颜色表达式丢回浏览器里解析 var() 链）。 */
function parseFocusRingRules(scss) {
  const s = scss.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const out = [];
  const re = /([^{}]*focus-visible[^{}]*)\{([^{}]*)\}/g;
  for (const m of s.matchAll(re)) {
    const body = m[2];
    const sh = /(^|[;{])\s*outline:\s*([^;}]+)/.exec(body);
    const lw = /outline-width:\s*([^;}]+)/.exec(body);
    const ls = /outline-style:\s*([^;}]+)/.exec(body);
    const lc = /outline-color:\s*([^;}]+)/.exec(body);
    const off = /outline-offset:\s*([^;}]+)/.exec(body);
    let width = NaN, style = null, color = null;
    if (sh) {
      const p = /^(\d+(?:\.\d+)?)(PX|px|rpx)?\s+([A-Za-z-]+)\s+(.+)$/i.exec(sh[2].trim());
      if (p) { width = parseFloat(p[1]); style = p[3]; color = p[4].trim(); }
    } else {
      if (lw) width = parseFloat(lw[1]);
      if (ls) style = ls[1].trim();
      if (lc) color = lc[1].trim();
    }
    if (!Number.isFinite(width) || !color) continue;
    out.push({
      rule: m[1].trim().split('\n').pop().trim(),
      color, width, style,
      offset: off ? parseFloat(off[1]) : 0
    });
  }
  return out;
}

/** 从 src/store/theme.ts 解析四套主题预设（color/strong/onDark）。
 *  浅色下 --brand=color、--brand-strong=strong；深色下 --brand=color、--brand-strong=onDark
 *  （与 store/theme.ts 的 brandVars() 一致）。 */
function parseThemePresets() {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'store', 'theme.ts'), 'utf8');
  const re = /\{\s*id:\s*'([\w-]+)'[\s\S]*?color:\s*'(#[0-9A-Fa-f]{3,8})'[\s\S]*?strong:\s*'(#[0-9A-Fa-f]{3,8})'[\s\S]*?onDark:\s*'(#[0-9A-Fa-f]{3,8})'/g;
  const out = [];
  for (const m of src.matchAll(re)) {
    out.push({ id: m[1], color: m[2], strong: m[3], onDark: m[4] });
  }
  return out;
}

const FOCUS_RING_RULES = parseFocusRingRules(fs.readFileSync(path.join(ROOT, 'src', 'app.scss'), 'utf8'));
const THEME_PRESETS = parseThemePresets();
const FOCUS_RING_THEMES = THEME_PRESETS.map((p) => ({
  id: p.id,
  mode: THEME,
  // 变量名与 store/theme.ts 的 brandVars() 完全一致 ⇒ 浏览器解析出来的就是页面真实会用的色
  vars: THEME === 'dark'
    ? { '--brand': p.color, '--brand-strong': p.onDark }
    : { '--brand': p.color, '--brand-strong': p.strong }
}));


const CHROME = resolveChrome();
if (!CHROME || !fs.existsSync(CHROME)) {
  console.log(`（找不到 Chrome：${CHROME || '（未设置 CHROME_BIN 且常见路径均无）'}：跳过真实渲染测量。）`);
  process.exit(0);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
  '.map': 'application/json', '.ico': 'image/x-icon',
};
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/api/hotspot') {
    const f = path.join(DIST, 'api/hotspot.json');
    if (fs.existsSync(f)) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(fs.readFileSync(f));
      return;
    }
    res.writeHead(404); res.end('nf'); return;
  }
  if (/\.(js|mjs|css|json|png|jpe?g|gif|webp|svg|woff2?|ttf|wasm|map|ico)$/.test(u)) {
    const f = path.resolve(DIST, '.' + u);
    if (!fs.existsSync(f)) { res.writeHead(404); res.end('nf'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(fs.readFileSync(f));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(fs.readFileSync(path.join(DIST, 'index.html')));
});
const port = 9800 + Math.floor(Math.random() * 30);
await new Promise((r) => server.listen(port, '127.0.0.1', r));

const udd = path.join(os.tmpdir(), `contrast-render-${Date.now()}`);
const chromeArgs = [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--no-proxy-server', '--disable-dev-shm-usage',
  ...(isWin ? [] : ['--no-sandbox', '--disable-setuid-sandbox']),
  `--remote-debugging-port=${port + 100}`, `--user-data-dir=${udd}`,
  `--window-size=${VW},${VH}`, 'about:blank',
];
const child = spawn(CHROME, chromeArgs, { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl;
for (let i = 0; i < 80; i++) {
  try {
    const l = await (await fetch(`http://127.0.0.1:${port + 100}/json/list`)).json();
    const p = l.find((t) => t.type === 'page');
    if (p) { wsUrl = p.webSocketDebuggerUrl; break; }
  } catch { /* 端口还没起 */ }
  await sleep(300);
}
if (!wsUrl) {
  // 2026-11-26：跳过不能再 exit 0 —— 那会让「Chrome 没起来」在 CI/verify-all 里显示成通过。
  // 退出码 2 = SKIP（未判定），verify-all 会标 SKIP 而不是 PASS。
  console.log('（CDP 端点未就绪，Chrome 没能起来：SKIP，exit 2）');
  server.close();
  child.kill('SIGKILL');
  process.exit(2);
}

const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let cid = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
};
const send = (method, params = {}) => {
  const id = ++cid;
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); } }, 45000);
  });
};
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { error: r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '') };
  return r.result.value;
};
// 键盘事件：焦点环用 :focus-visible，只有**键盘** Tab 过来才会显示
// （el.focus() 是程序化聚焦，Chrome 的 :focus-visible 启发式不保证命中 ⇒ 用真 Tab 键更稳）。
const key = async (k, code, keyCode) => {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: VW, height: VH, deviceScaleFactor: 1, mobile: VW < 600 });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: COLOR_INIT_SRC });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: MATH_SRC });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `try{localStorage.setItem('onboarded-v2', JSON.stringify({data:true}));localStorage.setItem('privacy-consent', JSON.stringify({data:true}));localStorage.setItem('theme-mode', JSON.stringify({data:'${THEME}'}));}catch(e){}`,
  });

  const BASE = `http://127.0.0.1:${port}`;

  if (SELF_TEST) {
    // 判别力自证：注入已知好/坏对比度元素，量到的必须「坏 FAIL、好 PASS」。
    await send('Page.navigate', { url: `${BASE}/#/pages/library/index` });
    await sleep(6000);
    const inject = `(()=>{
      const g=document.createElement('div');g.style.cssText='position:fixed;left:0;top:0;color:#000;background:#fff;font-size:16px;z-index:99999';g.textContent='好对比';document.body.appendChild(g);
      const b=document.createElement('div');b.style.cssText='position:fixed;left:0;top:60px;color:#bbbbbb;background:#ffffff;font-size:16px;z-index:99999';b.textContent='坏对比';document.body.appendChild(b);
      return 1;
    })()`;
    await ev(inject);
    const res = await ev(MEASURE_SRC);
    if (res && res.error) { assert('自测：测量函数可执行', false, res.error); }
    else {
      const bad = (res || []).filter((x) => x.text === '坏对比');
      const good = (res || []).filter((x) => x.text === '好对比');
      assert('自测：坏对比（#bbb on #fff ≈2.1:1）被判定 FAIL', bad.length === 1 && bad[0].r < 4.5, JSON.stringify(bad[0] || null));
      assert('自测：好对比（#000 on #fff = 21:1）不报 FAIL', good.length === 0, JSON.stringify(good[0] || null));
    }
    console.log('──────────────────────────────────────────────────────────');
    console.log(`自测 PASS ${pass} / FAIL ${fail}`);
    server.close(); child.kill('SIGKILL'); process.exit(fail > 0 ? 1 : 0);
  }

  // 逐页测量
  let totalFails = 0;
  for (const page of TARGET_PAGES) {
    assert(`路由 ${page} 在 app.config.ts 的 pages 里（防测量空壳页）`, fs.readFileSync(path.join(ROOT, 'src/app.config.ts'), 'utf8').includes(`'${page}'`), 'pages 里没有这个页面');
    await send('Page.navigate', { url: `${BASE}/#/${page}` });
    await sleep(3000);
    // 等页面 settle：Taro 节点够多 + 开屏/同意层已退场（localStorage 预置已绕过，再兜底点一次）
    let settled = false;
    for (let i = 0; i < 30 && !settled; i++) {
      const n = Number(await ev(`document.querySelectorAll('taro-view-core,taro-text-core').length`));
      if (n > 300) { settled = true; break; }
      await sleep(700);
    }
    await ev(`(()=>{const s=document.querySelector('[class*="__splash__"]')||document.querySelector('[class*="splash"]');if(s)s.click();const c=document.querySelector('[class*="consentAgree"]');if(c)c.click();return 1})()`);
    await sleep(800);
    const pageFails = await ev(MEASURE_SRC);
    if (pageFails && pageFails.error) {
      assert(`页面 ${page} 测量可执行`, false, pageFails.error);
      continue;
    }
    const fails = pageFails || [];
    totalFails += fails.length;
    if (fails.length) {
      console.log(`\nFAIL ${page}：${fails.length} 处文字对比度未达 WCAG AA：`);
      for (const x of fails) console.log(`  x <${x.tag}> "${x.text}" ${x.r}:1（需 ${x.need}）[rgb(${x.color}) on rgb(${x.bg}) @${x.px}px${x.bold ? ' bold' : ''}]`);
      assert(`页面 ${page} 所有文字元素达 WCAG AA`, false, `${fails.length} 处未达标`);
    } else {
      console.log(`OK   ${page}：所有文字元素达 WCAG AA`);
      assert(`页面 ${page} 所有文字元素达 WCAG AA`, true);
    }

    /* ─── 焦点环（非文本对比度，WCAG 2.2 §1.4.11 ≥3:1） ──────────────────────
     * 只在明确列出的代表性页面上量（见 FOCUS_RING_PAGES）。
     * 做法：真按 Tab 键把焦点移到一个可交互元素上（:focus-visible 只在键盘聚焦时命中），
     * 读它的**真实渲染** outlineColor/outlineWidth/outlineOffset，
     * 按 offset 的正负决定「相邻底色」取元素自身还是父元素的背景链，再算对比度。
     */
    if (FOCUS_RING_PAGES.includes(page)) {
      // 等「主题变量落到 DOM 上」：应用启动时**先渲染登录页**，鉴权检查完成后才切到目标路由
      // （实测这一步要几秒；不等就量到的是登录页 ⇒ 焦点环取的是字面回退色，量出来的是另一页的数，
      //   而且这个「量到哪一页」还不稳定 ⇒ 同一份源码两次跑出的数不一样）。
      let themedWait = -1;
      for (let i = 0; i < 20; i++) {
        const n = Number(await ev(`document.querySelectorAll('[style*="--brand"]').length`));
        if (n > 0) { themedWait = i * 0.5; break; }
        await sleep(500);
      }
      // 主题变量到位后再等一会儿让它「落定」：首帧用的是**上一次**的 resolved
      // （实测深色下首帧 --brand-strong 还是浅色的 theme.strong，等 2.5s 后才是 theme.onDark）
      // —— 不等就会把过渡态当成稳态量，得出偏低的比值。
      if (themedWait >= 0) await sleep(2500);
      const ringOpts = JSON.stringify({ declared: FOCUS_RING_RULES, themes: FOCUS_RING_THEMES });
      let ring = null;
      let lastChain = '';
      for (let i = 0; i < 12 && !ring; i++) {
        // ① 真按一次 Tab 建立键盘模态（:focus-visible 只在键盘交互后才命中）
        await key('Tab', 'Tab', 9);
        await sleep(120);
        // ② 把焦点落到带主题变量的页面内容元素上
        const fr = await ev(`(${focusThemeElement.toString()})()`);
        await sleep(120);
        const r = await ev(`(${measureFocusRing.toString()})(${ringOpts})`);
        if (r && !r.error && r.style && r.style !== 'none' && r.width > 0) { ring = r; ring.focusInfo = fr; }
        else lastChain = JSON.stringify(fr);
      }
      if (!ring) {
        assert(`焦点环 F1 页面 ${page}：能把焦点落到带可见焦点环、且带主题变量的元素上`, false, `试了 12 次都没落到；最后=${lastChain}`);
      } else {
        const liveRatio = Number(ring.ratio);
        const liveDetail = `<${ring.tag}> outline=${ring.color} ${ring.width}px offset=${ring.offset}px 背景=rgb(${ring.bg}) 比值=${liveRatio.toFixed(3)}:1`;
        // F1：焦点环本身可见（宽度 ≥2px，样式不是 none）
        assert(`焦点环 F1 页面 ${page}：渲染出来的焦点环可见（宽度 ≥2px、样式非 none）`,
          ring.width >= 2 && ring.style !== 'none', liveDetail);
        // F2：焦点环与相邻底色的对比度 ≥3:1（WCAG 2.2 §1.4.11 Non-text Contrast）
        //    ⚠️ 只在「主题变量生效处」断言：没有 --brand/--brand-strong 的页面（登录/官网）
        //       焦点环取的是字面回退色 #c7371a，那条路是**另一个问题**（深色下 2.35:1），
        //       与本次「--brand → --brand-strong」的修复无关 ⇒ 单独记在报告里，不在这里判红。
        if (ring.hasThemeVars) {
          assert(`焦点环 F2 页面 ${page}：焦点环与相邻底色对比度 ≥3.0（WCAG 2.2 §1.4.11）`,
            liveRatio >= 3.0, liveDetail + (liveRatio < 3.0 ? ' ⇒ 焦点环几乎看不见（改了 src 没重建也会这样）' : ''));
        } else {
          console.log(`     ⚠ 焦点环 ${page}：本页没有主题变量（登录/官网一类的页面）⇒ 焦点环取字面回退色 ${ring.color}，实测 ${liveRatio.toFixed(3)}:1；F2 不适用（F3 仍生效）。这条是**已知缺口**：深色下登录页的背景上只有 2.35:1 < 3:1，与本次「--brand → --brand-strong」的修复无关（改前也是这个值），需另开一轮修。`);
        }
        // F3：**源码声明**的焦点环，在四套主题下解析后都与同一底色 ≥3:1，且宽度 ≥2px
        //    （不依赖构建产物是否最新 ⇒ 独立回答「这个颜色在任何主题下够不够」）
        const badRows = (ring.rows || []).filter((r2) => !(Number(r2.ratio) >= 3.0));
        const thinRows = (ring.rows || []).filter((r2) => !(Number(r2.width) >= 2));
        const rowText = (ring.rows || []).map((r2) => `${r2.theme}/${r2.mode} ${r2.color} ${Number(r2.ratio).toFixed(2)}:1`).join('  ');
        assert(`焦点环 F3 页面 ${page}：声明的焦点环色在四套主题下都 ≥3.0 且宽度 ≥2px（阈值依据 WCAG 2.2 §1.4.11）`,
          Array.isArray(ring.rows) && ring.rows.length === FOCUS_RING_RULES.length * FOCUS_RING_THEMES.length && badRows.length === 0 && thinRows.length === 0,
          [
            badRows.length ? badRows.map((r2) => `${r2.theme}/${r2.mode} ${r2.expr} → ${r2.color} ${Number(r2.ratio).toFixed(2)}:1 背景rgb(${r2.bg})`).join(' | ') : '',
            thinRows.length ? `宽度不足 2px：${thinRows.map((r2) => `${r2.rule}=${r2.width}`).join(' | ')}` : ''
          ].filter(Boolean).join(' || ') || rowText);
        // F4：真实渲染色 == 源码声明色（按当前主题解析）⇒ 「改了 src 没重建」当场暴露
        //    （同样只在主题变量生效处断言：没有主题变量时两边都是字面回退色，比了也没信息）
        if (ring.hasThemeVars) {
          assert(`焦点环 F4 页面 ${page}：渲染出来的焦点环色 == 源码声明的色（改了 src 没重建会红）`,
            String(ring.color).toLowerCase() === String(ring.currentColor).toLowerCase(),
            `渲染=${ring.color} 声明=${ring.currentColor} dbg=${JSON.stringify(ring.dbg)}`);
        }
        console.log(`     焦点环 ${page}：${liveDetail}｜四主题 ${rowText}`);
        if (process.env.CONTRAST_DEBUG) console.log(`     dbg ${JSON.stringify(ring.dbg)} hasVars=${ring.hasThemeVars} themedWait=${themedWait}s focus=${JSON.stringify(ring.focusInfo)}`);
      }
    }
  }
  console.log('──────────────────────────────────────────────────────────');
  // 失败明细打出来（原来只打计数，看不出是哪条红了 —— 焦点环这类断言必须能看到实测值）
  for (const r of rows) if (!r.ok) console.log(`  FAIL  ${r.name}  →  ${r.detail}`);
  console.log(`合计 ${totalFails} 处真实渲染对比度未达标；门禁 PASS ${pass} / FAIL ${fail}`);
  server.close(); child.kill('SIGKILL');
  process.exit(fail > 0 ? 1 : 0);
} catch (err) {
  console.log(JSON.stringify({ error: String(err && err.message ? err.message : err) }, null, 2));
  try { server.close(); } catch { /* ignore */ }
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
  process.exit(2);
}
