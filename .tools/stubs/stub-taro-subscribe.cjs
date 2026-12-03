/**
 * 门禁桩：给 verify-price-alerts 用的可编程 Taro 桩。
 *
 * 用途：src/utils/subscribe.ts 在授权流程里会调
 *   ① Taro.requestSubscribeMessage({ tmplIds }) —— 弹授权框
 *   ② Taro.cloud.callFunction({ name, data })   —— 把授权标记写回云端
 * 现有的 stub-taro-storage.cjs 只复刻了**存储**语义，不含这两个能力，
 * 于是「授权流程」在门禁里根本跑不起来 —— 只能验符号，验不了行为。
 *
 * 两个能力的返回值由用例通过 globalThis.__TARO_STUB__ 注入：
 *   { requestSubscribeMessage: async ({tmplIds}) => ({ [id]: 'accept'|'reject'|'ban' }),
 *     callFunction: async ({name, data}) => ({ result: {} }) }
 */
var S = (globalThis.__STORE__ = globalThis.__STORE__ || new Map());

function stub() {
  return globalThis.__TARO_STUB__ || {};
}

module.exports = {
  // —— 存储（沿用 stub-taro-storage 的语义）——
  setStorageSync: function (k, v) { S.set(k, JSON.stringify({ data: v === undefined ? '' : v })); },
  getStorageSync: function (k) {
    if (!S.has(k)) return '';
    try {
      var o = JSON.parse(S.get(k));
      return o && typeof o === 'object' && 'data' in o ? o.data : o;
    } catch (e) {
      return '';
    }
  },
  removeStorageSync: function (k) { S.delete(k); },

  // —— 授权弹窗：结果由用例注入 ——
  requestSubscribeMessage: async function (opts) {
    var impl = stub().requestSubscribeMessage;
    if (typeof impl !== 'function') throw new Error('stub: requestSubscribeMessage 未注入');
    return impl(opts);
  },

  // —— 云函数调用：记录由用例注入 ——
  cloud: {
    callFunction: async function (opts) {
      var impl = stub().callFunction;
      if (typeof impl !== 'function') return { result: {} };
      return impl(opts);
    }
  }
};
