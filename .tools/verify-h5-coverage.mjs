#!/usr/bin/env node
/**
 * verify-h5-coverage.mjs —— 「H5 功能覆盖面」门禁（2026-10-30）
 *
 * 背景（本轮审计实测出来的三条，同源于「通路断在暗处，用户只看到结果不对」）：
 *
 *   ① **跨端同步漏键**：H5 的跨设备同步靠 `cloudSync.SYNC_KEYS` → 应用数据库 user_kv。
 *      全仓 55 个本地存储键里，有 **21 个用户数据键**（社区动态/成就/习惯/连续天数/
 *      屏蔽词/类目偏好/早鸟锁价…）写了本地却**没进 SYNC_KEYS** ⇒ 换设备/重装/清缓存
 *      ⇒ 这份数据**静默消失**（用户视角：功能像坏了，界面不提示任何东西）。
 *      本轮补进 16 个（其中 `mb_locked_price` 是**权益**：早鸟终身锁价，不派生自 orders 表
 *      ⇒ 不会自动恢复 ⇒ 不同步就是换设备丢权益）。
 *
 *   ② **降级诚实性**：`cloud.ts` 的 `REAL_LOCAL_ACTIONS` 列出「回退结果是**真实本地数据**」
 *      的 action —— 它们**不登记降级**，因为页级横幅写的是「当前为本地**演示数据**」，
 *      对真实数据说「演示数据」= 反向谎言。
 *      ⇒ 集合里的每个 action，其降级模块**必须真的读本地存储**；
 *      否则它展示的是编造内容却不被告知 ⇒ 用户被骗。
 *
 *   ③ **横幅不串台**：页级横幅靠 `DemoDataHint` 的 `actions` prop 限定页面。
 *      此前 `actions={[]}`（显式空数组）会被当成「没传」⇒ 显示**全部**降级 ⇒ 本页本该
 *      不显示，却把别的页面的横幅拉过来。
 *
 * 判据取向：锁**事实**（哪些键必须跨端 / 哪些 action 不许宣称演示），
 * 不锁实现位置 —— 但「豁免清单」是显式的：新增本地键时**必须**在
 * 「要跨端」或「设备级豁免」之间二选一，否则这里判红。
 *
 * 用法: node .tools/verify-h5-coverage.mjs
 * 退出码: 0 = 全绿；1 = 有断言失败；2 = harness 自身出错
 */
import fs from 'node:fs';
import path from 'node:path';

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

/* ───────────────────────── A. 跨端同步覆盖 ───────────────────────── */

/** 应当**跨设备**的用户数据键（权威清单）。新增本地用户数据键时必须进这里或下面的豁免表。 */
const CROSS_DEVICE_KEYS = [
  'shoppingList', 'dailyPlanStore', 'browseHistory', 'newsFeedback', 'news-interests',
  'news-interests-custom', 'activity-log', 'learnStore', 'ai-memory', 'user-settings',
  'user-city', 'collectionStore', 'usage-voice', 'feature-usage',
  'aiAssistantLog', 'brand-theme', 'app-lang', 'ui-scale', 'user-avatar', 'ledgerEntries',
  'ledger-categories', 'ledgerBudget', 'watchlist', 'sportRuns', 'sport-goal-km',
  // 2026-10-30 补齐的 16 个
  'learnCommunityStore', 'learnAchievements', 'learnNickname', 'habitStore',
  'readStreakStore', 'mb-brief-streak', 'mb_news_blocklist', 'mb-cat-affinity',
  'mb-prefs', 'mb_personalization', 'ai_chat_usage', 'notify-log', 'mb_tts_voice',
  'mb_renew_remind', 'mb_renew_remind_day', 'mb_locked_price',
  // 2026-10-31：追踪关键词（用户盯的词，跨设备一致）
  'intel-watchlist',
  // 2026-11-29：题库与答题进度接入跨设备同步（G14，豁免的「到期条件」已到）
  'questionBank', 'questionBankProgress'
];

/** **不该**上云的键：合规同意 / 设备级引导 / 实验分流 / 缓存 / 派生值。逐个都有理由。 */
const DEVICE_ONLY_KEYS = {
  'privacy-consent': '合规同意（设备级）',
  'sxm-privacy-consent': '合规同意（设备级）',
  'location-cross-border-consent': '出境定位同意（合规，设备级）',
  'onboarded-v2': '新手引导状态（设备级）',
  // 2026-11-20：外观显示模式（跟随系统/浅色/深色）是设备级偏好 ——
  //   同一账号在手机与桌面可能想要不同明暗；换设备时按本机系统重新解析更合理。
  'theme-mode': '外观显示模式（设备级偏好，跟随本机系统；跨设备同步会覆盖各端环境差异）',
  // 2026-11-22：促销码已用账本仅防本机重复兑换；权益真值在 orders 表（服务端回放），
  // 同步到别的设备反而会与云端权益打架。
  'promo-redeemed': '本机促销码已用账本（权益以服务端订单为准，设备级）',
  'burst-banner-dismissed': '弹窗关闭状态（设备级）',
  'sxm-phone-bind-done': '绑定引导状态（设备级）',
  'sxm-phone-bind-dismissed': '绑定引导状态（设备级）',
  'sxm-remember-login': '记住登录（会话/设备级）',
  'sxm-dial-code': '拨号区号偏好（设备级）',
  // 2026-12-10：原「记账数据来源授权」记录（mb_ledger_sources / utils/ledgerAuth.ts）已删除。
  //   为什么删：那个「授权」不连任何平台（点击后 0 个网络请求），只是把用户手填的一行字存本地
  //   并弹「已授权」；而支付宝/微信支付/银行的账单接口只对商户开放，个人拿不到这种权限
  //   ⇒ 保留它只会让用户误以为自己授权成功了。导入页现在改为如实的「文件从哪导出」说明。
  'llm-conversation-id': '对话会话 id（会话级）',
  'mb-cat-affinity-ab': 'A/B 分流计数器（代码注释已写明不上云）',
  'briefing-archive': '晨报定版存档，近 7 天回看（端上体验；整包体积大，跨端收益低——用户核心数据已由各自的 SYNC 键同步）',
  'mb_ai_audio_trace': '音频链路追踪计数器（不含内容）',
  'mb-sub-auth-at': '授权时间戳（统计用）',
  'subscribeStat': '订阅统计计数器',
  'subscribeDeny': '订阅拒绝计数（统计用）',
  // 2026-12-02：降价提醒模板的授权记账（P-01 · 比价）。
  //   与晨报模板的那一套同性质：统计/拒绝/授权时间戳都是**本机**的交互状态，
  //   跨设备同步没有意义（授权机会由微信侧按次数消耗，不是可搬运的数据）。
  'subscribePriceAlertStat': '降价提醒订阅统计计数器（统计用）',
  'subscribePriceAlertDeny': '降价提醒订阅拒绝计数（统计用）',
  'mb-sub-price-alert-auth-at': '降价提醒授权时间戳（统计用）',
  // 2026-12-02：权限检查的**本机**结果缓存（同一台设备上的判定复用）。
  //   跨设备同步会把 A 设备的权限判定带到 B 设备，等于替用户在新设备上开了权限。
  'mb_perm_': '本机权限判定缓存（设备级；同步等于替用户在新设备开权限）',
  'mb_habit_notices': '习惯提醒节流状态（设备级）',
  'mb_price_notices': '价格提醒节流状态（设备级）',
  'mb_shopping_notified': '已提醒标记（设备级节流）',
  'briefingDailyCache': '当日晨报缓存（可重新拉取）',
  'library-open-history': '打开历史（次要，已有 browseHistory 覆盖）',
  'h5-subscription': '兑换续期本地账本（设备级缓存；不参与权益判定，真值在 orders 表）',
  // 2026-11-04：界面搜索历史与健康数据单独同意（合规数据，绝不上云）
  'library-search-history': '检索历史（设备级缓存，换设备无意义）',
  'health-data-consent': '健康数据单独同意（合规，设备级，不可上云）',
  // 2026-12-03：练习热力图的按天答题次数（questionBankProgress.ts 的 QUESTION_BANK_DAILY_KEY）。
  //   为什么**不**跟着 questionBankProgress 一起上云：
  //   · 合并语义不清晰 —— 「取大」会让两台设备各答 10 题合并成 10，「取和」会在重复同步时翻倍；
  //   · 它是派生可视化，不是用户资产：错题与进度（那两个才是真数据）已经跨设备同步，
  //     换设备丢的只是一张图；
  //   · 不宣称跨设备：热力图副标题写明「本机记录」，用户不会以为换手机还能看到。
  'questionBankDaily': '练习热力图按天计数（派生可视化；合并语义不清晰，不上云，核心数据已由 questionBankProgress 同步）',
    // 2026-11-05：题库本地仓储（PR-2 只落本地层；跨端同步留待单独 PR 接入 SYNC_KEYS）
    // ⏳ **到期条件（不是永久豁免）**：题库接入 cloudSync / SYNC_KEYS 的那一笔 PR 必须**同时删除本条目**
    //    并把它挪进 CROSS_DEVICE_KEYS —— 否则题库会永久跳过「换设备是否失忆」的覆盖检查。
    //    约束写在 AGENTS.md §6.2「豁免必须带到期条件」。
    // ✅ 2026-11-29：到期条件已到 —— questionBank 已接入 SYNC_KEYS，条目已移入 CROSS_DEVICE_KEYS。
    // 2026-11-05：题库答题记录 / 错题本（接入批次 5/6）。与本机题库同源，答题记录先只落本机。
    // ⏳ **到期条件**：题库进度接入 cloudSync / SYNC_KEYS 的那一笔 PR 必须同时删除本条目并挪进
    //    CROSS_DEVICE_KEYS —— 否则错题本会永久跳过「换设备是否失忆」的检查。
    // ✅ 2026-11-29：到期条件已到 —— questionBankProgress 已接入 SYNC_KEYS，条目已移入 CROSS_DEVICE_KEYS。
  // 2026-11-08：模拟考会话（真题库 → 组卷 → 作答 → 成绩的那条链）。
  //   一次性会话：卷面快照 + 当场作答 + 开始时间戳。**刻意不跨设备同步** —— 换设备续考
  //   没有产品价值（计时起点与已答题都断档），而且会话体量随题量增长。
  //   真正的长期数据不丢：错题与成绩已落在 questionBankProgress（错题本）。
  // ⏳ **到期条件（2026-12-01 重写）**：**不是**「题库接入 cloudSync / SYNC_KEYS 那一笔 PR」
  //    —— 那个条件在 2026-11-29 的 G14 PR 就已触发（questionBank / questionBankProgress 已进
  //    SYNC_KEYS），但它**并不意味着本条目应该同步**：会话是「一次性快照」，同步它只会制造
  //    「题库同步过来了、但错题本与成绩对不上」的半同步状态（那比不同步更糟）。
  //    真正的到期条件 = **产品决定支持跨设备续考**（计时起点与已答题能跨设备恢复）那一笔 PR：
  //    届时必须删除本条目，并确认长期数据（错题 / 成绩，已随 questionBankProgress 同步）口径一致。
  //    已登记进 EXPIRING_DEVICE_ONLY（复核日期 2026-12-31）⇒ 到期由 A3b 判红，逼出显式处置。
  'mock-exam-session': '模拟考会话（一次性，卷面+作答+时间戳，刻意不同步；错题与成绩由 questionBankProgress 承载；到期条件见上方注释）',
  // 2026-12-01：真题站内作答的会话（`src/services/paperExam.ts`）。
  //   形态与 mock-exam-session 同源：**一次性会话**（这套卷的作答 + 开考时间戳），
  //   刻意不跨设备同步 —— 换设备续考时计时起点与已答题都断档，没有产品价值。
  //   真题的结构化数据本身（题目/评分标准）是**构建期常量**（src/data/paperStructures.json），
  //   跟着版本走，不属于用户数据。
  // ⏳ **到期条件**：题库接入 cloudSync / SYNC_KEYS 的那一笔 PR 必须**同时删除本条目**
  //    并把它挪进 CROSS_DEVICE_KEYS —— 否则真题作答会永久跳过「换设备是否失忆」的检查。
  'paper-exam-session:': '真题站内作答会话（一次性，作答+开考时间戳，刻意不同步；到期条件见上方注释）',
  // 2026-12-13：手写卷面（`src/pages/paperWrite/ink.ts`；当日按新 PRD 改成**按页**存）。
  //   按页一 key：`paperInk:<paperId>:<pageNo>`，矢量 [x,y,p,t]（坐标归一化 10000、压力 0-255）。
  //   为什么第一阶段只存本机：
  //   · 口径沿用 2026-12-10 可行性核验的既定决策（「第一阶段只手写内容存本机，跨设备同步另开一笔」）；
  //   · 单页上限 800 KB（一页卷面写满 ≈ 数十 KB，上限是兜底），先验证本地读写不丢；
  //   · 跨设备续写要先定「冲突时以哪一端为准」（同一页两台设备各写一半无法合并），那是另一笔设计。
  // ⏳ **到期条件**：产品决定支持跨设备续写（或错题本要展示他机原稿）的那一笔 PR 必须删除本条目，
  //    并把它挪进 CROSS_DEVICE_KEYS / 或显式续期并写明理由。
  'paperInk:': '手写卷面的笔迹（按页一 key，矢量，单页上限 800 KB；第一阶段只存本机，到期条件见上方注释）',
  // 2026-12-13：手写卷面的自评 / 作答状态（`src/pages/paperWrite/index.tsx` + `services/paperAnswer.ts`）。
  //   一卷一 key：`paperAnswer:<paperId>:<qpHash|~>`，值 = `{ snap, max }`
  //   （服务层快照 + 缺评分标准时用户自填的满分）。
  //   为什么第一阶段只存本机：自评是「自己给自己打分」的私人口径，要先定「冲突以哪端为准」才能同步。
  // ⏳ **到期条件**：产品决定自评/错题回看要跨设备时的那一笔 PR 必须删除本条目，挪进 CROSS_DEVICE_KEYS。
  'paperAnswer:': '手写卷面的自评与作答状态（paperId+qpHash 一卷一 key；第一阶段只存本机，到期条件见上方注释）',
  // 2026-11-06：注销链在本机留痕的两个键（PR #71/#72 引入；A3 要求逐个登记）
  // ⏳ **到期条件（不是永久豁免）**：复核日期 2026-12-31 **或** `LEGAL_CONSENT_VERSION` 自
  //    `v1.10-20261104` 起第一次递增（即签字定稿）—— **二者先到**即到期，由下面 A3b 判红。
  //    到期处置必须显式做，二选一：① 删掉这两条并挪进 CROSS_DEVICE_KEYS；
  //    ② 复核后确认仍属本机语义，则在 EXPIRING_DEVICE_ONLY 里显式续期并写明理由。
  'mb-last-delete-at': '本机专用键，云端同步反而错（注销完成时间只对本机有意义，同步会把「已注销」带到别的设备）',
  'mb-support-tickets': '本机专用键，云端同步反而错（注销工单留档供本机补提/查询，跨设备同步会泄露注销意图）',
  // 2026-11-19：AI 错题讲解结果按场次缓存，与 mock-exam-session 同口径。
  // ⏳ **到期条件（2026-12-01 重写）**：同 mock-exam-session —— 题库接入 cloudSync / SYNC_KEYS
  //    那一笔 PR（G14，2026-11-29）已触发，但它并不意味着讲解缓存应该同步（一次性产物，
  //    同步过去就是失真的旧讲解）。真正的到期条件 = 产品决定支持跨设备续考那一笔 PR。
  //    已登记进 EXPIRING_DEVICE_ONLY（复核日期 2026-12-31）。
  'mock-ai-review:': '模拟考 AI 错题讲解结果（按场次缓存，设备级；到期条件见上方注释）',
  // 2026-11-20：旅行规划（pages/travel）的行前清单勾选状态。
  // 是**本机进度**而不是需要保留的用户数据：勾的是「出发前要做什么」，换设备重勾即可，
  // 同步反而会把一台设备的进度污染到另一台。
  'travel-checklist-v1': '旅行规划的行前清单勾选状态（设备级进度，非用户数据；换设备重勾即可）',
  // 2026-12-10：旅行页「最近用过的起终点」（最多 3 对，只存标准城市名）。
  // 同样是**设备级偏好**：它是快捷入口，不是用户资料；换设备重新选一次即可，
  // 上云反而会让两台设备的「最近」互相覆盖。用户明确要求「本地存储即可」。
  'travel-recent-v1': '旅行页最近用过的起终点（设备级快捷入口，非用户数据；换设备重选即可）',
  // 2026-12-10：收件箱「待整理」计数镜像（utils/inboxEntry.ts 的 INBOX_PENDING_KEY）。
  //   它是**派生徽标**：值是收件箱页 drafts 的条数镜像，drafts 本身是会话级 state（刷新即归零）。
  //   H5 写 sessionStorage（同寿命），小程序无会话级 API 才退回持久存储 ⇒ 跨设备同步没有意义
  //   （否则会出现「数字在、草稿没了」的假未读，正是该模块头注释明令禁止的现象）。
  'inbox-pending': '收件箱「待整理」计数镜像（派生徽标，与会话级 drafts 同寿命；跨设备同步会产生假未读）',
  // 2026-12-10：词汇闯关的 SM-2 间隔重复状态（utils/wordDrillStore.ts 的 SM2_STORAGE_KEY）。
  //   ⏳ **到期条件（不是永久豁免）**：词闯接入 cloudSync / SYNC_KEYS 的那一笔 PR 必须**同时删除
  //      本条目**并把它挪进 CROSS_DEVICE_KEYS；在那之前它在 EXPIRING_DEVICE_ONLY 里逐次复核。
  //   现状：sm2.ts 头注释已登记「已知双轨」（老翻卡页走 learnSrs、闯关页走这里），
  //   本轮只做闯关闭环，未接云同步 —— 如实登记为债务，不宣称跨设备。
  'learn-sm2-v1': '词汇闯关 SM-2 状态（尚未接入云同步；到期条件见上方注释，接入那一笔 PR 必须删除本条目）',
  // 2026-12-10：学科学习「一轮练习」的回看快照（utils/studySession.ts）。
  //   题目、作答与对错是**一次性快照**；长期错题 / 正确率已由 questionBankProgress 承担。
  //   跨设备续看会造成「题库同步了、这一轮题目却对不上」的半同步状态，故设备级。
  //   ⏳ 到期条件：产品决定支持「跨设备续看一轮练习」时，必须移入 SYNC_KEYS 并删除本条目。
  'studySessions': '学科一轮练习的回看快照（一次性；错题与进度已由 questionBankProgress 同步，跨设备续看会半同步）',
  // 2026-12-10：词汇闯关的词书 / 单元界面偏好（pages/wordDrill/index.tsx 的 VIEW_PREF_KEY）。
  //   补登记原因：本项是 f67f582 词闯页面带进来的历史缺口 —— 07f945d 已包含该键，
  //   旧豁免表漏了它，与本次账单导入无关，也不是本笔新增的键。
  //   只记「上次翻到哪本书、哪个单元」，换设备重新选一次即可；上云没有产品价值。
  //   它只是**浏览位置**，不是学习进度（进度在 learn-sm2-v1 / 词书进度里）⇒ 设备级即可，
  //   换设备重新选一次即可；跨设备同步反而会让另一台设备被带到你不认识的那一页。
  'learn-drill-view-v1': '词闯页「上次看到哪本书/哪个单元」的浏览位置（设备级 UI 偏好，不是学习进度）',
  // 2026-12-08：真题离线缓存的**清单索引**（src/services/paperCache.ts）。
  // 它记的是「这台设备缓存过哪些卷子、缓存了多少字节、什么时候缓存的」——
  // 是**设备上的缓存元数据**，不是用户数据：
  //   · 内容本体在 IndexedDB / 小程序沙盒里，本来就是设备级的；
  //   · 换设备时清单同步过去会指向另一台设备上不存在的缓存条目（更糟：会显示「已缓存」但点开是空的）。
  // 所以登记为设备级豁免，不进 SYNC_KEYS。
  'paper-cache-index-v1': '真题离线缓存的清单索引（设备级缓存元数据；换设备会指向不存在的缓存条目，故不同步）',
  // 2026-12-13：晨报天气卡第二层的展开/收起记忆（src/utils/weatherFold.ts）。
  //   **纯 UI 折叠状态**（'1'/'0'），不是用户数据：H5 存 sessionStorage（与本页草稿同寿命），
  //   小程序无会话级 API 才退回持久存储。换设备重新点一次即可；同步反而会拿
  //   一台设备的临时意图去改另一台设备的首屏高度。
  'weather-detail-open': '晨报天气卡展开/收起记忆（会话级 UI 折叠状态，非用户数据；换设备重选即可）'
};

/**
 * 带**到期条件**的豁免登记（与 DEVICE_ONLY_KEYS 同名条目配套）。
 * 到期表达式 = `今天 ≥ reviewBy` **或** `LEGAL_CONSENT_VERSION ≠ consentBaseline`，二者先到为准。
 * A3b 负责判：到期仍在豁免表里 ⇒ FAIL（不允许「豁免一旦登记就永久静默」）。
 */
const EXPIRING_DEVICE_ONLY = {
  // 2026-12-10 显式续期（表头允许的第 ② 条路径：复核后确认仍属本机语义）：
  //   原到期条件「复核日期 2026-12-31 **或** LEGAL_CONSENT_VERSION 自 v1.10-20261104 起第一次递增」
  //   中的**后者已经触发**（v1.10-20261104 → v1.13-20261209，12-09 的法务定稿提交）。
  //   复核结论：这四条依然**不能**上云 ——
  //     · mb-last-delete-at / mb-support-tickets：注销留痕，同步会把「已注销」与注销意图带到别的设备；
  //     · mock-exam-session / mock-ai-review:：一次性会话与按场次缓存，同步只会制造半同步的旧卷面/旧讲解。
  //
  //   ★ 续期机制（2026-12-10 补，A3b/A3b2/A3b3 三条断言共同守）：
  //     `consentBaseline` **仍然钉在 v1.10-20261104 不许改**（A3b2：改基线 = 悄悄延期）。
  //     续期只写在 `renewedConsent` + `renewedAt` + `renewReason` 三个字段里：
  //       · A3b 用 rename 后的有效期判到期（renewedConsent 优先），所以续过期才不红；
  //       · A3b3 要求 renewedConsent **必须等于当前同意版本** ⇒ 同意版本下一次递增（v1.14）
  //         会让它立刻重新变红，逼出下一次显式复核 —— 续期不能被用来「一次续到永远」。
  'mb-last-delete-at': {
    reviewBy: '2026-12-31',
    consentBaseline: 'v1.10-20261104',
    renewedConsent: 'v1.13-20261209',
    renewedAt: '2026-12-10',
    renewReason: '注销完成时间只对本机有意义；同步会把「已注销」带到别的设备'
  },
  'mb-support-tickets': {
    reviewBy: '2026-12-31',
    consentBaseline: 'v1.10-20261104',
    renewedConsent: 'v1.13-20261209',
    renewedAt: '2026-12-10',
    renewReason: '注销工单留档供本机补提/查询；跨设备同步会泄露注销意图'
  },
  // 2026-12-01：两个一次性会话容器的到期条件**重写**并纳入本表（此前只活在注释里，没有机器判红）。
  //   原文本写的是「题库接入 SYNC_KEYS 那一笔 PR 必须删掉本条目并挪进 CROSS_DEVICE_KEYS」——
  //   那个条件在 2026-11-29 的 G14 PR 就已触发，但它与条目自己的理由「刻意不同步」互相矛盾：
  //   真按它执行就会强制同步一次性会话，制造「题库同步过来了、但错题本与成绩对不上」的半同步状态。
  //   真实到期条件 = **产品决定支持跨设备续考**那一笔 PR；在此之前一律设备级。
  'mock-exam-session': {
    reviewBy: '2026-12-31',
    consentBaseline: 'v1.10-20261104',
    renewedConsent: 'v1.13-20261209',
    renewedAt: '2026-12-10',
    renewReason: '一次性会话（卷面+作答+时间戳）；换设备续考没有产品价值，同步只会造成半同步'
  },
  'mock-ai-review:': {
    reviewBy: '2026-12-31',
    consentBaseline: 'v1.10-20261104',
    renewedConsent: 'v1.13-20261209',
    renewedAt: '2026-12-10',
    renewReason: '按场次缓存的 AI 错题讲解（一次性产物）；同步过去就是失真的旧讲解'
  },
  // 2026-12-10 新增债务登记：词闯 SM-2 状态尚未接云同步（见 DEVICE_ONLY_KEYS 同名条目的到期条件）。
  //   接进 SYNC_KEYS 的那一笔 PR 必须删除本条目与上表条目。
  'learn-sm2-v1': {
    reviewBy: '2026-12-31',
    consentBaseline: 'v1.10-20261104',
    renewedConsent: 'v1.13-20261209',
    renewedAt: '2026-12-10',
    renewReason: '词闯首个版本只做本机闭环（sm2.ts 头注释的「已知双轨」）；接入云同步的那笔 PR 必须删条目'
  },
  // 2026-12-13：手写笔迹（纸面作答原型）。到期条件 = 产品决定跨设备续写 / 他机原稿展示。
  //   复核日期给到 2027-03-31：原型阶段先保证「本地写入不丢」有机器判红，半年后无论
  //   是否并进答题页，都必须显式回答「这堆笔迹到底上不上云」。
  'paperInk:': { reviewBy: '2027-03-31', consentBaseline: 'v1.10-20261104' }
};

const syncSrc = read('src/services/cloudSync.ts');
const syncBlock = syncSrc.slice(
  syncSrc.indexOf('const SYNC_KEYS = ['),
  syncSrc.indexOf('] as const;') + 1
);
const syncKeys = [...syncBlock.matchAll(/^\s*'([^']+)'/gm)].map((m) => m[1]);
const syncSet = new Set(syncKeys);

// A1 权威清单里的键必须真的在 SYNC_KEYS 里
// 2026-12-02：记账账本改成**按月分片**（ledgerEntries#2026-12）⇒ 它不再是 SYNC_KEYS
//   里的固定字面量，而是**键族**成员（utils/syncKeyFamily.ts）。
//   判据相应放宽为「在 SYNC_KEYS 里，或属于某个已登记的键族」——
//   族前缀从源码里解析，避免这里再写一份前缀导致漂移。
{
  const familySrc = read('src/utils/syncKeyFamily.ts');
  const familyBlock = familySrc.slice(
    familySrc.indexOf('export const SYNC_KEY_FAMILIES'),
    familySrc.indexOf('];', familySrc.indexOf('export const SYNC_KEY_FAMILIES')) + 2
  );
  const families = [...familyBlock.matchAll(/prefix:\s*'([^']+)',\s*base:\s*'([^']+)'/g)]
    .map((m) => ({ prefix: m[1], base: m[2] }));
  // 「在同步范围内」= ① SYNC_KEYS 的精确键；② 键族成员（前缀命中）；
  //   ③ 某个键族的**基键**（记账账本的老单键 'ledgerEntries'：它的数据现在住在分片里）。
  const inSyncScope = (k) =>
    syncSet.has(k) ||
    families.some((f) => k.startsWith(f.prefix) || f.base === k);
  const missing = CROSS_DEVICE_KEYS.filter((k) => !inSyncScope(k));
  assert(
    `A1 ${CROSS_DEVICE_KEYS.length} 个「应跨设备」的用户数据键全部在同步范围内（否则换设备失忆）`,
    missing.length === 0,
    missing.join(', ')
  );
}

// A2 清单里的键必须**在源码里确有本地写入点**（防止清单里写了一个不存在的键 —— 那等于假覆盖）
{
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(ROOT, 'src'));
  const blob = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const ghost = CROSS_DEVICE_KEYS.filter((k) => !blob.includes(k));
  assert(
    'A2 清单里每个键在源码里确有出现（防止列了不存在的键 = 假覆盖）',
    ghost.length === 0,
    ghost.join(', ')
  );
}

// A3 全仓本地键 - SYNC_KEYS 必须**全部**在豁免表里（新增用户数据键忘了登记 ⇒ 这里红）
{
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
    }
  };
  walk(path.join(ROOT, 'src'));
  const localKeys = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const consts = new Map();
    for (const m of src.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=\s*'([^']{1,60})'/g)) consts.set(m[1], m[2]);
    for (const m of src.matchAll(/setStorageSync\(\s*[`']([^`']{1,60})[`']/g)) localKeys.add(m[1]);
    for (const m of src.matchAll(/setStorageSync\(\s*([A-Za-z_$][\w$]*)/g)) {
      const v = consts.get(m[1]);
      if (v) localKeys.add(v);
    }
    // ⚠️ 2026-12-02：键也可能经**函数返回值**中转再进 setStorageSync
    //   （例：utils/subscribe.ts 的 authAtKeyOf(scope) → 'mb-sub-auth-at'）。
    //   改前只认「直接字面量」与「常量变量」两种形态 ⇒ 这类键在扫描里凭空消失，
    //   A4 判它们「已不存在」⇒ 门禁误报。
    //   修法：从 setStorageSync 的**实参**出发，沿调用链反向收集常量 ——
    //   只有真正流到 storage 的键才算（不做「全模块常量一律纳入」：
    //   那会把 URL / prompt 文案等无关字符串也当成键，A3 误报成百个未登记键）。
    const bodies = new Map();
    for (const m of src.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^={]+)?\{([\s\S]{0,800}?)\n\}/g)) {
      bodies.set(m[1], m[2]);
    }
    const collectFrom = (expr, depth) => {
      if (depth > 3) return;
      for (const m of expr.matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
        const body = bodies.get(m[1]);
        if (!body) continue;
        for (const name of body.match(/[A-Za-z_$][\w$]*/g) || []) {
          const v = consts.get(name);
          if (v) localKeys.add(v);
        }
        collectFrom(body, depth + 1);
      }
    };
    for (const m of src.matchAll(/setStorageSync\(([^)]{0,120})\)/g)) collectFrom(m[1], 0);
  }
  const unlisted = [...localKeys].filter((k) => !syncSet.has(k) && !(k in DEVICE_ONLY_KEYS));
  assert(
    `A3 全仓 ${localKeys.size} 个本地键：不在 SYNC_KEYS 的必须逐个登记豁免理由（漏登记 = 用户数据悄悄失忆）`,
    unlisted.length === 0,
    unlisted.join(', ')
  );
  const stale = Object.keys(DEVICE_ONLY_KEYS).filter((k) => !localKeys.has(k));
  assert(
    'A4 豁免表里没有已不存在的键（豁免表本身要跟着代码走）',
    stale.length === 0,
    stale.join(', ')
  );
}

// A3b 带到期条件的豁免不得「登记即永久静默」：复核日期到 **或** 同意版本变值（先到为准）⇒ 这里红
{
  const consentSrc = read('src/data/legal-consent.ts');
  const currentConsent = (/export const LEGAL_CONSENT_VERSION = '([^']+)'/.exec(consentSrc) || [])[1] || '';
  // 按 Asia/Shanghai 判日期：否则 UTC 在到期当天 00:00–08:00 仍算前一天 ⇒ 当天早上会静默 PASS
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const unregistered = Object.keys(EXPIRING_DEVICE_ONLY).filter((k) => !(k in DEVICE_ONLY_KEYS));
  const expired = [];
  const reviews = [...new Set(Object.values(EXPIRING_DEVICE_ONLY).map((r) => r.reviewBy))].join(' / ');
  const baselines = [...new Set(Object.values(EXPIRING_DEVICE_ONLY).map((r) => r.consentBaseline))].join(' / ');
  for (const [key, rule] of Object.entries(EXPIRING_DEVICE_ONLY)) {
    const dateHit = today >= rule.reviewBy;
    // 显式续期（renewedConsent）优先于 consentBaseline；续期只对**当次**同意版本有效（A3b3 守）
    const effectiveConsent = rule.renewedConsent || rule.consentBaseline;
    const consentHit = currentConsent !== '' && currentConsent !== effectiveConsent;
    if (dateHit || consentHit) {
      expired.push(
        `${key}（${[
          dateHit ? `今天 ${today} ≥ 复核日期 ${rule.reviewBy}` : '',
          consentHit ? `LEGAL_CONSENT_VERSION ${effectiveConsent} → ${currentConsent}` : ''
        ].filter(Boolean).join('；')}）`
      );
    }
  }
  const detail = [
    currentConsent ? '' : 'LEGAL_CONSENT_VERSION 解析失败 ⇒ 到期条件无法判定（不许放行）',
    unregistered.length ? `未在 DEVICE_ONLY_KEYS 登记：${unregistered.join(', ')}` : '',
    expired.length
      ? `已到期，必须删豁免并挪进 CROSS_DEVICE_KEYS（或显式续期并写明理由）：${expired.join('；')}`
      : ''
  ].filter(Boolean).join(' | ');
  assert(
    `A3b ${Object.keys(EXPIRING_DEVICE_ONLY).length} 条到期型豁免均未到期且已登记（复核 ${reviews} / 同意版本 ${baselines} 变值，二者先到；当前 ${currentConsent || '解析失败'}）`,
    currentConsent !== '' && unregistered.length === 0 && expired.length === 0,
    detail
  );
}

// A3b2 同意版本基线必须钉在拆分引入时的初值：改这个值 = 悄悄把到期条件往后挪 ⇒ 这里红
{
  const PINNED_CONSENT_BASELINE = 'v1.10-20261104';
  const drifted = Object.entries(EXPIRING_DEVICE_ONLY).filter(
    ([, rule]) => rule.consentBaseline !== PINNED_CONSENT_BASELINE
  );
  assert(
    `A3b2 ${Object.keys(EXPIRING_DEVICE_ONLY).length} 条到期型豁免的 consentBaseline 均钉在 ${PINNED_CONSENT_BASELINE}（改基线 = 悄悄延期）`,
    drifted.length === 0,
    drifted.map(([k, r]) => `${k}=${r.consentBaseline ?? '(缺字段)'}`).join(', ')
  );
}

// A3b3 显式续期必须「三件套齐全 + 只对当次同意版本有效」：续期不能被用来一次续到永远
{
  const consentSrc = read('src/data/legal-consent.ts');
  const currentConsent = (/export const LEGAL_CONSENT_VERSION = '([^']+)'/.exec(consentSrc) || [])[1] || '';
  const renewed = Object.entries(EXPIRING_DEVICE_ONLY).filter(([, r]) => r.renewedConsent !== undefined);
  const incomplete = renewed.filter(
    ([, r]) =>
      !r.renewedAt || !r.renewReason || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.renewedAt)) || String(r.renewReason).trim().length < 8
  );
  // 续期只能写当前同意版本：写未来版本 = 预支下一次复核（等于永久豁免）
  const future = renewed.filter(([, r]) => currentConsent !== '' && r.renewedConsent !== currentConsent);
  assert(
    `A3b3 ${renewed.length} 条显式续期都写明「续到哪个同意版本 + 复核日期 + 理由」，且只对当前版本 ${currentConsent || '解析失败'} 有效`,
    incomplete.length === 0 && future.length === 0,
    [
      incomplete.length ? `三件套缺失：${incomplete.map(([k]) => k).join(', ')}` : '',
      future.length ? `续期版本不等于当前同意版本：${future.map(([k, r]) => `${k}=${r.renewedConsent}`).join(', ')}` : ''
    ].filter(Boolean).join(' | ')
  );
}

// A5 设备级键不得混进 SYNC_KEYS（合规数据不该上云 —— 隐私红线）
{
  const leaked = Object.keys(DEVICE_ONLY_KEYS).filter((k) => syncSet.has(k));
  assert('A5 设备级/合规键没有混进 SYNC_KEYS（不该上云的数据不上云）', leaked.length === 0, leaked.join(', '));
}

// A6 每个同步键都要有 REMOVE_PLACEHOLDER（漏了 ⇒ 删除动作同步不出去，云端留着旧数据）
{
  const phBlock = syncSrc.slice(
    syncSrc.indexOf('const REMOVE_PLACEHOLDER'),
    syncSrc.indexOf('};', syncSrc.indexOf('const REMOVE_PLACEHOLDER')) + 2
  );
  // ⚠️ 必须**剥注释**再判：变异把占位值整行注释掉时，注释里仍留着键名
  //   （`// 'mb_locked_price': {},`）⇒ 不剥就照样判绿 ⇒ 这条变异实测 NOT-CAUGHT。
  const phCode = phBlock
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const noPh = syncKeys.filter((k) => !phCode.includes(`'${k}'`) && !phCode.includes(`${k}:`));
  assert('A6 每个 SYNC_KEY 都有 REMOVE_PLACEHOLDER（删除动作也要能同步出去）', noPh.length === 0, noPh.join(', '));
}

/* ───────────────────── B. 降级诚实性（真实数据不许被说成演示数据） ───────────────────── */

const cloudSrc = read('src/services/cloud.ts');
const realLocalMatch = cloudSrc.match(/REAL_LOCAL_ACTIONS\s*=\s*new Set\(\[([^\]]*)\]/);
const realLocalActions = realLocalMatch ? [...realLocalMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];

// B1 集合里的每个 action，其降级模块必须**读本地存储**（真数据 ⇒ 不登记降级 ⇒ 不谎称演示）
{
  const readsStorage = (name) => {
    const p = path.join(ROOT, 'src/data', `${name}.ts`);
    if (!fs.existsSync(p)) return false;
    const src = fs.readFileSync(p, 'utf8');
    // ⚠️ 必须匹配**调用**而不是标识符：只写 `listCollections` 会连
    //    `import { listCollections } from './collectionStore'` 这行 import 一起命中
    //    ⇒ 有人把降级模块改成硬编码返回时，判据照样绿（实测踩过）。
    return /(listCollections|readPlan|readStore|getStorageSync|readH5Subscription)\s*\(/.test(src);
  };
  const notReal = realLocalActions.filter((n) => !readsStorage(n));
  assert(
    `B1 REAL_LOCAL_ACTIONS（${realLocalActions.length} 个）里的降级模块都真的读本地存储（否则是编造数据，不该被免报）`,
    realLocalActions.length > 0 && notReal.length === 0,
    notReal.join(', ')
  );
}

// B2 markDegraded 必须对 REAL_LOCAL_ACTIONS 短路（不登记降级）
{
  const fn = cloudSrc.slice(cloudSrc.indexOf('export function markDegraded'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert(
    'B2 markDegraded 对 REAL_LOCAL_ACTIONS 短路（真实本地数据不登记降级）',
    /REAL_LOCAL_ACTIONS\.has\(name\)/.test(body) && /return/.test(body)
  );
}

/* ───────────────────── C. 页级横幅：只显示本页的、且区分「没传」与「空数组」 ───────────────────── */

{
  const hintSrc = read('src/components/DemoDataHint/index.tsx');
  // ⚠️ 必须**剥注释**再判：本组件的注释里就写着旧写法 `scope && scope.length`
  //   （那是在解释「以前怎么错的」）⇒ 不剥会被注释自己点亮 ⇒ 假红。
  const hintCode = hintSrc
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert(
    "C1 DemoDataHint 区分「没传 actions」与「传了空数组」（空数组 = 本页不显示，不是显示全部）",
    /scope === undefined/.test(hintCode) && !/scope && scope\.length/.test(hintCode)
  );
  // C2 页面声明的 actions 里不得含 REAL_LOCAL_ACTIONS 的 action（那些永不降级 = 死配置）
  const pagesDir = path.join(ROOT, 'src/pages');
  const offenders = [];
  const pages = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/index\.tsx$/.test(e.name)) pages.push(p);
    }
  };
  walk(pagesDir);
  for (const p of pages) {
    const src = fs.readFileSync(p, 'utf8');
    for (const m of src.matchAll(/<DemoDataHint\s+actions=\{\[([^\]]*)\]\}/g)) {
      const acts = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
      const bad = acts.filter((a) => realLocalActions.includes(a));
      if (bad.length) offenders.push(`${path.relative(ROOT, p).split(path.sep).join('/')}: ${bad.join(',')}`);
    }
  }
  assert(
    'C2 页级横幅的 actions 里不含「永不降级」的 action（真实本地数据的 action 永不登记降级）',
    offenders.length === 0,
    offenders.join(' | ')
  );
  // C3 用了横幅的页面必须显式声明 actions（不声明 = 显示全部 = 别的页面的降级会串进来）
  const undeclared = [];
  for (const p of pages) {
    const src = fs.readFileSync(p, 'utf8');
    if (src.includes('<DemoDataHint') && !/<DemoDataHint\s+actions=/.test(src)) {
      undeclared.push(path.relative(ROOT, p).split(path.sep).join('/'));
    }
  }
  assert('C3 用了横幅的页面都显式声明了 actions（不声明会显示全部降级 ⇒ 串台）', undeclared.length === 0, undeclared.join(', '));
}

/* ─────────────── D. 手机详情底栏不得被底部 TabBar 压住（2026-11-04，P1） ─────────────── */
{
  // 现象（实测 390×844）：文章视图 CTA bottom=815、底部 TabBar top=794 ⇒ 压住 21px。
  // 修复口径：<600px 打开详情（body.has-detail-rail）时收起底部 TabBar。
  // 判据锁**规则存在**，不锁具体像素；变异「注释掉 display:none」必须判红。
  const appScss = read('src/app.scss')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert(
    'D1 <600px 详情打开时收起底部 TabBar（否则 50px 高的 TabBar 会压住文章底栏 CTA）',
    /@media\s*\(max-width:\s*599px\)\s*\{\s*body\.has-detail-rail\s+\.taro-tabbar__tabbar\s*\{\s*display:\s*none\s*!important\s*;\s*\}\s*\}/.test(
      appScss
    )
  );
}

/* ───────────────────────── 输出 ───────────────────────── */
for (const r of rows) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok || !r.detail ? '' : '  → ' + r.detail}`);
}
console.log(`\nPASS ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
