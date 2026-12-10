/**
 * 配图闭环包（2026-12-10）—— 24 个词，先跑通体验，再扩到整本词书。
 *
 * 为什么是这 24 个词，而不是随便抽「高频常用」：
 *   看词选图 / 看图选词这两类题**必须**有能对应词义的图，抽象词（consist / sufficient）
 *   根本配不出不误导的实拍。所以闭环包刻意选**具体名词**（都是四级及以下的常见词），
 *   每词一张图，图和词义对得上；抽象词留给拼写/例句题，等词书放量时再逐步补图。
 *
 * 词的 id 用 `w:<term>`：同一本书、不同词书里的同一个词共享 SRS 状态
 * （六级包含四级词，换书背同一个词不该重新算新词）。
 */
import type { QuizWord } from '@/utils/wordQuiz';

export interface DrillWord extends QuizWord {
  /** 中文例句（自造，短句，不用词典例句） */
  exampleCn: string;
}

export const DRILL_PACK_ID = 'drill-24';

export const DRILL_PACK: DrillWord[] = [
  { id: 'w:umbrella', term: 'umbrella', phonetic: 'ʌmˈbrelə', pos: 'n.', meaning: 'n. 雨伞', example: 'Take an umbrella with you; it is going to rain.', exampleCn: '带把伞，要下雨了。' },
  { id: 'w:bicycle', term: 'bicycle', phonetic: 'ˈbaɪsɪkl', pos: 'n.', meaning: 'n. 自行车', example: 'He rides a bicycle to school every morning.', exampleCn: '他每天早上骑自行车上学。' },
  { id: 'w:coffee', term: 'coffee', phonetic: 'ˈkɔːfi', pos: 'n.', meaning: 'n. 咖啡', example: 'She drinks a cup of coffee before work.', exampleCn: '她上班前喝一杯咖啡。' },
  { id: 'w:airport', term: 'airport', phonetic: 'ˈerpɔːrt', pos: 'n.', meaning: 'n. 机场', example: 'We arrived at the airport two hours early.', exampleCn: '我们提前两小时到了机场。' },
  { id: 'w:hospital', term: 'hospital', phonetic: 'ˈhɑːspɪtl', pos: 'n.', meaning: 'n. 医院', example: 'The hospital is next to the park.', exampleCn: '医院在公园旁边。' },
  { id: 'w:library', term: 'library', group: 'culture-place', phonetic: 'ˈlaɪbreri', pos: 'n.', meaning: 'n. 图书馆', example: 'I borrowed three books from the library.', exampleCn: '我从图书馆借了三本书。' },
  { id: 'w:kitchen', term: 'kitchen', group: 'food-place', phonetic: 'ˈkɪtʃɪn', pos: 'n.', meaning: 'n. 厨房', example: 'My mother is cooking in the kitchen.', exampleCn: '我妈妈正在厨房做饭。' },
  { id: 'w:garden', term: 'garden', phonetic: 'ˈɡɑːrdn', pos: 'n.', meaning: 'n. 花园', example: 'There are roses in the garden.', exampleCn: '花园里有玫瑰。' },
  { id: 'w:bridge', term: 'bridge', phonetic: 'brɪdʒ', pos: 'n.', meaning: 'n. 桥；桥梁', example: 'The old bridge crosses the river.', exampleCn: '那座老桥横跨这条河。' },
  { id: 'w:camera', term: 'camera', phonetic: 'ˈkæmərə', pos: 'n.', meaning: 'n. 照相机；相机', example: 'He bought a new camera for the trip.', exampleCn: '他为这次旅行买了一台新相机。' },
  { id: 'w:mountain', term: 'mountain', phonetic: 'ˈmaʊntn', pos: 'n.', meaning: 'n. 山；山脉', example: 'We climbed the mountain before sunrise.', exampleCn: '我们在日出前爬上了山。' },
  { id: 'w:river', term: 'river', phonetic: 'ˈrɪvər', pos: 'n.', meaning: 'n. 河；江', example: 'The river runs through the city.', exampleCn: '这条河穿过城市。' },
  { id: 'w:doctor', term: 'doctor', phonetic: 'ˈdɑːktər', pos: 'n.', meaning: 'n. 医生；大夫', example: 'The doctor told me to rest for two days.', exampleCn: '医生让我休息两天。' },
  { id: 'w:teacher', term: 'teacher', phonetic: 'ˈtiːtʃər', pos: 'n.', meaning: 'n. 教师；老师', example: 'Our teacher explained the rule again.', exampleCn: '老师又解释了一遍规则。' },
  { id: 'w:train', term: 'train', phonetic: 'treɪn', pos: 'n.', meaning: 'n. 火车；列车', example: 'The train leaves at eight in the morning.', exampleCn: '火车早上八点出发。' },
  { id: 'w:ticket', term: 'ticket', group: 'travel-doc', phonetic: 'ˈtɪkɪt', pos: 'n.', meaning: 'n. 票；入场券', example: 'I booked a train ticket online.', exampleCn: '我在网上订了一张火车票。' },
  { id: 'w:window', term: 'window', phonetic: 'ˈwɪndoʊ', pos: 'n.', meaning: 'n. 窗户', example: 'Please open the window for some fresh air.', exampleCn: '请打开窗户透透气。' },
  { id: 'w:breakfast', term: 'breakfast', phonetic: 'ˈbrekfəst', pos: 'n.', meaning: 'n. 早餐', example: 'We had eggs and toast for breakfast.', exampleCn: '我们早餐吃了鸡蛋和吐司。' },
  { id: 'w:market', term: 'market', phonetic: 'ˈmɑːrkɪt', pos: 'n.', meaning: 'n. 市场；集市', example: 'She buys vegetables at the market on Sundays.', exampleCn: '她周日去市场买菜。' },
  { id: 'w:museum', term: 'museum', group: 'culture-place', phonetic: 'mjuˈziːəm', pos: 'n.', meaning: 'n. 博物馆', example: 'The museum is free on Mondays.', exampleCn: '博物馆周一免费。' },
  { id: 'w:restaurant', term: 'restaurant', group: 'food-place', phonetic: 'ˈrestrɑːnt', pos: 'n.', meaning: 'n. 餐馆；饭店', example: 'We had dinner at a small restaurant.', exampleCn: '我们在一家小餐馆吃了晚饭。' },
  { id: 'w:luggage', term: 'luggage', phonetic: 'ˈlʌɡɪdʒ', pos: 'n.', meaning: 'n. 行李', example: 'My luggage is too heavy to carry.', exampleCn: '我的行李太重了，拿不动。' },
  { id: 'w:laptop', term: 'laptop', phonetic: 'ˈlæptɑːp', pos: 'n.', meaning: 'n. 笔记本电脑', example: 'He closed the laptop and went to bed.', exampleCn: '他合上笔记本电脑去睡了。' },
  { id: 'w:passport', term: 'passport', group: 'travel-doc', phonetic: 'ˈpæspɔːrt', pos: 'n.', meaning: 'n. 护照', example: 'Do not forget your passport at the airport.', exampleCn: '别把护照落在机场。' }
];

export const DRILL_IDS = DRILL_PACK.map((w) => w.id);
