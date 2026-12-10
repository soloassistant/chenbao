/**
 * 设备地区判定（2026-12-10）—— **只回答一件事：现在要不要显示「国际热点」这一组**。
 *
 * 判定只用客户端可得的**设备时区**（Intl.DateTimeFormat().resolvedOptions().timeZone）：
 *   · 时区落在下面这张表里 → 国内，隐藏国外组；
 *   · 其余时区 → 境外，显示国外组；
 *   · **取不到 / 为空 / 抛异常 → 一律按国内处理**（宁可少显示，也不要在国内误显示外文标题）。
 *
 * 刻意不做的三件事：
 *   ① 不申请定位权限 —— 一个热榜分组不值得换用户的位置授权；
 *   ② 不读 IP / 不做 IP 地理库 —— 需要额外请求、额外服务，且 VPN 会让结论不可靠；
 *   ③ 不用 UTC offset 兜底 —— Asia/Singapore 与 Asia/Shanghai 同为 +8，
 *      offset 分辨不了，时区名是更强的信号。取不到就按国内（见上）。
 *
 * 边界：微信小程序基础库若没有 Intl（或返回空串），本函数返回 false ⇒ 按国内处理。
 * 这不是"猜"，是既定口径：宁可境外小程序用户看不到这一组，也不在国内误显示。
 *
 * 判定与抓取**无关**：国外源由服务端抓取并进快照/缓存，这里只决定前端渲不渲染。
 */

/** 国内的时区名。除了现名 Asia/Shanghai，还收旧名与 Windows 老时区库的写法 ——
 *  设备时区来自系统/浏览器，历史别名仍会出现在旧设备上（实测 Windows 会吐 Asia/Chongqing）。 */
export const CN_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Chongqing',
  'Asia/Chungking',
  'Asia/Harbin',
  'Asia/Urumqi',
  'Asia/Kashgar',
  'PRC'
];

/** 纯判定：给一个时区名，回答「是否境外」。空/非字符串 → false（国内）。 */
export function isAbroadTimeZone(tz?: string | null): boolean {
  const s = typeof tz === 'string' ? tz.trim() : '';
  if (!s) return false;
  return CN_TIMEZONES.indexOf(s) < 0;
}

/** 读设备时区名。任何异常都返回 ''（⇒ 按国内处理），不向上抛。 */
export function readDeviceTimeZone(): string {
  try {
    if (typeof Intl === 'undefined' || !Intl.DateTimeFormat) return '';
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' ? tz : '';
  } catch {
    return '';
  }
}

/** 页面用的入口：是否是境外设备。 */
export function isAbroadDevice(): boolean {
  return isAbroadTimeZone(readDeviceTimeZone());
}
