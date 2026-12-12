/**
 * question-blocks.mjs —— 在**题卷 PDF 版式**里定位「某道题」的区域（纯函数）。
 *
 * ## 为什么需要
 *
 * 含图 / 选项在图上的题，文本层是碎的 ⇒ 抽不出可作答的题面。
 * 但**官方原件的页面上是有题的** ⇒ 把该题所在区域**渲染成图**，题面就补齐了。
 *
 * ## 难点一：怎么知道「哪一行是第 N 题的开头」
 *
 * CAIE MC 卷的正文里经常出现「10 cm³ of 1.00 mol dm⁻³ ……」这种**以数字开头的续行**
 * ⇒ 单看「行首是数字」会误判。
 *
 * ## 难点二（2026-12-13 实测踩坑）：假候选会打断单调扫描
 *
 * 化学卷（9701/11）里到处是**图表坐标轴数字**与**化学式系数**，它们在行首也是数字：
 *   · `2 5 4 10 6`        —— 化学方程式系数
 *   · `100 H O`           —— 分子式
 *   · `400 (cid:1) C 500 (cid:1) C` —— 坐标轴刻度
 * 第一版实现靠「题号单调递增」消歧，扫描到 wanted 题号时一旦遇到**更大的假题号**就 `break`
 * ⇒ 假候选（53 / 100 / 400 / 500）出现在**前面**时，后面所有题都定位失败
 *   （实测：9701/11 **0/7** 定位成功、9700/11 与 0625/11 也各丢几题）。
 *
 * ## 现在的三条过滤规则（缺一不可）
 *
 *   ① **散文过滤**：题号后面的内容必须含 **≥3 个拉丁字母** ⇒ 「2 5 4 10 6」「40 40」
 *      「100 H O」这类**不是题干**。只含数字/符号的行一律不算题号候选。
 *   ② **题号集合过滤**：候选题号必须落在**官方答案表给出的真实题号集合**里
 *      （ms 说这卷有 1–40 题 ⇒ 53 / 100 / 400 / 500 全部出局）。
 *   ③ **续行过滤**：题干以小写开头、或以「单位 + 数字」开头 ⇒ 是上一题的续行。
 *
 * 过滤完之后，「题号单调」才成立 —— 这才是第一版想用的那条规则。
 *
 * ## 输入 / 输出（纯函数，不读文件、不联网）
 *
 * 输入 layout = { pages: [{ page, width, height, lines: [{text,x0,x1,top,bottom}] }] }
 *   opts = { validNos?: number[] }   ← 官方答案表给出的题号集合（有它就按集合过滤，没有就不按题号过滤）
 * 输出 { blocks: [{ no, page, bbox:{x0,x1,top,bottom}, startLine, endLine, confidence, continuation }],
 *        problems: [...] }
 *   · bbox 用 pdfplumber 坐标（top 向下）；渲染时再换算成 PDF 坐标（见 render_blocks.py）。
 *   · `confidence`：`exact`（该行正好以题号开头且后面跟着题干文字）/ `number-only`（该行只有题号）。
 */

const QUESTION_START = /^\s*(\d{1,3})\s+(.*)$/;
const ONLY_NUMBER = /^\s*(\d{1,3})\s*$/;
/** 选项行标记（MC 卷的选项独占一行：A/B/C/D 开头）。 */
const OPTION_LINE = /^\s*[A-D]\s+\S/;
/** 明显不是题号开头的行（页眉/页脚/说明/版权）。 */
const NOISE = [
  /^Cambridge International/i,
  /^PUBLISHED$/i,
  /^QUESTION\s+PAPER/i,
  /^Paper\s+\d+/i,
  /^©/,
  /\[Turn over\]/i,
  /^BLANK PAGE$/i,
  /^First published/i,
  /^www\.cambridgeinternational\.org/i,
  /^Copyright/i
];

/** 页眉/页脚带（按页高比例算，避免写死点数）。 */
const HEADER_BAND = 0.06;
const FOOTER_BAND = 0.94;

/** 题干里至少要有这么多个拉丁字母，才算「散文」而不是数字串。 */
const MIN_STEM_LETTERS = 3;

/** 一行的字形是否是「题干开头」（大写字母/数字/符号 ⇒ 像题干，不像续行）。 */
function looksLikeStem(rest) {
  const t = (rest || '').trim();
  if (!t) return false;
  if (/^[a-z]/.test(t)) return false;      // 小写开头 ⇒ 多半是续行
  /* 单位开头（cm3 / kg / mol / m / s …）⇒ 续行；**单位后面必须跟数字**才算，
     否则 "A golf club hits…" 这类以冠词开头的题干会被误杀（实测 9702/11 第 9 题）。 */
  if (/^(cm|mm|kg|mol|dm|nm|μm|m|s|g|N|J|W|V|L)\b(?=[\d.,°±/])/.test(t)) return false;
  return true;
}

/** 题号后面那截文字里有多少个拉丁字母（数字串/化学式/坐标轴 ⇒ 很少）。 */
function countLetters(text) {
  const m = /[A-Za-z]/g;
  let n = 0;
  while (m.exec(text)) n += 1;
  return n;
}

/**
 * 定位题目区域。
 *
 * @param {{pages: Array<{page:number,width:number,height:number,lines:Array<{text:string,x0:number,x1:number,top:number,bottom:number}>}>}} layout
 * @param {number[]} wantedNos 要定位的题号（升序或乱序都可）
 * @param {{validNos?: number[]}} [opts] validNos = 官方答案表给出的真实题号集合（用来剔除假候选）
 * @returns {{blocks: Array, problems: Array<string>}}
 */
export function locateQuestionBlocks(layout, wantedNos, opts = {}) {
  const pages = (layout && layout.pages) || [];
  const wanted = [...new Set((wantedNos || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .sort((a, b) => a - b);
  const validNos = Array.isArray(opts.validNos) && opts.validNos.length
    ? new Set(opts.validNos.map(Number).filter((n) => Number.isInteger(n) && n > 0))
    : null;

  /** 扁平成「全局行序列」，记住每行属于哪一页。 */
  const flat = [];
  for (const pg of pages) {
    for (const ln of pg.lines || []) {
      flat.push({ ...ln, page: pg.page, pageWidth: pg.width, pageHeight: pg.height });
    }
  }

  const blocks = [];
  const problems = [];

  /** 每页的内容上下边界（剔除页眉/页脚带内的行）。
   *  ⚠️ 优先用版式里的 `contentTop/contentBottom`（**含图形对象**）：
   *     「选项是结构式」的题，化学键是**画出来的**（矢量），不在文本层里
   *     ⇒ 只按文本算会把选项结构式切掉（实测 9701/11 第 14 页差 14pt）。 */
  const pageContent = new Map();
  for (const pg of pages) {
    const h = pg.height || 842;
    const body = (pg.lines || []).filter((l) => l.top >= h * HEADER_BAND && l.top <= h * FOOTER_BAND);
    const top = Number.isFinite(pg.contentTop)
      ? pg.contentTop
      : (body.length ? Math.min(...body.map((l) => l.top)) : 0);
    const bottom = Number.isFinite(pg.contentBottom)
      ? pg.contentBottom
      : (body.length ? Math.max(...body.map((l) => l.bottom)) : 0);
    pageContent.set(pg.page, { top, bottom });
  }

  /* 候选：每行都可能以题号开头（先剔除页眉/页脚带内的行） */
  const candidates = flat.map((ln, idx) => {
    if (NOISE.some((re) => re.test((ln.text || '').trim()))) return null;
    const h = ln.pageHeight || 842;
    if (ln.top < h * HEADER_BAND) return null;      // 页眉（页码那行）
    if (ln.top > h * FOOTER_BAND) return null;      // 页脚
    const only = ONLY_NUMBER.exec(ln.text || '');
    if (only) {
      const no = Number(only[1]);
      if (validNos && !validNos.has(no)) return null;
      return { idx, no, confidence: 'number-only', rest: '', strong: false };
    }
    const m = QUESTION_START.exec(ln.text || '');
    if (!m) return null;
    const no = Number(m[1]);
    if (validNos && !validNos.has(no)) return null;
    const rest = m[2];
    /* 散文过滤：题号后面必须像一句话，不是一串数字/化学式/坐标轴刻度 */
    const strong = countLetters(rest) >= MIN_STEM_LETTERS && looksLikeStem(rest);
    if (!strong) return null;
    return { idx, no, confidence: 'exact', rest, strong: true };
  }).filter(Boolean);

  /** 强候选（像题干）—— 用来判断「下一题从哪儿开始」。 */
  const strongCands = candidates.filter((c) => c.strong);

  /** 候选之后 LOOKAHEAD 行内有多少个「选项行」标记（MC 题的特征）。 */
  function optionMarkersAfter(candIdx) {
    let n = 0;
    for (let k = candIdx + 1; k < Math.min(flat.length, candIdx + 16); k += 1) {
      if (OPTION_LINE.test(flat[k].text || '')) n += 1;
    }
    return n;
  }

  let cursor = 0; // 候选扫描位置（保证题号单调递增 ⇒ 排除续行误判）
  for (const no of wanted) {
    /* 同一个题号可能有多个候选（真题号 + 「10 cm³ of …」这类续行）：
       先找**强候选**（像题干），再按「后面跟着选项行」择优。 */
    let found = null;
    const strongHit = [];
    for (let i = cursor; i < candidates.length; i += 1) {
      if (candidates[i].no !== no) continue;
      if (candidates[i].strong) strongHit.push({ cand: candidates[i], i, marks: optionMarkersAfter(candidates[i].idx) });
    }
    if (strongHit.length) {
      strongHit.sort((a, b) => (b.marks - a.marks) || (a.i - b.i));
      found = strongHit[0];
    } else {
      /* 退化：整行只有一个题号（题干在图上）⇒ 用 number-only 候选 */
      for (let i = cursor; i < candidates.length; i += 1) {
        if (candidates[i].no !== no) continue;
        if (!found) found = { cand: candidates[i], i, marks: 0 };
      }
    }
    if (!found) {
      problems.push(`第 ${no} 题在版式里没定位到`);
      continue;
    }
    cursor = found.i + 1;

    const start = flat[found.cand.idx];
    /* 结束位置 = **下一个题号更大**的题目的起始行（强候选 ⇒ 不会把化学式当下一题）；
       若下一题在**后一页** ⇒ 本题跨页：先取本页内容底边，并记一个续页块。 */
    let end = null;
    let continuation = null;
    for (const c of strongCands) {
      if (c.idx <= found.cand.idx) continue;
      if (c.no <= no) continue;                  // 只要**更大**的题号
      const candLine = flat[c.idx];
      if (candLine.page === start.page) {
        end = { page: start.page, bottom: candLine.top };
      } else {
        const body = pageContent.get(start.page) || { bottom: 0 };
        end = { page: start.page, bottom: body.bottom };
        /* 续页：从下一页的内容顶边 到 下一题起始行。
           ⚠️ **下一题就在下一页开头 ⇒ 其实没有跨页内容**（本题在页底结束），
              这时续页区间是空的 ⇒ 不生成续页块（否则会拼上一条空白/零高片段）。
              实测：9701/11 第 38 题在第 14 页底部结束，第 39 题在第 15 页开头
              ⇒ 旧逻辑误判成「跨页」并拼了空片段。 */
        const nextBody = pageContent.get(candLine.page) || { top: 0 };
        if (candLine.top - nextBody.top >= 3) {
          continuation = {
            page: candLine.page,
            bbox: { x0: 0, x1: candLine.pageWidth, top: nextBody.top, bottom: candLine.top }
          };
        }
      }
      break;
    }
    if (!end) {
      const body = pageContent.get(start.page) || { bottom: 0 };
      end = { page: start.page, bottom: body.bottom };
    }

    /* 题在页底结束 ⇒ 裁剪下边界留 6pt 余量（矢量笔画的线帽会正好压在边上，
       贴着边看起来像被裁断；实测 9701/11 第 38 题的甲基键）。
       余量**不许**越过页脚带（页脚里有版权行）。 */
    const padLimit = (start.pageHeight || 842) * FOOTER_BAND;
    if (end.bottom >= (pageContent.get(start.page)?.bottom ?? end.bottom)) {
      end.bottom = Math.min(padLimit, end.bottom + 6);
    }

    blocks.push({
      no,
      page: start.page,
      confidence: found.cand.confidence,
      startLine: start.text,
      bbox: {
        /* 横向**不按文字**裁：选项常常是**图片**（文字层里没有），
           按文字右边界裁会把选项图切掉 ⇒ 固定留出页面内容宽（左右各 10pt 余量）。 */
        x0: 10,
        x1: (start.pageWidth || 595) - 10,
        top: start.top,
        bottom: end.bottom
      },
      continuation
    });
  }

  return { blocks, problems };
}

export default { locateQuestionBlocks };
