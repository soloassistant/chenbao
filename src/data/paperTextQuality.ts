/**
 * 真题文本层的**乱码检测** —— 纯函数，零 I/O。
 *
 * ## 为什么要有这一层
 *
 * PDF 的**文本层**不等于**可读文本**。源站换了字体编码（或字体子集没带 ToUnicode 映射）时，
 * 抽出来的是「看着像字、其实不是字」的乱码。实测两类（样本见下方注释）：
 *
 *   ① **Latin-1 扩展乱码**（CAIE 页脚实测样本）：
 *      `Ĭ×Ċ®Ġ´íÈõÏĪÅĊÞù¸þ×`
 *      —— UTF-8 字节被按 cp1252 / Latin-1 解码出来的典型长相（高位字符成串出现）。
 *
 *   ② **整体移位乱码**（Pearson 图形页实测样本）：
 *      `)LJXUH  VKRZV WKH SODQ RI D JDUGHQ`
 *      —— 每个字母被整体 +3（ROT+3），还原出来是 "Figure shows the plan of a garden"。
 *      这一类**全是 ASCII**，光看「有没有怪字符」抓不到 ⇒ 必须另加一条判据。
 *
 * 判错的后果很具体：乱码文本拿去和另一源比对，重合率必然是 0 ⇒ 被判成**分歧**（要退回重核），
 * 而真相是「这个源根本没取到题面」⇒ 应该是**未取得**（要去把题面取回来）。
 * 两者处置完全不同 ⇒ 必须能机器判出「这段文本是不是乱码」。
 *
 * ## 为什么判定逻辑只写一份
 *
 * 入库流水线（`.tools/extract-caie-mc.mjs` 背后的 `.tools/lib/caie-mc-extract.mjs`）、
 * 双源核验（`src/data/paperDualSource.ts`）、门禁（`.tools/verify-paper-dual-source.mjs`
 * 与 `.tools/verify-caie-import.mjs`）全部调用本模块 ⇒ 不会出现「门禁说没乱码、流水线说有」的分裂。
 *
 * ## 口径：宁可漏判，不要误判
 *
 * 误判成乱码的代价是「把好题当坏题剔掉」；漏判的代价是「把乱码发给用户」。
 * 两边都不轻 ⇒ 判据取**多条信号同时成立**，并且所有阈值都写在这里、导出去，
 * 门禁用构造输入打靶，变异用例打在这些阈值上。
 *
 * ⚠️ 已知局限（如实登记）：「重音字母 + 弯引号」的组合（例如德语 `Müller’s`）会被
 * 判成 mojibake-bigram。当前语料是英文卷（CAIE / Edexcel），未触发；
 * 若以后收录法语/德语卷，这条要重新校准（不要静默放宽阈值）。
 */

/** 命中的判据名（写进报告里能追到具体原因）。 */
export type GarbleSignal = 'latin-ext' | 'mojibake-bigram' | 'cipher-shift' | 'control-char';

export interface GarbleReport {
  /** 是不是乱码 */
  garbled: boolean;
  /** 命中的判据（空数组 = 没命中） */
  signals: GarbleSignal[];
  /** 可疑字符占比（可疑字符数 / 非空白字符数） */
  ratio: number;
  /** 人可读的原因（可直接写进 reasons） */
  reason: string;
}

/* ── 阈值（全部导出：门禁用构造输入打靶，变异用例打在这里）──────────── */

/** 可疑字符占比下限（latin-ext 判据） */
export const GARBLE_MIN_SUSPICIOUS_RATIO = 0.15;
/** 可疑字符个数下限（latin-ext 判据）：1~2 个怪字符不算乱码 */
export const GARBLE_MIN_SUSPICIOUS_COUNT = 3;
/** 移位判据要求的最小「≥3 字母」词数 */
export const GARBLE_MIN_CIPHER_TOKENS = 4;
/** 移位判据：按某位移还原后，英文虚词占比至少要到这个水平 */
export const GARBLE_MIN_CIPHER_STOPWORD_RATIO = 0.2;
/** 原文里虚词占比至少到这个水平 ⇒ 是人话，不可能是移位乱码 */
export const GARBLE_MAX_BASE_STOPWORD_RATIO = 0.1;
/** 移位判据：原文里「≥3 字母且没有元音」的词占比下限 */
export const GARBLE_MIN_VOWELLESS_RATIO = 0.4;
/** 移位判据：还原后至少要命中这么多个**不同**的虚词（防「反复出现同一个 a」蒙混过关） */
export const GARBLE_MIN_CIPHER_STOPWORD_KINDS = 2;

/* ── 字符判定 ─────────────────────────────────────────────────────── */

/**
 * 欧洲语言里常见的重音字母（**弱信号**：单看它们不算乱码，只在与 cp1252 符号相邻时可疑）。
 *
 * ⚠️ 为什么要分级：中文题干、数学符号（`×` `±` `√`）、希腊字母（`Ω` `π`）、欧洲重音字母
 * 都是**正常的**非 ASCII。把它们一律算成乱码 ⇒ 好题被判废（误判）。
 */
const COMMON_LETTERS = new Set(
  ('àáâäãåçèéêëìíîïñòóôöõùúûüýÿ' +
   'ÀÁÂÄÃÅÇÈÉÊËÌÍÎÏÑÒÓÔÖÕÙÚÛÜÝ').split('')
);

/**
 * 合法的非 ASCII 符号（数学 / 货币 / 标点 / 文字）。
 *
 * ⚠️ Latin Extended-A（U+0100–U+017F）**不在白名单里**：实测乱码样本里的
 * `Ċ`（U+010A）、`Ġ`（U+0120）、`Ĭ`（U+012C）、`Ī`（U+012A）全在这一区 ⇒ 必须算可疑。
 */
const ALLOWED_RANGES: Array<[number, number]> = [
  [0x00a0, 0x00a0], // 不换行空格
  [0x00a3, 0x00a3], // £
  [0x00b0, 0x00b1], // ° ±
  [0x00b2, 0x00b3], // ² ³
  [0x00b5, 0x00b5], // µ
  [0x00b9, 0x00b9], // ¹
  [0x00bc, 0x00be], // ¼ ½ ¾
  [0x00d7, 0x00d7], // ×
  [0x00f7, 0x00f7], // ÷
  [0x0370, 0x03ff], // 希腊字母（Ω π）
  [0x2000, 0x206f], // 通用标点（’ “ ” … – —）
  [0x2070, 0x209f], // 上下标
  [0x20a0, 0x20cf], // 货币符号（€）
  [0x2100, 0x214f], // 类字母符号（™ ℃）
  [0x2190, 0x21ff], // 箭头
  [0x2200, 0x22ff], // 数学运算符（√ ≈ ≤ ≥ ∫）
  [0x2300, 0x23ff], // 杂项技术符号
  [0x25a0, 0x25ff], // 几何图形（▲ ■）
  [0x2700, 0x27bf], // 装饰符号（✓ ✗ —— 实测真题选项里就有）
  [0x3000, 0x303f], // 中日韩标点
  [0x3040, 0x30ff], // 假名
  [0x3400, 0x9fff], // 中日韩统一表意文字
  [0xff00, 0xffef]  // 全角
];

/**
 * 这个字符是不是「可疑字符」（latin-ext 判据用）。
 *
 * ⚠️ 判据是「非 ASCII **且** 不在常见重音字母 / 合法符号区间里」⇒ 一律可疑。
 * 这样 Latin Extended-A（`Ċ` `Ġ` `Ĭ` `Ī` 这些实测乱码字符）自动落进来，
 * 而中文、希腊字母、数学符号、`✓`/`✗` 这类装饰符号都被白名单挡住。
 */
function isSuspiciousChar(ch: string): boolean {
  const code = ch.codePointAt(0) || 0;
  if (code < 0x80) return false;                       // ASCII 一律不算可疑
  if (COMMON_LETTERS.has(ch)) return false;           // 欧洲常见重音字母：单看不算可疑
  for (const [lo, hi] of ALLOWED_RANGES) {
    if (code >= lo && code <= hi) return false;         // 合法的符号 / 文字
  }
  return true;
}

/** 控制字符（制表/换行除外）——出现一个就说明文本层被切坏了。 */
function isControlChar(ch: string): boolean {
  const code = ch.codePointAt(0) || 0;
  if (code === 9 || code === 10 || code === 13) return false;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
}

/* ── mojibake 二连判据 ────────────────────────────────────────────── */

/**
 * UTF-8 字节被按 cp1252 解码时，**第二字节**落在 U+0080–U+00BF，
 * 在 cp1252 里对应的是这些符号/标点。
 */
const CP1252_TRAIL_CODES = new Set([
  0x0080, 0x0081, 0x0082, 0x0083, 0x0084, 0x0085, 0x0086, 0x0087, 0x0088, 0x0089, 0x008a, 0x008b,
  0x008c, 0x008d, 0x008e, 0x008f, 0x0090, 0x0091, 0x0092, 0x0093, 0x0094, 0x0095, 0x0096, 0x0097,
  0x0098, 0x0099, 0x009a, 0x009b, 0x009c, 0x009d, 0x009e, 0x009f,
  0x00a0, 0x00a1, 0x00a2, 0x00a3, 0x00a4, 0x00a5, 0x00a6, 0x00a7, 0x00a8, 0x00a9, 0x00aa, 0x00ab,
  0x00ac, 0x00ad, 0x00ae, 0x00af, 0x00b0, 0x00b1, 0x00b2, 0x00b3, 0x00b4, 0x00b5, 0x00b6, 0x00b7,
  0x00b8, 0x00b9, 0x00ba, 0x00bb, 0x00bc, 0x00bd, 0x00be, 0x00bf
]);

/** cp1252 里「第一字节」被解出来的那些符号（在 U+2000 段）。 */
const CP1252_TRAIL_SPECIALS = new Set([
  0x20ac, 0x2122, 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e,
  0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x0152, 0x0161, 0x017e, 0x02c6, 0x02dc
]);

/**
 * 「mojibake 二连」：**Latin-1 字母**紧跟一个 **cp1252 第二字节符号**。
 *
 * 典型：UTF-8 的 `“`(E2 80 9C) 被按 cp1252 解出来是 `â€œ` ⇒ `â` + `€`。
 * 正常英文正文里不会出现「重音字母后面紧跟弯引号/破折号/商标」这种组合。
 */
function hasMojibakeBigram(text: string): boolean {
  const chars = Array.from(text);
  for (let i = 0; i + 1 < chars.length; i += 1) {
    const lead = chars[i].codePointAt(0) || 0;
    if (lead < 0x00c0 || lead > 0x00ff) continue;    // 第一字节必须是 Latin-1 字母
    const trail = chars[i + 1].codePointAt(0) || 0;
    if (CP1252_TRAIL_CODES.has(trail) || CP1252_TRAIL_SPECIALS.has(trail)) return true;
  }
  return false;
}

/* ── 移位（Caesar）判据 ───────────────────────────────────────────── */

/**
 * 英文虚词表：判「这段是不是人话」用。
 *
 * 原理：英文虚词出现得极密；被整体移位后它们全都认不出来。
 * 所以「原文里几乎没有虚词，但按某个位移还原后虚词一大把」⇒ 原文本是移位乱码。
 */
const STOPWORDS = new Set(
  ('the a an and or but of to in on at for from with without by as is are was were be been being ' +
   'it its this that these those there their them they we you your if not no so than then what ' +
   'which when where why how do does did has have had can could will would shall should may might ' +
   'must each any all some one two three four five six seven eight nine ten both more most other ' +
   'into over under between about after before because also such only own same too very just now ' +
   'here up out down through during above below further once again against whose whom while ' +
   'given shown using used value values mark marks total calculate state write following question ' +
   'paper available correct incorrect figure table page instructions answer means based describe ' +
   'explain find work working complete completed part parts line lines').split(' ')
);

interface StopwordStats {
  /** 命中占比（分母只算 ≥2 字母的词） */
  ratio: number;
  /** 命中的个数 */
  count: number;
  /** 命中的**不同**虚词个数 */
  kinds: number;
}

/**
 * 词表命中率。
 *
 * ⚠️ 分母只算「≥2 字母」的词：单字母 `a` / `i` 在移位还原里太容易碰巧出现
 * （实测：公式碎片 `– CHC l – CHC l –` 整体移位后全是 `a` ⇒ 旧判据误判成乱码）。
 */
function stopwordStats(tokens: string[]): StopwordStats {
  const words = tokens.filter((t) => t.length >= 2);
  if (words.length === 0) return { ratio: 0, count: 0, kinds: 0 };
  const hits = words.filter((t) => STOPWORDS.has(t));
  return {
    ratio: hits.length / words.length,
    count: hits.length,
    kinds: new Set(hits).size
  };
}

/** 把一个纯字母词整体位移 k 位（k>0 = 往后移）。 */
function shiftToken(token: string, k: number): string {
  let out = '';
  for (const ch of token) {
    const code = ch.charCodeAt(0);
    if (code >= 97 && code <= 122) out += String.fromCharCode(((code - 97 - k + 26) % 26) + 97);
    else if (code >= 65 && code <= 90) out += String.fromCharCode(((code - 65 - k + 26) % 26) + 65);
    else out += ch;
  }
  return out;
}

export interface CipherReport {
  /** 是不是移位乱码 */
  shifted: boolean;
  /** 还原用的位移量（字母往后移多少位能还原成英语） */
  shift: number;
  /** 原文的虚词占比 */
  baseRatio: number;
  /** 还原后最好的虚词占比 */
  bestRatio: number;
  /** 还原后命中的不同虚词个数 */
  bestKinds: number;
  /** 原文里「≥3 字母且无元音」的词占比 */
  vowellessRatio: number;
}

/**
 * 移位乱码判据。
 *
 * 实测样本：`)LJXUH  VKRZV WKH SODQ RI D JDUGHQ`
 *   → 减 3 位还原成 "figure shows the plan of a garden" ⇒ 虚词 the/of 占 2/6 = 0.33。
 *
 * 四条同时成立才判乱码（避免把「缩写串」「公式碎片」误判）：
 *   ① 原文几乎没有虚词（< 0.1）—— 人话不可能没有虚词；
 *   ② 原文里「≥3 字母且没有元音」的词占比 ≥ 0.4 —— 移位后的英语全是辅音团；
 *   ③ 存在某个位移，还原后虚词占比 ≥ 0.2 —— 证明「还原得回来」；
 *   ④ 还原后命中**至少 2 个不同**虚词 —— 防「整段还原成同一个 a」蒙混过关。
 */
export function detectCipherShift(text: string): CipherReport {
  const tokens = (String(text || '').toLowerCase().match(/[a-z]+/g) || []);
  const longTokens = tokens.filter((t) => t.length >= 3);
  const base = stopwordStats(tokens);
  const vowellessRatio = longTokens.length
    ? longTokens.filter((t) => !/[aeiouy]/.test(t)).length / longTokens.length
    : 0;

  const out: CipherReport = {
    shifted: false, shift: 0, baseRatio: base.ratio, bestRatio: base.ratio,
    bestKinds: base.kinds, vowellessRatio
  };
  if (longTokens.length < GARBLE_MIN_CIPHER_TOKENS) return out;
  if (base.ratio >= GARBLE_MAX_BASE_STOPWORD_RATIO) return out;
  if (vowellessRatio < GARBLE_MIN_VOWELLESS_RATIO) return out;

  let best = 0;
  let bestShift = 0;
  let bestKinds = 0;
  for (let k = 1; k < 26; k += 1) {
    const stats = stopwordStats(tokens.map((t) => shiftToken(t, k)));
    if (stats.ratio > best) {
      best = stats.ratio;
      bestShift = k;
      bestKinds = stats.kinds;
    }
  }
  return {
    shifted: best >= GARBLE_MIN_CIPHER_STOPWORD_RATIO && bestKinds >= GARBLE_MIN_CIPHER_STOPWORD_KINDS,
    shift: bestShift,
    baseRatio: base.ratio,
    bestRatio: best,
    bestKinds,
    vowellessRatio
  };
}

/* ── 主判定 ───────────────────────────────────────────────────────── */

/**
 * 判一段文本是不是乱码。
 *
 * 返回值里带**具体判据与比例**，好让报告能写「为什么判它乱码」，
 * 而不是只留一个布尔值（布尔值没法追责）。
 */
export function detectTextGarble(text: string): GarbleReport {
  const raw = typeof text === 'string' ? text : '';
  const signals: GarbleSignal[] = [];

  if (!raw.trim()) {
    return { garbled: false, signals, ratio: 0, reason: '空文本' };
  }

  /* 判据一：可疑字符密度（Latin-1 扩展乱码 / 字体编码乱码） */
  let suspicious = 0;
  let countable = 0;
  let controls = 0;
  for (const ch of raw) {
    if (/\s/.test(ch)) continue;
    countable += 1;
    if (isControlChar(ch)) controls += 1;
    if (isSuspiciousChar(ch)) suspicious += 1;
  }
  const ratio = countable > 0 ? suspicious / countable : 0;
  if (suspicious >= GARBLE_MIN_SUSPICIOUS_COUNT && ratio >= GARBLE_MIN_SUSPICIOUS_RATIO) {
    signals.push('latin-ext');
  }

  /* 判据二：控制字符（文本层被切坏的直接证据） */
  if (controls > 0) signals.push('control-char');

  /* 判据三：UTF-8→cp1252 的二连特征（`â€œ` 这种） */
  if (hasMojibakeBigram(text)) signals.push('mojibake-bigram');

  /* 判据四：整体移位（全是 ASCII 的那类乱码） */
  const cipher = detectCipherShift(raw);
  if (cipher.shifted) signals.push('cipher-shift');

  const garbled = signals.length > 0;
  const parts: string[] = [];
  if (signals.includes('latin-ext')) {
    parts.push(`高位乱码字符占比 ${ratio.toFixed(2)}（≥ ${GARBLE_MIN_SUSPICIOUS_RATIO}）`);
  }
  if (signals.includes('control-char')) parts.push('含控制字符');
  if (signals.includes('mojibake-bigram')) parts.push('含 UTF-8→cp1252 的二连乱码特征');
  if (signals.includes('cipher-shift')) {
    parts.push(`字母整体移位 ${cipher.shift} 位后还原得出英语（虚词占比 ${cipher.bestRatio.toFixed(2)}）`);
  }
  return {
    garbled,
    signals,
    ratio,
    reason: garbled ? parts.join('；') : '未命中乱码判据'
  };
}

/** 只要一个布尔值时用这个。 */
export function isGarbledText(text: string): boolean {
  return detectTextGarble(text).garbled;
}
