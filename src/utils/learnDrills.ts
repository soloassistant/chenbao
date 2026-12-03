/**
 * 学习练习题生成器：从课程词库（data/learn.ts）自动派生三类练习，零额外数据成本。
 * - 语法：例句关键词填空（选词补全）
 * - 听力：听音选义（TTS 播报 + 四选一）
 * - 口语：跟读句清单
 * 纯函数、可缓存于 useMemo；每轮随机洗牌。
 *
 * ★ 2026-12-02 教材维度：
 *   · 语法题：课程有**显式**语法题（course.grammar，真语法点）⇒ 用显式的；
 *     没有才回退到「例句挖词」的派生题（基础教材）。
 *   · 写作题：课程有**显式**写作任务（course.writing）⇒ 用显式的；
 *     没有才回退到「把中文例句翻成目标语」的派生题（基础教材）。
 *   · 写作判分：与参考句做文本相似度（复用口语的 Dice 算法）+ 关键词命中加权。
 */
import { LearnCourse, LearnLangId, LearnWord } from '@/data/learn';
import { TtsLang } from '@/utils/tts';

/* ---------------- 语种映射 ---------------- */

/** 课程语种 → TTS 播报语种 */
export function langToTts(langId: LearnLangId): TtsLang {
  switch (langId) {
    case 'ja':
      return 'ja-JP';
    case 'ko':
      return 'ko-KR';
    default:
      return 'en-US';
  }
}

/** 课程语种 → 微信同声传译识别语种（插件仅支持中英） */
export function langToAsr(langId: LearnLangId): 'zh_CN' | 'en_US' {
  return langId === 'en' ? 'en_US' : 'zh_CN';
}

/* ---------------- 洗牌工具 ---------------- */

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------------- 语法：例句填空 ---------------- */

export interface GrammarQuestion {
  /** 来源词 id（显式语法题没有对应词 ⇒ 用题目自身 id） */
  wordId: string;
  /** 填空句干（含 ____ 占位） */
  stem: string;
  /** 正确答案 */
  answer: string;
  /** 四选项（已洗牌，含正确项） */
  options: string[];
  /** 正确词中文释义（答后展示；显式语法题里是语法点名） */
  meaningCn: string;
  /** 完整例句中文（答后展示；显式语法题里是中文讲解） */
  exampleCn: string;
  /** ★ 2026-12-02 显式语法题的语法点名（派生题为空） */
  point?: string;
  /** ★ 2026-12-02 显式语法题的中文讲解（派生题为空） */
  explain?: string;
}

/** 在例句中定位目标词（英文忽略大小写，日韩精确匹配）；未命中返回 null */
function locateTerm(example: string, term: string): { start: number; end: number } | null {
  const lower = example.toLowerCase();
  const needle = term.toLowerCase();
  const idx = lower.indexOf(needle);
  if (idx < 0) return null;
  return { start: idx, end: idx + term.length };
}

function pickDistractors(pool: string[], answer: string, count: number): string[] {
  const seen = new Set([answer.toLowerCase()]);
  const picked: string[] = [];
  for (const item of shuffle(pool)) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item);
    if (picked.length >= count) break;
  }
  return picked;
}

/**
 * 生成一课的语法题。
 *
 * ★ 2026-12-02：优先用**显式**语法题（course.grammar —— 真正的语法点，
 * 有语法点名、有针对性干扰项、有讲解）；没有才回退到「例句挖词」的派生题。
 * 回退必须保留：基础教材没有显式语法题，不能因为加了新教材就让它没有语法可练。
 */
export function buildGrammarQuestions(course: LearnCourse): GrammarQuestion[] {
  if (course.grammar && course.grammar.length > 0) {
    return shuffle(
      course.grammar.map((g) => ({
        wordId: g.id,
        stem: g.stem,
        answer: g.answer,
        options: shuffle([g.answer, ...g.distractors]),
        meaningCn: g.point,
        exampleCn: g.explain,
        point: g.point,
        explain: g.explain
      }))
    );
  }
  const terms = course.words.map((wd) => wd.term);
  const questions: GrammarQuestion[] = [];
  for (const word of course.words) {
    const pos = locateTerm(word.example, word.term);
    // 目标词太短（如 ko「길」）误伤率低，不额外限制；找不到命中则跳过
    if (!pos) continue;
    const distractors = pickDistractors(terms, word.term, 3);
    if (distractors.length < 3) continue;
    questions.push({
      wordId: word.id,
      stem: `${word.example.slice(0, pos.start)}____${word.example.slice(pos.end)}`,
      answer: word.example.slice(pos.start, pos.end),
      options: shuffle([word.example.slice(pos.start, pos.end), ...distractors]),
      meaningCn: word.meaning,
      exampleCn: word.exampleCn
    });
  }
  return shuffle(questions);
}

/* ---------------- 写作：写一句译文，按相似度判分 ---------------- */

export interface WritingTask {
  /** 题目 id */
  id: string;
  /** 中文提示（要用户写什么） */
  prompt: string;
  /** 目标语参考句 */
  reference: string;
  /** 应命中的关键词 */
  keywords: string[];
  /** 参考句的中文（答后展示） */
  referenceCn: string;
}

/**
 * 生成写作任务。
 *
 * ★ 2026-12-02：优先用**显式**写作任务（course.writing）；没有才回退到
 * 「把中文例句翻成目标语」的派生题（基础教材的每个词一句）。
 */
export function buildWritingTasks(course: LearnCourse): WritingTask[] {
  if (course.writing && course.writing.length > 0) {
    return course.writing.map((w) => ({
      id: w.id,
      prompt: w.prompt,
      reference: w.reference,
      keywords: w.keywords,
      referenceCn: w.prompt
    }));
  }
  return course.words.map((word) => ({
    id: `${word.id}-wr`,
    prompt: `把这句中文写成目标语：${word.exampleCn}`,
    reference: word.example,
    keywords: [word.term],
    referenceCn: word.exampleCn
  }));
}

/**
 * 写作判分：文本相似度 + 关键词命中。
 *
 * 为什么这么算（与口语的 speechSimilarity 同源）：
 *   · 相似度用 Dice bigram ⇒ 不要求逐字一致（用户写 "I want a coffee" 而参考是
 *     "I would like a coffee" 仍能拿高分），但整句结构错乱会明显掉分。
 *   · 关键词命中另占权重：关键词都写上了，即使句式略糙也不该判 0 分。
 *   · 用户什么都没写 ⇒ 0 分，绝不因为"没写"而给分。
 */
export function writingScore(task: { reference: string; keywords: string[] }, answer: string): number {
  const text = (answer || '').trim();
  if (!text) return 0;
  const sim = speechSimilarity(task.reference, text);
  const kw = task.keywords.filter((k) => text.toLowerCase().includes(String(k).toLowerCase())).length;
  const kwRate = task.keywords.length ? kw / task.keywords.length : 1;
  return Math.round(Math.min(100, (sim * 0.6 + kwRate * 0.4) * 100));
}

/* ---------------- 听力：听音选义 ---------------- */

export interface ListeningQuestion {
  wordId: string;
  /** 播报内容（目标语单词，不展示文字） */
  speakText: string;
  /** 四个中文释义选项（已洗牌） */
  options: string[];
  /** 正确释义 */
  answer: string;
  /** 答后展示：例句与中文 */
  example: string;
  exampleCn: string;
}

/** 生成一课的听力题（每词一题，选项取同课释义） */
export function buildListeningQuestions(course: LearnCourse): ListeningQuestion[] {
  const meanings = course.words.map((wd) => wd.meaning);
  return shuffle(course.words).map((word) => {
    const distractors = pickDistractors(meanings, word.meaning, 3);
    // 课程固定 6 词，干扰项必然充足；不足时兜底重复补位（理论不可达）
    while (distractors.length < 3) distractors.push(word.meaning + ' ');
    return {
      wordId: word.id,
      speakText: word.term,
      options: shuffle([word.meaning, ...distractors]),
      answer: word.meaning,
      example: word.example,
      exampleCn: word.exampleCn
    };
  });
}

/* ---------------- 口语：跟读句清单 ---------------- */

export interface SpeakingLine {
  wordId: string;
  term: string;
  reading?: string;
  meaningCn: string;
  /** 跟读目标句（目标语） */
  example: string;
  exampleCn: string;
}

export function buildSpeakingLines(course: LearnCourse): SpeakingLine[] {
  return course.words.map((wd: LearnWord) => ({
    wordId: wd.id,
    term: wd.term,
    reading: wd.reading,
    meaningCn: wd.meaning,
    example: wd.example,
    exampleCn: wd.exampleCn
  }));
}

/* ---------------- 口语评分：转写相似度 ---------------- */

/** 归一化：小写 + 去标点/空白，仅保留字母数字与 CJK/谚文/假名 */
function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g, '');
}

function bigrams(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length - 1; i++) out.push(text.slice(i, i + 2));
  return out;
}

/**
 * Dice 系数比较目标句与 ASR 转写相似度（0~1）。
 * 短句（归一化后 <2 字符）退化为等值比较。
 */
export function speechSimilarity(expected: string, actual: string): number {
  const a = normalizeForCompare(expected);
  const b = normalizeForCompare(actual);
  if (!a || !b) return 0;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const ga = bigrams(a);
  const gb = bigrams(b);
  const map = new Map<string, number>();
  ga.forEach((g) => map.set(g, (map.get(g) || 0) + 1));
  let hit = 0;
  gb.forEach((g) => {
    const n = map.get(g) || 0;
    if (n > 0) {
      map.set(g, n - 1);
      hit += 1;
    }
  });
  return (2 * hit) / (ga.length + gb.length);
}
