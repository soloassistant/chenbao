#!/usr/bin/env node
/**
 * verify-consent-hitarea.mjs —— 首启同意层 / 引导层的「可点控件」44px 命中区静态门禁（2026-11-28）
 *
 * ## 为什么要有这条门禁（根因，不是"顺手加的"）
 *
 * ① **现有的命中区门禁从来量不到这两层。**
 *    `.tools/verify-touch-target.mjs` 在拉起浏览器之前会先种下「已同意」的标记：
 *    它读 `src/data/legal-consent.ts` 的 `LEGAL_CONSENT_VERSION`，把
 *    `{agreed:true,version:...}` 写进 localStorage 的 `privacy-consent`，
 *    同时种 `onboarded-v2` ⇒ **首启合规同意层（ConsentGate）和首次启动引导层（Onboarding）
 *    在测量时根本没挂载** ⇒ 它们的按钮**从来没有被量过** ⇒ 高度写得再小也不会红。
 *    这就是「它们能长期低于 44px」的**机制性原因**（不是没人写，是没人量得到）。
 *
 * ② **补测量的成本远高于收益**：这两个层是**全屏遮罩**，要让 verify-touch-target 量到它们，
 *    就得给探针加「先不种同意标记」的分支 ⇒ 15 页 × 4 档视口的每次探针都要多渲染一层全屏弹层。
 *    而这两层里的「可点控件」一共只有 5 个（见下面的 SCOPE）⇒ 静态读样式更划算、也不会飘。
 *
 * ③ **全站兜底救得了 `<Button>`，救不了 `<Text>` / `<View>`。**
 *    `src/app.scss` 里有一条
 *      taro-button-core { min-height: 44PX; box-sizing: border-box; }
 *    （2026-11-26 的**过渡期兜底**，注释里写明「逐个组件迁移」）。
 *    Taro H5 的 `<Button>` 渲染成 `taro-button-core` ⇒ **同意层的两个按钮今天已经被顶到 44px**
 *    （min-height 顶赢 `height: 80rpx` = 40px）。
 *    但 `<Text>`（taro-text-core）与 `<View>`（taro-view-core）**不吃这条规则**：
 *      · Onboarding `.topAction`（Text onClick「跳过 / 上一步」）：改前**没有任何高度声明**
 *        ⇒ 行盒 ≈ 15px ⇒ **真的远低于 44px**；
 *      · Onboarding `.laterBtn`（Text onClick「稍后再说」）：同理 ≈ 18px；
 *      · Onboarding `.primaryBtn`（View onClick）：96rpx ⇒ 375 档 48px ✓，但 **320 窄屏只有 41px** ✗。
 *    ⇒ 本门禁守的是**组件自己声明的高度**，不依赖那条全局过渡兜底：
 *    兜底迟早要拆，拆之前组件得先自己达标。
 *
 * ## 口径（与项目既有约定一致，不是自创）
 * · 命中下限 = **44 CSS px**（仓库既有口径：src/styles/variables.scss 的 `hit-expand-min` 注释、
 *   src/app.scss 的 `taro-button-core` 兜底、verify-touch-target 的 `<44` 判据）。
 * · **大写 `PX` 不随视口缩放**（Taro 的 pxtransform 只转小写 px/rpx）；rpx 与小写 px 都会缩：
 *   750rpx = 视口宽 ⇒ 375 视口下 1rpx = 0.5px，320 视口下 1rpx ≈ 0.4267px。
 * · 判定档：**375**（主流 375~390 区间的最窄档）为主口径；**320**（窄屏真实机型）为附加档。
 * · 「有效命中高度」的三种来源（任一成立即达标）：
 *   ① `height` / `min-height` 声明（可换算的长度）；
 *   ② `hit-expand-min(...)` 的透明伪元素命中带（仓库既有做法，见 variables.scss）；
 *   ③ 高度由内容撑且**没有**任何声明 ⇒ **判红**（静态不可保证 ⇒ 不许蒙混过关）。
 *
 * ## 本门禁**不**判的东西（如实登记，不假装覆盖）
 * · **宽度**：文案型控件的宽度由内容决定，静态不可判定；只有「声明了 min-width」时才判它 ≥44。
 *   同意层两个按钮的宽度由 `flex: 1` 撑开（面板 375 档 320px ⇒ 每个 ≈140px）⇒ 天然达标。
 * · **真实渲染后的命中区**（伪元素外扩、祖先裁剪、命中区相交）：那是 verify-touch-target 的活。
 *   它量不到这两层是**已知缺口**（见本文 ①），本门禁不假装替它补上。
 *
 * 用法: node .tools/verify-consent-hitarea.mjs [--root <dir>]
 *   --root <dir>：把「仓库根」指向别的目录（自测用：把 src/components/{ConsentGate,Onboarding}
 *                  复制到镜像目录里，就能不动工作区地验证变异能被抓住）。
 * 退出码: 0 全 PASS / 1 有 FAIL
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** --root（自测用）：把仓库根换成镜像目录 */
function resolveRoot() {
  const i = process.argv.indexOf('--root');
  if (i >= 0 && process.argv[i + 1]) return path.resolve(process.argv[i + 1]);
  return path.resolve(HERE, '..');
}
const ROOT = resolveRoot();

/** 命中下限（CSS px）—— 与 verify-touch-target / variables.scss 的 hit-expand-min 一致 */
const MIN = 44;

/** 判定视口：375 为主口径（主流 375~390 区间的最窄档），320 为窄屏附加档 */
const VIEWPORTS = [375, 320];
const PRIMARY_VIEWPORT = 375;

/** 本门禁覆盖的两个组件 + 必须被覆盖到的可点控件（证据：对应 tsx 里的 onClick） */
const SCOPE = [
  {
    id: 'ConsentGate',
    dir: 'src/components/ConsentGate',
    // 首启合规同意层的两个按钮（ConsentGate/index.tsx：<Button className={styles.consentDecline|consentAgree} onClick=...>）
    mustCover: ['consentDecline', 'consentAgree'],
  },
  {
    id: 'Onboarding',
    dir: 'src/components/Onboarding',
    // 引导层的三个可点控件（Onboarding/index.tsx：.topAction / .primaryBtn / .laterBtn 都带 onClick）
    mustCover: ['topAction', 'primaryBtn', 'laterBtn'],
  },
];

let pass = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond === true) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name + (detail ? ' —— ' + detail : ''));
    console.log(`  ✗ ${name}`);
    if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`);
  }
}

/* ══════════════════════════════════════════════════════════════════
 * 1. 长度换算
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 把一个 CSS 长度换算成「给定视口下的 CSS px」。
 *   · 大写 `PX` → 固定值，不随视口缩放（Taro 的 pxtransform 只转小写 px/rpx）
 *   · 小写 `px` / `rpx` → 随视口缩放：750rpx = 视口宽 ⇒ px = 值 × 视口 / 750
 * 返回 null = 不是可换算的长度（auto / 百分比 / calc / 变量…）
 */
function toPx(value, viewport) {
  if (value == null) return null;
  const m = /^(-?\d+(?:\.\d+)?)\s*(PX|px|rpx)$/.exec(String(value).trim());
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  if (m[2] === 'PX') return n;
  return (n * viewport) / 750;
}

/** 人话：把声明值折算成 px 并说明怎么折算的 */
function describeLength(value, viewport) {
  const px = toPx(value, viewport);
  if (px === null) return `\`${value}\`（不是可换算的长度）`;
  const m = /^(-?\d+(?:\.\d+)?)\s*(PX|px|rpx)$/.exec(String(value).trim());
  const how =
    m[2] === 'PX'
      ? '大写 PX = 固定实尺寸，不随视口缩放'
      : `${m[2]} 会随视口缩放（750${m[2]} = 视口宽）`;
  return `\`${value}\` → ${viewport} 视口折合 ${px.toFixed(1)}px（${how}）`;
}

/* ══════════════════════════════════════════════════════════════════
 * 2. SCSS 解析：找规则 → 取声明 → 算有效命中高度
 * ══════════════════════════════════════════════════════════════════ */

/** 去掉注释（行注释与块注释），避免注释里的花括号/分号影响深度计算 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** 某位置之前的花括号深度（0 = 顶层） */
function depthAt(src, idx) {
  let d = 0;
  for (let i = 0; i < idx; i += 1) {
    if (src[i] === '{') d += 1;
    else if (src[i] === '}') d -= 1;
  }
  return d;
}

/** 从 src[idx]（必须是 '{'）取出配对大括号里的内容 */
function blockBody(src, idx) {
  let d = 0;
  for (let i = idx; i < src.length; i += 1) {
    if (src[i] === '{') d += 1;
    else if (src[i] === '}') {
      d -= 1;
      if (d === 0) return src.slice(idx + 1, i);
    }
  }
  return null;
}

/** 找顶层规则 `.cls { ... }`，返回声明表；找不到返回 null */
function findRule(src, cls) {
  const clean = stripComments(src);
  const re = new RegExp(`\\.${cls}\\s*\\{`, 'g');
  let m;
  while ((m = re.exec(clean))) {
    if (depthAt(clean, m.index) !== 0) continue; // 只认顶层规则
    const body = blockBody(clean, m.index + m[0].length - 1);
    if (body === null) return null;
    return parseBlock(body);
  }
  return null;
}

/** 解析一层规则体：直接声明（prop: value）+ @include；嵌套块（&:active 等）不计入 */
function parseBlock(body) {
  const decls = new Map();
  const includes = [];
  let depth = 0;
  let cur = '';
  const consume = (text) => {
    const t = text.trim();
    if (!t) return;
    const inc = /^@include\s+([\w-]+)\s*(?:\(([^)]*)\))?/.exec(t);
    if (inc) {
      includes.push({ name: inc[1], args: (inc[2] || '').trim() });
      return;
    }
    const d = /^([-a-zA-Z]+)\s*:\s*([^;]+?)\s*;?$/.exec(t);
    if (d) decls.set(d[1].toLowerCase(), d[2].trim());
  };
  for (const ch of body) {
    if (ch === '{') { depth += 1; cur = ''; continue; }
    if (ch === '}') { depth = Math.max(0, depth - 1); cur = ''; continue; }
    if (ch === ';' && depth === 0) { consume(cur); cur = ''; continue; }
    if (depth === 0) cur += ch;
  }
  consume(cur);
  return { decls, includes };
}

/** 上下内边距合计（px@viewport） */
function verticalPadding(decls, viewport) {
  let top = null;
  let bottom = null;
  if (decls.has('padding-top')) top = toPx(decls.get('padding-top'), viewport);
  if (decls.has('padding-bottom')) bottom = toPx(decls.get('padding-bottom'), viewport);
  if (decls.has('padding')) {
    const parts = String(decls.get('padding')).split(/\s+/).filter(Boolean);
    const t = toPx(parts[0], viewport);
    const b = parts.length >= 3 ? toPx(parts[2], viewport) : (parts.length === 2 ? t : t);
    if (top === null) top = t;
    if (bottom === null) bottom = b;
  }
  if (top === null || bottom === null) return 0;
  return top + bottom;
}

/**
 * 算「有效命中高度」（能保证的最小 CSS px）。
 * 返回 { value: number|null, source: string }；value=null = 静态不可判定。
 */
function hitHeight(rule, viewport) {
  const { decls, includes } = rule;

  // ① hit-expand-min：透明伪元素命中带（44PX 居中）⇒ 命中高度 ≥ 该值，与元素自身高度无关
  const band = includes.find((i) => i.name === 'hit-expand-min');
  if (band) {
    const m = /(\d+(?:\.\d+)?)\s*(PX|px|rpx)/.exec(band.args || '');
    const bandPx = m ? toPx(`${m[1]}${m[2]}`, viewport) : null;
    if (bandPx !== null) {
      return { value: bandPx, source: `hit-expand-min(${band.args}) 的透明命中带` };
    }
  }

  const hasHeight = decls.has('height');
  const hasMin = decls.has('min-height');
  const height = hasHeight ? toPx(decls.get('height'), viewport) : null;
  const minHeight = hasMin ? toPx(decls.get('min-height'), viewport) : null;
  if (height === null && minHeight === null) {
    return {
      value: null,
      source: hasHeight || hasMin
        ? 'height/min-height 声明不是可换算的长度'
        : '没有 height / min-height 声明 ⇒ 高度由内容撑，静态不可判定',
    };
  }
  const borderBox = (decls.get('box-sizing') || '').toLowerCase() === 'border-box';
  const padV = verticalPadding(decls, viewport);
  const h = height === null ? 0 : height + (borderBox ? 0 : padV);
  const mh = minHeight === null ? 0 : minHeight + (borderBox ? 0 : padV);
  const parts = [];
  if (hasHeight) parts.push(`height: ${decls.get('height')}`);
  if (hasMin) parts.push(`min-height: ${decls.get('min-height')}`);
  return {
    value: Math.max(h, mh),
    source: `${parts.join(' + ')}（${borderBox ? 'border-box' : 'content-box'}）`,
  };
}

/** 声明了 min-width 时，宽度的下限（px@viewport）；没声明返回 null（宽度由内容决定，不可静态判定） */
function minWidthPx(rule, viewport) {
  const { decls } = rule;
  if (!decls.has('min-width')) return null;
  return toPx(decls.get('min-width'), viewport);
}

/* ══════════════════════════════════════════════════════════════════
 * 3. TSX 解析：找「自己挂了 onClick 的元素」+ 它们的 className
 * ══════════════════════════════════════════════════════════════════ */

/** 从 `<` 处扫到配对的 `>`（跳过 {} 里的箭头函数与字符串里的 >） */
function readTag(src, start) {
  let depth = 0;
  let quote = '';
  for (let i = start + 1; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (ch === '>' && depth === 0) return src.slice(start, i + 1);
  }
  return null;
}

/** 从 src[i]（'{'）取出配对大括号里的内容 */
function readBalanced(src, i) {
  let depth = 0;
  let quote = '';
  for (let j = i; j < src.length; j += 1) {
    const ch = src[j];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') { depth -= 1; if (depth === 0) return src.slice(i + 1, j); }
  }
  return null;
}

/** 取元素 className 里的 styles.X 名单 */
function classNamesOf(tag) {
  const ci = tag.indexOf('className');
  if (ci < 0) return [];
  const eq = tag.indexOf('=', ci);
  if (eq < 0) return [];
  const brace = tag.indexOf('{', eq);
  if (brace < 0) return [];
  const value = readBalanced(tag, brace);
  if (value === null) return [];
  return [...new Set([...value.matchAll(/styles\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))];
}

/** 找出 tsx 里所有「自己挂了 onClick」的元素 */
function findClickable(src) {
  const out = [];
  const re = /<([A-Za-z][\w.]*)/g;
  let m;
  while ((m = re.exec(src))) {
    const tag = readTag(src, m.index);
    if (tag === null) continue;
    if (!/\bonClick\s*=/.test(tag)) continue;
    out.push({
      tag: m[1],
      classes: classNamesOf(tag),
      line: src.slice(0, m.index).split(/\r?\n/).length,
    });
  }
  return out;
}

/* ══════════════════════════════════════════════════════════════════
 * 4. 自检：扫描器坏了 ⇒ 一条都没匹配 ⇒ 假绿
 * ══════════════════════════════════════════════════════════════════ */

console.log('0. 扫描器自检（防「一条都没匹配到」的假绿）');
{
  const sampleTsx = `
    <View className={styles.card}>
      <Text className={styles.hit} onClick={() => go()}>x</Text>
      <Text className={styles.no}>y</Text>
      <Button className={styles.btn} onClick={handle}>z</Button>
    </View>`;
  const clicks = findClickable(sampleTsx);
  ok('自检：认出 2 个可点元素', clicks.length === 2, `实际 ${clicks.length}`);
  ok('自检：拿到 className（hit / btn）', JSON.stringify(clicks.map((c) => c.classes[0])) === '["hit","btn"]',
    JSON.stringify(clicks.map((c) => c.classes)));

  const r44 = findRule('.a {\n  height: 44PX;\n  line-height: 44PX;\n}\n', 'a');
  ok('自检：大写 PX 是固定实尺寸', hitHeight(r44, 375).value === 44 && hitHeight(r44, 320).value === 44,
    JSON.stringify(hitHeight(r44, 375)));

  const r80 = findRule('.a {\n  height: 80rpx;\n}\n', 'a');
  const v375 = hitHeight(r80, 375).value;
  const v320 = hitHeight(r80, 320).value;
  ok('自检：80rpx 在 375 折合 40px（低于 44）', v375 === 40, `实际 ${v375}`);
  ok('自检：80rpx 在 320 折合 34.1px（低于 44）', Math.abs(v320 - 34.1333) < 0.01, `实际 ${v320}`);

  const rMin = findRule('.a {\n  min-height: 44PX;\n}\n', 'a');
  ok('自检：只有 min-height 也算达标', hitHeight(rMin, 375).value === 44, JSON.stringify(hitHeight(rMin, 375)));

  const rNone = findRule('.a {\n  color: red;\n}\n', 'a');
  ok('自检：没有高度声明 ⇒ 不可判定（判红）', hitHeight(rNone, 375).value === null);

  const rBand = findRule('.a {\n  @include hit-expand-min(44PX, 0);\n  height: 20rpx;\n}\n', 'a');
  ok('自检：hit-expand-min 的命中带算达标', hitHeight(rBand, 375).value === 44, JSON.stringify(hitHeight(rBand, 375)));

  const rPad = findRule('.a {\n  min-height: 40PX;\n  padding: 10PX 0;\n}\n', 'a');
  ok('自检：content-box 的内边距计入命中高度', Math.abs(hitHeight(rPad, 375).value - 60) < 0.01,
    JSON.stringify(hitHeight(rPad, 375)));
}

/* ══════════════════════════════════════════════════════════════════
 * 5. 全量扫描
 * ══════════════════════════════════════════════════════════════════ */

for (const scope of SCOPE) {
  console.log(`\n${scope.id}`);
  const tsxPath = path.join(ROOT, scope.dir, 'index.tsx');
  const scssPath = path.join(ROOT, scope.dir, 'index.module.scss');
  const tsxExists = fs.existsSync(tsxPath);
  const scssExists = fs.existsSync(scssPath);
  ok(`${scope.id}/文件存在`, tsxExists && scssExists, `${tsxPath} / ${scssPath}`);
  if (!tsxExists || !scssExists) continue;

  const tsx = fs.readFileSync(tsxPath, 'utf8');
  const scss = fs.readFileSync(scssPath, 'utf8');
  const clicks = findClickable(tsx);

  ok(`${scope.id}/扫到了可点元素（不是 0 个的假绿）`, clicks.length > 0, `扫到 ${clicks.length} 个`);

  const foundClasses = new Set(clicks.flatMap((c) => c.classes));
  for (const must of scope.mustCover) {
    ok(
      `${scope.id}/覆盖到 .${must}（可点控件清单没漏）`,
      foundClasses.has(must),
      `扫到的可点 class：${[...foundClasses].join(', ') || '(空)'}`
    );
  }

  // 可点却没有 className ⇒ 拿不到样式规则 ⇒ 命中区无从判定（判红）
  for (const c of clicks) {
    if (!c.classes.length) {
      ok(`${scope.id}:${c.line} <${c.tag}> 可点但没有 className`, false,
        '拿不到样式规则 ⇒ 无法确认命中区，请给它一个 className 并声明高度');
    }
  }

  // 同一个 class 可能被多个可点元素复用（如 .topAction 既是「跳过」也是「上一步」）
  // ⇒ 按 class 去重后判一次，避免同一件事被断言两遍。
  const checked = new Set();
  for (const c of clicks) {
    for (const cls of c.classes) {
      if (checked.has(cls)) continue;
      checked.add(cls);
      const rule = findRule(scss, cls);
      if (rule === null) {
        ok(`${scope.id}/.${cls} 有对应样式规则`, false,
          `在 ${scope.dir}/index.module.scss 里找不到顶层规则 .${cls} ⇒ 命中区无从判定`);
        continue;
      }
      const label = `${scope.id}/.${cls}`;

      // ① 高度：每一档视口都要 ≥44
      for (const vp of VIEWPORTS) {
        const h = hitHeight(rule, vp);
        if (h.value === null) {
          ok(`${label} 在 ${vp} 视口有可判定的命中高度`, false,
            `${h.source}\n修法：写 \`height: 44PX\`（大写 PX 不随视口缩放）或 \`min-height: 44PX\``);
          continue;
        }
        const deficit = MIN - h.value;
        const declLines = ['height', 'min-height']
          .filter((p) => rule.decls.has(p))
          .map((p) => `  · ${describeLength(rule.decls.get(p), vp)}`)
          .join('\n');
        ok(
          `${label} 在 ${vp} 视口的命中高度 ≥${MIN}px`,
          deficit <= 0.001,
          deficit > 0.001
            ? `只有 ${h.value.toFixed(1)}px，差 ${deficit.toFixed(1)}px\n` +
              `  · 来源：${h.source}\n` +
              `${declLines}\n` +
              `  · 修法：改成实尺寸 \`44PX\`（大写 PX 不随视口缩放），或加 \`min-height: 44PX\``
            : ''
        );
      }

      // ② 宽度：只有声明了 min-width 才判（文案型控件的宽度静态不可判定）
      const mw = minWidthPx(rule, PRIMARY_VIEWPORT);
      if (mw !== null) {
        ok(`${label} 的 min-width ≥${MIN}px`, mw >= MIN,
          `min-width: ${rule.decls.get('min-width')} → ${PRIMARY_VIEWPORT} 视口折合 ${mw.toFixed(1)}px，差 ${(MIN - mw).toFixed(1)}px`);
      }

      // ③ line-height 必须跟着 height 走（按钮靠 line-height 垂直居中，不一致文字会偏）
      const hPx = toPx(rule.decls.get('height'), PRIMARY_VIEWPORT);
      const lhPx = toPx(rule.decls.get('line-height'), PRIMARY_VIEWPORT);
      if (hPx !== null && lhPx !== null) {
        ok(`${label} 的 line-height 与 height 一致（文字才垂直居中）`, Math.abs(lhPx - hPx) <= 0.5,
          `height: ${rule.decls.get('height')} → ${hPx.toFixed(1)}px，line-height: ${rule.decls.get('line-height')} → ${lhPx.toFixed(1)}px，差 ${Math.abs(lhPx - hPx).toFixed(1)}px`);
      }
    }
  }
}

/* ══════════════════════════════════════════════════════════════════
 * 6. 收尾
 * ══════════════════════════════════════════════════════════════════ */

console.log('\n' + '-'.repeat(64));
if (failures.length) {
  for (const f of failures) console.log('  FAIL ' + f);
  console.log(`\nPASS ${pass} / FAIL ${failures.length}（共 ${pass + failures.length} 条断言）`);
  console.log('同意层 / 引导层命中区静态门禁：红 —— 有可点控件低于 44px，或压根判不出来');
  process.exit(1);
}
console.log(`PASS ${pass} / FAIL 0（共 ${pass} 条断言）`);
console.log('同意层 / 引导层命中区静态门禁：全绿');
