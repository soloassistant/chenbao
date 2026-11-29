#!/usr/bin/env node
/**
 * verify-dialog-ux —— 弹层交互与滚动恢复的静态门禁（2026-11-29）
 *
 * 防的是什么（都是**实测确认**的交互缺陷，不是审美问题）：
 *
 *   ① PromptModal **既不能点背景关闭、也不响应 Esc**。
 *      遮罩 `<View className={styles.overlay}>` 没有 onClick；实测点背景命中遮罩本体、
 *      关闭无效；`dispatchEvent('Escape')`（document + window）后弹层纹丝不动。
 *      对照 PermissionDialog / HotkeyHelp / DialCodePicker / ledger / mine·membership·prefs
 *      的 docMask **全都接了背景关闭** ⇒ PromptModal 是漏写。
 *
 *   ② Esc 关闭**只接了一处**（全仓只有 HotkeyHelp 用了 useEscapeKey）：
 *      PermissionDialog / ConsentGate / Onboarding / mine / membership / prefs 都不响应 Esc。
 *
 *   ③ 弹层打开时**背景仍可滚动**：实测 `.taro_page` 的 scrollTop 由 0 → 200。
 *
 *   ④ 返回子页**滚动位置必定归零**：实测热点页滚到 2000 → 跳二级页 → 跳回 → scrollTop=0，
 *      而该页 scrollHeight=129869。⇒ 必须有「保存/恢复」模块并在 app.tsx 接上。
 *
 *   ⑤ 软键盘遮挡：PromptModal 的 Input 没有 adjustPosition / cursorSpacing，
 *      全仓 grep `visualViewport|adjustPosition|cursorSpacing` **零命中**。
 *
 * 门禁只做**静态断言**（读源码，不启动浏览器）：真机/真浏览器层面的效果
 * （软键盘、滚动恢复的实际手感）**未在真机验证**，见交付报告的诚实性声明。
 *
 * 用法：
 *   node .tools/verify-dialog-ux.mjs                # 跑全部断言
 *   node .tools/verify-dialog-ux.mjs --root=<dir>   # 对着另一份源码树跑（判别力自证用）
 *
 * 退出码：0 = 全部 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const rootArg = process.argv.find((a) => a.startsWith('--root='));
const ROOT = rootArg
  ? path.resolve(rootArg.slice('--root='.length))
  : process.env.DIALOG_UX_ROOT
    ? path.resolve(process.env.DIALOG_UX_ROOT)
    : path.resolve(HERE, '..');

const FILES = {
  promptModal: 'src/components/PromptModal/index.tsx',
  promptModalScss: 'src/components/PromptModal/index.module.scss',
  permissionDialog: 'src/components/PermissionDialog/index.tsx',
  consentGate: 'src/components/ConsentGate/index.tsx',
  onboarding: 'src/components/Onboarding/index.tsx',
  mine: 'src/pages/mine/index.tsx',
  membership: 'src/pages/membership/index.tsx',
  prefs: 'src/pages/prefs/index.tsx',
  app: 'src/app.tsx',
  scrollRestore: 'src/utils/scrollRestore.ts'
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
 * 去掉注释与字符串里的内容，避免「注释里写了 onClick 就算有」这种假通过。
 * 只做块注释/行注释剥离；字符串保留（JSX 属性值在字符串里也算内容）。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        state = c;
        out += c;
        i++;
        continue;
      }
      out += c;
      i++;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += '\n';
      } else out += ' ';
      i++;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    if (c === '\\') {
      out += c + (src[i + 1] || '');
      i += 2;
      continue;
    }
    if (c === state) {
      state = 'code';
      out += c;
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * 取「包含某个 className 标记的 JSX 开标签」原文。
 * 返回 null = 没找到该元素。
 * 注意：不能简单取「标记之后的第一个 >」—— 属性值里可能有 `a > b` 这种比较表达式。
 */
function findJsxTag(code, marker) {
  const at = code.indexOf(marker);
  if (at < 0) return null;
  const start = code.lastIndexOf('<', at);
  if (start < 0) return null;
  let i = start + 1;
  let depth = 0;
  let quote = null;
  while (i < code.length) {
    const c = code[i];
    if (quote) {
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      i++;
      continue;
    }
    if ('{[('.includes(c)) depth++;
    else if ('}])'.includes(c)) depth--;
    else if (c === '>' && depth === 0) {
      return { text: code.slice(start, i + 1), start, end: i };
    }
    i++;
  }
  return null;
}

const src = {};
const code = {};
for (const [key, rel] of Object.entries(FILES)) {
  const raw = read(rel);
  src[key] = raw;
  code[key] = raw === null ? null : stripComments(raw);
}

const has = (key) => code[key] !== null;
const rawHas = (key, needle) => (src[key] !== null && src[key].includes(needle));
const codeHas = (key, re) => code[key] !== null && re.test(code[key]);

/* ------------------------------------------------------------------ */
/* A. PromptModal：背景点击关闭                                        */
/* ------------------------------------------------------------------ */
console.log('\n── A. PromptModal 点背景可关闭 ──');

if (!has('promptModal')) {
  ok(false, 'A0 PromptModal 源码存在', `${FILES.promptModal} 读不到`);
} else {
  const overlayTag = findJsxTag(code.promptModal, 'styles.overlay');
  ok(overlayTag !== null, 'A1a 找得到遮罩元素（styles.overlay）');
  const overlayHasClick = overlayTag !== null && /onClick\s*=/.test(overlayTag.text);
  ok(overlayHasClick, 'A1 遮罩带 onClick（点背景可关闭）', overlayTag ? overlayTag.text.replace(/\s+/g, ' ').slice(0, 160) : '没找到遮罩');
  ok(
    codeHas('promptModal', /onCancelRef\.current\(\)|onCancel\(\)/),
    'A1b 关闭动作真的调到取消回调（不是空 handler）'
  );

  const cardTag = findJsxTag(code.promptModal, 'styles.card');
  ok(cardTag !== null, 'A2a 找得到卡片元素（styles.card）');
  ok(
    cardTag !== null && /stopPropagation/.test(cardTag.text),
    'A2 卡片内容 stopPropagation（点卡片不会误关弹层）',
    cardTag ? cardTag.text.replace(/\s+/g, ' ').slice(0, 160) : '没找到卡片'
  );
}

/* ------------------------------------------------------------------ */
/* B. Esc 关闭：统一接 useEscapeKey                                    */
/* ------------------------------------------------------------------ */
console.log('\n── B. Esc 关闭统一接 useEscapeKey ──');

function assertEscapeKey(key, label) {
  const imported = codeHas(
    key,
    /import\s*\{[^}]*\buseEscapeKey\b[^}]*\}\s*from\s*['"]@\/hooks\/useHotkeys['"]/
  );
  const called = codeHas(key, /\buseEscapeKey\s*\(/);
  ok(imported && called, `B ${label} 接入 useEscapeKey`, imported ? '只是没调用' : called ? '没从 @/hooks/useHotkeys 引入' : '既没引入也没调用');
}

assertEscapeKey('promptModal', 'PromptModal');
assertEscapeKey('permissionDialog', 'PermissionDialog');
assertEscapeKey('mine', 'mine 的 docMask');
assertEscapeKey('membership', 'membership 的 docMask');
assertEscapeKey('prefs', 'prefs 的 docMask');
assertEscapeKey('onboarding', 'Onboarding');

/* ------------------------------------------------------------------ */
/* C. Onboarding：遮罩**故意**不背景关闭，且有注释说明                    */
/* ------------------------------------------------------------------ */
console.log('\n── C. Onboarding 遮罩不背景关闭（有意） ──');

if (!has('onboarding')) {
  ok(false, 'C0 Onboarding 源码存在', FILES.onboarding);
} else {
  const maskTag = findJsxTag(code.onboarding, 'styles.mask');
  ok(maskTag !== null, 'C1a 找得到遮罩元素（styles.mask）');
  ok(
    maskTag !== null && !/onClick\s*=/.test(maskTag.text),
    'C1 遮罩**没有** onClick（点背景不关引导，与 PromptModal 有意不同）',
    maskTag ? maskTag.text.replace(/\s+/g, ' ').slice(0, 160) : '没找到遮罩'
  );
  ok(
    rawHas('onboarding', 'PromptModal') && (rawHas('onboarding', '有意') || rawHas('onboarding', '故意')),
    'C2 有注释说明「与 PromptModal 的区别 / 是有意的」'
  );
}

/* ------------------------------------------------------------------ */
/* D. 弹层打开时锁住背景滚动                                           */
/* ------------------------------------------------------------------ */
console.log('\n── D. 弹层打开时锁住背景滚动（关闭时恢复） ──');

if (!has('scrollRestore')) {
  ok(false, 'D0 滚动工具模块存在', `${FILES.scrollRestore} 读不到`);
} else {
  ok(codeHas('scrollRestore', /export\s+function\s+lockBackgroundScroll\b/), 'D1 导出 lockBackgroundScroll');
  ok(
    codeHas('scrollRestore', /style\.overflow\s*=\s*['"]hidden['"]/),
    'D2 加锁时把滚动容器的 overflow 设为 hidden（用户滚不动）'
  );
  ok(
    codeHas('scrollRestore', /style\.overflow\s*=\s*[A-Za-z_$][\w$]*(\s*\.\s*[A-Za-z_$][\w$]*)?\s*;/),
    'D3 解锁时把 overflow 还原成加锁前的值（恢复，不是写死）'
  );
  ok(
    codeHas('scrollRestore', /overscroll-behavior|overscrollBehavior/),
    'D4 断掉滚动链（overscroll-behavior: contain）'
  );
}

ok(
  codeHas('promptModal', /lockBackgroundScroll\s*\(/),
  'D5 PromptModal 在弹层打开时加了滚动锁'
);
ok(
  codeHas('promptModal', /return\s+lockBackgroundScroll\s*\(\s*\)/),
  'D6 PromptModal 把解锁函数交给 cleanup（关闭时恢复）'
);
const pagesWithLock = ['mine', 'membership', 'prefs'].filter((k) => codeHas(k, /lockBackgroundScroll\s*\(/));
ok(pagesWithLock.length > 0, 'D7 至少一个页面弹层也加了滚动锁', `实际：${pagesWithLock.join(', ') || '一个都没有'}`);

/* ------------------------------------------------------------------ */
/* E. 滚动位置保存 / 恢复                                              */
/* ------------------------------------------------------------------ */
console.log('\n── E. 滚动位置保存与恢复 ──');

if (!has('scrollRestore')) {
  ok(false, 'E0 滚动工具模块存在', FILES.scrollRestore);
} else {
  ok(codeHas('scrollRestore', /export\s+function\s+saveScrollPosition\b/), 'E1a 导出 saveScrollPosition');
  ok(codeHas('scrollRestore', /export\s+function\s+restoreScrollPosition\b/), 'E1b 导出 restoreScrollPosition');
  ok(codeHas('scrollRestore', /export\s+function\s+routeToScrollKey\b/), 'E1c 导出 routeToScrollKey（路由归一）');
  ok(
    codeHas('scrollRestore', /requestAnimationFrame/),
    'E2 恢复用 requestAnimationFrame 重试（等内容渲染完成，不是同步一次赋值）'
  );
  ok(
    codeHas('scrollRestore', /deadline|timeoutMs/),
    'E3 恢复有硬性超时（不得无限等待 / 阻塞渲染）'
  );
}

if (!has('app')) {
  ok(false, 'E4 app.tsx 存在', FILES.app);
} else {
  ok(
    codeHas('app', /from\s*['"]@\/utils\/scrollRestore['"]/),
    'E4 app.tsx 引入了 @/utils/scrollRestore'
  );
  ok(codeHas('app', /\bsaveScrollPosition\s*\(/), 'E5 app.tsx 在路由切换时保存滚动位置');
  ok(codeHas('app', /\brestoreScrollPosition\s*\(/), 'E6 app.tsx 在路由切换后恢复滚动位置');
}

/* ------------------------------------------------------------------ */
/* F. 软键盘                                                            */
/* ------------------------------------------------------------------ */
console.log('\n── F. 弹层内输入框的软键盘处理 ──');

if (!has('promptModal')) {
  ok(false, 'F0 PromptModal 源码存在', FILES.promptModal);
} else {
  ok(codeHas('promptModal', /\badjustPosition\b/), 'F1 Input 带 adjustPosition（小程序端页面整体上移）');
  ok(codeHas('promptModal', /\bcursorSpacing\b/), 'F2 Input 带 cursorSpacing（输入框离键盘的距离）');
  ok(codeHas('promptModal', /visualViewport/), 'F3 监听 visualViewport（H5 端键盘避让）');
  ok(
    codeHas('promptModal', /!vp\b|visualViewport\s*\?|visualViewport\s*===|if\s*\(\s*!.*visualViewport/),
    'F4 有降级保护：没有 visualViewport 时不报错'
  );
  ok(codeHas('promptModal', /paddingBottom/), 'F5 键盘弹起时调整遮罩的 paddingBottom');
}

/* ------------------------------------------------------------------ */
/* G. scrollRestore 是纯工具                                            */
/* ------------------------------------------------------------------ */
console.log('\n── G. scrollRestore 是纯工具 ──');

if (!has('scrollRestore')) {
  ok(false, 'G0 滚动工具模块存在', FILES.scrollRestore);
} else {
  const c = code.scrollRestore;
  ok(!/from\s*['"]@tarojs\/taro['"]/.test(c), 'G1 不依赖 Taro（Taro 的 page API 一律不用）');
  ok(!/\bTaro\s*\./.test(c), 'G2 不出现 Taro.xxx 调用');
  ok(!/localStorage|sessionStorage|indexedDB/.test(c), 'G3 不碰浏览器存储（位置只放内存，不外泄）');
  ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(c), 'G4 不发网络请求');
  ok(!/\bsetInterval\s*\(/.test(c), 'G5 不用 setInterval（不得有无限轮询）');
  ok(!/from\s*['"]react['"]/.test(c), 'G6 不依赖 React（是纯工具，不是 hook）');
}

console.log('\n' + '─'.repeat(58));
if (failures.length) {
  console.log(`FAIL ${failures.length}（共 ${pass + failures.length} 条断言）`);
  for (const f of failures) console.log(`  · ${f}`);
  console.log('─'.repeat(58) + '\n');
  process.exit(1);
}
console.log(`PASS ${pass} 条断言（弹层背景关闭 / Esc 关闭 / 背景滚动锁 / 滚动位置保存恢复 / 软键盘）`);
console.log('─'.repeat(58) + '\n');
process.exit(0);
