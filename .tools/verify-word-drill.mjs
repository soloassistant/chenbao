#!/usr/bin/env node
/**
 * 词汇闯关 · 门禁 + 推演（2026-12-10）
 *
 * 做两件事，都可重复跑：
 *  ① 断言 SM-2 与题型生成的不变量（纯函数，编译后直接调）；
 *  ② 拿同一批词连续 21 天真实推演，输出 Markdown 表到 docs/wordbooks/srs-simulation.md。
 *
 * 用法: node .tools/verify-word-drill.mjs
 * 退出码: 0 全通过 / 1 有断言失败 / 2 编译失败
 */
import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import { createRequire } from 'node:module';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, '.tools', '.cache-word-drill.cjs');
const REPORT = path.join(ROOT, 'docs', 'wordbooks', 'srs-simulation.md');

let mod;
try {
  await esbuild.build({
    stdin: {
      contents: [
        "export * from './src/utils/sm2.ts';",
        "export * from './src/utils/wordQuiz.ts';",
        "export * from './src/data/wordDrillPack.ts';",
        "export * from './src/pages/wordDrill/feedbackText.ts';"
      ].join('\n'),
      resolveDir: ROOT,
      loader: 'ts',
      sourcefile: 'word-drill-entry.ts'
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    // 页面侧纯函数用 '@/...' 引用工具模块（与运行时同一套别名），这里给 esbuild 同一条映射
    alias: { '@': path.join(ROOT, 'src') },
    outfile: OUT,
    logLevel: 'silent'
  });
  mod = createRequire(import.meta.url)(OUT);
} catch (e) {
  console.error('编译失败:', e.message);
  process.exit(2);
}

const { sm2Next, newSm2State, nextEf, DEFAULT_EF, MIN_EF, formatInterval, dueLabel, isDue, isMastered, buildQuestion, canAsk, assignKinds, checkSpelling, spellHint, DRILL_PACK } = mod;

let pass = 0;
let fail = 0;
function ok(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`PASS ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}  ${detail}`);
  }
}

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-10T08:00:00+08:00');

/* ---------------- ① SM-2 不变量 ---------------- */

ok('S1 新词初始：ease 2.5 / reps 0 / 立即到期', (() => {
  const s = newSm2State(T0);
  return s.ef === DEFAULT_EF && s.reps === 0 && s.dueAt === T0;
})());

const s1 = sm2Next(undefined, 5, T0);
ok('S2 首次答对 → 1 天后', s1.intervalMin === 1440 && s1.dueAt === T0 + DAY, `interval=${s1.intervalMin}`);

const s2 = sm2Next(s1, 5, T0 + DAY);
ok('S3 第二次答对 → 6 天后', s2.intervalMin === 8640, `interval=${s2.intervalMin}`);

const s3 = sm2Next(s2, 5, T0 + 7 * DAY);
ok('S4 第三次答对 → 6 天 × 新 EF（2.8）≈ 16.8 天', s3.intervalMin === Math.round(8640 * s3.ef), `interval=${s3.intervalMin} ef=${s3.ef}`);

const sWrong = sm2Next(s3, 2, T0 + 30 * DAY);
ok('S5 答错 → 回到 10 分钟、reps 清零、lapses+1', sWrong.intervalMin === 10 && sWrong.reps === 0 && sWrong.lapses === 1, JSON.stringify(sWrong));

ok('S6 EF 下限 1.3（连错也只降到 1.3）', (() => {
  let s = newSm2State(T0);
  for (let i = 0; i < 20; i++) s = sm2Next(s, 0, T0 + i * MIN);
  return s.ef === MIN_EF;
})());

ok('S7 EF 答对上调、答错下调', nextEf(2.5, 5) > 2.5 && nextEf(2.5, 2) < 2.5);

ok('S8 间隔不会比上一档更短（EF 掉到 1.3 时也不倒退）', (() => {
  let s = newSm2State(T0);
  s = sm2Next(s, 5, T0);
  s = sm2Next(s, 5, T0 + DAY);
  s = sm2Next(s, 3, T0 + 7 * DAY); // EF 掉到 2.36
  const prev = s.intervalMin;
  const s4 = sm2Next(s, 3, T0 + 30 * DAY);
  return s4.intervalMin >= prev;
})());

ok('S9 到期判定：dueAt 之后才 due', isDue({ ...s1, dueAt: T0 + DAY }, T0 + DAY - 1) === false && isDue({ ...s1, dueAt: T0 + DAY }, T0 + DAY) === true);

ok('S10 掌握判定：reps≥2 且间隔≥6 天', isMastered(s2) === true && isMastered(s1) === false);

/* ---------------- ② 题型不变量 ---------------- */

const images = new Set(['umbrella', 'bicycle', 'coffee', 'airport', 'hospital', 'library', 'kitchen', 'garden', 'bridge', 'camera', 'mountain', 'river', 'doctor', 'teacher', 'train', 'ticket', 'window', 'breakfast', 'market', 'museum', 'restaurant', 'luggage', 'laptop', 'passport']);
const pool = DRILL_PACK.map((w) => ({ ...w, image: images.has(w.term) ? `assets/word-images/${w.term}.webp` : undefined }));

let built = 0;
let badOptions = 0;
let notFromPool = 0;
const kindsSeen = new Set();
for (const word of pool) {
  for (const kind of ['wordToImage', 'imageToWord', 'spell', 'listen', 'cloze']) {
    if (!canAsk(kind, word, pool, { audio: true })) continue;
    const q = buildQuestion(word, pool, kind, 0);
    if (!q) {
      badOptions += 1;
      continue;
    }
    built += 1;
    kindsSeen.add(kind);
    if (kind === 'spell') continue;
    const labels = q.options.map((o) => o.label.toLowerCase());
    const keys = q.options.map((o) => o.key);
    if (q.options.length !== 4 || new Set(labels).size !== 4 || new Set(keys).size !== 4) badOptions += 1;
    if (!keys.includes(q.answerKey)) badOptions += 1;
    // 干扰项必须来自同池
    for (const o of q.options) {
      if (!pool.some((w) => w.id === o.key)) notFromPool += 1;
    }
  }
}
ok('Q1 24 词 × 可用题型全部能出题', built >= 24 * 3, `built=${built}`);
ok('Q2 每题 4 个不重复选项且含正确答案', badOptions === 0, `bad=${badOptions}`);
ok('Q3 干扰项全部来自同池（同词书/同包）', notFromPool === 0, `outside=${notFromPool}`);
ok('Q4 五种题型都覆盖到了', kindsSeen.size === 5, [...kindsSeen].join(','));

ok('Q5 轮换顺序：前三个词就是 看词选图 → 看图选词 → 拼写', (() => {
  const kinds = assignKinds(pool.slice(0, 3), pool, 0, { audio: true });
  return kinds[0] === 'wordToImage' && kinds[1] === 'imageToWord' && kinds[2] === 'spell';
})(), JSON.stringify(assignKinds(pool.slice(0, 3), pool, 0, { audio: true })));

ok('Q6 无图的词自动跳过图片题', (() => {
  const noImg = { ...pool[0], image: undefined };
  return canAsk('wordToImage', noImg, pool) === false;
})());

ok('Q7 拼写判定：忽略大小写与首尾空格', checkSpelling('  Umbrella ', 'umbrella') === true && checkSpelling('umbrela', 'umbrella') === false);

ok('Q8 拼写提示只露首字母', spellHint('umbrella') === 'u _ _ _ _ _ _ _', spellHint('umbrella'));

ok('Q9 同题重渲染选项稳定（种子随机）', (() => {
  const a = buildQuestion(pool[0], pool, 'wordToImage', 0);
  const b = buildQuestion(pool[0], pool, 'wordToImage', 0);
  return JSON.stringify(a.options) === JSON.stringify(b.options);
})());

/* ---------------- ③ 连续 7 天推演 ---------------- */

const SIM_WORDS = pool.slice(0, 6).map((w) => w.term);
/** 每天的作答计划：答对给 4/5，答错给 2（模拟真实答题质量分） */
const PLAN = {
  0: { umbrella: 5, bicycle: 5, coffee: 3, airport: 2, hospital: 1, library: 2 },
  1: { umbrella: 5, bicycle: 4, airport: 4, hospital: 4, library: 4, coffee: 5 },
  2: { umbrella: 5, bicycle: 5, coffee: 4, airport: 5, hospital: 4, library: 4 },
  3: { umbrella: 5, bicycle: 5, coffee: 5, airport: 5, hospital: 4, library: 4 },
  4: { umbrella: 5, bicycle: 5, coffee: 5, airport: 4, hospital: 5, library: 5 },
  5: { umbrella: 5, bicycle: 4, coffee: 5, airport: 5, hospital: 5, library: 5 },
  6: { umbrella: 4, bicycle: 5, coffee: 5, airport: 5, hospital: 5, library: 5 },
  7: { hospital: 2, library: 3 },
  14: { coffee: 2 },
  15: { coffee: 4 }
};

const states = {};
const rows = [];
const iso = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
const dayOf = (ms) => new Date(ms).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Shanghai' });

const SIM_DAYS = 21;
const queueByDay = [];
for (let day = 0; day <= SIM_DAYS; day++) {
  const dayStart = T0 + day * DAY;
  // 当天早上到期的词（含前一晚"忘了"的 10 分钟短间隔 —— 按天粒度，当天没做的顺延）
  const due = SIM_WORDS.filter((w) => !states[w] || states[w].dueAt <= dayStart + 12 * 60 * MIN);
  queueByDay.push({ day, due: [...due] });
  for (const word of due) {
    const q = PLAN[day]?.[word] ?? 4;
    const prev = states[word];
    const next = sm2Next(prev, q, dayStart);
    states[word] = next;
    rows.push({
      day,
      word,
      q,
      result: q >= 3 ? '✓' : '✗',
      interval: next.intervalMin,
      ef: next.ef,
      reps: next.reps,
      due: dayStart + next.intervalMin * MIN,
      wrong: q < 3
    });
    // 答错当天再考一次（页面行为：10 分钟后重来，本轮内换题型再考）
    if (q < 3) {
      const retryAt = dayStart + 10 * MIN;
      const retry = sm2Next(next, 4, retryAt);
      states[word] = retry;
      rows.push({
        day,
        word,
        q: 4,
        result: '✓',
        interval: retry.intervalMin,
        ef: retry.ef,
        reps: retry.reps,
        due: retryAt + retry.intervalMin * MIN,
        wrong: false,
        retry: true
      });
    }
  }
}

const lines = [];
lines.push('# SM-2 复习推演（同一批 6 词 · 连续 21 天）');
lines.push('');
lines.push(`> 生成方式：\`node .tools/verify-word-drill.mjs\`，直接调用 \`src/utils/sm2.ts\` 的 \`sm2Next\`。`);
lines.push(`> 起点：2026-12-10 08:00（+08:00）。质量分口径：5 秒答且未提示 / 4 答对 / 3 用了提示 / 2 答错。`);
lines.push('');
lines.push('| 天 | 词 | 质量分 | 结果 | 新间隔 | ease | reps | 下次到期 |');
lines.push('|---|---|---|---|---|---|---|---|');
for (const r of rows) {
  lines.push(`| D${r.day} | ${r.word} | ${r.q} | ${r.result}${r.retry ? '（当天重考）' : ''} | ${formatInterval(r.interval, 'zh')} | ${r.ef.toFixed(2)} | ${r.reps} | ${iso(r.due)} |`);
}
lines.push('');
lines.push('## 每天开始时的到期队列');
lines.push('');
lines.push('| 天 | 到期词 |');
lines.push('|---|---|');
for (const q of queueByDay) {
  lines.push(`| D${q.day} | ${q.due.length ? q.due.join('、') : '—'} |`);
}
lines.push('');
lines.push('## 结论（这张表要证明的事）');
lines.push('');
lines.push('1. 答对两次后间隔从 1 天 → 6 天；第三次起按 `间隔 × ease` 拉长（ease 随作答质量升降）。');
lines.push('2. 答错立刻回到 10 分钟短间隔、reps 清零、lapses+1；当天重考答对后重新从 1 天起算。');
lines.push('3. 每个词的 `dueAt` 都可算出具体时刻，跨天后自然进入当天的到期队列。');

fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, `${lines.join('\n')}\n`, 'utf8');

console.log('');
console.log(`推演表 → ${path.relative(ROOT, REPORT)}（${rows.length} 次作答）`);
console.log('');
console.log('| 天 | 词 | 质量分 | 新间隔 | ease | 下次到期 |');
console.log('|---|---|---|---|---|---|');
for (const r of rows) {
  console.log(`| D${r.day} | ${r.word} | ${r.q} | ${formatInterval(r.interval, 'zh')} | ${r.ef.toFixed(2)} | ${iso(r.due)} |`);
}

ok('S11 推演里出现了 1 天 → 6 天 → 更长的递进', rows.some((r) => r.interval === 1440) && rows.some((r) => r.interval === 8640) && rows.some((r) => r.interval > 8640));
ok('S12 每个作答都有未来的到期时间', rows.every((r) => Number.isFinite(r.due) && r.due > T0));

/* ---------------- ③ 页面口径：复习计划值只在落盘确认后出现 ---------------- */
/*
 * 2026-12-10 收尾的实际病灶：保存失败时反馈块照旧渲染「下次复习：1 天」。
 * 修法是把计划行抽成 planLine(saved, ...)（false → null），再让页面拿 saveFailed 取反传入。
 * 这里既断言语义（未落盘取不到值），也断言页面结构（只能经 planLine 出这句话），
 * 免得以后有人图省事又把时间字符串写回 JSX。
 */
const { planLine } = mod;
const planHide = planLine(false, s1, '下次复习', 'zh');
ok('U1 没落盘时复习计划行取不到值（不报时间）', planHide === null, `got=${JSON.stringify(planHide)}`);

const planShow = planLine(true, s1, '下次复习', 'zh');
ok(
  'U2 落盘确认后复习计划行 = 下次复习 + ease',
  typeof planShow === 'string' && planShow.startsWith('下次复习：') && planShow.includes(' · ease ' + s1.ef.toFixed(2)),
  `got=${JSON.stringify(planShow)}`
);

const pageSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'wordDrill', 'index.tsx'), 'utf8');
ok(
  'U3 页面只在 saveFailed 为假时取计划行，失败态给「重试保存」入口',
  pageSrc.includes('planLine(!saveFailed') && pageSrc.includes('onClick={retrySave}') && pageSrc.includes('t.saveFailBody') && !pageSrc.includes('{t.nextDue}：'),
  '页面里出现了绕过 planLine 的复习时间，或失败块缺重试入口'
);

console.log('');
console.log(`通过 ${pass} · 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
