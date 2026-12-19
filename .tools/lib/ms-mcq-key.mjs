#!/usr/bin/env node
/**
 * ms-mcq-key.mjs —— 官方 ms 的**客观题答案键表**版式（纯函数）。
 *
 * ## 为什么要有这个版式（2026-12-18 实测）
 *
 * 已有的版式都假设「Marks 列里印着分值」：
 *   · `ms-mark-points.mjs`：四列表 `Question｜Answer｜Marks｜Guidance`；
 *   · `ms-line-marks.mjs`：Marks 列里是每行分值（裸数字）；
 *   · `ms-old-style.mjs`：老卷（可能无列头、给分码 / 方括号 / 裸数字）。
 *
 * 但**客观题卷的 ms 只有一张答案键表**（实测 0610/12 m15、0625/12 m16）：
 *
 *     Question   Question        ← 表头**占三行**（Question / Key / Number）
 *     Key        Key
 *     Number     Number
 *     1      B        21     A
 *     2      C        22     D
 *     …
 *
 * ⇒ **没有 Marks 列**（每题固定 1 分），也没有 Answer/Guidance 列
 *   ⇒ 前三个解析器都读不到任何给分点 ⇒ 这族卷全部落在 `no-points-in-source`。
 *
 * ## 判据（可机器核对，不靠猜）
 *
 *   ① 表头存在：`question`（或 `qu`）+ `number`（或 `no`）+ `key`；
 *   ② 每个题号**恰有一个**答案字母；
 *   ③ 题号连续覆盖 `1..N`；
 *   ④ **题数 N == 封面声明的总分**（每题 1 分 ⇒ 这一条就是官方对账）。
 *
 * ⚠ 第 ④ 条是本族的**唯一对账依据**：没有它，「读到了 N 道题的答案」只是「读到了表」，
 *   不是「这份卷的总分对得上」⇒ 不许进可答题集合。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 表头词。 */
const H_QUESTION = /^(question|qu)$/i;
const H_NUMBER = /^(number|no\.?)$/i;
const H_KEY = /^key$/i;
/** 题号：1~999。 */
const Q_NO = /^\d{1,3}$/;
/** 答案字母：A~Z（单字母）。 */
const KEY_LETTER = /^[A-Za-z]$/;
/** 同一列的两个表头词（Question 与 Number）允许的中心差（pt）。 */
const HEADER_CLUSTER_TOL = 40;
/** 题号列 / 答案列的匹配半宽（pt）。 */
const COL_TOL = 32;

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

const centerOf = (w) => (Number(w.x0) + Number(w.x1)) / 2;

/**
 * 把一组中心 x 聚成列（容差内合并；按中心升序）。
 * @param {number[]} xs
 * @returns {number[]}
 */
function clusterXs(xs) {
  const sorted = [...xs].sort((a, b) => a - b);
  const out = [];
  for (const x of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && Math.abs(x - last) <= HEADER_CLUSTER_TOL) {
      /* 同一列的两个表头词（Question / Number）⇒ 取均值 */
      out[out.length - 1] = (last + x) / 2;
      continue;
    }
    out.push(x);
  }
  return out;
}

/**
 * 判定这份 ms 是不是「客观题答案键表」，并给出**列对**（题号列 ↔ 答案列）。
 *
 * @param {Array} lines
 * @returns {{kind:string, columns:Array<{questionX:number,keyX:number}>}|null}
 */
export function detectMcqKeyLayout(lines) {
  const all = Array.isArray(lines) ? lines.filter(Boolean) : [];
  const qXs = [];
  const kXs = [];
  let sawQuestion = false;
  let sawNumber = false;
  let sawKey = false;

  for (const l of all) {
    for (const w of wordsOf(l)) {
      const t = String(w.text || '').trim();
      if (!t) continue;
      if (H_QUESTION.test(t)) {
        qXs.push(centerOf(w));
        sawQuestion = true;
      } else if (H_NUMBER.test(t)) {
        qXs.push(centerOf(w));
        sawNumber = true;
      } else if (H_KEY.test(t)) {
        kXs.push(centerOf(w));
        sawKey = true;
      }
    }
  }
  if (!sawKey || (!sawQuestion && !sawNumber)) return null;

  const questionColumns = clusterXs(qXs);
  const keyColumns = clusterXs(kXs);
  if (!questionColumns.length || !keyColumns.length) return null;

  /* 每个题号列配**右边最近**的答案列（距离上限 250pt，超了就不是同一组列） */
  const columns = [];
  for (const qx of questionColumns) {
    let best = null;
    let bestD = Infinity;
    for (const kx of keyColumns) {
      const d = kx - qx;
      if (d <= 0 || d > 250) continue;
      if (d < bestD) {
        best = kx;
        bestD = d;
      }
    }
    if (best !== null) columns.push({ questionX: qx, keyX: best });
  }
  if (!columns.length) return null;
  return { kind: 'mcq-key', columns };
}

/**
 * 抽答案键表里的题目与答案（每题 1 分）。
 *
 * @param {Array} lines
 * @param {{columns:Array<{questionX:number,keyX:number}>}} layout
 * @returns {{parts:Array<{no:string,totalMark:number,points:Array}>, count:number, problems:Array<string>}}
 */
export function extractMcqKeyAnswers(lines, layout) {
  const all = Array.isArray(lines) ? lines.filter(Boolean) : [];
  const problems = [];
  const byNo = new Map();
  const columns = (layout && layout.columns) || [];

  for (const l of all) {
    const ws = wordsOf(l);
    if (!ws.length) continue;
    for (const col of columns) {
      const noWord = ws.find((w) => Q_NO.test(String(w.text || '').trim()) && Math.abs(centerOf(w) - col.questionX) <= COL_TOL);
      if (!noWord) continue;
      const keyWord = ws.find(
        (w) => KEY_LETTER.test(String(w.text || '').trim()) && Math.abs(centerOf(w) - col.keyX) <= COL_TOL
      );
      if (!keyWord) continue;
      const no = String(noWord.text || '').trim();
      const letter = String(keyWord.text || '').trim().toUpperCase();
      if (byNo.has(no)) continue; /* 同一题号重复（两列都命中）⇒ 取第一次 */
      byNo.set(no, {
        no,
        totalMark: 1,
        /* ⚠ 字段形状与站内既有约定对齐：`paperStructures.markScheme.points` 用
         *   `{code, mark, text}`；`ms-mark-points` 用 `{code, mark, answer}` ⇒ 两个都给。 */
        points: [{ code: `ANS${letter}`, mark: 1, answer: letter, text: `Answer: ${letter}` }]
      });
    }
  }

  const parts = [...byNo.values()].sort((a, b) => Number(a.no) - Number(b.no));
  if (!parts.length) problems.push('答案键表里没读到任何「题号 + 答案字母」');
  return { parts, count: parts.length, problems };
}

/**
 * 客观题答案键表的**卷级对账**（共享纯函数，门禁直接调用）。
 *
 * 判据：题号必须**连续覆盖 1..N**，且 **N == 封面声明的总分**（每题 1 分）。
 *
 * @param {{parts:Array<{no:string}>, count:number}} extracted
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, problems:string[], count:number, declared:number|null}}
 */
export function checkMcqKeyTotal(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const parts = (extracted && extracted.parts) || [];
  const count = parts.length;
  const problems = [];

  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else if (count !== declared) {
    problems.push(`答案键表题数 ${count} ≠ 封面总分 ${declared}（每题 1 分）`);
  }

  /* 题号必须连续覆盖 1..N（缺号/重号 ⇒ 表没读全） */
  const nos = parts.map((p) => Number(p.no)).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  const expected = nos.length ? nos[nos.length - 1] : 0;
  const seen = new Set(nos);
  for (let i = 1; i <= expected; i += 1) {
    if (!seen.has(i)) {
      problems.push(`答案键表缺题号 ${i}`);
      break;
    }
  }

  return { ok: problems.length === 0, problems, count, declared };
}

export default {
  detectMcqKeyLayout,
  extractMcqKeyAnswers,
  checkMcqKeyTotal
};
