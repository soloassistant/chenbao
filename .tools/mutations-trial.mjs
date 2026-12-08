/**
 * 试用门禁的判别力：把 7 天改成 30 天，verify-trial 必须变红。
 */
export default [
  {
    label: '试用天数写死 30 天（与 7 天口径不符）',
    file: '.tools/sql/v10-trial-7d.sql',
    from: 'v_days      integer := 7;',
    to: 'v_days      integer := 30;',
    cmd: 'node .tools/verify-trial.mjs'
  }
];
