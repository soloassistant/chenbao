/**
 * paperEmbed —— 「这个来源能不能在应用内直接读卷子」的能力表。
 *
 * ## 这张表是**实测**结论，不是推测
 *
 * 「把链接变成应用内正文」在 H5 端只有一条路：把 PDF 放进 `<iframe>`，
 * 让浏览器自带的 PDF 阅读器在应用页面里渲染。**但源站可以拒绝被嵌入**。
 *
 * 2026-12-08 用真 Chrome（CDP）实测**索引里每板各一条真实直链**在 `<iframe>` 里的响应：
 *
 *   | 板 | 源站 | iframe 内 | 直接导航 | 结论 |
 *   |---|---|---|---|---|
 *   | edexcel | edemat.alevelclouds.com | 200 application/pdf | 200 | 可嵌入 |
 *   | aqa | aqamat.alevelclouds.com | 200 application/pdf | 200 | 可嵌入 |
 *   | gaokao | gaokao.eol.cn | 200 text/html | 200 | 可嵌入 |
 *   | ap | apcentral.collegeboard.org | 200 application/pdf | 200 | 可嵌入 |
 *   | ib | pastpaperprep.com | 200 text/html | 200 | 可嵌入 |
 *   | **cie** | **pastpapers.papacambridge.com** | **403 text/html** | **200 application/pdf** | **拒绝嵌入** |
 *
 * 排除过的解释（都实测过，别再重查）：
 *   · **不是 UA 问题**：默认 headless UA 与普通 Chrome UA 直连都是 200。
 *   · **不是 Referer 抗盗链**：iframe 带 `referrerpolicy="no-referrer"` 一样 403；
 *     而直接导航时**显式带上外站 Referer** 反而是 200。
 *   ⇒ 源站是**按「被嵌入」这件事**拒绝的（Sec-Fetch-Dest: iframe）。
 *
 * ## 所以界面必须分两种说法
 *
 *   · 可嵌入 ⇒ 应用内真的能读（iframe 渲染卷子）。
 *   · 拒绝嵌入 ⇒ **不能假装能读**：明说「该来源不允许在应用内嵌入」，
 *     给出「在新标签打开」（浏览器自带阅读器可用，实测 200）与「复制链接」。
 *
 * ⚠️ 这张表会过期：源站改了策略就要重测。
 *    重测方法见 `.tools/` 里本轮的浏览器探针（workspace 侧 `probe-embed-matrix.mjs`），
 *    断言由 `.tools/verify-paper-reader.mjs` 的 B 组守着。
 */

/** 实测**拒绝被 iframe 内嵌**的源站（2026-12-08 实测） */
const EMBED_BLOCKED_HOSTS = [
  'pastpapers.papacambridge.com' // CAIE：iframe 内 403，直接导航 200
];

/** 取 URL 的 host；解析不了就返回空串 */
function hostOf(url: string): string {
  if (!url) return '';
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * 这个直链能不能在应用内直接读（H5 的 iframe / 小程序的原生预览都算「应用内」）。
 *
 * 小程序端用 `openDocument` 原生预览，不受 iframe 策略影响 ⇒ 恒为 true。
 */
export function canEmbedInApp(url: string): boolean {
  if (process.env.TARO_ENV !== 'h5') return true;
  const host = hostOf(url);
  if (!host) return false;
  return !EMBED_BLOCKED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * 不能内嵌时，界面该说的原因（返回空串 = 没有这个问题）。
 *
 * 单独抽出来是为了让**文案**与**判定**同源：界面上写「该来源不允许在应用内嵌入」，
 * 判定就必须来自这张表，不允许两处各写一套。
 */
export function embedBlockedReason(url: string): string {
  if (canEmbedInApp(url)) return '';
  return 'embed-blocked';
}

/** 给测试与报告用：当前被判定为「拒绝内嵌」的源站清单 */
export function embedBlockedHostList(): string[] {
  return [...EMBED_BLOCKED_HOSTS];
}
