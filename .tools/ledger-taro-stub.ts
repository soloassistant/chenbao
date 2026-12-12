// 供 verify-ledger-entry-fields.mjs 在 Node/vm 里跑 data/ledger.ts 的最小 Taro 存储桩。
// ⚠️ 2026-12-12：账本改成**按月分片**后，数据层除了 get/set 还要
//   · getStorageInfoSync()  —— 枚举本机已有的分片键（listShardKeys）
//   · removeStorageSync()   —— 空分片直接删键，让同步层走「键被删除」语义
//   缺任何一个，桩里的账本永远读不到分片 ⇒ 门禁会把「读回 null」当成产品缺陷。
const store = new Map<string, unknown>();
const Taro = {
  getStorageSync: (key: string) => (store.has(key) ? store.get(key) : ''),
  setStorageSync: (key: string, value: unknown) => {
    store.set(key, value);
  },
  removeStorageSync: (key: string) => {
    store.delete(key);
  },
  getStorageInfoSync: () => ({ keys: Array.from(store.keys()), currentSize: 0, limitSize: 10240 }),
  clearStorageSync: () => {
    store.clear();
  }
};
export default Taro;
