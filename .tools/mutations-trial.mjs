/**
 * mutations-trial.mjs —— 证明 verify-trial.mjs 的断言有判别力。
 *
 * 背景：verify-trial.mjs 此前是「零变异且未登记豁免」的门禁 ⇒ verify-mutation-coverage 的 B1 判红
 * （2026-12-06 实测：122 个门禁里唯一一条 B1 红就是它）。按「一条从没变红过的断言等于没写」，
 * 这里给它的每条关键判据配一条真能打红它的变异。
 *
 * 契约同其它 mutations-*.mjs：from 正则出现且只出现 1 次 / 目标文件没有未提交改动 / 基线须绿。
 */
export default [
  {
    // A7：唯一索引没了 ⇒ 并发下可重复领取试用（一个账号多条试用订单）
    label: '试用唯一索引被去掉（同一账号可重复领取试用）',
    file: '.tools/sql/v10-trial-7d.sql',
    from: 'CREATE UNIQUE INDEX IF NOT EXISTS orders_one_trial_per_owner',
    to: 'CREATE INDEX IF NOT EXISTS orders_one_trial_per_owner',
    cmd: 'node .tools/verify-trial.mjs'
  },
  {
    // A5：试用天数由服务端写死 7 天 ⇒ 改成 30 天即与「7 天试用」的口径不符
    label: '试用天数从 7 天改成 30 天（与「7 天试用」口径不符）',
    file: '.tools/sql/v10-trial-7d.sql',
    from: 'v_days      integer := 7;',
    to: 'v_days      integer := 30;',
    cmd: 'node .tools/verify-trial.mjs'
  },
  {
    // A3：SECURITY DEFINER 被降成 INVOKER ⇒ 函数拿不到 auth.uid()，试用直接失败
    label: '试用函数被降权成 SECURITY INVOKER（拿不到 auth.uid()）',
    file: '.tools/sql/v10-trial-7d.sql',
    from: 'LANGUAGE plpgsql\nSECURITY DEFINER\nSET search_path = public, pg_temp',
    to: 'LANGUAGE plpgsql\nSECURITY INVOKER\nSET search_path = public, pg_temp',
    cmd: 'node .tools/verify-trial.mjs'
  },
  {
    // 前端不再识别 'already' ⇒ 重复领取试用被当成「开通成功」，用户拿到假成功
    label: '前端不再识别 already（重复领取试用被报成开通成功）',
    file: 'src/services/subscription.ts',
    from: "if (body.reason === 'already') return 'already';",
    to: "if (body.reason === 'already') return 'granted';",
    cmd: 'node .tools/verify-trial.mjs'
  },
  {
    // 客户端自选天数 ⇒ 绕过「零参数、天数由服务端决定」的约束
    label: '客户端自己传天数（绕过「天数由服务端决定」）',
    file: 'src/services/subscription.ts',
    from: "const res = await db.rpc('start_trial', {});",
    to: "const res = await db.rpc('start_trial', { days: 30 });",
    cmd: 'node .tools/verify-trial.mjs'
  }
];
