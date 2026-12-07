#!/usr/bin/env node
/**
 * verify-ui-states —— 「失败被伪装成空数据 / 界面状态缺失」专项静态门禁（2026-11-29）
 *
 * 防的是什么（八条**实测确认**的缺陷，不是审美问题）：
 *
 *   ① P1 报告页把失败伪装成「0 项」
 *      `apiGetBriefing()` 异常被 catch 吞掉（只 console.warn），events/todos 留空数组后
 *      照常渲染「完成待办 0 项 / 日程项数 0 项」。H5 走本地 mock 几乎不失败，
 *      但**小程序端走云函数会失败** ⇒ 与本仓 U-05「不能把失败伪装成空数据」同类。
 *      要求：失败与「真的是 0」走不同分支，且失败态有**可点的重试**。
 *
 *   ② P1 英文界面漏中文（IntelGroupCard 来源/分享、intelGroups 组标题、
 *      categoryLabel 缺「热榜」、learn 课程名没有英文名）
 *
 *   ③ P1 briefing 两个纯图标按钮（🔍 / 🔄）缺 aria-label
 *      ⇒ 运行时从 textContent 取名，实测 DOM 是 aria-label="🔍"，读屏念的是 emoji。
 *
 *   ④ P1 library 文章图 CLS + 无失败占位
 *      （widthFix + 只有 width:100% 的 class ⇒ 加载前 0 高、加载后跳；且无 onError/alt）
 *
 *   ⑤ P2 另外几处裸 `<Image>` 无失败占位（inbox / sport×3 / AiAssistant / Splash）
 *
 *   ⑥ P2 ledgerImport 无「正在导入」阶段与进度，且逐条失败**静默跳过**（部分失败被吞）
 *
 *   ⑦ P2 search / questionBankImport 的失败只靠 toast（1.5s 后消失、无重试入口）
 *
 *   ⑧ P2 briefing 🔄 刷新无 in-flight 守卫（可连点并发触发多个 apiGetBriefing）
 *
 * 门禁只做**静态断言**（读源码，不启动浏览器）：真实渲染效果（CLS 数值、读屏朗读）
 * 未在真机验证，见交付报告的诚实性声明。
 *
 * 用法：
 *   node .tools/verify-ui-states.mjs                # 跑全部断言
 *   node .tools/verify-ui-states.mjs --root=<dir>   # 对着另一份源码树跑（判别力自证用）
 *
 * 退出码：0 = 全部 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const rootArg = process.argv.find((a) => a.startsWith('--root='));
const ROOT = rootArg ? path.resolve(rootArg.slice('--root='.length)) : path.resolve(HERE, '..');

const FILES = {
  app: 'src/app.tsx',
  report: 'src/pages/report/index.tsx',
  search: 'src/pages/search/index.tsx',
  qbImport: 'src/pages/questionBankImport/index.tsx',
  ledgerImport: 'src/pages/ledgerImport/index.tsx',
  briefing: 'src/pages/briefing/index.tsx',
  library: 'src/pages/library/index.tsx',
  libraryScss: 'src/pages/library/index.module.scss',
  inbox: 'src/pages/inbox/index.tsx',
  sport: 'src/pages/sport/index.tsx',
  intelCard: 'src/components/IntelGroupCard/index.tsx',
  aiAssistant: 'src/components/AiAssistant/index.tsx',
  splash: 'src/components/Splash/index.tsx',
  safeImage: 'src/components/SafeImage/index.tsx',
  emptyState: 'src/components/EmptyState/index.tsx',
  intelGroups: 'src/utils/intelGroups.ts',
  categoryLabel: 'src/utils/categoryLabel.ts',
  learnData: 'src/data/learn.ts',
  learnPage: 'src/pages/learn/index.tsx',
  langZh: 'src/store/language.ts',
  langEn: 'src/store/language.en.ts',
  cloudSync: 'src/services/cloudSync.ts',
  prefs: 'src/pages/prefs/index.tsx',
  vaultModal: 'src/components/VaultImportModal/index.tsx',
  marketSim: 'src/utils/marketSim.ts',
  quotes: 'src/utils/quotes.ts'
};

/* ------------------------------------------------------------------ */
/* 断言框架                                                            */
/* ------------------------------------------------------------------ */
let pass = 0;
const failures = [];

function ok(cond, msg, detail = '') {
  if (cond === true) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    failures.push(`${msg}${detail ? ` → ${detail}` : ''}`);
    console.log(`  ✗ ${msg}${detail ? ` → ${detail}` : ''}`);
  }
}

/** 读文件；不存在返回 null（由调用方断言成 FAIL，而不是崩掉整门禁） */
function read(rel) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8');
}

/**
 * 去掉注释（字符串保留）。
 * **必须剥注释**：本仓的中文注释里会写「来源：X」「分享」这类字面量，
 * 不剥就会把「注释里提过」当成「代码里有」——那是假绿。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && n === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === '"' || c === "'" || c === '`') { state = c; out += c; i++; continue; }
      out += c; i++; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; } else out += ' ';
      i++; continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { state = 'code'; out += '  '; i += 2; continue; }
      out += c === '\n' ? '\n' : ' ';
      i++; continue;
    }
    if (c === '\\') { out += c + (src[i + 1] || ''); i += 2; continue; }
    if (c === state) { state = 'code'; out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}

/** 从 openIdx（必须是 '(' / '{' / '['）开始找配对的结束符下标 */
function matchBracket(src, openIdx) {
  const open = src[openIdx];
  const close = open === '(' ? ')' : open === '{' ? '}' : ']';
  let depth = 0;
  let quote = null;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 取出「包含 needle 的那个 JSX 开标签」原文。
 * 从 needle 往前找最近的 `<Tag`，再往后扫到标签结束（跳过属性值里的引号与花括号）。
 */
function findEnclosingTag(code, needle, tagName) {
  const at = code.indexOf(needle);
  if (at < 0) return null;
  const start = code.lastIndexOf('<' + tagName, at);
  if (start < 0) return null;
  let i = start + 1 + tagName.length;
  let depth = 0;
  let quote = null;
  while (i < code.length) {
    const c = code[i];
    if (quote) {
      if (c === '\\') { i += 2; continue; }
      if (c === quote) quote = null;
      i++; continue;
    }
    if (c === '"' || c === "'" || c === '`') { quote = c; i++; continue; }
    if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    else if (c === '>' && depth === 0) return code.slice(start, i + 1);
    i++;
  }
  return null;
}

/** 列出所有 `<Tag ...>` 开标签（同一标签可能有很多处） */
function allTags(code, tagName) {
  const out = [];
  const re = new RegExp('<' + tagName + '(?=[\\s/>])', 'g');
  let m;
  while ((m = re.exec(code))) {
    const start = m.index;
    let i = start + 1 + tagName.length;
    let depth = 0;
    let quote = null;
    let closed = false;
    while (i < code.length) {
      const c = code[i];
      if (quote) {
        if (c === '\\') { i += 2; continue; }
        if (c === quote) quote = null;
        i++; continue;
      }
      if (c === '"' || c === "'" || c === '`') { quote = c; i++; continue; }
      if ('{[('.includes(c)) depth++;
      else if ('}])'.includes(c)) depth--;
      else if (c === '>' && depth === 0) { out.push(code.slice(start, i + 1)); closed = true; break; }
      i++;
    }
    if (!closed) break;
    re.lastIndex = i;
  }
  return out;
}

/**
 * 列出所有 `<Tag ...>…</Tag>` **元素**（含子内容）。
 * 为什么要子内容：图标按钮的识别特征（🔍 / 🔄）在**标签之间**，
 * 只看开标签认不出是哪个按钮。
 */
function elements(code, tagName) {
  const out = [];
  for (const open of allTags(code, tagName)) {
    const at = code.indexOf(open);
    if (at < 0) continue;
    const closeTag = `</${tagName}>`;
    const end = code.indexOf(closeTag, at + open.length);
    if (end < 0) continue;
    out.push({ open, inner: code.slice(at + open.length, end), start: at });
  }
  return out;
}

/**
 * 找出「条件里带 loadError、真分支里渲染 marker」的那个三元表达式，
 * 返回 { cond, trueText, falseText }。
 *
 * 为什么用「找三元」而不是「找某段字符串」：错误态必须与数字行**互斥**，
 * 只有把真分支整段抠出来，才能断言「真分支里没有 numRow(」，
 * 也才能断言「假分支里才有 numRow(」——这才是「失败 ≠ 0 项」的结构性证据。
 */
function findErrorTernary(code, stateName, marker = 'EmptyState') {
  const re = new RegExp(stateName, 'g');
  let m;
  while ((m = re.exec(code))) {
    const seg = code.slice(m.index, m.index + 320);
    const qRel = seg.indexOf('?');
    if (qRel < 0) continue;
    const qIdx = m.index + qRel;
    let j = qIdx + 1;
    while (j < code.length && /\s/.test(code[j])) j++;
    if (code[j] !== '(') continue;
    const close = matchBracket(code, j);
    if (close < 0) continue;
    const trueText = code.slice(j, close + 1);
    if (!trueText.includes(marker)) continue;
    // 假分支：从 close 之后的 ':' 到配对的 ')' 之后
    let k = close + 1;
    while (k < code.length && /\s/.test(code[k])) k++;
    if (code[k] !== ':') continue;
    k++;
    while (k < code.length && /\s/.test(code[k])) k++;
    let falseText = '';
    if (code[k] === '(') {
      const close2 = matchBracket(code, k);
      if (close2 < 0) continue;
      falseText = code.slice(k, close2 + 1);
    } else {
      falseText = code.slice(k, k + 400);
    }
    return { cond: code.slice(m.index, qIdx), trueText, falseText, index: m.index };
  }
  return null;
}

/**
 * 找出「以 stateName 为条件的 JSX 三元渲染块」及其后续区域。
 * 返回 null = 界面上**没有**这个常驻块（只 toast 的话就是 null）。
 *
 * 为什么用「JSX 条件块」而不是「有没有这个 state」：
 * 「有 state 但没渲染」= 失败照样看不见 ⇒ 门禁必须盯**渲染点**。
 */
function jsxConditionalRegion(code, stateName) {
  const re = new RegExp(stateName + '\\s*\\?\\s*\\(');
  const m = re.exec(code);
  if (!m) return null;
  return { start: m.index, region: code.slice(m.index, m.index + 900) };
}

/* ------------------------------------------------------------------ */
/* 读源码                                                              */
/* ------------------------------------------------------------------ */
const src = {};
const code = {};
for (const [key, rel] of Object.entries(FILES)) {
  const raw = read(rel);
  src[key] = raw;
  code[key] = raw === null ? null : stripComments(raw);
}
const has = (k) => code[k] !== null;
const codeHas = (k, re) => code[k] !== null && re.test(code[k]);
const codeHasAll = (k, arr) => arr.every((re) => codeHas(k, re));

/* ------------------------------------------------------------------ */
/* A. 报告页：失败 ≠ 「0 项」，且有可点的重试                            */
/* ------------------------------------------------------------------ */
console.log('\n── A. 报告页：加载失败不是「0 项」 ──');

if (!has('report')) {
  ok(false, 'A0 报告页源码存在', `${FILES.report} 读不到`);
} else {
  ok(codeHas('report', /import\s+EmptyState\s+from\s*['"]@\/components\/EmptyState['"]/), 'A1 报告页引入了 EmptyState（错误态载体）');
  ok(codeHas('report', /\bloadError\b/), 'A2 有独立的失败态 state（loadError）');
  // catch 分支必须「置位 + 立即 return」：不 return 就会继续算 rows ⇒ 失败被当成 0 项
  const catchIdx = code.report.indexOf('catch (err)');
  const catchSeg = catchIdx >= 0 ? code.report.slice(catchIdx, catchIdx + 600) : '';
  ok(
    catchIdx >= 0 && /setLoadError\(\s*true\s*\)/.test(catchSeg),
    'A3 捕获异常时置位 loadError（失败被记录下来）'
  );
  ok(
    catchIdx >= 0 && /setLoadError\(\s*true\s*\)[\s\S]{0,200}?\breturn\b/.test(catchSeg),
    'A4 失败后**立即 return**：不再往下算 rows（否则就是「0 项」）',
    catchSeg ? catchSeg.replace(/\s+/g, ' ').slice(0, 160) : '没找到 catch'
  );
  const tri = findErrorTernary(code.report, 'loadError');
  ok(tri !== null, 'A5 渲染层有「loadError ⇒ 错误态」的三元分支');
  if (tri) {
    ok(/EmptyState/.test(tri.trueText), 'A6 错误态渲染 EmptyState');
    ok(/action\s*=/.test(tri.trueText), 'A7 错误态有 action（可点的重试入口）');
    ok(/onAction\s*=/.test(tri.trueText), 'A8 错误态有 onAction（点了真的会重试）');
    ok(!/numRow\s*\(/.test(tri.trueText), 'A9 错误态分支里**不渲染**任何数字行（与「0 项」互斥）');
    ok(/numRow\s*\(/.test(tri.falseText), 'A10 数字行在另一条分支里（真 0 项走的是这条路）');
    ok(/loadError/.test(tri.cond), 'A11 错误分支的条件确实挂在 loadError 上', tri.cond.replace(/\s+/g, ' ').slice(0, 80));
  }
  // EmptyState 必须真的支持 action/onAction（否则「可点的重试」是空话）
  ok(
    has('emptyState') && /action\??\s*:/.test(code.emptyState) && /onAction\??\s*:/.test(code.emptyState),
    'A12 EmptyState 组件支持 action / onAction'
  );
}

/* ------------------------------------------------------------------ */
/* B. briefing 两个图标按钮：非 emoji 的 aria-label                     */
/* ------------------------------------------------------------------ */
console.log('\n── B. briefing 图标按钮的无障碍名 ──');

if (!has('briefing')) {
  ok(false, 'B0 briefing 页源码存在', FILES.briefing);
} else {
  const buttons = elements(code.briefing, 'Button').filter((b) => b.open.includes('styles.searchButton'));
  ok(buttons.length === 2, 'B1 头部有两个 searchButton（搜索 与 刷新）', `实际 ${buttons.length} 个`);
  // ★ 2026-12-10：原来靠子节点的 emoji（🔍 / 🔄）定位这两个按钮。图标换成线稿后
  //   子节点是无文本的 <View>，emoji 锚点全部失效 —— 改为按**源码顺序**取（第 1 个是搜索、
  //   第 2 个是刷新），再用各自的 aria-label 键交叉验证（B6 / B8）：若两者写反，B6/B8 会红，
  //   所以这个顺序不是「拍脑袋认定」，而是被后续断言钉住的。
  const searchBtn = buttons[0];
  const refreshBtn = buttons[1];
  ok(!!searchBtn, 'B2 找得到搜索按钮（源码顺序第 1 个 searchButton）');
  ok(!!refreshBtn, 'B3 找得到刷新按钮（源码顺序第 2 个 searchButton）');
  const searchAria = searchBtn ? /aria-label\s*=\s*\{([^}]*)\}/.exec(searchBtn.open) : null;
  const refreshAria = refreshBtn ? /aria-label\s*=\s*\{([^}]*)\}/.exec(refreshBtn.open) : null;
  ok(searchAria !== null, 'B4 搜索按钮有 aria-label');
  ok(refreshAria !== null, 'B5 刷新按钮有 aria-label');
  if (searchAria) {
    ok(/briefing\.searchBtn/.test(searchAria[1]), 'B6 搜索按钮的 aria-label 指向可读文案键', searchAria[1].trim());
    ok(!/🔍|🔄/.test(searchAria[1]), 'B7 搜索按钮的 aria-label 里**没有** emoji', searchAria[1].trim());
  }
  if (refreshAria) {
    ok(/briefing\.refreshBtn/.test(refreshAria[1]), 'B8 刷新按钮的 aria-label 指向可读文案键', refreshAria[1].trim());
    ok(!/🔍|🔄/.test(refreshAria[1]), 'B9 刷新按钮的 aria-label 里**没有** emoji', refreshAria[1].trim());
  }
}

/* ------------------------------------------------------------------ */
/* C. library 文章图：固定尺寸 + SafeImage                              */
/* ------------------------------------------------------------------ */
console.log('\n── C. library 文章图：固定尺寸 + 失败占位 ──');

if (!has('library')) {
  ok(false, 'C0 library 页源码存在', FILES.library);
} else {
  const artIdx = code.library.indexOf('styles.articleImage');
  ok(artIdx >= 0, 'C1 找得到文章图的 className');
  const artTag = artIdx >= 0 ? findEnclosingTag(code.library, 'styles.articleImage', 'SafeImage') : null;
  ok(artTag !== null, 'C2 文章图走 SafeImage（自带 onError → 同尺寸占位 / alt）');
  ok(artTag === null || !/mode\s*=\s*['"]widthFix['"]/.test(artTag), 'C3 文章图不再用 widthFix（高度随自然高 ⇒ CLS）');
  ok(artTag === null || /mode\s*=\s*['"]aspectFill['"]/.test(artTag), 'C4 文章图用 aspectFill（固定比例下裁切）');
  ok(artTag === null || /alt\s*=/.test(artTag), 'C5 文章图有 alt');
  // 固定尺寸：复用 .newsImage（移动端 height:280rpx / ≥1024px aspect-ratio:16/9）
  ok(artTag === null || /styles\.newsImage/.test(artTag), 'C6 文章图挂了固定尺寸类（styles.newsImage）');
  if (has('libraryScss')) {
    ok(/aspect-ratio\s*:\s*16\s*\/\s*9/.test(code.libraryScss), 'C7 .newsImage 有 aspect-ratio: 16/9（桌面）');
    ok(/\.newsImage\s*\{[^}]*height\s*:\s*280rpx/.test(code.libraryScss), 'C8 .newsImage 有固定 height（移动端，两端都不跳）');
  } else {
    ok(false, 'C7 library 的 scss 存在', FILES.libraryScss);
  }
  ok(has('safeImage') && /onError/.test(code.safeImage), 'C9 SafeImage 自带 onError（失败时换同尺寸占位）');
}

/* ------------------------------------------------------------------ */
/* D. 裸 <Image> 全部换成 SafeImage                                     */
/* ------------------------------------------------------------------ */
console.log('\n── D. 裸 <Image> 已全部换成 SafeImage ──');

const BARE_IMAGE_FILES = [
  ['library', 'library 文章图'],
  ['inbox', '收件箱截图预览'],
  ['sport', '运动路线 / 配速曲线'],
  ['aiAssistant', 'AI 助手发图'],
  ['splash', '开屏 logo']
];
for (const [key, label] of BARE_IMAGE_FILES) {
  if (!has(key)) {
    ok(false, `D ${label} 源码存在`, FILES[key]);
    continue;
  }
  const bare = /<Image[\s/>]/.test(code[key]);
  ok(!bare, `D ${label}：没有裸 <Image> 了`, bare ? '仍存在裸 <Image>' : '');
  ok(/import\s+SafeImage\s+from\s*['"]@\/components\/SafeImage['"]/.test(code[key]), `D ${label}：引入了 SafeImage`);
  ok(/<SafeImage[\s/>]/.test(code[key]), `D ${label}：确实用了 <SafeImage>`);
}

/* ------------------------------------------------------------------ */
/* E. ledgerImport：导入中态 + 失败计数                                 */
/* ------------------------------------------------------------------ */
console.log('\n── E. ledgerImport：导入中态与失败计数 ──');

if (!has('ledgerImport')) {
  ok(false, 'E0 ledgerImport 源码存在', FILES.ledgerImport);
} else {
  ok(codeHas('ledgerImport', /kind:\s*'importing';\s*done:\s*number/), 'E1 phase 类型里有「importing」态（done/total 两个字段）');
  ok(codeHas('ledgerImport', /phase\.kind\s*===\s*'importing'/), 'E2 渲染层有「正在导入」分支');
  ok(codeHas('ledgerImport', /ledgerImport\.progress/), 'E3 导入中显示进度文案');
  ok(codeHas('ledgerImport', /failed\.push\(/), 'E4 逐条写入失败被记录（不再静默跳过）');
  ok(codeHas('ledgerImport', /ledgerImport\.importedPartial/), 'E5 完成阶段报「成功 N / 失败 M」');
  ok(codeHas('ledgerImport', /ledgerImport\.failedTitle/), 'E6 完成阶段列出失败条目');
  ok(codeHas('ledgerImport', /ledgerImport\.failedLine/), 'E7 失败逐行列出行号与原因');
  // 「失败被吞」的判据：写入循环里必须有 if/else 两条路
  const loopIdx = code.ledgerImport.indexOf('apiLedgerAdd(');
  const loopSeg = loopIdx >= 0 ? code.ledgerImport.slice(loopIdx, loopIdx + 700) : '';
  ok(/if\s*\(\s*ok\s*\)/.test(loopSeg) && /else/.test(loopSeg), 'E8 写入成功与失败是两条分支（失败不丢弃）',
    loopSeg ? loopSeg.replace(/\s+/g, ' ').slice(0, 180) : '没找到写入循环');
  ok(/catch\s*\(/.test(loopSeg), 'E9 写入抛异常也会被记为失败（不中断也不吞）');
}

/* ------------------------------------------------------------------ */
/* F. search / questionBankImport：常驻错误行（不只 toast）              */
/* ------------------------------------------------------------------ */
console.log('\n── F. 搜索 / 题库导入：常驻错误行 ──');

if (!has('search')) {
  ok(false, 'F0 search 页源码存在', FILES.search);
} else {
  ok(codeHas('search', /\bloadError\b/), 'F1 search 有 loadError 状态');
  const sCatch = code.search.indexOf('catch (err)');
  const sSeg = sCatch >= 0 ? code.search.slice(sCatch, sCatch + 500) : '';
  ok(/setLoadError\(\s*true\s*\)/.test(sSeg), 'F2 加载失败时置位 loadError（不只 toast）');
  const sBlock = jsxConditionalRegion(code.search, 'loadError');
  ok(sBlock !== null, 'F3 search 渲染层有**常驻**错误块（有 state 但不渲染 = 失败照样看不见）');
  if (sBlock) {
    ok(/search\.loadFailedTitle/.test(sBlock.region), 'F4 错误块有标题文案');
    ok(/common\.retry/.test(sBlock.region) || /loadData\s*\(/.test(sBlock.region), 'F5 错误块带重试入口');
  }
  ok(codeHas('search', /loadData\s*\(/), 'F6 有可复用的重载函数（重试真的能再拉一次）');
}

if (!has('qbImport')) {
  ok(false, 'F7 questionBankImport 源码存在', FILES.qbImport);
} else {
  ok(codeHas('qbImport', /\bstickyError\b/), 'F8 题库导入有常驻错误状态（stickyError）');
  ok(codeHas('qbImport', /setStickyError\(/), 'F9 失败时写入常驻错误行（不只 toast）');
  const qBlock = jsxConditionalRegion(code.qbImport, 'stickyError');
  ok(qBlock !== null, 'F10 常驻错误行真的渲染在页面上（不只 toast）');
  if (qBlock) {
    ok(/qbImport\.stickyError/.test(qBlock.region), 'F11 常驻错误行有可读文案');
    ok(/common\.retry/.test(qBlock.region), 'F12 常驻错误行带重试入口');
  }
}

/* ------------------------------------------------------------------ */
/* G. briefing 刷新：in-flight 守卫                                    */
/* ------------------------------------------------------------------ */
console.log('\n── G. briefing 刷新有 in-flight 守卫 ──');

if (!has('briefing')) {
  ok(false, 'G0 briefing 页源码存在', FILES.briefing);
} else {
  ok(codeHas('briefing', /refreshingRef/), 'G1 有 refreshingRef（in-flight 守卫）');
  ok(codeHas('briefing', /if\s*\(\s*refreshingRef\.current\s*\)\s*return;/), 'G2 守卫生效：已在飞就直接返回');
  ok(codeHas('briefing', /refreshingRef\.current\s*=\s*false/), 'G3 结束后复位（否则第二次刷新永远无效）');
  ok(codeHas('briefing', /handleRefreshBriefing/), 'G4 刷新按钮走带守卫的入口');
  // ★ 2026-12-10：原来按子节点的 emoji（🔄）定位刷新按钮；图标改线稿后子节点无文本。
  //   改按 aria-label 键定位（与本组要断言的 onClick 正交，不会自证）。
  const refreshBtn = elements(code.briefing, 'Button').find((b) => /briefing\.refreshBtn/.test(b.open));
  ok(!!refreshBtn && /handleRefreshBriefing/.test(refreshBtn.open), 'G5 刷新按钮调的是带守卫的入口（不是裸 loadBriefing）');
}

/* ------------------------------------------------------------------ */
/* H. 英文界面：这些位置没有硬编码中文字面量                            */
/* ------------------------------------------------------------------ */
console.log('\n── H. 英文界面不漏中文 ──');

if (has('intelCard')) {
  ok(!code.intelCard.includes('来源：'), 'H1 IntelGroupCard 没有硬编码「来源：」', code.intelCard.includes('来源：') ? '仍有字面量' : '');
  ok(!code.intelCard.includes('（来自'), 'H2 IntelGroupCard 没有硬编码「（来自…）」');
  // 分享按钮：标签内容必须是 t(...) 而不是裸中文
  const hasShareLiteral = />\s*分享\s*</.test(code.intelCard);
  ok(!hasShareLiteral, 'H3 IntelGroupCard 的分享按钮不是裸中文「分享」');
  ok(codeHas('intelCard', /intel\.share\b/), 'H4 分享文案走 t(\'intel.share\')');
  ok(codeHas('intelCard', /intel\.sourceLabel/), 'H5 来源 chip 走 t(\'intel.sourceLabel\')');
  ok(codeHas('intelCard', /intel\.shareFrom/), 'H6 分享文本走 t(\'intel.shareFrom\')');
  ok(codeHas('intelCard', /resolveIntelGroupTitle/), 'H7 组标题走 resolveIntelGroupTitle（英文界面覆盖）');
}

if (has('intelGroups')) {
  ok(codeHas('intelGroups', /INTEL_GROUP_TITLE_KEYS/), 'H8 intelGroups 有组标题 → i18n 键映射');
  const known = ['科技前沿', '商业财经', '时事政策', '产品生活', '综合资讯'];
  const missing = known.filter((t) => !code.intelGroups.includes(`'${t}'`) && !code.intelGroups.includes(`${t}:`));
  ok(missing.length === 0, 'H9 五个本地兜底组标题都在映射表里', `缺：${missing.join('、')}`);
  ok(codeHas('intelGroups', /resolveIntelGroupTitle/), 'H10 导出 resolveIntelGroupTitle');
  ok(codeHas('intelGroups', /intel\.group\.localLead/), 'H11 本地兜底导语有 i18n 模板键');
}
if (has('briefing')) {
  ok(codeHas('briefing', /resolveIntelGroupTitle/), 'H12 briefing 的引用弹窗标题也做了 i18n 覆盖');
}

if (has('categoryLabel')) {
  ok(/热榜\s*:/.test(code.categoryLabel), 'H13 categoryLabel 收录了原始 tag「热榜」');
  ok(/cat\.hotTag/.test(code.categoryLabel), 'H14 「热榜」映射到 cat.hotTag');
}

if (has('learnData')) {
  const learnIds = [...code.learnData.matchAll(/\bid:\s*'([^']+)'/g)].map((m) => m[1]);
  const levelIds = learnIds.filter((i) => /^[a-z]{2}-[a-z0-9]+$/.test(i));
  const courseIds = learnIds.filter((i) => /^[a-z]{2}-[a-z0-9]+-\d+$/.test(i));
  ok(levelIds.length > 0 && courseIds.length > 0, 'H15 learn 数据里能解析出级别与课程 id',
    `level=${levelIds.length} course=${courseIds.length}`);
  const missingLevel = levelIds.filter((id) => {
    const at = code.learnData.indexOf(`'${id}'`);
    const seg = code.learnData.slice(at, at + 400);
    return !/nameEn\s*:/.test(seg) || !/descEn\s*:/.test(seg);
  });
  const missingCourse = courseIds.filter((id) => {
    const at = code.learnData.indexOf(`'${id}'`);
    const seg = code.learnData.slice(at, at + 400);
    return !/titleEn\s*:/.test(seg) || !/themeEn\s*:/.test(seg);
  });
  ok(missingLevel.length === 0, 'H16 每个级别都有 nameEn / descEn', `缺：${missingLevel.join('、')}`);
  ok(missingCourse.length === 0, 'H17 每门课都有 titleEn / themeEn', `缺：${missingCourse.join('、')}`);
  // 英文名必须真的是英文（不是把中文塞进 *En 字段）
  const enValues = [...code.learnData.matchAll(/\b(?:nameEn|descEn|titleEn|themeEn)\s*:\s*'([^']*)'/g)].map((m) => m[1]);
  const chineseEn = enValues.filter((v) => /[\u4e00-\u9fff]/.test(v));
  ok(enValues.length > 0 && chineseEn.length === 0, 'H18 英文名字段里没有中文', `中文：${chineseEn.slice(0, 3).join('、')}`);
}
if (has('learnPage')) {
  ok(codeHas('learnPage', /learnCourseTitle/), 'H19 learn 页课程名走 learnCourseTitle（英文名）');
  ok(codeHas('learnPage', /learnCourseTheme/), 'H20 learn 页课程副标题走 learnCourseTheme');
  ok(codeHas('learnPage', /learnLevelName/), 'H21 learn 页级别名走 learnLevelName');
  ok(!/node\.course\.title/.test(code.learnPage), 'H22 learn 页不再直接渲染中文 course.title');
  ok(!/\{node\.levelName\}\s*·\s*\{node\.course\.theme\}/.test(code.learnPage), 'H23 learn 页不再直接渲染中文 course.theme');
}

/* 2026-12-03（W3 i18n 收口）：登录门禁墙 / 启动失败层 / 收件箱 —— en 模式下不再漏中文。
   判据：旧字面量必须缺席，且替换点的 i18n 键必须真的被接线（不是只加了词典键）。 */
if (has('app')) {
  ok(!code.app.includes('请先登录后再使用'), 'H24 app 门禁墙没有硬编码「请先登录后再使用」');
  ok(!code.app.includes('登录后才能查看你的晨报与数据'), 'H25 app 门禁墙没有硬编码「登录后才能查看…」');
  ok(!code.app.includes('正在验证登录状态'), 'H26 app 校验中文案没有硬编码');
  ok(!code.app.includes('去登录'), 'H27 app 「去登录」按钮不是裸中文');
  ok(codeHasAll('app', [/auth\.gateTitle/, /auth\.gateDesc/, /auth\.gateVerifying/]), 'H28 app 门禁墙标题/说明/校验中文案走 auth.gate* 键');
  ok(codeHasAll('app', [/auth\.gateCta/, /auth\.gateAria/]), 'H29 app 按钮文案与 aria-label 走 auth.gateCta / gateAria');
  ok(!code.app.includes('二次失败') && codeHas('app', /boot\.bailOut/), 'H30 app 启动二次失败文案走 boot.bailOut');
  ok(!code.app.includes('sessionStorage 不可用') && codeHas('app', /boot\.noStorage/), 'H31 app sessionStorage 兜底文案走 boot.noStorage');
  ok(/import[^\n]*useT[^\n]*from\s*'@\/store\/language'/.test(code.app) && /const t = useT\(\)/.test(code.app), 'H32 app 引入并调用了 useT（文案真的能翻译，不是只 import）');
}
if (has('inbox')) {
  ok(!code.inbox.includes('张截图`') && codeHas('inbox', /inbox\.maxShots/), 'H33 截图上限 toast 走 inbox.maxShots');
  ok(!/已添加 \$\{added\} 张截图/.test(code.inbox) && codeHas('inbox', /inbox\.shotsAdded/), 'H34 已添加截图 toast 走 inbox.shotsAdded');
  ok(!code.inbox.includes('没找到日程或待办') && codeHas('inbox', /inbox\.noExtractResult/), 'H35 提取空结果兜底走 inbox.noExtractResult');
  ok(!code.inbox.includes('这次没生成结果') && codeHas('inbox', /inbox\.workEmpty/), 'H36 工作助手空结果兜底走 inbox.workEmpty');
  ok(!/已改到 \$\{/.test(code.inbox) && codeHas('inbox', /inbox\.rescheduledTo/), 'H37 「已改到」toast 走 inbox.rescheduledTo');
  ok(!/已入库 \$\{res\.saved\} 条/.test(code.inbox) && codeHas('inbox', /inbox\.savedCount/), 'H38 入库成功 toast 走 inbox.savedCount');
  ok(!code.inbox.includes('🖼 截图×') && !code.inbox.includes("' + 文字'") && codeHasAll('inbox', [/inbox\.sourceShots/, /inbox\.sourceTextSuffix/]), 'H39 来源标签（截图×N + 文字）走 inbox.sourceShots / sourceTextSuffix');
  ok(codeHasAll('inbox', [/inbox\.kindEvent/, /inbox\.kindTodo/, /inbox\.kindCollection/]) && !/event:\s*'日程'/.test(code.inbox), 'H40 草稿类型映射走 inbox.kind* 键');
  ok(!/已记 \$\{saved\}/.test(code.inbox) && codeHasAll('inbox', [/inbox\.billsPartial/, /inbox\.billsAll/]), 'H41 账单转存提示走 inbox.bills* 键');
  ok(!/已加入 \$\{saved\}/.test(code.inbox) && codeHasAll('inbox', [/inbox\.shoppingPartial/, /inbox\.shoppingAll/]), 'H42 购物转存提示走 inbox.shopping* 键');
  ok(!code.inbox.includes('例：明天上午') && codeHas('inbox', /inbox\.phExtract/), 'H43 提取模式 placeholder 走 inbox.phExtract');
  ok(!code.inbox.includes('粘贴报告、会议记录或邮件') && codeHas('inbox', /inbox\.phWork/), 'H44 工作模式 placeholder 走 inbox.phWork');
  ok(!code.inbox.includes('✍️ 总结') && !code.inbox.includes('📌 提取要点') && !code.inbox.includes('💡 给建议') && codeHasAll('inbox', [/inbox\.workSummary/, /inbox\.workPoints/, /inbox\.workAdvice/]), 'H45 工作助手三个 chip 走 inbox.work* 键');
  ok(!code.inbox.includes('分析中…') && codeHas('inbox', /inbox\.workAnalyzing/), 'H46 「分析中…」走 inbox.workAnalyzing');
  ok(!code.inbox.includes('时间冲突，建议改到') && codeHas('inbox', /inbox\.conflictItem/), 'H47 冲突提示走 inbox.conflictItem');
  ok(!/改到 \{dayjs\(s\)/.test(code.inbox) && codeHas('inbox', /inbox\.moveTo/), 'H48 候选时段按钮走 inbox.moveTo');
  ok(!code.inbox.includes('入库中…') && !code.inbox.includes('>确认入库<') && codeHasAll('inbox', [/inbox\.saving/, /inbox\.confirmSave/]), 'H49 入库按钮两态走 inbox.saving / confirmSave');
  ok(!/入库 \{h\.count\} 条/.test(code.inbox) && codeHas('inbox', /inbox\.historyEntry/), 'H50 处理记录走 inbox.historyEntry');
}
if (has('langZh') && has('langEn')) {
  const keys = ['auth.gateTitle','auth.gateDesc','auth.gateVerifying','auth.gateCta','auth.gateAria','boot.bailOut','boot.noStorage',
    'inbox.maxShots','inbox.shotsAdded','inbox.noExtractResult','inbox.workEmpty','inbox.rescheduledTo','inbox.savedCount',
    'inbox.sourceShots','inbox.sourceTextSuffix','inbox.kindEvent','inbox.kindTodo','inbox.kindCollection',
    'inbox.billsPartial','inbox.billsAll','inbox.shoppingPartial','inbox.shoppingAll','inbox.phExtract','inbox.phWork',
    'inbox.conflictItem','inbox.moveTo','inbox.saving','inbox.confirmSave','inbox.historyEntry'];
  const missZh = keys.filter((k) => !code.langZh.includes(`'${k}'`));
  ok(missZh.length === 0, 'H51 中文词典收录全部收口键', `缺：${missZh.join('、')}`);
  const missEn = keys.filter((k) => !code.langEn.includes(`'${k}'`));
  ok(missEn.length === 0, 'H52 英文词典同步（漏一个键 tsc/运行时就会回退中文）', `缺：${missEn.join('、')}`);
}

/* ------------------------------------------------------------------ */
/* I. 两份词典的键集完全对齐（逐键比对，不是只查存在性）                 */
/* ------------------------------------------------------------------ */
console.log('\n── I. 中英词典键集完全对齐 ──');

/** 从对象字面量里逐行提取键（只认「行首的键: 值」形态） */
function dictKeys(text, anchorRe) {
  const m = text.match(anchorRe);
  if (!m) return null;
  const openIdx = m.index + m[0].length - 1;
  const closeIdx = matchBracket(text, openIdx);
  if (closeIdx < 0) return null;
  const body = text.slice(openIdx + 1, closeIdx);
  const keys = [];
  for (const line of body.split('\n')) {
    const km = line.match(/^\s*(['"])([^'"]+)\1\s*:/);
    if (km) keys.push(km[2]);
  }
  return keys;
}

if (!has('langZh') || !has('langEn')) {
  ok(false, 'I0 两份词典都在', `${FILES.langZh} / ${FILES.langEn}`);
} else {
  const zhKeys = dictKeys(code.langZh, /const\s+zh\s*=\s*\{/);
  const enKeys = dictKeys(code.langEn, /export\s+const\s+en\s*:\s*Record<LangKey,\s*string>\s*=\s*\{/);
  ok(Array.isArray(zhKeys) && Array.isArray(enKeys), 'I1 两份词典都能解析出键表');
  if (Array.isArray(zhKeys) && Array.isArray(enKeys)) {
    const zhSet = new Set(zhKeys);
    const enSet = new Set(enKeys);
    const zhDup = zhKeys.filter((k, i) => zhKeys.indexOf(k) !== i);
    const enDup = enKeys.filter((k, i) => enKeys.indexOf(k) !== i);
    ok(zhDup.length === 0, 'I2 中文词典没有重复键', zhDup.slice(0, 5).join('、'));
    ok(enDup.length === 0, 'I3 英文词典没有重复键', enDup.slice(0, 5).join('、'));
    const onlyZh = zhKeys.filter((k) => !enSet.has(k));
    const onlyEn = enKeys.filter((k) => !zhSet.has(k));
    ok(onlyZh.length === 0, 'I4 中文有、英文缺的键 = 0', onlyZh.slice(0, 8).join('、'));
    ok(onlyEn.length === 0, 'I5 英文有、中文缺的键 = 0', onlyEn.slice(0, 8).join('、'));
    ok(zhKeys.length === enKeys.length, 'I6 两份词典的键数相等', `zh=${zhKeys.length} en=${enKeys.length}`);

    // 新增文案在两侧都必须有（非空、且不与键名相同）
    const NEW_KEYS = [
      'report.loadFailedTitle', 'report.loadFailedHint', 'report.loadStaleHint', 'report.retry',
      'intel.sourceLabel', 'intel.share', 'intel.shareFrom',
      'intel.group.mixed', 'intel.group.tech', 'intel.group.business', 'intel.group.policy',
      'intel.group.lifestyle', 'intel.group.localLead',
      'cat.hotTag',
      'briefing.searchBtn', 'briefing.refreshBtn',
      'inbox.uploadedShotAlt',
      'search.loadFailedTitle', 'search.loadFailedHint',
      'qbImport.stickyError',
      'ledgerImport.importing', 'ledgerImport.progress', 'ledgerImport.importedPartial',
      'ledgerImport.failedTitle', 'ledgerImport.failedLine', 'ledgerImport.writeRejected',
      'ledgerImport.retryFailed',
      'sync.key.questionBank', 'sync.key.questionBankProgress'
    ];
    const zhDict = {};
    const enDict = {};
    for (const line of code.langZh.split('\n')) {
      const km = line.match(/^\s*(['"])([^'"]+)\1\s*:\s*(.+?),\s*$/);
      if (km) zhDict[km[2]] = km[3];
    }
    for (const line of code.langEn.split('\n')) {
      const km = line.match(/^\s*(['"])([^'"]+)\1\s*:\s*(.+?),\s*$/);
      if (km) enDict[km[2]] = km[3];
    }
    const badZh = NEW_KEYS.filter((k) => !zhDict[k] || zhDict[k].length < 2);
    const badEn = NEW_KEYS.filter((k) => !enDict[k] || enDict[k].length < 2);
    ok(badZh.length === 0, 'I7 本轮新增文案的中文条目齐全', badZh.join('、'));
    ok(badEn.length === 0, 'I8 本轮新增文案的英文条目齐全', badEn.join('、'));

    // 两个新增同步键：值不能等于键名本身（否则界面会露出 storageKey 原文）
    for (const k of ['sync.key.questionBank', 'sync.key.questionBankProgress']) {
      ok(
        !!zhDict[k] && !!enDict[k] && zhDict[k] !== k && enDict[k] !== k,
        `I9 ${k} 有可读标签（中英各一条）`,
        `zh=${zhDict[k] || '-'} en=${enDict[k] || '-'}`
      );
    }
    // vaultImportDesc：语义已从「覆盖」改成「合并」
    ok(/合并/.test(zhDict['prefs.vaultImportDesc'] || ''), 'I10 prefs.vaultImportDesc 中文改成「合并」',
      zhDict['prefs.vaultImportDesc'] || '-');
    ok(!/覆盖/.test(zhDict['prefs.vaultImportDesc'] || ''), 'I11 prefs.vaultImportDesc 不再说「覆盖」');
    ok(/merg/i.test(enDict['prefs.vaultImportDesc'] || ''), 'I12 prefs.vaultImportDesc 英文是 merge', enDict['prefs.vaultImportDesc'] || '-');
    ok(!/overwrit/i.test(enDict['prefs.vaultImportDesc'] || ''), 'I13 prefs.vaultImportDesc 英文不再说 overwrites');
  }
}

/* ------------------------------------------------------------------ */
/* J. SYNC_KEYS 每个键都要有中英可读标签（防止新增同步键漏登记）        */
/* ------------------------------------------------------------------ */
console.log('\n── J. SYNC_KEYS 可读标签齐全 ──');

if (!has('cloudSync')) {
  ok(false, 'J0 cloudSync 源码存在', FILES.cloudSync);
} else {
  const block = code.cloudSync.slice(
    code.cloudSync.indexOf('const SYNC_KEYS = ['),
    code.cloudSync.indexOf('] as const;') + 1
  );
  const syncKeys = [...block.matchAll(/^\s*'([^']+)'/gm)].map((m) => m[1]);
  ok(syncKeys.length > 0, 'J1 能从源码解析出 SYNC_KEYS', `解析到 ${syncKeys.length} 个`);
  const zhText = has('langZh') ? code.langZh : '';
  const enText = has('langEn') ? code.langEn : '';
  const missing = syncKeys.filter(
    (k) => !new RegExp(`'sync\\.key\\.${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*:`).test(zhText) ||
           !new RegExp(`'sync\\.key\\.${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'\\s*:`).test(enText)
  );
  ok(missing.length === 0, 'J2 每个同步键都有中英可读标签', missing.join('、'));
}

/* ------------------------------------------------------------------ */
/* K. 2026-12-07 信息与工具 7 条阻断：静态形状断言                        */
/* ------------------------------------------------------------------ */
console.log('\n── K. 信息与工具：存档正文 / 假成功 / 能力边界 / 导入通道 ──');

// K1-K2 晨报存档：digest / intel 必须真的渲染，不能只显示计数
ok(codeHas('report', /report\.archiveSelected/), 'K1 存档渲染「昨日精选」digest');
ok(codeHas('report', /report\.archiveIntel/) && /intelItems\s*\.map|intelItems\.map/.test(code.report || ''),
  'K2 存档渲染情报条目（intelItems）');
ok(codeHas('report', /archiveLine/), 'K3 存档正文有独立可换行样式');

// K4-K5 收件箱「全部批准」：不许再谎报已写入
ok(!codeHas('inbox', /plan\.savedToast/), 'K4 收件箱批准方案不再用「已写入」toast');
ok(codeHas('inbox', /inbox\.planAppliedPendingToast/), 'K5 批准后 toast 明确「尚未写入」');
ok(codeHas('inbox', /planAppliedCount/) && codeHas('inbox', /inbox\.planAppliedPending/),
  'K6 批准后有常驻「尚未写入」提示（不靠 1.5s toast）');

// K7-K8 H5 截图提取：结构性无视觉通道，入口不再承诺
ok(codeHas('inbox', /const\s+canReadImages\s*=\s*isWeapp/), 'K7 H5 视觉通道能力开关存在');
ok(!/document\.createElement\('input'\)/.test(code.inbox || ''), 'K8 H5 不再创建图片文件选择框（读了也读不出）');
ok(codeHas('inbox', /inbox\.imageH5Only/), 'K9 H5 截图入口给出明确能力边界');

// K10-K11 全网搜索：H5 不再发注定失败的请求
ok(codeHas('search', /const\s+webSearchSupported\s*=\s*process\.env\.TARO_ENV\s*===\s*'weapp'/), 'K10 全网搜索能力开关存在');
ok(codeHas('search', /scope\s*!==\s*'web'\s*\|\|\s*!kw\s*\|\|\s*!webSearchSupported/), 'K11 H5 不触发 webSearch 请求');
ok(codeHas('search', /search\.webH5Only/), 'K12 H5 全网 tab 给出结构性原因（不是「云端未就绪」）');
ok(codeHas('search', /search\.webOffline/), 'K13 断网与云端失败分文案');

// K14-K18 数据保险箱导入：多行/文件/字节与键数/失败分流/写失败计数
ok(!codeHas('prefs', /PromptModal[\s\S]{0,200}vaultImportOpen/), 'K14 导入不再走单行 PromptModal');
ok(codeHas('prefs', /VaultImportModal/), 'K15 导入改用 VaultImportModal');
ok(codeHas('vaultModal', /Textarea/) && /maxlength=\{-1\}/.test(code.vaultModal || ''), 'K16 导入是多行 Textarea 且不限 140 字符');
ok(codeHas('vaultModal', /readVaultText/) && codeHas('vaultModal', /vault\.readOk/), 'K17 读取后显示字节数与键数');
ok(codeHas('vaultModal', /vault\.jsonError/) && codeHas('vaultModal', /vault\.versionUnsupported/) &&
  codeHas('vaultModal', /vault\.empty/), 'K18 空 / JSON 错 / 版本不兼容分开提示');
ok(codeHas('prefs', /failed\.push/) && codeHas('prefs', /prefs\.vaultImportWriteFailed/),
  'K19 写盘失败单独计数，不报「已恢复」');

/* ------------------------------------------------------------------ */
console.log('\n' + '─'.repeat(58));
if (failures.length) {
  console.log(`FAIL ${failures.length}（共 ${pass + failures.length} 条断言）`);
  for (const f of failures) console.log(`  · ${f}`);
  console.log('─'.repeat(58) + '\n');
  process.exit(1);
}
console.log(`PASS ${pass} 条断言（失败态 / 英文界面 / 无障碍 / 图片布局 / 进度与失败计数 / 词典对齐）`);
console.log('─'.repeat(58) + '\n');
process.exit(0);
