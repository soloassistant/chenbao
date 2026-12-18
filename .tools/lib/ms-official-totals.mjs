#!/usr/bin/env node
/**
 * ms-official-totals.mjs —— **官方总分三层对账**版式（纯函数）。
 *
 * ## 为什么要有第五个解析器（2026-12-19 实测）
 *
 * 已有四个解析器都假设「**官方总分 = 各小问给分点之和**」，但 CAIE 官方 ms 里
 * **官方总分其实有三层载体**，前两层现在被读错：
 *
 *   | 层 | 载体 | 实测样例 |
 *   |----|------|----------|
 *   | 卷级 | 封面 `Maximum Mark: N` | 所有卷 |
 *   | **大题级** | `Total: N` 行 | `Total: 13`（0610/w16/s31） |
 *   | 小问级 | Marks 列的裸数字 | `1(a) arthropods; 6`（同上） |
 *
 * ### 根因（实测 0610_w16_ms_31）
 *
 *   · Marks 列的裸数字 = **小问级**官方总分（1(a)=6、1(b)=3、1(c)=2 …）；
 *   · `Total: 13` 行 = **大题级**官方总分（= 1(a)+1(b)+1(c)+1(d)(i)+1(d)(ii) = 13）；
 *   · ⚠ `Total:` 标签与数字**都落在 Marks 列内** ⇒ 被当成**普通给分点重复累加**
 *     ⇒ Σ=160 = 2×80 ⇒ 整卷判负（实测 46 个小问全部读到分值，却因多算 80 分而不可答）。
 *
 * ### 另一个坑（实测 9709_m17_ms_12）
 *
 *   `Total:@366-394 4@460-465` —— 标签在**答案列**、数字在 Marks 列**右侧越界 2.3pt**
 *   （Marks 列右缘 = 表头 `Marks` 词 x1 + 12 = 462.7）⇒ 数字被切在列外 ⇒ 读不到。
 *
 * ⇒ 判据**不能依赖「数字在 Marks 列里」**，只能依赖「**`Total:` 标签后紧跟的数字**」。
 *
 * ## 判据（两级对账，官方口径优先）
 *
 *   ① `Total:` 行 = **大题级**官方总分（挂到它所在的**大题**，不是小问）；
 *   ② Marks 列裸数字 = **小问级**官方总分（= 该小问的给分点）；
 *   ③ **形态 `points`（逐点可答）**：Σ(小问给分点) == 封面总分
 *      且每个有官方 Total 的大题「各小问之和 == 该大题官方 Total」；
 *   ④ **形态 `question`（整题可答）**：读不到小问级分值，但每个大题都有官方 `Total: N`
 *      且 Σ(各大题官方 Total) == 封面总分 ⇒ 以「整题给分」进自评链路
 *      （客户端已有 `pointKind: 'single'` 形态：官方没逐点给分就整题一个给分点）。
 *
 * ⚠ 判据本身**没有放松**：官方总分对账仍然是唯一门槛，
 *   且比旧判据**更严**（多了一层「大题级」交叉核对）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { detectHeaderRepeated, detectHeaderStrict } from './ms-header.mjs';
import { splitPartTokens, mergePartTokens, modalCodeX } from './ms-old-style.mjs';
import { acceptPartChange } from './ms-bracket-inline.mjs';

/** 给分码（`M1` / `A1` / `B2` …）。 */
const CODE_MARK = /^\*?\(?([A-Z]{1,2})(\d)(?:,\d+,\d+)?\)?([Ff](?:[Tt])?)?$/;
/** 小问号（`1` / `1(a)` / `1(a)(i)`）。 */
const PART_NO = /^(\d{1,2})((?:\([a-z]+\))*)$/i;
/** `Total:` 标签词（`Total` / `Total:` / `[Total:` / `[Total:`）。 */
const TOTAL_LABEL_WORD = /^\[?\s*Total\s*:?\s*\]?$/i;
/** 跑页眉 / 页脚 / 版权 / 说明段落。 */
const NOISE = [
  /^©/,
  /Cambridge University Press/,
  /PUBLISHED/i,
  /Page\s+\d+\s+of\s+\d+/i,
  /Maximum Mark/i,
  /^\s*This mark scheme/i,
  /^\s*$/
];

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 一个词里的数字（`9` / `9]` / `[9]` / `13]` ⇒ 13）。
 *
 * ⚠ 官方把 `[Total: 9]` 印成**两个词**（`[Total:` 与 `9]`）⇒ 必须剥掉方括号。
 *
 * @param {string} word
 * @returns {number|null}
 */
export function numberInWord(word) {
  const m = /(\d{1,3})/.exec(String(word || ''));
  return m ? Number(m[1]) : null;
}

/**
 * 行内方括号分值（`[5]` / `[max 2]`）—— **排除** `[Total: N]`。
 *
 * ⚠ 实测（9700/s15/ms21）：小问级官方总分印成 `[5]` / `[max 2]`，在最右边的列。
 *
 * @param {string} text
 * @returns {number[]}
 */
export function bracketMarksOf(text) {
  const out = [];
  const re = /\[\s*(?!total\b)(?:max\s*)?(\d{1,2})\s*\]/gi;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0 && n <= 30) out.push(n);
  }
  return out;
}

/**
 * 小问号的大题号（`1(a)(i)` → `1`）。
 *
 * @param {string|null} no
 * @returns {string|null}
 */
export function majorOf(no) {
  const m = String(no || '').match(/^\d{1,2}/);
  return m ? m[0] : null;
}

/**
 * 一行里的「官方总分」：**`Total:` 标签后**紧邻**的那个词里的数字**。
 *
 * ⚠ **不看 x 坐标**（实测两种位置都出现过）：
 *   · 标签与数字**都在 Marks 列**（0610/w16/s31：`Total:@486-516 13@513-525`）；
 *   · 标签在答案列、数字在 Marks 列**右侧越界**（9709/m17/s12：`Total:@366-394 4@460-465`）。
 *
 * ⚠ **必须紧邻**（只看紧跟的那一个词）：
 *   官方正文里到处有 `Total internal reflection at hypotenuse…` 这种以 `Total` 开头的句子
 *   ⇒ 若往后找任意含数字的词，会把 `Total for question 5` 误当成官方总分 5。
 *   ⇒ 只认**紧跟的那个词**，且它必须含数字；否则这一行**不是**总分行（照常当普通行处理）。
 *
 * @param {Array} ws 一行的词
 * @returns {{total:number, labelIndex:number}|null}
 */
export function officialTotalOfRow(ws) {
  const list = Array.isArray(ws) ? ws : [];
  const labelIndex = list.findIndex((w) => TOTAL_LABEL_WORD.test(String(w.text || '')));
  if (labelIndex < 0) return null;
  if (labelIndex + 1 >= list.length) return null;
  const n = numberInWord(list[labelIndex + 1].text);
  if (n === null || n <= 0) return null;
  return { total: n, labelIndex };
}

/**
 * 抽「官方总分三层对账」版式（纯函数）。
 *
 * ## 小问级总分有两个载体（实测）
 *
 *   | 载体 | 实测样例 | 备注 |
 *   |------|----------|------|
 *   | Marks 列**裸数字** | `1(a) arthropods; 6`（0610/w16/s31） | 0610 族 |
 *   | 行内**方括号** | `[5]` / `[max 2]`（9700/s15/ms21） | 9700/9709 族 |
 *
 * ⚠ 二者**不混用**（同一份卷只用一种）⇒ 由 `opts.partMarkSource` 指定，
 *   **两个载体各做一个候选**，由**官方总分对账**择优（不许合并成一个启发式）。
 *
 * @param {Array} lines
 * @param {{headerMode?:string, marksLeftGap?:number, marksRightGap?:number,
 *          partMarkSource?:'column'|'bracket'}} [opts]
 * @returns {{parts:Array, questionTotals:Array, qTotalMap:Map, sumPoints:number,
 *            sumQuestionTotals:number, headerFound:boolean}}
 *   · `parts` = 小问（`{no, points:[{code,mark,answer}], totalMark}`）；
 *   · `questionTotals` = 大题级官方总分（`{question, total}`）；
 *   · `qTotalMap` = 大题号 → 官方总分（大题级）。
 */
export function extractOfficialTotals(lines, opts = {}) {
  const headerMode = opts.headerMode === 'shared' ? 'shared' : 'legacy';
  const marksLeftGap = Number.isFinite(Number(opts.marksLeftGap)) ? Number(opts.marksLeftGap) : 6;
  const marksRightGap = Number.isFinite(Number(opts.marksRightGap)) ? Number(opts.marksRightGap) : 12;
  /** 小问总分的载体：`column` = Marks 列裸数字；`bracket` = 行内方括号。 */
  const partMarkSource = opts.partMarkSource === 'bracket' ? 'bracket' : 'column';

  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const hdr =
    headerMode === 'shared'
      ? detectHeaderRepeated(all, { marksLeftGap, marksRightGap })
      : detectHeaderStrict(all, {
          questionRe: /^(question|qu)$/i,
          answerRe: /^answer$/i,
          marksRe: /^marks?$/i,
          answerLeftOffset: 4,
          marksLeftGap,
          marksRightGap,
          trim: true
        });

  const parts = [];
  const byNo = new Map();
  const questionTotals = [];
  const qTotalMap = new Map();
  let current = null;

  /* 无表头族：给分值列由**给分码的 x 众数**反推（与 old-style 同一把尺子）。 */
  const codeX = hdr ? null : modalCodeX(all);
  const win = codeX === null ? null : { left: codeX - 10, right: codeX + 34 };

  const start = hdr ? hdr.index + 1 : 0;
  for (let i = start; i < all.length; i += 1) {
    const line = all[i];
    const ws = wordsOf(line);
    if (!ws.length) continue;
    const text = String(line.text || ws.map((w) => w.text).join(' ')).trim();
    if (!text) continue;
    if (NOISE.some((re) => re.test(text))) continue;

    /* ① 官方总分行（**不是给分点**） */
    const off = officialTotalOfRow(ws);
    if (off) {
      const q = current ? majorOf(current.no) : null;
      if (q !== null) {
        questionTotals.push({ question: q, total: off.total });
        qTotalMap.set(q, (qTotalMap.get(q) || 0) + off.total);
      }
      continue;
    }

    /* ② 当前小问 */
    if (hdr) {
      const qWords = ws.filter((w) => w.x1 <= hdr.questionRight);
      const pw = qWords.find((w) => PART_NO.test(w.text.trim()));
      if (pw) {
        const no = pw.text.trim();
        if (!byNo.has(no)) {
          const p = { no, points: [], totalMark: null };
          byNo.set(no, p);
          parts.push(p);
        }
        current = byNo.get(no);
      }
    } else {
      /* 无表头：按行首小问号推进（复用 old-style 的切词 + 顺序约束口径） */
      const { tokens } = splitPartTokens(ws);
      if (tokens.length) {
        const merged = mergePartTokens(current ? current.no : null, tokens);
        if (acceptPartChange(current ? current.no : null, merged)) {
          if (!byNo.has(merged)) {
            const p = { no: merged, points: [], totalMark: null };
            byNo.set(merged, p);
            parts.push(p);
          }
          current = byNo.get(merged);
        }
      }
    }
    if (!current) continue;

    /* ③ 小问级官方总分（**只认本候选指定的那一个载体**） */
    const marks = [];
    if (partMarkSource === 'bracket') {
      for (const n of bracketMarksOf(text)) marks.push({ code: '', mark: n });
    } else if (hdr) {
      const mWords = ws.filter((w) => w.x0 >= hdr.marksLeft && w.x1 <= hdr.marksRight);
      for (const w of mWords) {
        const raw = String(w.text || '').trim();
        if (!/^\d{1,2}$/.test(raw)) continue;
        const n = Number(raw);
        if (n > 0 && n <= 30) marks.push({ code: '', mark: n });
      }
    } else if (win) {
      for (const w of ws) {
        if (w.x0 < win.left || w.x1 > win.right) continue;
        const raw = String(w.text || '').trim();
        if (!/^\d{1,2}$/.test(raw)) continue;
        const n = Number(raw);
        if (n > 0 && n <= 30) marks.push({ code: '', mark: n });
      }
    }
    if (!marks.length) continue;
    for (const m of marks) current.points.push({ ...m, answer: '' });
  }

  let sumPoints = 0;
  for (const p of parts) {
    p.totalMark = p.points.reduce((a, x) => a + (Number(x.mark) || 0), 0);
    sumPoints += p.totalMark;
  }
  const sumQuestionTotals = [...qTotalMap.values()].reduce((a, b) => a + b, 0);

  return {
    parts,
    questionTotals,
    qTotalMap,
    sumPoints,
    sumQuestionTotals,
    headerFound: !!hdr
  };
}

/**
 * 卷级对账（**共享纯函数**；门禁与抽取器共用同一份实现）。
 *
 * 判据两级：
 *   ① **形态 `points`（逐点可答）**：
 *      · Σ(小问给分点) == 封面声明的总分；
 *      · 每个有官方 Total 的大题：各小问给分点之和 == 该大题官方 Total；
 *      · 每个小问都读到了给分点。
 *   ② **形态 `question`（整题可答）**：
 *      · 每个出现在小问里的大题都有官方 `Total: N`；
 *      · Σ(各大题官方 Total) == 封面声明的总分。
 *   ③ 两者都不成立 ⇒ `none`（不可答）。
 *
 * @param {{parts:Array, qTotalMap:Map, sumPoints:number, sumQuestionTotals:number}} extracted
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, level:'points'|'question'|'none', problems:string[], sum:number, declared:number|null}}
 */
export function checkOfficialTotals(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const parts = (extracted && extracted.parts) || [];
  const qTotalMap = (extracted && extracted.qTotalMap) || new Map();
  const sumPoints = (extracted && extracted.sumPoints) || 0;
  const sumQuestionTotals = (extracted && extracted.sumQuestionTotals) || 0;
  const problems = [];

  if (!parts.length) {
    return {
      ok: false,
      level: 'none',
      problems: ['没读到任何小问'],
      sum: 0,
      declared: Number.isFinite(declared) ? declared : null
    };
  }
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  }

  /* ① 逐点可答 */
  const pointProblems = [];
  if (Number.isFinite(declared) && declared > 0 && sumPoints !== declared) {
    pointProblems.push(`Σ小问给分点 ${sumPoints} ≠ 封面总分 ${declared}`);
  }
  /* 大题级交叉核对：**只对「读到分值的大题」生效**。
   * ⚠ 读到分值却与官方 Total 对不上 ⇒ **矛盾**（我们的小问切分错了）⇒ 硬判负；
   *   而「没读到分值的大题」不是矛盾（只是没读出来）⇒ 仍可走整题形态。 */
  const contradictions = [];
  for (const [q, off] of qTotalMap) {
    const got = parts
      .filter((p) => majorOf(p.no) === q)
      .reduce((a, p) => a + (Number(p.totalMark) || 0), 0);
    if (got > 0 && got !== Number(off)) {
      contradictions.push(`第 ${q} 大题：小问给分点合计 ${got} ≠ 官方总分 ${off}`);
    }
  }
  const noPoints = parts.filter((p) => !p.points.length).length;
  if (noPoints) pointProblems.push(`${noPoints} 个小问没读到给分点`);
  if (!problems.length && !pointProblems.length && !contradictions.length) {
    return { ok: true, level: 'points', problems: [], sum: sumPoints, declared };
  }

  /* ② 整题可答 */
  const questionProblems = [];
  if (!qTotalMap.size) {
    questionProblems.push('没读到官方 Total 行');
  } else {
    if (Number.isFinite(declared) && declared > 0 && sumQuestionTotals !== declared) {
      questionProblems.push(`Σ各大题官方总分 ${sumQuestionTotals} ≠ 封面总分 ${declared}`);
    }
    const partQuestions = new Set(parts.map((p) => majorOf(p.no)));
    for (const q of partQuestions) {
      if (!qTotalMap.has(q)) questionProblems.push(`第 ${q} 大题：没读到官方 Total`);
    }
  }
  if (!problems.length && !questionProblems.length && !contradictions.length) {
    return { ok: true, level: 'question', problems: [], sum: sumQuestionTotals, declared };
  }

  return {
    ok: false,
    level: 'none',
    problems: [...problems, ...pointProblems, ...questionProblems, ...contradictions].slice(0, 6),
    sum: sumPoints,
    declared: Number.isFinite(declared) ? declared : null
  };
}

export default {
  extractOfficialTotals,
  checkOfficialTotals,
  officialTotalOfRow,
  bracketMarksOf,
  numberInWord,
  majorOf
};
