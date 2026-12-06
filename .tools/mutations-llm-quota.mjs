/**
 * mutations-llm-quota.mjs —— LLM 额度闸门的变异用例（2026-11-29）
 *
 * harness: .tools/verify-llm-quota.mjs（静态接线判据）
 *
 * 每条都对应一个**真实可能发生的退化**，不是凑数：
 *   ① 删掉 extract 的额度判定          → 回到「裸奔」，改包客户端可无限刷 LLM
 *   ② 原子计数改回读-改-写              → 并发丢计数 ⇒ 限额被绕过
 *   ③ 删掉 aiFilter 的 openid 门槛      → 额度记不到人头上（谁都能刷）
 *   ④ 删掉 searchNews 的缓存            → 同一关键词反复打外部 LLM
 *   ⑤ 让 vision 分支绕过额度            → 带图（更贵的视觉模型）白嫖额度
 *   ⑥ webSearch 的原子计数改回读-改-写   → 今日情报日限额被并发绕过
 *   ⑦ 删掉 searchNews 的额度判定        → 外部 LLM 无上限
 *   ⑧ 删掉关键词的长度/字符集校验        → 用户可控串直送外部 LLM（注入 / 超长）
 *
 * 契约同其它 mutations-*.mjs：from 必须在目标文件里**正好出现一次**；
 * 目标文件必须无未提交改动；cmd 基线必须为绿。
 */
export default [
  {
    // 行为后果：额度闸门整段消失 ⇒ extract 回到「裸奔」：改包客户端可以无限刷 LLM，
    //   带图时刷的还是更贵的 GLM-4V-Flash。
    // 哪条变红：A2（调 LLM 之前必须有额度判定）、A7（计数必须在调 LLM 之前）、A11（判定要传 tier）
    label: '删掉 extract 的额度判定（回到裸奔，改包客户端可无限刷 LLM）',
    file: 'cloudfunctions/extract/index.js',
    from: `  const tier = purpose === 'price' ? 'priceVision' : images.length > 0 ? 'vision' : 'text';
  if (!(await isSubscribedUser(OPENID))) {
    const quota = await checkExtractQuota(OPENID, tier);
    if (!quota.allowed) throw new Error('extract quota exceeded');
    await consumeExtractQuota(quota);
  }`,
    to: `  const tier = purpose === 'price' ? 'priceVision' : images.length > 0 ? 'vision' : 'text';`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：计数从「服务端原子加」退化成「读-改-写」——并发请求读到同一个旧值、
    //   互相覆盖 ⇒ 计数丢失 ⇒ 限额被绕过（这正是 webSearch 改前 intelUsed + 1 的同一个坑）。
    // 哪条变红：A4（必须有 _.inc 原子写）
    label: 'extract 的额度计数改回读-改-写（并发丢计数 ⇒ 限额可被绕过）',
    file: 'cloudfunctions/extract/index.js',
    from: `    data: { [quota.spec.field]: _.inc(1), updatedAt: new Date().toISOString() }`,
    to: `    data: { [quota.spec.field]: (quota.usage[quota.spec.field] || 0) + 1, updatedAt: new Date().toISOString() }`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：aiFilter 回到「不涉及用户数据、不需要 openid」的旧口径 ⇒
    //   额度记不到任何人头上（谁都能刷 AI 精选），兴趣画像也失去归属。
    // 哪条变红：B6（aiFilter 必须有 openid 门槛）
    label: '删掉 aiFilter 的 openid 门槛（额度记不到人头上）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `    if (action === 'aiFilter') {
      const openid = callerOpenid;
      if (!openid) return { code: -1, message: 'no openid', data: null };`,
    to: `    if (action === 'aiFilter') {
      const openid = callerOpenid;`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：同一关键词短时间内反复打外部 LLM（无缓存）⇒ 费用与被刷风险都回来了。
    // 哪条变红：B14（必须有缓存读/写与 TTL）、B17（缓存命中必须在 LLM 兜底之前）
    label: '删掉 searchNews 的结果缓存（同一关键词反复打外部 LLM）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `  const cacheKey = shortHash(kw);
  const cached = await readSearchCache(cacheKey);
  if (cached && cached.length) return { items: cached, limited: false, cached: true };`,
    to: `  const cacheKey = shortHash(kw);`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：带截图（视觉模型，更贵）时**跳过**额度判定 ⇒ 白嫖更贵的 LLM 档位。
    // 哪条变红：A12（选档到调 LLM 之间不得出现按档位跳过计数的条件）
    label: '让 vision 分支绕过额度（带图时跳过判定，白嫖更贵的视觉模型）',
    file: 'cloudfunctions/extract/index.js',
    from: `  if (!(await isSubscribedUser(OPENID))) {
    const quota = await checkExtractQuota(OPENID, tier);`,
    to: `  if (!(await isSubscribedUser(OPENID)) && tier !== 'vision') {
    const quota = await checkExtractQuota(OPENID, tier);`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：今日情报的日限额被并发绕过（改前 intelUsed + 1 的老坑）。
    // 哪条变红：B2（必须有 _.inc）、B3（不得出现读-改-写式自增）
    label: 'webSearch 的日额度计数改回读-改-写（并发丢计数 ⇒ 10 次/天可被绕过）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `    await db.collection('usage').doc(usage._id).update({
      data: { intelUsed: _.inc(1), updatedAt: new Date().toISOString() }
    });`,
    to: `    const intelUsed = (usage.intelUsed || 0) + 1;
    await db.collection('usage').doc(usage._id).update({
      data: { intelUsed, updatedAt: new Date().toISOString() }
    });`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：搜索的 LLM 兜底无上限 ⇒ 改包客户端可无限打外部 LLM。
    // 哪条变红：B16（LLM 兜底之前必须有额度判定）
    label: '删掉 searchNews 的额度判定（外部 LLM 无上限）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `  const quota = await checkIntelQuota(openid);
  if (quota.limited) {
    console.warn('[webSearch] searchNews llm fallback blocked by daily quota');
    return { items: [], limited: true, cached: false };
  }`,
    to: ``,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：用户可控的关键词（超长串 / 注入字符）原样进外部 LLM 的 prompt。
    // 哪条变红：B13（校验函数里必须真的查长度上限与字符集白名单）
    label: '删掉关键词的长度/字符集校验（用户可控串直送外部 LLM）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `  if (kw.length > SEARCH_KEYWORD_MAX) return { ok: false, message: 'keyword too long' };
  if (!SEARCH_KEYWORD_RE.test(kw)) return { ok: false, message: 'invalid keyword' };`,
    to: ``,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 行为后果：额度判定只看**一条** usage 文档 —— 并发首访建出的第二条文档把用量藏起来
    //   ⇒ 实际用量可能是额度的两倍（限额被绕过的一种形态）。
    // 哪条变红：A13（额度判定必须对本月全部 usage 文档求和）
    label: 'extract 的额度判定只看一条 usage 文档（并发建出的第二条把用量藏起来）',
    file: 'cloudfunctions/extract/index.js',
    from: `    res = await db.collection('usage').where({ openid, month }).get();`,
    to: `    res = await db.collection('usage').where({ openid, month }).limit(1).get();`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  },
  {
    // 同上，但发生在 webSearch 的日额度上（三处 LLM 共用这一个计数器 ⇒ 翻倍影响面更大）。
    // 哪条变红：B18（日额度判定必须对本月全部 usage 文档求和）
    label: 'webSearch 的日额度判定只看一条 usage 文档（并发建出的第二条把用量藏起来）',
    file: 'cloudfunctions/webSearch/index.js',
    from: `    res = await db.collection('usage').where({ openid, month }).get();`,
    to: `    res = await db.collection('usage').where({ openid, month }).limit(1).get();`,
    cmd: 'node .tools/verify-llm-quota.mjs'
  }
];
