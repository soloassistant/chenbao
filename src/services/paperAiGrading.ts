/**
 * 真题解答题的 AI 批改（2026-12-01）—— 按评分标准（mark scheme）打分。
 *
 * ## 为什么必须走 AI
 *
 * 客观题（mc / multi / numeric）本地判分即可（`services/paperExam.ts`）。
 * 但数学解答题是**过程分**：官方给分点（M1 / A1 / B2…）对应的是「这一步写对了没有」，
 * 而不是「最终答案对不对」—— 答案对但过程错，按官方标准就该扣分。
 * 这类判定没有确定性算法，只能让模型**对着给分点逐条判**。
 *
 * ## 诚实性约束（本文件是本项目最容易造假的地方，所以写得很死）
 *
 *  1. **一次批改 = 一次批量 LLM 调用**：把本批所有解答题的学生答案 + 对应给分点
 *     一起发出去，一次调用返回全部结果（省调用次数与成本）。
 *  2. **返回严格 JSON**：模型必须返回
 *     `{"results":[{"no":"2","awarded":3,"maxMark":5,"points":[{"code":"M1","hit":true,"comment":"..."}],"comment":"..."}]}`
 *  3. **逐题校验，校验不过就是失败**（不是"少算一题照样显示"）：
 *     · 少题（某道题没有结果）      → ai-invalid
 *     · 题号对不上 / 多出题号       → ai-invalid
 *     · 分值越界（awarded > 满分）  → ai-invalid
 *     · 给分点与评分标准不一一对应   → ai-invalid
 *     · JSON 根本解析不出来          → ai-bad-json
 *  4. **失败时绝不显示编造的分数**：调用方拿到 `ok:false` 就没有分数可显示，
 *     学生的原答案完整保留。
 *  5. **AI 批改结果标注为 AI 生成**（页面层负责展示提示语）。
 *
 * ## 额度与内容安全
 *
 * 与出题 / 错题讲解走**同一道闸门**（`services/aiEntryGuard.ts`）：
 * 调用前查内容安全 + 今日额度，调用后补一次本地用量镜像。
 * 额度用尽时 `reason==='quota'` —— 页面据此禁用按钮并明说原因。
 */

import { cloudLlmChat, safeParseReply } from './cloudLlm';
import { finishAiEntry, guardAiEntry } from './aiEntryGuard';
import { getPaperMarkPoints, type PaperResponses, type PaperStructure } from './paperExam';

/** 模型给的单条给分点判定 */
export interface AiGradePoint {
  code: string;
  hit: boolean;
  comment: string;
}

/** 模型给的一道题判定 */
export interface AiGradeQuestion {
  no: string;
  /** 实得分（≤ 该题满分） */
  awarded: number;
  /** 该题满分（= 题目 mark） */
  maxMark: number;
  /** 逐个给分点的判定 */
  points: AiGradePoint[];
  /** 整体评语 */
  comment: string;
}

export interface AiGradeResult {
  results: AiGradeQuestion[];
}

/** 失败原因（页面层据此分流文案） */
export type AiGradeFailure =
  | 'quota'
  | 'unsafe'
  | 'ai-unavailable'
  | 'ai-bad-json'
  | 'ai-invalid';

export type AiGradeOutcome =
  | { ok: true; result: AiGradeResult }
  | { ok: false; reason: AiGradeFailure };

/** 期望模型回答的题目（用于逐题校验） */
export interface ExpectedGradeQuestion {
  no: string;
  /** 该题满分 */
  maxMark: number;
  /** 官方给分点编号（必须一一对应） */
  codes: string[];
}

const SYSTEM_PROMPT =
  '你是国际课程阅卷老师，严格按官方评分标准（mark scheme）给过程分。只输出 JSON，不要 markdown 代码块，不要任何解释文字。';

const MAX_ANSWER_CHARS = 2000;

/**
 * 构造批改提示词。
 *
 * 要求模型返回**严格 JSON**，并明确：
 *  · 必须覆盖每一道题（题号 no 原样回填）
 *  · awarded 不得超过该题满分
 *  · points 必须逐条对应给分点编号（code 原样回填），并给 hit 与 comment
 */
export function buildGradingPrompt(
  structure: PaperStructure,
  answers: PaperResponses,
  questionNos: string[]
): string {
  const blocks: string[] = [];
  for (const no of questionNos) {
    const q = structure.questions.find((x) => x.no === no);
    if (!q) continue;
    const points = getPaperMarkPoints(structure, no);
    const raw = answers ? answers[no] : null;
    const student = typeof raw === 'string' ? raw.trim() : '';
    const pointLines = points.length
      ? points.map((p) => `- ${p.code}（${p.mark} 分）：${p.text}`).join('\n')
      : '- （本卷该题没有给分点）';
    blocks.push(
      [
        `题号：${q.no}`,
        `满分：${q.mark}`,
        `题目：${q.stem}`,
        q.command ? `作答要求：${q.command}` : '',
        `学生作答：${student ? student.slice(0, MAX_ANSWER_CHARS) : '（未作答）'}`,
        '官方给分点：',
        pointLines
      ]
        .filter(Boolean)
        .join('\n')
    );
  }
  return [
    '下面是学生刚做完的一套试卷里需要批改的解答题。请**逐题**、**逐给分点**判定。',
    '',
    blocks.join('\n\n'),
    '',
    '输出要求（必须严格遵守）：',
    '1. 只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。',
    '2. 形如：{"results":[{"no":"题号","awarded":实得分,"maxMark":满分,"points":[{"code":"给分点编号","hit":true或false,"comment":"简短理由"}],"comment":"整题评语"}]}',
    '3. 每道题都要出现在 results 里，题号（no）与上面给出的完全一致，不要改写、不要编号。',
    '4. awarded 是整数，0 ≤ awarded ≤ 该题 maxMark；给分点全命中就给满，有给分点没命中就扣相应分。',
    '5. points 必须逐条对应上面列出的给分点编号：给几分点就写几条，code 原样回填，不增不减。',
    '6. comment 用中文简短说明为什么给/不给这一步的分。',
    '7. 学生没作答的题，awarded 给 0，points 全部 hit=false。'
  ].join('\n');
}

/**
 * 两个给分点编号列表是不是同一个**多重集**。
 *
 * ⚠️ 比的是**多重集**（排序后逐项相等），不是集合：
 *   官方评分标准里同一个编号会出现多次（Edexcel 的 M1 M1 M1 表示"三步方法分"），
 *   用集合比会把"合法的重复编号"当成错，把满分答案判成失败；
 *   只比数量又会把"M1 M1 A1"和"M1 A1 A1"当成一样（给分点对调位置也放过）。
 *   多重集比较两者都挡住。
 */
export function samePointMultiset(a: string[], b: string[]): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  for (let i = 0; i < sa.length; i += 1) {
    if (sa[i] !== sb[i]) return false;
  }
  return true;
}

/**
 * 解析并**逐题校验**模型返回。
 *
 * 任何结构性问题都判失败（ai-bad-json / ai-invalid），
 * 绝不放行"少一题就少一题"的结果 —— 那会显示成一份看起来正常的成绩单。
 */
export function parseGradingReply(
  raw: string,
  expected: ExpectedGradeQuestion[]
): { ok: true; result: AiGradeResult } | { ok: false; reason: AiGradeFailure } {
  const parsed = safeParseReply<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'ai-bad-json' };
  const list = parsed.results;
  if (!Array.isArray(list)) return { ok: false, reason: 'ai-bad-json' };

  const expectedByNo = new Map(expected.map((e) => [e.no, e]));
  const seen = new Set<string>();
  const results: AiGradeQuestion[] = [];

  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, reason: 'ai-invalid' };
    }
    const no = typeof item.no === 'string' ? item.no.trim() : '';
    if (!no || !expectedByNo.has(no)) return { ok: false, reason: 'ai-invalid' };
    if (seen.has(no)) return { ok: false, reason: 'ai-invalid' };
    seen.add(no);
    const exp = expectedByNo.get(no)!;

    const awarded = item.awarded;
    if (typeof awarded !== 'number' || !Number.isFinite(awarded)) {
      return { ok: false, reason: 'ai-invalid' };
    }
    if (!Number.isInteger(awarded) || awarded < 0 || awarded > exp.maxMark) {
      return { ok: false, reason: 'ai-invalid' };
    }
    if (item.maxMark !== undefined && item.maxMark !== exp.maxMark) {
      return { ok: false, reason: 'ai-invalid' };
    }

    if (!Array.isArray(item.points)) return { ok: false, reason: 'ai-invalid' };
    const points: AiGradePoint[] = [];
    const codes: string[] = [];
    for (const p of item.points) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, reason: 'ai-invalid' };
      const code = typeof p.code === 'string' ? p.code.trim() : '';
      if (!code || !exp.codes.includes(code)) return { ok: false, reason: 'ai-invalid' };
      codes.push(code);
      if (typeof p.hit !== 'boolean') return { ok: false, reason: 'ai-invalid' };
      if (p.comment !== undefined && typeof p.comment !== 'string') {
        return { ok: false, reason: 'ai-invalid' };
      }
      points.push({ code, hit: p.hit, comment: typeof p.comment === 'string' ? p.comment : '' });
    }
    /* 给分点必须与评分标准**一一对应**：不多不少。 */
    if (!samePointMultiset(codes, exp.codes)) return { ok: false, reason: 'ai-invalid' };
    if (item.comment !== undefined && typeof item.comment !== 'string') {
      return { ok: false, reason: 'ai-invalid' };
    }
    results.push({
      no,
      awarded,
      maxMark: exp.maxMark,
      points,
      comment: typeof item.comment === 'string' ? item.comment : ''
    });
  }

  // 少题 = 失败（不能显示成"只有一题被判了"）
  if (seen.size !== expected.length) return { ok: false, reason: 'ai-invalid' };

  return { ok: true, result: { results } };
}

/**
 * 按评分标准批改解答题。
 *
 * @param questionNos 本次要批改的题号（一次调用内批量处理）
 */
export async function gradeWrittenWithAi(opts: {
  structure: PaperStructure;
  answers: PaperResponses;
  questionNos: string[];
}): Promise<AiGradeOutcome> {
  const { structure, answers, questionNos } = opts;
  const nos = (questionNos || []).filter((no) =>
    structure.questions.some((q) => q.no === no && q.kind === 'written')
  );
  if (!nos.length) return { ok: false, reason: 'ai-invalid' };

  const expected: ExpectedGradeQuestion[] = nos.map((no) => {
    const q = structure.questions.find((x) => x.no === no)!;
    return {
      no,
      maxMark: q.mark,
      codes: getPaperMarkPoints(structure, no).map((p) => p.code)
    };
  });

  const prompt = buildGradingPrompt(structure, answers, nos);

  // 与出题 / 讲解同一道闸门：内容安全 + 额度，必须在**调用模型之前**
  const guard = await guardAiEntry(prompt, 'grade');
  if (!guard.ok) {
    return { ok: false, reason: guard.reason === 'quota' ? 'quota' : 'unsafe' };
  }

  const raw = await cloudLlmChat({ system: SYSTEM_PROMPT, userContent: prompt });
  if (!raw) return { ok: false, reason: 'ai-unavailable' };

  // 后置检查只可能是 unsafe（额度已经在调用前拦过）⇒ 不写 quota 分支，免得留下死比较
  const after = finishAiEntry(raw);
  if (!after.ok) return { ok: false, reason: 'unsafe' };

  return parseGradingReply(raw, expected);
}
