/**
 * 词汇闯关的题型生成（纯函数）—— 2026-12-10。
 *
 * 五种题型，答案与干扰项都**从同一本词书/同一个词包里取**，不凭空造选项：
 *   · wordToImage 看词选图：词 + 音标 + 释义 → 4 张图里选
 *   · imageToWord 看图选词：图 → 4 个词里选
 *   · spell       拼写：释义 + 音标 + 发音 → 键盘拼出来
 *   · listen      听音辨义：TTS 只读音 → 4 个中文释义里选
 *   · cloze       例句填空：例句挖空 → 4 个词里选
 *
 * 两条硬约束（验收要看）：
 *   ① 干扰项来自**同池**（同词书同单元优先），且不与正确答案同义；
 *   ② 洗牌与选词用**种子随机**（wordId + 题型 + 轮次）⇒ 同一次作答重渲染不会变选项。
 */

export type QuizKind = 'wordToImage' | 'imageToWord' | 'spell' | 'listen' | 'cloze';

/** 题型轮换顺序：默认从「看词选图」开始，正好对上闭环验收顺序 */
export const KIND_CYCLE: QuizKind[] = ['wordToImage', 'imageToWord', 'spell', 'listen', 'cloze'];

export interface QuizWord {
  id: string;
  term: string;
  phonetic?: string;
  pos?: string;
  meaning: string;
  example?: string;
  exampleCn?: string;
  /** 图片路径（无配图的词不出图片题） */
  image?: string;
  /** 易混组：同组的两张图不该同时出现在一道题的选项里（如 ticket / passport） */
  group?: string;
}

export interface QuizOption {
  key: string;
  label: string;
  image?: string;
}

export interface QuizQuestion {
  kind: QuizKind;
  wordId: string;
  term: string;
  phonetic?: string;
  meaning: string;
  /** 看词选图的题干词 */
  promptText?: string;
  /** 看图选词的题干图 */
  promptImage?: string;
  /** 听音辨义要播的文本 */
  speakText?: string;
  /** 例句填空的题干（含 ____） */
  stem?: string;
  options: QuizOption[];
  answerKey: string;
  /** 拼写题的标准答案 */
  answerText?: string;
}

/* ---------------- 种子随机（同题稳定） ---------------- */

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(arr: T[], rand: () => number): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------------- 例句挖空 ---------------- */

/** 在例句里定位目标词（不区分大小写，按词边界）。找不到返回 null */
export function locateTerm(example: string, term: string): { start: number; end: number } | null {
  if (!example || !term) return null;
  const lower = example.toLowerCase();
  const needle = term.toLowerCase();
  const idx = lower.indexOf(needle);
  if (idx < 0) return null;
  // 词边界：英文要求两侧不是字母（避免 "art" 命中 "start"）
  const before = idx > 0 ? example[idx - 1] : '';
  const after = idx + needle.length < example.length ? example[idx + needle.length] : '';
  if (/[a-z]/i.test(before) || /[a-z]/i.test(after)) return null;
  return { start: idx, end: idx + needle.length };
}

function makeStem(word: QuizWord): string | null {
  const pos = locateTerm(word.example || '', word.term);
  if (!pos) return null;
  return `${word.example!.slice(0, pos.start)}____${word.example!.slice(pos.end)}`;
}

/** 该词能不能出某题型（不能则轮换到下一个） */
export function canAsk(kind: QuizKind, word: QuizWord, pool: QuizWord[], limits: { audio?: boolean } = {}): boolean {
  switch (kind) {
    case 'wordToImage':
    case 'imageToWord':
      return !!word.image && withImage(pool).length >= 4;
    case 'spell':
      return word.term.length > 1;
    case 'listen':
      // 语音合成不可用的端不出听音题（不拿"点了没声音"糊弄人）
      return limits.audio !== false;
    case 'cloze':
      return !!makeStem(word);
  }
}

function withImage(pool: QuizWord[]): QuizWord[] {
  return pool.filter((w) => !!w.image);
}

/** 选干扰项：同池、去重（按 label）、不同义 */
function pickDistractors(
  pool: QuizWord[],
  answer: QuizWord,
  keyOf: (w: QuizWord) => string,
  rand: () => number,
  exclude?: (w: QuizWord) => boolean
): QuizWord[] {
  const answerKey = keyOf(answer).toLowerCase();
  const answerMeaning = answer.meaning.trim();
  const seen = new Set([answerKey]);
  const out: QuizWord[] = [];
  const candidates = shuffled(
    pool.filter(
      (w) =>
        w.id !== answer.id &&
        w.meaning.trim() !== answerMeaning &&
        (!answer.group || w.group !== answer.group) &&
        (!exclude || !exclude(w))
    ),
    rand
  );
  for (const w of candidates) {
    const k = keyOf(w).toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(w);
    if (out.length >= 3) break;
  }
  return out;
}

/**
 * 生成一道题。
 * @param seedRound 第几轮（同一词在不同轮次会换选项顺序）
 */
export function buildQuestion(
  word: QuizWord,
  pool: QuizWord[],
  kind: QuizKind,
  seedRound = 0
): QuizQuestion | null {
  const rand = mulberry32(hashString(`${word.id}:${kind}:${seedRound}`));
  const base = {
    kind,
    wordId: word.id,
    term: word.term,
    phonetic: word.phonetic,
    meaning: word.meaning
  };
  if (kind === 'wordToImage' || kind === 'imageToWord') {
    const candidates = withImage(pool);
    if (!word.image || candidates.length < 4) return null;
    const others = pickDistractors(candidates, word, (w) => w.image || '', rand);
    if (others.length < 3) return null;
    if (kind === 'wordToImage') {
      const opts = shuffled([word, ...others], rand).map((w) => ({
        key: w.id,
        label: w.term,
        image: w.image
      }));
      return { ...base, promptText: word.term, options: opts, answerKey: word.id };
    }
    const opts = shuffled([word, ...others], rand).map((w) => ({
      key: w.id,
      label: w.term,
      image: w.image
    }));
    return { ...base, promptImage: word.image, options: opts, answerKey: word.id };
  }
  if (kind === 'spell') {
    return { ...base, options: [], answerKey: word.id, answerText: word.term };
  }
  if (kind === 'listen') {
    const others = pickDistractors(pool, word, (w) => w.meaning, rand);
    if (others.length < 3) return null;
    const opts = shuffled([word, ...others], rand).map((w) => ({ key: w.id, label: w.meaning }));
    return { ...base, speakText: word.term, options: opts, answerKey: word.id };
  }
  // cloze
  const stem = makeStem(word);
  if (!stem) return null;
  const others = pickDistractors(pool, word, (w) => w.term, rand);
  if (others.length < 3) return null;
  const opts = shuffled([word, ...others], rand).map((w) => ({ key: w.id, label: w.term }));
  return { ...base, stem, options: opts, answerKey: word.id };
}

/**
 * 给一整轮词表分配题型：按 KIND_CYCLE 顺序铺，遇到不支持的类型就跳过。
 * @param offset 轮次偏移 —— 每一轮整体错开一格，同一个词不会永远考同一种题型
 */
export function assignKinds(
  words: QuizWord[],
  pool: QuizWord[],
  offset = 0,
  limits: { audio?: boolean } = {}
): QuizKind[] {
  const kinds: QuizKind[] = [];
  let cursor = offset % KIND_CYCLE.length;
  for (const word of words) {
    let kind: QuizKind | null = null;
    for (let i = 0; i < KIND_CYCLE.length; i++) {
      const candidate = KIND_CYCLE[(cursor + i) % KIND_CYCLE.length];
      if (canAsk(candidate, word, pool, limits)) {
        kind = candidate;
        cursor = (cursor + i + 1) % KIND_CYCLE.length;
        break;
      }
    }
    kinds.push(kind || 'spell');
  }
  return kinds;
}

/** 判分：拼写题按去空格、忽略大小写比较 */
export function checkSpelling(answer: string, expected: string): boolean {
  return answer.trim().toLowerCase() === expected.trim().toLowerCase();
}

/** 拼写提示：首字母 + 其余下划线（用一次提示，质量分只给 3） */
export function spellHint(term: string): string {
  if (!term) return '';
  return term
    .split('')
    .map((ch, i) => (i === 0 || ch === ' ' || ch === '-' ? ch : '_'))
    .join(' ');
}
