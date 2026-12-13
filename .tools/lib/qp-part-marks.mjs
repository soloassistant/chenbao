/**
 * qp-part-marks.mjs —— 从**题面（qp）**抽「每个小问的官方标称分值」（纯函数，不读文件、不联网）。
 *
 * ## 为什么需要它
 *
 * 「按给分点」自评的**外部锚**必须独立于 ms（评分标准）—— 否则「从 ms 抽出来的
 * 给分点分值之和」只能自己证明自己。题面上每个小问末尾印的 `[N]` 就是这份独立声明：
 *
 *   实测 9702/21 qp p4：`average thickness = .... cm [2]`  ⇒  2(a) 的官方分值 = 2
 *   实测 0625/31 qp p4：`................................ [3]`（2(b)）⇒ 2(b) = 3
 *
 * 于是互证链是：**qp 标称 [N] ↔ ms 派生分值 ↔ 封面 Maximum Mark**（三方，任一不符 ⇒ 不写盘）。
 *
 * ## 版式（实测 9702/21 / 0625/31 / 9701/21 的 qp）
 *
 *   · 大题号：`2` 在 **x≈50**（行首）
 *   · 字母小问：`(a)` 在 **x≈72**
 *   · 罗马小问：`(i)` 在 **x≈90–96**
 *   · 分值标记：`[2]` 在 **x≈533**（答题线末尾）
 *   · 大题小计：`[Total: 7]` 在 **x≈504**（大题末尾）
 *
 * ⇒ 归属规则：遇到分值标记时，归给**最近出现的小问号**（罗马 > 字母 > 大题号）；
 *   `[Total: N]` 归给**当前大题号**。
 *
 * ⚠️ **两个坑**（实测踩过）：
 *   ① 化学品名里的下标数字（`SCl2` 的 `2` 在 x≈193）**不是**题号 ⇒ 题号必须限 x<60 且独占一词。
 *   ② 页脚页码居中（x≈295）⇒ 同样被 x<60 排除。
 */

/** 小问号：`(a)` / `(i)` / `(ii)` / `(iii)` */
const PART_LABEL = /^\(([a-z]|[ivx]+)\)$/;
/** 分值标记：`[2]` */
const BRACKET = /^\[(\d{1,3})\]$/;
/** 大题小计：`[Total: 7]` */
const TOTAL = /^\[Total:\s*(\d{1,3})\]$/;

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * @param {Array<{text?:string,x0?:number,x1?:number,top?:number,bottom?:number,page?:number,words?:Array}>} lines
 * @returns {{ parts: Array<{no:string,mark:number,page:number|null,top:number|null}>,
 *             totals: Array<{no:string,mark:number,page:number|null,top:number|null}>,
 *             problems: string[] }}
 */
export function extractQpPartMarks(lines) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const parts = [];
  const totals = [];
  const problems = [];

  let big = '';
  let letter = '';
  let roman = '';

  for (const line of all) {
    const ws = wordsOf(line);
    if (!ws.length) continue;
    const text = (line.text || ws.map((w) => w.text).join(' ')).trim();
    if (!text) continue;

    /* 大题号：行首、x<60、独占一词的纯整数 */
    for (const w of ws) {
      const t = w.text.trim();
      if (/^\d{1,2}$/.test(t) && (w.x0 || 0) < 60) {
        big = t;
        letter = '';
        roman = '';
        break;
      }
    }

    /* 小问号：`(a)` 在 x 60–85；`(i)` 在 x 85–115
     *
     * ⚠️ **同一行可能同时有字母小问和罗马小问**（实测 0625/31 的
     *   `(a)@72 (i)@96 For the graph …`）⇒ 不能 `break` 在第一个标签上，
     *   否则小问号只拿到 `(a)`、罗马层丢了 ⇒ 分值记到 `1(a)` 而不是 `1(a)(i)`。
     */
    for (const w of ws) {
      const t = w.text.trim();
      if (!PART_LABEL.test(t)) continue;
      const x = w.x0 || 0;
      const inner = t.slice(1, -1);
      if (x >= 60 && x < 85) {
        letter = inner;
        roman = '';
      } else if (x >= 85 && x < 120) {
        roman = inner;
      }
    }

    /* 分值标记 */
    for (const w of ws) {
      const t = w.text.trim();
      const bm = BRACKET.exec(t);
      if (bm) {
        const no = big ? `${big}${letter ? `(${letter})` : ''}${roman ? `(${roman})` : ''}` : '';
        if (!no) {
          problems.push(`分值标记 [${bm[1]}] 前面找不到题号（版式可能变了）`);
          continue;
        }
        parts.push({ no, mark: Number(bm[1]), page: line.page ?? null, top: line.top ?? null });
        break;
      }
      const tm = TOTAL.exec(t);
      if (tm) {
        if (!big) {
          problems.push(`大题小计 [Total: ${tm[1]}] 前面找不到大题号`);
        } else {
          totals.push({ no: big, mark: Number(tm[1]), page: line.page ?? null, top: line.top ?? null });
        }
        break;
      }
    }
  }

  if (!parts.length) problems.push('题面里没抽到任何 [N] 分值标记');
  return { parts, totals, problems };
}

/**
 * 每个大题的小问分值合计。
 * @returns {Map<string, number>}
 */
export function sumByBigQuestion(parts) {
  const out = new Map();
  for (const p of parts || []) {
    const big = String(p.no).match(/^(\d{1,2})/)?.[1] || '';
    if (!big) continue;
    out.set(big, (out.get(big) || 0) + (Number(p.mark) || 0));
  }
  return out;
}

export default { extractQpPartMarks, sumByBigQuestion };
