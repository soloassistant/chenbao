/**
 * CAIE 客观题（MC）文本层抽取 —— 纯函数，零 I/O。
 *
 * 为什么要有这一层：`src/data/paperStructures.json` 里的题面不能手写（正文数字一律派生），
 * 也不能直接塞 PDF 文本层的原文（公式乱码、页眉页脚、图注）。这一层把
 * 「PDF 文本层 → 题号 / 题干 / 4 个选项」做成**可单测的纯函数**，
 * 门禁直接调用它断言行为，抽取流水线也调用同一份实现。
 *
 * ## 实测到的两种版式（CAIE s26 客观题）
 *
 *   leading  ：题号在**行首**，选项字母在**行首**（9702 物理）
 *              例：`1 What is an SI base quantity?` / `A ampere` / `B charge` …
 *   trailing ：题号在**行尾**（或单独成行），选项字母在**行尾**（0610 生物 / 9701 化学）
 *              例：`Which specialised cells move mucus?2` / `ciliated cellsA` …
 *
 * ## 实测到的坑
 *
 *  ① **题干里会出现大写字母开头的单词**（`A ball is thrown …`）⇒ 找选项标记「A 」时
 *     不能取第一个命中，必须**逐个候选试**，取第一个能顺出 A→B→C→D 的位置。
 *  ② **卷首页的「Data / Formulae」常量表**形如 `1 u = 1.66 × 10–27 kg` ⇒ 行首是数字，
 *     但它不是题号。用「数字 + 短符号 + 等号」排除。
 *  ③ **图注会混进题干**（`The diagram shows … 6 N2 N 1 N 4 N`）⇒ 图本身不在文本层，
 *     题干里要显式标注「图见原卷第 N 页」，否则用户看到的是一道缺图的题。
 *  ④ **页眉页脚/水印**必须先清掉，否则 `PapaCambridge · …` 会混进题干。
 */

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

/** 单行清洗：去噪 → 折叠空白 → 去掉行尾数字噪声。返回 '' 表示这行被丢掉。 */
export function cleanLine(raw) {
  const line = String(raw ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200f\u2028\u2029]/g, '')
    .trim();
  if (!line) return '';
  if (NOISE_PATTERNS.some((re) => re.test(line))) return '';
  // 裸数字行 = 页码（题号单独成行的情况由解析器单独处理，这里只丢「页码形态」）
  if (/^\d{1,3}$/.test(line)) return '';
  // Cambridge 印章（自定义字体编码）：高位字符 + 长大写串
  if (/[\u0080-\uffff]/.test(line) && /[A-Z]{6,}/.test(line)) return '';
  // 页眉：`9702/11/M/J/26`
  if (/^\d{4}\/\d{2}\/M\/J\/\d{2}/.test(line)) return '';
  return line.replace(/\s+/g, ' ').trim();
}

/** 逐页清洗。 */
export function cleanPages(pages) {
  return pages.map((p) => ({
    page: p.page,
    lines: String(p.text ?? '')
      .split('\n')
      .map(cleanLine)
      .filter(Boolean)
  }));
}

/* ------------------------------------------------------------------ *
 * 选项切分
 * ------------------------------------------------------------------ */

/**
 * 行首字母版式的选项切分：`A xxx B yyy C zzz D www`。
 *
 * 逐个候选试「A」的位置，取第一个能顺出 A→B→C→D 的（题干里可能有 `A ball is thrown …`）。
 */
export function splitLeadingOptions(block) {
  const text = String(block ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const letterRe = (letter) => new RegExp(`(^|\\s)${letter}\\s`, 'g');
  const first = letterRe('A');
  let m;
  while ((m = first.exec(text)) !== null) {
    const aAt = m.index + m[1].length;
    const options = [];
    let cursor = aAt;
    let ok = true;
    for (const letter of ['B', 'C', 'D']) {
      const re = letterRe(letter);
      re.lastIndex = cursor;
      const hit = re.exec(text);
      if (!hit) {
        ok = false;
        break;
      }
      const at = hit.index + hit[1].length;
      options.push(text.slice(cursor + 2, at).trim());
      cursor = at;
    }
    if (ok) {
      const last = text.slice(cursor + 2).trim();
      if (!last) continue;
      options.push(last);
      const stem = text.slice(0, aAt).trim();
      if (!stem) continue;
      if (options.some((o) => !o)) continue;
      return { stem, options };
    }
  }
  return null;
}

/**
 * 行尾字母版式的选项切分：每行以字母结尾（`ciliated cellsA`）。
 * 输入应是 4 行（每个选项一行）。
 */
export function splitTrailingOptions(lines) {
  const options = [];
  for (const line of lines) {
    const m = /^(.*?)([A-D])$/.exec(line.trim());
    if (!m) return null;
    const value = m[1].trim();
    if (!value) return null;
    options.push(value);
  }
  if (options.length !== 4) return null;
  const letters = options.map((o) => o.charAt(o.length - 1));
  return { stem: '', options };
}

/* ------------------------------------------------------------------ *
 * 题号识别
 * ------------------------------------------------------------------ */

/** `1 What is …` 形态的题号行；排除常量表（`1 u = 1.66 × 10–27 kg`）。 */
export function matchLeadingQuestionNo(line, expected) {
  const m = /^(\d{1,2})\s+(.*)$/.exec(line);
  if (!m) return null;
  const no = Number(m[1]);
  if (no !== expected) return null;
  // 常量表形态：数字 + 很短的符号 + 等号
  if (/^\d{1,2}\s+[^\s=]{1,14}\s*=/.test(line)) return null;
  // 题干至少要有几个词
  if (m[2].trim().split(/\s+/).length < 3) return null;
  return no;
}

/** `…?2` / `…? 2` 形态（题号在行尾）。 */
export function matchTrailingQuestionNo(line, expected) {
  const m = /^(.*\S)\s*(\d{1,2})$/.exec(line);
  if (!m) return null;
  const no = Number(m[2]);
  if (no !== expected) return null;
  if (!m[1].trim()) return null;
  return no;
}

/** 单独成行的题号（`1`）。 */
export function matchLoneQuestionNo(line, expected) {
  const m = /^(\d{1,2})$/.exec(line.trim());
  if (!m) return null;
  const no = Number(m[1]);
  return no === expected ? no : null;
}

/* ------------------------------------------------------------------ *
 * 图题标注
 * ------------------------------------------------------------------ */

/** 题干里提到图 ⇒ 文本层没有图，必须告诉用户去哪看。 */
export function needsFigureNote(stem) {
  return /\b(diagram|graph|figure|photograph|shown|sketch|table)\b/i.test(stem);
}

/* ------------------------------------------------------------------ *
 * 版式 A：题号在行首（9702 物理）
 * ------------------------------------------------------------------ */



export function parseLeadingLayout(pages) {
  const blocks = [];
  for (const p of pages) {
    for (const line of p.lines) {
      const no = matchLeadingQuestionNo(line, blocks.length + 1);
      if (no !== null) {
        blocks.push({ no: String(no), page: p.page, lines: [line.replace(/^\d{1,2}\s+/, '')] });
        continue;
      }
      const cur = blocks[blocks.length - 1];
      if (cur) cur.lines.push(line);
    }
  }
  return blocks.map((b) => {
    const parsed = splitLeadingOptions(b.lines.join(' '));
    const stem = parsed ? parsed.stem : b.lines.join(' ').trim();
    return {
      no: b.no,
      page: b.page,
      stem,
      options: parsed ? parsed.options : [],
      ok: !!parsed && parsed.options.length === 4,
      hasFigure: needsFigureNote(stem)
    };
  });
}

/* ------------------------------------------------------------------ *
 * 版式 B：题号在行尾（0610 生物 / 9701 化学）
 * ------------------------------------------------------------------ */

export function parseTrailingLayout(pages) {
  // 先扫成「事件流」：题号标记 or 普通行
  const events = [];
  let pending = [];
  const flushPending = (page) => {
    for (const t of pending) events.push({ kind: 'line', text: t, page });
    pending = [];
  };
  for (const p of pages) {
    for (const line of p.lines) {
      const expected = events.filter((e) => e.kind === 'q').length + 1;
      const trailing = matchTrailingQuestionNo(line, expected);
      const lone = trailing === null ? matchLoneQuestionNo(line, expected) : null;
      if (trailing !== null || lone !== null) {
        flushPending(p.page);
        if (trailing !== null) {
          const prefix = line.replace(/\s*\d{1,2}$/, '').trim();
          if (prefix) pending.push(prefix);
        }
        events.push({ kind: 'q', no: String(expected), page: p.page });
        continue;
      }
      pending.push(line);
      // 题号一直没出现 ⇒ 版式判断可能错了，别让 stem 无限长
      if (pending.length > 12) pending = pending.slice(-4);
    }
  }
  flushPending(pages.length ? pages[pages.length - 1].page : 1);

  // 题号 i 的选项 = 标记 i 之后、标记 i+1 之前的普通行
  const out = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.kind !== 'q') continue;
    const stemLines = [];
    const optLines = [];
    let j = i - 1;
    while (j >= 0 && events[j].kind === 'line') {
      stemLines.unshift(events[j].text);
      j -= 1;
    }
    let k = i + 1;
    while (k < events.length && events[k].kind === 'line') {
      optLines.push(events[k].text);
      k += 1;
    }
    const stem = stemLines.join(' ').trim();
    const parsed = splitTrailingOptions(optLines.slice(0, 4));
    const options = parsed ? parsed.options : [];
    out.push({
      no: ev.no,
      page: ev.page,
      stem,
      options,
      ok: options.length === 4,
      hasFigure: needsFigureNote(stem)
    });
  }
  return out;
}
