/**
 * en-qp-items.mjs —— 从**英语 qp（题卷）**里抽出「每道小题的题干 + 分值」。
 * 纯函数，不读文件、不联网。
 *
 * ## 英语 qp 的版式（实测 0500/11 s24）
 *
 *   Question 1
 *   (a) Give the three ways to travel that we might find ‘more interesting’ according to the text.
 *   • ...................................................................
 *   [1]
 *   (b) Using your own words, explain what the text means by:
 *   (i) ‘unusual types’ (line 3) ..........................
 *   ....... [2]
 *   (ii) ‘unforgettable experience’ (lines 3 and 4) .......
 *   ....... [2]
 *   [Total: 30]
 *
 * 要点：
 *   · 小问标记有两种：**字母** `(a)` 与**罗马数字** `(i)`；`(b)` 只是**引子**，
 *     真正的题是 `(b)(i)` / `(b)(ii)` ⇒ 字母标记后面若紧跟罗马标记，该字母是**前缀**。
 *   · 分值写成 `[1]`，可能**独占一行**，也可能跟在答题线后面（`....... [2]`）。
 *   · 答题线是长串点（`.`），要跳过。
 *   · 「Question 3」既可能是**题号标题**（独占一行），也可能出现在句子里
 *     （「... and answer Question 3 on this question paper.」）⇒ 只认**整行等于** `Question N`。
 */

import { cleanPdfText } from './paper-text.mjs';

/** 整行就是「Question N」的标题行。 */
const QUESTION_HEADING = /^Question\s+(\d{1,2})\s*$/;
/**
 * 小问标记：`(a)` / `(b)(i)` / `(iv)`
 *
 * ⚠️ **`i` 既是字母又是罗马数字** ⇒ 罗马那一支必须**排在前面**，
 *    否则 `(i)` 会被当成字母标记 ⇒ 1(b) / 1(d) / 2(a) / 2(b) 这类「引子」会被误当成题目，
 *    而真正的 1(b)(i) / 1(d)(i) 会变成无归属的 "1(i)"（实测踩过）。
 *    代价：第 9 个小问（字母 i）会被读成罗马数字 —— 0500/11 最多到 (f)，不受影响。
 */
const PART_MARKER = /^\(((?:[ivx]{1,4})|[a-z])\)(?:\(([a-z]|[ivx]{1,4})\))?/;/** 罗马数字（区分字母与罗马：`i`/`v`/`x` 既是字母也是罗马数字）。 */
const ROMAN = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x|xi|xii)$/;
/** 行尾分值 `[2]` */
const MARK_AT_END = /\[(\d{1,2})\]\s*$/;
/** 答题线：一长串点/下划线。 */
const ANSWER_LINE = /^[.\s_\u2026]{12,}$/;

/** 行尾的答题线（`‘unusual types’ (line 3) ........`）⇒ 只留前面的文字。 */
const TRAILING_DOTS = /\s*[.·_…]{3,}\s*$/;

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/** 是不是纯答题线（含尾部 [N]）。 */
function isAnswerLine(text) {
  const t = text.replace(/\[\d{1,2}\]\s*$/, '').trim();
  if (!t) return false;
  return /^[.\s_\u2026]{10,}$/.test(t);
}

/**
 * 抽英语 qp 的小题。
 *
 * @param {Array<{text?:string,top?:number,bottom?:number,page?:number,words?:Array}>} lines
 * @returns {{items: Array, questions: Array, problems: Array<string>}}
 */
export function extractEnglishQpItems(lines) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);

  /* ① 先扫出所有「小问标记」及其位置 */
  const markers = [];
  let question = null;
  /* 顺序扫描里维护「当前阅读文本」：页首的阅读指引（`Read Text A, …`），
     以及小题自己提到的（`According to Text B, …`）—— 前者管上下文，后者管精确归属。 */
  let currentReading = null;
  let headingReading = null;
  for (let i = 0; i < all.length; i += 1) {
    const line = all[i];
    const text = (line.text || '').trim();
    const readM = /Read\s+Text\s+([ABC])\b/.exec(text);
    if (readM) currentReading = `Text ${readM[1]}`;
    const qh = QUESTION_HEADING.exec(text);
    if (qh) {
      question = qh[1];
      headingReading = currentReading;
      continue;
    }
    if (!question) continue;
    const m = PART_MARKER.exec(text);
    if (!m) continue;
    const ownM = /\bText\s+([ABC])\b/.exec(text);
    const isRoman = ROMAN.test(m[1]);
    markers.push({
      idx: i,
      question,
      mark: m[1],
      letter: isRoman ? null : m[1],
      roman: isRoman ? m[1] : m[2] || null,
      text,
      reading: ownM ? `Text ${ownM[1]}` : currentReading,
      page: line.page ?? null,
      top: line.top ?? null
    });
  }

  /* ② 字母标记后面若紧跟罗马标记 ⇒ 该字母是**前缀**，本身不是一道题 */
  const items = [];
  for (let k = 0; k < markers.length; k += 1) {
    const mk = markers[k];
    const next = markers[k + 1];
    const isPrefix = !!mk.letter && !mk.roman && next && next.question === mk.question && !!next.roman;
    if (isPrefix) continue;
    let no;
    let parentMk = null;
    if (mk.roman && !mk.letter) {
      /* 罗马标记 ⇒ 归属到**上一个字母前缀**（同题） */
      let prefix = '';
      for (let j = k - 1; j >= 0; j -= 1) {
        if (markers[j].question !== mk.question) break;
        if (markers[j].letter && !markers[j].roman) {
          prefix = `(${markers[j].letter})`;
          parentMk = markers[j];
          break;
        }
      }
      if (!prefix) {
        problems.push(`小题标记「${mk.text.slice(0, 12)}」找不到所属的字母小问 ⇒ 跳过`);
        continue;
      }
      no = `${mk.question}${prefix}(${mk.roman})`;
    } else {
      no = `${mk.question}(${mk.letter})`;
    }

    /* ③ 题干 = 标记行起，直到答题线/下一标记为止；分值 = 第一个 [N] */
    const body = [];
    let mark = null;
    const end = k + 1 < markers.length && markers[k + 1].question === mk.question ? markers[k + 1].idx : all.length;
    for (let i = mk.idx; i < end; i += 1) {
      const t = (all[i].text || '').trim();
      if (i === mk.idx) {
        /* 标记行：去掉 `(a)` 标记、尾部的 `[N]` 分值与答题线 */
        const head = PART_MARKER.exec(t) ? t.replace(PART_MARKER, '').trim() : t;
        body.push(head.replace(MARK_AT_END, '').replace(TRAILING_DOTS, '').trim());
        const mm = MARK_AT_END.exec(t);
        if (mm) mark = Number(mm[1]);
        continue;
      }
      if (isAnswerLine(t)) {
        const mm = MARK_AT_END.exec(t);
        if (mm && mark === null) mark = Number(mm[1]);
        continue;
      }
      const mm = MARK_AT_END.exec(t);
      if (mm) {
        if (mark === null) mark = Number(mm[1]);
        body.push(t.replace(MARK_AT_END, '').trim());
        continue;
      }
      body.push(t.replace(TRAILING_DOTS, '').trim());
    }
    const text = cleanPdfText(
      body
        .filter((x) => x && !/^\[Total:/.test(x))
        .join('\n')
        .trim()
    );
    /* 子问（(i)(ii)）的**引子**（如「Using your own words, explain … underlined:」）不在子问里
       ⇒ 把引子的文字补在前面，题干才读得懂 */
    const lead = parentMk
      ? cleanPdfText((parentMk.text || '').replace(PART_MARKER, '').trim())
      : '';
    const fullText = lead && text && !text.startsWith(lead) ? `${lead}\n${text}` : text;
    items.push({
      no,
      question: mk.question,
      mark: mark,
      text: fullText,
      readingText: mk.reading,
      page: mk.page,
      top: mk.top
    });
  }

  /* ④ 「Question 3」这种**没有小问标记**的整题（英语 Q3 是「你扮演 Mike 写邮件」）
   *    ⇒ 从「Question N」标题行之后、下一题之前，取正文；分值取 `[Total: 25]`。 */
  const withParts = new Set(items.map((i) => i.question));
  /* 「[Total: N]」归属到它**之前最近的**那道大题 */
  const totalByQuestion = new Map();
  const headings = [];
  let lastQuestion = null;
  for (let i = 0; i < all.length; i += 1) {
    const t = (all[i].text || '').trim();
    const qh = QUESTION_HEADING.exec(t);
    if (qh) {
      lastQuestion = qh[1];
      headings.push({ question: qh[1], idx: i });
      continue;
    }
    const m = /^\[Total:\s*(\d{1,3})\]\s*$/.exec(t);
    if (m && lastQuestion) totalByQuestion.set(lastQuestion, Number(m[1]));
  }

  const questions = [...new Set([...withParts, ...totalByQuestion.keys(), ...headings.map((h) => h.question)])].sort(
    (a, b) => Number(a) - Number(b)
  );
  for (const q of questions) {
    const own = items.filter((i) => i.question === q);
    if (own.length) continue;
    /* 无小问的整题 */
    const head = headings.find((h) => h.question === q);
    if (!head) continue;
    const startIdx = head.idx;
    const body = [];
    let wholeMark = null;
    for (let i = startIdx + 1; i < all.length; i += 1) {
      const t = (all[i].text || '').trim();
      if (QUESTION_HEADING.test(t)) break;
      /* 整题的分值写在**答题线末尾**（实测 Q3 的 `[25]`）⇒ 答题线也要读分值 */
      const mm = MARK_AT_END.exec(t);
      if (mm && wholeMark === null) wholeMark = Number(mm[1]);
      if (isAnswerLine(t)) continue;
      if (/^\[Total:/.test(t)) continue;
      body.push(t);
    }
    items.push({
      no: q,
      question: q,
      mark: totalByQuestion.get(q) ?? wholeMark ?? null,
      text: cleanPdfText(body.join('\n').trim()),
      readingText: headingReading,
      page: all[startIdx]?.page ?? null,
      top: all[startIdx]?.top ?? null
    });
  }

  for (const it of items) {
    if (it.mark == null) problems.push(`小题 ${it.no}：题面上没读到分值`);
    if (!it.text) problems.push(`小题 ${it.no}：题面上没读到题干`);
  }
  if (!items.length) problems.push('英语 qp 里没抽到任何小题 ⇒ 标记识别可能失效');

  items.sort((a, b) => {
    const an = Number(a.no.match(/^\d{1,2}/)?.[0] || 0);
    const bn = Number(b.no.match(/^\d{1,2}/)?.[0] || 0);
    if (an !== bn) return an - bn;
    return a.no.localeCompare(b.no);
  });

  return { items, questions, problems };
}

export default { extractEnglishQpItems };
