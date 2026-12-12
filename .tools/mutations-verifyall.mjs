// 变异用例：verify-all 的判定规则（harness: .tools/verify-all.mjs --self-test）
//
// 为什么靶是 isBad()：它是「一次跑 34 条门禁」这个入口的唯一裁决点。
// 它只要错一点，34 条门禁的输出就全是装饰 —— 绿的会变绿，红的也能变绿。
//
// 这三条对应三种真实形态的假绿（本会话都出现过）：
//   ① 只信退出码，不管输出里写的 FAIL ——「打印了 ✗ 却 exit 0」永久通过；
//   ② 把非零退出码写成 `> 1`（认为 1 是"正常失败"之类），退出码 1 被放过；
//   ③ 只认英文 FAIL，中文「失败 2」解析不出来 → 计数恒为 null → 附加约束失效。
//
// 注意：`cmd` 用 --self-test（毫秒级），不用整跑。
// 整跑一次 2 分钟 × (基线 + 每条变异 + 恢复复跑) 会把这组变异拖到 8 分钟以上，
// 而且整跑的输出里夹着别的门禁的红，会掩盖"到底是哪条变了"。
export default [
  {
    // 行为后果：门禁打印 `PASS 6 / FAIL 1` 却忘了让退出码非零时，CI 仍然绿灯。
    // 哪条变红：self-test 里 `isBad(0, 3)` 期望 true。
    label: 'isBad 只认退出码，不再把「打印了 FAIL 却 exit 0」算失败',
    file: '.tools/verify-all.mjs',
    from: "  if (typeof fails === 'number' && fails > 0) return true;",
    to: "  if (typeof fails === 'number' && fails > 99) return true;",
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：退出码 1 是绝大多数门禁失败时的取值；放过它等于放过全部失败。
    // 哪条变红：self-test 里 `isBad(1, null)` 与 `isBad(1, 0)` 期望 true。
    label: 'isBad 把非零退出码收窄成 code > 1（退出码 1 被当成通过）',
    file: '.tools/verify-all.mjs',
    from: '  if (code !== 0) return true;',
    to: '  if (code > 1) return true;',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：中文输出的门禁（verify-legal 等混用中英）计数解析不出来，
    //          fails 恒为 null，上面那条附加约束即失效。
    // 哪条变红：self-test 里 `parseCounts("失败 2 通过 9")` 期望 fails=2。
    label: 'parseCounts 只认英文 FAIL，解析不出中文「失败 2」',
    file: '.tools/verify-all.mjs',
    from: '/(?:FAIL|失败)\\s*[:：]?\\s*(\\d+)\\b/',
    to: '/(?:FAIL)\\s*[:：]?\\s*(\\d+)\\b/',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：checks.yml 顶部那一段「**故意不放进这里**」的说明里就写着
    //          `npm run verify:boards 要联网`。不剥注释 → 「故意不跑」被读成「已经在跑」，
    //          于是这个门禁从没进过 CI 却永远查不出来。
    // 哪条变红：self-test「bb 只在注释里被提到，不算接进」期望 missing 含 verify:bb。
    label: 'CI 一致性不剥 YAML 注释（注释里的命令被当成真的在跑）',
    file: '.tools/verify-all.mjs',
    from: '    .filter((l) => !/^\\s*#/.test(l))',
    to: '    .filter(() => true)',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：CI 里 verify:intel 是用冻结夹具直调 `node .tools/analyze-intel.js` 的。
    //          只认 gate 名 → 它被判成"没接进 CI"，让人以为要重复加一步。
    // 哪条变红：self-test「用脚本路径直调」期望 missing 不含 verify:bb。
    label: 'CI 一致性只认 npm run 名、不认脚本路径直调',
    file: '.tools/verify-all.mjs',
    from: '    return !(p && body.includes(p));',
    to: '    return !(p && body.includes(g));',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：豁免表里躺着已经接进 CI 的条目，会掩盖"这个门禁其实有人跑过了"，
    //          也会让真正被豁免的那几个混在噪声里（= 豁免表开始腐烂而无人知）。
    // 哪条变红：self-test「豁免了的门禁其实已接进 CI」期望 stale 含 verify:boards。
    label: 'CI 豁免表不再检查「其实已接进 CI」',
    file: '.tools/verify-all.mjs',
    from: '    (g) => !gates.includes(g) || referenced.has(g) || (pathOf(g) && body.includes(pathOf(g)))',
    to: '    (g) => !gates.includes(g) || (pathOf(g) && body.includes(pathOf(g)))',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  // ── 2026-12-06：豁免表纪律（到期日 / 到期自动红 / 覆盖声明 / 追踪条目）────────
  // 这四条是「豁免不能再当沉默通道」的机器判据。它们的失效形态都是**静默放行**：
  // 门禁照跑、照绿，而一条本该被抓住的红门禁继续挂在豁免表里。
  {
    // 行为后果：新加的豁免不写到期日也能过 ⇒ 「先欠着」变成「永久欠着」。
    // 哪条变红：self-test「豁免缺到期日 ⇒ 判红」期望 missingUntil 含 verify:aa。
    label: '豁免缺到期日的判据失效（新豁免可以不写 until）',
    file: '.tools/verify-all.mjs',
    from: 'if (!until || !/^\\d{4}-\\d{2}-\\d{2}$/.test(String(until))) {',
    to: 'if (false) {',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：过期豁免不会自动红 ⇒ 债务靠人记得还。
    // 哪条变红：self-test「豁免已到期 ⇒ 判红」期望 expired 含 verify:exp。
    label: '豁免到期不再自动判红（过期债务静默继续）',
    file: '.tools/verify-all.mjs',
    from: 'if (String(until) < today) expired.push(',
    to: 'if (false) expired.push(',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：可以写「由 verify:all 覆盖」这种在 CI 里根本不成立的话术来藏红门禁
    //          —— 这正是 verify:watchlist-sync 坏了两天没人看见的机制。
    // 哪条变红：self-test「覆盖声明里的门禁不在 CI ⇒ 判红」期望 unsupported 非空。
    label: '豁免理由里的空头覆盖声明不再判红（由 verify:all 覆盖可用）',
    file: '.tools/verify-all.mjs',
    from: 'if (!referenced.has(m[1])) unsupported.push(',
    to: 'if (false) unsupported.push(',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：豁免可以没有追踪条目 ⇒ 欠账没人认领、也没人复核。
    // 哪条变红：self-test「缺追踪条目 ⇒ 判红」期望 noTracking 含 verify:zz。
    label: '豁免缺追踪条目不再判红（台账可以漏）',
    file: '.tools/verify-all.mjs',
    from: 'if (!line.test(debtDoc)) noTracking.push(',
    to: 'if (false) noTracking.push(',
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：豁免摘要里不再显示到期日 ⇒ 「欠账到哪天」在输出里消失，
    //           摘要又变成「有解释但没有期限」，正是豁免表能长期藏红门禁的形状。
    // 哪条变红：self-test「豁免缺到期日 ⇒ 摘要必须显式标出」期望含「无到期日」。
    label: '豁免摘要不再显示到期日（缺日期时静默省略）',
    file: '.tools/verify-all.mjs',
    from: "    const untilText = until && /^\\d{4}-\\d{2}-\\d{2}$/.test(String(until)) ? String(until) : '无到期日（违规）';",
    to: "    const untilText = until && /^\\d{4}-\\d{2}-\\d{2}$/.test(String(until)) ? String(until) : '';",
    cmd: 'node .tools/verify-all.mjs --self-test'
  },
  {
    // 行为后果：运行摘要里不再打印豁免表 ⇒ 「跑了哪些、跳过哪些、为什么」少了第三类跳过，
    //           日常跑门禁的人看不到自己没跑的东西（用户第 1 步的硬要求）。
    // 哪条变红：self-test「运行摘要必须真的打印 CI 豁免表（读实现，不靠注释）」。
    label: '运行摘要不再打印 CI 豁免表（证据范围少一类跳过）',
    file: '.tools/verify-all.mjs',
    from: `const exemptLines = formatExemptSummary(CI_EXEMPT);
if (exemptLines.length) {
  console.log(\`CI 豁免 \${exemptLines.length} 条（CI 物理上跑不了；在册欠账，到期自动红）:\`);
  for (const l of exemptLines) console.log('  · ' + l);
}`,
    to: `const exemptLines = [];`,
    cmd: 'node .tools/verify-all.mjs --self-test'
  }
];
