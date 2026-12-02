/**
 * 「会话进阶」教材内容（2026-12-02）。
 *
 * 为什么单独一个文件而不并进 learn.ts：learn.ts 是**基础教材**（每语种原有 3 级 6 课 36 词），
 * 这里是每语种**第二本教材**（会话进阶：各 2 级 4 课 24 词 / 8 语法题 / 8 写作题）。
 * 两者结构完全一致（LearnTextbook），由 data/learn.ts 的 LEARN_LANGS 汇总。
 *
 * 字段说明：
 *   · grammar —— **显式**语法题（真正的语法点，不是从例句挖词的填空）；
 *     基础教材没有这个字段 ⇒ 语法模块回退到「例句挖词」的派生题（见 utils/learnDrills.ts）。
 *   · writing —— 显式写作任务：中文提示 + 目标语参考句 + 关键词；
 *     基础教材没有 ⇒ 写作模块回退到「把中文例句翻成目标语」的派生题。
 *
 * ⚠️ 本文件只 import **type**（`import type` ⇒ 编译期擦除 ⇒ 与 learn.ts 无运行时循环依赖）。
 * 运行时的教材汇总是 learn.ts 里的 `lang.textbooks.push(...)` 那一行。
 */

import type { LearnTextbook } from './learn';

export const CONV_TEXTBOOKS: LearnTextbook[] = [
  {
    id: 'en-conv',
    langId: 'en',
    name: '会话进阶',
    nameEn: 'Conversation Express',
    desc: '从点单问路到职场表达，用真实对话场景把英语口语一步步练出来。',
    descEn: 'Progress from ordering food to expressing professional opinions through real-life speaking scenarios.',
    modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
    levels: [
      {
        id: 'en-conv-l1',
        name: '开口篇',
        nameEn: 'Start Talking',
        desc: '点单、问路、寒暄等最常见的日常场景，敢开口说第一句。',
        descEn: 'Everyday scenes like ordering, asking directions and small talk to get you speaking from the first sentence.',
        courses: [
          {
            id: 'en-conv-l1-1',
            title: '在餐厅点单',
            titleEn: 'Ordering at a Restaurant',
            theme: '看懂菜单、点餐加菜、结账要发票，把一顿饭吃顺。',
            themeEn: 'Read the menu, order and add dishes, then pay and ask for a receipt.',
            words: [
            { id: 'en-conv-l1-1-1', term: 'order', meaning: '点餐；订购', example: 'I\'d like to order the beef noodles and a side of edamame.', exampleCn: '我想点一份牛肉面，还有一份毛豆。' },
            { id: 'en-conv-l1-1-2', term: 'menu', meaning: '菜单', example: 'Could we see the menu, please? We need a few more minutes to decide.', exampleCn: '能给我们看一下菜单吗？我们还需要几分钟来选。' },
            { id: 'en-conv-l1-1-3', term: 'recommend', meaning: '推荐', example: 'What would you recommend for someone who doesn\'t eat spicy food?', exampleCn: '如果有人不能吃辣，你会推荐什么？' },
            { id: 'en-conv-l1-1-4', term: 'spicy', meaning: '辣的', example: 'Is this hot pot very spicy? I\'m not good with chili.', exampleCn: '这个火锅很辣吗？我不太能吃辣椒。' },
            { id: 'en-conv-l1-1-5', term: 'dessert', meaning: '甜点', example: 'We\'ll share one dessert after the meal — the mango pudding looks great.', exampleCn: '饭后我们点一份甜点分着吃——芒果布丁看起来不错。' },
            { id: 'en-conv-l1-1-6', term: 'bill', meaning: '账单', example: 'Excuse me, could we have the bill, please? I\'d like to pay by card.', exampleCn: '打扰一下，能给我们账单吗？我想刷卡付款。' }
            ],
            grammar: [
              {
                id: 'en-conv-l1-1-g1',
                point: '不定冠词 a / an',
                pointEn: 'Indefinite Articles a / an',
                stem: 'I\'d like ____ apple juice, please.',
                answer: 'an',
                distractors: ['a', 'the', 'some'],
                explain: 'apple juice 是可数名词单数，前面要加不定冠词；apple 以元音音素开头，所以用 an。想强调特定的那杯时才用 the，想表示“一些”时才用 some。'
              },
              {
                id: 'en-conv-l1-1-g2',
                point: '礼貌请求 would like',
                pointEn: 'Polite Requests with would like',
                stem: '____ you tell me the price of the set menu?',
                answer: 'Would',
                distractors: ['Could', 'Must', 'Do'],
                explain: 'Would you…? 是最常用、最礼貌的英语请求句式，Would 在此是过去式情态动词，没有单复数变化，比 Do you… 客气得多。'
              }
            ],
            writing: [
              {
                id: 'en-conv-l1-1-wr1',
                prompt: '写一句英文，向服务员说明你想点一道主菜，并且你不能吃太辣的东西。',
                reference: 'Could I order the grilled fish, please? I\'m not sure how spicy it is.',
                keywords: ['order', 'spicy']
              },
              {
                id: 'en-conv-l1-1-wr2',
                prompt: '写一句英文，礼貌地要账单并说明你想刷卡付款。',
                reference: 'Excuse me, could we have the bill? I\'d like to pay by card.',
                keywords: ['bill', 'pay']
              }
            ]
          },
          {
            id: 'en-conv-l1-2',
            title: '问路与街头寒暄',
            titleEn: 'Asking Directions and Chatting',
            theme: '听懂方位词，找到地铁站，和陌生人自然地聊上两句。',
            themeEn: 'Understand direction words, find the subway station and make small talk with strangers.',
            words: [
            { id: 'en-conv-l1-2-1', term: 'straight ahead', meaning: '一直往前走', example: 'Go straight ahead for two blocks, then turn left at the bank.', exampleCn: '直走两个街区，然后在银行那里左转。' },
            { id: 'en-conv-l1-2-2', term: 'turn left', meaning: '向左转', example: 'Turn left at the corner and the museum will be on your right.', exampleCn: '在路口左转，博物馆就在你右手边。' },
            { id: 'en-conv-l1-2-3', term: 'around the corner', meaning: '就在拐角处；不远', example: 'The subway entrance is just around the corner, next to the pharmacy.', exampleCn: '地铁入口就在拐角处，药店旁边。' },
            { id: 'en-conv-l1-2-4', term: 'excuse me', meaning: '打扰一下', example: 'Excuse me, does this bus go to the train station?', exampleCn: '打扰一下，这辆公交车是开往火车站的吗？' },
            { id: 'en-conv-l1-2-5', term: 'way', meaning: '路；方向', example: 'Is there a way to get to the museum without going through the main road?', exampleCn: '有没有一条路可以不去主干道就到博物馆？' },
            { id: 'en-conv-l1-2-6', term: 'over there', meaning: '在那边', example: 'The coffee shop you like is over there, right next to the bookshop.', exampleCn: '你喜欢的那家咖啡店就在那边，紧挨着书店。' }
            ],
            grammar: [
              {
                id: 'en-conv-l1-2-g1',
                point: '方位介词 in / on / at',
                pointEn: 'Prepositions of Place in / on / at',
                stem: 'The pharmacy is ____ the corner of Main Street and Fifth Avenue.',
                answer: 'on',
                distractors: ['in', 'to', 'at'],
                explain: '在街道拐角用 on the corner of；在某条街/某个区域内用 in；在具体的某个点、门牌号或小地点用 at。介词后面必须跟名词，不能单独出现。'
              },
              {
                id: 'en-conv-l1-2-g2',
                point: 'there be 结构的疑问句',
                pointEn: 'Yes/No Questions with there be',
                stem: '____ there a bus stop near here?',
                answer: 'Is',
                distractors: ['Are', 'Do', 'Have'],
                explain: 'There is/are 表示“某处有某物”，变疑问句就把 is 或 are 提到句首，剩下的顺序不变。因为 bus stop 是单数，所以用 Is。'
              }
            ],
            writing: [
              {
                id: 'en-conv-l1-2-wr1',
                prompt: '写一句英文向路人问路，问从这里去最近的地铁站怎么走。',
                reference: 'Excuse me, could you tell me the way to the nearest subway station?',
                keywords: ['excuse me', 'way', 'subway']
              },
              {
                id: 'en-conv-l1-2-wr2',
                prompt: '写一句英文感谢别人给你指路，并说你会照着走。',
                reference: 'Thanks for your help — I\'ll go straight ahead and look for the station.',
                keywords: ['thanks', 'straight ahead']
              }
            ]
          }
        ]
      },
      {
        id: 'en-conv-l2',
        name: '进阶篇',
        nameEn: 'Level Up',
        desc: '工作沟通、表达观点、说明计划和情绪，把想法讲得有条有理。',
        descEn: 'Handle work communication, opinions, plans and feelings with clear, structured English.',
        courses: [
          {
            id: 'en-conv-l2-1',
            title: '职场会议与协作',
            titleEn: 'Meetings and Collaboration at Work',
            theme: '安排日程、推进任务、跟进进度，把会议上的事落实到位。',
            themeEn: 'Set schedules, push tasks forward and follow up so decisions turn into results.',
            words: [
            { id: 'en-conv-l2-1-1', term: 'schedule', meaning: '日程安排', example: 'Let\'s push the schedule to Thursday, since two people are still traveling.', exampleCn: '日程推到周四吧，还有两个人在出差。' },
            { id: 'en-conv-l2-1-2', term: 'deadline', meaning: '截止日期', example: 'The deadline is Friday noon, so we still have room to fix the details.', exampleCn: '截止时间是周五中午，所以细节还有时间修改。' },
            { id: 'en-conv-l2-1-3', term: 'follow up', meaning: '跟进', example: 'I\'ll follow up with the vendor tomorrow and update everyone by Friday.', exampleCn: '我明天跟进供应商，周五前同步给大家。' },
            { id: 'en-conv-l2-1-4', term: 'feedback', meaning: '反馈意见', example: 'Thanks for the detailed feedback — I\'ve already revised the first section.', exampleCn: '谢谢详细的反馈——我已经改完第一部分了。' },
            { id: 'en-conv-l2-1-5', term: 'available', meaning: '有空的；可用的', example: 'Are you available for a quick call at three?', exampleCn: '你三点有空快速通个电话吗？' },
            { id: 'en-conv-l2-1-6', term: 'document', meaning: '文件；文档', example: 'I\'ll share the document with the whole team once it\'s final.', exampleCn: '定稿后我会把文档分享给整个团队。' }
            ],
            grammar: [
              {
                id: 'en-conv-l2-1-g1',
                point: '一般将来时 will',
                pointEn: 'Simple Future with will',
                stem: 'We ____ have a follow-up meeting next Monday, although nothing is confirmed yet.',
                answer: 'will',
                distractors: ['would', 'shall', 'must'],
                explain: 'will 表示说话时对未来的安排或预测，语气中性；would 多用于过去的推测或委婉语气，shall 用于正式提议，must 表示义务或强烈的推测，都不适合这个“尚未确定但有计划”的语境。'
              },
              {
                id: 'en-conv-l2-1-g2',
                point: '情态动词 must / might 的推测',
                pointEn: 'Modals of Deduction: must vs. might',
                stem: 'Her laptop bag is gone and the room is empty — she ____ have left already.',
                answer: 'must',
                distractors: ['might', 'should', 'could'],
                explain: 'must 表示有有力证据的肯定推测；might 表示可能性较小的推测；should 多表示建议或“按理应该”；could 表示能力或许可。只有 must 符合“有明显证据下的肯定判断”。'
              }
            ],
            writing: [
              {
                id: 'en-conv-l2-1-wr1',
                prompt: '写一句英文，礼貌地重新安排会议时间，并说明对方那天不在办公室。',
                reference: 'Would it work to move our meeting to Thursday? Ana will be out of the office on Monday.',
                keywords: ['move', 'meeting', 'Thursday']
              },
              {
                id: 'en-conv-l2-1-wr2',
                prompt: '写一句英文，感谢同事的反馈，并说明你会按建议修改文档。',
                reference: 'Thanks for the feedback — I\'ll update the document based on your suggestions.',
                keywords: ['feedback', 'document', 'update']
              }
            ]
          },
          {
            id: 'en-conv-l2-2',
            title: '表达观点、计划与情绪',
            titleEn: 'Opinions, Plans and Feelings',
            theme: '说出你的看法、比较方案、谈下一步打算，也承认自己的情绪。',
            themeEn: 'Share your views, compare options, talk about next steps and admit how you feel.',
            words: [
            { id: 'en-conv-l2-2-1', term: 'opinion', meaning: '看法；观点', example: 'In my opinion, the new pricing will push small customers away.', exampleCn: '在我看来，新的定价会把小客户推走。' },
            { id: 'en-conv-l2-2-2', term: 'believe', meaning: '相信；认为', example: 'I believe we can finish this on time if we cut the scope slightly.', exampleCn: '我认为只要稍微缩小范围，我们能按时完成。' },
            { id: 'en-conv-l2-2-3', term: 'honestly', meaning: '老实说', example: 'Honestly, I\'m a bit tired of working late every week.', exampleCn: '老实说，我有点受够了每周都加班。' },
            { id: 'en-conv-l2-2-4', term: 'probably', meaning: '很可能', example: 'We\'ll probably stay in Shanghai for another month.', exampleCn: '我们可能会在上海再待一个月。' },
            { id: 'en-conv-l2-2-5', term: 'plan', meaning: '计划', example: 'My plan is to finish the report first, then take a short break.', exampleCn: '我的计划是先把报告写完，然后短暂休息一下。' },
            { id: 'en-conv-l2-2-6', term: 'decision', meaning: '决定', example: 'It was a hard decision, but moving to the smaller team felt right.', exampleCn: '这是个艰难的决定，但加入小团队让我觉得是对的。' }
            ],
            grammar: [
              {
                id: 'en-conv-l2-2-g1',
                point: '比较级',
                pointEn: 'Comparative Adjectives',
                stem: 'This plan is ____ than the one we tried last month.',
                answer: 'better',
                distractors: ['good', 'best', 'worse'],
                explain: 'than 前面必须用比较级形式；good 的比较级是 better（不是 gooder）。best 是最高级，不能跟 than 连用；worse 虽然也是比较级但意义相反。'
              },
              {
                id: 'en-conv-l2-2-g2',
                point: '情态动词 might / may 表示可能',
                pointEn: 'Modals of Possibility: might / may',
                stem: 'I ____ meet her at the airport tomorrow; I\'ll confirm the flight tonight.',
                answer: 'might',
                distractors: ['must', 'should', 'will'],
                explain: 'might 表示一种不确定的可能，语气最弱；will 是确定的安排；must 表示强烈推测或义务；should 表示建议或预期。计划还没确定时用 might 最自然。'
              }
            ],
            writing: [
              {
                id: 'en-conv-l2-2-wr1',
                prompt: '写一句英文，说出你对某个方案的真实看法，并解释一下理由。',
                reference: 'Honestly, I think the cheaper option works better for us right now.',
                keywords: ['honestly', 'think', 'option']
              },
              {
                id: 'en-conv-l2-2-wr2',
                prompt: '写一句英文，说明你接下来的计划以及下一步要做的事。',
                reference: 'My plan is to finish the report first, and then I\'ll book the train tickets.',
                keywords: ['plan', 'finish', 'report']
              }
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'ja-conv',
    langId: 'ja',
    name: '会话进阶',
    nameEn: 'Conversation Express',
    desc: '从日常开口到进阶表达，用地道日语自信开口。',
    descEn: 'Move from everyday small talk to confident, natural Japanese.',
    modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
    levels: [
      {
        id: 'ja-conv-l1',
        name: '开口篇',
        nameEn: 'Start Talking',
        desc: '围绕店铺与车站等日常场景，掌握最实用的开口表达。',
        descEn: 'Master everyday expressions in shops, stations and simple daily encounters.',
        courses: [
          {
            id: 'ja-conv-l1-1',
            title: '进店购物',
            titleEn: 'Shopping at the Store',
            theme: '在店里问价格、比价并完成结账。',
            themeEn: 'Ask about prices, compare them and pay at the counter.',
            words: [
            { id: 'ja-conv-l1-1-1', term: '店（みせ）', reading: 'mise', meaning: '商店、店铺', example: 'この 店は 駅に 近くて とても 便利です。', exampleCn: '这家店离车站很近，非常方便。' },
            { id: 'ja-conv-l1-1-2', term: '値段（ねだん）', reading: 'nedan', meaning: '价格', example: 'この 店の 値段 は 他の 店より 安い です。', exampleCn: '这家店的价格比别的店便宜。' },
            { id: 'ja-conv-l1-1-3', term: '高い（たかい）', reading: 'takai', meaning: '贵，价格高', example: 'この ケーキは ちょっと 高い ですね。', exampleCn: '这个蛋糕有点贵呢。' },
            { id: 'ja-conv-l1-1-4', term: '安い（やすい）', reading: 'yasui', meaning: '便宜，价格低', example: '駅前の スーパーでは 野菜が 安い です。', exampleCn: '车站前的超市蔬菜很便宜。' },
            { id: 'ja-conv-l1-1-5', term: '買う（かう）', reading: 'kau', meaning: '买', example: '帰りに 駅で お菓子を 買いました。', exampleCn: '回家路上在车站买了点心。' },
            { id: 'ja-conv-l1-1-6', term: 'お会計（おかいけい）', reading: 'okaikei', meaning: '付款、结账', example: 'すみません、 お会計を お願いします。', exampleCn: '不好意思，麻烦结账。' }
            ],
            grammar: [
              {
                id: 'ja-conv-l1-1-g1',
                point: '助词「は」与「が」',
                pointEn: 'Topic particle は vs subject particle が',
                stem: 'この 店の 値段 ____ とても 安い です。',
                answer: 'は',
                distractors: ['が', 'も', 'に'],
                explain: '「は」用来提示话题，即把前面的名词作为说话的重点，后面接评价或说明。本句是介绍这家店的价格，所以用「は」。「が」强调主语并多用于新信息或疑问句，「も」表示“也”，“に”表示方向或对象，都不合适。'
              },
              {
                id: 'ja-conv-l1-1-g2',
                point: '疑问词「いくら」与「いくつ」',
                pointEn: 'Question words いくら and いくつ',
                stem: 'すみません、 この ケーキは ____ ですか。',
                answer: 'いくら',
                distractors: ['いくつ', 'どちら', 'いつ'],
                explain: '问金额要用「いくら」，也就是「このケーキはいくらですか」。「いくつ」用于问数量（几 个），「どちら」用于两者之间的选择，「いつ」用于问时间。询问商品价钱固定用「いくらですか」。'
              }
            ],
            writing: [
              {
                id: 'ja-conv-l1-1-wr1',
                prompt: '请用日语写一句话，向店员询问商品价格，并说明要买两个。',
                reference: 'すみません、 この ケーキは いくらですか。二つ ください。',
                keywords: ['いくらですか', '二つ', 'ください']
              },
              {
                id: 'ja-conv-l1-1-wr2',
                prompt: '请用日语写一句话，说明这个价格太贵，希望可以便宜一些。',
                reference: 'ちょっと 高すぎます。もう少し 安くなりませんか。',
                keywords: ['高すぎます', 'もう少し', '安くなりません']
              }
            ]
          },
          {
            id: 'ja-conv-l1-2',
            title: '车站问路',
            titleEn: 'Asking Your Way at the Station',
            theme: '在车站买票、确认方向并找到换乘站台。',
            themeEn: 'Buy tickets, confirm directions and find the right platform.',
            words: [
            { id: 'ja-conv-l1-2-1', term: '駅（えき）', reading: 'eki', meaning: '车站', example: '駅は ホームの すぐ 近くに あります。', exampleCn: '车站就在月台附近。' },
            { id: 'ja-conv-l1-2-2', term: '切符（きっぷ）', reading: 'kippu', meaning: '车票', example: '京都までの 切符を 二枚 ください。', exampleCn: '请给我两张到京都的车票。' },
            { id: 'ja-conv-l1-2-3', term: '出口（でぐち）', reading: 'deguchi', meaning: '出口', example: '出口の 近くに コンビニが あります。', exampleCn: '出口附近有便利店。' },
            { id: 'ja-conv-l1-2-4', term: '乗換（のりかえ）', reading: 'norikae', meaning: '换乘', example: '次の 駅で 乗換 します。', exampleCn: '在下一站换乘。' },
            { id: 'ja-conv-l1-2-5', term: '電車（でんしゃ）', reading: 'densha', meaning: '电车', example: '電車が 十分 遅れ ています。', exampleCn: '电车晚点十分钟。' },
            { id: 'ja-conv-l1-2-6', term: '案内所（あんないじょ）', reading: 'annaijo', meaning: '问讯处、服务台', example: '案内所で 時間を 聞きました。', exampleCn: '我在问讯处问了时间。' }
            ],
            grammar: [
              {
                id: 'ja-conv-l1-2-g1',
                point: '场所与方向助词「で」和「へ」',
                pointEn: 'Location particle で and direction particle へ',
                stem: '次の 駅 ____ 降ります。',
                answer: 'で',
                distractors: ['に', 'へ', 'を'],
                explain: '「で」表示动作发生的场所，「次の駅で降ります」即“在下一站下车”。“へ”表示移动的方向或目的地，如「家へ帰ります」；“に”表示到达的目的地（バスに 乗ります），而“を”用于宾语，都不能表示下车的地点。'
              },
              {
                id: 'ja-conv-l1-2-g2',
                point: '疑问句尾「〜ですか」与「〜ますか」',
                pointEn: 'Question endings ですか and ますか',
                stem: 'すみません、 出口は どちら ____ か。',
                answer: 'です',
                distractors: ['ます', 'でした', 'でしょう'],
                explain: '句型「〜は どちらですか」用于礼貌地询问方向或位置。「〜ですか」是名词加です构成的判断疑问；“〜ますか”用于动词，句中已有名词“出口”，所以要用「ですか」。「でした」表示过去，“でしょう”表示推测。'
              }
            ],
            writing: [
              {
                id: 'ja-conv-l1-2-wr1',
                prompt: '请用日语写一句话，向车站工作人员问路，说明目的地并询问该怎么走。',
                reference: 'すみません、 図書館へ 行く には どう すれば いいですか。',
                keywords: ['すみません', 'どう すれば いいですか']
              },
              {
                id: 'ja-conv-l1-2-wr2',
                prompt: '请用日语写一句话，告诉同伴在哪个站台换乘。',
                reference: '次の 駅で 乗り換えます。二番 の ホームです。',
                keywords: ['乗り換えます', 'ホーム', '二番']
              }
            ]
          }
        ]
      },
      {
        id: 'ja-conv-l2',
        name: '表达篇',
        nameEn: 'Express Yourself',
        desc: '在工作、讨论与情绪表达中，说出想法、提出意见并安排计划。',
        descEn: 'Share ideas, raise concerns and arrange plans at work and in personal life.',
        courses: [
          {
            id: 'ja-conv-l2-1',
            title: '工作沟通',
            titleEn: 'Talking at Work',
            theme: '在会议与日常工作中确认进度、提交材料并表达意见。',
            themeEn: 'Confirm progress, submit documents and voice your view at work.',
            words: [
            { id: 'ja-conv-l2-1-1', term: '会議（かいぎ）', reading: 'kaigi', meaning: '会议', example: '今日の 会議は 三時から です。', exampleCn: '今天的会议三点开始。' },
            { id: 'ja-conv-l2-1-2', term: '資料（しりょう）', reading: 'shiryo', meaning: '资料、材料', example: '資料は 会議の 前に 送って おきます。', exampleCn: '资料我会在会议前发过去。' },
            { id: 'ja-conv-l2-1-3', term: '提出（ていしゅつ）', reading: 'teishutsu', meaning: '提交', example: '報告書は 金曜日までに 提出して ください。', exampleCn: '请在周五之前提交报告。' },
            { id: 'ja-conv-l2-1-4', term: '確認（かくにん）', reading: 'kakunin', meaning: '确认', example: '内容を 一度 確認して ください。', exampleCn: '请确认一下内容。' },
            { id: 'ja-conv-l2-1-5', term: '締め切り（しめきり）', reading: 'shimekiri', meaning: '截止日期', example: '締め切りは 来週の 月曜日です。', exampleCn: '截止日期是下周一。' },
            { id: 'ja-conv-l2-1-6', term: '都合（つぐ）', reading: 'tsugu', meaning: '时间是否方便、安排', example: '来週の 都合は どうですか。', exampleCn: '下周您什么时候方便？' }
            ],
            grammar: [
              {
                id: 'ja-conv-l2-1-g1',
                point: '义务表达「〜なければなりません」',
                pointEn: 'Obligation 〜なければなりません',
                stem: '締め切りまでに 資料を 送ら ____ なりません。',
                answer: 'なければ',
                distractors: ['なくて', 'ないで', 'なくても'],
                explain: '「〜なければなりません」表示义务或必要，前接动词否定形「送らない」去掉「い」加「ければ」，即「送らなければ」。「なくて」表示没有，「ないで」表示不做，「なくても」表示即使不做，都不能表达“必须做”。'
              },
              {
                id: 'ja-conv-l2-1-g2',
                point: '表达想法「〜と思います」',
                pointEn: 'Stating an opinion 〜と思います',
                stem: 'その 提案は とても 良い と ____ 。',
                answer: '思います',
                distractors: ['思う', '思いました', '思わないです'],
                explain: '「〜と思います」用来说明自己的想法或判断，是最常用也最礼貌的说法，比直接说「〜は〜です」更柔和。「思う」是动词原形，不能直接加「と」结句；「思いました」是过去；「思わないです」是否定。'
              }
            ],
            writing: [
              {
                id: 'ja-conv-l2-1-wr1',
                prompt: '请用日语写一句话，向主管说明报告会在截止日期之前提交。',
                reference: '報告書は 締め切りまでに 提出します。',
                keywords: ['締め切り', '提出します']
              },
              {
                id: 'ja-conv-l2-1-wr2',
                prompt: '请用日语写一句话，礼貌地表达对方案有不同意见，并提出另一种做法。',
                reference: 'その 提案には 少し 疑問が あります。別の 方法も 考えます。',
                keywords: ['提案', '疑問', '別の 方法']
              }
            ]
          },
          {
            id: 'ja-conv-l2-2',
            title: '心情与计划',
            titleEn: 'Feelings and Plans',
            theme: '表达期待与遗憾，并协商计划变更与延期。',
            themeEn: 'Express hope and regret, and negotiate changes to your plans.',
            words: [
            { id: 'ja-conv-l2-2-1', term: '予定（よてい）', reading: 'yotei', meaning: '预定、计划', example: '予定より 少し 遅れ ます。', exampleCn: '比预定稍微晚一点。' },
            { id: 'ja-conv-l2-2-2', term: '変更（へんこう）', reading: 'henkou', meaning: '变更', example: '予定を 変更 したいので 相談 します。', exampleCn: '我想变更安排，所以来商量。' },
            { id: 'ja-conv-l2-2-3', term: '残念（ざんねん）', reading: 'zannen', meaning: '遗憾、可惜', example: '中止に なったのは 残念です。', exampleCn: '最后取消真是遗憾。' },
            { id: 'ja-conv-l2-2-4', term: '期待（きたい）', reading: 'kitai', meaning: '期待', example: 'この 計画には 大きな 期待を しています。', exampleCn: '我对这个计划寄予很大期待。' },
            { id: 'ja-conv-l2-2-5', term: '約束（やくそく）', reading: 'yakusoku', meaning: '约定、承诺', example: '友達と 映画を 見に行く 約束を しました。', exampleCn: '和朋友约好去看电影。' },
            { id: 'ja-conv-l2-2-6', term: '延期（えんき）', reading: 'enki', meaning: '延期', example: 'テストを 一週間 延期して ほしいです。', exampleCn: '希望考试能延期一周。' }
            ],
            grammar: [
              {
                id: 'ja-conv-l2-2-g1',
                point: '授受动词「〜てもらっています」',
                pointEn: 'Receiving action 〜てもらっています',
                stem: '資料は 課長から 送って ____ います。',
                answer: 'もらって',
                distractors: ['もら', 'きて', 'して'],
                explain: '「〜てもらう」表示请对方为自己做某事，有尊敬对方的语气，「〜てもらっている」表示自己一直处在接受的状态中，例如资料已经由课长发出并一直保存着。“もら”不构成て形，“きて”“して”则无法表达受惠关系。'
              },
              {
                id: 'ja-conv-l2-2-g2',
                point: '条件句「〜たら」',
                pointEn: 'Conditional 〜たら',
                stem: '時間が あり ____ 、 相談 します。',
                answer: 'ましたら',
                distractors: ['ました', 'あれ', '下来'],
                explain: '「〜ましたら」是条件句的礼貌说法，表示“如果……的话”，后句常以「相談します」「連絡します」提出条件性的行动。「ました」是过去式，没有条件含义；「あれ」是「ある」的过去式，「下来」是「下来」的下车说法，都无法构成自然条件句。'
              }
            ],
            writing: [
              {
                id: 'ja-conv-l2-2-wr1',
                prompt: '请用日语写一句话，委婉地说明计划可能延期，并请对方理解。',
                reference: '予定より 少し 遅れる かも しれません。ご理解 ください。',
                keywords: ['予定', '遅れる かも しれません', 'ご理解']
              },
              {
                id: 'ja-conv-l2-2-wr2',
                prompt: '请用日语写一句话，表达对这次合作的期待，并请对方支持。',
                reference: 'とても 期待して います。これからの 頑張りを 見守って ください。',
                keywords: ['期待して います', '頑張り', '見守って ください']
              }
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'ko-conv',
    langId: 'ko',
    name: '会话进阶',
    nameEn: 'Conversation Express',
    desc: '从点单问路到开会表达，系统掌握日常口语会话。',
    descEn: 'Master everyday spoken Korean from ordering coffee to speaking up in meetings.',
    modules: ['grammar', 'words', 'writing', 'listening', 'speaking'],
    levels: [
      {
        id: 'ko-conv-l1',
        name: '开口篇',
        nameEn: 'Start Talking',
        desc: '围绕店铺、问路、购物等高频生活场景大胆开口。',
        descEn: 'Build confidence in shops, on the subway, and while shopping.',
        courses: [
          {
            id: 'ko-conv-l1-1',
            title: '咖啡店里点单',
            titleEn: 'Ordering at a Cafe',
            theme: '学会在咖啡店点单、选口味并完成结账。',
            themeEn: 'Order drinks, choose your preference, and pay at the counter.',
            words: [
            { id: 'ko-conv-l1-1-1', term: '아메리카노', reading: 'amerikano', meaning: '美式咖啡', example: '저는 뜨거운 아메리카노 한 잔 주세요.', exampleCn: '请给我一杯热美式咖啡。' },
            { id: 'ko-conv-l1-1-2', term: '카페라떼', reading: 'kapeuratye', meaning: '拿铁咖啡', example: '아내는 카페라떼를 아이스로 마셔요.', exampleCn: '我妻子喝冰拿铁。' },
            { id: 'ko-conv-l1-1-3', term: '아이스', reading: 'aiseu', meaning: '冰的；加冰', example: '여름에는 아이스 아메리카노가 최고예요.', exampleCn: '夏天冰美式最棒了。' },
            { id: 'ko-conv-l1-1-4', term: '진하게', reading: 'jinhake', meaning: '浓一些', example: '저는 연하게 마시지 말고 진하게 해 주세요.', exampleCn: '我不要喝淡的，请做浓一点。' },
            { id: 'ko-conv-l1-1-5', term: '여기서 먹고 가요', reading: 'yogiseo meokko gayo', meaning: '在这里用（堂食带走）', example: '여기서 먹고 가요, 포장해 주세요.', exampleCn: '我在这里吃，请帮我打包。' },
            { id: 'ko-conv-l1-1-6', term: '계산할게요', reading: 'gyesanhalgeyo', meaning: '我要结账', example: '계산할게요. 카드 되나요?', exampleCn: '我要结账，可以刷卡吗？' }
            ],
            grammar: [
              {
                id: 'ko-conv-l1-1-g1',
                point: '主格助词 이/가',
                pointEn: 'Subject particle i/ga',
                stem: '누가 그렸어요? — 동생____ 그렸어요.',
                answer: '이',
                distractors: ['은', '를', '하고'],
                explain: '回答「谁做的」时用 이/가 点明主语。동생 收音是 ㄱ，所以用 이，构成「동생이 그렸어요」。은/는 是话题助词，用来引出对比或已知信息；를 是宾格助词；하고 是连接词尾「和、然后」，都不能接在表示疑问主体的 동생 后面。'
              },
              {
                id: 'ko-conv-l1-1-g2',
                point: '连接词尾 -고',
                pointEn: 'Connective ending -go',
                stem: '커피를 마시____ 밥도 먹었어요.',
                answer: '고',
                distractors: ['서', '지만', '으면'],
                explain: '-고 连接两个动作或状态，表示「（先）做前一个，再做后一个」或「同时进行」。「마시고 밥도 먹었어요」意思是「喝了咖啡，还吃了饭」。서 需要前后主语一致（반말/해요体），지만 表示转折，으면 表示假设，都不符合这里的语体和语气。'
              }
            ],
            writing: [
              {
                id: 'ko-conv-l1-1-wr1',
                prompt: '写一句点单的话：要点一杯冰美式，并说明要浓一点。',
                reference: '아이스 아메리카노 한 잔 진하게 주세요.',
                keywords: ['아이스', '아메리카노', '진하게']
              },
              {
                id: 'ko-conv-l1-1-wr2',
                prompt: '写一句话，说明你想在店里喝，然后去结账。',
                reference: '여기서 먹을게요. 이제 계산할게요.',
                keywords: ['여기서', '먹을게요', '계산할게요']
              }
            ]
          },
          {
            id: 'ko-conv-l1-2',
            title: '地铁与问路',
            titleEn: 'Subway and Directions',
            theme: '看懂地铁信息并向陌生人问路、确认所需时间。',
            themeEn: 'Read subway information and ask strangers for directions and travel time.',
            words: [
            { id: 'ko-conv-l1-2-1', term: '지하철', reading: 'jihacheol', meaning: '地铁', example: '지하철로 회사까지 가요.', exampleCn: '我坐地铁去公司。' },
            { id: 'ko-conv-l1-2-2', term: '몇 호선', reading: 'myeot hosyeon', meaning: '几号线', example: '이 근처에 몇 호선 역이 있나요?', exampleCn: '这附近有几号线地铁站？' },
            { id: 'ko-conv-l1-2-3', term: '갈아타다', reading: 'garatada', meaning: '换乘', example: '2호선에서 4호선으로 갈아타세요.', exampleCn: '请在2号线换乘4号线。' },
            { id: 'ko-conv-l1-2-4', term: '역', reading: 'yeok', meaning: '（地铁）站', example: '다음 역에서 내리면 돼요.', exampleCn: '在下一站下车就好。' },
            { id: 'ko-conv-l1-2-5', term: '출구', reading: 'chulgu', meaning: '出口', example: '3번 출구로 나가세요.', exampleCn: '请从3号出口出去。' },
            { id: 'ko-conv-l1-2-6', term: '얼마나 걸리나요', reading: 'eolmana geollinayo', meaning: '需要多长时间', example: '공항까지 얼마나 걸리나요?', exampleCn: '到机场要多久？' }
            ],
            grammar: [
              {
                id: 'ko-conv-l1-2-g1',
                point: '请求帮忙 -아/어 주다',
                pointEn: 'Requesting help with -a/eu juda',
                stem: '길을 정말 몰라서 좀 ____ 주세요.',
                answer: '안내해',
                distractors: ['안내', '안내했', '도와'],
                explain: '-아/어 주다 表示「（为别人）做某事」。자손词 안내하다 加上 -아/어 就变成 안내해 주세요，意思是「请给我指个路」。안내 是名词原形，안내했 是过去时，도와 是「帮助」的动词原形，都不能直接接 주세요 构成请求。'
              },
              {
                id: 'ko-conv-l1-2-g2',
                point: '委婉疑问语尾 -나요',
                pointEn: 'Polite question ending -nayo',
                stem: '지하철로 가는 게 더 빠르____?',
                answer: '나요',
                distractors: ['요', '니까', '거든요'],
                explain: '-나요 是委婉礼貌的疑问语尾，听起来像在向对方确认自己的推测。句中已经有「더 빠르（更快）」这个比较结构，用 -나요 语气最自然。요 是陈述体 endings，니까 表原因，거든요 是说明理由，都不能直接接在形容词词干后构成问句。'
              }
            ],
            writing: [
              {
                id: 'ko-conv-l1-2-wr1',
                prompt: '写一句问路的话：问最近的地铁站是几号线，并说明自己想换乘。',
                reference: '여기서 가장 가까운 지하철역이 몇 호선인가요? 다른 노선으로 갈아타야 해요.',
                keywords: ['지하철역', '몇 호선', '갈아타']
              },
              {
                id: 'ko-conv-l1-2-wr2',
                prompt: '写一句话，问清楚从现在走到地铁站大概需要多久。',
                reference: '이 거리에서 지하철역까지 얼마나 걸리나요?',
                keywords: ['지하철역', '얼마나 걸리나요']
              }
            ]
          }
        ]
      },
      {
        id: 'ko-conv-l2',
        name: '表达篇',
        nameEn: 'Speak Your Mind',
        desc: '在工作汇报、提意见、谈计划与表达情绪时说得清楚又得体。',
        descEn: 'Report, disagree, plan, and share feelings clearly and appropriately.',
        courses: [
          {
            id: 'ko-conv-l2-1',
            title: '会议与提出意见',
            titleEn: 'Meetings and Opinions',
            theme: '汇报进度、表达看法，并使用敬语向同事与上级沟通。',
            themeEn: 'Report progress, share views, and speak respectfully to colleagues and managers.',
            words: [
            { id: 'ko-conv-l2-1-1', term: '회의', reading: 'hoeui', meaning: '会议', example: '내일 오전에 팀 회의가 있어요.', exampleCn: '明天上午有团队会议。' },
            { id: 'ko-conv-l2-1-2', term: '발표', reading: 'balpyo', meaning: '发表；演讲', example: '이번 주 금요일에 제가 발표를 맡았어요.', exampleCn: '本周五由我负责发表。' },
            { id: 'ko-conv-l2-1-3', term: '의견', reading: 'euigyeon', meaning: '意见；看法', example: '제 의견은 다음 주에 시작하는 게 좋겠어요.', exampleCn: '我的意见是下周开始比较好。' },
            { id: 'ko-conv-l2-1-4', term: '진행 상황', reading: 'jinhaeng sanghwang', meaning: '进展状况', example: '지금까지의 진행 상황을 공유할게요.', exampleCn: '我来分享一下目前的进展。' },
            { id: 'ko-conv-l2-1-5', term: '정리하다', reading: 'jeongnihada', meaning: '整理；总结', example: '자료를 정리해서 메일로 보냈어요.', exampleCn: '我把资料整理好发到邮件了。' },
            { id: 'ko-conv-l2-1-6', term: '확인', reading: 'hwagjeong', meaning: '确认', example: '내용 확인 부탁드립니다.', exampleCn: '麻烦确认一下内容。' }
            ],
            grammar: [
              {
                id: 'ko-conv-l2-1-g1',
                point: '转折连接词尾 -지만',
                pointEn: 'Contrastive ending -jiman',
                stem: '이 방법은 효율적____ 예산이 부족합니다.',
                answer: '지만',
                distractors: ['고', '아서', '어서'],
                explain: '-지만 表示转折，后半句提出与前半句相反的限制条件：「虽然这个方法效率高，但预算不足」。고 只做并列，아서/어서 表示原因或先后，不能表达「好…但是」的对比逻辑。'
              },
              {
                id: 'ko-conv-l2-1-g2',
                point: '敬语词尾 -(으)시-',
                pointEn: 'Honorific ending -(eu)si-',
                stem: '김 부장님께서 내용에 동의하____.',
                answer: '십니다',
                distractors: ['습니다', 'ㅂ니다', '신다'],
                explain: '对上级或长辈的动作要加敬语 -(으)시-：동의하다 → 동의하십니다。这里 주어가 김 부장님 이시므로更要用尊敬表达。습니다 是基本형为基础的陈述体，ㅂ니다 和 신다 是词干碎片，都不能单独作谓语。'
              }
            ],
            writing: [
              {
                id: 'ko-conv-l2-1-wr1',
                prompt: '写一句话，先肯定一个方案好，再提出预算不足的顾虑。',
                reference: '이 방법은 효율적이지만 예산이 조금 부족합니다.',
                keywords: ['효율적', '지만', '예산']
              },
              {
                id: 'ko-conv-l2-1-wr2',
                prompt: '写一句话，向经理汇报自己负责的发表时间。',
                reference: '이번 주 금요일에 제가 발표를 맡고 있습니다.',
                keywords: ['발표', '맡고', '있습니다']
              }
            ]
          },
          {
            id: 'ko-conv-l2-2',
            title: '计划与情绪表达',
            titleEn: 'Plans and Feelings',
            theme: '约定日程、表达意愿，并说出自己的心情与身体感受。',
            themeEn: 'Set plans, talk about intentions, and share moods and physical states.',
            words: [
            { id: 'ko-conv-l2-2-1', term: '계획', reading: 'gyehoek', meaning: '计划', example: '주말에 뭐 할 계획이 있어요?', exampleCn: '周末有什么计划吗？' },
            { id: 'ko-conv-l2-2-2', term: '확정', reading: 'hwagjeong', meaning: '确定；敲定', example: '회의 시간은 아직 확정되지 않았어요.', exampleCn: '会议时间还没确定。' },
            { id: 'ko-conv-l2-2-3', term: '약속', reading: 'yaksok', meaning: '约定；约会', example: '저녁에 친구랑 약속이 있어요.', exampleCn: '晚上和朋友有约。' },
            { id: 'ko-conv-l2-2-4', term: '기분', reading: 'gibun', meaning: '心情', example: '오늘은 기분이 아주 좋아요.', exampleCn: '今天心情非常好。' },
            { id: 'ko-conv-l2-2-5', term: '지친다', reading: 'jichinda', meaning: '疲惫；累', example: '요즘 계속 야근해서 많이 지쳤어요.', exampleCn: '最近总加班，累坏了。' },
            { id: 'ko-conv-l2-2-6', term: '힘내다', reading: 'himnaeda', meaning: '打起精神；加油', example: '조금만 더 힘내자! 거의 다 왔어요.', exampleCn: '再加把劲！快到了。' }
            ],
            grammar: [
              {
                id: 'ko-conv-l2-2-g1',
                point: '意志表达 -(으)려고 하다',
                pointEn: 'Intention -(eu)ryeo hada',
                stem: '이번 주말에 같이 등산하____.',
                answer: '려고 해요',
                distractors: ['려고 해', '으려고 해요', '려고 하요'],
                explain: '-(으)려고 하다 表达主语即将实施的动作或意愿：「打算做…」。등산하다 的词干没有收音，直接加 -려고 → 등산하려고 해요。으려고 需要词干有收音（먹으려고），而 하요 不是规范形式。'
              },
              {
                id: 'ko-conv-l2-2-g2',
                point: '过去时制 -았/었-',
                pointEn: 'Past tense -a/eoss-',
                stem: '점심에 김밥만 먹____.',
                answer: '었어요',
                distractors: ['어요', '아요', '었어'],
                explain: '动词词干有收音用 -었-, 无收音用 -았-。먹다 的词干 먹 无收音但本身有收音变化，这里用 먹었어요。表示现在时用 먹어요；았요 只用于 하/하다 类词；었어 是缩略形，对长辈或正式场合不够得体。'
              }
            ],
            writing: [
              {
                id: 'ko-conv-l2-2-wr1',
                prompt: '写一句话，说出你周末打算和朋友一起做什么。',
                reference: '이번 주말에 친구랑 같이 영화 보러 가려고 해요.',
                keywords: ['이번 주말', '같이', '려고 해요']
              },
              {
                id: 'ko-conv-l2-2-wr2',
                prompt: '写一句话，说明最近很累，同时鼓励对方一起加油。',
                reference: '요즘 많이 지쳤지만, 조금만 더 힘내요.',
                keywords: ['지쳤지만', '힘내요']
              }
            ]
          }
        ]
      }
    ]
  }
];
