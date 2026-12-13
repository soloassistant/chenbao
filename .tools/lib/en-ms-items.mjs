/**
 * en-ms-items.mjs —— 从**英语 ms（评分标准）**里抽出「每道小题的分值 + 官方给分说明 + 分档表」。
 * 纯函数，不读文件、不联网。
 *
 * ## 为什么英语要单独一套
 *
 * 英语 ms 的结构与数学**完全不同**（实测 0500/11 s24，2026-12-13）：
 *
 *   · 数学 ms 是「给分码表」（B1 / M1 / A1…），一行一个给分点 ⇒ 可以**勾选求和**。
 *   · 英语 ms 是**三块**：
 *       ① `Overview of items for Question N`（Item | 考点 | Marks）⇒ 每道小题的分值；
 *       ② `Question | Answer | Marks`（Question | Answer | Marks）⇒ 每道小题的**官方给分说明**；
 *       ③ `Marking criteria for Question N`（Level | Marks | Description）⇒ 开放题的**分档标准**。
 *     开放题（1(f) / 2(d) / 3）没有「给分码」可勾 ⇒ 英语只能**手工自评分**，
 *     守卫是「自评分 ∈ [0, 官方分值]」，不是「给分点合计 == 官方分值」。
 *
 * ## 列边界：**两张表的表头含义不同**（实测踩坑）
 *
 *   · `Question | Answer | Marks`（第 ② 块）：表头是**居中**在各自列上方的
 *     —— `Question` 标签在 x=45–92.6（题号列 45–95），
 *        `Answer`  标签在 x=282.7–322.4（**答案正文实际从 x=104 开始**），
 *        `Marks`   标签在 x=515.5–547.3（分值数字在 x=544.7–550.8）。
 *     ⇒ 只能信 `Marks` 标签（Marks 列很窄，标签≈列），其余按相对位置切：
 *        questionRight = Question标签.x1 + 2；marksLeft = Marks标签.x0 - 6；marksRight = Marks标签.x1 + 6。
 *   · `Item | … | Marks`（第 ① 块）与 `Level | Marks | Description`（第 ③ 块）：
 *     表头是**左对齐**在列首的 ⇒ 边界 = 「下一个表头词的 x0 - 6」。
 *
 * ## 输出
 *
 * {
 *   items: [{ no, mark, aoMarks:[{ao,mark}], criteria, page, top, bottom, bands:[{level,marks,text}] }],
 *   questions: [{ no, total, items:[no] }],
 *   maxMark, problems
 * }
 */

import { splitCriteria } from './paper-text.mjs';

const HEADER_ITEM = /^item$/i;const HEADER_QUESTION = /^question$/i;
const HEADER_ANSWER = /^answer$/i;
const HEADER_MARKS = /^marks$/i;
const HEADER_LEVEL = /^level$/i;
const HEADER_DESCRIPTION = /^description$/i;

/** 小题号：1(a) / 1(b)(i) / 2(a)(iv) / 2(d) / 3 */
const ITEM_NO = /^\d{1,2}(?:\([a-z]\))?(?:\([ivx]+\))?$/;
/** 「Overview of items for Question 1」 */
const OVERVIEW_HEADING = /overview\s+of\s+items\s+for\s+question\s+(\d+)/i;
/** 「Marking criteria for Question 1(f)」 / 「Marking Criteria for Question 3」 */
const CRITERIA_HEADING = /marking\s+criteria\s+for\s+question\s+([\d()a-z]+)/i;
/** 页眉/页脚/说明行 */
const NOISE = [/^©/, /Cambridge University Press/, /^PUBLISHED$/i, /Page\s+\d+\s+of\s+\d+/i];

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

function findWord(ws, re) {
  return ws.find((w) => re.test(w.text.trim())) || null;
}

/**
 * 按「左对齐表头」推导**列边界**。
 *
 * ⚠️ 这里**只返回边界**，不返回词 —— 词要按**数据行**去切。
 *   （第一版在这里直接把表头行的词返回了 ⇒ 数据行切出来的是「Level / Marks / Description」
 *     这些表头词 ⇒ 分档表与概览表的数据行全部落空。实测：英语 0500/11 的
 *     `1(f)` 分值读成 undefined、分档表 0 条。）
 *
 * 列 i 的范围 = [标签i.x0 - 6, 标签i+1.x0 - 6)，最后一列到行尾。
 */
function colBoundsFromHeaders(headers) {
  const cols = headers.map((h) => ({ name: h.name, x0: h.x0 - 6, x1: Infinity }));
  for (let i = 0; i < cols.length - 1; i += 1) cols[i].x1 = headers[i + 1].x0 - 6;
  return cols;
}

/** 按列边界把**一行**的词分到各列（每个词归到中心点所在的列）。 */
function assignToCols(cols, ws) {
  const out = cols.map(() => []);
  for (const w of ws) {
    const cx = (w.x0 + w.x1) / 2;
    let idx = 0;
    for (let i = 0; i < cols.length; i += 1) {
      if (cx >= cols[i].x0 && cx < cols[i].x1) {
        idx = i;
        break;
      }
      if (cx >= cols[i].x1) idx = i;
    }
    out[idx].push(w);
  }
  return out;
}

/**
 * 抽英语 ms 的小题分值 / 给分说明 / 分档表。
 *
 * @param {Array<{text?:string,top?:number,bottom?:number,page?:number,words?:Array}>} lines
 */
export function extractEnglishMs(lines) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const items = new Map();
  const bands = new Map();
  const questionOrder = [];

  let mode = null; // 'overview' | 'qa' | 'band'
  let cols = null; // 当前表的列边界
  let currentQuestion = null; // overview / criteria 归属的题号
  let currentItem = null; // qa 表里正在写的题

  const ensureItem = (no) => {
    if (!items.has(no)) {
      items.set(no, {
        no,
        mark: null,
        aoMarks: [],
        criteria: '',
        page: null,
        top: null,
        bottom: null,
        bands: []
      });
      const q = no.match(/^(\d{1,2})/);
      const qno = q ? q[1] : no;
      if (!questionOrder.includes(qno)) questionOrder.push(qno);
    }
    return items.get(no);
  };

  for (const line of all) {
    const ws = wordsOf(line);
    if (!ws.length) continue;
    const text = (line.text || ws.map((w) => w.text).join(' ')).trim();
    if (NOISE.some((re) => re.test(text))) continue;

    /* ── 切表头 ── */
    const wItem = findWord(ws, HEADER_ITEM);
    const wQuestion = findWord(ws, HEADER_QUESTION);
    const wAnswer = findWord(ws, HEADER_ANSWER);
    const wMarks = findWord(ws, HEADER_MARKS);
    const wLevel = findWord(ws, HEADER_LEVEL);
    const wDesc = findWord(ws, HEADER_DESCRIPTION);

    if (wItem && wMarks) {
      /* ① Overview 表：Item | 考点 | Marks（左对齐表头） */
      const aoWord = ws.find((w) => /assessment|objectives/i.test(w.text));
      mode = 'overview';
      cols = colBoundsFromHeaders([
        { name: 'item', x0: wItem.x0 },
        { name: 'ao', x0: aoWord ? aoWord.x0 : wMarks.x0 },
        { name: 'marks', x0: wMarks.x0 }
      ]);
      currentItem = null;
      continue;
    }
    if (wLevel && wMarks && wDesc) {
      /* ③ 分档表：Level | Marks | Description（左对齐表头） */
      mode = 'band';
      cols = colBoundsFromHeaders([
        { name: 'level', x0: wLevel.x0 },
        { name: 'marks', x0: wMarks.x0 },
        { name: 'desc', x0: wDesc.x0 }
      ]);
      currentItem = null;
      continue;
    }
    if (wQuestion && wAnswer && wMarks) {
      /* ② Question | Answer | Marks（表头居中 ⇒ 只信 Marks 列 + Question 右缘） */
      mode = 'qa';
      cols = {
        questionRight: wQuestion.x1 + 2,
        answerLeft: wQuestion.x1 + 4,
        marksLeft: wMarks.x0 - 6,
        marksRight: wMarks.x1 + 6
      };
      currentItem = null;
      continue;
    }

    const ov = OVERVIEW_HEADING.exec(text);
    if (ov) {
      currentQuestion = ov[1];
      mode = null;
      continue;
    }
    const cr = CRITERIA_HEADING.exec(text);
    if (cr) {
      currentQuestion = cr[1];
      mode = null;
      continue;
    }

    if (!mode || !cols) continue;

    if (mode === 'overview') {
      const [itemCol, aoCol, markCol] = assignToCols(cols, ws);
      const no = itemCol.map((w) => w.text).join('').trim();
      const mk = markCol.map((w) => w.text).join('').trim();
      const m = Number(mk);
      if (!ITEM_NO.test(no)) {
        /* 概览表的**续行**（同一小题的第二个考点行，item 列为空）⇒ 归属到上一小题
           （实测 1(f) 的 `R1, R2 and R5 10` + `W2 and W3 5` ⇒ 15 分）。 */
        if (currentItem && Number.isFinite(m)) {
          currentItem.mark = (currentItem.mark || 0) + m;
          currentItem.aoMarks.push({ ao: aoCol.map((w) => w.text).join(' ').trim(), mark: m });
        }
        continue;
      }
      const it = ensureItem(no);
      if (Number.isFinite(m)) {
        it.mark = (it.mark || 0) + m;
        it.aoMarks.push({ ao: aoCol.map((w) => w.text).join(' ').trim(), mark: m });
      }
      currentItem = it;
      continue;
    }

    if (mode === 'qa') {
      const qWords = ws.filter((w) => w.x1 <= cols.questionRight);
      const no = qWords.map((w) => w.text).join('').trim();
      const aWords = ws.filter((w) => w.x0 >= cols.answerLeft && w.x1 <= cols.marksLeft);
      const mWords = ws.filter((w) => w.x0 >= cols.marksLeft && w.x1 <= cols.marksRight);
      if (ITEM_NO.test(no)) {
        const it = ensureItem(no);
        const mk = mWords.map((w) => w.text).join('').trim();
        const m = Number(mk);
        if (Number.isFinite(m) && m > 0) it.mark = m;
        it.page = line.page ?? it.page;
        it.top = line.top ?? it.top;
        it.bottom = line.bottom ?? it.bottom;
        currentItem = it;
        if (aWords.length) it.criteria = `${it.criteria} ${aWords.map((w) => w.text).join(' ')}`.trim();
        continue;
      }
      /* 续行：答案正文 / 分值（2(d) 跨页时 Marks 列会空） */
      if (currentItem) {
        if (aWords.length)
          currentItem.criteria = `${currentItem.criteria} ${aWords.map((w) => w.text).join(' ')}`.trim();
        const mk = mWords.map((w) => w.text).join('').trim();
        const m = Number(mk);
        if (Number.isFinite(m) && m > 0 && currentItem.mark === null) currentItem.mark = m;
        if (line.page != null) currentItem.bottom = line.bottom ?? currentItem.bottom;
      }
      continue;
    }

    if (mode === 'band') {
      const [levelCol, markCol, descCol] = assignToCols(cols, ws);
      const level = levelCol.map((w) => w.text).join('').trim();
      if (!/^\d{1,2}$/.test(level)) continue;
      const it = ensureItem(currentQuestion || level);
      const band = {
        level: Number(level),
        marks: markCol.map((w) => w.text).join(' ').trim(),
        text: descCol.map((w) => w.text).join(' ').trim()
      };
      const last = it.bands[it.bands.length - 1];
      if (last && last.level === band.level) {
        last.marks = band.marks;
        last.text = `${last.text} ${band.text}`.trim();
      } else {
        it.bands.push(band);
      }
      continue;
    }
  }

  const list = [...items.values()].sort((a, b) => {
    const an = Number(a.no.match(/^\d{1,2}/)?.[0] || 0);
    const bn = Number(b.no.match(/^\d{1,2}/)?.[0] || 0);
    if (an !== bn) return an - bn;
    return a.no.localeCompare(b.no);
  });

  /* `Answer` 列开头是**题面复述** ⇒ 切出真正的给分说明（复述部分单独留档） */
  for (const it of list) {
    const raw = it.criteria;
    const split = splitCriteria(raw);
    it.criteria = split.criteria;
    it.restated = split.restated;
    it.answerFull = raw;
  }

  const questions = questionOrder.map((q) => {
    const own = list.filter((i) => (i.no.match(/^\d{1,2}/)?.[0] || '') === q);
    return { no: q, total: own.reduce((s, i) => s + (i.mark || 0), 0), items: own.map((i) => i.no) };
  });
  const maxMark = questions.reduce((s, q) => s + q.total, 0);

  for (const it of list) {
    if (!it.mark) problems.push(`小题 ${it.no}：没读到官方分值`);
    if (!it.criteria && !it.bands.length) problems.push(`小题 ${it.no}：没读到官方给分说明`);
  }
  if (!list.length) problems.push('英语 ms 里没抽到任何小题 ⇒ 表头识别可能失效');

  return { items: list, questions, maxMark, problems };
}

export default { extractEnglishMs };
