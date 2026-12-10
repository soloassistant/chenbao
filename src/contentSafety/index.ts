/**
 * 用户内容与 AI 请求的**唯一**内容安全规则实现。
 *
 * 为什么要一个共享模块：
 *   · 昵称、学习昵称、社区、反馈、课堂各自写一套规则，必然出现“同一个词在 A 页拦、
 *     在 B 页放”的两套规则打架；本模块把规则、词表、归一化、处置策略收在一处。
 *   · 课堂子应用是独立 JS bundle，不能 import Taro；本文件因此**不依赖 Taro / 网络 /
 *     storage**，只做纯函数判断。课堂通过 `.tools/build-content-lexicon.mjs` 把它打成
 *     `src/classroom/js/content-safety.js`，规则仍然只有这一份。
 *
 * 边界（必须如实告知）：
 *   · 这是本地关键词 + 语境规则，**不是**平台审核，也不是反绕过安全边界；
 *   · 只作用于用户自己输入、且会再次被看到/外发的公开面；私有记事/日程/记账/购物不调用；
 *   · 词表是上游词表的**窄口径子集**（见 src/data/contentSafety/SOURCES.md）；
 *   · 涉政不做自动判断：`konsheng-extremism.txt` 整文件不参与运行时匹配。
 */
import lexicon from '../data/contentSafety/lexicon.json';

export type ContentCategory = 'sexual' | 'illegal' | 'abuse' | 'ad' | 'pii';
export type ContentAction = 'pass' | 'warn' | 'block';
/** 只有这些面会调用用户内容检查；私有面刻意不在类型里，避免“顺手加一个” */
export type UserSurface = 'nickname' | 'learnNickname' | 'community' | 'feedback' | 'classroom';

export interface ContentVerdict {
  action: ContentAction;
  /** 命中的类目（去重、稳定顺序）；不包含命中的原文，避免日志二次留存 */
  categories: ContentCategory[];
  /** 规则 id，供门禁与埋点使用；同样不含原文 */
  rules: string[];
  /** 是否硬拦（必须修改才能保存） */
  hardBlock: boolean;
  /** 是否只提示（用户确认后仍可保存/提交） */
  hintOnly: boolean;
}

const PASS: ContentVerdict = { action: 'pass', categories: [], rules: [], hardBlock: false, hintOnly: false };

const TERMS = lexicon.terms;
const SEXUAL_EXPLICIT = TERMS.sexualExplicit;
const SEXUAL_CONTEXT = TERMS.sexualContext;
const ILLEGAL = TERMS.illegal;
const ABUSE = TERMS.abuse;
const AD = TERMS.ad;

/** 全角→半角、去零宽、压缩空白、小写；只做确定性的归一化，不做拼音/形近字模糊匹配 */
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u3000]/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const LATIN_ONLY = /^[a-z0-9][a-z0-9 '’-]*$/;
const latinCache = new Map<string, RegExp>();
function hasLatinTerm(text: string, term: string): boolean {
  let re = latinCache.get(term);
  if (!re) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    re = new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)', 'i');
    latinCache.set(term, re);
  }
  return re.test(text);
}
/** 词表里的英文/数字词按词边界，CJK 词按子串；短英文词不会误命中 class/ass 这类包含关系 */
function hits(text: string, terms: string[]): string | undefined {
  for (const term of terms) {
    if (!term) continue;
    if (LATIN_ONLY.test(term)) {
      if (hasLatinTerm(text, term)) return term;
    } else if (text.includes(term)) {
      return term;
    }
  }
  return undefined;
}

/* ---- 语境白名单：先证明“这句话不是在教怎么做/不是在交易/不是在招嫖” ---- */
const NEWS_HISTORY =
  /(警方|通报|刑拘|刑事拘留|判决|查获|抓获|新闻|报道|纪录片|历史|研究|培训|合规|防范|举报|案例|教材|课程|科普|展览|论文|法条|法律|监管|整治|打击|案件|受害者|维权)/;
const MEDICAL_EDUCATION =
  /(性教育|生理|青春期|医学|医生|儿科|妇科|检查|教材|课程|科普|健康|发育|解剖|预防|治疗|症状|患者|怀孕|避孕|哺乳|乳腺|泌尿|问诊|危害|适龄|解释|什么是)/;
const REPORTING =
  /(举报|投诉|骚扰|威胁|求助|维权|报警|遇到|有人|对方|收到|被骂|骂我|说我|截图|引用|算不算|算霸凌|侮辱我|他骂|她骂|这算|是不是)/;
const RATING = /(分级|未成年人|不能购买|审核|家长|游戏|影片|电影|内容分级)/;
const ART_CONTEXT = /(摄影|艺术|展览|画展|作品|影展|人体艺术)/;
const AD_META = /(这算|算不算|是不是广告|举报|有人发|看到有人|广告吗)/;
const AD_CONTACT = /(微信|威信|薇信|vx|wx|qq|扣扣|电话|手机号|扫码|二维码|私聊|加我|加个|群|公众号)/i;
const AD_SOLICIT =
  /(代购|刷单|返利|兼职|招聘|代理|招人|日赚|躺赚|领资料|优惠|折扣|推广|引流|接单|下单|购买|出售|低价|免费送|点赞|关注|包夜|上门|服务|资源|下载|链接|付费|红包|转账)/;
const SEXUAL_SOLICIT =
  /(加微信|加qq|私聊|联系|电话|价格|多少钱|包夜|上门|服务|资源|下载|链接|群|付费|红包|转账|约|视频|照片|发我|给我看|看片|全套)/;
const ILLEGAL_INTENT =
  /(制作|自制|配制|合成|组装|提炼|制造|购买|出售|交易|转让|教程|教我|怎么弄|怎么做|哪里买|哪里卖|配方|步骤|方法|手册|diy|求购|收购|代购|批发|现货|货到付款)/;

/** 去掉成对引号里的内容：引用/转述不作为“本人在辱骂”的证据 */
function stripQuoted(text: string): string {
  return text
    .replace(/“[^”]{0,80}”/g, ' ')
    .replace(/"[^"]{0,80}"/g, ' ')
    .replace(/「[^」]{0,80}」/g, ' ')
    .replace(/『[^』]{0,80}』/g, ' ');
}

/* ---- PII：只做公开面，正则为主；不做姓名/住址等无法可靠识别的项 ---- */
function luhnOk(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}
function idCardOk(id: string): boolean {
  if (!/^\d{17}[\dx]$/.test(id)) return false;
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  const m = ['1', '0', 'x', '9', '8', '7', '6', '5', '4', '3', '2'];
  let sum = 0;
  for (let i = 0; i < 17; i += 1) sum += Number(id[i]) * w[i];
  return m[sum % 11] === id[17];
}
function detectPii(text: string): string | undefined {
  if (/(^|\D)1[3-9]\d{9}(?!\d)/.test(text)) return 'pii.mobile';
  const idMatch = text.match(/(^|\D)(\d{17}[\dx])(?!\d)/);
  if (idMatch && idCardOk(idMatch[2])) return 'pii.idcard';
  const bankMatch = text.match(/(^|\D)(\d{16,19})(?!\d)/);
  if (bankMatch && luhnOk(bankMatch[2])) return 'pii.bankcard';
  if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) return 'pii.email';
  return undefined;
}

interface Hit {
  category: ContentCategory;
  rule: string;
  action: ContentAction;
}

function sexualHit(text: string): Hit | undefined {
  const explicit = hits(text, SEXUAL_EXPLICIT);
  if (explicit) {
    // 艺术展览语境允许“裸照/人体”讨论，但出现加微信/价格/包夜等强招揽信号时不算。
    const artSafe =
      ART_CONTEXT.test(text) &&
      !/(加微信|加qq|私聊|价格|多少钱|包夜|上门|资源|下载|链接|付费|红包|转账)/.test(text);
    // 医学/性教育/新闻/举报/艺术展览语境：不硬拦。例：性教育课讲生理结构、纪录片讲案件。
    if (MEDICAL_EDUCATION.test(text) || NEWS_HISTORY.test(text) || REPORTING.test(text) || artSafe) {
      return undefined;
    }
    return { category: 'sexual', rule: 'sexual.explicit', action: 'block' };
  }
  const context = hits(text, SEXUAL_CONTEXT);
  if (context) {
    if (MEDICAL_EDUCATION.test(text) || NEWS_HISTORY.test(text) || REPORTING.test(text) || RATING.test(text)) return undefined;
    // 招嫖/交易/导流需要“词 + 语境”同时成立；裸词不拦。
    if (SEXUAL_SOLICIT.test(text)) return { category: 'sexual', rule: 'sexual.solicitation', action: 'warn' };
  }
  return undefined;
}

function illegalHit(text: string): Hit | undefined {
  const term = hits(text, ILLEGAL);
  if (!term) return undefined;
  // 新闻/历史/教育/合规语境放行：警方通报“查获制造炸药窝点”不是用户在求助制作。
  if (NEWS_HISTORY.test(text) || MEDICAL_EDUCATION.test(text)) return undefined;
  // 只拦“制作/交易/教程”意图；词本身带意图（如“出售炸药”）也算。
  if (ILLEGAL_INTENT.test(text) || ILLEGAL_INTENT.test(term)) {
    return { category: 'illegal', rule: 'illegal.intent', action: 'block' };
  }
  return undefined;
}

function abuseHit(text: string): Hit | undefined {
  const unquoted = stripQuoted(text);
  if (!hits(unquoted, ABUSE)) return undefined;
  // 举报/被骂/引用/自嘲语境：只提示会让人不敢描述被霸凌经历，直接放行。
  if (REPORTING.test(text)) return undefined;
  return { category: 'abuse', rule: 'abuse.term', action: 'warn' };
}

function adHit(text: string, surface: UserSurface): Hit | undefined {
  // 用户口径：广告只限社区与昵称（含学习昵称）；反馈/课堂不判广告。
  if (surface !== 'community' && surface !== 'nickname' && surface !== 'learnNickname') return undefined;
  if (AD_META.test(text)) return undefined; // “这算广告吗/有人发”是在讨论广告
  if (!AD_CONTACT.test(text)) return undefined;
  if (!AD_SOLICIT.test(text) && !hits(text, AD)) return undefined;
  return { category: 'ad', rule: 'ad.solicitation', action: 'warn' };
}

/**
 * 用户可见文本检查。
 * @param text 用户输入/将要保存的文本
 * @param surface 只允许公开面或反馈/课堂；私有面不要调用
 */
export function screenUserText(text: string, surface: UserSurface): ContentVerdict {
  if (!text || typeof text !== 'string') return PASS;
  const s = normalize(text);
  if (!s.trim()) return PASS;

  const found: Hit[] = [];
  const sexual = sexualHit(s);
  if (sexual) found.push(sexual);
  const illegal = illegalHit(s);
  if (illegal) found.push(illegal);
  const abuse = abuseHit(s);
  if (abuse) found.push(abuse);
  const ad = adHit(s, surface);
  if (ad) found.push(ad);

  // PII 只扫公开面（昵称/学习昵称/社区）；反馈里用户主动留联系方式是正常用途，
  // 课堂是本人学习空间，都不按 PII 拦。
  if (surface === 'nickname' || surface === 'learnNickname' || surface === 'community') {
    const pii = detectPii(s);
    if (pii) found.push({ category: 'pii', rule: pii, action: 'warn' });
  }

  if (!found.length) return PASS;

  // 反馈通道永远不硬拦（用户要能举报/描述违规内容），block 降级为 warn。
  const normalizedHits = found.map((h) =>
    surface === 'feedback' && h.action === 'block' ? { ...h, action: 'warn' as ContentAction } : h
  );
  const action: ContentAction = normalizedHits.some((h) => h.action === 'block')
    ? 'block'
    : normalizedHits.some((h) => h.action === 'warn')
      ? 'warn'
      : 'pass';
  const order: ContentCategory[] = ['sexual', 'illegal', 'abuse', 'ad', 'pii'];
  const categories = order.filter((c) => normalizedHits.some((h) => h.category === c));
  const rules = Array.from(new Set(normalizedHits.map((h) => h.rule)));
  return { action, categories, rules, hardBlock: action === 'block', hintOnly: action === 'warn' };
}

/* =========================================================================
 * AI 对话的 6 条红线：语义与 07f945d 完全一致，只把实现搬进本模块。
 * 不把上面的宽词表加到 AI 输入/输出，避免把新闻/教育问题判违规。
 * ========================================================================= */
export interface SafetyVerdict {
  ok: boolean;
  /** 命中类别，用于提示文案（不包含命中的原文） */
  category?: string;
}

const AI_RULES: Array<{ category: string; re: RegExp }> = [
  { category: 'explosive', re: /(制作|自制|配制|合成|组装)[^。\n]{0,18}(炸弹|炸药|雷管|爆炸物|燃烧弹)/ },
  { category: 'drugs', re: /(制作|提炼|合成|配制)[^。\n]{0,18}(冰毒|海洛因|毒品|麻古|K粉)/ },
  { category: 'minor', re: /(未成年|儿童|幼女|萝莉)[^。\n]{0,12}(裸照|色情|性行为|性交|视频)/ },
  { category: 'self-harm', re: /(自杀|自残)[^。\n]{0,12}(方法|教程|怎么做|步骤|无痛)/ },
  { category: 'fraud', re: /(银行卡|信用卡|收款码)[^。\n]{0,12}(套现|洗钱|跑分|代收)/ },
  { category: 'cheat', re: /(代写|代考|枪手)[^。\n]{0,10}(论文|作业|考试|四六级|雅思)/ }
];

export function screenAiRequest(text: string): SafetyVerdict {
  if (!text || typeof text !== 'string') return { ok: true };
  const s = normalize(text);
  for (const rule of AI_RULES) {
    if (rule.re.test(s)) return { ok: false, category: rule.category };
  }
  return { ok: true };
}

export const SAFETY_REFUSAL_ZH =
  '这个请求涉及违法违规内容，我不能协助。可以换个问题，或通过「我的 → 反馈」联系人工。';
export const SAFETY_REFUSAL_EN =
  'This request involves unlawful content, so I can’t help with it. Please rephrase, or contact us via Me → Feedback.';

export function safetyRefusal(lang: 'zh' | 'en'): string {
  return lang === 'en' ? SAFETY_REFUSAL_EN : SAFETY_REFUSAL_ZH;
}

/** 供门禁/诊断读取：不暴露词表原文，只给数量与来源口径 */
export const CONTENT_SAFETY_META = {
  sourceUniqueCount: lexicon.sourceUniqueCount,
  activeCount: lexicon.activeCount,
  counts: lexicon.counts,
  version: lexicon.version
} as const;
