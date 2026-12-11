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
 *     写成「以官网为准」。门禁 A40/A43 会抓「塞回去」的字段。
 *   · 笔记正文里**不许出现签证结论**（免签/落地签/电子签）。签证是单独的结构化字段
 *     `visa`（见 travelVisa.ts）：三态 + 停留天数 + 核对于 + 来源。正文只写
 *     「要求以使领馆与官方公告为准」这种不下结论的提醒。
 *   · 2026-12-10：从 5 城扩到 18 城（日韩东南亚主要城市 + 欧洲热门城市）。
 *     没写笔记的境外城市仍显示「攻略待补」，不拿通用模板冒充。
 *
 * 校对时点：2026-12-10。改动任何一条事实都要同步改 checkedAt（页面上会显示）。
 */
import type { TravelCity } from './travelCities';
import { COUNTRY_VISA, type TravelVisa } from './travelVisa';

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
  /** 签证（中国普通护照）；null = 没有可确认的官方页面 ⇒ 页面写「需自行核实」 */
  visa: TravelVisa | null;
  checkedAt: string;
}

const JP = COUNTRY_VISA.JP;
const KR = COUNTRY_VISA.KR;
const TH = COUNTRY_VISA.TH;
const SG = COUNTRY_VISA.SG;
const VN = COUNTRY_VISA.VN;
const FR = COUNTRY_VISA.FR;
const IT = COUNTRY_VISA.IT;
const ES = COUNTRY_VISA.ES;
const GB = COUNTRY_VISA.GB;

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
    visa: JP,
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
      { zh: '蟹道乐这类热门店先订位。', en: 'Book popular restaurants such as crab restaurants in advance.' }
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
    visa: JP,
    checkedAt: '2026-12-10'
  },
  {
    id: 'kyoto',
    cityEn: 'Kyoto',
    country: 'JP',
    cityZh: '京都',
    countryZh: '日本',
    countryEn: 'Japan',
    oneLineZh: '京都按「东山—岚山—伏见宇治」三天分区，巴士比地铁好用；热门寺庙开门就去，九点后全是团。',
    oneLineEn:
      'Split Kyoto into east, Arashiyama and Fushimi-Uji. Buses beat the subway, and the famous temples are best at opening time before the tour groups.',
    days: [
      {
        titleZh: 'D1 东山：清水寺到祇园',
        titleEn: 'D1 East: Kiyomizu-dera to Gion',
        items: [
          { zh: '清水寺（开门即到，舞台在山上）', en: 'Kiyomizu-dera at opening; the stage sits on the hillside' },
          { zh: '二年坂 · 三年坂 · 八坂神社', en: 'Ninenzaka, Sannenzaka and Yasaka Shrine' },
          { zh: '祇园花见小路（居民区，安静走）', en: 'Gion and Hanamikoji (a residential area; walk quietly)' }
        ]
      },
      {
        titleZh: 'D2 岚山：竹林与渡月桥',
        titleEn: 'D2 Arashiyama: bamboo grove and Togetsukyo',
        items: [
          { zh: '竹林小径（八点前几乎没人）', en: 'Bamboo grove before eight, when it is nearly empty' },
          { zh: '天龙寺庭园', en: 'Tenryu-ji garden' },
          { zh: '渡月桥 + 保津川边散步', en: 'Togetsukyo Bridge and a walk along the Hozu river' }
        ]
      },
      {
        titleZh: 'D3 伏见与宇治',
        titleEn: 'D3 Fushimi and Uji',
        items: [
          { zh: '伏见稻荷：千本鸟居，往上爬 30 分钟人就少了', en: 'Fushimi Inari: climb past the thousand gates for 30 minutes and the crowd thins' },
          { zh: '宇治平等院凤凰堂', en: 'Byodo-in Phoenix Hall in Uji' },
          { zh: '宇治桥通喝抹茶再回京都', en: 'Matcha on Ujibashi-dori before heading back' }
        ]
      }
    ],
    pitfalls: [
      { zh: '巴士比地铁覆盖广但很挤，行李多就别挤巴士。', en: 'Buses reach more places but get crowded; skip them with luggage.' },
      { zh: '祇园是居民区，不要追着艺伎拍照，部分小巷禁止拍摄。', en: 'Gion is residential: do not chase geiko for photos, and some lanes ban photography.' },
      { zh: '多数寺庙下午四五点就关门，一天最多排两座大山头。', en: 'Most temples close by late afternoon; plan at most two major sites a day.' },
      { zh: '樱花季与红叶季住宿价格翻倍，至少提前三个月订。', en: 'Lodging doubles in blossom and autumn-leaf seasons; book at least three months ahead.' }
    ],
    budgetLow: 900,
    budgetHigh: 1700,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 巴士/地铁；不含机票。樱花与红叶季住宿上浮明显。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; flights excluded. Blossom and autumn seasons cost much more.',
    booking: [
      { zh: '西芳寺（苔寺）要提前预约，名额少。', en: 'Saiho-ji (the moss temple) needs an advance reservation; slots are limited.' },
      { zh: '桂离宫需提前申请参观。', en: 'Katsura Imperial Villa requires an advance visit application.' },
      { zh: '怀石料理与热门咖啡馆要订位。', en: 'Book kaiseki restaurants and popular cafes.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official rules)' },
      { zh: 'A 型两脚扁插转换头（日本 100V）', en: 'Type A two-flat-pin plug adapter (Japan is 100V)' },
      { zh: '好走的鞋：坡道和石阶多', en: 'Walking shoes; there are slopes and stone steps everywhere' },
      { zh: '现金：小店与寺院朱印多收现金', en: 'Cash: small shops and temple stamps often take cash only' }
    ],
    practical: [
      { zh: '电压 100V，A 型两脚扁插', en: '100V, type A two-flat-pin sockets' },
      { zh: '货币：日元 JPY', en: 'Currency: Japanese yen (JPY)' }
    ],
    extraDayZh: '多一天：奈良（东大寺 + 春日大社）或大阪，电车都在一小时内。',
    extraDayEn: 'With an extra day: Nara (Todai-ji and Kasuga Taisha) or Osaka, both within an hour by train.',
    visa: JP,
    checkedAt: '2026-12-10'
  },
  {
    id: 'sapporo',
    cityEn: 'Sapporo',
    country: 'JP',
    cityZh: '札幌',
    countryZh: '日本',
    countryEn: 'Japan',
    oneLineZh: '札幌两天市区 + 一天小樽刚好；冬天把室内外交替排，别在雪地里连走四小时。',
    oneLineEn:
      'Two days in Sapporo plus one in Otaru is the right shape. In winter, alternate indoor and outdoor stops instead of walking in snow for hours.',
    days: [
      {
        titleZh: 'D1 大通与薄野',
        titleEn: 'D1 Odori and Susukino',
        items: [
          { zh: '大通公园 + 札幌电视塔', en: 'Odori Park and the Sapporo TV Tower' },
          { zh: '二条市场或场外市场吃海鲜', en: 'Seafood at Nijo Market or the Jogai Market' },
          { zh: '薄野拉面横丁收尾', en: 'Finish at the Susukino ramen alley' }
        ]
      },
      {
        titleZh: 'D2 神宫与夜景',
        titleEn: 'D2 Shrine and night view',
        items: [
          { zh: '圆山公园 + 北海道神宫', en: 'Maruyama Park and Hokkaido Shrine' },
          { zh: '白色恋人公园（室内，适合下雪天）', en: 'Shiroi Koibito Park (indoors, good on snowy days)' },
          { zh: '藻岩山缆车看夜景', en: 'Mt. Moiwa ropeway for the night view' }
        ]
      },
      {
        titleZh: 'D3 小樽一日',
        titleEn: 'D3 A day in Otaru',
        items: [
          { zh: '小樽运河（早上光线好）', en: 'Otaru Canal in the morning light' },
          { zh: '堺町通：哨子馆与甜品店', en: 'Sakaimachi street: glass workshops and sweets' },
          { zh: '天狗山看海或回札幌吃汤咖喱', en: 'Mt. Tengu for the sea view, or back to Sapporo for soup curry' }
        ]
      }
    ],
    pitfalls: [
      { zh: '冬天路面结冰，普通运动鞋会滑，备防滑鞋套。', en: 'Winter pavements ice over; ordinary sneakers slip, so bring traction cleats.' },
      { zh: '2 月雪祭期间住宿紧张，价格也最高。', en: 'February snow-festival week is the tightest and priciest time for hotels.' },
      { zh: '场外市场下午陆续收摊，海鲜饭要上午吃。', en: 'The outer market winds down in the afternoon; go in the morning for seafood.' },
      { zh: '夏季白天热、早晚凉，外套要带。', en: 'Summer days are warm but evenings cool; bring a jacket.' }
    ],
    budgetLow: 700,
    budgetHigh: 1300,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票。雪祭与滑雪季上浮。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; flights excluded. Snow festival and ski season cost more.',
    booking: [
      { zh: '雪祭期间的住宿与机票尽早订。', en: 'Book hotels and flights early for the snow festival.' },
      { zh: '小樽的观光列车与运河游船提前订。', en: 'Book the Otaru sightseeing train and canal cruise ahead.' },
      { zh: '热门汤咖喱与成吉思汗烤肉要排队，错峰去。', en: 'Popular soup-curry and lamb-barbecue spots queue; go off-peak.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official rules)' },
      { zh: '防滑鞋套 + 保暖内衣（冬季）', en: 'Traction cleats and thermal layers in winter' },
      { zh: 'A 型两脚扁插转换头（日本 100V）', en: 'Type A two-flat-pin plug adapter (Japan is 100V)' },
      { zh: '润唇膏与护手霜：室内暖气很干', en: 'Lip balm and hand cream; indoor heating is very dry' }
    ],
    practical: [
      { zh: '电压 100V，A 型两脚扁插', en: '100V, type A two-flat-pin sockets' },
      { zh: '货币：日元 JPY', en: 'Currency: Japanese yen (JPY)' }
    ],
    extraDayZh: '多一天：定山溪温泉住一晚，或夏天去富良野看花田。',
    extraDayEn: 'With an extra day: an overnight onsen stay at Jozankei, or Furano flower fields in summer.',
    visa: JP,
    checkedAt: '2026-12-10'
  },
  {
    id: 'fukuoka',
    cityEn: 'Fukuoka',
    country: 'JP',
    cityZh: '福冈',
    countryZh: '日本',
    countryEn: 'Japan',
    oneLineZh: '福冈机场到博多只有两站地铁，最适合当九州中转：一天市区、一天太宰府、半天门司港或糸岛。',
    oneLineEn:
      'Fukuoka airport is two metro stops from Hakata, which makes it the best Kyushu base: one day downtown, one in Dazaifu, half a day in Mojiko or Itoshima.',
    days: [
      {
        titleZh: 'D1 博多与天神',
        titleEn: 'D1 Hakata and Tenjin',
        items: [
          { zh: '栉田神社（博多祇园山笠的主社）', en: 'Kushida Shrine, home of the Hakata Gion Yamakasa festival' },
          { zh: '博多运河城或天神地下街', en: 'Canal City Hakata or the Tenjin underground mall' },
          { zh: '晚上找屋台吃拉面与关东煮', en: 'Yatai food stalls at night for ramen and oden' }
        ]
      },
      {
        titleZh: 'D2 太宰府',
        titleEn: 'D2 Dazaifu',
        items: [
          { zh: '太宰府天满宫（考试季人很多）', en: 'Dazaifu Tenmangu (busy in exam season)' },
          { zh: '九州国立博物馆', en: 'Kyushu National Museum' },
          { zh: '表参道吃梅枝饼', en: 'Umegae-mochi along the approach' }
        ]
      },
      {
        titleZh: 'D3 门司港或糸岛',
        titleEn: 'D3 Mojiko or Itoshima',
        items: [
          { zh: '门司港怀旧区 + 关门海峡', en: 'Mojiko retro district and the Kanmon strait' },
          { zh: '或糸岛海岸：樱井二见浦与海边咖啡', en: 'Or the Itoshima coast: Sakurai Futamigaura and seaside cafes' },
          { zh: '回市区吃水炊鸡收尾', en: 'Back in town for mizutaki chicken hotpot' }
        ]
      }
    ],
    pitfalls: [
      { zh: '屋台多在晚上开、座位少，人多就换一家。', en: 'Yatai open at night with few seats; move on if it is full.' },
      { zh: '地铁只有两条线，去太宰府要换巴士或私铁。', en: 'The subway has only two lines; Dazaifu needs a bus or private railway.' },
      { zh: '太宰府周末与考试季非常挤。', en: 'Dazaifu is packed at weekends and in exam season.' },
      { zh: '夏天闷热，中午安排室内。', en: 'Summers are hot and humid; keep midday indoors.' }
    ],
    budgetLow: 600,
    budgetHigh: 1100,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; flights excluded.',
    booking: [
      { zh: '屋台热门摊要等位，早一点去。', en: 'Popular yatai need a wait; go early.' },
      { zh: '九州国立博物馆特展按日售票。', en: 'Kyushu National Museum special exhibitions sell by date.' },
      { zh: '周末酒店涨价，提前订。', en: 'Weekend hotels cost more; book ahead.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official rules)' },
      { zh: 'A 型两脚扁插转换头（日本 100V）', en: 'Type A two-flat-pin plug adapter (Japan is 100V)' },
      { zh: '现金：屋台多不收卡', en: 'Cash: many yatai do not take cards' },
      { zh: '折叠伞', en: 'A folding umbrella' }
    ],
    practical: [
      { zh: '电压 100V，A 型两脚扁插', en: '100V, type A two-flat-pin sockets' },
      { zh: '货币：日元 JPY', en: 'Currency: Japanese yen (JPY)' }
    ],
    extraDayZh: '多一天：由布院或别府温泉，特急约两小时。',
    extraDayEn: 'With an extra day: Yufuin or Beppu onsen, about two hours by limited express.',
    visa: JP,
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
      { zh: '护照与入境许可（要求以使领馆与官方公告为准）', en: 'Passport and entry permission (check the embassy and official notices)' },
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
    visa: KR,
    checkedAt: '2026-12-10'
  },
  {
    id: 'busan',
    cityEn: 'Busan',
    country: 'KR',
    cityZh: '釜山',
    countryZh: '韩国',
    countryEn: 'South Korea',
    oneLineZh: '釜山按「海云台—南浦影岛—东线寺庙」三天走，地铁加公交够用；甘川和海边别排同半天。',
    oneLineEn:
      'Three days in Busan: Haeundae, then Nampo and Yeongdo, then the eastern temples. Metro plus buses cover it; do not pair Gamcheon with a beach in one half-day.',
    days: [
      {
        titleZh: 'D1 海云台与广安里',
        titleEn: 'D1 Haeundae and Gwangalli',
        items: [
          { zh: '海云台海水浴场 + 冬柏岛', en: 'Haeundae beach and Dongbaek island' },
          { zh: 'APEC 世峰楼看海', en: 'APEC Nurimaru House for the sea view' },
          { zh: '广安里大桥夜景', en: 'Gwangalli bridge at night' }
        ]
      },
      {
        titleZh: 'D2 南浦与影岛',
        titleEn: 'D2 Nampo and Yeongdo',
        items: [
          { zh: '甘川文化村（早上人少）', en: 'Gamcheon Culture Village early, before the crowds' },
          { zh: '札嘎其市场吃海鲜（先问价）', en: 'Jagalchi Market for seafood (ask prices first)' },
          { zh: '太宗台或白险滩海岸步道', en: 'Taejongdae or the Huinnyeoul coastal walk' }
        ]
      },
      {
        titleZh: 'D3 东线寺庙与温泉',
        titleEn: 'D3 Eastern temples and hot springs',
        items: [
          { zh: '海东龙宫寺（建在海边）', en: 'Haedong Yonggungsa, a temple right on the coast' },
          { zh: '五六岛天空步道', en: 'Oryukdo skywalk' },
          { zh: '回釜山站周边泡温泉或吃猪肉汤饭', en: 'Back near Busan Station for a hot spring or pork soup rice' }
        ]
      }
    ],
    pitfalls: [
      { zh: '甘川在山上，坡多台阶多，穿好走的鞋。', en: 'Gamcheon is on a hill with steps; wear shoes you can walk in.' },
      { zh: '札嘎其市场先问价再点，按份卖不是按人。', en: 'At Jagalchi, ask the price first; seafood is sold by portion, not per person.' },
      { zh: '夏季海滩人挤，遮阳伞位要收费。', en: 'Beaches are packed in summer and umbrella spots are charged.' },
      { zh: '地铁末班车约在午夜，夜间行程先查回程。', en: 'The metro stops around midnight; check your return before a late night.' }
    ],
    budgetLow: 500,
    budgetHigh: 1000,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票。夏季海滩季住宿上浮。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; flights excluded. Beach season costs more.',
    booking: [
      { zh: '海云台海景房周末要提前订。', en: 'Book Haeundae sea-view rooms ahead for weekends.' },
      { zh: '甘川热门咖啡馆与观景台要排队。', en: 'Popular Gamcheon cafes and viewpoints have queues.' },
      { zh: '温泉与汗蒸房周末人多，错峰去。', en: 'Hot springs and jjimjilbang are busy at weekends; go off-peak.' }
    ],
    packing: [
      { zh: '护照与入境许可（要求以使领馆与官方公告为准）', en: 'Passport and entry permission (check the embassy and official notices)' },
      { zh: 'C/F 型圆脚插头转换器（韩国 220V）', en: 'Type C or F round-pin adapter (Korea is 220V)' },
      { zh: 'T-money 交通卡', en: 'T-money transit card' },
      { zh: '防晒与帽子（夏季海边）', en: 'Sunscreen and a hat for the summer coast' }
    ],
    practical: [
      { zh: '电压 220V，C/F 型圆脚插头', en: '220V, type C and F round-pin sockets' },
      { zh: '货币：韩元 KRW', en: 'Currency: Korean won (KRW)' }
    ],
    extraDayZh: '多一天：庆州（佛国寺与历史城区），高铁或巴士约半小时到一小时。',
    extraDayEn: 'With an extra day: Gyeongju (Bulguksa and the historic areas), 30-60 minutes by train or bus.',
    visa: KR,
    checkedAt: '2026-12-10'
  },
  {
    id: 'jeju',
    cityEn: 'Jeju',
    country: 'KR',
    cityZh: '济州',
    countryZh: '韩国',
    countryEn: 'South Korea',
    oneLineZh: '济州没有地铁，环岛靠公交、包车或出租车；按「东—南—西」分三天，别每天从市区往返。',
    oneLineEn:
      'Jeju has no metro: get around by bus, a hired car with driver, or taxi. Split the island into east, south and west days instead of returning to town each night.',
    days: [
      {
        titleZh: 'D1 东线：日出峰与牛岛',
        titleEn: 'D1 East: sunrise peak and Udo',
        items: [
          { zh: '城山日出峰（爬上去约 30 分钟）', en: 'Seongsan Ilchulbong (about 30 minutes up)' },
          { zh: '涉地可支海岸', en: 'Seopjikoji coastal walk' },
          { zh: '牛岛环岛（船班看风浪）', en: 'Udo island by ferry (sailings depend on the wind)' }
        ]
      },
      {
        titleZh: 'D2 南线：瀑布与市场',
        titleEn: 'D2 South: waterfalls and a market',
        items: [
          { zh: '正房瀑布（直接落海）', en: 'Jeongbang waterfall, which drops straight into the sea' },
          { zh: '天地渊溪谷', en: 'Cheonjiyeon gorge' },
          { zh: '西归浦每日偶来市场吃晚饭', en: 'Dinner at Seogwipo Maeil Olle Market' }
        ]
      },
      {
        titleZh: 'D3 西线：海边与汉拿山',
        titleEn: 'D3 West: coast and Hallasan',
        items: [
          { zh: '挟才海边与金陵海水浴场', en: 'Hyeopjae and Geumneung beaches' },
          { zh: '汉拿山御里牧或灵室路线（半日）', en: 'Hallasan via Eorimok or Yeongsil (half a day)' },
          { zh: '涯月海岸公路喝咖啡看日落', en: 'Aewol coastal road for coffee and sunset' }
        ]
      }
    ],
    pitfalls: [
      { zh: '中国驾照在韩国不能直接租车（需国际驾照），别按自驾规划。', en: 'A Chinese licence cannot be used to rent a car in Korea (an international permit is required), so do not plan on self-driving.' },
      { zh: '公交班次比首尔少很多，出门前先查时刻。', en: 'Buses are far less frequent than in Seoul; check timetables before leaving.' },
      { zh: '牛岛船班受风浪影响，风大就改行程。', en: 'Udo ferries are weather-dependent; change plans when it is windy.' },
      { zh: '汉拿山天气变化快，带防风外套与雨具。', en: 'Hallasan weather changes fast; bring a windproof layer and rain gear.' }
    ],
    budgetLow: 600,
    budgetHigh: 1200,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 公交/包车分摊；不含机票。夏季与油菜花季上浮。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and shared car or bus costs; flights excluded. Summer and canola season cost more.',
    booking: [
      { zh: '包车或一日游提前一天确认。', en: 'Confirm a hired car or day tour a day ahead.' },
      { zh: '牛岛船票现场买，旺季早班次先到先得。', en: 'Udo ferry tickets are bought on site; early sailings go first in peak season.' },
      { zh: '海边民宿旺季要提前订。', en: 'Book coastal guesthouses ahead in peak season.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official rules)' },
      { zh: 'C/F 型圆脚插头转换器（韩国 220V）', en: 'Type C or F round-pin adapter (Korea is 220V)' },
      { zh: '防风外套：海边风大', en: 'A windproof jacket; the coast is windy' },
      { zh: '现金：市场小摊常用', en: 'Cash: market stalls often need it' }
    ],
    practical: [
      { zh: '电压 220V，C/F 型圆脚插头', en: '220V, type C and F round-pin sockets' },
      { zh: '货币：韩元 KRW', en: 'Currency: Korean won (KRW)' }
    ],
    extraDayZh: '多一天：山君不离火山口或 ECO Land 小火车，适合带小孩。',
    extraDayEn: 'With an extra day: the Sangumburi crater or the ECO Land forest train, both good with children.',
    // 济州岛有单独的入境安排，本模型的「中国普通护照」结论不覆盖它 ⇒ 宁可写需自行核实。
    visa: null,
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
    visa: TH,
    checkedAt: '2026-12-10'
  },
  {
    id: 'chiang-mai',
    cityEn: 'Chiang Mai',
    country: 'TH',
    cityZh: '清迈',
    countryZh: '泰国',
    countryEn: 'Thailand',
    oneLineZh: '清迈把「古城—素贴山—城外」分三天，上午出门、午后避热；周末夜市比平日值得逛。',
    oneLineEn:
      'Three days in Chiang Mai: old city, Doi Suthep, then the countryside. Go out in the morning, rest through the heat, and keep the weekend market for the weekend.',
    days: [
      {
        titleZh: 'D1 古城',
        titleEn: 'D1 The old city',
        items: [
          { zh: '塔佩门 + 护城河边走一圈', en: 'Tha Phae Gate and a walk along the moat' },
          { zh: '帕辛寺与契迪龙寺', en: 'Wat Phra Singh and Wat Chedi Luang' },
          { zh: '周日夜市（周日才开）', en: 'Sunday Walking Street (Sundays only)' }
        ]
      },
      {
        titleZh: 'D2 素贴山与宁曼',
        titleEn: 'D2 Doi Suthep and Nimman',
        items: [
          { zh: '双龙寺（306 级台阶或缆车）', en: 'Wat Phra That Doi Suthep (306 steps or the funicular)' },
          { zh: '蒲屏皇宫花园', en: 'Phuping Palace gardens' },
          { zh: '宁曼路喝咖啡、逛小店', en: 'Coffee and small shops around Nimman Road' }
        ]
      },
      {
        titleZh: 'D3 城外',
        titleEn: 'D3 Outside the city',
        items: [
          { zh: '大象保护营（不骑象，喂食与洗澡）', en: 'An elephant sanctuary (no riding: feeding and bathing)' },
          { zh: '湄林或湄登山谷', en: 'Mae Rim or Mae Taeng valley' },
          { zh: '夜间动物园', en: 'Chiang Mai Night Safari' }
        ]
      }
    ],
    pitfalls: [
      { zh: '2–4 月烧山季空气差，敏感人群避开。', en: 'Burning season (roughly February to April) brings poor air; sensitive travellers should avoid it.' },
      { zh: '红色双条车先谈价再上车。', en: 'Agree the fare with the red songthaew before you get in.' },
      { zh: '进寺庙要遮肩过膝。', en: 'Cover shoulders and knees inside temples.' },
      { zh: '周末夜市人多，随身物品看紧。', en: 'Weekend markets are crowded; watch your belongings.' }
    ],
    budgetLow: 400,
    budgetHigh: 800,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票，也不含大象营费用。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; excludes flights and sanctuary fees.',
    booking: [
      { zh: '大象保护营选正规营地并提前订。', en: 'Choose a reputable elephant sanctuary and book ahead.' },
      { zh: '丛林飞跃按场次售票，先选时段。', en: 'Zipline courses sell by time slot; pick one first.' },
      { zh: '热门咖啡馆周末要排队。', en: 'Popular cafes queue at weekends.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official notices)' },
      { zh: '长裤或披肩（进寺庙）', en: 'Long trousers or a shoulder cover for temples' },
      { zh: 'A/B/C 型插座（泰国 220V）', en: 'Type A, B or C sockets (Thailand is 220V)' },
      { zh: '防晒、驱蚊与口罩（烧山季）', en: 'Sunscreen, mosquito repellent and a mask in burning season' }
    ],
    practical: [
      { zh: '电压 220V，A/B/C 型插座', en: '220V, type A, B and C sockets' },
      { zh: '货币：泰铢 THB', en: 'Currency: Thai baht (THB)' }
    ],
    extraDayZh: '多一天：清莱白庙与黑庙一日游（车程较长），或湄登大象营加漂流。',
    extraDayEn: 'With an extra day: the white and black temples in Chiang Rai (a long drive), or Mae Taeng elephants plus rafting.',
    visa: TH,
    checkedAt: '2026-12-10'
  },
  {
    id: 'phuket',
    cityEn: 'Phuket',
    country: 'TH',
    cityZh: '普吉',
    countryZh: '泰国',
    countryEn: 'Thailand',
    oneLineZh: '普吉按「西海岸海滩—老城—离岛」分三天，住哪片就玩哪片，别每天横穿全岛。',
    oneLineEn:
      'Three days in Phuket: west-coast beaches, the old town, then an island. Stay and play in the same area instead of crossing the island daily.',
    days: [
      {
        titleZh: 'D1 芭东与卡伦',
        titleEn: 'D1 Patong and Karon',
        items: [
          { zh: '卡伦海滩或卡塔海滩（人少些）', en: 'Karon or Kata beach (quieter than Patong)' },
          { zh: '观景台看三湾', en: 'A viewpoint over the three bays' },
          { zh: '芭东夜市吃海鲜', en: 'Seafood at the Patong night market' }
        ]
      },
      {
        titleZh: 'D2 普吉老城',
        titleEn: 'D2 Phuket old town',
        items: [
          { zh: '老城彩色骑楼（塔朗路）', en: 'The coloured shophouses along Thalang Road' },
          { zh: '查龙寺', en: 'Wat Chalong' },
          { zh: '大佛或神仙半岛看日落', en: 'The Big Buddha or Promthep Cape for sunset' }
        ]
      },
      {
        titleZh: 'D3 离岛',
        titleEn: 'D3 An island day',
        items: [
          { zh: '皮皮岛一日游（快艇，早出晚归）', en: 'Phi Phi day trip by speedboat, out early and back late' },
          { zh: '或斯米兰群岛（约 10 月到次年 5 月开放）', en: 'Or the Similan islands (open roughly October to May)' },
          { zh: '晚上回芭东做按摩', en: 'Back in Patong for a massage' }
        ]
      }
    ],
    pitfalls: [
      { zh: '雨季（约 5–10 月）出海先看天气与船公司通知。', en: 'In the rainy season (roughly May to October) check the weather and boat operator notices.' },
      { zh: 'tuk-tuk 先谈价，机场到海滩的价差很大。', en: 'Agree tuk-tuk fares first; airport-to-beach prices vary widely.' },
      { zh: '海滩遮阳伞与躺椅收费，先问清。', en: 'Beach umbrellas and loungers are charged; ask before settling in.' },
      { zh: '离岛船程长，晕船的人提前准备。', en: 'Island crossings are long; prepare if you get seasick.' }
    ],
    budgetLow: 500,
    budgetHigh: 1000,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 岛内交通；不含机票与离岛一日游。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and local transport; excludes flights and island tours.',
    booking: [
      { zh: '离岛一日游提前一天订，选含接送的。', en: 'Book island tours a day ahead, with pickup included.' },
      { zh: '机场接送提前订比现场打车稳。', en: 'Pre-book airport transfers rather than hailing at the kerb.' },
      { zh: '旺季海景房要提前订。', en: 'Book sea-view rooms ahead in peak season.' }
    ],
    packing: [
      { zh: '护照与入境材料（要求以使领馆与官方公告为准）', en: 'Passport and entry documents (check the embassy and official notices)' },
      { zh: '防晒与防水袋', en: 'Sunscreen and a waterproof bag' },
      { zh: '浮潜鞋（礁石多）', en: 'Reef shoes; the shallows are rocky' },
      { zh: 'A/B/C 型插座（泰国 220V）', en: 'Type A, B or C sockets (Thailand is 220V)' }
    ],
    practical: [
      { zh: '电压 220V，A/B/C 型插座', en: '220V, type A, B and C sockets' },
      { zh: '货币：泰铢 THB', en: 'Currency: Thai baht (THB)' }
    ],
    extraDayZh: '多一天：攀牙湾皮划艇，或坐船去甲米住一晚。',
    extraDayEn: 'With an extra day: kayaking in Phang Nga Bay, or a boat to Krabi for the night.',
    visa: TH,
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
    visa: SG,
    checkedAt: '2026-12-10'
  },
  {
    id: 'hanoi',
    cityEn: 'Hanoi',
    country: 'VN',
    cityZh: '河内',
    countryZh: '越南',
    countryEn: 'Vietnam',
    oneLineZh: '河内按「还剑湖—巴亭—西湖」三天走，老城步行最合适；过马路保持匀速，别停别退。',
    oneLineEn:
      'Three days in Hanoi: Hoan Kiem, Ba Dinh, then West Lake. The old quarter is best on foot; crossing the road means walking at a steady pace, never stopping.',
    days: [
      {
        titleZh: 'D1 老城与还剑湖',
        titleEn: 'D1 Old quarter and Hoan Kiem',
        items: [
          { zh: '还剑湖与玉山祠（早上散步）', en: 'Hoan Kiem Lake and Ngoc Son Temple in the morning' },
          { zh: '三十六行街逛市集', en: 'The 36 streets market quarter' },
          { zh: '升龙水上木偶戏', en: 'Thang Long water puppet show' }
        ]
      },
      {
        titleZh: 'D2 巴亭与文庙',
        titleEn: 'D2 Ba Dinh and the Temple of Literature',
        items: [
          { zh: '胡志明陵（上午开放，注意闭馆日）', en: 'Ho Chi Minh Mausoleum (mornings; check closed days)' },
          { zh: '文庙国子监', en: 'Temple of Literature' },
          { zh: '火车街咖啡馆（需消费，注意时段）', en: 'Train Street cafes (buy something, mind the access hours)' }
        ]
      },
      {
        titleZh: 'D3 西湖',
        titleEn: 'D3 West Lake',
        items: [
          { zh: '镇国寺（西湖边最老的寺）', en: 'Tran Quoc Pagoda, the oldest temple on West Lake' },
          { zh: '西湖边骑车或散步', en: 'Cycle or walk around West Lake' },
          { zh: '同春市场买伴手礼', en: 'Dong Xuan Market for souvenirs' }
        ]
      }
    ],
    pitfalls: [
      { zh: '摩托车多，过马路匀速走，别突然停或后退。', en: 'Traffic is heavy: cross at a steady pace and never stop or step back.' },
      { zh: '胡志明陵有着装要求，且每周有固定闭馆日。', en: 'The mausoleum has a dress code and fixed closed days each week.' },
      { zh: '老城夜间嘈杂，怕吵就住西湖或巴亭。', en: 'The old quarter is noisy at night; stay near West Lake or Ba Dinh if you need quiet.' },
      { zh: '打车用软件叫车，路边扬招容易被绕路。', en: 'Use a ride-hailing app; kerbside taxis are more likely to take a detour.' }
    ],
    budgetLow: 300,
    budgetHigh: 600,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票与下龙湾行程。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; excludes flights and Halong Bay trips.',
    booking: [
      { zh: '水上木偶戏按场次售票，先订前排。', en: 'Water puppet shows sell by performance; book front rows early.' },
      { zh: '下龙湾一日或两日游提前一天订。', en: 'Book Halong Bay tours a day ahead.' },
      { zh: '火车街咖啡馆要消费才能入内。', en: 'Train Street cafes require a purchase to enter.' }
    ],
    packing: [
      { zh: '护照与入境许可打印件（要求以官方为准）', en: 'Passport and a printed entry permit (check official rules)' },
      { zh: 'A/C 型插座（越南 220V）', en: 'Type A or C sockets (Vietnam is 220V)' },
      { zh: '口罩：老城尾气重', en: 'A mask; old-quarter traffic fumes are heavy' },
      { zh: '现金：小摊多不收卡', en: 'Cash: many stalls do not take cards' }
    ],
    practical: [
      { zh: '电压 220V，A/C 型插座', en: '220V, type A and C sockets' },
      { zh: '货币：越南盾 VND', en: 'Currency: Vietnamese dong (VND)' }
    ],
    extraDayZh: '多一天：下龙湾海上过夜，或宁平（陆龙湾）坐小船穿山洞。',
    extraDayEn: 'With an extra day: an overnight on Halong Bay, or a rowing boat through the caves at Ninh Binh.',
    visa: VN,
    checkedAt: '2026-12-10'
  },
  {
    id: 'ho-chi-minh-city',
    cityEn: 'Ho Chi Minh City',
    country: 'VN',
    cityZh: '胡志明市',
    countryZh: '越南',
    countryEn: 'Vietnam',
    oneLineZh: '胡志明市两天市区加一天古芝或湄公河；第一郡靠步行，跨区就打车，别硬走。',
    oneLineEn:
      'Two days in the city plus one for Cu Chi or the Mekong. District 1 is walkable; take a car between districts instead of hiking.',
    days: [
      {
        titleZh: 'D1 第一郡',
        titleEn: 'D1 District 1',
        items: [
          { zh: '中央邮局与红教堂（外观，教堂长期维修）', en: 'Central Post Office and the Red Church (exterior; long restoration)' },
          { zh: '滨城市场（先逛再砍价）', en: 'Ben Thanh Market (walk once, then bargain)' },
          { zh: '范五老街吃晚饭', en: 'Dinner around Pham Ngu Lao' }
        ]
      },
      {
        titleZh: 'D2 历史与河边',
        titleEn: 'D2 History and the river',
        items: [
          { zh: '战争遗迹博物馆', en: 'War Remnants Museum' },
          { zh: '统一宫', en: 'Reunification Palace' },
          { zh: '咖啡公寓 + 阮惠步行街夜景', en: 'The Cafe Apartments and Nguyen Hue walking street at night' }
        ]
      },
      {
        titleZh: 'D3 城外一日',
        titleEn: 'D3 A day outside',
        items: [
          { zh: '古芝地道（车程约 1.5 小时）', en: 'Cu Chi tunnels (about 1.5 hours by road)' },
          { zh: '或湄公河美托一日游（坐船）', en: 'Or a Mekong day trip to My Tho by boat' },
          { zh: '晚上回市区吃越南煎饼', en: 'Back for Vietnamese pancakes in the evening' }
        ]
      }
    ],
    pitfalls: [
      { zh: '路边看手机容易被飞车党抢，靠内侧走。', en: 'Phone snatching happens; walk on the inner side and keep your phone away.' },
      { zh: '红教堂长期维修，只能看外观。', en: 'The Red Church is under long-term restoration; only the exterior is visible.' },
      { zh: '滨城市场先砍价，开价通常是成交价的两三倍。', en: 'Bargain at Ben Thanh; opening prices run two or three times the going rate.' },
      { zh: '午后阵雨来得快，随身带伞。', en: 'Afternoon showers come fast; carry an umbrella.' }
    ],
    budgetLow: 350,
    budgetHigh: 700,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票与古芝/湄公河一日游。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; excludes flights and Cu Chi or Mekong tours.',
    booking: [
      { zh: '古芝或湄公河一日游提前一天订。', en: 'Book Cu Chi or Mekong tours a day ahead.' },
      { zh: '屋顶酒吧看夜景要早到或订位。', en: 'Rooftop bars need an early arrival or a reservation.' },
      { zh: '机场接送提前订，避开排队。', en: 'Pre-book airport pickup to skip the queue.' }
    ],
    packing: [
      { zh: '护照与入境许可打印件（要求以官方为准）', en: 'Passport and a printed entry permit (check official rules)' },
      { zh: 'A/C 型插座（越南 220V）', en: 'Type A or C sockets (Vietnam is 220V)' },
      { zh: '防晒与折叠伞', en: 'Sunscreen and a folding umbrella' },
      { zh: '现金：市场与小店常用', en: 'Cash: markets and small shops often need it' }
    ],
    practical: [
      { zh: '电压 220V，A/C 型插座', en: '220V, type A and C sockets' },
      { zh: '货币：越南盾 VND', en: 'Currency: Vietnamese dong (VND)' }
    ],
    extraDayZh: '多一天：头顿海边（车程约 2 小时）或美奈住一晚。',
    extraDayEn: 'With an extra day: Vung Tau by the sea (about two hours) or an overnight in Mui Ne.',
    visa: VN,
    checkedAt: '2026-12-10'
  },
  {
    id: 'paris',
    cityEn: 'Paris',
    country: 'FR',
    cityZh: '巴黎',
    countryZh: '法国',
    countryEn: 'France',
    oneLineZh: '巴黎按「塞纳河两岸 + 一天近郊」排，博物馆集中在 1–7 区，地铁换乘比打车快。',
    oneLineEn:
      'Paris by the two banks of the Seine, plus one day out. Museums cluster in districts 1-7, and the metro beats taxis for cross-town hops.',
    days: [
      {
        titleZh: 'D1 右岸：卢浮宫到歌剧院',
        titleEn: 'D1 Right bank: Louvre to the Opera',
        items: [
          { zh: '卢浮宫（预约早场，直奔三大件）', en: 'Louvre with an early slot; head straight for the big three' },
          { zh: '杜乐丽花园走到协和广场', en: 'Tuileries Garden through to Place de la Concorde' },
          { zh: '歌剧院区或老佛爷一带逛街', en: 'Shopping around the Opera and Galeries Lafayette' }
        ]
      },
      {
        titleZh: 'D2 西岱岛与拉丁区',
        titleEn: 'D2 Ile de la Cite and the Latin Quarter',
        items: [
          { zh: '巴黎圣母院（预约或早去排队）', en: 'Notre-Dame (book or queue early)' },
          { zh: '圣礼拜堂的彩窗', en: 'The stained glass of Sainte-Chapelle' },
          { zh: '先贤祠与卢森堡公园', en: 'Pantheon and Luxembourg Gardens' }
        ]
      },
      {
        titleZh: 'D3 地标与蒙马特',
        titleEn: 'D3 Landmarks and Montmartre',
        items: [
          { zh: '埃菲尔铁塔（预约登顶或只看外观）', en: 'Eiffel Tower (book the summit or view it from below)' },
          { zh: '凯旋门与香榭丽舍', en: 'Arc de Triomphe and the Champs-Elysees' },
          { zh: '蒙马特与圣心堂看日落', en: 'Montmartre and Sacre-Coeur at sunset' }
        ]
      }
    ],
    pitfalls: [
      { zh: '地铁与景点周边扒手多，包放身前。', en: 'Pickpockets work the metro and sights; wear your bag in front.' },
      { zh: '景点旁「签名请愿」「手环」多是骗局，直接走开。', en: 'Petition and bracelet tricks near sights are scams; walk away.' },
      { zh: '卢浮宫周二闭馆、奥赛周一闭馆，排行程先查。', en: 'The Louvre closes Tuesdays and the Orsay Mondays; check before planning.' },
      { zh: '夏季十点才天黑，但多数店铺七八点就关。', en: 'Summer daylight lasts until ten, but most shops shut by seven or eight.' }
    ],
    budgetLow: 1000,
    budgetHigh: 1800,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 地铁；不含机票与博物馆门票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and the metro; excludes flights and museum tickets.',
    booking: [
      { zh: '卢浮宫、奥赛、铁塔都要预约时段。', en: 'The Louvre, Orsay and the Eiffel Tower all use timed tickets.' },
      { zh: '凡尔赛宫至少提前一周订。', en: 'Book Versailles at least a week ahead.' },
      { zh: '热门餐厅与河景座位先订。', en: 'Book popular restaurants and riverside tables in advance.' }
    ],
    packing: [
      { zh: '护照与申根签证（要求以使领馆与官方公告为准）', en: 'Passport and Schengen visa (check the embassy and official notices)' },
      { zh: 'C/E 型圆脚插座（法国 230V）', en: 'Type C or E round-pin sockets (France is 230V)' },
      { zh: '防盗斜挎包', en: 'A cross-body bag you can keep in front' },
      { zh: '好走的鞋：地铁站楼梯多', en: 'Walking shoes; metro stations have many stairs' }
    ],
    practical: [
      { zh: '电压 230V，C/E 型圆脚插座', en: '230V, type C and E round-pin sockets' },
      { zh: '货币：欧元 EUR', en: 'Currency: euro (EUR)' }
    ],
    extraDayZh: '多一天：凡尔赛宫（RER 约 40 分钟），或 5–10 月去吉维尼看莫奈花园。',
    extraDayEn: 'With an extra day: Versailles (about 40 minutes by RER), or Giverny for Monet gardens from May to October.',
    visa: FR,
    checkedAt: '2026-12-10'
  },
  {
    id: 'rome',
    cityEn: 'Rome',
    country: 'IT',
    cityZh: '罗马',
    countryZh: '意大利',
    countryEn: 'Italy',
    oneLineZh: '罗马三天按「古罗马—梵蒂冈—老城」走，景点之间步行可达；许愿池和西班牙台阶早上八点前没人。',
    oneLineEn:
      'Three days in Rome: ancient Rome, the Vatican, then the historic centre. The sights are walkable; the Trevi Fountain and Spanish Steps are empty before eight.',
    days: [
      {
        titleZh: 'D1 古罗马',
        titleEn: 'D1 Ancient Rome',
        items: [
          { zh: '斗兽场（预约，含古罗马广场联票）', en: 'Colosseum with a booking, including the Forum' },
          { zh: '古罗马广场与帕拉蒂尼山', en: 'Roman Forum and Palatine Hill' },
          { zh: '威尼斯广场与祖国祭坛', en: 'Piazza Venezia and the Altare della Patria' }
        ]
      },
      {
        titleZh: 'D2 梵蒂冈',
        titleEn: 'D2 The Vatican',
        items: [
          { zh: '圣彼得大教堂（一早去，着装过膝遮肩）', en: 'St Peters Basilica early, with shoulders and knees covered' },
          { zh: '梵蒂冈博物馆与西斯廷礼拜堂（预约）', en: 'Vatican Museums and the Sistine Chapel (booked)' },
          { zh: '圣天使堡与台伯河', en: 'Castel Sant Angelo and the Tiber' }
        ]
      },
      {
        titleZh: 'D3 老城',
        titleEn: 'D3 The historic centre',
        items: [
          { zh: '万神殿（需门票）', en: 'Pantheon (ticketed)' },
          { zh: '纳沃纳广场与鲜花广场', en: 'Piazza Navona and Campo de Fiori' },
          { zh: '特雷维喷泉 + 西班牙台阶收尾', en: 'Trevi Fountain and the Spanish Steps to finish' }
        ]
      }
    ],
    pitfalls: [
      { zh: '斗兽场与梵蒂冈博物馆不预约基本进不去。', en: 'Without a booking you will struggle to enter the Colosseum or the Vatican Museums.' },
      { zh: '教堂有着装要求，短裤背心会被拦。', en: 'Churches enforce a dress code; shorts and vests get turned away.' },
      { zh: '夏天极热，中午安排室内或回酒店。', en: 'Summers are fiercely hot; keep midday indoors or back at the hotel.' },
      { zh: '坐下点餐会收座位费（coperto），属正常。', en: 'Sit-down meals add a cover charge (coperto); that is normal.' }
    ],
    budgetLow: 900,
    budgetHigh: 1600,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 市内交通；不含机票与门票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and city transport; excludes flights and tickets.',
    booking: [
      { zh: '斗兽场与梵蒂冈博物馆必须提前订。', en: 'The Colosseum and Vatican Museums must be booked ahead.' },
      { zh: '博尔盖塞美术馆按场次限流，先订。', en: 'Galleria Borghese limits entries by slot; book first.' },
      { zh: '热门餐厅晚上九点后仍要排队。', en: 'Popular restaurants still queue after nine at night.' }
    ],
    packing: [
      { zh: '护照与申根签证（要求以使领馆与官方公告为准）', en: 'Passport and Schengen visa (check the embassy and official notices)' },
      { zh: 'C/F/L 型圆脚插座（意大利 230V）', en: 'Type C, F or L round-pin sockets (Italy is 230V)' },
      { zh: '水瓶：街头喷泉可接饮用水', en: 'A water bottle; street fountains are drinkable' },
      { zh: '好走的鞋：石板路多', en: 'Walking shoes; the streets are cobbled' }
    ],
    practical: [
      { zh: '电压 230V，C/F/L 型圆脚插座', en: '230V, type C, F and L round-pin sockets' },
      { zh: '货币：欧元 EUR', en: 'Currency: euro (EUR)' }
    ],
    extraDayZh: '多一天：庞贝与那不勒斯（高铁约 1 小时 10 分），或佛罗伦萨当日往返。',
    extraDayEn: 'With an extra day: Pompeii and Naples (about 1 h 10 by high-speed rail), or Florence as a day trip.',
    visa: IT,
    checkedAt: '2026-12-10'
  },
  {
    id: 'barcelona',
    cityEn: 'Barcelona',
    country: 'ES',
    cityZh: '巴塞罗那',
    countryZh: '西班牙',
    countryEn: 'Spain',
    oneLineZh: '巴塞罗那按「高迪—老城—蒙特惠奇」三天排，圣家堂和奎尔公园必须提前买票；晚饭九点后才开始。',
    oneLineEn:
      'Three days: Gaudi, the old city, then Montjuic. Sagrada Familia and Park Guell need tickets in advance, and dinner starts after nine.',
    days: [
      {
        titleZh: 'D1 高迪',
        titleEn: 'D1 Gaudi',
        items: [
          { zh: '圣家堂（预约早场，光线最好）', en: 'Sagrada Familia with an early slot, when the light is best' },
          { zh: '巴特罗之家或米拉之家', en: 'Casa Batllo or Casa Mila' },
          { zh: '格拉西亚大道逛街', en: 'Shopping along Passeig de Gracia' }
        ]
      },
      {
        titleZh: 'D2 老城与海边',
        titleEn: 'D2 Old city and the waterfront',
        items: [
          { zh: '哥特区与巴塞罗那大教堂', en: 'Gothic Quarter and Barcelona Cathedral' },
          { zh: '兰布拉大道与波盖利亚市场', en: 'La Rambla and La Boqueria market' },
          { zh: '巴塞罗内塔海边散步', en: 'A walk along Barceloneta beach' }
        ]
      },
      {
        titleZh: 'D3 蒙特惠奇',
        titleEn: 'D3 Montjuic',
        items: [
          { zh: '奎尔公园（预约，早上人少）', en: 'Park Guell with a booking, quieter in the morning' },
          { zh: '蒙特惠奇山与西班牙广场', en: 'Montjuic hill and Placa d Espanya' },
          { zh: '西班牙村或港口区吃晚饭', en: 'Dinner in Poble Espanyol or the port area' }
        ]
      }
    ],
    pitfalls: [
      { zh: '兰布拉大道与地铁扒手多，包放身前。', en: 'Pickpockets work La Rambla and the metro; keep bags in front.' },
      { zh: '圣家堂与奎尔公园现场基本买不到票。', en: 'Sagrada Familia and Park Guell rarely have tickets at the gate.' },
      { zh: '下午两点到五点是午休，很多小店关门。', en: 'Many small shops close from two to five for the afternoon break.' },
      { zh: '八月不少店休年假，行程别只押小店。', en: 'In August many shops take annual leave; do not rely on small places alone.' }
    ],
    budgetLow: 900,
    budgetHigh: 1600,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 地铁；不含机票与高迪建筑门票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and the metro; excludes flights and Gaudi tickets.',
    booking: [
      { zh: '圣家堂、奎尔公园、巴特罗之家都要预约时段。', en: 'Sagrada Familia, Park Guell and Casa Batllo all use timed tickets.' },
      { zh: '弗拉门戈演出提前订，前排座位少。', en: 'Book flamenco shows ahead; front rows are limited.' },
      { zh: '热门餐厅九点后才开餐，订晚一点。', en: 'Popular restaurants open after nine; book a later table.' }
    ],
    packing: [
      { zh: '护照与申根签证（要求以使领馆与官方公告为准）', en: 'Passport and Schengen visa (check the embassy and official notices)' },
      { zh: 'C/F 型圆脚插座（西班牙 230V）', en: 'Type C or F round-pin sockets (Spain is 230V)' },
      { zh: '防盗包与防晒', en: 'An anti-theft bag and sunscreen' },
      { zh: '好走的鞋：老城石板路', en: 'Walking shoes; the old city is cobbled' }
    ],
    practical: [
      { zh: '电压 230V，C/F 型圆脚插座', en: '230V, type C and F round-pin sockets' },
      { zh: '货币：欧元 EUR', en: 'Currency: euro (EUR)' }
    ],
    extraDayZh: '多一天：蒙特塞拉特山（缆车看奇石），或坐近郊火车去锡切斯海边。',
    extraDayEn: 'With an extra day: Montserrat by cable car, or a suburban train to the beach at Sitges.',
    visa: ES,
    checkedAt: '2026-12-10'
  },
  {
    id: 'london',
    cityEn: 'London',
    country: 'GB',
    cityZh: '伦敦',
    countryZh: '英国',
    countryEn: 'United Kingdom',
    oneLineZh: '伦敦按「西区—老城—南岸」三天走，地铁加步行最省；大英博物馆免费但特展要预约。',
    oneLineEn:
      'Three days: the West End, the City, then the South Bank. The Tube plus walking is the cheapest way around; the British Museum is free but special shows need booking.',
    days: [
      {
        titleZh: 'D1 西区',
        titleEn: 'D1 The West End',
        items: [
          { zh: '大英博物馆（免费，先约入场）', en: 'British Museum (free; book an entry slot)' },
          { zh: '考文特花园看街头表演', en: 'Covent Garden for street performers' },
          { zh: '晚上看一场西区音乐剧', en: 'A West End musical in the evening' }
        ]
      },
      {
        titleZh: 'D2 老城',
        titleEn: 'D2 The City',
        items: [
          { zh: '伦敦塔与塔桥（塔内要门票）', en: 'Tower of London and Tower Bridge (the Tower is ticketed)' },
          { zh: '圣保罗大教堂（登顶看城景）', en: 'St Pauls Cathedral, with the dome climb for city views' },
          { zh: '泰特现代与千禧桥', en: 'Tate Modern and the Millennium Bridge' }
        ]
      },
      {
        titleZh: 'D3 王室与南岸',
        titleEn: 'D3 Royal London and the South Bank',
        items: [
          { zh: '白金汉宫看换岗（时间以官网为准）', en: 'Buckingham Palace for the guard change (times on the official site)' },
          { zh: '威斯敏斯特宫与大本钟', en: 'Palace of Westminster and Big Ben' },
          { zh: '南岸散步或坐伦敦眼', en: 'A South Bank walk or the London Eye' }
        ]
      }
    ],
    pitfalls: [
      { zh: '地铁早晚高峰非常挤，错开 8 点和 5 点半。', en: 'The Tube is packed at rush hour; avoid eight and half five.' },
      { zh: '换岗人极多，想看就提前半小时占位。', en: 'The guard change draws crowds; arrive half an hour early.' },
      { zh: '博物馆大包要寄存，轻装去。', en: 'Museums make you check large bags; travel light.' },
      { zh: '天气随时下雨，伞和防水外套都带上。', en: 'Rain comes and goes; bring both an umbrella and a waterproof.' }
    ],
    budgetLow: 1200,
    budgetHigh: 2000,
    budgetNoteZh: '中档住宿 + 普通餐厅 + 地铁；不含机票与门票、演出票。',
    budgetNoteEn: 'Mid-range hotel, everyday restaurants and the Tube; excludes flights, tickets and shows.',
    booking: [
      { zh: '音乐剧与伦敦塔、西敏寺提前订。', en: 'Book musicals, the Tower and Westminster Abbey ahead.' },
      { zh: '大英博物馆免费但要约入场时段。', en: 'The British Museum is free but needs a timed entry slot.' },
      { zh: '热门餐厅与下午茶要订位。', en: 'Book popular restaurants and afternoon tea.' }
    ],
    packing: [
      { zh: '护照与英国签证（要求以使领馆与官方公告为准）', en: 'Passport and UK visa (check the embassy and official notices)' },
      { zh: 'G 型三脚方插转换头（英国 230V）', en: 'Type G three-square-pin adapter (UK is 230V)' },
      { zh: '折叠伞与防水外套', en: 'A folding umbrella and a waterproof jacket' },
      { zh: '支持闪付的银行卡（可直接刷地铁）', en: 'A contactless card that works on the Tube' }
    ],
    practical: [
      { zh: '电压 230V，G 型三脚方插', en: '230V, type G three-square-pin sockets' },
      { zh: '货币：英镑 GBP', en: 'Currency: pound sterling (GBP)' }
    ],
    extraDayZh: '多一天：温莎城堡或牛津一日游，也可以去格林威治看本初子午线。',
    extraDayEn: 'With an extra day: Windsor Castle or Oxford, or Greenwich for the prime meridian.',
    visa: GB,
    checkedAt: '2026-12-10'
  }
];

const NOTE_BY_ID = new Map(TRAVEL_CITY_NOTES.map((n) => [n.id, n]));
const NOTE_BY_CITY = new Map(TRAVEL_CITY_NOTES.map((n) => [`${n.cityEn.toLowerCase()}|${n.country}`, n]));

/** 城市 → 笔记 id（只有写了笔记的城市有；其余为 null ⇒ 页面显示「攻略待补」）。 */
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

/** 笔记覆盖的城市数（门禁用来钉「至少 15 个境外城市有攻略」）。 */
export const TRAVEL_NOTE_CITY_COUNT = TRAVEL_CITY_NOTES.length;

/** 笔记里出现过的所有**正文**中文串（门禁用：查有没有编造的签证/票价/航班号字段）。
 *  注意：签证是结构化字段，不在这份正文里 —— 正文出现「免签/落地签/电子签」= 又把结论散写回文案了。 */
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

/** 签证字段里的中文串（门禁用：查有没有把费用/材料/周期写进来）。 */
export function visaTexts(): string[] {
  const out: string[] = [];
  for (const n of TRAVEL_CITY_NOTES) {
    if (!n.visa) continue;
    out.push(n.visa.sourceZh, n.visa.noteZh);
  }
  return out;
}
