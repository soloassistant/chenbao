#!/usr/bin/env node
/**
 * ms-bracket-inline-v2.mjs —— **行内方括号分值**版式的修正版（共享纯函数，判据 V）。
 *
 * ## 为什么要修正 v1（2026-12-20 实测）
 *
 * v1（`ms-bracket-inline.mjs`）在 2015–2016 的旧卷上大量「小问没读到分值」，
 * 但**分值其实读到了**（卷级 Σ 已经等于封面总分）⇒ 是**归属错**，不是漏读。
 * 两处根因：
 *
 *   ① **字母段没有重置罗马段**（`ms-old-style.mjs` 的 `mergePartTokens`：
 *      字母分支里写的是 `roman: st ? st.roman : null` ⇒ 沿用上一段的罗马段）：
 *        原文 `1(a)(iii)` → 下一行 `(b) oxygen is produced` ⇒ v1 拼成 **`1(b)(iii)`**（错）
 *        ⇒ 应是 `1(b)`（`(b)` 是兄弟小问，罗马段归零）。
 *        实测 0610/s15/ms62：`(b)` 之后的 `[2]` 被挂到 `1(b)(iii)` 上，
 *        于是 `1(b)` 空、`1(b)(iii)` 顶着 2 分 ⇒ 整卷判负。
 *      ⚠ **不能直接改 `mergePartTokens`**（它被老版式判据共用，改了会动到旧判据 ⇒ 可能回归）
 *        ⇒ 这里做**一份新的合并规则**，作为**新增候选**排在计划最后。
 *
 *   ② **多字母括号组是噪声**：
 *        实测 0610/s15/ms62 的官方原文有一处 `(so) has more catalase exposed to peroxide`
 *        （官方笔误/抽取噪声）⇒ v1 把它当字母段 ⇒ 造出假小问 `1(so)(iii)`，
 *        并把后面的 `[2]` 挂到它身上 ⇒ 真正的 `1(c)` 空着。
 *      ⇒ v2 把**多字母且不是罗马段**的括号组**整段忽略**（不动当前小问）。
 *
 * ## 第三处修正：**容器小问**（分组标题不算独立给分单元）
 *
 *   官方 ms 的大题行（`3`）常常**自己不带分值**（分值印在 `3(a)`、`3(b)` 上），
 *   而答案行又常以数字开头（`2 table with heading …`）⇒ 会切出**假小问**。
 *   ⇒ v2 把「**自身无分值** 且 **是别的小问号的前缀**」的小问判为**容器**（分组标题），
 *     **不作为独立给分单元**（它的官方总分 = 子小问之和，由子小问体现）。
 *
 * ## 判据（与其它版式同一套：官方总分对账）
 *
 *   Σ(各**非容器**小问的 `[N]` 之和) == 封面声明的总分，且每个非容器小问都读到了分值。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

import { splitPartTokens, parsePartNo, formatPartNo } from './ms-old-style.mjs';

/** 行内方括号分值：`[1]` / `[ 2 ]`。 */
const BRACKET_MARK = /\[\s*(\d{1,2})\s*\]/g;

/**
 * ⚠ **官方题级总分**行（`[Total: 30]`，判据 W 那族）**天然不会**被计入 Σ：
 *   方括号分值模式要求 `[` 之后**紧跟数字**（`[1]` / `[ 2 ]`），
 *   而 `[Total: 30]` 的 `[` 后面是字母 ⇒ 匹配不上 ⇒ 不需要额外的过滤代码。
 *   （2026-12-20 实测：v1 的注释与本文件同口径；此前写的 `TOTAL_ROW` 跳过分支
 *     在数学上是**冗余**的 —— 删掉它，行为不变，但少一处假保护。）
 *
 *   若哪天真出现 `Total: [30]` 这类写法，方括号模式会误当小问分值 ⇒ 那时才需要显式排除。
 */

/** 噪声行（页眉/页脚/版权/说明段落/表头重复）——与 v1 同口径。 */
const NOISE = [
  /^©/,
  /^Page\s+\d+\s+Mark Scheme/i,
  /Mark Scheme Syllabus Paper/i,
  /^Cambridge (International|IGCSE)/i,
  /^Question\s+(?:\w+\s+)?(?:Answers?|Mark Scheme|Mark)\b/i,
  /^PUBLISHED$/i
];

/** 罗马段：`i` / `ii` / `iii` / `iv` / `v` …（与老版式同口径）。 */
const ROMAN_SEG = /^(?:i|ii|iii|iv|v|vi{0,3}|ix|x)$/;

/**
 * v2 的小问号合并规则（纯函数）。
 *
 * 与 v1（`mergePartTokens`）的**两处差异**：
 *   ① **字母段重置罗马段**（`(b)` 跟在 `1(a)(iii)` 之后 ⇒ `1(b)`，不是 `1(b)(iii)`）；
 *   ② **多字母且不是罗马段**的括号组（如 `(so)`）**整段忽略**（不动当前小问）。
 *
 * @param {string|null} current 当前小问号
 * @param {string[]} tokens 本行取到的片段
 * @returns {string|null} 新的当前小问号
 */
export function mergePartTokensV2(current, tokens) {
  let st = parsePartNo(current);
  for (const t of tokens || []) {
    /* 裸数字 ⇒ 新的题号（罗马段/字母段一并清零） */
    if (/^\d{1,2}$/.test(t)) {
      st = { num: t, letter: null, roman: null };
      continue;
    }
    const m = /^\(([a-z]{1,3})\)$/i.exec(t);
    if (!m) continue; /* 不是小问号片段 ⇒ 忽略（不动状态） */
    const seg = m[1].toLowerCase();
    if (seg.length > 1 && !ROMAN_SEG.test(seg)) continue; /* 多字母非罗马段 ⇒ 噪声，忽略 */
    if (ROMAN_SEG.test(seg)) {
      st = { num: st ? st.num : null, letter: st ? st.letter : null, roman: seg };
    } else {
      /* ⚠ **字母段重置罗马段**（与 v1 的差别就在这一行） */
      st = { num: st ? st.num : null, letter: seg, roman: null };
    }
  }
  return formatPartNo(st);
}

/**
 * 「切换到这个小问号」算不算合法（顺序约束；与 v1 同口径，纯函数）。
 *
 * 规则：① 同一个题号：必须是**带括号**的子小问；② 新题号：必须正好是上一题 + 1。
 *
 * @param {string|null} current
 * @param {string|null} merged
 * @returns {boolean}
 */
export function acceptPartChangeV2(current, merged) {
  if (!merged || merged === current) return false;
  if (current === null || current === undefined) return true;
  const top = (no) => {
    const m = /^(\d{1,2})/.exec(String(no || ''));
    return m ? Number(m[1]) : null;
  };
  const a = top(merged);
  const b = top(current);
  if (a === null || b === null) return false;
  if (a === b) return /\(/.test(merged);
  return a === b + 1;
}

/**
 * 容器小问判定：自身**没有分值** 且 **是别的小问号的前缀**（`3` → `3(a)`）。
 *
 * @param {string} no
 * @param {string[]} allNos 全部小问号
 * @returns {boolean}
 */
export function isContainerPart(no, allNos) {
  const A = String(no || '');
  if (!A) return false;
  return (allNos || []).some((n) => n !== A && String(n).startsWith(`${A}(`));
}

/**
 * 解析「行内方括号分值」版式（v2 口径，纯函数）。
 *
 * @param {Array} lines
 * @param {{bareNumberNeedsParen?:boolean}} [opts]
 *   `bareNumberNeedsParen`（判据 O，**默认关** ⇒ v2 逐字不变）：
 *   行首**裸数字**片段只有在**下一个词以 `(` 开头**时才认作新小问。
 *   ⚠ 官方答案行常以裸数字开头（`2 correct (1)` / `1 or fewer correct (0)`），
 *     它们被当成新题号 ⇒ 抢走后面 `[N]` 的归属 ⇒ 真小问「没读到 [N] 分值」。
 * @returns {{parts:Array, containers:Array, problems:string[], sum:number}}
 *   parts = 非容器小问（独立给分单元）；containers = 被判为分组标题的小问号。
 */
export function parseBracketInlineV2(lines, opts = {}) {
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const bareNumberNeedsParen = !!(opts && opts.bareNumberNeedsParen);
  const raw = [];
  const byNo = new Map();
  let current = null;

  for (const l of all) {
    const text = String(l.text || '').trim();
    if (!text) continue;
    if (NOISE.some((re) => re.test(text))) continue;
    const ws = Array.isArray(l.words) && l.words.length ? l.words : [{ text }];
    const { tokens, rest } = splitPartTokens(ws);
    if (tokens.length) {
      let allowed = true;
      if (bareNumberNeedsParen) {
        /* 行首最后一段是**裸数字** ⇒ 要求下一个词以 `(` 开头（真题头形态） */
        const last = String(tokens[tokens.length - 1] || '');
        if (/^\d{1,2}$/.test(last)) {
          const next = String((rest[0] && rest[0].text) || '').trim();
          allowed = next.startsWith('(');
        }
      }
      const merged = mergePartTokensV2(current, tokens);
      if (allowed && acceptPartChangeV2(current, merged)) {
        current = merged;
        if (!byNo.has(current)) {
          const p = { no: current, totalMark: null, points: [] };
          byNo.set(current, p);
          raw.push(p);
        }
      }
    }
    if (!current) continue;
    const p = byNo.get(current);
    BRACKET_MARK.lastIndex = 0;
    let m;
    while ((m = BRACKET_MARK.exec(text)) !== null) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0 && n <= 30) p.points.push({ code: '', mark: n, answer: text });
    }
  }

  /* 容器判定：自身无分值 且 是别的小问号的前缀 */
  const nos = raw.map((p) => p.no);
  const containers = [];
  const parts = [];
  for (const p of raw) {
    if (!p.points.length && isContainerPart(p.no, nos)) {
      containers.push(p.no);
      continue;
    }
    parts.push(p);
  }

  let sum = 0;
  const problems = [];
  for (const p of parts) {
    if (p.points.length) {
      p.totalMark = p.points.reduce((a, x) => a + x.mark, 0);
      sum += p.totalMark;
    } else {
      p.totalMark = null;
      problems.push(`第 ${p.no} 小问：没读到 [N] 分值`);
    }
  }
  if (!parts.length) problems.push('没读到任何「行内方括号分值」的小问');
  return { parts, containers, problems, sum };
}

/**
 * 卷级对账（纯函数；门禁与候选构造共用同一份实现）。
 *
 * @param {{parts:Array, sum:number}} extracted
 * @param {number|null} declaredTotal
 * @returns {{ok:boolean, problems:string[], sum:number, declared:number|null, units:Array}}
 */
export function checkBracketInlineV2(extracted, declaredTotal) {
  const declared = Number(declaredTotal);
  const parts = (extracted && Array.isArray(extracted.parts)) ? extracted.parts : [];
  const problems = [];
  const units = parts.map((p) => ({ no: p.no, totalMark: p.totalMark === null ? 0 : Number(p.totalMark) }));
  const sum = units.reduce((a, u) => a + u.totalMark, 0);

  if (!parts.length) {
    problems.push('没读到任何小问');
  } else if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
  } else {
    const empty = parts.filter((p) => !p.points.length).map((p) => p.no);
    if (empty.length) problems.push(`${empty.length} 个小问没读到 [N] 分值：${empty.slice(0, 5).join(' ')}`);
    if (sum !== declared) problems.push(`各小问分值之和 ${sum} ≠ 封面总分 ${declared}`);
  }

  return { ok: problems.length === 0, problems, sum, declared: Number.isFinite(declared) ? declared : null, units };
}

export default {
  mergePartTokensV2,
  acceptPartChangeV2,
  isContainerPart,
  parseBracketInlineV2,
  checkBracketInlineV2
};
