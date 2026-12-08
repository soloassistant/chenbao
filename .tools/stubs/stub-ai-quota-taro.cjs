// 额度链路门禁桩：Taro storage 最小实现（aiQuota 的本地镜像）
const getStorageSync = (key) => {
  const store = globalThis.__STORE__ || {};
  return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : '';
};
const setStorageSync = (key, value) => {
  globalThis.__STORE__ = globalThis.__STORE__ || {};
  globalThis.__STORE__[key] = value;
};

module.exports = { getStorageSync, setStorageSync };
module.exports.default = module.exports;
