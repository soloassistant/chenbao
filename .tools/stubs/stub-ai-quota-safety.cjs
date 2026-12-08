// 额度链路门禁桩：内容红线（默认放行；__UNSAFE__=true 时拒绝）
module.exports = {
  screenContent: () => ({ ok: globalThis.__UNSAFE__ !== true })
};
