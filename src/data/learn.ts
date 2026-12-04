/**
 * 语言学习课程数据（MVP）：本地静态数据，零成本起步。
 * 结构：3 语种 × 3 级 × 每级 2 课 × 每课 6 词；后续可迁云数据库（结构保持一致）。
 *
 * ★ 2026-11-29 英文界面漏中文：语言名本来就有 `nameEn`，但**级别与课程没有** ——
 * 「入门 A1」「问候与自我介绍」「第一次见面就能开口」全是中文常量，
 * 英文界面下整条学习路径露中文。现在每个 level 补 `nameEn`/`descEn`，
 * 每个 course 补 `titleEn`/`themeEn`（字段必填 ⇒ 漏写编译期就报错）。
 *
 * ★ 2026-12-02 引入**教材**维度：语种 → 教材 → 级别 → 课。
 * 「会话进阶」教材的内容体量大（每语种 24 词 + 8 语法题 + 8 写作题），
 * 单独放在 data/learnTextbooks.ts，这里只做汇总。
 * ⚠️ learnTextbooks.ts 只 import **type** ⇒ 编译期擦除 ⇒ 与本文件无运行时循环依赖。
 */

import { CONV_TEXTBOOKS } from './learnTextbooks';
import { FREQ_WORD_BOOKS } from './learnWordBooks';

export interface LearnWord {
  /** 全局唯一：{courseId}-{n}（courseId 已含教材前缀 ⇒ 跨教材不撞） */
  id: string;
  /** 单词/短语 */
  term: string;
  /** 读音（日语假名 / 韩语罗马音 / 英语音标） */
  reading?: string;
  /** 中文释义 */
  meaning: string;
  /** 例句（目标语言） */
  example: string;
  /** 例句中文 */
  exampleCn: string;
}

/**
 * 语法题（显式）。
 *
 * ★ 2026-12-02：新增「教材」维度后，语法不再只能是「例句挖词」——
 * 真正的语法点需要人工编写（point / stem / answer / distractors / explain）。
 * 没有这个字段的教材（基础教材）**回退**到 utils/learnDrills.ts 的派生题。
 */
export interface LearnGrammarItem {
  /** 全局唯一：{courseId}-g{n} */
  id: string;
  /** 语法点中文名 */
  point: string;
  /** 语法点英文名 */
  pointEn: string;
  /** 题干（含且仅含一处 ____） */
  stem: string;
  /** 正确答案 */
  answer: string;
  /** 干扰项（3 个） */
  distractors: string[];
  /** 中文讲解 */
  explain: string;
}

/** 写作任务：中文提示 + 目标语参考句 + 应命中的关键词 */
export interface LearnWritingItem {
  /** 全局唯一：{courseId}-wr{n} */
  id: string;
  /** 中文提示（要用户写什么） */
  prompt: string;
  /** 目标语参考句 */
  reference: string;
  /** 应包含的关键词（用于判分加权） */
  keywords: string[];
}

export interface LearnCourse {
  id: string;
  /** 中文课程名（zh 界面） */
  title: string;
  /** 英文界面下的课程名（英文界面必须用它，否则漏中文） */
  titleEn: string;
  /** 中文副标题 */
  theme: string;
  /** 英文界面下的副标题 */
  themeEn: string;
  words: LearnWord[];
  /** 显式语法题（缺省 ⇒ 语法模块用派生题） */
  grammar?: LearnGrammarItem[];
  /** 显式写作任务（缺省 ⇒ 写作模块用派生题） */
  writing?: LearnWritingItem[];
}

export interface LearnLevel {
  id: string;
  /** 中文级别名（zh 界面） */
  name: string;
  /** 英文界面下的级别名 */
  nameEn: string;
  /** 中文级别说明 */
  desc: string;
  /** 英文界面下的级别说明 */
  descEn: string;
  courses: LearnCourse[];
}

/** 学习模块（教材内的能力维度） */
export type LearnModuleId = 'grammar' | 'words' | 'writing' | 'listening' | 'speaking';

/**
 * 教材：同一语种下**可切换的学习材料**。
 *
 * ★ 2026-12-02：引入教材维度。用户诉求是「每个语言可以选择不同教材」，
 * 于是「语种 → 教材 → 级别 → 课」四层结构；课程 id 全局唯一（含教材前缀）
 * ⇒ **进度天然按教材分开**（store.progress 以 courseId 为键）。
 */
export interface LearnTextbook {
  /** 全局唯一：{lang}-{教材} */
  id: string;
  /** 所属语种 */
  langId: LearnLangId;
  /** 中文教材名 */
  name: string;
  /** 英文教材名 */
  nameEn: string;
  /** 中文一句话说明 */
  desc: string;
  /** 英文一句话说明 */
  descEn: string;
  /** 该教材开放的模块（展示顺序 = 数组顺序） */
  modules: LearnModuleId[];
  levels: LearnLevel[];
}

export type LearnLangId = 'en' | 'ja' | 'ko';

/**
 * 单词书：同一语种下**可切换的词表**（背单词的来源）。
 *
 * ★ 2026-12-02 引入单词书维度。用户诉求：「单词，按照单词书来背，可以选择不同单词书」。
 *
 * 与教材的分工（别混）：
 *   · 教材 = 「学什么课」（语法 / 写作 / 听力 / 口语的课 + 课内词卡）
 *   · 单词书 = 「背哪本词」（背单词页的队列来源）
 * 两者**互不决定**：换教材不会换掉背的词表，换单词书也不会换课程路径。
 * 词书 ①「核心基础」/ ②「会话场景」直接复用两本教材里的词（**同一批 LearnWord 对象**
 * ⇒ SRS 的 wordId 一致 ⇒ 在课里掌握过的词，在词书里也认识，不会重复记一遍）。
 */
export interface LearnWordBook {
  /** 全局唯一：{lang}-wb-{name} */
  id: string;
  /** 所属语种 */
  langId: LearnLangId;
  /** 中文书名 */
  name: string;
  /** 英文书名 */
  nameEn: string;
  /** 中文一句话说明 */
  desc: string;
  /** 英文一句话说明 */
  descEn: string;
  /** 词表（数组顺序 = 背诵顺序） */
  words: LearnWord[];
}

/** 界面语言（只取这两个值，避免为了一个枚举去 import store） */
export type LearnUiLang = 'zh' | 'en';

export interface LearnLang {
  id: LearnLangId;
  name: string;
  /** 英文界面下的语种名（中文 name 只用于 zh） */
  nameEn: string;
  accent: string;
  /** 深色卡片上的文字色：accent 按浅底选（5.x:1），深底会掉到 3.x:1 */
  accentDark?: string;
  /** 该语种下的教材（第一本是默认教材） */
  textbooks: LearnTextbook[];
}

/* ---------------- 显示名解析（英文界面用 *En 字段） ---------------- */

/** 级别名：英文界面用 nameEn（缺值时回退中文，不静默变空） */
export function learnLevelName(level: LearnLevel, lang: LearnUiLang): string {
  return lang === 'en' && level.nameEn ? level.nameEn : level.name;
}

/** 级别说明：英文界面用 descEn */
export function learnLevelDesc(level: LearnLevel, lang: LearnUiLang): string {
  return lang === 'en' && level.descEn ? level.descEn : level.desc;
}

/** 课程名：英文界面用 titleEn */
export function learnCourseTitle(course: LearnCourse, lang: LearnUiLang): string {
  return lang === 'en' && course.titleEn ? course.titleEn : course.title;
}

/** 课程副标题：英文界面用 themeEn */
export function learnCourseTheme(course: LearnCourse, lang: LearnUiLang): string {
  return lang === 'en' && course.themeEn ? course.themeEn : course.theme;
}

const w = (
  lang: string,
  level: string,
  course: number,
  n: number,
  term: string,
  meaning: string,
  example: string,
  exampleCn: string,
  reading?: string
): LearnWord => ({
  id: `${lang}-${level}-${course}-${n}`,
  term,
  reading,
  meaning,
  example,
  exampleCn
});

/**
 * 语种 → 教材列表。
 *
 * ★ 2026-12-02 引入教材维度：每个语种下有多本教材（基础入门 / 会话进阶 …），
 * 用户可在学习首页切换；课程 id 全局唯一 ⇒ 进度天然按教材分开（store.progress 以 courseId 为键）。
 */
export const LEARN_LANGS: LearnLang[] = [
  {
    id: 'en',
    name: '英语',
    nameEn: 'English',
    accent: '#2F6DB5', // 文字色 5.4:1（原 #4A90D9 仅 3.15:1，作 levelName/recBadge 文字不达 AA）
    accentDark: '#A8C4FF', // 深底 8.9:1
    textbooks: [
      {
        id: 'en-basic',
        langId: 'en',
        name: '基础入门',
        nameEn: 'Fundamentals',
        desc: '零基础起步，覆盖问候、数字、点餐、问路与职场基础表达',
        descEn: 'Start from scratch: greetings, numbers, dining, directions and basic work phrases',
        modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
        levels: [    
          {
            id: 'en-a1',
            name: '入门 A1',
            nameEn: 'Starter A1',
            desc: '零基础起步，掌握高频问候与基础表达',
            descEn: 'Start from scratch: everyday greetings and basic expressions',
            courses: [
              {
                id: 'en-a1-1',
                title: '问候与自我介绍',
                titleEn: 'Greetings & Introductions',
                theme: '第一次见面就能开口',
                themeEn: 'Speak on your first meeting',
                words: [
                  w('en', 'a1', 1, 1, 'hello', '你好', 'Hello, nice to meet you!', '你好，很高兴认识你！'),
                  w('en', 'a1', 1, 2, 'name', '名字', 'My name is Lily.', '我的名字叫莉莉。'),
                  w('en', 'a1', 1, 3, 'thanks', '谢谢', 'Thanks for your help.', '谢谢你的帮助。'),
                  w('en', 'a1', 1, 4, 'please', '请', 'Please sit down.', '请坐。'),
                  w('en', 'a1', 1, 5, 'sorry', '对不起', 'Sorry, I am late.', '对不起，我迟到了。'),
                  w('en', 'a1', 1, 6, 'goodbye', '再见', 'Goodbye, see you tomorrow!', '再见，明天见！')
                ]
              },
              {
                id: 'en-a1-2',
                title: '数字与时间',
                titleEn: 'Numbers & Time',
                theme: '报时问路都能应付',
                themeEn: 'Tell the time and ask for directions',
                words: [
                  w('en', 'a1', 2, 1, 'one', '一', 'I have one question.', '我有一个问题。'),
                  w('en', 'a1', 2, 2, 'two', '二', 'Two coffees, please.', '请给我两杯咖啡。'),
                  w('en', 'a1', 2, 3, 'time', '时间', 'What time is it?', '现在几点？'),
                  w('en', 'a1', 2, 4, 'today', '今天', 'Today is Monday.', '今天是星期一。'),
                  w('en', 'a1', 2, 5, 'tomorrow', '明天', 'See you tomorrow.', '明天见。'),
                  w('en', 'a1', 2, 6, 'week', '星期/周', 'I will finish it this week.', '我这周会完成它。')
                ]
              }
            ]
          },
          {
            id: 'en-a2',
            name: '进阶 A2',
            nameEn: 'Elementary A2',
            desc: '生活场景对话，吃住行全覆盖',
            descEn: 'Everyday conversations: food, lodging and transport',
            courses: [
              {
                id: 'en-a2-1',
                title: '餐厅点餐',
                titleEn: 'Ordering at a Restaurant',
                theme: '出国吃饭不慌张',
                themeEn: 'Eat out abroad without panicking',
                words: [
                  w('en', 'a2', 1, 1, 'menu', '菜单', 'Can I see the menu?', '我能看看菜单吗？'),
                  w('en', 'a2', 1, 2, 'order', '点单', 'I would like to order now.', '我现在想点餐。'),
                  w('en', 'a2', 1, 3, 'bill', '账单', 'Could we have the bill, please?', '请给我们账单好吗？'),
                  w('en', 'a2', 1, 4, 'delicious', '美味的', 'The soup is delicious.', '这个汤很美味。'),
                  w('en', 'a2', 1, 5, 'water', '水', 'A glass of water, please.', '请给我一杯水。'),
                  w('en', 'a2', 1, 6, 'recommend', '推荐', 'What do you recommend?', '你有什么推荐？')
                ]
              },
              {
                id: 'en-a2-2',
                title: '问路与交通',
                titleEn: 'Directions & Transport',
                theme: '迷路也能顺利到达',
                themeEn: 'Get there even when you are lost',
                words: [
                  w('en', 'a2', 2, 1, 'left', '左', 'Turn left at the corner.', '在拐角左转。'),
                  w('en', 'a2', 2, 2, 'right', '右', 'The bank is on your right.', '银行在你的右边。'),
                  w('en', 'a2', 2, 3, 'station', '车站', 'Where is the nearest station?', '最近的车站在哪？'),
                  w('en', 'a2', 2, 4, 'ticket', '票', 'I need a ticket to London.', '我需要一张去伦敦的票。'),
                  w('en', 'a2', 2, 5, 'bus', '公交', 'The bus comes every ten minutes.', '公交每十分钟一班。'),
                  w('en', 'a2', 2, 6, 'far', '远的', 'Is it far from here?', '离这里远吗？')
                ]
              }
            ]
          },
          {
            id: 'en-b1',
            name: '冲刺 B1',
            nameEn: 'Upper-intermediate B1',
            desc: '职场与深度表达，沟通更自信',
            descEn: 'Workplace and in-depth expression, communicate with confidence',
            courses: [
              {
                id: 'en-b1-1',
                title: '职场沟通',
                titleEn: 'Workplace Communication',
                theme: '会议邮件都用得上',
                themeEn: 'Useful in meetings and emails',
                words: [
                  w('en', 'b1', 1, 1, 'schedule', '安排/日程', 'Let us schedule a meeting.', '我们安排一个会议吧。'),
                  w('en', 'b1', 1, 2, 'deadline', '截止日期', 'The deadline is Friday.', '截止日期是周五。'),
                  w('en', 'b1', 1, 3, 'confirm', '确认', 'Please confirm the plan.', '请确认这个计划。'),
                  w('en', 'b1', 1, 4, 'progress', '进展', 'How is the project going?', '项目进展如何？'),
                  w('en', 'b1', 1, 5, 'feedback', '反馈', 'Thanks for your feedback.', '谢谢你的反馈。'),
                  w('en', 'b1', 1, 6, 'achievement', '成果', 'This is a great achievement.', '这是一个了不起的成果。')
                ]
              },
              {
                id: 'en-b1-2',
                title: '旅行计划',
                titleEn: 'Travel Planning',
                theme: '深度游自由行必备',
                themeEn: 'Essential for independent travel',
                words: [
                  w('en', 'b1', 2, 1, 'reservation', '预订', 'I have a reservation tonight.', '我今晚有一个预订。'),
                  w('en', 'b1', 2, 2, 'itinerary', '行程', 'Our itinerary includes three cities.', '我们的行程包含三个城市。'),
                  w('en', 'b1', 2, 3, 'passport', '护照', 'Keep your passport safe.', '保管好你的护照。'),
                  w('en', 'b1', 2, 4, 'departure', '出发', 'The departure time changed.', '出发时间变了。'),
                  w('en', 'b1', 2, 5, 'exchange', '兑换', 'Where can I exchange money?', '我在哪里可以换钱？'),
                  w('en', 'b1', 2, 6, 'souvenir', '纪念品', 'I bought some souvenirs.', '我买了一些纪念品。')
                ]
              }
            ]
          }
        ]
      }
    ]  },
  {
    id: 'ja',
    name: '日语',
    nameEn: 'Japanese',
    accent: '#C7394A', // 文字色 5.3:1（原 #E8636F 仅 3.4:1）
    accentDark: '#FFB4B8', // 深底 8.2:1
    textbooks: [
      {
        id: 'ja-basic',
        langId: 'ja',
        name: '基础入门',
        nameEn: 'Fundamentals',
        desc: '五十音起步，覆盖寒暄、购物、交通与商务基础表达',
        descEn: 'Start with the 50 sounds: greetings, shopping, transport and basic business phrases',
        modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
        levels: [    
          {
            id: 'ja-a1',
            name: '入门 N5',
            nameEn: 'Starter N5',
            desc: '五十音起步，掌握基础寒暄',
            descEn: 'Start with the 50 sounds and master basic greetings',
            courses: [
              {
                /**
                 * ★ 新增：desc 一直写「五十音起步」，但第一课直接给完整单词，
                 * 零基础用户连假名都读不出 —— 承诺与内容对不上。补一门真实假名课。
                 * id 用 -0 而不是把原两课顺延：已有用户的进度 key 是 ja-a1-1 / -2，不能变。
                 */
                id: 'ja-a1-0',
                title: '五十音入门（あ行）',
                titleEn: 'Kana Basics (a-row)',
                theme: '先认会这 6 个假名，再看后面的课',
                themeEn: 'Learn these 6 kana before the lessons below',
                words: [
                  w('ja', 'a1', 0, 1, 'あ', '假名 あ（a 音）', 'あい（愛）', '爱', 'a'),
                  w('ja', 'a1', 0, 2, 'い', '假名 い（i 音）', 'いえ（家）', '家', 'i'),
                  w('ja', 'a1', 0, 3, 'う', '假名 う（u 音）', 'うみ（海）', '海', 'u'),
                  w('ja', 'a1', 0, 4, 'え', '假名 え（e 音）', 'えき（駅）', '车站', 'e'),
                  w('ja', 'a1', 0, 5, 'お', '假名 お（o 音）', 'おかね（お金）', '钱', 'o'),
                  w('ja', 'a1', 0, 6, 'ん', '假名 ん（n 音，唯一不能开头的假名）', 'ほん（本）', '书', 'n')
                ]
              },
              {
                id: 'ja-a1-1',
                title: '寒暄与问候',
                titleEn: 'Small Talk & Greetings',
                theme: '开口第一句',
                themeEn: 'Your very first sentence',
                words: [
                  w('ja', 'a1', 1, 1, 'こんにちは', '你好（白天）', 'こんにちは、田中さん。', '你好，田中先生。', 'konnichiwa'),
                  w('ja', 'a1', 1, 2, 'ありがとう', '谢谢', 'ありがとうございます。', '非常感谢。', 'arigatou'),
                  w('ja', 'a1', 1, 3, 'すみません', '对不起/劳驾', 'すみません、駅はどこですか。', '请问，车站在哪里？', 'sumimasen'),
                  w('ja', 'a1', 1, 4, 'おはよう', '早上好', 'おはようございます。', '早上好。（礼貌体）', 'ohayou'),
                  w('ja', 'a1', 1, 5, 'さようなら', '再见', 'さようなら、また明日。', '再见，明天见。', 'sayounara'),
                  w('ja', 'a1', 1, 6, 'はじめまして', '初次见面', 'はじめまして、李です。', '初次见面，我姓李。', 'hajimemashite')
                ]
              },
              {
                id: 'ja-a1-2',
                title: '数字与购物',
                titleEn: 'Numbers & Shopping',
                theme: '买东西会用数字',
                themeEn: 'Use numbers while shopping',
                words: [
                  w('ja', 'a1', 2, 1, 'いち', '一', 'いち、に、さん。', '一、二、三。', 'ichi'),
                  w('ja', 'a1', 2, 2, 'これ', '这个', 'これをください。', '请给我这个。', 'kore'),
                  w('ja', 'a1', 2, 3, 'いくら', '多少钱', 'これはいくらですか。', '这个多少钱？', 'ikura'),
                  w('ja', 'a1', 2, 4, 'お金', '钱', 'お金が足りません。', '钱不够了。', 'okane'),
                  w('ja', 'a1', 2, 5, '高い', '贵的', 'これは少し高いです。', '这个有点贵。', 'takai'),
                  w('ja', 'a1', 2, 6, '安い', '便宜的', 'この店は安いです。', '这家店很便宜。', 'yasui')
                ]
              }
            ]
          },
          {
            id: 'ja-a2',
            name: '进阶 N4',
            nameEn: 'Elementary N4',
            desc: '生活场景日语，便利店到车站',
            descEn: 'Everyday Japanese, from the convenience store to the station',
            courses: [
              {
                id: 'ja-a2-1',
                title: '便利店日语',
                titleEn: 'Convenience Store Japanese',
                theme: '店员说的都能听懂',
                themeEn: 'Understand what the staff says',
                words: [
                  w('ja', 'a2', 1, 1, '袋', '袋子', '袋はいりますか。', '需要袋子吗？（店员常用语）', 'fukuro'),
                  w('ja', 'a2', 1, 2, '温める', '加热', 'これを温めてください。', '请帮我加热这个。', 'atatameru'),
                  w('ja', 'a2', 1, 3, '箸', '筷子', '箸を二本ください。', '请给我两双筷子。', 'hashi'),
                  w('ja', 'a2', 1, 4, 'レジ', '收银台', 'レジはあちらです。', '收银台在那边。', 'reji'),
                  w('ja', 'a2', 1, 5, '領収書', '收据', '領収書をお願いします。', '麻烦给我收据。', 'ryoushuusho'),
                  w('ja', 'a2', 1, 6, 'ポイント', '积分', 'ポイントカードはありますか。', '有积分卡吗？', 'pointo')
                ]
              },
              {
                id: 'ja-a2-2',
                title: '乘车出行',
                titleEn: 'Getting Around by Train',
                theme: '电车新干线不迷路',
                themeEn: 'Never get lost on trains and shinkansen',
                words: [
                  w('ja', 'a2', 2, 1, '電車', '电车', '次の電車は十時です。', '下一班电车是十点。', 'densha'),
                  w('ja', 'a2', 2, 2, '切符', '车票', '切符を買いました。', '我买了车票。', 'kippu'),
                  w('ja', 'a2', 2, 3, '乗り換え', '换乘', '次は乗り換えです。', '下一站要换乘。', 'norikae'),
                  w('ja', 'a2', 2, 4, '出口', '出口', '出口はどこですか。', '出口在哪里？', 'deguchi'),
                  w('ja', 'a2', 2, 5, '遅刻', '迟到', '電車が遅れて遅刻しました。', '电车晚点所以迟到了。', 'chikoku'),
                  w('ja', 'a2', 2, 6, '地図', '地图', '地図を見せてください。', '请给我看地图。', 'chizu')
                ]
              }
            ]
          },
          {
            id: 'ja-b1',
            name: '冲刺 N3',
            nameEn: 'Upper-intermediate N3',
            desc: '商务与深度表达，进阶自由对话',
            descEn: 'Business and in-depth expression, hold free conversation',
            courses: [
              {
                id: 'ja-b1-1',
                title: '商务寒暄',
                titleEn: 'Business Small Talk',
                theme: '职场第一印象',
                themeEn: 'Make a good first impression at work',
                words: [
                  w('ja', 'b1', 1, 1, 'お世話になる', '承蒙关照', 'いつもお世話になっております。', '一直以来承蒙关照。', 'osewa'),
                  w('ja', 'b1', 1, 2, 'よろしく', '请多关照', '今後ともよろしくお願いします。', '今后也请多多关照。', 'yoroshiku'),
                  w('ja', 'b1', 1, 3, '打ち合わせ', '碰头会', '明日打ち合わせがあります。', '明天有一个碰头会。', 'uchiawase'),
                  w('ja', 'b1', 1, 4, '提出', '提交', '資料を提出しました。', '资料已提交。', 'teishutsu'),
                  w('ja', 'b1', 1, 5, '確認', '确认', 'ご確認をお願いします。', '麻烦您确认。', 'kakunin'),
                  w('ja', 'b1', 1, 6, '検討', '研究/斟酌', '検討してみます。', '我们研究一下。', 'kentou')
                ]
              },
              {
                id: 'ja-b1-2',
                title: '旅行安排',
                titleEn: 'Travel Arrangements',
                theme: '自由行深度表达',
                themeEn: 'Express yourself on an independent trip',
                words: [
                  w('ja', 'b1', 2, 1, '予約', '预约', 'ホテルを予約しました。', '我预订了酒店。', 'yoyaku'),
                  w('ja', 'b1', 2, 2, '日程', '日程', '日程を立てましょう。', '我们来定日程吧。', 'nittei'),
                  w('ja', 'b1', 2, 3, '観光', '观光', '京都で観光しました。', '在京都观光了。', 'kankou'),
                  w('ja', 'b1', 2, 4, 'お土産', '伴手礼', 'お土産を買いました。', '买了伴手礼。', 'omiyage'),
                  w('ja', 'b1', 2, 5, '流水/温泉', '温泉', '温泉に入りました。', '泡了温泉。', 'onsen'),
                  w('ja', 'b1', 2, 6, '案内', '向导/指引', '道を案内してください。', '请给我带路。', 'annai')
                ]
              }
            ]
          }
        ]
      }
    ]  },
  {
    id: 'ko',
    name: '韩语',
    nameEn: 'Korean',
    accent: '#5B4FC4', // 文字色 5.7:1（原 #7C6FE0 仅 4.2:1）
    accentDark: '#C9C0FF', // 深底 8.4:1
    textbooks: [
      {
        id: 'ko-basic',
        langId: 'ko',
        name: '基础入门',
        nameEn: 'Fundamentals',
        desc: '韩语字母起步，覆盖问候、购物、餐厅、出行与职场基础表达',
        descEn: 'Start with the alphabet: greetings, shopping, dining, travel and basic work phrases',
        modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
        levels: [    
          {
            id: 'ko-a1',
            name: '入门 1 级',
            nameEn: 'Starter Level 1',
            desc: '韩语字母起步，掌握基础问候',
            descEn: 'Start with the Korean alphabet and master basic greetings',
            courses: [
              {
                id: 'ko-a1-1',
                title: '问候与介绍',
                titleEn: 'Greetings & Introductions',
                theme: '开口第一句',
                themeEn: 'Your very first sentence',
                words: [
                  w('ko', 'a1', 1, 1, '안녕하세요', '你好', '안녕하세요, 김선생님.', '你好，金老师。', 'annyeonghaseyo'),
                  w('ko', 'a1', 1, 2, '감사합니다', '谢谢', '감사합니다.', '谢谢您。', 'gamsahamnida'),
                  w('ko', 'a1', 1, 3, '죄송합니다', '对不起', '늦어서 죄송합니다.', '来晚了很抱歉。', 'joesonghamnida'),
                  w('ko', 'a1', 1, 4, '이름', '名字', '이름이 뭐예요?', '你叫什么名字？', 'ireum'),
                  w('ko', 'a1', 1, 5, '만나서 반갑습니다', '很高兴见到你', '만나서 반갑습니다.', '很高兴见到你。', 'mannaseo'),
                  w('ko', 'a1', 1, 6, '안녕히 가세요', '再见（对走的人）', '안녕히 가세요.', '慢走，再见。', 'annyeonghi')
                ]
              },
              {
                id: 'ko-a1-2',
                title: '数字与购物',
                titleEn: 'Numbers & Shopping',
                theme: '砍价付钱都方便',
                themeEn: 'Haggle and pay with ease',
                words: [
                  w('ko', 'a1', 2, 1, '하나', '一', '하나, 둘, 셋.', '一、二、三。', 'hana'),
                  w('ko', 'a1', 2, 2, '이거', '这个', '이거 주세요.', '请给我这个。', 'igeo'),
                  w('ko', 'a1', 2, 3, '얼마', '多少钱', '이거 얼마예요?', '这个多少钱？', 'eolma'),
                  w('ko', 'a1', 2, 4, '돈', '钱', '돈이 없어요.', '没有钱了。', 'don'),
                  w('ko', 'a1', 2, 5, '비싸요', '贵', '너무 비싸요.', '太贵了。', 'bissayo'),
                  w('ko', 'a1', 2, 6, '싸요', '便宜', '여기가 싸요.', '这里便宜。', 'ssayo')
                ]
              }
            ]
          },
          {
            id: 'ko-a2',
            name: '进阶 2 级',
            nameEn: 'Elementary Level 2',
            desc: '生活场景韩语，吃饭出行都会说',
            descEn: 'Everyday Korean for dining and getting around',
            courses: [
              {
                id: 'ko-a2-1',
                title: '餐厅点餐',
                titleEn: 'Ordering at a Restaurant',
                theme: '吃遍韩国不踩坑',
                themeEn: 'Order confidently across Korea',
                words: [
                  w('ko', 'a2', 1, 1, '메뉴', '菜单', '메뉴 좀 주세요.', '请给我菜单。', 'menyu'),
                  w('ko', 'a2', 1, 2, '주문', '点单', '주문할게요.', '我要点餐。', 'jumun'),
                  w('ko', 'a2', 1, 3, '맵다', '辣', '이 요리는 매워요?', '这道菜辣吗？', 'maepda'),
                  w('ko', 'a2', 1, 4, '물', '水', '물 좀 주세요.', '请给我水。', 'mul'),
                  w('ko', 'a2', 1, 5, '계산', '结账', '계산할게요.', '我要结账。', 'gyesan'),
                  w('ko', 'a2', 1, 6, '맛있다', '好吃', '정말 맛있어요!', '真好吃！', 'masitda')
                ]
              },
              {
                id: 'ko-a2-2',
                title: '交通出行',
                titleEn: 'Getting Around',
                theme: '地铁公交随便坐',
                themeEn: 'Ride the subway and buses with ease',
                words: [
                  w('ko', 'a2', 2, 1, '지하철', '地铁', '지하철로 가요.', '坐地铁去。', 'jihacheol'),
                  w('ko', 'a2', 2, 2, '표', '票', '표를 샀어요.', '我买好票了。', 'pyo'),
                  w('ko', 'a2', 2, 3, '환승', '换乘', '여기서 환승해요.', '在这里换乘。', 'hwanseung'),
                  w('ko', 'a2', 2, 4, '출구', '出口', '3번 출구로 나가요.', '从 3 号口出去。', 'chulgu'),
                  w('ko', 'a2', 2, 5, '길', '路', '길을 잃었어요.', '我迷路了。', 'gil'),
                  w('ko', 'a2', 2, 6, '얼마나', '多久/多少', '공항까지 얼마나 걸려요?', '到机场要多久？', 'eolmana')
                ]
              }
            ]
          },
          {
            id: 'ko-b1',
            name: '冲刺 3 级',
            nameEn: 'Upper-intermediate Level 3',
            desc: '职场与旅行深度表达',
            descEn: 'In-depth expression for work and travel',
            courses: [
              {
                id: 'ko-b1-1',
                title: '职场韩语',
                titleEn: 'Workplace Korean',
                theme: '韩国职场混得开',
                themeEn: 'Get by at a Korean workplace',
                words: [
                  w('ko', 'b1', 1, 1, '회의', '会议', '오후에 회의가 있어요.', '下午有个会议。', 'hoeui'),
                  w('ko', 'b1', 1, 2, '보고서', '报告', '보고서를 제출했어요.', '报告已提交。', 'bogoseo'),
                  w('ko', 'b1', 1, 3, '확인', '确认', '다시 확인할게요.', '我再确认一下。', 'hwagin'),
                  w('ko', 'b1', 1, 4, '마감', '截止', '마감일은 금요일이에요.', '截止日是周五。', 'magam'),
                  w('ko', 'b1', 1, 5, '협조', '配合', '협조해 주셔서 감사합니다.', '感谢您的配合。', 'hyeopjo'),
                  w('ko', 'b1', 1, 6, '성과', '成果', '좋은 성과를 냈어요.', '取得了好成果。', 'seonggwa')
                ]
              },
              {
                id: 'ko-b1-2',
                title: '旅行计划',
                titleEn: 'Travel Planning',
                theme: '自由行深度表达',
                themeEn: 'Express yourself on an independent trip',
                words: [
                  w('ko', 'b1', 2, 1, '예약', '预订', '호텔을 예약했어요.', '我预订了酒店。', 'yeyak'),
                  w('ko', 'b1', 2, 2, '일정', '日程', '일정을 짜세요.', '来排一下日程吧。', 'iljeong'),
                  w('ko', 'b1', 2, 3, '관광', '观光', '경복궁에서 관광했어요.', '在景福宫观光了。', 'gwangwang'),
                  w('ko', 'b1', 2, 4, '기념품', '纪念品', '기념품을 샀어요.', '买了纪念品。', 'ginyeompum'),
                  w('ko', 'b1', 2, 5, '환전', '换钱', '어디서 환전해요?', '在哪里换钱？', 'hwanjeon'),
                  w('ko', 'b1', 2, 6, '안내', '指引', '길을 안내해 주세요.', '请给我指路。', 'annae')
                ]
              }
            ]
          }
        ]
      }
    ]  }
];

/**
 * 把「会话进阶」教材并入各语种（★ 2026-12-02）。
 *
 * 为什么在这里合而不是在页面里拼：教材是**数据层**的概念
 * （getTextbooks / findCourse / 进度统计都要看到全部教材），
 * 放在页面里拼就会漏掉某条路径 ⇒ 用户选了一本教材，进度却算在别的教材上。
 *
 * 基础教材在 LEARN_LANGS 里内联（它含 108 词的内联字面量），
 * 会话进阶教材在 data/learnTextbooks.ts（内容独立、体积大）。
 */
for (const lang of LEARN_LANGS) {
  lang.textbooks.push(...CONV_TEXTBOOKS.filter((b) => b.langId === lang.id));
}

/**
 * 语种 → 单词书列表（★ 2026-12-02 单词书维度）。
 *
 * 每语种 3 本：
 *   ① 核心基础 —— 基础入门教材的全部词（零基础必背）
 *   ② 会话场景 —— 会话进阶教材的全部词（真实对话里用得上的）
 *   ③ 高频常用 —— 跨场景的通用高频词（data/learnWordBooks.ts 里新写的）
 *
 * ⚠️ ①② 复用教材里的**同一批 LearnWord 对象**（不是复制）⇒ SRS 的 wordId 一致
 * ⇒ 在课程里掌握过的词，在词书里也算认识 ⇒ 不会把同一个词记两遍。
 */
export const LEARN_WORD_BOOKS: Record<LearnLangId, LearnWordBook[]> = (() => {
  const out = {} as Record<LearnLangId, LearnWordBook[]>;
  const flatten = (book?: LearnTextbook): LearnWord[] =>
    book ? book.levels.flatMap((lv) => lv.courses.flatMap((c) => c.words)) : [];
  for (const lang of LEARN_LANGS) {
    const books: LearnWordBook[] = [];
    const base = lang.textbooks.find((b) => b.id === `${lang.id}-basic`);
    const conv = lang.textbooks.find((b) => b.id === `${lang.id}-conv`);
    books.push({
      id: `${lang.id}-wb-core`,
      langId: lang.id,
      name: '核心基础',
      nameEn: 'Core Words',
      desc: '零基础必背的日常核心词：问候、数字、点餐、问路、职场基础表达。',
      descEn: 'The everyday core words every beginner needs: greetings, numbers, dining, directions and basic work phrases.',
      words: flatten(base)
    });
    books.push({
      id: `${lang.id}-wb-conv`,
      langId: lang.id,
      name: '会话场景',
      nameEn: 'Conversation Words',
      desc: '真实对话里会用到的词：点单、问路、职场沟通。',
      descEn: 'The words you actually use when speaking: ordering, directions and workplace conversations.',
      words: flatten(conv)
    });
    const freq = FREQ_WORD_BOOKS.find((b) => b.langId === lang.id);
    if (freq) {
      books.push({
        id: freq.id,
        langId: lang.id,
        name: freq.name,
        nameEn: freq.nameEn,
        desc: freq.desc,
        descEn: freq.descEn,
        words: freq.words
      });
    }
    out[lang.id] = books;
  }
  return out;
})();

/** 按课程 id 找课（跨教材查找：courseId 全局唯一） */
export function findCourse(
  courseId: string
): { lang: LearnLang; textbook: LearnTextbook; level: LearnLevel; course: LearnCourse } | null {
  for (const lang of LEARN_LANGS) {
    for (const textbook of lang.textbooks) {
      for (const level of textbook.levels) {
        const course = level.courses.find((c) => c.id === courseId);
        if (course) return { lang, textbook, level, course };
      }
    }
  }
  return null;
}

/** 取某语种的教材列表（第一本为默认教材） */
export function getTextbooks(langId: LearnLangId): LearnTextbook[] {
  const lang = LEARN_LANGS.find((l) => l.id === langId);
  return lang ? lang.textbooks : [];
}

/** 按 id 取教材（跨语种） */
export function findTextbook(textbookId: string): LearnTextbook | null {
  for (const lang of LEARN_LANGS) {
    const book = lang.textbooks.find((b) => b.id === textbookId);
    if (book) return book;
  }
  return null;
}

/** 某门课属于哪本教材（进度按教材分开统计的落点） */
export function textbookIdOfCourse(courseId: string): string | null {
  for (const lang of LEARN_LANGS) {
    for (const book of lang.textbooks) {
      for (const level of book.levels) {
        if (level.courses.some((c) => c.id === courseId)) return book.id;
      }
    }
  }
  return null;
}
