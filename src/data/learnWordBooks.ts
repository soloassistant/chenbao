/**
 * 「高频常用」单词书内容（2026-12-02）。
 *
 * 为什么单独一个文件：learn.ts 汇总「教材」，learnTextbooks.ts 放第二本教材，
 * 这里放**与教材解耦的词表**（单词书维度）。
 *
 * ⚠️ 单词书与教材的关系（重要，别改错）：
 *   · 教材 = 「学什么课」（语法/写作/听力/口语的课 + 课内词卡）
 *   · 单词书 = 「背哪本词」 （背单词页的队列来源）
 *   两者**互不决定**：换教材不会换背的词表，换单词书不会换课程路径。
 *   词书 ①「核心基础」/ ②「会话场景」直接复用两本教材里的词（同一批 LearnWord 对象
 *   ⇒ SRS 状态 id 一致 ⇒ 在课里掌握过的词，在词书里也认识，不会重复计一遍）；
 *   词书 ③「高频常用」是这里新增的词。
 *
 * ⚠️ 本文件只 import **type**（`import type` ⇒ 编译期擦除 ⇒ 与 learn.ts 无运行时循环依赖）。
 */

import type { LearnLangId, LearnWord } from './learn';

export interface LearnWordBookSeed {
  /** 全局唯一：{lang}-wb-freq */
  id: string;
  langId: LearnLangId;
  name: string;
  nameEn: string;
  desc: string;
  descEn: string;
  words: LearnWord[];
}

/** 词条构造：id 全局唯一（{bookId}-{n}） */
function wb(
  langId: LearnLangId,
  n: number,
  term: string,
  reading: string,
  meaning: string,
  example: string,
  exampleCn: string
): LearnWord {
  return {
    id: `${langId}-wb-freq-${n}`,
    term,
    reading,
    meaning,
    example,
    exampleCn
  };
}

/**
 * 「高频常用」词书：跨场景都高频的抽象词（写作用得上、听力里也常见）。
 * 刻意**不与**两本教材的词重复（避免同一本词书里出现两个一样的词）。
 */
export const FREQ_WORD_BOOKS: LearnWordBookSeed[] = [
  {
    id: 'en-wb-freq',
    langId: 'en',
    name: '高频常用',
    nameEn: 'High-Frequency Words',
    desc: '写作用得上的通用高频词：解释、决定、计划、同意……每个都有例句。',
    descEn: 'General high-frequency words you actually need in writing and speaking, each with an example.',
    words: [
      wb('en', 1, 'important', 'ɪmˈpɔːrtnt', '重要的', 'This is an important step in the whole process.', '这是整个流程中重要的一步。'),
      wb('en', 2, 'different', 'ˈdɪfrənt', '不同的', 'Our plans are different this time.', '这次我们的计划不一样。'),
      wb('en', 3, 'problem', 'ˈprɑːbləm', '问题', 'We found a small problem in the report.', '我们在报告里发现了一个小问题。'),
      wb('en', 4, 'example', 'ɪɡˈzæmpl', '例子', 'Let me give you an example.', '我给你举个例子。'),
      wb('en', 5, 'reason', 'ˈriːzn', '理由', 'Please tell me the reason.', '请告诉我理由。'),
      wb('en', 6, 'people', 'ˈpiːpl', '人们', 'Many people work from home now.', '现在很多人居家办公。'),
      wb('en', 7, 'world', 'wɜːrld', '世界', 'People around the world use this tool.', '世界各地的人都在用这个工具。'),
      wb('en', 8, 'need', 'niːd', '需要', 'I need a little more time.', '我需要多一点时间。'),
      wb('en', 9, 'help', 'help', '帮助', 'Could you help me carry this box?', '你能帮我搬一下这个箱子吗？'),
      wb('en', 10, 'understand', 'ˌʌndərˈstænd', '理解', 'I did not understand the last question.', '我没能理解最后那个问题。'),
      wb('en', 11, 'decide', 'dɪˈsaɪd', '决定', 'Let us decide before we leave.', '我们走之前先决定吧。'),
      wb('en', 12, 'happen', 'ˈhæpən', '发生', 'What happened after the meeting?', '会议之后发生了什么？'),
      wb('en', 13, 'start', 'stɑːrt', '开始', 'We start the class at nine.', '我们九点开始上课。'),
      wb('en', 14, 'improve', 'ɪmˈpruːv', '改善', 'I want to improve my writing.', '我想提高我的写作。'),
      wb('en', 15, 'remember', 'rɪˈmembər', '记得', 'Remember to check the time.', '记得看一下时间。'),
      wb('en', 16, 'explain', 'ɪkˈspleɪn', '解释', 'Could you explain it again?', '你能再解释一遍吗？'),
      wb('en', 17, 'choose', 'tʃuːz', '选择', 'You can choose any topic you like.', '你可以选任何你喜欢的话题。'),
      wb('en', 18, 'prepare', 'prɪˈper', '准备', 'We need to prepare for the talk.', '我们需要为这次发言做准备。'),
      wb('en', 19, 'agree', 'əˈɡriː', '同意', 'I completely agree with you.', '我完全同意你的看法。'),
      wb('en', 20, 'support', 'səˈpɔːrt', '支持', 'Thanks for supporting my idea.', '谢谢你支持我的想法。'),
      wb('en', 21, 'possible', 'ˈpɑːsəbl', '可能的', 'Is it possible to move the meeting?', '会议有可能改期吗？'),
      wb('en', 22, 'change', 'tʃeɪndʒ', '改变', 'The plan needs to change.', '这个计划需要改。'),
      wb('en', 23, 'question', 'ˈkwestʃən', '提问', 'I have one question about the price.', '关于价格我有一个问题。'),
      wb('en', 24, 'answer', 'ˈænsər', '回答', 'Your answer was really clear.', '你的回答非常清楚。')
    ]
  },
  {
    id: 'ja-wb-freq',
    langId: 'ja',
    name: '高频常用',
    nameEn: 'High-Frequency Words',
    desc: '写作用得上的通用高频词：説明・決める・準備・同意……每个都有例句。',
    descEn: 'General high-frequency words you actually need in writing and speaking, each with an example.',
    words: [
      wb('ja', 1, '重要', 'じゅうよう', '重要的', 'これは全体で重要な段階です。', '这是整个流程中重要的一步。'),
      wb('ja', 2, '違う', 'ちがう', '不同的', '今度の計画は前と違います。', '这次的计划和之前不一样。'),
      wb('ja', 3, '問題', 'もんだい', '问题', '資料に問題が一つありました。', '资料里发现了一个问题。'),
      wb('ja', 4, '例', 'れい', '例子', 'たとえばを一つあげます。', '我举一个例子。'),
      wb('ja', 5, '理由', 'りゆう', '理由', '理由を教えてください。', '请告诉我理由。'),
      wb('ja', 6, '人々', 'ひとびと', '人们', '世界の人々がこのツールを使っています。', '世界的人们都在用这个工具。'),
      wb('ja', 7, '世界', 'せかい', '世界', '世界の天気は国ごとに違います。', '世界各地的天气都不一样。'),
      wb('ja', 8, '必要', 'ひつよう', '需要', 'もう少し時間が必要です。', '我需要多一点时间。'),
      wb('ja', 9, '助ける', 'たすける', '帮助', 'この箱を持つのを助けてもらえますか。', '能帮我搬一下这个箱子吗？'),
      wb('ja', 10, '分かる', 'わかる', '明白；理解', '最後の質問が分かりませんでした。', '我没听懂最后那个问题。'),
      wb('ja', 11, '決める', 'きめる', '决定', '出る前に決めましょう。', '我们走之前先决定吧。'),
      wb('ja', 12, '起こる', 'おこる', '发生', '会議のあと何が起こりましたか。', '会议之后发生了什么？'),
      wb('ja', 13, '始める', 'はじめる', '开始', '授業は九時に始まります。', '课九点开始。'),
      wb('ja', 14, '改善', 'かいぜん', '改善', '文章を改善したいです。', '我想提高写作。'),
      wb('ja', 15, '覚える', 'おぼえる', '记住', '時間を確認することを忘れずに。', '别忘了确认时间。'),
      wb('ja', 16, '説明', 'せつめい', '说明', 'もう一度説明してください。', '请再说明一次。'),
      wb('ja', 17, '選ぶ', 'えらぶ', '选择', '好きな話題を選んでください。', '请选一个你喜欢的话题。'),
      wb('ja', 18, '準備', 'じゅんび', '准备', '発言の準備が必要です。', '我们需要为发言做准备。'),
      wb('ja', 19, '同意', 'どうい', '同意', 'その考えに賛成です。', '我同意那个想法。'),
      wb('ja', 20, '支える', 'ささえる', '支持', '私の考えを支えてくれてありがとう。', '谢谢你支持我的想法。'),
      wb('ja', 21, '可能', 'かのう', '可能', '会議を移動できますか。', '会议有可能改期吗？'),
      wb('ja', 22, '進む', 'すすむ', '进展；前进', '仕事は順調に進んでいます。', '工作进展顺利。'),
      wb('ja', 23, '質問', 'しつもん', '提问', '価格について一つ質問があります。', '关于价格我有一个问题。'),
      wb('ja', 24, '答え', 'こたえ', '回答', '答えがとても分かりやすかったです。', '你的回答非常清楚。')
    ]
  },
  {
    id: 'ko-wb-freq',
    langId: 'ko',
    name: '高频常用',
    nameEn: 'High-Frequency Words',
    desc: '写作用得上的通用高频词：설명하다·결정하다·준비하다·동의하다……每个都有例句。',
    descEn: 'General high-frequency words you actually need in writing and speaking, each with an example.',
    words: [
      wb('ko', 1, '중요하다', 'jungsihada', '重要', '이 단계가 전체에서 중요합니다.', '这一步在整体中很重要。'),
      wb('ko', 2, '다르다', 'dareuda', '不同', '이번 계획은 예전과 다릅니다.', '这次计划和之前不一样。'),
      wb('ko', 3, '문제', 'munje', '问题', '보고서에서 작은 문제를 찾았습니다.', '我们在报告里发现了一个小问题。'),
      wb('ko', 4, '예', 'ye', '例子', '예를 하나 들겠습니다.', '我举一个例子。'),
      wb('ko', 5, '이유', 'iyu', '理由', '이유를 알려 주세요.', '请告诉我理由。'),
      wb('ko', 6, '사람들', 'saramdeul', '人们', '전 세계 사람들이 이 도구를 씁니다.', '全世界的人都在用这个工具。'),
      wb('ko', 7, '세계', 'segye', '世界', '세계의 날씨는 서로 다릅니다.', '世界各地的天气都不一样。'),
      wb('ko', 8, '필요하다', 'piryohada', '需要', '조금 더 시간이 필요합니다.', '我需要多一点时间。'),
      wb('ko', 9, '돕다', 'doda', '帮助', '이 상자를 도와 주실 수 있어요?', '能帮我搬一下这个箱子吗？'),
      wb('ko', 10, '이해하다', 'ihaehada', '理解', '마지막 질문을 이해하지 못했습니다.', '我没理解最后那个问题。'),
      wb('ko', 11, '결정하다', 'gyeoljeonghada', '决定', '나가기 전에 결정합시다.', '我们走之前先决定吧。'),
      wb('ko', 12, '생기다', 'saenggida', '发生', '회의 후에 무슨 일이 생겼나요?', '会议之后发生了什么？'),
      wb('ko', 13, '시작하다', 'sijakhada', '开始', '수업은 아홉 시에 시작합니다.', '课九点开始。'),
      wb('ko', 14, '개선하다', 'gaejeonhada', '改善', '제 글쓰기를 개선하고 싶습니다.', '我想提高我的写作。'),
      wb('ko', 15, '기억하다', 'gieokhada', '记住', '시간을 확인하는 것을 잊지 마세요.', '别忘了确认时间。'),
      wb('ko', 16, '설명하다', 'seolmyeonghada', '说明', '한 번만 더 설명해 주시겠어요?', '能再说明一次吗？'),
      wb('ko', 17, '고르다', 'goreuda', '选择', '마음에 드는 주제를 고르세요.', '请选一个你喜欢的话题。'),
      wb('ko', 18, '준비하다', 'junbihada', '准备', '발표 준비를 해야 합니다.', '我们需要为发言做准备。'),
      wb('ko', 19, '동의하다', 'dongsihada', '同意', '저 완전히 동의합니다.', '我完全同意。'),
      wb('ko', 20, '지지하다', 'jijihada', '支持', '제 아이디어를 지지해 줘서 고마워요.', '谢谢你支持我的想法。'),
      wb('ko', 21, '가능하다', 'gajeunghada', '可能', '회의를 미룰 수 있을까요?', '会议有可能改期吗？'),
      wb('ko', 22, '나아지다', 'naajida', '变好；进步', '일은 순조롭게 나아지고 있습니다.', '工作进展顺利。'),
      wb('ko', 23, '질문하다', 'jmuninhada', '提问', '가격에 대해 질문이 하나 있습니다.', '关于价格我有一个问题。'),
      wb('ko', 24, '답하다', 'daphada', '回答', '답변이 정말 이해하기 쉬웠습니다.', '你的回答非常容易理解。')
    ]
  }
];
