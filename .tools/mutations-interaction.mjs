/**
 * mutations-interaction.mjs —— 证明 verify-interaction-fixes.mjs 新增组（A/L/M + K）的断言有判别力。
 *
 * 2026-10-25 补：当晚新增的 K（修改密码）/L（文章视频）/M（宫格）断言此前没有反向变异，
 * 违反「改坏必须能 FAIL」铁律 —— 本文件补齐。每条对应一种真实可能犯的错。
 *
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // K 组：改密不走旧密码 sudo = 任何人拿到手机都能改密（安全措施被架空）
    label: '修改密码丢掉旧密码参数（绕过 sudo 校验）',
    file: 'src/pages/mine/index.tsx',
    from: 'resetPasswordForOld({ oldPassword: oldPwd, newPassword: newPwd })',
    to: 'resetPasswordForOld({ oldPassword: \'\', newPassword: newPwd })',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // K 组：两次输入一致性校验被删 = 手滑设错把自己锁在外面
    label: '修改密码删掉两次一致性校验',
    file: 'src/pages/mine/index.tsx',
    from: 'if (newPwd !== confirmPwd) {',
    to: 'if (false) {',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // U 组：隐藏态不再被识别 = 切后台照样按次计费（「隐藏即停」被改掉的缺陷形态）
    label: '交易页不再识别隐藏态（切后台继续轮询计费）',
    file: 'src/pages/trade/index.tsx',
    from: "    const sync = (): void => setDocHidden(document.visibilityState === 'hidden');",
    to: '    const sync = (): void => setDocHidden(false);',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // U 组：失败退回静默（用户只看到徽标变回模拟行情，不知道为什么）
    label: '行情失败不再给可见提示（退回静默回退）',
    file: 'src/pages/trade/index.tsx',
    from: '        setFeedDown(true);',
    to: '        setFeedDown(false);',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // A 组：点卡片不开文章视图（回退到「点了没反应」缺陷形态）
    label: '热点卡片点击不再打开站内文章视图',
    file: 'src/pages/library/index.tsx',
    from: 'setArticle(item);',
    to: 'setArticle(null);',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // A 组：阅读原文的打开动作被删（链接能力的根）
    label: '阅读原文丢掉 openExternalPage 调用',
    file: 'src/pages/library/index.tsx',
    from: 'void openExternalPage(item.url)',
    to: 'void Promise.resolve(item.url)',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // L 组：正文兜底被砍（content 缺失的旧缓存条目会渲染空白）
    label: '站内正文不再退回 summary（content 缺失即空白）',
    file: 'src/pages/library/index.tsx',
    from: '{digestText(item.content || item.summary, digestMode)}',
    to: '{digestText(item.content, digestMode)}',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // L 组：视频板块空数组也渲染（假加载态回归）。锚点带 ScrollView 行 —— 该条件串在本页出现 2 次
    //（sectionBar 与 ScrollView），不带上下文会被唯一性检查拦下
    label: '视频板块空数组也渲染（丢失条件隐藏）',
    file: 'src/pages/library/index.tsx',
    from: '{!searchMode && videos.length > 0 ? (\n            <ScrollView scrollX className={styles.videoScroll}',
    to: '{!searchMode ? (\n            <ScrollView scrollX className={styles.videoScroll}',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // L 组：两条管线的 content 上限被改小（站内阅读退化回卡片摘要长度）
    label: 'webSearch content 上限 1000 退回 120',
    file: 'cloudfunctions/webSearch/index.js',
    from: 'content: clampSummary(summary, 1000),',
    to: 'content: clampSummary(summary, 120),',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // M 组：宫格被拆（功能入口回到散落状态）
    label: '功能宫格容器类名被改（宫格断言失锚）',
    file: 'src/pages/mine/index.tsx',
    from: '<View className={styles.featureGrid}>',
    to: '<View className={styles.featureGridOld}>',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // M 组：宫格搜索入口被删（少一个一等入口）
    label: '宫格搜索入口路由被删',
    file: 'src/pages/mine/index.tsx',
    // 2026-10-28：宫格在「搜索」后面又加了运动/通知两项，这一行末尾变成 `},`。
    // 锚点必须跟着改（要求"正好 1 次"，不匹配就是 ERROR），别放宽成子串匹配。
    from: "          { icon: '🔍', label: t('mine.gridSearch'), url: '/pages/search/index' },\n",
    to: '',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // M7：H5 端不再开独立服务（服务外放退化成跳原生简化页）
    label: '省心买 H5 分支退化成页内跳转（独立服务不再外放）',
    file: 'src/pages/mine/index.tsx',
    from: "    if (isH5) {\n      void openExternalPage(SXM_ENTRY_URL).then((r) => {",
    to: "    if (false) {\n      void openExternalPage(SXM_ENTRY_URL).then((r) => {",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // M7：小程序端不再进原生页（退回复制外链的旧形态）
    label: '省心买小程序分支退回复制外链',
    file: 'src/pages/mine/index.tsx',
    from: "    Taro.navigateTo({ url: '/pages/sxm/index' });\n  };",
    to: "    Taro.navigateTo({ url: '/pages/shopping/index' });\n  };",
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // N：晨报页快捷工具行被删（工具融进主 页的成果回退）
    label: '晨报快捷工具行被删（TOOL_TILES 清空）',
    file: 'src/pages/briefing/index.tsx',
    from: "  { icon: '🛒', label: 'mine.gridShopping', url: '/pages/shopping/index' },",
    to: '',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // I 组：时效闸被删（旧闻重新顶横幅）
    label: '突发识别时效闸被删（48h 旧闻也触发）',
    file: 'src/utils/burst.ts',
    from: 'if (!isFresh(item?.createTime)) continue;',
    to: ';',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // I 组：多源交叉判定被删（level 2 分级失效，退回单词判定）
    label: '突发识别多源交叉判定被删',
    file: 'src/utils/burst.ts',
    from: 'if (sources.size >= 2) {',
    to: 'if (false) {',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
  {
    // O 组：账单金额过滤被删（0 元/负数账单转存会造出脏流水）
    label: 'extract 账单金额过滤被删',
    file: 'cloudfunctions/extract/index.js',
    from: ".filter((b) => b && typeof b.amount === 'number' && b.amount > 0)",
    to: '.filter((b) => b)',
    cmd: 'node .tools/verify-interaction-fixes.mjs'
  },
    {
      // P 组：促销码到期日比较翻转（过期码也能兑 —— 活动截止闸失效）
      label: '促销码 goodUntil 比较翻转（过期码可兑）',
      file: 'src/utils/promo.ts',
      from: "if (todayStr() > hit.goodUntil) return { ok: false, reason: 'expired' };",
      to: 'if (false) return { ok: false, reason: \'expired\' };',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组（2026-11-27 复验 P1-2）：ref 守卫上界改回候选池长度
      //   ⇒ 模型只看见前 8 条素材，却能引用第 9/10 条 ⇒ 贴上"从未见过"的素材链接（假溯源）
      label: 'ref 守卫上界改回 newsItems.length（模型没见过的素材链接会被贴上）',
      file: 'cloudfunctions/webSearch/intel-url.js',
      from: 'const maxRef = Math.min(LLM_MATERIAL_WINDOW, pool.length);',
      to: 'const maxRef = pool.length;',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组（2026-12-05 修锚点）：2026-12-03 起「以 ref 为准」—— 自述来源与 ref 冲突时
      // 不再丢链接，而是把**展示来源改写成素材真实来源**。所以这条变异改打「来源改写」这一步：
      // 改写一去掉，界面就会拿模型自述（可能编造）的来源，配上另一条素材的链接 ⇒ 假溯源。
      label: '来源不再按 ref 改写成素材真实来源（自述来源配别的素材链接 ⇒ 假溯源）',
      file: 'cloudfunctions/webSearch/intel-url.js',
      from: "const source = src && src.source ? String(src.source) : '';",
      to: "const source = '';",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组（2026-12-03 审计 S7 后）：ref 有效但自述来源不符时又丢掉 url
      //   ⇒ 付费档情报不可点原文（免费档带 url），能力与档位倒挂。
      label: '来源不符时丢掉 url（付费档情报又不可点原文）',
      file: 'cloudfunctions/webSearch/intel-url.js',
      from: '  return url\n    ? { url, source, refOk: true, sourceOk: sameAsRef, ...(sourceRewritten ? { sourceRewritten, declaredSource: declared } : {}) }',
      to: '  return url && sameAsRef\n    ? { url, source, refOk: true, sourceOk: true }',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组：素材窗口被放大到超过候选池 ⇒ 又能引用模型没见过的第 9/10 条
      label: '素材窗口常量被放大到 20（又能引用模型没见过的素材）',
      file: 'cloudfunctions/webSearch/intel-url.js',
      from: 'const LLM_MATERIAL_WINDOW = 8;',
      to: 'const LLM_MATERIAL_WINDOW = 20;',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组：素材切片写死 8（与提示词/守卫不再同源 ⇒ 窗口一旦漂移就复发）
      label: '素材切片写死 8（不再用窗口常量）',
      file: 'cloudfunctions/webSearch/index.js',
      from: 'newsItems.slice(0, LLM_MATERIAL_WINDOW)',
      to: 'newsItems.slice(0, 8)',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M103 组：提示词里的编号范围写死 1-8（与守卫上界不再同源）
      label: '提示词里的 ref 范围写死 1-8（不再用窗口常量）',
      file: 'cloudfunctions/webSearch/index.js',
      // ① items 与 groups 两处都写 ref 范围 ⇒ 带上「① items」这一句才唯一
      from: "ref 填该条依据的素材编号（1-' + LLM_MATERIAL_WINDOW + '）；",
      to: "ref 填该条依据的素材编号（1-8）；",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M104 组（复验 P1-1）：组内条目不再回填 url ⇒ 订阅档分组卡里没有原文链接、也不渲染分享按钮
      // 2026-12-05 修锚点：并行会话把 source 那行改成「resolved.source 优先」，原 from 整行已不存在。
      // 锚点只取真正承载 url 的那半句，意图不变。
      label: '分组条目不再回填 url（订阅档分组卡失去原文链接）',
      file: 'cloudfunctions/webSearch/index.js',
      from: "source: resolved.source\n                  ? String(resolved.source).slice(0, 20)\n                  : String(it.source || '综合').slice(0, 20),\n                ...(resolved.url ? { url: resolved.url } : {})",
      to: "source: resolved.source\n                  ? String(resolved.source).slice(0, 20)\n                  : String(it.source || '综合').slice(0, 20),",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M104 组：提示词里分组条目不再要求 ref ⇒ 云端拿不到素材编号，url 无法回填
      label: '提示词里分组条目不再要求 ref（云端拿不到素材编号）',
      file: 'cloudfunctions/webSearch/index.js',
      from: "'items（该组下的资讯条目，每条含 text ≤40 字、source，以及 ref 填该条依据的素材编号（1-' + LLM_MATERIAL_WINDOW + '）——与 ① 的 items 同一套编号）。'",
      to: "'items（该组下的资讯条目，每条含 text ≤40 字与 source）。'",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M71 组（2026-12-05 补 D1）：导出前的列口径确认被去掉 ⇒ 用户拿到的文件里有哪些列，
      // 仍然只写在代码里（旧文案首屏常驻说明被密度批次删掉后，这是最后的兜底）
      label: '导出前的列口径确认被删掉（口径只藏在代码里）',
      file: 'src/pages/ledger/index.tsx',
      from: 'const r = await Taro.showModal({',
      to: 'const r = await Taro.showActionSheet({',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M71 组：用户点了「取消」也照样导出 ⇒ 等于没有确认环节
      label: '取消列口径确认也照样导出（用户没看见口径就拿到文件）',
      file: 'src/pages/ledger/index.tsx',
      from: 'if (!confirmed) return;',
      to: 'if (false) return;',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M71 组：中文口径漏列 ⇒ 用户以为 CSV 里没有这一列（口径比真实表头少 ⇒ 说错话）
      label: '中文列口径漏掉 externalId（用户以为 CSV 没有这一列）',
      file: 'src/store/language.ts',
      from: '、创建时间、外部流水号（externalId）',
      to: '、创建时间',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M71 组：英文口径少一列 ⇒ 中英口径与真实表头对不上
      label: '英文列口径少列 categoryName（口径与真实表头对不上）',
      file: 'src/store/language.en.ts',
      from: 'CSV columns: id, date, kind, categoryId, categoryName, amount, note, createdAt, externalId',
      to: 'CSV columns: id, date, kind, categoryId, amount, note, createdAt, externalId',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M71 组：JSON 口径漏掉预算 ⇒ 用户以为导出不含预算数据
      label: 'JSON 列口径漏掉 budget（用户以为导出不含预算）',
      file: 'src/store/language.ts',
      from: '、budget（预算）',
      to: '、预算',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M108 组（2026-12-05）：从长列表切到答题不再复位 ⇒ 答案视图停在列表滚过的位置
      label: '题库切到答题时不再复位滚动（答案视图停在半截）',
      file: 'src/pages/questionBank/index.tsx',
      from: '      void Taro.pageScrollTo({ scrollTop: 0, duration: 0 });',
      to: '      /* MUT: 切段不复位滚动 */',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M108 组：返回列表不再还原位置 ⇒ 用户每次都要重新滚回刚才那一题
      label: '从答题返回列表不再还原滚动位置',
      file: 'src/pages/questionBank/index.tsx',
      from: '      void Taro.pageScrollTo({ scrollTop: listScrollTop.current, duration: 0 });',
      to: '      /* MUT: 返回不还原滚动位置 */',
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M108 组：错题本重做丢来源 ⇒ 返回固定回题库（用户点的错题本段被丢掉）
      label: '错题本重做不传 from=mistakes（返回丢失来源）',
      file: 'src/pages/questionBank/index.tsx',
      from: "  const redoMistake = (id: string) => enterAnswer(id, 'mistakes');",
      to: "  const redoMistake = (id: string) => enterAnswer(id, 'mine');",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    },
    {
      // M108 组：返回写死 mine ⇒ 即使记住了来源也回不去
      label: '答题返回写死 mine（来源 tab 被忽略）',
      file: 'src/pages/questionBank/index.tsx',
      from: '    setTab(answerFrom);',
      to: "    setTab('mine');",
      cmd: 'node .tools/verify-interaction-fixes.mjs'
    }
  ];
