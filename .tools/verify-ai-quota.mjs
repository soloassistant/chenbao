#!/usr/bin/env node
/**
 * verify-ai-quota.mjs —— AI 对话额度闸门（2026-10-29，审计 P1）
 *
 * 背景：`llm_events` 以前**只写不读**，免费档「每天 20 条」只写在会员页文案里，
 * 实际零拦截 —— 免费用户可无限消耗付费 AI。本门禁守两件事：
 *
 *   A 接线：AI 助手的发送路径上**真的**有闸门，且判据在 setSending(true) 之前
 *     （额度用尽不该让界面进入"发送中"）；记账只在成功回复之后 +1。
 *   B 判据：把纯规则模块编成 CJS 直接跑行为用例，守三条不变量 ——
 *     ① 云端与本地取大（清 localStorage 绕不过云端计数）
 *     ② 云端取不到 ≠ 0（降级仍拦，绝不静默放开）
 *     ③ 订阅 → 不限（remaining = -1，沿用 voiceQuota 约定）
 *
 * 为什么单独拆 `aiQuotaRules.ts` 来测：额度是"扣钱"的逻辑，必须能反复验证；
 * 而 aiQuota.ts 里混着 Taro storage 与云端 count，跑行为测试得先造一堆桩，
 * 桩一多测的就变成桩了。规则纯净 → 直接编译直接跑。
 *
 * 用法: node .tools/verify-ai-quota.mjs
 * 退出码: 0 = 全绿；1 = 有断言失败；2 = harness 自身出错
 */
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const rows = [];
function assert(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${typeof cond}`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/* ───────────── A. 接线 ───────────── */
const assistant = read('src/components/AiAssistant/index.tsx');
const quotaSrc = read('src/services/aiQuota.ts');
const rulesSrc = read('src/services/aiQuotaRules.ts');
const lang = read('src/store/language.ts') + read('src/store/language.en.ts');

// ⚠️ 断言必须看在**未注释的代码**上：第一版直接把 `bumpLocalUsage();` 注释掉，
//   字符串仍在文件里、A4/A5 照样通过 —— 变异测试当场抓出这个假绿。
const assistantCode = assistant
  .split('\n')
  .filter((l) => !/^\s*\/\//.test(l))
  .join('\n');

const gateCallIdx = assistant.indexOf("const guard = await guardAiEntry(content, 'chat');");
const sendingIdx = assistant.indexOf('setSending(true);', gateCallIdx);
const bumpIdx = assistant.indexOf('bumpLocalUsage();');
const successPushIdx = assistant.indexOf("push('assistant', safeReply(res.reply)");

assert('A1 发送路径上调用统一闸门（guardAiEntry(content, chat)）', gateCallIdx > 0, `idx=${gateCallIdx}`);
assert('A2 闸门判据在 setSending(true) 之前（额度用尽不进入"发送中"）', gateCallIdx > 0 && sendingIdx > gateCallIdx);
assert('A3 超限时弹窗引导去订阅，而不是静默失败', /ai\.quotaLimitTitle/.test(assistant) && /pages\/membership\/index/.test(assistant));
const bumpCodeIdx = assistantCode.indexOf('bumpLocalUsage();');
const successCodeIdx = assistantCode.indexOf("push('assistant', safeReply(res.reply)");
assert(
  'A4 记账在**成功回复之后**且真的存在（注释掉不算）',
  bumpCodeIdx > successCodeIdx && successCodeIdx > 0,
  `bump=${bumpCodeIdx} push=${successCodeIdx}`
);
assert('A5 记账只在这一处调用（避免双计）', assistantCode.split('bumpLocalUsage();').length - 1 === 1);
assert('A6 云端计数带 kind=chat 且按日界区间查（不是按天字符串比）', /eq\('kind',\s*'chat'\)/.test(quotaSrc) && /gte\('created_at'/.test(quotaSrc) && /lt\('created_at'/.test(quotaSrc));
assert('A7 云端查询用 count 查询（head:true，不拉全表）', /count:\s*'exact'/.test(quotaSrc) && /head:\s*true/.test(quotaSrc));
assert('A8 云端失败返回 null 而不是 0', /return null;/.test(quotaSrc) && !/catch\s*\{[^}]*return 0;/.test(quotaSrc));
assert('A9 中英文案都在（会员能力提示 + 提取 10 次/天含 {n}）',
  lang.split("'ai.quotaLimitTitle'").length - 1 === 2 &&
  lang.split("'ai.quotaLimitContent'").length - 1 === 2 &&
  lang.split("'inbox.extractQuota'").length - 1 === 2 &&
  lang.split("'inbox.extractQuotaTitle'").length - 1 === 2 &&
  lang.split("'mine.quotaAiMemberOnly'").length - 1 === 2 &&
  /\{n\}/.test(lang) &&
  !/免费档每天 \{n\} 条 AI 对话/.test(lang));
const appSrc = read('src/app.tsx');
assert(
  'A10b 订阅回放在启动链上且**未被条件包住**（换设备/清缓存后权益自动恢复）',
  /^\s*void restoreSubscriptionFromOrders\(\)/m.test(appSrc) && /initCloudSync\(\)\.then/.test(appSrc)
);
const membership = read('src/pages/membership/index.tsx');
assert(
  'A11 会员页展示 AI 额度且免费档写「会员专享」（不再出现 0/20 或 /0 条/天）',
  /getAiQuota/.test(membership) && /mine\.quotaAi/.test(membership) &&
  /mine\.quotaAiMemberOnly/.test(membership) &&
  !membership.includes('${aiQuota.used}/${aiQuota.limit}')
);
assert('A10 免费对话上限=0、提取上限=10，且 rules 是单一事实源',
  /FREE_CHAT_PER_DAY\s*=\s*0\b/.test(rulesSrc) &&
  /FREE_EXTRACT_PER_DAY\s*=\s*10\b/.test(rulesSrc) &&
  /FREE_EXTRACT_PER_DAY/.test(quotaSrc) &&
  /from '\.\/aiQuotaRules'/.test(quotaSrc));

/* A12-A15：三个入口都走同一闸门，且提取被拒不许降级成本地示例（P1-2） */
const llmSrc = read('src/services/cloudLlm.ts');
const inboxSrc = read('src/pages/inbox/index.tsx');
const entrySrc = read('src/services/aiEntryGuard.ts');
assert('A12 提取在发请求前过闸门（guardAiEntry extract），成功后 finishAiEntry',
  entrySrc.includes("extract: FREE_EXTRACT_PER_DAY") &&
  llmSrc.indexOf("guardAiEntry(content, 'extract')") > 0 &&
  llmSrc.indexOf("guardAiEntry(content, 'extract')") < llmSrc.indexOf('cloudLlmChat({ system: EXTRACT_SYSTEM_PROMPT') &&
  llmSrc.indexOf('finishAiEntry(raw)') > llmSrc.indexOf('cloudLlmChat({ system: EXTRACT_SYSTEM_PROMPT'));
assert('A13 提取被拒是**上抛**（不返回 null 降级成本地示例），收件箱有额度/内容提示',
  llmSrc.includes('throw new AiEntryBlockedError(guard.reason') &&
  inboxSrc.includes('instanceof AiEntryBlockedError') &&
  inboxSrc.includes("t('inbox.extractQuotaTitle')") &&
  inboxSrc.includes("t('inbox.extractQuota'") &&
  inboxSrc.includes("t('inbox.extractUnsafe')"));
assert('A14 出题/批改显式声明入口档位（gen/grade），不靠默认参数',
  read('src/services/paperGen.ts').includes("guardAiEntry(prompt, 'gen')") &&
  read('src/services/mockReview.ts').includes("guardAiEntry(userContent, 'grade')") &&
  read('src/services/paperAiGrading.ts').includes("guardAiEntry(prompt, 'grade')"));

/* ───────────── B. 判据行为 ───────────── */
const out = path.join(ROOT, '.tmp-verify/.ai-quota-rules.cjs');
try {
  await build({
    entryPoints: [path.join(ROOT, 'src/services/aiQuotaRules.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: out,
    logLevel: 'silent'
  });
} catch (e) {
  console.error('esbuild 编译 aiQuotaRules 失败：', e.message);
  process.exit(2);
}
const require = createRequire(import.meta.url);
const R = require(out);

// 2026-12-08（P1-2）：免费不再送 AI 对话（0），提取单独 10 次/天。
const freeChat = R.decideQuota({ subscribed: false, cloudCount: 0, localUsed: 0 });
assert('B1 免费对话上限 0：一次都不放行（会员才有 AI 对话）', freeChat.limit === 0 && freeChat.remaining === 0 && !R.canChat(freeChat), JSON.stringify(freeChat));

const extract9 = R.decideQuota({ subscribed: false, cloudCount: 9, localUsed: 9, limit: R.FREE_EXTRACT_PER_DAY });
const extract10 = R.decideQuota({ subscribed: false, cloudCount: 10, localUsed: 10, limit: R.FREE_EXTRACT_PER_DAY });
assert('B2 免费提取第 10 次仍可发、第 11 次拦住（10 次/天）',
  extract9.remaining === 1 && R.canChat(extract9) && extract10.remaining === 0 && !R.canChat(extract10),
  `9→${JSON.stringify(extract9)} 10→${JSON.stringify(extract10)}`);

const degraded = R.decideQuota({ subscribed: false, cloudCount: null, localUsed: 5, limit: 10 });
assert('B3 云端取不到 → 降级本地计数（source=local，不是 0）', degraded.source === 'local' && degraded.used === 5 && degraded.remaining === 5, JSON.stringify(degraded));

const degradedFull = R.decideQuota({ subscribed: false, cloudCount: null, localUsed: 10, limit: 10 });
assert('B4 云端取不到且本地已满 → 仍然拦住（降级不等于放开）', !R.canChat(degradedFull), JSON.stringify(degradedFull));

const takeMax = R.decideQuota({ subscribed: false, cloudCount: 3, localUsed: 7, limit: 10 });
assert('B5 云端与本地取大（本地刚 +1、云端还没落库时不低估）', takeMax.used === 7, JSON.stringify(takeMax));

const sub = R.decideQuota({ subscribed: true, cloudCount: 999, localUsed: 999 });
assert('B6 订阅 → 不限，remaining 记 -1（沿用 voiceQuota 约定）', sub.unlimited === true && sub.remaining === -1 && R.canChat(sub), JSON.stringify(sub));

const junk = R.decideQuota({ subscribed: false, cloudCount: -5, localUsed: Number.NaN, limit: 10 });
assert('B7 脏输入（负数/NaN）安全归零，不会误放行', junk.used === 0 && junk.remaining === 10, JSON.stringify(junk));

const d1 = new Date(2026, 9, 29, 23, 59, 0);
const d2 = new Date(2026, 9, 30, 0, 0, 1);
assert('B8 跨天切换（本地 23:59 与 00:01 不是同一天）', R.isSameDay({ day: R.dayKey(d1), used: 5 }, d1) && !R.isSameDay({ day: R.dayKey(d1), used: 5 }, d2));
assert('B9 空串/空值不当作今天的记录', R.isSameDay(null, d1) === false && R.isSameDay({}, d1) === false);

fs.rmSync(out, { force: true });

/* ───────────── C. 闸门链真跑（aiEntryGuard + aiQuota + rules，桩掉 Taro/云端/权益） ─────────────
 * 为什么还要真跑：B 段只测纯规则；P1-2 要守的是「提取第 11 次到底拦不拦、会员到底放不放」。
 * 这里把 aiEntryGuard 整条链编出来（真 aiQuota / 真 rules），只桩掉 Taro storage、云端 count、
 * 会员权益与内容红线 —— 计数与判定都走生产代码，不是另写一份规则。 */
const STUB = (n) => path.join(ROOT, '.tools', 'stubs', n);
async function loadGuardChain() {
  const built = await build({
    entryPoints: [path.join(ROOT, 'src/services/aiEntryGuard.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@tarojs/taro': STUB('stub-ai-quota-taro.cjs') },
    plugins: [{
      name: 'ai-quota-chain-stubs',
      setup(build) {
        build.onResolve({ filter: /^\.\/cloudAuth$/ }, () => ({ path: STUB('stub-ai-quota-cloud.cjs') }));
        build.onResolve({ filter: /^\.\/entitlement$/ }, () => ({ path: STUB('stub-ai-quota-entitlement.cjs') }));
        build.onResolve({ filter: /contentSafety$/ }, () => ({ path: STUB('stub-ai-quota-safety.cjs') }));
      }
    }]
  });
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console: { log() {}, warn() {}, error() {} },
    process: { env: {} },
    setTimeout,
    clearTimeout
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(built.outputFiles[0].text, sandbox, { filename: 'aiEntryGuard.ts' });
  return { sandbox, G: sandbox.module.exports };
}

const { sandbox: S, G } = await loadGuardChain();
const extractCall = async (used) => {
  S.__CLOUD_COUNT__ = used;
  const r = await G.guardAiEntry('明天下午三点产品评审会，请提醒我带电脑', 'extract');
  if (r.ok) G.finishAiEntry('{"events":[],"todos":[]}');
  return r;
};

S.__SUB__ = false;
S.__STORE__ = {};
S.__CLOUD_COUNT__ = 0;
const extractRuns = [];
for (let used = 0; used < 11; used += 1) extractRuns.push(await extractCall(used));
assert(
  'C1 免费提取：前 10 次放行、第 11 次被拦（真跑 guard + quota + rules）',
  extractRuns.slice(0, 10).every((r) => r.ok === true) &&
    extractRuns[10].ok === false &&
    extractRuns[10].reason === 'quota' &&
    extractRuns[10].quota.limit === 10,
  `allowed=${extractRuns.filter((r) => r.ok).length}/11 11th=${JSON.stringify(extractRuns[10])}`
);

S.__SUB__ = true;
S.__STORE__ = {};
S.__CLOUD_COUNT__ = 100;
const memberRuns = [];
for (let i = 0; i < 20; i += 1) memberRuns.push(await extractCall(100 + i));
assert(
  'C2 会员提取不限（20 次全放行，不走免费上限）',
  memberRuns.every((r) => r.ok === true),
  `member allowed=${memberRuns.filter((r) => r.ok).length}/20`
);

S.__SUB__ = false;
S.__STORE__ = {};
S.__CLOUD_COUNT__ = 0;
const chatRun = await G.guardAiEntry('你好', 'chat');
const genRun = await G.guardAiEntry('出一套题', 'gen');
const gradeRun = await G.guardAiEntry('批改这份卷子', 'grade');
assert(
  'C3 免费对话/出题/批改同样是 0 次（同一闸门、同一口径）',
  [chatRun, genRun, gradeRun].every((r) => r.ok === false && r.reason === 'quota' && r.quota.limit === 0),
  JSON.stringify([chatRun.reason, genRun.reason, gradeRun.reason])
);

S.__UNSAFE__ = true;
S.__STORE__ = {};
S.__CLOUD_COUNT__ = 0;
const unsafeRun = await G.guardAiEntry('违规内容', 'extract');
S.__UNSAFE__ = false;
assert('C4 内容红线在额度之前拦下（不查额度、不发请求）', unsafeRun.ok === false && unsafeRun.reason === 'unsafe');

console.log('AI 对话额度闸门');
for (const r of rows) console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  → ' + r.detail}`);
console.log(`\n${fail === 0 ? `PASS ${pass} / FAIL 0（共 ${rows.length} 条）` : `PASS ${pass} / FAIL ${fail}（共 ${rows.length} 条）`}`);
process.exit(fail === 0 ? 0 : 1);
