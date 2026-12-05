// 供 verify-ledger-entry-fields.mjs 在 Node/vm 里跑 data/ledger.ts 的最小 Taro 存储桩。
const store = new Map<string, unknown>();
const Taro = {
  getStorageSync: (key: string) => (store.has(key) ? store.get(key) : ''),
  setStorageSync: (key: string, value: unknown) => {
    store.set(key, value);
  }
};
export default Taro;
