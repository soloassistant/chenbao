/**
 * mutations-paper-import.mjs —— `verify:paper-import` 的变异用例。
 *
 * ## 打靶对象
 *
 * `.tools/lib/paper-import-check.mjs`（共享的**入库复现比对纯函数**）。
 * 门禁不复刻判定逻辑，而是**直接调用**它 ⇒ 改坏它门禁必须红。
 *
 * ## 为什么必须配变异
 *
 * 这条门禁守的是「仓库里的题面 == 今天从源站重新抽出来的那份」。
 * 如果比对逻辑里有一处恒真（「怎么比都一样」），门禁会一直绿，
 * 而仓库里的题面其实已经和源站漂移了 —— 这正是它要防的那种**安静腐烂**。
 *
 * 锚点纪律：`from` 在目标文件里必须**正好出现 1 次**（mutation-verify 会断言）。
 */
export default [
  {
    label: '题数比对失效（题数变了也不报）⇒ B2 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: "  if (eq !== sq) add('题数', sq, eq);",
    to: "  if (false) add('题数', sq, eq);",
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '题干比对失效（题面被改了也不报）⇒ B3 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '    if (es !== ss) add(`题号 ${no} 的题干`, ss.slice(0, 80), es.slice(0, 80));',
    to: '    if (false) add(`题号 ${no} 的题干`, ss.slice(0, 80), es.slice(0, 80));',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '选项比对失效（选项被改了也不报）⇒ B4 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '    if (eo !== so) add(`题号 ${no} 的选项`, so.slice(0, 80), eo.slice(0, 80));',
    to: '    if (false) add(`题号 ${no} 的选项`, so.slice(0, 80), eo.slice(0, 80));',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '答案比对失效（答案被改了也不报）⇒ B5 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '    if (ea !== sa) add(`题号 ${no} 的答案`, sa, ea);',
    to: '    if (false) add(`题号 ${no} 的答案`, sa, ea);',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '给分点比对失效（评分标准被改了也不报）⇒ B6 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '    if (ep !== sp) add(`题号 ${no} 的给分点`, sp.slice(0, 120), ep.slice(0, 120));',
    to: '    if (false) add(`题号 ${no} 的给分点`, sp.slice(0, 120), ep.slice(0, 120));',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '双源核验状态比对失效（状态漂移也不报）⇒ B7 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '  if (extractedStatus !== storedStatus) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '标题比对失效（入库题数变了也不报）⇒ B8 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: "  if (String(extracted.title || '') !== String(stored.title || '')) {",
    to: "  if (false) {",
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '分值比对失效（题目分值被改了也不报）⇒ B9 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: '    if (Number(q.mark) !== Number(s.mark)) add(`题号 ${no} 的分值`, s.mark, q.mark);',
    to: '    if (false) add(`题号 ${no} 的分值`, s.mark, q.mark);',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '「图见原卷第 N 页」后缀不再归一化 ⇒ B1/B11 必须红（否则线上凡是提到图的题都恒红）',
    file: '.tools/lib/paper-import-check.mjs',
    from: 'const FIGURE_NOTE = /\\s*\\[Figure: see page \\d+ of the original paper\\.\\]\\s*$/i;',
    to: 'const FIGURE_NOTE = /$^/;',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  },
  {
    label: '仓库里多出来的题号不再报差异 ⇒ B10 必须红',
    file: '.tools/lib/paper-import-check.mjs',
    from: "      add(`题号 ${q.no}`, '存在', '重新抽取时不存在');",
    to: '      void q;',
    cmd: 'node .tools/verify-paper-import-reproducible.mjs'
  }
];
