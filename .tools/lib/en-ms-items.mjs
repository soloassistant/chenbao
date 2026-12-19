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
import { isBulletWord } from './award-points.mjs';

const HEADER_ITEM = /^item$/i;const HEADER_QUESTION = /^question$/i;
const HEADER_ANSWER = /^answer$/i;
const HEADER_MARKS = /^marks$/i;
const HEADER_LEVEL = /^level$/i;
const HEADER_DESCRIPTION = /^description$/i;

/** 小题号：1(a) / 1(b)(i) / 2(a)(iv) / 2(d) / 3 */
const ITEM_NO = /^\d{1,2}(?:\([a-z]\))?(?:\([ivx]+\))?$/;

/**
 * Marks 列 → 分值。
 *
 * ⚠️ 2026-12-13 实测：Marks 列**不一定是数字**。物理/化学的 structured 卷写的是
 * **给分码**（`B1` / `M1` / `A3` / `B2FT` / `*M1`），`Number('B1')` 是 NaN
 * ⇒ 那批卷的小题 mark 全是 null，合计 0，被正确拒收（0625/31、9702/21 等 8 份）。
 *
 * 括号里的 `(C1)` / `(C2)` 是 **communication mark 的说明**（x 位置与主码同列），
 * 不是独立分值 ⇒ 只取**第一个**能解析的码。
 *
 * 认不出 ⇒ null（不猜）。
 */
export function markFromToken(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  /* 纯数字优先（生物 / 数学卷就是数字） */
  if (/^\d{1,3}$/.test(t)) return Number(t);
  /* `(C1)` / `(C2)` = communication mark 的**说明**（已含在主码里），不是独立分值。
     ⚠️ 它们的 x 位置与主码同列，会被算进 Marks 列 ⇒ 不排除就会把整卷分值算高
     （实测 0625/31：不排除时 106 分，排除后回到 80）。 */
  if (/^\(C\d{1,2}\)$/.test(t)) return null;
  /* 给分码：B1 / M1 / A3 / C1 / B2FT / *M1 / (B1) */
  const m = /\(?\*?([BMAC])(\d{1,2})(?:FT)?\)?/.exec(t);
  if (m) return Number(m[2]);
  return null;
}

/**
 * 这个 Marks 单元格是不是**给分码**（`B1` / `M1` / `A3` …）而不是纯数字。
 *
 * 为什么需要区分：续行累加只对**给分码**成立 —— 一个答案要点一个码，多行 = 多个点。
 * 纯数字的续行往往是**跨页重复**同一行（页眉重排），累加会把卷面总分算高
 * （实测 0500/11：不区分时从 80 涨到 110）。
 */
export function isMarkCode(text) {
  const t = String(text || '').trim();
  if (!t || /^\d{1,3}$/.test(t)) return false;
  return /^\*?[BMAC]\d{1,2}(?:FT)?$/.test(t);
}
/** 「Overview of items for Question 1」 */
const OVERVIEW_HEADING = /overview\s+of\s+items\s+for\s+question\s+(\d+)/i;
/** 「Marking criteria for Question 1(f)」 / 「Marking Criteria for Question 3」 */
const CRITERIA_HEADING = /marking\s+criteria\s+for\s+question\s+([\d()a-z]+)/i;
/** 页眉/页脚/说明行 */
const NOISE = [/^©/, /Cambridge University Press/, /^PUBLISHED$/i, /Page\s+\d+\s+of\s+\d+/i, /Mark Scheme/i];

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
/**
 * @param {Array} lines  ms 的行（带词级坐标）
 * @param {{officialTotal?: number|null}} [opts]
 *   `officialTotal` = 这份卷的官方总分（qp 封面 + ms 封面两份独立声明的一致性结论）。
 *   给了它，overview / qa 分值冲突时就能用**外部锚点**选对一边；不给则保守用 qa。
 */
export function extractEnglishMs(lines, opts = {}) {
  const officialTotal = Number.isFinite(Number(opts.officialTotal)) ? Number(opts.officialTotal) : null;
  const problems = [];
  /** 留痕（不阻断）：overview 与 qa 分值不一致这类「已知形态差异」。 */
  const notes = [];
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
        /**
         * qa 表独立累加的分值。
         *
         * ⚠️ 必须与 `mark` 分开（2026-12-13 实测回归）：数学卷**同时**有
         * overview 表（`Item | 考点 | Marks`）和 qa 表（`Question | Answer | Marks`），
         * 两边都描述同一批小题。直接把 qa 值叠加进 `mark` ⇒ 9709/11 从 75 分
         * 虚增到 168 分（overview 算一遍、qa 又算一遍），而 168 恰好不等于官方 75
         * ⇒ 整卷被拒收 —— 本来是「可用」的卷被自己的修复弄坏了。
         *
         * 现在：`mark` 只由 overview 写；qa 写 `qaMark`；最后按「有 overview 就用
         * overview，没有才用 qaMark」取值，两者都有但不等 ⇒ 记 problem（互证失败）。
         */
        qaMark: 0,
        /** overview 表里这道小题占了几行（>1 = 拆成了内容分 + 写作分 + 分档行，累加值不可信） */
        ovRows: 0,
        aoMarks: [],
        criteria: '',
        /**
         * 官方给分说明里的**要点分组**（英语写法：行首项目符号）。
         *
         * ⚠️ 项目符号的字形被 pdfplumber 抽成了**空文本的词**（宽 ~5pt，x=104），
         *   真正的文字从 x=125.2 起 ⇒ 「行首有那个空词」= 这一行是一个要点的开头，
         *   缩进更深的行是它的**续行**（同一个要点）。
         *
         * 实测 0500/11 的 1(b)(i)：两组（`strange / curious / …` 与 `forms / kinds / …`）
         *   ⇒ 官方写「both strands」⇒ 2 个要素点。
         */
        groups: [],
        groupTextX: null,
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
          currentItem.ovRows += 1;
          currentItem.aoMarks.push({ ao: aoCol.map((w) => w.text).join(' ').trim(), mark: m });
        }
        continue;
      }
      const it = ensureItem(no);
      if (Number.isFinite(m)) {
        it.mark = (it.mark || 0) + m;
        it.ovRows += 1;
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
      /**
       * 要点分组的行级判定：
       *   · 行首第一个词**文本为空** ⇒ 那是项目符号字形 ⇒ 这一行开一个**新要点**
       *   · 行首 x 不比要点文字起点更靠右 ⇒ 上一要点的**续行**
       *   · 其余 ⇒ 普通说明行（进 criteria，不进要点）
       */
      const noteGroup = (it, words) => {
        if (!words.length) return;
        const first = words[0];
        const isBullet = isBulletWord(first);
        const body = isBullet ? words.slice(1) : words;
        const bodyText = body.map((w) => w.text).join(' ').trim();
        if (isBullet) {
          if (!bodyText) return;
          const bx = body.length ? body[0].x0 : first.x1;
          it.groups.push({ text: bodyText, x: bx });
          if (it.groupTextX == null) it.groupTextX = bx;
          return;
        }
        const gx = it.groupTextX;
        if (gx != null && first.x0 >= gx - 1 && it.groups.length) {
          const last = it.groups[it.groups.length - 1];
          last.text = `${last.text} ${bodyText}`.trim();
        }
      };
      if (ITEM_NO.test(no)) {
        const it = ensureItem(no);
        const mk = mWords.map((w) => w.text).join('').trim();
        const m = markFromToken(mk);
        if (m != null && m > 0) it.qaMark = m;   // 题号行：重置（不是累加）
        it.page = line.page ?? it.page;
        it.top = line.top ?? it.top;
        it.bottom = line.bottom ?? it.bottom;
        currentItem = it;
        if (aWords.length) {
          it.criteria = `${it.criteria} ${aWords.map((w) => w.text).join(' ')}`.trim();
          noteGroup(it, aWords);
        }
        continue;
      }
      /* 续行：答案正文 / **追加给分码**
       *
       * ⚠️ 续行的 Marks 列要给分码**累加**：实测 0625/31 的 `1(a)(i)` 是两行
       *    各一个 `B1`（两个答案要点各 1 分）⇒ 只取第一行 = 少一半分。
       *    但累加只能写进 `qaMark`，不能写 `mark`（见 ensureItem 的注释）。
       */
      if (currentItem) {
        if (aWords.length) {
          currentItem.criteria = `${currentItem.criteria} ${aWords.map((w) => w.text).join(' ')}`.trim();
          noteGroup(currentItem, aWords);
        }
        const mk = mWords.map((w) => w.text).join('').trim();
        const m = markFromToken(mk);
        if (m != null && m > 0) {
          /* 给分码 ⇒ 累加（多行 = 多个得分点）；纯数字 ⇒ 只在还没值时赋值（防跨页重复累加） */
          if (isMarkCode(mk)) currentItem.qaMark = (currentItem.qaMark || 0) + m;
          else if (!currentItem.qaMark) currentItem.qaMark = m;
        }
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

  /* ── 分值定档：qa 优先，没 qa 才用 overview；两者都有但不一致 ⇒ 互证失败 ──
   *
   * `qaMark` 来自 qa 表（`Question | Answer | Marks`）：**一行一题、直接给出分值**，
   * 精度最高。`mark` 来自 overview 表（`Item | 考点 | Marks`）：同一小题可能拆成
   * 多行（内容分 + 写作分 + 分档行），累加容易多算 —— 实测 0500/11 的 `1(f)`
   * 真值 15（内容 10 + 写作 5），overview 累加出 45。
   *
   * ⇒ **以 qa 为准**，overview 只当交叉校验（不等就记 problem，不静默）。
   */
  /* ── 分值定档：overview ↔ qa 冲突时，用**官方总分当裁判** ──
   *
   * 一份卷的 ms 里，同一批小题可能被写两遍：
   *   · overview 表（`Item | 考点 | Marks`）：按考点拆行，累加后**有时正确**（9709/21 = 50）、
   *     **有时超量**（0500/11 的 1(f) 累加出 45，真值 15）。
   *   · qa 表（`Question | Answer | Marks`）：一行一题直接给分值，**有时漏点**
   *     （9709/21 的 qa 只抽到 46）。
   *
   * ⇒ 光说「谁优先」两边都会被另一个打死。正确做法是**让官方总分来裁决**：
   *   两种口径各算一遍整卷合计，取更接近官方声明的那一边。
   *   没有官方总分（调用方没给）⇒ 用 qa（它是单行直接值，比累加稳）。
   */
  const sumOf = (pick) => list.reduce((s, it) => s + (pick(it) || 0), 0);
  const sumOv = sumOf((it) => (it.mark != null ? it.mark : null));
  const sumQa = sumOf((it) => (it.qaMark > 0 ? it.qaMark : null));
  let preferOverview;
  if (officialTotal != null) {
    preferOverview = Math.abs(sumOv - officialTotal) < Math.abs(sumQa - officialTotal);
  } else {
    preferOverview = false;
  }

  for (const it of list) {
    const ov = it.mark;
    const qa = it.qaMark || 0;
    if (ov != null && qa > 0) {
      if (ov !== qa) notes.push(`小题 ${it.no}：overview ${ov} ≠ qa ${qa}（用 ${preferOverview ? 'overview' : 'qa'}）`);
      it.mark = preferOverview ? ov : qa;
    } else if (qa > 0) {
      it.mark = qa;
    } else if (ov != null) {
      it.mark = ov;
    }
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

  return { items: list, questions, maxMark, problems, notes };
}

export default { extractEnglishMs };
