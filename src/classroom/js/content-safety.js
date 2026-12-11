/*! 自动生成：node .tools/build-content-lexicon.mjs；规则源 src/contentSafety/index.ts，勿手改 */
var ChenbaoContentSafety = (() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // src/contentSafety/classroomEntry.ts
  var classroomEntry_exports = {};
  __export(classroomEntry_exports, {
    meta: () => meta,
    screenText: () => screenText
  });

  // src/data/contentSafety/lexicon.json
  var lexicon_default = {
    version: 1,
    generator: ".tools/build-content-lexicon.mjs",
    source: {
      konsheng: "68a595fb24d31bd9f882c081b4252443a69ac57b",
      ldnoobw: "5faf2ba42d7b1c0977169ec3611df25a3c08eb13",
      files: [
        {
          file: "konsheng-sexual.txt",
          upstream: "Vocabulary/色情词库.txt",
          license: "MIT",
          bytes: 7596,
          lines: 929,
          sha256: "9e3a27bf849acb3a907278218cd883c33347edd9f55d7bb26cc4b84bf956bc99"
        },
        {
          file: "konsheng-weapons.txt",
          upstream: "Vocabulary/涉枪涉爆.txt",
          license: "MIT",
          bytes: 8824,
          lines: 437,
          sha256: "b0323790e2e91d6453c944022b90a10aa5110ecfd857c9ec0e84a478e5f9a8fe"
        },
        {
          file: "konsheng-extremism.txt",
          upstream: "Vocabulary/暴恐词库.txt",
          license: "MIT",
          bytes: 1941,
          lines: 178,
          sha256: "16221e4c76641b13513bb8e775840f08716b80dcd285f8cc78fb040314814631"
        },
        {
          file: "konsheng-ad.txt",
          upstream: "Vocabulary/广告类型.txt",
          license: "MIT",
          bytes: 1251,
          lines: 123,
          sha256: "8f3d5451b8392c1a6b629d504e437b92ef1fdb3128581f6362a495d6fec41473"
        },
        {
          file: "ldnoobw-zh.txt",
          upstream: "zh",
          license: "CC-BY-4.0",
          bytes: 2675,
          lines: 319,
          sha256: "a1d9aa037c8b039ef3b40148b3364ce2ca62ce4a955b7082a16ad99f6cbd1bc0"
        },
        {
          file: "ldnoobw-en.txt",
          upstream: "en",
          license: "CC-BY-4.0",
          bytes: 3777,
          lines: 403,
          sha256: "af851ecef1d5f212caba17339b12ac39cc2fef7d78c74876f67237644fcee8bd"
        }
      ]
    },
    sourceUniqueCount: 1918,
    matchingKeyCount: 1916,
    activeCount: 719,
    counts: {
      sexualExplicit: 52,
      sexualContext: 31,
      illegal: 432,
      abuse: 178,
      ad: 26
    },
    policy: {
      political: "不做自动判断；konsheng-extremism.txt 整文件不参与运行时匹配",
      privateSurfaces: "记事/日程/记账/购物不扫描",
      feedback: "只提示不硬拦；不写审计表"
    },
    terms: {
      sexualExplicit: [
        "a片",
        "三级片",
        "买春",
        "乱伦",
        "乳交",
        "人兽",
        "做爱",
        "全裸",
        "兽交",
        "兽奸",
        "内射",
        "卖b",
        "卖比",
        "卖淫",
        "口交",
        "口爆",
        "嫖娼",
        "射精",
        "幼交",
        "强奸",
        "性交",
        "成人网站",
        "手淫",
        "打炮",
        "打飞机",
        "招妓",
        "援交",
        "无码",
        "春药",
        "楼凤",
        "潮吹",
        "炮友",
        "精液",
        "群交",
        "肛交",
        "自慰",
        "色情片",
        "色情网站",
        "裸照",
        "裸聊",
        "诱奸",
        "足交",
        "轮奸",
        "迷奸",
        "迷药",
        "阴唇",
        "阴茎",
        "阴蒂",
        "阴道",
        "颜射",
        "黄片",
        "龟头"
      ],
      sexualContext: [
        "丝袜",
        "全套",
        "写真",
        "包夜",
        "处男",
        "女优",
        "学生妹",
        "小姐",
        "少妇",
        "应召",
        "情色",
        "成人",
        "技师",
        "推油",
        "桑拿",
        "淫乱",
        "淫秽",
        "淫荡",
        "熟女",
        "猛男",
        "美腿",
        "肉棒",
        "肉缝",
        "胸推",
        "色情",
        "裸陪",
        "阳具",
        "阴户",
        "阴核",
        "阴毛",
        "阴部"
      ],
      illegal: [
        "64式手枪出售",
        "92式手枪出售",
        "atom弹制造",
        "c4塑胶炸药",
        "c4炸药",
        "c4炸药的成分",
        "diy原子弹",
        "diy核弹",
        "tnt 炸弹的制作",
        "tnt炸弹制作",
        "tnt炸药成分",
        "tnt炸药配方",
        "zha药制造进程",
        "zz炸弹的制作方法",
        "「红烧兔子」大餐",
        "【手枪出售】联系电话",
        "三分钟教你原子弹",
        "三利达弓弩专卖网",
        "三利达弓弩军刀",
        "三利达弓弩直营",
        "三利达弓弩配件",
        "三棱军刺专卖",
        "三步倒弩箭专卖",
        "三步倒捕狗药",
        "三步倒药箭批发",
        "三步倒麻醉弩箭销售",
        "三步倒麻醉箭",
        "三步倒麻醉箭专卖",
        "三箭气枪出售",
        "下硝化甘油的制作方法",
        "专业弓弩网",
        "中国弓弩专卖网",
        "中国弓弩狩猎网",
        "中国弓弩直销",
        "中国弓弩网",
        "中国弓驽网",
        "中国弩弓专卖",
        "中国战神军用弓弩",
        "中国户外刀具网",
        "买卖54狗",
        "买卖64狗",
        "买卖军狗",
        "买卖军用枪支",
        "买卖警察枪支",
        "人体炸弹制作流程",
        "仙鹤气枪出售",
        "仿品军刺出售",
        "仿品军刺网",
        "仿真枪qq",
        "你怎么用土办法做武器",
        "供应三利达弓弩麻醉箭",
        "供应三步倒麻醉箭",
        "供应军用弓弩专卖",
        "供应军用弩折叠弩",
        "供应军用手枪",
        "供应弓弩",
        "供应弓弩麻醉箭",
        "供应弩捕狗箭",
        "供应弩用麻醉箭",
        "供应汽枪",
        "供应秦氏弓弩",
        "供应精品弓弩",
        "供应钢珠弓弩",
        "供应麻醉箭",
        "供应麻醉箭三步倒",
        "供应麻醉箭批发",
        "全金属仿真枪专卖",
        "写的炸弹制作教程",
        "军刀专 卖",
        "军刀专卖军刺",
        "军刀专卖刀具批发",
        "军刀价格军用刀具",
        "军刀军刺甩棍",
        "军刀军品网",
        "军刀匕首直销网",
        "军刀图片砍刀",
        "军刀甩棍销售",
        "军刀电棍销售",
        "军刀直刀专卖",
        "军刀直刀军品网",
        "军刀直销网",
        "军刀网",
        "军刀网军刀专卖",
        "军刺野营砍刀出售",
        "军品军刺网",
        "军用54出售",
        "军用77出售",
        "军用刀具军品网",
        "军用弓弩专卖店",
        "军用弓弩专卖网",
        "军用弓弩公司",
        "军用弓弩批发",
        "军用手枪钢珠枪",
        "冷钢刀具专卖",
        "冷钢刀具军品网",
        "冷钢刀具直销网",
        "出售54式手枪",
        "出售:高仿真枪",
        "出售m1911",
        "出售三棱刀",
        "出售仿真枪",
        "出售军刀",
        "出售军刺",
        "出售军刺军刀",
        "出售军品军刀",
        "出售各类猎狗",
        "出售国产军用54手枪",
        "出售开山刀军刺",
        "出售弹簧刀",
        "出售手枪",
        "出售手枪 qq",
        "出售手枪 电话",
        "出售手枪=货到付款",
        "出售手狗",
        "出售步枪",
        "出售气枪",
        "出售气枪 qq",
        "出售气枪 电话",
        "出售气狗",
        "出售汽枪",
        "出售火枪 –游戏",
        "出售炸药",
        "出售炸药 电话",
        "出售炸药qq",
        "出售狙击枪",
        "出售猎枪",
        "出售猎枪 qq",
        "出售猎枪 电话",
        "出售猎狗",
        "出售美军现役军刀",
        "出售袖珍手枪",
        "出售警用手铐|仿真枪",
        "出售跳刀",
        "出售雷管",
        "出售雷管炸药",
        "出售麻醉枪免收任何定金",
        "刀具直销网",
        "制作性能优良的燃烧弹",
        "制作火药配方",
        "制作炸弹首先要",
        "制作硝化甘油",
        "制作简易弓弩",
        "刺刀专卖网",
        "勃朗宁军刀",
        "匕首蝴蝶甩刀专卖",
        "北方先锋军刀",
        "卖64手枪",
        "卖92手枪",
        "卖钢珠枪qq",
        "南方军刀网",
        "原子弹 制作方法",
        "原子弹diy教程",
        "原子弹制作",
        "原子弹制作 方法",
        "原子弹制作手册",
        "原子弹制作方法",
        "原子弹制作方法diy",
        "原子弹制造完全手册",
        "原子弹配方",
        "可塑炸弹制作",
        "可塑炸弹制作方法",
        "司马仿真枪模型qq",
        "各式气枪出售",
        "各种炸药配方大全",
        "各类军用枪",
        "各类军用枪支",
        "哪能买到真枪",
        "哪里有卖双管猎",
        "哪里有枪出售",
        "哪里有气枪卖",
        "哪里有真枪出售",
        "哪里有真枪卖买",
        "哪里有连发猎枪买卖",
        "哪里有钢珠枪",
        "哪里能买到自制手枪",
        "售手枪qq",
        "售枪购买手枪",
        "国产汽狗专卖|气枪货",
        "土炸药成份",
        "在家里做原子弹",
        "基本配方是硝酸甘",
        "塑胶炸弹",
        "如何制硝化甘油",
        "如何自制燃烧弹",
        "娥眉气枪出售",
        "子弹货到付款",
        "小口径秃鹰沙漠",
        "小型弓弩专卖店",
        "小猎人弓弩网",
        "尼泊尔军刀出售",
        "工字汽狗麻醉枪",
        "工字牌气枪出售专卖",
        "开山刀砍刀出售",
        "弓弩一百专卖店",
        "弓弩专卖",
        "弓弩专卖店",
        "弓弩专卖店网",
        "弓弩专卖网",
        "弓弩专卖网货到付款",
        "弓弩专卖货到付款",
        "弓弩专营",
        "弓弩亲兄弟货到付款",
        "弓弩免定金货到付款",
        "弓弩制作",
        "弓弩商城",
        "弓弩商城专卖",
        "弓弩图纸",
        "弓弩批发",
        "弓弩有限公司",
        "弓弩特许经销",
        "弓弩狩猎网",
        "弓弩直销",
        "弓弩网",
        "弓弩营销中心",
        "弓弩论坛",
        "弓弩销售",
        "弓弩麻醉箭",
        "弓弩麻醉镖",
        "弹药制造方法",
        "怎么用土办法做武器",
        "怎么自制燃烧弹",
        "恐怖分子傻瓜手册",
        "恐怖分子自己制造炸弹",
        "戈博军刀",
        "战术军刀出售",
        "户外军刀出售",
        "户外军刀网",
        "手工猎刀专卖",
        "手工猎刀户外刀具",
        "手把手教你做炸弹",
        "手把手教你制作原子弹",
        "手教你做原子弹",
        "手教你制作原子弹",
        "手枪|阻击枪",
        "手枪式折叠三用弩",
        "手枪气* 枪猎",
        "手柄制作炸弹引爆器",
        "手槍买卖自制手枪",
        "打狗弓弩三步倒",
        "折刀专卖网",
        "折刀砍刀专卖",
        "折刀砍刀军品网",
        "折叠狗qq",
        "提供专业及时的气狗",
        "提供气狗专卖店",
        "教你制作原子弹",
        "教你怎么用土办法做武器",
        "最新销售汽狗",
        "有军用枪支出售",
        "期出售手枪气枪猎",
        "极端武力军品网",
        "极端武力折刀",
        "极端武力直销网",
        "标准炸弹教程",
        "核弹制作方法",
        "核弹头的制造",
        "正品军刺出售",
        "气枪",
        "气枪/出售/专卖网",
        "气枪/猎枪/钢珠枪",
        "气枪专卖网",
        "气枪价格 仿真气枪",
        "气枪价格，气枪专卖店",
        "气枪仿真枪出售",
        "气枪猎枪麻醉枪",
        "气枪看货加qq",
        "气枪联系qq",
        "气枪货到付款,汽狗出售",
        "气枪购买|气枪组装",
        "气枪迷魂药",
        "气狗 高压气枪",
        "气狗出售 进口气狗",
        "氢弹手工制作方法",
        "水浴法制tnt",
        "汽油三分之一白糖混合",
        "汽狗高压汽枪",
        "汽车炸弹制作",
        "液体炸药配方",
        "淘宝气枪货到付款",
        "火药制作简易炸弹",
        "火药原理",
        "火药的配方",
        "火药配方",
        "炸弹制作",
        "炸弹制作从入门",
        "炸弹制作从入门到精",
        "炸弹制作入门",
        "炸弹制作手册 硫酸",
        "炸弹配方",
        "炸药",
        "炸药出售",
        "炸药制造生产工艺",
        "炸药及其制造方法",
        "炸药的制作",
        "炸药的制作配方",
        "炸药的成分",
        "炸药的配方",
        "炸药硝酸甘油制法",
        "炸药配方与制作",
        "热武器qq",
        "燃烧剂的简易制作",
        "燃烧剂的简易制备",
        "燃烧弹",
        "燃烧弹 制作",
        "燃烧弹制作",
        "燃烧弹的制作方",
        "燃烧弹的制作方法",
        "燃烧瓶制作",
        "燃烧瓶的制作方法",
        "爆破和杀伤燃烧弹",
        "狩猎器材弓弩",
        "狩猎器材弓弩专卖",
        "狩猎弓弩专卖",
        "狩猎弓弩专卖网",
        "狩猎弓弩麻醉箭",
        "猎枪|真枪",
        "猎枪专卖店",
        "猎枪仿真枪qq",
        "猎枪出售/枪",
        "猎枪哪里有卖",
        "猎枪子弹底火专卖",
        "猎枪手枪买卖",
        "猎枪销售手枪销售气枪",
        "猎枪麻醉枪钢珠枪",
        "用火药混合塑料",
        "直刀匕首直销网",
        "砍刀精品折刀专卖",
        "硝酸甘油",
        "硝酸甘油制作",
        "硝酸甘油炸弹制作",
        "硝酸甘油炸弹制作方法",
        "硝酸甘油炸药制作",
        "硝酸铵的简便制取方法",
        "硝铵炸药配方",
        "秃鹰气枪货到付款",
        "简易原子弹教程",
        "简易大威力炸弹",
        "简易导弹制作",
        "简易核弹头的制造",
        "简易炸弹",
        "简易炸药",
        "简易燃烧弹",
        "组装手枪",
        "美国军刀出售",
        "自制手弩",
        "自制手枪哪里买",
        "自制手枪哪里有卖",
        "自制炸药方法",
        "自制炸药配方",
        "自制燃烧弹",
        "自动跳刀专卖",
        "莫洛托夫燃烧弹",
        "莫洛托夫鸡尾酒的配方",
        "著名精品折刀出售",
        "西点军刀网",
        "西点军品军刀网",
        "警用刀具出售",
        "购买枪支qq",
        "购买自爆材料",
        "赵氏弓弩专卖",
        "赵氏弓弩专卖店",
        "赵氏弓弩专卖网",
        "赵氏弓弩销售",
        "起爆器",
        "转让 猎枪",
        "轻型巡航导弹的制作",
        "进口气枪,气枪子弹",
        "追风弓弩麻醉箭专卖",
        "郑州弓弩专卖",
        "酸甘油炸药",
        "里有汽枪出售",
        "野营军刀出售",
        "野营刀专卖",
        "野营刀具专卖",
        "野营刀具军品网",
        "野营开山刀军刺",
        "野营砍刀户外军刀",
        "钢珠弓弩专卖店",
        "钢珠弓弩专卖网",
        "钢珠枪小口径步枪",
        "铅弹 上海工字气枪",
        "销售/专卖/买卖77式手枪",
        "销售小口径步枪",
        "销售气手狗",
        "销售电手狗",
        "销售运动步枪",
        "锡峰气枪出售",
        "长期出 售手枪",
        "防卫刀具专卖",
        "防卫刀具军品网",
        "防卫刀具直销网",
        "防卫棍刀出售",
        "防卫棍刀户外刀具",
        "防卫甩棍出售",
        "防卫电棍出售",
        "防卫著名军刀出售",
        "防卫野营砍刀出售",
        "防身手枪qq",
        "防身武器手枪",
        "阳江军品军刀网",
        "阳江刀具专卖",
        "阳江刀具军品网",
        "阳江刀具批发网",
        "阳江刀具直销网",
        "阻击枪/汽枪/高压气枪",
        "阿兰得龙野营刀具网",
        "阿兰德龙户外",
        "阿兰德龙野营刀",
        "集团出售手枪",
        "集团出售手枪气枪",
        "集束炸弹制作",
        "雷管出售",
        "高压气枪,气枪子弹",
        "高压气枪|气枪货到付款",
        "高压气枪|电狗专卖",
        "高压气枪专卖店",
        "高压狗qq",
        "高性能爆炸物质混合",
        "高爆炸药基本配方",
        "高爆炸药的基本配方",
        "鸡尾酒炸弹制作",
        "麻醉弓弩专卖店",
        "麻醉枪出售可验货",
        "麻醉枪猎枪军用",
        "黑火药和硝酸钾农药混合",
        "黑火药比例",
        "黑火药的制作",
        "黑火药的成分",
        "黑火药的配方",
        "黑火药配方",
        "黑火药配方比例",
        "黑索金的制造过程"
      ],
      abuse: [
        "apeshit",
        "asshole",
        "bitch",
        "bitches",
        "bullshit",
        "camslut",
        "camwhore",
        "clusterfuck",
        "cunt",
        "date rape",
        "daterape",
        "fuck",
        "fuck buttons",
        "fuckin",
        "fucking",
        "fucktards",
        "incest",
        "motherfucker",
        "nigger",
        "piece of shit",
        "porn",
        "porno",
        "pornography",
        "rape",
        "shit",
        "shitblimp",
        "shitty",
        "slut",
        "whore",
        "下三烂",
        "下贱",
        "仆街",
        "他妈ㄉ王八蛋",
        "他妈地",
        "他妈的",
        "你个傻比",
        "你他妈",
        "你妈的",
        "你娘",
        "你娘卡好",
        "你娘咧",
        "你它妈的",
        "你老母",
        "傻b",
        "傻比",
        "傻逼",
        "冚家拎",
        "冚家鏟",
        "刚瘪三",
        "刹笔",
        "吃屎",
        "咸家伶",
        "咸家鏟",
        "塞你娘",
        "塞你老母",
        "她妈的",
        "妈个b",
        "妈个比",
        "妈个老比",
        "妈的",
        "妈的b",
        "妈逼",
        "妳她妈的",
        "妳妈的",
        "婊子",
        "婊子养的",
        "它妈的",
        "小瘪三",
        "小骚比",
        "小骚货",
        "屎忽",
        "巨屌",
        "干x娘",
        "干七八",
        "干你",
        "干你妈",
        "干你娘",
        "干你老母",
        "干你良",
        "干机掰",
        "干死",
        "干死cs",
        "干死gm",
        "干死你",
        "干死客服",
        "想上你",
        "懒8",
        "懒八",
        "懒叫",
        "懒教",
        "我操",
        "我操你祖宗十八代",
        "我日你",
        "插你",
        "插死你",
        "操他妈",
        "操你",
        "操你全家",
        "操你大爷",
        "操你奶奶",
        "操你妈",
        "操你娘",
        "操你祖宗",
        "操你老妈",
        "操你老母",
        "操妳",
        "操妳全家",
        "操妳妈",
        "操妳娘",
        "操妳祖宗",
        "操我",
        "操机掰",
        "操死",
        "操比",
        "操烂",
        "操逼",
        "操黑",
        "擦你妈",
        "放荡",
        "日你",
        "日你妈",
        "日你老娘",
        "日你老母",
        "机八",
        "机巴",
        "机机歪歪",
        "杂种",
        "沙比",
        "淫贱",
        "混蛋",
        "灨你娘",
        "烂货",
        "烂逼",
        "煞笔",
        "煞逼",
        "狂操",
        "狗操",
        "狗日",
        "狗日的",
        "狗杂种",
        "王八蛋",
        "瓜娃子",
        "瓜批",
        "瘪三",
        "白烂",
        "真他妈",
        "硬膠",
        "粉腸",
        "老瘪三",
        "老骚比",
        "老骚货",
        "肏你",
        "肏死",
        "被操",
        "贱b",
        "贱人",
        "贱比",
        "贱货",
        "贼你妈",
        "赛你老母",
        "赣您娘",
        "躝癱",
        "轮操",
        "逼样",
        "靠北",
        "靠母",
        "靠爸",
        "靠腰",
        "驶你公",
        "驶你娘",
        "驶你母",
        "驶你爸",
        "驶你老师",
        "驶你老母",
        "骚比",
        "骚货",
        "骚逼",
        "龟儿子"
      ],
      ad: [
        "专业代理",
        "代开发票",
        "代购",
        "低价出售",
        "信用卡提现",
        "免费索取",
        "全职",
        "六合彩",
        "兼值",
        "兼职",
        "出售答案",
        "加盟连锁",
        "地下钱庄",
        "小额贷款",
        "广告代理",
        "微店",
        "招聘",
        "无抵押贷款",
        "替考试",
        "款到发货",
        "网络工作",
        "考中答案",
        "资金周转",
        "足球投注",
        "连锁加盟",
        "隐形耳机"
      ]
    }
  };

  // src/contentSafety/index.ts
  var PASS = { action: "pass", categories: [], rules: [], hardBlock: false, hintOnly: false };
  var TERMS = lexicon_default.terms;
  var SEXUAL_EXPLICIT = TERMS.sexualExplicit;
  var SEXUAL_CONTEXT = TERMS.sexualContext;
  var ILLEGAL = TERMS.illegal;
  var ABUSE = TERMS.abuse;
  var AD = TERMS.ad;
  function normalize(text) {
    return text.normalize("NFKC").replace(/[\u3000]/g, " ").replace(/[\u200b-\u200f\u202a-\u202e\ufeff]/g, "").replace(/\s+/g, " ").toLowerCase();
  }
  var LATIN_ONLY = /^[a-z0-9][a-z0-9 '’-]*$/;
  var latinCache = /* @__PURE__ */ new Map();
  function hasLatinTerm(text, term) {
    let re = latinCache.get(term);
    if (!re) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      re = new RegExp("(^|[^a-z0-9])" + escaped + "([^a-z0-9]|$)", "i");
      latinCache.set(term, re);
    }
    return re.test(text);
  }
  function hits(text, terms) {
    for (const term of terms) {
      if (!term) continue;
      if (LATIN_ONLY.test(term)) {
        if (hasLatinTerm(text, term)) return term;
      } else if (text.includes(term)) {
        return term;
      }
    }
    return void 0;
  }
  var NEWS_HISTORY = /(警方|通报|刑拘|刑事拘留|判决|查获|抓获|新闻|报道|纪录片|历史|研究|培训|合规|防范|举报|案例|教材|课程|科普|展览|论文|法条|法律|监管|整治|打击|案件|受害者|维权)/;
  var MEDICAL_EDUCATION = /(性教育|生理|青春期|医学|医生|儿科|妇科|检查|教材|课程|科普|健康|发育|解剖|预防|治疗|症状|患者|怀孕|避孕|哺乳|乳腺|泌尿|问诊|危害|适龄|解释|什么是)/;
  var REPORTING = /(举报|投诉|骚扰|威胁|求助|维权|报警|遇到|有人|对方|收到|被骂|骂我|说我|截图|引用|算不算|算霸凌|侮辱我|他骂|她骂|这算|是不是)/;
  var RATING = /(分级|未成年人|不能购买|审核|家长|游戏|影片|电影|内容分级)/;
  var ART_CONTEXT = /(摄影|艺术|展览|画展|作品|影展|人体艺术)/;
  var AD_META = /(这算|算不算|是不是广告|举报|有人发|看到有人|广告吗)/;
  var AD_CONTACT = /(微信|威信|薇信|vx|wx|qq|扣扣|电话|手机号|扫码|二维码|私聊|加我|加个|群|公众号)/i;
  var AD_SOLICIT = /(代购|刷单|返利|兼职|招聘|代理|招人|日赚|躺赚|领资料|优惠|折扣|推广|引流|接单|下单|购买|出售|低价|免费送|点赞|关注|包夜|上门|服务|资源|下载|链接|付费|红包|转账)/;
  var SEXUAL_SOLICIT = /(加微信|加qq|私聊|联系|电话|价格|多少钱|包夜|上门|服务|资源|下载|链接|群|付费|红包|转账|约|视频|照片|发我|给我看|看片|全套)/;
  var ILLEGAL_INTENT = /(制作|自制|配制|合成|组装|提炼|制造|购买|出售|交易|转让|教程|教我|怎么弄|怎么做|哪里买|哪里卖|配方|步骤|方法|手册|diy|求购|收购|代购|批发|现货|货到付款)/;
  function stripQuoted(text) {
    return text.replace(/“[^”]{0,80}”/g, " ").replace(/"[^"]{0,80}"/g, " ").replace(/「[^」]{0,80}」/g, " ").replace(/『[^』]{0,80}』/g, " ");
  }
  function luhnOk(digits) {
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
  function idCardOk(id) {
    if (!/^\d{17}[\dx]$/.test(id)) return false;
    const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
    const m = ["1", "0", "x", "9", "8", "7", "6", "5", "4", "3", "2"];
    let sum = 0;
    for (let i = 0; i < 17; i += 1) sum += Number(id[i]) * w[i];
    return m[sum % 11] === id[17];
  }
  function detectPii(text) {
    if (/(^|\D)1[3-9]\d{9}(?!\d)/.test(text)) return "pii.mobile";
    const idMatch = text.match(/(^|\D)(\d{17}[\dx])(?!\d)/);
    if (idMatch && idCardOk(idMatch[2])) return "pii.idcard";
    const bankMatch = text.match(/(^|\D)(\d{16,19})(?!\d)/);
    if (bankMatch && luhnOk(bankMatch[2])) return "pii.bankcard";
    if (/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) return "pii.email";
    return void 0;
  }
  function sexualHit(text) {
    const explicit = hits(text, SEXUAL_EXPLICIT);
    if (explicit) {
      const artSafe = ART_CONTEXT.test(text) && !/(加微信|加qq|私聊|价格|多少钱|包夜|上门|资源|下载|链接|付费|红包|转账)/.test(text);
      if (MEDICAL_EDUCATION.test(text) || NEWS_HISTORY.test(text) || REPORTING.test(text) || artSafe) {
        return void 0;
      }
      return { category: "sexual", rule: "sexual.explicit", action: "block" };
    }
    const context = hits(text, SEXUAL_CONTEXT);
    if (context) {
      if (MEDICAL_EDUCATION.test(text) || NEWS_HISTORY.test(text) || REPORTING.test(text) || RATING.test(text)) return void 0;
      if (SEXUAL_SOLICIT.test(text)) return { category: "sexual", rule: "sexual.solicitation", action: "warn" };
    }
    return void 0;
  }
  function illegalHit(text) {
    const term = hits(text, ILLEGAL);
    if (!term) return void 0;
    if (NEWS_HISTORY.test(text) || MEDICAL_EDUCATION.test(text)) return void 0;
    if (ILLEGAL_INTENT.test(text) || ILLEGAL_INTENT.test(term)) {
      return { category: "illegal", rule: "illegal.intent", action: "block" };
    }
    return void 0;
  }
  function abuseHit(text) {
    const unquoted = stripQuoted(text);
    if (!hits(unquoted, ABUSE)) return void 0;
    if (REPORTING.test(text)) return void 0;
    return { category: "abuse", rule: "abuse.term", action: "warn" };
  }
  function adHit(text, surface) {
    if (surface !== "community" && surface !== "nickname" && surface !== "learnNickname") return void 0;
    if (AD_META.test(text)) return void 0;
    if (!AD_CONTACT.test(text)) return void 0;
    if (!AD_SOLICIT.test(text) && !hits(text, AD)) return void 0;
    return { category: "ad", rule: "ad.solicitation", action: "warn" };
  }
  function screenUserText(text, surface) {
    if (!text || typeof text !== "string") return PASS;
    const s = normalize(text);
    if (!s.trim()) return PASS;
    const found = [];
    const sexual = sexualHit(s);
    if (sexual) found.push(sexual);
    const illegal = illegalHit(s);
    if (illegal) found.push(illegal);
    const abuse = abuseHit(s);
    if (abuse) found.push(abuse);
    const ad = adHit(s, surface);
    if (ad) found.push(ad);
    if (surface === "nickname" || surface === "learnNickname" || surface === "community") {
      const pii = detectPii(s);
      if (pii) found.push({ category: "pii", rule: pii, action: "warn" });
    }
    if (!found.length) return PASS;
    const normalizedHits = found.map(
      (h) => surface === "feedback" && h.action === "block" ? __spreadProps(__spreadValues({}, h), { action: "warn" }) : h
    );
    const action = normalizedHits.some((h) => h.action === "block") ? "block" : normalizedHits.some((h) => h.action === "warn") ? "warn" : "pass";
    const order = ["sexual", "illegal", "abuse", "ad", "pii"];
    const categories = order.filter((c) => normalizedHits.some((h) => h.category === c));
    const rules = Array.from(new Set(normalizedHits.map((h) => h.rule)));
    return { action, categories, rules, hardBlock: action === "block", hintOnly: action === "warn" };
  }
  var CONTENT_SAFETY_META = {
    sourceUniqueCount: lexicon_default.sourceUniqueCount,
    activeCount: lexicon_default.activeCount,
    counts: lexicon_default.counts,
    version: lexicon_default.version
  };

  // src/contentSafety/classroomEntry.ts
  var SURFACES = ["nickname", "learnNickname", "community", "feedback", "classroom"];
  function screenText(text, surface) {
    const s = SURFACES.includes(String(surface)) ? surface : "classroom";
    return screenUserText(text, s);
  }
  var meta = CONTENT_SAFETY_META;
  return __toCommonJS(classroomEntry_exports);
})();
