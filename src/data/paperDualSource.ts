/**
 * 真题「双源核验」的判定逻辑 —— 纯函数，零 I/O、零网络。
 *
 * ## 为什么要有这一层
 *
 * 站内真题从「只存外链」改成「站内可作答」，就出现了一个新问题：
 * **凭什么相信我们抄进站里的题面是对的？** 只有一个来源时，抄错、看错、
 * 抽错页都不会有人拦。
 *
 * 所以入库的准入线是**双源**：同一道真题必须有两个**互相独立**的来源，
 * 且在「年份 / 考季 / 组件号 / 卷号 / 题号 / 题干开头」上都对得上。
 * 只有一个来源 ⇒ 单源，不算已核验；两个来源对不上 ⇒ 分歧，退回重核；
 * 取不到 ⇒ 未取得。**这三种状态都必须显式存在，不许只留一个「已核验」布尔值。**
 *
 * ## 为什么要抽成共享纯函数
 *
 * 入库流水线与门禁必须用**同一份**判定逻辑，否则会出现「流水线判通过、
 * 门禁判通过，但两者其实各判各的」这种假绿。所以判定逻辑只写一份，
 * 放在这里；`.tools/verify-paper-dual-source.mjs` 直接打包调用它，
 * 变异用例也打在这个文件上（改坏它 ⇒ 门禁必须红）。
 *
 * ## 口径说明
 *
 * - 「互相独立」= **host 不同**。同一个站的两条路径不算双源（镜像同一份 PDF）。
 * - 「题干开头一致」= 归一化后取前 N 个词，算**词集合重合率** ≥ 阈值。
 *   不用逐字比对：不同站点的 PDF 文本层在空格、连字、分式上必然有差异
 *   （实测：同一份卷在不同站点抽出的文本行序与空格都不一样）。
 *   词重合率是可机器判定的口径，且比逐字比对更抗格式噪声。
 * - 阈值、开头长度都放在参数里并有默认值，便于门禁用构造输入直接打靶。
 */

import { detectTextGarble } from './paperTextQuality';

/* 判定逻辑仍然只有一份：乱码检测放在 `src/data/paperTextQuality.ts`，
   这里直接调用（并在下面再导出一次，方便门禁 / 流水线从这一个入口取）。 */
export { detectTextGarble, isGarbledText } from './paperTextQuality';

export type DualSourceStatus = 'dual-verified' | 'single-source' | 'divergent' | 'unresolved';

export interface DualQuestionHead {
  /** 题号（与 paperStructures.json 一致，用字符串以免 "01" 被当成数字 1） */
  no: string;
  /** 题干开头的原文片段（来自该来源自己的 PDF 文本层） */
  head: string;
}

export interface DualSourceDoc {
  sourceId: string;
  /** 站点 host —— 判「互相独立」用 */
  host: string;
  url?: string;
  questions: DualQuestionHead[];
}

export interface DualSourceInput {
  /** 卷标识（一般是 paperStructures.json 里的 key） */
  key: string;
  primary: DualSourceDoc;
  /** 除 primary 以外的其它来源；长度 0 ⇒ 单源 */
  secondaries: DualSourceDoc[];
  /** 题干开头比对长度（字符），默认 160 */
  headLength?: number;
  /** 词集合重合率阈值，默认 0.6 */
  minOverlap?: number;
}

export interface DualQuestionMismatch {
  no: string;
  a: string;
  b: string;
  score: number;
  reason: 'head-mismatch' | 'missing-in-secondary' | 'missing-in-primary';
}

export interface DualSourceResult {
  status: DualSourceStatus;
  /** 对上的题数 */
  matched: number;
  /** 应对的题数（primary 的题数） */
  total: number;
  mismatches: DualQuestionMismatch[];
  /** 判定依据（给人看的，必须能追到具体原因） */
  reasons: string[];
  /** 参与比对的来源 host（≥2 个不同 host 才可能 dual-verified） */
  hosts: string[];
}

export const DEFAULT_HEAD_LENGTH = 160;
export const DEFAULT_MIN_OVERLAP = 0.6;

/**
 * 归一化：统一全角/半角、单双引号、各类破折号，去掉零宽字符，
 * 折叠空白并小写。**必须幂等**（归一化后再归一化结果不变）——
 * 因为入库时存的就是归一化后的文本，门禁又要再比一次。
 */
export function normalizeForCompare(input: string): string {
  if (typeof input !== 'string') return '';
  let s = input.normalize('NFKC');
  s = s.replace(/[\u200B-\u200D\uFEFF]/g, '');
  s = s.replace(/[\u2018\u2019\u201B\u2032]/g, "'");
  s = s.replace(/[\u201C\u201D\u201E\u2033]/g, '"');
  s = s.replace(/[\u2010-\u2015\u2212]/g, '-');
  s = s.replace(/\s+/g, ' ').trim();
  return s.toLowerCase();
}

/**
 * 去掉 LaTeX 记号（命令名、花括号、上下标标记、$ 定界符）。
 *
 * 为什么必须去：站内题面是**转写版**（`$\frac{1}{8}x^3$`），
 * 而第二来源给的是 **PDF 原文**（`1 8 x3`）。如果把 `\frac`、`sqrt` 当成词，
 * 两边的词集合永远对不上 ⇒ 双源永远判「分歧」⇒ 机制形同虚设。
 * 去掉记号后两边比的是**内容词**，这才是「同一道题」该比的东西。
 */
export function stripLatex(input: string): string {
  const s = input
    .replace(/\\[a-zA-Z]+\s*/g, ' ')   // \frac \sqrt \mathrm …
    .replace(/[${}^_~\\]/g, ' ');      // 花括号、上下标、~、反斜杠
  return s.replace(/[\u0000-\u001f\u007f]/g, ' ');
}
/**
 * 切词：拉丁字母数字连成词，中文按字切。
 * 目的是让「空格/换行差异」与「全角/半角差异」都不影响重合率。
 */
export function tokenize(input: string): string[] {
  const s = normalizeForCompare(stripLatex(input));
  const tokens: string[] = [];
  for (const m of s.matchAll(/[a-z0-9]+|[^\u0000-\u007f]/g)) {
    const t = m[0];
    if (!t) continue;
    // 中文标点不是词
    if (!/[a-z0-9]/.test(t) && !/[\u4e00-\u9fff]/.test(t)) continue;
    tokens.push(t);
  }
  return tokens;
}

/** 取题干开头（归一化后前 n 个字符）。 */
export function headOf(input: string, headLength: number = DEFAULT_HEAD_LENGTH): string {
  return normalizeForCompare(input).slice(0, Math.max(1, headLength));
}

/**
 * 两个题干开头是否「一致」。
 * 判据：词集合重合率 ≥ minOverlap。返回 score 便于门禁/报告引用。
 */
export function headOverlap(a: string, b: string): number {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (ta.length === 0 || tb.length === 0) return 0;
  const sa = new Set(ta);
  const sb = new Set(tb);
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter += 1;
  const denom = Math.max(sa.size, sb.size);
  return denom === 0 ? 0 : inter / denom;
}

/** 两段文本是否判定为同一道题。 */
export function headsMatch(
  a: string,
  b: string,
  minOverlap: number = DEFAULT_MIN_OVERLAP
): boolean {
  return headOverlap(a, b) >= minOverlap;
}

/**
 * 一个来源的题面是不是「取不到」，以及**是哪种取不到**。
 *
 * 两种「取不到」必须分开：
 *   · **空**（empty）—— 文本层里这一道根本没抽到（空行 / 抽不出来）；
 *   · **乱码**（garbled）—— 抽到了，但抽出来的是乱码（源站字体编码问题）。
 *     实测两类样本：`)LJXUH VKRZV WKH SODQ RI D JDUGHQ`（字母整体移位）、
 *     `Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×`（Latin-1 扩展区高位字符）。
 *
 * ⚠️ 这两种都**不是「对不上」**：对不上（divergent）要退回重核，
 * 取不到（unresolved）要去把题面取回来 —— 处置完全不同，不能混。
 * （2026-12-09 实测：改判据前，第二源乱码会被拿去比对 ⇒ 重合率 0 ⇒ 误判成「分歧」。）
 */
export type HeadDefectKind = 'empty' | 'garbled';

export interface HeadDefect {
  no: string;
  kind: HeadDefectKind;
  /** 人可读的说明（乱码时写明命中了哪条判据） */
  detail: string;
}

/** 找出第一个「取不到」的题（空或乱码）；都取得到则返回 null。 */
export function findHeadDefect(questions: DualQuestionHead[]): HeadDefect | null {
  for (const q of questions || []) {
    const head = String(q?.head || '').trim();
    if (!head) {
      return { no: String(q?.no ?? ''), kind: 'empty', detail: '题干开头为空' };
    }
    const report = detectTextGarble(head);
    if (report.garbled) {
      return { no: String(q?.no ?? ''), kind: 'garbled', detail: report.reason };
    }
  }
  return null;
}

/** 逐题比对两个来源的题干开头。 */
export function compareQuestionSets(
  primary: DualQuestionHead[],
  secondary: DualQuestionHead[],
  minOverlap: number = DEFAULT_MIN_OVERLAP
): { matched: number; total: number; mismatches: DualQuestionMismatch[] } {
  const byNo = new Map<string, DualQuestionHead>();
  for (const q of secondary) byNo.set(String(q.no), q);
  const mismatches: DualQuestionMismatch[] = [];
  let matched = 0;
  for (const q of primary) {
    const no = String(q.no);
    const other = byNo.get(no);
    if (!other) {
      mismatches.push({ no, a: q.head, b: '', score: 0, reason: 'missing-in-secondary' });
      continue;
    }
    const score = headOverlap(q.head, other.head);
    if (score < minOverlap) {
      mismatches.push({ no, a: q.head, b: other.head, score, reason: 'head-mismatch' });
    } else {
      matched += 1;
    }
  }
  // secondary 多出来的题号也算分歧（题号体系对不上 ⇒ 不是同一份卷）
  const primaryNos = new Set(primary.map((q) => String(q.no)));
  for (const q of secondary) {
    const no = String(q.no);
    if (!primaryNos.has(no)) {
      mismatches.push({ no, a: '', b: q.head, score: 0, reason: 'missing-in-primary' });
    }
  }
  return { matched, total: primary.length, mismatches };
}

/**
 * 双源核验的**唯一判定入口**。
 *
 * 返回四态：
 *  · dual-verified —— ≥2 个**不同 host** 的来源，题号与题干开头全部对上；
 *  · single-source —— 只有一个来源（或多个来源同站，不算互相独立）；
 *  · divergent     —— 两个独立来源对不上（题号缺失 / 题干开头不一致）；
 *  · unresolved    —— 来源存在但取不到题面（题面为空，**或题面是乱码**）。
 */
export function verifyDualSource(input: DualSourceInput): DualSourceResult {
  const minOverlap = input.minOverlap ?? DEFAULT_MIN_OVERLAP;
  const reasons: string[] = [];
  const primary = input.primary;
  const secondaries = input.secondaries || [];

  const hosts: string[] = [];
  const pushHost = (h: string) => {
    const v = String(h || '').trim().toLowerCase();
    if (v && !hosts.includes(v)) hosts.push(v);
  };
  pushHost(primary?.host);
  for (const s of secondaries) pushHost(s?.host);

  const primaryEmpty = !primary || !Array.isArray(primary.questions) || primary.questions.length === 0;
  if (primaryEmpty) {
    reasons.push('主来源没有取到任何题面');
    return { status: 'unresolved', matched: 0, total: 0, mismatches: [], reasons, hosts };
  }

  // 题面存在但**某一道的开头是空的 / 是乱码** ⇒ 那道题取不到 ⇒ 整卷「未取得」，
  // 不能把它当成「对不上」（分歧）。两者含义不同：分歧要退回重核，
  // 未取得要先去把题面取回来。
  // ⚠️ 乱码也要走这条路（2026-12-09 实测）：第二源是乱码时，拿去比对重合率必然是 0
  // ⇒ 旧逻辑判成「分歧」，而真相是「这个源根本没取到题面」。
  const primaryDefect = findHeadDefect(primary.questions);
  if (primaryDefect) {
    reasons.push(
      primaryDefect.kind === 'empty'
        ? `主来源题号 ${primaryDefect.no} 的题干开头取不到 ⇒ 未取得`
        : `主来源题号 ${primaryDefect.no} 的题干开头是乱码（${primaryDefect.detail}）⇒ 该来源取不到题面 ⇒ 未取得`
    );
    return { status: 'unresolved', matched: 0, total: primary.questions.length, mismatches: [], reasons, hosts };
  }

  // 独立来源：host 必须与 primary 不同（同站两条路径不算双源）
  const independent = secondaries.filter((s) => {
    const h = String(s?.host || '').trim().toLowerCase();
    return h && h !== String(primary.host || '').trim().toLowerCase();
  });
  const sameHost = secondaries.filter((s) => !independent.includes(s));
  if (sameHost.length > 0) {
    reasons.push(
      `有 ${sameHost.length} 个来源与主来源同站（${sameHost.map((s) => s.host).join('、')}）⇒ 不算互相独立的第二源`
    );
  }
  if (independent.length === 0) {
    reasons.push('只有一个独立来源 ⇒ 单源，不算已核验');
    return { status: 'single-source', matched: 0, total: primary.questions.length, mismatches: [], reasons, hosts };
  }

  let matched = 0;
  let total = 0;
  const mismatches: DualQuestionMismatch[] = [];
  for (const sec of independent) {
    if (!Array.isArray(sec.questions) || sec.questions.length === 0) {
      reasons.push(`来源「${sec.sourceId || sec.host}」取不到题面`);
      return { status: 'unresolved', matched, total: total || primary.questions.length, mismatches, reasons, hosts };
    }
    /* 第二源也要逐题查「取不到」（空 / 乱码）：同样是「未取得」，不是「分歧」。 */
    const secDefect = findHeadDefect(sec.questions);
    if (secDefect) {
      reasons.push(
        secDefect.kind === 'empty'
          ? `来源「${sec.sourceId || sec.host}」题号 ${secDefect.no} 的题干开头取不到 ⇒ 未取得`
          : `来源「${sec.sourceId || sec.host}」题号 ${secDefect.no} 的题干开头是乱码（${secDefect.detail}）⇒ 该来源取不到题面 ⇒ 未取得`
      );
      return { status: 'unresolved', matched, total: total || primary.questions.length, mismatches, reasons, hosts };
    }
    const cmp = compareQuestionSets(primary.questions, sec.questions, minOverlap);
    matched += cmp.matched;
    total = cmp.total;
    for (const m of cmp.mismatches) mismatches.push(m);
  }

  if (mismatches.length > 0) {
    reasons.push(
      `有 ${mismatches.length} 道题两源对不上（题号：${mismatches.map((m) => m.no).join('、')}）⇒ 分歧，退回重核`
    );
    return { status: 'divergent', matched, total, mismatches, reasons, hosts };
  }

  reasons.push(
    `${hosts.length} 个独立来源（${hosts.join('、')}）在 ${total} 道题上题号与题干开头全部对上`
  );
  return { status: 'dual-verified', matched, total, mismatches, reasons, hosts };
}
