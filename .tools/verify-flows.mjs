#!/usr/bin/env node
/**
 * verify-flows.mjs —— 六条关键闭环的浏览器级 e2e（真实点击/填写 → 读回 storage 或页面文本）
 *
 * 为什么需要它：交互审计每次都要**现场写脚本、现场判读**六条主链路（日程/记账/购物/题库/
 * 模考/偏好）。同一套点击步骤写第六遍时，前五遍的坑（Taro 受控输入、showModal 是自绘弹层、
 * 开屏不自动关、storage 带 {data:} 包装）必然重犯。这里把它固化成一条命令。
 *
 * 复用而不是另起一套：
 *   · 测试登录态 `.tools/cdp-probe-session.js`（审计任务用过的同一份桩）
 *   · 浏览器/静态服务/截图在 `.tools/lib/e2e-harness.mjs`
 *   · 判分、storage 结构全部走产品自己的实现（脚本不改 src，只从 localStorage 读事实）
 *
 * 用法：
 *   node .tools/verify-flows.mjs                  # 六条全跑，产物写 .tmp/verify-flows/
 *   node .tools/verify-flows.mjs --flow=ledger    # 只跑一条（schedule/ledger/shopping/qb/mock/prefs）
 *   node .tools/verify-flows.mjs --out=<dir>      # 换产物目录
 *   npm run verify:flows
 *
 * 退出码：0 无失败（含 skip）/ 1 有失败 / 2 harness 出错
 *
 * 失败取证：每条失败的闭环都在 <out>/failures/ 下留「截图 + DOM 片段 + 页面文本」。
 * skip：本地桩下走不通的条目（例如依赖外网地名服务且本机不可达）如实标 skip 并写原因，
 *       **不写成通过**。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  openSession,
  dismissOverlays,
  gotoRoute,
  gotoShell,
  waitMounted,
  waitFor,
  clickText,
  typeInto,
  readStore,
  pageText,
  hasText,
  captureFailure,
  sleep,
  ROOT
} from './lib/e2e-harness.mjs';

const argv = process.argv.slice(2);
const arg = (k) => {
  const hit = argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.slice(k.length + 3) : null;
};
const DIST = path.resolve(arg('dist') || path.join(ROOT, 'dist'));
const OUT = path.resolve(arg('out') || path.join(ROOT, '.tmp', 'verify-flows'));
const ONLY = (arg('flow') || '').split(',').map((s) => s.trim()).filter(Boolean);
const VIEWPORT = { w: 390, h: 844 };

class AssertError extends Error {}
class SkipError extends Error {}
const assert = (cond, msg) => {
  if (!cond) throw new AssertError(msg);
};

/* ------------------------------------------------------------------ *
 * 页面侧工具（都建立在 harness 的 eval 之上）
 * ------------------------------------------------------------------ */

const store = {
  async set(cdp, key, value) {
    await cdp.eval(
      `(()=>{localStorage.setItem(${JSON.stringify(key)}, JSON.stringify({data:${JSON.stringify(value)}}));return 1})()`
    );
  },
  async remove(cdp, keys) {
    await cdp.eval(
      `(()=>{${keys.map((k) => `localStorage.removeItem(${JSON.stringify(k)});`).join('')}return 1})()`
    );
  }
};

/** 点 Taro 自绘 modal 的确认键（class 是 taro-model__confirm，库里的拼写就是 model 不是 modal） */
async function confirmTaroModal(cdp, timeout = 4000) {
  const ok = await waitFor(
    cdp,
    `(()=>!!document.querySelector('.taro-model__btn.taro-model__confirm,.taro-modal__foot .taro-model__confirm'))()`,
    { timeout }
  );
  if (!ok) return false;
  await cdp.eval(
    `(()=>{const b=document.querySelector('.taro-model__btn.taro-model__confirm,.taro-modal__foot .taro-model__confirm');if(!b)return 0;b.click();return 1})()`
  );
  await sleep(600);
  return true;
}

/** 读当前页面上的题干/选项（题库与模考共用 Taro 结构） */
async function readQuestion(cdp) {
  return cdp.evalJson(`(()=>{
    const t=el=>(el.innerText||el.textContent||'').replace(/\\s+/g,' ').trim();
    // 选项：class 含 option 且非 active 的最小块
    const opts=[...document.querySelectorAll('[class*="option"]')]
      .filter(el=>{
        const r=el.getBoundingClientRect();
        const cs=getComputedStyle(el);
        return r.width>0&&r.height>0&&cs.display!=='none'&&cs.visibility!=='hidden';
      })
      .map(el=>({text:t(el),cls:String(el.className||'')}))
      .filter(o=>o.text&&o.text.length<=200);
    // 题干：class 含 stem/questionStem 的最大文本块
    const stemEl=[...document.querySelectorAll('[class*="questionStem"],[class*="stem"]')]
      .filter(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0;})[0];
    return JSON.stringify({
      stem: stemEl?t(stemEl):'',
      options: opts.slice(0,10),
      body: (document.body.innerText||'').replace(/\\n{2,}/g,'\\n').slice(0,1200)
    });
  })()`);
}

/* ------------------------------------------------------------------ *
 * 六条闭环
 * ------------------------------------------------------------------ */

/** F1 日程：新增待办 → 勾选 → 刷新仍在
 *  ⚠️ 起点是**一条收藏**（fixture）：HEAD(263abe8) 上产品没有「手工新增待办」入口，
 *  唯一可见的用户路径是「晨报 → 收藏精选 → 转为待办」。这里用一条预置收藏把入口喂出来，
 *  从「转为待办」开始的每一次点击都是真实 UI 操作；fixture 在结果里显式登记。 */
async function flowSchedule(h) {
  const { cdp } = h;
  const FIXTURE = {
    collectionStore: [
      {
        id: 'e2e-col-1',
        title: 'E2E 演练：把报表发给财务',
        summary: '周五前发出上月对账单',
        tags: [],
        sourceType: 'article',
        createTime: new Date().toISOString()
      }
    ]
  };
  await h.reset(['dailyPlanStore', 'collectionStore', 'briefingDailyCache']);
  await store.set(cdp, 'collectionStore', FIXTURE.collectionStore);

  await h.open('briefing');
  const hasEntry = await waitFor(cdp, `(()=>document.body.innerText.includes('转为待办'))()`, { timeout: 12000 });
  assert(hasEntry, '晨报页没出现「转为待办」入口（收藏 fixture 未渲染成收藏精选）');
  const click1 = await clickText(cdp, '转为待办');
  assert(click1.ok, `点击「转为待办」失败：${click1.reason}`);
  await sleep(1200);

  let plan = await readStore(cdp, 'dailyPlanStore');
  let todo = (plan?.todos || []).find((t) => String(t.title || '').includes('E2E 演练'));
  assert(!!todo, `待办没有落库：dailyPlanStore.todos=${JSON.stringify(plan?.todos || [])}`);
  h.note(`待办已落库：id=${todo.id} source=${todo.source || '-'}`);

  await h.open('calendar');
  await waitFor(cdp, `(()=>document.body.innerText.includes('E2E 演练'))()`, { timeout: 12000 });
  const click2 = await clickText(cdp, 'E2E 演练');
  assert(click2.ok, `点击待办行失败：${click2.reason}`);
  await sleep(1200);

  plan = await readStore(cdp, 'dailyPlanStore');
  todo = (plan?.todos || []).find((t) => String(t.title || '').includes('E2E 演练'));
  assert(todo?.status === 'done', `勾选后 status 不是 done（实际 ${todo?.status}）`);
  const checkShown = await cdp.eval(
    `(()=>{const rows=[...document.querySelectorAll('[class*="todoRow"]')];const row=rows.find(r=>(r.innerText||'').includes('E2E 演练'));return !!(row&&row.querySelector('[class*="todoChecked"]'))})()`
  );
  assert(checkShown === true, '勾选后页面上没有出现已勾选样式');

  await h.open('calendar');
  await waitFor(cdp, `(()=>document.body.innerText.includes('E2E 演练'))()`, { timeout: 12000 });
  plan = await readStore(cdp, 'dailyPlanStore');
  todo = (plan?.todos || []).find((t) => String(t.title || '').includes('E2E 演练'));
  assert(todo?.status === 'done', `刷新后状态丢失（实际 ${todo?.status}）`);
  const stillChecked = await cdp.eval(
    `(()=>{const rows=[...document.querySelectorAll('[class*="todoRow"]')];const row=rows.find(r=>(r.innerText||'').includes('E2E 演练'));return !!(row&&row.querySelector('[class*="todoChecked"]'))})()`
  );
  assert(stillChecked === true, '刷新后页面上的勾选样式消失了');
  return { fixture: FIXTURE };
}

/** 账目数组里混着墓碑（{id, deletedAt}）；界面与统计只认活条目，断言也必须同口径 */
const liveEntries = (list) => (Array.isArray(list) ? list.filter((e) => !e || typeof e.deletedAt !== 'number') : []);

/** F2 记账：记一笔 → 改金额 → 月汇总更新 → 删除 → 刷新不复活 */
async function flowLedger(h) {
  const { cdp } = h;
  await h.reset(['ledgerEntries', 'ledger-categories', 'ledgerBudget']);
  await h.open('ledger');

  const cats = await readStore(cdp, 'ledger-categories');
  assert(Array.isArray(cats) && cats.length > 0, '分类没有初始化（ledger-categories 为空）');
  const cat = cats.find((c) => c.kind !== 'income') || cats[0];

  const typed = await typeInto(cdp, { placeholder: '金额', value: '12.5' });
  assert(typed?.ok, `金额输入失败：${JSON.stringify(typed)}`);
  const pick = await clickText(cdp, '选分类');
  assert(pick.ok, `点开分类选择器失败：${pick.reason}`);
  await sleep(500);
  const pickCat = await clickText(cdp, cat.name);
  assert(pickCat.ok, `选中分类「${cat.name}」失败：${pickCat.reason}`);
  await sleep(400);
  const save = await clickText(cdp, '记账', { exact: true });
  assert(save.ok, `点「记账」失败：${save.reason}`);
  await sleep(1200);

  let entries = await readStore(cdp, 'ledgerEntries');
  assert(liveEntries(entries).length === 1, `记账后活条目数应为 1，实际 ${liveEntries(entries).length}`);
  assert(Math.abs(liveEntries(entries)[0].amount - 12.5) < 1e-6, `金额应为 12.5，实际 ${liveEntries(entries)[0].amount}`);
  let text = await pageText(cdp);
  assert(/本月支出/.test(text) && /12\.50/.test(text), `月汇总未显示 ¥12.50：${text.slice(0, 300)}`);

  // 改金额：点行 → 金额框改成 20 → 保存
  const rowClick = await clickText(cdp, cat.name);
  assert(rowClick.ok, `点击账目行进入编辑失败：${rowClick.reason}`);
  await sleep(500);
  const retype = await typeInto(cdp, { placeholder: '金额', value: '20' });
  assert(retype?.ok, '编辑态金额输入失败');
  const saveEdit = await clickText(cdp, '保存', { exact: false });
  assert(saveEdit.ok, `点保存修改失败：${saveEdit.reason}`);
  await sleep(1200);
  entries = await readStore(cdp, 'ledgerEntries');
  assert(liveEntries(entries).length === 1 && Math.abs(liveEntries(entries)[0].amount - 20) < 1e-6, `改金额后应为 20，实际 ${liveEntries(entries)[0]?.amount}`);
  text = await pageText(cdp);
  assert(/20\.00/.test(text), `月汇总未更新为 ¥20.00：${text.slice(0, 300)}`);

  // 删除：行尾「删除」→ Taro 自绘 modal 确认
  const del = await clickText(cdp, '删除', { exact: true });
  assert(del.ok, `点删除失败：${del.reason}`);
  const confirmed = await confirmTaroModal(cdp);
  assert(confirmed, '删除确认弹层没有出现（或找不到确认键）');
  await sleep(1000);
  entries = await readStore(cdp, 'ledgerEntries');
  assert(liveEntries(entries).length === 0, `删除后仍剩 ${liveEntries(entries).length} 条活账目`);
  assert(
    Array.isArray(entries) && entries.some((e) => e && typeof e.deletedAt === 'number'),
    '删除后没有写墓碑（换端会复活）'
  );

  await h.open('ledger');
  entries = await readStore(cdp, 'ledgerEntries');
  assert(liveEntries(entries).length === 0, `刷新后账目复活：${JSON.stringify(entries)}`);
  text = await pageText(cdp);
  assert(/0\.00/.test(text), `刷新后月汇总不是 ¥0.00：${text.slice(0, 200)}`);
}

/** F3 购物：加一项 → 标记已买 → 删除确认 */
async function flowShopping(h) {
  const { cdp } = h;
  await h.reset(['shoppingList']);
  await h.open('shopping');

  const name = 'E2E 蓝牙耳机';
  const typed = await typeInto(cdp, { placeholder: '想买什么', value: name });
  assert(typed?.ok, `商品名输入失败：${JSON.stringify(typed)}`);
  const add = await clickText(cdp, '加入清单', { exact: true });
  assert(add.ok, `点「加入清单」失败：${add.reason}`);
  await sleep(1200);

  let list = await readStore(cdp, 'shoppingList');
  assert(Array.isArray(list) && list.length === 1, `加入后清单长度应为 1，实际 ${Array.isArray(list) ? list.length : list}`);
  assert(String(list[0].name || list[0].title || '').includes(name), `清单里没有这件的名字：${JSON.stringify(list[0]).slice(0, 200)}`);
  let text = await pageText(cdp);
  assert(/共 1 件/.test(text), `汇总行没更新：${text.slice(0, 300)}`);

  // 标记已买：按钮文案在「已买 / 标记未买」之间切换，取最小命中元素即按钮本身
  const bought = await clickText(cdp, '已买');
  assert(bought.ok, `点「已买」失败：${bought.reason}`);
  await sleep(1000);
  list = await readStore(cdp, 'shoppingList');
  assert(list[0].bought === true || list[0].status === 'bought', `标记已买后存储未变：${JSON.stringify(list[0]).slice(0, 200)}`);
  text = await pageText(cdp);
  assert(/已买 1 件/.test(text), `汇总行未显示已买 1 件：${text.slice(0, 300)}`);

  // 删除：行尾「删」→ 二次确认
  const del = await clickText(cdp, '删', { exact: true });
  assert(del.ok, `点「删」失败：${del.reason}`);
  const confirmed = await confirmTaroModal(cdp);
  assert(confirmed, '删除确认弹层没有出现');
  await sleep(900);
  list = await readStore(cdp, 'shoppingList');
  assert(Array.isArray(list) && list.length === 0, `删除后清单仍剩 ${list?.length} 条`);
}

/** F4 题库：抽一题 → 作答 → 判分 → 错题本出现 */
async function flowQuestionBank(h) {
  const { cdp } = h;
  await h.reset(['questionBank', 'questionBankProgress', 'questionBankDaily']);
  await h.open('questionBank');

  const seed = await clickText(cdp, '载入内置示例题');
  assert(seed.ok, `点「载入内置示例题」失败：${seed.reason}`);
  await sleep(1500);
  const bank = await readStore(cdp, 'questionBank');
  const questions = Array.isArray(bank?.questions) ? bank.questions : [];
  assert(questions.length >= 10, `示例题没有落库（questions=${questions.length}）`);
  h.note(`题库已载入 ${questions.length} 道`);

  const practice = await clickText(cdp, '每日一题');
  assert(practice.ok, `点「每日一题」失败：${practice.reason}`);
  await sleep(1500);

  const view = await readQuestion(cdp);
  assert(!!view.stem, `答题视图没渲染出题干：${JSON.stringify(view).slice(0, 300)}`);
  // 用题干反查是哪道题：取第一条「题干前 30 字出现在页面文本里」的题（判分口径与产品一致）
  const shown = view.body.replace(/\s+/g, ' ');
  const q = questions.find((item) => shown.includes(String(item.stem || '').replace(/\s+/g, ' ').slice(0, 30)));
  assert(!!q, '页面上的题干在题库里找不到对应题目（判分断言无法定位）');

  // 故意答错：按题型走各自的控件（单选/多选点选项、判断题点反、填空题写错值）
  if (q.type === 'single' || q.type === 'multi') {
    assert(view.options.length >= 2, `选择题没有渲染出选项：${JSON.stringify(view.options).slice(0, 200)}`);
    const answerKeys = (Array.isArray(q.answerKey) ? q.answerKey : [q.answerKey]).map(String);
    const optionKeys = (q.options || []).map((o) => String(o.key));
    const wrongKey = optionKeys.find((k) => !answerKeys.includes(k)) || optionKeys[optionKeys.length - 1];
    const opt = (q.options || []).find((o) => String(o.key) === wrongKey);
    const pickOpt = await clickText(cdp, String(opt.text).replace(/\s+/g, ' ').trim(), { exact: true });
    assert(pickOpt.ok, `点选项失败：${pickOpt.reason}`);
  } else if (q.type === 'judge') {
    const wrongLabel = q.answerKey === true ? '错误' : '正确';
    const pickJudge = await clickText(cdp, wrongLabel, { exact: true });
    assert(pickJudge.ok, `点判断题「${wrongLabel}」失败：${pickJudge.reason}`);
  } else {
    const typed = await typeInto(cdp, { placeholder: '填写答案', value: 'E2E-WRONG-ANSWER' });
    assert(typed?.ok, `填空题输入失败：${JSON.stringify(typed)}`);
  }
  await sleep(400);

  const submit = await clickText(cdp, '提交答案');
  assert(submit.ok, `点「提交答案」失败：${submit.reason}`);
  await sleep(900);
  const judged = await cdp.eval(`(()=>document.body.innerText.includes('回答错误')||document.body.innerText.includes('回答正确'))()`);
  assert(judged === true, '提交后没有出现判分结果');

  const progress = await readStore(cdp, 'questionBankProgress');
  const records = Array.isArray(progress) ? progress : progress?.entries || progress?.list || [];
  const mine = Array.isArray(records) ? records.find((e) => e.questionId === q.id) : null;
  assert(!!mine, `判分后进度没有记录这道题（progress=${JSON.stringify(progress).slice(0, 200)}）`);
  assert(mine.lastCorrect === false || mine.wrongCount > 0, `本题按预期答错，但进度记为 ${JSON.stringify(mine)}`);
  h.note(`答错已入进度：questionId=${q.id}`);

  const mistakes = await clickText(cdp, '错题本', { exact: true });
  assert(mistakes.ok, `切到错题本失败：${mistakes.reason}`);
  await sleep(1200);
  const inBook = await hasText(cdp, String(q.stem).slice(0, 16));
  assert(inBook, `错题本里没有出现这道题（题干前 16 字：${String(q.stem).slice(0, 16)}）`);
}

/** F5 模考：带参数组卷 → 交卷 → 成绩页 */
async function flowMockExam(h) {
  const { cdp } = h;
  // 组卷依赖本地题库：先确保有题（幂等，已有则跳过种子按钮）
  await h.reset(['mock-exam-session', 'mock-exam-paper-session']);
  await h.open('questionBank');
  let bank = await readStore(cdp, 'questionBank');
  if (!Array.isArray(bank?.questions) || bank.questions.length === 0) {
    const seed = await clickText(cdp, '载入内置示例题');
    assert(seed.ok, `题库为空且载入示例题失败：${seed.reason}`);
    await sleep(1500);
    bank = await readStore(cdp, 'questionBank');
  }
  const questions = Array.isArray(bank?.questions) ? bank.questions : [];
  assert(questions.length > 0, '题库仍为空，无法组卷');

  // 参数来自题库真实分布：取题量最多的 (examSystem, subject)，再把它的考点当 tags 传进去
  const groups = new Map();
  for (const q of questions) {
    const key = `${q.examSystem}||${q.subject}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(q);
  }
  const [gKey, gList] = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const [examSystem, subject] = gKey.split('||');
  const tagCount = new Map();
  for (const q of gList) for (const t of q.knowledgeTags || []) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const tags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t]) => t);
  assert(tags.length > 0, '该体系/科目下没有考点标签，组卷参数无法构造');

  const query = `?examSystem=${encodeURIComponent(examSystem)}&subject=${encodeURIComponent(subject)}&tags=${encodeURIComponent(tags.join('|'))}`;
  h.note(`组卷参数 examSystem=${examSystem} subject=${subject} tags=${tags.join('|')}`);
  await h.open('mockExam', { query });
  const ready = await waitFor(
    cdp,
    `(()=>document.body.innerText.includes('交卷')&&document.querySelectorAll('[class*="option"]').length>0)()`,
    { timeout: 15000 }
  );
  assert(ready, '带参数进入后没有组出卷面（没有选项或没有交卷按钮）');

  const view = await readQuestion(cdp);
  const first = (view.options || [])[0];
  const pick = await clickText(cdp, first.text, { exact: true });
  assert(pick.ok, `作答点选项失败：${pick.reason}`);
  await sleep(500);

  const submit = await clickText(cdp, '交卷', { exact: true });
  assert(submit.ok, `点「交卷」失败：${submit.reason}`);
  const arrived = await waitFor(cdp, `(()=>location.hash.includes('view=result'))()`, { timeout: 12000 });
  assert(arrived, `交卷后没有到成绩页（hash=${await cdp.eval('location.hash')}）`);
  await sleep(1500);
  const scoreText = await cdp.eval(
    `(()=>{const el=[...document.querySelectorAll('[class*="countValue"]')].find(e=>e.getBoundingClientRect().width>0);return el?(el.innerText||'').trim():''})()`
  );
  assert(
    typeof scoreText === 'string' && /\d+\s*\/\s*\d+/.test(scoreText),
    `成绩页没渲染出「得分 / 满分」（读到 ${JSON.stringify(scoreText)}）`
  );
  const title = await hasText(cdp, '成绩');
  assert(title, '成绩页缺少「成绩」标题');
  const session = await readStore(cdp, 'mock-exam-session');
  assert(session && typeof session.finishedAt === 'number', `考试记录没落盘（finishedAt 缺失）：${JSON.stringify(session).slice(0, 200)}`);
  h.note(`成绩页：${scoreText}`);
}

/** F6 偏好：改城市 → 保存 → 重载仍在
 *  依赖外网地名服务（Open-Meteo geocoding）。先探测网络：探测不通 = 环境不满足 ⇒ skip；
 *  探测通但保存失败 = 产品缺陷 ⇒ fail。 */
async function flowPrefs(h) {
  const { cdp } = h;
  await h.reset(['user-city']);
  await h.open('prefs');

  const row = await clickText(cdp, '所在城市');
  assert(row.ok, `点「所在城市」失败：${row.reason}`);
  await sleep(600);
  const typed = await typeInto(cdp, { placeholder: '例如：', value: '杭州' });
  assert(typed?.ok, `城市输入框没找到：${JSON.stringify(typed)}`);

  // 网络探针：页面内直连地名服务，区分「外网不可达」与「产品保存失败」
  // （E2E_GEOCODE_PROBE 只为自检 skip 分支而设，正常不用管）
  const probeUrl =
    process.env.E2E_GEOCODE_PROBE ||
    'https://geocoding-api.open-meteo.com/v1/search?name=Hangzhou&count=1&language=zh';
  const net = await cdp.eval(
    `fetch(${JSON.stringify(probeUrl)},{signal:AbortSignal.timeout(8000)}).then(r=>r.ok).catch(()=>false)`
  );
  if (net !== true) throw new SkipError(`本机访问 ${new URL(probeUrl).host} 失败（外网不可达），城市保存无法在本地桩下验证`);

  const save = await clickText(cdp, '保存', { exact: true });
  assert(save.ok, `点「保存」失败：${save.reason}`);
  // ⚠️ 不能只等「键存在」：cloudSync 劫持了 removeItem，清键时会写回占位值 ''（见 cloudSync 的 hook），
  //    所以键在保存前就存在。判据必须是**值真的变成这个城市**。
  const saved = await waitFor(
    cdp,
    `(()=>{try{return String(localStorage.getItem('user-city')||'').includes(${JSON.stringify('杭州')})}catch(e){return false}})()`,
    { timeout: 15000 }
  );
  if (!saved) {
    const text = await pageText(cdp, 600);
    assert(false, `保存后 user-city 没有落盘（页面提示：${text.split('\n').slice(0, 8).join(' / ')}）`);
  }
  const city = await readStore(cdp, 'user-city');
  assert(typeof city === 'string' && city.length > 0, `user-city 落盘值为空：${JSON.stringify(city)}`);
  h.note(`已保存城市：${city}`);

  await h.open('prefs');
  const shown = await hasText(cdp, city);
  assert(shown, `刷新后页面没有显示城市「${city}」`);
  const again = await readStore(cdp, 'user-city');
  assert(again === city, `刷新后 user-city 变了：${JSON.stringify(again)}`);
}

const FLOWS = [
  { id: 'schedule', name: '日程：新增待办 → 勾选 → 刷新仍在', run: flowSchedule },
  { id: 'ledger', name: '记账：记一笔 → 改金额 → 月汇总 → 删除 → 刷新不复活', run: flowLedger },
  { id: 'shopping', name: '购物：加一项 → 标记已买 → 删除确认', run: flowShopping },
  { id: 'qb', name: '题库：抽一题 → 作答 → 判分 → 错题本出现', run: flowQuestionBank },
  { id: 'mock', name: '模考：带参数组卷 → 交卷 → 成绩页', run: flowMockExam },
  { id: 'prefs', name: '偏好：改城市 → 保存 → 重载仍在', run: flowPrefs }
];

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  const t0 = Date.now();
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error(`✗ 未跑：${DIST} 里没有 index.html（先 npm run build:h5）`);
    process.exit(2);
  }
  fs.mkdirSync(OUT, { recursive: true });
  const picked = ONLY.length ? FLOWS.filter((f) => ONLY.includes(f.id)) : FLOWS;
  if (!picked.length) {
    console.error(`✗ --flow 没有命中；可用：${FLOWS.map((f) => f.id).join(',')}`);
    process.exit(2);
  }

  const session = await openSession({ dist: DIST, width: VIEWPORT.w, height: VIEWPORT.h });
  const { cdp } = session;
  const results = [];

  const h = {
    cdp,
    base: session.base,
    outDir: OUT,
    note: () => {},
    async reset(keys) {
      // ⚠️ 必须先站在应用 origin 上：about:blank 是不透明源，localStorage 读写会抛
      await gotoShell(cdp, session.base);
      await store.remove(cdp, keys);
    },
    async open(route, { query = '' } = {}) {
      await gotoRoute(cdp, session.base, route, { query });
      const ok = await waitMounted(cdp, 15000);
      await sleep(900);
      await dismissOverlays(cdp);
      await sleep(400);
      assert(ok, `路由 ${route} 没有挂载`);
    }
  };

  /** 单条闭环执行器（正常跑与 --selftest 共用同一套判定） */
  async function runOne(flow, outDir) {
    const notes = [];
    h.note = (msg) => notes.push(msg);
    const started = Date.now();
    cdp.reset();
    let status = 'pass';
    let reason = '';
    let fixture = null;
    try {
      const extra = await flow.run(h);
      if (extra?.fixture) fixture = extra.fixture;
    } catch (err) {
      if (err instanceof SkipError) {
        status = 'skip';
        reason = err.message;
      } else {
        status = 'fail';
        reason = err instanceof AssertError ? err.message : `异常：${err && err.message ? err.message : err}`;
        try {
          const ev = await captureFailure(cdp, outDir, flow.id);
          fixture = { ...(fixture || {}), failure: ev };
        } catch {
          /* 取证失败不掩盖原始失败 */
        }
        // 把失败现场的页面文本也带上（Bunny 侧不跑脚本也能看懂）
        try {
          reason += `\n现场文本：${(await pageText(cdp, 500)).split('\n').slice(0, 10).join(' / ')}`;
        } catch {
          /* ignore */
        }
      }
    }
    return {
      id: flow.id,
      name: flow.name,
      status,
      reason: reason || undefined,
      notes,
      fixture: fixture || undefined,
      ms: Date.now() - started,
      consoleErrors: cdp.consoleErrors.slice(0, 5),
      httpErrors: cdp.httpErrors.slice(0, 5)
    };
  }

  /* ---- 负向自检（变异验证）：故意让「记账落库」这一环失效，闭环必须判红 ----
   * 为什么需要：断言如果只会绿，等于没有断言。这里不改 src，只在页面里劫持
   * `localStorage.setItem`，让 `ledgerEntries` 的写入被静默丢弃 —— 产品行为确实坏了，
   * 门禁必须报「记账后活条目数应为 1」。 */
  const SELFTEST = arg('selftest');
  if (SELFTEST) {
    if (SELFTEST !== 'ledger') {
      console.error(`✗ --selftest 只支持 ledger；收到 ${SELFTEST}`);
      process.exit(2);
    }
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(()=>{try{const orig=window.localStorage.setItem.bind(window.localStorage);window.localStorage.setItem=(k,v)=>{if(k==='ledgerEntries')return;orig(k,v)}}catch(e){}})()`
    });
    const target = FLOWS.find((f) => f.id === 'ledger');
    const rec = await runOne(target, path.join(OUT, 'selftest'));
    const caught = rec.status === 'fail' && /活条目数应为 1/.test(rec.reason || '');
    console.log(`${caught ? 'SELFTEST PASS' : 'SELFTEST FAIL'} 注入「丢了 ledgerEntries 写入」后：${rec.status} ${caught ? '（如预期判红）' : '（没有判红 —— 断言无判别力）'}`);
    console.log(`  说明：${(rec.reason || '').split('\n')[0]}`);
    await session.close();
    process.exit(caught ? 0 : 1);
  }

  try {
    for (const flow of picked) {
      const rec = await runOne(flow, OUT);
      results.push(rec);
      const mark = rec.status === 'pass' ? 'PASS' : rec.status === 'skip' ? 'SKIP' : 'FAIL';
      console.log(`${mark} ${String(flow.name).padEnd(46)} ${rec.ms}ms${rec.reason ? '  ← ' + rec.reason.split('\n')[0] : ''}`);
      for (const n of rec.notes) console.log(`     · ${n}`);
    }
  } finally {
    await session.close();
  }

  const durationMs = Date.now() - t0;
  const fail = results.filter((r) => r.status === 'fail');
  const skip = results.filter((r) => r.status === 'skip');
  const payload = {
    meta: {
      generatedAt: new Date().toISOString(),
      dist: DIST,
      viewport: `${VIEWPORT.w}x${VIEWPORT.h}`,
      total: results.length,
      pass: results.length - fail.length - skip.length,
      fail: fail.length,
      skip: skip.length,
      durationMs,
      durationSec: Math.round(durationMs / 1000),
      note:
        '测试登录态由 .tools/cdp-probe-session.js 注入；断言读 localStorage（Taro {data:} 包装已解）或页面文本。' +
        'fixture 字段列出该闭环为进入起点而预置的数据（脚本不改 src）。'
    },
    flows: results
  };
  fs.writeFileSync(path.join(OUT, 'flows.json'), JSON.stringify(payload, null, 2), 'utf8');

  const md = [];
  md.push('# 六条关键闭环 e2e · 结果');
  md.push('');
  md.push(`- 生成时间：${payload.meta.generatedAt}`);
  md.push(`- 视口：${payload.meta.viewport}（H5 移动档）`);
  md.push(`- 结果：**${payload.meta.pass} 通过 / ${payload.meta.fail} 失败 / ${payload.meta.skip} skip**，单次耗时 **${payload.meta.durationSec}s**`);
  md.push('');
  md.push('| 闭环 | 结果 | 耗时 | 说明 |');
  md.push('|---|---|---|---|');
  for (const r of results) {
    const mark = r.status === 'pass' ? '✅ 通过' : r.status === 'skip' ? '⏭ skip' : '❌ 失败';
    md.push(`| ${r.name} | ${mark} | ${r.ms}ms | ${(r.reason || '').split('\n')[0].replace(/\|/g, '\\|') || '—'} |`);
  }
  const bad = results.filter((r) => r.status !== 'pass');
  if (bad.length) {
    md.push('');
    md.push('## 未通过项');
    for (const r of bad) {
      md.push('');
      md.push(`### ${r.name}（${r.status}）`);
      md.push('');
      md.push(r.reason || '（无原因）');
      if (r.fixture?.failure) {
        md.push('');
        md.push(`- 截图：\`${r.fixture.failure.png}\``);
        md.push(`- DOM 片段：\`${r.fixture.failure.dom}\``);
      }
    }
  }
  const fixtures = results.filter((r) => r.fixture && !r.fixture.failure);
  if (fixtures.length) {
    md.push('');
    md.push('## 预置数据（fixture）');
    for (const r of fixtures) {
      md.push(`- ${r.name}：\`${JSON.stringify(r.fixture).slice(0, 200)}\``);
    }
  }
  md.push('');
  md.push('## 复现');
  md.push('');
  md.push('```powershell');
  md.push('npm run build:h5');
  md.push('npm run verify:flows');
  md.push('node .tools/verify-flows.mjs --flow=ledger   # 单条');
  md.push('```');
  fs.writeFileSync(path.join(OUT, 'flows.failures.md'), md.join('\n') + '\n', 'utf8');

  console.log('');
  console.log(
    `合计 ${results.length} 条：PASS ${payload.meta.pass} / FAIL ${fail.length} / SKIP ${skip.length}，耗时 ${payload.meta.durationSec}s`
  );
  console.log(`产物：${path.join(OUT, 'flows.json')}、${path.join(OUT, 'flows.failures.md')}`);
  process.exit(fail.length ? 1 : 0);
}

main().catch((err) => {
  console.error('harness 出错：', err && err.stack ? err.stack : err);
  process.exit(2);
});
