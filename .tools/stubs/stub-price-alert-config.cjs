/**
 * 门禁桩：把 `@/config/subscribe` 换成可控的常量，
 * 让 verify-price-alerts 能指定「配置了 / 未配置」并断言实际请求的模板 id。
 *
 * ⚠️ 为什么不直接用真文件：真文件从构建期环境变量取值（defineConstants 注入），
 *   门禁里没法控制「配了没配」「是哪个 id」，断言就无从下手。
 *   这里桩成固定 id，行为与真文件同构（PRICE_ALERT_CONFIGURED 由 id 是否合法决定）。
 */
const PRICE_ALERT_TEMPLATE_ID = 'tpl-price-alert';

module.exports = {
  PRICE_ALERT_TEMPLATE_ID,
  PRICE_ALERT_CONFIGURED: true,
  SUBSCRIBE_TEMPLATE_ID: 'tpl-briefing',
  SUBSCRIBE_CONFIGURED: true
};
