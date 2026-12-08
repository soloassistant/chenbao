/**
 * mutations-paper-boundary.mjs —— `verify:paper-boundary` 的变异用例。
 *
 * 为什么必须有它：`verify:mutation-coverage` 规定新 verify 脚本必须配变异（或登记
 * BROWSER/DEBT，而 DEBT 已锁死）。没有变异，谁也不知道门禁是真在拦还是恒绿。
 *
 * 每条变异都必须让门禁**红**：
 *   · 把 sample:// 换回 http PDF ⇒ R1/R4 必须抓
 *   · 删掉「样例卷·自编题，非历年真题」标注 ⇒ R4b 必须抓
 *   · 列表页又按 row.qp 生成入口 ⇒ R5a/R5d 必须抓
 *   · 官方考纲页换成外部 PDF ⇒ R5e 必须抓
 *   · 注释里写回真题站域名 ⇒ R2 必须抓（注释也是仓库内容）
 */
export default [
  {
    label: '把样例卷的 qpUrl 换回外部 PDF（内置样例又变成可下载的真题）',
    file: 'src/data/paperStructures.json',
    from: '"qpUrl": "sample://chenbao/paper/pure-1-sample-v1",',
    to: '"qpUrl": "https://example.invalid/paper.pdf",',
    cmd: 'node .tools/verify-paper-boundary.mjs'
  },
  {
    label: '删掉「样例卷·自编题，非历年真题」标注（用户无法分辨真假卷）',
    file: 'src/data/paperStructures.json',
    from: '"title": "自编样例卷 · 纯数基础（样例卷·自编题，非历年真题）",',
    to: '"title": "自编样例卷 · 纯数基础",',
    cmd: 'node .tools/verify-paper-boundary.mjs'
  },
  {
    label: '列表页又按 row.qp 生成逐卷入口（下载入口回来了）',
    file: 'src/components/PaperLibrary/index.tsx',
    from: '            onClick={startSample}',
    to: '            onClick={() => void open(row.qp)}',
    cmd: 'node .tools/verify-paper-boundary.mjs'
  },
  {
    label: '官方考纲页被换成外部 PDF（页脚又成了下载入口）',
    file: 'src/components/PaperLibrary/index.tsx',
    from: "  edexcel: 'https://qualifications.pearson.com/en/qualifications/edexcel-international-advanced-levels.html',",
    to: "  edexcel: 'https://example.invalid/paper.pdf',",
    cmd: 'node .tools/verify-paper-boundary.mjs'
  },
  {
    label: '注释里写回真题站域名（注释也是仓库内容，域名即下载线索）',
    file: 'src/data/paperExamMap.ts',
    from: '数据来源：第三方公开页面索引（2026-12-08 边界收口后不再列出域名与直链）。',
    to: '数据来源：pastpaperprep.com（2026-12-08 边界收口后不再列出域名与直链）。',
    cmd: 'node .tools/verify-paper-boundary.mjs'
  }
];
