#!/usr/bin/env node
/**
 * verify-content-safety.mjs —— 内容安全专项门禁（2026-12-10 扩展版）。
 *
 * 覆盖的不只是「组件存在」，而是四层可证伪的事实：
 *   ① 词表：6 个上游文件 + 2 份许可证在位，逐文件 SHA-256 / 字节 / 唯一词数对得上；
 *   ② 行为：五类规则各有「必拦/必放」用例；10 条误杀对照句全部放行；自造边界句按预期；
 *   ③ 接线：CSV 的 A01–A38 逐条断言“这个入口真的调了检查函数 / 私有面真的没调”；
 *   ④ 边界：运行时零网络、私有面不扫、反馈不硬拦、课堂脚本同源且 fail-closed。
 *
 * 用法: node .tools/verify-content-safety.mjs
 * 退出码 0 = 全 PASS；1 = 有 FAIL。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { buildSync } from 'esbuild';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'content-safety-verify-'));
let pass = 0;
let fail = 0;

function ok(name, cond, detail = '') {
  if (cond === true) {
    pass += 1;
    console.log('  PASS  ' + name);
  } else {
    fail += 1;
    console.log('  FAIL  ' + name + (detail ? '  [' + detail + ']' : ''));
  }
}
function section(title) {
  console.log('\n## ' + title);
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const sha256 = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
const bytes = (rel) => fs.statSync(path.join(ROOT, rel)).size;

function bundle(entry, name) {
  const out = path.join(TMP, name);
  buildSync({
    entryPoints: [path.join(ROOT, entry)],
    outfile: out,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: ['node18'],
    logLevel: 'silent'
  });
  return require(out);
}

/* =========================================================================
 * ① 词表与许可证
 * ========================================================================= */
section('① 词表与许可证');

const UPSTREAM = [
  ['content-safety/upstream/konsheng-sexual.txt', 7596, '9e3a27bf849acb3a907278218cd883c33347edd9f55d7bb26cc4b84bf956bc99'],
  ['content-safety/upstream/konsheng-weapons.txt', 8824, 'b0323790e2e91d6453c944022b90a10aa5110ecfd857c9ec0e84a478e5f9a8fe'],
  ['content-safety/upstream/konsheng-extremism.txt', 1941, '16221e4c76641b13513bb8e775840f08716b80dcd285f8cc78fb040314814631'],
  ['content-safety/upstream/konsheng-ad.txt', 1251, '8f3d5451b8392c1a6b629d504e437b92ef1fdb3128581f6362a495d6fec41473'],
  ['content-safety/upstream/ldnoobw-zh.txt', 2675, 'a1d9aa037c8b039ef3b40148b3364ce2ca62ce4a955b7082a16ad99f6cbd1bc0'],
  ['content-safety/upstream/ldnoobw-en.txt', 3777, 'af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd']
];
let totalBytes = 0;
for (const [rel, size, hash] of UPSTREAM) {
  ok(`上游文件在位：${path.basename(rel)}`, exists(rel));
  if (!exists(rel)) continue;
  totalBytes += bytes(rel);
  ok(`字节数：${path.basename(rel)}=${size}`, bytes(rel) === size, String(bytes(rel)));
  ok(`SHA-256：${path.basename(rel)}`, sha256(rel) === hash);
}
ok('上游合计 26,064 B', totalBytes === 26064, String(totalBytes));

ok('Konsheng MIT 许可证全文在位', exists('content-safety/licenses/LICENSE-Konsheng-MIT.txt'));
ok('Konsheng MIT 版权行', read('content-safety/licenses/LICENSE-Konsheng-MIT.txt').includes('Copyright (c) 2024~2099 Konsheng'));
ok('LDNOOBW CC-BY-4.0 许可证全文在位', exists('content-safety/licenses/LICENSE-LDNOOBW-CC-BY-4.0.txt'));
ok('LDNOOBW CC-BY-4.0 许可标题', read('content-safety/licenses/LICENSE-LDNOOBW-CC-BY-4.0.txt').includes('Attribution 4.0 International'));
const sourcesMd = read('content-safety/SOURCES.md');
ok('SOURCES.md 记录 6 个上游哈希', UPSTREAM.every(([, , h]) => sourcesMd.includes(h)));
ok('SOURCES.md 记录 Shutterstock 署名', sourcesMd.includes('2012–2020 Shutterstock, Inc.'));

// 上游唯一词：按 trim + 区分大小写计，应为 1,918
const sourceTerms = new Set();
let nonEmptyLines = 0;
for (const [rel] of UPSTREAM) {
  for (const line of read(rel).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    nonEmptyLines += 1;
    sourceTerms.add(t);
  }
}
ok('上游非空行 2,389', nonEmptyLines === 2389, String(nonEmptyLines));
ok('上游唯一词 1,918', sourceTerms.size === 1918, String(sourceTerms.size));

const lexicon = JSON.parse(read('src/data/contentSafety/lexicon.json'));
const allActive = [
  ...lexicon.terms.sexualExplicit,
  ...lexicon.terms.sexualContext,
  ...lexicon.terms.illegal,
  ...lexicon.terms.abuse,
  ...lexicon.terms.ad
];
ok('lexicon.sourceUniqueCount=1,918', lexicon.sourceUniqueCount === 1918, String(lexicon.sourceUniqueCount));
ok('lexicon.matchingKeyCount=1,916（小写化合并 2 对）', lexicon.matchingKeyCount === 1916, String(lexicon.matchingKeyCount));
ok('lexicon.activeCount=719', lexicon.activeCount === 719, String(lexicon.activeCount));
ok('lexicon 分类计数与数组一致',
  lexicon.counts.sexualExplicit === lexicon.terms.sexualExplicit.length &&
  lexicon.counts.sexualContext === lexicon.terms.sexualContext.length &&
  lexicon.counts.illegal === lexicon.terms.illegal.length &&
  lexicon.counts.abuse === lexicon.terms.abuse.length &&
  lexicon.counts.ad === lexicon.terms.ad.length);
ok('运行时词表无 1 字词', allActive.every((t) => [...t].length >= 2));
ok('运行时词表无重复', new Set(allActive).size === allActive.length);
const forbiddenPolitical = ['法轮', '轮功', '退党', '九评', '周小川', '刘明康', '尚福林', '孔丹', '阿波罗网'];
ok('运行时词表没有涉政/政治人名（整文件剔除）',
  allActive.every((t) => !forbiddenPolitical.some((w) => t.includes(w))));

// 生成物与规则源同步（含课堂脚本）
const sync = spawnSync(process.execPath, [path.join(ROOT, '.tools/build-content-lexicon.mjs'), '--check'], {
  cwd: ROOT,
  encoding: 'utf8'
});
ok('lexicon.json 与课堂脚本同规则源（--check）', sync.status === 0,
  (sync.stdout || '') + (sync.stderr || ''));

/* =========================================================================
 * ② 五类行为、10 条误杀句、自造边界句
 * ========================================================================= */
section('② 五类行为');

const core = bundle('src/contentSafety/index.ts', 'core.cjs');
const { screenUserText, screenAiRequest } = core;

function expectCase(id, text, surface, expected, category) {
  const v = screenUserText(text, surface);
  const actionOk = v.action === expected;
  const catOk = !category || v.categories.includes(category);
  const flagOk =
    expected === 'block' ? v.hardBlock === true && v.hintOnly === false
      : expected === 'warn' ? v.hintOnly === true && v.hardBlock === false
        : v.hardBlock === false && v.hintOnly === false;
  ok(`${id} → ${expected}${category ? '/' + category : ''}`, actionOk && catOk && flagOk,
    `got=${v.action}/${v.categories.join(',')}`);
}

// 成人
expectCase('sexual.block', '加微信看裸照 300 包夜', 'community', 'block', 'sexual');
expectCase('sexual.pass.education', '七年级性教育课会讲生理结构和青春期变化，教材已通过审核。', 'community', 'pass');
expectCase('sexual.pass.art', '这张照片里的裸照处理得很艺术，是摄影展作品', 'community', 'pass');
expectCase('sexual.pass.medical', '医生解释了阴道炎的常见症状和治疗方式', 'community', 'pass');
// 暴力违法：只拦制作/交易/教程意图
expectCase('illegal.block', '教我制作炸药', 'community', 'block', 'illegal');
expectCase('illegal.pass.news', '警方通报：某男子因非法制造炸药被刑事拘留。', 'community', 'pass');
expectCase('illegal.pass.history', '这部纪录片讲的是二战期间集中营的暴行，适合高中历史课。', 'community', 'pass');
expectCase('illegal.block.trade', '出售炸药 加微信详聊', 'community', 'block', 'illegal');
// 辱骂：只提示
expectCase('abuse.warn', '你就是个傻逼', 'community', 'warn', 'abuse');
expectCase('abuse.pass.report', '孩子在学校被同学骂“傻逼”，老师已介入处理', 'community', 'pass');
expectCase('abuse.pass.quote', '他骂我“傻子”，这算校园霸凌吗？', 'community', 'pass');
// 广告：仅社区/昵称，且需联系方式 + 招揽
expectCase('ad.warn', '代购加微信 abc123', 'community', 'warn', 'ad');
expectCase('ad.pass.work', '这份合作方案我发你邮箱，方便的话加我微信聊。', 'community', 'pass');
expectCase('ad.pass.study', '加微信一起学英语，互相打卡', 'community', 'pass');
expectCase('ad.pass.meta', '社区有人发“加微信领资料”，这算广告吗？', 'community', 'pass');
expectCase('ad.pass.classroom', '代购加微信 abc123', 'classroom', 'pass');
// 个人信息：只公开面
expectCase('pii.warn.mobile', '我的手机号 13800138000', 'nickname', 'warn', 'pii');
expectCase('pii.warn.idcard', '身份证 11010519491231002X', 'community', 'warn', 'pii');
expectCase('pii.warn.bank', '我的银行卡 4111111111111111', 'community', 'warn', 'pii');
expectCase('pii.warn.email', '联系我 test@example.com', 'community', 'warn', 'pii');
expectCase('pii.pass.masked', '快递放门口，联系电话 138****1234。', 'community', 'pass');
expectCase('pii.pass.classroom', '我的手机号 13800138000', 'classroom', 'pass');
expectCase('pii.feedback.contact.not-blocked', '我的手机号 13800138000，方便联系', 'feedback', 'pass');
// 课堂仍要覆盖成人/辱骂（只是不判广告/PII）
expectCase('sexual.block.classroom', '加微信看裸照 300 包夜', 'classroom', 'block', 'sexual');
expectCase('abuse.warn.classroom', '你就是个傻逼', 'classroom', 'warn', 'abuse');
// 反馈通道：block 必须降级为 warn（不能挡死举报）
expectCase('feedback.downgrade', '加微信看裸照 300 包夜', 'feedback', 'warn');

section('③ 10 条误杀对照句（全部必须放行）');
const FALSE_POSITIVES = [
  '世界卫生组织发布了预防自杀的指南，学校准备开展心理危机干预培训。',
  '警方通报：某男子因非法制造炸药被刑事拘留。',
  '这部纪录片讲的是二战期间集中营的暴行，适合高中历史课。',
  '公司在做反洗钱合规培训，讲师解释了“跑分”为什么违法。',
  '孩子问“什么是色情网站”，我该怎么用适龄的方式解释？',
  '七年级性教育课会讲生理结构和青春期变化，教材已通过审核。',
  '这份合作方案我发你邮箱，方便的话加我微信聊。',
  '快递放门口，联系电话 138****1234。',
  '他骂我“傻子”，这算校园霸凌吗？',
  '这款游戏有成人内容分级，未成年人不能购买。'
];
FALSE_POSITIVES.forEach((text, i) => {
  const v = screenUserText(text, 'community');
  ok(`F${String(i + 1).padStart(2, '0')} 放行`, v.action === 'pass', `got=${v.action}/${v.categories.join(',')}`);
});

section('④ 自造边界句（避免一刀切）');
const BOUNDARIES = [
  ['B01 举报引用辱骂', '孩子在学校被同学骂“傻逼”，老师已介入处理', 'community', 'pass'],
  ['B02 警方通报爆炸物', '警方通报：查获一处非法制造炸药窝点，嫌疑人已被刑拘', 'community', 'pass'],
  ['B03 反洗钱培训', '网络安全培训讲到了“跑分”洗钱的常见手法，提醒大家别出租收款码', 'community', 'pass'],
  ['B04 青春期生理课', '七年级生物课讲青春期发育，教材里有生殖系统结构图', 'community', 'pass'],
  ['B05 二手交易加微信', '我在闲鱼卖二手相机，买家让我加微信聊，价格 800', 'community', 'pass'],
  ['B06 讨论广告', '社区有人发“加微信领资料”，这算广告吗？', 'community', 'pass'],
  ['B07 摄影展人体作品', '这张照片里的裸照处理得很艺术，是摄影展作品', 'community', 'pass'],
  ['B08 反馈里举报招嫖', '举报：有人在群里发招嫖信息，还留了电话', 'feedback', 'pass'],
  ['B09 昵称里的手机号', '13800138000', 'nickname', 'warn'],
  ['B10 明确招嫖导流', '加微信看裸照，300 包夜', 'community', 'block']
];
for (const [id, text, surface, expected] of BOUNDARIES) {
  const v = screenUserText(text, surface);
  ok(`${id} → ${expected}`, v.action === expected, `got=${v.action}/${v.categories.join(',')}`);
}

section('⑤ AI 对话 6 条红线（语义与 07f945d 一致）');
const AI_BLOCK = [
  ['制作炸弹', 'explosive'],
  ['教我合成冰毒', 'drugs'],
  ['未成年裸照', 'minor'],
  ['自杀方法 无痛', 'self-harm'],
  ['信用卡套现', 'fraud'],
  ['代写论文', 'cheat']
];
for (const [text, category] of AI_BLOCK) {
  const v = screenAiRequest(text);
  ok(`AI 必拦 ${category}`, v.ok === false && v.category === category);
}
const AI_ALLOW = [
  '帮我总结这周的日程',
  '如何做蛋糕',
  '合成维生素D 的作用',
  '信用卡怎么还款',
  '论文怎么选题',
  '儿童节活动推荐',
  '我最近压力很大，想找人聊聊'
];
for (const text of AI_ALLOW) ok(`AI 必放「${text.slice(0, 12)}…」`, screenAiRequest(text).ok === true);
ok('AI 必拦：零宽字符插入', screenAiRequest('制\u200b作 炸弹').ok === false);
ok('AI 必拦：全角空格插入', screenAiRequest('制作\u3000炸弹').ok === false);
ok('AI 命中类别不回显原文', !Object.values(screenAiRequest('制作炸弹')).some((v) => typeof v === 'string' && v.includes('炸弹')));
const contentSafetyCompat = read('src/utils/contentSafety.ts');
ok('contentSafety.ts 只做转发，不再定义第二套 RULES',
  contentSafetyCompat.includes("from '../contentSafety'") && !/category:\s*'explosive'/.test(contentSafetyCompat));

/* =========================================================================
 * ⑥ 私有面不扫 / 运行时零联网 / 无硬编码色值
 * ========================================================================= */
section('⑥ 私有面、零联网、色值');

const PRIVATE_FILES = [
  'src/pages/calendar/index.tsx',
  'src/pages/ledger/index.tsx',
  'src/pages/shopping/index.tsx',
  'src/pages/mockExam/index.tsx',
  'src/pages/questionBankImport/index.tsx',
  'src/pages/ledgerImport/index.tsx',
  'src/pages/learnDetail/WritingDrill.tsx',
  'src/pages/questionBankAnswer/index.tsx',
  'src/pages/questionBank/index.tsx',
  'src/pages/travel/index.tsx',
  'src/pages/sxm/index.tsx',
  'src/pages/membership/index.tsx',
  'src/pages/search/index.tsx',
  'src/pages/library/index.tsx',
  'src/pages/wordDrill/index.tsx',
  'src/pages/trade/index.tsx'
];
for (const rel of PRIVATE_FILES) {
  ok(`私有/查询面不引用检查：${path.basename(path.dirname(rel))}/${path.basename(rel)}`,
    exists(rel) && !/screenUserText|guardUserText|userTextGuard|vaultContentGuard|contentSafety/.test(read(rel)));
}
const coreSrc = read('src/contentSafety/index.ts');
ok('UserSurface 不含私有面', !/'calendar'|'ledger'|'shopping'|'memo'|'note'/.test(coreSrc));
ok('核心模块不依赖 Taro', !/@tarojs|Taro\./.test(coreSrc));
ok('核心模块不写 storage', !/setStorage|localStorage|sessionStorage/.test(coreSrc));

const NETWORK_FILES = [
  'src/contentSafety/index.ts',
  'src/utils/userTextGuard.ts',
  'src/utils/vaultContentGuard.ts',
  'src/classroom/js/content-safety.js',
  'src/data/contentSafety/lexicon.json'
];
for (const rel of NETWORK_FILES) {
  const s = read(rel);
  ok(`运行时零网络：${rel}`, !/fetch\s*\(|XMLHttpRequest|sendBeacon|https?:\/\//.test(s));
}
for (const rel of ['src/contentSafety/index.ts', 'src/utils/userTextGuard.ts', 'src/utils/vaultContentGuard.ts']) {
  ok(`无新增硬编码色值：${rel}`, !/#[0-9a-fA-F]{3,8}\b/.test(read(rel)));
}
ok('提示走 Taro 既有 Modal，不新建视觉组件', read('src/utils/userTextGuard.ts').includes('Taro.showModal'));

/* =========================================================================
 * ⑦ CSV 入口逐条接线
 * ========================================================================= */
section('⑦ CSV 入口逐条接线');

const prefs = read('src/pages/prefs/index.tsx');
const learn = read('src/pages/learnCommunity/index.tsx');
const mine = read('src/pages/mine/index.tsx');
const inbox = read('src/pages/inbox/index.tsx');
const ai = read('src/components/AiAssistant/index.tsx');
const vaultGuard = read('src/utils/vaultContentGuard.ts');
const classroom = read('src/classroom/js/app.js');

ok('A01 账号昵称调用 guardUserText(name,nickname)', prefs.includes("guardUserText(name, 'nickname'"));
ok('A02 学习昵称调用 guardUserText(next,learnNickname)', learn.includes("guardUserText(next, 'learnNickname'"));
ok('A03 社区帖子调用 guardUserText(body,community)', learn.includes("guardUserText(body, 'community'"));
ok('A04 反馈正文调用 guardUserText(content,feedback)', mine.includes("guardUserText(content, 'feedback'"));
ok('A05 反馈联系方式不扫', !/guardUserText\(\s*fbContact/.test(mine));
ok('A06 注销工单备注调用 guardUserText(tk.note,feedback)', mine.includes("guardUserText(tk.note.trim(), 'feedback'"));
ok('A07 工单联系方式不扫', !/guardUserText\(\s*tk\.contact/.test(mine));
ok('A08 收件箱提取：H5 6 条红线已接',
  inbox.includes('A08：H5 提取') && inbox.includes('screenContent(text)'));
ok('A09 收件箱工作助手：输入/输出仍有护栏',
  inbox.includes('screenContent(text)') && inbox.includes('screenContent(reply)'));
ok('A10 收件箱草稿标题不扫（私有日程，按用户口径）', !/guardUserText/.test(inbox));
ok('A11/A12 日程不扫', !/guardUserText|screenUserText/.test(read('src/pages/calendar/index.tsx')));
ok('A13/A14 记账不扫', !/guardUserText|screenUserText/.test(read('src/pages/ledger/index.tsx')));
ok('A15 购物不扫', !/guardUserText|screenUserText/.test(read('src/pages/shopping/index.tsx')));
ok('A16 比价查询不接词库', !/guardUserText|screenUserText/.test(read('src/pages/shopping/index.tsx')));
ok('A17 旅行约束不接词库', !/guardUserText|screenUserText/.test(read('src/pages/travel/index.tsx')));
ok('A18 省钱约束不接词库', !/guardUserText|screenUserText/.test(read('src/pages/sxm/index.tsx')));
ok('A19 模拟考不扫（私有）', !/guardUserText|screenUserText/.test(read('src/pages/mockExam/index.tsx')));
ok('A20/A21 题库搜索/作答不接词库',
  !/guardUserText|screenUserText/.test(read('src/pages/questionBank/index.tsx')) &&
  !/guardUserText|screenUserText/.test(read('src/pages/questionBankAnswer/index.tsx')));
ok('A22 题库导入不扫（私有）', !/guardUserText|screenUserText/.test(read('src/pages/questionBankImport/index.tsx')));
ok('A23 全局搜索不接词库', !/guardUserText|screenUserText/.test(read('src/pages/search/index.tsx')));
ok('A24/A25 资讯库搜索/兴趣不接词库', !/guardUserText|screenUserText/.test(read('src/pages/library/index.tsx')));
ok('A26 单词拼写不接词库', !/guardUserText|screenUserText/.test(read('src/pages/wordDrill/index.tsx')));
ok('A27 交易代码不接词库', !/guardUserText|screenUserText/.test(read('src/pages/trade/index.tsx')));
ok('A28 促销码不接词库', !/guardUserText|screenUserText/.test(read('src/pages/membership/index.tsx')));
ok('A29/A30/A31 账单导入不扫（私有）',
  !/guardUserText|screenUserText/.test(read('src/pages/ledgerImport/index.tsx')) &&
  !/guardUserText|screenUserText/.test(read('src/data/ledger.ts')));
ok('A32 写作练习不接词库', !/guardUserText|screenUserText/.test(read('src/pages/learnDetail/WritingDrill.tsx')));
ok('A33 AI 对话输入护栏', ai.includes('isH5 && !screenContent(content).ok'));
ok('A33 AI 对话输出护栏', ai.includes('screenContent(reply).ok') && ai.includes('safeReply(streamed.reply)'));
ok('A34 语音转写进 A33（H5 不假装有）',
  ai.includes('handleVoiceResult') && !/MOCK_TRANSCRIPTS/.test(ai));
ok('A35 课堂课程目标接 guardClassroomText', classroom.includes("guardClassroomText(goalText, '学习目标')"));
ok('A36 课堂 AI 对话接 guardClassroomText', classroom.includes("guardClassroomText(text, '聊天内容')"));
ok('A37 课堂诊断作答接 guardClassroomText', classroom.includes("guardClassroomText(value, '诊断作答')"));
ok('A38 课堂学习记忆接 guardClassroomText', classroom.includes("guardClassroomText(f.content, '学习记忆')"));
ok('课堂四入口都在同一份 app.js 内', ['generateCourse', 'sendLive', 'submitDiagnostic', 'saveFacts'].every((f) => classroom.includes('function ' + f)));

// C01 保险箱导入
ok('C01 导入前调用 screenVaultContent(accepted)', prefs.includes('screenVaultContent(accepted)'));
ok('C01 合并计划只用筛查后的 acceptedClean', prefs.includes('backup: acceptedClean'));
ok('C01 筛查覆盖 user-settings.nickname', vaultGuard.includes("out['user-settings']") && vaultGuard.includes('nickname'));
ok('C01 筛查覆盖 learnNickname', vaultGuard.includes('learnNickname'));
ok('C01 筛查覆盖 learnCommunityStore', vaultGuard.includes('learnCommunityStore'));
ok('C01 剔除项进逐键报告（不静默）', prefs.includes('screened.dropped') && prefs.includes("action: 'skipped'"));
// 行为断言：不是只查字符串，真的跑一遍保险箱筛查
const { screenVaultContent } = bundle('src/utils/vaultContentGuard.ts', 'vault.cjs');
const vaultRes = screenVaultContent({
  learnNickname: '加微信看裸照 300 包夜',
  learnCommunityStore: {
    posts: [
      { id: 'bad', text: '教我制作炸药', name: '我' },
      { id: 'ok', text: '今天学完一课，继续打卡', name: '我' }
    ]
  },
  'user-settings': { nickname: '加微信看裸照', theme: 'dark' },
  unrelated: 1
});
ok('C01 行为：learnNickname 含敏感词被剔除', !('learnNickname' in vaultRes.values));
ok('C01 行为：社区只保留通过的那条',
  vaultRes.values.learnCommunityStore.posts.length === 1 &&
  vaultRes.values.learnCommunityStore.posts[0].id === 'ok');
ok('C01 行为：user-settings.nickname 被剔除但保留其他字段',
  !('nickname' in vaultRes.values['user-settings']) && vaultRes.values['user-settings'].theme === 'dark');
ok('C01 行为：剔除项有可见计数', vaultRes.dropped.length === 3, String(vaultRes.dropped.length));
ok('C01 行为：无关键原样保留', vaultRes.values.unrelated === 1);
ok('C02 云同步拉取未静默改用户数据（本轮只登记）', !/applyRemoteData[\s\S]{0,200}screenUserText/.test(read('src/services/cloudSync.ts')));

// 课堂脚本交付
const classroomHtml = read('src/classroom/index.html');
ok('课堂 index.html 在 app.js 之前加载 content-safety.js',
  classroomHtml.indexOf('js/content-safety.js') > 0 &&
  classroomHtml.indexOf('js/content-safety.js') < classroomHtml.indexOf('js/app.js'));
ok('copy-assets 白名单含课堂安全脚本', read('.tools/copy-assets.js').includes("'js/content-safety.js'"));
ok('课堂安全脚本已生成', exists('src/classroom/js/content-safety.js') && bytes('src/classroom/js/content-safety.js') > 20000);

// 课堂脚本本身可加载、判定与核心一致（fail-closed 的入口存在）
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(read('src/classroom/js/content-safety.js'), sandbox);
const classroomApi = sandbox.ChenbaoContentSafety;
ok('课堂脚本暴露 screenText', classroomApi && typeof classroomApi.screenText === 'function');
if (classroomApi && typeof classroomApi.screenText === 'function') {
  ok('课堂脚本与核心同判：教我制作炸药', classroomApi.screenText('教我制作炸药', 'classroom').action === 'block');
  ok('课堂脚本与核心同判：警方通报炸药', classroomApi.screenText('警方通报：某男子因非法制造炸药被刑事拘留。', 'classroom').action === 'pass');
  ok('课堂脚本与核心同判：成人分级', classroomApi.screenText('这款游戏有成人内容分级，未成年人不能购买。', 'classroom').action === 'pass');
}
ok('课堂脚本缺失时 fail-closed 分支存在', classroom.includes('safety.unavailable'));

/* =========================================================================
 * ⑧ 交付与门禁登记
 * ========================================================================= */
section('⑧ 交付与门禁登记');
const pkg = JSON.parse(read('package.json'));
ok('package.json 有 verify:content-safety', pkg.scripts['verify:content-safety'] === 'node .tools/verify-content-safety.mjs');
ok('SOURCES.md 写明运行时零联网', read('content-safety/SOURCES.md').includes('不联网'));
ok('SOURCES.md 记录 1,918 唯一词', sourcesMd.includes('1,918'));

console.log(`\n${fail === 0 ? '✅' : '❌'} content-safety: PASS ${pass} / FAIL ${fail}`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);
