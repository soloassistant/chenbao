#!/usr/bin/env node
/**
 * ms-band-per-question.mjs —— 官方 ms 的 **Band 档表 + 「每题满分明写」** 形态（共享纯函数）。
 *
 * ## 它解决什么（2026-12-19 实测）
 *
 * 有一族写作卷的官方 ms **没有 `Question/Answer/Marks` 表头，也没有逐点分值**，
 * 只有**档位表**（`Band 1 22–25` … `Band 7 0–1`）与一句**官方满分句**：
 *
 *     Candidates answer two questions: one from Section A and one from Section B.
 *     Each piece of writing is marked out of 25 marks, in accordance with the general marking criteria.
 *
 * ⇒ 判据 X（等级档）要 `Marking criteria for …` 块标题、判据 Y（Part 明写）要
 *   `Part (a) – … (maximum N marks)` 标题 —— 这族**两者都没有** ⇒ 仍落在缺口里。
 *
 * ## 判据（全部取自官方明写，官方总分对账兜底）
 *
 * ① **每题满分** P = 官方句 `Each … is marked out of N marks` 的 N；
 *    ⚠ 这句在 PDF 里**会跨行断开**（`Each piece of writing` / `is marked out of 25 marks`）
 *      ⇒ 必须把**相邻两行拼起来**再匹配；
 * ② **档表上界**：`Band N <lo>–<hi>` 行的上界最大值必须 == P（官方自洽）；
 * ③ **题数** N = ms **明写**的题数（`Candidates answer two questions`）；
 *    没有明写 ⇒ 由 P 反推（N = 封面 ÷ P，必须整除）；
 * ④ **对账**：P × N == 封面声明的总分 ⇒ 才放行（**整题形态**：官方只印到档位）。
 *
 * ⚠ **判据没有放松**：满分来自官方明写句、题数来自官方明写（或官方每题满分反推），
 *   且与档表上界交叉核对一致，最后必须与**封面官方总分**严格相等。
 *
 * ⚠ 单元标签用**顺序号** `1`…`N`（这族 ms 也没有题号）。
 *
 * 纯函数：不读文件、不联网、不依赖本机状态。
 */

/** 官方满分句：`Each piece of writing is marked out of 25 marks`。 */
export const EACH_MARKED_OUT_RE = /Each\s+[^.]{0,80}?\bis\s+marked\s+out\s+of\s+(\d{1,3})\s*marks?/i;
/** 明写题数：`Candidates answer two questions`。 */
export const ANSWER_COUNT_RE = /Candidates?\s+answer\s+(one|two|three|four|five|\d)\s+(?:questions?|compositions?|texts?|pieces?)/i;
/** 档位行：`Band 1 22–25`（上界 = 该档最高分）。 */
export const BAND_ROW_RE = /^Band\s+\d\s+(\d{1,2})\s*[–—-]\s*(\d{1,2})\b/;

/** 英文数字词 ⇒ 数字。 */
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5 };

/**
 * 抽「Band 档表 + 每题满分明写」形态（纯函数；不读文件）。
 *
 * @param {Array} lines ms 的行序列
 * @returns {{perQuestion:number|null, perQuestionText:string, answerCount:number|null,
 *            bandRows:number, bandMax:number, problems:string[]}}
 */
export function extractBandPerQuestion(lines) {
  const problems = [];
  const all = (Array.isArray(lines) ? lines : []).filter(Boolean);
  const texts = all.map((l) => String(l.text || '').trim());

  let perQuestion = null;
  let perQuestionText = '';
  let answerCount = null;
  let bandRows = 0;
  let bandMax = 0;

  for (let i = 0; i < texts.length; i += 1) {
    const t = texts[i];
    if (!t) continue;

    /* 档位行：上界的最大值 = 档表满分 */
    const mb = BAND_ROW_RE.exec(t);
    if (mb) {
      bandRows += 1;
      const hi = Number(mb[2]);
      if (Number.isFinite(hi) && hi > bandMax) bandMax = hi;
    }

    /* 官方满分句 / 题数句 **会跨行断开** ⇒ 相邻两行拼起来再匹配 */
    const pair = i + 1 < texts.length && texts[i + 1] ? `${t} ${texts[i + 1]}` : t;

    if (perQuestion === null) {
      const m = EACH_MARKED_OUT_RE.exec(pair) || EACH_MARKED_OUT_RE.exec(t);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > 0) {
          perQuestion = n;
          perQuestionText = pair.slice(0, 240);
        }
      }
    }
    if (answerCount === null) {
      const m = ANSWER_COUNT_RE.exec(pair) || ANSWER_COUNT_RE.exec(t);
      if (m) {
        const n = COUNT_WORDS[String(m[1]).toLowerCase()] ?? Number(m[1]);
        if (Number.isFinite(n) && n > 0) answerCount = n;
      }
    }
  }

  if (perQuestion === null) problems.push('没读到官方句 `Each … is marked out of N marks`');
  if (bandRows === 0) problems.push('没读到任何 `Band N <lo>–<hi>` 档位行');

  return { perQuestion, perQuestionText, answerCount, bandRows, bandMax, problems };
}

/**
 * 卷级对账（**共享纯函数**；门禁与抽取器共用同一份实现）。
 *
 * 判据：
 *   ① 官方句给出每题满分 P；**档表上界必须 == P**（官方自洽，防止读到别的档表）；
 *   ② 题数 N = ms 明写；没有明写 ⇒ N = 封面 ÷ P（必须整除）；
 *   ③ **对账**：P × N == 封面官方总分。
 *
 * @param {{perQuestion:number|null, bandMax:number, answerCount:number|null}} ext
 * @param {number|null} declaredTotal 封面官方总分
 * @returns {{ok:boolean, count:number|null, sum:number, problems:string[]}}
 */
export function checkBandPerQuestion(ext, declaredTotal) {
  const problems = [];
  const declared = Number(declaredTotal);
  const perQuestion = Number(ext?.perQuestion) || 0;
  const bandMax = Number(ext?.bandMax) || 0;
  const answerCount =
    Number.isFinite(Number(ext?.answerCount)) && Number(ext.answerCount) > 0 ? Number(ext.answerCount) : null;

  if (!(perQuestion > 0)) {
    problems.push('没读到官方每题满分（`Each … is marked out of N marks`）');
    return { ok: false, count: null, sum: 0, problems };
  }
  if (!Number.isFinite(declared) || declared <= 0) {
    problems.push(`封面总分读不到：${declaredTotal}`);
    return { ok: false, count: null, sum: 0, problems };
  }
  if (!(bandMax > 0) || bandMax !== perQuestion) {
    problems.push(`档表上界 ${bandMax > 0 ? bandMax : '读不到'} 与官方每题满分 ${perQuestion} 不一致`);
    return { ok: false, count: null, sum: 0, problems };
  }

  /* 题数：明写优先；否则由每题满分反推（必须整除） */
  let count = answerCount;
  if (count === null && declared % perQuestion === 0) count = declared / perQuestion;
  if (count === null) {
    problems.push('题数读不到（既没明写，封面总分也不能被每题满分整除）');
    return { ok: false, count: null, sum: 0, problems };
  }
  if (answerCount !== null && perQuestion * answerCount !== declared) {
    problems.push(`明写题数 ${answerCount} × 每题 ${perQuestion} 分 ≠ 封面总分 ${declared}`);
    return { ok: false, count, sum: 0, problems };
  }

  const sum = perQuestion * count;
  if (sum !== declared) {
    problems.push(`每题满分 ${perQuestion} × 题数 ${count} = ${sum} ≠ 封面总分 ${declared}`);
    return { ok: false, count, sum, problems };
  }
  return { ok: true, count, sum, problems: [] };
}

export default { EACH_MARKED_OUT_RE, ANSWER_COUNT_RE, BAND_ROW_RE, extractBandPerQuestion, checkBandPerQuestion };
