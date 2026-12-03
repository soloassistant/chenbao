/**
 * 变异用例：证明「结构化比价（P-01 · 免 key）」这批断言**有判别力**。
 *
 * 每条变异对应一个真实失败模式；判据必须因此变红（CAUGHT）。
 * 变异对象必须是没有未提交改动的文件 —— 所以本文件在提交之后才跑：
 *   node .tools/mutation-verify.mjs .tools/mutations-price-compare.mjs
 */
export default [
  {
    // 不截断：LLM 一次 dump 20 行就原样铺满页面（比价卡变价格墙，且放大错误链接面积）。
    label: '比价行不设上限（LLM 返回多少行就渲染多少行）',
    file: 'cloudfunctions/chat/index.js',
    from: '  const rows = [...jdRows, ...llmRows].slice(0, MAX_COMPARE_ROWS);',
    to: '  const rows = [...jdRows, ...llmRows];',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 不校验价格：0 / 负数 / NaN 都进比价卡 ⇒ 用户看到「￥0 最低」，比没结果更糟。
    label: '非法价格（0 / 负数 / NaN）不再丢弃',
    file: 'cloudfunctions/chat/index.js',
    from: '    if (!platform || !Number.isFinite(price) || price <= 0) continue;',
    to: '    if (!platform) continue;',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 日限只写在提示里、不真的拦 ⇒ 脚本照样无限刷，钱照烧。
    label: '日限用尽仍继续调 LLM（限制形同虚设）',
    file: 'cloudfunctions/chat/index.js',
    from: '  if (quota.used >= COMPARE_DAILY_LIMIT) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 调完不记账 ⇒ 每天从 0 开始，日限永远碰不到。
    label: '比价成功后不记次数（日限永远不生效）',
    file: 'cloudfunctions/chat/index.js',
    from: '      await markCompareUsed(openid);',
    to: '      void openid;',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 检索失败也扣次数 ⇒ 一次厂商故障把用户当天额度清零。
    label: '检索失败也扣次数（故障让用户买单）',
    file: 'cloudfunctions/chat/index.js',
    from: '  if (raw !== null || jdRows.length > 0) {',
    to: '  if (true) {',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 不编码商品链接：带 ?a=1&b=2 的链接会把参数截断，历史价查错商品。
    label: '历史价跳转不编码商品链接（参数被截断，查到别的商品）',
    file: 'src/utils/priceHistory.ts',
    from: '  return `${MMB_HISTORY_BASE}?url=${encodeURIComponent(link)}`;',
    to: '  return `${MMB_HISTORY_BASE}?url=${link}`;',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // API 走错 action：compare 变成普通聊天，前端拿到的是自由文本 ⇒ rows 永远空。
    label: 'apiPriceCompare 丢掉了 action=compare（退化成普通聊天）',
    file: 'src/services/api.ts',
    from: "  return callFunction<PriceCompareResult | null>('chat', { action: 'compare', query });",
    to: "  return callFunction<PriceCompareResult | null>('chat', { query });",
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // H5 假装能比价：渲染输入框，点了必然失败（chat 不在 RPC 白名单）⇒ 用户以为功能坏了。
    label: 'H5 端不再走诚实说明（假装能比价）',
    file: 'src/pages/shopping/index.tsx',
    from: '          {isH5 ? (\n            <Text className={styles.compareNoteText}>{t(\'shopping.compareH5\')}</Text>',
    to: '          {false ? (\n            <Text className={styles.compareNoteText}>{t(\'shopping.compareH5\')}</Text>',
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 签名漏掉 secret ⇒ 官方网关必然验签失败，而且本地看不出（只会静默退回联网检索）
    label: '联盟签名不包含 secret',
    file: 'cloudfunctions/chat/jdUnion.js',
    from: "  const raw = secret + keys.map((k) => k + params[k]).join('') + secret;",
    to: "  const raw = keys.map((k) => k + params[k]).join('');",
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 用原价而不是 lowestPrice ⇒ 用户看到的价格偏高（券后价才是到手价）
    label: '联盟价改成原价（不用 lowestPrice）',
    file: 'cloudfunctions/chat/jdUnion.js',
    from: "  for (const key of ['lowestPrice', 'price']) {",
    to: "  for (const key of ['price', 'lowestPrice']) {",
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 不剔除检索里的京东行 ⇒ 同一平台两条不同价并排（用户不知道该信哪个）
    label: '联盟有价时仍保留检索的京东行（同平台双价）',
    file: 'cloudfunctions/chat/index.js',
    from: "  const llmRows = jdRows.length > 0 ? rawLlmRows.filter((r) => !/京东|jd/i.test(r.platform)) : rawLlmRows;",
    to: "  const llmRows = rawLlmRows;",
    cmd: 'node .tools/verify-price-compare.mjs'
  },
  {
    // 联盟未配置也去查 ⇒ 无 key 环境每次比价多一次必然失败的网络请求
    label: '未配置也调用联盟接口',
    file: 'cloudfunctions/chat/index.js',
    from: "  const jdTask = jdUnion.isConfigured() ? jdUnion.searchGoods(query) : Promise.resolve([]);",
    to: "  const jdTask = jdUnion.searchGoods(query);",
    cmd: 'node .tools/verify-price-compare.mjs'
  }

];
