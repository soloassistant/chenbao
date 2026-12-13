/**
 * subjective-blocks.mjs —— 主观题卷（数学解答题）的**题面区域**定位（纯函数）。
 *
 * ## 与客观题定位器（question-blocks.mjs）的差别 —— 为什么不能直接复用
 *
 * 客观题定位器靠「**强候选优先**」消歧：同一个题号可能出现两次
 * （真题号行 + 「10 cm³ of 1.00 mol dm⁻³ ……」这类以数字开头的续行），
 * 于是优先选**后面像题干**的那个。
 *
 * 主观题卷（数学解答题）里这条规则**反过来咬人**（实测 9709/11 s24）：
 *
 *   · 封面页有 `6 You must answer on the question paper.` ⇒ 假题号 6，且**像题干**；
 *   · 公式续行 `2 + 2 cos x 4` / `1 + cos x` ⇒ 假题号 2 / 1，且**像题干**；
 *   · 真正的第 2 题在第 3 页**页首**，题号**独占一行**（题干在下面的图里）
 *     ⇒ 强候选优先 ⇒ 第 2 题被定位到第 6 页的 `2 + 2 cos x 4`
 *     ⇒ 游标越过了第 3/4/5 页 ⇒ **第 3、4、5 题全部定位失败**（实测 8/11）。
 *
 * ⇒ 主观题卷用另一套规则：
 *
 *   ① **先剔封面页**：页面上出现 `INSTRUCTIONS` ⇒ 封面（整页都是说明与条码数字）；
 *   ② **同题号取「最早」的候选**（不是最强）：主观题的题号行在**页首**，
 *      后面再出现的同号行必然是公式续行；
 *   ③ **谁占住了页首，谁就拥有整页的顶部**：
 *      若某道题是**这一页的第一道题**（上一道题结束在更早的页），
 *      它的区域上边界 = **本页内容顶边**（含图形对象），而不是题号行。
 *      实测：9709/11 第 5 题的分子 `sin2x − cosx − 1` 排在题号行**上方**，
 *      只按题号行裁会把分子切掉。
 */

const HEADER_BAND = 0.06;
const FOOTER_BAND = 0.94;

/** 题号行：`1` / `1 (a) …` / `3 The coefficient …` */
const QUESTION_START = /^\s*(\d{1,3})\s+(.*)$/;
const ONLY_NUMBER = /^\s*(\d{1,3})\s*$/;
/** 题干里至少要有这么多个拉丁字母，才算「散文」而不是数字串/公式片段。 */
const MIN_STEM_LETTERS = 6;
/** 封面页标志（整页都是说明与条码数字，绝不是题面）。 */
const COVER_MARK = /INSTRUCTIONS/;

function countLetters(text) {
  const m = /[A-Za-z]/g;
  let n = 0;
  while (m.exec(text)) n += 1;
  return n;
}

/** 一行的字形是否是「题干开头」（大写字母/数字/符号 ⇒ 像题干，不像续行）。 */
function looksLikeStem(rest) {
  const t = (rest || '').trim();
  if (!t) return false;
  if (/^[a-z]/.test(t)) return false;
  if (/^(cm|mm|kg|mol|dm|nm|μm|m|s|g|N|J|W|V|L)\b(?=[\d.,°±/])/.test(t)) return false;
  return true;
}

/** 每页的内容上下边界（优先用版式里的 contentTop/contentBottom —— 含图形对象）。 */
export function pageContentBounds(layout) {
  const map = new Map();
  for (const pg of (layout && layout.pages) || []) {
    const h = pg.height || 842;
    const body = (pg.lines || []).filter(
      (l) => l.top >= h * HEADER_BAND && l.top <= h * FOOTER_BAND
    );
    const top = Number.isFinite(pg.contentTop)
      ? pg.contentTop
      : body.length
        ? Math.min(...body.map((l) => l.top))
        : 0;
    const bottom = Number.isFinite(pg.contentBottom)
      ? pg.contentBottom
      : body.length
        ? Math.max(...body.map((l) => l.bottom))
        : 0;
    map.set(pg.page, { top, bottom });
  }
  return map;
}

/**
 * 定位主观题卷的题面区域。
 *
 * @param {object} layout 版式（pdf_layout.py 的输出）
 * @param {number[]} wantedNos 题号（升序）
 * @param {{validNos?: number[]}} [opts]
 * @returns {{blocks: Array, problems: Array<string>}}
 */
export function locateSubjectiveBlocks(layout, wantedNos, opts = {}) {
  const pages = (layout && layout.pages) || [];
  const wanted = [...new Set((wantedNos || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort(
    (a, b) => a - b
  );
  const validNos =
    Array.isArray(opts.validNos) && opts.validNos.length
      ? new Set(opts.validNos.map(Number).filter((n) => Number.isInteger(n) && n > 0))
      : null;

  const bounds = pageContentBounds(layout);

  /* ① 剔封面页 */
  const coverPages = new Set();
  for (const pg of pages) {
    const joined = (pg.lines || []).map((l) => l.text || '').join(' ');
    if (COVER_MARK.test(joined)) coverPages.add(pg.page);
  }

  /* ② 扁平行 + 候选 */
  const flat = [];
  for (const pg of pages) {
    for (const ln of pg.lines || []) {
      flat.push({ ...ln, page: pg.page, pageWidth: pg.width, pageHeight: pg.height });
    }
  }
  const candidates = [];
  for (let idx = 0; idx < flat.length; idx += 1) {
    const ln = flat[idx];
    if (coverPages.has(ln.page)) continue;
    const h = ln.pageHeight || 842;
    if (ln.top < h * HEADER_BAND || ln.top > h * FOOTER_BAND) continue;
    const only = ONLY_NUMBER.exec(ln.text || '');
    if (only) {
      const no = Number(only[1]);
      if (validNos && !validNos.has(no)) continue;
      candidates.push({ idx, no, confidence: 'number-only', rest: '', strong: false });
      continue;
    }
    const m = QUESTION_START.exec(ln.text || '');
    if (!m) continue;
    const no = Number(m[1]);
    if (validNos && !validNos.has(no)) continue;
    const rest = m[2];
    const strong = countLetters(rest) >= MIN_STEM_LETTERS && looksLikeStem(rest);
    if (!strong) continue; // 公式续行（`2 + 2 cos x 4`）不作为候选
    candidates.push({ idx, no, confidence: 'exact', rest, strong: true });
  }

  /* ③ 同题号取**最早**的候选，逐题推进 */
  const problems = [];
  const blocks = [];
  let cursor = 0;
  for (const no of wanted) {
    let found = null;
    for (let i = cursor; i < candidates.length; i += 1) {
      if (candidates[i].no !== no) continue;
      found = { cand: candidates[i], i };
      break;
    }
    if (!found) {
      problems.push(`第 ${no} 题在版式里没定位到`);
      continue;
    }
    cursor = found.i + 1;
    const start = flat[found.cand.idx];
    blocks.push({
      no,
      page: start.page,
      confidence: found.cand.confidence,
      startLine: start.text,
      bbox: {
        x0: 10,
        x1: (start.pageWidth || 595) - 10,
        top: start.top,
        bottom: 0
      },
      continuation: null
    });
  }

  /* ④ 页首归属：本题是这一页的第一道题 ⇒ 上边界取本页内容顶边
   *    ⚠️ 必须在算「结束位置 / 续页」**之前**做：续页区间是
   *       「下一页内容顶边 → 下一题起始行」，若先算续页再抬本题的顶边，
   *       下一题就会先被算成「上一页的续页」⇒ 本题反而失去页首归属
   *       （实测：第 5 题的分子 `sin2x − cosx − 1` 被切掉）。 */
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    const prev = i > 0 ? blocks[i - 1] : null;
    const prevEndPage = prev ? (prev.continuation ? prev.continuation.page : prev.page) : null;
    if (prev && prevEndPage === b.page) continue; // 同一页还有上一题 ⇒ 不拥有页首
    const c = bounds.get(b.page);
    if (!c) continue;
    if (b.bbox.top - c.top <= 220) b.bbox.top = c.top;
  }

  /* ⑤ 每题的结束位置 = **下一题**的起始行 */
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    const next = i + 1 < blocks.length ? blocks[i + 1] : null;
    const body = bounds.get(b.page) || { top: 0, bottom: 0 };
    if (!next) {
      b.bbox.bottom = body.bottom;
      const padLimit = (b.pageHeight || 842) * FOOTER_BAND;
      b.bbox.bottom = Math.min(padLimit, b.bbox.bottom + 6);
      continue;
    }
    if (next.page === b.page) {
      b.bbox.bottom = next.bbox.top;
    } else {
      b.bbox.bottom = body.bottom;
      const padLimit = (b.pageHeight || 842) * FOOTER_BAND;
      b.bbox.bottom = Math.min(padLimit, b.bbox.bottom + 6);
      /* 续页：下一页内容顶边 → 下一题起始行（区间为空则不生成续页块） */
      const nextBody = bounds.get(next.page) || { top: 0 };
      if (next.bbox.top - nextBody.top >= 3) {
        b.continuation = {
          page: next.page,
          bbox: { x0: 0, x1: next.pageWidth || 595, top: nextBody.top, bottom: next.bbox.top }
        };
      }
    }
  }

  return { blocks, problems };
}

export default { locateSubjectiveBlocks, pageContentBounds };
