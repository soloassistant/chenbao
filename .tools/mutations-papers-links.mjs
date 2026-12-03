/**
 * 变异用例：verify-papers-links.mjs（历年真题索引门禁）
 *
 * 为什么要有它：本仓库反复吃过「断言恒真 / 判据写松」的假绿 ——
 * 一条断言如果从来没有**变红过**，它等于没写。
 *
 * 变异打在**已提交且当前无未提交改动**的 `src/types/questionBank.ts` 上：
 * 这是题库闭集（考点标签的唯一事实源），而 CAIE 的考点映射必须落在闭集内。
 * 每条变异都要让门禁**红**：
 *   · 删掉闭集里的一个考点 ⇒ CAIE 映射的标签落到闭集外 ⇒ H4 必须抓
 *   · 删掉体系学科表里的一个学科 ⇒ CAIE 映射的 subject 不在学科表内 ⇒ H3 必须抓
 *   · 改闭集的 key ⇒ 映射查不到对应闭集 ⇒ H4 必须抓
 *
 * ⚠️ 为什么不动 `src/data/papers.json` / `src/data/paperExamMap.ts`：
 *   它们是本次改动**正在飞**的文件（mutation-verify 会拒绝变异有未提交改动的文件 ——
 *   这是为了不动别人在飞的工作）。数据形状那几组断言（A~G）的判别力由门禁**自带的
 *   夹具自检**（J 组）证明：valid-sample.json 必须通过、invalid-sample.json 必须被拒绝。
 */
export default [
  {
    label: '题库闭集删掉 alevel:mathematics 的「proof」⇒ CAIE 数学映射的标签落到闭集外（H4 必须红）',
    file: 'src/types/questionBank.ts',
    from:
      "  'alevel:mathematics': ['algebra and functions', 'coordinate geometry', 'sequences and series', 'differentiation', 'integration', 'trigonometry', 'exponentials and logarithms', 'vectors', 'proof', 'kinematics', 'forces and equilibrium', 'probability and distributions'],",
    to:
      "  'alevel:mathematics': ['algebra and functions', 'coordinate geometry', 'sequences and series', 'differentiation', 'integration', 'trigonometry', 'exponentials and logarithms', 'vectors', 'kinematics', 'forces and equilibrium', 'probability and distributions'],",
    cmd: 'node .tools/verify-papers-links.mjs'
  },
  {
    label: '题库学科表删掉 alevel 的「mathematics」⇒ CAIE 数学映射的 subject 不在学科表内（H3 必须红）',
    file: 'src/types/questionBank.ts',
    from:
      "  alevel: ['mathematics', 'physics', 'chemistry', 'economics',\n    'biology', 'geography', 'psychology', 'computer-science', 'english-language'],",
    to:
      "  alevel: ['physics', 'chemistry', 'economics',\n    'biology', 'geography', 'psychology', 'computer-science', 'english-language'],",
    cmd: 'node .tools/verify-papers-links.mjs'
  },
  {
    label: '题库闭集的 key 从 alevel:physics 改成 alevel:physics-x ⇒ CAIE 物理映射查不到闭集（H4 必须红）',
    file: 'src/types/questionBank.ts',
    from: "  'alevel:physics': ['mechanics', 'materials', 'waves', 'electricity', 'fields', 'nuclear physics', 'thermal physics', 'circular motion'],",
    to: "  'alevel:physics-x': ['mechanics', 'materials', 'waves', 'electricity', 'fields', 'nuclear physics', 'thermal physics', 'circular motion'],",
    cmd: 'node .tools/verify-papers-links.mjs'
  },
  {
    label: '题库学科表删掉 igcse 的「biology」⇒ CAIE IGCSE 生物映射的 subject 不在学科表内（H3 必须红）',
    file: 'src/types/questionBank.ts',
    from:
      "  igcse: ['mathematics', 'physics', 'chemistry', 'biology', 'economics',\n    'english-first-language', 'geography', 'history', 'computer-science', 'business-studies', 'psychology'],",
    to:
      "  igcse: ['mathematics', 'physics', 'chemistry', 'economics',\n    'english-first-language', 'geography', 'history', 'computer-science', 'business-studies', 'psychology'],",
    cmd: 'node .tools/verify-papers-links.mjs'
  }
];
