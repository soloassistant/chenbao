/**
 * 境外城市笔记（2026-12-10）。
 *
 * ★ 用户说的「思路可以从小红书来」指的是**内容形态**，不是去抓小红书：
 *   一句话结论 → 按天怎么走 → 避坑 → 预算区间 → 预约与随身清单，短句、能照着做。
 *   这里**不接**任何第三方页面/接口（反爬与内容版权都不允许），也不抄别人的笔记。
 *
 * ★ 诚实边界（与 travelDestinations.ts 同一套口径，别放宽）：
 *   · 只写**稳定事实**：地理、交通方式、着装规则、闭馆日这类长期不变的东西；
 *   · 预算只给**区间**，且写明「不含机票、不是报价」；
 *   · 票价 / 营业时间 / 预约名额 / 航班号**一律不进代码** —— 没有数据源就不写，
 *     写成「以官网为准」。门禁 A41/A43 会抓「塞回去」的字段。
 *   · 只给 5 个城市写真笔记；其余境外城市页面显示「攻略待补」，不拿通用模板冒充。
 *
 * 校对时点：2026-12-10。改动任何一条事实都要同步改 checkedAt（页面上会显示）。
 */
import type { TravelCity } from './travelCities';

/** 一句话笔记条目（中英成对；英文串里不许出现中文，门禁会逐字抓） */
export interface TravelNoteLine {
  zh: string;
  en: string;
}

export interface TravelNoteDay {
  titleZh: string;
  titleEn: string;
  items: TravelNoteLine[];
}

export interface TravelNote {
  id: string;
  /** 与城市表对齐：英文名 + 国家代码（见 .tools/build-travel-cities.mjs 的 CURATED） */
  cityEn: string;
  country: string;
  cityZh: string;
  countryZh: string;
  countryEn: string;
  oneLineZh: string;
  oneLineEn: string;
  days: TravelNoteDay[];
  pitfalls: TravelNoteLine[];
  /** 人均每天预算区间（元，**不含机票**；估算区间，不是报价） */
  budgetLow: number;
  budgetHigh: number;
  budgetNoteZh: string;
  budgetNoteEn: string;
  booking: TravelNoteLine[];
  packing: TravelNoteLine[];
  /** 电压/插头/货币这类「确定才写」的实用信息 */
  practical: TravelNoteLine[];
  extraDayZh: string;
  extraDayEn: string;
  checkedAt: string;
}

export const TRAVEL_CITY_NOTES: TravelNote[] = [
  {
    id: 'tokyo',
    cityEn: 'Tokyo',
    country: 'JP',
    cityZh: '东京',
    countryZh: '日本',
    countryEn: 'Japan',
    oneLineZh: '三天按「老城 → 流行 → 湾区」走，同一天别跨区来回折返，地铁比打车省心。',
    oneLineEn:
      'Three days: old town, then fashion districts, then the bay. Do not zig-zag across the city in one day; the metro beats taxis.',
    days: [
      {
        titleZh: 'D1 老东京：浅草与上野',
        titleEn: 'D1 Old Tokyo: Asakusa and Ueno',
        items: [
          { zh: '浅草寺 · 雷门（早上人最少）', en: 'Senso-ji and Kaminarimon Gate (quietest in the morning)' },
          { zh: '仲见世通边走边吃小点心', en: 'Snack your way along Nakamise-dori' },
          { zh: '上野公园 + 阿美横町', en: 'Ueno Park plus Ameyoko market street' }
        ]
      },
      {
        titleZh: 'D2 神社与流行：原宿—涩谷',
        titleEn: 'D2 Shrine and street fashion: Harajuku to Shibuya',
        items: [
          { zh: '明治神宫（原宿站下车，走参道）', en: 'Meiji Jingu (get off at Harajuku, walk the approach)' },
          { zh: '表参道 / 原宿逛街', en: 'Omotesando and Harajuku shopping' },
          { zh: '涩谷十字路口与展望台夜景', en: 'Shibuya Crossing and a rooftop view at night' }
        ]
      },
      {
        titleZh: 'D3 市场与湾区',
        titleEn: 'D3 Market and the bay',
        items: [
          { zh: '筑地场外市场（上午去，下午收摊）', en: 'Tsukiji Outer Market in the morning (stalls close by afternoon)' },
          { zh: '银座或东京站周边', en: 'Ginza or the Tokyo Station area' },
          { zh: '台场海滨或新宿夜景收尾', en: 'Finish at Odaiba waterfront or Shinjuku at night' }
        ]
      }
    ],
    pitfalls: [
      { zh: '周末的原宿、涩谷非常挤，拍照和逛街尽量放工作日。', en: 'Harajuku and Shibuya are packed on weekends; shop on weekdays if you can.' },
      { zh: '筑地场外市场下午陆续收摊，想吃海鲜饭就上午去。', en: 'Tsukiji Outer Market winds down in the afternoon; go in the morning for seafood.' },
      { zh: '小店仍可能只收现金，随身带一点日元。', en: 'Small shops may still be cash only, so carry some yen.' },
      { zh: '电车末班车在午夜前后，夜间行程先查回程时间。', en: 'Last trains run around midnight; check your return time before a late night.' }
    ],
    budgetLow: 800,
    budgetHigh: 1500,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票。樱花季与红叶季住宿上浮明显。',
    budgetNoteEn:
      'Mid-range hotel, everyday restaurants and local transport; flights excluded. Lodging jumps in cherry-blossom and autumn-leaf seasons.',
    booking: [
      { zh: '吉卜力美术馆、teamLab 这类场馆多要指定日时票，提前在官网买。', en: 'Museums such as the Ghibli Museum and teamLab usually sell timed tickets; buy on the official site.' },
      { zh: '热门寿司、烧肉店常需订位，不订就避开饭点。', en: 'Popular sushi and yakiniku places need reservations; otherwise eat off-peak.' },
      { zh: '去河口湖、镰仓的一日游巴士票提前订。', en: 'Book day-trip bus tickets to Kawaguchiko or Kamakura in advance.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official rules)' },
      { zh: 'A 型两脚扁插转换头（日本 100V）', en: 'Type A two-flat-pin plug adapter (Japan is 100V)' },
      { zh: '交通卡（Suica / PASMO）或手机钱包', en: 'Transit card (Suica or PASMO) or mobile wallet' },
      { zh: '少量现金 + 常用药', en: 'Some cash plus any medication you need' }
    ],
    practical: [
      { zh: '电压 100V，A 型两脚扁插', en: '100V, type A two-flat-pin sockets' },
      { zh: '货币：日元 JPY', en: 'Currency: Japanese yen (JPY)' }
    ],
    extraDayZh: '多一天：镰仓（江之电 + 大佛）或河口湖看富士山，都能当日往返。',
    extraDayEn: 'With an extra day: Kamakura (Enoden line and the Great Buddha) or Kawaguchiko for Mt. Fuji, both as day trips.',
    checkedAt: '2026-12-10'
  },
  {
    id: 'osaka',
    cityEn: 'Osaka',
    country: 'JP',
    cityZh: '大阪',
    countryZh: '日本',
    countryEn: 'Japan',
    oneLineZh: '把大阪当关西基地最省事：两天市区 + 一天奈良或京都当日往返，比每天换酒店划算。',
    oneLineEn:
      'Use Osaka as your Kansai base: two days in the city plus one day trip to Nara or Kyoto beats changing hotels every night.',
    days: [
      {
        titleZh: 'D1 道顿堀与心斋桥',
        titleEn: 'D1 Dotonbori and Shinsaibashi',
        items: [
          { zh: '黑门市场（上午去）', en: 'Kuromon Market in the morning' },
          { zh: '道顿堀：串炸、章鱼烧、拉面', en: 'Dotonbori for kushikatsu, takoyaki and ramen' },
          { zh: '心斋桥筋商店街', en: 'Shinsaibashi-suji shopping street' }
        ]
      },
      {
        titleZh: 'D2 城与夜景',
        titleEn: 'D2 Castle and skyline',
        items: [
          { zh: '大阪城公园与天守阁', en: 'Osaka Castle Park and the main tower' },
          { zh: '梅田商圈逛街', en: 'Shopping around Umeda' },
          { zh: '梅田蓝天大厦空中庭园看夜景', en: 'Night view from the Umeda Sky Building' }
        ]
      },
      {
        titleZh: 'D3 一天外扩：奈良或京都',
        titleEn: 'D3 Day trip: Nara or Kyoto',
        items: [
          { zh: '奈良：东大寺 + 奈良公园喂鹿', en: 'Nara: Todai-ji and the deer park' },
          { zh: '或京都：清水寺 / 伏见稻荷', en: 'Or Kyoto: Kiyomizu-dera and Fushimi Inari' },
          { zh: '晚上回难波吃宵夜', en: 'Back to Namba for a late bite' }
        ]
      }
    ],
    pitfalls: [
      { zh: '黑门市场傍晚就收摊，别把它排在下午。', en: 'Kuromon Market closes down late afternoon; do not schedule it for the afternoon.' },
      { zh: '串炸店「禁止二次蘸酱」，蘸一次就吃。', en: 'Kushikatsu shops forbid double dipping: dip once, then eat.' },
      { zh: '心斋桥人多，随身物品看紧。', en: 'Shinsaibashi is crowded; keep an eye on your belongings.' },
      { zh: '环球影城旺季排队很久，开门前就到。', en: 'Universal Studios queues are long in peak season; arrive before opening.' }
    ],
    budgetLow: 700,
    budgetHigh: 1300,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票，也不含环球影城门票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and local transport; excludes flights and theme-park tickets.',
    booking: [
      { zh: '环球影城门票与快速券提前买，旺季常售罄。', en: 'Buy Universal Studios tickets and express passes ahead; peak days sell out.' },
      { zh: '大阪城天守阁旺季要排队，早场人少。', en: 'The castle tower queues in peak season; early slots are quieter.' },
      { zh: '蟹道乐这类热门店先订位。', en: 'Book popular restaurants such as kani restaurants in advance.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以官方为准）', en: 'Passport and entry documents (check official rules)' },
      { zh: 'A 型两脚扁插转换头（日本 100V）', en: 'Type A two-flat-pin plug adapter (Japan is 100V)' },
      { zh: '交通卡（ICOCA 等）或手机钱包', en: 'Transit card (ICOCA or similar) or mobile wallet' },
      { zh: '舒服的鞋：一天步行量不小', en: 'Comfortable shoes; you will walk a lot' }
    ],
    practical: [
      { zh: '电压 100V，A 型两脚扁插', en: '100V, type A two-flat-pin sockets' },
      { zh: '货币：日元 JPY', en: 'Currency: Japanese yen (JPY)' }
    ],
    extraDayZh: '多一天：神户（北野异人馆 + 神户港）或和歌山，都是当日往返。',
    extraDayEn: 'With an extra day: Kobe (Kitano district and the harbour) or Wakayama, both as day trips.',
    checkedAt: '2026-12-10'
  },
  {
    id: 'seoul',
    cityEn: 'Seoul',
    country: 'KR',
    cityZh: '首尔',
    countryZh: '韩国',
    countryEn: 'South Korea',
    oneLineZh: '三天按「宫 → 市集 → 江南」分区走，地铁比打车快；换钱在明洞、南大门通常比机场划算。',
    oneLineEn:
      'Three days by district: palaces, then markets, then Gangnam. The metro beats taxis, and money changers in Myeongdong or Namdaemun usually beat the airport.',
    days: [
      {
        titleZh: 'D1 宫与老城',
        titleEn: 'D1 Palaces and the old town',
        items: [
          { zh: '景福宫 + 守门将换岗', en: 'Gyeongbokgung Palace and the guard-changing ceremony' },
          { zh: '北村韩屋村（居民区，注意时段）', en: 'Bukchon Hanok Village (a residential area; respect the visiting hours)' },
          { zh: '仁寺洞喝茶、逛小店', en: 'Tea and small shops in Insadong' }
        ]
      },
      {
        titleZh: 'D2 市集与塔',
        titleEn: 'D2 Markets and the tower',
        items: [
          { zh: '明洞逛街', en: 'Shopping in Myeongdong' },
          { zh: '南大门市场吃小吃、买伴手礼', en: 'Namdaemun Market for snacks and souvenirs' },
          { zh: 'N 首尔塔看夜景（缆车要排）', en: 'N Seoul Tower at night (expect a cable-car queue)' }
        ]
      },
      {
        titleZh: 'D3 年轻与江南',
        titleEn: 'D3 Youth districts and Gangnam',
        items: [
          { zh: '弘大：街头表演与独立小店', en: 'Hongdae: street performances and independent shops' },
          { zh: '江南 COEX 星空图书馆', en: 'Starfield Library at COEX in Gangnam' },
          { zh: '汉江公园骑车收尾', en: 'Finish with cycling in a Han River park' }
        ]
      }
    ],
    pitfalls: [
      { zh: '景福宫周二闭馆，排行程前先查开放日。', en: 'Gyeongbokgung is closed on Tuesdays; check opening days first.' },
      { zh: '北村是居民区，只在允许的时段进入，别大声喧哗。', en: 'Bukchon is a residential area: visit only within allowed hours and keep quiet.' },
      { zh: '地铁末班车约在午夜，夜间打车有深夜加价。', en: 'The metro stops around midnight and taxis charge a late-night surcharge.' },
      { zh: '明洞换钱所汇率通常比机场好，但只收现金。', en: 'Money changers in Myeongdong usually beat the airport, but take cash.' }
    ],
    budgetLow: 600,
    budgetHigh: 1200,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票。周末与樱花季住宿上浮。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and local transport; flights excluded. Weekends and blossom season cost more.',
    booking: [
      { zh: '景福宫、昌德宫的开放日与换岗时间查官网。', en: 'Check official sites for palace opening days and ceremony times.' },
      { zh: '热门烤肉、咖啡店周末要排队，尽量错峰。', en: 'Popular barbecue and cafe spots queue at weekends; go off-peak.' },
      { zh: 'N 首尔塔缆车旺季排长队，预留时间。', en: 'The N Seoul Tower cable car queues in peak season; allow extra time.' }
    ],
    packing: [
      { zh: '护照与入境许可（签证等要求以使领馆与官方公告为准）', en: 'Passport and entry permission (visa rules: check the embassy and official notices)' },
      { zh: 'C/F 型圆脚插头转换器（韩国 220V）', en: 'Type C or F round-pin adapter (Korea is 220V)' },
      { zh: 'T-money 交通卡', en: 'T-money transit card' },
      { zh: '保湿用品：冬季室内暖气很干', en: 'Moisturiser; winter indoor heating is very dry' }
    ],
    practical: [
      { zh: '电压 220V，C/F 型圆脚插头', en: '220V, type C and F round-pin sockets' },
      { zh: '货币：韩元 KRW', en: 'Currency: Korean won (KRW)' }
    ],
    extraDayZh: '多一天：南怡岛一日游，或坐高铁去釜山（车程约 2.5 小时，当日往返偏赶）。',
    extraDayEn: 'With an extra day: a Nami Island day trip, or the high-speed train to Busan (about 2.5 hours; a same-day return is tight).',
    checkedAt: '2026-12-10'
  },
  {
    id: 'bangkok',
    cityEn: 'Bangkok',
    country: 'TH',
    cityZh: '曼谷',
    countryZh: '泰国',
    countryEn: 'Thailand',
    oneLineZh: '别把寺庙、市集、河岸塞进同一天 —— 会堵在路上；按 BTS/MRT 沿线分区，晚上留给夜市。',
    oneLineEn:
      'Do not cram temples, markets and the riverside into one day: you will sit in traffic. Plan by BTS or MRT line and keep evenings for night markets.',
    days: [
      {
        titleZh: 'D1 河与寺庙',
        titleEn: 'D1 River and temples',
        items: [
          { zh: '大皇宫 + 玉佛寺（一早去避热）', en: 'Grand Palace and Wat Phra Kaew early, before the heat' },
          { zh: '卧佛寺', en: 'Wat Pho' },
          { zh: '郑王庙（摆渡过河）', en: 'Wat Arun, reached by ferry across the river' }
        ]
      },
      {
        titleZh: 'D2 市集与商圈',
        titleEn: 'D2 Markets and malls',
        items: [
          { zh: '恰图恰周末市集（只在周末开）', en: 'Chatuchak Weekend Market (weekends only)' },
          { zh: '暹罗商圈逛街避暑', en: 'Siam malls to shop and cool off' },
          { zh: '河滨夜市吃晚饭', en: 'Dinner at a riverside night market' }
        ]
      },
      {
        titleZh: 'D3 城外一日',
        titleEn: 'D3 A day outside the city',
        items: [
          { zh: '大城（Ayutthaya）遗迹一日游', en: 'Ayutthaya ruins as a day trip' },
          { zh: '或水上市场半日（车程较远）', en: 'Or a floating-market half day (a long drive)' },
          { zh: '晚上回市区做泰式按摩', en: 'Back in town for a Thai massage' }
        ]
      }
    ],
    pitfalls: [
      { zh: '大皇宫有着装要求：过膝长裤/长裙、遮肩，不合规会被拦。', en: 'The Grand Palace has a dress code: trousers or skirts below the knee and covered shoulders.' },
      { zh: 'tuk-tuk 和出租先谈好价，或坚持打表。', en: 'Agree the fare before boarding a tuk-tuk or taxi, or insist on the meter.' },
      { zh: '水上市场离市区 1.5 小时以上，别和市区行程排同半天。', en: 'Floating markets are 1.5 hours or more out; do not pair them with a city morning.' },
      { zh: '雨季（约 5–10 月）午后常有阵雨，随身带伞。', en: 'In the rainy season (roughly May to October) afternoon showers are common; carry an umbrella.' }
    ],
    budgetLow: 400,
    budgetHigh: 900,
    budgetNoteZh: '中档住宿 + 街边与商场餐厅 + 市内交通；不含机票。',
    budgetNoteEn: 'Mid-range hotel, street food and mall restaurants plus local transport; flights excluded.',
    booking: [
      { zh: '大皇宫门票现场或官网买，本页不写价格。', en: 'Buy Grand Palace tickets on site or on the official site; no prices are quoted here.' },
      { zh: '大城包车或一日游提前一天谈好。', en: 'Arrange an Ayutthaya car or tour a day ahead.' },
      { zh: '热门餐厅和河景座位先订。', en: 'Book popular restaurants and riverside tables in advance.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official notices)' },
      { zh: 'A/B/C 型插座（泰国 220V，多数两脚扁插可直接用）', en: 'Type A, B or C sockets (Thailand is 220V; most flat two-pin plugs work)' },
      { zh: '防晒与驱蚊用品', en: 'Sunscreen and mosquito repellent' },
      { zh: '进寺庙用的长裤或披肩', en: 'Long trousers or a shoulder cover for temples' }
    ],
    practical: [
      { zh: '电压 220V，A/B/C 型插座', en: '220V, type A, B and C sockets' },
      { zh: '货币：泰铢 THB', en: 'Currency: Thai baht (THB)' }
    ],
    extraDayZh: '多一天：大城遗迹（若没排进 D3），或华欣海边住一晚。',
    extraDayEn: 'With an extra day: Ayutthaya if you skipped it, or an overnight in Hua Hin by the sea.',
    checkedAt: '2026-12-10'
  },
  {
    id: 'singapore',
    cityEn: 'Singapore',
    country: 'SG',
    cityZh: '新加坡',
    countryZh: '新加坡',
    countryEn: 'Singapore',
    oneLineZh: '三天够用：市区一天、圣淘沙一天、动物园或植物园半天，地铁 + 步行能覆盖大部分。',
    oneLineEn:
      'Three days is enough: one day downtown, one on Sentosa, half a day for the zoo or botanic gardens. The metro plus walking covers most of it.',
    days: [
      {
        titleZh: 'D1 滨海湾',
        titleEn: 'D1 Marina Bay',
        items: [
          { zh: '鱼尾狮公园', en: 'Merlion Park' },
          { zh: '滨海湾花园（温室）', en: 'Gardens by the Bay conservatories' },
          { zh: '老巴刹吃晚餐', en: 'Dinner at Lau Pa Sat' }
        ]
      },
      {
        titleZh: 'D2 圣淘沙',
        titleEn: 'D2 Sentosa',
        items: [
          { zh: '环球影城或 S.E.A. 海洋馆', en: 'Universal Studios or the S.E.A. Aquarium' },
          { zh: '西乐索海滩', en: 'Siloso Beach' },
          { zh: '晚上回市区吃夜宵', en: 'Back downtown for a late supper' }
        ]
      },
      {
        titleZh: 'D3 多元街区与夜间动物园',
        titleEn: 'D3 Heritage districts and the night safari',
        items: [
          { zh: '牛车水（佛牙寺、麦士威熟食中心）', en: 'Chinatown: Buddha Tooth Relic Temple and Maxwell Food Centre' },
          { zh: '小印度 + 甘榜格南', en: 'Little India and Kampong Glam' },
          { zh: '夜间动物园（时段票）', en: 'Night Safari (timed entry)' }
        ]
      }
    ],
    pitfalls: [
      { zh: '地铁和公交上禁食禁水，违者会被罚款。', en: 'Eating or drinking on the MRT and buses is fined.' },
      { zh: '口香糖不允许售卖，别带。', en: 'Chewing gum is not sold here; do not bring it.' },
      { zh: '午后常有阵雨，行程留室内备选。', en: 'Afternoon showers are common; keep an indoor backup.' },
      { zh: '环球影城与滨海湾花园旺季排队久，尽量开门就到。', en: 'Universal Studios and the conservatories queue in peak season; arrive at opening.' }
    ],
    budgetLow: 900,
    budgetHigh: 1600,
    budgetNoteZh: '中档住宿 + 熟食中心与小餐馆 + 地铁；不含机票与主题乐园门票。',
    budgetNoteEn: 'Mid-range hotel, hawker centres and small restaurants plus the metro; excludes flights and theme-park tickets.',
    booking: [
      { zh: '环球影城、滨海湾花园温室建议提前买票。', en: 'Buy Universal Studios and conservatory tickets ahead.' },
      { zh: '夜间动物园按入园时段售票，先选好时间。', en: 'Night Safari sells timed entry; pick a slot first.' },
      { zh: '热门餐厅周末要订位。', en: 'Book popular restaurants at weekends.' }
    ],
    packing: [
      { zh: '护照与入境卡（要求以官方为准）', en: 'Passport and arrival card (check official rules)' },
      { zh: 'G 型三脚方插转换头（新加坡 230V）', en: 'Type G three-square-pin adapter (Singapore is 230V)' },
      { zh: '防晒与折叠伞', en: 'Sunscreen and a folding umbrella' },
      { zh: '支持闪付的银行卡或交通卡', en: 'Contactless bank card or a transit card' }
    ],
    practical: [
      { zh: '电压 230V，G 型三脚方插', en: '230V, type G three-square-pin sockets' },
      { zh: '货币：新加坡元 SGD', en: 'Currency: Singapore dollar (SGD)' }
    ],
    extraDayZh: '多一天：乌敏岛骑车，或过关去新山（马来西亚）当日往返。',
    extraDayEn: 'With an extra day: cycle Pulau Ubin, or cross to Johor Bahru in Malaysia for the day.',
    checkedAt: '2026-12-10'
  }
];

const NOTE_BY_ID = new Map(TRAVEL_CITY_NOTES.map((n) => [n.id, n]));
const NOTE_BY_CITY = new Map(TRAVEL_CITY_NOTES.map((n) => [`${n.cityEn.toLowerCase()}|${n.country}`, n]));

/** 城市 → 笔记 id（只有这 5 个城市有；其余为 null ⇒ 页面显示「攻略待补」）。 */
export function noteIdForCity(cityEn: string, country: string): string | null {
  const hit = NOTE_BY_CITY.get(`${String(cityEn || '').toLowerCase()}|${country}`);
  return hit ? hit.id : null;
}

export function noteById(id: string | null | undefined): TravelNote | null {
  if (!id) return null;
  return NOTE_BY_ID.get(id) ?? null;
}

/** 城市对应的笔记（城市表里没有 noteId 时再按英文名 + 国家兜底一次）。 */
export function noteForCity(city: TravelCity | null | undefined): TravelNote | null {
  if (!city) return null;
  return noteById(city.noteId) ?? (NOTE_BY_CITY.get(`${city.en.toLowerCase()}|${city.country}`) ?? null);
}

/** 笔记覆盖的城市数（门禁用来钉「至少 5 个境外城市有攻略」）。 */
export const TRAVEL_NOTE_CITY_COUNT = TRAVEL_CITY_NOTES.length;

/** 笔记里出现过的所有中文串（门禁用：查有没有编造的签证/票价/航班号字段）。 */
export function noteTexts(): string[] {
  const out: string[] = [];
  for (const n of TRAVEL_CITY_NOTES) {
    out.push(n.oneLineZh, n.oneLineEn, n.extraDayZh, n.extraDayEn, n.budgetNoteZh, n.budgetNoteEn);
    for (const d of n.days) {
      out.push(d.titleZh, d.titleEn);
      for (const i of d.items) out.push(i.zh, i.en);
    }
    for (const list of [n.pitfalls, n.booking, n.packing, n.practical]) {
      for (const i of list) out.push(i.zh, i.en);
    }
  }
  return out;
}
