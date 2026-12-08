// 额度链路门禁桩：会员权益（服务端确认过的订阅态）
module.exports = {
  hasProEntitlement: () => globalThis.__SUB__ === true
};
