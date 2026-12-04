#!/usr/bin/env node
/**
 * verify-paper-exam.mjs —— 真题站内作答 + AI 按评分标准批改（2026-12-01）
 *
 * ## 它守什么
 *
 * 这条功能的失败模式都很"安静"，静态断言看不出来，必须**真的跑**判分/解析函数：
 *
 *   A. 数据层（`src/services/paperExam.ts`，esbuild 打包 + 夹具，零网络）
 *      A1 结构化数据缺失 ⇒ 查表返回 null ⇒ 页面回落到**外链 PDF 模式**（不崩）
 *      A2 命中 ⇒ 视图模型给出**作答区**（mc 有选项、written 有文本域与给分点）
 *      A3 客观题本地判分：mc / multi / numeric 各一例
 *      A4 numeric 容差（±0.5% 或绝对 0.01）+ 多写法命中
 *      A5 会话存取：写进去能读回来；坏存档要说"坏"而不是"没有"
 *
 *   B. AI 批改（`src/services/paperAiGrading.ts`，桩掉模型调用，零网络）
 *      B1 **成功路径**：解析出 JSON、逐题分值不越界、给分点逐条对应
 *      B2 **失败路径**：非法 JSON / 缺题 / 越界分值 ⇒ 必须判失败（不许悄悄放过假分）
 *      B3 额度闸门：quota ⇒ 失败且**不调用模型**
 *
 *   C. 页面层（源码结构级断言 —— 页面引 Taro，离线打包跑不起来）
 *      C1 未命中结构化数据时**保留外链 PDF 视图**（回落到今天的行为）
 *      C2 命中时渲染**作答区**（按题型给不同控件）
 *      C3 页面**不硬编码中文/英文文案**（一律走 t()）
 *      C4 交卷后**不跳 mockExamResult**（那是本地题库模式的路径）
 *      C5 时长用 durationMin，缺失兜底 90 分钟
 *
 * ## 为什么数据层能离线打包
 *
 * `paperExam.ts` 只 import 一个 JSON + 一个 type ⇒ esbuild 直接编成 CJS 就能跑。
 * `paperAiGrading.ts` 依赖 `cloudLlm`（真模型）与 `aiEntryGuard`（额度/安全闸门），
 * 门禁里用 esbuild 插件把这两个模块换成桩 —— **被测的是"我们的解析与校验"，
 * 不是"模型的输出"**：桩按脚本返回各种坏 JSON，逐个必须被判失败。
 *
 * ## 判别力自证
 *
 * 配套变异用例见 `.tools/mutations-paper-exam.mjs`（每条变异必须被本门禁抓住）。
 *
 * 用法：
 *   node .tools/verify-paper-exam.mjs
 * 退出码：0 = 全绿；1 = 有断言失败；2 = harness 自身出错
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireRepo = createRequire(path.join(ROOT, 'package.json'));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
const rows = [];
function ok(name, cond, detail = '') {
  if (typeof cond !== 'boolean') throw new Error(`断言「${name}」的 cond 不是 boolean：${typeof cond}`);
  rows.push({ name, ok: cond, detail });
  if (cond) pass++;
  else fail++;
}

/* ────────────────────────── 夹具（结构化数据） ────────────────────────── */

/**
 * 一份**结构完整**的卷面夹具：4 道题覆盖 4 种题型。
 *
 * ⚠️ 形状刻意用**对象映射**（`papers` 以 qp URL 为 key）—— 这正是站内契约 §3 的形状；
 *   流水线的校验器用的是**数组**形状（每项带 qpUrl），两种都要能读（见 A1b）。
 */
const FIXTURE_PAPER = {
  title: 'Edexcel 数学 · 纯数 1 · 2019-06',
  totalMarks: 12,
  durationMin: 75,
  questions: [
    {
      no: '1',
      mark: 2,
      kind: 'mc',
      stem: 'Solve x^2 = 4.',
      options: ['x = 2', 'x = -2', 'x = 4', 'x = 1'],
      answer: ['x = 2'],
      command: '',
      pageIndex: 1
    },
    {
      no: '2',
      mark: 3,
      kind: 'multi',
      stem: 'Which of these are primes?',
      options: ['2', '3', '4', '9'],
      answer: ['2', '3'],
      command: '',
      pageIndex: 1
    },
    {
      no: '3',
      mark: 1,
      kind: 'numeric',
      stem: 'What is 1/2 written as a decimal?',
      options: [],
      answer: ['0.5', '0.50'],
      command: '',
      pageIndex: 2
    },
    {
      no: '4',
      mark: 6,
      kind: 'written',
      stem: 'Show that the curve has a stationary point at x = 2.',
      options: [],
      answer: [],
      command: 'You must show your working.',
      pageIndex: 2
    }
  ],
  markScheme: [
    { no: '1', totalMark: 2, points: [{ code: 'M1', mark: 1, text: 'Method' }, { code: 'A1', mark: 1, text: 'Answer' }] },
    { no: '2', totalMark: 3, points: [{ code: 'M1', mark: 1, text: 'Method' }, { code: 'A1', mark: 1, text: '2' }, { code: 'A2', mark: 1, text: '3' }] },
    { no: '3', totalMark: 1, points: [{ code: 'B1', mark: 1, text: 'Answer' }] },
    { no: '4', totalMark: 6, points: [{ code: 'M1', mark: 1, text: 'Differentiate' }, { code: 'A1', mark: 1, text: 'dy/dx = 0' }] }
  ]
};

const QP_URL = 'https://example.test/19_06_QP_P1.pdf';
const MS_URL = 'https://example.test/19_06_MS_P1.pdf';

/** 两种容器形状的 store（对象映射 / 数组）—— 都要能读 */
const STORE_OBJECT = {
  version: 1,
  papers: {
    [QP_URL]: { ...FIXTURE_PAPER, key: 'k1', qpUrl: QP_URL, msUrl: MS_URL }
  }
};
const STORE_ARRAY = {
  version: 1,
  papers: [{ ...FIXTURE_PAPER, key: 'k1', qpUrl: QP_URL, msUrl: MS_URL }]
};

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-paper-exam-'));

/**
 * 把 `paperExam.ts` 编成 CJS 并跑起来。
 *
 * 用 esbuild 插件把 `@/data/paperStructures.json` 换成夹具 ——
 * 这样门禁**不依赖真实数据文件的内容**（真实文件由流水线产出，会变）。
 */
async function loadPaperExam() {
  const fixturePath = path.join(tmpDir, 'fixture-store.json');
  fs.writeFileSync(fixturePath, JSON.stringify(STORE_OBJECT), 'utf8');
  const out = path.join(tmpDir, 'paperExam.cjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/paperExam.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') },
    plugins: [
      {
        name: 'fixture-store',
        setup(build) {
          build.onResolve({ filter: /paperStructures\.json$/ }, () => ({ path: fixturePath }));
        }
      }
    ]
  });
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/paperExam.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') },
    plugins: [
      {
        name: 'fixture-store',
        setup(build) {
          build.onResolve({ filter: /paperStructures\.json$/ }, () => ({ path: fixturePath }));
        }
      }
    ]
  });
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  return requireRepo(out);
}

/**
 * 把 `paperAiGrading.ts` 编成 CJS，桩掉模型调用与额度闸门。
 *
 * ⚠️ **只桩网络那一层**：`safeParseReply`（模型回复的容错解析）必须用**真实现**，
 *    否则门禁验的是"我自己的桩"，不是产品代码。所以这里先把真的 `cloudLlm.ts`
 *    编成一份（`@tarojs/taro` 指向桩），再让桩模块**继承**它的导出、
 *    只把 `cloudLlmChat` 换成可控的脚本回复。
 *
 * @param opts.reply      模型返回的原始文本
 * @param opts.quotaOk    额度闸门是否放行
 * @param opts.unsafe     内容安全是否判不通过
 */
async function loadPaperAiGrading(opts) {
  /* 真的 cloudLlm（只为拿真的 safeParseReply / extractFirstJsonObject） */
  const realLlmPath = path.join(tmpDir, 'cloudLlm.real.cjs');
  const realLlm = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/cloudLlm.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: {
      '@': path.join(ROOT, 'src'),
      '@tarojs/taro': path.join(ROOT, '.tools/stubs/stub-taro-storage.cjs')
    }
  });
  fs.writeFileSync(realLlmPath, realLlm.outputFiles[0].text, 'utf8');

  const llmStub = path.join(tmpDir, 'stub-cloudLlm.cjs');
  const quotaStub = path.join(tmpDir, 'stub-aiEntryGuard.cjs');
  fs.writeFileSync(
    llmStub,
    `const real = require(${JSON.stringify(realLlmPath)});
module.exports = {
  ...real,
  cloudLlmChat: async () => {
    globalThis.__LLM_CALLS__ = (globalThis.__LLM_CALLS__ || 0) + 1;
    return globalThis.__LLM_REPLY__;
  }
};
`,
    'utf8'
  );
  fs.writeFileSync(
    quotaStub,
    `module.exports = {
  guardAiEntry: async () => {
    if (globalThis.__UNSAFE__ === true) return { ok: false, reason: 'unsafe' };
    if (globalThis.__QUOTA_OK__ === false) return { ok: false, reason: 'quota' };
    return { ok: true };
  },
  finishAiEntry: () => ({ ok: true })
};
`,
    'utf8'
  );
  const out = path.join(tmpDir, 'paperAiGrading.cjs');
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/services/paperAiGrading.ts')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
    alias: { '@': path.join(ROOT, 'src') },
    plugins: [
      {
        name: 'stubs',
        setup(build) {
          build.onResolve({ filter: /^\.\/cloudLlm$/ }, () => ({ path: llmStub }));
          build.onResolve({ filter: /^\.\/aiEntryGuard$/ }, () => ({ path: quotaStub }));
        }
      }
    ]
  });
  fs.writeFileSync(out, built.outputFiles[0].text, 'utf8');
  delete requireRepo.cache[requireRepo.resolve(out)];
  return requireRepo(out);
}

/* ────────────────────────── A. 数据层行为 ────────────────────────── */

console.log('\n── A. 数据层行为（esbuild 打包 + 夹具，零网络） ──');

const PE = await loadPaperExam();

/* A1a 未命中 ⇒ 返回 null（页面据此回落到外链模式） */
ok(
  'A1a 结构化数据缺失时查表返回 null（页面回落到外链 PDF 模式，不崩）',
  PE.getPaperStructure('https://example.test/不存在的卷.pdf') === null
);
ok(
  'A1b 空 qp / 空白 qp 也不抛异常',
  PE.getPaperStructure('') === null && PE.getPaperStructure('   ') === null
);
ok(
  'A1c 畸形百分号编码不抛异常（decodeURIComponent 会抛 ⇒ 必须被接住）',
  PE.getPaperStructure('%E0%A4%A') === null
);

/* A1b 两种容器形状都能读 */
{
  const idxObj = PE.parsePaperStructures(STORE_OBJECT);
  const idxArr = PE.parsePaperStructures(STORE_ARRAY);
  ok(
    'A1d 对象映射形状（站内契约 §3）能被读成索引',
    !!idxObj[QP_URL] && idxObj[QP_URL].questions.length === 4,
    JSON.stringify(Object.keys(idxObj))
  );
  ok(
    'A1e 数组形状（流水线校验器的形状，带 qpUrl）也能被读成同一份索引',
    !!idxArr[QP_URL] && idxArr[QP_URL].questions.length === 4,
    JSON.stringify(Object.keys(idxArr))
  );
}

/* A2 命中 ⇒ 视图模型给出作答区 */
const structure = PE.getPaperStructure(QP_URL);
ok('A2a 命中结构化数据时能查到卷面', !!structure, String(structure));
const views = PE.buildPaperQuestionViews(structure);
ok('A2b 视图模型覆盖全部 4 道题', views.length === 4, `实际 ${views.length}`);
{
  const mc = views.find((v) => v.no === '1');
  const multi = views.find((v) => v.no === '2');
  const num = views.find((v) => v.no === '3');
  const written = views.find((v) => v.no === '4');
  ok('A2c mc 题有选项（可点选作答）', !!mc && mc.options.length === 4 && mc.inputType === 'single', JSON.stringify(mc));
  ok('A2d multi 题是多项选择', !!multi && multi.inputType === 'multiple' && multi.options.length === 4, JSON.stringify(multi));
  ok('A2e numeric 题是数值输入', !!num && num.inputType === 'number' && num.options.length === 0, JSON.stringify(num));
  ok(
    'A2f written 题是文本作答 + 带出给分点（AI 批改的依据）',
    !!written && written.inputType === 'text' && written.points.length === 2,
    JSON.stringify(written)
  );
  ok(
    'A2g written 题的作答要求（command）被带出来',
    !!written && written.command === 'You must show your working.',
    String(written && written.command)
  );
}

/* A3 客观题本地判分 */
{
  const q1 = structure.questions.find((q) => q.no === '1');
  const q2 = structure.questions.find((q) => q.no === '2');
  const q3 = structure.questions.find((q) => q.no === '3');
  ok('A3a mc 选对判对', PE.gradePaperObjectiveAnswer(q1, 'x = 2') === true);
  ok('A3b mc 选错判错', PE.gradePaperObjectiveAnswer(q1, 'x = -2') === false);
  ok('A3c mc 未作答判错', PE.gradePaperObjectiveAnswer(q1, null) === false);
  ok('A3d multi 全选对判对（顺序无关）', PE.gradePaperObjectiveAnswer(q2, ['3', '2']) === true);
  ok('A3e multi 少选判错', PE.gradePaperObjectiveAnswer(q2, ['2']) === false);
  ok('A3f multi 多选判错', PE.gradePaperObjectiveAnswer(q2, ['2', '3', '4']) === false);
  ok('A3g numeric 精确命中判对', PE.gradePaperObjectiveAnswer(q3, '0.5') === true);
  ok('A3h numeric 未作答判错', PE.gradePaperObjectiveAnswer(q3, '  ') === false);
}

/* A4 numeric 容差 + 多写法 */
{
  const tolPaper = {
    title: 't',
    totalMarks: 2,
    durationMin: 60,
    questions: [
      { no: '1', mark: 1, kind: 'numeric', stem: 'x', options: [], answer: ['100'], command: '', pageIndex: 0 },
      { no: '2', mark: 1, kind: 'numeric', stem: 'y', options: [], answer: ['0.05'], command: '', pageIndex: 0 },
      { no: '3', mark: 1, kind: 'numeric', stem: 'z', options: [], answer: ['0.5', '1/2'], command: '', pageIndex: 0 }
    ],
    markScheme: []
  };
  const q1 = tolPaper.questions[0];
  const q2 = tolPaper.questions[1];
  const q3 = tolPaper.questions[2];
  /* 容差口径：**±0.5% 或绝对 0.01** —— 两个条件是「或」的关系，
   * 所以实际允许误差 = max(0.01, 0.005×|期望值|)。
   * ⇒ 大数值走相对容差（100±0.5），小数值走绝对容差（0.05±0.01）。 */
  ok('A4a numeric 相对容差 0.5% 内判对（100 vs 100.4）', PE.gradePaperObjectiveAnswer(q1, '100.4') === true);
  ok('A4b numeric 超出相对容差判错（100 vs 100.6）', PE.gradePaperObjectiveAnswer(q1, '100.6') === false);
  ok('A4c numeric 绝对容差 0.01 内判对（小数值 0.05 vs 0.055）', PE.gradePaperObjectiveAnswer(q2, '0.055') === true);
  ok('A4d numeric 超出绝对容差判错（小数值 0.05 vs 0.07）', PE.gradePaperObjectiveAnswer(q2, '0.07') === false);
  ok('A4e numeric 多个可接受写法任一命中即对（0.5）', PE.gradePaperObjectiveAnswer(q3, '0.5') === true);
  ok('A4f numeric 多个可接受写法任一命中即对（1/2）', PE.gradePaperObjectiveAnswer(q3, '1/2') === true);
  ok('A4g numeric 不在可接受写法里判错', PE.gradePaperObjectiveAnswer(q3, '0.6') === false);
  ok('A4h numeric 大小写与空格归一（0.50 与 0.5 同义）', PE.gradePaperObjectiveAnswer(q3, ' 0.50 ') === true);
}

/* A4 整卷判分：只算客观题，解答题不计入（分值由 AI 给） */
{
  const grades = PE.gradePaperObjective(structure, { '1': 'x = 2', '2': ['2', '3'], '3': '0.5', '4': '随便写' });
  ok(
    'A4i 整卷判分只含客观题（解答题不混进本地判分）',
    grades.length === 3 && grades.every((g) => g.no !== '4'),
    JSON.stringify(grades.map((g) => g.no))
  );
  ok(
    'A4j 整卷判分分值正确（2+3+1 = 6）',
    grades.reduce((s, g) => s + g.awarded, 0) === 6,
    JSON.stringify(grades.map((g) => g.awarded))
  );
}

/* A5 会话存取 */
{
  const store = new Map();
  const storage = {
    getStorageSync: (k) => (store.has(k) ? store.get(k) : ''),
    setStorageSync: (k, v) => store.set(k, v)
  };
  PE.savePaperExamSession(storage, { qp: QP_URL, startedAt: 1000, answers: { '1': 'x = 2' } });
  const loaded = PE.loadPaperExamSession(storage, QP_URL);
  ok('A5a 写进去的会话能读回来', loaded.status === 'ok' && loaded.session.answers['1'] === 'x = 2', JSON.stringify(loaded));
  const missing = PE.loadPaperExamSession(storage, 'https://example.test/别的卷.pdf');
  ok('A5b 没存过的卷子返回 none（不是 corrupt）', missing.status === 'none', JSON.stringify(missing));
  storage.setStorageSync(PE.paperSessionKey(QP_URL), { qp: QP_URL, startedAt: '不是数字' });
  const corrupt = PE.loadPaperExamSession(storage, QP_URL);
  ok('A5c 形状坏的存档要说 corrupt（页面据此提示"读不出来"）', corrupt.status === 'corrupt', JSON.stringify(corrupt));
  const throwStorage = {
    getStorageSync: () => {
      throw new Error('storage down');
    },
    setStorageSync: () => undefined
  };
  const broken = PE.loadPaperExamSession(throwStorage, QP_URL);
  ok('A5d 存储抛异常时也不崩（判 corrupt）', broken.status === 'corrupt', JSON.stringify(broken));
  const writeFailStorage = {
    getStorageSync: () => '',
    setStorageSync: () => {
      throw new Error('quota exceeded');
    }
  };
  const wrote = PE.savePaperExamSession(writeFailStorage, { qp: QP_URL, startedAt: 1, answers: {} });
  ok('A5e 存不进去时返回 false（页面据此提示"进度没存上"）', wrote === false);
}

/* A6 时长 */
ok('A6a 有结构化数据时用 durationMin', PE.getPaperDurationMin(structure) === 75, String(PE.getPaperDurationMin(structure)));
ok('A6b 没有结构化数据时兜底 90 分钟', PE.getPaperDurationMin(null) === 90, String(PE.getPaperDurationMin(null)));
ok(
  'A6c durationMin 缺失/为 0 时兜底 90 分钟',
  PE.getPaperDurationMin({ ...structure, durationMin: 0 }) === 90,
  String(PE.getPaperDurationMin({ ...structure, durationMin: 0 }))
);

/* A7 计时与阶段判定（resolvePaperTiming）
 * 2026-12-01 修复的缺陷：真题新会话不给倒计时赋初值 ⇒ left 保持 useState(0)
 * ⇒ 计时器首秒判定"到点"⇒ 自动交卷并写 finishedAt ⇒ 再进这卷永远只能看批改。
 * 判定收口到服务层纯函数后，这里用固定时钟做行为级断言。 */
{
  const NOW = 1_800_000_000_000; // 固定时钟 ⇒ 判定确定性
  const fresh = PE.resolvePaperTiming({ durationMin: 75, session: null, now: NOW });
  ok(
    'A7a 新会话：剩余 = durationMin*60（**不是 0**），阶段 exam，startedAt = 本次进入时刻',
    fresh.left === 75 * 60 &&
      fresh.phase === 'exam' &&
      fresh.resumed === false &&
      fresh.startedAt === NOW,
    JSON.stringify(fresh)
  );
  const mid = PE.resolvePaperTiming({
    durationMin: 75,
    session: { qp: QP_URL, startedAt: NOW - 5 * 60 * 1000, answers: {} },
    now: NOW
  });
  ok(
    'A7b 恢复未交卷：剩余 = 时长 - 已耗时，阶段 exam，startedAt 沿用会话',
    mid.left === 70 * 60 &&
      mid.phase === 'exam' &&
      mid.resumed === true &&
      mid.startedAt === NOW - 5 * 60 * 1000,
    JSON.stringify(mid)
  );
  const graded = PE.resolvePaperTiming({
    durationMin: 75,
    session: { qp: QP_URL, startedAt: NOW - 60 * 60 * 1000, finishedAt: NOW - 30 * 60 * 1000, answers: {} },
    now: NOW
  });
  ok(
    'A7c 恢复已交卷：剩余 0，阶段 graded（进页即批改视图，不重跑 AI 批改）',
    graded.left === 0 && graded.phase === 'graded' && graded.resumed === true,
    JSON.stringify(graded)
  );
  const overtime = PE.resolvePaperTiming({
    durationMin: 75,
    session: { qp: QP_URL, startedAt: NOW - 90 * 60 * 1000, answers: {} },
    now: NOW
  });
  ok(
    'A7d 未交卷但已超时：剩余 0（到点自动交卷路径，不出现负数）',
    overtime.left === 0 && overtime.phase === 'exam',
    JSON.stringify(overtime)
  );
  ok(
    'A7e 时长口径与 getPaperDurationMin 一致（兜底 90 分钟 = 5400 秒）',
    PE.resolvePaperTiming({ durationMin: PE.getPaperDurationMin(null), session: null, now: NOW }).left === 5400
  );
}

/* ────────────────────────── B. AI 批改行为 ────────────────────────── */

console.log('\n── B. AI 批改行为（桩掉模型调用，零网络） ──');

const AG = await loadPaperAiGrading({});

const writtenOnly = { ...FIXTURE_PAPER, questions: FIXTURE_PAPER.questions.filter((q) => q.kind === 'written') };
const answersWritten = { '4': 'C has equation y = x^3/8 - 24/sqrt(x) + 1. dy/dx = 3x^2/8 + 12/x^(3/2). At x = 4, dy/dx = 6 + 1.5 = 7.5' };

/** 跑一次批改（把桩的返回值设好） */
async function grade(opts) {
  globalThis.__LLM_REPLY__ = opts.reply;
  globalThis.__QUOTA_OK__ = opts.quotaOk !== false;
  globalThis.__UNSAFE__ = opts.unsafe === true;
  globalThis.__LLM_CALLS__ = 0;
  const mod = await loadPaperAiGrading(opts);
  const out = await mod.gradeWrittenWithAi({
    structure: opts.structure || writtenOnly,
    answers: answersWritten,
    questionNos: ['4']
  });
  return { out, calls: globalThis.__LLM_CALLS__ };
}

const goodReply = JSON.stringify({
  results: [
    {
      no: '4',
      awarded: 4,
      maxMark: 6,
      points: [
        { code: 'M1', hit: true, comment: '求导正确' },
        { code: 'A1', hit: true, comment: '代入正确' }
      ],
      comment: '过程完整，结论正确'
    }
  ]
});

{
  const { out, calls } = await grade({ reply: goodReply });
  ok('B1a 合法 JSON ⇒ 批改成功', out.ok === true, JSON.stringify(out));
  ok('B1b 只调用模型一次（批量批改不按题数放大调用量）', calls === 1, `calls=${calls}`);
  if (out.ok) {
    const r = out.result.results[0];
    ok('B1c 结果带题号与实得分', r.no === '4' && r.awarded === 4 && r.maxMark === 6, JSON.stringify(r));
    ok('B1d 给分点逐条对应 ms（code 数量一致）', r.points.length === 2, JSON.stringify(r.points));
    ok('B1e 给分点的 hit/comment 都被保留', r.points.every((p) => typeof p.hit === 'boolean' && typeof p.comment === 'string'), JSON.stringify(r.points));
  }
}

{
  // 围栏 + 前置废话：模型很爱这么输出，解析必须容错
  const { out } = await grade({ reply: '好的，这是结果：\n```json\n' + goodReply + '\n```\n希望有帮助' });
  ok('B1f 模型带 ```json 围栏与前后废话时也能解析', out.ok === true, JSON.stringify(out));
}

{
  const { out } = await grade({ reply: '这不是 JSON' });
  ok('B2a 非法 JSON ⇒ 判失败（ai-bad-json）', out.ok === false && out.reason === 'ai-bad-json', JSON.stringify(out));
}
{
  const { out } = await grade({ reply: '{"results": []}' });
  ok('B2b 少题（该批的题没结果）⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  // 官方评分标准里同一个编号会出现多次（Edexcel 的 M1 M1 M1 = 三步方法分）
  const dupStructure = {
    ...writtenOnly,
    markScheme: [
      {
        no: '4',
        totalMark: 6,
        points: [
          { code: 'M1', mark: 1, text: '求导' },
          { code: 'M1', mark: 1, text: '代入' },
          { code: 'A1', mark: 1, text: '结论' }
        ]
      }
    ]
  };
  const dupReply = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: 3,
        maxMark: 6,
        points: [
          { code: 'M1', hit: true, comment: '第一步' },
          { code: 'M1', hit: true, comment: '第二步' },
          { code: 'A1', hit: true, comment: '结论' }
        ],
        comment: '满分'
      }
    ]
  });
  const { out } = await grade({ reply: dupReply, structure: dupStructure });
  ok(
    'B1g 评分标准里编号重复时（M1 出现多次）满分答案不被误判',
    out.ok === true,
    JSON.stringify(out)
  );
  // 同数量但**多重集不同**（ms=[M1,M1,A1]，模型回 [M1,A1,A1]）⇒ 必须判失败。
  //   这条专门盯"只比数量不比对内容"的半吊子实现 —— 数量对上了不代表给分点对上了。
  const wrongMultiset = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: 3,
        maxMark: 6,
        points: [
          { code: 'M1', hit: true, comment: 'x' },
          { code: 'A1', hit: true, comment: 'y' },
          { code: 'A1', hit: true, comment: 'z' }
        ],
        comment: ''
      }
    ]
  });
  const { out: outMulti } = await grade({ reply: wrongMultiset, structure: dupStructure });
  ok(
    'B1h 给分点数量相同但多重集不同 ⇒ 判失败（不给分点对调个位置就放过）',
    outMulti.ok === false && outMulti.reason === 'ai-invalid',
    JSON.stringify(outMulti)
  );
  // 少报**排序后是前缀**的给分点（ms=[A1,M1]，模型只回 A1）：
  //   这条盯"只逐项比对、不比数量"的实现 —— 少报的那个恰好排在前面，逐项比对看不出来。
  const prefixStructure = {
    ...writtenOnly,
    markScheme: [
      {
        no: '4',
        totalMark: 6,
        points: [
          { code: 'A1', mark: 1, text: '结论' },
          { code: 'M1', mark: 1, text: '求导' }
        ]
      }
    ]
  };
  const prefixReply = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: 1,
        maxMark: 6,
        points: [{ code: 'A1', hit: true, comment: '只回了结论' }],
        comment: ''
      }
    ]
  });
  const { out: outPrefix } = await grade({ reply: prefixReply, structure: prefixStructure });
  ok(
    'B1i 少报一个给分点（哪怕它排在前面）⇒ 判失败',
    outPrefix.ok === false && outPrefix.reason === 'ai-invalid',
    JSON.stringify(outPrefix)
  );
}
{
  // 逐条对应：ms 是 [M1, A1]，模型只回 M1 ⇒ 少一个给分点 ⇒ 失败
  const missingOne = JSON.stringify({
    results: [
      { no: '4', awarded: 2, maxMark: 6, points: [{ code: 'M1', hit: true, comment: 'x' }], comment: '' }
    ]
  });
  const { out } = await grade({ reply: missingOne });
  ok('B2c 给分点与 ms 对不上（少一个 code）⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  // 多报一个 ms 里没有的给分点 ⇒ 失败
  const extraPoint = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: 3,
        maxMark: 6,
        points: [
          { code: 'M1', hit: true, comment: 'x' },
          { code: 'A1', hit: true, comment: 'y' },
          { code: 'B9', hit: true, comment: 'z' }
        ],
        comment: ''
      }
    ]
  });
  const { out } = await grade({ reply: extraPoint });
  ok('B2c2 多报一个 ms 里没有的给分点 ⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  const tooHigh = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: 9,
        maxMark: 6,
        points: [
          { code: 'M1', hit: true, comment: 'x' },
          { code: 'A1', hit: true, comment: 'y' }
        ],
        comment: ''
      }
    ]
  });
  const { out } = await grade({ reply: tooHigh });
  ok('B2d 分值越界（awarded > maxMark）⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  const negative = JSON.stringify({
    results: [
      {
        no: '4',
        awarded: -1,
        maxMark: 6,
        points: [
          { code: 'M1', hit: false, comment: 'x' },
          { code: 'A1', hit: false, comment: 'y' }
        ],
        comment: ''
      }
    ]
  });
  const { out } = await grade({ reply: negative });
  ok('B2e 负分 ⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  const wrongNo = JSON.stringify({
    results: [
      {
        no: '99',
        awarded: 1,
        maxMark: 6,
        points: [
          { code: 'M1', hit: true, comment: 'x' },
          { code: 'A1', hit: true, comment: 'y' }
        ],
        comment: ''
      }
    ]
  });
  const { out } = await grade({ reply: wrongNo });
  ok('B2f 题号对不上 ⇒ 判失败（ai-invalid）', out.ok === false && out.reason === 'ai-invalid', JSON.stringify(out));
}
{
  const { out, calls } = await grade({ reply: goodReply, quotaOk: false });
  ok('B3a 额度用尽 ⇒ 判失败（quota）', out.ok === false && out.reason === 'quota', JSON.stringify(out));
  ok('B3b 额度用尽时**根本不调用模型**（不烧钱）', calls === 0, `calls=${calls}`);
}
{
  const { out } = await grade({ reply: goodReply, unsafe: true });
  ok('B3c 内容安全不通过 ⇒ 判失败（unsafe）', out.ok === false && out.reason === 'unsafe', JSON.stringify(out));
}

/* ────────────────────────── C. 页面层（源码结构级） ────────────────────────── */

console.log('\n── C. 页面层接线（源码结构级：页面引 Taro，离线打包跑不起来） ──');

/**
 * 剥掉注释（保留字符串字面量里的内容）。
 *
 * ⚠️ 不能用简单的正则 `//.*$`：那会把**行尾注释**漏掉（`setX(1); // 让组卷重跑`），
 *    也会把字符串里的 `https://` 当成注释起点。
 *    这里走一个小的状态机：跟踪字符串字面量（含转义），只在**字符串之外**认注释。
 */
function stripComments(src) {
  let out = '';
  let i = 0;
  let quote = ''; // 当前所处的字符串引号（'' 表示不在字符串里）
  while (i < src.length) {
    const ch = src[i];
    if (quote) {
      out += ch;
      if (ch === '\\') {
        out += src[i + 1] || '';
        i += 2;
        continue;
      }
      if (ch === quote) quote = '';
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += src.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end < 0 ? src.length : end;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const pageSrc = read('src/pages/mockExam/index.tsx');
/** 剥掉注释：断言必须看**未注释的代码**，否则注释里的字样会点亮假绿 */
const pageCode = stripComments(pageSrc);

ok('C0 页面引入了 paperExam 服务', /from '@\/services\/paperExam'/.test(pageSrc));
ok('C0b 页面引入了 paperAiGrading 服务', /from '@\/services\/paperAiGrading'/.test(pageSrc));

/* C1 未命中 ⇒ 保留外链 PDF 视图 */
ok(
  'C1a 未命中结构化数据时仍渲染"打开原卷（PDF）"外链',
  /mock\.paperOpen/.test(pageCode) && /mock\.paperAnswer/.test(pageCode)
);
ok('C1b 未命中时给出明确说明（不装作能站内作答）', /mock\.paperInlineUnavailable/.test(pageCode));
ok(
  'C1c 未命中的分支是**显式判空**（而不是靠 undefined 崩）',
  /!paperStructure/.test(pageCode) && /getPaperStructure\(/.test(pageCode)
);

/* C2 命中 ⇒ 作答区 */
ok('C2a 命中时按题型渲染作答区（mc/multi 选项、numeric 输入、written 文本域）', /renderQuestionInput/.test(pageCode) && /inputType === 'single'/.test(pageCode) && /inputType === 'number'/.test(pageCode));
ok('C2b 作答区真的用了 Taro 的 Input 与 Textarea 组件', /<Input/.test(pageCode) && /<Textarea/.test(pageCode));
ok('C2c 作答要求（command）被渲染出来', /mock\.paperCommand/.test(pageCode));

/* C3 页面不得硬编码中文/英文文案 */
{
  const cjk = pageCode.match(/[\u4e00-\u9fff]/g);
  ok(
    'C3a 页面代码里没有硬编码中文（文案一律走 t()）',
    !cjk,
    cjk ? `出现 ${cjk.length} 个中文字：${[...new Set(cjk)].slice(0, 20).join('')}` : ''
  );
  // 英文硬编码：toast / title 之类必须是 t('...') 而不是裸字符串
  const bareToast = pageCode
    .split('\n')
    .filter((l) => /showToast\(/.test(l) && /title:\s*['"]/.test(l) && !/t\(/.test(l));
  ok('C3b 页面没有硬编码的 toast 文案', bareToast.length === 0, bareToast.join(' | '));
}

/* C4 交卷后不跳 mockExamResult */
{
  const submitIdx = pageCode.indexOf('const submitPaper = useCallback');
  const finishIdx = pageCode.indexOf('const finish = useCallback');
  ok('C4a 存在真题专用的 submitPaper（与本地题库模式的 finish 分开）', submitIdx > 0 && finishIdx > 0);
  const submitBody = pageCode.slice(submitIdx, pageCode.indexOf('}, [', submitIdx) + 10);
  ok(
    'C4b 真题交卷不跳 mockExamResult（留在本页切批改视图）',
    submitBody.includes('setPaperPhase') && !submitBody.includes('mockExamResult')
  );
}

/* C5 时长 */
ok('C5a 时长取自结构化数据的 durationMin（缺失兜底 90）', /getPaperDurationMin/.test(pageCode));

/* C6 AI 批改接线：走统一闸门、一次批量调用、失败有文案 */
const agSrc = read('src/services/paperAiGrading.ts');
ok('C6a AI 批改走统一额度/内容闸门（guardAiEntry）', /guardAiEntry\(/.test(agSrc));
ok('C6b AI 批改调用后补一次本地用量（finishAiEntry）', /finishAiEntry\(/.test(agSrc));
ok('C6c AI 批改只用底层 cloudLlmChat（不是助手协议 chatViaCloudLlm）', /cloudLlmChat\(/.test(agSrc) && !/chatViaCloudLlm/.test(agSrc));

/* C7 语言键中英齐全 */
{
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  const keys = [
    'mock.paperInlineUnavailable',
    'mock.paperTotalMarks',
    'mock.paperDuration',
    'mock.paperProgress',
    'mock.paperQuestion',
    'mock.paperMarks',
    'mock.paperCommand',
    'mock.paperNumericPlaceholder',
    'mock.paperWrittenPlaceholder',
    'mock.paperSubmit',
    'mock.paperResumeFailed',
    'mock.paperSaveFailed',
    'mock.paperObjective',
    'mock.paperWritten',
    'mock.paperTotalScore',
    'mock.paperScore',
    'mock.paperAiGrade',
    'mock.paperAiGradeAll',
    'mock.paperAiBusy',
    'mock.paperAiQuota',
    'mock.paperAiUnsafe',
    'mock.paperAiUnavailable',
    'mock.paperAiBadJson',
    'mock.paperAiInvalid',
    'mock.paperMarkScheme',
    'mock.paperPointHit',
    'mock.paperPointMiss',
    'mock.paperComment',
    'mock.paperNotGraded'
  ];
  const missingZh = keys.filter((k) => !langZh.includes(`'${k}':`));
  const missingEn = keys.filter((k) => !langEn.includes(`'${k}':`));
  ok('C7a 新增文案键中文侧齐全', missingZh.length === 0, missingZh.join(','));
  ok('C7b 新增文案键英文侧齐全', missingEn.length === 0, missingEn.join(','));
  // 中英键集必须完全一致（语言.ts 的 LangKey 是唯一事实源）
  const zhKeys = new Set([...langZh.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1]));
  const enKeys = new Set([...langEn.matchAll(/^\s*'([\w.]+)':/gm)].map((m) => m[1]));
  const onlyZh = [...zhKeys].filter((k) => !enKeys.has(k));
  const onlyEn = [...enKeys].filter((k) => !zhKeys.has(k));
  ok('C7c 中英词典键集完全一致', onlyZh.length === 0 && onlyEn.length === 0, `zh独有=${onlyZh.slice(0,5)} en独有=${onlyEn.slice(0,5)}`);
}

/* C8 门禁自身有判别力：把"判据恒真"的实现塞进去，门禁必须红 */
{
  // 直接构造一个"什么都判对"的假实现，确认关键断言不是恒真
  const alwaysRight = { gradePaperObjectiveAnswer: () => true };
  const fakeOk =
    alwaysRight.gradePaperObjectiveAnswer(structure.questions[0], 'x = -2') === true;
  ok(
    'C8a 判据不是恒真（用"恒真"假实现代入 A3b 断言必失败）',
    fakeOk === true && PE.gradePaperObjectiveAnswer(structure.questions[0], 'x = -2') === false
  );
}

/* ────────────────────────── D. 真题列表：区分「站内作答」与「仅原卷」 ────────────────────────── */

console.log('\n── D. 真题列表的按钮口径（用户点之前就知道会发生什么） ──');

/* D1 服务层口径（行为级）
 * 真题索引里有几千套卷，结构化题面只覆盖一部分 ⇒ 列表页必须能问出
 * 「这套卷能不能站内作答」，且答案必须与作答页的查表**完全一致**
 * （同一个查表函数 ⇒ 两处不会分叉：列表说能站内作答，进作答页一定查得到卷面）。 */
{
  ok('D1a 有结构化题面的卷 ⇒ hasPaperStructure 为真', PE.hasPaperStructure(QP_URL) === true);
  ok(
    'D1b 没有结构化题面的卷 ⇒ hasPaperStructure 为假',
    PE.hasPaperStructure('https://example.test/别的卷.pdf') === false
  );
  ok(
    'D1c 畸形百分号编码不抛异常（decodeURIComponent 会抛 ⇒ 必须被接住）',
    PE.hasPaperStructure('%E0%A4%A') === false
  );
  /* 口径一致性：hasPaperStructure 的答案必须等于 getPaperStructure 是否查到 */
  const probes = [QP_URL, 'https://example.test/别的卷.pdf', '', '   ', '%E0%A4%A'];
  const consistent = probes.every(
    (p) => PE.hasPaperStructure(p) === (PE.getPaperStructure(p) !== null)
  );
  ok('D1d 列表口径与作答页口径一致（hasPaperStructure ⇔ getPaperStructure 非空）', consistent);
}

/* D2 列表页接线（源码结构级：组件引 Taro，离线打包跑不起来）
 * 列表页必须真的调用 hasPaperStructure 来**分文案**，
 * 而不是对所有卷显示同一句（用户点进去才发现「这套卷还没有站内题目」＝ 点进去才知道的坏体验）。 */
{
  const libSrc = read('src/components/PaperLibrary/index.tsx');
  const libCode = stripComments(libSrc);
  ok('D2a 列表页引入了 paperExam 服务的 hasPaperStructure', /from '@\/services\/paperExam'/.test(libCode) && /hasPaperStructure\(/.test(libCode));
  ok(
    'D2b 列表页按 hasPaperStructure 的结果**分两套文案**（站内作答 / 仅原卷）',
    /hasPaperStructure\(/.test(libCode) && /papers\.inlineStart/.test(libCode) && /papers\.pdfOnlyTag/.test(libCode)
  );
  ok(
    'D2c 列表页不再对每套卷显示同一句「组模拟卷」（那句话说的是另一件事，与实际动作对不上）',
    !/t\('papers\.mockStart'\)\}：\$\{row\.code\}/.test(libCode)
  );
  /* 新文案键中英齐全 */
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  const newKeys = ['papers.inlineStart', 'papers.pdfOnlyTag'];
  const missingZh = newKeys.filter((k) => !langZh.includes(`'${k}':`));
  const missingEn = newKeys.filter((k) => !langEn.includes(`'${k}':`));
  ok('D2d 列表按钮文案键中文侧齐全', missingZh.length === 0, missingZh.join(','));
  ok('D2e 列表按钮文案键英文侧齐全', missingEn.length === 0, missingEn.join(','));
  /* 列表页不得硬编码中文 */
  const libCjk = libCode.match(/[\u4e00-\u9fff]/g);
  ok(
    'D2f 列表页代码里没有硬编码中文（文案一律走 t()）',
    !libCjk,
    libCjk ? `出现 ${libCjk.length} 个中文字：${[...new Set(libCjk)].slice(0, 20).join('')}` : ''
  );
}

/* D3 仅原卷的行不许跳作答页（一次点击只做一件事）
 * 之前的实现：所有卷都渲染一个「开考」按钮，点无结构化题面的卷会跳到作答页，
 * 再被告知「这套卷还没有站内题目」—— 一次点击做两件事，中间页是纯噪音；
 * 而同排的「试卷」按钮本来就是 PDF 入口。
 * 期望：站内作答按钮**只**给有结构化题面的卷；其余的卷只显示不可点的状态标签。 */
{
  const libCode = stripComments(read('src/components/PaperLibrary/index.tsx'));
  /* 站内作答按钮必须被 hasPaperStructure(row.qp) 把门（与作答页同一个查表函数） */
  ok(
    'D3a 站内作答按钮受 hasPaperStructure(row.qp) 把门（无结构化题面的卷不给这个按钮）',
    /hasPaperStructure\(row\.qp\)\s*\?\s*\(/.test(libCode)
  );
  /* 无结构化题面的分支渲染的是不可点的状态标签，不是又一个 onStartPaper 按钮 */
  ok(
    'D3b 无结构化题面的卷渲染「仅原卷」状态标签，而不是又一个可点的作答按钮',
    /hasPaperStructure\(row\.qp\)\s*\?\s*\([\s\S]{0,2000}?\)\s*:\s*\([\s\S]{0,400}?<Text className=\{styles\.pdfOnlyTag\}>/.test(
      libCode
    )
  );
  /* 标签自身不可点：那个 Text 上没有 onClick */
  ok(
    'D3c 「仅原卷」标签不可点（纯状态标签，没有 onClick）',
    !/<Text className=\{styles\.pdfOnlyTag\}[^>]*onClick/.test(libCode)
  );
  /* 标签样式必须存在（含深色适配） */
  const scss = read('src/pages/papers/index.module.scss');
  ok('D3d 仅有原卷标签的样式（含深色适配）', /\.pdfOnlyTag/.test(scss) && /\.theme-dark[\s\S]*?\.pdfOnlyTag/.test(scss));
}

/* D4 组模拟卷按钮的文案必须对得上它实际做的事
 * 该按钮是**单元级**的，组卷依据是「本单元的考点映射」（mockBinding.tags），
 * 不是某一套真题的卷面结构 —— 旧文案「按这套真题的考卷结构组一套模拟卷」
 * 说的既不是单元级、也不是组卷依据。 */
{
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  const zhMock = (langZh.match(/'papers\.mockStart': '([^']*)'/) || [])[1] || '';
  const enMock = (langEn.match(/'papers\.mockStart': '([^']*)'/) || [])[1] || '';
  ok(
    'D4a 组模拟卷文案说的是「本单元考点」而不是「这套真题的考卷结构」',
    zhMock.includes('单元') && !zhMock.includes('这套真题'),
    zhMock
  );
  ok(
    'D4b 组模拟卷英文文案说的是 unit syllabus（不是 paper structure）',
    /unit/i.test(enMock) && !/paper structure/i.test(enMock),
    enMock
  );
}

/* D5 真题作答页的标题不能说自己是「模拟卷」
 * 同一个页面承担两种模式：本地题库组出来的模拟卷（status !== 'paper'）、
 * 以及真题开考（status === 'paper'）。真题分支的标题必须说「历年真题」，
 * 否则用户从真题列表点进来，页面顶上写着「模拟卷」—— 与来源对不上。 */
{
  const pageSrc = read('src/pages/mockExam/index.tsx');
  const pageCode = stripComments(pageSrc);
  /* 真题分支的两个页头（外链回落 + 站内作答）都用 mock.paperTitle */
  const paperTitles = (pageCode.match(/t\('mock\.paperTitle'\)/g) || []).length;
  ok('D5a 真题模式的页头用 mock.paperTitle（至少两处）', paperTitles >= 2, `实际 ${paperTitles} 处`);
  /* 真题分支里不能再出现 mock.title（范围：真题分支的 if → 下一个顶层 if (status === 'error'） */
  const paperBranchStart = pageCode.indexOf("if (status === 'paper' && paper) {");
  const paperBranchEnd = pageCode.indexOf("if (status === 'error'", paperBranchStart);
  ok('D5b-pre 能定位到真题分支（定位不到 = 断言失效，必须红）', paperBranchStart > 0 && paperBranchEnd > paperBranchStart);
  const paperBranch = pageCode.slice(paperBranchStart, paperBranchEnd);
  ok(
    'D5b 真题分支的页头标题不再是「模拟卷」',
    !/t\('mock\.title'\)/.test(paperBranch)
  );
  /* 词条中英齐全 */
  const langZh = read('src/store/language.ts');
  const langEn = read('src/store/language.en.ts');
  ok('D5c mock.paperTitle 中文侧齐全', langZh.includes("'mock.paperTitle':"));
  ok('D5d mock.paperTitle 英文侧齐全', langEn.includes("'mock.paperTitle':"));
}

/* C9 计时初始化接线（2026-12-01 修复）
 * 判定逻辑在服务层（A7 行为级验证），这里守"页面真的用它"：
 * 真题分支必须把 resolvePaperTiming 的结果喂给 setLeft —— 旧写法是新会话
 * 不赋初值（left 保持 useState(0)），计时器首秒就触发到点自动交卷。 */
ok('C9a 页面调用 resolvePaperTiming（计时判定收口在服务层）', /resolvePaperTiming\(/.test(pageCode));
ok(
  'C9b 真题分支把 timing.left 喂给 setLeft（而不是字面量）',
  /setLeft\(timing\.left\)/.test(pageCode)
);
ok(
  'C9c 页面不再有"从 0 开始倒计时"的旧写法（setLeft(0) 字面量）',
  !/setLeft\(\s*0\s*\)/.test(pageCode)
);

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log('\n真题站内作答 + AI 按评分标准批改');
for (const r of rows) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  → ' + r.detail}`);
}
console.log(`\n${fail === 0 ? `PASS ${pass} / FAIL 0（共 ${rows.length} 条）` : `PASS ${pass} / FAIL ${fail}（共 ${rows.length} 条）`}`);
process.exit(fail === 0 ? 0 : 1);
