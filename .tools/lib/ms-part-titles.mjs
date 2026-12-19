#!/usr/bin/env node
/**
 * ms-part-titles.mjs —— 官方 ms 的 **Part 明写满分**形态（共享纯函数）。
 *
 * ## 它解决什么（2026-12-19 实测）
 *
 * 有一族卷的官方 ms **既没有 `Question/Answer/Marks` 表头，也没有逐点分值**，
 * 而是把**每个 Part 的满分直接印在标题里**：
 *
 *     Part (a) – Commentary (maximum 15 marks)
 *     Part (b) – Directed Writing (maximum 10 marks)
 *
 * ⇒ 前面所有解析器（给分码 / 每行分值 / 答案表 / 方括号 / 官方总分 / 等级档）
 *   都读不到任何分值 ⇒ 整族落在缺口里（实测 8693/11–13、9093/11–13 共 57 份）。
 *
 * ## 判据（全部从 ms 推出，官方总分对账兜底）
 *
 * ① **Part 明细**：`Part (x) – … (maximum N marks)` ⇒ 每个 Part 的官方满分 N；
 * ② **每题满分** P = Σ(各 Part 满分)（官方口径：一道题 = 若干 Part）；
 * ③ **题数** N：
 *   · **明写**：`Candidates answer two questions` ⇒ 2；
 *   · **反推**：`Each answer is marked out of a total of 25` ⇒ N = 封面总分 ÷ 25（必须整除）；
 * ④ **对账**：P × N == 封面声明的总分 ⇒ 才放行（**整题形态**：官方没逐点给分 ⇒ 整题一个给分点）。
 *
 * ⚠ **判据没有放松**：满分来自官方明写的 Part，题数来自官方明写（或官方每题分值反推），
 *   最后必须与**封面官方总分**严格相等。
 *
 * ⚠ **单元标签用顺序号**（`1`…`N`）：实测这族 ms 里**没有任何题号**
 *   （`Question N` / `Passage N` 一个都没有）⇒ 只能按官方顺序编号；
 *   顺序即与题面（qp）的题序对应。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** Part 标题：`Part (a) – Commentary (maximum 15 marks)`。 */
export const PART_TITLE_RE = /^Part\s*\(([a-z])\)\s*[–—-]?\s*.*?\(maximum\s+(\d{1,3})\s*marks?\)/i;
/** 明写题数：`Candidates answer two questions` / `answer one question`。 */
export const ANSWER_COUNT_RE = /Candidates?\s+answer\s+(one|two|three|four|five|\d)\s+questions?/i;
/** 每题官方分值：`Each answer is marked out of a total of 25.` */
export const EACH_OUT_RE = /Each\s+(?:answer|question|piece\s+of\s+writing)\s+is\s+marked\s+out\s+of\s+(?:a\s+total\s+of\s+)?(\d{1,3})/i;

/** 英文数字词 ⇒ 数字。 */
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };

/**
 * 抽「Part 明写满分」形态（纯函数；不读文件）。
 *
 * @param {Array} lines ms 的行序列
 * @returns {{parts:Array<{label:string,max:number}>, perQuestion:number,
 *            answerCount:number|null, eachOut:number|null, problems:string[]}}
 *   · `parts` = 每个 Part 的官方满分（按出现顺序）；
 *   · `perQuestion` = Σ(各 Part 满分) = 一道题的官方满分；
 *   · `answerCount` = ms **明写**的题数（读不到 ⇒ null）；
 *   · `eachOut` = ms **明写**的「每题满分」（读不到 ⇒ null）。
 */
export function extractPartTitles(lines) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const parts = [];
  let answerCount = null;
  /** 官方「每题满分」的**全部**出现（同一份 ms 里可能有多句，逐个都要与封面自洽）。 */
  const eachOuts = [];

  for (const line of all) {
    const text = String(line.text || '').trim();
    if (!text) continue;

    const m = PART_TITLE_RE.exec(text);
    if (m) {
      const max = Number(m[2]);
      if (Number.isFinite(max) && max > 0) {
        parts.push({ label: `Part (${m[1].toLowerCase()})`, max });
      }
      continue;
    }

    if (answerCount === null) {
      const ma = ANSWER_COUNT_RE.exec(text);
      if (ma) {
        const n = COUNT_WORDS[String(ma[1]).toLowerCase()] ?? Number(ma[1]);
        if (Number.isFinite(n) && n > 0) answerCount = n;
      }
    }
    const me = EACH_OUT_RE.exec(text);
    if (me) {
      const n = Number(me[1]);
      if (Number.isFinite(n) && n > 0 && !eachOuts.includes(n)) eachOuts.push(n);
    }
  }

  if (!parts.length) problems.push('没读到任何 `Part (x) … (maximum N marks)` 标题');
  const perQuestion = parts.reduce((a, p) => a + p.max, 0);
  if (parts.length && perQuestion <= 0) problems.push('Part 满分合计 ≤ 0');

  return { parts, perQuestion, answerCount, eachOut: eachOuts[0] ?? null, eachOuts, problems };
}

/**
 * 卷级对账（**共享纯函数**；门禁与抽取器共用同一份实现）。
 *
 * 判据：
 *   ① 题数 N = ms **明写**的题数；若没有明写，则用**官方每题分值**反推
 *      （N = 封面总分 ÷ eachOut，必须整除）；
 *   ② **对账**：每题满分 P × 题数 N == 封面声明的总分；
 *   ③ 若两者都有（明写题数 + 每题分值）⇒ 必须**互相一致**（N × eachOut == 封面）。
 *
 * @param {{parts:Array, perQuestion:number, answerCount:number|null, eachOut:number|null}} ext
 * @param {number|null} declaredTotal 封面官方总分
 * @returns {{ok:boolean, count:number|null, sum:number, problems:string[]}}
 */
export function checkPartTitleTotals(ext, declaredTotal) {
  const problems = [];
  const declared = Number(declaredTotal);
  const parts = Array.isArray(ext?.parts) ? ext.parts : [];
  const perQuestion = Number(ext?.perQuestion) || 0;
  const answerCount = Number.isFinite(Number(ext?.answerCount)) && Number(ext.answerCount) > 0 ? Number(ext.answerCount) : null;
  /** 官方「每题满分」的全部出现（可能有多句，逐个都要自洽）。 */
  const eachOuts = Array.isArray(ext?.eachOuts)
    ? ext.eachOuts.filter((n) => Number.isFinite(Number(n)) && Number(n) > 0).map(Number)
    : (Number.isFinite(Number(ext?.eachOut)) && Number(ext.eachOut) > 0 ? [Number(ext.eachOut)] : []);
  const eachOut = eachOuts.length ? eachOuts[0] : null;

  if (!parts.length) {
    problems.push('没读到 Part 明细');
    return { ok: false, count: null, sum: 0, problems };
  }
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
    return { ok: false, count: null, sum: 0, problems };
  }

  /* 题数：明写优先；否则用官方每题分值反推（必须整除） */
  let count = answerCount;
  if (count === null && eachOut !== null && declared % eachOut === 0) count = declared / eachOut;
  if (count === null) {
    problems.push('题数读不到（既没明写，也没给出可反推的每题分值）');
    return { ok: false, count: null, sum: 0, problems };
  }

  /* 明写题数与官方每题分值必须互相一致（**每一个**出现都要自洽） */
  if (answerCount !== null && eachOuts.length) {
    const bad = eachOuts.filter((v) => answerCount * v !== declared);
    if (bad.length) {
      problems.push(`明写题数 ${answerCount} × 每题 ${bad.join('/')} 分 ≠ 封面总分 ${declared}`);
      return { ok: false, count, sum: 0, problems };
    }
  }
  /* 每题满分 P 必须与官方「每题分值」一致（若官方明写了） */
  if (eachOuts.length && !eachOuts.includes(perQuestion)) {
    problems.push(`每题满分（Σ 各 Part = ${perQuestion}）与官方每题分值 ${eachOuts.join('/')} 不一致`);
    return { ok: false, count, sum: 0, problems };
  }

  const sum = perQuestion * count;
  if (sum !== declared) {
    problems.push(`每题满分 ${perQuestion} × 题数 ${count} = ${sum} ≠ 封面总分 ${declared}`);
    return { ok: false, count, sum, problems };
  }
  return { ok: true, count, sum, problems: [] };
}

export default { PART_TITLE_RE, ANSWER_COUNT_RE, EACH_OUT_RE, extractPartTitles, checkPartTitleTotals };
