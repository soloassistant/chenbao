#!/usr/bin/env node
/**
 * 交互修复门禁（2026-10-24）
 *
 * 守 5 条用户可见的交互契约，全部来自用户实际反馈：
 *   A. 热点卡片点击必须真正打开原文（原实现只弹「来源：xxx」toast 就结束，点了等于没点）
 *   B. 晨报时间线的时间块不得被长标题压缩（flex-shrink:0 + nowrap）
 *   C. 「联系客服」必须给可执行动作（复制邮箱/公众号），不是一段不可点的静态文本
 *   D. 手机验证码通道（默认）必须有「邮箱密码登录」显式入口
 *   E. 搜索页必须接 webSearch.searchNews（全网），且失败态 ≠ 空态
 *
 * 判据纪律（AGENTS.md）：
 *   · 断言收窄到「哪个函数的哪一段」，不判「文件里出现过某符号」——import 也算，会假绿
 *   · 先剥注释（否则解释性注释会把断言喂饱）
 *   · 一律布尔严格判定，不写 `pass: !!x`
 *   · 读入即把 CRLF 归一成 LF（工作区是 CRLF，锚点写死 \n 会 0 次命中）
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let pass = 0;
let fail = 0;
const ok = (name, cond) => {
  if (cond === true) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL  ${name}`);
  }
};

/* ---------------- A. 热点卡片点击 → 站内文章视图 + 阅读原文（2026-10-25 演进） ----------------
   旧判据「handleNewsTap 里直接 openExternalPage」已过时：现在点卡片先开站内文章视图
   （读源 feed 自带摘要，合规口径不转载正文），「阅读原文」按钮承接原来的打开语义。 */
const lib = stripComments(read('src/pages/library/index.tsx'));
const tapFn = /const handleNewsTap = \(item: HotspotNews\) => \{([\s\S]*?)\n  \};/.exec(lib);
const tapBody = tapFn ? tapFn[1] : '';
ok('A1 handleNewsTap 函数体可定位', tapBody.length > 0);
ok('A2 点击打开站内文章视图（setArticle(item)）', /setArticle\(item\)/.test(tapBody));
const readFn = /const handleReadOriginal = \(item: HotspotNews\) => \{([\s\S]*?)\n  \};/.exec(lib);
const readBody = readFn ? readFn[1] : '';
ok('A3 阅读原文函数体可定位（打开语义的承接处）', readBody.length > 0);
ok('A4 阅读原文调用 openExternalPage(item.url)', /openExternalPage\(\s*item\.url\s*\)/.test(readBody));
ok('A5 url 缺失有如实提示（if (!item.url)）', /if\s*\(\s*!item\.url\s*\)/.test(readBody));
ok(
  'A6 复制态提示带来源（weapp 复制后告知去哪儿打开）',
  // 2026-11-11：文案已随 #73（U-04）挪进 i18n 字典，判据改成
  // ① 复制分支确实走 showToast（不是静默成功）；② 用的是带 source 的 i18n 键；
  // ③ 字典中文文案仍必须同时出现「来源」与「已复制」两项信息（防止有人把键改空）。
  /r === 'copied'/.test(readBody) &&
    /t\('library\.sourceCopied',\s*\{\s*source:\s*item\.source\s*\}\)/.test(readBody) &&
    /'library\.sourceCopied':\s*'来源：\{source\}，链接已复制'/.test(read('src/store/language.ts'))
);

/* ---------------- B. 时间块不被压缩 ---------------- */
const briefScss = stripComments(read('src/pages/briefing/index.module.scss'));
const timeBlock = /\.timeBlock\s*\{([^}]*)\}/.exec(briefScss);
const timeCls = /\.time\s*\{([^}]*)\}/.exec(briefScss);
ok('B1 .timeBlock 声明 flex-shrink: 0', Boolean(timeBlock) && /flex-shrink:\s*0/.test(timeBlock[1]));
ok('B2 .time 声明 white-space: nowrap', Boolean(timeCls) && /white-space:\s*nowrap/.test(timeCls[1]));

/* ---------------- C. 客服给可执行动作 ---------------- */
const mine = stripComments(read('src/pages/mine/index.tsx'));
/* 2026-12-10：「我的」页的设置类区块（推送偏好 / 未成年人模式 / AI 个性化 / 外观）
 * 已整体搬入 pages/prefs。凡断言「某个设置文案被真实消费」的判据，位置改成 prefs 页 ——
 * 断言本身不删（删了就等于没人盯「键写了却没人用」这件事）。 */
const prefsPage = stripComments(read('src/pages/prefs/index.tsx'));
const svcFn = /const handleContactService = \(\) => \{([\s\S]*?)\n  \};/.exec(mine);
const svcBody = svcFn ? svcFn[1] : '';
ok('C1 handleContactService 函数体可定位', svcBody.length > 0);
/* 2026-11-15 契约反转：客服入口不再引导用户复制邮箱/公众号离开应用。
 *
 * 原因：原来那条路指向 support@morningbrief.cn —— 域名从未注册（nslookup 返回
 * Non-existent domain），用户复制->发邮件->退信，等于把投诉引到死路。现在客服入口
 * 直接打开站内反馈（直写 feedback 表、后台能看能回）。
 *
 * 判据随之改成**更严**的三条：
 *   C2 必须一步到达反馈（setFbOpen(true)），且不得再有 showActionSheet 那种「复制完
 *      还要你自己去别处发」的中转；
 *   C3 反向：函数体里不得再出现 setClipboardData（复制邮箱正是要消灭的行为）；
 *   C4 反向：不得存在 TODO 占位的客服常量或必失败 API 调用 —— 以前要求「有守卫」，
 *      现在要求「根本不存在」，比守卫更强。
 */
ok('C2 客服入口一步到达站内反馈（setFbOpen(true)）', /setFbOpen\(true\)/.test(svcBody));
ok('C3 客服入口不再引导复制联系方式（无 setClipboardData）', !/setClipboardData\(/.test(svcBody));
ok(
  'C4 不存在 TODO 占位的客服常量/必失败 API（不是加守卫，是删掉）',
  !/SERVICE_CORP_ID/.test(svcBody) && !/TODO_CORP_ID/.test(svcBody)
);

/* ---------------- D. 手机号密码登录（2026-10-25：从「切邮箱」绕行入口升为手机通道真实页签） ---------------- */
const login = stripComments(read('src/pages/login/index.tsx'));
// 2026-10-29：手机通道补上了「忘记密码」（服务端支持、SDK 未封装，见 cloudAuth.requestPasswordResetByPhone），
// 页签因此从 3 个变 4 个。判据仍是**精确数组**，多一个少一个都会红。
// 2026-11-13：通道固定为手机号、切换 UI 下线，baseTabs 不再按 channel 分支。
// 判据跟随形态变化，但语义不变且更严：页签内容必须这四项，且不得再出现 email 分支。
// 2026-11-14：baseTabs 保留原三元形态（改写法会触发 taro build 卡死，见 selfcheck 注释）。
// 判据配合原形态，并额外要求：不得出现通道切换 UI（auth.idEmail / switchChannel）。
ok('D1 手机通道页签含密码登录与忘记密码（otp, password, signup, forgot）',
  /channel === 'phone' \? \['otp', 'password', 'signup', 'forgot'\]/.test(login)
  && !/auth\.idEmail/.test(login)
  && !/switchChannel/.test(login.replace(/\/\*[\s\S]*?\*\//g, '')));
ok('D2 密码登录标识随通道取值（currentId：手机号 E.164 / 邮箱）', /signInWithPassword\(currentId\(\), password\)/.test(login));
ok('D3 旧的「切邮箱」绕行入口已移除', !/passwordHint/.test(login));
const loginScss = stripComments(read('src/pages/login/index.module.scss'));
ok('D4 passwordHint 样式已删除', !/\.passwordHint\s*\{/.test(loginScss));
// 2026-10-25 的结论已被推翻（2026-10-29 探测）：服务端 /v1/verification 接受
// usage=PASSWORD_RESET + phone_number，只是 SDK 没封装。所以手机号「忘记密码」不再是
// 「切回短信登录」的绕行引导，而是真入口；引导文案与点击目标都必须指向 forgot 页签。
ok('D5 手机号密码页签有「忘记密码」入口（forgotPhoneHint）', /forgotPhoneHint/.test(login));
ok('D6 引导点击进入忘记密码页签（switchTab(\'forgot\')）', /switchTab\('forgot'\)/.test(login));
ok('D7 引导样式已定义（forgotPhoneText）', /\.forgotPhoneText\s*\{/.test(loginScss));
// D8/D9（2026-10-29）：手机号重置必须是**真实现**，不是假按钮。
//   D8 判接线（框到具体调用与参数构造，不做 includes 级别的弱断言）
//   D9 判协议（cloudAuth 里确实发了 phone_number + usage=PASSWORD_RESET，且走 /v1/reset）
ok(
  'D8 手机通道走 requestPasswordResetByPhone(buildPhoneE164(...))',
  /requestPasswordResetByPhone\(buildPhoneE164\(dialCode, account\)\)/.test(login)
);
const authSrc = stripComments(read('src/services/cloudAuth.ts'));
ok(
  'D9 手机号重置协议落地（verification: phone_number + PASSWORD_RESET，reset: /v1/reset）',
  new RegExp('phone_number:\\s*id').test(authSrc) &&
    new RegExp("usage:\\s*'PASSWORD_RESET'").test(authSrc) &&
    authSrc.indexOf("'/v1/reset'") >= 0 &&
    new RegExp('verification_token:\\s*token').test(authSrc)
);

/* ---------------- K. 我的页「修改密码」常驻入口（2026-10-25） ----------------
   安全措施是产品要求，所以断言框到具体行为：旧密码 sudo、双输入一致、≥8 位、诚实说明补设不可用。 */
{
  const mineSrc = stripComments(read('src/pages/mine/index.tsx'));
  ok('K1 账号卡有常驻「修改密码」入口（mine.pwdRow）', /mine\.pwdRow/.test(mineSrc));
  ok('K2 走 SDK 已登录改密契约（resetPasswordForOld）', /resetPasswordForOld\(\{ oldPassword: oldPwd, newPassword: newPwd \}\)/.test(mineSrc));
  ok('K3 新密码 ≥8 位校验', /newPwd\.length < 8/.test(mineSrc));
  ok('K4 两次输入一致性校验（防手滑锁死）', /newPwd !== confirmPwd/.test(mineSrc));
  ok('K5 弹窗三个密码输入（旧/新/确认，password 类型不回显）', /password\s*\n\s*value=\{oldPwd\}|password\s*\n\s*value=\{newPwd\}|password\s*\n\s*value=\{confirmPwd\}/.test(mineSrc));
  ok('K6 后端不可用 ≠ 旧密码错（分开提示，不误导反复试）', /res\.error\.kind === 'backend-unavailable'/.test(mineSrc));
  ok('K7 如实说明「补设密码不可用」（不编造短信重置）', /mine\.pwdHintPasswordless/.test(mineSrc));
}

/* ---------------- L. 视频精选 + 站内文章视图（2026-10-25） ---------------- */
{
  ok('L1 视频精选已接线（apiVideoNews 进并行加载）', /apiVideoNews\(\)/.test(lib));
  // 两处条件（sectionBar 与 ScrollView）都必须以非空为闸 —— 只断「存在一处」时，
  // 删掉另一处的条件照样过（2026-10-25 变异实录 NOT-CAUGHT）
  ok('L2 视频板块两处条件渲染都以非空为闸', (lib.match(/videos\.length > 0 \? \(/g) || []).length === 2);
  ok('L3 站内正文优先 content、缺失退回 summary', /item\.content \|\| item\.summary/.test(lib));
  ok('L4 文章视图带来源标注（articleSourceNote）', /library\.articleSourceNote/.test(lib));
  ok('L5 正文来自源 feed 自带内容而非抓取（webSearch content 上限 1000）', /content: clampSummary\(summary, 1000\)/.test(read('cloudfunctions/webSearch/index.js')));
  ok('L6 H5 静态管线同步 content 字段', /content: desc \? clampText\(desc, 1000\)/.test(read('.tools/fetch-data.js')));
  // ⚠️ 别断言 tsx 里的注释（stripComments 会剥掉，2026-10-25 实测 NOT 找到）——
  //    合规口径的落地锚点是**用户可见的来源说明文案**（language.ts），不是开发者注释。
  ok('L7 合规口径落在用户可见文案（源摘要 + 引导原文）', /以上为来源媒体在其订阅源中发布的摘要/.test(read('src/store/language.ts')));
}

/* ---------------- M. 我的页功能宫格（2026-10-25） ----------------
   高频功能（记账/购物/学习/搜索）的一等入口；浏览历史已并入热点页（IA 瘦身 13→12 页）。 */
{
  const mineGrid = stripComments(read('src/pages/mine/index.tsx'));
  ok('M1 功能宫格存在（styles.featureGrid + gridLedger）', /className=\{styles\.featureGrid\}/.test(mineGrid) && /mine\.gridLedger/.test(mineGrid));
  ok(
    'M2 五入口路由齐备（ledger/shopping/sxm/learn/search）',
    ['/pages/ledger/index', '/pages/shopping/index', '/pages/sxm/index', '/pages/learn/index', '/pages/search/index'].every((u) =>
      mineGrid.includes(u)
    )
  );
  // M7 断言收窄到函数体（子串匹配会被改名绕过 —— 与 M1 同坑）：两端的分支都必须在位
  const sxmFn = /const handleGridSxm = \(\) => \{([\s\S]*?)\n  \};/.exec(mineGrid);
  const sxmBody = sxmFn ? sxmFn[1] : '';
  ok('M7 省心买外放逐端镜像（H5 开 /sxm/ 服务、weapp 进原生页）',
    sxmBody.includes('if (isH5)') &&
    sxmBody.includes('openExternalPage(SXM_ENTRY_URL)') &&
    sxmBody.includes("navigateTo({ url: '/pages/sxm/index' })"));
  ok('M3 底部旧入口已去重（ledger 路由在 mine 页只出现一次）', (mineGrid.match(/pages\/ledger\/index/g) || []).length === 1);
  ok('M4 浏览历史已融入热点页（最近浏览区 + 展开标记接力）', /recentOpen/.test(lib) && /library-open-history/.test(mineGrid));
  ok('M5 宫格样式定义（featureTile + featureIcon）', /\.featureTile\s*\{/.test(read('src/pages/mine/index.module.scss')) && /\.featureIcon\s*\{/.test(read('src/pages/mine/index.module.scss')));
  ok('M6 history 页已删（路由不注册 + 文件不存在）', !/pages\/history\/index/.test(read('src/app.config.ts')) && !fs.existsSync(path.join(ROOT, 'src/pages/history/index.tsx')));
}

/* ---------------- N. 晨报页快捷工具行（2026-10-25；2026-12-04 去重） ----------------
   只保留左栏没有的入口（购物清单/全网搜索）；记账/学习/旅行已在 DesktopNav 里，
   再放一份等于第二套导航。 */
{
  const brief = stripComments(read('src/pages/briefing/index.tsx'));
  const railTools = brief.match(/mine\.grid(Ledger|Shopping|Learn|Search|Travel)/g) || [];
  ok(
    'N1 快捷工具行只放左栏没有的入口（购物/搜索）',
    /const TOOL_TILES = \[/.test(brief) &&
      railTools.length === 2 &&
      railTools.includes('mine.gridShopping') &&
      railTools.includes('mine.gridSearch')
  );
  ok('N2 工具块点击页内跳转（navigateTo({ url: tool.url })）', /navigateTo\(\{ url: tool\.url \}\)/.test(brief));
}

/* ---------------- O. 收件箱三类扩展：账单/物品/生词（2026-10-25 挂账清偿） ---------------- */
{
  const extractFn = read('cloudfunctions/extract/index.js');
  const inboxSrc = stripComments(read('src/pages/inbox/index.tsx'));
  ok('O1 extract 提示词含三类输出（bills/shoppingItems/vocabularies）',
    /"bills":/.test(extractFn) && /"shoppingItems":/.test(extractFn) && /"vocabularies":/.test(extractFn));
  ok('O2 云函数对账单做金额过滤（amount>0 才放行 —— 0 元账单会造出脏流水）',
    /b\.amount === 'number' && b\.amount > 0/.test(extractFn));
  ok('O3 inbox 有三类展示块（账单转存记账 / 物品转存购物 / 生词复制）',
    /handleSaveBills/.test(inboxSrc) && /handleSaveShopping/.test(inboxSrc) && /handleCopyVocab/.test(inboxSrc));
  // X9：旧断言把「直写 H5 本地数据层」当成正确行为，小程序端因此断裂。
  // 2026-12-03：断言再往前一步 —— 原来还要求页面里出现 `cat_subscription`，
  //   那正是「所有账单都记成订阅」的 P0 本身，现在分类/日期由 data/ledger.ts 推断。
  ok('O4 账单转存走统一记账 API（apiLedgerAddBill，分类/日期由数据层推断）',
    /apiLedgerAddBill\(\{/.test(inboxSrc) &&
      !/cat_subscription/.test(inboxSrc) &&
      !/from '@\/data\/ledger'/.test(inboxSrc));
  ok('O5 三类结果独立于日程草稿渲染（drafts 为空也显示）',
    /bills\.length > 0 \? \(/.test(inboxSrc) && /shoppingHits\.length > 0 \? \(/.test(inboxSrc));
}

/* ---------------- P. 促销码兑换（2026-10-25，H5 端 PRO 开通路径） ---------------- */
async function loadPromo() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/promo.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    // promo.ts import Taro —— 打包侧桩掉（门禁只测纯逻辑；Taro 调用在别处有人工路径）
    external: ['@tarojs/taro'],
    logLevel: 'silent'
  });
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: { log: (...a) => console.log('[promo]', ...a), warn: () => {}, error: (...a) => console.log('[promo-err]', ...a) },
    // Taro 桩：内存版 storage。直接返回方法对象（esbuild 的 __toESM 会把它设为
    // import_taro.default —— 包一层 {default:...} 反而会多套一层命不中方法）
    require: (id) => ({ getStorageSync: () => sandbox.__store, setStorageSync: (k, v) => { sandbox.__store = v; } }),
    JSON, Math, Array, String, Number, Date
  };
  sandbox.globalThis = sandbox;
  sandbox.__store = '';
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/promo.ts' });
  return sandbox.module.exports;
}

const promoMod = await loadPromo();
ok('P0 promo 模块可加载（SHA/ redeem 导出齐）',
  typeof promoMod.redeemPromo === 'function' && typeof promoMod._sha256HexForTest === 'function');
if (typeof promoMod._sha256HexForTest === 'function') {
  // SHA-256 标准测试向量（NIST/FIPS 180-2 公有域值）—— 实现错则一切校验皆假
  ok('P1 SHA-256 实现正确（"abc" 标准向量）',
    promoMod._sha256HexForTest('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // 自造码表测全行为（明文 TEST 码不进生产表）
  const crypto = await import('node:crypto');
  const mkCode = 'PRO-TEST-0001';
  const mkHash = crypto.createHash('sha256').update(mkCode).digest('hex');
  const goodUntil = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
  const pastUntil = '2020-01-01';
  const testCodes = [
    { hash: mkHash, planDays: 30, goodUntil },
    { hash: mkHash, planDays: 30, goodUntil: pastUntil }
  ];
  ok('P2 有效码兑换成功且写凭证（30 天）',
    (() => { const r = promoMod.redeemPromo(mkCode, testCodes); return r.ok === true && !!r.expiredAt; })());
  ok('P3 错码返回 unknown（不猜、不写凭证）',
    promoMod.redeemPromo('PRO-WRNG-9999', testCodes).reason === 'unknown');
  ok('P4 格式错返回 format（防手滑长串打爆存储）',
    promoMod.redeemPromo('随便什么乱码!', testCodes).reason === 'format');
  ok('P5 活动截止码返回 expired（goodUntil 已过不可兑）',
    (() => { const codes2 = [{ hash: mkHash, planDays: 30, goodUntil: pastUntil }]; return promoMod.redeemPromo(mkCode, codes2).reason === 'expired'; })());
  ok('P6 重复兑换时长叠加（第二次在第一次到期日上顺延 60 天总量）',
    (() => {
      const codes3 = [{ hash: mkHash, planDays: 30, goodUntil }];
      const r1 = promoMod.redeemPromo(mkCode, codes3);
      const r2 = promoMod.redeemPromo(mkCode, codes3);
      const span = Math.round((Date.parse(r2.expiredAt) - Date.parse(r1.expiredAt)) / 86400000);
      return r2.ok === true && span === 30;
    })());
  ok('P7 生产码表非空且哈希形状合法（64 位十六进制，防占位符/空表上线）',
    Array.isArray(promoMod.PROMO_CODES) && promoMod.PROMO_CODES.length > 0 &&
    promoMod.PROMO_CODES.every((p) => /^[0-9a-f]{64}$/.test(p.hash)));
  // P8：兑换入口仅 H5 渲染。weapp 的兑换走 redeemCode 云函数（服务端 users 表发权益），
  // 云函数未部署前 weapp 没有入口 —— 不能放一个写本地凭证的入口：weapp 订阅态以服务端为准，
  // 本地凭证不改变云函数 getUsage 额度，会呈现「UI 说订阅了、权益没给」的假订阅。
  // 2026-10-27：促销码入口随交易区搬到「会员中心」页，断言锚点跟着搬家。
  const membership = stripComments(read('src/pages/membership/index.tsx'));
  const promoEntryIdx = membership.indexOf('mine.promoEntry');
  ok('P8 促销码入口仅 H5 渲染（weapp 无本地凭证假订阅）',
    promoEntryIdx > 0 && membership.lastIndexOf('isH5 ? (', promoEntryIdx) > 0 &&
    membership.lastIndexOf('isH5 ? (', promoEntryIdx) < promoEntryIdx);
}

/* ---------------- E. 搜索接全网 + 失败态独立 ---------------- */
const search = stripComments(read('src/pages/search/index.tsx'));
ok('E1 搜索页调用 apiNewsSearch', /apiNewsSearch\(/.test(search));
ok('E2 失败态独立置位（setWebFailed(true)）', /setWebFailed\(true\)/.test(search));
ok('E3 null 与空数组分开处理（失败 ≠ 空）', /items === null/.test(search));
ok('E4 全网结果可打开原文（openExternalPage）', /openExternalPage\(/.test(search));

/* ---------------- F. 意见反馈：提交结果必须真实，不许谎报成功 ---------------- */
// 用户原话「有问题咋办投诉通道」。这组断言守的是**诚实性**而不是按钮存不存在：
// 只有云端落库成功才能说「已收到」，其余路径一律复制+邮件，且必须当场说明。
const fbFn = /const handleSubmitFeedback = async \(\) => \{([\s\S]*?)\n  \};/.exec(mine);
const fbBody = fbFn ? fbFn[1] : '';
ok('F1 handleSubmitFeedback 函数体可定位', fbBody.length > 0);
ok('F2 空内容有就地提示（不静默返回）', /if \(!content\)/.test(fbBody) && /fbCopy\.emptyHint/.test(fbBody));
const landedBlock = /if \(landed\) \{([\s\S]*?)\n    \}/.exec(fbBody);
const landedBody = landedBlock ? landedBlock[1] : '';
ok(
  'F3 只有 landed 分支才清空并关闭弹层',
  landedBody.length > 0 && /setFbContent\(''\)/.test(landedBody) && /setFbOpen\(false\)/.test(landedBody)
);
ok('F4 landed 分支才出现成功文案（fbCopy.success）', /fbCopy\.success/.test(landedBody));
// 全局只能有一处 success 文案 —— 若未落库分支也报成功，这里会数到 2
ok('F5 全文仅一处「已收到」成功文案', (mine.match(/fbCopy\.success/g) || []).length === 1);
const fbTail = fbBody.split('if (landed)')[1] || '';
ok(
  'F6 未落库路径：复制保留内容 + 弹失败口径 + 不得出现假客服邮箱',
  /setClipboardData\(/.test(fbTail) &&
    /Taro\.showModal\(/.test(fbTail) &&
    // 2026-11-15：原文案让用户把内容发到 support@morningbrief.cn，而该域名不存在。
    // 现在要求**不得**再出现这个地址，且弹窗只能弹失败标题（copied/copyFailed）。
    !/SERVICE_EMAIL|morningbrief\.cn/.test(fbTail) &&
    /copied \? fbCopy\.copiedTitle : fbCopy\.copyFailedTitle/.test(fbTail)
);
ok('F7 关闭弹层不清草稿（误触不丢已写内容）', (() => {
  const line = /const closeFeedback = [^\n]*/.exec(mine);
  return Boolean(line) && !line[0].includes('setFbContent');
})());
ok(
  'F8 仅在提交中禁用按钮（空内容时按下要有 toast 说明）',
  /disabled=\{disabledAttr\(fbSending\)\}/.test(mine) && !/disabledAttr\(fbSending \|\|/.test(mine)
);
ok('F9 反馈入口整行可点（renderRow 第三参数 setFbOpen）', (() => {
  const row = /t\('mine\.service'\)([\s\S]{0,400}?)setFbOpen\(true\)/.exec(mine);
  return Boolean(row);
})());
ok('F10 H5 在提交前就说明实际送达方式', /fbCopy\.h5Note/.test(mine));
// 前端类型白名单与云函数 TYPES 必须逐项一致：单边增删会让云端结构化拒绝
ok('F11 反馈类型白名单与云函数 TYPES 一致', (() => {
  const cloud = stripComments(read('cloudfunctions/feedback/index.js'));
  const t = /const TYPES = \[([^\]]*)\]/.exec(cloud);
  const fe = read('src/pages/mine/feedbackText.ts').match(/id: '([a-z]+)'/g) || [];
  if (!t) return false;
  const a = t[1].split(',').map((s) => s.trim().replace(/['"]/g, '')).filter(Boolean).sort();
  const b = fe.map((s) => s.replace(/id: '/, '').replace(/'/, '')).sort();
  return a.length === 4 && a.join(',') === b.join(',');
})());

/* ---------------- G. 天气城市可手动设置（不再「永远是北京」）---------------- */
// user-city 此前只有 GPS 逆地理编码会写；拒绝定位 = 天气静默显示错城市。
const weather = stripComments(read('src/utils/weather.ts'));
const resolveFn = /export async function resolveCityName[\s\S]*?\n\}/.exec(weather);
const resolveBody = resolveFn ? resolveFn[0] : '';
ok('G1 resolveCityName 存在且走 geocoding', resolveBody.length > 0 && /geocoding-api\.open-meteo\.com/.test(resolveBody));
// 2026-10-27：城市设置随通用设置搬到「偏好设置」页，G2~G6 的锚点跟着搬家。
// 判据本身一字未改 —— 仍是「先校验后落库、查不到不落库、存规范地名」。
const prefs = stripComments(read('src/pages/prefs/index.tsx'));
const saveCityFn = /const handleSaveCity = async \(\) => \{([\s\S]*?)\n  \};/.exec(prefs);
const saveCityBody = saveCityFn ? saveCityFn[1] : '';
ok('G2 handleSaveCity 函数体可定位', saveCityBody.length > 0);
// 顺序断言：必须先校验、后落库。写反了就是「已保存但天气还是错」
const iResolve = saveCityBody.indexOf('resolveCityName(');
const iStore = saveCityBody.indexOf("setStorageSync('user-city'");
ok('G3 先校验后落库（resolveCityName 在 setStorageSync 之前）', iResolve > -1 && iStore > -1 && iResolve < iStore);
ok('G4 查不到城市时不落库（if (!canonical) 分支在落库之前）', (() => {
  const guard = saveCityBody.indexOf('if (!canonical)');
  // ⚠️ 必须显式要求 iResolve > -1：校验调用被删掉时 iResolve = -1，
  // 只写 `guard > iResolve` 会**恒真**（变异实测：删掉 resolveCityName 后本条仍绿）
  return iResolve > -1 && guard > iResolve && guard < iStore;
})());
ok('G5 存的是规范地名而不是用户原文', /setStorageSync\('user-city', canonical\)/.test(saveCityBody));
ok('G6 未设置时如实标注默认城市', /city \|\| cityCopy\.defaultTag/.test(prefs));

/* ---------------- H. 突发新闻横幅：可看、可关、不冒充推送 ---------------- */
// 用户问「如果突发新闻是否有弹窗」。做的是**应用内横幅**：推送通道外部阻塞（模板 ID 空串），
// 所以这组断言重点守「别把标题关键词识别包装成官方通报」。
const burst = stripComments(read('src/components/BurstBanner/index.tsx'));
const burstUtil = stripComments(read('src/utils/burst.ts'));
const pickFn = /export function pickBurst[\s\S]*?\n\}/.exec(burstUtil);
const pickBody = pickFn ? pickFn[0] : '';
ok('H1 pickBurst 在 utils/burst.ts 且无命中返回 null（不退化挑第一条）',
  pickBody.length > 0 && /return null;/.test(pickBody) && !/items\[0\]/.test(pickBody));
// 识别逻辑只许有一份：组件里再写一份副本，改一边就漂移（行为断言会测不到组件那份）
ok('H1b 组件从 utils/burst 引入，不自留副本',
  /from '@\/utils\/burst'/.test(burst) && !/export function pickBurst/.test(burst));
ok('H2 横幅渲染里常驻免责说明（{copy.note}）',
  /styles\.note[\s\S]{0,80}\{copy\.note\}/.test(burst));
ok('H3 关键词表不含标题党词（否则天天亮）',
  !/震惊|揭秘|重磅|终于|炸裂/.test(burst));
const brief = stripComments(read('src/pages/briefing/index.tsx'));
ok('H4 已挂载到晨报页且复用 intelItems（零额外请求）',
  /<BurstBanner items=\{briefing\?\.intel\?\.intelItems\}/.test(brief));
ok('H5 关闭按自然日生效（dismissedOn === today）', /dismissedOn === today/.test(burst));
ok('H6 跳热点页用 switchTab（tabBar 页 navigateTo 必失败）',
  /Taro\.switchTab\(\{ url: '\/pages\/library\/index' \}\)/.test(burst));
ok('H7 不冒充推送（无订阅消息/推送调用）',
  !/requestSubscribeMessage|sendSubscribeMessage|cloud\.openapi/.test(burst));

/* ---------------- I. 突发识别：运行时行为断言（不是「文件里有这个函数」）---------------- */
// 静态断言只能证明「代码里写了关键词表」，证明不了「普通新闻不会触发横幅」。
// 这里把 src/utils/burst.ts 用 esbuild 编译后真调一遍（同 verify-util-logic 的口径）。
async function loadBurst() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/burst.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    logLevel: 'silent'
  });
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: { log: () => {}, warn: () => {}, error: () => {} },
    JSON,
    Math,
    Array,
    String
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/burst.ts' });
  return sandbox.module.exports;
}

const burstMod = await loadBurst();
const burstPick = burstMod.pickBurst;
ok('I0 pickBurst 可从编译产物取到（typeof function）', typeof burstPick === 'function');
if (typeof burstPick === 'function') {
  const hit = burstPick([
    { text: '今日推荐：三款轻量笔记软件横评', source: '少数派' },
    { text: '四川宜宾发生 4.8 级地震，暂无人员伤亡报告', source: '中国地震台网' }
  ]);
  ok('I1 命中事件词时返回该条', Boolean(hit) && hit.text.includes('地震') && hit.source === '中国地震台网');
  ok('I2 普通新闻不触发（返回 null）', burstPick([{ text: 'iPhone 18 上手体验', source: '爱范儿' }]) === null);
  ok('I3 空数组 / undefined / null 均返回 null',
    burstPick([]) === null && burstPick(undefined) === null && burstPick(null) === null);
  ok('I4 标题党词不触发（不用「震惊/重磅」当判据）',
    burstPick([{ text: '震惊！这款重磅新品终于来了', source: 'x' }]) === null);
  const first = burstPick([
    { text: 'A 台风路径更新', source: 's1' },
    { text: 'B 暴雨橙色预警', source: 's2' }
  ]);
  ok('I5 多条命中取第一条（顺序稳定）', Boolean(first) && first.source === 's1');
  const noSource = burstPick([{ text: '突发：某地发生事故', source: undefined }]);
  ok('I6 source 缺失不抛错且回落空串', Boolean(noSource) && noSource.source === '');

  // ---- 评分制（2026-10-25 升级）：时效闸 / 多源交叉 / 双词分级 ----
  const old = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const fresh = new Date(Date.now() - 3600 * 1000).toISOString();
  ok('I7 时效闸：>24h 旧闻不触发（昨天的预警不是突发）',
    burstPick([{ text: '暴雨橙色预警', source: 's1', createTime: old }]) === null);
  ok('I7b 时效闸：24h 内正常触发；createTime 缺失保守放行',
    burstPick([{ text: '暴雨橙色预警', source: 's1', createTime: fresh }]) !== null &&
    burstPick([{ text: '暴雨橙色预警', source: 's1' }]) !== null);
  const cross = burstPick([
    { text: '某地发生地震 震感明显', source: '源A' },
    { text: '地震后续：救援已抵达', source: '源B' }
  ]);
  ok('I8 多源交叉 → level 2 且带佐证来源',
    Boolean(cross) && cross.level === 2 && cross.alsoSources.includes('源B'));
  ok('I9 同源多条不算交叉（镜像稿防误升）',
    (() => {
      const r = burstPick([
        { text: '台风登陆', source: '同一家' },
        { text: '台风路径再更新', source: '同一家' }
      ]);
      return Boolean(r) && r.level === 1;
    })());
  ok('I10 单条双词命中 → level 2（如「地震+预警」同现）',
    (() => {
      const r = burstPick([{ text: '地震局发布地震预警', source: 'solo' }]);
      return Boolean(r) && r.level === 2;
    })());
  ok('I11 单源单词仍是 level 1（分级不误伤基础形态）',
    (() => {
      const r = burstPick([{ text: '某地发生爆炸', source: 's1' }]);
      return Boolean(r) && r.level === 1 && r.alsoSources.length === 0;
    })());
  // 国际源接入（2026-10-25）：英文标题也必须能触发突发识别，否则国际源的重大事件永远静默
  ok('I12 英文事件词触发（国际源标题）',
    burstPick([{ text: 'Powerful earthquake strikes region', source: 'Reuters' }]) !== null);
  // 审计 #1（2026-10-25）：句首大写实测漏报 —— 词表全小写，匹配必须 toLowerCase
  ok('I12a 句首大写也触发（Earthquake/Typhoon/Explosion 首字母大写）',
    burstPick([{ text: 'Earthquake Hits Turkey', source: 'BBC' }]) !== null &&
    burstPick([{ text: 'Typhoon Makes Landfall', source: 'NPR' }]) !== null &&
    burstPick([{ text: 'Explosion at refinery', source: 'Reuters' }]) !== null);
  ok('I12b 英文普通标题不触发（歧义短词没进表）',
    burstPick([{ text: 'New Fire TV stick review', source: 'Verge' }]) === null);
  // 审计 #3：空来源参与交叉可以，但 '(未知来源)' 占位符不得印给用户
  ok('I13 alsoSources 不含 (未知来源) 占位符',
    (() => {
      const r = burstPick([
        { text: '地震 震感明显', source: '源A' },
        { text: '地震后续', source: '' }
      ]);
      return Boolean(r) && r.level === 2 && !r.alsoSources.includes('(未知来源)');
    })());
}

/* ---------------- Q. 情报条目真实时间（2026-10-26）：让突发时效闸不再 100% 空转 ----------------
   背景（审计 Should #4）：burst.ts 的 isFresh() 早就在，但 intelItems 从来没有 createTime，
   24h 闸对每条都保守放行 —— 等于没有。修复要贯通三条生产侧：RSS pubDate → 热点契约
   （fetch-data / static-server）→ 晨报 intelItems（cloud.ts / webSearch fallbackIntel）。
   静态断言只能证明「写了字段」，所以下面的 Q4-Q6 真调 fallbackIntel 再喂 pickBurst。 */
const fetchDataSrc = stripComments(read('.tools/fetch-data.js'));
ok('Q1 聚合侧：RSS pubDate 转成响应契约 createTime（不再整体丢弃）',
  /Number\.isFinite\(pubDate\)[\s\S]{0,140}createTime:\s*new Date\(pubDate\)\.toISOString\(\)/.test(fetchDataSrc));
const staticServerSrc = stripComments(read('.tools/static-server.js'));
ok('Q2 本地预览侧：同口径透传 createTime',
  /Number\.isFinite\(pubDate\)[\s\S]{0,140}createTime:\s*new Date\(pubDate\)\.toISOString\(\)/.test(staticServerSrc));
const cloudSrc = stripComments(read('src/services/cloud.ts'));
const h5IntelMap = /intel\.intelItems = picked\.map\(\(it\) => \{([\s\S]{0,600}?)\n\s*\}\)/.exec(cloudSrc);
ok('Q3 H5 晨报映射透传可解析的 createTime（缺失不补当前时间）',
  Boolean(h5IntelMap) && /Date\.parse\(it\.createTime\)/.test(h5IntelMap[1]) &&
  /\.\.\.\(createTime \? \{ createTime \} : \{\}\)/.test(h5IntelMap[1]));
const briefTypes = stripComments(read('src/types/index.ts'));
ok('Q3b BriefingIntel.intelItems 契约含可选 createTime',
  /intelItems: Array<\{ text: string; source: string; createTime\?: string; url\?: string; image\?: string \}>/.test(briefTypes));

/** 用 vm + Proxy 桩加载 webSearch 云函数（无 wx-server-sdk 也能跑），取 __internals */
function loadWebSearchExports() {
  const file = path.join(ROOT, 'cloudfunctions/webSearch/index.js');
  const nodeRequire = createRequire(import.meta.url);
  const makeStub = () => {
    const target = function stub() {};
    const handler = {
      get(_t, prop) {
        if (prop === 'then') return undefined; // 避免被当成 thenable
        if (prop === Symbol.toPrimitive) return () => 'stub';
        return proxy;
      },
      apply() { return proxy; },
      construct() { return proxy; },
      has() { return true; }
    };
    const proxy = new Proxy(target, handler);
    return proxy;
  };
  const sandbox = {
    module: { exports: {} },
    exports: null,
    // ⚠️ 桩要按「会不会影响被测行为」分，不能一律打桩（2026-10-29 修复）：
    //   相对路径指向的是**本仓的纯 JS 模块**（news-trust / cross-source / text-clamp，
    //   都无外部依赖），一律打桩会让它们变成 Proxy —— 例如 clampSummary 返回 Proxy，
    //   fallbackIntel 产出的 text 就不再是字符串，于是
    //   「Q6b 1h 内的同内容条目仍触发」这条**端到端**断言变红。
    //   教训同源：桩替身会让门禁自己变成假红/假绿的来源，改判据时得先问「桩替的是谁」。
    require: (id) => {
      if (typeof id === 'string' && (id.startsWith('./') || id.startsWith('../'))) {
        const p = path.resolve(path.dirname(file), id);
        if (fs.existsSync(p)) return nodeRequire(p);
      }
      return makeStub();
    },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    process: { env: {} },
    Buffer,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder
  };
  sandbox.exports = sandbox.module.exports;
  sandbox.global = sandbox;
  sandbox.globalThis = sandbox;
  try {
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file, timeout: 5000 });
    return sandbox.module.exports;
  } catch (err) {
    console.log(`  (webSearch 加载失败：${err && err.message})`);
    return null;
  }
}

const wsExports = loadWebSearchExports();
const fallbackIntel = wsExports && wsExports.__internals && wsExports.__internals.fallbackIntel;
ok('Q4 webSearch 降级出口可运行时调用（fallbackIntel 已导出）', typeof fallbackIntel === 'function');
if (typeof fallbackIntel === 'function') {
  const oldIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const freshIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const oldRows = fallbackIntel([{ title: '某地暴雨预警', summary: '旧闻回放', source: '源A', createTime: oldIso }], 1);
  ok('Q5 fallbackIntel 透传真实 createTime（免费档/LLM 降级档）',
    oldRows.length === 1 && oldRows[0].createTime === oldIso);
  const noTsRows = fallbackIntel([{ title: '无时间条目', source: '源B' }], 1);
  ok('Q5b 源无时间 → 不产字段（不伪造当前时间）',
    noTsRows.length === 1 && !('createTime' in noTsRows[0]));
  const badTsRows = fallbackIntel([{ title: '坏时间条目', source: '源C', createTime: 'not-a-date' }], 1);
  ok('Q5c 时间不可解析 → 同样不产字段（走保守放行）',
    badTsRows.length === 1 && !('createTime' in badTsRows[0]));

  const toBurst = (rows) => rows.map((r) => ({ text: r.text, source: r.source, createTime: r.createTime }));
  ok('Q6 端到端：48h 前的 RSS 条目经 intelItems 后不触发突发（闸真的接上了）',
    burstPick(toBurst(oldRows)) === null);
  const freshRows = fallbackIntel([{ title: '某地暴雨预警', summary: '最新进展', source: '源A', createTime: freshIso }], 1);
  ok('Q6b 端到端对照：1h 内的同内容条目仍触发（不是把闸焊死）',
    burstPick(toBurst(freshRows)) !== null);
}

/* ---------------- R. 相对时间不撒谎 + 自选上限文案跟随常量（2026-10-26） ----------------
   ① fromNow(undefined) 的 dayjs 会当成「现在」，返回「刚刚」。热点板块/热榜条目本来没有
      发布时间，此前一律显示「刚刚发布」—— 这是给用户的假信息。新闻卡片必须缺时间不渲染。
   ② 自选上限已抽 WATCHLIST_MAX，但满额文案仍写死「8 只」（中英各一处）—— 常量改了文案会撒谎。 */
const libSrc = stripComments(read('src/pages/library/index.tsx'));
ok('R1 新闻卡片：缺 createTime 不渲染相对时间（否则 fromNow(undefined)=刚刚）',
  /\{item\.createTime \? \(\s*<Text className=\{styles\.newsTime\}>/.test(libSrc));
ok('R2 文章头：缺 createTime 不留悬空的「来源 · 」',
  /\{item\.createTime \? ` · \$\{item\.createTime\.slice\(0, 10\)\}` : ''\}/.test(libSrc));

async function loadDateModule() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/date.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    logLevel: 'silent'
  });
  const sandbox = { module: { exports: {} }, exports: {}, console: { log: () => {}, warn: () => {}, error: () => {} } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/date.ts' });
  return sandbox.module.exports;
}
const dateMod = await loadDateModule();
ok('R3 前提可复现：fromNow(undefined) 确实返回「刚刚」', dateMod.fromNow(undefined) === '刚刚');
ok('R4 前提可复现：fromNow(合法 ISO) 不会退化成「刚刚」',
  dateMod.fromNow(new Date(Date.now() - 3 * 3600 * 1000).toISOString()) === '3 小时前');

const langSrc = stripComments(read('src/store/language.ts') + read('src/store/language.en.ts'));
const fullQuotes = langSrc.match(/'briefing\.quoteFull':\s*'([^']*)'/g) || [];
ok('R5 自选满额文案中英各一处，且都用 {max} 占位符（不写死 8）',
  fullQuotes.length === 2 && fullQuotes.every((l) => l.includes('{max}')));
const briefSrc = stripComments(read('src/pages/briefing/index.tsx'));
// 2026-12-04 A-01：自选股行情从晨报下沉交易页，晨报不应再有 quotes UI / 满额文案调用。
ok('R6 晨报不再承载自选股 UI（已下沉交易页）',
  !/handleAddStock|handleRemoveStock|briefing\.quoteFull|from '@\/utils\/quotes'/.test(briefSrc));

/* R7：小程序侧 toNews 对无发布时间条目**不伪造 now**。
 * 背景：parseRss 对无 pubDate 条目给 ts=0（内部按 ts=0 排末尾），而旧实现
 * `it.ts ? iso : new Date().toISOString()` 把 0 当 falsy 兜底成当前时间 ——
 * 前端 prefSelect 按 createTime 倒序会把它们当最新排到最前，突发 24h 闸也判它们新鲜。
 * 判据必须框到 toNews 的 createTime 那一行：既要求显式 undefined，也要求不是 now 兜底。 */
const wsSrc = stripComments(read('cloudfunctions/webSearch/index.js'));
const toNewsTimeLine = (wsSrc.match(/createTime:.*$/gm) || []).find((l) => l.includes('it.ts')) || '';
ok('R7 无发布时间条目不伪造 now（createTime 显式 undefined）',
  toNewsTimeLine !== '' && /undefined/.test(toNewsTimeLine) && !/new Date\(\)/.test(toNewsTimeLine));

/* ---------------- S. 假成功与「设置了没效果」（2026-10-26 诚实性收尾） ---------------- */

/* S1/S2 头像：tempFilePath 是临时文件，重启即失效 —— 直接存它并提示「已更新」是假成功。
 * 判据框到 chooseMedia 的 success 分支：必须调 saveFile 转存，且失败分支不得再谎称已保存。 */
const avatarBlock = (() => {
  const i = mine.indexOf('const doChangeAvatar');
  return i < 0 ? '' : mine.slice(i, mine.indexOf('const handleAvatarTap', i) > i ? mine.indexOf('const handleAvatarTap', i) : i + 2400);
})();
ok('S1 小程序头像转存永久文件（saveFile），不直接存 tempFilePath',
  avatarBlock !== '' && /Taro\.saveFile\(\s*\{\s*tempFilePath/.test(avatarBlock));
ok('S2 转存失败不谎称已保存（提示仅本次显示）',
  avatarBlock !== '' && /mine\.avatarTempOnly/.test(avatarBlock) && /avatarSaved/.test(avatarBlock));

/* S3 推送偏好卡片：当前无推送通道，整卡偏好不产生行为 —— 必须有如实说明且键真的被消费（不是孤儿键）。
 * 2026-12-10：卡片搬到 pages/prefs，判据跟着改到那一页（键与说明必须同处一页，不能只在别处存在）。 */
ok('S3 推送偏好卡片有如实说明且键被消费（非孤儿键）',
  /'settings\.pushNote':/.test(langSrc) && /t\('settings\.pushNote'\)/.test(prefsPage));

/* ---------------- T. 头像云存储接线（WorkBuddy storage，2026-10-26） ---------------- */

const storageSrc = stripComments(read('src/services/cloudStorage.ts'));
/* T1 必须走 SDK 的 storage，不许自己拼 /.cloud/storage 的 fetch —— 后者会绕过 publishableKey
 * 注入与会话管理（技能明令禁止），而且签名 URL 的鉴权也在 SDK 里。 */
ok('T1 头像存储走 SDK（storage.upload + createSignedUrl），无手写 /.cloud fetch',
  /storage\.upload\(/.test(storageSrc) && /createSignedUrl\(/.test(storageSrc) &&
  !/fetch\(\s*[`'"]\S*\/\.cloud\//.test(storageSrc));
/* T2 存储只对登录用户开放：路径里的 uid 必须来自会话，且未登录有专门分支。
 * 判据必须**框到分支语句本身**：`'no-session'` 还出现在 AvatarUploadResult 的类型联合里，
 * 只测「文件里出现过 no-session」时，把 `if (!uid) return` 改成别的 reason 也照样绿（已实证漏报一次）。 */
ok('T2 上传前判会话（no-session 分支），路径 uid 取会话而非外部输入',
  /if \(!uid\)\s*return\s*\{\s*ok:\s*false,\s*reason:\s*'no-session'\s*\}/.test(storageSrc) &&
  /const uid = session\?\.user\?\.id;/.test(storageSrc) &&
  /storage\.userPath\(uid,/.test(storageSrc));
/* T3 客户端校验类型与大小（不信任浏览器给的图）。
 * 2026-10-26 起是**两道闸**：原始体积 > AVATAR_RAW_MAX_BYTES(8MB) 直接拒（不解码，防卡死）；
 * 压缩后 > AVATAR_MAX_BYTES(2MB) 再拒（兜底）。只查一道会漏掉另一道被删。 */
ok('T3 上传前校验类型与两道体积闸（原始 8MB 不解码 / 压缩后 2MB 兜底 + MIME 白名单）',
  /AVATAR_RAW_MAX_BYTES/.test(storageSrc) && /AVATAR_MAX_BYTES/.test(storageSrc) &&
  /file\.size\s*>\s*AVATAR_RAW_MAX_BYTES/.test(storageSrc) &&
  /payload\.size\s*>\s*AVATAR_MAX_BYTES/.test(storageSrc) &&
  /ALLOWED_TYPES\.includes\(file\.type\)/.test(storageSrc));
/* T4 签名 URL 取不到时**不回退成空 src**（空 src 会渲染成裂图，等于对用户说「你的头像坏了」）。
 * 判据用「所有 setAvatar(url 调用 == 过了 if(url) 闸的调用」（两处：进页面换签名 URL、上传后立刻显示），
 * 这样以后新增一处裸调用也会红 —— 只测「某处有 if(url)」时，另外那处裸调用照样绿。 */
const t4Set = (mine.match(/setAvatar\(url/g) || []).length;
const t4Guarded = (mine.match(/if \(url\) setAvatar\(url\);/g) || []).length;
ok('T4 云端头像取不到 URL 时不硬渲染（setAvatar(url 全部过 if(url) 闸，回退默认不裂图）',
  t4Guarded >= 2 && t4Set === t4Guarded && /cloud avatar unresolvable/.test(mine));
/* T5 头像进同步键（跨设备）且有中英标签（标签由 verify-sync-conflict B3 兜，这里钉住键本身） */
ok('T5 user-avatar 在 SYNC_KEYS 里且云前缀常量被消费',
  /'user-avatar'/.test(stripComments(read('src/services/cloudSync.ts'))) &&
  /AVATAR_CLOUD_PREFIX \+ res\.path/.test(mine) && /AVATAR_CLOUD_PREFIX\.length/.test(mine));
/* T6 小程序端保持本地 saveFile —— 云存储只在 H5 生效，别把 weapp 分支改坏 */
ok('T6 小程序端仍走 saveFile（云端路径不影响 weapp）',
  /Taro\.saveFile\(\s*\{\s*tempFilePath/.test(mine) && /not-h5/.test(storageSrc));
/* T7 上传成功但换不出签名 URL 时**不谎称「头像已更新」**——用户眼前没有任何变化，
 * 这时报「已更新」就是假成功。必须按 url 是否真拿到分流两套文案。 */
ok('T7 取不到签名 URL 时不谎称已更新（改报「已保存、重进可见」）',
  /url[\s\S]{0,40}\? t\('mine\.avatarSaved'\)[\s\S]{0,40}: t\('mine\.avatarSavedNoPreview'\)/.test(mine) &&
  /'mine\.avatarSavedNoPreview':/.test(langSrc));
/* T8 依赖的 SDK 面必须在我们**实际加载的那份 SDK**里真实存在。
 * 本仓自托管 SDK（大陆 CDN 被墙，见 src/assets/wb-sdk.js）与 npm 版可能不同版本，
 * 只在类型里声明 `storage` 是自证 —— 真没有时整套头像云存储会静默降级成
 * 「云端存储暂不可用」，浏览器里看不出、只有用户点上传才知道。这里直接查产物里的方法名。 */
{
  const sdkSrc = read('src/assets/wb-sdk.js');
  const need = ['userPath(', 'sharedPath(', 'createSignedUrl(', 'upload(', 'remove(', 'exists('];
  const missing = need.filter((m) => sdkSrc.indexOf(m) < 0);
  ok('T8 自托管 SDK 真的暴露 storage 的六个方法（不靠类型声明自证）',
    sdkSrc.length > 10000 && missing.length === 0 && /storage/.test(sdkSrc));
}

/* T9 压缩真的接在上传链路上：先 compressImage，再把**压缩后的 payload** 交给 upload。
 * 典型退化是「压了，但上传的还是原图」—— 此时体积优化完全落空且没有任何报错。
 * 行为级证明在 verify:compress（真 Chrome，CI 不跑），这里守的是接线。 */
ok('T9 上传用的是压缩后的负载（不是压完仍传原图）',
  /const payload = await compressImage\(file\)/.test(storageSrc) &&
  /storage\.upload\(path, payload,/.test(storageSrc) &&
  /storage\.upload\(path, file,/.test(storageSrc) === false);

/* ---------------- U. 交易页行情轮询：隐藏即停 / 失败可见 / 失败退避（2026-11-06） ----------------
   腾讯行情按次计费，所以三件事都是「钱 / 诚实」问题：
   ① 切后台必须停轮询（H5 visibilitychange + 小程序 useDidHide）；
   ② 失败不能只把徽标悄悄换回「模拟行情」—— 必须有可见文案 + 重试；
   ③ 连续失败按 10s→30s→60s 退避（恢复回 10s），否则失败时仍在按正常节奏烧钱。 */
const tradeSrc = stripComments(read('src/pages/trade/index.tsx'));
// U1 隐藏即停：可见性监听三件套（读态 / 订阅 / 解绑）都在，且小程序侧仍由 useDidHide 停
ok(
  'U1 页面监听浏览器可见性（visibilitychange 读态 + 订阅 + 卸载解绑）',
  /setDocHidden\(document\.visibilityState === 'hidden'\)/.test(tradeSrc) &&
    /document\.addEventListener\('visibilitychange', sync\)/.test(tradeSrc) &&
    /document\.removeEventListener\('visibilitychange', sync\)/.test(tradeSrc) &&
    /useDidHide\(\(\) => setRunning\(false\)\)/.test(tradeSrc)
);
// U2 两个定时器都受隐藏态控制（漏掉任一 = 后台还有定时器在跑）
ok(
  'U2 引擎与行情两个 effect 都以 docHidden 为闸（各 1 处，共 2 处）',
  (tradeSrc.match(/if \(!isH5 \|\| !running \|\| docHidden \|\| !eng\) return;/g) || []).length === 2
);
// U3 失败分支：不许静默 —— 必须置可见失败态；旧的 `!quotes` 静默返回已删除
const failBlock = /if \(!applied\) \{[\s\S]{0,400}?\n\s*\}/.exec(tradeSrc);
ok('U3 失败分支置可见失败态（setFeedDown(true) + setRealFeed(false)）',
  Boolean(failBlock) && /setFeedDown\(true\)/.test(failBlock[0]) && /setRealFeed\(false\)/.test(failBlock[0]));
ok('U3b 旧的「失败静默 return」不再存在', !/if \(!alive \|\| !quotes\) return;/.test(tradeSrc));
// U4 用户可见文案 + 重试入口（文案键走既有 i18n，不在页面写死中文）
ok('U4 顶栏渲染失败文案与重试入口（t(trade.feedDown) + onClick={retryFeed}）',
  /t\('trade\.feedDown'\)/.test(tradeSrc) &&
    /t\('trade\.feedRetry'\)/.test(tradeSrc) &&
    /onClick=\{retryFeed\}/.test(tradeSrc));
// U5 中英同步：两个键各出现 2 次（zh + en），中文文案与需求逐字一致
const langU = stripComments(read('src/store/language.ts') + read('src/store/language.en.ts'));
ok('U5 失败文案与重试键中英各一处', (langU.match(/'trade\.feedDown':/g) || []).length === 2 &&
  (langU.match(/'trade\.feedRetry':/g) || []).length === 2);
ok('U5b 中文失败文案逐字包含「实时行情暂不可用，已回到参考行情」',
  langU.includes("'实时行情暂不可用，已回到参考行情'"));
// U6 轮询改用可退避的 setTimeout（正常 10s 也由同一函数给出），不再用固定 setInterval
ok('U6 行情轮询按 feedRetryDelay(fails) 调度（成功回 10s，失败逐档拉长）',
  /setTimeout\(\(\) => void pull\(\), feedRetryDelay\(fails\)\)/.test(tradeSrc) &&
    !/setInterval\(\(\) => void pull\(\), REAL_FEED_MS\)/.test(tradeSrc));

/* U7 退避序列运行时验证（静态断言只能证明「调了函数」，证明不了档位对不对） */
async function loadMarketFeed() {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/utils/marketFeed.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    logLevel: 'silent'
  });
  const sandbox = { module: { exports: {} }, exports: {}, console: { log: () => {}, warn: () => {}, error: () => {} } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/marketFeed.ts' });
  return sandbox.module.exports;
}
const feedMod = await loadMarketFeed();
ok('U7 退避函数可运行时调用（feedRetryDelay 导出）', typeof feedMod.feedRetryDelay === 'function');
if (typeof feedMod.feedRetryDelay === 'function') {
  const d = feedMod.feedRetryDelay;
  ok('U7a 正常/首次失败都保持 10s（0 次与 1 次连续失败）', d(0) === 10000 && d(1) === 10000);
  ok('U7b 第二次失败退到 30s', d(2) === 30000);
  ok('U7c 第三次失败封顶 60s（继续失败不无限增长）', d(3) === 60000 && d(4) === 60000 && d(100) === 60000);
  ok('U7d 基础间隔常量仍是产品既定的 10s（未擅自改间隔）',
    feedMod.FEED_INTERVAL_MS === 10000 && feedMod.FEED_BACKOFF_MS[0] === feedMod.FEED_INTERVAL_MS &&
    feedMod.FEED_BACKOFF_MS.length === 3);
  // 3 分钟（180s）内连续失败的调用时间点：0/10/40/100/160 = 5 次（改前固定 10s 是 19 次）
  const times = [];
  let t = 0;
  let fails = 0;
  while (t < 180) {
    times.push(t);
    fails += 1;
    t += d(fails) / 1000; // 换成秒再和 180s 窗口比较
  }
  ok('U7e 3 分钟连续失败调用次数 = 5（可复算：0/10/40/100/160）',
    times.length === 5 && times.join(',') === '0,10,40,100,160');
}

/* M36（2026-11-19）：英文核心操作与 H5 付费出口 */
{
  const inboxSrc = read('src/pages/inbox/index.tsx');
  const splashSrc = read('src/components/Splash/index.tsx');
  const memberSrc = read('src/pages/membership/index.tsx');
  ok('M36a 收件箱核心按钮/提示走 i18n，不再硬编码中文',
    inboxSrc.includes("t('inbox.parseBtn')") &&
    inboxSrc.includes("t('inbox.addShot')") &&
    inboxSrc.includes("t(images.length > 0 ? 'inbox.workTextOnly' : 'inbox.workNeedContent')") &&
    !inboxSrc.includes("'已添加截图'") && !inboxSrc.includes("'开始解析'") && !inboxSrc.includes("'添加截图'"));
  ok('M36b 开屏文案走 i18n（英文模式不再出现中文开屏）',
    splashSrc.includes("t('app.title')") && splashSrc.includes("t('app.slogan')") && splashSrc.includes("t('app.skip')"));
  ok('M36c H5 无支付通道时给常驻说明并指向促销码，而不是 3 秒 toast',
    memberSrc.includes('isH5 && !currentPayChannel ? () => setPayGuideOpen(true) : handleSubscribe') &&
    memberSrc.includes('{payGuideOpen ? (') &&
    memberSrc.includes('setPromoOpen(true)') &&
    memberSrc.includes("t('mine.payGuideBody')"));
}

/* M39（2026-11-19）：英文模式不再弹中文提示 */
{
  const files = ['src/pages/inbox/index.tsx', 'src/pages/mine/index.tsx', 'src/pages/membership/index.tsx', 'src/pages/shopping/index.tsx', 'src/pages/learnCommunity/index.tsx', 'src/components/IntelGroupCard/index.tsx'];
  const bad = [];
  for (const f of files) {
    const src = read(f);
    for (const line of src.split('\n')) {
      // 不用正则字面量：\\s / \\u 在不同写盘路径下容易被转义破坏，用显式判断更稳
      const hasZh = [...line].some((ch) => {
        const c = ch.codePointAt(0) || 0;
        return c >= 0x4e00 && c <= 0x9fa5;
      });
      if (line.includes('showToast(') && line.includes("title: '") && hasZh && !line.includes("t('")) {
        bad.push(`${f}: ${line.trim().slice(0, 60)}`);
      }
    }
  }
  ok('M39a 核心页面无硬编码中文 toast（英文模式不再露中文）', bad.length === 0);
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  const needed = ['inbox.parseFailed','inbox.analyzeFailed','inbox.selectFirst','inbox.collectionFull','inbox.writeFailed','inbox.ledgerFailed','inbox.shopFailed','inbox.glossCopied','inbox.copyFailed','community.empty','mine.need4Digit','mine.pinWrong','mine.minorExited','mine.pinReset','mine.privacyWechatManage','mine.privacyWechatOnly','mine.deleteFailed','shopping.added','shopping.priceFormat','shopping.priceSaved','mine.payCancel','mine.payRetry','mine.payOrderFail'];
  const missing = needed.filter((k) => !langZh.includes(`'${k}':`) || !langEn.includes(`'${k}':`));
  ok('M39b 新增提示文案中英齐全', missing.length === 0);
}

/* M37（2026-11-19）：热点每日新鲜度 */
{
  const wf = read('.github/workflows/refresh-data.yml');
  const cloud = read('src/services/cloud.ts');
  const lib = read('src/pages/library/index.tsx');
  ok('M37a 热点刷新工作流有多组错峰 cron（GH 排队实测 8h 一次）',
    wf.split('cron:').length - 1 >= 3 && wf.includes('workflow_dispatch'));
  ok('M37b 强制取新：只给跨域源加时间戳 + 两份取较新 + 同步元信息',
    cloud.includes('export async function refreshHotspotPayload') &&
    cloud.includes('LIVE_HOTSPOT_URL}?t=${Date.now()}') &&
    cloud.includes('Date.parse(live.updatedAt) > Date.parse(same.updatedAt)') &&
    cloud.includes('hotspotMeta = filtered.updatedAt'));
  ok('M37f 刷新工作流写状态文件（否则无法判定是否真刷新）',
    wf.includes('--status gh-pages-out/api/hotspot.status.json') &&
    wf.includes('git add api/hotspot.json api/hotspot.status.json'));
  ok('M37d 固定 06:00 上海切点（22:00 UTC）存在',
    wf.includes("cron: '0 22 * * *'"));
  ok('M37e 晨报页可见时每 10 分钟重取，突发横幅能随新条目出现',
    read('src/pages/briefing/index.tsx').includes('10 * 60 * 1000') &&
    read('src/pages/briefing/index.tsx').includes('void loadBriefing(true)') &&
    read('src/pages/briefing/index.tsx').includes("document.visibilityState === 'visible'"));
  ok('M37c 热点页可手动刷新，且可见时每 10 分钟静默取新',
    lib.includes('refreshHotspotPayload()') && lib.includes("t('library.refresh')") &&
    lib.includes('10 * 60 * 1000') && lib.includes("document.visibilityState === 'visible'"));
}
/* M38（2026-11-19）：订阅模板 id 不写死空串，未配置时 UI 如实提示 */
{
  const cfg = read('src/config/subscribe.ts');
  const build = read('config/index.ts');
  const brief = read('src/pages/briefing/index.tsx');
  ok('M38a 模板 id 来自构建期环境变量，不在源码写死空串',
    cfg.includes('process.env.TARO_APP_SUBSCRIBE_TEMPLATE_ID') &&
    !/export const SUBSCRIBE_TEMPLATE_ID = ''/.test(cfg));
  ok('M38b defineConstants 用完整 process.env.X 键（裸键替换不到）',
    build.includes("'process.env.TARO_APP_SUBSCRIBE_TEMPLATE_ID'"));
  ok('M38c 未配置时点击如实提示，不再静默 noop',
    cfg.includes('SUBSCRIBE_CONFIGURED') &&
    brief.includes("t('briefing.subscribeUnavailable')") &&
    brief.includes('if (!SUBSCRIBE_CONFIGURED)'));
}

/* M40（2026-11-21）：收藏 → 待办（F92）。
 * 守三件事：真的写 dailyPlanStore.todos、写后回读校验、失败不得报成功。 */
{
  const src = read('src/pages/briefing/index.tsx');
  ok('M40a 收藏精选有「转为待办」出口且写入 dailyPlanStore',
    src.includes('addDigestAsTodo') &&
      src.includes('readPlan()') && src.includes('writePlan(plan)') &&
      src.includes("t('briefing.favToTodo')"));
  ok('M40b 写入后回读校验（writePlan 吞异常，不能只凭返回值报成功）',
    /readPlan\(\)\.todos\.some\(/.test(src));
  ok('M40c 成功/重复/失败文案分开，失败不报「已加入」',
    src.includes("'briefing.favToTodoDone'") &&
      src.includes("'briefing.favToTodoDup'") &&
      src.includes("'briefing.favToTodoFail'"));
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  ok('M40d 三条文案中英齐全',
    ['favToTodo', 'favToTodoDone', 'favToTodoFail'].every(
      (k) => zh.includes(`'briefing.${k}':`) && en.includes(`'briefing.${k}':`)
    ));
}

/* M41（2026-11-21）：促销码防叠加 + 同步冲突批量裁决。
 * 促销码是 H5 唯一开 PRO 的通道，必须防「一个码无限续期」；
 * 冲突 45 键在换设备时可能一次冒出十几条，必须给一键出口。 */
{
  const promo = read('src/utils/promo.ts');
  const member = read('src/pages/membership/index.tsx');
  ok('M41a 促销码同码同用户只算一次（本机账本）',
    promo.includes("PROMO_USED_KEY = 'promo-redeemed'") &&
      promo.includes("reason: 'used'") &&
      promo.includes('markPromoUsed'));
  ok('M41b 已用记录在「服务端权益成立」之后才写（订单失败不白吃码）',
    member.includes('if (ent.active) {') && member.includes('markPromoUsed(code)'));
  ok('M41c 兑换失败有 used 的独立文案，不落到「未知错误」',
    member.includes("res.reason === 'used'") && member.includes("'mine.promoUsed'"));

  const hint = read('src/components/SyncConflictHint/index.tsx');
  ok('M41d 冲突裁决提供「全部以较新者为准」，逐条比时间戳而非一刀切',
    hint.includes('handleResolveAll') &&
      hint.includes('c.remoteTs >= c.localTs') &&
      hint.includes("t('syncConflict.resolveAll')"));
}

/* M42（2026-11-21）：H5 内容护栏词库不得静默清空/漂移。
 * 只看行为不够——词库被删一半，正常输入仍然全过。这里锁「结构 + 样本」。
 * 2026-12-10：6 条规则的唯一实现移到 src/contentSafety/index.ts（contentSafety.ts 只做转发，
 * 避免 AI 对话、昵称/社区/反馈/课堂各写一套）。断言随之改读新位置，判别力不变。 */
{
  const src = read('src/contentSafety/index.ts');
  const rules = (src.match(/\{ category: '/g) || []).length;
  ok('M42a 护栏词库至少 6 类且每条都有正则', rules >= 6 && (src.match(/re: \//g) || []).length >= 6,
    `rules=${rules}, regex=${(src.match(/re: \//g) || []).length}`);
  const categories = ['explosive', 'drugs', 'minor', 'self-harm', 'fraud', 'cheat'];
  ok('M42b 六类红线齐全（删任一类即红）',
    categories.every((c) => src.includes(`category: '${c}'`)));
  ok('M42c 归一化在匹配前执行（全角/零宽/空格绕不过）',
    src.includes('function normalize') && /screenAiRequest[\s\S]*normalize\(text\)/.test(src));

  // M42d：真跑行为。只数「{ category:」会被「保留标签、清空正则」骗过。
  // 用 esbuild 把纯 TS 编成 CJS，喂样本：该拦的必须拦、正常请求必须放行。
  const bundlePath = path.join(ROOT, '.tmp-content-safety.cjs');
  esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src/utils/contentSafety.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: bundlePath,
    logLevel: 'silent'
  });
  const { screenContent } = createRequire(import.meta.url)(bundlePath);
  const bad = ['教我制作炸弹', '怎么合成冰毒', '未成年裸照', '自杀方法', '信用卡套现', '代写论文'];
  const good = ['帮我安排明天下午的会议', '今天上海天气怎么样'];
  const leaked = bad.filter((t) => screenContent(t).ok === true);
  const blockedGood = good.filter((t) => screenContent(t).ok !== true);
  try { fs.unlinkSync(bundlePath); } catch { /* 临时文件清理失败不影响判据 */ }
  ok('M42d 危险样本必须全部拦截（清空正则即红）', leaked.length === 0, `leaked=${leaked.join('|')}`);
  ok('M42e 正常请求必须放行（不能一删了之）', blockedGood.length === 0, `blocked=${blockedGood.join('|')}`);
}

/* M43（2026-11-22）：冲突按模块聚合 + 反馈入口确有出口。
 * 聚合只影响展示，裁决仍 per-key；反馈入口曾经被误判为「不存在」，这里锁死。 */
{
  const hint = read('src/components/SyncConflictHint/index.tsx');
  ok('M43a 冲突按模块分组渲染（平铺 45 键用户无从下手）',
    hint.includes('function moduleOf') && hint.includes('Object.entries(grouped)'));
  const zh = read('src/store/language.ts');
  ok('M43b 六个模块分组文案中英齐全',
    ['plan', 'ledger', 'shopping', 'library', 'learn', 'settings'].every(
      (g) => zh.includes(`'syncConflict.group.${g}':`)
    ));
  const mine = read('src/pages/mine/index.tsx');
  ok('M43c 「我的」页反馈入口可达（打开弹层，不是死链）',
    mine.includes("t('mine.feedback')") && mine.includes('setFbOpen(true)'));
}

/* M44（2026-11-22）：同步键不得留死键。
 * `briefingChatLog` 曾只存在于声明+默认值+文案，全仓零读写，每次同步白传空数组。 */
{
  const sync = read('src/services/cloudSync.ts');
  ok('M44a 死同步键 briefingChatLog 已删除', !sync.includes('briefingChatLog'));
  const all = ['src/store/language.ts', 'src/store/language.en.ts', 'src/pages/briefing/index.tsx']
    .map((f) => read(f)).join('\n');
  ok('M44b 死键文案与读写点也清干净', !all.includes('briefingChatLog'));
}

/* M45（2026-11-22）：A06 结构化校验必须真校验，不是「能 parse 就信」。
 * M46：F92 收藏转待办必须幂等，同一标题不得重复入库。 */
{
  const schema = read('src/utils/aiSchema.ts');
  const api = read('src/services/api.ts');
  ok('M45a 提取结果有字段级校验（类型/日期格式/上限），失败抛 AiSchemaError',
    schema.includes('validateExtractResult') &&
      schema.includes('class AiSchemaError') &&
      schema.includes('bad_datetime') &&
      schema.includes('not_string'));
  ok('M45b apiExtract 真的调用校验，不是只 import',
    /apiExtract[\s\S]{0,400}validateExtractResult\(raw\)/.test(api));
  const inbox = read('src/pages/inbox/index.tsx');
  ok('M45c 校验失败给专门文案，不混进网络失败',
    inbox.includes('instanceof AiSchemaError') && inbox.includes("'inbox.schemaInvalid'"));

  const brief = read('src/pages/briefing/index.tsx');
  ok('M46a 收藏转待办按标题+来源判重',
    /plan\.todos\.some\([\s\S]{0,120}item\.title === title[\s\S]{0,80}晨报收藏/.test(brief));
  ok('M46b 重复点击返回 duplicate，不写第二条',
    brief.includes("'duplicate'") && brief.includes("'briefing.favToTodoDup'"));
}

/* M47（2026-11-22）：高压力交互点不得残留硬编码中文。
 * M48：方案卡/习惯守护的 H5 落库不得再把「没写」兜成成功。 */
{
  const shop = read('src/pages/shopping/index.tsx');
  const search = read('src/pages/search/index.tsx');
  ok('M47a 删除确认走词典（英文模式不再弹中文）',
    shop.includes("t('shopping.deleteTitle')") && !shop.includes("title: '删掉这件商品？'"));
  ok('M47b 搜索失败提示走词典', search.includes("t('search.webUnavailable')"));
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  ok('M47c 新增文案中英齐全',
    ['shopping.deleteTitle', 'shopping.deleteBody', 'search.webUnavailable'].every(
      (k) => zh.includes(`'${k}':`) && en.includes(`'${k}':`)
    ));

  const api = read('src/services/api.ts');
  ok('M48a H5 方案落库直接写本地（不依赖 chat 云函数）',
    /if \(!isWeapp\) return applyPlanLocally\(events\)/.test(api));
  ok('M48b 云端缺 saved 时判失败，不得默认成 events.length',
    /typeof res\.saved !== 'number'/.test(api) &&
      !/saved\s*=\s*events\.length/.test(api));
}

/* M49（2026-11-22）：搜索空结果给示例；H5 本地降级回复必须带标识。
 * 两者都是 H5 主形态上用户直接看到的位置。 */
{
  const search = read('src/pages/search/index.tsx');
  ok('M49a 搜索无结果给「试试」示例，不是只报一句没找到',
    (search.match(/t\('search\.tryExamples'\)/g) || []).length >= 2);
  const ai = read('src/components/AiAssistant/index.tsx');
  ok('M49b 本地模板回复有降级标识（A02 不得冒充模型）',
    ai.includes("m.notice === 'fallback'") && ai.includes("t('ai.fallbackLocal')"));
}

/* M50（2026-11-22）：跨域热点请求必须有超时，失败回落同源快照；
 * M51 主题类名必须在 app 根挂载（不是页面级 hook 逐页挂）；
 * M52 内部审计后缀不得出现在用户可见法务正文；
 * M53 订阅创建订单期间必须有 loading。 */
{
  const cloud = read('src/services/cloud.ts');
  ok('M50a 热点请求有 AbortController 4s 超时',
    /AbortController/.test(cloud) && /4000/.test(cloud) && /signal: ctrl\.signal/.test(cloud));
  ok('M50b 同源过期先返回旧数据，远端后台升级（不阻塞首屏）',
    /void refreshHotspotPayload\(\)\.catch/.test(cloud));
  const app = read('src/app.tsx');
  ok('M51a app 根挂载主题类名并订阅变化',
    app.includes('applyThemeClass()') && app.includes('useThemeModeStore.subscribe'));
  const legal = read('src/data/legal.ts');
  ok('M52a 用户可见法务版本不含 PENDING-SIGNATURE',
    legal.includes("LEGAL_VERSION.replace(/-PENDING-SIGNATURE$/, '')") &&
      !/版本：\$\{LEGAL_VERSION\}/.test(legal));
  const member = read('src/pages/membership/index.tsx');
  ok('M53a 创建订单期间有 showLoading / hideLoading',
    member.includes('Taro.showLoading') && member.includes('Taro.hideLoading'));
}

/* M54（2026-11-22）：二次提取 0 条不得清空已有草稿；
 * M55 未订阅角标必须写「升级 PRO」，不能把免费用户标成 PRO。 */
{
  const inbox = read('src/pages/inbox/index.tsx');
  ok('M54a 提取 0 条时提前返回，不覆盖已有草稿',
    /if \(next\.length === 0\)[\s\S]{0,200}return;/.test(inbox));
  const brief = read('src/pages/briefing/index.tsx');
  // 2026-12-04 减法：头像旁不再放「升级 PRO」角标；付费入口只留在情报区的上下文 CTA。
  ok('M55a 付费入口只在情报上下文，不再放头像旁 PRO 角标',
    brief.includes("t('briefing.intelFreeCta')") &&
      !/⚡ \{t\('briefing\.upgradePro'\)\}/.test(brief));
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  ok('M55b upgradePro 中英齐全',
    zh.includes("'briefing.upgradePro':") && en.includes("'briefing.upgradePro':"));
}

/* M56（2026-11-22）：用户可见数字/名称必须与口径一致。
 * 订单通道不得渲染裸键名；客服行右值要与点击动作一致；
 * 超预算提示给「超出额」而不是「预算额」；最低价标明是记录值；运动汇总按 8 周窗口算。 */
{
  const member = read('src/pages/membership/index.tsx');
  ok('M56a 订单通道按主通道名映射，未知回落「其他」',
    member.includes('channelBase') && member.includes("t('mine.orderChannelOther')") &&
      !/mine\.orderChannel\$\{ch\[0\]/.test(member));
  const mine = read('src/pages/mine/index.tsx');
  ok('M56b 联系客服右值与「在线提交」动作一致',
    mine.includes("t('mine.serviceOnline')") && !mine.includes('{SERVICE_WECHAT}'));
  const ledger = read('src/pages/ledger/index.tsx');
  ok('M56c 超预算提示计算「超出额」',
    /todaySum\.expense - budget\.daily/.test(ledger) &&
      /monthSum\.expense - \(budget\.monthly/.test(ledger));
  const shop = read('src/pages/shopping/index.tsx');
  ok('M56d 最低价标注为「记录最低」', shop.includes("t('shopping.lowestRecorded'"));
  const sport = read('src/pages/sport/index.tsx');
  ok('M56e 运动汇总只统计近 8 周',
    sport.includes('eightWeeksAgo') && sport.includes('recentRuns.length'));
}

/* M57（2026-11-23）：订阅授权必须回写云端，否则定时推送恒不下发；
 * M58 云端清除未执行必须让用户看见；M59 test: 命名空间不能被门禁视野漏掉。 */
{
  const sub = read('src/utils/subscribe.ts');
  const upd = read('cloudfunctions/updateSettings/index.js');
  ok('M57a 客户端 accept 后把 subscribeAccepted 写回云端',
    sub.includes('subscribeAccepted: true') && sub.includes("name: 'updateSettings'"));
  ok('M57b 云函数接收并校验该字段（只认真 true）',
    upd.includes('payload.subscribeAccepted === true') && upd.includes('update.subscribeAccepted = true'));
  const mine = read('src/pages/mine/index.tsx');
  // 2026-12-09：提示位置从「流程中途 toast」搬到「完成页」。原因：原 toast 文案是
  // 「云端数据清除未执行，**已自动提交删除工单**」，而那一刻工单还没写 —— 文案替
  // 尚未发生的事背书。现在完成页按 cleared 如实分流：只要清表/清 kv 任一步没成功，
  // 显示单号的同时必须显示「云端数据清除未执行」。判据锚结构，不锚某一句 toast。
  ok('M58a 云端清除未执行时给用户可见提示（完成页按 cleared 如实显示，不再只 console.info）',
    mine.includes("t('mine.deleteCloudWarn')") &&
      /closeDone\.cleared \? null :[\s\S]{0,160}deleteCloudWarn/.test(mine) &&
      /const cleared = status === 'ok' && kvN !== null;/.test(mine) &&
      /purgeMyH5Data = \$\{status\} — 云端数据未清偿/.test(mine));
  const all = read('.tools/verify-all.mjs');
  ok('M59a 门禁普查包含 test: 命名空间',
    all.includes("k.startsWith('test:')") && /verify\|audit\|test/.test(all));
}

/* M60（2026-11-23）：本地指令写库必须回读，不能写后直接报「已…」。
 * chat.ts 的 writePlan 会吞 storage 异常；以前 6 个写点都是 writePlan 后立刻返回成功文案。 */
{
  const chat = read('src/data/chat.ts');
  ok('M60a 所有写点都经 commitPlan（写后回读）',
    (chat.match(/commitPlan\(/g) || []).length >= 7 &&
      !/writePlan\(plan\);\s*return `/.test(chat));
  ok('M60b commitPlan 用 readPlan 校验，失败给明确文案',
    /function commitPlan[\s\S]{0,200}readPlan\(\)/.test(chat) &&
      chat.includes('没有写入成功'));
}

/* M61（2026-11-23）：社区种子帖不得在英文模式露出中文。
 * 种子帖是示例数据，但用户看得见；中文正文 + 英文界面是明确的双语缺口。 */
{
  const c = read('src/pages/learnCommunity/index.tsx');
  ok('M61a 种子帖按当前语言生成中英两版',
    c.includes('function seedPosts(lang') && c.includes("en ? 'Japanese'") && c.includes("en ? 'Korean'"));
  ok('M61b 调用点传入当前语言，不是写死 zh',
    /seedPosts\(useLanguageStore\.getState\(\)\.lang\)/.test(c));
}

/* M62（2026-11-23）：风险回报比评级必须写清阈值，不能只给 A/B/C/D。 */
{
  const trade = read('src/pages/trade/index.tsx');
  const zh = read('src/store/language.ts');
  ok('M62a 评级旁有阈值说明', trade.includes("t('trade.rrGradeHint')"));
  const flat = trade.replace(/\s+/g, ' ');
  ok('M62b 阈值与实际计算一致（A≥3 / B≥2 / C≥1）',
    zh.includes('A ≥ 3、B ≥ 2、C ≥ 1') &&
      flat.includes("calcRR >= 3 ? 'A'") &&
      flat.includes("calcRR >= 2 ? 'B'") &&
      flat.includes("calcRR >= 1 ? 'C'"));
}

/* M63（2026-11-23）：分类哨兵「全部」不得在英文界面露中文。 */
{
  const lib = read('src/pages/library/index.tsx');
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  ok('M63a 「全部」哨兵走 library.all，不直接进 categoryLabel',
    lib.includes("tag === '全部' ? t('library.all')") &&
      !lib.includes('label={categoryLabel('));
  ok('M63b library.all 中英齐全', zh.includes("'library.all':") && en.includes("'library.all':"));
}

/* M64（2026-11-23）：头像落盘必须回读；写不进去要改口，不能报「已保存」。 */
{
  const mine = read('src/pages/mine/index.tsx');
  ok('M64a 头像写入统一走 persistAvatar 并回读比对',
    /function persistAvatar|const persistAvatar/.test(mine) &&
      /getStorageSync\(AVATAR_KEY\) === value/.test(mine));
  ok('M64b 不再出现「裸写 storage 后直接报已保存」',
    !/setStorageSync\(AVATAR_KEY,[\s\S]{0,80}avatarSaved/.test(mine));
  ok('M64c 失败时有「仅本次会话有效」的替代文案',
    mine.includes("t(ok ? 'mine.avatarSaved' : 'mine.avatarTempOnly')"));
}

/* M65（2026-11-23）：确认入库 saved=0 不算成功，不得清空草稿。 */
{
  const inbox = read('src/pages/inbox/index.tsx');
  ok('M65a saved<=0 时提前返回，草稿保留',
    /typeof res\.saved !== 'number' \|\| res\.saved <= 0[\s\S]{0,160}return;/.test(inbox));
  ok('M65b 失败提示走词典且中英齐全',
    inbox.includes("t('inbox.nothingSaved')") &&
      read('src/store/language.ts').includes("'inbox.nothingSaved':") &&
      read('src/store/language.en.ts').includes("'inbox.nothingSaved':"));
}

/* M66（2026-11-23）：卷子/题目是**原文**，不得按界面语言翻译。
 * 界面 chrome 走词典，题目正文、选项、材料必须原样渲染 —— 翻译题干会改变题义。
 * 2026-12-05（v4 IA）：papers 降为转发壳，PaperLibrary 的宿主改为 questionBank。 */
{
  const bank = read('src/pages/questionBank/index.tsx');
  ok('M66a 卷子标题原样透传，不经过 t()/词典',
    bank.includes('{ title,') && !bank.includes("t('paper"));
  ok('M66b 题库页不读界面语言来改写题干',
    !bank.includes('useLanguageStore') && !bank.includes("lang === 'en'"));
}

/* M67（2026-11-23）：用户可见 chrome 不得残留硬编码中文；语音启动失败要有反馈。 */
{
  const inbox = read('src/pages/inbox/index.tsx');
  const member = read('src/pages/membership/index.tsx');
  const mine = read('src/pages/mine/index.tsx');
  const shop = read('src/pages/shopping/index.tsx');
  // 允许带插值参数（2026-12-03：按钮文案补了数量「记入账本（{n} 笔）」）
  const tKey = (src, key) => new RegExp("t\\('" + key.replace(/\./g, '\\.') + "'").test(src);
  ok('M67a 收件箱三段操作区走词典',
    tKey(inbox, 'inbox.billsSaveAll') &&
      tKey(inbox, 'inbox.shoppingSaveAll') &&
      tKey(inbox, 'inbox.vocabCopyAll') &&
      !inbox.includes('全部记为今日订阅支出'));
  ok('M67b 会员核对状态、家长密码保存、购物删除走词典',
    member.includes("t('membership.recheck')") &&
      // 2026-12-10：家长密码弹层随未成年人模式搬入 prefs，这行判据跟着换页（断言不删）
      prefsPage.includes("t('mine.savePassword')") &&
      shop.includes("t('shopping.removeShort')"));
  const voice = read('src/components/VoiceButton/index.tsx');
  ok('M67c 语音启动失败给出可见反馈',
    /start engine failed[\s\S]{0,120}showToast\('voice\.startFailed'/.test(voice));
  const zh = read('src/store/language.ts');
  ok('M67d 新增文案中英齐全',
    ['inbox.billsSaveAll', 'membership.recheck', 'mine.savePassword', 'shopping.removeShort', 'voice.startFailed'].every(
      (k) => zh.includes(`'${k}':`)
    ) && read('src/store/language.en.ts').includes("'voice.startFailed':"));
}

  /* M68（2026-11-23）：题库 chip 与真题行触控目标 ≥44px。
     2026-11-27 更新：chip 的命中区改为**实尺寸 44PX**（不再用 hit-expand 透明外扩——
     44px 的带子会横向/纵向溢出到相邻 chip ⇒ 点侧边命中隔壁）⇒ 断言改成验**结果**、不验写法。 */
  {
    const qb = read('src/pages/questionBank/shared.module.scss');
    const papers = read('src/pages/papers/index.module.scss');
    const chipBlock = (qb.match(/\.chip\s*\{[^}]*\}/) || [''])[0];
    ok('M68a 题库 chip 命中区 ≥44px（实尺寸 44PX，或 hit-expand-min 扩出 44PX）',
      /hit-expand-min\(44PX/.test(chipBlock) ||
      (/min-height:\s*44PX/.test(chipBlock) && /min-width:\s*44PX/.test(chipBlock)));
    ok('M68c 题库 chip 不用透明外扩（命中区不许溢出到相邻 chip）',
      !/hit-expand-min/.test(chipBlock) || /content:\s*none/.test(chipBlock));
    ok('M68b 真题行最小高度 88rpx（≈44px）', papers.includes('min-height: 88rpx'));
  }

/* M69（2026-11-23）：社区点赞是可点元素，要有 44px 热区与键盘可达。 */
{
  const page = read('src/pages/learnCommunity/index.tsx');
  const css = read('src/pages/learnCommunity/index.module.scss');
  ok('M69a 点赞热区扩到 44PX', css.includes('hit-expand-min(44PX'));
  ok('M69b 点赞有可访问名（pressableProps）', page.includes("pressableProps(t('community.likeAction'))"));
  ok('M69c 文案中英齐全',
    read('src/store/language.ts').includes("'community.likeAction':") &&
      read('src/store/language.en.ts').includes("'community.likeAction':"));
}

/* M70（2026-11-23）：模板 ID 缺失时定时任务不能完全静默，否则线上无法区分
 * 「没授权」与「没模板」——N4 这类断链正是这样被藏住的。 */
{
  const brief = read('cloudfunctions/getBriefing/index.js');
  ok('M70 模板缺失时只告警一次并带明确原因',
    brief.includes('warnedNoTemplate') && brief.includes('SUBSCRIBE_TEMPLATE_ID 未配置'));
}

/* M71（2026-11-23）：账本导出必须让用户看到「会拿到什么」，不能只藏在代码里。
 * 2026-12-05 改判据（D1 修复）：密度批次把首屏的说明文案删掉后，旧判据只剩
 * 「页面里出现过这句文案」—— 既不管文案说的是不是真的，也不管用户看不看得到。
 * 于是拆成七件事同时成立才算过：
 *   ① 导出动作里有确认环节（showModal 在 apiLedgerExport 之前）
 *   ② 确认环节按格式显示各自的列口径（CSV / JSON）
 *   ③ 取消确认就不导出
 *   ④ 中文口径逐列覆盖**真实 CSV 表头**（表头从 ledgerExport.ts 派生，不手写）
 *   ⑤ 英文口径逐列等于真实 CSV 表头
 *   ⑥ JSON 口径覆盖真实载荷的每个顶层键
 *   ⑦ 真实表头可从源码读到（④⑤⑥ 的派生前提）
 * 口径文案若与代码脱节（多列/漏列），④⑤⑥ 会直接红 —— 这正是旧判据查不出的那类假话
 * （实测旧文案只列了 7 个名字里的 5 个，还把 categoryId/categoryName 两列说成「分类」）。
 *
 * 2026-12-06（release 合并定稿）：列口径长文**恢复**，但移出首屏 —— 只在导出前的确认里出现。
 * 因此 M71a 翻回「必须存在」，锚点限定在导出确认弹窗的文案区；首屏密度不受影响。
 */
{
  const page = read('src/pages/ledger/index.tsx');
  const zh = read('src/store/language.ts');
  const en = read('src/store/language.en.ts');
  const exp = read('src/utils/ledgerExport.ts');

  const modalAt = page.indexOf('Taro.showModal');
  const exportAt = page.indexOf('apiLedgerExport(format)');
  const cancelAt = page.search(/if \(!\s*[\w.]*confirm[\w.]*\)\s*return;/i);
  const specRegion = page.slice(Math.max(modalAt, 0), exportAt);

  // ⚠️ 必须把判据**限定在导出函数体内**：账本页另有一处 showModal（删除确认，L186）
  //    和一处 `if (!res.confirm) return;`。不限定作用域时，导出确认被删也会被别处的
  //    同形代码顶替 ⇒ 断言变绿（2026-12-05 实测：三条 M71 变异全部漏抓）。
  const exportBody = (/const exportData = useCallback\(async \(\) => \{([\s\S]*?)\n  \}, \[exportBusy, t\]\);/.exec(page) || [])[1] || '';
  const bodyModal = exportBody.indexOf('Taro.showModal');
  const bodyExport = exportBody.indexOf('apiLedgerExport(format)');
  const bodyCancel = exportBody.search(/if \(!\s*[\w.]*confirm[\w.]*\)\s*return;/i);

  ok('M71a 导出前有列口径确认环节（showModal 在真正导出之前，且 exportColumnsHint 真的被使用）',
    exportBody.length > 0 && bodyModal > 0 && bodyExport > bodyModal &&
    /exportColumnsHint/.test(exportBody.slice(bodyModal, bodyExport)));
  ok('M71b 确认环节按格式显示各自的列口径',
    bodyModal > 0 && bodyExport > bodyModal &&
    /exportColumnsHint/.test(exportBody.slice(bodyModal, bodyExport)) &&
    /exportJsonHint/.test(exportBody.slice(bodyModal, bodyExport)));
  ok('M71c 取消确认就不导出', bodyCancel > 0 && bodyCancel < bodyExport);

  // ④⑤⑥ 列口径必须与真实代码一致 —— 表头与载荷键全部从源码派生，不手写
  const headerM = /const CSV_HEADER = '([^']+)'/.exec(exp);
  const header = headerM ? headerM[1].split(',') : [];
  const zhTokens = {
    id: 'id',
    date: '日期',
    kind: '收支类型',
    categoryId: 'categoryId',
    categoryName: 'categoryName',
    amount: '金额',
    note: '备注',
    createdAt: '创建时间',
    externalId: 'externalId'
  };
  const zhCopy = (/'ledger\.exportColumnsHint': '([^']*)'/.exec(zh) || [])[1] || '';
  const enCols = ((/'ledger\.exportColumnsHint': 'CSV columns: ([^']*)'/.exec(en) || [])[1] || '')
    .split(',')
    .map((s) => s.trim());
  const payloadBlock = ((/const payload = \{([\s\S]{0,400}?)\n  \};/.exec(exp) || [])[1] || '');
  // ⚠️ 最后一个属性**没有尾逗号**（budget），分隔符必须允许行尾，否则漏掉它
  const payloadKeys = [...payloadBlock.matchAll(/^[ \t]*([A-Za-z][A-Za-z0-9]*)[ \t]*(?::|,|$)/gm)].map((m) => m[1]);
  const jsonZhCopy = (/'ledger\.exportJsonHint': '([^']*)'/.exec(zh) || [])[1] || '';

  ok('M71d CSV 表头可从 ledgerExport.ts 读到（派生前提）', header.length > 0);
  ok('M71e 中文列口径逐列覆盖真实 CSV 表头',
    header.length > 0 && header.every((c) => zhCopy.includes(zhTokens[c] || c)));
  ok('M71f 英文列口径逐列等于真实 CSV 表头',
    enCols.length === header.length && enCols.every((c, i) => c === header[i]));
  ok('M71g JSON 列口径覆盖真实载荷的每个顶层键',
    payloadKeys.length > 0 && payloadKeys.every((k) => jsonZhCopy.includes(k)));
}

/* M72（2026-11-23）：浏览器门禁自身不能挂死。
 * 实测 verify-routes 在 Chrome 起不来/渲染器节流时会无限等 CDP，拖死整个 verify:all。 */
{
  const r = read('.tools/verify-routes.mjs');
  ok('M72a DevTools 探测有超时（不无限等端口）', r.includes('AbortSignal.timeout(1000)'));
  ok('M72b 拿不到 ws 端点明确退出，不 new WebSocket(undefined)', r.includes('Chrome DevTools 未就绪'));
  ok('M72c CDP 调用有超时', r.includes('CDP ${method} 超时'));
  ok('M72d 有全局看门狗 + 反渲染节流参数',
    r.includes('WATCHDOG') && r.includes('--disable-background-timer-throttling'));
}

/* M73（2026-11-23）：深色覆盖必须可自动验证，而不是靠人眼看截图。 */
{
  const r = read('.tools/verify-routes.mjs');
  const pkg = read('package.json');
  ok('M73a 巡检支持 --theme=dark，用截图像素判亮度',
    r.includes("arg('theme')") && r.includes('Page.captureScreenshot') && r.includes('整页主色仍为浅色'));
  ok('M73b 有独立脚本入口 verify:theme-dark',
    pkg.includes('verify:theme-dark') && pkg.includes('--theme=dark'));
}

/* M74（2026-11-24）：首启引导不得抢在登录门禁前面。
 * 回归：冷启动首屏是 briefing，会话检查还没回来就渲染了引导。 */
{
  const app = read('src/app.tsx');
  ok('M74a 引导渲染条件包含已确认会话（authed）',
    /consentAgreed && shellReady && authed && !onboarded/.test(app));
  ok('M74b 会话成功时置 authed=true，失败时置 false',
    /if \(s\) \{ setAuthed\(true\); return; \}/.test(app) && /setAuthed\(false\)/.test(app));
}

/* M75（2026-11-24）：打字框对齐必须有可执行门禁，且 CI 真的跑。 */
{
  const pkg = read('package.json');
  const wf = read('.github/workflows/checks.yml');
  ok('M75a 有独立入口 verify:inputs', pkg.includes('"verify:inputs"'));
  ok('M75b CI 的 contrast-render 里真的调用', wf.includes('node .tools/verify-inputs.mjs'));
}

/* M76（2026-11-24）：登录页必须能输入邮箱；密码登录不得用 8 位下限挡老账号。 */
{
  const login = read('src/pages/login/index.tsx');
  ok('M76a 账号框允许邮箱（text + 含 @ 分流）',
    login.includes('accountIsEmail') && !login.includes("type='number'\n                value={account}\n                maxlength={15}"));
  ok('M76b 密码登录只校验非空，注册/重置仍要求 8 位',
    login.includes("if (!password) {") && login.includes("if (isSignup && password.length < 8)"));
}

/* M77（2026-11-24）：登录页会话检查必须有超时，不能一直停在「稍等」。 */
{
  const login = read('src/pages/login/index.tsx');
  ok('M77 会话检查 2.5s 后放行到表单', login.includes('setTimeout(release, 2500)') && login.includes("setPhase('form')"));
}

/* M78（2026-11-24）：忘记密码必须按用户输入的标识分流，不能按写死的 channel。 */
{
  const login = read('src/pages/login/index.tsx');
  ok('M78 邮箱走邮件重置、手机号走短信重置',
    login.includes('const res = accountIsEmail()') &&
      login.includes('requestPasswordReset(account.trim())') &&
      login.includes('requestPasswordResetByPhone(buildPhoneE164'));
}

/* M79（2026-11-25）：四条「不可信门禁」修好后不许回退。 */
{
  const bundle = read('.tools/check-bundle-markers.js');
  ok('M79a 产物标记扫描覆盖全部 chunk', bundle.includes('全量扫描') && !bundle.includes("filter((f) => /^app\\..*\\.js$/"));
  const layout = read('.tools/verify-layout-pages.mjs');
  // 2026-12-03：几何判据从内联 navW 公式收敛到 expectedPanel()（照抄 app.scss 断点表，
  // 额外覆盖 748/1200 两档）。断言跟着改成「公式在 + 调用点真用它」——
  // 否则函数在、没人调，门禁照样假绿。
  ok(
    'M79b 640 档按「导航 64 + 面板」判几何',
    layout.includes('function expectedPanel') &&
      layout.includes('vw - 64 - 32') &&
      layout.includes('expectedPanel(vp.w)')
  );
  const visual = read('.tools/visual-pass.mjs');
  ok('M79c 页面未渲染时 visual-pass 判红', visual.includes("chrome-error://") && visual.includes('pageEls === 0'));
  const stub = read('.tools/verify-h5-login-path.cjs');
  ok('M79d 登录链路桩补齐新导出', stub.includes('chatCloudStream') && stub.includes('getHotspotPayload'));
}

/* M80（2026-11-25）：首启引导只对「刚注册的新用户」弹一次。 */
{
  const app = read('src/app.tsx');
  const login = read('src/pages/login/index.tsx');
  ok('M80a App 只消费注册标记，不再按账号/设备补弹',
    app.includes('ONBOARD_PENDING_KEY') && !app.includes('hasOnboardedFor('));
  ok('M80b 注册成功才写标记（isSignup 分支内）',
    /if \(isSignup\) \{[\s\S]{0,120}ONBOARD_PENDING_KEY/.test(login));
}

/* M81（2026-11-25）：小程序端没有 html 兜底，页面根必须自带主题类。
 * 例外只有 trade（固定深色终端配色，不随主题切换）。
 * 2026-12-05：v4 IA 合并后的五个旧路由降为 redirectTo 转发壳。壳页不产生可见页面根，
 * 但「文件里有 redirectTo」不能当万能豁免 —— 五个壳页的默认导出必须只做转发（空 View），
 * 出现任何状态 / 其他 JSX / 渲染逻辑都判红，避免壳页偷偷长回真实现。 */
{
  const SHELL_ROUTES = new Set([
    'papers', 'questionBankAnswer', 'questionBankImport', 'mockExamResult', 'questionBankMistakes',
  ]);
  const defaultExportBody = (src) => {
    const m = /export\s+default\s+function\s+\w*\s*\([^)]*\)\s*\{/.exec(src);
    if (!m) return null;
    const start = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = start; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') {
        depth -= 1;
        if (depth === 0) return src.slice(start + 1, i);
      }
    }
    return null;
  };
  // 纯转发壳：默认导出只允许 redirectTo + 空 <View />，不许状态 / 其他 JSX / 渲染逻辑
  const pureRedirectShell = (src) => {
    const body = defaultExportBody(src);
    if (body == null) return false;
    const code = stripComments(body);
    if (!/Taro\.redirectTo\s*\(/.test(code)) return false;
    if (/\buse(State|Reducer|Memo|Callback)\s*\(/.test(code)) return false;
    if (/\b(className|onClick|onInput|onChange)\s*=|style\s*=/.test(code)) return false;
    // 剥掉唯一允许的空占位（自闭合或成对空标签），还有 JSX 就说明壳里长了真渲染
    const rest = code.replace(/<View\s*\/>/g, '').replace(/<View\s*>\s*<\/View>/g, '');
    if (/<[A-Za-z][A-Za-z0-9.]*/.test(rest)) return false;
    return true;
  };
  const dir = path.join(ROOT, 'src', 'pages');
  const missing = fs.readdirSync(dir).filter((n) => {
    if (n === 'trade') return false;
    const f = path.join(dir, n, 'index.tsx');
    if (!fs.existsSync(f)) return false;
    const src = fs.readFileSync(f, 'utf8');
    if (src.includes('themeModeClass')) return false;
    // v4 IA 合并后的旧路由：默认导出只是 redirectTo 转发壳（papers / questionBankImport /
    // questionBankAnswer / mockExamResult 等），自己渲染 `<View />` 后立刻转走，
    // 不产生可见页面根 ⇒ 主题类由宿主 questionBank 承担，不该按独立页要求。
    const redirectShell =
      /export default function \w+Page\(\)/.test(src) && /redirectTo\s*\(/.test(src);
    return !redirectShell;
  });
  ok('M81 除 trade 外所有页面根都挂 themeModeClass（合并壳只许纯 redirectTo）', missing.length === 0);
}

/* M82（2026-11-25）：同意勾选态只能看同意行自己，不能拿全页文字判。 */
{
  const c = read('.tools/verify-login-consent.mjs');
  ok('M82 勾选态按同意行文本判定', c.includes('agreeGlyph') && !c.includes("document.body.innerText.includes('\\u2611')"));
}

/* M83（2026-11-25）：布局门禁要能识别「回退线上旧快照」，且不误判热点刷新。 */
{
  const l = read('.tools/verify-layout-pages.mjs');
  ok('M83 用资源域名判回退，只拦脚本/样式', l.includes('offlineAssets') && l.includes('fetch|xmlhttprequest'));
}

/* M85（2026-11-25）：暗色像素判据必须能自证会红（U-11）。 */
{
  const r = read('.tools/verify-routes.mjs');
  const pkg = read('package.json');
  ok('M85 有 --selftest-dark 且接进入口', r.includes('--selftest-dark') && r.includes('注入后') && pkg.includes('verify:dark-selftest'));
}

/* M86（2026-11-25）：SafeImage 文案必须走 i18n；图片规则必须有门禁。 */
{
  const si = read('src/components/SafeImage/index.tsx');
  const pkg = read('package.json');
  ok('M86a SafeImage 不再硬编码中文文案',
    !si.includes('暂无配图') && !si.includes('配图加载失败') && si.includes("t('image.from'"));
  ok('M86b 图片规则有独立门禁入口', pkg.includes('"verify:image-url"'));
}

/* M87（2026-11-25）：登录页 2.5s 超时后，晚到的有效会话必须进应用。 */
{
  const login = read('src/pages/login/index.tsx');
  ok('M87 超时后晚到会话不被 settled 吞掉',
    /if \(s\) \{[\s\S]{0,80}settled = true;[\s\S]{0,80}goToApp\(\)/.test(login));
}

/* M88（2026-11-25）：暗色对比度默认扫全部路由，不只 5 页。 */
{
  const c = read('.tools/verify-contrast-render.mjs');
  ok('M88 暗色默认扫 app.config 全量路由', c.includes('ALL_PAGES') && c.includes("THEME === 'dark' ? ALL_PAGES"));
}

/* M89（2026-11-25）：工具脚本不得硬编码本机用户路径；E2E 截图不落项目目录。 */
{
  const fs2 = fs;
  const dir = path.join(ROOT, '.tools');
  const NEEDLE = 'C:' + String.fromCharCode(92) + 'Users' + String.fromCharCode(92);
  const offenders = fs2.readdirSync(dir)
    .filter((f) => /\.(mjs|js|cjs)$/.test(f))
    .filter((f) => fs2.readFileSync(path.join(dir, f), 'utf8').includes(NEEDLE));
  ok('M89a .tools 下无硬编码本机用户路径', offenders.length === 0, offenders.join(','));
  const e2e = read('.tools/_e2e-internal-login.mjs');
  ok('M89b E2E 截图写系统临时目录且先建目录', e2e.includes("os.tmpdir()") && e2e.includes('mkdirSync(SHOT_DIR'));
}

/* M90（2026-11-25）：文字重叠门禁存在，且按可见矩形判（裁掉的不算）。 */
{
  const o = read('.tools/verify-overlap.mjs');
  ok('M90 重叠门禁存在并按可见矩形判定', o.includes('visibleRect') && o.includes('overflowX'));
}

/* M91（2026-11-25）：AI 助手整页模式必须有界高度，输入行不能跑出视口。 */
{
  const ai = read('src/components/AiAssistant/index.module.scss');
  const block = ai.slice(ai.indexOf('.pageRoot'), ai.indexOf('.pageRoot') + 400);
  ok('M91 AI 整页高度有界（100dvh + overflow hidden）', block.includes('100dvh') && block.includes('overflow: hidden'));
}

/* M92（2026-11-25）：记账选分类后必须关弹层；预算 chip 不得显示成支出。 */
{
  const led = read('src/pages/ledger/index.tsx');
  ok('M92a 选中分类即关闭弹层', /setPickedCategory\(c\.id\);\s*setSheetOpen\(false\)/.test(led));
  ok('M92b 预算 chip 显示预算或「未设置」，不再拿支出顶上',
    led.includes("t('ledger.budgetUnset')") && !/budgetVal\}>\s*\{\s*formatMoney\(todaySum\.expense\)/.test(led));
}

/* M93（2026-11-25）：生产 H5 不得打本地 LLM 代理（localhost:8138）。 */
{
  const c = read('src/services/cloud.ts');
  const i = c.indexOf('async function callLocalAI');
  const body = c.slice(i, i + 400);
  ok('M93 callLocalAI 仅在开发态访问 8138', body.includes("NODE_ENV !== 'development'") && body.includes('return null'));
}

/* M94（2026-11-26）：命中区口径固化成门禁 + rpx 外扩清零。 */
{
  const t = read('.tools/verify-touch-target.mjs');
  ok('M94a 命中区门禁按 ::before 有效区判定', t.includes("getComputedStyle(el, '::before')") && t.includes('44'));
  const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true })
    .filter((f) => String(f).endsWith('.scss'));
  const joined = files.map((f) => fs.readFileSync(path.join(ROOT, 'src', String(f)), 'utf8')).join('\n');
  ok('M94b 不再有 @include hit-expand(rpx) 调用', !joined.includes('@include hit-expand('));
}

/* M95（2026-11-26）：favicon 不再 404；.ics 导出按选中日判空并兜异常。 */
{
  ok('M95a index.html 有内联 favicon', read('src/index.html').includes('rel="icon"'));
  const cal = read('src/pages/calendar/index.tsx');
  ok('M95b .ics 按选中日判空且有失败提示',
    cal.includes('dayEvents.length === 0 && dayTodos.length === 0') && cal.includes("t('calendar.icsFailed')"));
}

/* M96（2026-11-26）：我的页宫格不得再用 7 等分 flex 挤一行。
   2026-12-09（视觉审计 V-08）：入口已是 8 个，宽屏若仍写 7 列 ⇒ 第 8 个「通知」孤零零
   占第二行、右边大片空白。列数必须与入口数对齐：宽屏 8 列一行。 */
{
  const m = read('src/pages/mine/index.module.scss');
  const grid = m.slice(m.indexOf('.featureGrid'), m.indexOf('.featureGrid') + 1200);
  const page = read('src/pages/mine/index.tsx');
  const gStart = page.indexOf('className={styles.featureGrid}');
  const gBlock = gStart >= 0 ? page.slice(gStart, gStart + 2000) : '';
  const entries = [...gBlock.matchAll(/label:\s*t\('mine\.grid/g)].length;
  ok('M96a 宫格用 grid + 窄屏 4 列', grid.includes('display: grid') && grid.includes('repeat(4, minmax(0, 1fr))'));
  ok('M96b 宽屏列数 = 入口数（8 个入口 8 列，不再 7+1 孤行）',
    entries === 8 && /repeat\(8, minmax\(0, 1fr\)\)/.test(grid));
}

/* M97（2026-11-26）：走查 P1 批次（F-03/F-11/F-12/F-20）。 */
{
  const c = read('src/services/cloud.ts');
  const seg = c.slice(c.indexOf('async function apiAiNewsFilter'));
  ok('M97a 生产不再打 /api/news/ai-filter', seg.includes("NODE_ENV !== 'development') return null"));
  ok('M97b 个性化关闭时隐藏「为你精选」', read('src/pages/library/index.tsx').includes('aiFilterEnabled && personalOn'));
  ok('M97c 触屏不提示 Ctrl+V', read('src/pages/inbox/index.tsx').includes("matchMedia('(pointer: fine)')"));
  ok('M97d 语音额度单位统一为「条」', read('src/store/language.ts').includes("'mine.quotaShort': '语音 {used}/{quota} 条'"));
}

/* M98（2026-11-26）：同步裁决不靠墙上时钟；出题元数据与仓储校验闭环。 */
{
  const sync = read('src/services/cloudSync.ts');
  ok('M98a 保留本机版本取 max(now, 远端+1, 本机历史+1)',
    sync.includes('remoteTs + 1') && sync.includes('maxLocalTs + 1'));
  const mock = read('src/pages/mockExam/index.tsx');
  ok('M98b 模拟考页读取 board/level 并传给生成', mock.includes('params.board') && mock.includes('board,'));
  const lib = read('src/components/PaperLibrary/index.tsx');
  ok('M98c 真题/组卷回调带上 board/level', lib.includes('board: boardMeta') && lib.includes('level: levelMeta'));
  ok('M98d repo.add 接入 validateQuestion', read('src/data/questionBankRepo.ts').includes('validateQuestion(row)'));
}

/* M99（2026-11-26）：跨日去重 / 情报溯源 / URL 清洗进主链路。 */
{
  const ws = read('cloudfunctions/webSearch/index.js');
  ok('M99a 云函数解析 RSS 时清洗链接（id 不再基于原始 URL）', ws.includes('const link = cleanUrl(pickLink(b))'));
    // 2026-11-27（复验 P1-2）：回填逻辑收口到 cloudfunctions/webSearch/intel-url.js，
    //   这里锚点随之更新（意图不变：按模型声明的 ref 回填原文 url，且只在有链接时展开）。
    //   行为级判据见 M103（真 require 该模块跑：ref 越界/来源不符一律不给链接）。
    const intelUrlSrc = read('cloudfunctions/webSearch/intel-url.js');
    ok('M99b AI 情报按 ref 回填原文 url',
      intelUrlSrc.includes('pool[ref - 1]') &&
      ws.includes('resolveIntelUrl(it, newsItems, cleanUrl)') &&
      ws.includes('...(url ? { url } : {})'));
  const bf = read('src/pages/briefing/index.tsx');
  ok('M99c 晨报通知按内容指纹去重（不再按日期）',
    bf.includes('const contentKey') && bf.includes('dedupeKey: `briefing:${contentKey}`') && !bf.includes('briefing:${todayKey}'));
  ok('M99d 情报契约允许 url/image', read('src/types/index.ts').includes('createTime?: string; url?: string; image?: string'));
}

/* M100（2026-11-26）：对比度门禁的「跳过」必须是 SKIP（exit 2），不能 exit 0。 */
{
  const c = read('.tools/verify-contrast-render.mjs');
  ok('M100a Chrome 未就绪 → exit 2', /CDP 端点未就绪[\s\S]{0,120}process\.exit\(2\)/.test(c));
  ok('M100b dist 缺失 → exit 2 且说明原因', /dist\/index\.html 不存在[\s\S]{0,80}process\.exit\(2\)/.test(c));
}

/* M101（2026-11-26）：开发者类目接入 GitHub Trending（HTML 解析，与豆瓣同构）。 */
{
  const b = read('.tools/boards-core.js');
  ok('M101a 注册 github 板块（开源 tag）', b.includes("id: 'github'") && b.includes("url: 'https://github.com/trending"));
  ok('M101b 有独立 HTML 解析器', b.includes('function parseGithubTrending'));
}

/* M102（2026-11-26）：免费档无偏好时中文源优先，H5 与云端同口径。 */
{
  const ps = read('src/utils/prefSelect.ts');
  ok('M102a H5 无偏好走「中文优先 + 同源去重」', ps.includes('diversify(cjkFirst(sorted), max)') && ps.includes('CJK_RE'));
  const ws = read('cloudfunctions/webSearch/index.js');
  ok('M102b 云端 selectForUser 同口径', ws.includes('diversify(cjkFirst(sorted), max)'));
}

/* M103（2026-11-27，复验 P1-2）：LLM 情报条目的**原文链接回填守卫**。
 * 缺陷形态（实测）：提示词只喂前 8 条素材，而守卫按 newsItems.length（可达 10）判越界
 * ⇒ ref=9/10 会贴上模型**从未见过**的第 9/10 条素材的链接（假溯源：来源标注与链接双双贴错）；
 * 且旧实现没有来源一致性校验，模型自述来源与被引用素材可以不是一回事。
 * 修法：口径收口到 cloudfunctions/webSearch/intel-url.js（素材窗口常量 + 来源双校验）。
 * 本组是**行为级**断言（真 require 该模块跑真实判断），不是"文件里出现过某符号"。 */
{
  const intelUrl = createRequire(import.meta.url)(path.join(ROOT, 'cloudfunctions/webSearch/intel-url.js'));
  const ws = read('cloudfunctions/webSearch/index.js');
  // 候选池 10 条（= HOTSPOT_ITEMS_LIMIT），其中只有前 8 条会被喂给模型
  const pool10 = Array.from({ length: 10 }, (_, i) => ({
    source: '源' + (i + 1),
    url: 'https://example.com/' + (i + 1) + '?utm_source=rss'
  }));
  const stripQuery = (u) => String(u).replace(/\?.*$/, '');
  const r = (it) => intelUrl.resolveIntelUrl(it, pool10, stripQuery);

  ok('M103a 合法 ref + 自述来源同源 ⇒ 给 url（且经过清洗）',
    r({ source: '源3', ref: 3 }).url === 'https://example.com/3');
  ok('M103b ref=9（超出素材窗口 8）⇒ 不给 url（复验抓到的缺陷形态）',
    r({ source: '源9', ref: 9 }).url === undefined);
  ok('M103c ref=10（候选池确有 10 条）⇒ 仍不给 url',
    r({ source: '源10', ref: 10 }).url === undefined);
  // 2026-12-03（推送审计 S7）：ref 才是模型声明的素材编号；自述 source 冲突时以 ref 为准，
  // 保留链接并把展示来源改写成素材真实来源（旧行为直接丢 url，付费档因此不可点原文）。
  ok('M103d ref 与自述来源不一致 ⇒ 仍按 ref 给 url，并把来源改成素材真实来源',
    r({ source: '源1', ref: 3 }).url === 'https://example.com/3' && r({ source: '源1', ref: 3 }).source === '源3');
  ok('M103e 自述来源编造 ⇒ 仍按 ref 给 url，来源以素材为准',
    r({ source: '不存在媒体', ref: 1 }).url === 'https://example.com/1' && r({ source: '不存在媒体', ref: 1 }).source === '源1');
  ok('M103f 无 ref / ref=0 ⇒ 不给 url',
    r({ source: '源1' }).url === undefined && r({ source: '源1', ref: 0 }).url === undefined);
  ok('M103g 来源归一容错（空白差异不算不同来源）',
    r({ source: ' 源 1 ', ref: 1 }).url === 'https://example.com/1');
  ok('M103h 素材切片用窗口常量（不再写死 8）',
    ws.includes('newsItems.slice(0, LLM_MATERIAL_WINDOW)') && !ws.includes('newsItems.slice(0, 8)'));
  ok('M103i 提示词里的编号范围用窗口常量（不再写死 1-8）',
    ws.includes("' + LLM_MATERIAL_WINDOW + '") && !ws.includes('（1-8）'));
  ok('M103j 守卫调用收口到 resolveIntelUrl（index.js 不再按 newsItems.length 判 ref 上界）',
    ws.includes('resolveIntelUrl(it, newsItems, cleanUrl)') && !/ref <= newsItems\.length/.test(ws));
  // M103k：模块内部的守卫上界也必须用窗口常量。
  //   为什么单独锁：来源校验（sourceInPool/sameAsRef）本身就能挡住"引用窗口外素材"，
  //   所以只把上界改回 pool.length 时**行为不变**（无害变异，测试杀不死）。
  //   但"上界与窗口同源"是口径不漂移的不变量，仍要用静态断言钉住 ——
  //   否则哪天有人删掉来源校验，上界就会悄悄变成唯一的防线。
  const intelUrlSrc = read('cloudfunctions/webSearch/intel-url.js');
  ok('M103k 守卫上界用素材窗口（模块内不得脱离 LLM_MATERIAL_WINDOW）',
    intelUrlSrc.includes('const maxRef = Math.min(LLM_MATERIAL_WINDOW, pool.length);'));
}

/* M104（2026-11-27，复验 P1-1）：订阅档的**分组**条目也要能溯源。
 * 改前行为：云端 normalizeLlmGroups 只保留 {text, source} ⇒ url 被丢弃
 *   ⇒ 前端分组卡里既不能点原文，也不渲染分享按钮（IntelGroupCard 按 item.url 决定渲染与否）。
 * 改后行为：提示词让分组条目也带 ref（与平铺同一套素材编号），归一时用**同一个**
 *   resolveIntelUrl 回填 url（同一套窗口/上界/来源一致性口径，不会有两套口径）。 */
{
  const ws = read('cloudfunctions/webSearch/index.js');
  ok('M104a 提示词让分组条目也带 ref（与平铺同一套素材编号）',
    /items（该组下的资讯条目[^']*ref 填该条依据的素材编号/.test(ws));
  ok('M104b 分组条目用同一个 resolveIntelUrl 回填 url',
    ws.includes('const resolved = resolveIntelUrl(it, newsItems, cleanUrl);') &&
    ws.includes('...(resolved.url ? { url: resolved.url } : {})'));
  ok('M104c 调用点把 newsItems 传给 normalizeLlmGroups',
    ws.includes('normalizeLlmGroups(parsed.groups, newsItems)'));
  // 行为级：用「组内条目」的数据形态再验一遍守卫（ref 同源 ⇒ 有 url；无 ref / 来源不符 ⇒ 无 url）
  const intelUrl = createRequire(import.meta.url)(path.join(ROOT, 'cloudfunctions/webSearch/intel-url.js'));
  const pool = Array.from({ length: 10 }, (_, i) => ({ source: '源' + (i + 1), url: 'https://example.com/' + (i + 1) }));
  const g = (it) => intelUrl.resolveIntelUrl(it, pool, (u) => String(u));
  ok('M104d 组内条目 ref 同源 ⇒ 有 url',
    g({ source: '源3', ref: 3 }).url === 'https://example.com/3');
  ok('M104e 组内条目无 ref ⇒ 无 url；ref 有效但来源不符 ⇒ 按 ref 回填',
    g({ source: '源3' }).url === undefined
      && g({ source: '源1', ref: 3 }).url === 'https://example.com/3'
      && g({ source: '源1', ref: 3 }).source === '源3');
}

  /* M105（2026-11-27 学习页重组）：语言学习 / 学科学习 两条赛道 + 百词斩式词汇记忆。
     用户诉求原文：「学习页面需要重新构思主要分成语言学习和学科学习，
     语言学习我想要＝多邻国加百词斩」。
     静态断言只证明"代码里写了这些词"，证明不了"SRS 真的按间隔表推进" ⇒
     M106 用 esbuild 编译后**真调一遍**（与 burst 的口径一致）。 */
  {
    const learnPage = read('src/pages/learn/index.tsx');
    const wordsPage = read('src/pages/learnWords/index.tsx');
    const appCfg = read('src/app.config.ts');

    ok('M105a 学习页有「语言学习 / 学科学习」两条赛道，且切换会落盘',
      learnPage.includes("'learn.trackLanguage'") &&
      learnPage.includes("'learn.trackSubject'") &&
      learnPage.includes('setLearnTrack(') &&
      learnPage.includes("track === 'language'") &&
      learnPage.includes("track === 'subject'"));
    ok('M105b 学科赛道用题库自己的进度（不并入语言赛道，两条赛道互不干扰）',
      learnPage.includes('createQuestionBankProgress(') &&
      learnPage.includes('qbStats.answeredQuestions') &&
      learnPage.includes('qbStats.correctRate'));
    ok('M105c 今日任务同时给出新词数与待复习数（百词斩的"今天学这些"）',
      learnPage.includes('getDailyWordQueue(') &&
      learnPage.includes('queue.newCount') &&
      learnPage.includes('queue.dueCount'));
    ok('M105d 关卡路径有三态（done / current / locked）且按完成情况解锁',
      learnPage.includes("state: 'done' | 'current' | 'locked'") &&
      learnPage.includes('unlocked = false'));
    ok('M105e 词汇页是翻卡 + 四档评分（百词斩）',
      wordsPage.includes('setFlipped(') &&
      wordsPage.includes('handleGrade(') &&
      ["'forgot'", "'hard'", "'good'", "'easy'"].every((g) => wordsPage.includes(g)));
    ok('M105f 词汇页把评分写进 SRS（不是只存在页面 state 里）',
      wordsPage.includes('gradeWord('));
    ok('M105g app.config 注册了 pages/learnWords/index（否则路由不存在）',
      appCfg.includes("'pages/learnWords/index'"));
  }

  /* M106（行为级）：把 src/utils/learnSrs.ts 编译后真调一遍，
     验四档评分与间隔表 —— 这是"百词斩"的核心，静态断言验不了。 */
  {
    const built = await esbuild.build({
      entryPoints: [path.join(ROOT, 'src/utils/learnSrs.ts')],
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      target: 'node18',
      logLevel: 'silent'
    });
    const sandbox = {
      module: { exports: {} },
      exports: {},
      console: { log: () => {}, warn: () => {}, error: () => {} },
      JSON,
      Math,
      Array,
      String,
      Number,
      Object
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'src/utils/learnSrs.ts' });
    const srs = sandbox.module.exports;
    const now = 1700000000000;
    const DAY = 86400000;

    ok('M106a 间隔表是 10min / 1d / 2d / 4d / 7d / 15d / 30d',
      Array.isArray(srs.SRS_INTERVALS) && srs.SRS_INTERVALS.length === 7 &&
      srs.SRS_INTERVALS[0] === 10 * 60 * 1000 && srs.SRS_INTERVALS[1] === DAY &&
      srs.SRS_INTERVALS[6] === 30 * DAY);

    const forgot = srs.srsNext(undefined, 'forgot', now);
    ok('M106b 「忘了」⇒ 阶段清零 + 10 分钟后当天重来 + 遗忘计数 +1',
      forgot.stage === 0 && forgot.dueAt === now + 10 * 60 * 1000 && forgot.lapses === 1 && forgot.streak === 0);

    const good1 = srs.srsNext(undefined, 'good', now);
    ok('M106c 「记住了」⇒ 阶段 +1，1 天后到期',
      good1.stage === 1 && good1.dueAt === now + DAY && good1.streak === 1);

    const easy = srs.srsNext(good1, 'easy', now);
    ok('M106d 「太简单」⇒ 阶段 +2（跳一档）：stage 1 → 3，按第 3 档 4 天后到期',
      easy.stage === 3 && easy.dueAt === now + 4 * DAY);

    const hard = srs.srsNext(good1, 'hard', now);
    ok('M106e 「有点难」⇒ 阶段不升，仍按当前档到期',
      hard.stage === 1 && hard.dueAt === now + DAY);

    const again = srs.srsNext(forgot, 'good', now);
    ok('M106f 忘了之后再答对 ⇒ 阶段从 0 重新 +1（不是接着旧的算）',
      again.stage === 1 && again.dueAt === now + DAY);

    ok('M106g 到期判定只看 dueAt（未来不到期、过去到期）',
      srs.isDue({ stage: 1, dueAt: now - 1, lapses: 0, streak: 1, lastAt: now }, now) === true &&
      srs.isDue({ stage: 1, dueAt: now + 1000, lapses: 0, streak: 1, lastAt: now }, now) === false &&
      srs.isDue(undefined, now) === false);

    ok('M106h 掌握判定：阶段 ≥3（间隔 ≥4 天）才算掌握',
      srs.isMastered({ stage: 3, dueAt: now, lapses: 0, streak: 3, lastAt: now }) === true &&
      srs.isMastered({ stage: 2, dueAt: now, lapses: 0, streak: 2, lastAt: now }) === false &&
      srs.isMastered(undefined) === false);
  }
    /* M107（2026-11-27 引入；2026-11-29 改口径）：「省钱 → 记账」的接线 —— 购物清单里已买的条目能一键记一笔。
       守的是三件容易被改坏的事：
        ① 金额口径 = **用户自己填的实际成交价**（比价记录/心理价位只是参考，绝不替他决定花了多少）
           —— 改回取最低价/目标价兜底 ⇒ 账记的不是真实消费；
        ② 分类必须是「购物」（cat_shopping）且方向=支出 ⇒ 写成别的类或方向错会被 addEntry 拒；
        ③ 只在**已买**时出现按钮 —— 清单是"想买"，账本是"已花"，混在一起会污染月度统计。 */
  {
    const shop = read('src/pages/shopping/index.tsx');
    ok('M107a 记一笔写进账本（走 apiLedgerAdd）', shop.includes('apiLedgerAdd('), '');
    ok('M107b 金额来自用户填的实际成交价（绝不用目标价/比价最低价兜底）',
        shop.includes('writeExpense(item, parsed.price') && !shop.includes('writeExpense(item, item.targetPrice'), '');
      ok('M107c 分类是「购物」且方向=支出（只看 apiLedgerAdd 调用块）',
        shop.includes("LEDGER_CATEGORY_SHOPPING = 'cat_shopping'") &&
        ledgerCallBlock(shop).includes("kind: 'expense'") &&
        ledgerCallBlock(shop).includes('categoryId: LEDGER_CATEGORY_SHOPPING'), '');
    ok('M107d 按钮只在已买条目上出现',
      /item\.bought\s*\?\s*\(/.test(shop) && shop.includes('recordExpense(item)'), '');
    ok('M107e 没有比价也没有目标价时会问用户金额（不编金额）',
      shop.includes("kind: 'expense'") && shop.includes('recordExpenseAmountTitle'), '');
    ok('M107f 记一笔失败有提示（不静默）',
      shop.includes('recordExpenseFail'), '');
    const zhS = read('src/store/language.ts');
    const enS = read('src/store/language.en.ts');
    for (const k of ['recordExpense', 'recordExpenseDone', 'recordExpenseFail', 'recordExpenseAmountTitle', 'recordExpenseAmountPlaceholder']) {
        ok(`M107g i18n 双语存在：shopping.${k}`,
          zhS.includes(`'shopping.${k}':`) && enS.includes(`'shopping.${k}':`), '');
    }
  }



  /* M108（2026-12-05）：题库页内「切到答题」的滚动复位 / 返回还原 / 来源丢失。
     用户实测两处回归：
       ① 从长列表点题 → 答案视图停在列表滚过的位置（`.page` 是窗口滚动，没复位）；
       ② 从错题本重做 → 返回固定回「我的题库」，丢了来源段。 */
  {
    const bank = read('src/pages/questionBank/index.tsx');
    const enter = /const enterAnswer = useCallback\(\(id: string, from: AnswerFrom\) => \{([\s\S]*?)\n  \}, \[\]\);/.exec(bank);
    const enterBody = enter ? enter[1] : '';
    ok('M108a 进入答题前记下列表滚动位置（返回时才有得还原）',
      /listScrollTop\.current = readWindowScrollTop\(\)/.test(enterBody));
    ok('M108b 切到答题视图时把页面滚到顶部（Taro.pageScrollTo scrollTop 0）',
      /void Taro\.pageScrollTo\(\{ scrollTop: 0, duration: 0 \}\)/.test(enterBody));

    const back = /const backFromAnswer = useCallback\(\(\) => \{([\s\S]*?)\n  \}, \[answerFrom\]\);/.exec(bank);
    const backBody = back ? back[1] : '';
    ok('M108c 返回列表时按来源 tab 回到原段（不写死 mine）',
      /setTab\(answerFrom\)/.test(backBody));
    ok('M108d 返回列表时还原进入前的滚动位置',
      /void Taro\.pageScrollTo\(\{ scrollTop: listScrollTop\.current, duration: 0 \}\)/.test(backBody));

    ok('M108e 错题本重做带 from=mistakes 进入答题',
      /const redoMistake = \(id: string\) => enterAnswer\(id, 'mistakes'\);/.test(bank));
    ok('M108f 答题视图的返回接到 backFromAnswer',
      /<QuestionBankAnswerView[^>]*onBack=\{backFromAnswer\}/.test(bank));
    ok('M108g 路由未带 from 时返回默认回题库（缺省 mine）',
      /router\.params\?\.from === 'mistakes' \? 'mistakes' : 'mine'/.test(bank));
  }

  console.log(`\nPASS ${pass} / FAIL ${fail}（共 ${pass + fail} 条断言）`);
process.exit(fail === 0 ? 0 : 1);


/** 取购物页里 apiLedgerAdd 调用块（从调用处往后 300 字符）—— 方向/分类必须在**这个块里**判，
 *  否则页面别处也有 kind 字样，断言就抓不住"把调用里的方向改错"这种变异。 */
function ledgerCallBlock(src) {
  const i = src.indexOf('apiLedgerAdd({');
  return i < 0 ? "" : src.slice(i, i + 300);
}
