/**
 * paperImageQuestions —— 「题面图」登记的读取与合并（纯函数，零 I/O、零 UI）。
 *
 * ## 为什么有这一层
 *
 * 含图 / 选项在图上的题，PDF 的**文本层是碎的** ⇒ 抽不出可作答的题面，
 * 于是这些题在站内一直是「有原卷 PDF、但不能作答」。
 *
 * 但官方原件的**页面上是有题的** ⇒ 把该题所在区域**渲染成 PNG**（见
 * `.tools/build-paper-image-questions.mjs`），题面就补齐了；答案则**只依赖官方 ms
 * 的答案表**（`paperAnswers.json`），与题面抽取**解耦** ⇒ 含图题照样能自动判分。
 *
 * ## 这一层负责什么
 *
 *   ① 解析题面图登记（容错：坏数据只丢那一条，不抛）
 *   ② 按 qpUrl 建索引
 *   ③ 把「图题」合并进「文本题」的卷面（**按题号排序、题号不重复**）
 *   ④ 按端给出图片地址（H5 相对同源 / 小程序绝对地址）
 *
 * ## 为什么是纯函数
 *
 * 判定逻辑只写一份，门禁 `.tools/verify-paper-images.mjs` **直接调用它**做行为级断言
 * （用构造输入，不是读源码找符号）⇒ 页面算一套、门禁验另一套的假绿不可能发生。
 */
import rawRegistry from '@/data/paperQuestionImages.json';
import { PAPER_ASSET_ORIGIN } from '@/services/paperAssets';

export interface PaperImageBbox {
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

export interface PaperImageQuestion {
  /** 题号（字符串） */
  no: string;
  /** 站内相对路径（`papers/<key>/img/q-<no>.png`） */
  image: string;
  /** 原卷 PDF 的 1 基页号 */
  page: number;
  /** 题面区域（pdfplumber 坐标，top 向下） */
  bbox: PaperImageBbox;
  pageWidth: number;
  pageHeight: number;
  /** 官方答案字母（A–D）；官方作废题为 null */
  answer: string | null;
  /** 该题分值 */
  marks: number | null;
  /** 官方作废（ms 写明 Discounted）⇒ 不计分 */
  discounted: boolean;
}

export interface PaperImagePaper {
  /** 与 `paperStructures.json` 同一套 key */
  key: string;
  qpUrl: string;
  msUrl: string;
  title: string;
  /** 官方声明的题数 */
  declaredTotal: number;
  mode: string;
  source: { host: string; url: string; sha256: string; path: string; kind: string };
  questions: PaperImageQuestion[];
}

/** 能参与合并的题目形状（与 `PaperQuestion` 结构兼容，避免循环依赖）。 */
export interface MergeablePaperQuestion {
  no: string;
  mark: number;
  kind: string;
  stem: string;
  options: string[];
  answer: string[];
  command: string;
  pageIndex: number;
  /** 题面图（站内相对路径）；文本题没有这个字段 */
  image?: string;
  /** 官方作废题（不计分） */
  discounted?: boolean;
}

const LETTERS = ['A', 'B', 'C', 'D'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function asNumber(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function parseImageQuestion(raw: unknown): PaperImageQuestion | null {
  if (!isRecord(raw)) return null;
  const no = asString(raw.no).trim();
  const image = asString(raw.image).trim();
  if (!no || !image) return null;
  const bboxRaw = isRecord(raw.bbox) ? raw.bbox : {};
  const answer = asString(raw.answer).trim() || null;
  return {
    no,
    image,
    page: asNumber(raw.page),
    bbox: {
      x0: asNumber(bboxRaw.x0),
      x1: asNumber(bboxRaw.x1),
      top: asNumber(bboxRaw.top),
      bottom: asNumber(bboxRaw.bottom)
    },
    pageWidth: asNumber(raw.pageWidth),
    pageHeight: asNumber(raw.pageHeight),
    answer: answer && LETTERS.includes(answer) ? answer : null,
    marks: raw.marks === null || raw.marks === undefined ? null : asNumber(raw.marks),
    discounted: raw.discounted === true
  };
}

function parseImagePaper(raw: unknown): PaperImagePaper | null {
  if (!isRecord(raw)) return null;
  const key = asString(raw.key).trim();
  const qpUrl = asString(raw.qpUrl).trim();
  if (!key || !qpUrl) return null;
  const sourceRaw = isRecord(raw.source) ? raw.source : {};
  const questions: PaperImageQuestion[] = [];
  if (Array.isArray(raw.questions)) {
    for (const q of raw.questions) {
      const parsed = parseImageQuestion(q);
      if (parsed) questions.push(parsed);
    }
  }
  /* 一道有效题都没有 ⇒ 这份登记是坏的 ⇒ 整份丢掉（fail-closed：
     宁可少一份卷，也不要一份「看起来有、其实没图」的卷）。 */
  if (!questions.length) return null;
  return {
    key,
    qpUrl,
    msUrl: asString(raw.msUrl).trim(),
    title: asString(raw.title),
    declaredTotal: asNumber(raw.declaredTotal),
    mode: asString(raw.mode),
    source: {
      host: asString(sourceRaw.host),
      url: asString(sourceRaw.url),
      sha256: asString(sourceRaw.sha256),
      path: asString(sourceRaw.path),
      kind: asString(sourceRaw.kind)
    },
    questions
  };
}

/** 解析题面图登记（坏数据只丢那一条，不抛）。 */
export function parsePaperImagePapers(raw: unknown): PaperImagePaper[] {
  if (!isRecord(raw)) return [];
  const papers = raw.papers;
  if (!Array.isArray(papers)) return [];
  const out: PaperImagePaper[] = [];
  for (const item of papers) {
    const parsed = parseImagePaper(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

/** 按 qpUrl 建索引（卷面查表用的就是 qp 原文）。 */
export function indexPaperImagePapers(papers: readonly PaperImagePaper[]): Record<string, PaperImagePaper> {
  const out: Record<string, PaperImagePaper> = {};
  for (const p of papers || []) {
    if (!p || !p.qpUrl) continue;
    out[p.qpUrl] = p;
  }
  return out;
}

/** 题号排序用的数值（'10' → 10；'2a' → NaN ⇒ 保持原顺序）。 */
function questionNoValue(no: string): number {
  const m = /^(\d{1,3})/.exec(String(no || '').trim());
  if (!m) return Number.NaN;
  return Number(m[1]);
}

/**
 * 把「图题」合并进「文本题」的题目列表。
 *
 * 规则（每一条都有门禁断言）：
 *   ① 题号已存在 ⇒ **不重复添加**（文本层已抽到的题不再补图）；
 *   ② 图题按**题号**插进列表（不是追加到末尾）⇒ 卷面顺序 = 原卷顺序；
 *   ③ 作废题（官方 Discounted）分值记 0、答案记空 ⇒ 不影响总分；
 *   ④ 选项固定 A–D，答案是官方答案字母 ⇒ 复用既有 `gradePaperObjectiveAnswer`。
 */
export function mergePaperImageQuestions<T extends MergeablePaperQuestion>(
  base: readonly T[],
  imagePaper: PaperImagePaper | null | undefined
): T[] {
  const out: T[] = Array.isArray(base) ? [...base] : [];
  if (!imagePaper || !Array.isArray(imagePaper.questions)) return out;
  const existing = new Set(out.map((q) => String(q.no)));
  for (const img of imagePaper.questions) {
    if (existing.has(img.no)) continue;          // ① 题号不重复
    existing.add(img.no);
    const letter = img.answer && LETTERS.includes(img.answer) ? img.answer : null;
    const mark = img.discounted ? 0 : img.marks === null ? 1 : img.marks;  // ③
    out.push({
      no: img.no,
      mark,
      kind: 'mc',
      stem: '',
      options: [...LETTERS],                    // ④
      /* 官方作废题**没有答案**（题被撤回）⇒ 不给答案，避免"蒙对也算对"。 */
      answer: letter && !img.discounted ? [letter] : [],
      command: '',
      pageIndex: Math.max(0, (img.page || 1) - 1),
      image: img.image,
      discounted: img.discounted
    } as unknown as T);
  }
  out.sort((a, b) => {                          // ② 按题号排序
    const d = questionNoValue(a.no) - questionNoValue(b.no);
    return Number.isNaN(d) ? 0 : d;
  });
  return out;
}

/** 端类型：H5 用相对同源地址；小程序必须给绝对 https 地址。 */
export type PaperImagePlatform = 'h5' | 'weapp' | 'other';

/**
 * 题面图的地址（**纯函数**：端由入参决定，便于门禁用构造输入断言行为）。
 *
 * H5 ⇒ `./papers/...`（同源 ⇒ 无跨域 DNS/TLS、无 CORS）；
 * 小程序/其它端 ⇒ `https://<站点>/papers/...`（`<Image src>` 不接受相对路径）。
 * 登记里没有路径 ⇒ 返回空串（调用方必须显示「题面图不可用」，不许假装有图）。
 */
export function paperImageUrlFor(imagePath: string, platform: PaperImagePlatform): string {
  const rel = String(imagePath || '').trim().replace(/^\.\//, '');
  if (!rel) return '';
  if (platform === 'h5') return `./${rel}`;
  return `${PAPER_ASSET_ORIGIN}/${rel}`;
}

/** 当前端上的题面图地址。 */
export function paperImageUrl(imagePath: string): string {
  const env = process.env.TARO_ENV;
  return paperImageUrlFor(imagePath, env === 'h5' ? 'h5' : 'weapp');
}

/** 站内题面图登记（按 qpUrl 索引）。 */
export const PAPER_IMAGE_INDEX: Record<string, PaperImagePaper> = indexPaperImagePapers(
  parsePaperImagePapers(rawRegistry as unknown)
);
