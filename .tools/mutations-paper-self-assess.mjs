/**
 * mutations-paper-self-assess.mjs —— `verify:paper-self-assess` 的变异用例。
 *
 * 打靶对象：`src/services/paperSelfAssess.ts`（自评求和的共享纯函数）。
 * 改坏它 ⇒ 门禁必须红。
 *
 * 特别注意：**「自评得分算错」比「自评功能没有」更危险** ——
 * 用户会拿这个分数去估自己的真实水平。所以求和、分值上限、重复键、
 * 脏键这几处都必须有变异证明抓得住。
 */
export default [
  {
    label: '自评得分恒为 0（勾了也不给分）⇒ B6 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const awarded = hit.reduce((s, it) => s + normalizeMark(it.mark), 0);',
    to: '  const awarded = 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '满分恒为 0（自评上限显示错）⇒ B6/B7 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const max = list.reduce((s, it) => s + normalizeMark(it.mark), 0);',
    to: '  const max = 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '重复键被重复计分（勾一次算两次）⇒ B9 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    if (seen.has(key)) continue;',
    to: '    // 重复键不再去重',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '未知键被当成命中（脏数据悄悄算分）⇒ B9b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    if (item) hit.push(item);\n    else unknown.push(key);',
    to: '    if (item) hit.push(item);\n    else { unknown.push(key); hit.push({ key, code: key, mark: 1, text: "" }); }',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '给分点键改成用编号（重复编号会撞键，第二项点不动）⇒ B4 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '    key: `p${i}`,',
    to: '    key: String(p?.code ?? i),',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '负数/非数分值不再归零（脏分值直接进总分）⇒ B5 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  if (!Number.isFinite(n) || n < 0) return 0;',
    to: '  if (!Number.isFinite(n)) return 0;',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '取消勾选变成「再勾一次」（切换方向反了）⇒ B10 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  return cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];',
    to: '  return cur.includes(k) ? [...cur, k] : cur.filter((x) => x !== k);',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '切换时直接改入参（不是纯函数）⇒ B10b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const cur = Array.isArray(ticked) ? ticked.map(String) : [];',
    to: '  const cur = Array.isArray(ticked) ? (ticked as string[]) : [];\n  cur.push("MUT");',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: 'missed 不再按未勾选算（漏掉的给分点不算漏）⇒ B7b 必须红',
    file: 'src/services/paperSelfAssess.ts',
    from: '  const missed = list.filter((it) => !seen.has(it.key));',
    to: '  const missed = [];',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  },
  {
    label: '给分点合计对不上题面分值时也放行自评 ⇒ B12 必须红（会给出一个看起来确定的错分数）',
    file: 'src/services/paperSelfAssess.ts',
    from: '  if (schemeMax !== qm) {',
    to: '  if (false) {',
    cmd: 'node .tools/verify-paper-self-assess.mjs'
  }
];
