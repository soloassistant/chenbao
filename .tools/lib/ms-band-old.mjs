#!/usr/bin/env node
/**
 * ms-band-old.mjs —— **老写作卷的 Band 档表**（`Band N x–y`，无 `Marking criteria for` 块标题）（共享纯函数，判据 Q）。
 *
 * ## 它解决什么（2026-12-20 实测）
 *
 * 判据 X（`ms-level-bands.mjs`）认的是 0500/22 那种「`Marking criteria for …` 块标题 + `Level | Marks` 表头」；
 * 但 **9093 / 8693 的写作卷**（第 3 行 `Band 1 9–10 …`）**没有 `Marking criteria for` 块标题**，也没有 `Level` 表头
 * ⇒ 判据 X 读不到 ⇒ 这族整族落在缺口里（Δ+50 桶 24 份：9093 ×21、8693 ×3）。
 *
 * 实测两种版式：
 *   A（2016+）：`Band 1 9–10 …` 同行带区间 —— 块标题是 `(a) Directed Writing` / `(b) Commentary …` / 单独的 `2`；
 *   B（2015 / 8693）：`Band` 单独一行，区间在**下一行行首**（`9–10 …`），段标题是 `1 (a) Directed Writing` / `2 Text Analysis …`
 *     或 `Section A: …`。
 *
 * ## 判据（全部从 ms 推出）
 *
 * ① **Band 行** = 行首是 `Band` 的行，取该行第一个区间 \`a–b\` 的上界 b；
 *    若该行没有区间（版式 B 的 `Band` 单词行）⇒ 等**下一行**以区间开头的行（`^\d+[–-]\d+`）；
 * ② **块** = 标题（`Section A` / `1 (a) …` / `(b) …` / `2 …` / 页左裸数字 `2`）之后、下一个标题之前的所有 Band 行；
 *    一个块的满分 = 块内**区间上界的最大值**；
 * ③ **对账** = Σ(各块满分) == 封面声明的总分 ⇒ 才放行；每个块都必须有 Band 行、必须有标题。
 *
 * ⚠ 自评单元 = 一个块（整块给分，`pointKind: 'single'`）；标签优先用标题（`1(a)` / `(b)` / `2` / `Section A`），
 *   重名时加 `-2`、`-3` 后缀（官方偶有笔误：9093_s16_ms_31 把 `(b)` 印成 `(a)`）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 区间（`9–10` / `13-15`）：上界 = 第 2 组。 */
const RANGE = /(\d{1,3})\s*[–—-]\s*(\d{1,3})/;
/** 行首区间：`9–10 …`（版式 B 的区间行）。 */
const RANGE_LEAD = /^(\d{1,3})\s*[–—-]\s*(\d{1,3})\b/;
/** 段标题：`Section A: …`。 */
const HEAD_SECTION = /^Section\s+([A-Z])\b/;
/** 标题：`1 (a) Directed Writing`。 */
const HEAD_NUM_LETTER = /^(\d{1,2})\s*\(([a-z])\)\s+\S/;
/** 标题：`(b) Commentary on language and style`。 */
const HEAD_LETTER = /^\(([a-z])\)\s+\S/;
/** 标题：`2 Text Analysis and Comparison`（题号 + 大写开头的短标题）。 */
const HEAD_NUM_TITLE = /^(\d{1,2})\s+[A-Z][A-Za-z]\S*(?:\s+\S+){0,8}$/;
/** 单独一行的题号（页左，x0 < 56 —— 与 Band 编号列区分开）。 */
const HEAD_BARE_NUM = /^\d{1,2}$/;
/** 页左裸数字标题的 x 上限（实测标题 x=50，Band 编号列 x≥58）。 */
const HEAD_BARE_X = 56;

/**
 * 抽 Band 档表（纯函数）。
 *
 * @param {Array} lines ms 的行序列
 * @returns {{rows:number, blocks:Array<{label:string, max:number, n:number, headIndex:number}>, sum:number, problems:string[]}}
 */
export function extractBandOld(lines) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const problems = [];
  const rows = [];
  const heads = [];
  let pendingBand = false;
  let curQ = null;

  for (let i = 0; i < all.length; i += 1) {
    const l = all[i];
    const txt = String(l.text || '').trim();
    if (!txt) continue;
    /* 行级 x0 缺省时退回首词 x0（夹具只给 words 的 x 时也能量出「页左」） */
    const lineX = Number.isFinite(Number(l.x0)) && l.x0 !== null ? Number(l.x0) : NaN;
    const wordX = Array.isArray(l.words) && l.words[0] ? Number(l.words[0].x0) : NaN;
    const x0 = Number.isFinite(lineX) ? lineX : Number.isFinite(wordX) ? wordX : 0;
    let m;
    if ((m = HEAD_SECTION.exec(txt)) && txt.length <= 80) {
      heads.push({ idx: i, label: `Section ${m[1]}` });
      pendingBand = false;
      continue;
    }
    if ((m = HEAD_NUM_LETTER.exec(txt)) && txt.length <= 80) {
      curQ = m[1];
      heads.push({ idx: i, label: `${m[1]}(${m[2]})` });
      continue;
    }
    if ((m = HEAD_LETTER.exec(txt)) && txt.length <= 80) {
      heads.push({ idx: i, label: `${curQ || ''}(${m[1]})` });
      continue;
    }
    if ((m = HEAD_NUM_TITLE.exec(txt)) && txt.length <= 60) {
      curQ = m[1];
      heads.push({ idx: i, label: m[1] });
      continue;
    }
    if (HEAD_BARE_NUM.test(txt) && x0 < HEAD_BARE_X) {
      curQ = txt;
      heads.push({ idx: i, label: txt });
      continue;
    }
    if (/^Band\b/.test(txt)) {
      const rm = RANGE.exec(txt);
      if (rm) {
        rows.push({ upper: Number(rm[2]), idx: i });
        pendingBand = false;
      } else {
        pendingBand = true;
      }
      continue;
    }
    if (pendingBand) {
      const lm = RANGE_LEAD.exec(txt);
      if (lm) {
        rows.push({ upper: Number(lm[2]), idx: i });
        pendingBand = false;
        continue;
      }
    }
  }

  /* 行 → 最近的标题（按 index；必须**有**标题） */
  const byHead = new Map();
  for (const r of rows) {
    let hi = -1;
    for (let k = heads.length - 1; k >= 0; k -= 1) {
      if (heads[k].idx < r.idx) {
        hi = k;
        break;
      }
    }
    if (hi < 0) continue;
    if (!byHead.has(hi)) byHead.set(hi, { head: heads[hi], max: 0, n: 0 });
    const b = byHead.get(hi);
    b.max = Math.max(b.max, r.upper);
    b.n += 1;
  }

  const used = new Map();
  const blocks = [...byHead.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([hi, b]) => {
      let label = String(b.head.label || '').trim() || `档${hi + 1}`;
      const seen = used.get(label) || 0;
      used.set(label, seen + 1);
      if (seen > 0) label = `${label}-${seen + 1}`;
      return { label, max: b.max, n: b.n, headIndex: hi };
    });

  const sum = blocks.reduce((a, b) => a + b.max, 0);
  if (!blocks.length) problems.push('没读到任何 Band 档块');
  return { rows: rows.length, blocks, sum, problems };
}

/**
 * 卷级对账（纯函数）：Σ(各块满分) == 封面声明的总分。
 *
 * @param {{blocks:Array, sum:number}} extracted
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null}}
 */
export function checkBandOldTotal(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const sum = Number((extracted && extracted.sum) || 0);
  const problems = [];
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else if (sum !== declared) {
    problems.push(`Σ(各 Band 档块满分) ${sum} ≠ 封面总分 ${declared}`);
  }
  return { ok: problems.length === 0, problems, sum, declared };
}

export default { extractBandOld, checkBandOldTotal };
