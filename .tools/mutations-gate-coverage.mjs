// 变异用例：四个「零变异且未登记」的纯静态门禁补判别力
// （harness: verify-hot-boards / verify-quotes-parse / verify-trade-math / verify-vault-import）
//
// 背景（2026-12-14）：`.tools/verify-mutation-coverage.mjs` 的 B1 断言判红 ——
//   「没有『零变异且未登记』的门禁脚本（共 160 个）」点名这 4 个文件。
//   DEBT 表已满（nDebt = 13 = DEBT_CAP），登记豁免这条路走不通（C2 会红），
//   ⇒ 正解是给它们补变异（仓库约定：新增 verify 脚本时，要么配一条变异，要么明确登记）。
//
// 写法与判别力约定：
//   · 变异打在**被审行为**上（产品源码里的判定逻辑），不是在门禁脚本上；
//     每个 harness 都必须由「行为断言」（真的调用产品函数、拿真实 fixture 回放）判红，
//     而不是只靠「读源码正则」那条断言 —— 后者守不住行为。
//   · `from` 在目标文件里**正好出现 1 次**（否则 mutation-verify 判 MISS-ANCHOR / ERROR）；
//   · 目标文件必须已提交且工作树干净（mutation-verify 会拒绝变异别人在飞的工作）。
//
// 每条变异的「静默失效的缺陷写法」与被抓住的断言：
//   hot-boards
//     ① 澎湃链接不再用 contId 拼规范页 → 门禁 A 组「澎湃链接用 contId 拼规范页」红
//     ② 快照里国外条目的 publishedAt 被洗成空串 → 门禁 C 组「新快照：国外条目带 publishedAt」红
//   quotes-parse
//     ③ 解析不再逐段 trim（2026-12-07 的原始事故形态）→ 门禁 Q1/Q5 红（只命中 1 条）
//     ④ 价格非正的条目不再丢弃 → 门禁 Q9 红
//   trade-math
//     ⑤ 基准货币是 USD 时系数从 1/price 变成 price（换算方向反了）→ 门禁 T5/T7 红
//     ⑥ 手数改为向上取整（超出风险预算）→ 门禁 T20 红
//   vault-import
//     ⑦ 体量护栏从 maxBytes 放宽到 2 倍 → 门禁 V10 红（2MB+1 不再判 too-large）
//     ⑧ 版本校验从「不等于」改成「小于」（未来版本被静默接受）→ 门禁 V7 红
export default [
  // ───────────── verify-hot-boards ─────────────
  {
    label: '澎湃链接不再用 contId 拼规范页（外链缺失时给不出可点的条目链接）',
    file: 'cloudfunctions/webSearch/hot-boards.js',
    from: "id ? 'https://www.thepaper.cn/newsDetail_forward_' + id : ''",
    to: "id ? 'https://www.thepaper.cn/newsDetail_' + id : ''",
    cmd: 'node .tools/verify-hot-boards.mjs'
  },
  {
    label: '快照归一化把国外条目的 publishedAt 洗成空串（境外页面失去「时间」）',
    file: 'cloudfunctions/webSearch/hot-boards.js',
    from: "...(it.publishedAt ? { publishedAt: it.publishedAt } : {})",
    to: "...(it.publishedAt ? { publishedAt: '' } : {})",
    cmd: 'node .tools/verify-hot-boards.mjs'
  },

  // ───────────── verify-quotes-parse ─────────────
  {
    label: '行情解析不再逐段 trim（腾讯响应第二段带前导换行 ⇒ 只命中第一只有报价）',
    file: 'src/utils/quotes.ts',
    from: '    const line = rawLine.trim();',
    to: '    const line = rawLine;',
    cmd: 'node .tools/verify-quotes-parse.mjs'
  },
  {
    label: '价格非正（0 或负）的条目不再丢弃（坏数据被当成报价渲染）',
    file: 'src/utils/quotes.ts',
    from: '    if (!Number.isFinite(price) || price <= 0) continue;',
    to: '    if (!Number.isFinite(price) || price < 0) continue;',
    cmd: 'node .tools/verify-quotes-parse.mjs'
  },

  // ───────────── verify-trade-math ─────────────
  {
    label: '基准货币是 USD 时换算系数从 1/price 变成 price（点值/盈亏数量级反了 500 倍）',
    file: 'src/utils/marketSim.ts',
    from: "  if (def.baseCurrency === 'USD') return price > 0 ? 1 / price : NaN;",
    to: "  if (def.baseCurrency === 'USD') return price > 0 ? price : NaN;",
    cmd: 'node .tools/verify-trade-math.mjs'
  },
  {
    label: '仓位手数改为向上取整（取整残差变成超预算，计划风险超过可亏金额）',
    file: 'src/utils/marketSim.ts',
    from: '  const lots = Math.max(0.01, Math.floor(rawLots * 100) / 100);',
    to: '  const lots = Math.max(0.01, Math.ceil(rawLots * 100) / 100);',
    cmd: 'node .tools/verify-trade-math.mjs'
  },

  // ───────────── verify-vault-import ─────────────
  {
    label: '导入体量护栏从 maxBytes 放宽到 2 倍（选错文件不再判 too-large，改报 JSON 错）',
    file: 'src/utils/dataVault.ts',
    from: "  if (bytes > maxBytes) return { kind: 'too-large', bytes, maxBytes };",
    to: "  if (bytes > maxBytes * 2) return { kind: 'too-large', bytes, maxBytes };",
    cmd: 'node .tools/verify-vault-import.mjs'
  },
  {
    label: '信封版本校验从「不等于」改成「小于」（未来版本的备份被静默当成可导入）',
    file: 'src/utils/dataVault.ts',
    from: '  if (obj.version !== VAULT_VERSION) {',
    to: '  if (obj.version < VAULT_VERSION) {',
    cmd: 'node .tools/verify-vault-import.mjs'
  }
];
