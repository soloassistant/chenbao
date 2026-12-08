/**
 * 云服务凭据与端点（**唯一事实来源**，2026-12-08 抽出）。
 *
 * 为什么单独一个文件：`sessionBus.ts` 需要按 SDK 的存储键名去「兜底清会话」，
 * 而 `cloudAuth.ts` 需要 import `sessionBus` 发跨标签事件 —— 两者若各自再抄一份
 * `wbpk_…`，只要有一处漂移（换 key / 换域名），兜底清理就会**静默清不到**
 * （removeItem 一个不存在的键不报错），正是最难发现的那类失效。
 *
 * ⚠️ 这里是 publishable key：设计上可公开，服务端按 Origin 精确匹配校验。
 *    它不带任何权限，也**不许**在这里写 service_role / 私钥。
 */
export const CLOUD_ENDPOINT = 'https://48f86dcd48e3462dbe897b5fce534551.app.workbuddy.host';
export const CLOUD_PUBLISHABLE_KEY = 'wbpk_nT3qDLBM2NVl5IdCtfJOex_V995lF7ChHLBFND6zV3jJqBl4mRYQ3pY';

/** SDK SessionStore 的本地键名（`src/assets/wb-sdk.js` 的 `SessionStore` 口径）：
 *  `workbuddy-cloud.session.<publishableKey>`，值是含 accessToken / refreshToken / expiresAt / user 的 JSON。 */
export const SESSION_STORAGE_KEY = `workbuddy-cloud.session.${CLOUD_PUBLISHABLE_KEY}`;
