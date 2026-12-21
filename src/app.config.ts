export default defineAppConfig({
  plugins: {
    // 微信同声传译（语音转写 ASR，F05）：需在小程序后台「设置-第三方设置-插件管理」
    // 添加该插件后生效；version 以后台插件管理页显示的最新稳定版为准。
    // H5 构建忽略 plugins 字段，仅 weapp 生效。
    WechatSI: {
      version: '0.3.5',
      provider: 'wx069ba97219f66d99'
    }
  },
  pages: [
    // 登录页放在首位 = 入口页：根路径先到登录页，已登录则立即跳转，
    // 避免"先渲染受保护内容再重定向"的闪现。
    'pages/login/index',
    'pages/briefing/index',
    'pages/inbox/index',
    'pages/library/index',
    'pages/calendar/index',
    'pages/mine/index',
    // 2026-10-26 IA 瘦身：订阅/账单/额度与偏好设置从「我的」页拆成二级页。
    // 都不是 tabBar（navigateTo 进入，系统返回手势可回「我的」）。
    'pages/membership/index',
    'pages/prefs/index',
    'pages/report/index',
    // 2026-10-27：全站唯一的 AI 对话入口（原晨报页底部输入条 + 全局悬浮球已移除）
    'pages/assistant/index',
    'pages/search/index',
    // 2026-11-20：旅行规划（结论先行 + 预算明细 + 风险矩阵 + 行前清单）。
    // 行程参数由用户自选；票价/营业时间/预约名额不进代码，页面显式列为待核实项。
    'pages/travel/index',
    // pages/history 已于 2026-10-25 并入热点页「最近浏览」区（IA 瘦身：13 → 12 页）
    'pages/shopping/index',
      'pages/ledger/index',
      // 记账导入 + 数据来源授权（2026-11-27）：文件只在本机解析，不上传
      'pages/ledgerImport/index',
    // 省心买 · 小程序原生页（阶段 B 第一期）：小程序端不再复制外链，改为跳本页
    'pages/sxm/index',
      'pages/learn/index',
      'pages/learnDetail/index',
      // 词汇记忆（百词斩式）：2026-11-27 学习页重组新增。四档评分 + 间隔重复，
      // 每天有到期复习队列；?lang= 指定语种。
      'pages/learnWords/index',
      // 词汇闯关（2026-12-10）：一题一动作 + 配图四选一 + SM-2；先用 24 词闭环跑通。
      'pages/wordDrill/index',
      'pages/learnCommunity/index',
      // 定级测评（2026-12-03）：9 道词义题定起点，?lang= 指定语种。
      // 不做 N1/N2 空壳级别 —— 课程只到 N3/B1/TOPIK 3，结果页如实说明覆盖上限。
      'pages/learnPlacement/index',
    // 题库（接入批次 2/6）：列表 / 搜索 / 体系与学科筛选；数据目前只来自本机题库
    'pages/questionBank/index',
    // 题库答题页（接入批次 4/6）：?id= 定位题目，结果页在同一页内完成
    // 2026-12-05 v4 IA（M-3）：已并入题库页答题视图；本路由降为兼容转发壳。
    'pages/questionBankAnswer/index',
    // 题库错题本（接入批次 5/6）：本机答题记录 + 题库联查，读失败有独立失败态
    // 2026-12-05 v4 IA（M-2）：已并入题库页「错题本」chip；本路由降为兼容转发壳。
    'pages/questionBankMistakes/index',
    // 题库批量导入（入口在题库列表头部）：文件 / 粘贴 → 确认 → 分批写入 → 结果明细
    // 2026-12-05 v4 IA（M-4）：已并入题库页「导入」chip；本路由降为兼容转发壳。
    'pages/questionBankImport/index',
    // 2026-11-10：历年真题库（第三方链接索引，试卷本体不落本地）
    // 2026-12-05 v4 IA（M-1）：真题已并入题库页；本路由降为兼容转发壳，
    // 进入即 redirectTo /pages/questionBank/index?view=papers，不计导航页。
    'pages/papers/index',
    // 模拟考试：卷面结构来自历年真题库，题目来自本地题库（见 data/mockExam.ts）
    'pages/mockExam/index',
    // 2026-12-13：看题 + 自评（开放题 / 过程分题）：摊开官方评分标准，用户自己评
    'pages/paperSelfAssess/index',
    // 2026-12-05 v4 IA（M-5）：成绩单已并入 mockExam?view=result；本路由降为兼容转发壳。
    'pages/mockExamResult/index',
    // 2026-10-28：行情与测算（黄金/外汇，模拟行情）。仅 H5 渲染终端 UI，
    // weapp 渲染「仅网页版可用」占位；非 tabBar 页（navigateTo 进入）。
    'pages/trade/index',
    // 2026-10-28：运动（跑步记录，设计稿 p43–p46）。四屏（首页/记录中/单次/记录）
    // 用单页内的视图切换实现，不拆路由 —— 它们是"同一条记录的四个视角"。
    'pages/sport/index',
    // 2026-10-28：通知中心（设计稿 p17），只展示真实发生过的事件
    'pages/notify/index',
    // 图书库接入预留（2026-12-09）：路由始终注册，但不是 tabBar；「我的」页入口由
    // src/config/bookLibrary.ts 的 BOOK_LIBRARY_ENTRY_ENABLED 控制（默认 false）。
    // 数据层见 src/services/bookLibrary.ts（当前返回空数组，不迁数据）。
    'pages/bookLibrary/index',
    // 2026-12-13：大题「纸面作答」H5 原型（GoodNotes 式手写）。新页 + 新路由，
    // 不改任何既有页面与路由行为；非 H5 环境只渲染说明卡（小程序 canvas 无压感）。
    'pages/paperWrite/index'
  ],
  // 定位权限（weapp 生效，H5 忽略）：晨报天气城市自动定位 + 运动轨迹记录
  // ⚠️ 文案必须与 location.ts / sportLocation.ts 的真实行为一致（2026-10-12 合规修正）：
  // 原文写「坐标不存储」——不存储属实，但**漏了会把坐标发给第三方**做逆地理编码，
  // 属于告知不完整。微信授权弹层的文案是用户决定是否授权的唯一依据，不能只说对自己有利的部分。
  // 2026-10-13 再补：该第三方是 **api.bigdatacloud.net（境外服务）**，此环节可能构成个人信息出境，
  // 只写「第三方」仍不完整，故补「境外」二字。
  // 2026-12-10：同一 scope 也用于运动轨迹。轨迹不发往逆地理服务，只存本机；
  // 不能再用「只用于天气」的旧文案（用途与代码不一致 = 告知不实）。
  permission: {
    'scope.userLocation': {
      desc: '用于获取所在城市的天气与晨报，以及记录运动轨迹。城市解析会把坐标发送至第三方境外地图服务（坐标不做存储）；运动轨迹保存在本机，不发送给该服务'
    }
  },
  requiredPrivateInfos: ['getLocation'],
  window: {
    backgroundTextStyle: 'light',
    navigationBarBackgroundColor: '#FFF3EC',
    navigationBarTitleText: '私人晨报助理',
    navigationBarTextStyle: 'black'
  },
  tabBar: {
    // 2026-10-24 无障碍修正：原 #999999（2.85:1）/ #FF7A45（2.59:1）双双不达 WCAG AA 4.5:1。
    // 未选中改 $color-text-tertiary 同值 #657080（5.02:1）；选中改 sunrise 的 strong 变体
    // #C7371A（白底 5.26:1）—— tabBar 选中态承载「当前在哪个页」的导航信息，必须可读。
    color: '#657080',
    selectedColor: '#C7371A',
    backgroundColor: '#FFFFFF',
    borderStyle: 'white',
    // 2026-12-05 v4 IA：晨报 / 学习 / 热点 / 日程 / 我的。
    // 学习升级为 Tab；收件箱降级为普通页（从晨报首屏卡与「我的」进入）。
    list: [
      {
        pagePath: 'pages/briefing/index',
        text: '晨报',
        // 微信 tabBar 仅支持 png（svg 真机不显示），统一用 tabbar-png
        iconPath: 'assets/tabbar-png/briefing.png',
        selectedIconPath: 'assets/tabbar-png/briefing-selected.png'
      },
      {
        pagePath: 'pages/learn/index',
        text: '学习',
        iconPath: 'assets/tabbar-png/learn.png',
        selectedIconPath: 'assets/tabbar-png/learn-selected.png'
      },
      {
        pagePath: 'pages/library/index',
        text: '热点',
        iconPath: 'assets/tabbar-png/library.png',
        selectedIconPath: 'assets/tabbar-png/library-selected.png'
      },
      {
        pagePath: 'pages/calendar/index',
        text: '日程',
        iconPath: 'assets/tabbar-png/calendar.png',
        selectedIconPath: 'assets/tabbar-png/calendar-selected.png'
      },
      {
        pagePath: 'pages/mine/index',
        text: '我的',
        iconPath: 'assets/tabbar-png/mine.png',
        selectedIconPath: 'assets/tabbar-png/mine-selected.png'
      }
    ]
  }
})
