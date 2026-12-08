#!/usr/bin/env node
/**
 * verify-contrast-strong.mjs —— 对比度定点修复的静态门禁。
 *
 * 背景（2026-10-24 视觉巡检基线）：11 页全 FAIL，四类硬伤
 *   ① tabBar 未选中 #999(2.85) / 选中 #FF7A45(2.59)
 *   ② 品牌色文字 on 白底 2.59（briefing/library/calendar/ledger/shopping/sxm）
 *   ③ 白字 on 品牌钮 2.59；白字 on 金钮 #F7BA1E 1.75
 *   ④ 禁用灰 $color-text-disabled(#c9cdd4,1.59) 被误用于**非禁用**正文（全仓 20+ 处）
 *
 * 解法分两路，互不混淆：
 *   A. 新增 `--brand-strong` / `$color-primary-strong` / `$color-secondary-strong`
 *      同色系加深变体，只用于「品牌色文字」与「白字品牌控件」；大场面背景仍用原色。
 *   B. 禁用灰逐点改 $color-text-tertiary(#657080,5.02) —— theme.scss 注释明确
 *      「禁用态有意豁免对比度」，所以**不动变量本身**，只改误用点。
 *
 * 断言口径（务必收窄，别写成符号级）：
 *   · 「文件里出现 $color-primary」会同时命中合法用法（渐变/背景），是假绿判据；
 *   · 一律框到 **具体类名的那一段**，并用 `ok(...) === true` 严格判（不返回原因串）。
 *
 * 用法: node .tools/verify-contrast-strong.mjs
 * 退出码: 0 = 全绿；1 = 有断言失败
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
let pass = 0;
let fail = 0;

function ok(name, cond) {
  if (cond === true) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
  return cond === true;
}

/** 读文件，找不到直接炸（静默返回空串会让断言全绿，是最危险的假绿） */
function read(rel) {
  const p = path.join(ROOT, rel);
  if (!fs.existsSync(p)) throw new Error(`文件不存在: ${rel}`);
  return fs.readFileSync(p, 'utf8');
}

/**
 * 取「某个类名选择器的那一段」：从 `.className {` 起到与之匹配的 `}`。
 *
 * ⚠️ 两个必须处理的现实：
 *  1) 锚点是**行首的 `.className`** 且右侧只能是空白 + `{`。否则 `.tab` 会抢先
 *     匹配到 `.tabActive`（前缀包含），抓到错误的块 —— 符号级判据的典型假红。
 *  2) 同一类名可能出现多次（组合选择器 `.tab,\n.tabActive {` + 单独规则
 *     `.tabActive {`）。只取第一段会漏掉后面真正改了颜色的那段。
 *     故返回**所有**匹配块，由断言侧判断「任一段满足」。
 * 3) 类名允许行首空白（缩进嵌套规则，如 calendar 的 `.dim { .cellDay { } }`）——
 *    2026-10-24 前不支持缩进，导致 `.dim .cellDay` 的禁用灰误用一直抓不到，
 *    运行时巡检报硬伤才发现。缩进只允许空白字符，`&.cellDay` 仍不匹配
 *    （那种是状态复合，语义不同）。
 */
function blocksOf(src, className) {
  const re = new RegExp(`(^|\\n)[ \\t]*\\.${className}\\s*\\{`, 'g');
  const out = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    const start = m.index + m[0].length;
    let depth = 1;
    let i = start;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    out.push(src.slice(start, i - 1));
    re.lastIndex = i;
  }
  return out;
}

/** 剥掉 scss 注释。比「某字符串是否出现」的断言**必须先剥注释**：
 *  解释性注释里往往照抄了被禁掉的那个值（例："原来是 rgba(255,255,255,0.14) 的白膜"），
 *  不剥就会自己命中自己 —— 2026-10-24 J9 就是这么被自己的说明误杀成红的。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** 单块版：只在该类只出现一次时用（出现多次会抛，防止断言 silently 看漏） */
function blockOf(src, className) {
  const blocks = blocksOf(src, className);
  if (blocks.length > 1) {
    throw new Error(`.${className} 在文件中出现 ${blocks.length} 段，请改用 blocksOf（单块判据会漏）`);
  }
  return blocks[0] ?? null;
}

console.log('对比度定点修复门禁 (verify:contrast)');
console.log('──────────────────────────────────────────────────────────');

// ============ A. strong 变体已定义且注入 ============
try {
  const theme = read('src/store/theme.ts');
  const presets = theme.slice(theme.indexOf('THEME_PRESETS'), theme.indexOf('];', theme.indexOf('THEME_PRESETS')));

  ok('A1 theme.ts 四个预设都带 strong 字段（4/4）', (presets.match(/strong:/g) || []).length === 4);
  ok('A2 strong 取值是加深变体而非原色', presets.includes("strong: '#C7371A'") && presets.includes("strong: '#3560B8'"));
  ok('A3 brandVars 注入 --brand-strong', /--brand-strong['"]?\s*:\s*theme\.strong/.test(theme));

  const scss = read('src/styles/theme.scss');
  // 2026-11-20：token 改为 var(--dm-*, 浅色回退)，断言认回退值，保证浅色语义不变。
  ok('A4 theme.scss 定义 $color-primary-strong', /\$color-primary-strong\s*:\s*(?:var\([^,]+,\s*#c7371a\)|#c7371a)/i.test(scss));
  ok('A5 theme.scss 定义 $color-secondary-strong', /\$color-secondary-strong\s*:\s*(?:var\([^,]+,\s*#3560b8\)|#3560b8)/i.test(scss));
  // $color-text-disabled 必须保持原值：theme.scss 注释明确禁用态有意豁免对比度，
  // 改它会削弱「禁用」的视觉语义。修法是逐点改误用处，不是改变量。
  ok('A6 $color-text-disabled 保持 #c9cdd4（禁用态豁免是有意设计，不许顺手改变量）', /\$color-text-disabled\s*:\s*#c9cdd4/i.test(scss));
} catch (e) {
  ok('A 组读取失败: ' + e.message, false);
}

// ============ B. tabBar 配置色加深 ============
try {
  const cfg = read('src/app.config.ts');
  const tab = cfg.slice(cfg.indexOf('tabBar:'));
  ok('B1 tabBar 未选中色 #657080（原 #999999 仅 2.85:1）', tab.includes("color: '#657080'"));
  ok('B2 tabBar 选中色 #C7371A（原 #FF7A45 仅 2.59:1）', tab.includes("selectedColor: '#C7371A'"));
} catch (e) {
  ok('B 组读取失败: ' + e.message, false);
}

// ============ C. 品牌色文字 / 白字控件改 strong ============
// 每条形如：文件 → 类名 → 期望在该类块内出现的字符串。
// ⚠️ 期望串分两种，别混：
//   · `--brand-strong` —— 走 CSS 变量（页面注入了 brandVars，随主题切换）
//   · `$color-primary-strong` / `$color-secondary-strong` —— SCSS 变量（写死加深色，
//     用于该文件本来就用 SCSS 色而非 var(--brand) 的地方）
// 判「走变量还是写死」要看该行**原来**用的是什么，不能一律要求 --brand-strong。
const STRONG_POINTS = [
  ['src/pages/briefing/index.module.scss', 'locateBtn', '$color-primary-strong'],
  ['src/pages/briefing/index.module.scss', 'intelNoteCta', '$color-primary-strong'],
  ['src/pages/briefing/index.module.scss', 'intelNoteText', 'color-text-tertiary'],
  ['src/pages/briefing/index.module.scss', 'intelLeadTag', 'color-text-tertiary'],
  // 2026-10-27：底部 AI 输入条撤除后，sendButton / aiGeneratedTag / chatHint 三个类随之删除。
  // 它们守的东西没消失，只是换了载体（pages/assistant 复用的同名组件）：
  //   · 「AI 生成内容」合规标识必须可见 —— msgLabel 接替 aiGeneratedTag；
  //   · 次级说明文字必须够深 —— memoryFootnoteText（记忆溯源，用户要点开看依据）接替 chatHint。
  // ⚠️ 不拿 .input 顶替：它本来就没有 color 规则，断言「含 color-text」只会是编的。
  ['src/components/AiAssistant/index.module.scss', 'msgLabel', 'color-text-tertiary'],
  ['src/components/AiAssistant/index.module.scss', 'memoryFootnoteText', 'color-text-tertiary'],
  ['src/pages/library/index.module.scss', 'aiEditBtn', '--brand-strong'],
  ['src/pages/library/index.module.scss', 'aiGoBtn', '--brand-strong'],
  ['src/pages/library/index.module.scss', 'aiSaveBtn', '--brand-strong'],
  ['src/pages/library/index.module.scss', 'newsSource', 'color-secondary-strong'],
  ['src/pages/library/index.module.scss', 'feedbackActive', '--brand-strong'],
  ['src/pages/library/index.module.scss', 'whyToggle', '--brand-strong'],
  // 2026-11-11：真实渲染门禁（verify:contrast-render）实测「载入更多」按钮
  // 文字 var(--brand-primary,#ee5a29) 压 var(--brand-soft,#FFF3EC) 只有 3.15:1。
  // 它是可点的次级按钮，不是品牌主按钮 ⇒ 走 strong 档（#C7371A 压 #FFF3EC = 4.95:1）。
  ['src/pages/library/index.module.scss', 'loadMore', '--brand-strong'],
  ['src/pages/calendar/index.module.scss', 'qaBtn', '--brand-strong'],
  ['src/pages/calendar/index.module.scss', 'syncButton', '--brand-strong'],
  ['src/pages/mine/index.module.scss', 'subButton', '--brand-strong'],
  ['src/pages/mine/index.module.scss', 'linkText', '--brand-strong'],
  ['src/pages/ledger/index.module.scss', 'catExport', '--brand-strong'],
  ['src/pages/ledger/index.module.scss', 'fab', '--brand-strong'],
  ['src/pages/shopping/index.module.scss', 'addBtn', '--brand-strong'],
  ['src/pages/shopping/index.module.scss', 'actionBtn', '--brand-strong'],
  ['src/pages/shopping/index.module.scss', 'cheapest', '--brand-strong'],
  ['src/pages/sxm/index.module.scss', 'tabActive', '--brand-strong'],
  ['src/pages/sxm/index.module.scss', 'verdictPick', 'color-secondary-strong'],
  ['src/pages/inbox/index.module.scss', 'addButton', '--brand-strong'],
  ['src/pages/learn/index.module.scss', 'makeupBtn', '--brand-strong'],
  ['src/pages/learn/index.module.scss', 'statNumOn', '--brand-strong'],
  ['src/pages/learn/index.module.scss', 'doneBadge', '--brand-strong'],
  // 2026-10-24 运行时巡检逮到的三处漏网（首轮静态扫描没覆盖组件目录与 chip 激活态）
  ['src/components/IntelGroupCard/index.module.scss', 'itemIndex', '$color-primary-strong'],
  ['src/components/TagChip/index.module.scss', 'active', '$color-primary-strong'],
  ['src/components/PartnerEntry/index.module.scss', 'action', '--brand-strong']
];
console.log('\nC 组 品牌色文字/白字控件 → strong（逐类名定位）');
for (const [file, cls, expect] of STRONG_POINTS) {
  try {
    const src = read(file);
    // 用 blocksOf：同一类名可能有多段（组合选择器 + 单独规则），任一段含期望串即算过
    const blocks = blocksOf(src, cls);
    const hit = blocks.some((b) => b.includes(expect));
    ok(`C ${cls} (${file.split('/').slice(-2)[0]}) 含 ${expect}`, blocks.length > 0 && hit);
  } catch (e) {
    ok(`C ${cls} 读取失败: ${e.message}`, false);
  }
}

// ============ D. 禁用灰误用点已改 tertiary ============
const TERTIARY_POINTS = [
  ['src/pages/library/index.module.scss', 'sectionBarHint'],
  ['src/pages/library/index.module.scss', 'dataMetaText'],
  ['src/pages/library/index.module.scss', 'aiHeadHint'],
  ['src/pages/library/index.module.scss', 'newsTime'],
  ['src/pages/library/index.module.scss', 'aiLabel'],
  ['src/pages/library/index.module.scss', 'time'],
  ['src/pages/library/index.module.scss', 'disclaimerText'],
  ['src/pages/library/index.module.scss', 'blockEmpty'],
  ['src/pages/calendar/index.module.scss', 'weekDay'],
  ['src/pages/calendar/index.module.scss', 'statsTitle'],
  // 2026-10-24：其他月日期是信息性占位而非失效控件，豁免口径修正——
  // 运行时巡检实测 1.59:1 报硬伤。blocksOf 已支持缩进嵌套才能抓到它。
  ['src/pages/calendar/index.module.scss', 'cellDay'],
  ['src/pages/calendar/index.module.scss', 'todoDue'],
  ['src/pages/mine/index.module.scss', 'cardTitle'],
  ['src/pages/mine/index.module.scss', 'subSectionTitle'],
  ['src/pages/mine/index.module.scss', 'entryArrow'],
  ['src/pages/mine/index.module.scss', 'valueHint'],
  ['src/pages/mine/index.module.scss', 'arrow'],
  ['src/pages/mine/index.module.scss', 'platformHint'],
  ['src/pages/mine/index.module.scss', 'dndSep'],
  ['src/pages/learn/index.module.scss', 'recHint'],
  ['src/pages/learn/index.module.scss', 'courseArrow'],
  ['src/pages/shopping/index.module.scss', 'hint'],
  ['src/pages/shopping/index.module.scss', 'adDividerText']
];
console.log('\nD 组 禁用灰误用 → tertiary（逐类名定位，且必须不再用 disabled）');
for (const [file, cls] of TERTIARY_POINTS) {
  try {
    const src = read(file);
    const blocks = blocksOf(src, cls);
    // 该类的**所有**段都不能再用 disabled，且至少一段用了 tertiary
    const noDisabled = blocks.every((b) => !b.includes('$color-text-disabled'));
    const hasTertiary = blocks.some((b) => b.includes('$color-text-tertiary'));
    ok(`D ${cls} (${file.split('/').slice(-2)[0]}) 改 tertiary 且不再用 disabled`, blocks.length > 0 && noDisabled && hasTertiary);
  } catch (e) {
    ok(`D ${cls} 读取失败: ${e.message}`, false);
  }
}

// ============ E. 金色按钮改深字（白字无解） ============
try {
  const src = read('src/pages/briefing/index.module.scss');
  const blk = blockOf(src, 'tipAction');
  ok('E1 briefing tipAction 金底改深色字（白字 on #F7BA1E 仅 1.75:1，无解）', blk !== null && blk.includes('$color-text-primary'));
} catch (e) {
  ok('E 组读取失败: ' + e.message, false);
}

// ============ F. learn 三语种 accent 加深（数据源） ============
try {
  const src = read('src/data/learn.ts');
  ok('F1 en accent #2F6DB5（原 #4A90D9 仅 3.15:1）', src.includes("accent: '#2F6DB5'"));
  ok('F2 ja accent #C7394A（原 #E8636F 仅 3.4:1）', src.includes("accent: '#C7394A'"));
  ok('F3 ko accent #5B4FC4（原 #7C6FE0 仅 4.2:1）', src.includes("accent: '#5B4FC4'"));
} catch (e) {
  ok('F 组读取失败: ' + e.message, false);
}

// ============ G. 三页补 brandVars（消除回退蓝与主题橙不一致） ============
console.log('\nG 组 三页根节点注入 brandVars');
for (const [file, marker] of [
  ['src/pages/library/index.tsx', 'style={brandVars(theme'],
  ['src/pages/inbox/index.tsx', 'style={brandVars(theme'],
  ['src/pages/learn/index.tsx', 'style={brandVars(theme']
]) {
  try {
    const src = read(file);
    ok(`G ${file.split('/').slice(-2)[0]} 根 View 注入 brandVars`, src.includes(marker) && src.includes('styles.page'));
  } catch (e) {
    ok(`G ${file} 读取失败`, false);
  }
}

// ============ H. FAB 浮层收缩 + 滚动收起 ============
try {
  const ai = read('src/components/AiAssistant/index.module.scss');
  // blocksOf：.wrapper 有两段（基础规则 + @media (min-width:500px) 里的宽屏适配），
  // blockOf 单块版会抛「出现 2 段」——2026-10-24 blocksOf 支持缩进嵌套后抓到第二段。
  const wBlks = blocksOf(ai, 'wrapper');
  ok('H1 AiAssistant wrapper 收缩为 width:max-content（原 left:0;right:0 全宽 → 幻影遮挡）',
    wBlks.some((b) => b.includes('width: max-content')));
  ok('H2 wrapper 有收起过渡（transform/opacity 200ms）',
    wBlks.some((b) => b.includes('transition: transform 200ms')));
  ok('H3 尊重 prefers-reduced-motion（动效可关，20 款 App 共同结论）',
    ai.includes('prefers-reduced-motion'));

  const tsx = read('src/components/AiAssistant/index.tsx');
  ok('H4 滚动监听挂在真实滚动容器 .taro_page（挂 window 收不到 Taro 内部滚动）',
    tsx.includes("document.querySelector('.taro_page')"));
  ok('H5 下滑阈值 8px 且 48px 内视为顶部常驻', /dy > 8/.test(tsx) && /y <= 48/.test(tsx));
  ok('H6 面板打开时强制显示（对话中收起会让用户以为 AI 消失）',
    /fabHidden && !open/.test(tsx));
  // H7-H9：底部内容右避让。球固定在右下角，全宽底部元素会被它的盒子压住
  // （2026-10-24 巡检实测：免责声明 11-13% / 隐私卡 7% / 社区入口 8%）。
  // 避让量 160rpx = 球 ≈108rpx + right:24rpx + 余量。
  ok('H7 briefing disclaimerFooter 右避让 160rpx（巡检实测被球压 11-13%）',
    (blockOf(read('src/pages/briefing/index.module.scss'), 'disclaimerFooter') || '').includes('160rpx'));
  ok('H8 mine privacyCard 右避让 160rpx（巡检实测被球压 7%）',
    (blockOf(read('src/pages/mine/index.module.scss'), 'privacyCard') || '').includes('margin-right: 160rpx'));
  ok('H9 learn communityEntry 右避让 160rpx（巡检实测被球压 8%）',
    (blockOf(read('src/pages/learn/index.module.scss'), 'communityEntry') || '').includes('160rpx'));
} catch (e) {
  ok('H 组读取失败: ' + e.message, false);
}

// ============ J. 日志级别：信息不进 error 通道，故障必须留痕 ============
try {
  const bp = read('src/pages/briefing/index.tsx');
  // 2026-12-04 A-01：ledger brief 加载已从晨报下沉账本页；这里守「不要再把日志/加载带回来」。
  ok('J1 晨报已移除 ledger brief 加载（A-01 下沉账本页）', !/ledger brief/.test(bp));
} catch (e) {
  ok('J 组读取失败: ' + e.message, false);
}

// ============ I. 订阅记录：三态分明 + 云端通道（2026-10-27 改走 WorkBuddy 云） ============
try {
  const src = read('src/pages/membership/index.tsx');
  const lang = read('src/store/language.ts') + read('src/store/language.en.ts');
  const svc = read('src/services/cloudOrders.ts');

  ok('I2 渲染分支区分 ordersError 与 orders.length===0', /ordersError && orders\.length === 0/.test(src));
  ok('I3 中英文都有 ordersError / common.retry / ordersNeedLogin 键',
    (lang.match(/'mine\.ordersError':/g) || []).length === 2 &&
    (lang.match(/'common\.retry':/g) || []).length === 2 &&
    (lang.match(/'mine\.ordersNeedLogin':/g) || []).length === 2);

  /* 2026-12-08（P1-4）：判据从「页面必须直接调 ordersListOwn」改成「页面走按端分流的
     唯一入口」。旧口径正好是缺陷的成因：ordersListOwn 读 WorkBuddy 云库，而小程序
     没有 WorkBuddy 会话（getSession 在非 H5 恒 null）⇒ weapp 恒 no-session
     ⇒ 已登录用户看到「登录后查看订阅记录」。
     现在：页面只调 ordersListMine；分流写在 cloudOrders 里
     （weapp→ordersList 云函数，H5→ordersListOwn 云库），这里两条都框住。
     ⚠️ 必须剥注释：函数体里的说明文字照抄了 `setOrdersError(true)` 这个符号本身，
     不剥会把注释里的字样算成一次真实调用（第一次写这条断言就是这么误红的）。 */
  const loadAt = src.indexOf('const loadOrders');
  const loadRaw = loadAt >= 0 ? src.slice(loadAt, src.indexOf('}, []);', loadAt)) : '';
  const loadBlock = loadRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  ok('I1 loadOrders 函数体可定位', loadBlock.length > 0);
  ok('I4 订阅记录走按端分流的 ordersListMine（weapp→ordersList 云函数，H5→orders 云库）',
    /ordersListMine\(/.test(loadBlock) &&
      !/ordersListOwn\(/.test(loadBlock) &&
      /process\.env\.TARO_ENV === 'weapp' \? listWeapp\(limit\) : ordersListOwn\(limit\)/.test(svc));

  /* 三态：ok / no-session / db-error。「没登录」不是故障，不能给重试按钮。 */
  const noAuthAt = loadBlock.indexOf("res.reason === 'no-session'");
  const errAt = loadBlock.indexOf('setOrdersError(true)');
  ok('I4a 未登录走独立分支（no-session），不当成加载失败',
    noAuthAt >= 0 && /no-session[\s\S]{0,220}?setOrdersNoAuth\(true\)/.test(loadBlock));
  ok('I4b 置 ordersError 的只有 db-error 一条路径，且在未登录判断之后',
    errAt > noAuthAt, `noAuth@${noAuthAt} err@${errAt}`);

  const renderAt = src.indexOf('{/* ===== 订阅记录 ===== */}');
  const renderBlock = renderAt >= 0 ? src.slice(renderAt, src.indexOf('{/* B-02', renderAt)) : '';
  ok('I5 未登录态优先于失败态渲染，并用独立文案（不回落「暂无支付记录」）',
    /ordersNoAuth \?[\s\S]{0,320}?mine\.ordersNeedLogin/.test(renderBlock));
  ok('I5b 未登录分支里没有「重试」（重试不会让人变成已登录）',
    !/ordersNoAuth[\s\S]{0,320}?orderRetry/.test(renderBlock));

  /* 做不到的入口一个都不给：退款要服务端调支付通道退款接口，网页端没有这条通道。 */
  ok('I6 退款按钮受 refundAvailable 约束（网页端不渲染退款）',
    /const canRefund =\s*refundAvailable/.test(src));

  /* 服务层契约：owner_id 由数据库填，客户端既不写也不读。 */
  const cols = /const ORDER_COLUMNS = '([^']*)'/.exec(svc);
  ok('I7a 查询列里没有 owner_id（客户端不该拿到 owner 字段）',
    Boolean(cols) && cols[1].length > 20 && !cols[1].includes('owner_id'));
  ok('I7b 写入载荷里没有 owner_id（由 DEFAULT auth.uid() 服务端填充）', !/owner_id\s*:/.test(svc));
  ok('I8 未登录直接返回 no-session（不把未登录算成后端故障）',
    /if \(!session\) return \{ ok: false, reason: 'no-session' \}/.test(svc));
  ok('I9 金额按分→元换算且 NaN 有兜底（否则界面出现「¥NaN」）',
    /Number\.isFinite\(cents\)/.test(svc) && /\/ 100/.test(svc));
  ok('I10 拉取有超时（请求悬住时不能永远停在「…」）',
    /LIST_TIMEOUT_MS/.test(svc) && /abortSignal\(controller\.signal\)/.test(svc));
} catch (e) {
  ok('I 组读取失败: ' + e.message, false);
}

// ============ K. 情报条目卡片化（2026-10-24 对标 weapp-benchmark P1-2） ============
// 网易新闻精选形态：卡片单条（醒目标题 + 配图 + 见解）。三条断言各守一个不变量：
// 浅灰面（不能白面白底看不见）、来源 chip 的白底+tertiary（5.02:1）、
// 正文保持 secondary（不抢导语层级，medium 字重提供醒目）。
try {
  const scss = read('src/components/IntelGroupCard/index.module.scss');
  const itemBlocks = blocksOf(scss, 'item');
  ok('K1 情报条目浅灰面 $color-bg-page（嵌套白卡内的卡片层次，白面会看不见）',
    itemBlocks.length > 0 && itemBlocks.some((b) => b.includes('$color-bg-page')));
  const srcBlocks = blocksOf(scss, 'itemSource');
  ok('K2 来源 chip 白底 $color-bg-card + tertiary 字（#657080 on #fff = 5.02:1）',
    srcBlocks.length > 0 && srcBlocks.some((b) => b.includes('$color-text-tertiary') && b.includes('$color-bg-card')));
  const textBlocks = blocksOf(scss, 'itemText');
  ok('K3 条目正文保持 secondary 色 + medium 字重（醒目但不抢导语层级）',
    textBlocks.length > 0 && textBlocks.some((b) => b.includes('$color-text-secondary') && b.includes('$font-weight-medium')));
  const shareBlocks = blocksOf(scss, 'shareBtn');
  ok('K4 分享按钮热区 ≥44px（88rpx 或 44PX；320 档 88rpx 只有 37.5px，故允许真实 px）',
    shareBlocks.length > 0 &&
      shareBlocks.some((b) => b.includes('min-height: 44PX') || b.includes('min-height: 88rpx')));
} catch (e) {
  ok('K 组读取失败: ' + e.message, false);
}

// ============ J. 运行时巡检实测的「白字压在浅橙上」（2026-10-24 补） ============
// 这几处此前**都不在本清单里** —— 静态清单是按类名逐条加的，漏一条就等于没有保护。
// 数值来自 cdp-probe 真页面实测（先关开屏/同意遮罩再量）：
//   · --brand(#FF7A45) 上白字 2.59；--brand-strong(#C7371A) 上白字 5.26
//   · $color-sub-gradient(#ff9a76→#ff7a45) 上白字 2.07 / 2.59
console.log('\nJ 组 巡检实测白字过淡 → 品牌深色');
const J_POINTS = [
  ['src/components/ConsentGate/index.module.scss', 'consentAgree', '--brand-strong', '首启同意按钮（每个新用户第一个按钮）'],
  ['src/pages/learnCommunity/index.module.scss', 'postButton', '$color-brand-solid', '社区发布'],
  ['src/pages/inbox/index.module.scss', 'extractButton', '--brand-strong', 'AI 提取'],
  ['src/pages/mine/index.module.scss', 'subCard', '--brand-strong', '付费卡底（卡内 14 处文字）'],
  // 2026-11-10：真实渲染门禁在登录屏逮到的 3 处橙底 2.59:1（浅橙 #ff7a45 白字/勾选符未达 AA），
  // 改 strong 变体 #c7371a（5.26:1）。静态清单补锁，否则下次回归仍漏。
  ['src/pages/login/index.module.scss', 'codeBtn', '$color-brand-solid', '获取验证码按钮底色（白字压浅橙 2.59:1）'],
  ['src/pages/login/index.module.scss', 'privacyBox', '$color-primary-strong', '隐私勾选符（☐ 压白卡 2.59:1）'],
  ['src/pages/login/index.module.scss', 'rememberBox', '$color-primary-strong', '记住登录勾选符（☑ 压白卡 2.59:1）'],
  // 2026-11-10：真实渲染门禁第二轮在登录屏又逮到 2 处 4.32:1（卡片半透叠 .screen 桃色渐变，真实底色≈#FFEAE1；
  // $color-text-tertiary(#657080) 压它 4.32:1 未达 AA 4.5）；改 secondary(#4e5969)≈6.1:1。静态清单补锁。
  ['src/pages/login/index.module.scss', 'privacyText', '$color-text-secondary', '隐私说明（tertiary 压桃色底 4.32:1）'],
  ['src/pages/login/index.module.scss', 'rememberHint', '$color-text-secondary', '记住登录提示（tertiary 压桃色底 4.32:1）'],
  // 2026-11-19：papers 选中单元的文字压在 .unitChipActive 的 rgba(199,55,26,.08) 底上
  // （叠白卡后 rgb(246,231,223)），$color-primary-strong 实测 4.36:1 未达 AA；
  // 换本页专用加深色 #a82c13 后 5.74:1。两处（单元号 14.6px / 单元名 11.4px）都要锁。
  ['src/pages/papers/index.module.scss', 'unitCodeActive', '$paper-active-ink', '真题库选中单元号（4.36:1 → 5.74:1）'],
  ['src/pages/papers/index.module.scss', 'unitNameActive', '$paper-active-ink', '真题库选中单元名（4.36:1 → 5.74:1）']
];
for (const [file, cls, expect, why] of J_POINTS) {
  try {
    // ⚠️ 必须剥注释：这些块的说明文字里**照抄了** `--brand-strong`（"换 --brand-strong 后…"），
    // 不剥的话把 background 改回 --brand 也照样 PASS —— 变异测试实测 NOT-CAUGHT 抓到的就是这个。
    const blocks = blocksOf(stripComments(read(file)), cls);
    ok(`J ${cls} 用 ${expect}（${why}）`, blocks.length > 0 && blocks.some((b) => b.includes(expect)));
  } catch (e) {
    ok(`J ${cls} 读取失败: ${e.message}`, false);
  }
}
// J5 付费卡内文字不得再用 75% 白：深橙底上只有 3.58:1，小字号过不了 AA
try {
  const mineScss = read('src/pages/mine/index.module.scss');
  const FADED = ['subTitle', 'subDesc', 'subscribedUntil', 'planLabel', 'planPrice', 'planUnit', 'lockTitle', 'lockBody', 'lockLose'];
  const bad = FADED.filter((cls) => {
    const blocks = blocksOf(mineScss, cls);
    return blocks.some((b) => /rgba\(255, 255, 255, 0\.75\)/.test(b));
  });
  ok(`J5 付费卡 9 个文字类均不用 75% 白（违规：${bad.join(',') || '无'}）`, bad.length === 0);
  // J6 金色不能承载正文：$color-gold(#f7ba1e) 在深橙底 2.22、浅橙底 1.09，任何主题都过不了
  const lockBlocks = blocksOf(mineScss, 'lockTitle');
  ok('J6 lockTitle 不再用 $color-gold（任何橙底都 <4.5）',
    lockBlocks.length > 0 && lockBlocks.every((b) => !b.includes('$color-gold')));
} catch (e) {
  ok('J5/J6 读取失败: ' + e.message, false);
}
// J7/J8 「真禁用」必须有自己的 [disabled] 规则：disabledAttr() 只治「假 disabled」，
// 真禁用时 WeUI 会把字染成 rgba(255,255,255,.6)，浅底上等于按钮消失。
// （history .clearButton 断言已随该页并入热点页移除，2026-10-25。）
try {
  const mineScss2 = read('src/pages/mine/index.module.scss');
  const subBtn = blocksOf(mineScss2, 'subButton');
  ok('J8 mine .subButton 自带 [disabled] 规则（防回退）',
    subBtn.length > 0 && subBtn.some((b) => b.includes('[disabled]')));
} catch (e) {
  ok('J8 读取失败: ' + e.message, false);
}

// ============ J9 – J15. 第二轮巡检（修正「渐变当白底」口径后仍不合格的项） ============
// 这批的成因与 J1–J8 不同，不是「白字压在浅橙按钮上」，而是三类：
//   ① 半透明白膜把深底提亮（.planCard / .planCardActive）；
//   ② 把 `$color-text-disabled`(#c9cdd4) 当**内容**色用（成就进度、动态时间戳）；
//   ③ 旧品牌深色 `--brand-deep`(#e85d2a) 当正文色（3.07–3.20:1）。
// 数值全部来自 .tmp-verify/run-sweep.mjs 真页面实测（先点掉开屏 + 同意遮罩再量）。
try {
  const mineScss3 = stripComments(read('src/pages/mine/index.module.scss'));
  const pc = blocksOf(mineScss3, 'planCard');
  const pca = blocksOf(mineScss3, 'planCardActive');
  ok('J9 mine .planCard 不再用白色蒙版（白膜把 brand-strong 提亮 → 白字 3.83:1）',
    pc.length > 0 && pc.every((b) => !/rgba\(255,\s*255,\s*255/.test(b)));
  ok('J9b mine .planCardActive 也不提亮（选中态由白边框 + 阴影表达）',
    pca.length > 0 && pca.every((b) => !/rgba\(255,\s*255,\s*255/.test(b)));
  const planText = [...blocksOf(mineScss3, 'planLabel'), ...blocksOf(mineScss3, 'planUnit')];
  ok('J10 mine .planLabel/.planUnit 用纯白（92%/90% 白没有余量）',
    planText.length >= 2 && planText.every((b) => b.includes('$color-text-white') && !/rgba\(255,\s*255,\s*255/.test(b)));
} catch (e) {
  ok('J9/J10 读取失败: ' + e.message, false);
}

try {
  const lc = stripComments(read('src/pages/learnCommunity/index.module.scss'));
  const meta = [...blocksOf(lc, 'badgeDesc'), ...blocksOf(lc, 'postTime')];
  ok('J11 learnCommunity 成就进度/动态时间不误用禁用灰（#c9cdd4 白底 1.5:1）',
    meta.length >= 2 && meta.every((b) => !b.includes('$color-text-disabled')));
  const headSub = blocksOf(lc, 'headSub');
  ok('J11b learnCommunity .headSub 不用 88% 白（实测 4.49:1，差 0.01 落榜）',
    headSub.length > 0 && headSub.every((b) => !/rgba\(255,\s*255,\s*255,\s*0\.88\)/.test(b)));
} catch (e) {
  ok('J11 读取失败: ' + e.message, false);
}

try {
  const sq = stripComments(read('src/pages/search/index.module.scss'));
  const st = blocksOf(sq, 'scopeTabTextActive');
  ok('J12 search .scopeTabTextActive 用 --brand-strong（原 --brand-deep 3.20:1）',
    st.length > 0 && st.some((b) => b.includes('--brand-strong')) && st.every((b) => !b.includes('var(--brand-deep')));
} catch (e) {
  ok('J12 读取失败: ' + e.message, false);
}

try {
  const cal = stripComments(read('src/pages/calendar/index.module.scss'));
  // 去掉注释再比顺序：注释里也写着 `.today`/`.selected`，直接 indexOf 会被自己的解释误杀
  const calCode = cal.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const today = blocksOf(cal, 'today');
  const sel = blocksOf(cal, 'selected');
  ok('J13 calendar .today .cellDay 底色用 --brand-strong（原 --brand 渐变最亮档白字 2.59）',
    today.length > 0 && today.some((b) => b.includes('--brand-strong') && !/var\(--brand,/.test(b)));
  ok('J14 calendar .today 规则排在 .selected 之后（今天恰被选中时白字必须赢，原 1.35:1）',
    calCode.indexOf('.today {') > -1 &&
      calCode.indexOf('.selected {') > -1 &&
      calCode.indexOf('.today {') > calCode.indexOf('.selected {'));
  ok('J14b calendar .selected .cellDay 不用 --brand-deep（#e85d2a 浅底 3.07:1）',
    sel.length > 0 && sel.every((b) => !b.includes('var(--brand-deep')));
} catch (e) {
  ok('J13/J14 读取失败: ' + e.message, false);
}

try {
  const learnScss = stripComments(read('src/pages/learn/index.module.scss'));
  const freeze = blocksOf(learnScss, 'freezeText');
  ok('J15 learn .freezeText 用 #0b57c9（#1266e0 在浅蓝冻结卡上实测 4.36:1）',
    freeze.length > 0 && freeze.some((b) => /#0b57c9/i.test(b)));
  // J16 语种激活页签：原来底色是紫→粉渐变，白字压 #ec4899 只有 3.53:1
  const langTabActive = blocksOf(learnScss, 'langTabActive');
  ok('J16 learn .langTabActive 不用紫→粉渐变底（白字压 #ec4899 仅 3.53:1）',
    langTabActive.length > 0 && langTabActive.every((b) => !/ec4899|8b5cf6/i.test(b)));
  // J17 更隐蔽的一层：.tsx 给激活项写了内联 `color: accent`，**内联优先于 class**，
  //     于是蓝字压在自己的彩色底上 = 1.50:1。这条断言守的是内联样式本身，不是 scss。
  const learnTsx = read('src/pages/learn/index.tsx');
  ok('J17 learn 语种激活项内联样式只给 accent 填底/描边，不再写 color（内联会盖掉白字）',
    learnTsx.includes('{ background: l.accent, borderColor: l.accent }'));
  const recGo = blocksOf(learnScss, 'recGo');
  ok('J18 learn .recGo 不用禁用灰（它是可点提示，实测 1.50:1）',
    recGo.length > 0 && recGo.every((b) => !b.includes('$color-text-disabled')));
} catch (e) {
  ok('J15 读取失败: ' + e.message, false);
}

// ============ J19 – J21. 第三轮：滚动实测（首屏以下，旧巡检器不滚动 ⇒ 从未测到） ============
// 起因：2026-10-24 给「我的」页加了续费/记账两块，顺手写了**滚动版**巡检
// （.tmp-verify/runtime-scan-scroll.expr.js）。首屏以下立刻暴露 7 处不足，全在 J 组之外：
//   · .scaleTextActive 用 --brand-deep 压 --brand-soft → 3.20:1（4 个档位项）
//   · .dangerText #E5484D 白底 → 3.91:1（清空记忆 / 删除数据）
//   · .swatchCheck 白勾压用户自选色卡 → 四色 2.59 / 3.23 / 2.78 / 2.89
// 结论：**「跑过巡检 0 处不足」只在「扫到了」的前提下才有意义**。不滚动 = 没测到 ≠ 没问题。
const hexRGB = (h) => {
  const s = String(h).replace('#', '');
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
};
const relLum = (c) => {
  const f = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
};
const contrastOf = (a, b) => {
  const l1 = relLum(hexRGB(a));
  const l2 = relLum(hexRGB(b));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

try {
  const mineScss = stripComments(read('src/pages/mine/index.module.scss'));

  const danger = blockOf(mineScss, 'dangerText');
  const dangerHex = (/#[0-9a-f]{6}/i.exec(danger || '') || [])[0];
  ok(
    `J19 mine .dangerText 白底 ≥4.5（当前 ${dangerHex || '?'} = ${dangerHex ? contrastOf(dangerHex, '#ffffff').toFixed(2) : '?'}:1，原 #E5484D 3.91）`,
    Boolean(dangerHex) && contrastOf(dangerHex, '#ffffff') >= 4.5
  );

  const scaleActive = blockOf(mineScss, 'scaleTextActive');
  ok(
    'J20 mine .scaleTextActive 文字色不用 --brand-deep（soft 底 3.20:1），用 --brand-strong',
    Boolean(scaleActive) && scaleActive.includes('--brand-strong') && !scaleActive.includes('--brand-deep')
  );

  // 勾选落在**用户自选的色卡底色**上，四选一都要过 —— 单看橙色那一档会漏掉天空蓝
  const swatch = blockOf(mineScss, 'swatchCheck');
  const swatchHex = (/#[0-9a-f]{6}/i.exec(swatch || '') || [])[0];
  const CHIPS = [
    ['晨光橙', '#FF7A45'],
    ['天空蓝', '#5B8DEF'],
    ['森林绿', '#00B42A'],
    ['樱花粉', '#F5669C']
  ];
  for (const [name, chip] of CHIPS) {
    const r = swatchHex ? contrastOf(swatchHex, chip) : 0;
    ok(
      `J21 mine .swatchCheck 勾选色压${name} ${chip} ≥4.5（当前 ${swatchHex || '?'} = ${r.toFixed(2)}:1，原白勾 2.59–3.23）`,
      Boolean(swatchHex) && r >= 4.5
    );
  }
} catch (e) {
  ok('J19/J20/J21 读取失败: ' + e.message, false);
}

// ============ J22 – J24. 滚动巡检第二波（其余页面首屏以下的同类问题） ============
// 「我的」页修完后把滚动巡检扩到全部 13 个路由，又露出 3 处 —— 同样是**从来没测到过**：
//   · EmptyState .action 白字压 $color-primary(#ff7a45) = 2.59（空态主行动按钮，恰好最该看清）
//   · learn / learnCommunity 的 .footerText 拿禁用灰当**内容**色 → #c9cdd4 压 #f7f8fa = 1.50
try {
  const themeScss = read('src/styles/theme.scss');
  const varOf = (name) => {
    const raw = (new RegExp(`\\$${name}\\s*:\\s*([^;]+);`, 'i').exec(themeScss) || [])[1];
    if (!raw) return undefined;
    // token 现在是 var(--dm-*, #hex)，取回退值参与浅色对比度计算
    const hex = /#[0-9a-f]{6}/i.exec(raw);
    return hex ? hex[0] : undefined;
  };
  const strong = varOf('color-primary-strong');
  const tertiary = varOf('color-text-tertiary');
  const pageBg = varOf('color-bg-page');

  const emptyScss = stripComments(read('src/components/EmptyState/index.module.scss'));
  const action = blockOf(emptyScss, 'action');
  ok(
    `J22 EmptyState .action 白字底 ≥4.5（$color-primary-strong ${strong} = ${strong ? contrastOf('#ffffff', strong).toFixed(2) : '?'}:1；原 $color-primary 2.59）`,
    // ⚠️ 必须用 (?!-) 负向前瞻：`\$color-primary\b` 里的 \b 在 `-` 前也成立，
    // 于是 `$color-primary-strong` 会被判成「还在用 primary」—— 子串误匹配的老坑。
    Boolean(strong) && (action.includes('$color-primary-strong') || action.includes('$color-brand-solid')) && !/\$color-primary(?!-)/.test(action) &&
      contrastOf('#ffffff', strong) >= 4.5
  );

  // 两页的 .footerText 都要用 tertiary（内容色），且 tertiary 压页面底 ≥4.5
  for (const page of ['learn', 'learnCommunity']) {
    const s = stripComments(read(`src/pages/${page}/index.module.scss`));
    const foot = blockOf(s, 'footerText');
    ok(
      `J23/24 ${page} .footerText 用 tertiary 而不是禁用灰（#c9cdd4 压 ${pageBg} = 1.50:1）`,
      Boolean(foot) && foot.includes('$color-text-tertiary') && !foot.includes('$color-text-disabled')
    );
  }
  ok(
    `J23/24 tertiary ${tertiary} 压页面底 ${pageBg} ≥4.5（当前 ${tertiary && pageBg ? contrastOf(tertiary, pageBg).toFixed(2) : '?'}:1）`,
    Boolean(tertiary) && Boolean(pageBg) && contrastOf(tertiary, pageBg) >= 4.5
  );
} catch (e) {
  ok('J22/J23/J24 读取失败: ' + e.message, false);
}

// ============ J25 – J27. 会员页法务告知（2026-11-19 深红卡实测 1.05:1，等于不可见） ============
// .subCard 底色是 --brand-strong，卡内 .payLegalText / .payLegalLink / .renewNoAuto
// 原来分别是 $color-text-tertiary(#657080 → 1.05:1) 和 var(--brand,#FF7A45 → 2.04:1)。
// 「订阅前请阅读 / 用户协议 / 隐私政策 / 到期不自动扣费」读不清 =「已阅读并同意」不成立，
// 所以改纯白（白压 #C7371A = 5.26:1）。这里锁两件事：
//   ① 三个类必须用法务白字，不许退回 tertiary / 裸 --brand；
//   ② 四套主题的 strong 档压白字都必须 ≥4.5 —— 只锁「文件里写了白」是假绿：
//      有人把 strong 往浅里调，白字照样掉下去，而旧断言仍然绿。
try {
  const mineScss = stripComments(read('src/pages/mine/index.module.scss'));
  for (const cls of ['payLegalText', 'payLegalLink', 'renewNoAuto']) {
    const blocks = blocksOf(mineScss, cls);
    ok(
      `J25 ${cls} 用法务白字（原 tertiary/brand 压深红卡仅 1.05 / 2.04:1）`,
      blocks.length > 0 &&
        blocks.some((b) => b.includes('$color-text-white')) &&
        blocks.every((b) => !b.includes('$color-text-tertiary') && !/\$color-primary(?!-)/.test(b))
    );
  }

  const themeSrc = read('src/store/theme.ts');
  const strongs = [...themeSrc.matchAll(/strong:\s*'(#[0-9a-f]{6})'/gi)].map((m) => m[1]);
  ok(`J26 四套主题 strong 档齐（${strongs.length}/4）`, strongs.length === 4);
  for (const s of strongs) {
    const r = contrastOf('#ffffff', s);
    ok(`J26 白字压 strong ${s} = ${r.toFixed(2)}:1 ≥4.5`, r >= 4.5);
  }

  // 位置守卫（按文档顺序，不是严格 JSX 嵌套）：条款夹在 .subCard 与支付按钮之间。
  // 一旦有人把 .payLegal 挪到卡外白底上，白字就再次消失。
  const tsx = read('src/pages/membership/index.tsx');
  const iCard = tsx.indexOf('styles.subCard');
  const iLegal = tsx.indexOf('styles.payLegal');
  const iButton = tsx.indexOf('styles.subButtonRow');
  ok(
    'J27 membership .payLegal 仍夹在 .subCard 与支付按钮之间（挪到白底上白字会消失）',
    iCard >= 0 && iLegal > iCard && iButton > iLegal
  );
} catch (e) {
  ok('J25/J26/J27 读取失败: ' + e.message, false);
}

// ============ J28. AI 合规提示：error 色承载文字必须走 error-strong ============
// 2026-11-19 真实渲染实测：.panelNoticeText 的 $color-error(#f53f3f) 压 8% 红底
// （rgba(245,63,63,.08) 叠页面底 = #f9e7e2）只有 3.34:1，压页面底 3.44:1。
// 这条是「深度合成-AI 问答」类目要求的全程固定提示，读不清 = 浅色隐藏。
// 断言不只判「写了 error-strong」——还按当前蒙版比例与页面底重算一遍，防止有人
// 把蒙版加深/页面底调深后文字又掉线，而「字符串还在」的旧断言照样绿。
try {
  const ai = stripComments(read('src/components/AiAssistant/index.module.scss'));
  const notice = blockOf(ai, 'panelNotice');
  const text = blockOf(ai, 'panelNoticeText');
  ok(
    'J28 AiAssistant .panelNoticeText 用 $color-error-strong（原 $color-error 3.34:1）',
    Boolean(text) && text.includes('$color-error-strong') && !/\$color-error(?!-)/.test(text)
  );
  const themeSrc = read('src/styles/theme.scss');
  const m = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(notice || '');
  const fallbackHex = (name) => {
    const raw = (new RegExp(`\\$${name}\\s*:\\s*([^;]+);`, 'i').exec(themeSrc) || [])[1];
    if (!raw) return undefined;
    const h = /#[0-9a-f]{6}/i.exec(raw);
    return h ? h[0] : undefined;
  };
  const pageHex = fallbackHex('color-bg-page');
  const errStrongHex = fallbackHex('color-error-strong');
  if (m && pageHex && errStrongHex && text && text.includes('$color-error-strong')) {
    const a = parseFloat(m[4]);
    const p = hexRGB(pageHex);
    const bg = {
      r: Math.round(+m[1] * a + p.r * (1 - a)),
      g: Math.round(+m[2] * a + p.g * (1 - a)),
      b: Math.round(+m[3] * a + p.b * (1 - a))
    };
    const bgHex = '#' + [bg.r, bg.g, bg.b].map((v) => v.toString(16).padStart(2, '0')).join('');
    const r = contrastOf(errStrongHex, bgHex);
    ok(`J28 提示文字 ${errStrongHex} 压 8% 红底 ${bgHex} = ${r.toFixed(2)}:1 ≥4.5`, r >= 4.5);
  } else {
    ok('J28 底色/文字色无法解析（.panelNotice 蒙版、页面底或 error-strong 缺失）', false);
  }
} catch (e) {
  ok('J28 读取失败: ' + e.message, false);
}

console.log('──────────────────────────────────────────────────────────');
console.log(`PASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
process.exit(fail > 0 ? 1 : 0);
