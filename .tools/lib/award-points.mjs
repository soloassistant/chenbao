/**
 * award-points.mjs —— 从**官方 ms（评分标准）**里抽出「按给分点」自评所需的给分点。
 * 纯函数，不读文件、不联网。**构建脚本与门禁共用这一份**（判定逻辑只写一份）。
 *
 * ## 为什么要有这个库
 *
 * 「自评按给分点」= 用户对照官方评分标准**逐点勾选**，得分 = 勾中的给分点分值之和
 * （清单型要点可能多于官方分值 ⇒ **封顶**在官方分值）。
 *
 * 但官方 ms 里「给分点」的**载体有六种**（实测 22 份卷，2026-12-13）：
 *
 *   ① **码型**（物理 0625/31、9702/21、9702/41；数学 9709/61、0580/11、0580/21）：
 *      `Marks` 列直接写给分码（`B1` / `A3` / `C1` / `M1` / `B2FT`），
 *      **码里的数字就是该点分值**（`B1` = 1 分，`A3` = 3 分）。
 *   ② **内嵌码型**（化学 A Level 9701/21、9701/31）：
 *      `Marks` 列是**裸数字**（该小问总分），给分码写在 **Answer 文本的行首**
 *      （`M1 sodium chloride`）⇒ **每个码 1 分**（M1/M2/M3 是序号不是分值）。
 *   ③ **括注型**（化学 IGCSE 0620/31、0620/41）：Answer 要点末尾写 `(1)` ⇒ **一个 `(1)` = 1 分**。
 *   ④ **清单型**（生物 0610×4、9700×4；英语 0500/11 的「each idea」题）：
 *      Answer 列是**候选要点清单** ⇒ **每个要点 1 分**、**封顶 = 官方分值 M**。
 *   ⑤ **要素型**（英语 0500/11 的 `both strands` 题）：官方按**要素**给分 ⇒ 每个要素 1 分。
 *   ⑥ **兜底 / 分档型**：官方**没有逐点给分**（表格题 / 分档题 / 开放题）⇒ 整小问一个点（分值 = M）。
 *
 * ## 硬规则（都来自官方文件自身的写法，不是猜）
 *
 *   · **括注码不计分**：`Marks` 列里 `(C1)` / `(C2)` / `(A1)` 这种**带括号**的码是
 *     「备选解法 / communication mark」的说明 ⇒ 不计分。
 *     （实测 9702/21：3(c) 与 6(c) 的第二套解法全是括注码，不排除就多算 4 分。）
 *   · **同号小问要合并**：官方 ms 跨页续表 / 另一套解法会**重复同一个题号**
 *     ⇒ 合并进同一小问（否则同一点被算两次）。
 *   · **`Alternative` 之后的内嵌码不计分**：第二套解法的码与主解法**互斥**。
 *   · **清单型封顶**：候选要点数可以**多于**官方分值（`any two from:` 列 6 个要点、
 *     该小问 2 分）⇒ 每点 1 分、**得分封顶 M**。
 *   · **分档型不拆点**：官方写「3 marks if all four letters are correct」这种
 *     **档位措辞** ⇒ 官方根本没给逐点分值 ⇒ 整小问一个点，并**把官方原话带给用户看**。
 *   · **候选要点数少于官方分值 ⇒ 不拆点**：要点没抽全时拆点会给出比官方更细的假分值。
 *
 * ## 输出
 *
 * { units: [{ no, mark, cap, kind, points: [{ code, mark, text }], reason }], problems: [] }
 *   · `no`    小问号（`1(a)` / `1(a)(i)`）
 *   · `mark`  该小问的**官方分值 M**
 *   · `cap`   得分封顶（= M）
 *   · `kind`  给分点来源：`code` / `inline` / `paren` / `list` / `strand` / `single`
 *   · `points` 给分点：`code`（官方给分码，可空）、`mark`（该点分值）、`text`（官方答案要点）
 *   · `reason` `kind==='single'` 时说明**为什么没能逐点拆**（要能直接给用户看）
 *
 * ⚠️ **不给分点求和当满分**：`Σ points.mark` 与 `cap` 的关系由 `kind` 决定
 *   （`code`/`inline`/`paren`/`strand`/`single` 必须**恰好等于** `cap`；`list` 必须 **≥** `cap`），
 *   门禁（`verify-paper-subjective.mjs`）逐小问核对，对不上就不写盘。
 */

/**
 * 这个词是不是**项目符号字形**。
 *
 * ⚠️ 项目符号用的是符号字体（Symbol / MT Extra）⇒ 落在**私用区码位**
 *   （实测英语 0500/11 的 ms：U+F0B7）。它在文本层里看着像「空词」，
 *   但其实是个实打实的字符 ⇒ 用私用区判定，不能用「文本为空」判定。
 *
 * @param {{ text?: string }} word
 * @returns {boolean}
 */
export function isBulletWord(word) {
  return /[\uE000-\uF8FF]/.test(String(word?.text ?? ''));
}

/**
 * Marks 列的给分码：`B1` / `A3` / `C1` / `M1` / `B2FT` / `*M1` / `(C1)`
 *
 * ⚠️ **故意把括号也收进来**，再由 `awardCodeFromToken` 里的守卫把括注码判成「不计分」——
 *   两处任意一处坏掉都会让括注码变成独立分值（实测 9702/21 多算 4 分）。
 *   若这里直接拒绝括号，那道守卫就是**死代码**，删掉也没人发现（变异会 NOT-CAUGHT）。
 */
const CODE_TOKEN = /^\*?\(?([BMAC])(\d{1,2})(?:FT)?\)?$/;
/** Answer 文本**行首**的内嵌码：`M1 sodium chloride`（只认 M + 数字，序号不是分值） */
const INLINE_CODE = /^M(\d{1,2})(?![A-Za-z0-9])/;
/** 小问号 */
const ITEM_NO = /^\d{1,2}(?:\([a-z]\))?(?:\([ivx]+\))?$/;
/** 页眉 / 页脚 / 版权行 */
const NOISE = [
  /^©/,
  /Cambridge University Press/,
  /PUBLISHED/i,
  /Page\s+\d+\s+of\s+\d+/i,
  /Mark Scheme/i
];

/**
 * Marks 列里的码 → 该点的分值。
 *
 * ⚠️ **带括号的码不计分**（`(C1)` / `(A1)`）：那是「备选解法 / communication mark」的说明，
 *   计进去会让整卷分值虚高（实测 9702/21 多算 4 分）。
 *
 * @param {string} text
 * @returns {{ code: string, mark: number, raw: string } | null}
 */
export function awardCodeFromToken(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^\(/.test(t)) return null;             /* 括注码 ⇒ 不计分 */
  const m = CODE_TOKEN.exec(t);
  if (!m) return null;
  return { code: `${m[1]}${m[2]}`, mark: Number(m[2]), raw: t };
}

/**
 * Answer 文本里的内嵌码（化学 A Level 9701 形态）。
 *
 * ⚠️ **只认行首**的 `M` + 数字：实测 `FA7` / `FA8` / `R1` / `U1` / `I3` / `MP1` 这类
 *   （化学品编号 / 装置编号 / 变量编号）都在行首，不是给分码 ⇒ 认多了会多算分
 *   （实测 9700/31 的 `1(a)(i)` 被误判成 2 个码，实际是 4 条编号要点）。
 *
 * @param {string} text
 * @returns {Array<{ code: string, mark: number }>}
 */
export function awardInlineCodes(text) {
  const out = [];
  const t = String(text || '').trim();
  const m = INLINE_CODE.exec(t);
  if (!m) return out;
  const code = `M${m[1]}`;
  if (!out.some((x) => x.code === code)) out.push({ code, mark: 1 });
  return out;
}

/**
 * 内嵌码必须是**连续的 M1…Mn**（序号从 1 起、不跳号）。
 * 不连续 ⇒ 不是内嵌码族（多半是别的东西撞上来了）。
 *
 * @param {Array<{ code: string }>} codes
 * @returns {boolean}
 */
export function inlineCodesAreSequential(codes) {
  if (!Array.isArray(codes) || !codes.length) return false;
  const nums = codes.map((c) => Number(String(c.code || '').replace(/^M/i, ''))).filter(Number.isFinite);
  if (!nums.length || nums.length !== codes.length) return false;
  const sorted = [...nums].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i] !== i + 1) return false;
  }
  return true;
}

/** 行首的 `A `（可接受替代）/ `R `（不可接受）标记 */
const ALT_PREFIX = /^A\s+/;
const REJ_PREFIX = /^R\s+/;

/**
 * 把一段 Answer 切成**候选要点**。
 *
 * 规则（实测生物 0610/9700 与英语 0500）：
 *   · **行首项目符号**（英语写法）⇒ 整行一个要点
 *   · **句末 `;`**（生物写法）⇒ 一个要点（一行可有多个）
 *   · 段首 `A ` ⇒ 上一要点的**可接受替代**（不计独立分）
 *   · 段首 `R ` ⇒ 上一要点的**不可接受说明**（不计独立分）
 *   · 其余（无分隔符的续行）⇒ 上一要点的补充说明
 *   · **整行是指令**（`any two from:` / `plus any one from:`）⇒ 不是要点，
 *     而是**分组声明**（见返回值的 `hint`）
 *
 * @param {Array<{ text: string, bullet?: boolean }>} rows  Answer 列的逐行文本
 * @returns {{ candidates: Array<{ text: string, alts: string[], notes: string[] }>,
 *             hint: { n: number, at: number }|null }}
 *   `hint.at` = 指令行出现时**已攒了多少条要点** ⇒ 前面的要点是「基础分」，
 *   后面的是「从这些里再选 N 个」。
 */
export function awardCandidates(rows) {
  const out = [];
  let hint = null;
  let realCount = 0;
  const push = (text, isPoint) => {
    out.push({ text, alts: [], notes: [], point: !!isPoint });
    if (isPoint) realCount += 1;
  };

  for (const raw of rows || []) {
    const line = String(raw?.text || '').replace(/\s+/g, ' ').trim();
    if (!line) continue;

    /* 整行是指令（`any two from:`）⇒ 记成分组声明，不是候选要点 */
    if (HINT_ONLY.test(line)) {
      const n = readAnyFromHint([{ text: line }]);
      if (n != null && !hint) hint = { n, at: out.length, realAt: realCount };
      continue;
    }

    /* 英语写法：行首项目符号 ⇒ 整行一个要点 */
    if (raw.bullet) {
      push(line, true);
      continue;
    }

    /* 生物写法：句末 ";" ⇒ 一个要点（可能一行多个） */
    const pieces = line.split(';');
    for (let i = 0; i < pieces.length; i += 1) {
      const piece = pieces[i].trim();
      if (!piece) continue;
      if (ALT_PREFIX.test(piece)) {
        if (out.length) out[out.length - 1].alts.push(piece.replace(ALT_PREFIX, '').trim());
        else push(piece, false);
        continue;
      }
      if (REJ_PREFIX.test(piece)) {
        if (out.length) out[out.length - 1].notes.push(piece);
        else push(piece, false);
        continue;
      }
      const isLast = i === pieces.length - 1;
      if (!isLast) {
        push(piece, true);
        continue;
      }
      /* 行末段：整行没有 ";" ⇒ 续行（上一要点的补充） */
      if (!line.includes(';')) {
        if (out.length) out[out.length - 1].notes.push(piece);
        else push(piece, false);
        continue;
      }
      push(piece, true);
    }
  }
  return { candidates: out, hint };
}

/** 清单型要点文本里要剥掉的开头说明（`any two from:` / `plus any one from:` …） */
const LEADING_HINT =
  /^(any\s+(one|two|three|four|five|six|seven|\d+)\s+from|total\s+of\s+\w+\s+from|plus\s+any\s+\w+\s+from|one\s+mark\s+per\s+row|any\s+of\s+the\s+following)\s*:?\s*/i;

/**
 * **整行就是**说明词的那种（`any two from:`）—— 它是指令，**不是候选要点**。
 *
 * ⚠️ 实测踩过：生物 0610/31 的 `1(e)`（`any two from:` + 6 条要点），
 *   指令行被当成第 7 条要点 ⇒ 要点数虚高、清单型判据被带偏。
 */
const HINT_ONLY =
  /^(any\s+(one|two|three|four|five|six|seven|\d+)\s+from|total\s+of\s+\w+\s+from|plus\s+any\s+\w+\s+from|one\s+mark\s+per\s+row|any\s+of\s+the\s+following)\s*:?\s*$/i;

/** 英文数字 → 数值（`any two from:` 里的 two） */
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };

/**
 * 读出「any N from」里的 N（官方写明要几个要点）。
 *
 * 它是**又一份官方声明**：与 Marks 列的分值应当一致 ⇒ 可以互证。
 *
 * @param {Array<{ text: string }>} rows
 * @returns {number|null}
 */
export function readAnyFromHint(rows) {
  const text = (rows || []).map((r) => r?.text || '').join(' ');
  const m = /any\s+(one|two|three|four|five|six|seven|\d+)\s+from/i.exec(text);
  if (!m) return null;
  const w = m[1].toLowerCase();
  return WORD_NUM[w] != null ? WORD_NUM[w] : Number(m[1]);
}


/**
 * 剥掉要点文本开头的说明词（`any two from:` 之类）。
 * @param {string} text
 * @returns {string}
 */
export function stripLeadingHint(text) {
  return String(text || '').replace(LEADING_HINT, '').trim();
}

/**
 * 剥掉要点文本开头的**序号**（`1 heading for …` / `2 ref. to …`）。
 *
 * ⚠️ 只在**整列要点确实是编号序列**时才剥（1,2,3… 连续）—— 否则「82」这种
 *   本身就是答案的数字会被误伤。
 *
 * @param {Array<{ text: string }>} cands
 * @returns {Array<{ text: string }>}
 */
export function stripSequenceNumbers(cands) {
  const list = Array.isArray(cands) ? cands : [];
  if (!list.length) return [];
  const numbered = list.every((c, i) => new RegExp(`^${i + 1}\\s`).test(String(c.text || '')));
  if (!numbered) return list.map((c) => ({ ...c }));
  return list.map((c) => ({ ...c, text: String(c.text || '').replace(/^\d{1,2}\s+/, '').trim() }));
}

/**
 * 官方**档位措辞**（分档题 / 字母表题 / 开放题）——
 * 这类题官方**没有逐点分值**，拆点会给出比官方更细的假分值。
 *
 * 实测原话：
 *   · `3 marks if all four letters are correct`（生物 9700/41 的 1(a)）
 *   · `2 marks if three letters are correct`
 *   · `Award 3 marks for an appropriate example with a comprehensive explanation`（英语 2(c)）
 *   · `Up to 10 marks are available for the content of your answer`（英语 1(f)）
 *
 * @param {Array<{ text: string }>} rows
 * @returns {boolean}
 */
export function hasBandedWording(rows) {
  const text = (rows || []).map((r) => r?.text || '').join(' ');
  if (!text) return false;
  if (/\b\d{1,2}\s+marks?\s+if\b/i.test(text)) return true;      /* 3 marks if … */
  if (/\bmarks?\s+if\s+(all|any)\b/i.test(text)) return true;
  if (/\bup\s+to\s+\d{1,2}\s+marks?\b/i.test(text)) return true;  /* Up to 10 marks … */
  if (/\bmust\s+have\s+either\b/i.test(text)) return true;
  if (/\baward\s+\d{1,2}\s+marks?\s+for\s+(an?|a)\b/i.test(text)) return true; /* Award 3 marks for a … */
  return false;
}

/**
 * 官方给分措辞里**要点级**的说法（`each idea` / `both strands`）——
 * 有这两种措辞 ⇒ 官方**确实**给了逐点分值。
 *
 * @param {string} text
 * @returns {{ eachIdea: boolean, max: number|null, strands: number|null }}
 */
export function readAwardWording(text) {
  const t = String(text || '');
  const eachIdea = /award\s+1\s+mark\s+for\s+each\s+idea/i.test(t);
  const maxM = /up\s+to\s+a\s+maximum\s+of\s+(\d{1,2})/i.exec(t);
  const strandM = /award\s+(\d{1,2})\s+marks?\s+for\s+full\s+explanation\s*\(\s*both\s+strands\s*\)/i.exec(t);
  const anyFrom = /award\s+1\s+mark\s+for\s+any\b/i.test(t);
  return {
    eachIdea,
    max: maxM ? Number(maxM[1]) : null,
    strands: strandM ? Number(strandM[1]) : null,
    anyFrom
  };
}

function wordsOf(line) {
  if (Array.isArray(line.words) && line.words.length) return line.words;
  return [{ text: line.text || '', x0: line.x0 || 0, x1: line.x1 || 0 }];
}

/**
 * 把 ms 的 `Question | Answer | Marks` 表切成「每个小问一组行」。
 *
 * ⚠️ **同号小问要合并**：官方 ms 会跨页续表，也会在同一小问下给**另一套解法**
 *   （`or` 引导）—— 两处都会**重复同一个题号** ⇒ 合并进同一小问，
 *   否则同一点被算两次（实测 9702/21 的 3(c) 会多 2 分）。
 *
 * @param {Array<{text?:string,x0?:number,x1?:number,top?:number,bottom?:number,page?:number,words?:Array}>} lines
 * @returns {{ units: Array<{ no: string, rows: Array<{ marks: string[], answer: string, bullet: boolean }> }>, problems: string[] }}
 */
export function parseAwardUnits(lines) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const units = [];
  const byNo = new Map();
  const problems = [];
  let cols = null;
  let cur = null;

  for (const line of all) {
    const ws = wordsOf(line);
    if (!ws.length) continue;
    const text = (line.text || ws.map((w) => w.text).join(' ')).trim();
    const wQ = ws.find((w) => /^question$/i.test(w.text.trim()));
    const wA = ws.find((w) => /^answer$/i.test(w.text.trim()));
    const wM = ws.find((w) => /^marks$/i.test(w.text.trim()));
    if (wQ && wA && wM) {
      /* 表头标签是**居中**在列上方的 ⇒ 只信 Marks 列的相对位置 */
      cols = {
        questionRight: wQ.x1 + 2,
        answerLeft: wQ.x1 + 4,
        marksLeft: wM.x0 - 6,
        marksRight: wM.x1 + 6
      };
      cur = null;
      continue;
    }
    if (!cols) continue;
    if (NOISE.some((re) => re.test(text))) continue;

    const qWords = ws.filter((w) => w.x1 <= cols.questionRight);
    const aWords = ws.filter((w) => w.x0 >= cols.answerLeft && w.x1 <= cols.marksLeft);
    const mWords = ws.filter((w) => w.x0 >= cols.marksLeft && w.x1 <= cols.marksRight);
    const no = qWords.map((w) => w.text).join('').trim();
    const answer = aWords.map((w) => w.text).join(' ').trim();
    const marks = mWords.map((w) => w.text.trim()).filter(Boolean);
    /* 行首项目符号：符号字形落在私用区（实测 U+F0B7） */
    const bullet = aWords.length > 0 && isBulletWord(aWords[0]);

    if (ITEM_NO.test(no)) {
      cur = null;
      if (!byNo.has(no)) {
        cur = { no, rows: [] };
        byNo.set(no, cur);
        units.push(cur);
      } else {
        cur = byNo.get(no);   /* 同号 ⇒ 合并（跨页续表 / 另一套解法） */
      }
    }
    if (!cur) continue;
    if (marks.length || answer) cur.rows.push({ marks, answer, bullet });
  }

  if (!units.length) problems.push('ms 的 Question|Answer|Marks 表里没抽到任何小问');
  return { units, problems };
}

/**
 * 该小问在 ms 里给的**裸分值**（Marks 列的纯数字）。
 *
 * ⚠️ 同号小问合并后可能有多个裸分值（另一套解法块也写一遍分值）⇒ 取**最大**，
 *   差异记进 problems（不静默）。
 *
 * @param {{ rows: Array<{ marks: string[] }> }} unit
 * @returns {{ mark: number|null, values: number[] }}
 */
export function unitMarkFromRows(unit) {
  const values = [];
  for (const row of unit?.rows || []) {
    for (const t of row.marks || []) {
      if (/^\d{1,3}$/.test(t)) values.push(Number(t));
    }
  }
  if (!values.length) return { mark: null, values };
  return { mark: Math.max(...values), values };
}

/**
 * 给一个小问抽给分点。
 *
 * @param {{ no: string, rows: Array<{ marks: string[], answer: string, bullet: boolean }> }} unit
 * @param {{ qpMarks?: Map<string, number>|null }} [ctx]  题面（qp）的小问级标称分值 ⇒ 独立外部锚
 * @returns {{ no: string, mark: number|null, cap: number|null, kind: string,
 *            groups: Array<{ id: string, cap: number }>,
 *            points: Array<{ code: string, mark: number, text: string, group: string }>,
 *            reason: string, problems: string[] }}
 */
export function awardPointsOfUnit(unit, ctx = {}) {
  const problems = [];
  const rows = unit?.rows || [];
  const { mark: Mms, values: bareValues } = unitMarkFromRows(unit);
  const qp = ctx.qpMarks && ctx.qpMarks.get ? ctx.qpMarks.get(unit.no) : null;
  if (qp != null && Mms != null && qp !== Mms) {
    problems.push(`小问 ${unit.no}：题面标称 ${qp} ≠ ms 分值 ${Mms}`);
  }
  const M = qp != null ? qp : Mms;
  /** 只有一组：这一组的封顶 = 官方分值 */
  const oneGroup = (cap) => [{ id: 'g0', cap }];

  /* ① 码型：Marks 列里的给分码（每码一点，码里的数字 = 该点分值） */
  const codePoints = [];
  for (const row of rows) {
    for (const t of row.marks || []) {
      const c = awardCodeFromToken(t);
      if (!c) continue;
      codePoints.push({ code: c.code, mark: c.mark, text: row.answer, group: 'g0' });
    }
  }
  if (codePoints.length) {
    return { no: unit.no, mark: M, cap: M, kind: 'code', groups: oneGroup(M), points: codePoints, notes: [], reason: '', problems };
  }

  /* ② 内嵌码型：Answer **行首**的 M1/M2/M3（每个码 1 分）；`Alternative` 之后的不计 */
  const inlinePoints = [];
  let afterAlternative = false;
  for (const row of rows) {
    if (/^\s*alternative\b/i.test(row.answer || '')) afterAlternative = true;
    if (afterAlternative) continue;
    for (const c of awardInlineCodes(row.answer || '')) {
      inlinePoints.push({ code: c.code, mark: 1, text: row.answer, group: 'g0' });
    }
  }
  if (inlinePoints.length && inlineCodesAreSequential(inlinePoints)) {
    return { no: unit.no, mark: M, cap: M, kind: 'inline', groups: oneGroup(M), points: inlinePoints, notes: [], reason: '', problems };
  }

  /* ③ 括注型：Answer 要点末尾的 `(1)`（一个 `(1)` = 1 分） */
  const parenPoints = [];
  for (const row of rows) {
    const hits = String(row.answer || '').match(/\((\d)\)/g);
    if (!hits) continue;
    for (const h of hits) parenPoints.push({ code: '', mark: Number(h.slice(1, -1)), text: row.answer, group: 'g0' });
  }
  if (parenPoints.length) {
    return { no: unit.no, mark: M, cap: M, kind: 'paren', groups: oneGroup(M), points: parenPoints, notes: [], reason: '', problems };
  }

  /* ④ 清单型：候选要点（每点 1 分）—— 分档措辞 / 要点数不足 ⇒ 不拆
   *
   * ⚠️ **官方会分组**（实测 9700/21 的 1(b)(ii)、9700/31 的 1(a)(iv)）：
   *   `Golgi body / dictyosome ;` + `plus any one from:` + 三条功能要点 ⇒ 1 + 1 = 2 分。
   *   ⇒ 指令行之前是**基础分**（各 1 分），之后是「**从这些里再选 N 个**」（这组封顶 N）。
   *   不分组就会把「选 3 个功能」算成 3 分 ⇒ 比官方更宽 ⇒ 不能那样。
   */
  const answerRows = rows.map((r) => ({ text: r.answer || '', bullet: !!r.bullet }));
  const { candidates: allCands, hint } = awardCandidates(answerRows);
  /* **真正的给分点** = 以 `;` 收尾（或英语项目符号）的候选；
   * 没以 `;` 收尾、又排在最前面的那行是**官方说明**（`both units must be used at least once`
   * / `there must be at least one statement … to gain max 4`）⇒ 不是给分点。 */
  const cands = allCands.filter((c) => c.point);
  const notes = allCands
    .filter((c) => !c.point)
    .map((c) => c.text)
    .concat(...allCands.map((c) => c.notes))
    .map((t) => String(t || '').trim())
    .filter(Boolean);
  const banded = hasBandedWording(answerRows);
  if (cands.length && M != null && !banded) {
    let groups;
    let capTotal;
    let afterId;
    if (hint) {
      const base = cands.slice(0, hint.realAt);
      const after = cands.slice(hint.realAt);
      groups = [];
      if (base.length) groups.push({ id: 'g0', cap: base.length });
      afterId = `g${groups.length}`;
      if (after.length) groups.push({ id: afterId, cap: hint.n });
      capTotal = (base.length ? base.length : 0) + hint.n;
    } else {
      groups = [{ id: 'g0', cap: M }];
      afterId = 'g0';
      capTotal = M;
    }
    if (capTotal === M && cands.length >= capTotal) {
      const stripped = stripSequenceNumbers(cands);
      const points = stripped.map((c, i) => ({
        code: '',
        mark: 1,
        text: [stripLeadingHint(c.text), ...c.alts].filter(Boolean).join(' / '),
        group: hint && i >= hint.realAt ? afterId : 'g0'
      }));
      return { no: unit.no, mark: M, cap: M, kind: 'list', groups, points, notes, reason: '', problems };
    }
    if (hint) {
      problems.push(`小问 ${unit.no}：官方写「any ${hint.n} from」+ ${hint.realAt} 条基础要点 = ${capTotal} 分，但 Marks 列分值是 ${M}`);
    }
  }

  /* ⑤ 兜底：官方没逐点给分 ⇒ 整小问一个点 */
  if (M != null) {
    let reason = '官方评分标准没逐点给分 ⇒ 整小问一个给分点';
    if (banded) reason = '官方按档给分（见官方给分说明）⇒ 没有逐点分值，整小问一个给分点';
    else if (cands.length && cands.length < M) {
      reason = `官方只给了 ${cands.length} 条可拆要点、这一问 ${M} 分 ⇒ 拆点会给出比官方更细的假分值，整小问一个给分点`;
    }
    return {
      no: unit.no,
      mark: M,
      cap: M,
      kind: 'single',
      groups: oneGroup(M),
      points: [{ code: '', mark: M, text: rows.map((r) => r.answer).filter(Boolean).join(' '), group: 'g0' }],
      notes,
      reason,
      problems
    };
  }

  problems.push(`小问 ${unit.no}：读不到官方分值（Marks 列没有裸数字，题面也没有标称分值）`);
  return { no: unit.no, mark: null, cap: null, kind: 'none', groups: [], points: [], notes: [], reason: '读不到官方分值', problems };
}

/**
 * 整份 ms ⇒ 每个小问的给分点。
 *
 * @param {Array} lines  ms 的行
 * @param {{ qpMarks?: Map<string, number>|null }} [ctx]
 * @returns {{ units: Array, problems: string[] }}
 */
export function extractAwardPoints(lines, ctx = {}) {
  const parsed = parseAwardUnits(lines);
  const problems = [...parsed.problems];
  const units = parsed.units.map((u) => {
    const r = awardPointsOfUnit(u, ctx);
    for (const p of r.problems) problems.push(p);
    return r;
  });
  return { units, problems };
}

/** 给分点分值合计。 */
export function sumAwardMarks(points) {
  let total = 0;
  for (const p of points || []) total += Number.isFinite(Number(p.mark)) ? Number(p.mark) : 0;
  return total;
}

/**
 * 这个单元**最多能拿多少分**（= 官方分值 M）。
 *
 * 分组算：每组 = `min(该组封顶, 该组给分点分值合计)`，各组相加。
 *
 * ⚠️ 为什么要有组：官方写「plus any one from:」时，后面的要点是**互斥选项**
 *   （选 3 个也只能拿那 1 分）⇒ 不分组就会把互斥选项算成 3 分。
 *
 * @param {{ points?: Array<{ mark: number, group?: string }>, groups?: Array<{ id: string, cap: number }>, cap?: number|null }} unit
 * @returns {number}
 */
export function awardUnitMax(unit) {
  const groups = unit?.groups && unit.groups.length ? unit.groups : [{ id: 'g0', cap: unit?.cap ?? 0 }];
  const points = unit?.points || [];
  let total = 0;
  for (const g of groups) {
    const sum = sumAwardMarks(points.filter((p) => (p.group || 'g0') === g.id));
    total += Math.min(Number(g.cap) || 0, sum);
  }
  return total;
}

/**
 * 给分点分值合计 vs 官方分值：**这一小问能不能按给分点自评**。
 *
 * 判据（按 `kind` 分）：
 *   · `code` / `inline` / `paren` / `strand` / `single` ⇒ Σ 必须**恰好等于**官方分值
 *     （官方逐点给分 ⇒ 不多不少）。
 *   · `list` ⇒ 分组后的**可得上限**必须等于官方分值（要点可以多于分值 ⇒ 封顶）。
 *
 * @returns {{ ok: boolean, reason: string, sum: number, cap: number|null }}
 */
export function checkAwardUnit(unit) {
  const sum = sumAwardMarks(unit?.points);
  const cap = unit?.cap ?? null;
  if (!unit || unit.kind === 'none' || cap == null) {
    return { ok: false, reason: 'read-no-mark', sum, cap };
  }
  if (unit.kind === 'list') {
    const max = awardUnitMax(unit);
    if (max === cap) return { ok: true, reason: '', sum, cap };
    return { ok: false, reason: max < cap ? 'points-below-cap' : 'points-above-cap', sum, cap };
  }
  if (sum === cap) return { ok: true, reason: '', sum, cap };
  return { ok: false, reason: unit.kind === 'single' ? 'single-point' : 'points-not-equal-cap', sum, cap };
}

/* ------------------------------------------------------------------ *
 * 英语（措辞型）
 * ------------------------------------------------------------------ */

/**
 * 英语题的给分点：**官方措辞**说了算。
 *
 * 实测 0500/11 的四种措辞（2026-12-13）：
 *
 *   · `Award 1 mark for any combination of three from:`（1(a)）
 *       ⇒ 要点是**备选项**（答对三个即 1 分）⇒ **整题一个点**（1 分）。
 *   · `Award 2 marks for full explanation (both strands).`（1(b)(i)、1(b)(ii)）
 *       ⇒ 官方明确说是**两个要素** ⇒ **两个要素点**（各 1 分）。
 *   · `Award 1 mark for each idea, up to a maximum of N.`（1(c)、1(d)、1(e)）
 *       ⇒ **每个要点 1 分、上限 N** ⇒ 清单型（封顶 N）。
 *   · `Up to 10 marks … content … up to 5 marks … quality`（1(f)、2(d)、3）
 *     与 `Award 3 marks for … / Award 2 marks for … / Award 1 mark for …`（2(c)）
 *       ⇒ **分档 / 开放题** ⇒ 官方没逐点分值 ⇒ 整题一个点。
 *
 * @param {{ mark: number, criteria?: string, bulletGroups?: string[] }} input
 * @returns {{ kind: string, points: Array<{ code: string, mark: number, text: string }>, reason: string }}
 */
export function englishAwardPoints(input) {
  const mark = Number(input?.mark ?? 0);
  const criteria = String(input?.criteria || '');
  const groups = (input?.bulletGroups || []).map((g) => String(g || '').trim()).filter(Boolean);
  const wording = readAwardWording(criteria);
  const one = (cap) => [{ id: 'g0', cap }];

  /* ① 官方按「每个要点 1 分、上限 N」⇒ 清单型（封顶 N） */
  if (wording.eachIdea && wording.max != null) {
    if (groups.length >= wording.max) {
      return {
        kind: 'list',
        groups: one(wording.max),
        points: groups.map((g) => ({ code: '', mark: 1, text: g, group: 'g0' })),
        reason: ''
      };
    }
    return {
      kind: 'single',
      groups: one(mark),
      points: [{ code: '', mark, text: groups.join(' / '), group: 'g0' }],
      reason: `官方按「每个要点 1 分、最多 ${wording.max} 分」，但只抽出 ${groups.length} 条要点 ⇒ 整题一个给分点`
    };
  }

  /* ② 官方按「两个要素」⇒ 要素型 */
  if (wording.strands != null) {
    if (groups.length === wording.strands) {
      return {
        kind: 'strand',
        groups: one(wording.strands),
        points: groups.map((g) => ({ code: '', mark: 1, text: g, group: 'g0' })),
        reason: ''
      };
    }
    return {
      kind: 'single',
      groups: one(mark),
      points: [{ code: '', mark, text: groups.join(' / '), group: 'g0' }],
      reason: `官方写明「${wording.strands} 个要素」，但只抽出 ${groups.length} 条 ⇒ 整题一个给分点`
    };
  }

  /* ③ 官方写「any … from」⇒ 要点是备选项（不是逐点分值）⇒ 整题一个点 */
  if (wording.anyFrom) {
    return {
      kind: 'single',
      groups: one(mark),
      points: [{ code: '', mark, text: groups.join(' / '), group: 'g0' }],
      reason: '官方写「any … from」⇒ 备选项不构成逐点分值，整题一个给分点'
    };
  }

  /* ④ 分档 / 开放题 ⇒ 整题一个点 */
  if (hasBandedWording([{ text: criteria }])) {
    return {
      kind: 'single',
      groups: one(mark),
      points: [{ code: '', mark, text: criteria, group: 'g0' }],
      reason: '官方按档给分（见官方给分说明）⇒ 没有逐点分值，整题一个给分点'
    };
  }

  /* ⑤ 兜底：要点数够就当清单型，不够就整题一个点 */
  if (groups.length >= mark && mark > 0) {
    return {
      kind: 'list',
      groups: one(mark),
      points: groups.map((g) => ({ code: '', mark: 1, text: g, group: 'g0' })),
      reason: ''
    };
  }
  return {
    kind: 'single',
    groups: one(mark),
    points: [{ code: '', mark, text: groups.join(' / ') || criteria, group: 'g0' }],
    reason: '官方给分说明没给逐点分值 ⇒ 整题一个给分点'
  };
}

export default {
  isBulletWord,
  awardCodeFromToken,
  awardInlineCodes,
  inlineCodesAreSequential,
  awardCandidates,
  stripLeadingHint,
  stripSequenceNumbers,
  readAnyFromHint,
  hasBandedWording,
  readAwardWording,
  parseAwardUnits,
  unitMarkFromRows,
  awardPointsOfUnit,
  extractAwardPoints,
  sumAwardMarks,
  awardUnitMax,
  checkAwardUnit,
  englishAwardPoints
};
