#!/usr/bin/env node
/**
 * build-travel-cities.mjs — 旅行页全球城市表的**生成器**（2026-12-10）。
 *
 * 为什么要有生成器，而不是手抄一份 JSON：
 *   城市表要能被复核。手抄的数据没人能回答「这个坐标/人口是哪来的、按什么口径筛的」。
 *   这里把「数据源 → 许可 → 筛选口径 → 中文名校订 → 去重规则」全部写成代码，
 *   任何人重跑一遍就能得到同一份 `src/assets/travel/cities.json`。
 *
 * 数据源（两者都是**公有领域**，可商用、免授权、免署名）：
 *   ① ne_10m_populated_places — 人口地名（含经纬度/人口/时区/中文名 NAME_ZH/繁体 NAME_ZHT）
 *   ② ne_10m_admin_0_countries — 国家边界（含国家中文名 NAME_ZH）
 *   两份都来自 Natural Earth（https://www.naturalearthdata.com/about/terms-of-use/）。
 *
 * 筛选口径（写死在这里，改口径必须同时改门禁）：
 *   · POP_MAX >= 100000（2026 年数据下约 3000 条，覆盖世界主要城市；更小的城镇不进表）
 *   · 只要「真城市」：排除 Historic place / Scientific station / Meteorological Station
 *   · 去重：中文名唯一（页面用中文名当展示键）；同一中文名保留优先级更高的那条，
 *     其余加「（国家）」后缀，避免两个「约克」「圣地亚哥」互相覆盖
 *
 * 中文名不是直接抄数据集：数据集里约 3% 的城市名是繁体或旧译（神戶 / 仁川廣域 /
 * 美因河畔法兰克福 / 杜塞道夫）。下面 CURATED 是**人工校订表**：给出简体常用名 +
 * 常见别译（旧金山/三藩市、首尔/汉城、胡志明市/西贡…）。校订表优先于数据集，
 * 数据集的中文名与繁体名仍然作为**匹配别名**保留（用户写繁体也认）。
 *
 * 用法：node .tools/build-travel-cities.mjs [--src <缓存目录>]
 *   缓存目录默认 `.tmp-travel/`，缺文件时自动从 Natural Earth 的 GitHub 镜像下载。
 * 输出：src/assets/travel/cities.json（按需 fetch，不进主包；由 .tools/copy-assets.js 拷进 dist）
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const srcIdx = process.argv.indexOf('--src');
const CACHE = path.resolve(ROOT, srcIdx > 0 ? process.argv[srcIdx + 1] : '.tmp-travel');
const OUT = path.join(ROOT, 'src/assets/travel/cities.json');

const POP_MIN = 100000;
const BAD_CLASSES = new Set(['Historic place', 'Scientific station', 'Meteorological Station']);

const PLACES_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_populated_places.geojson';
const COUNTRIES_URL =
  'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson';

/**
 * 人工校订表：[英文名, ISO, 简体常用名, ...常见别译]。
 * 只收「确实这么叫」的别名；错一个别名比少一个更糟（与 travelCities.ts 同一口径）。
 * 这里的英文名必须能在数据集里找到，否则脚本会报错列出「找不到的条目」。
 */
const CURATED = [
  // 日本
  ['Tokyo', 'JP', '东京', '東京', 'Tokyo-to'],
  ['Osaka', 'JP', '大阪', 'OSAKA'],
  ['Kyoto', 'JP', '京都'],
  ['Nagoya', 'JP', '名古屋'],
  ['Sapporo', 'JP', '札幌'],
  ['Fukuoka', 'JP', '福冈', '福岡'],
  ['Kobe', 'JP', '神户', '神戶'],
  ['Yokohama', 'JP', '横滨', '橫濱'],
  ['Hiroshima', 'JP', '广岛', '廣島'],
  ['Naha', 'JP', '那霸', '冲绳', '沖繩'],
  ['Kanazawa', 'JP', '金泽', '金澤'],
  // 韩国
  ['Seoul', 'KR', '首尔', '首爾', '汉城', '漢城'],
  ['Busan', 'KR', '釜山'],
  ['Incheon', 'KR', '仁川'],
  ['Jeju', 'KR', '济州', '濟州'],
  ['Daegu', 'KR', '大邱'],
  // 东南亚
  ['Bangkok', 'TH', '曼谷'],
  ['Chiang Mai', 'TH', '清迈', '清邁'],
  ['Phuket', 'TH', '普吉'],
  ['Singapore', 'SG', '新加坡', '星洲'],
  ['Kuala Lumpur', 'MY', '吉隆坡', 'KL'],
  ['George Town', 'MY', '乔治市', '槟城', '檳城'],
  ['Malacca', 'MY', '马六甲', '麻六甲'],
  ['Jakarta', 'ID', '雅加达', '雅加達'],
  ['Denpasar', 'ID', '登巴萨', '巴厘岛', '峇里島'],
  ['Surabaya', 'ID', '泗水'],
  ['Bandung', 'ID', '万隆', '萬隆'],
  ['Yogyakarta', 'ID', '日惹'],
  ['Manila', 'PH', '马尼拉', '馬尼拉'],
  ['Cebu', 'PH', '宿务', '宿霧'],
  ['Hanoi', 'VN', '河内', '河內'],
  ['Ho Chi Minh City', 'VN', '胡志明市', '西贡', '西貢', 'Saigon'],
  ['Da Nang', 'VN', '岘港', '峴港'],
  ['Nha Trang', 'VN', '芽庄', '芽莊'],
  ['Hue', 'VN', '顺化', '順化'],
  ['Phnom Penh', 'KH', '金边', '金邊'],
  ['Siem Reap', 'KH', '暹粒'],
  ['Vientiane', 'LA', '万象', '萬象'],
  ['Rangoon', 'MM', '仰光', 'Yangon'],
  ['Mandalay', 'MM', '曼德勒'],
  // 南亚
  ['Mumbai', 'IN', '孟买', '孟買'],
  ['New Delhi', 'IN', '新德里'],
  ['Delhi', 'IN', '德里'],
  ['Bengaluru', 'IN', '班加罗尔', '班加羅爾', 'Bangalore'],
  ['Chennai', 'IN', '金奈'],
  ['Kolkata', 'IN', '加尔各答', '加爾各答'],
  ['Hyderabad', 'IN', '海得拉巴'],
  ['Jaipur', 'IN', '斋浦尔', '齋浦爾'],
  ['Agra', 'IN', '阿格拉'],
  ['Varanasi', 'IN', '瓦拉纳西'],
  ['Kathmandu', 'NP', '加德满都', '加德滿都'],
  ['Colombo', 'LK', '科伦坡', '科倫坡'],
  ['Dhaka', 'BD', '达卡', '達卡'],
  // 中东
  ['Dubai', 'AE', '迪拜', '杜拜'],
  ['Abu Dhabi', 'AE', '阿布扎比', '阿布達比'],
  ['Doha', 'QA', '多哈'],
  ['Riyadh', 'SA', '利雅得'],
  ['Jeddah', 'SA', '吉达', '吉達'],
  ['Tel Aviv-Yafo', 'IL', '特拉维夫', '特拉維夫'],
  ['Jerusalem', 'IL', '耶路撒冷'],
  ['Istanbul', 'TR', '伊斯坦布尔', '伊斯坦堡'],
  ['Ankara', 'TR', '安卡拉'],
  ['Antalya', 'TR', '安塔利亚', '安塔利亞'],
  ['Izmir', 'TR', '伊兹密尔'],
  // 非洲
  ['Cairo', 'EG', '开罗', '開羅'],
  ['Alexandria', 'EG', '亚历山大港', '亞歷山大港'],
  ['Luxor', 'EG', '卢克索', '盧克索'],
  ['Marrakesh', 'MA', '马拉喀什', '馬拉喀什'],
  ['Casablanca', 'MA', '卡萨布兰卡', '卡薩布蘭卡'],
  ['Tunis', 'TN', '突尼斯'],
  ['Algiers', 'DZ', '阿尔及尔', '阿爾及爾'],
  ['Nairobi', 'KE', '内罗毕', '奈洛比'],
  ['Cape Town', 'ZA', '开普敦', '開普敦'],
  ['Johannesburg', 'ZA', '约翰内斯堡', '約翰尼斯堡'],
  ['Durban', 'ZA', '德班'],
  ['Addis Ababa', 'ET', '亚的斯亚贝巴', '亞的斯亞貝巴'],
  ['Lagos', 'NG', '拉各斯'],
  ['Accra', 'GH', '阿克拉'],
  ['Dakar', 'SN', '达喀尔', '達喀爾'],
  // 欧洲
  ['London', 'GB', '伦敦', '倫敦'],
  ['Edinburgh', 'GB', '爱丁堡', '愛丁堡'],
  ['Manchester', 'GB', '曼彻斯特', '曼徹斯特'],
  ['Liverpool', 'GB', '利物浦'],
  ['Cambridge', 'GB', '剑桥', '劍橋'],
  ['Oxford', 'GB', '牛津'],
  ['Bath', 'GB', '巴斯'],
  ['York', 'GB', '约克', '約克'],
  ['Dublin', 'IE', '都柏林'],
  ['Paris', 'FR', '巴黎'],
  ['Nice', 'FR', '尼斯'],
  ['Marseille', 'FR', '马赛', '馬賽'],
  ['Lyon', 'FR', '里昂'],
  ['Bordeaux', 'FR', '波尔多', '波爾多'],
  ['Toulouse', 'FR', '图卢兹', '圖盧茲'],
  ['Strasbourg', 'FR', '斯特拉斯堡'],
  ['Brussels', 'BE', '布鲁塞尔', '布魯塞爾'],
  ['Brugge', 'BE', '布鲁日', '布魯日'],
  ['Amsterdam', 'NL', '阿姆斯特丹'],
  ['Rotterdam', 'NL', '鹿特丹'],
  ['The Hague', 'NL', '海牙'],
  ['Luxembourg', 'LU', '卢森堡', '盧森堡'],
  ['Monaco', 'MC', '摩纳哥', '摩納哥'],
  ['Kobenhavn', 'DK', '哥本哈根'],
  ['Luzern', 'CH', '卢塞恩', '琉森'],
  ['Nurnberg', 'DE', '纽伦堡', '紐倫堡'],
  ['Berlin', 'DE', '柏林'],
  ['Munich', 'DE', '慕尼黑', 'Muenchen', 'München'],
  ['Hamburg', 'DE', '汉堡', '漢堡'],
  ['Frankfurt', 'DE', '法兰克福', '法蘭克福'],
  ['Cologne', 'DE', '科隆'],
  ['Stuttgart', 'DE', '斯图加特', '斯圖加特'],
  ['Dresden', 'DE', '德累斯顿', '德勒斯登'],
  ['Heidelberg', 'DE', '海德堡'],
  ['Dusseldorf', 'DE', '杜塞尔多夫', '杜塞道夫'],
  ['Zurich', 'CH', '苏黎世', '蘇黎世'],
  ['Geneva', 'CH', '日内瓦', '日內瓦'],
  ['Basel', 'CH', '巴塞尔', '巴塞爾'],
  ['Bern', 'CH', '伯尔尼', '伯恩'],
  ['Vienna', 'AT', '维也纳', '維也納'],
  ['Salzburg', 'AT', '萨尔茨堡', '薩爾茨堡'],
  ['Innsbruck', 'AT', '因斯布鲁克', '因斯布魯克'],
  ['Prague', 'CZ', '布拉格'],
  ['Budapest', 'HU', '布达佩斯', '布達佩斯'],
  ['Krakow', 'PL', '克拉科夫'],
  ['Warsaw', 'PL', '华沙', '華沙'],
  ['Stockholm', 'SE', '斯德哥尔摩', '斯德哥爾摩'],
  ['Oslo', 'NO', '奥斯陆', '奧斯陸'],
  ['Helsinki', 'FI', '赫尔辛基', '赫爾辛基'],
  ['Reykjavik', 'IS', '雷克雅未克', '雷克雅維克'],
  ['Tallinn', 'EE', '塔林'],
  ['Riga', 'LV', '里加'],
  ['Vilnius', 'LT', '维尔纽斯', '維爾紐斯'],
  ['Athens', 'GR', '雅典'],
  ['Rome', 'IT', '罗马', '羅馬'],
  ['Milan', 'IT', '米兰', '米蘭'],
  ['Venice', 'IT', '威尼斯'],
  ['Florence', 'IT', '佛罗伦萨', '佛羅倫薩', '翡冷翠'],
  ['Naples', 'IT', '那不勒斯', '拿坡里'],
  ['Madrid', 'ES', '马德里', '馬德里'],
  ['Barcelona', 'ES', '巴塞罗那', '巴塞隆納'],
  ['Seville', 'ES', '塞维利亚', '塞維利亞'],
  ['Granada', 'ES', '格拉纳达', '格拉納達'],
  ['Bilbao', 'ES', '毕尔巴鄂', '畢爾巴鄂'],
  ['Lisbon', 'PT', '里斯本'],
  ['Porto', 'PT', '波尔图', '波爾圖'],
  ['Moscow', 'RU', '莫斯科'],
  ['St. Petersburg', 'RU', '圣彼得堡', '聖彼得堡'],
  ['Kiev', 'UA', '基辅', '基輔', 'Kyiv'],
  ['Minsk', 'BY', '明斯克'],
  ['Almaty', 'KZ', '阿拉木图', '阿拉木圖'],
  ['Tashkent', 'UZ', '塔什干'],
  ['Baku', 'AZ', '巴库', '巴庫'],
  ['Tbilisi', 'GE', '第比利斯'],
  ['Yerevan', 'AM', '埃里温', '葉里溫'],
  ['Samarqand', 'UZ', '撒马尔罕', '撒馬爾罕'],
  // 美洲
  ['New York', 'US', '纽约', '紐約', 'New York City', 'NYC'],
  ['Los Angeles', 'US', '洛杉矶', '洛杉磯', 'LA'],
  ['San Francisco', 'US', '旧金山', '舊金山', '三藩市', 'San Fran', 'SF'],
  ['Seattle', 'US', '西雅图', '西雅圖'],
  ['Chicago', 'US', '芝加哥'],
  ['Boston', 'US', '波士顿', '波士頓'],
  ['Washington, D.C.', 'US', '华盛顿', '華盛頓', 'Washington DC', 'DC'],
  ['Miami', 'US', '迈阿密', '邁阿密'],
  ['Las Vegas', 'US', '拉斯维加斯', '拉斯維加斯', 'Vegas'],
  ['San Diego', 'US', '圣迭戈', '聖迭戈', '圣地亚哥'],
  ['Orlando', 'US', '奥兰多', '奧蘭多'],
  ['Houston', 'US', '休斯敦'],
  ['Dallas', 'US', '达拉斯', '達拉斯'],
  ['Atlanta', 'US', '亚特兰大', '亞特蘭大'],
  ['Philadelphia', 'US', '费城', '費城'],
  ['Denver', 'US', '丹佛'],
  ['Phoenix', 'US', '菲尼克斯', '凤凰城', '鳳凰城'],
  ['Honolulu', 'US', '檀香山', '火奴鲁鲁', '夏威夷'],
  ['Toronto', 'CA', '多伦多', '多倫多'],
  ['Vancouver', 'CA', '温哥华', '溫哥華'],
  ['Montreal', 'CA', '蒙特利尔', '蒙特婁'],
  ['Ottawa', 'CA', '渥太华', '渥太華'],
  ['Calgary', 'CA', '卡尔加里', '卡加利'],
  ['Quebec', 'CA', '魁北克'],
  ['Mexico City', 'MX', '墨西哥城'],
  ['Cancun', 'MX', '坎昆'],
  ['Guadalajara', 'MX', '瓜达拉哈拉'],
  ['Havana', 'CU', '哈瓦那'],
  ['Panama City', 'PA', '巴拿马城', '巴拿馬城'],
  ['Bogota', 'CO', '波哥大'],
  ['Medellin', 'CO', '麦德林', '麥德林'],
  ['Lima', 'PE', '利马', '利馬'],
  ['Cusco', 'PE', '库斯科', '庫斯科'],
  ['Santiago', 'CL', '圣地亚哥', '聖地亞哥'],
  ['Buenos Aires', 'AR', '布宜诺斯艾利斯', '布宜諾斯艾利斯'],
  ['Sao Paulo', 'BR', '圣保罗', '聖保羅'],
  ['Rio de Janeiro', 'BR', '里约热内卢', '里約熱內盧'],
  ['Brasilia', 'BR', '巴西利亚', '巴西利亞'],
  ['Montevideo', 'UY', '蒙得维的亚', '蒙得維的亞'],
  ['Quito', 'EC', '基多'],
  ['Caracas', 'VE', '加拉加斯'],
  ['La Paz', 'BO', '拉巴斯'],
  // 大洋洲
  ['Sydney', 'AU', '悉尼', '雪梨'],
  ['Melbourne', 'AU', '墨尔本', '墨爾本'],
  ['Brisbane', 'AU', '布里斯班', '布里斯本'],
  ['Perth', 'AU', '珀斯'],
  ['Adelaide', 'AU', '阿德莱德', '阿德雷德'],
  ['Gold Coast', 'AU', '黄金海岸', '黃金海岸'],
  ['Cairns', 'AU', '凯恩斯', '凱恩斯'],
  ['Auckland', 'NZ', '奥克兰', '奧克蘭'],
  ['Wellington', 'NZ', '惠灵顿', '威靈頓'],
  ['Christchurch', 'NZ', '克赖斯特彻奇', '基督城'],
  ['Queenstown', 'NZ', '皇后镇', '皇后鎮']
];

/**
 * 英文显示名的订正：数据集的 NAMEASCII 有些是本地语言拼写或旧称
 * （Kobenhavn / Luzern / Nurnberg / Brugge / Rangoon），英文界面要的是通行英文名。
 */
const EN_FIX = {
  Kobenhavn: 'Copenhagen',
  Luzern: 'Lucerne',
  Nurnberg: 'Nuremberg',
  Brugge: 'Bruges',
  Rangoon: 'Yangon',
  Samarqand: 'Samarkand'
};

/** 国家名的中英标签：数据集给的是正式名（大韩民国/中华人民共和国/中华民国），
 *  页面要的是常用名。这里只覆盖会出现在页面上的常见国家/地区，其余用数据集原值。 */
const COUNTRY_OVERRIDE = {
  CN: { zh: '中国', en: 'China' },
  HK: { zh: '中国香港', en: 'Hong Kong' },
  MO: { zh: '中国澳门', en: 'Macau' },
  TW: { zh: '中国台湾', en: 'Taiwan' },
  KR: { zh: '韩国', en: 'South Korea' },
  KP: { zh: '朝鲜', en: 'North Korea' },
  US: { zh: '美国', en: 'United States' },
  GB: { zh: '英国', en: 'United Kingdom' },
  RU: { zh: '俄罗斯', en: 'Russia' },
  AE: { zh: '阿联酋', en: 'United Arab Emirates' },
  CZ: { zh: '捷克', en: 'Czechia' },
  NL: { zh: '荷兰', en: 'Netherlands' },
  CH: { zh: '瑞士', en: 'Switzerland' },
  AT: { zh: '奥地利', en: 'Austria' },
  IT: { zh: '意大利', en: 'Italy' },
  ES: { zh: '西班牙', en: 'Spain' },
  DE: { zh: '德国', en: 'Germany' },
  FR: { zh: '法国', en: 'France' },
  SG: { zh: '新加坡', en: 'Singapore' },
  MY: { zh: '马来西亚', en: 'Malaysia' },
  ID: { zh: '印度尼西亚', en: 'Indonesia' },
  PH: { zh: '菲律宾', en: 'Philippines' },
  TH: { zh: '泰国', en: 'Thailand' },
  VN: { zh: '越南', en: 'Vietnam' },
  JP: { zh: '日本', en: 'Japan' },
  AU: { zh: '澳大利亚', en: 'Australia' },
  NZ: { zh: '新西兰', en: 'New Zealand' },
  CA: { zh: '加拿大', en: 'Canada' },
  MX: { zh: '墨西哥', en: 'Mexico' },
  BR: { zh: '巴西', en: 'Brazil' },
  AR: { zh: '阿根廷', en: 'Argentina' },
  TR: { zh: '土耳其', en: 'Turkey' },
  IN: { zh: '印度', en: 'India' },
  EG: { zh: '埃及', en: 'Egypt' },
  ZA: { zh: '南非', en: 'South Africa' },
  GR: { zh: '希腊', en: 'Greece' },
  PT: { zh: '葡萄牙', en: 'Portugal' },
  SE: { zh: '瑞典', en: 'Sweden' },
  NO: { zh: '挪威', en: 'Norway' },
  DK: { zh: '丹麦', en: 'Denmark' },
  FI: { zh: '芬兰', en: 'Finland' },
  PL: { zh: '波兰', en: 'Poland' },
  HU: { zh: '匈牙利', en: 'Hungary' },
  IE: { zh: '爱尔兰', en: 'Ireland' },
  BE: { zh: '比利时', en: 'Belgium' },
  IS: { zh: '冰岛', en: 'Iceland' },
  CZ2: { zh: '捷克', en: 'Czechia' }
};

/** 国家代码归一：数据集里香港/澳门/台湾各自成条，页面按「中国香港」等展示。 */
const CODE_FIX = {
  'Hong Kong S.A.R.': 'HK',
  'Macau S.A.R': 'MO',
  'Macau S.A.R.': 'MO',
  Taiwan: 'TW',
  China: 'CN',
  'United States of America': 'US',
  'United Kingdom': 'GB',
  'South Korea': 'KR',
  'North Korea': 'KP',
  Czechia: 'CZ',
  'Czech Republic': 'CZ',
  Russia: 'RU',
  Iran: 'IR',
  'Ivory Coast': 'CI',
  "Cote d'Ivoire": 'CI',
  'Congo (Kinshasa)': 'CD',
  'Congo (Brazzaville)': 'CG',
  'East Timor': 'TL',
  eSwatini: 'SZ',
  'The Gambia': 'GM',
  'The Bahamas': 'BS',
  'Guinea Bissau': 'GW',
  Somaliland: 'SO',
  Kosovo: 'XK',
  Palestine: 'PS',
  'North Macedonia': 'MK',
  Curacao: 'CW'
};

async function loadGeo(name, url) {
  fs.mkdirSync(CACHE, { recursive: true });
  const file = path.join(CACHE, name);
  if (!fs.existsSync(file)) {
    console.log(`[travel-cities] 下载 ${name} …`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** 从国家边界数据的属性里取一个稳定的国家代码（ISO_A2 有 -99 的坑，退回 ADM0_A3 / 名字表）。 */
function countryOf(props, byName) {
  const name = String(props.ADM0NAME || '');
  if (CODE_FIX[name]) return CODE_FIX[name];
  const iso2 = String(props.ISO_A2 || '');
  if (/^[A-Z]{2}$/.test(iso2)) return iso2;
  const hit = byName.get(name);
  return hit || '';
}

const places = await loadGeo('ne_10m_populated_places.geojson', PLACES_URL);
const countriesGeo = await loadGeo('ne_10m_admin_0_countries.geojson', COUNTRIES_URL);

// 国家表：ADM0NAME → ISO（用于城市行的代码补全）+ ISO → 中英标签
const byName = new Map();
const countryLabels = {};
for (const f of countriesGeo.features) {
  const p = f.properties;
  let iso = String(p.ISO_A2 || '');
  if (!/^[A-Z]{2}$/.test(iso)) iso = '';
  const name = String(p.NAME || '');
  const adm0 = String(p.ADM0_A3 || '');
  // 只收「真正是个国家/地区」的条目（有些是基地/争议区，没有中文常用名）
  const zh = String(p.NAME_ZH || '');
  const zhT = String(p.NAME_ZHT || '');
  if (iso && !countryLabels[iso]) countryLabels[iso] = { zh: zh || name, en: name };
  byName.set(name, iso || CODE_FIX[name] || adm0.slice(0, 2));
  if (CODE_FIX[name]) byName.set(name, CODE_FIX[name]);
}
Object.assign(countryLabels, COUNTRY_OVERRIDE);
delete countryLabels.CZ2;
for (const [code, v] of Object.entries(COUNTRY_OVERRIDE)) countryLabels[code] = v;

const curatedByKey = new Map(CURATED.map(([en, iso, zh, ...alts]) => [`${en}|${iso}`, { en, iso, zh, alts }]));
const usedCurated = new Set();

const rows = [];
for (const f of places.features) {
  const p = f.properties;
  const pop = Number(p.POP_MAX || 0);
  const enRaw = String(p.NAMEASCII || p.NAME || '').replace(/\s+/g, ' ').trim();
  const code = countryOf(p, byName);
  if (!enRaw || !code) continue;
  const curated = curatedByKey.get(`${enRaw}|${code}`);
  // 人口阈值是**数据集口径**；校订表里的城市不受它约束 —— 用户真的会搜哥本哈根、卢塞恩、
  // 巴斯这种「人口不大但出名」的地方，把它们挡在表外等于让「常见城市认不出」重演一次。
  if (!(pop >= POP_MIN) && !curated) continue;
  if (BAD_CLASSES.has(String(p.FEATURECLA || ''))) continue;
  const en = EN_FIX[enRaw] || enRaw;
  const zhRaw = String(p.NAME_ZH || '').trim();
  const zhT = String(p.NAME_ZHT || '').trim();
  if (!zhRaw) continue;
  const key = `${enRaw}|${code}`;
  if (curated) usedCurated.add(key);
  const lat = Number(f.geometry?.coordinates?.[1] ?? p.LATITUDE);
  const lon = Number(f.geometry?.coordinates?.[0] ?? p.LONGITUDE);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
  const alts = [];
  if (zhT && zhT !== zhRaw) alts.push(zhT);
  if (curated) for (const a of curated.alts) if (a && a !== curated.zh) alts.push(a);
  rows.push({
    z: curated ? curated.zh : zhRaw,
    e: en,
    c: code,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    p: pop,
    t: String(p.TIMEZONE || ''),
    alt: [...new Set(alts)].filter((a) => a !== (curated ? curated.zh : zhRaw)),
    curated: Boolean(curated)
  });
}

const missingCurated = [...curatedByKey.keys()].filter((k) => !usedCurated.has(k));
if (missingCurated.length) {
  console.error('[travel-cities] 校订表里这些城市在数据集里找不到（英文名或国家代码写错）：');
  for (const m of missingCurated) console.error('  · ' + m);
  process.exitCode = 1;
}

// 去重：中文名唯一。优先级 = 校订过的 > 人口多；落选者加「（国家）」后缀，不与前者冲突。
rows.sort((a, b) => Number(b.curated) - Number(a.curated) || b.p - a.p);
const byZh = new Map();
const out = [];
for (const r of rows) {
  const label = countryLabels[r.c]?.zh || r.c;
  let zh = r.z;
  if (byZh.has(zh)) {
    // 同中文名的第二个城市：加国家后缀，保证展示键唯一（不等于「删掉」，用户仍能搜到）
    zh = `${r.z}（${label}）`;
    if (byZh.has(zh)) continue;
  }
  byZh.set(zh, r);
  // cur=1 标记「人工校订 / 保留了本名的城市」：前端建精确匹配表时要先登记它们，
  // 否则英文名相同的孪生城市（York 美国 218k）会抢走「约克」的英文键。
  out.push({ ...r, z: zh, ...(r.curated ? { cur: 1 } : {}) });
}

out.sort((a, b) => b.p - a.p);

// 只保留最终用到的国家标签（表更小，也不会把数据集里的争议区名字带出去）
const usedCodes = [...new Set(out.map((r) => r.c))];
const countries = {};
for (const code of usedCodes) {
  const label = countryLabels[code];
  countries[code] = label ? { zh: label.zh, en: label.en } : { zh: code, en: code };
}

const payload = {
  meta: {
    source: 'Natural Earth 1:10m Populated Places + Admin 0 Countries',
    sourceUrl: 'https://www.naturalearthdata.com/downloads/10m-cultural-vectors/10m-populated-places/',
    license: 'Public domain',
    licenseNote: 'Natural Earth 数据属公有领域，可商用、免授权；本表由 .tools/build-travel-cities.mjs 生成，勿手改。',
    filter: `POP_MAX >= ${POP_MIN}；排除 Historic place / Scientific station / Meteorological Station；中文名去重`,
    curatedCount: CURATED.length,
    count: out.length,
    countryCount: usedCodes.length,
    generatedAt: new Date().toISOString().slice(0, 10)
  },
  countries,
  cities: out.map(({ curated, ...rest }) => rest)
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(payload));
const kb = (fs.statSync(OUT).size / 1024).toFixed(0);
console.log(`[travel-cities] 写入 ${path.relative(ROOT, OUT)}：${out.length} 城 / ${usedCodes.length} 国家 / ${kb} KB`);
console.log(`[travel-cities] 校订条目 ${usedCurated.size}/${CURATED.length}，数据集口径 POP_MAX >= ${POP_MIN}`);
