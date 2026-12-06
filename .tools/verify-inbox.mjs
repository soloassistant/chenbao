#!/usr/bin/env node
/**
 * verify-inbox.mjs —— 收件箱三条回归门禁（2026-12-03）
 *
 * 为什么需要：收件箱是全站状态最多的一页（提取→草稿→冲突→三类转存→工作助手），
 * 但 120 个 verify:* 里**一条也不覆盖它**，全靠手测。2026-12-03 审查实测到三处
 * 真实缺陷，都是"改了没人拦"的类型，所以先把这三条钉死：
 *
 *   1. 账单转存把分类写死成 cat_subscription + 日期写死今天
 *      → 任何账单都记成「今日订阅」，月度汇总被系统性污染（P0）
 *   2. 冲突检测只在 useEffect([]) 拉一次简报
 *      → inbox 是 tabBar 页不卸载，日历新增日程后永远检测不到冲突
 *   3. 截图读不出来只 console.warn
 *      → 用户以为 3 张图都识别了，实际只解析了文字（静默失败）
 *
 * 静态源码断言，不启动浏览器：这三条都是"某段代码不该再出现/必须存在"，
 * 静态检查足够，跑得快才可能每次都跑。
 * 用法: node .tools/verify-inbox.mjs   （退出码 0 全绿 / 1 有失败）
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const ok = (cond, msg, detail = '') => {
  if (cond === true) {
    pass++;
    console.log(`  ✓ ${msg}`);
  } else {
    fail++;
    console.log(`  ✗ ${msg}${detail ? ' → ' + detail : ''}`);
  }
};

const page = read('src/pages/inbox/index.tsx');
const ledger = read('src/data/ledger.ts');
const api = read('src/services/api.ts');
const zh = read('src/store/language.ts');
const en = read('src/store/language.en.ts');

console.log('收件箱门禁');

// ① 分类不得由页面写死
ok(
  !/categoryId:\s*['"]cat_subscription['"]/.test(page),
  '收件箱页不把分类写死成 cat_subscription',
  '分类必须由 addEntryFromBill 推断，页面写死会把外卖/打车记成订阅'
);
ok(
  /apiLedgerAddBill\(/.test(page) && /export function apiLedgerAddBill/.test(api),
  '账单转存走 apiLedgerAddBill（页面不自己拼 kind/category/date）'
);
ok(
  /export function addEntryFromBill/.test(ledger) && /guessExpenseCategory\(/.test(ledger),
  'ledger 层提供 addEntryFromBill + guessExpenseCategory'
);
ok(
  /isValidLedgerDate\(bill\.dueDate\)/.test(ledger),
  '账单日期优先用 dueDate，缺日期才落今天',
  '写死今天会把跨月账单算进错误月份'
);
ok(
  /cat_other_exp/.test(ledger),
  '分类兜底「其他支出」，判不出不猜'
);

// ② 简报必须每次显示都重取
ok(
  /useDidShow\(/.test(page) && /apiGetBriefing/.test(page),
  '收件箱用 useDidShow 刷新简报（冲突检测不能吃进站时的旧日程）'
);

// ③ 截图读取失败必须可见
ok(
  /return \{ list: out, failed \}/.test(page) && /setImageReadFailed\(/.test(page),
  'imagesToBase64 返回失败张数并被页面消费'
);
ok(
  /inbox\.imageReadFailed/.test(page),
  '截图读取失败在结果区渲染提示（不是只 console.warn）'
);

// ④ 文案两侧对齐，且不再出现「订阅支出」的错误承诺
ok(
  /'inbox\.imageReadFailed'/.test(zh) && /'inbox\.imageReadFailed'/.test(en),
  'inbox.imageReadFailed 中英词典都有'
);
ok(
  !/subscription spend|订阅支出/.test(zh + en),
  '账单转存按钮不再承诺「订阅支出」'
);

// ⑤ 2026-12-03 UI 修正的回归钉
const scss = read('src/pages/inbox/index.module.scss');
ok(
  /hasResultContent/.test(page) && /hasResultContent\s*\?/.test(page),
  '有结果内容时不渲染「收件箱还没有内容」空态'
);
ok(
  /\{fromNow\(h\.time\)\}/.test(page),
  '桌面右栏处理记录用相对时间（不是原始 ISO 串）'
);
ok(
  /setBills\(failed\)/.test(page) && /setShoppingHits\(failed\)/.test(page),
  '转存部分失败时保留失败项可重试（不清空整块）'
);
ok(
  /\.checkTap\s*\{[\s\S]{0,120}width:\s*44PX/.test(scss),
  '勾选框有 44PX 命中区（误触会把不该入库的条目写进日历）'
);

// ⑥ 模式 tab 必须按内容长高（定高会让英文折行文字溢出胶囊）
ok(
  /\.modeTab\s*\{[^}]{0,300}min-height:\s*64rpx/.test(scss) &&
    !/\.modeTab\s*\{[^}]{0,300}(^|\s)height:\s*64rpx/.test(scss),
  '模式 tab 用 min-height（英文文案折行不许溢出胶囊底色）'
);

// ⑦ 本地 LLM 代理必须与云函数提示词同款
//   2026-12-03 实测：代理的提示词停在「只有 events/todos/collection」的旧版，且返回值也只透传这两个
//   ⇒ 开发态永远产不出账单，「账单转存」在本地根本测不到（线上走云函数却会产出）。
const proxy = read('.tools/llm-proxy.mjs');
ok(
  /bills[\s\S]{0,80}shoppingItems[\s\S]{0,80}vocabularies/.test(proxy) && /bills: Array\.isArray/.test(proxy),
  '本地 llm-proxy 的提取提示词与返回都含 bills/shoppingItems/vocabularies'
);

console.log(fail === 0 ? `\n✓ 全部通过（${pass}）` : `\n✗ ${fail} 条失败 / ${pass} 条通过`);
process.exit(fail === 0 ? 0 : 1);
