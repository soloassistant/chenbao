#!/usr/bin/env node
/**
 * ms-level-bands.mjs —— 官方 ms 的**等级档形态**（Level descriptors）（共享纯函数）。
 *
 * ## 它解决什么（2026-12-19 实测）
 *
 * 官方 ms 对**写作 / 阅读 / 长篇分析**这类卷**不印逐点分值**，只印**等级档**：
 *
 *     Marking criteria for Section A Question 1(a)
 *     Table A
 *     Level  AO2: Write effectively, …
 *     5 • Sophisticated expression, with a wide range of language …   13–15
 *     4 • Effective expression, with a range of language …             10–12
 *     …
 *     0 • No creditable response                                         0
 *
 * ⇒ 前面所有解析器（给分码 / 每行分值 / 答案表 / 方括号 / 官方总分）都读不到任何分值
 *   ⇒ 这一族卷全部落在缺口里（实测 9093/22、0500/22 共 74 份）。
 *
 * ## 判据（全部从 ms 推出，不需要题面）
 *
 * ① **档位行** = 最左词是**单个 0–9 的等级号**（且在 Marks 列左边）的行；
 * ② **档位分值** = 该行 **Marks 列**里的数字或区间（`13–15` / `0`），**上界**即该档最高分；
 * ③ **一张档表的满分** = 表内所有档位行分值**上界的最大值**；
 * ④ **一个自评单元** = 一个 `Marking criteria for …` 块；满分 = 块内各档表满分之和；
 * ⑤ **对账** = Σ(各单元满分) == 封面声明的总分。
 *
 * ## 三个已实测踩过的坑
 *
 * ① **同一张档表会跨页断开**：每页重复印一遍 `Level | Marks | …` 表头
 *   ⇒ 被切成两段（实测 0500/22：`Table A, Composition` 被切成 max 16 / max 7）
 *   ⇒ 必须**按（段标题, 表名）合并**，满分取两段的**最大值**（后一段是低档位）。
 *
 * ② **Marks 列的表头有两种写法**：
 *   · 同一行里 `Level | Marks | Description`（0500）；
 *   · **单独一行**只有 `marks`（9093/22，表头上方另有 `AO2` 行）⇒ 两种都要认。
 *
 * ③ **0500/22 的 Section B 块标题只有 `Marking criteria for Section B`**（没有题号），
 *   题号印在块**上方**的 `Questions 2, 3, 4, 5` 行 ⇒ 题号要从上一行回捞。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { detectHeaderRepeated } from './ms-header.mjs';
import { isBandMarkToken } from './ms-line-marks.mjs';

/** 块标题：`Marking criteria for Section A Question 1(a)`。 */
const CRIT_RE = /^Marking\s+criteria\s+for\s+(.+)$/i;
/**
 * 题号行：`Questions 2, 3, 4, 5`（0500/22 的 Section B 块标题里没有题号）。
 *
 * ⚠ **必须以数字开头** —— 否则主表表头 `Question Answer Marks` 会被当成题号行
 *   （实测 0500/22：Section B 单元的题号被读成 `Answer Marks`）。
 */
const QUESTIONS_RE = /^Questions?\s+(\d[^]*)$/i;
/** 表名行：`Table A, Writing` / `Table B, Composition: Style and accuracy`。 */
const TABLE_RE = /^Table\s+([A-Z])\b\s*(.*)$/;
/** 档位分值 token：裸数字或区间。 */
const BARE_RE = /^\d{1,3}$/;
const RANGE_RE = /^\d{1,3}\s*[–—-]\s*\d{1,3}$/;
/** 主表题号（`Question` 列里的裸数字）。 */
const MAIN_QNO_RE = /^\d{1,2}$/;

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 档位分值 token 的**上界**（纯函数）。
 *
 * @param {string} token 如 `13–15` / `0` / `5`
 * @returns {number|null}
 */
export function bandUpper(token) {
  const t = String(token || '').trim();
  const m = /^(\d{1,3})\s*(?:[–—-]\s*(\d{1,3}))?/.exec(t);
  if (!m) return null;
  return m[2] !== undefined ? Number(m[2]) : Number(m[1]);
}

/**
 * 档位分值 token 的**下界**（纯函数）。
 *
 * @param {string} token
 * @returns {number|null}
 */
export function bandLower(token) {
  const t = String(token || '').trim();
  const m = /^(\d{1,3})/.exec(t);
  return m ? Number(m[1]) : null;
}

/**
 * 从块标题里抽出**题号标签**（纯函数）。
 *
 * · `Section A Question 1(a)` ⇒ `1(a)`
 * · `Section B Question 2, Question 3 and Question 4` ⇒ `2,3,4`（**共用一套档、任选一题**）
 * · `Section B` ⇒ 空串（题号要从上一行回捞）
 *
 * @param {string} title
 * @returns {string}
 */
export function questionLabelOf(title) {
  const raw = String(title || '').trim();
  if (!raw) return '';
  const out = [];
  const re = /Question\s*\(?([0-9]+(?:\([a-z]+\))*)\)?/gi;
  let m;
  while ((m = re.exec(raw))) {
    const v = m[1];
    if (!out.includes(v)) out.push(v);
  }
  return out.join(',');
}

/**
 * 抽**等级档表**（纯函数；不读文件）。
 *
 * @param {Array} lines ms 的行序列
 * @returns {{tables:Array, blocks:Array, problems:Array<string>}}
 *   `tables` = 每张档表 `{title, tableName, section, max, rows:[{level,token,lo,hi,text}]}`；
 *   `blocks` = 每个 `Marking criteria` 块 `{title, label, section, max, tables:[…]}`。
 */
export function extractLevelBands(lines) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);

  /* 主表（`Question | Answer | Marks`）的列边界 —— 用来回捞块标题里没印的题号。 */
  const mainHeader = detectHeaderRepeated(all, { marksLeftGap: 6, marksRightGap: 12 });

  const tables = [];
  let cur = null;
  let marksCol = null;
  let ctx = { title: '', label: '', section: '?', tableName: '' };
  let lastQuestions = '';
  /** 主表里读到的题号（还没被任何一个块消费）。 */
  const pending = [];

  const closeTable = () => {
    if (cur && cur.rows.length) {
      cur.max = cur.rows.reduce((m, r) => Math.max(m, r.hi), 0);
      tables.push(cur);
    }
    cur = null;
  };

  for (const line of all) {
    const ws = wordsOf(line);
    const raw = String(line.text || '').trim();
    if (!raw) continue;

    const crit = CRIT_RE.exec(raw);
    if (crit) {
      closeTable();
      marksCol = null;
      const title = crit[1].trim();
      /* 题号三个来源，优先级从高到低：
       *   ① 块标题里印的题号（`… Question 1(a)`）；
       *   ② 主表里、**紧挨在这个块之前**的题号（0500/22：Section B 的 2/3/4/5）；
       *   ③ 上一行 `Questions 2, 3, 4, 5` 的题号。 */
      const fromPending = pending.filter((p, i) => pending.indexOf(p) === i).join(',');
      ctx = {
        title,
        label: questionLabelOf(title) || fromPending || lastQuestions,
        section: /Section\s+A/i.test(title) ? 'A' : /Section\s+B/i.test(title) ? 'B' : '?',
        tableName: ''
      };
      pending.length = 0;
      continue;
    }

    const tb = TABLE_RE.exec(raw);
    if (tb) {
      closeTable();
      ctx = { ...ctx, tableName: raw };
      continue;
    }

    /* 题号行（0500/22 的 Section B 块标题里没有题号 ⇒ 从上一行回捞） */
    const qs = QUESTIONS_RE.exec(raw);
    if (qs) {
      const nums = String(qs[1]).match(/\d+(?:\([a-z]+\))?/gi);
      if (nums && nums.length) lastQuestions = [...new Set(nums)].join(',');
      continue;
    }

    /* Marks 列的表头：① 同一行 `Level | Marks | …` ② 单独一行 `marks` */
    const labels = ws.map((w) => String(w.text || '').trim().toLowerCase());
    let mw = null;
    if (labels.includes('level') && labels.includes('marks')) mw = ws[labels.indexOf('marks')];
    else if (labels.length === 1 && labels[0] === 'marks') mw = ws[0];
    if (mw) {
      closeTable();
      marksCol = { x0: mw.x0 - 6, x1: mw.x1 + 12 };
      cur = { ...ctx, rows: [] };
      if (!cur.label && lastQuestions) cur.label = lastQuestions;
      continue;
    }

    /* 主表题行（`2 EITHER 40`）：题号先记下来，块标题里没印题号时回捞用。 */
    if (mainHeader) {
      const qWord = ws.find(
        (w) => w.x1 <= mainHeader.questionRight && MAIN_QNO_RE.test(String(w.text || '').trim())
      );
      const hasMark = ws.some(
        (w) =>
          w.x0 >= mainHeader.marksLeft &&
          w.x1 <= mainHeader.marksRight &&
          BARE_RE.test(String(w.text || '').trim()) &&
          !isBandMarkToken(ws, ws.indexOf(w))
      );
      if (qWord && hasMark) pending.push(String(qWord.text || '').trim());
    }

    /* 档位行：最左词是单个 0–9 的等级号 */
    if (!cur || !marksCol) continue;
    const first = ws[0];
    const ft = String(first.text || '').trim();
    if (!/^\d$/.test(ft)) continue;
    if (first.x1 >= marksCol.x0) continue; /* 等级号必须在 Marks 列左边 */

    let token = null;
    for (const w of ws) {
      if (w.x0 < marksCol.x0 || w.x1 > marksCol.x1) continue;
      const t = String(w.text || '').trim();
      if (BARE_RE.test(t) || RANGE_RE.test(t)) token = t;
    }
    if (!token) continue;
    const hi = bandUpper(token);
    const lo = bandLower(token);
    if (hi === null) continue;
    cur.rows.push({ level: Number(ft), token, lo, hi, text: raw.slice(0, 160) });
  }
  closeTable();

  /* ⚠ 跨页断开的同一张表要合并（满分取两段的**最大值**） */
  const merged = [];
  for (const t of tables) {
    const key = `${t.title}|${t.tableName}`;
    const prev = merged[merged.length - 1];
    if (prev && `${prev.title}|${prev.tableName}` === key) {
      prev.max = Math.max(prev.max, t.max);
      prev.rows = prev.rows.concat(t.rows);
      continue;
    }
    merged.push({ ...t });
  }

  /* 按块分组：块 = 一个 `Marking criteria` 标题下的全部档表 */
  const blocks = [];
  for (const t of merged) {
    const last = blocks[blocks.length - 1];
    if (last && last.title === t.title) {
      last.tables.push(t);
      last.max += t.max;
      continue;
    }
    blocks.push({ title: t.title, label: t.label, section: t.section, max: t.max, tables: [t] });
  }
  if (!blocks.length) problems.push('ms 里找不到 `Marking criteria for …` 等级档块');
  return { tables: merged, blocks, problems };
}

/**
 * 等级档卷的**卷级对账**（共享纯函数，门禁直接调用）。
 *
 * 判据：Σ(各块满分) == 封面声明的总分。
 *
 * @param {{blocks:Array}} ex `extractLevelBands()` 的结果
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, sum:number, problems:string[]}}
 */
export function checkLevelBandTotals(ex, declaredTotal) {
  const blocks = Array.isArray(ex?.blocks) ? ex.blocks : [];
  const sum = blocks.reduce((a, b) => a + Number(b.max || 0), 0);
  const problems = [];
  if (!blocks.length) {
    problems.push('没读到等级档块');
    return { ok: false, sum, problems };
  }
  if (declaredTotal === null || declaredTotal === undefined) {
    problems.push('官方封面总分未能核实');
    return { ok: false, sum, problems };
  }
  if (sum !== declaredTotal) {
    problems.push(`Σ(各等级档块满分) ${sum} ≠ 封面总分 ${declaredTotal}`);
    return { ok: false, sum, problems };
  }
  for (const b of blocks) {
    if (!Number(b.max || 0)) problems.push(`等级档块「${b.title}」满分读成了 0`);
  }
  return { ok: problems.length === 0, sum, problems };
}

export default { extractLevelBands, checkLevelBandTotals, bandUpper, bandLower, questionLabelOf };
