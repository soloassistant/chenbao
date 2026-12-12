/**
 * CAIE 客观题（MC）抽取 —— 纯函数，零 I/O。
 *
 * 为什么要有这一层：`src/data/paperStructures.json` 里的题面不能手写（正文数字一律派生），
 * 也不能直接塞 PDF 文本层的原文（公式乱码、页眉页脚、图注）。这一层把
 * 「PDF 文本层 → 题号 / 题干 / 4 个选项」做成**可单测的纯函数**，
 * 门禁直接调用它断言行为，抽取流水线也调用同一份实现。
 *
 * ## 输入契约：按坐标重建过的「视觉行」
 *
 * PDF 文本层的**内容流顺序 ≠ 阅读顺序**（实测：9701 第 4 页的表格题被排到第 8 题前面，
 * 导致题号与题目整体错位）。所以输入不是原始 `text`，而是
 * `.tools/lib/pdf_lines.py` 按 y 聚类、按 x 排序重建出来的 `lines`：
 *
 *   ⚠️ 2026-12-10 起，行重建改用 **pdfplumber 的字级坐标**（旧实现用 pypdf 的文本
 *   矩阵 `tm[4]`，同一文本对象里的多个 run 共享同一个 x ⇒ 行内顺序退化成内容流
 *   顺序 ⇒ 对**重排版**的转载版（dynamicpapers）选项字母会跑到行中间，实测
 *   9701/11 双源逐题只对上 0/34，看着像「内容分歧」其实是行重建缺陷）。
 *   换引擎后 8 份卷题面 100% 对上。代价见 `pdf_lines.py` 的说明。
 *
 *   [{ page: 3, lines: ['3', '1 A single-celled organism swims towards a source of light.',
 *                       'Which characteristics of living things does this behaviour involve?',
 *                       'A growth and excretion', 'B growth and sensitivity', ...] }]
 *
 * 重建之后，三科 MC 卷的版式**完全一致**：
 *
 *   · 题目首行 = `题号 + 题干开头`：`1 What is an SI base quantity?`
 *   · 选项行 = `字母 + 选项文字`：`A ampere`
 *   · 一行里也可能塞四个选项：`A ± 1.0% B ± 1.5% C ± 3.0% D ± 6.0%`
 *   · 页码是**单独一行**的裸数字（`2`）⇒ 不是题号（题号后面一定带题干）。
 *
 * ## 实测到的坑（都在代码注释里标了出处）
 *
 *  ① **选项文字可能整行都在选项里**（`A ± 1.0% B ± 1.5% …`）⇒ 要能一行切四个。
 *  ② **题干里会出现 `A , B , C and D all have …`**（CAIE 的说明句）⇒ 它长得像选项行，
 *     但它后面没有 B/C/D 三个选项行 ⇒ 不能当成选项块，否则会把下一题的选项吞掉。
 *  ③ **表格题**：选项是表格单元合并出来的碎片（`good when solidreacts64`）⇒ 不可用，
 *     必须排除（`optionsLookMerged`），不能把碎片当选项发给用户。
 *  ④ **图题**：选项在图上，文本层只有 `A B` 这种字母对 ⇒ 凑不齐 A/B/C/D ⇒ 排除。
 *  ⑤ **卷首常量表**（`1 u = 1.66 × 10–27 kg`）不能当题号 ⇒ 题干要有实词。
 *  ⑥ **页眉页脚/水印**必须先清掉，否则 `PapaCambridge · …` 会混进题干。
 *  ⑦ **文本层乱码**（源站字体编码问题，实测两类：字母整体移位
 *     `)LJXUH VKRZV WKH SODQ RI D JDUGHQ`、Latin-1 扩展区高位字符
 *     `Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×`）⇒ 乱码题**不许入库**（判 `stem-garbled` /
 *     `options-garbled`）。判定用**共享实现** `src/data/paperTextQuality.ts`
 *     （由 `./ts-shared.mjs` 加载）⇒ 与双源核验、门禁同源，不会分叉。
 */

import { detectTextGarble } from './ts-shared.mjs';

export { detectTextGarble };

/* ------------------------------------------------------------------ *
 * 清洗
 * ------------------------------------------------------------------ */

/** 明显不是正文的行（页眉、页脚、水印、条码、印章、目录说明）。 */
const NOISE_PATTERNS = [
  /PapaCambridge/i,
  /Downloaded from/i,
  /Licensed for hosting/i,
  /Re-uploading, mirroring/i,
  /Trace ID:/i,
  /DO NOT WRITE IN THIS MARGIN/i,
  /© Cambridge University Press/i,
  /Cambridge International AS & A Level/i,
  /^\s*\[?Turn over/i,
  /^\s*\d{4,}\s*$/, // 条码 / 追踪码
  /^\s*\*+\s*$/,
  /^\s*\*\s*\d{6,}\s*\*\s*$/, // 考生号条（` * 0000800000002 *`）
  /^\s*DFD\s*$/,
  /^\s*BLANK PAGE\s*$/i,
  /^\s*Additional page\s*$/i,
  /^\s*Permission to reproduce/i,
  /^\s*IB26\s/,
  /^\s*DC \(WW\)/,
  /^\s*Cambridge IGCSE/i,
  /^\s*FIRST LANGUAGE ENGLISH/i,
  /^\s*Paper \d+/i,
  /^\s*\d+\s+(hours?|hour \d+ minutes)\s*$/i,
  /^\s*\d+ minutes\s*$/i,
  /^\s*You must answer/i,
  /^\s*You will need/i,
  /^\s*INSTRUCTIONS\s*$/i,
  /^\s*INFORMATION\s*$/i,
  /^\s*Soft (clean eraser|pencil)/i,
  /^\s*MARK SCHEME\s*$/i,
  /^\s*Published\s*$/i,
  /^\s*Question Answer Marks\s*$/i,
  /^\s*The total mark for this paper is/i,
  /^\s*The number of marks for each question/i,
  /^\s*For each question there are/i,
  /^\s*Answer all questions/i,
  /^\s*Follow the instructions/i,
  /^\s*Write in soft pencil/i,
  /^\s*Write your name/i,
  /^\s*Do not use correction fluid/i,
  /^\s*Do not write on any bar codes/i,
  /^\s*You may use a calculator/i,
  /^\s*Each correct answer will score/i,
  /^\s*Any rough working should be/i,
  /^\s*This document (has|consists)/i,
  /^\s*This mark scheme shows/i,
  /^\s*We cannot discuss/i,
  /^\s*Max(imum)? Mark:/i
];

/**
 * 单行清洗：去噪 → 折叠空白。返回 '' 表示这行被丢掉。
 *
 * @param {string} raw
 */
export function cleanLine(raw) {
  const line = String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200f\u2028\u2029]/g, '')
    /* 去掉行首的项目符号（`• `、`· `）：否则 `• There are forty questions…`
     * 这类说明行匹配不上噪声表 ⇒ 会污染第一题的题干。
     * ⚠️ 不剥 `*`：考生号条 `* 0000800000002 *` 要靠噪声表整条丢掉，
     * 剥掉前导 `*` 之后它会变成 `0000800000002 *` ⇒ 噪声表就认不出来了。 */
    .replace(/^[\u2022\u2023\u00b7]\s+/, '')
    .trim();
  if (!line) return '';
  if (NOISE_PATTERNS.some((re) => re.test(line))) return '';
  // Cambridge 印章（自定义字体编码）：高位字符 + 长大写串
  if (/[\u0080-\uffff]/.test(line) && /[A-Z]{6,}/.test(line)) return '';
  // 页眉：`9702/11/M/J/26`
  if (/^\d{4}\/\d{2}\/M\/J\/\d{2}/.test(line)) return '';
  return line.replace(/\s+/g, ' ').trim();
}

/**
 * 逐页清洗（输入是坐标重建过的 `lines`）。
 *
 * @param {{page:number,lines:string[]}[]} pages
 */
export function cleanPages(pages) {
  return (pages || []).map((p) => ({
    page: p.page,
    lines: (p.lines || []).map((line) => cleanLine(line)).filter(Boolean)
  }));
}

/* ------------------------------------------------------------------ *
 * 选项切分
 * ------------------------------------------------------------------ */

/**
 * 一行里的选项标记：`A`、`B`、`C`、`D`。
 *
 * 判定规则（每条都有实测出处）：
 *   · 字母必须在**行首**（CAIE 的选项永远顶格）⇒ `A , B , C and D all have …`
 *     这种说明句虽然也以 A 开头，但它的选项文字以 `,` 开头 ⇒ 直接判不是选项行；
 *   · 行内可能有多个选项（`A 8 B 5 C 3 D 1`、`A ± 1.0% B ± 1.5% …`）⇒ 按
 *     **期望的下一个字母**（B→C→D）依次找「独立成词」的字母标记，
 *     避免把选项正文里的字母误当成标记。
 *
 * @returns {{letter:string,text:string}[]|null}
 */
export function splitOptionLine(line) {
  const raw = String(line ?? '').trim();
  if (!raw) return null;
  const head = /^([A-D])\s+(.*)$/.exec(raw);
  if (!head) return null;
  const firstText = head[2].trim();
  // 选项文字不能以标点开头（`A , B , C and D …` 是题干里的说明句，不是选项）
  if (!firstText || /^[,.;:)\]]/.test(firstText)) return null;

  const options = [];
  let cur = { letter: head[1], text: '' };
  let textStart = head[0].length - firstText.length;
  for (const next of ['B', 'C', 'D']) {
    const at = findStandaloneLetter(raw, next, textStart);
    if (at < 0) break;
    const text = raw.slice(textStart, at).trim();
    if (!text) break;
    cur.text = text;
    options.push(cur);
    cur = { letter: next, text: '' };
    textStart = at + 1;
  }
  const lastText = raw.slice(textStart).trim();
  if (!lastText) return options.length ? options : null;
  cur.text = lastText;
  options.push(cur);
  return options;
}

/**
 * 在 `text` 里从 `from` 起找「独立成词」的字母标记（前面是空白或行首，后面是空白或行尾）。
 * @returns {number} 命中的下标；找不到返回 -1
 */
function findStandaloneLetter(text, letter, from) {
  let idx = from;
  for (;;) {
    const at = text.indexOf(letter, idx);
    if (at < 0) return -1;
    const before = at > 0 ? text[at - 1] : ' ';
    const after = at + 1 < text.length ? text[at + 1] : ' ';
    if (/\s/.test(before) && (/\s/.test(after) || at + 1 === text.length)) return at;
    idx = at + 1;
  }
}

/**
 * 找出「选项块」：字母顺序必须是 A → B → C → D。
 *
 * 两种形态（都有实测出处）：
 *   · 一行四个：`A ± 1.0% B ± 1.5% C ± 3.0% D ± 6.0%`
 *   · 每行一个，**且选项文字可以跨行**：
 *       `A The horizontal and vertical components of acceleration are both zero at the highest point of`
 *       `the motion.`          ← 续行，要并进上一个选项
 *
 * 图题（选项在图上，文本层只有裸字母 `A` `B` `C` `D`）⇒ 凑不齐 ⇒ 不产生选项块。
 *
 * @param {{page:number,text:string}[]} items
 * @param {number} [from] 起始下标（含）
 * @param {number} [to]   结束下标（不含）
 * @returns {{start:number,end:number,options:string[],page:number}[]}
 */
export function findOptionBlocks(items, from = 0, to = items.length) {
  const blocks = [];
  const letters = ['A', 'B', 'C', 'D'];
  for (let i = Math.max(0, from); i < Math.min(to, items.length); i += 1) {
    const first = splitOptionLine(items[i].text);
    if (!first || first.length === 0 || first[0].letter !== 'A') continue;
    let expect = 0;
    const texts = [];
    let cur = null;
    let j = i;
    let ok = true;
    while (j < Math.min(to, items.length) && expect < 4) {
      const opts = splitOptionLine(items[j].text);
      if (opts && opts.length) {
        for (const o of opts) {
          if (expect >= 4 || o.letter !== letters[expect]) {
            ok = false;
            break;
          }
          cur = { letter: o.letter, text: o.text };
          texts.push(cur);
          expect += 1;
        }
        if (!ok) break;
      } else if (expect === 0) {
        ok = false;
        break;
      } else {
        /* 续行：并进上一个选项（实测 9702 第 5 题的 C/D 选项都跨行） */
        cur.text += ` ${items[j].text}`;
      }
      j += 1;
    }
    if (ok && expect === 4) {
      blocks.push({ start: i, end: j - 1, options: texts.map((t) => t.text), page: items[i].page });
      i = j - 1;
    }
  }
  return blocks;
}

/* ------------------------------------------------------------------ *
 * 题号识别
 * ------------------------------------------------------------------ */

/**
 * 题干是否像真的题干（用来挡掉卷首常量表 `1 u = 1.66 × 10–27 kg`）。
 *
 * 判据：至少有两个「≥2 个字母」的词。`u = 1.66 × 10–27 kg` 只有 `kg` ⇒ 判否。
 */
export function stemLooksReal(stem) {
  const words = String(stem || '').split(/\s+/).filter(Boolean);
  const real = words.filter((w) => /[A-Za-z]{2,}/.test(w));
  return real.length >= 2;
}

/**
 * 题干里提到图/表 ⇒ 文本层没有图，必须告诉用户去哪看。
 *
 * ⚠️ 要能匹配**复数**（`The diagrams show …`、`cross-sections through a root and a stem`）：
 * 早先用 `/\b(diagram|…)\b/` 时 `diagrams` 匹配不上 ⇒ 图题不带「图见原卷第 N 页」提示，
 * 被门禁 C8 抓出来（实测 0610 第 12/17 题）。
 */
export function needsFigureNote(stem) {
  return /\b(diagrams?|graphs?|figures?|photographs?|micrographs?|photomicrographs?|shows?|shown|showing|sketches|tables?)\b/i.test(
    String(stem || '')
  );
}

/**
 * 选项文字是不是「表格单元合并出来的碎片」。
 *
 * 实测有两种版式（同一道 9701 第 6 题，换行重建引擎后形态不同）：
 *
 *   ① 数字在词尾：`good when solidreacts64` / `always poorinsoluble113`
 *      ⇒ **小写字母紧跟数字**（`s64` / `e113`）⇒ 两个单元被拼到一行了。
 *   ② 数字在词首：`64 reacts good when solid` / `113 insoluble always poor`
 *      ⇒ **行首是 ≥2 位裸数字 + 至少两个小写词**（表格的数值列排在最左）。
 *
 * 另有第三类会被规则 ① 顺带命中：**上标被拉平**（实测 9702 第 10 题
 * `5 × 10³ kg` ⇒ `103kg`）⇒ 读成「103 kg」是**错的** ⇒ 同样不许入库。
 *
 * 正常选项不会命中：`CO2`（大写+1位数字）、`60Co`（大写+小写）、`13 N`（有空格）、
 * `1200 cm3`（行首数字但只有一个词，且 `cm` 只有 2 个字母）、
 * `123 counts per second`（测量值形态，规则 ③ 显式豁免）。
 */
export function optionsLookMerged(options) {
  return (options || []).some((o) => {
    const t = String(o);
    /* ① 小写字母紧跟 ≥2 位数字（`solidreacts64`）/ ② ≥2 位数字紧跟小写字母（`103kg`） */
    if (/[a-z]\d{2,}/.test(t)) return true;
    if (/\d{2,}[a-z]/.test(t)) return true;
    /* ③ 表格的数值列排在最左：行首 ≥2 位数字，后面跟**至少两个**小写词
     *    （实测 9701 s26 第 6 题：`64 reacts good when solid`）。
     *    ⚠️ 豁免「测量值」形态（`123 counts per second`）：`N <单位> per <单位>`
     *    是合法选项，不是碎片（实测：不豁免会误伤 0625 s24/21 第 36 题）。 */
    if (/^\d{2,}\s+[a-z]{3,}\s+[a-z]{2,}/.test(t) && !/^\d[\d.,]*\s+\w+\s+per\s+\w+/i.test(t)) return true;
    return false;
  });
}

/**
 * 这段文本是不是**文本层乱码**（源站字体编码问题）。
 *
 * 判定逻辑在 `src/data/paperTextQuality.ts`（共享纯函数），这里只是转出，
 * 好让门禁直接断言**抽取器**的行为，而不是断言一个中间层的副本。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function textLooksGarbled(text) {
  return detectTextGarble(String(text ?? '')).garbled;
}

/* ------------------------------------------------------------------ *
 * 主解析
 * ------------------------------------------------------------------ */

/**
 * 解析一份 MC 卷（输入：坐标重建过的页）。
 *
 * @param {{page:number,lines:string[]}[]} pages
 * @returns {{no:string,page:number,stem:string,options:string[],ok:boolean,hasFigure:boolean,reason:string}[]}
 */
export function parseMcLayout(pages) {
  const cleaned = cleanPages(pages);
  const items = [];
  for (const p of cleaned) {
    for (const text of p.lines) items.push({ page: p.page, text });
  }

  const blocks = findOptionBlocks(items);
  void blocks;

  /** 是不是题目首行：`题号 + 题干开头`。 */
  const questionStart = (text) => {
    const m = /^(\d{1,2})\s+(.+)$/.exec(text);
    if (!m) return null;
    if (!stemLooksReal(m[2])) return null;
    return { no: Number(m[1]), stem: m[2] };
  };

  /**
   * 预扫：按出现顺序接受**题号递增**的题目起点。
   *
   * 为什么不能「看到 `数字 + 空格` 就算题目」：题干里会出现编号列表
   * （实测 9701 第 16 题的题干里有 `2 NaOH(aq) reacts with NH4C l (aq).`）
   * ⇒ 必须靠「题号必须比上一个题号大」把它挡掉（它比上一个题号小 ⇒ 挡掉）。
   */
  const starts = [];
  let lastNo = 0;
  for (let i = 0; i < items.length; i += 1) {
    const q = questionStart(items[i].text);
    if (!q || q.no <= lastNo) continue;
    starts.push({ idx: i, no: q.no, stem: q.stem });
    lastNo = q.no;
  }

  const questions = [];
  for (let k = 0; k < starts.length; k += 1) {
    const start = starts[k];
    const nextStart = k + 1 < starts.length ? starts[k + 1].idx : items.length;

    /* 选项块必须落在「本题起点」与「下一题起点」之间 —— 否则会把下一题的选项吞进来
     * （实测：9701 第 1 题的选项在图上，文本层只有 `A B`）。 */
    const scoped = findOptionBlocks(items, start.idx + 1, nextStart);
    const block = scoped.length ? scoped[0] : null;

    const stemLines = [start.stem];
    let endIdx;
    if (block) {
      for (let j = start.idx + 1; j < block.start; j += 1) stemLines.push(items[j].text);
      endIdx = block.end;
    } else {
      for (let j = start.idx + 1; j < nextStart; j += 1) stemLines.push(items[j].text);
      endIdx = nextStart - 1;
    }
    const stem = stemLines.join(' ').replace(/\s+/g, ' ').trim();

    let reason = '';
    /* 乱码优先：题干是乱码时「选项在图上」这类原因没有意义 —— 先把题面取回来再说。 */
    const stemGarbled = textLooksGarbled(stem);
    const optionsGarbled = !!block && block.options.some((o) => textLooksGarbled(o));
    if (stemGarbled) reason = 'stem-garbled';
    else if (optionsGarbled) reason = 'options-garbled';
    else if (!block) reason = 'options-not-in-text-layer';
    else if (optionsLookMerged(block.options)) reason = 'options-merged-table-cells';

    questions.push({
      no: String(start.no),
      page: items[start.idx].page,
      stem,
      options: block ? block.options : [],
      ok: !!block && !reason,
      hasFigure: needsFigureNote(stem),
      reason
    });
  }
  return questions;
}
