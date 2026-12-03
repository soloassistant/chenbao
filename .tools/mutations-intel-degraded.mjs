/**
 * mutations-intel-degraded.mjs —— 证明 verify-intel-degraded-semantics.cjs 的断言有判别力。
 *
 * 2026-11-27 新增：这条门禁此前是**孤儿**（不在 package.json、CI 也不调），
 * 而且它的 esbuild 没开 bundle ⇒ 产物里留着 require('./imageUrl') ⇒ 加载即失败 ⇒
 * 它的断言**从未真正跑过**。修好 bundling 并接进 CI 之后，必须补变异：
 * 否则"能跑"不等于"抓得住"。
 *
 * 契约同其它 mutations-*.mjs：from 正好出现一次 / 目标文件无未提交改动 / 基线绿。
 */
export default [
  {
    // 分组条目不再回填 url ⇒ 订阅档分组卡里既不能点原文、也不渲染分享按钮
    label: '分组条目不再用平铺 intelItems 回填 url（订阅档分组卡失去原文链接）',
    file: 'src/utils/intelGroups.ts',
    from: 'return backfillGroupUrls(payload, obj.intelItems);',
    to: 'return payload;',
    cmd: 'node .tools/verify-intel-degraded-semantics.cjs'
  },
  {
    // 回填时不再校验来源 ⇒ 文本相同但来源不同的条目也会被贴上链接（假溯源）
    label: '回填不校验来源（文本相同来源不同也贴链接）',
    file: 'src/utils/intelGroups.ts',
    from: 'const hit = pool.find((p) => p.text === it.text && p.source === it.source);',
    to: 'const hit = pool.find((p) => p.text === it.text);',
    cmd: 'node .tools/verify-intel-degraded-semantics.cjs'
  },
  {
    // 云端自带的 url 被兜底覆盖 ⇒ 以平铺条目的链接替换云端给的链接
    label: '兜底回填覆盖云端自带 url',
    file: 'src/utils/intelGroups.ts',
    from: 'if (it.url) return it;',
    to: 'if (false) return it;',
    cmd: 'node .tools/verify-intel-degraded-semantics.cjs'
  }
];
